import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { createScheduler } from '../src/agent/scheduler.mjs';
import { createCompanies } from '../src/human-api/companies.mjs';
import { startHostProcess } from '../src/launcher/index.mjs';
import { modelKeyFiles } from '../src/model/profiles.mjs';
import { hashValue } from '../src/storage/files.mjs';
import { registryMethods } from '../src/storage/registry.mjs';
import { createAttentionRequestId, openHostFromParent, provisionHostSpace } from '../src/storage/index.mjs';
import { mainSchema, v8 } from '../src/storage/schema.mjs';

const me=fileURLToPath(import.meta.url), modulePath=fileURLToPath(new URL('./fixtures/attention-probe.mjs',import.meta.url));
const id='alpha', tool='probe-Inbox-record';

async function service(root,endpoint,providerId) {
  const store=await openHostFromParent(root), vault=modelKeyFiles(root), events={invalidate(){}};
  const human=createCompanies({store,vault,events}), inbox=join(root,'inbox'),effects=join(root,'effects');
  let profileId=store.getAgent(id)?.modelProfileId;
  function profile(key,modelId='fixture',label='Probe',credential='local-fixture') {
    const result=human.modelProfile({}, {}, {operationKey:key,...(profileId&&{profileId}),providerId,modelId,
      baseURL:endpoint,apiKey:credential,label});
    return result.profile.profileId;
  }
  if(!profileId) {
    profileId=profile('initial');
    const a=store.ensureAgentBinding({agentId:id,tenantId:'tenant',name:id,modelProfileId:profileId,installationId:'inbox',appDefinitionId:'probe'});
    const req={agentId:id,installationId:'inbox',incarnationId:a.incarnationId,grantId:a.grantId,requestId:createAttentionRequestId(a.grantId)};
    writeFileSync(inbox,JSON.stringify(req));
    store.acceptAttention({principalId:a.principalId,grantId:a.grantId},req);
  }
  const runs=[],accepted=[],newOperations=[];
  const app={name:'probe',appDefinitionId:'probe',modulePath,viewType:'Inbox',
    prepare({resource}) {const publication=join(root,resource.resourceRunId+'.publication');return {publication,config:{agentId:id,inbox,publication,effects}};},
    readPublication({launch,requestIds}) {const row=JSON.parse(readFileSync(launch.publication));return {sourceEpoch:row.sourceEpoch,requestIds:requestIds.filter(r=>r===row.requestId)};}};
  const scheduler=createScheduler({store:{...store,
    recordAcceptedResponse(input) {const result=store.recordAcceptedResponse(input);accepted.push({requestId:result.requestId,attentionIds:input.coveredAttentionIds});return result;},
    armOperation(input) {const result=store.armOperation(input);newOperations.push(input.operationId);return result;},
    recordRunSettlement(input) {const result=store.recordRunSettlement(input);runs.push(input);return result;}
  },root,vault,events,applications:[app],maxWorkers:1,maxConcurrentRuns:1});
  function status() {
    return {epoch:store.hostEpoch,gate:store.getProviderRetry(id),activity:scheduler.activity({agentId:id}),pending:store.listPendingAttention(id),
      session:store.getSession(id),binding:store.getInstallation(id,'inbox'),agent:store.getAgent(id),profile:store.getModelProfile(profileId).revision,
      effects:existsSync(effects)?readFileSync(effects,'utf8').trim().split('\n').map(JSON.parse):[],runs,accepted,newOperations,
      history:store.listInteractionHistory(id).map(u=>u.requestId)};
  }
  process.on('message',async m=>{
    if(m.type!=='retry.command') return;
    try {
      let result;
      if(m.verb==='status') result=status();
      if(m.verb==='reserve') result=store.reserveRecoveryActivation(id,m.args);
      if(m.verb==='newMessage') {
        const a=store.getInstallation(id,'inbox');
        const req={agentId:id,installationId:'inbox',incarnationId:a.incarnationId,grantId:a.grantId,requestId:createAttentionRequestId(a.grantId)};
        writeFileSync(inbox,JSON.stringify(req));
        result=store.acceptAttention({principalId:a.principalId,grantId:a.grantId},req);
      }
      if(m.verb==='start') {await scheduler.start();result=true;}
      if(m.verb==='profile') {profile(...m.args);scheduler.wake();result=status();}
      if(m.verb==='control') {
        const action=m.args;
        const saved=store.setControl({tenantId:'tenant',agentId:id,reason:'Operator action for the original event.',...action});
        await scheduler.control({agentId:id},action);result=saved;
      }
      if(m.verb==='late') result=store.recordRunSettlement(m.args);
      if(m.verb==='stop') {await scheduler.close();store.close();}
      process.send({type:'retry.result',seq:m.seq,result},()=>{if(m.verb==='stop')process.disconnect();});
    } catch(error) {process.send({type:'retry.result',seq:m.seq,error:error.code??'FAILED'});}
  });
  process.send({type:'retry.ready'});
}

