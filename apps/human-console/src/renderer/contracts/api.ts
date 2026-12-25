/**
 * C0 HumanApiClient 唯一前端类型契约源
 * 与 docs/delivery/contracts/human-console-api-and-boundary.md 及 #14 服务端契约 1:1 严格对齐。
 */

export type IsoUtcString = string;

export type EmployeeRole = 'chief' | 'department_router' | 'executor';

export type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'CONFLICT'
  | 'REVISION_CONFLICT'
  | 'IDEMPOTENCY_CONFLICT'
  | 'PROVISIONING_CONFLICT'
  | 'CLEANUP_SEPARATION_VIOLATION'
  | 'CLEANUP_EVIDENCE_REQUIRED'
  | 'HOST_UNAVAILABLE'
  | 'STORAGE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface ApiErrorDetail {
  code: ApiErrorCode | (string & {});
  message: string;
  messageKey?: string;
  messageParams?: Record<string, string | number>;
  retryable?: boolean;
  details?: Record<string, unknown>;
}

export interface ApiErrorResponse {
  error: ApiErrorDetail;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
  prevCursor?: string | null;
  hasMore: boolean;
  asOf: IsoUtcString;
}

// ============================================================================
// §3 标准化运行态、阻塞原因与根任务交付阶段
// ============================================================================

export type HostPrimaryState =
  | 'Dormant'
  | 'Activating'
  | 'Resident'
  | 'Closing'
  | 'ResourceBlocked'
  | 'OfflineUnknown';

export type ResidentSubstate = 'WaitingPermit' | 'Running' | 'HotIdle';

export type HostRuntimeStatus =
  | { primary: 'Resident'; substate: ResidentSubstate }
  | { primary: Exclude<HostPrimaryState, 'Resident'>; substate?: never };

export type BlockingReason =
  | 'none'
  | 'waiting_permit'
  | 'waiting_worker_capacity'
  | 'provider_retrying'
  | 'provider_auth_or_config_error'
  | 'app_unavailable_retrying'
  | 'context_blocked'
  | 'recovery_blocked'
  | 'resource_blocked'
  | 'admin_paused'
  | 'revocation_converging'
  | 'offline_unknown';

export type RootTaskDeliveryStage =
  | 'in_execution'
  | 'cleanup_pending'
  | 'accepted_awaiting_chief_delivery'
  | 'cancelled_awaiting_chief_delivery'
  | 'delivery_stopped'
  | 'delivery_pending'
  | 'delivery_unknown'
  | 'delivered';

export type TaskStatus =
  | 'assigned'
  | 'pending_review'
  | 'revision_requested'
  | 'accepted'
  | 'cancelled';

export type CancellationCleanupStatus = 'cleanup_pending' | 'settled';
export type ExternalEffectsAssessment = 'none' | 'settled' | 'unknown';
export type CleanupRole = 'report' | 'confirm';

export interface AssociatedTaskRef {
  taskId: string;
  title: string;
  relation: 'assignee' | 'reviewer' | 'cleanup_actor' | 'chief_delivery';
  status: TaskStatus;
  cancellationCleanupStatus: CancellationCleanupStatus | null;
}

export interface AgentActivitySummary {
  queuedForWork?: boolean;
  pendingRecoveryCount?: number;
  modelProfileId?: string;
  employeeId: string;
  agentId: string;
  displayName: string;
  role: EmployeeRole;
  employmentStatus: 'active' | 'inactive' | 'revoked';
  hostStatus: HostRuntimeStatus;
  blockingReason: BlockingReason;
  blockingDetail?: string | null;
  blockingSince?: IsoUtcString | null;
  nextRetryAt?: IsoUtcString | null;
  pendingAttentionCount: number;
  associatedTasks: AssociatedTaskRef[];
  asOf: IsoUtcString;
}

// ============================================================================
// 1) 首启第一公里与建司引导（System-scoped）
// ============================================================================

export type ReasoningEffort = 'default' | 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type ReasoningLevel = Exclude<ReasoningEffort,'default'>;
export type ReasoningMap = Partial<Record<ReasoningLevel,string|null>>;

export interface ModelProfileSummary {
  reasoningEfforts?: ReasoningMap|false;
  reasoningLevels?: ReasoningEffort[];
  defaultEffort?: ReasoningEffort;
  modelName?: string;
  profileId: string;
  configurationRevision?: number;
  label: string;
  providerId: string;
  modelId: string;
  baseURL: string | null;
  status: 'valid' | 'invalid_or_revoked';
  updatedAt: IsoUtcString;
}

export interface CompanySummary {
  staffingModels?: { router: string; executor: string };
  tenantId: string;
  name: string;
  overview: string;
  revision?: number;
  status: 'active' | 'provisioning_incomplete';
  createdAt: IsoUtcString;
}

export type ModelProtocol = 'chat' | 'responses' | 'anthropic' | 'google';
export interface ModelProviderRoute {
  reasoningKeys?: ReasoningLevel[];
  fixedReasoningValues?: boolean;
  id: string;
  protocol: ModelProtocol;
  url: string;
  count: number;
  offlineOnly?: boolean;
  note?: string;
}
export interface ModelProvider {
  id: string;
  name: string;
  routes: ModelProviderRoute[];
  unavailable?: string;
}
export interface CatalogModel {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  input: string[];
}

export interface LauncherModelBrief {
  profileId: string;
  providerId: string;
  modelId: string;
  label: string;
}

export interface LauncherChannelBrief {
  platform: MessagePlatform;
  bound: boolean;
  connection: ChannelStatus['connection'];
}

export interface WorkspaceLauncherSummary {
  chiefEmployeeId: string;
  chiefAgentId: string;
  chiefDisplayName: string;
  chiefActivity: AgentActivitySummary;
  chiefOperationalControl: GovernanceAgentHostState['operationalControl'];
  executionModel: LauncherModelBrief | null;
  planningModel: LauncherModelBrief | null;
  activeTaskCount: number;
  pendingReviewCount: number;
  connectedChannels: LauncherChannelBrief[];
}

export interface BootstrapStatusResponse {
  hostOnline: boolean;
  hostVersion?: string;
  hasValidModelProfile: boolean;
  supportsRoleModelProfileIds?: true;
  managedNativeProviderIds?: string[];
  modelProviders?: ModelProvider[];
  supportsV20Organization?: true;
  modelProfiles: ModelProfileSummary[];
  /** Current assignments keyed by profile ID. Older hosts omit the map. */
  modelAssignments?: Record<string, { name: string; employeeCount: number }[]>;
  companies: CompanySummary[];
  launcherSummaries?: Record<string, WorkspaceLauncherSummary>;
  asOf: IsoUtcString;
}

export type DiscoverModelsInput = {
  operationKey: string;
  providerId: string;
  baseURL: string;
} & (
  | { apiKey: string; sourceProfileId?: never }
  | { sourceProfileId: string; apiKey?: never }
);

export interface DiscoverModelsResponse {
  modelIds: string[];
  truncated: boolean;
}

export type UpsertModelProfileInput = {
  reasoningEfforts?: ReasoningMap|false|null;
  operationKey: string;
  profileId?: string;
  label?: string;
  providerId: string;
  modelId: string;
  baseURL: string;
  expectedRevision?: number;
  expectedLabel?: string;
} & (
  | { apiKey: string; keepCredential?: never; credentialSourceProfileId?: never }
  | { keepCredential: true; apiKey?: never; credentialSourceProfileId?: never; profileId: string; expectedRevision: number; expectedLabel: string }
  | { credentialSourceProfileId: string; apiKey?: never; keepCredential?: never }
);

export interface DeleteModelProfileInput {
  operationKey: string;
  profileId: string;
}

