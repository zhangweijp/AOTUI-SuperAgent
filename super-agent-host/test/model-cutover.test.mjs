import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { scriptedCompanyNames } from './fixtures/office-company.mjs';

test('the product desktop isolates a used model change across reboot and only the exact prior recipient can be restored', {timeout:65000}, async()=>{
  const parent=await realpath(await mkdtemp(join(tmpdir(),'aotui-model-cutover-')));
  const root=join(parent,'space'), descriptor=join(parent,'endpoint.json');
  const launcher=fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url));
  const model=scriptedActors(), originalWire=[], proposedWire=[];
  const separate=createServer(async (req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    proposedWire.push(Buffer.concat(chunks));
    res.writeHead(400,{'content-type':'application/json'}).end('{"error":{"message":"Synthetic unexpected target call"}}');
  });
  model.server.prependListener('request',req=>originalWire.push(req.headers.authorization==='Bearer old-synthetic-only'));
  model.server.listen(0,'127.0.0.1');separate.listen(0,'127.0.0.1');
  await Promise.all([once(model.server,'listening'),once(separate,'listening')]);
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
      const result=await res.json();
      assert.equal(res.status,status,JSON.stringify(result));
      assert.doesNotMatch(JSON.stringify(result),/old-synthetic-only|new-synthetic-only|unexpected-replacement/);
      return result;
    };
  }

  async function stop() {
    if (!child) return;
    const process=child, pending=exit;
    child=undefined;
    process.kill('SIGTERM');
    const [code]=await bounded(pending,'model cutover Host shutdown').catch(async error=>{
      process.kill('SIGKILL');await pending;throw error;
    });
    assert.equal(code,0,errors);
  }

  async function until(read,predicate) {
    for(let n=0;n<48;n++) {
      const value=await read();
      if(predicate(value)) return value;
      await delay(75);
    }
    assert.fail('The committed control and Office duty did not reconcile.');
  }

  try {
    await start();
    const oldInput={operationKey:'old',providerId:'compatible',modelId:'old-model',
      baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1',apiKey:'old-synthetic-only'};
    const {profile:unusedProfile}=await api('system/model-profiles',oldInput);
    const {profile:target}=await api('system/model-profiles',{operationKey:'target',providerId:'compatible',modelId:'new-model',
      baseURL:'http://127.0.0.1:'+separate.address().port+'/v1',apiKey:'new-synthetic-only'});
    const unusedEdit={...oldInput,profileId:unusedProfile.profileId,operationKey:'edit-before-use',baseURL:target.baseURL,modelId:'unused-draft'};
    const {profile:unused}=await api('system/model-profiles',unusedEdit);
    assert.equal(unused.baseURL,target.baseURL);
    assert.equal(unused.configurationRevision,unusedProfile.configurationRevision+1);
    const {profile:original}=await api('system/model-profiles',{...oldInput,profileId:unusedProfile.profileId,operationKey:'choose-original-before-use'});
    const seed={operationKey:'company',name:'Cutover synthetic',overview:'No production data.',
      modelProfileId:original.profileId,employeeNames:scriptedCompanyNames};
    const company=await api('companies',seed), other=await api('companies',{...seed,operationKey:'other-company'});
    const path='tenants/'+company.tenantId+'/', roster=path+'governance/host', oldCase='OLD-BUSINESS-CANARY-72644';
    const governs=async()=> (await api(roster)).agents.find(row=>row.displayName===scriptedCompanyNames.companyHead);
    const agent=await governs(), employee='organization/employees/'+agent.employeeId;
    const route=path+employee+'/model-cutover', inspect=async()=> (await api(path+employee)).profile;
    const control=(action,operationKey,expectedControlRevision,status)=>api(roster+'/actions',
      {action,operationKey,agentId:agent.agentId,expectedControlRevision,reason:'Control only this synthetic old role.'},status);
    const attempt={operationKey:'stage',expectedControlRevision:2,modelProfileId:target.profileId,expectedProfileRevision:target.configurationRevision};
    assert.equal((await inspect()).modelCutover,undefined);
    await api(route,attempt,403,'wrong-local-token');
    await api('tenants/'+other.tenantId+'/'+employee+'/model-cutover',attempt,404);
    await api(route,{...attempt,expectedControlRevision:1},409);

    const vault=join(root,'model-credentials');
    await api(path+'chief/messages',{operationKey:'old-intake',content:oldCase});
    await model.chief.demand('Owner');
    const routeInput={...oldInput,profileId:original.profileId};
    const beforeArmedEdit=(await readdir(vault)).sort();
    assert.equal((await api('system/model-profiles',{...routeInput,operationKey:'try-edit-in-flight',modelId:'blocked-in-flight'},409))
      .error.code,'CONFLICT');
    assert.deepEqual((await readdir(vault)).sort(),beforeArmedEdit);
    await model.chief.open('Home','Owner');
    assert.ok((await model.chief.take()).view('Conversation','Owner').body.includes(oldCase));
    await model.chief.finish();
    await until(()=>api(roster),data=>data.capacity.activeRuns===0);
    await control('pause','pause-and-release',1);
    const ready=await until(inspect,profile=>profile.modelCutover?.status==='available');
    assert.equal(ready.modelCutover.controlRevision,2);
    const beforeUsedEdits=(await readdir(vault)).sort();
    for (const [field, value] of [['baseURL',target.baseURL],['providerId','openrouter'],['modelId','different-at-gateway'],
      ['apiKey','unexpected-replacement']]) {
      assert.equal((await api('system/model-profiles',{...routeInput,[field]:value,operationKey:'used-change-'+field},409))
        .error.code,'CONFLICT');
    }
    assert.deepEqual((await api('system/model-profiles',unusedEdit)).profile,unused);
    assert.deepEqual((await readdir(vault)).sort(),beforeUsedEdits);
    assert.deepEqual(proposedWire,[]);
    const stillOriginal=(await api('system/bootstrap-status')).modelProfiles.find(row=>row.profileId===original.profileId);
    assert.deepEqual(stillOriginal,original);
    const {profile:labelOnly}=await api('system/model-profiles',{...routeInput,operationKey:'before-stage-label',
      baseURL:original.baseURL+'/',label:'Renamed before cutover'});
    assert.equal(labelOnly.label,'Renamed before cutover');
    assert.equal(labelOnly.configurationRevision,original.configurationRevision);
    const stale=await api(route,{...attempt,expectedProfileRevision:target.configurationRevision+1},409);
    assert.equal(stale.error.code,'REVISION_CONFLICT');
    const result=await api(route,attempt);
    assert.deepEqual(result,{agentId:agent.agentId,modelProfileId:target.profileId,controlRevision:3,status:'awaiting_source_approval'});
    assert.deepEqual(await api(route,attempt),result);
    assert.equal((await api(route,{...attempt,modelProfileId:original.profileId},409)).error.code,'IDEMPOTENCY_CONFLICT');
    let now=await inspect();
    assert.equal(now.modelCutover.status,'awaiting_source_approval');
    assert.equal(now.modelCutover.canRestore,true);
    assert.equal(now.initialModelControlRevision,undefined);
    assert.deepEqual((await governs()).appGrants,agent.appGrants);
    await control('resume','blocked-resume',3,409);
    assert.deepEqual(proposedWire,[]);

    await stop();
    await start();
    assert.deepEqual(await api(route,attempt),result);
    assert.equal((await inspect()).modelCutover.status,'awaiting_source_approval');
    // Original authorized incoming duty can still be reliably recorded, never sent to the staged model.
    await api(path+'chief/messages',{operationKey:'while-isolated',content:'Synthetic never offered to staged recipient.'});
    await until(governs,record=>record.pendingAttentionCount===1);
    await control('resume','still-blocked-after-restart',3,409);
    const beforeRejected=(await readdir(vault)).sort();
    await api('system/model-profiles',{...oldInput,profileId:original.profileId,operationKey:'bypass-original',modelId:'forbidden-drift',
      baseURL:target.baseURL,apiKey:'unexpected-replacement'},409);
    assert.deepEqual((await readdir(vault)).sort(),beforeRejected);
    assert.deepEqual(proposedWire,[]);
    const restore={operationKey:'restore',expectedControlRevision:3};
    const restored=await api(route+'/restore',restore);
    assert.deepEqual(restored,{agentId:agent.agentId,modelProfileId:original.profileId,controlRevision:4,status:'restored'});
    assert.deepEqual(await api(route+'/restore',restore),restored);
    assert.equal((await governs()).pendingAttentionCount,1);
    assert.equal((await governs()).operationalControl.paused,true);
    const beforeSecondRejected=(await readdir(vault)).sort();
    await api('system/model-profiles',{...oldInput,profileId:original.profileId,operationKey:'bypass-after-restore',
      baseURL:target.baseURL,apiKey:'unexpected-replacement'},409);
    assert.deepEqual((await readdir(vault)).sort(),beforeSecondRejected);
    const {profile:renamed}=await api('system/model-profiles',{...oldInput,profileId:original.profileId,operationKey:'label-only',
      label:'Explicit original recipient'});
    assert.equal(renamed.configurationRevision,original.configurationRevision);
    await control('resume','deliberate-original-resume',4);
    await model.chief.demand('Owner');
    const accepted=await model.chief.take();
    assert.equal(accepted.wire.model,'old-model');
    assert.ok(accepted.wire.messages.some(m=>m.role==='assistant'&&JSON.stringify(m.content).includes(
      'I have reviewed the current Office responsibilities.')), 'Restoration must use the original durable Assistant reply.');
    await model.chief.open('Home','Owner');
    const restoredConversation=(await model.chief.take()).view('Conversation','Owner').body;
    assert.ok(restoredConversation.includes(oldCase));
    assert.ok(restoredConversation.includes('Synthetic never offered to staged recipient.'));
    await model.chief.finish();
    await until(()=>api(roster),data=>data.capacity.activeRuns===0);
    await stop();

    const db=new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
    try {
      const sessions=db.prepare('SELECT * FROM sessions WHERE agentId=?').all(agent.agentId);
      assert.equal(sessions.length,2);
      assert.equal(sessions.filter(s=>s.archivedAtMs===null).length,1);
      const staged=sessions.find(s=>s.archivedAtMs!==null);
      assert.equal(staged.publicationSeq,0);
      assert.equal(staged.activeCheckpointId,null);
      assert.equal(db.prepare('SELECT count(*) AS n FROM modelRequests WHERE sessionId=? OR modelProfileId=?').get(staged.sessionId,target.profileId).n,0);
      assert.equal(db.prepare("SELECT count(*) AS n FROM attention WHERE agentId=? AND status<>'HandedOff'").get(agent.agentId).n,0);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    } finally {db.close();}
    assert.ok(originalWire.length>=3&&originalWire.every(Boolean));
    assert.deepEqual(proposedWire,[]);
  } finally {
    model.stop();
    try {await stop();} finally {
      await Promise.all([model.server,separate].map(server=>new Promise(resolve=>server.close(resolve))));
      await rm(parent,{recursive:true,force:true});
    }
  }
});
