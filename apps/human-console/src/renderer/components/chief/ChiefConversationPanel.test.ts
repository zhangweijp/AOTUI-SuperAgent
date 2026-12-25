import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { tenantQueryKey } from '../../context/AppRuntimeContext';
import type { AgentActivitySummary, ChiefMessageItem, CursorPage } from '../../contracts/api';
import { ChiefConversationPanel } from './ChiefConversationPanel';

vi.mock('../../context/AppRuntimeContext', async (original) => ({
  ...await original<typeof import('../../context/AppRuntimeContext')>(),
  useAppRuntime: () => ({ client: {} }),
}));

// Server rendering reads Zustand's initial snapshot. Only the second company has a draft.
vi.mock('../../stores/ui-preferences', async (original) => {
  const { useUiStore } = await original<typeof import('../../stores/ui-preferences')>();
  const state = { ...useUiStore.getInitialState(), chiefDraftTextByTenant: { second: '已写了一半的需求' } };
  return { useUiStore: (select: (value: typeof state) => unknown) => select(state) };
});

const welcome: ChiefMessageItem = {
  messageId: 'welcome', conversationId: 'dm', seq: 1,
  sender: { kind: 'agent', displayName: '林安' },
  content: '团队已就绪', linkedRootTasks: [], createdAt: '2026-12-16T00:00:00Z',
};

function render(
  items?: ChiefMessageItem[],
  hasMore = false,
  tenantId = 'first',
  agentName?: string,
  chiefActivity?: AgentActivitySummary | null,
) {
  const client = new QueryClient();
  if (items) {
    client.setQueryData<CursorPage<ChiefMessageItem>>(tenantQueryKey(tenantId, 'chief_messages'), {
      items, hasMore, nextCursor: hasMore ? 'older' : null, asOf: welcome.createdAt,
    });
  }
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(ChiefConversationPanel, { tenantId, variant: 'full', agentName, chiefActivity })));
}

it('keeps empty and greeting-only conversations free of prompt suggestions', () => {
  for (const html of [render([]), render([welcome])]) {
    expect(html).not.toMatch(/首次对话引导|你想先完成什么|整理本周工作|梳理项目思路|准备访谈提纲/);
    expect(html).toContain('SuperAgent 形象与状态');
    expect(html).toContain('发送消息给 SuperAgent');
  }
  expect(render([welcome])).toContain(welcome.content);
});

it('keeps historical excerpts readable without providing a quote action', () => {
  const page = render([{
    ...welcome, sender: { kind: 'human_owner', displayName: '我' }, content: '请核对这条记录',
    quotedContext: {
      sourceKind: 'audit_message', sourceLabel: '过往记录', excerpt: '已发送的摘录',
      capturedAt: welcome.createdAt, accessGrantCreated: false,
    },
  }]);
  expect(page).toContain('已发送的摘录');
  expect(page).not.toMatch(/引用给 Chief|移除引用草稿/);
});

it('shows dispatch receipts without inferring that an earlier message is awaiting a reply', () => {
  const owner = { ...welcome, sender: { kind: 'human_owner' as const, displayName: '我' } };
  const html = render([
    { ...owner, messageId: 'first', content: '第一条', dispatchState: 'host_accepted' },
    { ...owner, messageId: 'next', seq: 2, content: '第二条', dispatchState: 'handoff_completed' },
    { ...welcome, seq: 3, content: '两条都看到了' },
  ]);
  expect(html).toContain('已受理');
  expect(html).toContain('已送达');
  expect(html).not.toContain('等待回复');
});

it('protects an existing custom draft without disabling its send button', () => {
  const html = render([], false, 'second');
  expect(html).toContain('已写了一半的需求</textarea>');
  expect(html.match(/<button type="submit"[^>]*>/)?.[0]).not.toContain(' disabled=""');
});

it('keeps the first exchange showing the merged SuperAgent rail without top switcher', () => {
  const first = { ...welcome, sender: { kind: 'human_owner' as const, displayName: '我' } };
  const page = render([first, { ...welcome, seq: 2, messageId: 'reply', content: '你好' }]);
  expect(page).toContain('SuperAgent');
  expect(page).toContain('agent-profile-stage');
  expect(page).toContain('agent-stage-name-btn');
  expect(page).toContain('当前任务');
  expect(page).toContain('最近的活动记录');
  expect(page).toContain('查看完整活动记录');
  expect(page).not.toContain('右侧栏视图切换');
  expect(page).not.toContain('正在进行中的任务');
  expect(page).not.toContain('展示形象');
  expect(page).not.toContain('Profile');
  expect(page).not.toContain('协作团队脉搏');
  expect(page).not.toContain('首次对话引导');
});

it('shows a live task in the thread and the merged 当前任务 rail card without inventing a delivery', () => {
  const page = render([{ ...welcome, linkedRootTasks: [{
    rootTaskId: 'q4', title: '核对单据', status: 'assigned', assigneeId: 'assignee', assigneeName: '陈明',
    cancellationCleanupStatus: null, deliveryStage: 'in_execution', deliveryReceipt: null,
    updatedAt: welcome.createdAt, childCounts: {
      total: 3, accepted: 1, assigned: 2, pendingReview: 0, revisionRequested: 0,
      cancelledPendingCleanup: 0, cancelledSettled: 0,
    },
  }] }]);
  expect(page).toContain('查看完整证据链');
  expect(page).toContain('子任务已验收 1 / 3');
  expect(page).toContain('核对单据');
  expect(page).toContain('进行中');
  expect(page).toContain('待办');
  expect(page).not.toContain('当前任务 (1)');
  expect(page).not.toContain('Profile');
  expect(page).toContain('收起协作台');
  expect(page).not.toContain('更多对话操作');
  expect(page).not.toContain('正式成果已交付');
  expect(page).not.toContain('授权有效');
});

