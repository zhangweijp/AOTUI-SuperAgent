import { randomUUID } from 'node:crypto';
import type { ChannelRef, EntityRef, PrivateChannelSeed } from '../contracts.js';
import { digest, employeePrincipal, requireOffice, STAFFING_HOLD_PRINCIPAL, text, type EmployeeRow, type OfficeDb } from './database.js';
import { getManagedUnits, isCompanyHead } from './organization.js';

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
  if (employeeId === actor.employee_id || !isCompanyHead(db, actor)) return undefined;
  const router = db.get<EmployeeRow>(
    `SELECT * FROM employees WHERE tenant_id=? AND space_id=? AND employee_id=? AND active=1`,
  actor.tenant_id, actor.space_id, employeeId);
  const binding = router && db.installation(actor.tenant_id, employeeId);
  if (!router || !binding) return undefined;
  const managed = getManagedUnits(db, actor.tenant_id, employeeId).filter(unit => unit.parent_id !== null);
  if (managed.length) return digest(JSON.stringify([
    actor.tenant_id, employeeId, router.agent_id, managed.map(unit => [unit.unit_id, unit.revision]),
    binding.installation_id, binding.incarnation_id, binding.grant_id,
  ]));
}

export function createPrivateChannel(db: OfficeDb, actor: EmployeeRow, input: CreatePrivateChannel): { channel: { entity_type: 'channel'; id: string } } {
  requireChannels(db);
  requireOffice(isCompanyHead(db, actor), 'NOT_FOUND', missing);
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
  return Boolean(db.get("SELECT 1 FROM conversations WHERE tenant_id=? AND conversation_id=? AND kind <> 'dm'",tenantId,conversationId));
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
  const principal = employeePrincipal(actor.employee_id);
  const rows = db.all<{ requestId: string | null; messageId: string; conversationId: string; channelId: string; threadId: string | null;
      content: string; roomTitle: string; unread: number }>(`
    WITH visible_mentions AS (
    SELECT m.message_id AS messageId, c.conversation_id AS conversationId, channel.conversation_id AS channelId,
      CASE WHEN c.kind = 'thread' THEN c.conversation_id ELSE nested.conversation_id END AS threadId,
      m.content, channel.title || CASE WHEN c.kind = 'thread' THEN ' · Thread' ELSE '' END AS roomTitle,
      m.seq > COALESCE(r.last_read_seq, 0) AS unread,
      (SELECT o.request_id FROM outbox o JOIN installations i ON i.tenant_id = o.tenant_id
        AND i.employee_id = o.employee_id AND i.installation_id = o.installation_id AND i.incarnation_id = o.incarnation_id
        AND i.grant_id = o.grant_id AND i.revoked_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM operation_receipts hold
          WHERE hold.tenant_id = i.tenant_id AND hold.principal = ? AND hold.operation_key = i.employee_id
        )
        WHERE o.tenant_id = m.tenant_id AND o.employee_id = member.employee_id AND o.subject_type = 'message'
          AND o.subject_id = m.message_id AND o.handed_off_at IS NULL ORDER BY o.created_at, o.request_id LIMIT 1) AS requestId
    FROM channel_members member
    JOIN conversations channel ON channel.tenant_id = member.tenant_id AND channel.conversation_id = member.channel_id
      AND channel.kind = 'channel'
    JOIN conversations c ON c.tenant_id = channel.tenant_id AND
      (c.conversation_id = channel.conversation_id OR c.kind = 'thread' AND c.channel_id = channel.conversation_id)
    JOIN messages m ON m.tenant_id = c.tenant_id AND m.conversation_id = c.conversation_id
    LEFT JOIN conversations nested ON nested.tenant_id = m.tenant_id AND c.kind = 'channel'
      AND nested.kind = 'thread' AND nested.channel_id = c.conversation_id AND nested.root_message_id = m.message_id
    LEFT JOIN messages root ON root.tenant_id = c.tenant_id AND root.conversation_id = channel.conversation_id
      AND root.message_id = c.root_message_id
    LEFT JOIN read_states r ON r.tenant_id = c.tenant_id AND r.conversation_id = c.conversation_id AND r.principal = ?
    WHERE member.tenant_id = ? AND member.employee_id = ? AND m.author <> ?
      AND CASE WHEN c.kind = 'thread' THEN root.seq ELSE m.seq END >= member.read_from_seq
      AND EXISTS (SELECT 1 FROM json_each(m.mentions) mention WHERE mention.value = member.employee_id)
    ORDER BY requestId IS NULL, m.created_at, m.message_id)
    SELECT * FROM visible_mentions WHERE unread OR requestId IS NOT NULL`, STAFFING_HOLD_PRINCIPAL, principal, actor.tenant_id, actor.employee_id, principal);
  return rows.flatMap(row => {
    if (row.requestId && db.receipt(actor.tenant_id, mentionAuthority, digest(row.requestId))) return [];
    return [row];
  });
}

