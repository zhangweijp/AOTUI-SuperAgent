import { approvedProposal, type Decision } from './governance.js';
import { impact } from './charters.js';
import { employeePrincipal } from './database.js';
import { randomUUID } from 'node:crypto';
import type { EntityRef, TransferEmployeePositionInput, TransferEmployeePositionResult, TransferEvidence } from '../contracts.js';
import type { EmployeeRow, OfficeDb } from './database.js';
import { HUMAN, requireOffice, text } from './database.js';
import { tOffice } from '../i18n/index.js';
import {
  assertOrgInvariants,
  canManageOrgUnit,
  findLowestCommonAncestorUnit,
  getCompanyHead,
  getManagedUnits,
  getOrgUnit,
  getPosition,
  isCompanyHead,
  isUnitAncestorOrSelf,
  type OrgUnitRow, type PositionRow,
} from './organization.js';

interface LiveAppRequestRow {
  request_id: string;
  app_id: string;
  position_id: string;
  prior_approval_id: string | null;
  reason: string;
  state: 'needs_reconfirmation' | 'pending_approval' | 'approved';
}

interface TransferTaskRow {
  task_id: string;
  parent_id: string | null;
  internal_only: 0 | 1;
  status: string;
  revision: number;
  req_version: number;
  latest_submission_id: string | null;
  reviewer_kind: 'employee' | 'human';
  reviewer_id: string | null;
}

interface TransferEvidenceSpec {
  taskId: string;
  revision: number;
}

const unavailable = 'The requested object is unavailable.';

function parseLinks(raw: string | null | undefined): EntityRef[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is EntityRef =>
        Boolean(item && typeof item === 'object' && 'entity_type' in item && 'id' in item &&
          typeof (item as EntityRef).entity_type === 'string' && typeof (item as EntityRef).id === 'string'),
    );
  } catch {
    return [];
  }
}

function validateTransferEvidenceInput(evidence: TransferEvidence | undefined): void {
  if (evidence === undefined) return;
  if (evidence.kind === 'bilateral') {
    text(evidence.sourceTaskId, 'source confirmation task ID');
    text(evidence.targetTaskId, 'target confirmation task ID');
    requireOffice(
      Number.isSafeInteger(evidence.expectedSourceTaskRevision) && evidence.expectedSourceTaskRevision > 0 &&
        Number.isSafeInteger(evidence.expectedTargetTaskRevision) && evidence.expectedTargetTaskRevision > 0,
      'INVALID_INPUT',
      'Use valid revisions for both transfer confirmation tasks.',
    );
    return;
  }
  if (evidence.kind === 'lca_decision') {
    text(evidence.decisionTaskId, 'adjudication task ID');
    requireOffice(
      Number.isSafeInteger(evidence.expectedDecisionTaskRevision) && evidence.expectedDecisionTaskRevision > 0,
      'INVALID_INPUT',
      'Use a valid revision for the adjudication task.',
    );
    text(evidence.reason, 'transfer adjudication reason', 4096);
    return;
  }
  requireOffice(false, 'INVALID_INPUT', 'Unsupported cross-unit transfer evidence kind.');
}

function isInternalTask(db: OfficeDb, tenantId: string, task: TransferTaskRow): boolean {
  if (task.parent_id === null) return task.internal_only === 1;
  const parent = db.get<{ internal_only: 0 | 1 }>(
    'SELECT internal_only FROM tasks WHERE tenant_id = ? AND task_id = ?',
    tenantId,
    task.parent_id,
  );
  return parent?.internal_only === 1;
}

