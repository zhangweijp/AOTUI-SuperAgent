import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { jsonSchema } from '@aotui/agent-driver';
import { createManagedDriver } from '../src/agent/managed-driver.mjs';
import { bindRuntimeJournal } from '../src/agent/runtime-journal.mjs';
import { describeToolCallMismatch } from '../src/agent/provider-diagnostics.mjs';
import * as schema from '../src/storage/schema.mjs';
import { registryMethods } from '../src/storage/registry.mjs';
import { attentionMethods } from '../src/storage/attention.mjs';
import { checkpointMethods } from '../src/storage/checkpoints.mjs';
import { journalMethods } from '../src/storage/journal.mjs';
import { createAttentionRequestId } from '../src/storage/validation.mjs';

function storeFixture(profile = {providerId:'local',modelId:'test-format',baseURL:'http://fixture.invalid/v1'}) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON'); db.exec(schema.mainSchema);
  for (const key of Object.keys(schema).filter(k => /^v[0-9]+$/.test(k)).sort((a,b) => Number(a.slice(1))-Number(b.slice(1)))) db.exec(schema[key]);
  db.prepare('INSERT INTO hostMeta VALUES(1,?,?,0,0)').run('test-space','test-pair');
  const storeAt = hostEpoch => {
    db.prepare('INSERT INTO hostRuns(hostEpoch,launchId,parentPid,childPid,startedAtMs) VALUES(?,?,?,?,?)')
      .run(hostEpoch,'test-launch-'+hostEpoch,1,2,Date.now());
    const tx = fn => db.transaction(() => fn(db)).immediate();
    const internal = { hostEpoch, write: tx, finish: tx, read: fn => fn(db) };
    return { hostEpoch, ...registryMethods(internal), ...attentionMethods(internal), ...journalMethods(internal), ...checkpointMethods(internal) };
  };
  const store = storeAt(1);
  store.putModelProfile({ operationKey:'test-profile',profileId:'test-profile',...profile,credentialRef:'fixture:test' });
  const binding = store.ensureAgentBinding({ tenantId:'test-company', agentId:'test-agent', name:'Chief', instructions:'Work from current records.',
    modelProfileId:'test-profile', installationId:'office', appDefinitionId:'office-test' });
  return { db, store, storeAt, binding };
}
function responseFrames(deltas, finish) {
  const raw = (delta, finish_reason) => 'data: ' + JSON.stringify({ id:'test-response',object:'chat.completion.chunk',created:1,
    model:'test-format',choices:[{index:0,delta,finish_reason}] }) + '\n\n';
  return new Response(deltas.map(delta => raw(delta,null)).join('') + raw({},finish) + 'data: [DONE]\n\n', { headers:{'content-type':'text/event-stream'} });
}
function response(call, content) {
  const delta = call ? { role:'assistant', tool_calls:[{ index:0, type:'function',id:'reusable-id',function:{ name:'record',arguments:'{}' } }] } :
    { role:'assistant', content };
  return responseFrames([delta],call?'tool_calls':'stop');
}
function ownedDriver(store, binding, { covers, currentSample, onHandoff, snapshots = [], onRunFailure, inputBudget,
  requiresRebuild, resetStaticPresentation, allowAdmission }) {
  const candidates = new WeakSet(), released = [], grants = [], own = [];
  const sidecarProof = {};
  const source = { name:'office', resetStaticPresentation, onUpdate:() => () => {}, inspectContribution(entry) {
      return candidates.has(entry.captureRef) && entry.proof === sidecarProof;
    },
    async getContext() {
      const captureRef = {}; candidates.add(captureRef);
      return { messages:[{role:'user',region:'projection',content:currentSample(),timestamp:0}],
        sidecar:{captureRef,messages:[{index:0,proof:sidecarProof}],isCurrent:() => true},
        requiresPresentationRebuild:requiresRebuild?.(),
        tools:{record:{inputSchema:jsonSchema({type:'object',properties:{},additionalProperties:false})}},
        driverArmedTools:new Set(['record']), executeManagedTool:async intent => ({ status:'needs-recording',
          result:{toolCallId:intent.toolCallId,toolName:'record',outcomeStatus:'succeeded',result:{businessRecord:'r-1',payload:'x'.repeat(6144)}},
          fact:{kind:'source-result',dispatch:'attempted',proof:{kind:'fixture-application-return'}} }),
        confirmAcceptedPresentation: input => own.push(input),
      };
    },
  };
  const agent = store.getAgent(binding.agentId), model = store.getModelProfile(agent.modelProfileId);
  const driver = createManagedDriver({ store,agent,sources:[source],
    llm:{model:model.modelId,provider:{id:model.providerId,baseURL:model.baseURL,openRouterFreeOnly:model.providerId==='openrouter'},
      apiKey:'controlled-fixture',credentialMode:'explicit',inputBudget},
    maxWaitMs:2, acquireRunPermit:async () => {
      const permitId = 'permit-' + grants.length; grants.push(permitId);
      return {status:'granted',permit:{permitId,isCurrent:() => true,release:() => released.push(permitId)}};
    },prepareRun:(_run,_signal) => ({status:'ready'}),onHandoff,onRunFailure,allowAdmission,
    resolveToolBinding:() => ({installationId:binding.installationId,incarnationId:binding.incarnationId,grantId:binding.grantId}),
    resolveOfficeCoverage:({attempt,contributions,candidate}) => {
      snapshots.push({attempt,candidate});
      const original=contributions.find(entry=>source.inspectContribution(entry));
      return covers?.(original,candidate);
    },
  });
  return {driver,released,grants,presentations:own};
}
const wait = driver => driver.waitForQuiescence({timeoutMs:4000});

