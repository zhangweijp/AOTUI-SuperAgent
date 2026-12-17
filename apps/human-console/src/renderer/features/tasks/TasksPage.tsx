import React, { useId, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { AgentFace } from '../../components/status/AgentFace';
import { ArrowUpRight, CheckCircle2, ChevronDown, ChevronRight, Circle, Clock3, ListFilter, PencilLine, RefreshCw, Users, XCircle } from 'lucide-react';
import type { TaskStatus, TaskTreeItem } from '../../contracts/api';
import { formatUtcTime } from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { useUiStore } from '../../stores/ui-preferences';
import { GlassButton, GlassToolbar, SegmentedControl } from '../../components/glass';
import {
  DeliveryStageBadge,
  FailClosedBanner,
  TaskStatusBadge,
} from '../../components/status/StatusBadges';

const STATUS_FILTERS: { id: TaskStatus | 'all'; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'assigned', label: '已分派' },
  { id: 'pending_review', label: '待验收' },
  { id: 'revision_requested', label: '需修订' },
  { id: 'accepted', label: '已验收' },
  { id: 'cancelled', label: '已取消' },
];

const laneIcons = {
  assigned: Users, pending_review: Clock3, revision_requested: PencilLine, accepted: CheckCircle2, cancelled: XCircle,
};

function BoardCard({ task, selected, onOpen }: {
  task: TaskTreeItem; selected: string | null; onOpen: (taskId: string) => void;
}) {
  const children = task.children ?? [];
  return <article className="board-card" data-selected={task.taskId === selected || undefined}>
    <button className="board-main" type="button" onClick={() => onOpen(task.taskId)}>
      <span className="flex items-center justify-between gap-3">
        <span className="truncate font-mono text-[11px] text-[var(--text-tertiary)]" title={task.taskId}>{task.taskId}</span>
        <AgentFace role={task.assignee.role} identity={task.assignee.employeeId} size={24} />
      </span>
      <strong>{task.title}</strong>
      {task.held || task.status !== 'accepted' || !task.deliveryStage
        ? <TaskStatusBadge status={task.status} held={task.held} cleanupStatus={task.cancellationCleanupStatus} />
        : <DeliveryStageBadge stage={task.deliveryStage} receipt={task.deliveryReceipt} />}
    </button>
    {children.length > 0 && <div className="board-subtasks">
      {children.slice(0, 2).map(child => {
        const Icon = child.status === 'accepted' ? CheckCircle2 : child.status === 'cancelled' ? XCircle : Circle;
        return <button type="button" key={child.taskId} onClick={() => onOpen(child.taskId)}
          data-selected={child.taskId === selected || undefined} title={child.title}>
          <Icon size={13} className="shrink-0" /><span className="truncate">{child.title}</span>
        </button>;
      })}
      {task.childCounts.total > 2 && <button type="button" onClick={() => onOpen(task.taskId)}>查看全部 {task.childCounts.total} 项</button>}
    </div>}
    <button type="button" className="board-meta" onClick={() => onOpen(task.taskId)} aria-label={'查看任务详情 ' + task.title}>
      <span className="truncate">{task.assignee.displayName} · {task.dueAt ? '到期 ' + formatUtcTime(task.dueAt) : formatUtcTime(task.updatedAt)}</span>
      <ArrowUpRight size={15} className="shrink-0" />
    </button>
  </article>;
}

export const TasksPage: React.FC<{ tenantId: string }> = ({ tenantId }) =>
  <CompanyTasks key={tenantId} tenantId={tenantId} />;