function verifyAcceptedTransferTask(
  db: OfficeDb,
  tenantId: string,
  taskId: string,
  expectedRevision: number,
  employeeId: string,
  sourceUnitId: string,
  sourcePositionId: string,
  targetUnitId: string,
  targetPositionId: string,
): { submitterId: string; reviewerId: string; taskId: string; revision: number } {
  const task = db.get<TransferTaskRow>(
    `SELECT task_id, parent_id, internal_only, status, revision, req_version, latest_submission_id, reviewer_kind, reviewer_id
     FROM tasks WHERE tenant_id = ? AND task_id = ?`,
    tenantId,
    taskId,
  );
  requireOffice(task, 'NOT_FOUND', 'The referenced transfer confirmation task is unavailable.');
  requireOffice(isInternalTask(db, tenantId, task), 'CONFLICT', tOffice('transfer.internalOnly'), { messageKey: 'transfer.internalOnly' });
  requireOffice(task.status === 'accepted', 'CONFLICT', tOffice('transfer.notAccepted'), { messageKey: 'transfer.notAccepted' });
  requireOffice(task.revision === expectedRevision, 'REVISION_CONFLICT', tOffice('transfer.taskUpdated'), { messageKey: 'transfer.taskUpdated' });
  requireOffice(
    task.reviewer_kind === 'employee' && task.reviewer_id !== null && task.latest_submission_id !== null,
    'CONFLICT',
    tOffice('transfer.missingRecords'),
    { messageKey: 'transfer.missingRecords' },
  );

  const sub = db.get<{ submitter_id: string; req_version: number; links: string }>(
    `SELECT submitter_id, req_version, links FROM submissions
     WHERE tenant_id = ? AND task_id = ? AND submission_id = ?`,
    tenantId,
    taskId,
    task.latest_submission_id,
  );
  requireOffice(sub && sub.req_version === task.req_version, 'CONFLICT', tOffice('transfer.missingSubmission'), { messageKey: 'transfer.missingSubmission' });

  const req = db.get<{ links: string }>(
    'SELECT links FROM requirements WHERE tenant_id = ? AND task_id = ? AND req_version = ?',
    tenantId,
    taskId,
    task.req_version,
  );
  const allLinks = [...parseLinks(req?.links), ...parseLinks(sub.links)];
  const bindsEmployee = allLinks.some(link => link.entity_type === 'employee' && link.id === employeeId);
  const bindsSource = allLinks.some(
    link =>
      ((link.entity_type === 'org_unit' || link.entity_type === 'department') && link.id === sourceUnitId) ||
      (link.entity_type === 'position' && link.id === sourcePositionId),
  );
  const bindsTarget = allLinks.some(
    link =>
      ((link.entity_type === 'org_unit' || link.entity_type === 'department') && link.id === targetUnitId) ||
      (link.entity_type === 'position' && link.id === targetPositionId),
  );
  requireOffice(
    bindsEmployee && bindsSource && bindsTarget,
    'CONFLICT',
    tOffice('transfer.missingBindings'),
    { messageKey: 'transfer.missingBindings' },
  );
  return { submitterId: sub.submitter_id, reviewerId: task.reviewer_id, taskId: task.task_id, revision: task.revision };
}

