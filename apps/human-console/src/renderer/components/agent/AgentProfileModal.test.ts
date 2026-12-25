import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { tenantQueryKey } from '../../context/AppRuntimeContext';
import type {
  EmployeeActivitiesResponse,
  EmployeeInspectorResponse,
  EmployeeScheduleResponse,
  GovernanceAgentHostState,
  GovernanceHostSnapshot,
} from '../../contracts/api';
import { AgentProfileModalBody, AgentProfilePanel, type AgentProfileTab } from './AgentProfileModal';
import { BlockingReasonBadge, HostStatusBadge } from '../status/StatusBadges';
import {
  applyControlReceipt,
  canRestartAgent,
  canTogglePower,
  deriveAgentPanelStatus,
  formatReadableToolName,
} from './agent-status';

vi.mock('../../context/AppRuntimeContext', async (original) => ({
  ...await original<typeof import('../../context/AppRuntimeContext')>(),
  useAppRuntime: () => ({ client: {}, getTenantSignal: () => new AbortController().signal }),
}));

const now = '2026-12-21T09:00:00.000Z';

const baseHostAgent: GovernanceAgentHostState = {
  employeeId: 'emp-chief',
  agentId: 'agent-chief',
  displayName: '林安',
  role: 'chief',
  activity: {
    employeeId: 'emp-chief',
    agentId: 'agent-chief',
    displayName: '林安',
    role: 'chief',
    employmentStatus: 'active',
    hostStatus: { primary: 'Dormant' },
    blockingReason: 'none',
    pendingAttentionCount: 0,
    associatedTasks: [],
    asOf: now,
  },
  operationalControl: {
    paused: false,
    pauseReason: null,
    controlRevision: 3,
    recoveryBlocked: false,
    recoveryBlockReason: null,
    revocationConverging: false,
  },
  appGrants: [
    {
      installationId: 'office',
      appDefinitionId: 'office',
      appName: 'Office',
      grantId: 'g-office',
      status: 'active',
      installationEnabled: true,
      updatedAt: now,
    },
  ],
  lastCloseReport: null,
  pendingAttentionCount: 0,
};

function renderModal(tab: AgentProfileTab, agentOverride?: Partial<GovernanceAgentHostState>) {
  const client = new QueryClient();
  const hostAgent: GovernanceAgentHostState = { ...baseHostAgent, ...agentOverride };
  client.setQueryData<GovernanceHostSnapshot>(tenantQueryKey('t1', 'governance_host'), {
    hostOnline: true,
    hostEpoch: 1,
    storageHealth: 'healthy',
    capacity: null,
    agents: [hostAgent],
    asOf: now,
  });
  client.setQueryData<EmployeeInspectorResponse>(
    tenantQueryKey('t1', 'organization', 'employee', 'emp-chief'),
    {
      profile: {
        employeeId: 'emp-chief',
        agentId: 'agent-chief',
        displayName: '林安',
        role: 'chief',
        departmentId: null,
        departmentName: null,
        employmentStatus: 'active',
        modelProfile: {
          profileId: 'p1',
          label: 'Fixture',
          providerId: 'compatible',
          modelId: 'gpt-test',
          baseURL: 'http://127.0.0.1/v1',
          status: 'valid',
          updatedAt: now,
        },
        activity: hostAgent.activity,
        createdAt: now,
      },
      tasks: { asAssignee: [], asReviewer: [], cleanupResponsibilities: [] },
      recentConversations: [],
      asOf: now,
    },
  );
  client.setQueryData<{ pages: EmployeeActivitiesResponse[]; pageParams: Array<string | undefined> }>(
    tenantQueryKey('t1', 'agent_activities', 'emp-chief'),
    {
      pages: [{
        employeeId: 'emp-chief',
        agentId: 'agent-chief',
        hasMore: false,
        nextCursor: null,
        asOf: now,
        items: [
          {
            id: 'op:1',
            kind: 'tool_call',
            requestId: 'r1',
            operationId: '1',
            toolCallId: 'c1',
            toolName: 'office-Home-search',
            installationId: 'office',
            status: 'succeeded',
            argsPreview: '{"query":"Sofia"}',
            resultPreview: '{"items":[]}',
            errorCode: null,
            truncated: false,
            redacted: false,
            createdAt: now,
            updatedAt: now,
          },
          {
            id: 'msg:2',
            kind: 'agent_message',
            requestId: 'r2',
            finishReason: 'stop',
            status: 'accepted',
            modelProfileId: 'p1',
            modelLabel: 'gpt-test',
            text: null,
            truncated: false,
            redacted: true,
            createdAt: now,
          },
        ],
      }],
      pageParams: [undefined],
    },
  );
  client.setQueryData<EmployeeScheduleResponse>(
    tenantQueryKey('t1', 'organization', 'schedule', 'emp-chief'),
    {
      employeeId: 'emp-chief',
      calendarEnabled: true,
      reminders: [
        {
          reminderId: 'rem-1',
          status: 'due',
          revision: 1,
          triggerAt: now,
          note: 'Review the company’s recent delegated work.',
          isDailyReview: true,
          linkedTaskId: null,
          linkedTaskTitle: null,
        },
      ],
      taskDeadlines: [],
      asOf: now,
    },
  );
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(AgentProfileModalBody, {
        tenantId: 't1',
        employeeId: 'emp-chief',
        initialTab: tab,
        onClose: () => {},
      }),
    ),
  );
}

