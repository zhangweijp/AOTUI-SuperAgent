import type {
  ApplyUnitHandoffInput,
  CancelUnitHandoffInput,
  InitiateUnitHandoffInput,
  OrganizationEmployee,
  OrganizationUnit,
  UnitHandoff,
} from '../../contracts/api';
import { tNs } from '../../i18n';
import { compareLocaleText } from '../../i18n/format';

export const HANDOFF_REASON_MAX_BYTES = 4096;

function validateOptionalHandoffReason(
  reason: string | undefined,
): { valid: true; trimmed?: string } | { valid: false; error: string } {
  if (reason === undefined) return { valid: true };
  if (reason.includes('\0')) {
    return { valid: false, error: tNs('organization', 'unitHandoffPlan.reasonNullChar') };
  }
  const trimmed = reason.trim();
  if (!trimmed) return { valid: true };
  if (new TextEncoder().encode(trimmed).byteLength > HANDOFF_REASON_MAX_BYTES) {
    return { valid: false, error: tNs('organization', 'unitHandoffPlan.reasonTooLong', { max: HANDOFF_REASON_MAX_BYTES }) };
  }
  return { valid: true, trimmed };
}

/**
 * Selects the currently active ('preparing') unit handoff for the target org unit.
 */
export function selectActiveUnitHandoff(
  handoffs: readonly UnitHandoff[],
  unitId: string,
): UnitHandoff | undefined {
  return handoffs.find(handoff => handoff.unitId === unitId && handoff.state === 'preparing');
}

/**
 * Returns active employee candidates eligible to take over as unit head (same-unit members first).
 */
export function eligibleIncomingHeadCandidates(
  employees: readonly OrganizationEmployee[],
  unit: Pick<OrganizationUnit, 'unitId' | 'headEmployeeId'>,
): OrganizationEmployee[] {
  return employees
    .filter(emp => emp.active && emp.employeeId !== unit.headEmployeeId)
    .sort((a, b) => {
      const aSameUnit = a.unitId === unit.unitId ? 0 : 1;
      const bSameUnit = b.unitId === unit.unitId ? 0 : 1;
      if (aSameUnit !== bSameUnit) return aSameUnit - bSameUnit;
      const nameCmp = compareLocaleText(a.displayName, b.displayName);
      return nameCmp !== 0 ? nameCmp : a.employeeId.localeCompare(b.employeeId);
    });
}

/**
 * Returns active employee candidates who may receive coordination awareness tasks for a handoff.
 */
export function eligibleCoordinationCandidates(
  employees: readonly OrganizationEmployee[],
  outgoingEmployeeId: string,
  incomingEmployeeId: string,
): OrganizationEmployee[] {
  return employees
    .filter(
      emp =>
        emp.active &&
        emp.employeeId !== outgoingEmployeeId &&
        emp.employeeId !== incomingEmployeeId,
    )
    .sort((a, b) => {
      const nameCmp = compareLocaleText(a.displayName, b.displayName);
      return nameCmp !== 0 ? nameCmp : a.employeeId.localeCompare(b.employeeId);
    });
}

/**
 * Translates unit handoff readiness flags into human-readable blocker descriptions.
 */
export function describeHandoffReadinessBlockers(handoff: UnitHandoff): string[] {
  const { readiness } = handoff;
  const blockers: string[] = [];
  if (!readiness.unitHeadMatchesOutgoing) {
    blockers.push(tNs('organization', 'unitHandoffPlan.blockerHeadMismatch'));
  }
  if (!readiness.incomingActive) {
    blockers.push(tNs('organization', 'unitHandoffPlan.blockerIncomingInactive'));
  }
  if (!readiness.incomingHasOfficeInstallation) {
    blockers.push(tNs('organization', 'unitHandoffPlan.blockerNoOffice'));
  }
  if (readiness.unacceptedRequiredTaskIds.length > 0) {
    blockers.push(tNs('organization', 'unitHandoffPlan.blockerUnacceptedTasks', { count: readiness.unacceptedRequiredTaskIds.length }));
  }
  if (readiness.mismatchedRequiredTaskIds.length > 0) {
    blockers.push(tNs('organization', 'unitHandoffPlan.blockerMismatchedTasks', { count: readiness.mismatchedRequiredTaskIds.length }));
  }
  return blockers;
}

/**
 * Validates and constructs an idempotent InitiateUnitHandoffInput payload.
 */
