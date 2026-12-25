import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  ChannelStatus,
  CompanySummary,
  ModelProfileSummary,
  ModelProvider,
  WorkspaceLauncherSummary,
} from '../../contracts/api';
import { LauncherHub } from './LauncherHub';
import { LauncherWizard } from './LauncherWizard';

vi.mock('../../context/AppRuntimeContext', async (original) => ({
  ...(await original<typeof import('../../context/AppRuntimeContext')>()),
  useAppRuntime: () => ({
    client: {
      getChannel: async () => ({
        revision: 1,
        configured: false,
        enabled: false,
        bound: false,
        connection: 'off',
        failed: false,
      }),
      getCatalogModels: async () => ({ models: [] }),
    },
    getTenantSignal: () => new AbortController().signal,
  }),
}));

const now = '2026-12-22T02:00:00.000Z';

const FORBIDDEN_INTERNAL_COPY = /Chief|Department Router|Executor|公版|母版|原画/;

const sampleProviders: ModelProvider[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    routes: [
      { id: 'deepseek-official', protocol: 'anthropic', url: 'https://api.deepseek.com/anthropic/v1', count: 2 },
      { id: 'deepseek', protocol: 'chat', url: 'https://api.deepseek.com', count: 2 },
    ],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    routes: [{ id: 'openai', protocol: 'responses', url: 'https://api.openai.com/v1', count: 2 }],
  },
];

const sampleProfiles: ModelProfileSummary[] = [
  {
    profileId: 'prof_exec',
    configurationRevision: 1,
    label: 'DeepSeek Flash',
    providerId: 'deepseek-official',
    modelId: 'deepseek-flash',
    baseURL: 'https://api.deepseek.com/anthropic/v1',
    status: 'valid',
    updatedAt: now,
  },
  {
    profileId: 'prof_plan',
    configurationRevision: 1,
    label: 'DeepSeek Pro',
    providerId: 'deepseek-official',
    modelId: 'deepseek-v4-pro',
    baseURL: 'https://api.deepseek.com/anthropic/v1',
    status: 'valid',
    updatedAt: now,
  },
];

const companyA: CompanySummary = {
  tenantId: 't_lingan',
  name: '灵安',
  overview: '核心助手',
  status: 'active',
  createdAt: now,
};

const companyB: CompanySummary = {
  tenantId: 't_mobai',
  name: '墨白',
  overview: '研究伙伴',
  status: 'active',
  createdAt: now,
};

const summaryDual: WorkspaceLauncherSummary = {
  chiefEmployeeId: 'emp_a',
  chiefAgentId: 'agt_a',
  chiefDisplayName: '灵安',
  chiefActivity: {
    employeeId: 'emp_a',
    agentId: 'agt_a',
    displayName: '灵安',
    role: 'chief',
    employmentStatus: 'active',
    hostStatus: { primary: 'Resident', substate: 'HotIdle' },
    blockingReason: 'none',
    pendingAttentionCount: 0,
    associatedTasks: [],
    asOf: now,
  },
  chiefOperationalControl: {
    paused: false,
    controlRevision: 1,
    recoveryBlocked: false,
    revocationConverging: false,
  },
  executionModel: { profileId: 'prof_exec', providerId: 'deepseek-official', modelId: 'deepseek-flash', label: 'DeepSeek Flash' },
  planningModel: { profileId: 'prof_plan', providerId: 'deepseek-official', modelId: 'deepseek-v4-pro', label: 'DeepSeek Pro' },
  activeTaskCount: 3,
  pendingReviewCount: 1,
  connectedChannels: [
    { platform: 'feishu', bound: true, connection: 'online' },
    { platform: 'slack', bound: true, connection: 'online' },
  ],
};

const summarySingle: WorkspaceLauncherSummary = {
  ...summaryDual,
  chiefEmployeeId: 'emp_b',
  chiefAgentId: 'agt_b',
  chiefDisplayName: '墨白',
  executionModel: { profileId: 'prof_exec', providerId: 'deepseek-official', modelId: 'deepseek-flash', label: 'DeepSeek Flash' },
  planningModel: { profileId: 'prof_exec', providerId: 'deepseek-official', modelId: 'deepseek-flash', label: 'DeepSeek Flash' },
  activeTaskCount: 0,
  pendingReviewCount: 0,
  connectedChannels: [{ platform: 'feishu', bound: true, connection: 'online' }],
};

function renderWithQuery(node: React.ReactElement, seed?: (qc: QueryClient) => void) {
  const qc = new QueryClient();
  seed?.(qc);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, node));
}

