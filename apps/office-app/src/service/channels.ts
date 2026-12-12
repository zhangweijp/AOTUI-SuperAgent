import { randomUUID } from 'node:crypto';
import type { ChannelRef, EntityRef, PrivateChannelSeed } from '../contracts.js';
import { digest, employeePrincipal, OfficeError, requireOffice, text, type EmployeeRow, type OfficeDb } from './database.js';

const missing = 'The requested object is unavailable.';

type Header = {
  tenant_id: string;
  conversation_id: string;
  last_seq: number;
  updated_at: number;
};
type RoomRow = Header & (
  { kind: 'channel'; title: string; purpose: string; channel_id: null; root_message_id: null } |
  { kind: 'thread'; title: null; purpose: null; channel_id: string; root_message_id: string });
export type Room = RoomRow & { readFromSeq: number; displayTitle: string; description: string };

function requireChannels(db: OfficeDb): void {
  requireOffice(db.channelsEnabled, 'NOT_FOUND', missing);
}

export interface CreatePrivateChannel {
  title: string;
  members: readonly EntityRef[];
  operationKey: string;
  observed: Readonly<Record<string, string>>;
}

export function observeChannelRouter(db: OfficeDb, actor: EmployeeRow, employeeId: string): string | undefined {
  const router = db.get<Pick<EmployeeRow, 'agent_id' | 'department_id' | 'revision'>>(
    `SELECT agent_id,department_id,revision FROM employees WHERE tenant_id=? AND space_id=? AND employee_id=?
      AND role='department_router' AND active=1 AND department_id IS NOT NULL`, actor.tenant_id, actor.space_id, employeeId);
  const binding = router && db.installation(actor.tenant_id, employeeId);
  if (router && binding) return digest(JSON.stringify([
    actor.tenant_id, employeeId, router.agent_id, router.department_id, router.revision,
    binding.installation_id, binding.incarnation_id, binding.grant_id,
  ]));
}

export function createPrivateChannel(db: OfficeDb, actor: EmployeeRow, input: CreatePrivateChannel): { channel: { entity_type: 'channel'; id: string } } {
  requireChannels(db);
  requireOffice(actor.role === 'chief', 'NOT_FOUND', missing);
  const { title, members, operationKey, observed } = input;
  text(title, 'private channel title', 240);
  requireOffice(!/[\x00-\x1f\x7f-\x9f\u2028\u2029]/u.test(title), 'INVALID_INPUT', 'Use a plain, single-line channel title.');
  text(operationKey, 'operation key', 128);
  requireOffice(!/[^\x21-\x7e]/u.test(operationKey), 'INVALID_INPUT', 'Choose a visible ASCII operation key.');
  requireOffice(Array.isArray(members) && members.length >= 2 && members.length <= 8,
    'INVALID_INPUT', 'Choose two to eight distinct department supervisors.');
  const ids = members.map(member => {
    requireOffice(member?.entity_type === 'employee' && Object.keys(member).length === 2, 'NOT_FOUND', missing);
    text(member.id, 'employee ID');
    return member.id;
  }).sort();
  requireOffice(new Set(ids).size === ids.length, 'INVALID_INPUT', 'Choose each department supervisor once.');
  const { tenant_id: tenantId, employee_id: chiefId } = actor;
  const principal = employeePrincipal(chiefId);
  return db.operation(tenantId, principal, operationKey, { kind: 'create_private_channel', title, members: ids }, () => {
    for (const id of ids) {
      const current = observeChannelRouter(db, actor, id);
      requireOffice(current && observed && Object.hasOwn(observed, id) && observed[id] === current, 'NOT_FOUND', missing);
    }
    const id = randomUUID();
    db.run("INSERT INTO conversations(tenant_id,conversation_id,last_seq,updated_at,kind,title,purpose) VALUES(?,?,0,?,'channel',?,'')",
      tenantId, id, db.now(), title);
    const readers = [chiefId, ...ids];
    for (const reader of readers) db.run('INSERT INTO channel_members VALUES(?,?,?,1)', tenantId, id, reader);
    db.bumpHome(tenantId, readers);
    return { channel: { entity_type: 'channel', id } };
  }, { recheck: saved => { channelScope(db, tenantId, saved.channel.id, principal, 'channel'); } });
}

