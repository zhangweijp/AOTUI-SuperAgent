// Node 24. Point at the Harness checkout and optionally its extracted pi-ai version.
// node scripts/generate-model-catalog.mjs <harness> [pi-ai] [--check]
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
// The original one-off Migration/ staging directory is not part of this repo.
const [checkout, installed] = process.argv.slice(2).filter(arg => arg !== '--check');
const source = join(checkout, 'packages/llm/llm-pi-ai');
const root = installed ?? join(source, 'node_modules/@earendil-works/pi-ai');
const { PROVIDER_DATA } = await import(pathToFileURL(join(source, 'src/provider-data.generated.ts')));
const read = file => JSON.parse(readFileSync(join(root, file), 'utf8'));
const pkg = read('package.json');
assert.equal(pkg.name, '@earendil-works/pi-ai');
assert.equal(pkg.version, '1.10.0');
const { MODELS } = await import(pathToFileURL(join(root, 'dist/models.generated.js')));
assert.deepEqual(Object.keys(MODELS).sort(), Object.keys(PROVIDER_DATA).sort());
const { generatedAt } = read('dist/providers/data/.manifest.json');
const providers = {};
for (const [id, {defaultBaseURL}] of Object.entries(PROVIDER_DATA)) {
  const groups = {};
  for (const model of Object.values(MODELS[id])) {
    assert.equal(model.type, 'chat');
    assert.equal(model.provider, id);
    const url = id === 'amazon-bedrock' ? 'https://bedrock-runtime.{region}.amazonaws.com' : model.baseUrl;
    const group = groups[model.api] ??= { url, models: [] };
    assert.equal(group.url, url);
    assert.ok(model.id && !/[\x00-\x1f\x7f]/.test(model.id));
    // Retain only display capabilities. Pricing, credentials and headers are not catalog defaults.
    const {name,contextWindow,maxTokens,reasoning,input} = model;
    group.models.push({id:model.id, name, contextWindow, maxTokens, reasoning, input});
  }
  providers[id] = {defaultBaseURL, groups};
}
const data = {version:pkg.version, generatedAt, providers};
const dest = new URL('../super-agent-host/src/model/catalog.generated.json', import.meta.url);
if (process.argv.includes('--check')) assert.deepEqual(JSON.parse(JSON.stringify(data)), JSON.parse(readFileSync(dest)), 'Host catalog differs from Harness');
else writeFileSync(dest, JSON.stringify(data)+'\n');
console.log(Object.keys(providers).length, 'providers,',Object.values(MODELS).reduce((n,models)=>n+Object.keys(models).length,0),'chat models');
