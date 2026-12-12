import React, { useId, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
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

export const TasksPage: React.FC<{ tenantId: string }> = ({ tenantId }) =>
  <CompanyTasks key={tenantId} tenantId={tenantId} />;

const CompanyTasks: React.FC<{ tenantId: string }> = ({ tenantId }) => {
  const { client, getTenantSignal } = useAppRuntime();
  const openTaskDrawer = useUiStore((s) => s.openTaskDrawer);
  const selectedTaskId = useUiStore((s) => s.selectedTaskId);

  const [filter, setFilter] = useState<{ status: TaskStatus | 'all'; visit: number }>({ status: 'all', visit: 0 });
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

  return (
    <div className="flex h-full flex-col min-h-0">
      <GlassToolbar
        bordered
        title="任务与证据链"
        right={
          <>
            <SegmentedControl
              ariaLabel="按任务状态筛选"
              size="sm"
              value={statusFilter}
              onChange={(status) => setFilter(current => status === current.status ? current :
                { status, visit: current.visit + 1 })}
              options={STATUS_FILTERS}
            />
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

      <div key={viewKey} className="scroll-edge-mask flex-1 overflow-y-auto px-8 pb-28">
        <div className="scroll-edge-fade-top" aria-hidden="true" />
        <div className="mx-auto max-w-[1040px] pt-5">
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

          {roots.size > 0 && (
            <div className="apple-grouped-list divide-y" style={{ borderColor: 'var(--canvas-hairline)' }}>
              {Array.from(roots.values(), (root) => (
                <RootTaskRow
                  key={root.taskId}
                  root={root}
                  isCollapsed={Boolean(collapsed[root.taskId])}
                  selectedTaskId={selectedTaskId}
                  onToggleCollapse={() =>
                    setCollapsed((prev) => ({ ...prev, [root.taskId]: !prev[root.taskId] }))
                  }
                  onSelectTask={openTaskDrawer}
                />
              ))}
            </div>
          )}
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
    <div style={{ borderColor: 'var(--canvas-hairline)' }}>
      <div
        className="flex items-center gap-2 px-4 py-3.5 transition-colors hover:bg-[var(--canvas-row-hover)]"
        style={{ backgroundColor: isSelected ? 'var(--canvas-row-selected)' : 'transparent' }}
      >
        <button
          type="button"
          onClick={onToggleCollapse}
          disabled={children.length === 0}
          aria-label={isCollapsed ? '展开子任务' : '折叠子任务'}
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
              <span className="truncate text-[14px] font-semibold">{root.title}</span>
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
          className="border-t pl-12 pr-4 divide-y"
          style={{
            borderColor: 'var(--canvas-hairline)',
            backgroundColor: 'var(--canvas-surface-grouped)',
          }}
        >
          {children.map((child) => {
            const childSelected = selectedTaskId === child.taskId;
            return (
              <button
                key={child.taskId}
                type="button"
                onClick={() => onSelectTask(child.taskId)}
                className="flex w-full items-center justify-between gap-3 py-2.5 px-2.5 text-left text-[12.5px] transition-colors hover:bg-[var(--canvas-row-hover)] cursor-pointer"
                style={{
                  borderColor: 'var(--canvas-hairline)',
                  backgroundColor: childSelected ? 'var(--canvas-row-selected)' : 'transparent',
                }}
              >
                <div className="min-w-0 flex items-center gap-2.5">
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
