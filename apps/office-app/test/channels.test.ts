import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { openOfficeService, type OfficeService, type OfficeWorkerBinding } from '../dist/service/index.js';
import type { OfficeSnapshot } from '../dist/service/projections.js';
import type { AgentMessageReceipt } from '../dist/service/chat.js';

import { initialCompany } from './fixtures/company.js';
import { HUMAN, OfficeDb } from '../src/service/database.js';
import { addEmployeeToPosition, provisionTenant } from '../src/service/organization.js';

function seed(tenantId = 'tenant') {
  const prefix = tenantId === 'tenant' ? '' : tenantId + '-';
  const profile = (employeeId: string, name: string) => ({ employeeId, agentId: prefix + employeeId + '-agent', name, profile: '' });
  return initialCompany({ tenantId, name: 'Synthetic company', overview: '' },
    profile('chief', 'Chief'), profile('router', 'Router'), profile('executor', 'Executor'),
    { operationKey: 'company', designUnitId: 'review', designName: 'Review' });
}
const binding = (id:string) => ({
  tenantId:'tenant', employeeId:id, agentId:id+'-agent', installationId:'office',
  incarnationId:'incarnation-'+id, grantId:'grant-'+id,
} satisfies OfficeWorkerBinding);
const seedChannel = {
  tenantId:'tenant', channelId:'research',title:'Private review',purpose:'Review approved synthetic records.',
  members:[{employeeId:'router',readFromSeq:1},{employeeId:'executor',readFromSeq:1}],
};

async function worker(office:OfficeService,id:string,enabled=true,route:OfficeWorkerBinding=binding(id)) {
  const launch=await office.prepareWorker(route);
  const runtimeInstanceId='actual-'+route.tenantId+'-'+id;
  await office.bindWorkerInstance(launch.bindingId,runtimeInstanceId);
  const {endpoint,credential,channelsEnabled}=launch.config.office;
  expect(channelsEnabled).toBe(enabled?true:undefined);
  async function request<T>(method:string,args:unknown[]=[]):Promise<{ok:boolean;code?:string;result?:T}> {
    const response=await fetch(endpoint,{method:'POST',headers:{authorization:'Bearer '+credential,'content-type':'application/json'},
      body:JSON.stringify({method,args})});
    return response.json();
  }
  const registered=await request<{registrationId:string}>('register');
  expect(registered.ok).toBe(true);
  const call=<T>(method:string,...args:unknown[])=>request<T>(method,[registered.result!.registrationId,...args]);
  return Object.assign(call,{bindingId:launch.bindingId,runtimeInstanceId});
}

