import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as runtime from '@aotui/runtime';
import * as adapter from '@aotui/agent-driver-adapter';
import { openOfficeService } from '@aotui/office-app/service';
import { createManagedDriver } from '../src/agent/managed-driver.mjs';
import { productApplications } from '../src/agent/product-applications.mjs';
import { createScheduler } from '../src/agent/scheduler.mjs';
import { createCompanies } from '../src/human-api/companies.mjs';
import { startHostProcess } from '../src/launcher/index.mjs';
import { modelKeyFiles } from '../src/model/profiles.mjs';
import { openHostFromParent, provisionHostSpace } from '../src/storage/index.mjs';

const file = fileURLToPath(import.meta.url);
const failure = (code) => Object.assign(Error(code), {code});
async function until(label, check, timeout = 10000) {
  const end = Date.now() + timeout;
  do { const value = await check(); if (value) return value; await delay(35); } while (Date.now() < end);
  assert.fail('Timed out waiting for ' + label);
}
async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
async function closeServer(server) {
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
async function workerCall(launch, message, restoredEndpoint) {
  const url = new URL(restoredEndpoint ?? launch.config.office.endpoint);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/office-worker');
  const reply = await fetch(url, {method:'POST', redirect:'error',
    headers:{'content-type':'application/json',authorization:'Bearer ' + launch.config.office.credential},
    body:JSON.stringify(message)});
  return reply.json();
}

// Pause just the installed Office module's scheduled refresh inside its actual Worker.
// Runtime turns, observations, publication and the Service lease clock keep running.
function timedOffice(root) {
  const pause = join(root,'pause-office-tick'), observed = join(root,'paused-office-tick');
  const slowTool=join(root,'slow-office-tool'), tickDuringTool=join(root,'tick-during-tool');
  const entry = join(root,'timed-office.mjs');
  writeFileSync(entry, `
    import { existsSync, writeFileSync } from 'node:fs';
    export { default } from ${JSON.stringify(import.meta.resolve('@aotui/office-app'))};
    const later=globalThis.setTimeout;
    globalThis.setTimeout=(callback, ms, ...args)=>{
      if(ms!==750) return later(callback,ms,...args);
      function tick() {
        if (!existsSync(${JSON.stringify(pause)})) {
          if (existsSync(${JSON.stringify(slowTool)})) writeFileSync(${JSON.stringify(tickDuringTool)},'scheduled');
          return callback(...args);
        }
        if (!existsSync(${JSON.stringify(observed)})) writeFileSync(${JSON.stringify(observed)},'paused');
        return later(tick,30);
      }
      return later(tick,ms);
    };
  `, {mode:0o600});
  return {entry,pause,observed,slowTool,tickDuringTool};
}

async function openFixture(root, leaseCase) {
  const store = await openHostFromParent(root);
  const options = {dbPath:join(root,'office.sqlite'),spaceId:store.spaceId,hostEpoch:store.hostEpoch,launchId:store.launchId};
  let service = await openOfficeService(options);
  const vault = modelKeyFiles(root), events = {invalidate(){}};
  const launches = [], acks = [], releases = [], outbox = [], accepted = [], publications = [], responses = [], wires = [];
  const attempts = new Map(), messageForNextTurn = new Map(), holds = new Map(), desktops = new Map();
  const holdRuntime = new Set(), runtimeRelease = new Map(), closeReports = new Map();
  const network = {dropHealthyAt:null,failSnapshot:false,restoredEndpoint:null};
  const timer = leaseCase && timedOffice(root);
  const relay = createServer(async(req,res) => {
    try {
      const chunks=[]; for await(const chunk of req) chunks.push(chunk);
      const message=JSON.parse(Buffer.concat(chunks));
      const launch=launches.find(row => req.headers.authorization === 'Bearer ' + row.config.office.credential);
      assert.ok(launch);
      const [registrationId, projection]=message.args;
      if(message.method==='open_detail' && network.navigationGate) {
        writeFileSync(timer.slowTool,'original navigation pending');
        await network.navigationGate;
        rmSync(timer.slowTool,{force:true});
      }
      const lost = message.method==='projection' && projection.healthy && projection.asOfSeq===network.dropHealthyAt;
      const unavailable = network.failSnapshot && message.method==='snapshot';
      const result = lost || unavailable ? {ok:false,code:'OFFICE_SERVICE_UNAVAILABLE',message:'Fixture transport unavailable.'} :
        await workerCall(launch,message,network.restoredEndpoint);
      if(message.method==='register' && result.ok) launch.registrations.add(result.result.registrationId);
      if(message.method==='projection') acks.push({launch,registrationId,projection,committed:result.ok});
      res.setHeader('content-type','application/json');res.end(JSON.stringify(result));
    } catch {res.destroy();}
  });
  const relayEndpoint = await listen(relay)+'/office-worker';
  const observedOffice = new Proxy({}, {get(_obj, name) {
    if(name==='prepareWorker') return async binding => {
      const original=await service.prepareWorker(binding);
      launches.push({...original,binding,registrations:new Set()});
      return leaseCase ? {...original,config:{office:{...original.config.office,endpoint:relayEndpoint}}} : original;
    };
    if(name==='bindWorkerInstance') return async (id,instanceId) => {
      await service.bindWorkerInstance(id,instanceId);
      launches.find(row=>row.bindingId===id).instanceId=instanceId;
    };
    if(name==='captureAttentionPublication') return async input => {
      const capture=await service.captureAttentionPublication(input);
      if(capture.source?.requestIds.length) publications.push({input,row:capture.source});
      return capture;
    };
    if(name==='listPendingAttentions') return async (...args) => {
      const rows=await service.listPendingAttentions(...args);outbox.push(...rows);return rows;
    };
    if(name==='onAppInstanceReleased') return async proof => {
      const mode=holds.get(proof.agentId);
      releases.push({...proof,mode});
      if(mode==='before-office') throw failure('FIXTURE_RELEASE_NOT_DELIVERED');
      await service.onAppInstanceReleased(proof);
      if(mode==='after-office') throw failure('FIXTURE_RELEASE_ACK_LOST');
    };
    return (...args) => service[name](...args);
  }});
  const host = {...store,
    recordDesktopCloseReport(input) {
      const result=store.recordDesktopCloseReport(input);
      closeReports.set(input.agentId,(closeReports.get(input.agentId)??0)+1);
      return result;
    },
    acceptAttention(auth,input) {
      const saved=store.acceptAttention(auth,input);accepted.push({...input,attentionId:saved.attentionId});return saved;
    },
    armModelAttempt(input) {
      const saved=store.armModelAttempt(input);attempts.set(input.inputDigest,input);return saved;
    },
    recordAcceptedResponse(input) {
      const saved=store.recordAcceptedResponse(input);responses.push({id:input.requestId,members:input.coveredAttentionIds,operations:saved.operations});return saved;
    }};
  const provider=createServer(async (req,res) => {
    const chunks=[];for await(const chunk of req) chunks.push(chunk);
    const bytes=Buffer.concat(chunks), wire=JSON.parse(bytes);
    const attempt=attempts.get(createHash('sha256').update(bytes).digest('hex'));
    if(!attempt) {res.writeHead(409);res.end();return;}
    const visible=wire.messages.filter(m=>m.role==='user'&&typeof m.content==='string').map(m=>m.content).join('\n');
    const conversationViews=[...visible.matchAll(/<view\b([^>]*)>([\s\S]*?)<\/view>/g)].filter(match=>match[1].includes('view_type="Conversation"'));
    const wanted=messageForNextTurn.get(attempt.agentId);
    const found=visible.match(/\[Owner\]\(([^)]+):EntityRef\)/);
    const native=wire.tools?.find(t=>t.function.name==='office-Home-open_detail');
    const open=wanted && !wanted.opened && attempt.attentionIds.length===1 && found && native;
    const notes=visible.match(/<attention_events>[\s\S]*?<\/attention_events>/)?.[0] ?? '';
    const row={agentId:attempt.agentId,requestId:attempt.requestId,hasHome:!!found,members:attempt.attentionIds,notes,
      sawContent:!!wanted && conversationViews.some(match=>match[2].includes(wanted.content))};
    if(open) wanted.opened=attempt.requestId;
    wires.push(row);
    const delta=open ? {role:'assistant',tool_calls:[{index:0,id:'open-'+attempt.requestId,type:'function',function:{
      name:native.function.name,arguments:JSON.stringify({args:{target:'office.home.'+found[1]},refSlots:['target']})}}]} :
      {role:'assistant',content:'Reviewed Office.'};
    const frame=(part,why)=>'data: '+JSON.stringify({id:attempt.requestId,object:'chat.completion.chunk',model:wire.model,
      choices:[{index:0,delta:part,finish_reason:why}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});res.end(frame(delta,null)+frame({},open?'tool_calls':'stop')+'data: [DONE]\n\n');
  });
  const url=await listen(provider)+'/v1';
  const companyApi=createCompanies({store,office:observedOffice,vault,events});
  const {profile}=companyApi.modelProfile({}, {}, {operationKey:'profile',providerId:'compatible',modelId:'fixture',baseURL:url,apiKey:'fixture-only'});
  const makeCompany=async key => {
    const record=await companyApi.createCompany({}, {}, {operationKey:key,name:key,overview:'Release bridge fixture.',
      modelProfileId:profile.profileId,employeeNames:{companyHead:'Chief',orgDesignHead:'Router',generalExecutor:'Executor'}});
    const {tenantId}=record;
    const chief=(await service.readOrganization(tenantId)).employees.find(e=>e.isCompanyHead);
    return {tenantId,...chief};
  };
  class RealSource extends adapter.SemanticAOTUIDrivenSource {
    constructor(desktop,...args) {super(desktop,...args);desktops.set(desktop.id,desktop);}
  }
  const definition=productApplications({office:observedOffice,root,store}).find(app=>app.appDefinitionId==='office');
  const scheduler=createScheduler({store:host,events,vault,root,
    ...(leaseCase ? {applications:[{...definition,modulePath:timer.entry}]} : {office:observedOffice}),
    idleTimeoutMs:leaseCase?50000:4000,maxConcurrentRuns:2,maxWorkers:2,
    platformFactory:async()=>({...runtime,...adapter,SemanticAOTUIDrivenSource:RealSource,createManagedDriver,
      createRuntime(config) {
        const journal=config.managedExecution;
        return runtime.createRuntime({...config,managedExecution:{...journal,onAppResourcesReleased(proof) {
          const launch=launches.find(l=>l.instanceId===proof.instanceId);
          if(launch && holdRuntime.has(launch.binding.agentId)) {
            runtimeRelease.set(proof.instanceId,{proof,deliver:()=>journal.onAppResourcesReleased(proof)});
          } else journal.onAppResourcesReleased(proof);
        }}});
      }})});
  const send=(company,key,content=key)=>service.sendChiefMessage(company.tenantId,{operationKey:key,content}).then(x=>x.message);
  const state=async (company,id)=>(await service.listChiefMessages(company.tenantId)).items.find(m=>m.messageId===id)?.dispatchState;
  async function observe(company) {
    const desktop=desktops.get(store.getAgent(company.agentId).desktopId);
    const app=desktop.listApps().find(a=>a.installationId==='office' && a.status==='running');
    assert.ok(app);
    const running=desktop.getRunningApp(app.appId,app.instanceId);
    assert.equal(running.status,'ready');
    const turn=desktop.beginTurn();
    try {
      const result=await turn.observe([running.app]);
      assert.equal(result.status,'observed');const first=result.apps[0];assert.equal(first.status,'observed');
      return {instanceId:app.instanceId,home:first.observation.views.find(v=>v.type==='Home'),sample:first.observation.sample};
    } finally {turn.release();}
  }
  async function complete(company,message) {
    await until('original Office handoff',async()=>await state(company,message.messageId)==='handoff_completed');
    const wanted=messageForNextTurn.get(company.agentId);
    const followup=await until('settled Final with the original Owner message in the observed conversation',()=>{
      const wire=wires.find(w=>w.agentId===company.agentId && w.sawContent && w.requestId!==wanted.opened);
      const request=wire && store.getModelRequest(wire.requestId);
      return request?.status==='accepted' && store.getRunSettlement(company.agentId,request.runId)?.kind==='normal-final' && request;
    });
    const model=responses.find(x=>x.id===wanted.opened);
    assert.equal(model.members.length,1);
    const [member]=model.members, event=accepted.find(x=>x.attentionId===member);
    assert.ok(event && event.agentId===company.agentId);
    assert.equal(responses.filter(x=>x.members?.includes(member)).length,1);
    assert.equal(wires.filter(w=>w.members.includes(member)).length,1);
    const p=publications.find(x=>x.row.requestIds.includes(event.requestId));
    const wire=wires.find(w=>w.requestId===model.id);
    assert.ok(p && wire.hasHome && wire.sawContent);
    assert.ok(wire.notes.includes('type="message"') && wire.notes.includes('From Owner.'));
    assert.ok(!wire.notes.includes(wanted.content));
    assert.ok(!wire.notes.includes(event.requestId));
    assert.ok(store.getModelRequest(model.id).anchor.content.includes('authorized application attention'));
    assert.equal(store.getRunSettlement(company.agentId,store.getModelRequest(model.id).runId).kind,'tool-round');
    const originals=new Set(outbox.filter(row=>row.agentId===company.agentId && row.homeProjectionSeq===p.row.homeProjectionSeq).map(row=>row.requestId));
    assert.deepEqual([...originals],[event.requestId]);
    const {operationId,toolCallId}=model.operations[0];
    assert.equal(store.getOperation(operationId).status,'succeeded');
    assert.equal(toolCallId,'open-'+model.id);
    return {messageId:message.messageId,requestId:event.requestId,attentionId:member,modelRequestId:model.id,
      instanceId:p.input.runtimeInstanceId,registration:p.row.registrationId,watermark:p.row.homeProjectionSeq,operationId,
      followupRequestId:followup.requestId};
  }
  return {store,service:()=>service,async restartService() {await service.close();service=await openOfficeService(options);},
    async reconnectTransport(company) {
      // A fresh public Service chooses a new loopback port. Retarget only the test-side transport to
      // the same trusted Office authority; the live App, its credential and its registration protocol stay original.
      const standby=(await service.readOrganization(company.tenantId)).employees.find(e=>e.name==='Router');
      const inst=store.getInstallation(standby.agentId,'office');
      const locator=await service.prepareWorker({tenantId:company.tenantId,employeeId:standby.employeeId,agentId:standby.agentId,
        installationId:inst.installationId,incarnationId:inst.incarnationId,grantId:inst.grantId});
      try {network.restoredEndpoint=locator.config.office.endpoint;}
      finally {await service.discardUnstartedWorker(locator.bindingId);}
    },
    repeatWorkerCall:(launch,command)=>workerCall(launch,command,network.restoredEndpoint),
    scheduler,launches,acks,releases,holds,holdRuntime,runtimeRelease,closeReports,accepted,publications,responses,wires,network,timer,messageForNextTurn,
    observe,send,state,makeCompany,complete,async close() {
      holds.clear();holdRuntime.clear();network.dropHealthyAt=null;network.failSnapshot=false;
      if(timer) rmSync(timer.pause,{force:true});
      try {await scheduler.close();} finally {
        await service.close();store.close();await Promise.all([closeServer(provider),closeServer(relay)]);
      }
    }};
}

async function coldScenario(root) {
  const f=await openFixture(root,false);
  try {
    const companies=await Promise.all(['first','second'].map(key=>f.makeCompany(key)));
    for(const company of companies) {
      f.holds.set(company.agentId,'before-office');
      await f.send(company,'warm-'+company.tenantId);
    }
    const [first,second]=companies;
    f.holdRuntime.add(first.agentId);
    await f.scheduler.start();
    await until('unconfirmed individual App release after the real Desktop close',()=>f.runtimeRelease.size===1 &&
      f.scheduler.activity(first).hostStatus.primary==='ResourceBlocked' && f.scheduler.lastCloseReport(first.agentId)?.resourcesReleased,16000);
    const [withheld]=f.runtimeRelease.values();
    const original=f.launches.find(l=>l.instanceId===withheld.proof.instanceId);
    const early=await f.send(first,'after-release','Office release, original Owner event 0');
    assert.equal(early.dispatchState,'saved');
    assert.equal(withheld.proof.resourcesReleased,true);
    assert.equal(f.store.listReleaseProofs().some(p=>p.runtimeInstanceId===original.instanceId),false);
    const originalResource=f.store.listResources(first.agentId).find(r=>r.runtimeInstanceId===original.instanceId);
    assert.ok(originalResource && originalResource.status!=='released');
    assert.equal(f.releases.some(p=>p.runtimeInstanceId===original.instanceId),false);
    assert.deepEqual(await f.service().listPendingAttentions(),[]);
    await assert.rejects(f.service().prepareWorker(original.binding),{code:'RELEASE_UNVERIFIED'});
    await until('the bounded automatic close checks before any individual App proof',()=>f.closeReports.get(first.agentId)===3 &&
      f.scheduler.activity(first).hostStatus.primary==='ResourceBlocked',10000);
    assert.equal(await f.state(first,early.messageId),'saved');
    const closedChecksBeforeProof=f.closeReports.get(first.agentId);
    f.holdRuntime.delete(first.agentId);withheld.deliver();
    assert.equal(f.store.getResource(originalResource.resourceRunId).status,'released');
    await until('both real automatic idle closes and withheld release callbacks',()=>companies.every(c=>
      f.releases.some(p=>p.agentId===c.agentId) && f.scheduler.lastCloseReport(c.agentId)?.resourcesReleased===true &&
      f.scheduler.activity(c).hostStatus.primary==='Dormant'),16000);
    const starts=companies.map(c=>f.launches.find(l=>l.binding.agentId===c.agentId));
    const proofs=companies.map(c=>f.releases.find(p=>p.agentId===c.agentId));
    for(const [i,proof] of proofs.entries()) {
      const resource=f.store.listResources(companies[i].agentId).find(r=>r.runtimeInstanceId===proof.runtimeInstanceId);
      assert.equal(resource.status,'released');assert.equal(resource.lastCloseReport.resourcesReleased,true);
      assert.equal(proof.reason,'close_released');assert.equal(proof.incarnationId,starts[i].binding.incarnationId);
      assert.equal(proof.runtimeInstanceId,starts[i].instanceId);
    }
    assert.deepEqual(new Set(f.store.listReleaseProofs().map(p=>p.runtimeInstanceId)),new Set(starts.map(l=>l.instanceId)));
    // Both original release facts are still undelivered while the actual Office storage Worker and listener restart.
    await f.restartService();
    const messages=[];
    for(const [i,company] of companies.entries()) {
      const content='Office release, original Owner event '+i;
      f.messageForNextTurn.set(company.agentId,{content});
      messages.push(await f.send(company,'after-release',content));
      if(i===0) assert.equal(messages[i].messageId,early.messageId);
      assert.equal(messages[i].dispatchState,'saved');
      await assert.rejects(f.service().prepareWorker(starts[i].binding),{code:'RELEASE_UNVERIFIED'});
    }
    assert.deepEqual(await f.service().listPendingAttentions(),[]);
    assert.equal(f.launches.length,2);
    await assert.rejects(f.service().onAppInstanceReleased({...proofs[0],runtimeInstanceId:proofs[1].runtimeInstanceId}),{code:'WORKER_BINDING_UNVERIFIED'});
    await assert.rejects(f.service().onAppInstanceReleased({...proofs[0],incarnationId:proofs[1].incarnationId}),{code:'WORKER_BINDING_UNVERIFIED'});
    await assert.rejects(f.service().onAppInstanceReleased({...proofs[0],hostEpoch:proofs[0].hostEpoch+1}),{code:'INVALID_RELEASE_PROOF'});
    assert.deepEqual(await f.service().listPendingAttentions(),[]);
    f.holds.set(first.agentId,'after-office'); f.scheduler.wake();
    const a=await f.complete(first,messages[0]);
    assert.notEqual(a.instanceId,starts[0].instanceId);
    // Office applied the first release. Its return acknowledgement is still absent at the Host.
    assert.ok(f.store.listReleaseProofs().some(p=>p.runtimeInstanceId===starts[0].instanceId));
    assert.equal(await f.state(second,messages[1].messageId),'saved');
    assert.equal(f.launches.filter(l=>l.binding.agentId===second.agentId).length,1);
    await assert.rejects(f.service().prepareWorker(starts[1].binding),{code:'RELEASE_UNVERIFIED'});
    await f.service().onAppInstanceReleased(proofs[0]);   // Original duplicate after replacement is already active.
    const active=f.launches.find(l=>l.instanceId===a.instanceId);
    assert.equal((await f.service().readPublishedAttention({bindingId:active.bindingId,runtimeInstanceId:a.instanceId,requestIds:[a.requestId]})).registrationId,a.registration);
    const retired=f.publications.find(p=>p.input.runtimeInstanceId===starts[0].instanceId);
    const late=await workerCall(starts[0],{method:'renew',args:[retired.row.registrationId]},active.config.office.endpoint);
    assert.equal(late.code,'OFFICE_WORKER_UNAUTHORIZED');
    await assert.rejects(f.service().prepareWorker(active.binding),{code:'RELEASE_UNVERIFIED'});
    f.holds.delete(first.agentId);f.scheduler.wake();
    await until('original release acknowledgement retried after Office commit',()=>!f.store.listReleaseProofs().some(p=>p.runtimeInstanceId===starts[0].instanceId));
    assert.ok(f.store.listReleaseProofs().some(p=>p.runtimeInstanceId===starts[1].instanceId));
    f.holds.delete(second.agentId); f.scheduler.wake();
    const b=await f.complete(second,messages[1]);
    assert.notEqual(b.instanceId,starts[1].instanceId);
    for(const [i,company] of companies.entries()) {
      assert.equal((await f.send(company,'after-release',messages[i].content)).messageId,messages[i].messageId);
      assert.equal(f.launches.filter(l=>l.binding.agentId===company.agentId).length,2);
      assert.equal(await f.state(company,messages[i].messageId),'handoff_completed');
    }
    return {closedChecksBeforeProof,oldInstances:starts.map(l=>l.instanceId),events:[a,b]};
  } finally {await f.close();}
}

async function leaseScenario(root, restart) {
  const f=await openFixture(root,true);
  try {
    const company=await f.makeCompany('leases');
    writeFileSync(f.timer.pause,'freeze background refresh',{mode:0o600});
    for(let i=1;i<=39;i++) await f.send(company,'baseline-'+i);
    await f.scheduler.start();
    const original=await until('actual W40 publication and acknowledgement',()=>f.acks.find(a=>
      a.committed && a.projection.healthy && a.projection.asOfSeq===40));
    await until('all original baseline responsibilities handed off',()=>f.responses.some(r=>r.members?.length) &&
      f.store.getAgent(company.agentId).pendingAttentionCount===0 && f.store.getSession(company.agentId).continuation==='idle');
    await until('the actual Office tick was suspended',()=>existsSync(f.timer.observed));
    // Durable idle can precede release of the Driver's actual Runtime Turn.
    const originalObserved=await until('the original Runtime Turn to release',async()=>{
      try { return await f.observe(company); }
      catch (error) { if (error.code!=='TURN_ACTIVE_EXISTS') throw error; return null; }
    },2500);
    assert.match(originalObserved.home.body,/\b39 unread\b/);
    assert.equal(originalObserved.sample.sourceEpoch,original.projection.sourceEpoch);
    const launch=original.launch, scope={bindingId:launch.bindingId,runtimeInstanceId:launch.instanceId,requestIds:[]};
    // Independently wait on the real Office lease decision, without advancing either clock.
    await until('original Office registration expiry',async()=>!await f.service().readPublishedAttention(scope),18500);
    const content='Fresh E41 Owner detail must pass the original Office handoff.';
    f.messageForNextTurn.set(company.agentId,{content});
    const message=await f.send(company,'E41',content);
    assert.equal(message.dispatchState,'saved');
    if(restart) {
      await f.restartService();
      assert.equal(await f.state(company,message.messageId),'saved');
      assert.equal(await f.service().readPublishedAttention(scope),null);
      assert.deepEqual(await f.service().listPendingAttentions(),[]);
      await f.reconnectTransport(company);
    }
    assert.deepEqual(await f.service().listPendingAttentions(),[]);
    await assert.rejects(f.service().prepareWorker(launch.binding),{code:'RELEASE_UNVERIFIED'});
    assert.equal(f.store.getAgent(company.agentId).pendingAttentionCount,0);
    const staleObserve=await f.observe(company);
    assert.equal(staleObserve.instanceId,originalObserved.instanceId);
    assert.equal(staleObserve.sample.sourceEpoch,originalObserved.sample.sourceEpoch);
    assert.equal(staleObserve.home.body,originalObserved.home.body);
    assert.equal((await f.repeatWorkerCall(launch,{method:'renew',args:[original.registrationId]})).code,'LEASE_EXPIRED');
    assert.equal((await f.repeatWorkerCall(launch,{method:'projection',args:[original.registrationId,original.projection]})).code,'LEASE_EXPIRED');
    f.network.dropHealthyAt=41;
    rmSync(f.timer.pause);
    const unpublished=await until('fresh actual Worker publication with its Office ACK lost',()=>f.acks.find(a=>
      a.registrationId!==original.registrationId && a.projection.healthy && a.projection.asOfSeq===41 && !a.committed));
    assert.equal(unpublished.launch.instanceId,launch.instanceId);
    assert.equal(f.launches.length,1);
    assert.deepEqual(await f.service().listPendingAttentions(),[]);
    const currentObserve=await f.observe(company);
    assert.equal(currentObserve.sample.sourceEpoch,unpublished.projection.sourceEpoch);
    assert.match(currentObserve.home.body,/\b40 unread\b/);
    assert.equal(await f.state(company,message.messageId),'saved');
    f.network.failSnapshot=true;
    const fault=await until('actual newer projection fault acknowledged at the same seq',()=>f.acks.find(a=>
      a.registrationId===unpublished.registrationId && a.projection.asOfSeq===41 && !a.projection.healthy && a.committed));
    assert.ok(fault.projection.attemptNo>unpublished.projection.attemptNo);
    const older=await f.repeatWorkerCall(launch,{method:'projection',args:[unpublished.registrationId,unpublished.projection]});
    assert.equal(older.ok,true);     // Old attempt is idempotently ignored; its healthy flag cannot replace the fault.
    assert.equal(await f.service().readPublishedAttention(scope),null);
    assert.deepEqual(await f.service().listPendingAttentions(),[]);
    assert.equal((await f.repeatWorkerCall(launch,{method:'projection',args:[original.registrationId,original.projection]})).code,'LEASE_EXPIRED');
    let returnNavigation;
    f.network.navigationGate=new Promise(resolve=>{returnNavigation=resolve;});
    try {
      f.network.failSnapshot=false;f.network.dropHealthyAt=null;
      await until('a real refresh tick overlapping the original slow Native navigation',()=>existsSync(f.timer.tickDuringTool));
      assert.equal(await f.state(company,message.messageId),'handoff_completed');
      assert.ok(f.wires.some(w=>w.agentId===company.agentId && w.sawContent && w.members.length===1));
    } finally {returnNavigation();}
    const event=await f.complete(company,message);
    assert.equal(event.watermark,41);assert.equal(event.instanceId,launch.instanceId);
    assert.equal(event.registration,unpublished.registrationId);
    const healthy=f.acks.find(a=>a.registrationId===event.registration && a.projection.healthy && a.committed &&
      a.projection.asOfSeq===41 && a.projection.attemptNo>fault.projection.attemptNo);
    assert.ok(healthy);assert.ok(healthy.projection.sourceEpoch>unpublished.projection.sourceEpoch);
    const confirmed=f.acks.filter(a=>a.registrationId===event.registration && a.projection.healthy && a.committed).map(a=>a.projection);
    assert.ok(confirmed.every((p,i)=>i===0 || p.asOfSeq>=confirmed[i-1].asOfSeq && p.sourceEpoch>=confirmed[i-1].sourceEpoch));
    assert.equal((await f.send(company,'E41',content)).messageId,message.messageId);
    assert.equal(f.launches.length,1);
    return {physicalWorker:launch.instanceId,oldRegistration:original.registrationId,oldWatermark:40,
      expiredObservationEpoch:staleObserve.sample.sourceEpoch,serviceRestarted:restart,testTransportRetargeted:restart,event};
  } finally {await f.close();}
}

if(process.argv[2]==='--release-host') {
  try {
    const evidence=process.argv[4]==='cold' ? await coldScenario(process.argv[3]) :
      await leaseScenario(process.argv[3],process.argv[4]==='lease-restarted');
    await new Promise(resolve=>process.send({type:'release.result',evidence},resolve));
  } catch(error) {
    process.exitCode=1;
    await new Promise(resolve=>process.send({type:'release.error',message:error.stack},resolve));
  } finally {process.disconnect();}
} else {
  for(const [mode,name] of [['cold','lost original idle release and its ACK fence two independent cold Office successors across Service restart'],
    ['lease','actual W40 survives TTL with Runtime observation and only the new healthy W41 ACK admits the original event'],
    ['lease-restarted','restarted Office keeps E41 blocked until the original living Worker reconnects and repairs the same watermark']]) {
    test(name,{timeout:55000},async t=>{
      const dir=mkdtempSync(join(realpathSync(tmpdir()),'office-release-')),root=join(dir,'space');
      let owner,error,evidence,diagnostics='';
      try {
        provisionHostSpace(root);
        owner=startHostProcess({root,entry:file,args:['--release-host',root,mode],stdio:['ignore','ignore','pipe','ipc']});
        owner.child.stderr.on('data',chunk=>{diagnostics=(diagnostics+chunk).slice(-900);});
        owner.child.on('message',m=>{if(m.type==='release.result') evidence=m.evidence;if(m.type==='release.error') error=m.message;});
        t.signal.addEventListener('abort',()=>owner.child.kill('SIGKILL'),{once:true});
        assert.equal((await owner.exited).code,0,error??diagnostics);
        assert.ok(evidence);t.diagnostic(JSON.stringify(evidence));
      } finally {
        if(owner && owner.child.exitCode===null && owner.child.signalCode===null) {owner.child.kill('SIGKILL');await owner.exited;}
        rmSync(dir,{recursive:true,force:true});
      }
    });
  }
}
