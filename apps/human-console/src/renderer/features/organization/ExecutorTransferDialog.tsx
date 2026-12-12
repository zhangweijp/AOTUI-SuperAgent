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

export function ExecutorTransferDialog({ target, departments, currentEmployeeRevision, onClose }: {
  target: ExecutorTransferTarget;
  departments: DepartmentNode[];
  currentEmployeeRevision?: number;
  onClose: () => void;
}) {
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
      if (draft.tenantId !== useUiStore.getState().activeTenantId || signal.aborted) throw new Error('原公司已切换。');
      return client!.transferExecutor(draft.tenantId, draft.employeeId, draft, { signal });
    },
    onSuccess: (receipt, draft) => {
      if (clearExecutorTransferDraft(draft)) setPending(null);
      setDone(true);
      const name = departments.find(dept => dept.departmentId === receipt.departmentId)?.name ?? receipt.departmentId;
      setNotice({ text: '已确认原调岗回执：调往「' + name + '」。当前归属会从团队重新读取。', error: false });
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
      setNotice({ text: '调岗结果未确认。原员工、部门、协作任务和版本已保留，只能按原参数重试。', error: true });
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
      setNotice({ text: '本机未能保留安全重试信息，未提交调岗。', error: true });return;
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
            {pending ? '确认原调岗操作' : '执行员工调岗'}
          </h2>
          <GlassButton variant="ghost" size="sm" disabled={transfer.isPending} onClick={onClose}>关闭</GlassButton>
        </header>
        <p className="text-sm">先由相关员工和主管协商，并由 Chief 验收内部协作任务；这里仅确认实际调岗。不会暂停员工或移交旧任务。</p>
        {notice && <p role={notice.error ? 'alert' : 'status'} className="text-sm">{notice.text}</p>}
        {pending && !done && (
          <>
            <p className="text-sm">原目标「{departments.find(d => d.departmentId === pending.departmentId)?.name ?? pending.departmentId}」，
              原协作任务 {pending.planTaskId}（版本 {pending.expectedPlanRevision}）。</p>
            <GlassButton variant="prominent" disabled={transfer.isPending} onClick={submit}>
              {transfer.isPending ? '确认中…' : '按原调岗参数重试'}
            </GlassButton>
          </>
        )}
        {!pending && !done && source && (
          fresh ? (
            <>
              <label className="block text-sm">将「{source.employeeName}」调到
                <select aria-label="目标部门" className="apple-input mt-1 block w-full p-2" value={destination}
                  onChange={event => { setDestination(event.currentTarget.value); setPlan(''); setCursor(undefined); setNotice(undefined); }}>
                  <option value="">请选择另一部门</option>
                  {destinations.map(dept => <option key={dept.departmentId} value={dept.departmentId}>{dept.name}</option>)}
                </select>
              </label>
              {selectedDepartment && (
                <section aria-label="已验收的内部协作任务" className="space-y-2">
                  {plans.isError ?
                    <GlassButton variant="ghost" size="sm" onClick={() => void plans.refetch()}>协作任务不可用，重试</GlassButton>
                    : plans.isSuccess ? (
                      <>
                        <label className="block text-sm">打开协作任务
                          <select className="apple-input mt-1 block w-full p-2" value={plan}
                            onChange={event => { setPlan(event.currentTarget.value); setNotice(undefined); }}>
                            <option value="">请选择已验收的内部任务</option>
                            {plans.data.items.filter(task => task.internalOnly === true && task.level === 'root' &&
                              task.status === 'accepted' && task.assignee.employeeId === source.routerId &&
                              task.reviewer.employeeId === source.chiefId)
                              .map(task => <option key={task.taskId} value={task.taskId}>{task.title}</option>)}
                          </select>
                        </label>
                        {cursor && <GlassButton variant="ghost" size="sm" onClick={() => { setCursor(undefined); setPlan(''); }}>返回首页</GlassButton>}
                        {plans.data.nextCursor && <GlassButton variant="ghost" size="sm" onClick={() => {
                          setCursor(plans.data.nextCursor!); setPlan('');
                        }}>下一页</GlassButton>}
                      </>
                    ) : <p role="status" className="text-sm">正在读取协作任务…</p>}
                </section>
              )}
              {plan && currentPlan.isError && (
                <GlassButton variant="ghost" size="sm" onClick={() => void currentPlan.refetch()}>任务详情不可用，重试</GlassButton>
              )}
              {detail && !approval && <p role="alert" className="text-sm">此任务的已验收成果没有同时引用该员工与所选部门，不能确认调岗。</p>}
              {detail && approval && (
                <section aria-label="核对调岗计划" className="space-y-2">
                  <h3 className="font-semibold">{detail.task.title} · 版本 {detail.task.revision}</h3>
                  <p className="whitespace-pre-wrap break-words rounded border border-current/15 p-3 text-sm">{approval.resultMarkdown}</p>
                  <GlassButton variant="prominent" onClick={submit} disabled={currentPlan.isFetching || transfer.isPending}>确认调岗</GlassButton>
                </section>
              )}
            </>
          ) : <p role="alert" className="text-sm">员工资料已更新。请关闭后重新核对员工及协作任务。</p>
        )}
      </GlassSurface>
    </dialog>
  );
}