export function buildInitiateUnitHandoffInput(params: {
  operationKey: string;
  handoffId?: string;
  unit: Pick<OrganizationUnit, 'unitId' | 'headEmployeeId' | 'revision' | 'active'>;
  incomingEmployeeId: string;
  reason?: string;
  coordinationEmployeeIds?: readonly string[];
}): InitiateUnitHandoffInput {
  if (!params.operationKey.trim()) {
    throw new Error(tNs('organization', 'unitHandoffPlan.missingInitiateKey'));
  }
  if (!params.unit.active) {
    throw new Error(tNs('organization', 'unitHandoffPlan.unitInactiveInitiate'));
  }
  if (!Number.isSafeInteger(params.unit.revision) || params.unit.revision < 1) {
    throw new Error(tNs('organization', 'unitHandoffPlan.invalidUnitRev'));
  }
  if (!params.incomingEmployeeId.trim()) {
    throw new Error(tNs('organization', 'unitHandoffPlan.missingIncoming'));
  }
  if (params.incomingEmployeeId === params.unit.headEmployeeId) {
    throw new Error(tNs('organization', 'unitHandoffPlan.sameHead'));
  }
  const checkedReason = validateOptionalHandoffReason(params.reason);
  if (!checkedReason.valid) {
    throw new Error(checkedReason.error);
  }

  const coordinationEmployeeIds = params.coordinationEmployeeIds
    ? [
        ...new Set(
          params.coordinationEmployeeIds.filter(
            id =>
              id.trim().length > 0 &&
              id !== params.unit.headEmployeeId &&
              id !== params.incomingEmployeeId,
          ),
        ),
      ].sort()
    : undefined;

  return {
    operationKey: params.operationKey,
    ...(params.handoffId ? { handoffId: params.handoffId } : {}),
    unitId: params.unit.unitId,
    incomingEmployeeId: params.incomingEmployeeId,
    expectedUnitRevision: params.unit.revision,
    ...(checkedReason.trimmed ? { reason: checkedReason.trimmed } : {}),
    ...(coordinationEmployeeIds && coordinationEmployeeIds.length > 0
      ? { coordinationEmployeeIds }
      : {}),
  };
}

/**
 * Validates and constructs an idempotent ApplyUnitHandoffInput payload.
 */
export function buildApplyUnitHandoffInput(params: {
  operationKey: string;
  handoff: Pick<UnitHandoff, 'state' | 'revision' | 'readiness'>;
  unit: Pick<OrganizationUnit, 'revision' | 'active'>;
}): ApplyUnitHandoffInput {
  if (!params.operationKey.trim()) {
    throw new Error(tNs('organization', 'unitHandoffPlan.missingApplyKey'));
  }
  if (!params.unit.active) {
    throw new Error(tNs('organization', 'unitHandoffPlan.unitInactiveApply'));
  }
  if (params.handoff.state !== 'preparing') {
    throw new Error(tNs('organization', 'unitHandoffPlan.onlyPreparingApply'));
  }
  if (!params.handoff.readiness.readyToApply) {
    throw new Error(tNs('organization', 'unitHandoffPlan.notReady'));
  }
  if (
    !Number.isSafeInteger(params.handoff.revision) ||
    params.handoff.revision < 1 ||
    !Number.isSafeInteger(params.unit.revision) ||
    params.unit.revision < 1
  ) {
    throw new Error(tNs('organization', 'unitHandoffPlan.invalidApplyRev'));
  }
  return {
    operationKey: params.operationKey,
    expectedHandoffRevision: params.handoff.revision,
    expectedUnitRevision: params.unit.revision,
  };
}

/**
 * Validates and constructs an idempotent CancelUnitHandoffInput payload.
 */
export function buildCancelUnitHandoffInput(params: {
  operationKey: string;
  handoff: Pick<UnitHandoff, 'state' | 'revision'>;
  reason?: string;
}): CancelUnitHandoffInput {
  if (!params.operationKey.trim()) {
    throw new Error(tNs('organization', 'unitHandoffPlan.missingCancelKey'));
  }
  if (params.handoff.state !== 'preparing') {
    throw new Error(tNs('organization', 'unitHandoffPlan.onlyPreparingCancel'));
  }
  if (!Number.isSafeInteger(params.handoff.revision) || params.handoff.revision < 1) {
    throw new Error(tNs('organization', 'unitHandoffPlan.invalidCancelRev'));
  }
  const checkedReason = validateOptionalHandoffReason(params.reason);
  if (!checkedReason.valid) {
    throw new Error(checkedReason.error);
  }
  return {
    operationKey: params.operationKey,
    expectedHandoffRevision: params.handoff.revision,
    ...(checkedReason.trimmed ? { reason: checkedReason.trimmed } : {}),
  };
}
