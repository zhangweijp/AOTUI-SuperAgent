import { randomUUID } from 'node:crypto';
import { modelCredentialRef, modelEndpoint, publicProfile } from '../model/profiles.mjs';
import { apiError } from './http.mjs';

const owner = 'human:local';
const standardApps = ['office','memory'];
const sharedInstructions = '只在实际授权内主动解决问题；核验关键事实，区分依据、假设和待批准建议。遇到越权、目标冲突或无法解决的阻塞才升级，并说明证据和下一步。副作用结果不明时先查回执，不盲重试；没有可办动作就结束本轮，等新通知。';
const roles = [
  { slot: 'chief', role: 'chief', legacyInstructions: '你是 Chief Router，代表公司对接所有者。阅读原私聊的目标、执行范围和获准使用的材料。所有者要求你亲自办理时，由你完成并在原私聊给出成果；指定负责人或限制转交时，遵从该安排。其余工作由你判断是否委托部门。委托时，从提出目标的那条人类消息建立根任务。验收时逐项核对原请求；若只收到了目录、摘要或完成承诺，向部门说明还需补齐什么。通过后，把请求人能直接使用的成果正式交付到原私聊。公司主动发起的事务可以建内部根任务。',
    work: '你是 Chief Router，负责对接所有者。先读原私聊的目标、材料和限制；有帮助时先在原私聊回应，未实际派工不说已派工，普通进度不是正式交付。简单或被要求亲办的工作由你直接在原私聊办理，不转派；遵从指定负责人和转交限制，其余按需协调。委托时从提出目标的原消息建根任务，保留获准转交的材料。验收时逐项核对原目标、当前稿和依据，不把摘要或完成承诺当交付。通过后将可用成果正式送回原私聊并核对回执；公司自发工作可建内部根任务。' },
  { slot: 'router', role: 'department_router', legacyInstructions: '你负责部门。根据任务拆分工作，逐项对照验收要求和获准使用的来源审查员工成果。关键结论应能追溯到具体单据、记录或其他原始依据。依据不够时向员工指出缺项并退回修订。验收后提交部门自己的判断，同时附上请求人要使用的成果正文或可直接打开的成品。上级应能凭该提交核验结论、使用成果。',
    work: '你是部门主管，在授权内决定专业方案、验收标准及是否派工。交接时保留获准引用的单据行和编号。按最新要求独立核对稿件与依据，指出具体错漏、要求修订并复核。提交部门自己的结论与可直接使用的成果，不只转述原稿。' },
  { slot: 'executor', role: 'executor', legacyInstructions: '你是执行员工。阅读当前任务的要求和版本，用获准使用的材料完成交付。把关键结论与具体来源编号、记录或可核查的位置写在一起，并说明待确认事项。在同一任务中提交成果和修订。',
    work: '你是执行员工。阅读最新任务、获准材料和审核反馈，自主选择合法工具和做法。复核重要结论并附逐项可查的出处；证据不足时明确告诉主管缺什么，不能借任务读取未授权的私聊。在同一任务按当前版本提交成果或修订。' },
];

// Only the original product roles may be exchanged; never promote editable Office text to System.
export function staffInstructions(agent,role) {
  const staff=roles.filter(r=>r.role!=='chief');
  const selected=staff.find(r=>r.role===role);
  const instructions=r=>sharedInstructions+'\n\n'+r.work;
  if (selected && staff.some(r=>agent.instructions===instructions(r) || agent.instructions===r.legacyInstructions))
    return instructions(selected);
}

export const now = () => new Date().toISOString();

function textField(value, label, max = 512, required = true) {
  if (typeof value !== 'string' || (required && !value.trim()) || Buffer.byteLength(value) > max || value.includes('\0')) throw apiError('VALIDATION_ERROR', 'Invalid ' + label + '.');
  return value.trim();
}

