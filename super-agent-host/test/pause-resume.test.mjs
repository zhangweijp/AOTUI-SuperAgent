import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { provisionHostSpace } from '../src/storage/index.mjs';
import { scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { launch, closeHost, until } from './fixtures/real-host.mjs';

test('Pause releases workers and resumes the same tool loop without new demand or duplicate execution', {timeout:45000}, async t=>{
  const dir = await realpath(await mkdtemp(join(tmpdir(),'pause-resume-')));
  const space = join(dir,'space');
  const model = scriptedActors();
  const {chief} = model;
  let host, ledger;
  try {
    model.server.listen(0,'127.0.0.1');
    await once(model.server,'listening');
    provisionHostSpace(space);
    host = await launch(space,join(dir,'endpoint.json'),process.env.AOTUI_DESKTOP_TEST_APP);
    const {profile} = await host.api('system/model-profiles',{operationKey:'profile',providerId:'compatible',
      modelId:'fixture',baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1',apiKey:'loopback-only'});
    const company = await host.api('companies',{operationKey:'company',name:'Interleave',employeeNames:{companyHead:'Chief'},
      modelProfileId:profile.profileId});
    const chat = body=>host.api('tenants/'+company.tenantId+'/chief/messages',body);
    const send = async (operationKey,content)=>(await chat({operationKey,content})).message;
    const state = async message=>(await chat()).items.find(row=>row.messageId===message.messageId)?.dispatchState;
    const first = await send('start','Review the sample records.');
    await chief.demand('Owner');
    await chief.step('Home','search',()=>({query:'Sofia',entity_types:['employee']}));
    const inFlight = await chief.take();
    const receipt = inFlight.wire.messages.find(m=>m.role==='tool');
    assert.ok(receipt);
    assert.equal(await state(first),'handoff_completed');
    const route='tenants/'+company.tenantId+'/governance/host';
    const current=async()=> (await host.api(route)).agents.find(row=>row.displayName==='Chief');
    const agent=await current();
    const control=(action,expectedControlRevision)=>host.api(route+'/actions',
      {action,operationKey:action,agentId:agent.agentId,expectedControlRevision,reason:'End user control'});
    const paused=await control('pause',1);
    assert.equal(paused.agent.operationalControl.paused,true);
    await until(current,row=>row.activity.hostStatus.primary==='Dormant','pause drained');
    const settledPaused=await current();
    assert.equal(settledPaused.activity.hostStatus.primary,'Dormant');
    const {capacity} = await host.api(route);
    assert.equal(capacity.activeWorkers,0);
    assert.equal(capacity.activeRuns,0);
    assert.equal(settledPaused.pendingAttentionCount,0);
    await inFlight.closed;
    chief.release(inFlight);
    const resumed=await control('resume',2);
    assert.equal(resumed.agent.operationalControl.paused,false);
    const next = await chief.take();
    assert.deepEqual(next.wire.messages.filter(m=>m.role==='tool'),[receipt]);
    assert.deepEqual(next.notes,[]);
    await chief.finish();
    await until(current,row=>row.activity.hostStatus.substate==='HotIdle','resumed work completed');
    await closeHost(host.owner);
    host = undefined;
    ledger = new DatabaseSync(join(space,'host.sqlite'),{readOnly:true});
    assert.equal(ledger.prepare("SELECT count(*) n FROM operations WHERE publicToolName='office-Home-search'").get().n,1);
    const requests = ledger.prepare('SELECT sessionId,status FROM modelRequests ORDER BY rowid').all();
    assert.equal(new Set(requests.map(r=>r.sessionId)).size,1);
    assert.deepEqual(requests.map(r=>r.status),['accepted','interrupted','accepted']);
  } catch (error) {
    t.diagnostic(JSON.stringify(model.trace));
    throw error;
  } finally {
    model.stop(); ledger?.close();
    try { if(host) await closeHost(host.owner); }
    finally { await new Promise(resolve=>model.server.close(resolve)); await rm(dir,{recursive:true,force:true}); }
  }
});
