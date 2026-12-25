import type {
  OrganizationEmployee,
  OrganizationPosition,
  OrganizationUnit,
  TaskDetailResponse,
  TransferEmployeePositionInput,
  TransferEmployeePositionResult,
  TransferEvidence,
} from '../../contracts/api';
import { tNs } from '../../i18n';

export const TRANSFER_DECISION_REASON_MAX_BYTES = 4096;

export type TransferScopeClassification =
  | {
      eligible: false;
      reason: string;
    }
  | {
      eligible: true;
      mode: 'same_manager';
      sourceUnit: OrganizationUnit;
      targetUnit: OrganizationUnit;
      sourcePosition: OrganizationPosition;
      targetPosition: OrganizationPosition;
      sourceHeadId: string | null;
      targetHeadId: string | null;
    }
  | {
      eligible: true;
      mode: 'cross_unit';
      sourceUnit: OrganizationUnit;
      targetUnit: OrganizationUnit;
      sourcePosition: OrganizationPosition;
      targetPosition: OrganizationPosition;
      lcaUnit: OrganizationUnit;
      sourceHeadId: string | null;
      targetHeadId: string | null;
      lcaHeadId: string | null;
    };

export type TransferEvidenceRole =
  | 'bilateral_source'
  | 'bilateral_target'
  | 'bilateral_shared'
  | 'lca_decision';

export interface TransferEvidenceTaskParams {
  role: TransferEvidenceRole;
  employeeId: string;
  sourceUnitId: string;
  sourcePositionId: string;
  targetUnitId: string;
  targetPositionId: string;
  sourceHeadId: string | null;
  targetHeadId: string | null;
  lcaHeadId: string | null;
}

export type BuildTransferEvidenceDraft =
  | {
      kind: 'bilateral';
      sourceTaskId: string;
      expectedSourceTaskRevision: number;
      targetTaskId: string;
      expectedTargetTaskRevision: number;
    }
  | {
      kind: 'lca_decision';
      decisionTaskId: string;
      expectedDecisionTaskRevision: number;
      reason: string;
    };

export interface BuildTransferInputParams {
  operationKey: string;
  employee: Pick<OrganizationEmployee, 'revision'>;
  sourcePosition: Pick<OrganizationPosition, 'positionId' | 'revision'>;
  targetPosition: Pick<OrganizationPosition, 'positionId' | 'revision'>;
  mode: 'same_manager' | 'cross_unit';
  evidence?: BuildTransferEvidenceDraft;
}

/**
 * Finds the lowest common ancestor org unit containing both source and target units.
 */
