import assert from 'node:assert/strict';
import { once } from 'node:events';
import { renameSync, writeFileSync, writeSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createScheduler } from '../src/agent/scheduler.mjs';
import { createManagedDriver } from '../src/agent/managed-driver.mjs';
import { startHostProcess } from '../src/launcher/index.mjs';
import { modelKeyFiles } from '../src/model/profiles.mjs';
import { createAttentionRequestId, openHostFromParent, provisionHostSpace } from '../src/storage/index.mjs';

const self = fileURLToPath(import.meta.url);
const probe = fileURLToPath(new URL('./fixtures/attention-probe.mjs',import.meta.url));
const unresolved = { D:'interrupted_before_arm', E:'unknown', F:'succeeded_delivery_unconfirmed' };

function application(root,onRelease,followInbox=false,appDefinitionId='probe') {
  return {appDefinitionId,name:'probe',modulePath:probe,viewType:'Inbox',onRelease,
    prepare({agent,installation,resource}) {
      const publication=join(root,resource.resourceRunId+'.publication');
      const inbox=join(root,(appDefinitionId==='probe' ? agent.agentId : installation.installationId)+'.inbox');
      return {publication,config:{inbox,publication,effects:join(root,'effects'),agentId:agent.agentId,followInbox}};
    },
    async readPublication({launch,requestIds}) {
      const publication=JSON.parse(await readFile(launch.publication,'utf8'));
      return {sourceEpoch:publication.sourceEpoch,requestIds:requestIds.filter(id=>id===publication.requestId)};
    }};
}

function schedule(store,root,...applications) {
  return createScheduler({store,root,vault:modelKeyFiles(root),events:{invalidate(){}},applications,maxWorkers:1,maxConcurrentRuns:1});
}

