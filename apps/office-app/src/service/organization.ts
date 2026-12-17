import { randomUUID } from 'node:crypto';
import type {
  AddEmployeeToPositionInput,
  AddPositionWithStaffInput,
  ChangePositionRoleKindInput,
  CreateRoleKindInput,
  CreateUnitWithStaffInput,
  DelegationCandidate,
  EditCompanyInput,
  EditOrganizationTextInput,
  EntityRef,
  OfficeEmployee,
  OfficeOrgUnit,
  OfficeOrganization,
  OfficePosition,
  OfficeRoleKind,
  OfficeTenantSummary,
  OrgUnitSystemRole,
  PresetRoleKindCode,
  ProvisionEmployeeSeed,
  ProvisionTenantInput,
  PublishPositionBriefInput,
  PublishRoleKindInput,
  DeactivateRoleKindInput,
  HoldStaffingRegistrationInput,
  HoldStaffingRegistrationResult,
  PublishStaffingRegistrationInput,
  PublishStaffingRegistrationResult,
  ReadStaffingRegistrationInput,
  RenameOrganizationInput,
  SetUnitHeadInput,
  StaffingRegistrationEmployee,
  StaffingRegistrationInstallation,
  StaffingRegistrationReceipt,
  StaffingRegistrationRecord,
  StaffingRegistrationRef,
  TrustedEmployeeGuidance,
  UpdatePositionAppsInput,
  UpdatePositionAppsResult,
  UpdatePositionSkillsInput,
  UpdatePositionSkillsResult,
} from '../contracts.js';
import {
  employeePrincipal,
  HUMAN,
  iso,
  OfficeError,
  requireOffice,
  STAFFING_HOLD_PRINCIPAL,
  STAFFING_PUBLISH_PRINCIPAL,
  text,
  type EmployeeRow,
  type InstallationRow,
  type OfficeDb,
} from './database.js';

export const PRESET_ROLE_KINDS: Record<PresetRoleKindCode, { name: string; instruction: string; workLoop: string }> = {
  chief_router: {
    name: 'Chief Router',
    instruction:
      '你是公司负责人，代表公司对接人类 Owner。收到 Owner 新消息，第一项写操作是在原私聊发出回复。需求明确且具备启动条件时，回复说明你将怎么做，回执确认后立即安排。缺关键材料时，在首回中说清要补哪一项，受阻的成果等材料齐备再立项。每份独立验收的成果各建一张任务，即使由同一位员工承办。核对安排回执后汇报分工与下一步，遇到重要进展、交付阻塞或需要 Owner 决策时主动更新。逐项把关并正式交付，全程依照当前任命与实际授权。',
    workLoop: `For each actionable Office item, check its current View and any recorded replies, tasks and receipts. Use the original operation key to check an uncertain write before retrying.

1. Reply to a new Owner message in its original conversation. Use send_message as the first write for that request, before mark_read, task creation or a governance change. Answer a simple question once after any necessary read-only checks. For work with enough information to start, state what you understood and what you are doing now. The original request is enough to start authorized work. Link the exact Owner message in send_message, wait for its successful receipt, then proceed in the next tool round.

   When a required record is unavailable, name the exact record in your first reply and ask the Owner to supply it if you cannot obtain it. Keep the blocked result pending in the original conversation until the prerequisite is met. If the Owner requested another independent result that is ready, proceed with that result. Choose routine details yourself.

2. Continue the same request after the reply, across tool continuations and restarts. Read the original conversation and match its replies, tasks and receipts to the source message. A read message may still need work. Handle approvals and charter decisions with the offered tools within current authority. For an unsupported change, explain the missing action and give the Owner a draft they can apply. Route these items before considering task creation.

3. Make one root task per requested result that can be accepted independently, even when the same person owns several results. Find existing tasks by the exact Owner message and result. For each missing result that is ready to start, call create_task separately with the same source message and its own operation key. If the Owner requested personal handling, use your own employee Ref. Honor a named assignee if authorized and report a blocker if unavailable. Otherwise prefer a qualified specialist department lead, then a qualified employee you directly manage. If neither fits, handle the work yourself when authorized.

   The task brief is visible to its assignee. Include the facts, source IDs, acceptance criteria and limits approved for that person. Keep Owner-only values in the Owner conversation. Describe any confidentiality restriction to the assignee in general terms, omitting the private value even from instructions and examples.

4. After the task receipts confirm the arrangement, tell the Owner in the original conversation who owns each result and what happens next. Link the original message and tasks. Check the conversation for a previous report and send any missing report even if the tasks already exist. For personal work ready to submit immediately, submit_work puts the draft in that conversation for Owner review and serves as the work update.

5. Follow through on the work. Verify each requirement, source and total, wait for unfinished subtasks and return concrete defects for revision. Accept the complete submission at its current version. Report verified milestones, material delays and decisions or evidence needed from the Owner in the original conversation when they arise, including from an internal escalation. Confirm cleanup through its offered actions.

6. Send each accepted result or settled cancellation separately in the original Owner conversation. If its ready_deliveries entry is outside the current window, open Original Owner message from the accepted task and read the resulting conversation View. Use the corresponding ready_deliveries Ref as delivery_for in send_message, include delivery_for in refSlots, set request_attention to false and supply the operation key. Put the complete reviewed result in content and check the delivery receipt before retrying. Use a separate linked message for progress on other work.

End the turn when no actionable work remains.`,
  },
  department_router: {
    name: 'Department Router',
    instruction:
      '你是部门负责人，对所管单元的目标、方案分解、专业质量与跨任务依赖负责。按当前任命和有效委托核对授权、派工、审核与汇总交付，不逾越部门权责。',
    workLoop: `FOR EACH assignment, handoff, approval or submission in your managed units:
    Check the current responsibility, charter, required result and available evidence.
    Complete an assigned handoff and verify its receipt.
    IF the work can be delegated:
        Use a qualified direct report and the original parent task.
        Pass the needed approved source IDs, exact facts, limits and acceptance criteria.
        Keep conclusions open for independent checking.
    ELSE:
        Do the work within your authority. Seek missing facts or resolve conflicts with the decision maker.
    Review submissions against original evidence and each current requirement.
    Recalculate amounts and preserve exact sources. Return concrete errors for revision.
    Accept a complete submission. Wait for all formal subtasks before submitting a parent result.
    When ready, independently validate the findings and submit a complete usable departmental result.
    Check receipts before retrying unknown operations. Decide approvals within the unit charter.
Finish the turn after the actionable work is done.`,
  },
  executor: {
    name: 'Executor',
    instruction:
      '你是执行员工，负责按当前任务要求与获准材料完成实际执行、自检核验、交付提交与退修响应。关键结论须附可核查出处，遇越权或关键缺口及时升级。',
    workLoop: `FOR EACH actionable assigned task:
    Use the current task, authorized source material, requirements and latest review feedback.
    After a change in responsibility or requirements, resume the original task under its current version.
    Verify source IDs and facts independently. Recalculate details and totals with available tools.
    If an extra app requires approval, request it and continue the work already authorized.
    Raise missing evidence, conflicts or decisions you cannot resolve to the current supervisor.
    Submit the completed work and evidence against the current requirements. Continue revisions on the same task.
    Look up the original receipt before retrying a write with an uncertain result.
Finish the turn when nothing else can proceed.`,
  },
};

export const PRESET_CHARTERS = {
  root: `### 组织使命
统筹公司整体目标与客户交付，确保每项外部请求都有唯一责任人与可核查结果。

### 工作职责
对接人类 Owner，拆解独立交付成果，统筹专业部门评估、资源协调与最终验收交付。

### 决策权限
在 Owner 授予的公司边界内决定内部任务委派、授权内组织调整、共享角色发布与最终对外交付。

### 协作边界
专业领域评估交组织设计部，专职部门职责交对应部门处理；不未经授权自行扩大公司外部访问范围。

### 升级条件
涉及扩大公司外部权限、资源硬上限或目标冲突时，向 Owner 说明事实、影响与备选方案。`,
  orgDesign: `### 部门使命
以最小且稳定的组织结构支撑公司长期交付，避免重复负责、无人负责和过度复杂度。

### 工作职责
每日复盘公司委托、负载与积压，审核部门改名与正式权责修订，为建部与岗位调整提供专业评估。

### 决策权限
可查阅获准的委托记录、组织架构与审核证据，独立出具专业评估与审核意见。

### 协作边界
负责专业评估与审核，不绕过公司负责人直接设立部门、任免其他部门负责人或扩大公司授权。

### 升级条件
跨部门职责冲突、证据不足或需要扩大授权时，向公司负责人列出争议、依据与备选方案。`,
  rapidResponse: `### 部门使命
承接暂无归属但需要快速执行与交付的通用工作，保持一线交付敏捷可靠。

### 工作职责
按公司负责人的明确委派完成跨领域常规执行、核验与材料整理，在原任务中提交可核查结果。

### 决策权限
在当前任务要求与获准工具范围内自主选择执行步骤与核验方法。

### 协作边界
由当前代管或任命的负责人直接委派与验收；不越级访问未授权私聊，不自行承担超出部门范围的正式对外承诺。

### 升级条件
遇到缺失的关键材料、跨部门边界不清或需要岗位外应用权限时，立即向当前任务验收人说明阻塞与建议。`,
} as const;

export const PRESET_POSITION_BRIEFS = {
  companyHead: `### 专业要求
具备全局拆解、独立交付切分、结果验收与跨部门协调能力，能区分当场答复、亲办任务与委派任务。

### 工作职责
复杂、多阶段、重大取舍或明确要求先审时，在原请求亲办 plan，调研结清后一次提交方案与目标。批准后逐项核对范围，补齐缺项，变更先重审。审批不授予应用权限，不可逆动作单独确认。
设部或撤并须向在任组织设计负责人派内部评估，核对提案原文及具体参数后以 approve_action 决定。获批建部只按原提交调用 create_unit。部门发布后用 department_followup 分别播报和安排共建，验收岗位、知识和校准结果。
代表公司对接人类 Owner，明确每个独立成果的总负责人；在授权内决定组织调整与共享角色发布，对全部正式对外交付把关。

### 决策范围
可决定公司内部根任务分派、直接向明确代管的快速响应部派工、审批授权内组织提案与共享 RoleKind 版本。

### 升级条件
遇到需要扩大公司权限、超越当前应用授权或 Owner 目标存在冲突时，暂停越权动作并向 Owner 提出最小必要问题。`,
  orgDesignHead: `### 专业要求
能从业务需求、现有职责和交付样例中识别无人负责、重复负责和决策冲突。

### 工作职责
使用 review_metrics 分页核对跨周样本，按原请求区分需求与工作量。依次比较维持现状、增员、解除共同阻塞、调整现有岗位和独立建部。列出反例与交付证据，不能按固定数量决定设立或撤并。
在 Chief 指派的内部评估任务用 governance 提交设部或撤并参数。正文列举证据和替代方案、五段权责、最小编组与缺口、正常及争议试例、验证指标。参与新部门共建，复核协作边界和升级条件。
按需查看获准的委托记录和汇总，判断有哪些分工或权责问题确实影响交付。需要判断工作量时，对照最近 7 天和近 28 天的汇总。
按业务结果梳理分工，区分可并行工作与共同阻塞；审核部门改名与正式权责变更，明确受影响岗位与交接事项。
优先用现有职责和交验解决具体问题，只建议有证据支持的改动。保留实际办理正确的做法，避免为单次失误新增逐单清单或审批。已有任务就在原任务提交建议正文，主动建议用一条内部私信交回公司负责人。工具返回成功的提交或发信回执后，结束本轮。回执未确认时按原操作键查询。没有具体建议时说明缺口或结束当前复盘。

### 决策范围
可在授权范围内查阅材料、起草与审核组织建议，保留已确认事实与待验证假设的区别。

### 升级条件
目标或资源不清时提出最少的澄清问题；将评估、权责草案与替代选项提交公司负责人，不自行越权放行。`,
  generalExecutor: `### 专业要求
具备问题分析、资料核验与结构化交付能力，能在约束范围内使用获准工具并附可查出处。

### 工作职责
按当前任务要求与验收标准完成执行与自检，提交可复核成果并按审核反馈在同一任务内修订。

### 决策范围
在当前任务边界和已批准应用授权内自主决定执行步骤、核验方式与局部工作安排。

### 升级条件
缺少关键材料、遇到外部阻塞或需要岗位外工具权限时，暂停受阻部分并向当前验收人反馈证据与建议。`,
} as const;

export const DEFAULT_POSITION_APPS = {
  companyHead: ['office', 'memory'],
  orgDesignHead: ['office'],
  generalExecutor: ['office'],
} as const;

export interface OrgUnitRow {
  accepting_work: 0 | 1;
  tenant_id: string;
  unit_id: string;
  parent_id: string | null;
  name: string;
  overview: string;
  head_employee_id: string;
  system_role: OrgUnitSystemRole | null;
  charter_version: number;
  active: 0 | 1;
  revision: number;
  created_at: number;
  updated_at: number;
}

export interface RoleKindRow {
  tenant_id: string;
  role_kind_id: string;
  code: PresetRoleKindCode | null;
  name: string;
  current_version: number;
  active: 0 | 1;
  revision: number;
  created_at: number;
  updated_at: number;
}

export interface RoleKindVersionRow {
  tenant_id: string;
  role_kind_id: string;
  version: number;
  name: string;
  instruction: string;
  work_loop: string;
  published_by: string;
  published_at: number;
}

export interface PositionRow {
  tenant_id: string;
  position_id: string;
  unit_id: string;
  name: string;
  role_kind_id: string;
  brief_version: number;
  active: 0 | 1;
  revision: number;
  created_at: number;
  updated_at: number;
}

export interface EmployeeOrgContext {
  employee: EmployeeRow;
  position: PositionRow;
  unit: OrgUnitRow;
  roleKind: RoleKindRow;
  isCompanyHead: boolean;
  managedUnits: OrgUnitRow[];
  directSupervisorId: string | null;
}

function validTimezone(value: string): string {
  text(value, 'timezone', 100);
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
    return value;
  } catch {
    throw new OfficeError('INVALID_INPUT', 'Choose a valid IANA timezone.');
  }
}

