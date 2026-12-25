import Database from 'better-sqlite3';
import * as schema from '../../src/storage/schema.mjs';
import { registryMethods } from '../../src/storage/registry.mjs';
import { attentionMethods } from '../../src/storage/attention.mjs';
import { checkpointMethods } from '../../src/storage/checkpoints.mjs';
import { journalMethods } from '../../src/storage/journal.mjs';

export function storeFixture(profile = {providerId:'local',modelId:'test-format',baseURL:'http://fixture.invalid/v1'}) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON'); db.exec(schema.mainSchema);
  for (const key of Object.keys(schema).filter(k => /^v[0-9]+$/.test(k)).sort((a,b) => Number(a.slice(1))-Number(b.slice(1)))) db.exec(schema[key]);
  db.prepare('INSERT INTO hostMeta VALUES(1,?,?,0,0)').run('test-space','test-pair');
  const storeAt = hostEpoch => {
    db.prepare('INSERT INTO hostRuns(hostEpoch,launchId,parentPid,childPid,startedAtMs) VALUES(?,?,?,?,?)')
      .run(hostEpoch,'test-launch-'+hostEpoch,1,2,Date.now());
    const tx = fn => db.transaction(() => fn(db)).immediate();
    const internal = { hostEpoch, write: tx, finish: tx, read: fn => fn(db) };
    return { hostEpoch, ...registryMethods(internal), ...attentionMethods(internal), ...journalMethods(internal), ...checkpointMethods(internal) };
  };
  const store = storeAt(1);
  store.putModelProfile({ operationKey:'test-profile',profileId:'test-profile',...profile,credentialRef:'fixture:test' });
  const binding = store.ensureAgentBinding({ tenantId:'test-company', agentId:'test-agent', name:'Chief', instructions:'Work from current records.',
    modelProfileId:'test-profile', installationId:'office', appDefinitionId:'office-test' });
  return { db, store, storeAt, binding };
}
