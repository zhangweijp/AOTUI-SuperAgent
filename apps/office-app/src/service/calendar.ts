import { randomUUID } from 'node:crypto';
import type { EntityRef } from '../contracts.js';
import { completeDailyReview, reviewRecord, reviewReminderIsCurrent, reviewStatistics, syncDailyReviewReminders,
  type DailyReviewResult } from './daily-review.js';
import { employeePrincipal, iso, OfficeError, parseTime, requireOffice, text, type EmployeeRow, type OfficeDb } from './database.js';
import { getTask } from './read-model.js';

type ReminderStatus = 'scheduled' | 'due' | 'acknowledged' | 'cancelled';
type TaskRef = Readonly<{ entity_type: 'task'; id: string }>;

export interface CreateReminder {
  triggerAt: string;
  note: string;
  linkedEntity?: EntityRef;
  operationKey: string;
}

export interface ResolveReminder {
  reminderId: string;
  decision: 'cancel' | 'acknowledge';
  observedRevision: number;
  operationKey: string;
  dailyReview?: DailyReviewResult;
}

export interface ReminderReceipt {
  reminderId: string;
  status: ReminderStatus;
  revision: number;
  dailyReview?: ReturnType<typeof completeDailyReview>;
}

export interface ReminderView extends ReminderReceipt {
  triggerAt?: string;
  note?: string;
  linkedEntity?: TaskRef;
  reviewSamples?: { id: string; title: string }[];
}

interface ReminderRow {
  tenant_id: string;
  reminder_id: string;
  employee_id: string;
  agent_id: string;
  installation_id: string;
  incarnation_id: string;
  grant_id: string;
  trigger_at: number;
  note: string;
  source_task_id: string | null;
  status: ReminderStatus;
  revision: number;
}

const unavailable = 'The requested object is unavailable.';

function reminderKey(key: unknown): asserts key is string {
  requireOffice(typeof key === 'string' && /^[!-~]{1,128}$/.test(key), 'INVALID_INPUT',
    'Use a visible ASCII operation key of 1 to 128 characters.');
}

function readOwned(db: OfficeDb, actor: EmployeeRow, reminderId: string): ReminderRow {
  requireOffice(db.calendarEnabled, 'NOT_FOUND', unavailable);
  text(reminderId, 'reminder ID');
  const row = db.get<ReminderRow>('SELECT * FROM reminders WHERE tenant_id = ? AND employee_id = ? AND reminder_id = ?',
    actor.tenant_id, actor.employee_id, reminderId);
  requireOffice(row && row.agent_id === actor.agent_id, 'NOT_FOUND', unavailable);
  return row;
}

function validSource(db: OfficeDb, tenantId: string, sourceId: string | null): boolean {
  if (sourceId === null) return true;
  try {
    // Current Office Task reading is company-scoped for active employees; no access to its origin DM is granted.
    const task = getTask(db, tenantId, sourceId);
    return task.status !== 'cancelled' && (task.parent_id === null || getTask(db, tenantId, task.parent_id).status !== 'cancelled');
  } catch (error) {
    if (error instanceof OfficeError && error.code === 'NOT_FOUND') return false;
    throw error;
  }
}

function currentReminder(db: OfficeDb, row: ReminderRow): boolean {
  const owner = db.get<{ agent_id: string }>('SELECT agent_id FROM employees WHERE tenant_id = ? AND employee_id = ? AND active = 1',
    row.tenant_id, row.employee_id);
  const installation = db.installation(row.tenant_id, row.employee_id);
  return owner?.agent_id === row.agent_id && installation?.installation_id === row.installation_id &&
    installation.incarnation_id === row.incarnation_id && installation.grant_id === row.grant_id &&
    validSource(db, row.tenant_id, row.source_task_id) &&
    (row.status === 'acknowledged' || reviewReminderIsCurrent(db, row.tenant_id, row.reminder_id, row.employee_id));
}

function receipt(row: ReminderRow): ReminderReceipt {
  return { reminderId: row.reminder_id, status: row.status, revision: row.revision };
}

