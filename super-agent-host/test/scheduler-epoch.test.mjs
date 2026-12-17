import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp,readFile,realpath,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { AgentDriver } from '@aotui/agent-driver';
import { openOfficeService } from '@aotui/office-app/service';
import { openHostFromParent,provisionHostSpace } from '../src/storage/index.mjs';
import { startHostProcess } from '../src/launcher/index.mjs';
import { modelKeyFiles } from '../src/model/profiles.mjs';
import { createCompanies } from '../src/human-api/companies.mjs';
import { createScheduler } from '../src/agent/scheduler.mjs';
import { scriptedCompanyNames } from './fixtures/office-company.mjs';

function waitFor(owner,type) {
  return new Promise((ok,fail)=>{
    const timer=setTimeout(()=>{done();fail(Error('Host did not reach '+type));},9000);
    function done(){clearTimeout(timer);owner.child.off('message',got);owner.child.off('exit',early);}
    function got(msg){if (msg?.type===type){done();ok(msg);}}
    function early(){done();fail(Error('Host exited before '+type));}
    owner.child.on('message',got);owner.child.once('exit',early);
  });
}

if (['crash-at-prepare','withhold-first-terminal-f'].includes(process.argv[2])) {
  const root=process.argv[3];
  const store=await openHostFromParent(root);
  const office=await openOfficeService({dbPath:join(root,'office.sqlite'),spaceId:store.spaceId,hostEpoch:store.hostEpoch,launchId:store.launchId});
  const vault=modelKeyFiles(root),events={invalidate(){}};
  const companies=createCompanies({store,office,vault,events});
  const {profile}=companies.modelProfile({}, {}, {operationKey:'p',apiKey:'local-epoch-fixture',providerId:'compatible',modelId:'fixture',baseURL:process.argv[4]});
  const company=await companies.createCompany({}, {}, {operationKey:'c',name:'Epoch',overview:'Local test',modelProfileId:profile.profileId,
    employeeNames:scriptedCompanyNames});
  const {tenantId}=company;
  await office.sendChiefMessage(tenantId,{operationKey:'m',content:'Original request across process exit'});
  const crashOffice={...office,async prepareWorker(binding) {
    await office.prepareWorker(binding);
    const [reserved]=store.listResources(binding.agentId);
    if (reserved?.status!=='reserved' || reserved.runtimeInstanceId!==null) throw Error('Missing original pre-launch reservation');
    process.send({type:'durable-preparation',tenantId,hostEpoch:store.hostEpoch});
    // The parent terminates this actual process after both databases have committed.
    await new Promise(()=>{});
  }};
  const arms=new Map();
  let original;
  const transientStore={...store,
    armOperation(input) {
      const arm=store.armOperation(input);
      arms.set(input.operationId,(arms.get(input.operationId)??0)+1);
      return arm;
    },
    recordOperationFact(input) {
      if (!original && input.runtimeTerminal && input.result?.status==='completed') {
        original=input;
        throw Object.assign(Error('Simulated unavailable first commit'),{code:'EXECUTION_RECORD_UNCONFIRMED'});
      }
      const saved=store.recordOperationFact(input);
      if (original && input.factId===original.factId) {
        const first=original;original={factId:'already-verified'};
        process.send({type:'original-f-committed',exact:input.operationId===first.operationId && input.result===first.result,
          factId:input.factId,arms:arms.get(first.operationId),committedFacts:store.getOperationFacts(first.operationId).map(row=>row.factId),
          recordRef:saved.recordRef,status:store.getOperation(first.operationId).status});
      }
      return saved;
    }};
  const crash=process.argv[2]==='crash-at-prepare';
  const scheduler=createScheduler({store:crash?store:transientStore,vault,events,root,office:crash?crashOffice:office});
  await scheduler.start();
} else {
  test('a real predecessor death between Office launch preparation and Worker binding unblocks the original accepted request', {
    timeout:20000,skip:typeof AgentDriver.prototype.closeAndDrain!=='function' && 'Candidate managed platform is required',
  },async()=>{
    const provider=createServer(async(req,res)=>{
      for await (const _ of req) { /* Read the entire local transport. */ }
      const frame=(delta,finish_reason)=>'data: '+JSON.stringify({id:'loopback',model:'fixture',object:'chat.completion.chunk',
        choices:[{index:0,delta,finish_reason}]})+'\n\n';
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.end(frame({role:'assistant',content:'Received the retained Office update.'},null)+frame({},'stop')+'data: [DONE]\n\n');
    });
    provider.listen(0,'127.0.0.1');await once(provider,'listening');
    const dir=await realpath(await mkdtemp(join(tmpdir(),'aotui-scheduler-epoch-'))),root=join(dir,'space'),descriptor=join(dir,'endpoint.json');
    const stdio=['ignore','ignore','pipe','ipc'];
    let first,second;
    try {
      provisionHostSpace(root);
      first=startHostProcess({root,entry:fileURLToPath(import.meta.url),args:['crash-at-prepare',root,'http://127.0.0.1:'+provider.address().port+'/v1'],stdio});
      const original=await waitFor(first,'durable-preparation');
      first.child.kill('SIGKILL');await first.exited;
      second=startHostProcess({root,entry:fileURLToPath(new URL('../src/daemon.mjs',import.meta.url)),args:['--data-dir',root,'--descriptor',descriptor],stdio});
      await waitFor(second,'aotui.ready');
      const {apiUrl,token}=JSON.parse(await readFile(descriptor));
      const api=async path=>(await fetch(apiUrl+'/tenants/'+original.tenantId+'/'+path,{headers:{'x-aotui-local-token':token}})).json();
      let state;
      for(let i=0;i<80;i++){ state=(await api('chief/messages')).items[0]?.dispatchState; if(state==='handoff_completed')break;await delay(100); }
      assert.equal(state,'handoff_completed');
      assert.ok((await api('governance/host')).hostEpoch>original.hostEpoch);
    } finally {
      if (first && first.child.exitCode===null && first.child.signalCode===null) {first.child.kill('SIGKILL');await first.exited;}
      if (second?.child.connected) second.child.send({type:'aotui.shutdown'});
      if (second) await second.exited;
      await new Promise(ok=>provider.close(ok));await rm(dir,{recursive:true,force:true});
    }
  });
  test('the live scheduler retries an original Runtime F after its first commit fails, with a single Worker dispatch', {
    timeout:18000,skip:typeof AgentDriver.prototype.closeAndDrain!=='function' && 'Candidate managed platform is required',
  },async()=>{
    let requests=0;
    const provider=createServer(async(req,res)=>{
      const chunks=[];for await(const c of req) chunks.push(c);
      const wire=JSON.parse(Buffer.concat(chunks));
      const tool=requests++===0 && wire.tools?.find(t=>t.function.name==='office-Home-open_detail');
      const frame=(delta,finish_reason)=>'data: '+JSON.stringify({id:'f-test-'+requests,model:'fixture',object:'chat.completion.chunk',
        choices:[{index:0,delta,finish_reason}]})+'\n\n';
      const delta=tool?{role:'assistant',tool_calls:[{index:0,id:'original',type:'function',function:{name:tool.function.name,
        arguments:JSON.stringify({args:{target:'office.home.conversations[0]'},refSlots:['target']})}}]}:{role:'assistant',content:'Done.'};
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.end(frame(delta,null)+frame({},tool?'tool_calls':'stop')+'data: [DONE]\n\n');
    });
    provider.listen(0,'127.0.0.1');await once(provider,'listening');
    const dir=await realpath(await mkdtemp(join(tmpdir(),'aotui-real-retained-f-'))),root=join(dir,'space');
    let owner;
    try {
      provisionHostSpace(root);
      owner=startHostProcess({root,entry:fileURLToPath(import.meta.url),args:['withhold-first-terminal-f',root,
        'http://127.0.0.1:'+provider.address().port+'/v1'],stdio:['ignore','ignore','pipe','ipc']});
      const proof=await waitFor(owner,'original-f-committed');
      assert.equal(proof.exact,true);assert.equal(proof.arms,1);
      assert.deepEqual(proof.committedFacts,[proof.factId]);assert.equal(proof.status,'succeeded');
      assert.match(proof.recordRef,/^execution:\d+$/);
    } finally {
      if (owner && owner.child.exitCode===null && owner.child.signalCode===null) {owner.child.kill('SIGKILL');await owner.exited;}
      await new Promise(ok=>provider.close(ok));await rm(dir,{recursive:true,force:true});
    }
  });
}
