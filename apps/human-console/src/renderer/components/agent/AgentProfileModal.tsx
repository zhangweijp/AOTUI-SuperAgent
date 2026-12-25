import { MemberSearchPermission } from './MemberSearchPermission';
import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  AppWindow,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  Dices,
  History,
  ListChecks,
  ListFilter,
  Lock,
  MessageSquare,
  Power,
  RotateCw,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AgentActivityEntry,
  AgentActivitySummary,
  AgentToolCallStatus,
  EmployeeRole,
  HostControlActionType,
  TaskTreeItem,
} from '../../contracts/api';
import {
  formatRoleLabel,
  formatTaskStatusLabel,
  formatUtcTime,
  type AgentPresence,
} from '../../contracts/status-mapping';
import { resolveAgentAvatarKey, type CatAvatarRecipe } from '../../contracts/cat-avatar';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { tNs } from '../../i18n';
import { useTranslation } from '../../i18n/react';
import { createOperationKey } from '../../services/local-api-client';
import { useCatAvatarStore } from '../../stores/avatar-store';
import { useUiStore } from '../../stores/ui-preferences';
import { GlassButton, GlassSurface, SegmentedControl } from '../glass';
import { CatAvatar } from '../pixel-cat/CatAvatar';
import { CatWardrobe } from '../pixel-cat/CatWardrobe';
import { defaultCatRecipeForAgent, rerollCat } from '../pixel-cat/deterministic';
import { ComposerModel } from '../chief/ComposerModel';
import {
  AgentStatusPill,
  FailClosedBanner,
  SafeMarkdown,
  StatusPill,
  TaskStatusBadge,
} from '../status/StatusBadges';
import {
  applyControlReceipt,
  canRestartAgent,
  canTogglePower,
  deriveAgentPanelStatus,
  formatReadableToolName,
} from './agent-status';
import './agent-profile.css';

export type AgentProfileTab = 'activity' | 'tasks' | 'schedule' | 'apps' | 'wardrobe';

export interface AgentProfilePanelProps {
  tenantId: string;
  employeeId: string;
  mode?: 'modal' | 'embedded';
  initialTab?: AgentProfileTab;
  titleId?: string;
  fallbackName?: string;
  fallbackRole?: EmployeeRole;
  subtitle?: string | null;
  onClose?: () => void;
  onOpenTask?: (taskId: string) => void;
  onConfigureModels?: () => void;
  onOpenOrganization?: () => void;
}

export interface AgentProfileModalProps {
  open: boolean;
  tenantId: string;
  employeeId: string;
  initialTab?: AgentProfileTab;
  onClose: () => void;
  onOpenTask?: (taskId: string) => void;
  onConfigureModels?: () => void;
  onOpenOrganization?: () => void;
}

const PROFILE_TAB_IDS: ReadonlyArray<AgentProfileTab> = [
  'activity',
  'tasks',
  'schedule',
  'apps',
  'wardrobe',
];

function toolStatusBadge(status: AgentToolCallStatus): {
  tone: 'neutral' | 'info' | 'brand' | 'success' | 'warning' | 'danger';
  label: string;
  pulse?: boolean;
} {
  switch (status) {
    case 'intended':
    case 'armed':
      return { tone: 'brand', label: tNs('governance', 'profile.toolStatus.running'), pulse: true };
    case 'succeeded':
      return { tone: 'success', label: tNs('governance', 'profile.toolStatus.succeeded') };
    case 'failed':
      return { tone: 'danger', label: tNs('governance', 'profile.toolStatus.failed') };
    case 'unknown':
      return { tone: 'warning', label: tNs('governance', 'profile.toolStatus.unknown') };
    case 'not_dispatched':
    case 'interrupted_before_arm':
      return { tone: 'neutral', label: tNs('governance', 'profile.toolStatus.notRun') };
  }
}

function reminderStatusOrder(status: string): number {
  switch (status) {
    case 'due': return 0;
    case 'scheduled': return 1;
    case 'acknowledged': return 2;
    default: return 3;
  }
}

function reminderStatusMeta(status: string): {
  tone: 'warning' | 'info' | 'success' | 'neutral';
  label: string;
} {
  switch (status) {
    case 'due': return { tone: 'warning', label: tNs('governance', 'profile.reminderStatus.due') };
    case 'scheduled': return { tone: 'info', label: tNs('governance', 'profile.reminderStatus.scheduled') };
    case 'acknowledged': return { tone: 'success', label: tNs('governance', 'profile.reminderStatus.acknowledged') };
    default: return { tone: 'neutral', label: tNs('governance', 'profile.reminderStatus.cancelled') };
  }
}