test('real Driver C → D → per-operation E/F → full G → H in SQLite, followed by a fresh history capture', async t => {
  const {db,store,binding} = storeFixture(); t.after(()=>db.close());
  const member = store.acceptAttention(binding,{agentId:binding.agentId,installationId:binding.installationId,incarnationId:binding.incarnationId,
    grantId:binding.grantId,requestId:createAttentionRequestId(binding.grantId)});
  const handed=[], errors=[], sampled=[], wires=[];
  const {driver,grants,released} = ownedDriver(store,binding,{currentSample:()=> 'Verified current Office Home',covers:original=>original,
    onHandoff:event=>handed.push(event),onRunFailure:err=>errors.push(err),snapshots:sampled});
  t.mock.method(globalThis,'fetch',async (_url,init)=>{wires.push(JSON.parse(init.body));return response(wires.length===1,'Finished.');});
  driver.start(); await driver.trigger(); assert.equal((await wait(driver)).status,'quiescent');
  assert.deepEqual(errors,[]); assert.equal(wires.length,2); assert.deepEqual(released,grants); assert.equal(grants.length,2);
  assert.deepEqual(handed[0].requestIds,[member.requestId]); assert.deepEqual(handed[0].attentionIds,[member.attentionId]);
  assert.equal(store.listPendingAttention(binding.agentId).length,0);
  const request = store.getModelRequest(handed[0].requestId);
  assert.equal(request.acceptedAttempt,1); assert.equal(request.attempts.length,1);
  const settlement=store.getRunSettlement(binding.agentId,request.runId);
  assert.equal(settlement.kind,'tool-round'); assert.deepEqual(settlement.unresolvedOperationIds,[]);
  const history=store.listInteractionHistory(binding.agentId); assert.equal(history.length,2);
  const tool=history[0].messages.find(m=>m.role==='tool').content[0];
  assert.equal(tool.output.value.payload.length,6144); assert.equal(tool.output.value.businessRecord,'r-1');
  assert.ok(wires[1].messages.some(m=>m.role==='tool' && m.content.includes('r-1')));
  assert.equal(history[0].messages[0].content,'Earlier work began in response to authorized application attention.');
  assert.ok(!JSON.stringify(wires[1]).includes(member.attentionId));
  assert.equal((await driver.closeAndDrain()).sealed,true);
});