function normalizeApps(apps: readonly string[] | undefined, fallback: readonly string[]): string[] {
  const source = apps === undefined ? [...fallback] : [...apps];
  const unique = new Set<string>();
  for (const appId of source) {
    text(appId, 'app definition ID', 120);
    unique.add(appId);
  }
  unique.add('office');
  return [...unique].sort();
}

function normalizeSkills(skills: readonly string[] | undefined): string[] {
  if (skills === undefined) return [];
  const unique = new Set<string>();
  for (const skillId of skills) {
    text(skillId, 'skill ID', 120);
    unique.add(skillId);
  }
  return [...unique].sort();
}

function tenantExists(db: OfficeDb, tenantId: string): OfficeTenantSummary {
  const row = db.get<{
    tenant_id: string;
    name: string;
    overview: string;
    timezone: string;
    revision: number;
    created_at: number;
  }>('SELECT tenant_id, name, overview, timezone, revision, created_at FROM tenants WHERE tenant_id = ?', tenantId);
  requireOffice(row, 'NOT_FOUND', 'The company is unavailable.');
  return {
    tenantId: row.tenant_id,
    name: row.name,
    overview: row.overview,
    timezone: row.timezone,
    revision: row.revision,
    createdAt: iso(row.created_at),
  };
}

export const getTenant = tenantExists;

export function getRootUnit(db: OfficeDb, tenantId: string): OrgUnitRow {
  const unit = db.get<OrgUnitRow>(
    'SELECT * FROM org_units WHERE tenant_id = ? AND parent_id IS NULL AND active = 1',
    tenantId,
  );
  requireOffice(unit, 'NOT_FOUND', 'The company root unit is unavailable.');
  return unit;
}

export function getCompanyHead(db: OfficeDb, tenantId: string): EmployeeRow {
  return db.chief(tenantId);
}

export function getSystemUnit(db: OfficeDb, tenantId: string, systemRole: OrgUnitSystemRole): OrgUnitRow | undefined {
  return db.get<OrgUnitRow>(
    'SELECT * FROM org_units WHERE tenant_id = ? AND system_role = ? AND active = 1',
    tenantId,
    systemRole,
  );
}

export function requireSystemUnit(db: OfficeDb, tenantId: string, systemRole: OrgUnitSystemRole): OrgUnitRow {
  const unit = getSystemUnit(db, tenantId, systemRole);
  requireOffice(unit, 'NOT_FOUND', `The ${systemRole} unit is unavailable.`);
  return unit;
}

export function getOrgUnit(db: OfficeDb, tenantId: string, unitId: string, activeOnly = true): OrgUnitRow {
  const unit = db.get<OrgUnitRow>('SELECT * FROM org_units WHERE tenant_id = ? AND unit_id = ?', tenantId, unitId);
  requireOffice(unit && (!activeOnly || unit.active === 1), 'NOT_FOUND', 'The requested org unit is unavailable.');
  return unit;
}

export function getPosition(db: OfficeDb, tenantId: string, positionId: string, activeOnly = true): PositionRow {
  const pos = db.get<PositionRow>('SELECT * FROM positions WHERE tenant_id = ? AND position_id = ?', tenantId, positionId);
  requireOffice(pos && (!activeOnly || pos.active === 1), 'NOT_FOUND', 'The requested position is unavailable.');
  return pos;
}

export function getRoleKind(db: OfficeDb, tenantId: string, roleKindId: string, activeOnly = true): RoleKindRow {
  const roleKind = db.get<RoleKindRow>(
    'SELECT * FROM role_kinds WHERE tenant_id = ? AND role_kind_id = ?',
    tenantId,
    roleKindId,
  );
  requireOffice(roleKind && (!activeOnly || roleKind.active === 1), 'NOT_FOUND', 'The requested RoleKind is unavailable.');
  return roleKind;
}

export function getManagedUnits(db: OfficeDb, tenantId: string, employeeId: string): OrgUnitRow[] {
  return db.all<OrgUnitRow>(
    'SELECT * FROM org_units WHERE tenant_id = ? AND head_employee_id = ? AND active = 1 ORDER BY name, unit_id',
    tenantId,
    employeeId,
  );
}

export function isCompanyHead(db: OfficeDb, actor: Pick<EmployeeRow, 'tenant_id' | 'employee_id' | 'active'>): boolean {
  if (actor.active !== 1) return false;
  const root = db.get<{ head_employee_id: string }>(
    'SELECT head_employee_id FROM org_units WHERE tenant_id = ? AND parent_id IS NULL AND active = 1',
    actor.tenant_id,
  );
  return root?.head_employee_id === actor.employee_id;
}

export function getDirectSupervisor(db: OfficeDb, tenantId: string, employeeId: string): EmployeeRow | null {
  const employee = db.employee(tenantId, employeeId);
  const position = getPosition(db, tenantId, employee.position_id);
  let cursor: string | null = position.unit_id;
  const visited = new Set<string>();
  while (cursor !== null) {
    requireOffice(!visited.has(cursor), 'OFFICE_STORAGE_ERROR', 'Organization hierarchy contains a cycle.');
    visited.add(cursor);
    const unit = getOrgUnit(db, tenantId, cursor);
    if (unit.head_employee_id !== employeeId) {
      return db.employee(tenantId, unit.head_employee_id);
    }
    cursor = unit.parent_id;
  }
  return null;
}

export function isUnitAncestorOrSelf(db: OfficeDb, tenantId: string, ancestorUnitId: string, descendantUnitId: string): boolean {
  let cursor: string | null = descendantUnitId;
  const visited = new Set<string>();
  while (cursor !== null) {
    requireOffice(!visited.has(cursor), 'OFFICE_STORAGE_ERROR', 'Organization hierarchy contains a cycle.');
    if (cursor === ancestorUnitId) return true;
    visited.add(cursor);
    cursor = getOrgUnit(db, tenantId, cursor).parent_id;
  }
  return false;
}

export function findLowestCommonAncestorUnit(db: OfficeDb, tenantId: string, unitAId: string, unitBId: string): OrgUnitRow {
  const ancestorsA = new Set<string>();
  let cursorA: string | null = unitAId;
  while (cursorA !== null) {
    requireOffice(!ancestorsA.has(cursorA), 'OFFICE_STORAGE_ERROR', 'Organization hierarchy contains a cycle.');
    ancestorsA.add(cursorA);
    cursorA = getOrgUnit(db, tenantId, cursorA).parent_id;
  }
  const visitedB = new Set<string>();
  let cursorB: string | null = unitBId;
  while (cursorB !== null) {
    requireOffice(!visitedB.has(cursorB), 'OFFICE_STORAGE_ERROR', 'Organization hierarchy contains a cycle.');
    visitedB.add(cursorB);
    const unitB = getOrgUnit(db, tenantId, cursorB);
    if (ancestorsA.has(unitB.unit_id)) return unitB;
    cursorB = unitB.parent_id;
  }
  requireOffice(false, 'INVALID_ORGANIZATION', 'Unable to find a common ancestor unit within the same company.');
}

export function getEmployeeContext(db: OfficeDb, tenantId: string, employeeId: string): EmployeeOrgContext {
  const employee = db.employee(tenantId, employeeId);
  const position = getPosition(db, tenantId, employee.position_id);
  const unit = getOrgUnit(db, tenantId, position.unit_id);
  const roleKind = getRoleKind(db, tenantId, position.role_kind_id);
  const root = getRootUnit(db, tenantId);
  const managedUnits = getManagedUnits(db, tenantId, employeeId);
  const directSupervisor = getDirectSupervisor(db, tenantId, employeeId);
  return {
    employee,
    position,
    unit,
    roleKind,
    isCompanyHead: root.head_employee_id === employeeId,
    managedUnits,
    directSupervisorId: directSupervisor?.employee_id ?? null,
  };
}

export function assertOrgInvariants(db: OfficeDb, tenantId: string): void {
  const fkViolations = db.pragma('foreign_key_check') as unknown[];
  requireOffice(fkViolations.length === 0, 'INVALID_ORGANIZATION', 'Organization foreign key integrity failed.');

  const units = db.all<OrgUnitRow>('SELECT * FROM org_units WHERE tenant_id = ? AND active = 1', tenantId);
  const roots = units.filter(u => u.parent_id === null);
  requireOffice(roots.length === 1, 'INVALID_ORGANIZATION', 'An active company must have exactly one active root unit.');
  const rootId = roots[0].unit_id;
  const unitMap = new Map(units.map(u => [u.unit_id, u]));

  for (const unit of units) {
    const head = db.get<{ active: number }>(
      'SELECT active FROM employees WHERE tenant_id = ? AND employee_id = ?',
      tenantId,
      unit.head_employee_id,
    );
    requireOffice(head?.active === 1, 'INVALID_ORGANIZATION', 'Every active org unit must have an active head employee.');

    const charter = db.get<{ body: string }>(
      'SELECT body FROM org_unit_charter_versions WHERE tenant_id = ? AND unit_id = ? AND version = ?',
      tenantId,
      unit.unit_id,
      unit.charter_version,
    );
    requireOffice(charter && charter.body.trim().length > 0, 'INVALID_ORGANIZATION', 'Every active org unit must have a charter version.');

    if (unit.parent_id === null) {
      requireOffice(unit.system_role === null, 'INVALID_ORGANIZATION', 'The root org unit cannot carry a department system_role.');
    } else {
      const seen = new Set<string>([unit.unit_id]);
      let curr: string | null = unit.parent_id;
      while (curr !== null) {
        requireOffice(!seen.has(curr), 'INVALID_ORGANIZATION', 'Organization unit parent links cannot form a cycle.');
        seen.add(curr);
        const parent = unitMap.get(curr);
        requireOffice(parent, 'INVALID_ORGANIZATION', 'Every active org unit parent must be active in the same company.');
        curr = parent.parent_id;
      }
      requireOffice(seen.has(rootId), 'INVALID_ORGANIZATION', 'Every active org unit must descend from the company root.');
    }
  }

  const positions = db.all<PositionRow>('SELECT * FROM positions WHERE tenant_id = ? AND active = 1', tenantId);
  const roleKinds = db.all<RoleKindRow>('SELECT * FROM role_kinds WHERE tenant_id = ?', tenantId);
  const roleKindMap = new Map(roleKinds.map(rk => [rk.role_kind_id, rk]));

  for (const pos of positions) {
    requireOffice(unitMap.has(pos.unit_id), 'INVALID_ORGANIZATION', 'Every active position must belong to an active org unit.');
    const rk = roleKindMap.get(pos.role_kind_id);
    requireOffice(rk && rk.active === 1, 'INVALID_ORGANIZATION', 'Every active position must reference an active RoleKind.');
    const brief = db.get<{ brief: string }>(
      'SELECT brief FROM position_brief_versions WHERE tenant_id = ? AND position_id = ? AND version = ?',
      tenantId,
      pos.position_id,
      pos.brief_version,
    );
    requireOffice(brief && brief.brief.trim().length > 0, 'INVALID_ORGANIZATION', 'Every active position must have a non-empty brief.');
    const holders = db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM employees WHERE tenant_id = ? AND position_id = ? AND active = 1',
      tenantId,
      pos.position_id,
    );
    requireOffice((holders?.cnt ?? 0) >= 1, 'INVALID_ORGANIZATION', 'Every active position must have at least one active employee.');
  }

  const positionIds = new Set(positions.map(p => p.position_id));
  const employees = db.all<EmployeeRow>('SELECT * FROM employees WHERE tenant_id = ? AND active = 1', tenantId);
  for (const emp of employees) {
    requireOffice(positionIds.has(emp.position_id), 'INVALID_ORGANIZATION', 'Every active employee must hold an active position.');
  }

  for (const rk of roleKinds) {
    const version = db.get<RoleKindVersionRow>(
      'SELECT * FROM role_kind_versions WHERE tenant_id = ? AND role_kind_id = ? AND version = ?',
      tenantId,
      rk.role_kind_id,
      rk.current_version,
    );
    requireOffice(
      version && version.instruction.trim().length > 0 && version.work_loop.trim().length > 0,
      'INVALID_ORGANIZATION',
      'Every RoleKind current version must contain valid instruction and work_loop.',
    );
  }
}

