import { executionAllowed, verifyTask } from './plans.js';
import { randomUUID } from 'node:crypto';
import type { ChiefMessageItem, ChiefMessagesPage, ChiefMessagesQuery, ChiefQuotedContextInput, ChannelRef, EntityRef,
  SendChiefMessageInput, SendChiefMessageResponse } from '../contracts.js';
import { channelReaders, channelScope, followOnParticipation, isChannelConversation } from './channels.js';
import { employeePrincipal, HUMAN, iso, type EmployeeRow, type OfficeDb, parseTime, requireOffice, text } from './database.js';
import { checkedLinks, getConversation, getMessage, getVisibleMessage, getTask, isTerminal, memberOf, ownsFormalDelivery, rootAnchor, unresolvedChildren,
  type ConversationRow, type MessageRow, type TaskRow } from './read-model.js';

export function findDm(db: OfficeDb, tenantId: string, principal: string, counterpart: string): ConversationRow | undefined {
  const [first, second] = [principal, counterpart].sort();
  return db.get<ConversationRow>(`SELECT * FROM conversations WHERE tenant_id = ? AND participant_a = ? AND participant_b = ?`,
    tenantId, first, second);
}

export function ensureDm(db: OfficeDb, tenantId: string, principal: string, counterpart: string): ConversationRow {
  const existing = findDm(db, tenantId, principal, counterpart);
  if (existing) return existing;
  const [first, second] = [principal, counterpart].sort();
  requireOffice(first !== second, 'INVALID_INPUT', 'A direct message requires two different participants.');
  const id = randomUUID();
  db.run(`INSERT INTO conversations (tenant_id, conversation_id, participant_a, participant_b, updated_at)
    VALUES (?, ?, ?, ?, ?)`, tenantId, id, first, second, db.now());
  return getConversation(db, tenantId, id, principal);
}

export function openEmployeeDm(db: OfficeDb, actor: EmployeeRow, employeeId: string): string {
  const target = db.employee(actor.tenant_id, employeeId);
  return ensureDm(db, actor.tenant_id, employeePrincipal(actor.employee_id), employeePrincipal(target.employee_id)).conversation_id;
}

export function otherEmployee(conversation: ConversationRow, principal: string): string | null {
  const other = conversation.participant_a === principal ? conversation.participant_b : conversation.participant_a;
  return other === HUMAN ? null : other.slice('employee:'.length);
}

type MessageConversation = Pick<ConversationRow,'tenant_id'|'conversation_id'|'last_seq'>;