function assertFreshTransferEvidence(
  db: OfficeDb,
  tenantId: string,
  employee: EmployeeRow,
  evidenceSpecs: readonly TransferEvidenceSpec[],
  involvedUnitIds: readonly string[],
): void {
  if (evidenceSpecs.length === 0) return;

  const priorTransfers = db.all<{ rowid: number; result: string; created_at: number }>(
    `SELECT rowid, result, created_at FROM operation_receipts
     WHERE tenant_id = ?
       AND json_extract(result, '$.previousPositionId') IS NOT NULL
       AND json_extract(result, '$.positionId') IS NOT NULL
     ORDER BY rowid DESC`,
    tenantId,
  );

  const consumedTaskIds = new Set<string>();
  let latestEmployeeTransfer: { rowid: number; created_at: number } | undefined;
  for (const row of priorTransfers) {
    let parsed: { employeeId?: string; positionId?: string; previousPositionId?: string; evidenceTaskIds?: unknown };
    try {
      parsed = JSON.parse(row.result) as typeof parsed;
    } catch {
      continue;
    }
    if (Array.isArray(parsed.evidenceTaskIds)) {
      for (const taskId of parsed.evidenceTaskIds) {
        if (typeof taskId === 'string') consumedTaskIds.add(taskId);
      }
    }
    if (
      !latestEmployeeTransfer &&
      parsed.employeeId === employee.employee_id &&
      parsed.positionId !== undefined &&
      parsed.previousPositionId !== undefined &&
      parsed.positionId !== parsed.previousPositionId
    ) {
      latestEmployeeTransfer = { rowid: row.rowid, created_at: row.created_at };
    }
  }

  const units = [...new Set(involvedUnitIds)];
  const placeholders = units.map(() => '?').join(', ');
  const latestUnitHeadChange =
    units.length > 0
      ? db.get<{ latest_rowid: number | null; latest_at: number | null }>(
          `SELECT MAX(rowid) AS latest_rowid, MAX(created_at) AS latest_at
           FROM operation_receipts
           WHERE tenant_id = ?
             AND (
               (json_extract(result, '$.handoffId') IS NOT NULL AND json_extract(result, '$.state') = 'completed'
                 AND json_extract(result, '$.unitId') IN (${placeholders}))
               OR (json_extract(result, '$.headEmployeeId') IS NOT NULL
                 AND json_extract(result, '$.unitId') IN (${placeholders}))
             )`,
          tenantId,
          ...units,
          ...units,
        )
      : undefined;

  for (const spec of evidenceSpecs) {
    requireOffice(
      !consumedTaskIds.has(spec.taskId),
      'CONFLICT',
      tOffice('transfer.taskReused'),
      { messageKey: 'transfer.taskReused' },
    );
    const acceptChange = db.get<{ created_at: number }>(
      `SELECT created_at FROM task_changes
       WHERE tenant_id = ? AND task_id = ? AND revision = ? AND kind = 'accept'`,
      tenantId,
      spec.taskId,
      spec.revision,
    );
    requireOffice(acceptChange, 'CONFLICT', tOffice('transfer.missingAcceptRecord'), { messageKey: 'transfer.missingAcceptRecord' });
    requireOffice(
      acceptChange.created_at >= employee.created_at,
      'CONFLICT',
      tOffice('transfer.acceptedBeforeHire'),
      { messageKey: 'transfer.acceptedBeforeHire' },
    );

    const acceptReceipt = db.get<{ accept_rowid: number | null }>(
      `SELECT MAX(rowid) AS accept_rowid FROM operation_receipts
       WHERE tenant_id = ?
         AND json_extract(result, '$.taskId') = ?
         AND json_extract(result, '$.revision') = ?`,
      tenantId,
      spec.taskId,
      spec.revision,
    );

    if (latestEmployeeTransfer) {
      if (acceptReceipt?.accept_rowid != null) {
        requireOffice(
          acceptReceipt.accept_rowid > latestEmployeeTransfer.rowid,
          'CONFLICT',
          tOffice('transfer.acceptedBeforeCurrentRole'),
          { messageKey: 'transfer.acceptedBeforeCurrentRole' },
        );
      }
      requireOffice(
        acceptChange.created_at >= latestEmployeeTransfer.created_at,
        'CONFLICT',
        tOffice('transfer.acceptedBeforeCurrentRole'),
        { messageKey: 'transfer.acceptedBeforeCurrentRole' },
      );
    }

    if (latestUnitHeadChange?.latest_rowid != null) {
      if (acceptReceipt?.accept_rowid != null) {
        requireOffice(
          acceptReceipt.accept_rowid > latestUnitHeadChange.latest_rowid,
          'CONFLICT',
          tOffice('transfer.unitHeadChanged'),
          { messageKey: 'transfer.unitHeadChanged' },
        );
      }
      requireOffice(
        acceptChange.created_at >= (latestUnitHeadChange.latest_at ?? 0),
        'CONFLICT',
        tOffice('transfer.unitHeadChanged'),
        { messageKey: 'transfer.unitHeadChanged' },
      );
    }
  }
}

