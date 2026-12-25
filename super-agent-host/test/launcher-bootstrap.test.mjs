import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const launcher = fileURLToPath(new URL('../src/desktop-launch.mjs', import.meta.url));

async function start(parent) {
  const descriptor = join(parent, 'human-api.json');
  const child = spawn(process.execPath, [launcher, '--data-dir', join(parent, 'space'), '--descriptor', descriptor, '--free-model-test'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exit = once(child, 'exit');
  let diagnostics = '';
  child.stderr.on('data', s => { diagnostics += s.toString().slice(0, 256); });
  const timer = AbortSignal.timeout(15000);
  try {
    const result = await Promise.race([once(child.stdout, 'data', { signal: timer }).then(([b]) => b.toString()), exit.then(() => { throw new Error('Launcher exited: ' + diagnostics); })]);
    assert.equal(result, 'ready\n');
    assert.equal((await stat(descriptor)).mode & 0o777, 0o600);
    const { apiUrl, token } = JSON.parse(await readFile(descriptor, 'utf8'));
    return {
      async call(path, body, credential = token) {
        const res = await fetch(apiUrl + '/' + path, {
          method: body ? 'POST' : 'GET',
          headers: { 'content-type': 'application/json', 'x-aotui-local-token': credential },
          ...(body && { body: JSON.stringify(body) }),
        });
        return { status: res.status, data: await res.json() };
      },
      async close() { child.kill('SIGTERM'); assert.equal((await exit)[0], 0, diagnostics); },
    };
  } catch (e) { child.kill(); await exit; throw e; }
}

test('bootstrap-status returns launcherSummaries without mutating companies entries', { timeout: 45000 }, async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'aotui-launcher-boot-')));
  let server;
  try {
    server = await start(parent);
    const execProf = (await server.call('system/model-profiles', {
      operationKey: 'exec-prof',
      providerId: 'fixture-local',
      modelId: 'fast-model',
      baseURL: 'http://127.0.0.1:1/v1',
      apiKey: 'synthetic-exec-key',
    })).data.profile;
    const planProf = (await server.call('system/model-profiles', {
      operationKey: 'plan-prof',
      providerId: 'fixture-local',
      modelId: 'reason-model',
      baseURL: 'http://127.0.0.1:1/v1',
      apiKey: 'synthetic-plan-key',
    })).data.profile;

    const single = await server.call('companies', {
      operationKey: 'co-single',
      name: '单模型伙伴',
      overview: '共用模型',
      modelProfileId: execProf.profileId,
      employeeNames: { companyHead: '单模', orgDesignHead: '林', generalExecutor: '元' },
    });
    const dual = await server.call('companies', {
      operationKey: 'co-dual',
      name: '双模型伙伴',
      overview: '规划执行分离',
      modelProfileId: execProf.profileId,
      roleModelProfileIds: { companyHead: planProf.profileId, orgDesignHead: planProf.profileId },
      employeeNames: { companyHead: '双模', orgDesignHead: '苏', generalExecutor: '顾' },
    });

    assert.equal(single.data.status, 'ready', JSON.stringify(single.data));
    assert.equal(dual.data.status, 'ready', JSON.stringify(dual.data));

    const singleOrg = (await server.call(`tenants/${single.data.tenantId}/organization`)).data;
    const dualOrg = (await server.call(`tenants/${dual.data.tenantId}/organization`)).data;
    const boot = (await server.call('system/bootstrap-status')).data;

    assert.deepEqual(boot.companies.find(c => c.tenantId === single.data.tenantId), singleOrg.tenant);
    assert.deepEqual(boot.companies.find(c => c.tenantId === dual.data.tenantId), dualOrg.tenant);

    const sSum = boot.launcherSummaries[single.data.tenantId];
    const dSum = boot.launcherSummaries[dual.data.tenantId];
    assert.ok(sSum);
    assert.ok(dSum);

    assert.equal(sSum.chiefDisplayName, '单模');
    assert.equal(sSum.executionModel.modelId, 'fast-model');
    assert.equal(sSum.planningModel.modelId, 'fast-model');
    assert.equal(sSum.activeTaskCount, 0);
    assert.equal(sSum.pendingReviewCount, 0);
    assert.deepEqual(sSum.connectedChannels, []);
    assert.equal(sSum.chiefOperationalControl.paused, false);

    assert.equal(dSum.chiefDisplayName, '双模');
    assert.equal(dSum.executionModel.modelId, 'fast-model');
    assert.equal(dSum.planningModel.modelId, 'reason-model');

    assert.ok(!JSON.stringify(boot).includes('synthetic-exec-key'));
    assert.ok(!JSON.stringify(boot).includes('synthetic-plan-key'));
  } finally {
    try { await server?.close(); } finally { await rm(parent, { recursive: true, force: true }); }
  }
});