function assertAuthorizedOrgManager(db: OfficeDb, tenantId: string, spaceId: string, principal: string, unitId?: string): EmployeeRow | null {
  const companyHead = getCompanyHead(db, tenantId);
  requireOffice(companyHead.space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');
  if (principal === HUMAN) return null;
  requireOffice(principal.startsWith('employee:'), 'FORBIDDEN', 'Unauthorized principal.');
  const actorId = principal.slice('employee:'.length);
  const actor = db.employee(tenantId, actorId);
  requireOffice(actor.space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');
  if (actorId === companyHead.employee_id) return actor;
  if (unitId !== undefined) {
    const unit = getOrgUnit(db, tenantId, unitId);
    requireOffice(unit.head_employee_id === actorId, 'FORBIDDEN', 'Only an authorized unit head or Owner may perform this change.');
    return actor;
  }
  requireOffice(false, 'FORBIDDEN', 'Only the company head or Owner may perform this change.');
}

import { approvedProposal, type Decision } from './governance.js';

export function readStaffingAuthority(
  db: OfficeDb, tenantId: string, spaceId: string, principal: string, target: { unitId: string } | { positionId: string } | {approval:Decision},
) {
  if ('approval' in target) {
    const creation = approvedProposal(db,tenantId,principal,target.approval);
    requireOffice(creation.actionKind==='create_unit','FORBIDDEN','Expected a department approval.');
    const parent=getRootUnit(db,tenantId);
    return {unitId:parent.unit_id,unitRevision:parent.revision,headEmployeeId:parent.head_employee_id,
      apps:[...creation.apps].sort(),approval:target.approval,creation};
  }
  const position = 'positionId' in target ? getPosition(db, tenantId, target.positionId) : undefined;
  const unit = getOrgUnit(db, tenantId, 'unitId' in target ? target.unitId : position!.unit_id);
  assertAuthorizedOrgManager(db, tenantId, spaceId, principal, unit.unit_id);
  const apps = position ? db.all<{ app_id: string }>('SELECT app_id FROM position_apps WHERE tenant_id = ? AND position_id = ? ORDER BY app_id',
    tenantId, position.position_id).map(row => row.app_id) : ['office'];
  requireOffice(unit.accepting_work && !db.get('SELECT 1 FROM operation_receipts WHERE tenant_id=? AND principal=? AND operation_key=?',
    tenantId,STAFFING_HOLD_PRINCIPAL,unit.head_employee_id),'FORBIDDEN','Staffing is paused.');
  return { unitId: unit.unit_id, unitRevision: unit.revision, headEmployeeId: unit.head_employee_id,
    ...(unit.system_role===null && unit.parent_id && {professionalParentId:unit.parent_id}),
    ...(position && { positionId: position.position_id, positionRevision: position.revision }), apps };
}

export function unitEmployeesAffectedByUnitChange(db: OfficeDb, tenantId: string, unitId: string): string[] {
  const unit = getOrgUnit(db, tenantId, unitId);
  const directMembers = db
    .all<{ employee_id: string }>(
      `SELECT e.employee_id FROM employees e
       JOIN positions p ON p.tenant_id = e.tenant_id AND p.position_id = e.position_id
       WHERE e.tenant_id = ? AND e.active = 1 AND p.unit_id = ? AND p.active = 1`,
      tenantId,
      unitId,
    )
    .map(r => r.employee_id);
  const childHeads = db
    .all<{ head_employee_id: string }>(
      'SELECT head_employee_id FROM org_units WHERE tenant_id = ? AND parent_id = ? AND active = 1',
      tenantId,
      unitId,
    )
    .map(r => r.head_employee_id);
  const parentHeads = unit.parent_id
    ? [getOrgUnit(db, tenantId, unit.parent_id).head_employee_id]
    : [];
  return [...new Set([...directMembers, ...childHeads, unit.head_employee_id, ...parentHeads])];
}

function employeesReportingTo(db: OfficeDb, tenantId: string, headEmployeeId: string): string[] {
  const managed = getManagedUnits(db, tenantId, headEmployeeId);
  const ids = new Set<string>([headEmployeeId]);
  for (const unit of managed) {
    for (const empId of unitEmployeesAffectedByUnitChange(db, tenantId, unit.unit_id)) {
      ids.add(empId);
    }
  }
  return [...ids];
}

export function provisionTenant(db: OfficeDb, spaceId: string, input: ProvisionTenantInput): OfficeOrganization {
  text(spaceId, 'Host space');
  const { tenant, units, roleKinds, positions, employees } = input;
  text(tenant.tenantId, 'company ID');
  text(tenant.name, 'company name', 240);
  text(tenant.overview, 'company overview', 8192, true);
  const timezone = validTimezone(tenant.timezone ?? 'UTC');

  text(units.root.unitId, 'root unit ID');
  text(units.orgDesign.unitId, 'org design unit ID');
  text(units.rapidResponse.unitId, 'rapid response unit ID');
  requireOffice(
    new Set([units.root.unitId, units.orgDesign.unitId, units.rapidResponse.unitId]).size === 3,
    'INVALID_ORGANIZATION',
    'Provisioned org unit IDs must be distinct.',
  );

  const rootName = units.root.name ?? tenant.name;
  const rootOverview = units.root.overview ?? tenant.overview;
  const rootCharter = units.root.charterBody ?? PRESET_CHARTERS.root;
  const orgDesignName = units.orgDesign.name ?? '组织设计部';
  const orgDesignOverview = units.orgDesign.overview ?? '';
  const orgDesignCharter = units.orgDesign.charterBody ?? PRESET_CHARTERS.orgDesign;
  const rapidName = units.rapidResponse.name ?? '快速响应部';
  const rapidOverview = units.rapidResponse.overview ?? '';
  const rapidCharter = units.rapidResponse.charterBody ?? PRESET_CHARTERS.rapidResponse;
  for (const [label, val, max, empty] of [
    ['root unit name', rootName, 240, false],
    ['root unit overview', rootOverview, 8192, true],
    ['root charter', rootCharter, 16384, false],
    ['orgDesign name', orgDesignName, 240, false],
    ['orgDesign overview', orgDesignOverview, 8192, true],
    ['orgDesign charter', orgDesignCharter, 16384, false],
    ['rapidResponse name', rapidName, 240, false],
    ['rapidResponse overview', rapidOverview, 8192, true],
    ['rapidResponse charter', rapidCharter, 16384, false],
  ] as const) {
    text(val, label, max, empty);
  }

  const rkEntries: Array<[PresetRoleKindCode, ProvisionTenantInput['roleKinds'][keyof ProvisionTenantInput['roleKinds']]]> = [
    ['chief_router', roleKinds.chiefRouter],
    ['department_router', roleKinds.departmentRouter],
    ['executor', roleKinds.executor],
  ];
  for (const [, rk] of rkEntries) text(rk.roleKindId, 'RoleKind ID');
  requireOffice(new Set(rkEntries.map(([, rk]) => rk.roleKindId)).size === 3, 'INVALID_ORGANIZATION', 'RoleKind IDs must be distinct.');

  const resolvedRks = rkEntries.map(([code, rk]) => {
    const preset = PRESET_ROLE_KINDS[code];
    const name = rk.name ?? preset.name;
    const instruction = rk.instruction ?? preset.instruction;
    const workLoop = rk.workLoop ?? preset.workLoop;
    text(name, 'RoleKind name', 200);
    text(instruction, 'RoleKind instruction', 16384);
    text(workLoop, 'RoleKind workLoop', 16384);
    return { roleKindId: rk.roleKindId, code, name, instruction, workLoop };
  });

  const posEntries = [
    {
      key: 'companyHead' as const,
      unitId: units.root.unitId,
      roleKindId: roleKinds.chiefRouter.roleKindId,
      defaultName: '公司负责人',
      defaultBrief: PRESET_POSITION_BRIEFS.companyHead,
      defaultApps: DEFAULT_POSITION_APPS.companyHead,
      seed: positions.companyHead,
    },
    {
      key: 'orgDesignHead' as const,
      unitId: units.orgDesign.unitId,
      roleKindId: roleKinds.departmentRouter.roleKindId,
      defaultName: '组织设计负责人',
      defaultBrief: PRESET_POSITION_BRIEFS.orgDesignHead,
      defaultApps: DEFAULT_POSITION_APPS.orgDesignHead,
      seed: positions.orgDesignHead,
    },
    {
      key: 'generalExecutor' as const,
      unitId: units.rapidResponse.unitId,
      roleKindId: roleKinds.executor.roleKindId,
      defaultName: '通用执行专员',
      defaultBrief: PRESET_POSITION_BRIEFS.generalExecutor,
      defaultApps: DEFAULT_POSITION_APPS.generalExecutor,
      seed: positions.generalExecutor,
    },
  ];
  for (const pos of posEntries) text(pos.seed.positionId, 'position ID');
  requireOffice(new Set(posEntries.map(p => p.seed.positionId)).size === 3, 'INVALID_ORGANIZATION', 'Position IDs must be distinct.');

  const resolvedPositions = posEntries.map(pos => {
    const name = pos.seed.name ?? pos.defaultName;
    const brief = pos.seed.brief ?? pos.defaultBrief;
    const apps = normalizeApps(pos.seed.apps, pos.defaultApps);
    const skills = normalizeSkills(pos.seed.skills);
    text(name, 'position name', 200);
    text(brief, 'position brief', 8192);
    return {
      positionId: pos.seed.positionId,
      unitId: pos.unitId,
      roleKindId: pos.roleKindId,
      name,
      brief,
      apps,
      skills,
    };
  });

  const empList: Array<{ seed: ProvisionEmployeeSeed; positionId: string }> = [
    { seed: employees.companyHead, positionId: positions.companyHead.positionId },
    { seed: employees.orgDesignHead, positionId: positions.orgDesignHead.positionId },
    { seed: employees.generalExecutor, positionId: positions.generalExecutor.positionId },
  ];
  for (const { seed } of empList) {
    text(seed.employeeId, 'employee ID');
    text(seed.agentId, 'Agent ID');
    text(seed.name, 'employee name', 240);
    text(seed.profile, 'employee profile', 8192, true);
  }
  requireOffice(
    new Set(empList.map(e => e.seed.employeeId)).size === 3 && new Set(empList.map(e => e.seed.agentId)).size === 3,
    'INVALID_ORGANIZATION',
    'The employee and Agent IDs must be unique.',
  );

  return db.operation(
    tenant.tenantId,
    HUMAN,
    input.operationKey,
    { kind: 'provision_tenant_v20', tenant: { ...tenant, timezone }, units, roleKinds, positions, employees },
    () => {
      requireOffice(
        !db.get('SELECT 1 FROM tenants WHERE tenant_id = ?', tenant.tenantId),
        'TENANT_ALREADY_EXISTS',
        'That company ID was already provisioned with a different operation key.',
      );
      for (const { seed } of empList) {
        requireOffice(
          !db.get('SELECT 1 FROM employees WHERE space_id = ? AND agent_id = ?', spaceId, seed.agentId),
          'AGENT_ALREADY_BOUND',
          'One of the Agents is already bound to a company in this Host space.',
        );
      }
      const now = db.now();
      db.run(
        'INSERT INTO tenants (tenant_id, name, overview, timezone, revision, created_at) VALUES (?, ?, ?, ?, 1, ?)',
        tenant.tenantId,
        tenant.name.trim(),
        tenant.overview,
        timezone,
        now,
      );

      for (const rk of resolvedRks) {
        db.run(
          `INSERT INTO role_kinds (tenant_id, role_kind_id, code, name, current_version, active, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, 1, 1, ?, ?)`,
          tenant.tenantId,
          rk.roleKindId,
          rk.code,
          rk.name,
          now,
          now,
        );
        db.run(
          `INSERT INTO role_kind_versions (tenant_id, role_kind_id, version, name, instruction, work_loop, published_by, published_at)
           VALUES (?, ?, 1, ?, ?, ?, ?, ?)`,
          tenant.tenantId,
          rk.roleKindId,
          rk.name,
          rk.instruction,
          rk.workLoop,
          HUMAN,
          now,
        );
      }

      const unitRows = [
        {
          unitId: units.root.unitId,
          parentId: null,
          name: rootName.trim(),
          overview: rootOverview,
          headEmployeeId: employees.companyHead.employeeId,
          systemRole: null,
          charterBody: rootCharter,
        },
        {
          unitId: units.orgDesign.unitId,
          parentId: units.root.unitId,
          name: orgDesignName.trim(),
          overview: orgDesignOverview,
          headEmployeeId: employees.orgDesignHead.employeeId,
          systemRole: 'org_design' as const,
          charterBody: orgDesignCharter,
        },
        {
          unitId: units.rapidResponse.unitId,
          parentId: units.root.unitId,
          name: rapidName.trim(),
          overview: rapidOverview,
          headEmployeeId: employees.companyHead.employeeId,
          systemRole: 'rapid_response' as const,
          charterBody: rapidCharter,
        },
      ];
      for (const u of unitRows) {
        db.run(
          `INSERT INTO org_units (tenant_id, unit_id, parent_id, name, overview, head_employee_id, system_role,
            charter_version, active, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, 1, ?, ?)`,
          tenant.tenantId,
          u.unitId,
          u.parentId,
          u.name,
          u.overview,
          u.headEmployeeId,
          u.systemRole,
          now,
          now,
        );
        db.run(
          `INSERT INTO org_unit_charter_versions (tenant_id, unit_id, version, body, published_by, published_at)
           VALUES (?, ?, 1, ?, ?, ?)`,
          tenant.tenantId,
          u.unitId,
          u.charterBody,
          HUMAN,
          now,
        );
      }

      for (const p of resolvedPositions) {
        db.run(
          `INSERT INTO positions (tenant_id, position_id, unit_id, name, role_kind_id, brief_version, active, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 1, 1, ?, ?)`,
          tenant.tenantId,
          p.positionId,
          p.unitId,
          p.name,
          p.roleKindId,
          now,
          now,
        );
        db.run(
          `INSERT INTO position_brief_versions (tenant_id, position_id, version, brief, published_by, published_at)
           VALUES (?, ?, 1, ?, ?, ?)`,
          tenant.tenantId,
          p.positionId,
          p.brief,
          HUMAN,
          now,
        );
        for (const appId of p.apps) {
          db.run(
            'INSERT INTO position_apps (tenant_id, position_id, app_id, added_by, added_at) VALUES (?, ?, ?, ?, ?)',
            tenant.tenantId,
            p.positionId,
            appId,
            HUMAN,
            now,
          );
        }
        for (const skillId of p.skills) {
          db.run(
            'INSERT INTO position_skills (tenant_id, position_id, skill_id, added_by, added_at) VALUES (?, ?, ?, ?, ?)',
            tenant.tenantId,
            p.positionId,
            skillId,
            HUMAN,
            now,
          );
        }
      }

      for (const { seed, positionId } of empList) {
        db.run(
          `INSERT INTO employees (tenant_id, employee_id, space_id, agent_id, name, position_id, profile, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          tenant.tenantId,
          seed.employeeId,
          spaceId,
          seed.agentId,
          seed.name.trim(),
          positionId,
          seed.profile,
          now,
        );
      }

      assertOrgInvariants(db, tenant.tenantId);
      return getOrganization(db, tenant.tenantId);
    },
  );
}

export function employeeView(db: OfficeDb, row: EmployeeRow): OfficeEmployee {
  const ctx = getEmployeeContext(db, row.tenant_id, row.employee_id);
  return {
    employeeId: row.employee_id,
    agentId: row.agent_id,
    name: row.name,
    positionId: ctx.position.position_id,
    positionName: ctx.position.name,
    unitId: ctx.unit.unit_id,
    unitName: ctx.unit.name,
    roleKindId: ctx.roleKind.role_kind_id,
    roleKindName: ctx.roleKind.name,
    roleKindCode: ctx.roleKind.code,
    isCompanyHead: ctx.isCompanyHead,
    managedUnitIds: ctx.managedUnits.map(u => u.unit_id),
    directSupervisorId: ctx.directSupervisorId,
    profile: row.profile,
    active: row.active === 1,
    revision: row.revision,
    createdAt: iso(row.created_at),
  };
}

export function getOrganization(db: OfficeDb, tenantId: string): OfficeOrganization {
  const tenant = tenantExists(db, tenantId);
  const units = db.all<OrgUnitRow & { charter_body: string }>(
    `SELECT u.*, c.body AS charter_body
     FROM org_units u
     JOIN org_unit_charter_versions c ON c.tenant_id = u.tenant_id AND c.unit_id = u.unit_id AND c.version = u.charter_version
     WHERE u.tenant_id = ? AND u.active = 1
     ORDER BY (u.parent_id IS NOT NULL), u.name, u.unit_id`,
    tenantId,
  );
  const roleKinds = db.all<RoleKindRow & { instruction: string; work_loop: string }>(
    `SELECT r.*, v.instruction, v.work_loop
     FROM role_kinds r
     JOIN role_kind_versions v ON v.tenant_id = r.tenant_id AND v.role_kind_id = r.role_kind_id AND v.version = r.current_version
     WHERE r.tenant_id = ? AND r.active = 1
     ORDER BY r.name, r.role_kind_id`,
    tenantId,
  );
  const positions = db.all<PositionRow & { brief: string }>(
    `SELECT p.*, b.brief
     FROM positions p
     JOIN position_brief_versions b ON b.tenant_id = p.tenant_id AND b.position_id = p.position_id AND b.version = p.brief_version
     WHERE p.tenant_id = ? AND p.active = 1
     ORDER BY p.name, p.position_id`,
    tenantId,
  );
  const appsByPos = new Map<string, string[]>();
  for (const row of db.all<{ position_id: string; app_id: string }>(
    'SELECT position_id, app_id FROM position_apps WHERE tenant_id = ? ORDER BY app_id',
    tenantId,
  )) {
    const list = appsByPos.get(row.position_id) ?? [];
    list.push(row.app_id);
    appsByPos.set(row.position_id, list);
  }
  const skillsByPos = new Map<string, string[]>();
  for (const row of db.all<{ position_id: string; skill_id: string }>(
    'SELECT position_id, skill_id FROM position_skills WHERE tenant_id = ? ORDER BY skill_id',
    tenantId,
  )) {
    const list = skillsByPos.get(row.position_id) ?? [];
    list.push(row.skill_id);
    skillsByPos.set(row.position_id, list);
  }

  const unitMap = new Map(units.map(u => [u.unit_id, u]));
  const posMap = new Map(positions.map(p => [p.position_id, p]));
  const rkMap = new Map(roleKinds.map(r => [r.role_kind_id, r]));
  const rootUnit = units.find(u => u.parent_id === null);
  const employees = db
    .all<EmployeeRow>('SELECT * FROM employees WHERE tenant_id = ? AND active = 1 ORDER BY name, employee_id', tenantId)
    .map(emp => {
      const pos = posMap.get(emp.position_id)!;
      const unit = unitMap.get(pos.unit_id)!;
      const rk = rkMap.get(pos.role_kind_id)!;
      const managedUnitIds = units.filter(u => u.head_employee_id === emp.employee_id).map(u => u.unit_id);
      let directSupervisorId: string | null = null;
      let cursor: string | null = unit.unit_id;
      while (cursor !== null) {
        const u = unitMap.get(cursor);
        if (!u) break;
        if (u.head_employee_id !== emp.employee_id) {
          directSupervisorId = u.head_employee_id;
          break;
        }
        cursor = u.parent_id;
      }
      return {
        employeeId: emp.employee_id,
        agentId: emp.agent_id,
        name: emp.name,
        positionId: pos.position_id,
        positionName: pos.name,
        unitId: unit.unit_id,
        unitName: unit.name,
        roleKindId: rk.role_kind_id,
        roleKindName: rk.name,
        roleKindCode: rk.code,
        isCompanyHead: rootUnit?.head_employee_id === emp.employee_id,
        managedUnitIds,
        directSupervisorId,
        profile: emp.profile,
        active: emp.active === 1,
        revision: emp.revision,
        createdAt: iso(emp.created_at),
      } satisfies OfficeEmployee;
    });

  return {
    tenant,
    orgUnits: units.map(u => ({
      unitId: u.unit_id,
      parentId: u.parent_id,
      name: u.name,
      overview: u.overview,
      headEmployeeId: u.head_employee_id,
      systemRole: u.system_role,
      headReady: !!db.installation(tenantId,u.head_employee_id),
      acceptingWork: u.accepting_work===1,
      charterVersion: u.charter_version,
      charterBody: u.charter_body,
      active: u.active === 1,
      revision: u.revision,
    })),
    roleKinds: roleKinds.map(r => ({
      roleKindId: r.role_kind_id,
      code: r.code,
      name: r.name,
      currentVersion: r.current_version,
      instruction: r.instruction,
      workLoop: r.work_loop,
      active: r.active === 1,
      revision: r.revision,
    })),
    positions: positions.map(p => ({
      positionId: p.position_id,
      unitId: p.unit_id,
      name: p.name,
      roleKindId: p.role_kind_id,
      briefVersion: p.brief_version,
      brief: p.brief,
      apps: appsByPos.get(p.position_id) ?? [],
      skills: skillsByPos.get(p.position_id) ?? [],
      active: p.active === 1,
      revision: p.revision,
    })),
    employees,
    asOf: iso(db.now()),
  };
}

function employeeApprovedApps(db: OfficeDb, tenantId: string, employeeId: string, positionId: string): string[] {
  const posApps = db
    .all<{ app_id: string }>('SELECT app_id FROM position_apps WHERE tenant_id = ? AND position_id = ?', tenantId, positionId)
    .map(r => r.app_id);
  const personalApps = db
    .all<{ app_id: string }>(
      `SELECT app_id FROM app_requests
       WHERE tenant_id = ? AND employee_id = ? AND position_id = ? AND state = 'approved'`,
      tenantId,
      employeeId,
      positionId,
    )
    .map(r => r.app_id);
  return [...new Set([...posApps, ...personalApps])].sort();
}

export function getTrustedGuidance(db: OfficeDb, tenantId: string, spaceId: string, agentId: string): TrustedEmployeeGuidance {
  text(tenantId, 'company ID');
  text(spaceId, 'Host space');
  text(agentId, 'Agent ID');
  const employee = db.get<EmployeeRow>(
    'SELECT * FROM employees WHERE tenant_id = ? AND space_id = ? AND agent_id = ? AND active = 1',
    tenantId,
    spaceId,
    agentId,
  );
  requireOffice(employee, 'NOT_FOUND', 'The employee binding is unavailable.');
  const { position, unit, roleKind, managedUnits, directSupervisorId } = getEmployeeContext(db, tenantId, employee.employee_id);
  const tenant = getTenant(db, tenantId);
  const briefRow = db.get<{ brief: string }>(
    'SELECT brief FROM position_brief_versions WHERE tenant_id = ? AND position_id = ? AND version = ?',
    tenantId,
    position.position_id,
    position.brief_version,
  );
  requireOffice(briefRow && briefRow.brief.trim().length > 0, 'OFFICE_POSITION_UNAVAILABLE', 'The position brief is unavailable.');
  const roleVersionRow = db.get<RoleKindVersionRow>(
    'SELECT * FROM role_kind_versions WHERE tenant_id = ? AND role_kind_id = ? AND version = ?',
    tenantId,
    roleKind.role_kind_id,
    roleKind.current_version,
  );
  requireOffice(
    roleVersionRow && roleVersionRow.instruction.trim().length > 0 && roleVersionRow.work_loop.trim().length > 0,
    'OFFICE_POSITION_UNAVAILABLE',
    'The RoleKind guidance version is unavailable.',
  );

  const approvedApps = employeeApprovedApps(db, tenantId, employee.employee_id, position.position_id);
  const positionSkills = db
    .all<{ skill_id: string }>('SELECT skill_id FROM position_skills WHERE tenant_id = ? AND position_id = ? ORDER BY skill_id', tenantId, position.position_id)
    .map(r => r.skill_id);

  return {
    tenantId,
    employeeId: employee.employee_id,
    agentId: employee.agent_id,
    employeeName: employee.name,
    companyName: tenant.name,
    companyOverview: tenant.overview,
    positionId: position.position_id,
    positionName: position.name,
    positionRevision: position.revision,
    briefVersion: position.brief_version,
    positionBrief: briefRow.brief,
    unitId: unit.unit_id,
    unitName: unit.name,
    unitHeadName: db.employee(tenantId, unit.head_employee_id).name,
    directSupervisorName: directSupervisorId === null ? null : db.employee(tenantId, directSupervisorId).name,
    managedUnitNames: managedUnits.map(row => row.name),
    roleKindId: roleKind.role_kind_id,
    roleKindCode: roleKind.code,
    roleKindName: roleKind.name,
    roleKindVersion: roleKind.current_version,
    roleInstruction: roleVersionRow.instruction,
    workLoop: roleVersionRow.work_loop,
    myRoleRevision: employee.my_role_revision,
    homeProjectionSeq: employee.home_projection_seq,
    approvedApps,
    positionSkills,
  };
}

function candidateFromEmployee(db: OfficeDb, emp: EmployeeRow, managedById: Set<string>): DelegationCandidate | null {
  if (emp.active !== 1 || !db.installation(emp.tenant_id, emp.employee_id)) return null;
  const pos = getPosition(db, emp.tenant_id, emp.position_id);
  const unit = getOrgUnit(db, emp.tenant_id, pos.unit_id);
  return {
    employeeId: emp.employee_id,
    name: emp.name,
    positionId: pos.position_id,
    positionName: pos.name,
    unitId: unit.unit_id,
    unitName: unit.name,
    isUnitHead: managedById.has(emp.employee_id),
  };
}

// Keep separate appointments even when the same employee heads several units.
function delegationCandidates(db: OfficeDb, actor: EmployeeRow, child: boolean, internal: boolean): DelegationCandidate[] {
  const tenant = actor.tenant_id;
  if (!actor.active || !db.installation(tenant, actor.employee_id) || (!child && !isCompanyHead(db,actor))) return [];
  const units = db.all<OrgUnitRow>('SELECT * FROM org_units WHERE tenant_id=? AND active=1', tenant);
  const companyId = getRootUnit(db,tenant).unit_id;
  const managed = new Set(units.filter(u => u.head_employee_id === actor.employee_id && u.accepting_work).map(u => u.unit_id));
  const heads = new Set(units.map(u => u.head_employee_id));
  const design = units.find(u => u.system_role === 'org_design');
  const results: DelegationCandidate[] = [];
  for (const unit of units) {
    if (!unit.parent_id || !unit.accepting_work || (!internal && unit.system_role === 'org_design')) continue;
    const ids = new Set<string>();
    if (managed.has(unit.parent_id) && (child || unit.parent_id === companyId)) {
      ids.add(unit.head_employee_id);
    }
    if (managed.has(unit.unit_id) && (child || unit.system_role === 'rapid_response')) {
      for (const row of db.all<{employee_id:string}>(`SELECT e.employee_id FROM employees e
        JOIN positions p ON p.tenant_id=e.tenant_id AND p.position_id=e.position_id
        WHERE e.tenant_id=? AND e.active=1 AND p.active=1 AND p.unit_id=?`, tenant, unit.unit_id)) ids.add(row.employee_id);
    }
    ids.delete(actor.employee_id);
    for (const id of ids) {
      const candidate = candidateFromEmployee(db, db.employee(tenant,id,false), heads);
      if (candidate && (internal || candidate.unitId !== design?.unit_id)) {
        results.push({...candidate, unitId:unit.unit_id, unitName:unit.name});
      }
    }
  }
  return results.sort((a,b) => a.name.localeCompare(b.name) || a.employeeId.localeCompare(b.employeeId) || a.unitId.localeCompare(b.unitId));
}

export function listRootDelegationCandidates(db: OfficeDb, actor: EmployeeRow, internal = false) {
  return delegationCandidates(db, actor, false, internal);
}
export function listChildDelegationCandidates(db: OfficeDb, actor: EmployeeRow, internal = false) {
  return delegationCandidates(db, actor, true, internal);
}
export function canDelegateRootTask(db: OfficeDb, actor: EmployeeRow, id: string, internal = false): boolean {
  return listRootDelegationCandidates(db, actor, internal).some(c => c.employeeId === id);
}
export function canDelegateChildTask(db: OfficeDb, actor: EmployeeRow, id: string, internal = false): boolean {
  return listChildDelegationCandidates(db, actor, internal).some(c => c.employeeId === id);
}

export function readableOrgUnitIds(db: OfficeDb, actor: EmployeeRow): string[] {
  if (actor.active !== 1) return [];
  const tenantId = actor.tenant_id;
  const ctx = getEmployeeContext(db, tenantId, actor.employee_id);
  const readable = new Set<string>();
  let cursor: string | null = ctx.unit.unit_id;
  while (cursor !== null) {
    readable.add(cursor);
    cursor = getOrgUnit(db, tenantId, cursor).parent_id;
  }
  for (const managed of ctx.managedUnits) {
    readable.add(managed.unit_id);
  }
  return [...readable].sort();
}

export function canManageOrgUnit(db: OfficeDb, actor: EmployeeRow, unitId: string): boolean {
  if (actor.active !== 1) return false;
  const unit = db.get<OrgUnitRow>(
    'SELECT * FROM org_units WHERE tenant_id = ? AND unit_id = ? AND active = 1',
    actor.tenant_id,
    unitId,
  );
  return Boolean(unit && unit.head_employee_id === actor.employee_id);
}

export function getEffectiveApproverForEmployee(
  db: OfficeDb,
  tenantId: string,
  employeeId: string,
): { kind: 'human' } | { kind: 'employee'; employeeId: string; employee: EmployeeRow } {
  const supervisor = getDirectSupervisor(db, tenantId, employeeId);
  if (supervisor) {
    return { kind: 'employee', employeeId: supervisor.employee_id, employee: supervisor };
  }
  const employee = db.employee(tenantId, employeeId);
  requireOffice(isCompanyHead(db, employee), 'ORGANIZATION_UNAVAILABLE', 'Unable to resolve an effective approver.');
  return { kind: 'human' };
}

export function editCompany(db: OfficeDb, tenantId: string, spaceId: string, input: EditCompanyInput): OfficeTenantSummary {
  const { operationKey, expectedRevision, name, overview, timezone } = input;
  text(name, 'company name', 240);
  text(overview, 'company overview', 8192, true);
  const nextTimezone = timezone === undefined ? undefined : validTimezone(timezone);
  requireOffice(Number.isSafeInteger(expectedRevision) && expectedRevision > 0, 'INVALID_INPUT', 'A current company revision is required.');
  requireOffice(db.chief(tenantId).space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');
  return db.operation(
    tenantId,
    HUMAN,
    operationKey,
    { kind: 'edit_company', expectedRevision, name: name.trim(), overview, ...(nextTimezone !== undefined ? { timezone: nextTimezone } : {}) },
    () => {
      const current = tenantExists(db, tenantId);
      requireOffice(current.revision === expectedRevision, 'REVISION_CONFLICT', '请重新打开公司资料，核对当前版本后再编辑。');
      const trimmed = name.trim();
      const targetTimezone = nextTimezone ?? current.timezone;
      if (current.name === trimmed && current.overview === overview && current.timezone === targetTimezone) return current;
      const now = db.now();
      db.run(
        'UPDATE tenants SET name = ?, overview = ?, timezone = ?, revision = revision + 1 WHERE tenant_id = ?',
        trimmed,
        overview,
        targetTimezone,
        tenantId,
      );
      db.run(
        'UPDATE org_units SET name = ?, overview = ?, revision = revision + 1, updated_at = ? WHERE tenant_id = ? AND parent_id IS NULL AND active = 1',
        trimmed,
        overview,
        now,
        tenantId,
      );
      db.run(
        'UPDATE employees SET my_role_revision = my_role_revision + 1, home_projection_seq = home_projection_seq + 1 WHERE tenant_id = ? AND active = 1',
        tenantId,
      );
      return tenantExists(db, tenantId);
    },
  );
}

export function createRoleKind(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  input: CreateRoleKindInput,
): OfficeRoleKind {
  assertAuthorizedOrgManager(db, tenantId, spaceId, principal);
  if (input.roleKindId !== undefined) text(input.roleKindId, 'RoleKind ID');
  text(input.name, 'RoleKind name', 200);
  text(input.instruction, 'RoleKind instruction', 16384);
  text(input.workLoop, 'RoleKind workLoop', 16384);
  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    { kind: 'create_role_kind', roleKindId: input.roleKindId, name: input.name.trim(), instruction: input.instruction, workLoop: input.workLoop },
    () => {
      const roleKindId = input.roleKindId ?? randomUUID();
      requireOffice(
        !db.get('SELECT 1 FROM role_kinds WHERE tenant_id = ? AND role_kind_id = ?', tenantId, roleKindId),
        'CONFLICT',
        'That RoleKind ID already exists.',
      );
      const now = db.now();
      const trimmed = input.name.trim();
      db.run(
        `INSERT INTO role_kinds (tenant_id, role_kind_id, code, name, current_version, active, revision, created_at, updated_at)
         VALUES (?, ?, NULL, ?, 1, 1, 1, ?, ?)`,
        tenantId,
        roleKindId,
        trimmed,
        now,
        now,
      );
      db.run(
        `INSERT INTO role_kind_versions (tenant_id, role_kind_id, version, name, instruction, work_loop, published_by, published_at)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?)`,
        tenantId,
        roleKindId,
        trimmed,
        input.instruction,
        input.workLoop,
        principal,
        now,
      );
      assertOrgInvariants(db, tenantId);
      return {
        roleKindId,
        code: null,
        name: trimmed,
        currentVersion: 1,
        instruction: input.instruction,
        workLoop: input.workLoop,
        active: true,
        revision: 1,
      };
    },
  );
}

export function publishRoleKindVersion(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  roleKindId: string,
  input: PublishRoleKindInput,
): OfficeRoleKind {
  assertAuthorizedOrgManager(db, tenantId, spaceId, principal);
  text(roleKindId, 'RoleKind ID');
  text(input.name, 'RoleKind name', 200);
  text(input.instruction, 'RoleKind instruction', 16384);
  text(input.workLoop, 'RoleKind workLoop', 16384);
  requireOffice(Number.isSafeInteger(input.expectedRevision) && input.expectedRevision > 0, 'INVALID_INPUT', 'A current RoleKind revision is required.');
  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    { kind: 'publish_role_kind', roleKindId, expectedRevision: input.expectedRevision, name: input.name.trim(), instruction: input.instruction, workLoop: input.workLoop },
    () => {
      const current = getRoleKind(db, tenantId, roleKindId);
      requireOffice(current.revision === input.expectedRevision, 'REVISION_CONFLICT', '角色定义已更新，请重新核对后再发布。');
      const currentVer = db.get<RoleKindVersionRow>(
        'SELECT * FROM role_kind_versions WHERE tenant_id = ? AND role_kind_id = ? AND version = ?',
        tenantId,
        roleKindId,
        current.current_version,
      )!;
      const trimmed = input.name.trim();
      if (current.name === trimmed && currentVer.instruction === input.instruction && currentVer.work_loop === input.workLoop) {
        return {
          roleKindId,
          code: current.code,
          name: current.name,
          currentVersion: current.current_version,
          instruction: currentVer.instruction,
          workLoop: currentVer.work_loop,
          active: true,
          revision: current.revision,
        };
      }
      const now = db.now();
      const nextVersion = current.current_version + 1;
      const nextRevision = current.revision + 1;
      db.run(
        `INSERT INTO role_kind_versions (tenant_id, role_kind_id, version, name, instruction, work_loop, published_by, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        tenantId,
        roleKindId,
        nextVersion,
        trimmed,
        input.instruction,
        input.workLoop,
        principal,
        now,
      );
      db.run(
        `UPDATE role_kinds SET name = ?, current_version = ?, revision = ?, updated_at = ?
         WHERE tenant_id = ? AND role_kind_id = ?`,
        trimmed,
        nextVersion,
        nextRevision,
        now,
        tenantId,
        roleKindId,
      );
      const affected = db
        .all<{ employee_id: string }>(
          `SELECT e.employee_id FROM employees e
           JOIN positions p ON p.tenant_id = e.tenant_id AND p.position_id = e.position_id
           WHERE e.tenant_id = ? AND e.active = 1 AND p.active = 1 AND p.role_kind_id = ?`,
          tenantId,
          roleKindId,
        )
        .map(r => r.employee_id);
      db.bumpMyRole(tenantId, affected);
      assertOrgInvariants(db, tenantId);
      return {
        roleKindId,
        code: current.code,
        name: trimmed,
        currentVersion: nextVersion,
        instruction: input.instruction,
        workLoop: input.workLoop,
        active: true,
        revision: nextRevision,
      };
    },
  );
}

export function deactivateRoleKind(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  roleKindId: string,
  input: DeactivateRoleKindInput,
): { roleKindId: string; active: false; revision: number } {
  assertAuthorizedOrgManager(db, tenantId, spaceId, principal);
  text(roleKindId, 'RoleKind ID');
  requireOffice(Number.isSafeInteger(input.expectedRevision) && input.expectedRevision > 0, 'INVALID_INPUT', 'A current RoleKind revision is required.');
  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    { kind: 'deactivate_role_kind', roleKindId, expectedRevision: input.expectedRevision },
    () => {
      const current = getRoleKind(db, tenantId, roleKindId, false);
      requireOffice(current.revision === input.expectedRevision, 'REVISION_CONFLICT', '角色定义已更新，请重新核对。');
      if (current.active === 0) return { roleKindId, active: false, revision: current.revision };
      const inUse = db.get('SELECT 1 FROM positions WHERE tenant_id = ? AND role_kind_id = ? AND active = 1 LIMIT 1', tenantId, roleKindId);
      requireOffice(!inUse, 'CONFLICT', '仍有生效岗位选用该角色定义，请先将引用岗位改选其他有效角色。');
      const nextRevision = current.revision + 1;
      db.run('UPDATE role_kinds SET active = 0, revision = ?, updated_at = ? WHERE tenant_id = ? AND role_kind_id = ?', nextRevision, db.now(), tenantId, roleKindId);
      assertOrgInvariants(db, tenantId);
      return { roleKindId, active: false, revision: nextRevision };
    },
  );
}

export function changePositionRoleKind(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  positionId: string,
  input: ChangePositionRoleKindInput,
): { positionId: string; roleKindId: string; revision: number } {
  text(positionId, 'position ID');
  text(input.roleKindId, 'RoleKind ID');
  requireOffice(Number.isSafeInteger(input.expectedRevision) && input.expectedRevision > 0, 'INVALID_INPUT', 'A current position revision is required.');
  const position = getPosition(db, tenantId, positionId);
  assertAuthorizedOrgManager(db, tenantId, spaceId, principal, position.unit_id);
  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    { kind: 'change_position_role_kind', positionId, expectedRevision: input.expectedRevision, roleKindId: input.roleKindId },
    () => {
      const current = getPosition(db, tenantId, positionId);
      requireOffice(current.revision === input.expectedRevision, 'REVISION_CONFLICT', '岗位已更新，请重新核对。');
      getRoleKind(db, tenantId, input.roleKindId);
      if (current.role_kind_id === input.roleKindId) {
        return { positionId, roleKindId: current.role_kind_id, revision: current.revision };
      }
      const nextRevision = current.revision + 1;
      db.run(
        'UPDATE positions SET role_kind_id = ?, revision = ?, updated_at = ? WHERE tenant_id = ? AND position_id = ?',
        input.roleKindId,
        nextRevision,
        db.now(),
        tenantId,
        positionId,
      );
      const holders = db
        .all<{ employee_id: string }>(
          'SELECT employee_id FROM employees WHERE tenant_id = ? AND position_id = ? AND active = 1',
          tenantId,
          positionId,
        )
        .map(r => r.employee_id);
      db.bumpMyRole(tenantId, holders);
      assertOrgInvariants(db, tenantId);
      return { positionId, roleKindId: input.roleKindId, revision: nextRevision };
    },
  );
}

function applyPositionBriefPublish(
  db: OfficeDb,
  tenantId: string,
  principal: string,
  positionId: string,
  expectedRevision: number,
  brief: string,
): { positionId: string; briefVersion: number; revision: number } {
  text(brief, 'position brief', 8192);
  const current = getPosition(db, tenantId, positionId);
  requireOffice(current.revision === expectedRevision, 'REVISION_CONFLICT', '岗位说明已更新，请重新核对。');
  const existing = db.get<{ brief: string }>(
    'SELECT brief FROM position_brief_versions WHERE tenant_id = ? AND position_id = ? AND version = ?',
    tenantId,
    positionId,
    current.brief_version,
  );
  if (existing?.brief === brief) {
    return { positionId, briefVersion: current.brief_version, revision: current.revision };
  }
  const now = db.now();
  const nextBriefVersion = current.brief_version + 1;
  const nextRevision = current.revision + 1;
  db.run(
    `INSERT INTO position_brief_versions (tenant_id, position_id, version, brief, published_by, published_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    tenantId,
    positionId,
    nextBriefVersion,
    brief,
    principal,
    now,
  );
  db.run(
    'UPDATE positions SET brief_version = ?, revision = ?, updated_at = ? WHERE tenant_id = ? AND position_id = ?',
    nextBriefVersion,
    nextRevision,
    now,
    tenantId,
    positionId,
  );
  const holders = db
    .all<{ employee_id: string }>(
      'SELECT employee_id FROM employees WHERE tenant_id = ? AND position_id = ? AND active = 1',
      tenantId,
      positionId,
    )
    .map(r => r.employee_id);
  db.bumpMyRole(tenantId, holders);
  assertOrgInvariants(db, tenantId);
  return { positionId, briefVersion: nextBriefVersion, revision: nextRevision };
}

export function publishPositionBrief(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  positionId: string,
  input: PublishPositionBriefInput,
): { positionId: string; briefVersion: number; revision: number } {
  text(positionId, 'position ID');
  text(input.brief, 'position brief', 8192);
  requireOffice(Number.isSafeInteger(input.expectedRevision) && input.expectedRevision > 0, 'INVALID_INPUT', 'A current position revision is required.');
  const position = getPosition(db, tenantId, positionId);
  assertAuthorizedOrgManager(db, tenantId, spaceId, principal, position.unit_id);
  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    { kind: 'publish_position_brief', positionId, expectedRevision: input.expectedRevision, brief: input.brief },
    () => applyPositionBriefPublish(db, tenantId, principal, positionId, input.expectedRevision, input.brief),
  );
}

function updatePositionBindings<K extends 'apps' | 'skills'>(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  positionId: string,
  expectedRevision: number,
  operationKey: string,
  kind: K,
  items: string[],
): { unitId: string; items: string[]; revision: number } {
  const table = kind === 'apps' ? 'position_apps' : 'position_skills';
  const column = kind === 'apps' ? 'app_id' : 'skill_id';
  const position = getPosition(db, tenantId, positionId);
  assertAuthorizedOrgManager(db, tenantId, spaceId, principal, position.unit_id);
  return db.operation(
    tenantId,
    principal,
    operationKey,
    { kind: kind === 'apps' ? 'update_position_apps' : 'update_position_skills', positionId, expectedRevision, [kind]: items },
    () => {
      const current = getPosition(db, tenantId, positionId);
      assertAuthorizedOrgManager(db, tenantId, spaceId, principal, current.unit_id);
      requireOffice(current.revision === expectedRevision, 'REVISION_CONFLICT', '岗位配置已更新，请重新核对。');
      const now = db.now();
      const nextRevision = current.revision + 1;
      db.run(`DELETE FROM ${table} WHERE tenant_id = ? AND position_id = ?`, tenantId, positionId);
      for (const entry of items) {
        db.run(
          `INSERT INTO ${table} (tenant_id, position_id, ${column}, added_by, added_at) VALUES (?, ?, ?, ?, ?)`,
          tenantId,
          positionId,
          entry,
          principal,
          now,
        );
      }
      db.run('UPDATE positions SET revision = ?, updated_at = ? WHERE tenant_id = ? AND position_id = ?', nextRevision, now, tenantId, positionId);
      const holders = db
        .all<{ employee_id: string }>('SELECT employee_id FROM employees WHERE tenant_id = ? AND position_id = ? AND active = 1', tenantId, positionId)
        .map(r => r.employee_id);
      const unitHead = getOrgUnit(db, tenantId, current.unit_id).head_employee_id;
      const companyHead = getCompanyHead(db, tenantId).employee_id;
      db.bumpMyRole(tenantId, holders);
      db.bumpHome(tenantId, [unitHead, companyHead]);
      assertOrgInvariants(db, tenantId);
      return { unitId: current.unit_id, items, revision: nextRevision };
    },
  );
}

/** Update the authorized application list declared for a position and bump affected employee state. */
export function updatePositionApps(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  positionId: string,
  input: UpdatePositionAppsInput,
): UpdatePositionAppsResult {
  text(positionId, 'position ID');
  requireOffice(Number.isSafeInteger(input.expectedRevision) && input.expectedRevision > 0, 'INVALID_INPUT', 'A current position revision is required.');
  requireOffice(Array.isArray(input.apps) && input.apps.includes('office'), 'INVALID_INPUT', 'Every position must retain the Office app.');
  const apps = normalizeApps(input.apps, ['office']);
  const updated = updatePositionBindings(db, tenantId, spaceId, principal, positionId, input.expectedRevision, input.operationKey, 'apps', apps);
  return { positionId, unitId: updated.unitId, apps: updated.items, revision: updated.revision };
}

/** Update the skill packages declared for a position and bump affected employee state. */
export function updatePositionSkills(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  positionId: string,
  input: UpdatePositionSkillsInput,
): UpdatePositionSkillsResult {
  text(positionId, 'position ID');
  requireOffice(Number.isSafeInteger(input.expectedRevision) && input.expectedRevision > 0, 'INVALID_INPUT', 'A current position revision is required.');
  requireOffice(Array.isArray(input.skills), 'INVALID_INPUT', 'Invalid position skill list.');
  const skills = normalizeSkills(input.skills);
  const updated = updatePositionBindings(db, tenantId, spaceId, principal, positionId, input.expectedRevision, input.operationKey, 'skills', skills);
  return { positionId, unitId: updated.unitId, skills: updated.items, revision: updated.revision };
}

function insertStaffEmployee(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  positionId: string,
  employee: ProvisionEmployeeSeed,
  binding?: CreateUnitWithStaffInput['binding'],
): void {
  if (binding) {
    requireOffice(
      binding.tenantId === tenantId &&
        binding.agentId === employee.agentId &&
        binding.employeeId === employee.employeeId &&
        binding.installationId === 'office',
      'INVALID_ORGANIZATION',
      'The Office binding does not match this new employee.',
    );
  }
  requireOffice(
    !db.get(
      'SELECT 1 FROM employees WHERE (tenant_id = ? AND employee_id = ?) OR (space_id = ? AND agent_id = ?)',
      tenantId,
      employee.employeeId,
      spaceId,
      employee.agentId,
    ),
    'AGENT_ALREADY_BOUND',
    'The employee or Agent identity is already bound.',
  );
  db.run(
    `INSERT INTO employees (tenant_id, employee_id, space_id, agent_id, name, position_id, profile, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    tenantId,
    employee.employeeId,
    spaceId,
    employee.agentId,
    employee.name.trim(),
    positionId,
    employee.profile,
    db.now(),
  );
  if (binding) db.configureInstallation(binding);
}

function resolveRoleKindByDefault(db: OfficeDb, tenantId: string, roleKindId: string | undefined, defaultCode: PresetRoleKindCode): string {
  if (roleKindId !== undefined) {
    text(roleKindId, 'RoleKind ID');
    getRoleKind(db, tenantId, roleKindId);
    return roleKindId;
  }
  const preset = db.get<{ role_kind_id: string }>(
    'SELECT role_kind_id FROM role_kinds WHERE tenant_id = ? AND code = ? AND active = 1',
    tenantId,
    defaultCode,
  );
  requireOffice(preset, 'NOT_FOUND', `No active preset RoleKind found for ${defaultCode}.`);
  return preset.role_kind_id;
}

export function createUnitWithStaff(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  input: CreateUnitWithStaffInput,
): { unitId: string; positionId: string; employeeId: string; agentId: string } {
  assertAuthorizedOrgManager(db, tenantId, spaceId, principal);
  const root = getRootUnit(db, tenantId);
  const parentUnitId = input.parentUnitId ?? root.unit_id;
  text(parentUnitId, 'parent unit ID');
  text(input.unitId, 'unit ID');
  text(input.name, 'unit name', 240);
  text(input.overview ?? '', 'unit overview', 8192, true);
  text(input.charterBody, 'unit charter', 16384);
  text(input.positionId, 'position ID');
  text(input.positionName, 'position name', 200);
  text(input.positionBrief, 'position brief', 8192);
  text(input.employee.employeeId, 'employee ID');
  text(input.employee.agentId, 'Agent ID');
  text(input.employee.name, 'employee name', 240);
  text(input.employee.profile, 'employee profile', 8192, true);
  const apps = normalizeApps(input.apps, ['office']);
  const skills = normalizeSkills(input.skills);

  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    { kind: 'create_unit_with_staff', ...input, parentUnitId, apps, skills },
    () => {
      const parent = getOrgUnit(db, tenantId, parentUnitId);
      if (principal!==HUMAN || input.approval) {
        requireOffice(input.approval && input.deferAvailability && input.binding,'FORBIDDEN','An approved submission is required.');
        const body=approvedProposal(db,tenantId,principal,input.approval);
        requireOffice(body.actionKind==='create_unit' && parentUnitId===body.parentUnitId &&
          input.name===body.unitName && input.overview===body.unitOverview && input.charterBody===body.charterBody &&
          input.employee.name===body.headName && input.employee.profile==='' && input.positionName===body.positionName &&
          input.positionBrief===body.positionBrief && input.roleKindId===body.roleKindId &&
          JSON.stringify([...apps].sort())===JSON.stringify([...body.apps].sort()) &&
          JSON.stringify([...skills].sort())===JSON.stringify([...body.skills].sort()),
          'FORBIDDEN','Use the approved department without changes.');
      }
      requireOffice(
        !db.get('SELECT 1 FROM org_units WHERE tenant_id = ? AND unit_id = ?', tenantId, input.unitId),
        'INVALID_ORGANIZATION',
        'This org unit identity is already in use.',
      );
      requireOffice(
        !db.get('SELECT 1 FROM positions WHERE tenant_id = ? AND position_id = ?', tenantId, input.positionId),
        'INVALID_ORGANIZATION',
        'This position identity is already in use.',
      );
      const roleKindId = resolveRoleKindByDefault(db, tenantId, input.roleKindId, 'department_router');
      const now = db.now();
      db.run(
        `INSERT INTO org_units (tenant_id, unit_id, parent_id, name, overview, head_employee_id, system_role,
          charter_version, active, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, 1, 1, 1, ?, ?)`,
        tenantId,
        input.unitId,
        parent.unit_id,
        input.name.trim(),
        input.overview ?? '',
        input.employee.employeeId,
        now,
        now,
      );
      db.run(
        'INSERT INTO org_unit_charter_versions (tenant_id, unit_id, version, body, published_by, published_at) VALUES (?, ?, 1, ?, ?, ?)',
        tenantId,
        input.unitId,
        input.charterBody,
        principal,
        now,
      );
      db.run(
        `INSERT INTO positions (tenant_id, position_id, unit_id, name, role_kind_id, brief_version, active, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 1, 1, ?, ?)`,
        tenantId,
        input.positionId,
        input.unitId,
        input.positionName.trim(),
        roleKindId,
        now,
        now,
      );
      db.run(
        'INSERT INTO position_brief_versions (tenant_id, position_id, version, brief, published_by, published_at) VALUES (?, ?, 1, ?, ?, ?)',
        tenantId,
        input.positionId,
        input.positionBrief,
        principal,
        now,
      );
      for (const appId of apps) {
        db.run('INSERT INTO position_apps (tenant_id, position_id, app_id, added_by, added_at) VALUES (?, ?, ?, ?, ?)',
          tenantId, input.positionId, appId, principal, now);
      }
      for (const skillId of skills) {
        db.run('INSERT INTO position_skills (tenant_id, position_id, skill_id, added_by, added_at) VALUES (?, ?, ?, ?, ?)',
          tenantId, input.positionId, skillId, principal, now);
      }
      insertStaffEmployee(db, tenantId, spaceId, input.positionId, input.employee, input.binding);
      if (input.approval) db.run('UPDATE org_units SET approval_task_id=?, approval_submission_id=? WHERE tenant_id=? AND unit_id=?',
        input.approval.taskId,input.approval.submissionId,tenantId,input.unitId);
      if (input.deferAvailability) {
        requireOffice(input.binding, 'INVALID_INPUT','A deferred department needs an installation binding.');
        writeStaffingHoldLatch(db,tenantId,staffingHoldIntent(principal,input.operationKey,input.employee.employeeId,input.employee.agentId));
      }
      db.bumpHome(tenantId, [parent.head_employee_id, input.employee.employeeId]);
      assertOrgInvariants(db, tenantId);
      return {
        unitId: input.unitId,
        positionId: input.positionId,
        employeeId: input.employee.employeeId,
        agentId: input.employee.agentId,
      };
    },
  );
}

interface StaffingHoldPayload {
  principal: string;
  operationKey: string;
  employeeId: string;
  agentId: string;
}

type PublishStoredPayload = StaffingHoldPayload & PublishStaffingRegistrationResult;

function staffingPrincipal(callerEmployeeId?: string): string {
  if (callerEmployeeId === undefined) return HUMAN;
  text(callerEmployeeId, 'caller employee ID');
  return employeePrincipal(callerEmployeeId);
}

function staffingHoldIntent(principal: string, operationKey: string, employeeId: string, agentId: string) {
  return { kind: 'staffing_availability_hold', principal, operationKey, employeeId, agentId } as const;
}

function writeStaffingHoldLatch(db: OfficeDb, tenantId: string, holdIntent: ReturnType<typeof staffingHoldIntent>): void {
  db.operation<StaffingHoldPayload>(tenantId, STAFFING_HOLD_PRINCIPAL, holdIntent.employeeId, holdIntent, () => ({
    principal: holdIntent.principal,
    operationKey: holdIntent.operationKey,
    employeeId: holdIntent.employeeId,
    agentId: holdIntent.agentId,
  }));
}

function parseStaffingReceipt(raw: unknown): StaffingRegistrationReceipt | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const candidate = raw as Record<string, unknown>;
  for (const key of ['unitId', 'positionId', 'employeeId', 'agentId'] as const) {
    const value = candidate[key];
    if (typeof value !== 'string' || value.trim().length === 0 || value.includes('\0')) return null;
  }
  return {
    unitId: candidate.unitId as string,
    positionId: candidate.positionId as string,
    employeeId: candidate.employeeId as string,
    agentId: candidate.agentId as string,
  };
}

