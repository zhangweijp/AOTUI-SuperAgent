import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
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

export const TasksPage: React.FC<{ tenantId: string }> = ({ tenantId }) => {
  const { client, getTenantSignal } = useAppRuntime();
  const openTaskDrawer = useUiStore((s) => s.openTaskDrawer);
  const selectedTaskId = useUiStore((s) => s.selectedTaskId);

  const [statusFilter, setStatusFilter] = useState<TaskStatus | 'all'>('all');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const tasksQuery = useQuery({
    queryKey: tenantQueryKey(tenantId, 'tasks', statusFilter),
    enabled: Boolean(client && tenantId),
    queryFn: ({ signal }) =>
      client!.listTaskTree(
        tenantId,
        {
          status: statusFilter === 'all' ? undefined : statusFilter,
          rootOnly: true,
          limit: 100,
        },
        { signal: signal ?? getTenantSignal() },
      ),
  });

  const roots = tasksQuery.data?.items ?? [];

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
              onChange={setStatusFilter}
              options={STATUS_FILTERS}
            />
            <GlassButton
              variant="glass"
              size="icon"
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

      <div className="scroll-edge-mask flex-1 overflow-y-auto px-8 pb-28">
        <div className="scroll-edge-fade-top" aria-hidden="true" />
        <div className="mx-auto max-w-[1040px] pt-5">
          {tasksQuery.isError && (
            <FailClosedBanner
              title="任务列表不可用"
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

          {!tasksQuery.isLoading && !tasksQuery.isError && roots.length === 0 && (
            <div
              className="apple-grouped-list-subtle px-6 py-12 text-center text-[13px]"
              style={{ color: 'var(--text-secondary)' }}
            >
              当前筛选条件下暂无任务记录。
            </div>
          )}

          {roots.length > 0 && (
            <div className="apple-grouped-list divide-y" style={{ borderColor: 'var(--canvas-hairline)' }}>
              {roots.map((root) => (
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
