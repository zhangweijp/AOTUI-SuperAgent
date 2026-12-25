import assert from 'node:assert/strict';
import test from 'node:test';
import {catalogRoute,providerDirectory} from '../src/model/provider-catalog.mjs';
import {defaultEffort,reasoningChoice,reasoningLevels} from '../src/model/reasoning.mjs';

test('Harness official DeepSeek Messages profiles share the native modelInfo and serialize contract',()=>{
  const route=providerDirectory(['anthropic','google']).find(p=>p.id==='deepseek').routes[0];
  assert.equal(route.id,'deepseek-official');
  assert.equal(route.url,'https://api.deepseek.com/anthropic/v1');
  for(const modelId of ['deepseek-flash','deepseek-v4-pro']){
    const profile={providerId:route.id,modelId,baseURL:route.url};
    assert.equal(defaultEffort(profile),'high');
    assert.deepEqual(reasoningLevels(profile),['off','low','high','max']);
    assert.deepEqual(reasoningChoice(profile),{thinking:{type:'enabled'},output_config:{effort:'high'}});
    assert.deepEqual(reasoningChoice(profile,'off'),{thinking:{type:'disabled'}});
    for(const effort of ['low','high','max'])
      assert.deepEqual(reasoningChoice(profile,effort),{thinking:{type:'enabled'},output_config:{effort}});
    assert.throws(()=>reasoningChoice(profile,'medium'));
    assert.deepEqual(reasoningLevels({...profile,baseURL:'https://elsewhere.invalid'}),[]);
  }
});

test('each offered model uses controls for its own adapter and keeps the original default',()=>{
  const fields={
    chat:['thinking','reasoning','reasoning_effort','enable_thinking','chat_template_args','chat_template_kwargs','thinking_token_budget','thinking_budget_tokens'],
    google:['thinkingConfig'],anthropic:['thinking','output_config'],responses:['reasoning'],
  };
  for(const provider of providerDirectory(['anthropic','google'])) for(const r of provider.routes)
    for(const m of catalogRoute(r.id).models){
      const profile={providerId:r.id,modelId:m.id,baseURL:r.url.replaceAll(/\{\w+\}/g,'fixture')};
      const levels=reasoningLevels(profile);
      assert.equal(levels.length>0,!!m.reasoning,r.id+'/'+m.id);
      if(!levels.length) continue;
      assert.ok(m.reasoning);
      assert.deepEqual(reasoningChoice(profile),reasoningChoice(profile,defaultEffort(profile)??'default'));
      for(const level of [...levels,'default']) {
        const choice=reasoningChoice(profile,level);
        assert.ok(Object.keys(choice).every(k=>fields[r.protocol].includes(k)),r.id+'/'+m.id+' '+level);
      }
    }
});
