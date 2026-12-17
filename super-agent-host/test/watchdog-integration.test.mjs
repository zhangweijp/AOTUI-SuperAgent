import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { scriptedCompanyNames } from './fixtures/office-company.mjs';

const sendTool='office-Conversation-send_message', openTool='office-Home-open_detail', searchTool='office-Home-search';
const marker='PRIVATE-W01-FIXTURE';
const ownerGoal=marker+' Owner request';
const seed=marker+' original accepted body', failA=marker+' repeated modified body', failB=marker+' isolated modified body';
const after=marker+' independent successful reply', originalKey=marker+'-original-effect';

async function eventually(read, label) {
  const deadline=Date.now()+9000;
  do { const value=await read(); if(value)return value; await delay(50); } while(Date.now()<deadline);
  throw Error('Timed out waiting for '+label);
}

function latch() {
  let release;
  const promise=new Promise(resolve=>{release=resolve;});
  return {promise,release};
}

// Only model responses are controlled. Every tool result comes from the deployed Driver, Runtime and Office worker.
function controlledModel() {
  const atThird=latch(),allowThird=latch(),atMissing=latch(),allowMissing=latch();
  const turns=['open','seed','A','B','A','A','missing','after','search','search','search','final'];
  const requested=[];
  let failure;
  const server=createServer(async(req,res)=>{
    try {
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const wire=JSON.parse(Buffer.concat(chunks));
      const projection=wire.messages.filter(m=>typeof m.content==='string').map(m=>m.content).join('\n');
      const tools=wire.tools.map(t=>t.function.name);
      assert.ok(!tools.some(name=>/watchdog/i.test(name)));
      const index=requested.length,step=turns[index]??'final';
      requested.push(step);
      let toolName,callArgs;
      if(step==='open') {
        assert.ok(projection.includes('[Owner](conversations[0]:EntityRef)') && tools.includes(openTool));
        toolName=openTool;callArgs={args:{target:'office.home.conversations[0]'},refSlots:['target']};
      } else if(step==='search') {
        const home=projection.match(/<view view_id="([^"]+)" view_type="Home"/)?.[1];
        const schema=wire.tools.find(t=>t.function.name===searchTool)?.function.parameters;
        assert.ok(home && schema);
        toolName=searchTool;callArgs={...(schema.properties?.view_id && {view_id:home}),
          args:{query:marker+' no matching tasks',entity_types:['task']},refSlots:[]};
      } else if(step!=='final') {
        const view=projection.match(/<view view_id="([^"]+)" view_type="Conversation"/)?.[1];
        assert.ok(view && projection.includes(ownerGoal) && tools.includes(sendTool));
        if(index===5) {atThird.release();await allowThird.promise;}
        if(step==='missing') {atMissing.release();await allowMissing.promise;}
        const content={seed,A:failA,B:failB,missing:marker+' missing receiver',after}[step];
        toolName=sendTool;
        callArgs={view_id:step==='missing'? 'no-such-Office-view':view,refSlots:[],args:{content,request_attention:false,
          operation_key:step==='after'?'valid-independent-operation':originalKey}};
      }
      // Model tool call IDs can repeat across requests. The journal's operation IDs cannot.
      const delta=toolName?{role:'assistant',tool_calls:[{index:0,id:'reused-call',type:'function',function:{
        name:toolName,arguments:JSON.stringify(callArgs)}}]}:{role:'assistant',content:'Finished local fixture.'};
      const frame=(delta,finish_reason)=>'data: '+JSON.stringify({id:'model-'+index,object:'chat.completion.chunk',created:1,
        model:'watchdog-local',choices:[{index:0,delta,finish_reason}]})+'\n\n';
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.end(frame(delta,null)+frame({},toolName?'tool_calls':'stop')+'data: [DONE]\n\n');
    } catch(error) {
      failure=error;
      res.writeHead(400,{'content-type':'application/json'});res.end('{}');
    }
  });
  return {server,requested,atThird,allowThird,atMissing,allowMissing,check(){if(failure)throw failure;}};
}

function adminClient({apiUrl,token}) {
  async function raw(path,body,extra={}) {
    return fetch(apiUrl+'/'+path,{method:body===undefined?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(12000),
      ...extra,headers:{'x-aotui-local-token':token,...(body!==undefined&&{'content-type':'application/json'}),...extra.headers},
      ...(body!==undefined&&{body:JSON.stringify(body)})});
  }
  async function api(path,body) {const response=await raw(path,body);assert.equal(response.status,200);return response.json();}
  return {api,raw};
}

