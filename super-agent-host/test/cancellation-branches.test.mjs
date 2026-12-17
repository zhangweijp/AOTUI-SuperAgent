import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startHostProcess } from '../src/launcher/index.mjs';
import { provisionHostSpace } from '../src/storage/index.mjs';
import { acceptedNotices, bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { addReviewer, createReviewDepartment } from './fixtures/office-company.mjs';

async function until(read, predicate, label, timeout = 12000) {
  const deadline = Date.now() + timeout;
  do {
    const row = await read();
    if (predicate(row)) return row;
    await delay(80);
  } while (Date.now() < deadline);
  throw Error('Timed out awaiting ' + label);
}

async function closeHost(owner) {
  if (!owner) return;
  if (owner.child.connected) owner.child.send({type:'aotui.shutdown'});
  try { assert.equal((await bounded(owner.exited, 'Host exit', 12000)).code, 0); }
  catch (error) { if (owner.child.exitCode === null) owner.child.kill('SIGKILL'); await owner.exited; throw error; }
}

async function withCompany(run) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'office-cancel-branch-')));
  const space = join(dir, 'space'), descriptor = join(dir, 'endpoint.json');
  const actors = scriptedActors();
  let owner;
  try {
    await new Promise(resolve => actors.server.listen(0, '127.0.0.1', resolve));
    provisionHostSpace(space);
    owner = startHostProcess({root:space,entry:fileURLToPath(new URL('../src/daemon.mjs',import.meta.url)),
      args:['--data-dir',space,'--descriptor',descriptor],stdio:['ignore','ignore','ignore','ipc']});
    await bounded(new Promise((resolve,reject) => {
      owner.child.on('message', m => { if (m.type === 'aotui.ready') resolve(); });
      owner.exited.then(() => reject(Error('Host exited before ready')),reject);
    }), 'Host ready');
    const {apiUrl,token} = JSON.parse(await readFile(descriptor));
    async function api(path, body, expectedCode) {
      const res = await fetch(apiUrl + '/' + path, {method:body ? 'POST' : 'GET',
        headers:{'content-type':'application/json','x-aotui-local-token':token},...(body && {body:JSON.stringify(body)})});
      const row = await res.json();
      if (expectedCode) { assert.equal(res.ok,false,path); assert.equal(row.error?.code,expectedCode,path); }
      else assert.equal(res.ok,true,path+' '+(row.error?.code ?? res.status));
      return row;
    }
    const {profile} = await api('system/model-profiles',{operationKey:'profile',providerId:'compatible',modelId:'fixture',
      baseURL:'http://127.0.0.1:'+actors.server.address().port+'/v1',apiKey:'fixture-only'});
    const company = await api('companies',{operationKey:'company',name:'Cancellation branches',overview:'Controlled supplier review',
      employeeNames:{companyHead:'Chief'},modelProfileId:profile.profileId});
    assert.equal(company.status,'ready');
    const request = (path,body,code) => api('tenants/'+company.tenantId+'/'+path,body,code);
    const operations=await createReviewDepartment(request, { operationKey:'operations', name:'Operations',
      headName:'Router', modelProfileId:profile.profileId });
    await actors.chief.demand('Published department');
    await actors.chief.finish();
    const reviewer=await addReviewer(request, { operationKey:'operations-reviewer', unitId:operations.unitId,
      name:'Executor',modelProfileId:profile.profileId,apps:['office','memory'] });
    const task = id => request('tasks/'+id);
    const action = async (id,route,body,code) => request('tasks/'+id+'/'+route,{expectedTaskRevision:(await task(id)).task.revision,...body},code);
    const {employees}=await request('organization');
    const chiefId=employees.find(employee=>employee.isCompanyHead).agentId;
    const actorsByRole={chief:chiefId,department_router:operations.agentId,executor:reviewer.agentId};
    const state = async role => (await request('governance/host')).agents.find(a => a.agentId === actorsByRole[role]);
    const verifyAfterExit = await run({...actors,dir,space,tenant:company.tenantId,request,task,action,state});
    actors.stop();
    await closeHost(owner); owner=undefined;
    if (verifyAfterExit) await verifyAfterExit();
  } catch (error) {
    throw Error(error.message+'\nRecent Office requests '+actors.trace.slice(-15).join(', '),{cause:error});
  } finally {
    actors.stop();
    try { await closeHost(owner); }
    finally { await new Promise(resolve=>actors.server.close(resolve)); await rm(dir,{recursive:true,force:true}); }
  }
}

