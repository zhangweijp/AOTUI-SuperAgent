import { storeFixture } from './fixtures/managed-store.mjs';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHostSkills } from '../src/agent/skills.mjs';
import { createPersonalSkills } from '../src/agent/personal-skills.mjs';
import { createSkillMarket } from '../src/agent/skill-market.mjs';
import { nativeStream, responsesStream } from './fixtures/catalog-streams.mjs';
import { providerDirectory, catalogRoute } from '../src/model/provider-catalog.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { jsonSchema } from '@aotui/agent-driver';
import { createManagedDriver } from '../src/agent/managed-driver.mjs';
import { bindRuntimeJournal } from '../src/agent/runtime-journal.mjs';
import { describeToolCallMismatch } from '../src/agent/provider-diagnostics.mjs';
import { createAttentionRequestId } from '../src/storage/validation.mjs';

function responseFrames(deltas, finish, model = 'test-format') {
  const raw = (delta, finish_reason) => 'data: ' + JSON.stringify({ id:'test-response',object:'chat.completion.chunk',created:1,
    model,choices:[{index:0,delta,finish_reason}] }) + '\n\n';
  return new Response(deltas.map(delta => raw(delta,null)).join('') + raw({},finish) + 'data: [DONE]\n\n', { headers:{'content-type':'text/event-stream'} });
}
function response(call, content, model) {
  const delta = call ? { role:'assistant', tool_calls:[{ index:0, type:'function',id:'reusable-id',function:{ name:'record',arguments:'{}' } }] } :
    { role:'assistant', content };
  return responseFrames([delta],call?'tool_calls':'stop',model);
}
function ownedDriver(store, binding, { switchTo, skillSource, covers, currentSample, onHandoff, snapshots = [], onRunFailure, inputBudget,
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
  const agent = store.getAgent(binding.agentId), previous = store.getModelProfile(agent.modelProfileId);
  const model=switchTo??previous;
  const modelSwitch=switchTo && {source:previous,target:model,
    authorize:()=>({operationKey:'select-next',proofDigest:'fixture-digest',allowedResourceRunIds:[]}),
    applied(controlRevision){Object.assign(agent,{modelProfileId:model.profileId,controlRevision});}};
  const modelFor=async()=>({credentialMode:'explicit',apiKey:'source-only',model:previous.modelId,
    provider:{id:previous.providerId,baseURL:previous.baseURL}});
  const driver = createManagedDriver({ store,agent,modelSwitch,modelFor,sources:skillSource ? [source,skillSource] : [source],
    llm:{model:model.modelId,provider:{id:model.providerId,baseURL:model.baseURL,openRouterFreeOnly:model.providerId==='openrouter' && model.modelId.endsWith(':free')},
      apiKey:'controlled-fixture',credentialMode:'explicit',inputBudget},
    maxWaitMs:2, acquireRunPermit:async () => {
      const permitId = 'permit-' + grants.length; grants.push(permitId);
      return {status:'granted',permit:{permitId,isCurrent:() => true,release:() => released.push(permitId)}};
    },prepareRun:(_run,_signal) => ({status:'ready'}),onHandoff,onRunFailure,allowAdmission,
    resolveToolBinding:({call}) => call.publicToolName !== 'record' ? undefined : ({installationId:binding.installationId,incarnationId:binding.incarnationId,grantId:binding.grantId}),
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

test('OpenAI Responses replays encrypted reasoning and one tool result across a restart', async t => {
  const modelId = 'gpt-5-mini';
  const {db,store,storeAt,binding} = storeFixture({providerId:'openai',modelId,baseURL:'https://api.openai.com/v1'});
  t.after(()=>db.close());
  const errors = [], calls = [];
  const reasoning = {type:'reasoning',id:'rs_fixture',encrypted_content:'encrypted-fixture',summary:[]};
  t.mock.method(globalThis,'fetch',async (url,init) => {
    assert.equal(String(url),'https://api.openai.com/v1/responses');
    calls.push(JSON.parse(init.body));
    const first = calls.length === 1;
    return new Response(responsesStream(modelId,first,'record','local-call',first ? {reasoning} : {}),
      {headers:{'content-type':'text/event-stream'}});
  });
  async function run(current) {
    const {driver} = ownedDriver(current,binding,{currentSample:()=> 'Current Office snapshot',covers:x=>x,
      onHandoff:()=>{},onRunFailure:e=>errors.push(e.issue?.code)});
    driver.start();
    try {
      await driver.trigger();
      assert.equal((await wait(driver)).status,'quiescent');
      assert.deepEqual(errors,[]);
    } finally { await driver.closeAndDrain(); }
  }
  await run(store);
  assert.equal(calls.length,2);
  await run(storeAt(2));
  assert.equal(calls.length,3);
  for (const body of calls) {
    assert.equal(body.store,false);
    assert.ok(body.include.includes('reasoning.encrypted_content'));
    assert.ok(!body.input.some(item=>item.type==='item_reference'));
  }
  for (const {input} of calls.slice(1)) {
    const i = input.findIndex(item=>item.type==='reasoning');
    assert.deepEqual(input[i],reasoning);
    assert.equal(input[i+1].call_id,'local-call');
    assert.equal(input[i+2].type,'function_call_output');
    assert.equal(input[i+2].call_id,'local-call');
    assert.equal(JSON.parse(input[i+2].output).businessRecord,'r-1');
  }
  assert.equal(db.prepare('SELECT count(*) FROM operations').pluck().get(),1);
});

test('OpenAI Responses verifies reasoning fragments, order and ciphertext against the journal', async () => {
  const { verifyManagedInput } = await import(new URL('./core/managed-wire.js',import.meta.resolve('@aotui/agent-driver')));
  const part = (text,reasoningEncryptedContent) => ({type:'reasoning',text,
    providerOptions:{openai:{itemId:'rs_local',reasoningEncryptedContent}}});
  const messages = [
    {role:'assistant',content:[part('first'),part('second','opaque'),
      {type:'tool-call',toolCallId:'c1',toolName:'record',input:{}}]},
    {role:'tool',content:[{type:'tool-result',toolCallId:'c1',output:{type:'text',value:'ok'}}]},
    {role:'user',content:'next'},
  ];
  const input = [
    {type:'reasoning',id:'rs_local',encrypted_content:'opaque',
      summary:['first','second'].map(text=>({type:'summary_text',text}))},
    {type:'function_call',call_id:'c1',name:'record',arguments:'{}'},
    {type:'function_call_output',call_id:'c1',output:'ok'},
    {role:'user',content:'next'},
  ];
  const verify = input => verifyManagedInput('responses',{input,store:false},messages,false);
  assert.deepEqual(verify(input),[{index:0,count:2},{index:2,count:1},{index:3,count:1,text:'next'}]);
  for (const mutate of [
    x=>{x[0].encrypted_content='other';}, x=>{delete x[0].encrypted_content;},
    x=>{x[0].id='rs_wrong';}, x=>{x[0].summary.reverse();}, x=>{x[0].extra='injected';},
    x=>{x[0]={type:'item_reference',id:'rs_local'};}, x=>x.shift(), x=>x.reverse(),
    x=>{x[1].arguments='{"x":1}';}, x=>{x[2].call_id='c2';}, x=>{x[2].output='other';},
  ]) {
    const copy = structuredClone(input);
    mutate(copy);
    assert.throws(()=>verify(copy),error=>error.issue?.code==='E_WIRE_UNVERIFIED');
  }
});

for (const preset of providerDirectory(['anthropic','google'])) for (const route of preset.routes) {
  test('catalog wire and tool round trip: ' + route.id, async t => {
    const modelId = catalogRoute(route.id).models[0]?.id ?? 'test-format';
    const baseURL = route.url.replaceAll(/\{\w+\}/g,'fixture') || 'https://example.invalid/v1';
    const {db,store,binding} = storeFixture({providerId:route.id,modelId,baseURL});
    t.after(()=>db.close());
    const errors=[], calls=[];
    const {driver} = ownedDriver(store,binding,{currentSample:()=> 'Catalog probe', covers:x=>x, onHandoff:()=>{},onRunFailure:e=>errors.push(e)});
    const {protocol}=route;
    const google = protocol === 'google';
    const suffix = {chat:'/chat/completions',responses:'/responses',anthropic:'/messages',google:'/models/'+modelId+':streamGenerateContent?alt=sse'}[protocol];
    const header = preset.id === 'azure' ? 'api-key' : preset.id === 'cloudflare-ai-gateway' ? 'cf-aig-authorization'
      : google ? 'x-goog-api-key' : protocol === 'anthropic' ? 'x-api-key' : 'authorization';
    t.mock.method(globalThis,'fetch',async (url,init) => {
      calls.push({url:String(url),body:JSON.parse(init.body),headers:new Headers(init.headers)});
      const first = calls.length === 1;
      if (protocol==='chat') return response(first,'Finished.',modelId);
      const body = protocol==='responses' ? responsesStream(modelId,first,'record','local-call')
        : nativeStream(google,modelId,first?{}:undefined,'record','local-call');
      return new Response(body,{headers:{'content-type':'text/event-stream'}});
    });
    try {
      driver.start();
      await driver.trigger();
      assert.equal((await wait(driver)).status,'quiescent');
      assert.deepEqual(errors.map(e=>[e.code,e.validationReason]),[]);
      assert.equal(calls.length,2);
      for (const {url,headers,body} of calls) {
        assert.equal(url,baseURL+suffix);
        // No new tools in this journey, even Flash must keep the plain envelope.
        assert.doesNotMatch(JSON.stringify(body),/"(?:defer_loading|tool_addition|tool_removal|tool_reference)"/);
        if (!google) assert.equal(body.model,modelId);
        assert.deepEqual(['authorization','api-key','cf-aig-authorization','x-api-key','x-goog-api-key'].filter(k=>headers.has(k)),[header]);
        assert.equal(headers.get(header),(['authorization','cf-aig-authorization'].includes(header)?'Bearer ':'')+'controlled-fixture');
      }
      assert.ok(JSON.stringify(calls[1].body).includes('businessRecord'));
      assert.equal(store.listInteractionHistory(binding.agentId).length,2);
    } finally { await driver.closeAndDrain(); }
  });
}

test('managed skills: market → install → load → renew → uninstall with durable receipts and transient text', async t => {
  const {db,store,binding}=storeFixture();
  const root=await realpath(await mkdtemp(join(tmpdir(),'managed-skills-')));
  const revision='a'.repeat(40);
  const body='---\nname: review\ndescription: Review a plan\n---\n\nPRIVATE_PAGE_MARKER';
  const size=Buffer.byteLength(body);
  const sha=createHash('sha1').update('blob '+size+'\0').update(body).digest('hex');
  const market=createSkillMarket({repositories:[{owner:'fixture',repo:'samples',revision}],
    fetch: async url => {
      if (url==='https://api.github.com/repos/fixture/samples/git/trees/'+revision+'?recursive=1')
        return Response.json({sha:revision,truncated:false,tree:[{path:'skills/review/SKILL.md',type:'blob',mode:'100644',size,sha}]});
      if (url==='https://raw.githubusercontent.com/fixture/samples/'+revision+'/skills/review/SKILL.md') return new Response(body);
      throw new Error('unexpected market URL');
    }});
  const skills=createHostSkills(root,store,{market});
  const skillSource=skills.source(store.getAgent(binding.agentId),()=>{
    const {sessionId,continuation}=store.getSession(binding.agentId);
    return {sessionId,continuation:continuation==='followup_pending',isCurrent:()=>true};
  });
  const wires=[], errors=[];
  const {driver}=ownedDriver(store,binding,{skillSource,currentSample:()=> 'Office Home',onRunFailure:row=>errors.push(row)});
  t.after(async()=>{await driver.closeAndDrain();skills.close();db.close();await rm(root,{force:true,recursive:true});});
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    const wire=JSON.parse(init.body);
    const i=wires.push(wire);
    const call=(name,args)=>responseFrames([{role:'assistant',tool_calls:[{index:0,type:'function',id:'skill-'+i,
      function:{name,arguments:JSON.stringify(args)}}]}],'tool_calls');
    const receipt=n=>JSON.parse(wire.messages.find(m=>m.tool_call_id==='skill-'+n).content);
    switch (i) {
      case 1: return call('search_skills',{scope:'market',query:'review'});
      case 2: return call('install_skill',{candidate_ref:receipt(1).items[0].candidate_ref,duration_days:1,operation_key:'install'});
      case 3: return call('list_skills',{});
      case 4: return call('read_skill',{ref:receipt(3).items[0].ref});
      case 5: return call('renew_skill',{lease_id:receipt(2).lease_id,expected_revision:1,duration_days:7,operation_key:'renew'});
      case 6: return call('uninstall_skill',{lease_id:receipt(5).lease_id,expected_revision:2,operation_key:'remove'});
      case 7: return call('list_skills',{});
      default: return response(false,'Done');
    }
  });
  driver.start();
  await driver.trigger();
  assert.equal((await wait(driver)).status,'quiescent');
  const receipts=store.listInteractionHistory(binding.agentId).flatMap(h=>h.messages.filter(m=>m.role==='tool').map(m=>m.content[0].output.value));
  assert.deepEqual(errors,[],JSON.stringify(receipts));
  assert.equal(wires.length,8,JSON.stringify(receipts));
  assert.equal(receipts.length,7);
  assert.equal(receipts[6].total,0);
  assert.equal(Date.parse(receipts[4].expires_at)-Date.parse(receipts[1].expires_at),7*86400000);
  assert.doesNotMatch(JSON.stringify(receipts),/PRIVATE_PAGE_MARKER/);
  assert.deepEqual(wires.map(wire=>JSON.stringify(wire).includes('PRIVATE_PAGE_MARKER')),
    [false,false,false,false,true,false,false,false]);
});

test('a personal expiry between capture and transport prevents the stale request from leaving the Host',async t=>{
  const {db,store,binding}=storeFixture();
  const root=await realpath(await mkdtemp(join(tmpdir(),'skill-presend-')));
  let now=Date.now();
  const personal=createPersonalSkills(root,{now:()=>now});
  const skills=createHostSkills(root,store,{personal});
  const agent=store.getAgent(binding.agentId);
  const subject={...agent,sessionId:store.getSession(agent.agentId).sessionId,isCurrent:()=>true};
  const source=skills.source(agent,()=>subject);
  const actual=source.getContext.bind(source);
  const snapshots=[];
  source.getContext=async (...args)=>{
    const context=await actual(...args);
    snapshots.push(context.messages);
    if(snapshots.length===1) now+=86400000;
    return context;
  };
  const errors=[],wires=[];
  const {driver}=ownedDriver(store,binding,{skillSource:source,currentSample:()=> 'Office Home',onRunFailure:f=>errors.push(f)});
  t.after(async()=>{await driver.closeAndDrain();skills.close();db.close();await rm(root,{recursive:true,force:true});});
  const files={'SKILL.md':'# Reference'};
  await personal.install(subject,{candidate_ref:'candidate',duration_days:1,operation_key:'add'},async()=>({
    origin:'test',version:'v1',description:'expiring canary',slug:'canary',files,
    digest:createHash('sha256').update(JSON.stringify(Object.entries(files))).digest('hex'),
  }));
  t.mock.method(globalThis,'fetch',async(_url,init)=>{wires.push(init.body);return response(false,'OK');});
  driver.start();
  await driver.trigger();
  assert.equal((await wait(driver)).status,'quiescent');
  assert.match(JSON.stringify(snapshots[0]),/expiring canary/);
  assert.equal(wires.length,0);
  assert.equal(errors.length,1);
  assert.equal(store.getRunSettlement(agent.agentId,errors[0].runId).attempts[0].issue.code,'HOST_SKILL_CHANGED');
  await driver.trigger();
  assert.equal((await wait(driver)).status,'quiescent');
  assert.equal(wires.length,1);
  assert.doesNotMatch(wires[0],/expiring canary/);
});

test('pausing an in-flight OpenAI request with 255 history messages releases the driver and preserves pending attention for resume', {timeout:12000}, async t => {
  const modelId = 'gpt-5-mini';
  const {db,store,binding} = storeFixture({providerId:'openai',modelId,baseURL:'https://api.openai.com/v1'});
  t.after(()=>db.close());
  const {agentId} = binding;
  const send = ()=>store.acceptAttention(binding,{agentId,installationId:binding.installationId,
    incarnationId:binding.incarnationId,grantId:binding.grantId,requestId:createAttentionRequestId(binding.grantId)});
  for (let i=0;i<128;i++) {
    const attentionIds = i ? [send().attentionId] : [];
    const {requestId} = store.beginModelRequest({agentId,attentionIds});
    store.recordAcceptedResponse({requestId,finishReason:'stop',coveredAttentionIds:attentionIds,
      ...(i && {anchor:{role:'user',content:'Sample question '+i}}),
      parts:[{type:'text',text:'Sample answer '+i}]});
  }
  assert.equal(db.prepare('SELECT sum(json_array_length(messages)) FROM interactionUnits').pluck().get(),255);
  const member = send();
  const control = (action,revision)=>store.setControl({tenantId:'test-company',agentId,action,
    operationKey:action,expectedControlRevision:revision,reason:'Manual control'});
  const started = Promise.withResolvers();
  let calls=0;
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    if (++calls===1) {
      started.resolve();
      return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}));
    }
    return new Response(responsesStream(modelId,false),{headers:{'content-type':'text/event-stream'}});
  });
  const open = ()=>ownedDriver(store,binding,{currentSample:()=> 'Office Home',covers:x=>x});
  const {driver,grants,released} = open();
  driver.start();
  const work = driver.trigger();
  await started.promise;
  control('pause',1);
  const closed = await driver.closeAndDrain({timeoutMs:4000});
  await work;
  assert.equal(closed.status,'quiescent',closed.issue?.code);
  assert.deepEqual(released,grants);
  const interrupted = db.prepare("SELECT runId,status FROM modelRequests WHERE runId IS NOT NULL").get();
  assert.equal(interrupted.status,'interrupted');
  const settlement = store.getRunSettlement(agentId,interrupted.runId);
  assert.ok(settlement.omittedEvidence.some(item=>item.reason==='unproven_source_contribution' && item.count>=255));
  assert.equal(store.listEligibleAttention(agentId)[0].attentionId,member.attentionId);
  assert.equal(store.listPendingAttention(agentId)[0].attempts,0);
  control('resume',2);
  const {driver:resumed} = open();
  try {
    resumed.start();
    await resumed.trigger();
    assert.equal((await wait(resumed)).status,'quiescent');
    assert.deepEqual(store.listPendingAttention(agentId),[]);
    assert.equal(calls,2);
    assert.equal(store.getSession(agentId).publicationSeq,129);
  } finally { await resumed.closeAndDrain(); }
});