function resolveTransferModeAndVerify(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  employeeId: string,
  sourceUnit: OrgUnitRow,
  sourcePositionId: string,
  targetUnit: OrgUnitRow,
  targetPositionId: string,
  evidence: TransferEvidence | undefined,
  verifyTasks: boolean,
): { evidenceKind: 'same_manager' | 'bilateral' | 'lca_decision'; lcaUnit: OrgUnitRow; evidenceSpecs: TransferEvidenceSpec[] } {
  const companyHead = getCompanyHead(db, tenantId);
  requireOffice(companyHead.space_id === spaceId, 'NOT_FOUND', unavailable);
  const lcaUnit = findLowestCommonAncestorUnit(db, tenantId, sourceUnit.unit_id, targetUnit.unit_id);

  let actor = null as ReturnType<typeof db.employee> | null;
  if (principal !== HUMAN) {
    requireOffice(principal.startsWith('employee:'), 'FORBIDDEN', 'Unauthorized principal.');
    actor = db.employee(tenantId, principal.slice('employee:'.length));
    requireOffice(actor.space_id === spaceId, 'NOT_FOUND', unavailable);
  }

  const sameManager = sourceUnit.unit_id === targetUnit.unit_id || sourceUnit.head_employee_id === targetUnit.head_employee_id;
  if (sameManager) {
    if (actor !== null) {
      requireOffice(
        isCompanyHead(db, actor) || canManageOrgUnit(db, actor, sourceUnit.unit_id),
        'FORBIDDEN',
        'Only the unit head, company head, or Owner may execute a same-manager transfer.',
      );
    }
    return { evidenceKind: 'same_manager', lcaUnit, evidenceSpecs: [] };
  }

  const actorManaged = actor !== null ? getManagedUnits(db, tenantId, actor.employee_id) : [];
  const isAncestorManager =
    actor !== null && actorManaged.some(unit => isUnitAncestorOrSelf(db, tenantId, unit.unit_id, lcaUnit.unit_id));
  if (actor !== null) {
    requireOffice(
      isCompanyHead(db, actor) ||
        actor.employee_id === sourceUnit.head_employee_id ||
        actor.employee_id === targetUnit.head_employee_id ||
        actor.employee_id === lcaUnit.head_employee_id ||
        isAncestorManager,
      'FORBIDDEN',
      'Only the source head, target head, common ancestor head, or Owner may execute a cross-unit transfer.',
    );
  }

  requireOffice(
    evidence !== undefined,
    'CONFLICT',
    tOffice('transfer.crossUnitNeedsEvidence'),
    { messageKey: 'transfer.crossUnitNeedsEvidence' },
  );

  if (evidence.kind === 'bilateral') {
    if (actor !== null) {
      const actorManaged = getManagedUnits(db, tenantId, actor.employee_id);
      const isAncestorManager = actorManaged.some(unit => isUnitAncestorOrSelf(db, tenantId, unit.unit_id, lcaUnit.unit_id));
      requireOffice(
        isCompanyHead(db, actor) ||
          actor.employee_id === sourceUnit.head_employee_id ||
          actor.employee_id === targetUnit.head_employee_id ||
          actor.employee_id === lcaUnit.head_employee_id ||
          isAncestorManager,
        'FORBIDDEN',
        'Only the source head, target head, common ancestor head, or Owner may apply a bilateral transfer.',
      );
    }
    const evidenceSpecs: TransferEvidenceSpec[] = [];
    if (verifyTasks) {
      const src = verifyAcceptedTransferTask(
        db,
        tenantId,
        evidence.sourceTaskId,
        evidence.expectedSourceTaskRevision,
        employeeId,
        sourceUnit.unit_id,
        sourcePositionId,
        targetUnit.unit_id,
        targetPositionId,
      );
      if (evidence.sourceTaskId === evidence.targetTaskId) {
        requireOffice(
          evidence.expectedSourceTaskRevision === evidence.expectedTargetTaskRevision,
          'REVISION_CONFLICT',
          tOffice('transfer.revisionMismatch'),
          { messageKey: 'transfer.revisionMismatch' },
        );
        const participants = new Set([src.submitterId, src.reviewerId]);
        requireOffice(
          participants.has(sourceUnit.head_employee_id) && participants.has(targetUnit.head_employee_id),
          'CONFLICT',
          tOffice('transfer.sharedNeedsBothHeads'),
          { messageKey: 'transfer.sharedNeedsBothHeads' },
        );
        evidenceSpecs.push({ taskId: src.taskId, revision: src.revision });
      } else {
        const dst = verifyAcceptedTransferTask(
          db,
          tenantId,
          evidence.targetTaskId,
          evidence.expectedTargetTaskRevision,
          employeeId,
          sourceUnit.unit_id,
          sourcePositionId,
          targetUnit.unit_id,
          targetPositionId,
        );
        requireOffice(
          src.submitterId === sourceUnit.head_employee_id || src.reviewerId === sourceUnit.head_employee_id,
          'CONFLICT',
          tOffice('transfer.sourceHeadMissing'),
          { messageKey: 'transfer.sourceHeadMissing' },
        );
        requireOffice(
          dst.submitterId === targetUnit.head_employee_id || dst.reviewerId === targetUnit.head_employee_id,
          'CONFLICT',
          tOffice('transfer.targetHeadMissing'),
          { messageKey: 'transfer.targetHeadMissing' },
        );
        evidenceSpecs.push({ taskId: src.taskId, revision: src.revision }, { taskId: dst.taskId, revision: dst.revision });
      }
    }
    return { evidenceKind: 'bilateral', lcaUnit, evidenceSpecs };
  }

  // Cross-unit disagreement adjudication by the lowest common ancestor unit head (or ancestor / Owner).
  if (actor !== null) {
    const managesLcaOrAncestor =
      isCompanyHead(db, actor) ||
      actor.employee_id === lcaUnit.head_employee_id ||
      isAncestorManager;
    requireOffice(
      managesLcaOrAncestor,
      'FORBIDDEN',
      tOffice('transfer.lcaOnly'),
      { messageKey: 'transfer.lcaOnly' },
    );
  }
  const evidenceSpecs: TransferEvidenceSpec[] = [];
  if (verifyTasks) {
    const dec = verifyAcceptedTransferTask(
      db,
      tenantId,
      evidence.decisionTaskId,
      evidence.expectedDecisionTaskRevision,
      employeeId,
      sourceUnit.unit_id,
      sourcePositionId,
      targetUnit.unit_id,
      targetPositionId,
    );
    requireOffice(
      dec.submitterId === lcaUnit.head_employee_id || dec.reviewerId === lcaUnit.head_employee_id,
      'CONFLICT',
      tOffice('transfer.lcaMustParticipate'),
      { messageKey: 'transfer.lcaMustParticipate' },
    );
    evidenceSpecs.push({ taskId: dec.taskId, revision: dec.revision });
  }
  return { evidenceKind: 'lca_decision', lcaUnit, evidenceSpecs };
}

