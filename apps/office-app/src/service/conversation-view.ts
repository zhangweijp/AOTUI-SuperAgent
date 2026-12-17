import type { EntityRef } from '../contracts.js';
import { channelScope, isChannelConversation, threadFollowState } from './channels.js';
import { otherEmployee } from './chat.js';
import { employeePrincipal, HUMAN, iso, type EmployeeRow, type OfficeDb, requireOffice } from './database.js';
import { awaitsFormalDelivery, deliveryReceipt, getConversation, getVisibleMessage, ownsFormalDelivery, visibleLinks,
  type MessageRow, type TaskRow } from './read-model.js';

export interface ConversationWindow {
  history: readonly number[];
  anchor: number | null;
}

export const emptyWindow: ConversationWindow = Object.freeze({ history: [], anchor: null });
const RECENT = 5;
const CAPACITY = 40;

function readyDeliveryTasks(db: OfficeDb, actor: EmployeeRow, visible: readonly MessageRow[]) {
  const ownerMessageIds = visible.filter(message => message.author === HUMAN).map(message => message.message_id);
  if (!ownerMessageIds.length) return [];
  const roots = db.all<TaskRow & { origin_message_id: string }>(`SELECT * FROM tasks WHERE tenant_id = ?
    AND origin_message_id IN (${ownerMessageIds.map(() => '?').join(', ')}) AND status IN ('accepted', 'cancelled')
    ORDER BY updated_at DESC, task_id`, actor.tenant_id, ...ownerMessageIds);
  return roots.filter(task => awaitsFormalDelivery(db, task, actor.employee_id, deliveryReceipt(db, task))).slice(0, RECENT)
    .map(task => ({ taskId: task.task_id, title: task.title, originMessageId: task.origin_message_id }));
}

export function hasOutstandingDeliveries(db: OfficeDb, actor: EmployeeRow, conversationId: string): boolean {
  const roots = db.all<TaskRow>(`SELECT t.* FROM messages m JOIN tasks t
    ON t.tenant_id = m.tenant_id AND t.origin_message_id = m.message_id
    WHERE m.tenant_id = ? AND m.conversation_id = ? AND m.author = ?
      AND t.parent_id IS NULL AND t.status IN ('accepted', 'cancelled')
      AND (t.reviewer_id = ? OR t.assignee_id = ?)
      AND NOT EXISTS (SELECT 1 FROM human_deliveries d WHERE d.tenant_id = t.tenant_id
        AND d.root_task_id = t.task_id AND d.terminal_revision = t.revision
        AND d.human_target = m.author AND d.status = 'delivered')`,
  actor.tenant_id, conversationId, HUMAN, actor.employee_id, actor.employee_id);
  return roots.some(root => ownsFormalDelivery(root, actor.employee_id));
}

function lastRead(db: OfficeDb, tenantId: string, id: string, principal: string): number {
  return db.get<{ last_read_seq: number }>(
    'SELECT last_read_seq FROM read_states WHERE tenant_id = ? AND conversation_id = ? AND principal = ?',
    tenantId, id, principal)?.last_read_seq ?? 0;
}