export function configurePrivateChannels(db: OfficeDb, spaceId: string, entries: readonly PrivateChannelSeed[]): void {
  requireChannels(db);
  requireOffice(Array.isArray(entries) && entries.length <= 40, 'INVALID_INPUT', 'Configure up to 40 private channels at a time.');
  const keys = new Set<string>();
  for (const entry of entries) {
    requireOffice(entry && typeof entry === 'object', 'INVALID_INPUT', 'Invalid private channel configuration.');
    text(entry.tenantId, 'tenant ID');
    text(entry.channelId, 'channel ID');
    text(entry.title, 'channel name', 240);
    const purpose = entry.purpose ?? '';
    text(purpose, 'channel purpose', 4096, true);
    requireOffice(db.chief(entry.tenantId).space_id === spaceId, 'NOT_FOUND', missing);
    const key = JSON.stringify([entry.tenantId, entry.channelId]);
    requireOffice(!keys.has(key), 'INVALID_INPUT', 'Duplicate private channel configuration.');
    keys.add(key);
    const {tenantId,channelId}=entry;
    const prior = db.get<RoomRow>('SELECT * FROM conversations WHERE tenant_id=? AND conversation_id=?',tenantId,channelId);
    requireOffice(!prior || prior.kind === 'channel','NOT_FOUND',missing);
    requireOffice(Array.isArray(entry.members) && entry.members.length <= 32, 'INVALID_INPUT', 'Configure at most 32 private channel members.');
    const nextMembers = new Map<string, number>();
    for (const member of entry.members) {
      requireOffice(member && typeof member === 'object', 'INVALID_INPUT', 'Invalid private channel member.');
      text(member.employeeId,'employee ID');
      const {employeeId,readFromSeq}=member;
      requireOffice(!nextMembers.has(employeeId) && Number.isSafeInteger(readFromSeq) && readFromSeq>=1 && readFromSeq <= (prior?.last_seq??0)+1,
        'INVALID_INPUT', 'Choose each member once and an explicit available history start.');
      const actor = db.employee(tenantId,employeeId);
      requireOffice(actor.space_id===spaceId, 'NOT_FOUND',missing);
      nextMembers.set(employeeId,readFromSeq);
    }
    if (!prior) db.run("INSERT INTO conversations(tenant_id,conversation_id,last_seq,updated_at,kind,title,purpose) VALUES(?,?,0,?,'channel',?,?)",
      tenantId,channelId,db.now(),entry.title,purpose);
    const oldMembers = new Map(db.all<{employee_id:string;read_from_seq:number}>(
      'SELECT employee_id, read_from_seq FROM channel_members WHERE tenant_id=? AND channel_id=?',tenantId,channelId)
      .map(item=>[item.employee_id,item.read_from_seq]));
    const changed = [...new Set([...oldMembers.keys(),...nextMembers.keys()])]
      .filter(id=>oldMembers.get(id)!==nextMembers.get(id));
    for(const id of changed) {
      if (oldMembers.has(id)) withdrawChannelMentions(db,tenantId,channelId,id);
      if (!nextMembers.has(id)) db.run('DELETE FROM channel_members WHERE tenant_id=? AND channel_id=? AND employee_id=?',
        tenantId,channelId,id);
      else db.run(`INSERT INTO channel_members VALUES (?,?,?,?) ON CONFLICT (tenant_id,channel_id,employee_id)
        DO UPDATE SET read_from_seq=excluded.read_from_seq`,tenantId,channelId,id,nextMembers.get(id)!);
      // Old views, subscription and read frontier must not become history access.
      db.run(`DELETE FROM read_states WHERE tenant_id=? AND principal=? AND
        (conversation_id=? OR conversation_id IN (SELECT conversation_id FROM conversations WHERE tenant_id=? AND channel_id=?))`,
      tenantId,employeePrincipal(id),channelId,tenantId,channelId);
    }
    const headerChanged = prior && (prior.title!==entry.title || prior.purpose!==purpose);
    if(headerChanged) db.run('UPDATE conversations SET title=?,purpose=? WHERE tenant_id=? AND conversation_id=?',
      entry.title,purpose,tenantId,channelId);
    db.bumpHome(tenantId,headerChanged ? new Set([...changed,...nextMembers.keys()]) : changed);
  }
}

export function channelScope(db: OfficeDb, tenantId: string, conversationId: string, principal: string, expected?: ChannelRef['entity_type']): Room {
  requireChannels(db);
  requireOffice(principal.startsWith('employee:'),'NOT_FOUND',missing);
  const room = db.get<RoomRow>("SELECT * FROM conversations WHERE tenant_id=? AND conversation_id=? AND kind IN ('channel','thread')",tenantId,conversationId);
  requireOffice(room && (!expected || room.kind===expected),'NOT_FOUND',missing);
  const parent=room.kind==='thread'?
    db.get<Extract<RoomRow,{kind:'channel'}>>("SELECT * FROM conversations WHERE tenant_id=? AND conversation_id=? AND kind='channel'",tenantId,room.channel_id):
    room;
  requireOffice(parent,'NOT_FOUND',missing);
  const employeeId=principal.slice('employee:'.length);
  const grant=db.get<{read_from_seq:number}>(`SELECT m.read_from_seq FROM channel_members m JOIN employees e
    ON e.tenant_id=m.tenant_id AND e.employee_id=m.employee_id AND e.active=1
    WHERE m.tenant_id=? AND m.channel_id=? AND m.employee_id=?`,tenantId,parent.conversation_id,employeeId);
  requireOffice(grant,'NOT_FOUND',missing);
  if (room.kind==='thread') {
    const root=db.get<{seq:number}>('SELECT seq FROM messages WHERE tenant_id=? AND conversation_id=? AND message_id=?',
      tenantId,parent.conversation_id,room.root_message_id);
    requireOffice(root && root.seq>=grant.read_from_seq,'NOT_FOUND',missing);
  }
  return {...room,readFromSeq:room.kind==='thread'?1:grant.read_from_seq,displayTitle:parent.title,description:parent.purpose};
}