export interface DeleteModelProfileResponse {
  deleted: true;
  profileId: string;
  hasValidModelProfile: boolean;
  asOf: IsoUtcString;
}

export interface UpsertModelProfileResponse {
  profile: ModelProfileSummary;
  hasValidModelProfile: boolean;
  asOf: IsoUtcString;
}

export type ProvisioningStage =
  | 'tenant_allocated'
  | 'host_agents_bound'
  | 'office_ready';

export type ProvisioningStatus = 'in_progress' | 'ready' | 'unknown' | 'failed';

export interface CreateCompanyInput {
  operationKey: string;
  name: string;
  overview: string;
  modelProfileId: string;
  roleModelProfileIds?: Partial<Record<'chief' | 'router' | 'executor', string>>;
  employeeNames: {
    chief: string;
    router: string;
    executor: string;
  };
  departmentName?: string;
}

export interface EditCompanyInput {
  operationKey: string;
  expectedRevision: number;
  name: string;
  overview: string;
}

export interface CompanyProvisioningResult {
  operationKey: string;
  tenantId: string | null;
  stage: ProvisioningStage | null;
  status: ProvisioningStatus;
  error?: ApiErrorDetail | null;
  asOf?: IsoUtcString;
}

// ============================================================================
// 2) 公司全景 Overview（分域 Fail-Closed）
// ============================================================================

export type DomainAvailability = 'ok' | 'degraded' | 'unavailable';

export interface DomainSection<T> {
  availability: DomainAvailability;
  data: T | null;
  asOf: IsoUtcString;
  error?: ApiErrorDetail | null;
}

export type NeedsYouKind =
  | 'human_decision_requested'
  | 'cleanup_fallback_required'
  | 'cleanup_verification_unknown'
  | 'delivery_unknown'
  | 'agent_blocking_intervention'
  | 'watchdog_warning'
  | 'host_offline_unknown';

export type ConsoleViewTarget =
  | 'chief'
  | 'overview'
  | 'conversations'
  | 'tasks'
  | 'organization'
  | 'governance_host'
  | 'governance_watchdog';

export interface NeedsYouItem {
  id: string;
  kind: NeedsYouKind;
  severity: 'warning' | 'critical';
  title: string;
  summary: string;
  responsibleEmployeeId?: string | null;
  responsibleEmployeeName?: string | null;
  blockingReason?: BlockingReason;
  relatedTaskId?: string | null;
  relatedConversationId?: string | null;
  relatedIncidentId?: string | null;
  occurredAt: IsoUtcString;
  targetView: Exclude<ConsoleViewTarget, 'overview'>;
}

export interface TaskChildCounts {
  total: number;
  assigned: number;
  pendingReview: number;
  revisionRequested: number;
  accepted: number;
  cancelledPendingCleanup: number;
  cancelledSettled: number;
}

export type HumanDeliveryReceiptStatus = 'pending' | 'delivered' | 'unknown';

export interface HumanDeliveryReceipt {
  receiptId: string;
  rootTaskId: string;
  terminalRevision: number;
  status: HumanDeliveryReceiptStatus;
  deliveryMessageId?: string | null;
  updatedAt: IsoUtcString;
}

export interface ActiveTaskBrief {
  taskId: string;
  title: string;
  status: TaskStatus;
  held?: true;
  assigneeId: string;
  assigneeName: string;
  reviewerId: string | null;
  reviewerName: string;
  cancellationCleanupStatus: CancellationCleanupStatus | null;
  deliveryStage: RootTaskDeliveryStage | null;
  deliveryReceipt: HumanDeliveryReceipt | null;
  childCounts: TaskChildCounts;
  dueAt: IsoUtcString | null;
  updatedAt: IsoUtcString;
}

export interface UpcomingDueItem {
  source: 'task';
  taskId: string;
  title: string;
  assigneeId: string;
  assigneeName: string;
  dueAt: IsoUtcString;
  status: TaskStatus;
}

export interface RecentDeliveryItem {
  rootTaskId: string;
  title: string;
  terminalStatus: 'accepted' | 'cancelled';
  deliveryReceipt: HumanDeliveryReceipt;
  chiefMessageId: string;
  deliveredAt: IsoUtcString;
}

export interface CompanyOverviewResponse {
  tenant: CompanySummary;
  hostOnline: boolean;
  asOf: IsoUtcString;
  sections: {
    needsYou: DomainSection<NeedsYouItem[]>;
    activePulse: DomainSection<AgentActivitySummary[]>;
    activeTasks: DomainSection<ActiveTaskBrief[]>;
    upcoming: DomainSection<UpcomingDueItem[]>;
    recentDeliveries: DomainSection<RecentDeliveryItem[]>;
  };
}

// ============================================================================
// 3) Chief 主对话与两段式引用分享
// ============================================================================

export interface ChiefRootTaskAnchor {
  rootTaskId: string;
  title: string;
  status: TaskStatus;
  assigneeId: string;
  assigneeName: string;
  cancellationCleanupStatus: CancellationCleanupStatus | null;
  deliveryStage: RootTaskDeliveryStage;
  deliveryReceipt: HumanDeliveryReceipt | null;
  childCounts: TaskChildCounts;
  updatedAt: IsoUtcString;
}

export interface ChiefQuotedContextInput {
  sourceKind: 'audit_message' | 'task';
  sourceConversationId?: string;
  sourceMessageId?: string;
  sourceTaskId?: string;
  sourceLabel: string;
  excerpt: string;
  capturedAt: IsoUtcString;
}

export interface ChiefQuotedContextSnapshot extends ChiefQuotedContextInput {
  accessGrantCreated: false;
}

export type ChiefMessageDispatchState =
  | 'saved'
  | 'host_accepted'
  | 'handoff_completed'
  | 'unknown';

export type MessagePlatform = 'feishu'|'slack'|'telegram';
export interface ChannelStatus {
  revision:number;
  configured:boolean;
  enabled:boolean;
  bound:boolean;
  connection:'off'|'connecting'|'online'|'reconnecting'|'error';
  expires?:number;
  requestedAt?:number;
  failed:boolean;
  uncertain?:boolean;
  reviewKey?:string;
  issue?:'auth'|'connection'|'account'|'webhook'|'conflict'|'permission';
}
export interface ChannelChange {
  action:'save'|'pair'|'confirm'|'disable'|'unbind'|'retry'|'reconnect'|'retryUnknown'|'received';
  revision:number;
  appId?:string;
  secret?:string;
  appToken?:string;
  botToken?:string;
  reviewKey?:string;
  requestedAt?:number;
}
export type FeishuStatus = ChannelStatus;
export type FeishuChange = ChannelChange;

export interface ChiefMessageItem {
  channel?:MessagePlatform;
  deliveryIssue?:'unknown'|'failed';
  messageId: string;
  conversationId: string;
  seq: number;
  sender: {
    kind: 'human_owner' | 'agent';
    employeeId?: string | null;
    displayName: string;
  };
  content: string;
  createdAt: IsoUtcString;
  attachments?: {name: string; bytes: number}[];
  quotedContext?: ChiefQuotedContextSnapshot | null;
  linkedRootTasks: ChiefRootTaskAnchor[];
  deliveredForRootTaskId?: string | null;
  draftReview?: {
    isPlan?: boolean;
    taskId: string;
    taskRevision: number;
    reqVersion: number;
    submissionId: string;
    submissionVersion: number;
    status: 'pending_review' | 'revision_requested' | 'accepted' | 'superseded' | 'closed';
    canAccept: boolean;
  };
  dispatchState?: ChiefMessageDispatchState | null;
}

export interface ChiefMessagesQuery {
  cursor?: string;
  limit?: number;
  direction?: 'before' | 'after';
}

