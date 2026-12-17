import type {
  ApplyUnitHandoffInput,
  CancelUnitHandoffInput,
  InitiateUnitHandoffInput,
  OrganizationEmployee,
  OrganizationUnit,
  UnitHandoff,
} from '../../contracts/api';

export const HANDOFF_REASON_MAX_BYTES = 4096;

function validateOptionalHandoffReason(
  reason: string | undefined,
): { valid: true; trimmed?: string } | { valid: false; error: string } {
  if (reason === undefined) return { valid: true };
  if (reason.includes('\0')) {
    return { valid: false, error: '说明中不能包含空字符。' };
  }
  const trimmed = reason.trim();
  if (!trimmed) return { valid: true };
  if (new TextEncoder().encode(trimmed).byteLength > HANDOFF_REASON_MAX_BYTES) {
    return { valid: false, error: `说明最多 ${HANDOFF_REASON_MAX_BYTES} 个 UTF-8 字节。` };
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
      const nameCmp = a.displayName.localeCompare(b.displayName, 'zh-CN');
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
      const nameCmp = a.displayName.localeCompare(b.displayName, 'zh-CN');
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
    blockers.push('当前单元负责人已不再是发起交接时的原负责人，需取消后重新发起。');
  }
  if (!readiness.incomingActive) {
    blockers.push('拟接任负责人已离职或停用，无法应用本次交接。');
  }
  if (!readiness.incomingHasOfficeInstallation) {
    blockers.push('拟接任负责人尚未启用 Office 安装，暂不能接管单元职责。');
  }
  if (readiness.unacceptedRequiredTaskIds.length > 0) {
    blockers.push(`仍有 ${readiness.unacceptedRequiredTaskIds.length} 项必需交接任务尚未完成验收。`);
  }
  if (readiness.mismatchedRequiredTaskIds.length > 0) {
    blockers.push(`有 ${readiness.mismatchedRequiredTaskIds.length} 项必需交接任务的办理人或验收人与当前范围不匹配。`);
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
    throw new Error('缺少发起交接的 operationKey。');
  }
  if (!params.unit.active) {
    throw new Error('已停用单元不能发起负责人交接。');
  }
  if (!Number.isSafeInteger(params.unit.revision) || params.unit.revision < 1) {
    throw new Error('单元修订号无效，请刷新后重试。');
  }
  if (!params.incomingEmployeeId.trim()) {
    throw new Error('请选择接任负责人。');
  }
  if (params.incomingEmployeeId === params.unit.headEmployeeId) {
    throw new Error('接任负责人不能与现任负责人相同。');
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
    throw new Error('缺少应用交接的 operationKey。');
  }
  if (!params.unit.active) {
    throw new Error('当前单元已停用，无法应用交接。');
  }
  if (params.handoff.state !== 'preparing') {
    throw new Error('仅处于准备中的交接记录可以应用。');
  }
  if (!params.handoff.readiness.readyToApply) {
    throw new Error('交接就绪检查尚未全部通过。');
  }
  if (
    !Number.isSafeInteger(params.handoff.revision) ||
    params.handoff.revision < 1 ||
    !Number.isSafeInteger(params.unit.revision) ||
    params.unit.revision < 1
  ) {
    throw new Error('交接或单元修订号无效，请刷新后重试。');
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
    throw new Error('缺少取消交接的 operationKey。');
  }
  if (params.handoff.state !== 'preparing') {
    throw new Error('仅处于准备中的交接记录可以取消。');
  }
  if (!Number.isSafeInteger(params.handoff.revision) || params.handoff.revision < 1) {
    throw new Error('交接修订号无效，请刷新后重试。');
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
