import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openOfficeService } from '@aotui/office-app/service';
import { createScheduler } from '../src/agent/scheduler.mjs';
import { createHumanService } from '../src/human-api/service.mjs';
import { TenantEvents } from '../src/human-api/tenant-events.mjs';
import { startHostProcess } from '../src/launcher/index.mjs';
import { modelKeyFiles } from '../src/model/profiles.mjs';
import { openHostFromParent, provisionHostSpace } from '../src/storage/index.mjs';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';

const rootTitle = 'Department invoice verification';
const childTitle = 'Reconcile INV04 with the purchase and receiving records';
const goal = 'Review INV04. PO04 and GR04 show 30 units at 3,000 RMB. The invoice bills 33 units.';
const formerKey = 'b03-former-assignee-submission';
const formerCall = 'b03-submit-from-observed-revision-1';
const submitTool = 'office-TaskDetail-submit_work';
const ninaResult = 'PO04 and GR04 agree on 30 units. INV04 bills 33 units. Hold the 9,000 RMB excess for supplier correction.';

function capture(packet, type, name) {
  const view = packet.view(type, name);
  return { inputDigest: packet.inputDigest, inputBytes: packet.inputBytes, viewId: view.view_id, body: view.body,
    tools: packet.wire.tools.map(tool => tool.function.name) };
}

async function addNina({ store, office, tenantId, departmentId, profileId }) {
  const employee = { employeeId: randomUUID(), agentId: randomUUID(), role: 'executor',
    departmentId, name: 'Nina', profile: 'Verify invoices against approved source records.' };
  const nina = await office.addExecutor(tenantId, { operationKey: 'b03-add-nina', employee });
  const agent = { agentId: nina.agentId, tenantId, name: nina.name, instructions: nina.profile, modelProfileId: profileId };
  const binding = store.ensureAgentBinding({ ...agent, installationId: 'office', appDefinitionId: 'office' });
  store.ensureAgentBinding({ ...agent, installationId: 'memory', appDefinitionId: 'memory' });
  await office.configureInstallation({ tenantId, employeeId: nina.employeeId, agentId: nina.agentId,
    installationId: 'office', incarnationId: binding.incarnationId, grantId: binding.grantId });
  return nina;
}

async function attemptFormerSubmission(executor, held, observed, detail, moved) {
  assert.equal(await executor.take(), held);
  executor.release(held, [{ id: formerCall, name: submitTool, args: { view_id: observed.viewId,
    args: { operation_key: formerKey, result: 'Former assignee draft from task revision 1.' }, refSlots: [] } }]);
  const following = await executor.take();
  const result = following.wire.messages.find(row => row.role === 'tool' && row.tool_call_id === formerCall);
  assert.ok(result, 'The old request needs a correlated result');
  assert.match(JSON.stringify(result.content), /FORBIDDEN|TOOL_UNAVAILABLE/);
  const home = capture(following, 'Home');
  assert.ok(!home.body.includes(childTitle), 'The former assignee must lose the actionable task');
  const afterRejected = await detail();
  assert.equal(afterRejected.task.revision, moved.task.revision);
  assert.deepEqual(afterRejected.submissions, []);
  await executor.step('Home', 'search', () => ({ query: childTitle, entity_types: ['task'], scope: 'all' }));
  await executor.open('SearchResults', childTitle);
  const read = capture(await executor.take(), 'TaskDetail', childTitle);
  assert.ok(read.body.includes('**Task revision:** 2') && read.body.includes('[Nina]'));
  assert.ok(!read.tools.includes(submitTool));
  await executor.finish();
  return { result: result.content, home, read, afterRejected };
}

async function openNinaAssignment(nina, firstNotice, originalNotice) {
  const notice = await firstNotice;
  assert.notEqual(notice, originalNotice);
  const home = capture(await nina.take(), 'Home');
  assert.ok(home.body.includes(childTitle) && home.body.includes('requirements v1') && home.body.includes('Nina'));
  const [opened] = await nina.open('Home', childTitle);
  const task = capture(await nina.take(), 'TaskDetail', childTitle);
  assert.ok(task.body.includes('**Task revision:** 2') && task.tools.includes(submitTool));
  return { notice, home, task, openedCall: opened.tool_call_id };
}