function view(db: OfficeDb, row: ReminderRow): ReminderView {
  const canRead = currentReminder(db, row);
  const review = canRead && row.status === 'due' ?
    reviewStatistics(db, db.employee(row.tenant_id, row.employee_id), row.reminder_id) : undefined;
  const note = review ? [
    row.note, 'Review day: ' + review.localDate,
    'Last 7 days: ' + JSON.stringify(review.sevenDays),
    'Last 28 days: ' + JSON.stringify(review.twentyEightDays),
    ...(review.skippedDays ? ['Earlier dates without a review: ' + review.skippedDays] : []),
    'If the accessible evidence shows a real obstacle to delivery, share one concrete recommendation on its existing internal task or in a direct message to the company head. Confirm the receipt, record the outcome with resolve_reminder, and finish. When no recommendation is needed, record no_recommendation and finish.',
  ].join('\n') : row.note;
  return {
    ...receipt(row),
    ...(canRead ? {
      triggerAt: iso(row.trigger_at),
      note,
      ...(row.source_task_id === null ? {} : { linkedEntity: { entity_type: 'task', id: row.source_task_id } as const }),
      ...(review && { reviewSamples: review.samples }),
    } : {}),
  };
}

export function dueReminderIsCurrent(db: OfficeDb, attention: { tenantId: string; employeeId: string }, reminderId: string): boolean {
  const row = db.get<ReminderRow>("SELECT * FROM reminders WHERE tenant_id = ? AND employee_id = ? AND reminder_id = ? AND status = 'due'",
    attention.tenantId, attention.employeeId, reminderId);
  return Boolean(row && currentReminder(db, row));
}

export function readReminder(db: OfficeDb, actor: EmployeeRow, reminderId: string): ReminderView {
  return view(db, readOwned(db, actor, reminderId));
}

export interface HumanReminderView {
  reminderId: string;
  status: ReminderStatus;
  revision: number;
  triggerAt: string | null;
  note: string | null;
  isDailyReview: boolean;
  linkedTaskId: string | null;
  linkedTaskTitle: string | null;
}

export function listEmployeeRemindersForHuman(db: OfficeDb, actor: EmployeeRow): HumanReminderView[] {
  if (!db.calendarEnabled) return [];
  const rows = db.all<ReminderRow>(`SELECT * FROM reminders WHERE tenant_id = ? AND employee_id = ? AND agent_id = ?
    ORDER BY trigger_at ASC, reminder_id ASC`,
  actor.tenant_id, actor.employee_id, actor.agent_id);
  return rows.map(row => {
    const canRead = currentReminder(db, row);
    if (!canRead) {
      return {
        reminderId: row.reminder_id,
        status: row.status,
        revision: row.revision,
        triggerAt: null,
        note: null,
        isDailyReview: false,
        linkedTaskId: null,
        linkedTaskTitle: null,
      };
    }
    const isDailyReview = Boolean(reviewRecord(db, row.tenant_id, row.reminder_id));
    let linkedTaskTitle: string | null = null;
    if (row.source_task_id !== null) {
      try { linkedTaskTitle = getTask(db, row.tenant_id, row.source_task_id).title; }
      catch { linkedTaskTitle = null; }
    }
    return {
      reminderId: row.reminder_id,
      status: row.status,
      revision: row.revision,
      triggerAt: iso(row.trigger_at),
      note: row.note,
      isDailyReview,
      linkedTaskId: row.source_task_id,
      linkedTaskTitle,
    };
  });
}

export function ownReminders(db: OfficeDb, actor: EmployeeRow, dueOnly: boolean): ReminderView[] {
  if (!db.calendarEnabled) return [];
  const rows = db.all<ReminderRow>(`SELECT * FROM reminders WHERE tenant_id = ? AND employee_id = ? AND agent_id = ?
    AND (? = 0 OR status = 'due') ORDER BY trigger_at, reminder_id`,
  actor.tenant_id, actor.employee_id, actor.agent_id, Number(dueOnly));
  const items = rows.map(row => view(db, row));
  return dueOnly ? items.filter(item => item.note !== undefined) : items;
}