export function findLowestCommonAncestorUnit(
  units: readonly OrganizationUnit[],
  sourceUnitId: string,
  targetUnitId: string,
): OrganizationUnit | undefined {
  const byId = new Map(units.map(unit => [unit.unitId, unit]));
  const ancestors = new Set<string>();
  let cursor = byId.get(sourceUnitId);
  while (cursor && !ancestors.has(cursor.unitId)) {
    ancestors.add(cursor.unitId);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  if (ancestors.size === 0) return undefined;

  const visited = new Set<string>();
  let candidate = byId.get(targetUnitId);
  while (candidate && !visited.has(candidate.unitId)) {
    if (ancestors.has(candidate.unitId)) return candidate;
    visited.add(candidate.unitId);
    candidate = candidate.parentId ? byId.get(candidate.parentId) : undefined;
  }
  return undefined;
}

/**
 * Resolves the effective unit head employee ID by walking up parent units if needed.
 */
export function effectiveUnitHeadId(
  units: readonly OrganizationUnit[],
  unitId: string,
): string | null {
  const byId = new Map(units.map(unit => [unit.unitId, unit]));
  const visited = new Set<string>();
  let cursor = byId.get(unitId);
  while (cursor && !visited.has(cursor.unitId)) {
    if (typeof cursor.headEmployeeId === 'string' && cursor.headEmployeeId.trim()) {
      return cursor.headEmployeeId;
    }
    visited.add(cursor.unitId);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return null;
}

/**
 * Validates employee/position eligibility and classifies transfer as same-manager or cross-unit.
 */
export function classifyTransferScope(
  units: readonly OrganizationUnit[],
  positions: readonly OrganizationPosition[],
  employees: readonly OrganizationEmployee[],
  employee: OrganizationEmployee,
  targetPositionId: string,
): TransferScopeClassification {
  if (!employee.active) {
    return { eligible: false, reason: tNs('organization', 'positionTransferPlan.inactiveEmployee') };
  }

  const sourcePosition = positions.find(pos => pos.positionId === employee.positionId);
  if (!sourcePosition) {
    return { eligible: false, reason: tNs('organization', 'positionTransferPlan.sourceMissing') };
  }
  if (sourcePosition.active) {
    const activeOccupants = employees.filter(
      row => row.active && row.positionId === sourcePosition.positionId,
    );
    if (activeOccupants.length <= 1) {
      return { eligible: false, reason: tNs('organization', 'positionTransferPlan.lastOccupant') };
    }
  }

  if (!targetPositionId) {
    return { eligible: false, reason: tNs('organization', 'positionTransferPlan.selectTarget') };
  }
  if (targetPositionId === employee.positionId) {
    return { eligible: false, reason: tNs('organization', 'positionTransferPlan.samePosition') };
  }
  const targetPosition = positions.find(pos => pos.positionId === targetPositionId);
  if (!targetPosition || !targetPosition.active) {
    return { eligible: false, reason: tNs('organization', 'positionTransferPlan.targetUnavailable') };
  }

  const sourceUnit = units.find(unit => unit.unitId === sourcePosition.unitId && unit.active);
  const targetUnit = units.find(unit => unit.unitId === targetPosition.unitId && unit.active);
  if (!sourceUnit || !targetUnit) {
    return { eligible: false, reason: tNs('organization', 'positionTransferPlan.unitUnavailable') };
  }

  const sourceHeadId = effectiveUnitHeadId(units, sourceUnit.unitId);
  const targetHeadId = effectiveUnitHeadId(units, targetUnit.unitId);
  if (
    sourceUnit.unitId === targetUnit.unitId ||
    (sourceHeadId !== null && sourceHeadId === targetHeadId)
  ) {
    return {
      eligible: true,
      mode: 'same_manager',
      sourceUnit,
      targetUnit,
      sourcePosition,
      targetPosition,
      sourceHeadId,
      targetHeadId,
    };
  }

  const lcaUnit = findLowestCommonAncestorUnit(units, sourceUnit.unitId, targetUnit.unitId);
  if (!lcaUnit) {
    return { eligible: false, reason: tNs('organization', 'positionTransferPlan.lcaMissing') };
  }
  const lcaHeadId = effectiveUnitHeadId(units, lcaUnit.unitId);
  return {
    eligible: true,
    mode: 'cross_unit',
    sourceUnit,
    targetUnit,
    sourcePosition,
    targetPosition,
    lcaUnit,
    sourceHeadId,
    targetHeadId,
    lcaHeadId,
  };
}

/**
 * Verifies that an accepted task detail satisfies v20 transfer evidence bindings and participant rules.
 */
export function isEligibleTransferEvidenceTask(
  detail: TaskDetailResponse,
  params: TransferEvidenceTaskParams,
): boolean {
  const row = detail?.task;
  if (!row || row.status !== 'accepted') return false;
  if (!Number.isSafeInteger(row.revision) || row.revision < 1) return false;
  if (!Number.isSafeInteger(row.currentReqVersion) || row.currentReqVersion < 1) return false;
  if (!row.latestSubmissionId) return false;

  const isInternal = row.internalOnly === true || detail.parentSummary?.internalOnly === true;
  if (!isInternal || row.originMessageRef !== null) return false;

  const submission = detail.submissions.find(
    item => item.submissionId === row.latestSubmissionId && item.reqVersion === row.currentReqVersion,
  );
  if (!submission) return false;

  const requirement = detail.requirements.find(req => req.reqVersion === row.currentReqVersion);
  const acceptRecord = detail.reviewsAndChanges.find(
    change =>
      change.kind === 'accept' &&
      change.taskRevision === row.revision &&
      change.reqVersion === row.currentReqVersion,
  );
  if (!acceptRecord) return false;

  const allLinks = new Set<string>([
    ...(requirement?.links ?? []),
    ...submission.evidenceLinks,
  ]);
  const employeeLink = `office://employees/${encodeURIComponent(params.employeeId)}`;
  if (!allLinks.has(employeeLink)) return false;

  const sourceLinks = [
    `office://org-units/${encodeURIComponent(params.sourceUnitId)}`,
    `office://departments/${encodeURIComponent(params.sourceUnitId)}`,
    `office://positions/${encodeURIComponent(params.sourcePositionId)}`,
  ];
  const targetLinks = [
    `office://org-units/${encodeURIComponent(params.targetUnitId)}`,
    `office://departments/${encodeURIComponent(params.targetUnitId)}`,
    `office://positions/${encodeURIComponent(params.targetPositionId)}`,
  ];
  if (!sourceLinks.some(link => allLinks.has(link))) return false;
  if (!targetLinks.some(link => allLinks.has(link))) return false;

  const participants = new Set<string>();
  if (typeof submission.submitter.employeeId === 'string' && submission.submitter.employeeId.length > 0) {
    participants.add(submission.submitter.employeeId);
  }
  if (typeof row.reviewer.employeeId === 'string' && row.reviewer.employeeId.length > 0) {
    participants.add(row.reviewer.employeeId);
  }

  if (params.role === 'bilateral_source') {
    return params.sourceHeadId !== null && participants.has(params.sourceHeadId);
  }
  if (params.role === 'bilateral_target') {
    return params.targetHeadId !== null && participants.has(params.targetHeadId);
  }
  if (params.role === 'bilateral_shared') {
    return (
      params.sourceHeadId !== null &&
      params.targetHeadId !== null &&
      participants.has(params.sourceHeadId) &&
      participants.has(params.targetHeadId)
    );
  }
  return params.lcaHeadId !== null && participants.has(params.lcaHeadId);
}

function validTransferDecisionReason(reason: string): { valid: true; trimmed: string } | { valid: false; error: string } {
  const trimmed = reason.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return { valid: false, error: tNs('organization', 'positionTransferPlan.invalidReason') };
  }
  if (new TextEncoder().encode(trimmed).byteLength > TRANSFER_DECISION_REASON_MAX_BYTES) {
    return { valid: false, error: tNs('organization', 'positionTransferPlan.reasonTooLong', { max: TRANSFER_DECISION_REASON_MAX_BYTES }) };
  }
  return { valid: true, trimmed };
}

/**
 * Validates and constructs an idempotent TransferEmployeePositionInput payload.
 */
export function buildTransferEmployeePositionInput(params: BuildTransferInputParams): TransferEmployeePositionInput {
  if (!params.operationKey.trim()) {
    throw new Error(tNs('organization', 'positionTransferPlan.missingOpKey'));
  }
  if (!Number.isSafeInteger(params.employee.revision) || params.employee.revision < 1) {
    throw new Error(tNs('organization', 'positionTransferPlan.invalidEmpRev'));
  }
  if (!params.targetPosition.positionId) {
    throw new Error(tNs('organization', 'positionTransferPlan.missingTargetId'));
  }

  let evidence: TransferEvidence | undefined;
  if (params.mode === 'cross_unit') {
    if (!params.evidence) {
      throw new Error(tNs('organization', 'positionTransferPlan.missingEvidence'));
    }
    if (params.evidence.kind === 'bilateral') {
      const { sourceTaskId, expectedSourceTaskRevision, targetTaskId, expectedTargetTaskRevision } = params.evidence;
      if (!sourceTaskId.trim() || !targetTaskId.trim()) {
        throw new Error(tNs('organization', 'positionTransferPlan.missingBilateralTasks'));
      }
      if (
        !Number.isSafeInteger(expectedSourceTaskRevision) ||
        expectedSourceTaskRevision < 1 ||
        !Number.isSafeInteger(expectedTargetTaskRevision) ||
        expectedTargetTaskRevision < 1
      ) {
        throw new Error(tNs('organization', 'positionTransferPlan.invalidConfirmRev'));
      }
      if (sourceTaskId === targetTaskId && expectedSourceTaskRevision !== expectedTargetTaskRevision) {
        throw new Error(tNs('organization', 'positionTransferPlan.sharedRevMismatch'));
      }
      evidence = {
        kind: 'bilateral',
        sourceTaskId,
        expectedSourceTaskRevision,
        targetTaskId,
        expectedTargetTaskRevision,
      };
    } else {
      const { decisionTaskId, expectedDecisionTaskRevision, reason } = params.evidence;
      if (!decisionTaskId.trim()) {
        throw new Error(tNs('organization', 'positionTransferPlan.missingDecisionTask'));
      }
      if (!Number.isSafeInteger(expectedDecisionTaskRevision) || expectedDecisionTaskRevision < 1) {
        throw new Error(tNs('organization', 'positionTransferPlan.invalidDecisionRev'));
      }
      const checkedReason = validTransferDecisionReason(reason);
      if (!checkedReason.valid) {
        throw new Error(checkedReason.error);
      }
      evidence = {
        kind: 'lca_decision',
        decisionTaskId,
        expectedDecisionTaskRevision,
        reason: checkedReason.trimmed,
      };
    }
  }

  return {
    operationKey: params.operationKey,
    targetPositionId: params.targetPosition.positionId,
    expectedEmployeeRevision: params.employee.revision,
    ...(Number.isSafeInteger(params.sourcePosition.revision) && params.sourcePosition.revision >= 1
      ? { expectedSourcePositionRevision: params.sourcePosition.revision }
      : {}),
    ...(Number.isSafeInteger(params.targetPosition.revision) && params.targetPosition.revision >= 1
      ? { expectedTargetPositionRevision: params.targetPosition.revision }
      : {}),
    ...(evidence ? { evidence } : {}),
  };
}

/**
 * Verifies the server receipt matches the requested employee, target position, and advanced revision.
 */
export function validateTransferReceipt(
  receipt: TransferEmployeePositionResult | undefined,
  employeeId: string,
  targetPositionId: string,
  expectedEmployeeRevision: number,
): boolean {
  return Boolean(
    receipt &&
      receipt.employeeId === employeeId &&
      receipt.positionId === targetPositionId &&
      Number.isSafeInteger(receipt.revision) &&
      receipt.revision >= expectedEmployeeRevision + 1,
  );
}
