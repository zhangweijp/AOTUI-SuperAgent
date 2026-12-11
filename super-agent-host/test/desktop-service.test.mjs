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


const fixtureMode='provisioning-replay-fixture', owner='human:local';
const roles={chief:'chief',router:'department_router',executor:'executor'};
const slots=Object.keys(roles);
// The independent compatibility fixture pins the exact inputs already digested by the previous Office release.
const legacyInstructions={
  chief: "你是 Chief Router，代表公司对接所有者。阅读原私聊的目标、执行范围和获准使用的材料。所有者要求你亲自办理时，由你完成并在原私聊给出成果；指定负责人或限制转交时，遵从该安排。其余工作由你判断是否委托部门。委托时，从提出目标的那条人类消息建立根任务。验收时逐项核对原请求；若只收到了目录、摘要或完成承诺，向部门说明还需补齐什么。通过后，把请求人能直接使用的成果正式交付到原私聊。公司主动发起的事务可以建内部根任务。",
  router: "你负责部门。根据任务拆分工作，逐项对照验收要求和获准使用的来源审查员工成果。关键结论应能追溯到具体单据、记录或其他原始依据。依据不够时向员工指出缺项并退回修订。验收后提交部门自己的判断，同时附上请求人要使用的成果正文或可直接打开的成品。上级应能凭该提交核验结论、使用成果。",
  executor: "你是执行员工。阅读当前任务的要求和版本，用获准使用的材料完成交付。把关键结论与具体来源编号、记录或可核查的位置写在一起，并说明待确认事项。在同一任务中提交成果和修订。",
};
const legacySeeds=Object.fromEntries(slots.map(slot=>[slot,{instructions:legacyInstructions[slot],profile:legacyInstructions[slot]}]));
const savedSeeds=Object.fromEntries(slots.map(slot=>[slot,{instructions:`  Earlier trusted ${slot} guidance.  `,
  profile:slot==='router'?'  Earlier ordinary profile.  ':''}]));
const toBody=(input,operationKey)=>({...input,operationKey});
const installIds=['memory','office'];
const editedLegacyProfile='Reviewed business records before this upgrade.';
const legacyTaskTitle='An earlier reviewed deliverable';

async function registeredEmployee(office,store,allocation,slot) {
  const {tenantId,employees}=allocation, {employeeId,agentId}=employees[slot];
  const {incarnationId,grantId}=store.getInstallation(agentId,'office');
  const launch=await office.prepareWorker({tenantId,employeeId,agentId,installationId:'office',incarnationId,grantId});
  await office.bindWorkerInstance(launch.bindingId,'legacy-ready-'+slot);
  async function call(method,args=[]) {
    const response=await fetch(launch.config.office.endpoint,{method:'POST',
      headers:{authorization:'Bearer '+launch.config.office.credential,'content-type':'application/json'},
      body:JSON.stringify({method,args})});
    const reply=await response.json();
    assert.equal(reply.ok,true,reply.code);
    return reply.result;
  }
  const {registrationId}=await call('register');
  return operation=>call('execute',[registrationId,operation]);
}

