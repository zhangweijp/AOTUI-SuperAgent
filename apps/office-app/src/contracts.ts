export type OrgUnitSystemRole = 'org_design' | 'rapid_response';
export type PresetRoleKindCode = 'chief_router' | 'department_router' | 'executor';
export type TaskStatus = 'assigned' | 'pending_review' | 'revision_requested' | 'accepted' | 'cancelled';
export type CleanupStatus = 'cleanup_pending' | 'settled';
export type ExternalEffects = 'none' | 'settled' | 'unknown';
export type EntityType = 'employee' | 'org_unit' | 'position' | 'department' | 'dm' | 'message' | 'task';
export type EntityRef = Readonly<{ entity_type: EntityType; id: string }>;
export type ReminderRef = Readonly<{ entity_type: 'reminder'; id: string }>;
export type KnowledgeRef = Readonly<{ entity_type: 'knowledge'; id: string }>;
export type ChannelRef = Readonly<{ entity_type: 'channel' | 'thread'; id: string }>;
export type AppRequestRef = Readonly<{ entity_type: 'app_request'; id: string }>;
export type OfficeRef = EntityRef | ReminderRef | KnowledgeRef | ChannelRef | AppRequestRef;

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
  config: { office: { endpoint: string; credential: string; calendarEnabled?: true; knowledgeEnabled?: true; channelsEnabled?: true;
    skillsEnabled?: true; requestableAppIds?: readonly string[] } };
}

export interface OfficeSkillSummary {
  id: string;
  source: 'position' | 'project';
  description: string;
  revision: string;
}

export interface OfficeSkillSelection {
  id: string;
  revision: string;
  path?: string;
  fileRevision?: string;
}

export interface OfficeSkillAccess {
  binding: OfficeWorkerBinding;
  registrationId: string;
  positionId: string;
  positionRevision: number;
  positionSkills: readonly string[];
  isCurrent(): boolean;
}

