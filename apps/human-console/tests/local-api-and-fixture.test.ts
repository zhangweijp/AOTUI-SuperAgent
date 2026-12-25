import { describe, expect, it, vi } from 'vitest';
import type { CreateCompanyInput, EditCompanyInput } from '../src/renderer/contracts/api';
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
      ['GET', '/api/v1/system/bootstrap-status'],
      ['POST', '/api/v1/companies'],
    ]);
    expect(calls.filter(({ method }) => method === 'GET').every(({ body }) => body === undefined)).toBe(true);
    expect(calls.filter(({ method }) => method === 'POST').map(({ body }) => body)).toEqual([
      JSON.stringify(overrideDraft), JSON.stringify(overrideDraft), JSON.stringify(companyDraft),
    ]);
  });

  it('maps the stored draft to the v20 initial positions and replays the same operation', async () => {
    const bodies: unknown[] = [];
    const client = new LocalHumanApiClient('http://127.0.0.1:43120/api/v1', async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('bootstrap-status')) {
        return Response.json({ supportsRoleModelProfileIds: true, supportsV20Organization: true });
      }
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ status: 'unknown' });
    });

    await client.createCompany(overrideDraft);
    await client.createCompany(overrideDraft);
    const expected = {
      operationKey: companyDraft.operationKey, name: companyDraft.name, overview: companyDraft.overview,
      modelProfileId: companyDraft.modelProfileId, employeeNames: { companyHead: '甲', orgDesignHead: '乙', generalExecutor: '丙' },
      unitNames: { rapidResponse: '交付部' },
      roleModelProfileIds: { companyHead: 'original-chief', generalExecutor: 'original-executor' },
    };
    expect(bodies).toEqual([expected, expected]);
    expect(overrideDraft.employeeNames).toEqual({ chief: '甲', router: '乙', executor: '丙' });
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

it('keeps department delegation separate from direct creation after an unknown response', async () => {
  const requests: Array<{path: string; body: unknown}> = [];
  const client = new LocalHumanApiClient('http://127.0.0.1:43120/api/v1', async (url, init) => {
    requests.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) });
    if (requests.length === 2) throw new Error('Lost reply');
    return Response.json({ operationId: 'department-1', state: 'ready' });
  });
  const policy = { unitIds: [], createUnitParentIds: ['company'], apps: ['office'],
    modelProfileId: 'profile', maxActive: 3, maxCreatesPerDay: 1 };
  await client.configureStaffingPolicy('a/b', { employeeId: 'chief', controlRevision: 4, policy }, 'grant');
  const approval = { taskId: 'plan', submissionId: 'exact-submission', reqVersion: 2 };
  const run = () => client.executeDepartmentDecision('a/b', approval, 'original');
  await expect(run()).rejects.toMatchObject({ code: 'HOST_UNAVAILABLE' });
  await expect(run()).resolves.toBe('ready');
  const base = '/api/v1/tenants/a%2Fb/organization';
  expect(requests[0]).toEqual({ path: base + '/employees/chief/staffing-authorization',
    body: { expectedControlRevision: 4, policy, operationKey: 'grant' } });
  expect(requests.slice(1)).toEqual(Array(2).fill({ path: base + '/departments',
    body: { mode: 'owner_delegate', operationKey: 'original', approval } }));
});

