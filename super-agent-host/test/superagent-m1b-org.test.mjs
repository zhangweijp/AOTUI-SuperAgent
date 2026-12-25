import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { jsonSchema } from '@aotui/agent-driver';
import { openOfficeService, assertCompatibleDatabaseFile } from '@aotui/office-app/service';
import { createManagedDriver } from '../src/agent/managed-driver.mjs';
import { assembleTrustedSystemPrompt, GENERAL_PRINCIPLES, INTERACTION_CONVENTION } from '../src/agent/system-prompt.mjs';
import { createCompanies } from '../src/human-api/companies.mjs';
import { startHostProcess } from '../src/launcher/index.mjs';
import { modelKeyFiles } from '../src/model/profiles.mjs';
import { attentionMethods } from '../src/storage/attention.mjs';
import { checkpointMethods } from '../src/storage/checkpoints.mjs';
import { fileIdentity, hashValue, statPrivate, writeRecordOnce } from '../src/storage/files.mjs';
import { assertCompatibleHostSpace, openHostFromParent, provisionHostSpace } from '../src/storage/index.mjs';
import { journalMethods } from '../src/storage/journal.mjs';
import { registryMethods } from '../src/storage/registry.mjs';
import { mainSchema, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11 } from '../src/storage/schema.mjs';
import { createAttentionRequestId } from '../src/storage/validation.mjs';
import { bounded } from './fixtures/office-scripted-actors.mjs';

const entry = fileURLToPath(import.meta.url);
const childMode = 'm1b-org-child';
const owner = 'human:local';
const v10MainHash = '9d815273746bb9a0bb9340619700307c1a40f6a9c01a9e4b4abc53e373fa32e1';
const launchEntry = fileURLToPath(new URL('../src/desktop-launch.mjs', import.meta.url));

function snapshot(root) {
  const records = [];
  function walk(relative) {
    const path = join(root, relative);
    const info = lstatSync(path, { bigint: true });
    const digest = info.isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : '';
    records.push({ relative, mode: info.mode, ino: info.ino, time: info.mtimeNs, digest });
    if (info.isDirectory()) for (const name of readdirSync(path).sort()) walk(join(relative, name));
  }
  walk('');
  return records;
}

function assertSnapshotUnchanged(before, after, root) {
  assert.deepEqual(
    after.map(record => record.relative),
    before.map(record => record.relative),
    'Rejected launch changed directory entries under ' + root,
  );
  for (const [index, previous] of before.entries()) {
    const current = after[index];
    assert.equal(
      current.digest === previous.digest &&
        current.time === previous.time &&
        current.ino === previous.ino &&
        current.mode === previous.mode,
      true,
      'Rejected check modified ' + previous.relative,
    );
  }
}

