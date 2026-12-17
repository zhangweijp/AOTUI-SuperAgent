import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startHostProcess } from '../src/launcher/index.mjs';
import { provisionHostSpace } from '../src/storage/index.mjs';
import { gradeOffice } from '../../scripts/acceptance/grade-office.mjs';
import { businessGoal, invoices } from '../../scripts/acceptance/invoice-materials.mjs';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { addReviewer, createReviewDepartment } from './fixtures/office-company.mjs';

const rootTitle = 'Department payment recommendation';
const childTitle = 'Reconcile the eight source records';
const noteForRevision = 'Give the PO and GR for each discrepancy and distinguish the authorized freight.';
const procedure = 'SOP: Check the purchase order and receiving receipt, verify freight independently, hold exceptions for approval, and archive the payment evidence.';
const reconciled = invoices.map(row => {
  const difference = row.goods - row.received * row.unitPrice;
  return '| ' + [row.invoice, row.po, row.receipt, difference ? 'Overbilled by ' + difference + ' RMB' : 'Matches'].join(' | ') + ' |';
}).join('\n');
const employeeResult = [reconciled, 'Discrepancy total 14,200 RMB. Report FR02 freight 680 separately.', procedure].join('\n');
const departmentResult = ['Department payment decision: hold INV04 and INV07 for credits. Authorize the six matching invoices.',
  reconciled, 'Goods discrepancy total 14,200 RMB. FR02 permits 680 RMB freight separately on INV02.', procedure].join('\n');
const deliveredContent = 'The department recommends holding 14,200 RMB in goods discrepancies: 9,000 on INV04 and 5,200 on INV07. Authorized freight 680 is separate.';
const materialLines = businessGoal().split('\n\n').at(-1).split('\n');

function visibleMaterials(packet,type,name) {
  const body=packet.view(type,name).body;
  return materialLines.map(line=>{
    const start=body.indexOf(line);
    assert.notEqual(start,-1,'The selected '+type+' page lacks the authorized source row '+line.slice(0,5));
    return body.slice(start,start+line.length);
  }).join('\n');
}

function actionRow(packet,title) {
  const row=packet.view('Home').body.split('\n').find(line=>line.startsWith('- ['+title+'](tasks['));
  assert.ok(row,packet.role+' lacks the actionable Task link for '+title);
  return row;
}

function assertRoleContext(packet,guidance,allGuidance) {
  const wireText=role=>packet.wire.messages.filter(message=>message.role===role&&typeof message.content==='string')
    .map(message=>message.content).join('\n');
  const system=wireText('system');
  assert.equal(packet.wire.messages.filter(message=>message.role==='system').length,1);
  assert.ok(system.includes('Employee: '+packet.role+'\n'));
  assert.ok(system.includes('## Your AOTUI Desktop'));
  for(const needle of allGuidance) {
    assert.equal(system.split(needle).length-1,guidance.includes(needle)?1:0,packet.role+' trusted System source');
  }
  assert.doesNotMatch(wireText('user'),/view_id="(?:static-)?my_role"/);
  assert.ok(allGuidance.every(needle=>!wireText('user').includes(needle)));
}

async function launch(root, descriptor, packagedApp) {
  const backend=packagedApp && join(await realpath(packagedApp),'Contents','Resources','backend');
  const owner = startHostProcess({ root,
    ...(backend ? {entry:join(backend,'super-agent-host','src','daemon.mjs'),execPath:join(backend,'node','bin','node')}
      : {entry:fileURLToPath(new URL('../src/daemon.mjs',import.meta.url))}),
    args:['--data-dir',root,'--descriptor',descriptor],stdio:['ignore','ignore','inherit','ipc'] });
  try {
    await bounded(new Promise((ok,no) => {
      owner.child.on('message',message => { if (message.type === 'aotui.ready') ok(); });
      owner.exited.then(() => no(Error('Host exited before ready')),no);
    }), 'product Host ready');
    const { apiUrl,token } = JSON.parse(await readFile(descriptor));
    return { owner, async api(path, body, expectedStatus) {
      const response = await fetch(apiUrl + '/' + path,{method:body ? 'POST' : 'GET',
        headers:{'x-aotui-local-token':token,'content-type':'application/json'},...(body && {body:JSON.stringify(body)})});
      const data = await response.json();
      if (expectedStatus === undefined) assert.ok(response.ok,path+' '+JSON.stringify(data));
      else assert.equal(response.status,expectedStatus,path+' '+JSON.stringify(data));
      return data;
    } };
  } catch (error) { await closeHost(owner); throw error; }
}

async function closeHost(owner) {
  if (owner.child.connected) owner.child.send({type:'aotui.shutdown'});
  try { assert.equal((await bounded(owner.exited,'actual Host exit',15000)).code,0); }
  catch (error) { if (owner.child.exitCode === null) owner.child.kill('SIGKILL'); await owner.exited; throw error; }
}

async function until(read,predicate,description,ms=12000) {
  const stop = Date.now()+ms;
  let value;
  do {
    value = await read();
    if (predicate(value)) return value;
    await delay(70);
  } while (Date.now()<stop);
  assert.fail(description+' '+JSON.stringify(value));
}