test('a restriction after the accepted managed response blocks the tool and the next model send', async t => {
  const { db, store, binding } = storeFixture();
  t.after(() => db.close());
  store.acceptAttention(binding, { agentId: binding.agentId, installationId: binding.installationId,
    incarnationId: binding.incarnationId, grantId: binding.grantId, requestId: createAttentionRequestId(binding.grantId) });
  let unrestricted = true, requestId;
  const { driver } = ownedDriver(store, binding, { currentSample: () => 'An earlier authorized Office snapshot.',
    covers: original => original, allowAdmission: () => unrestricted,
    onHandoff(event) {
      requestId = event.requestId;
      assert.equal(store.getModelRequest(requestId).status, 'accepted');
      unrestricted = false;
    },
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () => response(true));
  try {
    driver.start();
    await driver.trigger();
    assert.equal((await wait(driver)).status, 'quiescent');
    assert.ok(requestId);
    assert.equal(fetch.mock.callCount(), 1);
    const operation = db.prepare('SELECT operationId, armedAtMs, status FROM operations WHERE requestId=?').get(requestId);
    assert.equal(operation.armedAtMs, null);
    assert.equal(operation.status, 'not_dispatched');
    assert.match(JSON.stringify(store.listInteractionHistory(binding.agentId)), /HOST_RESTRICTION_PENDING/);
  } finally {
    await driver.closeAndDrain();
  }
});

test('the Runtime fences a new tool dispatch under a pending restriction and records the original dispatched result', t => {
  const { db, store, binding } = storeFixture();
  t.after(() => db.close());
  const request = store.beginModelRequest({ agentId: binding.agentId });
  const call = { toolCallId: 'exact-open', publicToolName: 'system-open_app',
    installationId: binding.installationId, incarnationId: binding.incarnationId, grantId: binding.grantId };
  const original = store.recordAcceptedResponse({ requestId: request.requestId, finishReason: 'tool-calls',
    parts: [{ type: 'tool-call', toolCallId: call.toolCallId, toolName: call.publicToolName, input: {} }], operations: [call] });
  const operationId = original.operations[0].operationId;
  const { permitId, runId } = store.getModelRequest(request.requestId);
  const pack = { agent: store.getAgent(binding.agentId), permit: { permitId, isCurrent: () => true },
    currentRun: { runId }, installations: new Map([[binding.installationId, { ...binding, registrationId: 'first' }]]) };
  let unrestricted = false;
  const journal = bindRuntimeJournal({ store, byDesktop: desktop => desktop === 'fixture-desktop' ? pack : undefined,
    allowAdmission: observed => unrestricted && observed === pack });
  const originalDispatch = { entry: 'app-lifecycle-tool', kind: 'open_app', desktopId: 'fixture-desktop',
    installationId: binding.installationId, registrationId: 'first', operation: { operationId } };
  assert.equal(journal.armDispatch(originalDispatch).issue.code, 'HOST_RESTRICTION_PENDING');
  assert.equal(store.getOperation(operationId).status, 'intended');
  unrestricted = true;
  const admission = journal.armDispatch(originalDispatch);
  assert.equal(admission.status, 'armed', JSON.stringify(admission));
  unrestricted = false;
  const observed = journal.recordExecutionFact({ kind: 'terminal', dispatch: 'attempted', eventId: 'original-completion',
    operation: { operationId }, result: { status: 'completed', result: { success: true } } });
  assert.equal(observed.status, 'committed');
  assert.equal(store.getOperation(operationId).status, 'succeeded');
});

test('copied receipt proof leaves its original Attention pending even when the wire contains identical visible text', async t=>{
  const {db,store,binding}=storeFixture(); t.after(()=>db.close());
  const member=store.acceptAttention(binding,{agentId:binding.agentId,installationId:binding.installationId,incarnationId:binding.incarnationId,
    grantId:binding.grantId,requestId:createAttentionRequestId(binding.grantId)});
  const handed=[], sampled=[];
  const {driver}=ownedDriver(store,binding,{currentSample:()=>member.requestId,covers:original=>({...original}),snapshots:sampled,onHandoff:event=>handed.push(event)});
  t.mock.method(globalThis,'fetch',async()=>response(false,member.requestId));
  driver.start();await driver.trigger();assert.equal((await wait(driver)).status,'quiescent');
  assert.equal(sampled.length,1); assert.deepEqual(handed,[]);
  const stillPending=store.listPendingAttention(binding.agentId);
  assert.equal(stillPending[0].attentionId,member.attentionId); assert.equal(stillPending[0].attempts,0);
  const settlement=store.getRunSettlement(binding.agentId,sampled[0].attempt.run.runId);
  assert.deepEqual(settlement.omittedEvidence,[]);
  await driver.closeAndDrain();
});

test('a predecessor unknown is disclosed from the original CRN, published as a durable anchor, and still independently unresolved',async t=>{
  const {db,store,storeAt,binding}=storeFixture(); t.after(()=>db.close());
  const old=store.beginModelRequest({agentId:binding.agentId});
  const accepted=store.recordAcceptedResponse({requestId:old.requestId,finishReason:'tool-calls',
    parts:[{type:'tool-call',toolCallId:'prior',toolName:'record',input:{}}],
    operations:[{toolCallId:'prior',publicToolName:'record',installationId:binding.installationId,incarnationId:binding.incarnationId,grantId:binding.grantId}]});
  const {operationId}=accepted.operations[0];store.armOperation({operationId});
  store.recordOperationFact({operationId,factId:'unknown-old',status:'unknown',source:'test-wire',reference:{locator:'stable-record'}});
  const next=storeAt(2), wires=[];
  const {driver}=ownedDriver(next,binding,{currentSample:()=> 'Current authorized Home.'});
  t.mock.method(globalThis,'fetch',async (_url,init)=>{wires.push(JSON.parse(init.body));return response(false,'Checking the original operation.');});
  driver.start();await driver.trigger();assert.equal((await wait(driver)).status,'quiescent');
  const input=JSON.stringify(wires[0].messages);assert.ok(input.includes('Crash Note.'));assert.ok(input.includes(operationId));
  assert.equal(next.listPendingCrashFacts(binding.agentId).length,0);
  assert.equal(next.listRecoveryItems(binding.agentId)[0].operationId,operationId);
  assert.ok(next.listInteractionHistory(binding.agentId).some(unit=>unit.messages.some(m=>typeof m.content==='string' && m.content.includes(operationId))));
  await driver.closeAndDrain();
});

test('a retained installation disabled for re-review withholds its earlier interaction despite an active technical grant', t => {
  const { db, store, binding } = storeFixture();
  t.after(() => db.close());
  const note = 'Private material from a retained application.';
  const attention = store.acceptAttention(binding, { agentId: binding.agentId, installationId: binding.installationId,
    incarnationId: binding.incarnationId, grantId: binding.grantId, requestId: createAttentionRequestId(binding.grantId) });
  const request = store.beginModelRequest({ agentId: binding.agentId, attentionIds: [attention.attentionId] });
  store.recordAcceptedResponse({ requestId: request.requestId, finishReason: 'stop',
    parts: [{ type: 'text', text: note }], coveredAttentionIds: [attention.attentionId] });
  assert.ok(JSON.stringify(store.listInteractionHistory(binding.agentId)).includes(note));
  db.prepare('UPDATE installations SET enabled=0, toolsEnabled=0 WHERE incarnationId=?').run(binding.incarnationId);
  assert.equal(store.getInstallation(binding.agentId, binding.installationId).grantStatus, 'active');
  const [history] = store.listInteractionHistory(binding.agentId);
  assert.equal(history.requestId, request.requestId);
  assert.ok(!JSON.stringify(history.messages).includes(note));
});


test('an old delivered Attention anchor is retained, not sent to the independent summary or used as current demand',async t=>{
  const {db,store,binding}=storeFixture(); t.after(()=>db.close());
  const member=store.acceptAttention(binding,{agentId:binding.agentId,installationId:binding.installationId,
    incarnationId:binding.incarnationId,grantId:binding.grantId,requestId:createAttentionRequestId(binding.grantId)});
  const anchor='Host Attention. Inspect the current authorized application for this request. '+JSON.stringify({
    requestId:member.requestId,installationId:member.installationId,attentionId:member.attentionId,
  });
  const first=store.beginModelRequest({agentId:binding.agentId,attentionIds:[member.attentionId]});
  store.recordAcceptedResponse({requestId:first.requestId,finishReason:'stop',parts:[{type:'text',text:'FIRST SETTLED '+ 'record-1234 '.repeat(230)}],
    anchor:{role:'user',content:anchor},coveredAttentionIds:[member.attentionId]});
  const second=store.beginModelRequest({agentId:binding.agentId});
  store.recordAcceptedResponse({requestId:second.requestId,finishReason:'stop',parts:[{type:'text',text:'MOST RECENT'}]});
  const original=store.listInteractionHistory(binding.agentId);
  const {driver}=ownedDriver(store,binding,{currentSample:()=> 'CURRENT STATIC-OR-LIVE APPLICATION DATA '.repeat(95),
    inputBudget:()=>({contextWindow:8500,maxOutputTokens:400})});
  t.after(()=>driver.closeAndDrain());
  const wires=[];
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    const wire=JSON.parse(init.body);wires.push(wire);
    return response(false,wires.length===1?'Settled review summarized.':'Rechecked.');
  });
  driver.start();await driver.trigger();assert.equal((await wait(driver)).status,'quiescent');
  assert.equal(wires.length,2,JSON.stringify(wires.map(w=>({tools:w.tools?.length ?? 0,bytes:Buffer.byteLength(JSON.stringify(w))}))));
  assert.equal(wires[0].tools?.length??0,0);
  const summary=JSON.stringify(wires[0].messages);
  assert.ok(summary.includes('FIRST SETTLED'));
  assert.ok(!summary.includes(member.requestId)&&!summary.includes('CURRENT STATIC-OR-LIVE'));
  const next=JSON.stringify(wires[1].messages);
  assert.ok(!next.includes(member.requestId));
  assert.ok(next.includes('Settled review summarized.')&&next.includes('MOST RECENT'));
  assert.deepEqual(store.listInteractionHistory(binding.agentId).slice(0,2),original);
  assert.equal(store.getActiveCheckpoint(binding.agentId).coveredThroughSeq,1);
  assert.equal(store.listPendingAttention(binding.agentId).length,0);
  await driver.closeAndDrain();
  store.setControl({agentId:binding.agentId,tenantId:'test-company',operationKey:'revoke-summary-source',
    expectedControlRevision:1,action:'revoke_app_grant',reason:'Remove the original authorization.',
    installationId:binding.installationId,grantId:binding.grantId});
  assert.equal(store.getActiveCheckpoint(binding.agentId),null);
  assert.doesNotMatch(JSON.stringify(store.listInteractionHistory(binding.agentId)),new RegExp(member.requestId));
});

