import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { GovernanceAgentHostState, GovernanceHostSnapshot } from '../../contracts/api';
import { tenantQueryKey } from '../../context/AppRuntimeContext';
import { GovernancePage } from './GovernancePage';
import { SettingsPage } from '../onboarding/SettingsPage';

vi.mock('../../context/AppRuntimeContext', async (original) => ({
  ...await original<typeof import('../../context/AppRuntimeContext')>(),
  useAppRuntime: () => ({ client: null, fixtureClient: null }),
}));

const asOf = '2026-12-12T00:00:00.000Z';

function makeAgent(overrides?: Partial<GovernanceAgentHostState>): GovernanceAgentHostState {
  const employee = {
    employeeId: 'employee',
    agentId: 'agent',
    displayName: '林安',
    role: 'chief' as const,
  };
  return {
    ...employee,
    activity: {
      ...employee,
      employmentStatus: 'active',
      hostStatus: { primary: 'Dormant' },
      blockingReason: 'none',
      pendingAttentionCount: 0,
      associatedTasks: [],
      asOf,
    },
    operationalControl: {
      paused: false,
      controlRevision: 1,
      recoveryBlocked: false,
      revocationConverging: false,
    },
    appGrants: [
      {
        installationId: 'memory',
        appDefinitionId: 'memory',
        appName: 'Memory',
        grantId: 'original',
        status: 'active',
        updatedAt: asOf,
      },
    ],
    lastCloseReport: null,
    pendingAttentionCount: 0,
    ...overrides,
  };
}

function renderGovernance(agent: GovernanceAgentHostState) {
  const query = new QueryClient();
  query.setQueryData<GovernanceHostSnapshot>(tenantQueryKey('company', 'governance_host'), {
    hostOnline: true,
    hostEpoch: 1,
    storageHealth: 'healthy',
    capacity: {
      maxConcurrentRuns: 2,
      activeRuns: 1,
      queuedRuns: 0,
      maxWorkers: 6,
      activeWorkers: 2,
      hotIdleWorkers: 1,
    },
    asOf,
    agents: [agent],
  });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: query },
      createElement(GovernancePage, { tenantId: 'company' }),
    ),
  );
}

describe('GovernancePage (simplified)', () => {
  it('removes telemetry rail, app grant controls, and top-right model button while keeping tabs', () => {
    const html = renderGovernance(makeAgent());
    expect(html).toContain('运行状态');
    expect(html).toContain('异常观察');
    expect(html).toContain('</svg>停止</button>');
    expect(html).toContain('</svg>重启</button>');
    expect(html).not.toContain('</svg>启动</button>');
    expect(html).not.toContain('</svg>恢复</button>');
    expect(html).not.toContain('模型配置');
    expect(html).not.toContain('运行与授权');
    expect(html).not.toContain('Host 代际与存储');
    expect(html).not.toContain('并发运行许可');
    expect(html).not.toContain('撤权');
    expect(html).not.toContain('恢复授权');
  });

  it('shows 启动 without 重启 when agent is stopped (paused)', () => {
    const base = makeAgent();
    const html = renderGovernance({
      ...base,
      operationalControl: { ...base.operationalControl, paused: true },
    });
    expect(html).toContain('已停止');
    expect(html).toContain('data-cat-state="sleeping"');
    expect(html).toContain('</svg>启动</button>');
    expect(html).not.toContain('</svg>重启</button>');
    expect(html).not.toContain('</svg>停止</button>');
  });

  it('uses the same status for an idle close, queued work and an acknowledged stop during closing', () => {
    const base = makeAgent();
    const closing = { ...base.activity, hostStatus: { primary: 'Closing' } as const };
    const idle = renderGovernance({ ...base, activity: closing });
    expect(idle).toContain('在线');
    expect(idle).not.toContain('正在重启');
    const queued = renderGovernance({ ...base, activity: { ...closing, queuedForWork: true } });
    expect(queued).toContain('排队中');
    expect(queued).toContain('var(--state-ai-bg)');
    expect(queued).toContain('data-cat-state="idle"');
    const stopped = renderGovernance({ ...base, activity: closing,
      operationalControl: { ...base.operationalControl, paused: true, stopped: true, pendingRecoveryCount: 1 } });
    expect(stopped).toContain('已停止');
    expect(stopped).toContain('有操作结果待核实');
    expect(stopped).toContain('data-cat-state="sleeping"');
    expect(stopped).not.toContain('正在停止');
  });

  it('shows anomaly detail, cost hint, 恢复, 停止 and 重启 for E_TRANSPORT_UNCERTAIN', () => {
    const base = makeAgent();
    const html = renderGovernance({
      ...base,
      activity: {
        ...base.activity,
        blockingReason: 'provider_auth_or_config_error',
        blockingDetail: 'E_TRANSPORT_UNCERTAIN',
        nextRetryAt: null,
      },
    });
    expect(html).toContain('E_TRANSPORT_UNCERTAIN');
    expect(html).toContain('恢复后将重试中断的请求，可能产生上游费用。');
    expect(html).toContain('</svg>恢复</button>');
    expect(html).toContain('</svg>停止</button>');
    expect(html).toContain('</svg>重启</button>');
  });

  it('shows close report and 解除恢复阻塞 while disabling 重启 when recoveryBlocked', () => {
    const base = makeAgent();
    const html = renderGovernance({
      ...base,
      activity: {
        ...base.activity,
        hostStatus: { primary: 'ResourceBlocked' },
        blockingReason: 'resource_blocked',
        blockingDetail: '旧运行环境关闭超时',
      },
      operationalControl: { ...base.operationalControl, recoveryBlocked: true },
      lastCloseReport: {
        scope: 'app',
        installationId: 'office',
        resourcesReleased: false,
        closedAt: asOf,
        unresolvedInvocationCount: 2,
        failureCount: 1,
      },
    });
    expect(html).toContain('应用 office关闭待确认');
    expect(html).toContain('解除恢复阻塞');
    expect(html).toMatch(/disabled=""[^>]*title="存在恢复阻塞/);
  });

  it('exposes 运行容量 tab inside SettingsPage', () => {
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(SettingsPage, { companies: [], children: createElement('div', null, 'models') }),
      ),
    );
    expect(html).toContain('运行容量');
  });
});