function matchesPublishPayload(
  raw: unknown,
  principal: string,
  operationKey: string,
  employeeId: string,
  agentId: string,
): raw is PublishStoredPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const parsed = raw as Record<string, unknown>;
  return (
    parsed.principal === principal &&
    parsed.operationKey === operationKey &&
    parsed.employeeId === employeeId &&
    parsed.agentId === agentId &&
    parsed.published === true &&
    typeof parsed.unitId === 'string' &&
    typeof parsed.positionId === 'string'
  );
}

function normalizeExpectedApprovedApps(apps: readonly string[]): string[] {
  requireOffice(Array.isArray(apps) && apps.length > 0, 'INVALID_INPUT', 'Expected approved apps are required.');
  const unique = new Set<string>();
  for (const appId of apps) {
    text(appId, 'app definition ID', 120);
    unique.add(appId);
  }
  return [...unique].sort();
}

function resolveStaffingRegistration(db: OfficeDb, tenantId: string, spaceId: string, input: StaffingRegistrationRef) {
  requireOffice(Boolean(input) && typeof input === 'object' && !Array.isArray(input), 'INVALID_INPUT', 'Invalid staffing registration reference.');
  text(tenantId, 'company ID');
  text(spaceId, 'Host space');
  text(input.operationKey, 'operation key', 200);
  text(input.employeeId, 'employee ID');
  text(input.agentId, 'Agent ID');
  const principal = staffingPrincipal(input.callerEmployeeId);
  requireOffice(db.chief(tenantId).space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');

  // Original staffing receipt hashes the full creation payload (unit/position/name/brief/apps), which StaffingRegistrationRef omits.
  const rawReceipt = db.receipt(tenantId, principal, input.operationKey);
  if (rawReceipt === undefined) return null;
  const receipt = parseStaffingReceipt(rawReceipt);
  requireOffice(
    receipt && receipt.employeeId === input.employeeId && receipt.agentId === input.agentId,
    'OPERATION_KEY_CONFLICT',
    'That operation key belongs to a different staffing registration.',
  );

  const employeeRow = db.get<EmployeeRow>(
    'SELECT * FROM employees WHERE tenant_id = ? AND employee_id = ?',
    tenantId,
    input.employeeId,
  );
  requireOffice(
    employeeRow && employeeRow.space_id === spaceId && employeeRow.agent_id === input.agentId,
    'INVALID_ORGANIZATION',
    'The registered employee record does not match the expected company and Agent identity.',
  );

  const holdIntent = staffingHoldIntent(principal, input.operationKey, employeeRow.employee_id, employeeRow.agent_id);
  const holdPayload = db.verifiedReceipt<StaffingHoldPayload>(tenantId, STAFFING_HOLD_PRINCIPAL, employeeRow.employee_id, holdIntent);
  // Publish receipt hashes binding/unitId/positionId/approvedApps; publishStaffingRegistration additionally verifies via db.operation.
  const rawPublish = db.receipt(tenantId, STAFFING_PUBLISH_PRINCIPAL, employeeRow.employee_id);
  if (rawPublish !== undefined) {
    requireOffice(
      matchesPublishPayload(rawPublish, principal, input.operationKey, input.employeeId, input.agentId),
      'OPERATION_KEY_CONFLICT',
      'This staffing registration was published under a different operation identity.',
    );
  }
  return {
    principal,
    receipt,
    employeeRow,
    holdIntent,
    held: holdPayload !== undefined,
    published: rawPublish !== undefined,
  };
}

function homeBumpRecipientsForUnit(db: OfficeDb, tenantId: string, employeeId: string, unitRow?: Pick<OrgUnitRow, 'parent_id' | 'head_employee_id'>): string[] {
  const companyHead = db.get<{ head_employee_id: string }>(
    'SELECT head_employee_id FROM org_units WHERE tenant_id = ? AND parent_id IS NULL AND active = 1',
    tenantId,
  );
  const parentHead = unitRow?.parent_id
    ? db.get<{ head_employee_id: string }>('SELECT head_employee_id FROM org_units WHERE tenant_id = ? AND unit_id = ?', tenantId, unitRow.parent_id)
    : undefined;
  return [employeeId, unitRow?.head_employee_id, companyHead?.head_employee_id, parentHead?.head_employee_id].filter(
    (id): id is string => typeof id === 'string' && id.length > 0,
  );
}

export function addPositionWithStaff(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  input: AddPositionWithStaffInput,
): { unitId: string; positionId: string; employeeId: string; agentId: string } {
  text(input.unitId, 'unit ID');
  assertAuthorizedOrgManager(db, tenantId, spaceId, principal, input.unitId);
  text(input.positionId, 'position ID');
  text(input.name, 'position name', 200);
  text(input.brief, 'position brief', 8192);
  text(input.employee.employeeId, 'employee ID');
  text(input.employee.agentId, 'Agent ID');
  text(input.employee.name, 'employee name', 240);
  text(input.employee.profile, 'employee profile', 8192, true);
  requireOffice(
    input.deferAvailability === undefined || typeof input.deferAvailability === 'boolean',
    'INVALID_INPUT',
    'Invalid availability deferral option.',
  );
  const apps = normalizeApps(input.apps, ['office']);
  const skills = normalizeSkills(input.skills);
  const { deferAvailability, ...rest } = input;
  const intent = {
    kind: 'add_position_with_staff',
    ...rest,
    apps,
    skills,
    ...(deferAvailability === true ? { deferAvailability: true } : {}),
  };

  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    intent,
    () => {
      const unit = getOrgUnit(db, tenantId, input.unitId);
      requireOffice(input.expectedUnitRevision === undefined || unit.revision === input.expectedUnitRevision,
        'REVISION_CONFLICT', 'The unit changed after staffing was authorized.');
      requireOffice(
        !db.get('SELECT 1 FROM positions WHERE tenant_id = ? AND position_id = ?', tenantId, input.positionId),
        'INVALID_ORGANIZATION',
        'This position identity is already in use.',
      );
      const roleKindId = resolveRoleKindByDefault(db, tenantId, input.roleKindId, 'executor');
      const now = db.now();
      db.run(
        `INSERT INTO positions (tenant_id, position_id, unit_id, name, role_kind_id, brief_version, active, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 1, 1, ?, ?)`,
        tenantId,
        input.positionId,
        unit.unit_id,
        input.name.trim(),
        roleKindId,
        now,
        now,
      );
      db.run(
        'INSERT INTO position_brief_versions (tenant_id, position_id, version, brief, published_by, published_at) VALUES (?, ?, 1, ?, ?, ?)',
        tenantId,
        input.positionId,
        input.brief,
        principal,
        now,
      );
      for (const appId of apps) {
        db.run('INSERT INTO position_apps (tenant_id, position_id, app_id, added_by, added_at) VALUES (?, ?, ?, ?, ?)',
          tenantId, input.positionId, appId, principal, now);
      }
      for (const skillId of skills) {
        db.run('INSERT INTO position_skills (tenant_id, position_id, skill_id, added_by, added_at) VALUES (?, ?, ?, ?, ?)',
          tenantId, input.positionId, skillId, principal, now);
      }
      insertStaffEmployee(db, tenantId, spaceId, input.positionId, input.employee, input.binding);
      if (deferAvailability === true) {
        writeStaffingHoldLatch(db, tenantId, staffingHoldIntent(principal, input.operationKey, input.employee.employeeId, input.employee.agentId));
      }
      db.bumpHome(tenantId, [unit.head_employee_id, input.employee.employeeId]);
      assertOrgInvariants(db, tenantId);
      return {
        unitId: unit.unit_id,
        positionId: input.positionId,
        employeeId: input.employee.employeeId,
        agentId: input.employee.agentId,
      };
    },
  );
}