test('confirmed overflow compacts and retries once in the same Run without losing the original delivery',async t=>{
  const {db,store,binding}=storeFixture(); t.after(()=>db.close());
  for(const text of ['OLD LONG FINDINGS '+ 'x'.repeat(2600),'MOST RECENT']) {
    const request=store.beginModelRequest({agentId:binding.agentId});
    store.recordAcceptedResponse({requestId:request.requestId,finishReason:'stop',parts:[{type:'text',text}]});
  }
  const member=store.acceptAttention(binding,{agentId:binding.agentId,installationId:binding.installationId,
    incarnationId:binding.incarnationId,grantId:binding.grantId,requestId:createAttentionRequestId(binding.grantId)});
  const handed=[], errors=[], wires=[];
  const {driver}=ownedDriver(store,binding,{currentSample:()=> 'Current authorized app body.',
    covers:actual=>actual,onHandoff:event=>handed.push(event),onRunFailure:error=>errors.push(error)});
  t.after(()=>driver.closeAndDrain());
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    wires.push({bytes:Buffer.byteLength(init.body),wire:JSON.parse(init.body)});
    if(wires.length===1) return new Response(JSON.stringify({error:{code:'context_length_exceeded',
      message:'Maximum context length exceeded'}}),{status:400,headers:{'content-type':'application/json'}});
    return response(false,wires.length===2?'Summarized old findings.':'Reviewed current request.');
  });
  driver.start();await driver.trigger();assert.equal((await wait(driver)).status,'quiescent');
  assert.deepEqual(errors,[]);
  assert.equal(wires.length,3);
  const [old,summary,next]=wires;
  assert.ok(next.bytes<old.bytes);
  assert.equal(summary.wire.tools?.length??0,0);
  assert.ok(summary.wire.messages[0].content.includes('OLD LONG FINDINGS'));
  assert.ok(!summary.wire.messages[0].content.includes(member.requestId));
  assert.equal(handed.length,1);
  assert.deepEqual(handed[0].requestIds,[member.requestId]);
  const lineage=db.prepare('SELECT requestId,runId,permitId,purpose,status FROM modelRequests WHERE runId IS NOT NULL ORDER BY rowid').all();
  assert.deepEqual(lineage.map(row=>[row.purpose,row.status]),[['business','interrupted'],['compaction','accepted'],['business','accepted']]);
  assert.equal(new Set(lineage.map(row=>row.runId)).size,1);
  assert.equal(new Set(lineage.map(row=>row.permitId)).size,1);
  assert.equal(handed[0].requestId,lineage[2].requestId);
  assert.deepEqual(db.prepare('SELECT status,attempts FROM attention WHERE attentionId=?').get(member.attentionId),{status:'HandedOff',attempts:2});
  const checkpoint=store.getActiveCheckpoint(binding.agentId);
  assert.equal(checkpoint.coveredThroughSeq,1);
  assert.equal((await driver.closeAndDrain()).sealed,true);
  const agentId=binding.agentId, tenantId=binding.tenantId;
  const snapshot=db.prepare('SELECT * FROM checkpoints WHERE checkpointId=?').get(checkpoint.checkpointId);
  store.setControl({agentId,tenantId,action:'pause',operationKey:'pause-after-J',expectedControlRevision:1,reason:'Synthetic archive verification'});
  const selected=store.putModelProfile({operationKey:'new-after-J',profileId:'next-j',providerId:'local',
    modelId:'isolated',baseURL:'http://isolated.invalid/v1',credentialRef:'fixture:next'});
  store.stageModelCutover({tenantId,agentId,operationKey:'stage-after-J',expectedControlRevision:2,
    modelProfileId:selected.profileId,expectedProfileRevision:selected.revision},()=>true,true);
  assert.equal(store.getActiveCheckpoint(agentId),null);
  assert.deepEqual(db.prepare('SELECT * FROM checkpoints WHERE checkpointId=?').get(checkpoint.checkpointId),snapshot);
  assert.equal(store.listInteractionHistory(agentId).length,0);
  assert.equal(wires.length,3);
});

