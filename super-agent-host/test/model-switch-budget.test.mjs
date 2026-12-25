import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelKeyFiles } from '../src/model/profiles.mjs';
import { switchProof, checkSwitchWire } from '../src/model/switch.mjs';

test('optional legacy limits are checked and fit the unabridged tool and history envelope, not just the last message',t=>{
  const root=mkdtempSync(join(tmpdir(),'sa-switch-budget-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const vault=modelKeyFiles(root), key='synthetic-local-account';
  const baseURL='http://127.0.0.1:33445/v1', providerId='compatible';
  const a={baseURL,providerId,modelId:'a',profileId:'first',revision:2,credentialRef:vault.put('a',key)};
  const b={...a,modelId:'b',profileId:'second',revision:5,credentialRef:vault.put('b',key)};
  const record={baseURL,providerId,sourceProfileId:a.profileId,sourceRevision:a.revision,sourceModelId:a.modelId,
    targetProfileId:b.profileId,targetRevision:b.revision,targetModelId:b.modelId,
    credentialSha256:createHash('sha256').update(key).digest('hex'),wirePolicy:'same-recipient-compatible-chat-tools-utf8-v1',
    contextWindow:32000,maxInputTokens:31000,maxOutputTokens:256,validUntilMs:Date.now()+60000};
  const file=join(root,'model-switch-limits.json');
  const write=(...rows)=>writeFileSync(file,JSON.stringify(rows.map(patch=>({...record,...patch}))),{mode:0o600});
  const proof=()=>switchProof(vault,a,b);
  assert.equal(proof().contextWindow,undefined);
  for (const bad of [{targetRevision:6},{sourceRevision:3},{validUntilMs:1},{wirePolicy:'compatible-chat-utf8-total-v1'},
    {maxInputTokens:0},{contextWindow:256},{targetModelId:'other'},{credentialSha256:'wrong'},{unknown:true}]) {
    write(bad);assert.equal(proof().contextWindow,undefined);
  }
  write({},{});assert.equal(proof().contextWindow,undefined);
  write({});
  const limits=proof();
  assert.notEqual(switchProof(vault,a,{...b,credentialRef:vault.put('other','other-account')}).proofDigest,limits.proofDigest);
  assert.throws(()=>switchProof(vault,a,{...b,baseURL:baseURL+'/other'},limits.proofDigest),/变化/);
  const body={model:b.modelId,max_tokens:256,messages:[{role:'system',content:'Current instructions'},
    {role:'assistant',content:null,tool_calls:[{id:'k',type:'function',function:{name:'read',arguments:'{}'}}]},
    {role:'tool',tool_call_id:'k',content:'前轮凭据 original result 🙂'.repeat(360)},{role:'user',content:'继续'}],
    tools:[{type:'function',function:{name:'read',parameters:{type:'object'}}}]};
  const check=(patch={},payload=body)=>checkSwitchWire(JSON.stringify(payload),b.modelId,{...limits,...patch});
  const {estimated}=check();
  const bytes=Buffer.byteLength(JSON.stringify(body));
  assert.equal(estimated,bytes+Math.ceil(bytes*0.05)+40);
  assert.equal(check({contextWindow:estimated+256,maxInputTokens:estimated}).inputLimit,estimated);
  for (const patch of [{contextWindow:estimated+255},{maxInputTokens:estimated-1}])
    assert.throws(()=>check(patch),/输入上界/);
  assert.throws(()=>check({},{...body,max_tokens:255}),/编码/);
  assert.throws(()=>check({},{...body,messages:[{role:'user',content:[{type:'image_url'}]}]}),/编码/);
  assert.throws(()=>check({},{...body,messages:[{role:'assistant',content:'Transcript',audio:{id:'legacy'}}]}),/编码/);
  assert.throws(()=>check({},{...body,messages:[{role:'assistant',content:null,tool_calls:[{type:'custom'}]}]}),/编码/);
  write({maxOutputTokens:512});
  assert.throws(()=>switchProof(vault,a,b,limits.proofDigest),/变化/);
  chmodSync(file,0o644);
  assert.equal(proof().contextWindow,undefined);
});
