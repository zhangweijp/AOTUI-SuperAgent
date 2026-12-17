import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import type {
  ApplyUnitHandoffInput,
  CancelUnitHandoffInput,
  InitiateUnitHandoffInput,
  OrganizationEmployee,
  OrganizationUnit,
  UnitHandoff,
} from '../../contracts/api';
import { formatTaskStatusLabel, formatUtcTime } from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import {
  buildApplyUnitHandoffInput,
  buildCancelUnitHandoffInput,
  buildInitiateUnitHandoffInput,
  describeHandoffReadinessBlockers,
  eligibleCoordinationCandidates,
  eligibleIncomingHeadCandidates,
  HANDOFF_REASON_MAX_BYTES,
  selectActiveUnitHandoff,
} from './unit-handoff-plan';

export interface UnitHandoffDialogProps {
  tenantId: string;
  unit: OrganizationUnit;
  units: readonly OrganizationUnit[];
  employees: readonly OrganizationEmployee[];
  onApplied?: (handoff: UnitHandoff) => void;
  onClose: () => void;
}

const dutyLabels: Record<UnitHandoff['tasks'][number]['duty'], string> = {
  outgoing: '原任交接说明',
  incoming: '接任承接确认',
  coordination: '协作方知悉',
};

type PendingHandoffOp =
  | { kind: 'initiate'; input: InitiateUnitHandoffInput }
  | { kind: 'apply'; handoffId: string; expectedPriorRevision: number; input: ApplyUnitHandoffInput }
  | { kind: 'cancel'; handoffId: string; expectedPriorRevision: number; input: CancelUnitHandoffInput };