it('retains existing DM facts in the unified space, atomically opens a zero-reply Thread, and fences old history at the Worker boundary', async ()=>{
  const root=await mkdtemp(join(tmpdir(),'office-private-channel-'));
  const path=join(root,'office.sqlite');
  const setup={dbPath:path,spaceId:'space',launchId:'legacy',hostEpoch:1};
  let office:OfficeService|undefined;
  const asEnabled={...setup,channelsEnabled:true as const,hostEpoch:2,launchId:'channel'};
  try {
    office=await openOfficeService(setup);
    expect(office.configurePrivateChannels).toBeUndefined();
    await office.provisionTenant(seed());
    for(const id of ['chief','router','executor']) await office.configureInstallation(binding(id));
    const original=(await office.sendChiefMessage('tenant',{operationKey:'legacy-dm',content:'Keep this original Owner DM.'})).message;
    const legacyPending=(await office.listPendingAttentions())[0]!;
    await office.acknowledgeAttention(legacyPending.requestId);
    await office.acknowledgeHandoff(legacyPending.requestId);
    await office.close();office=undefined;
    await expect(openOfficeService({...asEnabled,channelSeeds:[{...seedChannel,members:[{employeeId:'unknown',readFromSeq:1}]}]}))
      .rejects.toMatchObject({code:'NOT_FOUND'});
    const stillOld=new Database(path,{readonly:true});
    try {
      expect(stillOld.pragma('user_version',{simple:true})).toBe(21);
      expect(stillOld.prepare('SELECT message_id FROM messages').pluck().all()).toEqual([original.messageId]);
    } finally {stillOld.close();}
    office=await openOfficeService(asEnabled);
    const retained=(await office.listChiefMessages('tenant')).items[0]!;
    expect(retained).toMatchObject({...original,dispatchState:'handoff_completed'});
    await expect(office.configurePrivateChannels!([{...seedChannel,
      members:[{employeeId:'unknown',readFromSeq:1}]}])).rejects.toMatchObject({code:'NOT_FOUND'});
    await office.configurePrivateChannels!([seedChannel]);
    await office.configurePrivateChannels!([seedChannel]);

    const [chief,router,executor]=await Promise.all(['chief','router','executor'].map(id=>worker(office!,id)));
    expect(await chief!('configurePrivateChannels',[seedChannel])).toMatchObject({ok:false,code:'INVALID_OPERATION'});
    const command={kind:'send_message',conversationId:'research',observed:0,
      input:{operationKey:'first-post',content:'Private root marker',requestAttention:false,
        mentions:[{entity_type:'employee',id:'executor'}]}};
    const [root1,root2]=await Promise.all([router!<AgentMessageReceipt>('execute',command),router!<AgentMessageReceipt>('execute',command)]);
    expect(root1.ok).toBe(true);
    expect(root2).toEqual(root1);
    const sent=root1.result!;
    expect(sent.message).toEqual({entity_type:'message',id:sent.messageId});
    const thread=sent.thread!;
    expect(thread).toEqual({entity_type:'thread',id:expect.any(String)});

    await expect(office.readAuditMessages('tenant',thread.id,{})).rejects.toMatchObject({code:'NOT_FOUND'});
    await expect(office.readAuditMessages('tenant','research',{})).rejects.toMatchObject({code:'NOT_FOUND'});
    const audit=await office.listAuditConversations('tenant');
    expect(JSON.stringify(audit)).not.toMatch(/research|Private root marker/);
    expect(await chief!('open_detail',thread,[])).toMatchObject({ok:false,code:'NOT_FOUND'});
    expect(await chief!('open_detail',sent.message,[])).toMatchObject({ok:false,code:'NOT_FOUND'});
    expect(await chief!('execute',command)).toMatchObject({ok:false,code:'NOT_FOUND'});
    const searchInput={generation:'privacy',visible:25,input:{query:'Private',entityTypes:['message','channel','thread']}};
    expect((await chief!<OfficeSnapshot>('snapshot',{details:[],search:searchInput})).result!.search).toMatchObject({total:0});

    const opener=await executor!('open_detail',thread,[]);
    expect(opener).toEqual({ok:true,result:{ref:thread}});
    const snapshot=()=>executor!<OfficeSnapshot>('snapshot',{details:[{ref:thread}],search:{...searchInput,
      input:{within:{entity_type:'channel',id:'research'},entityTypes:['message']}}});
    const initial=await snapshot();
    expect(initial.result?.details[0]).toMatchObject({view:{total:0,room:{subscribed:false,root:{content:'Private root marker'}}}});
    expect(initial.result?.home.privateMentions).toMatchObject({ total:1 });
    expect((await router!<OfficeSnapshot>('snapshot',{details:[{ref:thread}]})).result?.details[0])
      .toMatchObject({view:{room:{subscribed:true}}});
    expect(initial.result?.search).toMatchObject({total:1});
    const subscription={kind:'set_subscription',conversationId:thread.id,subscribed:true};
    expect(await executor!('execute',subscription)).toMatchObject({ok:true,result:{subscribed:true}});
    const subscribed=await snapshot();
    expect(subscribed.result?.asOfSeq).toBe(initial.result!.asOfSeq+1);
    expect(await executor!('execute',subscription)).toMatchObject({ok:true});
    expect(await snapshot()).toEqual(subscribed);
    const reply={kind:'send_message',conversationId:thread.id,observed:0,
      input:{operationKey:'reply',content:'Private reply marker',requestAttention:false,
        mentions:[{entity_type:'employee',id:'router'}]}};
    expect(await executor!('execute',reply)).toMatchObject({ok:true,result:{seq:1}});
    expect(await executor!('execute',{...reply,input:{...reply.input,operationKey:'illegal-notice',requestAttention:true,mentions:[]}}))
      .toMatchObject({ok:false,code:'INVALID_INPUT'});
    expect(await office.listPendingAttentions()).toEqual([]);

    await office.configurePrivateChannels!([{...seedChannel,members:[{employeeId:'router',readFromSeq:2}]}]);
    expect(await executor!('execute',subscription)).toMatchObject({ok:false,code:'NOT_FOUND'});
    expect(await executor!('execute',reply)).toMatchObject({ok:false,code:'NOT_FOUND'});
    expect(await snapshot()).toMatchObject({ok:true,result:{home:{actorName:'Executor'},search:{total:0,items:[]},details:[{kind:'unavailable'}]}});
    expect(JSON.stringify(await snapshot())).not.toMatch(/Private root marker|Private reply marker/);
    expect(await router!('execute',command)).toMatchObject({ok:false,code:'NOT_FOUND'});
    expect(await router!('open_detail',thread,[])).toMatchObject({ok:false,code:'NOT_FOUND'});
    const noHistory=await router!<OfficeSnapshot>('snapshot',{details:[{ref:{entity_type:'channel',id:'research'}}],
      search:{generation:'floor',visible:25,input:{query:'marker',entityTypes:['message']}}});
    expect(noHistory.result).toMatchObject({search:{total:0},details:[{view:{total:0,messages:[]}}]});
    const visibleHome=()=>executor!<OfficeSnapshot>('snapshot',{details:[{ref:{entity_type:'channel',id:'research'}}]});
    await office.configurePrivateChannels!([{...seedChannel,members:[{employeeId:'router',readFromSeq:2},{employeeId:'executor',readFromSeq:2}]}]);
    expect((await visibleHome()).result?.details[0]).toMatchObject({view:{total:0,observedContiguousSeq:1}});
    await office.configurePrivateChannels!([{...seedChannel,members:[{employeeId:'router',readFromSeq:2},{employeeId:'executor',readFromSeq:1}]}]);
    const mark={kind:'mark_read',conversationId:'research',observed:1,observedFloor:2};
    expect(await executor!('execute',mark)).toMatchObject({ok:false,code:'REVISION_CONFLICT'});
    expect((await visibleHome()).result?.details[0]).toMatchObject({view:{unread:1,total:1}});
    expect(await executor!('execute',{...mark,observedFloor:1})).toMatchObject({ok:true,result:{lastReadSeq:1}});
    expect((await visibleHome()).result?.details[0]).toMatchObject({view:{unread:0,total:1}});
    expect(await office.listPendingAttentions()).toEqual([]);
    await office.close();office=undefined;

    const db=new Database(path,{readonly:true});
    try {
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(db.prepare("SELECT count(*) AS n FROM conversations WHERE kind='thread'").get()).toEqual({n:1});
      expect(db.prepare("SELECT request_id AS id, handed_off_at IS NOT NULL AS handed FROM outbox").all())
        .toEqual([{id:legacyPending.requestId,handed:1}]);
    } finally { db.close(); }
    const dmOnly = await openOfficeService(setup);
    expect(dmOnly.configurePrivateChannels).toBeUndefined();
    await dmOnly.close();
    office=await openOfficeService({...asEnabled,hostEpoch:3,launchId:'reopen'});
    expect((await office.listChiefMessages('tenant')).items[0]).toEqual(retained);
  } finally {await office?.close();await rm(root,{recursive:true,force:true});}
});


