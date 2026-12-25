import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startSettingsHost } from './fixtures/model-settings-host.mjs';
import { catalogModelId, catalogRoute, providerDirectory, validCatalogEndpoint } from '../src/model/provider-catalog.mjs';
import { discoverModels } from '../src/model/discovery.mjs';
import catalog from '../src/model/catalog.generated.json' with { type: 'json' };

const native = ['anthropic','google'];
const providers = providerDirectory(native);
const routes = providers.flatMap(p=>p.routes);
const endpoint = r => r.url.replaceAll(/\{\w+\}/g,'fixture') || 'https://example.invalid/v1';
const key = 'synthetic-catalog-only-key';

test('directory preserves regions, protocol and all source IDs, with explicit availability', () => {
  assert.equal(Object.keys(catalog.providers).length,44);
  assert.deepEqual(providers.map(p=>p.id).sort(),[...Object.keys(catalog.providers),'compatible'].sort());
  assert.deepEqual(providers.filter(p=>!p.routes.length).map(p=>p.id).sort(),
    ['github-copilot','google-ai-ultra','openai-codex','radius','typesafe']);
  assert.equal(new Set(routes.map(r=>r.id)).size,routes.length);
  assert.equal(routes.length,54);
  assert.equal(routes.reduce((n,r)=>n+r.count,0),1605);
  assert.equal(catalogRoute('moonshotai-cn').url,'https://api.moonshot.cn/v1');
  assert.equal(catalogRoute('minimax-cn').url,'https://api.minimaxi.com/anthropic/v1');
  assert.equal(catalogRoute('fireworks:anthropic').url,'https://api.fireworks.ai/inference/v1');
  assert.equal(catalogRoute('compatible:google').protocol,'google');
  assert.equal(catalogRoute('openrouter').models.some(m=>m.id.endsWith(':free')),false);
  assert.ok(!JSON.stringify(providers).includes('"models"'));
  for (const route of routes) {
    assert.ok(validCatalogEndpoint(route,endpoint(route)));
    const models = catalogRoute(route.id).models;
    assert.equal(new Set(models.map(m=>m.id)).size,route.count,route.id);
    for (const model of models) {
      assert.equal(catalogModelId(route,model.id),model.id);
      assert.ok(model.contextWindow > 0 && model.maxTokens > 0 && Array.isArray(model.input));
    }
  }
  const old = providerDirectory([],false).flatMap(p=>p.routes);
  assert.ok(!old.some(r=>['anthropic','google'].includes(r.protocol) || r.id==='azure' || r.id==='compatible:responses'));
  assert.ok(old.some(r=>r.id==='compatible') && old.some(r=>r.id==='xai'));
});

test('discovery uses the selected protocol and no credential is sent to a substituted host', async () => {
  for (const route of routes) {
    const input = {providerId:route.id,baseURL:endpoint(route),apiKey:key};
    if (route.offlineOnly) {
      await assert.rejects(discoverModels(input,()=>assert.fail('Unexpected request')), {code:'MODEL_LIST_UNSUPPORTED'});
      continue;
    }
    const response = await discoverModels(input,async (url,options)=>{
      assert.equal(new URL(url).origin,new URL(input.baseURL).origin);
      assert.equal(options.redirect,'error');
      assert.equal(url.includes(key),false);
      const headers = new Headers(options.headers);
      const auth = route.id.startsWith('cloudflare-ai-gateway') ? 'cf-aig-authorization'
        : route.protocol === 'anthropic' ? 'x-api-key' : route.protocol === 'google' ? 'x-goog-api-key' : 'authorization';
      assert.equal(headers.get(auth),auth.endsWith('authorization') ? 'Bearer '+key : key);
      assert.equal([...headers.values()].filter(v=>v.includes(key)).length,1);
      return Response.json(route.protocol === 'google' ? {models:[{name:'models/model-a'}]} : {data:[{id:'model-a'}]});
    });
    assert.deepEqual(response.modelIds,['model-a']);
  }
  for (const providerId of ['minimax-cn','qwen-token-plan','cloudflare-workers-ai','azure','radius','openai-codex','typesafe']) {
    await assert.rejects(discoverModels({providerId,baseURL:'https://example.invalid/v1',apiKey:key},
      ()=>assert.fail('Unexpected destination')), {code:'VALIDATION_ERROR'});
  }
});

