import {
  isExhaustedProviderRetryBlocking,
  isRecoverableModelFailureBlocking,
} from '../contracts/status-mapping';
import type {
  AddExecutorInput,
  AddExecutorResult,
  AgentActivitySummary,
  AuditConversationsQuery,
  AuditConversationSummary,
  AuditMessagesWindowQuery,
  AuditMessagesWindowResponse,
  AuditMessageItem,
  BlockingReason,
  BootstrapStatusResponse,
  CatalogModel,
  ChiefMessageItem,
  ChiefMessagesQuery,
  CompanyKnowledgeReleaseResult,
  CompanyOverviewResponse,
  CompanyProvisioningResult,
  CompanySummary,
  CreateCompanyInput,
  CreateDepartmentInput,
  CreateDepartmentResult,
  CursorPage,
  EditCompanyInput,
  EditOrganizationTextInput,
  EmployeeInspectorResponse,
  EmployeeProfileSummary,
  GovernanceHostSnapshot,
  GrantCleanupRoleInput,
  HostControlActionInput,
  HostControlActionResult,
  HostRuntimeStatus,
  HumanApiClient,
  ModelProfileSummary,
  NeedsYouItem,
  OrganizationSnapshot,
  PublishedKnowledgeDetail,
  PublishedKnowledgePage,
  RecordHumanVerificationInput,
  RenameOrganizationInput,
  RequestOptions,
  RevokeCleanupRoleInput,
  SendChiefMessageInput,
  SendChiefMessageResponse,
  SetInitialEmployeeModelInput,
  SetInitialEmployeeModelResult,
  SubmitAuthorizedCleanupActionInput,
  TaskDetailResponse,
  TaskTreeFilter,
  TaskTreeItem,
  TenantEventHandlers,
  TenantEventSubscription,
  TenantInvalidationResource,
  TransferExecutorResult,
  DiscoverModelsInput,
  DiscoverModelsResponse,
  UpsertModelProfileInput,
  UpsertModelProfileResponse,
  WatchdogReportsQuery,
  WatchdogReportsResponse,
} from '../contracts/api';
import { isStaffingPositionBrief, type StaffingOptions } from '../contracts/api';
import { ApiClientError } from './local-api-client';

interface FixtureDepartment {
  departmentId: string;
  name: string;
  router: EmployeeProfileSummary;
  executors: EmployeeProfileSummary[];
}

interface TenantFixtureData {
  company: CompanySummary;
  chief: EmployeeProfileSummary;
  departments: FixtureDepartment[];
  chiefMessages: ChiefMessageItem[];
  conversations: AuditConversationSummary[];
  messagesByConversation: Record<string, AuditMessageItem[]>;
  tasks: Map<string, TaskDetailResponse>;
  governance: GovernanceHostSnapshot;
  watchdog: WatchdogReportsResponse;
}

function nowIso(): string {
  return new Date().toISOString();
}

const defaultEmployeeBio = (role: EmployeeProfileSummary['role']) => role === 'chief'
  ? '负责接收老板目标、创建根任务、审核部门最终提交并向原私聊做唯一正式交付。'
  : role === 'department_router'
    ? '负责拆解部门子任务、严格审核执行结果并在验收后形成部门结论。'
    : '负责在获准应用桌面内执行具体核验、整理证据并按版本提交成果。';

