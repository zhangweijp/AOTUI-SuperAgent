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
  const latestBrief='ROUTER-FIELD-961: Record the synthetic sources beside every quantity.';
  const marked=[routerBrief,changedBrief,latestBrief,executorBrief,ordinary];
  const oversizedBrief='岗'.repeat(2731);
  function verifyWire(packet, expected) {
    const sys=packet.wire.messages.filter(row=>row.role==='system').map(row=>JSON.stringify(row.content)).join('\n');
    for (const brief of marked) assert.equal(sys.split(brief).length-1,brief===expected?1:0);
    const notSystem=JSON.stringify(packet.wire.messages.filter(row=>row.role!=='system'));
    assert.ok(![routerBrief,changedBrief,latestBrief,executorBrief].some(brief=>notSystem.includes(brief)));
    const mine=packet.wire.tools.map(row=>row.function.name);
    assert.ok(mine.includes('office-Home-search'));
    assert.ok(!mine.some(name=>/position|staff|(?:create|add)_(?:agent|employee|unit|department)/i.test(name)),
      'Ordinary Office model requests must not advertise autonomous staffing.');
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
      employeeNames:{companyHead:'Chief',orgDesignHead:'Router',generalExecutor:'Executor'}};
    const {tenantId}=await call('companies',seed);
    const other=await call('companies',{...seed,operationKey:'other',name:'Other fixture'});
    const prefix='tenants/'+tenantId+'/', organization=prefix+'organization';
    const initial=await call(organization);
    assert.equal(initial.supportsV20Organization,true);
    const first={operationKey:'new-dept',name:'Analysis team',headName:'Specialist',modelProfileId:profile.profileId,
      charterBody:'Review authorized synthetic records.',positionName:'Analysis lead',positionBrief:routerBrief};
    await call(organization+'/departments',first,403,'not-the-Owner-credential');
    for(const positionBrief of ['',null,oversizedBrief,'invalid\0text'])
      await call(organization+'/departments',{...first,positionBrief},400);
    for(const apps of [true,null,'office',['invalid-app']]) await call(organization+'/departments',{...first,apps},400);
    assert.deepEqual((await call(organization)).orgUnits.map(unit=>unit.unitId),initial.orgUnits.map(unit=>unit.unitId));
    const router=await call(organization+'/departments',first);
    await chief.demand('Published department');
    await chief.finish();
    const next={operationKey:'new-executor',name:'Auditor',unitId:router.unitId,modelProfileId:profile.profileId,
      positionName:'Invoice auditor',positionBrief:executorBrief};
    const memoryInput={...next,operationKey:'explicit-memory',name:'Analyst',positionName:'Invoice analyst',
      positionBrief:'Check a separate authorized fixture.',apps:['office','memory']};
    await call('tenants/'+other.tenantId+'/organization/employees',next,404);
    await call(organization+'/employees',{...next,apps:null},400);
    const executor=await call(organization+'/employees',next);
    const memoryStaff=await call(organization+'/employees',memoryInput);
    const employee=(row)=>organization+'/employees/'+row.employeeId;
    const routerProfile=(await call(employee(router))).profile;
    assert.equal(routerProfile.positionBrief,routerBrief);
    assert.equal(routerProfile.positionRevision,1);
    assert.equal(routerProfile.positionBriefVersion,1);
    assert.equal((await call(employee(executor))).profile.positionBrief,executorBrief);
    await call('tenants/'+other.tenantId+'/organization/employees/'+router.employeeId,undefined,404);
    assert.ok((await call(employee(initial.chief))).profile.positionBrief);
    assert.equal((await call(organization)).positions.find(position=>position.positionId===router.positionId).brief,routerBrief);
    await call(organization+'/text',{operationKey:'display-only',target:{entity_type:'employee',id:router.employeeId},
      expectedRevision:routerProfile.profileRevision,text:ordinary});
    const described=(await call(employee(router))).profile;
    assert.equal(described.bioOrInstructionsSummary,ordinary);
    assert.equal(described.positionRevision,routerProfile.positionRevision);
    const governance=async()=> (await call(prefix+'governance/host')).agents;
    const before=await governance();
    const grants=agentId=>before.find(agent=>agent.agentId===agentId).appGrants.map(grant=>grant.installationId).sort();
    assert.deepEqual(grants(router.agentId),['office']);
    assert.deepEqual(grants(executor.agentId),['office']);
    assert.deepEqual(grants(memoryStaff.agentId),['memory','office']);
    assert.deepEqual(grants(initial.chief.agentId),['memory','office']);
    assert.ok(before.every(agent=>agent.pendingAttentionCount===0));
    await call(organization+'/departments',{...first,positionBrief:executorBrief},409);
    await call(organization+'/employees',{...next,positionBrief:routerBrief},409);
    await call(organization+'/departments',{...first,apps:['office','memory']},409);
    await call(organization+'/employees',{...next,apps:['office','memory']},409);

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

    phase='Office-only department demand';
    await specialist.demand(title);
    assert.ok(!verifyWire(await specialist.take(),routerBrief).includes(ordinary));
    await specialist.step('Home','search',()=>({query:'Specialist',entity_types:['employee']}));
    await specialist.open('SearchResults','Specialist');
    assert.ok((await specialist.take()).view('OrganizationDetail','Specialist').body.includes(ordinary));
    verifyNoMemory(await specialist.take());
    const change={operationKey:'owner-brief-change',expectedRevision:routerProfile.positionRevision,brief:changedBrief};
    const positionPath='organization/positions/'+router.positionId+'/brief';
    const briefRoute=prefix+positionPath;
    assert.equal((await call(employee(router))).profile.canEditPositionBrief,true);
    await call(briefRoute,change,403,'not-the-Owner-credential');
    await call('tenants/'+other.tenantId+'/'+positionPath,change,404);
    await call(briefRoute,{...change,expectedRevision:change.expectedRevision+1},409);
    assert.equal((await call(employee(router))).profile.positionBrief,routerBrief);
    const updated=await call(briefRoute,change);
    assert.deepEqual(updated,{positionId:router.positionId,briefVersion:2,revision:2});
    phase='in-flight assignment survives a prose change and the next request uses the new brief';
    await specialist.step('Home','create_task',packet=>({operation_key:'child',title:childTitle,brief:'Check the fixture quantities.',
      parent_task:packet.ref('Home',title),assignee:packet.ref('Home','Auditor')}),{refs:['parent_task','assignee']});
    assert.ok(verifyWire(await specialist.take(),changedBrief).includes(ordinary));
    phase='actual Office-only employee demand';
    await auditor.demand(childTitle);
    verifyWire(await auditor.take(),executorBrief);
    verifyNoMemory(await auditor.take());
    await auditor.finish();

    phase='assignment with explicitly equipped Memory';
    const memoryTitle='Synthetic authorized Memory control';
    await specialist.step('Home','create_task',packet=>({operation_key:'memory',title:memoryTitle,brief:'Check the separate fixture.',
      parent_task:packet.ref('Home',title),assignee:packet.ref('Home','Analyst')}),{refs:['parent_task','assignee']});
    await specialist.finish();

    phase='actual explicitly equipped employee Memory';
    await analyst.demand(memoryTitle);
    const withMemory=await analyst.take();
    assert.match(withMemory.wire.messages.map(message=>message.content).join('\n'),/installation_id: memory/);
    assert.ok(withMemory.wire.tools.some(tool=>tool.function.name==='system-open_app'));
    analyst.release(withMemory,[{id:'check-private-memory',name:'system-open_app',args:{installation_id:'memory'}}]);
    assert.ok((await analyst.take()).wire.tools.some(tool=>tool.function.name==='memory-MemoryHome-write'));
    await analyst.finish();

    phase='the published brief and unchanged grants survive a cold restart';
    await stop();
    await start();
    const originalGrants=(await governance()).find(a=>a.agentId===router.agentId).appGrants;
    await call(briefRoute,{...change,operationKey:'bad-position',brief:oversizedBrief},400);
    assert.deepEqual(await call(briefRoute,change),updated);
    assert.equal((await call(briefRoute,{...change,brief:routerBrief},409)).error.code,'IDEMPOTENCY_CONFLICT');
    const updatedProfile=(await call(employee(router))).profile;
    assert.equal(updatedProfile.positionBrief,changedBrief);
    assert.equal(updatedProfile.bioOrInstructionsSummary,ordinary);
    assert.equal((await call(organization)).positions.find(position=>position.positionId===router.positionId).brief,changedBrief);
    const changedTitle='Second verified assignment';
    await call(prefix+'chief/messages',{operationKey:'next-office-demand',content:'Use the authorized current role on another synthetic record.'});
    await chief.demand('Owner');
    verifyWire(await chief.take(),null);
    await chief.step('Home','create_task',packet=>({operation_key:'new-root',title:changedTitle,brief:'Verify this separate fixture.',
      internal_only:true,assignee:packet.ref('Home','Specialist')}),{refs:['assignee']});
    await chief.finish();
    await specialist.demand(changedTitle);
    assert.ok(!verifyWire(await specialist.take(),changedBrief).includes(ordinary));
    verifyNoMemory(await specialist.take());
    const after=(await governance()).find(a=>a.agentId===router.agentId);
    assert.equal(after.operationalControl.paused,false);
    assert.deepEqual(after.appGrants,originalGrants);
    await specialist.finish();

    phase='publish a new position version and replay the historical receipt';
    await stop();
    await start();
    await call(briefRoute,{operationKey:'empty-brief',expectedRevision:updated.revision,brief:''},400);
    await call(briefRoute,{operationKey:'stale-position',expectedRevision:change.expectedRevision,brief:latestBrief},409);
    const latest=await call(briefRoute,{operationKey:'replace-brief',expectedRevision:updated.revision,brief:latestBrief});
    assert.deepEqual(latest,{positionId:router.positionId,briefVersion:3,revision:3});
    assert.deepEqual(await call(briefRoute,change),updated);
    assert.equal((await call(employee(router))).profile.positionBrief,latestBrief);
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
    assert.deepEqual(await call(organization+'/employees',memoryInput),memoryStaff);
    const revoked=(await governance()).find(agent=>agent.agentId===executor.agentId).appGrants;
    assert.deepEqual(revoked.map(grant=>[grant.installationId,grant.grantId,grant.status]),[['office',state.appGrants[0].grantId,'revoked']]);
    await stop();

    const office=new DatabaseSync(join(root,'office.sqlite'),{readOnly:true});
    const journal=new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
    try {
      assert.equal(office.prepare('PRAGMA user_version').get().user_version,21);
      const versions=office.prepare('SELECT version,brief FROM position_brief_versions WHERE tenant_id=? AND position_id=? ORDER BY version');
      assert.deepEqual(versions.all(tenantId,router.positionId).map(row=>[row.version,row.brief]),
        [[1,routerBrief],[2,changedBrief],[3,latestBrief]]);
      assert.deepEqual(versions.all(tenantId,executor.positionId).map(row=>[row.version,row.brief]),[[1,executorBrief]]);
      assert.deepEqual(office.prepare('PRAGMA foreign_key_check').all(),[]);
      assert.ok(journal.prepare('SELECT instructions FROM agents').all().every(row=>marked.every(text=>!row.instructions.includes(text))));
      for(const [scope,key,staff,ids] of [
        ['department',first.operationKey,router,['office']], ['employee',next.operationKey,executor,['office']],
        ['employee',memoryInput.operationKey,memoryStaff,['memory','office']],
      ]) {
        const {input,allocation,ready}=JSON.parse(journal.prepare('SELECT result FROM managementOps WHERE scope=? AND operationKey=?')
          .get(scope+':'+tenantId,key).result);
        assert.equal(ready,true);
        assert.deepEqual(input.apps,ids);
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
