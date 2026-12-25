import {containsPairingCode} from '../im/messages.mjs';
import { companySummary, createCompanies, hasOfficeGrant, now } from './companies.mjs';
import { apiError } from './http.mjs';
import { publicProfile } from '../model/profiles.mjs';
import { prepareHandoff, readHandoffSource } from '../model/handoff.mjs';
import { localizedApiError, tHost } from '../i18n/index.mjs';

function queryValues(query) {
  const result = { ...query };
  if (result.limit !== undefined) {
    if (!/^\d+$/.test(String(result.limit)) || Number(result.limit) < 1 || Number(result.limit) > 100) throw apiError('VALIDATION_ERROR', 'Page size must be between 1 and 100.');
    result.limit = Number(result.limit);
  }
  if (result.rootOnly !== undefined) {
    if (!['true', 'false'].includes(result.rootOnly)) throw apiError('VALIDATION_ERROR', 'Invalid rootOnly selection.');
    result.rootOnly = result.rootOnly === 'true';
  }
  return result;
}

function organizationFields(input, allowed, revisions = []) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(field => !allowed.includes(field))) {
    throw apiError('VALIDATION_ERROR', 'Invalid organization request fields.');
  }
  for (const field of revisions) {
    if (!Number.isSafeInteger(input[field]) || input[field] < 1) throw apiError('VALIDATION_ERROR', 'Use the current organization revision.');
  }
  return input;
}

const section = (data, asOf) => ({ availability: 'ok', data, asOf });
const unavailable = (asOf) => ({ availability: 'unavailable', data: null, asOf, error: { code: 'STORAGE_UNAVAILABLE', message: tHost('service.sourceUnavailable'), messageKey: 'service.sourceUnavailable' } });

function taskBrief(row) {
  return { taskId: row.taskId, title: row.title, status: row.status, assigneeId: row.assignee.employeeId, assigneeName: row.assignee.displayName,
    reviewerKind: row.reviewer.kind ?? 'agent', reviewerId: row.reviewer.employeeId ?? null, reviewerName: row.reviewer.displayName ?? 'Owner',
    cancellationCleanupStatus: row.cancellationCleanupStatus,
    deliveryStage: row.deliveryStage, deliveryReceipt: row.deliveryReceipt, childCounts: row.childCounts, dueAt: row.dueAt, updatedAt: row.updatedAt,
    ...(row.held === true && {held:true}) };
}

function validNonEmptyText(value, label, max = 512) {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > max || value.includes('\0')) {
    throw apiError('VALIDATION_ERROR', `Invalid ${label}.`);
  }
  return value;
}

function validIdentifier(value, label) {
  if (typeof value !== 'string' || !value || value.trim() !== value || value.length > 200 || /[\x00-\x1f\\/\x7f]/.test(value)) {
    throw apiError('VALIDATION_ERROR', `Invalid ${label}.`);
  }
  return value;
}

const linkCollections = { task: 'tasks', employee: 'employees', department: 'departments', org_unit: 'org-units',
  position: 'positions', dm: 'conversations', message: 'messages' };

function humanLink(ref) {
  const group = linkCollections[ref.entity_type];
  if (!group || typeof ref.id !== 'string') throw apiError('STORAGE_UNAVAILABLE', 'Office returned an invalid evidence reference.');
  return 'office://' + group + '/' + encodeURIComponent(ref.id);
}

