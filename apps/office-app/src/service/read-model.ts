import { executionAllowed } from './plans.js';
import type { ChiefRootTaskAnchor, CleanupStatus, EntityRef, HumanDeliveryReceipt, RootTaskDeliveryStage,
  TaskChildCounts, TaskStatus } from '../contracts.js';
import { channelScope, isChannelConversation } from './channels.js';
import { employeePrincipal, HUMAN, iso, type OfficeDb, requireOffice } from './database.js';

export type ConversationRow = {
  tenant_id: string;
  conversation_id: string;
  participant_a: string;
  participant_b: string;
  last_seq: number;
  updated_at: number;
};

export type MessageRow = {
  tenant_id: string;
  message_id: string;
  conversation_id: string;
  seq: number;
  author: string;
  content: string;
  links: string;
  mentions: string;
  quoted_context: string | null;
  created_at: number;
};

export type TaskRow = {
  tenant_id: string;
  task_id: string;
  parent_id: string | null;
  title: string;
  assignee_id: string;
  assigned_unit_id: string | null;
  assigned_charter_version: number | null;
  delivery_stopped_by: string | null;
  review_kind: 'plan' | 'deliverable';
  predecessor_plan_task_id: string | null;
  approved_plan_task_id: string | null;
  approved_plan_submission_id: string | null;
  plan_goal_key: string | null;
  reviewer_kind: 'employee' | 'human';
  reviewer_id: string | null;
  status: TaskStatus;
  revision: number;
  req_version: number;
  latest_submission_id: string | null;
  due_at: number | null;
  origin_message_id: string | null;
  internal_only: 0 | 1;
  cleanup_status: CleanupStatus | null;
  held: 0 | 1;
  created_at: number;
  updated_at: number;
};

// Open responsibility includes held work. The cleanup path handles children of closed parents.
export const openWorkSql = `t.status IN ('assigned', 'revision_requested', 'pending_review')
  AND NOT EXISTS (SELECT 1 FROM tasks p
    WHERE p.tenant_id = t.tenant_id AND p.task_id = t.parent_id AND p.status IN ('accepted', 'cancelled'))`;

export const isTerminal = (task: TaskRow): boolean => task.status === 'accepted' || task.status === 'cancelled';

export const reviewerPrincipal = (task: TaskRow): string =>
  task.reviewer_id === null ? HUMAN : employeePrincipal(task.reviewer_id);

export function ownsFormalDelivery(task: TaskRow, employeeId: string): boolean {
  if (task.review_kind === 'plan' || task.delivery_stopped_by) return false;
  return task.reviewer_id === employeeId || task.reviewer_kind === 'human' && task.status === 'cancelled' && task.assignee_id === employeeId;
}

export function unresolvedChildren(db: OfficeDb, task: TaskRow): boolean {
  return Boolean(db.get(`SELECT 1 FROM tasks WHERE tenant_id = ? AND parent_id = ?
    AND status <> 'accepted' AND (status <> 'cancelled' OR cleanup_status <> 'settled')`, task.tenant_id, task.task_id));
}

export function awaitsFormalDelivery(db: OfficeDb, task: TaskRow, employeeId: string, receipt: HumanDeliveryReceipt | null): boolean {
  return task.parent_id === null && task.origin_message_id !== null && ownsFormalDelivery(task, employeeId) &&
    isTerminal(task) && task.cleanup_status !== 'cleanup_pending' && receipt === null && !unresolvedChildren(db, task) && executionAllowed(db,task);
}

export function memberOf(conversation: ConversationRow, principal: string): boolean {
  return conversation.participant_a === principal || conversation.participant_b === principal;
}

export function getConversation(db: OfficeDb, tenantId: string, id: string, principal: string, ownerAudit = false): ConversationRow {
  const row = db.get<ConversationRow>('SELECT * FROM conversations WHERE tenant_id = ? AND conversation_id = ?', tenantId, id);
  requireOffice(row && row.participant_a !== null && (ownerAudit && principal === HUMAN || memberOf(row, principal)), 'NOT_FOUND', 'The requested object is unavailable.');
  return row;
}

export function getMessage(db: OfficeDb, tenantId: string, id: string, principal: string, ownerAudit = false): MessageRow {
  const row = db.get<MessageRow>('SELECT * FROM messages WHERE tenant_id = ? AND message_id = ?', tenantId, id);
  requireOffice(row, 'NOT_FOUND', 'The requested object is unavailable.');
  getConversation(db, tenantId, row.conversation_id, principal, ownerAudit);
  return row;
}

export function getVisibleMessage(db: OfficeDb, tenantId: string, id: string, principal: string): MessageRow {
  const row = db.get<MessageRow>('SELECT * FROM messages WHERE tenant_id = ? AND message_id = ?', tenantId,id);
  requireOffice(row, 'NOT_FOUND', 'The requested object is unavailable.');
  if (isChannelConversation(db, tenantId, row.conversation_id)) {
    const room = channelScope(db, tenantId, row.conversation_id, principal);
    requireOffice(row.seq >= room.readFromSeq, 'NOT_FOUND', 'The requested object is unavailable.');
  } else getConversation(db, tenantId, row.conversation_id, principal);
  return row;
}