export function addEmployeeToPosition(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  input: AddEmployeeToPositionInput,
): { unitId: string; positionId: string; employeeId: string; agentId: string } {
  text(input.positionId, 'position ID');
  const pos = getPosition(db, tenantId, input.positionId);
  assertAuthorizedOrgManager(db, tenantId, spaceId, principal, pos.unit_id);
  text(input.employee.employeeId, 'employee ID');
  text(input.employee.agentId, 'Agent ID');
  text(input.employee.name, 'employee name', 240);
  text(input.employee.profile, 'employee profile', 8192, true);
  requireOffice(
    input.deferAvailability === undefined || typeof input.deferAvailability === 'boolean',
    'INVALID_INPUT',
    'Invalid availability deferral option.',
  );
  const { deferAvailability, ...rest } = input;
  const intent = {
    kind: 'add_employee_to_position',
    ...rest,
    ...(deferAvailability === true ? { deferAvailability: true } : {}),
  };

  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    intent,
    () => {
      const position = getPosition(db, tenantId, input.positionId);
      const unit = getOrgUnit(db, tenantId, position.unit_id);
      requireOffice(input.expectedUnitRevision === undefined || unit.revision === input.expectedUnitRevision,
        'REVISION_CONFLICT', 'The unit changed after staffing was authorized.');
      requireOffice(input.expectedPositionRevision === undefined || position.revision === input.expectedPositionRevision,
        'REVISION_CONFLICT', 'The position changed after staffing was authorized.');
      insertStaffEmployee(db, tenantId, spaceId, position.position_id, input.employee, input.binding);
      if (deferAvailability === true) {
        writeStaffingHoldLatch(db, tenantId, staffingHoldIntent(principal, input.operationKey, input.employee.employeeId, input.employee.agentId));
      }
      db.bumpHome(tenantId, [unit.head_employee_id, input.employee.employeeId]);
      assertOrgInvariants(db, tenantId);
      return {
        unitId: unit.unit_id,
        positionId: position.position_id,
        employeeId: input.employee.employeeId,
        agentId: input.employee.agentId,
      };
    },
  );
}