it('retains Calendar and Knowledge facts with Channel access enabled or disabled', async ()=>{
  const root=await mkdtemp(join(tmpdir(),'office-channel-matrix-'));
  const path=join(root,'existing.sqlite'), fresh=join(root,'fresh.sqlite');
  const base={spaceId:'space',launchId:'matrix',hostEpoch:1};
  const enabled={calendarEnabled:true as const,knowledgeEnabled:true as const};
  let office:OfficeService|undefined;
  function read(path:string) {
    const db=new Database(path,{readonly:true});
    try {
      expect(db.pragma('foreign_key_check')).toEqual([]);
      return Object.fromEntries(['knowledge','knowledge_versions','reminders','outbox','messages','read_states','human_deliveries','tasks']
        .map(name=>[name,db.prepare('SELECT * FROM '+name).all()]));
    } finally {db.close();}
  }
  try {
    office=await openOfficeService({...base,...enabled,dbPath:path});
    await office.provisionTenant(seed());
    for(const id of ['chief','router','executor']) await office.configureInstallation(binding(id));
    const [chief,router,executor]=await Promise.all(['chief','router','executor'].map(id=>worker(office!,id,false)));
    const original=(await office.sendChiefMessage('tenant',{operationKey:'old-message',content:'Legacy owner source.'})).message;
    const root=(await chief!<{taskId:string}>('execute',{kind:'create_task',input:{operationKey:'root',title:'Original root',
      brief:'Review the actual source.',assignee:{entity_type:'employee',id:'executor'},originMessage:{entity_type:'message',id:original.messageId}}})).result!;
    expect(root.taskId).toBeTruthy();
    const created=await executor!<{knowledgeId:string;revision:number}>('execute',{kind:'submit_knowledge',input:{operationKey:'know',title:'Existing procedure',
      body:'Keep the approved procedures.'}});
    expect(created.ok).toBe(true);
    expect(await chief!('execute',{kind:'change_knowledge',observed:created.result,command:{kind:'review',decision:'publish',operationKey:'approve'}}))
      .toMatchObject({ok:true,result:{publishedVersion:1}});
    expect(await executor!('execute',{kind:'create_reminder',input:{operationKey:'later',note:'Existing reminder.',
      triggerAt:new Date(Date.now()+10*60*1000).toISOString()}})).toMatchObject({ok:true});
    await office.close();office=undefined;
    const facts=read(path);
    expect(facts.knowledge_versions).toHaveLength(1);
    expect(facts.reminders).toHaveLength(1);
    expect(facts.tasks).toHaveLength(1);
    office=await openOfficeService({...base,...enabled,hostEpoch:2,launchId:'migrated',dbPath:path,channelsEnabled:true,channelSeeds:[seedChannel]});
    expect((await office.readTask('tenant',root.taskId)).task.originMessageRef?.messageId).toBe(original.messageId);
    await office.close();office=undefined;
    expect(read(path)).toEqual(facts);
    const withoutChannels = await openOfficeService({...base,dbPath:path,...enabled});
    expect(withoutChannels.configurePrivateChannels).toBeUndefined();
    await withoutChannels.close();

    office=await openOfficeService({...base,dbPath:fresh,channelsEnabled:true});
    await office.close();office=undefined;
    office=await openOfficeService({...base,dbPath:fresh,channelsEnabled:true,...enabled});
    await office.close();office=undefined;
    const after=read(fresh);
    expect(after.knowledge).toEqual([]);
    expect(after.reminders).toEqual([]);
  } finally {await office?.close();await rm(root,{recursive:true,force:true});}
});

