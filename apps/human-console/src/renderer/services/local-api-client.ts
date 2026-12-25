import type {
  UnitCharterAction,
  UnitCharterDetail,
  UnitCharterReceipt,
  AddExecutorInput,
  AddExecutorResult,
  AddOrganizationEmployeeInput,
  ApiErrorDetail,
  ApiErrorResponse,
  AppRequest,
  ApplyUnitHandoffInput,
  AuditConversationsQuery,
  AuditConversationSummary,
  AuditMessagesWindowQuery,
  AuditMessagesWindowResponse,
  BootstrapStatusResponse,
  CatalogModel,
  CancelUnitHandoffInput,
  ChangePositionRoleKindInput,
  ChangePositionRoleKindResult,
  ChannelChange, ChannelStatus, MessagePlatform,
  ChiefMessageItem,
  ChiefMessagesQuery,
  CompanyKnowledgeReleaseInput,
  CompanyKnowledgeReleaseResult,
  CompanyOverviewResponse,
  CompanyProvisioningResult,
  CompanySummary,
  ConfirmRouterHandoffInput,
  CreateCompanyInput,
  CreateDepartmentInput,
  CreateDepartmentResult,
  CreateOrganizationUnitInput,
  CreateRoleKindInput,
  CursorPage,
  DecideAppRequestInput,
  DeactivateRoleKindInput,
  DeactivateRoleKindResult,
  EditCompanyInput,
  EditOrganizationTextInput,
  EditPositionBriefInput,
  EditPositionBriefResult,
  EmployeeInspectorResponse,
  GovernanceHostSnapshot,
  GrantCleanupRoleInput,
  HostControlActionInput,
  HostControlActionResult,
  HumanApiClient,
  InitiateUnitHandoffInput,
  ListAppRequestsQuery,
  ModelCutoverResult,
  ModelHandoffExcerpt,
  ModelHandoffPreview,
  ModelHandoffSource,
  OrganizationRoleKind,
  OrganizationSnapshot, DelegationSettings, DepartmentDecision,
  OrganizationStaffingReceipt,
  PreviewModelHandoffInput,
  PublishedKnowledgeDetail,
  PublishedKnowledgePage,
  PublishedKnowledgeSummary,
  PublishPositionBriefInput,
  PublishPositionBriefResult,
  PublishRoleKindInput,
  RecordHumanVerificationInput,
  RenameOrganizationInput,
  RequestModelSwitchInput,
  RequestModelSwitchResult,
  RequestOptions,
  RestoreModelCutoverInput,
  RevokeCleanupRoleInput,
  RouterHandoffPreview,
  RouterHandoffResult,
  SendChiefMessageInput,
  SendChiefMessageResponse,
  SetInitialEmployeeModelInput,
  SetInitialEmployeeModelResult,
  StageModelCutoverInput,
  StaffingOptions,
  SubmitAuthorizedCleanupActionInput,
  SubmitModelHandoffInput,
  TaskDetailResponse,
  HumanTaskReviewInput,
  HumanTaskReviewReceipt,
  TaskTreeFilter,
  TaskTreeItem,
  TenantEventHandlers,
  TenantEventSubscription,
  TransferEmployeePositionInput,
  TransferEmployeePositionResult,
  TransferExecutorInput,
  TransferExecutorResult,
  UnitHandoff,
  UpdatePositionAppsInput,
  UpdatePositionAppsResult,
  DiscoverModelsInput,
  DiscoverModelsResponse,
  UpsertModelProfileInput,
  UpsertModelProfileResponse,
  ValidateModelCutoverInput,
  ValidateModelCutoverResult,
  WatchdogReportsQuery,
  WatchdogReportsResponse,
} from '../contracts/api';
import { isValidInvalidationEvent, TenantStreamTracker } from './sse-manager';
import { getActiveLocale, tNs } from '../i18n';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly messageKey?: string;
  readonly messageParams?: Record<string, string | number>;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(status: number, detail: ApiErrorDetail) {
    super(detail.message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = detail.code;
    this.messageKey = detail.messageKey;
    this.messageParams = detail.messageParams;
    this.retryable = Boolean(detail.retryable);
    this.details = detail.details;
  }
}

function receiptId(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim());
}

function confirmedModelCutover(
  result: ModelCutoverResult, status: ModelCutoverResult['status'], expectedControlRevision: number, target?: string,
): ModelCutoverResult {
  if (!receiptId(result?.agentId) || !receiptId(result.modelProfileId) || result.status !== status ||
      (target !== undefined && result.modelProfileId !== target) ||
      !Number.isSafeInteger(result.controlRevision) || result.controlRevision !== expectedControlRevision + 1) {
    throw new ApiClientError(502, {
      code: 'INTERNAL_ERROR',
      message: tNs('errors', 'client.modelCutoverUnconfirmed'),
      messageKey: 'client.modelCutoverUnconfirmed',
      retryable: true,
    });
  }
  const { agentId, modelProfileId, controlRevision } = result;
  return { agentId, modelProfileId, controlRevision, status };
}

function knowledgeRoute(tenantId: string, knowledgeId?: string): string {
  const root = `/tenants/${encodeURIComponent(tenantId)}/organization/published-knowledge`;
  return knowledgeId === undefined ? root : `${root}/${encodeURIComponent(knowledgeId)}`;
}

function organizationRoute(tenantId: string): string {
  return `/tenants/${encodeURIComponent(tenantId)}/organization`;
}

function requireEquipmentReceipt(receipt: UpdatePositionAppsResult, positionId: string,
  expectedRevision: number, selected: readonly string[], actual: unknown): void {
  const expected = [...new Set(selected)].sort();
  if (receipt?.positionId !== positionId || !receiptId(receipt.unitId) || receipt.revision !== expectedRevision + 1 ||
      !Array.isArray(actual) || !actual.every(receiptId) || actual.length !== expected.length ||
      ![...actual].sort().every((item, index) => item === expected[index])) {
    throw new ApiClientError(502, {
      code: 'INTERNAL_ERROR',
      message: tNs('errors', 'client.equipmentUnverified'),
      messageKey: 'client.equipmentUnverified',
      retryable: true,
    });
  }
}

function routerHandoffRoute(tenantId: string, taskId: string): string {
  return '/tenants/' + encodeURIComponent(tenantId) + '/organization/router-handoffs/' + encodeURIComponent(taskId);
}