function makeTenantNorthstar(profile: ModelProfileSummary): TenantFixtureData {
  const tenantId = 'tenant_northstar';
  const company: CompanySummary = {
    revision: 1,
    tenantId,
    name: '北极星财税工作室',
    overview: '专注高准确度财务票据复核、异常差额排查与合规 SOP 沉淀。',
    status: 'active',
    createdAt: '2026-12-10T09:10:00.000Z',
  };

  const chiefActivity: AgentActivitySummary = {
    employeeId: 'emp_ns_chief',
    agentId: 'agt_ns_chief',
    displayName: '林致远',
    role: 'chief',
    employmentStatus: 'active',
    hostStatus: { primary: 'Resident', substate: 'HotIdle' },
    blockingReason: 'none',
    pendingAttentionCount: 0,
    associatedTasks: [
      {
        taskId: 'task_inv_root',
        title: '八张供应商发票差额复核与 SOP 汇总',
        relation: 'chief_delivery',
        status: 'accepted',
        cancellationCleanupStatus: null,
      },
    ],
    asOf: '2026-12-10T12:42:00.000Z',
  };

  const routerActivity: AgentActivitySummary = {
    employeeId: 'emp_ns_router',
    agentId: 'agt_ns_router',
    displayName: '陈明轩',
    role: 'department_router',
    employmentStatus: 'active',
    hostStatus: { primary: 'Resident', substate: 'Running' },
    blockingReason: 'none',
    pendingAttentionCount: 1,
    associatedTasks: [
      {
        taskId: 'task_q4_root',
        title: 'Q4 差旅报销抽检与异常归类',
        relation: 'assignee',
        status: 'assigned',
        cancellationCleanupStatus: null,
      },
    ],
    asOf: '2026-12-10T12:42:00.000Z',
  };

  const executorActivity: AgentActivitySummary = {
    employeeId: 'emp_ns_exec',
    agentId: 'agt_ns_exec',
    displayName: '苏婉清',
    role: 'executor',
    employmentStatus: 'active',
    hostStatus: { primary: 'Resident', substate: 'WaitingPermit' },
    blockingReason: 'waiting_permit',
    blockingDetail: '当前全局并发运行许可 1/1 已由陈明轩持有，正按 FIFO 排队',
    blockingSince: '2026-12-10T12:41:30.000Z',
    pendingAttentionCount: 1,
    associatedTasks: [
      {
        taskId: 'task_q4_child_1',
        title: '核对 11 月差旅机票电子行程单',
        relation: 'assignee',
        status: 'assigned',
        cancellationCleanupStatus: null,
      },
    ],
    asOf: '2026-12-10T12:42:00.000Z',
  };

  const chief: EmployeeProfileSummary = {
    employeeId: 'emp_ns_chief',
    agentId: 'agt_ns_chief',
    displayName: '林致远',
    role: 'chief',
    departmentId: null,
    departmentName: null,
    employmentStatus: 'active',
    modelProfile: profile,
    activity: chiefActivity,
  };

  const router: EmployeeProfileSummary = {
    employeeId: 'emp_ns_router',
    agentId: 'agt_ns_router',
    displayName: '陈明轩',
    role: 'department_router',
    departmentId: 'dept_ns_fin',
    departmentName: '财务复核部',
    employmentStatus: 'active',
    modelProfile: profile,
    activity: routerActivity,
  };

  const executor: EmployeeProfileSummary = {
    employeeId: 'emp_ns_exec',
    agentId: 'agt_ns_exec',
    displayName: '苏婉清',
    role: 'executor',
    departmentId: 'dept_ns_fin',
    departmentName: '财务复核部',
    employmentStatus: 'active',
    modelProfile: profile,
    activity: executorActivity,
  };

  const pOwner = { kind: 'human_owner' as const, displayName: '你（Owner）' };
  const pChief = {
    kind: 'agent' as const,
    employeeId: chief.employeeId,
    displayName: chief.displayName,
    role: 'chief' as const,
    employmentStatus: 'active' as const,
  };
  const pRouter = {
    kind: 'agent' as const,
    employeeId: router.employeeId,
    displayName: router.displayName,
    role: 'department_router' as const,
    employmentStatus: 'active' as const,
  };
  const pExec = {
    kind: 'agent' as const,
    employeeId: executor.employeeId,
    displayName: executor.displayName,
    role: 'executor' as const,
    employmentStatus: 'active' as const,
  };

  // Root Task 1: Delivered 8-invoice verification
  const invChild: TaskTreeItem = {
    taskId: 'task_inv_child_1',
    parentId: 'task_inv_root',
    level: 'child',
    title: '逐张核验八张发票单价、数量与合同价差',
    departmentId: 'dept_ns_fin',
    departmentName: '财务复核部',
    assignee: pExec,
    reviewer: pRouter,
    status: 'accepted',
    currentReqVersion: 2,
    latestSubmissionId: 'sub_inv_c2',
    revision: 5,
    dueAt: '2026-12-10T14:00:00.000Z',
    originMessageRef: null,
    internalOnly: null,
    cancellationCleanupStatus: null,
    deliveryStage: null,
    deliveryReceipt: null,
    childCounts: {
      total: 0,
      assigned: 0,
      pendingReview: 0,
      revisionRequested: 0,
      accepted: 0,
      cancelledPendingCleanup: 0,
      cancelledSettled: 0,
    },
    updatedAt: '2026-12-10T12:18:00.000Z',
  };

  const invReceipt = {
    receiptId: 'rcpt_inv_001',
    rootTaskId: 'task_inv_root',
    terminalRevision: 4,
    status: 'delivered' as const,
    deliveryMessageId: 'msg_chief_3',
    updatedAt: '2026-12-10T12:24:00.000Z',
  };

  const invRoot: TaskTreeItem = {
    taskId: 'task_inv_root',
    parentId: null,
    level: 'root',
    title: '八张供应商发票差额复核与 SOP 汇总',
    departmentId: 'dept_ns_fin',
    departmentName: '财务复核部',
    assignee: pRouter,
    reviewer: pChief,
    status: 'accepted',
    currentReqVersion: 1,
    latestSubmissionId: 'sub_inv_r1',
    revision: 4,
    dueAt: '2026-12-10T16:00:00.000Z',
    originMessageRef: { conversationId: 'conv_ns_chief', messageId: 'msg_chief_1' },
    internalOnly: false,
    cancellationCleanupStatus: null,
    deliveryStage: 'delivered',
    deliveryReceipt: invReceipt,
    childCounts: {
      total: 1,
      assigned: 0,
      pendingReview: 0,
      revisionRequested: 0,
      accepted: 1,
      cancelledPendingCleanup: 0,
      cancelledSettled: 0,
    },
    children: [invChild],
    updatedAt: '2026-12-10T12:24:00.000Z',
  };

  // Root Task 2: Active Q4 Audit
  const q4Child: TaskTreeItem = {
    taskId: 'task_q4_child_1',
    parentId: 'task_q4_root',
    level: 'child',
    title: '核对 11 月差旅机票电子行程单',
    departmentId: 'dept_ns_fin',
    departmentName: '财务复核部',
    assignee: pExec,
    reviewer: pRouter,
    status: 'assigned',
    currentReqVersion: 1,
    latestSubmissionId: null,
    revision: 1,
    dueAt: '2026-12-11T10:00:00.000Z',
    originMessageRef: null,
    internalOnly: null,
    cancellationCleanupStatus: null,
    deliveryStage: null,
    deliveryReceipt: null,
    childCounts: {
      total: 0,
      assigned: 0,
      pendingReview: 0,
      revisionRequested: 0,
      accepted: 0,
      cancelledPendingCleanup: 0,
      cancelledSettled: 0,
    },
    updatedAt: '2026-12-10T12:40:00.000Z',
  };

  const q4Root: TaskTreeItem = {
    taskId: 'task_q4_root',
    parentId: null,
    level: 'root',
    title: 'Q4 差旅报销抽检与异常归类',
    departmentId: 'dept_ns_fin',
    departmentName: '财务复核部',
    assignee: pRouter,
    reviewer: pChief,
    status: 'assigned',
    currentReqVersion: 1,
    latestSubmissionId: null,
    revision: 2,
    dueAt: '2026-12-12T10:00:00.000Z',
    originMessageRef: { conversationId: 'conv_ns_chief', messageId: 'msg_chief_4' },
    internalOnly: false,
    cancellationCleanupStatus: null,
    deliveryStage: 'in_execution',
    deliveryReceipt: null,
    childCounts: {
      total: 1,
      assigned: 1,
      pendingReview: 0,
      revisionRequested: 0,
      accepted: 0,
      cancelledPendingCleanup: 0,
      cancelledSettled: 0,
    },
    children: [q4Child],
    updatedAt: '2026-12-10T12:40:00.000Z',
  };

  // Root Task 3: Cancelled with cleanup_pending + unknown externalEffects (to demonstrate A03 §4!)
  const cancelRoot: TaskTreeItem = {
    taskId: 'task_cancel_demo',
    parentId: null,
    level: 'root',
    title: '旧供应商银行回单批量对账（已撤回待核查）',
    departmentId: 'dept_ns_fin',
    departmentName: '财务复核部',
    assignee: pRouter,
    reviewer: pChief,
    status: 'cancelled',
    currentReqVersion: 1,
    latestSubmissionId: null,
    revision: 3,
    dueAt: null,
    originMessageRef: { conversationId: 'conv_ns_chief', messageId: 'msg_chief_1' },
    internalOnly: false,
    cancellationCleanupStatus: 'cleanup_pending',
    deliveryStage: 'cleanup_pending',
    deliveryReceipt: null,
    childCounts: {
      total: 0,
      assigned: 0,
      pendingReview: 0,
      revisionRequested: 0,
      accepted: 0,
      cancelledPendingCleanup: 0,
      cancelledSettled: 0,
    },
    children: [],
    updatedAt: '2026-12-10T12:35:00.000Z',
  };

  const tasks = new Map<string, TaskDetailResponse>([
    [
      invRoot.taskId,
      {
        task: invRoot,
        parentSummary: null,
        children: [invChild],
        requirements: [
          {
            reqVersion: 1,
            briefMarkdown:
              '复核全部八张供应商发票，按合同价目表核查异常差额，单独列出运费项，并输出可复用的复核 SOP。',
            reason: '来自老板原始私聊委派',
            author: pChief,
            links: ['office://invoices/batch-2026-12'],
            createdAt: '2026-12-10T11:50:00.000Z',
          },
        ],
        submissions: [
          {
            submissionId: 'sub_inv_r1',
            subVersion: 1,
            reqVersion: 1,
            submitter: pRouter,
            resultMarkdown:
              '### 部门复核结论\n\n- **异常差额 1**：INV-003 差额 `9,000` 元（单价超出框架协议）\n- **异常差额 2**：INV-007 差额 `5,200` 元（数量重复计费）\n- **差额合计**：`14,200` 元\n- **另列运费**：`680` 元（INV-005 独立物流条目，合规不计入价差）\n- 已附逐张依据与 4 步复核 SOP。',
            evidenceLinks: ['office://tasks/task_inv_child_1#sub_inv_c2'],
            createdAt: '2026-12-10T12:20:00.000Z',
          },
        ],
        reviewsAndChanges: [
          {
            recordId: 'rev_inv_1',
            kind: 'accept',
            reqVersion: 1,
            subVersion: 1,
            actor: pChief,
            feedbackOrReason: '两笔差额与独立运费条目依据清晰，SOP 可直接交付老板。',
            taskRevision: 4,
            createdAt: '2026-12-10T12:22:00.000Z',
          },
        ],
        cancellationRecord: null,
        asOf: '2026-12-10T12:42:00.000Z',
      },
    ],
    [
      invChild.taskId,
      {
        task: invChild,
        parentSummary: invRoot,
        children: [],
        requirements: [
          {
            reqVersion: 1,
            briefMarkdown: '核验八张发票金额并标注差额。',
            author: pRouter,
            links: [],
            createdAt: '2026-12-10T11:55:00.000Z',
          },
          {
            reqVersion: 2,
            briefMarkdown: '补充 INV-005 运费 680 元是否计入差额的合同条文依据，并整理逐张核对表。',
            reason: '首轮提交未拆分运费项',
            author: pRouter,
            links: [],
            createdAt: '2026-12-10T12:08:00.000Z',
          },
        ],
        submissions: [
          {
            submissionId: 'sub_inv_c1',
            subVersion: 1,
            reqVersion: 1,
            submitter: pExec,
            resultMarkdown: '初版核验发现两笔差额（9,000 与 5,200），另有一笔 680 元物流费待定性。',
            evidenceLinks: [],
            createdAt: '2026-12-10T12:03:00.000Z',
          },
          {
            submissionId: 'sub_inv_c2',
            subVersion: 2,
            reqVersion: 2,
            submitter: pExec,
            resultMarkdown:
              '已按合同第 4.2 条核实：`680` 元为独立运费项不计入价差；两笔异常差额分别为 `9,000`（INV-003）与 `5,200`（INV-007），合计 `14,200`。',
            evidenceLinks: ['office://invoices/INV-003', 'office://invoices/INV-005', 'office://invoices/INV-007'],
            createdAt: '2026-12-10T12:15:00.000Z',
          },
        ],
        reviewsAndChanges: [
          {
            recordId: 'rev_c1',
            kind: 'revise',
            reqVersion: 1,
            subVersion: 1,
            actor: pRouter,
            feedbackOrReason: '请对照合同第 4.2 条单独说明 680 元运费归属，不要与价差混计。',
            taskRevision: 3,
            createdAt: '2026-12-10T12:06:00.000Z',
          },
          {
            recordId: 'rev_c2',
            kind: 'accept',
            reqVersion: 2,
            subVersion: 2,
            actor: pRouter,
            feedbackOrReason: '核对准确，证据齐全。',
            taskRevision: 5,
            createdAt: '2026-12-10T12:18:00.000Z',
          },
        ],
        cancellationRecord: null,
        asOf: '2026-12-10T12:42:00.000Z',
      },
    ],
    [
      q4Root.taskId,
      {
        task: q4Root,
        parentSummary: null,
        children: [q4Child],
        requirements: [
          {
            reqVersion: 1,
            briefMarkdown: '抽检 Q4 差旅报销单据，归类超标住宿与改签手续费异常。',
            author: pChief,
            links: [],
            createdAt: '2026-12-10T12:36:00.000Z',
          },
        ],
        submissions: [],
        reviewsAndChanges: [],
        cancellationRecord: null,
        asOf: '2026-12-10T12:42:00.000Z',
      },
    ],
    [
      q4Child.taskId,
      {
        task: q4Child,
        parentSummary: q4Root,
        children: [],
        requirements: [
          {
            reqVersion: 1,
            briefMarkdown: '对照 11 月电子行程单与报销金额，标记重复提交项。',
            author: pRouter,
            links: [],
            createdAt: '2026-12-10T12:40:00.000Z',
          },
        ],
        submissions: [],
        reviewsAndChanges: [],
        cancellationRecord: null,
        asOf: '2026-12-10T12:42:00.000Z',
      },
    ],
    [
      cancelRoot.taskId,
      {
        task: cancelRoot,
        parentSummary: null,
        children: [],
        requirements: [
          {
            reqVersion: 1,
            briefMarkdown: '导出并核对历史供应商银行回单。',
            author: pChief,
            links: [],
            createdAt: '2026-12-10T11:10:00.000Z',
          },
        ],
        submissions: [],
        reviewsAndChanges: [],
        cancellationRecord: {
          cancelledBy: { kind: 'agent', employeeId: chief.employeeId, displayName: chief.displayName },
          reason: '银行接口已升级，旧批量导出任务作废',
          ownCleanupConfirmed: false,
          waitingOnChildren: false,
          effectiveReportActor: { kind: 'agent', employeeId: router.employeeId, displayName: router.displayName },
          effectiveConfirmActor: { kind: 'agent', employeeId: chief.employeeId, displayName: chief.displayName },
          activeGrants: [],
          humanVerifications: [],
          entries: [
            {
              entryId: 'ce_1',
              phase: 'cancel_request',
              actor: { kind: 'agent', employeeId: chief.employeeId, displayName: chief.displayName },
              actorRole: 'reviewer',
              reason: '银行接口已升级，旧批量导出任务作废',
              externalEffects: 'unknown',
              links: [],
              operationKey: 'op_cancel_demo_1',
              taskRevision: 2,
              createdAt: '2026-12-10T12:30:00.000Z',
            },
            {
              entryId: 'ce_2',
              phase: 'assignee_report',
              actor: { kind: 'agent', employeeId: router.employeeId, displayName: router.displayName },
              actorRole: 'report_actor',
              reason: '已停止后续对账，但此前发起的一笔银行回单拉取请求尚未收到外部回执',
              externalEffects: 'unknown',
              partialResult: '已核对前 2 份回单，第 3 份导出请求外部状态未知。',
              links: [],
              operationKey: 'op_cancel_demo_2',
              taskRevision: 3,
              createdAt: '2026-12-10T12:35:00.000Z',
            },
          ],
          humanActionEligibility: {
            canGrantReport: true,
            canGrantConfirm: true,
            canRecordVerification: true,
            canCancelRootUnavailableReviewer: false,
            canSubmitCleanupAction: ['reviewer_confirmation'],
            separationConstraintNote:
              '同一任务的报告者（陈明轩）与确认者必须为不同主体；人工核查记录用于提供证据，不能单独自动结清。',
          },
        },
        asOf: '2026-12-10T12:42:00.000Z',
      },
    ],
  ]);

  const chiefMessages: ChiefMessageItem[] = [
    {
      messageId: 'msg_chief_1',
      conversationId: 'conv_ns_chief',
      seq: 1,
      sender: { kind: 'human_owner', displayName: '你' },
      content: '请帮我复核这批八张供应商发票，查出所有异常差额并单独说明运费情况，最后给一份标准复核 SOP。',
      createdAt: '2026-12-10T11:48:00.000Z',
      linkedRootTasks: [
        {
          rootTaskId: invRoot.taskId,
          title: invRoot.title,
          status: invRoot.status,
          assigneeId: router.employeeId,
          assigneeName: router.displayName,
          cancellationCleanupStatus: null,
          deliveryStage: 'delivered',
          deliveryReceipt: invReceipt,
          childCounts: invRoot.childCounts,
          updatedAt: invRoot.updatedAt,
        },
      ],
      dispatchState: 'handoff_completed',
    },
    {
      messageId: 'msg_chief_2',
      conversationId: 'conv_ns_chief',
      seq: 2,
      sender: { kind: 'agent', employeeId: chief.employeeId, displayName: chief.displayName },
      content: '收到。我已创建根任务并分派给财务复核部主管陈明轩，由他拆解核验后统一验收回报。',
      createdAt: '2026-12-10T11:51:00.000Z',
      linkedRootTasks: [],
    },
    {
      messageId: 'msg_chief_3',
      conversationId: 'conv_ns_chief',
      seq: 3,
      sender: { kind: 'agent', employeeId: chief.employeeId, displayName: chief.displayName },
      content:
        '八张发票已完成逐层复核与验收，正式交付结论如下：\n\n1. **两笔异常差额合计 `14,200` 元**：\n   - `INV-003`：差额 **`9,000` 元**（开票单价高于框架协议约定）；\n   - `INV-007`：差额 **`5,200` 元**（同批次数量重复计费）。\n2. **另列运费**：`INV-005` 含独立物流运费 **`680` 元**，符合合同第 4.2 条，单独列示不计入价差。\n3. **复核 SOP**：① 验单价与框架协议 → ② 核数量去重 → ③ 拆分独立税费/运费条目 → ④ 部门主管独立复核归档。',
      createdAt: '2026-12-10T12:24:00.000Z',
      linkedRootTasks: [],
      deliveredForRootTaskId: invRoot.taskId,
    },
    {
      messageId: 'msg_chief_4',
      conversationId: 'conv_ns_chief',
      seq: 4,
      sender: { kind: 'human_owner', displayName: '你' },
      content: '很好。接下来请安排 Q4 差旅报销抽检，重点查机票行程单和超标住宿。',
      createdAt: '2026-12-10T12:35:00.000Z',
      linkedRootTasks: [
        {
          rootTaskId: q4Root.taskId,
          title: q4Root.title,
          status: q4Root.status,
          assigneeId: router.employeeId,
          assigneeName: router.displayName,
          cancellationCleanupStatus: null,
          deliveryStage: 'in_execution',
          deliveryReceipt: null,
          childCounts: q4Root.childCounts,
          updatedAt: q4Root.updatedAt,
        },
      ],
      dispatchState: 'handoff_completed',
    },
  ];

  const conversations: AuditConversationSummary[] = [
    {
      conversationId: 'conv_ns_router_exec',
      kind: 'dm',
      participants: [pRouter, pExec],
      latestMessageSeq: 4,
      latestMessagePreview: '已按合同第 4.2 条补充 680 元运费说明，请复审 v2。',
      latestActivityAt: '2026-12-10T12:41:00.000Z',
      isChiefDirect: false,
    },
    {
      conversationId: 'conv_ns_chief_router',
      kind: 'dm',
      participants: [pChief, pRouter],
      latestMessageSeq: 3,
      latestMessagePreview: 'Q4 差旅抽检已拆给苏婉清核对 11 月行程单，她目前在排许可。',
      latestActivityAt: '2026-12-10T12:40:20.000Z',
      isChiefDirect: false,
    },
    {
      conversationId: 'conv_ns_chief',
      kind: 'dm',
      participants: [pOwner, pChief],
      latestMessageSeq: 4,
      latestMessagePreview: '很好。接下来请安排 Q4 差旅报销抽检，重点查机票行程单和超标住宿。',
      latestActivityAt: '2026-12-10T12:35:00.000Z',
      isChiefDirect: true,
    },
  ];

  const messagesByConversation: Record<string, AuditMessageItem[]> = {
    conv_ns_router_exec: [
      {
        messageId: 'm_re_1',
        conversationId: 'conv_ns_router_exec',
        seq: 1,
        sender: pRouter,
        content: '婉清，八张发票的子任务已分派给你，注意核对合同单价与重复开票。',
        createdAt: '2026-12-10T11:56:00.000Z',
      },
      {
        messageId: 'm_re_2',
        conversationId: 'conv_ns_router_exec',
        seq: 2,
        sender: pExec,
        content: '初版已提交：INV-003 差 9,000，INV-007 差 5,200，INV-005 有一笔 680 运费。',
        createdAt: '2026-12-10T12:04:00.000Z',
      },
      {
        messageId: 'm_re_3',
        conversationId: 'conv_ns_router_exec',
        seq: 3,
        sender: pRouter,
        content: '我退回了 v1：请核实合同 4.2 条，把 680 元运费和价差明确拆分后再提 v2。',
        createdAt: '2026-12-10T12:07:00.000Z',
      },
      {
        messageId: 'm_re_4',
        conversationId: 'conv_ns_router_exec',
        seq: 4,
        sender: pExec,
        content: '已按合同第 4.2 条补充 680 元运费说明，请复审 v2。',
        createdAt: '2026-12-10T12:41:00.000Z',
      },
    ],
    conv_ns_chief_router: [
      {
        messageId: 'm_cr_1',
        conversationId: 'conv_ns_chief_router',
        seq: 1,
        sender: pChief,
        content: '明轩，八张发票复核结论已验收并正式交付老板。接下来开始 Q4 差旅抽检。',
        createdAt: '2026-12-10T12:36:30.000Z',
      },
      {
        messageId: 'm_cr_2',
        conversationId: 'conv_ns_chief_router',
        seq: 2,
        sender: pRouter,
        content: 'Q4 差旅抽检已拆给苏婉清核对 11 月行程单，她目前在排许可。',
        createdAt: '2026-12-10T12:40:20.000Z',
      },
    ],
    conv_ns_chief: chiefMessages.map((m) => ({
      messageId: m.messageId,
      conversationId: m.conversationId,
      seq: m.seq,
      sender: m.sender.kind === 'human_owner' ? pOwner : pChief,
      content: m.content,
      createdAt: m.createdAt,
    })),
  };

  const governance: GovernanceHostSnapshot = {
    hostOnline: true,
    hostEpoch: 4,
    storageHealth: 'healthy',
    capacity: {
      maxConcurrentRuns: 1,
      activeRuns: 1,
      queuedRuns: 1,
      maxWorkers: 4,
      activeWorkers: 3,
      hotIdleWorkers: 1,
    },
    agents: [
      {
        employeeId: chief.employeeId,
        agentId: chief.agentId,
        displayName: chief.displayName,
        role: 'chief',
        activity: chiefActivity,
        operationalControl: {
          paused: false,
          controlRevision: 1,
          recoveryBlocked: false,
          revocationConverging: false,
        },
        appGrants: [
          {
            installationId: 'inst_office_chief',
            appDefinitionId: 'aotui.office',
            appName: 'Office',
            grantId: 'grant_ns_chief',
            status: 'active',
            updatedAt: '2026-12-10T09:10:05.000Z',
          },
        ],
        lastCloseReport: null,
        pendingAttentionCount: 0,
      },
      {
        employeeId: router.employeeId,
        agentId: router.agentId,
        displayName: router.displayName,
        role: 'department_router',
        activity: routerActivity,
        operationalControl: {
          paused: false,
          controlRevision: 1,
          recoveryBlocked: false,
          revocationConverging: false,
        },
        appGrants: [
          {
            installationId: 'inst_office_router',
            appDefinitionId: 'aotui.office',
            appName: 'Office',
            grantId: 'grant_ns_router',
            status: 'active',
            updatedAt: '2026-12-10T09:10:05.000Z',
          },
        ],
        lastCloseReport: null,
        pendingAttentionCount: 1,
      },
      {
        employeeId: executor.employeeId,
        agentId: executor.agentId,
        displayName: executor.displayName,
        role: 'executor',
        activity: executorActivity,
        operationalControl: {
          paused: false,
          controlRevision: 1,
          recoveryBlocked: false,
          revocationConverging: false,
        },
        appGrants: [
          {
            installationId: 'inst_office_exec',
            appDefinitionId: 'aotui.office',
            appName: 'Office',
            grantId: 'grant_ns_exec',
            status: 'active',
            updatedAt: '2026-12-10T09:10:05.000Z',
          },
        ],
        lastCloseReport: {
          resourcesReleased: true,
          unresolvedInvocationCount: 0,
          failureCount: 0,
          closedAt: '2026-12-10T11:20:00.000Z',
          summary: '上轮空闲回收全部资源已确认释放',
        },
        pendingAttentionCount: 1,
      },
    ],
    asOf: '2026-12-10T12:42:00.000Z',
  };

  const watchdog: WatchdogReportsResponse = {
    autoInterventionEnabled: false,
    asOfSeq: 184,
    committedCursorSeq: 184,
    gcFloorSeq: 1,
    coverageStatus: 'partial_with_gaps',
    coverageSummary: {
      processedCount: 184,
      matchableCount: 179,
      excludedCount: 5,
      excludedReasonCounts: {
        unresolved_target_pre_rejected: 3,
        truncated_oversized_context: 2,
      },
    },
    coverageGaps: [
      {
        gapId: 'gap_01',
        fromSeq: 120,
        toSeq: 124,
        reason: '5 次预拒绝样本缺少稳定接收目标，已按 H06 保守策略排除比较',
        affectedScope: 'agent',
        agentId: executor.agentId,
        recordedAt: '2026-12-10T12:12:00.000Z',
      },
    ],
    items: [
      {
        incidentId: 'inc_wd_001',
        ruleVersion: 'w01.r2',
        patternKind: 'repeated_non_success_A',
        severity: 'notice',
        highestSeverity: 'notice',
        sealed: true,
        evidenceStatus: 'terminal_only',
        agentId: executor.agentId,
        employeeId: executor.employeeId,
        displayName: executor.displayName,
        targetInstallationRef: 'inst_office_exec#inc1',
        publicToolName: 'office_task_submit_work',
        firstObservedAt: '2026-12-10T12:01:10.000Z',
        lastObservedAt: '2026-12-10T12:02:04.000Z',
        uniqueMemberCount: 3,
        triggerCount: 3,
        asOfSeq: 184,
        samples: [
          {
            operationId: 'op_wd_101',
            requestCorrelation: 'req_22',
            callOrdinal: 1,
            outcomeClass: 'terminal_rejected_not_dispatched',
            factVersion: 2,
            safeErrorCode: 'TOOL_INVALID_ARGS',
            observedAt: '2026-12-10T12:01:10.000Z',
          },
          {
            operationId: 'op_wd_102',
            requestCorrelation: 'req_23',
            callOrdinal: 1,
            outcomeClass: 'terminal_rejected_not_dispatched',
            factVersion: 2,
            safeErrorCode: 'TOOL_INVALID_ARGS',
            observedAt: '2026-12-10T12:01:38.000Z',
          },
          {
            operationId: 'op_wd_103',
            requestCorrelation: 'req_24',
            callOrdinal: 1,
            outcomeClass: 'terminal_rejected_not_dispatched',
            factVersion: 2,
            safeErrorCode: 'TOOL_INVALID_ARGS',
            observedAt: '2026-12-10T12:02:04.000Z',
          },
        ],
      },
    ],
    nextCursor: null,
    hasMore: false,
    asOf: '2026-12-10T12:42:00.000Z',
  };

  return {
    company,
    chief,
    departments: [{ departmentId: 'dept_ns_fin', name: '财务复核部', router, executors: [executor] }],
    chiefMessages,
    conversations,
    messagesByConversation,
    tasks,
    governance,
    watchdog,
  };
}