export interface SendChiefMessageInput {
  files?: File[];
  operationKey: string;
  content: string;
  quotedContext?: ChiefQuotedContextInput;
}

export interface SendChiefMessageResponse {
  message: ChiefMessageItem;
  asOf: IsoUtcString;
}

// ============================================================================
// 4) 全员只读审计会话（GAP-H01）
// ============================================================================

export interface AuditParticipant {
  kind: 'human_owner' | 'agent';
  employeeId?: string | null;
  displayName: string;
  role?: EmployeeRole | null;
  employmentStatus?: 'active' | 'inactive' | 'revoked';
}

export interface AuditConversationSummary {
  conversationId: string;
  kind: 'dm' | 'channel' | 'thread';
  title?: string;
  parentConversationId?: string;
  parentMessageId?: string;
  linkedTask?: { taskId: string; title: string };
  participants: AuditParticipant[];
  latestMessageSeq: number;
  latestMessagePreview: string | null;
  latestActivityAt: IsoUtcString;
  isChiefDirect: boolean;
}

export interface AuditConversationsQuery {
  cursor?: string;
  limit?: number;
  query?: string;
}

export interface AuditMessageItem {
  messageId: string;
  conversationId: string;
  seq: number;
  sender: AuditParticipant;
  content: string;
  createdAt: IsoUtcString;
  redacted?: boolean;
  redactionReason?: string | null;
}

export interface AuditMessagesWindowQuery {
  cursor?: string;
  direction?: 'before' | 'after';
  limit?: number;
  aroundMessageId?: string;
}

export interface AuditMessagesWindowResponse {
  conversation: AuditConversationSummary;
  items: AuditMessageItem[];
  nextCursor: string | null;
  prevCursor: string | null;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  asOf: IsoUtcString;
}

// ============================================================================
// 5) 两级任务树与 A03 §4 取消清理兜底
// ============================================================================

export type CleanupActorRef =
  | { kind: 'agent'; employeeId: string; displayName?: string }
  | { kind: 'human_owner'; displayName?: string };

export interface TaskTreeItem {
  taskId: string;
  parentId: string | null;
  level: 'root' | 'child';
  title: string;
  departmentId: string | null;
  departmentName: string | null;
  assignee: AuditParticipant;
  reviewer: AuditParticipant;
  status: TaskStatus;
  held?: true;
  currentReqVersion: number;
  latestSubmissionId: string | null;
  revision: number;
  dueAt: IsoUtcString | null;
  originMessageRef: { conversationId: string; messageId: string } | null;
  internalOnly: boolean | null;
  cancellationCleanupStatus: CancellationCleanupStatus | null;
  deliveryStage: RootTaskDeliveryStage | null;
  deliveryReceipt: HumanDeliveryReceipt | null;
  childCounts: TaskChildCounts;
  children?: TaskTreeItem[];
  updatedAt: IsoUtcString;
}

export interface TaskTreeFilter {
  status?: TaskStatus;
  cleanupStatus?: CancellationCleanupStatus;
  departmentId?: string;
  assigneeId?: string;
  rootOnly?: boolean;
  cursor?: string;
  limit?: number;
}

export interface TaskRequirementVersion {
  reqVersion: number;
  briefMarkdown: string;
  reason?: string | null;
  author: AuditParticipant;
  links: string[];
  createdAt: IsoUtcString;
}

export interface TaskSubmissionVersion {
  approvedUnit?: string;
  submissionId: string;
  subVersion: number;
  reqVersion: number;
  submitter: AuditParticipant;
  resultMarkdown: string | null;
  evidenceLinks: string[];
  createdAt: IsoUtcString;
  draftMessageRef?: { conversationId: string; messageId: string; sentAt: IsoUtcString };
}

export interface TaskReviewOrChangeRecord {
  recordId: string;
  kind: 'accept' | 'revise' | 'update_requirements' | 'reassign';
  reqVersion: number;
  subVersion?: number | null;
  actor: AuditParticipant;
  feedbackOrReason?: string | null;
  fromAssignee?: AuditParticipant | null;
  toAssignee?: AuditParticipant | null;
  taskRevision: number;
  createdAt: IsoUtcString;
}

export interface CleanupGrantRecord {
  grantId: string;
  taskId: string;
  role: CleanupRole;
  originalActor: CleanupActorRef;
  substituteActor: CleanupActorRef;
  grantedBy: CleanupActorRef;
  reason: string;
  incapacityEvidence: string;
  grantedAtRevision: number;
  active: boolean;
  revokedAt?: IsoUtcString | null;
  revokedReason?: string | null;
  createdAt: IsoUtcString;
}

export interface HumanVerificationRecord {
  verificationRecordId: string;
  taskId: string;
  recordedBy: { kind: 'human_owner' };
  externalEffects: ExternalEffectsAssessment;
  conclusion: string;
  evidenceRefs: string[];
  observedTaskRevision: number;
  createdAt: IsoUtcString;
}

export interface CancellationEntry {
  entryId: string;
  phase:
    | 'cancel_request'
    | 'assignee_report'
    | 'reviewer_confirmation'
    | 'grant'
    | 'revoke';
  actor: CleanupActorRef;
  actorRole: string;
  grantId?: string | null;
  reason: string;
  externalEffects?: ExternalEffectsAssessment | null;
  partialResult?: string | null;
  links: string[];
  boundReportEntryId?: string | null;
  verificationRecordId?: string | null;
  operationKey: string;
  taskRevision: number;
  createdAt: IsoUtcString;
}

export interface TaskCancellationRecord {
  cancelledBy: CleanupActorRef;
  reason: string;
  ownCleanupConfirmed: boolean;
  waitingOnChildren: boolean;
  effectiveReportActor: CleanupActorRef | null;
  effectiveConfirmActor: CleanupActorRef | null;
  activeGrants: CleanupGrantRecord[];
  humanVerifications: HumanVerificationRecord[];
  entries: CancellationEntry[];
  humanActionEligibility: {
    canGrantReport: boolean;
    canGrantConfirm: boolean;
    canRecordVerification: boolean;
    canCancelRootUnavailableReviewer: boolean;
    canSubmitCleanupAction: (
      | 'cancel_child_cleanup'
      | 'assignee_report'
      | 'reviewer_confirmation'
    )[];
    separationConstraintNote?: string | null;
  };
}

export interface TaskDetailResponse {
  task: TaskTreeItem;
  parentSummary: TaskTreeItem | null;
  children: TaskTreeItem[];
  requirements: TaskRequirementVersion[];
  submissions: TaskSubmissionVersion[];
  reviewsAndChanges: TaskReviewOrChangeRecord[];
  cancellationRecord: TaskCancellationRecord | null;
  humanReview?: { canAccept: boolean; isPlan?: boolean };
  canCancelPersonalTask?: boolean;
  asOf: IsoUtcString;
}

export interface HumanTaskReviewInput {
  operationKey: string;
  expectedTaskRevision: number;
  expectedReqVersion: number;
  submissionId: string;
  decision: 'accept' | 'revise';
  feedback?: string;
}

export interface HumanTaskReviewReceipt {
  task: { taskId: string; revision: number; reqVersion: number; submissionId: string | null };
  delivery: HumanDeliveryReceipt | null;
}

export interface GrantCleanupRoleInput {
  operationKey: string;
  expectedTaskRevision: number;
  role: CleanupRole;
  substituteActor:
    | { kind: 'agent'; employeeId: string }
    | { kind: 'human_owner' };
  reason: string;
  incapacityEvidence: string;
}

export interface RevokeCleanupRoleInput {
  operationKey: string;
  expectedTaskRevision: number;
  reason: string;
}