describe('agent-status helpers', () => {
  it('uses five labels and never exposes the lifecycle transition as a sixth status', () => {
    const a = baseHostAgent.activity;
    const closing = { ...a, hostStatus: { primary: 'Closing' } as const };
    const blocked = { ...a, hostStatus: { primary: 'ResourceBlocked' } as const };
    expect(deriveAgentPanelStatus(a)).toMatchObject({ label: '在线', catState: 'idle', tone: 'success' });
    expect(deriveAgentPanelStatus({ ...a, hostStatus: { primary: 'Resident', substate: 'HotIdle' } }))
      .toMatchObject({ label: '在线', pulse: false });
    expect(deriveAgentPanelStatus({ ...a, hostStatus: { primary: 'Resident', substate: 'Running' } }))
      .toMatchObject({ label: '工作中', pulse: true, catState: 'working' });
    expect(deriveAgentPanelStatus(closing, true)).toMatchObject({ label: '已停止', catState: 'sleeping' });
    expect(deriveAgentPanelStatus(closing, false, { restarting: true })).toMatchObject({ label: '在线', pulse: false });
    expect(deriveAgentPanelStatus({ ...closing, queuedForWork: true })).toMatchObject({ label: '排队中', catState: 'idle' });
    expect(deriveAgentPanelStatus(a, false, { pendingRecoveryCount: 1 }))
      .toMatchObject({ label: '遇到错误', warning: '有操作结果待核实' });
    expect(deriveAgentPanelStatus(blocked, false, { restarting: true }))
      .toMatchObject({ tone: 'danger', label: '遇到错误', catState: 'error', pulse: false });
    expect(deriveAgentPanelStatus(blocked, true))
      .toMatchObject({ label: '已停止', catState: 'sleeping', warning: '运行环境需要处理' });
    expect(deriveAgentPanelStatus({ ...a, blockingReason: 'app_unavailable_retrying', nextRetryAt: now }).label).toBe('排队中');
    expect(deriveAgentPanelStatus({ ...a, blockingReason: 'app_unavailable_retrying', nextRetryAt: null }).label).toBe('遇到错误');
    expect(formatReadableToolName('office-Home-create_task')).toEqual({ app: 'office', label: 'Home.create_task' });
  });

  it('refreshes the launcher when governance received the same revision first, and ignores older receipts', () => {
    const cache = new QueryClient();
    const key = tenantQueryKey('t1', 'governance_host');
    const launcher = ['system', 'bootstrap-status'];
    cache.setQueryData(key, { agents: [baseHostAgent] });
    cache.setQueryData(launcher, {});
    applyControlReceipt(cache, 't1', baseHostAgent);
    expect(cache.getQueryState(launcher)?.isInvalidated).toBe(true);

    cache.setQueryData(launcher, {});
    applyControlReceipt(cache, 't1', {
      ...baseHostAgent,
      operationalControl: { ...baseHostAgent.operationalControl, controlRevision: 2, paused: true },
    });
    expect(cache.getQueryState(launcher)?.isInvalidated).toBe(false);
    expect(cache.getQueryData(key)).toEqual({ agents: [baseHostAgent] });
  });

  it('guards power and restart actions across states per the Minimalist V1 button table', () => {
    expect(canTogglePower(baseHostAgent)).toMatchObject({ enabled: true, action: 'pause', label: '停止' });
    expect(canRestartAgent(baseHostAgent)).toMatchObject({ visible: true, enabled: true });

    const paused: GovernanceAgentHostState = {
      ...baseHostAgent,
      operationalControl: { ...baseHostAgent.operationalControl, paused: true },
    };
    expect(canTogglePower(paused)).toMatchObject({ enabled: true, action: 'resume', label: '启动' });
    expect(canRestartAgent(paused)).toMatchObject({ visible: false, enabled: false });

    const blocked: GovernanceAgentHostState = {
      ...baseHostAgent,
      operationalControl: { ...baseHostAgent.operationalControl, recoveryBlocked: true },
    };
    expect(canRestartAgent(blocked)).toMatchObject({ visible: true, enabled: false });

    const cutover: GovernanceAgentHostState = {
      ...baseHostAgent,
      operationalControl: { ...baseHostAgent.operationalControl, modelCutoverPending: true },
    };
    expect(canTogglePower(cutover).enabled).toBe(false);
    expect(canRestartAgent(cutover)).toMatchObject({ visible: true, enabled: false });

    const stopping: GovernanceAgentHostState = {
      ...baseHostAgent,
      operationalControl: { ...baseHostAgent.operationalControl, paused: true },
      activity: { ...baseHostAgent.activity, hostStatus: { primary: 'Closing' } },
    };
    expect(canTogglePower(stopping)).toMatchObject({ enabled: true, action: 'resume', label: '启动' });
    expect(canRestartAgent(stopping)).toMatchObject({ visible: false, enabled: false });

    const restarting: GovernanceAgentHostState = {
      ...baseHostAgent,
      operationalControl: { ...baseHostAgent.operationalControl, paused: false, restarting: true },
      activity: { ...baseHostAgent.activity, hostStatus: { primary: 'Closing' } },
    };
    expect(canTogglePower(restarting)).toMatchObject({ enabled: true, action: 'pause', label: '停止' });
    expect(canRestartAgent(restarting)).toMatchObject({ visible: false, enabled: false });

    const transportBlocked: GovernanceAgentHostState = {
      ...baseHostAgent,
      activity: {
        ...baseHostAgent.activity,
        blockingReason: 'provider_auth_or_config_error',
        blockingDetail: 'E_TRANSPORT_UNCERTAIN',
        nextRetryAt: null,
      },
    };
    expect(canTogglePower(transportBlocked)).toMatchObject({ enabled: true, action: 'resume', label: '恢复' });

    const resourceBlocked: GovernanceAgentHostState = {
      ...baseHostAgent,
      activity: {
        ...baseHostAgent.activity,
        blockingReason: 'resource_blocked',
      },
    };
    expect(canTogglePower(resourceBlocked)).toMatchObject({ enabled: true, action: 'resume', label: '恢复' });
  });
});

