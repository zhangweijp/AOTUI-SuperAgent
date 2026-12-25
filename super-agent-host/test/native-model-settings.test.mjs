import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { modelCredentialRef } from '../src/model/profiles.mjs';
import { discoverModels } from '../src/model/discovery.mjs';
import { managedNativeProviders } from '../src/model/native-providers.mjs';
import { startSettingsHost } from './fixtures/model-settings-host.mjs';

const ids = ['anthropic', 'google'];
const secret = 'synthetic-native-key';
const rotated = 'replacement-native-key';
const draft = { apiKey: secret, baseURL: 'https://fixture.invalid/v1', operationKey: 'probe' };

test('driver probe is exact, independent and fails closed', () => {
  assert.deepEqual(managedNativeProviders({}), []);
  assert.deepEqual(managedNativeProviders({ supportsManagedNativeProvider: () => 'yes' }), []);
  assert.deepEqual(managedNativeProviders({ supportsManagedNativeProvider(id) {
    if (id === 'google') throw Error('unsupported');
    return true;
  } }), ['anthropic']);
});

test('native pagination has a shared budget and rejects malformed or reflected cursors', async () => {
  const probe = (providerId, fetch) => discoverModels({ ...draft, providerId }, fetch, ids);
  for (const [provider, body] of [
    ['anthropic', { models: {} }], ['anthropic', { data: [], has_more: true }],
    ['anthropic', { data: [], has_more: 'false' }], ['google', { data: [] }],
    ['google', { models: [], nextPageToken: {} }], ['google', { models: [], nextPageToken: secret }],
    ['google', { models: [], nextPageToken: 'a'.repeat(2049) }],
  ]) {
    let calls = 0;
    await assert.rejects(probe(provider, () => { calls++; return Response.json(body); }), { code: 'MODEL_LIST_UNSUPPORTED' });
    assert.equal(calls, 1);
  }
  for (const id of ids) {
    const page = cursor => id === 'google'
      ? { models: [{name:'models/demo'}], nextPageToken:cursor }
      : { data: [{id:'demo'}], has_more:true, last_id:cursor };
    let calls = 0;
    await assert.rejects(probe(id, () => { calls++; return Response.json(page('repeat')); }), { code:'MODEL_LIST_UNSUPPORTED' });
    assert.equal(calls, 2);
    const signals = new Set();
    let count = 0;
    assert.deepEqual(await probe(id, (url, options) => {
      signals.add(options.signal);
      return Response.json(page('cursor-' + ++count));
    }), { modelIds:['demo'], truncated:true });
    assert.equal(count, 10);
    assert.equal(signals.size, 1);
    let n = 0;
    await assert.rejects(probe(id, () => Response.json({ ...page(String(++n)), pad:' '.repeat(2 * 1024 * 1024) })),
      { code:'MODEL_LIST_UNSUPPORTED' });
    assert.equal(n, 2);
    for (const [status,code] of [[403,'MODEL_LIST_AUTH'], [429,'MODEL_LIST_LIMIT'], [503,'MODEL_LIST_UNAVAILABLE']]) {
      let first = true;
      await assert.rejects(probe(id, () => {
        if (first) { first = false; return Response.json(page('next')); }
        return new Response(secret, {status});
      }), err => err.code === code && !String(err).includes(secret));
    }
  }
});

