import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { GovernanceHostSnapshot } from '../../contracts/api';
import { tenantQueryKey } from '../../context/AppRuntimeContext';
import { GovernancePage } from './GovernancePage';

vi.mock('../../context/AppRuntimeContext', async (original) => ({
  ...await original<typeof import('../../context/AppRuntimeContext')>(),
  useAppRuntime: () => ({ client: null, fixtureClient: null }),
}));

it('offers grant restore only after the trusted Host confirms revoked', () => {
  const query = new QueryClient();
  const asOf = '2026-12-12T00:00:00.000Z';
  const employee = { employeeId: 'employee', agentId: 'agent', displayName: 'Synthetic employee', role: 'chief' as const };
  const render = (status: 'active' | 'revoking' | 'revoked', installationEnabled?: boolean) => {
    query.setQueryData<GovernanceHostSnapshot>(tenantQueryKey('company', 'governance_host'), {
      hostOnline: true, hostEpoch: 1, storageHealth: 'healthy', capacity: null, asOf,
      agents: [{ ...employee,
        activity: { ...employee, employmentStatus: 'active', hostStatus: { primary: 'Dormant' },
          blockingReason: 'none', pendingAttentionCount: 0, associatedTasks: [], asOf },
        operationalControl: { paused: false, controlRevision: 1, recoveryBlocked: false, revocationConverging: status === 'revoking' },
        appGrants: [{ installationId: 'memory', appDefinitionId: 'memory', appName: 'Memory', grantId: 'original',
          status, installationEnabled, updatedAt: asOf }],
        lastCloseReport: null, pendingAttentionCount: 0,
      }],
    });
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: query }, createElement(GovernancePage, { tenantId: 'company' })));
  };

  expect(render('active')).toContain('撤销 Synthetic employee 的 Memory 授权');
  expect(render('active', false)).toMatch(/授权有效.*安装已停用.*撤销 Synthetic employee 的 Memory 授权/);
  const draining = render('revoking');
  expect(draining).toContain('撤权中');
  expect(draining).not.toMatch(/恢复授权|撤销 Synthetic employee 的 Memory 授权/);
  expect(render('revoked')).toContain('恢复授权');
});