it('routes a private mention to exactly one current recipient, proving the source and suppressing old regrants', async ()=>{
  const root=await mkdtemp(join(tmpdir(),'office-channel-mentions-'));
  const path=join(root,'office.sqlite'), options={dbPath:path,spaceId:'space',launchId:'mentions',hostEpoch:1,channelsEnabled:true as const};
  const storage = new OfficeDb(path);
  try {
    storage.write(() => {
      provisionTenant(storage, 'space', seed());
      addEmployeeToPosition(storage, 'tenant', 'space', HUMAN, { operationKey: 'unbound-employee', positionId: 'rapid-position',
        employee: { employeeId: 'unbound', agentId: 'unbound-agent', name: 'Unbound', profile: '' } });
    });
  } finally { storage.close(); }
  const office=await openOfficeService(options);
  try {
    for(const id of ['chief','router','executor']) await office.configureInstallation(binding(id));
    await office.provisionTenant(seed('foreign'));
    const foreignBinding={...binding('router'),tenantId:'foreign',agentId:'foreign-router-agent'};
    await office.configureInstallation(foreignBinding);
    const config={...seedChannel,members:[...seedChannel.members,{employeeId:'unbound',readFromSeq:1}]};
    await office.configurePrivateChannels!([config]);
    const sender=await worker(office,'executor');
    const foreigner=await worker(office,'router',true,foreignBinding);
    const mention=(id:string)=>({entity_type:'employee',id});
    const input={content:'Authorized private follow-up',requestAttention:true,mentions:[mention('router')]};
    const operation=(operationKey:string,changes:Record<string,unknown>={})=>({kind:'send_message',conversationId:'research',observed:0,
      observedFloor:1,input:{...input,operationKey,...changes}});
    for(const [key,changes,code] of [
      ['missing',{mentions:[]},'INVALID_INPUT'],
      ['self',{mentions:[mention('executor')]},'INVALID_INPUT'],
      ['two',{mentions:[mention('router'),mention('unbound')]},'INVALID_INPUT'],
      ['nonmember',{mentions:[mention('chief')]},'NOT_FOUND'],
      ['no-install',{mentions:[mention('unbound')]},'NOT_FOUND'],
      ['not-delivery',{deliveryFor:{entity_type:'task',id:'not-allowed'}},'INVALID_INPUT'],
    ] as const) expect(await sender('execute',operation(key,changes))).toMatchObject({ok:false,code});
    expect(await office.listPendingAttentions()).toEqual([]);
    const ordinary=await sender<AgentMessageReceipt>('execute',operation('ordinary',{requestAttention:false}));
    expect(ordinary.ok).toBe(true);
    expect(await office.listPendingAttentions()).toEqual([]);

    const [first,replay]=await Promise.all([sender<AgentMessageReceipt>('execute',operation('first')),
      sender<AgentMessageReceipt>('execute',operation('first'))]);
    expect(first.ok).toBe(true);
    expect(replay).toEqual(first);
    expect(await sender('execute',operation('first',{requestAttention:false}))).toMatchObject({ok:false,code:'OPERATION_KEY_CONFLICT'});
    const second=await sender<AgentMessageReceipt>('execute',operation('second',{content:'Second private follow-up'}));
    expect(second.ok).toBe(true);
    const list=await office.listPendingAttentions();
    expect(list).toEqual(Array.from({length:2},()=>expect.objectContaining({tenantId:'tenant',
      employeeId:'router',grantId:'grant-router',incarnationId:'incarnation-router'})));
    expect(await foreigner('open_detail',first.result!.message,[])).toMatchObject({ok:false,code:'NOT_FOUND'});
    expect((await foreigner<OfficeSnapshot>('snapshot',{details:[]})).result!.home.privateMentions).toMatchObject({total:0});
    expect((await sender<OfficeSnapshot>('snapshot',{details:[]})).result!.home.privateMentions).toMatchObject({total:0});
    const db=new Database(path,{readonly:true});
    db.pragma('busy_timeout=3000');
    try {
      const lookup=(subjectId:string)=>(db.prepare("SELECT request_id FROM outbox WHERE subject_type='message' AND subject_id=?").get(subjectId) as
        {request_id:string}).request_id;
      const firstId=lookup(first.result!.messageId), secondId=lookup(second.result!.messageId);
      expect(await office.canForwardAttention!(firstId)).toBe(true);

      const receiver=await worker(office,'router');
      const snapshot=async()=>(await receiver<OfficeSnapshot>('snapshot',{details:[]})).result!;
      const projection=async(attemptNo:number)=>{
        const shown=await snapshot();
        expect(await receiver('projection',{attemptNo,asOfSeq:shown.asOfSeq,healthy:true,sourceEpoch:attemptNo})).toMatchObject({ok:true});
        return shown;
      };
      expect(await office.canForwardAttention!(firstId)).toBe(false); // Registered, not published.
      const shown=await projection(1);
      expect(shown.home.privateMentions?.items.map(row=>row.ref.id)).toEqual(expect.arrayContaining([first.result!.messageId,second.result!.messageId]));
      expect(await office.canForwardAttention!(firstId)).toBe(true);
      await office.acknowledgeAttention(firstId); // Simulate original Host ACK; this test is the Office proof boundary.
      const pub=()=>office.readPublishedAttention({bindingId:receiver.bindingId,runtimeInstanceId:receiver.runtimeInstanceId,requestIds:[firstId,secondId]});
      expect((await pub())?.requestIds).toEqual([firstId]);
      await office.configurePrivateChannels!([{...config,members:config.members.filter(m=>m.employeeId!=='router')}]);
      expect(await office.canForwardAttention!(secondId)).toBe(false);
      expect((await pub())?.requestIds).toEqual([]);
      await office.configurePrivateChannels!([config]); // Explicitly restore the same history floor, not the old notice.
      expect(await receiver('open_detail',first.result!.message,[])).toMatchObject({ok:true});
      expect((await projection(2)).home.privateMentions?.items.map(row=>row.ref.id)).toEqual([ordinary.result!.messageId]);
      expect(await office.canForwardAttention!(secondId)).toBe(false);
      expect((await pub())?.requestIds).toEqual([]);
      expect(await sender('execute',operation('first'))).toEqual(first);
      expect(db.prepare('SELECT accepted_at,handed_off_at FROM outbox WHERE request_id=?').get(firstId))
        .toEqual({accepted_at:expect.any(Number),handed_off_at:null});
      expect(db.prepare('SELECT accepted_at,handed_off_at FROM outbox WHERE request_id=?').get(secondId))
        .toEqual({accepted_at:null,handed_off_at:null});

      const dm=await sender<{conversationId:string}>('execute',{kind:'open_dm',employeeId:'router'});
      const plain=await sender<AgentMessageReceipt>('execute',{kind:'send_message',conversationId:dm.result!.conversationId,observed:0,
        input:{operationKey:'dm',content:'Legitimate separate DM',requestAttention:true}});
      const dmId=lookup(plain.result!.messageId);
      const fresh=await sender<AgentMessageReceipt>('execute',operation('fresh',{content:'Fresh after explicit regrant'}));
      const freshId=lookup(fresh.result!.messageId);
      expect(await office.canForwardAttention!(freshId)).toBe(false);
      expect((await projection(3)).home.privateMentions?.items.map(row=>row.ref.id))
        .toEqual([fresh.result!.messageId,ordinary.result!.messageId]);
      expect(await office.canForwardAttention!(dmId)).toBe(true);
      expect(await office.canForwardAttention!(freshId)).toBe(true);
      await office.acknowledgeAttention(dmId);
      await office.acknowledgeAttention(freshId);
      const mixed=await office.readPublishedAttention({bindingId:receiver.bindingId,runtimeInstanceId:receiver.runtimeInstanceId,
        requestIds:[firstId,secondId,dmId,freshId]});
      expect(mixed?.requestIds).toEqual([dmId,freshId]);
    } finally {db.close();}
  } finally {await office.close();await rm(root,{recursive:true,force:true});}
});