export function createReminder(db: OfficeDb, actor: EmployeeRow, input: CreateReminder): ReminderReceipt {
  requireOffice(db.calendarEnabled, 'INVALID_OPERATION', 'Calendar is not enabled.');
  const { triggerAt, note, linkedEntity, operationKey } = input;
  const time = parseTime(triggerAt);
  text(note, 'reminder note', 1024);
  reminderKey(operationKey);
  if (linkedEntity !== undefined) {
    requireOffice(linkedEntity && typeof linkedEntity === 'object' && linkedEntity.entity_type === 'task' &&
      Object.keys(linkedEntity).length === 2, 'INVALID_INPUT', 'Choose a current Office task as the reminder source.');
    text(linkedEntity.id, 'task ID');
  }
  const sourceId = linkedEntity?.id ?? null;
  const { tenant_id: tenantId, employee_id: employeeId, agent_id: agentId } = actor;
  return db.operation(tenantId, employeePrincipal(employeeId), operationKey,
    { kind: 'create_reminder', triggerAt: time, note, sourceId }, () => {
      requireOffice(time > db.now(), 'INVALID_INPUT', 'Choose a future UTC time.');
      requireOffice(validSource(db, tenantId, sourceId), 'NOT_FOUND', unavailable);
      const binding = db.installation(tenantId, employeeId);
      requireOffice(binding, 'NOT_FOUND', unavailable);
      const reminderId = randomUUID(); // One Reminder ID is also its sole occurrence ID.
      db.run(`INSERT INTO reminders (tenant_id, reminder_id, employee_id, agent_id, installation_id, incarnation_id, grant_id,
        trigger_at, note, source_task_id, status, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 1)`,
      tenantId, reminderId, employeeId, agentId, binding.installation_id, binding.incarnation_id, binding.grant_id, time, note, sourceId);
      db.bumpHome(tenantId, [employeeId]);
      return { reminderId, status: 'scheduled', revision: 1 } as const;
    }, { recheck: result => requireOffice(currentReminder(db, readOwned(db, actor, result.reminderId)), 'NOT_FOUND', unavailable) });
}

export function resolveReminder(db: OfficeDb, actor: EmployeeRow, input: ResolveReminder): ReminderReceipt {
  requireOffice(db.calendarEnabled, 'INVALID_OPERATION', 'Calendar is not enabled.');
  const { reminderId, decision, observedRevision, operationKey, dailyReview } = input;
  reminderKey(operationKey);
  requireOffice(Number.isSafeInteger(observedRevision) && observedRevision > 0 &&
    (decision === 'cancel' || decision === 'acknowledge'), 'INVALID_INPUT', 'Choose a current reminder and a valid decision.');
  const row = readOwned(db, actor, reminderId);
  requireOffice(currentReminder(db, row), 'NOT_FOUND', unavailable);
  return db.operation(actor.tenant_id, employeePrincipal(actor.employee_id), operationKey,
    { kind: 'resolve_reminder', reminderId, decision, observedRevision, dailyReview }, () => {
      requireOffice(row.revision === observedRevision, 'REVISION_CONFLICT', 'Inspect the latest reminder and try again.');
      const status = decision === 'cancel' ? 'cancelled' : 'acknowledged';
      if (row.status === status) return receipt(row);
      if (decision === 'cancel') {
        requireOffice(row.status === 'scheduled', 'REMINDER_ALREADY_TRIGGERED',
          'This reminder already triggered. Acknowledge it instead; it cannot retract any accepted Attention.');
      } else requireOffice(row.status === 'due', 'REMINDER_NOT_DUE', 'Only a due reminder can be acknowledged.');
      const review = reviewRecord(db, actor.tenant_id, reminderId);
      requireOffice(review ? decision === 'acknowledge' && dailyReview !== undefined : dailyReview === undefined,
        'INVALID_INPUT', 'Record a result when acknowledging a daily review.');
      const completed = dailyReview && completeDailyReview(db, actor, reminderId, operationKey, dailyReview);
      const revision = row.revision + 1;
      db.run('UPDATE reminders SET status = ?, revision = ? WHERE tenant_id = ? AND reminder_id = ?',
        status, revision, row.tenant_id, row.reminder_id);
      db.bumpHome(row.tenant_id, [row.employee_id]);
      return { reminderId, status, revision, ...(completed && { dailyReview: completed }) };
    });
}

export function expireReminders(db: OfficeDb): void {
  if (!db.calendarEnabled) return;
  syncDailyReviewReminders(db);
  const now = db.now();
  if (!db.get("SELECT 1 FROM reminders WHERE status = 'scheduled' AND trigger_at <= ? LIMIT 1", now)) return;
  db.write(() => {
    const rows = db.all<ReminderRow>(`SELECT * FROM reminders WHERE status = 'scheduled' AND trigger_at <= ?
      ORDER BY trigger_at, tenant_id, reminder_id LIMIT 32`, now);
    for (const row of rows) {
      const valid = currentReminder(db, row);
      db.run('UPDATE reminders SET status = ?, revision = revision + 1 WHERE tenant_id = ? AND reminder_id = ?',
        valid ? 'due' : 'cancelled', row.tenant_id, row.reminder_id);
      db.bumpHome(row.tenant_id, [row.employee_id]);
      if (valid) db.enqueue(row.tenant_id, row.employee_id, 'reminder', row.reminder_id);
    }
  });
}