export interface AgentIdentityStageProps {
  tenantId: string;
  role: EmployeeRole;
  employeeId?: string | null;
  activity?: Pick<AgentActivitySummary, 'hostStatus' | 'blockingReason'> | null;
  recipe?: CatAvatarRecipe;
  displayName: string;
  subtitle?: string | null;
  status: AgentPresence;
  avatarSize: number;
  titleId?: string;
  onNameClick?: () => void;
  nameClickDisabled?: boolean;
  className?: string;
}

export const AgentIdentityStage: React.FC<AgentIdentityStageProps> = ({
  tenantId,
  role,
  employeeId,
  activity,
  recipe,
  displayName,
  subtitle,
  status,
  avatarSize,
  titleId,
  onNameClick,
  nameClickDisabled = false,
  className = '',
}) => {
  const { t } = useTranslation('governance');
  return (
  <div className={`agent-profile-stage ${className}`.trim()}>
    <CatAvatar
      tenantId={tenantId}
      role={role}
      employeeId={employeeId}
      activity={activity}
      presence={status}
      recipe={recipe}
      mode="sprite"
      size={avatarSize}
    />
    <div className="text-center min-w-0 w-full">
      {onNameClick ? (
        <button
          type="button"
          id={titleId}
          disabled={nameClickDisabled}
          onClick={onNameClick}
          title={t('profile.viewProfile', { name: displayName })}
          className="agent-stage-name-btn font-display text-[17px] font-semibold tracking-[-0.02em]"
        >
          <span className="truncate">{displayName}</span>
          <ChevronRight className="agent-stage-name-chevron h-4 w-4 shrink-0" aria-hidden="true" />
        </button>
      ) : (
        <h2 id={titleId} className="font-display text-[17px] font-semibold tracking-[-0.02em] truncate">
          {displayName}
        </h2>
      )}
      {subtitle && (
        <p className="mt-0.5 text-[12px] text-[var(--text-secondary)] truncate">
          {subtitle}
        </p>
      )}
    </div>
    <AgentStatusPill status={status} />
    {status.warning && <small role="note" className="text-[var(--state-warning-dot)]">{status.warning}</small>}
  </div>
  );
};

