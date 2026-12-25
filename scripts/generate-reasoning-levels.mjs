// Node 24. Read the Harness checkout and its locked pi-ai installation. No model calls.
import {registerHooks,createRequire} from 'node:module';
import {readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import catalog from '../super-agent-host/src/model/catalog.generated.json' with {type:'json'};
const source=resolve(process.argv[2],'packages/llm');
const pi=resolve(process.argv[3]);
const pkg=JSON.parse(readFileSync(join(pi,'package.json')));
assert.equal(pkg.name,'@earendil-works/pi-ai');
assert.equal(pkg.version,catalog.version);
const file=(...parts)=>pathToFileURL(join(...parts)).href;
const imports=new Map([
  ['@earendil-works/pi-ai/providers/all',file(pi,'dist/providers/all.js')],
  ['@deepseek-ai/dsh-error',file(source,'../util/error/src/index.ts')],
  ['@deepseek-ai/dsh-llm/message',file(source,'llm/src/message.ts')],
]);
registerHooks({resolve(id,context,next){
  return imports.has(id)?{url:imports.get(id),shortCircuit:true}:next(id,context);
}});
globalThis.fetch=async()=>{throw Error('Offline generation only')};
const {getSupportedThinkingLevels}=await import(file(source,'llm-pi-ai/src/models.ts'));
const {resolveRouteModels,THINKING_LEVELS}=await import(file(source,'llm-pi-ai/src/catalog.ts'));
const {protocolReasoningLevels}=await import(file(source,'../client/ui-settings-models/src/client/protocol-rules.ts'));
const {MODELS}=await import(file(pi,'dist/models.generated.js'));
const {modelInfo}=await import(file(source,'llm-deepseek/src/model-info.ts'));
const {serialize}=await import(file(source,'llm-deepseek/src/serialize.ts'));
const {DEFAULT_MODELS}=await import(file(source,'llm-deepseek/src/models.ts'));
// Read the upstream numeric fallback constants without executing the full
// Cordis configuration schema, which also loads deployment credentials.
const configSource=readFileSync(join(source,'llm-pi-ai/src/config.ts'),'utf8');
function piDefault(name) {
  const literal=configSource.match(new RegExp('export const '+name+' = ([0-9_]+)'))?.[1];
  assert.ok(literal);
  return Number(literal.replaceAll('_',''));
}
const defaultMaxTokens=piDefault('DEFAULT_MAX_TOKENS');
const defaultContextWindow=piDefault('DEFAULT_CONTEXT_WINDOW');
const {DEFAULT_MAX_TOKENS,DEFAULT_CONTEXT_WINDOW}=await import(file(source,'llm-deepseek/src/defaults.ts'));
const connection={models:DEFAULT_MODELS,defaults:{},maxTokens:DEFAULT_MAX_TOKENS,defaultContextWindow:DEFAULT_CONTEXT_WINDOW};
const nativeModels=DEFAULT_MODELS.map(({id})=>{
  const model=modelInfo(connection,'deepseek-official',id);
  return {id,name:model.name,contextWindow:model.context.contextWindow,maxTokens:model.defaultMaxTokens,
    reasoning:true,input:model.inputModalities};
});
const {efforts,defaultEffort}=modelInfo(connection,'deepseek-official',nativeModels[0].id).reasoning;
const native={defaultEffort,levels:{}};
for(const {id} of efforts) {
  const {thinking,output_config}=serialize({model:nativeModels[0].id,reasoningEffort:id},connection,[],new Map());
  native.levels[id]={thinking,output_config};
}

// Capture pi-ai's own wire fields, including disabled modes, aliases and per-model budgets.
// Throw at onPayload, before transport. Never include messages, headers or authentication.
const keys=['thinking','reasoning','output_config','reasoning_effort','enable_thinking','chat_template_kwargs',
  'chat_template_args','thinking_token_budget','thinking_budget_tokens'];
async function encode(model,level) {
  const {streamSimple}=await import(file(pi,'dist/api/'+model.api+'.js'));
  let payload;
  const events=streamSimple(model,{messages:[{role:'user',content:'sample',timestamp:1}]},{
    apiKey:'offline',maxRetries:0,reasoning:level==='off'||level==='default'?undefined:level,
    onPayload(value){payload=value; throw Error('Offline capture complete')},
  });
  for await(const event of events) if(!payload && event.type==='error')
    throw Error(model.provider+'/'+model.id+' '+event.error.errorMessage);
  assert.ok(payload);
  // Mistral's payload hook runs before its SDK converts field names.
  if(payload.reasoningEffort!==undefined) return {reasoning_effort:payload.reasoningEffort};
  if(payload.promptMode!==undefined) return {prompt_mode:payload.promptMode};
  if(payload.config?.thinkingConfig) return {thinkingConfig:payload.config.thinkingConfig};
  return Object.fromEntries(keys.filter(key=>payload[key]!==undefined).map(key=>[key,payload[key]]));
}
// For a route served through a different wire API, use Harness's own protocol
// override. Preserve the provider's model mapping, not native protocol bodies.
const apis={chat:'openai-completions',responses:'openai-responses',anthropic:'anthropic-messages',google:'google-generative-ai'};
const {buildRoutes}=await import('../super-agent-host/src/model/catalog-routes.mjs');
const protocolLevels=Object.fromEntries(Object.entries(apis).map(([key,api])=>
  [key,protocolReasoningLevels(api,THINKING_LEVELS)]));
const {entries,routes}=buildRoutes({nativeModels,protocolLevels});
const policies=[],providers={},templates=[],overrides={},generic={},outputCaps={};
// The installed Host encoder can impose a stricter output ceiling than the
// pi-ai catalog. Measure it offline so reservation and final send stay equal.
const driverRequire=createRequire(realpathSync(new URL('../super-agent-host/node_modules/@aotui/agent-driver/package.json',import.meta.url)));
const {createAnthropic}=driverRequire('@ai-sdk/anthropic');
async function measureOutputCap(item) {
  const limit=Math.min(item.maxTokens,Math.floor(item.contextWindow/2));
  let encoded;
  const model=createAnthropic({apiKey:'offline',fetch:async(_url,init)=>{
    encoded=JSON.parse(init.body).max_tokens;
    throw Error('Offline capture complete');
  }})(item.id);
  try {await model.doStream({prompt:[{role:'user',content:[{type:'text',text:'sample'}]}],maxOutputTokens:limit});}
  catch(error){if(encoded===undefined) throw error;}
  assert.ok(Number.isSafeInteger(encoded)&&encoded>0&&encoded<=limit);
  if(encoded<limit)outputCaps[item.id]=encoded;
}
const marker='__harness_wire_level__';
function intern(pool,value) {
  const serialized=JSON.stringify(value);
  const index=pool.indexOf(serialized);
  return index<0?pool.push(serialized)-1:index;
}
function resolveModel(provider,api,baseURL,id,reasoningEfforts) {
  return resolveRouteModels({provider,api,baseURL,models:[{id,reasoningEfforts}],
    defaultInput:['text'],defaultMaxTokens,defaultContextWindow}).models[0];
}
async function compile(model) {
  const levels=getSupportedThinkingLevels(model);
  const policy={levels:{}};
  if(levels.includes('off')) policy.defaultEffort='off';
  else policy.levels.default=await encode(model,'default');
  for(const level of levels) policy.levels[level]=await encode(model,level);
  return intern(policies,policy);
}
// Materialize the exact per-model dispatch for user-declared levels too. The
// marker is replaced only in scalar values. No user input supplies field names.
async function template(provider,api,url,id) {
  const google=['google-generative-ai','google-vertex'].includes(api);
  const eligible=protocolReasoningLevels(google?'google-generative-ai':api,THINKING_LEVELS).levels;
  const map=Object.fromEntries(eligible.map(level=>[level,google?level:marker]));
  const declared=resolveModel(provider,api,url,id,map);
  const fields={};
  for(const level of eligible) fields[level]=await encode(declared,level);
  if(!google) fields.offNative=await encode(resolveModel(provider,api,url,id,{...map,off:null}),'off');
  if(google) {
    // pi-ai clamps an unspecified effort to the first available level for
    // discrete Gemini controls. Numeric-budget Gemini sends a zero budget.
    fields.defaultByFirst={};
    for(const level of eligible)
      fields.defaultByFirst[level]=await encode(resolveModel(provider,api,url,id,{[level]:level}),'default');
  }
  delete map.off;
  fields.default=await encode(resolveModel(provider,api,url,id,map),'default');
  return intern(templates,fields);
}
for(const provider of entries) for(const route of provider.routes) {
  if(route.id==='deepseek-official') continue;
  const url=route.url.replaceAll(/\{\w+\}/g,'fixture') || 'https://gateway.invalid/v1';
  const fallback=apis[route.protocol];
  generic[route.id]=await template(provider.id,fallback,url,'custom-model');
  for(const item of routes.get(route.id).models) {
    if(route.protocol==='anthropic') await measureOutputCap(item);
    const model=MODELS[provider.id][item.id];
    const repoint=model.api==='bedrock-converse-stream' ||
      (provider.id==='openrouter' && model.api!=='openai-completions');
    const api=repoint?fallback:model.api;
    const resolved=resolveModel(provider.id,api,url,item.id);
    if(resolved.reasoning) (providers[route.id]??={})[item.id]=await compile(resolved);
    const index=await template(provider.id,api,url,item.id);
    if(index!==generic[route.id]) (overrides[route.id]??={})[item.id]=index;
  }
}
const result={nativeModels,native,protocolLevels,outputCaps,policies:policies.map(s=>JSON.parse(s)),providers,
  levels:THINKING_LEVELS,marker,templates:templates.map(s=>JSON.parse(s)),generic,overrides};
const output=new URL('../super-agent-host/src/model/reasoning-levels.json',import.meta.url);
if(process.argv.includes('--check')) assert.deepEqual(JSON.parse(JSON.stringify(result)), JSON.parse(readFileSync(output)), 'Host reasoning levels differ from Harness');
else writeFileSync(output,JSON.stringify(result,null,2)+'\n');
console.log(nativeModels.length,'DeepSeek models,',Object.values(providers).reduce((n,row)=>n+Object.keys(row).length,0),'pi-ai models,',policies.length,'policies',templates.length,'templates');
