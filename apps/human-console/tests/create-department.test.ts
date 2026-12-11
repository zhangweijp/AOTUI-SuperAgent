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
