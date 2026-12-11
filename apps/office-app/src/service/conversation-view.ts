import type { EntityRef } from '../contracts.js';
import { otherEmployee } from './chat.js';
import { employeePrincipal, HUMAN, iso, type EmployeeRow, type OfficeDb, requireOffice } from './database.js';
import { getConversation, getMessage, visibleLinks, type MessageRow } from './read-model.js';

export interface ConversationWindow {
  history: readonly number[];
  anchor: number | null;
}

export const emptyWindow: ConversationWindow = Object.freeze({ history: [], anchor: null });
const RECENT = 5;
const CAPACITY = 40;

function lastRead(db: OfficeDb, tenantId: string, id: string, principal: string): number {
  return db.get<{ last_read_seq: number }>(
    'SELECT last_read_seq FROM read_states WHERE tenant_id = ? AND conversation_id = ? AND principal = ?',
    tenantId, id, principal)?.last_read_seq ?? 0;
}

export function extendConversation(db: OfficeDb, actor: EmployeeRow, conversationId: string, window: ConversationWindow,
  anchor: EntityRef, direction: 'before' | 'after' | 'around', count = RECENT): ConversationWindow & { capacityLimited: boolean } {
  const tenantId = actor.tenant_id;
  const principal = employeePrincipal(actor.employee_id);
  const conversation = getConversation(db, tenantId, conversationId, principal);
  requireOffice(anchor.entity_type === 'message', 'NOT_FOUND', 'The anchor is unavailable.');
  const chosen = getMessage(db, tenantId, anchor.id, principal);
  requireOffice(chosen.conversation_id === conversationId, 'NOT_FOUND', 'The anchor is unavailable.');
  requireOffice(Number.isSafeInteger(count) && count >= 1 && count <= 20, 'INVALID_INPUT', 'Load 1–20 messages at a time.');
  const base = 'SELECT seq FROM messages WHERE tenant_id = ? AND conversation_id = ?';
  const requested = direction === 'around' ? db.all<{ seq: number }>(
    base + ' AND seq BETWEEN ? AND ? ORDER BY seq', tenantId, conversationId, chosen.seq - 2, chosen.seq + 2) :
    db.all<{ seq: number }>(base + (direction === 'before' ? ' AND seq < ? ORDER BY seq DESC LIMIT ?' : ' AND seq > ? ORDER BY seq LIMIT ?'),
      tenantId, conversationId, chosen.seq, count);
  const read = lastRead(db, tenantId, conversationId, principal);
  const recent = new Set(db.all<{ seq: number }>(base + ' ORDER BY seq DESC LIMIT ?', tenantId, conversationId, RECENT).map(message => message.seq));
  const selected = new Set(window.history);
  function addHistory(seq: number): boolean {
    if (selected.has(seq)) return true;
    if (selected.size >= CAPACITY - RECENT) {
      const removable = [...selected].sort((left, right) => left - right).find(candidate =>
        candidate <= read && !recent.has(candidate) && Math.abs(candidate - chosen.seq) > 2);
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
  const conversation = getConversation(db, tenantId, id, principal);
  const counterpartId = otherEmployee(conversation, principal);
  const counterpart = counterpartId === null ? null : db.employee(tenantId, counterpartId, false);
  const last = lastRead(db, tenantId, id, principal);
  const base = 'SELECT * FROM messages WHERE tenant_id = ? AND conversation_id = ?';
  const recent = db.all<MessageRow>(base + ' ORDER BY seq DESC LIMIT ?', tenantId, id, RECENT).reverse();
  requireOffice(window.history.length <= CAPACITY - RECENT && window.history.every(seq => Number.isSafeInteger(seq) && seq > 0),
    'INVALID_OBSERVATION', 'The history window is invalid.');
  const history = window.history.length === 0 ? [] : db.all<MessageRow>(
    base + ' AND seq IN (' + window.history.map(() => '?').join(', ') + ') ORDER BY seq', tenantId, id, ...window.history);
  const visible = [...new Map([...recent, ...history].map(row => [row.seq, row])).values()].sort((left, right) => left.seq - right.seq);
  const firstUnseen = db.get<{ first: number | null }>(`SELECT MIN(seq) AS first FROM messages WHERE tenant_id = ?
    AND conversation_id = ? AND seq > ? AND author <> ?${visible.length ? ' AND seq NOT IN (' + visible.map(() => '?').join(', ') + ')' : ''}`,
  tenantId, id, last, principal, ...visible.map(message => message.seq))?.first ?? conversation.last_seq + 1;
  const unread = db.get<{ count: number }>(
    'SELECT COUNT(*) AS count FROM messages WHERE tenant_id = ? AND conversation_id = ? AND seq > ? AND author <> ?',
    tenantId, id, last, principal)?.count ?? 0;
  const recentSeq = new Set(recent.map(message => message.seq));
  const deliveries = counterpartId === null && visible.length ? db.all<{
    messageId: string; taskId: string; title: string; receiptId: string; terminalRevision: number;
  }>(`SELECT d.delivered_message_id AS messageId, d.root_task_id AS taskId, t.title, d.receipt_id AS receiptId,
    d.terminal_revision AS terminalRevision
    FROM human_deliveries d JOIN tasks t ON t.tenant_id = d.tenant_id AND t.task_id = d.root_task_id
    WHERE d.tenant_id = ? AND d.human_target = ? AND d.status = 'delivered'
      AND d.delivered_message_id IN (${visible.map(() => '?').join(', ')})`,
  tenantId, HUMAN, ...visible.map(message => message.message_id)) : [];
  const deliveryByMessage = new Map(deliveries.map(delivery => [delivery.messageId, delivery]));
  const messages = visible.map(row => {
    const quote = row.quoted_context === null ? null : JSON.parse(row.quoted_context) as { sourceLabel: string; excerpt: string };
    return {
      target: { entity_type: 'message' as const, id: row.message_id },
      seq: row.seq,
      author: row.author === HUMAN ? 'Owner' : db.employee(tenantId, row.author.slice('employee:'.length), false).name,
      rootSource: actor.role === 'chief' && row.author === HUMAN,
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
    name: counterpart?.name ?? 'Owner',
    canSend: counterpart === null || counterpart.active === 1,
    lastReadSeq: last,
    observedContiguousSeq: firstUnseen - 1,
    total: conversation.last_seq,
    unread,
    messages,
  };
}
