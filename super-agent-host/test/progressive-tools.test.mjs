import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { toolUpdateMode, compareTools } from '../src/agent/progressive-tools.mjs';
import { jsonSchema } from '@aotui/agent-driver';
import { createManagedDriver } from '../src/agent/managed-driver.mjs';
import { storeFixture } from './fixtures/managed-store.mjs';
import { createAttentionRequestId } from '../src/storage/validation.mjs';
import { nativeStream } from './fixtures/catalog-streams.mjs';

const flash = {providerId:'deepseek-official', modelId:'deepseek-flash', baseURL:'https://api.deepseek.com/anthropic/v1'};
const edit = {target:'doc', ref:'window-1',old_text:'before',new_text:'after'};
const script = [
  ['edit_doc',edit], ['open_doc'], ['edit_doc',edit], ['open_details'], ['refresh'], ['close_doc'],
  ['edit_doc',edit], ['open_doc'], ['edit_doc',{...edit,old_text:'after'}], ['edit_doc',{...edit,ref:'window-2'}], []
];

function desktop() {
  const state={window:0,open:false,details:false,text:'before',writes:0};
  const captures=[];
  const source={name:'desktop',onUpdate:()=>()=>{},async getContext(){
    const window=state.window, ref='window-'+window;
    const names=['refresh','open_doc','close_doc','open_details',
      ...(state.open?['edit_doc']:[]),...(state.details?['inspect_detail']:[])];
    if (state.empty) names.length=0;
    captures.push(names);
    const tools=Object.fromEntries(names.map(name=>[name,{description:name,inputSchema:jsonSchema({
      type:'object',...(state.schema && name==='edit_doc' && {title:state.schema}),properties:name==='edit_doc'?Object.fromEntries(Object.keys(edit).map(key=>[key,{type:'string'}])):{},
      additionalProperties:false,required:name==='edit_doc'?Object.keys(edit):[],
    })}]));
    return {tools,driverArmedTools:new Set(names),
      messages:[{role:'user',region:'projection',timestamp:1,content:'Current desktop '+(state.open?ref+' '+state.text:'closed')}],
      sidecar:{captureRef:{},messages:[{index:0,proof:{}}],isCurrent:()=>window===state.window},
      async executeManagedTool(intent,args) {
        const toolName=intent.publicToolName;
        let success=true;
        if(toolName==='open_doc'){state.open=true;state.window++;}
        if(toolName==='open_details') state.details=state.open;
        if(toolName==='close_doc') state.open=state.details=false;
        if(toolName==='edit_doc'){
          success=state.open && args.ref===ref && args.target==='doc' && args.old_text===state.text;
          if(success){state.text=args.new_text;state.writes++;}
        }
        state.after?.(toolName);
        return {status:'needs-recording',result:{toolName,toolCallId:intent.toolCallId,
          outcomeStatus:success?'succeeded':'rejected',result:{success}},
          fact:{kind:'source-result',dispatch:'attempted',proof:{kind:'fixture'}}};
      }};
  }};
  return {state,captures,source};
}

async function run(t, store, binding, app, steps, respond) {
  const wires=[], errors=[], writes=[];
  const agent=store.getAgent(binding.agentId), source=store.getModelProfile(agent.modelProfileId);
  const profile=app.target??source;
  const modelSwitch=app.target && {source,target:profile,
    authorize:()=>({operationKey:'switch',proofDigest:'fixture-digest',allowedResourceRunIds:[]}),
    applied(controlRevision){Object.assign(agent,{modelProfileId:profile.profileId,controlRevision});}};
  let permits=0;
  const driver=createManagedDriver({store,agent,modelSwitch,sources:[app.source],maxWaitMs:2,readToolScope:()=>[[app.state.instance??'first']],
    llm:{model:profile.modelId,provider:{id:profile.providerId,baseURL:profile.baseURL},credentialMode:'explicit',apiKey:'fixture',inputBudget:app.inputBudget},
    acquireRunPermit:()=>({status:'granted',permit:{permitId:'permit-'+(++permits),isCurrent:()=>true,release(){}}}),
    prepareRun:()=>({status:'ready'}),onRunFailure:e=>errors.push(e),
    resolveOfficeCoverage:({contributions})=>contributions.find(item=>item.proof && !item.proof.kind),
    resolveToolBinding:()=>({installationId:binding.installationId,incarnationId:binding.incarnationId,grantId:binding.grantId})});
  const mock=t.mock.method(globalThis,'fetch',async (_url,init)=>{
    const index=wires.length;
    wires.push(JSON.parse(init.body));writes.push(app.state.writes);
    const [tool,args={}] = steps[index]??[];
    return respond?.(index,driver,init)??new Response(nativeStream(false,profile.modelId,tool?args:undefined,tool,'call-'+index),
      {headers:{'content-type':'text/event-stream'}});
  });
  try{
    driver.start();await driver.trigger();
    assert.equal((await driver.waitForQuiescence({timeoutMs:4000})).status,'quiescent');
    return {wires,errors,writes};
  } finally {await driver.closeAndDrain();mock.mock.restore();}
}