test('settlement retains more than 256 individually identified omissions', t => {
  const {db,store,binding:{agentId}} = storeFixture();
  t.after(()=>db.close());
  const omittedEvidence = Array.from({length:512},(_,i)=>({attentionId:'attention-'+i,reason:'coverage_unverified'}));
  const runId = 'long-run';
  store.recordRunSettlement({agentId,runId,permitId:'permit',kind:'denied-or-cancelled',omittedEvidence});
  assert.deepEqual(store.getRunSettlement(agentId,runId).omittedEvidence,omittedEvidence);
});

test('OpenAI history pressure compacts only past completed turns and preserves the live tool loop', async t=>{
  const modelId='gpt-5-mini';
  const {db,store,binding}=storeFixture({providerId:'openai',modelId,baseURL:'https://api.openai.com/v1'});
  t.after(()=>db.close());
  const wires=[];
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    const index=wires.push(JSON.parse(init.body));
    const reasoning={type:'reasoning',id:'rs_'+index,encrypted_content:'x'.repeat(160000),summary:[]};
    return new Response(responsesStream(modelId,index%2===1,'record','call-'+index,{reasoning}),
      {headers:{'content-type':'text/event-stream'}});
  });
  const {driver}=ownedDriver(store,binding,{currentSample:()=> 'Current Office snapshot',covers:x=>x});
  t.after(()=>driver.closeAndDrain());
  driver.start();
  for(let i=0;i<2;i++) {
    await driver.trigger();
    assert.equal((await wait(driver)).status,'quiescent');
  }
  assert.equal(wires.length,4);
  const ids = wire=>wire.input.filter(item=>item.type==='reasoning').map(item=>item.id);
  assert.deepEqual(ids(wires[1]),['rs_1']);
  assert.deepEqual(ids(wires[3]),['rs_3']);
  assert.ok(JSON.stringify(wires[3]).includes('Done'));
  assert.deepEqual(wires[3].input.filter(item=>item.call_id).map(item=>[item.type,item.call_id]),[
    ['function_call','call-1'],['function_call_output','call-1'],
    ['function_call','call-3'],['function_call_output','call-3']]);
  for(const item of wires[3].input.filter(i=>i.type==='function_call_output'))
    assert.equal(JSON.parse(item.output).businessRecord,'r-1');
  const original=store.listInteractionHistory(binding.agentId);
  assert.equal(original.length,4);
  assert.equal(original[0].messages[0].content[0].providerOptions.openai.reasoningEncryptedContent.length,160000);
});

