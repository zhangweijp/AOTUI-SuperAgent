import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  Maximize2,
  Minimize2,
  Pin,
  PinOff,
  Quote,
  X,
} from 'lucide-react';
import type {
  AgentActivitySummary,
  ChiefMessageDispatchState,
  ChiefMessageItem,
} from '../../contracts/api';
import {
  describeBlockingReason,
  describeHostStatus,
  formatUtcTime,
} from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import { TaskReviewControls } from '../../features/tasks/TaskReviewControls';
import { GlassButton, GlassSurface, GlassToolbar } from '../glass';
import {
  AvatarMonogram,
  DeliveryStageBadge,
  FailClosedBanner,
  SafeMarkdown,
  StatusPill,
  TaskStatusBadge,
} from '../status/StatusBadges';

interface ChiefConversationPanelProps {
  tenantId: string;
  variant: 'full' | 'floating';
  chiefActivity?: AgentActivitySummary | null;
  onExpandToFull?: () => void;
  onMinimizeToOrb?: () => void;
  isPinned?: boolean;
  onTogglePin?: () => void;
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>;
}

function dispatchLabel(state?: ChiefMessageDispatchState | null): string | null {
  switch (state) {
    case 'saved':
      return '已保存';
    case 'host_accepted':
      return '已受理，等待 Chief 接手';
    case 'handoff_completed':
      return '已送达 Chief';
    case 'unknown':
      return '投递状态未知，请刷新确认';
    default:
      return null;
  }
}

