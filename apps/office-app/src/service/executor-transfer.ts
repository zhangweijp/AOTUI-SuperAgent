import { employeePrincipal, HUMAN, requireOffice, text, type EmployeeRow, type OfficeDb } from './database.js';
import { cancellationDetail } from './cleanup.js';
import { getTask, type TaskRow } from './read-model.js';

export interface TransferExecutorInput {
  operationKey: string;
  departmentId: string;
  expectedRevision: number;
  planTaskId: string;
  expectedPlanRevision: number;
}

const unavailable = 'The requested object is unavailable.';

function currentRouter(db: OfficeDb, tenantId: string, spaceId: string, departmentId: string) {
  const router = db.get<Pick<EmployeeRow, 'employee_id'>>( `SELECT employee_id FROM employees
    WHERE tenant_id=? AND space_id=? AND department_id=? AND role='department_router' AND active=1`, tenantId, spaceId, departmentId);
  requireOffice(router && db.installation(tenantId, router.employee_id), 'NOT_FOUND', unavailable);
  return router.employee_id;
}

function hasUnsettledWork(db: OfficeDb, tenantId: string, employeeId: string, departmentId: string): boolean {
  if (db.get(`SELECT 1 FROM tasks WHERE tenant_id=? AND (assignee_id=? OR reviewer_id=?)
    AND status IN ('assigned','pending_review','revision_requested') LIMIT 1`, tenantId, employeeId, employeeId)) return true;

  const principal = employeePrincipal(employeeId);
  const cancelling = db.all<TaskRow>(`SELECT t.* FROM tasks t WHERE t.tenant_id=? AND t.cleanup_status='cleanup_pending' AND
    (t.assignee_id=? OR t.reviewer_id=? OR EXISTS (SELECT 1 FROM cleanup_grants g WHERE g.tenant_id=t.tenant_id
      AND g.task_id=t.task_id AND g.substitute=? AND g.revoked_at IS NULL))`, tenantId, employeeId, employeeId, principal);
  if (cancelling.some(task => {
    const detail = cancellationDetail(db, task, HUMAN);
    return detail && !detail.ownCleanupConfirmed && [detail.effectiveReportActor, detail.effectiveConfirmActor]
      .some(actor => actor?.kind === 'agent' && actor.employeeId === employeeId);
  })) return true;

  return db.knowledgeEnabled && Boolean(db.get(`SELECT 1 FROM knowledge
    WHERE tenant_id=? AND department_id=? AND author_id=? AND status<>'published' LIMIT 1`, tenantId, departmentId, employeeId));
}

export function transferExecutor(db: OfficeDb, tenantId: string, spaceId: string, employeeId: string,
  input: TransferExecutorInput, hostQuiescent: boolean) {
  const { operationKey, departmentId, expectedRevision, planTaskId, expectedPlanRevision } = input;
  text(employeeId, 'employee ID');
  text(departmentId, 'destination department ID');
  text(planTaskId, 'coordination task ID');
  requireOffice(Number.isSafeInteger(expectedRevision) && expectedRevision > 0 &&
    Number.isSafeInteger(expectedPlanRevision) && expectedPlanRevision > 0,
  'INVALID_INPUT', 'Use the current employee and coordination task revisions.');
  const chief = db.chief(tenantId);
  requireOffice(chief.space_id === spaceId, 'NOT_FOUND', unavailable);

  return db.operation(tenantId, HUMAN, operationKey,
    { kind: 'transfer_executor', employeeId, departmentId, expectedRevision, planTaskId, expectedPlanRevision }, () => {
      const employee = db.employee(tenantId, employeeId);
      const { department_id: sourceId } = employee;
      const installation = db.installation(tenantId, employeeId);
      requireOffice(employee.space_id === spaceId && employee.role === 'executor' && sourceId && sourceId !== departmentId &&
        installation, 'NOT_FOUND', unavailable);
      const source = currentRouter(db, tenantId, spaceId, sourceId);
      currentRouter(db, tenantId, spaceId, departmentId);
      const plan = getTask(db, tenantId, planTaskId);
      requireOffice(employee.revision === expectedRevision && plan.revision === expectedPlanRevision,
        'REVISION_CONFLICT', '员工或协作任务已更新，请重新核对。');
      requireOffice(plan.parent_id === null && plan.internal_only === 1 && plan.status === 'accepted' &&
        plan.reviewer_id === chief.employee_id && plan.assignee_id === source,
      'CONFLICT', '请选择由原部门主管负责、且已由 Chief 验收的内部协作任务。');
      const approved = db.get<{ links: string }>(`SELECT s.links FROM submissions s JOIN task_changes c
        ON c.tenant_id=s.tenant_id AND c.task_id=s.task_id AND c.sub_version=s.sub_version AND c.req_version=s.req_version
        WHERE s.tenant_id=? AND s.task_id=? AND s.submission_id=? AND s.req_version=? AND s.submitter_id=?
        AND c.kind='accept' AND c.revision=? AND c.actor_id=?`,
      tenantId, planTaskId, plan.latest_submission_id, plan.req_version, source, plan.revision, chief.employee_id);
      const links: unknown = approved ? JSON.parse(approved.links) : null;
      requireOffice(Array.isArray(links) && links.some(ref => ref?.entity_type === 'employee' && ref.id === employeeId) &&
        links.some(ref => ref?.entity_type === 'department' && ref.id === departmentId),
      'CONFLICT', '已验收成果需要引用这名员工和目标部门。');
      requireOffice(employee.position_brief == null, 'CONFLICT', '该员工有已批准的岗位说明，不能自动沿用到另一个部门。');
      requireOffice(!hasUnsettledWork(db, tenantId, employeeId, sourceId), 'CONFLICT',
        '该员工仍有未结任务、清理或知识稿，请先按原授权办结或交接。');
      requireOffice(!db.get(`SELECT 1 FROM outbox o JOIN tasks t ON t.tenant_id=o.tenant_id AND t.task_id=o.subject_id
        WHERE o.tenant_id=? AND o.employee_id=? AND o.incarnation_id=? AND o.grant_id=?
        AND o.subject_type='task' AND o.handed_off_at IS NULL AND (t.assignee_id=? OR t.reviewer_id=?) LIMIT 1`,
      tenantId, employeeId, installation.incarnation_id, installation.grant_id, employeeId, employeeId),
      'CONFLICT', '原任务通知尚未完成交接，请先等待或处理原通知。');
      requireOffice(hostQuiescent === true && !db.get(`SELECT 1 FROM worker_launches
        WHERE tenant_id=? AND employee_id=? AND released_at IS NULL LIMIT 1`, tenantId, employeeId),
      'CONFLICT', '该员工仍有本轮工作或未确认释放的 Office 资源。请等待本轮自然结束，无需暂停员工。');

      db.run(`UPDATE employees SET department_id=?, revision=revision+1, my_role_revision=my_role_revision+1
        WHERE tenant_id=? AND employee_id=?`, departmentId, tenantId, employeeId);
      db.run(`UPDATE employees SET home_projection_seq=home_projection_seq+1
        WHERE tenant_id=? AND active=1 AND department_id IN (?,?)`, tenantId, sourceId, departmentId);
      return { employeeId, departmentId, revision: expectedRevision + 1 };
    });
}