// Observe the actual product ledgers. Business mutations always enter via the human API or a sampled Native tool.
function journal(space) {
  const host = new DatabaseSync(join(space,'host.sqlite'),{readOnly:true});
  const office = new DatabaseSync(join(space,'office.sqlite'),{readOnly:true});
  return {
    close() { office.close(); host.close(); },
    role(tenant,employeeId,agentId) {
      const employee=office.prepare(`SELECT r.code AS roleKindCode,e.profile,e.agent_id AS agentId,v.instruction,
        v.work_loop AS workLoop,b.brief FROM employees e JOIN positions p USING (tenant_id,position_id)
        JOIN role_kinds r USING (tenant_id,role_kind_id) JOIN role_kind_versions v ON v.tenant_id=r.tenant_id
        AND v.role_kind_id=r.role_kind_id AND v.version=r.current_version
        JOIN position_brief_versions b ON b.tenant_id=p.tenant_id AND b.position_id=p.position_id AND b.version=p.brief_version
        WHERE e.tenant_id=? AND e.employee_id=?`).get(tenant,employeeId);
      const agent=host.prepare('SELECT controlRevision,modelProfileId FROM agents WHERE tenantId=? AND agentId=?').get(tenant,agentId);
      return {employee,agent};
    },
    acceptedInput(requestId) {
      return host.prepare('SELECT q.modelProfileId,c.inputDigest,c.inputBytes FROM modelRequests q JOIN modelAttempts c '+
        "ON c.requestId=q.requestId AND c.attemptOrdinal=q.acceptedAttempt WHERE q.requestId=? AND q.status='accepted'").get(requestId);
    },
    notifications(tenant,employeeId,taskId) {
      return office.prepare('SELECT request_id requestId,installation_id installationId,incarnation_id incarnationId,grant_id grantId,'+
        'created_at createdAt,accepted_at acceptedAt,handed_off_at handedOffAt FROM outbox '+
        "WHERE tenant_id=? AND employee_id=? AND subject_type='task' AND subject_id=? ORDER BY created_at,request_id").all(tenant,employeeId,taskId);
    },
    dispatch(agentId,callId) {
      const row=host.prepare('SELECT o.requestId,o.operationId,o.publicToolName,o.status,o.armedAtMs armedAt,f.atMs settledAt,w.resourceRunId,ident.instanceId,rr.grantId,rr.incarnationId '+
        'FROM operations o JOIN workerDispatches w USING(operationId) JOIN runtimeResourceIdentities ident USING(resourceRunId) '+
        "JOIN resourceRuns rr USING(resourceRunId) JOIN operationFacts f ON f.operationId=o.operationId AND f.source='aotui_runtime' AND f.status='succeeded' WHERE o.agentId=? AND o.toolCallId=?").get(agentId,callId);
      assert.equal(row?.status,'succeeded',callId+' actual Native dispatch');
      return row;
    },
    release(resourceId) {
      return host.prepare('SELECT rr.status,p.reason,p.releasedAtMs FROM resourceRuns rr JOIN releaseProofs p USING(resourceRunId) WHERE resourceRunId=?').get(resourceId);
    },
    member(agentId,origin) {
      return host.prepare('SELECT a.status,a.attentionId,a.handoffRequestId modelRequestId,m.covered,q.status requestStatus,q.acceptedAttempt,'+
        'q.finishReason,c.inputDigest,c.inputBytes FROM attention a JOIN requestMembers m ON m.attentionId=a.attentionId AND m.requestId=a.handoffRequestId '+
        'JOIN modelRequests q ON q.requestId=m.requestId AND q.agentId=a.agentId JOIN modelAttempts c ON c.requestId=q.requestId AND c.attemptOrdinal=q.acceptedAttempt '+
        'WHERE a.agentId=? AND a.requestId=? AND a.installationId=? AND a.incarnationId=? AND a.grantId=?').get(
          agentId,origin.requestId,origin.installationId,origin.incarnationId,origin.grantId);
    },
  };
}