test('history compaction reads across storage pages until the input budget or active tail', async t=>{
  const {db,store,binding:{agentId},binding}=storeFixture();
  t.after(()=>db.close());
  for (let i=0;i<300;i++) {
    const {requestId}=store.beginModelRequest({agentId});
    store.recordAcceptedResponse({requestId,finishReason:'stop',parts:[{type:'text',text:'item-'+i}]});
  }
  const {driver}=ownedDriver(store,binding,{currentSample:()=> 'Current Office snapshot',
    inputBudget:()=>({contextWindow:10500,maxOutputTokens:500})});
  t.after(()=>driver.closeAndDrain());
  const wires=[];
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    wires.push(JSON.parse(init.body));
    return response(false,wires.length===1?'Earlier items summarized.':'Done.');
  });
  driver.start();
  await driver.trigger();
  assert.equal((await wait(driver)).status,'quiescent');
  assert.equal(wires.length,2);
  assert.ok(JSON.stringify(wires[0]).includes('item-298'));
  assert.ok(!JSON.stringify(wires[0]).includes('item-299'));
  assert.ok(JSON.stringify(wires[1]).includes('item-299'));
  assert.equal(store.getActiveCheckpoint(agentId).coveredThroughSeq,299);
});

function seedHistory(store,agentId,entries) {
  for (const text of entries) {
    const {requestId}=store.beginModelRequest({agentId});
    store.recordAcceptedResponse({requestId,finishReason:'stop',parts:[{type:'text',text}]});
  }
}

