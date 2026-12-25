import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as runtime from '@aotui/runtime';
import Database from 'better-sqlite3';
import { startHostProcess } from '../src/launcher/index.mjs';
import { provisionHostSpace } from '../src/storage/index.mjs';
import { step } from './fixtures/memory-actions.mjs';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';

const supported = runtime.supportsInProcessApps === true;
const toolName = 'staffing-Staffing-hire';

function readMessage(run, type) {
  let listener;
  return bounded(Promise.race([
    new Promise(resolve => {
      listener = message => { if (message?.type === type) resolve(message); };
      run.child.on('message', listener);
    }),
    run.exited.then(exit => { throw new Error('Host exited before ' + type + ' (' + exit.code + ')'); }),
  ]), type, 12000).finally(() => run.child.off('message', listener));
}

async function harness(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'aotui-staffing-journey-')));
  const space = join(dir, 'space'), descriptor = join(dir, 'descriptor.json');
  const bundle = process.env.AOTUI_OFFICE_RECOVERY_APP;
  const backend = bundle && join(await realpath(bundle), 'Contents', 'Resources', 'backend');
  provisionHostSpace(space);
  const model = scriptedActors({ additionalActors: ['Other chief'] }), { chief } = model;
  model.server.listen(0, '127.0.0.1');
  await once(model.server, 'listening');
  let active, credentials, stderr = '';
  async function start(fixture) {
    const signed = backend && !fixture;
    const entry = signed ? join(backend, 'super-agent-host', 'src', 'daemon.mjs') :
      fileURLToPath(new URL(fixture ? './fixtures/hold-staffing-write.mjs' : '../src/daemon.mjs', import.meta.url));
    const launch = signed
      ? (await import(pathToFileURL(join(backend, 'super-agent-host', 'src', 'launcher', 'index.mjs')).href)).startHostProcess
      : startHostProcess;
    if (signed) t.diagnostic('Running the original daemon and Node from the signed package.');
    active = launch({ root: space, entry, ...(signed && { execPath: join(backend, 'node', 'bin', 'node') }),
      args: ['--data-dir', space, '--descriptor', descriptor,
      ...(fixture ? ['--staffing-fixture', fixture] : [])],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    active.child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-2000); });
    await readMessage(active, 'aotui.ready');
    credentials = JSON.parse(await readFile(descriptor));
    return active;
  }
  async function stop(crash = false) {
    if (!active) return;
    const host = active;
    active = undefined;
    host.child.kill(crash ? 'SIGKILL' : 'SIGTERM');
    const exit = await bounded(host.exited, 'staffing Host shutdown', 12000).catch(async error => {
      host.child.kill('SIGKILL');
      await host.exited;
      throw error;
    });
    if (!crash) assert.equal(exit.code, 0, stderr);
  }
  t.after(async () => {
    model.stop();
    try { await stop(); }
    finally {
      await new Promise(resolve => model.server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function api(path, input, status = 200) {
    const response = await fetch(credentials.apiUrl + '/' + path, {
      method: input === undefined ? 'GET' : 'POST',
      headers: { 'x-aotui-local-token': credentials.token, 'content-type': 'application/json' },
      ...(input !== undefined && { body: JSON.stringify(input) }),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }

  async function company({ key = 'company', chiefName = 'Chief' } = {}) {
    const actor = model.actor(chiefName);
    const { profile } = await api('system/model-profiles', {
      operationKey: key + '-model', label: 'Staffing fixture', providerId: 'compatible', modelId: 'fixture',
      baseURL: 'http://127.0.0.1:' + model.server.address().port + '/v1', apiKey: 'local-staffing-fixture',
    });
    const { tenantId } = await api('companies', { operationKey: key, name: 'Staffing fixture ' + key,
      overview: 'Synthetic evidence and local verification.', modelProfileId: profile.profileId,
      employeeNames: { companyHead: chiefName, orgDesignHead: 'Router', generalExecutor: 'Executor' } });
    const request = (path, input, status) => api('tenants/' + tenantId + '/' + path, input, status);
    const organization = await request('organization');
    const chiefEmployee = organization.employees.find(employee => employee.isCompanyHead);
    const executor = organization.employees.find(employee => employee.displayName === 'Executor');
    async function setPolicy(maxCreatesPerDay, apps = ['office'], maxActive = 4, scope = {}) {
      const state = (await request('governance/host')).agents.find(row => row.agentId === chiefEmployee.agentId);
      return request('organization/employees/' + chiefEmployee.employeeId + '/staffing-authorization', {
        operationKey: 'authority-' + state.operationalControl.controlRevision,
        expectedControlRevision: state.operationalControl.controlRevision,
        policy: maxCreatesPerDay === null ? null : { unitIds: [executor.unitId], ...scope, apps,
          modelProfileId: profile.profileId, maxActive, maxCreatesPerDay },
      });
    }
    async function demand(operationKey) {
      await request('chief/messages', { operationKey, content: 'Review the current authorized staffing plan.' });
      await actor.demand('Owner');
    }
    return { request, organization, chiefEmployee, executor, setPolicy, demand, actor };
  }
  return { start, stop, company, chief, router: model.router, space };
}

async function sendHire(actor, id, input) {
  const packet = await actor.take();
  assert.ok(packet.wire.tools.some(tool => tool.function.name === toolName));
  actor.release(packet, [{ id, name: toolName, args: { args: input, refSlots: [] } }]);
}

async function hireOutcome(actor, id) {
  const packet = await actor.take();
  const response = packet.wire.messages.find(row => row.role === 'tool' && row.tool_call_id === id);
  assert.ok(response, 'The real dispatch did not return its original result.');
  return JSON.parse(response.content);
}

test('real staffing App dispatch honors explicit scope and quota and never passes its authority to the new employee', {
  skip: !supported, timeout: 70000,
}, async t => {
  const host = await harness(t);
  await host.start();
  const { chief } = host;
  const { request, demand, executor, organization, setPolicy } = await host.company();
  await demand('before-grant');
  const denied = await chief.take();
  assert.ok(!denied.wire.messages.some(row => typeof row.content === 'string' && row.content.includes('installation_id: staffing')));
  await chief.finish();
  const executorPosition = organization.positions.find(row => row.positionId === executor.positionId);
  await request('organization/positions/' + executor.positionId + '/apps', {
    operationKey: 'approve-existing-position-app', expectedRevision: executorPosition.revision, apps: ['office', 'memory'],
  });
  await setPolicy(2, ['office', 'memory']);
  await demand('after-grant');
  await step(chief, 'system-open_app', { installation_id: 'staffing' });
  const outOfScope = organization.employees.find(employee => employee.displayName === 'Router');
  await sendHire(chief, 'outside-scope', { name: 'Out of scope', position_id: outOfScope.positionId });
  assert.match(JSON.stringify(await hireOutcome(chief, 'outside-scope')), /HOST_FORBIDDEN/);
  assert.equal((await request('organization/staffing-results')).length, 0);

  await sendHire(chief, 'existing-position', { name: 'Colleague', position_id: executor.positionId });
  assert.match(JSON.stringify(await hireOutcome(chief, 'existing-position')), /"state":"ready"/);
  await sendHire(chief, 'new-position', { name: 'Verifier', unit_id: executor.unitId,
    position_name: 'Quality reviewer', position_brief: 'Verify each synthetic certificate against its original.' });
  assert.match(JSON.stringify(await hireOutcome(chief, 'new-position')), /"state":"ready"/);
  await sendHire(chief, 'over-quota', { name: 'Over quota', position_id: executor.positionId });
  assert.match(JSON.stringify(await hireOutcome(chief, 'over-quota')), /STAFFING_QUOTA_REACHED/);
  await chief.finish();

  const results = await request('organization/staffing-results');
  assert.equal(results.length, 2);
  const current = await request('organization');
  const colleague = current.employees.find(employee => employee.displayName === 'Colleague');
  assert.equal(colleague.positionId, executor.positionId);
  const verifier = current.employees.find(employee => employee.displayName === 'Verifier');
  assert.equal(current.positions.find(position => position.positionId === verifier.positionId).name, 'Quality reviewer');
  const { agents } = await request('governance/host');
  assert.deepEqual(agents.find(agent => agent.employeeId === colleague.employeeId).appGrants
    .map(grant => grant.installationId).sort(), ['memory', 'office']);
  assert.deepEqual(agents.find(agent => agent.employeeId === verifier.employeeId).appGrants.map(grant => grant.installationId), ['office']);
  const original = results[0];
  await setPolicy(null);
  await host.stop();
  await host.start();
  assert.deepEqual(await request('organization/staffing-results/' + original.operationId + '/resume', {
    operationKey: 'confirm-original-allocation',
  }), original);
  assert.equal((await request('organization')).employees.length, 5);
});

for (const loseAuthority of [false, true]) test(loseAuthority
  ? 'a reserved hire closes without holding the active slot when the original caller loses Office access'
  : 'Host exit after the management commit preserves its original unready identity for authorized recovery', {
  skip: !supported, timeout: 60000,
}, async t => {
  const host = await harness(t);
  const first = await host.start('before-write');
  const { chief } = host;
  const { request, demand, executor, setPolicy, chiefEmployee } = await host.company();
  await setPolicy(loseAuthority ? 2 : 1, ['office'], 1);
  await demand('prepare-one-real-hire');
  await step(chief, 'system-open_app', { installation_id: 'staffing' });
  const held = readMessage(first, 'office-staffing-write-held');
  await sendHire(chief, 'hired-before-exit', { name: 'Reserved original', position_id: executor.positionId });
  await held;
  const [committed] = await request('organization/staffing-results');
  assert.equal(committed.state, 'reserved');
  assert.equal((await request('organization')).employees.length, 3);
  await host.stop(true);
  await host.start();
  const original = 'organization/staffing-results/' + committed.operationId;
  assert.deepEqual(await request(original), committed);
  const recoveryRequest = await chief.take();
  const note = recoveryRequest.wire.messages.find(message => typeof message.content === 'string' &&
    message.content.includes('Crash Note.') && message.content.includes(committed.operationId));
  assert.match(note?.content ?? '', /"status":"unknown"/);
  assert.match(note.content, /"hostManagementResult":{"state":"reserved","agentId":"[^"]+"}/);
  await chief.finish();
  const resume = { operationKey: 'continue-original-allocation' };
  if (loseAuthority) {
    const manageOffice = async action => {
      const { agents } = await request('governance/host');
      const leader = agents.find(row => row.agentId === chiefEmployee.agentId);
      const { grantId } = leader.appGrants.find(row => row.installationId === 'office');
      await request('governance/host/actions', { action, operationKey: action + '-staffing-caller',
        expectedControlRevision: leader.operationalControl.controlRevision, agentId: leader.agentId,
        reason: 'Exercise current Office authority during staffing recovery.', installationId: 'office', grantId });
    };
    await manageOffice('revoke_app_grant');
    await request(original + '/resume', resume, 403);
    const failed = { ...committed, state: 'failed', failureReason: 'caller_office_access_lost' };
    assert.deepEqual(await request(original), failed);
    assert.deepEqual(await request(original + '/resume', resume), failed);
    await manageOffice('restore_app_grant');
    await demand('use-released-active-slot');
    await step(chief, 'system-open_app', { installation_id: 'staffing' });
    await sendHire(chief, 'new-original-hire', { name: 'New authorized employee', position_id: executor.positionId });
    assert.match(JSON.stringify(await hireOutcome(chief, 'new-original-hire')), /"state":"ready"/);
    await chief.finish();
    assert.deepEqual((await request('organization/staffing-results')).map(row => row.state).sort(), ['failed', 'ready']);
  } else {
    const recovered = await request(original + '/resume', resume);
    assert.deepEqual(recovered, { ...committed, state: 'ready' });
    assert.deepEqual(await request(original + '/resume', resume), recovered);
  }
  const current = await request('organization');
  assert.equal(current.employees.filter(row => row.employeeId === committed.employeeId).length, loseAuthority ? 0 : 1);
  assert.equal(current.employees.length, 4);
  await host.stop();
  const db = new Database(join(host.space, 'host.sqlite'), { readonly: true, fileMustExist: true });
  try {
    assert.equal(db.prepare('SELECT status FROM operations WHERE operationId=?').get(committed.operationId)?.status, 'unknown');
  } finally {
    db.close();
  }
});

for (const variant of [
  { fixture: 'after-write' },
  { fixture: 'after-write', change: 'equipment', failure: 'office_appointment_changed' },
  { fixture: 'after-write', change: 'grant', failure: 'office_binding_changed' },
  { fixture: 'legacy-after-write', change: 'grant', failure: 'office_binding_changed' },
  { fixture: 'before-publish' },
  { fixture: 'before-publish', change: 'grant', failure: 'office_binding_changed' },
  { fixture: 'after-publish', change: 'equipment' },
]) test(`staffing recovery preserves the original registration at ${variant.fixture}${variant.change ? '/' + variant.change : ''}`, {
  skip: !supported, timeout: 70000,
}, async t => {
  const host = await harness(t);
  const first = await host.start(variant.fixture);
  const { chief } = host;
  const { request, demand, executor, setPolicy } = await host.company();
  await setPolicy(2, ['office', 'memory'], 1);
  await demand('register-employee');
  await step(chief, 'system-open_app', { installation_id: 'staffing' });
  const held = readMessage(first, 'office-staffing-write-held');
  await sendHire(chief, 'original-hire', { name: 'Original employee', position_id: executor.positionId });
  await held;

  const [original] = await request('organization/staffing-results');
  assert.equal(original.state, 'reserved');
  const employee = (await request('organization')).employees.find(row => row.employeeId === original.employeeId);
  assert.equal(employee?.positionId, executor.positionId);
  assert.equal(employee.active, true);
  await host.stop(true);
  if (variant.fixture === 'legacy-after-write') {
    // Match the old Host record as well as the old Office write simulated by the fixture.
    const db = new Database(join(host.space, 'host.sqlite'), { fileMustExist: true });
    try {
      db.prepare(`UPDATE managementOps SET result=json_remove(result,'$.officeAvailabilityProtected')
        WHERE scope='autonomous-staffing' AND operationKey=?`).run(original.operationId);
    } finally { db.close(); }
  }
  await host.start();

  const originalPath = 'organization/staffing-results/' + original.operationId;
  const findTarget = async () => (await request('governance/host')).agents.find(row => row.agentId === employee.agentId);
  const officeGrantOf = target => target.appGrants.find(grant => grant.installationId === 'office');
  const previousGrant = officeGrantOf(await findTarget()).grantId;
  if (variant.change === 'equipment') {
    const position = (await request('organization')).positions.find(row => row.positionId === executor.positionId);
    await request('organization/positions/' + executor.positionId + '/apps', {
      operationKey: 'change-equipment', expectedRevision: position.revision, apps: ['office', 'memory'],
    });
  }
  if (variant.change === 'grant') {
    for (const action of ['revoke_app_grant', 'restore_app_grant']) {
      const target = await findTarget();
      await request('governance/host/actions', { action, operationKey: action + '-target',
        expectedControlRevision: target.operationalControl.controlRevision, agentId: target.agentId,
        reason: 'Exercise a real Owner decision on the original employee.', installationId: 'office', grantId: officeGrantOf(target).grantId });
    }
  }
  const grantBeforeResume = officeGrantOf(await findTarget());
  if (variant.change === 'grant') assert.notEqual(grantBeforeResume.grantId, previousGrant);

  if (variant.fixture !== 'after-publish') {
    const packet = await chief.take();
    if (!packet.hasView('Home')) {
      // The recovery request can arrive while Office is refreshing the changed equipment.
      assert.ok(packet.wire.messages.some(message => typeof message.content === 'string' &&
        message.content.includes('Crash Note.') && message.content.includes(employee.agentId)));
      assert.deepEqual(await request(originalPath), original);
      await chief.finish();
      await demand('inspect-held-employee-after-recovery');
    }
    assert.ok(!(await chief.take()).view('Home').body.includes('[Original employee](people['));
    await chief.step('Home', 'create_task', () => ({ title: 'Unavailable employee must not receive work', brief: 'Test assignment to a held employee.',
      internal_only: true, assignee: { entity_type: 'employee', id: employee.employeeId }, operation_key: 'must-not-assign' }), { error: 'NOT_FOUND' });
    assert.equal((await request('tasks')).items.length, 0);
  }
  await chief.finish();

  const expected = variant.failure ? { ...original, state: 'failed', failureReason: variant.failure } : { ...original, state: 'ready' };
  const [recovered,repeated] = await Promise.all(['original-continue','concurrent-continue'].map(operationKey=>
    request(originalPath + '/resume', { operationKey })));
  assert.deepEqual(recovered, expected);
  assert.deepEqual(repeated, expected);
  assert.deepEqual(await request(originalPath), expected);
  assert.equal((await request('organization')).employees.filter(row => row.employeeId === original.employeeId).length, 1);
  assert.deepEqual(officeGrantOf(await findTarget()),grantBeforeResume);
  if (variant.failure) {
    await demand('use-released-active-slot');
    await chief.step('Home', 'create_task', () => ({ title: 'Failed staffing must remain non-assignable', brief: 'Confirm the old hire is held.',
      internal_only: true, assignee: { entity_type: 'employee', id: employee.employeeId }, operation_key: 'still-not-assignable' }), { error: 'NOT_FOUND' });
    await step(chief, 'system-open_app', { installation_id: 'staffing' });
    await sendHire(chief, 'another-legal-hire', { name: 'Independent new employee', position_id: executor.positionId });
    assert.match(JSON.stringify(await hireOutcome(chief, 'another-legal-hire')), /"state":"ready"/);
    await chief.finish();
  }

  await host.stop();
  const db = new Database(join(host.space, 'host.sqlite'), { readonly: true, fileMustExist: true });
  try {
    assert.equal(db.prepare('SELECT enabled FROM agents WHERE agentId=?').get(employee.agentId).enabled, Number(!variant.failure));
    assert.equal(db.prepare('SELECT status FROM operations WHERE operationId=?').get(original.operationId).status, 'unknown');
    const charges = db.prepare(`SELECT json_extract(result,'$.committedAtMs') AS chargedAt FROM managementOps
      WHERE scope='autonomous-staffing' ORDER BY chargedAt`).all();
    assert.equal(charges.length, variant.failure ? 2 : 1);
    assert.equal(charges[0].chargedAt, original.committedAtMs);
  } finally { db.close(); }
});

test('Office rejects the old staffing snapshot when the target position changes during the callback', {
  skip: !supported, timeout: 60000,
}, async t => {
  const host = await harness(t);
  const run = await host.start('authority');
  const { chief } = host;
  const { request, demand, executor, setPolicy } = await host.company();
  const equipment = 'organization/positions/' + executor.positionId + '/apps';
  const readPosition = async () => (await request('organization')).positions.find(row => row.positionId === executor.positionId);
  const install = await request(equipment, { operationKey: 'give-memory', expectedRevision: (await readPosition()).revision,
    apps: ['office', 'memory'] });
  await setPolicy(2, ['office', 'memory']);
  await demand('read-before-loss');
  await step(chief, 'system-open_app', { installation_id: 'staffing' });
  const held = readMessage(run, 'office-staffing-authority-held');
  await sendHire(chief, 'stale-staffing-authority', { name: 'Stale allocation', position_id: executor.positionId });
  assert.equal((await held).approved, true);
  await request(equipment, { operationKey: 'remove-memory', expectedRevision: install.revision, apps: ['office'] });
  run.child.send({ type: 'release-staffing-authority' });
  assert.match(JSON.stringify(await hireOutcome(chief, 'stale-staffing-authority')), /HOST_FORBIDDEN/);
  assert.equal((await request('organization/staffing-results')).length, 0);
  await chief.finish();
});

test('revocation ends a suspended staffing call before its Office snapshot can authorize a Host write', {
  skip: !supported, timeout: 60000,
}, async t => {
  const host = await harness(t);
  const run = await host.start('authority');
  const { chief } = host;
  const { request, demand, executor, chiefEmployee, setPolicy } = await host.company();
  await setPolicy(1);
  await demand('before-revocation');
  await step(chief, 'system-open_app', { installation_id: 'staffing' });
  const held = readMessage(run, 'office-staffing-authority-held');
  await sendHire(chief, 'cancel-staffing-authority', { name: 'Revoked allocation', position_id: executor.positionId });
  assert.equal((await held).approved, true);
  const hostState = () => request('governance/host');
  const callerState = snapshot => snapshot.agents.find(row => row.agentId === chiefEmployee.agentId);
  const earlierReport = callerState(await hostState()).lastCloseReport;
  let controlSettled = false;
  let officeReplyReleasedAt;
  const revocation = setPolicy(null);
  void revocation.then(() => { controlSettled = true; }, () => { controlSettled = true; });
  try {
    const policyPath = 'organization/employees/' + chiefEmployee.employeeId + '/staffing-authorization';
    const stop = Date.now() + 5000;
    let state;
    do {
      state = await request(policyPath);
      if (state.policy === null) break;
      await delay(20);
    } while (Date.now() < stop);
    assert.equal(state.policy, null);
    await delay(150);
    const during = await hostState();
    const current = callerState(during);
    assert.equal(current.activity.hostStatus.primary, 'Closing');
    assert.equal(controlSettled, false);
    assert.ok(during.capacity.activeWorkers >= 1);
    const report = current.lastCloseReport;
    assert.ok(!report?.resourcesReleased || report.closedAt === earlierReport?.closedAt ||
      report.scope === 'app' && report.installationId !== 'staffing');
  } finally {
    officeReplyReleasedAt = Date.now();
    run.child.send({ type: 'release-staffing-authority' });
  }
  await revocation;
  const released = callerState(await hostState()).lastCloseReport;
  assert.equal(released?.resourcesReleased, true);
  assert.equal(released.scope, 'desktop');
  assert.notEqual(released.closedAt, earlierReport?.closedAt);
  assert.equal((await request('organization/staffing-results')).length, 0);
  assert.equal((await request('organization')).employees.length, 3);
  await host.stop();
  const db = new Database(join(host.space, 'host.sqlite'), { readonly: true, fileMustExist: true });
  try {
    const proof = db.prepare(`SELECT p.releasedAtMs FROM releaseProofs p JOIN resourceRuns r USING(resourceRunId)
      WHERE r.agentId=? AND r.installationId='staffing' AND p.reason='close_released'`).get(chiefEmployee.agentId);
    assert.ok(proof?.releasedAtMs >= officeReplyReleasedAt);
  } finally {
    db.close();
  }
});

test('two independent managed desktops compete for the last durable Host allocation', {
  skip: !supported, timeout: 65000,
}, async t => {
  const host = await harness(t);
  await host.start();
  const left = await host.company();
  const right = await host.company({ key: 'other-company', chiefName: 'Other chief' });
  await left.setPolicy(3);
  await right.setPolicy(3);
  await host.stop();
  // Seed only prior usage. Both contenders must go through real managed dispatch and production storage.
  const db = new Database(join(host.space, 'host.sqlite'), { fileMustExist: true });
  try {
    const insert = db.prepare('INSERT INTO managementOps VALUES (?, ?, ?, ?)');
    db.transaction(() => {
      for (let index = 0; index < 31; index++) {
        insert.run('autonomous-staffing', 'historic-use-' + index, 'fixture', JSON.stringify({ committedAtMs: Date.now() }));
      }
    }).immediate();
  } finally {
    db.close();
  }
  const run = await host.start('last-quota');
  const participants = [left, right];
  await Promise.all(participants.map(async team => {
    await team.demand('last-allocation');
    await step(team.actor, 'system-open_app', { installation_id: 'staffing' });
  }));
  const held = readMessage(run, 'office-staffing-authority-held');
  await Promise.all(participants.map(team => sendHire(team.actor, 'last-hire',
    { name: 'Last allocation', position_id: team.executor.positionId })));
  assert.deepEqual(await held, { type: 'office-staffing-authority-held', approved: true, count: 2 });
  run.child.send({ type: 'release-staffing-authority' });
  const outcomes = await Promise.all(participants.map(team => hireOutcome(team.actor, 'last-hire')));
  assert.equal(outcomes.filter(outcome => /"state":"ready"/.test(JSON.stringify(outcome))).length, 1);
  assert.equal(outcomes.filter(outcome => /STAFFING_QUOTA_REACHED/.test(JSON.stringify(outcome))).length, 1);
  await Promise.all(participants.map(team => team.actor.finish()));
  const results = await Promise.all(participants.map(team => team.request('organization/staffing-results')));
  assert.equal(results.flat().length, 1);
});

test('Chief and Owner execute one approved department through the same durable allocation', {
  skip: !supported, timeout: 70000,
}, async t => {
  const host = await harness(t);
  await host.start();
  const { chief, router } = host;
  const { request, demand, organization, setPolicy } = await host.company();
  const parentUnitId = organization.rootUnit.unitId;
  const title = 'Evaluate invoice review';
  const proposal = {
    actionKind: 'create_unit', unitName: 'Audit', unitOverview: 'Check invoices', parentUnitId,
    charterBody: 'Compare receipts and invoices. Never authorize payment.', headName: 'Ada',
    positionName: 'Audit lead', positionBrief: 'Review receipts and record exceptions.',
    roleKindId: organization.employees.find(e => e.displayName === 'Router').roleKindId,
    apps: ['office'],
  };
  await setPolicy(1, ['office'], 4, { createUnitParentIds: [parentUnitId] });
  await demand('start-evaluation');
  await chief.step('Home', 'create_task', packet => ({
    operation_key: 'evaluate', title, internal_only: true, brief: 'Evaluate Audit.',
    assignee: packet.ref('Home', 'Router'),
  }), { refs: ['assignee'] });
  await chief.finish();
  await router.demand(title);
  await router.open('Home', title);
  const [submitted] = await router.step('TaskDetail', 'submit_work', () => ({
    operation_key: 'propose', result: 'Recurring receipt mismatches.', governance: JSON.stringify(proposal),
  }), { name: title });
  await router.finish();
  const { taskId, submissionId } = JSON.parse(submitted.content);
  const approval = { taskId, reqVersion: 1, submissionId };
  assert.ok(taskId && submissionId, submitted.content);
  await chief.demand(title);
  await chief.open('Home', title);
  await chief.step('TaskDetail', 'review_work', () => ({
    operation_key: 'approve', decision: 'accept', approve_action: 'create_unit',
  }), { name: title });
  const detail = await request('tasks/' + taskId);
  assert.equal(detail.submissions[0].approvedUnit, proposal.unitName);
  const settings = (await request('organization')).delegation;
  assert.deepEqual(settings.policy.createUnitParentIds, [parentUnitId]);
  assert.equal(settings.policy.hireUnderParentIds, undefined);
  await step(chief, 'system-open_app', { installation_id: 'staffing' });
  const packet = await chief.take();
  const name = 'staffing-Staffing-create_unit';
  assert.ok(packet.wire.tools.some(tool => tool.function.name === name));
  chief.release(packet, [{ id: 'establish', name, args: { args: approval, refSlots: [] } }]);
  const result = await hireOutcome(chief, 'establish');
  assert.equal(result.state, 'ready', JSON.stringify(result));
  await chief.finish();
  await host.stop();
  await host.start();
  const replay = await request('organization/departments', {
    operationKey: 'owner-retry', mode: 'owner_delegate', approval,
  });
  assert.equal(replay.operationId, result.operationId);
  assert.equal((await request('organization/staffing-results')).length, 1);
  const current = await request('organization');
  const units = current.orgUnits.filter(unit => unit.name === 'Audit');
  assert.equal(units.length, 1);
  assert.equal(units[0].headReady, true);
  assert.equal(current.employees.filter(e => e.displayName === 'Ada').length, 1);
});

test('Owner plan approval survives a real Host restart and exposes only the missing goal', { timeout: 55000 }, async t => {
  const host = await harness(t);
  await host.start();
  const { request, actor } = await host.company();
  const title = 'Plan the two invoice checks';
  const { message } = await request('chief/messages', { operationKey: 'request-plan', content: 'Review the plan before work.' });
  await actor.demand('Owner');
  await actor.open('Home', 'Owner');
  const origin = p => p.ref('Conversation', 'Owner message ' + message.seq, 'Owner');
  const refs = ['assignee', 'origin_message'];
  const plan = p => ({
    operation_key: 'draft-plan', plan: true, title, brief: 'Review alternatives and scope.',
    assignee: p.ref('Home', 'My employee reference for personal commitments'), origin_message: origin(p),
  });
  const offered=(await actor.take()).wire.tools.find(tool=>tool.function.name==='office-Home-create_task');
  assert.match(offered.function.description,/omit scope and approval/i);
  const [rejected]=await actor.step('Home','create_task',p=>({...plan(p),scope:{objects:['invoice-1','invoice-2']}}),
    {refs,error:'INVALID_INPUT'});
  assert.match(rejected.content,/omit scope and approval/i);
  assert.doesNotMatch(rejected.content,/FORBIDDEN/);
  assert.equal((await request('tasks')).items.length,0);
  await actor.step('Home','create_task',plan,{refs});
  await actor.open('Home', title);
  const scope = { objects: ['invoice-1', 'invoice-2'] };
  const [result] = await actor.step('TaskDetail', 'submit_work', () => ({
    operation_key: 'submit-plan', result: 'Only the requested invoices. No payment.',
    goals: ['summary', 'exceptions'].map(key => ({ key, result: key, acceptance: 'Cite each invoice', scope })),
  }), { name: title });
  await actor.finish();
  const draft = JSON.parse(result.content);
  const { taskId, submissionId } = draft;
  const review = (await request('chief/messages')).items.find(m => m.draftReview?.submissionId === submissionId);
  assert.equal(review.draftReview.isPlan, true);
  assert.match(review.content, /invoice-1/);
  const receipt = await request('tasks/' + taskId + '/review', {
    operationKey: 'approve-both', decision: 'accept', submissionId,
    expectedTaskRevision: draft.revision, expectedReqVersion: draft.reqVersion,
  });
  assert.equal(receipt.delivery, null);
  await actor.demand('Approved goal');
  if (!(await actor.take()).hasView('Conversation', 'Owner')) await actor.open('Home', 'Owner');
  const dispatch = (goal, objects, error) => actor.step('Home', 'create_task', p => ({
    operation_key: goal + (error ?? ''), title: 'Check ' + goal, brief: 'Only approved invoices',
    assignee: p.ref('Home', 'Executor'), origin_message: origin(p),
    approval: { taskId, submissionId, goal }, scope: { objects },
  }), { refs, error });
  await dispatch('summary', ['invoice-3'], 'FORBIDDEN');
  await dispatch('summary', scope.objects);
  await actor.finish();
  await host.stop();
  await host.start();
  await request('chief/messages', { operationKey: 'after-restart', content: 'Resume outstanding goals.' });
  await actor.demand('Owner');
  const home = (await actor.take()).view('Home').body;
  const outstanding = home.split('\n').filter(line => line.includes('Approved goal'));
  assert.equal(outstanding.length, 1);
  assert.match(outstanding[0], /exceptions/);
  await actor.open('Home', 'Owner');
  await dispatch('exceptions', scope.objects);
  await actor.finish();
  const all = (await request('tasks')).items;
  assert.deepEqual(all.map(row => row.title).sort(), ['Check exceptions', 'Check summary', title]);
  assert.equal((await request('tasks/' + taskId)).task.deliveryReceipt, null);
});
