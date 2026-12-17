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

export type StatusTone = 'neutral' | 'info' | 'brand' | 'success' | 'warning' | 'danger';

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
  switch (role) {
    case 'chief':
      return 'Chief';
    case 'department_router':
      return '部门主管';
    case 'executor':
      return '执行专员';
  }
}

export function formatTaskStatusLabel(status: TaskStatus, held?: true): string {
  if (held === true && status !== 'accepted' && status !== 'cancelled') return '任务暂缓';
  switch (status) {
    case 'assigned':
      return '已分派';
    case 'pending_review':
      return '待验收';
    case 'revision_requested':
      return '需修订';
    case 'accepted':
      return '已验收';
    case 'cancelled':
      return '已取消';
  }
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
          overviewLabel: '排队等待运行许可',
          chiefBarLabel: 'Chief 已入队 · 正在等待调度许可',
          inspectorLabel: '常驻排队中 · 等待 Run Permit',
        };
      case 'Running':
        return {
          tone: 'brand',
          overviewLabel: '正在运行',
          chiefBarLabel: 'Chief 正在思考与处理…',
          inspectorLabel: '正在运行中',
        };
      case 'HotIdle':
        return {
          tone: 'success',
          overviewLabel: '热驻留待命',
          chiefBarLabel: 'Chief 在线待命',
          inspectorLabel: '热驻留中（已归还运行许可，可快速响应）',
        };
    }
  }

  switch (status.primary) {
    case 'Dormant':
      return {
        tone: 'neutral',
        overviewLabel: pendingAttentionCount > 0 ? '已休眠 · 待唤醒' : '已休眠',
        chiefBarLabel: 'Chief 已休眠 · 发消息后将自动唤醒',
        inspectorLabel: '已休眠（无常驻执行包）',
      };
    case 'Activating':
      return {
        tone: 'info',
        overviewLabel: '正在激活环境',
        chiefBarLabel: 'Chief 正在唤醒与装配运行环境…',
        inspectorLabel: '正在冷激活（加载 Desktop 与授权应用）',
      };
    case 'Closing':
      return {
        tone: 'neutral',
        overviewLabel: '正在安全休眠收敛',
        chiefBarLabel: 'Chief 正在安全收尾与休眠…',
        inspectorLabel: '正在关闭执行包并核验资源释放',
      };
    case 'ResourceBlocked':
      return {
        tone: 'danger',
        overviewLabel: '资源未释放阻塞',
        chiefBarLabel: 'Chief 旧资源未释放 · 需治理介入',
        inspectorLabel: '资源释放阻塞（旧执行资源未确认释放）',
      };
    case 'OfflineUnknown':
      return {
        tone: 'danger',
        overviewLabel: '后端离线 / 状态未知',
        chiefBarLabel: '本地守护进程未连接 · 无法获取 Chief 状态',
        inspectorLabel: '无法连接 Host · 当前运行状态未知',
      };
  }
}