for (const providerId of ['deepseek','openai','anthropic','google']) {
  test('catalog capacity triggers a single managed summary before sending '+providerId, async t=>{
    const {models,url,protocol}=catalogRoute(providerId);
    const model=models.toSorted((a,b)=>a.contextWindow-b.contextWindow)[0];
    const modelId=model.id;
    const {db,store,binding}=storeFixture({providerId,modelId,baseURL:url});
    t.after(()=>db.close());
    const reserve=Math.min(model.maxTokens,Math.floor(model.contextWindow/2));
    const size=model.contextWindow-reserve;
    seedHistory(store,binding.agentId,[...Array(Math.ceil(size/90000)).fill('Prior task '+ 'x'.repeat(90000)),'Current plan']);
    const wires=[],errors=[];
    const {driver,grants}=ownedDriver(store,binding,{currentSample:()=> 'Live Office',onRunFailure:e=>errors.push(e)});
    t.after(()=>driver.closeAndDrain());
    t.mock.method(globalThis,'fetch',async(_url,init)=>{
      wires.push(JSON.parse(init.body));
      if(protocol==='chat') return response(false,'Earlier findings',modelId);
      const data=protocol==='responses'?responsesStream(modelId,false):nativeStream(protocol==='google',modelId);
      return new Response(data,{headers:{'content-type':'text/event-stream'}});
    });
    driver.start();await driver.trigger();await wait(driver);
    assert.deepEqual(errors,[]);
    assert.equal(grants.length,1);
    assert.equal(wires.length,2);
    const [summary,next]=wires;
    assert.equal(summary.tools?.length??0,0);
    assert.doesNotMatch(JSON.stringify(summary),/Live Office|Current plan/);
    assert.match(JSON.stringify(summary),/Prior task/);
    assert.match(JSON.stringify(next),/Current plan/);
    assert.match(JSON.stringify(next),/Live Office/);
    assert.equal(next.max_tokens??next.max_output_tokens??next.max_completion_tokens??next.generationConfig.maxOutputTokens,reserve);
    assert.ok(store.getActiveCheckpoint(binding.agentId));
  });
}

test('tool rounds compact with repeated IDs, one intact live pair and no re-execution',async t=>{
  const {db,store,binding,storeAt}=storeFixture();t.after(()=>db.close());
  const {agentId}=binding;
  const wires=[],errors=[];
  let phase='tools';
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    const wire=JSON.parse(init.body);wires.push(wire);
    if (phase==='tools' && wires.length<=5) return response(true);
    if (phase==='tools') return new Response(JSON.stringify({error:{code:'context_length_exceeded',message:'Maximum context length exceeded'}}),
      {status:400,headers:{'content-type':'application/json'}});
    return response(false,'Preserved results');
  });
  const options={currentSample:()=> 'Current work',onRunFailure:e=>errors.push(e)};
  const {driver}=ownedDriver(store,binding,options);
  driver.start();await driver.trigger();await wait(driver);await driver.closeAndDrain();
  assert.equal(db.prepare('SELECT count(*) FROM operations').pluck().get(),5);
  assert.equal(store.getActiveCheckpoint(agentId),null);
  assert.ok(errors.length);
  assert.match(JSON.stringify(wires.at(-1)),/Recorded result of record/);
  phase='resume';
  const reopened=storeAt(2);
  const resumed=ownedDriver(reopened,binding,{...options,inputBudget:()=>({contextWindow:14000,maxOutputTokens:1000})}).driver;
  t.after(()=>resumed.closeAndDrain());
  const count=wires.length;
  resumed.start();await resumed.trigger();await wait(resumed);
  assert.equal(wires.length,count+2);
  assert.equal(reopened.getActiveCheckpoint(agentId).coveredThroughSeq,4);
  assert.equal(wires.at(-1).messages.filter(m=>m.role==='tool').length,1);
  assert.equal(wires.at(-1).messages.filter(m=>m.tool_calls).length,1);
  assert.equal(store.listInteractionHistory(agentId)[0].messages.at(-1).content[0].output.value.payload.length,6144);
  assert.equal(db.prepare('SELECT count(*) FROM operations').pluck().get(),5);
});

test('pause during summary keeps original session and pending demand for restart', {timeout:10000},async t=>{
  const {db,store,binding,storeAt}=storeFixture();
  t.after(()=>db.close());
  const {agentId}=binding;
  seedHistory(store,agentId,['Original task '+'x'.repeat(15000),'Latest work']);
  const member=store.acceptAttention(binding,{agentId,installationId:binding.installationId,
    incarnationId:binding.incarnationId,grantId:binding.grantId,requestId:createAttentionRequestId(binding.grantId)});
  const session=store.getSession(agentId);
  const options={currentSample:()=> 'Live Office',covers:x=>x,inputBudget:()=>({contextWindow:13000,maxOutputTokens:1000})};
  const started=Promise.withResolvers(), wires=[];
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    wires.push(JSON.parse(init.body));
    if(wires.length===1) {
      started.resolve();
      return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}));
    }
    return response(false,'Work preserved');
  });
  const {driver,released,grants}=ownedDriver(store,binding,options);
  driver.start();const original=driver.trigger();await started.promise;
  assert.equal(wires[0].tools?.length??0,0);
  const control={tenantId:'test-company',agentId,reason:'Manual control'};
  store.setControl({...control,action:'pause',operationKey:'pause',expectedControlRevision:1});
  await driver.closeAndDrain();await original;
  assert.deepEqual(grants,released);
  assert.equal(store.getActiveCheckpoint(agentId),null);
  assert.equal(store.listPendingAttention(agentId)[0].attempts,0);
  const next=storeAt(2);
  next.setControl({...control,action:'resume',operationKey:'resume',expectedControlRevision:2});
  const resumed=ownedDriver(next,binding,options).driver;
  t.after(()=>resumed.closeAndDrain());
  resumed.start();await resumed.trigger();await wait(resumed);
  assert.equal(next.getSession(agentId).sessionId,session.sessionId);
  assert.equal(next.getActiveCheckpoint(agentId).coveredThroughSeq,1);
  assert.equal(wires.length,3);
  assert.doesNotMatch(JSON.stringify(wires[1]),new RegExp(member.requestId));
  assert.match(JSON.stringify(wires[2]),/Latest work/);
  assert.deepEqual(next.listPendingAttention(agentId),[]);
});

