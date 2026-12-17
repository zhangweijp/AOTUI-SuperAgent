import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { acceptedNotices, bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { addReviewer, createReviewDepartment } from './fixtures/office-company.mjs';

async function until(read, condition, label, ms) {
  const deadline=Date.now()+ms;
  do {
    const value=await read();
    if(condition(value)) return value;
    await delay(100);
  } while(Date.now()<deadline);
  assert.fail(label);
}

test('private Channel creation, cold mentions, and a Router-led advisory review preserve service boundaries', {timeout:120000}, async t=>{
  const parent=await realpath(await mkdtemp(join(tmpdir(),'aotui-private-channel-')));
  const root=join(parent,'space'),descriptor=join(parent,'endpoint.json'),channelPath=join(parent,'private.json');
  const launch=fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url));
  const model=scriptedActors({additionalActors:['Alternate Router']}),{chief,router,executor}=model;
  const alternate=model.actor('Alternate Router');
  model.server.listen(0,'127.0.0.1');
  await once(model.server,'listening');
  let host,exited,api,officeDb,diagnostic='',phase='legacy startup';
  async function start(...flags) {
    host=spawn(process.execPath,[launch,'--data-dir',root,'--descriptor',descriptor,...flags],{stdio:['ignore','pipe','pipe']});
    host.stderr.on('data',bytes=>{diagnostic=(diagnostic+bytes).slice(-10000);});
    exited=once(host,'exit');
    await Promise.race([once(host.stdout,'data',{signal:AbortSignal.timeout(10000)}),exited.then(([code])=>{
      throw Error('Host exited before readiness: '+code+' '+diagnostic);
    })]);
    const {apiUrl,token}=JSON.parse(await readFile(descriptor));
    api=async(path,body)=>{
      const response=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',headers:{
        'content-type':'application/json','x-aotui-local-token':token,
      },...(body&&{body:JSON.stringify(body)})});
      const result=await response.json();
      assert.ok(response.ok,JSON.stringify(result));
      return result;
    };
  }
  async function close() {
    if(!host) return;
    const stopping=host,death=exited;
    host=undefined;
    stopping.kill('SIGTERM');
    const [code]=await bounded(death,'private-channel Host exit',16000).catch(async error=>{
      stopping.kill('SIGKILL');await death;throw error;
    });
    assert.equal(code,0,diagnostic);
  }

  try {
    await start();
    const {profile}=await api('system/model-profiles',{operationKey:'model',providerId:'compatible',modelId:'fixture',
      baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1',apiKey:'channel-loopback-only'});
    const company=await api('companies',{operationKey:'company',name:'Channel test company',overview:'Synthetic records only',
      modelProfileId:profile.profileId,employeeNames:{companyHead:'Chief'}});
    assert.equal(company.status,'ready');
    const call=(path,body)=>api('tenants/'+company.tenantId+'/'+path,body);
    const { employees } = await call('organization');
    const chiefStaff = employees.find(employee=>employee.isCompanyHead);
    const sourceDepartment = await createReviewDepartment(call, { operationKey:'first-department',name:'Invoice Review',
      headName:'Router',modelProfileId:profile.profileId });
    const executorStaff = await addReviewer(call, { operationKey:'first-department-executor', name:'Executor',
      unitId:sourceDepartment.unitId,modelProfileId:profile.profileId });
    const other=await createReviewDepartment(call, { operationKey:'second-department',name:'Other Department',
      headName:'Alternate Router',modelProfileId:profile.profileId });
    const aide=await addReviewer(call, { operationKey:'second-department-executor',name:'Verification Aide',
      unitId:other.unitId,modelProfileId:profile.profileId });
    const title='Private invoice review',subTitle=title+' · Thread',channelId='invoice-channel';
    const {message:baselineOwner}=await call('chief/messages',{operationKey:'baseline-owner',
      content:'Check availability in the default installation.'});
    await chief.demand('Owner');
    assert.ok(!(await chief.take()).wire.tools.some(tool=>tool.function.name==='office-Home-create_private_channel'));
    await chief.finish();
    await until(()=>call('chief/messages'),reply=>reply.items.some(message=>message.messageId===baselineOwner.messageId&&
      message.dispatchState==='handoff_completed'),'baseline Owner handoff did not complete before restart',5000);
    await close();
    await writeFile(channelPath,JSON.stringify([{tenantId:company.tenantId,channelId,title,purpose:'Only current reviewers.',
      members:[sourceDepartment,executorStaff].map(row=>({employeeId:row.employeeId,readFromSeq:1}))}]),{mode:0o600});
    await start('--office-channels',channelPath);

    officeDb=new DatabaseSync(join(root,'office.sqlite'),{readOnly:true});
    officeDb.exec('PRAGMA busy_timeout=3000');
    const executorId=executorStaff.employeeId;
    const executorState=async()=>(await call('governance/host')).agents.find(row=>row.agentId===executorStaff.agentId);
    const workers=()=>officeDb.prepare('SELECT binding_id,released_at FROM worker_launches WHERE employee_id=?').all(executorId);
    const posts=()=>officeDb.prepare(`SELECT m.message_id,m.conversation_id,m.content,c.kind
      FROM messages m JOIN conversations c ON c.tenant_id=m.tenant_id AND c.conversation_id=m.conversation_id
      WHERE c.conversation_id=? OR c.channel_id=?`).all(channelId,channelId);
    const notices=()=>officeDb.prepare(`SELECT o.*,m.content FROM outbox o
      JOIN messages m ON m.tenant_id=o.tenant_id AND m.message_id=o.subject_id
      JOIN conversations c ON c.tenant_id=m.tenant_id AND c.conversation_id=m.conversation_id
      WHERE o.subject_type='message' AND (c.conversation_id=? OR c.channel_id=?)`).all(channelId,channelId);
    const newTitle='Private department kickoff',workersFor=id=>officeDb.prepare('SELECT binding_id FROM worker_launches WHERE employee_id=?').all(id);
    const workCounts=()=>officeDb.prepare(`SELECT (SELECT count(*) FROM tasks) AS tasks,
      (SELECT count(*) FROM outbox WHERE employee_id IN (?,?)) AS routed`).get(sourceDepartment.employeeId,other.employeeId);
    const inspectNewRoom=async actor=>{
      assert.ok(!(await actor.take()).wire.tools.some(tool=>tool.function.name==='office-Home-create_private_channel'));
      await actor.step('Home','search',()=>({query:newTitle,entity_types:['channel'],scope:'all'}));
      await actor.open('SearchResults',newTitle);
      assert.match((await actor.take()).view('Conversation',newTitle).body,/0\/0 messages shown/);
    };

    phase='Chief creates a new empty room; neither Router is woken by creation';
    await call('chief/messages',{operationKey:'new-private-room',content:'Open a private coordination room with the two current department supervisors.'});
    await chief.demand('Owner');
    const noAssignedWork=workCounts();
    const receipts=await chief.step('Home','create_private_channel',p=>({title:newTitle,operation_key:'new-collaboration',
      members:[p.ref('Home','Router'),p.ref('Home','Alternate Router')]}),{refs:['members[0]','members[1]'],duplicate:true});
    assert.equal(receipts[0].content,receipts[1].content);
    const rooms=officeDb.prepare("SELECT conversation_id,last_seq,purpose FROM conversations WHERE kind='channel' AND title=?").all(newTitle);
    assert.equal(rooms.length,1);
    const [opened]=rooms;
    assert.ok(String(receipts[0].content).includes(opened.conversation_id));
    assert.equal(opened.last_seq,0);
    assert.equal(opened.purpose,'');
    const readers=officeDb.prepare('SELECT employee_id,read_from_seq FROM channel_members WHERE channel_id=?').all(opened.conversation_id);
    assert.equal(readers.length,3);
    assert.ok(readers.every(row=>row.read_from_seq===1));
    assert.deepEqual(new Set(readers.map(row=>row.employee_id)),new Set([chiefStaff.employeeId,sourceDepartment.employeeId,other.employeeId]));
    assert.deepEqual(workCounts(),noAssignedWork);
    assert.deepEqual(workersFor(sourceDepartment.employeeId),[]);
    assert.deepEqual(workersFor(other.employeeId),[]);
    await chief.step('Home','search',()=>({operation_key:'new-collaboration'}));
    await chief.open('SearchResults','Open verified target');
    assert.match((await chief.take()).view('Conversation',newTitle).body,/0\/0 messages shown/);
    const alternateWork='Check the unrelated archive inventory';
    await chief.step('Home','create_task',p=>({operation_key:'alternate-work',title:alternateWork,brief:'Count the stored binders. No purchasing authority is needed.',
      internal_only:true,assignee:p.ref('Home','Alternate Router')}),{refs:['assignee']});
    await chief.finish();
    await alternate.demand(alternateWork);
    await inspectNewRoom(alternate);
    await alternate.finish();

    const startRouter=async (key,title)=>{
      await call('chief/messages',{operationKey:'owner-'+key,content:'Check the authorized synthetic invoice.'});
      await chief.demand('Owner');
      await chief.step('Home','search',()=>({query:'marker',entity_types:['channel','thread','message'],scope:'all'}));
      const denied=await chief.take();
      assert.match(denied.view('SearchResults').body,/Search results \(0\/0\)/);
      assert.doesNotMatch(JSON.stringify(denied.wire),/root marker 173|reply marker 288|Thread mention 541/);
      await chief.step('Home','create_task',p=>({operation_key:key,title,brief:'Use only the approved invoice.',
        internal_only:true,assignee:p.ref('Home','Router')}),{refs:['assignee']});
      await chief.finish();
      await router.demand(title);
    };
    const mention=(key,content,name)=>router.step('Conversation','send_message',p=>({operation_key:key,content,
      request_attention:true,mentions:[p.ref('Home','Executor')]}),{name,refs:['mentions[0]']});

    phase='normal Channel root and first native Thread reply do not wake a cold member';
    await startRouter('work','Review approved invoice');
    await inspectNewRoom(router);
    await router.step('Home','search',()=>({query:title,entity_types:['channel'],scope:'all'}));
    await router.open('SearchResults',title);
    await router.step('Conversation','send_message',p=>({operation_key:'private-root',content:'Authorized root marker 173.',
      request_attention:false,mentions:[p.ref('Home','Executor')]}),{name:title,refs:['mentions[0]']});
    assert.match((await router.take()).view('Conversation',title).body,/Authorized root marker 173\./);
    await router.open('Conversation','Open thread',title);
    const zero=(await router.take()).view('Conversation',subTitle).body;
    assert.match(zero,/Authorized root marker 173/);
    assert.match(zero,/0\/0 messages shown/);
    assert.match(zero,/^Subscribed$/m);
    await router.step('Conversation','send_message',p=>({operation_key:'normal-reply',content:'First reply marker 288.',
      request_attention:false,mentions:[p.ref('Home','Executor')]}),{name:subTitle,refs:['mentions[0]']});
    assert.match((await router.take()).view('Conversation',subTitle).body,/First reply marker 288/);
    assert.doesNotMatch((await router.take()).view('Conversation',title).body,/First reply marker 288/);
    assert.deepEqual(notices(),[]);
    assert.deepEqual(workers(),[]);
    assert.equal((await executorState()).activity.hostStatus.primary,'Dormant');

    phase='first-ever cold @ with actual original Thread source';
    const firstBody='Authorized Thread mention 541.', secondBody='Authorized Channel mention 960.';
    await mention('attention-thread',firstBody,subTitle);
    await router.finish();
    const first=await executor.demand('Mention in '+subTitle);
    const input=await executor.take();
    assert.deepEqual([...new Set(input.noteIds)],[first]);
    assert.ok(input.view('Home').body.includes(firstBody));
    await executor.open('Home','Mention in '+subTitle);
    const authorized=(await executor.take()).view('Conversation',subTitle).body;
    for(const source of ['Authorized root marker 173.','First reply marker 288.',firstBody]) assert.ok(authorized.includes(source));
    await executor.step('Conversation','set_subscription',()=>({subscribed:true}),{name:subTitle});
    await executor.step('Conversation','mark_read',()=>({}),{name:subTitle});
    await executor.finish();
    const [firstNotice]=await until(notices,rows=>rows.length===1&&rows[0].handed_off_at,'first Home proof not handed off',4000);
    assert.ok(input.notes.some(note=>note.includes('New mention from Router in a private thread.')));
    assert.ok(input.notes.every(note=>!note.includes(firstBody)));
    assert.ok(!JSON.stringify(input.wire).includes(firstNotice.request_id));
    assert.equal(firstNotice.content,firstBody);
    assert.equal(firstNotice.employee_id,executorId);
    assert.ok(firstNotice.accepted_at);

    phase='actual idle release with durable Office binding close';
    await until(executorState,row=>row.activity.hostStatus.primary==='Dormant'&&row.lastCloseReport?.resourcesReleased,
      'Executor did not genuinely idle-close',39000);
    const [closed]=await until(workers,rows=>rows.length===1&&Number.isSafeInteger(rows[0].released_at),
      'Office did not record the original Worker release',3000);
    assert.equal(notices().length,1);
    const before=executor.seenNotes();

    phase='second genuine cold wake and original Channel source after release';
    await startRouter('follow-up','Review the second approved invoice');
    await router.step('Home','search',()=>({query:title,entity_types:['channel'],scope:'all'}));
    await router.open('SearchResults',title);
    await mention('attention-channel',secondBody,title);
    await router.finish();
    const second=await executor.demand('Mention in '+title,before);
    assert.notEqual(second,first);
    const recreated=await executor.take();
    assert.deepEqual([...new Set(recreated.noteIds.filter(value=>!before.has(value)))],[second]);
    assert.ok(recreated.view('Home').body.includes(secondBody));
    assert.doesNotMatch(recreated.view('Home').body,/Thread mention 541/);
    await executor.open('Home','Mention in '+title);
    const channel=(await executor.take()).view('Conversation',title).body;
    assert.ok(channel.includes(secondBody));
    assert.doesNotMatch(channel,/Thread mention 541|First reply marker 288/);
    await executor.finish();
    const all=await until(notices,rows=>rows.length===2&&rows.every(row=>row.handed_off_at),
      'both original Home proofs not handed off',4000);
    assert.equal(new Set(all.map(row=>row.request_id)).size,2);
    assert.ok(all.some(row=>row.request_id===firstNotice.request_id));
    assert.ok(all.every(row=>row.employee_id===executorId&&row.grant_id===firstNotice.grant_id&&row.accepted_at));
    const secondNotice=all.find(row=>row.request_id!==firstNotice.request_id);
    assert.equal(secondNotice.content,secondBody);
    assert.ok(recreated.notes.some(note=>note.includes('New mention from Router in a private channel.')));
    assert.ok(recreated.notes.every(note=>!note.includes(secondBody)));
    assert.ok(!JSON.stringify(recreated.wire).includes(secondNotice.request_id));
    assert.equal(workers().length,2);
    assert.ok(workers().some(row=>row.binding_id!==closed.binding_id&&row.released_at===null));

    phase='only the primary Router receives the new Owner-origin formal assignment';
    const coordTitle='Decide payment on INV-C17', coordThread=newTitle+' · Thread';
    const approved='PO-C17 and GR-C17 agree on 40 units at USD 30. Supplier invoice INV-C17 bills 44 units at USD 30.';
    const ownerPrivate='Owner-only negotiation memo CN731.';
    const internalPrivate='Independent department private working note Q295.';
    const proposal='Please independently verify the purchase vs receiving variance on the approved task; advice only, no reassignment.';
    const expert='PO-C17=40 and GR-C17=40: receiving matches the order. The supplier billed 4 extra units on INV-C17, an excess of USD 120.';
    const combined='Pay USD 1,200 on INV-C17 and hold USD 120 of supplier overbilling. PO-C17 and GR-C17 agree on 40 units; no warehouse discrepancy.';
    const {message:ownerGoal}=await call('chief/messages',{operationKey:'coord-owner',content:approved+' '+ownerPrivate+' Decide payment.'});
    const getTask=id=>call('tasks/'+id);
    const taskId=title=>officeDb.prepare('SELECT task_id FROM tasks WHERE tenant_id=? AND title=?').get(company.tenantId,title).task_id;
    const ref=(entity_type,id)=>({entity_type,id});
    const open=(actor,target,error)=>actor.step('Home','open_detail',()=>({target}),{error});
    const searchEmployee=(actor,query)=>actor.step('Home','search',()=>({query,entity_types:['employee']}));
    const findMessage=content=>officeDb.prepare('SELECT message_id,conversation_id,author,links FROM messages WHERE tenant_id=? AND content=?')
      .get(company.tenantId,content);
    const tasksBefore=workCounts().tasks;
    const unrelatedId=taskId(alternateWork);
    const unrelatedBefore=await getTask(unrelatedId);
    assert.equal(unrelatedBefore.task.status,'assigned');
    await chief.demand('Owner');
    await chief.open('Home','Owner');
    assert.ok((await chief.take()).view('Conversation','Owner').body.includes(ownerPrivate));
    await chief.step('Home','create_task',p=>({operation_key:'coord-root',title:coordTitle,
      brief:approved+' Own the payment recommendation. Coordinate independent purchasing advice with Alternate Router; only Chief may approve exceptions.',
      assignee:p.ref('Home','Router'),origin_message:p.ref('Conversation','Owner message '+ownerGoal.seq,'Owner')}),{refs:['assignee','origin_message']});
    await chief.finish();
    const coordId=taskId(coordTitle),coordRef=ref('task',coordId);
    const originalAssignment=await getTask(coordId);
    assert.equal(workCounts().tasks,tasksBefore+1);
    assert.deepEqual(originalAssignment.task.originMessageRef,{conversationId:ownerGoal.conversationId,messageId:ownerGoal.messageId});
    assert.equal(originalAssignment.task.assignee.employeeId,sourceDepartment.employeeId);
    assert.equal(originalAssignment.task.reviewer.employeeId,chiefStaff.employeeId);
    await router.demand(coordTitle);
    await open(router,ref('message',ownerGoal.messageId),'NOT_FOUND');
    await open(router,ref('task',unrelatedId));
    const forbidden=(await router.take()),edit='office-TaskDetail-update_requirements',denial='coord-cross-department-edit';
    assert.ok(!forbidden.wire.tools.some(tool=>tool.function.name===edit));
    router.release(forbidden,[{id:denial,name:edit,args:{view_id:forbidden.view('TaskDetail',alternateWork).view_id,refSlots:[],
      args:{operation_key:denial,brief:'Unauthorized replacement',reason:'Incorrectly assuming other department authority.'}}}]);
    const refusal=(await router.take()).wire.messages.find(row=>row.role==='tool'&&row.tool_call_id===denial);
    assert.match(JSON.stringify(refusal?.content),/E_TOOL_NOT_FOUND/);
    assert.deepEqual({...await getTask(unrelatedId),asOf:unrelatedBefore.asOf},unrelatedBefore);
    await searchEmployee(router,'Verification Aide');
    await router.step('Home','create_task',p=>({operation_key:'coord-cross-dept-child',title:'Unauthorized child',brief:'No authority in that department.',
      parent_task:p.ref('Home',coordTitle),assignee:p.ref('SearchResults','Verification Aide')}),
    {refs:['parent_task','assignee'],error:'NOT_FOUND'});
    assert.equal(workCounts().tasks,tasksBefore+1);

    phase='the assigned Router initiates a targeted advisory thread and unrelated work advances';
    await router.step('Home','search',()=>({query:newTitle,entity_types:['channel']}));
    await router.open('SearchResults',newTitle);
    await searchEmployee(router,'Alternate Router');
    await router.step('Conversation','send_message',p=>({operation_key:'coord-proposal',content:proposal,request_attention:true,
      mentions:[p.ref('SearchResults','Alternate Router')],links:[p.ref('Home',coordTitle)]}),{name:newTitle,refs:['mentions[0]','links[0]']});
    const ask=findMessage(proposal);
    assert.equal(ask.author,'employee:'+sourceDepartment.employeeId);
    assert.deepEqual(JSON.parse(ask.links),[coordRef]);
    await router.finish();
    await alternate.demand('Mention in '+newTitle);
    const expertPacket=await alternate.take();
    assert.ok(!JSON.stringify(expertPacket.wire).includes(ownerPrivate));
    await alternate.open('Home','Mention in '+newTitle);
    assert.ok((await alternate.take()).view('Conversation',newTitle).body.includes(proposal));
    await alternate.open('Conversation','Evidence link 1',newTitle);
    const currentBrief=(await alternate.take()).view('TaskDetail',coordTitle).body;
    assert.ok(currentBrief.includes(approved)&&!currentBrief.includes('Original Owner message'));
    await open(alternate,ref('message',ownerGoal.messageId),'NOT_FOUND');
    await alternate.open('Home','Verification Aide');
    await alternate.step('OrganizationDetail','open_dm',()=>({}),{name:'Verification Aide'});
    await alternate.step('Conversation','send_message',()=>({operation_key:'coord-private-aide',content:internalPrivate,request_attention:false}),
      {name:'Verification Aide'});
    assert.equal(findMessage(internalPrivate).author,'employee:'+other.employeeId);
    assert.deepEqual(workersFor(aide.employeeId),[]);

    await alternate.open('Home',alternateWork);
    await alternate.step('TaskDetail','submit_work',()=>({operation_key:'independent-archive-result',result:'Counted 12 archive binders.'}),
      {name:alternateWork});
    await chief.demand(alternateWork);
    await chief.open('Home',alternateWork);
    assert.ok((await chief.take()).view('TaskDetail',alternateWork).body.includes('Counted 12 archive binders.'));
    await chief.step('TaskDetail','review_work',()=>({operation_key:'independent-archive-approve',decision:'accept'}),{name:alternateWork});
    await chief.finish();
    assert.equal((await getTask(unrelatedId)).task.status,'accepted');
    assert.equal((await getTask(coordId)).task.status,'assigned');
    assert.equal((await getTask(unrelatedId)).task.deliveryReceipt,null);

    phase='the advisor replies independently; the primary documents the evidence and Chief returns one formal result';
    await alternate.open('Conversation','Open thread',newTitle);
    await searchEmployee(alternate,'Router');
    await alternate.step('Conversation','send_message',p=>({operation_key:'coord-advice',content:expert,request_attention:true,
      mentions:[p.ref('SearchResults','Router')]}),{name:coordThread,refs:['mentions[0]']});
    await alternate.finish();
    const answer=findMessage(expert);
    assert.equal(answer.author,'employee:'+other.employeeId);
    const parent=officeDb.prepare("SELECT root_message_id FROM conversations WHERE conversation_id=? AND kind='thread'").get(answer.conversation_id);
    assert.equal(parent.root_message_id,ask.message_id);
    await router.demand('Mention in '+coordThread);
    const answerPacket=await router.take();
    assert.ok(!JSON.stringify(answerPacket.wire).includes(internalPrivate));
    // The mention belongs to this adopted Home. A later Home may already acknowledge its handoff.
    await router.open('Home','Mention in '+coordThread);
    const evidence=(await router.take()).view('Conversation',coordThread).body;
    assert.ok(evidence.includes(proposal)&&evidence.includes(expert));
    await open(router,ref('message',findMessage(internalPrivate).message_id),'NOT_FOUND');
    const afterDenial=await router.take();
    assert.ok(!JSON.stringify(afterDenial.wire).includes(internalPrivate));
    assert.ok(afterDenial.view('Conversation',coordThread).body.includes(expert));
    await router.open('Home',coordTitle);
    await router.step('TaskDetail','submit_work',p=>({operation_key:'coord-combined',result:combined,
      links:[p.ref('Conversation','Message 1',coordThread)]}),{name:coordTitle,refs:['links[0]']});
    await router.finish();
    await chief.demand(coordTitle);
    await chief.open('Home',coordTitle);
    assert.ok((await chief.take()).view('TaskDetail',coordTitle).body.includes(combined));
    await chief.open('TaskDetail','Evidence 1',coordTitle);
    assert.ok((await chief.take()).view('Conversation',coordThread).body.includes(expert));
    await chief.step('TaskDetail','review_work',()=>({operation_key:'coord-approve',decision:'accept'}),{name:coordTitle});
    await chief.open('TaskDetail','Original Owner message',coordTitle);
    await chief.deliverAndReplay(coordTitle,p=>({operation_key:'coord-delivery',content:combined,request_attention:false,
      delivery_for:p.ref('TaskDetail','this root task',coordTitle)}));
    await chief.finish();
    const complete=await getTask(coordId),delivery=complete.task.deliveryReceipt;
    assert.equal(complete.task.status,'accepted');
    assert.equal(complete.task.assignee.employeeId,sourceDepartment.employeeId);
    assert.deepEqual(complete.submissions.map(row=>[row.submitter.employeeId,row.evidenceLinks]),[[sourceDepartment.employeeId,[]]]);
    const privateEvidence=officeDb.prepare('SELECT links FROM submissions WHERE tenant_id=? AND task_id=?').get(company.tenantId,coordId);
    assert.deepEqual(JSON.parse(privateEvidence.links),[ref('message',answer.message_id)]);
    const actualDelivery=(await call('chief/messages')).items.filter(message=>message.deliveredForRootTaskId===coordId);
    assert.deepEqual(actualDelivery.map(message=>[message.messageId,message.conversationId,message.content]),
      [[delivery.deliveryMessageId,ownerGoal.conversationId,combined]]);
    assert.equal(workCounts().tasks,tasksBefore+1);
    const peerOutbox=()=>officeDb.prepare("SELECT * FROM outbox WHERE subject_type='message' AND subject_id IN (?,?) ORDER BY subject_id")
      .all(ask.message_id,answer.message_id);
    const coordination=await until(peerOutbox,rows=>rows.length===2&&rows.every(row=>row.handed_off_at),
      'both independent targeted channel sources must be handed off',5000);
    assert.deepEqual(new Map(coordination.map(row=>[row.subject_id,row.employee_id])),new Map([
      [ask.message_id,other.employeeId],[answer.message_id,sourceDepartment.employeeId],
    ]));
    assert.deepEqual(workersFor(aide.employeeId),[]);

    phase='durable original sources, no implicit wake and unique Thread per root';
    await close();
    assert.equal(officeDb.prepare('PRAGMA user_version').get().user_version,21);
    assert.deepEqual(officeDb.prepare('PRAGMA foreign_key_check').all(),[]);
    const entries=posts(), roots=entries.filter(row=>row.kind==='channel'), replies=entries.filter(row=>row.kind==='thread');
    const threads=officeDb.prepare("SELECT conversation_id,root_message_id FROM conversations WHERE kind='thread' AND channel_id=?").all(channelId);
    assert.equal(roots.length,2);
    assert.equal(replies.length,2);
    assert.deepEqual(new Set(threads.map(row=>row.root_message_id)),new Set(roots.map(row=>row.message_id)));
    assert.equal(threads.length,2);
    assert.equal(new Set(replies.map(row=>row.conversation_id)).size,1);
    assert.deepEqual(new Set(all.map(row=>row.subject_id)),new Set(entries.filter(row=>[firstBody,secondBody].includes(row.content)).map(row=>row.message_id)));
    const following=officeDb.prepare("SELECT principal FROM read_states WHERE conversation_id=? AND follow_state='following'")
      .all(replies[0].conversation_id);
    assert.deepEqual(new Set(following.map(row=>row.principal)),
      new Set([sourceDepartment.employeeId,executorId].map(id=>'employee:'+id)));
    const durable=new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
    try {
      const originals=[firstNotice,secondNotice,coordination.find(row=>row.subject_id===ask.message_id),
        coordination.find(row=>row.subject_id===answer.message_id)];
      for(const [index,packet] of [input,recreated,expertPacket,answerPacket].entries())
        assert.ok(acceptedNotices(durable,packet).some(row=>row.requestId===originals[index].request_id));
      const rows=durable.prepare('SELECT requestId,status,grantId FROM attention WHERE requestId IN (?,?,?,?)')
        .all(...originals.map(row=>row.request_id));
      assert.deepEqual(new Map(rows.map(row=>[row.requestId,[row.status,row.grantId]])),
        new Map([...all,...coordination].map(row=>[row.request_id,['HandedOff',row.grant_id]])));
    } finally {durable.close();}
  } catch(error) {
    t.diagnostic(phase+' trace '+JSON.stringify(model.trace)+' '+diagnostic);
    throw error;
  } finally {
    officeDb?.close();
    model.stop();
    try {await close();} finally {
      await new Promise(resolve=>model.server.close(resolve));
      await rm(parent,{recursive:true,force:true});
    }
  }
});
