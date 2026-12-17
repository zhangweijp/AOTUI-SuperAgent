import {
  employeePrincipal,
  HUMAN,
  requireOffice,
  STAFFING_PUBLISH_PRINCIPAL,
  type EmployeeRow,
  type OfficeDb,
} from './database.js';
import { ensureDm, writeMessage } from './chat.js';
import { createTask } from './tasks.js';

function published(db: OfficeDb, tenant: string, id?: string) {
  return db.all<{ unitId: string; name: string; head: string; notice: string | null; cobuild: string | null }>(
    `SELECT u.unit_id unitId,
    u.name,u.head_employee_id head,u.notice_message_id notice,u.cobuild_task_id cobuild
    FROM operation_receipts r JOIN org_units u ON u.tenant_id=r.tenant_id AND u.unit_id=json_extract(r.result,'$.unitId')
    WHERE r.tenant_id=? AND r.principal=? AND json_extract(r.result,'$.firstCharter')=1
    AND u.active=1 AND u.parent_id IS NOT NULL AND u.system_role IS NULL
    AND ((? IS NULL AND (u.notice_message_id IS NULL OR u.cobuild_task_id IS NULL)) OR u.unit_id=?)
    ORDER BY r.created_at,u.unit_id`,
    tenant,
    STAFFING_PUBLISH_PRINCIPAL,
    id ?? null,
    id ?? null,
  );
}

export function departmentFollowups(db: OfficeDb, tenant: string) {
  return published(db, tenant).map((row) => ({
    unitId: row.unitId,
    name: row.name,
    missing: [...(!row.notice ? ['notice'] : []), ...(!row.cobuild ? ['cobuild'] : [])],
  }));
}

// Called within the employee operation transaction. These keys outlive the current Chief.
export function followDepartment(db: OfficeDb, actor: EmployeeRow, id: string, step: 'notice' | 'cobuild') {
  const tenant = actor.tenant_id;
  requireOffice(
    db.chief(tenant).employee_id === actor.employee_id && db.installation(tenant, actor.employee_id),
    'FORBIDDEN',
    'Current Chief required.',
  );
  const [unit] = published(db, tenant, id);
  requireOffice(unit && (step === 'notice' || step === 'cobuild'), 'NOT_FOUND', 'No such published department.');
  if (step === 'notice') {
    if (unit.notice) return { messageId: unit.notice };
    const by = employeePrincipal(actor.employee_id);
    const message = writeMessage(
      db,
      ensureDm(db, tenant, by, HUMAN),
      by,
      '部门「' + unit.name + '」已设立。岗位校准进度请查看共建任务。',
      [{ entity_type: 'org_unit', id }],
      [],
    );
    db.run(
      'UPDATE org_units SET notice_message_id=? WHERE tenant_id=? AND unit_id=? AND notice_message_id IS NULL',
      message.message_id,
      tenant,
      id,
    );
    db.bumpHome(tenant, [actor.employee_id]);
    return { messageId: message.message_id };
  }
  if (unit.cobuild) return { taskId: unit.cobuild };
  const task = createTask(db, actor, {
    operationKey: 'cobuild:' + id + ':1',
    title: '共建与校准 · ' + unit.name,
    assignedUnit: { entity_type: 'org_unit', id },
    assignee: { entity_type: 'employee', id: unit.head },
    internalOnly: true,
    brief:
      '由部门负责人主笔岗位说明和部门知识清单。请组织设计负责人核对权责、排除项与升级条件。用 2–3 个获准历史样例试算，含一个退修例。禁止外发、付款和改写旧单。将结果与双方意见交 Chief 验收。',
  });
  db.run(
    'UPDATE org_units SET cobuild_task_id=? WHERE tenant_id=? AND unit_id=? AND cobuild_task_id IS NULL',
    task.taskId,
    tenant,
    id,
  );
  return { taskId: task.taskId };
}