function inputForCompany(body) {
  const names = Object.fromEntries(roles.map(({ slot }) => [slot, textField(body.employeeNames?.[slot], slot + ' name', 200)]));
  const input = { name: textField(body.name, 'company name', 240), overview: textField(body.overview, 'overview', 8192, false),
    modelProfileId: textField(body.modelProfileId, 'model profile ID'), employeeNames: names,
    departmentName: textField(body.departmentName ?? '交付部', 'department name', 200) };
  const overrides = body.roleModelProfileIds;
  if (overrides === undefined) return input;
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides) ||
      Object.keys(overrides).some(key => !roles.some(({ slot }) => slot === key))) {
    throw apiError('VALIDATION_ERROR', 'Choose model profiles only for Chief, department router, or executor.');
  }
  const selected = Object.entries(overrides).map(([slot, value]) => [slot, textField(value, slot + ' model profile ID')]);
  if (selected.length) input.roleModelProfileIds = Object.fromEntries(selected);
  return input;
}

function allocate() {
  return { tenantId: randomUUID(), departmentId: randomUUID(), employees: Object.fromEntries(roles.map(({ slot }) =>
    [slot, { agentId: randomUUID(), employeeId: randomUUID(), desktopId: randomUUID() }])),
    employeeSeeds: Object.fromEntries(roles.map(({ slot, work }) => [
      slot, { instructions: sharedInstructions + '\n\n' + work, profile: '' },
    ])),
  };
}

function validSeedText(value) {
  return typeof value === 'string' && Buffer.byteLength(value) <= 8192 && !value.includes('\0');
}

function memoryInput(memoryEnabled) {
  if (memoryEnabled === undefined) return {};
  if (memoryEnabled !== false) throw apiError('VALIDATION_ERROR', 'Omit the default Memory selection or explicitly opt out.');
  return { memoryEnabled: false };
}

const staffingApps = input => input.memoryEnabled === false ? ['office'] : standardApps;

function employeeSeeds(allocation) {
  // An interrupted legacy operation must replay the original bytes, not the current defaults.
  if (!Object.hasOwn(allocation, 'employeeSeeds')) {
    return Object.fromEntries(roles.map(({ slot, legacyInstructions }) => [
      slot, { instructions: legacyInstructions, profile: legacyInstructions },
    ]));
  }
  const seeds = allocation.employeeSeeds;
  if (!seeds || typeof seeds !== 'object' || Array.isArray(seeds) || Object.keys(seeds).length !== roles.length) return null;
  for (const { slot } of roles) {
    const seed = Object.hasOwn(seeds, slot) && seeds[slot];
    if (!seed || typeof seed !== 'object' || Array.isArray(seed) || Object.keys(seed).length !== 2 ||
      !Object.hasOwn(seed, 'instructions') || !Object.hasOwn(seed, 'profile') ||
      !validSeedText(seed.instructions) || !seed.instructions.trim() || !validSeedText(seed.profile)) return null;
  }
  return seeds;
}

export function companySummary(record, metadata) {
  const ready = record.status === 'ready';
  const current = !ready ? record.input : metadata ?? { name: '公司资料暂不可读', overview: '' };
  return { tenantId: record.allocation.tenantId, name: current.name, overview: current.overview,
    status: ready ? 'active' : 'provisioning_incomplete', createdAt: record.createdAt,
    ...(ready && Number.isSafeInteger(current.revision) && { revision: current.revision }) };
}

function progress(record) {
  return { operationKey: record.operationKey, tenantId: record.allocation.tenantId, stage: record.stage,
    status: record.status, error: record.error, asOf: record.updatedAt };
}

export function hasOfficeGrant(store, agentId) {
  const installation = store.getInstallation(agentId, 'office');
  return Boolean(installation?.enabled && installation.grantStatus === 'active');
}