async function exercise(root) {
  const store = await openHostFromParent(root);
  const model = scriptedActors({ additionalActors: ['Nina'] });
  const { chief, router, executor } = model;
  const nina = model.actor('Nina');
  let office, scheduler, stage = 'trusted company setup';
  try {
    model.server.listen(0, '127.0.0.1');
    await once(model.server, 'listening');
    office = await openOfficeService({ dbPath: join(root, 'office.sqlite'), spaceId: store.spaceId,
      hostEpoch: store.hostEpoch, launchId: store.launchId });
    const events = new TenantEvents(), vault = modelKeyFiles(root);
    scheduler = createScheduler({ store, office, events, vault, root });
    const api = createHumanService({ store, office, events, vault, scheduler });
    const { profile } = api.modelProfile({}, {}, { operationKey: 'b03-profile', providerId: 'compatible',
      modelId: 'fixture', baseURL: 'http://127.0.0.1:' + model.server.address().port + '/v1', apiKey: 'loopback-fixture' });
    const company = await api.createCompany({}, {}, { operationKey: 'b03-company', name: 'Invoice handover fixture',
      overview: 'Synthetic invoice records', departmentName: 'Accounts payable', modelProfileId: profile.profileId,
      employeeNames: { chief: 'Chief', router: 'Router', executor: 'Executor' } });
    assert.equal(company.status, 'ready');
    const { tenantId } = company;
    const org = await office.readOrganization(tenantId);
    const hired = await addNina({ store, office, tenantId, departmentId: org.departments[0].departmentId, profileId: profile.profileId });
    const roster = Object.fromEntries([...org.employees, hired].map(({ name, agentId, employeeId, departmentId }) =>
      [name, { agentId, employeeId, departmentId, grantId: store.getInstallation(agentId, 'office').grantId }]));
    assert.equal(roster.Nina.departmentId, roster.Executor.departmentId);
    assert.notEqual(roster.Nina.grantId, roster.Executor.grantId);
    await scheduler.start();
    const { message } = await api.chiefSend({ tenantId }, {}, { operationKey: 'b03-owner', content: goal });

    stage = 'original assignment and held old Office observation';
    await chief.demand('Owner');
    await chief.open('Home', 'Owner');
    await chief.step('Home', 'create_task', packet => ({ operation_key: 'b03-root', title: rootTitle, brief: goal,
      assignee: packet.ref('Home', 'Router'), origin_message: packet.ref('Conversation', 'Owner message ' + message.seq, 'Owner') }),
    { refs: ['assignee', 'origin_message'] });
    await chief.finish();
    await router.demand(rootTitle);
    await router.open('Home', rootTitle);
    await router.step('Home', 'create_task', packet => ({ operation_key: 'b03-child', title: childTitle, brief: goal,
      parent_task: packet.ref('Home', rootTitle), assignee: packet.ref('Home', 'Executor') }), { refs: ['parent_task', 'assignee'] });
    const originalNotice = await executor.demand(childTitle);
    const originalHome = capture(await executor.take(), 'Home');
    const [opened] = await executor.open('Home', childTitle);
    const held = await executor.take();
    const observed = capture(held, 'TaskDetail', childTitle);
    assert.ok(observed.body.includes('**Task revision:** 1') && observed.tools.includes(submitTool));
    const tasks = (await api.tasks({ tenantId }, {})).items;
    const child = tasks.find(task => task.title === childTitle), parent = tasks.find(task => task.title === rootTitle);
    const detail = () => api.task({ tenantId, taskId: child.taskId });
    const before = await detail();
    assert.equal(before.task.parentId, parent.taskId);
    assert.equal(before.task.assignee.employeeId, roster.Executor.employeeId);
    assert.equal(before.task.revision, 1);

    stage = 'supervisor reassigns precisely the observed child';
    await router.open('Home', childTitle);
    const routerReceipt = router.step('TaskDetail', 'reassign', packet => ({ operation_key: 'b03-reassign',
      assignee: packet.ref('Home', 'Nina'), reason: 'Nina takes over the remaining verification.' }), { name: childTitle, refs: ['assignee'] })
      .then(async ([reassigned]) => { await router.finish(); return reassigned; });
    const firstNinaNotice = nina.demand(childTitle);
    // The first of these requests to get the spare run permit proves the commit.
    // The former assignee's already-observed request holds the other permit.
    await Promise.race([routerReceipt, firstNinaNotice]);
    const moved = await detail();
    assert.equal(moved.task.taskId, before.task.taskId);
    assert.equal(moved.task.parentId, before.task.parentId);
    assert.equal(moved.task.revision, before.task.revision + 1);
    assert.equal(moved.task.currentReqVersion, before.task.currentReqVersion);
    assert.equal(moved.task.assignee.employeeId, roster.Nina.employeeId);
    assert.equal(moved.task.status, 'assigned');
    assert.equal(moved.submissions.length, 0);
    const [change] = moved.reviewsAndChanges;
    assert.deepEqual([change.kind, change.taskRevision, change.actor.employeeId, change.fromAssignee.employeeId, change.toAssignee.employeeId],
      ['reassign', moved.task.revision, roster.Router.employeeId, roster.Executor.employeeId, roster.Nina.employeeId]);

    stage = 'old observed response and the replacement sees the new assignment';
    const [former, replacement, reassigned] = await Promise.all([
      attemptFormerSubmission(executor, held, observed, detail, moved),
      openNinaAssignment(nina, firstNinaNotice, originalNotice),
      routerReceipt,
    ]);

    stage = 'Nina receives her own original outbox entry and submits';
    const [submitted] = await nina.step('TaskDetail', 'submit_work', () => ({ operation_key: 'b03-nina-submission', result: ninaResult }),
      { name: childTitle });
    await nina.finish();

    stage = 'supervisor sees the only new submission';
    const reviewNotice = await router.demand(childTitle);
    const reviewHome = capture(await router.take(), 'Home');
    assert.ok(reviewHome.body.includes('Your review: submission v1 by Nina'));
    const [reviewOpened] = await router.open('Home', childTitle);
    const reviewView = capture(await router.take(), 'TaskDetail', childTitle);
    assert.ok(reviewView.body.includes('**Task revision:** 3') && reviewView.body.includes(ninaResult));
    assert.ok(reviewView.tools.includes('office-TaskDetail-review_work'));
    await router.finish();
    const final = await detail();
    assert.equal(final.task.taskId, before.task.taskId);
    assert.equal(final.task.parentId, before.task.parentId);
    assert.equal(final.task.revision, moved.task.revision + 1);
    assert.equal(final.task.status, 'pending_review');
    assert.equal(final.task.currentReqVersion, before.task.currentReqVersion);
    assert.equal(final.task.assignee.employeeId, roster.Nina.employeeId);
    assert.deepEqual(final.submissions.map(row => [row.subVersion, row.reqVersion, row.submitter.employeeId, row.resultMarkdown]),
      [[1, before.task.currentReqVersion, roster.Nina.employeeId, ninaResult]]);
    assert.equal(final.task.latestSubmissionId, final.submissions[0].submissionId);
    assert.deepEqual(final.reviewsAndChanges, moved.reviewsAndChanges);
    return {
      tenantId, hostEpoch: store.hostEpoch, roster, originalMessageId: message.messageId, rootTaskId: parent.taskId, childTaskId: child.taskId,
      before, moved, afterRejected: former.afterRejected, final,
      old: { originalNotice, originalHome, view: observed, result: former.result, oldHome: former.home, oldRead: former.read,
        openedCall: opened.tool_call_id },
      replacement: { ...replacement, submittedCall: submitted.tool_call_id },
      review: { notice: reviewNotice, home: reviewHome, task: reviewView, openedCall: reviewOpened.tool_call_id },
      reassignedCall: reassigned.tool_call_id,
    };
  } catch (error) {
    throw Error(stage + ': ' + error.message + '\nRecent fixture actions: ' + model.trace.slice(-18).join(', '), { cause: error });
  } finally {
    model.stop();
    try { await scheduler?.close(); } finally {
      try { await office?.close(); } finally {
        store.close();
        await new Promise(resolve => model.server.close(resolve));
      }
    }
  }
}

