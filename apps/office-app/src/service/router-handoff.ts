import { randomUUID } from 'node:crypto';
import { refreshApprovalAssignments } from './app-requests.js';
import { refreshCharterAssignments } from './charters.js';
import type {
  ApplyUnitHandoffInput,
  CancelUnitHandoffInput,
  EntityRef,
  InitiateUnitHandoffInput,
  OfficeUnitHandoff,
  TaskStatus,
  UnitHandoffDuty,
  UnitHandoffReadiness,
  UnitHandoffState,
  UnitHandoffTaskRef,
} from '../contracts.js';
import { HUMAN, iso, requireOffice, text, type OfficeDb } from './database.js';
import { tOffice } from '../i18n/index.js';
import {
  assertOrgInvariants,
  canManageOrgUnit,
  getCompanyHead,
  getOrgUnit,
  isCompanyHead,
  type OrgUnitRow,
} from './organization.js';

interface UnitHandoffRow {
  tenant_id: string;
  handoff_id: string;
  change_key: string;
  unit_id: string;
  outgoing_employee_id: string;
  incoming_employee_id: string;
  initiated_by: string;
  state: UnitHandoffState;
  revision: number;
  created_at: number;
  updated_at: number;
  applied_at: number | null;
}

interface JoinedHandoffTaskRow {
  task_id: string;
  duty: UnitHandoffDuty;
  required: 0 | 1;
  assignee_id: string;
  reviewer_kind: 'employee' | 'human';
  reviewer_id: string | null;
  status: TaskStatus;
  revision: number;
  req_version: number;
  latest_submission_id: string | null;
  latest_submitter_id: string | null;
  latest_submission_req_version: number | null;
}

const unavailable = 'The requested handoff is unavailable.';