export const AgentProfilePanel: React.FC<AgentProfilePanelProps> = ({
  tenantId,
  employeeId,
  mode = 'modal',
  initialTab = 'activity',
  titleId: providedTitleId,
  fallbackName,
  fallbackRole,
  subtitle,
  onClose,
  onOpenTask,
  onConfigureModels,
  onOpenOrganization,
}) => {
  const { t } = useTranslation('governance');
  const { client, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const generatedTitleId = useId();
  const titleId = providedTitleId ?? generatedTitleId;
  const isEmbedded = mode === 'embedded';
  const [tab, setTab] = useState<AgentProfileTab>(initialTab);
  const [controlError, setControlError] = useState<string | null>(null);

  useEffect(() => {
    setTab(initialTab);
    setControlError(null);
  }, [initialTab, tenantId]);

  useEffect(() => {
    setControlError(null);
    if (!isEmbedded) {
      setTab(initialTab);
    }
  }, [employeeId, isEmbedded, initialTab]);

  const inspectorQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'organization', 'employee', employeeId),
    enabled: Boolean(client && tenantId && employeeId),
    queryFn: ({ signal }) =>
      client!.getEmployeeInspector(tenantId, employeeId, { signal: signal ?? getTenantSignal() }),
  });

  const governanceQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'governance_host'),
    enabled: Boolean(client && tenantId),
    queryFn: ({ signal }) =>
      client!.getGovernanceSnapshot(tenantId, { signal: signal ?? getTenantSignal() }),
  });

  const scheduleQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'organization', 'schedule', employeeId),
    enabled: Boolean(client && tenantId && employeeId && (tab === 'schedule' || tab === 'apps')),
    queryFn: ({ signal }) =>
      client!.getEmployeeSchedule(tenantId, employeeId, { signal: signal ?? getTenantSignal() }),
  });

  const hostAgent = governanceQuery.data?.agents.find((a) => a.employeeId === employeeId) ?? null;
  const profile = inspectorQuery.data?.profile ?? null;
  const role: EmployeeRole = hostAgent?.role ?? profile?.role ?? fallbackRole ?? 'chief';
  const displayName = hostAgent?.displayName ?? profile?.displayName ?? fallbackName ?? 'Agent';
  const rawSubtitle =
    subtitle !== undefined
      ? (subtitle?.trim() || null)
      : role === 'chief' && !profile?.departmentName
        ? null
        : [role !== 'chief' ? formatRoleLabel(role) : null, profile?.departmentName]
            .filter(Boolean)
            .join(' · ') || null;
  const resolvedSubtitle =
    rawSubtitle && rawSubtitle.trim() !== 'Chief'
      ? rawSubtitle.replaceAll('Chief', 'SuperAgent')
      : null;
  const activity = hostAgent?.activity ?? profile?.activity ?? null;
  const paused = hostAgent?.operationalControl.paused ?? false;
  const statusInfo = deriveAgentPanelStatus(activity, paused, hostAgent?.operationalControl);

  const power = canTogglePower(hostAgent);
  const separate = typeof hostAgent?.operationalControl.stopped === 'boolean';
  const powerAction = separate && hostAgent?.operationalControl.stopped ? 'start'
    : separate && power.action === 'pause' ? 'stop' : power.action;
  const powerLabel = power.label;
  const restart = canRestartAgent(hostAgent);

  const showResumeCostHint =
    power.action === 'resume' &&
    activity?.blockingDetail === 'E_TRANSPORT_UNCERTAIN' &&
    !activity.nextRetryAt;

  const controlMutation = useMutation({
    mutationFn: async (action: HostControlActionType) => {
      if (!client || !hostAgent) throw new Error(t('profile.backendUnavailable'));
      const reason =
        action === 'pause'
          ? t('profile.manualPause')
          : action === 'resume'
            ? t(paused ? 'profile.manualStart' : 'profile.manualResume')
            : action === 'stop' ? t('stopReason')
            : action === 'start' ? t('profile.manualStart')
            : t('profile.manualRestart');
      return client.executeHostControl(
        tenantId,
        {
          operationKey: createOperationKey(),
          agentId: hostAgent.agentId,
          action,
          expectedControlRevision: hostAgent.operationalControl.controlRevision,
          reason,
        },
        { signal: getTenantSignal() },
      );
    },
    onSuccess: ({ agent }) => {
      applyControlReceipt(queryClient, tenantId, agent);
      setControlError(null);
    },
    onError: (err) => {
      setControlError(err instanceof Error ? err.message : t('profile.actionFailed'));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'governance_host') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'overview') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'tasks') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'chief_messages') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'agent_activities') });
    },
  });

  const avatarKey = resolveAgentAvatarKey({ tenantId, role, employeeId });
  const storedRecipe = useCatAvatarStore((s) => s.recipes[avatarKey]);
  const setRecipe = useCatAvatarStore((s) => s.setRecipe);
  const liveRecipe = storedRecipe ?? defaultCatRecipeForAgent(avatarKey, role);
  const [wardrobeDraft, setWardrobeDraft] = useState(liveRecipe);
  const [wardrobeSaved, setWardrobeSaved] = useState(false);
  const savedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setWardrobeDraft(storedRecipe ?? defaultCatRecipeForAgent(avatarKey, role));
    setWardrobeSaved(false);
  }, [avatarKey, role, storedRecipe]);

  useEffect(() => () => {
    if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
  }, []);

  return (
    <div className={`agent-profile-root${isEmbedded ? ' agent-profile-embedded' : ''}`}>
      <div className="agent-profile-layout">
        {/* Left column: avatar + quick controls */}
        <aside className="agent-profile-side" aria-label={t('profile.sideAria')}>
          <AgentIdentityStage
            tenantId={tenantId}
            role={role}
            employeeId={employeeId}
            recipe={tab === 'wardrobe' ? wardrobeDraft : liveRecipe}
            displayName={displayName}
            subtitle={resolvedSubtitle}
            status={statusInfo}
            avatarSize={348}
            titleId={titleId}
          />

          <div className="agent-profile-controls">
            <div className="agent-profile-controls-row">
              <GlassButton
                type="button"
                variant={power.action === 'resume' ? 'prominent' : 'subtle'}
                size="sm"
                className="agent-profile-action-btn"
                disabled={!power.enabled || controlMutation.isPending}
                title={power.disabledReason ?? t('profile.actionTitle', { label: powerLabel })}
                onClick={() => controlMutation.mutate(powerAction)}
              >
                <Power className="h-3.5 w-3.5" aria-hidden="true" />
                {controlMutation.isPending && controlMutation.variables === powerAction
                  ? t('profile.actionBusy', { label: powerLabel })
                  : powerLabel}
              </GlassButton>
              {restart.visible && (
                <GlassButton
                  type="button"
                  variant="subtle"
                  size="sm"
                  className="agent-profile-action-btn"
                  disabled={!restart.enabled || controlMutation.isPending}
                  title={restart.disabledReason ?? t('profile.restartTitle')}
                  onClick={() => controlMutation.mutate('restart')}
                >
                  <RotateCw
                    className={`h-3.5 w-3.5 ${controlMutation.isPending && controlMutation.variables === 'restart' ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  {t('profile.restart')}
                </GlassButton>
              )}
            </div>

            {showResumeCostHint && (
              <p
                role="note"
                className="flex items-start gap-1.5 rounded-[10px] px-2.5 py-2 text-[11.5px] leading-snug"
                style={{ backgroundColor: 'var(--state-warning-bg)', color: 'var(--text-primary)' }}
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--state-warning-dot)]" aria-hidden="true" />
                {t('profile.resumeCostHint', { label: tNs('status', paused ? 'agentPanel.start' : 'agentPanel.resume') })}
              </p>
            )}

            <ComposerModel
              variant="full"
              tenantId={tenantId}
              employeeId={employeeId}
              current={profile?.modelProfile}
              paused={paused}
              modelCutoverPending={Boolean(hostAgent?.operationalControl.modelCutoverPending)}
              configure={() => {
                onClose?.();
                onConfigureModels?.();
              }}
              onOpenOrganization={
                onOpenOrganization
                  ? () => {
                      onClose?.();
                      onOpenOrganization();
                    }
                  : undefined
              }
            />

            {controlError && (
              <p
                role="alert"
                className="rounded-[10px] px-2.5 py-2 text-[11.5px] leading-snug"
                style={{ backgroundColor: 'var(--state-danger-bg)', color: 'var(--state-danger)' }}
              >
                {controlError}
              </p>
            )}
          </div>
        </aside>

        {/* Right column: 5 capsule tabs + scrollable content */}
        <div className="agent-profile-main">
          <header className={`agent-profile-topbar${isEmbedded ? ' titlebar-drag' : ''}`}>
            <div className={isEmbedded ? 'titlebar-no-drag' : undefined}>
              <SegmentedControl
                ariaLabel={t('profile.tabSwitchAria')}
                size="md"
                value={tab}
                onChange={setTab}
                options={PROFILE_TAB_IDS.map((id) => ({ id, label: t(`profile.tabs.${id}`) }))}
              />
            </div>
            {!isEmbedded && onClose && (
              <GlassButton
                variant="ghost"
                size="icon"
                pill
                aria-label={t('profile.closeAria')}
                onClick={onClose}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </GlassButton>
            )}
          </header>

          <div className={`agent-profile-body${tab === 'wardrobe' ? ' is-wardrobe' : ''}`}>
            {tab === 'activity' && (
              <ActivityTab tenantId={tenantId} employeeId={employeeId} />
            )}
            {tab === 'tasks' && (
              <TasksTab
                inspectorLoading={inspectorQuery.isLoading}
                inspectorError={inspectorQuery.error}
                tasks={inspectorQuery.data?.tasks}
                onRetry={() => void inspectorQuery.refetch()}
                onOpenTask={onOpenTask}
              />
            )}
            {tab === 'schedule' && (
              <ScheduleTab
                loading={scheduleQuery.isLoading}
                error={scheduleQuery.error}
                schedule={scheduleQuery.data}
                onRetry={() => void scheduleQuery.refetch()}
                onOpenTask={onOpenTask}
              />
            )}
            {tab === 'apps' && profile && <MemberSearchPermission key={profile.agentId} tenantId={tenantId} agentId={profile.agentId}/>}
            {tab === 'apps' && (
              <AppsTab
                appGrants={hostAgent?.appGrants ?? []}
                calendarEnabled={scheduleQuery.data?.calendarEnabled}
                loading={governanceQuery.isLoading}
                error={governanceQuery.error}
                onRetry={() => void governanceQuery.refetch()}
              />
            )}
            {tab === 'wardrobe' && (
              <div className="agent-wardrobe-layout">
                <div className="agent-wardrobe-scroll">
                  <CatWardrobe
                    variant="panel"
                    value={wardrobeDraft}
                    onChange={(next) => {
                      setWardrobeSaved(false);
                      setWardrobeDraft(next);
                    }}
                    role={role}
                  />
                </div>
                <div className="agent-wardrobe-footer">
                  <GlassButton
                    variant="subtle"
                    size="md"
                    className="agent-wardrobe-action-btn"
                    onClick={() => {
                      setWardrobeSaved(false);
                      setWardrobeDraft(rerollCat);
                    }}
                  >
                    <Dices className="h-4 w-4" aria-hidden="true" />
                    {t('profile.randomRoll')}
                  </GlassButton>
                  <GlassButton
                    variant="subtle"
                    size="md"
                    className="agent-wardrobe-action-btn"
                    onClick={() => {
                      setRecipe({ tenantId, role, employeeId }, wardrobeDraft);
                      setWardrobeSaved(true);
                      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
                      savedTimerRef.current = window.setTimeout(() => setWardrobeSaved(false), 1500);
                    }}
                  >
                    <Check className="h-4 w-4" aria-hidden="true" />
                    {t(wardrobeSaved ? 'profile.saved' : 'profile.save')}
                  </GlassButton>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export const AgentProfileModalBody: React.FC<Omit<AgentProfileModalProps, 'open'>> = (props) => {
  const { onClose } = props;
  const titleId = useId();
  const modalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    modalRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div
      className="agent-profile-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <GlassSurface
        ref={modalRef}
        variant="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="agent-profile-modal"
      >
        <AgentProfilePanel {...props} mode="modal" titleId={titleId} />
      </GlassSurface>
    </div>
  );
};

export const AgentProfileModal: React.FC<AgentProfileModalProps> = (props) => {
  const { open, onClose } = props;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Yield Escape to top-most overlay: model chooser popover or TaskDetailDrawer (Carbon P1-4).
      if (document.querySelector('.composer-options')) return;
      if (useUiStore.getState().selectedTaskId) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  if (typeof document === 'undefined') return null;

  return createPortal(<AgentProfileModalBody {...props} />, document.body);
};

const ActivityTab: React.FC<{ tenantId: string; employeeId: string }> = ({ tenantId, employeeId }) => {
  const { t } = useTranslation('governance');
  const { client, getTenantSignal } = useAppRuntime();

  const query = useInfiniteQuery({
    queryKey: tenantQueryKey(tenantId, 'agent_activities', employeeId),
    enabled: Boolean(client && tenantId && employeeId),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      client!.listEmployeeActivities(
        tenantId,
        employeeId,
        { limit: 30, cursor: pageParam },
        { signal: signal ?? getTenantSignal() },
      ),
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextCursor ?? undefined : undefined),
  });

  const allItems = query.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <div className="space-y-3">
      {query.isError && (
        <FailClosedBanner
          title={t('profile.activity.errorTitle')}
          error={{
            code: 'HOST_UNAVAILABLE',
            message: query.error instanceof Error ? query.error.message : t('profile.activity.readFailed'),
          }}
          onRetry={() => void query.refetch()}
        />
      )}

      {query.isLoading && (
        <div className="py-12 text-center text-[13px] text-[var(--text-tertiary)]">
          {t('profile.activity.loading')}
        </div>
      )}

      {!query.isLoading && !query.isError && allItems.length === 0 && (
        <div className="py-14 text-center text-[13px] text-[var(--text-tertiary)]">
          <History className="mx-auto mb-2 h-5 w-5 opacity-60" aria-hidden="true" />
          {t('profile.activity.empty')}
        </div>
      )}

      <div className="space-y-2.5">
        {allItems.map((item) => (
          <ActivityEntryCard key={item.id} entry={item} />
        ))}
      </div>

      {query.hasNextPage && (
        <div className="flex justify-center pt-2">
          <GlassButton
            variant="subtle"
            size="sm"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {t(query.isFetchingNextPage ? 'profile.activity.loadingMore' : 'profile.activity.loadMore')}
          </GlassButton>
        </div>
      )}
    </div>
  );
};

const ActivityEntryCard: React.FC<{ entry: AgentActivityEntry }> = ({ entry }) => {
  const { t } = useTranslation('governance');
  const [expanded, setExpanded] = useState(false);

  if (entry.kind === 'tool_call') {
    const tool = formatReadableToolName(entry.toolName);
    const badge = toolStatusBadge(entry.status);
    const hasDetails = !entry.redacted && Boolean(entry.argsPreview || entry.resultPreview || entry.errorCode);
    return (
      <article className="agent-activity-card">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Wrench className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
            {tool.app && (
              <span className="agent-activity-app-tag status-badge shrink-0 rounded-[6px] px-2 py-0.5 text-[10.5px] font-medium">
                {tool.app}
              </span>
            )}
            <span className="truncate font-mono text-[12.5px] font-medium" title={entry.toolName}>
              {tool.label}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <StatusPill tone={badge.tone} label={badge.label} pulse={badge.pulse} />
            <time className="font-mono text-[11px] tabular-nums text-[var(--text-tertiary)]">
              {formatUtcTime(entry.updatedAt)}
            </time>
          </div>
        </div>

        {entry.redacted ? (
          <p className="mt-2 flex items-center gap-1.5 text-[12px] text-[var(--text-tertiary)]">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            {t('profile.activity.redacted')}
          </p>
        ) : (
          <>
            {entry.errorCode && (
              <p className="mt-1.5 flex items-center gap-1.5 font-mono text-[11.5px] text-[var(--text-secondary)]">
                <span
                  aria-hidden="true"
                  className="h-[5px] w-[5px] shrink-0 rounded-full"
                  style={{ backgroundColor: 'var(--state-danger-dot)' }}
                />
                {t('profile.activity.errorCode', { code: entry.errorCode })}
              </p>
            )}
            {hasDetails && (
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() => setExpanded((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  {t(expanded ? 'profile.activity.collapse' : 'profile.activity.expand')}
                </button>
                {expanded && (
                  <div className="mt-1.5 space-y-2">
                    {entry.argsPreview && (
                      <div>
                        <div className="text-[11px] text-[var(--text-tertiary)]">{t('profile.activity.args')}</div>
                        <pre className="agent-activity-pre">{entry.argsPreview}</pre>
                      </div>
                    )}
                    {entry.resultPreview && (
                      <div>
                        <div className="text-[11px] text-[var(--text-tertiary)]">{t('profile.activity.result')}</div>
                        <pre className="agent-activity-pre">{entry.resultPreview}</pre>
                      </div>
                    )}
                    {entry.truncated && (
                      <p className="text-[11px] text-[var(--text-tertiary)]">{t('profile.activity.truncated')}</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </article>
    );
  }

  return (
    <article className="agent-activity-card">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <MessageSquare className="h-3.5 w-3.5 shrink-0 text-[var(--state-ai-dot)]" aria-hidden="true" />
          <span className="text-[12.5px] font-medium">{t('profile.activity.agentMessage')}</span>
          {entry.modelLabel && (
            <span className="truncate font-mono text-[11px] text-[var(--text-tertiary)]">
              {entry.modelLabel}
            </span>
          )}
        </div>
        <time className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-tertiary)]">
          {formatUtcTime(entry.createdAt)}
        </time>
      </div>
      {entry.redacted ? (
        <p className="mt-2 flex items-center gap-1.5 text-[12px] text-[var(--text-tertiary)]">
          <Lock className="h-3.5 w-3.5" aria-hidden="true" />
          {t('profile.activity.redacted')}
        </p>
      ) : (
        <div className="mt-2 text-[13px] leading-relaxed">
          <SafeMarkdown content={entry.text ?? ''} />
          {entry.truncated && (
            <p className="mt-1 text-[11px] text-[var(--text-tertiary)]">{t('profile.activity.messageTruncated')}</p>
          )}
        </div>
      )}
    </article>
  );
};

type TaskView = 'all' | 'pending_review' | 'in_progress' | 'todo' | 'completed';

const TasksTab: React.FC<{
  inspectorLoading: boolean;
  inspectorError: unknown;
  tasks?: { asAssignee: TaskTreeItem[]; asReviewer: TaskTreeItem[]; cleanupResponsibilities: TaskTreeItem[] };
  onRetry: () => void;
  onOpenTask?: (taskId: string) => void;
}> = ({ inspectorLoading, inspectorError, tasks, onRetry, onOpenTask }) => {
  const { t } = useTranslation('governance');
  const [activeView, setActiveView] = useState<TaskView>('all');
  if (inspectorLoading) {
    return <div className="py-12 text-center text-[13px] text-[var(--text-tertiary)]">{t('profile.tasks.loading')}</div>;
  }
  if (inspectorError || !tasks) {
    return (
      <FailClosedBanner
        title={t('profile.tasks.errorTitle')}
        error={{
          code: 'HOST_UNAVAILABLE',
          message: inspectorError instanceof Error ? inspectorError.message : t('profile.activity.readFailed'),
        }}
        onRetry={onRetry}
      />
    );
  }

  const byId = new Map<string, { task: TaskTreeItem; isAssignee: boolean; isReviewer: boolean }>();
  for (const task of tasks.asAssignee) {
    if (task.status === 'cancelled') continue;
    const prev = byId.get(task.taskId);
    byId.set(task.taskId, { task, isAssignee: true, isReviewer: prev?.isReviewer ?? false });
  }
  for (const task of tasks.asReviewer) {
    if (task.status === 'cancelled') continue;
    const prev = byId.get(task.taskId);
    byId.set(task.taskId, { task, isAssignee: prev?.isAssignee ?? false, isReviewer: true });
  }
  const allTasks = [...byId.values()];

  if (allTasks.length === 0) {
    return (
      <div className="py-14 text-center text-[13px] text-[var(--text-tertiary)]">
        <ListChecks className="mx-auto mb-2 h-5 w-5 opacity-60" aria-hidden="true" />
        {t('profile.tasks.emptyAll')}
      </div>
    );
  }

  const buckets: Record<Exclude<TaskView, 'all'>, typeof allTasks> = {
    pending_review: [],
    in_progress: [],
    todo: [],
    completed: [],
  };
  for (const entry of allTasks) {
    const { task, isAssignee } = entry;
    if (task.status === 'accepted') {
      buckets.completed.push(entry);
    } else if (task.status === 'pending_review') {
      buckets.pending_review.push(entry);
    } else if (
      !task.held &&
      (task.status === 'revision_requested' ||
        (task.status === 'assigned' && (isAssignee || task.childCounts.total > 0 || task.latestSubmissionId !== null)))
    ) {
      buckets.in_progress.push(entry);
    } else {
      buckets.todo.push(entry);
    }
  }

  buckets.pending_review.sort((a, b) => {
    if (a.isReviewer !== b.isReviewer) return a.isReviewer ? -1 : 1;
    return b.task.updatedAt.localeCompare(a.task.updatedAt);
  });
  buckets.in_progress.sort((a, b) => {
    if (a.isAssignee !== b.isAssignee) return a.isAssignee ? -1 : 1;
    return b.task.updatedAt.localeCompare(a.task.updatedAt);
  });
  buckets.todo.sort((a, b) => b.task.updatedAt.localeCompare(a.task.updatedAt));
  buckets.completed.sort((a, b) => b.task.updatedAt.localeCompare(a.task.updatedAt));

  const visible =
    activeView === 'all'
      ? [...buckets.pending_review, ...buckets.in_progress, ...buckets.todo, ...buckets.completed]
      : buckets[activeView];

  const viewOptions: ReadonlyArray<{ id: TaskView; label: string }> = [
    { id: 'all', label: t('profile.tasks.viewAll') },
    { id: 'pending_review', label: t('profile.tasks.viewPending') },
    { id: 'in_progress', label: t('profile.tasks.viewInProgress') },
    { id: 'todo', label: t('profile.tasks.viewTodo') },
    { id: 'completed', label: t('profile.tasks.viewCompleted') },
  ];

  const emptyLabel: Record<TaskView, string> = {
    all: t('profile.tasks.emptyAll'),
    pending_review: t('profile.tasks.emptyPending'),
    in_progress: t('profile.tasks.emptyInProgress'),
    todo: t('profile.tasks.emptyTodo'),
    completed: t('profile.tasks.emptyCompleted'),
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="px-0.5 text-[12px] font-semibold text-[var(--text-secondary)]">
          {viewOptions.find((o) => o.id === activeView)?.label}
        </h3>
        <label className="board-filter agent-task-filter" title={t('profile.tasks.switchTitle')}>
          <ListFilter size={14} aria-hidden="true" />
          <select
            aria-label={t('profile.tasks.switchAria')}
            value={activeView}
            onChange={(e) => setActiveView(e.target.value as TaskView)}
          >
            {viewOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>{opt.label}</option>
            ))}
          </select>
        </label>
      </div>

      {visible.length === 0 ? (
        <div className="py-12 text-center text-[12.5px] text-[var(--text-tertiary)]">
          {emptyLabel[activeView]}
        </div>
      ) : (
        <div className="space-y-2">
          {visible.map(({ task, isAssignee, isReviewer }) => {
            const roleHint =
              task.status === 'pending_review' && isReviewer
                ? t('profile.tasks.roleReview')
                : isAssignee
                  ? t('profile.tasks.roleAssignee')
                  : t('profile.tasks.roleAssigned');
            return (
              <button
                key={task.taskId}
                type="button"
                onClick={() => onOpenTask?.(task.taskId)}
                className="agent-rail-row w-full"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-[12.5px]">{task.title}</div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">
                    {roleHint} · {task.assignee.displayName} · {t('profile.tasks.updated', { time: formatUtcTime(task.updatedAt) })}
                  </div>
                </div>
                <TaskStatusBadge
                  status={task.status}
                  held={task.held}
                  cleanupStatus={task.cancellationCleanupStatus}
                />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

const ScheduleTab: React.FC<{
  loading: boolean;
  error: unknown;
  schedule?: {
    calendarEnabled: boolean;
    reminders: Array<{
      reminderId: string;
      status: string;
      triggerAt: string | null;
      note: string | null;
      isDailyReview?: boolean;
      linkedTaskId: string | null;
      linkedTaskTitle: string | null;
    }>;
    taskDeadlines: Array<{
      taskId: string;
      title: string;
      assigneeName: string;
      dueAt: string;
      status: TaskTreeItem['status'];
    }>;
  };
  onRetry: () => void;
  onOpenTask?: (taskId: string) => void;
}> = ({ loading, error, schedule, onRetry, onOpenTask }) => {
  const { t } = useTranslation('governance');
  if (loading) {
    return <div className="py-12 text-center text-[13px] text-[var(--text-tertiary)]">{t('profile.schedule.loading')}</div>;
  }
  if (error || !schedule) {
    return (
      <FailClosedBanner
        title={t('profile.schedule.errorTitle')}
        error={{
          code: 'HOST_UNAVAILABLE',
          message: error instanceof Error ? error.message : t('profile.activity.readFailed'),
        }}
        onRetry={onRetry}
      />
    );
  }
  const reminders = schedule.reminders
    .filter((rem) => rem.status !== 'cancelled')
    .sort((a, b) => {
      const order = reminderStatusOrder(a.status) - reminderStatusOrder(b.status);
      if (order !== 0) return order;
      return (a.triggerAt ?? '').localeCompare(b.triggerAt ?? '');
    });
  if (reminders.length === 0 && schedule.taskDeadlines.length === 0) {
    return (
      <div className="py-14 text-center text-[13px] text-[var(--text-tertiary)]">
        <CalendarClock className="mx-auto mb-2 h-5 w-5 opacity-60" aria-hidden="true" />
        {t(schedule.calendarEnabled ? 'profile.schedule.emptyEnabled' : 'profile.schedule.emptyDisabled')}
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <section className="space-y-2">
        <h3 className="px-0.5 text-[12px] font-semibold text-[var(--text-secondary)]">
          {t('profile.schedule.remindersTitle')}
        </h3>
        {reminders.length === 0 ? (
          <p className="px-0.5 text-[12px] text-[var(--text-tertiary)]">{t('profile.schedule.noReminders')}</p>
        ) : (
          <div className="space-y-2">
            {reminders.map((rem) => {
              const meta = reminderStatusMeta(rem.status);
              return (
                <article key={rem.reminderId} className="agent-activity-card">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <StatusPill tone={meta.tone} label={meta.label} />
                      {rem.isDailyReview && (
                        <StatusPill tone="brand" label={t('profile.schedule.dailyReview')} />
                      )}
                    </div>
                    <time className="font-mono text-[11px] tabular-nums text-[var(--text-tertiary)]">
                      {rem.triggerAt ? formatUtcTime(rem.triggerAt) : '—'}
                    </time>
                  </div>
                  <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--text-primary)]">
                    {rem.note ?? t('profile.schedule.missingSource')}
                  </p>
                  {rem.linkedTaskId && (
                    <button
                      type="button"
                      onClick={() => onOpenTask?.(rem.linkedTaskId!)}
                      className="text-link mt-2 inline-flex items-center gap-0.5 text-[11.5px] font-medium cursor-pointer"
                    >
                      {t('profile.schedule.linkedTask', { title: rem.linkedTaskTitle ?? rem.linkedTaskId })}
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="space-y-2">
        <h3 className="px-0.5 text-[12px] font-semibold text-[var(--text-secondary)]">
          {t('profile.schedule.deadlinesTitle', { count: schedule.taskDeadlines.length })}
        </h3>
        {schedule.taskDeadlines.length === 0 ? (
          <p className="px-0.5 text-[12px] text-[var(--text-tertiary)]">{t('profile.schedule.noDeadlines')}</p>
        ) : (
          <div className="space-y-2">
            {schedule.taskDeadlines.map((item) => (
              <button
                key={item.taskId}
                type="button"
                onClick={() => onOpenTask?.(item.taskId)}
                className="agent-rail-row w-full"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-[12.5px]">{item.title}</div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">
                    {item.assigneeName} · {t('profile.schedule.due', { time: formatUtcTime(item.dueAt) })}
                  </div>
                </div>
                <span className="text-[11px] text-[var(--text-secondary)]">
                  {formatTaskStatusLabel(item.status)}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

const AppsTab: React.FC<{
  appGrants: Array<{
    installationId: string;
    appName: string;
    status: 'active' | 'revoking' | 'revoked';
    installationEnabled?: boolean;
    updatedAt: string;
  }>;
  calendarEnabled?: boolean;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
}> = ({ appGrants, calendarEnabled, loading, error, onRetry }) => {
  const { t } = useTranslation('governance');
  if (loading) {
    return <div className="py-12 text-center text-[13px] text-[var(--text-tertiary)]">{t('profile.apps.loading')}</div>;
  }
  if (error) {
    return (
      <FailClosedBanner
        title={t('profile.apps.errorTitle')}
        error={{
          code: 'HOST_UNAVAILABLE',
          message: error instanceof Error ? error.message : t('profile.activity.readFailed'),
        }}
        onRetry={onRetry}
      />
    );
  }
  const installedApps: Array<{ key: string; name: string; tone: 'success' | 'warning' | 'neutral'; label: string }> = appGrants.map((grant) => {
    const active = grant.status === 'active' && grant.installationEnabled !== false;
    return {
      key: grant.installationId,
      name: grant.appName,
      tone: active ? 'success' : grant.status === 'revoking' ? 'warning' : 'neutral',
      label: t(active ? 'profile.apps.enabled' : grant.status === 'revoking' ? 'profile.apps.revoking' : 'profile.apps.revoked'),
    };
  });
  const hasOfficeActive = appGrants.some(
    (g) => g.installationId === 'office' && g.status === 'active' && g.installationEnabled !== false,
  );
  if (calendarEnabled === true && hasOfficeActive && !installedApps.some((a) => a.key === 'calendar')) {
    installedApps.push({ key: 'calendar', name: 'Calendar', tone: 'success', label: t('profile.apps.enabled') });
  }

  if (installedApps.length === 0) {
    return (
      <div className="py-14 text-center text-[13px] text-[var(--text-tertiary)]">
        <AppWindow className="mx-auto mb-2 h-5 w-5 opacity-60" aria-hidden="true" />
        {t('profile.apps.empty')}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {installedApps.map((app) => (
        <article key={app.key} className="agent-profile-row flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <AppWindow className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
            <span className="truncate font-medium text-[13px]">{app.name}</span>
          </div>
          <StatusPill tone={app.tone} label={app.label} />
        </article>
      ))}
    </div>
  );
};
