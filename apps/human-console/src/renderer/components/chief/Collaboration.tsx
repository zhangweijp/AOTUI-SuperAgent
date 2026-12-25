import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CheckCircle2,
  ChevronRight,
  ChevronUp,
  CircleDashed,
  Lock,
  MessageSquare,
  MinusCircle,
  Wrench,
} from 'lucide-react';
import type {
  AgentActivityEntry,
  AgentActivitySummary,
  AssociatedTaskRef,
  ChiefRootTaskAnchor,
  TaskTreeItem,
} from '../../contracts/api';
import {
  describeDeliveryStage,
  formatRoleLabel,
  formatTaskStatusLabel,
  formatUtcTime,
} from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { tNs } from '../../i18n';
import { useTranslation } from '../../i18n/react';
import { AgentFace } from '../status/AgentFace';
import { AgentStatusMark, StatusPill, TaskStatusBadge } from '../status/StatusBadges';
import { SegmentedControl } from '../glass';
import { deriveAgentPanelStatus, formatReadableToolName } from '../agent/agent-status';
import { AgentIdentityStage, type AgentProfileTab } from '../agent/AgentProfileModal';
import '../agent/agent-profile.css';

export function useWorkspaceTeam(tenantId: string, enabled: boolean) {
  const { client } = useAppRuntime();
  const org = useQuery({
    queryKey: tenantQueryKey(tenantId, 'organization'),
    enabled: !!client && enabled,
    queryFn: ({ signal }) => client!.getOrganization(tenantId, { signal }),
  });
  const host = useQuery({
    queryKey: tenantQueryKey(tenantId, 'governance_host'),
    enabled: !!client && enabled,
    queryFn: ({ signal }) => client!.getGovernanceSnapshot(tenantId, { signal }),
  });
  const chief = org.isError ? undefined : org.data?.chief;
  const hostAgent = !host.isError && host.data?.hostOnline && chief
    ? host.data.agents.find(a => a.agentId === chief.agentId)
    : undefined;
  const grants = hostAgent?.appGrants;
  return {
    grants,
    model: chief?.modelProfile,
    employeeId: chief?.employeeId,
    displayName: chief?.displayName,
    control: hostAgent?.operationalControl,
  };
}

function isOngoingAssociatedTask(task: AssociatedTaskRef): boolean {
  if (task.status === 'cancelled') return false;
  if (task.relation === 'chief_delivery') return true;
  if (task.status === 'accepted') return false;
  return true;
}

function isActiveLinkedRootTask(anchor: ChiefRootTaskAnchor): boolean {
  return anchor.deliveryStage !== 'delivered' && anchor.deliveryStage !== 'delivery_stopped';
}

const MAX_VISIBLE_TASKS = 3;

function recentEntrySummary(entry: AgentActivityEntry): {
  kind: 'tool_call' | 'agent_message';
  title: string;
  subtitle: string | null;
  time: string;
  redacted: boolean;
} {
  if (entry.kind === 'tool_call') {
    const tool = formatReadableToolName(entry.toolName);
    const statusText =
      entry.status === 'succeeded' ? tNs('chief', 'rail.toolSucceeded')
        : entry.status === 'failed' ? tNs('chief', 'rail.toolFailed')
          : entry.status === 'unknown' ? tNs('chief', 'rail.toolUnknown')
            : entry.status === 'armed' || entry.status === 'intended' ? tNs('chief', 'rail.toolRunning')
              : tNs('chief', 'rail.toolNotExecuted');
    return {
      kind: 'tool_call',
      title: tool.label,
      subtitle: entry.redacted ? null : `${tool.app ? `${tool.app} · ` : ''}${statusText}`,
      time: formatUtcTime(entry.updatedAt),
      redacted: entry.redacted,
    };
  }
  const snippet = entry.text ? entry.text.replace(/\s+/g, ' ').trim().slice(0, 48) : '';
  return {
    kind: 'agent_message',
    title: snippet || tNs('chief', 'rail.agentMessageFallback'),
    subtitle: entry.redacted ? null : (entry.modelLabel ?? tNs('chief', 'rail.reply')),
    time: formatUtcTime(entry.createdAt),
    redacted: entry.redacted,
  };
}

