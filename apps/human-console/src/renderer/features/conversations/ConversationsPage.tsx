import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Eye, Pin, PinOff, Quote } from 'lucide-react';
import type { AuditConversationSummary } from '../../contracts/api';
import { formatUtcTime } from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { useUiStore } from '../../stores/ui-preferences';
import { GlassButton, GlassSearch, GlassToolbar } from '../../components/glass';
import { AvatarMonogram, FailClosedBanner, SafeMarkdown } from '../../components/status/StatusBadges';

function conversationTitle(conv: AuditConversationSummary): string {
  return conv.participants.map((p) => p.displayName).join(' · ');
}

export const ConversationsPage: React.FC<{ tenantId: string }> = ({ tenantId }) => {
  const { client, getTenantSignal } = useAppRuntime();
  const selectedId = useUiStore((s) => s.selectedConversationId);
  const selectConversation = useUiStore((s) => s.selectConversation);
  const pinnedIds = useUiStore((s) => s.pinnedConversationsByTenant[tenantId] ?? []);
  const togglePin = useUiStore((s) => s.togglePinConversation);
  const loadPinsForTenant = useUiStore((s) => s.loadPinsForTenant);
  const stageQuoteForChief = useUiStore((s) => s.stageQuoteForChief);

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

  const activeConvId = selectedId ?? sortedConversations[0]?.conversationId ?? null;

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
    <div className="flex h-full min-h-0">
      {/* Left Master List */}
      <aside
        className="flex w-[300px] shrink-0 flex-col border-r"
        style={{ borderColor: 'var(--canvas-hairline)' }}
      >
        <div
          className="titlebar-drag border-b px-4 pt-3.5 pb-3 space-y-2.5"
          style={{ borderColor: 'var(--canvas-hairline)' }}
        >
          <h1 className="font-display text-[17px] font-semibold tracking-[-0.02em]">消息审计</h1>
          <div className="titlebar-no-drag">
            <GlassSearch
              id="audit-conv-search"
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="搜索成员或消息"
              ariaLabel="搜索员工或消息预览"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {listQuery.isError && (
            <div className="p-2">
              <FailClosedBanner
                title="无法读取私聊列表"
                error={{
                  code: 'HOST_UNAVAILABLE',
                  message: listQuery.error instanceof Error ? listQuery.error.message : '读取失败',
                }}
                onRetry={() => void listQuery.refetch()}
              />
            </div>
          )}

          {!listQuery.isLoading && sortedConversations.length === 0 && (
            <div className="px-4 py-12 text-center text-[13px]" style={{ color: 'var(--text-tertiary)' }}>
              暂无私聊记录
            </div>
          )}

          {sortedConversations.map((conv) => {
            const isSelected = conv.conversationId === activeConvId;
            const isPinned = pinnedIds.includes(conv.conversationId);
            const leadName = conv.participants[0]?.displayName ?? '会';
            return (
              <div
                key={conv.conversationId}
                className="group relative flex items-center gap-2.5 rounded-[10px] px-2.5 py-2.5 transition-colors"
                style={{
                  backgroundColor: isSelected ? 'var(--canvas-row-selected)' : 'transparent',
                }}
              >
                <AvatarMonogram
                  name={leadName}
                  tone={conv.isChiefDirect ? 'accent' : 'neutral'}
                  size="sm"
                />
                <button
                  type="button"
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
                    {conv.latestMessagePreview ?? '暂无消息'}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => togglePin(tenantId, conv.conversationId)}
                  aria-label={isPinned ? '取消本地置顶' : '本地置顶'}
                  title={isPinned ? '取消置顶' : '本地置顶（不改变员工状态）'}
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
      <section className="flex flex-1 flex-col min-w-0 min-h-0">
        {!activeConvId ? (
          <div
            className="flex flex-1 items-center justify-center text-[13px]"
            style={{ color: 'var(--text-tertiary)' }}
          >
            从左侧选择一条对话进行只读审计
          </div>
        ) : (
          <>
            <GlassToolbar
              bordered
              title={
                messagesQuery.data
                  ? conversationTitle(messagesQuery.data.conversation)
                  : '加载会话…'
              }
              subtitle={
                <span className="inline-flex items-center gap-1.5">
                  <Eye className="h-3 w-3 shrink-0" aria-hidden="true" />
                  只读审计 · 不影响员工已读水位
                </span>
              }
            />

            <div className="scroll-edge-mask flex-1 overflow-y-auto px-7 pb-28">
              <div className="scroll-edge-fade-top" aria-hidden="true" />
              <div className="mx-auto max-w-[780px] pt-5">
                {messagesQuery.isError && (
                  <div className="mb-4">
                    <FailClosedBanner
                      title="无法读取会话消息"
                      error={{
                        code: 'HOST_UNAVAILABLE',
                        message:
                          messagesQuery.error instanceof Error ? messagesQuery.error.message : '读取失败',
                      }}
                      onRetry={() => void messagesQuery.refetch()}
                    />
                  </div>
                )}

                {(messagesQuery.data?.items ?? []).length > 0 && (
                  <div className="vercel-frame divide-y" style={{ borderColor: 'var(--canvas-hairline)' }}>
                    {(messagesQuery.data?.items ?? []).map((msg) => (
                      <article
                        key={msg.messageId}
                        className="group px-5 py-4 transition-colors hover:bg-[var(--canvas-row-hover)]"
                        style={{ borderColor: 'var(--canvas-hairline)' }}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 text-[12px]">
                            <AvatarMonogram name={msg.sender.displayName} size="sm" />
                            <span className="font-semibold text-[13px]">{msg.sender.displayName}</span>
                            <span
                              className="font-mono text-[11px] tabular-nums"
                              style={{ color: 'var(--text-tertiary)' }}
                            >
                              #{String(msg.seq).padStart(2, '0')} · {formatUtcTime(msg.createdAt)}
                            </span>
                          </div>
                          <GlassButton
                            variant="glass"
                            size="sm"
                            onClick={() => {
                              const convTitle = messagesQuery.data
                                ? conversationTitle(messagesQuery.data.conversation)
                                : activeConvId;
                              stageQuoteForChief(tenantId, {
                                sourceKind: 'audit_message',
                                sourceConversationId: activeConvId,
                                sourceMessageId: msg.messageId,
                                sourceLabel: `${convTitle} · ${msg.sender.displayName} #${msg.seq}`,
                                excerpt: msg.content.slice(0, 260),
                                capturedAt: new Date().toISOString(),
                              });
                            }}
                            className="opacity-65 group-hover:opacity-100"
                          >
                            <Quote className="h-3 w-3" aria-hidden="true" />
                            引用给 Chief
                          </GlassButton>
                        </div>
                        <div className="mt-2.5 pl-[38px]">
                          {msg.redacted ? (
                            <p className="text-[12.5px] italic" style={{ color: 'var(--text-tertiary)' }}>
                              已按策略脱敏（{msg.redactionReason ?? '受限内容'}）
                            </p>
                          ) : (
                            <SafeMarkdown content={msg.content} />
                          )}
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
};
