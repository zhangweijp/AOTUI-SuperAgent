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
import { acceptedNotices, bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { scriptedCompanyNames } from './fixtures/office-company.mjs';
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
    const company=await api('companies',{operationKey:'company',name:'Calendar Test',overview:'Synthetic invoices',
      modelProfileId:profile.profileId,employeeNames:scriptedCompanyNames});
    assert.equal(company.status,'ready');
    const request=(path,body)=>api('tenants/'+company.tenantId+'/'+path,body);
    const chiefState=async()=>(await request('governance/host')).agents.find(row=>row.role==='chief');
    diagnose=chiefState;
    const initial=await chiefState();
    const notices=()=>officeDb.prepare("SELECT * FROM outbox WHERE subject_type='reminder' ORDER BY request_id").all();
    officeDb=new DatabaseSync(join(root,'office.sqlite'),{readOnly:true});
    officeDb.exec('PRAGMA busy_timeout=3000');
    assert.equal(officeDb.prepare('PRAGMA user_version').get().user_version,21);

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
    const fingerprint=await chief.demand(note,before);
    assert.deepEqual([...new Set(due.noteIds.filter(value=>!before.has(value)))],[fingerprint]);
    assert.ok(due.notes.some(item=>item.includes('type="reminder"')));
    assert.match(due.view('Home').body,/Tasks requiring action \(1\/1\)/);
    assert.match(due.view('Home').body,/My delegated work \(0\/0\)/);
    assert.equal(due.view('Home').body.split(title).length-1,1);
    assert.ok(Date.now()>=Date.parse(triggerAt));
    const [notice]=notices();
    const id=notice.request_id;
    assert.ok(!JSON.stringify(due.wire).includes(id));
    assert.equal(notice.subject_id,original[0].reminder_id);
    assert.equal(notice.employee_id,original[0].employee_id);
    assert.equal(notice.grant_id,original[0].grant_id);
    assert.ok(notice.accepted_at);
    assert.ok(notice.created_at>=Date.parse(triggerAt));

    await chief.open('Home',title);
    assert.match((await chief.take()).view('TaskDetail',title).body,/Keep the approved invoice records in the task/);
    await chief.step('Home','resolve_reminder',p=>({target:p.ref('Home','Due reminder'),decision:'acknowledge',
      operation_key:'acknowledge-review'}),{refs:['target']});
    assert.match((await chief.take()).view('Home').body,/My due reminders \(0\/0\)/);
    assert.match((await chief.take()).view('Home').body,/My delegated work \(1\/1\)/);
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
    assert.deepEqual(acceptedNotices(hostDb,due).map(row=>row.requestId),[id]);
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

for (const withDelegations of [false, true]) test(withDelegations
  ? 'the Office review presents distinct work and private source counts, then carries an exact charter proposal to the company head'
  : 'the desktop starts one missed daily review through the normal collaboration profile and keeps the recorded result on reopen', {
  timeout: 85000,
}, async () => {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'aotui-daily-review-')));
  const root = join(path, 'space'), descriptor = join(path, 'endpoint.json'), officeFile = join(root, 'office.sqlite');
  const backend = process.env.AOTUI_DESKTOP_TEST_APP && join(process.env.AOTUI_DESKTOP_TEST_APP, 'Contents', 'Resources', 'backend');
  const node = backend ? join(backend, 'node', 'bin', 'node') : process.execPath;
  const entry = backend ? join(backend, 'super-agent-host', 'src', 'desktop-launch.mjs') :
    fileURLToPath(new URL('../src/desktop-launch.mjs', import.meta.url));
  const model = scriptedActors(), { chief, router, executor } = model;
  let host, exited;
  async function startHost(args = []) {
    host = spawn(node, [entry, '--data-dir', root, '--descriptor', descriptor, ...args], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    exited = once(host, 'exit');
    await Promise.race([
      once(host.stdout, 'data', { signal: AbortSignal.timeout(12000) }),
      exited.then(([code]) => { throw Error('Daily review Host exited before readiness: ' + code); }),
    ]);
    const {apiUrl, token} = JSON.parse(await readFile(descriptor));
    return async (path, body) => {
      const response = await fetch(apiUrl + '/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'x-aotui-local-token': token, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const result = await response.json();
      assert.equal(response.ok, true, result.error?.code);
      return result;
    };
  }
  async function stopHost() {
    if (!host) return;
    const child = host;
    host = undefined;
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const [code] = await bounded(exited, 'daily review Host exit', 18000).catch(async error => {
      child.kill('SIGKILL');
      await exited;
      throw error;
    });
    assert.equal(code, 0);
  }
  try {
    model.server.listen(0, '127.0.0.1');
    await once(model.server, 'listening');
    const setup = await startHost();
    const { profile } = await setup('system/model-profiles', {
      operationKey: 'profile', providerId: 'compatible', modelId: 'fixture', apiKey: 'loopback-daily-review-fixture',
      baseURL: 'http://127.0.0.1:' + model.server.address().port + '/v1',
    });
    const timezone = [8, 9, 10].includes(new Date().getUTCHours()) ? 'Asia/Shanghai' : 'UTC';
    const { tenantId, status } = await setup('companies', {
      operationKey: 'company', name: 'Daily review test', overview: 'Synthetic company for review.', timezone,
      modelProfileId: profile.profileId, employeeNames: scriptedCompanyNames,
    });
    assert.equal(status, 'ready');
    const tenant = 'tenants/' + tenantId + '/';
    const was = await setup(tenant + 'governance/host');
    const designHead = was.agents.find(row => row.displayName === scriptedCompanyNames.orgDesignHead);
    assert.ok(designHead);
    const original = await setup(tenant + 'organization');
    const rapid = original.orgUnits.find(row => row.systemRole === 'rapid_response');
    const samples = [
      { daysAgo: 19, titles: ['Original compliance report'] },
      { daysAgo: 12, titles: ['Earlier incident note'] },
      { daysAgo: 2, titles: ['Invoice report', 'Invoice FAQ'] },
    ];
    const history = [];
    if (withDelegations) for (const { daysAgo, titles } of samples) {
      const { message } = await setup(tenant + 'chief/messages', {
        operationKey: 'private-origin-' + daysAgo, content: 'PRIVATE-OWNER-REVIEW-MATERIAL ' + titles.join(' and '),
      });
      await chief.demand('Owner');
      await chief.open('Home', 'Owner');
      for (const title of titles) {
        await chief.step('Home', 'create_task', p => ({ title, operation_key: title, brief: 'Use the authorized evidence named in this assignment.',
          assignee: p.ref('Home', 'Executor'), origin_message: p.ref('Conversation', 'Owner message ' + message.seq, 'Owner') }),
        { refs: ['assignee', 'origin_message'] });
        await executor.demand(title);
        await executor.finish();
      }
      await chief.finish();
      history.push({ daysAgo, messageId: message.messageId });
    }
    await stopHost();

    // Place the genuine delegation receipts in older review windows while the test Host is closed.
    const db = new DatabaseSync(officeFile);
    try {
      const now = Date.now();
      const day = 86_400_000;
      assert.equal(db.prepare('UPDATE tenants SET created_at = ? WHERE tenant_id = ?').run(
        now - (withDelegations ? 20 : 2) * day, tenantId,
      ).changes, 1);
      for (const { daysAgo, messageId } of history) {
        db.prepare('UPDATE messages SET created_at = ? WHERE tenant_id = ? AND message_id = ?').run(now - daysAgo * day, tenantId, messageId);
        db.prepare('UPDATE tasks SET created_at = ? WHERE tenant_id = ? AND origin_message_id = ?').run(now - daysAgo * day, tenantId, messageId);
      }
    } finally { db.close(); }
    const configured = await startHost(['--office-collaboration']);
    await router.demand('Review day:');
    const packet = await router.take();
    const home = packet.view('Home').body;
    const result = withDelegations ? { disposition: 'report', report: 'Keep the current team. Give the invoice report and FAQ independent acceptance checks.' } :
      { disposition: 'no_recommendation' };
    if (withDelegations) {
      assert.match(home, /Last 7 days: .*"deliverables":2,"sourceGroups":1,"activeSourceGroups":1,"firstDelegatedSources":1,"inaccessibleSources":1/);
      assert.match(home, /Last 28 days: .*"deliverables":4,"sourceGroups":3,"activeSourceGroups":3,"firstDelegatedSources":3,"inaccessibleSources":3/);
      assert.ok(!JSON.stringify(packet.wire).includes('PRIVATE-OWNER-REVIEW-MATERIAL'));
      await router.open('Home', 'Invoice FAQ');
      const sample = (await router.take()).view('TaskDetail', 'Invoice FAQ').body;
      assert.ok(sample.includes('Use the authorized evidence named in this assignment.'));
      assert.ok(!sample.includes('Original Owner message'));
    } else {
      assert.match(home, /Last 7 days: .*"deliverables":0/);
      assert.match(home, /Last 28 days: .*"deliverables":0/);
      assert.match(home, /Earlier dates without a review: 1/);
    }
    const reviewKey = 'complete-review';
    const [outcome] = await router.step('Home', 'resolve_reminder', p => ({ target: p.ref('Home', 'Reminder'),
      decision: 'acknowledge', operation_key: reviewKey, daily_review: result }),
    { refs: ['target'] });
    assert.ok(JSON.stringify(outcome.content).includes(result.report ?? result.disposition));
    if (withDelegations) {
      const currentRapid = async () => (await configured(tenant + 'organization')).orgUnits.find(row => row.unitId === rapid.unitId);
      assert.deepEqual(await currentRapid(), rapid);
      await router.step('Home', 'search', () => ({ query: rapid.name, entity_types: ['org_unit'] }));
      await router.open('SearchResults', rapid.name);
      const body = rapid.charterBody + '\n\nFor separately requested results, verify each acceptance criterion independently.';
      await router.step('OrganizationDetail', 'propose_charter', () => ({ operation_key: 'suggest-charter', body }), { name: rapid.name });
      await router.step('OrganizationDetail', 'review_charter', () => ({ operation_key: 'review-charter', verdict: 'approve',
        comment: result.report }), { name: rapid.name });
      assert.deepEqual(await currentRapid(), rapid);
      await router.finish();
      await chief.demand(rapid.name);
      await chief.open('Home', rapid.name);
      assert.ok((await chief.take()).view('OrganizationDetail', rapid.name).body.includes(result.report));
      await chief.step('OrganizationDetail', 'decide_charter', () => ({ operation_key: 'company-decision', decision: 'approve',
        reason: 'The evidence supports separate verification within the existing unit.' }), { name: rapid.name, error: 'CONFLICT' });
      await chief.finish();
      const decided = await currentRapid();
      assert.equal(decided.charterVersion, rapid.charterVersion);
      assert.equal(decided.charterBody, rapid.charterBody);
      assert.equal((await configured(tenant + 'organization')).orgUnits.length, original.orgUnits.length);
    } else await router.finish();
    assert.equal((await configured(tenant + 'tasks')).items.length, withDelegations ? 4 : 0);
    await stopHost();

    function facts() {
      const db = new DatabaseSync(officeFile, { readOnly: true });
      try {
        const receipt = db.prepare('SELECT result FROM operation_receipts WHERE tenant_id = ? AND principal = ? AND operation_key = ?')
          .get(tenantId, 'employee:' + designHead.employeeId, reviewKey);
        return {
          runs: db.prepare('SELECT * FROM daily_review_runs WHERE tenant_id = ?').all(tenantId),
          outbox: db.prepare("SELECT request_id, employee_id, handed_off_at FROM outbox WHERE tenant_id = ? AND subject_type = 'reminder'").all(tenantId),
          result: receipt && JSON.parse(receipt.result).dailyReview,
        };
      } finally { db.close(); }
    }
    const completed = facts();
    assert.equal(completed.runs.length, 1);
    assert.equal(completed.runs[0].status, 'completed');
    assert.equal(completed.runs[0].completion_receipt_key, reviewKey);
    assert.deepEqual(completed.result, { ...result, localDate: completed.runs[0].local_date,
      completedAt: new Date(completed.runs[0].completed_at).toISOString() });
    assert.equal(completed.outbox.length, 1);
    const durable = new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
    try {
      assert.deepEqual(acceptedNotices(durable,packet).map(row=>row.requestId),[completed.outbox[0].request_id]);
    } finally { durable.close(); }
    assert.equal(completed.outbox[0].employee_id, designHead.employeeId);
    assert.ok(completed.outbox[0].handed_off_at);
    const activity = model.trace.slice();

    const reopened = await startHost(['--office-collaboration']);
    assert.ok((await reopened(tenant + 'governance/host')).hostEpoch > was.hostEpoch);
    await delay(1100);
    await stopHost();
    assert.deepEqual(facts(), completed);
    assert.deepEqual(model.trace, activity);
  } finally {
    model.stop();
    try { await stopHost(); } finally {
      await new Promise(resolve => model.server.close(resolve));
      await rm(path, { recursive: true, force: true });
    }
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
