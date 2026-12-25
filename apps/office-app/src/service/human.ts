import type { CleanupStatus, TaskStatus } from '../contracts.js';
import { listEmployeeRemindersForHuman, type HumanReminderView } from './calendar.js';
import { cancelTask, cancellationDetail, grantCleanup, recordVerification, revokeCleanup,
  type CancellationInput, type GrantCleanupInput, type HumanCleanupAction, type HumanVerificationInput } from './cleanup.js';
import { digest, employeePrincipal, HUMAN, iso, type OfficeDb, requireOffice, text } from './database.js';
import { getPosition, getRoleKind, getRootUnit } from './organization.js';
import { getConversation, getMessage, getTask, memberOf, openWorkSql, type ConversationRow, type MessageRow, type TaskRow } from './read-model.js';
import { observation, taskDetail, taskSummary } from './tasks.js';

interface PageQuery {
  cursor?: string;
  limit?: number;
}

export interface TaskListQuery extends PageQuery {
  status?: TaskStatus;
  cleanupStatus?: CleanupStatus;
  departmentId?: string;
  assigneeId?: string;
  rootOnly?: boolean;
}

export interface AuditConversationsQuery extends PageQuery {
  query?: string;
}

export interface AuditMessagesQuery extends PageQuery {
  direction?: 'before' | 'after';
  aroundMessageId?: string;
}

export interface HumanCancellationInput extends CancellationInput {
  expectedTaskRevision: number;
  action: HumanCleanupAction;
}

export interface NeedsYou {
  id: string;
  kind: 'cleanup_fallback_required' | 'cleanup_verification_unknown' | 'delivery_unknown';
  severity: 'warning';
  title: string;
  summary: string;
  relatedTaskId: string;
  occurredAt: string;
  targetView: 'tasks';
}

function pageSize(query: PageQuery): number {
  const limit = query.limit ?? 50;
  requireOffice(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'INVALID_INPUT', 'Use a page size from 1 to 100.');
  return limit;
}

function cursor(scope: string, time: number, id: string): string {
  return Buffer.from(JSON.stringify([scope, time, id])).toString('base64url');
}

function parseCursor(scope: string, raw: string | undefined): { time: number; id: string } | null {
  if (raw === undefined) return null;
  text(raw, 'cursor', 1024);
  let decoded: unknown;
  try { decoded = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); } catch { decoded = null; }
  requireOffice(Array.isArray(decoded) && decoded.length === 3 && decoded[0] === scope &&
    Number.isSafeInteger(decoded[1]) && typeof decoded[2] === 'string',
  'INVALID_CURSOR', 'The cursor does not belong to this company and query.');
  return { time: Number(decoded[1]), id: decoded[2] as string };
}

function participant(db: OfficeDb, tenantId: string, principal: string) {
  if (principal === HUMAN) return { kind: 'human_owner' as const, employeeId: null, displayName: 'Owner', role: null };
  const employee = db.employee(tenantId, principal.slice('employee:'.length), false);
  const role = getRoleKind(db, tenantId, getPosition(db, tenantId, employee.position_id, false).role_kind_id, false).code;
  return { kind: 'agent' as const, employeeId: employee.employee_id, displayName: employee.name,
    role: role === 'chief_router' ? 'chief' as const : role,
    employmentStatus: employee.active ? 'active' as const : 'inactive' as const };
}

function auditSummary(db: OfficeDb, conversation: ConversationRow) {
  const row = db.get<Pick<MessageRow, 'content'>>('SELECT content FROM messages WHERE tenant_id = ? AND conversation_id = ? AND seq = ?',
    conversation.tenant_id, conversation.conversation_id, conversation.last_seq);
  return { conversationId: conversation.conversation_id, kind: 'dm' as const,
    participants: [participant(db, conversation.tenant_id, conversation.participant_a), participant(db, conversation.tenant_id, conversation.participant_b)],
    latestMessageSeq: conversation.last_seq, latestMessagePreview: row ? Array.from(row.content).slice(0, 160).join('') : null,
    latestActivityAt: iso(conversation.updated_at), isChiefDirect: memberOf(conversation, HUMAN) };
}