for (const providerId of ids) test(providerId + ' native list, manual save, rotation, restart and downgrade', {timeout:30000}, async t => {
  const google = providerId === 'google';
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'native-settings-')));
  const root = join(dir, 'space');
  const keys = join(root, 'model-credentials');
  const traffic = [];
  const provider = createServer((req, res) => {
    traffic.push({ method:req.method, url:req.url, headers:req.headers });
    if (req.url.startsWith('/redirect/')) return res.writeHead(302, { location:'/leak' }).end();
    if (req.url.startsWith('/reject/')) return res.writeHead(google ? 400 : 401).end(JSON.stringify({
      error:{message:secret, details:[{reason:'API_KEY_INVALID'}]},
    }));
    const second = req.url.includes(google ? 'pageToken=' : 'after_id=');
    const data = google
      ? second ? { models:[{name:'models/one'}, {name:'models/two'}] }
        : { models:[{name:'models/one',supportedGenerationMethods:['generateContent']},
          {name:'models/embedding',supportedGenerationMethods:['embedContent']}, {name:'models/' + secret},
          {name:'models/../bad'}, null], nextPageToken:'opaque+/=&key' }
      : second ? { data:[{id:'one'}, {id:'two'}], has_more:false }
        : { data:[{id:secret}, {id:'one'}, null], has_more:true, last_id:'one' };
    res.end(JSON.stringify(data));
  });
  let host;
  const safe = value => assert.doesNotMatch(value, /synthetic-native-key|replacement-native-key|credentialRef/);
  t.after(async () => {
    provider.closeAllConnections();
    provider.close();
    if (host) safe(await host.close());
    await rm(dir, {recursive:true, force:true});
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const origin = 'http://127.0.0.1:' + provider.address().port;
  const baseURL = origin + (google ? '/v1beta' : '/v1');
  const input = { ...draft, providerId, baseURL };
  const request = async (body, status = 200, discover = false) => {
    const path = !body ? 'bootstrap-status' : 'model-profiles' + (discover ? '/discover' : '');
    const response = await fetch(host.apiUrl + '/system/' + path, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { 'content-type':'application/json', 'x-aotui-local-token':host.token },
    });
    const text = await response.text();
    safe(text);
    assert.equal(response.status, status, text);
    return JSON.parse(text);
  };
  async function restart(allowed) {
    if (host) safe(await host.close());
    host = await startSettingsHost(root, allowed);
    const bootstrap = await request();
    assert.deepEqual(bootstrap.managedNativeProviderIds, allowed);
    return bootstrap.modelProfiles;
  }
  const manual = { ...input, modelId:google ? 'models/manual' : 'manual', label:'First', operationKey:'save' };
  assert.deepEqual(await restart([]), []);
  await request({ ...input, managedNativeProviderIds:ids }, 400, true);
  await request(manual, 400);
  assert.equal(traffic.length, 0);
  assert.deepEqual(await restart([providerId]), []);
  await request({ ...input, baseURL:origin + '/' + secret }, 400, true);
  const listPath = google ? '/v1beta/models?pageSize=1000' : '/v1/models?limit=1000';
  for (const [path, status, code] of [['reject',422,'MODEL_LIST_AUTH'],['redirect',502,'MODEL_LIST_UNAVAILABLE']]) {
    const reply = await request({ ...input, baseURL:origin + '/' + path + new URL(baseURL).pathname }, status, true);
    assert.equal(reply.error.code, code);
  }
  assert.deepEqual(await request(input, 200, true), {modelIds:['one','two'],truncated:false});
  assert.deepEqual(traffic.map(r => r.url), ['/reject' + listPath, '/redirect' + listPath, listPath,
    listPath + (google ? '&pageToken=opaque%2B%2F%3D%26key' : '&after_id=one')]);
  for (const {method, headers} of traffic) {
    assert.equal(method, 'GET');
    assert.equal(headers.authorization, undefined);
    assert.equal(headers['x-aotui-local-token'], undefined);
    assert.equal(headers['x-api-key'], google ? undefined : secret);
    assert.equal(headers['anthropic-version'], google ? undefined : '2023-06-01');
    assert.equal(headers['x-goog-api-key'], google ? secret : undefined);
  }
  for (const bad of [{modelId:'models/../bad'}, {label:secret}, {apiKey:'bad key'}, {modelId:secret}])
    await request({...manual, ...bad}, 400);
  assert.deepEqual(await readdir(keys), []);
  const {profile} = await request(manual);
  assert.equal(profile.modelId, 'manual');
  assert.equal(profile.baseURL, baseURL);
  assert.equal(profile.providerId, providerId);
  assert.deepEqual((await request(manual)).profile, profile);
  const edit = { ...manual, modelId:'manual', profileId:profile.profileId, operationKey:'rename', label:'Renamed',
    expectedRevision:1, expectedLabel:profile.label, keepCredential:true, apiKey:undefined };
  await request({...edit, label:secret}, 400);
  const renamed = (await request(edit)).profile;
  assert.equal(renamed.configurationRevision, 1);
  assert.equal((await readdir(keys)).length, 1);
  const rotate = { ...edit, operationKey:'rotate', keepCredential:undefined, apiKey:rotated };
  await request(rotate, 409);
  assert.equal((await readdir(keys)).length, 1);
  rotate.expectedLabel = renamed.label;
  const updated = (await request(rotate)).profile;
  assert.equal(updated.configurationRevision, 2);
  assert.deepEqual((await request(rotate)).profile, updated);
  assert.deepEqual(await restart(ids), [updated]);
  assert.deepEqual(await restart([]), [updated]);
  await request({ ...manual, operationKey:'blocked' }, 400);
  const legacy = await request({ ...edit, label:'Legacy', expectedRevision:2, expectedLabel:'Renamed', operationKey:'legacy' });
  assert.equal(legacy.profile.label, 'Legacy');
  assert.equal(traffic.length, 4);
  safe(await host.close());
  host = undefined;
  const db = new Database(join(root, 'host.sqlite'), { readonly:true });
  try {
    const record = db.prepare('SELECT * FROM modelProfiles WHERE profileId=?').get(profile.profileId);
    assert.equal(record.credentialRef, modelCredentialRef(rotate.operationKey));
    assert.equal(record.modelId, 'manual');
    assert.equal(record.revision, 2);
  } finally { db.close(); }
  const values = [];
  for (const file of await readdir(keys)) {
    assert.equal((await stat(join(keys,file))).mode & 0o777, 0o600);
    values.push(await readFile(join(keys,file), 'utf8'));
  }
  assert.deepEqual(values.sort(), [secret, rotated].sort());
  for (const file of await readdir(root)) {
    if (file.startsWith('host.sqlite')) {
      const bytes = await readFile(join(root,file));
      assert.ok(!bytes.includes(secret) && !bytes.includes(rotated));
    }
  }
});