function officeLink(value) {
  const match = typeof value === 'string' && /^office:\/\/([a-z-]+)\/([^/?#]+)$/.exec(value);
  const type = match && Object.keys(linkCollections).find(key => linkCollections[key] === match[1]);
  if (type) {
    try {
      const id = decodeURIComponent(match[2]);
      if (id.length > 0 && id.length <= 512 && !/[\u0000-\u001f\u007f]/.test(id)) return { entity_type: type, id };
    } catch { /* A malformed escape is an invalid Office reference. */ }
  }
  throw apiError('VALIDATION_ERROR', 'Select a valid Office evidence reference.');
}

function employeeRoleLabel(employee) {
  if (employee.isCompanyHead) return 'chief';
  return employee.managedUnitIds?.length ? 'department_router' : 'executor';
}

function humanTask(detail) {
  const links = (rows, field) => rows.map(row => ({ ...row, [field]: row[field].map(humanLink) }));
  return { ...detail, requirements: links(detail.requirements, 'links'), submissions: links(detail.submissions, 'evidenceLinks'),
    cancellationRecord: detail.cancellationRecord && { ...detail.cancellationRecord, entries: links(detail.cancellationRecord.entries, 'links') } };
}

export function createHumanService({ store, office, events, vault, scheduler, web, attachments, staffing, runtimeSettings, initIm }) {
  const system = createCompanies({ store, office, vault, events });
  const supportsModelSwitch=typeof scheduler?.modelSwitchState==='function' &&
    typeof scheduler.requestModelSwitch==='function';
  const supportsModelCutover=typeof scheduler?.modelCutoverQuiescent==='function' &&
    ['modelCutoverState','stageModelCutover','restoreModelCutover'].every(method=>typeof store?.[method]==='function');
  const supportsModelValidation=supportsModelCutover && scheduler.supportsIsolatedModelValidation===true &&
    typeof store.validateModelCutover==='function';
  const availableModel = candidate => vault.available(candidate.credentialRef);
  const supportsHandoff = supportsModelValidation && typeof store.modelHandoffReceipt==='function' &&
    typeof vault.handoffLimits==='function' && office && Object.hasOwn(office,'readModelHandoffSource') &&
    typeof office.readModelHandoffSource==='function';
  async function handoff({tenantId,employeeId,taskId}, body, submit=false) {
    system.company(tenantId);
    if (!supportsHandoff) throw localizedApiError('NOT_FOUND', 'service.handoffUnsupported');
    const org = await office.readOrganization(tenantId);
    const member = org.employees.find(row=>row.active && row.employeeId===employeeId);
    if (!member) throw apiError('NOT_FOUND','Employee unavailable.');
    const {agentId} = member;
    const input = {employeeId,agentId,...body};
    if (body) {
      const allowed=['operationKey','expectedControlRevision','modelProfileId','expectedProfileRevision','task','evidence',
        ...(submit ? ['approval'] : [])];
      if (Object.keys(body).some(key=>!allowed.includes(key)) || !body.task ||
          submit && (typeof body.approval!=='string'|| !/^[0-9a-f]{64}$/.test(body.approval)))
        throw localizedApiError('VALIDATION_ERROR', 'service.handoffSelectExcerpt');
      if (submit) {
        const receipt=store.modelHandoffReceipt(tenantId,body.operationKey,input);
        if (receipt) return receipt;
      }
    }
    const current = () => store.modelCutoverState(tenantId,agentId,scheduler.modelCutoverQuiescent(agentId),
      availableModel,true,true);
    const requireReady = () => {
      const state = current();
      if (!state?.canHandoff || body && (state.modelProfileId!==body.modelProfileId ||
          state.targetProfileRevision!==body.expectedProfileRevision || state.controlRevision!==body.expectedControlRevision))
        throw localizedApiError('REVISION_CONFLICT', 'service.handoffEligibilityChanged');
    };
    requireReady();
    const agent = store.getAgent(agentId);
    if (!body) {
      const {source} = await readHandoffSource({store,office},agent,employeeId,taskId);
      requireReady();
      return source;
    }
    const {preview,check} = await prepareHandoff({store,office,vault},agent,employeeId,body);
    requireReady();
    if (!check() || submit && body.approval!==preview.approval)
      throw localizedApiError('REVISION_CONFLICT', 'service.handoffPreviewChanged');
    if (!submit) return preview;
    const result = store.validateModelCutover({...input,tenantId,content:preview.content},availableModel,
      scheduler.modelCutoverQuiescent(agentId),input);
    scheduler.wake();
    events.invalidate(tenantId,['organization','governance_host']);
    return result;
  }
  async function changeModelCutover({tenantId,employeeId}, body, action) {
    system.company(tenantId);
    const restoring=action==='restore', validating=action==='validate';
    if (!supportsModelCutover || validating&&!supportsModelValidation)
      throw apiError('NOT_FOUND','Isolated model action unavailable.');
    const allowed=['operationKey','expectedControlRevision',...(!restoring?['modelProfileId','expectedProfileRevision']:[]),
      ...(validating?['content']:[])];
    const {operationKey,expectedControlRevision,modelProfileId,expectedProfileRevision,content}=body;
    if (Object.keys(body).some(key=>!allowed.includes(key)) ||
        !Number.isSafeInteger(expectedControlRevision)||expectedControlRevision<1 ||
        !restoring && (typeof modelProfileId!=='string'||modelProfileId.trim()!==modelProfileId||!modelProfileId.length||
          modelProfileId.length>200||/[\x00-\x1f]/.test(modelProfileId)||!Number.isSafeInteger(expectedProfileRevision)||expectedProfileRevision<1))
      throw apiError('VALIDATION_ERROR','Select the current employee control and model configuration revisions.');
    if (validating && (typeof content!=='string'||!content.trim()||Buffer.byteLength(content)>2048||content.includes('\0')))
      throw apiError('VALIDATION_ERROR','Enter one fresh plain text request of at most 2048 UTF-8 bytes.');
    const org=await office.readOrganization(tenantId);
    const employee=org.employees.find(row=>row.active&&row.employeeId===employeeId);
    if (!employee) throw apiError('NOT_FOUND','Employee unavailable.');
    const {agentId}=employee, state={tenantId,agentId,operationKey,expectedControlRevision};
    const quiescent=scheduler.modelCutoverQuiescent(agentId,restoring&&supportsModelValidation);
    const selection={...state,modelProfileId,expectedProfileRevision};
    const result=restoring ? store.restoreModelCutover(state,availableModel,quiescent) :
      validating ? store.validateModelCutover({...selection,content},availableModel,quiescent) :
      store.stageModelCutover(selection,availableModel,quiescent);
    if (validating) scheduler.wake();
    events.invalidate(tenantId,['overview','organization','governance_host']);
    return result;
  }
  const supportsRoleKinds=office && ['createRoleKind','publishRoleKindVersion','deactivateRoleKind','changePositionRoleKind']
    .every(method=>Object.hasOwn(office,method) && typeof office[method]==='function');
  const supportsPositionBrief=office && Object.hasOwn(office,'publishPositionBrief') && typeof office.publishPositionBrief==='function';
  const supportsOrganizationChanges=office?.supportsOrganizationChanges === true && ['hasPendingRestriction', 'transferEmployeePosition', 'updatePositionApps',
    'listUnitHandoffs', 'readUnitHandoff', 'initiateUnitHandoff', 'applyUnitHandoff', 'cancelUnitHandoff', 'listAppRequests', 'decideAppRequest']
    .every(method=>Object.hasOwn(office,method) && typeof office[method]==='function');
  const supportsCompanyKnowledgeRelease=office && ['listOwnerPublishedKnowledge','readOwnerPublishedKnowledge','publishCompanyKnowledge']
    .every(method=>Object.hasOwn(office,method) && typeof office[method]==='function');
  const supportsUnitCharters=office && typeof office.readUnitCharter==='function' && typeof office.changeUnitCharter==='function';
  function knowledgeCall(method, tenantId,...args) {
    system.company(tenantId);
    if (!supportsCompanyKnowledgeRelease) throw apiError('NOT_FOUND','Published knowledge unavailable.');
    return officeCall(method,tenantId,...args);
  }
  function requireStablePosition(agentId) {
    if (scheduler.isChangingPosition?.(agentId)) {
      throw localizedApiError('CONFLICT', 'service.positionChanging');
    }
  }
  function officeCall(method, ...args) {
    if (typeof office[method] !== 'function') throw localizedApiError('HOST_UNAVAILABLE', 'service.officeUnavailable');
    return office[method](...args);
  }
  async function officeWrite(method, tenantId, ...args) {
    const committed = await officeCall(method, tenantId, ...args);
    events.invalidate(tenantId);
    scheduler.wake();
    return committed;
  }
  const submitOwner = (tenant, message, binding) => officeWrite('sendChiefMessage',tenant,message,binding);
  const im = initIm?.(submitOwner);
  function channel() {
    if (!im) throw localizedApiError('HOST_UNAVAILABLE', 'service.imSettingsUnavailable');
    return im;
  }
  function requireOrganizationChanges() {
    if (!supportsOrganizationChanges) throw apiError('NOT_FOUND', 'Organization changes are unavailable.');
  }
  function requireStaffing(tenantId) {
    system.company(tenantId);
    if (!staffing) throw apiError('NOT_FOUND', 'Autonomous staffing is unavailable.');
    return staffing;
  }
  async function staffingEmployee(tenantId, employeeId) {
    const { employees } = await office.readOrganization(tenantId);
    const employee = employees.find(row => row.employeeId === employeeId && row.active);
    if (!employee) throw apiError('NOT_FOUND', 'Employee unavailable.');
    return employee;
  }
  function updatePositionApps(tenantId, positionId, input) {
    requireOrganizationChanges();
    organizationFields(input, ['operationKey', 'expectedRevision', 'apps'], ['expectedRevision']);
    if (!Array.isArray(input.apps) || input.apps.some(id => typeof id !== 'string')) {
      throw apiError('VALIDATION_ERROR', 'Choose a list of configured identifiers.');
    }
    return officeWrite('updatePositionApps', tenantId, positionId, input);
  }
  async function activity(tenantId, employee, work) {
    const assignment = work ?? await officeCall('getEmployeeWork', tenantId, employee.employeeId);
    if (!Array.isArray(assignment.associatedTasks)) throw localizedApiError('HOST_UNAVAILABLE', 'service.tasksUnavailable');
    const state = scheduler.activity(employee);
    const modelProfileId = state.blockingReason === 'provider_auth_or_config_error'
      ? store.getAgent(employee.agentId)?.modelProfileId : undefined;
    return { ...state, ...(modelProfileId && { modelProfileId }), role: employeeRoleLabel(employee), associatedTasks: assignment.associatedTasks };
  }
  function profile(employee, currentActivity) {
    const agent = store.getAgent(employee.agentId);
    const model = agent ? store.getModelProfile(agent.modelProfileId) : null;
    return { employeeId: employee.employeeId, agentId: employee.agentId, name: employee.name, displayName: employee.name,
      active: employee.active, role: employeeRoleLabel(employee),
      departmentId: employee.isCompanyHead ? null : employee.unitId, departmentName: employee.isCompanyHead ? null : employee.unitName,
      unitId: employee.unitId, unitName: employee.unitName, positionId: employee.positionId, positionName: employee.positionName,
      roleKindId: employee.roleKindId, roleKindName: employee.roleKindName, roleKindCode: employee.roleKindCode,
      isCompanyHead: employee.isCompanyHead,
      managedUnitIds: employee.managedUnitIds, directSupervisorId: employee.directSupervisorId,
      employmentStatus: employee.active ? 'active' : 'inactive', revision: employee.revision,
      personality: agent?.personality ?? null,
      ...(agent && {
        operationalControl: { paused: agent.paused, pauseReason: agent.pauseReason, controlRevision: agent.controlRevision,
          recoveryBlocked: agent.recoveryBlocked, recoveryBlockReason: agent.recoveryBlockReason, revocationConverging: agent.revocationConverging },
      }),
      modelProfile: model && publicProfile(model, vault), activity: currentActivity };
  }
  function hostState(employee, currentActivity) {
    const agent = store.getAgent(employee.agentId);
    if (!agent) throw localizedApiError('STORAGE_UNAVAILABLE', 'service.bindingMissing');
    const modelCutoverPending = supportsModelCutover &&
      store.modelCutoverState(agent.tenantId,agent.agentId,false)?.status==='awaiting_source_approval';
    return { employeeId: employee.employeeId, agentId: agent.agentId, displayName: employee.name, role: employeeRoleLabel(employee),
      activity: currentActivity, operationalControl: { paused: agent.paused, pauseReason: agent.pauseReason,
        controlRevision: agent.controlRevision, recoveryBlocked: agent.recoveryBlocked, recoveryBlockReason: agent.recoveryBlockReason,
        revocationConverging: agent.revocationConverging,
        ...(scheduler.isRestarting?.(agent.agentId) && { restarting: true }),
        pendingRecoveryCount: currentActivity.pendingRecoveryCount ?? store.listRecoveryItems?.(agent.agentId, 100)?.length ?? 0,
        ...(modelCutoverPending && {modelCutoverPending:true}) }, pendingAttentionCount: agent.pendingAttentionCount,
      name: employee.name, positionId: employee.positionId, positionName: employee.positionName,
      unitId: employee.unitId, unitName: employee.unitName, roleKindId: employee.roleKindId,
      roleKindName: employee.roleKindName, roleKindCode: employee.roleKindCode ?? null,
      isCompanyHead: employee.isCompanyHead, managedUnitIds: employee.managedUnitIds,
      directSupervisorId: employee.directSupervisorId, personality: agent.personality ?? null,
      lastCloseReport: scheduler.lastCloseReport(agent.agentId),
      appGrants: store.listInstallations(agent.agentId).map(i => ({ installationId: i.installationId, appDefinitionId: i.appDefinitionId,
        appName: i.appDefinitionId, grantId: i.grantId, status: i.grantStatus, installationEnabled: i.enabled, updatedAt: i.updatedAt })) };
  }
  function briefModel(profileId) {
    if (!profileId) return null;
    const found = store.getModelProfile(profileId);
    if (!found) return null;
    return { profileId: found.profileId, providerId: found.providerId, modelId: found.modelId, label: found.label };
  }
  async function buildLauncherSummary(company) {
    const tenantId = company.tenantId;
    const [orgRes, workRes] = await Promise.allSettled([
      office.readOrganization(tenantId),
      Promise.resolve().then(() => officeCall('overviewTasks', tenantId)),
    ]);
    if (orgRes.status !== 'fulfilled') return null;
    const org = orgRes.value;
    const chief = org.employees?.find(e => e.isCompanyHead && e.active);
    const chiefAgent = chief && store.getAgent(chief.agentId);
    if (!chief || !chiefAgent) return null;
    const rawActivity = scheduler.activity(chief);
    const blockedProfileId = rawActivity.blockingReason === 'provider_auth_or_config_error'
      ? chiefAgent.modelProfileId : undefined;
    const chiefActivity = {
      ...rawActivity,
      ...(blockedProfileId && { modelProfileId: blockedProfileId }),
      role: 'chief',
      associatedTasks: [],
    };
    const modelCutoverPending = supportsModelCutover &&
      store.modelCutoverState(chiefAgent.tenantId, chiefAgent.agentId, false)?.status === 'awaiting_source_approval';
    const chiefOperationalControl = {
      paused: chiefAgent.paused,
      pauseReason: chiefAgent.pauseReason,
      controlRevision: chiefAgent.controlRevision,
      recoveryBlocked: chiefAgent.recoveryBlocked,
      recoveryBlockReason: chiefAgent.recoveryBlockReason,
      revocationConverging: chiefAgent.revocationConverging,
      ...(modelCutoverPending && { modelCutoverPending: true }),
    };
    const planningProfileId = chiefAgent.modelProfileId ?? company.staffingModels?.router;
    const executorEmp = org.employees.find(e => !e.isCompanyHead && !(e.managedUnitIds?.length) && e.active);
    const execProfileId = (executorEmp && store.getAgent(executorEmp.agentId)?.modelProfileId)
      ?? company.staffingModels?.executor ?? planningProfileId;
    const planningModel = briefModel(planningProfileId);
    const executionModel = briefModel(execProfileId);
    let activeTaskCount = 0;
    let pendingReviewCount = 0;
    if (workRes.status === 'fulfilled') {
      const nonCancelled = (workRes.value?.activeTasks ?? []).filter(t => t.status !== 'cancelled');
      activeTaskCount = nonCancelled.length;
      pendingReviewCount = nonCancelled.filter(t => t.status === 'pending_review').length;
    }
    const connectedChannels = [];
    if (im) {
      for (const platform of ['feishu', 'slack', 'telegram']) {
        try {
          const st = await im.status(tenantId, platform);
          if (st && st.enabled && (st.connection === 'online' || st.bound)) {
            connectedChannels.push({ platform, bound: Boolean(st.bound), connection: st.connection });
          }
        } catch {
          /* Unavailable channel must not break bootstrap-status. */
        }
      }
    }
    return {
      chiefEmployeeId: chief.employeeId,
      chiefAgentId: chief.agentId,
      chiefDisplayName: chief.name,
      chiefActivity,
      chiefOperationalControl,
      executionModel,
      planningModel,
      activeTaskCount,
      pendingReviewCount,
      connectedChannels,
    };
  }
  return {
    ...system,
    async bootstrap() {
      const base = await system.bootstrap();
      const launcherSummaries = {};
      const activeCompanies = base.companies.filter(c => c.status === 'active');
      await Promise.all(activeCompanies.map(async company => {
        try {
          const summary = await buildLauncherSummary(company);
          if (summary) launcherSummaries[company.tenantId] = summary;
        } catch {
          /* Degrade gracefully per tenant. */
        }
      }));
      return { ...base, launcherSummaries };
    },
    webSettings:()=>web.settings(),
    updateWebSettings:(_params,_query,body)=>web.save(body),
    async createDepartment({tenantId},query,input) {
      if (!('approval' in input) && !('mode' in input)) return system.createDepartment({tenantId},query,input);
      organizationFields(input,['operationKey','mode','approval']);
      if (input.mode!=='owner_delegate' || !input.approval) throw apiError('VALIDATION_ERROR','Choose an approved submission.');
      return requireStaffing(tenantId).executeApproved(tenantId,input.approval,input.operationKey);
    },
    slackStatus: ({tenantId}) => channel().status(tenantId,'slack'),
    slackChange: ({tenantId},_query,input) => channel().change(tenantId,input,'slack'),
    telegramStatus: ({tenantId}) => channel().status(tenantId,'telegram'),
    telegramChange: ({tenantId},_query,input) => channel().change(tenantId,input,'telegram'),
    feishuStatus: ({tenantId}) => channel().status(tenantId),
    feishuChange: ({tenantId},_query,input) => channel().change(tenantId,input),
    chiefList: async ({ tenantId }, query) => {
      const page = await officeCall('listChiefMessages', tenantId, queryValues(query));
      const items = attachments ? await attachments.display(tenantId,page.items) : page.items;
      try { return {...page,items:im?.display(tenantId,items) ?? items}; }
      catch { return {...page,items}; }
    },
    chiefSend: async ({ tenantId }, _q, body) => {
      if (containsPairingCode(body.content) || containsPairingCode(body.quotedContext?.excerpt) || (Array.isArray(body.names) && body.names.some(containsPairingCode)))
        throw localizedApiError('VALIDATION_ERROR', 'service.pairCodeOnlyDm');
      if (/^(feishu|slack|telegram)-/.test(body.operationKey) || ['binding','source','channel','platform'].some(k=>Object.hasOwn(body,k)))
        throw localizedApiError('VALIDATION_ERROR', 'service.desktopOnlyMessage');
      if (!Object.hasOwn(body,'files')) return submitOwner(tenantId,body);
      if (!attachments || !Array.isArray(body.files) || body.quotedContext) throw localizedApiError('VALIDATION_ERROR', 'service.invalidFileMessage');
      const message = await attachments.prepare(tenantId,body);
      const receipt = await submitOwner(tenantId,message);
      return {...receipt, message:(await attachments.display(tenantId,[receipt.message]))[0]};
    },
    conversations: ({ tenantId }, query) => officeCall('listAuditConversations', tenantId, queryValues(query)),
    auditMessages: ({ tenantId, conversationId }, query) => officeCall('readAuditMessages', tenantId, conversationId, queryValues(query)),
    tasks: ({ tenantId }, query) => officeCall('listTasks', tenantId, queryValues(query)),
    task: async ({ tenantId, taskId }) => humanTask(await officeCall('readTask', tenantId, taskId)),
    reviewHumanTask: ({ tenantId, taskId }, _q, body) => {
      if (containsPairingCode(body.feedback)) throw localizedApiError('VALIDATION_ERROR', 'service.noPairCodeInFeedback');
      return officeWrite('reviewHumanTask', tenantId, taskId, body);
    },
    readUnitCharter: ({ tenantId, unitId }) => officeCall('readUnitCharter', tenantId, unitId),
    changeUnitCharter: ({ tenantId, unitId }, _q, body) => officeWrite('changeUnitCharter', tenantId, unitId, body),
    grantCleanup: async ({ tenantId, taskId }, _q, body) => humanTask(await officeWrite('grantCleanupRole', tenantId, taskId, body)),
    revokeCleanup: async ({ tenantId, taskId, grantId }, _q, body) => humanTask(await officeWrite('revokeCleanupRole', tenantId, taskId, grantId, body)),
    verifyCleanup: async ({ tenantId, taskId }, _q, body) => humanTask(await officeWrite('recordHumanVerification', tenantId, taskId, body)),
    async actCleanup({ tenantId, taskId }, _q, body) {
      if (body.links !== undefined && (!Array.isArray(body.links) || body.links.length > 32)) throw apiError('VALIDATION_ERROR', 'Invalid Office evidence list.');
      const input = body.links === undefined ? body : { ...body, links: body.links.map(officeLink) };
      return humanTask(await officeWrite('submitAuthorizedCleanupAction', tenantId, taskId, input));
    },
    async organization({ tenantId }) {
      const failures=await system.recoverDepartments(tenantId);
      await staffing?.resumeCreations?.(tenantId);
      const org = await office.readOrganization(tenantId);
      const employees = await Promise.all(org.employees.map(async employee => profile(employee, await activity(tenantId, employee))));
      const chief = employees.find(e => e.isCompanyHead && e.employmentStatus === 'active');
      const delegation = staffing && chief && {
        employeeId: chief.employeeId, policy: staffing.policy(chief.agentId),
        controlRevision: store.getAgent(chief.agentId).controlRevision,
      };
      const byId = new Map(employees.map(employee => [employee.employeeId, employee]));
      const departments = org.orgUnits.filter(unit => unit.parentId !== null).map(unit => {
        const router = byId.get(unit.headEmployeeId) ?? null;
        const members = employees.filter(employee => employee.unitId === unit.unitId);
        return { departmentId: unit.unitId, unitId: unit.unitId, parentId: unit.parentId, name: unit.name, overview: unit.overview,
          systemRole: unit.systemRole, headEmployeeId: unit.headEmployeeId, charterVersion: unit.charterVersion, charterBody: unit.charterBody,
          revision: unit.revision, router, ...(router && hasOfficeGrant(store, router.agentId) && {canAddExecutor:true}),
          executors: members.filter(employee => employee.employeeId !== unit.headEmployeeId && employee.employmentStatus === 'active'),
          inactiveMembers: members.filter(employee => employee.employmentStatus !== 'active') };
      });
      return { tenant: companySummary(system.company(tenantId), org.tenant), canCreateDepartment: true, canRenameOrganization: true,
        supportsStaffingMemoryOptOut: true, supportsV20Organization: true,
        ...(supportsCompanyKnowledgeRelease && {supportsCompanyKnowledgeRelease:true}),
        ...(supportsUnitCharters && {supportsUnitCharters:true}),
        ...(supportsRoleKinds && {supportsRoleKinds:true}),
        ...(supportsPositionBrief && {supportsPositionBrief:true}),
        ...(supportsOrganizationChanges && {supportsOrganizationChanges:true}),
        ...(system.supportsStaffingPositionBrief && {supportsStaffingPositionBrief:true}),
        ...(delegation && { delegation }),
        orgUnits: org.orgUnits.map(unit=>({...unit,recoveryIssue:failures.find(item=>item.unitId===unit.unitId)?.code})), positions: org.positions, roleKinds: org.roleKinds, employees,
        chief: employees.find(employee => employee.isCompanyHead && employee.employmentStatus === 'active') ?? null,
        rootUnit: org.orgUnits.find(unit => unit.parentId === null) ?? null,
        departments, unassignedOrInactiveEmployees: employees.filter(employee => employee.employmentStatus !== 'active'), asOf: org.asOf };
    },
    listOwnerPublishedKnowledge({tenantId},query) {
      const {limit,cursor}=queryValues(query);
      return knowledgeCall('listOwnerPublishedKnowledge',tenantId,{limit,cursor});
    },
    async readStaffingPolicy({ tenantId, employeeId }) {
      const app = requireStaffing(tenantId);
      const member = await staffingEmployee(tenantId, employeeId);
      return { policy: app.policy(member.agentId), controlRevision: store.getAgent(member.agentId)?.controlRevision };
    },
    async configureStaffingPolicy({ tenantId, employeeId }, _query, input) {
      const app = requireStaffing(tenantId);
      organizationFields(input, ['operationKey', 'expectedControlRevision', 'policy'], ['expectedControlRevision']);
      if (input.policy !== null) {
        organizationFields(input.policy, ['unitIds', 'createUnitParentIds','hireUnderParentIds','apps', 'modelProfileId', 'maxActive', 'maxCreatesPerDay'],
          ['maxActive', 'maxCreatesPerDay']);
        const { orgUnits } = await office.readOrganization(tenantId);
        for (const key of ['createUnitParentIds','hireUnderParentIds']) {
          const ids=input.policy[key] ?? [];
          if (!Array.isArray(ids) || ids.some(id=>!orgUnits.some(unit=>unit.active && unit.parentId===null && unit.unitId===id))) {
            throw apiError('VALIDATION_ERROR','Choose the current company root.');
          }
        }
        if (!Array.isArray(input.policy.unitIds) ||
            input.policy.unitIds.some(unitId => !orgUnits.some(unit => unit.active && unit.unitId === unitId))) {
          throw apiError('VALIDATION_ERROR', 'Choose current units in this company.');
        }
      }
      const member = await staffingEmployee(tenantId, employeeId);
      const result = app.configure({ ...input, tenantId, callerAgentId: member.agentId });
      await scheduler.control(member, { action: 'staffing_policy' });
      events.invalidate(tenantId, ['organization', 'governance_host']);
      return result;
    },
    listStaffingResults({ tenantId }) {
      return requireStaffing(tenantId).results(tenantId);
    },
    readStaffingResult({ tenantId, operationId }) {
      return requireStaffing(tenantId).status(tenantId, operationId);
    },
    async resumeStaffing({ tenantId, operationId }, _query, input) {
      organizationFields(input, ['operationKey']);
      const result = await requireStaffing(tenantId).resume(tenantId, operationId);
      scheduler.wake();
      return result;
    },
    readOwnerPublishedKnowledge({tenantId,knowledgeId}) {
      return knowledgeCall('readOwnerPublishedKnowledge',tenantId,knowledgeId);
    },
    async publishCompanyKnowledge({tenantId,knowledgeId}, _q, body) {
      const {operationKey,expectedRevision,publishedVersion}=body;
      if (Object.keys(body).some(key=>!['operationKey','expectedRevision','publishedVersion'].includes(key)) ||
          ![expectedRevision,publishedVersion].every(v=>Number.isSafeInteger(v)&&v>0))
        throw apiError('VALIDATION_ERROR','Select the exact current published knowledge version.');
      const result=await knowledgeCall('publishCompanyKnowledge',tenantId,knowledgeId,{operationKey,expectedRevision,publishedVersion});
      events.invalidate(tenantId,['organization']);
      return result;
    },
    async editCompany({ tenantId }, _q, { operationKey, expectedRevision, name, overview, timezone }) {
      const record = system.company(tenantId);
      const result = await officeCall('editCompany', tenantId, { operationKey, expectedRevision, name, overview,
        ...(timezone !== undefined && { timezone }) });
      events.invalidate(tenantId, ['overview','organization']);
      return companySummary(record, result);
    },
    async editOrganizationText({ tenantId }, _q, { operationKey, expectedRevision, target, text }) {
      system.company(tenantId);
      const edited = await officeCall('editOwnerOrganizationText', tenantId, { operationKey, expectedRevision, target, text });
      events.invalidate(tenantId, ['overview','organization']);
      return edited;
    },
    async renameOrganization({ tenantId }, _q, { operationKey, expectedRevision, target, name }) {
      system.company(tenantId);
      const result = await officeCall('renameOrganization', tenantId, { operationKey, expectedRevision, target, name });
      events.invalidate(tenantId, ['overview','organization','tasks','conversations','governance_host']);
      return result;
    },
    async employee({ tenantId, employeeId }) {
      const org = await office.readOrganization(tenantId);
      const member = org.employees.find(e => e.employeeId === employeeId);
      if (!member) throw apiError('NOT_FOUND', 'Employee unavailable.');
      const work = await officeCall('getEmployeeWork', tenantId, employeeId);
      const initialModelControlRevision=member.active&&store.initialModelControlRevision?.(tenantId,member.agentId);
      const modelCutover=member.active&&supportsModelCutover&&store.modelCutoverState(tenantId,member.agentId,
        scheduler.modelCutoverQuiescent(member.agentId,supportsModelValidation),availableModel,supportsModelValidation,supportsHandoff);
      const position = org.positions.find(p => p.positionId === member.positionId) ?? null;
      const roleKind = org.roleKinds.find(r => r.roleKindId === member.roleKindId) ?? null;
      const currentActivity=await activity(tenantId,member,work);
      const switchAgent=member.active&&supportsModelSwitch&&store.getAgent(member.agentId);
      const modelSwitch=switchAgent?.tenantId===tenantId&&scheduler.modelSwitchState(switchAgent);
      return { profile: { ...profile(member, currentActivity), bioOrInstructionsSummary: member.profile, ...(member.active && {profileRevision: member.revision}),
          ...(initialModelControlRevision && {initialModelControlRevision}),
          ...(position && { position, positionBrief: position.brief, positionBriefVersion: position.briefVersion, positionRevision: position.revision }),
          ...(roleKind && { roleKind }),
          ...(modelSwitch && {modelSwitch}), ...(modelCutover && {modelCutover}),
          ...(member.active&&supportsPositionBrief&&{canEditPositionBrief:true}), createdAt: member.createdAt },
        ...(supportsModelCutover && {supportsModelCutover:true}), tasks: work.tasks, recentConversations: work.recentConversations, asOf: work.asOf };
    },
    async createRoleKind({ tenantId }, _q, body) {
      system.company(tenantId);
      if (!supportsRoleKinds) throw apiError('NOT_FOUND', 'RoleKind management unavailable.');
      const { operationKey, roleKindId, name, instruction, workLoop } = body;
      if (Object.keys(body).some(k => !['operationKey', 'roleKindId', 'name', 'instruction', 'workLoop'].includes(k))) {
        throw apiError('VALIDATION_ERROR', 'Invalid RoleKind payload.');
      }
      if (roleKindId !== undefined) validIdentifier(roleKindId, 'RoleKind ID');
      validNonEmptyText(name, 'RoleKind name', 200);
      validNonEmptyText(instruction, 'RoleKind instruction', 16384);
      validNonEmptyText(workLoop, 'RoleKind workLoop', 16384);
      const created = await officeWrite('createRoleKind', tenantId, { operationKey, roleKindId, name, instruction, workLoop });
      events.invalidate(tenantId, ['overview', 'organization', 'governance_host']);
      return created;
    },
    async publishRoleKindVersion({ tenantId, roleKindId }, _q, body) {
      system.company(tenantId);
      if (!supportsRoleKinds) throw apiError('NOT_FOUND', 'RoleKind management unavailable.');
      const { operationKey, expectedRevision, name, instruction, workLoop } = body;
      if (Object.keys(body).some(k => !['operationKey', 'expectedRevision', 'name', 'instruction', 'workLoop'].includes(k)) ||
          !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
        throw apiError('VALIDATION_ERROR', 'Use the current RoleKind revision and valid guidance.');
      }
      validNonEmptyText(name, 'RoleKind name', 200);
      validNonEmptyText(instruction, 'RoleKind instruction', 16384);
      validNonEmptyText(workLoop, 'RoleKind workLoop', 16384);
      const updated = await officeWrite('publishRoleKindVersion', tenantId, roleKindId, { operationKey, expectedRevision, name, instruction, workLoop });
      events.invalidate(tenantId, ['overview', 'organization', 'governance_host']);
      return updated;
    },
    async deactivateRoleKind({ tenantId, roleKindId }, _q, body) {
      system.company(tenantId);
      if (!supportsRoleKinds) throw apiError('NOT_FOUND', 'RoleKind management unavailable.');
      const { operationKey, expectedRevision } = body;
      if (Object.keys(body).some(k => !['operationKey', 'expectedRevision'].includes(k)) ||
          !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
        throw apiError('VALIDATION_ERROR', 'Use the current RoleKind revision.');
      }
      const result = await officeWrite('deactivateRoleKind', tenantId, roleKindId, { operationKey, expectedRevision });
      events.invalidate(tenantId, ['organization']);
      return result;
    },
    async changePositionRoleKind({ tenantId, positionId }, _q, body) {
      system.company(tenantId);
      if (!supportsRoleKinds) throw apiError('NOT_FOUND', 'RoleKind management unavailable.');
      const { operationKey, expectedRevision, roleKindId } = body;
      if (Object.keys(body).some(k => !['operationKey', 'expectedRevision', 'roleKindId'].includes(k)) ||
          !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
        throw apiError('VALIDATION_ERROR', 'Use the current position revision and target RoleKind.');
      }
      validIdentifier(roleKindId, 'RoleKind ID');
      const result = await officeWrite('changePositionRoleKind', tenantId, positionId, { operationKey, expectedRevision, roleKindId });
      events.invalidate(tenantId, ['overview', 'organization', 'governance_host']);
      return result;
    },
    async publishPositionBrief({ tenantId, positionId }, _q, body) {
      system.company(tenantId);
      if (!supportsPositionBrief) throw apiError('NOT_FOUND', 'Position brief editing unavailable.');
      const { operationKey, expectedRevision, brief } = body;
      if (Object.keys(body).some(k => !['operationKey', 'expectedRevision', 'brief'].includes(k)) ||
          !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
        throw apiError('VALIDATION_ERROR', 'Use the current position revision and a non-empty brief.');
      }
      validNonEmptyText(brief, 'position brief', 8192);
      const result = await officeWrite('publishPositionBrief', tenantId, positionId, { operationKey, expectedRevision, brief });
      events.invalidate(tenantId, ['overview', 'organization', 'governance_host']);
      return result;
    },
    updatePositionApps: ({ tenantId, positionId }, _q, body) => updatePositionApps(tenantId, positionId, body),
    transferEmployeePosition({ tenantId, employeeId }, _q, body) {
      requireOrganizationChanges();
      const optionalRevisions = ['expectedSourcePositionRevision', 'expectedTargetPositionRevision'];
      organizationFields(body, ['operationKey', 'targetPositionId', 'expectedEmployeeRevision', 'evidence', ...optionalRevisions],
        ['expectedEmployeeRevision', ...optionalRevisions.filter(field => Object.hasOwn(body, field))]);
      validIdentifier(body.targetPositionId, 'target position ID');
      if (body.evidence !== undefined) {
        const evidence = body.evidence;
        if (evidence?.kind === 'bilateral') {
          const revisions = ['expectedSourceTaskRevision', 'expectedTargetTaskRevision'];
          organizationFields(evidence, ['kind', 'sourceTaskId', 'targetTaskId', ...revisions], revisions);
          validIdentifier(evidence.sourceTaskId, 'source confirmation task ID');
          validIdentifier(evidence.targetTaskId, 'destination confirmation task ID');
        } else if (evidence?.kind === 'lca_decision') {
          organizationFields(evidence, ['kind', 'decisionTaskId', 'expectedDecisionTaskRevision', 'reason'], ['expectedDecisionTaskRevision']);
          validIdentifier(evidence.decisionTaskId, 'decision task ID');
          validNonEmptyText(evidence.reason, 'transfer decision reason', 4096);
        } else throw apiError('VALIDATION_ERROR', 'Choose bilateral consent or a common-supervisor decision.');
      }
      return officeWrite('transferEmployeePosition', tenantId, employeeId, body);
    },
    listUnitHandoffs: ({ tenantId }, query) => officeCall('listUnitHandoffs', tenantId, organizationFields(query, ['unitId']).unitId),
    readUnitHandoff: ({ tenantId, handoffId }) => officeCall('readUnitHandoff', tenantId, handoffId),
    initiateUnitHandoff({ tenantId }, _q, body) {
      requireOrganizationChanges();
      organizationFields(body, ['operationKey', 'handoffId', 'unitId', 'incomingEmployeeId', 'expectedUnitRevision', 'reason', 'coordinationEmployeeIds'],
        ['expectedUnitRevision']);
      validIdentifier(body.unitId, 'unit ID');
      validIdentifier(body.incomingEmployeeId, 'incoming employee ID');
      return officeWrite('initiateUnitHandoff', tenantId, body);
    },
    applyUnitHandoff({ tenantId, handoffId }, _q, body) {
      requireOrganizationChanges();
      const revisions = ['expectedHandoffRevision', 'expectedUnitRevision'];
      return officeWrite('applyUnitHandoff', tenantId, handoffId, organizationFields(body, ['operationKey', ...revisions], revisions));
    },
    cancelUnitHandoff({ tenantId, handoffId }, _q, body) {
      requireOrganizationChanges();
      organizationFields(body, ['operationKey', 'expectedHandoffRevision', 'reason'], ['expectedHandoffRevision']);
      return officeWrite('cancelUnitHandoff', tenantId, handoffId, body);
    },
    listAppRequests: ({ tenantId }, query) => officeCall('listAppRequests', tenantId, organizationFields(query, ['employeeId', 'state', 'appId'])),
    decideAppRequest({ tenantId, requestId }, _q, body) {
      requireOrganizationChanges();
      organizationFields(body, ['operationKey', 'expectedRevision', 'decision', 'reason'], ['expectedRevision']);
      if (body.decision !== 'approve' && body.decision !== 'reject') throw apiError('VALIDATION_ERROR', 'Choose approve or reject.');
      if (body.decision === 'reject') validNonEmptyText(body.reason, 'decision reason', 4096);
      return officeWrite('decideAppRequest', tenantId, requestId, body);
    },
    async setAgentPersonality({ tenantId, employeeId }, _q, body) {
      system.company(tenantId);
      const { operationKey, expectedControlRevision, personality } = body;
      if (Object.keys(body).some(k => !['operationKey', 'expectedControlRevision', 'personality'].includes(k)) ||
          !Number.isSafeInteger(expectedControlRevision) || expectedControlRevision < 1 ||
          (personality !== null && (typeof personality !== 'string' || Buffer.byteLength(personality) > 2048 || personality.includes('\0')))) {
        throw apiError('VALIDATION_ERROR', 'Use the current control revision and optional bounded personality text.');
      }
      const org = await office.readOrganization(tenantId);
      const member = org.employees.find(row => row.active && row.employeeId === employeeId);
      if (!member) throw apiError('NOT_FOUND', 'Employee unavailable.');
      const result = store.setAgentPersonality({ tenantId, agentId: member.agentId, operationKey, expectedControlRevision, personality });
      events.invalidate(tenantId, ['organization', 'governance_host']);
      scheduler.wake();
      return { employeeId, agentId: member.agentId, personality: result.personality, controlRevision: result.controlRevision };
    },
    modelHandoffSource: scope=>handoff(scope),
    previewModelHandoff: (scope,_q,body)=>handoff(scope,body),
    submitModelHandoff: (scope,_q,body)=>handoff(scope,body,true),
    stageModelCutover: (scope,_q,body)=>changeModelCutover(scope,body,'stage'),
    restoreModelCutover: (scope,_q,body)=>changeModelCutover(scope,body,'restore'),
    validateModelCutover: (scope,_q,body)=>changeModelCutover(scope,body,'validate'),
    async requestModelSwitch({tenantId,employeeId}, _q, body) {
      system.company(tenantId);
      if (!supportsModelSwitch) throw localizedApiError('NOT_FOUND', 'service.modelSwitchUnsupported');
      const {operationKey,expectedControlRevision,expectedSwitchRevision,currentProfileId,currentProfileRevision,
        modelProfileId,expectedProfileRevision,reasoningEffort}=body;
      if (Object.keys(body).some(key=>!['operationKey','expectedControlRevision','expectedSwitchRevision',
        'currentProfileId','currentProfileRevision','modelProfileId','expectedProfileRevision','reasoningEffort'].includes(key)) ||
          (reasoningEffort!==undefined && !['default','off','minimal','low','medium','high','xhigh','max'].includes(reasoningEffort)) ||
          ![currentProfileId,modelProfileId].every(id=>typeof id==='string' && id.trim()===id && id.length>0 &&
            Buffer.byteLength(id)<=512 && !/[\x00-\x1f\x7f]/.test(id)) ||
          ![expectedControlRevision,currentProfileRevision,expectedProfileRevision].every(revision=>Number.isSafeInteger(revision)&&revision>0) ||
          !Number.isSafeInteger(expectedSwitchRevision) || expectedSwitchRevision<0)
        throw localizedApiError('VALIDATION_ERROR', 'service.checkModelVersions');
      const org=await office.readOrganization(tenantId);
      const member=org.employees.find(row=>row.active&&row.employeeId===employeeId);
      const agent=member&&store.getAgent(member.agentId);
      if (agent?.tenantId!==tenantId) throw apiError('NOT_FOUND','Employee unavailable.');
      requireStablePosition(agent.agentId);
      const result=scheduler.requestModelSwitch(agent,{employeeId,operationKey,expectedControlRevision,expectedSwitchRevision,
        currentProfileId,currentProfileRevision,modelProfileId,expectedProfileRevision,reasoningEffort});
      events.invalidate(tenantId,['overview','organization','governance_host']);
      return {status:result.status,modelProfileId:result.modelProfileId};
    },
    async setInitialEmployeeModel({tenantId,employeeId}, _q, {operationKey,modelProfileId,expectedControlRevision,expectedProfileRevision}) {
      system.company(tenantId);
      const org=await office.readOrganization(tenantId);
      const member=org.employees.find(row=>row.active&&row.employeeId===employeeId);
      if(!member) throw apiError('NOT_FOUND','Employee unavailable.');
      requireStablePosition(member.agentId);
      const result=store.setInitialEmployeeModel({tenantId,agentId:member.agentId,operationKey,modelProfileId,
        expectedControlRevision,expectedProfileRevision},profile=>vault.available(profile.credentialRef));
      events.invalidate(tenantId,['overview','organization','governance_host']);
      return result;
    },
    async employeeActivities({ tenantId, employeeId }, query) {
      system.company(tenantId);
      validIdentifier(employeeId, 'employee ID');
      const parsed = queryValues(query);
      const org = await office.readOrganization(tenantId);
      const employee = org.employees.find(e => e.employeeId === employeeId);
      if (!employee) throw apiError('NOT_FOUND', 'Employee unavailable.');
      return store.listAgentActivities({
        tenantId,
        employeeId,
        agentId: employee.agentId,
        cursor: parsed.cursor,
        limit: parsed.limit ?? 30,
      });
    },
    async employeeSchedule({ tenantId, employeeId }) {
      system.company(tenantId);
      validIdentifier(employeeId, 'employee ID');
      const org = await office.readOrganization(tenantId);
      const employee = org.employees.find(e => e.employeeId === employeeId);
      if (!employee) throw apiError('NOT_FOUND', 'Employee unavailable.');
      return officeCall('listEmployeeSchedule', tenantId, employeeId);
    },
    async governance({ tenantId }) {
      const org = await office.readOrganization(tenantId);
      return { hostOnline: true, hostEpoch: store.hostEpoch, storageHealth: store.health().status, capacity: scheduler.capacity(),
        agents: await Promise.all(org.employees.map(async employee => hostState(employee, await activity(tenantId, employee)))), asOf: now() };
    },
    getRuntimeSettings() {
      if (!runtimeSettings) throw apiError('HOST_UNAVAILABLE', 'Runtime settings unavailable.');
      return runtimeSettings.get();
    },
    saveRuntimeSettings(_p, _q, body) {
      if (!runtimeSettings) throw apiError('HOST_UNAVAILABLE', 'Runtime settings unavailable.');
      return runtimeSettings.save(body);
    },
    async control({ tenantId }, _q, body) {
      const org = await office.readOrganization(tenantId);
      const employee = org.employees.find(e => e.agentId === body.agentId);
      if (!employee) throw apiError('NOT_FOUND', 'Employee unavailable.');
      if (['resume', 'restart'].includes(body.action) && !employee.active) {
        throw localizedApiError('CONFLICT', 'service.inactiveCannotStart');
      }
      if (body.action === 'pause') {
        if (scheduler.isScopedChangeActive?.(employee.agentId)) {
          throw localizedApiError('CONFLICT', 'service.positionChanging');
        }
      } else {
        requireStablePosition(employee.agentId);
      }
      if (body.action === 'restart' && (body.installationId != null || body.grantId != null)) {
        throw apiError('VALIDATION_ERROR', 'Restart does not accept an installation or grant target.');
      }
      const { replayed } = store.setControl({ ...body, tenantId }, { withReplay: true });
      if (!replayed) {
        if (['pause', 'resume', 'restart'].includes(body.action)) {
          if (typeof scheduler.applyControl === 'function') {
            scheduler.applyControl(employee, body);
          } else {
            void scheduler.control(employee, body).catch(() => {});
          }
          events.invalidate(tenantId, ['overview', 'organization', 'governance_host']);
        } else {
          try {
            await scheduler.control(employee, body);
          } finally {
            events.invalidate(tenantId, ['overview', 'organization', 'governance_host']);
          }
        }
      }
      return { agent: hostState(employee, await activity(tenantId, employee)), asOf: now() };
    },
    watchdog({ tenantId }, query) { return store.watchdogReports(tenantId, queryValues(query)); },
    async overview({ tenantId }) {
      const asOf = now();
      const sections = Object.fromEntries(['needsYou', 'activePulse', 'activeTasks', 'upcoming', 'recentDeliveries'].map(key => [key, unavailable(asOf)]));
      const [org, work, watchdog] = await Promise.allSettled([office.readOrganization(tenantId),
        Promise.resolve().then(() => officeCall('overviewTasks', tenantId)), Promise.resolve().then(() => store.watchdogReports(tenantId, { limit: 100 }))]);
      if (org.status === 'fulfilled') {
        try { sections.activePulse = section(await Promise.all(org.value.employees.map(e => activity(tenantId, e))), org.value.asOf); }
        catch { /* The overview retains its explicit unavailable section if Office cannot read the employee workloads. */ }
      }
      if (work.status === 'fulfilled') {
        const data = work.value;
        sections.activeTasks = section(data.activeTasks.map(taskBrief), data.asOf);
        sections.upcoming = section(data.upcoming, data.asOf);
        sections.recentDeliveries = section(data.recentDeliveries, data.asOf);
        if (sections.activePulse.availability === 'ok' && watchdog.status === 'fulfilled' && watchdog.value.coverageStatus === 'complete') {
          const blocking = sections.activePulse.data.filter(a => ['provider_auth_or_config_error','context_blocked','recovery_blocked','resource_blocked'].includes(a.blockingReason));
          const needsYou = [...data.needsYou, ...blocking.map(a => ({ id: a.agentId, kind: 'agent_blocking_intervention', severity: 'warning',
            title: a.displayName, summary: a.blockingDetail || a.blockingReason, responsibleEmployeeId: a.employeeId, responsibleEmployeeName: a.displayName,
            blockingReason: a.blockingReason, occurredAt: a.blockingSince ?? asOf, targetView: 'governance_host' })),
          ...watchdog.value.items.filter(i => i.severity === 'warning' && !i.sealed).map(i => ({ id: i.incidentId, kind: 'watchdog_warning',
            severity: 'warning', title: i.publicToolName, summary: i.patternKind, relatedIncidentId: i.incidentId, occurredAt: i.lastObservedAt, targetView: 'governance_watchdog' }))];
          sections.needsYou = section(needsYou, asOf);
        }
      }
      return { tenant: companySummary(system.company(tenantId), org.status === 'fulfilled' ? org.value.tenant : undefined),
        hostOnline: true, asOf, sections };
    },
  };
}
