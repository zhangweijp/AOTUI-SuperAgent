import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { native, openMemory, projection } from './fixtures/memory-actions.mjs';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';

const memoryListed = packet => /installation_id: memory\b/.test(projection(packet));
const toolsInclude = (packet, name) => packet.wire.tools.some(tool => tool.function.name === name);

test('an actual Office request grants Memory only after approval and a new approval cannot restore revoked use', {
  timeout: 85000,
}, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'aotui-app-approval-journey-')));
  const root = join(dir, 'space'), descriptor = join(dir, 'endpoint.json');
  const launcher = fileURLToPath(new URL('../src/desktop-launch.mjs', import.meta.url));
  const model = scriptedActors();
  const { chief, executor } = model;
  model.server.listen(0, '127.0.0.1');
  await once(model.server, 'listening');
  let host, exited, http, stage = 'startup', stderr = '';

  async function start() {
    host = spawn(process.execPath, [launcher, '--data-dir', root, '--descriptor', descriptor], { stdio: ['ignore', 'pipe', 'pipe'] });
    exited = once(host, 'exit');
    host.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-4000); });
    await Promise.race([once(host.stdout, 'data', { signal: AbortSignal.timeout(12000) }),
      exited.then(() => { throw new Error(stderr); })]);
    const { apiUrl, token } = JSON.parse(await readFile(descriptor));
    http = async (path, body) => {
      const response = await fetch(apiUrl + '/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'x-aotui-local-token': token, 'content-type': 'application/json' },
        ...(body && { body: JSON.stringify(body) }),
      });
      const payload = await response.json();
      assert.equal(response.status, 200, JSON.stringify(payload));
      return payload;
    };
  }

  async function stop() {
    if (!host) return;
    const child = host;
    host = undefined;
    child.kill('SIGTERM');
    const [code] = await bounded(exited, 'Host release', 12000).catch(async error => {
      child.kill('SIGKILL');
      await exited;
      throw error;
    });
    assert.equal(code, 0, stderr);
  }

  try {
    await start();
    const { profile } = await http('system/model-profiles', { operationKey: 'model', providerId: 'compatible', modelId: 'fixture',
      baseURL: 'http://127.0.0.1:' + model.server.address().port + '/v1', apiKey: 'only-for-loopback' });
    const modelProfileId = profile.profileId;
    const { tenantId } = await http('companies', { operationKey: 'company', name: 'App approval journey', overview: 'Synthetic evidence.',
      modelProfileId, employeeNames: { companyHead: 'Chief', orgDesignHead: 'Router', generalExecutor: 'Executor' } });
    const request = (path, body) => http('tenants/' + tenantId + '/' + path, body);
    const org = await request('organization');
    const staff = org.employees.find(employee => employee.name === 'Executor');
    await request('organization/employees', { operationKey: 'keep-original-position', positionId: staff.positionId,
      name: 'Peer', modelProfileId });
    const target = await request('organization/employees', { operationKey: 'new-position', unitId: staff.unitId,
      name: 'Other Reviewer', positionName: 'Alternate verifier', positionBrief: 'Check additional records.', modelProfileId });
    const governance = async () => (await request('governance/host')).agents.find(agent => agent.agentId === staff.agentId);
    const requests = state => request('organization/app-requests?employeeId=' + staff.employeeId + '&state=' + state);
    const label = 'Executor · memory';
    const privateNote = 'SYNTHETIC PRIVATE APPROVAL NOTE 9E6B';
    const ask = async (operationKey, title) => {
      await request('chief/messages', { operationKey, content: 'Assign the selected synthetic record to Executor.' });
      await chief.demand('Owner');
      await chief.step('Home', 'create_task', packet => ({ operation_key: operationKey + '-assign', title,
        brief: 'Verify one authorized synthetic record.', internal_only: true, assignee: packet.ref('Home', 'Executor') }),
      { refs: ['assignee'] });
      await chief.finish();
    };
    const decide = async (operationKey, decision, reason) => {
      await chief.demand(label);
      await chief.open('Home', label);
      const [reply] = await chief.step('AppRequestDetail', 'decide_app',
        () => ({ operation_key: operationKey, decision, ...(reason && { reason }) }), { name: label + ' · pending approval' });
      assert.equal(JSON.parse(reply.content).state, decision === 'approve' ? 'approved' : 'rejected');
      await chief.finish();
    };

    stage = 'the applicant requests Memory using a real Office tool';
    await ask('before-request', 'Original records');
    await executor.demand('Original records');
    assert.equal(memoryListed(await executor.take()), false);
    await executor.step('Home', 'request_app', () => ({ operation_key: 'request-memory', app_id: 'memory',
      reason: 'Preserve verified work notes while reviewing records.' }));
    assert.equal(memoryListed(await executor.take()), false);
    await executor.finish();
    const [pending] = await requests('pending_approval');
    assert.equal(pending.currentApproverEmployeeId, org.chief.employeeId);
    assert.ok(!(await governance()).appGrants.some(grant => grant.installationId === 'memory'));

    stage = 'the actual manager decision makes only the requester equipped';
    await decide('initial-approval', 'approve');
    const [approved] = await requests('approved');
    assert.equal(approved.requestId, pending.requestId);
    assert.equal(approved.decidedByEmployeeId, org.chief.employeeId);
    const originalGrant = (await governance()).appGrants.find(grant => grant.installationId === 'memory');
    assert.equal(originalGrant.status, 'active');
    await executor.demand(label);
    assert.equal(memoryListed(await executor.take()), true);
    await openMemory(executor);
    await native(executor, 'MemoryHome', 'write', { content: privateNote, reason: 'Retain verified synthetic notes.', keywords: ['approval'] });
    await executor.finish();

    stage = 'the same employee loses use during transfer and cold-starts into reconfirmation';
    const moved = await request('organization/employees/' + staff.employeeId + '/position-transfer', {
      operationKey: 'move-for-reconfirmation', targetPositionId: target.positionId, expectedEmployeeRevision: staff.revision,
    });
    assert.deepEqual(moved.reconfirmationRequiredAppIds, ['memory']);
    const [reconfirm] = await requests('needs_reconfirmation');
    assert.equal(reconfirm.priorApprovalId, approved.requestId);
    await executor.demand(label);
    const suspended = await executor.take();
    assert.equal(memoryListed(suspended), false);
    assert.ok(!JSON.stringify(suspended.wire).includes(privateNote));
    await executor.finish();
    await stop();
    await start();
    await ask('after-cold-review', 'Verification after restart');
    await executor.demand('Verification after restart');
    const next = await executor.take();
    assert.equal(memoryListed(next), false);
    assert.ok(!JSON.stringify(next.wire).includes(privateNote));
    assert.equal(toolsInclude(next, 'memory-MemoryHome-write'), false);
    await executor.open('Home', label);
    await executor.step('AppRequestDetail', 'reconfirm_app', () => ({ operation_key: 'reconfirm-memory',
      reason: 'Carry authorized verification notes into my current position.' }), { name: label + ' · needs reconfirmation' });
    await executor.finish();
    await chief.demand(label);
    await chief.finish();
    await stop();
    await start();
    assert.equal((await requests('pending_approval'))[0].requestId, reconfirm.requestId);

    stage = 'a technical revocation remains effective after the business approval';
    const beforeRevoke = await governance();
    const retained = beforeRevoke.appGrants.find(grant => grant.installationId === 'memory');
    assert.equal(retained.grantId, originalGrant.grantId);
    assert.equal(retained.status, 'active');
    assert.equal(retained.installationEnabled, false);
    await request('governance/host/actions', { operationKey: 'revoke-memory-grant', action: 'revoke_app_grant',
      agentId: staff.agentId, installationId: 'memory', grantId: originalGrant.grantId, reason: 'Revoke the technical grant.',
      expectedControlRevision: beforeRevoke.operationalControl.controlRevision });
    await request('chief/messages', { operationKey: 'recheck-after-restart', content: 'Review the current memory application within your responsibility.' });
    await decide('approval-after-technical-revoke', 'approve');
    const [secondApproval] = await requests('approved');
    assert.equal(secondApproval.requestId, reconfirm.requestId);
    const remaining = (await governance()).appGrants.find(grant => grant.installationId === 'memory');
    assert.equal(remaining.grantId, originalGrant.grantId);
    assert.equal(remaining.status, 'revoked');
    await executor.demand(label);
    const afterRevoke = await executor.take();
    assert.equal(memoryListed(afterRevoke), false);
    assert.ok(!JSON.stringify(afterRevoke.wire).includes(privateNote));
    await executor.finish();

    stage = 'the explicit technical decision also survives uninstallation and a new position installation';
    await request('organization/employees/' + staff.employeeId + '/position-transfer', {
      operationKey: 'return-to-original-position', targetPositionId: staff.positionId, expectedEmployeeRevision: moved.revision,
    });
    await executor.demand(label);
    await executor.open('Home', label);
    await executor.step('AppRequestDetail', 'reconfirm_app', () => ({ operation_key: 'confirm-returned-position',
      reason: 'Ask to maintain the private notes under this position.' }), { name: label + ' · needs reconfirmation' });
    await executor.finish();
    await decide('decide-returned-position', 'reject', 'The current work does not need personal Memory.');
    assert.ok(!(await governance()).appGrants.some(grant => grant.installationId === 'memory'));
    await executor.demand(label);
    await executor.finish();

    const originalPosition = (await request('organization')).positions.find(row => row.positionId === staff.positionId);
    await request('organization/positions/' + staff.positionId + '/apps', {
      operationKey: 'equip-memory-in-position', expectedRevision: originalPosition.revision, apps: ['office', 'memory'],
    });
    const reinstalled = (await governance()).appGrants.find(grant => grant.installationId === 'memory');
    assert.notEqual(reinstalled.grantId, originalGrant.grantId);
    assert.equal(reinstalled.status, 'revoked');
    await ask('after-new-installation', 'Verify current grants');
    await executor.demand('Verify current grants');
    const reinstalledWire = await executor.take();
    assert.equal(memoryListed(reinstalledWire), false);
    assert.ok(!JSON.stringify(reinstalledWire.wire).includes(privateNote));
    await executor.finish();
    await stop();
    const hostDb = new DatabaseSync(join(root, 'host.sqlite'), { readOnly: true });
    try {
      const { desktopId } = hostDb.prepare('SELECT desktopId FROM agents WHERE agentId = ?').get(staff.agentId);
      const notes = new DatabaseSync(join(root, 'memories', desktopId, 'memory.sqlite'), { readOnly: true });
      try {
        assert.equal(notes.prepare('SELECT COUNT(*) AS count FROM memories WHERE content = ?').get(privateNote).count, 1);
      } finally {
        notes.close();
      }
    } finally {
      hostDb.close();
    }
  } catch (error) {
    t.diagnostic(JSON.stringify({ stage, trace: model.trace, stderr }));
    throw error;
  } finally {
    model.stop();
    try { await stop(); }
    finally {
      await new Promise(resolve => model.server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    }
  }
});