async function runProvisioningBreakpointsChild(root, replayReady) {
  const store = await openHostFromParent(root, { requireCurrentSchema: true });
  let office;
  try {
    office = await openOfficeService({
      dbPath: join(root, 'office.sqlite'),
      spaceId: store.spaceId,
      hostEpoch: store.hostEpoch,
      launchId: store.launchId,
    });
    const vault = modelKeyFiles(root);
    const events = { invalidate() {} };
    const companies = createCompanies({ store, office, vault, events });
    if (replayReady) {
      assert.equal(store.hostEpoch, 2);
      const operationKey = 'bp-atomic-ready';
      const pending = store.getProvisioning(owner, operationKey);
      assert.equal(pending.status, 'unknown');
      assert.equal(pending.stage, 'host_agents_bound');
      const tenantId = pending.allocation.tenantId;
      assert.equal(store.listAgents(tenantId).length, 3);
      assert.ok(store.listAgents(tenantId).every(agent => agent.enabled === false));

      const ready = await companies.createCompany({}, {}, { ...pending.input, operationKey });
      assert.equal(ready.status, 'ready');
      assert.equal(ready.tenantId, tenantId);
      const completed = store.getProvisioning(owner, operationKey);
      assert.deepEqual(completed.allocation, pending.allocation);
      assert.equal(store.listAgents(tenantId).length, 3);
      assert.equal((await office.readOrganization(tenantId)).employees.length, 3);
      for (const [slot, employee] of Object.entries(completed.allocation.employees)) {
        const agent = store.getAgent(employee.agentId);
        assert.equal(agent.enabled, true);
        assert.equal(agent.desktopId, employee.desktopId);
        const expectedApps = slot === 'companyHead' ? ['memory', 'office'] : ['office'];
        assert.deepEqual(store.listInstallations(employee.agentId).map(app => app.installationId).sort(), expectedApps);
      }
      assert.throws(
        () => companies.createCompany({}, {}, { ...pending.input, name: 'Different Name', operationKey }),
        { publicCode: 'IDEMPOTENCY_CONFLICT' },
      );
      return;
    }
    assert.equal(store.hostEpoch, 1);
    const { profile } = companies.modelProfile(
      {},
      {},
      {
        operationKey: 'bp-model-profile',
        providerId: 'compatible',
        modelId: 'fixture-m1b',
        baseURL: 'http://127.0.0.1:1/v1',
        apiKey: 'm1b-loopback-only',
      },
    );
    const baseInput = {
      name: 'Breakpoint Corp',
      overview: 'Synthetic organization for atomic provisioning checks.',
      timezone: 'UTC',
      modelProfileId: profile.profileId,
      employeeNames: {
        companyHead: 'Johnny',
        orgDesignHead: 'Sofia',
        generalExecutor: 'Tom',
      },
    };

    // Breakpoint A: fail at Office provisionTenant before Host becomes ready.
    const companiesFailTenant = createCompanies({
      store,
      vault,
      events,
      office: {
        ...office,
        async provisionTenant() {
          throw new Error('Simulated failure before Office provisionTenant');
        },
      },
    });
    const afterOfficeFail = await companiesFailTenant.createCompany({}, {}, { ...baseInput, operationKey: 'bp-office' });
    assert.equal(afterOfficeFail.status, 'unknown');
    const preAgentsA = store.listAgents(afterOfficeFail.tenantId);
    assert.equal(preAgentsA.length, 3);
    assert.ok(preAgentsA.every(agent => agent.enabled === false));

    const readyA = await companies.createCompany({}, {}, { ...baseInput, operationKey: 'bp-office' });
    assert.equal(readyA.status, 'ready');
    assert.equal(readyA.tenantId, afterOfficeFail.tenantId);
    const provA = store.getProvisioning(owner, 'bp-office');
    assert.equal(provA.status, 'ready');
    const desktopsA = Object.values(provA.allocation.employees).map(emp => emp.desktopId);
    assert.equal(new Set(desktopsA).size, 3);
    for (const [slot, emp] of Object.entries(provA.allocation.employees)) {
      const liveAgent = store.getAgent(emp.agentId);
      assert.equal(liveAgent.enabled, true);
      assert.equal(liveAgent.desktopId, emp.desktopId);
      const expectedApps = slot === 'companyHead' ? ['memory', 'office'] : ['office'];
      assert.deepEqual(
        store.listInstallations(emp.agentId).map(inst => inst.installationId).sort(),
        expectedApps,
      );
      for (const appId of expectedApps) {
        assert.equal(store.getInstallation(emp.agentId, appId).grantId, emp.applications[appId].grantId);
      }
    }

    // Breakpoint B: fail right before atomic advanceProvisioning(..., { status: 'ready', enableAgentIds }).
    let thrownBeforeReady = false;
    const wrappedStore = {
      ...store,
      advanceProvisioning(arg) {
        if (arg.status === 'ready' && !thrownBeforeReady) {
          assert.equal(arg.stage, 'office_ready');
          assert.ok(Array.isArray(arg.enableAgentIds) && arg.enableAgentIds.length === 3);
          thrownBeforeReady = true;
          throw new Error('Simulated crash before atomic ready+enable transaction');
        }
        return store.advanceProvisioning(arg);
      },
    };
    const companiesFailReady = createCompanies({ store: wrappedStore, office, vault, events });
    const afterReadyFail = await companiesFailReady.createCompany(
      {},
      {},
      { ...baseInput, name: 'Atomic Replay Corp', operationKey: 'bp-atomic-ready' },
    );
    assert.equal(thrownBeforeReady, true);
    assert.equal(afterReadyFail.status, 'unknown');
    const pendingProv = store.getProvisioning(owner, 'bp-atomic-ready');
    assert.equal(pendingProv.status, 'unknown');
    assert.equal(pendingProv.stage, 'host_agents_bound');
    const preAgentsB = store.listAgents(afterReadyFail.tenantId);
    assert.equal(preAgentsB.length, 3);
    assert.ok(preAgentsB.every(agent => agent.enabled === false));
    assert.equal((await office.readOrganization(afterReadyFail.tenantId)).employees.length, 3);
  } finally {
    try {
      await office?.close();
    } finally {
      store.close();
    }
  }
}

