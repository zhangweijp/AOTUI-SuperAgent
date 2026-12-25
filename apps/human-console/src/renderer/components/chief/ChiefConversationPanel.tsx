import React, { useEffect, useId, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  PanelRight,
  Maximize2,
  Minimize2,
  Pin,
  PinOff,
  Quote,
  PanelRightClose,
  X,
} from 'lucide-react';
import type {
  AgentActivitySummary,
  ChiefMessageDispatchState,
  ChiefMessageItem,
  CursorPage,
  SendChiefMessageInput,
} from '../../contracts/api';
import {
  deriveAgentPanelStatus,
  formatUtcTime,
} from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { tNs } from '../../i18n';
import { useTranslation } from '../../i18n/react';
import { formatApiError } from '../../i18n/errors';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import { TaskReviewControls } from '../../features/tasks/TaskReviewControls';
import { AgentFace } from '../status/AgentFace';
import { AddFiles, ComposerFiles } from './ComposerFiles';
import { ComposerModel } from './ComposerModel';
import { ConversationRightRail, ProgressCard, useWorkspaceTeam } from './Collaboration';
import { AgentProfileModal, type AgentProfileTab } from '../agent/AgentProfileModal';
import { GlassButton, GlassSurface, GlassToolbar } from '../glass';
import {

  DeliveryStageBadge,
  FailClosedBanner,
  SafeMarkdown,
  AgentStatusPill,
} from '../status/StatusBadges';

interface ChiefConversationPanelProps {
  tenantId: string;
  variant: 'full' | 'floating';
  agentName?: string;
  chiefActivity?: AgentActivitySummary | null;
  modelId?: string;
  pulse?: AgentActivitySummary[];
  jump?: { messageId: string };
  onJumpComplete?: () => void;
  onExpandToFull?: () => void;
  onMinimizeToOrb?: () => void;
  isPinned?: boolean;
  onTogglePin?: () => void;
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>;
}

function dispatchLabel(state?: ChiefMessageDispatchState | null): string | null {
  switch (state) {
    case 'saved':
      return tNs('chief', 'dispatch.saved');
    case 'host_accepted':
      return tNs('chief', 'dispatch.host_accepted');
    case 'handoff_completed':
      return tNs('chief', 'dispatch.handoff_completed');
    case 'unknown':
      return tNs('chief', 'dispatch.unknown');
    default:
      return null;
  }
}