function assertAuthorizedHandoffPrincipal(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  unit: OrgUnitRow,
): void {
  const companyHead = getCompanyHead(db, tenantId);
  requireOffice(companyHead.space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');
  if (unit.parent_id === null) {
    requireOffice(principal === HUMAN, 'FORBIDDEN', 'Only Human Owner may initiate or apply a root unit handoff.');
    return;
  }
  if (principal === HUMAN) return;
  requireOffice(principal.startsWith('employee:'), 'FORBIDDEN', 'Unauthorized principal.');
  const actorId = principal.slice('employee:'.length);
  const actor = db.employee(tenantId, actorId);
  requireOffice(actor.space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');
  if (isCompanyHead(db, actor) || canManageOrgUnit(db, actor, unit.parent_id)) return;
  requireOffice(
    false,
    'FORBIDDEN',
    'Only the company head, parent unit head, or Human Owner may manage this unit handoff.',
  );
}

function queryJoinedHandoffTasks(db: OfficeDb, tenantId: string, handoffId: string): JoinedHandoffTaskRow[] {
  return db.all<JoinedHandoffTaskRow>(
    `SELECT uht.task_id, uht.duty, uht.required, t.assignee_id, t.reviewer_kind, t.reviewer_id,
       t.status, t.revision, t.req_version, t.latest_submission_id,
       s.submitter_id AS latest_submitter_id, s.req_version AS latest_submission_req_version
     FROM unit_handoff_tasks uht
     JOIN tasks t ON t.tenant_id = uht.tenant_id AND t.task_id = uht.task_id
     LEFT JOIN submissions s ON s.tenant_id = t.tenant_id AND s.submission_id = t.latest_submission_id
     WHERE uht.tenant_id = ? AND uht.handoff_id = ?
     ORDER BY CASE uht.duty WHEN 'outgoing' THEN 0 WHEN 'incoming' THEN 1 ELSE 2 END, uht.task_id`,
    tenantId,
    handoffId,
  );
}

function evaluateHandoffReadiness(
  db: OfficeDb,
  row: UnitHandoffRow,
  tasks: readonly JoinedHandoffTaskRow[],
): { hasRequiredOutgoing: boolean; hasRequiredIncoming: boolean; readiness: UnitHandoffReadiness } {
  const unit = db.get<OrgUnitRow>('SELECT * FROM org_units WHERE tenant_id = ? AND unit_id = ? AND active = 1', row.tenant_id, row.unit_id);
  const unitHeadMatchesOutgoing = Boolean(unit && unit.head_employee_id === row.outgoing_employee_id);
  const incomingEmp = db.get<{ active: 0 | 1 }>(
    'SELECT active FROM employees WHERE tenant_id = ? AND employee_id = ?',
    row.tenant_id,
    row.incoming_employee_id,
  );
  const incomingActive = incomingEmp?.active === 1;
  const incomingHasOfficeInstallation = incomingActive && Boolean(db.installation(row.tenant_id, row.incoming_employee_id));

  const requiredTasks = tasks.filter(t => t.required === 1);
  const hasRequiredOutgoing = requiredTasks.some(t => t.duty === 'outgoing');
  const hasRequiredIncoming = requiredTasks.some(t => t.duty === 'incoming');
  const unacceptedRequiredTaskIds: string[] = [];
  const mismatchedRequiredTaskIds: string[] = [];

  for (const t of requiredTasks) {
    const expectedAssignee =
      t.duty === 'outgoing' ? row.outgoing_employee_id : t.duty === 'incoming' ? row.incoming_employee_id : null;
    if (t.status !== 'accepted') {
      unacceptedRequiredTaskIds.push(t.task_id);
    }
    const assigneeMatches = expectedAssignee === null || t.assignee_id === expectedAssignee;
    const reviewerValid = t.reviewer_kind === 'employee' && t.reviewer_id !== null && t.reviewer_id !== t.assignee_id;
    const submissionMatches = t.latest_submission_id === null ? t.status !== 'accepted' :
      t.latest_submitter_id === expectedAssignee && t.latest_submission_req_version === t.req_version;
    if (!assigneeMatches || !reviewerValid || !submissionMatches) {
      mismatchedRequiredTaskIds.push(t.task_id);
    }
  }

  const readyToApply =
    row.state === 'preparing' &&
    unitHeadMatchesOutgoing &&
    incomingActive &&
    incomingHasOfficeInstallation &&
    hasRequiredOutgoing &&
    hasRequiredIncoming &&
    unacceptedRequiredTaskIds.length === 0 &&
    mismatchedRequiredTaskIds.length === 0;

  return {
    hasRequiredOutgoing,
    hasRequiredIncoming,
    readiness: {
      readyToApply,
      unitHeadMatchesOutgoing,
      incomingActive,
      incomingHasOfficeInstallation,
      unacceptedRequiredTaskIds,
      mismatchedRequiredTaskIds,
    },
  };
}

function hydrateUnitHandoff(db: OfficeDb, row: UnitHandoffRow): OfficeUnitHandoff {
  const joinedTasks = queryJoinedHandoffTasks(db, row.tenant_id, row.handoff_id);
  const tasks = joinedTasks.map(
    (task): UnitHandoffTaskRef => ({
      taskId: task.task_id,
      duty: task.duty,
      required: task.required === 1,
      assigneeId: task.assignee_id,
      reviewerId: task.reviewer_id ?? '',
      status: task.status,
      revision: task.revision,
    }),
  );
  const { readiness } = evaluateHandoffReadiness(db, row, joinedTasks);

  return {
    handoffId: row.handoff_id,
    unitId: row.unit_id,
    outgoingEmployeeId: row.outgoing_employee_id,
    incomingEmployeeId: row.incoming_employee_id,
    initiatedBy: row.initiated_by,
    state: row.state,
    revision: row.revision,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    appliedAt: row.applied_at !== null ? iso(row.applied_at) : null,
    tasks,
    readiness,
  };
}

export function isRequiredUnitHandoffTask(db: OfficeDb, tenantId: string, taskId: string): boolean {
  text(tenantId, 'company ID');
  text(taskId, 'task ID');
  return Boolean(
    db.get(
      `SELECT 1 FROM unit_handoff_tasks uht
       JOIN unit_handoffs h ON h.tenant_id = uht.tenant_id AND h.handoff_id = uht.handoff_id
       WHERE uht.tenant_id = ? AND uht.task_id = ? AND uht.required = 1 AND h.state = 'preparing'
       LIMIT 1`,
      tenantId,
      taskId,
    ),
  );
}

export function readUnitHandoff(db: OfficeDb, tenantId: string, handoffId: string): OfficeUnitHandoff {
  text(tenantId, 'company ID');
  text(handoffId, 'handoff ID');
  const row = db.get<UnitHandoffRow>('SELECT * FROM unit_handoffs WHERE tenant_id = ? AND handoff_id = ?', tenantId, handoffId);
  requireOffice(row, 'NOT_FOUND', unavailable);
  return hydrateUnitHandoff(db, row);
}

export function listUnitHandoffs(db: OfficeDb, tenantId: string, unitId?: string): OfficeUnitHandoff[] {
  text(tenantId, 'company ID');
  if (unitId !== undefined) text(unitId, 'unit ID');
  const rows =
    unitId !== undefined
      ? db.all<UnitHandoffRow>(
          'SELECT * FROM unit_handoffs WHERE tenant_id = ? AND unit_id = ? ORDER BY created_at DESC, handoff_id',
          tenantId,
          unitId,
        )
      : db.all<UnitHandoffRow>(
          'SELECT * FROM unit_handoffs WHERE tenant_id = ? ORDER BY created_at DESC, handoff_id',
          tenantId,
        );
  return rows.map(row => hydrateUnitHandoff(db, row));
}

function createHandoffTask(
  db: OfficeDb,
  params: {
    tenantId: string;
    handoffId: string;
    duty: UnitHandoffDuty;
    required: boolean;
    assigneeId: string;
    reviewerId: string;
    title: string;
    brief: string;
    reason: string | null;
    links: readonly EntityRef[];
    now: number;
  },
): void {
  const { tenantId, handoffId, duty, required, assigneeId, reviewerId, title, brief, reason, links, now } = params;
  requireOffice(assigneeId !== reviewerId, 'INVALID_ORGANIZATION', 'Handoff task assignee and reviewer must be distinct.');
  const taskId = randomUUID();
  db.run(
    `INSERT INTO tasks (
       tenant_id, task_id, parent_id, title, assignee_id, reviewer_kind, reviewer_id,
       status, revision, req_version, latest_submission_id, due_at, origin_message_id,
       internal_only, cleanup_status, held, created_at, updated_at
     ) VALUES (?, ?, NULL, ?, ?, 'employee', ?, 'assigned', 1, 1, NULL, NULL, NULL, 1, NULL, 0, ?, ?)`,
    tenantId,
    taskId,
    title,
    assigneeId,
    reviewerId,
    now,
    now,
  );
  db.run(
    `INSERT INTO requirements (tenant_id, task_id, req_version, author_id, brief, reason, links, created_at)
     VALUES (?, ?, 1, ?, ?, ?, ?, ?)`,
    tenantId,
    taskId,
    reviewerId,
    brief,
    reason,
    JSON.stringify(links),
    now,
  );
  db.run(
    'INSERT INTO unit_handoff_tasks (tenant_id, handoff_id, task_id, duty, required) VALUES (?, ?, ?, ?, ?)',
    tenantId,
    handoffId,
    taskId,
    duty,
    required ? 1 : 0,
  );
}

export function enqueuePendingHandoffTasks(db: OfficeDb, tenantId: string, employeeId: string, grantId: string): void {
  const pending = db.all<{ task_id: string }>(
    `SELECT t.task_id FROM unit_handoffs h
     JOIN unit_handoff_tasks duty USING (tenant_id, handoff_id)
     JOIN tasks t USING (tenant_id, task_id)
     WHERE h.tenant_id = ? AND h.state = 'preparing' AND t.held = 0 AND
       ((t.assignee_id = ? AND t.status IN ('assigned', 'revision_requested')) OR
        (t.reviewer_kind = 'employee' AND t.reviewer_id = ? AND t.status = 'pending_review')) AND
       NOT EXISTS (SELECT 1 FROM outbox o WHERE o.tenant_id = h.tenant_id AND o.employee_id = ?
         AND o.grant_id = ? AND o.subject_type = 'task' AND o.subject_id = t.task_id)
     ORDER BY t.task_id`,
    tenantId, employeeId, employeeId, employeeId, grantId,
  );
  for (const { task_id } of pending) db.enqueue(tenantId, employeeId, 'task', task_id);
}

export function initiateUnitHandoff(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  input: InitiateUnitHandoffInput,
): OfficeUnitHandoff {
  text(tenantId, 'company ID');
  text(spaceId, 'Host space');
  text(input.unitId, 'unit ID');
  text(input.incomingEmployeeId, 'incoming head employee ID');
  if (input.handoffId !== undefined) text(input.handoffId, 'handoff ID');
  if (input.reason !== undefined) text(input.reason, 'handoff reason', 4096, true);
  requireOffice(
    Number.isSafeInteger(input.expectedUnitRevision) && input.expectedUnitRevision > 0,
    'INVALID_INPUT',
    'A current org unit revision is required.',
  );
  if (input.coordinationEmployeeIds !== undefined) {
    requireOffice(Array.isArray(input.coordinationEmployeeIds), 'INVALID_INPUT', 'coordinationEmployeeIds must be an array.');
    for (const id of input.coordinationEmployeeIds) text(id, 'coordination employee ID');
  }

  const initialUnit = getOrgUnit(db, tenantId, input.unitId);
  assertAuthorizedHandoffPrincipal(db, tenantId, spaceId, principal, initialUnit);

  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    {
      kind: 'initiate_unit_handoff',
      unitId: input.unitId,
      incomingEmployeeId: input.incomingEmployeeId,
      expectedUnitRevision: input.expectedUnitRevision,
      ...(input.handoffId !== undefined ? { handoffId: input.handoffId } : {}),
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
      ...(input.coordinationEmployeeIds !== undefined
        ? { coordinationEmployeeIds: [...new Set(input.coordinationEmployeeIds)].sort() }
        : {}),
    },
    () => {
      const unit = getOrgUnit(db, tenantId, input.unitId);
      assertAuthorizedHandoffPrincipal(db, tenantId, spaceId, principal, unit);
      requireOffice(unit.revision === input.expectedUnitRevision, 'REVISION_CONFLICT', tOffice('handoff.unitUpdated'), { messageKey: 'handoff.unitUpdated' });

      const outgoing = db.employee(tenantId, unit.head_employee_id);
      const incoming = db.employee(tenantId, input.incomingEmployeeId);
      requireOffice(outgoing.space_id === spaceId && incoming.space_id === spaceId, 'NOT_FOUND', 'The employee is unavailable.');
      requireOffice(incoming.employee_id !== outgoing.employee_id, 'CONFLICT', tOffice('handoff.sameHead'), { messageKey: 'handoff.sameHead' });

      requireOffice(
        !db.get("SELECT 1 FROM unit_handoffs WHERE tenant_id = ? AND unit_id = ? AND state = 'preparing'", tenantId, unit.unit_id),
        'CONFLICT',
        tOffice('handoff.alreadyPreparing'),
        { messageKey: 'handoff.alreadyPreparing' },
      );
      requireOffice(
        !db.get('SELECT 1 FROM unit_handoffs WHERE tenant_id = ? AND change_key = ?', tenantId, input.operationKey),
        'OPERATION_KEY_CONFLICT',
        'That operation key belongs to a different handoff.',
      );

      const handoffId = input.handoffId ?? randomUUID();
      requireOffice(
        !db.get('SELECT 1 FROM unit_handoffs WHERE tenant_id = ? AND handoff_id = ?', tenantId, handoffId),
        'CONFLICT',
        'That handoff ID already exists.',
      );

      const openTasks = db.all<{ task_id: string; title: string; status: TaskStatus }>(
        `SELECT DISTINCT t.task_id, t.title, t.status
         FROM tasks t
         WHERE t.tenant_id = ?
           AND t.status NOT IN ('accepted', 'cancelled')
           AND (
             t.assignee_id = ?
             OR (t.reviewer_kind = 'employee' AND t.reviewer_id = ?)
             OR EXISTS (
               SELECT 1 FROM employees e
               JOIN positions p ON p.tenant_id = e.tenant_id AND p.position_id = e.position_id
               WHERE e.tenant_id = t.tenant_id AND p.tenant_id = t.tenant_id
                 AND e.active = 1 AND p.active = 1 AND p.unit_id = ?
                 AND (t.assignee_id = e.employee_id OR (t.reviewer_kind = 'employee' AND t.reviewer_id = e.employee_id))
             )
           )
         ORDER BY t.updated_at DESC, t.task_id`,
        tenantId,
        outgoing.employee_id,
        outgoing.employee_id,
        unit.unit_id,
      );

      const links: EntityRef[] = [
        { entity_type: 'org_unit', id: unit.unit_id },
        { entity_type: 'employee', id: outgoing.employee_id },
        { entity_type: 'employee', id: incoming.employee_id },
      ];
      for (const openTask of openTasks) {
        if (links.length >= 32) break;
        links.push({ entity_type: 'task', id: openTask.task_id });
      }

      const now = db.now();
      db.run(
        `INSERT INTO unit_handoffs (
           tenant_id, handoff_id, change_key, unit_id, outgoing_employee_id, incoming_employee_id,
           initiated_by, state, revision, created_at, updated_at, applied_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'preparing', 1, ?, ?, NULL)`,
        tenantId,
        handoffId,
        input.operationKey,
        unit.unit_id,
        outgoing.employee_id,
        incoming.employee_id,
        principal,
        now,
        now,
      );

      const parentHeadId = unit.parent_id ? getOrgUnit(db, tenantId, unit.parent_id).head_employee_id : null;
      const reason = input.reason && input.reason.trim().length > 0 ? input.reason.trim() : null;
      const openSummary =
        openTasks.length > 0
          ? tOffice('handoff.openSummary', {
              count: openTasks.length,
              items: openTasks.slice(0, 5).map(t => `${t.title}(${t.status})`).join(tOffice('tasks.listSeparator')),
            })
          : tOffice('handoff.noOpenSummary');

      const outgoingReviewer = parentHeadId && parentHeadId !== outgoing.employee_id ? parentHeadId : incoming.employee_id;
      const incomingReviewer = parentHeadId && parentHeadId !== incoming.employee_id ? parentHeadId : outgoing.employee_id;

      createHandoffTask(db, {
        tenantId,
        handoffId,
        duty: 'outgoing',
        required: true,
        assigneeId: outgoing.employee_id,
        reviewerId: outgoingReviewer,
        title: tOffice('handoff.outgoingTitle', { unit: unit.name, outgoing: outgoing.name, incoming: incoming.name }),
        brief: tOffice('handoff.outgoingBrief', { unit: unit.name, summary: openSummary }),
        reason,
        links,
        now,
      });

      createHandoffTask(db, {
        tenantId,
        handoffId,
        duty: 'incoming',
        required: true,
        assigneeId: incoming.employee_id,
        reviewerId: incomingReviewer,
        title: tOffice('handoff.incomingTitle', { unit: unit.name, outgoing: outgoing.name, incoming: incoming.name }),
        brief: tOffice('handoff.incomingBrief', { unit: unit.name, summary: openSummary }),
        reason,
        links,
        now,
      });

      const coordIds = [
        ...new Set((input.coordinationEmployeeIds ?? []).filter(id => id !== outgoing.employee_id && id !== incoming.employee_id)),
      ];
      for (const coordId of coordIds) {
        const coordEmp = db.employee(tenantId, coordId);
        requireOffice(coordEmp.space_id === spaceId, 'NOT_FOUND', 'The coordination employee is unavailable.');
        const coordReviewer = [parentHeadId, outgoing.employee_id, incoming.employee_id].find(
          candidate => candidate !== null && candidate !== coordId,
        )!;
        createHandoffTask(db, {
          tenantId,
          handoffId,
          duty: 'coordination',
          required: false,
          assigneeId: coordId,
          reviewerId: coordReviewer,
          title: tOffice('handoff.coordTitle', { unit: unit.name, outgoing: outgoing.name, incoming: incoming.name }),
          brief: tOffice('handoff.coordBrief', { unit: unit.name, summary: openSummary }),
          reason,
          links,
          now,
        });
      }

      db.bumpHome(tenantId, [
        outgoing.employee_id,
        incoming.employee_id,
        ...coordIds,
        ...(parentHeadId ? [parentHeadId] : []),
      ]);
      assertOrgInvariants(db, tenantId);
      const handoff = readUnitHandoff(db, tenantId, handoffId);
      // Each notice must require the Home version that contains the new task.
      for (const task of handoff.tasks) {
        if (db.installation(tenantId, task.assigneeId)) db.enqueue(tenantId, task.assigneeId, 'task', task.taskId);
      }
      return handoff;
    },
  );
}

function unitChangeAffectedEmployees(db: OfficeDb, tenantId: string, unit: OrgUnitRow, outgoingId: string, incomingId: string): string[] {
  const directMembers = db
    .all<{ employee_id: string }>(
      `SELECT e.employee_id FROM employees e
       JOIN positions p ON p.tenant_id = e.tenant_id AND p.position_id = e.position_id
       WHERE e.tenant_id = ? AND e.active = 1 AND p.unit_id = ? AND p.active = 1`,
      tenantId,
      unit.unit_id,
    )
    .map(r => r.employee_id);
  const childHeads = db
    .all<{ head_employee_id: string }>(
      'SELECT head_employee_id FROM org_units WHERE tenant_id = ? AND parent_id = ? AND active = 1',
      tenantId,
      unit.unit_id,
    )
    .map(r => r.head_employee_id);
  const parentHead = unit.parent_id ? [getOrgUnit(db, tenantId, unit.parent_id).head_employee_id] : [];
  return [...new Set([...directMembers, ...childHeads, ...parentHead, outgoingId, incomingId])];
}

export function applyUnitHandoff(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  handoffId: string,
  input: ApplyUnitHandoffInput,
): OfficeUnitHandoff {
  text(tenantId, 'company ID');
  text(spaceId, 'Host space');
  text(handoffId, 'handoff ID');
  requireOffice(
    Number.isSafeInteger(input.expectedHandoffRevision) && input.expectedHandoffRevision > 0 &&
      Number.isSafeInteger(input.expectedUnitRevision) && input.expectedUnitRevision > 0,
    'INVALID_INPUT',
    'Use the current handoff and org unit revisions.',
  );

  const initialRow = db.get<UnitHandoffRow>('SELECT * FROM unit_handoffs WHERE tenant_id = ? AND handoff_id = ?', tenantId, handoffId);
  requireOffice(initialRow, 'NOT_FOUND', unavailable);
  const initialUnit = getOrgUnit(db, tenantId, initialRow.unit_id);
  assertAuthorizedHandoffPrincipal(db, tenantId, spaceId, principal, initialUnit);

  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    {
      kind: 'apply_unit_handoff',
      handoffId,
      expectedHandoffRevision: input.expectedHandoffRevision,
      expectedUnitRevision: input.expectedUnitRevision,
    },
    () => {
      const row = db.get<UnitHandoffRow>('SELECT * FROM unit_handoffs WHERE tenant_id = ? AND handoff_id = ?', tenantId, handoffId);
      requireOffice(row, 'NOT_FOUND', unavailable);
      requireOffice(row.state === 'preparing', 'CONFLICT', tOffice('handoff.onlyPreparingApply'), { messageKey: 'handoff.onlyPreparingApply' });
      requireOffice(row.revision === input.expectedHandoffRevision, 'REVISION_CONFLICT', tOffice('handoff.handoffUpdated'), { messageKey: 'handoff.handoffUpdated' });

      const unit = getOrgUnit(db, tenantId, row.unit_id);
      assertAuthorizedHandoffPrincipal(db, tenantId, spaceId, principal, unit);
      requireOffice(unit.revision === input.expectedUnitRevision, 'REVISION_CONFLICT', tOffice('handoff.unitUpdatedApply'), { messageKey: 'handoff.unitUpdatedApply' });
      requireOffice(unit.head_employee_id === row.outgoing_employee_id, 'CONFLICT', tOffice('handoff.headChanged'), { messageKey: 'handoff.headChanged' });

      const incoming = db.employee(tenantId, row.incoming_employee_id);
      requireOffice(incoming.space_id === spaceId, 'NOT_FOUND', 'The incoming head employee is unavailable.');
      requireOffice(
        db.installation(tenantId, incoming.employee_id),
        'INSTALLATION_UNAVAILABLE',
        tOffice('handoff.incomingNoOffice'),
        { messageKey: 'handoff.incomingNoOffice' },
      );

      const joinedTasks = queryJoinedHandoffTasks(db, tenantId, handoffId);
      const evaluation = evaluateHandoffReadiness(db, row, joinedTasks);
      requireOffice(
        evaluation.hasRequiredOutgoing && evaluation.hasRequiredIncoming,
        'CONFLICT',
        tOffice('handoff.missingRequiredTasks'),
        { messageKey: 'handoff.missingRequiredTasks' },
      );
      requireOffice(
        evaluation.readiness.mismatchedRequiredTaskIds.length === 0,
        'CONFLICT',
        tOffice('handoff.mismatchedTasks'),
        { messageKey: 'handoff.mismatchedTasks' },
      );
      requireOffice(
        evaluation.readiness.unacceptedRequiredTaskIds.length === 0,
        'CONFLICT',
        tOffice('handoff.unacceptedTasks'),
        { messageKey: 'handoff.unacceptedTasks' },
      );

      const now = db.now();
      db.run(
        'UPDATE org_units SET head_employee_id = ?, revision = revision + 1, updated_at = ? WHERE tenant_id = ? AND unit_id = ?',
        row.incoming_employee_id,
        now,
        tenantId,
        unit.unit_id,
      );
      db.run(
        `UPDATE unit_handoffs SET state = 'completed', revision = revision + 1, updated_at = ?, applied_at = ?
         WHERE tenant_id = ? AND handoff_id = ?`,
        now,
        now,
        tenantId,
        handoffId,
      );

      db.bumpMyRole(tenantId, unitChangeAffectedEmployees(db, tenantId, unit, row.outgoing_employee_id, row.incoming_employee_id));
      assertOrgInvariants(db, tenantId);
      refreshCharterAssignments(db, tenantId);
      refreshApprovalAssignments(db, tenantId);
      return readUnitHandoff(db, tenantId, handoffId);
    },
  );
}