function verifyLedger(root, result) {
  const host = new DatabaseSync(join(root, 'host.sqlite'), { readOnly: true });
  const office = new DatabaseSync(join(root, 'office.sqlite'), { readOnly: true });
  try {
    function operation(call) {
      const row = host.prepare(`SELECT o.operationId,o.publicToolName,o.agentId,o.status,o.armedAtMs,q.requestId,q.acceptedAtMs,
        a.inputDigest,a.inputBytes,w.resourceRunId,w.backendRequestId,w.firstTerminalSeq,f.atMs terminalAtMs,
        json_extract(f.result,'$.result.data.taskId') taskId,json_extract(f.result,'$.result.data.revision') revision,
        json_extract(f.result,'$.result.data.submissionId') submissionId,json_extract(f.result,'$.result.error.code') errorCode
        FROM operations o JOIN modelRequests q USING(requestId)
        JOIN modelAttempts a ON a.requestId=q.requestId AND a.attemptOrdinal=q.acceptedAttempt
        LEFT JOIN workerDispatches w USING(operationId) LEFT JOIN operationFacts f ON f.seq=w.firstTerminalSeq
        WHERE o.toolCallId=?`).get(call);
      assert.ok(row, 'Missing original Host operation for ' + call);
      return row;
    }
    function notice(requestId, expectedEmployee, packet, opened) {
      const outbox = office.prepare(`SELECT request_id requestId,employee_id employeeId,grant_id grantId,subject_id taskId,
        home_projection_seq homeProjectionSeq,created_at createdAt,accepted_at acceptedAt,handed_off_at handedOffAt
        FROM outbox WHERE tenant_id=? AND request_id=? AND subject_type='task'`).get(result.tenantId, requestId);
      assert.equal(outbox?.taskId, result.childTaskId);
      assert.equal(outbox.employeeId, expectedEmployee.employeeId);
      assert.equal(outbox.grantId, expectedEmployee.grantId);
      assert.ok(outbox.createdAt <= outbox.acceptedAt && outbox.acceptedAt <= outbox.handedOffAt && outbox.handedOffAt);
      const coverage = host.prepare(`SELECT a.attentionId,a.status,m.covered,q.requestId,q.status requestStatus,
        p.inputDigest,p.inputBytes FROM attention a JOIN requestMembers m ON m.attentionId=a.attentionId AND m.requestId=a.handoffRequestId
        JOIN modelRequests q ON q.requestId=m.requestId AND q.agentId=a.agentId
        JOIN modelAttempts p ON p.requestId=q.requestId AND p.attemptOrdinal=q.acceptedAttempt
        WHERE a.requestId=? AND a.agentId=? AND a.grantId=?`).get(requestId, expectedEmployee.agentId, expectedEmployee.grantId);
      assert.equal(coverage?.status, 'HandedOff');
      assert.equal(coverage.covered, 1);
      assert.equal(coverage.requestStatus, 'accepted');
      assert.equal(coverage.requestId, opened.requestId);
      assert.equal(coverage.inputDigest, packet.inputDigest);
      assert.equal(coverage.inputBytes, packet.inputBytes);
      assert.equal(opened.status, 'succeeded');
      return { outbox, coverage };
    }
    const oldOpen = operation(result.old.openedCall);
    const moved = operation(result.reassignedCall);
    const former = operation(formerCall);
    const opened = operation(result.replacement.openedCall);
    const submit = operation(result.replacement.submittedCall);
    const reviewOpen = operation(result.review.openedCall);
    const notices = {
      original: notice(result.old.originalNotice, result.roster.Executor, result.old.originalHome, oldOpen),
      replacement: notice(result.replacement.notice, result.roster.Nina, result.replacement.home, opened),
      review: notice(result.review.notice, result.roster.Router, result.review.home, reviewOpen),
    };
    assert.equal(oldOpen.agentId, result.roster.Executor.agentId);
    assert.equal(moved.agentId, result.roster.Router.agentId);
    assert.equal(moved.publicToolName, 'office-TaskDetail-reassign');
    assert.equal(moved.status, 'succeeded');
    assert.deepEqual([moved.taskId, moved.revision], [result.childTaskId, result.moved.task.revision]);
    assert.equal(former.agentId, result.roster.Executor.agentId);
    assert.equal(former.publicToolName, submitTool);
    assert.ok(['failed', 'not_dispatched'].includes(former.status));
    assert.equal(former.inputDigest, result.old.view.inputDigest);
    assert.equal(former.inputBytes, result.old.view.inputBytes);
    assert.ok(oldOpen.terminalAtMs <= moved.armedAtMs && moved.terminalAtMs <= former.acceptedAtMs);
    assert.equal(submit.agentId, result.roster.Nina.agentId);
    assert.equal(submit.status, 'succeeded');
    assert.deepEqual([submit.taskId, submit.revision, submit.submissionId],
      [result.childTaskId, result.final.task.revision, result.final.task.latestSubmissionId]);
    assert.ok(notices.replacement.outbox.createdAt >= moved.armedAtMs && notices.replacement.outbox.createdAt <= moved.terminalAtMs);
    assert.ok(notices.review.outbox.createdAt >= submit.armedAtMs && notices.review.outbox.createdAt <= submit.terminalAtMs);
    const oldReceipts = office.prepare('SELECT count(*) n FROM operation_receipts WHERE tenant_id=? AND operation_key=?')
      .get(result.tenantId, formerKey).n;
    assert.equal(oldReceipts, 0);
    const submissions = office.prepare(`SELECT submission_id submissionId,submitter_id submitterId,sub_version subVersion,req_version reqVersion
      FROM submissions WHERE tenant_id=? AND task_id=?`).all(result.tenantId, result.childTaskId);
    assert.deepEqual(submissions.map(row => [row.submissionId, row.submitterId, row.subVersion, row.reqVersion]),
      [[result.final.task.latestSubmissionId, result.roster.Nina.employeeId, 1, 1]]);
    const desktops = host.prepare(`SELECT r.agentId,r.status,i.desktopId,i.instanceId FROM resourceRuns r
      JOIN runtimeResourceIdentities i USING(resourceRunId) WHERE r.installationId='office' ORDER BY r.createdAtMs`).all();
    assert.equal(new Set(desktops.map(row => row.desktopId)).size, 4);
    assert.ok(desktops.every(row => row.status === 'released'));
    return { oldOpen, moved, former, opened, submit, reviewOpen, notices, oldReceipts, submissions, desktops };
  } finally {
    office.close();
    host.close();
  }
}

