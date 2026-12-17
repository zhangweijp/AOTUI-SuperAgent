import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { openOfficeService } from '@aotui/office-app/service';
import { createScheduler } from '../src/agent/scheduler.mjs';
import { createCompanies } from '../src/human-api/companies.mjs';
import { startHostProcess } from '../src/launcher/index.mjs';
import { modelKeyFiles } from '../src/model/profiles.mjs';
import { openHostFromParent, provisionHostSpace } from '../src/storage/index.mjs';
import { scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { addReviewer, createReviewDepartment, scriptedCompanyNames } from './fixtures/office-company.mjs';

const humanKey = 'im07-owner-request';
const businessKey = 'im07-chief-create';
const goal = 'Create one internal verification task using operation key ' + businessKey + '.';
const title = 'Verify a single committed Office task';
const createTool = 'office-Home-create_task';
const searchTool = 'office-Home-search';
const writeArgs = { args: { title, brief: 'Verify this isolated single-commit test.',
  assignee: 'office.home.people[0]', internal_only: true, operation_key: businessKey }, refSlots: ['assignee'] };
const finalText = 'The original Office operation receipt is committed.';
const deliveryTool = 'office-Conversation-send_message';
const deliveryKey = 'b14-verified-formal-delivery';
const deliveryCall = 'b14-send-formal-delivery';
const reviewGoal = 'Reconcile synthetic invoice INV04. PO04 and GR04 show 30 units at 3,000 RMB. The invoice bills 33 units. Return the reviewed result here.';
const reviewRootTitle = 'Department recommendation for INV04';
const reviewChildTitle = 'Reconcile INV04 against PO04 and GR04';
const employeeDraft = 'PO04 and GR04 agree on 30 units. INV04 bills 33 units, a 9,000 RMB difference.';
const departmentDraft = 'Hold INV04 until the supplier corrects the 9,000 RMB overbilling. Retain PO04 and GR04 with the payment approval.';
const formalMessage = 'The reviewed department recommendation is to hold INV04 for a 9,000 RMB correction using PO04 and GR04.';

function officeTaskReceipt({ taskId, revision, reqVersion, submissionId }) {
  return { taskId, revision, reqVersion, submissionId };
}

function report(data) {
  writeSync(4, JSON.stringify(data) + '\n');
}

function crashBoundary(inspect) {
  // The real bridge catches journal errors. Deliver assertion failures to the parent at the same barrier.
  try { report(inspect()); } catch (error) { report({ failure: error.stack }); }
  // Keep the Host thread at the exact call boundary until its independent parent kills it.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}

async function runHost(phase, root, endpoint, previous) {
  const store = await openHostFromParent(root);
  const office = await openOfficeService({
    dbPath: join(root, 'office.sqlite'), spaceId: store.spaceId, hostEpoch: store.hostEpoch, launchId: store.launchId,
  });
  const vault = modelKeyFiles(root), events = { invalidate() {} };
  const identity = { spaceId: store.spaceId, pairId: store.pairId, hostEpoch: store.hostEpoch };
  const taskOutbox = new Map((previous?.taskOutbox ?? []).map(row => [row.requestId, row]));
  function observeOutbox(rows) {
    for (const row of rows) {
      if (previous && row.tenantId === previous.tenantId && row.agentId !== previous.outbox.agentId)
        taskOutbox.set(row.requestId, row);
    }
    return rows;
  }
  // These compose the ordinary product services. The only overrides observe calls or stop at a crash boundary.
  const start = async (overrides = {}) => {
    const app = overrides.office ?? office;
    const scheduler = createScheduler({ store, vault, events, root, maxConcurrentRuns: 1, ...overrides,
      office: { ...app, async listPendingAttentions(...args) { return observeOutbox(await app.listPendingAttentions(...args)); } },
    });
    await scheduler.start();
    return scheduler;
  };

  const services = { store, office, root, vault, events, identity, start, taskOutbox, observeOutbox };
  if (phase === 'before-outbox-ack') return stopBeforeOutboxAck(services, endpoint);
  if (phase === 'before-formal-delivery-receipt') return stopBeforeFormalDeliveryReceipt(services, endpoint);
  if (phase === 'recover-formal-delivery') return recoverFormalDelivery(services, previous);
  const resent = await originalOfficeRequest(services, previous);
  switch (phase) {
    case 'before-execution-receipt': return stopBeforeExecutionReceipt(services, previous, resent);
    case 'recover': return recoverOriginal(services, previous);
    case 'explicit-key-retry': return explicitlyRetryOfficeKey(services, previous);
    default: throw Error('Unknown test phase ' + phase);
  }
}

async function provisionCrashCompany({ store, office, vault, events }, endpoint, name, withReviewDepartment = false) {
  const companies = createCompanies({ store, office, vault, events });
  const { profile } = companies.modelProfile({}, {}, { operationKey: 'profile', providerId: 'compatible',
    modelId: 'fixture', baseURL: endpoint, apiKey: 'local-fixture-with-no-account' });
  const { tenantId, status } = await companies.createCompany({}, {}, { operationKey: 'company',
    name, overview: 'Local integration', modelProfileId: profile.profileId,
    employeeNames: withReviewDepartment
      ? { companyHead: 'Chief', orgDesignHead: 'Sofia', generalExecutor: 'General Executor' }
      : scriptedCompanyNames });
  assert.equal(status, 'ready');
  if (withReviewDepartment) {
    const request = (path, body) => {
      const method = path === 'organization/departments' ? 'createDepartment' : 'addExecutor';
      return companies[method]({ tenantId }, {}, body);
    };
    const { unitId } = await createReviewDepartment(request, { operationKey: 'billing', name: 'Billing review',
      headName: 'Router', modelProfileId: profile.profileId });
    await addReviewer(request, { operationKey: 'billing-reviewer', unitId, name: 'Executor', modelProfileId: profile.profileId });
  }
  return tenantId;
}

async function stopBeforeOutboxAck(services, endpoint) {
  const { store, office, identity, start } = services;
  const tenantId = await provisionCrashCompany(services, endpoint, 'Crash verification');
  const { message } = await office.sendChiefMessage(tenantId, { operationKey: humanKey, content: goal });
  assert.equal(message.dispatchState, 'saved');
  const [outbox] = await office.listPendingAttentions();
  await start({ office: { ...office, acknowledgeAttention: requestId => crashBoundary(() => {
    const [pending] = store.listPendingAttention(outbox.agentId);
    assert.equal(requestId, outbox.requestId);
    assert.equal(pending.requestId, requestId);
    assert.equal(pending.status, 'Pending');
    return { ...identity, tenantId, outbox, attentionId: pending.attentionId,
      messageId: message.messageId, conversationId: message.conversationId, seq: message.seq };
  }) } });
}

async function originalOfficeRequest({ store, office }, previous) {
  const { tenantId, outbox } = previous;
  assert.equal(store.spaceId, previous.spaceId);
  assert.equal(store.pairId, previous.pairId);
  assert.ok(store.hostEpoch > previous.hostEpoch);
  const inst = store.getInstallation(outbox.agentId, outbox.installationId);
  assert.equal(inst.grantId, outbox.grantId);
  assert.equal(inst.incarnationId, outbox.incarnationId);
  const resent = await office.sendChiefMessage(tenantId, { operationKey: humanKey, content: goal });
  assert.equal(resent.message.messageId, previous.messageId);
  assert.equal(resent.message.conversationId, previous.conversationId);
  assert.equal(resent.message.seq, previous.seq);
  assert.deepEqual((await office.listChiefMessages(tenantId)).items.map(m => m.messageId), [previous.messageId]);
  return resent;
}

async function stopBeforeExecutionReceipt({ store, office, identity, start, taskOutbox }, previous, resent) {
  const { tenantId, outbox, attentionId } = previous;
  assert.equal(resent.message.dispatchState, 'saved');
  await assert.rejects(office.sendChiefMessage(tenantId, { operationKey: humanKey, content: 'Different intent' }),
    { code: 'OPERATION_KEY_CONFLICT' });
  assert.deepEqual(await office.listPendingAttentions(), [outbox]);
  assert.deepEqual(store.listPendingAttention(outbox.agentId).map(row => row.attentionId), [attentionId]);
  let admission, dispatches = 0;
  await start({ store: { ...store,
    acceptAttention(auth, request) {
      const row = store.acceptAttention(auth, request);
      if (row.requestId === outbox.requestId) admission = row;
      return row;
    },
    armOperation(input) {
      const arm = store.armOperation(input);
      if (store.getOperation(input.operationId).publicToolName === createTool) dispatches++;
      return arm;
    },
    recordOperationFact(input) {
      const op = store.getOperation(input.operationId);
      if (op.publicToolName !== createTool || !input.runtimeTerminal) return store.recordOperationFact(input);
      return crashBoundary(() => {
        const receipt = input.result;
        assert.equal(receipt?.status, 'completed');
        assert.equal(receipt.result.success, true, JSON.stringify(receipt.result.error));
        assert.equal(typeof receipt.result.data.taskId, 'string');
        assert.equal(input.source, 'aotui_runtime');
        assert.equal(op.status, 'armed');
        assert.equal(op.grantId, outbox.grantId);
        assert.equal(op.agentId, outbox.agentId);
        assert.equal(admission?.attentionId, attentionId);
        assert.equal(dispatches, 1);
        assert.ok(store.getOperationFacts(op.operationId).every(f => f.status !== 'succeeded' && f.status !== 'failed'));
        assert.equal(store.getSession(op.agentId).continuation, 'awaiting_results');
        assert.equal(store.getModelRequest(op.requestId).status, 'accepted');
        // The real Office Worker has returned its durable business receipt. F has not been called.
        return { ...previous, ...identity, taskOutbox: [...taskOutbox.values()], operationId: op.operationId, modelRequestId: op.requestId,
          toolCallId: op.toolCallId, businessReceipt: officeTaskReceipt(receipt.result.data),
          lostFactId: input.factId, writeDispatches: dispatches };
      });
    },
  } });
}

async function recoverOriginal({ store, office, identity, start, taskOutbox, observeOutbox }, previous) {
  const { tenantId, outbox } = previous;
  const { operationId, modelRequestId, businessReceipt: { taskId, revision } } = previous;
  const original = store.getOperation(operationId);
  assert.equal(original.hostEpoch, previous.hostEpoch);
  assert.equal(original.requestId, modelRequestId);
  assert.equal(original.toolCallId, previous.toolCallId);
  assert.equal(original.status, 'unknown');
  assert.equal(store.getSession(outbox.agentId).continuation, 'recovery_required');
  const exitFact = store.getOperationFacts(operationId).find(f => f.source === 'trusted_parent_exit');
  assert.equal(exitFact?.status, 'unknown');
  assert.ok(store.getOperationFacts(operationId).every(f => f.factId !== previous.lostFactId));
  const [pendingNote] = store.listPendingCrashFacts(outbox.agentId);
  assert.equal(pendingNote?.operationId, operationId);
  assert.equal(pendingNote.factVersion, exitFact.seq);
  assert.equal(pendingNote.grantId, outbox.grantId);
  observeOutbox(await office.listPendingAttentions());
  const assertSingleTask = async () => {
    const page = await office.listTasks(tenantId);
    assert.equal(page.hasMore, false);
    assert.deepEqual(page.items.map(task => task.taskId), [taskId]);
    const { task } = await office.readTask(tenantId, taskId);
    assert.equal(task.title, title);
    assert.equal(task.revision, revision);
    assert.equal(task.status, 'assigned');
    return task;
  };
  await assertSingleTask();
  const finished = Promise.withResolvers(), armed = [];
  const scheduler = await start({ store: { ...store,
    armOperation(input) {
      const op = store.getOperation(input.operationId);
      armed.push({ operationId: input.operationId, name: op.publicToolName });
      return store.armOperation(input);
    },
    recordRunSettlement(input) {
      const saved = store.recordRunSettlement(input);
      if (input.agentId === outbox.agentId && input.kind === 'normal-final' &&
          store.listInteractionHistory(input.agentId).some(row => JSON.stringify(row.messages).includes(finalText))) {
        finished.resolve();
      }
      return saved;
    },
  } });
  await finished.promise;
  await scheduler.close();
  // Acceptance of a Crash Note and reading the App receipt do not resolve the original Host uncertainty.
  assert.deepEqual(store.listPendingCrashFacts(outbox.agentId), []);
  const [unresolved] = store.listRecoveryItems(outbox.agentId);
  assert.equal(unresolved?.operationId, operationId);
  assert.equal(unresolved.status, 'unknown');
  assert.equal(unresolved.factVersion, exitFact.seq);
  const history = store.listInteractionHistory(outbox.agentId);
  const note = history.find(unit => unit.messages.some(m => m.role === 'user' &&
    typeof m.content === 'string' && m.content.includes('Earlier Crash Note') && m.content.includes(operationId)));
  assert.ok(note);
  assert.match(store.getModelRequest(note.requestId).anchor.content, /"status":"unknown"/);
  assert.deepEqual(armed.map(op => op.name), [searchTool]);
  assert.notEqual(armed[0].operationId, operationId);
  assert.equal(store.getOperation(armed[0].operationId).status, 'succeeded');
  const task = await assertSingleTask();
  observeOutbox(await office.listPendingAttentions());
  assert.equal(taskOutbox.size, 1);
  assert.equal([...taskOutbox.values()][0].employeeId, task.assignee.employeeId);
  const { items } = await office.listChiefMessages(tenantId);
  assert.deepEqual(items.map(m => [m.messageId, m.dispatchState]), [[previous.messageId, 'handoff_completed']]);
  await office.close();
  store.close();
  report({ ...identity, taskOutbox: [...taskOutbox.values()], crashNoteRequestId: note.requestId, factVersion: unresolved.factVersion,
    lookupOperationId: armed[0].operationId, successorWriteDispatches: armed.filter(op => op.name === createTool).length });
  process.disconnect();
}

async function explicitlyRetryOfficeKey({ store, office, root, identity, start, taskOutbox, observeOutbox }, previous) {
  const { tenantId, outbox } = previous;
  // A separate, explicit Owner instruction tests Office's write-key contract after automatic recovery finished.
  const priorNote = store.getModelRequest(previous.crashNoteRequestId);
  assert.ok(priorNote.anchor.content.includes(previous.operationId));
  const stillUnresolved = store.listPendingCrashFacts(outbox.agentId).find(row => row.operationId === previous.operationId);
  assert.equal(stillUnresolved?.status, 'unknown');
  assert.equal(stillUnresolved.factVersion, previous.factVersion);
  const { message } = await office.sendChiefMessage(tenantId, { operationKey: 'im07-explicit-retry',
    content: 'For this idempotency check, submit the identical internal task again using ' + businessKey + '.' });
  const [source] = (await office.listPendingAttentions()).filter(row => row.agentId === outbox.agentId);
  assert.notEqual(source.requestId, outbox.requestId);
  const gate = once(process, 'message');
  process.send({ type: 'im07.explicit-request', content: message.content });
  assert.equal((await gate)[0].type, 'im07.authorized-test-response');
  const finished = Promise.withResolvers(), writes = [];
  let retry;
  const scheduler = await start({ store: { ...store,
    armOperation(input) {
      const arm = store.armOperation(input);
      const op = store.getOperation(input.operationId);
      if (op.publicToolName === createTool) writes.push(op.operationId);
      return arm;
    },
    recordOperationFact(input) {
      const stored = store.recordOperationFact(input);
      const op = store.getOperation(input.operationId);
      if (op.publicToolName === createTool && input.runtimeTerminal)
        retry = { op, receipt: input.result?.result };
      return stored;
    },
    recordRunSettlement(input) {
      const saved = store.recordRunSettlement(input);
      if (input.agentId === outbox.agentId && input.kind === 'normal-final' && retry) finished.resolve();
      return saved;
    },
  } });
  await finished.promise;
  await scheduler.close();
  assert.equal(retry.receipt.success, true);
  assert.deepEqual(officeTaskReceipt(retry.receipt.data), previous.businessReceipt);
  assert.deepEqual(writes, [retry.op.operationId]);
  assert.notEqual(retry.op.operationId, previous.operationId);
  assert.notEqual(retry.op.toolCallId, previous.toolCallId);
  assert.notEqual(retry.op.requestId, previous.modelRequestId);
  const durable = new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
  try {
    const covered = durable.prepare('SELECT a.requestId FROM requestMembers m JOIN attention a USING(attentionId) WHERE m.requestId=? AND m.covered=1')
      .all(retry.op.requestId);
    assert.deepEqual(covered.map(row=>row.requestId),[source.requestId]);
  } finally { durable.close(); }
  assert.equal(store.getOperation(previous.operationId).status, 'unknown');
  const tasks = await office.listTasks(tenantId);
  assert.deepEqual(tasks.items.map(task => [task.taskId, task.revision]), [[previous.businessReceipt.taskId, previous.businessReceipt.revision]]);
  assert.deepEqual((await office.listChiefMessages(tenantId)).items.map(m => m.messageId), [previous.messageId, message.messageId]);
  observeOutbox(await office.listPendingAttentions());
  assert.deepEqual([...taskOutbox.values()], previous.taskOutbox);
  await office.close();
  store.close();
  report({ ...identity, explicitAttentionRequestId: source.requestId, explicitOperationId: retry.op.operationId,
    returnedTaskId: retry.receipt.data.taskId });
  process.disconnect();
}

async function stopBeforeFormalDeliveryReceipt(services, endpoint) {
  const { store, office, identity, start } = services;
  const tenantId = await provisionCrashCompany(services, endpoint, 'Formal delivery recovery', true);
  const { message: original } = await office.sendChiefMessage(tenantId, { operationKey: 'b14-owner-goal', content: reviewGoal });
  const attentions = await office.listPendingAttentions();
  const [published, outbox] = [...attentions].sort((a, b) => a.homeProjectionSeq - b.homeProjectionSeq);
  const { employees } = await office.readOrganization(tenantId);
  const roster = Object.fromEntries(['Chief', 'Router', 'Executor'].map(name => {
    const employee = employees.find(row => row.name === name);
    assert.ok(employee, 'Missing employee: ' + name);
    return [name, { agentId: employee.agentId, employeeId: employee.employeeId }];
  }));
  assert.equal(attentions.length, 2);
  assert.equal(published.agentId, roster.Chief.agentId);
  assert.ok(published.homeProjectionSeq < outbox.homeProjectionSeq);
  assert.equal(outbox.agentId, roster.Chief.agentId);
  assert.equal(original.seq, 1);
  await start({ maxConcurrentRuns: 2, store: { ...store,
    recordOperationFact(input) {
      const op = store.getOperation(input.operationId);
      if (op.toolCallId !== deliveryCall || !input.runtimeTerminal) return store.recordOperationFact(input);
      return crashBoundary(() => {
        assert.equal(op.publicToolName, deliveryTool);
        assert.equal(op.agentId, outbox.agentId);
        assert.equal(op.grantId, outbox.grantId);
        assert.equal(op.status, 'armed');
        assert.equal(input.source, 'aotui_runtime');
        assert.equal(input.result.status, 'completed');
        assert.equal(input.result.result.success, true, JSON.stringify(input.result.result.error));
        const { messageId, seq, receiptId } = input.result.result.data;
        assert.equal(seq, original.seq + 1);
        assert.ok(messageId && receiptId);
        const session = store.getSession(op.agentId);
        assert.equal(session.continuation, 'awaiting_results');
        assert.equal(session.sourceRequestId, op.requestId);
        assert.equal(store.getModelRequest(op.requestId).status, 'accepted');
        assert.ok(store.getOperationFacts(op.operationId).every(fact => !['succeeded', 'failed'].includes(fact.status)));
        return { ...identity, tenantId, roster, outbox, originalMessageId: original.messageId, conversationId: original.conversationId,
          sessionId: session.sessionId, operationId: op.operationId, requestId: op.requestId, toolCallId: op.toolCallId,
          runtimeReceipt: { messageId, seq, receiptId }, lostFactId: input.factId };
      });
    },
  } });
}

async function recoverFormalDelivery({ store, office, identity, start }, previous) {
  const { tenantId, outbox, operationId, runtimeReceipt, officeAtBarrier } = previous;
  const { agentId, installationId, incarnationId, grantId } = outbox;
  assert.equal(identity.spaceId, previous.spaceId);
  assert.equal(identity.pairId, previous.pairId);
  assert.equal(identity.hostEpoch, previous.hostEpoch + 1);
  const installation = store.getInstallation(agentId, installationId);
  assert.equal(installation.incarnationId, incarnationId);
  assert.equal(installation.grantId, grantId);
  assert.equal(store.getSession(agentId).sessionId, previous.sessionId);
  assert.equal(store.getSession(agentId).continuation, 'recovery_required');
  assert.equal(store.getOperation(operationId).status, 'unknown');
  const [pending] = store.listPendingCrashFacts(agentId);
  assert.equal(pending?.operationId, operationId);
  assert.equal(pending.grantId, grantId);
  const [expected] = officeAtBarrier.deliveries;
  const reopened = (await office.readTask(tenantId, expected.rootTaskId)).task;
  assert.equal(reopened.revision, expected.terminalRevision);
  assert.equal(reopened.deliveryStage, 'delivered');
  assert.equal(reopened.deliveryReceipt.receiptId, runtimeReceipt.receiptId);
  assert.equal(reopened.deliveryReceipt.deliveryMessageId, runtimeReceipt.messageId);
  assert.deepEqual(reopened.originMessageRef, { conversationId: previous.conversationId, messageId: previous.originalMessageId });
  const { items } = await office.listChiefMessages(tenantId);
  assert.deepEqual(items.map(row => row.messageId), [previous.originalMessageId, runtimeReceipt.messageId]);
  assert.equal(items[1].content, formalMessage);
  assert.equal(items[1].deliveredForRootTaskId, expected.rootTaskId);

  const finished = Promise.withResolvers();
  const scheduler = await start({ maxConcurrentRuns: 2, store: { ...store,
    recordRunSettlement(input) {
      const saved = store.recordRunSettlement(input);
      if (input.agentId === agentId && input.kind === 'normal-final') finished.resolve();
      return saved;
    },
  } });
  await finished.promise;
  await scheduler.close();
  assert.deepEqual(store.listPendingCrashFacts(agentId), []);
  const [stillUnresolved] = store.listRecoveryItems(agentId);
  assert.equal(stillUnresolved?.operationId, operationId);
  assert.equal(stillUnresolved.status, 'unknown');
  assert.equal(stillUnresolved.factVersion, pending.factVersion);
  await office.close();
  store.close();
  report({ ...identity, pendingFactVersion: pending.factVersion, originalOperationStatus: stillUnresolved.status,
    reopenedReceipt: reopened.deliveryReceipt, reopenedMessages: items.map(row => row.messageId) });
  process.disconnect();
}

async function deliverReviewedInvoice({ chief, router, executor }) {
  await chief.demand('Owner');
  await chief.open('Home', 'Owner');
  await chief.step('Home', 'create_task', packet => ({ operation_key: 'b14-root', title: reviewRootTitle, brief: reviewGoal,
    assignee: packet.ref('Home', 'Router'), origin_message: packet.ref('Conversation', 'Owner message 1', 'Owner') }),
  { refs: ['assignee', 'origin_message'] });
  await chief.finish();
  await router.demand(reviewRootTitle);
  await router.open('Home', reviewRootTitle);
  await router.step('Home', 'create_task', packet => ({ operation_key: 'b14-child', title: reviewChildTitle, brief: reviewGoal,
    assignee: packet.ref('Home', 'Executor'), parent_task: packet.ref('Home', reviewRootTitle) }), { refs: ['assignee', 'parent_task'] });
  await router.finish();
  await executor.demand(reviewChildTitle);
  await executor.open('Home', reviewChildTitle);
  await executor.step('TaskDetail', 'submit_work', () => ({ operation_key: 'b14-child-submission', result: employeeDraft }),
    { name: reviewChildTitle });
  await executor.finish();
  await router.demand(reviewChildTitle);
  await router.open('Home', reviewChildTitle);
  await router.step('TaskDetail', 'review_work', () => ({ operation_key: 'b14-child-review', decision: 'accept' }),
    { name: reviewChildTitle });
  await router.open('TaskDetail', 'Parent · ' + reviewRootTitle, reviewChildTitle);
  await router.step('TaskDetail', 'submit_work', () => ({ operation_key: 'b14-root-submission', result: departmentDraft }),
    { name: reviewRootTitle });
  await router.finish();
  await chief.demand(reviewRootTitle);
  await chief.open('Home', reviewRootTitle);
  await chief.step('TaskDetail', 'review_work', () => ({ operation_key: 'b14-root-review', decision: 'accept' }),
    { name: reviewRootTitle });
  await chief.open('TaskDetail', 'Original Owner message', reviewRootTitle);
  const packet = await chief.take();
  const root = packet.view('TaskDetail', reviewRootTitle);
  assert.ok(root.body.includes('accepted awaiting chief delivery'));
  assert.ok(root.body.includes(departmentDraft));
  assert.ok(packet.wire.tools.some(tool => tool.function.name === deliveryTool));
  chief.release(packet, [{ id: deliveryCall, name: deliveryTool, args: {
    view_id: packet.view('Conversation', 'Owner').view_id,
    args: { operation_key: deliveryKey, content: formalMessage, request_attention: false,
      delivery_for: packet.ref('TaskDetail', 'this root task', reviewRootTitle) },
    refSlots: ['delivery_for'],
  } }]);
}

async function reconcileOriginalDelivery(chief, original) {
  const packet = await chief.take();
  const note = packet.wire.messages.find(row => row.role === 'user' &&
    typeof row.content === 'string' && row.content.includes('Crash Note.') && row.content.includes(original.operationId));
  assert.ok(note, 'The first recovery request must show the original unresolved operation');
  assert.ok(note.content.includes('"status":"unknown"') && note.content.includes(deliveryTool));
  const operationKeyVisible = packet.wire.messages.some(row => JSON.stringify(row).includes(deliveryKey));
  // Resolve via the current authorized conversation even if the interrupted request omitted the old call arguments.
  await chief.step('Home', 'search', () => ({ entity_types: ['dm'], scope: 'all' }));
  await chief.open('SearchResults', 'Owner');
  const conversation = (await chief.take()).view('Conversation', 'Owner').body;
  assert.ok(conversation.includes(reviewGoal) && conversation.includes(formalMessage));
  assert.ok(conversation.includes('Formal delivery ·') && conversation.includes(original.runtimeReceipt.receiptId));
  await chief.open('Conversation', reviewRootTitle, 'Owner');
  const root = (await chief.take()).view('TaskDetail', reviewRootTitle).body;
  assert.ok(root.includes('**Task revision:** 3') && root.includes('**Formal delivery:** delivered'));
  await chief.finish();
  return { note: note.content, operationKeyVisible, inputDigest: packet.inputDigest, inputBytes: packet.inputBytes,
    conversation, root };
}

function readFormalOfficeFacts(root, { tenantId, conversationId }) {
  const db = new DatabaseSync(join(root, 'office.sqlite'), { readOnly: true });
  try {
    return {
      messages: db.prepare(`SELECT message_id messageId,seq,content FROM messages
        WHERE tenant_id=? AND conversation_id=? ORDER BY seq`).all(tenantId, conversationId),
      tasks: db.prepare(`SELECT task_id taskId,parent_id parentId,origin_message_id originMessageId,status,revision,
        req_version reqVersion,latest_submission_id submissionId,assignee_id assigneeId,reviewer_id reviewerId
        FROM tasks WHERE tenant_id=? ORDER BY parent_id,task_id`).all(tenantId),
      submissions: db.prepare(`SELECT task_id taskId,submission_id submissionId,sub_version subVersion,
        submitter_id submitterId,result FROM submissions WHERE tenant_id=? ORDER BY task_id,sub_version`).all(tenantId),
      reviews: db.prepare(`SELECT task_id taskId,revision,kind,sub_version subVersion,actor_id actorId FROM task_changes
        WHERE tenant_id=? ORDER BY task_id,revision`).all(tenantId),
      deliveries: db.prepare(`SELECT root_task_id rootTaskId,terminal_revision terminalRevision,receipt_id receiptId,
        delivered_message_id messageId,status FROM human_deliveries WHERE tenant_id=?`).all(tenantId),
      receipts: db.prepare('SELECT result FROM operation_receipts WHERE tenant_id=? AND operation_key=?')
        .all(tenantId, deliveryKey).map(row => JSON.parse(row.result)),
    };
  } finally { db.close(); }
}

function readFormalHostFacts(root, original) {
  const db = new DatabaseSync(join(root, 'host.sqlite'), { readOnly: true });
  try {
    const dispatches = db.prepare(`SELECT o.operationId,o.requestId,o.toolCallId,o.publicToolName,o.hostEpoch,o.status,
      w.resourceRunId,w.backendRequestId,w.invocationId,w.firstTerminalSeq FROM operations o JOIN workerDispatches w USING(operationId)
      WHERE o.publicToolName=? OR (o.agentId=? AND o.hostEpoch>?) ORDER BY o.hostEpoch,o.armedAtMs,o.ordinal`)
      .all(deliveryTool, original.outbox.agentId, original.hostEpoch);
    return {
      formalDispatches: dispatches.filter(row => row.publicToolName === deliveryTool),
      successorDispatches: dispatches.filter(row => row.hostEpoch > original.hostEpoch),
      facts: db.prepare('SELECT seq,factId,status,source FROM operationFacts WHERE operationId=? ORDER BY seq').all(original.operationId),
      modelDeliveries: db.prepare('SELECT count(*) n FROM toolDeliveries WHERE operationId=?').get(original.operationId).n,
      crashHandoffs: db.prepare(`SELECT h.hostEpoch,h.requestId,h.factVersion,q.status,a.inputDigest,a.inputBytes
        FROM crashHandoffs h JOIN modelRequests q USING(requestId)
        JOIN modelAttempts a ON a.requestId=q.requestId AND a.attemptOrdinal=q.acceptedAttempt
        WHERE h.operationId=?`).all(original.operationId),
    };
  } finally { db.close(); }
}

function controlledProvider() {
  const script = { phase: 'setup', calls: [], receiptSeen: false };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const wire = JSON.parse(Buffer.concat(chunks));
    const view = wire.messages.map(m => typeof m.content === 'string' ? m.content : '').join('\n');
    const offered = wire.tools?.map(t => t.function.name) ?? [];
    let call;
    let content = 'Reviewed the current Office view.';
    if (script.phase === 'write' && !script.calls.length && view.includes('<attention_events>') &&
        view.includes('people[0]:EntityRef') && offered.includes(createTool)) {
      call = { name: createTool, id: 'im07-create-task', args: writeArgs };
    } else if (script.phase === 'explicit' && script.explicitContent && view.includes(script.explicitContent) && view.includes('<attention_events>') &&
        offered.includes(createTool) && !script.explicitDispatched) {
      script.explicitDispatched = true;
      call = { name: createTool, id: 'im07-explicit-key-retry', args: writeArgs };
    } else if (script.phase === 'recover') {
      const note = view.includes('Crash Note.') && view.includes(script.operationId) &&
        view.includes('"status":"unknown"') && view.includes(createTool);
      if (note && !script.calls.includes(searchTool) && offered.includes(searchTool)) {
        call = { name: searchTool, id: 'im07-receipt-lookup', args: { args: { operation_key: businessKey }, refSlots: [] } };
      } else if (view.includes('# Operation receipt\ncommitted') && view.includes('Open verified target')) {
        script.receiptSeen = true;
        content = finalText;
      }
    }
    const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: call.id, type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { role: 'assistant', content };
    if (call) script.calls.push(call.name);
    const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({ id: call?.id ?? 'local-final',
      model: 'fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame(delta, null) + frame({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  return { server, script };
}

function launch(root, endpoint, phase, previous) {
  const owner = startHostProcess({ root, entry: fileURLToPath(import.meta.url),
    args: ['--crash-host', phase, root, endpoint, JSON.stringify(previous ?? null)],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc', 'pipe'] });
  let diagnostic = '';
  owner.child.stderr.setEncoding('utf8').on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-3000); });
  const lines = createInterface({ input: owner.child.stdio[4] });
  const evidence = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(phase + ' did not reach its barrier. ' + diagnostic)), 30000);
    lines.once('line', line => {
      clearTimeout(timer);
      try {
        const value = JSON.parse(line);
        if (value.failure) reject(Error(value.failure));
        else resolve(value);
      } catch (error) { reject(error); }
    });
    lines.once('close', () => { clearTimeout(timer); reject(Error(phase + ' closed before its barrier. ' + diagnostic)); });
  });
  return { ...owner, evidence };
}

