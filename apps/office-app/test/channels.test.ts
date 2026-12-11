import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { openOfficeService, type OfficeService, type OfficeWorkerBinding, type ProvisionTenantInput } from '../dist/service/index.js';
import type { OfficeSnapshot } from '../dist/service/projections.js';
import type { AgentMessageReceipt } from '../dist/service/chat.js';

const seed: ProvisionTenantInput = {
  operationKey:'company',
  tenant:{tenantId:'tenant',name:'Synthetic company',overview:''},
  department:{departmentId:'review',name:'Review',overview:''},
  employees:[
    {employeeId:'chief',agentId:'chief-agent',role:'chief',departmentId:null,name:'Chief',profile:''},
    {employeeId:'router',agentId:'router-agent',role:'department_router',departmentId:'review',name:'Router',profile:''},
    {employeeId:'executor',agentId:'executor-agent',role:'executor',departmentId:'review',name:'Executor',profile:''},
  ],
};
const binding = (id:string) => ({
  tenantId:'tenant', employeeId:id, agentId:id+'-agent', installationId:'office',
  incarnationId:'incarnation-'+id, grantId:'grant-'+id,
} satisfies OfficeWorkerBinding);
const seedChannel = {
  tenantId:'tenant', channelId:'research',title:'Private review',purpose:'Review approved synthetic records.',
  members:[{employeeId:'router',readFromSeq:1},{employeeId:'executor',readFromSeq:1}],
};

async function worker(office:OfficeService,id:string,enabled=true) {
  const launch=await office.prepareWorker(binding(id));
  await office.bindWorkerInstance(launch.bindingId,'actual-'+id);
  const {endpoint,credential,channelsEnabled}=launch.config.office;
  expect(channelsEnabled).toBe(enabled?true:undefined);
  async function request<T>(method:string,args:unknown[]=[]):Promise<{ok:boolean;code?:string;result?:T}> {
    const response=await fetch(endpoint,{method:'POST',headers:{authorization:'Bearer '+credential,'content-type':'application/json'},
      body:JSON.stringify({method,args})});
    return response.json();
  }
  const registered=await request<{registrationId:string}>('register');
  expect(registered.ok).toBe(true);
  return <T>(method:string,...args:unknown[])=>request<T>(method,[registered.result!.registrationId,...args]);
}

it('upgrades existing DM facts, atomically opens a zero-reply Thread, and fences old history at the Worker boundary', async ()=>{
  const root=await mkdtemp(join(tmpdir(),'office-private-channel-'));
  const path=join(root,'office.sqlite');
  const setup={dbPath:path,spaceId:'space',launchId:'legacy',hostEpoch:1};
  let office:OfficeService|undefined;
  const asEnabled={...setup,channelsEnabled:true as const,hostEpoch:2,launchId:'channel'};
  try {
    office=await openOfficeService(setup);
    expect(office.configurePrivateChannels).toBeUndefined();
    await office.provisionTenant(seed);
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
      expect(stillOld.pragma('user_version',{simple:true})).toBe(5);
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
      input:{operationKey:'first-post',content:'Private root marker',requestAttention:false}};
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
    expect(initial.result?.search).toMatchObject({total:1});
    const subscription={kind:'set_subscription',conversationId:thread.id,subscribed:true};
    expect(await executor!('execute',subscription)).toMatchObject({ok:true,result:{subscribed:true}});
    const subscribed=await snapshot();
    expect(subscribed.result?.asOfSeq).toBe(initial.result!.asOfSeq+1);
    expect(await executor!('execute',subscription)).toMatchObject({ok:true});
    expect(await snapshot()).toEqual(subscribed);
    const reply={kind:'send_message',conversationId:thread.id,observed:0,
      input:{operationKey:'reply',content:'Private reply marker',requestAttention:false}};
    expect(await executor!('execute',reply)).toMatchObject({ok:true,result:{seq:1}});
    expect(await executor!('execute',{...reply,input:{...reply.input,operationKey:'illegal-notice',requestAttention:true}}))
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
    await expect(openOfficeService(setup)).rejects.toMatchObject({code:'OFFICE_SCHEMA_VERSION'});
    office=await openOfficeService({...asEnabled,hostEpoch:3,launchId:'reopen'});
    expect((await office.listChiefMessages('tenant')).items[0]).toEqual(retained);
  } finally {await office?.close();await rm(root,{recursive:true,force:true});}
});


it('composes independent Calendar and Knowledge domains before and after the Channel upgrade', async ()=>{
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
    await office.provisionTenant(seed);
    for(const id of ['chief','router','executor']) await office.configureInstallation(binding(id));
    const [chief,router,executor]=await Promise.all(['chief','router','executor'].map(id=>worker(office!,id,false)));
    const original=(await office.sendChiefMessage('tenant',{operationKey:'old-message',content:'Legacy owner source.'})).message;
    const root=(await chief!<{taskId:string}>('execute',{kind:'create_task',input:{operationKey:'root',title:'Original root',
      brief:'Review the actual source.',assignee:{entity_type:'employee',id:'router'},originMessage:{entity_type:'message',id:original.messageId}}})).result!;
    expect(root.taskId).toBeTruthy();
    const created=await executor!<{knowledgeId:string;revision:number}>('execute',{kind:'submit_knowledge',input:{operationKey:'know',title:'Existing procedure',
      body:'Keep the approved procedures.'}});
    expect(created.ok).toBe(true);
    expect(await router!('execute',{kind:'change_knowledge',observed:created.result,command:{kind:'review',decision:'publish',operationKey:'approve'}}))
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
    expect(read(path)).toEqual({...facts,read_states:(facts.read_states as Record<string,unknown>[]).map(row=>({...row,subscribed:0}))});
    await expect(openOfficeService({...base,dbPath:path,...enabled})).rejects.toMatchObject({code:'OFFICE_SCHEMA_VERSION'});

    office=await openOfficeService({...base,dbPath:fresh,channelsEnabled:true});
    await office.close();office=undefined;
    office=await openOfficeService({...base,dbPath:fresh,channelsEnabled:true,...enabled});
    await office.close();office=undefined;
    const after=read(fresh);
    expect(after.knowledge).toEqual([]);
    expect(after.reminders).toEqual([]);
  } finally {await office?.close();await rm(root,{recursive:true,force:true});}
});