export const BLOCKING_REASON_MAP: Record<BlockingReason, BlockingReasonPresentation> = {
  none: {
    tone: 'neutral',
    priority: 4,
    overviewLabel: '当前无阻塞',
    chiefBarLabel: '',
    inspectorDetail: '当前无阻塞',
    defaultNeedsYou: 'never',
  },
  waiting_permit: {
    tone: 'info',
    priority: 3,
    overviewLabel: '等待并发运行许可（其他员工正在运行）',
    chiefBarLabel: 'Chief 排队中：等待并发运行许可',
    inspectorDetail: '正在 FIFO 队列等待 Run Permit（受全局并发上限调度），通常自动推进，无需人工干预。',
    defaultNeedsYou: 'never',
  },
  waiting_worker_capacity: {
    tone: 'info',
    priority: 3,
    overviewLabel: '等待应用工作槽位（Worker 容量已满）',
    chiefBarLabel: 'Chief 等待应用工作槽位释放…',
    inspectorDetail: '当前活跃 Worker 已达上限，正等待热闲置回收或槽位释放；可前往治理页查看容量占用。',
    defaultNeedsYou: 'never',
  },
  provider_retrying: {
    tone: 'warning',
    priority: 3,
    overviewLabel: '模型接口暂态异常，自动重试中',
    chiefBarLabel: 'Chief 模型请求暂态重试中…',
    inspectorDetail: '模型接口返回可重试错误，系统按有界退避重试中（不重复执行已派发工具）。',
    defaultNeedsYou: 'never',
  },
  provider_auth_or_config_error: {
    tone: 'danger',
    priority: 1,
    overviewLabel: '模型凭证或配置失效，无法继续运行',
    chiefBarLabel: 'Chief 模型配置或密钥失效 · 需修正后恢复',
    inspectorDetail: '当前绑定的 ModelProfile 密钥失效、被撤销或端点不可用（Host 不回退环境变量）；请更新有效模型配置。',
    defaultNeedsYou: 'always',
  },
  app_unavailable_retrying: {
    tone: 'warning',
    priority: 3,
    overviewLabel: '业务应用暂不可用，正在退避重试',
    chiefBarLabel: 'Chief 所需业务应用暂不可用，正在恢复…',
    inspectorDetail: '目标业务应用（如 Office）启动或就绪暂态失败，系统正按有界退避重试。',
    defaultNeedsYou: 'never',
  },
  context_blocked: {
    tone: 'danger',
    priority: 1,
    overviewLabel: '上下文预算阻塞，无法交接新待办',
    chiefBarLabel: 'Chief 上下文窗口受阻 · 需查看并介入',
    inspectorDetail: '当前 Session 上下文超限或安全清理后仍无法纳入待办批次，系统已停止空转；请检查任务或治理状态。',
    defaultNeedsYou: 'always',
  },
  recovery_blocked: {
    tone: 'danger',
    priority: 1,
    overviewLabel: '重启恢复受阻，已暂停自动续跑',
    chiefBarLabel: 'Chief 异常恢复受阻 · 需人工核查',
    inspectorDetail: 'Host 检测到未决执行或恢复条件未满足，已暂停自动激活；请前往治理页核查并解除阻塞。',
    defaultNeedsYou: 'always',
  },
  resource_blocked: {
    tone: 'danger',
    priority: 1,
    overviewLabel: '旧执行资源未确认释放，已隔离等待核查',
    chiefBarLabel: 'Chief 旧资源未释放 · 需治理页核查',
    inspectorDetail: '旧执行包关闭返回 resourcesReleased=false，已保留安全栅栏防止重入冲突；请前往治理页查看 CloseReport 或重试关闭。',
    defaultNeedsYou: 'always',
  },
  admin_paused: {
    tone: 'warning',
    priority: 2,
    overviewLabel: '已被管理员暂停',
    chiefBarLabel: 'Chief 已被管理员暂停 · 新消息将暂存队列',
    inspectorDetail: '管理员已手动暂停该员工运行；当前待办保留在队列中，可在治理页恢复。',
    defaultNeedsYou: 'conditional',
  },
  revocation_converging: {
    tone: 'warning',
    priority: 3,
    overviewLabel: '权限撤销收敛中（已停新派发，等待旧资源释放）',
    chiefBarLabel: 'Chief 权限变更收敛中，暂缓新派发…',
    inspectorDetail: '已生效撤权门禁并停止新工具派发，正等待在途调用收敛与旧应用关闭释放。',
    defaultNeedsYou: 'never',
  },
  offline_unknown: {
    tone: 'danger',
    priority: 0,
    overviewLabel: '本地后端离线，无法获取运行状态',
    chiefBarLabel: '无法连接本地后端守护进程 · 状态未知',
    inspectorDetail: '127.0.0.1 本地守护进程不可达或主库存储不可用；请检查守护进程运行态，切勿误判为已休眠。',
    defaultNeedsYou: 'always',
  },
};

