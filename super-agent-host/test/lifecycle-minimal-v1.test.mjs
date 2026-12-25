import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import Database from 'better-sqlite3';
import { openOfficeService } from '@aotui/office-app/service';
import { createScheduler } from '../src/agent/scheduler.mjs';
import { bindRuntimeJournal } from '../src/agent/runtime-journal.mjs';
import { createAttentionRequestId, openHostFromParent, provisionHostSpace } from '../src/storage/index.mjs';
import { attentionMethods } from '../src/storage/attention.mjs';
import { journalMethods } from '../src/storage/journal.mjs';
import { recoveryMethods } from '../src/storage/recovery.mjs';
import { registryMethods } from '../src/storage/registry.mjs';
import { resourceMethods } from '../src/storage/resources.mjs';
import { productApplications } from '../src/agent/product-applications.mjs';
import { inspectSpace } from '../src/storage/files.mjs';
import { reserveLaunch, persistBinding, persistExit } from '../src/launcher/protocol.mjs';
import { recoverPredecessors } from '../src/storage/recovery.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHumanService } from '../src/human-api/service.mjs';

function openDirectStore(root) {
  provisionHostSpace(root);
  const db = new Database(join(root, 'host.sqlite'), { fileMustExist: true });
  db.pragma('foreign_keys = ON');
  const hostEpoch = 1;
  db.prepare('INSERT INTO hostRuns(hostEpoch,launchId,parentPid,childPid,startedAtMs,parentObservedExitMs) VALUES(?,?,?,?,?,NULL)')
    .run(hostEpoch, 'launch-test-1', process.pid, process.pid, Date.now());
  const read = fn => fn(db);
  const write = fn => db.transaction(() => fn(db))();
  const finish = write;
  return {
    db,
    hostEpoch,
    health: () => ({ status: 'healthy' }),
    ...registryMethods({ read, write, hostEpoch }),
    ...attentionMethods({ read, write, finish, hostEpoch }),
    ...journalMethods({ read, write, finish, hostEpoch }),
    ...recoveryMethods({ write, hostEpoch }),
    ...resourceMethods({ read, write, finish, hostEpoch }),
    close: () => db.close(),
  };
}

function gate() {
  let open;
  const promise = new Promise(resolve => { open = resolve; });
  return { promise, open };
}