export const ChiefConversationPanel: React.FC<ChiefConversationPanelProps> = ({
  tenantId,
  variant,
  agentName,
  chiefActivity,
  modelId, pulse = [], jump, onJumpComplete,
  onExpandToFull,
  onMinimizeToOrb,
  isPinned,
  onTogglePin,
  dragHandleProps,
}) => {
  const { t } = useTranslation('chief');
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();

  const draftText = useUiStore((s) => s.chiefDraftTextByTenant[tenantId] ?? '');
  const setDraftText = useUiStore((s) => s.setChiefDraftText);
  const openTaskDrawer = useUiStore((s) => s.openTaskDrawer);
  const setActiveTab = useUiStore((s) => s.setActiveTab);

  const files = useUiStore(s => s.chiefDraftFiles[tenantId]);
  const setFiles = useUiStore(s => s.setChiefFiles);
  const overLimit = (files?.reduce((sum, file) => sum + file.size, 0) ?? 0) > 32 * 1024 * 1024;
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
  const [profileModal, setProfileModal] = React.useState<{ open: boolean; tab: AgentProfileTab }>({
    open: false,
    tab: 'activity',
  });

  const sendError = send?.input.content === draftText.trim() && send.input.files === files && !send.input.quotedContext ? send.error : undefined;
  const fixCredential = chiefActivity?.blockingReason === 'provider_auth_or_config_error' &&
    ['CREDENTIAL_UNAVAILABLE', 'PROVIDER_HTTP_401', 'PROVIDER_HTTP_403'].includes(chiefActivity.blockingDetail ?? '');
  const interrupted = chiefActivity?.blockingReason === 'provider_auth_or_config_error' &&
    chiefActivity.blockingDetail === 'E_TRANSPORT_UNCERTAIN' && !chiefActivity.nextRetryAt;
  const [history,setHistory] = React.useState({tenantId,pages:1});
  const pages = history.tenantId===tenantId ? history.pages : 1;
  const anchor = useRef<{tenant:string;height:number;top:number}|null>(null);
  const messagesQuery = useQuery<CursorPage<ChiefMessageItem>>({
    queryKey: tenantQueryKey(tenantId, 'chief_messages', ...(pages>1?[pages]:[])),
    enabled: Boolean(client && tenantId),
    placeholderData: (prev, query) => query?.queryKey[1]===tenantId ? prev : undefined,
    queryFn: async ({ signal }) => {
      let page = await client!.listChiefMessages(tenantId,{limit:100},{signal});
      for (let i=1; i<pages && page.nextCursor; i++) {
        const older = await client!.listChiefMessages(tenantId,{cursor:page.nextCursor,limit:100},{signal});
        page = {...older,items:[...older.items,...page.items]};
      }
      return page;
    },
  });

  const sendMutation = useMutation({
    mutationKey: tenantQueryKey(tenantId, 'chief_messages'),
    mutationFn: async ({ tenant, input, signal }: { tenant: string; input: SendChiefMessageInput; signal: AbortSignal }) => {
      if (!client) throw new Error(t('panel.backendDisconnected'));
      const receipt = await client.sendChiefMessage(tenant, input, { signal });
      if (!receipt?.message?.messageId || receipt.message.content !== input.content ||
          (receipt.message.attachments?.length ?? 0) !== (input.files?.length ?? 0) ||
          receipt.message.sender.kind !== 'human_owner') throw new Error(t('panel.incompleteReceipt'));
    },
    onSuccess: (_, { tenant, input }) => {
      settleSend(tenant, input.operationKey);
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenant, 'chief_messages') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenant, 'overview') });
    },
    onError: (err, { tenant, input }) => {
      const rejected = err instanceof ApiClientError && err.status >= 400 && err.status < 500;
      settleSend(tenant, input.operationKey, rejected ? formatApiError(err) : t('panel.sendUnknown'));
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
  const centered = variant === 'full' && isFirstConversation && messages.length === 0;

  React.useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || messagesQuery.isPlaceholderData) return;
    const saved = anchor.current;
    anchor.current = null;
    el.scrollTop = saved?.tenant===tenantId ? saved.top + el.scrollHeight - saved.height :
      isFirstConversation ? 0 : el.scrollHeight;
  }, [messages.at(-1)?.messageId, messagesQuery.isPlaceholderData, tenantId, isFirstConversation, pages]);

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
    if (!client || (!content && !files?.length) || overLimit || sending) return;
    const input = beginSend(tenantId, { content, files, operationKey: createOperationKey() });
    if (input) sendMutation.mutate({ tenant: tenantId, input, signal: getTenantSignal() });
  };

  const team = useWorkspaceTeam(tenantId, messagesQuery.isSuccess);
  const status = deriveAgentPanelStatus(chiefActivity, team.control?.paused, team.control);

  const allLinkedRootTasks = Array.from(new Map(messages.flatMap(message =>
    message.linkedRootTasks.map(anchor => [anchor.rootTaskId, anchor] as const))).values());

  const chiefBusy = status.kind !== 'standby' && status.kind !== 'loading';
  const intro = variant === 'full' && (!messagesQuery.data || (isFirstConversation && !chiefBusy));
  const showDetails = variant === 'full' && messagesQuery.isSuccess;
  const model = team.model?.modelId || modelId;
  const profileEmployeeId = chiefActivity?.employeeId ?? team.employeeId;
  const activeRoots = allLinkedRootTasks.filter(anchor => anchor.deliveryStage === 'in_execution');
  const tasks = useQuery({
    queryKey: tenantQueryKey(tenantId, 'tasks', 'collaboration'),
    enabled: !!client && showDetails && activeRoots.length > 0,
    queryFn: ({ signal }) => client!.listTaskTree(tenantId, { rootOnly: true, limit: 100 }, { signal }),
  });
  const openProfile = (tab: AgentProfileTab = 'activity') => {
    detailsDialog.current?.close();
    openTaskDrawer(null);
    setProfileModal({ open: true, tab });
  };
  const title = intro && agentName ? agentName : 'SuperAgent';
  const headingContent = (
    <div className="agent-heading">
      <AgentFace
        tenantId={tenantId}
        role="chief"
        employeeId={chiefActivity?.employeeId}
        activity={chiefActivity}
        presence={status}
        size={26}
      />
      <div className="min-w-0">
        <div className="flex items-center gap-2.5">
          <span className="font-display truncate text-[14.5px] font-semibold tracking-[-0.02em]">
            {title}
          </span>
          {chiefActivity && <AgentStatusPill status={status} />}
        </div>
        {status.warning && <p className="mt-0.5 text-[11.5px] text-[var(--state-warning-dot)]">{status.warning}</p>}
      </div>
    </div>
  );
  const headerTitle = centered ? (
    <h1 className="truncate text-[16px] font-semibold">{title === 'SuperAgent' ? t('panel.newConversation') : t('panel.chatWith', { name: title })}</h1>
  ) : profileEmployeeId ? (
    <button
      type="button"
      onClick={() => openProfile('activity')}
      className="cursor-pointer rounded-[20px] text-left focus-visible:outline-2 focus-visible:outline-[var(--accent-ring)]"
      title={t('panel.viewProfile')}
    >
      {headingContent}
    </button>
  ) : (
    headingContent
  );

  const details = (id?: string) => (
    <ConversationRightRail
      tenantId={tenantId}
      agentName={agentName}
      team={team}
      chief={chiefActivity}
      linkedRootTasks={allLinkedRootTasks}
      headingId={id}
      onOpenProfile={openProfile}
      onOpenTask={(taskId) => {
        detailsDialog.current?.close();
        openTaskDrawer(taskId);
      }}
    />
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
                aria-label={isPinned ? t('panel.unpinFloating') : t('panel.pinFloating')}
                title={isPinned ? t('panel.unpin') : t('panel.pinFloating')}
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
                aria-label={t('panel.expandFull')}
                title={t('panel.expandTitle')}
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
                aria-label={t('panel.minimizeOrb')}
                title={t('panel.minimizeTitle')}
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
                aria-label={t('panel.viewDetails')} aria-haspopup="dialog" onClick={() => detailsDialog.current?.showModal()}>
                <PanelRight className="size-4" aria-hidden="true" />
              </GlassButton>
              <GlassButton type="button" className="conversation-rail-toggle" size="icon" pill
                aria-label={railHidden ? t('panel.expandRail') : t('panel.collapseRail')} aria-expanded={!railHidden} onClick={() => setRailHidden(!railHidden)}>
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
                  title={t('panel.loadMessagesFailed')}
                  error={{
                    code: 'HOST_UNAVAILABLE',
                    message:
                      messagesQuery.error instanceof Error
                        ? messagesQuery.error.message
                        : t('panel.checkBackend'),
                  }}
                  onRetry={() => void messagesQuery.refetch()}
                />
              )}

              {messagesQuery.isLoading && (
                <div className="py-12 text-center text-[13px]" style={{ color: 'var(--text-tertiary)' }}>
                  {t('panel.loadingMessages')}
                </div>
              )}

              {messagesQuery.data?.nextCursor && <button className="mx-auto block p-2 text-[13px] text-[var(--text-secondary)]"
                disabled={messagesQuery.isFetching} onClick={()=>{
                  const el = scrollRef.current;
                  if (el) anchor.current = {tenant:tenantId,height:el.scrollHeight,top:el.scrollTop};
                  setHistory({tenantId,pages:pages+1});
                }}>{messagesQuery.isPlaceholderData ? t('panel.loading') : t('panel.loadOlder')}</button>}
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
                    <ProgressCard key={anchor.rootTaskId} tenantId={tenantId} anchor={anchor} pulse={pulse} onOpen={openTaskDrawer}
                      root={tasks.data?.items.find(item => item.taskId === anchor.rootTaskId)} />)}
                </React.Fragment>;
              })}
            </div>
          </div>

          <form
            onSubmit={handleSubmit}
            className={variant === 'full' ? 'px-[var(--shell-inset)] pb-[var(--shell-inset)] pt-2' : 'px-3.5 pb-3.5 pt-2'}
          >
            <div className={variant === 'full' ? 'mx-auto max-w-[860px]' : ''}>
              {interrupted && (
                <div role="alert" className="conversation-recovery mb-2 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span className="flex flex-1 items-start gap-2">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--state-warning-dot)]" aria-hidden="true" />
                    {t('panel.interruptedAlert')}
                  </span>
                  <GlassButton variant="subtle" onClick={() => {
                    useUiStore.getState().setGovernanceSubTab('host');
                    setActiveTab('governance');
                  }}>{t('panel.viewRecovery')}</GlassButton>
                </div>
              )}
              {fixCredential && (
                <div role="alert" className="conversation-recovery mb-2 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span className="flex flex-1 items-start gap-2">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--state-danger-dot)]" aria-hidden="true" />
                    {t('panel.credentialAlert')}
                  </span>
                  <GlassButton variant="subtle" onClick={() => {
                    if (chiefActivity.modelProfileId) repairModel(tenantId, chiefActivity.modelProfileId);
                    else setActiveTab('models');
                  }}>{t('panel.fixModel')}</GlassButton>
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
                {overLimit && <p role="alert" className="text-[12px] text-[var(--state-danger-dot)]">
                  {t('panel.fileLimitExceeded')}
                </p>}
                {files && <ComposerFiles files={files.map(file => ({ name: file.name, bytes: file.size }))}
                  sending={sending} error={sendError} retry={handleSubmit}
                  remove={index => setFiles(tenantId, files.filter((_, i) => i !== index))} />}
                <label htmlFor={`chief-input-${variant}`} className="sr-only">
                  {t('panel.inputLabel')}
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
                  placeholder={showDetails && chiefActivity && chiefActivity.displayName !== 'Chief' ? t('panel.placeholderNamed', { name: chiefActivity.displayName }) : t('panel.placeholderDefault')}
                  className="w-full min-w-0 resize-none bg-transparent px-1 py-0.5 text-[13.5px] leading-relaxed outline-none placeholder:text-[var(--text-tertiary)]"
                  style={{ color: 'var(--text-primary)' }}
                />
                <div className="flex items-center justify-end gap-2">
                  <div className="mr-auto flex items-center gap-2">
                    <AddFiles key={tenantId} disabled={sending || !client} onAdd={picked => {
                      setFiles(tenantId, [...(files ?? []), ...picked]);
                      composerRef.current?.focus();
                    }} />
                  </div>
                  <ComposerModel key={tenantId} tenantId={tenantId} employeeId={team.employeeId}
                    current={team.model} fallback={model} paused={team.control?.paused ?? false}
                    configure={() => setActiveTab('models')}
                    onOpenOrganization={() => setActiveTab('organization')} />
                  <kbd className="vercel-kbd hidden sm:inline-block" aria-hidden="true">
                    ⌘↩
                  </kbd>
                  <button
                    type="submit"
                    disabled={(!draftText.trim() && !files?.length) || overLimit || sending || !client}
                    aria-label={t('panel.sendLabel')}
                    title={t('panel.sendTitle')}
                    className="composer-send"
                  >
                    <ArrowUp className="h-4 w-4" strokeWidth={2.2} aria-hidden="true" />
                  </button>
                </div>
              </GlassSurface>
            </div>
          </form>
        </div>

        {showDetails && !railHidden && (
          <aside className="conversation-rail content-canvas" aria-label={t('panel.railAriaLabel')}>
            {details()}
          </aside>
        )}
      </div>
      {showDetails && (
        <dialog ref={detailsDialog} className="conversation-detail-dialog glass-sheet" aria-labelledby={detailsId}>
          <GlassButton className="rail-dismiss" variant="ghost" size="icon" aria-label={t('panel.closeDetails')} onClick={() => detailsDialog.current?.close()}>
            <X className="size-4" aria-hidden="true" />
          </GlassButton>
          {details(detailsId)}
        </dialog>
      )}
      {profileEmployeeId && (
        <AgentProfileModal
          open={profileModal.open}
          tenantId={tenantId}
          employeeId={profileEmployeeId}
          initialTab={profileModal.tab}
          onClose={() => setProfileModal(prev => ({ ...prev, open: false }))}
          onOpenTask={(taskId) => openTaskDrawer(taskId)}
          onConfigureModels={() => setActiveTab('models')}
          onOpenOrganization={() => setActiveTab('organization')}
        />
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
  const { t } = useTranslation('chief');
  const channel = msg.channel && t(`channels.${msg.channel}`);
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
        <div className="message-face"><AgentFace tenantId={tenantId} role="chief" employeeId={msg.sender.employeeId} size={28} /></div>
        <div className="mb-2 flex items-center gap-2">
          <span className="text-[12.5px] font-semibold">{introName ?? (msg.sender.displayName === 'Chief' ? 'SuperAgent' : msg.sender.displayName)}</span>
          <time className="font-mono text-[11px] text-[var(--text-tertiary)]">{formatUtcTime(msg.createdAt)}</time>
        </div>
      </>}
      <div className={`conversation-bubble ${isOwner ? 'conversation-bubble-owner' : ''} ${msg.deliveredForRootTaskId ? 'delivery-card' : ''}`}>
        {msg.deliveredForRootTaskId && (
          <div
            className="mb-2.5 flex flex-wrap items-center justify-between gap-2"
          >
            <span
              className="status-badge inline-flex items-center gap-1.5 rounded-[6px] bg-[var(--state-success-bg)] px-2 py-1 text-[12px] font-medium"
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--state-success-dot)]" strokeWidth={2} aria-hidden="true" />
              <span>{t('panel.deliveredBadge')}</span>{revision && <span>· rev {revision}</span>}
            </span>
            <button
              type="button"
              onClick={() => onOpenTask(msg.deliveredForRootTaskId!)}
              className="text-link inline-flex items-center gap-0.5 text-[12px] font-medium cursor-pointer"
            >
              {t('panel.viewEvidence')}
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

        {isOwner && msg.attachments && <ComposerFiles files={msg.attachments} />}
        {isOwner ? (
          <p className="whitespace-pre-wrap break-words text-[13.5px] leading-[1.62]">{msg.content}</p>
        ) : (
          <SafeMarkdown content={msg.content} />
        )}
        {msg.draftReview?.status === 'pending_review' && (
          <TaskReviewControls tenantId={tenantId} draft={msg.draftReview} />
        )}
      </div>

      {channel && <span className="mt-1 px-1 text-[11px] text-[var(--text-tertiary)]">
        {t(isOwner ? 'panel.channelFrom' : 'panel.channelReplyTo', { channel })}
        {msg.deliveryIssue && t(msg.deliveryIssue === 'unknown' ? 'panel.channelDeliveryUnknown' : 'panel.channelDeliveryFailed')}</span>}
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
