import { cancellationDetail } from './cleanup.js';
import { digest, employeePrincipal, HUMAN, type EmployeeRow, type OfficeDb, requireOffice, text } from './database.js';
import { getTask, openWorkSql, type TaskRow } from './read-model.js';

export interface RouterHandoffSelection {
  departmentId: string;
  taskId: string;
  taskRevision: number;
  submissionId: string;
  documentVersion: number;
  outgoingEmployeeId: string;
  outgoingRevision: number;
  incomingEmployeeId: string;
  incomingRevision: number;
}

export interface ConfirmRouterHandoffInput extends RouterHandoffSelection {
  operationKey: string;
}

interface HandoffRow {
  submission_id: string;
  sub_version: number;
  department_id: string;
  outgoing_employee_id: string;
  outgoing_revision: number;
  outgoing_binding: string;
  incoming_employee_id: string;
  incoming_revision: number;
  incoming_binding: string;
  body: string;
  acknowledged_at: number | null;
  applied_order: number | null;
}

const missing = '当前交接资料不可用，请重新核对任职人员及文档版本。';

function binding(db: OfficeDb, employee: EmployeeRow) {
  const installation = db.installation(employee.tenant_id, employee.employee_id);
  if (installation) return JSON.stringify([installation.installation_id, installation.incarnation_id, installation.grant_id]);
}

function currentDocument(db: OfficeDb, task: TaskRow): HandoffRow | undefined {
  if (!task.latest_submission_id || !db.hasRouterHandoffs()) return;
  return db.get<HandoffRow>(`SELECT h.*, s.sub_version FROM router_handoff_documents h JOIN submissions s USING (tenant_id, submission_id)
    WHERE h.tenant_id = ? AND h.submission_id = ? AND s.task_id = ? AND s.req_version = ? AND s.submitter_id = ?`,
  task.tenant_id, task.latest_submission_id, task.task_id, task.req_version, task.assignee_id);
}

export function eligibleRouterHandoffMembers(db: OfficeDb, chief: EmployeeRow, outgoing: EmployeeRow, incomingId: string) {
  if (chief.role !== 'chief' || !chief.active || !binding(db, chief) ||
      !outgoing.active || outgoing.role !== 'department_router' || !outgoing.department_id ||
      outgoing.tenant_id !== chief.tenant_id || outgoing.space_id !== chief.space_id) return;
  const incoming = db.get<EmployeeRow>('SELECT * FROM employees WHERE tenant_id = ? AND employee_id = ? AND active = 1',
    chief.tenant_id, incomingId);
  if (!incoming || incoming.role !== 'executor' || incoming.department_id !== outgoing.department_id ||
      incoming.space_id !== outgoing.space_id) return;
  const outgoingBinding = binding(db, outgoing), incomingBinding = binding(db, incoming);
  if (!outgoingBinding || !incomingBinding) return;
  return { chief, outgoing, incoming, outgoingBinding, incomingBinding, departmentId: outgoing.department_id };
}

function proposedMembers(db: OfficeDb, task: TaskRow) {
  if (task.parent_id !== null || task.internal_only !== 1) return;
  const chief = db.chief(task.tenant_id);
  if (task.reviewer_id !== chief.employee_id) return;
  const requirement = db.get<{ links: string }>('SELECT links FROM requirements WHERE tenant_id = ? AND task_id = ? AND req_version = ?',
    task.tenant_id, task.task_id, task.req_version);
  const candidates = (JSON.parse(requirement?.links ?? '[]') as { entity_type: string; id: string }[])
    .filter(ref => ref.entity_type === 'employee' && ref.id !== task.assignee_id);
  if (candidates.length !== 1) return;
  return eligibleRouterHandoffMembers(db, chief, db.employee(task.tenant_id, task.assignee_id, false), candidates[0].id);
}

function sameMembers(db: OfficeDb, task: TaskRow, doc: HandoffRow) {
  const members = proposedMembers(db, task);
  return members && members.departmentId === doc.department_id &&
    members.outgoing.employee_id === doc.outgoing_employee_id && members.incoming.employee_id === doc.incoming_employee_id &&
    members.outgoing.revision === doc.outgoing_revision && members.incoming.revision === doc.incoming_revision &&
    members.outgoingBinding === doc.outgoing_binding && members.incomingBinding === doc.incoming_binding ? members : undefined;
}

