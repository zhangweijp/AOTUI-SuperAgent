import { expect, it, vi } from 'vitest';
import { FixtureHumanApiClient } from '../src/renderer/services/fixture-client';
import { LocalHumanApiClient } from '../src/renderer/services/local-api-client';

const input = { operationKey: 'original-dept', name: '新的部门', routerName: '首位主管', modelProfileId: 'original-model' };
const receipt = { departmentId: 'original-department-id', employeeId: 'original-supervisor-id', agentId: 'original-agent-id' };

it('keeps the department intent exact across Console reload and a missing success receipt', async () => {
  const tenantId = 'original/company', key = 'human-console:v1:pending-department';
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k),
  });
  const posts: unknown[] = [];
  const client = new LocalHumanApiClient('http://127.0.0.1:4200/api/v1', async (url, options) => {
    expect(String(url)).toBe('http://127.0.0.1:4200/api/v1/tenants/original%2Fcompany/organization/departments');
    expect(options?.method).toBe('POST');
    posts.push(JSON.parse(String(options?.body)));
    return Response.json(posts.length === 1 ? { departmentId: receipt.departmentId } : receipt);
  });
  try {
    vi.resetModules();
    const { useUiStore } = await import('../src/renderer/stores/ui-preferences');
    const draft = { ...input, kind: 'department' as const, tenantId, unrelated: 'never saved' };
    expect(useUiStore.getState().setPendingStaffingDraft(draft)).toBe(true);
    expect(JSON.parse(values.get(key)!)).toEqual({ tenantId, ...input });
    expect(useUiStore.getState().setPendingStaffingDraft({ kind:'executor',tenantId,
      departmentId: 'other-dept', operationKey:'unrelated', name:'Unrelated', modelProfileId:'unrelated' })).toBe(false);
    await expect(client.createDepartment(tenantId, draft)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    useUiStore.getState().switchTenant('other-tenant');
    vi.resetModules();
    const { useUiStore: reopened } = await import('../src/renderer/stores/ui-preferences');
    const original = reopened.getState().pendingStaffingDraft;
    expect(original).toEqual({ tenantId, ...input, kind: 'department' });
    if (original?.kind !== 'department') throw new Error('Original department intent is missing');
    await expect(client.createDepartment(original.tenantId, original)).resolves.toEqual(receipt);
    expect(posts).toEqual([input, input]);
    expect(reopened.getState().setPendingStaffingDraft(null)).toBe(true);
    expect(values.get(key)).toBeUndefined();
  } finally { vi.unstubAllGlobals(); vi.resetModules(); }
});

