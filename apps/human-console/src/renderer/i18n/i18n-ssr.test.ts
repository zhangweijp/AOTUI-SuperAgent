import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CompanySummary,
  GovernanceAgentHostState,
  GovernanceHostSnapshot,
  WorkspaceLauncherSummary,
} from '../contracts/api';
import { CatWardrobe } from '../components/pixel-cat/CatWardrobe';
import { defaultCatRecipeForAgent } from '../components/pixel-cat/deterministic';
import { LanguageButton } from '../components/glass/LanguageButton';
import { tenantQueryKey } from '../context/AppRuntimeContext';
import { GovernancePage } from '../features/governance/GovernancePage';
import { LauncherHub } from '../features/launcher/LauncherHub';
import { ModelSettingsPage } from '../features/onboarding/ModelSettingsPage';
import { SettingsPage } from '../features/onboarding/SettingsPage';
import { applyAppLocale, ensureLocaleLoaded } from './index';

vi.mock('../context/AppRuntimeContext', async (original) => ({
  ...(await original<typeof import('../context/AppRuntimeContext')>()),
  useAppRuntime: () => ({
    client: null,
    fixtureClient: null,
    getTenantSignal: () => new AbortController().signal,
  }),
}));

const CJK_RE = /[\u4e00-\u9fff]/;
const FORBIDDEN_INTERNAL_COPY = /Chief|Department Router|Executor|公版|母版|原画/;
const asOf = '2026-12-12T00:00:00.000Z';

function makeAgent(): GovernanceAgentHostState {
  const employee = {
    employeeId: 'employee',
    agentId: 'agent',
    displayName: 'Lin An',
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
    appGrants: [],
    lastCloseReport: null,
    pendingAttentionCount: 0,
  };
}

afterEach(async () => {
  await applyAppLocale('zh-CN');
});

describe('i18n SSR surfaces (en-US)', () => {
  it('opens the library on the provider requiring repair and keeps the return to chat action', async () => {
    await applyAppLocale('en-US');
    const repairProfile = {
      profileId: 'repair',
      providerId: 'openrouter',
      modelId: 'fixture-model',
      label: 'Fixture model',
      baseURL: 'https://openrouter.ai/api/v1',
      status: 'invalid_or_revoked' as const,
      updatedAt: asOf,
    };
    const html = renderToStaticMarkup(React.createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      React.createElement(ModelSettingsPage, { profiles: [repairProfile], repairProfile }),
    ));
    expect(html).toContain('Model Library');
    expect(html).toContain('Back to Chat');
    expect(html).toContain('Local API keys are unavailable');
    expect(html).toContain('Paste API key from provider console');
    expect(html).not.toContain('default-model');
  });

  it('renders key React surfaces in en-US with zero CJK or forbidden internal copy', async () => {
    await ensureLocaleLoaded('en-US');
    await applyAppLocale('en-US');

    const wardrobeHtml = renderToStaticMarkup(
      React.createElement(CatWardrobe, {
        variant: 'panel',
        value: defaultCatRecipeForAgent('tenant:test:chief', 'chief'),
        onChange: () => {},
      }),
    );
    expect(wardrobeHtml).not.toMatch(CJK_RE);
    expect(wardrobeHtml).toContain('♂');
    expect(wardrobeHtml).toContain('♀');
    expect(wardrobeHtml).not.toMatch(/\b(Male|Female)\b/i);

    const languageBtnHtml = renderToStaticMarkup(React.createElement(LanguageButton));
    expect(languageBtnHtml).not.toMatch(CJK_RE);
    expect(languageBtnHtml).toContain('aria-label="Select language"');

    const govQuery = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    govQuery.setQueryData<GovernanceHostSnapshot>(tenantQueryKey('company', 'governance_host'), {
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
      agents: [makeAgent()],
    });
    const govHtml = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: govQuery },
        React.createElement(GovernancePage, { tenantId: 'company' }),
      ),
    );
    expect(govHtml).not.toMatch(CJK_RE);
    expect(govHtml).toContain('Runtime');
    expect(govHtml).toContain('Watchdog');

    const settingsQuery = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const settingsHtml = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: settingsQuery },
        React.createElement(SettingsPage, {
          companies: [],
          children: React.createElement('div', null, 'Model body'),
        }),
      ),
    );
    expect(settingsHtml).not.toMatch(CJK_RE);
    expect(settingsHtml).toContain('Models');
    expect(settingsHtml).toContain('Search');
    expect(settingsHtml).toContain('Appearance');

    const company: CompanySummary = {
      tenantId: 't_nova',
      name: 'Nova',
      overview: 'Core assistant',
      status: 'active',
      createdAt: asOf,
    };
    const launcherSummary: WorkspaceLauncherSummary = {
      chiefEmployeeId: 'emp_nova',
      chiefAgentId: 'agt_nova',
      chiefDisplayName: 'Nova',
      chiefActivity: {
        employeeId: 'emp_nova',
        agentId: 'agt_nova',
        displayName: 'Nova',
        role: 'chief',
        employmentStatus: 'active',
        hostStatus: { primary: 'Resident', substate: 'Running' },
        blockingReason: 'none',
        pendingAttentionCount: 0,
        associatedTasks: [],
        asOf,
      },
      chiefOperationalControl: {
        paused: false,
        controlRevision: 1,
        recoveryBlocked: false,
        revocationConverging: false,
      },
      executionModel: { profileId: 'prof_exec', providerId: 'deepseek-official', modelId: 'deepseek-flash', label: 'DeepSeek Flash' },
      planningModel: { profileId: 'prof_plan', providerId: 'deepseek-official', modelId: 'deepseek-v4-pro', label: 'DeepSeek Pro' },
      pendingReviewCount: 0,
      activeTaskCount: 1,
      connectedChannels: [],
    };
    const launcherQuery = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const launcherHtml = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: launcherQuery },
        React.createElement(LauncherHub, {
          companies: [company],
          launcherSummaries: { [company.tenantId]: launcherSummary },
          renderTools: () => null,
          onEnterWorkspace: () => {},
          onCreateNew: () => {},
        }),
      ),
    );
    expect(launcherHtml).not.toMatch(CJK_RE);
    expect(launcherHtml).not.toMatch(FORBIDDEN_INTERNAL_COPY);
    expect(launcherHtml).toContain('Profile');
    expect(launcherHtml).toContain('Wardrobe');
    expect(launcherHtml).toContain('Enter Workspace');

    const modelQuery = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const modelHtml = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: modelQuery },
        React.createElement(ModelSettingsPage, {
          profiles: [
            {
              profileId: 'prof_ds',
              label: 'DeepSeek Flash',
              providerId: 'deepseek-official',
              modelId: 'deepseek-v4-flash',
              baseURL: 'https://api.deepseek.com/anthropic/v1',
              status: 'valid',
              updatedAt: asOf,
            },
          ],
          directory: undefined,
          supported: ['anthropic', 'google'],
        }),
      ),
    );
    expect(modelHtml).not.toMatch(CJK_RE);
    expect(modelHtml).toContain('Model Library');
    expect(modelHtml).toContain('Add model provider');
    expect(modelHtml).toContain('Edit');
  });
});
