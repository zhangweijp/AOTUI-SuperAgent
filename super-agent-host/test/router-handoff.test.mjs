import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { addReviewer, createReviewDepartment } from './fixtures/office-company.mjs';
import { native, openMemory } from './fixtures/memory-actions.mjs';

function inspect(file,fn) {
  const db=new DatabaseSync(file,{readOnly:true});
  try {return fn(db);} finally {db.close();}
}

for (const noMemory of [false,true]) test('same-department handoff: '+(noMemory
  ? 'pending appointment survives cold start with Office only'
  : 'selected handoff evidence can enter separate private Memory'), {timeout:95000}, async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'aotui-router-handoff-')));
  const root=join(dir,'space'), descriptor=join(dir,'endpoint.json');
  const successor=noMemory?'Taylor':'Executor';
  const model=scriptedActors({additionalActors:['Taylor']}), {chief,router}=model, executor=model.actor(successor);
  model.server.listen(0,'127.0.0.1');
  await once(model.server,'listening');
  let child,exited,call,stage='startup',stderr='';
  async function start() {
    child=spawn(process.execPath,[fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url)),
      '--data-dir',root,'--descriptor',descriptor],{stdio:['ignore','pipe','pipe']});
    exited=once(child,'exit');
    child.stderr.on('data',bytes=>{stderr=(stderr+bytes).slice(-3200);});
    await Promise.race([once(child.stdout,'data',{signal:AbortSignal.timeout(12000)}),exited.then(()=>{throw Error(stderr);})]);
    const {apiUrl,token}=JSON.parse(await readFile(descriptor));
    call=async(path,body,status=200,credential=token)=>{
      const response=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',
        headers:{'x-aotui-local-token':credential,'content-type':'application/json'},
        ...(body&&{body:JSON.stringify(body)})});
      const data=await response.json();
      assert.equal(response.status,status,path+' '+JSON.stringify(data));
      return data;
    };
  }
  async function stop() {
    if (!child) return;
    const current=child;
    child=undefined;
    current.kill('SIGTERM');
    const [code]=await bounded(exited,'desktop release',13000).catch(async error=>{current.kill('SIGKILL');await exited;throw error;});
    assert.equal(code,0,stderr);
  }
  try {
    await start();
    const {profile}=await call('system/model-profiles',{operationKey:'model',providerId:'compatible',modelId:'fixture',
      baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1',apiKey:'synthetic-only'});
    const modelProfileId=profile.profileId;
    const seed={operationKey:'company',name:'Synthetic team',overview:'An isolated local test.',
      modelProfileId,employeeNames:{companyHead:'Chief',orgDesignHead:'Sofia',generalExecutor:'Tom'}};
    const company=await call('companies',seed), other=await call('companies',{...seed,operationKey:'other',name:'Other company'});
    const request=(path,...args)=>call('tenants/'+company.tenantId+'/'+path,...args);
    const old=await createReviewDepartment(request,{operationKey:'operations',name:'Operations',headName:'Router',
      modelProfileId,apps:['office','memory']});
    await chief.demand('Published department');
    await chief.finish();
    const next=await addReviewer(request,{operationKey:'successor',unitId:old.unitId,name:successor,modelProfileId,
      ...(noMemory?{}:{apps:['office','memory']})});
    const org=async()=> {
      const current=await request('organization');
      const unit=current.orgUnits.find(row=>row.unitId===old.unitId);
      const participants=current.employees.filter(row=>row.unitId===old.unitId && row.active);
      return {unit,head:participants.find(row=>row.employeeId===unit.headEmployeeId),participants};
    };
    assert.equal((await org()).head.employeeId,old.employeeId);
    const candidate=async()=> (await request('governance/host')).agents.find(a=>a.agentId===next.agentId);
    const control=async action=>request('governance/host/actions',{action,agentId:next.agentId,operationKey:action+'-candidate',
      reason:'Schedule when the successor can read the proposal.',expectedControlRevision:(await candidate()).operationalControl.controlRevision});
    if (noMemory) {
      assert.deepEqual((await candidate()).appGrants.map(g=>g.installationId),['office']);
    }
    // This fixture completes the outgoing review before the successor reads it.
    // The scripted successor would otherwise hold a model permit without replying.
    await control('pause');
    const pair=[old.agentId,next.agentId];
    const grants=async()=> (await request('governance/host')).agents.filter(a=>pair.includes(a.agentId))
      .map(a=>[a.agentId,a.appGrants]).sort(([a],[b])=>a.localeCompare(b));
    const originalGrants=await grants();
    const records=()=>inspect(join(root,'host.sqlite'),db=>pair.map(id=>db.prepare(
      'SELECT sessionId,desktopId,controlRevision,publicationSeq,activeCheckpointId FROM sessions JOIN agents USING(agentId) WHERE agentId=? AND archivedAtMs IS NULL').get(id)));
    const privateRows=()=>records().map(({desktopId},i)=>{
      const file=join(root,'memories',desktopId,'memory.sqlite');
      if (noMemory && i===1) {
        assert.equal(existsSync(file),false);
        return [];
      }
      return inspect(file,db=>db.prepare('SELECT id,content,reason FROM memories ORDER BY rowid').all().map(row=>({...row})));
    });
    const wake=async key=>{
      await request('chief/messages',{operationKey:key,content:'Check the current Office responsibilities.'});
      await chief.demand('Owner');
    };
    const unfinished='Keep the original task responsibility';
    const first='Draft instructions: REJECTED-806', chosen='每周五核对未付清单。', approved=chosen+'\nSecond item: SHARED-619';
    const oldPrivate='PRIVATE-OUTGOING-751', reason='Keep this fact for future checks.';
    const getId=async name=>(await request('tasks')).items.find(row=>row.title===name).taskId;
    const readTask=taskId=>request('tasks/'+taskId);
    const approve=(name,key)=>chief.step('TaskDetail','review_work',()=>({operation_key:key,decision:'accept'}),{name});
    const delegate=(title,label)=>chief.step('Home','create_task',p=>({title,operation_key:title,brief:'Review the assigned work.',
      assignee:p.ref('Home',label),internal_only:true}),{refs:['assignee']});

    stage='existing work, then two required handoff tasks';
    await wake('coordinate');
    await delegate(unfinished,'Router');
    await chief.finish();
    await router.demand(unfinished);
    await openMemory(router);
    const original=await native(router,'MemoryHome','write',{content:oldPrivate,reason,keywords:['original']});
    await router.finish();
    const idleDeadline=Date.now()+6000;
    while (true) {
      const {capacity}=await request('governance/host');
      if (capacity.activeRuns===0 && capacity.queuedRuns===0) break;
      assert.ok(Date.now()<idleDeadline,'Earlier work must settle before initiating the handoff.');
      await delay(40);
    }
    const unfinishedId=await getId(unfinished);
    const originalTask=(await readTask(unfinishedId)).task;
    const handoffRoot='organization/unit-handoffs';
    const unitRevision=(await org()).unit.revision;
    const opening={operationKey:'start-handoff',unitId:old.unitId,incomingEmployeeId:next.employeeId,expectedUnitRevision:unitRevision};
    const handoff=await request(handoffRoot,opening);
    const notices=inspect(join(root,'office.sqlite'),db=>db.prepare(`SELECT o.subject_id AS taskId,
      o.home_projection_seq AS requiredHome, e.home_projection_seq AS currentHome
      FROM outbox o JOIN employees e USING (tenant_id,employee_id)
      JOIN unit_handoff_tasks t ON t.tenant_id=o.tenant_id AND t.task_id=o.subject_id
      WHERE o.tenant_id=? AND t.handoff_id=? AND o.subject_type='task'`).all(company.tenantId,handoff.handoffId));
    assert.equal(notices.length,2);
    for(const notice of notices) assert.equal(notice.requiredHome,notice.currentHome,'The handoff notice requires the Home that contains its task.');
    assert.deepEqual(await request(handoffRoot,opening),handoff);
    assert.equal(handoff.state,'preparing');
    assert.equal(handoff.tasks.length,2);
    const outgoing=handoff.tasks.find(task=>task.duty==='outgoing');
    const incoming=handoff.tasks.find(task=>task.duty==='incoming');
    assert.deepEqual(new Set(notices.map(notice=>notice.taskId)),new Set([outgoing.taskId,incoming.taskId]));
    assert.equal(outgoing.assigneeId,old.employeeId);
    assert.equal(incoming.assigneeId,next.employeeId);
    assert.ok(outgoing.required&&incoming.required);
    const outgoingTitle=(await readTask(outgoing.taskId)).task.title;
    const incomingTitle=(await readTask(incoming.taskId)).task.title;
    const viewName=title=>title.replace('->','-&gt;');
    const linkLabel=title=>title.replace('->','-\\&gt;');
    const outTitle=viewName(outgoingTitle), outLink=linkLabel(outgoingTitle);
    const inTitle=viewName(incomingTitle), inLink=linkLabel(incomingTitle);
    const endpoint=handoffRoot+'/'+handoff.handoffId;
    const applyEndpoint=endpoint+'/apply';
    const intent={operationKey:'apply-once',expectedHandoffRevision:handoff.revision,expectedUnitRevision:unitRevision};
    await request(applyEndpoint,intent,403,'wrong-token');
    await call('tenants/'+other.tenantId+'/'+applyEndpoint,intent,404);
    await request(applyEndpoint,intent,409);
    assert.equal((await org()).head.employeeId,old.employeeId);

    stage='ordinary disputed and corrected outgoing submissions';
    await router.demand(outLink);
    await router.open('Home',outLink);
    await router.step('TaskDetail','submit_work',()=>({operation_key:'submit-first',result:first}),{name:outTitle});
    await router.finish();
    await chief.demand(outLink);
    await chief.open('Home',outLink);
    await chief.step('TaskDetail','review_work',()=>({operation_key:'revise-handoff',decision:'revise',feedback:'Include the handover day.'}),{name:outTitle});
    await chief.finish();
    await router.demand(outLink);
    await router.open('Home',outLink);
    await router.step('TaskDetail','submit_work',()=>({operation_key:'submit-correction',result:approved}),{name:outTitle});
    await router.finish();
    await chief.demand(outLink);
    await chief.open('Home',outLink);
    await approve(outTitle,'accept-outgoing');
    await chief.finish();
    const awaiting=(await request(endpoint)).readiness;
    assert.deepEqual(awaiting.unacceptedRequiredTaskIds,[incoming.taskId]);
    assert.equal(awaiting.readyToApply,false);
    if (noMemory) {
      stage='cold restart with the original appointment and pending handoff';
      await stop();
      assert.deepEqual(privateRows().map(rows=>rows.map(row=>row.id)),[[original.data.id],[]]);
      await start();
      assert.deepEqual((await request(endpoint)).readiness,awaiting);
      assert.equal((await org()).head.employeeId,old.employeeId);
      await request(applyEndpoint,intent,409);
    }

    stage='successor reads the accepted evidence and submits separate confirmation';
    await control('resume');
    await executor.demand(inLink);
    const startPacket=await executor.take();
    assert.ok(!JSON.stringify(startPacket.wire).includes(oldPrivate));
    assert.ok(!startPacket.view('Home').body.includes(approved));
    if (noMemory) assert.ok(!startPacket.wire.tools.some(tool=>tool.function.name.startsWith('memory-')));
    await executor.step('Home','search',()=>({query:outgoingTitle,entity_types:['task']}));
    await executor.open('SearchResults',outLink);
    const outgoingEvidence=(await executor.take()).view('TaskDetail',outTitle).body;
    assert.ok(outgoingEvidence.includes(approved));
    assert.ok(!outgoingEvidence.includes(first));
    let choice;
    if (!noMemory) {
      await openMemory(executor);
      choice=await native(executor,'MemoryHome','write',{content:chosen,reason,keywords:['selected']});
      const lookup=await native(executor,'MemoryHome','search',{ids:[original.data.id]});
      assert.equal(lookup.data.loadedCount,0);
    }
    await executor.open('Home',inLink);
    await executor.step('TaskDetail','submit_work',()=>({operation_key:'confirm-handoff',result:'I confirmed the handoff and the original task still belongs to Router.'}),
      {name:inTitle});
    await executor.finish();
    await chief.demand(inLink);
    await chief.open('Home',inLink);
    await approve(inTitle,'accept-incoming');
    await chief.finish();
    assert.equal((await request(endpoint)).readiness.readyToApply,true);
    assert.equal((await org()).head.employeeId,old.employeeId);

    stage='Owner applies the appointment without changing existing responsibilities';
    const [receipt,duplicate]=await Promise.all([request(applyEndpoint,intent),request(applyEndpoint,intent)]);
    assert.deepEqual(duplicate,receipt);
    assert.equal(receipt.handoffId,handoff.handoffId);
    assert.equal(receipt.state,'completed');
    assert.equal(receipt.revision,handoff.revision+1);
    const conflict=await request(applyEndpoint,{...intent,expectedHandoffRevision:receipt.revision},409);
    assert.match(conflict.error.code,/^(IDEMPOTENCY|OPERATION_KEY)_CONFLICT$/);
    const current=await org();
    assert.equal(current.head.employeeId,next.employeeId);
    assert.equal(current.head.agentId,next.agentId);
    assert.equal(current.participants.find(e=>e.employeeId===old.employeeId).agentId,old.agentId);
    assert.deepEqual(await grants(),originalGrants);
    assert.deepEqual((await readTask(unfinishedId)).task,originalTask);
    await stop();
    const desks=records().map(row=>row.desktopId);
    assert.equal(new Set(desks).size,2);
    const saved=privateRows();
    assert.deepEqual(saved.map(rows=>rows.map(row=>[row.id,row.content])),[[[original.data.id,oldPrivate]],noMemory?[]:[[choice.data.id,chosen]]]);
    await start();
    assert.deepEqual(await request(applyEndpoint,intent),receipt);

    stage='real model requests reflect the current appointment and prior position';
    const rootTitle='New-role delegation', childTitle='New-role execution';
    await wake('after-appointment');
    await delegate(rootTitle,successor);
    await chief.finish();
    await executor.demand(rootTitle);
    const check=async(actor,employee,position,supervisor,manages)=>{
      const {wire}=await actor.take();
      const system=wire.messages.filter(message=>message.role==='system');
      assert.equal(system.length,1);
      assert.ok(system[0].content.includes('Employee: '+employee+'\n'));
      assert.ok(system[0].content.includes('### Position · '+position+' (v'));
      assert.ok(system[0].content.includes('Direct supervisor: '+supervisor+'\n'));
      assert.equal(system[0].content.includes('Managed units: '),manages);
    };
    await check(executor,successor,'Evidence reviewer','Chief',true);
    assert.ok(!JSON.stringify((await executor.take()).wire).includes(oldPrivate));
    if (noMemory) assert.ok(!(await executor.take()).wire.tools.some(t=>t.function.name.startsWith('memory-')));
    await executor.step('Home','create_task',p=>({title:childTitle,brief:'An approved new assignment.',operation_key:'new-child',
      parent_task:p.ref('Home',rootTitle),assignee:p.ref('Home','Router')}),{refs:['parent_task','assignee']});
    await executor.finish();
    await router.demand(childTitle);
    await check(router,'Router','Review lead',successor,false);
    assert.ok(!(await router.take()).wire.tools.some(t=>t.function.name==='office-Home-create_task'));
    assert.deepEqual(await request(applyEndpoint,intent),receipt);
    await router.finish();
    await stop();
    assert.deepEqual(records().map(row=>row.desktopId),desks);
    assert.deepEqual(privateRows(),saved);
  } catch (err) {
    t.diagnostic(JSON.stringify({stage,trace:model.trace,stderr}));
    throw err;
  } finally {
    model.stop();
    try {await stop();} finally {await new Promise(resolve=>model.server.close(resolve)); await rm(dir,{recursive:true,force:true});}
  }
});