test('a bounded independent no-tool summary commits J before business input is rebuilt, retaining the original units',async t=>{
  const {db,store,binding}=storeFixture(); t.after(()=>db.close());
  const previous=['PREVIOUS '+ 'record-1234 '.repeat(220),'MOST RECENT'];
  for(const text of previous) {
    const request=store.beginModelRequest({agentId:binding.agentId});
    store.recordAcceptedResponse({requestId:request.requestId,finishReason:'stop',parts:[{type:'text',text}]});
  }
  const {driver}=ownedDriver(store,binding,{currentSample:()=> 'Current authorized app '.repeat(150),
    inputBudget:()=>({contextWindow:8100,maxOutputTokens:400})});
  const wires=[];
  t.mock.method(globalThis,'fetch',async(_url,init)=>{const wire=JSON.parse(init.body);wires.push(wire);
    return response(false,wires.length===1?'Previous reply summarized.':'Finished.');});
  driver.start();await driver.trigger();const result=await wait(driver);assert.equal(result.status,'quiescent');
  assert.equal(wires.length,2,JSON.stringify(wires.map(w=>({tools:w.tools?.length ?? 0,bytes:Buffer.byteLength(JSON.stringify(w))}))));
  assert.equal(wires[0].tools?.length??0,0);
  assert.ok(wires[0].messages[0].content.includes('PREVIOUS'));assert.ok(!wires[0].messages[0].content.includes('authorized app'));
  assert.ok(wires[1].messages.some(m=> m.content?.includes?.('Previous reply summarized.')));
  assert.ok(wires[1].messages.some(m=>m.content==='MOST RECENT'));
  const checkpoint=store.getActiveCheckpoint(binding.agentId);assert.equal(checkpoint.coveredThroughSeq,1);
  assert.ok(store.listInteractionHistory(binding.agentId)[0].messages[0].content[0].text.includes('PREVIOUS'));
  await driver.closeAndDrain();
});

test('a token-fitting source high-water rebuild preserves settled history and uses one fresh business request',async t=>{
  const {db,store,binding}=storeFixture();t.after(()=>db.close());
  for(const text of ['long settled history '+ 'x'.repeat(2300),'recent tail']){
    const req=store.beginModelRequest({agentId:binding.agentId});
    store.recordAcceptedResponse({requestId:req.requestId,finishReason:'stop',parts:[{type:'text',text}]});
  }
  let resets=0;
  const {driver}=ownedDriver(store,binding,{currentSample:()=>resets?'fresh current source':'obsolete short source',
    requiresRebuild:()=>resets===0,resetStaticPresentation(){resets++;},inputBudget:()=>({contextWindow:32000,maxOutputTokens:1000})});
  const wires=[];
  t.mock.method(globalThis,'fetch',async(_url,init)=>{wires.push(JSON.parse(init.body));return response(false,'Completed.');});
  driver.start();await driver.trigger();assert.equal((await wait(driver)).status,'quiescent');
  assert.equal(resets,1);assert.equal(wires.length,1);
  assert.ok(wires[0].messages.some(m=>typeof m.content==='string'&&m.content.includes('fresh current source')));
  assert.equal(store.getActiveCheckpoint(binding.agentId),null);
  assert.equal(store.listInteractionHistory(binding.agentId).length,3);
  await driver.closeAndDrain();
});