test('a cold Chief opens the original submitted root from its covered Office notification and delivers the reviewed department decision once',
  {timeout:115000}, async t => {
    const dir=await realpath(await mkdtemp(join(tmpdir(),'aotui-normal-review-')));
    const space=join(dir,'space'), descriptor=join(dir,'endpoint.json');
    const model=scriptedActors(), {chief,router,executor}=model;
    const destinations=new WeakMap(), fixtureKey=slot=>'loopback-normal-journey-'+slot;
    model.server.prependListener('request',(req,res)=>{
      const slot=req.url.split('/')[1];
      destinations.set(res,{path:req.url,credentialMatched:req.headers.authorization==='Bearer '+fixtureKey(slot)});
    });
    let processHost,ledger,stage='startup';
    try {
      await new Promise(resolve=>model.server.listen(0,'127.0.0.1',resolve));
      provisionHostSpace(space);
      processHost=await launch(space,descriptor);
      const profiles=Object.fromEntries(await Promise.all(['chief','router','executor'].map(async slot=>{
        const {profile}=await processHost.api('system/model-profiles',{operationKey:'profile-'+slot,providerId:'compatible',
          modelId:'fixture-'+slot,apiKey:fixtureKey(slot),baseURL:'http://127.0.0.1:'+model.server.address().port+'/'+slot+'/v1'});
        return [slot,profile.profileId];
      })));
      const assertModelRoute=(slot,packet,input)=>{
        assert.equal(input?.modelProfileId,profiles[slot],slot+' committed profile');
        assert.equal(input?.inputDigest,packet.inputDigest);
        assert.equal(input?.inputBytes,packet.inputBytes);
        assert.equal(packet.wire.model,'fixture-'+slot,slot+' model in the actual request');
        assert.deepEqual(destinations.get(packet.res),{path:'/'+slot+'/v1/chat/completions',credentialMatched:true});
      };
      const company=await processHost.api('companies',{operationKey:'company',name:'Normal invoice review',overview:'Authorized synthetic purchases',
        employeeNames:{companyHead:'Chief'},modelProfileId:profiles.router,
        roleModelProfileIds:{companyHead:profiles.chief}});
      assert.equal(company.status,'ready');
      const request=(path,body)=>processHost.api('tenants/'+company.tenantId+'/'+path,body);
      const detail=id=>request('tasks/'+id);
      const { employees } = await request('organization');
      const chiefId=employees.find(employee=>employee.isCompanyHead);
      const routerId=await createReviewDepartment(request, { operationKey:'invoice-review', name:'Accounts payable',
        headName:'Router', modelProfileId:profiles.router });
      const executorId=await addReviewer(request, { operationKey:'invoice-reviewer', unitId:routerId.unitId,
        name:'Executor', modelProfileId:profiles.executor });
      const controlRevisions=new Map((await request('governance/host')).agents.map(employee=>
        [employee.agentId,employee.operationalControl.controlRevision]));
      const chiefState=async()=>(await request('governance/host')).agents.find(e=>e.agentId===chiefId.agentId);
      const {message:goal}=await request('chief/messages',{operationKey:'goal',content:businessGoal()});

      stage='original human request and delegated tasks';
      await chief.demand('Owner');
      const chiefWire=await chief.take();
      const chiefHome=chiefWire.view('Home').body;
      assert.ok(chiefHome.indexOf('### People')>-1&&chiefHome.indexOf('### People')<chiefHome.indexOf('My employee reference for personal commitments'));
      const [openedOwner]=await chief.open('Home','Owner');
      const chiefOwnerConversation=(await chief.take()).view('Conversation','Owner').body;
      assert.match(chiefOwnerConversation,/\[Owner message 1\]\(messages\[0\]:EntityRef\)/);
      assert.ok(chiefOwnerConversation.includes('the exact Owner message Ref as `origin_message`'));
      const [created]=await chief.step('Home','create_task',p=>({operation_key:'normal-root',title:rootTitle,
        brief:'Provide an independent payment recommendation.\n'+visibleMaterials(p,'Conversation','Owner'),
        assignee:p.ref('Home','Router'),origin_message:p.ref('Conversation','Owner message '+goal.seq,'Owner')}),{refs:['assignee','origin_message']});
      await chief.finish();
      await router.demand(rootTitle);
      const routerWire=await router.take();
      assert.match(routerWire.view('Home').body,/My task signals: Submit: 1/);
      const [openedDepartmentWork]=await router.open('Home',rootTitle);
      const routerRootPacket=await router.take();
      const routerRootBody=routerRootPacket.view('TaskDetail',rootTitle).body;
      assert.doesNotMatch(routerRootBody,/\[Original Owner message\]/);
      assert.ok(routerRootBody.includes('[this root task](parent_task:EntityRef)'));
      assert.match(routerRootPacket.ref('TaskDetail','this root task',rootTitle),/\.parent_task$/);
      await router.step('Home','create_task',p=>({operation_key:'normal-child',title:childTitle,
        brief:'Check the following authorized purchase and receiving records.\n'+visibleMaterials(p,'TaskDetail',rootTitle),
        assignee:p.ref('Home','Executor'),parent_task:p.ref('TaskDetail','this root task',rootTitle)}),{refs:['assignee','parent_task']});
      await router.finish();
      const tasks=(await request('tasks')).items;
      const rootId=tasks.find(x=>x.title===rootTitle).taskId,childId=tasks.find(x=>x.title===childTitle).taskId;
      assert.deepEqual((await detail(rootId)).task.originMessageRef,{conversationId:goal.conversationId,messageId:goal.messageId});
      assert.equal((await detail(childId)).task.parentId,rootId);

      stage='employee submission, reviewer feedback and revised submission';
      await executor.demand(childTitle);
      const executorWire=await executor.take();
      assert.match(executorWire.view('Home').body,/My task signals: Submit: 1/);
      assert.doesNotMatch(actionRow(executorWire,childTitle),/Your revision:|Your review:|formal delivery requires attention/);
      const [openedEmployeeWork]=await executor.open('Home',childTitle);
      const executorChildPacket=await executor.take();
      assert.doesNotMatch(executorChildPacket.view('TaskDetail',childTitle).body,/parent_task:EntityRef/);
      visibleMaterials(executorChildPacket,'TaskDetail',childTitle);
      await executor.step('TaskDetail','submit_work',()=>({operation_key:'employee-first',result:'Initial review found two discrepancies. The source documents still need to be recorded.'}),{name:childTitle});
      assert.ok(!(await executor.take()).view('Home').body.includes('['+childTitle+'](tasks['));
      await executor.finish();
      await router.demand(childTitle);
      assert.match(actionRow(await router.take(),childTitle),/Your review: submission v1 by Executor/);
      await router.open('Home',childTitle);
      await router.step('TaskDetail','review_work',()=>({operation_key:'return-draft',decision:'revise',feedback:noteForRevision}),{name:childTitle});
      assert.doesNotMatch((await router.take()).view('Home').body,/Your revision:/);
      await router.finish();
      await executor.demand(childTitle);
      assert.match(actionRow(await executor.take(),childTitle),/Your revision: open with `Home\.open_detail` and use the latest review feedback/);
      await executor.open('Home',childTitle);
      assert.ok((await executor.take()).view('TaskDetail',childTitle).body.includes(noteForRevision));
      await executor.step('TaskDetail','submit_work',()=>({operation_key:'employee-revised',result:employeeResult}),{name:childTitle});
      await executor.finish();
      await router.demand(childTitle); await router.open('Home',childTitle);
      const revised=(await router.take()).view('TaskDetail',childTitle);
      assert.ok(revised.body.includes('## Submission v2')); assert.ok(revised.body.includes('Report FR02 freight 680 separately.'));
      await router.step('TaskDetail','review_work',()=>({operation_key:'accept-child',decision:'accept'}),{name:childTitle});
      const child=await detail(childId);
      assert.deepEqual(child.submissions.map(s=>[s.subVersion,s.submitter.employeeId]),[[1,executorId.employeeId],[2,executorId.employeeId]]);
      assert.deepEqual(child.reviewsAndChanges.map(r=>[r.kind,r.subVersion,r.actor.employeeId]),[['revise',1,routerId.employeeId],['accept',2,routerId.employeeId]]);
      assert.equal(child.task.status,'accepted');
      assert.equal((await detail(rootId)).task.status,'assigned');
      await router.open('TaskDetail','Parent · '+rootTitle,childTitle);

      stage='natural Chief release before the department submits its root';
      const cold=await until(chiefState,s=>s.activity.hostStatus.primary==='Dormant' && s.lastCloseReport?.resourcesReleased,
        'Chief did not naturally release the previous desktop',43000);
      assert.equal(cold.pendingAttentionCount,0);
      const responsibility=cold.activity.associatedTasks.find(row=>row.taskId===rootId);
      assert.deepEqual([responsibility?.relation,responsibility?.status],['reviewer','assigned']);
      assert.equal(cold.operationalControl.controlRevision,controlRevisions.get(chiefId.agentId));
      const seenBeforeSubmission=chief.seenNotes();

      stage='root submission and actual covered response of the newly woken Chief';
      const [submitted]=await router.step('TaskDetail','submit_work',()=>({operation_key:'department-decision',result:departmentResult}),{name:rootTitle});
      await router.finish();
      const pending=await detail(rootId);
      assert.equal(pending.task.status,'pending_review'); assert.equal(pending.task.deliveryReceipt,null);
      assert.equal(pending.submissions.length,1); assert.equal(pending.submissions[0].resultMarkdown,departmentResult);
      assert.equal(pending.submissions[0].submitter.employeeId,routerId.employeeId);
      assert.notEqual(pending.submissions[0].resultMarkdown,child.submissions[1].resultMarkdown);
      const wire=await chief.take();
      assert.equal((await chiefState()).operationalControl.controlRevision,controlRevisions.get(chiefId.agentId));
      const fresh=[...new Set(wire.noteIds.filter(id=>!seenBeforeSubmission.has(id)))];
      assert.equal(fresh.length,1,'expected one new Office request in the waking Chief input');
      assert.match(actionRow(wire,rootTitle),/Your review: submission v1 by Router/);
      assert.match(wire.view('Home').body,/My task signals: Review: 1/);
      assert.doesNotMatch(actionRow(wire,rootTitle),/formal delivery requires attention/);
      stage='Chief reviews the shown department submission and delivers in the original conversation';
      const shown=wire.view('TaskDetail',rootTitle);
      assert.doesNotMatch(shown.body,/parent_task:EntityRef/);
      assert.ok(shown.body.includes('**Child tasks:** 1 total · 1 accepted'));
      assert.ok(shown.body.includes('## Submission v1')); assert.ok(shown.body.includes('Department payment decision'));
      const [review]=await chief.step('TaskDetail','review_work',()=>({operation_key:'approve-root',decision:'accept'}),{name:rootTitle});
      const accepted=await detail(rootId);
      assert.deepEqual(accepted.reviewsAndChanges.map(r=>[r.kind,r.subVersion,r.actor.employeeId]),[['accept',1,chiefId.employeeId]]);
      assert.equal(accepted.task.status,'accepted'); assert.equal(accepted.task.deliveryReceipt,null);
      assert.match(actionRow(await chief.take(),rootTitle),/formal delivery requires attention\. Open with `Home\.open_detail` and follow the Original Owner message link/);
      assert.match((await chief.take()).view('Home').body,/My task signals: Deliver: 1/);
      await chief.open('TaskDetail','Original Owner message',rootTitle);
      await chief.step('Home','search',()=>({operation_key:'normal-root'}));
      const delivered=await chief.deliverAndReplay(rootTitle,p=>({operation_key:'formal-delivery',content:deliveredContent,request_attention:false,
        delivery_for:p.ref('SearchResults','Open verified target')}));
      assert.ok(!(await chief.take()).view('Home').body.includes('['+rootTitle+'](tasks['));
      assert.doesNotMatch((await chief.take()).view('Home').body,/My task signals:/);
      await chief.finish();
      const root=await detail(rootId), receipt=root.task.deliveryReceipt;
      for(const result of delivered) {
        assert.ok(result.content.includes(receipt.receiptId)); assert.ok(result.content.includes(receipt.deliveryMessageId));
      }
      async function checkDelivered() {
        const current=await detail(rootId), items=(await request('chief/messages')).items;
        const currentReceipt=current.task.deliveryReceipt;
        assert.deepEqual(currentReceipt,receipt);
        assert.equal(currentReceipt.terminalRevision,current.task.revision);
        assert.deepEqual(items.map(m=>m.messageId),[goal.messageId,receipt.deliveryMessageId]);
        assert.equal(items[1].conversationId,goal.conversationId); assert.equal(items[1].deliveredForRootTaskId,rootId);
        assert.equal(items[1].content,deliveredContent);
        const score=gradeOffice({original:items[0],root:current,child:await detail(childId),messages:items,
          roster:{chief:chiefId.employeeId,router:routerId.employeeId,executor:executorId.employeeId}});
        assert.deepEqual(score.checks.filter(check=>!check.pass),[]);
        assert.equal(score.deliveryStatus,'PASS');
        assert.equal(score.contentStatus,'REVIEW_REQUIRED');
        assert.deepEqual((await request('overview')).sections.recentDeliveries.data.map(r=>r.deliveryReceipt.receiptId),[receipt.receiptId]);
      }
      await checkDelivered();
      stage='reopen the same company and verify the original delivery';
      await closeHost(processHost.owner); processHost=undefined;
      processHost=await launch(space,descriptor);
      await checkDelivered();
      await closeHost(processHost.owner); processHost=undefined;

      // The product exclusively owns the Host database while running. Compare the original
      // operation, covered D member and actual wire only after both real launches have exited.
      stage='join the two original ledgers and captured model send after the real Host exits';
      ledger=journal(space);
      const firstRolePackets=[['chief',chiefId,chiefWire,openedOwner],['router',routerId,routerWire,openedDepartmentWork],
        ['executor',executorId,executorWire,openedEmployeeWork]].map(([slot,identity,packet,tool])=>{
        const {employee,agent}=ledger.role(company.tenantId,identity.employeeId,identity.agentId);
        assert.equal(employee.roleKindCode,{chief:'chief_router',router:'department_router',executor:'executor'}[slot]);
        assert.equal(employee.agentId,identity.agentId);
        assert.equal(employee.profile,'');
        const input=ledger.acceptedInput(ledger.dispatch(identity.agentId,tool.tool_call_id).requestId);
        assert.equal(agent.modelProfileId,profiles[slot],slot+' durable agent binding');
        assertModelRoute(slot,packet,input);
        assert.equal(agent.controlRevision,controlRevisions.get(identity.agentId));
        return {packet,guidance:[employee.instruction,employee.brief,employee.workLoop]};
      });
      const allGuidance=[...new Set(firstRolePackets.flatMap(row=>row.guidance))];
      assert.ok(allGuidance.every(Boolean));
      assert.equal(new Set(firstRolePackets.map(({guidance})=>guidance[0])).size,3);
      for(const {packet,guidance} of firstRolePackets) assertRoleContext(packet,guidance,allGuidance);
      assertRoleContext(wire,firstRolePackets[0].guidance,allGuidance);
      const previous=ledger.dispatch(chiefId.agentId,created.tool_call_id);
      const released=ledger.release(previous.resourceRunId);
      assert.equal(released?.status,'released'); assert.equal(released?.reason,'close_released');
      const submit=ledger.dispatch(routerId.agentId,submitted.tool_call_id);
      assert.equal(submit.publicToolName,'office-TaskDetail-submit_work');
      const notifications=ledger.notifications(company.tenantId,chiefId.employeeId,rootId);
      assert.equal(notifications.length,1);
      const [origin]=notifications;
      assert.ok(wire.notes.some(note=>note.includes('type="task"')));
      assert.ok(!JSON.stringify(wire.wire).includes(origin.requestId));
      assert.equal(origin.grantId,previous.grantId); assert.equal(origin.incarnationId,previous.incarnationId);
      assert.ok(origin.createdAt>=released.releasedAtMs);
      assert.ok(origin.createdAt>=submit.armedAt && origin.createdAt<=submit.settledAt,'Outbox must belong to this actual department write');
      assert.ok(origin.acceptedAt>=origin.createdAt && origin.handedOffAt>=origin.acceptedAt);
      const waking=ledger.dispatch(chiefId.agentId,review.tool_call_id);
      const member=ledger.member(chiefId.agentId,origin);
      assert.equal(member?.status,'HandedOff'); assert.equal(member?.covered,1); assert.equal(member?.requestStatus,'accepted');
      assert.equal(member.modelRequestId,waking.requestId); assert.equal(member.inputDigest,wire.inputDigest); assert.equal(member.inputBytes,wire.inputBytes);
      assertModelRoute('chief',wire,ledger.acceptedInput(waking.requestId));
      assert.notEqual(waking.instanceId,previous.instanceId); assert.notEqual(waking.resourceRunId,previous.resourceRunId);
      assert.equal(waking.incarnationId,previous.incarnationId); assert.equal(waking.grantId,previous.grantId);
      t.diagnostic(JSON.stringify({rootId,childId,originalMessageId:goal.messageId,departmentSubmissionId:pending.submissions[0].submissionId,
        outboxRequestId:origin.requestId,hostAttentionId:member.attentionId,acceptedModelRequestId:member.modelRequestId,reviewOperationId:ledger.dispatch(chiefId.agentId,review.tool_call_id).operationId,
        previousInstance:previous.instanceId,wokenInstance:waking.instanceId,deliveredMessageId:receipt.deliveryMessageId,receiptId:receipt.receiptId}));
      if(process.platform==='darwin' && process.env.AOTUI_DESKTOP_TEST_APP) {
        ledger.close(); ledger=undefined;
        stage='open the formal delivery and original reviewed task in the native window';
        const {verifyFormalDeliveryWindow}=await import('../../scripts/acceptance/desktop-ui.mjs');
        const out=process.env.AOTUI_DESKTOP_EVIDENCE_DIR??dir;
        await mkdir(out,{recursive:true});
        const native=await verifyFormalDeliveryWindow({app:await realpath(process.env.AOTUI_DESKTOP_TEST_APP),profile:dir,out,
          tenantId:company.tenantId,originalMessageId:goal.messageId,receipt,expectedPlainText:deliveredContent});
        assert.ok(native.hostEpoch>=3); assert.equal(native.rootTaskId,rootId);
        t.diagnostic(JSON.stringify({nativeFormalDelivery:native}));
      }
    } catch(error) {
      throw Error(stage+': '+error.message+'\nRecent fixture actions: '+model.trace.slice(-14).join(', '),{cause:error});
    } finally {
      model.stop(); ledger?.close();
      try { if(processHost) await closeHost(processHost.owner); }
      finally { await new Promise(resolve=>model.server.close(resolve)); await rm(dir,{recursive:true,force:true}); }
    }
  });

