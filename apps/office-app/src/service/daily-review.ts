import { randomUUID } from 'node:crypto';
import { employeePrincipal, iso, requireOffice, text, type EmployeeRow, type OfficeDb } from './database.js';


const DAY = 24 * 60 * 60 * 1000;

type ReviewUnit = {
  tenantId: string;
  unitId: string;
  headId: string;
  timezone: string;
  createdAt: number;
};

type DailyRun = {
  tenant_id: string;
  org_design_unit_id: string;
  local_date: string;
  reminder_id: string;
  assignee_employee_id: string;
  status: 'pending' | 'completed';
  skipped_days: number;
};

export interface DailyReviewResult {
  disposition: 'report' | 'no_recommendation';
  report?: string;
}

function localTime(time: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-CA-u-ca-iso8601-nu-latn', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(time));
  const { year, month, day, hour, minute, second } = Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
  return Date.UTC(year!, month! - 1, day!, hour, minute, second);
}

function localMidnight(time: number, timeZone: string): number {
  return Math.floor(localTime(time, timeZone) / DAY) * DAY;
}

function fromLocalTime(time: number, timeZone: string): number {
  const first = time - (localTime(time, timeZone) - time);
  return first + (time - localTime(first, timeZone));
}

export function dueReviewDay(now: number, timezone: string, createdAt: number) {
  const morning = localMidnight(now, timezone) + 9 * 60 * 60 * 1000;
  const planned = fromLocalTime(morning, timezone) <= now ? morning : morning - DAY;
  const dueAt = fromLocalTime(planned, timezone);
  if (dueAt < createdAt) return undefined;
  return { localDate: iso(planned).slice(0, 10), dueAt };
}

export function reviewWindowStart(now: number, timezone: string, days: 7 | 14 | 21 | 28): number {
  return fromLocalTime(localMidnight(now, timezone) - (days - 1) * DAY, timezone);
}

const unitsSql = `SELECT u.tenant_id AS tenantId, u.unit_id AS unitId, u.head_employee_id AS headId,
  t.timezone, t.created_at AS createdAt FROM org_units u JOIN tenants t USING (tenant_id)
  WHERE u.system_role = 'org_design' AND u.active = 1`;

const activeRunSql = `SELECT d.* FROM daily_review_runs d JOIN org_units u
  ON u.tenant_id = d.tenant_id AND u.unit_id = d.org_design_unit_id AND u.active = 1 AND u.system_role = 'org_design'
  WHERE d.tenant_id = ? AND d.reminder_id = ? AND d.assignee_employee_id = ? AND d.status = 'pending'
    AND u.head_employee_id = d.assignee_employee_id`;

