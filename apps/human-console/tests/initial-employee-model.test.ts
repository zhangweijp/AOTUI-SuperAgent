import { expect, it } from 'vitest';
import { FixtureHumanApiClient } from '../src/renderer/services/fixture-client';
import { LocalHumanApiClient } from '../src/renderer/services/local-api-client';

it('addresses only the selected employee and expects the exact model and a confirmed control revision before success', async () => {
  const request = { operationKey: 'original', expectedControlRevision: 7, modelProfileId: 'original-profile', expectedProfileRevision: 4 };
  const output = { agentId: 'expected-agent', modelProfileId: request.modelProfileId, controlRevision: 8 };
  const attempts: unknown[] = [];
  const signal = new AbortController().signal;
  const client = new LocalHumanApiClient('http://127.0.0.1:43120/api/v1', async (url, requestInit) => {
    expect(String(url)).toBe('http://127.0.0.1:43120/api/v1/tenants/original%2Fcompany/organization/employees/selected%2Femployee/initial-model');
    expect(requestInit?.method).toBe('POST');
    expect(requestInit?.signal).toBe(signal);
    attempts.push(JSON.parse(String(requestInit?.body)));
    return Response.json(attempts.length === 1 ? { ...output, modelProfileId: 'not-selected' } : output);
  });
  const withExtraneous = { ...request, agentId: 'must not leave renderer', action: 'resume' };
  await expect(client.setInitialEmployeeModel('original/company','selected/employee',withExtraneous,{ signal }))
    .rejects.toMatchObject({ code:'INTERNAL_ERROR' });
  await expect(client.setInitialEmployeeModel('original/company','selected/employee',request,{signal})).resolves.toEqual(output);
  expect(attempts).toEqual([request,request]);
});

it('only exposes a never-used, paused employee; checks both revisions and replays without resuming or rebinding', async () => {
  const fx = new FixtureHumanApiClient();
  const { companies: [a,b], modelProfiles: [original] } = await fx.getBootstrapStatus();
  const department = (await fx.getOrganization(a.tenantId)).departments[0]!;
  const { employeeId, agentId } = await fx.addExecutor(a.tenantId, { operationKey:'add-for-model', departmentId:department.departmentId,
    name:'Unused fixture Executor', modelProfileId:original.profileId });
  const current = () => fx.getEmployeeInspector(a.tenantId, employeeId).then(result=>result.profile);
  const governance = (id=agentId) => fx.getGovernanceSnapshot(a.tenantId).then(snapshot=>snapshot.agents.find(x=>x.agentId===id)!);
  const control = async (action:'pause'|'resume', id=agentId)=>{
    const agent = await governance(id);
    return fx.executeHostControl(a.tenantId,{ action, agentId:id, operationKey: action+'-'+id, reason:'Synthetic paused employee',
      expectedControlRevision:agent.operationalControl.controlRevision });
  };
  expect((await current()).initialModelControlRevision).toBeUndefined();
  const { agent } = await control('pause');
  expect((await current()).initialModelControlRevision).toBe(agent.operationalControl.controlRevision);
  const router = department.router!;
  await control('pause',router.agentId);
  expect((await fx.getEmployeeInspector(a.tenantId,router.employeeId)).profile.initialModelControlRevision).toBeUndefined();

  const config = { operationKey:'configure-fixture', profileId:'target-profile', providerId:'compatible', modelId:'synthetic-first-model',
    baseURL:'http://127.0.0.1:1/v1', apiKey:'synthetic-no-network' };
  const { profile } = await fx.upsertModelProfile(config);
  const old = { operationKey:'change-config', expectedControlRevision:agent.operationalControl.controlRevision, modelProfileId:profile.profileId,
    expectedProfileRevision:profile.configurationRevision! };
  const { profile: newProfile } = await fx.upsertModelProfile({ ...config, operationKey:'update-profile', modelId:'new-synthetic-model' });
  await expect(fx.setInitialEmployeeModel(a.tenantId,employeeId,old)).rejects.toMatchObject({ code:'REVISION_CONFLICT' });
  await expect(fx.setInitialEmployeeModel(b.tenantId,employeeId,old)).rejects.toMatchObject({ code:'NOT_FOUND' });
  expect((await current()).modelProfile?.profileId).toBe(original.profileId);
  const intent = { ...old, operationKey:'change-exact-current', expectedProfileRevision:newProfile.configurationRevision! };
  const result = await fx.setInitialEmployeeModel(a.tenantId,employeeId,intent);
  expect(result).toEqual({agentId,modelProfileId:profile.profileId,controlRevision:intent.expectedControlRevision+1});
  const after = await governance();
  expect(after.operationalControl.paused).toBe(true);
  expect(after.appGrants).toEqual(agent.appGrants);
  expect((await current()).modelProfile?.modelId).toBe('new-synthetic-model');

  await control('resume');
  expect((await current()).initialModelControlRevision).toBeUndefined();
  await expect(fx.setInitialEmployeeModel(a.tenantId,employeeId,intent)).resolves.toEqual(result);
  await expect(fx.setInitialEmployeeModel(a.tenantId,employeeId,{ ...intent, modelProfileId:original.profileId }))
    .rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
  expect((await governance()).operationalControl.paused).toBe(false);
});