export function listAuditConversations(db: OfficeDb, tenantId: string, query: AuditConversationsQuery = {}) {
  getRootUnit(db, tenantId);
  const take = pageSize(query);
  const search = query.query?.trim() ?? '';
  text(search, 'conversation query', 256, true);
  const scope = digest(JSON.stringify(['audit', tenantId, search]));
  const anchor = parseCursor(scope, query.cursor);
  const rows = db.all<ConversationRow>(`SELECT c.* FROM conversations c WHERE c.tenant_id = ? AND c.participant_a IS NOT NULL AND
    (? = '' OR EXISTS (SELECT 1 FROM employees e WHERE e.tenant_id = c.tenant_id
      AND 'employee:' || e.employee_id IN (c.participant_a, c.participant_b) AND instr(lower(e.name), lower(?)) > 0)
      OR EXISTS (SELECT 1 FROM messages m WHERE m.tenant_id = c.tenant_id AND m.conversation_id = c.conversation_id
        AND m.seq = c.last_seq AND instr(lower(m.content), lower(?)) > 0))
    AND (? IS NULL OR c.updated_at < ? OR c.updated_at = ? AND c.conversation_id > ?)
    ORDER BY c.updated_at DESC, c.conversation_id LIMIT ?`,
  tenantId, search, search, search, anchor?.time ?? null, anchor?.time ?? null, anchor?.time ?? null, anchor?.id ?? null, take + 1);
  const selected = rows.slice(0, take);
  const last = selected.at(-1);
  const hasMore = rows.length > take;
  return { items: selected.map(row => auditSummary(db, row)), hasMore,
    nextCursor: last && hasMore ? cursor(scope, last.updated_at, last.conversation_id) : null, asOf: iso(db.now()) };
}

export function readAuditMessages(db: OfficeDb, tenantId: string, id: string, query: AuditMessagesQuery = {}) {
  const conversation = getConversation(db, tenantId, id, HUMAN, true);
  const take = pageSize(query);
  const direction = query.direction ?? 'before';
  requireOffice((direction === 'before' || direction === 'after') && (query.aroundMessageId === undefined || query.cursor === undefined),
    'INVALID_INPUT', 'Choose either a message anchor or a pagination cursor.');
  const scope = digest(JSON.stringify(['audit_messages', tenantId, id]));
  const anchor = parseCursor(scope, query.cursor);
  if (anchor) requireOffice(anchor.id === direction && anchor.time >= 1, 'INVALID_CURSOR', 'This cursor belongs to another page direction.');
  let rows: MessageRow[];
  if (query.aroundMessageId !== undefined) {
    const target = getMessage(db, tenantId, query.aroundMessageId, HUMAN, true);
    requireOffice(target.conversation_id === id, 'NOT_FOUND', 'The requested message is unavailable.');
    const desired = target.seq - Math.floor(take / 2);
    const first = Math.max(1, Math.min(desired, conversation.last_seq - take + 1));
    rows = db.all<MessageRow>(`SELECT * FROM messages WHERE tenant_id = ? AND conversation_id = ? AND seq >= ?
      ORDER BY seq LIMIT ?`, tenantId, id, first, take);
  } else {
    const compare = direction === 'before' ? 'seq < ? ORDER BY seq DESC' : 'seq > ? ORDER BY seq';
    rows = db.all<MessageRow>(`SELECT * FROM messages WHERE tenant_id = ? AND conversation_id = ? AND ${compare} LIMIT ?`,
      tenantId, id, anchor?.time ?? (direction === 'before' ? conversation.last_seq + 1 : 0), take);
    if (direction === 'before') rows.reverse();
  }
  const first = rows[0]?.seq;
  const last = rows.at(-1)?.seq;
  const hasMoreBefore = first !== undefined && first > 1;
  const hasMoreAfter = last !== undefined && last < conversation.last_seq;
  return { conversation: auditSummary(db, conversation),
    items: rows.map(row => ({ messageId: row.message_id, conversationId: id, seq: row.seq,
      sender: participant(db, tenantId, row.author), content: row.content, createdAt: iso(row.created_at) })),
    prevCursor: hasMoreBefore ? cursor(scope, first, 'before') : null,
    nextCursor: hasMoreAfter ? cursor(scope, last, 'after') : null,
    hasMoreBefore, hasMoreAfter, asOf: iso(db.now()) };
}