function makeTenantOrion(profile: ModelProfileSummary): TenantFixtureData {
  const tenantId = 'tenant_orion';
  const company: CompanySummary = {
    revision: 1,
    tenantId,
    name: '猎户座研发运营中心',
    overview: '独立租户演练公司：验证多公司切换原子中断与零串数据隔离。',
    status: 'active',
    createdAt: '2026-12-10T10:00:00.000Z',
  };

  const chiefActivity: AgentActivitySummary = {
    employeeId: 'emp_or_chief',
    agentId: 'agt_or_chief',
    displayName: '周景行',
    role: 'chief',
    employmentStatus: 'active',
    hostStatus: { primary: 'Dormant' },
    blockingReason: 'none',
    pendingAttentionCount: 0,
    associatedTasks: [],
    asOf: '2026-12-10T12:42:00.000Z',
  };
  const routerActivity: AgentActivitySummary = {
    employeeId: 'emp_or_router',
    agentId: 'agt_or_router',
    displayName: '陆知微',
    role: 'department_router',
    employmentStatus: 'active',
    hostStatus: { primary: 'Dormant' },
    blockingReason: 'none',
    pendingAttentionCount: 0,
    associatedTasks: [],
    asOf: '2026-12-10T12:42:00.000Z',
  };
  const executorActivity: AgentActivitySummary = {
    employeeId: 'emp_or_exec',
    agentId: 'agt_or_exec',
    displayName: '许清晏',
    role: 'executor',
    employmentStatus: 'active',
    hostStatus: { primary: 'Dormant' },
    blockingReason: 'none',
    pendingAttentionCount: 0,
    associatedTasks: [],
    asOf: '2026-12-10T12:42:00.000Z',
  };

  const chief: EmployeeProfileSummary = {
    employeeId: 'emp_or_chief',
    agentId: 'agt_or_chief',
    displayName: '周景行',
    role: 'chief',
    departmentId: null,
    departmentName: null,
    employmentStatus: 'active',
    modelProfile: profile,
    activity: chiefActivity,
  };
  const router: EmployeeProfileSummary = {
    employeeId: 'emp_or_router',
    agentId: 'agt_or_router',
    displayName: '陆知微',
    role: 'department_router',
    departmentId: 'dept_or_ops',
    departmentName: '质量工程部',
    employmentStatus: 'active',
    modelProfile: profile,
    activity: routerActivity,
  };
  const executor: EmployeeProfileSummary = {
    employeeId: 'emp_or_exec',
    agentId: 'agt_or_exec',
    displayName: '许清晏',
    role: 'executor',
    departmentId: 'dept_or_ops',
    departmentName: '质量工程部',
    employmentStatus: 'active',
    modelProfile: profile,
    activity: executorActivity,
  };

  const pOwner = { kind: 'human_owner' as const, displayName: '你（Owner）' };
  const pChief = {
    kind: 'agent' as const,
    employeeId: chief.employeeId,
    displayName: chief.displayName,
    role: 'chief' as const,
    employmentStatus: 'active' as const,
  };

  const chiefMessages: ChiefMessageItem[] = [
    {
      messageId: 'msg_or_1',
      conversationId: 'conv_or_chief',
      seq: 1,
      sender: { kind: 'agent', employeeId: chief.employeeId, displayName: chief.displayName },
      content: '猎户座研发运营中心已就绪，全体员工目前休眠待命。有新目标直接发给我即可。',
      createdAt: '2026-12-10T10:02:00.000Z',
      linkedRootTasks: [],
    },
  ];

  const conversations: AuditConversationSummary[] = [
    {
      conversationId: 'conv_or_chief',
      kind: 'dm',
      participants: [pOwner, pChief],
      latestMessageSeq: 1,
      latestMessagePreview: chiefMessages[0].content,
      latestActivityAt: chiefMessages[0].createdAt,
      isChiefDirect: true,
    },
  ];

  const governance: GovernanceHostSnapshot = {
    hostOnline: true,
    hostEpoch: 4,
    storageHealth: 'healthy',
    capacity: {
      maxConcurrentRuns: 1,
      activeRuns: 0,
      queuedRuns: 0,
      maxWorkers: 4,
      activeWorkers: 0,
      hotIdleWorkers: 0,
    },
    agents: [chief, router, executor].map((emp) => ({
      employeeId: emp.employeeId,
      agentId: emp.agentId,
      displayName: emp.displayName,
      role: emp.role,
      activity: emp.activity,
      operationalControl: {
        paused: false,
        controlRevision: 1,
        recoveryBlocked: false,
        revocationConverging: false,
      },
      appGrants: [
        {
          installationId: `inst_office_${emp.employeeId}`,
          appDefinitionId: 'aotui.office',
          appName: 'Office',
          grantId: `grant_${emp.employeeId}`,
          status: 'active',
          updatedAt: '2026-12-10T10:00:05.000Z',
        },
      ],
      lastCloseReport: null,
      pendingAttentionCount: 0,
    })),
    asOf: '2026-12-10T12:42:00.000Z',
  };

  return {
    company,
    chief,
    departments: [{ departmentId: 'dept_or_ops', name: '质量工程部', router, executors: [executor] }],
    chiefMessages,
    conversations,
    messagesByConversation: {
      conv_or_chief: [
        {
          messageId: 'msg_or_1',
          conversationId: 'conv_or_chief',
          seq: 1,
          sender: pChief,
          content: chiefMessages[0].content,
          createdAt: chiefMessages[0].createdAt,
        },
      ],
    },
    tasks: new Map(),
    governance,
    watchdog: {
      autoInterventionEnabled: false,
      asOfSeq: 42,
      committedCursorSeq: 42,
      gcFloorSeq: 1,
      coverageStatus: 'complete',
      coverageSummary: {
        processedCount: 42,
        matchableCount: 42,
        excludedCount: 0,
      },
      coverageGaps: [],
      items: [],
      nextCursor: null,
      hasMore: false,
      asOf: '2026-12-10T12:42:00.000Z',
    },
  };
}

