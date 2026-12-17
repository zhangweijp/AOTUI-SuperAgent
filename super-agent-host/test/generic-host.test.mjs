import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createScheduler } from '../src/agent/scheduler.mjs';
import { startHostProcess } from '../src/launcher/index.mjs';
import { modelKeyFiles } from '../src/model/profiles.mjs';
import { createAttentionRequestId, openHostFromParent, provisionHostSpace } from '../src/storage/index.mjs';

const agents = ['alpha','beta'];
const probe = fileURLToPath(new URL('./fixtures/attention-probe.mjs',import.meta.url));
const self = fileURLToPath(import.meta.url);

async function waitForExit(owner,signal) {
  const stop = () => {
    if (owner.child.exitCode === null && owner.child.signalCode === null) owner.child.kill('SIGKILL');
  };
  signal.addEventListener('abort',stop,{once:true});
  try {
    if (signal.aborted) stop();
    return await owner.exited;
  } finally {signal.removeEventListener('abort',stop);}
}

async function child(root, endpoint, scenario) {
  const store = await openHostFromParent(root), vault = modelKeyFiles(root);
  const profile = store.putModelProfile({operationKey:'fixture',providerId:'compatible',modelId:'fixture',baseURL:endpoint,
    credentialRef:vault.put('fixture','local-only')});
  const original = new Map(), handoffs = new Map(), releases = new Map(), settlements = [], operations = [];
  const acceptedByAttention = new Map();
  const acknowledgments=new Set(), attempts=new Map(), continuationTargets=[];
  const capacity = scenario==='two-permits' ? 2 : 1;
  let maximumPermits=0, maximumWorkers=0;
  let staleSampleRejected=false,observedColdRecipient=false;
  const downstreamOutbox=join(root,'relay-outbox');
  const entered = Promise.withResolvers(), allowPublication = Promise.withResolvers();
  let office, priorOffice, unsupported, unavailableOffice;
  const installed = (agentId, installationId, appDefinitionId) => store.ensureAgentBinding({agentId,tenantId:'sandbox',name:agentId,
    modelProfileId:profile.profileId,installationId,appDefinitionId});
  function originalRequest(inst) {
    return {agentId:inst.agentId,installationId:inst.installationId,incarnationId:inst.incarnationId,grantId:inst.grantId,
      requestId:createAttentionRequestId(inst.grantId)};
  }
  function accept(inst) {
    return store.acceptAttention({principalId:inst.principalId,grantId:inst.grantId},originalRequest(inst));
  }
  if (scenario === 'mixed') {
    const {openOfficeService}=await import('@aotui/office-app/service');
    office = await openOfficeService({dbPath:join(root,'office.sqlite'),spaceId:store.spaceId,launchId:store.launchId,hostEpoch:store.hostEpoch});
    // No Office roster exists. A failed Office preparation and a revoked Office binding must not globally gate Probe.
    // A generic Host did not opt into product staffing and must not need its authority to run unrelated Apps.
    office = { ...office, readRouterPosition: async () => { throw Error('Office staffing is unavailable.'); } };
    unavailableOffice = accept(installed('alpha','office','office'));
    const oldOffice = installed('beta','office','office');
    priorOffice = accept(oldOffice);
    store.setControl({tenantId:'sandbox',agentId:'beta',operationKey:'revoke-office',action:'revoke_app_grant',installationId:'office',
      grantId:oldOffice.grantId,expectedControlRevision:store.getAgent('beta').controlRevision,reason:'Office unavailable for this Agent.'});
    unsupported = accept(installed('beta','no-publisher','other-definition'));
  }
  const installProbe = async (agentId,installationId) => {
    const inst = installed(agentId,installationId,'test-probe'), request = originalRequest(inst);
    original.set(installationId,request);
    if (scenario==='relay' && agentId==='beta') return;
    await writeFile(join(root,installationId+'-inbox'),JSON.stringify({...request,tenantId:'sandbox',createdAt:Date.now()}),{flag:'wx'});
  };
  for (const id of agents) await installProbe(id,'probe-'+id);
  if (scenario === 'mixed') await installProbe('alpha','second-alpha');
  const definition = {appDefinitionId:'test-probe',name:'probe',modulePath:probe,viewType:'Inbox',
    async listOutbox(limit) {
      const rows=[];
      for (const id of original.keys()) {
        if (scenario==='relay' && id==='probe-beta') {
          // The sender can write this App's business Outbox, but has no access to the receiver's Host grant.
          let event;
          try {event=JSON.parse(await readFile(downstreamOutbox,'utf8'));}
          catch (err) {if(err.code==='ENOENT') continue;throw err;}
          assert.equal(event.sender,'alpha');assert.equal(event.recipient,'beta');
          assert.equal(event.sourceRequestId,original.get('probe-alpha').requestId);
          const input={...original.get(id),tenantId:'sandbox',createdAt:event.createdAt};
          try {await writeFile(join(root,id+'-inbox'),JSON.stringify(input),{flag:'wx',flush:true});}
          catch (err) {if(err.code!=='EEXIST') throw err;}
        }
        const row=JSON.parse(await readFile(join(root,id+'-inbox'),'utf8'));
        if (!acknowledgments.has(row.requestId)) rows.push(row);
      }
      return rows.slice(0,limit);
    },
    async onAccept(row) {
      if (((scenario==='pure' && row.agentId==='alpha') || (scenario==='relay' && row.agentId==='beta')) &&
          attempts.get(row.requestId)===1) throw Error('Lost original A acknowledgment.');
      await writeFile(join(root,row.installationId+'-accepted'),row.requestId);
      acknowledgments.add(row.requestId);
    },
    async prepare({agent,installation,resource}) {
      const publication=join(root,resource.resourceRunId+'.publication');
      return {config:{inbox:join(root,installation.installationId+'-inbox'),publication,effects:join(root,'effects'),agentId:agent.agentId,
        ...(scenario==='relay' && agent.agentId==='alpha' && {downstreamOutbox})}, publication,
        agentId:agent.agentId,incarnationId:installation.incarnationId,grantId:installation.grantId};
    },
    async readPublication({agent,installation,launch,requestIds,runtimeInstanceId}) {
      const resource=store.listResources(agent.agentId).find(r=>r.runtimeInstanceId===runtimeInstanceId);
      assert.equal(resource?.incarnationId,launch.incarnationId);
      assert.equal(installation.grantId,launch.grantId);
      const published=JSON.parse(await readFile(launch.publication,'utf8'));
      if (!acknowledgments.has(published.requestId)) return;
      if (scenario === 'pure' && agent.agentId === 'alpha') {
        entered.resolve(resource);
        await allowPublication.promise;
      }
      // The Host must discard a publisher's extraneous ID, even when it belongs to another real Agent.
      return {sourceEpoch:scenario==='pure' && agent.agentId==='alpha' && !staleSampleRejected ?
          published.previousSourceEpoch : published.sourceEpoch,requestIds:[
        ...requestIds.filter(id=>id===published.requestId), original.get('probe-beta').requestId,
      ]};
    },
    async onHandoff(row) {handoffs.set(row.attentionId,row);if(scenario==='retire')throw Error('Delivery withheld.');},
    async onRelease(row) {releases.set(row.resourceRunId,row);if(scenario==='retire')throw Error('Delivery withheld.');},
  };
  const scheduler = createScheduler({store:{...store,
    acceptAttention(auth,request) {
      const row=store.acceptAttention(auth,request), prior=original.get(request.installationId);
      if (prior) {
        if (prior.attentionId) assert.equal(prior.attentionId,row.attentionId);
        attempts.set(row.requestId,(attempts.get(row.requestId)??0)+1);
        original.set(request.installationId,row);
      }
      return row;
    },
    armOperation(input) {
      const saved=store.armOperation(input);
      operations.push(input.operationId);
      if (scenario==='relay' && store.getOperation(input.operationId).agentId==='alpha') {
        observedColdRecipient=scheduler.activity({agentId:'beta'}).hostStatus.primary==='Dormant' &&
          store.listPendingAttention('beta').length===0 && store.listResources('beta').length===0;
      }
      return saved;
    },
    armModelAttempt(input) {
      const sample=scheduler.capacity();
      maximumPermits=Math.max(maximumPermits,sample.activeRuns);
      maximumWorkers=Math.max(maximumWorkers,sample.activeWorkers);
      const session=store.getSession(input.agentId);
      if(session.continuation==='followup_pending') {
        const prior=operations.map(op=>store.getOperation(op)).find(op=>op.requestId===session.sourceRequestId);
        if(prior) {
          const live=store.listResources(input.agentId).filter(row=>row.status==='bound');
          continuationTargets.push({previous:prior.installationId,live:live.map(row=>row.installationId)});
        }
      }
      return store.armModelAttempt(input);
    },
    recordAcceptedResponse(input) {
      const result=store.recordAcceptedResponse(input);
      for (const id of input.coveredAttentionIds) acceptedByAttention.set(id, input.requestId);
      if (scenario==='pure' && store.getModelRequest(input.requestId).agentId==='alpha' && !staleSampleRejected) {
        assert.deepEqual(input.coveredAttentionIds,[]);
        assert.equal(store.listPendingAttention('alpha')[0].attentionId,original.get('probe-alpha').attentionId);
        staleSampleRejected=true;
      }
      return result;
    },
    recordRunSettlement(input) {
      const result=store.recordRunSettlement(input);settlements.push(input);return result;
    }},office,applications:[definition],vault,root,events:{invalidate(){}},maxWorkers:capacity,maxConcurrentRuns:capacity,idleTimeoutMs:120});
  try {
    await scheduler.start();
    const deadline=Date.now()+15000;
    if (scenario === 'pure') {
      // A live published Worker without an available original business authority receipt cannot hand off the request.
      const resource = await Promise.race([entered.promise,delay(5000,undefined,{ref:false}).then(()=>null)]);
      assert.ok(resource?.runtimeInstanceId);
      assert.equal(store.listPendingAttention('alpha')[0].attentionId,original.get('probe-alpha').attentionId);
      assert.equal(store.getSession('alpha').publicationSeq,0);
      assert.equal(handoffs.size,0);
      allowPublication.resolve();
    }
    while ((handoffs.size<original.size || agents.some(id=>!settlements.some(h=>h.agentId===id && h.kind==='normal-final') ||
      store.getSession(id).continuation!=='idle') || scheduler.capacity().activeRuns) && Date.now()<deadline) await delay(20);
    assert.equal(handoffs.size,original.size,'Expected '+original.size+' exact Probe handoffs; observed '+handoffs.size);
    for (const expected of original.values()) {
      const {agentId,installationId}=expected;
      const row=[...handoffs.values()].find(h=>h.installationId===installationId);
      assert.equal(row.attentionId,expected.attentionId);
      assert.equal(row.requestId,expected.requestId);
      assert.equal(row.grantId,expected.grantId);
      const history=store.listInteractionHistory(agentId);
      const accepted = history.find(h => h.requestId === acceptedByAttention.get(row.attentionId));
      assert.ok(accepted, 'The durable response covers the original pending attention ID.');
      assert.doesNotMatch(store.getModelRequest(accepted.requestId).anchor?.content ?? '', /req:/);
      assert.ok(history.some(h=>JSON.stringify(h.messages).includes('probe-Inbox-record')));
    }
    if (scenario === 'pure') {
      assert.ok(staleSampleRejected);
      assert.ok(attempts.get(original.get('probe-alpha').requestId)>=2);
    }
    if (scenario==='relay') {
      assert.ok(observedColdRecipient);
      assert.ok(attempts.get(original.get('probe-beta').requestId)>=2);
      const event=JSON.parse(await readFile(downstreamOutbox,'utf8'));
      assert.equal(event.sourceRequestId,original.get('probe-alpha').requestId);
      assert.notEqual(original.get('probe-beta').grantId,original.get('probe-alpha').grantId);
    }
    if (scenario === 'mixed') {
      assert.ok(![...handoffs.values()].some(h=>h.attentionId===priorOffice.attentionId || h.attentionId===unavailableOffice.attentionId));
      assert.equal(store.listPendingAttention('alpha').find(row=>row.attentionId===unavailableOffice.attentionId)?.attempts,0);
      assert.equal(store.listPendingAttention('beta').find(row=>row.attentionId===unsupported.attentionId)?.attempts,0);
      assert.equal(scheduler.activity({agentId:'beta'}).blockingDetail,'HOST_ATTENTION_PUBLISHER_UNAVAILABLE');
    }
    if (scenario==='pure' || scenario==='two-permits') {
      while(agents.some(id=>scheduler.activity({agentId:id}).hostStatus.primary!=='Dormant') && Date.now()<deadline) await delay(20);
      assert.equal(scheduler.capacity().activeWorkers,0);
      assert.ok(agents.every(id=>scheduler.lastCloseReport(id)?.resourcesReleased));
    }
    assert.equal(maximumPermits,capacity);
    assert.equal(maximumWorkers,capacity);
    await scheduler.close();
    assert.ok(releases.size>=2);
    for (const opId of operations) {
      const op=store.getOperation(opId), req=store.getModelRequest(op.requestId);
      assert.equal(op.status,'succeeded');
      assert.equal(op.grantId,original.get(op.installationId).grantId);
      assert.ok(req.attempts.length>0);
      assert.equal(req.status,'accepted');
      assert.ok(store.getOperationFacts(opId).some(f=>f.status==='succeeded' && f.source==='aotui_runtime'));
      assert.equal(store.getRunSettlement(op.agentId,req.runId,req.hostEpoch).kind,'tool-round');
      assert.ok(store.listInteractionHistory(op.agentId).some(unit=>unit.requestId===req.requestId));
    }
    assert.equal(operations.length,original.size);
    assert.equal(continuationTargets.length,operations.length);
    for(const {previous,live} of continuationTargets) assert.deepEqual(live,[previous],'Cold follow-up opened a different installation.');
    for (const id of agents) {
      assert.ok(store.listResources(id).every(r=>r.status==='released'));
      assert.equal(scheduler.lastCloseReport(id).resourcesReleased,true);
    }
    const effects=(await readFile(join(root,'effects'),'utf8')).trim().split('\n').map(JSON.parse);
    const order=(a,b)=>a.requestId.localeCompare(b.requestId);
    assert.deepEqual(effects.sort(order),[...original.values()].map(({agentId,requestId})=>({agentId,requestId})).sort(order));
    process.send({type:'probe.verified',rows:[...handoffs.values()].map(({agentId,installationId,incarnationId,grantId,requestId,attentionId})=>
        ({agentId,installationId,incarnationId,grantId,requestId,attentionId})),releases:releases.size,maximumPermits,maximumWorkers});
  } finally {
    allowPublication.resolve();
    try {await scheduler.close();}
    finally {try {await office?.close();} finally {store.close();process.disconnect();}}
  }
}

