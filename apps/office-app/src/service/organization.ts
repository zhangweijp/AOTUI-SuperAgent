import type { AddExecutorInput, CreateDepartmentInput, EditCompanyInput, EditOrganizationTextInput, EditPositionBriefInput, RenameOrganizationInput, EntityRef, OfficeEmployee, OfficeOrganization, ProvisionTenantInput } from '../contracts.js';
import { employeePrincipal, HUMAN, iso, type EmployeeRow, type OfficeDb, requireOffice, text } from './database.js';

type Tenant = OfficeOrganization['tenant'];
type Department = OfficeOrganization['departments'][number];

export function employeeView(row: EmployeeRow): OfficeEmployee {
  return {
    employeeId: row.employee_id,
    agentId: row.agent_id,
    name: row.name,
    role: row.role,
    departmentId: row.department_id,
    profile: row.profile,
    active: row.active === 1,
    revision: row.revision,
    createdAt: iso(row.created_at),
  };
}

export function getTenant(db: OfficeDb, tenantId: string): Tenant & { revision: number } {
  const tenant = db.get<Tenant & { revision: number }>(
    'SELECT tenant_id AS tenantId, name, overview, revision FROM tenants WHERE tenant_id = ?', tenantId);
  requireOffice(tenant, 'NOT_FOUND', 'The company is unavailable.');
  return tenant;
}

export function getDepartment(db: OfficeDb, tenantId: string, departmentId: string): Department {
  const department = db.get<Department>(`SELECT department_id AS departmentId, name, overview, revision
    FROM departments WHERE tenant_id = ? AND department_id = ?`, tenantId, departmentId);
  requireOffice(department, 'NOT_FOUND', 'The requested object is unavailable.');
  return department;
}

export function getOrganization(db: OfficeDb, tenantId: string): OfficeOrganization {
  return {
    tenant: getTenant(db, tenantId),
    departments: db.all<Department>(`SELECT department_id AS departmentId, name, overview, revision
      FROM departments WHERE tenant_id = ? ORDER BY name, department_id`, tenantId),
    employees: db.all<EmployeeRow>('SELECT * FROM employees WHERE tenant_id = ? ORDER BY name, employee_id', tenantId).map(employeeView),
    asOf: iso(db.now()),
  };
}