test('in-loop tool pressure converges before the next send without losing tool identities',async t=>{
  const {db,store,binding}=storeFixture();t.after(()=>db.close());
  const errors=[],wires=[];
  const {driver,grants}=ownedDriver(store,binding,{currentSample:()=> 'Work in progress',
    inputBudget:()=>({contextWindow:15000,maxOutputTokens:1000}),onRunFailure:e=>errors.push(e)});
  t.after(()=>driver.closeAndDrain());
  let rounds=0;
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    const wire=JSON.parse(init.body);wires.push(wire);
    if(!wire.tools?.length) return response(false,'Recorded earlier results');
    return response(++rounds<=10,'Complete');
  });
  driver.start();await driver.trigger();await wait(driver);
  assert.deepEqual(errors,[]);
  assert.equal(rounds,11);
  assert.equal(grants.length,11);
  assert.ok(store.getActiveCheckpoint(binding.agentId));
  assert.equal(db.prepare('SELECT count(*) FROM operations').pluck().get(),10);
  for (const wire of wires.filter(w=>w.tools?.length).slice(1)) {
    const ids=wire.messages.flatMap(m=>m.tool_calls?.map(c=>c.id)??[]);
    assert.ok(ids.length);
    assert.deepEqual(wire.messages.filter(m=>m.role==='tool').map(m=>m.tool_call_id),ids);
  }
});

for (const providerId of ['deepseek','openai','anthropic','google']) {
  test('matched '+providerId+' usage avoids a byte-only summary after reopening the session', async t=>{
    const {models,url,protocol}=catalogRoute(providerId);
    const model=models.toSorted((a,b)=>a.contextWindow-b.contextWindow)[0];
    const modelId=model.id;
    const {db,store,storeAt,binding}=storeFixture({providerId,modelId,baseURL:url});
    t.after(()=>db.close());
    const limit=model.contextWindow-Math.min(model.maxTokens,Math.floor(model.contextWindow/2));
    seedHistory(store,binding.agentId,['Old findings '+'study '.repeat(620),'Decision']);
    const wires=[], errors=[];
    t.mock.method(globalThis,'fetch',async(_url,init)=>{
      wires.push(JSON.parse(init.body));
      let body;
      if (protocol==='chat') {
        const usage={prompt_tokens:2100,completion_tokens:4,total_tokens:2104};
        const frame={id:'test-response',object:'chat.completion.chunk',model:modelId,choices:[],usage};
        body=(await response(false,'Saved',modelId).text()).replace('data: [DONE]','data: '+JSON.stringify(frame)+'\n\ndata: [DONE]');
      } else body=protocol==='responses'?responsesStream(modelId,false):nativeStream(protocol==='google',modelId);
      return new Response(body,{headers:{'content-type':'text/event-stream'}});
    });
    async function run(current,text) {
      const {driver}=ownedDriver(current,binding,{currentSample:()=>text,onRunFailure:e=>errors.push(e)});
      driver.start();
      try {await driver.trigger();assert.equal((await wait(driver)).status,'quiescent');}
      finally {await driver.closeAndDrain();}
      assert.deepEqual(errors,[]);
    }
    await run(store,'First view');
    assert.equal(wires.length,1);
    const entry=db.prepare("SELECT body FROM runSettlements").get();
    const attempt=JSON.parse(entry.body).attempts[0];
    assert.ok(attempt.usage?.inputTokens>0);
    assert.deepEqual(Object.keys(attempt.inputMeasurement).sort(),['estimated','headerDigest']);
    const reopened=storeAt(2);
    await run(reopened,'Updated view '+ 'word '.repeat(Math.ceil(limit/5)));
    assert.equal(wires.length,2);
    assert.ok(Buffer.byteLength(JSON.stringify(wires[1]))>limit);
    assert.match(JSON.stringify(wires[1]),/Old findings/);
    assert.match(JSON.stringify(wires[1]),/Updated view/);
    assert.equal(reopened.getActiveCheckpoint(binding.agentId),null);
  });
}

test('high measured usage compacts before the next send even below the byte threshold', async t=>{
  const {models,url}=catalogRoute('openai');
  const model=models.find(m=>m.id==='gpt-4o');
  const limit=model.contextWindow-model.maxTokens;
  const {db,store,binding}=storeFixture({providerId:'openai',modelId:model.id,baseURL:url});
  t.after(()=>db.close());
  seedHistory(store,binding.agentId,['Old evidence '+ 'A'.repeat(Math.floor(limit*.82)), 'Recent action']);
  let view='Office';
  const wires=[], errors=[];
  const {driver}=ownedDriver(store,binding,{currentSample:()=>view,onRunFailure:e=>errors.push(e)});
  t.after(()=>driver.closeAndDrain());
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    const index=wires.push(JSON.parse(init.body));
    const data=responsesStream(model.id,false);
    const tokens=Math.floor(limit*.96);
    const reported=data.replace('"input_tokens":8','"input_tokens":'+tokens)
      .replace('"total_tokens":13','"total_tokens":'+(tokens+5));
    return new Response(index===1?reported:data,{headers:{'content-type':'text/event-stream'}});
  });
  driver.start();
  await driver.trigger();await wait(driver);
  assert.equal(wires.length,1);
  assert.ok(Buffer.byteLength(JSON.stringify(wires[0]))<limit*.92);
  view='Office updated';
  await driver.trigger();await wait(driver);
  assert.deepEqual(errors,[]);
  assert.equal(wires.length,3);
  assert.equal(wires[1].tools?.length??0,0);
  assert.match(JSON.stringify(wires[1]),/Old evidence/);
  assert.match(JSON.stringify(wires[2]),/Office updated/);
  assert.ok(store.getActiveCheckpoint(binding.agentId));
});

test('lower reported usage keeps Chinese history when the full heuristic alone would compact', async t=>{
  const modelId='gpt-4o', {url,models}=catalogRoute('openai');
  const model=models.find(item=>item.id===modelId);
  const limit=model.contextWindow-model.maxTokens;
  const {db,store,binding}=storeFixture({providerId:'openai',modelId,baseURL:url});
  t.after(()=>db.close());
  seedHistory(store,binding.agentId,['原始结论'+'订单已核验。'.repeat(5000),'近期安排']);
  let view='开始';
  const wires=[],errors=[];
  const {driver}=ownedDriver(store,binding,{currentSample:()=>view,onRunFailure:e=>errors.push(e)});
  t.after(()=>driver.closeAndDrain());
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    wires.push(JSON.parse(init.body));
    const data=responsesStream(modelId,false).replace('"input_tokens":8','"input_tokens":26000')
      .replace('"total_tokens":13','"total_tokens":26005');
    return new Response(data,{headers:{'content-type':'text/event-stream'}});
  });
  driver.start();await driver.trigger();await wait(driver);
  assert.equal(wires.length,1);
  view='新增事项'+'检查下一批。'.repeat(7500);
  await driver.trigger();await wait(driver);
  assert.deepEqual(errors,[]);
  assert.equal(wires.length,2);
  const {measureConversation}=await import('../src/agent/context-meter.mjs');
  const [before,after]=wires.map(w=>measureConversation(w).estimated);
  assert.ok(after>limit && 26000+after-before<limit*.95);
  assert.match(JSON.stringify(wires[1]),/原始结论/);
  assert.match(JSON.stringify(wires[1]),/新增事项/);
  assert.equal(store.getActiveCheckpoint(binding.agentId),null);
});