// The parent owns the only kill signal. This extra pipe can report a committed boundary while the Host event loop is stopped.
function freeze(evidence) {
  writeSync(4,JSON.stringify(evidence)+'\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
}

async function stopHost(root,endpoint,cut) {
  const store=await openHostFromParent(root);
  const profile=store.putModelProfile({operationKey:'profile',providerId:'compatible',modelId:'fixture',baseURL:endpoint,
    credentialRef:modelKeyFiles(root).put('fixture','local-fixture')});
  const requests={};
  for(const agentId of ['alpha','beta']) {
    const inst=store.ensureAgentBinding({agentId,tenantId:'test',name:agentId,modelProfileId:profile.profileId,installationId:'inbox-'+agentId,appDefinitionId:'probe'});
    const request={agentId,installationId:inst.installationId,incarnationId:inst.incarnationId,grantId:inst.grantId,requestId:createAttentionRequestId(inst.grantId)};
    requests[agentId]={auth:{principalId:inst.principalId,grantId:inst.grantId},request};
    await writeFile(join(root,agentId+'.inbox'),JSON.stringify(request),{flag:'wx'});
  }
  const accept=id=>store.acceptAttention(requests[id].auth,requests[id].request);
  const beta=accept('beta');
  let operationId;
  function acceptOtherApp(installationId) {
    const inst=store.ensureAgentBinding({agentId:'beta',tenantId:'test',name:'beta',modelProfileId:profile.profileId,
      installationId,appDefinitionId:'probe-secondary'});
    const request={agentId:inst.agentId,installationId,incarnationId:inst.incarnationId,grantId:inst.grantId,
      requestId:createAttentionRequestId(inst.grantId)};
    writeFileSync(join(root,installationId+'.inbox'),JSON.stringify(request),{flag:'wx'});
    return store.acceptAttention({principalId:inst.principalId,grantId:inst.grantId},request);
  }
  function atBoundary() {
    try {
      // Another Agent's independent obligation is already durable when this process dies.
      const alpha=accept('alpha'),op=store.getOperation(operationId),req=store.getModelRequest(op.requestId);
      const resource=store.listResources('beta').find(r=>r.incarnationId===op.incarnationId && r.status==='bound');
      assert.equal(op.grantId,beta.grantId);
      assert.ok(resource?.runtimeInstanceId);
      assert.equal(req.status,'accepted');
      assert.ok(req.anchor.content.includes('authorized application attention'));
      assert.ok(!req.anchor.content.includes(beta.requestId));
      const otherApps=cut==='H' ? { pending:acceptOtherApp('beta-secondary'), revoked:acceptOtherApp('beta-revoked') } : undefined;
      freeze({cut,spaceId:store.spaceId,pairId:store.pairId,epoch:store.hostEpoch,alpha,beta,operationId,modelRequestId:req.requestId,runId:req.runId,
        status:op.status,resourceRunId:resource.resourceRunId,instanceId:resource.runtimeInstanceId,
        otherApps,
        hasF:store.getOperationFacts(operationId).some(f=>f.status==='succeeded' && f.source==='aotui_runtime'),
        hasG:store.listInteractionHistory('beta').some(u=>u.requestId===op.requestId),
        hasH:store.getRunSettlement('beta',req.runId,req.hostEpoch)?.kind==='tool-round'});
    } catch(error) {freeze({failure:error.stack});}
  }
  const scheduler=schedule({...store,
    recordAcceptedResponse(input) {
      const result=store.recordAcceptedResponse(input);
      if (result.operations.length) {
        operationId=result.operations[0].operationId;
        if (cut==='D') atBoundary();
      }
      return result;
    },
    recordOperationFact(input) {
      const terminal=input.operationId===operationId && input.source==='aotui_runtime' && input.status==='succeeded';
      if (terminal && cut==='E') atBoundary(); // The real Worker has written the event. Its real F has not committed.
      const result=store.recordOperationFact(input);
      if (terminal && cut==='F') atBoundary();
      return result;
    },
    publishInteraction(input) {
      const result=store.publishInteraction(input);
      if (cut==='G' && input.requestId===store.getOperation(operationId)?.requestId) atBoundary();
      return result;
    },
    recordRunSettlement(input) {
      const result=store.recordRunSettlement(input);
      if (cut==='H' && input.agentId==='beta' && input.kind==='tool-round') atBoundary();
      return result;
    }},root,application(root));
  await scheduler.start();
}

async function recoverHost(root,previous) {
  const store=await openHostFromParent(root),releases=[],dispatched=[],accepted=[];
  const {cut,beta,alpha,operationId,runId,epoch,modelRequestId,otherApps}=previous;
  const apps=[application(root,row=>releases.push(row))];
  if (otherApps) apps.push(application(root,row=>releases.push(row),false,'probe-secondary'));
  const scheduler=schedule({...store,
    armOperation(input) {
      const result=store.armOperation(input);
      dispatched.push(store.getOperation(input.operationId));
      return result;
    },
    recordAcceptedResponse(input) {
      const result=store.recordAcceptedResponse(input);
      accepted.push({...store.getModelRequest(input.requestId), covered:input.coveredAttentionIds});
      return result;
    }},root,...apps);
  try {
    assert.equal(store.spaceId,previous.spaceId);
    assert.equal(store.pairId,previous.pairId);
    assert.equal(store.hostEpoch,epoch+1);
    assert.equal(store.getResource(previous.resourceRunId).status,'released');
    assert.equal(store.getInstallation('beta',beta.installationId).grantId,beta.grantId);
    if (otherApps) {
      assert.deepEqual(new Set(store.listPendingAttention('beta').map(row=>row.attentionId)),
        new Set([otherApps.pending.attentionId,otherApps.revoked.attentionId]));
      store.setControl({tenantId:'test',agentId:'beta',operationKey:'revoke-deferred-app',action:'revoke_app_grant',
        installationId:otherApps.revoked.installationId,grantId:otherApps.revoked.grantId,
        expectedControlRevision:store.getAgent('beta').controlRevision,reason:'Withdraw the other app before its first wake.'});
      assert.deepEqual(store.listPendingAttention('beta').map(row=>row.attentionId),[otherApps.pending.attentionId]);
    }
    assert.deepEqual(store.listPendingAttention('alpha').map(a=>[a.attentionId,a.grantId]),[[alpha.attentionId,alpha.grantId]]);
    const note=store.listPendingCrashFacts('beta');
    assert.deepEqual(note.map(n=>[n.operationId,n.grantId,n.status]),unresolved[cut] ? [[operationId,beta.grantId,unresolved[cut]]] : []);
    assert.equal(store.getSession('beta').continuation,unresolved[cut]?'recovery_required':'followup_pending');
    const end=Date.now()+13000;
    const includes = (row, original) => row.covered.includes(original.attentionId);
    const secondaryHandedOff=()=>!otherApps || accepted.some(row=>includes(row,otherApps.pending));
    await scheduler.start();
    while((!['alpha','beta'].every(id=>accepted.some(req=>req.agentId===id) && store.getSession(id).continuation==='idle') ||
        !secondaryHandedOff() || scheduler.capacity().activeRuns) && Date.now()<end) await delay(20);
    assert.ok(['alpha','beta'].every(id=>accepted.some(r=>r.agentId===id) && store.getSession(id).continuation==='idle'));
    const recovery=accepted.find(req=>req.agentId==='beta');
    assert.ok(secondaryHandedOff());
    if (otherApps) {
      assert.ok(!includes(recovery,otherApps.pending));
      assert.equal(accepted.filter(row=>includes(row,otherApps.pending)).length,1);
      assert.ok(!accepted.some(row=>includes(row,otherApps.revoked)));
      assert.deepEqual(store.listPendingAttention('beta'),[]);
    }
    if (unresolved[cut]) {
      assert.ok(recovery.anchor?.content.includes('Crash Note.') && recovery.anchor.content.includes(operationId) &&
        recovery.anchor.content.includes(unresolved[cut]));
      assert.deepEqual(store.listPendingCrashFacts('beta'),[]);
      assert.ok(store.listRecoveryItems('beta').some(row=>row.operationId===operationId && row.status===unresolved[cut]));
    } else {
      assert.ok(store.listInteractionHistory('beta').some(u=>u.requestId===modelRequestId &&
        u.messages.some(m=>m.role==='tool' && JSON.stringify(m.content).includes(beta.requestId))));
    }
    const expectedDispatches=[alpha,...(otherApps?[otherApps.pending]:[])];
    assert.deepEqual(dispatched.map(op=>[op.agentId,op.grantId]),expectedDispatches.map(row=>[row.agentId,row.grantId]));
    assert.equal(store.getRunSettlement('beta',runId,epoch)?.kind==='tool-round',cut==='H');
    assert.ok(releases.some(row=>row.resourceRunId===previous.resourceRunId && row.grantId===beta.grantId &&
      row.runtimeInstanceId===previous.instanceId && row.hostEpoch===epoch && row.reason==='predecessor_host_exited'));
    await scheduler.close();
    const rows=(await readFile(join(root,'effects'),'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(rows.filter(row=>row.agentId==='alpha'),[{agentId:'alpha',requestId:alpha.requestId}]);
    const betaEffects=cut==='D'?[]:[beta,...(otherApps?[otherApps.pending]:[])];
    assert.deepEqual(rows.filter(row=>row.agentId==='beta'),betaEffects.map(row=>({agentId:'beta',requestId:row.requestId})));
    writeSync(4,JSON.stringify({cut,operationId,originalRequest:beta.requestId,resumedRequest:recovery.requestId,
      status:store.getOperation(operationId).status,
      ...(otherApps && { deferredRequestId: otherApps.pending.requestId,
        otherAppHandoff: accepted.find(row=>includes(row,otherApps.pending)).requestId,
        revokedRequestId: otherApps.revoked.requestId })})+'\n');
  } finally {
    try {await scheduler.close();} finally {store.close();process.disconnect();}
  }
}

async function arrivals(root,endpoint) {
  const store=await openHostFromParent(root), vault=modelKeyFiles(root), idleTimeoutMs=120;
  const profile=store.putModelProfile({operationKey:'arrival-profile',providerId:'compatible',modelId:'fixture',baseURL:endpoint,
    credentialRef:vault.put('fixture','local-fixture')});
  const inst=store.ensureAgentBinding({agentId:'beta',tenantId:'test',name:'Beta',modelProfileId:profile.profileId,
    installationId:'inbox-beta',appDefinitionId:'probe'});
  const timeline=[], events=[], accepted=new Map(), handoffs=[], reports=[], drains=new Set();
  let phase='initial', lastFinalAt, failure;
  const observe=fn=>{try{fn();}catch(err){failure??=err;}};
  function bound() {
    const rows=store.listResources('beta').filter(row=>row.status==='bound');
    assert.equal(rows.length,1);
    return rows[0];
  }
  function event(label,resource) {
    const request={agentId:'beta',installationId:inst.installationId,incarnationId:inst.incarnationId,grantId:inst.grantId,
      requestId:createAttentionRequestId(inst.grantId)};
    const inbox=join(root,'beta.inbox');
    writeFileSync(inbox+'.next',JSON.stringify(request));
    renameSync(inbox+'.next',inbox);
    // Only the ordinary, original-authority A transaction is used. No in-memory scheduler wake is supplied.
    const row=store.acceptAttention({principalId:inst.principalId,grantId:inst.grantId},request);
    events.push({...row,label,prior:resource?.resourceRunId});
    timeline.push({kind:'accept',id:row.attentionId});
  }
  event('initial');
  const app={...application(root,undefined,true),onHandoff:row=>handoffs.push(row)};
  const scheduler=createScheduler({root,vault,maxConcurrentRuns:1,maxWorkers:1,idleTimeoutMs,applications:[app],events:{invalidate(){}},store:{...store,
    beginResource(input) {
      const row=store.beginResource(input);
      timeline.push({kind:'reserve',id:row.resourceRunId});
      return row;
    },
    recordAcceptedResponse(input) {
      const saved=store.recordAcceptedResponse(input);
      observe(()=>{
        for(const id of input.coveredAttentionIds) {
          assert.ok(!accepted.has(id),'An original event was handed off twice.');
          accepted.set(id,{requestId:input.requestId,resource:bound()});
        }
      });
      return saved;
    },
    recordRunSettlement(input) {
      const saved=store.recordRunSettlement(input);
      observe(()=>{
        if(input.kind!=='normal-final' || !accepted.has(events.at(-1).attentionId)) return;
        lastFinalAt=Date.now();
        if(phase==='initial') {
          assert.equal(store.getRunSettlement('beta',input.runId).kind,'normal-final');
          assert.equal(scheduler.capacity().activeRuns,1);
          phase='after-final';
          event('final',bound());
        } else if(phase==='after-final') phase='await-idle';
        else if(phase==='after-idle') phase='await-closing';
        else if(phase==='after-closing') phase='done';
      });
      return saved;
    },
    armLifecyclePhase(input) {
      const proof=store.armLifecyclePhase(input);
      observe(()=>{
        if (phase!=='await-closing' || input.phase!=='close') return;
        assert.ok(proof.authorizationRef);
        assert.ok(drains.has(input.resourceRunId),'The actual Driver must already be draining.');
        assert.equal(scheduler.activity({agentId:'beta'}).hostStatus.primary,'Closing');
        const resource=bound();
        assert.equal(resource.resourceRunId,input.resourceRunId);
        assert.equal(resource.runtimeInstanceId,input.runtimeInstanceId);
        phase='after-closing';
        event('closing',resource);
      });
      return proof;
    },
    recordResourceClose(input) {
      const saved=store.recordResourceClose(input);
      timeline.push({kind:'released',id:input.resourceRunId});
      return saved;
    },
    recordDesktopCloseReport(input) {
      const saved=store.recordDesktopCloseReport(input);
      reports.push(input.report);
      return saved;
    }},platformFactory:async()=>{
      const [runtime,adapter]=await Promise.all([import('@aotui/runtime'),import('@aotui/agent-driver-adapter')]);
      return {...runtime,...adapter,createManagedDriver(options) {
        const driver=createManagedDriver(options), close=driver.closeAndDrain.bind(driver);
        driver.closeAndDrain=opts=>{
          observe(()=>{
            const resource=bound();
            drains.add(resource.resourceRunId);
            if(phase!=='await-idle') return;
            // This is the first instruction of the real closeAndDrain at the silent idle cutoff.
            // There was no control command, worker contention, explicit close or pending work.
            assert.equal(scheduler.activity({agentId:'beta'}).hostStatus.primary,'Closing');
            assert.equal(scheduler.capacity().activeRuns,0);
            assert.deepEqual(store.listPendingAttention('beta'),[]);
            assert.ok(Date.now()-lastFinalAt>=idleTimeoutMs);
            phase='after-idle';
            event('idle-cutoff',resource);
          });
          return close(opts);
        };
        return driver;
      }};
    }});
  try {
    await scheduler.start();
    const end=Date.now()+15000;
    while(!failure && (phase!=='done' || scheduler.activity({agentId:'beta'}).hostStatus.primary!=='Dormant') && Date.now()<end) await delay(20);
    if(failure) throw failure;
    assert.equal(phase,'done',JSON.stringify({phase,events,timeline}));
    assert.equal(scheduler.capacity().activeWorkers,0);
    assert.deepEqual(events.map(e=>e.label),['initial','final','idle-cutoff','closing']);
    assert.deepEqual(handoffs.map(row=>[row.requestId,row.grantId,row.incarnationId]),
      events.map(row=>[row.requestId,inst.grantId,inst.incarnationId]));
    assert.equal(accepted.size,events.length);
    const position=(kind,id)=>timeline.findIndex(t=>t.kind===kind && t.id===id);
    for (const row of events) {
      const result=accepted.get(row.attentionId), current=result.resource;
      assert.equal(current.incarnationId,inst.incarnationId);
      assert.equal(current.grantId,inst.grantId);
      assert.ok(!store.getModelRequest(result.requestId).anchor?.content.includes(row.requestId));
      assert.ok(store.listInteractionHistory('beta').some(unit=>unit.requestId===result.requestId));
      if(row.label==='final') assert.equal(current.resourceRunId,row.prior);
      if(row.label==='idle-cutoff' || row.label==='closing') {
        const old=store.getResource(row.prior);
        assert.notEqual(current.runtimeInstanceId,old.runtimeInstanceId);
        assert.ok(position('accept',row.attentionId)<position('released',row.prior));
        assert.ok(position('released',row.prior)<position('reserve',current.resourceRunId));
        assert.equal(old.lastCloseReport.resourcesReleased,true);
      }
    }
    assert.equal(reports.length,3);
    assert.ok(reports.every(report=>report.scope==='desktop' && report.resourcesReleased &&
      report.unresolvedInvocations.length===0 && report.failures.length===0),JSON.stringify(reports));
    const effects=(await readFile(join(root,'effects'),'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(effects,events.map(e=>({agentId:'beta',requestId:e.requestId})));
    writeSync(4,JSON.stringify({events:events.map(e=>({label:e.label,attentionId:e.attentionId,
      modelRequestId:accepted.get(e.attentionId).requestId,instance:accepted.get(e.attentionId).resource.runtimeInstanceId})),
      grant:inst.grantId,incarnation:inst.incarnationId,confirmedDesktopReleases:reports.length})+'\n');
  } finally {try {await scheduler.close();} finally {store.close();process.disconnect();}}
}

function provider() {
  let recovering=false,previous;
  const invoked=new Set(),recoveryWires=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req) chunks.push(chunk);
    const wire=JSON.parse(Buffer.concat(chunks)),text=wire.messages.map(m=>typeof m.content==='string'?m.content:'').join('\n');
    const displayed=text.match(/Probe event (alpha|beta) \/ ([a-zA-Z0-9:-]+)/);
    const tool='probe-Inbox-record';
    const write=displayed && (!recovering || displayed[1]==='alpha' || displayed[2]===previous.otherApps?.pending.requestId) &&
      !invoked.has(displayed[2]) && wire.tools.some(t=>t.function.name===tool);
    if(write) invoked.add(displayed[2]);
    if(recovering) recoveryWires.push({displayed:displayed?.[2],notes:text.match(/<attention_events>[\s\S]*?<\/attention_events>/)?.[0] ?? '',
      note:text.includes('Crash Note.') && text.includes(previous.operationId),
      result:wire.messages.some(m=>m.role==='tool' && JSON.stringify(m.content).includes(previous.beta.requestId))});
    const delta=write?{role:'assistant',tool_calls:[{index:0,id:'probe-'+displayed[1],type:'function',function:{
      name:tool,arguments:JSON.stringify({args:{},refSlots:[]})}}]}:{role:'assistant',content:'Reviewed the original evidence.'};
    const frame=(delta,finish_reason)=>'data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',
      choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});res.end(frame(delta,null)+frame({},write?'tool_calls':'stop')+'data: [DONE]\n\n');
  });
  return {server,recoveryWires,resume(proof){recovering=true;previous=proof;}};
}

