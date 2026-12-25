import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createScheduler } from '../src/agent/scheduler.mjs';

function gate() { let open; const promise = new Promise(resolve => {open=resolve;}); return {promise,open}; }
async function until(check) {
  for (let i=0;i<250;i++) { if (check()) return; await delay(5); }
  assert.fail('Timed out waiting for the original scheduler transition');
}
const problem = code => Object.assign(new Error(code),{code});
function fixture(ids, hooks = {}, options = {}) {
  const log = [], agents = new Map(), installs = new Map(), pending = new Map(), resources = new Map(),
    sessions = new Map(), settlements = new Map(), reports = new Map(), proofs = new Map(), desktops = new Map();
  let platformLoads=0, kernels=0, maxPermits=0, scheduler;
  const office = {
    async readOrganization() {await hooks.organization?.(); return {employees:[...agents.keys()].map(employee)};},
    listPendingAttentions:async () => [],
    async prepareWorker(binding) {
      log.push(['office.prepare',binding.agentId]); await hooks.prepare?.(binding);
      return {bindingId:randomUUID(),config:{}};
    },
    async discardUnstartedWorker(bindingId) {log.push(['office.discard',bindingId]);},
    async bindWorkerInstance(bindingId,instanceId) {log.push(['office.bind',bindingId,instanceId]);},
    async onAppInstanceReleased(proof) {log.push(['office.release',proof]);},
    async readPublishedAttention(args) {return {registrationId:'office-lease',homeProjectionSeq:1,sourceEpoch:4,requestIds:args.requestIds};},
  };
  function employee(id) {return {agentId:id,employeeId:'employee-'+id,active:true,name:id,role:'chief'};}
  function add(id,key) {
    pending.get(id).push({agentId:id,attentionId:key,requestId:key,installationId:'office',incarnationId:'inc-'+id,grantId:'grant-'+id});
  }
  for (const id of ids) {
    agents.set(id,{agentId:id,tenantId:'t',desktopId:'desktop-'+id,modelProfileId:'p',controlRevision:1,enabled:true});
    installs.set(id,{agentId:id,installationId:'office',incarnationId:'inc-'+id,grantId:'grant-'+id,grantRevision:1,grantStatus:'active',enabled:true,toolsEnabled:true});
    pending.set(id,[]); sessions.set(id,{continuation:'idle'}); add(id,'notice-'+id);
  }
  const store = {
    health:() => ({status:'healthy'}),getModelProfile:() => ({profileId:'p',revision:1,providerId:'compatible',modelId:'test',credentialRef:'stub',baseURL:'http://127.0.0.1'}),
    getAgent:id => agents.has(id) ? {...agents.get(id),pendingAttentionCount:pending.get(id).length}:null,
    listAgents:() => [...agents.keys()].map(id=>store.getAgent(id)),getInstallation:(id,app) => app === 'office' ? installs.get(id) : null,
    listPendingAttention:(id,n) => pending.get(id).slice(0,n),listEligibleAttention:(id,n) => pending.get(id).slice(0,n),
    listPendingCrashFacts:() => [],getSession:id => sessions.get(id),getRunSettlement:(_id,runId) => settlements.get(runId),
    reserveRecoveryActivation:() => ({permitted:true}),listUnacknowledgedHandoffs:() => [],listReleaseProofs:() => [...proofs.values()],
    acknowledgeReleaseProof:id => proofs.delete(id),
    beginResource(input) {const row={...input,resourceRunId:randomUUID(),status:'reserved'};resources.set(row.resourceRunId,row);log.push(['B',input.agentId]);return row;},
    cancelUnstartedResource(id) {assert.equal(resources.get(id).status,'reserved');resources.get(id).status='released';log.push(['cancel',id]);},
    armLifecyclePhase({resourceRunId,target}) {Object.assign(resources.get(resourceRunId),{...target,runtimeInstanceId:target.instanceId,status:'bound'});return {authorizationRef:randomUUID()};},
    bindAllocatedResource({resourceRunId,target}) {Object.assign(resources.get(resourceRunId),{...target,runtimeInstanceId:target.instanceId,status:'bound'});},
    findRuntimeResource:target => [...resources.values()].find(r => r.instanceId===target.instanceId),
    recordResourceClose({resourceRunId,runtimeInstanceId,report}) {
      const r=resources.get(resourceRunId);assert.equal(r.runtimeInstanceId,runtimeInstanceId);assert.ok(report.resourcesReleased);
      r.status='released';proofs.set(resourceRunId,{...r,reason:'close_released',hostEpoch:1,releasedAtMs:Date.now()});
    },
    getResource:id => resources.get(id),recordDesktopCloseReport:({agentId,report})=>reports.set(agentId,{...report,closedAt:new Date().toISOString()}),
    getLastDesktopCloseReport:id=>reports.get(id),listResources:id=>[...resources.values()].filter(r=>r.agentId===id),
  };
  class Source {
    constructor(desktop,config) {this.desktop=desktop;this.config=config;}
    inspectContribution(piece) {return piece;}
    async prepareAttentionTarget() {return {status:'ready'};}
    async dispose() {}
  }
  function createDesktop(id,journal) {
    const apps=new Map();
    const desktop={id,listApps:()=>[...apps.values()],registerApp(def) {
      apps.set(def.installationId,{installationId:def.installationId,registrationId:randomUUID(),status:'registered'});
    },unregisterApp:name=>apps.delete(name),openApp(name) {
      const entry=apps.get(name);Object.assign(entry,{instanceId:randomUUID(),appId:'app-'+id,status:'running'});
      const target={...entry,desktopId:id};
      const arm=journal.armLifecyclePhase({phase:'backend_start',target});
      assert.equal(arm.status,'armed');log.push(['open',id]);
      return Promise.resolve(entry);
    },beginClose() {
      const released=hooks.physicalRelease?.(id) ?? true;
      const report={scope:'desktop',desktopId:id,resourcesReleased:released,failures:released?[]:[{code:'TEST_INCOMPLETE'}],
        unresolvedInvocations:released?[]:[{invocationId:'original'}]};
      if (released) for (const app of apps.values()) if (app.instanceId && app.status !== 'registered') {
        journal.onAppResourcesReleased({...app,desktopId:id,resourcesReleased:true});app.status='registered';
      }
      return {waitForResourcesReleased:async()=>({status:released?'released':'unconfirmed',report})};
    }};
    return desktop;
  }
  function driver(config) {
    const controller=new AbortController();
    let active;
    const state = fields => config.onWorkChanged({running:true,sealed:false,pending:false,runInFlight:false,...fields});
    async function run() {
      const {agentId}=config.agent;
      state({pending:true,waitingAdmission:true});
      const admission=await config.acquireRunPermit(controller.signal);
      if (admission.status!=='granted') {state({pending:true});return;}
      const permit=admission.permit, run={runId:randomUUID(),permitId:permit.permitId};
      try {
        state({pending:true,preparing:true});
        if ((await config.prepareRun(run,controller.signal)).status!=='ready') return;
        state({runInFlight:true});
        maxPermits=Math.max(maxPermits,scheduler.capacity().activeRuns);
        log.push(['run',agentId]);
        const settlement = hooks.run ? await hooks.run({agentId,run,config,pending,controller}) : undefined;
        if (!hooks.run) pending.get(agentId).shift();
        settlements.set(run.runId,settlement ?? {kind:'normal-final'});
      } finally {permit.release();state({});}
    }
    return {start(){state({});},trigger() {if (!active) active=run().finally(()=>{active=undefined;});},
      async closeAndDrain() {controller.abort();await active;state({running:false,sealed:true});return {status:'quiescent',sealed:true};}};
  }
  scheduler=createScheduler({store,office,root:'/tmp',vault:{resolve:()=> 'test-only'},events:{invalidate(){}},maxWorkers:4,maxConcurrentRuns:2,
    drainTimeoutMs:1000,idleTimeoutMs:100000,...options,platformFactory:async()=>{
      platformLoads++;await hooks.platform?.();
      return {createDesktopId:id=>id,SemanticAOTUIDrivenSource:Source,createManagedDriver:driver,
        createRuntime({managedExecution}) {kernels++;return {retryExecutionFacts:reconcile=>hooks.retryFacts?.(reconcile)??{status:'ready'},
          async createDesktop({id}) {const desktop=createDesktop(id,managedExecution);desktops.set(id,desktop);await hooks.desktop?.(id);return desktop;},
          beginClose() {return {waitForResourcesReleased:async()=>({status:'released',report:{resourcesReleased:true}})};}
        };}
      };
    }});
  return {scheduler,store,agents,installs,resources,office,pending,add,log,reports,employee,stats:()=>({platformLoads,kernels,maxPermits})};
}