async function runStaffingModesChild(root) {
  const store = await openHostFromParent(root, { requireCurrentSchema: true });
  let office;
  try {
    office = await openOfficeService({
      dbPath: join(root, 'office.sqlite'),
      spaceId: store.spaceId,
      hostEpoch: store.hostEpoch,
      launchId: store.launchId,
    });
    const vault = modelKeyFiles(root);
    const events = { invalidate() {} };
    const companies = createCompanies({ store, office, vault, events });
    const { profile } = companies.modelProfile(
      {},
      {},
      {
        operationKey: 'f02-model',
        providerId: 'compatible',
        modelId: 'fixture-f02',
        baseURL: 'http://127.0.0.1:1/v1',
        apiKey: 'f02-loopback-only',
      },
    );
    const created = await companies.createCompany(
      {},
      {},
      {
        name: 'F02 Staffing Corp',
        overview: 'Synthetic staffing checks.',
        timezone: 'UTC',
        modelProfileId: profile.profileId,
        operationKey: 'f02-company',
        employeeNames: {
          companyHead: 'Johnny',
          orgDesignHead: 'Sofia',
          generalExecutor: 'Tom',
        },
      },
    );
    assert.equal(created.status, 'ready');
    const { tenantId } = created;
    const scope = { tenantId };
    const org = await office.readOrganization(tenantId);
    const rapid = org.orgUnits.find(unit => unit.systemRole === 'rapid_response');
    assert.ok(rapid);

    // Mode B: create a new position with explicit Memory + Office in rapid_response.
    const modeB = await companies.addExecutor(scope, {}, {
      operationKey: 'f02-pos-b',
      unitId: rapid.unitId,
      name: 'First Specialist',
      positionName: 'F02 Specialist',
      positionBrief: 'Verify F02 evidence.',
      apps: ['office', 'memory'],
      modelProfileId: profile.profileId,
    });
    assert.equal(modeB.unitId, rapid.unitId);
    assert.deepEqual(
      store.listInstallations(modeB.agentId).map(inst => inst.installationId).sort(),
      ['memory', 'office'],
    );

    // Mixed Mode A + Mode B fields must fail validation.
    await assert.rejects(
      companies.addExecutor(scope, {}, {
        operationKey: 'f02-mixed-unit',
        positionId: modeB.positionId,
        unitId: rapid.unitId,
        name: 'Mixed Fields',
        modelProfileId: profile.profileId,
      }),
      { code: 'VALIDATION_ERROR' },
    );
    await assert.rejects(
      companies.addExecutor(scope, {}, {
        operationKey: 'f02-mixed-pos',
        positionId: modeB.positionId,
        positionName: 'Extra Position Name',
        name: 'Mixed Fields',
        modelProfileId: profile.profileId,
      }),
      { code: 'VALIDATION_ERROR' },
    );

    // Mode A: add second employee to the existing position, inheriting apps without duplicating IDs.
    const modeA = await companies.addExecutor(scope, {}, {
      operationKey: 'f02-emp-a',
      positionId: modeB.positionId,
      name: 'Second Specialist',
      modelProfileId: profile.profileId,
    });
    assert.equal(modeA.unitId, rapid.unitId);
    assert.equal(modeA.positionId, modeB.positionId);
    assert.notEqual(modeA.employeeId, modeB.employeeId);
    assert.notEqual(modeA.agentId, modeB.agentId);
    assert.deepEqual(
      store.listInstallations(modeA.agentId).map(inst => inst.installationId).sort(),
      ['memory', 'office'],
    );
    assert.notEqual(
      store.getAgent(modeA.agentId).desktopId,
      store.getAgent(modeB.agentId).desktopId,
    );
    const officeGrantA = store.getInstallation(modeA.agentId, 'office');
    assert.notEqual(officeGrantA.grantId, store.getInstallation(modeB.agentId, 'office').grantId);

    // Cross-mode same-key conflict must fail with IDEMPOTENCY_CONFLICT.
    await assert.rejects(
      companies.addExecutor(scope, {}, {
        operationKey: 'f02-emp-a',
        unitId: rapid.unitId,
        name: 'Second Specialist',
        positionName: 'F02 Specialist',
        positionBrief: 'Verify F02 evidence.',
        modelProfileId: profile.profileId,
      }),
      { publicCode: 'IDEMPOTENCY_CONFLICT' },
    );

    // Post-revoke same-key replay returns the original IDs and keeps the grant revoked.
    store.setControl({
      tenantId,
      agentId: modeA.agentId,
      operationKey: 'revoke-mode-a-office',
      expectedControlRevision: 1,
      action: 'revoke_app_grant',
      reason: 'Verify revoked staffing replay keeps revocation intact.',
      installationId: 'office',
      grantId: officeGrantA.grantId,
    });
    assert.equal(store.getInstallation(modeA.agentId, 'office').grantStatus, 'revoked');

    const replayA = await companies.addExecutor(scope, {}, {
      operationKey: 'f02-emp-a',
      positionId: modeB.positionId,
      name: 'Second Specialist',
      modelProfileId: profile.profileId,
    });
    assert.deepEqual(replayA, modeA);
    assert.equal(store.getInstallation(modeA.agentId, 'office').grantStatus, 'revoked');
  } finally {
    try {
      await office?.close();
    } finally {
      store.close();
    }
  }
}

