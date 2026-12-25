import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DepartmentNode } from '../../contracts/api';
import { GlassButton, GlassSurface } from '../../components/glass';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import {
  clearExecutorTransferDraft, readExecutorTransferDraft, saveExecutorTransferDraft, useUiStore,
  type PendingExecutorTransfer,
} from '../../stores/ui-preferences';

import { approvedTransferResult, type ExecutorTransferTarget } from './executor-transfer-plan';
import { useTranslation } from '../../i18n/react';

export function ExecutorTransferDialog({ target, departments, currentEmployeeRevision, onClose }: {
  target: ExecutorTransferTarget;
  departments: DepartmentNode[];
  currentEmployeeRevision?: number;
  onClose: () => void;
}) {
  const { t } = useTranslation('organization');
  const { tenantId, employeeId, source } = target;
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const element = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState(() => {
    const saved = readExecutorTransferDraft(tenantId);
    return saved?.employeeId === employeeId ? saved : null;
  });
  const [destination, setDestination] = useState('');
  const [plan, setPlan] = useState('');
  const [cursor, setCursor] = useState<string>();
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [done, setDone] = useState(false);
  const destinations = departments.filter(dept => dept.departmentId !== source?.departmentId &&
    dept.router?.employmentStatus === 'active');
  const fresh = Boolean(source && currentEmployeeRevision === source.employeeRevision);
  const selectedDepartment = destinations.find(dept => dept.departmentId === destination);

  useEffect(() => {
    const dialog = element.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const plans = useQuery({
    queryKey: tenantQueryKey(tenantId, 'tasks', 'executor-transfer-approved', source?.routerId, cursor),
    enabled: Boolean(client && source && fresh && destination && !pending && !done),
    queryFn: ({ signal }) => client!.listTaskTree(tenantId, {
      status: 'accepted', rootOnly: true, assigneeId: source!.routerId, limit: 25, cursor,
    }, { signal }),
  });
  const currentPlan = useQuery({
    queryKey: tenantQueryKey(tenantId, 'tasks', 'executor-transfer-preview', plan),
    enabled: Boolean(client && plan && selectedDepartment && fresh && !pending && !done),
    refetchOnMount: 'always',
    queryFn: ({ signal }) => client!.getTaskDetail(tenantId, plan, { signal }),
  });
  const detail = currentPlan.isSuccess && currentPlan.data.task.taskId === plan ? currentPlan.data : null;
  const approval = detail && source && selectedDepartment ?
    approvedTransferResult(detail, source, employeeId, selectedDepartment.departmentId) : undefined;

  const transfer = useMutation({
    retry: false,
    mutationFn: (draft: PendingExecutorTransfer) => {
      const signal = getTenantSignal();
      if (draft.tenantId !== useUiStore.getState().activeTenantId || signal.aborted) throw new Error(t('executorTransfer.companySwitched'));
      return client!.transferExecutor(draft.tenantId, draft.employeeId, draft, { signal });
    },
    onSuccess: (receipt, draft) => {
      if (clearExecutorTransferDraft(draft)) setPending(null);
      setDone(true);
      const name = departments.find(dept => dept.departmentId === receipt.departmentId)?.name ?? receipt.departmentId;
      setNotice({ text: t('executorTransfer.confirmedReceipt', { name }), error: false });
      for (const domain of ['organization', 'tasks', 'overview', 'governance_host'] as const) {
        void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, domain) });
      }
    },
    onError: (error, draft) => {
      if (error instanceof ApiClientError && [400, 404, 409].includes(error.status) &&
          ['CONFLICT','NOT_FOUND','VALIDATION_ERROR','REVISION_CONFLICT'].includes(error.code) && clearExecutorTransferDraft(draft)) {
        setPending(null);
        if (error.code === 'REVISION_CONFLICT') {
          setPlan('');
          void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') });
        }
        setNotice({ text: error.message, error: true });
        return;
      }
      setNotice({ text: t('executorTransfer.unconfirmed'), error: true });
    },
  });

  function submit() {
    if (!client || transfer.isPending || done || useUiStore.getState().activeTenantId !== tenantId) return;
    setNotice(undefined);
    const exact = readExecutorTransferDraft(tenantId);
    if (exact) {
      if (exact.employeeId !== employeeId) return;
      setPending(exact);
      if (exact.operationKey === pending?.operationKey) transfer.mutate(exact);
      return;
    }
    if (pending || !fresh || !source || !detail || !approval || currentPlan.isFetching || !selectedDepartment) return;
    const draft = {
      tenantId, employeeId, departmentId: selectedDepartment.departmentId, expectedRevision: source.employeeRevision,
      planTaskId: detail.task.taskId, expectedPlanRevision: detail.task.revision, operationKey: createOperationKey(),
    };
    if (!saveExecutorTransferDraft(draft)) {
      setNotice({ text: t('executorTransfer.storageFailed'), error: true });return;
    }
    setPending(draft);
    transfer.mutate(draft);
  }

  return (
    <dialog ref={element} aria-labelledby="executor-transfer-title"
      className="m-auto w-[min(670px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35"
      style={{ background: 'var(--canvas-bg)' }}
      onCancel={event => { event.preventDefault(); if (!transfer.isPending) onClose(); }}>
      <GlassSurface variant="sheet" className="space-y-4 p-5">
        <header className="flex items-center justify-between gap-2">
          <h2 id="executor-transfer-title" className="font-display text-[17px] font-semibold">
            {t(pending ? 'executorTransfer.titlePending' : 'executorTransfer.title')}
          </h2>
          <GlassButton variant="ghost" size="sm" disabled={transfer.isPending} onClick={onClose}>{t('common.close')}</GlassButton>
        </header>
        <p className="text-sm">{t('executorTransfer.intro')}</p>
        {notice && <p role={notice.error ? 'alert' : 'status'} className="text-sm">{notice.text}</p>}
        {pending && !done && (
          <>
            <p className="text-sm">{t('executorTransfer.pendingSummary', { target: departments.find(d => d.departmentId === pending.departmentId)?.name ?? pending.departmentId, taskId: pending.planTaskId, version: pending.expectedPlanRevision })}</p>
            <GlassButton variant="prominent" disabled={transfer.isPending} onClick={submit}>
              {t(transfer.isPending ? 'executorTransfer.confirming' : 'executorTransfer.retryOriginal')}
            </GlassButton>
          </>
        )}
        {!pending && !done && source && (
          fresh ? (
            <>
              <label className="block text-sm">{t('executorTransfer.moveToLabel', { name: source.employeeName })}
                <select aria-label={t('executorTransfer.targetDeptAria')} className="apple-input mt-1 block w-full p-2" value={destination}
                  onChange={event => { setDestination(event.currentTarget.value); setPlan(''); setCursor(undefined); setNotice(undefined); }}>
                  <option value="">{t('executorTransfer.selectDept')}</option>
                  {destinations.map(dept => <option key={dept.departmentId} value={dept.departmentId}>{dept.name}</option>)}
                </select>
              </label>
              {selectedDepartment && (
                <section aria-label={t('executorTransfer.acceptedTasksAria')} className="space-y-2">
                  {plans.isError ?
                    <GlassButton variant="ghost" size="sm" onClick={() => void plans.refetch()}>{t('executorTransfer.tasksError')}</GlassButton>
                    : plans.isSuccess ? (
                      <>
                        <label className="block text-sm">{t('executorTransfer.openTaskLabel')}
                          <select className="apple-input mt-1 block w-full p-2" value={plan}
                            onChange={event => { setPlan(event.currentTarget.value); setNotice(undefined); }}>
                            <option value="">{t('executorTransfer.selectTask')}</option>
                            {plans.data.items.filter(task => task.internalOnly === true && task.level === 'root' &&
                              task.status === 'accepted' && task.assignee.employeeId === source.routerId &&
                              task.reviewer.employeeId === source.chiefId)
                              .map(task => <option key={task.taskId} value={task.taskId}>{task.title}</option>)}
                          </select>
                        </label>
                        {cursor && <GlassButton variant="ghost" size="sm" onClick={() => { setCursor(undefined); setPlan(''); }}>{t('common.firstPage')}</GlassButton>}
                        {plans.data.nextCursor && <GlassButton variant="ghost" size="sm" onClick={() => {
                          setCursor(plans.data.nextCursor!); setPlan('');
                        }}>{t('common.nextPage')}</GlassButton>}
                      </>
                    ) : <p role="status" className="text-sm">{t('executorTransfer.loadingTasks')}</p>}
                </section>
              )}
              {plan && currentPlan.isError && (
                <GlassButton variant="ghost" size="sm" onClick={() => void currentPlan.refetch()}>{t('executorTransfer.detailError')}</GlassButton>
              )}
              {detail && !approval && <p role="alert" className="text-sm">{t('executorTransfer.missingBinding')}</p>}
              {detail && approval && (
                <section aria-label={t('executorTransfer.reviewPlanAria')} className="space-y-2">
                  <h3 className="font-semibold">{t('executorTransfer.planTitle', { title: detail.task.title, version: detail.task.revision })}</h3>
                  <p className="whitespace-pre-wrap break-words rounded border border-current/15 p-3 text-sm">{approval.resultMarkdown}</p>
                  <GlassButton variant="prominent" onClick={submit} disabled={currentPlan.isFetching || transfer.isPending}>{t('executorTransfer.confirmTransfer')}</GlassButton>
                </section>
              )}
            </>
          ) : <p role="alert" className="text-sm">{t('executorTransfer.employeeStale')}</p>
        )}
      </GlassSurface>
    </dialog>
  );
}