const privateMarker = 'Owner-only account reconciliation reference 8GB4';

// The fixture service is outside Office. A verification quotes only the digest of an actual source receipt.
async function sourceReceipt(dir, name, expected) {
  const file = join(dir, name + '.json');
  await writeFile(file, JSON.stringify(expected), {flag:'wx'});
  const observed = await readFile(file);
  assert.deepEqual(JSON.parse(observed), expected);
  return 'supplier-ledger:sha256:' + createHash('sha256').update(observed).digest('hex');
}
async function createRoot(h, title, otherTitle) {
  const {message:goal} = await h.request('chief/messages',{operationKey:'original',content:'Review the supplier records. '+privateMarker});
  await h.chief.demand('Owner');
  await h.chief.open('Home','Owner');
  await h.chief.step('Home','create_task',p=>({operation_key:'root',title,brief:'Review the supplier records.',
    assignee:p.ref('Home','Router'),origin_message:p.ref('Conversation','Owner message '+goal.seq,'Owner')}),{refs:['assignee','origin_message']});
  if (otherTitle) await h.chief.step('Home','create_task',p=>({operation_key:'unrelated',title:otherTitle,
    brief:'An independent internal task.',assignee:p.ref('Home','Router'),internal_only:true}),{refs:['assignee']});
  await h.chief.finish();
  await h.router.demand(title);
  const row=(await h.request('tasks')).items.find(t=>t.title===title);
  assert.equal((await h.task(row.taskId)).task.originMessageRef.messageId,goal.messageId);
  return {goal,rootId:row.taskId};
}

async function withdraw(h, title) {
  await h.request('chief/messages',{operationKey:'withdraw',content:'Withdraw the supplier review and account for pending actions.'});
  await h.chief.demand('Owner');
  await h.chief.open('Home',title);
  const [cancelled]=await h.chief.cancel(title,'cancel-root','unknown','The Owner withdrew the review. Outstanding work must be checked.');
  await h.chief.finish();
  return cancelled.tool_call_id;
}

async function originalDelivery(h, id, title, goal) {
  await h.chief.open('TaskDetail','Original Owner message',title);
  await h.chief.step('Home','search',()=>({operation_key:'root'}));
  const outputs=await h.chief.deliverAndReplay(title,p=>({operation_key:'deliver',content:'The withdrawn review is settled.',
    request_attention:false,delivery_for:p.ref('SearchResults','Open verified target')}));
  await h.chief.finish();
  const {task}=await h.task(id), {items}=await h.request('chief/messages');
  const delivered=items.filter(m=>m.deliveredForRootTaskId===id);
  assert.equal(delivered.length,1); assert.equal(delivered[0].conversationId,goal.conversationId);
  assert.equal(delivered[0].messageId,task.deliveryReceipt.deliveryMessageId); assert.equal(task.deliveryReceipt.status,'delivered');
  for(const result of outputs) assert.ok(result.content.includes(task.deliveryReceipt.receiptId));
}