async function kill(owner) {
  if (owner.child.exitCode === null && owner.child.signalCode === null) owner.child.kill('SIGKILL');
  return owner.exited;
}

if (process.argv[2] === '--crash-host') {
  await runHost(...process.argv.slice(3, 6), JSON.parse(process.argv[6]));
} else {
  test('Office commit survives lost Outbox and execution acknowledgements; recovery reads the original receipt without replay',
    { timeout: 100000 }, async t => {
      const { server, script } = controlledProvider();
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
      const dir = await realpath(await mkdtemp(join(tmpdir(), 'im07-crash-'))), root = join(dir, 'space');
      const owners = [];
      try {
        const pair = provisionHostSpace(root);
        const start = (phase, prior) => {
          const owner = launch(root, endpoint, phase, prior);
          owners.push(owner);
          return owner;
        };
        const first = start('before-outbox-ack');
        const attention = await first.evidence;
        assert.equal(attention.pairId, pair.pairId);
        assert.equal((await kill(first)).signal, 'SIGKILL');
        script.phase = 'write';
        const second = start('before-execution-receipt', attention);
        const original = await second.evidence;
        assert.equal(original.hostEpoch, attention.hostEpoch + 1);
        assert.equal((await kill(second)).signal, 'SIGKILL');
        script.phase = 'recover';
        script.operationId = original.operationId;
        const third = start('recover', original);
        const recovery = await third.evidence;
        assert.equal((await third.exited).code, 0);
        assert.equal(recovery.hostEpoch, original.hostEpoch + 1);
        assert.deepEqual(script.calls, [createTool, searchTool]);
        assert.equal(script.receiptSeen, true);
        script.phase = 'explicit';
        const fourth = start('explicit-key-retry', { ...original, ...recovery });
        fourth.child.on('message', m => {
          if (m?.type !== 'im07.explicit-request') return;
          script.explicitContent = m.content;
          fourth.child.send({ type: 'im07.authorized-test-response' });
        });
        const explicit = await fourth.evidence;
        assert.equal((await fourth.exited).code, 0);
        assert.equal(explicit.hostEpoch, recovery.hostEpoch + 1);
        assert.deepEqual(script.calls, [createTool, searchTool, createTool]);
        assert.equal(explicit.returnedTaskId, original.businessReceipt.taskId);
        t.diagnostic(JSON.stringify({ epochs: [attention.hostEpoch, original.hostEpoch, recovery.hostEpoch, explicit.hostEpoch],
          humanKey, messageId: attention.messageId, outboxRequestId: attention.outbox.requestId, attentionId: attention.attentionId,
          businessKey, taskId: original.businessReceipt.taskId, modelRequestId: original.modelRequestId, toolCallId: original.toolCallId,
          operationId: original.operationId, lostRuntimeFactId: original.lostFactId, writeDispatches: original.writeDispatches,
          crashNoteRequestId: recovery.crashNoteRequestId, factVersion: recovery.factVersion,
          lookupOperationId: recovery.lookupOperationId, automaticRecoveryWrites: recovery.successorWriteDispatches,
          taskOutboxRequestId: recovery.taskOutbox[0].requestId, explicitRetryOperationId: explicit.explicitOperationId, idempotentTaskId: explicit.returnedTaskId }));
      } finally {
        await Promise.all(owners.map(kill));
        await new Promise(resolve => server.close(resolve));
        await rm(dir, { recursive: true, force: true });
      }
    });

  test('formal Office delivery survives a lost tool receipt and is reconciled from the original Owner DM',
    { timeout: 90000 }, async t => {
      const model = scriptedActors();
      model.server.listen(0, '127.0.0.1');
      await once(model.server, 'listening');
      const endpoint = 'http://127.0.0.1:' + model.server.address().port + '/v1';
      const dir = await realpath(await mkdtemp(join(tmpdir(), 'b14-delivery-crash-'))), root = join(dir, 'space');
      const owners = [];
      let evidence, phase = 'original delivery';
      try {
        provisionHostSpace(root);
        const first = launch(root, endpoint, 'before-formal-delivery-receipt');
        owners.push(first);
        const [original] = await Promise.all([first.evidence, deliverReviewedInvoice(model)]);
        const officeAtBarrier = readFormalOfficeFacts(root, original);
        const [rootTask, child] = officeAtBarrier.tasks;
        assert.equal(officeAtBarrier.tasks.length, 2);
        assert.equal(rootTask.originMessageId, original.originalMessageId);
        assert.equal(rootTask.parentId, null);
        assert.equal(child.parentId, rootTask.taskId);
        assert.equal(rootTask.reviewerId, original.roster.Chief.employeeId);
        assert.equal(rootTask.assigneeId, original.roster.Router.employeeId);
        assert.equal(child.reviewerId, rootTask.assigneeId);
        assert.equal(child.assigneeId, original.roster.Executor.employeeId);
        assert.ok([rootTask, child].every(task => task.status === 'accepted' && task.revision === 3 && task.reqVersion === 1));
        assert.equal(officeAtBarrier.submissions.length, 2);
        assert.equal(officeAtBarrier.reviews.length, 2);
        for (const [task, draft] of [[rootTask, departmentDraft], [child, employeeDraft]]) {
          const submission = officeAtBarrier.submissions.find(row => row.taskId === task.taskId);
          assert.deepEqual([submission.submissionId, submission.subVersion, submission.submitterId, submission.result],
            [task.submissionId, 1, task.assigneeId, draft]);
          const review = officeAtBarrier.reviews.find(row => row.taskId === task.taskId);
          assert.deepEqual([review.actorId, review.kind, review.subVersion, review.revision], [task.reviewerId, 'accept', 1, 3]);
        }
        assert.deepEqual(officeAtBarrier.messages.map(row => [row.messageId, row.seq, row.content]), [
          [original.originalMessageId, 1, reviewGoal], [original.runtimeReceipt.messageId, 2, formalMessage],
        ]);
        assert.equal(officeAtBarrier.deliveries.length, 1);
        assert.deepEqual({ ...officeAtBarrier.deliveries[0] }, {
          rootTaskId: rootTask.taskId, terminalRevision: rootTask.revision, receiptId: original.runtimeReceipt.receiptId,
          messageId: original.runtimeReceipt.messageId, status: 'delivered',
        });
        assert.deepEqual(officeAtBarrier.receipts, [original.runtimeReceipt]);

        const firstExit = await kill(first);
        assert.equal(firstExit.signal, 'SIGKILL');
        const hostBeforeRecovery = readFormalHostFacts(root, original);
        assert.equal(hostBeforeRecovery.formalDispatches.length, 1);
        const [dispatch] = hostBeforeRecovery.formalDispatches;
        assert.equal(dispatch.operationId, original.operationId);
        assert.equal(dispatch.requestId, original.requestId);
        assert.equal(dispatch.toolCallId, deliveryCall);
        assert.equal(dispatch.status, 'armed');
        assert.ok(dispatch.backendRequestId && dispatch.resourceRunId && dispatch.invocationId);
        assert.equal(dispatch.firstTerminalSeq, null);
        assert.ok(hostBeforeRecovery.facts.every(fact => fact.factId !== original.lostFactId));
        assert.equal(hostBeforeRecovery.modelDeliveries, 0);

        phase = 'recovery of the original delivery';
        const second = launch(root, endpoint, 'recover-formal-delivery', { ...original, officeAtBarrier });
        owners.push(second);
        const [recovered, wire] = await Promise.all([second.evidence, reconcileOriginalDelivery(model.chief, original)]);
        const recoveryExit = await second.exited;
        assert.equal(recoveryExit.code, 0);
        const hostAfterRecovery = readFormalHostFacts(root, original);
        const officeAfterRecovery = readFormalOfficeFacts(root, original);
        assert.deepEqual(officeAfterRecovery, officeAtBarrier);
        assert.deepEqual(hostAfterRecovery.formalDispatches.map(row => ({ ...row })), [{ ...dispatch, status: 'unknown' }]);
        assert.deepEqual(hostAfterRecovery.successorDispatches.map(row => [row.publicToolName, row.status]), [
          [searchTool, 'succeeded'], ['office-Home-open_detail', 'succeeded'], ['office-Home-open_detail', 'succeeded'],
        ]);
        const exitFact = hostAfterRecovery.facts.find(fact => fact.source === 'trusted_parent_exit');
        assert.equal(exitFact?.status, 'unknown');
        assert.equal(exitFact.seq, recovered.pendingFactVersion);
        assert.ok(hostAfterRecovery.facts.every(fact => fact.factId !== original.lostFactId));
        assert.equal(hostAfterRecovery.modelDeliveries, 0);
        assert.equal(hostAfterRecovery.crashHandoffs.length, 1);
        const [handoff] = hostAfterRecovery.crashHandoffs;
        assert.equal(handoff.hostEpoch, recovered.hostEpoch);
        assert.equal(handoff.factVersion, exitFact.seq);
        assert.equal(handoff.status, 'accepted');
        assert.equal(handoff.inputDigest, wire.inputDigest);
        assert.equal(handoff.inputBytes, wire.inputBytes);
        evidence = { original, officeAtBarrier, firstExit, hostBeforeRecovery, recovered, wire, hostAfterRecovery, officeAfterRecovery, recoveryExit };
      } catch (error) {
        throw Error(phase + ': ' + error.message + '\nRecent fixture actions: ' + model.trace.slice(-18).join(', '), { cause: error });
      } finally {
        model.stop();
        await Promise.all(owners.map(kill));
        await new Promise(resolve => model.server.close(resolve));
        await rm(dir, { recursive: true, force: true });
      }
      t.diagnostic(JSON.stringify({ ...evidence, privateCompanyRemoved: true }));
    });
}
