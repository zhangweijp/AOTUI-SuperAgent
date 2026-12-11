import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startHostProcess } from '../src/launcher/index.mjs';
import { provisionHostSpace } from '../src/storage/index.mjs';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';

const content = ['Aster private protocol 2H8Z','Birch private protocol 7C2G','Cedar private protocol 3D9K'];
const reason = 'An isolated reason for future work.';
const names = ['Chief','Router','Other Chief'];
const tools = packet => (packet.wire.tools ?? []).map(item => item.function.name);
const projection = packet => packet.wire.messages.filter(m=>m.role==='user' && typeof m.content==='string').map(m=>m.content).join('\n');
function blocks(packet, tag) {
  return [...projection(packet).matchAll(new RegExp('<'+tag+'\\b([^>]*)>([\\s\\S]*?)</'+tag+'>','g'))].map(([,attrs,body])=>
    ({...Object.fromEntries([...attrs.matchAll(/(\w+)="([^"]*)"/g)].map(([,key,value])=>[key,value])),body:body.trim()}));
}
const memoryViews = packet => blocks(packet,'view').filter(view=>view.app_name==='memory');
const nativeMemory = packet => tools(packet).filter(name=>name.startsWith('memory-'));
function view(packet, type) {
  const found = memoryViews(packet).find(row=>row.view_type===type);
  assert.ok(found,'Missing current Memory '+type);
  return found;
}
function ref(row, slot) {
  const address = [...row.body.matchAll(/\]\(([^):]+):Memory\)/g)].map(([,path])=>path).find(path=>path===slot+'[0]');
  assert.ok(address,'Missing current typed '+slot+' Ref');
  return row.app_id+'.'+row.view_id+'.'+address;
}
function resident(packet, index) {
  const [value,...extra] = blocks(packet,'aotui_static').filter(item=>item.installation_id==='memory');
  assert.ok(value,'Missing authorized Resident on the HTTP request');
  assert.equal(extra.length,0);
  assert.equal(value.namespace,'vstatic');
  assert.equal(value.key,'resident');
  assert.equal(value.status,'active');
  assert.ok(Number.isSafeInteger(Number(value.version)) && Number(value.version)>0);
  assert.ok(value.body.includes(content[index]));
  assert.ok(!value.body.includes(reason));
  for (const other of content.filter((_,i)=>i!==index)) assert.ok(!JSON.stringify(packet.wire).includes(other),'Foreign memory reached the model');
  return value;
}
function withoutMemory(packet) {
  assert.doesNotMatch(projection(packet),/<aotui_static\b[^>]*\binstallation_id="memory"/);
  assert.deepEqual(memoryViews(packet),[]);
  assert.deepEqual(nativeMemory(packet),[]);
}

let callSequence = 0;
async function step(actor, name, args, type, refSlots = []) {
  const packet = await actor.take(), call = 'resident-step-'+(++callSequence);
  const declared = packet.wire.tools?.find(item=>item.function.name===name)?.function;
  assert.ok(declared,name+' not offered on the actual request');
  const body = typeof args==='function' ? args(packet) : args;
  const input = type ? {args:body,refSlots,...(declared.parameters.required?.includes('view_id') && {view_id:view(packet,type).view_id})} : body;
  actor.release(packet,[{id:call,name,args:input}]);
  const following = await actor.take();
  const output = following.wire.messages.find(m=>m.role==='tool' && m.tool_call_id===call);
  assert.ok(output,'Missing delivered result from '+name);
  const wireResult = JSON.parse(output.content), value = wireResult.result ?? wireResult;
  assert.equal(wireResult.code,undefined,name);
  assert.ok(value && typeof value==='object' && value.success!==false,name);
  return {packet,following,call,data:value};
}

const openMemory = actor => step(actor,'system-open_app',{installation_id:'memory'});
const native = (actor,type,tool,args,refs) => step(actor,'memory-'+type+'-'+tool,args,type,refs);
const memoryGrant = agent => agent.appGrants.find(app=>app.installationId==='memory');

async function remember(actor,index,foreignIds = []) {
  const opened = await openMemory(actor);
  withoutMemory(opened.packet);
  const write = await native(actor,'MemoryHome','write',{content:content[index],reason,keywords:['protocol']});
  const id = write.data.id;
  assert.ok(id);
  const search = await native(actor,'MemoryHome','search',{ids:[id,...foreignIds]});
  assert.equal(search.data.loadedCount,1,'Known foreign record IDs must not enlarge the authorized search results');
  assert.ok(view(search.following,'SearchResults').body.includes(content[index]));
  for (const other of content.filter((_,i)=>i!==index)) assert.ok(!JSON.stringify(search.following.wire).includes(other));
  await native(actor,'SearchResults','read',p=>({memories:[ref(view(p,'SearchResults'),'results')]}),['memories[0]']);
  const pin = await native(actor,'RecalledMemories','pin',p=>({memories:[ref(view(p,'RecalledMemories'),'recalledMemo')]}),['memories[0]']);
  assert.deepEqual(pin.data.pinnedIds,[id]);
  const value = resident(pin.following,index);
  const manage = view(pin.following,'ResidentMemories');
  assert.ok(ref(manage,'residentMemo'));
  assert.ok(!manage.body.includes(content[index]) && !manage.body.includes(reason));
  return {id,call:pin.call,packet:pin.following,value};
}

async function stopHost(owner) {
  if (!owner) return;
  if (owner.child.connected) owner.child.send({type:'aotui.shutdown'});
  try { assert.equal((await bounded(owner.exited,'product Host process exit')).code,0); }
  catch (error) { if (owner.child.exitCode===null) owner.child.kill('SIGKILL'); await owner.exited; throw error; }
}

test('managed Memory keeps Resident private across employees and tenants and rebuilds it only under the current grant',
  {timeout:85000},async t=>{
    const dir = await realpath(await mkdtemp(join(tmpdir(),'aotui-memory-resident-')));
    const space = join(dir,'space'), descriptor = join(dir,'endpoint.json');
    const model = scriptedActors({additionalActors:[names[2]]}), actors = names.map(name=>model.actor(name));
    const [chief,router,other] = actors;
    let owner, phase = 'production Host startup';
    try {
      model.server.listen(0,'127.0.0.1');
      await once(model.server,'listening');
      provisionHostSpace(space);
      owner = startHostProcess({root:space,entry:fileURLToPath(new URL('../src/daemon.mjs',import.meta.url)),
        args:['--data-dir',space,'--descriptor',descriptor],stdio:['ignore','ignore','inherit','ipc']});
      await bounded(new Promise((resolve,reject)=>{
        owner.child.on('message',message=>{if(message.type==='aotui.ready') resolve();});
        owner.exited.then(()=>reject(Error('Host exited before readiness')),reject);
      }),'product Host readiness');
      const {apiUrl,token} = JSON.parse(await readFile(descriptor));
      async function api(path, body, expectedError) {
        const response = await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',
          headers:{'x-aotui-local-token':token,'content-type':'application/json'},...(body&&{body:JSON.stringify(body)})});
        const result = await response.json();
        if (expectedError) { assert.equal(response.ok,false,path); assert.equal(result.error?.code,expectedError,path); }
        else assert.equal(response.ok,true,path+' '+(result.error?.code ?? response.status));
        return result;
      }
      const {profile}=await api('system/model-profiles',{operationKey:'fixture',providerId:'compatible',modelId:'fixture',
        baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1',apiKey:'memory-loopback-only'});
      async function createCompany(key,chiefName) {
        const company = await api('companies',{operationKey:key,name:key,overview:'Controlled Memory boundaries',
          departmentName:'Operations',employeeNames:{chief:chiefName,router:'Router',executor:'Executor'},modelProfileId:profile.profileId});
        assert.equal(company.status,'ready');
        return company.tenantId;
      }
      const tenantA=await createCompany('Aster',names[0]), tenantB=await createCompany('Cedar',names[2]);
      assert.notEqual(tenantA,tenantB);
      const request = (tenant,path,body,error) => api('tenants/'+tenant+'/'+path,body,error);
      const state = async (tenantId,name) => (await request(tenantId,'governance/host')).agents.find(agent=>agent.displayName===name);
      const send = (tenant,key) => request(tenant,'chief/messages',{operationKey:key,content:'Check the current Office responsibilities.'});
      const seats = await Promise.all(names.map(async (name,i)=>{
        const tenantId=i===2?tenantB:tenantA, agent=await state(tenantId,name);
        const grant = memoryGrant(agent);
        assert.equal(grant.status,'active');
        return {tenantId,agentId:agent.agentId,grant};
      }));
      const initial = await state(tenantA,names[0]);
      const control = (agent,action,operationKey) => ({agentId:agent.agentId,action,operationKey,installationId:'memory',
        grantId:memoryGrant(agent).grantId,expectedControlRevision:agent.operationalControl.controlRevision,
        reason:'Verify the selected Memory authorization.'});
      await request(tenantB,'governance/host/actions',control(initial,'revoke_app_grant','outside-tenant'),'NOT_FOUND');

      phase = 'actual private writes, selections and Resident on three Wires';
      const {message}=await send(tenantA,'initial-a');
      await chief.demand('Owner');
      await chief.open('Home','Owner');
      await chief.step('Home','create_task',p=>({operation_key:'wake-coworker',title:'Review internal inventory',brief:'Review the synthetic inventory.',
        assignee:p.ref('Home','Router'),origin_message:p.ref('Conversation','Owner message '+message.seq,'Owner')}),{refs:['assignee','origin_message']});
      const a = await remember(chief,0);
      const collapsed = await step(chief,'system-collapse_app',{app_id:view(a.packet,'MemoryHome').app_id});
      assert.deepEqual(resident(collapsed.following,0),a.value);
      assert.deepEqual(memoryViews(collapsed.following),[]);
      assert.deepEqual(nativeMemory(collapsed.following),[]);
      await router.demand('Review internal inventory');
      const b = await remember(router,1,[a.id]); await router.finish();
      await send(tenantB,'initial-b'); await other.demand('Owner');
      const c = await remember(other,2,[a.id,b.id]); await other.finish();
      assert.equal(new Set([a.id,b.id,c.id]).size,3);
      const expanded = await step(chief,'system-expand_app',{app_id:view(a.packet,'MemoryHome').app_id});
      assert.deepEqual(resident(expanded.following,0),a.value);
      await chief.finish();

      phase = 'real revoke, stale transport and current Office-only request';
      const {message:heldMessage}=await send(tenantA,'held-original');
      await chief.demand('Owner');
      const held = await chief.take();
      assert.deepEqual(resident(held,0),a.value);
      assert.ok(nativeMemory(held).includes('memory-ResidentMemories-unpin'));
      const oldRef=ref(view(held,'ResidentMemories'),'residentMemo');
      const {agent:revoked}=await request(tenantA,'governance/host/actions',control(await state(tenantA,names[0]),'revoke_app_grant','withdraw-memory'));
      assert.equal(memoryGrant(revoked).status,'revoked');
      assert.equal(revoked.lastCloseReport.resourcesReleased,true);
      await bounded(held.closed,'the original Memory-authorized HTTP response closing');
      assert.equal(held.res.destroyed,true);
      const stale = {index:0,id:'late-memory-withdraw',type:'function',function:{name:'memory-ResidentMemories-unpin',
        arguments:JSON.stringify({args:{memories:[oldRef],keepRecalled:false},refSlots:['memories[0]']})}};
      const lateError = await bounded(new Promise(resolve=>held.res.write(
        'data: '+JSON.stringify({choices:[{index:0,delta:{tool_calls:[stale]}}]})+'\n\n',error=>resolve(error?.code))), 'stale transport rejection');
      assert.equal(lateError,'ERR_STREAM_DESTROYED');
      if (await chief.take()===held) chief.release(held);
      const withheld = await chief.take();
      assert.notEqual(withheld.inputDigest,held.inputDigest);
      withheld.view('Home');
      // Standard withdrawal removes current sources and Tools, not accepted interaction history.
      withoutMemory(withheld);
      await chief.finish();
      const expiry=Date.now()+12000;
      for (;;) {
        const list=await request(tenantA,'chief/messages');
        if (list.items.find(item=>item.messageId===heldMessage.messageId)?.dispatchState==='handoff_completed') break;
        assert.ok(Date.now()<expiry,'Office-only handoff must have been reliably accepted before restore');
        await delay(50);
      }

      phase = 'regrant and explicit reopen under the stable Agent alias';
      const {agent:restored}=await request(tenantA,'governance/host/actions',control(revoked,'restore_app_grant','restore-memory'));
      const grant = memoryGrant(restored);
      assert.equal(restored.agentId,initial.agentId);
      assert.equal(grant.status,'active');
      assert.notEqual(grant.grantId,seats[0].grant.grantId);
      await send(tenantA,'reopen'); await chief.demand('Owner');
      await openMemory(chief);
      const read = await native(chief,'ResidentMemories','read',p=>({memories:[ref(view(p,'ResidentMemories'),'residentMemo')],detail:'full'}),['memories[0]']);
      assert.deepEqual(resident(read.packet,0),a.value);
      assert.ok(view(read.following,'ResidentMemories').body.includes(reason));
      assert.deepEqual(resident(read.following,0),a.value);
      await chief.finish();

      phase = 'independent durable proof after Host and Workers exit';
      model.stop(); await stopHost(owner); owner=undefined;
      const db = new DatabaseSync(join(space,'host.sqlite'),{readOnly:true});
      try {
        const identity = db.prepare('SELECT desktopId,tenantId FROM agents WHERE agentId=?');
        const worker = db.prepare('SELECT r.agentId,r.incarnationId,r.grantId,i.desktopId,i.instanceId,p.reason,p.releasedAtMs '+
          'FROM operations o JOIN workerDispatches w USING(operationId) JOIN resourceRuns r USING(resourceRunId) '+
          'JOIN runtimeResourceIdentities i USING(resourceRunId) JOIN releaseProofs p USING(resourceRunId) '+
          "WHERE o.toolCallId=? AND o.status='succeeded' AND r.installationId='memory' AND r.status='released'");
        const attempt = db.prepare('SELECT r.agentId,r.status,r.acceptedAtMs,r.controlRevision FROM modelRequests r JOIN modelAttempts a USING(requestId) '+
          'WHERE a.inputDigest=? AND a.inputBytes=?');
        const checkInput = (packet, agentId, status='accepted')=>{
          const result = attempt.get(packet.inputDigest,packet.inputBytes);
          assert.equal(result?.agentId,agentId,'HTTP bytes must match the original durable model request');
          assert.equal(result.status,status);
          return result;
        };
        const keys = new Set();
        for (const [i,record] of [a,b,c].entries()) {
          const {tenantId,agentId,grant:original}=seats[i], active=worker.get(record.call);
          const host=identity.get(agentId);
          assert.equal(host.tenantId,tenantId);
          assert.equal(active?.agentId,agentId);
          assert.equal(active.grantId,original.grantId);
          assert.equal(active.incarnationId,record.value.source);
          assert.equal(active.desktopId,host.desktopId);
          assert.equal(active.reason,'close_released');
          checkInput(record.packet,agentId);
          keys.add(host.desktopId);
          const memory=new DatabaseSync(join(space,'memories',host.desktopId,'memory.sqlite'),{readOnly:true});
          try {
            assert.deepEqual({...memory.prepare('SELECT space_id,resident_revision FROM memory_meta WHERE singleton=1').get()},
              {space_id:host.desktopId,resident_revision:Number(record.value.version)});
            const all=memory.prepare('SELECT m.id,m.content,m.reason,r.position FROM memories m LEFT JOIN resident_memories r ON r.memory_rowid=m.rowid').all();
            assert.deepEqual(all.map(row=>({...row})),[{id:record.id,content:content[i],reason,position:1}]);
          } finally {memory.close();}
        }
        assert.equal(keys.size,3);
        const before=worker.get(a.call), after=worker.get(read.call);
        assert.equal(after.agentId,before.agentId);
        assert.equal(after.incarnationId,before.incarnationId);
        assert.equal(after.desktopId,before.desktopId);
        assert.equal(after.grantId,grant.grantId);
        assert.notEqual(after.instanceId,before.instanceId);
        const denied=checkInput(held,initial.agentId,'interrupted');
        assert.equal(denied.acceptedAtMs,null);
        assert.equal(checkInput(withheld,initial.agentId).controlRevision,revoked.operationalControl.controlRevision);
        assert.equal(checkInput(read.packet,initial.agentId).controlRevision,restored.operationalControl.controlRevision);
        assert.equal(db.prepare("SELECT count(*) n FROM operations WHERE toolCallId='late-memory-withdraw'").get().n,0);
        assert.ok(before.releasedAtMs<=checkInput(withheld,initial.agentId).acceptedAtMs);
        t.diagnostic('Three scoped stores; current Resident and Native grants removed, old Worker closed, same stable scope and revision recovered under a fresh grant.');
      } finally {db.close();}
    } catch (error) {
      throw Error(phase+': '+error.message+'\n'+model.trace.slice(-14).join(', '),{cause:error});
    } finally {
      model.stop();
      try {await stopHost(owner);}
      finally {await new Promise(resolve=>model.server.close(resolve));await rm(dir,{recursive:true,force:true});}
    }
  });