/**
 * 显式标注的 Fixture Mode 客户端：
 * 实现与 LocalHumanApiClient 相同的契约接口，仅用于 AOTUI_FIXTURE_MODE=1 界面自检与单测；
 * 支持真实幂等操作键校验、A03 §4 报告/确认主体分离校验与多公司隔离。
 */
export class FixtureHumanApiClient implements HumanApiClient {
  readonly mode = 'fixture' as const;

  private hostOnline = true;
  private modelProfiles: ModelProfileSummary[];
  private untouchedAgents = new Set<string>();
  private modelBindings = new Map<string, { intent: string; result: SetInitialEmployeeModelResult }>();
  private tenants = new Map<string, TenantFixtureData>();
  private provisioningByKey = new Map<
    string,
    { inputHash: string; result: CompanyProvisioningResult }
  >();
  private companyEdits = new Map<string, { intent: string; result: CompanySummary }>();
  private organizationText = new Map<string, { revision: number; text: string }>();
  private positionBriefs = new Map<string, string>();
  private organizationEdits = new Map<string, { intent: string; revision: number }>();
  private staffing = new Map<string, { intent: string; result: AddExecutorResult | CreateDepartmentResult }>();
  private subscribers = new Map<string, Set<TenantEventHandlers>>();
  private seqByTenant = new Map<string, number>();
  private streamEpoch = 'fixture-epoch-1';

  constructor(options?: { emptyStart?: boolean }) {
    if (options?.emptyStart) {
      this.modelProfiles = [];
      return;
    }
    const defaultProfile: ModelProfileSummary = {
      profileId: 'prof_openrouter_free',
      configurationRevision: 1,
      label: 'OpenRouter 免费工具模型',
      providerId: 'openrouter',
      modelId: 'nvidia/nemotron-3-ultra-550b-a55b:free',
      baseURL: 'https://openrouter.ai/api/v1',
      status: 'valid',
      updatedAt: '2026-12-10T09:05:00.000Z',
    };
    this.modelProfiles = [defaultProfile];
    const ns = makeTenantNorthstar(defaultProfile);
    const or = makeTenantOrion(defaultProfile);
    this.tenants.set(ns.company.tenantId, ns);
    this.tenants.set(or.company.tenantId, or);
  }

  private emitInvalidation(tenantId: string, resources: TenantInvalidationResource[]): void {
    const nextSeq = (this.seqByTenant.get(tenantId) ?? 0) + 1;
    this.seqByTenant.set(tenantId, nextSeq);
    const listeners = this.subscribers.get(tenantId);
    if (!listeners) return;
    const event = {
      tenantId,
      streamEpoch: this.streamEpoch,
      seq: nextSeq,
      asOf: nowIso(),
      resources,
    };
    for (const h of listeners) {
      h.onInvalidation(event);
    }
  }

  private getTenantOrThrow(tenantId: string): TenantFixtureData {
    const data = this.tenants.get(tenantId);
    if (!data) {
      throw new ApiClientError(404, {
        code: 'NOT_FOUND',
        message: `未找到公司空间: ${tenantId}`,
      });
    }
    return data;
  }

  async getBootstrapStatus(): Promise<BootstrapStatusResponse> {
    return {
      hostOnline: this.hostOnline,
      hostVersion: '0.1.0-fixture',
      supportsRoleModelProfileIds: true,
      managedNativeProviderIds: [],
      hasValidModelProfile: this.modelProfiles.some((p) => p.status === 'valid'),
      modelProfiles: [...this.modelProfiles],
      companies: Array.from(this.tenants.values()).map((t) => t.company),
      asOf: nowIso(),
    };
  }

  async getCatalogModels(routeId: string): Promise<{models: CatalogModel[]}> {
    return { models: [{id:routeId+'-demo', name:'演示模型', contextWindow:8192, maxTokens:2048, reasoning:false, input:['text']}] };
  }

  async discoverModels(input: DiscoverModelsInput): Promise<DiscoverModelsResponse> {
    return { modelIds: [input.providerId + '-demo', input.providerId + '-demo-mini'], truncated: false };
  }

  async upsertModelProfile(input: UpsertModelProfileInput): Promise<UpsertModelProfileResponse> {
    if (!input.providerId.trim() || !input.modelId.trim() || !input.baseURL.trim() || (!input.keepCredential && !input.apiKey.trim())) {
      throw new ApiClientError(400, {
        code: 'VALIDATION_ERROR',
        message: 'providerId、modelId、显式 baseURL 与 apiKey 均不能为空。',
      });
    }
    const profileId = input.profileId?.trim() || `prof_${Date.now().toString(36)}`;
    const idx = this.modelProfiles.findIndex(profile => profile.profileId === profileId);
    const prior = this.modelProfiles[idx];
    if (input.expectedRevision !== undefined &&
        (prior?.configurationRevision !== input.expectedRevision || prior.label !== input.expectedLabel)) {
      throw new ApiClientError(409, { code: 'REVISION_CONFLICT', message: '配置已变更。' });
    }
    if (input.keepCredential && (prior.status !== 'valid' || prior.providerId !== input.providerId ||
        prior.baseURL !== input.baseURL || prior.modelId !== input.modelId)) {
      throw new ApiClientError(400, { code: 'VALIDATION_ERROR', message: '保留密钥时只能修改名称。' });
    }
    const profile: ModelProfileSummary = {
      profileId,
      configurationRevision: input.keepCredential ? input.expectedRevision : (prior?.configurationRevision ?? 0) + 1,
      label: input.label?.trim() || `${input.providerId} · ${input.modelId}`,
      providerId: input.providerId.trim(),
      modelId: input.modelId.trim(),
      baseURL: input.baseURL.trim(),
      status: 'valid',
      updatedAt: nowIso(),
    };
    if (idx >= 0) {
      this.modelProfiles[idx] = profile;
    } else {
      this.modelProfiles.unshift(profile);
    }
    return {
      profile,
      hasValidModelProfile: true,
      asOf: nowIso(),
    };
  }

