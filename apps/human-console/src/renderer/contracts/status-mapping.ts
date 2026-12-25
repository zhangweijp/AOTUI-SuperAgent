import type {
  AgentActivitySummary,
  BlockingReason,
  EmployeeRole,
  GovernanceAgentHostState,
  HostRuntimeStatus,
  HumanDeliveryReceipt,
  RootTaskDeliveryStage,
  TaskStatus,
} from './api';
import { existsInLocale, tNs } from '../i18n';
import { formatFullDateTime, formatShortDateTime } from '../i18n/format';

export type StatusTone = 'neutral' | 'info' | 'brand' | 'queued' | 'success' | 'warning' | 'danger';

type Activity = Pick<AgentActivitySummary, 'hostStatus' | 'blockingReason'> & Partial<AgentActivitySummary>;
type Control = Partial<GovernanceAgentHostState['operationalControl']>;

const presence = {
  standby: { tone: 'success', catState: 'idle' },
  working: { tone: 'info', catState: 'working' },
  queued: { tone: 'queued', catState: 'idle' },
  error: { tone: 'danger', catState: 'error' },
  stopped: { tone: 'neutral', catState: 'sleeping' },
  loading: { tone: 'neutral', catState: 'idle' },
} as const;

export function deriveAgentPanelStatus(activity?: Activity | null, paused?: boolean, control?: Control) {
  const host = activity?.hostStatus;
  const reason = activity?.blockingReason ?? 'none';
  const stopped = paused || control?.paused || control?.stopped || reason === 'admin_paused';
  const verify = (activity?.pendingRecoveryCount ?? control?.pendingRecoveryCount ?? 0) > 0 ||
    activity?.blockingDetail === 'E_TRANSPORT_UNCERTAIN';
  const failed = control?.recoveryBlocked || host?.primary === 'ResourceBlocked' || host?.primary === 'OfflineUnknown' ||
    ['recovery_blocked', 'resource_blocked', 'offline_unknown', 'provider_auth_or_config_error', 'context_blocked'].includes(reason) ||
    (reason === 'app_unavailable_retrying' && activity?.nextRetryAt === null);
  const waiting = activity?.queuedForWork || host?.primary === 'Activating' ||
    host?.substate === 'WaitingPermit' || ['waiting_permit', 'waiting_worker_capacity', 'provider_retrying',
      'app_unavailable_retrying', 'revocation_converging'].includes(reason);
  const kind = stopped ? 'stopped' : verify || failed ? 'error' : !host ? 'loading'
    : waiting ? 'queued' : host.substate === 'Running' ? 'working' : 'standby';

  const warning = verify ? tNs('status', 'agentPanel.verificationNeeded')
    : failed && stopped ? tNs('status', 'agentPanel.envNeedsAttention') : undefined;
  const title = warning ?? (reason !== 'none' && reason !== 'admin_paused'
    ? describeBlockingReason(reason, activity?.blockingDetail).inspectorDetail
    : failed && host ? describeHostStatus(host).inspectorLabel : undefined);
  return { kind, ...presence[kind], label: tNs('status', 'agentPanel.' + kind), pulse: kind === 'working', title, warning };
}

export type AgentPresence = ReturnType<typeof deriveAgentPanelStatus>;

export interface HostStatusPresentation {
  tone: StatusTone;
  overviewLabel: string;
  chiefBarLabel: string;
  inspectorLabel: string;
}

export interface BlockingReasonPresentation {
  tone: StatusTone;
  priority: 0 | 1 | 2 | 3 | 4;
  overviewLabel: string;
  chiefBarLabel: string;
  inspectorDetail: string;
  defaultNeedsYou: 'always' | 'conditional' | 'never';
}

export interface DeliveryStagePresentation {
  tone: StatusTone;
  overviewLabel: string;
  chiefCardLabel: string;
  taskDetailLabel: string;
  needsYouByDefault: 'always' | 'conditional' | 'never';
}

export function formatRoleLabel(role: EmployeeRole): string {
  return tNs('status', `roles.${role}`);
}

export function formatTaskStatusLabel(status: TaskStatus, held?: true): string {
  if (held === true && status !== 'accepted' && status !== 'cancelled') {
    return tNs('status', 'taskStatus.held');
  }
  return tNs('status', `taskStatus.${status}`);
}