export function syncDailyReviewReminders(db: OfficeDb): void {
  const now = db.now();
  const units = db.all<ReviewUnit>(unitsSql);
  if (!units.length) return;
  db.write(() => {
    for (const unit of units) {
      const due = dueReviewDay(now, unit.timezone, unit.createdAt);
      if (!due) continue;
      const review = db.get<DailyRun>(`SELECT * FROM daily_review_runs WHERE tenant_id = ? AND org_design_unit_id = ?
        ORDER BY local_date DESC LIMIT 1`, unit.tenantId, unit.unitId);
      if (review && (review.local_date > due.localDate ||
        review.local_date === due.localDate && review.status === 'completed')) continue;
      const head = db.get<EmployeeRow>('SELECT * FROM employees WHERE tenant_id = ? AND employee_id = ? AND active = 1',
        unit.tenantId, unit.headId);
      const installation = head && db.installation(unit.tenantId, unit.headId);
      const current = review?.status === 'pending' && review.assignee_employee_id === unit.headId &&
        installation && db.get(`SELECT 1 FROM reminders WHERE tenant_id = ? AND reminder_id = ?
        AND installation_id = ? AND incarnation_id = ? AND grant_id = ? AND status IN ('scheduled', 'due')`,
      unit.tenantId, review.reminder_id, installation.installation_id, installation.incarnation_id, installation.grant_id);
      if (current && review.local_date === due.localDate) continue;

      if (review?.status === 'pending') {
        const cancelled = db.run(`UPDATE reminders SET status = 'cancelled', revision = revision + 1
          WHERE tenant_id = ? AND reminder_id = ? AND status IN ('scheduled', 'due')`, unit.tenantId, review.reminder_id);
        if (cancelled.changes) db.bumpHome(unit.tenantId, [review.assignee_employee_id]);
      }
      if (!head || !installation) continue;

      const id = randomUUID();
      db.run(`INSERT INTO reminders (tenant_id, reminder_id, employee_id, agent_id, installation_id, incarnation_id, grant_id,
        trigger_at, note, status, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 1)`,
      unit.tenantId, id, unit.headId, head.agent_id, installation.installation_id, installation.incarnation_id, installation.grant_id,
      due.dueAt, 'Review the company’s recent delegated work.');
      const createdDay = localMidnight(unit.createdAt, unit.timezone);
      const createdMorning = fromLocalTime(createdDay + 9 * 60 * 60 * 1000, unit.timezone);
      const baselineDay = review?.local_date ?? iso(createdDay - (createdMorning >= unit.createdAt ? DAY : 0)).slice(0, 10);
      const elapsedDays = (Date.parse(due.localDate) - Date.parse(baselineDay)) / DAY;
      const skipped = Math.max(0, elapsedDays - (review?.status === 'pending' ? 0 : 1));
      db.run(`INSERT INTO daily_review_runs (tenant_id, org_design_unit_id, local_date, reminder_id, assignee_employee_id,
        status, skipped_days, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)
        ON CONFLICT (tenant_id, org_design_unit_id, local_date)
        DO UPDATE SET reminder_id = excluded.reminder_id, assignee_employee_id = excluded.assignee_employee_id,
          updated_at = excluded.updated_at WHERE status = 'pending'`,
      unit.tenantId, unit.unitId, due.localDate, id, unit.headId, skipped, now, now);
    }
  });
}

export function reviewRecord(db: OfficeDb, tenantId: string, reminderId: string) {
  return db.get<DailyRun>('SELECT * FROM daily_review_runs WHERE tenant_id = ? AND reminder_id = ?', tenantId, reminderId);
}

export function reviewReminderIsCurrent(db: OfficeDb, tenantId: string, reminderId: string, employeeId: string): boolean {
  return !reviewRecord(db, tenantId, reminderId) || Boolean(db.get(activeRunSql, tenantId, reminderId, employeeId));
}

export function reviewStatistics(db: OfficeDb, actor: EmployeeRow, reminderId: string) {
  const run = db.get<DailyRun>(activeRunSql, actor.tenant_id, reminderId, actor.employee_id);
  if (!run) return undefined;
  return {localDate:run.local_date,skippedDays:run.skipped_days,...queryOrgReviewMetrics(db,actor)};
}