it('adds exactly one department and Router with the selected model, preserving existing tenants and staff', async () => {
  const client = new FixtureHumanApiClient();
  const { companies: [a, b], modelProfiles: [model] } = await client.getBootstrapStatus();
  const [before, other] = await Promise.all([client.getOrganization(a.tenantId), client.getOrganization(b.tenantId)]);
  expect(before.canCreateDepartment).toBe(true);
  const intent = { ...input, modelProfileId: model.profileId };
  await expect(client.createDepartment(a.tenantId, input)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  const saved = await client.createDepartment(a.tenantId, intent);
  expect(await client.createDepartment(a.tenantId, intent)).toEqual(saved);
  await expect(client.createDepartment(a.tenantId, { ...intent, routerName: 'other' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  const current = await client.getOrganization(a.tenantId);
  expect(current.departments.slice(0,-1)).toEqual(before.departments);
  expect(current.departments.at(-1)).toMatchObject({ departmentId: saved.departmentId, name: input.name, overview: '', executors: [],
    router: { employeeId: saved.employeeId, agentId: saved.agentId, displayName: input.routerName, role:'department_router',
      modelProfile: { profileId: model.profileId }, activity: { hostStatus: { primary: 'Dormant' }, pendingAttentionCount: 0 } } });
  const worker = await client.getEmployeeInspector(a.tenantId, saved.employeeId);
  expect(worker.profile.bioOrInstructionsSummary).toBe('');
  expect(worker.tasks).toEqual({ asAssignee: [], asReviewer: [], cleanupResponsibilities: [] });
  expect((await client.getOrganization(b.tenantId)).departments).toEqual(other.departments);
  await expect(client.getEmployeeInspector(b.tenantId, saved.employeeId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(client.addExecutor(a.tenantId, { operationKey: intent.operationKey, name:'Should not exist',
    departmentId: saved.departmentId, modelProfileId: model.profileId })).rejects.toMatchObject({ code:'IDEMPOTENCY_CONFLICT' });
});

it('never sends a brief to a mismatched tenant or after aborting its capability read', async () => {
  const tenantId = 'scoped-tenant', controller = new AbortController();
  const body = { ...input, positionBrief: '仅审核部门已授权记录。' };
  let calls = 0;
  const client = new LocalHumanApiClient('http://127.0.0.1:4200/api/v1', async (url, opts) => {
    expect(String(url)).toBe('http://127.0.0.1:4200/api/v1/tenants/scoped-tenant/organization');
    expect(opts?.method).toBe('GET');
    calls += 1;
    if (calls === 2) controller.abort();
    return Response.json({ tenant: { tenantId: calls === 1 ? 'wrong-company' : tenantId, status: 'active' },
      supportsStaffingPositionBrief: true });
  });
  await expect(client.createDepartment(tenantId, body)).rejects.toMatchObject({ code: 'PROVISIONING_CONFLICT' });
  await expect(client.createDepartment(tenantId, body, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(calls).toBe(2);
});

it('keeps the Router and Executor briefs separate from their editable ordinary Profile and company roster', async () => {
  const client = new FixtureHumanApiClient();
  const { companies: [a, b], modelProfiles: [model] } = await client.getBootstrapStatus();
  const positionBrief = '复核本部门正式成果，不扩张权限。', modelProfileId = model.profileId;
  const org = await client.getOrganization(a.tenantId);
  expect(org.supportsStaffingPositionBrief).toBe(true);
  const intent = { ...input, modelProfileId, positionBrief };
  for (const invalid of [' ', '测试'.repeat(342), 'bad\0position']) {
    await expect(client.createDepartment(a.tenantId, { ...intent, positionBrief: invalid })).rejects
      .toMatchObject({ code: 'VALIDATION_ERROR' });
  }
  expect((await client.getOrganization(a.tenantId)).departments).toEqual(org.departments);
  const created = await client.createDepartment(a.tenantId, intent);
  await expect(client.createDepartment(a.tenantId, intent)).resolves.toEqual(created);
  await expect(client.createDepartment(a.tenantId, { ...intent, positionBrief: '新意思' })).rejects
    .toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  const executor = await client.addExecutor(a.tenantId, { operationKey: 'employee-brief', name: 'Synthetic staff',
    modelProfileId, departmentId: created.departmentId, positionBrief: '核对具体项目。' });
  const { profile } = await client.getEmployeeInspector(a.tenantId, created.employeeId);
  expect(profile).toMatchObject({ positionBrief, bioOrInstructionsSummary: '' });
  await client.editOrganizationText(a.tenantId, { operationKey: 'ordinary-employee-profile',
    expectedRevision: profile.profileRevision!, target: { entity_type: 'employee', id: created.employeeId }, text: '普通资料可以编辑。' });
  expect((await client.getEmployeeInspector(a.tenantId, created.employeeId)).profile)
    .toMatchObject({ positionBrief, bioOrInstructionsSummary: '普通资料可以编辑。' });
  expect((await client.getEmployeeInspector(a.tenantId, executor.employeeId)).profile.positionBrief).toBe('核对具体项目。');
  expect(JSON.stringify(await client.getOrganization(a.tenantId))).not.toContain(positionBrief);
  await expect(client.getEmployeeInspector(b.tenantId, created.employeeId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
});

it('leaves private Memory absent only for the selected new Router and Executor, including exact retries', async () => {
  const client = new FixtureHumanApiClient();
  const { companies: [tenant], modelProfiles: [model] } = await client.getBootstrapStatus();
  const { tenantId } = tenant;
  expect((await client.getOrganization(tenantId)).supportsStaffingMemoryOptOut).toBe(true);
  const intent = { ...input, modelProfileId: model.profileId };
  await expect(client.createDepartment(tenantId, { ...intent, memoryEnabled: true as never }))
    .rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  const department = await client.createDepartment(tenantId, { ...intent, memoryEnabled: false });
  await expect(client.createDepartment(tenantId, { ...intent, memoryEnabled: false })).resolves.toEqual(department);
  await expect(client.createDepartment(tenantId, intent)).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  const hire = { operationKey: 'only-office', departmentId: department.departmentId, name: 'Office-only employee', modelProfileId: model.profileId };
  const selected = await client.addExecutor(tenantId, { ...hire, memoryEnabled: false });
  const unchanged = await client.addExecutor(tenantId, { ...hire, operationKey: 'legacy-default', name: 'Default employee' });
  const { agents } = await client.getGovernanceSnapshot(tenantId);
  const apps = (agentId: string) => agents.find(row => row.agentId === agentId)?.appGrants.map(grant => grant.installationId);
  expect(apps(department.agentId)).toEqual(['office']);
  expect(apps(selected.agentId)).toEqual(['office']);
  expect(apps(unchanged.agentId)).toEqual(['office', 'memory']);
  expect(agents.find(row => row.agentId === selected.agentId)?.pendingAttentionCount).toBe(0);
});