it('shows the SuperAgent nickname in its new chat and greeting', () => {
  expect(render([], false, 'new', '星河')).toContain('与星河对话');
  expect(render([welcome], false, 'new', '星河')).toContain('星河');
});

it('renders unified 在线 light-green pill and task scope switcher with full-list link', () => {
  const activity: AgentActivitySummary = {
    employeeId: 'emp-chief',
    agentId: 'agent-chief',
    displayName: '林安',
    role: 'chief',
    employmentStatus: 'active',
    hostStatus: { primary: 'Resident', substate: 'HotIdle' },
    blockingReason: 'none',
    pendingAttentionCount: 0,
    associatedTasks: [
      {
        taskId: 't-del',
        title: '分配出去的调研任务',
        relation: 'reviewer',
        status: 'assigned',
        cancellationCleanupStatus: null,
      },
      {
        taskId: 't-self',
        title: '自己要完成的汇总任务',
        relation: 'assignee',
        status: 'assigned',
        cancellationCleanupStatus: null,
      },
    ],
    asOf: welcome.createdAt,
  };
  const html = render(
    [{ ...welcome, sender: { kind: 'human_owner', displayName: '我' } }, { ...welcome, seq: 2, messageId: 'reply' }],
    false,
    'first',
    undefined,
    activity,
  );
  expect(html).toContain('在线');
  expect(html).not.toContain('在线待命');
  expect(html).toContain('var(--state-success-bg)');
  expect(html).not.toContain('热驻留');
  expect(html).toContain('进行中');
  expect(html).toContain('待办');
  expect(html).not.toContain('已分配 (1)');
  expect(html).not.toContain('待完成 (1)');
  expect(html).toContain('分配出去的调研任务');
  expect(html).toContain('查看完整任务列表');
  expect(html).not.toContain('agent-rail-expand-btn');

  const withCancelled = render(
    [
      {
        ...welcome,
        linkedRootTasks: [{
          rootTaskId: 'c1',
          title: '隐藏的取消根任务',
          status: 'cancelled',
          assigneeId: 'a1',
          assigneeName: '陈明',
          cancellationCleanupStatus: 'cleanup_pending',
          deliveryStage: 'cleanup_pending',
          deliveryReceipt: null,
          updatedAt: welcome.createdAt,
          childCounts: { total: 0, assigned: 0, pendingReview: 0, revisionRequested: 0, accepted: 0, cancelledPendingCleanup: 0, cancelledSettled: 0 },
        }],
      },
    ],
    false,
    'first',
    undefined,
    {
      ...activity,
      associatedTasks: [
        ...activity.associatedTasks,
        { taskId: 'c2', title: '隐藏的取消关联任务', relation: 'cleanup_actor', status: 'cancelled', cancellationCleanupStatus: 'cleanup_pending' },
      ],
    },
  );
  const rail = withCancelled.slice(withCancelled.indexOf('<aside class="conversation-rail'));
  expect(rail).not.toContain('隐藏的取消关联任务');
  expect(rail).not.toContain('隐藏的取消根任务');
  expect(rail).not.toContain('当前任务 (1)');
});

it('caps each 当前任务 group at 3 visible items and renders a +n expand button', () => {
  const activity: AgentActivitySummary = {
    employeeId: 'emp-chief',
    agentId: 'agent-chief',
    displayName: '林安',
    role: 'chief',
    employmentStatus: 'active',
    hostStatus: { primary: 'Resident', substate: 'HotIdle' },
    blockingReason: 'none',
    pendingAttentionCount: 0,
    associatedTasks: [1, 2, 3, 4, 5].map((n) => ({
      taskId: `t-${n}`,
      title: `进行中任务-${n}`,
      relation: 'reviewer' as const,
      status: 'assigned' as const,
      cancellationCleanupStatus: null,
    })),
    asOf: welcome.createdAt,
  };
  const html = render(
    [{ ...welcome, sender: { kind: 'human_owner', displayName: '我' } }, { ...welcome, seq: 2, messageId: 'reply' }],
    false,
    'first',
    undefined,
    activity,
  );
  expect(html).toContain('进行中任务-1');
  expect(html).toContain('进行中任务-2');
  expect(html).toContain('进行中任务-3');
  expect(html).not.toContain('进行中任务-4');
  expect(html).not.toContain('进行中任务-5');
  expect(html).toContain('>+2<');
});

it('offers the same file picker on welcome and existing conversations and renders sent files', () => {
  const message = { ...welcome, sender: { kind: 'human_owner' as const, displayName: '我' },
    content: '', attachments: [{name: '市场调研.csv',bytes: 2048}] };
  for (const html of [render([]),render([message])]) {
    expect(html).toContain('aria-label="添加文件"');
    expect(html).toContain('type="file"');
    expect(html).not.toContain('团队协作');
  }
  expect(render([message])).toContain('市场调研.csv');
  expect(render([message])).toContain('2.0KB');
});
