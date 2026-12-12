import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import type { DepartmentNode, RouterHandoffPreview } from '../../contracts/api';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import {
  clearRouterHandoffDraft, readRouterHandoffDraft, saveRouterHandoffDraft, useUiStore, type PendingRouterHandoff,
} from '../../stores/ui-preferences';

export function RouterHandoffDialog({ tenantId, departmentId, department, chiefId, onClose }: {
  tenantId: string;
  departmentId: string;
  department?: DepartmentNode;
  chiefId?: string;
  onClose: () => void;
}) {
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
        throw new Error('原公司已切换。');
      return client.confirmRouterHandoff(draft.tenantId, draft.taskId, draft, { signal });
    },
    onSuccess: (_receipt, draft) => {
      if (clearRouterHandoffDraft(draft)) setPending(null);
      setDone(true);
      setNotice({ text: '已核对主管交接回执。当前安排请以刷新后的团队为准。', error: false });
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
        setNotice({ text: '交接结果未确认。只可按原任务、原版本和两位员工重试。', error: true });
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
        setNotice({ text: '此任务不对应当前部门及原任主管。', error: true });
        return;
      }
      setPreview(result);
      if (eligible.find(row => row.taskId === next)?.revision !== result.taskRevision) void plans.refetch();
    } catch (cause) {
      if (!signal.aborted && currentTenant()) setNotice({ text: cause instanceof ApiClientError ? cause.message :
        '未能读取已获认可的交接文档。', error: true });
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
      setNotice({ text: '本机未能保留核对所需的原参数，尚未确认交接。', error: true });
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
          {pending && !done ? '核对上次主管交接' : '主管交接'} · {department?.name ?? departmentId}
        </h2>
        <GlassButton variant="ghost" size="sm" disabled={confirm.isPending} onClick={onClose}>关闭</GlassButton>
      </header>
      {!done && <p className="text-sm">先和 Chief 沟通。由 Chief 给原任主管发内部任务，并在要求里只指定一位本部门执行人。原任写一份可共享的交接文档，接任者明确认可这一版，再由 Chief 验收。这里不创建任务。</p>}
      {notice && <p role={notice.error ? 'alert' : 'status'} className="whitespace-pre-wrap break-words text-sm">{notice.text}</p>}
      {pending && !done && <>
        <p className="text-sm">原任务 {pending.taskId} · 修订 {pending.taskRevision} · 文档第 {pending.documentVersion} 版。原任：{name(pending.outgoingEmployeeId)}；接任：{name(pending.incomingEmployeeId)}。这里只核对原操作，不重新选择。</p>
        <GlassButton variant="prominent" disabled={confirm.isPending} onClick={submit}>
          {confirm.isPending ? '正在核对…' : '按原参数重试主管交接'}
        </GlassButton>
      </>}
      {!pending && !done && <>
        {plans.isError ? (
          <GlassButton variant="ghost" size="sm" onClick={() => void plans.refetch()}>无法读取内部任务，重试</GlassButton>
        ) : plans.isSuccess ? <>
          <label className="block text-sm">已验收的内部交接任务
            <select className="apple-input mt-1 block w-full p-2" value={taskId}
              disabled={plans.isFetching} onChange={event => void selectTask(event.currentTarget.value)}>
              <option value="">选择当前部门原任主管的任务</option>
              {eligible.map(task => <option key={task.taskId} value={task.taskId}>{task.title}（{task.taskId}）</option>)}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            {cursor && <GlassButton variant="ghost" size="sm" onClick={() => { void selectTask(''); setCursor(undefined); }}>返回首页</GlassButton>}
            {plans.data.nextCursor && <GlassButton variant="ghost" size="sm" onClick={() => {
              void selectTask(''); setCursor(plans.data.nextCursor!);
            }}>下一页</GlassButton>}
            {plan && <GlassButton variant="ghost" size="sm" disabled={loading} onClick={() => void selectTask(taskId)}>重新读取交接文档</GlassButton>}
            {plan && <GlassButton variant="ghost" size="sm" onClick={() => openTask(taskId)}>查看交接任务</GlassButton>}
          </div>
        </> : (router && chiefId ?
          <p role="status" className="text-sm">正在读取已验收的内部任务…</p> :
          <p role="alert" className="text-sm">未确认当前部门主管或 Chief。不能确认交接。</p>)}
        {loading && <p role="status" className="text-sm">正在读取获认可的交接文档…</p>}
        {preview && !currentPreview && <p role="alert" className="text-sm">任务版本或人员已变化。请重新核对，尚未确认交接。</p>}
        {currentPreview && <>
          <section aria-label="已获认可的交接文档" className="space-y-2">
            <h3 className="text-sm font-semibold">任务修订 {currentPreview.taskRevision} · 文档第 {currentPreview.documentVersion} 版</h3>
            <p className="text-sm">原任「{name(currentPreview.outgoingEmployeeId)}」仍在职，改为本部门执行人；接任「{name(currentPreview.incomingEmployeeId)}」成为本部门主管。</p>
            <pre className="whitespace-pre-wrap break-words rounded border border-current/15 p-3 text-sm">{currentPreview.body}</pre>
          </section>
          <p className="text-sm">双方保留各自的私有记忆，不移交旧私聊或会话。旧会话归档，不再带入后续模型请求。接任者自行决定记下哪些内容。未结任务或清理责任会阻止交接，不会自动转移。</p>
          <GlassButton variant="prominent" disabled={plans.isFetching || loading} onClick={submit}>确认主管交接</GlassButton>
        </>}
      </>}
    </GlassSurface>
  </dialog>;
}