  async createCompany(input: CreateCompanyInput): Promise<CompanyProvisioningResult> {
    const overrides = input.roleModelProfileIds;
    const roleProfileIds = Object.fromEntries((['chief', 'router', 'executor'] as const)
      .filter((slot) => overrides?.[slot] !== undefined)
      .map((slot) => [slot, overrides![slot]]));
    if (overrides !== undefined && (!overrides || typeof overrides !== 'object' || Array.isArray(overrides) ||
      Object.keys(overrides).length !== Object.keys(roleProfileIds).length)) {
      throw new ApiClientError(400, { code: 'VALIDATION_ERROR', message: '无效的岗位模型配置。' });
    }
    const inputHash = JSON.stringify({
      name: input.name.trim(),
      overview: input.overview.trim(),
      modelProfileId: input.modelProfileId,
      ...(Object.keys(roleProfileIds).length > 0 && { roleModelProfileIds: roleProfileIds }),
      employeeNames: input.employeeNames,
      departmentName: input.departmentName?.trim() || '核心业务部',
    });

    const existing = this.provisioningByKey.get(input.operationKey);
    if (existing) {
      if (existing.inputHash !== inputHash) {
        throw new ApiClientError(409, {
          code: 'IDEMPOTENCY_CONFLICT',
          message: '这次创建的设置已发生变化，请先核查原操作的进度。',
        });
      }
      return existing.result;
    }

    const validProfile = (id: string) => {
      const profile = this.modelProfiles.find((p) => p.profileId === id && p.status === 'valid');
      if (!profile) {
        throw new ApiClientError(400, {
          code: 'VALIDATION_ERROR',
          message: '所选模型配置不存在，请先配置有效 ModelProfile。',
        });
      }
      return profile;
    };
    const profile = validProfile(input.modelProfileId);
    const profileForRole = (role: 'chief' | 'department_router' | 'executor') => {
      const id = roleProfileIds[role === 'department_router' ? 'router' : role];
      return id === undefined ? profile : validProfile(id);
    };

    const tenantId = `tenant_${Date.now().toString(36)}`;
    const deptName = input.departmentName?.trim() || '核心业务部';
    const createdAt = nowIso();
    const company: CompanySummary = {
      revision: 1,
      tenantId,
      staffingModels: { router: roleProfileIds.router ?? input.modelProfileId, executor: roleProfileIds.executor ?? input.modelProfileId },
      name: input.name.trim(),
      overview: input.overview.trim(),
      status: 'active',
      createdAt,
    };

    const mkEmp = (
      suffix: string,
      displayName: string,
      role: 'chief' | 'department_router' | 'executor',
    ): EmployeeProfileSummary => ({
      employeeId: `emp_${tenantId}_${suffix}`,
      agentId: `agt_${tenantId}_${suffix}`,
      displayName,
      role,
      departmentId: role === 'chief' ? null : `dept_${tenantId}_1`,
      departmentName: role === 'chief' ? null : deptName,
      employmentStatus: 'active',
      modelProfile: profileForRole(role),
      activity: {
        employeeId: `emp_${tenantId}_${suffix}`,
        agentId: `agt_${tenantId}_${suffix}`,
        displayName,
        role,
        employmentStatus: 'active',
        hostStatus: { primary: 'Dormant' },
        blockingReason: 'none',
        pendingAttentionCount: 0,
        associatedTasks: [],
        asOf: createdAt,
      },
    });

    const chief = mkEmp('chief', input.employeeNames.chief.trim(), 'chief');
    const router = mkEmp('router', input.employeeNames.router.trim(), 'department_router');
    const executor = mkEmp('exec', input.employeeNames.executor.trim(), 'executor');

    const welcomeMsg: ChiefMessageItem = {
      messageId: `msg_${tenantId}_welcome`,
      conversationId: `conv_${tenantId}_chief`,
      seq: 1,
      sender: { kind: 'agent', employeeId: chief.employeeId, displayName: chief.displayName },
      content: '准备好了，告诉我你想做什么。',
      createdAt,
      linkedRootTasks: [],
    };

    const pOwner = { kind: 'human_owner' as const, displayName: '你（Owner）' };
    const pChief = {
      kind: 'agent' as const,
      employeeId: chief.employeeId,
      displayName: chief.displayName,
      role: 'chief' as const,
      employmentStatus: 'active' as const,
    };

    const data: TenantFixtureData = {
      company,
      chief,
      departments: [{ departmentId: `dept_${tenantId}_1`, name: deptName, router, executors: [executor] }],
      chiefMessages: [welcomeMsg],
      conversations: [
        {
          conversationId: welcomeMsg.conversationId,
          kind: 'dm',
          participants: [pOwner, pChief],
          latestMessageSeq: 1,
          latestMessagePreview: welcomeMsg.content,
          latestActivityAt: createdAt,
          isChiefDirect: true,
        },
      ],
      messagesByConversation: {
        [welcomeMsg.conversationId]: [
          {
            messageId: welcomeMsg.messageId,
            conversationId: welcomeMsg.conversationId,
            seq: 1,
            sender: pChief,
            content: welcomeMsg.content,
            createdAt,
          },
        ],
      },
      tasks: new Map(),
      governance: {
        hostOnline: true,
        hostEpoch: 4,
        storageHealth: 'healthy',
        capacity: {
          maxConcurrentRuns: 1,
          activeRuns: 0,
          queuedRuns: 0,
          maxWorkers: 4,
          activeWorkers: 0,
          hotIdleWorkers: 0,
        },
        agents: [chief, router, executor].map((emp) => ({
          employeeId: emp.employeeId,
          agentId: emp.agentId,
          displayName: emp.displayName,
          role: emp.role,
          activity: emp.activity,
          operationalControl: {
            paused: false,
            controlRevision: 1,
            recoveryBlocked: false,
            revocationConverging: false,
          },
          appGrants: [
            {
              installationId: `inst_office_${emp.employeeId}`,
              appDefinitionId: 'aotui.office',
              appName: 'Office',
              grantId: `grant_${emp.employeeId}`,
              status: 'active',
              updatedAt: createdAt,
            },
          ],
          lastCloseReport: null,
          pendingAttentionCount: 0,
        })),
        asOf: createdAt,
      },
      watchdog: {
        autoInterventionEnabled: false,
        asOfSeq: 1,
        committedCursorSeq: 1,
        gcFloorSeq: 1,
        coverageStatus: 'complete',
        coverageSummary: { processedCount: 0, matchableCount: 0, excludedCount: 0 },
        coverageGaps: [],
        items: [],
        nextCursor: null,
        hasMore: false,
        asOf: createdAt,
      },
    };

    this.tenants.set(tenantId, data);
    for (const member of [chief, router, executor]) this.untouchedAgents.add(member.agentId);

    const result: CompanyProvisioningResult = {
      operationKey: input.operationKey,
      tenantId,
      stage: 'office_ready',
      status: 'ready',
      asOf: createdAt,
    };
    this.provisioningByKey.set(input.operationKey, { inputHash, result });
    return result;
  }

  async getCompanyProvisioning(operationKey: string): Promise<CompanyProvisioningResult> {
    const found = this.provisioningByKey.get(operationKey);
    if (!found) {
      throw new ApiClientError(404, {
        code: 'NOT_FOUND',
        message: `未找到这次创建记录。`,
      });
    }
    return found.result;
  }

  async getCompanyOverview(tenantId: string): Promise<CompanyOverviewResponse> {
    const t = this.getTenantOrThrow(tenantId);
    const asOf = nowIso();
    const rootTasks = Array.from(t.tasks.values())
      .map((d) => d.task)
      .filter((task) => task.level === 'root');

    const needsYou: NeedsYouItem[] = [];

    for (const agent of t.governance.agents) {
      const br = agent.activity.blockingReason;
      if (
        br === 'provider_auth_or_config_error' ||
        br === 'context_blocked' ||
        br === 'recovery_blocked' ||
        br === 'resource_blocked' ||
        br === 'offline_unknown' ||
        (br === 'admin_paused' && agent.pendingAttentionCount > 0)
      ) {
        needsYou.push({
          id: `ny_agent_${agent.employeeId}`,
          kind: br === 'offline_unknown' ? 'host_offline_unknown' : 'agent_blocking_intervention',
          severity: br === 'admin_paused' ? 'warning' : 'critical',
          title: `${agent.displayName} 需要介入`,
          summary: agent.activity.blockingDetail || `当前阻塞原因：${br}`,
          responsibleEmployeeId: agent.employeeId,
          responsibleEmployeeName: agent.displayName,
          blockingReason: br,
          occurredAt: agent.activity.blockingSince ?? asOf,
          targetView: 'governance_host',
        });
      }
    }

    for (const detail of t.tasks.values()) {
      if (
        detail.task.status === 'cancelled' &&
        detail.task.cancellationCleanupStatus === 'cleanup_pending'
      ) {
        needsYou.push({
          id: `ny_cleanup_${detail.task.taskId}`,
          kind: 'cleanup_verification_unknown',
          severity: 'critical',
          title: `待核查取消清理：${detail.task.title}`,
          summary: '外部副作用报告为 unknown，需登记人工核查或由独立主体确认结算。',
          responsibleEmployeeId: detail.task.reviewer.employeeId ?? null,
          responsibleEmployeeName: detail.task.reviewer.displayName,
          relatedTaskId: detail.task.taskId,
          occurredAt: detail.task.updatedAt,
          targetView: 'tasks',
        });
      }
    }

    const activeTasks = rootTasks
      .filter((r) => r.deliveryStage !== 'delivered')
      .map((r) => ({
        taskId: r.taskId,
        title: r.title,
        status: r.status,
        assigneeId: r.assignee.employeeId ?? '',
        assigneeName: r.assignee.displayName,
        reviewerId: r.reviewer.employeeId ?? '',
        reviewerName: r.reviewer.displayName,
        cancellationCleanupStatus: r.cancellationCleanupStatus,
        deliveryStage: r.deliveryStage ?? 'in_execution',
        deliveryReceipt: r.deliveryReceipt,
        childCounts: r.childCounts,
        dueAt: r.dueAt,
        updatedAt: r.updatedAt,
      }));

    const upcoming = Array.from(t.tasks.values())
      .map((d) => d.task)
      .filter((task) => task.dueAt && task.status !== 'accepted' && task.status !== 'cancelled')
      .map((task) => ({
        source: 'task' as const,
        taskId: task.taskId,
        title: task.title,
        assigneeId: task.assignee.employeeId ?? '',
        assigneeName: task.assignee.displayName,
        dueAt: task.dueAt!,
        status: task.status,
      }));

    const recentDeliveries = rootTasks
      .filter(
        (r) =>
          r.deliveryStage === 'delivered' &&
          r.deliveryReceipt !== null &&
          r.deliveryReceipt.status === 'delivered',
      )
      .map((r) => ({
        rootTaskId: r.taskId,
        title: r.title,
        terminalStatus: r.status === 'cancelled' ? ('cancelled' as const) : ('accepted' as const),
        deliveryReceipt: r.deliveryReceipt!,
        chiefMessageId: r.deliveryReceipt!.deliveryMessageId ?? '',
        deliveredAt: r.deliveryReceipt!.updatedAt,
      }));

    return {
      tenant: t.company,
      hostOnline: this.hostOnline,
      asOf,
      sections: {
        needsYou: { availability: 'ok', data: needsYou, asOf },
        activePulse: {
          availability: 'ok',
          data: t.governance.agents.map((a) => a.activity),
          asOf,
        },
        activeTasks: { availability: 'ok', data: activeTasks, asOf },
        upcoming: { availability: 'ok', data: upcoming, asOf },
        recentDeliveries: { availability: 'ok', data: recentDeliveries, asOf },
      },
    };
  }

  async listChiefMessages(
    tenantId: string,
    _query?: ChiefMessagesQuery,
  ): Promise<CursorPage<ChiefMessageItem>> {
    const t = this.getTenantOrThrow(tenantId);
    return {
      items: [...t.chiefMessages],
      nextCursor: null,
      hasMore: false,
      asOf: nowIso(),
    };
  }