export interface RecordHumanVerificationInput {
  operationKey: string;
  expectedTaskRevision: number;
  externalEffects: ExternalEffectsAssessment;
  conclusion: string;
  evidenceRefs?: string[];
}

export interface SubmitAuthorizedCleanupActionInput {
  operationKey: string;
  expectedTaskRevision: number;
  action:
    | 'cancel'
    | 'cancel_root_unavailable_reviewer'
    | 'cancel_child_cleanup'
    | 'assignee_report'
    | 'reviewer_confirmation';
  externalEffects: ExternalEffectsAssessment;
  reason: string;
  partialResult?: string;
  links?: string[];
  verificationRecordId?: string;
  reportEntryId?: string;
}

// ============================================================================
// 6) 组织与员工主页（C0 只读 + 策略 A）
// ============================================================================

export interface EmployeeProfileSummary {
  employeeId: string;
  agentId: string;
  displayName: string;
  role: EmployeeRole;
  departmentId: string | null;
  departmentName: string | null;
  employmentStatus: 'active' | 'inactive' | 'revoked';
  modelProfile: ModelProfileSummary | null;
  activity: AgentActivitySummary;
}

export interface EditOrganizationTextInput {
  operationKey: string;
  expectedRevision: number;
  target: { entity_type: 'department' | 'employee'; id: string };
  text: string;
}

export interface RenameOrganizationInput {
  operationKey: string;
  expectedRevision: number;
  target: EditOrganizationTextInput['target'];
  name: string;
}

export interface UnitCharterDetail {
  unitId: string;
  charterVersion: number;
  body: string;
  canPropose: boolean;
  proposal?: {
    id: string;
    revision: number;
    candidateVersion: number;
    body: string;
    proposedName: string | null;
    canRevise: boolean;
    canDecide: boolean;
    reviewVerdict?: 'approve' | 'oppose' | 'request_changes';
    reviews: Array<{ candidate_version: number; verdict: 'approve' | 'oppose' | 'request_changes'; comment: string }>;
    impact?: { token: string; positions: number; openTasks: number; handoffPending: boolean };
  };
}

type CharterDraft = { body: string; proposedName?: string };
type CharterSelection = { proposalId: string; expectedRevision: number };
export type UnitCharterAction = { operationKey: string } & (
  | ({ kind: 'propose'; expectedCharterVersion: number } & CharterDraft)
  | ({ kind: 'revise' } & CharterSelection & CharterDraft)
  | ({ kind: 'decide'; decision: 'approve' | 'reject'; reason: string; expectedImpact: string } & CharterSelection)
  | ({ kind: 'withdraw' } & CharterSelection)
);

export interface UnitCharterReceipt {
  proposalId: string;
  candidateVersion: number;
  revision: number;
  state: 'pending_review' | 'published' | 'rejected' | 'withdrawn';
  publishedVersion?: number | null;
}

export interface OrganizationUnit {
  unitId: string;
  parentId: string | null;
  headEmployeeId: string;
  systemRole: 'org_design' | 'rapid_response' | null;
  headReady?: boolean;
  acceptingWork?: boolean;
  recoveryIssue?: string;
  name: string;
  overview: string;
  charterVersion: number;
  charterBody: string;
  active: boolean;
  revision: number;
}

type PresetOrganizationRole = 'chief_router' | 'department_router' | 'executor';

export interface OrganizationRoleKind {
  roleKindId: string;
  code: PresetOrganizationRole | null;
  name: string;
  instruction: string;
  workLoop: string;
  currentVersion: number;
  active: boolean;
  revision: number;
}

export interface OrganizationPosition {
  positionId: string;
  unitId: string;
  name: string;
  roleKindId: string;
  brief: string;
  briefVersion: number;
  apps: string[];
  active: boolean;
  revision: number;
}

export interface OrganizationEmployee extends EmployeeProfileSummary {
  name: string;
  active: boolean;
  unitId: string;
  unitName: string;
  positionId: string;
  positionName: string;
  roleKindId: string;
  roleKindName: string;
  roleKindCode: PresetOrganizationRole | null;
  isCompanyHead: boolean;
  managedUnitIds: string[];
  directSupervisorId: string | null;
  revision: number;
}

type RevisionedOrganizationInput = { operationKey: string; expectedRevision: number };

type RoleKindContent = { name: string; instruction: string; workLoop: string };
export type CreateRoleKindInput = RoleKindContent & { operationKey: string; roleKindId?: string };
export type PublishRoleKindInput = RoleKindContent & RevisionedOrganizationInput;
export type DeactivateRoleKindInput = RevisionedOrganizationInput;
export type ChangePositionRoleKindInput = RevisionedOrganizationInput & { roleKindId: string };
export type PublishPositionBriefInput = RevisionedOrganizationInput & { brief: string };
export type DeactivateRoleKindResult = { roleKindId: string; revision: number; active: false };
export type ChangePositionRoleKindResult = { positionId: string; roleKindId: string; revision: number };
export type PublishPositionBriefResult = { positionId: string; briefVersion: number; revision: number };

type StaffingIdentity = { operationKey: string; modelProfileId: string; profile?: string; personality?: string | null };
type NewPositionFields = { positionName: string; positionBrief: string; roleKindId?: string; apps?: string[] };
export type CreateOrganizationUnitInput = StaffingIdentity & NewPositionFields & {
  parentUnitId?: string;
  name: string;
  overview?: string;
  charterBody: string;
  headName: string;
};
export type AddOrganizationEmployeeInput = StaffingIdentity & { name: string } & (
  { positionId: string } | (NewPositionFields & { unitId: string })
);
export type OrganizationStaffingReceipt = { unitId: string; positionId: string; employeeId: string; agentId: string };

export type UpdatePositionAppsInput = RevisionedOrganizationInput & { apps: string[] };
export type UpdatePositionAppsResult = { positionId: string; unitId: string; apps: string[]; revision: number };

export type TransferEvidence =
  | { kind: 'bilateral'; sourceTaskId: string; expectedSourceTaskRevision: number; targetTaskId: string; expectedTargetTaskRevision: number }
  | { kind: 'lca_decision'; decisionTaskId: string; expectedDecisionTaskRevision: number; reason: string };

export interface TransferEmployeePositionInput {
  operationKey: string;
  targetPositionId: string;
  expectedEmployeeRevision: number;
  expectedSourcePositionRevision?: number;
  expectedTargetPositionRevision?: number;
  evidence?: TransferEvidence;
}

export interface TransferEmployeePositionResult {
  employeeId: string;
  previousPositionId: string;
  positionId: string;
  previousUnitId: string;
  unitId: string;
  revision: number;
  evidenceKind: 'same_manager' | TransferEvidence['kind'];
  lcaUnitId: string;
  evidenceTaskIds: string[];
  reconfirmationRequiredAppIds: string[];
  coveredByNewPositionAppIds: string[];
}

export interface UnitHandoff {
  handoffId: string;
  unitId: string;
  outgoingEmployeeId: string;
  incomingEmployeeId: string;
  initiatedBy: string;
  state: 'preparing' | 'completed' | 'cancelled';
  revision: number;
  createdAt: IsoUtcString;
  updatedAt: IsoUtcString;
  appliedAt: IsoUtcString | null;
  tasks: Array<{ taskId: string; duty: 'outgoing' | 'incoming' | 'coordination'; required: boolean;
    assigneeId: string; reviewerId: string; status: TaskStatus; revision: number }>;
  readiness: { readyToApply: boolean; unitHeadMatchesOutgoing: boolean; incomingActive: boolean;
    incomingHasOfficeInstallation: boolean; unacceptedRequiredTaskIds: string[]; mismatchedRequiredTaskIds: string[] };
}

