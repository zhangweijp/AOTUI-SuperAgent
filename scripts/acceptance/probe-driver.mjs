import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function codeDigest(folder,root) {
  const hash=createHash('sha256');
  const add=path=>{const bytes=readFileSync(join(folder,path));hash.update(JSON.stringify([path,bytes.length]));hash.update(bytes);};
  const visit=dir=>{
    const entries=readdirSync(join(folder,dir),{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
    for(const entry of entries){
      const path=join(dir,entry.name);
      if(entry.isDirectory())visit(path);
      else if(entry.isFile()&&/\.(?:js|cjs|mjs|json)$/.test(entry.name))add(path);
    }
  };
  add('package.json');visit(root);return hash.digest('hex');
}
function identify(entry, name) {
  let folder = dirname(entry);
  while (dirname(folder) !== folder) {
    try {
      const manifest = JSON.parse(readFileSync(join(folder,'package.json'),'utf8'));
      if (manifest.name === name) return { version: manifest.version, entrySha256: digest(readFileSync(entry)), codeSha256:codeDigest(folder,'dist') };
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    folder = dirname(folder);
  }
  throw Error('PACKAGE_IDENTITY');
}

/** Uses only the packaged Node, SQLite and public package exports. The SDK transport is entirely local to this process. */
export async function probePackagedDriver(hostRoot) {
  assert.equal(process.versions.node.split('.')[0], '24');
  const require = createRequire(join(hostRoot,'package.json'));
  const db = new (require('better-sqlite3'))(':memory:');
  try { assert.equal(db.prepare('SELECT 1 AS n').get().n, 1); } finally { db.close(); }
  const entries = { driver:'@aotui/agent-driver', adapter:'@aotui/agent-driver-adapter', runtime:'@aotui/runtime', core:'@aotui/core', sdk:'@aotui/sdk', office:'@aotui/office-app/service' };
  const parentURL=pathToFileURL(join(hostRoot,'src','desktop-launch.mjs')).href;
  const imports = Object.fromEntries(Object.entries(entries).map(([k,p])=>[k,fileURLToPath(import.meta.resolve(p,parentURL))]));
  const status = [], model = 'acceptance/fixture:free', toolName='acceptance_probe', callId='original-offline-call';
  // Capture a nested object in the author's insertion order. Real providers may sort
  // its keys when a later request quotes this original call alongside its result.
  const priorId = 'prior-offline-call', priorArgs = { view_id:'task-view', args:{ title:'Report', lines:[2,1] }, refSlots:['target'] };
  const messages = [
    {role:'assistant',region:'session',timestamp:1,content:[{type:'tool-call',toolCallId:priorId,toolName:'lookup_task',input:priorArgs}]},
    {role:'tool',region:'session',timestamp:2,content:[{type:'tool-result',toolCallId:priorId,toolName:'lookup_task',output:{type:'json',value:{found:true}}}]},
    {role:'user',region:'projection',timestamp:3,content:'Offline transport probe.'},
  ];
  const oldFetch = globalThis.fetch;
  let driver, reportedUsage = null;
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url),'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(init.redirect,'error');
    assert.equal(status.at(-1),'armed');
    const body = JSON.parse(init.body);
    assert.equal(body.model,model);
    assert.deepEqual(body.provider,{require_parameters:true,allow_fallbacks:false,max_price:{prompt:0,completion:0,request:0,image:0}});
    assert.deepEqual(body.modalities,['text']);
    assert.deepEqual(body.tools.map(t=>t.function.name),[toolName]);
    const replay=body.messages.find(m=>m.role==='assistant'&&m.tool_calls?.[0]?.id===priorId);
    assert.equal(replay.tool_calls[0].function.name,'lookup_task');
    assert.deepEqual(JSON.parse(replay.tool_calls[0].function.arguments),priorArgs);
    assert.deepEqual(JSON.parse(body.messages.find(m=>m.role==='tool'&&m.tool_call_id===priorId).content),{found:true});
    for (const name of ['models','plugins','transforms','route','web_search_options','image_config']) assert.equal(body[name],undefined);
    status.push('transport');
    const frame=(delta,finish_reason,usage=false)=>'data: '+JSON.stringify({id:'probe-response',object:'chat.completion.chunk',created:1,model,
      choices:[{index:0,delta,finish_reason,native_finish_reason:finish_reason}],
      ...(usage&&{service_tier:'default',usage:{prompt_tokens:40,completion_tokens:10,total_tokens:50}})})+'\n\n';
    const frames=[frame({role:'assistant',content:''},null),
      frame({tool_calls:[{index:0,type:'function',id:callId,function:{name:toolName,arguments:'{}'}}]},null),
      frame({content:'',role:'assistant',reasoning:null},'tool_calls'),
      frame({content:'',role:'assistant'},'tool_calls',true),'data: [DONE]\n\n'];
    return new Response(frames.join(''),
      {headers:{'content-type':'text/event-stream'}});
  };
  try {
    const {AgentDriver,jsonSchema}=await import(pathToFileURL(imports.driver));
    const {SemanticAOTUIDrivenSource}=await import(pathToFileURL(imports.adapter));
    const {createRuntime}=await import(pathToFileURL(imports.runtime));
    const {openOfficeService}=await import(pathToFileURL(imports.office));
    assert.equal(typeof SemanticAOTUIDrivenSource.prototype.inspectContribution,'function');
    assert.equal(typeof createRuntime().retryExecutionFacts,'function');
    assert.equal(typeof openOfficeService,'function');
    const unexpected=()=>{throw Error('UNEXPECTED_PROBE_OPERATION');};
    const capture = {}, proof = {};
    driver=new AgentDriver({llm:{credentialMode:'explicit',model,apiKey:'local-offline-probe',provider:{
      id:'openrouter',baseURL:'https://openrouter.ai/api/v1',openRouterFreeOnly:true}},
      sources:[{name:'packaged-offline-probe',onUpdate:()=>()=>{},getContext:async()=>({
        tools:{[toolName]:{inputSchema:jsonSchema({type:'object',properties:{},additionalProperties:false})}},
        driverArmedTools:new Set([toolName]),executeManagedTool:async(intent,args)=>{
          assert.equal(intent.toolCallId,callId);assert.deepEqual(args,{});assert.equal(status.at(-1),'tool-armed');status.push('tool-executed');
          return {status:'needs-recording',result:{toolName,toolCallId:callId,outcomeStatus:'succeeded',result:{probe:true}},
            fact:{kind:'source-result',dispatch:'attempted',proof:{local:true}}};
        },messages,
        sidecar:{captureRef:capture,messages:messages.map((_message,index)=>({index,proof:index===2?proof:{index}}))}})}],workLoop:{debounceMs:1},managed:{
      maxWaitMs:20,acquireRunPermit:()=>({status:'granted',permit:{permitId:'probe',isCurrent:()=>true,release(){status.push('release');}}}),
      prepareRun:()=>({status:'ready'}),recovery:{choose:unexpected,rebuildPresentation:unexpected,compactHistory:unexpected},
      execution:{transportGate(wire) {
        assert.ok(wire.sources.some(source=>source.proof===proof)); assert.ok(wire.inputCaptures.includes(capture));
        assert.equal(wire.attempt.inputDigest,digest(wire.encodedBody)); status.push('prepared');
        return {status:'prepared',commitBeforeSend(){status.push('armed');return {status:'armed',authorizationRef:'local-probe-authorization'};}};
      },acceptResponse(candidate) {
        assert.equal(candidate.classification,'tool-round');assert.equal(candidate.calls.length,1);status.push('accepted');
        const call=candidate.calls[0];assert.equal(call.toolCallId,callId);assert.equal(call.publicToolName,toolName);assert.equal(call.ordinal,0);
        return {status:'committed',batchRef:'local-probe-batch',intents:[{
          attempt:candidate.attempt,batchRef:'local-probe-batch',operationId:'local-operation',ordinal:0,toolCallId:callId,publicToolName:toolName}],presentations:[]};
      },armToolDispatch({intent}) {
        assert.equal(intent.operationId,'local-operation');status.push('tool-armed');return {status:'armed',authorizationRef:'local-tool-permit'};
      },recordToolOutcome(row) {
        assert.equal(row.intent.toolCallId,callId);status.push(row.phase);return {status:'committed',recordRef:'local-tool-'+row.phase};
      },publishToolBatch(batch) {
        assert.deepEqual(batch.deliveryRecordRefs,['local-tool-delivery']);status.push('published');return {status:'committed',recordRef:'local-publication'};
      },settleRun(row) {
        assert.equal(row.kind,'tool-round');assert.deepEqual(row.unresolvedOperationIds,[]);
        assert.equal(row.attempts[0].httpStatus,200);
        if (row.attempts[0].usage) {
          reportedUsage = row.attempts[0].usage;
          assert.deepEqual(reportedUsage,{inputTokens:40,outputTokens:10,totalTokens:50});
        }
        status.push('settled');return {status:'committed',recordRef:'local-probe-settlement'};
      }}}});
    driver.start();await driver.trigger();
    assert.equal((await driver.waitForQuiescence({timeoutMs:5000})).status,'quiescent');
    assert.deepEqual(status,['prepared','armed','transport','accepted','tool-armed','tool-executed','execution','delivery','published','settled','release']);
    const packages=Object.fromEntries(Object.entries(imports).map(([k,file])=>[k,identify(file,k==='office'?'@aotui/office-app':entries[k])]));
    const encoderName='@openrouter/ai-sdk-provider';
    const openRouterEncoder=identify(createRequire(imports.driver).resolve(encoderName),encoderName);
    return {node:process.version,packages,openRouterEncoder,hostCodeSha256:codeDigest(hostRoot,'src'),freeWireVerified:true,
      verifiedHistoricalToolArguments:true,reportedUsage,openRouterUsageTrailerToolCalls:1,sqliteVerified:true};
  } finally { try { await driver?.closeAndDrain({timeoutMs:3000}); } finally { globalThis.fetch=oldFetch; } }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const result=await probePackagedDriver(resolve(process.argv[2]));
    if (process.argv.includes('--require-usage')) assert.ok(result.reportedUsage,'Missing original transport usage');
    process.stdout.write(JSON.stringify(result)+'\n');
  }
  catch { process.stderr.write('The packaged offline runtime or zero-cost transport probe failed.\n');process.exitCode=1; }
}