export function UnitHandoffDialog({
  tenantId,
  unit,
  units,
  employees,
  onApplied,
  onClose,
}: UnitHandoffDialogProps) {
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const [originalTenantId] = useState(tenantId);
  const [incomingEmployeeId, setIncomingEmployeeId] = useState('');
  const [coordinationIds, setCoordinationIds] = useState<string[]>([]);
  const [initiateReason, setInitiateReason] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [completedHandoff, setCompletedHandoff] = useState<UnitHandoff>();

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
    () => new Map(units.map(row => [row.unitId, row.name])),
    [units],
  );
  const nameOf = (employeeId: string) => employeeNameMap.get(employeeId) ?? employeeId;

  const handoffsQueryKey = tenantQueryKey(tenantId, 'organization', 'unit-handoffs', unit.unitId);
  const handoffsQuery = useQuery({
    queryKey: handoffsQueryKey,
    enabled: Boolean(client?.listUnitHandoffs),
    refetchOnMount: 'always',
    queryFn: ({ signal }) => client!.listUnitHandoffs!(tenantId, unit.unitId, { signal }),
  });

  const actionMutation = useMutation({
    retry: false,
    mutationFn: async (op: PendingHandoffOp) => {
      const signal = getTenantSignal();
      signal.throwIfAborted();
      if (useUiStore.getState().activeTenantId !== originalTenantId || tenantId !== originalTenantId) {
        throw new Error('当前公司已切换，无法执行负责人交接。');
      }
      if (op.kind === 'initiate') {
        if (!client?.initiateUnitHandoff) throw new Error('当前后台不支持发起单元负责人交接。');
        const receipt = await client.initiateUnitHandoff(tenantId, op.input, { signal });
        if (!receipt?.handoffId || receipt.unitId !== op.input.unitId || receipt.state !== 'preparing') {
          throw new ApiClientError(502, {
            code: 'INTERNAL_ERROR',
            message: '交接发起回执待核实，可按原参数重试。',
            retryable: true,
          });
        }
        return { kind: op.kind, handoff: receipt };
      }
      if (op.kind === 'apply') {
        if (!client?.applyUnitHandoff) throw new Error('当前后台不支持应用单元负责人交接。');
        const receipt = await client.applyUnitHandoff(tenantId, op.handoffId, op.input, { signal });
        if (
          receipt?.handoffId !== op.handoffId ||
          receipt.state !== 'completed' ||
          receipt.revision < op.expectedPriorRevision + 1
        ) {
          throw new ApiClientError(502, {
            code: 'INTERNAL_ERROR',
            message: '交接应用回执待核实，可按原参数重试。',
            retryable: true,
          });
        }
        return { kind: op.kind, handoff: receipt };
      }
      if (!client?.cancelUnitHandoff) throw new Error('当前后台不支持取消单元负责人交接。');
      const receipt = await client.cancelUnitHandoff(tenantId, op.handoffId, op.input, { signal });
      if (
        receipt?.handoffId !== op.handoffId ||
        receipt.state !== 'cancelled' ||
        receipt.revision < op.expectedPriorRevision + 1
      ) {
        throw new ApiClientError(502, {
          code: 'INTERNAL_ERROR',
          message: '交接取消回执待核实，可按原参数重试。',
          retryable: true,
        });
      }
      return { kind: op.kind, handoff: receipt };
    },
    onSuccess: async result => {
      if (result.kind === 'initiate') {
        setIncomingEmployeeId('');
        setCoordinationIds([]);
        setInitiateReason('');
      } else if (result.kind === 'cancel') {
        setCancelReason('');
        setConfirmCancel(false);
      }
      for (const domain of ['organization', 'tasks', 'overview', 'governance_host'] as const) {
        await queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, domain) });
      }
      await queryClient.invalidateQueries({ queryKey: handoffsQueryKey });
      if (result.kind === 'apply') {
        setCompletedHandoff(result.handoff);
        onApplied?.(result.handoff);
      }
    },
    onError: error => {
      if (error instanceof ApiClientError && error.code === 'REVISION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') });
        void queryClient.invalidateQueries({ queryKey: handoffsQueryKey });
      }
    },
  });

  const retryOp =
    actionMutation.isError &&
    (!(actionMutation.error instanceof ApiClientError) ||
      actionMutation.error.status === 0 ||
      actionMutation.error.status >= 500)
      ? actionMutation.variables
      : undefined;

  const handoffs = handoffsQuery.data ?? [];
  const activeHandoff = selectActiveUnitHandoff(handoffs, unit.unitId);
  const recentHistory = handoffs
    .filter(row => row.unitId === unit.unitId && row.state !== 'preparing')
    .slice(0, 5);

  const incomingCandidates = useMemo(
    () => eligibleIncomingHeadCandidates(employees, unit),
    [employees, unit],
  );
  const coordinationCandidates = useMemo(
    () => eligibleCoordinationCandidates(employees, unit.headEmployeeId, incomingEmployeeId),
    [employees, incomingEmployeeId, unit.headEmployeeId],
  );

  const initiateReasonValid =
    !initiateReason.includes('\0') &&
    new TextEncoder().encode(initiateReason.trim()).byteLength <= HANDOFF_REASON_MAX_BYTES;
  const cancelReasonValid =
    !cancelReason.includes('\0') &&
    new TextEncoder().encode(cancelReason.trim()).byteLength <= HANDOFF_REASON_MAX_BYTES;

  const blockers = activeHandoff ? describeHandoffReadinessBlockers(activeHandoff) : [];
  const canInitiate = Boolean(
    client?.initiateUnitHandoff &&
      unit.active &&
      incomingEmployeeId &&
      incomingEmployeeId !== unit.headEmployeeId &&
      initiateReasonValid &&
      !actionMutation.isPending &&
      !retryOp &&
      handoffsQuery.isSuccess,
  );
  const canApply = Boolean(
    client?.applyUnitHandoff &&
      unit.active &&
      activeHandoff &&
      activeHandoff.readiness.readyToApply &&
      !handoffsQuery.isFetching &&
      !actionMutation.isPending &&
      !retryOp,
  );
  const canCancel = Boolean(
    client?.cancelUnitHandoff &&
      activeHandoff &&
      cancelReasonValid &&
      !handoffsQuery.isFetching &&
      !actionMutation.isPending &&
      !retryOp,
  );

  function openTaskInDrawer(taskId: string) {
    if (useUiStore.getState().activeTenantId !== originalTenantId) return;
    useUiStore.getState().setActiveTab('tasks');
    useUiStore.getState().openTaskDrawer(taskId);
    onClose();
  }

  function handleInitiate() {
    if (actionMutation.isPending || tenantId !== originalTenantId) return;
    if (retryOp?.kind === 'initiate') {
      actionMutation.mutate(retryOp);
      return;
    }
    if (!canInitiate) return;
    const input = buildInitiateUnitHandoffInput({
      operationKey: createOperationKey(),
      unit,
      incomingEmployeeId,
      reason: initiateReason,
      coordinationEmployeeIds: coordinationIds,
    });
    actionMutation.mutate({ kind: 'initiate', input });
  }

  function handleApply() {
    if (actionMutation.isPending || tenantId !== originalTenantId) return;
    if (retryOp?.kind === 'apply') {
      actionMutation.mutate(retryOp);
      return;
    }
    if (!canApply || !activeHandoff) return;
    const input = buildApplyUnitHandoffInput({
      operationKey: createOperationKey(),
      handoff: activeHandoff,
      unit,
    });
    actionMutation.mutate({
      kind: 'apply',
      handoffId: activeHandoff.handoffId,
      expectedPriorRevision: activeHandoff.revision,
      input,
    });
  }

  function handleCancel() {
    if (actionMutation.isPending || tenantId !== originalTenantId) return;
    if (retryOp?.kind === 'cancel') {
      actionMutation.mutate(retryOp);
      return;
    }
    if (!canCancel || !activeHandoff) return;
    const input = buildCancelUnitHandoffInput({
      operationKey: createOperationKey(),
      handoff: activeHandoff,
      reason: cancelReason,
    });
    actionMutation.mutate({
      kind: 'cancel',
      handoffId: activeHandoff.handoffId,
      expectedPriorRevision: activeHandoff.revision,
      input,
    });
  }

  const supported = Boolean(client?.listUnitHandoffs);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="m-auto w-[min(660px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35"
      style={{ background: 'var(--canvas-bg)' }}
      onCancel={event => {
        event.preventDefault();
        if (!actionMutation.isPending) onClose();
      }}
    >
      <GlassSurface variant="sheet" className="space-y-4 p-5">
        <header className="flex items-center justify-between gap-2">
          <div>
            <h2 id={titleId} className="font-display text-[17px] font-semibold">
              {unit.parentId === null ? '公司组织' : unit.name} · 负责人交接
            </h2>
            <p className="text-[12px] text-[var(--text-secondary)]">
              现任负责人：{nameOf(unit.headEmployeeId)}（单元修订 {unit.revision}）
            </p>
          </div>
          <GlassButton
            variant="ghost"
            size="sm"
            disabled={actionMutation.isPending}
            onClick={onClose}
          >
            关闭
          </GlassButton>
        </header>

        {!supported && (
          <p role="alert" className="text-sm">
            当前后台不支持读取单元负责人交接状态。
          </p>
        )}

        {supported && handoffsQuery.isPending && (
          <p role="status" className="text-sm">
            正在读取单元交接进度…
          </p>
        )}

        {supported && handoffsQuery.isError && (
          <p role="alert" className="text-sm">
            无法读取交接列表。{' '}
            <GlassButton size="sm" variant="ghost" onClick={() => void handoffsQuery.refetch()}>
              重试
            </GlassButton>
          </p>
        )}

        {actionMutation.isSuccess && (
          <p role="status" className="text-sm font-medium">
            {actionMutation.data.kind === 'initiate' &&
              '已发起负责人交接并分派交接确认任务，待必需任务验收后可正式应用交接。'}
            {actionMutation.data.kind === 'apply' &&
              `已完成负责人交接：${nameOf(actionMutation.data.handoff.incomingEmployeeId)} 现为该单元负责人。`}
            {actionMutation.data.kind === 'cancel' && '已取消本次进行中的负责人交接。'}
          </p>
        )}

        {actionMutation.isError && (
          <div className="space-y-2">
            <p role="alert" className="whitespace-pre-wrap break-words text-sm">
              {retryOp
                ? '操作结果待核实。原参数与 operationKey 已保留，请按原参数重试。'
                : actionMutation.error instanceof Error
                  ? actionMutation.error.message
                  : '负责人交接操作失败。'}
            </p>
            {retryOp && (
              <GlassButton
                size="sm"
                variant="prominent"
                disabled={actionMutation.isPending}
                onClick={() => actionMutation.mutate(retryOp)}
              >
                按原参数重试
              </GlassButton>
            )}
          </div>
        )}

        {supported && handoffsQuery.isSuccess && completedHandoff && (
          <div className="space-y-3 text-sm">
            <p className="text-[var(--text-secondary)]">
              原任「{nameOf(completedHandoff.outgoingEmployeeId)}」与新任「
              {nameOf(completedHandoff.incomingEmployeeId)}」各自保留私有记忆，旧私聊与旧会话不移交。
            </p>
            <div className="flex justify-end">
              <GlassButton variant="prominent" onClick={onClose}>
                完成
              </GlassButton>
            </div>
          </div>
        )}

        {supported && handoffsQuery.isSuccess && !completedHandoff && !activeHandoff && (
          <form
            className="space-y-4"
            onSubmit={event => {
              event.preventDefault();
              handleInitiate();
            }}
          >
            <p className="text-[12.5px] text-[var(--text-secondary)]">
              发起交接后，系统会向原任、拟接任负责人及所选协作方下发内部交接任务。原任与接任的私有记忆及旧私聊不移交；任命生效时，待审批的个人应用申请会转由当前审批人继续处理，已批准记录保留。
            </p>

            {!unit.active && (
              <p role="alert" className="text-sm">
                当前单元已停用，不能发起新的负责人交接。
              </p>
            )}

            <label className="block space-y-1.5 text-sm">
              <span>接任负责人</span>
              <select
                className="apple-input block w-full px-3 py-2"
                value={incomingEmployeeId}
                disabled={actionMutation.isPending || Boolean(retryOp) || !unit.active}
                onChange={event => {
                  actionMutation.reset();
                  const nextId = event.currentTarget.value;
                  setIncomingEmployeeId(nextId);
                  setCoordinationIds(prev => prev.filter(id => id !== nextId));
                }}
              >
                <option value="">选择接任员工…</option>
                {incomingCandidates.map(emp => (
                  <option key={emp.employeeId} value={emp.employeeId}>
                    {emp.displayName}（{unitNameMap.get(emp.unitId) ?? emp.unitName} · {emp.positionName}）
                  </option>
                ))}
              </select>
            </label>

            {coordinationCandidates.length > 0 && (
              <fieldset
                className="space-y-1.5 rounded-lg border border-current/15 p-3 text-sm"
                disabled={actionMutation.isPending || Boolean(retryOp) || !unit.active}
              >
                <legend className="px-1 text-[12.5px] font-medium">可选：同步通知协作方（各建知悉任务）</legend>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                  {coordinationCandidates.map(emp => {
                    const checked = coordinationIds.includes(emp.employeeId);
                    return (
                      <label key={emp.employeeId} className="flex items-center gap-1.5 text-[12.5px]">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={event => {
                            const nextChecked = event.currentTarget.checked;
                            setCoordinationIds(prev =>
                              nextChecked
                                ? [...prev, emp.employeeId]
                                : prev.filter(id => id !== emp.employeeId),
                            );
                          }}
                        />
                        <span className="truncate">{emp.displayName}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            )}

            <label className="block space-y-1.5 text-sm">
              <span>交接说明（可选）</span>
              <textarea
                rows={3}
                className="apple-input w-full resize-y px-3 py-2"
                value={initiateReason}
                disabled={actionMutation.isPending || Boolean(retryOp) || !unit.active}
                placeholder="简要说明本次交接范围、背景或交接重点…"
                onChange={event => setInitiateReason(event.currentTarget.value)}
              />
            </label>
            {!initiateReasonValid && (
              <p role="alert" className="text-[12px]">
                说明最多 {HANDOFF_REASON_MAX_BYTES} 个 UTF-8 字节且不能包含空字符。
              </p>
            )}

            <div className="flex justify-end gap-2">
              <GlassButton
                variant="ghost"
                disabled={actionMutation.isPending}
                onClick={onClose}
              >
                关闭
              </GlassButton>
              <GlassButton type="submit" variant="prominent" disabled={!canInitiate}>
                {actionMutation.isPending ? '发起中…' : '发起负责人交接'}
              </GlassButton>
            </div>
          </form>
        )}

        {supported && handoffsQuery.isSuccess && !completedHandoff && activeHandoff && (
          <div className="space-y-4">
            <section className="space-y-2 rounded-lg border border-current/15 p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">
                  进行中的负责人交接（修订 {activeHandoff.revision}）
                </p>
                <GlassButton
                  size="sm"
                  variant="ghost"
                  disabled={handoffsQuery.isFetching || actionMutation.isPending}
                  onClick={() => void handoffsQuery.refetch()}
                >
                  刷新进度
                </GlassButton>
              </div>
              <p className="text-[12.5px] text-[var(--text-secondary)]">
                原任：{nameOf(activeHandoff.outgoingEmployeeId)} → 接任：
                {nameOf(activeHandoff.incomingEmployeeId)} · 发起于{' '}
                {formatUtcTime(activeHandoff.createdAt)}
              </p>

              {activeHandoff.readiness.readyToApply ? (
                <p role="status" className="text-[12.5px] font-medium">
                  就绪检查通过：所有必需交接任务已完成验收，可以立即应用负责人交接。
                </p>
              ) : (
                <ul role="alert" className="list-disc space-y-1 pl-5 text-[12.5px]">
                  {blockers.map(text => (
                    <li key={text}>{text}</li>
                  ))}
                </ul>
              )}
            </section>

            <section className="space-y-2">
              <h3 className="text-sm font-semibold">交接协作任务</h3>
              <ul className="apple-grouped-list-subtle divide-y divide-current/15 text-sm">
                {activeHandoff.tasks.map(task => (
                  <li
                    key={task.taskId}
                    className="flex flex-wrap items-center justify-between gap-2 p-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-medium">
                        {dutyLabels[task.duty]} · {task.required ? '必需' : '可选'} ·{' '}
                        {formatTaskStatusLabel(task.status)}
                      </p>
                      <p className="text-[12px] text-[var(--text-secondary)]">
                        办理人 {nameOf(task.assigneeId)} · 验收人 {nameOf(task.reviewerId)} ·
                        任务修订 {task.revision}
                      </p>
                    </div>
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      onClick={() => openTaskInDrawer(task.taskId)}
                    >
                      查看任务
                    </GlassButton>
                  </li>
                ))}
              </ul>
            </section>

            {confirmCancel ? (
              <div className="space-y-2 rounded-lg border border-current/15 p-3 text-sm">
                <label className="block space-y-1">
                  <span>取消交接理由（可选）</span>
                  <textarea
                    rows={2}
                    className="apple-input w-full resize-y px-3 py-2"
                    value={cancelReason}
                    disabled={actionMutation.isPending || Boolean(retryOp)}
                    onChange={event => setCancelReason(event.currentTarget.value)}
                  />
                </label>
                {!cancelReasonValid && (
                  <p role="alert" className="text-[12px]">
                    说明最多 {HANDOFF_REASON_MAX_BYTES} 个 UTF-8 字节且不能包含空字符。
                  </p>
                )}
                <div className="flex justify-end gap-2">
                  <GlassButton
                    size="sm"
                    variant="ghost"
                    disabled={actionMutation.isPending}
                    onClick={() => setConfirmCancel(false)}
                  >
                    返回
                  </GlassButton>
                  <GlassButton
                    size="sm"
                    variant="subtle"
                    disabled={!canCancel}
                    onClick={handleCancel}
                  >
                    {actionMutation.isPending ? '取消中…' : '确认取消本次交接'}
                  </GlassButton>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap justify-between gap-2">
                <GlassButton
                  variant="subtle"
                  disabled={actionMutation.isPending || Boolean(retryOp)}
                  onClick={() => setConfirmCancel(true)}
                >
                  取消本次交接
                </GlassButton>
                <div className="flex gap-2">
                  <GlassButton
                    variant="ghost"
                    disabled={actionMutation.isPending}
                    onClick={onClose}
                  >
                    关闭
                  </GlassButton>
                  <GlassButton variant="prominent" disabled={!canApply} onClick={handleApply}>
                    {actionMutation.isPending ? '应用中…' : '应用负责人交接'}
                  </GlassButton>
                </div>
              </div>
            )}
          </div>
        )}

        {supported && handoffsQuery.isSuccess && recentHistory.length > 0 && (
          <section className="space-y-1.5 border-t border-current/15 pt-3 text-[12px] text-[var(--text-secondary)]">
            <h3 className="font-semibold">近期交接记录</h3>
            <ul className="space-y-1">
              {recentHistory.map(row => (
                <li key={row.handoffId}>
                  {row.state === 'completed' ? '已完成' : '已取消'} ·{' '}
                  {nameOf(row.outgoingEmployeeId)} → {nameOf(row.incomingEmployeeId)} ·{' '}
                  {formatUtcTime(row.appliedAt ?? row.updatedAt)}
                </li>
              ))}
            </ul>
          </section>
        )}
      </GlassSurface>
    </dialog>
  );
}
