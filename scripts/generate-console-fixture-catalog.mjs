// Produce only the renderer's public catalog contracts. No Host/Driver imports
// in the console bundle, no credentials, no network or inference requests.
import { readFileSync, writeFileSync } from 'node:fs';
import { buildRoutes } from '../super-agent-host/src/model/catalog-routes.mjs';
import reasoning from '../super-agent-host/src/model/reasoning-levels.json' with {type:'json'};

const {entries, routes} = buildRoutes(reasoning);
const models = {};
const defaults = {};
for (const [id, route] of routes) {
  models[id] = route.models;
  const policies = [];
  for (const model of route.models) {
    const index = reasoning.providers[id]?.[model.id];
    const policy = id === 'deepseek-official' ? reasoning.native : reasoning.policies[index];
    if (policy) policies.push([model.id, {
      reasoningLevels: Object.keys(policy.levels).filter(key => key !== 'default'),
      defaultEffort: policy.defaultEffort,
    }]);
  }
  if (policies.length) defaults[id] = Object.fromEntries(policies);
}
const result = JSON.stringify({entries, models, defaults}) + '\n';
const file = new URL('../apps/human-console/src/renderer/services/fixture-catalog.generated.json', import.meta.url);
if (process.argv.includes('--check')) {
  if (readFileSync(file,'utf8') !== result) throw Error('Stale fixture catalog. Run node scripts/generate-console-fixture-catalog.mjs');
} else {
  writeFileSync(file, result);
}
console.log(entries.filter(e=>e.routes.length).length,'selectable entries,',routes.size,'routes,',Object.values(models).flat().length,'catalog rows');