function metrics(wires){
  let previous=Buffer.alloc(0);
  return wires.map(w=>{
    const bytes=Buffer.from(JSON.stringify(w));
    let prefix=0;
    while(prefix<previous.length&&previous[prefix]===bytes[prefix])prefix++;
    previous=bytes;
    return [w.tools.length,bytes.length,prefix];
  });
}

for(const modelId of ['deepseek-flash','deepseek-v4-pro']){
  test('editable desktop through managed Messages '+modelId,async t=>{
    const {db,store,binding}=storeFixture({...flash,modelId});t.after(()=>db.close());
    const app=desktop();
    const {wires,errors,writes}=await run(t,store,binding,app,script);
    t.diagnostic(JSON.stringify({metrics:metrics(wires),writes,errors,first:wires[0]?.tools.map(x=>x.name)}));
    assert.deepEqual(errors,[]);assert.equal(wires.length,script.length);
    assert.deepEqual(writes,[0,0,0,1,1,1,1,1,1,1,1]);
    for(const [i,w] of wires.entries()){
      assert.equal(JSON.stringify(w).split('Current desktop ').length,2);
      assert.deepEqual(w.system,wires[0].system);
      assert.equal(w.tools.length,new Set(w.tools.map(x=>x.name)).size);
      if(modelId===flash.modelId){
        const activeAdditions=i<2?[]:i<4?['edit_doc']:['edit_doc','inspect_detail'];
        assert.deepEqual(w.tools.filter(x=>x.defer_loading).map(x=>x.name),activeAdditions);
        assert.deepEqual(changes(w).filter(p=>p.type==='tool_addition'),activeAdditions.map(name=>
          ({type:'tool_addition',tool:{type:'tool_reference',name}})));
        assert.ok(!changes(w).some(p=>p.type==='tool_removal'));
        if(i>=6)assert.match(JSON.stringify(changes(w)),/Tool unavailable: edit_doc/);
        if(i>=8)assert.match(JSON.stringify(changes(w)),/Tool available again: edit_doc/);
        if(i>0) assert.match(w.messages.at(-1).content.at(-1).text,/Current desktop/);
      }else{
        assert.deepEqual(w.tools.map(t=>t.name),[...app.captures[i]].sort());
        assert.doesNotMatch(JSON.stringify(w),/tool_addition|tool_reference|defer_loading|tool_removal/);
      }
    }
    for(const id of ['call-0','call-6']){
      const row=db.prepare('SELECT armedAtMs,status FROM operations WHERE toolCallId=?').get(id);
      assert.deepEqual(row,{armedAtMs:null,status:'not_dispatched'});
    }
    if(process.env.DSH_ROOT) await compareUpstream(wires,app.captures,modelId);
  });
}

function changes(body){return body.messages.filter(m=>m.role==='system').flatMap(m=>m.content);}