export function ConversationRightRail({
  tenantId,
  agentName,
  team,
  chief,
  linkedRootTasks,
  headingId,
  onOpenProfile,
  onOpenTask,
}: {
  tenantId: string;
  agentName?: string;
  team: ReturnType<typeof useWorkspaceTeam>;
  chief?: AgentActivitySummary | null;
  linkedRootTasks: ChiefRootTaskAnchor[];
  headingId?: string;
  onOpenProfile: (tab: AgentProfileTab) => void;
  onOpenTask: (taskId: string) => void;
}) {
  const { t } = useTranslation('chief');
  const { client, getTenantSignal } = useAppRuntime();
  const [taskScopeOverride, setTaskScopeOverride] = useState<'in_progress' | 'todo' | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Record<'in_progress' | 'todo', boolean>>({
    in_progress: false,
    todo: false,
  });
  const employeeId = chief?.employeeId ?? team.employeeId;
  const displayName = agentName || chief?.displayName || team.displayName || 'SuperAgent';
  const statusInfo = deriveAgentPanelStatus(chief, team.control?.paused, team.control);

  const ongoingTasks = (chief?.associatedTasks ?? []).filter(isOngoingAssociatedTask);
  const inProgressTasks: AssociatedTaskRef[] = ongoingTasks.filter(
    (t) => t.relation === 'reviewer' && (t.status === 'assigned' || t.status === 'revision_requested'),
  );
  const todoTasks: AssociatedTaskRef[] = ongoingTasks.filter(
    (t) =>
      t.relation === 'assignee' ||
      t.relation === 'cleanup_actor' ||
      t.relation === 'chief_delivery' ||
      (t.relation === 'reviewer' && t.status === 'pending_review'),
  );
  const seenTaskIds = new Set<string>([
    ...inProgressTasks.map((t) => t.taskId),
    ...todoTasks.map((t) => t.taskId),
  ]);
  for (const anchor of linkedRootTasks) {
    if (anchor.status === 'cancelled' || !isActiveLinkedRootTask(anchor)) continue;
    if (seenTaskIds.has(anchor.rootTaskId)) continue;
    seenTaskIds.add(anchor.rootTaskId);
    inProgressTasks.push({
      taskId: anchor.rootTaskId,
      title: anchor.title,
      relation: 'reviewer',
      status: anchor.status,
      cancellationCleanupStatus: anchor.cancellationCleanupStatus,
    });
  }

  const taskScope =
    taskScopeOverride ??
    (inProgressTasks.length > 0 ? 'in_progress' : todoTasks.length > 0 ? 'todo' : 'in_progress');
  const scopedTasks = taskScope === 'in_progress' ? inProgressTasks : todoTasks;
  const hiddenCount = Math.max(0, scopedTasks.length - MAX_VISIBLE_TASKS);
  const isExpanded = expandedGroups[taskScope];
  const visibleTasks = isExpanded ? scopedTasks : scopedTasks.slice(0, MAX_VISIBLE_TASKS);

  const recentActivitiesQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'agent_activities', employeeId, 'preview'),
    enabled: Boolean(client && tenantId && employeeId),
    queryFn: ({ signal }) =>
      client!.listEmployeeActivities(
        tenantId,
        employeeId!,
        { limit: 1 },
        { signal: signal ?? getTenantSignal() },
      ),
  });
  const latest = recentActivitiesQuery.data?.items[0];
  const info = latest && recentEntrySummary(latest);

  return (
    <div aria-label={t('rail.overviewLabel')}>
      <section className="agent-rail-card agent-rail-profile-card" aria-label={t('rail.identityLabel')}>
        <AgentIdentityStage
          tenantId={tenantId}
          role="chief"
          employeeId={employeeId}
          activity={chief}
          displayName={displayName}
          status={statusInfo}
          avatarSize={256}
          titleId={headingId}
          onNameClick={() => onOpenProfile('activity')}
          nameClickDisabled={!employeeId}
        />
      </section>

      <section className="agent-rail-card" aria-label={t('rail.currentTasks')}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="text-[12.5px] font-semibold">{t('rail.currentTasks')}</h3>
        </div>
        <SegmentedControl
          ariaLabel={t('rail.taskScopeSwitch')}
          size="sm"
          className="agent-rail-subtabs mb-2"
          value={taskScope}
          onChange={setTaskScopeOverride}
          options={[
            { id: 'in_progress', label: t('rail.inProgress') },
            { id: 'todo', label: t('rail.todo') },
          ]}
        />
        {scopedTasks.length === 0 ? (
          <p className="text-[12px] text-[var(--text-secondary)]">
            {t(taskScope === 'in_progress' ? 'rail.noInProgress' : 'rail.noTodo')}
          </p>
        ) : (
          <div className="space-y-1.5">
            {visibleTasks.map((task) => (
              <button
                key={task.taskId}
                type="button"
                onClick={() => onOpenTask(task.taskId)}
                className="agent-rail-row"
              >
                <span className="min-w-0 truncate font-medium text-[12px]">{task.title}</span>
                {task.relation === 'chief_delivery' ? (
                  <StatusPill tone="info" label={t('rail.pendingDelivery')} />
                ) : (
                  <TaskStatusBadge
                    status={task.status}
                    cleanupStatus={task.cancellationCleanupStatus}
                  />
                )}
              </button>
            ))}
            {hiddenCount > 0 && (
              <button
                type="button"
                onClick={() =>
                  setExpandedGroups((prev) => ({ ...prev, [taskScope]: !prev[taskScope] }))
                }
                aria-label={isExpanded ? t('rail.collapseExtraTasks') : t('rail.expandExtraTasks', { count: hiddenCount })}
                className="agent-rail-expand-btn"
              >
                {isExpanded ? t('rail.collapse') : `+${hiddenCount}`}
              </button>
            )}
          </div>
        )}
        <div className="mt-2.5 flex justify-end">
          <button
            type="button"
            disabled={!employeeId}
            onClick={() => onOpenProfile('tasks')}
            className="text-link inline-flex items-center gap-0.5 text-[11.5px] font-medium cursor-pointer disabled:opacity-50"
          >
            {t('rail.viewAllTasks')}
            <ChevronRight size={13} aria-hidden="true" />
          </button>
        </div>
      </section>

      <section className="agent-rail-card" aria-label={t('rail.recentActivity')}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="text-[12.5px] font-semibold">{t('rail.recentActivity')}</h3>
        </div>
        {recentActivitiesQuery.isLoading ? (
          <p className="text-[12px] text-[var(--text-tertiary)]">{t('rail.loading')}</p>
        ) : recentActivitiesQuery.isError ? (
          <p className="text-[12px] text-[var(--text-tertiary)]">{t('rail.activityUnavailable')}</p>
        ) : !info ? (
          <p className="text-[12px] text-[var(--text-secondary)]">{t('rail.noActivity')}</p>
        ) : (
          <div className="agent-rail-row">
            <div className="flex min-w-0 items-center gap-2">
              {info.redacted ? (
                <Lock size={12} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
              ) : info.kind === 'tool_call' ? (
                <Wrench size={12} className="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
              ) : (
                <MessageSquare size={12} className="shrink-0 text-[var(--state-ai-dot)]" aria-hidden="true" />
              )}
              <div className="min-w-0">
                <div className={`truncate text-[12px] ${info.kind === 'tool_call' ? 'font-mono font-medium' : ''}`}>
                  {info.redacted ? t('rail.redacted') : info.title}
                </div>
                {info.subtitle && (
                  <div className="truncate text-[10.5px] text-[var(--text-tertiary)]">
                    {info.subtitle}
                  </div>
                )}
              </div>
            </div>
            <time className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--text-tertiary)]">
              {info.time}
            </time>
          </div>
        )}
        <div className="mt-2.5 flex justify-end">
          <button
            type="button"
            disabled={!employeeId}
            onClick={() => onOpenProfile('activity')}
            className="text-link inline-flex items-center gap-0.5 text-[11.5px] font-medium cursor-pointer disabled:opacity-50"
          >
            {t('rail.viewAllActivity')}
            <ChevronRight size={13} aria-hidden="true" />
          </button>
        </div>
      </section>
    </div>
  );
}