test('concurrent cold activations share one Kernel, use one FIFO across activations and continuations, and cover only original sampled Home',async()=>{
  const hold=gate(), arrivals=[];
  const f=fixture(['a','b','c'],{platform:()=>hold.promise,async run({agentId,run,config,pending}) {
    const source=config.sources[0], app=source.desktop.listApps().find(a=>a.installationId==='office');
    const candidate=pending.get(agentId)[0], binding=source.config.managed.resolveSourceBinding(app);
    const sample={status:'observed',target:{...app,desktopId:source.desktop.id},source:binding,sample:{sourceEpoch:4},
      views:[{presentation:'body',viewType:'Home',hasBusinessBody:true}]};
    const evidence={samples:[sample]}, args={attempt:{run},candidates:[candidate],contributions:[evidence]};
    assert.deepEqual((await config.verifyAttentionCoverage(args)).covered,[candidate]);
    for (const bad of [{...sample,status:'preview'},{...sample,target:{...sample.target,registrationId:'stale'}},
      {...sample,source:{...binding,authorizationProof:{...binding.authorizationProof}}},{...sample,sample:{sourceEpoch:3}},
      {...sample,views:[{presentation:'hint',viewType:'Home',hasBusinessBody:false}]}])
      assert.deepEqual((await config.verifyAttentionCoverage({...args,contributions:[{samples:[bad]}]})).covered,[]);
    assert.deepEqual((await config.verifyAttentionCoverage({...args,attempt:{run:{...run,runId:'other'}}})).covered,[]);
    arrivals.push(agentId);pending.get(agentId).shift();
  }});
  f.add('a','a-second');await f.scheduler.start();
  await until(()=>f.scheduler.capacity().activeRuns===2);
  assert.equal(f.stats().platformLoads,1);
  hold.open();await until(()=>arrivals.length===4 && f.scheduler.capacity().activeRuns===0);
  assert.deepEqual(arrivals,['a','b','c','a']);assert.equal(f.stats().kernels,1);assert.equal(f.stats().maxPermits,2);
  await f.scheduler.close();
});