export function cancelUnitHandoff(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  handoffId: string,
  input: CancelUnitHandoffInput,
): OfficeUnitHandoff {
  text(tenantId, 'company ID');
  text(spaceId, 'Host space');
  text(handoffId, 'handoff ID');
  if (input.reason !== undefined) text(input.reason, 'cancellation reason', 4096, true);
  requireOffice(
    Number.isSafeInteger(input.expectedHandoffRevision) && input.expectedHandoffRevision > 0,
    'INVALID_INPUT',
    'A current handoff revision is required.',
  );

  const initialRow = db.get<UnitHandoffRow>('SELECT * FROM unit_handoffs WHERE tenant_id = ? AND handoff_id = ?', tenantId, handoffId);
  requireOffice(initialRow, 'NOT_FOUND', unavailable);
  const initialUnit = getOrgUnit(db, tenantId, initialRow.unit_id);
  assertAuthorizedHandoffPrincipal(db, tenantId, spaceId, principal, initialUnit);

  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    {
      kind: 'cancel_unit_handoff',
      handoffId,
      expectedHandoffRevision: input.expectedHandoffRevision,
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
    },
    () => {
      const row = db.get<UnitHandoffRow>('SELECT * FROM unit_handoffs WHERE tenant_id = ? AND handoff_id = ?', tenantId, handoffId);
      requireOffice(row, 'NOT_FOUND', unavailable);
      requireOffice(row.state === 'preparing', 'CONFLICT', tOffice('handoff.onlyPreparingCancel'), { messageKey: 'handoff.onlyPreparingCancel' });
      requireOffice(row.revision === input.expectedHandoffRevision, 'REVISION_CONFLICT', tOffice('handoff.handoffUpdated'), { messageKey: 'handoff.handoffUpdated' });

      const unit = getOrgUnit(db, tenantId, row.unit_id);
      assertAuthorizedHandoffPrincipal(db, tenantId, spaceId, principal, unit);

      const now = db.now();
      db.run(
        "UPDATE unit_handoffs SET state = 'cancelled', revision = revision + 1, updated_at = ? WHERE tenant_id = ? AND handoff_id = ?",
        now,
        tenantId,
        handoffId,
      );

      const assignees = db
        .all<{ assignee_id: string }>(
          `SELECT DISTINCT t.assignee_id FROM unit_handoff_tasks uht
           JOIN tasks t ON t.tenant_id = uht.tenant_id AND t.task_id = uht.task_id
           WHERE uht.tenant_id = ? AND uht.handoff_id = ?`,
          tenantId,
          handoffId,
        )
        .map(r => r.assignee_id);
      const parentHead = unit.parent_id ? [getOrgUnit(db, tenantId, unit.parent_id).head_employee_id] : [];
      db.bumpHome(tenantId, [row.outgoing_employee_id, row.incoming_employee_id, ...assignees, ...parentHead]);
      return readUnitHandoff(db, tenantId, handoffId);
    },
  );
}
