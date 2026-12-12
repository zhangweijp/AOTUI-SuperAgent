import React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  RefreshCw,
} from 'lucide-react';
import {
  formatRoleLabel,
  formatUtcTime,
  getActivityPriority,
} from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { useUiStore } from '../../stores/ui-preferences';
import { GlassButton, GlassToolbar } from '../../components/glass';
import {
  AvatarMonogram,
  BlockingReasonBadge,
  DeliveryStageBadge,
  FailClosedBanner,
  HostStatusBadge,
  StatusPill,
  TaskStatusBadge,
} from '../../components/status/StatusBadges';

export const OverviewPage: React.FC<{ tenantId: string }> = ({ tenantId }) => {
  const { client, getTenantSignal } = useAppRuntime();
  const setActiveTab = useUiStore((s) => s.setActiveTab);
  const setGovernanceSubTab = useUiStore((s) => s.setGovernanceSubTab);
  const openTaskDrawer = useUiStore((s) => s.openTaskDrawer);
  const selectEmployee = useUiStore((s) => s.selectEmployee);

  const overviewQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'overview'),
    enabled: Boolean(client && tenantId),
    queryFn: ({ signal }) =>
      client!.getCompanyOverview(tenantId, { signal: signal ?? getTenantSignal() }),
  });

  if (overviewQuery.isLoading) {
    return (
      <div className="flex h-full flex-col">
        <GlassToolbar title="概览" bordered />
        <div
          className="flex flex-1 items-center justify-center text-[13px]"
          style={{ color: 'var(--text-tertiary)' }}
        >
          正在加载工作区概览…
        </div>
      </div>
    );
  }

  if (overviewQuery.isError || !overviewQuery.data) {
    return (
      <div className="flex h-full flex-col">
        <GlassToolbar title="概览" bordered />
        <div className="p-7">
          <FailClosedBanner
            title="无法读取公司概览"
            error={{
              code: 'HOST_UNAVAILABLE',
              message:
                overviewQuery.error instanceof Error
                  ? overviewQuery.error.message
                  : '请检查本地后台服务状态。',
            }}
            onRetry={() => void overviewQuery.refetch()}
          />
        </div>
      </div>
    );
  }

  const data = overviewQuery.data;
  const { needsYou, activePulse, activeTasks, upcoming, recentDeliveries } = data.sections;
  const sortedPulse = [...(activePulse.data ?? [])].sort(
    (a, b) => getActivityPriority(a) - getActivityPriority(b),
  );

  const activeTaskCount = activeTasks.availability === 'ok' ? (activeTasks.data?.length ?? 0) : null;
  const deliveredCount =
    recentDeliveries.availability === 'ok' ? (recentDeliveries.data?.length ?? 0) : null;
  const needsCount = needsYou.availability === 'ok' ? (needsYou.data?.length ?? 0) : null;

  return (
    <div className="flex h-full flex-col min-h-0">
      <GlassToolbar
        bordered
        left={
          <span className="text-[12.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
            工作空间
          </span>
        }
        right={
          <>
            {!data.hostOnline && (
              <StatusPill tone="danger" label="本地后台离线" emphasis="tinted" />
            )}
            <span
              className="font-mono text-[11.5px] tabular-nums"
              style={{ color: 'var(--text-tertiary)' }}
            >
              {formatUtcTime(data.asOf)}
            </span>
            <GlassButton
              variant="glass"
              size="icon"
              onClick={() => void overviewQuery.refetch()}
              aria-label="刷新概览"
              title="刷新"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${overviewQuery.isFetching ? 'animate-spin' : ''}`}
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </GlassButton>
          </>
        }
      />

      <div className="scroll-edge-mask flex-1 overflow-y-auto px-8 pb-28">
        <div className="scroll-edge-fade-top" aria-hidden="true" />

        <div className="mx-auto max-w-[1040px] pt-2.5 space-y-2.5">
          {/* Architectural Workspace Header */}
          <header className="flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0">
              <h1 className="font-display text-[21px] font-semibold tracking-[-0.03em] leading-tight">
                {data.tenant.name}
              </h1>
              <p
                className="mt-0.5 max-w-[66ch] text-[12.5px] leading-snug"
                style={{ color: 'var(--text-secondary)' }}
              >
                {data.tenant.overview}
              </p>
            </div>
          </header>

          {/* Unified Hairlined Architectural Telemetry Strip */}
          <div
            className="vercel-telemetry-rail grid grid-cols-3 divide-x"
            style={{ borderColor: 'var(--canvas-hairline)' }}
          >
            <button
              type="button"
              onClick={() => setActiveTab('tasks')}
              className="group flex items-center justify-between px-4 py-2 text-left transition-colors hover:bg-[var(--canvas-row-hover)] cursor-pointer"
              style={{ borderColor: 'var(--canvas-hairline)' }}
            >
              <div>
                <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                  进行中目标
                </div>
                <div className="mt-0.5 flex items-baseline gap-2">
                  <span className="font-display text-[20px] font-semibold tracking-[-0.03em] tabular-nums leading-none">
                    {activeTaskCount ?? '—'}
                  </span>
                  <span className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                    项活跃
                  </span>
                </div>
              </div>
              <ChevronRight
                className="h-4 w-4 opacity-40 transition-all group-hover:opacity-100 group-hover:translate-x-0.5"
                style={{ color: 'var(--text-secondary)' }}
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('chief')}
              className="group flex items-center justify-between px-4 py-2 text-left transition-colors hover:bg-[var(--canvas-row-hover)] cursor-pointer"
              style={{ borderColor: 'var(--canvas-hairline)' }}
            >
              <div>
                <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                  已正式交付
                </div>
                <div className="mt-0.5 flex items-baseline gap-2">
                  <span className="font-display text-[20px] font-semibold tracking-[-0.03em] tabular-nums leading-none">
                    {deliveredCount ?? '—'}
                  </span>
                  <span
                    className="inline-flex items-center gap-1 text-[11.5px]"
                    style={{ color: 'var(--state-success)' }}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: 'var(--state-success-dot)' }}
                      aria-hidden="true"
                    />
                    回执已核验
                  </span>
                </div>
              </div>
              <ChevronRight
                className="h-4 w-4 opacity-40 transition-all group-hover:opacity-100 group-hover:translate-x-0.5"
                style={{ color: 'var(--text-secondary)' }}
                aria-hidden="true"
              />
            </button>

            <div
              className="flex items-center justify-between px-4 py-2"
              style={{ borderColor: 'var(--canvas-hairline)' }}
            >
              <div>
                <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                  需要关注
                </div>
                <div className="mt-0.5 flex items-baseline gap-2">
                  <span
                    className="font-display text-[20px] font-semibold tracking-[-0.03em] tabular-nums leading-none"
                    style={{
                      color:
                        needsCount && needsCount > 0 ? 'var(--state-danger)' : 'var(--text-primary)',
                    }}
                  >
                    {needsCount ?? '—'}
                  </span>
                  <span className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                    {needsCount === 0 ? '全部运行平稳' : '项待处理'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Section 1: Needs Attention */}
          <section aria-labelledby="sec-needs-you">
            <div className="mb-1.5 flex items-center justify-between">
              <h2
                id="sec-needs-you"
                className="font-display text-[13.5px] font-semibold tracking-[-0.01em]"
              >
                需要关注
              </h2>
            </div>

            {needsYou.availability !== 'ok' || !needsYou.data ? (
              <FailClosedBanner
                title="待关注事项不可用"
                asOf={needsYou.asOf}
                error={needsYou.error}
                onRetry={() => void overviewQuery.refetch()}
              />
            ) : needsYou.data.length === 0 ? (
              <div
                className="vercel-frame-subtle flex items-center gap-2.5 px-4 py-3 text-[13px]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <CheckCircle2
                  className="h-4 w-4 shrink-0"
                  style={{ color: 'var(--state-success-dot)' }}
                  aria-hidden="true"
                />
                当前没有阻塞或等待你确认的事项。
              </div>
            ) : (
              <div className="vercel-frame divide-y" style={{ borderColor: 'var(--canvas-hairline)' }}>
                {needsYou.data.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-4 px-4 py-2"
                    style={{ borderColor: 'var(--canvas-hairline)' }}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <AlertCircle
                        className="h-[17px] w-[17px] mt-0.5 shrink-0"
                        strokeWidth={1.85}
                        style={{
                          color:
                            item.severity === 'critical'
                              ? 'var(--state-danger-dot)'
                              : 'var(--state-warning-dot)',
                        }}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13.5px] font-medium">{item.title}</span>
                          {item.responsibleEmployeeName && (
                            <span className="text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                              {item.responsibleEmployeeName}
                            </span>
                          )}
                        </div>
                        <p
                          className="mt-0.5 text-[12.5px] leading-relaxed"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {item.summary}
                        </p>
                      </div>
                    </div>
                    <GlassButton
                      variant="prominent"
                      size="sm"
                      onClick={() => {
                        if (item.relatedTaskId) {
                          setActiveTab('tasks');
                          openTaskDrawer(item.relatedTaskId);
                          return;
                        }
                        if (item.targetView === 'governance_host') {
                          setGovernanceSubTab('host');
                          setActiveTab('governance');
                        } else if (item.targetView === 'governance_watchdog') {
                          setGovernanceSubTab('watchdog');
                          setActiveTab('governance');
                        } else if (item.targetView === 'chief') {
                          setActiveTab('chief');
                        } else if (item.targetView === 'conversations') {
                          setActiveTab('conversations');
                        } else if (item.targetView === 'organization') {
                          setActiveTab('organization');
                        } else {
                          setActiveTab('tasks');
                        }
                      }}
                    >
                      处理
                    </GlassButton>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Section 2: Team Runtime Matrix */}
          <section aria-labelledby="sec-active-pulse">
            <div className="mb-1.5 flex items-center justify-between">
              <h2
                id="sec-active-pulse"
                className="font-display text-[13.5px] font-semibold tracking-[-0.01em]"
              >
                团队动态
              </h2>
              <button
                type="button"
                onClick={() => {
                  setGovernanceSubTab('host');
                  setActiveTab('governance');
                }}
                className="inline-flex items-center gap-0.5 text-[12px] font-medium transition-colors hover:text-[var(--text-primary)] cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                运行治理
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            {activePulse.availability !== 'ok' || !activePulse.data ? (
              <FailClosedBanner
                title="团队运行动态不可用"
                asOf={activePulse.asOf}
                error={activePulse.error}
                onRetry={() => void overviewQuery.refetch()}
              />
            ) : (
              <div className="vercel-frame divide-y" style={{ borderColor: 'var(--canvas-hairline)' }}>
                {sortedPulse.map((emp) => {
                  const hasBlocking = emp.blockingReason !== 'none';
                  return (
                    <button
                      key={emp.employeeId}
                      type="button"
                      onClick={() => {
                        selectEmployee(emp.employeeId);
                        setActiveTab('organization');
                      }}
                      className="group flex w-full items-center justify-between gap-4 px-4 py-1.5 text-left transition-colors hover:bg-[var(--canvas-row-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--canvas-hairline)' }}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <AvatarMonogram
                          name={emp.displayName}
                          tone={emp.role === 'chief' ? 'accent' : 'neutral'}
                          size="md"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13.5px] font-semibold">{emp.displayName}</span>
                            <span className="text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                              {formatRoleLabel(emp.role)}
                            </span>
                            {hasBlocking ? (
                              <BlockingReasonBadge
                                reason={emp.blockingReason}
                                blockingDetail={emp.blockingDetail}
                                nextRetryAt={emp.nextRetryAt}
                              />
                            ) : (
                              <HostStatusBadge
                                status={emp.hostStatus}
                                pendingAttentionCount={emp.pendingAttentionCount}
                                emphasis="subtle"
                              />
                            )}
                          </div>
                          <div
                            className="mt-0.5 truncate text-[12.5px]"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            {emp.associatedTasks.length > 0
                              ? `${emp.associatedTasks[0].title}${
                                  emp.associatedTasks.length > 1
                                    ? ` 等 ${emp.associatedTasks.length} 项`
                                    : ''
                                }`
                              : '当前无未结任务'}
                            {emp.blockingDetail && hasBlocking ? ` · ${emp.blockingDetail}` : ''}
                          </div>
                        </div>
                      </div>

                      <div
                        className="flex items-center gap-2.5 shrink-0 font-mono text-[11.5px] tabular-nums"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        {emp.pendingAttentionCount > 0 && (
                          <span>{emp.pendingAttentionCount} 待办</span>
                        )}
                        <ChevronRight
                          className="h-4 w-4 transition-transform group-hover:translate-x-0.5"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Bottom 2-Column Split */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Active Tasks (7 cols) */}
            <section aria-labelledby="sec-active-tasks" className="lg:col-span-7">
              <div className="mb-1.5 flex items-center justify-between">
                <h2
                  id="sec-active-tasks"
                  className="font-display text-[13.5px] font-semibold tracking-[-0.01em]"
                >
                  进行中目标
                </h2>
                <button
                  type="button"
                  onClick={() => setActiveTab('tasks')}
                  className="inline-flex items-center gap-0.5 text-[12px] font-medium transition-colors hover:text-[var(--text-primary)] cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  查看全部
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              {activeTasks.availability !== 'ok' || !activeTasks.data ? (
                <FailClosedBanner
                  title="活跃任务不可用"
                  asOf={activeTasks.asOf}
                  error={activeTasks.error}
                  onRetry={() => void overviewQuery.refetch()}
                />
              ) : activeTasks.data.length === 0 ? (
                <div
                  className="vercel-frame-subtle px-4 py-6 text-center text-[13px]"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  暂无推进中的目标，可随时向 Chief 下达新任务。
                </div>
              ) : (
                <div className="vercel-frame divide-y" style={{ borderColor: 'var(--canvas-hairline)' }}>
                  {activeTasks.data.map((task) => (
                    <button
                      key={task.taskId}
                      type="button"
                      onClick={() => {
                        setActiveTab('tasks');
                        openTaskDrawer(task.taskId);
                      }}
                      className="group flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-[var(--canvas-row-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--canvas-hairline)' }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-[13.5px] font-medium">{task.title}</span>
                          {task.held || task.status === 'cancelled' || task.deliveryStage === null ? (
                            <TaskStatusBadge
                              status={task.status}
                              held={task.held}
                              cleanupStatus={task.cancellationCleanupStatus}
                            />
                          ) : (
                            <DeliveryStageBadge
                              stage={task.deliveryStage}
                              receipt={task.deliveryReceipt}
                            />
                          )}
                        </div>
                        <div
                          className="mt-1 flex items-center gap-3 text-[12px]"
                          style={{ color: 'var(--text-tertiary)' }}
                        >
                          <span>执行 {task.assigneeName}</span>
                          <span>验收 {task.reviewerName}</span>
                          <span className="font-mono text-[11.5px] tabular-nums">
                            {task.childCounts.accepted}/{task.childCounts.total}
                          </span>
                        </div>
                      </div>
                      <ChevronRight
                        className="h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5"
                        strokeWidth={1.75}
                        style={{ color: 'var(--text-tertiary)' }}
                        aria-hidden="true"
                      />
                    </button>
                  ))}
                </div>
              )}
            </section>

            {/* Right Column: Recent Formal Deliveries + Upcoming Due (5 cols) */}
            <div className="lg:col-span-5 space-y-2.5">
              <section aria-labelledby="sec-deliveries">
                <h2
                  id="sec-deliveries"
                  className="font-display mb-1.5 text-[13.5px] font-semibold tracking-[-0.01em]"
                >
                  最近交付
                </h2>
                {recentDeliveries.availability !== 'ok' || !recentDeliveries.data ? (
                  <FailClosedBanner
                    title="交付记录不可用"
                    asOf={recentDeliveries.asOf}
                    error={recentDeliveries.error}
                  />
                ) : recentDeliveries.data.length === 0 ? (
                  <div
                    className="vercel-frame-subtle px-4 py-3 text-[12.5px]"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    暂无已送达的正式交付回执。
                  </div>
                ) : (
                  <div className="vercel-frame divide-y" style={{ borderColor: 'var(--canvas-hairline)' }}>
                    {recentDeliveries.data.map((del) => (
                      <div
                        key={del.deliveryReceipt.receiptId}
                        className="flex items-center justify-between gap-3 px-4 py-2"
                        style={{ borderColor: 'var(--canvas-hairline)' }}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-[13px] font-medium">
                            <CheckCircle2
                              className="h-3.5 w-3.5 shrink-0"
                              style={{ color: 'var(--state-success-dot)' }}
                              aria-hidden="true"
                            />
                            <span className="truncate">{del.title}</span>
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[11px] tabular-nums"
                            style={{ color: 'var(--text-tertiary)' }}
                          >
                            {formatUtcTime(del.deliveredAt)} · rev {del.deliveryReceipt.terminalRevision}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <GlassButton
                            variant="ghost"
                            size="sm"
                            onClick={() => setActiveTab('chief')}
                            style={{ color: 'var(--text-primary)' }}
                          >
                            私聊
                          </GlassButton>
                          <GlassButton
                            variant="subtle"
                            size="sm"
                            onClick={() => {
                              setActiveTab('tasks');
                              openTaskDrawer(del.rootTaskId);
                            }}
                          >
                            证据
                          </GlassButton>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section aria-labelledby="sec-upcoming">
                <h2
                  id="sec-upcoming"
                  className="font-display mb-1.5 text-[13.5px] font-semibold tracking-[-0.01em]"
                >
                  临期提醒
                </h2>
                {upcoming.availability !== 'ok' || !upcoming.data ? (
                  <FailClosedBanner
                    title="临期任务不可用"
                    asOf={upcoming.asOf}
                    error={upcoming.error}
                  />
                ) : upcoming.data.length === 0 ? (
                  <div
                    className="vercel-frame-subtle px-4 py-3.5 text-[12.5px]"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    暂无设置了截止时间的未结任务。
                  </div>
                ) : (
                  <div className="vercel-frame divide-y" style={{ borderColor: 'var(--canvas-hairline)' }}>
                    {upcoming.data.map((u) => (
                      <button
                        key={u.taskId}
                        type="button"
                        onClick={() => {
                          setActiveTab('tasks');
                          openTaskDrawer(u.taskId);
                        }}
                        className="group flex w-full items-center justify-between gap-3 px-4 py-1.5 text-left transition-colors hover:bg-[var(--canvas-row-hover)] cursor-pointer"
                        style={{ borderColor: 'var(--canvas-hairline)' }}
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-medium">{u.title}</div>
                          <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                            {u.assigneeName}
                          </div>
                        </div>
                        <span
                          className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums shrink-0"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                          {formatUtcTime(u.dueAt)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