export function readStaffingRegistration(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  input: ReadStaffingRegistrationInput,
): StaffingRegistrationRecord {
  const resolved = resolveStaffingRegistration(db, tenantId, spaceId, input);
  if (!resolved) {
    return {
      registered: false,
      held: false,
      published: false,
      receipt: null,
      employee: null,
      installation: null,
    };
  }
  const { receipt, employeeRow, held, published } = resolved;

  const positionRow = db.get<PositionRow>(
    'SELECT * FROM positions WHERE tenant_id = ? AND position_id = ?',
    tenantId,
    employeeRow.position_id,
  );
  requireOffice(positionRow, 'INVALID_ORGANIZATION', 'The registered employee position is unavailable.');
  const unitRow = db.get<OrgUnitRow>(
    'SELECT * FROM org_units WHERE tenant_id = ? AND unit_id = ?',
    tenantId,
    positionRow.unit_id,
  );
  requireOffice(unitRow, 'INVALID_ORGANIZATION', 'The registered employee org unit is unavailable.');
  const approvedApps = employeeApprovedApps(db, tenantId, employeeRow.employee_id, positionRow.position_id);

  const installationRow = db.get<InstallationRow & { revoked_at: number | null }>(
    `SELECT * FROM installations
     WHERE tenant_id = ? AND employee_id = ?
     ORDER BY (revoked_at IS NULL) DESC, revoked_at DESC, installation_id, incarnation_id
     LIMIT 1`,
    tenantId,
    employeeRow.employee_id,
  );

  const employee: StaffingRegistrationEmployee = {
    employeeId: employeeRow.employee_id,
    agentId: employeeRow.agent_id,
    active: employeeRow.active === 1 && positionRow.active === 1 && unitRow.active === 1,
    positionId: employeeRow.position_id,
    unitId: positionRow.unit_id,
    approvedApps,
  };
  const installation: StaffingRegistrationInstallation | null = installationRow
    ? {
        installationId: installationRow.installation_id,
        incarnationId: installationRow.incarnation_id,
        grantId: installationRow.grant_id,
        revoked: installationRow.revoked_at !== null,
      }
    : null;

  return {
    registered: true,
    held,
    published,
    receipt,
    employee,
    installation,
  };
}