async function fixture(t,providerId='compatible') {
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'provider-retry-')),root=join(dir,'space');
  const traffic={requests:[],status:429,firstTool:false,toolSent:false,sharedPool:false};
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks)), replay=body.messages.some(m=>m.role==='tool' && m.tool_call_id==='original-native');
    const native=traffic.firstTool && !traffic.toolSent;
    traffic.requests.push({model:body.model,replay,native,status:native?200:traffic.status});
    if (traffic.disconnect) return req.socket.destroy();
    if(traffic.hold) await traffic.hold;
    if(res.destroyed) return;
    if(!native && traffic.status!==200) {
      res.writeHead(traffic.status,{'content-type':'application/json'});
      res.end(JSON.stringify({error:{code:traffic.status,message:'Fixture refused the request.',
        ...(traffic.sharedPool && {metadata:{limit_source:'upstream_provider_shared_pool'}})}}));return;
    }
    if(native) traffic.toolSent=true;
    const delta=native ? {tool_calls:[{index:0,id:'original-native',type:'function',function:{name:tool,arguments:'{"args":{},"refSlots":[]}'}}]} : {content:'Reviewed.'};
    const frame=(d,finish_reason)=>'data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:body.model,
      choices:[{index:0,delta:d,finish_reason}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});res.end(frame({role:'assistant',...delta},null)+frame({},native?'tool_calls':'stop')+'data: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');provisionHostSpace(root);
  let child,seq=0;
  const rpc=async(verb,args)=>{
    const n=++seq,proc=child.child;
    return new Promise((ok,no)=>{
      const cleanup=()=>{proc.off('message',got);proc.off('exit',exited);clearTimeout(timer);};
      const got=m=>{if(m.type!=='retry.result'||m.seq!==n)return;cleanup();m.error?no(Object.assign(Error(m.error),{code:m.error})):ok(m.result);};
      const exited=()=>{cleanup();no(Error('Host exited during '+verb));};
      const timer=setTimeout(()=>{cleanup();no(Error('Host command timed out: '+verb));},10000);
      proc.on('message',got);proc.once('exit',exited);
      proc.send({type:'retry.command',seq:n,verb,args},error=>{if(error){cleanup();no(error);}});
    });
  };
  async function open() {
    child=startHostProcess({root,entry:me,args:['--retry-host',root,'http://127.0.0.1:'+server.address().port+'/v1',providerId],stdio:['ignore','ignore','pipe','ipc']});
    let errors='';child.child.stderr.on('data',b=>{errors+=b.toString();});
    await new Promise((ok,no)=>{child.child.on('message',m=>{if(m.type==='retry.ready')ok();});child.child.once('exit',()=>no(Error(errors)));});
  }
  async function stop() {if(child){await rpc('stop');assert.equal((await child.exited).code,0);child=null;}}
  t.after(async()=>{if(child){child.child.kill('SIGKILL');await child.exited;}await new Promise(ok=>server.close(ok));rmSync(dir,{recursive:true,force:true});});
  async function until(predicate, timeout=18000) {
    const end=Date.now()+timeout;let state;
    do {state=await rpc('status');if(predicate(state))return state;await delay(35);} while(Date.now()<end);
    assert.fail(JSON.stringify({gate:state.gate,pending:state.pending,activity:state.activity,requests:traffic.requests,runs:state.runs}));
  }
  await open();
  return {root,traffic,open,stop,rpc,until};
}