describe('SuperAgentLauncher Hub & Wizard', () => {
  it('keeps creation above the roster, tools below it and the preview idle', () => {
    const html = renderWithQuery(
      createElement(LauncherHub, {
        companies: [companyA, companyB],
        launcherSummaries: { t_lingan: summaryDual, t_mobai: summarySingle },
        renderTools: () => createElement('button', {}, '设置'),
        onEnterWorkspace: () => {},
        onCreateNew: () => {},
      }),
    );

    expect(html).not.toMatch(/选择你的 SuperAgent|\d+ 位伙伴|\d+ 位在线|档案|关闭|deepseek|飞书|Slack|动作预览|站姿|小憩/);
    expect(html.indexOf('新建 SuperAgent')).toBeLessThan(html.indexOf('partner-list'));
    expect(html.indexOf('设置')).toBeGreaterThan(html.indexOf('partner-list'));
    expect(html).toContain('data-cat-state="idle" data-cat-mode="sprite"');
    expect(html).not.toContain('data-showcase="true"');
    expect(html).toContain('1 项待验收');
    expect(html).toContain('当前空闲');
    expect(html).toContain('新建 SuperAgent');
    expect(html).toContain('在线');
    expect(html).toContain('资料');
    expect(html).toContain('换装');
    expect(html).toContain('进入工作台');
    expect(html.indexOf('scene-actions')).toBeLessThan(html.indexOf('scene-space'));
    expect(html).not.toContain('h-[5px] w-[5px] rounded-full');
    expect(html).not.toContain('status-pill-dot');
    expect(html).not.toContain('只有 1 位伙伴时');
    expect(html).not.toMatch(FORBIDDEN_INTERNAL_COPY);
  });

  it('renders Wizard Step 1 with nickname input, wardrobe, pinned randomize & next buttons', () => {
    const html = renderWithQuery(
      createElement(LauncherWizard, {
        modelProfiles: sampleProfiles,
        modelProviders: sampleProviders,
        managedNativeProviderIds: ['anthropic', 'google'],
        supportsRoleModelProfileIds: true,
        isInitialSetup: true,
        initialStep: 1,
        onComplete: () => {},
      }),
    );
    expect(html).toContain('1. 塑造形象');
    expect(html).not.toMatch(/动作预览|站姿|小憩|data-showcase="true"/);
    expect(html).toContain('data-cat-state="idle" data-cat-mode="sprite"');
    expect(html).toContain('给你的 SuperAgent 起个名字');
    expect(html).toContain('品种');
    expect(html).toContain('套装');
    expect(html).toContain('颜色');
    expect(html).not.toMatch(/配饰|头饰|眼饰|服装改色/);
    expect(html).toContain('data-cat-renderer="wardrobe"');
    expect(html).toContain('随机摇猫');
    expect(html).toContain('下一步：配置模型');
    expect(html).not.toMatch(FORBIDDEN_INTERNAL_COPY);
  });

  it('renders Wizard Step 2 with DeepSeek-first provider tiles, dual-model slots, and allocation summary', () => {
    const html = renderWithQuery(
      createElement(LauncherWizard, {
        modelProfiles: [],
        modelProviders: sampleProviders,
        managedNativeProviderIds: ['anthropic', 'google'],
        supportsRoleModelProfileIds: true,
        isInitialSetup: true,
        initialStep: 2,
        onComplete: () => {},
      }),
    );
    expect(html).toContain('DeepSeek');
    expect(html).toContain('推荐');
    expect(html).toContain('执行模型');
    expect(html).toContain('快速 · 推荐优先');
    expect(html).toContain('规划模型');
    expect(html).toContain('推理 · 可选');
    expect(html).toContain('API Key（同服务商双槽位共用）');
    expect(html).toContain('创建并继续');
    expect(html).not.toMatch(FORBIDDEN_INTERNAL_COPY);
  });

  it('renders Wizard Step 2 reuse switcher when valid profiles already exist', () => {
    const html = renderWithQuery(
      createElement(LauncherWizard, {
        modelProfiles: sampleProfiles,
        modelProviders: sampleProviders,
        managedNativeProviderIds: ['anthropic', 'google'],
        supportsRoleModelProfileIds: true,
        isInitialSetup: false,
        initialStep: 2,
        onComplete: () => {},
      }),
    );
    expect(html).toContain('复用已保存模型');
    expect(html).toContain('添加新模型');
    expect(html).toContain('单模型共用（成本最低）');
    expect(html).not.toMatch(FORBIDDEN_INTERNAL_COPY);
  });

  it('renders Wizard Step 3 with independent Feishu/Slack/Telegram tabs, simultaneous badges, and skip button', () => {
    const html = renderWithQuery(
      createElement(LauncherWizard, {
        modelProfiles: sampleProfiles,
        modelProviders: sampleProviders,
        managedNativeProviderIds: ['anthropic', 'google'],
        supportsRoleModelProfileIds: true,
        isInitialSetup: true,
        initialStep: 3,
        initialCreatedTenant: { tenantId: 't_lingan', name: '灵安' },
        onComplete: () => {},
      }),
      (qc) => {
        qc.setQueryData<ChannelStatus>(['tenant', 't_lingan', 'channels', 'feishu'], {
          revision: 2, configured: true, enabled: true, bound: true, connection: 'online', failed: false,
        });
        qc.setQueryData<ChannelStatus>(['tenant', 't_lingan', 'channels', 'slack'], {
          revision: 2, configured: true, enabled: true, bound: true, connection: 'online', failed: false,
        });
        qc.setQueryData<ChannelStatus>(['tenant', 't_lingan', 'channels', 'telegram'], {
          revision: 0, configured: false, enabled: false, bound: false, connection: 'off', failed: false,
        });
      },
    );
    expect(html).toContain('飞书');
    expect(html).toContain('Slack');
    expect(html).toContain('Telegram');
    expect(html).toContain('已接 2 个');
    expect(html).toContain('暂时跳过，进入工作台');
    expect(html).toContain('完成，进入工作台（已接 2 个渠道）');
    expect(html).not.toMatch(FORBIDDEN_INTERNAL_COPY);
  });
});
