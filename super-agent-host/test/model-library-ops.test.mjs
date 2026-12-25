import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { createCompanies } from '../src/human-api/companies.mjs';
import { modelKeyFiles } from '../src/model/profiles.mjs';
import { registryMethods } from '../src/storage/registry.mjs';
import * as schema from '../src/storage/schema.mjs';

function makeHarness(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aotui-model-lib-'));
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(schema.mainSchema);
  for (let version = 2; version <= 11; version++) db.exec(schema['v' + version]);
  db.exec("INSERT INTO hostRuns (hostEpoch,launchId,parentPid,childPid,startedAtMs) VALUES(1,'launch',1,2,1)");
  const store = registryMethods({
    read: (fn) => fn(db),
    write: (fn) => db.transaction(() => fn(db)).immediate(),
    finish: () => {},
    hostEpoch: 1,
  });
  const vault = modelKeyFiles(dir);
  const api = createCompanies({
    store,
    office: {},
    vault,
    events: { invalidate() {} },
    driver: {},
  });
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store, vault, api };
}

test('deleteModelProfile removes unused profile and cleans up unreferenced vault key', (t) => {
  const { store, vault, api } = makeHarness(t);

  const saved = api.modelProfile({}, {}, {
    operationKey: 'create-1',
    providerId: 'compatible',
    modelId: 'demo-a',
    baseURL: 'https://example.invalid/v1',
    apiKey: 'secret-key-alpha',
  });
  const refA = store.getModelProfile(saved.profile.profileId).credentialRef;
  assert.equal(vault.available(refA), true);

  // Sibling profile reuses credential without sending apiKey again.
  const sibling = api.modelProfile({}, {}, {
    operationKey: 'create-2',
    providerId: 'compatible',
    modelId: 'demo-b',
    baseURL: 'https://example.invalid/v1',
    credentialSourceProfileId: saved.profile.profileId,
  });
  const refB = store.getModelProfile(sibling.profile.profileId).credentialRef;
  assert.equal(refB, refA);

  // Mismatched endpoint rejects credential reuse.
  assert.throws(
    () => api.modelProfile({}, {}, {
      operationKey: 'create-bad',
      providerId: 'compatible',
      modelId: 'demo-c',
      baseURL: 'https://evil.invalid/v1',
      credentialSourceProfileId: saved.profile.profileId,
    }),
    { code: 'VALIDATION_ERROR' },
  );

  // Mismatched endpoint rejects discoverModels using sourceProfileId.
  assert.throws(
    () => api.discoverModels({}, {}, {
      operationKey: 'disc-bad',
      providerId: 'compatible',
      baseURL: 'https://evil.invalid/v1',
      sourceProfileId: saved.profile.profileId,
    }),
    { code: 'VALIDATION_ERROR' },
  );

  // Deleting first profile keeps shared credential alive for sibling.
  const del1 = api.deleteModelProfile({ profileId: saved.profile.profileId }, {}, { operationKey: 'del-1' });
  assert.equal(del1.deleted, true);
  assert.equal(del1.hasValidModelProfile, true);
  assert.equal(vault.available(refA), true);

  // Deleting last referencing profile removes the vault file too.
  const del2 = api.deleteModelProfile({ profileId: sibling.profile.profileId }, {}, { operationKey: 'del-2' });
  assert.equal(del2.deleted, true);
  assert.equal(del2.hasValidModelProfile, false);
  assert.equal(vault.available(refA), false);
  assert.deepEqual(store.listModelProfiles(), []);
});

test('deleteModelProfile refuses when profile is referenced by an agent', (t) => {
  const { store, api } = makeHarness(t);

  const saved = api.modelProfile({}, {}, {
    operationKey: 'create-bound',
    providerId: 'compatible',
    modelId: 'demo-bound',
    baseURL: 'https://example.invalid/v1',
    apiKey: 'secret-key-beta',
  });
  store.ensureAgentBinding({
    tenantId: 'tenant-1',
    agentId: 'agent-1',
    desktopId: 'desktop-1',
    name: 'Nova',
    instructions: '',
    modelProfileId: saved.profile.profileId,
    enabled: true,
    installationId: 'office',
    appDefinitionId: 'office',
    incarnationId: 'inc-1',
    grantId: 'grant-1',
    principalId: 'principal-1',
  });

  assert.throws(
    () => api.deleteModelProfile({ profileId: saved.profile.profileId }, {}, { operationKey: 'del-bound' }),
    { code: 'HOST_CONFLICT' },
  );
  assert.equal(store.listModelProfiles().length, 1);
});
