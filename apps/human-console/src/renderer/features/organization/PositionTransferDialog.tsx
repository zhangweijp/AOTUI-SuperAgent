import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface, SegmentedControl } from '../../components/glass';
import type {
  OrganizationEmployee,
  OrganizationPosition,
  OrganizationUnit,
  TaskDetailResponse,
  TaskTreeItem,
  TransferEmployeePositionInput,
  TransferEmployeePositionResult,
} from '../../contracts/api';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import {
  buildTransferEmployeePositionInput,
  classifyTransferScope,
  isEligibleTransferEvidenceTask,
  TRANSFER_DECISION_REASON_MAX_BYTES,
  validateTransferReceipt,
  type BuildTransferEvidenceDraft,
} from './position-transfer-plan';

export interface PositionTransferDialogProps {
  tenantId: string;
  employee: OrganizationEmployee;
  units: readonly OrganizationUnit[];
  positions: readonly OrganizationPosition[];
  employees: readonly OrganizationEmployee[];
  onTransferred?: (result: TransferEmployeePositionResult) => void;
  onClose: () => void;
}

type EvidenceMode = 'bilateral' | 'lca_decision';

function formatAppNames(apps: readonly string[]): string {
  if (apps.length === 0) return '无';
  return apps.map(id => (id === 'office' ? 'Office' : id === 'memory' ? 'Memory' : id)).join('、');
}

