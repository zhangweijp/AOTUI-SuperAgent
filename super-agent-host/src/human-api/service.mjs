import { companySummary, createCompanies, hasOfficeGrant, now } from './companies.mjs';
import { apiError } from './http.mjs';
import { publicProfile } from '../model/profiles.mjs';
import { prepareHandoff, readHandoffSource } from '../model/handoff.mjs';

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

const section = (data, asOf) => ({ availability: 'ok', data, asOf });
const unavailable = (asOf) => ({ availability: 'unavailable', data: null, asOf, error: { code: 'STORAGE_UNAVAILABLE', message: '此数据源暂不可用。' } });

function taskBrief(row) {
  return { taskId: row.taskId, title: row.title, status: row.status, assigneeId: row.assignee.employeeId, assigneeName: row.assignee.displayName,
    reviewerId: row.reviewer.employeeId, reviewerName: row.reviewer.displayName, cancellationCleanupStatus: row.cancellationCleanupStatus,
    deliveryStage: row.deliveryStage, deliveryReceipt: row.deliveryReceipt, childCounts: row.childCounts, dueAt: row.dueAt, updatedAt: row.updatedAt,
    ...(row.held === true && {held:true}) };
}

const linkCollections = { task: 'tasks', employee: 'employees', department: 'departments', dm: 'conversations', message: 'messages' };

function humanLink(ref) {
  const group = linkCollections[ref.entity_type];
  if (!group || typeof ref.id !== 'string') throw apiError('STORAGE_UNAVAILABLE', 'Office returned an invalid evidence reference.');
  return 'office://' + group + '/' + encodeURIComponent(ref.id);
}