for (const [providerId,modelId,level,read,expected,reasoningEfforts] of [
  ['compatible','private-1','max',w=>w.reasoning_effort,'ultra',{off:null,low:'small',max:'ultra'}],
  ['compatible:responses','private-2','max',w=>w.reasoning?.effort,'ultra',{off:null,max:'ultra'}],
  ['azure','gpt-5.4','high',w=>w.reasoning?.effort,'high'],
  ['google-vertex','gemini-3-flash-preview','high',w=>w.generationConfig?.thinkingConfig?.thinkingLevel,'HIGH'],
  ['openrouter','~anthropic/claude-fable-latest','high',w=>w.reasoning?.effort,'high'],
  ['mistral','deepseek-v4-1-flash-1017','high',w=>w.reasoning_effort,'high'],
  ['amazon-bedrock','amazon.nova-2-lite-v1:0','high',w=>w.reasoning_effort,'high'],
  ['kimi-coding','k3','high',w=>w.reasoning_effort,'high'],
  ['zai','glm-4.7','high',w=>w.thinking,{type:'enabled',clear_thinking:false}],
  ['qwen-token-plan','deepseek-v4-flash-0731','high',w=>[w.enable_thinking,w.reasoning_effort],[true,'high']],
  ['xai','grok-4.3','high',w=>w.reasoning?.effort,'high'],
  ['deepseek-official','deepseek-flash','max',w=>[w.thinking,w.output_config?.effort],[{type:'enabled'},'max']],
  ['deepseek-official','deepseek-v4-pro','low',w=>[w.thinking,w.output_config?.effort],[{type:'enabled'},'low']],
  ['deepseek','deepseek-flash','max',w=>[w.thinking,w.reasoning_effort],[{type:'enabled'},'max']],
  ['openai','gpt-5-mini','low',w=>w.reasoning?.effort,'low'],
  ['anthropic','claude-opus-4-7','high',w=>w.output_config?.effort,'high'],
  ['google','gemma-4-26b-a4b-it','high',w=>w.generationConfig?.thinkingConfig?.thinkingLevel,'HIGH'],
  ['anthropic','claude-opus-4-6','high',w=>[w.thinking,w.output_config?.effort],[{type:'adaptive',display:'summarized'},'high']],
  ['anthropic','claude-haiku-4-5','medium',w=>w.thinking,{type:'enabled',budget_tokens:8192,display:'summarized'}],
  ['google','gemini-3.1-pro-preview','high',w=>w.generationConfig?.thinkingConfig,{includeThoughts:true,thinkingLevel:'HIGH'}],
  ['google','gemini-2.5-pro','low',w=>w.generationConfig?.thinkingConfig,{includeThoughts:true,thinkingBudget:2048}],
]) test('composer effort persists and reaches managed wire: '+providerId+'/'+modelId,async t=>{
  const {url,protocol}=catalogRoute(providerId);
  const baseURL=url.replaceAll(/\{\w+\}/g,'fixture')||'https://gateway.invalid/v1';
  const {db,store,binding,storeAt}=storeFixture({providerId,modelId,baseURL,...(reasoningEfforts&&{reasoningEfforts})});
  t.after(()=>db.close());
  const {agentId}=binding;
  const select=(repo,reasoningEffort,revision)=>repo.stageModelSwitch({tenantId:'test-company',agentId,employeeId:'employee',
    operationKey:'select-'+reasoningEffort,expectedControlRevision:1,expectedSwitchRevision:revision,
    currentProfileId:'test-profile',currentProfileRevision:1,modelProfileId:'test-profile',expectedProfileRevision:1,reasoningEffort});
  assert.throws(()=>select(store,'unsupported',0));
  select(store,level,0);
  assert.throws(()=>select(store,'default',0));
  const restored=storeAt(2);
  assert.equal(restored.modelSwitchState('test-company',agentId).currentEffort,level);
  const wires=[],errors=[];
  let view='before';
  const {driver}=ownedDriver(restored,binding,{currentSample:()=>view,onRunFailure:e=>errors.push(e)});
  t.after(()=>driver.closeAndDrain());
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    wires.push(JSON.parse(init.body));
    if(wires.length===1) select(restored,'default',1);
    if(protocol==='chat') return response(false,'Done',modelId);
    const raw=protocol==='responses'?responsesStream(modelId,false):nativeStream(protocol==='google',modelId);
    return new Response(raw,{headers:{'content-type':'text/event-stream'}});
  });
  driver.start();await driver.trigger();await wait(driver);
  view='after';await driver.trigger();await wait(driver);
  assert.deepEqual(errors,[]);
  assert.equal(wires.length,2);
  assert.deepEqual(read(wires[0]),expected);
  assert.notDeepEqual(read(wires[1]),expected);
  if(providerId==='deepseek-official') {
    assert.deepEqual(read(wires[1]),[{type:'enabled'},'high']);
    assert.equal(wires[0].reasoning_effort,undefined);
  }
  if(providerId==='deepseek') assert.deepEqual(read(wires[1]),[{type:'disabled'},undefined]);
  assert.equal(restored.modelSwitchState('test-company',agentId).currentEffort,undefined);
});

for(const signed of [true,false]) test('Anthropic thinking blocks require a bound signature before tool dispatch: '+signed,async t=>{
  const modelId='claude-opus-4-6';
  const {db,store,binding}=storeFixture({providerId:'anthropic',modelId,baseURL:catalogRoute('anthropic').url});
  t.after(()=>db.close());
  store.stageModelSwitch({tenantId:'test-company',agentId:binding.agentId,employeeId:'employee',
    operationKey:'select',expectedControlRevision:1,expectedSwitchRevision:0,currentProfileId:'test-profile',
    currentProfileRevision:1,modelProfileId:'test-profile',expectedProfileRevision:1,reasoningEffort:'high'});
  const wires=[],errors=[];
  const {driver}=ownedDriver(store,binding,{currentSample:()=> 'Office',onRunFailure:e=>errors.push(e)});
  t.after(()=>driver.closeAndDrain());
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    wires.push(JSON.parse(init.body));
    const raw=nativeStream(false,modelId,wires.length===1?{}:undefined,'record','signed-call');
    const frames=raw.trim().split('\n\n').map(s=>JSON.parse(s.split('data: ')[1]));
    if(wires.length===1) {
      for(const f of frames)if(f.index===0)f.index=1;
      frames.splice(1,0,{type:'content_block_start',index:0,content_block:{type:'thinking',thinking:''}},
        {type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'synthetic'}},
        ...(signed?[{type:'content_block_delta',index:0,delta:{type:'signature_delta',signature:'fixture-signature'}}]:[]),
        {type:'content_block_stop',index:0});
    }
    return new Response(frames.map(f=>'event: '+f.type+'\ndata: '+JSON.stringify(f)+'\n\n').join(''),
      {headers:{'content-type':'text/event-stream'}});
  });
  driver.start();await driver.trigger();await wait(driver);
  if(!signed){
    assert.ok(errors.length);
    assert.equal(wires.length,1);
    assert.equal(db.prepare('SELECT count(*) FROM operations').pluck().get(),0);
  }else{
    assert.deepEqual(errors,[]);
    assert.equal(wires.length,2);
    assert.match(JSON.stringify(wires[1]),/fixture-signature/);
  }
});

