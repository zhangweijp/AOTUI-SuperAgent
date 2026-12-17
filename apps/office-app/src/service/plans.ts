import { employeePrincipal, OfficeError, requireOffice, text, type OfficeDb } from './database.js';
import type { TaskRow } from './read-model.js';

export type Scope = { objects: readonly string[]; start?: string; endExclusive?: string; timezone?: string };
export type Goal = {
  key: string;
  result: string;
  acceptance: string;
  scope: Scope;
  stop?: boolean;
  existingTaskId?: string;
};
export type Approval = { taskId: string; submissionId: string; goal: string };
type Plan = TaskRow & { affected_goals: string | null; plan_goals: string | null };

function date(value: string) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

// Local calendar dates are compared only in the same company timezone.
export function checkScope(
  db: OfficeDb,
  tenant: string,
  actual: Scope | undefined,
  limit?: Scope,
): asserts actual is Scope {
  requireOffice(
    actual &&
      Array.isArray(actual.objects) &&
      actual.objects.length &&
      actual.objects.length <= 256 &&
      new Set(actual.objects).size === actual.objects.length &&
      Object.keys(actual).every((k) => ['objects', 'start', 'endExclusive', 'timezone'].includes(k)),
    'INVALID_INPUT',
    'Specify the exact work scope.',
  );
  for (const id of actual.objects) text(id, 'object', 256);
  if (actual.start !== undefined || actual.endExclusive !== undefined || actual.timezone !== undefined) {
    requireOffice(
      actual.start &&
        actual.endExclusive &&
        date(actual.start) &&
        date(actual.endExclusive) &&
        actual.start < actual.endExclusive &&
        actual.timezone ===
          db.get<{ timezone: string }>('SELECT timezone FROM tenants WHERE tenant_id=?', tenant)?.timezone,
      'INVALID_INPUT',
      'Use company-local dates and timezone.',
    );
  }
  if (limit)
    requireOffice(
      actual.objects.every((id) => limit.objects.includes(id)) &&
        (!limit.start ||
          (actual.start &&
            actual.start >= limit.start &&
            actual.endExclusive &&
            actual.endExclusive <= limit.endExclusive!)),
      'FORBIDDEN',
      'The work exceeds the approved scope. Request a new decision.',
    );
}

function chain(db: OfficeDb, tenant: string, origin: string) {
  const rows = db.all<Plan>(
    `SELECT t.*,r.affected_goals,s.plan_goals FROM tasks t
    JOIN requirements r ON r.tenant_id=t.tenant_id AND r.task_id=t.task_id AND r.req_version=1
    LEFT JOIN submissions s ON s.tenant_id=t.tenant_id AND s.task_id=t.task_id AND s.submission_id=t.latest_submission_id
    WHERE t.tenant_id=? AND t.origin_message_id=? AND t.review_kind='plan'`,
    tenant,
    origin,
  );
  const next = new Map(rows.map((row) => [row.predecessor_plan_task_id, row]));
  const goals = new Map<string, { plan: Plan; goal: Goal | undefined }>();
  let last: Plan | undefined;
  for (let p = next.get(null); p; p = next.get(p.task_id)) {
    last = p;
    const listed: Goal[] = JSON.parse(p.plan_goals ?? '[]');
    const affected: string[] = JSON.parse(p.affected_goals ?? 'null') ?? listed.map((g) => g.key);
    for (const key of affected) goals.set(key, { plan: p, goal: listed.find((g) => g.key === key) });
  }
  return { last, goals };
}

export function checkNewPlan(db: OfficeDb, tenant: string, origin: string, predecessor?: string, affected?: string[]) {
  const { last } = chain(db, tenant, origin);
  requireOffice(
    last
      ? last.task_id === predecessor &&
          ['accepted', 'cancelled'].includes(last.status) &&
          Array.isArray(affected) &&
          affected.length &&
          new Set(affected).size === affected.length
      : predecessor === undefined && affected === undefined,
    'REVISION_CONFLICT',
    'Inspect the latest plan and identify affected goals.',
  );
  for (const key of affected ?? []) text(key, 'goal key', 80);
}

export function planSubmission(db: OfficeDb, task: TaskRow, goals?: readonly Goal[]) {
  if (task.review_kind !== 'plan') {
    requireOffice(goals === undefined, 'INVALID_INPUT', 'Only plans have goals.');
    return null;
  }
  requireOffice(
    Array.isArray(goals) &&
      goals.length &&
      goals.length <= 32 &&
      new Set(goals.map((g) => g.key)).size === goals.length,
    'INVALID_INPUT',
    'List independent goals with unique stable keys.',
  );
  const affected: string[] | null = JSON.parse(
    db.get<{ affected_goals: string | null }>(
      'SELECT affected_goals FROM requirements WHERE tenant_id=? AND task_id=? AND req_version=1',
      task.tenant_id,
      task.task_id,
    )?.affected_goals ?? 'null',
  );
  requireOffice(
    !affected || (affected.length === goals.length && goals.every((g) => affected.includes(g.key))),
    'INVALID_INPUT',
    'Submit exactly the affected goals.',
  );
  for (const g of goals) {
    text(g.key, 'goal key', 80);
    text(g.result, 'result', 2048);
    text(g.acceptance, 'acceptance', 2048);
    requireOffice(g.stop === undefined || typeof g.stop === 'boolean', 'INVALID_INPUT', 'Invalid stop decision.');
    checkScope(db, task.tenant_id, g.scope);
    const prior = db.get<TaskRow>(
      `SELECT t.* FROM tasks t WHERE tenant_id=? AND origin_message_id=?
      AND plan_goal_key=? AND status='accepted' AND delivery_stopped_by IS NULL
      AND NOT EXISTS (SELECT 1 FROM human_deliveries d WHERE d.tenant_id=t.tenant_id AND d.root_task_id=t.task_id)`,
      task.tenant_id,
      task.origin_message_id,
      g.key,
    );
    requireOffice(
      prior?.task_id === g.existingTaskId,
      'REVISION_CONFLICT',
      'Identify the accepted, undelivered result to keep or stop.',
    );
    if (prior && !g.stop) checkScope(db, task.tenant_id, taskScope(db, prior), g.scope);
  }
  return JSON.stringify(goals);
}