function asEarlierVersion(root,version,stripHttp=false) {
  // Reconstruct the previous schema in the original closed temporary inode with the real C/H produced by the public Driver.
  const path=join(root,'host.sqlite'),db=new Database(path,{fileMustExist:true});
  try {
    db.pragma('foreign_keys=OFF');
    db.transaction(()=>{
      db.exec(`CREATE TEMP TABLE legacySessions AS
        SELECT sessionId,agentId,continuation,sourceRequestId,publicationSeq,activeCheckpointId
        FROM sessions WHERE archivedAtMs IS NULL AND modelCutover IS NULL;
        DROP TABLE sessions;
        ${mainSchema.match(/CREATE TABLE sessions \([\s\S]+?\) STRICT;/)[0]}
        ALTER TABLE sessions ADD COLUMN activeCheckpointId TEXT;
        INSERT INTO sessions SELECT * FROM legacySessions;
        DROP TABLE legacySessions;`);
      assert.deepEqual(db.pragma('foreign_key_check'),[]);
      const oldLedger=db.prepare('SELECT * FROM providerRetryState WHERE httpStatus<>404').all();
      const attempts=db.prepare('SELECT attentionId,providerAttempts FROM attention').all();
      db.exec('DROP TABLE providerRetryState;DROP INDEX requestsSessionSequence;ALTER TABLE attention DROP COLUMN providerAttempts;ALTER TABLE agents DROP COLUMN personality;');
      if(version===7) {
        db.prepare("UPDATE attention SET blockedReason='context_blocked',retryAtMs=NULL WHERE status='Pending'").run();
      } else {
        db.exec(v8);
        if(oldLedger.length) {
          for(const row of oldLedger) db.prepare('INSERT INTO providerRetryState VALUES(@sessionId,@requestId,@sourceRequestId,@failures,@httpStatus,@sinceMs,@retryAtMs)').run(row);
          for(const row of attempts) db.prepare('UPDATE attention SET providerAttempts=@providerAttempts WHERE attentionId=@attentionId').run(row);
        } else {
          // The released v8 treated an actual 404 like any ordinary interrupted C.
          db.prepare("UPDATE attention SET blockedReason=CASE WHEN attempts>=3 THEN 'context_blocked' ELSE 'retry_scheduled' END WHERE status='Pending'").run();
        }
      }
      if(stripHttp) {
        for(const row of db.prepare('SELECT hostEpoch,agentId,runId,body FROM runSettlements').all()) {
          const h=JSON.parse(row.body);
          for(const item of h.attempts??[]) {delete item.httpStatus;if(item.issue)delete item.issue.httpStatus;}
          if(h.issue)delete h.issue.httpStatus;
          const body=JSON.stringify(h);
          db.prepare('UPDATE runSettlements SET body=?,digest=? WHERE hostEpoch=? AND agentId=? AND runId=?')
            .run(body,hashValue(body),row.hostEpoch,row.agentId,row.runId);
        }
      }
      db.pragma('user_version='+version);
    })();
    const hash=hashValue(db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all());
    assert.equal(hash,version===7?'ea02e51b8ca22a3584d2e67e18927fa72ee46ba58d4a38c736a5a577e9bb1100':'590cf791e3dc86b9974e068095bb2cd85e14a10702f1fd4ce3d77260a6e936d4');
    const manifestPath=join(root,'space.identity'),manifest=JSON.parse(readFileSync(manifestPath));
    manifest.schema.main=hash;writeFileSync(manifestPath,JSON.stringify(manifest)+'\n');
  } finally {db.close();}
}