export function holdStaffingRegistration(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  input: HoldStaffingRegistrationInput,
): HoldStaffingRegistrationResult {
  const resolved = resolveStaffingRegistration(db, tenantId, spaceId, input);
  if (!resolved) {
    return { registered: false, held: false, published: false };
  }
  if (resolved.published) {
    return { registered: true, held: false, published: true };
  }
  if (resolved.held) {
    return { registered: true, held: true, published: false };
  }

  writeStaffingHoldLatch(db, tenantId, resolved.holdIntent);
  db.run(
    `UPDATE worker_registrations SET state = 'invalid', healthy = 0
     WHERE state IN ('opening', 'ready') AND binding_id IN (
       SELECT binding_id FROM worker_launches WHERE tenant_id = ? AND employee_id = ?
     )`,
    tenantId,
    resolved.employeeRow.employee_id,
  );
  const positionRow = db.get<Pick<PositionRow, 'unit_id'>>(
    'SELECT unit_id FROM positions WHERE tenant_id = ? AND position_id = ?',
    tenantId,
    resolved.employeeRow.position_id,
  );
  const unitRow = positionRow
    ? db.get<Pick<OrgUnitRow, 'parent_id' | 'head_employee_id'>>(
        'SELECT parent_id, head_employee_id FROM org_units WHERE tenant_id = ? AND unit_id = ?',
        tenantId,
        positionRow.unit_id,
      )
    : undefined;
  db.bumpHome(tenantId, homeBumpRecipientsForUnit(db, tenantId, resolved.employeeRow.employee_id, unitRow));
  return { registered: true, held: true, published: false };
}

export function publishStaffingRegistration(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  input: PublishStaffingRegistrationInput,
): PublishStaffingRegistrationResult {
  const resolved = resolveStaffingRegistration(db, tenantId, spaceId, input);
  text(input.unitId, 'unit ID');
  text(input.positionId, 'position ID');
  const expectedApps = normalizeExpectedApprovedApps(input.approvedApps);
  requireOffice(Boolean(input.binding) && typeof input.binding === 'object' && !Array.isArray(input.binding),
    'INVALID_INPUT', 'A current Office installation binding is required.');
  for (const field of [
    input.binding.tenantId,
    input.binding.employeeId,
    input.binding.agentId,
    input.binding.installationId,
    input.binding.incarnationId,
    input.binding.grantId,
  ]) {
    text(field, 'installation binding');
  }
  requireOffice(
    input.binding.tenantId === tenantId &&
      input.binding.employeeId === input.employeeId &&
      input.binding.agentId === input.agentId &&
      input.binding.installationId === 'office',
    'INVALID_INPUT',
    'The Office binding does not match this staffing registration.',
  );
  requireOffice(resolved, 'NOT_FOUND', 'The original staffing registration receipt is unavailable.');

  const normalizedBinding = {
    tenantId: input.binding.tenantId,
    employeeId: input.binding.employeeId,
    agentId: input.binding.agentId,
    installationId: input.binding.installationId,
    incarnationId: input.binding.incarnationId,
    grantId: input.binding.grantId,
  };
  const publishIntent = {
    kind: 'publish_staffing_registration',
    principal: resolved.principal,
    operationKey: input.operationKey,
    employeeId: input.employeeId,
    agentId: input.agentId,
    binding: normalizedBinding,
    unitId: input.unitId,
    positionId: input.positionId,
    approvedApps: expectedApps,
  };

  const saved = db.operation<PublishStoredPayload>(
    tenantId,
    STAFFING_PUBLISH_PRINCIPAL,
    resolved.employeeRow.employee_id,
    publishIntent,
    () => {
      requireOffice(resolved.held, 'CONFLICT', 'An active staffing availability hold is required before publishing.');
      requireOffice(resolved.employeeRow.active === 1, 'CONFLICT', 'The registered employee is no longer active.');
      const positionRow = db.get<PositionRow>(
        'SELECT * FROM positions WHERE tenant_id = ? AND position_id = ?',
        tenantId,
        input.positionId,
      );
      const unitRow = db.get<OrgUnitRow>(
        'SELECT * FROM org_units WHERE tenant_id = ? AND unit_id = ?',
        tenantId,
        input.unitId,
      );
      requireOffice(
        positionRow && positionRow.active === 1 && unitRow && unitRow.active === 1,
        'CONFLICT',
        'The target unit or position is no longer active.',
      );
      requireOffice(
        resolved.receipt.unitId === input.unitId &&
          resolved.receipt.positionId === input.positionId &&
          resolved.employeeRow.position_id === input.positionId &&
          positionRow.unit_id === input.unitId,
        'CONFLICT',
        'The registered employee assignment no longer matches the target unit and position.',
      );

      const currentApps = employeeApprovedApps(db, tenantId, resolved.employeeRow.employee_id, positionRow.position_id);
      requireOffice(
        currentApps.length === expectedApps.length && currentApps.every((appId, index) => appId === expectedApps[index]),
        'CONFLICT',
        'The approved applications for this position no longer match the staffing allocation.',
      );

      const physical = db.physicalInstallation(tenantId, resolved.employeeRow.employee_id);
      requireOffice(
        physical &&
          physical.installation_id === normalizedBinding.installationId &&
          physical.incarnation_id === normalizedBinding.incarnationId &&
          physical.grant_id === normalizedBinding.grantId,
        'INSTALLATION_UNAVAILABLE',
        'The current Office installation binding does not match the staffing publication.',
      );

      db.run(
        `DELETE FROM operation_receipts
         WHERE tenant_id = ? AND principal = ? AND operation_key = ?`,
        tenantId,
        STAFFING_HOLD_PRINCIPAL,
        resolved.employeeRow.employee_id,
      );
      db.bumpHome(tenantId, homeBumpRecipientsForUnit(db, tenantId, resolved.employeeRow.employee_id, unitRow));
      const initial = unitRow.head_employee_id===input.employeeId && unitRow.parent_id!==null &&
        !unitRow.system_role && unitRow.charter_version===1;
      if (initial) {
        const chief=db.chief(tenantId);
        db.bumpHome(tenantId,[chief.employee_id]);
        if (db.installation(tenantId,chief.employee_id)) db.enqueue(tenantId,chief.employee_id,'unit_published',unitRow.unit_id);
      }
      return {
        ...(initial && {firstCharter:1}),
        principal: resolved.principal,
        operationKey: input.operationKey,
        unitId: unitRow.unit_id,
        positionId: positionRow.position_id,
        employeeId: resolved.employeeRow.employee_id,
        agentId: resolved.employeeRow.agent_id,
        published: true,
      };
    },
  );

  return {
    unitId: saved.unitId,
    positionId: saved.positionId,
    employeeId: saved.employeeId,
    agentId: saved.agentId,
    published: true,
  };
}

