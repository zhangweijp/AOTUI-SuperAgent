import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';

test('the original staffing brief and optional private Memory survive restart on the actual role wires', {timeout:60000}, async t=>{
  const temp=await realpath(await mkdtemp(join(tmpdir(),'aotui-staffing-brief-')));
  const root=join(temp,'space'), descriptor=join(temp,'endpoint.json');
  const launcher=fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url));
  const model=scriptedActors({additionalActors:['Specialist','Auditor','Analyst']});
  const {chief}=model, specialist=model.actor('Specialist'), auditor=model.actor('Auditor');
  const analyst=model.actor('Analyst');
  let host,exit,call,errors='',phase='staffing';
  model.server.listen(0,'127.0.0.1');
  await once(model.server,'listening');

  async function start() {
    host=spawn(process.execPath,[launcher,'--data-dir',root,'--descriptor',descriptor],{stdio:['ignore','pipe','pipe']});
    exit=once(host,'exit');
    host.stderr.on('data',value=>{errors=(errors+value).slice(-4000);});
    await Promise.race([once(host.stdout,'data',{signal:AbortSignal.timeout(12000)}),exit.then(()=>{throw Error(errors);})]);
    const {apiUrl,token}=JSON.parse(await readFile(descriptor));
    call=async(path,body,status=200,credential=token)=>{
      const result=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',headers:{
        'content-type':'application/json','x-aotui-local-token':credential,
      },...(body&&{body:JSON.stringify(body)})});
      const data=await result.json();
      assert.equal(result.status,status,JSON.stringify(data));
      return data;
    };
  }

  async function stop() {
    if(!host) return;
    const child=host, pending=exit;
    host=undefined;
    child.kill('SIGTERM');
    const [status]=await bounded(pending,'staffing Host release').catch(async error=>{
      child.kill('SIGKILL');await pending;throw error;
    });
    assert.equal(status,0,errors);
  }

  const routerBrief='ROUTER-FIELD-701: Check the provenance of the evidence and justify each conclusion.';
  const executorBrief='EXECUTOR-FIELD-802: Compare the quantities recorded in the synthetic inputs.';
  const ordinary='PROFILE-FIELD-453: An ordinary organization description, not an authority.';
  const changedBrief='ROUTER-FIELD-905: Report exact synthetic quantity differences.';
  const marked=[routerBrief,changedBrief,executorBrief,ordinary];
  function verifyWire(packet, expected) {
    const sys=packet.wire.messages.filter(row=>row.role==='system').map(row=>JSON.stringify(row.content)).join('\n');
    for (const brief of marked) assert.equal(sys.split(brief).length-1,brief===expected?1:0);
    const notSystem=JSON.stringify(packet.wire.messages.filter(row=>row.role!=='system'));
    assert.ok(![routerBrief,changedBrief,executorBrief].some(brief=>notSystem.includes(brief)));
    const mine=packet.wire.tools.map(row=>row.function.name);
    assert.ok(mine.includes('office-Home-search'));
    assert.ok(!mine.some(name=>/position|staffing/i.test(name)));
    return notSystem;
  }
  function verifyNoMemory(packet) {
    const actual=packet.wire.messages.map(message=>message.content).join('\n');
    assert.match(actual,/<desktop>[\s\S]*?installation_id: office/);
    assert.doesNotMatch(actual,/installation_id: memory|installation_id="memory"|app_name="memory"/);
    assert.ok(!packet.wire.tools.some(tool=>tool.function.name.startsWith('memory-')));
  }

  try {
    await start();
    const {profile}=await call('system/model-profiles',{operationKey:'model',providerId:'compatible',modelId:'fixture',
      baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1',apiKey:'staffing-local-only'});
    const seed={operationKey:'company',name:'Staffing fixture',overview:'Only synthetic test data.',modelProfileId:profile.profileId,
      employeeNames:{chief:'Chief',router:'Router',executor:'Executor'}};
    const {tenantId}=await call('companies',seed);
    const other=await call('companies',{...seed,operationKey:'other',name:'Other fixture'});
    const prefix='tenants/'+tenantId+'/', organization=prefix+'organization';
    const initial=await call(organization);
    assert.equal(initial.supportsStaffingPositionBrief,true);
    assert.equal(initial.supportsStaffingMemoryOptOut,true);
    const first={operationKey:'new-dept',name:'Analysis team',routerName:'Specialist',modelProfileId:profile.profileId,
      positionBrief:routerBrief,memoryEnabled:false};
    await call(organization+'/departments',first,403,'not-the-Owner-credential');
    for(const positionBrief of ['',null,'岗'.repeat(683),'invalid\0text'])
      await call(organization+'/departments',{...first,positionBrief},400);
    for(const memoryEnabled of [true,null,'false',[]]) await call(organization+'/departments',{...first,memoryEnabled},400);
    assert.deepEqual((await call(organization)).departments.map(d=>d.departmentId),initial.departments.map(d=>d.departmentId));
    const router=await call(organization+'/departments',first);
    const ordinaryInput={operationKey:'default-memory',name:'Analyst',departmentId:router.departmentId,modelProfileId:profile.profileId};
    const next={...ordinaryInput,operationKey:'new-executor',name:'Auditor',positionBrief:executorBrief,memoryEnabled:false};
    await call('tenants/'+other.tenantId+'/organization/employees',next,404);
    await call(organization+'/employees',{...next,memoryEnabled:null},400);
    const executor=await call(organization+'/employees',next);
    const defaultStaff=await call(organization+'/employees',ordinaryInput);
    const employee=(row)=>organization+'/employees/'+row.employeeId;
    assert.equal((await call(employee(router))).profile.positionBrief,routerBrief);
    assert.equal((await call(employee(executor))).profile.positionBrief,executorBrief);
    await call('tenants/'+other.tenantId+'/organization/employees/'+router.employeeId,undefined,404);
    assert.equal((await call(employee(initial.chief))).profile.positionBrief,undefined);
    assert.ok(!JSON.stringify(await call(organization)).includes(routerBrief));
    await call(organization+'/text',{operationKey:'display-only',target:{entity_type:'employee',id:router.employeeId},expectedRevision:1,text:ordinary});
    assert.equal((await call(employee(router))).profile.bioOrInstructionsSummary,ordinary);
    const governance=async()=> (await call(prefix+'governance/host')).agents;
    const before=await governance();
    const grants=agentId=>before.find(agent=>agent.agentId===agentId).appGrants.map(grant=>grant.installationId).sort();
    assert.deepEqual(grants(router.agentId),['office']);
    assert.deepEqual(grants(executor.agentId),['office']);
    assert.deepEqual(grants(defaultStaff.agentId),['memory','office']);
    assert.deepEqual(grants(initial.chief.agentId),['memory','office']);
    assert.ok(before.every(agent=>agent.pendingAttentionCount===0));
    await call(organization+'/departments',{...first,positionBrief:executorBrief},409);
    await call(organization+'/employees',{...next,positionBrief:routerBrief},409);
    const {memoryEnabled:_routerOptOut,...defaultDepartment}=first;
    const {memoryEnabled:_executorOptOut,...defaultExecutor}=next;
    await call(organization+'/departments',defaultDepartment,409);
    await call(organization+'/employees',defaultExecutor,409);

    await stop();
    await start();
    assert.deepEqual(await call(organization+'/departments',first),router);
    assert.deepEqual(await call(organization+'/employees',next),executor);
    assert.deepEqual((await governance()).map(a=>[a.agentId,a.appGrants]),before.map(a=>[a.agentId,a.appGrants]));
    await call(prefix+'chief/messages',{operationKey:'office-demand',content:'Verify the synthetic quantities and report the checked evidence.'});
    await chief.demand('Owner');
    verifyWire(await chief.take(),null);
    const title='Synthetic Chief task', childTitle='Synthetic quantity review';
    await chief.step('Home','create_task',packet=>({operation_key:'root',title,brief:'Review the fixture records.',
      internal_only:true,assignee:packet.ref('Home','Specialist')}),{refs:['assignee']});
    await chief.finish();

    phase='opted-out department demand';
    await specialist.demand(title);
    assert.ok(verifyWire(await specialist.take(),routerBrief).includes(ordinary));
    verifyNoMemory(await specialist.take());
    const change={operationKey:'owner-brief-change',expectedRevision:2,positionBrief:changedBrief};
    const briefRoute=employee(router)+'/position-brief';
    assert.equal((await call(employee(router))).profile.canEditPositionBrief,true);
    await call(briefRoute,change,403,'not-the-Owner-credential');
    await call('tenants/'+other.tenantId+'/organization/employees/'+router.employeeId+'/position-brief',change,404);
    await call(briefRoute,change,409);
    assert.equal((await call(employee(router))).profile.positionBrief,routerBrief);
    phase='opted-out employee assignment';
    await specialist.step('Home','create_task',packet=>({operation_key:'child',title:childTitle,brief:'Check the fixture quantities.',
      parent_task:packet.ref('Home',title),assignee:packet.ref('Home','Auditor')}),{refs:['parent_task','assignee']});
    phase='actual opted-out employee demand';
    await auditor.demand(childTitle);
    verifyWire(await auditor.take(),executorBrief);
    verifyNoMemory(await auditor.take());
    await auditor.finish();

    phase='default employee assignment';
    const defaultTitle='Synthetic default Memory control';
    await specialist.step('Home','create_task',packet=>({operation_key:'default',title:defaultTitle,brief:'Check the separate fixture.',
      parent_task:packet.ref('Home',title),assignee:packet.ref('Home','Analyst')}),{refs:['parent_task','assignee']});
    await specialist.finish();

    phase='actual default employee Memory';
    await analyst.demand(defaultTitle);
    const withMemory=await analyst.take();
    assert.match(withMemory.wire.messages.map(message=>message.content).join('\n'),/installation_id: memory/);
    assert.ok(withMemory.wire.tools.some(tool=>tool.function.name==='system-open_app'));
    analyst.release(withMemory,[{id:'check-private-memory',name:'system-open_app',args:{installation_id:'memory'}}]);
    assert.ok((await analyst.take()).wire.tools.some(tool=>tool.function.name==='memory-MemoryHome-write'));
    await analyst.finish();

    phase='Owner changes trusted brief after verified release, without Pause or moving any grants';
    await stop();
    await start();
    const originalGrants=(await governance()).find(a=>a.agentId===router.agentId).appGrants;
    await call(briefRoute,{...change,operationKey:'stale-position',expectedRevision:1},409);
    await call(briefRoute,{...change,operationKey:'bad-position',positionBrief:'岗'.repeat(683)},400);
    const updated=await call(briefRoute,change);
    assert.deepEqual(updated,{employeeId:router.employeeId,revision:3});
    assert.deepEqual(await call(briefRoute,change),updated);
    assert.equal((await call(briefRoute,{...change,positionBrief:routerBrief},409)).error.code,'IDEMPOTENCY_CONFLICT');
    const updatedProfile=(await call(employee(router))).profile;
    assert.equal(updatedProfile.positionBrief,changedBrief);
    assert.equal(updatedProfile.bioOrInstructionsSummary,ordinary);
    assert.ok(!JSON.stringify(await call(organization)).includes(changedBrief));
    const changedTitle='Second verified assignment';
    await call(prefix+'chief/messages',{operationKey:'next-office-demand',content:'Use the authorized current role on another synthetic record.'});
    await chief.demand('Owner');
    verifyWire(await chief.take(),null);
    await chief.step('Home','create_task',packet=>({operation_key:'new-root',title:changedTitle,brief:'Verify this separate fixture.',
      internal_only:true,assignee:packet.ref('Home','Specialist')}),{refs:['assignee']});
    await chief.finish();
    await specialist.demand(changedTitle);
    assert.ok(verifyWire(await specialist.take(),changedBrief).includes(ordinary));
    verifyNoMemory(await specialist.take());
    const after=(await governance()).find(a=>a.agentId===router.agentId);
    assert.equal(after.operationalControl.paused,false);
    assert.deepEqual(after.appGrants,originalGrants);
    await specialist.finish();

    phase='clear trusted supplement and replay the historical receipt, without restoring old content';
    await stop();
    await start();
    const cleared=await call(briefRoute,{operationKey:'clear-brief',expectedRevision:3,positionBrief:''});
    assert.deepEqual(cleared,{employeeId:router.employeeId,revision:4});
    assert.deepEqual(await call(briefRoute,change),updated);
    assert.equal((await call(employee(router))).profile.positionBrief,undefined);
    assert.equal((await call(employee(router))).profile.bioOrInstructionsSummary,ordinary);

    phase='restore original receipt without new grant';
    const state=(await governance()).find(agent=>agent.agentId===executor.agentId);
    await call(prefix+'governance/host/actions',{operationKey:'revoke-original-office',agentId:executor.agentId,
      expectedControlRevision:state.operationalControl.controlRevision,action:'revoke_app_grant',reason:'Synthetic governance check',
      installationId:'office',grantId:state.appGrants[0].grantId});
    await stop();
    const [fixtureKey,...extraKeys]=await readdir(join(root,'model-credentials'));
    assert.ok(fixtureKey?.startsWith('key-'));
    assert.deepEqual(extraKeys,[]);
    await rm(join(root,'model-credentials',fixtureKey));
    await start();
    assert.deepEqual(await call(organization+'/departments',first),router);
    assert.deepEqual(await call(organization+'/employees',next),executor);
    assert.deepEqual(await call(organization+'/employees',ordinaryInput),defaultStaff);
    const revoked=(await governance()).find(agent=>agent.agentId===executor.agentId).appGrants;
    assert.deepEqual(revoked.map(grant=>[grant.installationId,grant.grantId,grant.status]),[['office',state.appGrants[0].grantId,'revoked']]);
    await stop();

    const office=new DatabaseSync(join(root,'office.sqlite'),{readOnly:true});
    const journal=new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
    try {
      assert.equal(office.prepare('PRAGMA user_version').get().user_version,10);
      assert.deepEqual(office.prepare('SELECT position_brief FROM employees WHERE position_brief IS NOT NULL ORDER BY name').all()
        .map(r=>r.position_brief),[executorBrief]);
      assert.deepEqual(office.prepare('PRAGMA foreign_key_check').all(),[]);
      assert.ok(journal.prepare('SELECT instructions FROM agents').all().every(row=>marked.every(text=>!row.instructions.includes(text))));
      for(const [scope,key,staff,ids] of [
        ['department',first.operationKey,router,['office']], ['executor',next.operationKey,executor,['office']],
        ['executor',ordinaryInput.operationKey,defaultStaff,['memory','office']],
      ]) {
        const {input,allocation}=JSON.parse(journal.prepare('SELECT result FROM managementOps WHERE scope=? AND operationKey=?')
          .get(scope+':'+tenantId,key).result);
        assert.equal(input.memoryEnabled,ids.length===1?false:undefined);
        assert.deepEqual(Object.keys(allocation.applications).sort(),ids);
        const bindings=journal.prepare(`SELECT i.installationId,i.incarnationId,g.grantId,g.principalId FROM installations i
          JOIN grants g USING(incarnationId) WHERE i.agentId=? ORDER BY i.installationId`).all(staff.agentId);
        assert.deepEqual(bindings.map(row=>({...row})),ids.map(id=>({installationId:id,...allocation.applications[id]})));
        const workers=journal.prepare("SELECT status FROM resourceRuns WHERE installationId='memory' AND agentId=?").all(staff.agentId);
        assert.equal(workers.length,ids.includes('memory')?1:0);
        assert.ok(workers.every(row=>row.status==='released'));
        assert.equal(existsSync(join(root,'memories',allocation.desktopId,'memory.sqlite')),ids.includes('memory'));
      }
    } finally {office.close();journal.close();}
  } catch (error) {
    t.diagnostic(JSON.stringify({phase,trace:model.trace,errors}));
    throw error;
  } finally {
    model.stop();
    try {await stop();} finally {await new Promise(resolve=>model.server.close(resolve));await rm(temp,{recursive:true,force:true});}
  }
});
