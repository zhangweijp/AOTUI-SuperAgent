import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openHostFromParent, provisionHostSpace } from '../src/storage/index.mjs';
import { startHostProcess } from '../src/launcher/index.mjs';
import { acceptedNotices, bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { addReviewer, createReviewDepartment } from './fixtures/office-company.mjs';

const rootTitle = 'Withdraw the supplier review';
const childTitle = 'Inspect the supplier register';
const modulePath = fileURLToPath(new URL('../src/daemon.mjs', import.meta.url));

async function sourceReceipt(dir, file, contents) {
  const path = join(dir, file);
  await writeFile(path, contents, {flag:'wx'});
  const actual = await readFile(path);
  assert.equal(actual.toString(), contents);
  return 'fixture-receipt:sha256:' + createHash('sha256').update(actual).digest('hex');
}

async function persistedDemands(root, subjects) {
  const store = await openHostFromParent(root);
  const db = new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
  try {
    const result = [];
    for (const subject of subjects) {
      const {agentId} = subject;
      const [notice,...extra] = acceptedNotices(db,subject).filter(item=>item.agentId===agentId);
      assert.ok(notice);
      assert.deepEqual(extra,[]);
      const {requestId,modelRequestId} = notice;
      const unit = store.listInteractionHistory(agentId).find(row => row.requestId === modelRequestId);
      assert.ok(unit, 'Missing accepted durable Host Attention in the reopened journal');
      const accepted = store.getModelRequest(unit.requestId);
      assert.ok(accepted.anchor.content.includes('authorized application attention'));
      assert.ok(!accepted.anchor.content.includes(requestId));
      assert.equal(accepted.status, 'accepted');
      const settled = store.getRunSettlement(agentId, accepted.runId, accepted.hostEpoch);
      assert.ok(['tool-round','normal-final'].includes(settled.kind));
      result.push({agentId, requestId, acceptedModelRequestId: accepted.requestId, hostEpoch: accepted.hostEpoch});
    }
    process.send({type:'im07.durable-demands', result});
  } finally { db.close(); store.close(); process.disconnect(); }
}

async function inspectDemands(root, subjects) {
  const reader = startHostProcess({ root, entry:fileURLToPath(import.meta.url),
    args:['--inspect-cancellation', root, JSON.stringify(subjects)], stdio:['ignore','ignore','inherit','ipc'] });
  try {
    const proof = await bounded(new Promise((resolve,reject) => {
      reader.child.on('message', m => { if (m.type === 'im07.durable-demands') resolve(m.result); });
      reader.child.once('exit', () => reject(Error('Journal reader exited before its evidence')));
    }), 'reopened Host demand evidence');
    assert.equal((await reader.exited).code, 0);
    return proof;
  } finally {
    if (reader.child.exitCode === null && reader.child.signalCode === null) reader.child.kill('SIGKILL');
    await reader.exited;
  }
}

if (process.argv[2] === '--inspect-cancellation') {
  await persistedDemands(process.argv[3], JSON.parse(process.argv[4]));
} else {
  test('cancelled root retains child cleanup, independent verification and a single original-DM delivery',
    { timeout:110000 }, cancellationJourney);
}

// Local programmed SSE selects Native tools from the live product's model requests. All Employee mutations
// go through the real managed Driver, Runtime and Office Workers. Management and verification use trusted HTTP.
async function cancellationJourney(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'im07-cancel-')));
  const root = join(dir, 'space'), descriptor = join(dir, 'endpoint.json');
  const model = scriptedActors(), { chief, router, executor } = model;
  await new Promise(resolve => model.server.listen(0, '127.0.0.1', resolve));
  provisionHostSpace(root);
  const owner = startHostProcess({ root, entry:modulePath, args:['--data-dir', root, '--descriptor', descriptor],
    stdio:['ignore', 'ignore', 'ignore', 'ipc'] });
  let stage = 'startup', governance;
  try {
    await bounded(new Promise(resolve => owner.child.on('message', m => { if (m.type === 'aotui.ready') resolve(); })), 'Host ready');
    const connection = JSON.parse(await readFile(descriptor));
    const api = async (path, body, expected) => {
      const reply = await fetch(connection.apiUrl + '/' + path, { method:body ? 'POST' : 'GET',
        headers:{'x-aotui-local-token':connection.token, 'content-type':'application/json'}, ...(body && {body:JSON.stringify(body)}) });
      const data = await reply.json();
      if (expected) { assert.equal(data.error?.code, expected, JSON.stringify(data)); assert.equal(reply.ok, false); }
      else assert.equal(reply.ok, true, path + ' ' + JSON.stringify(data));
      return data;
    };
    const {profile} = await api('system/model-profiles', {operationKey:'profile',providerId:'compatible',modelId:'fixture',
      apiKey:'local-loopback-test',baseURL:'http://127.0.0.1:' + model.server.address().port + '/v1'});
    const company = await api('companies', {operationKey:'c',name:'Withdrawal fixture',overview:'Internal checks',
      employeeNames:{companyHead:'Chief'},modelProfileId:profile.profileId});
    assert.equal(company.status, 'ready');
    const request = (path, body, code) => api('tenants/' + company.tenantId + '/' + path, body, code);
    const operations=await createReviewDepartment(request, { operationKey:'operations', name:'Operations',
      headName:'Router', modelProfileId:profile.profileId });
    const reviewer=await addReviewer(request, { operationKey:'operations-reviewer', unitId:operations.unitId,
      name:'Executor',modelProfileId:profile.profileId });
    const chiefEmployee=(await request('organization')).employees.find(employee=>employee.isCompanyHead);
    governance = async () => (await request('governance/host')).agents.map(a=>[a.role,a.activity.hostStatus,a.activity.blockingReason,a.activity.blockingDetail,a.pendingAttentionCount]);
    const detail = id => request('tasks/' + id);
    const upcoming = async () => {
      const section = (await request('overview')).sections.upcoming;
      assert.equal(section.availability, 'ok');
      return section.data;
    };
    const action = async (id, route, data, code) => request('tasks/' + id + '/' + route, {
      expectedTaskRevision:(await detail(id)).task.revision, ...data }, code);
    const {message:goal} = await request('chief/messages', {operationKey:'goal',content:'Review the supplier register.'});

    stage = 'create linked root and child through two Native Workers';
    await chief.demand('Owner');
    await chief.open('Home', 'Owner');
    await chief.step('Home', 'create_task', p => ({operation_key:'root', title:rootTitle, brief:'Review this supplier register.',
      assignee:p.ref('Home','Router'), origin_message:p.ref('Conversation','Owner message ' + goal.seq,'Owner')}), {refs:['assignee','origin_message']});
    await chief.finish();
    await router.demand(rootTitle);
    const childDueAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await router.step('Home', 'create_task', p => ({operation_key:'child',title:childTitle,brief:'Inspect the register and retain source evidence.',
      assignee:p.ref('Home','Executor'),parent_task:p.ref('Home',rootTitle),due_at:childDueAt}), {refs:['assignee','parent_task']});
    await router.finish();
    const tasks = (await request('tasks')).items;
    const rootId = tasks.find(x => x.title === rootTitle).taskId, childId = tasks.find(x => x.title === childTitle).taskId;
    const beforeRoot = await detail(rootId), beforeChild = await detail(childId);
    assert.equal(beforeRoot.task.originMessageRef.messageId, goal.messageId);
    assert.equal(beforeRoot.task.originMessageRef.conversationId, goal.conversationId);
    assert.equal(beforeChild.task.parentId, rootId);
    assert.equal((await upcoming()).find(item => item.taskId === childId)?.dueAt, childDueAt);
    await executor.demand(childTitle);
    await executor.open('Home', childTitle);
    const oldTurn = await executor.take();
    assert.ok(oldTurn.wire.tools.some(t => t.function.name === 'office-TaskDetail-submit_work'));
    const known = await sourceReceipt(dir, 'accepted-receipt', 'The controlled source accepted the supplier review.\n');

    const inFlightSource = await sourceReceipt(dir, 'source-request', 'Dispatched the independent supplier lookup; its terminal receipt is outstanding.\n');

    stage = 'withdraw root while child and original Executor request exist';
    const {message:withdrawal} = await request('chief/messages', {operationKey:'withdraw',content:'Withdraw the supplier review and record unresolved effects.'});
    await chief.demand('Owner');
    await chief.open('Home', rootTitle);
    const cancelling = chief.cancel(rootTitle, 'cancel-root', 'unknown', 'Owner withdrew. A follow-up at the controlled source is unverified.');
    cancelling.catch(() => {});
    // The two permits may both be occupied by the Router's real stop demand and the held Executor request.
    // Revoke only after the committed root cancellation is visible, before waiting for the Chief's follow-up permit.
    await bounded((async () => {
      while ((await detail(rootId)).task.status !== 'cancelled') await delay(25);
    })(), 'authoritative root cancellation');
    assert.ok(!(await upcoming()).some(item => item.taskId === childId), 'A cleanup-only child is not a normal deadline.');
    const waitingChild = await detail(childId);
    assert.deepEqual([waitingChild.task.status, waitingChild.task.dueAt], [beforeChild.task.status, childDueAt]);
    assert.deepEqual(waitingChild.cancellationRecord.effectiveReportActor,
      {kind:'agent',employeeId:beforeChild.task.assignee.employeeId});
    assert.deepEqual(waitingChild.cancellationRecord.effectiveConfirmActor,
      {kind:'agent',employeeId:beforeChild.task.reviewer.employeeId});
    const pulse = (await request('overview')).sections.activePulse;
    assert.equal(pulse.availability, 'ok');
    for (const employeeId of [beforeChild.task.assignee.employeeId, beforeChild.task.reviewer.employeeId]) {
      const { associatedTasks } = pulse.data.find(employee => employee.employeeId === employeeId);
      assert.deepEqual(associatedTasks.filter(item => item.taskId === childId).map(item => item.relation),
        ['cleanup_actor'], 'The original execution or review is not an extra open task.');
    }
    stage = 'revoke the active Executor grant and discard its previously captured write';
    const original = (await request('governance/host')).agents.find(a => a.agentId === reviewer.agentId);
    const oldGrant = original.appGrants.find(g => g.installationId === 'office');
    const {agent:revoked} = await request('governance/host/actions', {operationKey:'executor-left',action:'revoke_app_grant',
      agentId:original.agentId,installationId:'office',grantId:oldGrant.grantId,
      expectedControlRevision:original.operationalControl.controlRevision,reason:'The assigned Executor left the review.'});
    assert.equal(revoked.appGrants.find(g=>g.installationId==='office').status,'revoked');
    await bounded(oldTurn.closed, 'actual closure of the prior Executor model request');
    assert.equal(oldTurn.res.destroyed,true);
    const oldAttempt = {id:'stale-executor-write',type:'function',function:{name:'office-TaskDetail-submit_work',
      arguments:JSON.stringify({view_id:oldTurn.view('TaskDetail',childTitle).view_id,refSlots:[],
        args:{operation_key:'former-executor',result:'An obsolete submission.'}})}};
    const staleWrite = await bounded(new Promise(resolve => oldTurn.res.write(
      'data: ' + JSON.stringify({choices:[{index:0,delta:{tool_calls:[{index:0,...oldAttempt}]}}]}) + '\n\n',
      error => resolve(error?.code))), 'original revoked transport rejecting late tool bytes');
    assert.equal(staleWrite,'ERR_STREAM_DESTROYED');
    assert.equal(revoked.lastCloseReport.resourcesReleased,true);
    assert.equal((await detail(childId)).submissions.length,0);

    await cancelling;
    stage = 'reject early delivery while both cleanup responsibilities remain open';
    const cancelled = await detail(rootId);
    assert.equal(cancelled.task.status, 'cancelled');
    assert.equal(cancelled.task.cancellationCleanupStatus, 'cleanup_pending');
    assert.equal((await detail(childId)).task.status, beforeChild.task.status);
    assert.deepEqual((await detail(childId)).requirements, beforeChild.requirements);
    await chief.step('Home','search',() => ({operation_key:'root'}));
    const formal = (p, key) => ({operation_key:key, content:'The withdrawn review has completed verified cleanup.',request_attention:false,
      delivery_for:p.ref('SearchResults','Open verified target')});
    await chief.step('Conversation','send_message',p => formal(p,'before-cleanup'), {refs:['delivery_for'],error:'NOT_DELIVERABLE'});
    await chief.finish();
    const beforeDelivery = async () => {
      assert.deepEqual((await request('chief/messages')).items.map(m=>m.messageId), [goal.messageId,withdrawal.messageId]);
      assert.equal((await detail(rootId)).task.deliveryReceipt, null);
    };
    await beforeDelivery();

    stage = 'root reporter and independent Chief verification while child remains open';
    await router.demand(rootTitle);
    await router.open('Home',rootTitle);
    const beforeRootReport = chief.seenNotes();
    await router.cancel(rootTitle,'root-report','settled','The accepted source action was retained: ' + known);
    await router.finish();
    await chief.demand(rootTitle, beforeRootReport);
    const chiefDemand = await chief.take();
    await chief.open('Home',rootTitle);
    await chief.cancel(rootTitle,'premature-root-confirm','settled','Check the proposed settlement.', 'CLEANUP_EVIDENCE_REQUIRED');
    const rootChecked = await action(rootId,'human-verifications',{operationKey:'verify-root',externalEffects:'settled',
      conclusion:'Checked the accepted source record.',evidenceRefs:[known]});
    await chief.open('Home',rootTitle);
    await chief.cancel(rootTitle,'root-confirm','settled','Confirmed against the recorded source evidence.');
    await chief.finish();
    const rootPending = await detail(rootId);
    assert.equal(rootPending.cancellationRecord.ownCleanupConfirmed,true);
    assert.equal(rootPending.cancellationRecord.waitingOnChildren,true);
    await beforeDelivery();

    stage = 'single-task substitute reports unknown through the trusted Human API';
    const grant = await action(childId,'cleanup-grants',{operationKey:'substitute',role:'report',substituteActor:{kind:'human_owner'},
      reason:'Retain the original child while a substitute reports cleanup.',incapacityEvidence:'Original Office grant ' + oldGrant.grantId + ' was revoked.'});
    const granted = grant.cancellationRecord.activeGrants[0];
    assert.equal(granted.taskId,childId);
    assert.equal(granted.originalActor.employeeId,original.employeeId);
    await action(childId,'cleanup-grants',{operationKey:'dual-duty',role:'confirm',substituteActor:{kind:'human_owner'},
      reason:'Test separation.',incapacityEvidence:'Test instruction.'},'CLEANUP_SEPARATION_VIOLATION');
    await action(rootId,'cleanup-actions',{operationKey:'wrong-task',action:'assignee_report',reason:'Test scope.',externalEffects:'none'},'CONFLICT');
    const beforeChildReport = router.seenNotes();
    const reported = await action(childId,'cleanup-actions',{operationKey:'human-report',action:'cancel_child_cleanup',externalEffects:'unknown',
      reason:'The controlled source has not supplied a final receipt for ' + inFlightSource,partialResult:'The original accepted supplier review is preserved.'});
    const report = reported.cancellationRecord.entries.find(e=>e.phase==='assignee_report');
    assert.equal(report.actor.kind,'human_owner');
    assert.equal(report.grantId,granted.grantId);
    assert.equal(report.externalEffects,'unknown');
    assert.equal(reported.cancellationRecord.ownCleanupConfirmed,false);
    assert.deepEqual(reported.cancellationRecord.effectiveConfirmActor,{kind:'agent',employeeId:beforeChild.task.reviewer.employeeId});
    assert.ok((await request('overview')).sections.needsYou.data.some(i=>i.kind==='cleanup_verification_unknown' && i.relatedTaskId===childId));
    await beforeDelivery();

    stage = 'Router receives new reliable child-confirmation demand and awaits independent evidence';
    await router.demand(childTitle, beforeChildReport);
    const routerDemand = await router.take();
    await router.open('Home',childTitle);
    await router.cancel(childTitle,'premature-child-confirm','settled','Check the unverified report.', 'CLEANUP_EVIDENCE_REQUIRED');
    assert.equal((await detail(childId)).task.cancellationCleanupStatus,'cleanup_pending');
    const late = await sourceReceipt(dir,'settled-receipt','Terminal receipt for ' + inFlightSource + ': supplier check completed once.\n');
    const checked = await action(childId,'human-verifications',{operationKey:'verify-child',externalEffects:'settled',
      conclusion:'Checked the independent final source receipt and retained the earlier accepted action.',evidenceRefs:[known,late]});
    await router.open('Home',childTitle);
    await router.cancel(childTitle,'child-confirm','settled','Verified the source receipt against the substitute report.');
    await router.finish();
    const child = await detail(childId), settled = await detail(rootId);
    assert.equal(child.submissions.length,0);
    assert.ok(child.cancellationRecord.entries.every(e=>e.actor.employeeId!==original.employeeId));
    assert.deepEqual(checked.cancellationRecord.humanVerifications[0].evidenceRefs,[known,late]);
    const confirmation = child.cancellationRecord.entries.find(e=>e.phase==='reviewer_confirmation');
    assert.equal(confirmation.actor.employeeId,beforeChild.task.reviewer.employeeId);
    assert.equal(confirmation.boundReportEntryId,report.entryId);
    assert.equal(confirmation.verificationRecordId,checked.cancellationRecord.humanVerifications[0].verificationRecordId);
    assert.equal(child.cancellationRecord.entries.find(e=>e.entryId===report.entryId).partialResult,report.partialResult);
    assert.deepEqual(child.task.assignee,beforeChild.task.assignee);
    assert.deepEqual(child.requirements,beforeChild.requirements);
    assert.equal(settled.task.cancellationCleanupStatus,'settled');
    assert.equal(settled.cancellationRecord.waitingOnChildren,false);
    assert.equal(settled.cancellationRecord.entries.find(e=>e.phase==='reviewer_confirmation').verificationRecordId,
      rootChecked.cancellationRecord.humanVerifications[0].verificationRecordId);

    stage = 'deliver the terminal cancellation once in the original Owner conversation';
    await chief.demand(rootTitle);
    await chief.open('Home',rootTitle);
    await chief.open('TaskDetail','Original Owner message',rootTitle);
    await chief.step('Home','search',() => ({operation_key:'root'}));
    const deliveries = await chief.deliverAndReplay(rootTitle,p=>formal(p,'final-cancellation'));
    await chief.finish();
    const receipt = (await detail(rootId)).task.deliveryReceipt;
    const delivered = (await request('chief/messages')).items;
    assert.deepEqual(delivered.map(x=>x.messageId),[goal.messageId,withdrawal.messageId,receipt.deliveryMessageId]);
    assert.equal(delivered[2].conversationId,goal.conversationId);
    assert.equal(delivered[2].deliveredForRootTaskId,rootId);
    assert.equal(receipt.status,'delivered');
    assert.equal(receipt.terminalRevision,settled.task.revision);
    for (const result of deliveries) {
      assert.ok(result.content.includes(receipt.receiptId));
      assert.ok(result.content.includes(receipt.deliveryMessageId));
    }
    const recent=(await request('overview')).sections.recentDeliveries.data;
    assert.deepEqual(recent.map(row=>row.deliveryReceipt.receiptId),[receipt.receiptId]);
    assert.equal(await readFile(join(dir,'accepted-receipt'),'utf8'),'The controlled source accepted the supplier review.\n');
    stage = 'verify original accepted reviewer Notes on a separate Host launch';
    owner.child.send({type:'aotui.shutdown'});
    assert.equal((await bounded(owner.exited, 'product shutdown')).code, 0);
    const journal = await inspectDemands(root, [
      {agentId:chiefEmployee.agentId,inputDigest:chiefDemand.inputDigest,inputBytes:chiefDemand.inputBytes},
      {agentId:operations.agentId,inputDigest:routerDemand.inputDigest,inputBytes:routerDemand.inputBytes},
    ]);
    t.diagnostic(JSON.stringify({rootId,childId,originalMessageId:goal.messageId,originalGrant:oldGrant.grantId,cleanupGrant:granted.grantId,
      journal,reportEntry:report.entryId,humanVerification:confirmation.verificationRecordId,
      deliveredMessageId:receipt.deliveryMessageId,deliveryReceipt:receipt.receiptId}));
  } catch (error) {
    const state = governance && await governance().catch(()=>null);
    throw Error(stage + ': ' + error.message + '\n' + JSON.stringify({recent:model.trace.slice(-12),state}), {cause:error});
  } finally {
    model.stop();
    if (owner.child.connected) owner.child.send({type:'aotui.shutdown'});
    try { await bounded(owner.exited,'Host shutdown',5000); }
    catch { owner.child.kill('SIGKILL'); await owner.exited; }
    await new Promise(resolve => model.server.close(resolve));
    await rm(dir,{recursive:true,force:true});
  }
}