test('the original model attempt retains legal typed diagnostics through H and the scheduler callback',async t=>{
  const {db,store,binding}=storeFixture();t.after(()=>db.close());
  const failed=[];
  const {driver}=ownedDriver(store,binding,{currentSample:()=> 'Read current Office.',onRunFailure:fact=>failed.push(fact)});
  const privateMessage='private-provider-error-canary';
  const network=t.mock.method(globalThis,'fetch',async()=>response(false,''));
  driver.start();await driver.trigger();await wait(driver);
  const protocol=store.getRunSettlement(binding.agentId,failed[0].runId);
  assert.equal(protocol.attempts[0].httpStatus,200);
  assert.equal(failed[0].issue.validationReason,'empty_final_text');
  assert.equal(protocol.attempts[0].issue.validationReason,'empty_final_text');
  network.mock.mockImplementation(async()=>new Response(JSON.stringify({error:{message:privateMessage,type:'authentication_error'}}),
    {status:403,headers:{'content-type':'application/json'}}));
  await driver.trigger();await wait(driver);
  const forbidden=store.getRunSettlement(binding.agentId,failed[1].runId);
  assert.equal(forbidden.attempts[0].httpStatus,403);assert.equal(forbidden.attempts[0].transport,'attempted');
  assert.equal(failed[1].issue.code,'E_PROVIDER_HTTP');assert.equal(failed[1].issue.httpStatus,403);
  assert.equal(forbidden.attempts[0].issue.validationReason,undefined);
  assert.ok(!JSON.stringify({failed,forbidden}).includes(privateMessage));
  await driver.closeAndDrain();
});

test('the released OpenRouter SDK feeds back undeclared tool errors without dispatch and aligns interleaved parallel calls',async t=>{
  const {db,store,binding} = storeFixture({providerId:'openrouter',modelId:'fixture/native:free',baseURL:'https://openrouter.ai/api/v1'});
  t.after(()=>db.close());
  const failures=[];
  const {driver}=ownedDriver(store,binding,{
    currentSample:()=> 'Use the currently offered tool.',
    onRunFailure:row=>failures.push(row),
  });
  t.after(()=>driver.closeAndDrain());
  const first=(index,id,name,args)=>({index,id,type:'function',function:{name,arguments:args}});
  const unavailable='private-unoffered-canary', argument='private-argument-canary';
  const unknown=[{role:'assistant',tool_calls:[first(0,'private-id',unavailable,JSON.stringify({message:argument}))]}];
  const parallel=[{role:'assistant',tool_calls:[first(0,'first-private-id','record','{')]},
    {tool_calls:[first(1,'second-private-id','record','{}')]},{tool_calls:[{index:0,function:{arguments:'}'}}]}];
  const finalStop=[{role:'assistant',content:'Done.'}];
  const streams=[
    responseFrames(unknown,'tool_calls'),
    responseFrames(parallel,'tool_calls'),
    responseFrames(finalStop,'stop'),
  ];
  const sentWires=[];
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    const wire=JSON.parse(init.body);
    sentWires.push(wire);
    assert.deepEqual(wire.tools.map(tool=>tool.function.name),['record']);
    assert.ok(streams.length);
    return streams.shift();
  });
  driver.start();
  await driver.trigger();
  assert.equal((await wait(driver)).status,'quiescent');
  assert.deepEqual(failures,[]);
  assert.equal(sentWires.length,3);
  const feedback=sentWires[1].messages.find(m=>m.role==='tool'&&m.tool_call_id==='private-id');
  assert.ok(feedback);
  assert.match(String(feedback.content),/E_TOOL_NOT_FOUND/);
  assert.match(String(feedback.content),/record/);
  const ops=db.prepare('SELECT toolCallId,publicToolName,status FROM operations ORDER BY rowid').all();
  assert.deepEqual(ops,[
    {toolCallId:'private-id',publicToolName:unavailable,status:'not_dispatched'},
    {toolCallId:'first-private-id',publicToolName:'record',status:'succeeded'},
    {toolCallId:'second-private-id',publicToolName:'record',status:'succeeded'},
  ]);
});

test('tool-call comparison preserves the first field difference and never emits tool content',()=>{
  const raw={ordinal:0,toolCallId:'private-id',publicToolName:'private-name',args:{n:[1,2]}};
  const call={type:'tool-call',toolCallId:raw.toolCallId,toolName:raw.publicToolName,input:raw.args};
  const check=(parts,kind)=>{
    const result=describeToolCallMismatch({calls:[raw],assistant:{content:parts},providerToolMessages:[]},new Set([raw.publicToolName]));
    assert.equal(result.kind,kind);assert.equal(result.ordinal,kind==='unresolved'?undefined:0);
    assert.ok(!JSON.stringify(result).includes('private'));
  };
  check([],'call_count');check([{...call,toolCallId:'changed'}],'call_id');
  check([{...call,toolName:'changed'}],'tool_name');check([{...call,input:{n:[2,1]}}],'arguments');
  check([{...call,providerExecuted:true}],'sdk_provider_executed');check([call],'unresolved');
});

