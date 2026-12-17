import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { scriptedCompanyNames } from './fixtures/office-company.mjs';

const listen=async server=>{server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+server.address().port;};
const systemText='One isolated model validation. Answer only the new text. No tools or prior work are available.';
const freshText='\n新的确认内容。\nOnly the Owner’s new typed text.\n';
const answer='ISOLATED-FRESH-ANSWER-784';
const oldCanary='OLD-PRIVATE-OFFICE-TEXT-993';
const oldAfterStaging='OLD-PENDING-AFTER-STAGING-443';

for(const scenario of ['answered','redirect','http-refusal','unknown','restore-before-arm']) {
  test('isolated model validation: '+scenario,{timeout:55000},async()=>{
    const parent=await realpath(await mkdtemp(join(tmpdir(),'aotui-model-validation-')));
    const root=join(parent,'space'),descriptor=join(parent,'endpoint.json');
    const launcher=fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url));
    const model=scriptedActors({additionalActors:['Hold1','Hold2']});
    const oldURL=await listen(model.server);
    let diverted=0;
    const sink=createServer((_req,res)=>{diverted++;res.writeHead(500).end();});
    const sinkURL=await listen(sink);
    const packets=[], arrived=Promise.withResolvers();
    const target=createServer(async(req,res)=>{
      const chunks=[];
      for await(const chunk of req) chunks.push(chunk);
      const raw=Buffer.concat(chunks);
      packets.push({raw,method:req.method,path:req.url,intendedCredential:req.headers.authorization==='Bearer validation-synthetic-only'});
      arrived.resolve();
      if(scenario==='unknown') return;
      if(scenario==='http-refusal') {res.writeHead(503,{'content-type':'application/json'}).end('{"error":{"message":"synthetic refusal"}}');return;}
      if(scenario==='redirect') {res.writeHead(307,{location:sinkURL+'/do-not-forward'}).end();return;}
      const frame=(delta,finish_reason)=>'data: '+JSON.stringify({id:'validation-response',object:'chat.completion.chunk',
        model:'new-model',choices:[{index:0,delta,finish_reason}]})+'\n\n';
      res.writeHead(200,{'content-type':'text/event-stream'}).end(
        frame({role:'assistant',content:answer},null)+frame({},'stop')+'data: [DONE]\n\n');
    });
    const targetURL=await listen(target);
    let child,exit,api,stderr='',stdout='';
    async function start() {
      child=spawn(process.execPath,[launcher,'--data-dir',root,'--descriptor',descriptor],{stdio:['ignore','pipe','pipe']});
      child.stderr.on('data',data=>{stderr=(stderr+data).slice(-3000);});
      child.stdout.on('data',data=>{stdout=(stdout+data).slice(-9000);});
      exit=once(child,'exit');
      await Promise.race([once(child.stdout,'data',{signal:AbortSignal.timeout(10000)}),exit.then(()=>{throw Error(stderr);})]);
      const {apiUrl,token}=JSON.parse(await readFile(descriptor));
      api=async(path,body,status=200,ownerToken=token)=>{
        const res=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-aotui-local-token':ownerToken},
          ...(body&&{body:JSON.stringify(body)})});
        const result=await res.json();
        assert.equal(res.status,status,JSON.stringify(result));
        assert.doesNotMatch(JSON.stringify(result),/validation-synthetic-only|old-synthetic-only/);
        return result;
      };
    }
    async function stop() {
      if(!child) return;
      const process=child,pending=exit;
      child=undefined;
      process.kill('SIGTERM');
      const [code]=await bounded(pending,'model validation Host shutdown').catch(async err=>{process.kill('SIGKILL');await pending;throw err;});
      assert.equal(code,0,stderr);
    }
    async function until(read,predicate,tries=90) {
      let value;
      for(let i=0;i<tries;i++){
        value=await read();
        if(predicate(value)) return value;
        await delay(70);
      }
      assert.fail(JSON.stringify(value)+' '+stderr+' '+stdout);
    }
    try {
      await start();
      const {profile:prior}=await api('system/model-profiles',{operationKey:'prior',providerId:'compatible',modelId:'old-model',
        baseURL:oldURL+'/v1',apiKey:'old-synthetic-only'});
      const {profile:alternative}=await api('system/model-profiles',{operationKey:'alternative',providerId:'compatible',modelId:'new-model',
        baseURL:targetURL+'/separate',apiKey:'validation-synthetic-only'});
      const seed={operationKey:'company',name:'Isolated validation',overview:'Synthetic company context',
        modelProfileId:prior.profileId,employeeNames:scriptedCompanyNames};
      const company=await api('companies',seed);
      const path='tenants/'+company.tenantId+'/', governance=path+'governance/host', intake=path+'chief/messages';
      const employee=(await api(governance)).agents.find(row=>row.displayName===scriptedCompanyNames.companyHead);
      const profilePath=path+'organization/employees/'+employee.employeeId, route=profilePath+'/model-cutover';
      const status=async()=> (await api(profilePath)).profile.modelCutover;
      await api(intake,{operationKey:'old-source',content:oldCanary});
      await model.chief.demand('Owner');
      await model.chief.open('Home','Owner');
      const oldPacket=await model.chief.take();
      assert.ok(oldPacket.view('Conversation','Owner').body.includes(oldCanary));
      assert.ok(oldPacket.wire.tools.length);
      await model.chief.finish();
      await until(()=>api(governance),view=>!view.capacity.activeRuns);
      const control=(action,key,rev,httpStatus)=>api(governance+'/actions',
        {action,operationKey:key,expectedControlRevision:rev,agentId:employee.agentId,reason:'Synthetic isolated validation test.'},httpStatus);
      await control('pause','pause',1);
      await until(status,s=>s?.status==='available');
      const targetBinding={modelProfileId:alternative.profileId,expectedProfileRevision:alternative.configurationRevision};
      await api(route,{operationKey:'stage',expectedControlRevision:2,...targetBinding});
      const staged=await status();
      assert.equal(staged.targetProfileRevision,alternative.configurationRevision);
      assert.equal(staged.canValidate,true);
      assert.equal(staged.canRestore,true);
      const intent={operationKey:'validation',expectedControlRevision:3,...targetBinding,content:freshText};
      const validate=route+'/validate';
      await api(validate,intent,403,'wrong-token');
      await api(validate,{...intent,expectedProfileRevision:alternative.configurationRevision+1},409);
      await api(validate,{...intent,content:'中'.repeat(683)},400);
      await api(validate,{...intent,previousRef:'unrequested-record'},400);
      assert.deepEqual(packets,[]);
      if(scenario==='restore-before-arm') {
        for(const chief of ['Hold1','Hold2']) {
          const {tenantId}=await api('companies',{...seed,operationKey:chief,employeeNames:{...seed.employeeNames,companyHead:chief}});
          await api('tenants/'+tenantId+'/chief/messages',{operationKey:'held',content:'Hold one legitimate ordinary permit.'});
          await model.actor(chief).take();
        }
        assert.equal((await api(governance)).capacity.activeRuns,2);
      } else {
        // The earlier Agent's valid Office duty is still recognized, not borrowed into this input.
        await api(intake,{operationKey:'queued-ordinary',content:oldAfterStaging});
        await until(()=>api(governance),view=>view.agents.find(a=>a.agentId===employee.agentId).pendingAttentionCount===1);
      }
      const receipt=await api(validate,intent);
      assert.deepEqual(receipt,{agentId:employee.agentId,modelProfileId:alternative.profileId,controlRevision:3,status:'queued'});
      assert.deepEqual(await api(validate,intent),receipt);
      assert.equal((await api(validate,{...intent,content:'do not silently replace input'},409)).error.code,'IDEMPOTENCY_CONFLICT');
      if(scenario==='restore-before-arm') {
        await until(status,s=>s?.validation?.status==='queued'&&s.canRestore);
        await api(route+'/restore',{operationKey:'original-only',expectedControlRevision:3});
        for(const chief of ['Hold1','Hold2']) await model.actor(chief).finish();
        await until(()=>api(governance),view=>!view.capacity.activeRuns);
        assert.deepEqual(packets,[]);
      } else {
        await bounded(arrived.promise,'new explicit compatible Chat request');
        assert.equal(packets.length,1);
        const packet=packets[0], wire=JSON.parse(packet.raw);
        assert.deepEqual([packet.method,packet.path,packet.intendedCredential],['POST','/separate/chat/completions',true]);
        assert.equal(wire.model,'new-model');
        assert.deepEqual(wire.messages,[{role:'system',content:systemText},{role:'user',content:freshText}]);
        assert.equal(wire.tools,undefined);
        assert.equal((await api(governance)).capacity.activeWorkers,0);
        assert.doesNotMatch(packet.raw.toString(),new RegExp([oldCanary,oldAfterStaging,'Host Attention','MyRole','Resident'].join('|')));
        const want=scenario==='answered'?'answered':scenario==='http-refusal'?'rejected':'sent-unconfirmed';
        await until(status,s=>s?.validation?.status===want&&s.canRestore===false);
        await api(route+'/restore',{operationKey:'after-admission',expectedControlRevision:3},409);
        await control('resume','still-not-normal',3,409);
        assert.equal((await api(governance)).agents.find(a=>a.agentId===employee.agentId).pendingAttentionCount,1);
        if(scenario==='unknown') {
          // A provider that never provides any headers must not hold a shared permit indefinitely.
          await until(()=>api(governance),view=>view.capacity.activeRuns===0&&
            view.agents.find(a=>a.agentId===employee.agentId).activity.hostStatus.primary==='Dormant',320);
          assert.deepEqual((await status()).validation,{status:'sent-unconfirmed'});
        }
        await stop();
        await start();
        assert.deepEqual(await api(validate,intent),receipt);
        assert.deepEqual((await status()).validation,want==='answered'?{status:want,text:answer}:{status:want});
        await delay(1100);
        assert.equal(packets.length,1);
      }
      assert.equal(diverted,0);
      await stop();
      const db=new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
      try {
        const q=db.prepare('SELECT * FROM modelRequests WHERE modelProfileId=?').all(alternative.profileId);
        assert.equal(q.length,scenario==='restore-before-arm'?0:1);
        if(q.length) {
          const req=q[0], raw=packets[0].raw;
          const c=db.prepare('SELECT * FROM modelAttempts WHERE requestId=?').all(req.requestId);
          assert.equal(c.length,1);
          assert.equal(c[0].inputDigest,createHash('sha256').update(raw).digest('hex'));
          assert.equal(c[0].inputBytes,raw.length);
          assert.equal(db.prepare('SELECT count(*) AS n FROM requestMembers WHERE requestId=?').get(req.requestId).n,0);
          assert.equal(db.prepare('SELECT count(*) AS n FROM operations WHERE requestId=?').get(req.requestId).n,0);
          const {publicationSeq,activeCheckpointId}=db.prepare('SELECT * FROM sessions WHERE sessionId=?').get(req.sessionId);
          assert.equal(publicationSeq,0);
          assert.equal(activeCheckpointId,null);
          const h=db.prepare('SELECT body FROM runSettlements WHERE hostEpoch=? AND agentId=? AND runId=? AND permitId=?')
            .get(req.hostEpoch,req.agentId,req.runId,req.permitId);
          if(scenario==='answered'){
            assert.equal(req.status,'accepted');
            assert.deepEqual(JSON.parse(req.parts),[{type:'text',text:answer}]);
            assert.equal(JSON.parse(h.body).kind,'normal-final');
          } else {
            assert.equal(req.status,'interrupted');
            const actual=JSON.parse(h.body).attempts.filter(a=>a.transport==='attempted'||a.transport==='uncertain');
            assert.equal(actual.length,1);
            assert.equal(actual[0].attempt.inputDigest,c[0].inputDigest);
            if(scenario==='http-refusal') assert.equal(actual[0].httpStatus,503);
          }
        }
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
      } finally {db.close();}
    } finally {
      model.stop();
      try {await stop();} finally {
        await Promise.all([model.server,target,sink].map(server=>new Promise(resolve=>server.close(resolve))));
        await rm(parent,{recursive:true,force:true});
      }
    }
  });
}