export function isChannelConversation(db: OfficeDb, tenantId: string, conversationId: string): boolean {
  return db.channelsEnabled && Boolean(db.get("SELECT 1 FROM conversations WHERE tenant_id=? AND conversation_id=? AND kind <> 'dm'",tenantId,conversationId));
}

export function channelReaders(db: OfficeDb, tenantId: string, room: Room, seq: number): string[] {
  const channelId=room.channel_id??room.conversation_id;
  const visibleRoot = room.kind==='thread'
    ? db.get<{seq:number}>('SELECT seq FROM messages WHERE tenant_id=? AND conversation_id=? AND message_id=?',
      tenantId,channelId,room.root_message_id)?.seq ?? 0 : seq;
  return db.all<{employee_id:string}>(`SELECT m.employee_id FROM channel_members m JOIN employees e
    ON e.tenant_id=m.tenant_id AND e.employee_id=m.employee_id AND e.active=1
    WHERE m.tenant_id=? AND m.channel_id=? AND m.read_from_seq<=?`,tenantId,channelId,visibleRoot).map(r=>r.employee_id);
}

const mentionAuthority = 'service:channel-mention';

function withdrawChannelMentions(db: OfficeDb, tenantId: string, channelId: string, employeeId: string) {
  const requests = db.all<{ request_id: string }>(`SELECT o.request_id FROM outbox o
    JOIN messages m ON m.tenant_id=o.tenant_id AND m.message_id=o.subject_id
    JOIN conversations c ON c.tenant_id=m.tenant_id AND c.conversation_id=m.conversation_id
    WHERE o.tenant_id=? AND o.employee_id=? AND o.subject_type='message' AND o.handed_off_at IS NULL
      AND (c.kind='channel' AND c.conversation_id=? OR c.kind='thread' AND c.channel_id=?)`,
  tenantId,employeeId,channelId,channelId);
  for(const {request_id} of requests) {
    db.operation(tenantId,mentionAuthority,digest(request_id),{kind:'withdraw_private_mention',requestId:request_id},()=>({withdrawn:true}));
  }
}

export function privateMentions(db: OfficeDb, actor: EmployeeRow) {
  if (!db.channelsEnabled) return [];
  const principal=employeePrincipal(actor.employee_id);
  const rows=db.all<{requestId:string;messageId:string;conversationId:string;seq:number;author:string;mentions:string;content:string}>(
    `SELECT o.request_id AS requestId,m.message_id AS messageId,m.conversation_id AS conversationId,m.seq,m.author,m.mentions,m.content
      FROM outbox o JOIN installations i ON i.tenant_id=o.tenant_id AND i.employee_id=o.employee_id AND i.revoked_at IS NULL
        AND i.installation_id=o.installation_id AND i.incarnation_id=o.incarnation_id AND i.grant_id=o.grant_id
      JOIN messages m ON m.tenant_id=o.tenant_id AND m.message_id=o.subject_id
      JOIN conversations c ON c.tenant_id=m.tenant_id AND c.conversation_id=m.conversation_id AND c.kind IN ('channel','thread')
      WHERE o.tenant_id=? AND o.employee_id=? AND o.subject_type='message' AND o.handed_off_at IS NULL
      ORDER BY o.created_at,o.request_id`,actor.tenant_id,actor.employee_id);
  return rows.flatMap(row=>{
    if (row.author===principal || db.receipt(actor.tenant_id,mentionAuthority,digest(row.requestId))) return [];
    const targets: unknown=JSON.parse(row.mentions);
    if (!Array.isArray(targets) || targets.length!==1 || targets[0]!==actor.employee_id) return [];
    try {
      const room=channelScope(db,actor.tenant_id,row.conversationId,principal);
      return row.seq<room.readFromSeq ? [] : [{...row,roomTitle:room.displayTitle+(room.kind==='thread'?' · Thread':'')}];
    } catch(error) {
      if (error instanceof OfficeError && error.code==='NOT_FOUND') return [];
      throw error;
    }
  });
}

export function setSubscription(db: OfficeDb, tenantId: string, conversationId: string, principal: string, subscribed: boolean) {
  const room=channelScope(db,tenantId,conversationId,principal);
  requireOffice(typeof subscribed==='boolean','INVALID_INPUT','Choose whether to subscribe.');
  const prior=db.get<{subscribed:number}>('SELECT subscribed FROM read_states WHERE tenant_id=? AND conversation_id=? AND principal=?',
    tenantId,conversationId,principal)?.subscribed===1;
  if(prior!==subscribed) {
    db.run(`INSERT INTO read_states(tenant_id,conversation_id,principal,last_read_seq,subscribed) VALUES(?,?,?,?,?)
      ON CONFLICT(tenant_id,conversation_id,principal) DO UPDATE SET subscribed=excluded.subscribed`,
    tenantId,conversationId,principal,room.readFromSeq-1,Number(subscribed));
    db.bumpHome(tenantId,[principal.slice('employee:'.length)]);
  }
  return {subscribed};
}