test('the installed Driver reports its terminal input budget error only for the matching Run and permit',async t=>{
  const {db,store,binding}=storeFixture();t.after(()=>db.close());
  const failed=[], large='private input fixture '.repeat(700);
  let phase='oversized', resets=0;
  const ordinary=Object.assign(new Error('The model input exceeds the available budget.'),{code:'MODEL_INPUT_BUDGET_EXCEEDED'});
  const {driver}=ownedDriver(store,binding,{
    currentSample() { return phase==='fits'?'Short.':large; },
    resetStaticPresentation() { resets++; if(phase==='rebuild-error')throw ordinary; if(phase==='recover')phase='fits'; },
    inputBudget:()=>({contextWindow:phase==='fits'?8192:768,maxOutputTokens:256}),onRunFailure:row=>failed.push(row),
  });
  const transport=t.mock.method(globalThis,'fetch',async()=>response(false,'Finished.'));
  driver.start();
  try {
    await driver.trigger();assert.equal((await wait(driver)).status,'quiescent');
    assert.equal(transport.mock.callCount(),0);assert.equal(resets,1);assert.equal(failed.length,1);
    const budget=store.getRunSettlement(binding.agentId,failed[0].runId);
    assert.equal(budget.permitId,failed[0].permitId);assert.deepEqual(budget.attempts,[]);
    assert.equal(budget.issue.code,'MODEL_INPUT_BUDGET_EXCEEDED');assert.deepEqual(budget.issue,failed[0].issue);
    assert.ok(!JSON.stringify(budget.issue).includes(large));
    phase='recover';await driver.trigger();assert.equal((await wait(driver)).status,'quiescent');
    assert.equal(resets,2);assert.equal(transport.mock.callCount(),1);assert.equal(failed.length,1);
    const success=JSON.parse(db.prepare("SELECT body FROM runSettlements WHERE json_extract(body,'$.kind')='normal-final'").get().body);
    assert.notEqual(success.runId,budget.runId);assert.equal(success.issue,undefined);
    phase='rebuild-error';await driver.trigger();assert.equal((await wait(driver)).status,'quiescent');
    assert.equal(resets,3);assert.equal(failed.length,2);assert.notEqual(failed[1].runId,budget.runId);assert.notEqual(failed[1].permitId,budget.permitId);
    const unrelated=store.getRunSettlement(binding.agentId,failed[1].runId);
    assert.deepEqual(unrelated.attempts,[]);assert.equal(unrelated.issue.code,'E_RUN_INCOMPLETE');
    assert.deepEqual(unrelated.issue,failed[1].issue);assert.equal(transport.mock.callCount(),1);
  } finally {await driver.closeAndDrain();}
});