describe('Company profile editing', () => {
  it('sends the unchanged intent to the pinned company path on retry', async () => {
    const source: EditCompanyInput = { operationKey: 'edit-original', expectedRevision: 3, name: '北辰', overview: '  # 原样保留\n' };
    const calls: Array<[string, string | undefined, BodyInit | null | undefined]> = [];
    const client = new LocalHumanApiClient('http://127.0.0.1:43120/api/v1', async (input, init) => {
      calls.push([new URL(String(input)).pathname, init?.method, init?.body]);
      if (calls.length === 1) throw new Error('Simulated missing reply');
      return Response.json({ tenantId: 'original/company', revision: 4, name: source.name, overview: source.overview });
    });
    await expect(client.editCompany('original/company', source)).rejects.toMatchObject({ code: 'HOST_UNAVAILABLE' });
    await expect(client.editCompany('original/company', source)).resolves.toMatchObject({ revision: 4 });
    expect(calls).toEqual(Array.from({ length: 2 }, () => [
      '/api/v1/tenants/original%2Fcompany/organization/company', 'POST', JSON.stringify(source),
    ]));
  });

  it('pins ordinary text edits to one tenant/target/revision and does not repurpose a key', async () => {
    const fx = new FixtureHumanApiClient();
    const { companies: [first, other] } = await fx.getBootstrapStatus();
    const current = await fx.getOrganization(first.tenantId);
    const department = current.departments[0]!;
    const target = { entity_type: 'department' as const, id: department.departmentId };
    const intent = { operationKey: 'dept-text', expectedRevision: department.revision!, target, text: '  **Review receipts.**\n' };
    const [one, repeated] = await Promise.all([
      fx.editOrganizationText(first.tenantId, intent), fx.editOrganizationText(first.tenantId, intent),
    ]);
    expect(one).toEqual({ revision: 2 });
    expect(repeated).toEqual(one);
    await expect(fx.editOrganizationText(other.tenantId, intent)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(fx.editOrganizationText(first.tenantId, { ...intent, operationKey: 'other', text: '' })).rejects
      .toMatchObject({ code: 'REVISION_CONFLICT' });
    const chief = current.chief!;
    await expect(fx.editOrganizationText(first.tenantId, { ...intent, target: { entity_type: 'employee', id: chief.employeeId } }))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect((await fx.getOrganization(first.tenantId)).departments[0]).toMatchObject({ revision: 2, overview: intent.text });
    expect((await fx.getEmployeeInspector(first.tenantId, chief.employeeId)).profile.profileRevision).toBe(1);
  });

  it('keeps edits tenant-scoped, returns the original receipt, and rejects an old revision', async () => {
    const fx = new FixtureHumanApiClient();
    const { companies } = await fx.getBootstrapStatus();
    const [first, other] = companies;
    expect(first.revision).toBe(1);
    const request = { operationKey: 'edit-same-key', expectedRevision: 1, name: '北辰', overview: '  # 初版\n' };
    const receipt = await fx.editCompany(first.tenantId, request);
    expect(receipt).toMatchObject({ revision: 2, overview: request.overview });
    expect((await fx.getOrganization(other.tenantId)).tenant).toEqual(other);
    const editedAgain = await fx.editCompany(first.tenantId, {
      ...request, operationKey: 'later-edit', expectedRevision: 2, name: '北辰复核',
    });
    expect(editedAgain.revision).toBe(3);
    await expect(fx.editCompany(first.tenantId, request)).resolves.toEqual(receipt);
    await expect(fx.editCompany(first.tenantId, { ...request, name: '异参' }))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(fx.editCompany(first.tenantId, { ...request, operationKey: 'new-stale-edit' }))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect((await fx.getOrganization(first.tenantId)).tenant).toEqual(editedAgain);
    expect((await fx.getCompanyOverview(first.tenantId)).tenant).toEqual(editedAgain);
    expect((await fx.getBootstrapStatus()).companies.find((company) => company.tenantId === first.tenantId)).toEqual(editedAgain);
  });
});

describe('pending company draft', () => {
  it.each([true, false])('reopens the wizard with the original operation and role IDs (initial setup: %s)', async (initial) => {
    const values = new Map<string, string>();
    const oldChoices = JSON.stringify({ selected: 'old-model', split: true, planning: 'old-plan' });
    values.set('human-console:v1:first-models', oldChoices);
    values.set('human-console:v1:active-tenant', 'other-tenant');
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    try {
      for (const input of [companyDraft, overrideDraft]) {
        const draft = initial ? { ...input, initialSetup: true as const } : input;
        vi.resetModules();
        const { useUiStore } = await import('../src/renderer/stores/ui-preferences');
        useUiStore.getState().setPendingProvisioningDraft(draft);
        vi.resetModules();
        const { useUiStore: reopened } = await import('../src/renderer/stores/ui-preferences');
        expect(reopened.getState().launcherView).toBe('wizard');
        expect(reopened.getState().pendingProvisioningDraft).toEqual(draft);
        reopened.getState().openLauncherModels('wizard');
        expect(reopened.getState().launcherReturnView).toBe('wizard');
        expect(reopened.getState().pendingProvisioningDraft).toEqual(draft);
        reopened.getState().setPendingProvisioningDraft(null);
        expect(reopened.getState().pendingProvisioningDraft).toBeNull();
        expect(values.has('human-console:v1:pending-provisioning')).toBe(false);
        vi.resetModules();
        const { useUiStore: cleared } = await import('../src/renderer/stores/ui-preferences');
        expect(cleared.getState().pendingProvisioningDraft).toBeNull();
        expect(cleared.getState().launcherView).toBeNull();
        expect(cleared.getState().activeTenantId).toBe('other-tenant');
        expect(values.get('human-console:v1:first-models')).toBe(oldChoices);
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