export function transferEmployeePosition(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  employeeId: string,
  input: TransferEmployeePositionInput,
): TransferEmployeePositionResult {
  text(tenantId, 'company ID');
  text(spaceId, 'Host space');
  text(employeeId, 'employee ID');
  text(input.targetPositionId, 'target position ID');
  requireOffice(
    Number.isSafeInteger(input.expectedEmployeeRevision) && input.expectedEmployeeRevision > 0,
    'INVALID_INPUT',
    'Use the current employee revision.',
  );
  if (input.expectedSourcePositionRevision !== undefined) {
    requireOffice(
      Number.isSafeInteger(input.expectedSourcePositionRevision) && input.expectedSourcePositionRevision > 0,
      'INVALID_INPUT',
      'Use a valid source position revision.',
    );
  }
  if (input.expectedTargetPositionRevision !== undefined) {
    requireOffice(
      Number.isSafeInteger(input.expectedTargetPositionRevision) && input.expectedTargetPositionRevision > 0,
      'INVALID_INPUT',
      'Use a valid target position revision.',
    );
  }
  validateTransferEvidenceInput(input.evidence);

  const initialEmp = db.employee(tenantId, employeeId);
  requireOffice(initialEmp.space_id === spaceId, 'NOT_FOUND', unavailable);
  if (principal !== HUMAN) {
    requireOffice(principal.startsWith('employee:'), 'FORBIDDEN', 'Unauthorized principal.');
    const actor = db.employee(tenantId, principal.slice('employee:'.length));
    requireOffice(actor.space_id === spaceId, 'NOT_FOUND', unavailable);
  }

  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    {
      kind: 'transfer_employee_position',
      employeeId,
      targetPositionId: input.targetPositionId,
      expectedEmployeeRevision: input.expectedEmployeeRevision,
      ...(input.expectedSourcePositionRevision !== undefined
        ? { expectedSourcePositionRevision: input.expectedSourcePositionRevision }
        : {}),
      ...(input.expectedTargetPositionRevision !== undefined
        ? { expectedTargetPositionRevision: input.expectedTargetPositionRevision }
        : {}),
      ...(input.evidence !== undefined ? { evidence: input.evidence } : {}),
    },
    () => {
      getCompanyHead(db, tenantId);
      const currentEmp = db.employee(tenantId, employeeId);
      requireOffice(currentEmp.space_id === spaceId, 'NOT_FOUND', unavailable);
      const currentSourcePos = getPosition(db, tenantId, currentEmp.position_id);
      const currentTargetPos = getPosition(db, tenantId, input.targetPositionId);
      const sourceUnit = getOrgUnit(db, tenantId, currentSourcePos.unit_id);
      const targetUnit = getOrgUnit(db, tenantId, currentTargetPos.unit_id);

      if (currentSourcePos.position_id !== currentTargetPos.position_id) {
        resolveTransferModeAndVerify(
          db,
          tenantId,
          spaceId,
          principal,
          employeeId,
          sourceUnit,
          currentSourcePos.position_id,
          targetUnit,
          currentTargetPos.position_id,
          input.evidence,
          false,
        );
      } else if (principal !== HUMAN) {
        requireOffice(principal.startsWith('employee:'), 'FORBIDDEN', 'Unauthorized principal.');
        const actor = db.employee(tenantId, principal.slice('employee:'.length));
        requireOffice(actor.space_id === spaceId, 'NOT_FOUND', unavailable);
        requireOffice(
          isCompanyHead(db, actor) || canManageOrgUnit(db, actor, sourceUnit.unit_id),
          'FORBIDDEN',
          'Unauthorized principal.',
        );
      }

      requireOffice(
        currentEmp.revision === input.expectedEmployeeRevision,
        'REVISION_CONFLICT',
        tOffice('transfer.employeeUpdated'),
        { messageKey: 'transfer.employeeUpdated' },
      );
      if (input.expectedSourcePositionRevision !== undefined) {
        requireOffice(
          currentSourcePos.revision === input.expectedSourcePositionRevision,
          'REVISION_CONFLICT',
          tOffice('transfer.sourcePosUpdated'),
          { messageKey: 'transfer.sourcePosUpdated' },
        );
      }
      if (input.expectedTargetPositionRevision !== undefined) {
        requireOffice(
          currentTargetPos.revision === input.expectedTargetPositionRevision,
          'REVISION_CONFLICT',
          tOffice('transfer.targetPosUpdated'),
          { messageKey: 'transfer.targetPosUpdated' },
        );
      }

      if (currentSourcePos.position_id === currentTargetPos.position_id) {
        return {
          employeeId,
          previousPositionId: currentSourcePos.position_id,
          positionId: currentTargetPos.position_id,
          previousUnitId: currentSourcePos.unit_id,
          unitId: currentTargetPos.unit_id,
          revision: currentEmp.revision,
          evidenceKind: 'same_manager',
          lcaUnitId: sourceUnit.unit_id,
          evidenceTaskIds: [],
          reconfirmationRequiredAppIds: [],
          coveredByNewPositionAppIds: [],
        };
      }

      const { evidenceKind, lcaUnit, evidenceSpecs } = resolveTransferModeAndVerify(
        db,
        tenantId,
        spaceId,
        principal,
        employeeId,
        sourceUnit,
        currentSourcePos.position_id,
        targetUnit,
        currentTargetPos.position_id,
        input.evidence,
        true,
      );
      assertFreshTransferEvidence(db, tenantId, currentEmp, evidenceSpecs, [
        sourceUnit.unit_id,
        targetUnit.unit_id,
        lcaUnit.unit_id,
      ]);

      const sourceHolders = db.get<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM employees WHERE tenant_id = ? AND position_id = ? AND active = 1',
        tenantId,
        currentSourcePos.position_id,
      );
      requireOffice(
        (sourceHolders?.cnt ?? 0) >= 2,
        'CONFLICT',
        tOffice('transfer.lastOccupant'),
        { messageKey: 'transfer.lastOccupant' },
      );

      const result=applyPlacement(db,tenantId,currentEmp,currentSourcePos,currentTargetPos,sourceUnit,targetUnit,
        {evidenceKind,lcaUnit,evidenceSpecs});
      assertOrgInvariants(db, tenantId);
      return result;
    },
  );
}