function officeLink(value) {
  const match = typeof value === 'string' && /^office:\/\/([a-z]+)\/([^/?#]+)$/.exec(value);
  const type = match && Object.keys(linkCollections).find(key => linkCollections[key] === match[1]);
  if (type) {
    try {
      const id = decodeURIComponent(match[2]);
      if (id.length > 0 && id.length <= 512 && !/[\u0000-\u001f\u007f]/.test(id)) return { entity_type: type, id };
    } catch { /* A malformed escape is an invalid Office reference. */ }
  }
  throw apiError('VALIDATION_ERROR', 'Select a valid Office evidence reference.');
}

function humanTask(detail) {
  const links = (rows, field) => rows.map(row => ({ ...row, [field]: row[field].map(humanLink) }));
  return { ...detail, requirements: links(detail.requirements, 'links'), submissions: links(detail.submissions, 'evidenceLinks'),
    cancellationRecord: detail.cancellationRecord && { ...detail.cancellationRecord, entries: links(detail.cancellationRecord.entries, 'links') } };
}

function relatedTasks({ asAssignee, asReviewer, cleanupResponsibilities }) {
  const active = row => row.status !== 'accepted' && row.status !== 'cancelled';
  const ref = (row, relation) => ({ taskId: row.taskId, title: row.title, status: row.status, cancellationCleanupStatus: row.cancellationCleanupStatus, relation });
  return [...asAssignee.filter(active).map(row => ref(row, 'assignee')), ...asReviewer.filter(active).map(row => ref(row, 'reviewer')),
    ...cleanupResponsibilities.map(row => ref(row, 'cleanup_actor')),
    ...asReviewer.filter(row => row.level === 'root' && ['accepted_awaiting_chief_delivery', 'cancelled_awaiting_chief_delivery', 'delivery_pending', 'delivery_unknown'].includes(row.deliveryStage)).map(row => ref(row, 'chief_delivery'))];
}

export function createHumanService({ store, office, events, vault, scheduler }) {
  const system = createCompanies({ store, office, vault, events });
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
    if (!supportsHandoff) throw apiError('NOT_FOUND','此 Host 无法核对只读交接。');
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
        throw apiError('VALIDATION_ERROR','请选择当前任务和已核对的交接片段。');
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
        throw apiError('REVISION_CONFLICT','员工、模型或交接资格已变化，请重新读取。');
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
      throw apiError('REVISION_CONFLICT','原批准的材料、目标或预算已变化，请重新预览。');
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
  const supportsEditPositionBrief=office && Object.hasOwn(office,'editPositionBrief') &&
    typeof office.editPositionBrief==='function' && typeof scheduler?.withQuiescentAgent==='function';
  const supportsExecutorTransfer=office && Object.hasOwn(office,'transferExecutor') &&
    typeof office.transferExecutor==='function' && typeof scheduler?.withQuiescentAgent==='function';
  const supportsCompanyKnowledgeRelease=office && ['listOwnerPublishedKnowledge','readOwnerPublishedKnowledge','publishCompanyKnowledge']
    .every(method=>Object.hasOwn(office,method) && typeof office[method]==='function');
  function knowledgeCall(method, tenantId,...args) {
    system.company(tenantId);
    if (!supportsCompanyKnowledgeRelease) throw apiError('NOT_FOUND','Published knowledge unavailable.');
    return officeCall(method,tenantId,...args);
  }
  function officeCall(method, ...args) {
    if (typeof office[method] !== 'function') throw apiError('HOST_UNAVAILABLE', 'Office 数据源暂不可用。');
    return office[method](...args);
  }
  async function officeWrite(method, tenantId, ...args) {
    const committed = await officeCall(method, tenantId, ...args);
    events.invalidate(tenantId);
    scheduler.wake();
    return committed;
  }
  async function activity(tenantId, employee, work) {
    const assignment = work ?? await officeCall('getEmployeeWork', tenantId, employee.employeeId);
    return { ...scheduler.activity(employee), associatedTasks: relatedTasks(assignment.tasks) };
  }
  function profile(org, employee, currentActivity) {
    const agent = store.getAgent(employee.agentId);
    const model = agent ? store.getModelProfile(agent.modelProfileId) : null;
    return { employeeId: employee.employeeId, agentId: employee.agentId, displayName: employee.name, role: employee.role,
      departmentId: employee.departmentId, departmentName: org.departments.find(d => d.departmentId === employee.departmentId)?.name ?? null,
      employmentStatus: employee.active ? 'active' : 'inactive', modelProfile: model && publicProfile(model, vault), activity: currentActivity };
  }
  function hostState(employee, currentActivity) {
    const agent = store.getAgent(employee.agentId);
    if (!agent) throw apiError('STORAGE_UNAVAILABLE', '员工与 Host 身份绑定缺失。');
    const modelCutoverPending = supportsModelCutover &&
      store.modelCutoverState(agent.tenantId,agent.agentId,false)?.status==='awaiting_source_approval';
    return { employeeId: employee.employeeId, agentId: agent.agentId, displayName: employee.name, role: employee.role,
      activity: currentActivity, operationalControl: { paused: agent.paused, pauseReason: agent.pauseReason,
        controlRevision: agent.controlRevision, recoveryBlocked: agent.recoveryBlocked, recoveryBlockReason: agent.recoveryBlockReason,
        revocationConverging: agent.revocationConverging,
        ...(modelCutoverPending && {modelCutoverPending:true}) }, pendingAttentionCount: agent.pendingAttentionCount,
      lastCloseReport: scheduler.lastCloseReport(agent.agentId),
      appGrants: store.listInstallations(agent.agentId).map(i => ({ installationId: i.installationId, appDefinitionId: i.appDefinitionId,
        appName: i.appDefinitionId, grantId: i.grantId, status: i.grantStatus, updatedAt: i.updatedAt })) };
  }
  return {
    ...system,
    chiefList: ({ tenantId }, query) => officeCall('listChiefMessages', tenantId, queryValues(query)),
    chiefSend: ({ tenantId }, _q, body) => officeWrite('sendChiefMessage', tenantId, body),
    conversations: ({ tenantId }, query) => officeCall('listAuditConversations', tenantId, queryValues(query)),
    auditMessages: ({ tenantId, conversationId }, query) => officeCall('readAuditMessages', tenantId, conversationId, queryValues(query)),
    tasks: ({ tenantId }, query) => officeCall('listTasks', tenantId, queryValues(query)),
    task: async ({ tenantId, taskId }) => humanTask(await officeCall('readTask', tenantId, taskId)),
    grantCleanup: async ({ tenantId, taskId }, _q, body) => humanTask(await officeWrite('grantCleanupRole', tenantId, taskId, body)),
    revokeCleanup: async ({ tenantId, taskId, grantId }, _q, body) => humanTask(await officeWrite('revokeCleanupRole', tenantId, taskId, grantId, body)),
    verifyCleanup: async ({ tenantId, taskId }, _q, body) => humanTask(await officeWrite('recordHumanVerification', tenantId, taskId, body)),
    async actCleanup({ tenantId, taskId }, _q, body) {
      if (body.links !== undefined && (!Array.isArray(body.links) || body.links.length > 32)) throw apiError('VALIDATION_ERROR', 'Invalid Office evidence list.');
      const input = body.links === undefined ? body : { ...body, links: body.links.map(officeLink) };
      return humanTask(await officeWrite('submitAuthorizedCleanupAction', tenantId, taskId, input));
    },
    async organization({ tenantId }) {
      const org = await office.readOrganization(tenantId);
      const employees = await Promise.all(org.employees.map(async employee => profile(org, employee, await activity(tenantId, employee))));
      return { tenant: companySummary(system.company(tenantId), org.tenant), canCreateDepartment: true, canRenameOrganization: true,
        supportsStaffingMemoryOptOut: true,
        ...(supportsCompanyKnowledgeRelease && {supportsCompanyKnowledgeRelease:true}),
        ...(supportsExecutorTransfer && {supportsExecutorTransfer:true}),
        ...(system.supportsStaffingPositionBrief && {supportsStaffingPositionBrief:true}), chief: employees.find(e => e.role === 'chief' && e.employmentStatus === 'active') ?? null,
        departments: org.departments.map(d => { const members = employees.filter(e => e.departmentId === d.departmentId);
          const router = members.find(e => e.role === 'department_router' && e.employmentStatus === 'active') ?? null;
          return { departmentId: d.departmentId, name: d.name, overview: d.overview, revision: d.revision, router, ...(router && hasOfficeGrant(store, router.agentId) && {canAddExecutor:true}),
            executors: members.filter(e => e.role === 'executor' && e.employmentStatus === 'active'), inactiveMembers: members.filter(e => e.employmentStatus !== 'active') };
        }), unassignedOrInactiveEmployees: employees.filter(e => (e.role !== 'chief' && !e.departmentId) || e.employmentStatus !== 'active'), asOf: org.asOf };
    },
    listOwnerPublishedKnowledge({tenantId},query) {
      const {limit,cursor}=queryValues(query);
      return knowledgeCall('listOwnerPublishedKnowledge',tenantId,{limit,cursor});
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
    async editCompany({ tenantId }, _q, { operationKey, expectedRevision, name, overview }) {
      const record = system.company(tenantId);
      const result = await officeCall('editCompany', tenantId, { operationKey, expectedRevision, name, overview });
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
      const positionBrief=member.active&&system.supportsStaffingPositionBrief&&await officeCall('readPositionBrief',tenantId,member.agentId);
      return { profile: { ...profile(org, member, await activity(tenantId, member, work)), bioOrInstructionsSummary: member.profile, ...(member.active && {profileRevision: member.revision}),
          ...(initialModelControlRevision && {initialModelControlRevision}), ...(positionBrief && {positionBrief}),
          ...(modelCutover && {modelCutover}), ...(member.active&&supportsEditPositionBrief&&{canEditPositionBrief:true}), createdAt: member.createdAt },
        ...(supportsModelCutover && {supportsModelCutover:true}), tasks: work.tasks, recentConversations: work.recentConversations, asOf: work.asOf };
    },
    async editPositionBrief({tenantId,employeeId}, _q, body) {
      system.company(tenantId);
      if (!supportsEditPositionBrief) throw apiError('NOT_FOUND','Approved position editing unavailable.');
      const {operationKey,expectedRevision,positionBrief}=body;
      if (Object.keys(body).some(key=>!['operationKey','expectedRevision','positionBrief'].includes(key)) ||
          !Number.isSafeInteger(expectedRevision)||expectedRevision<1 || typeof positionBrief!=='string' ||
          Buffer.byteLength(positionBrief)>2048 || positionBrief.includes('\0'))
        throw apiError('VALIDATION_ERROR','Use the current employee revision and a bounded job brief.');
      const org=await office.readOrganization(tenantId);
      const member=org.employees.find(row=>row.active&&row.employeeId===employeeId);
      if (!member) throw apiError('NOT_FOUND','Employee unavailable.');
      const result=await scheduler.withQuiescentAgent(member.agentId, quiescent =>
        officeCall('editPositionBrief',tenantId,employeeId,{operationKey,expectedRevision,positionBrief},
          quiescent&&hasOfficeGrant(store,member.agentId)&&store.getSession(member.agentId)?.continuation==='idle'&&
          store.listPendingCrashFacts(member.agentId,1).length===0));
      events.invalidate(tenantId,['organization']);
      return result;
    },
    async transferExecutor({tenantId,employeeId}, _q, body) {
      system.company(tenantId);
      if (!supportsExecutorTransfer) throw apiError('NOT_FOUND','Employee transfer unavailable.');
      const {operationKey,departmentId,expectedRevision,planTaskId,expectedPlanRevision}=body;
      if (Object.keys(body).some(key=>!['operationKey','departmentId','expectedRevision','planTaskId','expectedPlanRevision'].includes(key)) ||
          ![departmentId,planTaskId].every(v=>typeof v==='string' && v.trim()===v && v.length>0 && v.length<=200 && !/[\x00-\x1f]/.test(v)) ||
          ![expectedRevision,expectedPlanRevision].every(v=>Number.isSafeInteger(v)&&v>0))
        throw apiError('VALIDATION_ERROR','Select the current employee and exact approved coordination plan.');
      const org=await office.readOrganization(tenantId);
      const member=org.employees.find(row=>row.active&&row.role==='executor'&&row.employeeId===employeeId);
      if (!member) throw apiError('NOT_FOUND','Employee unavailable.');
      const intent={operationKey,departmentId,expectedRevision,planTaskId,expectedPlanRevision};
      const supervisorHasGrant=target=>{
        const supervisor=org.employees.find(row=>row.active&&row.role==='department_router'&&row.departmentId===target);
        return supervisor && hasOfficeGrant(store,supervisor.agentId);
      };
      const result=await scheduler.withQuiescentAgent(member.agentId, quiescent =>
        officeCall('transferExecutor',tenantId,employeeId,intent,quiescent&&hasOfficeGrant(store,member.agentId)&&
          store.getSession(member.agentId)?.continuation==='idle'&&store.listPendingCrashFacts(member.agentId,1).length===0&&
          Boolean(supervisorHasGrant(member.departmentId)&&supervisorHasGrant(departmentId))));
      events.invalidate(tenantId,['overview','organization','tasks','governance_host']);
      return result;
    },
    modelHandoffSource: scope=>handoff(scope),
    previewModelHandoff: (scope,_q,body)=>handoff(scope,body),
    submitModelHandoff: (scope,_q,body)=>handoff(scope,body,true),
    stageModelCutover: (scope,_q,body)=>changeModelCutover(scope,body,'stage'),
    restoreModelCutover: (scope,_q,body)=>changeModelCutover(scope,body,'restore'),
    validateModelCutover: (scope,_q,body)=>changeModelCutover(scope,body,'validate'),
    async setInitialEmployeeModel({tenantId,employeeId}, _q, {operationKey,modelProfileId,expectedControlRevision,expectedProfileRevision}) {
      system.company(tenantId);
      const org=await office.readOrganization(tenantId);
      const member=org.employees.find(row=>row.active&&row.employeeId===employeeId);
      if(!member) throw apiError('NOT_FOUND','Employee unavailable.');
      const result=store.setInitialEmployeeModel({tenantId,agentId:member.agentId,operationKey,modelProfileId,
        expectedControlRevision,expectedProfileRevision},profile=>vault.available(profile.credentialRef));
      events.invalidate(tenantId,['overview','organization','governance_host']);
      return result;
    },
    async governance({ tenantId }) {
      const org = await office.readOrganization(tenantId);
      return { hostOnline: true, hostEpoch: store.hostEpoch, storageHealth: store.health().status, capacity: scheduler.capacity(),
        agents: await Promise.all(org.employees.map(async employee => hostState(employee, await activity(tenantId, employee)))), asOf: now() };
    },
    async control({ tenantId }, _q, body) {
      const org = await office.readOrganization(tenantId);
      const employee = org.employees.find(e => e.agentId === body.agentId);
      if (!employee) throw apiError('NOT_FOUND', 'Employee unavailable.');
      store.setControl({ ...body, tenantId });
      await scheduler.control(employee, body);
      events.invalidate(tenantId, ['overview','organization','governance_host']);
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