const PROVIDER_RATE_LIMIT_PRESENTATION: BlockingReasonPresentation = {
  tone: 'warning',
  priority: 1,
  overviewLabel: '模型服务限流（自动重试已停止）',
  chiefBarLabel: 'Chief 模型服务限流 · 自动重试已停止，可稍后恢复',
  inspectorDetail:
    '上游模型服务连续返回 HTTP 429 限流，自动重试已停止；无需更换密钥，可稍后等待限流窗口恢复后再试。',
  defaultNeedsYou: 'always',
};

const PROVIDER_SERVICE_UNAVAILABLE_PRESENTATION: BlockingReasonPresentation = {
  tone: 'warning',
  priority: 1,
  overviewLabel: '模型服务暂不可用（自动重试已停止）',
  chiefBarLabel: 'Chief 模型服务暂不可用 · 自动重试已停止，可稍后恢复',
  inspectorDetail:
    '上游模型服务连续返回网关异常（HTTP 502/503），自动重试已停止；通常为上游暂态波动，可稍后恢复后再试。',
  defaultNeedsYou: 'always',
};

const PROVIDER_TRANSPORT_INTERRUPTED_PRESENTATION: BlockingReasonPresentation = {
  tone: 'warning',
  priority: 1,
  overviewLabel: '模型请求传输中断（自动重试已停止）',
  chiefBarLabel: 'Chief 模型请求中断 · 自动重试已停止，可在治理页恢复',
  inspectorDetail:
    '上游模型连接或流式传输连续中断，自动重试已停止；通常为网络或服务商波动，可在治理页恢复运行后重试。',
  defaultNeedsYou: 'always',
};

const MODEL_RESPONSE_REASON_LABELS: Record<string, string> = {
  normalized_calls_mismatch: '工具调用校验不一致或调用了未声明工具',
  invalid_tool_arguments: '模型输出的工具参数 JSON 格式损坏',
  empty_final_text: '模型返回空白正文',
  length_limit: '模型单次输出触发长度上限截断',
  content_filter: '上游触发内容安全拦截',
  missing_done: '响应流缺少结束标记',
  missing_finish_reason: '响应流缺少结束原因',
  stream_read_failed: '响应流读取中断',
  provider_error_frame: '上游在响应流中返回错误帧',
  post_finish_output: '响应结束后出现多余输出帧',
  conflicting_tool_declaration: '工具调用分片声明冲突',
  sdk_step_mismatch: '模型响应步骤异常',
};

function describeModelResponseInvalid(
  reason: BlockingReason,
  validationReason?: string,
): BlockingReasonPresentation {
  const detailText = validationReason
    ? MODEL_RESPONSE_REASON_LABELS[validationReason] ?? `校验项 ${validationReason}`
    : '响应格式或协议未通过校验';
  const retrying = reason === 'provider_retrying';
  return {
    tone: retrying ? 'warning' : 'danger',
    priority: retrying ? 3 : 1,
    overviewLabel: retrying
      ? `模型响应校验未通过（${detailText}），自动重试中`
      : `模型响应异常（${detailText}，自动重试已停止）`,
    chiefBarLabel: retrying
      ? `Chief 模型响应异常（${detailText}），正在自动重试…`
      : `Chief 模型响应异常（${detailText}）· 可在治理页恢复或切换模型`,
    inspectorDetail: retrying
      ? `上游模型返回内容未通过校验（${detailText}），Host 正按退避策略自动重试。`
      : `上游模型连续返回未通过校验的响应（${detailText}），自动重试已停止（非上下文窗口超限）；可在治理页点击「恢复运行」重试，或切换工具调用更稳定的模型。`,
    defaultNeedsYou: retrying ? 'never' : 'always',
  };
}

const EXHAUSTED_PROVIDER_RETRY_PATTERN = /^PROVIDER_HTTP_(?:429|502|503)_RETRIES_EXHAUSTED$/;
const RECOVERABLE_MODEL_FAILURE_PATTERN =
  /^(?:E_MODEL_RESPONSE_INVALID(?::[a-z0-9_]+)?|E_TRANSPORT_UNCERTAIN|E_RESPONSE_INTERRUPTED)$/;