test('a short naturally released scope change fences only that Agent and leaves other work running',async()=>{
  const f=fixture(['a','b']), committed=gate();
  const one=f.scheduler.withQuiescentAgent('a',async eligible=>{
    assert.equal(eligible,true);
    await committed.promise;
    throw problem('SYNTHETIC_COMMIT_LOSS');
  });
  try {
    assert.equal(await f.scheduler.withQuiescentAgent('a',async eligible=>eligible),false);
    await f.scheduler.start();
    await until(()=>f.log.some(r=>r[0]==='run'&&r[1]==='b'));
    assert.equal(f.pending.get('a').length,1);
    assert.ok(!f.log.some(r=>r[1]==='a'));
    assert.equal(f.agents.get('a').paused,undefined);
    committed.open();
    await assert.rejects(one,{code:'SYNTHETIC_COMMIT_LOSS'});
    await until(()=>f.log.some(r=>r[0]==='run'&&r[1]==='a'));
    assert.equal(await f.scheduler.withQuiescentAgent('a',async eligible=>eligible),false,'a real existing pack cannot be closed by the change');
    assert.equal(f.agents.get('a').controlRevision,1);
  } finally {
    committed.open();
    await one.catch(()=>{});
    await f.scheduler.close();
  }
});

test('pause during the Office reservation seals before return, discards the unstarted launch and schedules no late Worker',async()=>{
  const pending=gate(),entered=gate();
  const f=fixture(['a'],{prepare:()=>{entered.open();return pending.promise;}});
  await f.scheduler.start();await entered.promise;
  assert.deepEqual(f.log.slice(0,2).map(row=>row[0]),['B','office.prepare']);
  Object.assign(f.agents.get('a'),{controlRevision:2,paused:true});
  const closing=f.scheduler.control(f.employee('a'),{action:'pause'});
  assert.equal(f.scheduler.activity(f.employee('a')).hostStatus.primary,'Closing');
  pending.open();await closing;
  assert.equal(f.scheduler.capacity().activeRuns,0);
  assert.equal(f.scheduler.activity(f.employee('a')).hostStatus.primary,'Dormant');
  assert.equal(f.log.filter(r=>r[0]==='office.discard').length,1);
  assert.equal(f.log.some(r=>r[0]==='open'),false);
  assert.ok([...f.resources.values()].every(r=>r.status==='released'));
  await f.scheduler.close();
});