  async sendChiefMessage(
    tenantId: string,
    input: SendChiefMessageInput,
  ): Promise<SendChiefMessageResponse> {
    const t = this.getTenantOrThrow(tenantId);
    if (!input.content.trim()) {
      throw new ApiClientError(400, {
        code: 'VALIDATION_ERROR',
        message: '消息内容不能为空。',
      });
    }
    const createdAt = nowIso();
    const seq = t.chiefMessages.length + 1;
    const msg: ChiefMessageItem = {
      messageId: `msg_chief_${Date.now().toString(36)}`,
      conversationId: t.chiefMessages[0]?.conversationId ?? `conv_${tenantId}_chief`,
      seq,
      sender: { kind: 'human_owner', displayName: '你' },
      content: input.content.trim(),
      createdAt,
      quotedContext: input.quotedContext
        ? { ...input.quotedContext, accessGrantCreated: false }
        : null,
      linkedRootTasks: [],
      dispatchState: 'host_accepted',
    };
    t.chiefMessages.push(msg);
    const chiefConv = t.conversations.find((c) => c.isChiefDirect);
    if (chiefConv) {
      chiefConv.latestMessageSeq = seq;
      chiefConv.latestMessagePreview = msg.content;
      chiefConv.latestActivityAt = createdAt;
      t.messagesByConversation[chiefConv.conversationId] = [
        ...(t.messagesByConversation[chiefConv.conversationId] ?? []),
        {
          messageId: msg.messageId,
          conversationId: chiefConv.conversationId,
          seq,
          sender: { kind: 'human_owner', displayName: '你（Owner）' },
          content: msg.content,
          createdAt,
        },
      ];
    }
    this.emitInvalidation(tenantId, ['chief_messages', 'conversations', 'overview']);
    return { message: msg, asOf: createdAt };
  }

  async listAuditConversations(
    tenantId: string,
    query?: AuditConversationsQuery,
  ): Promise<CursorPage<AuditConversationSummary>> {
    const t = this.getTenantOrThrow(tenantId);
    const q = query?.query?.trim().toLowerCase() ?? '';
    const items = [...t.conversations]
      .filter((c) => {
        if (!q) return true;
        return (
          c.participants.some((p) => p.displayName.toLowerCase().includes(q)) ||
          (c.latestMessagePreview?.toLowerCase().includes(q) ?? false)
        );
      })
      .sort((a, b) => b.latestActivityAt.localeCompare(a.latestActivityAt));

    return { items, nextCursor: null, hasMore: false, asOf: nowIso() };
  }

  async readAuditMessages(
    tenantId: string,
    conversationId: string,
    _window?: AuditMessagesWindowQuery,
  ): Promise<AuditMessagesWindowResponse> {
    const t = this.getTenantOrThrow(tenantId);
    const conversation = t.conversations.find((c) => c.conversationId === conversationId);
    if (!conversation) {
      throw new ApiClientError(404, {
        code: 'NOT_FOUND',
        message: '未找到对应审计会话。',
      });
    }
    return {
      conversation,
      items: [...(t.messagesByConversation[conversationId] ?? [])],
      nextCursor: null,
      prevCursor: null,
      hasMoreBefore: false,
      hasMoreAfter: false,
      asOf: nowIso(),
    };
  }

  async listTaskTree(
    tenantId: string,
    filter?: TaskTreeFilter,
  ): Promise<CursorPage<TaskTreeItem>> {
    const t = this.getTenantOrThrow(tenantId);
    const roots = Array.from(t.tasks.values())
      .map((d) => ({
        ...d.task,
        children: d.children,
      }))
      .filter((task) => {
        if (filter?.rootOnly !== false && task.level !== 'root') return false;
        if (filter?.status && task.status !== filter.status) return false;
        if (filter?.cleanupStatus && task.cancellationCleanupStatus !== filter.cleanupStatus) {
          return false;
        }
        return true;
      });
    return { items: roots, nextCursor: null, hasMore: false, asOf: nowIso() };
  }

  async getTaskDetail(tenantId: string, taskId: string): Promise<TaskDetailResponse> {
    const t = this.getTenantOrThrow(tenantId);
    const detail = t.tasks.get(taskId);
    if (!detail) {
      throw new ApiClientError(404, { code: 'NOT_FOUND', message: `未找到任务: ${taskId}` });
    }
    return { ...detail, asOf: nowIso() };
  }

  async reviewHumanTask(): Promise<never> {
    throw new ApiClientError(404, { code: 'NOT_FOUND', message: '演示数据没有待验收的亲办稿件。' });
  }

  async grantCleanupRole(
    tenantId: string,
    taskId: string,
    input: GrantCleanupRoleInput,
  ): Promise<TaskDetailResponse> {
    const t = this.getTenantOrThrow(tenantId);
    const detail = t.tasks.get(taskId);
    if (!detail || !detail.cancellationRecord) {
      throw new ApiClientError(404, { code: 'NOT_FOUND', message: '该任务无可授权的取消清理记录。' });
    }
    if (detail.task.revision !== input.expectedTaskRevision) {
      throw new ApiClientError(409, {
        code: 'REVISION_CONFLICT',
        message: `任务版本已更新（当前 v${detail.task.revision}），请刷新后重试。`,
      });
    }
    const nextRev = detail.task.revision + 1;
    const now = nowIso();
    const grantId = `grant_${Date.now().toString(36)}`;
    const substituteActor =
      input.substituteActor.kind === 'human_owner'
        ? { kind: 'human_owner' as const, displayName: '你（Owner）' }
        : {
            kind: 'agent' as const,
            employeeId: input.substituteActor.employeeId,
            displayName: input.substituteActor.employeeId,
          };

    detail.task.revision = nextRev;
    detail.task.updatedAt = now;
    detail.cancellationRecord.activeGrants = detail.cancellationRecord.activeGrants.map((g) =>
      g.role === input.role ? { ...g, active: false, revokedAt: now, revokedReason: '被新授权替代' } : g,
    );
    detail.cancellationRecord.activeGrants.push({
      grantId,
      taskId,
      role: input.role,
      originalActor:
        input.role === 'report'
          ? detail.cancellationRecord.effectiveReportActor ?? { kind: 'human_owner' }
          : detail.cancellationRecord.effectiveConfirmActor ?? { kind: 'human_owner' },
      substituteActor,
      grantedBy: { kind: 'human_owner', displayName: '你（Owner）' },
      reason: input.reason,
      incapacityEvidence: input.incapacityEvidence,
      grantedAtRevision: nextRev,
      active: true,
      createdAt: now,
    });
    if (input.role === 'report') {
      detail.cancellationRecord.effectiveReportActor = substituteActor;
    } else {
      detail.cancellationRecord.effectiveConfirmActor = substituteActor;
    }
    detail.cancellationRecord.entries.push({
      entryId: `ce_${Date.now().toString(36)}`,
      phase: 'grant',
      actor: { kind: 'human_owner', displayName: '你（Owner）' },
      actorRole: 'human_admin',
      grantId,
      reason: `授予 ${input.role} 清理替代职责：${input.reason}`,
      links: [],
      operationKey: input.operationKey,
      taskRevision: nextRev,
      createdAt: now,
    });
    this.emitInvalidation(tenantId, ['tasks', 'overview']);
    return { ...detail, asOf: now };
  }

  async revokeCleanupRole(
    tenantId: string,
    taskId: string,
    grantId: string,
    input: RevokeCleanupRoleInput,
  ): Promise<TaskDetailResponse> {
    const t = this.getTenantOrThrow(tenantId);
    const detail = t.tasks.get(taskId);
    if (!detail || !detail.cancellationRecord) {
      throw new ApiClientError(404, { code: 'NOT_FOUND', message: '未找到取消清理记录。' });
    }
    if (detail.task.revision !== input.expectedTaskRevision) {
      throw new ApiClientError(409, {
        code: 'REVISION_CONFLICT',
        message: '任务版本已变更，请刷新后重试。',
      });
    }
    const now = nowIso();
    detail.task.revision += 1;
    detail.task.updatedAt = now;
    detail.cancellationRecord.activeGrants = detail.cancellationRecord.activeGrants.map((g) =>
      g.grantId === grantId ? { ...g, active: false, revokedAt: now, revokedReason: input.reason } : g,
    );
    detail.cancellationRecord.entries.push({
      entryId: `ce_${Date.now().toString(36)}`,
      phase: 'revoke',
      actor: { kind: 'human_owner', displayName: '你（Owner）' },
      actorRole: 'human_admin',
      grantId,
      reason: `撤销清理替代授权：${input.reason}`,
      links: [],
      operationKey: input.operationKey,
      taskRevision: detail.task.revision,
      createdAt: now,
    });
    this.emitInvalidation(tenantId, ['tasks', 'overview']);
    return { ...detail, asOf: now };
  }

  async recordHumanVerification(
    tenantId: string,
    taskId: string,
    input: RecordHumanVerificationInput,
  ): Promise<TaskDetailResponse> {
    const t = this.getTenantOrThrow(tenantId);
    const detail = t.tasks.get(taskId);
    if (!detail || !detail.cancellationRecord) {
      throw new ApiClientError(404, { code: 'NOT_FOUND', message: '未找到取消清理记录。' });
    }
    if (detail.task.revision !== input.expectedTaskRevision) {
      throw new ApiClientError(409, {
        code: 'REVISION_CONFLICT',
        message: '任务版本已变更，请刷新后重试。',
      });
    }
    const now = nowIso();
    detail.task.revision += 1;
    detail.task.updatedAt = now;
    detail.cancellationRecord.humanVerifications.push({
      verificationRecordId: `hv_${Date.now().toString(36)}`,
      taskId,
      recordedBy: { kind: 'human_owner' },
      externalEffects: input.externalEffects,
      conclusion: input.conclusion,
      evidenceRefs: input.evidenceRefs ?? [],
      observedTaskRevision: detail.task.revision,
      createdAt: now,
    });
    this.emitInvalidation(tenantId, ['tasks', 'overview']);
    return { ...detail, asOf: now };
  }

  async submitAuthorizedCleanupAction(
    tenantId: string,
    taskId: string,
    input: SubmitAuthorizedCleanupActionInput,
  ): Promise<TaskDetailResponse> {
    const t = this.getTenantOrThrow(tenantId);
    const detail = t.tasks.get(taskId);
    if (!detail || !detail.cancellationRecord) {
      throw new ApiClientError(404, { code: 'NOT_FOUND', message: '未找到取消清理记录。' });
    }
    if (detail.task.revision !== input.expectedTaskRevision) {
      throw new ApiClientError(409, {
        code: 'REVISION_CONFLICT',
        message: '任务版本已变更，请刷新后重试。',
      });
    }
    // 强校验 A03 §4.1 报告者 ≠ 确认者
    const reportActor = detail.cancellationRecord.effectiveReportActor;
    if (input.action === 'reviewer_confirmation' && reportActor?.kind === 'human_owner') {
      throw new ApiClientError(409, {
        code: 'CLEANUP_SEPARATION_VIOLATION',
        message: '同一任务的报告者与确认者必须是不同主体（Owner 已担任报告者，不可代签确认）。',
      });
    }
    if (
      input.action === 'reviewer_confirmation' &&
      (input.externalEffects === 'none' || input.externalEffects === 'settled') &&
      detail.cancellationRecord.humanVerifications.length === 0 &&
      !input.verificationRecordId
    ) {
      throw new ApiClientError(400, {
        code: 'CLEANUP_EVIDENCE_REQUIRED',
        message: '原报告为 unknown 时，提交 none/settled 确认必须先登记可核查的人工核查结论。',
      });
    }

    const now = nowIso();
    detail.task.revision += 1;
    detail.task.updatedAt = now;
    detail.cancellationRecord.entries.push({
      entryId: `ce_${Date.now().toString(36)}`,
      phase: input.action === 'assignee_report' ? 'assignee_report' : 'reviewer_confirmation',
      actor: { kind: 'human_owner', displayName: '你（Owner）' },
      actorRole: input.action === 'assignee_report' ? 'report_actor' : 'confirm_actor',
      reason: input.reason,
      externalEffects: input.externalEffects,
      partialResult: input.partialResult ?? null,
      links: input.links ?? [],
      verificationRecordId: input.verificationRecordId ?? null,
      boundReportEntryId: input.reportEntryId ?? null,
      operationKey: input.operationKey,
      taskRevision: detail.task.revision,
      createdAt: now,
    });

    if (
      input.action === 'reviewer_confirmation' &&
      (input.externalEffects === 'none' || input.externalEffects === 'settled')
    ) {
      detail.cancellationRecord.ownCleanupConfirmed = true;
      detail.task.cancellationCleanupStatus = 'settled';
      detail.task.deliveryStage = 'cancelled_awaiting_chief_delivery';
    }
    this.emitInvalidation(tenantId, ['tasks', 'overview']);
    return { ...detail, asOf: now };
  }