it('shows ordinary mentions and followed threads in one group each, even after explicitly unfollowing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'office-channel-follow-'));
  const office = await openOfficeService({
    dbPath: join(root, 'office.sqlite'), spaceId: 'space', launchId: 'follow', hostEpoch: 1, channelsEnabled: true,
  });
  try {
    await office.provisionTenant(seed());
    for (const id of ['chief', 'router', 'executor']) await office.configureInstallation(binding(id));
    await office.configurePrivateChannels!([{ ...seedChannel, members: [...seedChannel.members, { employeeId: 'chief', readFromSeq: 1 }] }]);
    const router = await worker(office, 'router'), chief = await worker(office, 'chief');
    const send = (author: typeof router, conversationId: string, key: string, recipients: string[]) =>
      author<AgentMessageReceipt>('execute', { kind: 'send_message', conversationId, observed: 0, observedFloor: 1,
        input: { operationKey: key, content: 'Ordinary update', requestAttention: false,
          mentions: recipients.map(id => ({ entity_type: 'employee', id })) } });
    const home = async (author: typeof router) => (await author<OfficeSnapshot>('snapshot', { details: [] })).result!.home;
    const posted = await send(router, seedChannel.channelId, 'root-post', ['chief']);
    const thread = posted.result!.thread!;
    expect((await home(chief)).privateMentions?.items.map(item => item.ref.id)).toEqual([posted.result!.messageId]);
    expect((await home(chief)).following?.items).toEqual([]);
    expect(await chief('execute', { kind: 'set_subscription', conversationId: thread.id, subscribed: true }))
      .toMatchObject({ ok: true });
    expect((await send(router, thread.id, 'unread-root-update', ['executor'])).ok).toBe(true);
    expect((await home(chief)).following?.items).toEqual([]);
    expect(await chief('execute', { kind: 'mark_read', conversationId: seedChannel.channelId, observed: 1, observedFloor: 1 }))
      .toMatchObject({ ok: true });
    expect((await home(chief)).following?.items.map(item => item.ref)).toEqual([thread]);
    expect((await send(chief, thread.id, 'first-reply', ['executor'])).ok).toBe(true);
    expect((await home(router)).following?.items.map(item => item.ref)).toEqual([thread]);
    expect((await home(router)).privateMentions?.items).toEqual([]);
    expect(await router('execute', { kind: 'set_subscription', conversationId: thread.id, subscribed: false }))
      .toMatchObject({ ok: true });
    expect((await send(chief, thread.id, 'unfollowed-thread', ['executor'])).ok).toBe(true);
    expect((await home(router)).following?.items).toEqual([]);
    const next = await send(chief, thread.id, 'ordinary-multi-mention', ['router', 'executor']);
    expect((await home(router)).privateMentions?.items.map(item => item.ref.id)).toEqual([next.result!.messageId]);
    expect((await home(router)).following?.items).toEqual([]);
    expect(await router('execute', { kind: 'mark_read', conversationId: thread.id, observed: 4, observedFloor: 1 }))
      .toMatchObject({ ok: true });
    expect((await home(router)).privateMentions?.items).toEqual([]);
    expect(await office.listPendingAttentions()).toEqual([]);
  } finally {
    await office.close();
    await rm(root, { recursive: true, force: true });
  }
});