// Optional read-only oracle. Build DSH history from live captures, not the
// projected deltas. Expect the same declarations and native system messages.
async function compareUpstream(wires,captures,model){
  const root=pathToFileURL(process.env.DSH_ROOT+'/packages/llm/');
  const {projectToolUpdates}=await import(new URL('llm/src/content.ts',root));
  const {serialize}=await import(new URL('llm-deepseek/src/serialize.ts',root));
  const {DEFAULT_MODELS:models}=await import(new URL('llm-deepseek/src/models.ts',root));
  const mode=models.find(m=>m.id===model).toolUpdate;
  const messages=[],history={tools:[],updates:[],retainRemovals:true};
  let prior=[];
  for(const [id,wire] of wires.entries()){
    const names=[...captures[id]].sort();
    const current=names.map(name=>{
      const {description,input_schema}=wire.tools.find(t=>t.name===name);
      return {name,description,parameters:input_schema};
    });
    const additions=current.filter(t=>!prior.includes(t.name));
    const removals=prior.filter(name=>!names.includes(name));
    messages.push({role:'user',source:{kind:'user'},content:[{type:'text',text:'turn '+id}]});
    if(!id)history.tools=current;
    else if(additions.length||removals.length){
      history.updates.push({messageId:id,additions});
      messages.push({role:'developer',id,source:{kind:'tool-registry'},content:[
        ...additions.map(t=>({type:'tool-addition',toolName:t.name})),
        ...removals.map(toolName=>({type:'tool-removal',toolName})),
      ]});
    }
    const projected=projectToolUpdates(messages,current,mode,history);
    const expected=serialize({model,tools:projected.tools},{models,defaults:{}},projected.messages,new Map());
    assert.deepEqual(wire.tools,expected.tools);
    assert.deepEqual(wire.messages.filter(m=>m.role==='system'),expected.messages.filter(m=>m.role==='system'));
    prior=names;
  }
}

test('capability and stable order require exact recipients and authorized winners',()=>{
  assert.equal(toolUpdateMode(flash),'addition-only');
  for(const p of [{providerId:'deepseek'},{providerId:'anthropic'},{modelId:'deepseek-v4-pro'},
    {modelId:'deepseek-flash-latest'},{baseURL:'http://127.0.0.1:7111/anthropic/v1'}])
    assert.equal(toolUpdateMode({...flash,...p}),undefined);
  assert.deepEqual(['z','read_skill','system-edit_text','a','system-open_app'].sort(compareTools),
    ['system-open_app','system-edit_text','read_skill','a','z']);
});

for(const reason of ['instance','schema','grant','missing ledger','empty baseline']){
  test('rebase on '+reason, async t=>{
    const {db,store,binding}=storeFixture(flash);t.after(()=>db.close());
    const app=desktop();
    if(reason==='empty baseline'){
      app.state.empty=true;
      await run(t,store,binding,app,[[]]);
      app.state.empty=false;
      const {wires,errors}=await run(t,store,binding,app,[[]]);
      assert.deepEqual(errors,[]);assert.equal(wires[0].tools.length,4);
      assert.deepEqual(changes(wires[0]),[]);return;
    }
    app.state.after=tool=>{
      if(tool!=='refresh')return;
      if(reason==='instance')app.state.instance='new';
      if(reason==='schema')app.state.schema='new';
      if(reason==='grant')db.prepare('UPDATE grants SET revision=revision+1').run();
      if(reason==='missing ledger')store.getRunSettlement=()=>null;
    };
    const {wires,errors}=await run(t,store,binding,app,[['open_doc'],['refresh'],[]]);
    assert.deepEqual(errors,[]);assert.equal(changes(wires[1]).length,1);
    assert.deepEqual(changes(wires[2]),[]);
    assert.ok(wires[2].tools.every(t=>!t.defer_loading));
    if(reason==='schema')assert.equal(wires[2].tools.find(t=>t.name==='edit_doc').input_schema.title,'new');
  });
}

test('only matching committed journal evidence restores active definitions after restart; no cross-agent carry',async t=>{
  const {db,store,binding,storeAt}=storeFixture(flash);t.after(()=>db.close());
  const app=desktop();
  const first=await run(t,store,binding,app,[['open_doc'],[]]);
  assert.deepEqual(first.errors,[]);assert.equal(changes(first.wires[1]).length,1);
  const next=storeAt(2);
  const other=next.ensureAgentBinding({tenantId:'test-company',agentId:'other',name:'Other',
    modelProfileId:'test-profile',installationId:'office',appDefinitionId:'office-test'});
  const separate=await run(t,next,other,desktop(),[[]]);
  assert.deepEqual(separate.errors,[]);assert.doesNotMatch(JSON.stringify(separate.wires),/edit_doc|window-1/);
  const restart=await run(t,next,binding,app,[[]]);
  assert.deepEqual(restart.errors,[]);
  assert.deepEqual(restart.wires[0].tools,first.wires[1].tools);
  assert.deepEqual(changes(restart.wires[0]),changes(first.wires[1]));
});

