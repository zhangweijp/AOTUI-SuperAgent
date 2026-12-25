import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GlassButton, GlassSurface } from '../../components/glass';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import {
  clearCompanyKnowledgeDraft, readCompanyKnowledgeDraft, saveCompanyKnowledgeDraft, useUiStore,
  type PendingCompanyKnowledgeRelease,
} from '../../stores/ui-preferences';
import { useTranslation } from '../../i18n/react';

export function CompanyKnowledgeDialog({ tenantId, companyName, onClose }: {
  tenantId: string;
  companyName: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('organization');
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
        throw new Error(t('knowledge.companySwitched'));
      }
      return client!.publishCompanyKnowledge(draft.tenantId, draft.knowledgeId, draft, { signal });
    },
    onSuccess: (result, draft) => {
      if (clearCompanyKnowledgeDraft(draft)) setPending(null);
      setNotice({ text: t('knowledge.publishConfirmed', { version: result.publishedVersion }), error: false });
      void refresh();
    },
    onError: (error, draft) => {
      if (error instanceof ApiClientError && error.code === 'REVISION_CONFLICT' && clearCompanyKnowledgeDraft(draft)) {
        setPending(null);
        selectId(null);
        setNotice({ text: t('knowledge.revisionConflict'), error: true });
        void refresh();
        return;
      }
      setNotice({ text: t('knowledge.publishUnconfirmed'), error: true });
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
      setNotice({ text: t('knowledge.storageFailed'), error: true });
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
          <h2 id="company-knowledge-title" className="font-display text-[17px] font-semibold">{t('knowledge.title')}</h2>
          <GlassButton variant="ghost" size="sm" disabled={release.isPending} onClick={onClose}>{t('common.close')}</GlassButton>
        </header>
        <p className="text-sm">{t('knowledge.description', { name: companyName })}</p>
        {notice && <p role={notice.error ? 'alert' : 'status'} className="text-sm">{notice.text}</p>}
        {pending && (
          <section aria-label={t('knowledge.lastPublishAria')}>
            <p className="text-sm">{t('knowledge.savedVersion', { version: pending.publishedVersion })}</p>
            <GlassButton className="mt-1" variant="prominent" size="sm" disabled={release.isPending} onClick={submit}>
              {release.isPending ? t('knowledge.confirming') : t('knowledge.retryOriginalVersion')}
            </GlassButton>
          </section>
        )}
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <section aria-label={t('knowledge.listAria')} className="space-y-2">
            {list.isError ? (
              <GlassButton variant="ghost" size="sm" onClick={() => void list.refetch()}>{t('knowledge.listError')}</GlassButton>
            ) : !list.isSuccess ? <p role="status" className="text-sm">{t('knowledge.loadingList')}</p> :
              list.data.items.length === 0 ? <p className="text-sm">{t('knowledge.emptyList')}</p> : (
                <ul className="space-y-1">
                  {list.data.items.map(item => (
                    <li key={item.knowledgeId}>
                      <button type="button" className="w-full rounded px-2 py-1 text-left text-sm hover:underline disabled:opacity-60"
                        aria-pressed={selected === item.knowledgeId} disabled={Boolean(pending)}
                        onClick={() => { selectId(item.knowledgeId); setNotice(undefined); }}>
                        <span className="block break-words">{item.title}</span>
                        <span className="text-xs">{t('knowledge.itemMeta', { version: item.publishedVersion, audience: t(item.audience === 'company' ? 'knowledge.audienceCompany' : 'knowledge.audienceDepartment') })}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            <div className="flex flex-wrap gap-2">
              {cursor && <GlassButton variant="ghost" size="sm" onClick={() => setCursor(undefined)}>{t('common.firstPage')}</GlassButton>}
              {list.isSuccess && list.data.nextCursor && (
                <GlassButton variant="ghost" size="sm" onClick={() => setCursor(list.data.nextCursor!)}>{t('common.nextPage')}</GlassButton>
              )}
            </div>
          </section>
          <section aria-label={t('knowledge.reviewAria')} className="min-w-0 space-y-2">
            {selected && preview.isError ?
              <GlassButton variant="ghost" size="sm" onClick={() => void preview.refetch()}>{t('knowledge.detailError')}</GlassButton>
              : selected && !detail ? <p role="status" className="text-sm">{t('knowledge.loadingDetail')}</p> : null}
            {detail ? (
              <>
                <h3 className="break-words font-semibold">{detail.title}</h3>
                <p className="text-sm">{t('knowledge.detailMeta', { version: detail.publishedVersion, audience: t(detail.audience === 'company' ? 'knowledge.audienceCompany' : 'knowledge.audienceDepartment') })}</p>
                <div className="whitespace-pre-wrap break-words rounded border border-current/15 p-3 text-sm">
                  {detail.body}
                </div>
                {detail.sourceTasks.length > 0 && (
                  <ul aria-label={t('knowledge.sourceTasksAria')} className="space-y-1">
                    {detail.sourceTasks.map(source => <li key={source.id}>
                      <GlassButton variant="ghost" size="sm" disabled={release.isPending} onClick={() => {
                        const task = source.id;
                        onClose();
                        openTaskDrawer(task);
                      }}>{t('knowledge.viewSourceTask', { id: source.id })}</GlassButton>
                    </li>)}
                  </ul>
                )}
                {!pending && detail.audience === 'department' && (
                  <GlassButton variant="prominent" disabled={preview.isFetching || release.isPending} onClick={submit}>
                    {t('knowledge.publishToCompany')}
                  </GlassButton>
                )}
              </>
            ) : !selected ? <p className="text-sm">{t('knowledge.pickOneHint')}</p> : null}
          </section>
        </div>
      </GlassSurface>
    </dialog>
  );
}