  async editCompany(tenantId: string, input: EditCompanyInput): Promise<CompanySummary> {
    const data = this.getTenantOrThrow(tenantId);
    const name = input.name.trim();
    const overview = input.overview;
    const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
    if (!name || bytes(name) > 240 || bytes(overview) > 8192 || name.includes('\0') || overview.includes('\0')) {
      throw new ApiClientError(400, { code: 'VALIDATION_ERROR', message: '公司名称或简介无效。' });
    }
    const key = JSON.stringify([tenantId, input.operationKey]);
    const intent = JSON.stringify([input.expectedRevision, name, overview]);
    if (this.organizationEdits.has(key)) throw new ApiClientError(409, { code: 'IDEMPOTENCY_CONFLICT', message: '同一操作不能变更参数。' });
    const prior = this.companyEdits.get(key);
    if (prior) {
      if (prior.intent !== intent) throw new ApiClientError(409, { code: 'IDEMPOTENCY_CONFLICT', message: '同一操作不能变更参数。' });
      return { ...prior.result };
    }
    const { revision } = data.company;
    if (revision === undefined || input.expectedRevision !== revision) {
      throw new ApiClientError(409, { code: 'REVISION_CONFLICT', message: '公司资料已更新，请重新读取。' });
    }
    const changed = name !== data.company.name || overview !== data.company.overview;
    if (changed) data.company = { ...data.company, name, overview, revision: revision + 1 };
    this.companyEdits.set(key, { intent, result: data.company });
    if (changed) this.emitInvalidation(tenantId, ['organization', 'overview']);
    return { ...data.company };
  }

  async editOrganizationText(tenantId: string, input: EditOrganizationTextInput): Promise<{ revision: number }> {
    const company = this.getTenantOrThrow(tenantId);
    const { target, text } = input;
    if (typeof text !== 'string' || new TextEncoder().encode(text).byteLength > 8192 || text.includes('\0') ||
      !target || !['department', 'employee'].includes(target.entity_type) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw new ApiClientError(400, { code: 'VALIDATION_ERROR', message: '资料内容或类型无效。' });
    }
    const op = JSON.stringify([tenantId, input.operationKey]);
    const intent = JSON.stringify(['text', target.entity_type, target.id, input.expectedRevision, text]);
    const prior = this.organizationEdits.get(op);
    if (this.companyEdits.has(op) || (prior && prior.intent !== intent)) {
      throw new ApiClientError(409, { code: 'IDEMPOTENCY_CONFLICT', message: '同一操作不能变更参数。' });
    }
    if (prior) return { revision: prior.revision };
    const employee = target.entity_type === 'employee'
      ? this.employees(company).find(e => e.employeeId === target.id && e.employmentStatus === 'active') : undefined;
    if (!(target.entity_type === 'department' && company.departments.some(dept => dept.departmentId === target.id) || employee)) {
      throw new ApiClientError(404, { code: 'NOT_FOUND', message: '找不到当前组织资料。' });
    }
    const key = JSON.stringify([tenantId, target.entity_type, target.id]);
    const current = this.organizationText.get(key) ?? { revision: 1, text: employee ? defaultEmployeeBio(employee.role) : '' };
    if (current.revision !== input.expectedRevision) throw new ApiClientError(409, { code: 'REVISION_CONFLICT', message: '资料已更新，请重新读取。' });
    const revision = current.revision + Number(current.text !== text);
    this.organizationEdits.set(op, { intent, revision });
    this.organizationText.set(key, { revision, text });
    if (revision !== current.revision) this.emitInvalidation(tenantId, ['organization', 'overview']);
    return { revision };
  }

  async renameOrganization(tenantId: string, input: RenameOrganizationInput): Promise<{ revision: number }> {
    const company = this.getTenantOrThrow(tenantId);
    const { target, name, expectedRevision, operationKey } = input, next = name.trim();
    const encoder = new TextEncoder();
    if (!target || !['department', 'employee'].includes(target.entity_type) || !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 1 || !next || /[\u0000-\u001f\u007f]/u.test(name) || encoder.encode(next).byteLength > 200 ||
        new TextDecoder('utf-8', { ignoreBOM: true }).decode(encoder.encode(name)) !== name) {
      throw new ApiClientError(400, { code: 'VALIDATION_ERROR', message: '名称或组织资源无效。' });
    }
    const op = JSON.stringify([tenantId, operationKey]);
    const intent = JSON.stringify(['rename', target.entity_type, target.id, expectedRevision, next]);
    const prior = this.organizationEdits.get(op);
    if (this.companyEdits.has(op) || prior && prior.intent !== intent) {
      throw new ApiClientError(409, { code: 'IDEMPOTENCY_CONFLICT', message: '同一操作不能变更参数。' });
    }
    if (prior) return { revision: prior.revision };
    const department = target.entity_type === 'department' ? company.departments.find(dept => dept.departmentId === target.id) : undefined;
    const employee = target.entity_type === 'employee'
      ? this.employees(company).find(member => member.employeeId === target.id && member.employmentStatus === 'active') : undefined;
    if (!department && !employee) throw new ApiClientError(404, { code: 'NOT_FOUND', message: '找不到当前组织资料。' });
    const key = JSON.stringify([tenantId, target.entity_type, target.id]);
    const current = this.organizationText.get(key) ?? { revision: 1, text: employee ? defaultEmployeeBio(employee.role) : '' };
    if (current.revision !== expectedRevision) throw new ApiClientError(409, { code: 'REVISION_CONFLICT', message: '资料已更新，请重新读取。' });
    const changed = (department?.name ?? employee?.displayName) !== next;
    const revision = current.revision + Number(changed);
    if (changed && department) {
      department.name = next;
      for (const member of [department.router, ...department.executors]) member.departmentName = next;
    }
    if (changed && employee) {
      employee.displayName = employee.activity.displayName = next;
      const agent = company.governance.agents.find(item => item.agentId === employee.agentId);
      if (agent) agent.displayName = agent.activity.displayName = next;
    }
    this.organizationEdits.set(op, { intent, revision });
    this.organizationText.set(key, { ...current, revision });
    if (changed) this.emitInvalidation(tenantId, ['organization', 'overview', 'tasks', 'conversations', 'governance_host']);
    return { revision };
  }

  private employees(tenant: TenantFixtureData) {
    return [tenant.chief, ...tenant.departments.flatMap(dept => [dept.router, ...dept.executors])];
  }

  private canAddExecutor(tenant: TenantFixtureData, department: FixtureDepartment): boolean {
    return department.router.employmentStatus === 'active' &&
      tenant.governance.agents.some(agent => agent.agentId === department.router.agentId &&
        agent.appGrants.some(grant => ['office', 'aotui.office'].includes(grant.appDefinitionId) && grant.status === 'active'));
  }

  private staffingModel(modelProfileId: string, ...names: string[]) {
    const model = this.modelProfiles.find(profile => profile.profileId === modelProfileId && profile.status === 'valid');
    if (!model || names.some(name => !name || name.includes('\0') || new TextEncoder().encode(name).byteLength > 200)) {
      throw new ApiClientError(400, { code: 'VALIDATION_ERROR', message: '名称或模型配置无效。' });
    }
    return model;
  }

  private staffingOptions({ positionBrief, memoryEnabled }: StaffingOptions) {
    if (positionBrief !== undefined && !isStaffingPositionBrief(positionBrief) ||
        memoryEnabled !== undefined && memoryEnabled !== false) {
      throw new ApiClientError(400, { code: 'VALIDATION_ERROR', message: '入职设置无效。' });
    }
    return [...(positionBrief ? [positionBrief] : []), ...(memoryEnabled === false ? [false] : [])];
  }

  private staffEmployee(t: TenantFixtureData, departmentId: string, departmentName: string, displayName: string,
    role: 'executor' | 'department_router', modelProfile: ModelProfileSummary, { positionBrief, memoryEnabled }: StaffingOptions): EmployeeProfileSummary {
    const tenantId = t.company.tenantId, asOf = nowIso();
    const employeeId = 'emp_'+tenantId+'_staff_'+t.governance.agents.length, agentId = 'agt_'+employeeId;
    const activity: AgentActivitySummary = {
      employeeId, agentId, displayName, role, employmentStatus: 'active', hostStatus: { primary: 'Dormant' },
      blockingReason: 'none', pendingAttentionCount: 0, associatedTasks: [], asOf,
    };
    t.governance.agents.push({ employeeId, agentId, displayName, role, activity, pendingAttentionCount: 0,
      operationalControl: { paused: false, controlRevision: 1, recoveryBlocked: false, revocationConverging: false },
      appGrants: (memoryEnabled === false ? ['office'] : ['office', 'memory']).map(app => ({ installationId: app, appDefinitionId: app,
        appName: app, grantId: 'grant_'+app+'_'+employeeId, status: 'active', updatedAt: asOf })),
      lastCloseReport: null,
    });
    this.organizationText.set(JSON.stringify([tenantId, 'employee', employeeId]), { revision: 1, text: '' });
    if (positionBrief !== undefined) this.positionBriefs.set(employeeId, positionBrief);
    this.untouchedAgents.add(agentId);
    return { employeeId, agentId, displayName, role, departmentId, departmentName, employmentStatus: 'active', modelProfile, activity };
  }

  private staffReceipt(key: string, intent: string) {
    const prior = this.staffing.get(key);
    if (prior && prior.intent !== intent) {
      throw new ApiClientError(409, { code: 'IDEMPOTENCY_CONFLICT', message: '同一操作不能变更参数。' });
    }
    return prior?.result;
  }

  async addExecutor(tenantId: string, input: AddExecutorInput): Promise<AddExecutorResult> {
    const t = this.getTenantOrThrow(tenantId);
    const name = input.name.trim();
    const key = JSON.stringify([tenantId, input.operationKey]);
    const intent = JSON.stringify(['executor', input.departmentId, name, input.modelProfileId, ...this.staffingOptions(input)]);
    const prior = this.staffReceipt(key, intent);
    if (prior) return { ...prior };
    const department = t.departments.find(dept => dept.departmentId === input.departmentId);
    if (!department || !this.canAddExecutor(t, department)) {
      throw new ApiClientError(404, { code: 'NOT_FOUND', message: '该部门当前不可新增执行员工。' });
    }
    const model = this.staffingModel(input.modelProfileId, name);
    const employee = this.staffEmployee(t, department.departmentId, department.name, name, 'executor', model, input);
    department.executors.push(employee);
    const { employeeId, agentId } = employee, result = { employeeId, agentId };
    this.staffing.set(key, { intent, result });
    this.emitInvalidation(tenantId, ['organization', 'overview', 'governance_host']);
    return { ...result };
  }

