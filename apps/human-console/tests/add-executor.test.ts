import { describe, expect, it, vi } from 'vitest';
import { FixtureHumanApiClient } from '../src/renderer/services/fixture-client';
import { LocalHumanApiClient } from '../src/renderer/services/local-api-client';

const draft = { kind: 'executor' as const, tenantId: 'original/company', operationKey: 'first-add', departmentId: 'dept-original',
  name: '陈明', modelProfileId: 'model-original' };
const receipt = { employeeId: 'the-employee', agentId: 'the-agent' };

describe('Add Executor', () => {
  it('reopens a persisted original intent and sends only its exact parameters to the trusted tenant path', async () => {
    const local = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => local.set(key, value),
      removeItem: (key: string) => local.delete(key),
    });
    const attempt = new AbortController();
    const posts: unknown[] = [];
    const { tenantId: _, kind: _kind, ...expectedInput } = draft;
    const client = new LocalHumanApiClient('http://127.0.0.1:4000/api/v1', async (url, init) => {
      expect(String(url)).toBe('http://127.0.0.1:4000/api/v1/tenants/original%2Fcompany/organization/employees');
      expect(init?.method).toBe('POST');
      expect(init?.signal).toBe(attempt.signal);
      posts.push(JSON.parse(String(init?.body)));
      if (posts.length === 1) throw new Error('Office had committed but its reply was lost');
      if (posts.length === 2) return Response.json({ employeeId: receipt.employeeId });
      return Response.json(receipt);
    });
    try {
      vi.resetModules();
      const { useUiStore } = await import('../src/renderer/stores/ui-preferences');
      const withUnrelatedField = { ...draft, unrelatedField: 'must not be persisted' };
      expect(useUiStore.getState().setPendingStaffingDraft(withUnrelatedField)).toBe(true);
      await expect(client.addExecutor(draft.tenantId, withUnrelatedField, { signal: attempt.signal })).rejects
        .toMatchObject({ code: 'HOST_UNAVAILABLE' });
      expect(JSON.parse(local.get('human-console:v1:pending-executor')!)).toEqual({ tenantId: draft.tenantId, ...expectedInput });
      useUiStore.getState().switchTenant('other-company');
      vi.resetModules();
      const { useUiStore: reopened } = await import('../src/renderer/stores/ui-preferences');
      expect(reopened.getState().activeTenantId).toBe('other-company');
      expect(reopened.getState().pendingStaffingDraft).toEqual(draft);
      const original = reopened.getState().pendingStaffingDraft;
      if (original?.kind !== 'executor') throw new Error('Original Executor intent is missing');
      const { tenantId, ...input } = original;
      await expect(client.addExecutor(tenantId, input, { signal: attempt.signal })).rejects
        .toMatchObject({ code: 'INTERNAL_ERROR' });
      expect(reopened.getState().pendingStaffingDraft).toEqual(draft);
      await expect(client.addExecutor(tenantId, input, { signal: attempt.signal })).resolves.toEqual(receipt);
      expect(posts).toEqual([expectedInput, expectedInput, expectedInput]);
      expect(reopened.getState().setPendingStaffingDraft(null)).toBe(true);
      vi.resetModules();
      expect((await import('../src/renderer/stores/ui-preferences')).useUiStore.getState().pendingStaffingDraft).toBeNull();
    } finally { vi.unstubAllGlobals(); vi.resetModules(); }
  });

  it('restores a position-bearing intent and only posts it after fresh scoped capability proof', async () => {
    const local = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => local.set(key, value),
      removeItem: (key: string) => local.delete(key),
    });
    const positionBrief = '核对原始记录并按行说明差异。\n复核结论须提供来源。';
    const current = { ...draft, positionBrief }, { kind: _kind, tenantId, ...body } = current;
    const urlRoot = 'http://127.0.0.1:4000/api/v1/tenants/original%2Fcompany/organization';
    const attempts: unknown[] = [];
    const controller = new AbortController();
    let mode: 'supported' | 'missing' | 'wrong-tenant' | 'invalid' = 'supported';
    const client = new LocalHumanApiClient('http://127.0.0.1:4000/api/v1', async (url, opts) => {
      expect(opts?.signal).toBe(controller.signal);
      if (opts?.method === 'GET') {
        expect(String(url)).toBe(urlRoot);
        attempts.push('GET');
        if (mode === 'invalid') return Response.json({ error: { code: 'VALIDATION_ERROR', message: 'stale' } }, { status: 400 });
        return Response.json({ tenant: { tenantId: mode === 'wrong-tenant' ? 'other-company' : tenantId, status: 'active' },
          ...(mode !== 'missing' && { supportsStaffingPositionBrief: true }) });
      }
      expect(opts?.method).toBe('POST');
      expect(String(url)).toBe(urlRoot + '/employees');
      expect(JSON.parse(String(opts?.body))).toEqual(body);
      attempts.push(opts?.body);
      if (attempts.length === 2) throw new Error('lost reply');
      return Response.json(receipt);
    });
    try {
      vi.resetModules();
      const { useUiStore } = await import('../src/renderer/stores/ui-preferences');
      expect(useUiStore.getState().setPendingStaffingDraft(current)).toBe(true);
      const raw = JSON.parse(local.get('human-console:v1:pending-executor')!);
      expect(raw).toEqual({ withPosition: { tenantId, ...body } });
      expect(raw.operationKey).toBeUndefined(); // Previous renderer cannot resubmit it without the brief.
      await expect(client.addExecutor(tenantId, current, { signal: controller.signal })).rejects.toMatchObject({ code: 'HOST_UNAVAILABLE' });
      vi.resetModules();
      const reopened = (await import('../src/renderer/stores/ui-preferences')).useUiStore.getState();
      expect(reopened.pendingStaffingDraft).toEqual(current);
      const saved = reopened.pendingStaffingDraft;
      if (saved?.kind !== 'executor') throw new Error('Original position intent missing');
      for (const blocked of ['missing', 'wrong-tenant', 'invalid'] as const) {
        mode = blocked;
        await expect(client.addExecutor(saved.tenantId, saved, { signal: controller.signal })).rejects
          .toMatchObject({ code: 'PROVISIONING_CONFLICT' });
        expect(reopened.pendingStaffingDraft).toEqual(saved);
      }
      mode = 'supported';
      await expect(client.addExecutor(saved.tenantId, saved, { signal: controller.signal })).resolves.toEqual(receipt);
      expect(attempts).toEqual(['GET', JSON.stringify(body), 'GET', 'GET', 'GET', 'GET', JSON.stringify(body)]);
    } finally { vi.unstubAllGlobals(); vi.resetModules(); }
  });

  it('never drops a pending Memory opt-out when only position briefs are supported', async () => {
    const local = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => local.set(key, value),
      removeItem: (key: string) => local.delete(key),
    });
    const combined = { ...draft, positionBrief: '仅汇总已有办件。', memoryEnabled: false as const };
    const { tenantId, kind: _kind, ...body } = combined;
    const calls: unknown[] = [];
    let supportsPosition = true, supportsMemory = false;
    const client = new LocalHumanApiClient('http://127.0.0.1:4000/api/v1', async (_url, opts) => {
      if (opts?.method === 'GET') {
        calls.push('GET');
        return Response.json({ tenant: { tenantId, status: 'active' },
          ...(supportsPosition && { supportsStaffingPositionBrief: true }), ...(supportsMemory && { supportsStaffingMemoryOptOut: true }) });
      }
      calls.push(JSON.parse(String(opts?.body)));
      return Response.json(receipt);
    });
    try {
      vi.resetModules();
      const { useUiStore } = await import('../src/renderer/stores/ui-preferences');
      expect(useUiStore.getState().setPendingStaffingDraft(combined)).toBe(true);
      const raw = JSON.parse(local.get('human-console:v1:pending-executor')!);
      expect(raw).toEqual({ withoutMemory: { tenantId, ...body } });
      expect(raw).not.toHaveProperty('operationKey');
      expect(raw).not.toHaveProperty('withPosition');
      vi.resetModules();
      const saved = (await import('../src/renderer/stores/ui-preferences')).useUiStore.getState().pendingStaffingDraft;
      expect(saved).toEqual(combined);
      if (saved?.kind !== 'executor') throw new Error('Original Memory opt-out missing');
      await expect(client.addExecutor(tenantId, saved)).rejects.toMatchObject({ code: 'PROVISIONING_CONFLICT' });
      supportsPosition = false; supportsMemory = true;
      await expect(client.addExecutor(tenantId, saved)).rejects.toMatchObject({ code: 'PROVISIONING_CONFLICT' });
      supportsPosition = true;
      await expect(client.addExecutor(tenantId, saved)).resolves.toEqual(receipt);
      await expect(client.addExecutor(tenantId, saved)).resolves.toEqual(receipt);
      expect(calls).toEqual(['GET', 'GET', 'GET', body, 'GET', body]);
    } finally { vi.unstubAllGlobals(); vi.resetModules(); }
  });

  it('does not pretend a draft is durable when local storage rejects the write', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => { throw new Error('storage disabled'); },
    });
    try {
      vi.resetModules();
      const { useUiStore } = await import('../src/renderer/stores/ui-preferences');
      expect(useUiStore.getState().setPendingStaffingDraft(draft)).toBe(false);
      expect(useUiStore.getState().pendingStaffingDraft).toBeNull();
    } finally { vi.unstubAllGlobals(); vi.resetModules(); }
  });

  it('shows only the scoped Executor, does not start work, and replays without regranting after later changes', async () => {
    const client = new FixtureHumanApiClient();
    const { companies: [first, other], modelProfiles: [model] } = await client.getBootstrapStatus();
    const before = await client.getOrganization(first.tenantId), dept = before.departments[0]!;
    expect(dept.canAddExecutor).toBe(true);
    const input = { operationKey: 'new-executor', departmentId: dept.departmentId, name: draft.name, modelProfileId: model.profileId };
    await expect(client.addExecutor(other.tenantId, input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(client.addExecutor(first.tenantId, { ...input, modelProfileId: 'not-available' })).rejects
      .toMatchObject({ code: 'VALIDATION_ERROR' });
    const newEmployee = await client.addExecutor(first.tenantId, input);
    expect((await client.getOrganization(first.tenantId)).departments[0]?.executors.map(e => e.employeeId))
      .toEqual([...dept.executors.map(e => e.employeeId), newEmployee.employeeId]);
    expect((await client.getOrganization(other.tenantId)).departments[0]?.executors.some(e => e.employeeId === newEmployee.employeeId)).toBe(false);
    expect((await client.getEmployeeInspector(first.tenantId, newEmployee.employeeId)).profile)
      .toMatchObject({ ...newEmployee, role: 'executor', departmentId: dept.departmentId, bioOrInstructionsSummary: '',
        modelProfile: { profileId: model.profileId }, activity: { hostStatus: { primary: 'Dormant' }, pendingAttentionCount: 0 } });
    const governance = (await client.getGovernanceSnapshot(first.tenantId)).agents;
    for (const agentId of [dept.router!.agentId, newEmployee.agentId]) {
      const agent = governance.find(employee => employee.agentId === agentId)!;
      const office = agent.appGrants.find(grant => grant.appDefinitionId.endsWith('office'))!;
      await client.executeHostControl(first.tenantId, { action: 'revoke_app_grant', operationKey: 'revoke-'+agentId, agentId,
        installationId: office.installationId, grantId: office.grantId, expectedControlRevision: agent.operationalControl.controlRevision,
        reason: 'Controlled authorization change.' });
    }
    expect((await client.getOrganization(first.tenantId)).departments[0]?.canAddExecutor).toBeUndefined();
    await expect(client.addExecutor(first.tenantId, input)).resolves.toEqual(newEmployee);
    await expect(client.addExecutor(first.tenantId, { ...input, name: 'Other' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const after = (await client.getGovernanceSnapshot(first.tenantId)).agents.find(agent => agent.agentId === newEmployee.agentId)!;
    expect(after.appGrants.find(grant => grant.installationId === 'office')?.status).toBe('revoked');
  });
});