test('startup refused before Office insert can retry; an ambiguous reply keeps that employee fenced and lets another run',async()=>{
  const f=fixture(['a','b','c'],{async prepare(binding) {
    if (binding.agentId==='a') throw problem('INSTALLATION_UNAVAILABLE');
    if (binding.agentId==='b') throw problem('OFFICE_TRANSPORT_UNAVAILABLE');
  }},{maxConcurrentRuns:1});
  await f.scheduler.start();
  await until(()=>f.scheduler.activity(f.employee('b')).hostStatus.primary==='ResourceBlocked' && f.log.some(r=>r[0]==='run' && r[1]==='c'));
  assert.equal([...f.resources.values()].find(r=>r.agentId==='a').status,'released');
  assert.equal([...f.resources.values()].find(r=>r.agentId==='b').status,'reserved');
  assert.equal(f.scheduler.capacity().activeRuns,0);
  await assert.rejects(f.scheduler.close(),{code:'RESOURCE_DRAIN_UNCONFIRMED'});
});

test('an unconfirmed actual CloseReport keeps its fence until a new report, and a late desktop allocation is reclaimed on shutdown',async()=>{
  let released=false;
  const f=fixture(['a'],{physicalRelease:()=>released});await f.scheduler.start();
  await until(()=>!f.pending.get('a').length && f.scheduler.capacity().activeRuns===0);
  Object.assign(f.agents.get('a'),{paused:true,controlRevision:2});
  await assert.rejects(f.scheduler.control(f.employee('a'),{action:'pause'}),{code:'RESOURCE_DRAIN_UNCONFIRMED'});
  assert.equal(f.scheduler.activity(f.employee('a')).hostStatus.primary,'ResourceBlocked');
  const report=f.scheduler.lastCloseReport('a');
  assert.equal(report.resourcesReleased,false);assert.equal(report.failureCount,1);assert.equal(report.unresolvedInvocationCount,1);
  released=true;
  Object.assign(f.agents.get('a'),{paused:false,controlRevision:3});
  await f.scheduler.control(f.employee('a'),{action:'resume'});
  assert.equal(f.scheduler.activity(f.employee('a')).hostStatus.primary,'Dormant');
  assert.equal(f.scheduler.lastCloseReport('a').resourcesReleased,true);await f.scheduler.close();
  const entered=gate(), resume=gate(), late=fixture(['b'],{desktop:()=>{entered.open();return resume.promise;}});
  await late.scheduler.start();await entered.promise;
  const closing=late.scheduler.close();resume.open();await closing;
  assert.equal(late.log.some(row=>row[0]==='office.prepare'),false);
  assert.equal(late.scheduler.lastCloseReport('b').resourcesReleased,true);
});

test('a waiting cold Agent can reclaim the only Worker at a safe Run boundary',async()=>{
  const f=fixture(['a','b'],{}, {maxWorkers:1,maxConcurrentRuns:1});
  f.add('a','second-a');
  await f.scheduler.start();await until(()=>f.log.filter(r=>r[0]==='run').length===3);
  assert.deepEqual(f.log.filter(r=>r[0]==='run').map(r=>r[1]),['a','b','a']);
  assert.equal(f.stats().maxPermits,1);
  assert.equal(f.log.filter(r=>r[0]==='office.release').length,2);
  await f.scheduler.close();
});