export function writeMessage(db: OfficeDb, conversation: MessageConversation, author: string, content: string, links: EntityRef[],
  mentions: string[], quotedContext?: ChiefQuotedContextInput): MessageRow {
  const time = db.now();
  const seq = db.get<{ last_seq: number }>(`UPDATE conversations SET last_seq = last_seq + 1, updated_at = ?
    WHERE tenant_id = ? AND conversation_id = ? RETURNING last_seq`,
  time, conversation.tenant_id, conversation.conversation_id);
  requireOffice(seq, 'NOT_FOUND', 'The requested object is unavailable.');
  const id = randomUUID();
  db.run(`INSERT INTO messages (tenant_id, message_id, conversation_id, seq, author, content, links, mentions, quoted_context, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, conversation.tenant_id, id, conversation.conversation_id, seq.last_seq,
  author, content, JSON.stringify(links), JSON.stringify(mentions), quotedContext ? JSON.stringify(quotedContext) : null, time);
  const saved=db.get<MessageRow>('SELECT * FROM messages WHERE tenant_id=? AND message_id=?',conversation.tenant_id,id);
  requireOffice(saved,'OFFICE_STORAGE_ERROR','Could not read back the stored message.');
  return saved;
}

function validateQuote(db: OfficeDb, tenantId: string, value: ChiefQuotedContextInput): ChiefQuotedContextInput {
  text(value.sourceLabel, 'source label', 512);
  text(value.excerpt, 'excerpt', 4096);
  parseTime(value.capturedAt);
  if (value.sourceKind === 'audit_message') {
    const { sourceConversationId, sourceMessageId, sourceLabel, excerpt, capturedAt } = value;
    text(sourceMessageId, 'message ID');
    text(sourceConversationId, 'conversation ID');
    requireOffice(value.sourceTaskId === undefined, 'INVALID_INPUT', 'An audit message excerpt requires a conversation and message.');
    const source = getMessage(db, tenantId, sourceMessageId, HUMAN, true);
    requireOffice(source.conversation_id === sourceConversationId && source.content.includes(excerpt),
      'NOT_FOUND', 'The requested excerpt is unavailable.');
    return { sourceKind: 'audit_message', sourceConversationId, sourceMessageId, sourceLabel, excerpt, capturedAt };
  }
  requireOffice(value.sourceKind === 'task' && value.sourceConversationId === undefined && value.sourceMessageId === undefined,
    'INVALID_INPUT', 'A task excerpt requires a task.');
  const { sourceTaskId, sourceLabel, excerpt, capturedAt } = value;
  text(sourceTaskId, 'task ID');
  const task = getTask(db, tenantId, sourceTaskId);
  const requirement = db.get<{ brief: string }>('SELECT brief FROM requirements WHERE tenant_id = ? AND task_id = ? AND req_version = ?',
    tenantId, task.task_id, task.req_version);
  const submission = db.get<{ result: string }>('SELECT result FROM submissions WHERE tenant_id = ? AND submission_id = ?',
    tenantId, task.latest_submission_id);
  requireOffice([task.title, requirement?.brief, submission?.result].some(source => source?.includes(excerpt)),
    'NOT_FOUND', 'The requested excerpt is unavailable.');
  return { sourceKind: 'task', sourceTaskId, sourceLabel, excerpt, capturedAt };
}

export function chiefMessage(db: OfficeDb, row: MessageRow): ChiefMessageItem {
  const tenantId = row.tenant_id;
  const sender = row.author === HUMAN ? null : db.employee(tenantId, row.author.slice('employee:'.length), false);
  const delivery = db.get<{ root_task_id: string }>('SELECT root_task_id FROM human_deliveries WHERE tenant_id = ? AND delivered_message_id = ?',
    tenantId, row.message_id);
  const attention = row.author === HUMAN ? db.get<{ accepted_at: number | null; handed_off_at: number | null }>(
    "SELECT accepted_at, handed_off_at FROM outbox WHERE tenant_id = ? AND subject_type = 'message' AND subject_id = ?", tenantId, row.message_id) : null;
  const draft = db.get<TaskRow & { draft_submission_id: string; draft_version: number; draft_requirement: number }>(
    `SELECT t.*, s.submission_id AS draft_submission_id, s.sub_version AS draft_version, s.req_version AS draft_requirement
    FROM submissions s JOIN tasks t USING (tenant_id, task_id) WHERE s.tenant_id = ? AND s.delivery_message_id = ?`, tenantId, row.message_id);
  let draftReview: ChiefMessageItem['draftReview'];
  if (draft) {
    const status = draft.latest_submission_id !== draft.draft_submission_id ? 'superseded' :
      draft.status === 'cancelled' || draft.status === 'assigned' || draft.held ? 'closed' : draft.status;
    draftReview = { ...(draft.review_kind==='plan' && {isPlan:true}), taskId: draft.task_id, taskRevision: draft.revision, reqVersion: draft.draft_requirement,
      submissionId: draft.draft_submission_id, submissionVersion: draft.draft_version, status,
      canAccept: status === 'pending_review' && !unresolvedChildren(db, draft) && executionAllowed(db,draft) };
  }
  return {
    messageId: row.message_id,
    conversationId: row.conversation_id,
    seq: row.seq,
    sender: sender ? { kind: 'agent', employeeId: sender.employee_id, displayName: sender.name } :
      { kind: 'human_owner', employeeId: null, displayName: 'Owner' },
    content: row.content,
    createdAt: iso(row.created_at),
    quotedContext: row.quoted_context ? { ...JSON.parse(row.quoted_context) as ChiefQuotedContextInput, accessGrantCreated: false } : null,
    linkedRootTasks: db.all<TaskRow>(`SELECT * FROM tasks WHERE tenant_id = ? AND origin_message_id = ? AND review_kind='deliverable'
      ORDER BY created_at, task_id`, tenantId, row.message_id).map(task => rootAnchor(db, task)),
    deliveredForRootTaskId: delivery?.root_task_id ?? null,
    ...(draftReview && { draftReview }),
    dispatchState: row.author === HUMAN ? attention?.handed_off_at != null ? 'handoff_completed' :
      attention?.accepted_at != null ? 'host_accepted' : 'saved' : null,
  };
}

export function sendChiefMessage(db: OfficeDb, tenantId: string, input: SendChiefMessageInput, binding?: string): SendChiefMessageResponse {
  text(input.content, 'message content', 16384);
  const chief = db.chief(tenantId);
  const counterpart = employeePrincipal(chief.employee_id);
  if (binding !== undefined) text(binding, 'channel binding', 128);
  const intent = { ...(binding && { binding }), kind: 'send_chief_message', to: counterpart, content: input.content, quotedContext: input.quotedContext };
  const original = db.operation(tenantId, HUMAN, input.operationKey, intent, () => {
    const quotedContext = input.quotedContext ? validateQuote(db, tenantId, input.quotedContext) : undefined;
    const conversation = ensureDm(db, tenantId, HUMAN, counterpart);
    const row = writeMessage(db, conversation, HUMAN, input.content, [], [], quotedContext);
    if (binding) db.run('INSERT INTO chief_message_sources VALUES (?,?,?)', tenantId, row.message_id, binding);
    db.bumpHome(tenantId, [chief.employee_id]);
    db.enqueue(tenantId, chief.employee_id, 'message', row.message_id);
    return { messageId: row.message_id };
  });
  const message = chiefMessage(db, getMessage(db, tenantId, original.messageId, HUMAN));
  return { message, asOf: iso(db.now()) };
}

// Host-only ordered feed. Never expose the binding to the employee worker or Human API.
export function chiefFeed(db: OfficeDb, tenantId: string, after?: number) {
  const chief = db.chief(tenantId);
  const dm = findDm(db, tenantId, HUMAN, employeePrincipal(chief.employee_id));
  const items = !dm || after === undefined ? [] : db.all<{
    seq: number; messageId: string; owner: number; content: string; binding: string | null;
  }>(`SELECT m.seq, m.message_id AS messageId, m.author = ? AS owner, m.content, s.binding
      FROM messages m LEFT JOIN chief_message_sources s USING (tenant_id,message_id)
      WHERE m.tenant_id=? AND m.conversation_id=? AND m.seq>? ORDER BY m.seq LIMIT 100`,
    HUMAN, tenantId, dm.conversation_id, after);
  return { conversationId: dm?.conversation_id, lastSeq: dm?.last_seq ?? 0, items };
}

export function listChiefMessages(db: OfficeDb, tenantId: string, query: ChiefMessagesQuery = {}): ChiefMessagesPage {
  const chief = db.chief(tenantId);
  const conversation = findDm(db, tenantId, HUMAN, employeePrincipal(chief.employee_id));
  const limit = query.limit ?? 50;
  const direction = query.direction ?? 'before';
  requireOffice(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100 && (direction === 'before' || direction === 'after'),
    'INVALID_INPUT', 'Use a page size from 1 to 100 and a valid direction.');
  const asOf = iso(db.now());
  if (!conversation) return { items: [], nextCursor: null, hasMore: false, asOf };
  let anchor = direction === 'before' ? conversation.last_seq + 1 : 0;
  if (query.cursor !== undefined) {
    text(query.cursor, 'message cursor', 1024);
    const match = /^([A-Za-z0-9_-]+)$/.test(query.cursor);
    const decoded = match ? Buffer.from(query.cursor, 'base64url').toString('utf8').split(':') : [];
    requireOffice(decoded.length === 3 && decoded[0] === conversation.conversation_id && decoded[1] === direction &&
      /^[1-9][0-9]*$/.test(decoded[2] ?? ''), 'INVALID_CURSOR', 'The cursor does not belong to this conversation and direction.');
    anchor = Number(decoded[2]);
    requireOffice(Number.isSafeInteger(anchor), 'INVALID_CURSOR', 'The message cursor is invalid.');
  }
  const comparison = direction === 'before' ? 'seq < ? ORDER BY seq DESC' : 'seq > ? ORDER BY seq ASC';
  const page = db.all<MessageRow>(`SELECT * FROM messages WHERE tenant_id = ? AND conversation_id = ? AND ${comparison}
    LIMIT ?`, tenantId, conversation.conversation_id, anchor, limit + 1);
  const hasMore = page.length > limit;
  const items = page.slice(0, limit);
  const boundary = items.at(-1);
  const nextCursor = hasMore && boundary ? Buffer.from([conversation.conversation_id, direction, boundary.seq].join(':')).toString('base64url') : null;
  if (direction === 'before') items.reverse();
  return { items: items.map(row => chiefMessage(db, row)), nextCursor, hasMore, asOf };
}

export interface AgentMessageInput {
  operationKey: string;
  content: string;
  requestAttention: boolean;
  links?: readonly EntityRef[];
  mentions?: readonly EntityRef[];
  deliveryFor?: EntityRef;
}

export interface AgentMessageReceipt {
  messageId: string;
  seq: number;
  receiptId?: string;
  message?: EntityRef;
  thread?: ChannelRef;
}

export function markRead(db: OfficeDb, conversation: MessageConversation, principal: string, observed: number): number {
  requireOffice(Number.isSafeInteger(observed) && observed >= 0 && observed <= conversation.last_seq,
    'INVALID_OBSERVATION', 'Inspect the conversation again.');
  const row = db.get<{ last_read_seq: number }>(`INSERT INTO read_states (tenant_id, conversation_id, principal, last_read_seq)
    VALUES (?, ?, ?, ?) ON CONFLICT (tenant_id, conversation_id, principal) DO UPDATE
    SET last_read_seq = MAX(last_read_seq, excluded.last_read_seq) RETURNING last_read_seq`,
  conversation.tenant_id, conversation.conversation_id, principal, observed);
  requireOffice(row, 'OFFICE_STORAGE_ERROR', 'Could not update the current read position.');
  return row.last_read_seq;
}

function checkDelivery(db: OfficeDb, actor: EmployeeRow, conversation: ConversationRow, target: EntityRef): TaskRow {
  requireOffice(target.entity_type === 'task' && memberOf(conversation, HUMAN),
    'NOT_FOUND', 'The requested delivery is unavailable.');
  const task = getTask(db, actor.tenant_id, target.id);
  requireOffice(task.parent_id === null && ownsFormalDelivery(task, actor.employee_id) && task.origin_message_id !== null,
    'NOT_FOUND', 'The requested delivery is unavailable.');
  const original = getMessage(db, actor.tenant_id, task.origin_message_id, employeePrincipal(actor.employee_id));
  requireOffice(original.author === HUMAN && original.conversation_id === conversation.conversation_id,
    'NOT_FOUND', 'The requested delivery is unavailable.');
  verifyTask(db,task);
  requireOffice(isTerminal(task) && task.cleanup_status !== 'cleanup_pending', 'NOT_DELIVERABLE',
    'The root task must be accepted or have its cancellation cleanup settled.');
  return task;
}

function sendPrivateMessage(db: OfficeDb, actor: EmployeeRow, conversationId: string, observed: number,
  input: AgentMessageInput, observedFloor: number | undefined): AgentMessageReceipt {
  const tenantId=actor.tenant_id, principal=employeePrincipal(actor.employee_id);
  const room=channelScope(db,tenantId,conversationId,principal);
  text(input.content,'message content',16384);
  requireOffice(typeof input.requestAttention==='boolean' && input.deliveryFor===undefined,'INVALID_INPUT',
    'Specify attention explicitly. Formal delivery only uses the original Owner DM.');
  const links=checkedLinks(db,tenantId,principal,input.links);
  const mentions=checkedLinks(db,tenantId,principal,input.mentions);
  requireOffice(typeof input.operationKey==='string' && /^[!-~]{1,128}$/.test(input.operationKey),'INVALID_INPUT','A valid operation key is required.');
  const attention=input.requestAttention;
  const recipient=attention ? mentions[0]?.id : undefined;
  requireOffice(mentions.length > 0 && mentions.every(ref => ref.id !== actor.employee_id) &&
    new Set(mentions.map(ref => ref.id)).size === mentions.length, 'INVALID_INPUT', 'Mention at least one distinct authorized recipient.');
  if (attention) requireOffice(mentions.length===1 && recipient!==actor.employee_id,'INVALID_INPUT',
    'Request attention for one other authorized member.');
  const intent={kind:'private_channel_send',conversationId,content:input.content,links,mentions,
    ...(attention && {requestAttention:true})};
  return db.operation<AgentMessageReceipt>(tenantId,principal,input.operationKey,intent,()=>{
    const nextReaders=channelReaders(db,tenantId,room,room.last_seq+1);
    requireOffice(mentions.every(ref=>ref.entity_type==='employee' && nextReaders.includes(ref.id)),
      'NOT_FOUND','The selected member is unavailable.');
    if (recipient) requireOffice(db.installation(tenantId,recipient),'NOT_FOUND','The selected member is unavailable.');
    const row=writeMessage(db,room,principal,input.content,links,mentions.map(ref=>ref.id));
    let thread:ChannelRef|undefined;
    if(room.kind==='channel') {
      thread={entity_type:'thread',id:randomUUID()};
      db.run(`INSERT INTO conversations (tenant_id,conversation_id,last_seq,updated_at,kind,channel_id,root_message_id)
        VALUES (?,?,0,?,'thread',?,?)`,tenantId,thread.id,db.now(),conversationId,row.message_id);
      followOnParticipation(db, tenantId, thread.id, principal);
    }
    else followOnParticipation(db, tenantId, conversationId, principal);
    if(observedFloor===room.readFromSeq && row.seq===Math.max(observed,room.readFromSeq-1)+1) markRead(db,{...room,last_seq:row.seq},principal,row.seq);
    db.bumpHome(tenantId,nextReaders);
    if (recipient) db.enqueue(tenantId,recipient,'message',row.message_id);
    return {messageId:row.message_id,seq:row.seq-room.readFromSeq+1,message:{entity_type:'message',id:row.message_id},...(thread&&{thread})};
  }, {recheck(saved) {
    const visible=getVisibleMessage(db,tenantId,saved.messageId,principal);
    requireOffice(visible.conversation_id===conversationId,'NOT_FOUND','The requested object is unavailable.');
    if(saved.thread) {
      const thread=channelScope(db,tenantId,saved.thread.id,principal,'thread');
      requireOffice(thread.channel_id===conversationId && thread.root_message_id===visible.message_id,'NOT_FOUND',
        'The requested object is unavailable.');
    }
  }});
}

export function sendAgentMessage(db: OfficeDb, actor: EmployeeRow, conversationId: string, observed: number,
  input: AgentMessageInput, observedFloor?: number): AgentMessageReceipt {
  const tenantId = actor.tenant_id;
  if (isChannelConversation(db,tenantId,conversationId)) return sendPrivateMessage(db,actor,conversationId,observed,input,observedFloor);
  const principal = employeePrincipal(actor.employee_id);
  const conversation = getConversation(db, tenantId, conversationId, principal);
  const other = otherEmployee(conversation, principal);
  if (other !== null) db.employee(tenantId, other);
  text(input.content, 'message content', 16384);
  requireOffice(typeof input.requestAttention === 'boolean', 'INVALID_INPUT', 'Specify whether this message requests attention.');
  const links = checkedLinks(db, tenantId, principal, input.links);
  const mentions = checkedLinks(db, tenantId, principal, input.mentions);
  requireOffice(mentions.every(ref => ref.entity_type === 'employee'), 'INVALID_INPUT', 'Mentions must select current employees.');
  const mentionIds = mentions.map(ref => ref.id);
  const task = input.deliveryFor ? checkDelivery(db, actor, conversation, input.deliveryFor) : undefined;
  // Owner conversations have no employee to wake. The read frontier only governs the first write.
  const requestAttention = other !== null && input.requestAttention;
  const intent = { kind: 'send_message', conversationId, content: input.content, links, mentions, requestAttention,
    rootTaskId: task?.task_id, terminalRevision: task?.revision };
  return db.operation<AgentMessageReceipt>(tenantId, principal, input.operationKey, intent, () => {
    if (task) {
      requireOffice(!unresolvedChildren(db, task), 'NOT_DELIVERABLE', 'Resolve all child tasks before delivering the result.');
      checkedLinks(db, tenantId, HUMAN, links);
      requireOffice(!db.get(`SELECT 1 FROM human_deliveries WHERE tenant_id = ? AND root_task_id = ?
        AND terminal_revision = ? AND human_target = ?`, tenantId, task.task_id, task.revision, HUMAN),
      'ALREADY_DELIVERED', 'This terminal version already has a formal delivery receipt.');
    }
    const row = writeMessage(db, conversation, principal, input.content, links, mentionIds);
    if (row.seq === observed + 1) markRead(db, { ...conversation, last_seq: row.seq }, principal, row.seq);
    db.bumpHome(tenantId, other === null ? [actor.employee_id] : [actor.employee_id, other]);
    if (other !== null && requestAttention) db.enqueue(tenantId, other, 'message', row.message_id);
    if (!task) return { messageId: row.message_id, seq: row.seq };
    const receiptId = randomUUID();
    db.run(`INSERT INTO human_deliveries (tenant_id, root_task_id, terminal_revision, human_target, receipt_id,
      operation_key, status, delivered_message_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'delivered', ?, ?)`,
    tenantId, task.task_id, task.revision, HUMAN, receiptId, input.operationKey, row.message_id, db.now());
    return { messageId: row.message_id, seq: row.seq, receiptId };
  }, {
    fingerprintVersion: 'send_message:v2',
    matchesLegacy(receipt) {
      // Older hashes included the observed read frontier. Recover the intent from the original transaction's facts.
      if (!receipt || typeof receipt.messageId !== 'string') return false;
      const message = db.get<Pick<MessageRow, 'seq' | 'content' | 'links' | 'mentions'>>(`SELECT seq, content, links, mentions
        FROM messages WHERE tenant_id = ? AND conversation_id = ? AND message_id = ? AND author = ?`,
      tenantId, conversationId, receipt.messageId, principal);
      if (!message || message.seq !== receipt.seq || message.content !== input.content ||
        message.links !== JSON.stringify(links) || message.mentions !== JSON.stringify(mentionIds)) return false;

      const notified = other !== null && Boolean(db.get(`SELECT 1 FROM outbox WHERE tenant_id = ? AND employee_id = ?
        AND subject_type = 'message' AND subject_id = ?`, tenantId, other, receipt.messageId));
      if (notified !== requestAttention) return false;

      const delivery = db.get<{ root_task_id: string; terminal_revision: number; receipt_id: string; operation_key: string; status: string }>(
        `SELECT root_task_id, terminal_revision, receipt_id, operation_key, status
        FROM human_deliveries WHERE tenant_id = ? AND human_target = ? AND delivered_message_id = ?`,
        tenantId, HUMAN, receipt.messageId);
      if (!task) return !delivery && receipt.receiptId === undefined;
      return delivery?.root_task_id === task.task_id && delivery.terminal_revision === task.revision &&
        delivery.receipt_id === receipt.receiptId && delivery.operation_key === input.operationKey && delivery.status === 'delivered';
    },
  });
}
