import { WorkspaceHeader } from '../../components/workbench/WorkspaceHeader';
import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Pin, PinOff, Hash, MessageSquare, MessagesSquare, LockKeyhole, ArrowUpRight, SquareCheckBig } from 'lucide-react';
import type { AuditConversationSummary } from '../../contracts/api';
import { formatUtcTime } from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { useTranslation } from '../../i18n/react';
import { useUiStore } from '../../stores/ui-preferences';
import { SegmentedControl } from '../../components/glass';
import { CatAvatar } from '../../components/pixel-cat/CatAvatar';
import { AvatarMonogram, FailClosedBanner, SafeMarkdown } from '../../components/status/StatusBadges';

function conversationTitle(conv: AuditConversationSummary): string {
  return conv.title ?? conv.participants.map((p) => p.displayName).join(' · ');
}

export const ConversationsPage: React.FC<{ tenantId: string }> = ({ tenantId }) => {
  const { t } = useTranslation('conversations');
  const { client, getTenantSignal } = useAppRuntime();
  const selectedId = useUiStore((s) => s.selectedConversationId);
  const selectConversation = useUiStore((s) => s.selectConversation);
  const pinnedIds = useUiStore((s) => s.pinnedConversationsByTenant[tenantId]);
  const openTask = useUiStore(s => s.openTaskDrawer);
  const [kind, setKind] = useState<AuditConversationSummary['kind']>('dm');
  const togglePin = useUiStore((s) => s.togglePinConversation);
  const loadPinsForTenant = useUiStore((s) => s.loadPinsForTenant);

  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    loadPinsForTenant(tenantId);
  }, [tenantId, loadPinsForTenant]);

  const listQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'conversations', searchQuery),
    enabled: Boolean(client && tenantId),
    queryFn: ({ signal }) =>
      client!.listAuditConversations(
        tenantId,
        { query: searchQuery || undefined, limit: 100 },
        { signal: signal ?? getTenantSignal() },
      ),
  });

  const sortedConversations = useMemo(() => {
    const items = listQuery.data?.items ?? [];
    const pinSet = new Set(pinnedIds);
    return [...items].sort((a, b) => {
      const aPin = pinSet.has(a.conversationId) ? 0 : 1;
      const bPin = pinSet.has(b.conversationId) ? 0 : 1;
      if (aPin !== bPin) return aPin - bPin;
      return b.latestActivityAt.localeCompare(a.latestActivityAt);
    });
  }, [listQuery.data?.items, pinnedIds]);

  const conversations = sortedConversations.filter(c => c.kind === kind);
  const active = conversations.find(c => c.conversationId === selectedId) ?? conversations[0];
  const activeConvId = active?.conversationId;
  const switchKind = (next: typeof kind, id: string | null = null) => {
    setSearchQuery('');
    setKind(next);
    selectConversation(id);
  };
  const parent = sortedConversations.find(c => c.conversationId === active?.parentConversationId);

  const sourceId = active?.kind === 'thread' ? active.parentConversationId : undefined;
  const postId = active?.parentMessageId;
  const source = useQuery({
    queryKey: tenantQueryKey(tenantId, 'conversations', 'source', sourceId, postId),
    enabled: Boolean(client && sourceId && postId),
    queryFn: ({ signal }) => client!.readAuditMessages(tenantId, sourceId!, { aroundMessageId: postId, limit: 1 }, { signal }),
  });
  const post = source.data?.items.find(item => item.messageId === postId);
  const messagesQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'conversations', 'messages', activeConvId),
    enabled: Boolean(client && tenantId && activeConvId),
    queryFn: ({ signal }) =>
      client!.readAuditMessages(
        tenantId,
        activeConvId!,
        { limit: 100 },
        { signal: signal ?? getTenantSignal() },
      ),
  });

  return (
    <div className="workspace-page">
      <WorkspaceHeader title={t('title')} query={searchQuery} onSearch={setSearchQuery}
        searchId="audit-conv-search" searchLabel={t('searchAria')}>
        <SegmentedControl ariaLabel={t('messagesAria')} value={kind} onChange={switchKind}
          options={[
            { id: 'dm', label: t('dm'), icon: MessageSquare },
            { id: 'channel', label: t('channel'), icon: Hash },
            { id: 'thread', label: t('thread'), icon: MessagesSquare },
          ]}/>
      </WorkspaceHeader>
      <div className="workspace-split">
      <aside className="workbench-index audit-index flex shrink-0 flex-col">
        <div className="flex-1 space-y-1 overflow-y-auto p-2">
          {listQuery.isError && (
            <div className="p-2">
              <FailClosedBanner
                title={t('listErrorTitle')}
                error={{
                  code: 'HOST_UNAVAILABLE',
                  message: listQuery.error instanceof Error ? listQuery.error.message : t('readFailed'),
                }}
                onRetry={() => void listQuery.refetch()}
              />
            </div>
          )}

          {listQuery.isSuccess && conversations.length === 0 && (
            <div className="px-4 py-12 text-center text-[13px]" style={{ color: 'var(--text-tertiary)' }}>
              {t(kind === 'dm' ? 'emptyList' : 'emptyGroup')}
            </div>
          )}

          {conversations.map((conv) => {
            const isSelected = conv.conversationId === activeConvId;
            const isPinned = pinnedIds?.includes(conv.conversationId);
            const leadAgent = conv.participants.find((p) => p.kind === 'agent') ?? null;
            const leadName = conv.participants[0]?.displayName ?? t('fallbackInitial');
            return (
              <div
                key={conv.conversationId}
                className="group relative flex items-center gap-2.5 rounded-[10px] px-2.5 py-2.5 transition-colors"
                style={{
                  backgroundColor: isSelected ? 'var(--canvas-surface-elevated)' : 'transparent',
                }}
              >
                {kind === 'channel' ? <Hash size={20}/> : kind === 'thread' ? <MessagesSquare size={20}/> : leadAgent ? (
                  <CatAvatar
                    tenantId={tenantId}
                    role={leadAgent.role}
                    employeeId={leadAgent.employeeId}
                    mode="icon"
                    size={30}
                  />
                ) : (
                  <AvatarMonogram
                    name={leadName}
                    tone={conv.isChiefDirect ? 'accent' : 'neutral'}
                    size="sm"
                  />
                )}
                <button
                  type="button"
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => selectConversation(conv.conversationId)}
                  className="min-w-0 flex-1 text-left cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-semibold">
                      {conversationTitle(conv)}
                    </span>
                    <span
                      className="shrink-0 font-mono text-[11px] tabular-nums"
                      style={{ color: 'var(--text-tertiary)' }}
                    >
                      {formatUtcTime(conv.latestActivityAt)}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                    {conv.latestMessagePreview ?? t('noMessagesPreview')}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => togglePin(tenantId, conv.conversationId)}
                  aria-label={t(isPinned ? 'unpin' : 'pin')}
                  title={t(isPinned ? 'unpinTitle' : 'pinTitle')}
                  className={`shrink-0 rounded-md p-1 transition-opacity focus-visible:opacity-100 cursor-pointer ${
                    isPinned ? 'opacity-100' : 'opacity-0 group-hover:opacity-75'
                  }`}
                  style={{ color: isPinned ? 'var(--text-primary)' : 'var(--text-tertiary)' }}
                >
                  {isPinned ? (
                    <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <PinOff className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </aside>

      {/* Right Detail Reader */}
      <section
        className="audit-reader flex flex-1 flex-col min-w-0 min-h-0"
        aria-label={messagesQuery.data ? conversationTitle(messagesQuery.data.conversation) : t('messagesAria')}
      >
        {active && <div className="mb-3 flex items-center justify-between gap-3 px-2">
          <h2 className="truncate font-semibold text-[15px]">{conversationTitle(active)}</h2>
          <span className="flex items-center gap-1 shrink-0 text-[12px]"><LockKeyhole size={13}/>{t('readOnly')}</span>
        </div>}
        {active?.linkedTask && <button type="button" className="audit-link" onClick={() => openTask(active.linkedTask!.taskId)}>
          <SquareCheckBig size={16}/>{active.linkedTask.title}
        </button>}
        {parent && <button type="button" className="audit-link" onClick={() => switchKind(parent.kind, parent.conversationId)}>
          <Hash size={15}/>{conversationTitle(parent)}<ArrowUpRight size={14}/>
        </button>}
        {post && <blockquote className="audit-excerpt p-3 mb-3 text-[13px]">
          <strong>{post.sender.displayName}</strong>
          <p className="line-clamp-3">{post.redacted ? t('restrictedContent') : post.content}</p>
        </blockquote>}
        {!activeConvId ? (
          <div
            className="flex flex-1 items-center justify-center text-[13px]"
            style={{ color: 'var(--text-tertiary)' }}
          >
            {t('selectPrompt')}
          </div>
        ) : messagesQuery.isLoading ? (
          <div role="status" className="p-4 text-[13px] text-[var(--text-tertiary)]">{t('loadingConversation')}</div>
        ) : (
          <div className="flex-1 overflow-y-auto px-[var(--shell-inset)] pb-6">
            <div className="mx-auto max-w-[780px] pt-[var(--shell-inset)]">
              {messagesQuery.isError && (
                <div className="mb-4">
                  <FailClosedBanner
                    title={t('messagesErrorTitle')}
                    error={{
                      code: 'HOST_UNAVAILABLE',
                      message:
                        messagesQuery.error instanceof Error ? messagesQuery.error.message : t('readFailed'),
                    }}
                    onRetry={() => void messagesQuery.refetch()}
                  />
                </div>
              )}
              {(messagesQuery.data?.items ?? []).length > 0 && (
                <div className="space-y-3">
                  {(messagesQuery.data?.items ?? []).map((msg) => (
                    <article
                      key={msg.messageId}
                      className={`audit-message ${kind === 'dm' && msg.sender.kind === active?.participants[1]?.kind && msg.sender.employeeId === active?.participants[1]?.employeeId ? 'audit-other' : ''}`}
                    >
                      <div className="flex flex-wrap items-center gap-2.5 text-[12px]">
                        {msg.sender.kind === 'agent' ? (
                          <CatAvatar
                            tenantId={tenantId}
                            role={msg.sender.role}
                            employeeId={msg.sender.employeeId}
                            mode="icon"
                            size={28}
                          />
                        ) : (
                          <AvatarMonogram name={msg.sender.displayName} size="sm" />
                        )}
                        <span className="font-semibold text-[13px]">{msg.sender.displayName}</span>
                        <span
                          className="font-mono text-[11px] tabular-nums"
                          style={{ color: 'var(--text-tertiary)' }}
                        >
                          #{String(msg.seq).padStart(2, '0')} · {formatUtcTime(msg.createdAt)}
                        </span>
                      </div>
                      <div className="audit-excerpt mt-2.5 p-3">
                        {msg.redacted ? (
                          <p className="text-[12.5px] italic" style={{ color: 'var(--text-tertiary)' }}>
                            {t('redacted', { reason: msg.redactionReason ?? t('restrictedContent') })}
                          </p>
                        ) : (
                          <SafeMarkdown content={msg.content} />
                        )}
                      </div>
                      {kind === 'channel' && sortedConversations.filter(c => c.kind === 'thread' && c.parentConversationId === activeConvId && c.parentMessageId === msg.messageId).map(reply =>
                        <button type="button" className="audit-link" key={reply.conversationId} onClick={() => switchKind('thread', reply.conversationId)}>
                          <MessagesSquare size={15}/>{conversationTitle(reply)}<ArrowUpRight size={14}/>
                        </button>)}
                    </article>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
      </div>
    </div>
  );
};