function positiveVersion(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function validKnowledgeSummary(item: PublishedKnowledgeSummary): boolean {
  return receiptId(item?.knowledgeId) && receiptId(item.title) && receiptId(item.departmentId) &&
    positiveVersion(item.publishedVersion) && (item.audience === 'department' || item.audience === 'company');
}

function unreadableKnowledge(): ApiClientError {
  return new ApiClientError(502, {
    code: 'INTERNAL_ERROR',
    message: tNs('errors', 'client.knowledgeUnreadable'),
    messageKey: 'client.knowledgeUnreadable',
  });
}

function unconfirmedAddition() {
  return new ApiClientError(502, {
    code: 'INTERNAL_ERROR',
    message: tNs('errors', 'client.additionUnconfirmed'),
    messageKey: 'client.additionUnconfirmed',
    retryable: true,
  });
}

function modelHandoffRoute(tenantId: string, employeeId: string): string {
  return '/tenants/' + encodeURIComponent(tenantId) + '/organization/employees/' +
    encodeURIComponent(employeeId) + '/model-cutover/handoff';
}

function selectedHandoffExcerpts(
  { operationKey, expectedControlRevision, modelProfileId, expectedProfileRevision, task, evidence }: PreviewModelHandoffInput,
): PreviewModelHandoffInput {
  const pick = ({ taskId, revision, reqVersion, excerpt }: ModelHandoffExcerpt) => ({ taskId, revision, reqVersion, excerpt });
  return { operationKey, expectedControlRevision, modelProfileId, expectedProfileRevision,
    task: pick(task), ...(evidence && { evidence: pick(evidence) }) };
}

function unreadableHandoff(messageKey: string): ApiClientError {
  return new ApiClientError(502, {
    code: 'INTERNAL_ERROR',
    message: tNs('errors', messageKey),
    messageKey,
  });
}

export function createOperationKey(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      sp.set(k, String(v));
    }
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

function assertLoopbackBaseUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  const parsed = new URL(normalized);
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1') {
    throw new Error(tNs('errors', 'client.loopbackOnly', { baseUrl }));
  }
  return normalized;
}