export function describeHostStatus(
  status: HostRuntimeStatus,
  pendingAttentionCount = 0,
): HostStatusPresentation {
  if (status.primary === 'Resident') {
    switch (status.substate) {
      case 'WaitingPermit':
        return {
          tone: 'info',
          overviewLabel: tNs('status', 'host.waitingPermit.overview'),
          chiefBarLabel: tNs('status', 'host.waitingPermit.chiefBar'),
          inspectorLabel: tNs('status', 'host.waitingPermit.inspector'),
        };
      case 'Running':
        return {
          tone: 'brand',
          overviewLabel: tNs('status', 'host.running.overview'),
          chiefBarLabel: tNs('status', 'host.running.chiefBar'),
          inspectorLabel: tNs('status', 'host.running.inspector'),
        };
      case 'HotIdle':
        return {
          tone: 'success',
          overviewLabel: tNs('status', 'host.hotIdle.overview'),
          chiefBarLabel: tNs('status', 'host.hotIdle.chiefBar'),
          inspectorLabel: tNs('status', 'host.hotIdle.inspector'),
        };
    }
  }

  switch (status.primary) {
    case 'Dormant':
      return {
        tone: 'neutral',
        overviewLabel: tNs(
          'status',
          pendingAttentionCount > 0 ? 'host.dormant.overviewPending' : 'host.dormant.overview',
        ),
        chiefBarLabel: tNs('status', 'host.dormant.chiefBar'),
        inspectorLabel: tNs('status', 'host.dormant.inspector'),
      };
    case 'Activating':
      return {
        tone: 'info',
        overviewLabel: tNs('status', 'host.activating.overview'),
        chiefBarLabel: tNs('status', 'host.activating.chiefBar'),
        inspectorLabel: tNs('status', 'host.activating.inspector'),
      };
    case 'Closing':
      return {
        tone: 'neutral',
        overviewLabel: tNs('status', 'host.closing.overview'),
        chiefBarLabel: tNs('status', 'host.closing.chiefBar'),
        inspectorLabel: tNs('status', 'host.closing.inspector'),
      };
    case 'ResourceBlocked':
      return {
        tone: 'danger',
        overviewLabel: tNs('status', 'host.resourceBlocked.overview'),
        chiefBarLabel: tNs('status', 'host.resourceBlocked.chiefBar'),
        inspectorLabel: tNs('status', 'host.resourceBlocked.inspector'),
      };
    case 'OfflineUnknown':
      return {
        tone: 'danger',
        overviewLabel: tNs('status', 'host.offlineUnknown.overview'),
        chiefBarLabel: tNs('status', 'host.offlineUnknown.chiefBar'),
        inspectorLabel: tNs('status', 'host.offlineUnknown.inspector'),
      };
  }
}

function makeBlockingPresentation(
  reason: BlockingReason,
  tone: StatusTone,
  priority: 0 | 1 | 2 | 3 | 4,
  defaultNeedsYou: 'always' | 'conditional' | 'never',
): BlockingReasonPresentation {
  return {
    tone,
    priority,
    defaultNeedsYou,
    get overviewLabel() {
      return tNs('status', `blocking.${reason}.overview`);
    },
    get chiefBarLabel() {
      return tNs('status', `blocking.${reason}.chiefBar`);
    },
    get inspectorDetail() {
      return tNs('status', `blocking.${reason}.inspector`);
    },
  };
}

export const BLOCKING_REASON_MAP: Record<BlockingReason, BlockingReasonPresentation> = {
  none: makeBlockingPresentation('none', 'neutral', 4, 'never'),
  waiting_permit: makeBlockingPresentation('waiting_permit', 'info', 3, 'never'),
  waiting_worker_capacity: makeBlockingPresentation('waiting_worker_capacity', 'info', 3, 'never'),
  provider_retrying: makeBlockingPresentation('provider_retrying', 'warning', 3, 'never'),
  provider_auth_or_config_error: makeBlockingPresentation('provider_auth_or_config_error', 'danger', 1, 'always'),
  app_unavailable_retrying: makeBlockingPresentation('app_unavailable_retrying', 'warning', 3, 'never'),
  context_blocked: makeBlockingPresentation('context_blocked', 'danger', 1, 'always'),
  recovery_blocked: makeBlockingPresentation('recovery_blocked', 'danger', 1, 'always'),
  resource_blocked: makeBlockingPresentation('resource_blocked', 'danger', 1, 'always'),
  admin_paused: makeBlockingPresentation('admin_paused', 'warning', 2, 'conditional'),
  revocation_converging: makeBlockingPresentation('revocation_converging', 'warning', 3, 'never'),
  offline_unknown: makeBlockingPresentation('offline_unknown', 'danger', 0, 'always'),
};

