export type EmployeeRole = 'chief' | 'department_router' | 'executor';
export type TaskStatus = 'assigned' | 'pending_review' | 'revision_requested' | 'accepted' | 'cancelled';
export type CleanupStatus = 'cleanup_pending' | 'settled';
export type ExternalEffects = 'none' | 'settled' | 'unknown';
export type EntityType = 'employee' | 'department' | 'dm' | 'message' | 'task';
export type EntityRef = Readonly<{ entity_type: EntityType; id: string }>;
export type ReminderRef = Readonly<{ entity_type: 'reminder'; id: string }>;
export type KnowledgeRef = Readonly<{ entity_type: 'knowledge'; id: string }>;
export type ChannelRef = Readonly<{ entity_type: 'channel' | 'thread'; id: string }>;
export type OfficeRef = EntityRef | ReminderRef | KnowledgeRef | ChannelRef;

export interface OfficeWorkerBinding {
  tenantId: string;
  employeeId: string;
  agentId: string;
  installationId: string;
  incarnationId: string;
  grantId: string;
}

export interface OfficeWorkerLaunch {
  bindingId: string;
  config: { office: { endpoint: string; credential: string; calendarEnabled?: true; knowledgeEnabled?: true; channelsEnabled?: true } };
}

export interface OfficeAttention extends OfficeWorkerBinding {
  requestId: string;
  homeProjectionSeq: number;
  createdAt: number;
}

export type OfficeAttentionCursor = Pick<OfficeAttention, 'createdAt' | 'requestId'>;

export interface PrivateChannelSeed {
  tenantId: string;
  channelId: string;
  title: string;
  purpose?: string;
  members: readonly { employeeId: string; readFromSeq: number }[];
}

export interface OfficeServiceOptions {
  dbPath: string;
  spaceId: string;
  launchId: string;
  hostEpoch: number;
  calendarEnabled?: true;
  knowledgeEnabled?: true;
  channelsEnabled?: true;
  channelSeeds?: readonly PrivateChannelSeed[];
}

export interface OfficeEmployeeSeed {
  employeeId: string;
  agentId: string;
  name: string;
  role: EmployeeRole;
  departmentId: string | null;
  profile: string;
}

export interface ProvisionTenantInput {
  operationKey: string;
  tenant: { tenantId: string; name: string; overview: string };
  department: { departmentId: string; name: string; overview: string };
  employees: readonly OfficeEmployeeSeed[];
}

export interface EditCompanyInput {
  operationKey: string;
  expectedRevision: number;
  name: string;
  overview: string;
}

export interface EditPositionBriefInput {
  operationKey: string;
  expectedRevision: number;
  positionBrief: string;
}

export interface RenameOrganizationInput {
  operationKey: string;
  expectedRevision: number;
  target: { entity_type: 'department' | 'employee'; id: string };
  name: string;
}

export interface EditOrganizationTextInput {
  operationKey: string;
  expectedRevision: number;
  target: { entity_type: 'department' | 'employee'; id: string };
  text: string;
}

export interface AddExecutorInput {
  operationKey: string;
  employee: OfficeEmployeeSeed & { role: 'executor'; departmentId: string };
  binding?: OfficeWorkerBinding;
  positionBrief?: string;
}

export interface CreateDepartmentInput {
  operationKey: string;
  department: ProvisionTenantInput['department'];
  employee: OfficeEmployeeSeed & { role: 'department_router'; departmentId: string };
  binding: OfficeWorkerBinding;
  positionBrief?: string;
}

export interface OfficeEmployee extends OfficeEmployeeSeed {
  active: boolean;
  revision: number;
  createdAt: string;
}

export interface OfficeOrganization {
  tenant: ProvisionTenantInput['tenant'] & { revision?: number };
  departments: Array<ProvisionTenantInput['department'] & { revision: number }>;
  employees: OfficeEmployee[];
  asOf: string;
}

export interface ChiefQuotedContextInput {
  sourceKind: 'audit_message' | 'task';
  sourceConversationId?: string;
  sourceMessageId?: string;
  sourceTaskId?: string;
  sourceLabel: string;
  excerpt: string;
  capturedAt: string;
}

export interface SendChiefMessageInput {
  operationKey: string;
  content: string;
  quotedContext?: ChiefQuotedContextInput;
}

export interface ChiefMessagesQuery {
  cursor?: string;
  limit?: number;
  direction?: 'before' | 'after';
}

export interface HumanDeliveryReceipt {
  receiptId: string;
  rootTaskId: string;
  terminalRevision: number;
  status: 'pending' | 'unknown' | 'delivered';
  deliveryMessageId: string | null;
  updatedAt: string;
}

export type RootTaskDeliveryStage = 'in_execution' | 'cleanup_pending' | 'accepted_awaiting_chief_delivery' |
  'cancelled_awaiting_chief_delivery' | 'delivery_pending' | 'delivery_unknown' | 'delivered';

export interface TaskChildCounts {
  total: number;
  assigned: number;
  pendingReview: number;
  revisionRequested: number;
  accepted: number;
  cancelledPendingCleanup: number;
  cancelledSettled: number;
}

export interface ChiefRootTaskAnchor {
  rootTaskId: string;
  title: string;
  status: TaskStatus;
  assigneeId: string;
  assigneeName: string;
  cancellationCleanupStatus: CleanupStatus | null;
  deliveryStage: RootTaskDeliveryStage;
  deliveryReceipt: HumanDeliveryReceipt | null;
  childCounts: TaskChildCounts;
  updatedAt: string;
}

export interface ChiefMessageItem {
  messageId: string;
  conversationId: string;
  seq: number;
  sender: { kind: 'human_owner' | 'agent'; employeeId: string | null; displayName: string };
  content: string;
  createdAt: string;
  quotedContext: (ChiefQuotedContextInput & { accessGrantCreated: false }) | null;
  linkedRootTasks: ChiefRootTaskAnchor[];
  deliveredForRootTaskId: string | null;
  dispatchState: 'saved' | 'host_accepted' | 'handoff_completed' | 'unknown' | null;
}

export interface SendChiefMessageResponse {
  message: ChiefMessageItem;
  asOf: string;
}

export interface ChiefMessagesPage {
  items: ChiefMessageItem[];
  nextCursor: string | null;
  hasMore: boolean;
  asOf: string;
}

export type ReleaseScope = {
  hostEpoch: number;
  agentId: string;
  installationId: string;
  incarnationId: string;
  releasedAtMs: number;
};

export type AppReleaseProof = ReleaseScope & (
  | { reason: 'close_released'; runtimeInstanceId: string }
  | { reason: 'predecessor_host_exited'; runtimeInstanceId?: string }
);