test('the default company replies first, resumes confirmed work after two restarts, and delivers each result once', { timeout: 105000 }, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'aotui-default-work-')));
  const space = join(dir, 'space'), descriptor = join(dir, 'endpoint.json');
  const model = scriptedActors({ additionalActors: ['Johnny', 'Sofia', 'Tom'] });
  const johnny = model.actor('Johnny'), tom = model.actor('Tom');
  let host;
  try {
    await new Promise(resolve => model.server.listen(0, '127.0.0.1', resolve));
    provisionHostSpace(space);
    host = await launch(space, descriptor);
    const { profile } = await host.api('system/model-profiles', { operationKey: 'fixture-profile', providerId: 'compatible',
      modelId: 'fixture', baseURL: 'http://127.0.0.1:' + model.server.address().port + '/v1', apiKey: 'loopback-default-company' });
    const create = { operationKey: 'default-company', name: 'Synthetic review company', overview: 'Only authorized test records.',
      modelProfileId: profile.profileId };
    const [company, replay] = await Promise.all([host.api('companies',create), host.api('companies',create)]);
    assert.equal(company.status,'ready');
    assert.equal(replay.tenantId,company.tenantId);
    const request = (path, body) => host.api('tenants/' + company.tenantId + '/' + path, body);
    const { orgUnits, positions, employees } = await request('organization');
    const chief = employees.find(row=>row.isCompanyHead);
    const rapid = orgUnits.find(row=>row.systemRole==='rapid_response');
    const design = orgUnits.find(row=>row.systemRole==='org_design');
    const executor = employees.find(row=>row.unitId===rapid.unitId);
    const designer = employees.find(row=>row.employeeId===design.headEmployeeId);
    assert.deepEqual([orgUnits.length, positions.length, employees.length], [3,3,3]);
    assert.deepEqual([chief.name, designer.name, executor.name], ['Johnny','Sofia','Tom']);
    assert.equal(orgUnits.find(row=>row.parentId===null).headEmployeeId,chief.employeeId);
    assert.equal(rapid.headEmployeeId,chief.employeeId);
    assert.equal(executor.directSupervisorId,chief.employeeId);
    const profiles = (await request('governance/host')).agents;
    for (const employee of employees) {
      const activeApps = profiles.find(row=>row.agentId===employee.agentId).appGrants
        .filter(grant=>grant.status==='active').map(grant=>grant.installationId).sort();
      assert.deepEqual(activeApps,employee.isCompanyHead ? ['memory','office'] : ['office']);
    }

    const { message: question } = await request('chief/messages', { operationKey: 'direct-question', content: 'Who supervises Tom?' });
    await johnny.demand('Owner');
    const firstPacket = await johnny.take();
    assert.match(firstPacket.wire.messages[0].content, /Reply to a new Owner message in its original conversation/);
    const ownerNotice = firstPacket.notes.find(note=>note.includes('type="message"') && note.includes('From Owner.'));
    assert.ok(ownerNotice?.includes(`view_id=${firstPacket.view('Conversation','Owner').view_id} if visible.`));
    assert.ok(!ownerNotice.includes(question.content));
    const incoming = 'What is Sofia responsible for?';
    const {message: secondQuestion} = await request('chief/messages', { operationKey: 'follow-up-question', content: incoming });
    const currentChief = async () => (await request('governance/host')).agents.find(row=>row.agentId===chief.agentId);
    await until(currentChief, agent=>agent.pendingAttentionCount===2, 'second question accepted during the first model request');
    await johnny.open('Home','Owner');
    const continuation = await johnny.take();
    assert.ok(continuation.view('Conversation','Owner').body.includes(incoming), 'the live view must include the second question');
    assert.deepEqual(continuation.noteIds.filter(id=>!firstPacket.noteIds.includes(id)),[],
      'the second notice must wait until the tool conversation finishes');
    await johnny.step('Conversation','send_message',()=>({ operation_key:'direct-answer',
      content:'Johnny currently supervises Tom. Sofia heads organization design.',request_attention:false }),{ name:'Owner' });
    await until(currentChief, agent=>agent.pendingAttentionCount===1, 'second notice still pending after both questions were answered');
    const endedChainAt = performance.now();
    await johnny.finish();
    await johnny.demand('Owner');
    const independent = await johnny.take();
    const timeToRead = Math.round(performance.now() - endedChainAt);
    assert.ok(independent.view('Conversation','Owner').body.includes('Sofia heads organization design.'));
    assert.equal(new Set(independent.noteIds.filter(id=>!firstPacket.noteIds.includes(id))).size,1);
    await johnny.finish();
    await until(currentChief, agent=>agent.pendingAttentionCount===0 && agent.activity.hostStatus.primary==='Dormant',
      'the second notice handed off once and the Chief released',40000);
    assert.equal(model.trace.filter(entry=>entry.startsWith('Johnny received ')).length,4);
    const answered = (await request('chief/messages')).items;
    assert.equal(answered.length,3);
    assert.equal(answered[1].messageId,secondQuestion.messageId);
    assert.equal(answered[2].conversationId,question.conversationId);
    assert.equal(answered[2].deliveredForRootTaskId,null);
    assert.deepEqual((await request('tasks')).items,[]);
    t.diagnostic(JSON.stringify({ alreadyAnswered: { extraRequests: 1, inputBytes: independent.inputBytes, timeToReadMs: timeToRead,
      additionalReplies: 0, released: true } }));

    async function reopenAfterReceipt(receipt) {
      const interrupted = await johnny.take();
      await closeHost(host.owner);
      host = undefined;
      await bounded(interrupted.closed, 'interrupted continuation disconnected');
      johnny.release(interrupted);
      const db = new DatabaseSync(join(space,'host.sqlite'),{readOnly:true});
      try {
        const session = db.prepare('SELECT continuation FROM sessions WHERE agentId=? AND archivedAtMs IS NULL').get(chief.agentId);
        assert.equal(session.continuation,'followup_pending');
      } finally { db.close(); }
      host = await launch(space, descriptor);
      const recovered = await johnny.take();
      assert.ok(recovered.wire.messages.some(message=>message.role==='tool' && message.tool_call_id===receipt.tool_call_id &&
        message.content===receipt.content), 'the original committed receipt is redelivered after restart');
      if (!recovered.hasView('Conversation','Owner')) {
        await johnny.step('Home','search',()=>({ query:'Owner', entity_types:['dm'] }));
        await johnny.open('SearchResults','Owner');
      }
    }

    const tomControl = profiles.find(row=>row.agentId===executor.agentId).operationalControl;
    const {agent:pausedTom} = await request('governance/host/actions', {
      operationKey:'hold-executor-until-both-arrive', agentId:executor.agentId, action:'pause',
      expectedControlRevision:tomControl.controlRevision, reason:'Control task arrival order for this test.',
    });
    const { message: goal } = await request('chief/messages', { operationKey:'two-results', content:'Review approved INV04 and prepare a short FAQ.' });
    const titles = ['Approved invoice report', 'Invoice FAQ'];
    await johnny.demand('Owner');
    const origin = p => p.ref('Conversation','Owner message '+goal.seq,'Owner');
    const acknowledgment = 'I will arrange the approved invoice review and FAQ as two separate results.';
    const [firstReply] = await johnny.step('Conversation','send_message',p=>({ operation_key:'acknowledge-two-results',
      content:acknowledgment,request_attention:false,links:[origin(p)] }),{ name:'Owner',refs:['links[0]'] });
    const afterReply = (await request('chief/messages')).items;
    assert.equal(afterReply.at(-1).content,acknowledgment);
    assert.equal(afterReply.at(-1).conversationId,goal.conversationId);
    assert.deepEqual((await request('tasks')).items,[]);
    assert.match((await johnny.take()).view('Conversation','Owner').body,/0 unread/);
    await reopenAfterReceipt(firstReply);

    let assignmentReceipt;
    for (const title of titles) {
      [assignmentReceipt] = await johnny.step('Home','create_task',p=>({ operation_key:'delegate '+title,title,brief:'Use only the approved invoice details.',
        assignee:p.ref('Home','Tom'),origin_message:origin(p) }),{ refs:['assignee','origin_message'] });
    }
    const roots = (await request('tasks')).items;
    assert.equal(roots.length,2);
    assert.ok(roots.every(row=>row.assignee.employeeId===executor.employeeId && row.reviewer.employeeId===chief.employeeId));
    await reopenAfterReceipt(assignmentReceipt);
    assert.equal((await request('tasks')).items.length,2);
    const arrangement = 'Tom is handling the invoice review and FAQ. I will check each result before delivery.';
    await johnny.step('Conversation','send_message',p=>({ operation_key:'report-two-assignments', content:arrangement,
      request_attention:false,links:[origin(p),...titles.map(title=>p.ref('Home',title))] }),
    { name:'Owner',refs:['links[0]','links[1]','links[2]'] });
    await johnny.finish();
    await until(() => request('governance/host'), status =>
      status.agents.find(agent=>agent.agentId===executor.agentId)?.pendingAttentionCount===2, 'both assigned tasks awaiting Tom');
    await request('governance/host/actions', {
      operationKey:'resume-executor-with-both-tasks', agentId:executor.agentId, action:'resume',
      expectedControlRevision:pausedTom.operationalControl.controlRevision, reason:'Both assignments are queued.',
    });
    await tom.demand(titles[0]);
    const bothInFirstInput = await tom.take();
    assert.match(bothInFirstInput.view('Home').body,/My task signals: Submit: 2/);
    assert.equal(new Set(bothInFirstInput.noteIds).size,2);
    assert.ok(titles.every(title=>bothInFirstInput.hasView('TaskDetail',title)));
    const results = new Map(titles.map(title=>[title,'Verified '+title+' from the approved INV04 records.']));

    for (const title of titles) {
      const [submitted] = await tom.step('TaskDetail','submit_work',()=>({ operation_key:'submit '+title, result:results.get(title) }),{ name:title });
      const taskId = roots.find(row=>row.title===title).taskId;
      const pending = await request('tasks/'+taskId);
      assert.equal(pending.task.status,'pending_review');
      assert.ok(submitted.content.includes(pending.submissions[0].submissionId));
      const packet = await tom.take();
      assert.equal(packet.hasView('TaskDetail',title),false);
      if (title === titles[0]) {
        assert.match(packet.view('Home').body,/My task signals: Submit: 1/);
        assert.equal(packet.hasView('TaskDetail',titles[1]),true);
        await johnny.demand(title);
        await johnny.open('Home',title);
      }
    }
    await tom.finish();
    await johnny.step('TaskDetail','review_work',()=>({ operation_key:'accept '+titles[0], decision:'accept' }),{ name:titles[0] });
    const duringReview = await johnny.take();
    assert.match(duringReview.view('Home').body,/Review: 1/);
    assert.match(duringReview.view('TaskDetail',titles[0]).body,/accepted awaiting chief delivery/);
    if (!duringReview.hasView('Conversation','Owner')) await johnny.open('TaskDetail','Original Owner message',titles[0]);
    const milestone = 'The invoice review passed. The FAQ is still in review.';
    await johnny.step('Conversation','send_message',p=>({ operation_key:'report-review-milestone', content:milestone,
      request_attention:false,links:[origin(p),p.ref('Conversation',titles[0],'Owner')] }),
    { name:'Owner',refs:['links[0]','links[1]'] });
    await johnny.open('Home',titles[1]);
    await johnny.step('TaskDetail','review_work',()=>({ operation_key:'accept '+titles[1], decision:'accept' }),{ name:titles[1] });
    const [opened] = await johnny.open('TaskDetail','Original Owner message',titles[1]);
    const bothReady = await johnny.take();
    assert.match(bothReady.view('Home').body,/My task signals: Deliver: 2/);
    const { ready_deliveries: readyDeliveries } = JSON.parse(opened.content);
    assert.equal(readyDeliveries.length,2);
    const addresses = new Map(readyDeliveries.map(item=>[item.title,item.delivery_for]));
    for (const title of titles) assert.equal(addresses.get(title),bothReady.ref('Conversation',title,'Owner'));

    const receipts = [];
    for (const title of [...titles].reverse()) {
      const task = roots.find(row=>row.title===title);
      const more = title === titles[1];
      const replies=await johnny.step('Conversation','send_message',p=>({ operation_key:'delivery '+title, content:results.get(title),
        request_attention:false,delivery_for:more ? addresses.get(title) : p.ref('Conversation',title,'Owner') }),
        { name:'Owner',refs:['delivery_for'],duplicate:more });
      const receipt=(await request('tasks/'+task.taskId)).task.deliveryReceipt;
      assert.ok(replies.every(reply=>reply.content.includes(receipt.receiptId)));
      receipts.push(receipt);
      const packet = await johnny.take();
      assert.equal(packet.hasView('TaskDetail',title),false);
      if (more) {
        assert.match(packet.ref('Conversation',titles[0],'Owner'), /\.ready_deliveries\[0\]$/);
        assert.match(packet.view('TaskDetail',titles[0]).body,/accepted awaiting chief delivery/);
      } else {
        const thread = packet.view('Conversation','Owner').body;
        assert.ok(thread.includes(goal.content), 'the conversation keeps the older, explicitly opened source');
        assert.doesNotMatch(thread,/## Ready for formal delivery/);
        assert.doesNotMatch(packet.view('Home').body,/My task signals:/);
      }
    }
    await johnny.finish();
    assert.equal(new Set(receipts.map(receipt=>receipt.receiptId)).size,2);
    await closeHost(host.owner);
    host = undefined;
    host = await launch(space, descriptor);
    const conversation=(await request('chief/messages')).items.filter(message=>message.seq>goal.seq);
    assert.deepEqual(conversation.filter(message=>!message.deliveredForRootTaskId).map(message=>message.content),
      [acknowledgment,arrangement,milestone]);
    const received=conversation.filter(message=>message.deliveredForRootTaskId);
    assert.deepEqual(received.map(row=>row.messageId),receipts.map(receipt=>receipt.deliveryMessageId));
    assert.deepEqual(received.map(row=>row.content),[...results.values()].reverse());
    assert.ok(received.every(row=>row.conversationId===goal.conversationId));
    assert.equal(model.actor('Sofia').seenNotes().size,0);
    t.diagnostic(JSON.stringify({ company:company.tenantId, sourceMessageId:goal.messageId,
      roots:roots.map(row=>row.taskId), receipts:receipts.map(receipt=>receipt.receiptId) }));
  } finally {
    model.stop();
    try { if (host) await closeHost(host.owner); }
    finally { await new Promise(resolve=>model.server.close(resolve)); await rm(dir,{recursive:true,force:true}); }
  }
});


