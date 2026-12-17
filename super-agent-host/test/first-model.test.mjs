import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { scriptedCompanyNames } from './fixtures/office-company.mjs';

test('Owner can correct only a paused employee before any C, while original demand and grants stay intact', {timeout:45000}, async()=>{
  const parent=await realpath(await mkdtemp(join(tmpdir(),'aotui-initial-model-')));
  const root=join(parent,'space'), descriptor=join(parent,'endpoint.json');
  const launcher=fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url));
  const model=scriptedActors();
  const traffic=[];
  model.server.prependListener('request',req=>traffic.push({path:req.url,isSelected:req.headers.authorization==='Bearer selected-local'}));
  model.server.listen(0,'127.0.0.1');
  await once(model.server,'listening');
  let child,exit,api,errors='';
  async function start() {
    child=spawn(process.execPath,[launcher,'--data-dir',root,'--descriptor',descriptor],{stdio:['ignore','pipe','pipe']});
    child.stderr.on('data',bytes=>{errors=(errors+bytes).slice(-4000);});
    exit=once(child,'exit');
    await Promise.race([once(child.stdout,'data',{signal:AbortSignal.timeout(10000)}),exit.then(()=>{throw Error(errors);})]);
    const {apiUrl,token}=JSON.parse(await readFile(descriptor));
    api=async(path,body,status=200,credential=token)=>{
      const res=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-aotui-local-token':credential},
        ...(body&&{body:JSON.stringify(body)})});
      const data=await res.json();
      assert.equal(res.status,status,JSON.stringify(data));
      assert.doesNotMatch(JSON.stringify(data),/initial-local|selected-local/);
      return data;
    };
  }
  async function stop() {
    if(!child) return;
    const process=child,waiting=exit;
    child=undefined;
    process.kill('SIGTERM');
    const [code]=await bounded(waiting,'first model Host release',14000).catch(async error=>{
      process.kill('SIGKILL');await waiting;throw error;
    });
    assert.equal(code,0,errors);
  }

  try {
    await start();
    const profile=(label,key)=>api('system/model-profiles',{operationKey:label,providerId:'compatible',modelId:label,
      baseURL:'http://127.0.0.1:'+model.server.address().port+'/'+label+'/v1',apiKey:key}).then(result=>result.profile);
    const initial=await profile('default-model','initial-local'),selected=await profile('selected-model','selected-local');
    const seed={operationKey:'company',name:'Initial choice',overview:'Only synthetic records',modelProfileId:initial.profileId,
      employeeNames:scriptedCompanyNames};
    const company=await api('companies',seed);
    const other=await api('companies',{...seed,operationKey:'other-company',name:'Other'});
    const path='tenants/'+company.tenantId+'/', otherPath='tenants/'+other.tenantId+'/';
    const current=async()=> (await api(path+'governance/host')).agents.find(row=>row.displayName===scriptedCompanyNames.companyHead);
    const agent=await current();
    const person='organization/employees/'+agent.employeeId, route=path+person+'/initial-model';
    const control=(action,operationKey,expectedControlRevision)=>api(path+'governance/host/actions',
      {action,operationKey,agentId:agent.agentId,expectedControlRevision,reason:'Synthetic test of first model selection'});
    const input={operationKey:'initial-selection',expectedControlRevision:1,modelProfileId:selected.profileId,
      expectedProfileRevision:selected.configurationRevision};
    assert.equal((await api(path+person)).profile.initialModelControlRevision,undefined);
    await api(route,input,403,'wrong-local-token');
    await api(otherPath+person+'/initial-model',input,404);
    await api(route,input,409);
    assert.equal((await current()).operationalControl.controlRevision,1);

    await control('pause','original-pause',1);
    const owner=await api(path+'chief/messages',{operationKey:'owner-demand',content:'Please assess the synthetic records.'});
    let paused=await current();
    for(let n=0; paused.pendingAttentionCount===0 && n<50; n++){await delay(50);paused=await current();}
    assert.equal(paused.pendingAttentionCount,1);
    assert.equal((await api(path+person)).profile.initialModelControlRevision,2);
    const rebind={...input,expectedControlRevision:2};
    const stale=await api(route,{...rebind,expectedProfileRevision:selected.configurationRevision+1},409);
    assert.equal(stale.error.code,'REVISION_CONFLICT');
    const result=await api(route,rebind);
    assert.deepEqual(result,{agentId:agent.agentId,modelProfileId:selected.profileId,controlRevision:3});
    assert.deepEqual(await api(route,rebind),result);
    assert.equal((await api(route,{...rebind,modelProfileId:initial.profileId},409)).error.code,'IDEMPOTENCY_CONFLICT');
    const stillPaused=await current();
    assert.equal(stillPaused.operationalControl.paused,true);
    assert.equal(stillPaused.pendingAttentionCount,1);
    assert.deepEqual(stillPaused.appGrants,agent.appGrants);
    assert.deepEqual(traffic,[]);
    assert.equal((await api(path+person)).profile.modelProfile.profileId,selected.profileId);

    await stop();
    await start();
    assert.deepEqual(await api(route,rebind),result);
    await control('resume','explicit-resume',3);
    await model.chief.demand('Owner');
    const accepted=await model.chief.take();
    assert.equal(accepted.wire.model,'selected-model');
    assert.deepEqual(traffic,[{path:'/selected-model/v1/chat/completions',isSelected:true}]);
    assert.ok(accepted.ref('Home','Owner'));
    // The first Home wire offers the original conversation, not private DM body.
    await model.chief.open('Home','Owner');
    assert.ok((await model.chief.take()).view('Conversation','Owner').body.includes('Please assess the synthetic records.'));
    assert.ok(traffic.every(request=>request.isSelected&&request.path==='/selected-model/v1/chat/completions'));
    await model.chief.finish();
    await control('pause','pause-after-c',4);
    assert.equal((await api(path+person)).profile.initialModelControlRevision,undefined);
    await api(route,{...rebind,operationKey:'must-not-rebind',modelProfileId:initial.profileId,expectedControlRevision:5,
      expectedProfileRevision:initial.configurationRevision},409);
    assert.deepEqual(await api(route,rebind),result);
    assert.equal((await api(path+'chief/messages')).items[0].messageId,owner.message.messageId);
    assert.deepEqual((await current()).appGrants,agent.appGrants);
    await stop();

    const db=new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
    try {
      assert.equal(db.prepare('SELECT count(*) AS n FROM sessions WHERE agentId=?').get(agent.agentId).n,1);
      assert.ok(db.prepare('SELECT requestId FROM modelRequests WHERE agentId=? AND modelProfileId=?').get(agent.agentId,selected.profileId));
      assert.equal(db.prepare('SELECT count(*) AS n FROM modelRequests WHERE agentId=? AND modelProfileId=?').get(agent.agentId,initial.profileId).n,0);
    } finally {db.close();}
  } finally {
    model.stop();
    try {await stop();} finally {await new Promise(resolve=>model.server.close(resolve));await rm(parent,{recursive:true,force:true});}
  }
});