export function verifyExecution(db: OfficeDb, tenant: string, origin: string, approval?: Approval, scope?: Scope) {
  const { last, goals } = chain(db, tenant, origin);
  if (!last && !approval && !scope) return;
  const entry = approval && goals.get(approval.goal);
  requireOffice(
    entry?.goal &&
      !entry.goal.stop &&
      entry.plan.status === 'accepted' &&
      entry.plan.task_id === approval?.taskId &&
      entry.plan.latest_submission_id === approval.submissionId,
    'FORBIDDEN',
    'Current approval of this goal is required.',
  );
  checkScope(db, tenant, scope, entry.goal.scope);
}

export function taskScope(db: OfficeDb, t: TaskRow): Scope | undefined {
  const raw = db.get<{ execution_scope: string | null }>(
    'SELECT execution_scope FROM requirements WHERE tenant_id=? AND task_id=? AND req_version=?',
    t.tenant_id,
    t.task_id,
    t.req_version,
  )?.execution_scope;
  return raw ? JSON.parse(raw) : undefined;
}

export function currentApproval(t: TaskRow): Approval | undefined {
  return t.plan_goal_key
    ? { taskId: t.approved_plan_task_id!, submissionId: t.approved_plan_submission_id!, goal: t.plan_goal_key }
    : undefined;
}

export function verifyTask(db: OfficeDb, t: TaskRow, actual?: Scope) {
  const root = t.parent_id
    ? db.get<TaskRow>('SELECT * FROM tasks WHERE tenant_id=? AND task_id=?', t.tenant_id, t.parent_id)!
    : t;
  if (root.review_kind === 'plan' || !root.origin_message_id) return;
  // A cancelled task can still report its cleanup. A superseding approval must name the exact retained result.
  if (t.status === 'cancelled') return;
  if (root.status === 'accepted' && root.plan_goal_key) {
    requireOffice(!root.delivery_stopped_by, 'FORBIDDEN', 'The Owner stopped delivery of this result.');
    const entry = chain(db, root.tenant_id, root.origin_message_id).goals.get(root.plan_goal_key);
    if (entry?.plan.status === 'accepted' && entry.goal?.existingTaskId === root.task_id && !entry.goal.stop) {
      checkScope(db, root.tenant_id, taskScope(db, root), entry.goal.scope);
      return;
    }
  }
  const parentScope = taskScope(db, root);
  verifyExecution(db, t.tenant_id, root.origin_message_id, currentApproval(root), parentScope);
  if (parentScope && t.parent_id) checkScope(db, t.tenant_id, taskScope(db, t), parentScope);
  if (actual) checkScope(db, t.tenant_id, actual, taskScope(db, t));
}

export function executionAllowed(db: OfficeDb, t: TaskRow) {
  try {
    verifyTask(db, t);
    return true;
  } catch (error) {
    if (error instanceof OfficeError && ['FORBIDDEN', 'INVALID_INPUT'].includes(error.code)) return false;
    throw error;
  }
}

export function pendingGoals(db: OfficeDb, tenant: string) {
  const pending = [];
  for (const row of db.all<{ origin_message_id: string }>(
    `SELECT DISTINCT origin_message_id FROM tasks
    WHERE tenant_id=? AND review_kind='plan' AND status='accepted'`,
    tenant,
  )) {
    const origin = row.origin_message_id;
    const principal = employeePrincipal(db.chief(tenant).employee_id);
    if (
      !db.get(
        `SELECT 1 FROM messages m JOIN conversations c USING(tenant_id,conversation_id)
      WHERE m.tenant_id=? AND m.message_id=? AND ? IN(c.participant_a,c.participant_b)`,
        tenant,
        origin,
        principal,
      )
    )
      continue;
    for (const [key, { plan, goal }] of chain(db, tenant, origin).goals) {
      if (!goal || goal.stop || plan.status !== 'accepted') continue;
      const root = db.get<TaskRow>(
        'SELECT * FROM tasks WHERE tenant_id=? AND origin_message_id=? AND plan_goal_key=?',
        tenant,
        origin,
        key,
      );
      if (
        !root ||
        (root.approved_plan_submission_id !== plan.latest_submission_id &&
          !['cancelled', 'accepted'].includes(root.status))
      ) {
        pending.push({
          origin,
          taskId: plan.task_id,
          submissionId: plan.latest_submission_id,
          goal: key,
          scope: goal.scope,
          result: goal.result,
          acceptance: goal.acceptance,
          ...(root && { rebindTask: root.task_id }),
        });
      }
    }
  }
  return pending;
}