  async createDepartment(tenantId: string, input: CreateDepartmentInput): Promise<CreateDepartmentResult> {
    const t = this.getTenantOrThrow(tenantId);
    const name = input.name.trim(), routerName = input.routerName.trim();
    const key = JSON.stringify([tenantId, input.operationKey]);
    const intent = JSON.stringify(['department', name, routerName, input.modelProfileId, ...this.staffingOptions(input)]);
    const prior = this.staffReceipt(key, intent);
    if (prior && 'departmentId' in prior) return { ...prior };
    const model = this.staffingModel(input.modelProfileId, name, routerName);
    const departmentId = 'dept_'+tenantId+'_new_'+t.departments.length;
    const router = this.staffEmployee(t, departmentId, name, routerName, 'department_router', model, input);
    t.departments.push({ departmentId, name, router, executors: [] });
    const { employeeId, agentId } = router, result = { departmentId, employeeId, agentId };
    this.staffing.set(key, { intent, result });
    this.emitInvalidation(tenantId, ['organization', 'overview', 'governance_host']);
    return { ...result };
  }

  async getOrganization(tenantId: string): Promise<OrganizationSnapshot> {
    const t = this.getTenantOrThrow(tenantId);
    return {
      tenant: t.company,
      canCreateDepartment: true,
      canRenameOrganization: true,
      supportsStaffingPositionBrief: true,
      supportsStaffingMemoryOptOut: true,
      chief: t.chief,
      departments: t.departments.map(dept => {
        const saved = this.organizationText.get(JSON.stringify([tenantId, 'department', dept.departmentId]));
        return { ...dept, overview: saved?.text ?? '', revision: saved?.revision ?? 1,
          ...(this.canAddExecutor(t, dept) && { canAddExecutor: true as const }),
          executors: [...dept.executors], inactiveMembers: [] };
      }),
      unassignedOrInactiveEmployees: [],
      asOf: nowIso(),
    };
  }

  private knowledgeUnavailable(): never {
    throw new ApiClientError(404, { code: 'NOT_FOUND', message: '演示环境不开放公司知识发布。' });
  }

  async listOwnerPublishedKnowledge(): Promise<PublishedKnowledgePage> { return this.knowledgeUnavailable(); }
  async readOwnerPublishedKnowledge(): Promise<PublishedKnowledgeDetail> { return this.knowledgeUnavailable(); }
  async publishCompanyKnowledge(): Promise<CompanyKnowledgeReleaseResult> { return this.knowledgeUnavailable(); }
  async readUnitCharter(): Promise<never> {
    throw new ApiClientError(404, { code: 'NOT_FOUND', message: '演示环境不开放正式权责。' });
  }
  async changeUnitCharter(): Promise<never> { return this.readUnitCharter(); }

  private initialModelControl(t: TenantFixtureData, employee: EmployeeProfileSummary) {
    if (!this.untouchedAgents.has(employee.agentId) || employee.employmentStatus !== 'active') return;
    const agent = t.governance.agents.find(item => item.agentId === employee.agentId);
    const control = agent?.operationalControl;
    if (!agent || !control?.paused || control.recoveryBlocked || control.revocationConverging ||
        agent.activity.hostStatus.primary !== 'Dormant' || agent.lastCloseReport && !agent.lastCloseReport.resourcesReleased) return;
    return control;
  }

  async setInitialEmployeeModel(tenantId: string, employeeId: string, input: SetInitialEmployeeModelInput): Promise<SetInitialEmployeeModelResult> {
    const tenant = this.getTenantOrThrow(tenantId), { operationKey, expectedControlRevision, modelProfileId, expectedProfileRevision } = input;
    const employee = this.employees(tenant).find(item => item.employeeId === employeeId && item.employmentStatus === 'active');
    if (!employee) throw new ApiClientError(404, { code: 'NOT_FOUND', message: '未找到在职员工。' });
    const op = JSON.stringify([tenantId, operationKey]);
    const intent = JSON.stringify([employeeId, expectedControlRevision, modelProfileId, expectedProfileRevision]);
    const prior = this.modelBindings.get(op);
    if (prior) {
      if (prior.intent !== intent) throw new ApiClientError(409, { code: 'IDEMPOTENCY_CONFLICT', message: '同一操作不能变更参数。' });
      return { ...prior.result };
    }
    const control = this.initialModelControl(tenant, employee);
    if (!control) throw new ApiClientError(409, { code: 'CONFLICT', message: '仅可为已暂停且从未调用模型的员工更换配置。' });
    const model = this.modelProfiles.find(profile => profile.profileId === modelProfileId && profile.status === 'valid');
    if (!model) throw new ApiClientError(400, { code: 'VALIDATION_ERROR', message: '请选择可用的模型配置。' });
    if (control.controlRevision !== expectedControlRevision || model.configurationRevision !== expectedProfileRevision) {
      throw new ApiClientError(409, { code: 'REVISION_CONFLICT', message: '员工或模型配置已变更，请重新读取。' });
    }
    if (employee.modelProfile?.profileId !== modelProfileId) {
      employee.modelProfile = model;
      control.controlRevision += 1;
    }
    const result = { agentId: employee.agentId, modelProfileId, controlRevision: control.controlRevision };
    this.modelBindings.set(op, { intent, result });
    this.emitInvalidation(tenantId, ['organization', 'governance_host']);
    return { ...result };
  }

  async transferExecutor(): Promise<TransferExecutorResult> {
    throw new ApiClientError(404, { code: 'NOT_FOUND', message: '演示环境不开放员工调岗。' });
  }

  async getEmployeeInspector(
    tenantId: string,
    employeeId: string,
  ): Promise<EmployeeInspectorResponse> {
    const t = this.getTenantOrThrow(tenantId);
    const emp = this.employees(t).find((e) => e.employeeId === employeeId);
    if (!emp) {
      throw new ApiClientError(404, { code: 'NOT_FOUND', message: `未找到员工: ${employeeId}` });
    }
    const allTasks = Array.from(t.tasks.values()).map((d) => d.task);
    const saved = this.organizationText.get(JSON.stringify([tenantId, 'employee', employeeId]));
    const modelControl = this.initialModelControl(t, emp);
    const positionBrief = this.positionBriefs.get(employeeId);
    return {
      profile: {
        ...emp,
        ...(emp.employmentStatus === 'active' && { profileRevision: saved?.revision ?? 1 }),
        ...(modelControl && { initialModelControlRevision: modelControl.controlRevision }),
        bioOrInstructionsSummary: saved?.text ?? defaultEmployeeBio(emp.role),
        ...(positionBrief && { positionBrief }),
        createdAt: t.company.createdAt,
      },
      tasks: {
        asAssignee: allTasks.filter((tk) => tk.assignee.employeeId === employeeId),
        asReviewer: allTasks.filter((tk) => tk.reviewer.employeeId === employeeId),
        cleanupResponsibilities: allTasks.filter(
          (tk) =>
            tk.status === 'cancelled' &&
            tk.cancellationCleanupStatus === 'cleanup_pending' &&
            (tk.assignee.employeeId === employeeId || tk.reviewer.employeeId === employeeId),
        ),
      },
      recentConversations: t.conversations.filter((c) =>
        c.participants.some((p) => p.employeeId === employeeId),
      ),
      asOf: nowIso(),
    };
  }

  async getGovernanceSnapshot(tenantId: string): Promise<GovernanceHostSnapshot> {
    const t = this.getTenantOrThrow(tenantId);
    return { ...t.governance, asOf: nowIso() };
  }

  async executeHostControl(
    tenantId: string,
    input: HostControlActionInput,
  ): Promise<HostControlActionResult> {
    const t = this.getTenantOrThrow(tenantId);
    const agent = t.governance.agents.find((a) => a.agentId === input.agentId);
    if (!agent) {
      throw new ApiClientError(404, { code: 'NOT_FOUND', message: `未找到员工 Host 实例: ${input.agentId}` });
    }
    const now = nowIso();
    agent.operationalControl.controlRevision += 1;

    if (input.action === 'pause') {
      agent.operationalControl.paused = true;
      agent.operationalControl.pauseReason = input.reason;
      agent.activity.blockingReason = 'admin_paused';
      agent.activity.blockingDetail = input.reason;
      agent.activity.blockingSince = now;
    } else if (input.action === 'resume') {
      agent.operationalControl.paused = false;
      agent.operationalControl.pauseReason = null;
      if (
        agent.activity.blockingReason === 'admin_paused' ||
        isExhaustedProviderRetryBlocking(agent.activity) ||
        isRecoverableModelFailureBlocking(agent.activity)
      ) {
        agent.activity.blockingReason = 'none';
        agent.activity.blockingDetail = null;
        agent.activity.blockingSince = null;
        agent.activity.nextRetryAt = null;
      }
    } else if (input.action === 'retry_close') {
      agent.lastCloseReport = {
        resourcesReleased: true,
        unresolvedInvocationCount: 0,
        failureCount: 0,
        closedAt: now,
        summary: '已重新核验关闭，所有旧执行资源确认释放',
      };
      agent.activity.hostStatus = { primary: 'Dormant' };
      if (agent.activity.blockingReason === 'resource_blocked') {
        agent.activity.blockingReason = 'none';
        agent.activity.blockingDetail = null;
      }
    } else if (input.action === 'revoke_app_grant' && input.grantId) {
      agent.appGrants = agent.appGrants.map((g) =>
        g.grantId === input.grantId ? { ...g, status: 'revoked', updatedAt: now } : g,
      );
    } else if (input.action === 'restore_app_grant' && input.grantId) {
      agent.appGrants = agent.appGrants.map((g) =>
        g.grantId === input.grantId ? { ...g, status: 'active', updatedAt: now } : g,
      );
    } else if (input.action === 'clear_recovery_blocker') {
      agent.operationalControl.recoveryBlocked = false;
      agent.operationalControl.recoveryBlockReason = null;
      if (agent.activity.blockingReason === 'recovery_blocked') {
        agent.activity.blockingReason = 'none';
      }
    }

    agent.activity.asOf = now;
    this.emitInvalidation(tenantId, ['governance_host', 'overview', 'organization']);
    return { agent: { ...agent }, asOf: now };
  }

  async listWatchdogReports(
    tenantId: string,
    query?: WatchdogReportsQuery,
  ): Promise<WatchdogReportsResponse> {
    const t = this.getTenantOrThrow(tenantId);
    const items = query?.agentId
      ? t.watchdog.items.filter((i) => i.agentId === query.agentId)
      : t.watchdog.items;
    return { ...t.watchdog, items, asOf: nowIso() };
  }

  subscribeTenantEvents(
    tenantId: string,
    handlers: TenantEventHandlers,
    opts?: RequestOptions,
  ): TenantEventSubscription {
    let set = this.subscribers.get(tenantId);
    if (!set) {
      set = new Set();
      this.subscribers.set(tenantId, set);
    }
    set.add(handlers);

    const timer = setTimeout(() => {
      if (!opts?.signal?.aborted) {
        handlers.onConnectionStateChange?.('open');
        handlers.onFullRefreshRequired('initial_open');
      }
    }, 50);

    const close = () => {
      clearTimeout(timer);
      set?.delete(handlers);
    };
    opts?.signal?.addEventListener('abort', close, { once: true });
    return { close };
  }

  /** 仅 Fixture 自检用：演示实时阻塞状态透出 */
  simulateAgentBlocking(
    tenantId: string,
    agentId: string,
    hostStatus: HostRuntimeStatus,
    blockingReason: BlockingReason,
    detail: string | null,
  ): void {
    const t = this.tenants.get(tenantId);
    if (!t) return;
    const agent = t.governance.agents.find((a) => a.agentId === agentId);
    if (!agent) return;
    agent.activity.hostStatus = hostStatus;
    agent.activity.blockingReason = blockingReason;
    agent.activity.blockingDetail = detail;
    agent.activity.blockingSince = blockingReason === 'none' ? null : nowIso();
    agent.activity.nextRetryAt = null;
    agent.activity.asOf = nowIso();
    this.emitInvalidation(tenantId, ['overview', 'governance_host', 'organization']);
  }
}