// Source Outbox rows and accepted model inputs are read only after the product has released both SQLite owners.
function readLedger(space, body) {
  const office=new DatabaseSync(join(space,'office.sqlite'),{readOnly:true});
  const host=new DatabaseSync(join(space,'host.sqlite'),{readOnly:true});
  try {
    const notes=(tenant,employee,task)=>office.prepare(`SELECT request_id AS id, created_at AS created, accepted_at AS accepted,
      handed_off_at AS handed, grant_id AS grantId, incarnation_id AS incarnation FROM outbox
      WHERE tenant_id=? AND employee_id=? AND subject_type='task' AND subject_id=? ORDER BY home_projection_seq,request_id`).all(tenant,employee,task);
    const dispatch=(agent,call)=>host.prepare(`SELECT o.requestId,o.publicToolName,o.armedAtMs AS armed,f.atMs AS finished,
      w.resourceRunId,i.instanceId,r.grantId,r.incarnationId FROM operations o JOIN workerDispatches w USING(operationId)
      JOIN runtimeResourceIdentities i USING(resourceRunId) JOIN resourceRuns r USING(resourceRunId) JOIN operationFacts f
      ON f.operationId=o.operationId AND f.source='aotui_runtime' AND f.status='succeeded'
      WHERE o.agentId=? AND o.toolCallId=? AND o.status='succeeded'`).get(agent,call);
    return body({office,host,notes,dispatch});
  } finally { host.close();office.close(); }
}

test('a zero-child cancellation report wakes the released Chief exactly once before separate verification and delivery', {timeout:100000}, async t=>{
  await withCompany(async h=>{
    const title='Review with no child', {goal,rootId}=await createRoot(h,title);
    await h.router.finish();
    const preCloseCall=await withdraw(h,title);
    const original=await h.task(rootId);
    assert.equal((await h.request('tasks')).items.length,1);
    assert.equal(original.cancellationRecord.waitingOnChildren,false);
    await h.router.demand(title);
    const before=h.chief.seenNotes();
    const chief=await until(()=>h.state('chief'),a=>a.activity.hostStatus.primary==='Dormant' &&
      a.lastCloseReport?.resourcesReleased===true && a.pendingAttentionCount===0,'automatic idle release of the original Chief',45000);
    assert.equal(chief.operationalControl.paused,false);
    const router=await h.state('department_router');
    await h.router.open('Home',title);
    const reason='No external task was started during the withdrawn internal review.';
    const [originalReport]=await h.router.cancel(title,'original-report','none',reason);
    const report=await h.task(rootId), reportId=report.cancellationRecord.currentReportEntryId;
    assert.ok(reportId);assert.equal(report.task.cancellationCleanupStatus,'cleanup_pending');
    const [replay]=await h.router.cancel(title,'repeat-with-another-key','none',reason);
    assert.notEqual(originalReport.tool_call_id,replay.tool_call_id);
    assert.equal((await h.task(rootId)).task.revision,report.task.revision);
    await h.router.finish();
    await h.chief.demand(title,before);
    const wire=await h.chief.take();
    const [opened]=await h.chief.open('Home',title);
    await h.chief.cancel(title,'before-verification','none','Independent confirmation without proof.','CLEANUP_EVIDENCE_REQUIRED');
    assert.equal((await h.task(rootId)).cancellationRecord.ownCleanupConfirmed,false);
    const emptyLedger = await sourceReceipt(h.dir,'root-outbound',{subject:rootId,externalDispatches:[]});
    const proofInput={expectedTaskRevision:report.task.revision,operationKey:'trusted-verification',externalEffects:'none',
      conclusion:'Reviewed the controlled supplier ledger. It has no external dispatches.',evidenceRefs:[emptyLedger]};
    const verified=await h.request('tasks/'+rootId+'/human-verifications',proofInput);
    await h.request('tasks/'+rootId+'/human-verifications',proofInput);
    await h.chief.open('Home',title);
    const [own]=await h.chief.cancel(title,'confirm','none','Checked the independent verification of the supplier ledger.');
    const terminal=await h.task(rootId);
    assert.equal(terminal.task.cancellationCleanupStatus,'settled');
    const confirmations=terminal.cancellationRecord.entries.filter(e=>e.phase==='reviewer_confirmation');
    assert.equal(confirmations.length,1);assert.equal(confirmations[0].boundReportEntryId,reportId);
    assert.equal(confirmations[0].verificationRecordId,verified.cancellationRecord.humanVerifications[0].verificationRecordId);
    assert.equal(terminal.cancellationRecord.entries.filter(e=>e.phase==='assignee_report').length,1);
    assert.deepEqual(terminal.cancellationRecord.humanVerifications[0].evidenceRefs,[emptyLedger]);
    await h.request('tasks/'+rootId+'/human-verifications',proofInput);
    await h.action(rootId,'human-verifications',{...proofInput,operationKey:'after-settled',expectedTaskRevision:terminal.task.revision},'CONFLICT');
    await originalDelivery(h,rootId,title,goal);
    return ()=>readLedger(h.space,({host,notes,dispatch})=>{
      const previous=dispatch(chief.agentId,preCloseCall), waking=dispatch(chief.agentId,opened.tool_call_id);
      const submitted=dispatch(router.agentId,originalReport.tool_call_id), repeated=dispatch(router.agentId,replay.tool_call_id);
      assert.ok(previous && waking && submitted && repeated);
      const closed=host.prepare('SELECT releasedAtMs,reason FROM releaseProofs WHERE resourceRunId=?').get(previous.resourceRunId);
      assert.equal(closed.reason,'close_released');
      const all=notes(h.tenant,chief.employeeId,rootId);
      // A new report, verified evidence, and terminal delivery require one distinct notice each.
      assert.equal(all.length,3); const [first]=all;
      const requestId=first.id;
      assert.ok(first.created>=closed.releasedAtMs && first.created>=submitted.armed && first.created<=submitted.finished);
      assert.ok(first.handed>=first.accepted && first.accepted>=first.created);
      const anchor=host.prepare(`SELECT a.status,a.handoffRequestId,m.covered,c.inputDigest,c.inputBytes FROM attention a
        JOIN requestMembers m ON m.attentionId=a.attentionId AND m.requestId=a.handoffRequestId
        JOIN modelRequests q ON q.requestId=m.requestId JOIN modelAttempts c ON c.requestId=q.requestId AND c.attemptOrdinal=q.acceptedAttempt
        WHERE a.requestId=? AND a.agentId=? AND a.grantId=? AND a.incarnationId=? AND q.status='accepted'`).get(requestId,chief.agentId,first.grantId,first.incarnation);
      assert.equal(anchor.status,'HandedOff');assert.equal(anchor.covered,1);assert.equal(anchor.handoffRequestId,waking.requestId);
      assert.equal(anchor.inputDigest,wire.inputDigest);assert.equal(anchor.inputBytes,wire.inputBytes);
      assert.notEqual(waking.instanceId,previous.instanceId);assert.notEqual(waking.resourceRunId,previous.resourceRunId);
      assert.equal(waking.grantId,previous.grantId); assert.equal(dispatch(chief.agentId,own.tool_call_id).instanceId,waking.instanceId);
      t.diagnostic(JSON.stringify({zeroChildren:true,rootId,reviewerNotices:all.length,originalNotice:requestId,priorInstance:previous.instanceId,wokenInstance:waking.instanceId}));
    });
  });
});