export function listTasks(db: OfficeDb, tenantId: string, query: TaskListQuery = {}) {
  getRootUnit(db, tenantId);
  const take = pageSize(query);
  const scope = digest(JSON.stringify(['tasks', tenantId, query.status, query.cleanupStatus, query.departmentId, query.assigneeId, query.rootOnly]));
  const anchor = parseCursor(scope, query.cursor);
  const rows = db.all<TaskRow>(`SELECT t.* FROM tasks t JOIN employees e
    ON e.tenant_id = t.tenant_id AND e.employee_id = t.assignee_id
    JOIN positions p ON p.tenant_id = e.tenant_id AND p.position_id = e.position_id
    WHERE t.tenant_id = ? AND (? = 0 OR t.parent_id IS NULL) AND (? IS NULL OR t.status = ?) AND (? IS NULL OR t.cleanup_status = ?)
    AND (? IS NULL OR p.unit_id = ?) AND (? IS NULL OR t.assignee_id = ?)
    AND (? IS NULL OR t.updated_at < ? OR t.updated_at = ? AND t.task_id > ?)
    ORDER BY t.updated_at DESC, t.task_id LIMIT ?`,
  tenantId, Number(query.rootOnly === true), query.status ?? null, query.status ?? null, query.cleanupStatus ?? null, query.cleanupStatus ?? null,
  query.departmentId ?? null, query.departmentId ?? null, query.assigneeId ?? null, query.assigneeId ?? null,
  anchor?.time ?? null, anchor?.time ?? null, anchor?.time ?? null, anchor?.id ?? null, take + 1);
  const selected = rows.slice(0, take);
  const last = selected.at(-1);
  const hasMore = rows.length > take;
  return { items: selected.map(task => taskSummary(db, task, HUMAN)), hasMore,
    nextCursor: last && hasMore ? cursor(scope, last.updated_at, last.task_id) : null, asOf: iso(db.now()) };
}

export function readTask(db: OfficeDb, tenantId: string, taskId: string) {
  const task = getTask(db, tenantId, taskId);
  return { ...taskDetail(db, task, HUMAN), cancellationRecord: cancellationDetail(db, task, HUMAN),
    ...(task.reviewer_kind === 'human' && (task.status === 'assigned' || task.status === 'revision_requested' ||
      task.status === 'pending_review') && { canCancelPersonalTask: true }) };
}

export function grantCleanupRole(db: OfficeDb, tenantId: string, taskId: string, input: GrantCleanupInput) {
  grantCleanup(db, getTask(db, tenantId, taskId), input);
  return readTask(db, tenantId, taskId);
}

export function revokeCleanupRole(db: OfficeDb, tenantId: string, taskId: string, grantId: string,
  input: { expectedTaskRevision: number; operationKey: string; reason: string }) {
  revokeCleanup(db, getTask(db, tenantId, taskId), grantId, input);
  return readTask(db, tenantId, taskId);
}

export function recordHumanVerification(db: OfficeDb, tenantId: string, taskId: string, input: HumanVerificationInput) {
  recordVerification(db, getTask(db, tenantId, taskId), input);
  return readTask(db, tenantId, taskId);
}

export function submitAuthorizedCleanupAction(db: OfficeDb, tenantId: string, taskId: string, input: HumanCancellationInput) {
  requireOffice(input.action === 'cancel' || input.action === 'cancel_root_unavailable_reviewer' || input.action === 'cancel_child_cleanup' ||
    input.action === 'assignee_report' || input.action === 'reviewer_confirmation', 'INVALID_INPUT', 'Select a permitted cleanup action.');
  const task = getTask(db, tenantId, taskId);
  requireOffice(input.action !== 'cancel' || task.reviewer_kind === 'human', 'FORBIDDEN', 'Only the original reviewer can cancel this work.');
  const observed = { ...observation(task), revision: input.expectedTaskRevision };
  cancelTask(db, task, HUMAN, observed, input, undefined, input.action);
  return readTask(db, tenantId, taskId);
}

const needsDeliverySql = `t.delivery_stopped_by IS NULL AND t.review_kind='deliverable' AND t.parent_id IS NULL AND t.origin_message_id IS NOT NULL
  AND (t.status = 'accepted' OR t.cleanup_status = 'settled')
  AND NOT EXISTS (SELECT 1 FROM human_deliveries d WHERE d.tenant_id = t.tenant_id AND d.root_task_id = t.task_id
    AND d.terminal_revision = t.revision AND d.human_target = ? AND d.status = 'delivered')`;