export function extendConversation(db: OfficeDb, actor: EmployeeRow, conversationId: string, window: ConversationWindow,
  anchor: EntityRef, direction: 'before' | 'after' | 'around', count = RECENT,
  protectedHistory?: ReadonlySet<number>): ConversationWindow & { capacityLimited: boolean } {
  const tenantId = actor.tenant_id;
  const principal = employeePrincipal(actor.employee_id);
  const room = isChannelConversation(db,tenantId,conversationId) ? channelScope(db,tenantId,conversationId,principal) : null;
  if (!room) getConversation(db,tenantId,conversationId,principal);
  const start=room?.readFromSeq??1;
  requireOffice(anchor.entity_type === 'message', 'NOT_FOUND', 'The anchor is unavailable.');
  const chosen = getVisibleMessage(db, tenantId, anchor.id, principal);
  requireOffice(chosen.conversation_id === conversationId, 'NOT_FOUND', 'The anchor is unavailable.');
  requireOffice(Number.isSafeInteger(count) && count >= 1 && count <= 20, 'INVALID_INPUT', 'Load 1–20 messages at a time.');
  const base = 'SELECT seq FROM messages WHERE tenant_id = ? AND conversation_id = ? AND seq >= ?';
  const requested = direction === 'around' ? db.all<{ seq: number }>(
    base + ' AND seq BETWEEN ? AND ? ORDER BY seq', tenantId, conversationId, start, chosen.seq - 2, chosen.seq + 2) :
    db.all<{ seq: number }>(base + (direction === 'before' ? ' AND seq < ? ORDER BY seq DESC LIMIT ?' : ' AND seq > ? ORDER BY seq LIMIT ?'),
      tenantId, conversationId, start, chosen.seq, count);
  const read = lastRead(db, tenantId, conversationId, principal);
  const recent = new Set(db.all<{ seq: number }>(base + ' ORDER BY seq DESC LIMIT ?', tenantId, conversationId, start, RECENT).map(message => message.seq));
  const selected = new Set(window.history.filter(seq=>seq>=start));
  function addHistory(seq: number): boolean {
    if (selected.has(seq)) return true;
    if (selected.size >= CAPACITY - RECENT) {
      const removable = [...selected].sort((left, right) => left - right).find(candidate =>
        candidate <= read && !recent.has(candidate) && !protectedHistory?.has(candidate) && Math.abs(candidate - chosen.seq) > 2);
      if (removable === undefined) return false;
      selected.delete(removable);
    }
    selected.add(seq);
    return true;
  }
  requireOffice(addHistory(chosen.seq), 'CONVERSATION_CAPACITY', 'Read earlier messages before expanding around a new anchor.');
  let capacityLimited = false;
  for (const { seq } of requested) {
    if (recent.has(seq) || addHistory(seq)) continue;
    capacityLimited = true;
    break;
  }
  return { history: Array.from(selected).sort((left, right) => left - right), anchor: chosen.seq, capacityLimited };
}

