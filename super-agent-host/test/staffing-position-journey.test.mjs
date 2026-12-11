import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';

test('the Owner’s original staffing briefs reach only each newly hired role’s trusted System after restart', {timeout:60000}, async()=>{
  const temp=await realpath(await mkdtemp(join(tmpdir(),'aotui-staffing-brief-')));
  const root=join(temp,'space'), descriptor=join(temp,'endpoint.json');
  const launcher=fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url));
  const model=scriptedActors({additionalActors:['Specialist','Auditor']});
  const {chief}=model, specialist=model.actor('Specialist'), auditor=model.actor('Auditor');
  let host,exit,call,errors='';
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
  const marked=[routerBrief,executorBrief,ordinary];
  function verifyWire(packet, expected) {
    const sys=packet.wire.messages.filter(row=>row.role==='system').map(row=>JSON.stringify(row.content)).join('\n');
    for (const brief of marked) assert.equal(sys.split(brief).length-1,brief===expected?1:0);
    const notSystem=JSON.stringify(packet.wire.messages.filter(row=>row.role!=='system'));
    assert.ok(!notSystem.includes(routerBrief) && !notSystem.includes(executorBrief));
    const mine=packet.wire.tools.map(row=>row.function.name);
    assert.ok(mine.includes('office-Home-search'));
    assert.ok(!mine.some(name=>/position|staffing/i.test(name)));
    return notSystem;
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
    const first={operationKey:'new-dept',name:'Analysis team',routerName:'Specialist',modelProfileId:profile.profileId,positionBrief:routerBrief};
    await call(organization+'/departments',first,403,'not-the-Owner-credential');
    for(const positionBrief of ['',null,'岗'.repeat(683),'invalid\0text'])
      await call(organization+'/departments',{...first,positionBrief},400);
    assert.deepEqual((await call(organization)).departments.map(d=>d.departmentId),initial.departments.map(d=>d.departmentId));
    const router=await call(organization+'/departments',first);
    const next={operationKey:'new-executor',name:'Auditor',departmentId:router.departmentId,modelProfileId:profile.profileId,positionBrief:executorBrief};
    await call('tenants/'+other.tenantId+'/organization/employees',next,404);
    const executor=await call(organization+'/employees',next);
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
    assert.ok(before.every(agent=>agent.pendingAttentionCount===0));
    await call(organization+'/departments',{...first,positionBrief:executorBrief},409);
    await call(organization+'/employees',{...next,positionBrief:routerBrief},409);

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

    await specialist.demand(title);
    assert.ok(verifyWire(await specialist.take(),routerBrief).includes(ordinary));
    await specialist.step('Home','create_task',packet=>({operation_key:'child',title:childTitle,brief:'Check the fixture quantities.',
      parent_task:packet.ref('Home',title),assignee:packet.ref('Home','Auditor')}),{refs:['parent_task','assignee']});
    await specialist.finish();

    await auditor.demand(childTitle);
    verifyWire(await auditor.take(),executorBrief);
    await auditor.finish();
    await stop();

    const office=new DatabaseSync(join(root,'office.sqlite'),{readOnly:true});
    const journal=new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
    try {
      assert.equal(office.prepare('PRAGMA user_version').get().user_version,10);
      assert.deepEqual(office.prepare('SELECT position_brief FROM employees WHERE position_brief IS NOT NULL ORDER BY name').all()
        .map(r=>r.position_brief),[executorBrief,routerBrief]);
      assert.deepEqual(office.prepare('PRAGMA foreign_key_check').all(),[]);
      assert.ok(journal.prepare('SELECT instructions FROM agents').all().every(row=>marked.every(text=>!row.instructions.includes(text))));
    } finally {office.close();journal.close();}
  } finally {
    model.stop();
    try {await stop();} finally {await new Promise(resolve=>model.server.close(resolve));await rm(temp,{recursive:true,force:true});}
  }
});