test('the current desktop Host routes two personal drafts and the Owner decides only the exact second draft after reopen', {
  timeout: 65000,
}, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'aotui-personal-work-')));
  const space = join(dir, 'space'), descriptor = join(dir, 'endpoint.json');
  const model = scriptedActors({ additionalActors: ['Johnny', 'Sofia', 'Tom'] });
  const johnny = model.actor('Johnny');
  let host, stage = 'company';
  try {
    await new Promise(resolve => model.server.listen(0, '127.0.0.1', resolve));
    provisionHostSpace(space);
    host = await launch(space, descriptor);
    const { profile } = await host.api('system/model-profiles', { operationKey: 'personal-profile', providerId: 'compatible',
      modelId: 'fixture', baseURL: 'http://127.0.0.1:' + model.server.address().port + '/v1', apiKey: 'loopback-personal-company' });
    const company = await host.api('companies', {
      operationKey: 'personal-company', name: 'Personal review company', overview: 'Only synthetic invoice records.',
      modelProfileId: profile.profileId,
    });
    assert.equal(company.status,'ready');
    const request = (path, body, status) => host.api('tenants/' + company.tenantId + '/' + path, body, status);
    const { message: original } = await request('chief/messages', {
      operationKey: 'personal-request', content: 'Please verify the synthetic invoice yourself and submit it here for my review.',
    });
    const title = 'Owner reviews the invoice';
    stage = 'first draft on the original conversation';
    await johnny.demand('Owner');
    await johnny.open('Home', 'Owner');
    await johnny.step('Home','create_task',p=>({ operation_key:'personal-work', title, brief:'Check the synthetic invoice.',
      assignee:p.ref('Home','My employee reference for personal commitments'), origin_message:p.ref('Conversation','Owner message '+original.seq,'Owner') }),
    { refs: ['assignee','origin_message'] });
    await johnny.open('Home', title);
    await johnny.step('TaskDetail','submit_work',()=>({ operation_key:'personal-first-draft', result:'I confirmed eight line items.' }),{name:title});
    await johnny.finish();
    const pending = async () => (await request('chief/messages')).items.find(row=>row.draftReview?.status==='pending_review');
    const first = await pending();
    assert.equal(first?.conversationId, original.conversationId);
    const reviewPath = 'tasks/' + first.draftReview.taskId + '/review';
    const decision = (message, operationKey, choice) => ({ operationKey,
      expectedTaskRevision: message.draftReview.taskRevision, expectedReqVersion: message.draftReview.reqVersion,
      submissionId: message.draftReview.submissionId, decision: choice });

    stage = 'Owner feedback and revised draft';
    const feedback = 'Include the exact synthetic invoice number INV04.';
    await request(reviewPath,{...decision(first,'personal-revise','revise'),feedback});
    await johnny.demand(title);
    await johnny.open('Home',title);
    await johnny.open('TaskDetail','Original Owner message',title);
    assert.ok((await johnny.take()).view('Conversation','Owner').body.includes(feedback));
    await johnny.step('TaskDetail','submit_work',()=>({ operation_key:'personal-second-draft',
      result:'I confirmed eight line items on synthetic invoice INV04.' }),{name:title});
    await johnny.finish();
    const second = await pending();
    assert.equal(second?.conversationId,original.conversationId);
    assert.ok(second.seq>first.seq);
    assert.notEqual(second.draftReview.submissionId,first.draftReview.submissionId);
    const before=(await request('chief/messages')).items;
    const facts=(await request('tasks')).items;
    assert.equal(facts.length,1);
    assert.equal(facts[0].reviewer.kind,'human_owner');
    const epoch = (await request('governance/host')).hostEpoch;

    stage = 'reopen and decide the exact current draft';
    await closeHost(host.owner); host=undefined;
    host=await launch(space,descriptor);
    assert.ok((await request('governance/host')).hostEpoch>epoch);
    assert.deepEqual((await pending()).draftReview,second.draftReview);
    assert.equal((await request(reviewPath,decision(first,'stale-personal-accept','accept'),409)).error.code,'REVISION_CONFLICT');
    const accept=decision(second,'personal-accept','accept');
    const receipt=await request(reviewPath,accept);
    assert.equal(receipt.delivery.deliveryMessageId,second.messageId);
    assert.deepEqual(await request(reviewPath,accept),receipt);
    const after=(await request('chief/messages')).items;
    assert.deepEqual(after.map(row=>row.messageId),before.map(row=>row.messageId));
    assert.deepEqual(after.filter(row=>row.deliveredForRootTaskId).map(row=>row.messageId),[second.messageId]);
    assert.equal(model.actor('Sofia').seenNotes().size,0);
    assert.equal(model.actor('Tom').seenNotes().size,0);
  } catch (error) {
    t.diagnostic(stage + ' ' + model.trace.slice(-15).join(', '));
    throw error;
  } finally {
    model.stop();
    try { if (host) await closeHost(host.owner); }
    finally { await new Promise(resolve => model.server.close(resolve)); await rm(dir,{recursive:true,force:true}); }
  }
});