export function overviewTasks(db: OfficeDb, tenantId: string) {
  getRootUnit(db, tenantId);
  const activeTasks = db.all<TaskRow>(`SELECT t.* FROM tasks t WHERE t.tenant_id = ? AND t.parent_id IS NULL AND
    (t.status NOT IN ('accepted', 'cancelled') OR t.cleanup_status = 'cleanup_pending' OR ${needsDeliverySql})
    ORDER BY t.updated_at DESC, t.task_id LIMIT 24`, tenantId, HUMAN).map(task => taskSummary(db, task, HUMAN));
  const upcoming = db.all<TaskRow & { due_at: number }>(`SELECT t.* FROM tasks t WHERE t.tenant_id = ? AND t.due_at IS NOT NULL
    AND ${openWorkSql} ORDER BY t.due_at, t.task_id LIMIT 24`, tenantId).map(task => ({
    source: 'task' as const, taskId: task.task_id, title: task.title, assigneeId: task.assignee_id,
    assigneeName: db.employee(tenantId, task.assignee_id, false).name, dueAt: iso(task.due_at), status: task.status,
  }));
  const recentDeliveries = db.all<{ rootTaskId: string; title: string; terminalStatus: 'accepted' | 'cancelled';
    receiptId: string; terminalRevision: number; deliveryMessageId: string; deliveredAt: number; recordedAt: number }>(`SELECT d.root_task_id AS rootTaskId,
    t.title, t.status AS terminalStatus, d.receipt_id AS receiptId, d.terminal_revision AS terminalRevision,
    d.delivered_message_id AS deliveryMessageId, m.created_at AS deliveredAt, d.updated_at AS recordedAt FROM human_deliveries d
    JOIN tasks t ON t.tenant_id = d.tenant_id AND t.task_id = d.root_task_id AND t.revision = d.terminal_revision
    JOIN messages m ON m.tenant_id = d.tenant_id AND m.message_id = d.delivered_message_id
    WHERE d.tenant_id = ? AND d.status = 'delivered' AND d.delivered_message_id IS NOT NULL
    ORDER BY d.updated_at DESC, d.receipt_id LIMIT 24`, tenantId).map(row => {
    const deliveredAt = iso(row.deliveredAt);
    return { rootTaskId: row.rootTaskId, title: row.title, terminalStatus: row.terminalStatus, chiefMessageId: row.deliveryMessageId, deliveredAt,
      deliveryReceipt: { receiptId: row.receiptId, rootTaskId: row.rootTaskId, terminalRevision: row.terminalRevision,
        status: 'delivered' as const, deliveryMessageId: row.deliveryMessageId, updatedAt: iso(row.recordedAt) } };
  });
  const needsYou: NeedsYou[] = [];
  for (const task of db.all<TaskRow>(`SELECT t.* FROM tasks t WHERE t.tenant_id = ? AND
    (t.cleanup_status = 'cleanup_pending' OR (t.parent_id IS NOT NULL AND t.status NOT IN ('accepted', 'cancelled')
      AND EXISTS (SELECT 1 FROM tasks p WHERE p.tenant_id = t.tenant_id AND p.task_id = t.parent_id AND p.status = 'cancelled')))
    ORDER BY t.updated_at DESC, t.task_id`, tenantId)) {
    const cleanup = cancellationDetail(db, task, HUMAN);
    if (!cleanup || cleanup.ownCleanupConfirmed) continue;
    const base = { severity: 'warning' as const, title: task.title, relatedTaskId: task.task_id,
      occurredAt: iso(task.updated_at), targetView: 'tasks' as const };
    if (!cleanup.effectiveReportActor || !cleanup.effectiveConfirmActor) {
      needsYou.push({ ...base, id: task.task_id + ':cleanup_fallback_required', kind: 'cleanup_fallback_required',
        summary: 'A cleanup responsibility needs an available, authorized actor.' });
    }
    const report = cleanup.entries.find(entry => entry.entryId === cleanup.currentReportEntryId);
    if (report?.externalEffects === 'unknown' && !cleanup.humanVerifications.some(verification =>
      verification.externalEffects !== 'unknown' && verification.observedTaskRevision >= report.taskRevision)) {
      needsYou.push({ ...base, id: task.task_id + ':cleanup_verification_unknown', kind: 'cleanup_verification_unknown',
        summary: 'The reported external effects still need independent verification.' });
    }
  }
  // An unresolved delivery stays in Needs You even after it leaves the active-task preview.
  for (const item of db.all<{ taskId: string; title: string; at: number }>(`SELECT t.task_id AS taskId, t.title, d.updated_at AS at
    FROM human_deliveries d JOIN tasks t ON t.tenant_id = d.tenant_id AND t.task_id = d.root_task_id AND t.revision = d.terminal_revision
    WHERE d.tenant_id = ? AND d.human_target = ? AND d.status = 'unknown' AND t.parent_id IS NULL AND t.origin_message_id IS NOT NULL
      AND t.status IN ('accepted', 'cancelled') AND t.cleanup_status IS NOT 'cleanup_pending'
    ORDER BY d.updated_at DESC, t.task_id`, tenantId, HUMAN)) {
    needsYou.push({ id: item.taskId + ':delivery_unknown', kind: 'delivery_unknown',
      severity: 'warning', title: item.title, summary: 'The original delivery receipt requires verification.', relatedTaskId: item.taskId,
      occurredAt: iso(item.at), targetView: 'tasks' });
  }
  return { activeTasks, upcoming, recentDeliveries, needsYou, asOf: iso(db.now()) };
}