export function conversationView(db: OfficeDb, actor: EmployeeRow, id: string, window: ConversationWindow) {
  const tenantId = actor.tenant_id;
  const principal = employeePrincipal(actor.employee_id);
  const room = isChannelConversation(db,tenantId,id) ? channelScope(db,tenantId,id,principal) : null;
  const conversation = room ?? getConversation(db, tenantId, id, principal);
  const start = room?.readFromSeq ?? 1;
  const counterpartId = room ? null : otherEmployee(getConversation(db,tenantId,id,principal), principal);
  const counterpart = counterpartId === null ? null : db.employee(tenantId, counterpartId, false);
  const last = Math.max(start-1,lastRead(db, tenantId, id, principal));
  const base = 'SELECT * FROM messages WHERE tenant_id = ? AND conversation_id = ? AND seq >= ?';
  const recent = db.all<MessageRow>(base + ' ORDER BY seq DESC LIMIT ?', tenantId, id, start, RECENT).reverse();
  requireOffice(window.history.length <= CAPACITY - RECENT && window.history.every(seq => Number.isSafeInteger(seq) && seq > 0),
    'INVALID_OBSERVATION', 'The history window is invalid.');
  const history = window.history.length === 0 ? [] : db.all<MessageRow>(
    base + ' AND seq IN (' + window.history.map(() => '?').join(', ') + ') ORDER BY seq', tenantId, id, start, ...window.history);
  const visible = [...new Map([...recent, ...history].map(row => [row.seq, row])).values()].sort((left, right) => left.seq - right.seq);
  const firstUnseen = db.get<{ first: number | null }>(`SELECT MIN(seq) AS first FROM messages WHERE tenant_id = ?
    AND conversation_id = ? AND seq > ? AND author <> ?${visible.length ? ' AND seq NOT IN (' + visible.map(() => '?').join(', ') + ')' : ''}`,
  tenantId, id, last, principal, ...visible.map(message => message.seq))?.first ?? conversation.last_seq + 1;
  const unread = db.get<{ count: number }>(
    'SELECT COUNT(*) AS count FROM messages WHERE tenant_id = ? AND conversation_id = ? AND seq > ? AND author <> ?',
    tenantId, id, last, principal)?.count ?? 0;
  const recentSeq = new Set(recent.map(message => message.seq));
  const deliveries = !room && counterpartId === null && visible.length ? db.all<{
    messageId: string; taskId: string; title: string; receiptId: string; terminalRevision: number;
  }>(`SELECT d.delivered_message_id AS messageId, d.root_task_id AS taskId, t.title, d.receipt_id AS receiptId,
    d.terminal_revision AS terminalRevision
    FROM human_deliveries d JOIN tasks t ON t.tenant_id = d.tenant_id AND t.task_id = d.root_task_id
    WHERE d.tenant_id = ? AND d.human_target = ? AND d.status = 'delivered'
      AND d.delivered_message_id IN (${visible.map(() => '?').join(', ')})`,
  tenantId, HUMAN, ...visible.map(message => message.message_id)) : [];
  const deliveryByMessage = new Map(deliveries.map(delivery => [delivery.messageId, delivery]));
  const threads = room?.kind === 'channel' && visible.length ? db.all<{root_message_id:string;conversation_id:string}>(
    'SELECT root_message_id,conversation_id FROM conversations WHERE tenant_id=? AND channel_id=? AND root_message_id IN (' +
      visible.map(()=>'?').join(',')+')',tenantId,id,...visible.map(row=>row.message_id)) : [];
  const threadsByRoot = new Map(threads.map(thread=>[thread.root_message_id,thread.conversation_id]));
  const root = room?.kind === 'thread' ? getVisibleMessage(db,tenantId,room.root_message_id,principal) : null;
  const messages = visible.map(row => {
    const quote = row.quoted_context === null ? null : JSON.parse(row.quoted_context) as { sourceLabel: string; excerpt: string };
    return {
      target: { entity_type: 'message' as const, id: row.message_id },
      seq: row.seq - start + 1,
      ...(threadsByRoot.has(row.message_id) && {thread:{entity_type:'thread' as const,id:threadsByRoot.get(row.message_id)!}}),
      author: row.author === HUMAN ? 'Owner' : db.employee(tenantId, row.author.slice('employee:'.length), false).name,
      rootSource: room === null && row.author === HUMAN,
      content: row.content,
      createdAt: iso(row.created_at),
      read: row.author === principal ? 'sent' as const : row.seq <= last ? 'read' as const : 'unread' as const,
      recent: recentSeq.has(row.seq),
      links: visibleLinks(db, tenantId, principal, row.links),
      share: quote ? { sourceLabel: quote.sourceLabel, excerpt: quote.excerpt } : null,
      delivery: deliveryByMessage.get(row.message_id) ?? null,
    };
  });
  return {
    conversationId: id,
    name: room ? room.displayTitle + (room.kind==='thread'?' · Thread':'') : counterpart?.name ?? 'Owner',
    ...(room && {room: {kind:room.kind, description:room.description, readFromSeq:room.readFromSeq,
      subscribed: threadFollowState(db, tenantId, id, principal) === 'following',
      ...(root && {root:{target:{entity_type:'message' as const,id:root.message_id},content:root.content}}),
    }}),
    canSend: counterpart === null || counterpart.active === 1,
    lastReadSeq: last,
    observedContiguousSeq: firstUnseen - 1,
    total: Math.max(0,conversation.last_seq - start + 1),
    unread,
    messages,
    readyDeliveries: !room && counterpartId === null ? readyDeliveryTasks(db, actor, visible) : [],
  };
}
