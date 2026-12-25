import { WorkspaceHeader } from '../../components/workbench/WorkspaceHeader';
import React, { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, Activity,
  Eye,
  Play,
  Power,
  RefreshCw,
  RotateCw,
  ShieldAlert,
} from 'lucide-react';
import type { GovernanceAgentHostState, HostControlActionType } from '../../contracts/api';
import {
  canResumeGovernanceAgent,
  formatFullUtcTime,
  formatRoleLabel,
} from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { useTranslation } from '../../i18n/react';
import { createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import { GlassButton, SegmentedControl } from '../../components/glass';
import { CatAvatar } from '../../components/pixel-cat/CatAvatar';
import { applyControlReceipt, canRestartAgent, canTogglePower, deriveAgentPanelStatus } from '../../components/agent/agent-status';
import {
  AgentStatusPill,
  FailClosedBanner,
  StatusPill,
} from '../../components/status/StatusBadges';

export const GovernancePage: React.FC<{ tenantId: string }> = ({ tenantId }) => {
  const { t } = useTranslation('governance');
  const { client, fixtureClient, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const subTab = useUiStore((s) => s.governanceSubTab);
  const setSubTab = useUiStore((s) => s.setGovernanceSubTab);

  const [query, setQuery] = useState('');
  const keyword = query.trim().toLowerCase();
  const [events, setEvents] = useState<{name: string; reason: string; time: string}[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);

  const hostQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'governance_host'),
    enabled: Boolean(client && tenantId),
    queryFn: ({ signal }) =>
      client!.getGovernanceSnapshot(tenantId, { signal: signal ?? getTenantSignal() }),
  });

  const watchdogQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'governance_watchdog'),
    enabled: Boolean(client && tenantId && subTab === 'watchdog'),
    queryFn: ({ signal }) =>
      client!.listWatchdogReports(tenantId, { limit: 50 }, { signal: signal ?? getTenantSignal() }),
  });

  const controlMutation = useMutation({
    mutationFn: (payload: {
      agentId: string;
      action: HostControlActionType;
      expectedControlRevision: number;
      reason: string;
    }) => {
      if (!client) throw new Error(t('backendDisconnected'));
      return client.executeHostControl(
        tenantId,
        {
          operationKey: createOperationKey(),
          ...payload,
        },
        { signal: getTenantSignal() },
      );
    },
    onSuccess: ({ agent, asOf }, { reason }) => {
      applyControlReceipt(queryClient, tenantId, agent);
      setActionError(null);
      setEvents(previous => [{ name: agent.displayName, reason, time: asOf }, ...previous].slice(0, 10));
    },
    onSettled: () => {
      // A stop may have been saved even if the previous run is still closing.
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'governance_host') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'overview') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'tasks') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'chief_messages') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'agent_activities') });
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : t('actionFailed'));
    },
  });

  const agents = hostQuery.data?.agents.filter(a =>
    [a.displayName, formatRoleLabel(a.role), a.activity.blockingDetail].some(v => v?.toLowerCase().includes(keyword))) ?? [];
  return (
    <div className="workspace-page">
      <WorkspaceHeader title={t('title')} query={query} onSearch={setQuery}>
          <SegmentedControl
            ariaLabel={t('viewSwitchAria')}
            size="sm"
            className="governance-segmented"
            value={subTab}
            onChange={value => { setSubTab(value); setQuery(''); }}
            options={[
              { id: 'host', icon: Activity, label: t('tabHost') },
              { id: 'watchdog', icon: Eye, label: t('tabWatchdog') },
            ]}
          />
      </WorkspaceHeader>
      <div className="flex-1 overflow-y-auto px-[var(--work-inset)] pb-16">
        <div className="mx-auto max-w-[800px] space-y-5">
          {actionError && (
            <FailClosedBanner
              title={t('actionIncomplete')}
              error={{ code: 'CONFLICT', message: actionError }}
              onRetry={() => setActionError(null)}
            />
          )}

          {subTab === 'host' && (
            <>
              {hostQuery.isError && (
                <FailClosedBanner
                  title={t('hostErrorTitle')}
                  error={{
                    code: 'HOST_UNAVAILABLE',
                    message: hostQuery.error instanceof Error ? hostQuery.error.message : t('readFailed'),
                  }}
                  onRetry={() => void hostQuery.refetch()}
                />
              )}

              {hostQuery.data && (
                <>
                  <div>
                  <h2 className="workspace-heading">{t('controls')}</h2>
                  <div className="agent-profile-group space-y-2.5">
                    {agents.map((agent) => (
                      <AgentGovernanceRow
                        key={agent.agentId + agent.operationalControl.controlRevision}
                        tenantId={tenantId}
                        agent={agent}
                        busy={controlMutation.isPending}
                        onAction={(action, reason) =>
                          controlMutation.mutate({
                            agentId: agent.agentId,
                            action,
                            expectedControlRevision: agent.operationalControl.controlRevision,
                            reason: reason ?? t('ownerActionReason', { action }),
                          })
                        }
                      />
                    ))}
                  </div>

                  {!agents.length && <p className="text-[13px]">{t('noMatches')}</p>}
                  </div>
                  {events.length > 0 && !keyword && <section>
                    <h2 className="workspace-heading">{t('events')}</h2>
                    <div className="agent-profile-group space-y-2">
                      {events.map((event, i) => <div key={i} className="agent-activity-card flex gap-3 items-center text-[13px]">
                        <Activity size={16}/><strong>{event.name}</strong><span>{event.reason}</span>
                        <time className="ml-auto">{formatFullUtcTime(event.time)}</time>
                      </div>)}
                    </div>
                  </section>}
                  {fixtureClient && hostQuery.data.agents[0] && (
                    <details><summary className="cursor-pointer text-[12px]">{t('drills')}</summary><div
                      className="apple-grouped-list-subtle flex flex-wrap items-center gap-2 px-4 py-2.5 text-[12px]"
                    >
                      <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                        {t('demoTitle', { name: hostQuery.data.agents[0].displayName })}
                      </span>
                      <GlassButton
                        variant="subtle"
                        size="sm"
                        onClick={() =>
                          fixtureClient.simulateAgentBlocking(
                            tenantId,
                            hostQuery.data!.agents[0].agentId,
                            { primary: 'Resident', substate: 'HotIdle' },
                            'provider_auth_or_config_error',
                            'PROVIDER_HTTP_429_RETRIES_EXHAUSTED',
                          )
                        }
                      >
                        {t('demoRateLimit')}
                      </GlassButton>
                      <GlassButton
                        variant="subtle"
                        size="sm"
                        onClick={() =>
                          fixtureClient.simulateAgentBlocking(
                            tenantId,
                            hostQuery.data!.agents[0].agentId,
                            { primary: 'Resident', substate: 'HotIdle' },
                            'provider_auth_or_config_error',
                            t('demoAuthReason'),
                          )
                        }
                      >
                        {t('demoAuthError')}
                      </GlassButton>
                      <GlassButton
                        variant="subtle"
                        size="sm"
                        onClick={() =>
                          fixtureClient.simulateAgentBlocking(
                            tenantId,
                            hostQuery.data!.agents[0].agentId,
                            { primary: 'ResourceBlocked' },
                            'resource_blocked',
                            t('demoResourceBlockedReason'),
                          )
                        }
                      >
                        {t('demoResourceBlocked')}
                      </GlassButton>
                      <GlassButton
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          fixtureClient.simulateAgentBlocking(
                            tenantId,
                            hostQuery.data!.agents[0].agentId,
                            { primary: 'Resident', substate: 'HotIdle' },
                            'none',
                            null,
                          )
                        }
                      >
                        {t('demoReset')}
                      </GlassButton>
                    </div></details>
                  )}

                </>
              )}
            </>
          )}

          {subTab === 'watchdog' && (
            <div className="space-y-4">
              <div
                className="flex items-start gap-2.5 rounded-[12px] px-4 py-3 text-[12.5px]"
                style={{
                  backgroundColor: 'var(--state-info-bg)',
                  color: 'var(--text-primary)',
                }}
              >
                <Eye
                  className="h-4 w-4 mt-0.5 shrink-0"
                  style={{ color: 'var(--accent)' }}
                  aria-hidden="true"
                />
                <div>
                  <div className="font-semibold">{t('watchdogTitle')}</div>
                  <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                    {t('watchdogDesc')}
                  </p>
                </div>
              </div>

              {watchdogQuery.isError && (
                <FailClosedBanner
                  title={t('watchdogErrorTitle')}
                  error={{
                    code: 'HOST_UNAVAILABLE',
                    message:
                      watchdogQuery.error instanceof Error ? watchdogQuery.error.message : t('readFailed'),
                  }}
                  onRetry={() => void watchdogQuery.refetch()}
                />
              )}

              {watchdogQuery.data && (
                <>
                  <div
                    className="vercel-telemetry-rail grid grid-cols-2 sm:grid-cols-4 divide-x text-[12.5px]"
                    style={{ borderColor: 'var(--canvas-hairline)' }}
                  >
                    <div className="px-4 py-3.5" style={{ borderColor: 'var(--canvas-hairline)' }}>
                      <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        {t('watermark')}
                      </div>
                      <div className="mt-1 font-mono text-[13px] font-semibold tabular-nums">
                        seq #{watchdogQuery.data.asOfSeq}
                      </div>
                    </div>
                    <div className="px-4 py-3.5" style={{ borderColor: 'var(--canvas-hairline)' }}>
                      <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        {t('coverage')}
                      </div>
                      <div className="mt-1 font-mono text-[13px] font-semibold">
                        {watchdogQuery.data.coverageStatus}
                      </div>
                    </div>
                    <div className="px-4 py-3.5" style={{ borderColor: 'var(--canvas-hairline)' }}>
                      <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        {t('processedMatchable')}
                      </div>
                      <div className="mt-1 font-mono text-[13px] font-semibold tabular-nums">
                        {watchdogQuery.data.coverageSummary.processedCount ?? t('unknown')} /{' '}
                        {watchdogQuery.data.coverageSummary.matchableCount ?? t('unknown')}
                      </div>
                    </div>
                    <div className="px-4 py-3.5" style={{ borderColor: 'var(--canvas-hairline)' }}>
                      <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        {t('excludedSamples')}
                      </div>
                      <div className="mt-1 font-mono text-[13px] font-semibold tabular-nums">
                        {watchdogQuery.data.coverageSummary.excludedCount ?? t('unknown')}
                      </div>
                    </div>
                  </div>

                  {watchdogQuery.data.coverageGaps.length > 0 && (
                    <div
                      className="rounded-[12px] p-4 space-y-2"
                      style={{
                        backgroundColor: 'var(--state-warning-bg)',
                      }}
                    >
                      <div
                        className="flex items-center gap-1.5 text-[13px] font-semibold"
                        style={{ color: 'var(--state-warning)' }}
                      >
                        <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                        {t('coverageGapsTitle', { count: watchdogQuery.data.coverageGaps.length })}
                      </div>
                      {watchdogQuery.data.coverageGaps.map((g) => (
                        <div key={g.gapId} className="text-[12px] tabular-nums">
                          seq #{g.fromSeq}–#{g.toSeq} ({g.affectedScope}): {g.reason}
                        </div>
                      ))}
                    </div>
                  )}

                  {watchdogQuery.data.items.length === 0 ? (
                    <div
                      className="apple-grouped-list-subtle px-4 py-10 text-center text-[13px]"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {t('noIncidents', { seq: watchdogQuery.data.asOfSeq })}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {watchdogQuery.data.items.filter(inc => !keyword ||
                        inc.samples.some(sample => [sample.operationId, sample.outcomeClass, sample.safeErrorCode].some(v => v?.toLowerCase().includes(keyword)))).map((inc) => (
                        <article key={inc.incidentId} className="apple-grouped-list p-4 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <StatusPill
                                tone={inc.severity === 'warning' ? 'danger' : 'warning'}
                                label={t(inc.severity === 'warning' ? 'incidentWarning' : 'incidentNotice')}
                                title={`${inc.severity} · ${inc.patternKind}`}
                              />
                              <span className="text-[12px] text-[var(--text-secondary)]">
                                {t(inc.patternKind === 'repeated_non_success_A' ? 'incidentRepeated' : 'incidentReissued')}
                              </span>
                              <span className="text-[13.5px] font-semibold">
                                {inc.displayName ?? inc.agentId} · <code>{inc.publicToolName}</code>
                              </span>
                            </div>
                            <span
                              className="text-[11.5px] tabular-nums"
                              style={{ color: 'var(--text-tertiary)' }}
                            >
                              {t('incidentMeta', { members: inc.uniqueMemberCount, triggers: inc.triggerCount, status: inc.evidenceStatus })}
                            </span>
                          </div>

                          <div
                            className="apple-grouped-list-subtle divide-y text-[12px] tabular-nums"
                            style={{ borderColor: 'var(--canvas-hairline)' }}
                          >
                            {inc.samples.map((s) => (
                              <div
                                key={s.operationId}
                                className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
                                style={{ borderColor: 'var(--canvas-hairline)' }}
                              >
                                <span className="font-mono">{s.operationId}</span>
                                <span>{s.outcomeClass}</span>
                                {s.safeErrorCode && (
                                  <span style={{ color: 'var(--state-danger)' }}>{s.safeErrorCode}</span>
                                )}
                                <span style={{ color: 'var(--text-tertiary)' }}>
                                  {formatFullUtcTime(s.observedAt)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

const AgentGovernanceRow: React.FC<{
  tenantId: string;
  agent: GovernanceAgentHostState;
  busy: boolean;
  onAction: (action: HostControlActionType, reason?: string) => void;
}> = ({ tenantId, agent, busy, onAction }) => {
  const { t } = useTranslation('governance');
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirm, setConfirm] = useState<{ action: HostControlActionType; label: string; reason: string }>();
  const ask = (action: HostControlActionType, label: string, reason: string) => {
    setConfirm({ action, label, reason });
    dialog.current?.showModal();
  };
  const { paused, stopped } = agent.operationalControl;
  const status = deriveAgentPanelStatus(agent.activity, paused, agent.operationalControl);
  const separate = typeof stopped === 'boolean';
  const canRecover = !stopped && !paused && !agent.operationalControl.restarting && agent.activity.hostStatus.primary !== 'Closing' && canResumeGovernanceAgent(agent);
  const power = canTogglePower(agent);
  const restart = canRestartAgent(agent);
  const stopDisabled =
    busy ||
    agent.operationalControl.modelCutoverPending === true;
  const showAnomalyDetail = Boolean(
    agent.activity.blockingDetail &&
      !['none', 'admin_paused'].includes(agent.activity.blockingReason),
  );
  const showResumeCostHint =
    power.action === 'resume' &&
    agent.activity.blockingDetail === 'E_TRANSPORT_UNCERTAIN' &&
    !agent.activity.nextRetryAt;

  return (
    <article
      data-agent-id={agent.agentId}
      className="agent-activity-card runtime-row"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <CatAvatar
            tenantId={tenantId}
            role={agent.role}
            employeeId={agent.employeeId}
            activity={agent.activity}
            presence={status}
            mode="icon"
            size={38}
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[14px] font-semibold">{agent.displayName}</span>
              <span className="text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                {formatRoleLabel(agent.role)}
              </span>
            </div>
            {agent.operationalControl.modelCutoverPending === true && (
              <p className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                {t('cutoverNotice')}
              </p>
            )}
            {agent.activity.hostStatus.primary === 'ResourceBlocked' && (
              <p className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                {t('resourceBlockedNotice')}
              </p>
            )}
            {status.warning && <p className="mt-1 text-[12px] text-[var(--state-warning-dot)]">{status.warning}</p>}
            {showAnomalyDetail && (
              <p className="mt-1 break-words text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                {agent.activity.blockingDetail}
              </p>
            )}
            {agent.activity.hostStatus.primary === 'ResourceBlocked' && agent.lastCloseReport && (
              <p className="mt-1 tabular-nums text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                {t('closeReportLine', {
                  target: agent.lastCloseReport.scope === 'app'
                    ? t('closeReportApp', { id: agent.lastCloseReport.installationId ?? '' })
                    : t('closeReportDesktop'),
                  status: t(agent.lastCloseReport.resourcesReleased ? 'closeReportReleased' : 'closeReportPending'),
                  time: formatFullUtcTime(agent.lastCloseReport.closedAt),
                  unresolved: agent.lastCloseReport.unresolvedInvocationCount,
                  failed: agent.lastCloseReport.failureCount,
                })}
              </p>
            )}
            {showResumeCostHint && (
              <p
                role="note"
                className="mt-1.5 inline-flex items-start gap-1.5 rounded-[8px] px-2.5 py-1.5 text-[11.5px] leading-snug"
                style={{ backgroundColor: 'var(--state-warning-bg)', color: 'var(--text-primary)' }}
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--state-warning-dot)]" aria-hidden="true" />
                {t('resumeCostHint')}
              </p>
            )}
          </div>
        </div>

        <div className="runtime-badge">
          <AgentStatusPill status={status} />
        </div>
        <div className="runtime-controls flex flex-wrap items-center justify-end gap-2">
          {(stopped || paused) && (
            <GlassButton
              variant="prominent"
              size="sm"
              disabled={busy || !power.enabled}
              title={power.disabledReason ?? t('startTitle')}
              onClick={() => ask(stopped ? 'start' : 'resume', t('start'), t('startReason'))}
            >
              <Play className="h-3 w-3" aria-hidden="true" />
              {t('start')}
            </GlassButton>
          )}
          {canRecover && (
            <GlassButton
              variant="prominent"
              size="sm"
              disabled={busy || !power.enabled}
              title={power.disabledReason ?? t('resumeTitle')}
              onClick={() => ask('resume', t('resume'), t('resumeReason'))}
            >
              <Play className="h-3 w-3" aria-hidden="true" />
              {t('resume')}
            </GlassButton>
          )}
          {!stopped && !paused && (
            <GlassButton
              variant="ghost"
              size="sm"
              disabled={stopDisabled}
              title={t('stopTitle')}
              onClick={() => ask(separate ? 'stop' : 'pause', t('stop'), t('stopReason'))}
            >
              <Power className="h-3 w-3" aria-hidden="true" />
              {t('stop')}
            </GlassButton>
          )}
          {!stopped && restart.visible && (
            <GlassButton
              variant="ghost"
              size="sm"
              disabled={busy || !restart.enabled}
              title={restart.disabledReason ?? t('restartTitle')}
              onClick={() => ask('restart', t('restart'), t('restartReason'))}
            >
              <RotateCw className="h-3 w-3" aria-hidden="true" />
              {t('restart')}
            </GlassButton>
          )}
          {agent.operationalControl.recoveryBlocked && (
            <GlassButton
              variant="prominent"
              size="sm"
              disabled={busy}
              onClick={() => onAction('clear_recovery_blocker', t('clearBlockerReason'))}
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              {t('clearBlocker')}
            </GlassButton>
          )}
        </div>
      </div>
      <dialog ref={dialog} aria-label={confirm?.label} className="runtime-confirm">
        {confirm && <>
          <h2>{confirm.label} · {agent.displayName}</h2>
          <p>{t(confirm.action === 'pause' && !separate ? 'stopTitle' :
            confirm.action === 'resume' && paused ? 'startTitle' : confirm.action + 'Title')}</p>
          {showResumeCostHint && confirm.action === 'resume' && <p>{t('resumeCostHint')}</p>}
          <div className="flex justify-end gap-2 mt-5">
            <GlassButton variant="subtle" onClick={() => dialog.current?.close()}>{t('cancelAction')}</GlassButton>
            <GlassButton variant="prominent" disabled={busy} onClick={() => {
              dialog.current?.close();
              onAction(confirm.action, confirm.reason);
            }}>{confirm.label}</GlassButton>
          </div>
        </>}
      </dialog>
    </article>
  );
};