export type ReviewPage = { until?:number; after?:{time:number; id:string}; limit?:number };
export function queryOrgReviewMetrics(db:OfficeDb,actor:EmployeeRow,input:ReviewPage={}) {
  const tenant=actor.tenant_id;
  const unit=db.get<ReviewUnit>(unitsSql+' AND u.tenant_id=? AND u.head_employee_id=?',tenant,actor.employee_id);
  requireOffice(unit && db.employee(tenant,actor.employee_id).active && db.installation(tenant,actor.employee_id),
    'FORBIDDEN','Review access requires the current organization design appointment.');
  const observed=db.now(), now=input.until ?? observed, limit=input.limit ?? 10;
  requireOffice(Number.isSafeInteger(now) && now>0 && now<=observed && Number.isInteger(limit) && limit>0 && limit<=50 &&
    (!input.after || (input.until && Number.isSafeInteger(input.after.time) && typeof input.after.id==='string')),
    'INVALID_INPUT','Use the original cutoff and the next sample cursor.');
  const start28=reviewWindowStart(now,unit.timezone,28);
  const start7=reviewWindowStart(now,unit.timezone,7);
  // Office task ACL is tenant-wide for active employees. Never resolve a source DM to obtain its content.
  const roots=db.all<{id:string; title:string; sourceId:string; createdAt:number; firstAt:number; assigneeId:string;
    status:string; held:number; assignedChildren:number; revisions:number; childRevisions:number; reassignments:number;
    firstUnit:string|null; currentUnit:string|null; readable:number; acceptedAt:number|null; deliveredAt:number|null; stopped:string|null}>(`
    WITH eligible AS (SELECT task_id,tenant_id,origin_message_id,created_at FROM tasks WHERE tenant_id=?
      AND parent_id IS NULL AND origin_message_id IS NOT NULL AND reviewer_kind='employee' AND created_at<=?),
    origins AS (SELECT origin_message_id,MIN(created_at) firstAt FROM eligible GROUP BY origin_message_id)
    SELECT t.task_id id,t.title,t.origin_message_id sourceId,t.created_at createdAt,o.firstAt,t.assignee_id assigneeId,
      t.status,t.held,t.assigned_unit_id currentUnit,t.delivery_stopped_by stopped,
      EXISTS(SELECT 1 FROM messages m JOIN conversations d USING(tenant_id,conversation_id)
        WHERE m.tenant_id=t.tenant_id AND m.message_id=t.origin_message_id AND ? IN(d.participant_a,d.participant_b)) readable,
      (SELECT COUNT(*) FROM tasks a WHERE a.tenant_id=t.tenant_id AND a.parent_id=t.task_id) assignedChildren,
      (SELECT COUNT(*) FROM tasks a JOIN task_changes c USING(tenant_id,task_id)
        WHERE a.tenant_id=t.tenant_id AND a.parent_id=t.task_id AND c.kind='revise') childRevisions,
      (SELECT COUNT(*) FROM task_changes c WHERE c.tenant_id=t.tenant_id AND c.task_id=t.task_id AND c.kind='revise') revisions,
      (SELECT COUNT(*) FROM task_changes c WHERE c.tenant_id=t.tenant_id AND c.task_id=t.task_id AND c.kind='reassign') reassignments,
      (SELECT old_unit_id FROM task_changes c WHERE c.tenant_id=t.tenant_id AND c.task_id=t.task_id AND c.kind='reassign'
        ORDER BY revision LIMIT 1) firstUnit,
      (SELECT created_at FROM task_changes c WHERE c.tenant_id=t.tenant_id AND c.task_id=t.task_id AND c.kind='accept') acceptedAt,
      (SELECT updated_at FROM human_deliveries d WHERE d.tenant_id=t.tenant_id AND d.root_task_id=t.task_id
        AND d.status='delivered') deliveredAt
    FROM eligible e JOIN tasks t USING(tenant_id,task_id) JOIN origins o ON o.origin_message_id=e.origin_message_id
    WHERE e.created_at>=? ORDER BY e.created_at DESC,e.task_id DESC`,tenant,now,employeePrincipal(actor.employee_id),start28);
  const groups=new Map<string,number>();
  for (const row of roots) if (!groups.has(row.sourceId)) groups.set(row.sourceId,groups.size+1);
  const window = (start:number,end=now+1) => {
    const records=roots.filter(r=>r.createdAt>=start && r.createdAt<end);
    const sources=new Set(records.map(r=>r.sourceId));
    const completed=records.filter(r=>r.status==='accepted');
    const revised=completed.filter(r=>r.revisions>0).length;
    const assigned=new Map<string,number>();
    for (const item of records) assigned.set(item.assigneeId,(assigned.get(item.assigneeId) ?? 0)+1);
    return {
      start:iso(start),deliverables:records.length,sourceGroups:sources.size,activeSourceGroups:sources.size,
      firstDelegatedSources:new Set(records.filter(r=>r.firstAt>=start).map(r=>r.sourceId)).size,
      inaccessibleSources:new Set(records.filter(r=>!r.readable).map(r=>r.sourceId)).size,
      revisedAccepted:revised,revisionRate:completed.length ? revised/completed.length : null,
      childRevisions:records.reduce((n,r)=>n+r.childRevisions,0),
      undelivered:completed.filter(r=>r.deliveredAt===null && !r.stopped).length,
      stoppedDeliveries:completed.filter(r=>r.stopped).length,
      completed: records.filter(item => item.status === 'accepted').length,
      cancelled: records.filter(item => item.status === 'cancelled').length,
      awaitingReview: records.filter(item => item.status === 'pending_review' && !item.held).length,
      heldForCoordination: records.filter(item => item.held && item.status !== 'cancelled' && item.status !== 'accepted').length,
      subTasks: records.reduce((count, item) => count + item.assignedChildren, 0),
      revisions: records.reduce((count, item) => count + item.revisions, 0),
      reassignments: records.reduce((count, item) => count + item.reassignments, 0),
      assigned: Object.fromEntries(assigned),
    };
  };
  const page=roots.filter(r=>!input.after || r.createdAt<input.after.time ||
    (r.createdAt===input.after.time && r.id<input.after.id));
  const last=page[limit-1];
  const boundaries=[start28,reviewWindowStart(now,unit.timezone,21),reviewWindowStart(now,unit.timezone,14),start7];
  const backlog=db.all<{unit:string|null; count:number}>(`SELECT assigned_unit_id unit,COUNT(*) count FROM tasks WHERE tenant_id=? AND created_at<=?
    AND parent_id IS NULL AND origin_message_id IS NOT NULL AND reviewer_kind='employee'
    AND (status NOT IN ('accepted','cancelled') OR cleanup_status='cleanup_pending' OR
      (delivery_stopped_by IS NULL AND NOT EXISTS (SELECT 1 FROM human_deliveries d
        WHERE d.tenant_id=tasks.tenant_id AND d.root_task_id=tasks.task_id AND d.terminal_revision=tasks.revision AND d.status='delivered')))
    GROUP BY assigned_unit_id`,tenant,now);
  return {asOf:iso(now),observedAt:iso(observed),timezone:unit.timezone,backlog,
    sevenDays:window(start7),twentyEightDays:window(start28),weeks:boundaries.map((start,i)=>window(start,boundaries[i+1])),
    samples:page.slice(0,limit).map(r=>({id:r.id,title:r.title,group:groups.get(r.sourceId)!,createdAt:iso(r.createdAt),
      currentUnit:r.currentUnit,firstUnit:r.reassignments?r.firstUnit:r.currentUnit,revisions:r.revisions,
      acceptanceMs:r.acceptedAt===null?null:r.acceptedAt-r.createdAt,deliveryMs:r.deliveredAt===null?null:r.deliveredAt-r.createdAt})),
    next:last && page.length>limit ? {until:now,after:{time:last.createdAt,id:last.id},limit} : null};
}

export function completeDailyReview(db: OfficeDb, actor: EmployeeRow, reminderId: string, operationKey: string, result: DailyReviewResult) {
  const run = db.get<DailyRun>(activeRunSql, actor.tenant_id, reminderId, actor.employee_id);
  requireOffice(run, 'REVISION_CONFLICT', 'Inspect the current daily review responsibility.');
  requireOffice(result.disposition === 'report' || result.disposition === 'no_recommendation', 'INVALID_INPUT', 'Choose a review result.');
  if (result.disposition === 'report') text(result.report, 'review result', 16384);
  else requireOffice(result.report === undefined, 'INVALID_INPUT', 'Choose report to include a recommendation.');
  const now = db.now();
  db.run(`UPDATE daily_review_runs SET status = 'completed', completion_receipt_key = ?, completed_at = ?, updated_at = ?
    WHERE tenant_id = ? AND org_design_unit_id = ? AND local_date = ?`,
  operationKey, now, now, actor.tenant_id, run.org_design_unit_id, run.local_date);
  return { localDate: run.local_date, disposition: result.disposition,
    ...(result.report === undefined ? {} : { report: result.report }), completedAt: iso(now) };
}