function applyPlacement(db:OfficeDb,tenantId:string,currentEmp:EmployeeRow,currentSourcePos:PositionRow,currentTargetPos:PositionRow,
  sourceUnit:OrgUnitRow,targetUnit:OrgUnitRow,{evidenceKind,lcaUnit,evidenceSpecs}:ReturnType<typeof resolveTransferModeAndVerify>) {
  const employeeId=currentEmp.employee_id;
  const companyHead=getCompanyHead(db,tenantId);
  const nextRevision = currentEmp.revision + 1;
  db.run(
    'UPDATE employees SET position_id = ?, revision = ? WHERE tenant_id = ? AND employee_id = ?',
    currentTargetPos.position_id,
    nextRevision,
    tenantId,
    employeeId,
  );

  const now = db.now();
  const newPosApps = new Set(
    db
      .all<{ app_id: string }>(
        'SELECT app_id FROM position_apps WHERE tenant_id = ? AND position_id = ?',
        tenantId,
        currentTargetPos.position_id,
      )
      .map(r => r.app_id),
  );
  const liveRequests = db.all<LiveAppRequestRow>(
    `SELECT request_id, app_id, position_id, prior_approval_id, reason, state
     FROM app_requests
     WHERE tenant_id = ? AND employee_id = ? AND state IN ('approved', 'pending_approval', 'needs_reconfirmation')
     ORDER BY app_id, request_id`,
    tenantId,
    employeeId,
  );

  const reconfirmationRequiredAppIds: string[] = [];
  const coveredByNewPositionAppIds: string[] = [];
  const createdReconfirmationIds: string[] = [];
  for (const req of liveRequests) {
    db.run(
      `UPDATE app_requests SET state = 'superseded_by_transfer', revision = revision + 1, updated_at = ?
       WHERE tenant_id = ? AND request_id = ?`,
      now,
      tenantId,
      req.request_id,
    );
    if (newPosApps.has(req.app_id)) {
      coveredByNewPositionAppIds.push(req.app_id);
    } else {
      const priorApprovalId = req.state === 'approved' ? req.request_id : req.prior_approval_id;
      const newRequestId = randomUUID();
      db.run(
        `INSERT INTO app_requests (
           tenant_id, request_id, employee_id, app_id, position_id, prior_approval_id, reason, state,
           revision, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'needs_reconfirmation', 1, ?, ?)`,
        tenantId,
        newRequestId,
        employeeId,
        req.app_id,
        currentTargetPos.position_id,
        priorApprovalId,
        req.reason,
        now,
        now,
      );
      createdReconfirmationIds.push(newRequestId);
      reconfirmationRequiredAppIds.push(req.app_id);
    }
  }

  db.bumpMyRole(tenantId, [employeeId]);
  db.bumpHome(tenantId, [sourceUnit.head_employee_id, targetUnit.head_employee_id, companyHead.employee_id]);
  if (createdReconfirmationIds.length > 0 && db.installation(tenantId, employeeId)) {
    for (const newRequestId of createdReconfirmationIds) {
      db.enqueue(tenantId, employeeId, 'approval', newRequestId, 1);
    }
  }


  return {
    employeeId,
    previousPositionId: currentSourcePos.position_id,
    positionId: currentTargetPos.position_id,
    previousUnitId: currentSourcePos.unit_id,
    unitId: currentTargetPos.unit_id,
    revision: nextRevision,
    evidenceKind,
    lcaUnitId: lcaUnit.unit_id,
    evidenceTaskIds: [...new Set(evidenceSpecs.map(spec => spec.taskId))].sort(),
    reconfirmationRequiredAppIds: [...new Set(reconfirmationRequiredAppIds)].sort(),
    coveredByNewPositionAppIds: [...new Set(coveredByNewPositionAppIds)].sort(),
  };
}