const CompanyTasks: React.FC<{ tenantId: string }> = ({ tenantId }) => {
  const { client, getTenantSignal } = useAppRuntime();
  const openTaskDrawer = useUiStore((s) => s.openTaskDrawer);
  const selectedTaskId = useUiStore((s) => s.selectedTaskId);

  const [filter, setFilter] = useState<{ status: TaskStatus | 'all'; visit: number }>({ status: 'all', visit: 0 });
  const [layout, setLayout] = useState<'board' | 'tree'>('board');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const statusFilter = filter.status;
  const viewKey = useId() + ':' + filter.visit;

  const tasksQuery = useInfiniteQuery({
    queryKey: tenantQueryKey(tenantId, 'tasks', 'root-pages', statusFilter, viewKey),
    enabled: Boolean(client && tenantId),
    gcTime: 0,
    initialPageParam: undefined as string | undefined,
    retry: false,
    queryFn: ({ signal, pageParam }) =>
      client!.listTaskTree(
        tenantId,
        {
          status: statusFilter === 'all' ? undefined : statusFilter,
          rootOnly: true,
          limit: 100,
          cursor: pageParam,
        },
        { signal: signal ?? getTenantSignal() },
      ),
    getNextPageParam: ({ hasMore, nextCursor }, _pages, _previous, pageParams) =>
      hasMore && nextCursor && !pageParams.includes(nextCursor) ? nextCursor : undefined,
  });

  const roots = new Map<string, TaskTreeItem>();
  for (const page of tasksQuery.data?.pages ?? []) {
    for (const root of page.items) if (!roots.has(root.taskId)) roots.set(root.taskId, root);
  }

  const rows = Array.from(roots.values());
  const taskRow = (root: TaskTreeItem) => (
    <RootTaskRow
      key={root.taskId}
      root={root}
      isCollapsed={Boolean(collapsed[root.taskId])}
      selectedTaskId={selectedTaskId}
      onToggleCollapse={() => setCollapsed(prev => ({ ...prev, [root.taskId]: !prev[root.taskId] }))}
      onSelectTask={openTaskDrawer}
    />
  );

  const selectStatus = (status: TaskStatus | 'all') =>
    setFilter(current => status === current.status ? current : { status, visit: current.visit + 1 });
  const cancelled = rows.filter(task => task.status === 'cancelled');
  const pendingCleanup = cancelled.filter(t => t.cancellationCleanupStatus === 'cleanup_pending').length;

  return (
    <div className="task-view flex h-full flex-col min-h-0">
      <GlassToolbar
        className="board-toolbar"
        title="任务与证据链"
        right={
          <>
            <SegmentedControl
              ariaLabel="任务视图"
              size="sm"
              value={layout}
              onChange={setLayout}
              options={[{ id: 'board', label: '看板' }, { id: 'tree', label: '任务树' }]}
            />
            <label className="board-filter" title="筛选任务">
              <ListFilter size={16} aria-hidden="true" />
              <select id="task-status-filter" aria-label="任务状态" value={statusFilter}
                onChange={event => selectStatus(event.target.value as TaskStatus | 'all')}>
                {STATUS_FILTERS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            {layout === 'board' && (statusFilter === 'all' || statusFilter === 'cancelled') &&
              <button className="cancelled-filter" type="button" aria-pressed={statusFilter === 'cancelled'}
                onClick={() => selectStatus(statusFilter === 'cancelled' ? 'all' : 'cancelled')}>
                {statusFilter === 'cancelled' ? '返回看板' : '已取消'}
                {statusFilter === 'all' && pendingCleanup > 0 && <span>{pendingCleanup} 待清理</span>}
              </button>}
            <GlassButton
              variant="glass"
              size="icon"
              disabled={tasksQuery.isFetching}
              onClick={() => void tasksQuery.refetch()}
              aria-label="刷新任务树"
              title="刷新"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${tasksQuery.isFetching ? 'animate-spin' : ''}`}
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </GlassButton>
          </>
        }
      />

      <div className="flex-1 overflow-auto px-[var(--shell-inset)] pb-[var(--shell-inset)]">
        <div className="flex min-h-full flex-col">
          {tasksQuery.isError && !tasksQuery.isFetchNextPageError && (
            <FailClosedBanner
              title={tasksQuery.data ? '未能刷新任务列表（保留已加载任务）' : '任务列表不可用'}
              error={{
                code: 'HOST_UNAVAILABLE',
                message: tasksQuery.error instanceof Error ? tasksQuery.error.message : '读取失败',
              }}
              onRetry={() => void tasksQuery.refetch()}
            />
          )}

          {tasksQuery.isLoading && (
            <div className="py-14 text-center text-[13px]" style={{ color: 'var(--text-tertiary)' }}>
              正在读取任务树…
            </div>
          )}

          {!tasksQuery.isLoading && !tasksQuery.isError && roots.size === 0 && (
            <div
              className="apple-grouped-list-subtle px-6 py-12 text-center text-[13px]"
              style={{ color: 'var(--text-secondary)' }}
            >
              当前筛选条件下暂无任务记录。
            </div>
          )}

          {roots.size > 0 && (layout === 'tree' ? (
            <div className="apple-grouped-list mx-auto max-w-[1040px] space-y-2 p-2.5">
              {rows.map(taskRow)}
            </div>
          ) : (
            <div className="task-board">
              {STATUS_FILTERS.map(({ id, label }) => {
                if (id === 'all' || (statusFilter === 'all' ? id === 'cancelled' : statusFilter !== id)) return null;
                const cards = rows.filter(t => t.status === id);
                const Icon = laneIcons[id];
                return <section key={id} className="task-lane" aria-label={label}>
                  <div className="lane-label">
                    <Icon size={17} strokeWidth={1.65} />
                    <h2>{label}</h2>
                    <span title="当前已加载任务数">{cards.length}{tasksQuery.hasNextPage && '+'}</span>
                  </div>
                  <div className="lane-cards">
                    {cards.map(task => <BoardCard key={task.taskId} task={task} selected={selectedTaskId} onOpen={openTaskDrawer} />)}
                  </div>
                </section>;
              })}
            </div>
          ))}
          {tasksQuery.hasNextPage && (
            <div className="mt-3 flex flex-col items-center gap-2">
              {tasksQuery.isFetchNextPageError && (
                <p role="alert" className="text-[13px]">未能加载更多任务。已加载的任务仍可查看。</p>
              )}
              <GlassButton variant="ghost" size="sm" disabled={tasksQuery.isFetching}
                onClick={() => void tasksQuery.fetchNextPage({ cancelRefetch: false })}>
                {tasksQuery.isFetchingNextPage ? '正在加载更多任务…' :
                  tasksQuery.isFetchNextPageError ? '重试加载更多任务' : '加载更多任务'}
              </GlassButton>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

const RootTaskRow: React.FC<{
  root: TaskTreeItem;
  isCollapsed: boolean;
  selectedTaskId: string | null;
  onToggleCollapse: () => void;
  onSelectTask: (taskId: string) => void;
}> = ({ root, isCollapsed, selectedTaskId, onToggleCollapse, onSelectTask }) => {
  const children = root.children ?? [];
  const isSelected = selectedTaskId === root.taskId;

  return (
    <div className="task-row">
      <div
        className="task-row-main flex items-center gap-2 px-3 py-3"
        data-selected={isSelected || undefined}
      >
        <button
          type="button"
          onClick={onToggleCollapse}
          disabled={children.length === 0}
          aria-label={isCollapsed ? '展开子任务' : '折叠子任务'}
          aria-expanded={children.length ? !isCollapsed : undefined}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md disabled:opacity-20 hover:bg-[var(--sidebar-item-hover)] cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
        >
          {isCollapsed ? (
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onSelectTask(root.taskId)}
          className="group flex flex-1 items-center justify-between gap-4 min-w-0 text-left cursor-pointer"
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="min-w-0 break-words text-[14px] font-semibold">{root.title}</span>
              {root.held || root.status === 'cancelled' || !root.deliveryStage ? (
                <TaskStatusBadge
                  status={root.status}
                  held={root.held}
                  cleanupStatus={root.cancellationCleanupStatus}
                />
              ) : (
                <DeliveryStageBadge
                  stage={root.deliveryStage}
                  receipt={root.deliveryReceipt}
                />
              )}
            </div>
            <div
              className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[12px]"
              style={{ color: 'var(--text-tertiary)' }}
            >
              <span>执行 {root.assignee.displayName}</span>
              <span>验收 {root.reviewer.displayName}</span>
              <span className="font-mono text-[11.5px] tabular-nums">
                {root.childCounts.accepted}/{root.childCounts.total}
              </span>
              <span className="font-mono text-[11.5px] tabular-nums">rev {root.revision}</span>
              <span className="font-mono text-[11.5px] tabular-nums">{formatUtcTime(root.updatedAt)}</span>
            </div>
          </div>
          <ChevronRight
            className="h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5"
            strokeWidth={1.75}
            style={{ color: 'var(--text-tertiary)' }}
            aria-hidden="true"
          />
        </button>
      </div>

      {!isCollapsed && children.length > 0 && (
        <div
          className="task-children space-y-1 p-2"
        >
          {children.map((child) => {
            const childSelected = selectedTaskId === child.taskId;
            return (
              <button
                key={child.taskId}
                type="button"
                onClick={() => onSelectTask(child.taskId)}
                className="task-child flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2.5 py-2 text-left text-[12.5px] cursor-pointer"
                data-selected={childSelected || undefined}
              >
                <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="truncate font-medium">{child.title}</span>
                  <TaskStatusBadge
                    status={child.status}
                    held={child.held}
                    cleanupStatus={child.cancellationCleanupStatus}
                  />
                </div>
                <div
                  className="flex items-center gap-3 shrink-0 text-[11.5px]"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  <span>{child.assignee.displayName}</span>
                  <span className="font-mono tabular-nums">rev {child.revision}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
