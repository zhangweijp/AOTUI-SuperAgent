import type { ChannelRef, PrivateChannelSeed } from '../contracts.js';
import { employeePrincipal, requireOffice, text, type OfficeDb } from './database.js';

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
