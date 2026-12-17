import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { tenantQueryKey } from '../../context/AppRuntimeContext';
import type { ChiefMessageItem, CursorPage } from '../../contracts/api';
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

function render(items?: ChiefMessageItem[], hasMore = false, tenantId = 'first', agentName?: string) {
  const client = new QueryClient();
  if (items) {
    client.setQueryData<CursorPage<ChiefMessageItem>>(tenantQueryKey(tenantId, 'chief_messages'), {
      items, hasMore, nextCursor: hasMore ? 'older' : null, asOf: welcome.createdAt,
    });
  }
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(ChiefConversationPanel, { tenantId, variant: 'full', agentName })));
}

it('offers editable prompts for confirmed empty or greeting-only histories', () => {
  expect(render()).not.toContain('首次对话引导');
  expect(render([])).toContain('首次对话引导');
  expect(render([welcome])).toContain('你想先完成什么？');
  expect(render([welcome], true)).not.toContain('首次对话引导');
  expect(render([{ ...welcome, seq: 4 }])).not.toContain('首次对话引导');
  expect(render([{ ...welcome, sender: { kind: 'human_owner', displayName: '我' } }]))
    .not.toContain('首次对话引导');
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
  const starters = html.match(/<section aria-label="首次对话引导".*?<\/section>/s)?.[0];
  expect(starters?.match(/<button [^>]* disabled=""/g)).toHaveLength(3);
  expect(html.match(/<button type="submit"[^>]*>/)?.[0]).not.toContain(' disabled=""');
});

it('keeps the first exchange focused on SuperAgent until there is collaboration to show', () => {
  const first = { ...welcome, sender: { kind: 'human_owner' as const, displayName: '我' } };
  const page = render([first, { ...welcome, seq: 2, messageId: 'reply', content: '你好' }]);
  expect(page).toContain('SuperAgent');
  expect(page).not.toContain('公司负责人');
  expect(page).not.toContain('协作团队脉搏');
  expect(page).not.toContain('首次对话引导');
});

it('shows a live task in the thread and the details rail without inventing a delivery', () => {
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
  expect(page).toContain('关联目标与交付');
  expect(page).toContain('收起协作台');
  expect(page).not.toContain('更多对话操作');
  expect(page).not.toContain('正式成果已交付');
  expect(page).not.toContain('授权有效');
});

it('shows the SuperAgent nickname in its new chat and greeting', () => {
  expect(render([], false, 'new', '星河')).toContain('与星河对话');
  expect(render([welcome], false, 'new', '星河')).toContain('星河');
});
