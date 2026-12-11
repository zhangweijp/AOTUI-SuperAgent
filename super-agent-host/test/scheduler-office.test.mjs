import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp,readFile,realpath,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { AgentDriver } from '@aotui/agent-driver';

// All model traffic is local to this test. Exercise the same launcher, SQLite owners,
// Office service, Worker and HTTP controls as the desktop, including the actual idle timer.
test('revoking a hot Office grant, restoring from cold, and waking after idle use new authorized Workers', {
  timeout:75000, skip:typeof AgentDriver.prototype.closeAndDrain !== 'function' && 'Candidate managed platform is required',
}, async () => {
  let requests = 0;
  const provider = createServer(async (req,res) => {
    for await (const _ of req) { /* Drain the complete original request. */ }
    requests++;
    const chunk = (delta,finish_reason) => 'data: '+JSON.stringify({id:'local-'+requests,object:'chat.completion.chunk',
      created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(chunk({role:'assistant',content:'Received the current Office update.'},null)+chunk({},'stop')+'data: [DONE]\n\n');
  });
  provider.listen(0,'127.0.0.1');
  await once(provider,'listening');
  const dir = await realpath(await mkdtemp(join(tmpdir(),'aotui-scheduler-office-')));
  const descriptor = join(dir,'descriptor.json');
  const backend = spawn(process.execPath,[fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url)),
    '--data-dir',join(dir,'space'),'--descriptor',descriptor],{stdio:['ignore','pipe','pipe']});
  const exit = once(backend,'exit');
  async function until(read,check,ms) {
    const stop = Date.now()+ms;
    let value;
    do {value = await read(); if (check(value)) return value; await delay(120);} while (Date.now()<stop);
    assert.fail('Expected state was not reached: '+JSON.stringify(value));
  }
  try {
    await Promise.race([once(backend.stdout,'data',{signal:AbortSignal.timeout(12000)}),
      exit.then(([code]) => {throw Error('Host exited during launch with code '+code);})]);
    const {apiUrl,token} = JSON.parse(await readFile(descriptor));
    const call = async (path,body) => {
      const res = await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',
        headers:{'content-type':'application/json','x-aotui-local-token':token},...(body && {body:JSON.stringify(body)})});
      const value = await res.json(); assert.ok(res.ok,JSON.stringify(value)); return value;
    };
    const {profile} = await call('system/model-profiles',{operationKey:'profile',providerId:'compatible',modelId:'fixture',
      baseURL:'http://127.0.0.1:'+provider.address().port+'/v1',apiKey:'loopback-fixture'});
    const company = await call('companies',{operationKey:'company',name:'Scheduler Office',overview:'Local test',departmentName:'Operations',
      modelProfileId:profile.profileId,employeeNames:{chief:'Chief',router:'Router',executor:'Executor'}});
    assert.equal(company.status,'ready');
    const prefix = 'tenants/'+company.tenantId+'/';
    const state = async () => (await call(prefix+'governance/host')).agents.find(row => row.role==='chief');
    async function message(key) {
      await call(prefix+'chief/messages',{operationKey:key,content:key});
      await until(async () => (await call(prefix+'chief/messages')).items.find(m => m.content === key),
        row => row?.dispatchState === 'handoff_completed',10000);
    }
    await message('before-hot-revocation');
    let chief = await state();
    const old = chief.appGrants.find(g => g.installationId === 'office').grantId;
    const revoke = {operationKey:'revoke',action:'revoke_app_grant',agentId:chief.agentId,grantId:old,installationId:'office',
      expectedControlRevision:chief.operationalControl.controlRevision,reason:'test hot control'};
    chief = (await call(prefix+'governance/host/actions',revoke)).agent;
    assert.equal(chief.appGrants.find(g => g.installationId === 'office').status,'revoked');
    assert.equal(chief.activity.hostStatus.primary,'Dormant');
    assert.equal(chief.lastCloseReport.resourcesReleased,true);
    chief = (await call(prefix+'governance/host/actions',{...revoke,operationKey:'restore',action:'restore_app_grant',
      expectedControlRevision:chief.operationalControl.controlRevision})).agent;
    const updated = chief.appGrants.find(g => g.installationId === 'office');
    assert.notEqual(updated.grantId,old);
    assert.equal(updated.status,'active');
    assert.equal(chief.activity.hostStatus.primary,'Dormant');
    chief = (await call(prefix+'governance/host/actions',revoke)).agent;
    assert.equal(chief.appGrants.find(g => g.installationId === 'office').grantId,updated.grantId);
    await message('after-new-grant');
    assert.equal((await state()).activity.hostStatus.primary,'Resident');
    const idle = await until(state, row => row.activity.hostStatus.primary === 'Dormant',35000);
    assert.equal(idle.lastCloseReport.resourcesReleased,true);
    await message('after-cold-idle');
    assert.ok(requests >= 3);
  } finally {
    backend.kill('SIGTERM');
    await exit;
    await new Promise(ok => provider.close(ok));
    await rm(dir,{recursive:true,force:true});
  }
});