// Full catalog verification is opt-in because it creates an isolated SQLite
// Host per model and executes thousands of real encoders. No network transport.
if(process.env.AOTUI_VERIFY_REASONING_CATALOG==='1') test('all reasoning selections reach their managed wire',async t=>{
  const {reasoningChoice,reasoningLevels}=await import('../src/model/reasoning.mjs');
  let modelId,protocol,wire,models=0,attempts=0;
  const failures=[];
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    wire=JSON.parse(init.body);
    if(protocol==='chat')return response(false,'Done',modelId);
    const raw=protocol==='responses'?responsesStream(modelId,false):nativeStream(protocol==='google',modelId);
    return new Response(raw,{headers:{'content-type':'text/event-stream'}});
  });
  for(const provider of providerDirectory(['anthropic','google'])) for(const route of provider.routes) {
    protocol=route.protocol;
    const baseURL=route.url.replaceAll(/\{\w+\}/g,'fixture');
    for(const model of catalogRoute(route.id).models) {
      if(!model.reasoning)continue;
      modelId=model.id;
      const profile={providerId:route.id,modelId,baseURL};
      const levels=reasoningLevels(profile);
      assert.ok(levels.length);
      // The full Office fixture cannot fit Grok Voice's 4K window. Check
      // admission separately before exercising its encoder with a mock budget.
      const tiny=route.id==='vercel-ai-gateway' && modelId==='spacexai/grok-voice-3.0';
      if(tiny){
        const {db,store,binding}=storeFixture(profile);
        const errors=[];
        const {driver}=ownedDriver(store,binding,{currentSample:()=> 'probe',onRunFailure:e=>errors.push(e)});
        try {
          wire=undefined;
          driver.start();await driver.trigger();await wait(driver);
          assert.equal(errors[0]?.issue.code,'HOST_BUDGET_BLOCKED');
          assert.equal(wire,undefined);
        } finally {await driver.closeAndDrain();db.close();}
      }
      const {db,store,binding}=storeFixture(profile);
      const errors=[];
      const {driver}=ownedDriver(store,binding,{
        inputBudget:tiny?()=>({contextWindow:16384,maxOutputTokens:model.maxTokens}):undefined,
        currentSample:()=> 'probe '+attempts,onRunFailure:e=>errors.push(e)});
      try {
        models++;driver.start();
        for(const [revision,level] of ['default',...levels].entries()){
          wire=undefined;
          store.stageModelSwitch({tenantId:'test-company',agentId:binding.agentId,employeeId:'employee',
            operationKey:'choose-'+revision,expectedControlRevision:1,expectedSwitchRevision:revision,
            currentProfileId:'test-profile',currentProfileRevision:1,modelProfileId:'test-profile',expectedProfileRevision:1,
            reasoningEffort:level});
          attempts++;await driver.trigger();await wait(driver);
          assert.deepEqual(errors,[]);
          assert.ok(wire,level);
          for(const [key,value] of Object.entries(reasoningChoice(profile,level)))
            assert.deepEqual((key==='thinkingConfig'?wire.generationConfig:wire)[key],value,level);
        }
      }catch(error){failures.push([route.id,modelId,error.message.slice(0,220)]);}
      finally{await driver.closeAndDrain();db.close();}
    }
    t.diagnostic(route.id+' '+models+' models '+attempts+' selections '+failures.length+' failures');
  }
  assert.deepEqual(failures,[]);
});

for(const mode of ['preflight','overflow','summary failure']) test('switch compaction uses the last answer and same permit: '+mode,async t=>{
  const {db,store,binding}=storeFixture({providerId:'deepseek',modelId:'deepseek-flash',baseURL:'https://api.deepseek.com'});
  t.after(()=>db.close());
  const {agentId,tenantId}=binding;
  for (const text of ['FIRST RESULT '+'x'.repeat(17500),'LATEST RESULT']) {
    const q=store.beginModelRequest({agentId});
    store.recordAcceptedResponse({requestId:q.requestId,finishReason:'stop',parts:[{type:'text',text}]});
  }
  const member=store.acceptAttention(binding,{agentId,installationId:binding.installationId,
    incarnationId:binding.incarnationId,grantId:binding.grantId,requestId:createAttentionRequestId(binding.grantId)});
  const target=store.putModelProfile({operationKey:'next',profileId:'next',providerId:'openai',
    baseURL:'https://api.openai.com/v1',modelId:'gpt-6-luna',credentialRef:'fixture:target'});
  store.stageModelSwitch({tenantId,agentId,employeeId:'employee',operationKey:'select-next',
    expectedControlRevision:1,expectedSwitchRevision:0,currentProfileId:'test-profile',currentProfileRevision:1,
    modelProfileId:'next',expectedProfileRevision:1},()=> 'fixture-digest');
  const errors=[],wires=[],handed=[];
  const {driver,grants}=ownedDriver(store,binding,{switchTo:target,covers:x=>x,currentSample:()=> 'CURRENT WORK',
    onHandoff:event=>handed.push(event),onRunFailure:e=>errors.push(e),
    inputBudget:()=>({contextWindow:mode==='overflow'?50000:11000,maxOutputTokens:1024})});
  t.after(()=>driver.closeAndDrain());
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const body=JSON.parse(init.body);
    wires.push(body.model);
    if(body.model==='deepseek-flash'){
      assert.equal(new Headers(init.headers).get('authorization'),'Bearer source-only');
      assert.match(init.body,/FIRST RESULT/);
      assert.doesNotMatch(init.body,/LATEST RESULT|CURRENT WORK/);
      if(mode==='summary failure')return new Response('Unavailable',{status:403});
      return response(false,'EARLIER SUMMARY',body.model);
    }
    if(mode==='overflow' && wires.length===1) return new Response(JSON.stringify({error:{code:'context_length_exceeded',
      message:'Maximum context length exceeded'}}),{status:400,headers:{'content-type':'application/json'}});
    assert.match(init.body,/EARLIER SUMMARY/);
    assert.match(init.body,/LATEST RESULT/);
    assert.match(init.body,/CURRENT WORK/);
    return new Response(responsesStream(body.model,false),{headers:{'content-type':'text/event-stream'}});
  });
  driver.start();await driver.trigger();await wait(driver);
  assert.equal(grants.length,1);
  if(mode==='summary failure'){
    assert.equal(store.getAgent(agentId).modelProfileId,'test-profile');
    assert.equal(store.getActiveCheckpoint(agentId),null);
    assert.equal(store.listPendingAttention(agentId)[0].attentionId,member.attentionId);
    assert.deepEqual(wires,['deepseek-flash']);
    assert.ok(errors.length);
    return;
  }
  assert.deepEqual(errors,[],JSON.stringify(wires));
  assert.deepEqual(wires,[...(mode==='overflow'?['gpt-6-luna']:[]),'deepseek-flash','gpt-6-luna']);
  assert.equal(store.getAgent(agentId).modelProfileId,'next');
  assert.equal(db.prepare("SELECT modelProfileId FROM modelRequests WHERE purpose='compaction'").pluck().get(),'test-profile');
  assert.equal(store.getActiveCheckpoint(agentId).coveredThroughSeq,1);
  assert.equal(handed.length,1);
});