export interface InitiateUnitHandoffInput {
  operationKey: string;
  handoffId?: string;
  unitId: string;
  incomingEmployeeId: string;
  expectedUnitRevision: number;
  reason?: string;
  coordinationEmployeeIds?: string[];
}

export interface ApplyUnitHandoffInput {
  operationKey: string;
  expectedHandoffRevision: number;
  expectedUnitRevision: number;
}

export type CancelUnitHandoffInput = Pick<ApplyUnitHandoffInput, 'operationKey' | 'expectedHandoffRevision'> & { reason?: string };

export type AppRequestState = 'needs_reconfirmation' | 'pending_approval' | 'approved' | 'rejected' | 'superseded_by_transfer';

export interface AppRequest {
  requestId: string;
  employeeId: string;
  appId: string;
  positionId: string;
  priorApprovalId: string | null;
  reason: string;
  state: AppRequestState;
  decidedByKind: 'employee' | 'human' | null;
  decidedByEmployeeId: string | null;
  decisionReason: string | null;
  currentApproverKind: 'employee' | 'human' | null;
  currentApproverEmployeeId: string | null;
  revision: number;
  createdAt: IsoUtcString;
  updatedAt: IsoUtcString;
  decidedAt: IsoUtcString | null;
}

export interface ListAppRequestsQuery {
  employeeId?: string;
  state?: AppRequestState;
  appId?: string;
}

export type DecideAppRequestInput = RevisionedOrganizationInput & { decision: 'approve' | 'reject'; reason?: string };

export const STAFFING_POSITION_BRIEF_MAX_BYTES = 2048;

export function isStaffingPositionBrief(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim() &&
    !value.includes('\0') && new TextEncoder().encode(value).byteLength <= STAFFING_POSITION_BRIEF_MAX_BYTES;
}

export interface EditPositionBriefInput {
  operationKey: string;
  expectedRevision: number;
  positionBrief: string;
}

export interface EditPositionBriefResult {
  employeeId: string;
  revision: number;
}

export interface StaffingOptions {
  positionBrief?: string;
  memoryEnabled?: false;
}

export interface AddExecutorInput extends StaffingOptions {
  operationKey: string;
  departmentId: string;
  name: string;
  modelProfileId: string;
}

export interface AddExecutorResult {
  employeeId: string;
  agentId: string;
}

export interface CreateDepartmentInput extends StaffingOptions {
  operationKey: string;
  name: string;
  routerName: string;
  modelProfileId: string;
}

export interface CreateDepartmentResult extends AddExecutorResult {
  departmentId: string;
}

export interface DepartmentNode {
  departmentId: string;
  name: string;
  overview?: string;
  revision?: number;
  canAddExecutor?: true;
  router: EmployeeProfileSummary | null;
  executors: EmployeeProfileSummary[];
  inactiveMembers: EmployeeProfileSummary[];
}

export interface StaffingPolicy {
  unitIds: string[];
  createUnitParentIds?: string[];
  hireUnderParentIds?: string[];
  apps: string[];
  modelProfileId: string;
  maxActive: number;
  maxCreatesPerDay: number;
}

export interface DelegationSettings {
  employeeId: string;
  controlRevision: number;
  policy: StaffingPolicy | null;
}

export interface DepartmentDecision {
  taskId: string;
  reqVersion: number;
  submissionId: string;
}

export interface OrganizationSnapshot {
  delegation?: DelegationSettings;
  tenant: CompanySummary;
  canCreateDepartment?: true;
  canRenameOrganization?: true;
  supportsStaffingPositionBrief?: true;
  supportsStaffingMemoryOptOut?: true;
  supportsCompanyKnowledgeRelease?: true;
  supportsUnitCharters?: true;
  supportsV20Organization?: true;
  supportsOrganizationChanges?: true;
  supportsRoleKinds?: true;
  supportsPositionBrief?: true;
  orgUnits?: OrganizationUnit[];
  positions?: OrganizationPosition[];
  roleKinds?: OrganizationRoleKind[];
  employees?: OrganizationEmployee[];
  rootUnit?: OrganizationUnit | null;
  supportsExecutorTransfer?: true;
  supportsRouterHandoff?: true;
  chief: EmployeeProfileSummary | null;
  departments: DepartmentNode[];
  unassignedOrInactiveEmployees: EmployeeProfileSummary[];
  asOf: IsoUtcString;
}

export interface TransferExecutorInput {
  operationKey: string;
  departmentId: string;
  expectedRevision: number;
  planTaskId: string;
  expectedPlanRevision: number;
}

export interface TransferExecutorResult {
  employeeId: string;
  departmentId: string;
  revision: number;
}

export interface RouterHandoffPreview {
  departmentId: string;
  taskId: string;
  taskRevision: number;
  submissionId: string;
  documentVersion: number;
  body: string;
  outgoingEmployeeId: string;
  outgoingRevision: number;
  incomingEmployeeId: string;
  incomingRevision: number;
}

export type RouterHandoffResult = Omit<RouterHandoffPreview, 'body'>;
export type ConfirmRouterHandoffInput = Omit<RouterHandoffResult, 'taskId'> & { operationKey: string };

export interface PublishedKnowledgeSummary {
  knowledgeId: string;
  title: string;
  departmentId: string;
  publishedVersion: number;
  audience: 'department' | 'company';
}

export type PublishedKnowledgePage = Pick<CursorPage<PublishedKnowledgeSummary>, 'items' | 'nextCursor'>;

export interface PublishedKnowledgeDetail extends PublishedKnowledgeSummary {
  revision: number;
  body: string;
  sourceTasks: { entity_type: 'task'; id: string }[];
  publishedAt: IsoUtcString;
}

export interface CompanyKnowledgeReleaseInput {
  operationKey: string;
  expectedRevision: number;
  publishedVersion: number;
}

export interface CompanyKnowledgeReleaseResult {
  knowledgeId: string;
  publishedVersion: number;
  revision: number;
  audience: 'company';
}

export interface SetInitialEmployeeModelInput {
  operationKey: string;
  expectedControlRevision: number;
  modelProfileId: string;
  expectedProfileRevision: number;
}

export interface SetInitialEmployeeModelResult {
  agentId: string;
  modelProfileId: string;
  controlRevision: number;
}

export interface EmployeeModelSwitch {
  currentEffort?: ReasoningEffort;
  targetEffort?: ReasoningEffort;
  controlRevision: number;
  switchRevision: number;
  currentProfileId: string;
  currentProfileRevision: number;
  status: 'available' | 'pending' | 'blocked' | 'applied';
  targetProfileId?: string;
  reason?: string;
}

export interface RequestModelSwitchInput extends SetInitialEmployeeModelInput {
  reasoningEffort?: ReasoningEffort;
  expectedSwitchRevision: number;
  currentProfileId: string;
  currentProfileRevision: number;
}

export interface RequestModelSwitchResult {
  status: 'pending' | 'available';
  modelProfileId: string;
}

export interface EmployeeModelCutover {
  status: 'available' | 'awaiting_source_approval';
  controlRevision: number;
  modelProfileId: string;
  originalModelProfileId?: string;
  canRestore?: boolean;
  canValidate?: boolean;
  targetProfileRevision?: number;
  validation?: IsolatedModelValidation;
  canHandoff?: true;
  handoff?: IsolatedModelValidation;
}

export interface IsolatedModelValidation {
  status: 'queued' | 'sent-unconfirmed' | 'answered' | 'not-sent' | 'rejected';
  text?: string;
}

export interface ValidateModelCutoverInput extends SetInitialEmployeeModelInput {
  content: string;
}

export interface ValidateModelCutoverResult extends SetInitialEmployeeModelResult {
  status: 'queued';
}

export const MODEL_HANDOFF_EXCERPT_MAX_BYTES = 4096;