function describeModelResponseInvalid(
  reason: BlockingReason,
  validationReason?: string,
): BlockingReasonPresentation {
  const detailText = validationReason
    ? existsInLocale('status', `modelResponseReasons.${validationReason}`, 'zh-CN')
      ? tNs('status', `modelResponseReasons.${validationReason}`)
      : tNs('status', 'blocking.modelResponse.unknownCheck', { reason: validationReason })
    : tNs('status', 'blocking.modelResponse.genericDetail');
  const retrying = reason === 'provider_retrying';
  return {
    tone: retrying ? 'warning' : 'danger',
    priority: retrying ? 3 : 1,
    overviewLabel: tNs(
      'status',
      retrying ? 'blocking.modelResponse.retryingOverview' : 'blocking.modelResponse.stoppedOverview',
    ),
    chiefBarLabel: tNs(
      'status',
      retrying ? 'blocking.modelResponse.retryingChiefBar' : 'blocking.modelResponse.stoppedChiefBar',
      { detail: detailText },
    ),
    inspectorDetail: tNs(
      'status',
      retrying ? 'blocking.modelResponse.retryingInspector' : 'blocking.modelResponse.stoppedInspector',
      { detail: detailText },
    ),
    defaultNeedsYou: retrying ? 'never' : 'always',
  };
}

const EXHAUSTED_PROVIDER_RETRY_PATTERN = /^PROVIDER_HTTP_(?:429|502|503)_RETRIES_EXHAUSTED$/;
const RECOVERABLE_MODEL_FAILURE_PATTERN =
  /^(?:E_SUMMARY_[A-Z_]+|E_MODEL_RESPONSE_INVALID(?::[a-z0-9_]+)?|E_TRANSPORT_UNCERTAIN|E_RESPONSE_INTERRUPTED)$/;

export function isExhaustedProviderRetryBlocking(
  activity: Pick<AgentActivitySummary, 'blockingReason' | 'blockingDetail' | 'nextRetryAt'>,
): boolean {
  if (activity.blockingReason !== 'provider_auth_or_config_error') return false;
  if (activity.nextRetryAt) return false;
  return Boolean(
    activity.blockingDetail && EXHAUSTED_PROVIDER_RETRY_PATTERN.test(activity.blockingDetail.trim()),
  );
}

export function isRecoverableModelFailureBlocking(
  activity: Pick<AgentActivitySummary, 'blockingReason' | 'blockingDetail' | 'nextRetryAt'>,
): boolean {
  if (
    activity.blockingReason !== 'provider_auth_or_config_error' &&
    activity.blockingReason !== 'context_blocked'
  ) {
    return false;
  }
  if (activity.nextRetryAt) return false;
  return Boolean(
    activity.blockingDetail &&
      RECOVERABLE_MODEL_FAILURE_PATTERN.test(activity.blockingDetail.trim()),
  );
}

export function canResumeGovernanceAgent(
  agent: Pick<GovernanceAgentHostState, 'operationalControl' | 'activity'>,
): boolean {
  if (agent.operationalControl.modelCutoverPending === true) return false;
  return (
    agent.operationalControl.paused ||
    agent.activity.blockingReason === 'resource_blocked' ||
    isExhaustedProviderRetryBlocking(agent.activity) ||
    isRecoverableModelFailureBlocking(agent.activity)
  );
}

export function describeBlockingReason(
  reason: BlockingReason,
  blockingDetail?: string | null,
): BlockingReasonPresentation {
  const detail = blockingDetail?.trim() ?? '';
  if (detail) {
    if (/^E_SUMMARY_[A-Z_]+$/.test(detail)) {
      const cause = tNs(
        'status',
        detail === 'E_SUMMARY_NOT_SMALLER'
          ? 'blocking.summaryNotSmaller'
          : 'blocking.summaryUnavailable',
      );
      return {
        ...BLOCKING_REASON_MAP.context_blocked,
        overviewLabel: tNs('status', 'blocking.summaryIncomplete.overview'),
        chiefBarLabel: tNs('status', 'blocking.summaryIncomplete.chiefBar'),
        inspectorDetail: tNs('status', 'blocking.summaryIncomplete.inspector', { cause }),
      };
    }
    if (
      detail === 'E_WIRE_UNVERIFIED' &&
      (reason === 'recovery_blocked' || reason === 'app_unavailable_retrying')
    ) {
      const key =
        reason === 'app_unavailable_retrying'
          ? 'blocking.wireUnverifiedRetrying'
          : 'blocking.wireUnverifiedPaused';
      return {
        ...BLOCKING_REASON_MAP[reason],
        overviewLabel: tNs('status', `${key}.overview`),
        chiefBarLabel: tNs('status', `${key}.chiefBar`),
        inspectorDetail: tNs('status', 'blocking.wireUnverifiedDetail'),
      };
    }
    const invalidMatch = /^E_MODEL_RESPONSE_INVALID(?::([a-z0-9_]+))?$/i.exec(detail);
    if (
      invalidMatch &&
      (reason === 'provider_auth_or_config_error' ||
        reason === 'provider_retrying' ||
        reason === 'context_blocked')
    ) {
      return describeModelResponseInvalid(reason, invalidMatch[1]?.toLowerCase());
    }
    if (reason === 'provider_auth_or_config_error') {
      if (/^(?:PROVIDER_HTTP_401|HTTP 401(?: Unauthorized)?)$/i.test(detail)) {
        return {
          ...BLOCKING_REASON_MAP[reason],
          overviewLabel: tNs('status', 'blocking.authFailed'),
        };
      }
      if (/PROVIDER_HTTP_429_RETRIES_EXHAUSTED/i.test(detail)) {
        return {
          tone: 'warning',
          priority: 1,
          overviewLabel: tNs('status', 'blocking.rateLimit.overview'),
          chiefBarLabel: tNs('status', 'blocking.rateLimit.chiefBar'),
          inspectorDetail: tNs('status', 'blocking.rateLimit.inspector'),
          defaultNeedsYou: 'always',
        };
      }
      if (/PROVIDER_HTTP_50[23]_RETRIES_EXHAUSTED/i.test(detail)) {
        return {
          tone: 'warning',
          priority: 1,
          overviewLabel: tNs('status', 'blocking.serviceUnavailable.overview'),
          chiefBarLabel: tNs('status', 'blocking.serviceUnavailable.chiefBar'),
          inspectorDetail: tNs('status', 'blocking.serviceUnavailable.inspector'),
          defaultNeedsYou: 'always',
        };
      }
      if (/^(?:E_TRANSPORT_UNCERTAIN|E_RESPONSE_INTERRUPTED)$/i.test(detail)) {
        return {
          tone: 'warning',
          priority: 1,
          overviewLabel: tNs('status', 'blocking.transportInterrupted.overview'),
          chiefBarLabel: tNs('status', 'blocking.transportInterrupted.chiefBar'),
          inspectorDetail: tNs('status', 'blocking.transportInterrupted.inspector'),
          defaultNeedsYou: 'always',
        };
      }
    }
  }
  return BLOCKING_REASON_MAP[reason];
}