export const ChiefConversationPanel: React.FC<ChiefConversationPanelProps> = ({
  tenantId,
  variant,
  chiefActivity,
  onExpandToFull,
  onMinimizeToOrb,
  isPinned,
  onTogglePin,
  dragHandleProps,
}) => {
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();

  const draftText = useUiStore((s) => s.chiefDraftTextByTenant[tenantId] ?? '');
  const setDraftText = useUiStore((s) => s.setChiefDraftText);
  const quoteDraft = useUiStore((s) => s.chiefQuoteDraft);
  const clearQuoteDraft = useUiStore((s) => s.clearQuoteDraft);
  const openTaskDrawer = useUiStore((s) => s.openTaskDrawer);
  const setActiveTab = useUiStore((s) => s.setActiveTab);

  const [sendError, setSendError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const activeQuote = quoteDraft && quoteDraft.tenantId === tenantId ? quoteDraft.quote : null;

  const messagesQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'chief_messages'),
    enabled: Boolean(client && tenantId),
    queryFn: ({ signal }) =>
      client!.listChiefMessages(tenantId, { limit: 100 }, { signal: signal ?? getTenantSignal() }),
  });

  const sendMutation = useMutation({
    mutationFn: async (payload: { content: string; operationKey: string }) => {
      if (!client) throw new Error('本地后台服务未连接，暂时无法发送。');
      return client.sendChiefMessage(
        tenantId,
        {
          operationKey: payload.operationKey,
          content: payload.content,
          quotedContext: activeQuote ?? undefined,
        },
        { signal: getTenantSignal() },
      );
    },
    onSuccess: () => {
      setSendError(null);
      setDraftText(tenantId, '');
      if (activeQuote) clearQuoteDraft();
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'chief_messages') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'overview') });
    },
    onError: (err) => {
      setSendError(err instanceof Error ? err.message : '发送失败，请稍后重试。');
    },
  });

  const messages = messagesQuery.data?.items ?? [];

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, tenantId]);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const content = draftText.trim();
    if (!content || sendMutation.isPending) return;
    sendMutation.mutate({ content, operationKey: createOperationKey() });
  };

  const chiefStatusInfo = chiefActivity
    ? describeHostStatus(chiefActivity.hostStatus, chiefActivity.pendingAttentionCount)
    : null;
  const chiefBlockingInfo =
    chiefActivity && chiefActivity.blockingReason !== 'none'
      ? describeBlockingReason(chiefActivity.blockingReason, chiefActivity.blockingDetail)
      : null;

  const chiefStatusText =
    chiefBlockingInfo?.chiefBarLabel || chiefStatusInfo?.chiefBarLabel || '状态加载中…';
  const chiefStatusTone = chiefBlockingInfo?.tone ?? chiefStatusInfo?.tone ?? 'neutral';
  const chiefRunning =
    chiefActivity?.hostStatus.primary === 'Resident' &&
    chiefActivity.hostStatus.substate === 'Running';

  const allLinkedRootTasks = messages.flatMap((m) => m.linkedRootTasks);

  const headerTitle = (
    <div className="flex items-center gap-2.5 min-w-0">
      <AvatarMonogram name={chiefActivity?.displayName ?? 'C'} tone="accent" size="sm" />
      <div className="min-w-0">
        <div className="flex items-center gap-2.5">
          <span className="font-display truncate text-[14.5px] font-semibold tracking-[-0.02em]">
            {chiefActivity?.displayName ?? 'Chief'}
          </span>
          <StatusPill
            tone={chiefStatusTone}
            label={chiefStatusText}
            pulse={chiefRunning}
            emphasis={chiefBlockingInfo ? 'tinted' : 'subtle'}
          />
        </div>
        {chiefActivity?.blockingDetail && chiefActivity.blockingReason !== 'none' && (
          <p className="mt-0.5 truncate text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
            {chiefActivity.blockingDetail}
          </p>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {variant === 'full' ? (
        <GlassToolbar left={headerTitle} bordered />
      ) : (
        <div
          {...dragHandleProps}
          className="flex items-center justify-between gap-2 border-b px-4 py-3 cursor-grab active:cursor-grabbing select-none"
          style={{ borderColor: 'var(--canvas-hairline)' }}
        >
          <div className="min-w-0 flex-1">{headerTitle}</div>
          <div className="flex items-center gap-0.5 shrink-0">
            {onTogglePin && (
              <GlassButton
                variant="ghost"
                size="icon"
                pill={false}
                onClick={onTogglePin}
                aria-label={isPinned ? '取消固定浮窗' : '固定浮窗'}
                title={isPinned ? '取消固定' : '固定浮窗'}
                style={{ color: isPinned ? 'var(--text-primary)' : 'var(--text-secondary)' }}
              >
                {isPinned ? (
                  <Pin className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                ) : (
                  <PinOff className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                )}
              </GlassButton>
            )}
            {onExpandToFull && (
              <GlassButton
                variant="ghost"
                size="icon"
                pill={false}
                onClick={onExpandToFull}
                aria-label="放大到 Chief 全屏视图"
                title="展开全屏"
              >
                <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
              </GlassButton>
            )}
            {onMinimizeToOrb && (
              <GlassButton
                variant="ghost"
                size="icon"
                pill={false}
                onClick={onMinimizeToOrb}
                aria-label="收起 Chief 浮窗"
                title="收起"
              >
                <Minimize2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
              </GlassButton>
            )}
          </div>
        </div>
      )}

      {/* Body Split */}
      <div className="flex flex-1 min-h-0">
        {/* Conversation Column */}
        <div className="relative flex flex-1 flex-col min-w-0 min-h-0">
          <div
            ref={scrollRef}
            className={`scroll-edge-mask flex-1 overflow-y-auto ${
              variant === 'full' ? 'px-7 pb-6' : 'px-4 pb-4'
            }`}
            style={{ overscrollBehavior: 'contain' }}
          >
            <div className="scroll-edge-fade-top" aria-hidden="true" />
            <div
              className={
                variant === 'full' ? 'mx-auto max-w-[740px] pt-5 space-y-5' : 'pt-4 space-y-4'
              }
            >
              {messagesQuery.isError && (
                <FailClosedBanner
                  title="无法读取 Chief 会话记录"
                  error={{
                    code: 'HOST_UNAVAILABLE',
                    message:
                      messagesQuery.error instanceof Error
                        ? messagesQuery.error.message
                        : '请检查本地后台连接状态。',
                  }}
                  onRetry={() => void messagesQuery.refetch()}
                />
              )}

              {messagesQuery.isLoading && (
                <div className="py-12 text-center text-[13px]" style={{ color: 'var(--text-tertiary)' }}>
                  正在加载会话…
                </div>
              )}

              {!messagesQuery.isLoading && !messagesQuery.isError && messages.length === 0 && (
                <div className="py-16 text-center">
                  <p className="font-display text-[16px] font-semibold tracking-[-0.015em]">
                    向 Chief 下达第一个目标
                  </p>
                  <p className="mt-1.5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                    Chief 会在这里回复。需要后续交付的工作可跟进执行和验收进度。
                  </p>
                </div>
              )}

              {messages.map((msg) => (
                <MessageRow
                  key={msg.messageId}
                  msg={msg}
                  tenantId={tenantId}
                  onOpenTask={(taskId) => openTaskDrawer(taskId)}
                />
              ))}
            </div>
          </div>

          {/* Floating Refractive Liquid Glass Composer */}
          <form
            onSubmit={handleSubmit}
            className={variant === 'full' ? 'px-7 pb-5 pt-2' : 'px-3.5 pb-3.5 pt-2'}
          >
            <div className={variant === 'full' ? 'mx-auto max-w-[740px]' : ''}>
              {activeQuote && (
                <div
                  className="mb-2 flex items-start justify-between gap-2.5 rounded-[10px] border px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: 'var(--canvas-surface-grouped)',
                    borderColor: 'var(--canvas-hairline-strong)',
                  }}
                >
                  <div className="min-w-0">
                    <div
                      className="flex items-center gap-1.5 font-medium"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      <Quote className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span className="truncate">引用摘录 · {activeQuote.sourceLabel}</span>
                    </div>
                    <p className="mt-0.5 line-clamp-2" style={{ color: 'var(--text-secondary)' }}>
                      {activeQuote.excerpt}
                    </p>
                    <p className="mt-0.5 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                      仅发送本条摘录，不授予 Chief 原会话读权。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={clearQuoteDraft}
                    aria-label="移除引用草稿"
                    className="shrink-0 rounded-full p-1 hover:bg-[var(--sidebar-item-hover)] cursor-pointer"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}

              {sendError && (
                <p role="alert" className="mb-2 text-[12px]" style={{ color: 'var(--state-danger)' }}>
                  {sendError}
                </p>
              )}

              <GlassSurface
                variant="floating-bar"
                className="flex items-end gap-2.5 rounded-[16px] pl-4 pr-2.5 py-2.5 focus-within:border-[var(--text-primary)] focus-within:shadow-[0_0_0_2.5px_var(--accent-ring)]"
              >
                <label htmlFor={`chief-input-${variant}`} className="sr-only">
                  给 Chief 发消息
                </label>
                <textarea
                  id={`chief-input-${variant}`}
                  rows={2}
                  value={draftText}
                  onChange={(e) => setDraftText(tenantId, e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      handleSubmit();
                    }
                  }}
                  placeholder="描述你的目标或补充上下文…"
                  className="flex-1 resize-none bg-transparent py-0.5 text-[13.5px] leading-relaxed outline-none placeholder:text-[var(--text-tertiary)]"
                  style={{ color: 'var(--text-primary)' }}
                />
                <div className="flex items-center gap-2 shrink-0 pb-0.5">
                  <kbd className="vercel-kbd hidden sm:inline-block" aria-hidden="true">
                    ⌘↩
                  </kbd>
                  <button
                    type="submit"
                    disabled={!draftText.trim() || sendMutation.isPending || !client}
                    aria-label="发送消息给 Chief"
                    title="发送（⌘ Enter）"
                    className={`flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full transition-[background-color,color,transform] duration-150 cursor-pointer disabled:pointer-events-none ${
                      draftText.trim() ? 'vercel-btn-primary' : ''
                    }`}
                    style={
                      draftText.trim()
                        ? undefined
                        : {
                            backgroundColor: 'var(--state-neutral-bg)',
                            color: 'var(--text-tertiary)',
                          }
                    }
                  >
                    <ArrowUp className="h-4 w-4" strokeWidth={2.2} aria-hidden="true" />
                  </button>
                </div>
              </GlassSurface>
            </div>
          </form>
        </div>

        {/* Full-Width Right Companion Rail */}
        {variant === 'full' && (
          <aside
            className="hidden xl:flex w-[288px] shrink-0 flex-col border-l px-5 py-5 overflow-y-auto"
            style={{ borderColor: 'var(--canvas-hairline)' }}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[12.5px] font-semibold tracking-[-0.01em]">关联目标与交付</h3>
              <button
                type="button"
                onClick={() => setActiveTab('tasks')}
                className="text-[12px] font-medium transition-colors hover:text-[var(--text-primary)] cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                全部任务
              </button>
            </div>

            {allLinkedRootTasks.length === 0 ? (
              <p className="mt-4 text-[12.5px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                下达目标后，Chief 建立的正式根任务和交付回执会锚定在这里。
              </p>
            ) : (
              <div className="mt-3 divide-y" style={{ borderColor: 'var(--canvas-hairline)' }}>
                {allLinkedRootTasks.map((anchor) => (
                  <button
                    key={anchor.rootTaskId}
                    type="button"
                    onClick={() => openTaskDrawer(anchor.rootTaskId)}
                    className="group flex w-full items-start justify-between gap-2 py-3 text-left transition-colors hover:opacity-85 cursor-pointer"
                    style={{ borderColor: 'var(--canvas-hairline)' }}
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium leading-snug" style={{ color: 'var(--text-primary)' }}>
                        {anchor.title}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <DeliveryStageBadge
                          stage={anchor.deliveryStage}
                          receipt={anchor.deliveryReceipt}
                        />
                        {anchor.status === 'cancelled' && (
                          <TaskStatusBadge
                            status={anchor.status}
                            cleanupStatus={anchor.cancellationCleanupStatus}
                          />
                        )}
                      </div>
                      <div
                        className="mt-1.5 font-mono text-[11px] tabular-nums"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        {anchor.assigneeName} · {anchor.childCounts.accepted}/{anchor.childCounts.total}
                      </div>
                    </div>
                    <ChevronRight
                      className="h-4 w-4 shrink-0 mt-0.5 transition-transform group-hover:translate-x-0.5"
                      strokeWidth={1.75}
                      style={{ color: 'var(--text-tertiary)' }}
                      aria-hidden="true"
                    />
                  </button>
                ))}
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
};

const MessageRow: React.FC<{
  msg: ChiefMessageItem;
  tenantId: string;
  onOpenTask: (taskId: string) => void;
}> = ({ msg, tenantId, onOpenTask }) => {
  const isOwner = msg.sender.kind === 'human_owner';
  const dispatchText = isOwner ? dispatchLabel(msg.dispatchState) : null;

  return (
    <div
      data-message-id={msg.messageId}
      className={`flex flex-col ${isOwner ? 'items-end' : 'items-start'}`}
    >
      <div
        className="mb-1 flex items-center gap-2 px-1 text-[11.5px]"
        style={{ color: 'var(--text-tertiary)' }}
      >
        <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
          {msg.sender.displayName}
        </span>
        <span className="font-mono text-[11px] tabular-nums">{formatUtcTime(msg.createdAt)}</span>
      </div>

      <div
        className={`max-w-[82%] border px-4 py-3 ${
          isOwner ? 'rounded-[14px] rounded-br-[4px]' : 'rounded-[14px] rounded-bl-[4px]'
        }`}
        style={
          isOwner
            ? {
                background: 'var(--owner-bubble-bg)',
                borderColor: 'var(--owner-bubble-border)',
                color: 'var(--owner-bubble-fg)',
                boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.16)',
              }
            : {
                backgroundColor: 'var(--canvas-surface-grouped)',
                borderColor: msg.deliveredForRootTaskId
                  ? 'var(--state-success-border)'
                  : 'var(--canvas-hairline)',
                color: 'var(--text-primary)',
              }
        }
      >
        {msg.deliveredForRootTaskId && (
          <div
            className="mb-2.5 flex items-center justify-between gap-3 border-b pb-2"
            style={{ borderColor: 'var(--canvas-hairline)' }}
          >
            <span
              className="inline-flex items-center gap-1.5 text-[12px] font-semibold"
              style={{ color: 'var(--state-success)' }}
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
              正式成果已交付
            </span>
            <button
              type="button"
              onClick={() => onOpenTask(msg.deliveredForRootTaskId!)}
              className="inline-flex items-center gap-0.5 text-[12px] font-medium transition-opacity hover:opacity-80 cursor-pointer"
              style={{ color: 'var(--text-primary)' }}
            >
              查看证据链
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {msg.quotedContext && (
          <div
            className="mb-2 rounded-[8px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: isOwner
                ? 'var(--owner-bubble-quote-bg)'
                : 'var(--canvas-surface-elevated)',
              borderColor: isOwner ? 'rgba(255,255,255,0.14)' : 'var(--canvas-hairline)',
            }}
          >
            <div className="flex items-center gap-1 font-medium opacity-90">
              <Quote className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{msg.quotedContext.sourceLabel}</span>
            </div>
            <p className="mt-0.5 opacity-90">{msg.quotedContext.excerpt}</p>
          </div>
        )}

        {isOwner ? (
          <p className="whitespace-pre-wrap text-[13.5px] leading-[1.62]">{msg.content}</p>
        ) : (
          <SafeMarkdown content={msg.content} />
        )}
        {msg.draftReview?.status === 'pending_review' && (
          <TaskReviewControls tenantId={tenantId} draft={msg.draftReview} />
        )}
      </div>

      {dispatchText && (
        <span className="mt-1 px-1 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
          {dispatchText}
        </span>
      )}

      {msg.linkedRootTasks.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5 max-w-[82%]">
          {msg.linkedRootTasks.map((anchor) => (
            <button
              key={anchor.rootTaskId}
              type="button"
              onClick={() => onOpenTask(anchor.rootTaskId)}
              className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-left text-[12px] transition-colors hover:bg-[var(--canvas-row-hover)] cursor-pointer"
              style={{
                backgroundColor: 'var(--canvas-surface-elevated)',
                borderColor: 'var(--canvas-hairline-strong)',
              }}
            >
              <span className="font-medium truncate max-w-[260px]" style={{ color: 'var(--text-primary)' }}>
                {anchor.title}
              </span>
              <DeliveryStageBadge stage={anchor.deliveryStage} receipt={anchor.deliveryReceipt} />
              <ChevronRight className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-tertiary)' }} aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
