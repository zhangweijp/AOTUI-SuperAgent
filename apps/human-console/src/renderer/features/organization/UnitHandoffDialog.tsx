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
import { useTranslation } from '../../i18n/react';

export interface UnitHandoffDialogProps {
  tenantId: string;
  unit: OrganizationUnit;
  units: readonly OrganizationUnit[];
  employees: readonly OrganizationEmployee[];
  onApplied?: (handoff: UnitHandoff) => void;
  onClose: () => void;
}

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
  const { t } = useTranslation('organization');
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
        throw new Error(t('unitHandoff.companySwitched'));
      }
      if (op.kind === 'initiate') {
        if (!client?.initiateUnitHandoff) throw new Error(t('unitHandoff.unsupportedInitiate'));
        const receipt = await client.initiateUnitHandoff(tenantId, op.input, { signal });
        if (!receipt?.handoffId || receipt.unitId !== op.input.unitId || receipt.state !== 'preparing') {
          throw new ApiClientError(502, {
            code: 'INTERNAL_ERROR',
            message: t('unitHandoff.initiateUnverified'),
            retryable: true,
          });
        }
        return { kind: op.kind, handoff: receipt };
      }
      if (op.kind === 'apply') {
        if (!client?.applyUnitHandoff) throw new Error(t('unitHandoff.unsupportedApply'));
        const receipt = await client.applyUnitHandoff(tenantId, op.handoffId, op.input, { signal });
        if (
          receipt?.handoffId !== op.handoffId ||
          receipt.state !== 'completed' ||
          receipt.revision < op.expectedPriorRevision + 1
        ) {
          throw new ApiClientError(502, {
            code: 'INTERNAL_ERROR',
            message: t('unitHandoff.applyUnverified'),
            retryable: true,
          });
        }
        return { kind: op.kind, handoff: receipt };
      }
      if (!client?.cancelUnitHandoff) throw new Error(t('unitHandoff.unsupportedCancel'));
      const receipt = await client.cancelUnitHandoff(tenantId, op.handoffId, op.input, { signal });
      if (
        receipt?.handoffId !== op.handoffId ||
        receipt.state !== 'cancelled' ||
        receipt.revision < op.expectedPriorRevision + 1
      ) {
        throw new ApiClientError(502, {
          code: 'INTERNAL_ERROR',
          message: t('unitHandoff.cancelUnverified'),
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
              {t('unitHandoff.title', { name: unit.parentId === null ? t('common.companyRoot') : unit.name })}
            </h2>
            <p className="text-[12px] text-[var(--text-secondary)]">
              {t('unitHandoff.currentHead', { name: nameOf(unit.headEmployeeId), revision: unit.revision })}
            </p>
          </div>
          <GlassButton
            variant="ghost"
            size="sm"
            disabled={actionMutation.isPending}
            onClick={onClose}
          >
            {t('common.close')}
          </GlassButton>
        </header>

        {!supported && (
          <p role="alert" className="text-sm">
            {t('unitHandoff.unsupportedList')}
          </p>
        )}

        {supported && handoffsQuery.isPending && (
          <p role="status" className="text-sm">
            {t('unitHandoff.loading')}
          </p>
        )}

        {supported && handoffsQuery.isError && (
          <p role="alert" className="text-sm">
            {t('unitHandoff.loadError')}{' '}
            <GlassButton size="sm" variant="ghost" onClick={() => void handoffsQuery.refetch()}>
              {t('common.retry')}
            </GlassButton>
          </p>
        )}

        {actionMutation.isSuccess && (
          <p role="status" className="text-sm font-medium">
            {actionMutation.data.kind === 'initiate' && t('unitHandoff.initiated')}
            {actionMutation.data.kind === 'apply' &&
              t('unitHandoff.applied', { name: nameOf(actionMutation.data.handoff.incomingEmployeeId) })}
            {actionMutation.data.kind === 'cancel' && t('unitHandoff.cancelled')}
          </p>
        )}

        {actionMutation.isError && (
          <div className="space-y-2">
            <p role="alert" className="whitespace-pre-wrap break-words text-sm">
              {retryOp
                ? t('unitHandoff.retryUnconfirmed')
                : actionMutation.error instanceof Error
                  ? actionMutation.error.message
                  : t('unitHandoff.failed')}
            </p>
            {retryOp && (
              <GlassButton
                size="sm"
                variant="prominent"
                disabled={actionMutation.isPending}
                onClick={() => actionMutation.mutate(retryOp)}
              >
                {t('common.retryOriginal')}
              </GlassButton>
            )}
          </div>
        )}

        {supported && handoffsQuery.isSuccess && completedHandoff && (
          <div className="space-y-3 text-sm">
            <p className="text-[var(--text-secondary)]">
              {t('unitHandoff.completedMemory', { outgoing: nameOf(completedHandoff.outgoingEmployeeId), incoming: nameOf(completedHandoff.incomingEmployeeId) })}
            </p>
            <div className="flex justify-end">
              <GlassButton variant="prominent" onClick={onClose}>
                {t('common.done')}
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
              {t('unitHandoff.initiateIntro')}
            </p>

            {!unit.active && (
              <p role="alert" className="text-sm">
                {t('unitHandoff.unitInactive')}
              </p>
            )}

            <label className="block space-y-1.5 text-sm">
              <span>{t('unitHandoff.incomingHead')}</span>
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
                <option value="">{t('unitHandoff.selectIncoming')}</option>
                {incomingCandidates.map(emp => (
                  <option key={emp.employeeId} value={emp.employeeId}>
                    {t('unitHandoff.incomingOption', { name: emp.displayName, unit: unitNameMap.get(emp.unitId) ?? emp.unitName, position: emp.positionName })}
                  </option>
                ))}
              </select>
            </label>

            {coordinationCandidates.length > 0 && (
              <fieldset
                className="space-y-1.5 rounded-lg border border-current/15 p-3 text-sm"
                disabled={actionMutation.isPending || Boolean(retryOp) || !unit.active}
              >
                <legend className="px-1 text-[12.5px] font-medium">{t('unitHandoff.coordinationLegend')}</legend>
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
              <span>{t('unitHandoff.reasonLabel')}</span>
              <textarea
                rows={3}
                className="apple-input w-full resize-y px-3 py-2"
                value={initiateReason}
                disabled={actionMutation.isPending || Boolean(retryOp) || !unit.active}
                placeholder={t('unitHandoff.reasonPlaceholder')}
                onChange={event => setInitiateReason(event.currentTarget.value)}
              />
            </label>
            {!initiateReasonValid && (
              <p role="alert" className="text-[12px]">
                {t('unitHandoff.reasonInvalid', { max: HANDOFF_REASON_MAX_BYTES })}
              </p>
            )}

            <div className="flex justify-end gap-2">
              <GlassButton
                variant="ghost"
                disabled={actionMutation.isPending}
                onClick={onClose}
              >
                {t('common.close')}
              </GlassButton>
              <GlassButton type="submit" variant="prominent" disabled={!canInitiate}>
                {t(actionMutation.isPending ? 'unitHandoff.initiating' : 'unitHandoff.initiate')}
              </GlassButton>
            </div>
          </form>
        )}

        {supported && handoffsQuery.isSuccess && !completedHandoff && activeHandoff && (
          <div className="space-y-4">
            <section className="space-y-2 rounded-lg border border-current/15 p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">
                  {t('unitHandoff.inProgress', { revision: activeHandoff.revision })}
                </p>
                <GlassButton
                  size="sm"
                  variant="ghost"
                  disabled={handoffsQuery.isFetching || actionMutation.isPending}
                  onClick={() => void handoffsQuery.refetch()}
                >
                  {t('unitHandoff.refreshProgress')}
                </GlassButton>
              </div>
              <p className="text-[12.5px] text-[var(--text-secondary)]">
                {t('unitHandoff.partiesSummary', { outgoing: nameOf(activeHandoff.outgoingEmployeeId), incoming: nameOf(activeHandoff.incomingEmployeeId), time: formatUtcTime(activeHandoff.createdAt) })}
              </p>

              {activeHandoff.readiness.readyToApply ? (
                <p role="status" className="text-[12.5px] font-medium">
                  {t('unitHandoff.ready')}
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
              <h3 className="text-sm font-semibold">{t('unitHandoff.tasksHeading')}</h3>
              <ul className="apple-grouped-list-subtle divide-y divide-current/15 text-sm">
                {activeHandoff.tasks.map(task => (
                  <li
                    key={task.taskId}
                    className="flex flex-wrap items-center justify-between gap-2 p-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-medium">
                        {t(`unitHandoff.duties.${task.duty}`)} · {t(task.required ? 'unitHandoff.required' : 'unitHandoff.optional')} ·{' '}
                        {formatTaskStatusLabel(task.status)}
                      </p>
                      <p className="text-[12px] text-[var(--text-secondary)]">
                        {t('unitHandoff.taskMeta', { assignee: nameOf(task.assigneeId), reviewer: nameOf(task.reviewerId), revision: task.revision })}
                      </p>
                    </div>
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      onClick={() => openTaskInDrawer(task.taskId)}
                    >
                      {t('common.viewTask')}
                    </GlassButton>
                  </li>
                ))}
              </ul>
            </section>

            {confirmCancel ? (
              <div className="space-y-2 rounded-lg border border-current/15 p-3 text-sm">
                <label className="block space-y-1">
                  <span>{t('unitHandoff.cancelReasonLabel')}</span>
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
                    {t('unitHandoff.reasonInvalid', { max: HANDOFF_REASON_MAX_BYTES })}
                  </p>
                )}
                <div className="flex justify-end gap-2">
                  <GlassButton
                    size="sm"
                    variant="ghost"
                    disabled={actionMutation.isPending}
                    onClick={() => setConfirmCancel(false)}
                  >
                    {t('common.back')}
                  </GlassButton>
                  <GlassButton
                    size="sm"
                    variant="subtle"
                    disabled={!canCancel}
                    onClick={handleCancel}
                  >
                    {t(actionMutation.isPending ? 'unitHandoff.cancelling' : 'unitHandoff.confirmCancel')}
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
                  {t('unitHandoff.cancelHandoff')}
                </GlassButton>
                <div className="flex gap-2">
                  <GlassButton
                    variant="ghost"
                    disabled={actionMutation.isPending}
                    onClick={onClose}
                  >
                    {t('common.close')}
                  </GlassButton>
                  <GlassButton variant="prominent" disabled={!canApply} onClick={handleApply}>
                    {t(actionMutation.isPending ? 'unitHandoff.applying' : 'unitHandoff.applyHandoff')}
                  </GlassButton>
                </div>
              </div>
            )}
          </div>
        )}

        {supported && handoffsQuery.isSuccess && recentHistory.length > 0 && (
          <section className="space-y-1.5 border-t border-current/15 pt-3 text-[12px] text-[var(--text-secondary)]">
            <h3 className="font-semibold">{t('unitHandoff.recentHistory')}</h3>
            <ul className="space-y-1">
              {recentHistory.map(row => (
                <li key={row.handoffId}>
                  {t(row.state === 'completed' ? 'unitHandoff.stateCompleted' : 'unitHandoff.stateCancelled')} ·{' '}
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