export function provisionTenant(db: OfficeDb, spaceId: string, input: ProvisionTenantInput): OfficeOrganization {
  const { tenant, department } = input;
  text(tenant.tenantId, 'company ID');
  text(tenant.name, 'company name', 240);
  text(tenant.overview, 'company overview', 8192, true);
  text(department.departmentId, 'department ID');
  text(department.name, 'department name', 240);
  text(department.overview, 'department overview', 8192, true);
  requireOffice(Array.isArray(input.employees) && input.employees.length === 3, 'INVALID_ORGANIZATION',
    'Provision one Chief, one department supervisor, and one executor.');
  const employees = [...input.employees].sort((left, right) => left.role.localeCompare(right.role));
  requireOffice(employees[0]?.role === 'chief' && employees[1]?.role === 'department_router' && employees[2]?.role === 'executor',
    'INVALID_ORGANIZATION', 'Provision one Chief, one department supervisor, and one executor.');
  for (const employee of employees) {
    text(employee.employeeId, 'employee ID');
    text(employee.agentId, 'Agent ID');
    text(employee.name, 'employee name', 240);
    text(employee.profile, 'employee profile', 8192, true);
    requireOffice(employee.departmentId === (employee.role === 'chief' ? null : department.departmentId),
      'INVALID_ORGANIZATION', 'The employee department does not match the provisioned company.');
  }
  requireOffice(new Set(employees.map(employee => employee.employeeId)).size === 3 &&
    new Set(employees.map(employee => employee.agentId)).size === 3, 'INVALID_ORGANIZATION', 'The employee and Agent IDs must be unique.');
  return db.operation(tenant.tenantId, HUMAN, input.operationKey, { kind: 'provision_tenant', tenant, department, employees }, () => {
    requireOffice(!db.get('SELECT 1 FROM tenants WHERE tenant_id = ?', tenant.tenantId),
      'TENANT_ALREADY_EXISTS', 'That company ID was already provisioned with a different operation key.');
    for (const employee of employees) {
      requireOffice(!db.get('SELECT 1 FROM employees WHERE space_id = ? AND agent_id = ?', spaceId, employee.agentId),
        'AGENT_ALREADY_BOUND', 'One of the Agents is already bound to a company in this Host space.');
    }
    db.run('INSERT INTO tenants (tenant_id, name, overview) VALUES (?, ?, ?)', tenant.tenantId, tenant.name, tenant.overview);
    db.run('INSERT INTO departments (tenant_id, department_id, name, overview) VALUES (?, ?, ?, ?)',
      tenant.tenantId, department.departmentId, department.name, department.overview);
    for (const employee of employees) {
      db.run(`INSERT INTO employees
        (tenant_id, employee_id, space_id, agent_id, name, role, department_id, profile, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, tenant.tenantId, employee.employeeId, spaceId, employee.agentId,
      employee.name, employee.role, employee.departmentId, employee.profile, db.now());
    }
    return { ...getOrganization(db, tenant.tenantId),
      tenant: { tenantId: tenant.tenantId, name: tenant.name, overview: tenant.overview } };
  });
}

export function editCompany(db: OfficeDb, tenantId: string, spaceId: string, input: EditCompanyInput) {
  const { operationKey, expectedRevision, name, overview } = input;
  text(name, 'company name', 240);
  text(overview, 'company overview', 8192, true);
  requireOffice(Number.isSafeInteger(expectedRevision) && expectedRevision > 0, 'INVALID_INPUT', 'A current company revision is required.');
  requireOffice(db.chief(tenantId).space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');
  return db.operation(tenantId, HUMAN, operationKey, { kind: 'edit_company', expectedRevision, name: name.trim(), overview }, () => {
    const current = getTenant(db, tenantId);
    requireOffice(current.revision === expectedRevision, 'REVISION_CONFLICT', '请重新打开公司资料，核对当前版本后再编辑。');
    if (current.name === name.trim() && current.overview === overview) return current;
    db.run('UPDATE tenants SET name = ?, overview = ?, revision = revision + 1 WHERE tenant_id = ?',
      name.trim(), overview, tenantId);
    db.run(`UPDATE employees SET my_role_revision = my_role_revision + 1, home_projection_seq = home_projection_seq + 1
      WHERE tenant_id = ? AND active = 1`, tenantId);
    return getTenant(db, tenantId);
  });
}

export function getPositionBrief(db: OfficeDb, tenantId: string, spaceId: string, agentId: string): string | null {
  const member = db.get<Pick<EmployeeRow, 'position_brief'>>(
    'SELECT * FROM employees WHERE tenant_id=? AND space_id=? AND agent_id=? AND active=1', tenantId, spaceId, agentId);
  requireOffice(member, 'NOT_FOUND', 'The employee binding is unavailable.');
  const brief = member.position_brief;
  if (brief == null) return null;
  requireOffice(typeof brief === 'string' && brief.trim().length > 0 && Buffer.byteLength(brief) <= 2048 && !brief.includes('\0'),
    'OFFICE_STORAGE_ERROR', 'The trusted staffing brief is invalid.');
  return brief;
}

export function editPositionBrief(db: OfficeDb, tenantId: string, spaceId: string, employeeId: string, input: EditPositionBriefInput,
  hostQuiescent: boolean) {
  const { operationKey, expectedRevision } = input;
  text(input.positionBrief, 'approved position brief', 2048, true);
  requireOffice(Number.isSafeInteger(expectedRevision) && expectedRevision > 0,
    'INVALID_INPUT', 'A current employee revision is required.');
  requireOffice(db.chief(tenantId).space_id === spaceId, 'NOT_FOUND', 'The employee binding is unavailable.');
  const positionBrief = input.positionBrief.trim() || null;
  return db.operation(tenantId,HUMAN,operationKey,{kind:'edit_approved_position',employeeId,expectedRevision,positionBrief},()=>{
    const employee=db.employee(tenantId,employeeId);
    requireOffice(employee.space_id===spaceId && db.installation(tenantId,employeeId), 'NOT_FOUND', 'The employee binding is unavailable.');
    requireOffice(employee.revision===expectedRevision,'REVISION_CONFLICT','岗位或普通资料已更新，请重新核对。');
    requireOffice(hostQuiescent===true && !db.get('SELECT 1 FROM worker_launches WHERE tenant_id=? AND employee_id=? AND released_at IS NULL LIMIT 1',
      tenantId,employeeId),'CONFLICT','请待该员工当轮和 Office 资源自然释放，无需暂停员工。');
    if ((employee.position_brief??null)===positionBrief) return {employeeId,revision:expectedRevision};
    db.setPositionBrief(tenantId,employeeId,positionBrief);
    db.run('UPDATE employees SET revision=revision+1 WHERE tenant_id=? AND employee_id=?',tenantId,employeeId);
    return {employeeId,revision:expectedRevision+1};
  });
}

const addExecutorIntent = ({ employee, binding, positionBrief }: AddExecutorInput) =>
  ({ kind: 'add_executor', employee, ...(binding && { binding }), ...(positionBrief !== undefined && { positionBrief }) });

export function readAddedExecutor(db: OfficeDb, tenantId: string, spaceId: string, input: AddExecutorInput): OfficeEmployee | null {
  requireOffice(db.chief(tenantId).space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');
  return db.verifiedReceipt<OfficeEmployee>(tenantId, HUMAN, input.operationKey, addExecutorIntent(input)) ?? null;
}

type NewStaff = CreateDepartmentInput['employee'] | AddExecutorInput['employee'];

function staffFields(employee: NewStaff) {
  text(employee.employeeId, 'employee ID');
  text(employee.agentId, 'Agent ID');
  text(employee.name, 'employee name', 240);
  text(employee.profile, 'employee profile', 8192, true);
  text(employee.departmentId, 'department ID');
}

function insertStaff(db: OfficeDb, tenantId: string, spaceId: string, employee: NewStaff, binding: AddExecutorInput['binding'],
  positionBrief: string | undefined) {
  if (binding) requireOffice(binding.tenantId === tenantId && binding.agentId === employee.agentId && binding.employeeId === employee.employeeId &&
    binding.installationId === 'office', 'INVALID_ORGANIZATION', 'The Office binding does not match this new employee.');
  requireOffice(!db.get('SELECT 1 FROM employees WHERE (tenant_id = ? AND employee_id = ?) OR (space_id = ? AND agent_id = ?)',
    tenantId, employee.employeeId, spaceId, employee.agentId), 'AGENT_ALREADY_BOUND', 'The employee or Agent identity is already bound.');
  db.run(`INSERT INTO employees (tenant_id, employee_id, space_id, agent_id, name, role, department_id, profile, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, tenantId, employee.employeeId, spaceId, employee.agentId, employee.name, employee.role,
    employee.departmentId, employee.profile, db.now());
  if (binding) db.configureInstallation(binding);
  if (positionBrief !== undefined) db.setPositionBrief(tenantId, employee.employeeId, positionBrief);
}

export function addExecutor(db: OfficeDb, tenantId: string, spaceId: string, input: AddExecutorInput): OfficeEmployee {
  const { employee, binding, positionBrief } = input;
  if (positionBrief !== undefined) {
    text(positionBrief, 'position brief', 2048);
    requireOffice(binding, 'INVALID_ORGANIZATION', 'A trusted position brief requires the new employee binding.');
  }
  requireOffice(employee.role === 'executor' && db.chief(tenantId).space_id === spaceId,
    'INVALID_ORGANIZATION', 'Add an executor in a company owned by this Host space.');
  staffFields(employee);
  getDepartment(db, tenantId, employee.departmentId);
  return db.operation(tenantId, HUMAN, input.operationKey, addExecutorIntent(input), () => {
    if (binding) {
      const supervisor = db.get<{employee_id:string}>(`SELECT employee_id FROM employees
        WHERE tenant_id = ? AND department_id = ? AND role = 'department_router' AND active = 1`, tenantId, employee.departmentId);
      requireOffice(supervisor && db.installation(tenantId, supervisor.employee_id), 'NOT_FOUND', 'The department is unavailable.');
    }
    insertStaff(db, tenantId, spaceId, employee, binding, positionBrief);
    db.bumpHome(tenantId, db.all<{ employee_id: string }>(`SELECT employee_id FROM employees WHERE tenant_id = ?
      AND role = 'department_router' AND department_id = ? AND active = 1`, tenantId, employee.departmentId).map(row => row.employee_id));
    return employeeView(db.employee(tenantId, employee.employeeId));
  });
}

const addDepartmentIntent = ({ department, employee, binding, positionBrief }: CreateDepartmentInput) =>
  ({ kind: 'add_department', department, employee, binding, ...(positionBrief !== undefined && { positionBrief }) });

export function readAddedDepartment(db: OfficeDb, tenantId: string, spaceId: string, input: CreateDepartmentInput) {
  requireOffice(db.chief(tenantId).space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');
  return db.verifiedReceipt<{departmentId:string;employeeId:string;agentId:string}>(tenantId, HUMAN, input.operationKey, addDepartmentIntent(input)) ?? null;
}

export function addDepartment(db: OfficeDb, tenantId: string, spaceId: string, input: CreateDepartmentInput) {
  const { department, employee, binding, positionBrief } = input;
  if (positionBrief !== undefined) text(positionBrief, 'position brief', 2048);
  const chief = db.chief(tenantId);
  requireOffice(chief.space_id === spaceId && employee.role === 'department_router' &&
    employee.departmentId === department.departmentId && binding,
  'INVALID_ORGANIZATION', 'Create a department with its supervisor and Office binding.');
  staffFields(employee);
  text(department.name, 'department name', 240);
  text(department.overview, 'department overview', 8192, true);
  return db.operation(tenantId, HUMAN, input.operationKey, addDepartmentIntent(input), () => {
    requireOffice(!db.get('SELECT 1 FROM departments WHERE tenant_id=? AND department_id=?', tenantId, department.departmentId),
      'INVALID_ORGANIZATION', 'This department identity is already in use.');
    db.run('INSERT INTO departments(tenant_id,department_id,name,overview) VALUES(?,?,?,?)',
      tenantId, department.departmentId, department.name, department.overview);
    insertStaff(db, tenantId, spaceId, employee, binding, positionBrief);
    db.bumpHome(tenantId, [chief.employee_id]);
    return { departmentId: department.departmentId, employeeId: employee.employeeId, agentId: employee.agentId };
  });
}

export interface OrganizationDetail {
  target: EntityRef;
  name: string;
  body: string;
  revision: number;
  canEdit: boolean;
  canOpenDm: boolean;
  role?: OfficeEmployee['role'];
  departmentId?: string | null;
}

export function organizationDetail(db: OfficeDb, actor: EmployeeRow, target: EntityRef): OrganizationDetail {
  const tenantId = actor.tenant_id;
  if (target.entity_type === 'department') {
    const department = getDepartment(db, tenantId, target.id);
    return { target, name: department.name, body: department.overview, revision: department.revision,
      canEdit: actor.role === 'chief', canOpenDm: false };
  }
  requireOffice(target.entity_type === 'employee', 'NOT_FOUND', 'The requested object is unavailable.');
  const employee = db.employee(tenantId, target.id);
  const canEdit = actor.role === 'chief' || actor.role === 'department_router' && employee.role === 'executor' &&
    actor.department_id === employee.department_id;
  return { target, name: employee.name, body: employee.profile, revision: employee.revision, canEdit,
    canOpenDm: employee.employee_id !== actor.employee_id, role: employee.role, departmentId: employee.department_id };
}

export function editOrganization(db: OfficeDb, actor: EmployeeRow, target: EntityRef, revision: number,
  input: { oldText: string; newText: string; operationKey: string }): { revision: number } {
  text(input.oldText, 'old text', 8192, true);
  text(input.newText, 'new text', 8192, true);
  const current = organizationDetail(db, actor, target);
  requireOffice(current.canEdit, 'FORBIDDEN', 'The profile or overview is not writable by this employee.');
  return db.operation(actor.tenant_id, employeePrincipal(actor.employee_id), input.operationKey,
    { kind: 'edit_organization', target, revision, oldText: input.oldText, newText: input.newText }, () => {
      requireOffice(current.revision === revision, 'REVISION_CONFLICT', 'Inspect the latest profile or overview and try again.');
      const first = current.body.indexOf(input.oldText);
      const unique = input.oldText === '' ? current.body === '' : first >= 0 && current.body.indexOf(input.oldText, first + 1) === -1;
      requireOffice(unique, 'EDIT_MATCH_NOT_UNIQUE', 'Select one exact occurrence in the current text.');
      const body = current.body.slice(0, first) + input.newText + current.body.slice(first + input.oldText.length);
      text(body, 'edited text', 8192, true);
      return writeOrganizationText(db, actor.tenant_id, target, revision, current.body, body);
    });
}

export function editOwnerOrganizationText(db: OfficeDb, tenantId: string, spaceId: string, input: EditOrganizationTextInput) {
  const { operationKey, expectedRevision, target, text: body } = input;
  requireOffice(target && (target.entity_type === 'department' || target.entity_type === 'employee'), 'INVALID_INPUT', 'Choose a department or employee.');
  text(target.id, 'organization resource ID');
  text(body, 'edited text', 8192, true);
  requireOffice(Number.isSafeInteger(expectedRevision) && expectedRevision > 0, 'INVALID_INPUT', 'A current organization revision is required.');
  requireOffice(db.chief(tenantId).space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');
  const { entity_type, id } = target;
  return db.operation(tenantId, HUMAN, operationKey,
    { kind: 'edit_owner_organization_text', target: { entity_type, id }, expectedRevision, body }, () => {
      const current = entity_type === 'department' ? getDepartment(db, tenantId, id) : db.employee(tenantId, id);
      requireOffice(current.revision === expectedRevision, 'REVISION_CONFLICT', '资料已更新，请重新读取再编辑。');
      return writeOrganizationText(db, tenantId, target, expectedRevision, 'overview' in current ? current.overview : current.profile, body);
    });
}

function writeOrganizationText(db: OfficeDb, tenantId: string, target: EntityRef, revision: number, old: string, body: string) {
  if (body === old) return { revision };
  if (target.entity_type === 'department') {
    db.run('UPDATE departments SET overview = ?, revision = revision + 1 WHERE tenant_id = ? AND department_id = ?',
      body, tenantId, target.id);
    db.run(`UPDATE employees SET my_role_revision = my_role_revision + 1
      WHERE tenant_id = ? AND department_id = ? AND active = 1`, tenantId, target.id);
  } else {
    db.run(`UPDATE employees SET profile = ?, revision = revision + 1, my_role_revision = my_role_revision + 1
      WHERE tenant_id = ? AND employee_id = ?`, body, tenantId, target.id);
  }
  db.run('UPDATE employees SET home_projection_seq = home_projection_seq + 1 WHERE tenant_id = ? AND active = 1', tenantId);
  return { revision: revision + 1 };
}

export function renameOrganization(db: OfficeDb, tenantId: string, spaceId: string, input: RenameOrganizationInput) {
  const { operationKey, expectedRevision, target, name } = input;
  requireOffice(target && (target.entity_type === 'department' || target.entity_type === 'employee'), 'INVALID_INPUT', 'Choose a department or employee.');
  text(target.id, 'organization resource ID');
  requireOffice(typeof name === 'string' && !/[\u0000-\u001f\u007f]/.test(name) && Buffer.from(name).toString('utf8') === name,
    'INVALID_INPUT', 'Choose a valid display name.');
  const next = name.trim();
  text(next, 'display name', 200);
  requireOffice(Number.isSafeInteger(expectedRevision) && expectedRevision > 0, 'INVALID_INPUT', 'A current organization revision is required.');
  requireOffice(db.chief(tenantId).space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');
  const { entity_type, id } = target;
  return db.operation(tenantId, HUMAN, operationKey,
    { kind: 'rename_organization', target: { entity_type, id }, expectedRevision, name: next }, () => {
      const current = entity_type === 'department' ? getDepartment(db, tenantId, id) : db.employee(tenantId, id);
      requireOffice(current.revision === expectedRevision, 'REVISION_CONFLICT', '资料已更新，请重新读取再编辑。');
      if (current.name === next) return { revision: expectedRevision };
      if ('overview' in current) {
        db.run('UPDATE departments SET name = ?, revision = revision + 1 WHERE tenant_id = ? AND department_id = ?', next, tenantId, id);
        db.run('UPDATE employees SET my_role_revision = my_role_revision + 1 WHERE tenant_id = ? AND department_id = ? AND active = 1',
          tenantId, id);
      } else {
        db.run('UPDATE employees SET name = ?, revision = revision + 1 WHERE tenant_id = ? AND employee_id = ?', next, tenantId, id);
        db.run(`UPDATE employees SET my_role_revision = my_role_revision + 1 WHERE tenant_id = ? AND active = 1 AND
          (employee_id = ? OR ? = 'chief' AND role = 'department_router' OR
            ? = 'department_router' AND role = 'executor' AND department_id = ?)`,
        tenantId, id, current.role, current.role, current.department_id);
      }
      db.run('UPDATE employees SET home_projection_seq = home_projection_seq + 1 WHERE tenant_id = ? AND active = 1', tenantId);
      return { revision: expectedRevision + 1 };
    });
}

export function myRole(db: OfficeDb, actor: EmployeeRow): { snapshotRevision: number; entries: [{ key: 'my_role'; version: number; content: string }] } {
  const tenant = getTenant(db, actor.tenant_id);
  const sections = ['# My role', actor.name + ' · ' + actor.role.replaceAll('_', ' '), actor.profile,
    '## Company · ' + tenant.name, tenant.overview];
  if (actor.department_id !== null) {
    const department = getDepartment(db, actor.tenant_id, actor.department_id);
    const supervisor = actor.role === 'department_router' ? db.chief(actor.tenant_id) : db.get<EmployeeRow>(
      "SELECT * FROM employees WHERE tenant_id = ? AND department_id = ? AND role = 'department_router' AND active = 1",
      actor.tenant_id, actor.department_id);
    requireOffice(supervisor, 'ORGANIZATION_UNAVAILABLE', 'The employee has no active supervisor.');
    sections.push('## Department · ' + department.name, department.overview, 'Supervisor: ' + supervisor.name);
  }
  const version = actor.my_role_revision;
  return { snapshotRevision: version, entries: [{ key: 'my_role', version, content: sections.join('\n\n') }] };
}