if (process.argv[2] === childMode) {
  try {
    if (process.argv[4] === 'breakpoints' || process.argv[4] === 'replay-ready') {
      await runProvisioningBreakpointsChild(process.argv[3], process.argv[4] === 'replay-ready');
    }
    else if (process.argv[4] === 'staffing') await runStaffingModesChild(process.argv[3]);
    else throw new Error('Unknown child mode: ' + process.argv[4]);
  } finally {
    process.disconnect();
  }
} else {
  async function runChildPhases(...phases) {
    const dir = await realpath(await mkdtemp(join(tmpdir(), `aotui-m1b-${phases[0]}-`)));
    const root = join(dir, 'space');
    let run;
    try {
      provisionHostSpace(root);
      for (const phase of phases) {
        run = startHostProcess({
          root,
          entry,
          args: [childMode, root, phase],
          stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        });
        let diagnostics = '';
        run.child.stderr.on('data', chunk => {
          diagnostics = (diagnostics + chunk).slice(-8000);
        });
        const exit = await run.exited;
        assert.equal(exit.code, 0, `${phase}: ${diagnostics}`);
        run = undefined;
      }
    } finally {
      if (run && run.child.exitCode === null && run.child.signalCode === null) {
        run.child.kill('SIGKILL');
        await run.exited;
      }
      await rm(dir, { recursive: true, force: true });
    }
  }

  test('T1: atomic provisioning ready+enable breakpoint and post-restart replay preserve identities', { timeout: 30000 }, async () => {
    await runChildPhases('breakpoints', 'replay-ready');
  });

  test('F02: staffing Mode A/B, mixed-field validation, cross-mode conflict, and post-revoke replay hold', { timeout: 30000 }, async () => {
    await runChildPhases('staffing');
  });

  test('T1: zero-write guards reject uncheckpointed legacy v10 WAL Host and foreign-space v20 WAL Office', { timeout: 30000 }, async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'aotui-m1b-wal-guards-')));
    try {
      // Case 2A: Legacy v10 Host with active uncheckpointed -wal and no office.sqlite.
      const srcHost = join(dir, 'legacy-v10.sqlite');
      const targetRoot = join(dir, 'legacy-space');
      const descriptor = join(dir, 'endpoint.json');
      provisionHostSpace(targetRoot);
      const identity = JSON.parse(readFileSync(join(targetRoot, 'space.identity'), 'utf8'));

      const initLegacy = new Database(srcHost);
      try {
        initLegacy.pragma('journal_mode = WAL');
        initLegacy.pragma('foreign_keys = ON');
        initLegacy.exec(mainSchema);
        initLegacy.prepare('INSERT INTO hostMeta VALUES(1,?,?,0,0)').run(identity.spaceId, identity.pairId);
        initLegacy.exec([v2, v3, v4, v5, v6, v7, v8, v9, v10].join(''));
        initLegacy.pragma('user_version = 10');
        const actualHash = hashValue(
          initLegacy.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all(),
        );
        assert.equal(actualHash, v10MainHash);
      } finally {
        initLegacy.close();
      }

      const walWriter = new DatabaseSync(srcHost);
      let walReader;
      try {
        walWriter.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;');
        walReader = new DatabaseSync(srcHost, { readOnly: true });
        walReader.prepare('SELECT count(*) AS count FROM hostMeta').get();
        walWriter.exec(
          "INSERT INTO modelProfiles VALUES('wal-prof','Legacy','compatible','legacy-model','http://127.0.0.1:1/v1','ref-wal',1,'2026-12-14T00:00:00.000Z');",
        );

        const targetMain = join(targetRoot, 'host.sqlite');
        const targetWal = join(targetRoot, 'host.sqlite-wal');
        copyFileSync(srcHost, targetMain);
        copyFileSync(srcHost + '-wal', targetWal);
        chmodSync(targetMain, 0o600);
        chmodSync(targetWal, 0o600);

        const idPath = join(targetRoot, 'space.identity');
        unlinkSync(idPath);
        writeRecordOnce(idPath, {
          ...identity,
          files: {
            ...identity.files,
            main: fileIdentity(statPrivate(targetMain, 'file')),
          },
          schema: {
            ...identity.schema,
            main: v10MainHash,
          },
        });
      } finally {
        walReader?.close();
        walWriter.close();
      }

      assert.ok((await stat(join(targetRoot, 'host.sqlite-wal'))).size > 0);
      assert.throws(() => lstatSync(join(targetRoot, 'office.sqlite')), { code: 'ENOENT' });

      const beforeHost = snapshot(targetRoot);
      assert.throws(() => assertCompatibleHostSpace(targetRoot), { code: 'HOST_SCHEMA_MISMATCH' });

      let becameReady = false;
      const child = spawn(process.execPath, [launchEntry, '--data-dir', targetRoot, '--descriptor', descriptor], {
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      child.stdout.on('data', chunk => {
        if (chunk.toString().includes('ready\n')) {
          becameReady = true;
          child.kill('SIGTERM');
        }
      });
      const [exitCode] = await bounded(once(child, 'exit'), 'legacy v10 WAL launch rejection', 14000);
      assert.equal(becameReady, false);
      assert.equal(Number.isInteger(exitCode) && exitCode !== 0, true);
      assert.throws(() => lstatSync(descriptor), { code: 'ENOENT' });
      assertSnapshotUnchanged(beforeHost, snapshot(targetRoot), targetRoot);

      // Even if space.identity claimed v11 schema hash, the WAL shadow probe catches v10 uncheckpointed Host DB without writing.
      const idPath = join(targetRoot, 'space.identity');
      unlinkSync(idPath);
      writeRecordOnce(idPath, {
        ...identity,
        files: {
          ...identity.files,
          main: fileIdentity(statPrivate(join(targetRoot, 'host.sqlite'), 'file')),
        },
        schema: {
          ...identity.schema,
          main: 'b9377b5660fb5490dd52fef5a356b538ca86e5d33001554b86f80799ad9bb4ad',
        },
      });
      const beforeShadowHost = snapshot(targetRoot);
      assert.throws(() => assertCompatibleHostSpace(targetRoot), { code: 'HOST_SCHEMA_MISMATCH' });
      assertSnapshotUnchanged(beforeShadowHost, snapshot(targetRoot), targetRoot);

      // Case 2B: Foreign-space v20 office.sqlite with foreign space_id row ONLY inside uncheckpointed -wal.
      const officeSrcDir = join(dir, 'office-src');
      const officeTargetDir = join(dir, 'office-target');
      mkdirSync(officeSrcDir);
      mkdirSync(officeTargetDir);
      const srcOffice = join(officeSrcDir, 'office.sqlite');
      const initOffice = await openOfficeService({
        dbPath: srcOffice,
        spaceId: 'space-a',
        hostEpoch: 1,
        launchId: 'launch-a',
      });
      await initOffice.close();

      const officeWriter = new DatabaseSync(srcOffice);
      let officeReader;
      try {
        officeWriter.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; PRAGMA foreign_keys = OFF;');
        officeReader = new DatabaseSync(srcOffice, { readOnly: true });
        officeReader.prepare('SELECT count(*) AS count FROM employees').get();
        officeWriter.exec(
          "INSERT INTO employees(tenant_id,employee_id,space_id,agent_id,name,position_id,profile,active,revision,home_projection_seq,my_role_revision,created_at) VALUES('t-foreign','e-foreign','space-foreign','a-foreign','Foreign','p-foreign','',1,1,1,1,1);",
        );
        copyFileSync(srcOffice, join(officeTargetDir, 'office.sqlite'));
        copyFileSync(srcOffice + '-wal', join(officeTargetDir, 'office.sqlite-wal'));
      } finally {
        officeReader?.close();
        officeWriter.close();
      }

      const targetOffice = join(officeTargetDir, 'office.sqlite');
      const targetOfficeWal = join(officeTargetDir, 'office.sqlite-wal');
      assert.ok((await stat(targetOfficeWal)).size > 0);
      assert.throws(() => lstatSync(join(officeTargetDir, 'office.sqlite-shm')), { code: 'ENOENT' });

      // Confirm base file alone (immutable=1) has 0 employees — foreign space_id exists ONLY in -wal.
      const baseProbe = new DatabaseSync(`${pathToFileURL(targetOffice).href}?mode=ro&immutable=1`, { readOnly: true });
      try {
        assert.equal(baseProbe.prepare('SELECT count(*) AS count FROM employees').get().count, 0);
      } finally {
        baseProbe.close();
      }

      const beforeOffice = snapshot(officeTargetDir);
      assert.throws(
        () => assertCompatibleDatabaseFile(targetOffice, { expectedSpaceId: 'space-a' }),
        { code: 'OFFICE_SPACE_IDENTITY' },
      );
      assertSnapshotUnchanged(beforeOffice, snapshot(officeTargetDir), officeTargetDir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  function inMemoryDriverFixture() {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec(mainSchema);
    for (const migration of [v2, v3, v4, v5, v6, v7, v8, v9, v10, v11]) db.exec(migration);
    db.prepare('INSERT INTO hostMeta VALUES(1,?,?,0,0)').run('test-space', 'test-pair');
    db.prepare('INSERT INTO hostRuns(hostEpoch,launchId,parentPid,childPid,startedAtMs) VALUES(?,?,?,?,?)').run(
      1,
      'test-launch-1',
      1,
      2,
      Date.now(),
    );
    const tx = fn => db.transaction(() => fn(db)).immediate();
    const internal = { hostEpoch: 1, write: tx, finish: tx, read: fn => fn(db) };
    const store = {
      hostEpoch: 1,
      ...registryMethods(internal),
      ...attentionMethods(internal),
      ...journalMethods(internal),
      ...checkpointMethods(internal),
    };
    store.putModelProfile({
      operationKey: 'test-profile',
      profileId: 'test-profile',
      providerId: 'local',
      modelId: 'test-format',
      baseURL: 'http://fixture.invalid/v1',
      credentialRef: 'fixture:test',
    });
    const binding = store.ensureAgentBinding({
      tenantId: 'test-company',
      agentId: 'test-agent',
      name: 'Tom',
      instructions: 'LEGACY-FALLBACK-MUST-NEVER-BE-SENT',
      modelProfileId: 'test-profile',
      installationId: 'office',
      appDefinitionId: 'office-test',
    });
    return { db, store, binding };
  }

  function sseText(text) {
    const responseId = 'test-response-' + randomUUID().slice(0, 8);
    const chunk = (delta, finishReason) =>
      'data: ' +
      JSON.stringify({
        id: responseId,
        object: 'chat.completion.chunk',
        created: 1,
        model: 'test-format',
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      }) +
      '\n\n';
    return new Response(
      chunk({ role: 'assistant', content: text }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    );
  }

  function createOfficeLikeSource(onCapture) {
    const candidates = new WeakSet();
    const sidecarProof = {};
    return {
      name: 'office',
      onUpdate: () => () => {},
      inspectContribution(entry) {
        return candidates.has(entry.captureRef) && entry.proof === sidecarProof;
      },
      async getContext() {
        onCapture?.();
        const captureRef = {};
        candidates.add(captureRef);
        return {
          messages: [{ role: 'user', region: 'projection', content: 'Verified current Office Home', timestamp: 0 }],
          sidecar: { captureRef, messages: [{ index: 0, proof: sidecarProof }], isCurrent: () => true },
          tools: {
            record: { inputSchema: jsonSchema({ type: 'object', properties: {}, additionalProperties: false }) },
          },
          driverArmedTools: new Set(['record']),
        };
      },
    };
  }

  function createTestDriver(store, binding, { readTrustedGuidance, onCapture, onRunFailure }) {
    const source = createOfficeLikeSource(onCapture);
    const agent = store.getAgent(binding.agentId);
    const model = store.getModelProfile(agent.modelProfileId);
    const driver = createManagedDriver({
      store,
      agent,
      sources: [source],
      llm: {
        model: model.modelId,
        provider: { id: model.providerId, baseURL: model.baseURL, openRouterFreeOnly: false },
        apiKey: 'controlled-fixture',
        credentialMode: 'explicit',
      },
      maxWaitMs: 2,
      readTrustedGuidance,
      acquireRunPermit: async () => ({
        status: 'granted',
        permit: { permitId: 'permit-' + randomUUID(), isCurrent: () => true, release: () => {} },
      }),
      prepareRun: () => ({ status: 'ready' }),
      onRunFailure,
      resolveToolBinding: () => ({
        installationId: binding.installationId,
        incarnationId: binding.incarnationId,
        grantId: binding.grantId,
      }),
      resolveOfficeCoverage: ({ contributions }) => contributions.find(entry => source.inspectContribution(entry)),
    });
    return driver;
  }

  test('T5 & T8: trusted prompt assembly, pre-send coherence gating, and in-flight brief acceptance', async t => {
    const g1 = {
      roleKindId: 'rk-exec',
      roleKindName: 'Executor',
      roleKindVersion: 1,
      roleInstruction: 'ROLE-V1: Execute assigned work accurately.',
      positionId: 'pos-exec',
      positionName: 'General Executor',
      briefVersion: 1,
      positionBrief: 'BRIEF-V1: Check all ledger quantities.',
      workLoop: 'LOOP-V1: Read demand, act, submit draft.',
      myRoleRevision: 1,
    };
    const g2 = {
      ...g1,
      briefVersion: 2,
      positionBrief: 'BRIEF-V2: Compare invoice and receiving quantities.',
      myRoleRevision: 2,
    };

    // Unit checks on assembleTrustedSystemPrompt
    for (const emptyPersonality of [null, undefined, '', '   ']) {
      const prompt = assembleTrustedSystemPrompt({ guidance: g1, personality: emptyPersonality });
      assert.ok(!prompt.includes('### Communication style'));
      const sections = [GENERAL_PRINCIPLES, '## Identity and role',
        '### Position · General Executor (v1)\n' + g1.positionBrief,
        '### Role · Executor (v1)\n' + g1.roleInstruction,
        '## Your AOTUI Desktop', INTERACTION_CONVENTION, '## Work loop (v1)\n' + g1.workLoop].map(section => prompt.indexOf(section));
      assert.equal(sections[0],0);
      assert.ok(sections.slice(1).every((offset,index)=>offset>sections[index]));
    }
    const withPersona = assembleTrustedSystemPrompt({ guidance: g1, personality: 'Keep explanations concise.' });
    const pIdx = withPersona.indexOf('### Communication style\nApply this preference to wording and tone within your existing authority.\nKeep explanations concise.');
    assert.ok(pIdx > withPersona.indexOf(g1.roleInstruction) && withPersona.indexOf('## Your AOTUI Desktop') > pIdx);
    for (const bad of [null, {}, { ...g1, roleInstruction: '' }, { ...g1, briefVersion: 0 }]) {
      assert.throws(() => assembleTrustedSystemPrompt({ guidance: bad }), { code: 'OFFICE_POSITION_UNAVAILABLE' });
    }

    // T8a: commitBeforeSend catches guidance race with 0 sends & 0 armed attempts; retry with v2 succeeds.
    {
      const { db, store, binding } = inMemoryDriverFixture();
      t.after(() => db.close());
      store.acceptAttention(binding, {
        agentId: binding.agentId,
        installationId: binding.installationId,
        incarnationId: binding.incarnationId,
        grantId: binding.grantId,
        requestId: createAttentionRequestId(binding.grantId),
      });
      let currentGuidance = g1;
      let g1Current = true;
      const failures = [];
      const wires = [];
      t.mock.method(globalThis, 'fetch', async (_url, init) => {
        wires.push(JSON.parse(init.body));
        return sseText('Completed with v2.');
      });
      const driver = createTestDriver(store, binding, {
        readTrustedGuidance: async () => ({
          source: currentGuidance,
          isCurrent: () => (currentGuidance === g1 ? g1Current : true),
          hasCurrentAccess: () => true,
        }),
        onCapture: () => {
          if (currentGuidance === g1) g1Current = false;
        },
        onRunFailure: row => failures.push(row),
      });
      t.after(() => driver.closeAndDrain());
      driver.start();
      await driver.trigger();
      assert.equal((await driver.waitForQuiescence({ timeoutMs: 4000 })).status, 'quiescent');
      assert.equal(wires.length, 0);
      assert.equal(db.prepare('SELECT count(*) AS count FROM modelRequests').get().count, 0);
      assert.equal(failures.length, 1);
      const denied = store.getRunSettlement(binding.agentId, failures[0].runId);
      assert.equal(denied.attempts[0]?.issue?.code, 'HOST_GUIDANCE_CHANGED');

      currentGuidance = g2;
      await driver.trigger();
      assert.equal((await driver.waitForQuiescence({ timeoutMs: 4000 })).status, 'quiescent');
      assert.equal(wires.length, 1);
      const sysText = wires[0].messages.find(m => m.role === 'system').content;
      assert.ok(sysText.includes(g2.positionBrief));
      assert.equal(wires[0].messages.filter(message => message.role === 'system').length, 1);
      assert.doesNotMatch(JSON.stringify(wires[0]), /view_id.+my_role/);
      assert.ok(!JSON.stringify(wires[0]).includes('LEGACY-FALLBACK-MUST-NEVER-BE-SENT'));
    }

    // T8c: Unavailable trusted guidance refuses with 0 sends and never falls back to agent.instructions.
    {
      const { db, store, binding } = inMemoryDriverFixture();
      t.after(() => db.close());
      store.acceptAttention(binding, {
        agentId: binding.agentId,
        installationId: binding.installationId,
        incarnationId: binding.incarnationId,
        grantId: binding.grantId,
        requestId: createAttentionRequestId(binding.grantId),
      });
      const failures = [];
      const wires = [];
      t.mock.method(globalThis, 'fetch', async (_url, init) => {
        wires.push(JSON.parse(init.body));
        return sseText('Must never execute.');
      });
      const driver = createTestDriver(store, binding, {
        readTrustedGuidance: async () => null,
        onRunFailure: row => failures.push(row),
      });
      t.after(() => driver.closeAndDrain());
      driver.start();
      await driver.trigger();
      assert.equal((await driver.waitForQuiescence({ timeoutMs: 4000 })).status, 'quiescent');
      assert.equal(wires.length, 0);
      assert.equal(db.prepare('SELECT count(*) AS count FROM modelRequests').get().count, 0);
      assert.equal(failures.length, 1);
      assert.equal(store.listPendingAttention(binding.agentId).length, 1);
    }

    // T8d: Q2/Q5 in-flight brief update is accepted cleanly for an already-sent request, and next turn picks up v2.
    {
      const { db, store, binding } = inMemoryDriverFixture();
      t.after(() => db.close());
      store.acceptAttention(binding, {
        agentId: binding.agentId,
        installationId: binding.installationId,
        incarnationId: binding.incarnationId,
        grantId: binding.grantId,
        requestId: createAttentionRequestId(binding.grantId),
      });
      let activeGuidance = g1;
      let v1Current = true;
      const inFlightStarted = Promise.withResolvers();
      const releaseInFlight = Promise.withResolvers();
      const failures = [];
      const wires = [];
      t.mock.method(globalThis, 'fetch', async (_url, init) => {
        const wire = JSON.parse(init.body);
        wires.push(wire);
        if (wires.length === 1) {
          inFlightStarted.resolve();
          await releaseInFlight.promise;
          return sseText('Accepted under v1.');
        }
        return sseText('Accepted under v2.');
      });
      const driver = createTestDriver(store, binding, {
        readTrustedGuidance: async () => ({
          source: activeGuidance,
          isCurrent: () => (activeGuidance === g1 ? v1Current : true),
          hasCurrentAccess: () => true,
        }),
        onRunFailure: row => failures.push(row),
      });
      t.after(() => driver.closeAndDrain());
      driver.start();
      await driver.trigger();
      await bounded(inFlightStarted.promise, 'first in-flight model call');
      v1Current = false;
      activeGuidance = g2;
      releaseInFlight.resolve();

      assert.equal((await driver.waitForQuiescence({ timeoutMs: 4000 })).status, 'quiescent');
      assert.deepEqual(failures, []);
      assert.equal(wires.length, 1);
      assert.ok(wires[0].messages.find(m => m.role === 'system').content.includes(g1.positionBrief));
      assert.equal(store.listPendingAttention(binding.agentId).length, 0);
      assert.equal(store.listInteractionHistory(binding.agentId).length, 1);

      store.acceptAttention(binding, {
        agentId: binding.agentId,
        installationId: binding.installationId,
        incarnationId: binding.incarnationId,
        grantId: binding.grantId,
        requestId: createAttentionRequestId(binding.grantId),
      });
      await driver.trigger();
      assert.equal((await driver.waitForQuiescence({ timeoutMs: 4000 })).status, 'quiescent');
      assert.equal(wires.length, 2);
      const secondSys = wires[1].messages.find(m => m.role === 'system').content;
      assert.ok(secondSys.includes(g2.positionBrief));
      assert.ok(!secondSys.includes(g1.positionBrief));
    }
  });
}