for(const [providerId,modelId] of [['openai','gpt-6-luna'],['anthropic','claude-opus-4-6'],['google','gemini-3.1-pro-preview']])
test('portable tool history remains paired without executing it again on '+providerId, async t=>{
  const {db,store,binding}=storeFixture();
  t.after(()=>db.close());
  const {agentId,tenantId}=binding;
  const errors=[],wires=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    wires.push(JSON.parse(init.body));
    if(wires.length<=2)return response(wires.length===1,'ORIGINAL ANSWER');
    const data=providerId==='openai'?responsesStream(modelId,false):nativeStream(providerId==='google',modelId);
    return new Response(data,{headers:{'content-type':'text/event-stream'}});
  });
  const options={currentSample:()=> 'Current work',covers:x=>x,onRunFailure:e=>errors.push(e)};
  const {driver}=ownedDriver(store,binding,options);
  driver.start();await driver.trigger();await wait(driver);await driver.closeAndDrain();
  const target=store.putModelProfile({operationKey:'next',profileId:'next',providerId,
    baseURL:catalogRoute(providerId).url,modelId,credentialRef:'fixture:target'});
  store.stageModelSwitch({tenantId,agentId,employeeId:'employee',operationKey:'select-next',
    expectedControlRevision:1,expectedSwitchRevision:0,currentProfileId:'test-profile',currentProfileRevision:1,
    modelProfileId:'next',expectedProfileRevision:1},()=> 'fixture-digest');
  store.acceptAttention(binding,{agentId,installationId:binding.installationId,incarnationId:binding.incarnationId,
    grantId:binding.grantId,requestId:createAttentionRequestId(binding.grantId)});
  const next=ownedDriver(store,binding,{...options,switchTo:target}).driver;
  t.after(()=>next.closeAndDrain());
  next.start();await next.trigger();await wait(next);
  assert.deepEqual(errors,[]);
  assert.equal(wires.length,3);
  const history=JSON.stringify(wires[2].input??wires[2].contents??wires[2].messages);
  assert.match(history,/ORIGINAL ANSWER/);
  assert.match(history,/r-1/);
  assert.match(history,/function_call_output|functionResponse|tool_result/);
  assert.match(history,/function_call"|functionCall|tool_use"/);
  assert.equal(db.prepare('SELECT count(*) FROM operations').pluck().get(),1);
});

for(const mode of ['text','mixed','long','blank','tool','truncated','not smaller','reasoning only']) test('Responses summary projection: '+mode,async t=>{
  const modelId='gpt-6-luna';
  const {db,store,binding}=storeFixture({providerId:'openai',modelId,baseURL:catalogRoute('openai').url});
  t.after(()=>db.close());
  const {agentId}=binding;
  seedHistory(store,agentId,['EARLY '+'x'.repeat(86000),'LATEST']);
  const errors=[],wires=[];
  const {driver}=ownedDriver(store,binding,{currentSample:()=> 'CURRENT',onRunFailure:e=>errors.push(e),
    inputBudget:()=>({contextWindow:60000,maxOutputTokens:10000})});
  t.after(()=>driver.closeAndDrain());
  const text=mode==='not smaller'?'x'.repeat(87000):mode==='long'?'x'.repeat(33000):mode==='blank'?' ':'Delivered summary';
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    wires.push(JSON.parse(init.body));
    const summary=wires.length===1;
    const reasoning=summary && mode!=='text'?{type:'reasoning',id:'rs_private',encrypted_content:'hidden-encrypted',summary:[]}:undefined;
    let data=responsesStream(modelId,summary&&mode==='tool','record','call_untrusted',{reasoning});
    if(summary)data=data.replaceAll('Done',text);
    if(summary&&mode==='reasoning only')data=data.split('\n\n').filter(line=>!line.includes('msg_2')).join('\n\n');
    if(summary&&mode==='truncated')data=data.slice(0,data.indexOf('data: {"type":"response.completed"'));
    return new Response(data,{headers:{'content-type':'text/event-stream'}});
  });
  driver.start();await driver.trigger();await wait(driver);
  const checkpoint=store.getActiveCheckpoint(agentId);
  assert.equal(db.prepare('SELECT count(*) FROM operations').pluck().get(),0);
  assert.doesNotMatch(JSON.stringify([checkpoint,wires,db.prepare("SELECT parts FROM modelRequests WHERE purpose='compaction'").all()]),/hidden-encrypted|rs_private/);
  if(['blank','tool','truncated','not smaller','reasoning only'].includes(mode)){
    assert.equal(errors[0]?.issue.code,mode==='not smaller'?'E_SUMMARY_NOT_SMALLER':'E_SUMMARY_OUTPUT');
    assert.equal(checkpoint,null);
    assert.equal(wires.length,1);
    assert.equal(errors.length,1);
    return;
  }
  assert.deepEqual(errors,[]);
  assert.equal(wires.length,2);
  assert.ok(checkpoint.messages.at(-1).content.endsWith(text));
  assert.match(JSON.stringify(wires[1]),/LATEST/);
  assert.ok(JSON.stringify(wires[1]).includes(text));
  assert.doesNotMatch(JSON.stringify(wires[1]),/EARLY/);
});

test('Luna mixed summary resumes the pending tool follow-up and does not replay the operation',async t=>{
  const modelId='gpt-6-luna', profile={providerId:'openai',modelId,baseURL:catalogRoute('openai').url};
  const {db,store,binding}=storeFixture(profile);
  t.after(()=>db.close());
  const {agentId}=binding;
  seedHistory(store,agentId,['EARLY DECISIONS '+'x'.repeat(22000),'Latest instruction']);
  const errors=[],wires=[],states=[];
  const {driver}=ownedDriver(store,binding,{currentSample:()=> 'Office',onRunFailure:e=>errors.push(e)});
  t.after(()=>driver.closeAndDrain());
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const step=wires.push(JSON.parse(init.body));
    states.push(store.getSession(agentId).continuation);
    if(step===2)return new Response(JSON.stringify({error:{code:'context_length_exceeded',message:'Maximum context length exceeded'}}),
      {status:400,headers:{'content-type':'application/json'}});
    const reasoning=step===3?{type:'reasoning',id:'rs_private',encrypted_content:'hidden-encrypted',summary:[]}:undefined;
    const data=responsesStream(modelId,step===1,'record','original-call',{reasoning}).replaceAll('Done',step===3?'Retained decisions':'Completed');
    return new Response(data,{headers:{'content-type':'text/event-stream'}});
  });
  driver.start();await driver.trigger();await wait(driver);
  assert.deepEqual(errors,[]);
  assert.equal(wires.length,4);
  assert.equal(states[2],'followup_pending');
  assert.equal(wires[2].max_output_tokens,65536);
  assert.equal(wires[3].max_output_tokens,128000);
  assert.equal(wires[3].input.filter(item=>item.type==='function_call_output'&&item.call_id==='original-call').length,1);
  assert.match(JSON.stringify(wires[3]),/Retained decisions/);
  assert.doesNotMatch(JSON.stringify(wires[3]),/rs_private|hidden-encrypted|EARLY DECISIONS/);
  assert.equal(store.getSession(agentId).continuation,'idle');
  assert.equal(db.prepare('SELECT count(*) FROM operations').pluck().get(),1);
});