export interface OfficeSkillActions {
  list(access: OfficeSkillAccess): Promise<OfficeSkillSummary[]>;
  select(access: OfficeSkillAccess, selection: OfficeSkillSelection | null): Promise<OfficeSkillSelection | null>;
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

export interface PrivilegeNarrowingScope {
  requestId: number;
  tenantId: string;
  employeeId?: string;
  method: string;
}

export interface PrivilegeNarrowingSettledEvent extends PrivilegeNarrowingScope {
  ok: boolean;
  result?: unknown;
  code?: string;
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
  onPrivilegeNarrowingStart?: (event: PrivilegeNarrowingScope) => void;
  onPrivilegeNarrowingSettled?: (event: PrivilegeNarrowingSettledEvent) => Promise<void> | void;
  onEntitlementChanged?: (event: { tenantId: string; method: string; result?: unknown }) => Promise<void> | void;
  requestableAppIds?: readonly string[];
}

export interface ProvisionUnitSeed {
  unitId: string;
  name?: string;
  overview?: string;
  charterBody?: string;
}

export interface ProvisionRoleKindSeed {
  roleKindId: string;
  name?: string;
  instruction?: string;
  workLoop?: string;
}

export interface ProvisionPositionSeed {
  positionId: string;
  name?: string;
  brief?: string;
  apps?: readonly string[];
  skills?: readonly string[];
}

export interface ProvisionEmployeeSeed {
  employeeId: string;
  agentId: string;
  name: string;
  profile: string;
}

export interface ProvisionTenantInput {
  operationKey: string;
  tenant: { tenantId: string; name: string; overview: string; timezone?: string };
  units: {
    root: ProvisionUnitSeed;
    orgDesign: ProvisionUnitSeed;
    rapidResponse: ProvisionUnitSeed;
  };
  roleKinds: {
    chiefRouter: ProvisionRoleKindSeed;
    departmentRouter: ProvisionRoleKindSeed;
    executor: ProvisionRoleKindSeed;
  };
  positions: {
    companyHead: ProvisionPositionSeed;
    orgDesignHead: ProvisionPositionSeed;
    generalExecutor: ProvisionPositionSeed;
  };
  employees: {
    companyHead: ProvisionEmployeeSeed;
    orgDesignHead: ProvisionEmployeeSeed;
    generalExecutor: ProvisionEmployeeSeed;
  };
}

export interface OfficeOrgUnit {
  acceptingWork: boolean;
  headReady: boolean;
  unitId: string;
  parentId: string | null;
  name: string;
  overview: string;
  headEmployeeId: string;
  systemRole: OrgUnitSystemRole | null;
  charterVersion: number;
  charterBody: string;
  active: boolean;
  revision: number;
}

export interface OfficeRoleKind {
  roleKindId: string;
  code: PresetRoleKindCode | null;
  name: string;
  currentVersion: number;
  instruction: string;
  workLoop: string;
  active: boolean;
  revision: number;
}

export interface OfficePosition {
  positionId: string;
  unitId: string;
  name: string;
  roleKindId: string;
  briefVersion: number;
  brief: string;
  apps: string[];
  skills: string[];
  active: boolean;
  revision: number;
}

export interface OfficeEmployee {
  employeeId: string;
  agentId: string;
  name: string;
  positionId: string;
  positionName: string;
  unitId: string;
  unitName: string;
  roleKindId: string;
  roleKindName: string;
  roleKindCode: PresetRoleKindCode | null;
  isCompanyHead: boolean;
  managedUnitIds: string[];
  directSupervisorId: string | null;
  profile: string;
  active: boolean;
  revision: number;
  createdAt: string;
}

export interface OfficeTenantSummary {
  tenantId: string;
  name: string;
  overview: string;
  timezone: string;
  revision: number;
  createdAt: string;
}

export interface OfficeOrganization {
  tenant: OfficeTenantSummary;
  orgUnits: OfficeOrgUnit[];
  roleKinds: OfficeRoleKind[];
  positions: OfficePosition[];
  employees: OfficeEmployee[];
  asOf: string;
}

export interface TrustedEmployeeGuidance {
  tenantId: string;
  employeeId: string;
  agentId: string;
  employeeName: string;
  companyName: string;
  companyOverview: string;
  positionId: string;
  positionName: string;
  positionRevision: number;
  briefVersion: number;
  positionBrief: string;
  unitId: string;
  unitName: string;
  unitHeadName: string;
  directSupervisorName: string | null;
  managedUnitNames: string[];
  roleKindId: string;
  roleKindCode: PresetRoleKindCode | null;
  roleKindName: string;
  roleKindVersion: number;
  roleInstruction: string;
  workLoop: string;
  myRoleRevision: number;
  homeProjectionSeq: number;
  approvedApps: string[];
  positionSkills: string[];
}

export interface DelegationCandidate {
  employeeId: string;
  name: string;
  positionId: string;
  positionName: string;
  unitId: string;
  unitName: string;
  isUnitHead: boolean;
}

export interface EditCompanyInput {
  operationKey: string;
  expectedRevision: number;
  name: string;
  overview: string;
  timezone?: string;
}

export interface RenameOrganizationInput {
  operationKey: string;
  expectedRevision: number;
  target: { entity_type: 'org_unit' | 'employee' | 'position'; id: string };
  name: string;
}

export interface EditOrganizationTextInput {
  operationKey: string;
  expectedRevision: number;
  target: { entity_type: 'org_unit' | 'employee'; id: string };
  text: string;
}

export interface CreateRoleKindInput {
  operationKey: string;
  roleKindId?: string;
  name: string;
  instruction: string;
  workLoop: string;
}

export interface PublishRoleKindInput {
  operationKey: string;
  expectedRevision: number;
  name: string;
  instruction: string;
  workLoop: string;
}

export interface DeactivateRoleKindInput {
  operationKey: string;
  expectedRevision: number;
}

export interface ChangePositionRoleKindInput {
  operationKey: string;
  expectedRevision: number;
  roleKindId: string;
}

export interface PublishPositionBriefInput {
  operationKey: string;
  expectedRevision: number;
  brief: string;
}

export interface CreateUnitWithStaffInput {
  approval?: {taskId:string;reqVersion:number;submissionId:string};
  deferAvailability?: boolean;
  operationKey: string;
  parentUnitId?: string;
  unitId: string;
  name: string;
  overview?: string;
  charterBody: string;
  positionId: string;
  positionName: string;
  positionBrief: string;
  roleKindId?: string;
  apps?: readonly string[];
  skills?: readonly string[];
  employee: ProvisionEmployeeSeed;
  binding?: OfficeWorkerBinding;
}

export interface AddPositionWithStaffInput {
  operationKey: string;
  unitId: string;
  positionId: string;
  name: string;
  brief: string;
  roleKindId?: string;
  apps?: readonly string[];
  skills?: readonly string[];
  employee: ProvisionEmployeeSeed;
  binding?: OfficeWorkerBinding;
  expectedUnitRevision?: number;
  deferAvailability?: boolean;
}

export interface AddEmployeeToPositionInput {
  operationKey: string;
  positionId: string;
  employee: ProvisionEmployeeSeed;
  binding?: OfficeWorkerBinding;
  expectedUnitRevision?: number;
  expectedPositionRevision?: number;
  deferAvailability?: boolean;
}

export interface StaffingRegistrationRef {
  operationKey: string;
  callerEmployeeId?: string;
  employeeId: string;
  agentId: string;
}

export type ReadStaffingRegistrationInput = StaffingRegistrationRef;
export type HoldStaffingRegistrationInput = StaffingRegistrationRef;

export interface PublishStaffingRegistrationInput extends StaffingRegistrationRef {
  binding: OfficeWorkerBinding;
  unitId: string;
  positionId: string;
  approvedApps: readonly string[];
}

export interface StaffingRegistrationReceipt {
  unitId: string;
  positionId: string;
  employeeId: string;
  agentId: string;
}

export interface StaffingRegistrationEmployee {
  employeeId: string;
  agentId: string;
  active: boolean;
  positionId: string;
  unitId: string;
  approvedApps: string[];
}

export interface StaffingRegistrationInstallation {
  installationId: string;
  incarnationId: string;
  grantId: string;
  revoked: boolean;
}

export interface StaffingRegistrationRecord {
  registered: boolean;
  held: boolean;
  published: boolean;
  receipt: StaffingRegistrationReceipt | null;
  employee: StaffingRegistrationEmployee | null;
  installation: StaffingRegistrationInstallation | null;
}

export interface HoldStaffingRegistrationResult {
  registered: boolean;
  held: boolean;
  published: boolean;
}

export interface PublishStaffingRegistrationResult {
  unitId: string;
  positionId: string;
  employeeId: string;
  agentId: string;
  published: true;
}

export type AutonomousStaffingTarget = { unitId: string } | { positionId: string } | {approval:{taskId:string;reqVersion:number;submissionId:string}};

export interface SetUnitHeadInput {
  operationKey: string;
  unitId: string;
  headEmployeeId: string;
  expectedUnitRevision: number;
}

export type TransferEvidence =
  | {
      kind: 'bilateral';
      sourceTaskId: string;
      expectedSourceTaskRevision: number;
      targetTaskId: string;
      expectedTargetTaskRevision: number;
    }
  | {
      kind: 'lca_decision';
      decisionTaskId: string;
      expectedDecisionTaskRevision: number;
      reason: string;
    };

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
  evidenceKind: 'same_manager' | 'bilateral' | 'lca_decision';
  lcaUnitId: string;
  evidenceTaskIds: string[];
  reconfirmationRequiredAppIds: string[];
  coveredByNewPositionAppIds: string[];
}