test('a pending or refused release and a saturated first Office page do not starve another original request',async()=>{
  const f=fixture(['a']);
  f.pending.get('a').length=0;
  const after=[],delivered=[],ack=[];
  const stale=Array.from({length:100},(_,i)=>({requestId:'stale-'+i,createdAt:i,agentId:'a',installationId:'office',incarnationId:'wrong',grantId:'expired'}));
  const next={...f.installs.get('a'),requestId:'valid',tenantId:'t',createdAt:100};
  f.office.listPendingAttentions=async(limit,cursor)=>{assert.equal(limit,100);after.push(cursor);return cursor && !ack.length?[next]:stale;};
  f.store.acceptAttention=(_,row)=>{if (!f.pending.get('a').some(item=>item.requestId===row.requestId)) f.add('a',row.requestId);};
  f.office.acknowledgeAttention=async id=>{ack.push(id);};
  const slow=gate();
  const rows=['broken','slow','matched'].map(resourceRunId=>({resourceRunId,grantId:'g',installationId:'office',incarnationId:'inc-a',
    reason:'predecessor_host_exited',releasedAtMs:1,hostEpoch:1,agentId:resourceRunId,runtimeInstanceId:resourceRunId}));
  f.store.listReleaseProofs=()=>rows.filter(r=>!delivered.includes(r.resourceRunId));
  f.store.acknowledgeReleaseProof=id=>delivered.push(id);
  f.office.onAppInstanceReleased=async proof=>{
    assert.equal(proof.runtimeInstanceId,undefined);
    if (proof.agentId==='broken') throw problem('NOT_FOUND');
    if (proof.agentId==='slow') return slow.promise;
  };
  await f.scheduler.start();await until(()=>after.length && delivered.includes('matched'));
  f.scheduler.wake();await until(()=>ack.length && f.log.some(r=>r[0]==='run'));
  assert.deepEqual(after[1],{createdAt:99,requestId:'stale-99'});assert.deepEqual(ack,['valid']);
  assert.deepEqual(delivered,['matched']);
  slow.open();
  await until(()=>delivered.includes('slow'));
  await f.scheduler.close();
});

test('observed 401 and 403 block on configuration while 429 and 503 retry only three times',async t=>{
  let clock=Date.now();
  t.mock.method(Date,'now',()=>clock);
  const ids=['401','403','429','503'];
  const f=fixture(ids,{async run({agentId,run,config}) {
    const issue={code:'E_HTTP_ERROR',httpStatus:Number(agentId)};
    await config.onRunFailure({...run,kind:'response-rejected',issue});return {kind:'response-rejected'};
  }},{maxConcurrentRuns:4,maxWorkers:4});
  await f.scheduler.start();
  await until(()=>f.log.filter(r=>r[0]==='run').length===4);
  for(const id of ['401','403']) {
    const observed=f.scheduler.activity(f.employee(id));
    assert.equal(observed.blockingReason,'provider_auth_or_config_error');assert.equal(observed.nextRetryAt,null);
  }
  for(const id of ['429','503']) {
    const observed=f.scheduler.activity(f.employee(id));
    assert.equal(observed.blockingReason,'provider_retrying');assert.ok(observed.nextRetryAt);
  }
  for(let i=1;i<=2;i++) {clock+=6000;f.scheduler.wake();await until(()=>f.log.filter(r=>r[0]==='run').length===4+i*2);}
  clock+=60000;f.scheduler.wake();await delay(20);
  assert.equal(f.log.filter(r=>r[0]==='run').length,8);
  for(const id of ['429','503']) assert.equal(f.scheduler.activity(f.employee(id)).nextRetryAt,null);
  await f.scheduler.close();
});

