import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import {
  clearCompanyKnowledgeDraft, readCompanyKnowledgeDraft, saveCompanyKnowledgeDraft, useUiStore,
  type PendingCompanyKnowledgeRelease,
} from '../../stores/ui-preferences';

export function CompanyKnowledgeDialog({ tenantId, companyName, onClose }: {
  tenantId: string;
  companyName: string;
  onClose: () => void;
}) {
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const openTaskDrawer = useUiStore((state) => state.openTaskDrawer);
  const element = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState(() => readCompanyKnowledgeDraft(tenantId));
  const [selectedId, selectId] = useState<string | null>(pending?.knowledgeId ?? null);
  const [cursor, setCursor] = useState<string>();
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const selected = pending?.knowledgeId ?? selectedId;

  useEffect(() => {
    const dialog = element.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const list = useQuery({
    queryKey: tenantQueryKey(tenantId, 'organization', 'published-knowledge', 'list', cursor),
    enabled: Boolean(client),
    queryFn: ({ signal }) => client!.listOwnerPublishedKnowledge(tenantId, { limit: 20, cursor }, { signal }),
  });
  const preview = useQuery({
    queryKey: tenantQueryKey(tenantId, 'organization', 'published-knowledge', 'detail', selected),
    enabled: Boolean(client && selected),
    refetchOnMount: 'always',
    queryFn: ({ signal }) => client!.readOwnerPublishedKnowledge(tenantId, selected!, { signal }),
  });

  const detail = preview.isSuccess && preview.data.knowledgeId === selected ? preview.data : null;
  const refresh = () => queryClient.invalidateQueries({
    queryKey: tenantQueryKey(tenantId, 'organization', 'published-knowledge'),
  });

  const release = useMutation({
    retry: false,
    mutationFn: (draft: PendingCompanyKnowledgeRelease) => {
      const signal = getTenantSignal();
      if (draft.tenantId !== useUiStore.getState().activeTenantId || signal.aborted) {
        throw new Error('原公司已切换。');
      }
      return client!.publishCompanyKnowledge(draft.tenantId, draft.knowledgeId, draft, { signal });
    },
    onSuccess: (result, draft) => {
      if (clearCompanyKnowledgeDraft(draft)) setPending(null);
      setNotice({ text: '已确认第 ' + result.publishedVersion + ' 版的公司发布回执，当前可见范围以刷新后的详情为准。', error: false });
      void refresh();
    },
    onError: (error, draft) => {
      if (error instanceof ApiClientError && error.code === 'REVISION_CONFLICT' && clearCompanyKnowledgeDraft(draft)) {
        setPending(null);
        selectId(null);
        setNotice({ text: '已审核版本发生变化，本次没有发布。请选择并重新核对。', error: true });
        void refresh();
        return;
      }
      setNotice({ text: '尚未确认发布结果。只重试原公司、原知识和原版本，不会发布新版本。', error: true });
    },
  });

  function submit() {
    if (!client || release.isPending || useUiStore.getState().activeTenantId !== tenantId) return;
    setNotice(undefined);
    const original = readCompanyKnowledgeDraft(tenantId);
    if (original) {
      setPending(original);
      // A recovered operation is shown before its explicit retry, not mistaken for a new approval.
      if (original.operationKey === pending?.operationKey) release.mutate(original);
      return;
    }
    if (pending || !detail || preview.isFetching || detail.audience !== 'department') return;
    const draft = {
      tenantId, knowledgeId: detail.knowledgeId, operationKey: createOperationKey(),
      expectedRevision: detail.revision, publishedVersion: detail.publishedVersion,
    };
    if (!saveCompanyKnowledgeDraft(draft)) {
      setNotice({ text: '无法在本机保留安全重试所需的版本信息，尚未提交。', error: true });
      return;
    }
    setPending(draft);
    release.mutate(draft);
  }

  return (
    <dialog ref={element} aria-labelledby="company-knowledge-title"
      className="m-auto w-[min(760px,94vw)] max-h-[90vh] overflow-auto rounded-xl p-0 text-inherit backdrop:bg-black/35"
      style={{ background: 'var(--canvas-bg)' }}
      onCancel={event => { event.preventDefault(); if (!release.isPending) onClose(); }}>
      <GlassSurface variant="sheet" className="space-y-4 p-5">
        <header className="flex items-center justify-between gap-2">
          <h2 id="company-knowledge-title" className="font-display text-[17px] font-semibold">公司知识</h2>
          <GlassButton variant="ghost" size="sm" disabled={release.isPending} onClick={onClose}>关闭</GlassButton>
        </header>
        <p className="text-sm">只列出部门已审核的版本。发布后，本公司「{companyName}」的在职员工可以查看该版，不会通知全员。</p>
        {notice && <p role={notice.error ? 'alert' : 'status'} className="text-sm">{notice.text}</p>}
        {pending && (
          <section aria-label="上次发布">
            <p className="text-sm">已保存第 {pending.publishedVersion} 版的原操作，只可按原参数重试。</p>
            <GlassButton className="mt-1" variant="prominent" size="sm" disabled={release.isPending} onClick={submit}>
              {release.isPending ? '确认中…' : '按原版本重试'}
            </GlassButton>
          </section>
        )}
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <section aria-label="部门已审核列表" className="space-y-2">
            {list.isError ? (
              <GlassButton variant="ghost" size="sm" onClick={() => void list.refetch()}>列表不可用，重试</GlassButton>
            ) : !list.isSuccess ? <p role="status" className="text-sm">正在读取已审核知识…</p> :
              list.data.items.length === 0 ? <p className="text-sm">没有可核对的知识。</p> : (
                <ul className="space-y-1">
                  {list.data.items.map(item => (
                    <li key={item.knowledgeId}>
                      <button type="button" className="w-full rounded px-2 py-1 text-left text-sm hover:underline disabled:opacity-60"
                        aria-pressed={selected === item.knowledgeId} disabled={Boolean(pending)}
                        onClick={() => { selectId(item.knowledgeId); setNotice(undefined); }}>
                        <span className="block break-words">{item.title}</span>
                        <span className="text-xs">第 {item.publishedVersion} 版 · {item.audience === 'company' ? '公司可见' : '部门可见'}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            <div className="flex flex-wrap gap-2">
              {cursor && <GlassButton variant="ghost" size="sm" onClick={() => setCursor(undefined)}>返回首页</GlassButton>}
              {list.isSuccess && list.data.nextCursor && (
                <GlassButton variant="ghost" size="sm" onClick={() => setCursor(list.data.nextCursor!)}>下一页</GlassButton>
              )}
            </div>
          </section>
          <section aria-label="核对发布版本" className="min-w-0 space-y-2">
            {selected && preview.isError ?
              <GlassButton variant="ghost" size="sm" onClick={() => void preview.refetch()}>此版本暂不可读，重新读取</GlassButton>
              : selected && !detail ? <p role="status" className="text-sm">正在读取版本…</p> : null}
            {detail ? (
              <>
                <h3 className="break-words font-semibold">{detail.title}</h3>
                <p className="text-sm">第 {detail.publishedVersion} 版 · 当前{detail.audience === 'company' ? '公司可见' : '部门可见'}</p>
                <div className="whitespace-pre-wrap break-words rounded border border-current/15 p-3 text-sm">
                  {detail.body}
                </div>
                {detail.sourceTasks.length > 0 && (
                  <ul aria-label="来源任务" className="space-y-1">
                    {detail.sourceTasks.map(source => <li key={source.id}>
                      <GlassButton variant="ghost" size="sm" disabled={release.isPending} onClick={() => {
                        const task = source.id;
                        onClose();
                        openTaskDrawer(task);
                      }}>查看来源任务 {source.id}</GlassButton>
                    </li>)}
                  </ul>
                )}
                {!pending && detail.audience === 'department' && (
                  <GlassButton variant="prominent" disabled={preview.isFetching || release.isPending} onClick={submit}>
                    将此版本发布到本公司
                  </GlassButton>
                )}
              </>
            ) : !selected ? <p className="text-sm">请从列表打开一版，核对正文和来源后再发布。</p> : null}
          </section>
        </div>
      </GlassSurface>
    </dialog>
  );
}