type FollowState = 'uninvolved' | 'following' | 'unfollowed';

export function threadFollowState(db: OfficeDb, tenantId: string, conversationId: string, principal: string): FollowState {
  return db.get<{ follow_state: FollowState }>(`SELECT follow_state FROM read_states
    WHERE tenant_id = ? AND conversation_id = ? AND principal = ?`, tenantId, conversationId, principal)?.follow_state ?? 'uninvolved';
}

export function followOnParticipation(db: OfficeDb, tenantId: string, threadId: string, principal: string): void {
  db.run(`INSERT INTO read_states (tenant_id, conversation_id, principal, last_read_seq, follow_state)
    VALUES (?, ?, ?, 0, 'following') ON CONFLICT (tenant_id, conversation_id, principal)
    DO UPDATE SET follow_state = 'following' WHERE follow_state = 'uninvolved'`, tenantId, threadId, principal);
}

export function followedThreadUpdates(db: OfficeDb, actor: EmployeeRow, attentionRooms: ReadonlySet<string>) {
  const principal = employeePrincipal(actor.employee_id);
  return db.all<{ id: string; title: string; unread: number }>(`
    SELECT thread.conversation_id AS id, channel.title, COUNT(reply.message_id) AS unread
    FROM read_states r
    JOIN conversations thread ON thread.tenant_id = r.tenant_id AND thread.conversation_id = r.conversation_id AND thread.kind = 'thread'
    JOIN conversations channel ON channel.tenant_id = thread.tenant_id AND channel.conversation_id = thread.channel_id AND channel.kind = 'channel'
    JOIN channel_members member ON member.tenant_id = channel.tenant_id AND member.channel_id = channel.conversation_id
      AND member.employee_id = ?
    JOIN messages root ON root.tenant_id = channel.tenant_id AND root.conversation_id = channel.conversation_id
      AND root.message_id = thread.root_message_id AND root.seq >= member.read_from_seq
    JOIN messages reply ON reply.tenant_id = thread.tenant_id AND reply.conversation_id = thread.conversation_id
      AND reply.seq > r.last_read_seq AND reply.author <> r.principal
    WHERE r.tenant_id = ? AND r.principal = ? AND r.follow_state = 'following'
    GROUP BY thread.conversation_id ORDER BY MAX(reply.created_at) DESC, thread.conversation_id`,
  actor.employee_id, actor.tenant_id, principal).filter(row => !attentionRooms.has(row.id));
}

export function setSubscription(db: OfficeDb, tenantId: string, conversationId: string, principal: string, subscribed: boolean) {
  channelScope(db,tenantId,conversationId,principal,'thread');
  requireOffice(typeof subscribed==='boolean','INVALID_INPUT','Choose whether to subscribe.');
  const state = subscribed ? 'following' : 'unfollowed';
  if (threadFollowState(db, tenantId, conversationId, principal) !== state) {
    db.run(`INSERT INTO read_states(tenant_id,conversation_id,principal,last_read_seq,follow_state) VALUES(?,?,?,0,?)
      ON CONFLICT(tenant_id,conversation_id,principal) DO UPDATE SET follow_state=excluded.follow_state`,
    tenantId,conversationId,principal,state);
    db.bumpHome(tenantId,[principal.slice('employee:'.length)]);
  }
  return {subscribed};
}