interface ModelHandoffBrief {
  taskId: string;
  revision: number;
  reqVersion: number;
  brief: string;
}

export interface ModelHandoffSource extends ModelHandoffBrief {
  evidence: ModelHandoffBrief[];
}

export type ModelHandoffExcerpt = Omit<ModelHandoffBrief, 'brief'> & { excerpt: string };

export interface PreviewModelHandoffInput extends SetInitialEmployeeModelInput {
  task: ModelHandoffExcerpt;
  evidence?: ModelHandoffExcerpt;
}

export interface ModelHandoffPreview {
  approval: string;
  target: {
    profileId: string;
    configurationRevision: number;
    providerId: string;
    baseURL: string;
    modelId: string;
  };
  system: string;
  content: string;
  budget: { estimated: number; inputLimit: number; outputReserved: number; contextWindow: number };
}

export type SubmitModelHandoffInput = PreviewModelHandoffInput & Pick<ModelHandoffPreview, 'approval'>;

export type StageModelCutoverInput = SetInitialEmployeeModelInput;
export type RestoreModelCutoverInput = Pick<StageModelCutoverInput, 'operationKey' | 'expectedControlRevision'>;

export interface ModelCutoverResult extends SetInitialEmployeeModelResult {
  status: 'awaiting_source_approval' | 'restored';
}

export interface EmployeeInspectorResponse {
  supportsModelCutover?: true;
  profile: EmployeeProfileSummary & {
    bioOrInstructionsSummary?: string | null;
    positionBrief?: string;
    canEditPositionBrief?: true;
    profileRevision?: number;
    initialModelControlRevision?: number;
    modelSwitch?: EmployeeModelSwitch;
    modelCutover?: EmployeeModelCutover;
    createdAt: IsoUtcString;
  };
  tasks: {
    asAssignee: TaskTreeItem[];
    asReviewer: TaskTreeItem[];
    cleanupResponsibilities: TaskTreeItem[];
  };
  recentConversations: AuditConversationSummary[];
  asOf: IsoUtcString;
}

// ============================================================================
// 7) Governance（Host 控制 + H06 W01 Watchdog 只读）
// ============================================================================

export interface CloseReportSummary {
  scope?: 'app' | 'desktop';
  installationId?: string;
  resourcesReleased: boolean;
  unresolvedInvocationCount: number;
  failureCount: number;
  closedAt: IsoUtcString;
  summary?: string | null;
}

export interface AgentAppGrantStatus {
  installationId: string;
  appDefinitionId: string;
  appName: string;
  grantId: string;
  status: 'active' | 'revoking' | 'revoked';
  installationEnabled?: boolean;
  updatedAt: IsoUtcString;
}

export interface GovernanceAgentHostState {
  employeeId: string;
  agentId: string;
  displayName: string;
  role: EmployeeRole;
  activity: AgentActivitySummary;
  operationalControl: {
    paused: boolean;
    /** Only present when the host supports independent stop/start alongside pause/resume. */
    stopped?: boolean;
    pauseReason?: string | null;
    controlRevision: number;
    recoveryBlocked: boolean;
    recoveryBlockReason?: string | null;
    revocationConverging: boolean;
    restarting?: boolean;
    pendingRecoveryCount?: number;
    modelCutoverPending?: true;
  };
  appGrants: AgentAppGrantStatus[];
  lastCloseReport: CloseReportSummary | null;
  pendingAttentionCount: number;
}

export interface GovernanceHostSnapshot {
  hostOnline: boolean;
  hostEpoch: number | null;
  storageHealth: 'healthy' | 'degraded' | 'unavailable';
  capacity: {
    maxConcurrentRuns: number;
    activeRuns: number;
    queuedRuns: number;
    maxWorkers: number;
    activeWorkers: number;
    hotIdleWorkers: number;
    overCapacity?: boolean;
  } | null;
  agents: GovernanceAgentHostState[];
  asOf: IsoUtcString;
}

export interface RuntimeSettingBounds {
  min: number;
  max: number;
  default: number;
}

export interface RuntimeSettingsSnapshot {
  revision: number;
  maxConcurrentRuns: number;
  maxWorkers: number;
  idleTimeoutSeconds: number;
  limits: {
    maxConcurrentRuns: RuntimeSettingBounds;
    maxWorkers: RuntimeSettingBounds;
    idleTimeoutSeconds: RuntimeSettingBounds;
  };
  capacity: NonNullable<GovernanceHostSnapshot['capacity']>;
}

export interface SaveRuntimeSettingsInput {
  operationKey?: string;
  expectedRevision: number;
  maxConcurrentRuns: number;
  maxWorkers: number;
  idleTimeoutSeconds: number;
}

export type HostControlActionType =
  | 'start'
  | 'stop'
  | 'pause'
  | 'resume'
  | 'restart'
  | 'retry_close'
  | 'revoke_app_grant'
  | 'restore_app_grant'
  | 'clear_recovery_blocker';

export interface HostControlActionInput {
  operationKey: string;
  agentId: string;
  action: HostControlActionType;
  expectedControlRevision?: number;
  installationId?: string;
  grantId?: string;
  reason: string;
}

export interface HostControlActionResult {
  agent: GovernanceAgentHostState;
  asOf: IsoUtcString;
}

export interface WatchdogCoverageGap {
  gapId: string;
  fromSeq: number;
  toSeq: number;
  reason: string;
  affectedScope: 'space' | 'agent';
  agentId?: string | null;
  recordedAt: IsoUtcString;
}

export type WatchdogOutcomeClass =
  | 'valid_success'
  | 'terminal_rejected_not_dispatched'
  | 'terminal_rejected_after_admission_or_uncertain'
  | 'terminal_failed'
  | 'unresolved_accepted'
  | 'unresolved_unknown'
  | 'closed_uncertain'
  | 'intent_or_unobserved_attempt'
  | 'insufficient_evidence';

export type WatchdogEvidenceStatus =
  | 'terminal_only'
  | 'unresolved'
  | 'evidence_reconciled'
  | 'incomplete';

export interface WatchdogIncidentSample {
  operationId: string;
  requestCorrelation?: string | null;
  callOrdinal?: number | null;
  outcomeClass: WatchdogOutcomeClass;
  factVersion: number;
  safeErrorCode?: string | null;
  observedAt: IsoUtcString;
}

export interface WatchdogIncidentReport {
  incidentId: string;
  ruleVersion: string;
  patternKind: 'repeated_non_success_A' | 'reissued_while_unresolved_B';
  severity: 'notice' | 'warning';
  highestSeverity: 'notice' | 'warning';
  sealed: boolean;
  evidenceStatus: WatchdogEvidenceStatus;
  agentId: string;
  employeeId?: string | null;
  displayName?: string | null;
  targetInstallationRef: string;
  publicToolName: string;
  firstObservedAt: IsoUtcString;
  lastObservedAt: IsoUtcString;
  uniqueMemberCount: number;
  triggerCount: number;
  samples: WatchdogIncidentSample[];
  asOfSeq: number;
}

export interface WatchdogReportsQuery {
  cursor?: string;
  limit?: number;
  agentId?: string;
}

export interface WatchdogReportsResponse {
  autoInterventionEnabled: false;
  asOfSeq: number;
  committedCursorSeq: number;
  gcFloorSeq: number;
  coverageStatus: 'complete' | 'partial_with_gaps' | 'unavailable';
  coverageSummary: {
    processedCount: number | null;
    matchableCount: number | null;
    excludedCount: number | null;
    excludedReasonCounts?: Record<string, number>;
  };
  coverageGaps: WatchdogCoverageGap[];
  items: WatchdogIncidentReport[];
  nextCursor: string | null;
  hasMore: boolean;
  asOf: IsoUtcString;
}

