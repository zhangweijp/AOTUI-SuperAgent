import { describe, expect, it } from 'vitest';
import type {
  AgentActivitySummary,
  BlockingReason,
  HostRuntimeStatus,
  RootTaskDeliveryStage,
} from '../src/renderer/contracts/api';
import {
  BLOCKING_REASON_MAP,
  canResumeGovernanceAgent,
  describeBlockingReason,
  describeDeliveryStage,
  describeHostStatus,
  formatTaskStatusLabel,
  isExhaustedProviderRetryBlocking,
  isRecoverableModelFailureBlocking,
  shouldIncludeAgentInNeedsYou,
} from '../src/renderer/contracts/status-mapping';

const ALL_BLOCKING_REASONS: BlockingReason[] = [
  'none',
  'waiting_permit',
  'waiting_worker_capacity',
  'provider_retrying',
  'provider_auth_or_config_error',
  'app_unavailable_retrying',
  'context_blocked',
  'recovery_blocked',
  'resource_blocked',
  'admin_paused',
  'revocation_converging',
  'offline_unknown',
];

const ALL_DELIVERY_STAGES: RootTaskDeliveryStage[] = [
  'in_execution',
  'cleanup_pending',
  'accepted_awaiting_chief_delivery',
  'cancelled_awaiting_chief_delivery',
  'delivery_pending',
  'delivery_stopped',
  'delivery_unknown',
  'delivered',
];

function makeActivity(overrides: Partial<AgentActivitySummary>): AgentActivitySummary {
  return {
    employeeId: 'emp_1',
    agentId: 'agt_1',
    displayName: '测试员工',
    role: 'executor',
    employmentStatus: 'active',
    hostStatus: { primary: 'Dormant' },
    blockingReason: 'none',
    pendingAttentionCount: 0,
    associatedTasks: [],
    asOf: '2026-12-10T12:00:00.000Z',
    ...overrides,
  };
}

