import React, { useEffect, useId, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  SlidersHorizontal,
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  MessageCircleQuestion,
  PanelRight,
  Maximize2,
  Minimize2,
  Pin,
  PinOff,
  Quote,
  Network, PanelRightClose,
  ListChecks,
  X,
} from 'lucide-react';
import type {
  AgentActivitySummary,
  ChiefMessageDispatchState,
  ChiefMessageItem,
  SendChiefMessageInput,
} from '../../contracts/api';
import {
  describeBlockingReason,
  describeHostStatus,
  formatUtcTime,
} from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import { TaskReviewControls } from '../../features/tasks/TaskReviewControls';
import { AgentFace, WelcomeFaces } from '../status/AgentFace';
import { AgentProfile, ProgressCard, Stage, useWorkspaceTeam } from './Collaboration';
import { GlassButton, GlassSurface, GlassToolbar } from '../glass';
import {

  DeliveryStageBadge,
  FailClosedBanner,
  SafeMarkdown,
  StatusPill,
  TaskStatusBadge,
} from '../status/StatusBadges';

interface ChiefConversationPanelProps {
  tenantId: string;
  variant: 'full' | 'floating';
  agentName?: string;
  chiefActivity?: AgentActivitySummary | null;
  modelLabel?: string;
  pulse?: AgentActivitySummary[];
  jump?: { messageId: string };
  onJumpComplete?: () => void;
  onExpandToFull?: () => void;
  onMinimizeToOrb?: () => void;
  isPinned?: boolean;
  onTogglePin?: () => void;
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>;
}

const conversationStarters = [
  { icon: ListChecks, label: '整理本周工作', text: '帮我把这周的工作整理成一份优先级清单。' },
  { icon: MessageCircleQuestion, label: '梳理项目思路', text: '我有个新项目的想法。请先问我三个问题，帮我理清需求。' },
  { icon: ClipboardList, label: '准备访谈提纲', text: '帮我拟一份 30 分钟的访谈提纲，了解新用户上手时的困难。' },
];

function dispatchLabel(state?: ChiefMessageDispatchState | null): string | null {
  switch (state) {
    case 'saved':
      return '已保存';
    case 'host_accepted':
      return '已受理';
    case 'handoff_completed':
      return '已送达';
    case 'unknown':
      return '投递状态未知，请刷新确认';
    default:
      return null;
  }
}

