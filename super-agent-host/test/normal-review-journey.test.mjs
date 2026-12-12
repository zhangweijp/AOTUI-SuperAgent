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

function assertRoleContext(packet,instructions,allInstructions) {
  const wireText=role=>packet.wire.messages.filter(message=>message.role===role&&typeof message.content==='string')
    .map(message=>message.content).join('\n');
  const system=wireText('system');
  for(const needle of allInstructions) {
    assert.equal(system.split(needle).length-1,needle===instructions?1:0,packet.role+' trusted System source');
  }
  const myRole=[...wireText('user').matchAll(/<aotui_static\b([^>]*)>([\s\S]*?)<\/aotui_static>/g)]
    .filter(([,attrs])=>attrs.includes('installation_id="office"')&&attrs.includes('key="my_role"')&&attrs.includes('namespace="vstatic"'));
  assert.equal(myRole.length,1,packet.role+' current authorized MyRole');
  const body=myRole[0][2].replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&');
  assert.ok(body.includes(packet.role+' · '),packet.role+' current MyRole identity');
  assert.ok(allInstructions.every(needle=>!body.includes(needle)),packet.role+' MyRole is not a copy of trusted behavior');
}

async function launch(root, descriptor) {
  const owner = startHostProcess({ root, entry:fileURLToPath(new URL('../src/daemon.mjs',import.meta.url)),
    args:['--data-dir',root,'--descriptor',descriptor],stdio:['ignore','ignore','inherit','ipc'] });
  try {
    await bounded(new Promise((ok,no) => {
      owner.child.on('message',message => { if (message.type === 'aotui.ready') ok(); });
      owner.exited.then(() => no(Error('Host exited before ready')),no);
    }), 'product Host ready');
    const { apiUrl,token } = JSON.parse(await readFile(descriptor));
    return { owner, async api(path, body) {
      const response = await fetch(apiUrl + '/' + path,{method:body ? 'POST' : 'GET',
        headers:{'x-aotui-local-token':token,'content-type':'application/json'},...(body && {body:JSON.stringify(body)})});
      const data = await response.json();
      assert.ok(response.ok,path+' '+JSON.stringify(data)); return data;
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
      const employee=office.prepare('SELECT role,profile,agent_id agentId FROM employees WHERE tenant_id=? AND employee_id=?').get(tenant,employeeId);
      const agent=host.prepare('SELECT instructions,controlRevision,modelProfileId FROM agents WHERE tenantId=? AND agentId=?').get(tenant,agentId);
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
        departmentName:'Accounts payable',employeeNames:{chief:'Chief',router:'Router',executor:'Executor'},modelProfileId:profiles.router,
        roleModelProfileIds:{chief:profiles.chief,executor:profiles.executor}});
      assert.equal(company.status,'ready');
      const request=(path,body)=>processHost.api('tenants/'+company.tenantId+'/'+path,body);
      const detail=id=>request('tasks/'+id);
      const employees=(await request('governance/host')).agents;
      const byRole=role=>employees.find(employee=>employee.role===role);
      const chiefId=byRole('chief'),routerId=byRole('department_router'),executorId=byRole('executor');
      const chiefState=async()=>(await request('governance/host')).agents.find(e=>e.agentId===chiefId.agentId);
      const {message:goal}=await request('chief/messages',{operationKey:'goal',content:businessGoal()});

      stage='original human request and delegated tasks';
      await chief.demand('Owner');
      const chiefWire=await chief.take();
      const [openedOwner]=await chief.open('Home','Owner');
      const [created]=await chief.step('Home','create_task',p=>({operation_key:'normal-root',title:rootTitle,
        brief:'Provide an independent payment recommendation.\n'+visibleMaterials(p,'Conversation','Owner'),
        assignee:p.ref('Home','Router'),origin_message:p.ref('Conversation','Owner message '+goal.seq,'Owner')}),{refs:['assignee','origin_message']});
      await chief.finish();
      await router.demand(rootTitle);
      const routerWire=await router.take();
      assert.match(routerWire.view('Home').body,/My task signals: Submit: 1/);
      const [openedDepartmentWork]=await router.open('Home',rootTitle);
      await router.step('Home','create_task',p=>({operation_key:'normal-child',title:childTitle,
        brief:'Check the following authorized purchase and receiving records.\n'+visibleMaterials(p,'TaskDetail',rootTitle),
        assignee:p.ref('Home','Executor'),parent_task:p.ref('Home',rootTitle)}),{refs:['assignee','parent_task']});
      await router.finish();
      const tasks=(await request('tasks')).items;
      const rootId=tasks.find(x=>x.title===rootTitle).taskId,childId=tasks.find(x=>x.title===childTitle).taskId;
      assert.deepEqual((await detail(rootId)).task.originMessageRef,{conversationId:goal.conversationId,messageId:goal.messageId});
      assert.equal((await detail(childId)).task.parentId,rootId);

      stage='employee submission, reviewer feedback and revised submission';
      await executor.demand(childTitle);
      const executorWire=await executor.take();
      assert.doesNotMatch(executorWire.view('Home').body,/My task signals:/);
      assert.doesNotMatch(actionRow(executorWire,childTitle),/Your revision:|Your review:|formal delivery requires attention/);
      const [openedEmployeeWork]=await executor.open('Home',childTitle);
      visibleMaterials(await executor.take(),'TaskDetail',childTitle);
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
      assert.equal(cold.operationalControl.controlRevision,chiefId.operationalControl.controlRevision);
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
      assert.equal((await chiefState()).operationalControl.controlRevision,chiefId.operationalControl.controlRevision);
      const fresh=[...new Set(wire.noteIds.filter(id=>!seenBeforeSubmission.has(id)))];
      assert.equal(fresh.length,1,'expected one new Office request in the waking Chief input');
      assert.match(actionRow(wire,rootTitle),/Your review: submission v1 by Router/);
      assert.match(wire.view('Home').body,/My task signals: Review: 1/);
      assert.doesNotMatch(actionRow(wire,rootTitle),/formal delivery requires attention/);
      const [opened]=await chief.open('Home',rootTitle);

      stage='Chief reviews the shown department submission and delivers in the original conversation';
      const shown=(await chief.take()).view('TaskDetail',rootTitle);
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
      const delivered=await chief.step('Conversation','send_message',p=>({operation_key:'formal-delivery',content:deliveredContent,request_attention:false,
        delivery_for:p.ref('SearchResults','Open verified target')}),{name:'Owner',refs:['delivery_for'],duplicate:true});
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
        assert.equal(score.status,'PASS',JSON.stringify(score.checks.filter(c=>!c.pass)));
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
        assert.equal(employee.role,identity.role);
        assert.equal(employee.agentId,identity.agentId);
        assert.equal(employee.profile,'');
        const input=ledger.acceptedInput(ledger.dispatch(identity.agentId,tool.tool_call_id).requestId);
        assert.equal(agent.modelProfileId,profiles[slot],slot+' durable agent binding');
        assertModelRoute(slot,packet,input);
        assert.equal(agent.controlRevision,identity.operationalControl.controlRevision);
        return {packet,instructions:agent.instructions.trim()};
      });
      const allInstructions=firstRolePackets.map(row=>row.instructions);
      assert.ok(allInstructions.every(Boolean));
      assert.equal(new Set(allInstructions).size,3);
      for(const {packet,instructions} of firstRolePackets) assertRoleContext(packet,instructions,allInstructions);
      assertRoleContext(wire,firstRolePackets[0].instructions,allInstructions);
      const previous=ledger.dispatch(chiefId.agentId,created.tool_call_id);
      const released=ledger.release(previous.resourceRunId);
      assert.equal(released?.status,'released'); assert.equal(released?.reason,'close_released');
      const submit=ledger.dispatch(routerId.agentId,submitted.tool_call_id);
      assert.equal(submit.publicToolName,'office-TaskDetail-submit_work');
      const notifications=ledger.notifications(company.tenantId,chiefId.employeeId,rootId);
      assert.equal(notifications.length,1);
      const [origin]=notifications;
      assert.equal(origin.requestId,fresh[0]);
      assert.equal(origin.grantId,previous.grantId); assert.equal(origin.incarnationId,previous.incarnationId);
      assert.ok(origin.createdAt>=released.releasedAtMs);
      assert.ok(origin.createdAt>=submit.armedAt && origin.createdAt<=submit.settledAt,'Outbox must belong to this actual department write');
      assert.ok(origin.acceptedAt>=origin.createdAt && origin.handedOffAt>=origin.acceptedAt);
      const waking=ledger.dispatch(chiefId.agentId,opened.tool_call_id);
      const member=ledger.member(chiefId.agentId,origin);
      assert.equal(member?.status,'HandedOff'); assert.equal(member?.covered,1); assert.equal(member?.requestStatus,'accepted');
      assert.equal(member.modelRequestId,waking.requestId); assert.equal(member.inputDigest,wire.inputDigest); assert.equal(member.inputBytes,wire.inputBytes);
      assertModelRoute('chief',wire,ledger.acceptedInput(waking.requestId));
      assert.notEqual(waking.instanceId,previous.instanceId); assert.notEqual(waking.resourceRunId,previous.resourceRunId);
      assert.equal(waking.incarnationId,previous.incarnationId); assert.equal(waking.grantId,previous.grantId);
      assert.equal(ledger.dispatch(chiefId.agentId,review.tool_call_id).instanceId,waking.instanceId);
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