describe('HC-04 deterministic runtime, blockingReason & deliveryStage mapping', () => {
  it('maps all 8 HostRuntimeStatus combinations without mislabeling OfflineUnknown or Running', () => {
    const cases: HostRuntimeStatus[] = [
      { primary: 'Dormant' },
      { primary: 'Activating' },
      { primary: 'Resident', substate: 'WaitingPermit' },
      { primary: 'Resident', substate: 'Running' },
      { primary: 'Resident', substate: 'HotIdle' },
      { primary: 'Closing' },
      { primary: 'ResourceBlocked' },
      { primary: 'OfflineUnknown' },
    ];
    for (const c of cases) {
      const p = describeHostStatus(c);
      expect(p.overviewLabel.length).toBeGreaterThan(0);
      expect(p.chiefBarLabel.length).toBeGreaterThan(0);
      expect(p.inspectorLabel.length).toBeGreaterThan(0);
    }
    expect(describeHostStatus({ primary: 'OfflineUnknown' }).overviewLabel).not.toContain('休眠');
    expect(describeHostStatus({ primary: 'Resident', substate: 'Running' }).overviewLabel).toBe(
      '正在运行',
    );
  });

  it('defines deterministic UI copy & Needs You rules for all 12 BlockingReasons', () => {
    expect(Object.keys(BLOCKING_REASON_MAP)).toHaveLength(12);
    for (const reason of ALL_BLOCKING_REASONS) {
      const p = describeBlockingReason(reason);
      expect(p.overviewLabel.length).toBeGreaterThan(0);
      expect(p.inspectorDetail.length).toBeGreaterThan(0);
    }

    // Always-intervention reasons enter Needs You immediately
    for (const critical of [
      'provider_auth_or_config_error',
      'context_blocked',
      'recovery_blocked',
      'resource_blocked',
      'offline_unknown',
    ] as const) {
      expect(shouldIncludeAgentInNeedsYou(makeActivity({ blockingReason: critical }))).toBe(true);
    }

    // Transient / normal queueing reasons do not spam Needs You
    for (const nonBlocking of [
      'none',
      'waiting_permit',
      'waiting_worker_capacity',
      'provider_retrying',
      'app_unavailable_retrying',
      'revocation_converging',
    ] as const) {
      expect(shouldIncludeAgentInNeedsYou(makeActivity({ blockingReason: nonBlocking }))).toBe(false);
    }

    // admin_paused enters Needs You ONLY if there is pending work or an unsettled associated task
    expect(
      shouldIncludeAgentInNeedsYou(
        makeActivity({ blockingReason: 'admin_paused', pendingAttentionCount: 0, associatedTasks: [] }),
      ),
    ).toBe(false);
    expect(
      shouldIncludeAgentInNeedsYou(
        makeActivity({ blockingReason: 'admin_paused', pendingAttentionCount: 1 }),
      ),
    ).toBe(true);
    expect(
      shouldIncludeAgentInNeedsYou(
        makeActivity({
          blockingReason: 'admin_paused',
          associatedTasks: [
            {
              taskId: 't1',
              title: '未结任务',
              relation: 'assignee',
              status: 'assigned',
              cancellationCleanupStatus: null,
            },
          ],
        }),
      ),
    ).toBe(true);
  });

  it('maps all deliveryStages and never fabricates delivered/pending when deliveryReceipt is null', () => {
    for (const stage of ALL_DELIVERY_STAGES) {
      const receipt =
        stage === 'delivered'
          ? {
              receiptId: 'r1',
              rootTaskId: 't1',
              terminalRevision: 2,
              status: 'delivered' as const,
              updatedAt: '2026-12-10T12:00:00.000Z',
            }
          : stage === 'delivery_pending'
            ? {
                receiptId: 'r2',
                rootTaskId: 't1',
                terminalRevision: 2,
                status: 'pending' as const,
                updatedAt: '2026-12-10T12:00:00.000Z',
              }
            : null;
      const p = describeDeliveryStage(stage, receipt);
      expect(p.overviewLabel.length).toBeGreaterThan(0);
    }

    // Guardrail: stage=delivered with receipt=null MUST NOT render as 已交付
    expect(describeDeliveryStage('delivered', null).overviewLabel).toBe('待交付');
    expect(describeDeliveryStage('delivery_stopped', null).overviewLabel).toContain('停止交付');
    expect(describeDeliveryStage('delivery_pending', null).overviewLabel).toBe('待交付');
  });

  it('distinguishes 429 rate-limit and 502/503 upstream unavailability from 401/403 auth errors', () => {
    const rateLimited = describeBlockingReason(
      'provider_auth_or_config_error',
      'PROVIDER_HTTP_429_RETRIES_EXHAUSTED',
    );
    expect(rateLimited.tone).toBe('warning');
    expect(rateLimited.overviewLabel).toBe('模型限流');
    expect(rateLimited.chiefBarLabel).toContain('模型服务限流');
    expect(rateLimited.inspectorDetail).toContain('自动重试已停止');

    for (const detail of [
      'PROVIDER_HTTP_502_RETRIES_EXHAUSTED',
      'PROVIDER_HTTP_503_RETRIES_EXHAUSTED',
    ]) {
      const unavailable = describeBlockingReason('provider_auth_or_config_error', detail);
      expect(unavailable.tone).toBe('warning');
      expect(unavailable.overviewLabel).toBe('模型不可用');
      expect(unavailable.chiefBarLabel).toContain('模型服务暂不可用');
      expect(unavailable.inspectorDetail).toContain('自动重试已停止');
    }

    const authErr = describeBlockingReason('provider_auth_or_config_error', 'HTTP 401 Unauthorized');
    expect(authErr.tone).toBe('danger');
    expect(authErr.overviewLabel).toBe('认证失败');
    expect(describeBlockingReason('provider_auth_or_config_error', 'PROVIDER_HTTP_401').overviewLabel).toBe('认证失败');
    expect(describeBlockingReason('provider_auth_or_config_error').overviewLabel).toBe('配置错误');
  });

  it('enables resume for a pause, unfinished close or exhausted retries and respects model isolation', () => {
    const makeGovAgent = (
      paused: boolean,
      activityOverrides: Partial<AgentActivitySummary>,
    ) => ({
      operationalControl: {
        paused,
        pauseReason: paused ? 'manual pause' : null,
        recoveryBlocked: false,
        recoveryBlockReason: null,
        revocationConverging: false,
        controlRevision: 1,
      },
      activity: makeActivity(activityOverrides),
    });

    const closing = makeGovAgent(false, {
      hostStatus: { primary: 'ResourceBlocked' },
      blockingReason: 'resource_blocked',
      blockingDetail: 'RESOURCE_DRAIN_UNCONFIRMED',
    });
    expect(canResumeGovernanceAgent(closing)).toBe(true);
    expect(describeBlockingReason('resource_blocked').inspectorDetail).not.toContain('resourcesReleased');
    expect(describeBlockingReason('admin_paused').overviewLabel).toBe('已暂停');
    expect(canResumeGovernanceAgent({
      ...closing, operationalControl: { ...closing.operationalControl, modelCutoverPending: true },
    })).toBe(false);

    // 1. Exhausted 429 / 502 / 503 with paused=false and nextRetryAt=null -> resumable
    for (const code of [
      'PROVIDER_HTTP_429_RETRIES_EXHAUSTED',
      'PROVIDER_HTTP_502_RETRIES_EXHAUSTED',
      'PROVIDER_HTTP_503_RETRIES_EXHAUSTED',
    ]) {
      const agent = makeGovAgent(false, {
        blockingReason: 'provider_auth_or_config_error',
        blockingDetail: code,
        nextRetryAt: null,
      });
      expect(isExhaustedProviderRetryBlocking(agent.activity)).toBe(true);
      expect(canResumeGovernanceAgent(agent)).toBe(true);
    }

    // 2. Auto-backing-off (provider_retrying with nextRetryAt) -> NOT directly resumable
    const retrying = makeGovAgent(false, {
      blockingReason: 'provider_retrying',
      blockingDetail: 'PROVIDER_HTTP_429',
      nextRetryAt: '2026-12-10T22:24:05.000Z',
    });
    expect(isExhaustedProviderRetryBlocking(retrying.activity)).toBe(false);
    expect(canResumeGovernanceAgent(retrying)).toBe(false);

    // 3. Guard: even with exhausted code, if nextRetryAt is still set -> NOT directly resumable
    const scheduledExhausted = makeGovAgent(false, {
      blockingReason: 'provider_auth_or_config_error',
      blockingDetail: 'PROVIDER_HTTP_429_RETRIES_EXHAUSTED',
      nextRetryAt: '2026-12-10T22:24:05.000Z',
    });
    expect(isExhaustedProviderRetryBlocking(scheduledExhausted.activity)).toBe(false);
    expect(canResumeGovernanceAgent(scheduledExhausted)).toBe(false);

    // 4. Auth/config errors (401/403/404) with paused=false -> NOT directly resumable
    for (const code of ['PROVIDER_HTTP_401', 'PROVIDER_HTTP_403', 'PROVIDER_HTTP_404']) {
      const authBlocked = makeGovAgent(false, {
        blockingReason: 'provider_auth_or_config_error',
        blockingDetail: code,
        nextRetryAt: null,
      });
      expect(isExhaustedProviderRetryBlocking(authBlocked.activity)).toBe(false);
      expect(canResumeGovernanceAgent(authBlocked)).toBe(false);
    }

    // 5. Normal healthy agent -> NOT resumable
    const healthy = makeGovAgent(false, {
      blockingReason: 'none',
      blockingDetail: null,
      nextRetryAt: null,
    });
    expect(isExhaustedProviderRetryBlocking(healthy.activity)).toBe(false);
    expect(canResumeGovernanceAgent(healthy)).toBe(false);

    // 6. Explicitly admin-paused agent -> resumable
    const paused = makeGovAgent(true, {
      blockingReason: 'admin_paused',
      blockingDetail: 'manual pause',
      nextRetryAt: null,
    });
    expect(isExhaustedProviderRetryBlocking(paused.activity)).toBe(false);
    expect(canResumeGovernanceAgent(paused)).toBe(true);
    expect(canResumeGovernanceAgent({
      ...paused, operationalControl: { ...paused.operationalControl, modelCutoverPending:true },
    })).toBe(false);
  });

  it('describes E_MODEL_RESPONSE_INVALID and exhausted transport interruptions accurately instead of context_blocked, and enables governance resume', () => {
    const invalidExhausted = describeBlockingReason(
      'provider_auth_or_config_error',
      'E_MODEL_RESPONSE_INVALID:empty_final_text',
    );
    expect(invalidExhausted.tone).toBe('danger');
    expect(invalidExhausted.overviewLabel).toBe('模型响应异常');
    expect(invalidExhausted.inspectorDetail).toContain('模型返回空白正文');
    expect(invalidExhausted.chiefBarLabel).not.toContain('上下文窗口受阻');
    expect(invalidExhausted.inspectorDetail).toContain('非上下文窗口超限');

    const legacyContext = describeBlockingReason('context_blocked', 'E_MODEL_RESPONSE_INVALID');
    expect(legacyContext.chiefBarLabel).not.toContain('上下文窗口受阻');
    expect(legacyContext.overviewLabel).toContain('模型响应异常');

    const invalidRetrying = describeBlockingReason(
      'provider_retrying',
      'E_MODEL_RESPONSE_INVALID:invalid_tool_arguments',
    );
    expect(invalidRetrying.tone).toBe('warning');
    expect(invalidRetrying.defaultNeedsYou).toBe('never');
    expect(invalidRetrying.overviewLabel).toBe('响应重试中');
    expect(invalidRetrying.inspectorDetail).toContain('JSON 格式损坏');

    const transportExhausted = describeBlockingReason(
      'provider_auth_or_config_error',
      'E_TRANSPORT_UNCERTAIN',
    );
    expect(transportExhausted.tone).toBe('warning');
    expect(transportExhausted.overviewLabel).toContain('传输中断');

    const wire = describeBlockingReason('recovery_blocked', 'E_WIRE_UNVERIFIED');
    expect(wire.chiefBarLabel).toContain('模型请求校验失败');
    expect(wire.overviewLabel).toBe('校验失败');
    expect(wire.chiefBarLabel).toContain('后续处理已暂停');
    expect(wire.inspectorDetail).toContain('此前已发送的消息仍然有效');
    expect(describeBlockingReason('app_unavailable_retrying', 'E_WIRE_UNVERIFIED').chiefBarLabel)
      .toContain('正在重试');
    expect(describeBlockingReason('recovery_blocked', 'HOST_RECOVERY_REQUIRED').overviewLabel)
      .toBe('恢复受阻');

    const trueBudget = describeBlockingReason('context_blocked', 'MODEL_INPUT_BUDGET_EXCEEDED');
    expect(trueBudget.chiefBarLabel).toContain('上下文窗口受阻');

    const makeGovAgent = (activityOverrides: Partial<AgentActivitySummary>) => ({
      operationalControl: {
        paused: false,
        pauseReason: null,
        recoveryBlocked: false,
        recoveryBlockReason: null,
        revocationConverging: false,
        controlRevision: 1,
      },
      activity: makeActivity(activityOverrides),
    });

    for (const detail of [
      'E_MODEL_RESPONSE_INVALID',
      'E_MODEL_RESPONSE_INVALID:empty_final_text',
      'E_TRANSPORT_UNCERTAIN',
      'E_RESPONSE_INTERRUPTED',
    ]) {
      const blocked = makeGovAgent({
        blockingReason: 'provider_auth_or_config_error',
        blockingDetail: detail,
        nextRetryAt: null,
      });
      expect(isRecoverableModelFailureBlocking(blocked.activity)).toBe(true);
      expect(canResumeGovernanceAgent(blocked)).toBe(true);
    }

    const budgetBlocked = makeGovAgent({
      blockingReason: 'context_blocked',
      blockingDetail: 'MODEL_INPUT_BUDGET_EXCEEDED',
      nextRetryAt: null,
    });
    expect(isRecoverableModelFailureBlocking(budgetBlocked.activity)).toBe(false);
    expect(canResumeGovernanceAgent(budgetBlocked)).toBe(false);
  });
});

it('keeps a task hold distinct from review, Host pause, and terminal facts', () => {
  expect(formatTaskStatusLabel('assigned', true)).toBe('任务暂缓');
  expect(formatTaskStatusLabel('pending_review', true)).toBe('任务暂缓');
  expect(formatTaskStatusLabel('pending_review')).toBe('待验收');
  expect(formatTaskStatusLabel('accepted', true)).toBe('已验收');
  expect(formatTaskStatusLabel('cancelled', true)).toBe('取消');
});

it('shows a failed summary as recoverable context pressure, including legacy app errors',()=>{
  for(const detail of ['E_SUMMARY_OUTPUT','E_SUMMARY_NOT_SMALLER']){
    for(const reason of ['app_unavailable_retrying','context_blocked'] as const){
      const view=describeBlockingReason(reason,detail);
      expect(view.overviewLabel).toBe('压缩未完成');
      expect(view.chiefBarLabel).toContain('上下文压缩');
      expect(view.chiefBarLabel).not.toContain('业务应用');
    }
    expect(isRecoverableModelFailureBlocking({blockingDetail:detail,blockingReason:'context_blocked',nextRetryAt:null})).toBe(true);
  }
});
