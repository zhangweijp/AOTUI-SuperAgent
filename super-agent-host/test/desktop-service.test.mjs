import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { openOfficeService } from '@aotui/office-app/service';
import { createCompanies } from '../src/human-api/companies.mjs';
import { startHostProcess } from '../src/launcher/index.mjs';
import { modelKeyFiles } from '../src/model/profiles.mjs';
import { openHostFromParent, provisionHostSpace } from '../src/storage/index.mjs';

const launcher = fileURLToPath(new URL('../src/desktop-launch.mjs', import.meta.url));

async function start(parent) {
  const descriptor=join(parent,'human-api.json');
  const child=spawn(process.execPath,[launcher,'--data-dir',join(parent,'space'),'--descriptor',descriptor,'--free-model-test'],{stdio:['ignore','pipe','pipe']});
  const exit=once(child,'exit');
  let diagnostics='';
  child.stderr.on('data',s=>{diagnostics+=s.toString().slice(0,256);});
  const timer=AbortSignal.timeout(15000);
  try {
    const result=await Promise.race([once(child.stdout,'data',{signal:timer}).then(([b])=>b.toString()),exit.then(()=>{throw new Error('Launcher exited: '+diagnostics);})]);
    assert.equal(result,'ready\n');
    assert.equal((await stat(descriptor)).mode & 0o777,0o600);
    const {apiUrl,token}=JSON.parse(await readFile(descriptor,'utf8'));
    return { async call(path,body,credential=token) {
      const res=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-aotui-local-token':credential},
        ...(body && {body:JSON.stringify(body)})});
      return {status:res.status,data:await res.json()};
    }, async close(){child.kill('SIGTERM'); assert.equal((await exit)[0],0,diagnostics);} };
  } catch(e) {child.kill(); await exit; throw e;}
}


const fixtureMode = 'provisioning-replay-fixture';
const owner = 'human:local';
const earlierGoal = 'Review the synthetic records.';
const earlierResult = 'Reviewed the synthetic records. They agree.';
const earlierProfile = 'Reviews synthetic business records.';

async function registeredEmployee(office, store, tenantId, employee) {
  const { employeeId, agentId } = employee;
  const { incarnationId, grantId } = store.getInstallation(agentId, 'office');
  const launch = await office.prepareWorker({ tenantId, employeeId, agentId, installationId: 'office', incarnationId, grantId });
  await office.bindWorkerInstance(launch.bindingId, 'staff-history-' + employeeId);
  async function call(method, args = []) {
    const response = await fetch(launch.config.office.endpoint, { method: 'POST',
      headers: { authorization: 'Bearer ' + launch.config.office.credential, 'content-type': 'application/json' },
      body: JSON.stringify({ method, args }) });
    const reply = await response.json();
    assert.equal(reply.ok, true, reply.code);
    return reply.result;
  }
  const { registrationId } = await call('register');
  return operation => call('execute', [registrationId, operation]);
}

async function writeEarlierWork(office, store, tenantId) {
  const { people } = defaultSeats(await office.readOrganization(tenantId));
  const asChief = await registeredEmployee(office, store, tenantId, people.chief);
  const asExecutor = await registeredEmployee(office, store, tenantId, people.executor);
  await office.editOwnerOrganizationText(tenantId, { operationKey: 'edit-existing-chief',
    expectedRevision: people.chief.revision, target: { entity_type: 'employee', id: people.chief.employeeId }, text: earlierProfile });
  const { message } = await office.sendChiefMessage(tenantId, { operationKey: 'earlier-owner-goal', content: earlierGoal });
  const task = await asChief({ kind: 'create_task', input: { operationKey: 'earlier-task', title: 'Earlier review',
    brief: 'Compare records.', assignee: { entity_type: 'employee', id: people.executor.employeeId },
    originMessage: { entity_type: 'message', id: message.messageId } } });
  const submitted = await asExecutor({ kind: 'update_task', observed: task,
    command: { kind: 'submit_work', operationKey: 'earlier-draft', result: 'Records agree.' } });
  const accepted = await asChief({ kind: 'update_task', observed: submitted,
    command: { kind: 'review_work', operationKey: 'earlier-review', decision: 'accept' } });
  const sent = await asChief({ kind: 'send_message', conversationId: message.conversationId, observed: message.seq,
    input: { operationKey: 'earlier-delivery', content: earlierResult, requestAttention: false,
      deliveryFor: { entity_type: 'task', id: accepted.taskId } } });
  assert.ok(sent.receiptId);
}