export function shouldIncludeAgentInNeedsYou(activity: AgentActivitySummary): boolean {
  const rule = BLOCKING_REASON_MAP[activity.blockingReason].defaultNeedsYou;
  if (rule === 'always') return true;
  if (rule === 'never') return false;
  if (activity.pendingAttentionCount > 0) return true;
  return activity.associatedTasks.some(
    (task) =>
      task.status !== 'accepted' &&
      !(task.status === 'cancelled' && task.cancellationCleanupStatus === 'settled'),
  );
}

function makeDeliveryPresentation(
  stage: RootTaskDeliveryStage,
  tone: StatusTone,
  needsYouByDefault: 'always' | 'conditional' | 'never',
): DeliveryStagePresentation {
  return {
    tone,
    needsYouByDefault,
    get overviewLabel() {
      return tNs('status', `delivery.${stage}.overview`);
    },
    get chiefCardLabel() {
      return tNs('status', `delivery.${stage}.chiefCard`);
    },
    get taskDetailLabel() {
      return tNs('status', `delivery.${stage}.taskDetail`);
    },
  };
}

export const DELIVERY_STAGE_MAP: Record<RootTaskDeliveryStage, DeliveryStagePresentation> = {
  in_execution: makeDeliveryPresentation('in_execution', 'info', 'never'),
  cleanup_pending: makeDeliveryPresentation('cleanup_pending', 'warning', 'conditional'),
  delivery_stopped: makeDeliveryPresentation('delivery_stopped', 'neutral', 'never'),
  accepted_awaiting_chief_delivery: makeDeliveryPresentation('accepted_awaiting_chief_delivery', 'brand', 'never'),
  cancelled_awaiting_chief_delivery: makeDeliveryPresentation('cancelled_awaiting_chief_delivery', 'neutral', 'never'),
  delivery_pending: makeDeliveryPresentation('delivery_pending', 'info', 'never'),
  delivery_unknown: makeDeliveryPresentation('delivery_unknown', 'danger', 'always'),
  delivered: makeDeliveryPresentation('delivered', 'success', 'never'),
};

export function describeDeliveryStage(
  stage: RootTaskDeliveryStage,
  receipt: HumanDeliveryReceipt | null,
): DeliveryStagePresentation {
  if (stage === 'delivered' && receipt?.status !== 'delivered') {
    return DELIVERY_STAGE_MAP.accepted_awaiting_chief_delivery;
  }
  if (stage === 'delivery_pending' && receipt?.status !== 'pending') {
    return DELIVERY_STAGE_MAP.accepted_awaiting_chief_delivery;
  }
  return DELIVERY_STAGE_MAP[stage];
}

export function formatUtcTime(iso: string | null | undefined): string {
  return formatShortDateTime(iso);
}

export function formatFullUtcTime(iso: string | null | undefined): string {
  return formatFullDateTime(iso);
}