export function Stage({ anchor }: { anchor: ChiefRootTaskAnchor }) {
  const info = describeDeliveryStage(anchor.deliveryStage, anchor.deliveryReceipt);
  return <StatusPill tone={info.tone} label={info.overviewLabel} title={info.taskDetailLabel} />;
}

function Step({ task, pulse, onOpen }: {
  task: TaskTreeItem; pulse: AgentActivitySummary[]; onOpen: (id: string) => void;
}) {
  const actor = pulse.find(a => a.employeeId === task.assignee.employeeId &&
    a.associatedTasks.some(t => t.taskId === task.taskId && t.relation === 'assignee'));
  const assigned = task.status === 'assigned' && !task.held;
  const presence = actor && assigned ? deriveAgentPanelStatus(actor) : null;
  const status = presence?.label ?? formatTaskStatusLabel(task.status, task.held);
  const Icon = task.status === 'accepted' ? CheckCircle2 : task.status === 'cancelled' ? MinusCircle : CircleDashed;
  return <button type="button" className="progress-step" onClick={() => onOpen(task.taskId)}>
    {presence ? <AgentStatusMark status={presence} /> :
      <Icon size={15} className="shrink-0" style={{ color: task.status === 'accepted' ? 'var(--state-success-dot)' : 'var(--state-info-dot)' }} />}
    <span className="min-w-0 truncate" title={task.title}>{task.assignee.displayName}
      {task.assignee.role && '（' + formatRoleLabel(task.assignee.role) + '）'} · {task.title}</span>
    <span className="step-state">{status}</span>
  </button>;
}

