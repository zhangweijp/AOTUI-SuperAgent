import { expect, it } from 'vitest';
import { FixtureHumanApiClient } from '../src/renderer/services/fixture-client';
import { LocalHumanApiClient } from '../src/renderer/services/local-api-client';

it('sends only the original display-name request to the separate scoped route until a current revision is received', async () => {
  const tenantId = 'same/company', attempts: unknown[] = [];
  const target = { entity_type: 'department' as const, id: 'same-department', unrelated: 'not sent' };
  const request = { operationKey: 'original-name-edit', expectedRevision: 3, target, name: '最新部门名称', text: 'not sent' };
  const signal = new AbortController().signal;
  const client = new LocalHumanApiClient('http://127.0.0.1:43120/api/v1', async (url, options) => {
    expect(String(url)).toBe('http://127.0.0.1:43120/api/v1/tenants/same%2Fcompany/organization/names');
    expect(options?.method).toBe('POST');
    expect(options?.signal).toBe(signal);
    attempts.push(JSON.parse(String(options?.body)));
    return Response.json(attempts.length === 1 ? { revision: 0 } : { revision: 4 });
  });
  await expect(client.renameOrganization(tenantId, request, { signal })).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  await expect(client.renameOrganization(tenantId, request, { signal })).resolves.toEqual({ revision: 4 });
  expect(attempts).toEqual(Array.from({ length: 2 }, () => ({
    operationKey: request.operationKey, expectedRevision: 3, target: { entity_type:'department', id: target.id }, name: request.name,
  })));
});

it('shares resource revisions with ordinary text while leaving scopes, roles and current control untouched on replay', async () => {
  const fx = new FixtureHumanApiClient();
  const { companies: [a,b] } = await fx.getBootstrapStatus();
  const original = await fx.getOrganization(a.tenantId), department = original.departments[0]!;
  const other = structuredClone((await fx.getOrganization(b.tenantId)).departments);
  expect(original.canRenameOrganization).toBe(true);
  const target = { entity_type:'department' as const, id: department.departmentId };
  const rename = { operationKey:'rename-first', target, expectedRevision: department.revision!, name: '  核对部  ' };
  await expect(fx.renameOrganization(b.tenantId, rename)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(fx.renameOrganization(a.tenantId,{ ...rename, name: '名称\n第二行' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  const first = await fx.renameOrganization(a.tenantId, rename);
  expect(first.revision).toBe(rename.expectedRevision+1);
  expect((await fx.getOrganization(a.tenantId)).departments[0]).toMatchObject({ departmentId: target.id,
    name: '核对部', overview: department.overview, revision: first.revision });
  await expect(fx.editOrganizationText(a.tenantId,{ ...rename, text: 'cross-intent' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  await expect(fx.editOrganizationText(a.tenantId,{ ...rename, operationKey:'stale-text', text: 'should not commit' }))
    .rejects.toMatchObject({ code:'REVISION_CONFLICT' });
  const final = await fx.editOrganizationText(a.tenantId,{ ...rename, operationKey:'current-text', expectedRevision:first.revision, text:'原样简介\n' });
  await expect(fx.renameOrganization(a.tenantId,rename)).resolves.toEqual(first);
  expect((await fx.getOrganization(a.tenantId)).departments[0]).toMatchObject({ name: '核对部', overview:'原样简介\n', revision:final.revision });

  const employeeId=department.router!.employeeId;
  const before=(await fx.getEmployeeInspector(a.tenantId,employeeId)).profile;
  const governance=structuredClone((await fx.getGovernanceSnapshot(a.tenantId)).agents.find(e=>e.agentId===before.agentId)!);
  await fx.renameOrganization(a.tenantId,{ operationKey:'rename-employee', target:{ entity_type:'employee',id:employeeId },
    expectedRevision:before.profileRevision!,name:'新显示名' });
  expect((await fx.getEmployeeInspector(a.tenantId,employeeId)).profile).toMatchObject({ employeeId,bioOrInstructionsSummary:before.bioOrInstructionsSummary,
    agentId:before.agentId,role:before.role,departmentId:target.id,displayName:'新显示名',departmentName:'核对部' });
  const after=(await fx.getGovernanceSnapshot(a.tenantId)).agents.find(e=>e.agentId===before.agentId)!;
  expect(after.appGrants).toEqual(governance.appGrants);
  expect(after.operationalControl).toEqual(governance.operationalControl);
  expect((await fx.getOrganization(b.tenantId)).departments).toEqual(other);
});