async function prepareReplay(companies, store, office, vault, events) {
  const makeProfile = operationKey => companies.modelProfile({}, {}, {
    operationKey, providerId: 'fixture-local', modelId: operationKey, baseURL: 'http://127.0.0.1:1/v1', apiKey: 'loopback-fixture',
  }).profile;
  const primary = makeProfile('primary-model'), alternate = makeProfile('alternate-model');
  const input = { name: 'Synthetic company', overview: 'Only controlled records.', timezone: 'UTC', modelProfileId: primary.profileId,
    employeeNames: { companyHead: '乔', orgDesignHead: '林', generalExecutor: '元' },
    roleModelProfileIds: { companyHead: alternate.profileId } };
  const missing = createCompanies({ store, events, vault: { ...vault, available: () => false },
    office: { provisionTenant: () => assert.fail('Cannot allocate a company without a usable profile') } });
  assert.throws(() => missing.createCompany({}, {}, { ...input, operationKey: 'missing-profile' }), { code: 'VALIDATION_ERROR' });
  assert.equal(store.getProvisioning(owner, 'missing-profile'), null);

  const ready = await companies.createCompany({}, {}, { ...input, operationKey: 'ready-company' });
  assert.equal(ready.status, 'ready');
  const scope = { tenantId: ready.tenantId };
  const { people, rapid } = defaultSeats(await office.readOrganization(ready.tenantId));
  const staffKey = 'hire-one';
  const hire = { positionId: people.executor.positionId, name: 'Additional employee', modelProfileId: alternate.profileId };
  const loseStaffReply = createCompanies({ store, vault, events, office: { ...office, async addEmployeeToPosition(...args) {
    const plan = store.staffingReservation('employee', ready.tenantId, staffKey);
    assert.equal(args[1].employee.employeeId, plan.allocation.employeeId);
    assert.equal(args[1].binding.grantId, plan.allocation.applications.office.grantId);
    assert.equal(store.getAgent(plan.allocation.agentId).enabled, false);
    await office.addEmployeeToPosition(...args);
    throw Error('Lost employee receipt after commit');
  } } });
  await assert.rejects(loseStaffReply.addExecutor(scope, {}, { ...hire, operationKey: staffKey }), /Lost employee receipt/);
  const staff = store.staffingReservation('employee', ready.tenantId, staffKey);
  assert.equal((await office.readOrganization(ready.tenantId)).employees.filter(e=>e.employeeId===staff.allocation.employeeId).length,1);
  assert.equal(store.getAgent(staff.allocation.agentId).enabled,false);

  const pending = { operationKey: 'pending-position', unitId: rapid.unitId, name: 'Pending employee',
    positionName: 'Reviewer', positionBrief: 'Review the signed records.', modelProfileId: alternate.profileId };
  const loseStaffRequest = createCompanies({ store, vault, events, office: { ...office, async addPositionWithStaff() {
    throw Error('Lost the request before the Office commit');
  } } });
  await assert.rejects(loseStaffRequest.addExecutor(scope, {}, pending), /Lost the request before/);
  const reserved = store.staffingReservation('position', ready.tenantId, pending.operationKey);
  assert.ok(!(await office.readOrganization(ready.tenantId)).positions.some(position=>position.positionId===reserved.allocation.positionId));
  assert.equal(store.getAgent(reserved.allocation.agentId).enabled,false);

  const department = { operationKey: staffKey, name: 'Research', headName: 'Research lead',
    charterBody: 'Verify new evidence.', positionName: 'Evidence lead', positionBrief: 'Validate new records.', modelProfileId: primary.profileId };
  const loseDeptReply = createCompanies({ store, vault, events, office: { ...office, async createUnitWithStaff(...args) {
    const plan = store.staffingReservation('department', ready.tenantId, staffKey);
    assert.equal(args[1].deferAvailability,true);
    assert.equal(args[1].unitId, plan.allocation.unitId);
    assert.equal(args[1].employee.employeeId, plan.allocation.employeeId);
    await office.createUnitWithStaff(...args);
    throw Error('Lost department receipt after commit');
  } } });
  await assert.rejects(loseDeptReply.createDepartment(scope, {}, department), /Lost department receipt/);
  const held = store.staffingReservation('department',ready.tenantId,staffKey);
  assert.equal((await office.readOrganization(ready.tenantId)).orgUnits.find(u=>u.unitId===held.allocation.unitId).headReady,false);
  await writeEarlierWork(office, store, ready.tenantId);

  const loseCompanyReply = createCompanies({ store, vault, events, office: { ...office, async provisionTenant(request) {
    const record = store.getProvisioning(owner, request.operationKey);
    assert.equal(record.stage, null);
    for (const [slot, employee] of Object.entries(record.allocation.employees)) {
      assert.equal(employee.employeeId, request.employees[slot].employeeId);
      assert.equal(store.getAgent(employee.agentId).enabled, false);
    }
    await office.provisionTenant(request);
    throw Error('Lost company receipt after commit');
  } } });
  const incomplete = await loseCompanyReply.createCompany({}, {}, { ...input, operationKey: 'unknown-company' });
  assert.equal(incomplete.status, 'unknown');
  assert.equal((await office.readOrganization(incomplete.tenantId)).employees.length, 3);
  assert.ok(store.listAgents(incomplete.tenantId).every(agent=>!agent.enabled));

  store.beginProvisioning({ principalId: owner, operationKey: 'damaged-company', input,
    allocation: { tenantId: randomUUID(), employees: {} } });
  assert.equal((await companies.createCompany({}, {}, { ...input, operationKey: 'damaged-company' })).status, 'failed');
}

