import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { descriptorClient } from '../../scripts/acceptance/local-host.mjs';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';

const rootTitle = 'Department recommendation after invoice review';
const departmentResult = 'Hold INV04 (PO04 and GR04) for a 9,000 RMB correction. Verify approved freight separately and keep the review evidence.';
const formalBody = 'The reviewed department recommendation is to hold INV04 for the 9,000 RMB correction and retain the PO04 and GR04 evidence.';
const reviewCall = 'office-recovery-accept-root';
const exhausted = 'PROVIDER_HTTP_429_RETRIES_EXHAUSTED';

async function stopHost(host) {
  if (host.child.connected) host.child.send({ type: 'aotui.shutdown' });
  try { assert.equal((await bounded(host.exited, 'graceful Host stop', 15000)).code, 0); }
  catch (error) {
    if (host.child.exitCode === null && host.child.signalCode === null) host.child.kill('SIGKILL');
    await host.exited;
    throw error;
  }
}

async function launchHost(runtime, space, descriptor) {
  const host = runtime.startHostProcess({ root: space, entry: join(runtime.hostRoot, 'src', 'daemon.mjs'),
    execPath: runtime.node, args: ['--data-dir', space, '--descriptor', descriptor], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  try {
    await bounded(new Promise((resolve, reject) => {
      host.child.on('message', message => {
        if (message.type === 'aotui.ready' && message.launchId === host.launchId) resolve();
      });
      host.exited.then(() => reject(Error('Host exited before ready')), reject);
    }), 'Host ready');
    return { host, api: descriptorClient(descriptor, new AbortController().signal) };
  } catch (error) { await stopHost(host); throw error; }
}

async function until(read, ready, description, timeoutMs = 18000) {
  const end = Date.now() + timeoutMs;
  let value;
  do {
    value = await read();
    if (ready(value)) return value;
    await delay(70);
  } while (Date.now() < end);
  assert.fail(description + ' ' + JSON.stringify(value));
}

function durableFacts(space, tenantId, agentId, taskId) {
  const host = new DatabaseSync(join(space, 'host.sqlite'), { readOnly: true });
  const office = new DatabaseSync(join(space, 'office.sqlite'), { readOnly: true });
  try {
    const session = host.prepare('SELECT sessionId,continuation,sourceRequestId FROM sessions WHERE agentId=?').get(agentId);
    const provider = host.prepare('SELECT requestId,sourceRequestId,failures,httpStatus,retryAtMs FROM providerRetryState WHERE sessionId=?')
      .get(session.sessionId) ?? null;
    const operations = host.prepare(`
      SELECT o.operationId,o.hostEpoch,o.requestId,o.toolCallId,o.publicToolName,o.status,w.resourceRunId,
        json_extract(f.result,'$.result.data.taskId') taskId,json_extract(f.result,'$.result.data.submissionId') submissionId,
        json_extract(f.result,'$.result.data.receiptId') receiptId,json_extract(f.result,'$.result.data.messageId') messageId
      FROM operations o LEFT JOIN workerDispatches w USING(operationId) LEFT JOIN operationFacts f ON f.seq=w.firstTerminalSeq
      WHERE o.agentId=? AND o.publicToolName IN ('office-TaskDetail-review_work','office-Conversation-send_message')
      ORDER BY o.armedAtMs,o.operationId`).all(agentId);
    const deliveries = office.prepare(`SELECT receipt_id receiptId,terminal_revision terminalRevision,status,delivered_message_id deliveryMessageId
      FROM human_deliveries WHERE tenant_id=? AND root_task_id=?`).all(tenantId, taskId);
    return { session, provider, operations, deliveries };
  } finally { office.close(); host.close(); }
}

test('resumes formal Office delivery after the Chief exhausts HTTP 429 retries and the Host restarts', { timeout: 90000 }, async t => {
  const app = process.env.AOTUI_OFFICE_RECOVERY_APP;
  const backend = app && join(await realpath(app), 'Contents', 'Resources', 'backend');
  const hostRoot = backend ? join(backend, 'super-agent-host') : fileURLToPath(new URL('..', import.meta.url));
  const { startHostProcess } = await import(pathToFileURL(join(hostRoot, 'src', 'launcher', 'index.mjs')).href);
  const { provisionHostSpace } = await import(pathToFileURL(join(hostRoot, 'src', 'storage', 'index.mjs')).href);
  const runtime = { hostRoot, startHostProcess, node: backend ? join(backend, 'node', 'bin', 'node') : process.execPath };
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'aotui-office-post-review-')));
  const space = join(dir, 'space'), descriptor = join(dir, 'endpoint.json');
  const traffic = [];
  let refuseChief = false;
  const model = scriptedActors({ httpErrorForRole(role) {
    const refused = role === 'Chief' && refuseChief;
    traffic.push({ role, httpStatus: refused ? 429 : 200, at: new Date().toISOString() });
    return refused ? 429 : undefined;
  } });
  const { chief, executor: router } = model;
  const evidence = { runtime: backend ? 'signed-package' : 'source-host', traffic, snapshots: [] };
  let active, stage = 'startup';
  try {
    await new Promise(resolve => model.server.listen(0, '127.0.0.1', resolve));
    provisionHostSpace(space);
    active = await launchHost(runtime, space, descriptor);
    const { profile } = await active.api('system/model-profiles', { operationKey: 'recovery-profile', providerId: 'compatible',
      modelId: 'fixture', baseURL: 'http://127.0.0.1:' + model.server.address().port + '/v1', apiKey: 'loopback-recovery-fixture' });
    const company = await active.api('companies', { operationKey: 'recovery-company', name: 'Office recovery fixture',
      overview: 'Synthetic payment review', modelProfileId: profile.profileId,
      employeeNames: { companyHead: 'Chief', orgDesignHead: 'Router', generalExecutor: 'Executor' } });
    assert.equal(company.status, 'ready');
    const request = (path, body) => active.api('tenants/' + company.tenantId + '/' + path, body);
    const org = await request('organization');
    const chiefEmployee = org.employees.find(employee => employee.isCompanyHead);
    const chiefId = chiefEmployee.agentId;
    const chiefState = async () => {
      const governance = await request('governance/host');
      const employee = governance.agents.find(row => row.agentId === chiefId);
      assert.ok(employee, 'Original Chief must remain installed');
      const { hostStatus, blockingReason, blockingDetail, blockingSince, nextRetryAt } = employee.activity;
      return { hostEpoch: governance.hostEpoch, agentId: employee.agentId, employeeId: employee.employeeId,
        grantIds: employee.appGrants.map(grant => grant.grantId), controlRevision: employee.operationalControl.controlRevision,
        pendingAttentionCount: employee.pendingAttentionCount, hostStatus, blockingReason, blockingDetail, blockingSince, nextRetryAt };
    };
    const { message: goal } = await request('chief/messages', { operationKey: 'initial-review-request',
      content: 'Review synthetic invoice INV04. PO04 and GR04 show 30 units at 3,000 RMB. The invoice bills 33 units. Return the reviewed recommendation here.' });

    stage = 'original assignment and departmental submission';
    await chief.demand('Owner');
    await chief.open('Home', 'Owner');
    await chief.step('Home', 'create_task', packet => ({ operation_key: 'recovery-root', title: rootTitle, brief: goal.content,
      assignee: packet.ref('Home', 'Executor'), origin_message: packet.ref('Conversation', 'Owner message ' + goal.seq, 'Owner') }),
    { refs: ['assignee', 'origin_message'] });
    await chief.finish();
    const [root] = (await request('tasks')).items;
    assert.ok(root?.taskId);
    const taskId = root.taskId;
    const detail = () => request('tasks/' + taskId);
    const messages = async () => (await request('chief/messages')).items;
    const capture = async phase => {
      const [worker, record, items] = await Promise.all([chiefState(), detail(), messages()]);
      const { task, submissions, reviewsAndChanges } = record;
      const snapshot = { phase, ...worker, task: { taskId: task.taskId, revision: task.revision,
        originMessageRef: task.originMessageRef, status: task.status, deliveryStage: task.deliveryStage,
        submissionIds: submissions.map(row => row.submissionId), reviews: reviewsAndChanges, receipt: task.deliveryReceipt },
      dm: items.map(item => ({ messageId: item.messageId, conversationId: item.conversationId, seq: item.seq,
        deliveredForRootTaskId: item.deliveredForRootTaskId ?? null })) };
      evidence.snapshots.push(snapshot);
      return snapshot;
    };
    evidence.identity = { tenantId: company.tenantId, chiefId, taskId, originalMessageId: goal.messageId,
      conversationId: goal.conversationId };
    await router.demand(rootTitle);
    await router.open('Home', rootTitle);
    await router.step('TaskDetail', 'submit_work', () => ({ operation_key: 'recovery-department-v1', result: departmentResult }),
      { name: rootTitle });
    await router.finish();
    const pending = await detail();
    assert.equal(pending.task.status, 'pending_review');
    assert.equal(pending.submissions.length, 1);
    const [submission] = pending.submissions;
    assert.equal(submission.resultMarkdown, departmentResult);
    assert.deepEqual(pending.task.originMessageRef, { messageId: goal.messageId, conversationId: goal.conversationId });

    stage = 'accept department v1 and exhaust the genuine HTTP 429 retries before delivery';
    await chief.demand(rootTitle);
    const [opened] = await chief.open('Home', rootTitle);
    const reviewPacket = await chief.take();
    const reviewView = reviewPacket.view('TaskDetail', rootTitle);
    const reviewTool = 'office-TaskDetail-review_work';
    assert.ok(reviewPacket.wire.tools.some(tool => tool.function.name === reviewTool));
    assert.ok(reviewView.body.includes(departmentResult));
    evidence.reviewCall = { callId: reviewCall, openedBy: opened.tool_call_id, viewId: reviewView.view_id,
      submissionId: submission.submissionId, subVersion: submission.subVersion };
    refuseChief = true;
    chief.release(reviewPacket, [{ id: reviewCall, name: reviewTool, args: { view_id: reviewView.view_id,
      args: { operation_key: 'accept-recovery-root', decision: 'accept' }, refSlots: [] } }]);
    let scheduled;
    await until(async () => {
      const state = await chiefState();
      if (!scheduled && state.blockingDetail === 'PROVIDER_HTTP_429' && state.nextRetryAt) scheduled = state;
      return state;
    }, state => state.blockingDetail === exhausted, 'Chief did not exhaust the 429 retries');
    evidence.scheduledRetry = scheduled ?? null;
    const before = await capture('before_host_stop');
    assert.equal(before.blockingReason, 'provider_auth_or_config_error');
    assert.equal(before.nextRetryAt, null);
    assert.equal(before.pendingAttentionCount, 0);
    assert.equal(before.task.status, 'accepted');
    assert.equal(before.task.deliveryStage, 'accepted_awaiting_chief_delivery');
    assert.equal(before.task.receipt, null);
    assert.deepEqual(before.task.submissionIds, [submission.submissionId]);
    assert.deepEqual(before.task.reviews.map(row => [row.kind, row.subVersion, row.actor.employeeId]),
      [['accept', submission.subVersion, chiefEmployee.employeeId]]);
    assert.deepEqual(before.dm.map(item => item.messageId), [goal.messageId]);
    assert.equal(traffic.filter(row => row.httpStatus === 429).length, 3);

    stage = 'stop and reopen the same company with the durable retry gate intact';
    await stopHost(active.host);
    active = undefined;
    const stopped = evidence.stoppedJournal = durableFacts(space, company.tenantId, chiefId, taskId);
    assert.deepEqual(stopped.operations.map(row => [row.toolCallId, row.status, row.taskId, row.submissionId]),
      [[reviewCall, 'succeeded', taskId, submission.submissionId]]);
    assert.equal(stopped.session.continuation, 'followup_pending');
    assert.equal(stopped.session.sourceRequestId, stopped.operations[0].requestId);
    assert.equal(stopped.provider.sourceRequestId, stopped.session.sourceRequestId);
    assert.equal(stopped.provider.failures, 3);
    assert.equal(stopped.provider.retryAtMs, null);
    assert.deepEqual(stopped.deliveries, []);

    active = await launchHost(runtime, space, descriptor);
    const boot = await active.api('system/bootstrap-status');
    assert.deepEqual(boot.companies.map(item => item.tenantId), [company.tenantId]);
    const restarted = await capture('after_host_restart');
    assert.equal(restarted.hostEpoch, before.hostEpoch + 1);
    assert.equal(restarted.agentId, before.agentId);
    assert.equal(restarted.employeeId, before.employeeId);
    assert.deepEqual(restarted.grantIds, before.grantIds);
    assert.equal(restarted.controlRevision, before.controlRevision);
    assert.equal(restarted.blockingDetail, before.blockingDetail);
    assert.equal(restarted.nextRetryAt, before.nextRetryAt);
    assert.deepEqual(restarted.task, before.task);
    assert.deepEqual(restarted.dm, before.dm);
    const requestCount = traffic.length;
    refuseChief = false;
    await delay(650);
    const healthyService = await capture('service_restored_before_resume');
    assert.equal(healthyService.blockingDetail, exhausted);
    assert.equal(healthyService.nextRetryAt, null);
    assert.equal(traffic.length, requestCount);

    stage = 'resume only the original Chief through the existing Human API';
    const { agent: resumed } = await request('governance/host/actions', { action: 'resume', agentId: chiefId,
      expectedControlRevision: restarted.controlRevision, operationKey: 'resume-chief-after-429',
      reason: 'The local model fixture is serving requests again.' });
    evidence.resume = { action: 'resume', agentId: resumed.agentId, controlRevision: resumed.operationalControl.controlRevision,
      blockingReason: resumed.activity.blockingReason, blockingDetail: resumed.activity.blockingDetail,
      nextRetryAt: resumed.activity.nextRetryAt };
    assert.equal(resumed.agentId, chiefId);
    assert.equal(resumed.operationalControl.controlRevision, before.controlRevision + 1);
    const recovered = await chief.take();
    const originalReview = recovered.wire.messages.find(message => message.role === 'tool' && message.tool_call_id === reviewCall);
    assert.ok(originalReview?.content.includes(taskId), 'recovery request must contain the committed review result');
    assert.ok(originalReview.content.includes(submission.submissionId));
    evidence.recoveredRequest = { inputDigest: recovered.inputDigest, inputBytes: recovered.inputBytes,
      originalReviewCallId: originalReview.tool_call_id };
    const afterResume = await capture('after_resume_before_delivery');
    assert.equal(afterResume.blockingDetail, null);
    assert.equal(afterResume.nextRetryAt, null);
    assert.deepEqual(afterResume.task, before.task);
    assert.deepEqual(afterResume.dm, before.dm);

    stage = 'deliver once from the reopened original DM';
    await chief.step('Home', 'search', () => ({ query: 'Owner', entity_types: ['dm'] }));
    const [openedConversation] = await chief.open('SearchResults', 'Owner');
    const conversation = await chief.take();
    assert.equal(conversation.hasView('TaskDetail', rootTitle), false);
    assert.equal(conversation.wire.tools.some(tool => tool.function.name === reviewTool), false);
    const { ready_deliveries: readyDeliveries } = JSON.parse(openedConversation.content);
    assert.deepEqual(readyDeliveries, [{ title: rootTitle, delivery_for: conversation.ref('Conversation', rootTitle, 'Owner') }]);
    const [sent] = await chief.step('Conversation', 'send_message', () => ({ operation_key: 'recovery-formal-delivery',
      content: formalBody, delivery_for: readyDeliveries[0].delivery_for, request_attention: false }),
    { name: 'Owner', refs: ['delivery_for'] });
    await chief.finish();
    const delivered = await capture('formally_delivered');
    const receipt = delivered.task.receipt;
    assert.ok(receipt);
    assert.equal(receipt.status, 'delivered');
    assert.equal(receipt.terminalRevision, before.task.revision);
    assert.equal(delivered.task.deliveryStage, 'delivered');
    assert.equal(delivered.task.revision, before.task.revision);
    assert.deepEqual(delivered.task.reviews, before.task.reviews);
    assert.deepEqual(delivered.task.submissionIds, before.task.submissionIds);
    assert.deepEqual(delivered.dm.map(item => item.messageId), [goal.messageId, receipt.deliveryMessageId]);
    assert.equal(delivered.dm[1].conversationId, goal.conversationId);
    assert.equal(delivered.dm[1].deliveredForRootTaskId, taskId);
    const [,formalMessage] = await messages();
    assert.equal(formalMessage.content, formalBody);
    assert.ok(sent.content.includes(receipt.receiptId));
    evidence.formalMessage = { ...delivered.dm[1], content: formalMessage.content };

    stage = 'verify the same review operation and single receipt in the closed ledgers';
    await stopHost(active.host);
    active = undefined;
    const final = evidence.finalJournal = durableFacts(space, company.tenantId, chiefId, taskId);
    assert.equal(final.session.sessionId, stopped.session.sessionId);
    assert.equal(final.provider, null);
    assert.equal(final.operations.length, 2);
    assert.deepEqual(final.operations[0], stopped.operations[0]);
    const delivery = final.operations[1];
    assert.equal(delivery.toolCallId, sent.tool_call_id);
    assert.equal(delivery.hostEpoch, restarted.hostEpoch);
    assert.equal(delivery.status, 'succeeded');
    assert.equal(delivery.receiptId, receipt.receiptId);
    assert.equal(delivery.messageId, receipt.deliveryMessageId);
    assert.deepEqual(final.deliveries.map(row => ({ ...row })), [{ receiptId: receipt.receiptId, terminalRevision: before.task.revision,
      status: 'delivered', deliveryMessageId: receipt.deliveryMessageId }]);
    evidence.result = 'PASS';
  } catch (error) {
    evidence.result = 'FAIL';
    evidence.stage = stage;
    throw Error(stage + ': ' + error.message + '\nRecent fixture actions: ' + model.trace.slice(-12).join(', '), { cause: error });
  } finally {
    model.stop();
    try { if (active) await stopHost(active.host); }
    finally {
      await new Promise(resolve => model.server.close(resolve));
      await rm(dir, { recursive: true, force: true });
      t.diagnostic(JSON.stringify(evidence));
    }
  }
});