describe('AgentProfileModalBody', () => {
  it('renders all 5 tabs and activity entries without Chief or activity filter bar', () => {
    const html = renderModal('activity');
    for (const label of ['活动', '任务', '日程', 'Apps', '换装', '停止', '重启', '切换模型', 'gpt-test']) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain('Chief');
    expect(html).not.toContain('活动类型筛选');
    expect(html).toContain('Home.search');
    expect(html).toContain('原应用授权已变更，内容已隐藏');
  });

  it('renders schedule daily review badge and keeps Apps separated from built-in Calendar', () => {
    const scheduleHtml = renderModal('schedule');
    expect(scheduleHtml).toContain('每日组织复盘');
    expect(scheduleHtml).toContain('Review the company’s recent delegated work.');

    const appsHtml = renderModal('apps');
    expect(appsHtml).toContain('Office');
    expect(appsHtml).toContain('Calendar');
    expect(appsHtml).not.toContain('内置办公域能力');
  });

  it('shows upstream cost hint when resuming from E_TRANSPORT_UNCERTAIN', () => {
    const html = renderModal('activity', {
      operationalControl: { ...baseHostAgent.operationalControl, paused: false },
      activity: {
        ...baseHostAgent.activity,
        blockingReason: 'provider_auth_or_config_error',
        blockingDetail: 'E_TRANSPORT_UNCERTAIN',
        nextRetryAt: null,
      },
    });
    expect(html).toContain('恢复');
    expect(html).toContain('恢复后将重试中断的请求，可能产生上游费用。');
  });

  it('renders embedded CatWardrobe panel on wardrobe tab', () => {
    const html = renderModal('wardrobe');
    expect(html).toContain('品种');
    expect(html).toContain('套装');
    expect(html).toContain('颜色');
    expect(html).not.toMatch(/配饰|头饰|眼饰|服装改色/);
    expect(html).toContain('data-cat-renderer="wardrobe"');
    expect(html).not.toContain('公版');
    expect(html).not.toContain('母版');
    expect(html).toContain('随机摇猫');
    expect(html).toContain('保存');
    expect(html).not.toContain('原画');
  });

  it('hides cancelled tasks by default on tasks tab', () => {
    const client = new QueryClient();
    client.setQueryData<GovernanceHostSnapshot>(tenantQueryKey('t1', 'governance_host'), {
      hostOnline: true,
      hostEpoch: 1,
      storageHealth: 'healthy',
      capacity: null,
      agents: [baseHostAgent],
      asOf: now,
    });
    const cancelledTask = {
      taskId: 'task-cancelled',
      parentId: null,
      level: 'root' as const,
      title: '不应默认显示的已取消任务',
      departmentId: null,
      departmentName: null,
      assignee: { kind: 'agent' as const, employeeId: 'emp-chief', displayName: '林安', role: 'chief' as const, employmentStatus: 'active' as const },
      reviewer: { kind: 'human_owner' as const, displayName: '你' },
      status: 'cancelled' as const,
      currentReqVersion: 1,
      latestSubmissionId: null,
      revision: 2,
      dueAt: null,
      originMessageRef: null,
      internalOnly: false,
      cancellationCleanupStatus: 'cleanup_pending' as const,
      deliveryStage: 'cleanup_pending' as const,
      deliveryReceipt: null,
      childCounts: { total: 0, assigned: 0, pendingReview: 0, revisionRequested: 0, accepted: 0, cancelledPendingCleanup: 0, cancelledSettled: 0 },
      updatedAt: now,
    };
    client.setQueryData<EmployeeInspectorResponse>(
      tenantQueryKey('t1', 'organization', 'employee', 'emp-chief'),
      {
        profile: {
          employeeId: 'emp-chief',
          agentId: 'agent-chief',
          displayName: '林安',
          role: 'chief',
          departmentId: null,
          departmentName: null,
          employmentStatus: 'active',
          modelProfile: { profileId: 'p1', label: 'Fixture', providerId: 'compatible', modelId: 'gpt-test', baseURL: 'http://127.0.0.1/v1', status: 'valid', updatedAt: now },
          activity: baseHostAgent.activity,
          createdAt: now,
        },
        tasks: { asAssignee: [cancelledTask], asReviewer: [], cleanupResponsibilities: [cancelledTask] },
        recentConversations: [],
        asOf: now,
      },
    );
    const html = renderToStaticMarkup(
      createElement(QueryClientProvider, { client },
        createElement(AgentProfileModalBody, { tenantId: 't1', employeeId: 'emp-chief', initialTab: 'tasks', onClose: () => {} })),
    );
    expect(html).not.toContain('不应默认显示的已取消任务');
    expect(html).toContain('当前没有关联任务');
  });

  it('shows 4-view switcher on tasks tab and defaults to pending_review or in_progress', () => {
    const client = new QueryClient();
    client.setQueryData<GovernanceHostSnapshot>(tenantQueryKey('t1', 'governance_host'), {
      hostOnline: true,
      hostEpoch: 1,
      storageHealth: 'healthy',
      capacity: null,
      agents: [baseHostAgent],
      asOf: now,
    });
    const baseTask = {
      parentId: null,
      level: 'root' as const,
      departmentId: null,
      departmentName: null,
      currentReqVersion: 1,
      latestSubmissionId: null,
      revision: 1,
      dueAt: null,
      originMessageRef: null,
      internalOnly: false,
      cancellationCleanupStatus: null,
      deliveryStage: 'in_execution' as const,
      deliveryReceipt: null,
      childCounts: { total: 0, assigned: 0, pendingReview: 0, revisionRequested: 0, accepted: 0, cancelledPendingCleanup: 0, cancelledSettled: 0 },
      updatedAt: now,
    };
    const chiefActor = { kind: 'agent' as const, employeeId: 'emp-chief', displayName: '林安', role: 'chief' as const, employmentStatus: 'active' as const };
    const execActor = { kind: 'agent' as const, employeeId: 'emp-exec', displayName: '陈明', role: 'executor' as const, employmentStatus: 'active' as const };
    client.setQueryData<EmployeeInspectorResponse>(
      tenantQueryKey('t1', 'organization', 'employee', 'emp-chief'),
      {
        profile: {
          employeeId: 'emp-chief',
          agentId: 'agent-chief',
          displayName: '林安',
          role: 'chief',
          departmentId: null,
          departmentName: null,
          employmentStatus: 'active',
          modelProfile: { profileId: 'p1', label: 'Fixture', providerId: 'compatible', modelId: 'gpt-test', baseURL: 'http://127.0.0.1/v1', status: 'valid', updatedAt: now },
          activity: baseHostAgent.activity,
          createdAt: now,
        },
        tasks: {
          asAssignee: [{ ...baseTask, taskId: 't-run', title: '正在执行的调研', assignee: chiefActor, reviewer: { kind: 'human_owner', displayName: '你' }, status: 'assigned' }],
          asReviewer: [{ ...baseTask, taskId: 't-rev', title: '待验收的方案', assignee: execActor, reviewer: chiefActor, status: 'pending_review' }],
          cleanupResponsibilities: [],
        },
        recentConversations: [],
        asOf: now,
      },
    );
    const html = renderToStaticMarkup(
      createElement(QueryClientProvider, { client },
        createElement(AgentProfileModalBody, { tenantId: 't1', employeeId: 'emp-chief', initialTab: 'tasks', onClose: () => {} })),
    );
    expect(html).toContain('全部');
    expect(html).toContain('待验收');
    expect(html).toContain('处理中');
    expect(html).toContain('待办');
    expect(html).toContain('已完成');
    expect(html).not.toContain('待验收 (1)');
    expect(html).not.toContain('处理中 (1)');
    expect(html).toContain('待验收的方案');
    expect(html).toContain('正在执行的调研');
    expect(html.indexOf('待验收的方案')).toBeLessThan(html.indexOf('正在执行的调研'));
  });

  it('renders agent status badges without a leading dot', () => {
    const html = renderModal('activity');
    const stageStart = html.indexOf('agent-profile-stage');
    const stageEnd = html.indexOf('agent-profile-controls');
    const stageHtml = html.slice(stageStart, stageEnd);
    expect(stageHtml).toContain('在线');
    expect(stageHtml).toContain('data-cat-state="idle"');
    expect(stageHtml).toContain('status-badge');
    expect(stageHtml).toContain('rounded-[6px]');
    expect(stageHtml).not.toContain('rounded-full');

    expect(html).toContain('agent-activity-app-tag status-badge shrink-0 rounded-[6px]');
    expect(html).toContain('成功');

    const hostBadgeHtml = renderToStaticMarkup(
      createElement(HostStatusBadge, { status: { primary: 'Resident', substate: 'HotIdle' } }),
    );
    expect(hostBadgeHtml).toContain('在线');
    expect(hostBadgeHtml).toContain('status-badge');
    expect(hostBadgeHtml).toContain('rounded-[6px]');
    expect(hostBadgeHtml).not.toContain('rounded-full');

    const blockingBadgeHtml = renderToStaticMarkup(
      createElement(BlockingReasonBadge, { reason: 'resource_blocked' }),
    );
    expect(blockingBadgeHtml).toContain('status-badge');
    expect(blockingBadgeHtml).toContain('rounded-[6px]');
    expect(blockingBadgeHtml).not.toContain('rounded-full');
  });

  it('renders AgentProfilePanel in embedded mode without modal chrome', () => {
    const client = new QueryClient();
    client.setQueryData<GovernanceHostSnapshot>(tenantQueryKey('t1', 'governance_host'), {
      hostOnline: true,
      hostEpoch: 1,
      storageHealth: 'healthy',
      capacity: null,
      agents: [baseHostAgent],
      asOf: now,
    });
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(AgentProfilePanel, {
          tenantId: 't1',
          employeeId: 'emp-chief',
          mode: 'embedded',
          subtitle: '架构师 · 研发部',
        }),
      ),
    );
    expect(html).toContain('agent-profile-embedded');
    expect(html).toContain('class="agent-profile-side"');
    expect(html).not.toContain('workspace-banner');
    expect(html).toContain('agent-profile-main');
    expect(html).toContain('在线');
    expect(html).toContain('停止');
    expect(html).toContain('架构师 · 研发部');
    for (const label of ['活动', '任务', '日程', 'Apps', '换装', '关闭', '重启', '切换模型']) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain('agent-profile-backdrop');
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('关闭档案弹窗');
    expect(html).not.toContain('前往团队档案');
  });
});
