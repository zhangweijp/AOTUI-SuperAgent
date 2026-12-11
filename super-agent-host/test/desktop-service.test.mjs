import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

test('blank desktop launch, provision replay, tenant isolation, Chief DM and reopen use durable stores', {timeout:45000}, async()=>{
  const parent=await realpath(await mkdtemp(join(tmpdir(),'aotui-first-use-')));
  let server;
  try {
    server=await start(parent);
    assert.equal((await server.call('system/bootstrap-status',null,'invalid')).status,403);
    const boot=await server.call('system/bootstrap-status'); assert.equal(boot.status,200); assert.deepEqual(boot.data.companies,[]);
    const response=await server.call('system/model-profiles',{operationKey:'first-profile',providerId:'fixture-local',modelId:'test-model',
      baseURL:'http://127.0.0.1:1/v1',apiKey:'synthetic-local-test-value'});
    assert.equal(response.status,200,JSON.stringify(response.data)); assert.equal(response.data.profile.status,'valid');
    assert.ok(!JSON.stringify(response.data).includes('synthetic-local-test-value'));
    const input={operationKey:'first-company',name:'验收公司',overview:'本地联调',modelProfileId:response.data.profile.profileId,
      employeeNames:{chief:'乔',router:'林',executor:'元'}};
    const pair=await Promise.all([server.call('companies',input),server.call('companies',input)]);
    assert.equal(pair[0].data.status,'ready',JSON.stringify(pair[0].data)); assert.equal(pair[0].data.tenantId,pair[1].data.tenantId);
    const tenant=pair[0].data.tenantId; const url='tenants/'+tenant+'/';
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
