import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { createScheduler } from '../src/agent/scheduler.mjs';

async function until(read, condition, label, limit=12000) {
  const stop=Date.now()+limit;
  do {
    const value=await read();
    if (condition(value)) return value;
    await delay(100);
  } while (Date.now()<stop);
  assert.fail(label);
}

test('opt-in Calendar admits one self-reminder only after genuine Office idle release and shows its current Task source', {
  timeout:85000,
}, async t => {
  const path=await realpath(await mkdtemp(join(tmpdir(),'aotui-calendar-journey-')));
  const root=join(path,'space'), descriptor=join(path,'endpoint.json');
  const model=scriptedActors(), {chief,router,executor}=model;
  model.server.listen(0,'127.0.0.1');
  await once(model.server,'listening');
  const host=spawn(process.execPath,[fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url)),
    '--data-dir',root,'--descriptor',descriptor,'--office-calendar'],{stdio:['ignore','pipe','inherit']});
  const exited=once(host,'exit');
  async function stopHost() {
    if (host.exitCode===null && host.signalCode===null) host.kill('SIGTERM');
    const [code]=await bounded(exited,'Calendar Host exit',17000).catch(async error=>{host.kill('SIGKILL');await exited;throw error;});
    assert.equal(code,0);
  }
  let officeDb,hostDb,diagnose,stage='launcher';
  try {
    await Promise.race([once(host.stdout,'data',{signal:AbortSignal.timeout(12000)}),exited.then(([code])=> {
      throw Error('Calendar Host exited before readiness: '+code);
    })]);
    const {apiUrl,token}=JSON.parse(await readFile(descriptor));
    async function api(path,body) {
      const response=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',headers:{
        'content-type':'application/json','x-aotui-local-token':token,
      },...(body&&{body:JSON.stringify(body)})});
      const value=await response.json();
      assert.ok(response.ok,JSON.stringify(value));
      return value;
    }
    const {profile}=await api('system/model-profiles',{operationKey:'model',providerId:'compatible',modelId:'fixture',
      baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1',apiKey:'calendar-loopback-only'});
    const company=await api('companies',{operationKey:'company',name:'Calendar Test',overview:'Synthetic invoices',departmentName:'Finance',
      modelProfileId:profile.profileId,employeeNames:{chief:'Chief',router:'Router',executor:'Executor'}});
    assert.equal(company.status,'ready');
    const request=(path,body)=>api('tenants/'+company.tenantId+'/'+path,body);
    const chiefState=async()=>(await request('governance/host')).agents.find(row=>row.role==='chief');
    diagnose=chiefState;
    const initial=await chiefState();
    const notices=()=>officeDb.prepare("SELECT * FROM outbox WHERE subject_type='reminder' ORDER BY request_id").all();
    officeDb=new DatabaseSync(join(root,'office.sqlite'),{readOnly:true});
    officeDb.exec('PRAGMA busy_timeout=3000');
    assert.equal(officeDb.prepare('PRAGMA user_version').get().user_version,6);

    stage='first genuine model request';
    await request('chief/messages',{operationKey:'warm',content:'Start the private follow-up test.'});
    await chief.demand('Owner');
    stage='create and acknowledge original Task';
    const title='Verify the open invoice records';
    await chief.step('Home','create_task',p=>({operation_key:'root',title,brief:'Keep the approved invoice records in the task.',
      internal_only:true,assignee:p.ref('Home','Router')}),{refs:['assignee']});
    await router.demand(title);
    await router.finish();
    const routerSeen=router.seenNotes();
    const sourceTask=(await request('tasks')).items.find(row=>row.title===title);
    assert.equal(sourceTask.status,'assigned');

    stage='schedule and replay through adopted inputs';
    const note='Review the authorized invoice records in the linked task.';
    const triggerAt=new Date(Date.now()+40000).toISOString();
    const input=p=>({operation_key:'private-review',trigger_at:triggerAt,note,linked_entity:p.ref('Home',title)});
    await chief.step('Home','create_reminder',input,{refs:['linked_entity']});
    await chief.step('Home','create_reminder',input,{refs:['linked_entity']});
    const before=chief.seenNotes();
    const original=officeDb.prepare('SELECT * FROM reminders').all();
    assert.equal(original.length,1);
    assert.equal(original[0].source_task_id,sourceTask.taskId);
    assert.equal(original[0].grant_id,initial.appGrants.find(g=>g.installationId==='office').grantId);
    assert.deepEqual(notices(),[]);
    await chief.finish();

    stage='actual idle release';
    const cold=await until(chiefState,row=>row.activity.hostStatus.primary==='Dormant' && row.lastCloseReport?.resourcesReleased,
      'Chief did not idle-close with actual release evidence',39000);
    assert.equal(cold.pendingAttentionCount,0);
    assert.ok(Date.now()<Date.parse(triggerAt),'test did not observe verified cold before the real due time');
    const closed=officeDb.prepare('SELECT released_at FROM worker_launches WHERE employee_id=?').all(original[0].employee_id);
    assert.equal(closed.length,1);
    await until(()=>officeDb.prepare('SELECT released_at FROM worker_launches WHERE employee_id=?').get(original[0].employee_id),
      row=>Number.isSafeInteger(row.released_at),'Office did not record the original runtime release',2500);
    assert.deepEqual(notices(),[]);

    stage='independent real clock expiry and cold handoff';
    const due=await chief.take();
    const id=await chief.demand(note,before);
    assert.deepEqual([...new Set(due.noteIds.filter(value=>!before.has(value)))],[id]);
    assert.match(due.view('Home').body,/My due reminders \(1\/1\)/);
    assert.ok(Date.now()>=Date.parse(triggerAt));
    const [notice]=notices();
    assert.equal(notice.request_id,id);
    assert.equal(notice.subject_id,original[0].reminder_id);
    assert.equal(notice.employee_id,original[0].employee_id);
    assert.equal(notice.grant_id,original[0].grant_id);
    assert.ok(notice.accepted_at);
    assert.ok(notice.created_at>=Date.parse(triggerAt));

    await chief.open('Home','Source task');
    assert.match((await chief.take()).view('TaskDetail',title).body,/Keep the approved invoice records in the task/);
    await chief.step('Home','resolve_reminder',p=>({target:p.ref('Home','Reminder'),decision:'acknowledge',
      operation_key:'acknowledge-review'}),{refs:['target']});
    assert.match((await chief.take()).view('Home').body,/My due reminders \(0\/0\)/);
    assert.doesNotMatch((await chief.take()).view('Home').body,/Review the authorized invoice records/);
    await chief.finish();
    const acknowledged=await until(notices,rows=>rows.length===1&&rows[0].handed_off_at,
      'Original Host cognition handoff was not returned to Office');
    assert.equal(acknowledged[0].request_id,id);
    const worker=officeDb.prepare('SELECT binding_id,released_at FROM worker_launches WHERE employee_id=? ORDER BY released_at DESC').all(original[0].employee_id);
    assert.equal(new Set(worker.map(row=>row.binding_id)).size,2);
    assert.equal(officeDb.prepare('SELECT status FROM reminders WHERE reminder_id=?').get(original[0].reminder_id).status,'acknowledged');
    assert.equal((await request('tasks')).items.find(row=>row.taskId===sourceTask.taskId).status,'assigned');
    assert.equal((await request('chief/messages')).items.length,1);
    assert.deepEqual(router.seenNotes(),routerSeen);
    assert.equal(executor.seenNotes().size,0);
    assert.equal(notices().length,1);

    // Host owns an exclusive SQLite lock until genuine shutdown.
    stage='offline durable handoff readback after true Host process exit';
    await stopHost();
    hostDb=new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
    const durable=hostDb.prepare('SELECT status,agentId,grantId FROM attention WHERE requestId=?').all(id);
    assert.deepEqual(durable.map(({status,agentId,grantId})=>[status,agentId,grantId]),[['HandedOff',initial.agentId,notice.grant_id]]);
  } catch (error) {
    const status=host.exitCode===null && await diagnose?.().catch(() => null);
    t.diagnostic(stage + ' ' + (status?.activity.blockingDetail ?? 'no Host blocker') + ' trace ' + JSON.stringify(model.trace));
    throw error;
  } finally {
    officeDb?.close();
    hostDb?.close();
    model.stop();
    await stopHost();
    await new Promise(resolve=>model.server.close(resolve));
    await rm(path,{recursive:true,force:true});
  }
});