export class LocalHumanApiClient implements HumanApiClient {
  readonly mode = 'local-api' as const;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string, fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis)) {
    this.baseUrl = assertLoopbackBaseUrl(baseUrl);
    this.fetchImpl = fetchImpl;
  }

  private async requestJson<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    opts?: RequestOptions,
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Accept-Language': getActiveLocale(),
    };
    if (body !== undefined && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
        signal: opts?.signal,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw error;
      }
      throw new ApiClientError(0, {
        code: 'HOST_UNAVAILABLE',
        message: tNs('errors', 'codes.HOST_UNAVAILABLE'),
        messageKey: 'codes.HOST_UNAVAILABLE',
        retryable: true,
      });
    }

    const contentType = response.headers.get('content-type') ?? '';
    let parsed: unknown = null;
    if (contentType.includes('application/json')) {
      try {
        parsed = await response.json();
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      const apiErr = (parsed as ApiErrorResponse | null)?.error;
      throw new ApiClientError(
        response.status,
        apiErr ?? {
          code: response.status === 503 ? 'HOST_UNAVAILABLE' : 'INTERNAL_ERROR',
          message: tNs('errors', 'client.httpFailed', { status: response.status }),
          messageKey: 'client.httpFailed',
          messageParams: { status: response.status },
          retryable: response.status >= 500,
        },
      );
    }

    return parsed as T;
  }

  getChannel(tenant:string,platform:MessagePlatform):Promise<ChannelStatus> {
    return this.requestJson('GET','/tenants/'+encodeURIComponent(tenant)+'/'+platform);
  }
  changeChannel(tenant:string,platform:MessagePlatform,input:ChannelChange):Promise<ChannelStatus & {code?:string}> {
    return this.requestJson('POST','/tenants/'+encodeURIComponent(tenant)+'/'+platform,{...input,operationKey:createOperationKey()});
  }
  getFeishu(tenant:string) { return this.getChannel(tenant,'feishu'); }
  changeFeishu(tenant:string,input:ChannelChange) { return this.changeChannel(tenant,'feishu',input); }
  getWebSettings(): Promise<import('../contracts/api').WebSettings> {
    return this.requestJson('GET','/system/web-settings');
  }
  updateWebSettings(input:import('../contracts/api').WebInput): Promise<import('../contracts/api').WebSettings> {
    return this.requestJson('POST','/system/web-settings',{...input,operationKey:createOperationKey()});
  }
  getRuntimeSettings(): Promise<import('../contracts/api').RuntimeSettingsSnapshot> {
    return this.requestJson('GET', '/system/runtime-settings');
  }
  saveRuntimeSettings(input: import('../contracts/api').SaveRuntimeSettingsInput): Promise<import('../contracts/api').RuntimeSettingsSnapshot> {
    return this.requestJson('POST', '/system/runtime-settings', { ...input, operationKey: input.operationKey ?? createOperationKey() });
  }
  getBootstrapStatus(opts?: RequestOptions): Promise<BootstrapStatusResponse> {
    return this.requestJson('GET', '/system/bootstrap-status', undefined, opts);
  }

  getCatalogModels(routeId: string, opts?: RequestOptions): Promise<{models: CatalogModel[]}> {
    return this.requestJson('GET', '/system/model-catalog/' + encodeURIComponent(routeId), undefined, opts);
  }

  discoverModels(input: DiscoverModelsInput, opts?: RequestOptions): Promise<DiscoverModelsResponse> {
    return this.requestJson('POST', '/system/model-profiles/discover', input, opts);
  }

  upsertModelProfile(
    input: UpsertModelProfileInput,
    opts?: RequestOptions,
  ): Promise<UpsertModelProfileResponse> {
    return this.requestJson('POST', '/system/model-profiles', input, opts);
  }

  deleteModelProfile(
    input: import('../contracts/api').DeleteModelProfileInput,
    opts?: RequestOptions,
  ): Promise<import('../contracts/api').DeleteModelProfileResponse> {
    return this.requestJson(
      'POST',
      `/system/model-profiles/${encodeURIComponent(input.profileId)}/delete`,
      { operationKey: input.operationKey },
      opts,
    );
  }

  async createCompany(
    input: CreateCompanyInput,
    opts?: RequestOptions,
  ): Promise<CompanyProvisioningResult> {
    const capabilities = await this.getBootstrapStatus(opts);
    if (Object.keys(input.roleModelProfileIds ?? {}).length > 0 &&
      capabilities.supportsRoleModelProfileIds !== true) {
      throw new ApiClientError(409, {
        code: 'PROVISIONING_CONFLICT',
        message: tNs('errors', 'client.splitModelUnsupported'),
        messageKey: 'client.splitModelUnsupported',
        retryable: false,
      });
    }
    if (!capabilities.supportsV20Organization) {
      return this.requestJson('POST', '/companies', input, opts);
    }
    const { employeeNames, roleModelProfileIds, departmentName, ...company } = input;
    return this.requestJson('POST', '/companies', {
      ...company,
      employeeNames: {
        companyHead: employeeNames.chief,
        orgDesignHead: employeeNames.router,
        generalExecutor: employeeNames.executor,
      },
      ...(departmentName && { unitNames: { rapidResponse: departmentName } }),
      ...(roleModelProfileIds && { roleModelProfileIds: {
        companyHead: roleModelProfileIds.chief,
        orgDesignHead: roleModelProfileIds.router,
        generalExecutor: roleModelProfileIds.executor,
      } }),
    }, opts);
  }

  getCompanyProvisioning(
    operationKey: string,
    opts?: RequestOptions,
  ): Promise<CompanyProvisioningResult> {
    return this.requestJson(
      'GET',
      `/companies/provisioning/${encodeURIComponent(operationKey)}`,
      undefined,
      opts,
    );
  }

  getCompanyOverview(
    tenantId: string,
    opts?: RequestOptions,
  ): Promise<CompanyOverviewResponse> {
    return this.requestJson(
      'GET',
      `/tenants/${encodeURIComponent(tenantId)}/overview`,
      undefined,
      opts,
    );
  }

  listChiefMessages(
    tenantId: string,
    query?: ChiefMessagesQuery,
    opts?: RequestOptions,
  ): Promise<CursorPage<ChiefMessageItem>> {
    const qs = buildQuery({
      cursor: query?.cursor,
      limit: query?.limit,
      direction: query?.direction,
    });
    return this.requestJson(
      'GET',
      `/tenants/${encodeURIComponent(tenantId)}/chief/messages${qs}`,
      undefined,
      opts,
    );
  }

  sendChiefMessage(
    tenantId: string,
    input: SendChiefMessageInput,
    opts?: RequestOptions,
  ): Promise<SendChiefMessageResponse> {
    let body: SendChiefMessageInput | FormData = input;
    if (input.files?.length) {
      const {files, ...message} = input;
      const form = new FormData();
      form.append('message', JSON.stringify({...message, names: files.map(file => file.name)}));
      for (const file of files) form.append('file', file, 'upload');
      body = form;
    }
    return this.requestJson(
      'POST',
      `/tenants/${encodeURIComponent(tenantId)}/chief/messages`,
      body,
      opts,
    );
  }

  listAuditConversations(
    tenantId: string,
    query?: AuditConversationsQuery,
    opts?: RequestOptions,
  ): Promise<CursorPage<AuditConversationSummary>> {
    const qs = buildQuery({
      cursor: query?.cursor,
      limit: query?.limit,
      query: query?.query,
    });
    return this.requestJson(
      'GET',
      `/tenants/${encodeURIComponent(tenantId)}/conversations${qs}`,
      undefined,
      opts,
    );
  }

  readAuditMessages(
    tenantId: string,
    conversationId: string,
    window?: AuditMessagesWindowQuery,
    opts?: RequestOptions,
  ): Promise<AuditMessagesWindowResponse> {
    const qs = buildQuery({
      cursor: window?.cursor,
      direction: window?.direction,
      limit: window?.limit,
      aroundMessageId: window?.aroundMessageId,
    });
    return this.requestJson(
      'GET',
      `/tenants/${encodeURIComponent(tenantId)}/conversations/${encodeURIComponent(conversationId)}/audit-messages${qs}`,
      undefined,
      opts,
    );
  }

  listTaskTree(
    tenantId: string,
    filter?: TaskTreeFilter,
    opts?: RequestOptions,
  ): Promise<CursorPage<TaskTreeItem>> {
    const qs = buildQuery({
      status: filter?.status,
      cleanupStatus: filter?.cleanupStatus,
      departmentId: filter?.departmentId,
      assigneeId: filter?.assigneeId,
      rootOnly: filter?.rootOnly,
      cursor: filter?.cursor,
      limit: filter?.limit,
    });
    return this.requestJson(
      'GET',
      `/tenants/${encodeURIComponent(tenantId)}/tasks${qs}`,
      undefined,
      opts,
    );
  }

  getTaskDetail(
    tenantId: string,
    taskId: string,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse> {
    return this.requestJson(
      'GET',
      `/tenants/${encodeURIComponent(tenantId)}/tasks/${encodeURIComponent(taskId)}`,
      undefined,
      opts,
    );
  }

  reviewHumanTask(
    tenantId: string,
    taskId: string,
    input: HumanTaskReviewInput,
    opts?: RequestOptions,
  ): Promise<HumanTaskReviewReceipt> {
    return this.requestJson(
      'POST',
      `/tenants/${encodeURIComponent(tenantId)}/tasks/${encodeURIComponent(taskId)}/review`,
      input,
      opts,
    );
  }

  grantCleanupRole(
    tenantId: string,
    taskId: string,
    input: GrantCleanupRoleInput,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse> {
    return this.requestJson(
      'POST',
      `/tenants/${encodeURIComponent(tenantId)}/tasks/${encodeURIComponent(taskId)}/cleanup-grants`,
      input,
      opts,
    );
  }

  revokeCleanupRole(
    tenantId: string,
    taskId: string,
    grantId: string,
    input: RevokeCleanupRoleInput,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse> {
    return this.requestJson(
      'POST',
      `/tenants/${encodeURIComponent(tenantId)}/tasks/${encodeURIComponent(taskId)}/cleanup-grants/${encodeURIComponent(grantId)}/revoke`,
      input,
      opts,
    );
  }

  recordHumanVerification(
    tenantId: string,
    taskId: string,
    input: RecordHumanVerificationInput,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse> {
    return this.requestJson(
      'POST',
      `/tenants/${encodeURIComponent(tenantId)}/tasks/${encodeURIComponent(taskId)}/human-verifications`,
      input,
      opts,
    );
  }

  submitAuthorizedCleanupAction(
    tenantId: string,
    taskId: string,
    input: SubmitAuthorizedCleanupActionInput,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse> {
    return this.requestJson(
      'POST',
      `/tenants/${encodeURIComponent(tenantId)}/tasks/${encodeURIComponent(taskId)}/cleanup-actions`,
      input,
      opts,
    );
  }

  getOrganization(
    tenantId: string,
    opts?: RequestOptions,
  ): Promise<OrganizationSnapshot> {
    return this.requestJson(
      'GET',
      organizationRoute(tenantId),
      undefined,
      opts,
    );
  }

  async listOwnerPublishedKnowledge(
    tenantId: string,
    query?: { limit?: number; cursor?: string },
    opts?: RequestOptions,
  ): Promise<PublishedKnowledgePage> {
    const result = await this.requestJson<PublishedKnowledgePage>(
      'GET', knowledgeRoute(tenantId) + buildQuery({ ...query }), undefined, opts);
    if (!Array.isArray(result?.items) || !result.items.every(validKnowledgeSummary) ||
        !(result.nextCursor === null || receiptId(result.nextCursor))) throw unreadableKnowledge();
    return result;
  }

  async readOwnerPublishedKnowledge(tenantId: string, knowledgeId: string, opts?: RequestOptions): Promise<PublishedKnowledgeDetail> {
    const result = await this.requestJson<PublishedKnowledgeDetail>('GET', knowledgeRoute(tenantId, knowledgeId), undefined, opts);
    if (!validKnowledgeSummary(result) || result.knowledgeId !== knowledgeId || !positiveVersion(result.revision) ||
        typeof result.body !== 'string' || !receiptId(result.publishedAt) || !Array.isArray(result.sourceTasks) ||
        !result.sourceTasks.every(source => source?.entity_type === 'task' && receiptId(source.id))) throw unreadableKnowledge();
    return result;
  }

  async publishCompanyKnowledge(
    tenantId: string,
    knowledgeId: string,
    { operationKey, expectedRevision, publishedVersion }: CompanyKnowledgeReleaseInput,
    opts?: RequestOptions,
  ): Promise<CompanyKnowledgeReleaseResult> {
    const receipt = await this.requestJson<CompanyKnowledgeReleaseResult>('POST', knowledgeRoute(tenantId, knowledgeId) + '/company-release',
      { operationKey, expectedRevision, publishedVersion }, opts);
    if (receipt?.knowledgeId !== knowledgeId || receipt.publishedVersion !== publishedVersion ||
        receipt.audience !== 'company' || !positiveVersion(receipt.revision) ||
        ![expectedRevision, expectedRevision + 1].includes(receipt.revision)) {
      throw new ApiClientError(502, {
        code: 'INTERNAL_ERROR',
        message: tNs('errors', 'client.publishUnconfirmed'),
        messageKey: 'client.publishUnconfirmed',
        retryable: true,
      });
    }
    return receipt;
  }

  editCompany(
    tenantId: string,
    input: EditCompanyInput,
    opts?: RequestOptions,
  ): Promise<CompanySummary> {
    return this.requestJson('POST', `/tenants/${encodeURIComponent(tenantId)}/organization/company`, input, opts);
  }

  editOrganizationText(
    tenantId: string,
    input: EditOrganizationTextInput,
    opts?: RequestOptions,
  ): Promise<{ revision: number }> {
    return this.requestJson('POST', `/tenants/${encodeURIComponent(tenantId)}/organization/text`, input, opts);
  }

  async renameOrganization(
    tenantId: string,
    { operationKey, expectedRevision, target, name }: RenameOrganizationInput,
    opts?: RequestOptions,
  ): Promise<{ revision: number }> {
    const result = await this.requestJson<{ revision: number }>('POST',
      `/tenants/${encodeURIComponent(tenantId)}/organization/names`,
      { operationKey, expectedRevision, target: { entity_type: target.entity_type, id: target.id }, name }, opts);
    if (!Number.isSafeInteger(result?.revision) || result.revision < 1) {
      throw new ApiClientError(502, {
        code: 'INTERNAL_ERROR',
        message: tNs('errors', 'client.saveUnconfirmed'),
        messageKey: 'client.saveUnconfirmed',
        retryable: true,
      });
    }
    return { revision: result.revision };
  }

  readUnitCharter(tenantId: string, unitId: string, opts?: RequestOptions): Promise<UnitCharterDetail> {
    return this.requestJson('GET', `/tenants/${encodeURIComponent(tenantId)}/organization/units/${encodeURIComponent(unitId)}/charter`, undefined, opts);
  }

  changeUnitCharter(tenantId: string, unitId: string, action: UnitCharterAction, opts?: RequestOptions): Promise<UnitCharterReceipt> {
    return this.requestJson('POST', `/tenants/${encodeURIComponent(tenantId)}/organization/units/${encodeURIComponent(unitId)}/charter`, action, opts);
  }

  configureStaffingPolicy(tenantId: string, settings: DelegationSettings, operationKey: string, opts?: RequestOptions) {
    return this.requestJson('POST', `${organizationRoute(tenantId)}/employees/${encodeURIComponent(settings.employeeId)}/staffing-authorization`,
      { operationKey, expectedControlRevision: settings.controlRevision, policy: settings.policy }, opts);
  }

  async executeDepartmentDecision(tenantId: string, approval: DepartmentDecision, operationKey: string, opts?: RequestOptions) {
    const receipt = await this.requestJson<{ operationId: string; state: 'ready' | 'reserved' | 'failed' }>(
      'POST', `${organizationRoute(tenantId)}/departments`, { operationKey, mode: 'owner_delegate', approval }, opts);
    if (!receiptId(receipt?.operationId) || !['ready', 'reserved', 'failed'].includes(receipt.state)) throw unconfirmedAddition();
    return receipt.state;
  }

  async createOrganizationUnit(tenantId: string, input: CreateOrganizationUnitInput, opts?: RequestOptions): Promise<OrganizationStaffingReceipt> {
    const receipt = await this.requestJson<OrganizationStaffingReceipt>('POST', `${organizationRoute(tenantId)}/departments`, input, opts);
    if (![receipt?.unitId, receipt?.positionId, receipt?.employeeId, receipt?.agentId].every(receiptId)) throw unconfirmedAddition();
    return receipt;
  }

  async addOrganizationEmployee(tenantId: string, input: AddOrganizationEmployeeInput, opts?: RequestOptions): Promise<OrganizationStaffingReceipt> {
    const receipt = await this.requestJson<OrganizationStaffingReceipt>('POST', `${organizationRoute(tenantId)}/employees`, input, opts);
    if (![receipt?.unitId, receipt?.positionId, receipt?.employeeId, receipt?.agentId].every(receiptId) ||
        ('positionId' in input ? receipt.positionId !== input.positionId : receipt.unitId !== input.unitId)) throw unconfirmedAddition();
    return receipt;
  }

  createRoleKind(tenantId: string, input: CreateRoleKindInput, opts?: RequestOptions): Promise<OrganizationRoleKind> {
    return this.requestJson('POST', `${organizationRoute(tenantId)}/role-kinds`, input, opts);
  }

  publishRoleKindVersion(tenantId: string, roleKindId: string, input: PublishRoleKindInput, opts?: RequestOptions): Promise<OrganizationRoleKind> {
    return this.requestJson('POST', `${organizationRoute(tenantId)}/role-kinds/${encodeURIComponent(roleKindId)}`, input, opts);
  }

  deactivateRoleKind(tenantId: string, roleKindId: string, input: DeactivateRoleKindInput, opts?: RequestOptions): Promise<DeactivateRoleKindResult> {
    return this.requestJson('POST', `${organizationRoute(tenantId)}/role-kinds/${encodeURIComponent(roleKindId)}/deactivate`, input, opts);
  }

  changePositionRoleKind(tenantId: string, positionId: string, input: ChangePositionRoleKindInput, opts?: RequestOptions): Promise<ChangePositionRoleKindResult> {
    return this.requestJson('POST', `${organizationRoute(tenantId)}/positions/${encodeURIComponent(positionId)}/role-kind`, input, opts);
  }

  publishPositionBrief(tenantId: string, positionId: string, input: PublishPositionBriefInput, opts?: RequestOptions): Promise<PublishPositionBriefResult> {
    return this.requestJson('POST', `${organizationRoute(tenantId)}/positions/${encodeURIComponent(positionId)}/brief`, input, opts);
  }

  async updatePositionApps(tenantId: string, positionId: string, { operationKey, expectedRevision, apps }: UpdatePositionAppsInput,
    opts?: RequestOptions): Promise<UpdatePositionAppsResult> {
    const receipt = await this.requestJson<UpdatePositionAppsResult>('POST',
      `${organizationRoute(tenantId)}/positions/${encodeURIComponent(positionId)}/apps`, { operationKey, expectedRevision, apps }, opts);
    requireEquipmentReceipt(receipt, positionId, expectedRevision, apps, receipt?.apps);
    return receipt;
  }

  transferEmployeePosition(
    tenantId: string, employeeId: string, input: TransferEmployeePositionInput, opts?: RequestOptions,
  ): Promise<TransferEmployeePositionResult> {
    return this.requestJson('POST', `${organizationRoute(tenantId)}/employees/${encodeURIComponent(employeeId)}/position-transfer`, input, opts);
  }

  listUnitHandoffs(tenantId: string, unitId?: string, opts?: RequestOptions): Promise<UnitHandoff[]> {
    return this.requestJson('GET', `${organizationRoute(tenantId)}/unit-handoffs` + buildQuery({ unitId }), undefined, opts);
  }

  readUnitHandoff(tenantId: string, handoffId: string, opts?: RequestOptions): Promise<UnitHandoff> {
    return this.requestJson('GET', `${organizationRoute(tenantId)}/unit-handoffs/${encodeURIComponent(handoffId)}`, undefined, opts);
  }

  initiateUnitHandoff(tenantId: string, input: InitiateUnitHandoffInput, opts?: RequestOptions): Promise<UnitHandoff> {
    return this.requestJson('POST', `${organizationRoute(tenantId)}/unit-handoffs`, input, opts);
  }

  applyUnitHandoff(tenantId: string, handoffId: string, input: ApplyUnitHandoffInput, opts?: RequestOptions): Promise<UnitHandoff> {
    return this.requestJson('POST', `${organizationRoute(tenantId)}/unit-handoffs/${encodeURIComponent(handoffId)}/apply`, input, opts);
  }

  cancelUnitHandoff(tenantId: string, handoffId: string, input: CancelUnitHandoffInput, opts?: RequestOptions): Promise<UnitHandoff> {
    return this.requestJson('POST', `${organizationRoute(tenantId)}/unit-handoffs/${encodeURIComponent(handoffId)}/cancel`, input, opts);
  }

  async listAppRequests(tenantId: string, query?: ListAppRequestsQuery, opts?: RequestOptions): Promise<AppRequest[]> {
    const rows = await this.requestJson<AppRequest[]>('GET', `${organizationRoute(tenantId)}/app-requests` + buildQuery({ ...query }), undefined, opts);
    if (!Array.isArray(rows) || !rows.every(row => receiptId(row?.requestId) && receiptId(row.employeeId) && positiveVersion(row.revision))) {
      throw new ApiClientError(502, {
        code: 'INTERNAL_ERROR',
        message: tNs('errors', 'client.approvalListUnverified'),
        messageKey: 'client.approvalListUnverified',
        retryable: true,
      });
    }
    return rows;
  }

  async decideAppRequest(tenantId: string, requestId: string, { operationKey, expectedRevision, decision, reason }: DecideAppRequestInput,
    opts?: RequestOptions): Promise<AppRequest> {
    const receipt = await this.requestJson<AppRequest>('POST',
      `${organizationRoute(tenantId)}/app-requests/${encodeURIComponent(requestId)}/decision`, { operationKey, expectedRevision, decision, reason }, opts);
    const expected = decision === 'approve' ? 'approved' : 'rejected';
    if (receipt?.requestId !== requestId || receipt.state !== expected ||
        receipt.revision !== expectedRevision + 1 || receipt.decidedByKind !== 'human') {
      throw new ApiClientError(502, {
        code: 'INTERNAL_ERROR',
        message: tNs('errors', 'client.approvalResultUnverified'),
        messageKey: 'client.approvalResultUnverified',
        retryable: true,
      });
    }
    return receipt;
  }

  private async requireStaffingOptions(tenantId: string, { positionBrief, memoryEnabled }: StaffingOptions, opts?: RequestOptions) {
    const org = await this.getOrganization(tenantId, opts).catch(() => undefined);
    opts?.signal?.throwIfAborted();
    if (org?.tenant?.tenantId !== tenantId || org.tenant.status !== 'active' ||
        positionBrief !== undefined && org.supportsStaffingPositionBrief !== true ||
        memoryEnabled !== undefined && org.supportsStaffingMemoryOptOut !== true) {
      throw new ApiClientError(409, {
        code: 'PROVISIONING_CONFLICT',
        message: tNs('errors', 'client.staffingOptionsUnconfirmed'),
        messageKey: 'client.staffingOptionsUnconfirmed',
      });
    }
  }

  async addExecutor(
    tenantId: string,
    { operationKey, departmentId, name, modelProfileId, positionBrief, memoryEnabled }: AddExecutorInput,
    opts?: RequestOptions,
  ): Promise<AddExecutorResult> {
    if (positionBrief !== undefined || memoryEnabled !== undefined) await this.requireStaffingOptions(tenantId, { positionBrief, memoryEnabled }, opts);
    const receipt = await this.requestJson<AddExecutorResult>('POST',
      `/tenants/${encodeURIComponent(tenantId)}/organization/employees`,
      { operationKey, departmentId, name, modelProfileId, positionBrief, memoryEnabled }, opts);
    if (!receiptId(receipt?.employeeId) || !receiptId(receipt?.agentId)) throw unconfirmedAddition();
    return { employeeId: receipt.employeeId, agentId: receipt.agentId };
  }

  async createDepartment(
    tenantId: string,
    { operationKey, name, routerName, modelProfileId, positionBrief, memoryEnabled }: CreateDepartmentInput,
    opts?: RequestOptions,
  ): Promise<CreateDepartmentResult> {
    if (positionBrief !== undefined || memoryEnabled !== undefined) await this.requireStaffingOptions(tenantId, { positionBrief, memoryEnabled }, opts);
    const receipt = await this.requestJson<CreateDepartmentResult>('POST',
      `/tenants/${encodeURIComponent(tenantId)}/organization/departments`,
      { operationKey, name, routerName, modelProfileId, positionBrief, memoryEnabled }, opts);
    if (!receiptId(receipt?.departmentId) || !receiptId(receipt?.employeeId) || !receiptId(receipt?.agentId)) {
      throw unconfirmedAddition();
    }
    const { departmentId, employeeId, agentId } = receipt;
    return { departmentId, employeeId, agentId };
  }

  async transferExecutor(
    tenantId: string,
    employeeId: string,
    { operationKey, departmentId, expectedRevision, planTaskId, expectedPlanRevision }: TransferExecutorInput,
    opts?: RequestOptions,
  ): Promise<TransferExecutorResult> {
    const receipt = await this.requestJson<TransferExecutorResult>('POST',
      `/tenants/${encodeURIComponent(tenantId)}/organization/employees/${encodeURIComponent(employeeId)}/department-transfer`,
      { operationKey, departmentId, expectedRevision, planTaskId, expectedPlanRevision }, opts);
    if (receipt?.employeeId !== employeeId || receipt.departmentId !== departmentId || !Number.isSafeInteger(receipt.revision) ||
        receipt.revision !== expectedRevision + 1) {
      throw new ApiClientError(502, {
        code: 'INTERNAL_ERROR',
        message: tNs('errors', 'client.transferUnconfirmed'),
        messageKey: 'client.transferUnconfirmed',
        retryable: true,
      });
    }
    return receipt;
  }

  async readRouterHandoff(tenantId: string, taskId: string, opts?: RequestOptions): Promise<RouterHandoffPreview> {
    const preview = await this.requestJson<RouterHandoffPreview>('GET', routerHandoffRoute(tenantId, taskId), undefined, opts);
    if (preview?.taskId !== taskId || ![preview.departmentId, preview.submissionId, preview.outgoingEmployeeId,
        preview.incomingEmployeeId, preview.body].every(receiptId) || preview.outgoingEmployeeId === preview.incomingEmployeeId ||
        ![preview.taskRevision, preview.documentVersion, preview.outgoingRevision, preview.incomingRevision].every(positiveVersion)) {
      throw new ApiClientError(502, {
        code: 'INTERNAL_ERROR',
        message: tNs('errors', 'client.handoffDocUnreadable'),
        messageKey: 'client.handoffDocUnreadable',
      });
    }
    const { departmentId, taskRevision, submissionId, documentVersion, body, outgoingEmployeeId, outgoingRevision,
      incomingEmployeeId, incomingRevision } = preview;
    return { departmentId, taskId, taskRevision, submissionId, documentVersion, body, outgoingEmployeeId, outgoingRevision,
      incomingEmployeeId, incomingRevision };
  }

  async confirmRouterHandoff(
    tenantId: string, taskId: string,
    { operationKey, departmentId, taskRevision, submissionId, documentVersion, outgoingEmployeeId, outgoingRevision,
      incomingEmployeeId, incomingRevision }: ConfirmRouterHandoffInput,
    opts?: RequestOptions,
  ): Promise<RouterHandoffResult> {
    const result = await this.requestJson<RouterHandoffResult>('POST', routerHandoffRoute(tenantId, taskId),
      { operationKey, departmentId, taskRevision, submissionId, documentVersion, outgoingEmployeeId, outgoingRevision,
        incomingEmployeeId, incomingRevision }, opts);
    if (result?.taskId !== taskId || result.departmentId !== departmentId || result.taskRevision !== taskRevision ||
        result.submissionId !== submissionId || result.documentVersion !== documentVersion ||
        result.outgoingEmployeeId !== outgoingEmployeeId || result.incomingEmployeeId !== incomingEmployeeId ||
        !positiveVersion(result.outgoingRevision) || !positiveVersion(result.incomingRevision) ||
        result.outgoingRevision !== outgoingRevision + 1 || result.incomingRevision !== incomingRevision + 1) {
      throw new ApiClientError(502, {
        code: 'INTERNAL_ERROR',
        message: tNs('errors', 'client.routerHandoffUnconfirmed'),
        messageKey: 'client.routerHandoffUnconfirmed',
        retryable: true,
      });
    }
    return { departmentId, taskId, taskRevision, submissionId, documentVersion, outgoingEmployeeId,
      outgoingRevision: result.outgoingRevision, incomingEmployeeId, incomingRevision: result.incomingRevision };
  }

  getEmployeeInspector(
    tenantId: string,
    employeeId: string,
    opts?: RequestOptions,
  ): Promise<EmployeeInspectorResponse> {
    return this.requestJson(
      'GET',
      `/tenants/${encodeURIComponent(tenantId)}/organization/employees/${encodeURIComponent(employeeId)}`,
      undefined,
      opts,
    );
  }

  listEmployeeActivities(
    tenantId: string,
    employeeId: string,
    query?: import('../contracts/api').EmployeeActivitiesQuery,
    opts?: RequestOptions,
  ): Promise<import('../contracts/api').EmployeeActivitiesResponse> {
    const qs = buildQuery({
      cursor: query?.cursor,
      limit: query?.limit,
    });
    return this.requestJson(
      'GET',
      `/tenants/${encodeURIComponent(tenantId)}/organization/employees/${encodeURIComponent(employeeId)}/activities${qs}`,
      undefined,
      opts,
    );
  }

  getEmployeeSchedule(
    tenantId: string,
    employeeId: string,
    opts?: RequestOptions,
  ): Promise<import('../contracts/api').EmployeeScheduleResponse> {
    return this.requestJson(
      'GET',
      `/tenants/${encodeURIComponent(tenantId)}/organization/employees/${encodeURIComponent(employeeId)}/schedule`,
      undefined,
      opts,
    );
  }

  async editPositionBrief(
    tenantId: string, employeeId: string,
    { operationKey, expectedRevision, positionBrief }: EditPositionBriefInput, opts?: RequestOptions,
  ): Promise<EditPositionBriefResult> {
    const result = await this.requestJson<EditPositionBriefResult>('POST',
      `/tenants/${encodeURIComponent(tenantId)}/organization/employees/${encodeURIComponent(employeeId)}/position-brief`,
      { operationKey, expectedRevision, positionBrief }, opts);
    if (result?.employeeId !== employeeId || !Number.isSafeInteger(result.revision) || result.revision < 1 ||
        (result.revision !== expectedRevision && result.revision !== expectedRevision + 1)) {
      throw new ApiClientError(502, {
        code: 'INTERNAL_ERROR',
        message: tNs('errors', 'client.positionBriefUnconfirmed'),
        messageKey: 'client.positionBriefUnconfirmed',
        retryable: true,
      });
    }
    return { employeeId, revision: result.revision };
  }

  async setInitialEmployeeModel(
    tenantId: string,
    employeeId: string,
    { operationKey, expectedControlRevision, modelProfileId, expectedProfileRevision }: SetInitialEmployeeModelInput,
    opts?: RequestOptions,
  ): Promise<SetInitialEmployeeModelResult> {
    const result = await this.requestJson<SetInitialEmployeeModelResult>('POST',
      `/tenants/${encodeURIComponent(tenantId)}/organization/employees/${encodeURIComponent(employeeId)}/initial-model`,
      { operationKey, expectedControlRevision, modelProfileId, expectedProfileRevision }, opts);
    if (!receiptId(result?.agentId) || result.modelProfileId !== modelProfileId ||
        !Number.isSafeInteger(result.controlRevision) || result.controlRevision < expectedControlRevision) {
      throw new ApiClientError(502, {
        code: 'INTERNAL_ERROR',
        message: tNs('errors', 'client.initialModelUnconfirmed'),
        messageKey: 'client.initialModelUnconfirmed',
        retryable: true,
      });
    }
    const { agentId, controlRevision } = result;
    return { agentId, modelProfileId, controlRevision };
  }

  async requestModelSwitch(
    tenantId: string, employeeId: string,
    { operationKey, expectedControlRevision, expectedSwitchRevision, currentProfileId, currentProfileRevision,
      modelProfileId, expectedProfileRevision, reasoningEffort }: RequestModelSwitchInput,
    opts?: RequestOptions,
  ): Promise<RequestModelSwitchResult> {
    const result = await this.requestJson<RequestModelSwitchResult>('POST',
      '/tenants/' + encodeURIComponent(tenantId) + '/organization/employees/' + encodeURIComponent(employeeId) + '/model-switch',
      { operationKey, expectedControlRevision, expectedSwitchRevision, currentProfileId, currentProfileRevision,
        modelProfileId, expectedProfileRevision, reasoningEffort }, opts);
    const status = modelProfileId === currentProfileId ? 'available' : 'pending';
    if (result?.status !== status || result.modelProfileId !== modelProfileId)
      throw new ApiClientError(502, {
        code: 'INTERNAL_ERROR',
        message: tNs('errors', 'client.modelSwitchUnconfirmed'),
        messageKey: 'client.modelSwitchUnconfirmed',
      });
    return { status, modelProfileId };
  }

  async stageModelCutover(
    tenantId: string, employeeId: string,
    { operationKey, expectedControlRevision, modelProfileId, expectedProfileRevision }: StageModelCutoverInput,
    opts?: RequestOptions,
  ): Promise<ModelCutoverResult> {
    const result = await this.requestJson<ModelCutoverResult>('POST',
      `/tenants/${encodeURIComponent(tenantId)}/organization/employees/${encodeURIComponent(employeeId)}/model-cutover`,
      { operationKey, expectedControlRevision, modelProfileId, expectedProfileRevision }, opts);
    return confirmedModelCutover(result, 'awaiting_source_approval', expectedControlRevision, modelProfileId);
  }

  async restoreModelCutover(
    tenantId: string, employeeId: string, { operationKey, expectedControlRevision }: RestoreModelCutoverInput,
    opts?: RequestOptions,
  ): Promise<ModelCutoverResult> {
    const result = await this.requestJson<ModelCutoverResult>('POST',
      `/tenants/${encodeURIComponent(tenantId)}/organization/employees/${encodeURIComponent(employeeId)}/model-cutover/restore`,
      { operationKey, expectedControlRevision }, opts);
    return confirmedModelCutover(result, 'restored', expectedControlRevision);
  }

  async validateModelCutover(
    tenantId: string, employeeId: string,
    { operationKey, expectedControlRevision, modelProfileId, expectedProfileRevision, content }: ValidateModelCutoverInput,
    opts?: RequestOptions,
  ): Promise<ValidateModelCutoverResult> {
    const result = await this.requestJson<ValidateModelCutoverResult>('POST',
      `/tenants/${encodeURIComponent(tenantId)}/organization/employees/${encodeURIComponent(employeeId)}/model-cutover/validate`,
      { operationKey, expectedControlRevision, modelProfileId, expectedProfileRevision, content }, opts);
    if (!receiptId(result?.agentId) || result.modelProfileId !== modelProfileId || result.status !== 'queued' ||
        !Number.isSafeInteger(result.controlRevision) || result.controlRevision !== expectedControlRevision) {
      throw new ApiClientError(502, {
        code: 'INTERNAL_ERROR',
        message: tNs('errors', 'client.validationUnconfirmed'),
        messageKey: 'client.validationUnconfirmed',
      });
    }
    const { agentId, controlRevision } = result;
    return { agentId, modelProfileId, controlRevision, status:'queued' };
  }

  async readModelHandoffSource(
    tenantId: string, employeeId: string, taskId: string, opts?: RequestOptions,
  ): Promise<ModelHandoffSource> {
    const source = await this.requestJson<ModelHandoffSource>('GET',
      modelHandoffRoute(tenantId, employeeId) + '/source/' + encodeURIComponent(taskId), undefined, opts);
    const validBrief = (entry: ModelHandoffSource['evidence'][number]) => receiptId(entry?.taskId) &&
      positiveVersion(entry.revision) && positiveVersion(entry.reqVersion) && typeof entry.brief === 'string';
    if (source?.taskId !== taskId || !validBrief(source) || !Array.isArray(source.evidence) ||
        !source.evidence.every(validBrief) || source.evidence.some(entry => entry.taskId === taskId) ||
        new Set(source.evidence.map(entry => entry.taskId)).size !== source.evidence.length) {
      throw unreadableHandoff('client.handoffSourceUnreadable');
    }
    return source;
  }

  async previewModelHandoff(
    tenantId: string, employeeId: string, input: PreviewModelHandoffInput, opts?: RequestOptions,
  ): Promise<ModelHandoffPreview> {
    const preview = await this.requestJson<ModelHandoffPreview>('POST',
      modelHandoffRoute(tenantId, employeeId) + '/preview', selectedHandoffExcerpts(input), opts);
    const target = preview?.target;
    const budget = preview?.budget;
    if (!receiptId(preview?.approval) || !receiptId(preview.system) || !receiptId(preview.content) ||
        target?.profileId !== input.modelProfileId || target.configurationRevision !== input.expectedProfileRevision ||
        target.providerId !== 'compatible' || !receiptId(target.modelId) || !receiptId(target.baseURL) ||
        !budget || ![budget.estimated, budget.inputLimit, budget.outputReserved, budget.contextWindow].every(positiveVersion) ||
        budget.estimated > budget.inputLimit || budget.inputLimit > budget.contextWindow - budget.outputReserved) {
      throw unreadableHandoff('client.handoffPreviewUnreadable');
    }
    return preview;
  }

  async submitModelHandoff(
    tenantId: string, employeeId: string, input: SubmitModelHandoffInput, opts?: RequestOptions,
  ): Promise<ValidateModelCutoverResult> {
    const result = await this.requestJson<ValidateModelCutoverResult>('POST', modelHandoffRoute(tenantId, employeeId),
      { ...selectedHandoffExcerpts(input), approval: input.approval }, opts);
    if (!receiptId(result?.agentId) || result.status !== 'queued' || result.modelProfileId !== input.modelProfileId ||
        result.controlRevision !== input.expectedControlRevision) {
      throw unreadableHandoff('client.handoffQueueUnreadable');
    }
    const { agentId, modelProfileId, controlRevision } = result;
    return { agentId, modelProfileId, controlRevision, status: 'queued' };
  }

  getGovernanceSnapshot(
    tenantId: string,
    opts?: RequestOptions,
  ): Promise<GovernanceHostSnapshot> {
    return this.requestJson(
      'GET',
      `/tenants/${encodeURIComponent(tenantId)}/governance/host`,
      undefined,
      opts,
    );
  }

  executeHostControl(
    tenantId: string,
    input: HostControlActionInput,
    opts?: RequestOptions,
  ): Promise<HostControlActionResult> {
    return this.requestJson(
      'POST',
      `/tenants/${encodeURIComponent(tenantId)}/governance/host/actions`,
      input,
      opts,
    );
  }

  listWatchdogReports(
    tenantId: string,
    query?: WatchdogReportsQuery,
    opts?: RequestOptions,
  ): Promise<WatchdogReportsResponse> {
    const qs = buildQuery({
      cursor: query?.cursor,
      limit: query?.limit,
      agentId: query?.agentId,
    });
    return this.requestJson(
      'GET',
      `/tenants/${encodeURIComponent(tenantId)}/governance/watchdog${qs}`,
      undefined,
      opts,
    );
  }

  subscribeTenantEvents(
    tenantId: string,
    handlers: TenantEventHandlers,
    opts?: RequestOptions,
  ): TenantEventSubscription {
    const url = `${this.baseUrl}/tenants/${encodeURIComponent(tenantId)}/events`;
    const tracker = new TenantStreamTracker(tenantId);
    let closed = false;
    let openedOnce = false;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const cleanupSource = () => {
      if (es) {
        es.close();
        es = null;
      }
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const connect = () => {
      if (closed || opts?.signal?.aborted) return;
      handlers.onConnectionStateChange?.(openedOnce ? 'reconnecting' : 'connecting');

      es = new EventSource(url);

      es.onopen = () => {
        if (closed) return;
        const isReconnect = openedOnce;
        openedOnce = true;
        attempt = 0;
        handlers.onConnectionStateChange?.('open');
        handlers.onFullRefreshRequired(isReconnect ? 'reconnected' : 'initial_open');
      };

      es.addEventListener('invalidation', (rawEvent) => {
        if (closed) return;
        try {
          const dataText = String((rawEvent as { data?: unknown }).data ?? '');
          const parsed: unknown = JSON.parse(dataText);
          if (!isValidInvalidationEvent(parsed)) return;
          const decision = tracker.process(parsed);
          if (decision.action === 'invalidate') {
            handlers.onInvalidation(parsed);
          } else if (decision.action === 'full_refresh') {
            handlers.onFullRefreshRequired(decision.reason);
          }
        } catch {
          // 忽略不可解析的坏帧，避免崩溃渲染进程
        }
      });

      es.onerror = () => {
        if (closed) return;
        cleanupSource();
        attempt += 1;
        handlers.onConnectionStateChange?.(attempt >= 3 ? 'offline' : 'reconnecting');
        const delayMs = Math.min(1000 * Math.pow(1.6, attempt - 1), 8000);
        reconnectTimer = setTimeout(connect, delayMs);
      };
    };

    const onAbort = () => {
      closed = true;
      cleanupSource();
    };
    opts?.signal?.addEventListener('abort', onAbort, { once: true });

    connect();

    return {
      close: () => {
        closed = true;
        opts?.signal?.removeEventListener('abort', onAbort);
        cleanupSource();
      },
    };
  }
}