export function PositionTransferDialog({
  tenantId,
  employee,
  units,
  positions,
  employees,
  onTransferred,
  onClose,
}: PositionTransferDialogProps) {
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const [originalTenantId] = useState(tenantId);
  const [originalEmployeeRevision] = useState(employee.revision);
  const [targetPositionId, setTargetPositionId] = useState('');
  const [evidenceMode, setEvidenceMode] = useState<EvidenceMode>('bilateral');
  const [sharedBilateralTask, setSharedBilateralTask] = useState(false);
  const [sourceTaskId, setSourceTaskId] = useState('');
  const [targetTaskId, setTargetTaskId] = useState('');
  const [decisionTaskId, setDecisionTaskId] = useState('');
  const [decisionReason, setDecisionReason] = useState('');
  const [cursor, setCursor] = useState<string>();
  const [doneResult, setDoneResult] = useState<TransferEmployeePositionResult>();

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const employeeNameMap = useMemo(
    () => new Map(employees.map(emp => [emp.employeeId, emp.displayName])),
    [employees],
  );
  const unitNameMap = useMemo(
    () => new Map(units.map(unit => [unit.unitId, unit.name])),
    [units],
  );
  const nameOf = (employeeId: string | null) =>
    employeeId ? (employeeNameMap.get(employeeId) ?? employeeId) : '未指定';

  const sourcePosition = positions.find(pos => pos.positionId === employee.positionId);
  const activePositionsByUnit = useMemo(() => {
    const groups = new Map<string, OrganizationPosition[]>();
    for (const pos of positions) {
      if (!pos.active || pos.positionId === employee.positionId) continue;
      const unit = units.find(u => u.unitId === pos.unitId && u.active);
      if (!unit) continue;
      const list = groups.get(unit.unitId) ?? [];
      list.push(pos);
      groups.set(unit.unitId, list);
    }
    return [...groups.entries()].map(([unitId, list]) => ({
      unitId,
      unitName: unitNameMap.get(unitId) ?? unitId,
      positions: list,
    }));
  }, [employee.positionId, positions, unitNameMap, units]);

  const scope = useMemo(
    () => classifyTransferScope(units, positions, employees, employee, targetPositionId),
    [employee, employees, positions, targetPositionId, units],
  );
  const precheck = useMemo(() => {
    const firstTarget = activePositionsByUnit[0]?.positions[0]?.positionId ?? '';
    return firstTarget ? classifyTransferScope(units, positions, employees, employee, firstTarget) : undefined;
  }, [activePositionsByUnit, employee, employees, positions, units]);

  const needsCrossUnitEvidence = scope.eligible && scope.mode === 'cross_unit';
  const taskListQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'tasks', 'position-transfer-accepted', cursor),
    enabled: Boolean(client && needsCrossUnitEvidence && !doneResult),
    refetchOnMount: 'always',
    queryFn: ({ signal }) =>
      client!.listTaskTree(tenantId, { status: 'accepted', limit: 50, cursor }, { signal }),
  });

  const candidateTasks = useMemo<TaskTreeItem[]>(() => {
    const items = taskListQuery.data?.items ?? [];
    return items.filter(item => item.originMessageRef === null && (item.internalOnly === true || item.parentId !== null));
  }, [taskListQuery.data]);

  const activeSourceTaskId = evidenceMode === 'bilateral' ? sourceTaskId : '';
  const activeTargetTaskId = evidenceMode === 'bilateral' ? (sharedBilateralTask ? sourceTaskId : targetTaskId) : '';
  const activeDecisionTaskId = evidenceMode === 'lca_decision' ? decisionTaskId : '';

  const sourceDetailQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'tasks', 'transfer-detail', activeSourceTaskId),
    enabled: Boolean(client && needsCrossUnitEvidence && activeSourceTaskId && !doneResult),
    refetchOnMount: 'always',
    queryFn: ({ signal }) => client!.getTaskDetail(tenantId, activeSourceTaskId, { signal }),
  });

  const targetDetailQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'tasks', 'transfer-detail', activeTargetTaskId),
    enabled: Boolean(
      client && needsCrossUnitEvidence && !sharedBilateralTask && activeTargetTaskId && !doneResult,
    ),
    refetchOnMount: 'always',
    queryFn: ({ signal }) => client!.getTaskDetail(tenantId, activeTargetTaskId, { signal }),
  });

  const decisionDetailQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'tasks', 'transfer-detail', activeDecisionTaskId),
    enabled: Boolean(client && needsCrossUnitEvidence && activeDecisionTaskId && !doneResult),
    refetchOnMount: 'always',
    queryFn: ({ signal }) => client!.getTaskDetail(tenantId, activeDecisionTaskId, { signal }),
  });

  const transferMutation = useMutation({
    retry: false,
    mutationFn: async (input: TransferEmployeePositionInput) => {
      const signal = getTenantSignal();
      signal.throwIfAborted();
      if (
        !client?.transferEmployeePosition ||
        useUiStore.getState().activeTenantId !== originalTenantId ||
        tenantId !== originalTenantId
      ) {
        throw new Error('当前公司已切换，无法办理调岗。');
      }
      const receipt = await client.transferEmployeePosition(tenantId, employee.employeeId, input, { signal });
      if (!validateTransferReceipt(receipt, employee.employeeId, input.targetPositionId, input.expectedEmployeeRevision)) {
        throw new ApiClientError(502, {
          code: 'INTERNAL_ERROR',
          message: '调岗回执待核实。原参数已保留，请按原参数重试。',
          retryable: true,
        });
      }
      return receipt;
    },
    onSuccess: async receipt => {
      setDoneResult(receipt);
      for (const domain of ['organization', 'tasks', 'overview', 'governance_host'] as const) {
        await queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, domain) });
      }
      onTransferred?.(receipt);
    },
    onError: error => {
      if (error instanceof ApiClientError && error.code === 'REVISION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') });
      }
    },
  });

  const retryInput =
    transferMutation.isError &&
    (!(transferMutation.error instanceof ApiClientError) ||
      transferMutation.error.status === 0 ||
      transferMutation.error.status >= 500)
      ? transferMutation.variables
      : undefined;

  const sourceDetail: TaskDetailResponse | undefined =
    sourceDetailQuery.isSuccess && sourceDetailQuery.data.task.taskId === activeSourceTaskId
      ? sourceDetailQuery.data
      : undefined;
  const targetDetail: TaskDetailResponse | undefined = sharedBilateralTask
    ? sourceDetail
    : targetDetailQuery.isSuccess && targetDetailQuery.data.task.taskId === activeTargetTaskId
      ? targetDetailQuery.data
      : undefined;
  const decisionDetail: TaskDetailResponse | undefined =
    decisionDetailQuery.isSuccess && decisionDetailQuery.data.task.taskId === activeDecisionTaskId
      ? decisionDetailQuery.data
      : undefined;

  const sourceTaskValid = Boolean(
    scope.eligible &&
      scope.mode === 'cross_unit' &&
      sourceDetail &&
      isEligibleTransferEvidenceTask(sourceDetail, {
        role: sharedBilateralTask ? 'bilateral_shared' : 'bilateral_source',
        employeeId: employee.employeeId,
        sourceUnitId: scope.sourceUnit.unitId,
        sourcePositionId: scope.sourcePosition.positionId,
        targetUnitId: scope.targetUnit.unitId,
        targetPositionId: scope.targetPosition.positionId,
        sourceHeadId: scope.sourceHeadId,
        targetHeadId: scope.targetHeadId,
        lcaHeadId: scope.lcaHeadId,
      }),
  );

  const targetTaskValid = Boolean(
    scope.eligible &&
      scope.mode === 'cross_unit' &&
      (sharedBilateralTask
        ? sourceTaskValid
        : targetDetail &&
          isEligibleTransferEvidenceTask(targetDetail, {
            role: 'bilateral_target',
            employeeId: employee.employeeId,
            sourceUnitId: scope.sourceUnit.unitId,
            sourcePositionId: scope.sourcePosition.positionId,
            targetUnitId: scope.targetUnit.unitId,
            targetPositionId: scope.targetPosition.positionId,
            sourceHeadId: scope.sourceHeadId,
            targetHeadId: scope.targetHeadId,
            lcaHeadId: scope.lcaHeadId,
          })),
  );

  const decisionTaskValid = Boolean(
    scope.eligible &&
      scope.mode === 'cross_unit' &&
      decisionDetail &&
      isEligibleTransferEvidenceTask(decisionDetail, {
        role: 'lca_decision',
        employeeId: employee.employeeId,
        sourceUnitId: scope.sourceUnit.unitId,
        sourcePositionId: scope.sourcePosition.positionId,
        targetUnitId: scope.targetUnit.unitId,
        targetPositionId: scope.targetPosition.positionId,
        sourceHeadId: scope.sourceHeadId,
        targetHeadId: scope.targetHeadId,
        lcaHeadId: scope.lcaHeadId,
      }),
  );

  const trimmedReason = decisionReason.trim();
  const reasonBytesOk =
    Boolean(trimmedReason) &&
    !trimmedReason.includes('\0') &&
    new TextEncoder().encode(trimmedReason).byteLength <= TRANSFER_DECISION_REASON_MAX_BYTES;

  const staleEmployee = employee.revision !== originalEmployeeRevision;
  const supported = Boolean(client?.transferEmployeePosition);
  const crossUnitReady =
    !needsCrossUnitEvidence ||
    (evidenceMode === 'bilateral'
      ? sourceTaskValid && targetTaskValid
      : decisionTaskValid && reasonBytesOk);
  const canSubmit =
    !transferMutation.isPending &&
    !doneResult &&
    supported &&
    !staleEmployee &&
    scope.eligible &&
    crossUnitReady;

  const omitsMemory = Boolean(
    scope.eligible &&
      sourcePosition?.apps.includes('memory') &&
      !scope.targetPosition.apps.includes('memory'),
  );

  function openTaskInDrawer(taskId: string) {
    if (useUiStore.getState().activeTenantId !== originalTenantId) return;
    useUiStore.getState().setActiveTab('tasks');
    useUiStore.getState().openTaskDrawer(taskId);
    onClose();
  }

  function handleSubmit() {
    if (transferMutation.isPending || doneResult || !supported || tenantId !== originalTenantId) return;
    if (retryInput) {
      transferMutation.mutate(retryInput);
      return;
    }
    if (!canSubmit || !scope.eligible) return;

    let evidenceDraft: BuildTransferEvidenceDraft | undefined;
    if (scope.mode === 'cross_unit') {
      if (evidenceMode === 'bilateral') {
        if (!sourceDetail || !targetDetail) return;
        evidenceDraft = {
          kind: 'bilateral',
          sourceTaskId: sourceDetail.task.taskId,
          expectedSourceTaskRevision: sourceDetail.task.revision,
          targetTaskId: targetDetail.task.taskId,
          expectedTargetTaskRevision: targetDetail.task.revision,
        };
      } else {
        if (!decisionDetail) return;
        evidenceDraft = {
          kind: 'lca_decision',
          decisionTaskId: decisionDetail.task.taskId,
          expectedDecisionTaskRevision: decisionDetail.task.revision,
          reason: decisionReason,
        };
      }
    }

    const input = buildTransferEmployeePositionInput({
      operationKey: createOperationKey(),
      employee,
      sourcePosition: scope.sourcePosition,
      targetPosition: scope.targetPosition,
      mode: scope.mode,
      evidence: evidenceDraft,
    });
    transferMutation.mutate(input);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="m-auto w-[min(640px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35"
      style={{ background: 'var(--canvas-bg)' }}
      onCancel={event => {
        event.preventDefault();
        if (!transferMutation.isPending) onClose();
      }}
    >
      <GlassSurface variant="sheet" className="space-y-4 p-5">
        <header className="flex items-center justify-between gap-2">
          <div>
            <h2 id={titleId} className="font-display text-[17px] font-semibold">
              {employee.displayName} · 岗位调整
            </h2>
            <p className="text-[12px] text-[var(--text-secondary)]">
              当前岗位：{employee.unitName} · {employee.positionName}
              {sourcePosition ? `（应用：${formatAppNames(sourcePosition.apps)}）` : ''}
            </p>
          </div>
          <GlassButton
            variant="ghost"
            size="sm"
            disabled={transferMutation.isPending}
            onClick={onClose}
          >
            关闭
          </GlassButton>
        </header>

        {doneResult ? (
          <div className="space-y-3 text-sm">
            <p role="status" className="font-medium">
              已完成调岗：现所属「{unitNameMap.get(doneResult.unitId) ?? doneResult.unitId}」
              （员工修订 {doneResult.revision}）。
            </p>
            {doneResult.reconfirmationRequiredAppIds.length > 0 && (
              <p className="text-[var(--text-secondary)]">
                以下个人应用需员工本人重新申请确认并由新直属上级审批后恢复启用：
                {formatAppNames(doneResult.reconfirmationRequiredAppIds)}。
              </p>
            )}
            {doneResult.coveredByNewPositionAppIds.length > 0 && (
              <p className="text-[var(--text-secondary)]">
                以下应用由新岗位配备直接延续：
                {formatAppNames(doneResult.coveredByNewPositionAppIds)}。
              </p>
            )}
            <div className="flex justify-end">
              <GlassButton variant="prominent" onClick={onClose}>
                完成
              </GlassButton>
            </div>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={event => {
              event.preventDefault();
              handleSubmit();
            }}
          >
            {precheck && !precheck.eligible && (
              <p role="alert" className="text-sm">
                {precheck.reason}
              </p>
            )}
            {(employee.isCompanyHead || employee.managedUnitIds.length > 0) && (
              <p role="status" className="rounded-lg border border-current/15 p-3 text-[12.5px] text-[var(--text-secondary)]">
                提示：该员工同时担任单元负责人。岗位调整不会自动变更单元负责人任命；如需变更负责人，请另行在单元页办理负责人交接。
              </p>
            )}
            {staleEmployee && (
              <p role="alert" className="text-sm">
                员工当前任职版本已变化，请关闭对话框并重新打开。
              </p>
            )}

            <label className="block space-y-1.5 text-sm">
              <span>目标岗位</span>
              <select
                className="apple-input block w-full px-3 py-2"
                value={targetPositionId}
                disabled={transferMutation.isPending || Boolean(retryInput) || staleEmployee}
                onChange={event => {
                  transferMutation.reset();
                  setTargetPositionId(event.currentTarget.value);
                  setSourceTaskId('');
                  setTargetTaskId('');
                  setDecisionTaskId('');
                }}
              >
                <option value="">选择目标岗位…</option>
                {activePositionsByUnit.map(group => (
                  <optgroup key={group.unitId} label={group.unitName}>
                    {group.positions.map(pos => (
                      <option key={pos.positionId} value={pos.positionId}>
                        {pos.name}（应用：{formatAppNames(pos.apps)}）
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>

            {targetPositionId && !scope.eligible && (
              <p role="alert" className="text-sm">
                {scope.reason}
              </p>
            )}

            {scope.eligible && (
              <section className="space-y-2 rounded-lg border border-current/15 p-3 text-sm">
                <p className="font-medium">
                  {scope.mode === 'same_manager' ? '同主管 / 单元内调岗' : '跨单元调岗'}
                </p>
                <p className="text-[12.5px] text-[var(--text-secondary)]">
                  调出：{scope.sourceUnit.name}（负责人 {nameOf(scope.sourceHeadId)}）→ 调入：
                  {scope.targetUnit.name}（负责人 {nameOf(scope.targetHeadId)}）
                  {scope.mode === 'cross_unit' &&
                    ` · 最近共同上级：${scope.lcaUnit.name}（${nameOf(scope.lcaHeadId)}）`}
                </p>
                {omitsMemory && (
                  <p className="text-[12.5px] text-[var(--text-secondary)]">
                    提示：目标岗位未配备 Memory。若员工曾获批个人 Memory，跨主管变更将先暂停使用，待本人重申并经新主管批准后恢复（数据文件保留）；未重批则仅停止运行。
                  </p>
                )}
              </section>
            )}

            {scope.eligible && scope.mode === 'cross_unit' && (
              <section className="space-y-3 rounded-lg border border-current/15 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">跨单元调岗依据</span>
                  <SegmentedControl
                    size="sm"
                    ariaLabel="跨单元调岗依据方式"
                    value={evidenceMode}
                    onChange={next => {
                      transferMutation.reset();
                      setEvidenceMode(next);
                    }}
                    options={[
                      { id: 'bilateral', label: '双方负责人确认' },
                      { id: 'lca_decision', label: '共同上级裁决' },
                    ]}
                  />
                </div>

                {taskListQuery.isPending && (
                  <p role="status" className="text-[12.5px]">
                    正在读取已验收的内部协作任务…
                  </p>
                )}
                {taskListQuery.isError && (
                  <p role="alert" className="text-[12.5px]">
                    无法读取已验收任务列表。{' '}
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      onClick={() => void taskListQuery.refetch()}
                    >
                      重试
                    </GlassButton>
                  </p>
                )}

                {evidenceMode === 'bilateral' ? (
                  <div className="space-y-3">
                    <label className="flex items-center gap-2 text-[12.5px]">
                      <input
                        type="checkbox"
                        checked={sharedBilateralTask}
                        disabled={transferMutation.isPending || Boolean(retryInput)}
                        onChange={event => {
                          setSharedBilateralTask(event.currentTarget.checked);
                          if (event.currentTarget.checked) setTargetTaskId('');
                        }}
                      />
                      调出与调入共用同一份双方确认任务
                    </label>

                    <div className="space-y-1">
                      <label className="block space-y-1">
                        <span>
                          {sharedBilateralTask
                            ? '双方共同确认任务（已验收内部任务）'
                            : `调出方确认任务（需 ${nameOf(scope.sourceHeadId)} 参与）`}
                        </span>
                        <select
                          className="apple-input block w-full px-3 py-2"
                          value={sourceTaskId}
                          disabled={transferMutation.isPending || Boolean(retryInput)}
                          onChange={event => setSourceTaskId(event.currentTarget.value)}
                        >
                          <option value="">选择已验收内部任务…</option>
                          {candidateTasks.map(task => (
                            <option key={task.taskId} value={task.taskId}>
                              {task.title}（修订 {task.revision} · {task.taskId}）
                            </option>
                          ))}
                        </select>
                      </label>
                      {activeSourceTaskId && sourceDetailQuery.isSuccess && !sourceTaskValid && (
                        <p role="alert" className="text-[12px]">
                          该任务缺少目标员工/调出/调入绑定，或未包含相应负责人的当前提交与验收。
                        </p>
                      )}
                      {activeSourceTaskId && (
                        <GlassButton
                          size="sm"
                          variant="ghost"
                          onClick={() => openTaskInDrawer(activeSourceTaskId)}
                        >
                          查看任务
                        </GlassButton>
                      )}
                    </div>

                    {!sharedBilateralTask && (
                      <div className="space-y-1">
                        <label className="block space-y-1">
                          <span>调入方确认任务（需 {nameOf(scope.targetHeadId)} 参与）</span>
                          <select
                            className="apple-input block w-full px-3 py-2"
                            value={targetTaskId}
                            disabled={transferMutation.isPending || Boolean(retryInput)}
                            onChange={event => setTargetTaskId(event.currentTarget.value)}
                          >
                            <option value="">选择已验收内部任务…</option>
                            {candidateTasks.map(task => (
                              <option key={task.taskId} value={task.taskId}>
                                {task.title}（修订 {task.revision} · {task.taskId}）
                              </option>
                            ))}
                          </select>
                        </label>
                        {activeTargetTaskId && targetDetailQuery.isSuccess && !targetTaskValid && (
                          <p role="alert" className="text-[12px]">
                            该任务缺少完整双向绑定，或未由调入单元负责人参与提交/验收。
                          </p>
                        )}
                        {activeTargetTaskId && (
                          <GlassButton
                            size="sm"
                            variant="ghost"
                            onClick={() => openTaskInDrawer(activeTargetTaskId)}
                          >
                            查看任务
                          </GlassButton>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <label className="block space-y-1">
                        <span>
                          最近共同上级裁决任务（需 {scope.lcaUnit.name} 负责人{' '}
                          {nameOf(scope.lcaHeadId)} 参与）
                        </span>
                        <select
                          className="apple-input block w-full px-3 py-2"
                          value={decisionTaskId}
                          disabled={transferMutation.isPending || Boolean(retryInput)}
                          onChange={event => setDecisionTaskId(event.currentTarget.value)}
                        >
                          <option value="">选择已验收裁决任务…</option>
                          {candidateTasks.map(task => (
                            <option key={task.taskId} value={task.taskId}>
                              {task.title}（修订 {task.revision} · {task.taskId}）
                            </option>
                          ))}
                        </select>
                      </label>
                      {activeDecisionTaskId &&
                        decisionDetailQuery.isSuccess &&
                        !decisionTaskValid && (
                          <p role="alert" className="text-[12px]">
                            该任务缺少员工/调出/调入绑定，或未由最近共同上级参与验收。
                          </p>
                        )}
                      {activeDecisionTaskId && (
                        <GlassButton
                          size="sm"
                          variant="ghost"
                          onClick={() => openTaskInDrawer(activeDecisionTaskId)}
                        >
                          查看任务
                        </GlassButton>
                      )}
                    </div>

                    <label className="block space-y-1">
                      <span>裁决理由（必填）</span>
                      <textarea
                        rows={3}
                        className="apple-input w-full resize-y px-3 py-2"
                        value={decisionReason}
                        disabled={transferMutation.isPending || Boolean(retryInput)}
                        placeholder="说明跨单元意见不一致的裁决依据…"
                        onChange={event => setDecisionReason(event.currentTarget.value)}
                      />
                    </label>
                    {decisionReason.length > 0 && !reasonBytesOk && (
                      <p role="alert" className="text-[12px]">
                        裁决理由须非空且不超过 {TRANSFER_DECISION_REASON_MAX_BYTES} 个 UTF-8 字节。
                      </p>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  {cursor && (
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      onClick={() => setCursor(undefined)}
                    >
                      返回首页
                    </GlassButton>
                  )}
                  {taskListQuery.data?.nextCursor && (
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      onClick={() => setCursor(taskListQuery.data.nextCursor ?? undefined)}
                    >
                      下一页
                    </GlassButton>
                  )}
                  <GlassButton
                    size="sm"
                    variant="ghost"
                    disabled={taskListQuery.isFetching}
                    onClick={() => void taskListQuery.refetch()}
                  >
                    刷新任务
                  </GlassButton>
                </div>
              </section>
            )}

            {transferMutation.isError && (
              <p role="alert" className="whitespace-pre-wrap break-words text-sm">
                {retryInput
                  ? '调岗结果待核实。原参数已保留，可按原参数重试。'
                  : transferMutation.error instanceof Error
                    ? transferMutation.error.message
                    : '调岗失败。'}
              </p>
            )}

            <div className="flex justify-end gap-2">
              <GlassButton
                variant="ghost"
                disabled={transferMutation.isPending}
                onClick={onClose}
              >
                取消
              </GlassButton>
              <GlassButton
                type="submit"
                variant="prominent"
                disabled={
                  transferMutation.isPending ||
                  !supported ||
                  (!retryInput && !canSubmit)
                }
              >
                {transferMutation.isPending
                  ? '提交中…'
                  : retryInput
                    ? '按原参数重试'
                    : '确认调岗'}
              </GlassButton>
            </div>
          </form>
        )}
      </GlassSurface>
    </dialog>
  );
}