async function checkRetirement(root, originals) {
  const store=await openHostFromParent(root), wrong=[], actual=[];
  try {
    const beta=store.getAgent('beta'), original=originals.find(row=>row.agentId==='beta');
    const replacement=store.ensureAgentBinding({agentId:beta.agentId,name:beta.name,tenantId:beta.tenantId,modelProfileId:beta.modelProfileId,
      installationId:original.installationId,appDefinitionId:'replacement'});
    assert.notEqual(replacement.incarnationId,original.incarnationId);
    assert.equal(store.getInstallation('alpha','probe-alpha'),null);
    assert.equal(store.getInstallation('beta','probe-beta').appDefinitionId,'replacement');
    for (const prior of originals) {
      assert.equal(store.getInstallationDefinition(prior),'test-probe');
      assert.equal(store.getInstallationDefinition({...prior,grantId:replacement.grantId}),null);
      assert.equal(store.getInstallationDefinition({...prior,agentId:'other-agent'}),null);
    }
    const receiver=(appDefinitionId,queue)=>({appDefinitionId,name:'probe',modulePath:probe,
      onHandoff:row=>queue.push({type:'handoff',row}),onRelease:row=>queue.push({type:'release',row})});
    const current=receiver('replacement',wrong);
    const forward=async applications=>{
      const scheduler=createScheduler({store,vault:modelKeyFiles(root),root,events:{invalidate(){}},applications});
      await scheduler.start();
      await scheduler.close();
    };
    await forward([current]);
    assert.equal(store.listUnacknowledgedHandoffs().length,originals.length);
    assert.ok(store.listReleaseProofs().length>=originals.length);
    assert.deepEqual(wrong,[]);
    await forward([current,receiver('test-probe',actual)]);
    assert.deepEqual(wrong,[]);
    assert.deepEqual(store.listUnacknowledgedHandoffs(),[]);
    assert.deepEqual(store.listReleaseProofs(),[]);
    for(const prior of originals) {
      const rows=actual.filter(e=>e.row.incarnationId===prior.incarnationId);
      assert.ok(rows.some(e=>e.type==='handoff' && e.row.attentionId===prior.attentionId && e.row.requestId===prior.requestId));
      assert.ok(rows.some(e=>e.type==='release' && e.row.reason==='predecessor_host_exited' && e.row.hostEpoch===store.hostEpoch-1));
      assert.ok(rows.every(e=>e.row.agentId===prior.agentId && e.row.grantId===prior.grantId));
    }
  } finally {store.close();process.disconnect();}
}

