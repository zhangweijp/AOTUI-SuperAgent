import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { scriptedCompanyNames } from './fixtures/office-company.mjs';

function inspect(file,fn) {
  const db=new DatabaseSync(file,{readOnly:true});
  try {return fn(db);} finally {db.close();}
}

for (const mode of ['live','too-small','proof-changed']) test('natural model switch through Owner and Office: '+mode,
  {timeout:72000},async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'aotui-model-switch-')));
  const root=join(dir,'space'), descriptor=join(dir,'endpoint.json');
  const model=scriptedActors(), {chief,router}=model;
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
    const providerId='compatible',baseURL='http://127.0.0.1:'+model.server.address().port+'/v1',apiKey='synthetic-account';
    const add=async(modelId,key=apiKey)=>(await call('system/model-profiles',
      {operationKey:modelId,providerId,modelId,baseURL,apiKey:key})).profile;
    const a=await add('source-a'), b=await add('target-b'), other=await add('same-url','unapproved-account');
    const company=await call('companies',{operationKey:'company',name:'Synthetic team',overview:'An isolated local test.',
      modelProfileId:a.profileId,employeeNames:scriptedCompanyNames});
    const request=(path,...args)=>call('tenants/'+company.tenantId+'/'+path,...args);
    const current=async()=> (await request('governance/host')).agents.find(row=>row.displayName===scriptedCompanyNames.companyHead);
    const {employeeId,agentId,appGrants}=await current();
    const employee='organization/employees/'+employeeId, route=employee+'/model-switch';
    const state=async()=> (await request(employee)).profile.modelSwitch;
    const select=async(operationKey,target=b)=>{
      const {controlRevision,switchRevision,currentProfileId,currentProfileRevision}=await state();
      return {operationKey,expectedControlRevision:controlRevision,expectedSwitchRevision:switchRevision,
        currentProfileId,currentProfileRevision,modelProfileId:target.profileId,expectedProfileRevision:target.configurationRevision};
    };
    const proof={baseURL,providerId,sourceProfileId:a.profileId,sourceRevision:a.configurationRevision,sourceModelId:a.modelId,
      targetProfileId:b.profileId,targetRevision:b.configurationRevision,targetModelId:b.modelId,
      credentialSha256:createHash('sha256').update(apiKey).digest('hex'),wirePolicy:'same-recipient-compatible-chat-tools-utf8-v1',
      contextWindow:180000,maxInputTokens:mode==='too-small'?256:177000,maxOutputTokens:2048,validUntilMs:Date.now()+120000};
    const write=()=>writeFile(join(root,'model-switch-limits.json'),JSON.stringify([proof,
      {...proof,targetProfileId:other.profileId,targetRevision:other.configurationRevision,targetModelId:other.modelId}]),{mode:0o600});
    const waitFor=async(sample,accept)=>{
      let value;
      for (let i=0;i<90;i++) {value=await sample(); if (accept(value)) return value; await delay(90);}
      assert.fail('Timed out: '+JSON.stringify(value));
    };
    const send=operationKey=>request('chief/messages',{operationKey,content:'请继续核对任务。 Review the current totals.'});
    const inspectHost=fn=>inspect(join(root,'host.sqlite'),fn);
    stage='Owner selection';
    const choice=await select('choose-b');
    await request(route,choice,403,'wrong-owner-token');
    await request(route,choice,409);
    await write();
    const refused=await request(route,await select('wrong-account',other),409);
    assert.match(refused.error.message,/未核实/);
    assert.doesNotMatch(JSON.stringify(refused),/synthetic-account|credentialSha256|unapproved-account/);
    let firstNoteIds;
    if (mode==='live') {
      await send('first');
      await chief.demand('Owner');
      const initial = await chief.take();
      assert.equal(initial.wire.model,a.modelId);
      firstNoteIds = initial.noteIds;
    }
    const receipt=await request(route,choice);
    assert.deepEqual(receipt,{status:'pending',modelProfileId:b.profileId});
    assert.deepEqual(await request(route,choice),receipt);
    await request(route,{...choice,operationKey:'stale'},409);
    assert.equal((await state()).currentProfileId,a.profileId);
    assert.equal((await state()).status,'pending');
    if (mode!=='live') {
      stage='restart with pending selection';
      await stop();
      if (mode==='proof-changed') { proof.maxInputTokens++; await write(); }
      await start();
      assert.equal((await state()).status,'pending');
      await send('queued');
      const blocked=await waitFor(state,row=>row.status==='blocked');
      assert.equal(blocked.currentProfileId,a.profileId);
      assert.match(blocked.reason,mode==='too-small'?/输入上界/:/变化/);
      assert.equal((await current()).pendingAttentionCount,1);
      await stop();
      assert.deepEqual(model.trace,[]);
      inspectHost(db=>{
        assert.equal(db.prepare('SELECT COUNT(*) AS total FROM modelRequests').get().total,0);
        const row=db.prepare('SELECT * FROM attention WHERE agentId=?').get(agentId);
        assert.equal(row.status,'Pending');
        assert.equal(row.attempts,0);
        assert.equal(row.handoffRequestId,null);
      });
      stage='restart blocked, manually continue A';
      await start();
      assert.deepEqual(await state(),blocked);
      assert.deepEqual(await request(route,await select('keep-a',a)),{status:'available',modelProfileId:a.profileId});
      await chief.demand('Owner');
      assert.equal((await chief.take()).wire.model,a.modelId);
      await chief.finish();
      await waitFor(current,row=>!row.pendingAttentionCount);
      await stop();
      assert.equal(inspectHost(db=>db.prepare('SELECT count(*) AS total FROM modelRequests').get().total),1);
      return;
    }
    stage='A creates one task; an Owner note waits through tool follow-up';
    await send('second');
    const title='核对明细 Rollup';
    const [created]=await chief.step('Home','create_task',p=>({title,operation_key:'appoint',brief:'逐项核对核算结果。',
      assignee:p.ref('Home','Router'),internal_only:true}),{refs:['assignee']});
    const continuation = await chief.take();
    assert.equal(continuation.wire.model,a.modelId);
    assert.deepEqual(continuation.noteIds.filter(id=>!firstNoteIds.includes(id)),[]);
    assert.equal((await state()).status,'pending');
    await router.demand(title);
    assert.equal((await router.take()).wire.model,a.modelId);
    await router.open('Home',title);
    await router.step('TaskDetail','submit_work',()=>({operation_key:'ordinary',result:'总计 123 verified.'}),{name:title});
    await router.finish();
    await waitFor(current,row=>row.pendingAttentionCount===2);
    await chief.finish();
    stage='B sees the same task with both original demands and complete A history';
    await chief.demand(title);
    const next=await chief.take();
    assert.equal(next.wire.model,b.modelId);
    assert.equal(next.wire.max_tokens,proof.maxOutputTokens);
    assert.ok(next.wire.tools.length);
    assert.ok(next.wire.messages.some(row=>row.role==='tool' && row.tool_call_id===created.tool_call_id));
    assert.doesNotMatch(JSON.stringify(next.wire.messages),/source-a|target-b|模型切换|model switch/i);
    const active=await state();
    assert.equal(active.status,'applied');
    assert.equal(active.currentProfileId,b.profileId);
    assert.equal(active.controlRevision,choice.expectedControlRevision+1);
    assert.deepEqual((await current()).appGrants,appGrants);
    await chief.open('Home',title);
    assert.equal((await chief.take()).wire.model,b.modelId);
    assert.match((await chief.take()).view('TaskDetail',title).body,/123 verified/);
    await chief.step('TaskDetail','review_work',()=>({operation_key:'approve',decision:'accept'}),{name:title});
    await chief.finish();
    await waitFor(current,row=>!row.pendingAttentionCount);
    assert.deepEqual(await request(route,choice),receipt);
    assert.equal((await request('tasks')).items.filter(task=>task.title===title).length,1);
    await stop();
    stage='same durable session, unchanged colleague, one receipt per effect';
    inspectHost(db=>{
      const rows=db.prepare('SELECT * FROM modelRequests WHERE agentId=? ORDER BY rowid').all(agentId);
      assert.equal(new Set(rows.map(row=>row.sessionId)).size,1);
      assert.deepEqual(rows.map(row=>row.modelProfileId),[a.profileId,a.profileId,b.profileId,b.profileId,b.profileId]);
      assert.ok(rows.every(row=>row.status==='accepted'&&row.purpose==='business'));
      const firstB=db.prepare('SELECT * FROM modelAttempts WHERE requestId=?').get(rows[2].requestId);
      assert.equal(firstB.inputDigest,next.inputDigest);
      assert.equal(firstB.inputBytes,next.inputBytes);
      assert.equal(db.prepare('SELECT count(*) AS total FROM agents WHERE modelProfileId=?').get(b.profileId).total,1);
      const notes=db.prepare('SELECT status,handoffRequestId FROM attention WHERE agentId=? ORDER BY rowid').all(agentId);
      assert.ok(notes.every(row=>row.status==='HandedOff'));
      assert.deepEqual(notes.map(row=>row.handoffRequestId),[rows[0].requestId,rows[2].requestId,rows[2].requestId]);
      const ops=db.prepare("SELECT * FROM operations JOIN toolDeliveries USING(operationId) WHERE agentId=? ORDER BY operations.rowid").all(agentId);
      assert.ok(ops.every(row=>row.status==='succeeded'));
      assert.deepEqual(ops.map(row=>row.publicToolName),['office-Home-create_task','office-Home-open_detail','office-TaskDetail-review_work']);
      assert.equal(new Set(ops.map(row=>row.grantId)).size,1);
      assert.equal(new Set(ops.map(row=>row.incarnationId)).size,1);
      t.diagnostic('A→B: '+next.inputBytes+' bytes, '+next.wire.tools.length+' tools; original session, 3 demands and 3 tool receipts.');
    });
  } catch (err) {
    t.diagnostic(JSON.stringify({stage,trace:model.trace,stderr}));
    throw err;
  } finally {
    model.stop();
    try {await stop();} finally {await new Promise(resolve=>model.server.close(resolve)); await rm(dir,{recursive:true,force:true});}
  }
});