for(const refusal of ['unknown field tool_addition','bad request']){
  test('HTTP refusal never commits additions or replays operations: '+refusal,async t=>{
    const {db,store,binding}=storeFixture(flash);t.after(()=>db.close());
    const app=desktop();
    const first=await run(t,store,binding,app,[['open_doc'],[]],i=>i===1?
      Response.json({type:'error',error:{type:'invalid_request_error',message:refusal}},{status:400}):undefined);
    assert.equal(first.errors.length,1);assert.equal(first.wires.length,2);
    assert.equal(changes(first.wires[1]).length,1);
    const retry=await run(t,store,binding,app,[[]]);
    assert.deepEqual(retry.errors,[]);
    assert.equal(changes(retry.wires[0]).length,refusal==='bad request'?1:0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM operations').get().n,1);
  });
}

test('preflight and transport use identical projected bytes; overflow summary is tool-free and resets history',async t=>{
  const {db,store,binding}=storeFixture(flash);t.after(()=>db.close());
  const app=desktop(),measured=[];
  app.inputBudget=()=>({contextWindow:100000,maxOutputTokens:4096,
    estimateInputTokens:raw=>{measured.push(raw);return undefined;}});
  const {wires,errors}=await run(t,store,binding,app,[['open_doc'],['open_details'],['refresh'],['refresh'],[],[],[]],
    i=>i===4?Response.json({type:'error',error:{type:'invalid_request_error',message:'Maximum context length exceeded'}},{status:400}):undefined);
  assert.deepEqual(errors,[]);assert.equal(wires.length,7);
  assert.equal(changes(wires[4]).length,2);
  for(const wire of [wires[1],wires[2],wires[4],wires[6]])
    assert.ok(measured.filter(raw=>raw===JSON.stringify(wire)).length>=2);
  assert.equal(wires[5].tools?.length??0,0);
  assert.doesNotMatch(JSON.stringify(wires[5]),/tool_addition|tool_reference|defer_loading|Current desktop/);
  assert.ok(store.getActiveCheckpoint(binding.agentId));
  assert.match(JSON.stringify(wires[6]),/Earlier work through interaction/);
  assert.deepEqual(changes(wires[6]),[]);
  assert.equal(wires[6].tools.length,6);
  assert.equal(db.prepare('SELECT count(*) AS n FROM operations').get().n,4);
});

test('switch from Flash to Pro strips all native tool updates while retaining ordinary history',async t=>{
  const {db,store,binding}=storeFixture(flash);t.after(()=>db.close());
  const app=desktop();
  const first=await run(t,store,binding,app,[['open_doc'],[]]);
  assert.equal(changes(first.wires.at(-1)).length,1);
  app.target=store.putModelProfile({...flash,modelId:'deepseek-v4-pro',operationKey:'new-profile',profileId:'pro',credentialRef:'fixture:pro'});
  const {agentId,tenantId}=binding;
  store.acceptAttention(binding,{agentId,installationId:binding.installationId,incarnationId:binding.incarnationId,
    grantId:binding.grantId,requestId:createAttentionRequestId(binding.grantId)});
  store.stageModelSwitch({tenantId,agentId,employeeId:'employee',operationKey:'switch',
    expectedControlRevision:1,expectedSwitchRevision:0,currentProfileId:'test-profile',currentProfileRevision:1,
    modelProfileId:'pro',expectedProfileRevision:1},()=> 'fixture-digest');
  const {wires,errors}=await run(t,store,binding,app,[[]]);
  assert.deepEqual(errors,[]);assert.equal(wires[0].model,'deepseek-v4-pro');
  assert.match(JSON.stringify(wires[0]),/tool_result/);
  assert.doesNotMatch(JSON.stringify(wires[0]),/tool_addition|defer_loading|tool_reference/);
  assert.equal(store.getAgent(agentId).modelProfileId,'pro');
});

test('revoking and restoring a grant replaces the old authorization and drops all prior deltas',async t=>{
  const {db,store,binding}=storeFixture(flash);t.after(()=>db.close());
  const app=desktop();
  const first=await run(t,store,binding,app,[['open_doc'],[]]);
  assert.equal(changes(first.wires.at(-1)).length,1);
  const {tenantId,agentId,installationId,grantId}=binding;
  for(const [i,action] of ['revoke_app_grant','restore_app_grant'].entries())
    store.setControl({tenantId,agentId,action,operationKey:action,installationId,grantId,expectedControlRevision:i+1,reason:'test'});
  const fresh=store.getInstallation(agentId,installationId);
  assert.notEqual(fresh.grantId,grantId);
  const {wires,errors}=await run(t,store,fresh,desktop(),[[]]);
  assert.deepEqual(errors,[]);assert.deepEqual(changes(wires[0]),[]);
  assert.ok(!wires[0].tools.some(t=>t.name==='edit_doc'));
});

test('cancellation before response cannot publish the measured, unaccepted addition',async t=>{
  const {db,store,binding}=storeFixture(flash);t.after(()=>db.close());
  const app=desktop();
  const first=await run(t,store,binding,app,[['open_doc'],[]],(i,driver,init)=>{
    if(i===1)return new Promise((_,reject)=>{
      init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true});
      setImmediate(()=>driver.closeAndDrain());
    });
  });
  assert.equal(changes(first.wires[1]).length,1);
  assert.equal(store.getSession(binding.agentId).publicationSeq,1);
  const retry=await run(t,store,binding,app,[[]]);
  assert.deepEqual(retry.errors,[]);
  assert.equal(changes(retry.wires[0]).length,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM operations').get().n,1);
});