test('retiring only a proven superseded Office invitation sends no model request and does not block fresh work',async()=>{
  const f=fixture(['a']);
  const read=f.office.readPublishedAttention.bind(f.office);
  f.office.readPublishedAttention=async args=>{
    const published=await read(args);
    return {...published,requestIds:args.requestIds.filter(id=>id!=='notice-a'),
      supersededHandoffRequestIds:['notice-a','not-in-this-worker','fresh']};
  };
  const retired=[];
  f.store.retireSupersededHandoffs=rows=>{
    assert.deepEqual(rows,f.pending.get('a'));
    retired.push(...rows.map(m=>m.requestId));
    f.pending.get('a').shift();
  };
  await f.scheduler.start();
  await until(()=>retired.length===1 && f.scheduler.capacity().activeRuns===0);
  assert.deepEqual(retired,['notice-a']);
  assert.ok(!f.log.some(row=>row[0]==='run'));
  f.add('a','fresh');
  f.scheduler.wake();
  await until(()=>!f.pending.get('a').length);
  assert.deepEqual(retired,['notice-a']);
  assert.deepEqual(f.log.filter(r=>r[0]==='run'),[['run','a']]);
  await f.scheduler.close();
});

test('an Office queue larger than a publication page retires only its proven invitations and still runs the current one',async()=>{
  const f=fixture(['a']), batches=[];
  for (let i=1;i<100;i++) f.add('a','withdrawn-'+i);
  f.add('a','current');
  const read=f.office.readPublishedAttention.bind(f.office);
  f.office.readPublishedAttention=async args=>{
    batches.push(args.requestIds.length);
    const published=await read(args);
    return {...published,requestIds:args.requestIds.filter(id=>id==='current'),
      supersededHandoffRequestIds:args.requestIds.filter(id=>id!=='current')};
  };
  f.store.retireSupersededHandoffs=rows=>{
    assert.equal(rows.length,100);
    assert.deepEqual(rows,f.pending.get('a').splice(0,100));
  };
  await f.scheduler.start();
  await until(()=>!f.pending.get('a').length);
  await f.scheduler.close();
  assert.deepEqual(batches,[100,1]);
  assert.deepEqual(f.log.filter(r=>r[0]==='run'),[['run','a']]);
});

test('a stalled Office publication has a bounded preparation permit and its late answer cannot hand off',async()=>{
  const delayed=gate(), entered=gate();
  const f=fixture(['a','b'],{}, {maxConcurrentRuns:1,drainTimeoutMs:80});
  const read=f.office.readPublishedAttention.bind(f.office);
  f.office.readPublishedAttention=async args=>{
    if (args.requestIds.includes('notice-a')) {entered.open();await delayed.promise;}
    return read(args);
  };
  await f.scheduler.start();await entered.promise;
  await until(()=>f.log.some(row=>row[0]==='run' && row[1]==='b'));
  assert.equal(f.log.some(row=>row[0]==='run' && row[1]==='a'),false);
  assert.equal(f.pending.get('a').length,1);assert.equal(f.scheduler.capacity().activeRuns,0);
  delayed.open();await until(()=>f.scheduler.activity(f.employee('a')).hostStatus.primary==='Dormant');
  assert.equal(f.pending.get('a').length,1);await f.scheduler.close();
});

test('an unbound authentic receipt visibly gates the shared kernel and automatic recovery attempts are bounded',async t=>{
  let clock=Date.now(),late=false,checks=0,matched=0;
  t.mock.method(Date,'now',()=>clock);
  const receipt={eventId:'original-late-event'};
  const f=fixture(['a'],{retryFacts(reconcile) {
    if (!late) return {status:'ready'};
    checks++;const outcome=reconcile(receipt);
    return {status:'unconfirmed',issue:outcome.issue,backendReceipts:[receipt]};
  }});
  f.store.reconcileBackendReceipt=value=>{assert.equal(value,receipt);matched++;return {status:'unconfirmed',issue:{code:'LATE_RECEIPT_UNBOUND'}};};
  await f.scheduler.start();await until(()=>f.log.some(r=>r[0]==='run') && f.scheduler.capacity().activeRuns===0);
  late=true;f.add('a','new-work');clock+=1200;f.scheduler.wake();
  await until(()=>checks===1);
  const blocked=f.scheduler.activity(f.employee('a'));
  assert.equal(blocked.blockingReason,'recovery_blocked');assert.equal(blocked.blockingDetail,'LATE_RECEIPT_UNBOUND');
  for (const expected of [2,3]) {clock+=5000;f.scheduler.wake();await until(()=>checks===expected);}
  clock+=60000;f.scheduler.wake();await delay(25);
  assert.equal(checks,3);assert.equal(matched,3);assert.equal(f.pending.get('a').length,1);
  assert.equal(f.log.filter(r=>r[0]==='run').length,1);
  await f.scheduler.control(f.employee('a'),{action:'retry_close'});
  assert.equal(checks,4);assert.equal(f.scheduler.activity(f.employee('a')).blockingReason,'recovery_blocked');
  late=false;await f.scheduler.close();
});

