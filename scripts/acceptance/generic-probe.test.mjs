import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startHostProcess } from '../../super-agent-host/src/launcher/index.mjs';
import { provisionHostSpace } from '../../super-agent-host/src/storage/index.mjs';
import { hasOriginalReplay, probeOptions, runProbeHost } from './run-generic-probe.mjs';

const model='example/probe:free', tool='probe-Inbox-record';
const canary='PRIVATE_FIXTURE_CONTENT';

if(process.argv[2]==='--loopback-child') {
  const [root,origin,keyFile]=process.argv.slice(3), network=globalThis.fetch;
  assert.equal(new URL(origin).hostname,'127.0.0.1');
  globalThis.fetch=(url,init)=>{
    const official=new URL(String(url));
    assert.equal(official.origin,'https://openrouter.ai');
    assert.ok(['/api/v1/models','/api/v1/chat/completions'].includes(official.pathname));
    return network(origin+official.pathname,{method:init?.method,body:init?.body,signal:init?.signal,redirect:'error',
      headers:{'content-type':'application/json'}});
  };
  try {
    const report=await runProbeHost(root,{model,keyFile,timeoutMs:10000});
    await new Promise((ok,no)=>process.send({type:'test.probe-report',report},error=>error?no(error):ok()));
  } finally {process.disconnect();}
} else {
  test('live Probe CLI requires a named free model and an explicit credential path',()=>{
    assert.equal(probeOptions(['--model',model,'--key-file','fixture']).model,model);
    for(const args of [['--model','openrouter/free','--key-file','fixture'],['--model','example/probe','--key-file','fixture'],
      ['--model',model],['--model',model,'--key-file','fixture','--base-url','http://127.0.0.1']]) assert.throws(()=>probeOptions(args));
  });

  test('replay needs the original argument structure, call ID and complete result in order',()=>{
    const id='original',out={success:true,data:{recorded:'requested-id'}};
    const unit={messages:[{role:'assistant',content:[{type:'tool-call',toolCallId:id,toolName:tool,input:{args:{},refSlots:[]}}]},
      {role:'tool',content:[{type:'tool-result',toolCallId:id,toolName:tool,output:{type:'json',value:out}}]}]};
    const call={role:'assistant',tool_calls:[{id,function:{name:tool,arguments:'{"refSlots":[],"args":{}}'}}]};
    const result={role:'tool',tool_call_id:id,content:JSON.stringify(out)};
    const match=messages=>hasOriginalReplay(messages,unit,{toolCallId:id});
    assert.ok(match([call,result]));
    assert.equal(match([call,{...result,content:JSON.stringify({success:true})}]),false);
    assert.equal(match([call,{...result,tool_call_id:'different'}]),false);
    assert.equal(match([result,call]),false);
    assert.equal(match([{...call,tool_calls:[{id,function:{name:tool,arguments:'{}'}}]},result]),false);
  });

  for(const mode of ['native','final-only','nonzero-price','forbidden']) {
    test('installed Probe acceptance with loopback OpenRouter protocol: '+mode,{timeout:20000},async t=>{
      const work=mkdtempSync(join(realpathSync(tmpdir()),'probe-acceptance-')),root=join(work,'space'),keyFile=join(work,'test.env');
      const invoked=new Set(),traffic={catalog:0,chats:0};
      const server=createServer(async(req,res)=>{
        assert.equal(req.headers.authorization,undefined);
        if(req.url==='/api/v1/models') {
          traffic.catalog++;
          res.writeHead(200,{'content-type':'application/json'});
          res.end(JSON.stringify({data:[{id:model,supported_parameters:['tools'],context_length:65536,
            pricing:{prompt:'0',completion:'0',image:mode==='nonzero-price'?'0.001':'0'}}]}));
          return;
        }
        assert.equal(req.url,'/api/v1/chat/completions');
        traffic.chats++;
        if(mode==='forbidden') {res.writeHead(401,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:canary,code:401}}));return;}
        const chunks=[];for await(const chunk of req) chunks.push(chunk);
        const wire=JSON.parse(Buffer.concat(chunks));
        assert.equal(wire.model,model);
        assert.deepEqual(wire.provider,{require_parameters:true,allow_fallbacks:false,max_price:{prompt:0,completion:0,request:0,image:0}});
        const text=wire.messages.map(m=>typeof m.content==='string'?m.content:'').join('\n');
        const seen=text.match(/Probe event (alpha|beta) \/ ([a-zA-Z0-9:-]+)/);
        const mutate=mode==='native' && seen && !invoked.has(seen[2]) && wire.tools.some(t=>t.function.name===tool);
        if(mutate) invoked.add(seen[2]);
        const delta=mutate ? {tool_calls:[{index:0,id:canary+'-'+seen[1],type:'function',
          function:{name:tool,arguments:JSON.stringify({args:{},refSlots:[]})}}]} : {content:canary};
        const finish=mutate?'tool_calls':'stop';
        const frame=(part,reason)=>'data: '+JSON.stringify({id:'local',created:1,model,object:'chat.completion.chunk',
          choices:[{index:0,delta:part,finish_reason:reason,native_finish_reason:reason}]})+'\n\n';
        res.writeHead(200,{'content-type':'text/event-stream'});
        res.end(frame({role:'assistant',...delta},null)+frame({},finish)+'data: [DONE]\n\n');
      });
      let child;
      try {
        provisionHostSpace(root);
        if(mode!=='nonzero-price') writeFileSync(keyFile,'OPENROUTER_API_KEY='+canary+'\n',{mode:0o600});
        server.listen(0,'127.0.0.1');await once(server,'listening');
        child=startHostProcess({root,entry:fileURLToPath(import.meta.url),args:['--loopback-child',root,'http://127.0.0.1:'+server.address().port,keyFile],
          stdio:['ignore','ignore','pipe','ipc']});
        let report,detail='';
        child.child.on('message',m=>{if(m.type==='test.probe-report')report=m.report;});
        child.child.stderr.on('data',b=>{detail=(detail+b).slice(-2000);});
        t.signal.addEventListener('abort',()=>child.child.kill('SIGKILL'),{once:true});
        assert.equal((await child.exited).code,0,detail);
        assert.ok(report);
        assert.equal(JSON.stringify(report).includes(canary),false);
        assert.ok(traffic.catalog>0);
        if(mode==='native') {
          assert.equal(report.status,'PASS',JSON.stringify(report));
          assert.equal(invoked.size,2);
          assert.equal(report.outbox.sourceRequestId,report.agents.alpha.requestId);
          assert.equal(report.outbox.recipientRequestId,report.agents.beta.requestId);
          assert.equal(report.resourcesReleased,true);
          for(const row of Object.values(report.agents)) {
            assert.equal(row.effects,1);assert.equal(row.operationCount,1);assert.equal(row.nativeFact,true);
            assert.ok(row.replayModelRequestId && row.replayModelRequestId!==row.originalModelRequestId);
          }
        } else if(mode==='final-only') {
          assert.equal(report.status,'FAIL');assert.equal(report.reason,'PROBE_NOT_RECORDED');
          assert.equal(report.agents.beta.wireSends,0);assert.equal(invoked.size,0);
        } else if(mode==='forbidden') {
          assert.equal(report.status,'INCOMPLETE');assert.equal(report.reason,'PROVIDER_AUTH_OR_CONFIG_ERROR');
          assert.ok(report.agents.alpha.httpStatuses['401']>0);
        } else {
          assert.equal(report.status,'INCOMPLETE');assert.equal(report.reason,'FREE_MODEL_UNVERIFIED');
          assert.equal(traffic.chats,0);
        }
      } finally {
        if(child && child.child.exitCode===null && child.child.signalCode===null) {child.child.kill('SIGKILL');await child.exited;}
        await new Promise(ok=>server.close(ok));rmSync(work,{recursive:true,force:true});
      }
    });
  }
}
