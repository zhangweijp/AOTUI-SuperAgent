import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { addReviewer, createReviewDepartment } from './fixtures/office-company.mjs';

test('the local Owner applies an agreed Executor transfer and keeps existing work with its original reviewer', {timeout:105000}, async t=>{
  const directory=await realpath(await mkdtemp(join(tmpdir(),'aotui-executor-transfer-http-')));
  const root=join(directory,'space'), descriptor=join(directory,'endpoint.json');
  const model=scriptedActors({additionalActors:['Destination']});
  const {chief,router,executor}=model, destination=model.actor('Destination');
  model.server.listen(0,'127.0.0.1');
  await once(model.server,'listening');
  const child=spawn(process.execPath,[fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url)),
    '--data-dir',root,'--descriptor',descriptor],{stdio:['ignore','pipe','pipe']});
  const exited=once(child,'exit');
  let stage='startup', stderr='';
  child.stderr.on('data',bytes=>{stderr=(stderr+bytes).slice(-5000);});
  try {
    await Promise.race([once(child.stdout,'data',{signal:AbortSignal.timeout(12000)}),exited.then(()=>{throw Error(stderr);})]);
    const {apiUrl,token}=JSON.parse(await readFile(descriptor));
    async function call(path,body,status=200,credential=token) {
      const response=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',
        headers:{'x-aotui-local-token':credential,'content-type':'application/json'},
        ...(body&&{body:JSON.stringify(body)}),
      });
      const parsed=await response.json();
      assert.equal(response.status,status,JSON.stringify(parsed));
      return parsed;
    }
    const {profile}=await call('system/model-profiles',{operationKey:'model',providerId:'compatible',modelId:'fixture',
      baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1',apiKey:'synthetic-transfer-only'});
    const modelProfileId=profile.profileId;
    const seed={operationKey:'original-company',name:'Original Company',overview:'Wholly synthetic plans.',
      modelProfileId,employeeNames:{companyHead:'Chief',orgDesignHead:'Sofia',generalExecutor:'Tom'}};
    const company=await call('companies',seed), other=await call('companies',{...seed,operationKey:'other',name:'Other Company'});
    const own='tenants/'+company.tenantId+'/', foreign='tenants/'+other.tenantId+'/';
    const request=(path,body,status,credential)=>call(own+path,body,status,credential);
    const readTask=id=>request('tasks/'+id);
    const source=await createReviewDepartment(request,{operationKey:'original-department',name:'Original Department',headName:'Router',modelProfileId});
    const staff=await addReviewer(request,{operationKey:'original-reviewer',unitId:source.unitId,name:'Executor',modelProfileId});
    const orgStaff='organization/employees/'+staff.employeeId;
    const endpoint=orgStaff+'/position-transfer';
    await request('organization/employees',{operationKey:'keeps-source-position',positionId:staff.positionId,name:'Source Peer',modelProfileId});
    const dest=await createReviewDepartment(request,{operationKey:'target-department',name:'Destination Department',headName:'Destination',modelProfileId});
    const target=await request('organization/employees',{operationKey:'target-position',unitId:dest.unitId,name:'Destination Peer',
      positionName:'Destination reviewer',positionBrief:'Perform the destination unit review.',modelProfileId});
    const currentEmployee=async()=> (await request(orgStaff)).profile;
    const startingEmployee=await currentEmployee();
    const originalGovernance=async()=> (await request('governance/host')).agents.find(person=>person.employeeId===staff.employeeId);
    const before=await originalGovernance();
    const tasks=async()=> (await request('tasks')).items;
    const taskId=async title=> (await tasks()).find(task=>task.title===title)?.taskId;
    const sourcePlan='Source consent for the move', targetPlan='Destination consent for the move', wrongPlan='Consent without a named source';
    const olderWork='Original unresolved task', oldChild='Work to keep through the move';
    const newTitle='Work from the destination', newChild='Destination assignment';
    const createRoot=(name,assignee)=>chief.step('Home','create_task',packet=>({operation_key:name,title:name,brief:'An internal test task.',
      internal_only:true,assignee:packet.ref('Home',assignee)}),{refs:['assignee']});
    const makeChild=(actor,name,parent)=>actor.step('Home','create_task',packet=>({operation_key:name,title:name,brief:'Synthetic assignment.',
      parent_task:packet.ref('Home',parent),assignee:packet.ref('Home','Executor')}),{refs:['parent_task','assignee']});
    const approve=(actor,name)=>actor.step('TaskDetail','review_work',()=>({operation_key:'accept-'+name,decision:'accept'}),{name});
    const evidenceLinks=[{entity_type:'employee',id:staff.employeeId},
      {entity_type:'org_unit',id:source.unitId},{entity_type:'position',id:staff.positionId},
      {entity_type:'org_unit',id:dest.unitId},{entity_type:'position',id:target.positionId}];
    async function recordDecision(actor,label,assignee,links) {
      await request('chief/messages',{operationKey:'coordinate-'+assignee+'-'+label,content:'Please record the requested department decision.'});
      await chief.demand('Owner');
      await createRoot(label,assignee);
      await chief.finish();
      await actor.demand(label);
      await actor.open('Home',label);
      await actor.step('TaskDetail','submit_work',()=>({operation_key:'submit-'+label,result:'This department has confirmed the proposed change.',links}),{name:label});
      await actor.finish();
      await chief.demand(label);
      await chief.open('Home',label);
      await approve(chief,label);
      await chief.finish();
      return (await readTask(await taskId(label))).task;
    }

    stage='two departments confirm and the Chief accepts both exact revisions';
    const outgoing=await recordDecision(router,sourcePlan,'Router',evidenceLinks);
    const incoming=await recordDecision(destination,targetPlan,'Destination',evidenceLinks);
    const missingSource=await recordDecision(destination,wrongPlan,'Destination',[
      {entity_type:'employee',id:staff.employeeId},{entity_type:'position',id:target.positionId},
    ]);

    await request('chief/messages',{operationKey:'old-duty',content:'Please open a synthetic task in the original department.'});
    await chief.demand('Owner');
    await createRoot(olderWork,'Router');
    await chief.finish();
    await router.demand(olderWork);
    await makeChild(router,oldChild,olderWork);
    await router.finish();

    const evidence={kind:'bilateral',sourceTaskId:outgoing.taskId,expectedSourceTaskRevision:outgoing.revision,
      targetTaskId:incoming.taskId,expectedTargetTaskRevision:incoming.revision};
    const intent={operationKey:'transfer-original',targetPositionId:target.positionId,
      expectedEmployeeRevision:startingEmployee.profileRevision,evidence};
    await request(endpoint,intent,403,'wrong-local-owner-token');
    assert.equal((await call(foreign+endpoint,intent,404)).error.code,'NOT_FOUND');
    const {evidence:_evidence,...unconfirmed}=intent;
    assert.equal((await request(endpoint,unconfirmed,409)).error.code,'CONFLICT');
    const wrong={...evidence,targetTaskId:missingSource.taskId,expectedTargetTaskRevision:missingSource.revision};
    assert.equal((await request(endpoint,{...intent,evidence:wrong},409)).error.code,'CONFLICT');
    const stale={...evidence,expectedSourceTaskRevision:outgoing.revision-1};
    assert.equal((await request(endpoint,{...intent,evidence:stale},409)).error.code,'REVISION_CONFLICT');
    assert.equal((await currentEmployee()).positionId,staff.positionId);
    await executor.demand(oldChild);
    await executor.finish();
    const historical=await readTask(await taskId(oldChild));
    assert.equal(historical.task.status,'assigned');

    stage='natural release, no new notification, same original grants';
    const until=Date.now()+47000;
    let state;
    do {
      const recentTurn=model.trace.findLast(entry=>entry.startsWith('Executor '));
      if(recentTurn?.startsWith('Executor received ')) await executor.finish();
      state=await originalGovernance();
      if(state.activity.hostStatus.primary==='Dormant'&&state.lastCloseReport?.resourcesReleased) break;
      await delay(200);
    } while(Date.now()<until);
    assert.equal(state?.activity.hostStatus.primary,'Dormant');
    assert.equal(state?.lastCloseReport?.resourcesReleased,true);
    assert.deepEqual(state.operationalControl,before.operationalControl);
    const db=new DatabaseSync(join(root,'office.sqlite'),{readOnly:true});
    try {
      const outbox=()=>db.prepare('SELECT request_id, subject_type, employee_id FROM outbox WHERE tenant_id=? ORDER BY request_id').all(company.tenantId);
      const original=outbox();
      const finished=await request(endpoint,intent);
      assert.equal(finished.employeeId,staff.employeeId);
      assert.equal(finished.previousPositionId,staff.positionId);
      assert.equal(finished.positionId,target.positionId);
      assert.equal(finished.previousUnitId,source.unitId);
      assert.equal(finished.unitId,dest.unitId);
      assert.equal(finished.revision,startingEmployee.profileRevision+1);
      assert.equal(finished.evidenceKind,'bilateral');
      assert.equal(finished.lcaUnitId,(await request('organization')).rootUnit.unitId);
      assert.deepEqual(finished.reconfirmationRequiredAppIds,[]);
      const reversedEvidence={kind:'bilateral',sourceTaskId:incoming.taskId,expectedSourceTaskRevision:incoming.revision,
        targetTaskId:outgoing.taskId,expectedTargetTaskRevision:outgoing.revision};
      const reused=await request(endpoint,{operationKey:'try-return-with-old-consent',targetPositionId:staff.positionId,
        expectedEmployeeRevision:finished.revision,evidence:reversedEvidence},409);
      assert.equal(reused.error.code,'CONFLICT');
      assert.deepEqual(outbox(),original);
      assert.equal((await originalGovernance()).activity.hostStatus.primary,'Dormant');
      assert.deepEqual((await originalGovernance()).appGrants,before.appGrants);
      assert.equal((await currentEmployee()).positionId,target.positionId);
      const after=await readTask(historical.task.taskId);
      assert.equal(after.task.revision,historical.task.revision);
      assert.deepEqual(after.task.reviewer,historical.task.reviewer);
      assert.deepEqual(after.task.assignee,historical.task.assignee);
      assert.deepEqual(after.submissions,historical.submissions);
      assert.deepEqual(after.reviewsAndChanges,historical.reviewsAndChanges);

      stage='regular work and original receipt retry while live';
      await request('chief/messages',{operationKey:'new-ordinary-work',content:'Please ask the destination department to do a new assignment.'});
      await chief.demand('Owner');
      await createRoot(newTitle,'Destination');
      await chief.finish();
      await destination.demand(newTitle);
      await makeChild(destination,newChild,newTitle);
      await destination.finish();
      await executor.demand(newChild);
      const packet=await executor.take();
      const system=packet.wire.messages.filter(row=>row.role==='system');
      assert.equal(system.length,1);
      assert.match(system[0].content,/^Direct supervisor: Destination$/m);
      assert.match(system[0].content,/^Employee: Executor$/m);
      assert.match(system[0].content,/^### Position · Destination reviewer \(v\d+\)$/m);
      await executor.open('Home',oldChild);
      await executor.step('TaskDetail','submit_work',()=>({operation_key:'complete-old-work',result:'A completed result from the original department.'}),{name:oldChild});
      await router.demand(oldChild);
      await router.open('Home',oldChild);
      await approve(router,oldChild);
      await router.finish();
      assert.equal((await readTask(historical.task.taskId)).task.status,'accepted');
      assert.equal((await originalGovernance()).activity.hostStatus.primary,'Resident');
      const alreadyLive=outbox();
      assert.deepEqual(await request(endpoint,intent),finished);
      const conflict=await request(endpoint,{...intent,expectedEmployeeRevision:finished.revision},409);
      assert.match(conflict.error.code,/^(IDEMPOTENCY|OPERATION_KEY)_CONFLICT$/);
      assert.deepEqual(outbox(),alreadyLive);
      await executor.finish();
    } finally { db.close(); }
  } catch (error) {
    t.diagnostic(JSON.stringify({stage,trace:model.trace,stderr}));
    throw error;
  } finally {
    model.stop();
    child.kill('SIGTERM');
    try {
      const [code]=await bounded(exited,'real Host release',13000).catch(async error=>{child.kill('SIGKILL');await exited;throw error;});
      assert.equal(code,0,stderr);
    } finally { await new Promise(resolve=>model.server.close(resolve)); await rm(directory,{recursive:true,force:true}); }
  }
});