async function resumeReplay(companies, store, office, vault, events) {
  const ready = store.getProvisioning(owner, 'ready-company');
  const { tenantId } = ready.allocation;
  const scope = { tenantId };
  const denied = createCompanies({ store, office, events, vault: { ...vault, available: () => false } });
  const messages = () => office.listChiefMessages(tenantId).then(result=>result.items);
  assert.deepEqual(await companies.recoverDepartments(),[]);
  const recovered = store.staffingReservation('department',tenantId,'hire-one');
  assert.equal(recovered.ready,true);
  assert.equal((await office.readOrganization(tenantId)).orgUnits.find(u=>u.unitId===recovered.allocation.unitId).headReady,true);
  const before = await messages();
  assert.deepEqual(before.map(message=>message.content), [earlierGoal, earlierResult]);
  const onlyTask = (await office.listTasks(tenantId)).items[0];
  const approved = (await office.readTask(tenantId, onlyTask.taskId)).task.deliveryReceipt;
  assert.equal(approved.deliveryMessageId, before[1].messageId);
  assert.equal((await denied.createCompany({}, {}, { ...ready.input, operationKey: 'ready-company' })).status, 'ready');
  assert.deepEqual(await messages(), before);
  assert.deepEqual((await office.readTask(tenantId, onlyTask.taskId)).task.deliveryReceipt, approved);
  assert.equal(defaultSeats(await office.readOrganization(tenantId)).people.chief.profile, earlierProfile);

  for (const [kind, operationKey, method] of [
    ['employee', 'hire-one', 'addExecutor'], ['position', 'pending-position', 'addExecutor'], ['department', 'hire-one', 'createDepartment'],
  ]) {
    const saved = store.staffingReservation(kind, tenantId, operationKey);
    const { employeeId, agentId, positionId, unitId } = saved.allocation;
    const { apps, ...input } = saved.input;
    const replay = { ...input, operationKey, ...(kind !== 'employee' && { apps }) };
    const result = await companies[method](scope, {}, replay);
    assert.deepEqual(result, { employeeId, agentId, positionId, unitId });
    assert.deepEqual(await denied[method](scope, {}, replay), result);
    assert.equal(store.getAgent(agentId).enabled, true);
    assert.equal(store.getInstallation(agentId, 'office').grantId, saved.allocation.applications.office.grantId);
    const organization = await office.readOrganization(tenantId);
    assert.equal(organization.employees.filter(employee=>employee.employeeId===employeeId && employee.positionId===positionId).length,1);
    assert.equal(organization.positions.filter(position=>position.positionId===positionId && position.unitId===unitId).length,1);
  }
  assert.equal((await office.readOrganization(tenantId)).employees.length,6);

  const previous = store.getProvisioning(owner, 'unknown-company');
  const body = { ...previous.input, operationKey: 'unknown-company' };
  assert.throws(() => denied.createCompany({}, {}, body), { code: 'VALIDATION_ERROR' });
  assert.throws(() => companies.createCompany({}, {}, { ...body, name: 'Other company' }), { publicCode: 'IDEMPOTENCY_CONFLICT' });
  assert.deepEqual(store.getProvisioning(owner, 'unknown-company'), previous);
  const restored = await companies.createCompany({}, {}, body);
  assert.equal(restored.tenantId, previous.allocation.tenantId);
  assert.equal(restored.status, 'ready');
  assert.deepEqual(store.getProvisioning(owner, 'unknown-company').allocation, previous.allocation);
  const organization = await office.readOrganization(restored.tenantId);
  assert.equal(organization.employees.length, 3);
  for (const [slot, allocated] of Object.entries(previous.allocation.employees)) {
    assert.ok(organization.employees.some(employee=>employee.employeeId===allocated.employeeId && employee.agentId===allocated.agentId));
    const agent = store.getAgent(allocated.agentId);
    assert.equal(agent.desktopId,allocated.desktopId);
    assert.equal(agent.modelProfileId,body.roleModelProfileIds[slot] ?? body.modelProfileId);
    assert.equal(agent.enabled,true);
    const expectedApps = slot==='companyHead' ? ['memory','office'] : ['office'];
    assert.deepEqual(store.listInstallations(allocated.agentId).map(row=>row.installationId).sort(),expectedApps);
    for (const appId of expectedApps) {
      assert.equal(store.getInstallation(allocated.agentId,appId).grantId,allocated.applications[appId].grantId);
    }
  }
  const damaged = store.getProvisioning(owner, 'damaged-company');
  assert.equal((await companies.createCompany({}, {}, { ...damaged.input, operationKey: 'damaged-company' })).status,'failed');
  await assert.rejects(office.readOrganization(damaged.allocation.tenantId), { code: 'NOT_FOUND' });
}