export const ChiefConversationPanel: React.FC<ChiefConversationPanelProps> = ({
  tenantId,
  variant,
  agentName,
  chiefActivity,
  modelLabel, pulse = [], jump, onJumpComplete,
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
  const openTaskDrawer = useUiStore((s) => s.openTaskDrawer);
  const setActiveTab = useUiStore((s) => s.setActiveTab);

  const send = useUiStore(s => s.chiefSends[tenantId]);
  const beginSend = useUiStore(s => s.beginChiefSend);
  const settleSend = useUiStore(s => s.settleChiefSend);
  const repairModel = useUiStore(s => s.repairModel);
  const sending = !!send && !send.error;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const detailsDialog = useRef<HTMLDialogElement>(null);
  const detailsId = useId();
  const [railHidden, setRailHidden] = React.useState(false);

  const sendError = send?.input.content === draftText.trim() && !send.input.quotedContext ? send.error : undefined;
  const fixCredential = chiefActivity?.blockingReason === 'provider_auth_or_config_error' &&
    ['CREDENTIAL_UNAVAILABLE', 'PROVIDER_HTTP_401', 'PROVIDER_HTTP_403'].includes(chiefActivity.blockingDetail ?? '');
  const interrupted = chiefActivity?.blockingReason === 'provider_auth_or_config_error' &&
    chiefActivity.blockingDetail === 'E_TRANSPORT_UNCERTAIN' && !chiefActivity.nextRetryAt;
  const messagesQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'chief_messages'),
    enabled: Boolean(client && tenantId),
    queryFn: ({ signal }) =>
      client!.listChiefMessages(tenantId, { limit: 100 }, { signal: signal ?? getTenantSignal() }),
  });

  const sendMutation = useMutation({
    mutationKey: tenantQueryKey(tenantId, 'chief_messages'),
    mutationFn: async ({ tenant, input, signal }: { tenant: string; input: SendChiefMessageInput; signal: AbortSignal }) => {
      if (!client) throw new Error('本地服务未连接');
      const receipt = await client.sendChiefMessage(tenant, input, { signal });
      if (!receipt?.message?.messageId || receipt.message.content !== input.content ||
          receipt.message.sender.kind !== 'human_owner') throw new Error('消息回执不完整');
    },
    onSuccess: (_, { tenant, input }) => {
      settleSend(tenant, input.operationKey);
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenant, 'chief_messages') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenant, 'overview') });
    },
    onError: (err, { tenant, input }) => {
      const rejected = err instanceof ApiClientError && err.status >= 400 && err.status < 500;
      settleSend(tenant, input.operationKey, rejected ? err.message :
        '暂时无法确认发送结果。可直接重试，相同内容不会重复发送。');
    },
  });

  const messages = messagesQuery.data?.items ?? [];
  const welcomeOnly =
    messages.length === 1 &&
    messages[0].seq === 1 &&
    messages[0].sender.kind === 'agent' &&
    !messages[0].draftReview &&
    !messages[0].deliveredForRootTaskId &&
    !messages[0].linkedRootTasks.length;
  const isFirstConversation =
    messagesQuery.isSuccess && !messagesQuery.data.hasMore && (messages.length === 0 || welcomeOnly);
  const showStarters = isFirstConversation && !sendMutation.isSuccess;
  const centered = variant === 'full' && showStarters && messages.length === 0;
  const hasCustomDraft = Boolean(draftText) && !conversationStarters.some(({ text }) => text === draftText);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = isFirstConversation ? 0 : el.scrollHeight;
    }
  }, [messages.length, tenantId, isFirstConversation]);

  useEffect(() => {
    if (!jump || !messagesQuery.isSuccess) return;
    const row = Array.from(scrollRef.current?.querySelectorAll<HTMLElement>('[data-message-id]') ?? [])
      .find(el => el.dataset.messageId === jump.messageId);
    if (row) {
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: 'center' });
    }
    onJumpComplete?.();
  }, [jump, messagesQuery.isSuccess, onJumpComplete]);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const content = draftText.trim();
    if (!client || !content || sending) return;
    const input = beginSend(tenantId, { content, operationKey: createOperationKey() });
    if (input) sendMutation.mutate({ tenant: tenantId, input, signal: getTenantSignal() });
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

  const allLinkedRootTasks = Array.from(new Map(messages.flatMap(message =>
    message.linkedRootTasks.map(anchor => [anchor.rootTaskId, anchor] as const))).values());

  const intro = variant === 'full' && (!messagesQuery.data || isFirstConversation ||
    (!messagesQuery.data.hasMore && !allLinkedRootTasks.length &&
      !messages.some(m => m.draftReview || m.deliveredForRootTaskId) &&
      messages.filter(m => m.sender.kind === 'human_owner').length <= 1));
  const showDetails = variant === 'full' && messagesQuery.isSuccess && !intro;
  const team = useWorkspaceTeam(tenantId, variant === 'full' && messagesQuery.isSuccess);
  const model = modelLabel || team.model?.label || team.model?.modelId;
  const modelId = team.model?.modelId;
  const activeRoots = allLinkedRootTasks.filter(anchor => anchor.deliveryStage === 'in_execution');
  const tasks = useQuery({
    queryKey: tenantQueryKey(tenantId, 'tasks', 'collaboration'),
    enabled: !!client && showDetails && activeRoots.length > 0,
    queryFn: ({ signal }) => client!.listTaskTree(tenantId, { rootOnly: true, limit: 100 }, { signal }),
  });
  const showTeam = () => {
    detailsDialog.current?.close();
    setActiveTab('organization');
  };
  const title = intro && agentName ? agentName : 'SuperAgent';
  const headerTitle = centered ? (
    <h1 className="truncate text-[16px] font-semibold">{title === 'SuperAgent' ? '新对话' : '与' + title + '对话'}</h1>
  ) : (
    <div className="agent-heading">
      <AgentFace role="chief" size={26} />
      <div className="min-w-0">
        <div className="flex items-center gap-2.5">
          <span className="font-display truncate text-[14.5px] font-semibold tracking-[-0.02em]">
            {title}
          </span>
          {(!intro || chiefBlockingInfo) && <StatusPill
            tone={chiefStatusTone === 'success' ? 'info' : chiefStatusTone}
            label={chiefStatusText.replace(/^Chief /, '').replaceAll('Chief', 'SuperAgent')}
            pulse={chiefRunning}
            emphasis="tinted"
          />}
        </div>
        {!intro && chiefActivity?.blockingDetail && chiefActivity.blockingReason !== 'none' && (
          <p className="mt-0.5 truncate text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
            {chiefActivity.blockingDetail}
          </p>
        )}
      </div>
    </div>
  );

  const starters = showStarters && <section aria-label="首次对话引导" className="prompt-suggestions">
    {!centered && <h2 className="w-full text-center font-semibold">你想先完成什么？</h2>}
    {conversationStarters.map(({ icon: Icon, label, text }) =>
      <button type="button" key={text} disabled={hasCustomDraft || sending} title={text}
        onClick={() => { setDraftText(tenantId, text); composerRef.current?.focus(); }}>
        <Icon size={14} aria-hidden="true" />{label}
      </button>)}
  </section>;

  const details = (id?: string) => (
    <>
      <AgentProfile team={team} chief={chiefActivity} model={model} pulse={pulse} onTeam={showTeam} />
      <section className="conversation-detail-group linked-goals">
        <div className="flex items-center justify-between">
          <h3 id={id} className="text-[13px] font-semibold">关联目标与交付</h3>
          <button type="button" className="text-link inline-flex items-center text-[12px]"
            onClick={() => { detailsDialog.current?.close(); setActiveTab('tasks'); }}>
            全部任务<ChevronRight size={13} />
          </button>
        </div>
        {!allLinkedRootTasks.length && <p className="mt-3 text-[12px] text-[var(--text-secondary)]">
          任务开始后，这里会显示进度和交付结果。
        </p>}
        {allLinkedRootTasks.map(anchor => (
          <button key={anchor.rootTaskId} type="button" className="conversation-detail-item"
            onClick={() => { detailsDialog.current?.close(); openTaskDrawer(anchor.rootTaskId); }}>
            <span className="block text-[12.5px] font-medium">{anchor.title}</span>
            <span className="mt-2 flex flex-wrap items-center justify-between gap-1">
              <Stage anchor={anchor} />
              {anchor.status === 'cancelled' && <TaskStatusBadge status={anchor.status} cleanupStatus={anchor.cancellationCleanupStatus} />}
              <span className="text-[11px] text-[var(--text-secondary)]">
                {anchor.assigneeName} · {anchor.childCounts.accepted}/{anchor.childCounts.total}
              </span>
            </span>
          </button>
        ))}
      </section>
    </>
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      {variant === 'floating' && (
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
      <div className={`flex flex-1 min-h-0 ${variant === 'full' ? 'conversation-panes' : ''}`}>
        <div className={`relative flex flex-1 flex-col min-w-0 min-h-0 ${centered ? 'content-canvas first-chat' : variant === 'full' ? 'content-canvas overflow-hidden' : ''}`}>
          {variant === 'full' && (
            <GlassToolbar className="chat-toolbar" left={headerTitle} right={showDetails && <>
              <GlassButton type="button" className="conversation-rail-trigger" size="icon" pill
                aria-label="查看关联目标与交付" aria-haspopup="dialog" onClick={() => detailsDialog.current?.showModal()}>
                <PanelRight className="size-4" aria-hidden="true" />
              </GlassButton>
              <GlassButton type="button" className="conversation-rail-toggle" size="icon" pill
                aria-label={railHidden ? '展开协作台' : '收起协作台'} aria-expanded={!railHidden} onClick={() => setRailHidden(!railHidden)}>
                {railHidden ? <PanelRight size={16} /> : <PanelRightClose size={16} />}
              </GlassButton>
            </>} />
          )}
          <div
            hidden={centered}
            ref={scrollRef}
            className={`scroll-edge-mask flex-1 overflow-y-auto ${
              variant === 'full' ? 'px-7 pb-6' : 'px-4 pb-4'
            }`}
            style={{ overscrollBehavior: 'contain' }}
          >
            <div className="scroll-edge-fade-top" aria-hidden="true" />
            <div
              className={
                variant === 'full' ? 'mx-auto max-w-[880px] pt-5 space-y-[20px]' : 'pt-4 space-y-4'
              }
            >
              {messagesQuery.isError && (
                <FailClosedBanner
                  title="无法读取会话记录"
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

              {messages.map((msg, index) => {
                const receipt = allLinkedRootTasks.find(a => a.deliveryReceipt?.deliveryMessageId === msg.messageId)?.deliveryReceipt;
                const previous = messages[index - 1];
                return <React.Fragment key={msg.messageId}>
                  <MessageRow msg={msg} tenantId={tenantId} onOpenTask={openTaskDrawer}
                    revision={receipt?.status === 'delivered' ? receipt.terminalRevision : undefined}
                    grouped={!!previous && previous.sender.kind === 'agent' && msg.sender.kind === 'agent' &&
                      previous.sender.employeeId === msg.sender.employeeId && previous.sender.displayName === msg.sender.displayName}
                    introName={intro ? title : undefined} detailed={showDetails} />
                  {showDetails && msg.linkedRootTasks.filter(a => a.deliveryStage === 'in_execution').map(anchor =>
                    <ProgressCard key={anchor.rootTaskId} anchor={anchor} pulse={pulse} onOpen={openTaskDrawer}
                      root={tasks.data?.items.find(item => item.taskId === anchor.rootTaskId)} />)}
                </React.Fragment>;
              })}
            </div>
          </div>

          {centered && <div className="first-chat-hero"><WelcomeFaces /><h2>你想先完成什么？</h2></div>}
          <form
            onSubmit={handleSubmit}
            className={variant === 'full' ? 'px-[var(--shell-inset)] pb-[var(--shell-inset)] pt-2' : 'px-3.5 pb-3.5 pt-2'}
          >
            <div className={variant === 'full' ? 'mx-auto max-w-[860px]' : ''}>
              {interrupted && (
                <div role="alert" className="conversation-recovery mb-2 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span className="flex flex-1 items-start gap-2">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--state-warning-dot)]" aria-hidden="true" />
                    连接中断，原消息已保留。请检查网络或系统代理，再选择「恢复运行」。重试可能产生费用。
                  </span>
                  <GlassButton variant="subtle" onClick={() => {
                    useUiStore.getState().setGovernanceSubTab('host');
                    setActiveTab('governance');
                  }}>查看恢复选项</GlassButton>
                </div>
              )}
              {fixCredential && (
                <div role="alert" className="conversation-recovery mb-2 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span className="flex flex-1 items-start gap-2">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--state-danger-dot)]" aria-hidden="true" />
                    无法使用当前密钥。消息已保留，请检查密钥和模型访问权限。
                  </span>
                  <GlassButton variant="subtle" onClick={() => {
                    if (chiefActivity.modelProfileId) repairModel(tenantId, chiefActivity.modelProfileId);
                    else setActiveTab('models');
                  }}>修复模型配置</GlassButton>
                </div>
              )}
              {sendError && (
                <p role="alert" className="mb-2 text-[12px]" style={{ color: 'var(--state-danger)' }}>
                  {sendError}
                </p>
              )}

              <GlassSurface
                variant="floating-bar"
                className="conversation-composer flex flex-col gap-2 rounded-[var(--radius-card)] px-3 py-2.5"
              >
                <label htmlFor={`chief-input-${variant}`} className="sr-only">
                  给 SuperAgent 发消息
                </label>
                <textarea
                  ref={composerRef}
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
                  placeholder={showDetails && chiefActivity ? '给' + chiefActivity.displayName + '（SuperAgent）下达目标或补充上下文…' : '描述你的目标或补充上下文…'}
                  className="w-full min-w-0 resize-none bg-transparent px-1 py-0.5 text-[13.5px] leading-relaxed outline-none placeholder:text-[var(--text-tertiary)]"
                  style={{ color: 'var(--text-primary)' }}
                />
                <div className="flex items-center justify-end gap-2">
                  <div className="mr-auto flex items-center gap-2">
                    {showDetails && pulse.length > 1 && <button type="button" className="conversation-model" onClick={showTeam}
                      title="查看协作团队"><Network size={14} className="text-[var(--state-ai-dot)]" />团队协作</button>}
                  </div>
                  {model && <button type="button" className="conversation-model min-w-0 font-mono"
                    onClick={() => setActiveTab('models')} title={['查看模型配置', model, modelId].filter(Boolean).join(' · ')}>
                    <SlidersHorizontal size={13} className="shrink-0 text-[var(--state-ai-dot)]" /><span className="truncate">{modelId?.split('/').at(-1) || model}</span>
                  </button>}
                  <kbd className="vercel-kbd hidden sm:inline-block" aria-hidden="true">
                    ⌘↩
                  </kbd>
                  <button
                    type="submit"
                    disabled={!draftText.trim() || sending || !client}
                    aria-label="发送消息给 SuperAgent"
                    title="发送（⌘ / Ctrl + Enter）"
                    className="composer-send"
                  >
                    <ArrowUp className="h-4 w-4" strokeWidth={2.2} aria-hidden="true" />
                  </button>
                </div>
              </GlassSurface>
            </div>
          </form>
          {starters}
        </div>

        {showDetails && !railHidden && (
          <aside className="conversation-rail content-canvas" aria-label="关联目标与交付">
            {details()}
          </aside>
        )}
      </div>
      {showDetails && (
        <dialog ref={detailsDialog} className="conversation-detail-dialog glass-sheet" aria-labelledby={detailsId}>
          <GlassButton className="rail-dismiss" variant="ghost" size="icon" aria-label="关闭详情" onClick={() => detailsDialog.current?.close()}>
            <X className="size-4" aria-hidden="true" />
          </GlassButton>
          {details(detailsId)}
        </dialog>
      )}
    </div>
  );
};

const MessageRow: React.FC<{
  msg: ChiefMessageItem;
  revision?: number;
  grouped: boolean;
  introName?: string;
  detailed: boolean;
  tenantId: string;
  onOpenTask: (taskId: string) => void;
}> = ({ msg, tenantId, onOpenTask, grouped, detailed, introName, revision }) => {
  const isOwner = msg.sender.kind === 'human_owner';
  const compactLinks = msg.linkedRootTasks.filter(a => !detailed ||
    (a.deliveryStage !== 'in_execution' && a.deliveryStage !== 'delivered'));
  const dispatchText = isOwner ? dispatchLabel(msg.dispatchState) : null;

  return (
    <div
      data-message-id={msg.messageId} tabIndex={-1}
      className={`message-row flex flex-col ${isOwner ? 'items-end' : 'agent-message items-start'}`}
    >
      {!isOwner && !grouped && <>
        <div className="message-face"><AgentFace role="chief" size={28} /></div>
        <div className="mb-2 flex items-center gap-2">
          <span className="text-[12.5px] font-semibold">{introName ?? msg.sender.displayName}</span>
          <time className="font-mono text-[11px] text-[var(--text-tertiary)]">{formatUtcTime(msg.createdAt)}</time>
        </div>
      </>}
      <div className={`conversation-bubble ${isOwner ? 'conversation-bubble-owner' : ''} ${msg.deliveredForRootTaskId ? 'delivery-card' : ''}`}>
        {msg.deliveredForRootTaskId && (
          <div
            className="mb-2.5 flex flex-wrap items-center justify-between gap-2"
          >
            <span
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--state-success-bg)] px-2 py-1 text-[12px] font-medium"
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--state-success-dot)]" strokeWidth={2} aria-hidden="true" />
              <span>正式成果已交付</span>{revision && <span>· rev {revision}</span>}
            </span>
            <button
              type="button"
              onClick={() => onOpenTask(msg.deliveredForRootTaskId!)}
              className="text-link inline-flex items-center gap-0.5 text-[12px] font-medium cursor-pointer"
            >
              查看证据链
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {msg.quotedContext && (
          <div
            className="mb-2 rounded-[var(--radius-row)] px-3 py-2 text-[12px]"
            style={{
              backgroundColor: isOwner
                ? 'var(--owner-bubble-quote-bg)'
                : 'var(--canvas-surface-elevated)',
            }}
          >
            <div className="flex items-center gap-1 font-medium opacity-90">
              <Quote className="h-3 w-3 shrink-0 text-[var(--state-ai-dot)]" aria-hidden="true" />
              <span>{msg.quotedContext.sourceLabel}</span>
            </div>
            <p className="mt-0.5 opacity-90">{msg.quotedContext.excerpt}</p>
          </div>
        )}

        {isOwner ? (
          <p className="whitespace-pre-wrap break-words text-[13.5px] leading-[1.62]">{msg.content}</p>
        ) : (
          <SafeMarkdown content={msg.content} />
        )}
        {msg.draftReview?.status === 'pending_review' && (
          <TaskReviewControls tenantId={tenantId} draft={msg.draftReview} />
        )}
      </div>

      {dispatchText && (
        <span className="mt-1 px-1 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
          <time className="mr-2 font-mono">{formatUtcTime(msg.createdAt)}</time><span>{dispatchText}</span>
        </span>
      )}

      {compactLinks.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5 max-w-[82%]">
          {compactLinks.map((anchor) => (
            <button
              key={anchor.rootTaskId}
              type="button"
              onClick={() => onOpenTask(anchor.rootTaskId)}
              className="inline-flex max-w-full flex-wrap items-center gap-2 rounded-[var(--radius-row)] bg-[var(--canvas-surface-grouped)] px-3 py-1 text-left text-[12px] cursor-pointer"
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
