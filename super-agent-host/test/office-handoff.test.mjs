import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentDriver } from '@aotui/agent-driver';

// A controlled provider exercises the normal HTTP/SSE boundary without using an account or network model.
test('cold Office handoff needs a real published Home in the model request', {timeout:55000,
  skip: typeof AgentDriver.prototype.closeAndDrain !== 'function' && 'Candidate managed platform is required'}, async () => {
  const title='本地交接核验-81e537';
  const wires=[];
  const provider=createServer(async (req,res)=>{
    const chunks=[]; for await(const c of req) chunks.push(c);
    const input=JSON.parse(Buffer.concat(chunks));
    const view = input.messages.map(m=>typeof m.content==='string'?m.content:'').join('\n');
    const tools=input.tools?.map(t=>t.function?.name)??[];
    const home=view.includes('[Owner](conversations[0]:EntityRef)') && view.includes('1 unread');
    wires.push({sawTitle:view.includes(title),home,tools});
    const frame=(delta,finish_reason)=>'data: '+JSON.stringify({id:'local-'+wires.length,object:'chat.completion.chunk',created:1,
      model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    const open = wires.length===1 && home && tools.find(name=>name==='office-Home-open_detail');
    const answer = open ? {role:'assistant',tool_calls:[{index:0,id:'open-owner-dm',type:'function',
      function:{name:open,arguments:JSON.stringify({args:{target:'office.home.conversations[0]'},refSlots:['target']})}}]} :
      {role:'assistant',content:'已在当前 Office 查阅请求。'};
    res.end(frame(answer,null)+frame({},open?'tool_calls':'stop')+'data: [DONE]\n\n');
  });
  provider.listen(0,'127.0.0.1'); await once(provider,'listening');
  const dir=await realpath(await mkdtemp(join(tmpdir(),'aotui-office-handoff-')));
  const descriptor=join(dir,'api.json');
  const backend=spawn(process.execPath,[fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url)),
    '--data-dir',join(dir,'space'),'--descriptor',descriptor],{stdio:['ignore','pipe','pipe']});
  const exit=once(backend,'exit');
  let diagnostics='';
  backend.stderr.on('data',b=>diagnostics+=b.toString().slice(0,500));
  try {
    await Promise.race([once(backend.stdout,'data',{signal:AbortSignal.timeout(12000)}),exit.then(()=>{throw Error('Launcher stopped: '+diagnostics);})]);
    const {apiUrl,token}=JSON.parse(await readFile(descriptor));
    async function call(path,body) {
      const res=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-aotui-local-token':token},
        ...(body && {body:JSON.stringify(body)})});
      const data=await res.json(); assert.ok(res.ok,JSON.stringify(data));return data;
    }
    const {profile}=await call('system/model-profiles',{operationKey:'profile',providerId:'compatible',modelId:'fixture',
      baseURL:'http://127.0.0.1:'+provider.address().port+'/v1',apiKey:'loopback-fixture'});
    const company=await call('companies',{operationKey:'company',name:'本地公司',overview:'技术联调',departmentName:'执行部',
      modelProfileId:profile.profileId,employeeNames:{chief:'Chief',router:'Router',executor:'Executor'}});
    assert.equal(company.status,'ready');
    const path='tenants/'+company.tenantId+'/';
    await call(path+'chief/messages',{operationKey:'target',content:title});
    let status, state;
    for(let i=0;i<120;i++){
      const [messages,host]=await Promise.all([call(path+'chief/messages'),call(path+'governance/host')]);
      status=messages.items[0].dispatchState;
      state=host.agents.find(a=>a.role==='chief').activity;
      if(status==='handoff_completed' && wires.some(w=>w.sawTitle)) break;
      if(['context_blocked','provider_auth_or_config_error','resource_blocked'].includes(state.blockingReason)) break;
      await delay(140);
    }
    assert.equal(status,'handoff_completed',JSON.stringify({wires,state,diagnostics}));
    assert.ok(wires[0]?.home && wires[0]?.tools.includes('office-Home-open_detail'),JSON.stringify({wires,state,diagnostics}));
    assert.ok(wires.some(w=>w.sawTitle && w.tools.some(name=>name.includes('Conversation'))),JSON.stringify({wires,state,diagnostics}));
    assert.equal(state.pendingAttentionCount,0);
  } finally {
    backend.kill('SIGTERM'); await exit;
    await new Promise(ok=>provider.close(ok));
    await rm(dir,{recursive:true,force:true});
  }
});