export interface UpdatePositionAppsInput {
  operationKey: string;
  expectedRevision: number;
  apps: readonly string[];
}

export interface UpdatePositionAppsResult {
  positionId: string;
  unitId: string;
  apps: string[];
  revision: number;
}

export interface UpdatePositionSkillsInput {
  operationKey: string;
  expectedRevision: number;
  skills: readonly string[];
}

export interface UpdatePositionSkillsResult {
  positionId: string;
  unitId: string;
  skills: string[];
  revision: number;
}

export type AppRequestState =
  | 'needs_reconfirmation'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'superseded_by_transfer';

export interface OfficeAppRequest {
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
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
}

export interface SubmitAppRequestInput {
  operationKey: string;
  appId: string;
  reason: string;
}

export interface ReconfirmAppRequestInput {
  operationKey: string;
  expectedRevision: number;
  reason: string;
}

export interface DecideAppRequestInput {
  operationKey: string;
  expectedRevision: number;
  decision: 'approve' | 'reject';
  reason?: string;
}

export interface ListAppRequestsQuery {
  employeeId?: string;
  state?: AppRequestState;
  appId?: string;
}

export interface EmployeeEffectiveApps {
  employeeId: string;
  agentId: string;
  positionId: string;
  active: boolean;
  entitledAppIds: string[];
  retainedForReReviewAppIds: string[];
  positionAppIds: string[];
  approvedPersonalAppIds: string[];
}