export function getEmployeeWork(db: OfficeDb, tenantId: string, employeeId: string) {
  db.employee(tenantId, employeeId, false);
  const principal = employeePrincipal(employeeId);
  const rows = db.all<TaskRow & { openWork: number; needsDelivery: number }>(`
    SELECT t.*, (${openWorkSql}) AS openWork, (${needsDeliverySql}) AS needsDelivery
    FROM tasks t WHERE t.tenant_id = ? AND (
      t.assignee_id = ? OR t.reviewer_id = ? OR EXISTS (SELECT 1 FROM cleanup_grants g WHERE g.tenant_id = t.tenant_id
        AND g.task_id = t.task_id AND g.substitute = ? AND g.revoked_at IS NULL)) ORDER BY t.updated_at DESC, t.task_id`,
  HUMAN, tenantId, employeeId, employeeId, principal);
  // The inspector's recent history is not the ledger of outstanding responsibilities.
  const taskItems = rows.slice(0, 100).map(row => taskSummary(db, row, HUMAN));
  const cleanupResponsibilities = [];
  const associatedTasks = [];
  for (const row of rows) {
    let relation: 'assignee' | 'reviewer' | 'cleanup_actor' | 'chief_delivery';
    if (row.openWork && row.assignee_id === employeeId) relation = 'assignee';
    else if (row.openWork && row.reviewer_id === employeeId) relation = 'reviewer';
    else if (row.needsDelivery && row.reviewer_id === employeeId) relation = 'chief_delivery';
    else {
      if (row.status === 'accepted' || row.cleanup_status === 'settled') continue;
      const cleanup = cancellationDetail(db, row, HUMAN);
      if (!cleanup || cleanup.ownCleanupConfirmed || ![cleanup.effectiveReportActor, cleanup.effectiveConfirmActor]
        .some(actor => actor?.kind === 'agent' && actor.employeeId === employeeId)) continue;
      relation = 'cleanup_actor';
      if (cleanupResponsibilities.length < 100) cleanupResponsibilities.push(taskSummary(db, row, HUMAN));
    }
    associatedTasks.push({ taskId: row.task_id, title: row.title, status: row.status,
      cancellationCleanupStatus: row.cleanup_status, relation });
  }
  const recentConversations = db.all<ConversationRow>(`SELECT * FROM conversations WHERE tenant_id = ?
    AND ? IN (participant_a, participant_b) ORDER BY updated_at DESC, conversation_id LIMIT 24`, tenantId, principal)
    .map(row => auditSummary(db, row));
  return {
    tasks: { asAssignee: taskItems.filter(task => task.assignee.employeeId === employeeId),
      asReviewer: taskItems.filter(task => task.reviewer.employeeId === employeeId), cleanupResponsibilities },
    associatedTasks, recentConversations,
    asOf: iso(db.now()),
  };
}

export interface EmployeeSchedule {
  employeeId: string;
  calendarEnabled: boolean;
  reminders: HumanReminderView[];
  taskDeadlines: Array<{
    source: 'task';
    taskId: string;
    title: string;
    assigneeId: string;
    assigneeName: string;
    dueAt: string;
    status: TaskStatus;
  }>;
  asOf: string;
}

export function listEmployeeSchedule(db: OfficeDb, tenantId: string, employeeId: string): EmployeeSchedule {
  const employee = db.employee(tenantId, employeeId, false);
  const reminders = db.calendarEnabled ? listEmployeeRemindersForHuman(db, employee) : [];
  const taskDeadlines = db.all<TaskRow & { due_at: number }>(`SELECT t.* FROM tasks t
    WHERE t.tenant_id = ? AND t.due_at IS NOT NULL
      AND (t.assignee_id = ? OR t.reviewer_id = ?)
      AND (${openWorkSql})
    ORDER BY t.due_at ASC, t.task_id ASC
    LIMIT 50`, tenantId, employeeId, employeeId).map(task => ({
    source: 'task' as const,
    taskId: task.task_id,
    title: task.title,
    assigneeId: task.assignee_id,
    assigneeName: db.employee(tenantId, task.assignee_id, false).name,
    dueAt: iso(task.due_at),
    status: task.status,
  }));
  return {
    employeeId,
    calendarEnabled: db.calendarEnabled,
    reminders,
    taskDeadlines,
    asOf: iso(db.now()),
  };
}