test('the Outbox bridge skips refused and stale-grant candidates without starving the next page', async () => {
  const installationId='fixture-inbox', grantId='original-grant', incarnationId='original-installation';
  const rows=Array.from({length:102},(_,i)=>({requestId:'request-'+i,createdAt:i+1,installationId,grantId,incarnationId,
    agentId:i===100?'grant-changes-after-preflight':'original-owner'}));
  const checked=new Set(), accepted=[], replays=new Set();
  let rotated=false;
  const scheduler=createScheduler({root:tmpdir(),events:{invalidate(){}},platformFactory:()=>assert.fail('This bridge-only fixture has no Workers'),
    store:{
      listAgents:()=>[], listReleaseProofs:()=>[], listUnacknowledgedHandoffs:()=>[],
      getAgent:()=>({tenantId:'test'}),
      getInstallation(agentId) {
        return {appDefinitionId:'test-bridge',enabled:true,installationId,incarnationId,grantStatus:'active',principalId:agentId,
          grantId:agentId==='grant-changes-after-preflight'&&rotated?'replacement-grant':grantId};
      },
      acceptAttention(_,request) { accepted.push(request.requestId); },
    },
    applications:[{
      appDefinitionId:'test-bridge',name:'test-bridge',modulePath:fileURLToPath(import.meta.url),
      listOutbox(limit,cursor) {
        return rows.filter(row=>row.createdAt>(cursor?.createdAt??0)&&!replays.has(row.requestId)).slice(0,limit);
      },
      async beforeAccept(row) {
        checked.add(row.requestId);
        if (row.createdAt===101) { rotated=true; return true; }
        if (row.createdAt%3===0 && row.createdAt<=100) throw Error('Source probe refused');
        return row.createdAt>100;
      },
      onAccept(row) { replays.add(row.requestId); },
    }],
  });
  try {
    await scheduler.start();
    await until(()=>replays.size,n=>n===1,'withheld first page starved later healthy Outbox entry',3500);
    assert.equal(checked.size,102);
    assert.deepEqual(accepted,['request-101']);
    assert.ok(rotated);
  } finally {
    await scheduler.close();
  }
});
