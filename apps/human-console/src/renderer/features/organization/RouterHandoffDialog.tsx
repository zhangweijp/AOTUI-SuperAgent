import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import type { DepartmentNode, RouterHandoffPreview } from '../../contracts/api';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import {
  clearRouterHandoffDraft, readRouterHandoffDraft, saveRouterHandoffDraft, useUiStore, type PendingRouterHandoff,
} from '../../stores/ui-preferences';
import { useTranslation } from '../../i18n/react';

export function RouterHandoffDialog({ tenantId, departmentId, department, chiefId, onClose }: {
  tenantId: string;
  departmentId: string;
  department?: DepartmentNode;
  chiefId?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('organization');
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const reading = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(() => readRouterHandoffDraft(tenantId));
  const [taskId, setTaskId] = useState('');
  const [cursor, setCursor] = useState<string>();
  const [preview, setPreview] = useState<RouterHandoffPreview>();
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [done, setDone] = useState(false);
  const router = department?.router?.employmentStatus === 'active' ? department.router : undefined;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { reading.current?.abort(); element?.close(); };
  }, []);

  const plans = useQuery({
    queryKey: tenantQueryKey(tenantId, 'tasks', 'router-handoff', departmentId, router?.employeeId, chiefId, cursor),
    enabled: Boolean(client && router && chiefId && !pending && !done),
    queryFn: ({ signal }) => client!.listTaskTree(tenantId, {
      status: 'accepted', rootOnly: true, assigneeId: router!.employeeId, limit: 25, cursor,
    }, { signal }),
  });
  const eligible = plans.data?.items.filter(task => task.status === 'accepted' && task.internalOnly === true &&
    task.level === 'root' && task.parentId === null && task.assignee.employeeId === router?.employeeId &&
    task.reviewer.employeeId === chiefId) ?? [];
  const plan = eligible.find(task => task.taskId === taskId);
  const incoming = department?.executors.find(member => member.employeeId === preview?.incomingEmployeeId &&
    member.employmentStatus === 'active' && member.departmentId === departmentId);
  const currentPreview = preview && plan?.taskId === preview.taskId && plan.revision === preview.taskRevision &&
    preview.departmentId === departmentId && preview.outgoingEmployeeId === router?.employeeId && incoming ? preview : undefined;
  const currentTenant = () => useUiStore.getState().activeTenantId === tenantId;

  const refresh = () => {
    for (const domain of ['organization', 'tasks', 'overview', 'governance_host'] as const)
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, domain) });
  };

  const confirm = useMutation({
    retry: false,
    mutationFn: (draft: PendingRouterHandoff) => {
      const signal = getTenantSignal();
      if (!client?.confirmRouterHandoff || draft.tenantId !== tenantId || !currentTenant() || signal.aborted)
        throw new Error(t('routerHandoff.companySwitched'));
      return client.confirmRouterHandoff(draft.tenantId, draft.taskId, draft, { signal });
    },
    onSuccess: (_receipt, draft) => {
      if (clearRouterHandoffDraft(draft)) setPending(null);
      setDone(true);
      setNotice({ text: t('routerHandoff.confirmed'), error: false });
      refresh();
    },
    onError: (cause, draft) => {
      if (cause instanceof ApiClientError && [400, 403, 404, 409].includes(cause.status) &&
          ['VALIDATION_ERROR','NOT_FOUND','FORBIDDEN','CONFLICT','REVISION_CONFLICT'].includes(cause.code) &&
          clearRouterHandoffDraft(draft)) {
        setPending(null);
        setTaskId('');
        setNotice({ text: cause.message, error: true });
      } else {
        setNotice({ text: t('routerHandoff.unconfirmed'), error: true });
      }
      refresh();
    },
  });

  async function selectTask(next: string) {
    reading.current?.abort();
    setTaskId(next);
    setPreview(undefined);
    setNotice(undefined);
    setLoading(false);
    if (!client?.readRouterHandoff || !eligible.some(row => row.taskId === next) || !currentTenant()) return;
    const controller = new AbortController();
    reading.current = controller;
    const signal = AbortSignal.any([controller.signal, getTenantSignal()]);
    setLoading(true);
    try {
      const result = await client.readRouterHandoff(tenantId, next, { signal });
      if (signal.aborted || !currentTenant()) return;
      if (result.departmentId !== departmentId || result.outgoingEmployeeId !== router?.employeeId) {
        setNotice({ text: t('routerHandoff.mismatch'), error: true });
        return;
      }
      setPreview(result);
      if (eligible.find(row => row.taskId === next)?.revision !== result.taskRevision) void plans.refetch();
    } catch (cause) {
      if (!signal.aborted && currentTenant()) setNotice({ text: cause instanceof ApiClientError ? cause.message :
        t('routerHandoff.loadDocError'), error: true });
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  function submit() {
    if (!client?.confirmRouterHandoff || !currentTenant() || confirm.isPending || done) return;
    const stored = readRouterHandoffDraft(tenantId);
    if (stored) {
      setPreview(undefined);
      if (pending?.operationKey === stored.operationKey) {
        setNotice(undefined);
        confirm.mutate(stored);
      } else setPending(stored);
      return;
    }
    if (pending || !currentPreview || plans.isFetching || plans.isError || loading) return;
    const { body: _body, ...intent } = currentPreview;
    const draft = { ...intent, tenantId, operationKey: createOperationKey() };
    if (!saveRouterHandoffDraft(draft)) {
      setNotice({ text: t('routerHandoff.storageFailed'), error: true });
      return;
    }
    setPending(draft);
    setPreview(undefined);
    setNotice(undefined);
    confirm.mutate(draft);
  }

  const name = (id: string) => [department?.router, ...(department?.executors ?? []), ...(department?.inactiveMembers ?? [])]
    .find(member => member?.employeeId === id)?.displayName ?? id;
  const openTask = (id: string) => {
    if (!currentTenant()) return;
    useUiStore.getState().setActiveTab('tasks');
    useUiStore.getState().openTaskDrawer(id);
    onClose();
  };
  return <dialog ref={dialog} aria-labelledby="router-handoff-title"
    className="m-auto w-[min(620px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35"
    style={{ background: 'var(--canvas-bg)' }}
    onCancel={event => { event.preventDefault(); if (!confirm.isPending) onClose(); }}>
    <GlassSurface variant="sheet" className="space-y-4 p-5">
      <header className="flex items-center justify-between gap-2">
        <h2 id="router-handoff-title" className="font-display text-[17px] font-semibold">
          {t(pending && !done ? 'routerHandoff.titlePending' : 'routerHandoff.title')} · {department?.name ?? departmentId}
        </h2>
        <GlassButton variant="ghost" size="sm" disabled={confirm.isPending} onClick={onClose}>{t('common.close')}</GlassButton>
      </header>
      {!done && <p className="text-sm">{t('routerHandoff.intro')}</p>}
      {notice && <p role={notice.error ? 'alert' : 'status'} className="whitespace-pre-wrap break-words text-sm">{notice.text}</p>}
      {pending && !done && <>
        <p className="text-sm">{t('routerHandoff.pendingSummary', { taskId: pending.taskId, taskRevision: pending.taskRevision, docVersion: pending.documentVersion, outgoing: name(pending.outgoingEmployeeId), incoming: name(pending.incomingEmployeeId) })}</p>
        <GlassButton variant="prominent" disabled={confirm.isPending} onClick={submit}>
          {t(confirm.isPending ? 'routerHandoff.checking' : 'routerHandoff.retryOriginal')}
        </GlassButton>
      </>}
      {!pending && !done && <>
        {plans.isError ? (
          <GlassButton variant="ghost" size="sm" onClick={() => void plans.refetch()}>{t('routerHandoff.loadTasksError')}</GlassButton>
        ) : plans.isSuccess ? <>
          <label className="block text-sm">{t('routerHandoff.selectTaskLabel')}
            <select className="apple-input mt-1 block w-full p-2" value={taskId}
              disabled={plans.isFetching} onChange={event => void selectTask(event.currentTarget.value)}>
              <option value="">{t('routerHandoff.selectTaskPlaceholder')}</option>
              {eligible.map(task => <option key={task.taskId} value={task.taskId}>{task.title} ({task.taskId})</option>)}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            {cursor && <GlassButton variant="ghost" size="sm" onClick={() => { void selectTask(''); setCursor(undefined); }}>{t('common.firstPage')}</GlassButton>}
            {plans.data.nextCursor && <GlassButton variant="ghost" size="sm" onClick={() => {
              void selectTask(''); setCursor(plans.data.nextCursor!);
            }}>{t('common.nextPage')}</GlassButton>}
            {plan && <GlassButton variant="ghost" size="sm" disabled={loading} onClick={() => void selectTask(taskId)}>{t('routerHandoff.reloadDoc')}</GlassButton>}
            {plan && <GlassButton variant="ghost" size="sm" onClick={() => openTask(taskId)}>{t('routerHandoff.viewHandoffTask')}</GlassButton>}
          </div>
        </> : (router && chiefId ?
          <p role="status" className="text-sm">{t('routerHandoff.loadingTasks')}</p> :
          <p role="alert" className="text-sm">{t('routerHandoff.missingParticipants')}</p>)}
        {loading && <p role="status" className="text-sm">{t('routerHandoff.loadingDoc')}</p>}
        {preview && !currentPreview && <p role="alert" className="text-sm">{t('routerHandoff.stalePreview')}</p>}
        {currentPreview && <>
          <section aria-label={t('routerHandoff.docAria')} className="space-y-2">
            <h3 className="text-sm font-semibold">{t('routerHandoff.docHeading', { taskRevision: currentPreview.taskRevision, docVersion: currentPreview.documentVersion })}</h3>
            <p className="text-sm">{t('routerHandoff.docParties', { outgoing: name(currentPreview.outgoingEmployeeId), incoming: name(currentPreview.incomingEmployeeId) })}</p>
            <pre className="whitespace-pre-wrap break-words rounded border border-current/15 p-3 text-sm">{currentPreview.body}</pre>
          </section>
          <p className="text-sm">{t('routerHandoff.memoryNote')}</p>
          <GlassButton variant="prominent" disabled={plans.isFetching || loading} onClick={submit}>{t('routerHandoff.confirm')}</GlassButton>
        </>}
      </>}
    </GlassSurface>
  </dialog>;
}