function candidateProof(task: TaskRow, members: NonNullable<ReturnType<typeof proposedMembers>>) {
  return digest(JSON.stringify([task.tenant_id, task.task_id, task.revision, task.req_version, members.departmentId,
    members.outgoing.employee_id, members.outgoing.revision, members.outgoingBinding,
    members.incoming.employee_id, members.incoming.revision, members.incomingBinding]));
}

export function routerHandoffCandidate(db: OfficeDb, task: TaskRow, actor: EmployeeRow) {
  if (actor.role !== 'department_router' || task.assignee_id !== actor.employee_id) return;
  const members = proposedMembers(db, task);
  return members && { name: members.incoming.name, proof: candidateProof(task, members) };
}

export function saveRouterHandoffDocument(db: OfficeDb, task: TaskRow, submissionId: string, body: string, proof: string): string {
  text(body, 'handoff document', 16384);
  requireOffice(Buffer.from(body).toString('utf8') === body, 'INVALID_INPUT', 'Use a well-formed handoff document.');
  const members = proposedMembers(db, task);
  requireOffice(members && proof === candidateProof(task, members), 'REVISION_CONFLICT',
    'The designated successor or their current position changed. Open the latest task before sharing the document.');
  db.ensureRouterHandoffs();
  db.run(`INSERT INTO router_handoff_documents (tenant_id, submission_id, department_id,
    outgoing_employee_id, outgoing_revision, outgoing_binding, incoming_employee_id, incoming_revision, incoming_binding, body)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, task.tenant_id, submissionId, members.departmentId,
  members.outgoing.employee_id, members.outgoing.revision, members.outgoingBinding,
  members.incoming.employee_id, members.incoming.revision, members.incomingBinding, body);
  return members.incoming.employee_id;
}

export function notifyRouterHandoff(db: OfficeDb, task: TaskRow, employeeId: string): void {
  const requestId = db.enqueue(task.tenant_id, employeeId, 'task', task.task_id);
  db.run('UPDATE router_handoff_documents SET incoming_notice_id = ? WHERE tenant_id = ? AND submission_id = ?',
    requestId, task.tenant_id, task.latest_submission_id);
}

export function currentRouterHandoffNoticeSql(db: OfficeDb): string {
  if (!db.hasRouterHandoffs()) return '0';
  return `EXISTS (
    SELECT 1 FROM router_handoff_documents h
    JOIN tasks plan ON plan.tenant_id = h.tenant_id AND plan.latest_submission_id = h.submission_id
    JOIN employees predecessor ON predecessor.tenant_id = h.tenant_id AND predecessor.employee_id = h.outgoing_employee_id
      AND predecessor.role = 'department_router' AND predecessor.active = 1 AND predecessor.department_id = h.department_id
      AND predecessor.revision = h.outgoing_revision AND predecessor.employee_id = plan.assignee_id
    JOIN employees successor ON successor.tenant_id = h.tenant_id AND successor.employee_id = h.incoming_employee_id
      AND successor.role = 'executor' AND successor.active = 1 AND successor.department_id = h.department_id
      AND successor.space_id = predecessor.space_id AND successor.revision = h.incoming_revision
    JOIN installations old_binding ON old_binding.tenant_id = h.tenant_id AND old_binding.employee_id = predecessor.employee_id
      AND old_binding.revoked_at IS NULL AND old_binding.installation_id = json_extract(h.outgoing_binding,'$[0]')
      AND old_binding.incarnation_id = json_extract(h.outgoing_binding,'$[1]') AND old_binding.grant_id = json_extract(h.outgoing_binding,'$[2]')
    JOIN installations new_binding ON new_binding.tenant_id = h.tenant_id AND new_binding.employee_id = successor.employee_id
      AND new_binding.revoked_at IS NULL AND new_binding.installation_id = json_extract(h.incoming_binding,'$[0]')
      AND new_binding.incarnation_id = json_extract(h.incoming_binding,'$[1]') AND new_binding.grant_id = json_extract(h.incoming_binding,'$[2]')
    JOIN employees reviewer ON reviewer.tenant_id = h.tenant_id AND reviewer.employee_id = plan.reviewer_id
      AND reviewer.active = 1 AND reviewer.role = 'chief' AND reviewer.space_id = predecessor.space_id
    JOIN installations chief_binding ON chief_binding.tenant_id = h.tenant_id AND chief_binding.employee_id = reviewer.employee_id
      AND chief_binding.revoked_at IS NULL
    WHERE h.incoming_notice_id = o.request_id AND h.tenant_id = o.tenant_id AND h.incoming_employee_id = o.employee_id
      AND plan.task_id = o.subject_id AND plan.status = 'pending_review' AND h.acknowledged_at IS NULL
      ${db.hasTaskHold() ? 'AND plan.held = 0' : ''}
  )`;
}

export function isRouterHandoffNotice(db: OfficeDb, requestId: string): boolean {
  return db.hasRouterHandoffs() && !!db.get('SELECT 1 FROM router_handoff_documents WHERE incoming_notice_id = ?', requestId);
}

export const hasRouterHandoffNoticeSql = `EXISTS (
  SELECT 1 FROM router_handoff_documents h WHERE h.incoming_notice_id = o.request_id
)`;

// Retirement is not a publication receipt. A hold or temporary loss of access does not retire a notice.
export const supersededRouterHandoffNoticeSql = `EXISTS (
  SELECT 1 FROM router_handoff_documents h
  JOIN submissions s ON s.tenant_id = h.tenant_id AND s.submission_id = h.submission_id
  JOIN tasks plan ON plan.tenant_id = s.tenant_id AND plan.task_id = s.task_id
  JOIN employees predecessor ON predecessor.tenant_id = h.tenant_id AND predecessor.employee_id = h.outgoing_employee_id
  JOIN employees successor ON successor.tenant_id = h.tenant_id AND successor.employee_id = h.incoming_employee_id
  WHERE h.incoming_notice_id = o.request_id AND h.tenant_id = o.tenant_id AND h.incoming_employee_id = o.employee_id
    AND o.subject_type = 'task' AND plan.task_id = o.subject_id
    AND (h.acknowledged_at IS NOT NULL OR plan.status IN ('revision_requested', 'accepted', 'cancelled')
      OR plan.latest_submission_id IS NOT h.submission_id OR plan.req_version <> s.req_version
      OR predecessor.revision > h.outgoing_revision OR successor.revision > h.incoming_revision)
)`;

export function routerHandoffSuccessor(db: OfficeDb, task: TaskRow): string | undefined {
  return currentDocument(db, task)?.incoming_employee_id;
}

function visibleDocument(db: OfficeDb, task: TaskRow, actor: EmployeeRow) {
  const doc = currentDocument(db, task);
  if (!doc || !actor.active || ![doc.outgoing_employee_id, doc.incoming_employee_id, task.reviewer_id].includes(actor.employee_id)) return;
  if (task.status !== 'pending_review' && task.status !== 'accepted') return;
  if (doc.applied_order === null) return sameMembers(db, task, doc) ? doc : undefined;
  if (actor.role === 'chief' && actor.employee_id === task.reviewer_id) return doc;
  const originalBinding = actor.employee_id === doc.outgoing_employee_id ? doc.outgoing_binding : doc.incoming_binding;
  if (actor.department_id === doc.department_id && binding(db, actor) === originalBinding) return doc;
}

export function routerHandoffView(db: OfficeDb, task: TaskRow, actor: EmployeeRow) {
  const doc = visibleDocument(db, task, actor);
  if (doc) return { body: doc.body, documentVersion: doc.sub_version, incomingEmployeeId: doc.incoming_employee_id,
    acknowledged: doc.acknowledged_at !== null, applied: doc.applied_order !== null };
}

export function canAcknowledgeRouterHandoff(db: OfficeDb, task: TaskRow, actor: EmployeeRow): boolean {
  if (actor.role !== 'executor' || task.status !== 'pending_review' || task.held) return false;
  const doc = visibleDocument(db, task, actor);
  return !!doc && doc.incoming_employee_id === actor.employee_id && doc.acknowledged_at === null;
}

export function acknowledgeRouterHandoff(db: OfficeDb, task: TaskRow, actor: EmployeeRow): boolean {
  const doc = visibleDocument(db, task, actor);
  requireOffice(doc && doc.incoming_employee_id === actor.employee_id, 'NOT_FOUND', missing);
  requireOffice(task.status === 'pending_review' && !task.held, 'TASK_ACTION_UNAVAILABLE', 'This handoff is not available for acknowledgment.');
  if (doc.acknowledged_at !== null) return false;
  db.run('UPDATE router_handoff_documents SET acknowledged_at = ? WHERE tenant_id = ? AND submission_id = ?',
    db.now(), task.tenant_id, doc.submission_id);
  return true;
}

export function routerHandoffReviewWaiting(db: OfficeDb, task: TaskRow) {
  const doc = currentDocument(db, task);
  return !!doc && (doc.acknowledged_at === null || !sameMembers(db, task, doc));
}

export function requireRouterHandoffAcknowledgment(db: OfficeDb, task: TaskRow): void {
  const doc = currentDocument(db, task);
  if (!doc) return;
  requireOffice(doc.acknowledged_at !== null && sameMembers(db, task, doc), 'CONFLICT',
    'The designated successor must acknowledge this exact document before it can be accepted.');
}

function approvedHandoff(db: OfficeDb, tenantId: string, spaceId: string, taskId: string) {
  text(taskId, 'plan task ID');
  const task = getTask(db, tenantId, taskId);
  const doc = currentDocument(db, task);
  const members = doc && sameMembers(db, task, doc);
  requireOffice(task.status === 'accepted' && doc && members && members.chief.space_id === spaceId &&
    doc.applied_order === null && doc.acknowledged_at !== null &&
    db.get(`SELECT 1 FROM task_changes WHERE tenant_id = ? AND task_id = ? AND revision = ?
      AND kind = 'accept' AND req_version = ? AND sub_version = ? AND actor_id = ?`,
    tenantId, taskId, task.revision, task.req_version, doc.sub_version, members.chief.employee_id),
  'NOT_FOUND', missing);
  const selection: RouterHandoffSelection = {
    departmentId: doc.department_id, taskId, taskRevision: task.revision,
    submissionId: doc.submission_id, documentVersion: doc.sub_version,
    outgoingEmployeeId: doc.outgoing_employee_id, outgoingRevision: doc.outgoing_revision,
    incomingEmployeeId: doc.incoming_employee_id, incomingRevision: doc.incoming_revision,
  };
  return { members, selection, body: doc.body };
}

export function readRouterHandoff(db: OfficeDb, tenantId: string, spaceId: string, taskId: string) {
  const { selection, body } = approvedHandoff(db, tenantId, spaceId, taskId);
  return { ...selection, body };
}

function hasUnsettledResponsibilities(db: OfficeDb, tenantId: string, employee: EmployeeRow): boolean {
  const id = employee.employee_id;
  if (db.get(`SELECT 1 FROM tasks t WHERE t.tenant_id = ? AND (t.assignee_id = ? OR t.reviewer_id = ?) AND ${openWorkSql} LIMIT 1`,
    tenantId, id, id)) return true;
  return db.all<TaskRow>(`SELECT t.* FROM tasks t WHERE t.tenant_id = ? AND
    (t.cleanup_status = 'cleanup_pending' OR (t.status NOT IN ('accepted', 'cancelled') AND EXISTS(
      SELECT 1 FROM tasks p WHERE p.tenant_id = t.tenant_id AND p.task_id = t.parent_id AND p.status = 'cancelled'))) AND
    (t.assignee_id = ? OR t.reviewer_id = ? OR EXISTS (SELECT 1 FROM cleanup_grants g WHERE g.tenant_id = t.tenant_id
      AND g.task_id = t.task_id AND g.substitute = ? AND g.revoked_at IS NULL))`,
  tenantId, id, id, employeePrincipal(id)).some(task => {
    const detail = cancellationDetail(db, task, HUMAN);
    return detail && !detail.ownCleanupConfirmed && [detail.effectiveReportActor, detail.effectiveConfirmActor]
      .some(actor => actor?.kind === 'agent' && actor.employeeId === id);
  });
}

export function confirmRouterHandoff(db: OfficeDb, tenantId: string, spaceId: string, input: ConfirmRouterHandoffInput, hostQuiescent: boolean) {
  const { operationKey, ...submitted } = input;
  requireOffice(db.chief(tenantId).space_id === spaceId, 'NOT_FOUND', missing);
  return db.operation(tenantId, HUMAN, operationKey, { kind: 'confirm_router_handoff', ...submitted }, () => {
    const { members, selection } = approvedHandoff(db, tenantId, spaceId, input.taskId);
    requireOffice(Object.keys(submitted).length === Object.keys(selection).length &&
      Object.entries(selection).every(([key, value]) => submitted[key as keyof RouterHandoffSelection] === value),
    'REVISION_CONFLICT', '请重新读取交接文档与两位员工的当前版本。');
    const { outgoing, incoming, departmentId, chief } = members;
    const ids = [outgoing.employee_id, incoming.employee_id] as const;
    requireOffice(hostQuiescent === true && !db.get(`SELECT 1 FROM worker_launches
      WHERE tenant_id = ? AND employee_id IN (?, ?) AND released_at IS NULL LIMIT 1`, tenantId, ...ids),
    'CONFLICT', '请等待两位员工的本轮工作自然结束，并确认他们的 Office 资源均已释放。');
    requireOffice(outgoing.position_brief == null && incoming.position_brief == null,
      'CONFLICT', '两位员工的现任岗位说明不会随交接沿用，请先通过原岗位说明入口处理。');
    requireOffice(![outgoing, incoming].some(employee => hasUnsettledResponsibilities(db, tenantId, employee)) &&
      (!db.knowledgeEnabled || !db.get(`SELECT 1 FROM knowledge
        WHERE tenant_id = ? AND department_id = ? AND status <> 'published' LIMIT 1`, tenantId, departmentId)),
    'CONFLICT', '仍有两位员工的未结任务、清理或本部门知识稿，请先在原权限下办结。');
    requireOffice(!db.get(`SELECT 1 FROM outbox o JOIN tasks t ON t.tenant_id = o.tenant_id AND t.task_id = o.subject_id
      JOIN installations i ON i.tenant_id = o.tenant_id AND i.employee_id = o.employee_id
        AND i.installation_id = o.installation_id AND i.incarnation_id = o.incarnation_id AND i.grant_id = o.grant_id AND i.revoked_at IS NULL
      WHERE o.tenant_id = ? AND o.employee_id IN (?, ?) AND o.subject_type = 'task' AND o.handed_off_at IS NULL
        AND (t.assignee_id = o.employee_id OR t.reviewer_id = o.employee_id OR EXISTS (SELECT 1 FROM router_handoff_documents h
          WHERE h.tenant_id = t.tenant_id AND h.submission_id = t.latest_submission_id AND h.incoming_notice_id = o.request_id))
        AND NOT ${supersededRouterHandoffNoticeSql}
      LIMIT 1`, tenantId, ...ids),
    'CONFLICT', '仍有原任务通知未完成认知交接，请先等待或处理。');

    const applied = db.get<{ next: number }>('SELECT COALESCE(MAX(applied_order), 0) + 1 AS next FROM router_handoff_documents WHERE tenant_id = ?', tenantId)!.next;
    requireOffice(Number.isSafeInteger(applied), 'OFFICE_STORAGE_ERROR', 'The handoff application sequence is exhausted.');
    db.run("UPDATE employees SET role = 'executor', revision = revision + 1 WHERE tenant_id = ? AND employee_id = ?", tenantId, outgoing.employee_id);
    db.run("UPDATE employees SET role = 'department_router', revision = revision + 1 WHERE tenant_id = ? AND employee_id = ?", tenantId, incoming.employee_id);
    db.run('UPDATE router_handoff_documents SET applied_order = ? WHERE tenant_id = ? AND submission_id = ?',
      applied, tenantId, selection.submissionId);
    db.run(`UPDATE employees SET my_role_revision = my_role_revision + 1 WHERE tenant_id = ? AND active = 1 AND department_id = ?`,
      tenantId, departmentId);
    db.run(`UPDATE employees SET home_projection_seq = home_projection_seq + 1
      WHERE tenant_id = ? AND active = 1 AND (department_id = ? OR employee_id = ?)`, tenantId, departmentId, chief.employee_id);
    return { ...selection, outgoingRevision: selection.outgoingRevision + 1, incomingRevision: selection.incomingRevision + 1 };
  });
}

export function readRouterPosition(db: OfficeDb, tenantId: string, spaceId: string, agentId: string) {
  text(agentId, 'agent ID');
  // Non-Office installations have no roster requirement. Host rejects a missing marker if
  // it has already adopted a role, so the absence of a record cannot restore an old session.
  if (!db.hasRouterHandoffs()) return null;
  const row = db.get<{ submissionId: string; role: EmployeeRow['role']; active: number; incoming: number }>(
    `SELECT h.submission_id AS submissionId, e.role, e.active, (h.incoming_employee_id = e.employee_id) AS incoming
     FROM employees e JOIN router_handoff_documents h ON h.tenant_id = e.tenant_id
       AND (h.outgoing_employee_id = e.employee_id OR h.incoming_employee_id = e.employee_id)
     WHERE e.tenant_id = ? AND e.space_id = ? AND e.agent_id = ? AND h.applied_order IS NOT NULL
     ORDER BY h.applied_order DESC LIMIT 1`, tenantId, spaceId, agentId);
  if (!row) return null;
  requireOffice(row.active && row.role === (row.incoming ? 'department_router' : 'executor'), 'NOT_FOUND', missing);
  return { role: row.role, submissionId: row.submissionId };
}