async function until(check, label = 'condition', timeoutMs = 6000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(10);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

test('rapid pause -> resume -> pause refunds reserved attention attempts and restart->stop never resurrects paused=0', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-attempts-')));
  const root = join(dir, 'space');
  const store = openDirectStore(root);
  try {
    const profile = store.putModelProfile({
      operationKey: 'p', providerId: 'compatible', modelId: 'm', baseURL: 'http://127.0.0.1:1/v1', credentialRef: 'ref-1',
    });
    const inst = store.ensureAgentBinding({
      agentId: 'a1', tenantId: 't1', name: 'A1', modelProfileId: profile.profileId,
      installationId: 'office', appDefinitionId: 'office',
    });
    const { attentionId } = store.acceptAttention(
      { principalId: inst.principalId, grantId: inst.grantId },
      { requestId: createAttentionRequestId(inst.grantId), agentId: 'a1', installationId: 'office', incarnationId: inst.incarnationId, grantId: inst.grantId },
    );
    const sess = store.getSession('a1');
    const req = { requestId: 'mr-1' };
    store.armModelAttempt({
      agentId: 'a1', requestId: req.requestId, runId: 'run-1', permitId: 'perm-1', sessionId: sess.sessionId,
      controlRevision: 1, profileRevision: profile.revision, publicationSeq: 0, checkpointId: null,
      mode: 'normal', purpose: 'business', attemptOrdinal: 1, inputDigest: 'd1', inputBytes: 10,
      attentionIds: [attentionId],
    });
    assert.equal(store.listPendingAttention('a1', 10)[0].attempts, 1);

    // User pauses (rev 1 -> 2), then immediately resumes (rev 2 -> 3) BEFORE run-1 settles!
    const p1 = store.setControl({
      tenantId: 't1', operationKey: 'pause-1', agentId: 'a1', expectedControlRevision: 1, action: 'pause', reason: 'Stop',
    }, { withReplay: true });
    assert.equal(p1.agent.paused, true);
    assert.equal(p1.agent.controlRevision, 2);

    const r1 = store.setControl({
      tenantId: 't1', operationKey: 'resume-1', agentId: 'a1', expectedControlRevision: 2, action: 'resume', reason: 'Start',
    }, { withReplay: true });
    assert.equal(r1.agent.paused, false);
    assert.equal(r1.agent.controlRevision, 3);

    // Now the cancelled run-1 settles — attempt MUST still be refunded!
    store.recordRunSettlement({
      agentId: 'a1', runId: 'run-1', permitId: 'perm-1', kind: 'denied-or-cancelled',
      attempts: [{ attempt: { requestCorrelation: req.requestId, attemptOrdinal: 1 }, transport: 'not-attempted', acceptance: 'not-accepted' }],
      committedBatchRefs: [], unresolvedOperationIds: [], cleanup: [], omittedEvidence: [],
    });
    const after = store.listPendingAttention('a1', 10)[0];
    assert.equal(after.attempts, 0);
    assert.equal(after.blockedReason, null);

    // Interleaved restart -> immediate stop stays paused=1.
    const rst = store.setControl({
      tenantId: 't1', operationKey: 'restart-1', agentId: 'a1', expectedControlRevision: 3, action: 'restart', reason: 'Restart',
    }, { withReplay: true });
    assert.equal(rst.agent.paused, false);
    const stop = store.setControl({
      tenantId: 't1', operationKey: 'stop-after-restart', agentId: 'a1', expectedControlRevision: rst.agent.controlRevision, action: 'pause', reason: 'Stop now',
    }, { withReplay: true });
    assert.equal(stop.agent.paused, true);
    assert.equal(store.getAgent('a1').paused, true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('in-flight tool unknown preserves recovery item, blocks settledSession until resolved, and recordRecoveryResolution restores continuation', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-unknown-')));
  const root = join(dir, 'space');
  const store = openDirectStore(root);
  try {
    const profile = store.putModelProfile({
      operationKey: 'p', providerId: 'compatible', modelId: 'm', baseURL: 'http://127.0.0.1:1/v1', credentialRef: 'ref-1',
    });
    const inst = store.ensureAgentBinding({
      agentId: 'a1', tenantId: 't1', name: 'A1', modelProfileId: profile.profileId,
      installationId: 'office', appDefinitionId: 'office',
    });
    const sess = store.getSession('a1');
    const req = { requestId: 'mr-1' };
    store.armModelAttempt({
      agentId: 'a1', requestId: req.requestId, runId: 'run-1', permitId: 'perm-1', sessionId: sess.sessionId,
      controlRevision: 1, profileRevision: profile.revision, publicationSeq: 0, checkpointId: null,
      mode: 'normal', purpose: 'business', attemptOrdinal: 1, inputDigest: 'd1', inputBytes: 10,
      attentionIds: [],
    });
    const accepted = store.recordAcceptedResponse({
      requestId: req.requestId, attemptOrdinal: 1, inputDigest: 'd1', finishReason: 'tool-calls',
      parts: [{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'office-Home-create_task', args: {} }],
      operations: [{
        toolCallId: 'tc-1', publicToolName: 'office-Home-create_task',
        installationId: 'office', incarnationId: inst.incarnationId, grantId: inst.grantId,
      }],
    });
    const opId = accepted.operations[0].operationId;
    store.armOperation({ operationId: opId });
    const fact = store.recordOperationFact({
      operationId: opId, factId: 'killed-in-flight', status: 'unknown', source: 'managed-driver',
      result: { toolCallId: 'tc-1', toolName: 'office-Home-create_task', outcomeStatus: 'unknown' }, attempted: true,
    });
    const delivery = store.recordToolDelivery({
      operationId: opId, executionRecordRef: fact.recordRef,
      part: { type: 'tool-result', toolCallId: 'tc-1', toolName: 'office-Home-create_task', result: { status: 'unknown' } },
    });
    // Publishing the tool batch MUST NOT overwrite recovery_required while activeRecoveryItems exists!
    store.publishInteraction({
      requestId: req.requestId,
      toolResults: [{ type: 'tool-result', toolCallId: 'tc-1', toolName: 'office-Home-create_task', result: { status: 'unknown' } }],
      deliveryRecordRefs: [delivery.recordRef],
    });
    store.recordRunSettlement({
      agentId: 'a1', runId: 'run-1', permitId: 'perm-1', kind: 'tool-round',
      attempts: [{ attempt: { requestCorrelation: req.requestId, attemptOrdinal: 1 }, transport: 'attempted', acceptance: 'committed' }],
      committedBatchRefs: [req.requestId], unresolvedOperationIds: [opId], cleanup: [], omittedEvidence: [],
    });

    assert.equal(store.getSession('a1').continuation, 'recovery_required');
    assert.equal(store.listRecoveryItems('a1', 10).length, 1);
    assert.equal(store.listPendingCrashFacts('a1', 10).length, 1); // same-epoch settled Crash Note visible!
    assert.equal(store.modelSwitchReady('a1'), false);

    // Pause -> resolve unknown item -> continuation restores to followup_pending and settledSession accepts resolved unknown!
    const item = store.listRecoveryItems('a1', 10)[0];
    store.recordRecoveryResolution({
      operationId: opId, expectedFactVersion: item.factVersion, source: 'authorized_human_review', evidenceRef: 'owner-check-1',
    });
    assert.equal(store.listRecoveryItems('a1', 10).length, 0);
    assert.equal(store.getSession('a1').continuation, 'followup_pending');
    assert.equal(store.getOperation(opId).status, 'unknown'); // historical unknown fact preserved!

    // Verify via real settledSession / stageModelCutover precondition (requires cutoverReady -> settledSession).
    store.db.prepare("UPDATE sessions SET continuation='idle' WHERE agentId='a1'").run();
    store.db.prepare('UPDATE agents SET paused=1 WHERE agentId=?').run('a1');
    const prof2 = store.putModelProfile({
      operationKey: 'p2', providerId: 'compatible', modelId: 'm2', baseURL: 'http://127.0.0.1:1/v1', credentialRef: 'ref-2',
    });
    const cutover = store.stageModelCutover({
      tenantId: 't1', operationKey: 'cut-after-resolve', agentId: 'a1',
      expectedControlRevision: 1, modelProfileId: prof2.profileId,
      expectedProfileRevision: prof2.revision,
    }, () => true, true);
    assert.equal(cutover.status, 'awaiting_source_approval');
    assert.equal(store.getOperation(opId).status, 'unknown'); // historical unknown preserved!
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Office prepareWorker is idempotent on bindingId and reconcileUnstartedWorker safely clears lost replies', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-office-idemp-')));
  const office = await openOfficeService({
    dbPath: join(dir, 'office.sqlite'), spaceId: 'sp1', hostEpoch: 1, launchId: 'launch-1',
  });
  try {
    await office.provisionTenant({
      operationKey: 'prov-1',
      tenant: { tenantId: 't1', name: 'T1', overview: 'Test' },
      units: { root: { unitId: 'u-root' }, orgDesign: { unitId: 'u-org' }, rapidResponse: { unitId: 'u-rapid' } },
      roleKinds: { chiefRouter: { roleKindId: 'rk-c' }, departmentRouter: { roleKindId: 'rk-d' }, executor: { roleKindId: 'rk-e' } },
      positions: { companyHead: { positionId: 'p-c' }, orgDesignHead: { positionId: 'p-d' }, generalExecutor: { positionId: 'p-e' } },
      employees: {
        companyHead: { employeeId: 'e-c', agentId: 'a-c', name: 'Chief', profile: 'Chief' },
        orgDesignHead: { employeeId: 'e-d', agentId: 'a-d', name: 'Router', profile: 'Router' },
        generalExecutor: { employeeId: 'e-e', agentId: 'a-e', name: 'Exec', profile: 'Exec' },
      },
    });
    const binding = {
      tenantId: 't1', employeeId: 'e-c', agentId: 'a-c',
      installationId: 'office', incarnationId: 'inc-1', grantId: 'g-1',
      bindingId: 'rr-office-1',
    };
    await office.configureInstallation(binding);

    // Absent row reports unstarted=true (serialized on Office DB worker).
    assert.deepEqual(await office.reconcileUnstartedWorker('rr-never-inserted'), { unstarted: true });

    // Prepare with bindingId twice returns same bindingId with fresh credential.
    const first = await office.prepareWorker(binding);
    const second = await office.prepareWorker(binding);
    assert.equal(first.bindingId, 'rr-office-1');
    assert.equal(second.bindingId, 'rr-office-1');
    assert.notEqual(first.config.office.credential, second.config.office.credential);

    // Reconciling an unstarted launch marks it released and unstarted=true.
    assert.deepEqual(await office.reconcileUnstartedWorker('rr-office-1'), { unstarted: true });

    // Now a fresh bindingId can prepare cleanly without RELEASE_UNVERIFIED!
    const next = await office.prepareWorker({ ...binding, bindingId: 'rr-office-2' });
    assert.equal(next.bindingId, 'rr-office-2');
    await office.bindWorkerInstance('rr-office-2', 'rt-inst-1');
    assert.deepEqual(await office.reconcileUnstartedWorker('rr-office-2'), { unstarted: false });
  } finally {
    await office.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('slow Office ACK >1000ms still commits and wakes scheduler; mock store transient SQLITE_BUSY buffers proof and retries on pump', async () => {
  const releasedAcks = [];
  const proofs = new Map();
  let ackCount = 0;
  let failCloseOnce = true;
  const resources = new Map();
  const agents = new Map([['a', { agentId: 'a', tenantId: 't', desktopId: 'd-a', modelProfileId: 'p', controlRevision: 1, enabled: true, paused: false, pendingAttentionCount: 0 }]]);
  const installs = new Map([['a', { agentId: 'a', installationId: 'office', incarnationId: 'inc-a', grantId: 'g-a', grantRevision: 1, grantStatus: 'active', enabled: true, toolsEnabled: true }]]);
  const store = {
    health: () => ({ status: 'healthy' }),
    getModelProfile: () => ({ profileId: 'p', revision: 1, providerId: 'compatible', modelId: 'm', credentialRef: 'ref', baseURL: 'http://127.0.0.1' }),
    getAgent: id => agents.get(id),
    listAgents: () => [...agents.values()],
    getInstallation: (id, app) => app === 'office' ? installs.get(id) : null,
    listPendingAttention: () => [],
    listEligibleAttention: () => [],
    listPendingCrashFacts: () => [],
    listUnacknowledgedHandoffs: () => [],
    listReleaseProofs: () => [...proofs.values()],
    acknowledgeReleaseProof: id => { ackCount++; proofs.delete(id); },
    getResource: id => resources.get(id),
    findRuntimeResource: target => [...resources.values()].find(r => r.instanceId === target.instanceId),
    recordResourceClose({ resourceRunId, runtimeInstanceId, report }) {
      if (failCloseOnce) { failCloseOnce = false; throw Object.assign(new Error('transient sqlite busy'), { code: 'SQLITE_BUSY' }); }
      const r = resources.get(resourceRunId);
      assert.equal(r.runtimeInstanceId, runtimeInstanceId);
      assert.equal(report.resourcesReleased, true);
      r.status = 'released';
      proofs.set(resourceRunId, { ...r, reason: 'close_released', hostEpoch: 1, releasedAtMs: Date.now() });
    },
    recordDesktopCloseReport() {},
    getLastDesktopCloseReport: () => null,
    listResources: id => [...resources.values()].filter(r => r.agentId === id),
    reserveRecoveryActivation: () => ({ permitted: true }),
  };

  // Part 1: slow Office ACK (>1000ms) commits and wakes!
  proofs.set('rr-slow', {
    resourceRunId: 'rr-slow', agentId: 'a', installationId: 'office', incarnationId: 'inc-a',
    grantId: 'g-a', reason: 'close_released', hostEpoch: 1, releasedAtMs: Date.now(), runtimeInstanceId: 'inst-slow',
  });
  resources.set('rr-slow', {
    resourceRunId: 'rr-slow', agentId: 'a', installationId: 'office', incarnationId: 'inc-a',
    grantId: 'g-a', hostEpoch: 1, runtimeInstanceId: 'inst-slow', status: 'released',
  });
  const slowRelease = gate();
  const office = {
    async readOrganization() { return { employees: [{ agentId: 'a', employeeId: 'e-a', active: true, name: 'A', role: 'chief' }] }; },
    listPendingAttentions: async () => [],
    async onAppInstanceReleased(proof) {
      await slowRelease.promise;
      releasedAcks.push(proof);
    },
  };
  const scheduler = createScheduler({
    store, office, root: '/tmp', vault: { resolve: () => 'k' }, events: { invalidate() {} },
    drainTimeoutMs: 1000,
    platformFactory: async () => ({
      createDesktopId: id => id,
      SemanticAOTUIDrivenSource: class { constructor() {} inspectContribution(p) { return p; } async dispose() {} },
      createManagedDriver: () => ({ start() {}, trigger() {}, async closeAndDrain() { return { status: 'quiescent', sealed: true }; } }),
      createRuntime: () => ({ retryExecutionFacts: () => ({ status: 'ready' }), beginClose: () => ({ waitForResourcesReleased: async () => ({ status: 'released', report: { resourcesReleased: true } }) }) }),
    }),
  });
  await scheduler.start();
  await delay(1150);
  assert.equal(ackCount, 0);
  slowRelease.open();
  await until(() => ackCount === 1, 'slow Office ACK persisted');
  assert.equal(proofs.size, 0);
  await scheduler.close();

  // Part 2 (mock store): transient SQLITE_BUSY is recoverable by scheduler pump().
  // Note: production storage/index.mjs makeStore sets faulted=true on unexpected SQLite errors
  // (see the dedicated openHostFromParent fault-gate test below).
  const retryProofs = new Map();
  const retryResources = new Map();
  const releasedIds = new Set();
  let failOnce = true;
  let pumpAcked = 0;
  let pumpOfficeReleased = 0;
  let firstResourceId;
  const pAgents = new Map([['p', { agentId: 'p', tenantId: 't', desktopId: 'd-p', modelProfileId: 'pr', controlRevision: 1, enabled: true, paused: false, pendingAttentionCount: 1 }]]);
  const pInstalls = new Map([['p', { agentId: 'p', installationId: 'office', incarnationId: 'inc-p', grantId: 'g-p', grantRevision: 1, grantStatus: 'active', enabled: true, toolsEnabled: true }]]);
  const pStore = {
    health: () => ({ status: 'healthy' }),
    getModelProfile: () => ({ profileId: 'pr', revision: 1, providerId: 'compatible', modelId: 'm', credentialRef: 'ref', baseURL: 'http://127.0.0.1' }),
    getAgent: id => pAgents.get(id),
    listAgents: () => [...pAgents.values()],
    getInstallation: (id, app) => app === 'office' ? pInstalls.get(id) : null,
    listPendingAttention: () => [{ agentId: 'p', attentionId: 'att-p', requestId: 'req-p', installationId: 'office', incarnationId: 'inc-p', grantId: 'g-p' }],
    listEligibleAttention: () => pStore.listPendingAttention(),
    listPendingCrashFacts: () => [],
    getSession: () => ({ continuation: 'idle' }),
    reserveRecoveryActivation: () => ({ permitted: true }),
    listUnacknowledgedHandoffs: () => [],
    listReleaseProofs: () => [...retryProofs.values()],
    acknowledgeReleaseProof: id => { pumpAcked++; retryProofs.delete(id); },
    beginResource(input) {
      const resourceRunId = randomUUID();
      if (!firstResourceId) firstResourceId = resourceRunId;
      const r = { ...input, resourceRunId, status: 'reserved' };
      retryResources.set(r.resourceRunId, r);
      return r;
    },
    armLifecyclePhase({ resourceRunId, target }) {
      Object.assign(retryResources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' });
      return { authorizationRef: randomUUID() };
    },
    bindAllocatedResource({ resourceRunId, target }) {
      Object.assign(retryResources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' });
    },
    findRuntimeResource: t => [...retryResources.values()].find(r => r.instanceId === t.instanceId) ?? null,
    recordResourceClose({ resourceRunId, runtimeInstanceId, report }) {
      if (failOnce) { failOnce = false; throw Object.assign(new Error('transient sqlite busy'), { code: 'SQLITE_BUSY' }); }
      const r = retryResources.get(resourceRunId);
      assert.equal(r.runtimeInstanceId, runtimeInstanceId);
      assert.equal(report.resourcesReleased, true);
      r.status = 'released';
      releasedIds.add(resourceRunId);
      retryProofs.set(resourceRunId, { ...r, reason: 'close_released', hostEpoch: 1, releasedAtMs: Date.now() });
    },
    getResource: id => retryResources.get(id),
    recordDesktopCloseReport() {},
    getLastDesktopCloseReport: () => null,
    listResources: id => [...retryResources.values()].filter(r => r.agentId === id),
  };
  let releaseCallbackThrown = false;
  let seq = 0;
  const pScheduler = createScheduler({
    store: pStore,
    office: {
      async readOrganization() { return { employees: [{ agentId: 'p', employeeId: 'e-p', active: true, name: 'P', role: 'chief' }] }; },
      listPendingAttentions: async () => [],
      async prepareWorker() { return { bindingId: 'b-p-' + (++seq), config: {} }; },
      async bindWorkerInstance() {},
      async discardUnstartedWorker() {},
      async onAppInstanceReleased() { pumpOfficeReleased++; },
    },
    root: '/tmp', vault: { resolve: () => 'k' }, events: { invalidate() {} },
    drainTimeoutMs: 1000, closeGraceMs: 20, closeDrainTimeoutMs: 400,
    platformFactory: async () => ({
      createDesktopId: id => id,
      SemanticAOTUIDrivenSource: class { constructor() {} inspectContribution(p) { return p; } async dispose() {} },
      createManagedDriver: cfg => ({
        start() { cfg.onWorkChanged({ running: true, sealed: false, pending: false, runInFlight: false }); },
        trigger() {},
        async closeAndDrain() { return { status: 'quiescent', sealed: true }; },
      }),
      createRuntime: ({ managedExecution }) => ({
        retryExecutionFacts: () => ({ status: 'ready' }),
        async createDesktop({ id }) {
          const apps = new Map();
          return {
            id,
            listApps: () => [...apps.values()],
            registerApp(d) { apps.set(d.installationId, { installationId: d.installationId, registrationId: 'reg-p-' + seq, status: 'registered' }); },
            unregisterApp: n => apps.delete(n),
            openApp(n) {
              const e = apps.get(n);
              Object.assign(e, { instanceId: 'inst-pump-' + seq, appId: 'app-p', status: 'running' });
              managedExecution.armLifecyclePhase({ phase: 'backend_start', target: { ...e, desktopId: id } });
              return Promise.resolve(e);
            },
            beginClose() {
              const e = apps.get('office');
              if (e?.instanceId && e.status !== 'registered') {
                try {
                  managedExecution.onAppResourcesReleased({ ...e, desktopId: id, resourcesReleased: true });
                } catch (err) {
                  if (err.code !== 'SQLITE_BUSY') throw err;
                  releaseCallbackThrown = true;
                }
                e.status = 'registered';
              }
              return { waitForResourcesReleased: async () => ({ status: 'released', report: { scope: 'desktop', desktopId: id, resourcesReleased: true, failures: [], unresolvedInvocations: [] } }) };
            },
          };
        },
        beginClose: () => ({ waitForResourcesReleased: async () => ({ status: 'released', report: { resourcesReleased: true } }) }),
      }),
    }),
  });
  await pScheduler.start();
  await until(() => firstResourceId && pScheduler.hasLivePack('p') && retryResources.get(firstResourceId)?.status === 'bound', 'p live pack bound');
  pAgents.set('p', { ...pAgents.get('p'), paused: true });
  await pScheduler.control({ agentId: 'p', employeeId: 'e-p', active: true, tenantId: 't' }, { action: 'retry_close' }).catch(() => {});
  assert.equal(releaseCallbackThrown, true, 'first onAppResourcesReleased must have thrown SQLITE_BUSY');
  // Production scheduler pump() automatically retries the buffered proof and completes Office ACK!
  await until(() => releasedIds.has(firstResourceId) && pumpOfficeReleased === 1 && pumpAcked === 1, 'scheduler pump auto-flushed buffered release proof');
  await pScheduler.close();
});

test('service.control returns immediately without blocking on drain and allows pause during privilege narrowing', async () => {
  const closeGate = gate();
  let controlState = { agentId: 'a', tenantId: 't', controlRevision: 1, paused: false, enabled: true, recoveryBlocked: false, revocationConverging: true, pendingAttentionCount: 0 };
  const store = {
    hostEpoch: 1,
    health: () => ({ status: 'healthy' }),
    getAgent: () => controlState,
    listInstallations: () => [],
    listRecoveryItems: () => [],
    setControl(input, options) {
      assert.equal(input.action, 'pause');
      controlState = { ...controlState, paused: true, controlRevision: controlState.controlRevision + 1 };
      return options?.withReplay ? { agent: controlState, replayed: false } : controlState;
    },
  };
  let applyCalled = false;
  const scheduler = {
    isChangingPosition: () => true,
    isScopedChangeActive: () => false,
    isRestarting: () => false,
    lastCloseReport: () => null,
    activity: employee => ({
      employeeId: employee.employeeId, agentId: employee.agentId, displayName: employee.name,
      role: 'chief', employmentStatus: 'active', hostStatus: { primary: 'Closing' },
      blockingReason: 'admin_paused', pendingAttentionCount: 0, associatedTasks: [], asOf: new Date().toISOString(),
    }),
    applyControl() {
      applyCalled = true;
      // Background drain takes arbitrarily long; HTTP control must NOT wait!
      void closeGate.promise;
    },
    async control() {
      await closeGate.promise;
    },
  };
  const service = createHumanService({
    store,
    office: {
      readOrganization: async () => ({ employees: [{ agentId: 'a', employeeId: 'e-a', name: 'Chief', active: true, isCompanyHead: true }] }),
      getEmployeeWork: async () => ({ associatedTasks: [] }),
    },
    events: { invalidate() {} },
    vault: { available: () => true },
    scheduler,
  });
  const started = Date.now();
  const result = await service.control({ tenantId: 't' }, {}, {
    operationKey: 'pause-now', agentId: 'a', action: 'pause', expectedControlRevision: 1, reason: 'Stop immediately',
  });
  assert.ok(Date.now() - started < 200, 'HTTP control must return immediately without waiting for drain');
  assert.equal(applyCalled, true);
  assert.equal(result.agent.operationalControl.paused, true);
  assert.equal(result.agent.operationalControl.controlRevision, 2);
  closeGate.open();
});

test('two-stage close upgrades graceful beginClose to terminateOnly and never reports release on timeout', async () => {
  const closeArgs = [];
  const fResources = new Map();
  let allowRelease = false;
  const releaseGate = gate();
  const store = {
    health: () => ({ status: 'healthy' }),
    getModelProfile: () => ({ profileId: 'p', revision: 1, providerId: 'compatible', modelId: 'm', credentialRef: 'ref', baseURL: 'http://127.0.0.1' }),
    getAgent: () => ({ agentId: 'a', tenantId: 't', desktopId: 'd-a', modelProfileId: 'p', controlRevision: 1, enabled: true, paused: false, pendingAttentionCount: 1 }),
    listAgents: () => [store.getAgent()],
    getInstallation: () => ({ agentId: 'a', installationId: 'office', incarnationId: 'inc-a', grantId: 'g-a', grantRevision: 1, grantStatus: 'active', enabled: true, toolsEnabled: true }),
    listPendingAttention: () => [{ agentId: 'a', attentionId: 'att-1', requestId: 'req-1', installationId: 'office', incarnationId: 'inc-a', grantId: 'g-a' }],
    listEligibleAttention: () => store.listPendingAttention(),
    listPendingCrashFacts: () => [],
    getSession: () => ({ continuation: 'idle' }),
    reserveRecoveryActivation: () => ({ permitted: true }),
    listUnacknowledgedHandoffs: () => [],
    listReleaseProofs: () => [],
    beginResource(input) {
      const row = { ...input, resourceRunId: randomUUID(), status: 'reserved' };
      fResources.set(row.resourceRunId, row);
      return row;
    },
    armLifecyclePhase({ resourceRunId, target }) {
      Object.assign(fResources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' });
      return { authorizationRef: randomUUID() };
    },
    bindAllocatedResource({ resourceRunId, target }) {
      Object.assign(fResources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' });
    },
    findRuntimeResource: target => [...fResources.values()].find(r => r.instanceId === target.instanceId),
    recordResourceClose({ resourceRunId, report }) {
      if (report.resourcesReleased) fResources.get(resourceRunId).status = 'released';
    },
    getResource: id => fResources.get(id),
    recordDesktopCloseReport() {},
    getLastDesktopCloseReport: () => null,
    listResources: () => [...fResources.values()],
  };
  const office = {
    async readOrganization() { return { employees: [{ agentId: 'a', employeeId: 'e-a', active: true, name: 'A', role: 'chief' }] }; },
    listPendingAttentions: async () => [],
    async prepareWorker() { return { bindingId: 'b-1', config: {} }; },
    async bindWorkerInstance() {},
    async discardUnstartedWorker() {},
    async onAppInstanceReleased() {},
  };
  const scheduler = createScheduler({
    store, office, root: '/tmp', vault: { resolve: () => 'k' }, events: { invalidate() {} },
    closeGraceMs: 40, closeDrainTimeoutMs: 400, drainTimeoutMs: 1000,
    platformFactory: async () => ({
      createDesktopId: id => id,
      SemanticAOTUIDrivenSource: class { constructor() {} inspectContribution(p) { return p; } async dispose() {} },
      createManagedDriver: cfg => ({
        start() { cfg.onWorkChanged({ running: true, sealed: false, pending: false, runInFlight: false }); },
        trigger() {},
        async closeAndDrain() { return { status: 'quiescent', sealed: true }; },
      }),
      createRuntime: ({ managedExecution }) => ({
        retryExecutionFacts: () => ({ status: 'ready' }),
        async createDesktop({ id }) {
          const apps = new Map();
          return {
            id,
            listApps: () => [...apps.values()],
            registerApp(def) { apps.set(def.installationId, { installationId: def.installationId, registrationId: 'reg-1', status: 'registered' }); },
            unregisterApp: n => apps.delete(n),
            openApp(n) {
              const e = apps.get(n);
              Object.assign(e, { instanceId: 'inst-1', appId: 'app-1', status: 'running' });
              managedExecution.armLifecyclePhase({ phase: 'backend_start', target: { ...e, desktopId: id } });
              return Promise.resolve(e);
            },
            beginClose(opts) {
              closeArgs.push(opts ?? null);
              if (opts?.terminateOnly && allowRelease) {
                const e = apps.get('office');
                managedExecution.onAppResourcesReleased({ ...e, desktopId: id, resourcesReleased: true });
                e.status = 'registered';
                releaseGate.open();
              }
              return {
                waitForResourcesReleased: async () => {
                  await releaseGate.promise;
                  return { status: 'released', report: { scope: 'desktop', desktopId: id, resourcesReleased: true, failures: [], unresolvedInvocations: [] } };
                },
              };
            },
          };
        },
        beginClose: () => ({ waitForResourcesReleased: async () => ({ status: 'released', report: { resourcesReleased: true } }) }),
      }),
    }),
  });
  await scheduler.start();
  await until(() => scheduler.hasLivePack('a') && fResources.size === 1, 'live pack active');
  allowRelease = true;
  await scheduler.control({ agentId: 'a', employeeId: 'e-a', active: true, name: 'A' }, { action: 'retry_close' });
  assert.deepEqual(closeArgs, [null, { terminateOnly: true }]);
  assert.equal([...fResources.values()][0].status, 'released');
  await scheduler.close();
});

test('backend_start rejection cancels reserved resource and discards Office launch without bindAllocatedResource', async () => {
  const eventsLog = [];
  const fResources = new Map();
  const store = {
    health: () => ({ status: 'healthy' }),
    getModelProfile: () => ({ profileId: 'p', revision: 1, providerId: 'compatible', modelId: 'm', credentialRef: 'ref', baseURL: 'http://127.0.0.1' }),
    getAgent: () => ({ agentId: 'a', tenantId: 't', desktopId: 'd-a', modelProfileId: 'p', controlRevision: 1, enabled: true, paused: false, pendingAttentionCount: 1 }),
    listAgents: () => [store.getAgent()],
    getInstallation: () => ({ agentId: 'a', installationId: 'office', incarnationId: 'inc-a', grantId: 'g-a', grantRevision: 1, grantStatus: 'active', enabled: true, toolsEnabled: true }),
    listPendingAttention: () => [{ agentId: 'a', attentionId: 'att-1', requestId: 'req-1', installationId: 'office', incarnationId: 'inc-a', grantId: 'g-a' }],
    listEligibleAttention: () => store.listPendingAttention(),
    listPendingCrashFacts: () => [],
    getSession: () => ({ continuation: 'idle' }),
    reserveRecoveryActivation: () => ({ permitted: true }),
    listUnacknowledgedHandoffs: () => [],
    listReleaseProofs: () => [],
    beginResource(input) {
      const row = { ...input, resourceRunId: randomUUID(), status: 'reserved' };
      fResources.set(row.resourceRunId, row);
      return row;
    },
    cancelUnstartedResource(id) {
      assert.equal(fResources.get(id).status, 'reserved');
      fResources.get(id).status = 'released';
      eventsLog.push('cancelUnstartedResource');
    },
    armLifecyclePhase() {
      eventsLog.push('armLifecyclePhase');
      throw Object.assign(new Error('denied'), { code: 'HOST_RESTRICTION_PENDING' });
    },
    bindAllocatedResource() { eventsLog.push('bindAllocatedResource'); },
    findRuntimeResource: () => null,
    getResource: id => fResources.get(id),
    recordDesktopCloseReport() {},
    getLastDesktopCloseReport: () => null,
    listResources: () => [...fResources.values()],
  };
  const office = {
    async readOrganization() { return { employees: [{ agentId: 'a', employeeId: 'e-a', active: true, name: 'A', role: 'chief' }] }; },
    listPendingAttentions: async () => [],
    async prepareWorker() { return { bindingId: 'b-rej', config: {} }; },
    async bindWorkerInstance() { eventsLog.push('bindWorkerInstance'); },
    async discardUnstartedWorker(id) { eventsLog.push('discard:' + id); },
    async onAppInstanceReleased() {},
  };
  const scheduler = createScheduler({
    store, office, root: '/tmp', vault: { resolve: () => 'k' }, events: { invalidate() {} },
    drainTimeoutMs: 1000,
    platformFactory: async () => ({
      createDesktopId: id => id,
      SemanticAOTUIDrivenSource: class { constructor() {} inspectContribution(p) { return p; } async dispose() {} },
      createManagedDriver: () => ({ start() {}, trigger() {}, async closeAndDrain() { return { status: 'quiescent', sealed: true }; } }),
      createRuntime: ({ managedExecution }) => ({
        retryExecutionFacts: () => ({ status: 'ready' }),
        async createDesktop({ id }) {
          const apps = new Map();
          return {
            id,
            listApps: () => [...apps.values()],
            registerApp(def) { apps.set(def.installationId, { installationId: def.installationId, registrationId: 'reg-1', status: 'registered' }); },
            unregisterApp: n => apps.delete(n),
            openApp(n) {
              const e = apps.get(n);
              const res = managedExecution.armLifecyclePhase({ phase: 'backend_start', target: { ...e, instanceId: 'inst-rej', appId: 'app-1', desktopId: id } });
              assert.equal(res.status, 'rejected');
              return Promise.reject(Object.assign(new Error('rejected'), { code: 'HOST_RESTRICTION_PENDING' }));
            },
            beginClose: () => ({ waitForResourcesReleased: async () => ({ status: 'released', report: { scope: 'desktop', desktopId: id, resourcesReleased: true, failures: [], unresolvedInvocations: [] } }) }),
          };
        },
        beginClose: () => ({ waitForResourcesReleased: async () => ({ status: 'released', report: { resourcesReleased: true } }) }),
      }),
    }),
  });
  await scheduler.start();
  await until(() => eventsLog.includes('cancelUnstartedResource'), 'reserved resource cancelled after backend_start rejection');
  assert.ok(!eventsLog.includes('bindAllocatedResource'));
  assert.ok(eventsLog.includes('discard:b-rej'));
  assert.equal([...fResources.values()][0].status, 'released');
  await scheduler.close();
});

test('inProcessApp terminateOnly aborts scope signal immediately and waits for in-flight call before emitting release', async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  const { createDesktopId, createRuntime } = await import('@aotui/runtime');
  const { createApp, defineViewType } = await import('@aotui/sdk');
  const entered = gate();
  const finish = gate();
  const als = new AsyncLocalStorage();
  let signalAbortedOnClose = false;
  let activeOnClose = true;
  let releaseNotifications = 0;

  const factory = createApp({
    app_name: 'staffing_test',
    initialize(app) {
      const Home = defineViewType()({
        name: 'Home',
        id: 'staffing_test',
        multiplicity: 'single',
        tools: {
          slow_op: {
            description: 'Hold until released',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            async execute() {
              const scope = als.getStore();
              entered.open();
              await finish.promise;
              signalAbortedOnClose = scope.signal.aborted;
              activeOnClose = scope.isActive();
              return { success: true, data: { done: true } };
            },
          },
        },
      });
      app.defineViewTypes([Home]);
      app.publish(() => ({ views: [Home.frame({ context: {}, body: 'ok' })] }));
    },
  });

  const kernel = createRuntime({
    managedExecution: {
      armDispatch: () => ({ status: 'armed', authorizationRef: 'a1' }),
      armLifecyclePhase: () => ({ status: 'armed', authorizationRef: 'l1' }),
      recordExecutionFact: () => ({ status: 'committed', recordRef: 'r1' }),
      onAppResourcesReleased: () => { releaseNotifications++; },
    },
    inProcessApps: {
      'staffing-test': {
        factory,
        enterInvocation: (scope, deliver) => als.run(scope, deliver),
      },
    },
  });
  try {
    const { projectDesktop, adoptPresentation } = await import('@aotui/runtime/adapters');
    const desktop = await kernel.createDesktop({ id: createDesktopId('inproc-dt') });
    desktop.registerApp({ installationId: 'staffing', name: 'staffing_test', inProcessApp: 'staffing-test' });
    const app = await desktop.openApp('staffing');
    const turn = desktop.beginTurn();
    const sample = await turn.observe([app]);
    assert.equal(sample.status, 'observed');
    const plan = projectDesktop({
      turn,
      apps: [{ appId: app.appId, instanceId: app.instanceId }],
      catalog: desktop.listApps().map(entry => ({ app: entry })),
      capabilities: ['open', 'close', 'closeView', 'inspectRef', 'collapse'],
      entrances: ['native'],
    });
    const bound = adoptPresentation(desktop, turn, plan);
    assert.equal(bound.status, 'adopted');
    const toolCall = bound.invokeNative(
      `${app.appId}-Home-slow_op`,
      { args: {} },
      'model-op-1',
      { operation: Object.freeze({ operationId: 'op-1' }) },
    );
    await Promise.race([
      entered.promise,
      toolCall.then(r => { throw new Error('toolCall returned early: ' + JSON.stringify(r)); }),
    ]);

    const closing = desktop.beginClose({ terminateOnly: true });
    await delay(30);
    assert.equal(releaseNotifications, 0, 'inProcessApp must not emit release while in-flight call is still running');

    finish.open();
    await toolCall.catch(() => {});
    turn.release();
    const result = await closing.waitForResourcesReleased({ timeoutMs: 5000 });
    assert.equal(result.status, 'released');
    assert.equal(signalAbortedOnClose, true);
    assert.equal(activeOnClose, false);
    assert.equal(releaseNotifications, 1);
  } finally {
    await kernel.beginClose({ terminateOnly: true }).waitForResourcesReleased({ timeoutMs: 5000 });
  }
});

test('real Runtime backend_start rejection persists not-dispatched facts, cancels dynamic reserved, keeps kernel ready, and unblocks other Agents', async () => {
  const { createRuntime } = await import('@aotui/runtime');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-real-rt-rej-')));
  const root = join(dir, 'space');
  const store = openDirectStore(root);
  try {
    const profile = store.putModelProfile({
      operationKey: 'p', providerId: 'compatible', modelId: 'm', baseURL: 'http://127.0.0.1:1/v1', credentialRef: 'ref-1',
    });
    const instA = store.ensureAgentBinding({
      agentId: 'a1', tenantId: 't1', name: 'A1', modelProfileId: profile.profileId,
      installationId: 'office', appDefinitionId: 'office',
    });
    const instB = store.ensureAgentBinding({
      agentId: 'a2', tenantId: 't1', name: 'A2', modelProfileId: profile.profileId,
      installationId: 'office', appDefinitionId: 'office',
    });
    // Grant passive memory for dynamic open_app test
    const memA = store.ensureAgentBinding({
      agentId: 'a1', tenantId: 't1', name: 'A1', modelProfileId: profile.profileId,
      installationId: 'memory', appDefinitionId: 'memory',
    });
    const b1 = { agentId: 'a1', installationId: 'office', incarnationId: instA.incarnationId, grantId: instA.grantId, desktopId: store.getAgent('a1').desktopId };
    const b1Mem = { agentId: 'a1', installationId: 'memory', incarnationId: memA.incarnationId, grantId: memA.grantId, desktopId: store.getAgent('a1').desktopId };
    const b2 = { agentId: 'a2', installationId: 'office', incarnationId: instB.incarnationId, grantId: instB.grantId, desktopId: store.getAgent('a2').desktopId };

    // Part A: real Runtime + real SQLite journal directly verifying preparedLaunch=true & dynamic=true rejection
    for (const dynamic of [false, true]) {
      const targetBind = dynamic ? b1Mem : b1;
      const resource = dynamic ? null : store.beginResource({ ...targetBind, ownership: 'in_process_worker' });
      const slot = { resource, openEntered: true };
      const pack = {
        installations: new Map(),
        launches: new Map(dynamic ? [] : [[targetBind.installationId, slot]]),
        permit: { isCurrent: () => true },
        agent: targetBind,
        resourceIds: new Set(),
      };
      const trace = [];
      const origArm = store.armLifecyclePhase;
      store.armLifecyclePhase = () => { throw Object.assign(new Error('denied'), { code: 'HOST_RESTRICTION_PENDING' }); };
      try {
        const managedExecution = bindRuntimeJournal({
          store,
          byDesktop: () => pack,
          released() {},
          onUnconfirmed: e => trace.push(e.code),
          onBackendStartNotDispatched: (rid, p, id) => {
            const s = p?.launches.get(id);
            if (s?.resource.resourceRunId === rid) s.backendStartNotDispatched = true;
          },
        });
        const k = createRuntime({ managedExecution });
        const d = await k.createDesktop({ id: targetBind.desktopId });
        d.registerApp({ installationId: targetBind.installationId, name: 'test_app', modulePath: join(dir, 'never-loaded.js') });
        slot.registrationId = d.listApps()[0].registrationId;
        pack.installations.set(targetBind.installationId, { ...targetBind, registrationId: slot.registrationId, preparedLaunch: !dynamic });
        const opening = d.openApp(targetBind.installationId, { registrationId: slot.registrationId });
        const failure = await opening.catch(e => e);
        assert.equal(failure.cause?.code, 'HOST_RESTRICTION_PENDING');
        if (slot.backendStartNotDispatched && resource) store.cancelUnstartedResource(resource.resourceRunId);
        await d.beginClose().completion;
        assert.equal(k.retryExecutionFacts().status, 'ready', `dynamic=${dynamic}: real kernel must stay ready`);
        assert.deepEqual(trace, [], `dynamic=${dynamic}: no unconfirmed facts expected`);
        const rows = store.listResources('a1');
        assert.ok(rows.every(r => r.status === 'released'), `dynamic=${dynamic}: all resources must converge to released`);
        await k.beginClose().completion;
      } finally {
        store.armLifecyclePhase = origArm;
      }
    }
    assert.equal(store.db.prepare("SELECT count(*) FROM lifecycleFacts WHERE phase='backend_start' AND status='not-dispatched'").pluck().get(), 2);

    // Part B: real Scheduler + real @aotui/runtime@9.0.0-rc.3 — a1 rejected, a2 runs cleanly on shared kernel!
    store.acceptAttention(
      { principalId: instA.principalId, grantId: instA.grantId },
      { requestId: createAttentionRequestId(instA.grantId), agentId: 'a1', installationId: 'office', incarnationId: instA.incarnationId, grantId: instA.grantId },
    );
    store.acceptAttention(
      { principalId: instB.principalId, grantId: instB.grantId },
      { requestId: createAttentionRequestId(instB.grantId), agentId: 'a2', installationId: 'office', incarnationId: instB.incarnationId, grantId: instB.grantId },
    );
    let realKernel;
    let a2Allowed = false;
    const origArm2 = store.armLifecyclePhase;
    const rejectedOffice = [];
    store.armLifecyclePhase = input => {
      if (input.target?.desktopId === b1.desktopId) {
        rejectedOffice.push(input.resourceRunId);
        throw Object.assign(new Error('denied'), { code: 'HOST_RESTRICTION_PENDING' });
      }
      return origArm2(input);
    };
    const a2Ready = gate();
    const scheduler = createScheduler({
      store,
      office: {
        async readOrganization() {
          return {
            employees: [
              { agentId: 'a1', employeeId: 'e-1', active: true, name: 'A1', role: 'chief' },
              { agentId: 'a2', employeeId: 'e-2', active: true, name: 'A2', role: 'executor' },
            ],
          };
        },
        listPendingAttentions: async () => [],
        async prepareWorker(input) { return { bindingId: input.bindingId ?? randomUUID(), config: {} }; },
        async bindWorkerInstance() {},
        async discardUnstartedWorker() {},
        async onAppInstanceReleased() {},
      },
      root: dir, vault: { resolve: () => 'k' }, events: { invalidate() {} },
      drainTimeoutMs: 1000,
      platformFactory: async () => ({
        createDesktopId: id => id,
        SemanticAOTUIDrivenSource: class { constructor() {} inspectContribution(p) { return p; } async dispose() {} },
        createManagedDriver: () => ({ start() {}, trigger() {}, async closeAndDrain() { return { status: 'quiescent', sealed: true }; } }),
        createRuntime(options) { return realKernel = createRuntime(options); },
      }),
    });
    // Also prove shared kernel remains open and usable by creating another desktop directly while a1 is rejected!
    await scheduler.start();
    await until(() => rejectedOffice.length >= 1, 'a1 backend_start rejected in real Scheduler');
    assert.equal(realKernel.retryExecutionFacts().status, 'ready');
    const a2Desk = await realKernel.createDesktop({ id: b2.desktopId + '-probe' });
    a2Allowed = Boolean(a2Desk.id);
    assert.equal(a2Allowed, true);
    await a2Desk.beginClose().completion;
    await scheduler.close();
    assert.ok(store.listResources('a1').every(r => r.status === 'released'));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('productApplications.prepare recovers lost Office prepareWorker reply without signal abort; RELEASE_UNVERIFIED preserves activation budget', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-office-lost-')));
  const office = await openOfficeService({
    dbPath: join(dir, 'office.sqlite'), spaceId: 'sp1', hostEpoch: 1, launchId: 'launch-1',
  });
  try {
    await office.provisionTenant({
      operationKey: 'prov-1',
      tenant: { tenantId: 't1', name: 'T1', overview: 'Test' },
      units: { root: { unitId: 'u-root' }, orgDesign: { unitId: 'u-org' }, rapidResponse: { unitId: 'u-rapid' } },
      roleKinds: { chiefRouter: { roleKindId: 'rk-c' }, departmentRouter: { roleKindId: 'rk-d' }, executor: { roleKindId: 'rk-e' } },
      positions: { companyHead: { positionId: 'p-c' }, orgDesignHead: { positionId: 'p-d' }, generalExecutor: { positionId: 'p-e' } },
      employees: {
        companyHead: { employeeId: 'e-c', agentId: 'a-c', name: 'Chief', profile: 'Chief' },
        orgDesignHead: { employeeId: 'e-d', agentId: 'a-d', name: 'Router', profile: 'Router' },
        generalExecutor: { employeeId: 'e-e', agentId: 'a-e', name: 'Exec', profile: 'Exec' },
      },
    });
    const inst = { tenantId: 't1', employeeId: 'e-c', agentId: 'a-c', installationId: 'office', incarnationId: 'inc-1', grantId: 'g-1' };
    await office.configureInstallation(inst);
    let dropOnce = true;
    const proxy = new Proxy(office, {
      get(target, prop) {
        if (prop === 'prepareWorker') return async args => {
          const result = await target.prepareWorker(args);
          if (dropOnce) { dropOnce = false; throw new Error('injected lost response'); }
          return result;
        };
        return typeof target[prop] === 'function' ? target[prop].bind(target) : target[prop];
      },
    });
    const app = productApplications({ office: proxy, root: dir, store: {} }).find(a => a.appDefinitionId === 'office');
    const agent = { agentId: 'a-c', tenantId: 't1' };
    const ac = new AbortController(); // NOT aborted!
    const firstErr = await app.prepare({ agent, installation: inst, resource: { resourceRunId: 'rr-lost' }, signal: ac.signal }).catch(e => e);
    assert.equal(ac.signal.aborted, false);
    assert.equal(firstErr.unstarted, true, 'lost reply before openApp must reconcile to unstarted=true even without signal abort');
    // Second prepare immediately succeeds without RELEASE_UNVERIFIED!
    const second = await app.prepare({ agent, installation: inst, resource: { resourceRunId: 'rr-after' }, signal: ac.signal });
    assert.equal(second.bindingId, 'rr-after');
    await second.discard();
  } finally {
    await office.close();
    rmSync(dir, { recursive: true, force: true });
  }

  // Verify RELEASE_UNVERIFIED reuses activationId and never burns appFaults or recoveryEpisodes.attempts
  const seenActivationIds = [];
  let prepCalls = 0;
  const fAgents = new Map([['r', { agentId: 'r', tenantId: 't', desktopId: 'd-r', modelProfileId: 'p', controlRevision: 1, enabled: true, paused: false, pendingAttentionCount: 1 }]]);
  const fInstalls = new Map([['r', { agentId: 'r', installationId: 'office', incarnationId: 'inc-r', grantId: 'g-r', grantRevision: 1, grantStatus: 'active', enabled: true, toolsEnabled: true }]]);
  const fRes = new Map();
  const fStore = {
    health: () => ({ status: 'healthy' }),
    getModelProfile: () => ({ profileId: 'p', revision: 1, providerId: 'compatible', modelId: 'm', credentialRef: 'ref', baseURL: 'http://127.0.0.1' }),
    getAgent: id => fAgents.get(id),
    listAgents: () => [...fAgents.values()],
    getInstallation: (id, a) => a === 'office' ? fInstalls.get(id) : null,
    listPendingAttention: () => [{ agentId: 'r', attentionId: 'att-r', requestId: 'req-r', installationId: 'office', incarnationId: 'inc-r', grantId: 'g-r' }],
    listEligibleAttention: () => fStore.listPendingAttention(),
    listPendingCrashFacts: () => [],
    getSession: () => ({ continuation: 'idle' }),
    reserveRecoveryActivation: (_agentId, activationId) => { seenActivationIds.push(activationId); return { permitted: true }; },
    listUnacknowledgedHandoffs: () => [],
    listReleaseProofs: () => [],
    beginResource(input) { const r = { ...input, resourceRunId: randomUUID(), status: 'reserved' }; fRes.set(r.resourceRunId, r); return r; },
    cancelUnstartedResource(id) { fRes.get(id).status = 'released'; },
    getResource: id => fRes.get(id),
    recordDesktopCloseReport() {},
    getLastDesktopCloseReport: () => null,
    listResources: () => [...fRes.values()],
  };
  const rScheduler = createScheduler({
    store: fStore,
    office: {
      async readOrganization() { return { employees: [{ agentId: 'r', employeeId: 'e-r', active: true, name: 'R', role: 'chief' }] }; },
      listPendingAttentions: async () => [],
      async prepareWorker() {
        prepCalls++;
        if (prepCalls <= 2) throw Object.assign(new Error('unverified'), { code: 'RELEASE_UNVERIFIED' });
        return { bindingId: 'b-ok', config: {} };
      },
      async bindWorkerInstance() {},
      async discardUnstartedWorker() {},
      async onAppInstanceReleased() {},
    },
    root: '/tmp', vault: { resolve: () => 'k' }, events: { invalidate() {} },
    drainTimeoutMs: 1000,
    platformFactory: async () => ({
      createDesktopId: id => id,
      SemanticAOTUIDrivenSource: class { constructor() {} inspectContribution(p) { return p; } async dispose() {} },
      createManagedDriver: () => ({ start() {}, trigger() {}, async closeAndDrain() { return { status: 'quiescent', sealed: true }; } }),
      createRuntime: () => ({
        retryExecutionFacts: () => ({ status: 'ready' }),
        async createDesktop({ id }) {
          return {
            id, listApps: () => [], registerApp() {}, unregisterApp() {},
            beginClose: () => ({ waitForResourcesReleased: async () => ({ status: 'released', report: { scope: 'desktop', desktopId: id, resourcesReleased: true, failures: [], unresolvedInvocations: [] } }) }),
          };
        },
        beginClose: () => ({ waitForResourcesReleased: async () => ({ status: 'released', report: { resourcesReleased: true } }) }),
      }),
    }),
  });
  await rScheduler.start();
  await until(() => prepCalls >= 2, 'two RELEASE_UNVERIFIED retries');
  assert.equal(new Set(seenActivationIds).size, 1, 'RELEASE_UNVERIFIED must reuse activationId and not burn recovery attempts');
  await rScheduler.close();
});

test('incompatible modelSwitch is retired on restart and pause->resume while preserving receipt and unblocking business runs', () => {
  for (const actions of [['restart'], ['pause', 'resume']]) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-ms-')));
    const store = openDirectStore(join(dir, 'space'));
    try {
      const p1 = store.putModelProfile({ operationKey: 'p1', providerId: 'compatible', modelId: 'm1', baseURL: 'http://127.0.0.1:1/v1', credentialRef: 'ref-1' });
      const p2 = store.putModelProfile({ operationKey: 'p2', providerId: 'compatible', modelId: 'm2', baseURL: 'http://127.0.0.1:1/v1', credentialRef: 'ref-2' });
      const inst = store.ensureAgentBinding({ agentId: 'a1', tenantId: 't1', name: 'A1', modelProfileId: p1.profileId, installationId: 'office', appDefinitionId: 'office' });
      const input = {
        agentId: 'a1', tenantId: 't1', employeeId: 'e1', operationKey: 'ms-1',
        expectedControlRevision: 1, expectedSwitchRevision: 0,
        currentProfileId: p1.profileId, currentProfileRevision: p1.revision,
        modelProfileId: p2.profileId, expectedProfileRevision: p2.revision,
      };
      const receipt = store.stageModelSwitch(input, () => 'proof-123');
      assert.deepEqual(receipt, { status: 'pending', modelProfileId: p2.profileId });
      assert.equal(store.getModelSwitch('a1').status, 'pending');

      for (const [i, action] of actions.entries()) {
        store.setControl({ tenantId: 't1', agentId: 'a1', operationKey: action + '-' + i, action, expectedControlRevision: 1 + i, reason: 'user' });
      }
      assert.equal(store.getModelSwitch('a1').status, 'available');
      assert.deepEqual(store.stageModelSwitch(input, () => 'proof-123'), receipt);

      const att = store.acceptAttention(
        { principalId: inst.principalId, grantId: inst.grantId },
        { requestId: createAttentionRequestId(inst.grantId), agentId: 'a1', installationId: 'office', incarnationId: inst.incarnationId, grantId: inst.grantId },
      );
      const sess = store.getSession('a1');
      assert.doesNotThrow(() => store.armModelAttempt({
        agentId: 'a1', requestId: 'biz-after-control', runId: 'run-biz', permitId: 'perm-biz',
        sessionId: sess.sessionId, controlRevision: store.getAgent('a1').controlRevision,
        profileRevision: p1.revision, publicationSeq: 0, checkpointId: null,
        mode: 'normal', purpose: 'business', attemptOrdinal: 1, inputDigest: 'dbiz', inputBytes: 10,
        attentionIds: [att.attentionId],
      }));
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('closePack enforces unified closeDrainTimeoutMs across hanging source.dispose() and clears isRestarting on closeFault', async () => {
  const fResources = new Map();
  const agent = { agentId: 'a', tenantId: 't', desktopId: 'd-a', modelProfileId: 'p', controlRevision: 1, enabled: true, paused: false, pendingAttentionCount: 1 };
  const store = {
    health: () => ({ status: 'healthy' }),
    getModelProfile: () => ({ profileId: 'p', revision: 1, providerId: 'compatible', modelId: 'm', credentialRef: 'ref', baseURL: 'http://127.0.0.1' }),
    getAgent: () => agent,
    listAgents: () => [agent],
    getInstallation: () => ({ agentId: 'a', installationId: 'office', incarnationId: 'inc-a', grantId: 'g-a', grantRevision: 1, grantStatus: 'active', enabled: true, toolsEnabled: true }),
    listPendingAttention: () => [{ agentId: 'a', attentionId: 'att-1', requestId: 'req-1', installationId: 'office', incarnationId: 'inc-a', grantId: 'g-a' }],
    listEligibleAttention: () => store.listPendingAttention(),
    listPendingCrashFacts: () => [],
    getSession: () => ({ continuation: 'idle' }),
    reserveRecoveryActivation: () => ({ permitted: true }),
    listUnacknowledgedHandoffs: () => [],
    listReleaseProofs: () => [],
    beginResource(input) { const r = { ...input, resourceRunId: randomUUID(), status: 'reserved' }; fResources.set(r.resourceRunId, r); return r; },
    armLifecyclePhase({ resourceRunId, target }) { Object.assign(fResources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' }); return { authorizationRef: randomUUID() }; },
    bindAllocatedResource({ resourceRunId, target }) { Object.assign(fResources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' }); },
    findRuntimeResource: t => [...fResources.values()].find(r => r.instanceId === t.instanceId),
    recordResourceClose({ resourceRunId, report }) { if (report.resourcesReleased) fResources.get(resourceRunId).status = 'released'; },
    getResource: id => fResources.get(id),
    recordDesktopCloseReport() {},
    getLastDesktopCloseReport: () => null,
    listResources: () => [...fResources.values()],
  };
  const releaseDispose = gate();
  const scheduler = createScheduler({
    store,
    office: {
      async readOrganization() { return { employees: [{ agentId: 'a', employeeId: 'e-a', active: true, name: 'A', role: 'chief' }] }; },
      listPendingAttentions: async () => [],
      async prepareWorker() { return { bindingId: 'b-1', config: {} }; },
      async bindWorkerInstance() {},
      async discardUnstartedWorker() {},
      async onAppInstanceReleased() {},
    },
    root: '/tmp', vault: { resolve: () => 'k' }, events: { invalidate() {} },
    closeDrainTimeoutMs: 100, drainTimeoutMs: 1000,
    platformFactory: async () => ({
      createDesktopId: id => id,
      SemanticAOTUIDrivenSource: class { constructor() {} inspectContribution(p) { return p; } async dispose() { await releaseDispose.promise; } },
      createManagedDriver: cfg => ({
        start() { cfg.onWorkChanged({ running: true, sealed: false, pending: false, runInFlight: false }); },
        trigger() {},
        async closeAndDrain() { return { status: 'quiescent', sealed: true }; },
      }),
      createRuntime: ({ managedExecution }) => ({
        retryExecutionFacts: () => ({ status: 'ready' }),
        async createDesktop({ id }) {
          const apps = new Map();
          return {
            id,
            listApps: () => [...apps.values()],
            registerApp(d) { apps.set(d.installationId, { installationId: d.installationId, registrationId: 'reg-1', status: 'registered' }); },
            unregisterApp: n => apps.delete(n),
            openApp(n) {
              const e = apps.get(n);
              Object.assign(e, { instanceId: 'inst-1', appId: 'app-1', status: 'running' });
              managedExecution.armLifecyclePhase({ phase: 'backend_start', target: { ...e, desktopId: id } });
              return Promise.resolve(e);
            },
            beginClose() {
              const e = apps.get('office');
              if (e?.instanceId && e.status !== 'registered') {
                managedExecution.onAppResourcesReleased({ ...e, desktopId: id, resourcesReleased: true });
                e.status = 'registered';
              }
              return { waitForResourcesReleased: async () => ({ status: 'released', report: { scope: 'desktop', desktopId: id, resourcesReleased: true, failures: [], unresolvedInvocations: [] } }) };
            },
          };
        },
        beginClose: () => ({ waitForResourcesReleased: async () => ({ status: 'released', report: { resourcesReleased: true } }) }),
      }),
    }),
  });
  await scheduler.start();
  const emp = { agentId: 'a', employeeId: 'e-a', active: true, tenantId: 't' };
  await until(() => scheduler.hasLivePack('a') && fResources.size === 1, 'live pack ready');
  const start = Date.now();
  scheduler.applyControl(emp, { action: 'restart' });
  await until(() => scheduler.activity(emp).hostStatus.primary === 'ResourceBlocked', 'dispose timeout surfaced ResourceBlocked', 1500);
  assert.ok(Date.now() - start < 400, 'dispose timeout must obey closeDrainTimeoutMs');
  assert.equal(scheduler.isRestarting('a'), false, 'ResourceBlocked must clear isRestarting');
  releaseDispose.open();
  await scheduler.close().catch(() => {});
});

test('recoverPredecessors refunds pause-cancelled send_armed attempts after rapid pause->resume, while restart does NOT refund attempts', async () => {
  // Part A: pause -> resume -> crash before recordRunSettlement refunds attempts = 0!
  {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-crash-pause-')));
    const root = join(dir, 'space');
    const store = openDirectStore(root);
    try {
      const profile = store.putModelProfile({ operationKey: 'p', providerId: 'compatible', modelId: 'm', baseURL: 'http://127.0.0.1:1/v1', credentialRef: 'ref-1' });
      const inst = store.ensureAgentBinding({ agentId: 'a1', tenantId: 't1', name: 'A1', modelProfileId: profile.profileId, installationId: 'office', appDefinitionId: 'office' });
      const { attentionId } = store.acceptAttention(
        { principalId: inst.principalId, grantId: inst.grantId },
        { requestId: createAttentionRequestId(inst.grantId), agentId: 'a1', installationId: 'office', incarnationId: inst.incarnationId, grantId: inst.grantId },
      );
      const sess = store.getSession('a1');
      store.armModelAttempt({
        agentId: 'a1', requestId: 'mr-1', runId: 'run-1', permitId: 'perm-1', sessionId: sess.sessionId,
        controlRevision: 1, profileRevision: profile.revision, publicationSeq: 0, checkpointId: null,
        mode: 'normal', purpose: 'business', attemptOrdinal: 1, inputDigest: 'd1', inputBytes: 10,
        attentionIds: [attentionId],
      });
      store.setControl({ tenantId: 't1', operationKey: 'pause-1', agentId: 'a1', expectedControlRevision: 1, action: 'pause', reason: 'Stop' });
      store.setControl({ tenantId: 't1', operationKey: 'resume-1', agentId: 'a1', expectedControlRevision: 2, action: 'resume', reason: 'Start' });
      const space = inspectSpace(root), launch = reserveLaunch(space);
      const child = spawn(process.execPath, ['-e', '']);
      const bound = persistBinding(space, launch, child.pid);
      const [code, signal] = await once(child, 'exit');
      persistExit(space, bound, code, signal);
      store.db.prepare('UPDATE hostRuns SET launchId=?, childPid=? WHERE hostEpoch=1').run(launch.launchId, child.pid);
      store.db.transaction(() => recoverPredecessors(store.db, space, { hostEpoch: 2 }))();
      assert.deepEqual(
        store.db.prepare('SELECT status, attempts, blockedReason FROM attention').all(),
        [{ status: 'Pending', attempts: 0, blockedReason: null }],
      );
      assert.equal(store.db.prepare('SELECT status FROM modelRequests').pluck().get(), 'interrupted');
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // Part B: repeated restart does NOT refund attempts, so maxAttentionAttempts=3 still blocks!
  {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-restart-cap-')));
    const store = openDirectStore(join(dir, 'space'));
    try {
      const profile = store.putModelProfile({ operationKey: 'p', providerId: 'compatible', modelId: 'm', baseURL: 'http://127.0.0.1:1/v1', credentialRef: 'ref-1' });
      const inst = store.ensureAgentBinding({ agentId: 'a1', tenantId: 't1', name: 'A1', modelProfileId: profile.profileId, installationId: 'office', appDefinitionId: 'office' });
      const { attentionId } = store.acceptAttention(
        { principalId: inst.principalId, grantId: inst.grantId },
        { requestId: createAttentionRequestId(inst.grantId), agentId: 'a1', installationId: 'office', incarnationId: inst.incarnationId, grantId: inst.grantId },
      );
      const sess = store.getSession('a1');
      for (let i = 1; i <= 3; i++) {
        store.db.prepare('UPDATE attention SET retryAtMs=NULL WHERE attentionId=?').run(attentionId);
        const rev = store.getAgent('a1').controlRevision;
        store.armModelAttempt({
          agentId: 'a1', requestId: 'mr-r-' + i, runId: 'run-r-' + i, permitId: 'perm-r-' + i, sessionId: sess.sessionId,
          controlRevision: rev, profileRevision: profile.revision, publicationSeq: 0, checkpointId: null,
          mode: 'normal', purpose: 'business', attemptOrdinal: 1, inputDigest: 'dr-' + i, inputBytes: 10,
          attentionIds: [attentionId],
        });
        store.setControl({ tenantId: 't1', operationKey: 'rst-' + i, agentId: 'a1', expectedControlRevision: rev, action: 'restart', reason: 'Restart' });
        store.recordRunSettlement({
          agentId: 'a1', runId: 'run-r-' + i, permitId: 'perm-r-' + i, kind: 'denied-or-cancelled',
          attempts: [{ attempt: { requestCorrelation: 'mr-r-' + i, attemptOrdinal: 1 }, transport: 'not-attempted', acceptance: 'not-accepted' }],
          committedBatchRefs: [], unresolvedOperationIds: [], cleanup: [], omittedEvidence: [],
        });
      }
      const after = store.listPendingAttention('a1', 10)[0];
      assert.equal(after.attempts, 3, 'restart must NOT refund attempts and bypass maxAttentionAttempts');
      assert.equal(after.blockedReason, 'context_blocked');
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('real @aotui/system-memory Worker survives forced terminateOnly after completed write and reopens memory.sqlite cleanly', async () => {
  const { createDesktopId, createRuntime } = await import('@aotui/runtime');
  const { projectDesktop, adoptPresentation } = await import('@aotui/runtime/adapters');
  const { fileURLToPath } = await import('node:url');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-real-mem-worker-')));
  const dbPath = join(dir, 'memory.sqlite');
  const modulePath = fileURLToPath(import.meta.resolve('@aotui/system-memory'));
  const facts = [];
  const kernel = createRuntime({
    managedExecution: {
      armDispatch: () => ({ status: 'armed', authorizationRef: 'a1' }),
      armLifecyclePhase: () => ({ status: 'armed', authorizationRef: 'l1' }),
      recordExecutionFact: f => { facts.push(f); return { status: 'committed', recordRef: 'r1' }; },
      onAppResourcesReleased: () => {},
    },
  });
  try {
    const dtId = createDesktopId('mem-worker-dt');
    const desktop = await kernel.createDesktop({ id: dtId });
    desktop.registerApp({ installationId: 'memory', name: 'memory', modulePath, config: { memory: { spaceId: dtId, dbPath } } });
    const app = await desktop.openApp('memory');
    const turn = desktop.beginTurn();
    const obs = await turn.observe([app]);
    assert.equal(obs.status, 'observed');
    const plan = projectDesktop({
      turn,
      apps: [{ appId: app.appId, instanceId: app.instanceId }],
      catalog: desktop.listApps().map(entry => ({ app: entry })),
      capabilities: ['open', 'close', 'closeView', 'inspectRef', 'collapse'],
      entrances: ['native'],
    });
    const bound = adoptPresentation(desktop, turn, plan);
    assert.equal(bound.status, 'adopted');
    const writeRes = await bound.invokeNative(
      `${app.appId}-MemoryHome-write`,
      { args: { content: 'persisted across terminateOnly', reason: 'regression check', keywords: ['regression'] } },
      'mem-write-1',
      { operation: Object.freeze({ operationId: 'op-mem-w1' }) },
    );
    assert.equal(writeRes.status, 'recorded');
    const writeFact = facts.find(f => !('phase' in f) && f.operation?.operationId === 'op-mem-w1' && f.kind === 'terminal');
    assert.equal(writeFact?.result?.status, 'completed');
    assert.equal(writeFact?.result?.result?.success, true);
    turn.release();

    const closed = await desktop.beginClose({ terminateOnly: true }).waitForResourcesReleased({ timeoutMs: 5000 });
    assert.equal(closed.status, 'released');

    // Reopen the exact same memory.sqlite in a fresh Memory Worker and verify integrity + readability!
    const reopenedDb = new Database(dbPath, { readonly: true });
    assert.equal(reopenedDb.pragma('integrity_check', { simple: true }), 'ok');
    reopenedDb.close();

    const desktop2 = await kernel.createDesktop({ id: createDesktopId('mem-worker-dt-2') });
    desktop2.registerApp({ installationId: 'memory', name: 'memory', modulePath, config: { memory: { spaceId: dtId, dbPath } } });
    const app2 = await desktop2.openApp('memory');
    const turn2 = desktop2.beginTurn();
    const obs2 = await turn2.observe([app2]);
    assert.equal(obs2.status, 'observed');
    const plan2 = projectDesktop({
      turn: turn2,
      apps: [{ appId: app2.appId, instanceId: app2.instanceId }],
      catalog: desktop2.listApps().map(entry => ({ app: entry })),
      capabilities: ['open', 'close', 'closeView', 'inspectRef', 'collapse'],
      entrances: ['native'],
    });
    const bound2 = adoptPresentation(desktop2, turn2, plan2);
    const searchRes = await bound2.invokeNative(
      `${app2.appId}-MemoryHome-search`,
      { args: { query: 'regression' } },
      'mem-search-1',
      { operation: Object.freeze({ operationId: 'op-mem-s1' }) },
    );
    assert.equal(searchRes.status, 'recorded');
    const searchFact = facts.find(f => !('phase' in f) && f.operation?.operationId === 'op-mem-s1' && f.kind === 'terminal');
    assert.equal(searchFact?.result?.status, 'completed');
    assert.equal(searchFact?.result?.result?.success, true);
    assert.equal(searchFact?.result?.result?.data?.loadedCount, 1);
    turn2.release();
    const turn3 = desktop2.beginTurn();
    const obsAfterSearch = await turn3.observe([app2]);
    assert.equal(obsAfterSearch.status, 'observed');
    assert.match(JSON.stringify(obsAfterSearch), /persisted across terminateOnly/);
    turn3.release();
    await desktop2.beginClose().waitForResourcesReleased({ timeoutMs: 5000 });
  } finally {
    await kernel.beginClose({ terminateOnly: true }).waitForResourcesReleased({ timeoutMs: 5000 });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sustained RELEASE_UNVERIFIED (>=1s) enforces backoff gate across repeated wakes, keeps other Agents running, and recovers on release', async () => {
  const { createRuntime } = await import('@aotui/runtime');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-ru-backoff-')));
  const office = await openOfficeService({
    dbPath: join(dir, 'office.sqlite'), spaceId: 'sp1', hostEpoch: 1, launchId: 'launch-1',
  });
  const store = openDirectStore(join(dir, 'space'));
  try {
    await office.provisionTenant({
      operationKey: 'prov-1',
      tenant: { tenantId: 't1', name: 'T1', overview: 'Test' },
      units: { root: { unitId: 'u-root' }, orgDesign: { unitId: 'u-org' }, rapidResponse: { unitId: 'u-rapid' } },
      roleKinds: { chiefRouter: { roleKindId: 'rk-c' }, departmentRouter: { roleKindId: 'rk-d' }, executor: { roleKindId: 'rk-e' } },
      positions: { companyHead: { positionId: 'p-c' }, orgDesignHead: { positionId: 'p-d' }, generalExecutor: { positionId: 'p-e' } },
      employees: {
        companyHead: { employeeId: 'e-c', agentId: 'a-c', name: 'Chief', profile: 'Chief' },
        orgDesignHead: { employeeId: 'e-d', agentId: 'a-d', name: 'Router', profile: 'Router' },
        generalExecutor: { employeeId: 'e-e', agentId: 'a-e', name: 'Exec', profile: 'Exec' },
      },
    });
    const profile = store.putModelProfile({
      operationKey: 'p', providerId: 'compatible', modelId: 'm', baseURL: 'http://127.0.0.1:1/v1', credentialRef: 'ref-1',
    });
    const bA = store.ensureAgentBinding({
      agentId: 'a-c', tenantId: 't1', name: 'Chief', modelProfileId: profile.profileId,
      installationId: 'office', appDefinitionId: 'office',
    });
    const bB = store.ensureAgentBinding({
      agentId: 'a-d', tenantId: 't1', name: 'Router', modelProfileId: profile.profileId,
      installationId: 'office', appDefinitionId: 'office',
    });
    const instA = { tenantId: 't1', employeeId: 'e-c', agentId: 'a-c', installationId: 'office', incarnationId: bA.incarnationId, grantId: bA.grantId };
    const instB = { tenantId: 't1', employeeId: 'e-d', agentId: 'a-d', installationId: 'office', incarnationId: bB.incarnationId, grantId: bB.grantId };
    await office.configureInstallation(instA);
    await office.configureInstallation(instB);
    // Block employee A with an unreleased pre-existing Office launch.
    const blocker = await office.prepareWorker({ ...instA, bindingId: 'blocker-a' });
    store.acceptAttention(
      { principalId: bA.principalId, grantId: bA.grantId },
      { requestId: createAttentionRequestId(bA.grantId), agentId: bA.agentId, installationId: 'office', incarnationId: bA.incarnationId, grantId: bA.grantId },
    );
    store.acceptAttention(
      { principalId: bB.principalId, grantId: bB.grantId },
      { requestId: createAttentionRequestId(bB.grantId), agentId: bB.agentId, installationId: 'office', incarnationId: bB.incarnationId, grantId: bB.grantId },
    );

    let aTries = 0, bTries = 0, aSucceeded = false, lastACode = null;
    const activationIdsA = new Set();
    const origReserve = store.reserveRecoveryActivation;
    store.reserveRecoveryActivation = (agentId, activationId) => {
      if (agentId === 'a-c') activationIdsA.add(activationId);
      return origReserve(agentId, activationId);
    };
    const scheduler = createScheduler({
      store,
      office: {
        readOrganization: (...args) => office.readOrganization(...args),
        listPendingAttentions: async () => [],
        async prepareWorker(input) {
          if (input.agentId === 'a-c') {
            aTries++;
            try {
              const res = await office.prepareWorker(input);
              aSucceeded = true;
              return res;
            } catch (err) {
              lastACode = err.code;
              throw err;
            }
          }
          bTries++;
          return office.prepareWorker(input);
        },
        bindWorkerInstance: (...args) => office.bindWorkerInstance(...args),
        discardUnstartedWorker: (...args) => office.discardUnstartedWorker(...args),
        onAppInstanceReleased: (...args) => office.onAppInstanceReleased(...args),
      },
      root: dir, vault: { resolve: () => 'key' }, events: { invalidate() {} },
      maxWorkers: 2, maxConcurrentRuns: 2,
      platformFactory: async () => ({
        createDesktopId: id => id,
        createRuntime,
        SemanticAOTUIDrivenSource: class { constructor() {} inspectContribution() {} async dispose() {} },
        createManagedDriver: () => ({ start() {}, trigger() {}, async closeAndDrain() { return { status: 'quiescent', sealed: true }; } }),
      }),
    });
    await scheduler.start();
    await until(() => aTries >= 1 && bTries >= 1, 'both A attempted and B admitted');
    // Storm 30+ wake() calls during a >= 1100ms window while A stays RELEASE_UNVERIFIED.
    const start = Date.now();
    for (let i = 0; i < 32; i++) {
      scheduler.wake();
      await delay(35);
    }
    const elapsed = Date.now() - start;
    const rowsA = store.db.prepare('SELECT count(*) FROM resourceRuns WHERE agentId=?').pluck().get('a-c');
    assert.ok(elapsed >= 1000);
    assert.equal(lastACode, 'RELEASE_UNVERIFIED');
    assert.ok(aTries <= 5, `expected bounded retries during ${elapsed}ms, got ${aTries}`);
    assert.ok(rowsA <= 5, `expected bounded resourceRuns during ${elapsed}ms, got ${rowsA}`);
    assert.equal(activationIdsA.size, 1, 'sustained RELEASE_UNVERIFIED must reuse one activationId');
    const actA = scheduler.activity({ agentId: 'a-c', employeeId: 'e-c', active: true, name: 'Chief' });
    assert.notEqual(actA.blockingReason, 'app_unavailable_retrying');
    assert.notEqual(actA.blockingReason, 'recovery_blocked');

    // Release the blocker and verify A recovers without burning faults.
    await office.discardUnstartedWorker(blocker.bindingId);
    await until(() => aSucceeded, 'employee A recovered after Office blocker released', 4000);
    await scheduler.close();
  } finally {
    store.close();
    await office.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prepareRun RELEASE_UNVERIFIED and WORKER_CAPACITY_EXCEEDED do not record ordinary app faults', async () => {
  for (const errCode of ['RELEASE_UNVERIFIED', 'WORKER_CAPACITY_EXCEEDED']) {
    let prepCount = 0;
    let triggerRun;
    let releaseFirstDesktopApp = () => {};
    const agent = { agentId: 'p1', tenantId: 't', desktopId: 'd-p1', modelProfileId: 'p', controlRevision: 1, enabled: true, paused: false, pendingAttentionCount: 1 };
    const resources = new Map();
    const store = {
      health: () => ({ status: 'healthy' }),
      getModelProfile: () => ({ profileId: 'p', revision: 1, providerId: 'compatible', modelId: 'm', credentialRef: 'ref', baseURL: 'http://127.0.0.1' }),
      getAgent: () => agent,
      listAgents: () => [agent],
      getInstallation: () => ({ agentId: 'p1', installationId: 'office', incarnationId: 'inc-p1', grantId: 'g-p1', grantRevision: 1, grantStatus: 'active', enabled: true, toolsEnabled: true }),
      listPendingAttention: () => [{ agentId: 'p1', attentionId: 'att-p1', requestId: 'req-p1', installationId: 'office', incarnationId: 'inc-p1', grantId: 'g-p1' }],
      listEligibleAttention: () => store.listPendingAttention(),
      listPendingCrashFacts: () => [],
      getSession: () => ({ continuation: 'idle' }),
      reserveRecoveryActivation: () => ({ permitted: true }),
      listUnacknowledgedHandoffs: () => [],
      listReleaseProofs: () => [],
      beginResource(input) { const r = { ...input, resourceRunId: randomUUID(), status: 'reserved' }; resources.set(r.resourceRunId, r); return r; },
      cancelUnstartedResource(id) { resources.get(id).status = 'released'; },
      armLifecyclePhase({ resourceRunId, target }) { Object.assign(resources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' }); return { authorizationRef: randomUUID() }; },
      bindAllocatedResource({ resourceRunId, target }) { Object.assign(resources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' }); },
      findRuntimeResource: t => [...resources.values()].find(r => r.instanceId === t.instanceId),
      recordResourceClose({ resourceRunId, report }) { if (report.resourcesReleased) resources.get(resourceRunId).status = 'released'; },
      getResource: id => resources.get(id),
      recordDesktopCloseReport() {},
      getLastDesktopCloseReport: () => null,
      listResources: () => [...resources.values()],
    };
    const scheduler = createScheduler({
      store,
      office: {
        async readOrganization() { return { employees: [{ agentId: 'p1', employeeId: 'e-p1', active: true, name: 'P1', role: 'chief' }] }; },
        listPendingAttentions: async () => [],
        async prepareWorker() {
          prepCount++;
          if (prepCount === 2) throw Object.assign(new Error(errCode), { code: errCode, unstarted: true });
          return { bindingId: 'b-' + prepCount, config: {} };
        },
        async bindWorkerInstance() {},
        async discardUnstartedWorker() {},
        async onAppInstanceReleased() {},
      },
      root: '/tmp', vault: { resolve: () => 'k' }, events: { invalidate() {} },
      platformFactory: async () => ({
        createDesktopId: id => id,
        SemanticAOTUIDrivenSource: class { constructor() {} inspectContribution(p) { return p; } async dispose() {} },
        createManagedDriver: cfg => ({
          start() { cfg.onWorkChanged({ running: true, sealed: false, pending: false, runInFlight: false }); },
          trigger() {
            if (!triggerRun) triggerRun = async () => {
              const adm = await cfg.acquireRunPermit(new AbortController().signal);
              if (adm.status !== 'granted') return { status: 'rejected', issue: { code: 'NOT_GRANTED' } };
              return cfg.prepareRun({ runId: 'r-2', permitId: adm.permit.permitId }, new AbortController().signal);
            };
          },
          async closeAndDrain() { return { status: 'quiescent', sealed: true }; },
        }),
        createRuntime: ({ managedExecution }) => ({
          retryExecutionFacts: () => ({ status: 'ready' }),
          async createDesktop({ id }) {
            const apps = new Map();
            const desktop = {
              id,
              listApps: () => [...apps.values()],
              registerApp(d) { apps.set(d.installationId, { installationId: d.installationId, registrationId: 'reg-p1', status: 'registered' }); },
              unregisterApp: n => apps.delete(n),
              openApp(n) {
                const e = apps.get(n);
                Object.assign(e, { instanceId: 'inst-p1', appId: 'app-p1', status: 'running' });
                managedExecution.armLifecyclePhase({ phase: 'backend_start', target: { ...e, desktopId: id } });
                return Promise.resolve(e);
              },
              releaseFirstApp() {
                const e = apps.get('office');
                if (e?.instanceId && e.status !== 'registered') {
                  managedExecution.onAppResourcesReleased({ ...e, desktopId: id, resourcesReleased: true });
                  e.status = 'registered';
                }
              },
              beginClose() {
                const e = apps.get('office');
                if (e?.instanceId && e.status !== 'registered') {
                  managedExecution.onAppResourcesReleased({ ...e, desktopId: id, resourcesReleased: true });
                  e.status = 'registered';
                }
                return { waitForResourcesReleased: async () => ({ status: 'released', report: { scope: 'desktop', desktopId: id, resourcesReleased: true, failures: [], unresolvedInvocations: [] } }) };
              },
            };
            releaseFirstDesktopApp = () => desktop.releaseFirstApp();
            return desktop;
          },
          beginClose: () => ({ waitForResourcesReleased: async () => ({ status: 'released', report: { resourcesReleased: true } }) }),
        }),
      }),
    });
    await scheduler.start();
    await until(() => Boolean(triggerRun) && prepCount === 1, 'initial pack ready');
    // Release the first app instance so the second prepareRun re-enters office.prepareWorker.
    releaseFirstDesktopApp();
    const slotRes = await triggerRun();
    assert.equal(slotRes.status, 'rejected');
    assert.equal(slotRes.issue.code, errCode);
    const act = scheduler.activity({ agentId: 'p1', employeeId: 'e-p1', active: true, name: 'P1' });
    assert.notEqual(act.blockingReason, 'app_unavailable_retrying', `${errCode} must not burn appFaults`);
    assert.notEqual(act.blockingReason, 'recovery_blocked', `${errCode} must not trigger recovery_blocked`);
    await scheduler.close();
  }
});

test('dynamic app reopen while prior release proof is unpersisted rejects pre-dispatch with APP_RELEASE_PENDING and succeeds after pump flushes', async () => {
  const { createRuntime } = await import('@aotui/runtime');
  const { createApp, defineViewType } = await import('@aotui/sdk');
  const { projectDesktop, adoptPresentation } = await import('@aotui/runtime/adapters');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-dyn-reopen-')));
  const store = openDirectStore(join(dir, 'space'));
  try {
    const profile = store.putModelProfile({
      operationKey: 'p', providerId: 'compatible', modelId: 'm', baseURL: 'http://127.0.0.1:1/v1', credentialRef: 'ref-1',
    });
    const officeInst = store.ensureAgentBinding({
      agentId: 'a1', tenantId: 't1', name: 'A1', modelProfileId: profile.profileId,
      installationId: 'office', appDefinitionId: 'office',
    });
    const memInst = store.ensureAgentBinding({
      agentId: 'a1', tenantId: 't1', name: 'A1', modelProfileId: profile.profileId,
      installationId: 'probe-mem', appDefinitionId: 'probe-mem',
    });
    store.acceptAttention(
      { principalId: officeInst.principalId, grantId: officeInst.grantId },
      { requestId: createAttentionRequestId(officeInst.grantId), agentId: 'a1', installationId: 'office', incarnationId: officeInst.incarnationId, grantId: officeInst.grantId },
    );
    const sess = store.getSession('a1');

    // Inject transient SQLITE_BUSY for probe-mem resource close only until cleared.
    const actualClose = store.recordResourceClose;
    let blockMemClose = true;
    store.recordResourceClose = input => {
      if (blockMemClose && store.getResource(input.resourceRunId)?.installationId === 'probe-mem') {
        throw Object.assign(new Error('transient sqlite busy'), { code: 'SQLITE_BUSY' });
      }
      return actualClose(input);
    };

    const probeFactory = createApp({
      app_name: 'memory',
      initialize(app) {
        const Home = defineViewType()({
          name: 'Home', id: 'probe', multiplicity: 'single',
          tools: { noop: { description: 'Probe', inputSchema: { type: 'object', properties: {} }, async execute() { return { success: true }; } } },
        });
        app.defineViewTypes([Home]);
        app.publish(() => ({ views: [Home.frame({ context: {}, body: 'ok' })] }));
      },
    });
    let realKernel, realDesktop, capturedPackRef;
    const scheduler = createScheduler({
      store,
      office: {
        async readOrganization() { return { employees: [{ agentId: 'a1', employeeId: 'e-1', active: true, name: 'A1', role: 'chief' }] }; },
        listPendingAttentions: async () => [],
        async prepareWorker(input) { return { bindingId: input.bindingId ?? randomUUID(), config: {} }; },
        async bindWorkerInstance() {},
        async discardUnstartedWorker() {},
        async onAppInstanceReleased() {},
      },
      applications: [{ appDefinitionId: 'probe-mem', name: 'memory', modulePath: '/tmp/probe-mem.mjs', passive: true, inProcessApp: 'probe-mem' }],
      root: dir, vault: { resolve: () => 'k' }, events: { invalidate() {} },
      platformFactory: async () => ({
        createDesktopId: id => id,
        SemanticAOTUIDrivenSource: class { constructor(d) { realDesktop = d; } inspectContribution(p) { return p; } async dispose() {} },
        createManagedDriver: () => ({ start() {}, trigger() {}, async closeAndDrain() { return { status: 'quiescent', sealed: true }; } }),
        createRuntime(options) {
          const origJournal = options.managedExecution;
          capturedPackRef = { origJournal };
          const k = createRuntime({
            ...options,
            inProcessApps: { 'probe-mem': { factory: probeFactory } },
          });
          realKernel = k;
          const origCreateDesktop = k.createDesktop.bind(k);
          k.createDesktop = async args => {
            realDesktop = await origCreateDesktop(args);
            return realDesktop;
          };
          return k;
        },
      }),
    });
    // Wait until scheduler opens office & registers passive probe-mem on realDesktop via production scheduler!
    await scheduler.start();
    await until(() => realDesktop?.listApps().some(a => a.installationId === 'probe-mem'), 'probe-mem registered on real scheduler desktop');
    const memApp = await realDesktop.openApp('probe-mem');
    assert.ok(memApp.appId);
    const closeRes = await realDesktop.beginCloseApp(memApp.appId, memApp.instanceId, { terminateOnly: true }).waitForResourcesReleased({ timeoutMs: 2000 });
    assert.equal(closeRes.status, 'released');
    assert.equal(store.listResources('a1').find(r => r.installationId === 'probe-mem')?.status, 'bound');

    // Attempt dynamic reopen while probe-mem release proof is STILL unpersisted & failing!
    const armRes = store.armModelAttempt({
      agentId: 'a1', requestId: 'req-reopen-1', runId: 'run-r1', permitId: 'perm-r1',
      sessionId: sess.sessionId, controlRevision: 1, profileRevision: profile.revision,
      publicationSeq: 0, checkpointId: null, mode: 'normal', purpose: 'business',
      attemptOrdinal: 1, inputDigest: 'dr1', inputBytes: 10, attentionIds: [],
    });
    assert.ok(armRes);
    const acc1 = store.recordAcceptedResponse({
      requestId: 'req-reopen-1', attemptOrdinal: 1, inputDigest: 'dr1', finishReason: 'tool-calls',
      parts: [{ type: 'tool-call', toolCallId: 'tc-open-1', toolName: 'system-open_app', args: { installation_id: 'probe-mem' } }],
      operations: [{ toolCallId: 'tc-open-1', publicToolName: 'system-open_app', installationId: 'probe-mem', incarnationId: memInst.incarnationId, grantId: memInst.grantId }],
    });
    const op1 = acc1.operations[0].operationId;

    const rj = capturedPackRef.origJournal;
    const preDispatchCheck = rj.armDispatch({
      desktopId: store.getAgent('a1').desktopId,
      entry: 'app-lifecycle-tool',
      kind: 'open_app',
      installationId: 'probe-mem',
      registrationId: realDesktop.listApps().find(a => a.installationId === 'probe-mem').registrationId,
      operation: { operationId: op1 },
    });
    assert.equal(preDispatchCheck.status, 'rejected');

    // Now unblock SQLite and verify the REAL scheduler pump() flushes the buffered probe-mem release proof!
    blockMemClose = false;
    scheduler.wake();
    await until(() => store.listResources('a1').find(r => r.installationId === 'probe-mem')?.status === 'released', 'scheduler pump flushed probe-mem release proof');
    assert.equal(realKernel.retryExecutionFacts().status, 'ready');
    await scheduler.close();
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }

  // Also verify exact APP_RELEASE_PENDING -> not_dispatched -> retryExecutionFacts='ready' -> reopen succeeds
  // using real @aotui/runtime@9.0.0-rc.3 + real SQLite resourceMethods + production bindRuntimeJournal.
  const dir2 = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-app-rel-pend-')));
  const store2 = openDirectStore(join(dir2, 'space'));
  try {
    const profile = store2.putModelProfile({
      operationKey: 'p', providerId: 'compatible', modelId: 'm', baseURL: 'http://127.0.0.1:1/v1', credentialRef: 'ref-1',
    });
    const inst = store2.ensureAgentBinding({
      agentId: 'a1', tenantId: 't1', name: 'A1', modelProfileId: profile.profileId,
      installationId: 'memory', appDefinitionId: 'memory',
    });
    const desktopId = store2.getAgent('a1').desktopId;
    const pack = {
      agent: { agentId: 'a1' },
      sealed: false,
      installations: new Map(),
      launches: new Map(),
      permit: { permitId: 'perm', isCurrent: () => true },
      currentRun: { runId: 'run' },
      resourceIds: new Set(),
    };
    const buffer = new Map();
    const trace = [];
    const actualClose = store2.recordResourceClose;
    let blockClose = true;
    store2.recordResourceClose = input => {
      if (blockClose) throw Object.assign(new Error('still failing'), { code: 'SQLITE_BUSY' });
      return actualClose(input);
    };
    const managedExecution = bindRuntimeJournal({
      store: store2,
      byDesktop: () => pack,
      released() {},
      unpersistedReleases: buffer,
      onUnconfirmed: e => trace.push(e.code),
    });
    const factory = createApp({
      app_name: 'probe',
      initialize(app) {
        const Home = defineViewType()({
          name: 'Home', id: 'probe', multiplicity: 'single',
          tools: { noop: { description: 'Probe', inputSchema: { type: 'object', properties: {} }, async execute() { return { success: true }; } } },
        });
        app.defineViewTypes([Home]);
        app.publish(() => ({ views: [Home.frame({ context: {}, body: 'ok' })] }));
      },
    });
    const k = createRuntime({ managedExecution, inProcessApps: { probe: { factory } } });
    const d = await k.createDesktop({ id: desktopId });
    pack.desktop = d;
    d.registerApp({ installationId: 'memory', name: 'probe', inProcessApp: 'probe' });
    pack.installations.set('memory', { ...inst, desktopId, registrationId: d.listApps()[0].registrationId, preparedLaunch: false });
    const first = await d.openApp('memory');
    await d.beginCloseApp(first.appId, first.instanceId, { terminateOnly: true }).waitForResourcesReleased({ timeoutMs: 2000 });
    assert.equal(buffer.size, 1);

    const turn = d.beginTurn();
    await turn.observe([]);
    const bound = adoptPresentation(d, turn, projectDesktop({
      turn, apps: [], catalog: d.listApps().map(app => ({ app })),
      capabilities: ['open', 'close', 'closeView', 'inspectRef', 'collapse'], entrances: ['native'],
    }));
    const sess = store2.getSession('a1');
    store2.armModelAttempt({
      agentId: 'a1', requestId: 'req-pend', runId: 'run', permitId: 'perm',
      sessionId: sess.sessionId, controlRevision: 1, profileRevision: profile.revision,
      publicationSeq: 0, checkpointId: null, mode: 'normal', purpose: 'business',
      attemptOrdinal: 1, inputDigest: 'dp1', inputBytes: 10, attentionIds: [],
    });
    const acc = store2.recordAcceptedResponse({
      requestId: 'req-pend', attemptOrdinal: 1, inputDigest: 'dp1', finishReason: 'tool-calls',
      parts: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'system-open_app', args: { installation_id: 'memory' } }],
      operations: [{ toolCallId: 'c1', publicToolName: 'system-open_app', installationId: 'memory', incarnationId: inst.incarnationId, grantId: inst.grantId }],
    });
    const op1 = acc.operations[0].operationId;
    const rejected = await bound.invokeNative('system-open_app', { installation_id: 'memory' }, 'c1', { operation: Object.freeze({ operationId: op1 }) });
    assert.equal(rejected.result?.kind, 'rejected');
    assert.equal(rejected.result?.issue?.code, 'APP_RELEASE_PENDING');
    assert.equal(store2.getOperation(op1).status, 'not_dispatched');
    assert.equal(k.retryExecutionFacts().status, 'ready');
    assert.deepEqual(trace, []);
    assert.equal(store2.listResources('a1').length, 1, 'must not create a duplicate resourceRun');
    turn.release();

    // Unblock close -> next system-open_app flushes the buffered proof inline and opens cleanly!
    blockClose = false;
    const turn2 = d.beginTurn();
    await turn2.observe([]);
    const bound2 = adoptPresentation(d, turn2, projectDesktop({
      turn: turn2, apps: [], catalog: d.listApps().map(app => ({ app })),
      capabilities: ['open', 'close', 'closeView', 'inspectRef', 'collapse'], entrances: ['native'],
    }));
    store2.db.prepare("UPDATE modelRequests SET status='interrupted' WHERE requestId='req-pend'").run();
    store2.db.prepare("UPDATE sessions SET continuation='idle', sourceRequestId=NULL WHERE agentId='a1'").run();
    store2.armModelAttempt({
      agentId: 'a1', requestId: 'req-ok', runId: 'run', permitId: 'perm',
      sessionId: sess.sessionId, controlRevision: 1, profileRevision: profile.revision,
      publicationSeq: 0, checkpointId: null, mode: 'normal', purpose: 'business',
      attemptOrdinal: 1, inputDigest: 'dp2', inputBytes: 10, attentionIds: [],
    });
    const acc2 = store2.recordAcceptedResponse({
      requestId: 'req-ok', attemptOrdinal: 1, inputDigest: 'dp2', finishReason: 'tool-calls',
      parts: [{ type: 'tool-call', toolCallId: 'c2', toolName: 'system-open_app', args: { installation_id: 'memory' } }],
      operations: [{ toolCallId: 'c2', publicToolName: 'system-open_app', installationId: 'memory', incarnationId: inst.incarnationId, grantId: inst.grantId }],
    });
    const op2 = acc2.operations[0].operationId;
    const ok = await bound2.invokeNative('system-open_app', { installation_id: 'memory' }, 'c2', { operation: Object.freeze({ operationId: op2 }) });
    assert.equal(ok.status, 'recorded');
    assert.equal(ok.result?.kind, 'openApp');
    assert.equal(buffer.size, 0);
    assert.deepEqual(store2.listResources('a1').map(r => r.status), ['released', 'bound']);
    assert.equal(k.retryExecutionFacts().status, 'ready');
    turn2.release();
    await k.beginClose({ terminateOnly: true }).waitForResourcesReleased({ timeoutMs: 3000 });
  } finally {
    store2.close();
    rmSync(dir2, { recursive: true, force: true });
  }
});

test('in-flight SQLite EXCLUSIVE write transaction killed mid-transaction rolls back cleanly on real @aotui/system-memory reopen', async () => {
  const { existsSync, writeFileSync } = await import('node:fs');
  const { createDesktopId, createRuntime } = await import('@aotui/runtime');
  const { projectDesktop, adoptPresentation } = await import('@aotui/runtime/adapters');
  const { fileURLToPath, pathToFileURL } = await import('node:url');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-inflight-tx-')));
  const dbPath = join(dir, 'memory.sqlite');
  const memoryModulePath = fileURLToPath(import.meta.resolve('@aotui/system-memory'));
  const kernel = createRuntime({
    managedExecution: {
      armDispatch: () => ({ status: 'armed', authorizationRef: 'a1' }),
      armLifecyclePhase: () => ({ status: 'armed', authorizationRef: 'l1' }),
      recordExecutionFact: () => ({ status: 'committed', recordRef: 'r1' }),
      onAppResourcesReleased: () => {},
    },
  });
  try {
    // 1. Seed a real v3 memory.sqlite with 1 committed memory using real @aotui/system-memory Worker.
    const dtId = createDesktopId('mem-tx-dt');
    const desktop = await kernel.createDesktop({ id: dtId });
    desktop.registerApp({ installationId: 'memory', name: 'memory', modulePath: memoryModulePath, config: { memory: { spaceId: dtId, dbPath } } });
    const app = await desktop.openApp('memory');
    const turn = desktop.beginTurn();
    await turn.observe([app]);
    const bound = adoptPresentation(desktop, turn, projectDesktop({
      turn, apps: [{ appId: app.appId, instanceId: app.instanceId }],
      catalog: desktop.listApps().map(entry => ({ app: entry })),
      capabilities: ['open', 'close', 'closeView', 'inspectRef', 'collapse'], entrances: ['native'],
    }));
    await bound.invokeNative(
      `${app.appId}-MemoryHome-write`,
      { args: { content: 'committed before crash', reason: 'seed', keywords: ['seed'] } },
      'seed-1', { operation: Object.freeze({ operationId: 'op-seed' }) },
    );
    turn.release();
    await desktop.beginClose().waitForResourcesReleased({ timeoutMs: 5000 });

    // 2. Write a worker App that opens BEGIN EXCLUSIVE + uncommitted INSERT on the exact same memory.sqlite
    //    and holds the transaction open while terminateOnly kills the Worker thread.
    const holderPath = join(dir, 'tx-holder.mjs');
    const sdkUrl = pathToFileURL(fileURLToPath(import.meta.resolve('@aotui/sdk'))).href;
    const sqliteUrl = pathToFileURL(fileURLToPath(import.meta.resolve('better-sqlite3'))).href;
    writeFileSync(holderPath, `
import { createApp, defineViewType } from ${JSON.stringify(sdkUrl)};
import Database from ${JSON.stringify(sqliteUrl)};
export default createApp({
  app_name: 'tx_holder',
  initialize(app) {
    const dbPath = app.launchConfig.dbPath;
    const Home = defineViewType()({
      name: 'Home', id: 'tx_holder', multiplicity: 'single',
      tools: {
        hold_write: {
          description: 'Start uncommitted exclusive write and hang',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          async execute() {
            const db = new Database(dbPath);
            db.pragma('journal_mode = DELETE');
            db.pragma('synchronous = FULL');
            db.exec("BEGIN EXCLUSIVE; INSERT INTO memories(id,content,keywords_json,created_at,updated_at,reason) VALUES('dirty-id','uncommitted dirty row','[\\"seed\\"]',1,1,'dirty');");
            await new Promise(() => {});
          },
        },
      },
    });
    app.defineViewTypes([Home]);
    app.publish(() => ({ views: [Home.frame({ context: {}, body: 'ready' })] }));
  },
});
`);
    const dtHold = await kernel.createDesktop({ id: createDesktopId('mem-hold-dt') });
    dtHold.registerApp({ installationId: 'holder', name: 'tx_holder', modulePath: holderPath, config: { dbPath } });
    const hApp = await dtHold.openApp('holder');
    const hTurn = dtHold.beginTurn();
    await hTurn.observe([hApp]);
    const hBound = adoptPresentation(dtHold, hTurn, projectDesktop({
      turn: hTurn, apps: [{ appId: hApp.appId, instanceId: hApp.instanceId }],
      catalog: dtHold.listApps().map(entry => ({ app: entry })),
      capabilities: ['open', 'close', 'closeView', 'inspectRef', 'collapse'], entrances: ['native'],
    }));
    const pendingCall = hBound.invokeNative(
      `${hApp.appId}-Home-hold_write`, { args: {} }, 'hold-1',
      { operation: Object.freeze({ operationId: 'op-hold' }) },
    );
    pendingCall.catch(() => {});
    await until(() => existsSync(dbPath + '-journal'), 'hot rollback journal created on disk', 4000);
    const killed = await dtHold.beginClose({ terminateOnly: true }).waitForResourcesReleased({ timeoutMs: 5000 });
    assert.equal(killed.status, 'released');
    hTurn.release();

    // 3. Reopen with real @aotui/system-memory Worker: hot journal rolls back dirty write, committed row intact!
    const dtReopen = await kernel.createDesktop({ id: createDesktopId('mem-reopen-dt') });
    dtReopen.registerApp({ installationId: 'memory', name: 'memory', modulePath: memoryModulePath, config: { memory: { spaceId: dtId, dbPath } } });
    const rApp = await dtReopen.openApp('memory');
    const rTurn = dtReopen.beginTurn();
    await rTurn.observe([rApp]);
    const rBound = adoptPresentation(dtReopen, rTurn, projectDesktop({
      turn: rTurn, apps: [{ appId: rApp.appId, instanceId: rApp.instanceId }],
      catalog: dtReopen.listApps().map(entry => ({ app: entry })),
      capabilities: ['open', 'close', 'closeView', 'inspectRef', 'collapse'], entrances: ['native'],
    }));
    await rBound.invokeNative(
      `${rApp.appId}-MemoryHome-search`, { args: { query: 'seed' } }, 'search-after-kill',
      { operation: Object.freeze({ operationId: 'op-search-after-kill' }) },
    );
    rTurn.release();
    const rTurn2 = dtReopen.beginTurn();
    const obsAfter = await rTurn2.observe([rApp]);
    const text = JSON.stringify(obsAfter);
    assert.match(text, /committed before crash/);
    assert.doesNotMatch(text, /uncommitted dirty row/);
    rTurn2.release();
    await dtReopen.beginClose().waitForResourcesReleased({ timeoutMs: 5000 });

    const checkDb = new Database(dbPath, { readonly: true });
    assert.equal(checkDb.pragma('integrity_check', { simple: true }), 'ok');
    assert.equal(checkDb.prepare('SELECT count(*) FROM memories WHERE id=?').pluck().get('dirty-id'), 0);
    checkDb.close();
  } finally {
    await kernel.beginClose({ terminateOnly: true }).waitForResourcesReleased({ timeoutMs: 5000 });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('production storage/index.mjs makeStore latches faulted=true on unexpected storage loss (distinct from mock SQLITE_BUSY)', async () => {
  const { startHostProcess } = await import('../src/launcher/index.mjs');
  const fs = await import('node:fs');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-prod-fault-')));
  const root = join(dir, 'space');
  provisionHostSpace(root);
  const childPath = join(dir, 'host-child.mjs');
  const storageUrl = new URL('../src/storage/index.mjs', import.meta.url).href;
  fs.writeFileSync(childPath, `
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { openHostFromParent } from ${JSON.stringify(storageUrl)};
const root = process.argv[2];
const store = await openHostFromParent(root, { requireCurrentSchema: true });
const before = store.health().status;
// Simulate unexpected loss of the paired space identity file (non-HostStorageError path).
rmSync(join(root, 'space.identity'));
let firstCode = null, secondCode = null;
try { store.health(); } catch (e) { firstCode = e.code; }
try { store.health(); } catch (e) { secondCode = e.code; }
process.send({ before, firstCode, secondCode });
`);
  const handle = startHostProcess({ root, entry: childPath, args: [root] });
  try {
    const msg = await new Promise((resolve, reject) => {
      const onMsg = m => { if (m && Object.hasOwn(m, 'before')) { handle.child.off('message', onMsg); resolve(m); } };
      handle.child.on('message', onMsg);
      handle.exited.then(() => reject(new Error('host child exited before reporting fault state')), reject);
    });
    assert.equal(msg.before, 'healthy');
    assert.equal(msg.firstCode, 'HOST_SPACE_IDENTITY');
    assert.equal(msg.secondCode, 'HOST_STORAGE_UNAVAILABLE', 'production makeStore must stay faulted and close admission gate');
  } finally {
    handle.child.kill();
    await handle.exited.catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hasUnreleasedResource uses oneResource index and dynamic open_app avoids listResources N+1', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-p2-01-')));
  const store = openDirectStore(join(dir, 'space'));
  try {
    const plan = store.db
      .prepare("EXPLAIN QUERY PLAN SELECT 1 FROM resourceRuns WHERE incarnationId=? AND status<>'released' LIMIT 1")
      .all('inc-probe')
      .map(row => row.detail)
      .join(' | ');
    assert.match(plan, /USING INDEX oneResource\b/);

    const profile = store.putModelProfile({
      operationKey: 'p', providerId: 'compatible', modelId: 'm', baseURL: 'http://127.0.0.1:1/v1', credentialRef: 'ref-1',
    });
    const inst = store.ensureAgentBinding({
      agentId: 'a1', tenantId: 't1', name: 'A1', modelProfileId: profile.profileId,
      installationId: 'memory', appDefinitionId: 'memory',
    });
    const desktopId = store.getAgent('a1').desktopId;
    assert.equal(store.hasUnreleasedResource(inst.incarnationId), false);

    const reserved = store.beginResource({
      agentId: 'a1', installationId: 'memory', incarnationId: inst.incarnationId,
      grantId: inst.grantId, ownership: 'in_process_worker',
    });
    assert.equal(store.hasUnreleasedResource(inst.incarnationId), true);

    const target = {
      desktopId, installationId: 'memory', registrationId: 'reg-1',
      appId: 'app-1', instanceId: 'inst-1',
    };
    store.armLifecyclePhase({
      resourceRunId: reserved.resourceRunId, runtimeInstanceId: target.instanceId,
      phase: 'backend_start', target, backendRequestId: 'br-1',
    });
    assert.equal(store.hasUnreleasedResource(inst.incarnationId), true);

    const sess = store.getSession('a1');
    store.armModelAttempt({
      agentId: 'a1', requestId: 'req-open', runId: 'run-1', permitId: 'perm-1',
      sessionId: sess.sessionId, controlRevision: 1, profileRevision: profile.revision,
      publicationSeq: 0, checkpointId: null, mode: 'normal', purpose: 'business',
      attemptOrdinal: 1, inputDigest: 'd1', inputBytes: 10, attentionIds: [],
    });
    const acc = store.recordAcceptedResponse({
      requestId: 'req-open', attemptOrdinal: 1, inputDigest: 'd1', finishReason: 'tool-calls',
      parts: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'system-open_app', args: { installation_id: 'memory' } }],
      operations: [{ toolCallId: 'c1', publicToolName: 'system-open_app', installationId: 'memory', incarnationId: inst.incarnationId, grantId: inst.grantId }],
    });

    const pack = {
      agent: { agentId: 'a1' },
      sealed: false,
      desktop: { listApps: () => [{ installationId: 'memory', status: 'registered' }] },
      installations: new Map([['memory', { ...inst, desktopId, registrationId: 'reg-1', preparedLaunch: false }]]),
      launches: new Map(),
      permit: { permitId: 'perm-1', isCurrent: () => true },
      currentRun: { runId: 'run-1' },
      resourceIds: new Set([reserved.resourceRunId]),
    };
    const originalListResources = store.listResources;
    store.listResources = () => {
      throw new Error('N+1 listResources must not be called when hasUnreleasedResource is available');
    };
    try {
      const journal = bindRuntimeJournal({
        store,
        byDesktop: id => id === desktopId ? pack : undefined,
        released() {},
        unpersistedReleases: new Map(),
      });
      const res = journal.armDispatch({
        entry: 'app-lifecycle-tool',
        kind: 'open_app',
        desktopId,
        installationId: 'memory',
        registrationId: 'reg-1',
        operation: { operationId: acc.operations[0].operationId },
      });
      assert.deepEqual(res.status, 'rejected');
      assert.equal(res.issue?.code, 'APP_RELEASE_PENDING');
    } finally {
      store.listResources = originalListResources;
    }

    store.recordResourceClose({
      resourceRunId: reserved.resourceRunId, runtimeInstanceId: target.instanceId,
      report: { scope: 'app', appId: target.appId, instanceId: target.instanceId, resourcesReleased: false },
    });
    assert.equal(store.hasUnreleasedResource(inst.incarnationId), true);

    store.recordResourceClose({
      resourceRunId: reserved.resourceRunId, runtimeInstanceId: target.instanceId,
      report: { scope: 'app', appId: target.appId, instanceId: target.instanceId, resourcesReleased: true },
    });
    assert.equal(store.hasUnreleasedResource(inst.incarnationId), false);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('flushBufferedReleases full-buffer retry persists proof, notifies released, and evicts resources cache', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lmv1-p3-01-')));
  const store = openDirectStore(join(dir, 'space'));
  try {
    const profile = store.putModelProfile({
      operationKey: 'p', providerId: 'compatible', modelId: 'm', baseURL: 'http://127.0.0.1:1/v1', credentialRef: 'ref-1',
    });
    const inst = store.ensureAgentBinding({
      agentId: 'a1', tenantId: 't1', name: 'A1', modelProfileId: profile.profileId,
      installationId: 'memory', appDefinitionId: 'memory',
    });
    const desktopId = store.getAgent('a1').desktopId;
    const pack = {
      agent: { agentId: 'a1' },
      sealed: false,
      installations: new Map([['memory', { ...inst, desktopId, registrationId: 'reg-1', preparedLaunch: false }]]),
      launches: new Map(),
      permit: { permitId: 'perm-1', isCurrent: () => true },
      currentRun: { runId: 'run-1' },
      resourceIds: new Set(),
    };
    const buffer = new Map();
    const releasedRows = [];
    const journal = bindRuntimeJournal({
      store,
      byDesktop: id => id === desktopId ? pack : undefined,
      released: row => releasedRows.push(row),
      unpersistedReleases: buffer,
    });
    const target = {
      desktopId, installationId: 'memory', registrationId: 'reg-1',
      appId: 'app-1', instanceId: 'inst-1',
    };
    const arm = journal.armLifecyclePhase({ phase: 'backend_start', target, backendRequestId: 'br-1' });
    assert.equal(arm.status, 'armed');
    const [resourceRunId] = [...pack.resourceIds];

    const originalClose = store.recordResourceClose;
    store.recordResourceClose = () => {
      throw Object.assign(new Error('transient busy'), { code: 'SQLITE_BUSY' });
    };
    assert.throws(() => journal.onAppResourcesReleased({ ...target, resourcesReleased: true }), /transient busy/);
    assert.equal(buffer.size, 1);
    assert.equal(releasedRows.length, 0);
    assert.equal(store.getResource(resourceRunId).status, 'bound');

    store.recordResourceClose = originalClose;
    journal.flushBufferedReleases();
    assert.equal(buffer.size, 0);
    assert.equal(releasedRows.length, 1);
    assert.equal(releasedRows[0].resourceRunId, resourceRunId);
    assert.equal(store.getResource(resourceRunId).status, 'released');

    // Confirm the private resources Map entry was evicted by verifying recordExecutionFact must fall back to store.findRuntimeResource.
    const originalFind = store.findRuntimeResource;
    let findCalls = 0;
    store.findRuntimeResource = t => {
      findCalls++;
      return originalFind(t);
    };
    try {
      const factRes = journal.recordExecutionFact({
        eventId: 'ev-after-flush',
        phase: { phase: 'backend_start', target, backendRequestId: 'br-1' },
        status: 'completed',
      });
      assert.equal(findCalls, 1, 'released instance must not remain cached in runtime-journal private resources Map');
      assert.equal(factRes.status, 'committed');
    } finally {
      store.findRuntimeResource = originalFind;
    }
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
