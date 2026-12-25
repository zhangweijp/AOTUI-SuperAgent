import assert from 'node:assert/strict';
import test from 'node:test';
import {estimateFromUsage, measureConversation, previousMeasurement} from '../src/agent/context-meter.mjs';

const body = {
  model:'catalog-model',max_tokens:1024,tools:[{name:'inspect'}],
  messages:[{role:'system',content:'work rules'}, {role:'user',content:'检查订单 '.repeat(40)}],
};
const measured = measureConversation(body);
const prior = {...measured, input:measured.estimated + 22};

test('pressure uses a signed input delta without charging replayed outputs twice',()=>{
  const messages=body.messages;
  for(const next of [
    {...body,messages:messages.slice(0,1)},
    {...body,messages:[...messages,{role:'assistant',content:'recent result'}]},
  ]) {
    assert.equal(estimateFromUsage(prior,JSON.stringify(next)),measureConversation(next).estimated+22);
  }
  assert.equal(estimateFromUsage({...prior,input:1},JSON.stringify(body)),1);
  const smaller = {...body,messages:messages.slice(0,1)};
  assert.equal(estimateFromUsage({...prior,input:1},JSON.stringify(smaller)),measureConversation(smaller).estimated);
  assert.doesNotMatch(JSON.stringify(measured),/work rules|inspect|检查订单/);
});

test('changed tools, system instructions, recipient, limits and attachments discard calibration',()=>{
  for(const next of [
    {...body,tools:[]}, {...body,model:'other'}, {...body,max_tokens:2048},
    {...body,messages:[{role:'system',content:'changed'}]},
    {...body,messages:[{role:'user',content:[{type:'image_url',image_url:'fixture'}]}]},
    {...body,messages:[{role:'user',content:[{type:'document',source:{}}]}]},
    {...body,messages:[{role:'user',parts:[{inlineData:{data:'fixture'}}]}]},
  ]) assert.equal(estimateFromUsage(prior,JSON.stringify(next)),undefined);
});

test('only the accepted business attempt at the current published session boundary supplies usage',()=>{
  const agent={agentId:'a',controlRevision:7};
  const profile={profileId:'p',revision:2};
  const session={sourceRequestId:'r',sessionId:'s',activeCheckpointId:null,publicationSeq:4};
  const request={requestId:'r',hostEpoch:5,runId:'run',permitId:'permit',agentId:'a',sessionId:'s',
    purpose:'business',mode:'normal',status:'accepted',acceptedAttempt:2,modelProfileId:'p',
    profileRevision:2,controlRevision:7,checkpointId:null,originalPublicationSeq:3};
  const sample={attempt:{requestCorrelation:'r',attemptOrdinal:2},acceptance:'committed',transport:'attempted',
    inputMeasurement:measured,usage:{inputTokens:prior.input,outputTokens:500}};
  function read(req={},attempt={},run={}) {
    return previousMeasurement({getModelRequest:()=>({...request,...req}),getRunSettlement:()=>({
      kind:'tool-round',permitId:'permit',attempts:[{...sample,...attempt}],...run})},session,agent,profile);
  }
  assert.deepEqual(read(),prior);
  assert.deepEqual(read({},{usage:{totalTokens:prior.input+20,outputTokens:20}}),prior);
  assert.deepEqual(read({},{usage:{inputTokens:32,outputTokens:20,totalTokens:52}}),{...measured,input:32});
  for (const usage of [{totalTokens:100},{totalTokens:10,outputTokens:12},{totalTokens:100,outputTokens:2,inputTokens:0}])
    assert.equal(read({},{usage}),undefined);
  for (const req of [{agentId:'b'},{sessionId:'other'},{mode:'managementOnly'},{purpose:'compaction'},
    {status:'interrupted'},{acceptedAttempt:1},{modelProfileId:'q'},{controlRevision:8},{profileRevision:3},
    {checkpointId:'new'},{originalPublicationSeq:2}]) assert.equal(read(req),undefined);
  for (const change of [{acceptance:'not-accepted'},{transport:'uncertain'},{usage:undefined},
    {usage:{inputTokens:0}},{usage:{inputTokens:210,totalTokens:20}},{inputMeasurement:undefined}])
    assert.equal(read({},change),undefined);
  assert.equal(read({},{},{kind:'denied-or-cancelled'}),undefined);
  assert.equal(read({},{},{permitId:'other'}),undefined);
});