/**
 * 判定员工是否处于上游模型限流（429）或网关不可用（502/503）自动重试已耗尽、
 * 且没有下一次自动重试安排的可恢复阻塞态（与 Host `currentProviderRetry` / `resetProviderRetry` 对齐）。
 * - 自动退避中（`provider_retrying` 或存在 `nextRetryAt`）返回 false；
 * - 凭证或配置失效（401/403/404）返回 false；
 * - 正常员工（`none`）返回 false。
 */
export function isExhaustedProviderRetryBlocking(
  activity: Pick<AgentActivitySummary, 'blockingReason' | 'blockingDetail' | 'nextRetryAt'>,
): boolean {
  if (activity.blockingReason !== 'provider_auth_or_config_error') return false;
  if (activity.nextRetryAt) return false;
  return Boolean(
    activity.blockingDetail && EXHAUSTED_PROVIDER_RETRY_PATTERN.test(activity.blockingDetail.trim()),
  );
}

/**
 * 判定员工是否因模型响应校验失败或上游传输中断重试耗尽而停住（无下次自动重试），
 * 可在治理页通过 `resume` 递增控制版本并清除阻塞。
 * 严格排除 401/403/404 凭证失效、自动退避中及正常员工。
 */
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

/**
 * 员工未因隔离换模锁定时，治理页可在以下情况提供「恢复运行」（`action: 'resume'`）：
 * 1) 员工处于人工暂停（`operationalControl.paused === true`）；或
 * 2) 员工因 429 / 502 / 503 自动重试耗尽而停住且无下次自动重试；或
 * 3) 员工因模型响应校验失败或传输中断重试耗尽而停住且无下次自动重试。
 */