test('authenticated Host serves offline models by route and keeps provider identity across restart', async t=>{
  const dir = await realpath(await mkdtemp(join(tmpdir(),'aotui-provider-catalog-')));
  const root = join(dir,'space');
  let server = await startSettingsHost(root,native);
  t.after(async()=>{
    try {if (server) assert.ok(!(await server.close()).includes(key));}
    finally {await rm(dir,{recursive:true,force:true});}
  });
  async function api(path,body,status=200,token=server.token) {
    const response = await fetch(server.apiUrl+'/system/'+path,{method:body?'POST':'GET',
      headers:{'content-type':'application/json','x-aotui-local-token':token},body:body && JSON.stringify(body)});
    const text=await response.text();
    assert.ok(!text.includes(key));
    assert.equal(response.status,status,path+' '+text.slice(0,140));
    return JSON.parse(text);
  }
  await api('model-catalog/minimax-cn',null,403,'invalid');
  await api('model-catalog/unknown',null,404);
  for(const p of providers.filter(p=>p.unavailable)) {
    await api('model-profiles',{operationKey:p.id,providerId:p.id,modelId:'test',baseURL:'https://example.invalid/v1',apiKey:key},400);
  }
  const custom={providerId:'compatible',modelId:'custom',label:'Custom',baseURL:'https://gateway.invalid/v1'};
  for(const [i,reasoningEfforts] of [{},{off:null},{low:null},{high:key},{high:{messages:[]}}, {fake:'invalid'}].entries())
    await api('model-profiles',{...custom,operationKey:'bad-'+i,apiKey:key,reasoningEfforts},400);
  await api('model-profiles',{...custom,providerId:'compatible:google',operationKey:'alias',apiKey:key,
    reasoningEfforts:{max:'ultra'}},400);
  const reasoningEfforts={off:null,low:'small',max:'ultra'};
  const setup={...custom,operationKey:'custom-profile',apiKey:key,reasoningEfforts};
  const {profile:created}=await api('model-profiles',setup);
  assert.deepEqual((await api('model-profiles',setup)).profile,created);
  assert.deepEqual(created.reasoningLevels,['off','low','max']);
  assert.equal(created.defaultEffort,'off');
  const profiles=[created.profileId];
  for (const route of routes) {
    const {models} = await api('model-catalog/'+encodeURIComponent(route.id));
    assert.equal(models.length, route.count);
    const modelId = models[0]?.id ?? 'local-manual';
    const {profile} = await api('model-profiles',{operationKey:route.id,providerId:route.id,modelId,apiKey:key,baseURL:endpoint(route)});
    assert.equal(profile.providerId,route.id);
    assert.equal(profile.modelId,modelId);
    assert.equal(profile.baseURL,endpoint(route));
    profiles.push(profile.profileId);
  }
  assert.ok(!(await server.close()).includes(key));
  server = null;
  server = await startSettingsHost(root,[]);
  const status = await api('bootstrap-status');
  assert.deepEqual(status.modelProfiles.map(p=>p.profileId).sort(),profiles.sort());
  assert.ok(status.modelProfiles.every(p=>p.status==='valid'));
  assert.deepEqual(status.modelProfiles.find(p=>p.profileId===created.profileId),created);
  const edit={...custom,profileId:created.profileId,keepCredential:true,expectedLabel:custom.label,
    expectedRevision:created.configurationRevision};
  const {profile:changed}=await api('model-profiles',{...edit,operationKey:'edit',reasoningEfforts:{high:'strong'}});
  assert.deepEqual(changed.reasoningLevels,['high']);
  assert.equal(changed.configurationRevision,2);
  assert.equal(changed.defaultEffort,undefined);
  await api('model-profiles',{...edit,operationKey:'stale',reasoningEfforts:null},409);
  const {profile:reset}=await api('model-profiles',{...edit,operationKey:'reset',expectedRevision:2,reasoningEfforts:null});
  assert.equal(reset.reasoningLevels,undefined);
  assert.equal(reset.configurationRevision,3);
  assert.ok(!status.modelProviders.some(p=>p.id==='minimax-cn'));
  await api('model-catalog/minimax-cn',null,404);
  await api('model-profiles',{operationKey:'downgrade',providerId:'minimax-cn',modelId:'test',
    apiKey:key,baseURL:catalogRoute('minimax-cn').url},400);
});
