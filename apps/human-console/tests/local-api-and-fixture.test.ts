import { describe, expect, it } from 'vitest';
import { FixtureHumanApiClient } from '../src/renderer/services/fixture-client';
import { ApiClientError, LocalHumanApiClient } from '../src/renderer/services/local-api-client';

describe('LocalHumanApiClient route parity & security', () => {
  it('refuses non-127.0.0.1 base URLs', () => {
    expect(() => new LocalHumanApiClient('http://10.0.0.5:43120/api/v1')).toThrow();
    expect(() => new LocalHumanApiClient('https://127.0.0.1:43120/api/v1')).toThrow();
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

describe('FixtureHumanApiClient idempotency & A03 §4 invariants', () => {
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
