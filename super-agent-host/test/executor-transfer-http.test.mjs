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

test('the local Owner applies an agreed Executor transfer, then replays its original receipt while the employee works', {timeout:78000}, async t=>{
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
      departmentName:'Original Department',modelProfileId,employeeNames:{chief:'Chief',router:'Router',executor:'Executor'}};
    const company=await call('companies',seed), other=await call('companies',{...seed,operationKey:'other',name:'Other Company'});
    const own='tenants/'+company.tenantId+'/', foreign='tenants/'+other.tenantId+'/';
    const request=(path,body,status,credential)=>call(own+path,body,status,credential);
    const readTask=id=>request('tasks/'+id);
    const initial=await request('organization');
    assert.equal(initial.supportsExecutorTransfer,true);
    const staff=initial.departments[0].executors[0];
    const orgStaff='organization/employees/'+staff.employeeId;
    const endpoint=orgStaff+'/department-transfer';
    const dest=await request('organization/departments',{operationKey:'target-department',name:'Destination Department',routerName:'Destination',modelProfileId});
    const originalGovernance=async()=> (await request('governance/host')).agents.find(person=>person.employeeId===staff.employeeId);
    const before=await originalGovernance();
    const tasks=async()=> (await request('tasks')).items;
    const taskId=async title=> (await tasks()).find(task=>task.title===title)?.taskId;
    const originalPlan='Coordinate the agreed move', olderWork='Original unresolved task', wrongPlan='Work led by another department';
    const oldChild='Finish before the move', newTitle='Work from the destination', newChild='Destination assignment';
    const createRoot=(name,assignee)=>chief.step('Home','create_task',packet=>({operation_key:name,title:name,brief:'An internal test task.',
      internal_only:true,assignee:packet.ref('Home',assignee)}),{refs:['assignee']});
    const makeChild=(actor,name,parent)=>actor.step('Home','create_task',packet=>({operation_key:name,title:name,brief:'Synthetic assignment.',
      parent_task:packet.ref('Home',parent),assignee:packet.ref('Home','Executor')}),{refs:['parent_task','assignee']});
    const approve=(actor,name)=>actor.step('TaskDetail','review_work',()=>({operation_key:'accept-'+name,decision:'accept'}),{name});

    stage='existing Office work and exact plan acceptance';
    await request('chief/messages',{operationKey:'coordinate',content:'Please prepare a transfer proposal.'});
    await chief.demand('Owner');
    await createRoot(originalPlan,'Router');
    await chief.finish();
    await router.demand(originalPlan);
    await router.open('Home',originalPlan);
    await router.step('Home','search',()=>({query:'Destination Department',entity_types:['department'],scope:'all'}));
    await router.step('TaskDetail','submit_work',packet=>({operation_key:'submit-plan',result:'Agreed after the current synthetic task ends.',
      links:[packet.ref('Home','Executor'),packet.ref('SearchResults','Destination Department')]}),
    {name:originalPlan,refs:['links[0]','links[1]']});
    await router.finish();
    await chief.demand(originalPlan);
    await chief.open('Home',originalPlan);
    await approve(chief,originalPlan);
    await chief.finish();

    await request('chief/messages',{operationKey:'parallel-branch',content:'Please open an unrelated internal plan.'});
    await chief.demand('Owner');
    await createRoot(wrongPlan,'Destination');
    await chief.finish();
    await destination.demand(wrongPlan);
    await destination.open('Home',wrongPlan);
    await destination.step('TaskDetail','submit_work',()=>({operation_key:'wrong-plan-submit',result:'A complete but unrelated department plan.'}),{name:wrongPlan});
    await destination.finish();
    await chief.demand(wrongPlan);
    await chief.open('Home',wrongPlan);
    await approve(chief,wrongPlan);
    await chief.finish();

    await request('chief/messages',{operationKey:'old-duty',content:'Please open a synthetic task in the original department.'});
    await chief.demand('Owner');
    await createRoot(olderWork,'Router');
    await chief.finish();
    await router.demand(olderWork);
    await makeChild(router,oldChild,olderWork);
    await router.finish();

    const accepted=await readTask(await taskId(originalPlan));
    const unrelated=await readTask(await taskId(wrongPlan));
    const intent={operationKey:'transfer-original',departmentId:dest.departmentId,expectedRevision:1,
      planTaskId:accepted.task.taskId,expectedPlanRevision:accepted.task.revision};
    await request(endpoint,intent,403,'wrong-local-owner-token');
    assert.equal((await call(foreign+endpoint,intent,404)).error.code,'NOT_FOUND');
    assert.equal((await request(endpoint,{...intent,planTaskId:unrelated.task.taskId,expectedPlanRevision:unrelated.task.revision},409)).error.code,'CONFLICT');
    await executor.demand(oldChild);
    assert.equal((await request(endpoint,intent,409)).error.code,'CONFLICT');
    assert.equal((await request(orgStaff)).profile.departmentId,initial.departments[0].departmentId);
    await executor.open('Home',oldChild);
    await executor.step('TaskDetail','submit_work',()=>({operation_key:'complete-old-work',result:'A completed result from the original department.'}),{name:oldChild});
    await executor.finish();
    await router.demand(oldChild);
    await router.open('Home',oldChild);
    await approve(router,oldChild);
    await router.finish();
    const historical=await readTask(await taskId(oldChild));
    assert.equal(historical.task.status,'accepted');

    stage='natural release, no new notification, same original grants';
    const until=Date.now()+47000;
    let state;
    do {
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
      assert.deepEqual(finished,{employeeId:staff.employeeId,departmentId:dest.departmentId,revision:2});
      assert.deepEqual(outbox(),original);
      assert.equal((await originalGovernance()).activity.hostStatus.primary,'Dormant');
      assert.deepEqual((await originalGovernance()).appGrants,before.appGrants);
      assert.equal((await request(orgStaff)).profile.departmentId,dest.departmentId);
      const after=await readTask(historical.task.taskId);
      assert.equal(after.task.revision,historical.task.revision);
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
      const current=packet.wire.messages.filter(row=>row.role==='user'&&typeof row.content==='string').map(row=>row.content).join('\n');
      const myRole=[...current.matchAll(/<aotui_static\b([^>]*)>([\s\S]*?)<\/aotui_static>/g)]
        .filter(([,attributes])=>attributes.includes('installation_id="office"')&&attributes.includes('key="my_role"'));
      assert.equal(myRole.length,1);
      assert.match(myRole[0][2],/Supervisor: Destination/);
      assert.equal((await originalGovernance()).activity.hostStatus.primary,'Resident');
      const alreadyLive=outbox();
      assert.deepEqual(await request(endpoint,intent),finished);
      assert.equal((await request(endpoint,{...intent,expectedRevision:2},409)).error.code,'IDEMPOTENCY_CONFLICT');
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
