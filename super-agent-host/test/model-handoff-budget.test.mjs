import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelKeyFiles } from '../src/model/profiles.mjs';
import { handoffBudget } from '../src/model/handoff.mjs';

test('handoff budget: only the attested current recipient, actual envelope and total output reserve fit', t=>{
  const root=mkdtempSync(join(tmpdir(),'sa-handoff-budget-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const vault=modelKeyFiles(root);
  const profile={providerId:'compatible',modelId:'model',baseURL:'http://127.0.0.1:33445/v1',profileId:'target',revision:4};
  const {revision,...recipient}=profile;
  const record={...recipient,configurationRevision:revision,wirePolicy:'compatible-chat-utf8-total-v1',
    contextWindow:16000,maxInputTokens:15000,maxOutputTokens:256,validUntilMs:Date.now()+60000};
  const file=join(root,'model-handoff-limits.json');
  const write=patch=>writeFileSync(file,JSON.stringify({...record,...patch}),{mode:0o600});
  const limits=()=>vault.handoffLimits(profile);
  assert.equal(limits(),null);
  assert.throws(()=>handoffBudget('model','hello',limits()),/未核实/);
  for(const changed of [{profileId:'wrong'},{configurationRevision:3},{providerId:'other'},
    {baseURL:'http://127.0.0.1:33445/other'},{modelId:'other'},{wirePolicy:'unknown'},
    {validUntilMs:Date.now()-1},{maxInputTokens:0},{maxOutputTokens:16000},{maxInputTokens:0.5},{extra:true}]) {
    write(changed);
    assert.equal(limits(),null);
  }
  write({});
  const input='中文\n🙂"'.repeat(480);
  const {wire,budget}=handoffBudget('model',input,limits());
  const {estimated,outputReserved}=budget;
  assert.equal(estimated,Buffer.byteLength(wire)+Math.ceil(Buffer.byteLength(wire)*0.05)+16);
  assert.equal(JSON.parse(wire).max_tokens,outputReserved);
  assert.ok(estimated>Buffer.byteLength(input));
  write({maxInputTokens:estimated,contextWindow:estimated+outputReserved});
  assert.equal(handoffBudget('model',input,limits()).budget.inputLimit,estimated);
  for(const change of [{maxInputTokens:estimated-1},{contextWindow:estimated+outputReserved-1}]) {
    write(change);
    assert.throws(()=>handoffBudget('model',input,limits()),/预留输出/);
  }
  chmodSync(file,0o644);
  assert.equal(limits(),null);
});