// ============================================================================
// 8) SSE 失效流（X10）
// ============================================================================

export type AgentActivityEntryKind = 'tool_call' | 'agent_message';

export type AgentToolCallStatus =
  | 'intended'
  | 'armed'
  | 'succeeded'
  | 'failed'
  | 'unknown'
  | 'not_dispatched'
  | 'interrupted_before_arm';

export interface AgentToolCallActivityItem {
  id: string;
  kind: 'tool_call';
  requestId: string;
  operationId: string;
  toolCallId: string;
  toolName: string;
  installationId: string | null;
  status: AgentToolCallStatus;
  argsPreview: string | null;
  resultPreview: string | null;
  errorCode: string | null;
  truncated: boolean;
  redacted: boolean;
  createdAt: IsoUtcString;
  updatedAt: IsoUtcString;
}

export interface AgentMessageActivityItem {
  id: string;
  kind: 'agent_message';
  requestId: string;
  finishReason: 'stop' | 'tool-calls' | null;
  status: 'accepted' | 'interrupted';
  modelProfileId: string;
  modelLabel: string | null;
  text: string | null;
  truncated: boolean;
  redacted: boolean;
  createdAt: IsoUtcString;
}

export type AgentActivityEntry = AgentToolCallActivityItem | AgentMessageActivityItem;

export interface EmployeeActivitiesQuery {
  cursor?: string;
  limit?: number;
}

export interface EmployeeActivitiesResponse {
  employeeId: string;
  agentId: string;
  items: AgentActivityEntry[];
  nextCursor: string | null;
  hasMore: boolean;
  asOf: IsoUtcString;
}

export interface EmployeeReminderItem {
  reminderId: string;
  status: 'scheduled' | 'due' | 'acknowledged' | 'cancelled';
  revision: number;
  triggerAt: IsoUtcString | null;
  note: string | null;
  isDailyReview?: boolean;
  linkedTaskId: string | null;
  linkedTaskTitle: string | null;
}

export interface EmployeeScheduleResponse {
  employeeId: string;
  calendarEnabled: boolean;
  reminders: EmployeeReminderItem[];
  taskDeadlines: UpcomingDueItem[];
  asOf: IsoUtcString;
}

export type TenantInvalidationResource =
  | 'overview'
  | 'chief_messages'
  | 'conversations'
  | 'tasks'
  | 'organization'
  | 'governance_host'
  | 'governance_watchdog'
  | 'agent_activities';

export interface TenantInvalidationEvent {
  tenantId: string;
  streamEpoch: string;
  seq: number;
  asOf: IsoUtcString;
  resources: TenantInvalidationResource[];
}

export type SseConnectionState = 'connecting' | 'open' | 'reconnecting' | 'offline';

export interface TenantEventHandlers {
  onInvalidation: (event: TenantInvalidationEvent) => void;
  onFullRefreshRequired: (reason: 'initial_open' | 'reconnected' | 'epoch_changed' | 'seq_gap') => void;
  onConnectionStateChange?: (state: SseConnectionState, error?: Error) => void;
}

export interface TenantEventSubscription {
  close: () => void;
}

// ============================================================================
// 9) HumanApiClient 统一抽象接口（21 端点 1:1 映射）
// ============================================================================

export interface HumanApiClient {
  readonly mode: 'local-api' | 'fixture';

  getChannel?(tenant:string,platform:MessagePlatform):Promise<ChannelStatus>;
  changeChannel?(tenant:string,platform:MessagePlatform,input:ChannelChange):Promise<ChannelStatus & {code?:string}>;
  getFeishu?(tenant:string):Promise<FeishuStatus>;
  changeFeishu?(tenant:string,input:FeishuChange):Promise<FeishuStatus & {code?:string}>;
  getWebSettings?(): Promise<WebSettings>;
  updateWebSettings?(input: WebInput): Promise<WebSettings>;
  getRuntimeSettings?(): Promise<RuntimeSettingsSnapshot>;
  saveRuntimeSettings?(input: SaveRuntimeSettingsInput): Promise<RuntimeSettingsSnapshot>;
  getBootstrapStatus(opts?: RequestOptions): Promise<BootstrapStatusResponse>;
  getCatalogModels(routeId: string, opts?: RequestOptions): Promise<{models: CatalogModel[]}>;
  discoverModels(input: DiscoverModelsInput, opts?: RequestOptions): Promise<DiscoverModelsResponse>;
  upsertModelProfile(
    input: UpsertModelProfileInput,
    opts?: RequestOptions,
  ): Promise<UpsertModelProfileResponse>;
  deleteModelProfile?(
    input: DeleteModelProfileInput,
    opts?: RequestOptions,
  ): Promise<DeleteModelProfileResponse>;
  createCompany(
    input: CreateCompanyInput,
    opts?: RequestOptions,
  ): Promise<CompanyProvisioningResult>;
  getCompanyProvisioning(
    operationKey: string,
    opts?: RequestOptions,
  ): Promise<CompanyProvisioningResult>;

  getCompanyOverview(
    tenantId: string,
    opts?: RequestOptions,
  ): Promise<CompanyOverviewResponse>;

  listChiefMessages(
    tenantId: string,
    query?: ChiefMessagesQuery,
    opts?: RequestOptions,
  ): Promise<CursorPage<ChiefMessageItem>>;
  sendChiefMessage(
    tenantId: string,
    input: SendChiefMessageInput,
    opts?: RequestOptions,
  ): Promise<SendChiefMessageResponse>;

  listAuditConversations(
    tenantId: string,
    query?: AuditConversationsQuery,
    opts?: RequestOptions,
  ): Promise<CursorPage<AuditConversationSummary>>;
  readAuditMessages(
    tenantId: string,
    conversationId: string,
    window?: AuditMessagesWindowQuery,
    opts?: RequestOptions,
  ): Promise<AuditMessagesWindowResponse>;

