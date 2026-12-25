import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {provisionHostSpace} from '../src/storage/index.mjs';
import {startHostProcess} from '../src/launcher/index.mjs';
import {until,closeHost} from './fixtures/real-host.mjs';
import {scriptedCompanyNames} from './fixtures/office-company.mjs';

for(const native of [true,false,'cross']) test('composer selection reaches a real Host first send, persists, and leaves other agents alone '+(native==='cross'?'OpenRouter → OpenAI → Anthropic → Gemini → OpenRouter':native?'Messages':'Chat'),{timeout:40000},async()=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'composer-selection-')));
  const root=join(dir,'space'), descriptor=join(dir,'endpoint.json'), sent=[];
  provisionHostSpace(root);
  let host,api;
  async function start() {
    host=startHostProcess({root,entry:fileURLToPath(new URL('./fixtures/reasoning-host.mjs',import.meta.url)),
      args:['--data-dir',root,'--descriptor',descriptor]});
    host.child.on('message',m=>{if(m.type==='fixture.model')sent.push(native==='cross'?m:[m.model,m.effort])});
    const {apiUrl,token}=await until(()=>readFile(descriptor,'utf8').then(JSON.parse,()=>null),Boolean,'ready');
    api=async(path,body,rejected=false)=>{
      const response=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',body:JSON.stringify(body),
        headers:{'x-aotui-local-token':token,'content-type':'application/json'}});
      const data=await response.json();
      assert.equal(rejected?response.status>=400&&response.status<500:response.ok,true,JSON.stringify(data));
      return data;
    };
  }
  try {
    await start();
    const add=async(operationKey,modelId,apiKey='fictional-same-account')=>(await api('system/model-profiles',{
      operationKey,modelId,apiKey,providerId:native?'deepseek-official':'deepseek',baseURL:native?'https://api.deepseek.com/anthropic/v1':'https://api.deepseek.com'})).profile;
    const cross=native==='cross';
    const profile=async(providerId,modelId,baseURL)=>(await api('system/model-profiles',{
      operationKey:providerId,providerId,modelId,baseURL,apiKey:'fixture-'+providerId})).profile;
    const a=cross?await profile('openrouter','nvidia/nemotron-3.5-super-vl','https://openrouter.ai/api/v1'):await add('flash','deepseek-flash');
    const b=cross?await profile('openai','gpt-6-luna','https://api.openai.com/v1'):await add('pro','deepseek-v4-pro');
    const company=await api('companies',{operationKey:'team',name:'Sample',employeeNames:scriptedCompanyNames,modelProfileId:a.profileId});
    const prefix='tenants/'+company.tenantId;
    const org=()=>api(prefix+'/organization');
    const {chief}=await org();
    const employee=prefix+'/organization/employees/'+chief.employeeId;
    const state=async()=> (await api(employee)).profile.modelSwitch;
    const select=async(operationKey,target,reasoningEffort,denied=false)=>{
      const s=await state();
      return api(employee+'/model-switch',{operationKey,expectedControlRevision:s.controlRevision,
        expectedSwitchRevision:s.switchRevision,currentProfileId:s.currentProfileId,currentProfileRevision:s.currentProfileRevision,
        modelProfileId:target.profileId,expectedProfileRevision:target.configurationRevision,reasoningEffort},denied);
    };
    const send=async content=>{
      const path=prefix+'/chief/messages';
      const {message}=await api(path,{operationKey:content,content});
      await until(()=>api(path),r=>r.items.some(m=>m.messageId===message.messageId&&m.dispatchState==='handoff_completed'),'business send');
    };
    if(cross) {
      const claude=await profile('anthropic','claude-opus-4-6','https://api.anthropic.com/v1');
      const gemini=await profile('google','gemini-3.1-pro-preview','https://generativelanguage.googleapis.com/v1beta');
      await send('initial');
      await until(()=>sent,r=>r.length===1,'initial answer');
      for(const target of [b,claude,gemini,a]) {
        await select('choose-'+target.providerId,target);
        if(target===b){await closeHost(host);host=undefined;await start();}
        const count=sent.length;
        await send('next-'+target.providerId);
        await until(()=>sent,r=>r.length>count,'cross-provider response');
        const last=sent.at(-1);
        assert.equal(last.model,target.modelId);
        assert.ok(last.history);
        assert.equal((await state()).currentProfileId,target.profileId);
      }
      assert.deepEqual(sent.map(x=>x.model),[a,b,claude,gemini,a].map(x=>x.modelId));
      return;
    }
    const other=await add('second-account','deepseek-v4-pro','different-account');
    assert.deepEqual(a.reasoningLevels,['off','low','high','max']);
    assert.equal(a.defaultEffort,native?'high':'off');
    assert.deepEqual(b.reasoningLevels,native?a.reasoningLevels:['off','high','max']);
    await select('different-account',other,'max');
    assert.equal((await state()).targetProfileId,other.profileId);
    await select('invalid',b,native?'medium':'low',true);
    await select('choose',b,'max');
    assert.equal((await state()).targetEffort,'max');
    assert.deepEqual(sent,[]);
    await closeHost(host);host=undefined;
    await start();
    await send('first');
    assert.equal((await state()).currentEffort,'max');
    const employees=(await org()).employees;
    assert.ok(employees.length>1);
    for(const e of employees) assert.equal(e.modelProfile.profileId,e.employeeId===chief.employeeId?b.profileId:a.profileId);
    await select('change',b,'high');
    await send('second');
    assert.deepEqual(sent,[[b.modelId,'max'],[b.modelId,'high']]);
  } finally {
    if(host)await closeHost(host);
    await rm(dir,{recursive:true,force:true});
  }
});
