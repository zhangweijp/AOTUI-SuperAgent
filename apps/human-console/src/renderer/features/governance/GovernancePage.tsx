import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Eye,
  KeyRound,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldOff,
} from 'lucide-react';
import type { GovernanceAgentHostState, HostControlActionType } from '../../contracts/api';
import {
  canResumeGovernanceAgent,
  formatFullUtcTime,
  formatRoleLabel,
} from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import { GlassButton, GlassToolbar, SegmentedControl } from '../../components/glass';
import {
  AvatarMonogram,
  BlockingReasonBadge,
  FailClosedBanner,
  HostStatusBadge,
  StatusPill,
} from '../../components/status/StatusBadges';

export const GovernancePage: React.FC<{ tenantId: string }> = ({ tenantId }) => {
  const { client, fixtureClient, getTenantSignal } = useAppRuntime();
  const queryClient = useQueryClient();
  const subTab = useUiStore((s) => s.governanceSubTab);
  const setSubTab = useUiStore((s) => s.setGovernanceSubTab);
  const setModelConfigModalOpen = useUiStore((s) => s.setModelConfigModalOpen);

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
      grantId?: string;
      installationId?: string;
    }) => {
      if (!client) throw new Error('本地后台服务未连接');
      return client.executeHostControl(
        tenantId,
        {
          operationKey: createOperationKey(),
          ...payload,
        },
        { signal: getTenantSignal() },
      );
    },
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'governance_host') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'overview') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'organization') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'tasks') });
      void queryClient.invalidateQueries({ queryKey: tenantQueryKey(tenantId, 'chief_messages') });
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : '执行治理动作失败');
    },
  });

  return (
    <div className="flex h-full flex-col min-h-0">
      <GlassToolbar
        bordered
        title="运行治理"
        right={
          <>
            <SegmentedControl
              ariaLabel="治理视图切换"
              size="sm"
              value={subTab}
              onChange={setSubTab}
              options={[
                { id: 'host', label: '运行与授权' },
                { id: 'watchdog', label: '异常观察' },
              ]}
            />
            <GlassButton
              variant="glass"
              size="sm"
              onClick={() => setModelConfigModalOpen(true)}
            >
              <KeyRound className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
              模型配置
            </GlassButton>
          </>
        }
      />

      <div className="flex-1 overflow-y-auto px-8 pt-6 pb-24">
        <div className="mx-auto max-w-[1040px] space-y-5">
          {actionError && (
            <FailClosedBanner
              title="治理控制动作未执行"
              error={{ code: 'CONFLICT', message: actionError }}
              onRetry={() => setActionError(null)}
            />
          )}

          {subTab === 'host' && (
            <>
              {hostQuery.isError && (
                <FailClosedBanner
                  title="无法读取 Host 治理快照"
                  error={{
                    code: 'HOST_UNAVAILABLE',
                    message: hostQuery.error instanceof Error ? hostQuery.error.message : '读取失败',
                  }}
                  onRetry={() => void hostQuery.refetch()}
                />
              )}

              {hostQuery.data && (
                <>
                  <div
                    className="vercel-telemetry-rail grid grid-cols-2 sm:grid-cols-4 divide-x text-[12.5px]"
                    style={{ borderColor: 'var(--canvas-hairline)' }}
                  >
                    <div className="px-4 py-3.5" style={{ borderColor: 'var(--canvas-hairline)' }}>
                      <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        Host 代际与存储
                      </div>
                      <div className="mt-1 font-mono text-[13px] font-semibold tabular-nums">
                        {hostQuery.data.hostOnline ? `Epoch #${hostQuery.data.hostEpoch ?? '—'}` : '离线'} ·{' '}
                        {hostQuery.data.storageHealth}
                      </div>
                    </div>
                    <div className="px-4 py-3.5" style={{ borderColor: 'var(--canvas-hairline)' }}>
                      <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        并发运行许可
                      </div>
                      <div className="mt-1 font-mono text-[13px] font-semibold tabular-nums">
                        {hostQuery.data.capacity
                          ? `${hostQuery.data.capacity.activeRuns}/${hostQuery.data.capacity.maxConcurrentRuns} · 排队 ${hostQuery.data.capacity.queuedRuns}`
                          : '—'}
                      </div>
                    </div>
                    <div className="px-4 py-3.5" style={{ borderColor: 'var(--canvas-hairline)' }}>
                      <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        应用 Worker 槽位
                      </div>
                      <div className="mt-1 font-mono text-[13px] font-semibold tabular-nums">
                        {hostQuery.data.capacity
                          ? `${hostQuery.data.capacity.activeWorkers}/${hostQuery.data.capacity.maxWorkers}`
                          : '—'}
                      </div>
                    </div>
                    <div className="px-4 py-3.5" style={{ borderColor: 'var(--canvas-hairline)' }}>
                      <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        热闲置可回收
                      </div>
                      <div className="mt-1 font-mono text-[13px] font-semibold tabular-nums">
                        {hostQuery.data.capacity ? `${hostQuery.data.capacity.hotIdleWorkers} 个` : '—'}
                      </div>
                    </div>
                  </div>

                  {fixtureClient && hostQuery.data.agents[0] && (
                    <div
                      className="apple-grouped-list-subtle flex flex-wrap items-center gap-2 px-4 py-2.5 text-[12px]"
                    >
                      <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                        演示故障演练（{hostQuery.data.agents[0].displayName}）：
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
                        模拟 429 限流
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
                            '模拟 OpenRouter 免费密钥失效（401），需更新 ModelProfile',
                          )
                        }
                      >
                        模拟密钥失效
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
                            '模拟旧执行包关闭返回 resourcesReleased=false，已保留栅栏隔离',
                          )
                        }
                      >
                        模拟资源未释放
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
                        恢复正常
                      </GlassButton>
                    </div>
                  )}

                  <div className="apple-grouped-list divide-y" style={{ borderColor: 'var(--canvas-hairline)' }}>
                    {hostQuery.data.agents.map((agent) => (
                      <AgentGovernanceRow
                        key={agent.agentId}
                        agent={agent}
                        busy={controlMutation.isPending}
                        onAction={(action, extra) =>
                          controlMutation.mutate({
                            agentId: agent.agentId,
                            action,
                            expectedControlRevision: agent.operationalControl.controlRevision,
                            reason: extra?.reason ?? `Owner 在控制台发起 ${action}`,
                            grantId: extra?.grantId,
                            installationId: extra?.installationId,
                          })
                        }
                      />
                    ))}
                  </div>
                </>
              )}
            </>
          )}

          {subTab === 'watchdog' && (
            <div className="space-y-4">
              <div
                className="flex items-start gap-2.5 rounded-[12px] border px-4 py-3 text-[12.5px]"
                style={{
                  backgroundColor: 'var(--state-info-bg)',
                  borderColor: 'var(--accent-border)',
                  color: 'var(--text-primary)',
                }}
              >
                <Eye
                  className="h-4 w-4 mt-0.5 shrink-0"
                  style={{ color: 'var(--accent)' }}
                  aria-hidden="true"
                />
                <div>
                  <div className="font-semibold">只读重复调用观察 · 绝不自动干预</div>
                  <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                    仅呈现脱敏诊断元数据（不含参数或 Prompt）。存在覆盖缺口或被排除样本时，0 报告仅代表可比对范围内未见异常。
                  </p>
                </div>
              </div>

              {watchdogQuery.isError && (
                <FailClosedBanner
                  title="Watchdog 报告不可用"
                  error={{
                    code: 'HOST_UNAVAILABLE',
                    message:
                      watchdogQuery.error instanceof Error ? watchdogQuery.error.message : '读取失败',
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
                        有效观察水位
                      </div>
                      <div className="mt-1 font-mono text-[13px] font-semibold tabular-nums">
                        seq #{watchdogQuery.data.asOfSeq}
                      </div>
                    </div>
                    <div className="px-4 py-3.5" style={{ borderColor: 'var(--canvas-hairline)' }}>
                      <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        覆盖完整度
                      </div>
                      <div className="mt-1 font-mono text-[13px] font-semibold">
                        {watchdogQuery.data.coverageStatus}
                      </div>
                    </div>
                    <div className="px-4 py-3.5" style={{ borderColor: 'var(--canvas-hairline)' }}>
                      <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        已处理 / 可比对
                      </div>
                      <div className="mt-1 font-mono text-[13px] font-semibold tabular-nums">
                        {watchdogQuery.data.coverageSummary.processedCount ?? '未知'} /{' '}
                        {watchdogQuery.data.coverageSummary.matchableCount ?? '未知'}
                      </div>
                    </div>
                    <div className="px-4 py-3.5" style={{ borderColor: 'var(--canvas-hairline)' }}>
                      <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        已排除不可比样本
                      </div>
                      <div className="mt-1 font-mono text-[13px] font-semibold tabular-nums">
                        {watchdogQuery.data.coverageSummary.excludedCount ?? '未知'}
                      </div>
                    </div>
                  </div>

                  {watchdogQuery.data.coverageGaps.length > 0 && (
                    <div
                      className="rounded-[12px] border p-4 space-y-2"
                      style={{
                        backgroundColor: 'var(--state-warning-bg)',
                        borderColor: 'rgba(255, 149, 0, 0.28)',
                      }}
                    >
                      <div
                        className="flex items-center gap-1.5 text-[13px] font-semibold"
                        style={{ color: 'var(--state-warning)' }}
                      >
                        <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                        覆盖缺口记录（{watchdogQuery.data.coverageGaps.length}）
                      </div>
                      {watchdogQuery.data.coverageGaps.map((g) => (
                        <div key={g.gapId} className="text-[12px] tabular-nums">
                          seq #{g.fromSeq}–#{g.toSeq}（{g.affectedScope}）：{g.reason}
                        </div>
                      ))}
                    </div>
                  )}

                  {watchdogQuery.data.items.length === 0 ? (
                    <div
                      className="apple-grouped-list-subtle px-4 py-10 text-center text-[13px]"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      在当前可比对范围（seq #{watchdogQuery.data.asOfSeq}）内未发现重复异常调用。
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {watchdogQuery.data.items.map((inc) => (
                        <article key={inc.incidentId} className="apple-grouped-list p-4 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <StatusPill
                                tone={inc.severity === 'warning' ? 'danger' : 'warning'}
                                label={`${inc.severity} · ${inc.patternKind}`}
                              />
                              <span className="text-[13.5px] font-semibold">
                                {inc.displayName ?? inc.agentId} · <code>{inc.publicToolName}</code>
                              </span>
                            </div>
                            <span
                              className="text-[11.5px] tabular-nums"
                              style={{ color: 'var(--text-tertiary)' }}
                            >
                              成员 {inc.uniqueMemberCount} · 触发 {inc.triggerCount} · {inc.evidenceStatus}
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
  agent: GovernanceAgentHostState;
  busy: boolean;
  onAction: (
    action: HostControlActionType,
    extra?: { reason?: string; grantId?: string; installationId?: string },
  ) => void;
}> = ({ agent, busy, onAction }) => {
  const showResumeAction = canResumeGovernanceAgent(agent);

  return (
    <div
      data-agent-id={agent.agentId}
      className="p-4 space-y-3"
      style={{ borderColor: 'var(--canvas-hairline)' }}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <AvatarMonogram
            name={agent.displayName}
            tone={agent.role === 'chief' ? 'accent' : 'neutral'}
            size="md"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[14px] font-semibold">{agent.displayName}</span>
              <span className="text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                {formatRoleLabel(agent.role)} · rev {agent.operationalControl.controlRevision}
              </span>
              {agent.activity.blockingReason !== 'none' ? (
                <BlockingReasonBadge
                  reason={agent.activity.blockingReason}
                  blockingDetail={agent.activity.blockingDetail}
                  nextRetryAt={agent.activity.nextRetryAt}
                />
              ) : (
                <HostStatusBadge
                  status={agent.activity.hostStatus}
                  pendingAttentionCount={agent.pendingAttentionCount}
                  emphasis="subtle"
                />
              )}
            </div>
            {agent.operationalControl.modelCutoverPending === true && (
              <p className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                模型正在隔离，暂不能恢复普通工作。请在团队档案查看状态。
              </p>
            )}
            {agent.activity.blockingDetail && agent.activity.blockingReason !== 'none' && (
              <p className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                {agent.activity.blockingDetail}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {showResumeAction && (
            <GlassButton
              variant="prominent"
              size="sm"
              disabled={busy}
              onClick={() =>
                onAction('resume', {
                  reason: agent.operationalControl.paused
                    ? 'Owner 恢复员工运行准入'
                    : 'Owner 在模型限流、服务不可用或响应校验重试耗尽后恢复员工运行',
                })
              }
            >
              <Play className="h-3 w-3" aria-hidden="true" />
              恢复运行
            </GlassButton>
          )}

          {!agent.operationalControl.paused && (
            <GlassButton
              variant="subtle"
              size="sm"
              disabled={busy}
              onClick={() => onAction('pause', { reason: 'Owner 在治理页手动暂停准入' })}
            >
              <Pause className="h-3 w-3" aria-hidden="true" />
              暂停准入
            </GlassButton>
          )}

        {(agent.activity.hostStatus.primary === 'ResourceBlocked' ||
          agent.lastCloseReport?.resourcesReleased === false) && (
          <GlassButton
            variant="danger"
            size="sm"
            disabled={busy}
            onClick={() => onAction('retry_close', { reason: '重新核验旧执行包资源释放' })}
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            重试关闭核验
          </GlassButton>
        )}

        {agent.operationalControl.recoveryBlocked && (
          <GlassButton
            variant="prominent"
            size="sm"
            disabled={busy}
            onClick={() => onAction('clear_recovery_blocker', { reason: '人工核查后解除恢复阻塞' })}
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
            解除恢复阻塞
          </GlassButton>
        )}
      </div>
    </div>

    {agent.lastCloseReport && (
      <div
        className="ml-11 rounded-[8px] border px-3 py-2 text-[12px] tabular-nums"
        style={{
          backgroundColor: agent.lastCloseReport.resourcesReleased
            ? 'var(--canvas-surface-grouped)'
            : 'var(--state-danger-bg)',
          borderColor: agent.lastCloseReport.resourcesReleased
            ? 'var(--canvas-hairline)'
            : 'var(--state-danger-border)',
          color: agent.lastCloseReport.resourcesReleased
            ? 'var(--text-secondary)'
            : 'var(--state-danger)',
        }}
      >
        {agent.lastCloseReport.scope === 'app' ? `应用 ${agent.lastCloseReport.installationId} 的关闭证据` :
          agent.lastCloseReport.scope === 'desktop' ? '桌面关闭证据' : '关闭证据'}（{formatFullUtcTime(agent.lastCloseReport.closedAt)}）
        <strong>resourcesReleased={String(agent.lastCloseReport.resourcesReleased)}</strong> · 未决调用{' '}
        {agent.lastCloseReport.unresolvedInvocationCount} · 失败 {agent.lastCloseReport.failureCount}
        {agent.lastCloseReport.summary ? ` · ${agent.lastCloseReport.summary}` : ''}
      </div>
    )}

    <div className="flex flex-wrap items-center gap-2 pl-11 text-[12px]">
      {agent.appGrants.map((grant) => (
        <div
          key={grant.grantId}
          className="inline-flex items-center gap-2 rounded-full border px-3 py-1"
          style={{
            backgroundColor: 'var(--canvas-surface-grouped)',
            borderColor: 'var(--canvas-hairline)',
          }}
        >
          <span className="font-medium">{grant.appName}</span>
          <span
            style={{
              color: grant.status === 'active' ? 'var(--state-success)' : 'var(--state-danger)',
            }}
          >
            {grant.status === 'active' ? '授权有效' : grant.status === 'revoking' ? '撤权中' : '已撤销'}
          </span>
          {grant.installationEnabled === false && <span className="text-[var(--text-secondary)]">安装已停用</span>}
          {grant.status === 'active' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                onAction('revoke_app_grant', {
                  grantId: grant.grantId,
                  installationId: grant.installationId,
                  reason: `撤销 ${grant.appName} 授权`,
                })
              }
              aria-label={`撤销 ${agent.displayName} 的 ${grant.appName} 授权`}
              className="inline-flex items-center gap-0.5 hover:underline cursor-pointer"
              style={{ color: 'var(--state-danger)' }}
            >
              <ShieldOff className="h-3 w-3" aria-hidden="true" />
              撤权
            </button>
          ) : grant.status === 'revoked' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                onAction('restore_app_grant', {
                  grantId: grant.grantId,
                  installationId: grant.installationId,
                  reason: `恢复 ${grant.appName} 授权`,
                })
              }
              className="hover:underline cursor-pointer"
              style={{ color: 'var(--text-primary)' }}
            >
              恢复授权
            </button>
          ) : null}
        </div>
      ))}
    </div>
  </div>
  );
};
