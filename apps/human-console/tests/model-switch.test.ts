import { expect, onTestFinished, test, vi } from 'vitest';
// @ts-expect-error The untyped Node Host is imported only for the loopback test.
import { listenHumanApi } from '../../../super-agent-host/src/human-api/http.mjs';
// @ts-expect-error The untyped Node Host is imported only for the loopback test.
import { createHumanService } from '../../../super-agent-host/src/human-api/service.mjs';
import type { EmployeeModelSwitch, RequestModelSwitchInput } from '../src/renderer/contracts/api';
import { LocalHumanApiClient } from '../src/renderer/services/local-api-client';

const tenantId = 'synthetic-company';
const employeeId = 'chief';
const agent = { tenantId, agentId: 'chief-agent', modelProfileId: 'profile-a' };
const member = { employeeId, agentId: agent.agentId, name: 'Synthetic Chief', active: true, isCompanyHead: true, managedUnitIds: ['root'] };
const path = '/tenants/' + tenantId + '/organization/employees/' + employeeId + '/model-switch';
const input: RequestModelSwitchInput = { operationKey: 'choose-b', expectedControlRevision: 4, expectedSwitchRevision: 0,
  currentProfileId: 'profile-a', currentProfileRevision: 7, modelProfileId: 'profile-b', expectedProfileRevision: 9 };

test('model switch uses the owner HTTP path, checks scope and forwards only the selected versions', async () => {
  const state: EmployeeModelSwitch = { controlRevision: 4, switchRevision: 0, currentProfileId: 'profile-a',
    currentProfileRevision: 7, status: 'available' };
  let changingPosition = false;
  const requestModelSwitch = vi.fn((_agent, selection: RequestModelSwitchInput & {employeeId: string}) => {
    const keeping = selection.modelProfileId === state.currentProfileId;
    state.switchRevision++;
    state.status = keeping ? 'available' : 'pending';
    state.targetProfileId = keeping ? undefined : selection.modelProfileId;
    return { status: state.status, modelProfileId: selection.modelProfileId };
  });
  const store = { listProvisionings: () => [{ allocation: { tenantId }, status: 'ready' }], getAgent: () => agent,
    getModelProfile: () => ({ profileId: 'profile-a', revision: 7, modelId: 'model-a', credentialRef: 'synthetic' }) };
  const office = { readOrganization: () => ({ orgUnits: [], positions: [], roleKinds: [], employees: [member] }),
    getEmployeeWork: () => ({ associatedTasks: [], tasks: {}, recentConversations: [] }) };
  const scheduler = { activity: () => ({}), modelSwitchState: () => state, requestModelSwitch, isChangingPosition: () => changingPosition };
  const events = { invalidate: vi.fn(), close: () => {} };
  const api = createHumanService({ store, office, vault: { available: () => true }, events, scheduler });
  const host = await listenHumanApi({ api, events });
  onTestFinished(() => host.close());
  const authFetch: typeof fetch = (url, opts) => {
    const headers = new Headers(opts?.headers);
    headers.set('x-aotui-local-token', host.token);
    return fetch(url, { ...opts, headers });
  };
  const client = new LocalHumanApiClient(host.apiUrl, authFetch);

  await expect(new LocalHumanApiClient(host.apiUrl).requestModelSwitch(tenantId, employeeId, input)).rejects.toMatchObject({ status: 403 });
  await expect(client.requestModelSwitch('other-company', employeeId, input)).rejects.toMatchObject({ status: 404 });
  await expect(client.requestModelSwitch(tenantId, 'other-employee', input)).rejects.toMatchObject({ status: 404 });
  await expect(client.requestModelSwitch(tenantId, employeeId, { ...input, expectedSwitchRevision: -1 }))
    .rejects.toMatchObject({ status: 400 });
  const unsolicited = { ...input, content: 'must not be passed to the scheduler' };
  const rejection = await authFetch(host.apiUrl + path, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(unsolicited) });
  expect(rejection.status).toBe(400);
  changingPosition = true;
  await expect(client.requestModelSwitch(tenantId, employeeId, input)).rejects.toMatchObject({ status: 409 });
  changingPosition = false;
  expect(requestModelSwitch).not.toHaveBeenCalled();

  await expect(client.getEmployeeInspector(tenantId, employeeId)).resolves.toMatchObject({ profile: { modelSwitch: state } });
  requestModelSwitch.mockImplementationOnce(() => {
    throw Object.assign(new Error('尚未核实目标模型容量。'), { code: 'HOST_CONFLICT', publicCode: 'MODEL_SWITCH_UNVERIFIED' });
  });
  await expect(client.requestModelSwitch(tenantId, employeeId, input))
    .rejects.toMatchObject({ status: 409, code: 'CONFLICT', message: '尚未核实目标模型容量。' });
  expect(events.invalidate).not.toHaveBeenCalled();
  await expect(client.requestModelSwitch(tenantId, employeeId, unsolicited)).resolves.toEqual({ status: 'pending', modelProfileId: 'profile-b' });
  expect(requestModelSwitch).toHaveBeenNthCalledWith(2, agent, { ...input, employeeId });
  await expect(client.getEmployeeInspector(tenantId, employeeId)).resolves.toMatchObject({ profile: {
    modelProfile: { profileId: 'profile-a' }, modelSwitch: { status: 'pending', switchRevision: 1, targetProfileId: 'profile-b' },
  } });

  const keep = { ...input, operationKey: 'keep-a', expectedSwitchRevision: 1, modelProfileId: 'profile-a', expectedProfileRevision: 7 };
  await expect(client.requestModelSwitch(tenantId, employeeId, keep)).resolves.toEqual({ status: 'available', modelProfileId: 'profile-a' });
  expect(requestModelSwitch).toHaveBeenNthCalledWith(3, agent, { ...keep, employeeId });
  await expect(client.requestModelSwitch(tenantId,employeeId,{...keep,reasoningEffort:'bad' as never}))
    .rejects.toMatchObject({status:400});
  const effort={...keep,operationKey:'change-effort',expectedSwitchRevision:2,reasoningEffort:'high' as const};
  await expect(client.requestModelSwitch(tenantId,employeeId,effort)).resolves.toEqual({status:'available',modelProfileId:'profile-a'});
  expect(requestModelSwitch).toHaveBeenNthCalledWith(4,agent,{...effort,employeeId});
  expect(events.invalidate).toHaveBeenCalledTimes(3);
  expect(events.invalidate).toHaveBeenLastCalledWith(tenantId, ['overview', 'organization', 'governance_host']);
});

test('Console does not accept an applied or mismatched receipt as a reservation', async () => {
  const transport = vi.fn()
    .mockImplementationOnce(() => Response.json({ status: 'applied', modelProfileId: 'profile-b' }))
    .mockImplementationOnce(() => Response.json({ status: 'pending', modelProfileId: 'not-selected' }));
  const client = new LocalHumanApiClient('http://127.0.0.1/api/v1', transport);
  for (let attempt = 0; attempt < 2; attempt++)
    await expect(client.requestModelSwitch(tenantId, employeeId, input)).rejects.toMatchObject({ status: 502 });
  expect(transport).toHaveBeenCalledTimes(2);
});