if (process.argv[2] === '--reassignment-host') {
  try { process.send({ type: 'reassignment-result', proof: await exercise(process.argv[3]) }); }
  catch (error) { process.send({ type: 'reassignment-error', error: error.stack }); process.exitCode = 1; }
  finally { process.disconnect(); }
} else {
  test('the same Office child moves to Nina while a held former-assignee submission is rejected', { timeout: 65000 }, async t => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'office-reassignment-'))), root = join(dir, 'space');
    let owner, proof;
    try {
      provisionHostSpace(root);
      owner = startHostProcess({ root, entry: fileURLToPath(import.meta.url), args: ['--reassignment-host', root],
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      let result, error, stderr = '';
      owner.child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2200); });
      owner.child.on('message', message => {
        if (message.type === 'reassignment-result') result = message.proof;
        if (message.type === 'reassignment-error') error = message.error;
      });
      const exit = await bounded(owner.exited, 'reassignment Host exit', 55000);
      assert.equal(exit.code, 0, error || stderr);
      assert.ok(result, 'The original Host must report its evidence');
      proof = { ...result, ledger: verifyLedger(root, result), exit };
    } finally {
      if (owner && owner.child.exitCode === null && owner.child.signalCode === null) {
        owner.child.kill('SIGKILL');
        await owner.exited;
      }
      await rm(dir, { recursive: true, force: true });
    }
    t.diagnostic(JSON.stringify({ ...proof, privateCompanyRemoved: true }));
  });
}
