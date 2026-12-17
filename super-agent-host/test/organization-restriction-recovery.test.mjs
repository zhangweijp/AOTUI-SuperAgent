import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startHostProcess } from '../src/launcher/index.mjs';
import { provisionHostSpace } from '../src/storage/index.mjs';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';

const memoryOffered = packet => /(?:installation_id: memory\b|installation_id="memory")/.test(
  packet.wire.messages.map(message => message.content).join('\n'),
);

function awaitChildMessage(run, type) {
  const result = new Promise((resolve, reject) => {
    function receive(message) {
      if (message?.type !== type) return;
      run.child.off('message', receive);
      resolve(message);
    }
    run.child.on('message', receive);
    run.exited.then(exit => {
      run.child.off('message', receive);
      reject(new Error(`Host exited while waiting for ${type}: ${JSON.stringify(exit)}`));
    }, reject);
  });
  return bounded(result, type, 10000);
}

async function until(check, description) {
  const end = Date.now() + 8000;
  do {
    const value = await check();
    if (value) return value;
    await delay(25);
  } while (Date.now() < end);
  assert.fail('Timed out awaiting ' + description);
}

test('a committed move with no Office reply blocks the affected old tool, preserves an unrelated tool, and reconciles before restart', {
  timeout: 65000,
}, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'aotui-restriction-recovery-')));
  const root = join(directory, 'space');
  const model = scriptedActors();
  const { chief, executor } = model;
  model.server.listen(0, '127.0.0.1');
  await once(model.server, 'listening');
  let run, call, restrictionAttempt, stage = 'startup', stderr = '';
  async function start({ suppressReply = false } = {}) {
    const descriptor = join(directory, suppressReply ? 'first.json' : 'restart.json');
    const entry = fileURLToPath(new URL(
      suppressReply ? './fixtures/hold-office-transfer-reply.mjs' : '../src/daemon.mjs', import.meta.url,
    ));
    run = startHostProcess({ root, entry, args: ['--data-dir', root, '--descriptor', descriptor],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    run.child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-4000); });
    await awaitChildMessage(run, 'aotui.ready');
    const { apiUrl, token } = JSON.parse(await readFile(descriptor));
    call = async (path, body) => {
      const response = await fetch(apiUrl + '/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'x-aotui-local-token': token, 'content-type': 'application/json' },
        ...(body && { body: JSON.stringify(body) }),
      });
      const parsed = await response.json();
      assert.equal(response.status, 200, JSON.stringify(parsed));
      return parsed;
    };
  }

  try {
    provisionHostSpace(root);
    await start({ suppressReply: true });
    const { profile } = await call('system/model-profiles', { operationKey: 'model', providerId: 'compatible', modelId: 'fixture',
      baseURL: 'http://127.0.0.1:' + model.server.address().port + '/v1', apiKey: 'local-restriction-test' });
    const modelProfileId = profile.profileId;
    const { tenantId } = await call('companies', { operationKey: 'company', name: 'Restriction recovery', overview: 'Synthetic test inputs.',
      modelProfileId, employeeNames: { companyHead: 'Chief', orgDesignHead: 'Router', generalExecutor: 'Tom' } });
    const request = (path, body) => call('tenants/' + tenantId + '/' + path, body);
    const org = await request('organization');
    const officeOnly = org.employees.find(employee => employee.displayName === 'Tom');
    const employee = await request('organization/employees', {
      operationKey: 'new-position', unitId: officeOnly.unitId, name: 'Executor', modelProfileId,
      positionName: 'Synthetic reviewer with Memory', positionBrief: 'Check one synthetic record.', apps: ['office', 'memory'],
    });
    await request('organization/employees', { operationKey: 'preserve-position', positionId: employee.positionId,
      name: 'Colleague', modelProfileId });
    const state = async () => (await request('governance/host')).agents.find(row => row.employeeId === employee.employeeId);
    const before = await state();
    const originalGrant = before.appGrants.find(grant => grant.installationId === 'memory');
    assert.equal(originalGrant.status, 'active');

    const createRoot = (title, key) => chief.step('Home', 'create_task', packet => ({ operation_key: key, title,
      brief: 'Check a synthetic record.', internal_only: true, assignee: packet.ref('Home', 'Executor') }),
    { refs: ['assignee'] });
    stage = 'two original model requests';
    await request('chief/messages', { operationKey: 'begin-old-work', content: 'Delegate a synthetic record to the Executor.' });
    await chief.demand('Owner');
    await createRoot('Old assignment with Memory', 'old-assignment');
    await chief.finish();
    await executor.demand('Old assignment with Memory');
    const old = await executor.take();
    assert.equal(memoryOffered(old), true);
    assert.ok(old.wire.tools.some(tool => tool.function.name === 'system-open_app'));
    await request('chief/messages', { operationKey: 'independent', content: 'Report receipt of this separate request.' });
    await chief.demand('Owner');
    await chief.open('Home', 'Owner');
    const independent = await chief.take();

    stage = 'the Office transaction commits before its reply';
    assert.equal((await state()).activity.hostStatus.substate, 'Running');
    const route = 'organization/employees/' + employee.employeeId + '/position-transfer';
    const change = { operationKey: 'move-without-memory', expectedEmployeeRevision: 1,
      targetPositionId: officeOnly.positionId };
    const heldReply = awaitChildMessage(run, 'office-transfer-reply-held');
    restrictionAttempt = request(route, change);
    restrictionAttempt.catch(() => {}); // The connection ends when the independent parent kills the Host.
    assert.equal((await heldReply).committed, true);
    assert.equal((await request('organization')).employees.find(row => row.employeeId === employee.employeeId).positionId,
      officeOnly.positionId);

    stage = 'old authorization cannot dispatch the Memory call';
    executor.release(old, [{ id: 'old-memory-after-commit', name: 'system-open_app', args: { installation_id: 'memory' } }]);
    await until(async () => {
      assert.equal(model.trace.filter(entry => entry.startsWith('Executor received ')).length, 1, 'A new model request used the affected Agent before reconciliation.');
      return (await state()).activity.hostStatus.substate !== 'Running';
    }, 'the original Executor run to settle');

    stage = 'an unrelated in-flight Chief tool still runs';
    assert.equal(await chief.take(), independent);
    const independentReply = 'The separate synthetic request was received.';
    await chief.step('Conversation', 'send_message', () => ({ content: independentReply, operation_key: 'independent-reply', request_attention: false }));
    await chief.finish();
    assert.equal((await request('chief/messages')).items.filter(message => message.content === independentReply).length, 1);

    stage = 'successor verifies Office and Host before its first new Executor request';
    const predecessorEpoch = run.hostEpoch;
    run.child.kill('SIGKILL');
    assert.equal((await run.exited).signal, 'SIGKILL');
    await assert.rejects(restrictionAttempt);
    const journal = new DatabaseSync(join(root, 'host.sqlite'), { readOnly: true });
    try {
      const operation = journal.prepare('SELECT armedAtMs, status FROM operations WHERE agentId = ? AND toolCallId = ?')
        .get(employee.agentId, 'old-memory-after-commit');
      assert.equal(operation?.armedAtMs ?? null, null, JSON.stringify(operation));
      assert.equal(journal.prepare("SELECT COUNT(*) AS count FROM resourceRuns WHERE agentId = ? AND installationId = 'memory'")
        .get(employee.agentId).count, 0);
      assert.equal(journal.prepare('SELECT COUNT(*) AS count FROM modelRequests WHERE agentId = ? AND hostEpoch = ?')
        .get(employee.agentId, predecessorEpoch).count, 1);
    } finally {
      journal.close();
    }
    const previous = run;
    run = undefined;
    await start();
    assert.equal(run.hostEpoch, predecessorEpoch + 1);
    assert.notEqual(run.launchId, previous.launchId);
    const recovered = await state();
    assert.ok(!recovered.appGrants.some(grant => grant.installationId === 'memory' && grant.status === 'active'));
    assert.ok(recovered.operationalControl.controlRevision > before.operationalControl.controlRevision);
    const retry = await request(route, change);
    assert.equal(retry.revision, 2);
    assert.equal(retry.positionId, officeOnly.positionId);
    await request('chief/messages', { operationKey: 'after-restart', content: 'Delegate a fresh synthetic record.' });
    await chief.demand('Owner');
    await createRoot('Assignment after restart', 'new-assignment');
    await chief.finish();
    const next = await executor.take();
    assert.equal(memoryOffered(next), false);
    assert.ok(next.wire.tools.every(tool => !tool.function.name.startsWith('memory-')));
    await executor.finish();
  } catch (error) {
    t.diagnostic(JSON.stringify({ stage, stderr, trace: model.trace }));
    throw error;
  } finally {
    model.stop();
    if (run?.child.exitCode === null && run.child.signalCode === null) {
      run.child.kill('SIGKILL');
      await run.exited;
    }
    await new Promise(resolve => model.server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