  listTaskTree(
    tenantId: string,
    filter?: TaskTreeFilter,
    opts?: RequestOptions,
  ): Promise<CursorPage<TaskTreeItem>>;
  getTaskDetail(
    tenantId: string,
    taskId: string,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse>;
  reviewHumanTask(
    tenantId: string,
    taskId: string,
    input: HumanTaskReviewInput,
    opts?: RequestOptions,
  ): Promise<HumanTaskReviewReceipt>;
  grantCleanupRole(
    tenantId: string,
    taskId: string,
    input: GrantCleanupRoleInput,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse>;
  revokeCleanupRole(
    tenantId: string,
    taskId: string,
    grantId: string,
    input: RevokeCleanupRoleInput,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse>;
  recordHumanVerification(
    tenantId: string,
    taskId: string,
    input: RecordHumanVerificationInput,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse>;
  submitAuthorizedCleanupAction(
    tenantId: string,
    taskId: string,
    input: SubmitAuthorizedCleanupActionInput,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse>;

  getOrganization(
    tenantId: string,
    opts?: RequestOptions,
  ): Promise<OrganizationSnapshot>;
  listOwnerPublishedKnowledge(
    tenantId: string,
    query?: { limit?: number; cursor?: string },
    opts?: RequestOptions,
  ): Promise<PublishedKnowledgePage>;
  readOwnerPublishedKnowledge(
    tenantId: string,
    knowledgeId: string,
    opts?: RequestOptions,
  ): Promise<PublishedKnowledgeDetail>;
  publishCompanyKnowledge(
    tenantId: string,
    knowledgeId: string,
    input: CompanyKnowledgeReleaseInput,
    opts?: RequestOptions,
  ): Promise<CompanyKnowledgeReleaseResult>;
  editCompany(
    tenantId: string,
    input: EditCompanyInput,
    opts?: RequestOptions,
  ): Promise<CompanySummary>;
  editOrganizationText(
    tenantId: string,
    input: EditOrganizationTextInput,
    opts?: RequestOptions,
  ): Promise<{ revision: number }>;
  renameOrganization(
    tenantId: string,
    input: RenameOrganizationInput,
    opts?: RequestOptions,
  ): Promise<{ revision: number }>;
  readUnitCharter(tenantId: string, unitId: string, opts?: RequestOptions): Promise<UnitCharterDetail>;
  changeUnitCharter(tenantId: string, unitId: string, action: UnitCharterAction, opts?: RequestOptions): Promise<UnitCharterReceipt>;
  createOrganizationUnit?(tenantId: string, input: CreateOrganizationUnitInput, opts?: RequestOptions): Promise<OrganizationStaffingReceipt>;
  addOrganizationEmployee?(tenantId: string, input: AddOrganizationEmployeeInput, opts?: RequestOptions): Promise<OrganizationStaffingReceipt>;
  createRoleKind?(tenantId: string, input: CreateRoleKindInput, opts?: RequestOptions): Promise<OrganizationRoleKind>;
  publishRoleKindVersion?(tenantId: string, roleKindId: string, input: PublishRoleKindInput, opts?: RequestOptions): Promise<OrganizationRoleKind>;
  deactivateRoleKind?(tenantId: string, roleKindId: string, input: DeactivateRoleKindInput, opts?: RequestOptions): Promise<DeactivateRoleKindResult>;
  changePositionRoleKind?(tenantId: string, positionId: string, input: ChangePositionRoleKindInput, opts?: RequestOptions): Promise<ChangePositionRoleKindResult>;
  publishPositionBrief?(tenantId: string, positionId: string, input: PublishPositionBriefInput, opts?: RequestOptions): Promise<PublishPositionBriefResult>;
  updatePositionApps?(tenantId: string, positionId: string, input: UpdatePositionAppsInput, opts?: RequestOptions): Promise<UpdatePositionAppsResult>;
  transferEmployeePosition?(tenantId: string, employeeId: string, input: TransferEmployeePositionInput, opts?: RequestOptions): Promise<TransferEmployeePositionResult>;
  listUnitHandoffs?(tenantId: string, unitId?: string, opts?: RequestOptions): Promise<UnitHandoff[]>;
  readUnitHandoff?(tenantId: string, handoffId: string, opts?: RequestOptions): Promise<UnitHandoff>;
  initiateUnitHandoff?(tenantId: string, input: InitiateUnitHandoffInput, opts?: RequestOptions): Promise<UnitHandoff>;
  applyUnitHandoff?(tenantId: string, handoffId: string, input: ApplyUnitHandoffInput, opts?: RequestOptions): Promise<UnitHandoff>;
  cancelUnitHandoff?(tenantId: string, handoffId: string, input: CancelUnitHandoffInput, opts?: RequestOptions): Promise<UnitHandoff>;
  listAppRequests?(tenantId: string, query?: ListAppRequestsQuery, opts?: RequestOptions): Promise<AppRequest[]>;
  decideAppRequest?(tenantId: string, requestId: string, input: DecideAppRequestInput, opts?: RequestOptions): Promise<AppRequest>;
  addExecutor(
    tenantId: string,
    input: AddExecutorInput,
    opts?: RequestOptions,
  ): Promise<AddExecutorResult>;
  configureStaffingPolicy?(tenantId: string, settings: DelegationSettings, operationKey: string, opts?: RequestOptions): Promise<unknown>;
  executeDepartmentDecision?(tenantId: string, approval: DepartmentDecision, operationKey: string, opts?: RequestOptions): Promise<'ready' | 'reserved' | 'failed'>;
  createDepartment(
    tenantId: string,
    input: CreateDepartmentInput,
    opts?: RequestOptions,
  ): Promise<CreateDepartmentResult>;
  transferExecutor(
    tenantId: string,
    employeeId: string,
    input: TransferExecutorInput,
    opts?: RequestOptions,
  ): Promise<TransferExecutorResult>;
  readRouterHandoff?(
    tenantId: string,
    taskId: string,
    opts?: RequestOptions,
  ): Promise<RouterHandoffPreview>;
  confirmRouterHandoff?(
    tenantId: string,
    taskId: string,
    input: ConfirmRouterHandoffInput,
    opts?: RequestOptions,
  ): Promise<RouterHandoffResult>;
  getEmployeeInspector(
    tenantId: string,
    employeeId: string,
    opts?: RequestOptions,
  ): Promise<EmployeeInspectorResponse>;
  listEmployeeActivities(
    tenantId: string,
    employeeId: string,
    query?: EmployeeActivitiesQuery,
    opts?: RequestOptions,
  ): Promise<EmployeeActivitiesResponse>;
  getEmployeeSchedule(
    tenantId: string,
    employeeId: string,
    opts?: RequestOptions,
  ): Promise<EmployeeScheduleResponse>;
  editPositionBrief?(
    tenantId: string,
    employeeId: string,
    input: EditPositionBriefInput,
    opts?: RequestOptions,
  ): Promise<EditPositionBriefResult>;
  setInitialEmployeeModel(
    tenantId: string,
    employeeId: string,
    input: SetInitialEmployeeModelInput,
    opts?: RequestOptions,
  ): Promise<SetInitialEmployeeModelResult>;
  requestModelSwitch?(
    tenantId: string,
    employeeId: string,
    input: RequestModelSwitchInput,
    opts?: RequestOptions,
  ): Promise<RequestModelSwitchResult>;
  stageModelCutover?(
    tenantId: string,
    employeeId: string,
    input: StageModelCutoverInput,
    opts?: RequestOptions,
  ): Promise<ModelCutoverResult>;
  restoreModelCutover?(
    tenantId: string,
    employeeId: string,
    input: RestoreModelCutoverInput,
    opts?: RequestOptions,
  ): Promise<ModelCutoverResult>;
  validateModelCutover?(
    tenantId: string,
    employeeId: string,
    input: ValidateModelCutoverInput,
    opts?: RequestOptions,
  ): Promise<ValidateModelCutoverResult>;

  readModelHandoffSource?(
    tenantId: string,
    employeeId: string,
    taskId: string,
    opts?: RequestOptions,
  ): Promise<ModelHandoffSource>;
  previewModelHandoff?(
    tenantId: string,
    employeeId: string,
    input: PreviewModelHandoffInput,
    opts?: RequestOptions,
  ): Promise<ModelHandoffPreview>;
  submitModelHandoff?(
    tenantId: string,
    employeeId: string,
    input: SubmitModelHandoffInput,
    opts?: RequestOptions,
  ): Promise<ValidateModelCutoverResult>;

  getGovernanceSnapshot(
    tenantId: string,
    opts?: RequestOptions,
  ): Promise<GovernanceHostSnapshot>;
  executeHostControl(
    tenantId: string,
    input: HostControlActionInput,
    opts?: RequestOptions,
  ): Promise<HostControlActionResult>;
  listWatchdogReports(
    tenantId: string,
    query?: WatchdogReportsQuery,
    opts?: RequestOptions,
  ): Promise<WatchdogReportsResponse>;

  subscribeTenantEvents(
    tenantId: string,
    handlers: TenantEventHandlers,
    opts?: RequestOptions,
  ): TenantEventSubscription;
}

export type WebInput = {revision:number;search:'off'|'auto'|'messages'|'api';fetch:'off'|'http'|'api';credential:string;denied:string[];apiKey?:string};
export type WebSettings = WebInput & {autoProfile?:string;autoAmbiguous?:boolean;ready:boolean;profiles:{id:string;label:string}[];employees:{agentId:string;name:string;tenantId:string}[]};