if (process.argv[2]==='--probe-child') {
  await child(process.argv[3],process.argv[4],process.argv[5]);
} else if (process.argv[2]==='--retired-proofs') {
  await checkRetirement(process.argv[3],JSON.parse(process.argv[4]));
} else {
  for (const [scenario, description] of [['pure','two Probe-only Agents use one Worker and original publication evidence'],
    ['relay','a real Probe Native event wakes a dormant recipient through its original Outbox after lost acknowledgment'],
    ['two-permits','two eligible Probe Agents hold two real concurrent model requests and release on silence'],
    ['mixed','a missing, revoked or unsupported App cannot starve another original installation'],
    ['retire','uninstalled or replaced Probe installations retain their original delivery owner after restart']]) test(description, {timeout:35000}, async t=>{
    const calls=new Map(), wires=[], concurrent=new Set(), both=Promise.withResolvers();let staleSent=false;
    const server=createServer(async(req,res)=>{
      const chunks=[];for await(const chunk of req) chunks.push(chunk);
      const wire=JSON.parse(Buffer.concat(chunks));
      const text=wire.messages.map(m=>typeof m.content==='string'?m.content:'').join('\n');
      const seen=text.match(/Probe event (alpha|beta) \/ ([a-zA-Z0-9:-]+)/);
      const defer=scenario==='pure' && seen?.[1]==='alpha' && !staleSent;
      if(defer)staleSent=true;
      const selected=seen && !defer && !calls.has(seen[2]) && wire.tools?.some(t=>t.function.name==='probe-Inbox-record');
      if (seen) wires.push(seen[1]);
      if (selected) calls.set(seen[2],seen[1]);
      if (scenario==='two-permits' && selected) {
        concurrent.add(seen[1]);
        if(concurrent.size===2) both.resolve();
        await both.promise;
      }
      const delta=selected?{role:'assistant',tool_calls:[{index:0,id:'record-'+seen[1],type:'function',function:{
        name:'probe-Inbox-record',arguments:JSON.stringify({args:{},refSlots:[]})}}]}:{role:'assistant',content:'Probe event handled.'};
      const frame=(delta,finish_reason)=>'data: '+JSON.stringify({id:'test',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n';
      res.writeHead(200,{'content-type':'text/event-stream'});res.end(frame(delta,null)+frame({},selected?'tool_calls':'stop')+'data: [DONE]\n\n');
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const dir=await realpath(await mkdtemp(join(tmpdir(),'host-probe-'))),root=join(dir,'space');
    provisionHostSpace(root);
    const owner=startHostProcess({root,entry:self,args:['--probe-child',root,'http://127.0.0.1:'+server.address().port+'/v1',scenario],
      stdio:['ignore','ignore','pipe','ipc']});
    let proof,diagnostic='';
    owner.child.on('message',m=>{if(m.type==='probe.verified')proof=m;});
    owner.child.stderr.on('data',b=>{diagnostic=(diagnostic+b.toString()).slice(-3500);});
    try {
      const exit=await waitForExit(owner,t.signal);
      assert.equal(exit.code,0,diagnostic);
      assert.deepEqual([...new Set(calls.values())].sort(),agents);
      if(scenario==='pure') assert.deepEqual(wires.slice(0,2),agents);
      if(scenario==='two-permits') assert.equal(concurrent.size,2);
      assert.equal(proof.rows.length,scenario==='mixed'?3:2);
      assert.equal(calls.size,proof.rows.length);
      if(scenario==='retire') {
        // The product has no uninstall command. Seed a retired historical image in this isolated fixture
        // only after its original child has exited and released both SQLite ownership locks.
        const db=new Database(join(root,'host.sqlite'),{fileMustExist:true});
        try {
          db.transaction(()=>{
            for(const row of proof.rows) {
              db.prepare("UPDATE grants SET status='revoked' WHERE grantId=?").run(row.grantId);
              db.prepare('UPDATE installations SET uninstalledAt=? WHERE incarnationId=?').run(new Date().toISOString(),row.incarnationId);
            }
          })();
        } finally {db.close();}
        const reopened=startHostProcess({root,entry:self,args:['--retired-proofs',root,JSON.stringify(proof.rows)],stdio:['ignore','ignore','pipe','ipc']});
        let detail='';reopened.child.stderr.on('data',b=>{detail+=b.toString();});
        assert.equal((await waitForExit(reopened,t.signal)).code,0,detail);
      }
      t.diagnostic(JSON.stringify({wires, ...proof}));
    } finally {
      both.resolve();
      if(owner.child.exitCode===null && owner.child.signalCode===null)owner.child.kill('SIGKILL');
      await owner.exited;await new Promise(ok=>server.close(ok));await rm(dir,{recursive:true,force:true});
    }
  });
}
