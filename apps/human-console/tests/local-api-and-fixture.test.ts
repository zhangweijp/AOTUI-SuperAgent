import { describe, expect, it, vi } from 'vitest';
import type { CreateCompanyInput } from '../src/renderer/contracts/api';
import { FixtureHumanApiClient } from '../src/renderer/services/fixture-client';
import { ApiClientError, LocalHumanApiClient } from '../src/renderer/services/local-api-client';

const companyDraft: CreateCompanyInput = {
  operationKey: 'stored/setup',
  name: '组织建司',
  overview: '合成参数',
  employeeNames: { chief: '甲', router: '乙', executor: '丙' },
  departmentName: '交付部',
  modelProfileId: 'original-default',
};
const overrideDraft: CreateCompanyInput = {
  ...companyDraft,
  roleModelProfileIds: { chief: 'original-chief', executor: 'original-executor' },
};

describe('LocalHumanApiClient route parity & security', () => {
  it('refuses non-127.0.0.1 base URLs', () => {
    expect(() => new LocalHumanApiClient('http://10.0.0.5:43120/api/v1')).toThrow();
    expect(() => new LocalHumanApiClient('https://127.0.0.1:43120/api/v1')).toThrow();
  });

  it('never sends an overridden draft to an old Host; reconnect resends exactly the original body', async () => {
    const calls: Array<{ path: string; method?: string; body: unknown }> = [];
    let supportsRoleModelProfileIds: true | undefined = true;
    const client = new LocalHumanApiClient('http://127.0.0.1:43120/api/v1', async (input, init) => {
      const path = new URL(String(input)).pathname;
      calls.push({ path, method: init?.method, body: init?.body });
      return Response.json(path.endsWith('bootstrap-status')
        ? { supportsRoleModelProfileIds }
        : { status: 'unknown' });
    });

    await client.createCompany(overrideDraft);
    supportsRoleModelProfileIds = undefined;
    await expect(client.createCompany(overrideDraft)).rejects.toMatchObject({ code: 'PROVISIONING_CONFLICT' });
    await client.getCompanyProvisioning(overrideDraft.operationKey);
    supportsRoleModelProfileIds = true;
    await client.createCompany(overrideDraft);
    supportsRoleModelProfileIds = undefined;
    await client.createCompany(companyDraft);

    expect(calls.map(({ path, method }) => [method, path])).toEqual([
      ['GET', '/api/v1/system/bootstrap-status'],
      ['POST', '/api/v1/companies'],
      ['GET', '/api/v1/system/bootstrap-status'],
      ['GET', '/api/v1/companies/provisioning/stored%2Fsetup'],
      ['GET', '/api/v1/system/bootstrap-status'],
      ['POST', '/api/v1/companies'],
      ['POST', '/api/v1/companies'],
    ]);
    expect(calls.filter(({ method }) => method === 'GET').every(({ body }) => body === undefined)).toBe(true);
    expect(calls.filter(({ method }) => method === 'POST').map(({ body }) => body)).toEqual([
      JSON.stringify(overrideDraft), JSON.stringify(overrideDraft), JSON.stringify(companyDraft),
    ]);
  });

  it('calls exact aligned /api/v1 routes and sends content field for Chief POST', async () => {
    const calls: { url: string; method: string; body?: unknown }[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const client = new LocalHumanApiClient('http://127.0.0.1:43120/api/v1', mockFetch);
    await client.getBootstrapStatus();
    await client.sendChiefMessage('tenant_1', {
      operationKey: 'op_1',
      content: '启动八张发票复核',
    });
    await client.recordHumanVerification('tenant_1', 'child_task_9', {
      operationKey: 'op_2',
      expectedTaskRevision: 7,
      externalEffects: 'none',
      conclusion: '已核对银行回单未发起',
    });

    expect(calls[0]).toEqual({
      url: 'http://127.0.0.1:43120/api/v1/system/bootstrap-status',
      method: 'GET',
      body: undefined,
    });
    expect(calls[1]).toEqual({
      url: 'http://127.0.0.1:43120/api/v1/tenants/tenant_1/chief/messages',
      method: 'POST',
      body: { operationKey: 'op_1', content: '启动八张发票复核' },
    });
    expect(calls[2]).toEqual({
      url: 'http://127.0.0.1:43120/api/v1/tenants/tenant_1/tasks/child_task_9/human-verifications',
      method: 'POST',
      body: {
        operationKey: 'op_2',
        expectedTaskRevision: 7,
        externalEffects: 'none',
        conclusion: '已核对银行回单未发起',
      },
    });
  });
});

describe('pending company draft', () => {
  it('reopens and preserves the original key and model IDs for legacy and per-role drafts', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    try {
      for (const draft of [companyDraft, overrideDraft]) {
        vi.resetModules();
        const { useUiStore } = await import('../src/renderer/stores/ui-preferences');
        useUiStore.getState().setPendingProvisioningDraft(draft);
        vi.resetModules();
        const { useUiStore: reopened } = await import('../src/renderer/stores/ui-preferences');
        expect(reopened.getState().createCompanyModalOpen).toBe(true);
        expect(reopened.getState().pendingProvisioningDraft).toEqual(draft);
      }
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});

describe('FixtureHumanApiClient idempotency & A03 §4 invariants', () => {
  it('reports the actual role selections, rejects an unavailable override, and keeps the original input fingerprint', async () => {
    const fx = new FixtureHumanApiClient();
    const bootstrap = await fx.getBootstrapStatus();
    expect(bootstrap.supportsRoleModelProfileIds).toBe(true);
    const defaultId = bootstrap.modelProfiles[0].profileId;
    const { profile: chief } = await fx.upsertModelProfile({
      operationKey: 'model-chief', profileId: 'configured-chief', providerId: 'fixture',
      modelId: 'reviewer', baseURL: 'http://127.0.0.1:1/v1', apiKey: 'synthetic-fixture-only',
    });
    const draft = {
      ...companyDraft, modelProfileId: defaultId,
      roleModelProfileIds: { chief: chief.profileId },
    };
    await expect(fx.createCompany({
      ...draft, operationKey: 'missing-override', roleModelProfileIds: { executor: 'revoked-model' },
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((await fx.getBootstrapStatus()).companies).toEqual(bootstrap.companies);

    const result = await fx.createCompany(draft);
    const org = await fx.getOrganization(result.tenantId!);
    expect(org.chief?.modelProfile?.profileId).toBe(chief.profileId);
    expect(org.departments[0].router?.modelProfile?.profileId).toBe(defaultId);
    expect(org.departments[0].executors[0].modelProfile?.profileId).toBe(defaultId);
    expect(await fx.createCompany(draft)).toEqual(result);
    await expect(fx.createCompany({
      ...draft, roleModelProfileIds: { chief: defaultId },
    })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('enforces createCompany idempotency: same operationKey + same params returns same tenantId; different params throws 409', async () => {
    const fx = new FixtureHumanApiClient();
    const bootstrap = await fx.getBootstrapStatus();
    const profileId = bootstrap.modelProfiles[0].profileId;

    const input = {
      operationKey: 'op_idem_company_1',
      name: '测试公司 A',
      overview: '简介',
      modelProfileId: profileId,
      employeeNames: { chief: '甲', router: '乙', executor: '丙' },
    };

    const first = await fx.createCompany(input);
    const second = await fx.createCompany(input);
    expect(second.tenantId).toBe(first.tenantId);

    await expect(
      fx.createCompany({ ...input, name: '篡改后的公司名' }),
    ).rejects.toThrowError(ApiClientError);
  });

  it('enforces A03 §4 evidence prerequisite & reportActor !== confirmActor separation', async () => {
    const fx = new FixtureHumanApiClient();
    const detail = await fx.getTaskDetail('tenant_northstar', 'task_cancel_demo');

    // Confirming settled without human verification evidence fails
    await expect(
      fx.submitAuthorizedCleanupAction('tenant_northstar', 'task_cancel_demo', {
        operationKey: 'op_confirm_no_evidence',
        expectedTaskRevision: detail.task.revision,
        action: 'reviewer_confirmation',
        externalEffects: 'settled',
        reason: '无证据尝试结清',
      }),
    ).rejects.toMatchObject({ code: 'CLEANUP_EVIDENCE_REQUIRED' });

    // Record human verification (does NOT auto-settle!)
    const afterVerify = await fx.recordHumanVerification('tenant_northstar', 'task_cancel_demo', {
      operationKey: 'op_hv_1',
      expectedTaskRevision: detail.task.revision,
      externalEffects: 'settled',
      conclusion: '已登录银行回单系统确认第 3 笔导出任务已终止无副作用',
    });
    expect(afterVerify.task.cancellationCleanupStatus).toBe('cleanup_pending');

    // Now grant report role to human_owner, then attempt reviewer_confirmation as same human_owner -> MUST FAIL
    const afterGrant = await fx.grantCleanupRole('tenant_northstar', 'task_cancel_demo', {
      operationKey: 'op_grant_self_report',
      expectedTaskRevision: afterVerify.task.revision,
      role: 'report',
      substituteActor: { kind: 'human_owner' },
      reason: '测试同主体双签拦截',
      incapacityEvidence: '测试依据',
    });

    await expect(
      fx.submitAuthorizedCleanupAction('tenant_northstar', 'task_cancel_demo', {
        operationKey: 'op_self_confirm',
        expectedTaskRevision: afterGrant.task.revision,
        action: 'reviewer_confirmation',
        externalEffects: 'settled',
        reason: '尝试同主体双签',
        verificationRecordId: afterVerify.cancellationRecord?.humanVerifications[0].verificationRecordId,
      }),
    ).rejects.toMatchObject({ code: 'CLEANUP_SEPARATION_VIOLATION' });
  });
});