export function canResumeGovernanceAgent(
  agent: Pick<GovernanceAgentHostState, 'operationalControl' | 'activity'>,
): boolean {
  if (agent.operationalControl.modelCutoverPending === true) return false;
  return (
    agent.operationalControl.paused ||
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
    if (detail === 'E_WIRE_UNVERIFIED' &&
        (reason === 'recovery_blocked' || reason === 'app_unavailable_retrying')) {
      const retrying = reason === 'app_unavailable_retrying';
      return {
        ...BLOCKING_REASON_MAP[reason],
        overviewLabel: retrying ? '模型请求校验失败，正在重试' : '模型请求校验失败，后续处理已暂停',
        chiefBarLabel: retrying ? '模型请求校验失败 · 正在重试' : '模型请求校验失败 · 后续处理已暂停',
        inspectorDetail: '本地校验发现模型请求与会话记录不一致，已阻止本次请求。此前已发送的消息仍然有效。',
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
      if (/PROVIDER_HTTP_429_RETRIES_EXHAUSTED/i.test(detail)) {
        return PROVIDER_RATE_LIMIT_PRESENTATION;
      }
      if (/PROVIDER_HTTP_50[23]_RETRIES_EXHAUSTED/i.test(detail)) {
        return PROVIDER_SERVICE_UNAVAILABLE_PRESENTATION;
      }
      if (/^(?:E_TRANSPORT_UNCERTAIN|E_RESPONSE_INTERRUPTED)$/i.test(detail)) {
        return PROVIDER_TRANSPORT_INTERRUPTED_PRESENTATION;
      }
    }
  }
  return BLOCKING_REASON_MAP[reason];
}

/**
 * 确定性 Needs You 判定（对齐契约 §3.3）：
 * - always 类阻塞立即置入；
 * - admin_paused 仅当仍有待办（pendingAttentionCount > 0 或有关联未结任务）时置入，静默暂停不刷屏；
 * - never 类瞬态/正常排队不置入。
 */
export function shouldIncludeAgentInNeedsYou(activity: AgentActivitySummary): boolean {
  const rule = BLOCKING_REASON_MAP[activity.blockingReason].defaultNeedsYou;
  if (rule === 'always') return true;
  if (rule === 'never') return false;
  // admin_paused conditional rule
  if (activity.pendingAttentionCount > 0) return true;
  return activity.associatedTasks.some(
    (task) =>
      task.status !== 'accepted' &&
      !(task.status === 'cancelled' && task.cancellationCleanupStatus === 'settled'),
  );
}

export const DELIVERY_STAGE_MAP: Record<RootTaskDeliveryStage, DeliveryStagePresentation> = {
  in_execution: {
    tone: 'info',
    overviewLabel: '推进中',
    chiefCardLabel: '执行推进中',
    taskDetailLabel: '任务推进中',
    needsYouByDefault: 'never',
  },
  cleanup_pending: {
    tone: 'warning',
    overviewLabel: '已取消 · 清理核查中',
    chiefCardLabel: '任务已取消 · 等待外部效果核查与结算',
    taskDetailLabel: '取消清理未结清（需停止报告与独立确认）',
    needsYouByDefault: 'conditional',
  },
  delivery_stopped: {
    tone: 'neutral',
    overviewLabel: '已按新方案停止交付',
    chiefCardLabel: '你已批准停止交付原成果',
    taskDetailLabel: '原成果已验收，后续方案明确停止交付，未发送。',
    needsYouByDefault: 'never',
  },
  accepted_awaiting_chief_delivery: {
    tone: 'brand',
    overviewLabel: '成果已验收 · 等待 Chief 汇总交付',
    chiefCardLabel: '内部已验收 · 等待 Chief 向你正式交付',
    taskDetailLabel: '全部成果已验收，等待 Chief 组织最终交付消息（尚无交付回执）',
    needsYouByDefault: 'never',
  },
  cancelled_awaiting_chief_delivery: {
    tone: 'neutral',
    overviewLabel: '取消已结清 · 等待 Chief 汇报',
    chiefCardLabel: '取消清理已结清 · 等待 Chief 向你汇报最终结果',
    taskDetailLabel: '取消清理已全部结算，等待 Chief 发送最终取消交付汇报（尚无交付回执）',
    needsYouByDefault: 'never',
  },
  delivery_pending: {
    tone: 'info',
    overviewLabel: 'Chief 交付发送中',
    chiefCardLabel: 'Chief 正在发送最终交付回执…',
    taskDetailLabel: '已创建交付回执（pending），等待送达确认',
    needsYouByDefault: 'never',
  },
  delivery_unknown: {
    tone: 'danger',
    overviewLabel: '交付状态未知 · 需人工核对',
    chiefCardLabel: '最终交付回执状态未知 · 请核对下方消息',
    taskDetailLabel: '交付回执处于 unknown 状态（未能确认是否成功送达），请人工核查 Chief 会话，严禁当作已完成',
    needsYouByDefault: 'always',
  },
  delivered: {
    tone: 'success',
    overviewLabel: '已交付',
    chiefCardLabel: '已正式交付',
    taskDetailLabel: '已正式交付给老板',
    needsYouByDefault: 'never',
  },
};

export function describeDeliveryStage(
  stage: RootTaskDeliveryStage,
  receipt: HumanDeliveryReceipt | null,
): DeliveryStagePresentation {
  // 真实性守卫：若后端尚未返回有效回执，绝不允许前端渲染为 delivered 或 pending
  if (stage === 'delivered' && receipt?.status !== 'delivered') {
    return DELIVERY_STAGE_MAP.accepted_awaiting_chief_delivery;
  }
  if (stage === 'delivery_pending' && receipt?.status !== 'pending') {
    return DELIVERY_STAGE_MAP.accepted_awaiting_chief_delivery;
  }
  return DELIVERY_STAGE_MAP[stage];
}

export function getActivityPriority(activity: AgentActivitySummary): number {
  if (activity.hostStatus.primary === 'OfflineUnknown') return 0;
  return BLOCKING_REASON_MAP[activity.blockingReason].priority;
}

export function formatUtcTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatFullUtcTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}
