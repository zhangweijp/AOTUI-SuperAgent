import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelEndpoint, modelKeyFiles, publicProfile, readFreeTestCredential } from '../src/model/profiles.mjs';
import { eligibleFreeModel, selectFreeModel, freeModelInputLimits } from '../src/model/free-openrouter.mjs';

test('the profile vault returns a write-only reference and keeps an idempotent operation immutable', t => {
  const dir = mkdtempSync(join(tmpdir(), 'aotui-model-test-')); t.after(() => rmSync(dir, {recursive:true,force:true}));
  const vault = modelKeyFiles(dir);
  const ref = vault.put('operation-a','test-fixture-value');
  assert.equal(vault.put('operation-a','test-fixture-value'), ref);
  assert.equal(vault.resolve(ref), 'test-fixture-value');
  assert.equal(statSync(join(dir,'model-credentials',ref)).mode & 0o777, 0o600);
  assert.throws(() => vault.put('operation-a','different-fixture-value'), { code:'IDEMPOTENCY_CONFLICT' });
  const shown = publicProfile({profileId:'p',providerId:'openrouter',modelId:'model:free',credentialRef:ref},vault);
  assert.equal(shown.status,'valid'); assert.equal('credentialRef' in shown,false);
  assert.throws(() => vault.resolve('../other'),{code:'CREDENTIAL_UNAVAILABLE'});
  assert.throws(() => modelEndpoint('https://user:password@example.com/'),{code:'VALIDATION_ERROR'});
  const file = join(dir,'.env'); writeFileSync(file,'OPENROUTER_API_KEY=fixture-only\n',{mode:0o600});
  assert.equal(readFreeTestCredential(file),'fixture-only'); chmodSync(file,0o644);
  assert.throws(() => readFreeTestCredential(file),{code:'CREDENTIAL_UNAVAILABLE'});
});

test('free test selection rejects paid, unverified, tool-less and per-request charges', async () => {
  const model = { id:'example/tool:free', pricing:{prompt:'0', completion:'0'}, supported_parameters:['tools'] };
  assert.equal(eligibleFreeModel(model),true);
  assert.equal(freeModelInputLimits(model),undefined);
  assert.deepEqual(freeModelInputLimits({...model,context_length:16384,top_provider:{context_length:12000,max_completion_tokens:3000}}),
    {contextWindow:12000,maxOutputTokens:3000});
  for (const patch of [{id:'example/paid'}, {supported_parameters:[]}, {pricing:{prompt:'0',completion:'0',request:'0.01'}}, {pricing:{prompt:'',completion:'0'}}]) assert.equal(!!eligibleFreeModel({...model,...patch}),false);
  const fetchImpl = async () => Response.json({data:[model]});
  assert.equal(await selectFreeModel({modelId:model.id,fetchImpl}),model.id);
  await assert.rejects(selectFreeModel({modelId:'example/paid',fetchImpl}));
  await assert.rejects(selectFreeModel({modelId:'other:free',fetchImpl}));
});
