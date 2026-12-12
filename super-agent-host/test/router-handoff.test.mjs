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
import { native, openMemory } from './fixtures/memory-actions.mjs';

function inspect(file,fn) {
  const db=new DatabaseSync(file,{readOnly:true});
  try {return fn(db);} finally {db.close();}
}

for (const noMemory of [false,true]) test('same-department handoff: '+(noMemory
  ? 'no Memory installed, a superseded notice, deliberate reread after cold start'
  : 'one chosen line, not another employee’s history or Memory'), {timeout:88000}, async t=>{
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
    const seed={operationKey:'company',name:'Synthetic team',overview:'An isolated local test.',departmentName:'Operations',
      modelProfileId:profile.profileId,employeeNames:{chief:'Chief',router:'Router',executor:'Executor'}};
    const company=await call('companies',seed), other=await call('companies',{...seed,operationKey:'other',name:'Other company'});
    const request=(path,...args)=>call('tenants/'+company.tenantId+'/'+path,...args);
    const org=async()=> (await request('organization')).departments[0];
    if (noMemory) await request('organization/employees',{operationKey:'no-memory',departmentId:(await org()).departmentId,
      modelProfileId:profile.profileId,name:successor,memoryEnabled:false});
    const {departmentId,router:old,executors}=await org(), next=executors.find(e=>e.displayName===successor);
    const candidate=async()=> (await request('governance/host')).agents.find(a=>a.agentId===next.agentId);
    const control=async action=>request('governance/host/actions',{action,agentId:next.agentId,operationKey:action+'-candidate',
      reason:'Schedule when the successor can read the proposal.',expectedControlRevision:(await candidate()).operationalControl.controlRevision});
    if (noMemory) {
      assert.deepEqual((await candidate()).appGrants.map(g=>g.installationId),['office']);
      await control('pause');
    }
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
    const notices=()=>inspect(join(root,'office.sqlite'),db=>db.prepare(
      'SELECT request_id,employee_id,subject_id FROM outbox WHERE tenant_id=? ORDER BY request_id').all(company.tenantId));
    const wake=async key=>{
      await request('chief/messages',{operationKey:key,content:'Check the current Office responsibilities.'});
      await chief.demand('Owner');
    };
    const plan='Internal role coordination', unfinished='Complete before changing roles';
    const first='Draft instructions: REJECTED-806', chosen='每周五核对未付清单。', approved=chosen+'\nSecond item: SHARED-619';
    const oldPrivate='PRIVATE-OUTGOING-751', reason='Keep this fact for future checks.';
    const getId=async name=>(await request('tasks')).items.find(row=>row.title===name).taskId;
    const approve=(name,key)=>chief.step('TaskDetail','review_work',()=>({operation_key:key,decision:'accept'}),{name});
    const delegate=(title,label)=>chief.step('Home','create_task',p=>({title,operation_key:title,brief:'Review the assigned work.',
      assignee:p.ref('Home',label),internal_only:true}),{refs:['assignee']});

    stage='targeted internal task and private document';
    await wake('coordinate');
    await chief.step('Home','search',()=>({query:successor,entity_types:['employee']}));
    await chief.step('Home','create_task',p=>({title:plan,operation_key:'appoint',brief:'Share an approved role handoff with the designated employee.',
      assignee:p.ref('Home','Router'),handoff_to:p.ref('SearchResults',successor),internal_only:true}),
    {refs:['assignee','handoff_to']});
    await chief.finish();
    const taskId=await getId(plan), endpoint='organization/router-handoffs/'+taskId;
    await router.demand(plan);
    await openMemory(router);
    let choice;
    const original=await native(router,'MemoryHome','write',{content:oldPrivate,reason,keywords:['original']});
    await router.open('Home',plan);
    for (const [version,body] of [[1,first],[2,approved]]) {
      stage='employee acknowledgment v'+version;
      await router.step('TaskDetail','submit_handoff',()=>({operation_key:'submit-'+version,body}),{name:plan});
      await router.finish();
      if (noMemory) {
        // The first draft was already accepted into Host's queue, but Taylor has not read it.
        for (let i=0;i<80 && (await candidate()).pendingAttentionCount<version;i++) await delay(75);
        assert.equal((await candidate()).pendingAttentionCount,version);
        if (version===1) await wake('revise-before-meeting');
        else await control('resume');
      }
      if (!noMemory || version===2) {
        await executor.demand(plan);
        const home=await executor.take();
        assert.ok(!home.view('Home').body.includes(body));
        if (noMemory) assert.ok(!JSON.stringify(home.wire).includes(first));
        assert.ok(!JSON.stringify(home.wire).includes(oldPrivate));
        assert.ok(!JSON.stringify(await request('tasks/'+taskId)).includes(body));
        await request(endpoint,undefined,404);
        await executor.open('Home',plan);
        assert.ok((await executor.take()).view('TaskDetail',plan).body.includes(body));
        await executor.step('TaskDetail','acknowledge_handoff',()=>({operation_key:'ack-'+version}),{name:plan});
        if (version===2 && !noMemory) {
          await openMemory(executor);
          choice=await native(executor,'MemoryHome','write',{content:chosen,reason,keywords:['selected']});
          const own=await native(executor,'MemoryHome','search',{ids:[original.data.id]});
          assert.equal(own.data.loadedCount,0);
        }
        await executor.finish();
        await chief.demand(plan);
      }
      await chief.open('Home',plan);
      assert.ok((await chief.take()).view('TaskDetail',plan).body.includes(body));
      if (version===1) {
        await chief.step('TaskDetail','review_work',()=>({operation_key:'revise',decision:'revise',feedback:'Include the handover day.'}),{name:plan});
        await chief.finish();
        await router.demand(plan);
        await router.open('Home',plan);
      } else await approve(plan,'approve-final');
    }
    await delegate(unfinished,'Router');
    await chief.finish();
    const preview=await request(endpoint);
    assert.equal(preview.body,approved);
    assert.equal(preview.documentVersion,2);
    const {taskId:_id,body:_body,...selection}=preview;
    const intent={operationKey:'apply-once',...selection};
    await request(endpoint,intent,403,'wrong-token');
    await call('tenants/'+other.tenantId+'/'+endpoint,intent,404);
    await request(endpoint,{...intent,body:approved},400);
    await request(endpoint,{...intent,documentVersion:1},409);
    await router.demand(unfinished);
    await request(endpoint,intent,409);
    await router.open('Home',unfinished);
    await router.step('TaskDetail','submit_work',()=>({operation_key:'ordinary',result:'Ordinary work complete.'}),{name:unfinished});
    await router.finish();
    await chief.demand(unfinished);
    await chief.finish();

    stage='a pending review still blocks after clean release';
    await stop();
    const prior=records(), saved=privateRows(), pending=notices();
    assert.deepEqual(saved.map(rows=>rows.map(r=>r.id)),[[original.data.id],noMemory?[]:[choice.data.id]],'only explicit private writes, not acknowledgments');
    if (noMemory) {
      const letters=inspect(join(root,'office.sqlite'),db=>db.prepare(`SELECT request_id,accepted_at,handed_off_at
        FROM outbox WHERE tenant_id=? AND employee_id=? AND subject_id=? ORDER BY rowid`).all(company.tenantId,next.employeeId,taskId));
      assert.equal(letters.length,2);
      assert.ok(letters.every(r=>r.accepted_at!==null));
      assert.equal(letters[0].handed_off_at,null);
      assert.notEqual(letters[1].handed_off_at,null);
      const states=inspect(join(root,'host.sqlite'),db=>letters.map(r=>db.prepare(`SELECT status,handoffRequestId,blockedReason,attempts
        FROM attention WHERE agentId=? AND requestId=?`).get(next.agentId,r.request_id)));
      assert.deepEqual({...states[0]},{status:'TerminalRejected',handoffRequestId:null,blockedReason:'router_handoff_superseded',attempts:0});
      assert.equal(states[1].status,'HandedOff');
    }
    await start();
    assert.deepEqual(saved.map(rows=>rows.map(r=>r.content)),[[oldPrivate],noMemory?[]:[chosen]]);
    const refused=await request(endpoint,intent,409);
    assert.match(refused.error.message,/未结/);
    assert.equal((await org()).router.employeeId,old.employeeId);
    assert.deepEqual(notices(),pending);
    await stop();
    assert.deepEqual(records(),prior);
    assert.deepEqual(privateRows(),saved);
    await start();
    await wake('finish-review');
    await chief.open('Home',unfinished);
    await approve(unfinished,'finish');
    await chief.finish();
    await stop(); await start();

    stage='Owner approval, duplicate submission and cold recovery';
    const before=notices();
    const [receipt,duplicate]=await Promise.all([request(endpoint,intent),request(endpoint,intent)]);
    assert.deepEqual(duplicate,receipt);
    assert.deepEqual(receipt,{...selection,taskId,outgoingRevision:selection.outgoingRevision+1,incomingRevision:selection.incomingRevision+1});
    assert.deepEqual(notices(),before);
    assert.equal((await request(endpoint,{...intent,documentVersion:1},409)).error.code,'IDEMPOTENCY_CONFLICT');
    await request(endpoint,{...intent,operationKey:'other-key'},404);
    await request(endpoint,undefined,404);
    const current=await org();
    assert.equal(current.router.employeeId,next.employeeId);
    assert.equal(current.router.agentId,next.agentId);
    assert.equal(current.executors.find(e=>e.employeeId===old.employeeId).agentId,old.agentId);
    assert.deepEqual(await grants(),originalGrants);
    await stop();
    const fresh=records();
    for (const [i,row] of fresh.entries()) {
      assert.notEqual(row.sessionId,prior[i].sessionId);
      assert.equal(row.publicationSeq,0);
      assert.equal(row.activeCheckpointId,null);
      assert.equal(row.desktopId,prior[i].desktopId);
      assert.equal(row.controlRevision,prior[i].controlRevision+1);
    }
    assert.deepEqual(privateRows(),saved);
    await start();
    assert.deepEqual(await request(endpoint,intent),receipt);
    await stop();
    assert.deepEqual(records(),fresh);
    await start();

    stage='real new supervisor and former supervisor on clean requests';
    const rootTitle='New-role delegation', childTitle='New-role execution';
    await wake('after-appointment');
    await delegate(rootTitle,successor);
    await chief.finish();
    await executor.demand(rootTitle);
    const check=async(actor,system,role,supervisor)=>{
      const {wire}=await actor.take();
      const messages=JSON.stringify(wire.messages);
      assert.doesNotMatch(messages,/REJECTED-806|SHARED-619|PRIVATE-OUTGOING-751|每周五核对未付清单/);
      assert.ok(wire.messages.find(m=>m.role==='system').content.includes(system));
      assert.ok(messages.includes(role)&&messages.includes('Supervisor: '+supervisor));
      assert.equal(wire.messages.filter(m=>m.role==='assistant'||m.role==='tool').length,0);
    };
    await check(executor,'你是部门主管',successor+' · department router','Chief');
    if (noMemory) assert.ok(!(await executor.take()).wire.tools.some(t=>t.function.name.startsWith('memory-')));
    stage='explicit reread of only the approved, not rejected, document';
    await executor.step('Home','search',()=>({query:plan,entity_types:['task']}));
    await executor.open('SearchResults',plan);
    const reopened=(await executor.take()).view('TaskDetail',plan).body;
    assert.ok(reopened.includes(approved) && !reopened.includes(first));
    await executor.step('Home','create_task',p=>({title:childTitle,brief:'An approved new assignment.',operation_key:'new-child',
      parent_task:p.ref('Home',rootTitle),assignee:p.ref('Home','Router')}),{refs:['parent_task','assignee']});
    await executor.finish();
    await router.demand(childTitle);
    await check(router,'你是执行员工','Router · executor',successor);
    assert.ok(!(await router.take()).wire.tools.some(t=>t.function.name==='office-Home-create_task'));
    assert.deepEqual(await request(endpoint,intent),receipt);
    await router.finish();
    await stop();
    assert.deepEqual(privateRows(),saved);
  } catch (err) {
    t.diagnostic(JSON.stringify({stage,trace:model.trace,stderr}));
    throw err;
  } finally {
    model.stop();
    try {await stop();} finally {await new Promise(resolve=>model.server.close(resolve)); await rm(dir,{recursive:true,force:true});}
  }
});