if(process.argv[2]==='--retry-host') await service(process.argv[3],process.argv[4],process.argv[5]);
else {
  test('exhausted transport survives restart and only an explicit resume releases the original message', {timeout:70000},async t=>{
    const f=await fixture(t);
    f.traffic.disconnect=true;
    await f.rpc('start');
    const failed=await f.until(s=>s.activity.blockingDetail==='E_TRANSPORT_UNCERTAIN' &&
      s.activity.blockingReason==='provider_auth_or_config_error',45000);
    const [original]=failed.pending;
    assert.equal(original.blockedReason,'context_blocked');
    const count=f.traffic.requests.length;
    await f.stop();
    // Mixed or uncorrelated journal evidence can never release a context block.
    const db=new Database(join(f.root,'host.sqlite'),{fileMustExist:true});
    try {
      const store=registryMethods({read:fn=>fn(db)});
      assert.deepEqual(store.transportInterruptions(id),[
        {attentionId:original.attentionId,retryable:true,historical:false},
      ]);
      for(const sql of [
        'UPDATE modelAttempts SET inputDigest=\'changed\' WHERE rowid=1',
        'UPDATE modelProfiles SET revision=revision+1',
        'UPDATE sessions SET publicationSeq=publicationSeq+1',
        'UPDATE requestMembers SET covered=1',
        'UPDATE agents SET controlRevision=controlRevision+1',
        'DELETE FROM runSettlements WHERE rowid=1',
      ]) {
        db.exec('BEGIN');
        try {
          db.exec(sql);
          assert.equal(store.transportInterruptions(id).some(x=>x.retryable || x.historical),false,sql);
        } finally {db.exec('ROLLBACK');}
      }
    } finally {db.close();}
    f.traffic.disconnect=false;
    f.traffic.status=200;
    await f.open();
    await f.rpc('start');
    const restored=await f.rpc('status');
    assert.equal(restored.activity.blockingDetail,'E_TRANSPORT_UNCERTAIN');
    assert.equal(restored.activity.nextRetryAt,null);
    assert.equal(restored.pending[0].attentionId,original.attentionId);
    const resume={action:'resume',operationKey:'retry-original-transport',expectedControlRevision:restored.agent.controlRevision};
    await assert.rejects(f.rpc('control',{...resume,expectedControlRevision:resume.expectedControlRevision+1}));
    assert.equal(f.traffic.requests.length,count);
    await f.rpc('control',resume);
    await f.rpc('control',resume);
    const done=await f.until(s=>!s.pending.length && s.history.length===1);
    assert.equal(f.traffic.requests.length,count+1);
    assert.deepEqual(done.accepted,[{requestId:done.history[0],attentionIds:[original.attentionId]}]);
  });

  test('a later handoff clears the stale transport warning without retrying or acknowledging the old event', {timeout:70000},async t=>{
    const f=await fixture(t);
    f.traffic.disconnect=true;
    await f.rpc('start');
    const failed=await f.until(s=>s.activity.blockingDetail==='E_TRANSPORT_UNCERTAIN' &&
      s.activity.blockingReason==='provider_auth_or_config_error',45000);
    const [original]=failed.pending;
    const count=f.traffic.requests.length;
    await f.stop();
    f.traffic.disconnect=false;
    f.traffic.status=200;
    await f.open();
    const newer=await f.rpc('newMessage');
    await f.rpc('start');
    const done=await f.until(s=>s.history.length===1 && s.pending.length===1);
    assert.equal(done.activity.blockingReason,'none');
    assert.deepEqual(done.accepted,[{requestId:done.history[0],attentionIds:[newer.attentionId]}]);
    assert.deepEqual(done.pending,[original]);
    await f.rpc('control',{action:'resume',operationKey:'resume-later',expectedControlRevision:done.agent.controlRevision});
    const after=await f.rpc('status');
    assert.deepEqual(after.pending,[original]);
    assert.equal(after.activity.blockingReason,'none');
    assert.equal(f.traffic.requests.length,count+1);

    // A previous version counted the old transport against every activation.
    // Reproduce the exhausted gate in the closed fixture, including its real receipts.
    await f.stop();
    const db=new Database(join(f.root,'host.sqlite'),{fileMustExist:true});
    try {
      assert.equal(db.prepare('UPDATE recoveryEpisodes SET attempts=3 WHERE agentId=? AND completed=0').run(id).changes,1);
      db.prepare("UPDATE agents SET recoveryBlocked=1,recoveryBlockReason='recovery_attempts_exhausted',controlRevision=controlRevision+1 WHERE agentId=?").run(id);
      const store=registryMethods({write:fn=>db.transaction(()=>fn(db))()});
      const clear={tenantId:'tenant',agentId:id,action:'clear_recovery_blocker',operationKey:'inspected',
        expectedControlRevision:after.agent.controlRevision+1,reason:'Reviewed stale recovery receipts'};
      for(const sql of [
        "UPDATE modelAttempts SET inputDigest='changed' WHERE rowid=1",
        "UPDATE requestMembers SET covered=0 WHERE covered=1",
        'DELETE FROM interactionUnits',
      ]) {
        db.exec('BEGIN');
        try {
          db.exec(sql);
          assert.throws(()=>store.setControl(clear),{code:'HOST_CONFLICT'});
        } finally {db.exec('ROLLBACK');}
      }
    } finally {db.close();}
    await f.open();
    const blocked=await f.rpc('status');
    assert.equal(blocked.activity.blockingDetail,'recovery_attempts_exhausted');
    await f.rpc('control',{action:'clear_recovery_blocker',operationKey:'verified',
      expectedControlRevision:blocked.agent.controlRevision});
    for(let i=0;i<5;i++) assert.deepEqual(await f.rpc('reserve','restart-'+i),{permitted:true,attempts:0});
    const next=await f.rpc('newMessage');
    await f.rpc('start');
    const resumed=await f.until(s=>s.history.length===2 && s.pending.length===1);
    assert.deepEqual(resumed.pending,[original]);
    assert.deepEqual(resumed.accepted.map(a=>a.attentionIds),[[next.attentionId]]);
    assert.equal(resumed.activity.blockingReason,'none');
    assert.equal(f.traffic.requests.length,count+2);
  });

  for(const code of [401,403,404,429,502,503]) test('HTTP '+code+' preserves the original Pending, finite provider eligibility and real recovery', {timeout:35000},async t=>{
    const f=await fixture(t,code===429?'openrouter':'compatible');f.traffic.status=code;f.traffic.sharedPool=code===429;
    await f.rpc('start');
    const terminal=await f.until(s=>s.gate?.retryAt===null);
    const original=terminal.pending[0],expected=[401,403,404].includes(code)?1:3;
    assert.equal(f.traffic.requests.length,expected);
    assert.equal(terminal.activity.blockingReason,'provider_auth_or_config_error');
    assert.equal(terminal.activity.blockingDetail,'PROVIDER_HTTP_'+code+(expected===1?'':'_RETRIES_EXHAUSTED'));
    assert.equal(original.blockedReason,'provider_auth_or_config_error');
    assert.equal(terminal.newOperations.length,0);
    if(code===429) assert.equal(terminal.runs.filter(h=>h.attempts.some(a=>a.httpStatus===429)).length,3);
    const last=terminal.runs.at(-1);
    await f.rpc('late',last);
    assert.equal((await f.rpc('status')).gate.attempts,expected);
    await f.stop();
    if(code===429 || code===503) asEarlierVersion(f.root,7,code===503);
    if(code===404 || code===502) asEarlierVersion(f.root,8);
    await f.open();
    const restored=await f.rpc('status');
    if(code===503) {
      assert.equal(restored.gate,null);assert.equal(restored.activity.blockingReason,'context_blocked');
      await f.rpc('profile',['material','changed']);
      assert.equal((await f.rpc('status')).pending[0].blockedReason,'context_blocked');
      return;
    }
    assert.equal(restored.gate.httpStatus,code);
    assert.equal(restored.gate.attempts,expected);
    assert.equal(restored.gate.requestId,terminal.gate.requestId);
    assert.equal(restored.pending[0].attentionId,original.attentionId);
    await f.rpc('start');await delay(400);
    assert.equal(f.traffic.requests.length,expected);
    const renamed=await f.rpc('profile',['label-only','fixture','Changed label']);
    assert.equal(renamed.profile,restored.profile);assert.equal(renamed.gate.attempts,expected);
    await assert.rejects(f.rpc('late',last));
    await assert.rejects(f.rpc('control',{operationKey:'forbidden',action:'resume',tenantId:'another',expectedControlRevision:restored.agent.controlRevision}));
    if(code===403) {
      await f.rpc('control',{operationKey:'revoke',action:'revoke_app_grant',installationId:'inbox',grantId:original.grantId,expectedControlRevision:restored.agent.controlRevision});
      const revoked=await f.rpc('status');
      await f.rpc('control',{operationKey:'restore',action:'restore_app_grant',installationId:'inbox',grantId:original.grantId,expectedControlRevision:revoked.agent.controlRevision});
      assert.notEqual((await f.rpc('status')).binding.grantId,original.grantId);
      assert.deepEqual((await f.rpc('status')).pending,[]);assert.equal(f.traffic.requests.length,1);return;
    }
    f.traffic.status=200;
    if(code===401) {
      const m={operationKey:'repaired',action:'resume',expectedControlRevision:restored.agent.controlRevision};
      await f.rpc('control',m);await f.rpc('control',m);
    } else {
      const change=code===502?['material','fixture','Changed label','rotated-local-fixture']:['material','changed'];
      await f.rpc('profile',change);await f.rpc('profile',change);
    }
    const done=await f.until(s=>!s.pending.length && s.session.continuation==='idle' && s.history.length===1);
    assert.equal(f.traffic.requests.length,expected+1);
    assert.deepEqual(done.accepted,[{requestId:done.history[0],attentionIds:[original.attentionId]}]);
    assert.equal(done.gate,null);assert.equal(done.binding.grantId,original.grantId);
  });

  test('pure follow-up HTTP retries survive restart and repeat resume without replaying its committed Native Tool',{timeout:40000},async t=>{
    const f=await fixture(t,'openrouter');f.traffic.firstTool=true;f.traffic.status=429;f.traffic.sharedPool=true;
    await f.rpc('start');
    const first=await f.until(s=>s.gate?.attempts===1);
    assert.equal(first.pending.length,0);assert.equal(first.session.continuation,'followup_pending');
    assert.equal(first.effects.length,1);assert.equal(first.newOperations.length,1);
    const unit=first.history[0];
    assert.equal(first.gate.sourceRequestId,unit);
    await f.stop();f.traffic.sharedPool=false;f.traffic.status=502;await f.open();await f.rpc('start');
    const blocked=await f.until(s=>s.gate?.retryAt===null);
    assert.equal(blocked.gate.attempts,3);
    assert.equal(f.traffic.requests.filter(r=>r.status===429).length,1);
    assert.equal(f.traffic.requests.filter(r=>r.status===502).length,2);
    assert.equal(blocked.activity.blockingDetail,'PROVIDER_HTTP_502_RETRIES_EXHAUSTED');
    assert.deepEqual(blocked.runs.at(-1).attempts.map(a=>[a.transport,a.httpStatus??null,a.issue.code]),[
      ['attempted',502,'E_PROVIDER_HTTP'],['attempted',502,'E_PROVIDER_HTTP'],['not-dispatched',null,'HOST_PROVIDER_RETRY_LIMIT']
    ]);
    assert.deepEqual(blocked.newOperations,[]);assert.equal(blocked.session.sourceRequestId,unit);
    await f.stop();await f.open();await f.rpc('start');await delay(400);
    assert.equal((await f.rpc('status')).gate.attempts,3);
    f.traffic.status=200;
    const resume={action:'resume',operationKey:'retry-original',expectedControlRevision:blocked.agent.controlRevision};
    await f.rpc('control',resume);await f.rpc('control',resume);
    const final=await f.until(s=>s.session.continuation==='idle' && s.history.length===2);
    assert.deepEqual(final.effects,first.effects);
    assert.deepEqual(final.newOperations,[]);assert.equal(final.history[0],unit);
    assert.equal(f.traffic.requests.at(-1).replay,true);
    t.diagnostic(JSON.stringify({nativeRequestId:unit,operationId:first.newOperations[0],
      completedRequestId:final.history[1],hostEpochs:[first.epoch,blocked.epoch,final.epoch],
      refusedTransports:[429,502,502],workerWrites:final.effects.length}));
  });

  test('a response racing an authorized pause cannot charge the new control revision or redispatch its original event', {timeout:20000},async t=>{
    const f=await fixture(t);let release;
    f.traffic.hold=new Promise(resolve=>{release=resolve;});
    try {
      await f.rpc('start');
      const sending=await f.until(()=>f.traffic.requests.length===1);
      const original=sending.pending[0];
      const pausing=f.rpc('control',{action:'pause',operationKey:'pause-original',expectedControlRevision:sending.agent.controlRevision});
      await f.until(s=>s.agent.paused);
      release();await pausing;
      const paused=await f.until(s=>s.runs.length>0);
      assert.equal(paused.gate,null);
      assert.equal(paused.pending[0].attentionId,original.attentionId);
      assert.deepEqual(paused.newOperations,[]);
      await f.stop();await f.open();await f.rpc('start');
      const fenced=await f.rpc('status');
      assert.equal(fenced.activity.blockingReason,'admin_paused');assert.equal(fenced.gate,null);
      await assert.rejects(f.rpc('control',{action:'resume',operationKey:'stale-resume',expectedControlRevision:sending.agent.controlRevision}));
      assert.equal(f.traffic.requests.length,1);
      f.traffic.status=200;
      await f.rpc('control',{action:'resume',operationKey:'current-resume',expectedControlRevision:fenced.agent.controlRevision});
      const done=await f.until(s=>s.history.length===1&&!s.pending.length);
      assert.deepEqual(done.accepted,[{requestId:done.history[0],attentionIds:[original.attentionId]}]);
      assert.equal(f.traffic.requests.length,2);
    } finally {release();}
  });
}