export type UnitHandoffState = 'preparing' | 'completed' | 'cancelled';
export type UnitHandoffDuty = 'outgoing' | 'incoming' | 'coordination';

export interface UnitHandoffTaskRef {
  taskId: string;
  duty: UnitHandoffDuty;
  required: boolean;
  assigneeId: string;
  reviewerId: string;
  status: TaskStatus;
  revision: number;
}

export interface UnitHandoffReadiness {
  readyToApply: boolean;
  unitHeadMatchesOutgoing: boolean;
  incomingActive: boolean;
  incomingHasOfficeInstallation: boolean;
  unacceptedRequiredTaskIds: string[];
  mismatchedRequiredTaskIds: string[];
}

export interface OfficeUnitHandoff {
  handoffId: string;
  unitId: string;
  outgoingEmployeeId: string;
  incomingEmployeeId: string;
  initiatedBy: string;
  state: UnitHandoffState;
  revision: number;
  createdAt: string;
  updatedAt: string;
  appliedAt: string | null;
  tasks: UnitHandoffTaskRef[];
  readiness: UnitHandoffReadiness;
}

export interface InitiateUnitHandoffInput {
  operationKey: string;
  handoffId?: string;
  unitId: string;
  incomingEmployeeId: string;
  expectedUnitRevision: number;
  reason?: string;
  coordinationEmployeeIds?: readonly string[];
}

export interface ApplyUnitHandoffInput {
  operationKey: string;
  expectedHandoffRevision: number;
  expectedUnitRevision: number;
}

export interface CancelUnitHandoffInput {
  operationKey: string;
  expectedHandoffRevision: number;
  reason?: string;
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

export interface HumanTaskReviewInput {
  operationKey: string;
  expectedTaskRevision: number;
  expectedReqVersion: number;
  submissionId: string;
  decision: 'accept' | 'revise';
  feedback?: string;
}

export interface TaskDraftReference {
  conversationId: string;
  messageId: string;
  sentAt: string;
}

export interface HumanTaskReviewReceipt {
  task: { taskId: string; revision: number; reqVersion: number; submissionId: string | null };
  delivery: HumanDeliveryReceipt | null;
}

export type RootTaskDeliveryStage = 'in_execution' | 'cleanup_pending' | 'accepted_awaiting_chief_delivery' |
  'cancelled_awaiting_chief_delivery' | 'delivery_stopped' | 'delivery_pending' | 'delivery_unknown' | 'delivered';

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