test('a revoked binding while the model is responding rejects the dispatch and the new series',async t=>{
  const {db,store,binding}=storeFixture(flash);t.after(()=>db.close());
  const {tenantId,agentId,installationId,grantId}=binding;
  const app=desktop();
  const {wires,errors}=await run(t,store,binding,app,[['open_doc'],['edit_doc',edit]],i=>{
    if(i===1)store.setControl({tenantId,agentId,action:'revoke_app_grant',operationKey:'revoke-live',
      installationId,grantId,expectedControlRevision:1,reason:'test'});
  });
  assert.equal(changes(wires[1]).length,1);
  assert.equal(errors.length,1);assert.equal(app.state.writes,0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM operations WHERE publicToolName='edit_doc'").get().n,0);
  assert.equal(store.getSession(agentId).publicationSeq,1);
});

test('damaged transport receipt invalidates prior history even with valid serialized run metadata',async t=>{
  const {db,store,binding}=storeFixture(flash);t.after(()=>db.close());
  const app=desktop();
  const first=await run(t,store,binding,app,[['open_doc'],[]]);
  assert.equal(changes(first.wires.at(-1)).length,1);
  db.prepare("UPDATE modelAttempts SET inputDigest='changed' WHERE requestId=?").run(store.getSession(binding.agentId).sourceRequestId);
  const next=await run(t,store,binding,app,[[]]);
  assert.deepEqual(next.errors,[]);assert.equal(changes(next.wires[0]).length,0);
});

test('a timed-out response cannot publish or replay a tool that disappeared before recovery',async t=>{
  const {db,store,binding}=storeFixture(flash);t.after(()=>db.close());
  const app=desktop();
  const first=await run(t,store,binding,app,[['open_doc'],[]],i=>i===1?
    new Response(new ReadableStream({start(controller){controller.error(new DOMException('test','TimeoutError'));}}),
      {headers:{'content-type':'text/event-stream'}}):undefined);
  assert.equal(first.wires.length,2);
  assert.equal(first.errors.length,1);
  assert.equal(changes(first.wires[1]).length,1);
  assert.equal(store.getSession(binding.agentId).publicationSeq,1);
  app.state.open=false;
  const recovered=await run(t,store,binding,app,[[]]);
  assert.deepEqual(recovered.errors,[]);
  assert.equal(changes(recovered.wires[0]).length,0);
  assert.doesNotMatch(JSON.stringify(recovered.wires[0]),/edit_doc/);
});

test('out-of-date arguments never arm the current executor',async t=>{
  const {db,store,binding}=storeFixture(flash);t.after(()=>db.close());
  const app=desktop();
  const {errors,wires}=await run(t,store,binding,app,[['open_doc'],['edit_doc',{target:'doc'}],[]]);
  assert.deepEqual(errors,[]);
  assert.equal(app.state.writes,0);
  assert.match(JSON.stringify(wires[2]),/E_TOOL_INVALID_ARGS/);
  assert.equal(db.prepare("SELECT armedAtMs FROM operations WHERE publicToolName='edit_doc'").get().armedAtMs,null);
});
