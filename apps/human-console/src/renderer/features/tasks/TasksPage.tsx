import { WorkspaceHeader } from '../../components/workbench/WorkspaceHeader';
import React, { useId, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { AgentFace } from '../../components/status/AgentFace';
import { Columns3, ListTree, CheckCircle2, ChevronDown, ChevronRight, Circle, Clock3, ListFilter, PencilLine, RefreshCw, Users, XCircle } from 'lucide-react';
import type { TaskStatus, TaskTreeItem } from '../../contracts/api';
import { formatUtcTime } from '../../contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { useTranslation } from '../../i18n/react';
import { useUiStore } from '../../stores/ui-preferences';
import { GlassButton, SegmentedControl } from '../../components/glass';
import {
  DeliveryStageBadge,
  FailClosedBanner,
  TaskStatusBadge,
} from '../../components/status/StatusBadges';

const STATUS_FILTER_IDS: (TaskStatus | 'all')[] = [
  'all',
  'assigned',
  'pending_review',
  'revision_requested',
  'accepted',
  'cancelled',
];

const laneIcons = {
  assigned: Users, pending_review: Clock3, revision_requested: PencilLine, accepted: CheckCircle2, cancelled: XCircle,
};

function visibleChildCount(task: TaskTreeItem) {
  const counts = task.childCounts;
  return task.status === 'cancelled' ? counts.total
    : counts.total - counts.cancelledPendingCleanup - counts.cancelledSettled;
}

function BoardCard({ tenantId, task, selected, onOpen }: {
  tenantId: string; task: TaskTreeItem; selected: string | null; onOpen: (taskId: string) => void;
}) {
  const { t } = useTranslation('tasks');
  const children = task.children ?? [];
  return <article className="board-card" data-selected={task.taskId === selected || undefined}>
    <button className="board-main" type="button" onClick={() => onOpen(task.taskId)}>
      <strong>{task.title}</strong>
      {task.held ? (
        <TaskStatusBadge labelOnly status={task.status} held />
      ) : task.deliveryStage && task.deliveryStage !== 'in_execution' && task.status !== 'cancelled' ? (
        <DeliveryStageBadge labelOnly stage={task.deliveryStage} receipt={task.deliveryReceipt} />
      ) : null}
    </button>
    {children.length > 0 && <div className="board-subtasks">
      {children.slice(0, 2).map(child => {
        const Icon = child.status === 'accepted' ? CheckCircle2 : child.status === 'cancelled' ? XCircle : Circle;
        return <button type="button" key={child.taskId} onClick={() => onOpen(child.taskId)}
          data-selected={child.taskId === selected || undefined} title={child.title}>
          <Icon size={13} className="shrink-0" /><span className="truncate">{child.title}</span>
        </button>;
      })}
      {visibleChildCount(task) > 2 && <button type="button" onClick={() => onOpen(task.taskId)}>{t('viewAllSubtasks', { count: visibleChildCount(task) })}</button>}
    </div>}
    <button type="button" className="board-meta" onClick={() => onOpen(task.taskId)} aria-label={t('viewDetailAria', { title: task.title })}>
      {task.assignee.kind === 'agent' && (
        <AgentFace tenantId={tenantId} role={task.assignee.role} employeeId={task.assignee.employeeId} size={22} />
      )}
      <span className="min-w-0 flex-1 truncate" title={task.assignee.displayName}>{task.assignee.displayName}</span>
      {task.dueAt && <time dateTime={task.dueAt}>{t('due', { time: formatUtcTime(task.dueAt) })}</time>}
    </button>
  </article>;
}

export const TasksPage: React.FC<{ tenantId: string }> = ({ tenantId }) =>
  <CompanyTasks key={tenantId} tenantId={tenantId} />;

const CompanyTasks: React.FC<{ tenantId: string }> = ({ tenantId }) => {
  const { t } = useTranslation('tasks');
  const { client, getTenantSignal } = useAppRuntime();
  const openTaskDrawer = useUiStore((s) => s.openTaskDrawer);
  const selectedTaskId = useUiStore((s) => s.selectedTaskId);

  const [filter, setFilter] = useState<{ status: TaskStatus | 'all'; visit: number }>({ status: 'all', visit: 0 });
  const [query, setQuery] = useState('');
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

  // Filter after pagination so a page of cancelled roots still exposes Load more.
  const rows = Array.from(roots.values())
    .filter(root => statusFilter !== 'all' || root.status !== 'cancelled')
    .map(root => {
      if (statusFilter === 'cancelled' || !root.children?.some(child => child.status === 'cancelled')) return root;
      return { ...root, children: root.children.filter(child => child.status !== 'cancelled') };
    });

  const keyword = query.trim().toLowerCase();
  const matches = (task: TaskTreeItem) =>
    [task.title, task.taskId, task.assignee.displayName, task.reviewer.displayName].some(v => v.toLowerCase().includes(keyword));
  const visible = rows.filter(root => !keyword || matches(root) || root.children?.some(matches));

  const selectStatus = (status: TaskStatus | 'all') =>
    setFilter(current => status === current.status ? current : { status, visit: current.visit + 1 });

  return (
    <div className="workspace-page task-view flex h-full flex-col min-h-0">
      <WorkspaceHeader title={t('title')} query={query} onSearch={setQuery} actions={
        <>
            <label className="board-filter" title={t('filterTitle')}>
              <ListFilter size={16} aria-hidden="true" />
              <select id="task-status-filter" aria-label={t('statusLabel')} value={statusFilter}
                onChange={event => selectStatus(event.target.value as TaskStatus | 'all')}>
                {STATUS_FILTER_IDS.map((id) => <option key={id} value={id}>{t(`filters.${id}`)}</option>)}
              </select>
            </label>
            <GlassButton
              variant="glass"
              size="icon"
              disabled={tasksQuery.isFetching}
              onClick={() => void tasksQuery.refetch()}
              aria-label={t('refreshLabel')}
              title={t('refreshTitle')}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${tasksQuery.isFetching ? 'animate-spin' : ''}`}
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </GlassButton>
          </>
        }
      >
            <SegmentedControl
              ariaLabel={t('viewLabel')}
              size="sm"
              value={layout}
              onChange={setLayout}
              options={[{ id: 'board', icon: Columns3, label: t('layoutBoard') }, { id: 'tree', icon: ListTree, label: t('layoutTree') }]}
            />
      </WorkspaceHeader>

      <div className="flex-1 overflow-auto px-[var(--work-inset)] pb-[var(--work-inset)]">
        <div className="flex min-h-full flex-col">
          {tasksQuery.isError && !tasksQuery.isFetchNextPageError && (
            <FailClosedBanner
              title={t(tasksQuery.data ? 'refreshFailed' : 'listUnavailable')}
              error={{
                code: 'HOST_UNAVAILABLE',
                message: tasksQuery.error instanceof Error ? tasksQuery.error.message : t('readFailed'),
              }}
              onRetry={() => void tasksQuery.refetch()}
            />
          )}

          {tasksQuery.isLoading && (
            <div className="py-14 text-center text-[13px]" style={{ color: 'var(--text-tertiary)' }}>
              {t('loading')}
            </div>
          )}

          {!tasksQuery.isLoading && !tasksQuery.isError && visible.length === 0 && !tasksQuery.hasNextPage && (
            <div
              className="apple-grouped-list-subtle px-6 py-12 text-center text-[13px]"
              style={{ color: 'var(--text-secondary)' }}
            >
              {t('empty')}
            </div>
          )}

          {visible.length > 0 && (layout === 'tree' ? (
            <div className="task-tree">
              <table aria-label={t('layoutTree')}>
                <thead>
                  <tr>
                    <th scope="col">{t('tree.task')}</th>
                    <th scope="col">{t('tree.status')}</th>
                    <th scope="col">{t('tree.assignee')}</th>
                    <th scope="col">{t('tree.reviewer')}</th>
                    <th scope="col">{t('tree.updated')}</th>
                  </tr>
                </thead>
                {visible.map(root => {
                  const isCollapsed = collapsed[root.taskId] ?? (!keyword && (root.status === 'accepted' || root.status === 'cancelled'));
                  const children = root.children ?? [];
                  return (
                    <tbody key={root.taskId}>
                      <TreeRow tenantId={tenantId}
                        task={root}
                        selected={selectedTaskId === root.taskId}
                        onOpen={openTaskDrawer}
                        expanded={children.length ? !isCollapsed : undefined}
                        onToggle={() => setCollapsed(prev => ({ ...prev, [root.taskId]: !isCollapsed }))}
                      />
                      {!isCollapsed && children.map(child => (
                        <TreeRow tenantId={tenantId} key={child.taskId} task={child} selected={selectedTaskId === child.taskId} onOpen={openTaskDrawer} />
                      ))}
                    </tbody>
                  );
                })}
              </table>
            </div>
          ) : (
            <div className="task-board">
              {STATUS_FILTER_IDS.map((id) => {
                if (id === 'all' || (statusFilter === 'all' ? id === 'cancelled' : statusFilter !== id)) return null;
                const label = t(`filters.${id}`);
                const cards = visible.filter(task => task.status === id);
                const Icon = laneIcons[id];
                return <section key={id} className="task-lane" aria-label={label}>
                  <div className="lane-label">
                    <Icon size={17} strokeWidth={1.65} />
                    <h2>{label}</h2>
                    <span title={t('loadedCountTitle')}>{cards.length}{tasksQuery.hasNextPage && '+'}</span>
                  </div>
                  <div className="lane-cards">
                    {cards.map(task => <BoardCard key={task.taskId} tenantId={tenantId} task={task} selected={selectedTaskId} onOpen={openTaskDrawer} />)}
                  </div>
                </section>;
              })}
            </div>
          ))}
          {tasksQuery.hasNextPage && (
            <div className="mt-3 flex flex-col items-center gap-2">
              {tasksQuery.isFetchNextPageError && (
                <p role="alert" className="text-[13px]">{t('loadMoreError')}</p>
              )}
              <GlassButton variant="ghost" size="sm" disabled={tasksQuery.isFetching}
                onClick={() => void tasksQuery.fetchNextPage({ cancelRefetch: false })}>
                {t(tasksQuery.isFetchingNextPage ? 'loadingMore' :
                  tasksQuery.isFetchNextPageError ? 'retryLoadMore' : 'loadMore')}
              </GlassButton>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

function TreeRow({ tenantId, task, selected, onOpen, expanded, onToggle }: {
  tenantId: string;
  task: TaskTreeItem;
  selected: boolean;
  onOpen: (id: string) => void;
  expanded?: boolean;
  onToggle?: () => void;
}) {
  const { t } = useTranslation('tasks');
  const counts = task.childCounts;
  const total = visibleChildCount(task);
  const ToggleIcon = expanded ? ChevronDown : ChevronRight;
  const showDelivery = task.deliveryStage && !task.held && task.status !== 'cancelled' &&
    (task.status === 'accepted' || task.status === 'assigned' || task.deliveryStage !== 'in_execution');

  return (
    <tr data-selected={selected || undefined} onClick={() => onOpen(task.taskId)}>
      <th scope="row">
        <div className="tree-title">
          {expanded !== undefined && (
            <button
              className="tree-toggle"
              type="button"
              aria-expanded={expanded}
              aria-label={`${t(expanded ? 'collapseSubtasks' : 'expandSubtasks')} ${task.title}`}
              onClick={event => { event.stopPropagation(); onToggle?.(); }}
            >
              <ToggleIcon size={15} aria-hidden="true" />
            </button>
          )}
          <button type="button" className="tree-open" title={task.title}>
            {task.title}
          </button>
          {task.level === 'root' && total > 0 && (
            <span className="tree-progress">{t('tree.progress', { accepted: counts.accepted, total })}</span>
          )}
        </div>
      </th>
      <td>
        {showDelivery && task.deliveryStage ? (
          <DeliveryStageBadge labelOnly stage={task.deliveryStage} receipt={task.deliveryReceipt} />
        ) : (
          <TaskStatusBadge labelOnly status={task.status} held={task.held} cleanupStatus={task.cancellationCleanupStatus} />
        )}
      </td>
      <td title={task.assignee.displayName}><span className="flex items-center gap-2">
        {task.assignee.kind === 'agent' && <AgentFace tenantId={tenantId} role={task.assignee.role} employeeId={task.assignee.employeeId} size={23} />}
        <span className="truncate">{task.assignee.displayName}</span>
      </span></td>
      <td title={task.reviewer.displayName}><span className="flex items-center gap-2">
        {task.reviewer.kind === 'agent' && <AgentFace tenantId={tenantId} role={task.reviewer.role} employeeId={task.reviewer.employeeId} size={23} />}
        <span className="truncate">{task.reviewer.displayName}</span>
      </span></td>
      <td><time dateTime={task.updatedAt}>{formatUtcTime(task.updatedAt)}</time></td>
    </tr>
  );
}