export function setUnitHead(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  input: SetUnitHeadInput,
): { unitId: string; headEmployeeId: string; revision: number } {
  text(input.unitId, 'unit ID');
  text(input.headEmployeeId, 'head employee ID');
  requireOffice(
    Number.isSafeInteger(input.expectedUnitRevision) && input.expectedUnitRevision > 0,
    'INVALID_INPUT',
    'A current org unit revision is required.',
  );
  const unit = getOrgUnit(db, tenantId, input.unitId);
  if (unit.parent_id === null) {
    requireOffice(principal === HUMAN && getCompanyHead(db, tenantId).space_id === spaceId, 'FORBIDDEN', 'Only Owner can change company head.');
  } else {
    const parent = getOrgUnit(db, tenantId, unit.parent_id);
    assertAuthorizedOrgManager(db, tenantId, spaceId, principal, parent.unit_id);
  }

  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    { kind: 'set_unit_head', ...input },
    () => {
      const current = getOrgUnit(db, tenantId, input.unitId);
      requireOffice(current.revision === input.expectedUnitRevision, 'REVISION_CONFLICT', '组织单元已更新，请重新核对。');
      db.employee(tenantId, input.headEmployeeId);
      if (current.head_employee_id === input.headEmployeeId) {
        return { unitId: current.unit_id, headEmployeeId: current.head_employee_id, revision: current.revision };
      }
      const nextRevision = current.revision + 1;
      db.run(
        'UPDATE org_units SET head_employee_id = ?, revision = ?, updated_at = ? WHERE tenant_id = ? AND unit_id = ?',
        input.headEmployeeId,
        nextRevision,
        db.now(),
        tenantId,
        current.unit_id,
      );
      const affected = new Set([
        ...unitEmployeesAffectedByUnitChange(db, tenantId, current.unit_id),
        current.head_employee_id,
        input.headEmployeeId,
      ]);
      db.bumpMyRole(tenantId, affected);
      assertOrgInvariants(db, tenantId);
      return { unitId: current.unit_id, headEmployeeId: input.headEmployeeId, revision: nextRevision };
    },
  );
}

export interface OrganizationDetail {
  target: EntityRef;
  name: string;
  body: string;
  charterBody?: string;
  revision: number;
  canEdit: boolean;
  canOpenDm: boolean;
  unitId?: string;
  positionId?: string;
  roleKindCode?: PresetRoleKindCode | null;
}

export function organizationDetail(db: OfficeDb, actor: EmployeeRow, target: EntityRef): OrganizationDetail {
  const tenantId = actor.tenant_id;
  if (target.entity_type === 'org_unit' || target.entity_type === 'department') {
    const unit = getOrgUnit(db, tenantId, target.id);
    const charter = db.get<{ body: string }>(
      'SELECT body FROM org_unit_charter_versions WHERE tenant_id = ? AND unit_id = ? AND version = ?',
      tenantId,
      unit.unit_id,
      unit.charter_version,
    );
    const canEdit = unit.head_employee_id === actor.employee_id || isCompanyHead(db, actor);
    return {
      target,
      name: unit.name,
      body: unit.overview,
      ...(charter ? { charterBody: charter.body } : {}),
      revision: unit.revision,
      canEdit,
      canOpenDm: false,
      unitId: unit.unit_id,
    };
  }
  if (target.entity_type === 'position') {
    const pos = getPosition(db, tenantId, target.id);
    const unit = getOrgUnit(db, tenantId, pos.unit_id);
    const rk = getRoleKind(db, tenantId, pos.role_kind_id);
    const brief = db.get<{ brief: string }>(
      'SELECT brief FROM position_brief_versions WHERE tenant_id = ? AND position_id = ? AND version = ?',
      tenantId,
      pos.position_id,
      pos.brief_version,
    );
    return {
      target,
      name: pos.name,
      body: brief?.brief ?? '',
      revision: pos.revision,
      canEdit: actor.active === 1 && (unit.head_employee_id === actor.employee_id || isCompanyHead(db, actor)),
      canOpenDm: false,
      unitId: unit.unit_id,
      positionId: pos.position_id,
      roleKindCode: rk.code,
    };
  }
  requireOffice(target.entity_type === 'employee', 'NOT_FOUND', 'The requested object is unavailable.');
  const ctx = getEmployeeContext(db, tenantId, target.id);
  const canEdit =
    actor.employee_id === ctx.employee.employee_id ||
    ctx.unit.head_employee_id === actor.employee_id ||
    isCompanyHead(db, actor);
  return {
    target,
    name: ctx.employee.name,
    body: ctx.employee.profile,
    revision: ctx.employee.revision,
    canEdit,
    canOpenDm: ctx.employee.employee_id !== actor.employee_id,
    unitId: ctx.unit.unit_id,
    positionId: ctx.position.position_id,
    roleKindCode: ctx.roleKind.code,
  };
}

function writeOrganizationText(db: OfficeDb, tenantId: string, target: EntityRef, revision: number, old: string, body: string) {
  if (body === old) return { revision };
  if (target.entity_type === 'org_unit' || target.entity_type === 'department') {
    const unit = getOrgUnit(db, tenantId, target.id);
    db.run(
      'UPDATE org_units SET overview = ?, revision = revision + 1, updated_at = ? WHERE tenant_id = ? AND unit_id = ?',
      body,
      db.now(),
      tenantId,
      target.id,
    );
    if (unit.parent_id === null) {
      db.run('UPDATE tenants SET overview = ?, revision = revision + 1 WHERE tenant_id = ?', body, tenantId);
      db.bumpMyRole(
        tenantId,
        db.all<{ employee_id: string }>('SELECT employee_id FROM employees WHERE tenant_id = ? AND active = 1', tenantId).map(r => r.employee_id),
      );
    } else {
      db.bumpHome(tenantId, unitEmployeesAffectedByUnitChange(db, tenantId, target.id));
    }
  } else {
    db.run('UPDATE employees SET profile = ?, revision = revision + 1 WHERE tenant_id = ? AND employee_id = ?', body, tenantId, target.id);
    db.bumpHome(
      tenantId,
      db.all<{ employee_id: string }>('SELECT employee_id FROM employees WHERE tenant_id = ? AND active = 1', tenantId).map(r => r.employee_id),
    );
  }
  return { revision: revision + 1 };
}

export function editOrganization(
  db: OfficeDb,
  actor: EmployeeRow,
  target: EntityRef,
  revision: number,
  input: { oldText: string; newText: string; operationKey: string },
): { revision: number } {
  text(input.oldText, 'old text', 8192, true);
  text(input.newText, 'new text', 8192, true);
  requireOffice(
    target.entity_type === 'org_unit' || target.entity_type === 'department' || target.entity_type === 'position' || target.entity_type === 'employee',
    'NOT_FOUND',
    'The requested object is unavailable.',
  );
  const current = organizationDetail(db, actor, target);
  requireOffice(
    current.canEdit,
    'FORBIDDEN',
    target.entity_type === 'position'
      ? 'Only an authorized unit head or Owner may perform this change.'
      : 'The profile or overview is not writable by this employee.',
  );
  const principal = employeePrincipal(actor.employee_id);
  if (target.entity_type === 'position') {
    requireOffice(Number.isSafeInteger(revision) && revision > 0, 'INVALID_INPUT', 'A current position revision is required.');
    assertAuthorizedOrgManager(db, actor.tenant_id, actor.space_id, principal, current.unitId);
  }
  const result = db.operation(
    actor.tenant_id,
    principal,
    input.operationKey,
    { kind: 'edit_organization', target, revision, oldText: input.oldText, newText: input.newText },
    () => {
      requireOffice(
        current.revision === revision,
        'REVISION_CONFLICT',
        target.entity_type === 'position'
          ? '岗位说明已更新，请重新核对。'
          : 'Inspect the latest profile or overview and try again.',
      );
      const first = current.body.indexOf(input.oldText);
      const unique = input.oldText === '' ? current.body === '' : first >= 0 && current.body.indexOf(input.oldText, first + 1) === -1;
      requireOffice(unique, 'EDIT_MATCH_NOT_UNIQUE', 'Select one exact occurrence in the current text.');
      const body = current.body.slice(0, first) + input.newText + current.body.slice(first + input.oldText.length);
      if (target.entity_type === 'position') {
        return applyPositionBriefPublish(db, actor.tenant_id, principal, target.id, revision, body);
      }
      text(body, 'edited text', 8192, true);
      return writeOrganizationText(db, actor.tenant_id, target, revision, current.body, body);
    },
  );
  return { revision: result.revision };
}

export function editOwnerOrganizationText(db: OfficeDb, tenantId: string, spaceId: string, input: EditOrganizationTextInput) {
  const { operationKey, expectedRevision, target, text: body } = input;
  requireOffice(target && (target.entity_type === 'org_unit' || target.entity_type === 'employee'), 'INVALID_INPUT', 'Choose an org unit or employee.');
  text(target.id, 'organization resource ID');
  text(body, 'edited text', 8192, true);
  requireOffice(Number.isSafeInteger(expectedRevision) && expectedRevision > 0, 'INVALID_INPUT', 'A current organization revision is required.');
  requireOffice(db.chief(tenantId).space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');
  const { entity_type, id } = target;
  return db.operation(
    tenantId,
    HUMAN,
    operationKey,
    { kind: 'edit_owner_organization_text', target: { entity_type, id }, expectedRevision, body },
    () => {
      const current = entity_type === 'org_unit' ? getOrgUnit(db, tenantId, id) : db.employee(tenantId, id);
      requireOffice(current.revision === expectedRevision, 'REVISION_CONFLICT', '资料已更新，请重新读取再编辑。');
      return writeOrganizationText(db, tenantId, target, expectedRevision, 'overview' in current ? current.overview : current.profile, body);
    },
  );
}

export function renameOrganization(db: OfficeDb, tenantId: string, spaceId: string, input: RenameOrganizationInput) {
  const { operationKey, expectedRevision, target, name } = input;
  requireOffice(
    target && (target.entity_type === 'org_unit' || target.entity_type === 'employee' || target.entity_type === 'position'),
    'INVALID_INPUT',
    'Choose an org unit, position, or employee.',
  );
  text(target.id, 'organization resource ID');
  requireOffice(
    typeof name === 'string' && !/[\u0000-\u001f\u007f]/.test(name) && Buffer.from(name).toString('utf8') === name,
    'INVALID_INPUT',
    'Choose a valid display name.',
  );
  const next = name.trim();
  text(next, 'display name', 200);
  requireOffice(Number.isSafeInteger(expectedRevision) && expectedRevision > 0, 'INVALID_INPUT', 'A current organization revision is required.');
  requireOffice(db.chief(tenantId).space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');
  const { entity_type, id } = target;
  return db.operation(
    tenantId,
    HUMAN,
    operationKey,
    { kind: 'rename_organization', target: { entity_type, id }, expectedRevision, name: next },
    () => {
      const current =
        entity_type === 'org_unit'
          ? getOrgUnit(db, tenantId, id)
          : entity_type === 'position'
            ? getPosition(db, tenantId, id)
            : db.employee(tenantId, id);
      requireOffice(current.revision === expectedRevision, 'REVISION_CONFLICT', '资料已更新，请重新读取再编辑。');
      if (current.name === next) return { revision: expectedRevision };
      const now = db.now();
      if (entity_type === 'org_unit') {
        const unit = current as OrgUnitRow;
        requireOffice(unit.parent_id === null, 'FORBIDDEN', 'Submit a charter proposal to rename an organizational unit.');
        db.run('UPDATE org_units SET name = ?, revision = revision + 1, updated_at = ? WHERE tenant_id = ? AND unit_id = ?', next, now, tenantId, id);
        db.run('UPDATE tenants SET name = ?, revision = revision + 1 WHERE tenant_id = ?', next, tenantId);
        db.bumpMyRole(
          tenantId,
          db.all<{ employee_id: string }>('SELECT employee_id FROM employees WHERE tenant_id = ? AND active = 1', tenantId).map(r => r.employee_id),
        );
      } else if (entity_type === 'position') {
        db.run('UPDATE positions SET name = ?, revision = revision + 1, updated_at = ? WHERE tenant_id = ? AND position_id = ?', next, now, tenantId, id);
        const holders = db
          .all<{ employee_id: string }>('SELECT employee_id FROM employees WHERE tenant_id = ? AND position_id = ? AND active = 1', tenantId, id)
          .map(r => r.employee_id);
        db.bumpMyRole(tenantId, holders);
      } else {
        db.run('UPDATE employees SET name = ?, revision = revision + 1 WHERE tenant_id = ? AND employee_id = ?', next, tenantId, id);
        db.bumpMyRole(tenantId, employeesReportingTo(db, tenantId, id));
        db.bumpHome(
          tenantId,
          db.all<{ employee_id: string }>('SELECT employee_id FROM employees WHERE tenant_id = ? AND active = 1', tenantId).map(r => r.employee_id),
        );
      }
      return { revision: expectedRevision + 1 };
    },
  );
}
