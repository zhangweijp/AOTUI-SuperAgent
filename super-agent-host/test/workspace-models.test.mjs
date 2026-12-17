import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { provisionHostSpace } from '../src/storage/index.mjs';
import { launch, closeHost, until } from './fixtures/real-host.mjs';
import { createReviewDepartment, addReviewer } from './fixtures/office-company.mjs';
import { scriptedActors } from './fixtures/office-scripted-actors.mjs';

const assignments = [
  ['default', undefined, ['A', 'A', 'A']],
  ['planning', { companyHead: 'B', orgDesignHead: 'B' }, ['B', 'B', 'A']],
  ['execution', { generalExecutor: 'C' }, ['A', 'A', 'C']],
  ['split', { companyHead: 'B', orgDesignHead: 'B', generalExecutor: 'C' }, ['B', 'B', 'C']],
  ['reset', {}, ['A', 'A', 'A']],
];

test('workspace selections survive restart, route actual requests and carry over to new members', {timeout: 90000}, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'sa-workspace-models-')));
  const root = join(dir, 'space'), descriptor = join(dir, 'api.json');
  const actors = scriptedActors({additionalActors:['Johnny','Sofia','Tom']});
  const routes = new WeakMap();
  actors.server.prependListener('request', (req, res) => {
    const id = req.url.split('/')[1];
    routes.set(res, {path:req.url, correctCredential:req.headers.authorization === 'Bearer synthetic-model-' + id});
  });
  let host;
  t.after(async () => {
    actors.stop();
    try { if (host) await closeHost(host.owner); }
    finally {
      actors.server.closeAllConnections();
      await new Promise(resolve => actors.server.close(resolve));
      await rm(dir, {recursive:true, force:true});
    }
  });
  actors.server.listen(0,'127.0.0.1');
  await once(actors.server,'listening');
  provisionHostSpace(root);
  host = await launch(root,descriptor);
  const ids = {};
  for (const slot of ['A','B','C']) {
    const {profile} = await host.api('system/model-profiles',{operationKey:'profile-'+slot,providerId:'compatible',
      modelId:'model-'+slot,baseURL:'http://127.0.0.1:'+actors.server.address().port+'/'+slot+'/v1',apiKey:'synthetic-model-'+slot});
    ids[slot] = profile.profileId;
  }
  const spaces = {};
  for (const [name, selections] of assignments) {
    const roleModelProfileIds = selections && Object.fromEntries(Object.entries(selections).map(([role, key])=>[role, ids[key]]));
    const result = await host.api('companies',{name,operationKey:'setup-'+name,modelProfileId:ids.A,roleModelProfileIds});
    assert.equal(result.status, 'ready');
    spaces[name] = (path, body, expected) => host.api('tenants/'+result.tenantId+'/'+path,body,expected);
  }
  await closeHost(host.owner);
  host = await launch(root,descriptor);
  for (const [name, , expected] of assignments) {
    const {tenant, employees} = await spaces[name]('organization');
    const byName = Object.fromEntries(employees.map(e=>[e.name,e.modelProfile.profileId]));
    assert.deepEqual([byName.Johnny,byName.Sofia,byName.Tom], expected.map(k=>ids[k]), name);
    assert.deepEqual(tenant.staffingModels, {router:ids[expected[1]],executor:ids[expected[2]]});
  }

  for (const [name, , expected] of assignments.filter(([id]) => id === 'default' || id === 'split')) {
    const request = spaces[name], chief = actors.actor('Johnny');
    const {message} = await request('chief/messages',{operationKey:'first',content:'Review this synthetic report and plan the next steps.'});
    const route = async (actor, slot) => {
      const packet = await actor.take();
      assert.equal(packet.wire.model, 'model-'+slot);
      assert.deepEqual(routes.get(packet.res),{path:'/'+slot+'/v1/chat/completions',correctCredential:true});
    };
    await chief.demand('Owner');
    await route(chief,expected[0]);
    const title='Review '+name;
    await chief.step('Home','create_task',p=>({operation_key:'assign',title,brief:'Review the original report.',
      assignee:p.ref('Home','Tom'),origin_message:p.ref('Conversation','Owner message '+message.seq,'Owner')}),
      {refs:['assignee','origin_message']});
    const executor = actors.actor('Tom');
    await executor.demand(title);
    await route(executor,expected[2]);
    await executor.finish();

    // The organization design lead only accepts internal work. Ask for a planning
    // review via an Office message instead of assigning a customer task.
    await chief.open('Home','Sofia');
    await chief.step('OrganizationDetail','open_dm',()=>({}),{name:'Sofia'});
    await chief.step('Conversation','send_message',()=>({operation_key:'plan',content:'Review the staffing plan.',
      request_attention:true}),{name:'Sofia'});
    const planner = actors.actor('Sofia');
    await planner.demand('Johnny');
    await route(planner,expected[1]);
    await planner.finish();
    await chief.finish();
    await until(()=>request('governance/host'), s=>s.capacity.activeRuns===0, 'All scripted requests completed');
  }

  // No explicit choice uses the workspace defaults. An explicit choice always wins.
  const request = spaces.split;
  const department = await createReviewDepartment(request,{ operationKey:'unit',name:'Reports',headName:'New lead' });
  const hire = await addReviewer(request,{ operationKey:'hire',unitId:department.unitId,name:'New reviewer' });
  const override = await addReviewer(request,{operationKey:'other',unitId:department.unitId,name:'Other',modelProfileId:ids.A});
  const {employees} = await request('organization');
  for (const [person,slot] of [[department,'B'],[hire,'C'],[override,'A']]) {
    assert.equal(employees.find(e=>e.employeeId===person.employeeId).modelProfile.profileId,ids[slot]);
  }
  await request('organization/employees',{operationKey:'invalid',name:'Bad override',positionId:hire.positionId,modelProfileId:''},400);
});