export type RetirementCommand = Decision & { step:'pause'|'resume'|'retire'; operationKey:string };

// The same Office write transaction validates the complete set, relocates it and closes the source.
export function retireUnit(db:OfficeDb,actor:EmployeeRow,input:RetirementCommand) {
  const tenant=actor.tenant_id,principal=employeePrincipal(actor.employee_id);
  requireOffice(isCompanyHead(db,actor) && db.installation(tenant,actor.employee_id),'FORBIDDEN','Current Chief required.');
  const plan=approvedProposal(db,tenant,principal,input);
  requireOffice(plan.actionKind==='retire_unit' && ['pause','resume','retire'].includes(input.step),'INVALID_INPUT','Expected retirement decision.');
  return db.operation(tenant,principal,input.operationKey,{kind:'retire_unit',...input},()=>{
    const source=getOrgUnit(db,tenant,plan.targetUnitId);
    requireOffice(source.parent_id && !source.system_role,'FORBIDDEN','System departments cannot be retired.');
    const unitId=source.unit_id;
    if (input.step!=='retire') {
      const accepting=input.step==='resume'?1:0;
      db.run('UPDATE org_units SET accepting_work=?,revision=revision+1,updated_at=? WHERE tenant_id=? AND unit_id=? AND accepting_work<>?',
        accepting,db.now(),tenant,unitId,accepting);
      db.bumpHome(tenant,[actor.employee_id,source.head_employee_id]);
      return {unitId,active:true,acceptingWork:!!accepting};
    }
    const state=impact(db,source);
    requireOffice(!source.accepting_work && !state.openTasks && !state.handoffPending &&
      !db.get('SELECT 1 FROM org_units WHERE tenant_id=? AND parent_id=? AND active=1',tenant,unitId) &&
      !db.get("SELECT 1 FROM org_unit_charter_proposals WHERE tenant_id=? AND unit_id=? AND state IN ('pending_review','reviewed')",tenant,unitId),
      'CONFLICT','Stop intake and resolve children, work, delivery, charter and handoff obligations first.');
    const roster=db.all<EmployeeRow>(`SELECT e.* FROM employees e JOIN positions p USING(tenant_id,position_id)
      WHERE e.tenant_id=? AND e.active=1 AND p.unit_id=? AND p.active=1 ORDER BY e.employee_id`,tenant,unitId);
    const placements=new Map(plan.placements.map(p=>[p.employeeId,p]));
    requireOffice(placements.size===roster.length && placements.size===plan.placements.length &&
      placements.has(source.head_employee_id),'CONFLICT','Check every current position and the head assignment.');
    const verified=roster.map(emp=>{
      const placement=placements.get(emp.employee_id);
      const from=getPosition(db,tenant,emp.position_id);
      requireOffice(placement && emp.revision===placement.revision && from.position_id===placement.sourcePositionId &&
        from.revision===placement.sourceRevision && !db.get(`SELECT 1 FROM org_units WHERE tenant_id=? AND active=1
        AND unit_id<>? AND head_employee_id=?`,tenant,unitId,emp.employee_id) &&
        !db.get(`SELECT 1 FROM app_requests WHERE tenant_id=? AND employee_id=? AND state IN ('pending_approval','needs_reconfirmation')`,
          tenant,emp.employee_id),'REVISION_CONFLICT','Resolve pending applications, assignments and roster changes.');
      const to=getPosition(db,tenant,placement.targetPositionId);
      const target=getOrgUnit(db,tenant,to.unit_id);
      requireOffice(to.revision===placement.targetRevision && target.unit_id!==unitId && target.accepting_work &&
        target.system_role!=='org_design' && db.installation(tenant,target.head_employee_id),
        'REVISION_CONFLICT','The receiving position changed or is unavailable.');
      validateTransferEvidenceInput(placement.evidence);
      const facts=resolveTransferModeAndVerify(db,tenant,actor.space_id,principal,emp.employee_id,source,from.position_id,
        target,to.position_id,placement.evidence,true);
      assertFreshTransferEvidence(db,tenant,emp,facts.evidenceSpecs,[unitId,target.unit_id,facts.lcaUnit.unit_id]);
      return {emp,from,to,target,facts};
    });
    for (const {emp,from,to,target,facts} of verified) {
      db.operation(tenant,'service:retirement',unitId+':'+emp.employee_id,{unitId,employeeId:emp.employee_id,approval:input.submissionId},
        ()=>applyPlacement(db,tenant,emp,from,to,source,target,facts));
    }
    db.run('UPDATE positions SET active=0,revision=revision+1,updated_at=? WHERE tenant_id=? AND unit_id=? AND active=1',db.now(),tenant,unitId);
    db.run('UPDATE org_units SET active=0,revision=revision+1,updated_at=? WHERE tenant_id=? AND unit_id=?',db.now(),tenant,unitId);
    assertOrgInvariants(db,tenant);
    return {unitId,active:false,acceptingWork:false};
  });
}
