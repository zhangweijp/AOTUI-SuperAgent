import { randomUUID } from 'node:crypto';
import { modelEndpoint, publicProfile } from '../model/profiles.mjs';
import { apiError } from './http.mjs';

const owner = 'human:local';
const roles = [
  { slot: 'chief', role: 'chief', instructions: '你是 Chief Router，代表公司对接所有者。阅读原私聊的目标、执行范围和获准使用的材料。所有者要求你亲自办理时，由你完成并在原私聊给出成果；指定负责人或限制转交时，遵从该安排。其余工作由你判断是否委托部门。委托时，从提出目标的那条人类消息建立根任务。验收时逐项核对原请求；若只收到了目录、摘要或完成承诺，向部门说明还需补齐什么。通过后，把请求人能直接使用的成果正式交付到原私聊。公司主动发起的事务可以建内部根任务。' },
  { slot: 'router', role: 'department_router', instructions: '你负责部门。根据任务拆分工作，逐项对照验收要求和获准使用的来源审查员工成果。关键结论应能追溯到具体单据、记录或其他原始依据。依据不够时向员工指出缺项并退回修订。验收后提交部门自己的判断，同时附上请求人要使用的成果正文或可直接打开的成品。上级应能凭该提交核验结论、使用成果。' },
  { slot: 'executor', role: 'executor', instructions: '你是执行员工。阅读当前任务的要求和版本，用获准使用的材料完成交付。把关键结论与具体来源编号、记录或可核查的位置写在一起，并说明待确认事项。在同一任务中提交成果和修订。' },
];

export const now = () => new Date().toISOString();

function textField(value, label, max = 512, required = true) {
  if (typeof value !== 'string' || (required && !value.trim()) || Buffer.byteLength(value) > max || value.includes('\0')) throw apiError('VALIDATION_ERROR', 'Invalid ' + label + '.');
  return value.trim();
}

function inputForCompany(body) {
  const names = Object.fromEntries(roles.map(({ slot }) => [slot, textField(body.employeeNames?.[slot], slot + ' name', 200)]));
  return { name: textField(body.name, 'company name', 240), overview: textField(body.overview, 'overview', 8192, false),
    modelProfileId: textField(body.modelProfileId, 'model profile ID'), employeeNames: names,
    departmentName: textField(body.departmentName ?? '交付部', 'department name', 200) };
}

function allocate() {
  return { tenantId: randomUUID(), departmentId: randomUUID(), employees: Object.fromEntries(roles.map(({ slot }) =>
    [slot, { agentId: randomUUID(), employeeId: randomUUID(), desktopId: randomUUID() }])) };
}

export function companySummary(record) {
  return { tenantId: record.allocation.tenantId, name: record.input.name, overview: record.input.overview,
    status: record.status === 'ready' ? 'active' : 'provisioning_incomplete', createdAt: record.createdAt };
}

function progress(record) {
  return { operationKey: record.operationKey, tenantId: record.allocation.tenantId, stage: record.stage,
    status: record.status, error: record.error, asOf: record.updatedAt };
}

export function createCompanies({ store, office, vault, events }) {
  const inProgress = new Map();
  function company(tenantId) {
    const match = store.listProvisionings(owner).find(record => record.allocation.tenantId === tenantId && record.status === 'ready');
    if (!match) throw apiError('NOT_FOUND', 'Company unavailable.');
    return match;
  }

  async function provision(record) {
    const { operationKey, input, allocation } = record;
    const { tenantId, departmentId } = allocation;
    function advance(stage, status = 'in_progress', error = null) {
      record = store.advanceProvisioning({ principalId: owner, operationKey, stage, status, error });
    }
    try {
      const employees = roles.map(({ slot, role, instructions }) => ({
        employeeId: allocation.employees[slot].employeeId, agentId: allocation.employees[slot].agentId,
        name: input.employeeNames[slot], role, profile: instructions, departmentId: slot === 'chief' ? null : departmentId,
      }));
      await office.provisionTenant({ operationKey, tenant: { tenantId, name: input.name, overview: input.overview },
        department: { departmentId, name: input.departmentName, overview: '' }, employees });
      if (!record.stage) advance('tenant_allocated');
      const bindings = employees.map((employee, index) => {
        const { desktopId } = allocation.employees[roles[index].slot];
        const { agentId, employeeId, name, profile: instructions } = employee;
        const agent = { agentId, tenantId, desktopId, name, instructions, modelProfileId: input.modelProfileId };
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
    bootstrap() {
      const profiles = store.listModelProfiles().map(profile => publicProfile(profile, vault));
      return { hostOnline: true, hasValidModelProfile: profiles.some(profile => profile.status === 'valid'),
        modelProfiles: profiles, companies: store.listProvisionings(owner).map(companySummary), asOf: now() };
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
      const credentialRef = vault.put(body.operationKey, body.apiKey);
      const prior=optional.profileId && store.getModelProfile(optional.profileId);
      const sameCredentialAs=prior && vault.available(prior.credentialRef) && vault.resolve(prior.credentialRef)===body.apiKey ? prior.credentialRef : null;
      const record = store.putModelProfile({ operationKey: body.operationKey, providerId, modelId, baseURL, credentialRef, ...optional },sameCredentialAs);
      return { profile: publicProfile(record, vault), hasValidModelProfile: true, asOf: now() };
    },
    createCompany(_p, _q, body) {
      const { operationKey } = body;
      const input = inputForCompany(body);
      const prior = store.getProvisioning(owner, operationKey);
      if (!prior) {
        const profile = store.getModelProfile(input.modelProfileId);
        if (!profile || !vault.available(profile.credentialRef)) throw apiError('VALIDATION_ERROR', 'Choose a valid model profile.');
      }
      const record = store.beginProvisioning({ principalId: owner, operationKey, input, allocation: prior?.allocation ?? allocate() });
      if (['ready', 'failed'].includes(record.status)) return progress(record);
      if (!inProgress.has(operationKey)) inProgress.set(operationKey, provision(record).finally(() => inProgress.delete(operationKey)));
      return inProgress.get(operationKey);
    },
    provisioning({ operationKey }) {
      const record = store.getProvisioning(owner, operationKey);
      if (!record) throw apiError('NOT_FOUND', 'Provisioning operation unavailable.');
      return progress(record);
    },
    authorizeTenant: company,
  };
}