test('a used ModelProfile is staged only into a locked empty successor and unused staging restores the exact old recipient', async t => {
  const {db,store,storeAt,binding}=storeFixture();
  t.after(()=>db.close());
  const {agentId,tenantId,installationId,incarnationId,grantId} = binding;
  const selected = store.putModelProfile({operationKey:'selected-profile',profileId:'selected-profile',providerId:'local',
    modelId:'new-model',baseURL:'http://separate.invalid/v1',credentialRef:'fixture:new'});
  const control=(action,key,revision)=>store.setControl({agentId,tenantId,action,operationKey:key,expectedControlRevision:revision,reason:'Synthetic custody task'});
  const available=()=>true, canary='SYNTHETIC-ORIGINAL-TOOL-AND-SYSTEM';
  const seen=[];
  const original=ownedDriver(store,binding,{currentSample:()=>canary,covers:context=>context});
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const wire=JSON.parse(init.body);seen.push({url:String(url),wire});
    return response(seen.length===1,'Result of authorized original audit.');
  });
  original.driver.start();
  await original.driver.trigger();
  assert.equal((await wait(original.driver)).status,'quiescent');
  assert.equal((await original.driver.closeAndDrain()).sealed,true);
  assert.equal(seen.length,2);
  const old=store.getSession(agentId);
  const originalHistory=store.listInteractionHistory(agentId);
  assert.equal(old.continuation,'idle');
  assert.ok(originalHistory.some(unit=>JSON.stringify(unit.messages).includes('r-1')));
  assert.ok(seen.every(item=>item.url.startsWith('http://fixture.invalid/')));
  const reqSnapshot=db.prepare('SELECT * FROM modelRequests ORDER BY requestId').all();
  const journalSnapshot=db.prepare('SELECT * FROM runSettlements ORDER BY runId').all();
  const installed=store.listInstallations(agentId);
  const stage={tenantId,agentId,operationKey:'stage',expectedControlRevision:2,
    modelProfileId:selected.profileId,expectedProfileRevision:selected.revision};
  assert.equal(store.modelCutoverState(tenantId,agentId,true,available),null);
  control('pause','pause',1);
  assert.equal(store.modelCutoverState('not-tenant',agentId,true,available),null);
  assert.equal(store.modelCutoverState(tenantId,agentId,false,available),null);
  assert.throws(()=>store.stageModelCutover(stage,available,false),{code:'HOST_CONFLICT'});
  assert.throws(()=>store.stageModelCutover({...stage,expectedProfileRevision:99},available,true),{publicCode:'REVISION_CONFLICT'});
  assert.throws(()=>store.stageModelCutover({...stage,tenantId:'not-tenant'},available,true),{code:'HOST_NOT_FOUND'});
  const eligible=store.modelCutoverState(tenantId,agentId,true,available);
  assert.equal(eligible.status,'available');
  const receipt=store.stageModelCutover(stage,available,true);
  assert.deepEqual(receipt,{agentId,modelProfileId:selected.profileId,controlRevision:3,status:'awaiting_source_approval'});
  assert.deepEqual(store.stageModelCutover(stage,()=>false,false),receipt);
  assert.throws(()=>store.stageModelCutover({...stage,expectedProfileRevision:99},available,true),{publicCode:'IDEMPOTENCY_CONFLICT'});
  const fresh=store.getSession(agentId);
  assert.notEqual(fresh.sessionId,old.sessionId);
  assert.equal(fresh.publicationSeq,0);
  assert.equal(fresh.sourceRequestId,null);
  const originalStage = JSON.parse(fresh.modelCutover);
  assert.equal(originalStage.targetProfileRevision,selected.revision);
  assert.match(originalStage.targetProfileDigest,/^[a-f0-9]{64}$/);
  const changedTarget=store.putModelProfile({operationKey:'target-update',profileId:selected.profileId,providerId:selected.providerId,
    modelId:'changed-after-stage',baseURL:selected.baseURL,credentialRef:selected.credentialRef});
  assert.equal(changedTarget.revision,selected.revision+1);
  assert.deepEqual(JSON.parse(store.getSession(agentId).modelCutover),originalStage);
  assert.equal(store.getActiveCheckpoint(agentId),null);
  assert.deepEqual(store.listInteractionHistory(agentId),[]);
  assert.deepEqual(store.listInstallations(agentId),installed);
  assert.deepEqual(db.prepare('SELECT * FROM modelRequests ORDER BY requestId').all(),reqSnapshot);
  assert.deepEqual(db.prepare('SELECT * FROM runSettlements ORDER BY runId').all(),journalSnapshot);
  assert.equal(store.initialModelControlRevision(tenantId,agentId),null);
  assert.throws(()=>store.beginModelRequest({agentId}),{code:'HOST_CONFLICT'});
  assert.throws(()=>control('resume','fenced',3),{code:'HOST_CONFLICT'});
  const incoming=store.acceptAttention(binding,{agentId,installationId,incarnationId,grantId,
    requestId:createAttentionRequestId(grantId)});
  assert.deepEqual(store.listPendingAttention(agentId).map(x=>x.attentionId),[incoming.attentionId]);
  assert.deepEqual(seen.length,2);
  const oldProfile=store.getModelProfile(binding.modelProfileId);
  function rewrite(opaque) {
    return store.putModelProfile({operationKey:'rewrite',profileId:oldProfile.profileId,providerId:oldProfile.providerId,
      modelId:oldProfile.modelId,baseURL:opaque,credentialRef:oldProfile.credentialRef});
  }
  assert.throws(()=>rewrite('http://unapproved-destination.invalid/v1'),{code:'HOST_CONFLICT'});
  assert.deepEqual(store.getModelProfile(oldProfile.profileId),oldProfile);

  // A separate store epoch reads the same authoritative current row, not a process-local stage.
  const restarted=storeAt(2), restore={tenantId,agentId,operationKey:'restore',expectedControlRevision:3};
  assert.equal(restarted.modelCutoverState(tenantId,agentId,true,available).originalModelProfileId,oldProfile.profileId);
  assert.equal(restarted.modelCutoverState(tenantId,agentId,true,available).canRestore,true);
  assert.throws(()=>restarted.restoreModelCutover(restore,()=>false,true),{code:'HOST_CONFLICT'});
  const restored=restarted.restoreModelCutover(restore,available,true);
  assert.deepEqual(restored,{agentId,modelProfileId:oldProfile.profileId,controlRevision:4,status:'restored'});
  assert.deepEqual(restarted.restoreModelCutover(restore,()=>false,false),restored);
  assert.equal(restarted.getAgent(agentId).paused,true);
  assert.equal(restarted.getSession(agentId).sessionId,old.sessionId);
  assert.deepEqual(restarted.listInteractionHistory(agentId),originalHistory);
  assert.deepEqual(restarted.listInstallations(agentId),installed);
  assert.deepEqual(restarted.listPendingAttention(agentId).map(x=>x.attentionId),[incoming.attentionId]);
  assert.throws(()=>rewrite('http://unapproved-destination.invalid/v1'),{code:'HOST_CONFLICT'});
  const label = restarted.putModelProfile({operationKey:'label-only',profileId:oldProfile.profileId,providerId:oldProfile.providerId,
    modelId:oldProfile.modelId,baseURL:oldProfile.baseURL,credentialRef:oldProfile.credentialRef,label:'Label only'});
  assert.equal(label.revision,oldProfile.revision);
  assert.deepEqual(restarted.stageModelCutover(stage,()=>false,false),receipt);
  restarted.setControl({agentId,tenantId,action:'resume',operationKey:'original-resume',expectedControlRevision:4,reason:'Restore exactly original recipient'});
  const run=ownedDriver(restarted,binding,{currentSample:()=>canary,covers:context=>context});
  run.driver.start();
  await run.driver.trigger();
  assert.equal((await wait(run.driver)).status,'quiescent');
  assert.equal((await run.driver.closeAndDrain()).sealed,true);
  assert.equal(seen.length,3);
  assert.ok(seen[2].url.startsWith('http://fixture.invalid/'));
  assert.ok(JSON.stringify(seen[2].wire).includes('r-1'));
  assert.equal(restarted.listPendingAttention(agentId).length,0);
  assert.equal(db.prepare('SELECT count(*) FROM modelRequests WHERE modelProfileId=?').pluck().get(selected.profileId),0);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
});