test('one managed request binds Office charter and Memory edits to their original Worker installations',
  {timeout:65000}, async () => {
    const dir=await realpath(await mkdtemp(join(tmpdir(),'aotui-editable-text-')));
    const space=join(dir,'space'), descriptor=join(dir,'endpoint.json');
    const model=scriptedActors({additionalActors:['Sofia','Tom']}), {chief}=model;
    let processHost, ledger;
    try {
      await new Promise(resolve=>model.server.listen(0,'127.0.0.1',resolve));
      provisionHostSpace(space);
      processHost=await launch(space,descriptor,process.env.AOTUI_DESKTOP_TEST_APP);
      const {profile}=await processHost.api('system/model-profiles',{operationKey:'editable-profile',providerId:'compatible',
        modelId:'fixture',apiKey:'loopback-editable-text',baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1'});
      const company=await processHost.api('companies',{operationKey:'editable-company',name:'Editable Text Company',
        overview:'Synthetic editable text company', employeeNames:{companyHead:'Chief'},modelProfileId:profile.profileId});
      const request=(path,body)=>processHost.api('tenants/'+company.tenantId+'/'+path,body);
      const organization=await request('organization');
      const agent=organization.employees.find(employee=>employee.isCompanyHead);
      const unit=organization.orgUnits.find(row=>row.systemRole === 'rapid_response');
      assert.ok(unit?.charterBody);
      const charterPath='organization/units/'+unit.unitId+'/charter';
      const original=await request(charterPath);
      await request('chief/messages',{operationKey:'edit-demand',content:'Review the editable text fixture.'});
      await chief.demand('Owner');
      await chief.step('Home','search',()=>({query:unit.name,entity_types:['org_unit']}));
      await chief.open('SearchResults',unit.name);
      async function call(id,name,args) {
        const packet=await chief.take();
        assert.ok(packet.wire.tools.some(tool=>tool.function.name===name),name);
        chief.release(packet,[{id,name,args}]);
        const receipt=(await chief.take()).wire.messages.find(message=>message.role==='tool'&&message.tool_call_id===id);
        assert.ok(receipt,id);
        return JSON.parse(receipt.content);
      }
      await call('open-memory','system-open_app',{installation_id:'memory'});
      const memo='A & B and a literal &amp; remain distinct.\n1: This is part of the memory.';
      await call('write-memory','memory-MemoryHome-write',{args:{content:memo,keywords:['editable-fixture'],reason:'Verify exact text'}});
      await call('search-memory','memory-MemoryHome-search',{args:{query:'editable-fixture'}});
      await call('read-memory','memory-SearchResults-read',{args:{memories:['memory.search.results[0]']},refSlots:['memories[0]']});
      const packet=await chief.take();
      const projection=packet.wire.messages.find(m=>typeof m.content==='string'&&m.content.startsWith('<aotui_projection>\n')).content;
      const blocks=[...projection.matchAll(/(?:^|\n)Line numbers shown\.\n\n@starttext(_[1-9][0-9]*)? (\S+)\n([\s\S]*?)\n@endtext\1(?=\n|$)/g)];
      const [charter, memory]=[original.body,memo].map(body=>{
        const lines=body.split('\n');
        const numbered=lines.map((line,index)=>index===lines.length-1&&!line?'':`${index+1}: ${line}`).join('\n');
        return blocks.find(block=>block[3]===numbered)?.[2];
      });
      assert.ok(charter?.startsWith('office.') && memory?.startsWith('memory.'),projection);
      const edit='system-edit_text';
      assert.equal(packet.wire.tools.filter(tool=>tool.function.name===edit).length,1);
      const proposal=original.body+'\n\nVerify the receipt after each edit.';
      chief.release(packet,[
        {id:'edit-charter',name:edit,args:{target:charter,old_text:original.body,new_text:proposal}},
        {id:'edit-memory',name:edit,args:{target:memory,old_text:'A & B',new_text:'A & C'}},
        {id:'reject-unknown-edit',name:edit,args:{target:'unknown.page.text_1',old_text:'A & B',new_text:'never'}},
      ]);
      const after=await chief.take();
      const outputs=Object.fromEntries(after.wire.messages.filter(m=>m.role==='tool'&&['edit-charter','edit-memory','reject-unknown-edit'].includes(m.tool_call_id))
        .map(m=>[m.tool_call_id,JSON.parse(m.content)]));
      assert.match(JSON.stringify(outputs['edit-charter']),/pending_review/);
      assert.match(JSON.stringify(outputs['edit-memory']),/changed/);
      assert.match(JSON.stringify(outputs['reject-unknown-edit']),/EDIT_TEXT_NOT_GRANTED/);
      const changed=await request(charterPath);
      assert.equal(changed.body,original.body);
      assert.equal(changed.charterVersion,original.charterVersion);
      assert.equal(changed.proposal.body,proposal);
      assert.match(after.wire.messages.map(m=>m.content).join('\n'),/1: A & C and a literal &amp; remain distinct\.\n2: 1: This is part of the memory\./);
      await chief.finish();
      model.stop();
      await closeHost(processHost.owner);
      processHost=undefined;
      ledger=new DatabaseSync(join(space,'host.sqlite'),{readOnly:true});
      const operations=ledger.prepare(`SELECT o.requestId, o.toolCallId, o.installationId, o.status, o.reference, w.backendRequestId
        FROM operations o LEFT JOIN workerDispatches w USING(operationId)
        WHERE o.agentId=? AND o.toolCallId IN ('edit-charter','edit-memory','reject-unknown-edit') ORDER BY o.ordinal`).all(agent.agentId);
      assert.deepEqual(operations.map(row=>[row.toolCallId,row.installationId,row.status,Boolean(row.backendRequestId)]),[
        ['edit-charter','office','succeeded',true],['edit-memory','memory','succeeded',true],
        ['reject-unknown-edit',null,'not_dispatched',false],
      ]);
      assert.equal(new Set(operations.map(row=>row.requestId)).size,1);
      assert.deepEqual(operations.slice(0,2).map(row=>JSON.parse(row.reference).target.installationId),['office','memory']);
      assert.notEqual(operations[0].backendRequestId,operations[1].backendRequestId);
    } finally {
      model.stop(); ledger?.close();
      try { if (processHost) await closeHost(processHost.owner); }
      finally { await new Promise(resolve=>model.server.close(resolve)); await rm(dir,{recursive:true,force:true}); }
    }
  });