test('exhausted E_MODEL_RESPONSE_INVALID preserves validationReason, avoids context_blocked, and clears on resume',async t=>{
  let clock=Date.now(), failResponse=true;
  t.mock.method(Date,'now',()=>clock);
  const f=fixture(['invalid','budget'],{async run({agentId,run,config}) {
    if (agentId==='invalid' && failResponse) {
      await config.onRunFailure({...run,kind:'incomplete-or-failed',issue:{code:'E_MODEL_RESPONSE_INVALID',validationReason:'empty_final_text'}});
      return {kind:'incomplete-or-failed'};
    }
    if (agentId==='budget') {
      await config.onRunFailure({...run,kind:'incomplete-or-failed',issue:{code:'MODEL_INPUT_BUDGET_EXCEEDED'}});
      return {kind:'incomplete-or-failed'};
    }
    f.pending.get(agentId).length=0;
    return {kind:'normal-final'};
  }},{maxConcurrentRuns:2,maxWorkers:2});
  await f.scheduler.start();
  await until(()=>f.log.filter(r=>r[0]==='run').length===2);
  assert.equal(f.scheduler.activity(f.employee('invalid')).blockingReason,'provider_retrying');
  assert.equal(f.scheduler.activity(f.employee('invalid')).blockingDetail,'E_MODEL_RESPONSE_INVALID:empty_final_text');
  assert.equal(f.scheduler.activity(f.employee('budget')).blockingReason,'context_blocked');
  for (let i=1;i<=2;i++) {clock+=6000;f.scheduler.wake();await until(()=>f.log.filter(r=>r[0]==='run').length===2+i*2);}
  const exhausted=f.scheduler.activity(f.employee('invalid'));
  assert.equal(exhausted.blockingReason,'provider_auth_or_config_error');
  assert.equal(exhausted.blockingDetail,'E_MODEL_RESPONSE_INVALID:empty_final_text');
  assert.equal(exhausted.nextRetryAt,null);
  assert.equal(f.scheduler.activity(f.employee('budget')).blockingReason,'context_blocked');
  failResponse=false;
  f.agents.get('invalid').controlRevision+=1;
  await f.scheduler.control(f.employee('invalid'),{action:'resume'});
  await until(()=>f.log.filter(r=>r[0]==='run' && r[1]==='invalid').length===4);
  assert.equal(f.scheduler.activity(f.employee('invalid')).blockingReason,'none');
  await f.scheduler.close();
});

for (const code of ['E_SUMMARY_OUTPUT','E_SUMMARY_NOT_SMALLER']) test('a rejected checkpoint stops repeated model calls until resume: '+code,async t=>{
  let clock=Date.now(),failed=true;
  t.mock.method(Date,'now',()=>clock);
  const f=fixture(['chief'],{async run({agentId,run,config}) {
    if(failed) {
      await config.onRunFailure({...run,kind:'incomplete-or-failed',issue:{code}});
      return {kind:'incomplete-or-failed'};
    }
    f.pending.get(agentId).length=0;
    return {kind:'normal-final'};
  }});
  t.after(()=>f.scheduler.close());
  await f.scheduler.start();
  const state=()=>f.scheduler.activity(f.employee('chief'));
  await until(()=>state().blockingDetail===code);
  assert.equal(state().blockingReason,'context_blocked');
  assert.equal(state().nextRetryAt,null);
  clock+=60000;f.scheduler.wake();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.log.filter(r=>r[0]==='run').length,1);
  failed=false;
  f.agents.get('chief').controlRevision+=1;
  await f.scheduler.control(f.employee('chief'),{action:'resume'});
  await until(()=>f.log.filter(r=>r[0]==='run').length===2);
  assert.equal(state().blockingReason,'none');
});