async function startPhase(root,arguments_,signal) {
  const owner=startHostProcess({root,entry:self,args:arguments_,stdio:['ignore','ignore','pipe','ipc','pipe']});
  const kill=()=>{if(owner.child.exitCode===null && owner.child.signalCode===null) owner.child.kill('SIGKILL');};
  signal.addEventListener('abort',kill,{once:true});
  if(signal.aborted) kill();
  owner.exited.finally(()=>signal.removeEventListener('abort',kill)).catch(()=>{});
  let error='';
  owner.child.stderr.on('data',b=>{error=(error+b).slice(-3500);});
  const lines=createInterface({input:owner.child.stdio[4]});
  try {
    for await(const line of lines) {
      const proof=JSON.parse(line);
      assert.ok(!proof.failure,proof.failure);
      return {...owner,kill,proof};
    }
    assert.fail('Probe child exited before its durable boundary. '+error);
  } catch(failure) {kill();await owner.exited;throw failure;}
}

if(process.argv[2]==='--stop-probe') {
  await stopHost(...process.argv.slice(3));
} else if(process.argv[2]==='--resume-probe') {
  await recoverHost(process.argv[3],JSON.parse(process.argv[4]));
} else if(process.argv[2]==='--probe-arrivals') {
  await arrivals(process.argv[3],process.argv[4]);
} else {
  test('same-grant Probe events arriving at Final, idle cutoff and active Closing hand off exactly once', {timeout:35000},async t=>{
    const dir=await realpath(await mkdtemp(join(tmpdir(),'probe-arrivals-'))),root=join(dir,'space'),{server}=provider();
    let owner;
    try {
      provisionHostSpace(root);
      server.listen(0,'127.0.0.1');await once(server,'listening');
      owner=await startPhase(root,['--probe-arrivals',root,'http://127.0.0.1:'+server.address().port+'/v1'],t.signal);
      assert.equal((await owner.exited).code,0);
      t.diagnostic(JSON.stringify(owner.proof));
    } finally {
      if(owner) {owner.kill();await owner.exited;}
      await new Promise(ok=>server.close(ok));await rm(dir,{recursive:true,force:true});
    }
  });
  for (const cut of ['D','E','F','G','H']) {
    test('Probe SIGKILL after '+cut+' retains its original facts and an independent Agent can finish', {timeout:35000}, async t => {
      const dir=await realpath(await mkdtemp(join(tmpdir(),'probe-cut-'))), root=join(dir,'space');
      const {server,recoveryWires,resume}=provider(), owners=[];
      try {
        provisionHostSpace(root);
        server.listen(0,'127.0.0.1');
        await once(server,'listening');
        const first=await startPhase(root,['--stop-probe',root,'http://127.0.0.1:'+server.address().port+'/v1',cut],t.signal);
        owners.push(first);
        const original=first.proof;
        assert.equal(original.status,cut==='D'?'intended':cut==='E'?'armed':'succeeded');
        assert.equal(original.hasF,['F','G','H'].includes(cut));
        assert.equal(original.hasG,['G','H'].includes(cut));
        assert.equal(original.hasH,cut==='H');
        first.kill();
        assert.equal((await first.exited).signal,'SIGKILL');
        resume(original);
        const next=await startPhase(root,['--resume-probe',root,JSON.stringify(original)],t.signal);
        owners.push(next);
        assert.equal((await next.exited).code,0);
        assert.ok(recoveryWires.some(w=>unresolved[cut]?w.note:w.result));
        if (original.otherApps) {
          const firstBeta = recoveryWires.find(wire=>wire.displayed===original.beta.requestId);
          assert.ok(firstBeta?.result);
          assert.ok(!firstBeta.notes.includes(original.otherApps.pending.requestId));
          assert.ok(recoveryWires.some(wire=>wire.displayed===original.otherApps.pending.requestId &&
            wire.notes.includes('type="attention"')));
          assert.ok(recoveryWires.every(wire=>!wire.notes.includes(original.otherApps.revoked.requestId)));
        }
        t.diagnostic(JSON.stringify(next.proof));
      } finally {
        for (const owner of owners) {owner.kill();await owner.exited;}
        await new Promise(ok=>server.close(ok));
        await rm(dir,{recursive:true,force:true});
      }
    });
  }
}