async function nextEvent(reader,state) {
  while(!state.text.includes('\n\n')){
    const {value,done}=await reader.read();assert.equal(done,false);
    state.text+=state.decoder.decode(value,{stream:true});
  }
  const end=state.text.indexOf('\n\n'),frame=state.text.slice(0,end);
  state.text=state.text.slice(end+2);
  return JSON.parse(frame.split('\n').find(line=>line.startsWith('data: ')).slice(6));
}

function reportsAreMinimized(view) {
  assert.ok(!JSON.stringify(view).includes(marker));
  for(const incident of view.items) {
    assert.deepEqual(Object.keys(incident).sort(),['agentId','asOfSeq','evidenceStatus','firstObservedAt','highestSeverity',
      'incidentId','lastObservedAt','patternKind','publicToolName','ruleVersion','samples','sealed','severity',
      'targetInstallationRef','triggerCount','uniqueMemberCount'].sort());
    for(const sample of incident.samples)assert.deepEqual(Object.keys(sample).sort(),
      ['operationId','requestCorrelation','callOrdinal','outcomeClass','factVersion','observedAt'].sort());
  }
}

test('W01 reports real repeated Office failures across requests on the captured receiver, while other inputs, tenants and unbound attempts stay distinct',
  {timeout:55000},async()=>{
    const model=controlledModel();
    model.server.listen(0,'127.0.0.1');await once(model.server,'listening');
    const dir=await realpath(await mkdtemp(join(tmpdir(),'aotui-native-watchdog-'))),root=join(dir,'space'),descriptor=join(dir,'api.json');
    const backend=spawn(process.execPath,[fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url)),
      '--data-dir',root,'--descriptor',descriptor],{stdio:['ignore','pipe','ignore'],env:Object.fromEntries(
        ['PATH','HOME','TMPDIR','LANG','LC_ALL','TZ'].flatMap(key=>process.env[key]?[[key,process.env[key]]]:[]))});
    const exited=once(backend,'exit');
    let eventReader,grant,chief,notice,finalView;
    try {
      await once(backend.stdout,'data',{signal:AbortSignal.timeout(12000)});
      const {api,raw}=adminClient(JSON.parse(await readFile(descriptor,'utf8')));
      const {profile}=await api('system/model-profiles',{operationKey:'model',label:'Local watchdog test',providerId:'compatible',
        modelId:'watchdog-local',baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1',apiKey:'synthetic-local-fixture'});
      const company=async operationKey=>{
        const c=await api('companies',{operationKey,name:operationKey,overview:'Local test',modelProfileId:profile.profileId,employeeNames:scriptedCompanyNames});
        assert.equal(c.status,'ready');return c.tenantId;
      };
      const tenant=await company('primary'),other=await company('other');
      const path='tenants/'+tenant,otherPath='tenants/'+other;
      const agents = (await api(path+'/governance/host')).agents;
      chief = agents.find(agent => agent.displayName === scriptedCompanyNames.companyHead);
      const designHead = agents.find(agent => agent.displayName === scriptedCompanyNames.orgDesignHead);
      assert.ok(chief && designHead);
      const host=async()=>(await api(path+'/governance/host')).agents.find(a=>a.agentId===chief.agentId);
      const originalControl=await host();grant=originalControl.appGrants.find(g=>g.installationId==='office');
      assert.equal(grant.status,'active');assert.equal(originalControl.operationalControl.paused,false);
      const watchdog=path+'/governance/watchdog?agentId='+encodeURIComponent(chief.agentId);
      const settled=async(minimum)=>{
        model.check();const view=await api(watchdog);
        return view.committedCursorSeq===view.asOfSeq && view.coverageSummary.processedCount>=minimum && view;
      };
      const initial=await api(watchdog);assert.deepEqual(initial.items,[]);assert.equal(initial.asOfSeq,0);
      async function watchNextChange() {
        const stream=await raw(path+'/events');assert.equal(stream.status,200);eventReader=stream.body.getReader();
        const state={text:'',decoder:new TextDecoder()},current=await nextEvent(eventReader,state);
        return async minimum=>{
          for(;;) {
            const invalidation=await nextEvent(eventReader,state);
            assert.equal(invalidation.tenantId,tenant);
            if(invalidation.seq<=current.seq || !invalidation.resources.includes('governance_watchdog'))continue;
            const view=await settled(minimum);
            if(view){await eventReader.cancel();eventReader=null;return view;}
          }
        };
      }
      await api(path+'/chief/messages',{operationKey:'owner-goal',content:ownerGoal});

      await eventually(()=>{model.check();return model.requested.length>=6;},'the third matching request');
      await model.atThird.promise;
      const before=await eventually(()=>settled(5),'the two failures and their different-argument control');
      assert.deepEqual(before.items,[]);assert.equal(before.autoInterventionEnabled,false);
      const onNotice=await watchNextChange();
      model.allowThird.release();
      await eventually(()=>{model.check();return model.requested.length>=7;},'the later unbound request');
      await model.atMissing.promise;
      const observed=await onNotice(6);
      assert.equal(observed.items.length,1,JSON.stringify({coverage:observed.coverageSummary,issued:model.requested}));
      [notice]=observed.items;
      assert.equal(notice.severity,'notice');assert.equal(notice.highestSeverity,'notice');assert.equal(notice.patternKind,'repeated_non_success_A');
      assert.equal(notice.ruleVersion,'toolcall.repeated-without-success.v1');assert.equal(notice.agentId,chief.agentId);
      assert.equal(notice.publicToolName,sendTool);assert.equal(notice.evidenceStatus,'terminal_only');
      assert.equal(notice.uniqueMemberCount,3);assert.equal(notice.samples.length,3);assert.equal(notice.triggerCount,1);
      assert.equal(new Set(notice.samples.map(s=>s.operationId)).size,3);
      assert.equal(new Set(notice.samples.map(s=>s.requestCorrelation)).size,3);
      assert.ok(notice.samples.every(s=>s.callOrdinal===0 && s.outcomeClass==='terminal_failed' && s.factVersion>=3));
      assert.equal(observed.autoInterventionEnabled,false);reportsAreMinimized(observed);
      assert.deepEqual((await host()).operationalControl,originalControl.operationalControl);
      assert.deepEqual((await api(otherPath+'/governance/watchdog')).items,[]);
      assert.deepEqual((await api(path+'/governance/watchdog?agentId='+encodeURIComponent(designHead.agentId))).items,[]);
      assert.equal((await raw(otherPath+'/governance/watchdog?agentId='+encodeURIComponent(chief.agentId))).status,404);
      assert.equal((await raw(watchdog,{})).status,404);
      assert.equal((await raw(watchdog,undefined,{headers:{'x-aotui-local-token':'unauthorized'}})).status,403);

      const onPartial=await watchNextChange();
      model.allowMissing.release();
      finalView=await onPartial(7);
      assert.equal(finalView.coverageStatus,'partial_with_gaps');
      await eventually(()=>{model.check();return model.requested.includes('final');},'normal execution to continue after the notice');
      finalView=await eventually(()=>settled(11),'the unmatchable target, ordinary completions and committed projection');
      assert.equal(finalView.coverageStatus,'partial_with_gaps');
      assert.ok(finalView.coverageSummary.excludedCount>=1);
      assert.ok(Object.values(finalView.coverageSummary.excludedReasonCounts).some(count=>count>0));
      assert.equal(finalView.items.length,1);assert.equal(finalView.items[0].incidentId,notice.incidentId);
      assert.equal(finalView.items[0].uniqueMemberCount,3);assert.equal(finalView.autoInterventionEnabled,false);reportsAreMinimized(finalView);
      assert.deepEqual((await host()).operationalControl,originalControl.operationalControl);
      const messages=(await api(path+'/chief/messages')).items.filter(m=>m.sender.employeeId===chief.employeeId);
      assert.equal(messages.length,2);assert.ok(messages.some(m=>m.content===seed));assert.ok(messages.some(m=>m.content===after));

      // A Human explicitly revokes the actual grant. Historical samples retain their original ownership and reference.
      await api(path+'/governance/host/actions',{operationKey:'revoke-original',agentId:chief.agentId,action:'revoke_app_grant',
        installationId:'office',grantId:grant.grantId,expectedControlRevision:originalControl.operationalControl.controlRevision,reason:'Local grant isolation test'});
      await eventually(async()=>(await host()).appGrants.some(g=>g.grantId===grant.grantId && g.status==='revoked'),'the explicitly revoked original grant');
      const historical=await api(watchdog);
      assert.equal(historical.items[0].targetInstallationRef,notice.targetInstallationRef);
      assert.deepEqual(historical.items[0].samples,notice.samples);reportsAreMinimized(historical);
      assert.equal((await host()).operationalControl.paused,false);
      backend.kill('SIGTERM');const [code]=await exited;assert.equal(code,0);

      const db=new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
      try {
        const originalArgs=db.prepare("SELECT 1 FROM operations o JOIN modelRequests q USING(requestId),json_each(q.parts) p "+
          "WHERE o.operationId=? AND json_extract(p.value,'$.toolCallId')=o.toolCallId AND json_extract(p.value,'$.input.args.content')=? "+
          "AND json_extract(p.value,'$.input.args.operation_key')=?");
        const receivers=new Set();
        for(const sample of notice.samples) {
          const op=db.prepare('SELECT o.*,a.tenantId FROM operations o JOIN agents a USING(agentId) WHERE o.operationId=?').get(sample.operationId);
          assert.equal(op.tenantId,tenant);assert.equal(op.agentId,chief.agentId);assert.equal(op.installationId,'office');
          assert.equal(op.grantId,grant.grantId);assert.equal(notice.targetInstallationRef,'office/'+op.incarnationId);
          assert.equal(op.requestId,sample.requestCorrelation);assert.equal(op.toolCallId,'reused-call');
          assert.equal(op.status,'failed');
          assert.ok(originalArgs.get(op.operationId,failA,originalKey));
          const worker=db.prepare('SELECT r.grantId,r.runtimeInstanceId,w.firstTerminalSeq FROM workerDispatches w '+
            'JOIN resourceRuns r USING(resourceRunId) WHERE w.operationId=?').get(op.operationId);
          assert.equal(worker.grantId,grant.grantId);assert.ok(worker.runtimeInstanceId && worker.firstTerminalSeq>0);
          receivers.add(worker.runtimeInstanceId);
          const facts=db.prepare('SELECT phase,outcome,inputMode,matchKey IS NOT NULL AS matched FROM factHeaders WHERE operationId=? ORDER BY seq').all(op.operationId);
          assert.ok(facts.some(h=>h.phase==='E' && h.inputMode==='effective' && h.matched));
          assert.ok(facts.some(h=>h.phase==='F' && h.outcome==='terminal_failed'));
          assert.equal(db.prepare("SELECT json_extract(result,'$.result.error.code') AS code FROM operationFacts WHERE seq=? AND "+
            "operationId=? AND source='aotui_runtime' AND status='failed'").get(worker.firstTerminalSeq,op.operationId)?.code,'OPERATION_KEY_CONFLICT');
        }
        assert.equal(receivers.size,1);
        const different=db.prepare("SELECT operationId FROM operations WHERE agentId=? AND publicToolName=? AND status='failed'")
          .all(chief.agentId,sendTool).filter(op=>originalArgs.get(op.operationId,failB,originalKey));
        assert.equal(different.length,1);assert.ok(!notice.samples.some(s=>s.operationId===different[0].operationId));
        const successes=db.prepare("SELECT count(DISTINCT o.operationId) n,count(DISTINCT h.matchKey) matchedScopes FROM operations o "+
          "JOIN factHeaders h USING(operationId) WHERE o.agentId=? AND o.publicToolName=? AND o.status='succeeded' AND h.phase='E' AND h.inputMode='effective'")
          .get(chief.agentId,searchTool);
        assert.equal(successes.n,3);assert.equal(successes.matchedScopes,1);
        const unbound=db.prepare('SELECT o.operationId FROM operations o JOIN modelRequests q USING(requestId),json_each(q.parts) p '+
          "WHERE o.agentId=? AND json_extract(p.value,'$.toolCallId')=o.toolCallId AND json_extract(p.value,'$.input.view_id')='no-such-Office-view'").get(chief.agentId);
        assert.ok(unbound?.operationId);
        assert.equal(db.prepare('SELECT count(*) n FROM workerDispatches WHERE operationId=?').get(unbound.operationId).n,0);
        const omitted=db.prepare('SELECT exclusion FROM watchdogObserved WHERE operationId=?').get(unbound.operationId);
        assert.ok(omitted.exclusion && finalView.coverageSummary.excludedReasonCounts[omitted.exclusion]>=1);
      } finally { db.close(); }
    } finally {
      model.allowThird.release();model.allowMissing.release();await eventReader?.cancel();
      if(backend.exitCode===null && backend.signalCode===null)backend.kill('SIGTERM');await exited;
      await new Promise(resolve=>model.server.close(resolve));
      await rm(dir,{recursive:true,force:true});
    }
  });