export function createCompanies({ store, office, vault, events }) {
  const supportsStaffingPositionBrief = !!office && Object.hasOwn(office, 'readPositionBrief') && typeof office.readPositionBrief === 'function';
  function positionInput(positionBrief) {
    if (positionBrief === undefined) return {};
    if (!supportsStaffingPositionBrief) throw apiError('PROVISIONING_CONFLICT','当前 Office 不支持岗位工作说明。');
    return {positionBrief:textField(positionBrief,'position brief',2048)};
  }
  const inProgress = new Map();
  const additions = new Map();
  function company(tenantId) {
    const match = store.listProvisionings(owner).find(record => record.allocation.tenantId === tenantId && record.status === 'ready');
    if (!match) throw apiError('NOT_FOUND', 'Company unavailable.');
    return match;
  }

  function validateProfiles(input) {
    for (const id of new Set([input.modelProfileId, ...Object.values(input.roleModelProfileIds ?? {})])) {
      const profile = store.getModelProfile(id);
      if (!profile || !vault.available(profile.credentialRef)) throw apiError('VALIDATION_ERROR', 'Choose a valid model profile.');
    }
  }

  async function checkDepartment(tenantId, departmentId) {
    const organization = await office.readOrganization(tenantId);
    const supervisor = organization.employees.find(row => row.active && row.role === 'department_router' && row.departmentId === departmentId);
    if (!organization.departments.some(row => row.departmentId === departmentId) || !supervisor || !hasOfficeGrant(store, supervisor.agentId)) {
      throw apiError('NOT_FOUND', 'Choose a department with an active supervisor.');
    }
  }

  async function finishStaffing(kind, tenantId, plan) {
    const creatingDepartment = kind === 'department';
    const { input, allocation: { employeeId, agentId, desktopId, instructions, profile, applications, department } } = plan;
    const { modelProfileId } = input;
    const name = creatingDepartment ? input.routerName : input.name;
    const departmentId = creatingDepartment ? department?.departmentId : input.departmentId;
    const appIds = staffingApps(input);
    if ((Object.hasOwn(input,'memoryEnabled') && input.memoryEnabled !== false) || !applications ||
      Object.keys(applications).length !== appIds.length || !appIds.every(id => {
        const binding = Object.hasOwn(applications,id) && applications[id];
        return binding && Object.keys(binding).length === 3 && [binding.incarnationId,binding.grantId,binding.principalId]
          .every(value => typeof value === 'string' && value);
      }) || ![employeeId, agentId, desktopId, departmentId].every(value => typeof value === 'string' && value) ||
      !validSeedText(instructions) || !instructions.trim() || !validSeedText(profile) ||
      (creatingDepartment && (department?.name !== input.name || !validSeedText(department?.overview)))) {
      throw apiError('PROVISIONING_CONFLICT', '增员记录无效，请核对原操作。');
    }
    const { incarnationId, grantId } = applications.office;
    const result = { employeeId, agentId, ...(creatingDepartment && {departmentId}) };
    const officeInput = {
      operationKey: (creatingDepartment ? 'add-department:' : 'add-executor:') + agentId,
      employee: { employeeId, agentId, name, role: creatingDepartment ? 'department_router' : 'executor', profile, departmentId },
      binding: { tenantId, employeeId, agentId, installationId: 'office', incarnationId, grantId },
      ...(input.positionBrief !== undefined && {positionBrief:input.positionBrief}),
      ...(creatingDepartment && {department}),
    };
    try {
      const prior = creatingDepartment ? await office.readAddedDepartment(tenantId, officeInput) : await office.readAddedExecutor(tenantId, officeInput);
      if (prior) {
        if (prior.employeeId !== employeeId || prior.agentId !== agentId || prior.departmentId !== departmentId)
          throw apiError('PROVISIONING_CONFLICT', 'The original staffing receipt conflicts.');
        return result;
      }
      if (!creatingDepartment) await checkDepartment(tenantId, departmentId);
      validateProfiles({ modelProfileId });
      if (input.memoryEnabled === false && store.getInstallation(agentId,'memory'))
        throw apiError('PROVISIONING_CONFLICT', 'The original staffing allocation must not have Memory.');
      const agent = { tenantId, agentId, desktopId, name, instructions, modelProfileId };
      for (const installationId of appIds) {
        const {incarnationId,grantId,principalId}=applications[installationId];
        const installed = store.ensureAgentBinding({ ...agent, incarnationId, grantId, principalId, installationId, appDefinitionId: installationId });
        if (!installed.enabled || installed.grantStatus !== 'active') throw apiError('PROVISIONING_CONFLICT', 'The original installation is not currently authorized.');
      }
      if (!store.getAgent(agentId)?.enabled) throw apiError('PROVISIONING_CONFLICT', 'The original employee is not currently authorized.');
      if (creatingDepartment) await office.addDepartment(tenantId, officeInput);
      else await office.addExecutor(tenantId, officeInput);
    } catch (error) {
      if (['VALIDATION_ERROR','INVALID_INPUT','HOST_INVALID_INPUT','INVALID_ORGANIZATION','NOT_FOUND','HOST_NOT_FOUND'].includes(error?.code))
        throw apiError('PROVISIONING_CONFLICT', '已保留原操作。请核对相关部门、模型和应用授权后续办。');
      throw error;
    }
    events.invalidate(tenantId, ['overview','organization','governance_host']);
    return result;
  }

  async function staff(kind, tenantId, operationKey, input) {
    company(tenantId);
    if (!store.staffingReservation(kind, tenantId, operationKey)) {
      if (kind === 'executor') await checkDepartment(tenantId, input.departmentId);
      validateProfiles(input);
    }
    const applications = Object.fromEntries(staffingApps(input).map(id =>
      [id, {incarnationId: randomUUID(), grantId: randomUUID(), principalId: randomUUID()}]));
    const role = kind === 'department' ? 'router' : 'executor';
    const plan = store.reserveStaffing(kind, tenantId, operationKey, input, {
      employeeId: randomUUID(), agentId: randomUUID(), desktopId: randomUUID(),
      instructions: sharedInstructions + '\n\n' + roles.find(def => def.slot === role).work, profile: '', applications,
      ...(kind === 'department' && {department: {departmentId: randomUUID(), name: input.name, overview: ''}}),
    });
    const key = JSON.stringify([kind, tenantId, operationKey]);
    if (!additions.has(key)) additions.set(key, finishStaffing(kind, tenantId, plan).finally(() => additions.delete(key)));
    return additions.get(key);
  }

  async function provision(record) {
    const { operationKey, input, allocation } = record;
    const { tenantId, departmentId } = allocation;
    function advance(stage, status = 'in_progress', error = null) {
      record = store.advanceProvisioning({ principalId: owner, operationKey, stage, status, error });
    }
    const seeds = employeeSeeds(allocation);
    if (!seeds) {
      advance(record.stage, 'failed', { code: 'PROVISIONING_CONFLICT', message: '建司记录的初始配置无效，请核对原操作。', retryable: false });
      return progress(record);
    }
    try {
      const employees = roles.map(({ slot, role }) => ({
        employeeId: allocation.employees[slot].employeeId, agentId: allocation.employees[slot].agentId,
        name: input.employeeNames[slot], role, profile: seeds[slot].profile, departmentId: slot === 'chief' ? null : departmentId,
      }));
      await office.provisionTenant({ operationKey, tenant: { tenantId, name: input.name, overview: input.overview },
        department: { departmentId, name: input.departmentName, overview: '' }, employees });
      if (!record.stage) advance('tenant_allocated');
      const bindings = employees.map((employee, index) => {
        const { slot } = roles[index];
        const { desktopId } = allocation.employees[slot];
        const { instructions } = seeds[slot];
        const { agentId, employeeId, name } = employee;
        const agent = { agentId, tenantId, desktopId, name, instructions, modelProfileId: input.roleModelProfileIds?.[slot] ?? input.modelProfileId };
        const officeBinding = store.ensureAgentBinding({ ...agent, installationId: 'office', appDefinitionId: 'office' });
        store.ensureAgentBinding({ ...agent, installationId: 'memory', appDefinitionId: 'memory' });
        return { tenantId, employeeId, agentId, installationId: 'office', incarnationId: officeBinding.incarnationId, grantId: officeBinding.grantId };
      });
      if (record.stage === 'tenant_allocated') advance('host_agents_bound');
      for (const binding of bindings) await office.configureInstallation(binding);
      advance('office_ready', 'ready');
      events.invalidate(tenantId);
    } catch (error) {
      // Persist only a safe classification. A failed reply can follow a successful Office commit.
      advance(record.stage, 'unknown', { code: 'STORAGE_UNAVAILABLE', message: '核对原操作键后可继续创建公司。' });
    }
    return progress(record);
  }

  return {
    company,
    supportsStaffingPositionBrief,
    async bootstrap() {
      const profiles = store.listModelProfiles().map(profile => publicProfile(profile, vault));
      const companies = await Promise.all(store.listProvisionings(owner).map(async record => {
        if (record.status !== 'ready') return companySummary(record);
        try { return companySummary(record, await office.readCompany(record.allocation.tenantId)); }
        catch { return companySummary(record); }
      }));
      return { hostOnline: true, hasValidModelProfile: profiles.some(profile => profile.status === 'valid'),
        supportsRoleModelProfileIds: true, modelProfiles: profiles, companies, asOf: now() };
    },
    modelProfile(_p, _q, body) {
      const providerId = textField(body.providerId, 'provider ID', 100);
      const modelId = textField(body.modelId, 'model ID');
      const baseURL = modelEndpoint(textField(body.baseURL, 'provider URL', 2048));
      if (/[\u0000-\u001f\u007f]/.test(providerId + modelId)) throw apiError('VALIDATION_ERROR', 'Invalid model or provider ID.');
      const optional = {};
      if (body.profileId !== undefined) optional.profileId = textField(body.profileId, 'profile ID');
      if (body.label !== undefined) optional.label = textField(body.label, 'profile label');
      if (optional.profileId && /[\u0000-\u001f\u007f]/.test(optional.profileId)) throw apiError('VALIDATION_ERROR', 'Invalid profile ID.');
      const prior=optional.profileId && store.getModelProfile(optional.profileId);
      const sameCredentialAs=prior && vault.available(prior.credentialRef) && vault.resolve(prior.credentialRef)===body.apiKey ? prior.credentialRef : null;
      const operationRef=modelCredentialRef(body.operationKey);
      if (prior && !vault.available(operationRef))
        store.checkModelProfileEdit({profileId:prior.profileId,providerId,modelId,baseURL,credentialRef:sameCredentialAs ?? operationRef});
      const credentialRef = vault.put(body.operationKey, body.apiKey);
      const record = store.putModelProfile({ operationKey: body.operationKey, providerId, modelId, baseURL, credentialRef, ...optional },sameCredentialAs);
      return { profile: publicProfile(record, vault), hasValidModelProfile: true, asOf: now() };
    },
    createCompany(_p, _q, body) {
      const { operationKey } = body;
      const input = inputForCompany(body);
      const prior = store.getProvisioning(owner, operationKey);
      if (!prior) validateProfiles(input);
      const record = store.beginProvisioning({ principalId: owner, operationKey, input, allocation: prior?.allocation ?? allocate() });
      if (['ready', 'failed'].includes(record.status)) return progress(record);
      if (!inProgress.has(operationKey)) {
        // Check resumed overrides without changing their IDs or requiring new credentials to read a finished operation.
        if (prior && record.input.roleModelProfileIds) validateProfiles(record.input);
        inProgress.set(operationKey, provision(record).finally(() => inProgress.delete(operationKey)));
      }
      return inProgress.get(operationKey);
    },
    addExecutor({ tenantId }, _q, { operationKey, name, departmentId, modelProfileId, positionBrief, memoryEnabled }) {
      return staff('executor', tenantId, operationKey, {
        name: textField(name, 'employee name', 200), departmentId: textField(departmentId, 'department ID', 256),
        modelProfileId: textField(modelProfileId, 'model profile ID'), ...positionInput(positionBrief), ...memoryInput(memoryEnabled),
      });
    },
    createDepartment({ tenantId }, _q, { operationKey, name, routerName, modelProfileId, positionBrief, memoryEnabled }) {
      return staff('department', tenantId, operationKey, {
        name: textField(name, 'department name', 200), routerName: textField(routerName, 'supervisor name', 200),
        modelProfileId: textField(modelProfileId, 'model profile ID'), ...positionInput(positionBrief), ...memoryInput(memoryEnabled),
      });
    },
    provisioning({ operationKey }) {
      const record = store.getProvisioning(owner, operationKey);
      if (!record) throw apiError('NOT_FOUND', 'Provisioning operation unavailable.');
      return progress(record);
    },
    authorizeTenant: company,
  };
}
