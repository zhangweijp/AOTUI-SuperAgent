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
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';

async function until(read, condition, label, ms) {
  const deadline=Date.now()+ms;
  do {
    const value=await read();
    if(condition(value)) return value;
    await delay(100);
  } while(Date.now()<deadline);
  assert.fail(label);
}

test('the Chief creates an empty private Channel without waking its members; explicit Channel and Thread mentions wake one cold member', {timeout:90000}, async t=>{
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
      modelProfileId:profile.profileId,employeeNames:{chief:'Chief',router:'Router',executor:'Executor'}});
    assert.equal(company.status,'ready');
    const call=(path,body)=>api('tenants/'+company.tenantId+'/'+path,body);
    const {chief:chiefStaff,departments:[dept]}=await call('organization');
    const other=await call('organization/departments',{operationKey:'second-department',name:'Other Department',
      routerName:'Alternate Router',modelProfileId:profile.profileId});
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
      members:[dept.router,...dept.executors].map(row=>({employeeId:row.employeeId,readFromSeq:1}))}]),{mode:0o600});
    await start('--office-channels',channelPath);

    officeDb=new DatabaseSync(join(root,'office.sqlite'),{readOnly:true});
    officeDb.exec('PRAGMA busy_timeout=3000');
    const executorId=dept.executors[0].employeeId;
    const executorState=async()=>(await call('governance/host')).agents.find(row=>row.role==='executor');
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
      (SELECT count(*) FROM outbox WHERE employee_id IN (?,?)) AS routed`).get(dept.router.employeeId,other.employeeId);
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
    assert.deepEqual(new Set(readers.map(row=>row.employee_id)),new Set([chiefStaff.employeeId,dept.router.employeeId,other.employeeId]));
    assert.deepEqual(workCounts(),noAssignedWork);
    assert.deepEqual(workersFor(dept.router.employeeId),[]);
    assert.deepEqual(workersFor(other.employeeId),[]);
    await chief.step('Home','search',()=>({operation_key:'new-collaboration'}));
    await chief.open('SearchResults','Open verified target');
    assert.match((await chief.take()).view('Conversation',newTitle).body,/0\/0 messages shown/);
    const alternateWork='Review the private coordination scope';
    await chief.step('Home','create_task',p=>({operation_key:'alternate-work',title:alternateWork,brief:'Inspect the empty private coordination room.',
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
    await router.step('Conversation','send_message',()=>({operation_key:'private-root',content:'Authorized root marker 173.',
      request_attention:false}),{name:title});
    assert.match((await router.take()).view('Conversation',title).body,/Authorized root marker 173\./);
    await router.open('Conversation','Open thread',title);
    const zero=(await router.take()).view('Conversation',subTitle).body;
    assert.match(zero,/Authorized root marker 173/);
    assert.match(zero,/0\/0 messages shown/);
    assert.match(zero,/Not subscribed/);
    await router.step('Conversation','send_message',()=>({operation_key:'normal-reply',content:'First reply marker 288.',
      request_attention:false,mentions:[]}),{name:subTitle});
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
    await executor.finish();
    const [firstNotice]=await until(notices,rows=>rows.length===1&&rows[0].handed_off_at,'first Home proof not handed off',4000);
    assert.equal(firstNotice.request_id,first);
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
    assert.deepEqual(new Set(all.map(row=>row.request_id)),new Set([first,second]));
    assert.ok(all.every(row=>row.employee_id===executorId&&row.grant_id===firstNotice.grant_id&&row.accepted_at));
    assert.equal(all.find(row=>row.request_id===second).content,secondBody);
    assert.equal(workers().length,2);
    assert.ok(workers().some(row=>row.binding_id!==closed.binding_id&&row.released_at===null));

    phase='durable original sources, no implicit wake and unique Thread per root';
    await close();
    assert.equal(officeDb.prepare('PRAGMA user_version').get().user_version,9);
    assert.deepEqual(officeDb.prepare('PRAGMA foreign_key_check').all(),[]);
    const entries=posts(), roots=entries.filter(row=>row.kind==='channel'), replies=entries.filter(row=>row.kind==='thread');
    const threads=officeDb.prepare("SELECT conversation_id,root_message_id FROM conversations WHERE kind='thread'").all();
    assert.equal(roots.length,2);
    assert.equal(replies.length,2);
    assert.deepEqual(new Set(threads.map(row=>row.root_message_id)),new Set(roots.map(row=>row.message_id)));
    assert.equal(threads.length,2);
    assert.equal(new Set(replies.map(row=>row.conversation_id)).size,1);
    assert.deepEqual(new Set(all.map(row=>row.subject_id)),new Set(entries.filter(row=>[firstBody,secondBody].includes(row.content)).map(row=>row.message_id)));
    assert.equal(officeDb.prepare('SELECT count(*) AS n FROM read_states WHERE conversation_id=? AND subscribed=1').get(replies[0].conversation_id).n,1);
    const durable=new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
    try {
      const rows=durable.prepare('SELECT requestId,status,grantId FROM attention WHERE requestId IN (?,?)').all(first,second);
      assert.deepEqual(new Set(rows.map(row=>row.requestId)),new Set([first,second]));
      assert.ok(rows.every(row=>row.status==='HandedOff'&&row.grantId===firstNotice.grant_id));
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