test('revoking the Router permits separate scoped root reporting and child confirmation, with the child settling first', {timeout:85000},async t=>{
  await withCompany(async h=>{
    const rootTitle='Review requiring two substitutes', childTitle='Inspect a supplier record', otherTitle='Independent internal inventory';
    // The company really provisions Memory. Withdraw this independent App before either Office cleanup duty exists.
    for (const role of ['chief','executor']) {
      const employee=await h.state(role), memory=employee.appGrants.find(app=>app.installationId==='memory');
      assert.equal(memory.status,'active');
      const {agent}=await h.request('governance/host/actions',{operationKey:'withhold-memory-'+role,action:'revoke_app_grant',
        agentId:employee.agentId,installationId:'memory',grantId:memory.grantId,expectedControlRevision:employee.operationalControl.controlRevision,
        reason:'The controlled review grants only Office responsibilities.'});
      assert.equal(agent.appGrants.find(app=>app.installationId==='memory').status,'revoked');
    }
    const {goal,rootId}=await createRoot(h,rootTitle,otherTitle);
    await h.router.step('Home','create_task',p=>({operation_key:'child',title:childTitle,brief:'Check the internal supplier record.',
      assignee:p.ref('Home','Executor'),parent_task:p.ref('Home',rootTitle)}),{refs:['assignee','parent_task']});
    const departmentMarker='Private departmental visit note R3B8';
    await h.router.open('Home','Executor');
    await h.router.step('OrganizationDetail','open_dm',()=>({}));
    await h.router.step('Conversation','send_message',()=>({operation_key:'department-private',content:departmentMarker,request_attention:false}));
    await h.router.open('Home',rootTitle);
    const oldRouter=await h.router.take();
    assert.ok(oldRouter.wire.tools.some(tool=>tool.function.name==='office-TaskDetail-submit_work'));
    await h.executor.demand(childTitle); await h.executor.finish();
    const departmentDm=(await h.request('conversations')).items.find(row=>row.conversationId!==goal.conversationId);
    assert.ok(departmentDm);
    assert.ok((await h.request('conversations/'+departmentDm.conversationId+'/audit-messages')).items.some(row=>row.content===departmentMarker));
    const all=(await h.request('tasks')).items;
    const childId=all.find(row=>row.title===childTitle).taskId, otherId=all.find(row=>row.title===otherTitle).taskId;
    const otherBefore=await h.task(otherId);
    const origRoot=await h.task(rootId), origChild=await h.task(childId);
    const router=await h.state('department_router'), chief=await h.state('chief'), executor=await h.state('executor');
    const originalGrant=router.appGrants.find(g=>g.installationId==='office');
    const {agent:departed}=await h.request('governance/host/actions',{operationKey:'remove-router-office',action:'revoke_app_grant',
      agentId:router.agentId,installationId:'office',grantId:originalGrant.grantId,expectedControlRevision:router.operationalControl.controlRevision,
      reason:'The Router is unavailable for the supplier review.'});
    assert.equal(departed.appGrants.find(g=>g.installationId==='office').status,'revoked');
    assert.equal(departed.lastCloseReport.resourcesReleased,true);
    await bounded(oldRouter.closed,'the revoked Router’s original HTTP response to close');
    assert.equal(oldRouter.res.destroyed,true);
    const obsolete={id:'revoked-router',type:'function',function:{name:'office-TaskDetail-submit_work',arguments:JSON.stringify({
      view_id:oldRouter.view('TaskDetail',rootTitle).view_id,refSlots:[],args:{operation_key:'former-router',result:'Obsolete work.'}})}};
    const lateError=await bounded(new Promise(resolve=>oldRouter.res.write(
      'data: '+JSON.stringify({choices:[{index:0,delta:{tool_calls:[{index:0,...obsolete}]}}]})+'\n\n',
      error=>resolve(error?.code))), 'the closed original transport rejecting a late native call');
    assert.equal(lateError,'ERR_STREAM_DESTROYED');
    assert.equal((await h.task(rootId)).submissions.length,0);
    await withdraw(h,rootTitle);
    const root=await h.task(rootId), child=await h.task(childId);
    assert.equal(root.cancellationRecord.effectiveReportActor,null);assert.equal(child.cancellationRecord.effectiveConfirmActor,null);
    assert.equal(child.task.status,origChild.task.status);assert.equal(root.cancellationRecord.waitingOnChildren,true);
    const grant=(id,role,substitute,operationKey,code)=>h.action(id,'cleanup-grants',{role,operationKey,substituteActor:{kind:'agent',employeeId:substitute},
      reason:'Carry this task’s missing '+role+' responsibility.',incapacityEvidence:'The original Router Office grant '+originalGrant.grantId+' was revoked.'},code);
    await grant(rootId,'report',chief.employeeId,'reject-chief-as-root-reporter','CLEANUP_SEPARATION_VIOLATION');
    await grant(childId,'confirm',executor.employeeId,'reject-executor-as-child-confirmer','CLEANUP_SEPARATION_VIOLATION');
    const {cancellationRecord:childAuth}=await grant(childId,'confirm',chief.employeeId,'child-confirmer');
    const childGrant=childAuth.activeGrants[0];
    assert.equal(childGrant.taskId,childId);assert.equal(childGrant.originalActor.employeeId,router.employeeId);
    assert.equal(childGrant.substituteActor.employeeId,chief.employeeId);
    await h.executor.demand(childTitle); await h.executor.open('Home',childTitle);
    const sent = await sourceReceipt(h.dir,'child-dispatched',{subject:childId,operation:'supplier-inspection',status:'dispatched'});
    const [childReport]=await h.executor.cancel(childTitle,'child-stop-and-report','unknown','Child stopped. The source has no terminal receipt for '+sent);
    await h.executor.finish();
    const freshChild=await h.task(childId);
    assert.equal(freshChild.cancellationRecord.entries.find(e=>e.phase==='assignee_report').actor.employeeId,executor.employeeId);
    await h.chief.demand(childTitle);
    const childPacket=await h.chief.take();
    assert.ok(!JSON.stringify(childPacket.wire.messages).includes(departmentMarker));
    assert.ok(!childPacket.wire.tools.some(tool=>tool.function.name.startsWith('memory-')));
    await h.chief.step('Home','open_detail',()=>({target:{entity_type:'dm',id:departmentDm.conversationId}}),{error:'NOT_FOUND'});
    await h.chief.open('Home',childTitle);
    await h.chief.cancel(childTitle,'child-no-proof','settled','Attempt before independent verification.','CLEANUP_EVIDENCE_REQUIRED');
    const received = await sourceReceipt(h.dir,'child-receipted',{subject:childId,sourceOperation:sent,status:'settled',applied:1});
    const evidence={expectedTaskRevision:freshChild.task.revision,operationKey:'child-verification',externalEffects:'settled',
      conclusion:'The trusted reviewer checked the supplier receipt and confirmed the final status.',evidenceRefs:[sent,received]};
    const verified=await h.request('tasks/'+childId+'/human-verifications',evidence);
    await h.chief.open('Home',childTitle);
    assert.ok(!JSON.stringify((await h.chief.take()).wire.messages).includes(received));
    const [childConfirm]=await h.chief.cancel(childTitle,'child-confirm','settled','Confirmed the specific child report against the trusted verification.');
    await h.chief.finish();
    const doneChild=await h.task(childId), stillOpen=await h.task(rootId);
    const c=doneChild.cancellationRecord.entries.find(e=>e.phase==='reviewer_confirmation');
    assert.equal(doneChild.task.cancellationCleanupStatus,'settled'); assert.equal(c.grantId,childGrant.grantId);
    assert.equal(c.boundReportEntryId,freshChild.cancellationRecord.currentReportEntryId);
    assert.equal(c.verificationRecordId,verified.cancellationRecord.humanVerifications[0].verificationRecordId);
    assert.deepEqual(doneChild.cancellationRecord.humanVerifications[0].evidenceRefs,[sent,received]);
    assert.equal(stillOpen.cancellationRecord.waitingOnChildren,false);assert.equal(stillOpen.cancellationRecord.ownCleanupConfirmed,false);
    assert.equal(stillOpen.cancellationRecord.currentReportEntryId,null);assert.equal(stillOpen.task.cancellationCleanupStatus,'cleanup_pending');
    assert.equal(stillOpen.task.deliveryReceipt,null);
    await h.request('tasks/'+childId+'/human-verifications',evidence);
    const auth=await grant(rootId,'report',executor.employeeId,'root-reporter'), rootGrant=auth.cancellationRecord.activeGrants[0];
    assert.equal(rootGrant.taskId,rootId);assert.equal(rootGrant.originalActor.employeeId,router.employeeId);
    assert.equal(rootGrant.substituteActor.employeeId,executor.employeeId);assert.notEqual(rootGrant.grantId,childGrant.grantId);
    await h.executor.demand(rootTitle);
    await h.executor.open('Home',rootTitle);
    const packet=await h.executor.take();
    assert.ok(!JSON.stringify(packet.wire.messages).includes(privateMarker));
    assert.ok(!packet.wire.tools.some(tool=>tool.function.name.startsWith('memory-')));
    assert.doesNotMatch(packet.view('TaskDetail',rootTitle).body,/Original Owner message/);
    await h.executor.step('Home','open_detail',()=>({target:{entity_type:'message',id:goal.messageId}}),{error:'NOT_FOUND'});
    await h.executor.step('Home','open_detail',()=>({target:{entity_type:'task',id:otherId}}));
    await h.executor.step('TaskDetail','cancel_task',()=>({operation_key:'outside-task',external_effects:'none',
      reason:'Attempting to use a grant issued for a different task.'}),{name:otherTitle,error:'TOOL_UNAVAILABLE'});
    const [rootReport]=await h.executor.step('TaskDetail','cancel_task',()=>({operation_key:'alternate-root-report',external_effects:'none',
      reason:'No additional root work remains.',partial_result:'The original child evidence was retained.'}),{name:rootTitle});
    await h.executor.finish();
    const reported=await h.task(rootId), r=reported.cancellationRecord.entries.find(e=>e.phase==='assignee_report');
    assert.equal(r.grantId,rootGrant.grantId);assert.equal(r.actor.employeeId,executor.employeeId);
    assert.equal(r.partialResult,'The original child evidence was retained.');
    await h.chief.demand(rootTitle); await h.chief.open('Home',rootTitle);
    const rootEvidence = await sourceReceipt(h.dir,'root-outbound',{subject:rootId,externalDispatches:[]});
    await h.action(rootId,'human-verifications',{operationKey:'root-verification',externalEffects:'none',
      conclusion:'The internal root activity record shows no external calls.',evidenceRefs:[rootEvidence]});
    await h.chief.open('Home',rootTitle);
    await h.chief.cancel(rootTitle,'root-confirm','none','The Root report was independently checked.');
    const final=await h.task(rootId);
    assert.equal(final.task.cancellationCleanupStatus,'settled');assert.equal(final.cancellationRecord.ownCleanupConfirmed,true);
    assert.deepEqual(final.task.assignee,origRoot.task.assignee);assert.deepEqual(final.task.reviewer,origRoot.task.reviewer);
    assert.deepEqual(doneChild.task.assignee,origChild.task.assignee);assert.deepEqual(doneChild.task.reviewer,origChild.task.reviewer);
    assert.deepEqual(final.requirements,origRoot.requirements);assert.deepEqual(doneChild.requirements,origChild.requirements);
    const otherAfter=await h.task(otherId);
    assert.deepEqual(otherAfter.task,otherBefore.task);assert.deepEqual(otherAfter.requirements,otherBefore.requirements);
    assert.equal(otherAfter.cancellationRecord,null);
    assert.deepEqual((await h.state('chief')).appGrants,chief.appGrants);assert.deepEqual((await h.state('executor')).appGrants,executor.appGrants);
    await originalDelivery(h,rootId,rootTitle,goal);
    return ()=>readLedger(h.space,({host,notes,dispatch})=>{
      const childNotices=notes(h.tenant,chief.employeeId,childId);
      assert.equal(childNotices.length,2);
      assert.deepEqual(acceptedNotices(host,childPacket).map(row=>row.requestId),[childNotices[0].id]);
      for(const notice of childNotices)assert.ok(notice.handed>=notice.accepted && notice.accepted>=notice.created);
      assert.equal(dispatch(chief.agentId,childConfirm.tool_call_id).publicToolName,'office-TaskDetail-cancel_task');
      assert.equal(dispatch(executor.agentId,rootReport.tool_call_id).publicToolName,'office-TaskDetail-cancel_task');
      assert.equal(dispatch(executor.agentId,childReport.tool_call_id).publicToolName,'office-TaskDetail-cancel_task');
      t.diagnostic(JSON.stringify({rootId,childId,rootReportGrant:rootGrant.grantId,childConfirmGrant:childGrant.grantId,
        childSettledFirst:true,childReviewerNotices:childNotices.length,unrelatedTaskRejection:'TOOL_UNAVAILABLE',withheldApp:'memory'}));
    });
  });
});