async function provisioningReplayFixture(root, phase) {
  const store = await openHostFromParent(root);
  let office;
  try {
    office = await openOfficeService({ dbPath: join(root, 'office.sqlite'), spaceId: store.spaceId,
      hostEpoch: store.hostEpoch, launchId: store.launchId });
    const vault = modelKeyFiles(root), events = { invalidate() {} };
    const companies = createCompanies({ store, office, vault, events });
    const run = phase === 'prepare' ? prepareReplay : resumeReplay;
    await run(companies, store, office, vault, events);
  } finally {
    try { await office?.close(); } finally { store.close(); }
  }
}

function defaultSeats(organization) {
  const root = organization.orgUnits.find(unit=>unit.parentId===null);
  const design = organization.orgUnits.find(unit=>unit.systemRole==='org_design');
  const rapid = organization.orgUnits.find(unit=>unit.systemRole==='rapid_response');
  const byId = id=>organization.employees.find(employee=>employee.employeeId===id);
  return { root, design, rapid, people:{ chief:byId(root.headEmployeeId), design:byId(design.headEmployeeId),
    executor:organization.employees.find(employee=>employee.unitId===rapid.unitId && employee.positionId!==undefined) } };
}

if(process.argv[2]===fixtureMode) {
  try { await provisioningReplayFixture(process.argv[3],process.argv[4]); }
  finally { process.disconnect(); }
} else {
test('blank desktop launch, provision replay, tenant isolation, Chief DM and reopen use durable stores', {timeout:45000}, async()=>{
  const parent=await realpath(await mkdtemp(join(tmpdir(),'aotui-first-use-')));
  let server;
  try {
    server=await start(parent);
    assert.equal((await server.call('system/bootstrap-status',null,'invalid')).status,403);
    const boot=await server.call('system/bootstrap-status'); assert.equal(boot.status,200); assert.deepEqual(boot.data.companies,[]);
    assert.equal(boot.data.supportsRoleModelProfileIds,true);
    const response=await server.call('system/model-profiles',{operationKey:'first-profile',providerId:'fixture-local',modelId:'test-model',
      baseURL:'http://127.0.0.1:1/v1',apiKey:'synthetic-local-test-value'});
    assert.equal(response.status,200,JSON.stringify(response.data)); assert.equal(response.data.profile.status,'valid');
    assert.deepEqual((await server.call('system/bootstrap-status')).data.modelAssignments[response.data.profile.profileId],[]);
    assert.ok(!JSON.stringify(response.data).includes('synthetic-local-test-value'));
    const input={operationKey:'first-company',name:'验收公司',overview:'本地联调',modelProfileId:response.data.profile.profileId,
      employeeNames:{companyHead:'乔',orgDesignHead:'林',generalExecutor:'元'}};
    const key='rejected-company';
    const selected={...input,operationKey:key,roleModelProfileIds:{companyHead:input.modelProfileId}};
    assert.equal((await server.call('companies',selected,'invalid')).status,403);
    for (const roleModelProfileIds of [null,[],{owner:input.modelProfileId},{orgDesignHead:''},{generalExecutor:'missing-model-profile'}]) {
      const r=await server.call('companies',{...selected,roleModelProfileIds});
      assert.equal(r.status,400);
      assert.equal(r.data.error.code,'VALIDATION_ERROR');
    }
    assert.equal((await server.call('companies/provisioning/'+key)).status,404);
    assert.deepEqual((await server.call('system/bootstrap-status')).data.companies,[]);
    const pair=await Promise.all([server.call('companies',input),server.call('companies',input)]);
    assert.equal(pair[0].data.status,'ready',JSON.stringify(pair[0].data)); assert.equal(pair[0].data.tenantId,pair[1].data.tenantId);
    const tenant=pair[0].data.tenantId; const url='tenants/'+tenant+'/';
    assert.equal((await server.call('companies',{...input,roleModelProfileIds:{}})).data.tenantId,tenant);
    assert.equal((await server.call('companies',{...input,name:'另一家公司'})).status,409);
    assert.equal((await server.call('tenants/no-such-company/tasks')).status,404);
    const org=await server.call(url+'organization');
    const { people, root, design, rapid } = defaultSeats(org.data);
    assert.deepEqual(Object.values(people).map(employee=>employee.displayName),['乔','林','元']);
    assert.equal(rapid.headEmployeeId,root.headEmployeeId);
    assert.equal(people.design.unitId,design.unitId);
    const host=await server.call(url+'governance/host');
    const chief=host.data.agents.find(a=>a.agentId===people.chief.agentId);
    assert.deepEqual(chief.appGrants.map(row=>row.installationId).sort(),['memory','office']);
    assert.ok(host.data.agents.filter(a=>a.agentId!==chief.agentId).every(a=>
      a.appGrants.length===1 && a.appGrants[0].installationId==='office'));
    const control=await server.call(url+'governance/host/actions',{operationKey:'pause',agentId:chief.agentId,action:'pause',reason:'验证冷态可靠收信',expectedControlRevision:chief.operationalControl.controlRevision});
    assert.equal(control.status,200,JSON.stringify(control.data));
    assert.deepEqual((await server.call('system/bootstrap-status')).data.modelAssignments[response.data.profile.profileId],
      [{name:input.name,employeeCount:3}], 'a paused Chief still uses the shared model');
    const reused = await server.call('companies',{...input,name:'different company'});
    assert.equal(reused.status,409);
    assert.equal(reused.data.error.code,'IDEMPOTENCY_CONFLICT');
    const stale = await server.call(url+'governance/host/actions',{operationKey:'stale-control',agentId:chief.agentId,action:'resume',reason:'复核旧版本',expectedControlRevision:chief.operationalControl.controlRevision});
    assert.equal(stale.status,409);
    assert.equal(stale.data.error.code,'REVISION_CONFLICT');
    const msg={operationKey:'first-msg',content:'请整理本周交付。'};
    const delivered=await server.call(url+'chief/messages',msg);
    assert.equal(delivered.status,200);
    const repeat=await server.call(url+'chief/messages',msg); assert.equal(repeat.data.message.messageId,delivered.data.message.messageId);
    let state;
    for(let i=0;i<50;i++){state=(await server.call(url+'chief/messages')).data.items[0]?.dispatchState;
      if(state==='host_accepted') break; await new Promise(r=>setTimeout(r,80));}
    assert.equal(state,'host_accepted');
    assert.deepEqual((await server.call(url+'tasks')).data.items,[]);
    await server.close(); server=undefined;
    server=await start(parent);
    const replay=await server.call('companies/provisioning/'+input.operationKey);
    assert.equal(replay.data.tenantId,tenant);
    const history=await server.call(url+'chief/messages');
    assert.equal(history.data.items.length,1); assert.equal(history.data.items[0].messageId,delivered.data.message.messageId);
    assert.equal((await server.call(url+'governance/host')).data.agents.find(a=>a.agentId===chief.agentId).pendingAttentionCount,1);
  } finally {try {await server?.close();} finally {await rm(parent,{recursive:true,force:true});}}
});

test('Owner company metadata stays current across both displays, conflicts and Host reopen', {timeout:45000}, async()=>{
  const parent=await realpath(await mkdtemp(join(tmpdir(),'aotui-company-metadata-')));
  let server;
  try {
    server=await start(parent);
    const {data:{profile}}=await server.call('system/model-profiles',{operationKey:'metadata-model',providerId:'fixture-local',
      modelId:'metadata-example',baseURL:'http://127.0.0.1:1/v1',apiKey:'synthetic-local-metadata'});
    const seed={operationKey:'original-company',name:'Initial company',overview:'Original brief',modelProfileId:profile.profileId,
      employeeNames:{companyHead:'Chief',orgDesignHead:'Supervisor',generalExecutor:'Executor'}};
    const {data:{tenantId}}=await server.call('companies',seed);
    const {data:{tenantId:other}}=await server.call('companies',{...seed,operationKey:'other-company',name:'Other company'});
    const base='tenants/'+tenantId+'/', route=base+'organization/company';
    const first={operationKey:'company-title',expectedRevision:1,name:'Finance group',overview:'Review actual invoices.'};
    assert.equal((await server.call(route,first,'invalid')).status,403);
    assert.equal((await server.call('tenants/no-such-tenant/organization/company',first)).status,404);
    const original=(await server.call(base+'organization')).data;
    const changed=await server.call(route,{...first,tenantId:other});
    assert.equal(changed.status,200,JSON.stringify(changed.data));
    assert.deepEqual({name:changed.data.name,overview:changed.data.overview,revision:changed.data.revision},
      {name:first.name,overview:first.overview,revision:2});
    const conflict=await server.call(route,{...first,operationKey:'stale-title'});
    assert.equal(conflict.status,409);assert.equal(conflict.data.error.code,'REVISION_CONFLICT');
    const reused=await server.call(route,{...first,name:'Different intent'});
    assert.equal(reused.status,409);assert.equal(reused.data.error.code,'IDEMPOTENCY_CONFLICT');
    const second={...first,operationKey:'final-title',expectedRevision:2,name:'Invoice reviews'};
    assert.equal((await server.call(route,second)).data.revision,3);
    assert.deepEqual((await server.call(route,first)).data,changed.data);
    const current=(await server.call(base+'organization')).data;
    assert.equal(current.tenant.name,second.name);
    assert.deepEqual(current.employees.map(e=>e.agentId).sort(),original.employees.map(e=>e.agentId).sort());
    assert.equal((await server.call(base+'overview')).data.tenant.name,second.name);
    assert.equal((await server.call('tenants/'+other+'/organization')).data.tenant.name,'Other company');
    const { people: { executor }, rapid } = defaultSeats(current);
    const textRoute=base+'organization/text';
    const editDept={operationKey:'department-overview',expectedRevision:rapid.revision,text:'New department background.',
      target:{entity_type:'org_unit',id:rapid.unitId}};
    const editProfile={operationKey:'ordinary-profile',expectedRevision:1,text:'  Ordinary study background.  ',
      target:{entity_type:'employee',id:executor.employeeId}};
    assert.equal((await server.call('tenants/'+other+'/organization/text',editProfile)).status,404);
    assert.equal((await server.call(textRoute,editProfile,'invalid')).status,403);
    assert.equal((await server.call(textRoute,{...editProfile,target:{entity_type:'org_unit',id:executor.employeeId}})).status,404);
    assert.equal((await server.call(textRoute,{...editProfile,target:{entity_type:'position',id:executor.employeeId}})).status,400);
    for(const edit of [editDept,editProfile]) assert.deepEqual((await server.call(textRoute,edit)).data,{revision:2});
    const updateAgain=await server.call(textRoute,{...editProfile,operationKey:'profile-again'});
    assert.equal(updateAgain.status,409); assert.equal(updateAgain.data.error.code,'REVISION_CONFLICT');
    assert.deepEqual((await server.call(textRoute,editProfile)).data,{revision:2});
    const agent=(await server.call(base+'organization/employees/'+executor.employeeId)).data.profile;
    assert.equal(agent.bioOrInstructionsSummary,editProfile.text);
    assert.equal(agent.agentId,executor.agentId);
    const addRoute=base+'organization/employees';
    const joinTeam={operationKey:'local-new-hire',name:'New executor',positionId:executor.positionId,modelProfileId:profile.profileId};
    assert.equal((await server.call(addRoute,joinTeam,'invalid')).status,403);
    assert.equal((await server.call('tenants/'+other+'/organization/employees',joinTeam)).status,404);
    const pair=await Promise.all([server.call(addRoute,{...joinTeam,role:'chief'}),server.call(addRoute,joinTeam)]);
    assert.equal(pair[0].status,200,JSON.stringify(pair[0].data));
    assert.deepEqual(pair[0].data,pair[1].data);
    const changedStaffing = await server.call(addRoute, { operationKey: joinTeam.operationKey, unitId: rapid.unitId,
      positionName: 'Changed position', positionBrief: 'Different responsibilities.', name: joinTeam.name, modelProfileId: profile.profileId });
    assert.equal(changedStaffing.status,409);
    assert.equal(changedStaffing.data.error.code,'IDEMPOTENCY_CONFLICT');
    const newlyBound=(await server.call(base+'organization/employees/'+pair[0].data.employeeId)).data.profile;
    assert.equal(newlyBound.positionId,executor.positionId);
    assert.equal(newlyBound.isCompanyHead,false);
    assert.equal(newlyBound.modelProfile.profileId,profile.profileId);
    assert.equal(newlyBound.bioOrInstructionsSummary,'');
    const full=(await server.call(base+'organization')).data;
    assert.equal(full.employees.filter(e=>e.employeeId===newlyBound.employeeId).length,1);
    const hireState=async()=>(await server.call(base+'governance/host')).data.agents.find(row=>row.agentId===newlyBound.agentId);
    const hire=await hireState(), grant=hire.appGrants.find(row=>row.installationId==='office');
    const revoked=await server.call(base+'governance/host/actions',{operationKey:'new-hire-office-revoke',agentId:hire.agentId,
      action:'revoke_app_grant',reason:'Synthetic authorization change after completed hire',
      expectedControlRevision:hire.operationalControl.controlRevision,installationId:'office',grantId:grant.grantId});
    assert.equal(revoked.status,200,JSON.stringify(revoked.data));
    assert.deepEqual((await server.call(addRoute,joinTeam)).data,pair[0].data);
    assert.equal((await hireState()).appGrants.find(row=>row.installationId==='office').status,'revoked');
    await server.close();server=undefined;
    server=await start(parent);
    const {data:{companies,modelAssignments}}=await server.call('system/bootstrap-status');
    assert.deepEqual(modelAssignments[profile.profileId].sort((a,b)=>a.name.localeCompare(b.name)),
      [{name:second.name,employeeCount:4},{name:'Other company',employeeCount:3}]);
    assert.deepEqual(companies.find(c=>c.tenantId===tenantId),current.tenant);
    assert.deepEqual((await server.call(route,first)).data,changed.data);
    assert.equal((await server.call('companies',seed)).data.tenantId,tenantId);
    const reopened=(await server.call(base+'organization')).data;
    assert.equal(reopened.tenant.name,second.name);
    assert.equal(reopened.orgUnits.find(unit=>unit.unitId===rapid.unitId).overview,editDept.text);
    const reopenedProfile=(await server.call(base+'organization/employees/'+executor.employeeId)).data.profile;
    assert.equal(reopenedProfile.profileRevision,2);
    assert.equal(reopenedProfile.bioOrInstructionsSummary,editProfile.text);
    assert.deepEqual((await server.call(addRoute,joinTeam)).data,pair[0].data);
  } finally {try {await server?.close();} finally {await rm(parent,{recursive:true,force:true});}}
});

test('Owner creates a department with exactly its supervisor from the local API', {timeout:45000}, async()=>{
  const parent=await realpath(await mkdtemp(join(tmpdir(),'aotui-department-owner-')));
  let server;
  try {
    server=await start(parent);
    const model=async key=>(await server.call('system/model-profiles',{operationKey:key,providerId:'fixture-local',
      modelId:key,baseURL:'http://127.0.0.1:1/v1',apiKey:'synthetic-'+key})).data.profile.profileId;
    const defaultModel=await model('starter-model'), departmentModel=await model('new-department-model');
    const seed={operationKey:'initial-company',name:'Sample',overview:'Internal data only',modelProfileId:defaultModel,
      employeeNames:{companyHead:'Chief',orgDesignHead:'First supervisor',generalExecutor:'First executor'}};
    const {data:{tenantId}}=await server.call('companies',seed);
    const base='tenants/'+tenantId+'/', org=base+'organization', route=org+'/departments';
    const input={operationKey:'create-new-dept',name:'Research department',headName:'Research supervisor',
      charterBody:'Verify new evidence.',positionName:'Research lead',positionBrief:'Review evidence independently.',
      apps:['office','memory'],modelProfileId:departmentModel};
    async function roster() {
      const {data}=await server.call(org);
      // Times represent the live read, not saved organization state.
      return JSON.parse(JSON.stringify(data,(key,value)=>key==='asOf'?undefined:value));
    }
    const before=await roster();
    assert.equal(before.canCreateDepartment,true);
    assert.equal((await server.call(route,input,'invalid')).status,403);
    assert.equal((await server.call('tenants/missing/organization/departments',input)).status,404);
    assert.equal((await server.call(route,{...input,modelProfileId:'unavailable'})).status,400);
    assert.deepEqual((await roster()).orgUnits,before.orgUnits);
    const [a,b]=await Promise.all([server.call(route,input),server.call(route,input)]);
    assert.equal(a.status,200,JSON.stringify(a.data));
    assert.deepEqual(b,a);
    const {unitId,positionId,employeeId,agentId}=a.data;
    const current=await roster();
    assert.equal(current.orgUnits.length,4);
    assert.deepEqual(current.orgUnits.filter(unit=>unit.unitId!==unitId),before.orgUnits);
    assert.deepEqual(current.employees.filter(employee=>employee.unitId===unitId).map(employee=>employee.employeeId),[employeeId]);
    const fresh=current.orgUnits.find(unit=>unit.unitId===unitId);
    assert.equal(fresh.name,input.name);
    assert.equal(fresh.overview,'');
    assert.equal(fresh.headEmployeeId,employeeId);
    assert.equal(fresh.charterBody,input.charterBody);
    const {data:{profile}}=await server.call(org+'/employees/'+employeeId);
    assert.equal(profile.agentId,agentId);
    assert.equal(profile.positionId,positionId);
    assert.equal(profile.displayName,input.headName);
    assert.deepEqual(profile.managedUnitIds,[unitId]);
    assert.equal(profile.modelProfile.profileId,departmentModel);
    assert.equal(profile.bioOrInstructionsSummary,'');
    const {data:{agents}}=await server.call(base+'governance/host');
    const chiefId = current.employees.find(row=>row.isCompanyHead).agentId;
    const onlyPublicationPending = agent => agent.agentId === chiefId
      ? [0, 1].includes(agent.pendingAttentionCount) : agent.pendingAttentionCount === 0;
    assert.ok(agents.every(onlyPublicationPending));
    assert.deepEqual(agents.find(agent=>agent.agentId===agentId).appGrants.map(row=>row.installationId).sort(),['memory','office']);
    assert.equal((await server.call(route,{...input,name:'Different intent'})).status,409);
    const roleRoute=org+'/role-kinds';
    const roleInput={operationKey:'new-role',name:'Evidence analyst',instruction:'Use authorized evidence.',workLoop:'Verify, then report.'};
    const [role,replayedRole]=await Promise.all([server.call(roleRoute,roleInput),server.call(roleRoute,roleInput)]);
    assert.equal(role.status,200);
    assert.ok(role.data.roleKindId);
    assert.deepEqual(replayedRole,role);
    assert.equal((await server.call(roleRoute,{...roleInput,workLoop:'Different behavior.'})).data.error.code,'IDEMPOTENCY_CONFLICT');
    await server.close();server=undefined;
    server=await start(parent);
    assert.deepEqual(await server.call(route,input),a);
    assert.deepEqual(await server.call(roleRoute,roleInput),role);
    assert.equal((await roster()).roleKinds.filter(row=>row.name===roleInput.name).length,1);
    assert.deepEqual((await roster()).orgUnits,current.orgUnits);
    assert.equal(current.canRenameOrganization,true);
    const {data:{profile:reopened}}=await server.call(org+'/employees/'+employeeId);
    const rename={operationKey:'rename-supervisor',target:{entity_type:'employee',id:employeeId},name:'Research lead',expectedRevision:reopened.profileRevision};
    const renameRoute=org+'/names';
    assert.equal((await server.call(renameRoute,rename,'invalid')).status,403);
    assert.equal((await server.call(renameRoute,{...rename,target:{...rename.target,id:'unknown'}})).status,404);
    assert.equal((await server.call(renameRoute,{...rename,name:''})).status,400);
    const renamed=await server.call(renameRoute,rename);
    assert.deepEqual(renamed,{status:200,data:{revision:2}});
    assert.equal((await server.call(renameRoute,{...rename,name:'Changed'})).status,409);
    assert.equal((await server.call(renameRoute,{...rename,operationKey:'late'})).status,409);
    const renameDept={operationKey:'rename-department',target:{entity_type:'org_unit',id:unitId},name:'Evidence lab',expectedRevision:fresh.revision};
    assert.equal((await server.call(renameRoute,renameDept)).status,403);
    assert.equal((await server.call(org+'/units/'+unitId+'/charter')).data.body,input.charterBody);
    await server.close();server=undefined;
    server=await start(parent);
    assert.deepEqual(await server.call(renameRoute,rename),renamed);
    assert.deepEqual(await server.call(route,input),a);
    const latest=await roster();
    const unit=latest.orgUnits.find(row=>row.unitId===unitId);
    const renamedHead=latest.employees.find(row=>row.employeeId===unit.headEmployeeId);
    assert.equal(unit.name,input.name);
    assert.equal(renamedHead.displayName,'Research lead');
    assert.equal(renamedHead.agentId,agentId);
    const {data:{agents:subsequent}}=await server.call(base+'governance/host');
    const oldAgent=agents.find(row=>row.agentId===agentId), currentAgent=subsequent.find(row=>row.agentId===agentId);
    assert.deepEqual(currentAgent.appGrants,oldAgent.appGrants);
    assert.equal(currentAgent.operationalControl.controlRevision,oldAgent.operationalControl.controlRevision);
    assert.ok(subsequent.every(onlyPublicationPending));
    assert.deepEqual((await server.call(base+'tasks')).data.items,[]);
    assert.deepEqual((await server.call(base+'chief/messages')).data.items,[]);
  } finally {try {await server?.close();} finally {await rm(parent,{recursive:true,force:true});}}
});

test('v20 reservations and model choices survive lost Office acknowledgements and preserve existing delivery', {timeout:45000}, async()=>{
  const parent=await realpath(await mkdtemp(join(tmpdir(),'aotui-provisioning-replay-')));
  const root=join(parent,'space'), entry=fileURLToPath(import.meta.url);
  let run;
  try {
    provisionHostSpace(root);
    for (const phase of ['prepare','resume']) {
      run=startHostProcess({root,entry,args:[fixtureMode,root,phase],stdio:['ignore','ignore','pipe','ipc']});
      let diagnostics='';
      run.child.stderr.on('data',chunk=>{diagnostics=(diagnostics+chunk).slice(-6000);});
      const exit=await run.exited;
      assert.equal(exit.code,0,`${phase}: ${diagnostics}`);
      run=undefined;
    }
  } finally {
    if(run&&run.child.exitCode===null&&run.child.signalCode===null){run.child.kill('SIGKILL');await run.exited;}
    await rm(parent,{recursive:true,force:true});
  }
});
}