async function provisioningReplayFixture(root,phase) {
  const store=await openHostFromParent(root);
  let office;
  try {
    office=await openOfficeService({dbPath:join(root,'office.sqlite'),spaceId:store.spaceId,hostEpoch:store.hostEpoch,launchId:store.launchId});
    const vault=modelKeyFiles(root), events={invalidate(){}};
    const companies=createCompanies({store,office,vault,events});
    if (phase==='prepare') {
      const {profile}=companies.modelProfile(null,null,{operationKey:'fixture-profile',providerId:'fixture-local',modelId:'test-model',
        baseURL:'http://127.0.0.1:1/v1',apiKey:'synthetic-provisioning-fixture'});
      const input={name:'复核公司',overview:'仅限合成材料',departmentName:'交付部',modelProfileId:profile.profileId,
        employeeNames:{chief:'乔',router:'林',executor:'元'}};
      const {profile:alternate}=companies.modelProfile(null,null,{operationKey:'alternate-profile',providerId:'fixture-local',modelId:'alternate-model',
        baseURL:'http://127.0.0.1:1/v1',apiKey:'synthetic-alternate-fixture'});
      const freshInput={...input,roleModelProfileIds:{chief:alternate.profileId}};
      const blockedRef=store.getModelProfile(alternate.profileId).credentialRef;
      const unavailable=createCompanies({store,events,vault:{...vault,available:ref=>ref!==blockedRef&&vault.available(ref)},
        office:{provisionTenant:()=>assert.fail('No Office writes with an unavailable selection')}});
      assert.throws(()=>unavailable.createCompany(null,null,toBody(freshInput,'fresh')),{code:'VALIDATION_ERROR'});
      assert.equal(store.getProvisioning(owner,'fresh'),null);

      const staffCompany=await companies.createCompany(null,null,toBody(input,'staff-company'));
      const staffTenant=staffCompany.tenantId, staffOrg=await office.readOrganization(staffTenant);
      const memberInput={operationKey:'hire-one',name:'Additional employee',departmentId:staffOrg.departments[0].departmentId,
        modelProfileId:alternate.profileId};
      await assert.rejects(companies.addExecutor({tenantId:staffTenant},null,{...memberInput,modelProfileId:'missing-profile'}),{code:'VALIDATION_ERROR'});
      assert.equal(store.staffingReservation('executor',staffTenant,memberInput.operationKey),null);
      const dropReply=createCompanies({store,vault,events,office:{...office,async addExecutor(tenant,request) {
        const {allocation}=store.staffingReservation('executor',staffTenant,memberInput.operationKey);
        assert.equal(tenant,staffTenant);
        assert.equal(request.employee.employeeId,allocation.employeeId);
        assert.equal(request.binding.grantId,allocation.applications.office.grantId);
        assert.equal((await office.readOrganization(tenant)).employees.length,3);
        assert.ok(store.getInstallation(allocation.agentId,'memory'));
        await office.addExecutor(tenant,request);
        throw new Error('Fixture lost the employee and installation commit reply');
      }}});
      await assert.rejects(dropReply.addExecutor({tenantId:staffTenant},null,memberInput),/Fixture lost/);
      const {allocation:hire}=store.staffingReservation('executor',staffTenant,memberInput.operationKey);
      assert.equal((await office.readOrganization(staffTenant)).employees.filter(e=>e.employeeId===hire.employeeId).length,1);
      const officeGrant=store.getInstallation(hire.agentId,'office');
      const binding={tenantId:staffTenant,employeeId:hire.employeeId,agentId:hire.agentId,installationId:'office',
        incarnationId:officeGrant.incarnationId,grantId:officeGrant.grantId};
      store.setControl({tenantId:staffTenant,agentId:hire.agentId,operationKey:'revoke-hire',expectedControlRevision:1,
        action:'revoke_app_grant',reason:'Acceptance: authorized revoke after unknown reply',installationId:'office',grantId:binding.grantId});
      await office.revokeInstallation(binding);
      store.setControl({tenantId:staffTenant,agentId:hire.agentId,operationKey:'restore-hire',expectedControlRevision:2,
        action:'restore_app_grant',reason:'Acceptance: authorized regrant after unknown reply',installationId:'office',grantId:binding.grantId});
      const freshGrant=store.getInstallation(hire.agentId,'office').grantId;
      assert.notEqual(freshGrant,binding.grantId);
      await office.restoreInstallation({...binding,grantId:freshGrant},binding.grantId);
      await office.editOwnerOrganizationText(staffTenant,{operationKey:'edit-after-hire',expectedRevision:1,
        target:{entity_type:'employee',id:hire.employeeId},text:'Approved ordinary background after the first commit.'});

      const pending={...memberInput,operationKey:'hire-before-office',name:'Pending employee'};
      const beforeWrite=createCompanies({store,vault,events,office:{...office,async addExecutor() {
        throw new Error('Fixture lost the request before the Office commit');
      }}});
      await assert.rejects(beforeWrite.addExecutor({tenantId:staffTenant},null,pending),/Fixture lost/);
      const waiting=store.staffingReservation('executor',staffTenant,pending.operationKey).allocation;
      assert.ok(store.getInstallation(waiting.agentId,'memory'));
      assert.ok(!(await office.readOrganization(staffTenant)).employees.some(e=>e.employeeId===waiting.employeeId));

      // The same public key is independent across Owner actions; Office does not reuse the public key.
      const deptInput={operationKey:memberInput.operationKey,name:'Research',routerName:'New supervisor',modelProfileId:alternate.profileId};
      await assert.rejects(companies.createDepartment({tenantId:staffTenant},null,{...deptInput,modelProfileId:'missing-profile'}),{code:'VALIDATION_ERROR'});
      assert.equal(store.staffingReservation('department',staffTenant,deptInput.operationKey),null);
      const dropDept=createCompanies({store,vault,events,office:{...office,async addDepartment(tenant,request) {
        const plan=store.staffingReservation('department',tenant,deptInput.operationKey);
        assert.deepEqual(request.department,plan.allocation.department);
        assert.equal(request.employee.departmentId,request.department.departmentId);
        await office.addDepartment(tenant,request);
        throw new Error('Fixture lost the department commit reply');
      }}});
      await assert.rejects(dropDept.createDepartment({tenantId:staffTenant},null,deptInput),/Fixture lost the department/);
      const dept=store.staffingReservation('department',staffTenant,deptInput.operationKey).allocation;
      const staff=await office.readOrganization(staffTenant);
      assert.equal(staff.departments.filter(row=>row.departmentId===dept.department.departmentId).length,1);
      assert.equal(staff.employees.filter(row=>row.employeeId===dept.employeeId).length,1);
      assert.equal(staff.employees.find(row=>row.employeeId===dept.employeeId).role,'department_router');
      assert.deepEqual(await office.listPendingAttentions(), []);

      let committedBeforeAck=false;
      const loseAck=createCompanies({store,vault,events,office:{...office,async provisionTenant(request) {
        const {allocation,stage,input:recordedInput}=store.getProvisioning(owner,request.operationKey);
        assert.equal(stage,null);
        assert.deepEqual(recordedInput,freshInput);
        const seeds=allocation.employeeSeeds;
        assert.deepEqual(Object.keys(seeds).sort(),slots.slice().sort());
        assert.equal(new Set(slots.map(slot=>seeds[slot].instructions)).size,3);
        for(const slot of slots) {
          assert.ok(seeds[slot].instructions.trim());
          assert.equal(seeds[slot].profile,'');
          const row=request.employees.find(employee=>employee.role===roles[slot]);
          assert.equal(row.employeeId,allocation.employees[slot].employeeId);
          assert.equal(row.profile,'');
        }
        assert.deepEqual(store.listAgents(allocation.tenantId),[]);
        await office.provisionTenant(request);
        committedBeforeAck=true;
        throw new Error('Fixture lost the committed Office reply');
      }}});
      const first=await loseAck.createCompany(null,null,toBody(freshInput,'fresh'));
      assert.equal(committedBeforeAck,true,'Office must commit using a persisted seed before the lost reply');
      assert.equal(first.status,'unknown');
      assert.equal(first.stage,null);

      for (const [key,seeds] of [['legacy',undefined],['legacy-ready',undefined],['saved',savedSeeds],['invalid',null]]) {
        const tenantId=randomUUID(), departmentId=randomUUID();
        const employees=Object.fromEntries(slots.map(slot=>[slot,{employeeId:randomUUID(),agentId:randomUUID(),desktopId:randomUUID()}]));
        const allocation={tenantId,departmentId,employees,...(seeds!==undefined?{employeeSeeds:seeds}:{})};
        store.beginProvisioning({principalId:owner,operationKey:key,input,allocation});
        if (key==='invalid') continue;
        await office.provisionTenant({operationKey:key,tenant:{tenantId,name:input.name,overview:input.overview},
          department:{departmentId,name:input.departmentName,overview:''},employees:slots.map(slot=>({
            employeeId:employees[slot].employeeId,agentId:employees[slot].agentId,name:input.employeeNames[slot],
            role:roles[slot],profile:(seeds??legacySeeds)[slot].profile,departmentId:slot==='chief'?null:departmentId,
          }))});
        if (key==='legacy-ready') {
          assert.equal((await companies.createCompany(null,null,toBody(input,key))).status,'ready');
          const asChief=await registeredEmployee(office,store,allocation,'chief');
          const asRouter=await registeredEmployee(office,store,allocation,'router');
          const chief=(await office.readOrganization(tenantId)).employees.find(row=>row.role==='chief');
          const edit=await asChief({kind:'edit_organization',target:{entity_type:'employee',id:chief.employeeId},revision:chief.revision,
            input:{operationKey:'earlier-profile-edit',oldText:legacySeeds.chief.profile,newText:editedLegacyProfile}});
          assert.equal(edit.revision,chief.revision+1);
          const {message}=await office.sendChiefMessage(tenantId,{operationKey:'earlier-owner-goal',content:'Review the synthetic records.'});
          const task=await asChief({kind:'create_task',input:{operationKey:'earlier-task',title:legacyTaskTitle,
            brief:'Compare the synthetic records.',assignee:{entity_type:'employee',id:employees.router.employeeId},
            originMessage:{entity_type:'message',id:message.messageId}}});
          const submitted=await asRouter({kind:'update_task',observed:task,
            command:{kind:'submit_work',operationKey:'earlier-draft',result:'The synthetic records agree.'}});
          const accepted=await asChief({kind:'update_task',observed:submitted,
            command:{kind:'review_work',operationKey:'earlier-review',decision:'accept'}});
          const sent=await asChief({kind:'send_message',conversationId:message.conversationId,observed:message.seq,
            input:{operationKey:'earlier-delivery',content:'Reviewed: the synthetic records agree.',requestAttention:false,
              deliveryFor:{entity_type:'task',id:accepted.taskId}}});
          assert.ok(sent.receiptId);
        }
        if (key==='saved') {
          store.advanceProvisioning({principalId:owner,operationKey:key,stage:'tenant_allocated'});
          // One previously issued binding must survive a retry that completes the other employees.
          store.ensureAgentBinding({...employees.chief,tenantId,name:input.employeeNames.chief,modelProfileId:input.modelProfileId,
            instructions:savedSeeds.chief.instructions,installationId:'office',appDefinitionId:'office'});
        }
      }
    } else {
      const staffTenant=store.getProvisioning(owner,'staff-company').allocation.tenantId;
      const hire=store.staffingReservation('executor',staffTenant,'hire-one');
      const pending=store.staffingReservation('executor',staffTenant,'hire-before-office');
      const readyId={employeeId:hire.allocation.employeeId,agentId:hire.allocation.agentId};
      const noProfile=createCompanies({store,office,events,vault:{...vault,available:()=>false}});
      const restored=store.getInstallation(readyId.agentId,'office');
      assert.equal(restored.grantRevision,2);
      assert.notEqual(restored.grantId,hire.allocation.applications.office.grantId);
      assert.deepEqual(await noProfile.addExecutor({tenantId:staffTenant},null,toBody(hire.input,'hire-one')),readyId);
      assert.deepEqual(store.getInstallation(readyId.agentId,'office'),restored);
      await assert.rejects(companies.addExecutor({tenantId:staffTenant},null,{...toBody(hire.input,'hire-one'),name:'Different'}),
        {publicCode:'IDEMPOTENCY_CONFLICT'});
      await assert.rejects(noProfile.addExecutor({tenantId:staffTenant},null,toBody(pending.input,'hire-before-office')),
        {code:'PROVISIONING_CONFLICT'});
      assert.equal((await office.readOrganization(staffTenant)).employees.length,5);
      assert.deepEqual(await companies.addExecutor({tenantId:staffTenant},null,toBody(pending.input,'hire-before-office')),
        {employeeId:pending.allocation.employeeId,agentId:pending.allocation.agentId});
      const staffed=await office.readOrganization(staffTenant);
      assert.equal(staffed.employees.length,6);
      const dept=store.staffingReservation('department',staffTenant,'hire-one');
      const departmentId=dept.allocation.department.departmentId;
      const deptResult={departmentId,employeeId:dept.allocation.employeeId,agentId:dept.allocation.agentId};
      assert.deepEqual(await noProfile.createDepartment({tenantId:staffTenant},null,toBody(dept.input,'hire-one')),deptResult);
      await assert.rejects(companies.createDepartment({tenantId:staffTenant},null,{...toBody(dept.input,'hire-one'),routerName:'Other'}),
        {publicCode:'IDEMPOTENCY_CONFLICT'});
      const {asOf:_beforeTime,...beforeDeptRetry}=staffed;
      const {asOf:_afterTime,...afterDeptRetry}=await office.readOrganization(staffTenant);
      assert.deepEqual(afterDeptRetry,beforeDeptRetry);
      assert.equal(store.getInstallation(deptResult.agentId,'office').grantId,dept.allocation.applications.office.grantId);
      assert.equal(store.getAgent(deptResult.agentId).modelProfileId,dept.input.modelProfileId);
      assert.equal(staffed.employees.find(e=>e.employeeId===readyId.employeeId).profile,'Approved ordinary background after the first commit.');
      assert.equal(store.getInstallation(pending.allocation.agentId,'office').grantId,pending.allocation.applications.office.grantId);

      for (const key of ['fresh','legacy','legacy-ready','saved','invalid']) {
        const persisted=store.getProvisioning(owner,key);
        const {input,allocation,stage}=persisted;
        const {tenantId,departmentId,employees}=allocation;
        const existing=store.getInstallation(employees.chief.agentId,'office');
        const body=toBody(input,key);
        async function legacyHistory() {
          const org=await office.readOrganization(tenantId);
          const {items:[onlyTask,...otherTasks]}=await office.listTasks(tenantId);
          assert.equal(onlyTask?.title,legacyTaskTitle);
          assert.deepEqual(otherTasks,[]);
          const {asOf:taskTime,...task}=await office.readTask(tenantId,onlyTask.taskId);
          const {items:messages}=await office.listChiefMessages(tenantId);
          assert.equal(task.task.status,'accepted');
          assert.ok(task.task.deliveryReceipt?.receiptId);
          assert.equal(messages.length,2);
          assert.equal(messages[1].messageId,task.task.deliveryReceipt.deliveryMessageId);
          return {employees:org.employees,task,messages,grants:slots.map(slot=>store.listInstallations(employees[slot].agentId))};
        }
        const priorHistory=key==='legacy-ready' ? await legacyHistory() : null;
        if (priorHistory) {
          assert.equal(persisted.status,'ready');
          assert.equal(stage,'office_ready');
          assert.equal(Object.hasOwn(allocation,'employeeSeeds'),false);
          assert.equal(priorHistory.employees.find(row=>row.role==='chief').profile,editedLegacyProfile);
        }
        let unavailable;
        if (key==='fresh') {
          assert.ok(input.roleModelProfileIds.chief);
          assert.notEqual(input.roleModelProfileIds.chief,input.modelProfileId);
          const blockedRef=store.getModelProfile(input.roleModelProfileIds.chief).credentialRef;
          unavailable=createCompanies({store,events,vault:{...vault,available:ref=>ref!==blockedRef&&vault.available(ref)},
            office:{provisionTenant:()=>assert.fail('No resumed Office writes with an unavailable selection')}});
          assert.throws(()=>unavailable.createCompany(null,null,body),{code:'VALIDATION_ERROR'});
          assert.throws(()=>companies.createCompany(null,null,{...body,roleModelProfileIds:{chief:input.modelProfileId}}),
            {publicCode:'IDEMPOTENCY_CONFLICT'});
          assert.deepEqual(store.getProvisioning(owner,key),persisted);
          assert.deepEqual(store.listAgents(tenantId),[]);
        }
        const result=await companies.createCompany(null,null,body);
        assert.equal(result.tenantId,tenantId);
        assert.deepEqual(store.getProvisioning(owner,key).allocation,allocation);
        if (key==='invalid') {
          assert.equal(result.status,'failed');
          assert.equal(result.stage,stage);
          assert.equal(result.error.code,'PROVISIONING_CONFLICT');
          assert.equal(result.error.retryable,false);
          await assert.rejects(office.readOrganization(tenantId),{code:'NOT_FOUND'});
          assert.deepEqual(store.listAgents(tenantId),[]);
          assert.equal((await companies.createCompany(null,null,body)).status,'failed');
          continue;
        }
        assert.equal(result.status,'ready',JSON.stringify(result));
        assert.equal(result.stage,'office_ready');
        const org=await office.readOrganization(tenantId);
        assert.deepEqual(org.departments.map(row=>row.departmentId),[departmentId]);
        assert.equal(org.employees.length,3);
        assert.equal(store.listAgents(tenantId).length,3);
        const bindings=slots.map(slot=>{
          const {employeeId,agentId,desktopId}=employees[slot];
          const seed=(allocation.employeeSeeds??legacySeeds)[slot];
          const {role,profile,agentId:officeAgent}=org.employees.find(row=>row.employeeId===employeeId);
          const expectedProfile=key==='legacy-ready'&&slot==='chief'?editedLegacyProfile:seed.profile;
          assert.deepEqual({role,profile,officeAgent},{role:roles[slot],profile:expectedProfile,officeAgent:agentId});
          const agent=store.getAgent(agentId);
          assert.equal(agent.desktopId,desktopId);
          assert.equal(agent.instructions,seed.instructions);
          assert.equal(agent.modelProfileId,input.roleModelProfileIds?.[slot]??input.modelProfileId);
          assert.deepEqual(store.listInstallations(agentId).map(row=>row.installationId).sort(),installIds);
          return installIds.map(installationId=>{
            const grant=store.getInstallation(agentId,installationId);
            assert.equal(grant.grantStatus,'active');
            assert.ok(grant.grantId&&grant.incarnationId);
            return [grant.grantId,grant.incarnationId];
          });
        });
        if (key==='saved') {
          assert.ok(existing,'the earlier Office binding must genuinely exist');
          assert.deepEqual(bindings[0][1],[existing.grantId,existing.incarnationId]);
        }
        assert.equal((await companies.createCompany(null,null,body)).status,'ready');
        if (unavailable) assert.equal((await unavailable.createCompany(null,null,body)).status,'ready');
        if (priorHistory) {
          assert.deepEqual(await legacyHistory(),priorHistory,'Same-key replay must keep the previous Profile, delivery, and grants');
          assert.deepEqual(store.getProvisioning(owner,key),persisted);
        }
        assert.deepEqual(slots.map(slot=>installIds.map(installationId=>{
          const grant=store.getInstallation(employees[slot].agentId,installationId);
          return [grant.grantId,grant.incarnationId];
        })),bindings);
      }
    }
  } finally {
    try { await office?.close(); } finally { store.close(); }
  }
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
    assert.ok(!JSON.stringify(response.data).includes('synthetic-local-test-value'));
    const input={operationKey:'first-company',name:'验收公司',overview:'本地联调',modelProfileId:response.data.profile.profileId,
      employeeNames:{chief:'乔',router:'林',executor:'元'}};
    const key='rejected-company';
    const selected={...input,operationKey:key,roleModelProfileIds:{chief:input.modelProfileId}};
    assert.equal((await server.call('companies',selected,'invalid')).status,403);
    for (const roleModelProfileIds of [null,[],{owner:input.modelProfileId},{router:''},{executor:'missing-model-profile'}]) {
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
    assert.equal(org.data.chief.displayName,'乔'); assert.equal(org.data.departments[0].executors[0].displayName,'元');
    const host=await server.call(url+'governance/host'); const chief=host.data.agents.find(a=>a.role==='chief');
    const control=await server.call(url+'governance/host/actions',{operationKey:'pause',agentId:chief.agentId,action:'pause',reason:'验证冷态可靠收信',expectedControlRevision:chief.operationalControl.controlRevision});
    assert.equal(control.status,200,JSON.stringify(control.data));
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
    assert.equal((await server.call(url+'governance/host')).data.agents.find(a=>a.role==='chief').pendingAttentionCount,1);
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
      employeeNames:{chief:'Chief',router:'Supervisor',executor:'Executor'}};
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
    assert.equal(current.chief.agentId,original.chief.agentId);
    assert.equal(current.departments[0].router.agentId,original.departments[0].router.agentId);
    assert.equal(current.departments[0].executors[0].agentId,original.departments[0].executors[0].agentId);
    assert.equal((await server.call(base+'overview')).data.tenant.name,second.name);
    assert.equal((await server.call('tenants/'+other+'/organization')).data.tenant.name,'Other company');
    const textRoute=base+'organization/text', depart=current.departments[0], executor=depart.executors[0];
    const editDept={operationKey:'department-overview',expectedRevision:depart.revision,text:'New department background.',
      target:{entity_type:'department',id:depart.departmentId}};
    const editProfile={operationKey:'ordinary-profile',expectedRevision:1,text:'  Ordinary study background.  ',
      target:{entity_type:'employee',id:executor.employeeId}};
    assert.equal((await server.call('tenants/'+other+'/organization/text',editProfile)).status,404);
    assert.equal((await server.call(textRoute,editProfile,'invalid')).status,403);
    assert.equal((await server.call(textRoute,{...editProfile,target:{entity_type:'department',id:executor.employeeId}})).status,404);
    assert.equal((await server.call(textRoute,{...editProfile,target:{entity_type:'position',id:executor.employeeId}})).status,400);
    for(const edit of [editDept,editProfile]) assert.deepEqual((await server.call(textRoute,edit)).data,{revision:2});
    const updateAgain=await server.call(textRoute,{...editProfile,operationKey:'profile-again'});
    assert.equal(updateAgain.status,409); assert.equal(updateAgain.data.error.code,'REVISION_CONFLICT');
    assert.deepEqual((await server.call(textRoute,editProfile)).data,{revision:2});
    const agent=(await server.call(base+'organization/employees/'+executor.employeeId)).data.profile;
    assert.equal(agent.bioOrInstructionsSummary,editProfile.text);
    assert.equal(agent.agentId,executor.agentId);
    const addRoute=base+'organization/employees';
    const joinTeam={operationKey:'local-new-hire',name:'New executor',departmentId:depart.departmentId,modelProfileId:profile.profileId};
    assert.equal(depart.canAddExecutor,true);
    assert.equal((await server.call(addRoute,joinTeam,'invalid')).status,403);
    assert.equal((await server.call('tenants/'+other+'/organization/employees',joinTeam)).status,404);
    const pair=await Promise.all([server.call(addRoute,{...joinTeam,role:'chief'}),server.call(addRoute,joinTeam)]);
    assert.equal(pair[0].status,200,JSON.stringify(pair[0].data));
    assert.deepEqual(pair[0].data,pair[1].data);
    const newlyBound=(await server.call(base+'organization/employees/'+pair[0].data.employeeId)).data.profile;
    assert.equal(newlyBound.role,'executor');
    assert.equal(newlyBound.modelProfile.profileId,profile.profileId);
    assert.equal(newlyBound.bioOrInstructionsSummary,'');
    const full=(await server.call(base+'organization')).data.departments[0];
    assert.equal(full.executors.filter(e=>e.employeeId===newlyBound.employeeId).length,1);
    const supervisor=(await server.call(base+'governance/host')).data.agents.find(row=>row.agentId===depart.router.agentId);
    const routerGrant=supervisor.appGrants.find(row=>row.installationId==='office');
    const revoked=await server.call(base+'governance/host/actions',{operationKey:'router-office-revoke',agentId:supervisor.agentId,
      action:'revoke_app_grant',reason:'Synthetic supervisor eligibility test',expectedControlRevision:supervisor.operationalControl.controlRevision,
      installationId:'office',grantId:routerGrant.grantId});
    assert.equal(revoked.status,200,JSON.stringify(revoked.data));
    assert.equal((await server.call(base+'organization')).data.departments[0].canAddExecutor,undefined);
    assert.equal((await server.call(addRoute,{...joinTeam,operationKey:'no-current-supervisor'})).status,404);
    assert.deepEqual((await server.call(addRoute,joinTeam)).data,pair[0].data);
    await server.close();server=undefined;
    server=await start(parent);
    const {data:{companies}}=await server.call('system/bootstrap-status');
    assert.deepEqual(companies.find(c=>c.tenantId===tenantId),current.tenant);
    assert.deepEqual((await server.call(route,first)).data,changed.data);
    assert.equal((await server.call('companies',seed)).data.tenantId,tenantId);
    const reopened=(await server.call(base+'organization')).data;
    assert.equal(reopened.tenant.name,second.name);
    assert.equal(reopened.departments[0].overview,editDept.text);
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
      employeeNames:{chief:'Chief',router:'First supervisor',executor:'First executor'}};
    const {data:{tenantId}}=await server.call('companies',seed);
    const base='tenants/'+tenantId+'/', org=base+'organization', route=org+'/departments';
    const input={operationKey:'create-new-dept',name:'Research department',routerName:'Research supervisor',modelProfileId:departmentModel};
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
    assert.deepEqual((await roster()).departments,before.departments);
    const [a,b]=await Promise.all([server.call(route,input),server.call(route,input)]);
    assert.equal(a.status,200,JSON.stringify(a.data));
    assert.deepEqual(b,a);
    const {departmentId,employeeId,agentId}=a.data;
    const current=await roster();
    assert.equal(current.departments.length,2);
    assert.deepEqual(current.chief,before.chief);
    assert.deepEqual(current.departments.find(d=>d.departmentId===before.departments[0].departmentId),before.departments[0]);
    const fresh=current.departments.find(d=>d.departmentId===departmentId);
    assert.equal(fresh.name,input.name);
    assert.equal(fresh.overview,'');
    assert.equal(fresh.router.displayName,input.routerName);
    assert.equal(fresh.router.employeeId,employeeId);
    assert.deepEqual(fresh.executors,[]);
    assert.equal(fresh.canAddExecutor,true);
    const {data:{profile}}=await server.call(org+'/employees/'+employeeId);
    assert.equal(profile.agentId,agentId);
    assert.equal(profile.role,'department_router');
    assert.equal(profile.modelProfile.profileId,departmentModel);
    assert.equal(profile.bioOrInstructionsSummary,'');
    const {data:{agents}}=await server.call(base+'governance/host');
    assert.ok(agents.every(agent=>agent.pendingAttentionCount===0));
    assert.deepEqual(agents.find(agent=>agent.agentId===agentId).appGrants.map(row=>row.installationId).sort(),['memory','office']);
    assert.equal((await server.call(route,{...input,name:'Different intent'})).status,409);
    await server.close();server=undefined;
    server=await start(parent);
    assert.deepEqual(await server.call(route,input),a);
    assert.deepEqual((await roster()).departments,current.departments);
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
    const renameDept={operationKey:'rename-department',target:{entity_type:'department',id:departmentId},name:'Evidence lab',expectedRevision:fresh.revision};
    assert.deepEqual(await server.call(renameRoute,renameDept),{status:200,data:{revision:2}});
    await server.close();server=undefined;
    server=await start(parent);
    assert.deepEqual(await server.call(renameRoute,rename),renamed);
    assert.deepEqual(await server.call(route,input),a);
    const latest=(await roster()).departments.find(d=>d.departmentId===departmentId);
    assert.equal(latest.name,'Evidence lab');
    assert.equal(latest.router.displayName,'Research lead');
    assert.equal(latest.router.agentId,agentId);
    const {data:{agents:subsequent}}=await server.call(base+'governance/host');
    const oldAgent=agents.find(row=>row.agentId===agentId), currentAgent=subsequent.find(row=>row.agentId===agentId);
    assert.deepEqual(currentAgent.appGrants,oldAgent.appGrants);
    assert.equal(currentAgent.operationalControl.controlRevision,oldAgent.operationalControl.controlRevision);
    assert.ok(subsequent.every(agent=>agent.pendingAttentionCount===0));
    assert.deepEqual((await server.call(base+'tasks')).data.items,[]);
    assert.deepEqual((await server.call(base+'chief/messages')).data.items,[]);
  } finally {try {await server?.close();} finally {await rm(parent,{recursive:true,force:true});}}
});

test('seeds and role model choices survive lost Office acknowledgement; ready legacy company history stays intact', {timeout:45000}, async()=>{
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