export function ProgressCard({ tenantId, anchor, root, pulse, onOpen }: {
  tenantId?: string;
  anchor: ChiefRootTaskAnchor; root?: TaskTreeItem; pulse: AgentActivitySummary[]; onOpen: (id: string) => void;
}) {
  const { t } = useTranslation('chief');
  const [open, setOpen] = useState(true);
  return <div className="progress-row">
    <AgentFace tenantId={tenantId} role="chief" size={28} />
    <section className="conversation-bubble task-progress">
      <button type="button" className="progress-heading" aria-expanded={open} onClick={() => setOpen(!open)}>
        <strong className="min-w-0 truncate">{anchor.title}</strong><Stage anchor={anchor} />
        <ChevronUp size={16} className={open ? 'ml-auto' : 'ml-auto rotate-180'} />
      </button>
      {open && <>
        {root && <Step task={root} pulse={pulse} onOpen={onOpen} />}
        {root?.children?.slice(0, 4).map(child => <Step key={child.taskId} task={child} pulse={pulse} onOpen={onOpen} />)}
        {!root && <p className="progress-step">{t('rail.subtaskProgress', { name: anchor.assigneeName, accepted: anchor.childCounts.accepted, total: anchor.childCounts.total })}</p>}
        <button className="text-link ml-auto mt-2 inline-flex items-center text-[12px]" type="button"
          onClick={() => onOpen(anchor.rootTaskId)}>{t('rail.viewFullEvidence')}<ChevronRight size={13} /></button>
      </>}
    </section>
  </div>;
}