export function getTask(db: OfficeDb, tenantId: string, id: string): TaskRow {
  const row = db.get<TaskRow>('SELECT * FROM tasks WHERE tenant_id = ? AND task_id = ?', tenantId, id);
  requireOffice(row, 'NOT_FOUND', 'The requested object is unavailable.');
  return row;
}

export function assertReference(db: OfficeDb, tenantId: string, principal: string, ref: EntityRef): void {
  switch (ref.entity_type) {
    case 'employee':
      db.employee(tenantId, ref.id);
      return;
    case 'department':
    case 'org_unit':
      requireOffice(db.get('SELECT 1 FROM org_units WHERE tenant_id = ? AND unit_id = ? AND active = 1', tenantId, ref.id),
        'NOT_FOUND', 'The requested object is unavailable.');
      return;
    case 'position':
      requireOffice(db.get('SELECT 1 FROM positions WHERE tenant_id = ? AND position_id = ? AND active = 1', tenantId, ref.id),
        'NOT_FOUND', 'The requested object is unavailable.');
      return;
    case 'dm':
      getConversation(db, tenantId, ref.id, principal);
      return;
    case 'message':
      getVisibleMessage(db, tenantId, ref.id, principal);
      return;
    case 'task':
      getTask(db, tenantId, ref.id);
      return;
    default:
      requireOffice(false, 'NOT_FOUND', 'The requested object is unavailable.');
  }
}

export function checkedLinks(db: OfficeDb, tenantId: string, principal: string, links: readonly EntityRef[] | undefined): EntityRef[] {
  if (links === undefined) return [];
  requireOffice(Array.isArray(links) && links.length <= 32, 'INVALID_INPUT', 'Too many evidence links.');
  return links.map(ref => {
    assertReference(db, tenantId, principal, ref);
    return { entity_type: ref.entity_type, id: ref.id };
  });
}

export function visibleLinks(db: OfficeDb, tenantId: string, principal: string, links: string): EntityRef[] {
  const refs = JSON.parse(links) as EntityRef[];
  return refs.filter(ref => {
    try {
      assertReference(db, tenantId, principal, ref);
      return true;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'NOT_FOUND') return false;
      throw error;
    }
  });
}

export function childCounts(db: OfficeDb, parent: TaskRow): TaskChildCounts {
  const children = db.all<Pick<TaskRow, 'status' | 'cleanup_status'>>(
    'SELECT status, cleanup_status FROM tasks WHERE tenant_id = ? AND parent_id = ?', parent.tenant_id, parent.task_id);
  return {
    total: children.length,
    assigned: children.filter(child => child.status === 'assigned').length,
    pendingReview: children.filter(child => child.status === 'pending_review').length,
    revisionRequested: children.filter(child => child.status === 'revision_requested').length,
    accepted: children.filter(child => child.status === 'accepted').length,
    cancelledPendingCleanup: children.filter(child => child.cleanup_status === 'cleanup_pending').length,
    cancelledSettled: children.filter(child => child.cleanup_status === 'settled').length,
  };
}

export function deliveryReceipt(db: OfficeDb, task: TaskRow): HumanDeliveryReceipt | null {
  const receipt = db.get<HumanDeliveryReceipt & { time: number }>(`SELECT receipt_id AS receiptId, root_task_id AS rootTaskId,
    terminal_revision AS terminalRevision, status, delivered_message_id AS deliveryMessageId, updated_at AS time
    FROM human_deliveries WHERE tenant_id = ? AND root_task_id = ? AND terminal_revision = ? AND human_target = ?`,
  task.tenant_id, task.task_id, task.revision, HUMAN);
  if (!receipt) return null;
  const { time, ...fields } = receipt;
  return { ...fields, updatedAt: iso(time) };
}

export function deliveryStage(task: TaskRow, receipt: HumanDeliveryReceipt | null): RootTaskDeliveryStage {
  if (task.cleanup_status === 'cleanup_pending') return 'cleanup_pending';
  if (!isTerminal(task)) return 'in_execution';
  if (task.delivery_stopped_by) return 'delivery_stopped';
  if (receipt?.status === 'pending') return 'delivery_pending';
  if (receipt?.status === 'unknown') return 'delivery_unknown';
  if (receipt?.status === 'delivered') return 'delivered';
  return task.status === 'accepted' ? 'accepted_awaiting_chief_delivery' : 'cancelled_awaiting_chief_delivery';
}

export function rootAnchor(db: OfficeDb, task: TaskRow): ChiefRootTaskAnchor {
  const receipt = deliveryReceipt(db, task);
  return {
    rootTaskId: task.task_id,
    title: task.title,
    status: task.status,
    assigneeId: task.assignee_id,
    assigneeName: db.employee(task.tenant_id, task.assignee_id, false).name,
    cancellationCleanupStatus: task.cleanup_status,
    deliveryStage: deliveryStage(task, receipt),
    deliveryReceipt: receipt,
    childCounts: childCounts(db, task),
    updatedAt: iso(task.updated_at),
  };
}
