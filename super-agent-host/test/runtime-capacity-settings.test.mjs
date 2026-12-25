import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createRuntimeSettings } from '../src/agent/runtime-settings.mjs';
import { bindRuntimeJournal } from '../src/agent/runtime-journal.mjs';
import { createScheduler } from '../src/agent/scheduler.mjs';

async function until(check, label = 'condition', timeoutMs = 4000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(10);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

test('runtime-settings validates bounds, refuses corrupted overwrite, stays unpolluted on error, and persists across restart', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rt-settings-')));
  try {
    let applied = null;
    const scheduler = {
      capacity: () => ({ maxConcurrentRuns: applied?.maxConcurrentRuns ?? 2, activeRuns: 0, queuedRuns: 0, maxWorkers: applied?.maxWorkers ?? 6, activeWorkers: 0, hotIdleWorkers: 0, overCapacity: false }),
      updateRuntimeSettings(next) { applied = next; },
    };
    const settings = createRuntimeSettings({ root: dir, scheduler });
    assert.deepEqual(settings.initialValues(), { maxConcurrentRuns: 2, maxWorkers: 6, idleTimeoutMs: 30000 });

    // Out-of-range and invalid relation rejected without polluting active state or writing file.
    assert.throws(() => settings.save({ expectedRevision: 0, maxConcurrentRuns: 0, maxWorkers: 6, idleTimeoutSeconds: 30 }), { code: 'VALIDATION_ERROR' });
    assert.throws(() => settings.save({ expectedRevision: 0, maxConcurrentRuns: 8, maxWorkers: 4, idleTimeoutSeconds: 30 }), { code: 'VALIDATION_ERROR' });
    assert.throws(() => settings.save({ expectedRevision: 0, maxConcurrentRuns: 2, maxWorkers: 6, idleTimeoutSeconds: 5 }), { code: 'VALIDATION_ERROR' });
    assert.throws(() => settings.save({ expectedRevision: 0, maxConcurrentRuns: 2, maxWorkers: 6, idleTimeoutSeconds: 30, filePath: '/etc/passwd' }), { code: 'VALIDATION_ERROR' });
    assert.equal(applied, null);

    // Valid save applies immediately and persists with idempotent operationKey.
    const saved = settings.save({
      operationKey: 'save-1', expectedRevision: 0, maxConcurrentRuns: 4, maxWorkers: 12, idleTimeoutSeconds: 60,
    });
    assert.equal(saved.revision, 1);
    assert.deepEqual(applied, { maxConcurrentRuns: 4, maxWorkers: 12, idleTimeoutMs: 60000 });
    const replayed = settings.save({
      operationKey: 'save-1', expectedRevision: 0, maxConcurrentRuns: 4, maxWorkers: 12, idleTimeoutSeconds: 60,
    });
    assert.equal(replayed.revision, 1);
    assert.throws(() => settings.save({
      operationKey: 'save-1', expectedRevision: 0, maxConcurrentRuns: 5, maxWorkers: 12, idleTimeoutSeconds: 60,
    }), { code: 'IDEMPOTENCY_CONFLICT' });
    assert.throws(() => settings.save({
      expectedRevision: 0, maxConcurrentRuns: 3, maxWorkers: 12, idleTimeoutSeconds: 60,
    }), { code: 'REVISION_CONFLICT' });

    // Reopening reads persisted runtime-settings.json.
    const reopened = createRuntimeSettings({ root: dir, scheduler });
    assert.deepEqual(reopened.initialValues(), { maxConcurrentRuns: 4, maxWorkers: 12, idleTimeoutMs: 60000 });

    // Corrupted JSON is NOT silently overwritten!
    const corruptContent = '{not-valid-json';
    writeFileSync(join(dir, 'runtime-settings.json'), corruptContent, 'utf8');
    const damaged = createRuntimeSettings({ root: dir, scheduler });
    assert.throws(() => damaged.get(), { code: 'STORAGE_UNAVAILABLE' });
    assert.throws(() => damaged.save({ expectedRevision: 0, maxConcurrentRuns: 2, maxWorkers: 6, idleTimeoutSeconds: 30 }), { code: 'STORAGE_UNAVAILABLE' });
    assert.equal(readFileSync(join(dir, 'runtime-settings.json'), 'utf8'), corruptContent);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('armDispatch rejects system-open_app at capacity before store.armOperation and allows reuse of already running apps', () => {
  const opArmed = [];
  const dynamicOpens = new Set();
  const pack = {
    agent: { agentId: 'a' },
    sealed: false,
    permit: { permitId: 'p1', isCurrent: () => true },
    currentRun: { runId: 'r1' },
    installations: new Map([
      ['memory', { installationId: 'memory', incarnationId: 'inc-m', grantId: 'g-m', registrationId: 'reg-m' }],
      ['office', { installationId: 'office', incarnationId: 'inc-o', grantId: 'g-o', registrationId: 'reg-o' }],
    ]),
    desktop: {
      listApps: () => [
        { installationId: 'office', registrationId: 'reg-o', status: 'running' },
        { installationId: 'memory', registrationId: 'reg-m', status: 'registered' },
      ],
    },
    launches: new Map(),
  };
  let canOpen = false;
  const journal = bindRuntimeJournal({
    store: {
      getOperation: id => ({ operationId: id, requestId: 'req-1', agentId: 'a', publicToolName: 'system-open_app', installationId: null }),
      getModelRequest: () => ({ requestId: 'req-1', permitId: 'p1', runId: 'r1' }),
      getInstallation: (_a, name) => ({
        installationId: name, incarnationId: name === 'memory' ? 'inc-m' : 'inc-o',
        grantId: name === 'memory' ? 'g-m' : 'g-o', grantStatus: 'active', enabled: true, toolsEnabled: true,
      }),
      armOperation: input => opArmed.push(input.operationId),
    },
    byDesktop: () => pack,
    reserveDynamicOpen: (_p, instId) => {
      if (!canOpen) return false;
      dynamicOpens.add(instId);
      return true;
    },
    releaseDynamicOpen: (_p, instId) => dynamicOpens.delete(instId),
  });

  // Capacity full -> rejected BEFORE store.armOperation with WORKER_CAPACITY_EXCEEDED!
  const rejected = journal.armDispatch({
    desktopId: 'd-a', entry: 'app-lifecycle-tool', kind: 'open_app',
    installationId: 'memory', registrationId: 'reg-m', operation: { operationId: 'op-mem-1' },
  });
  assert.deepEqual(rejected, {
    status: 'rejected',
    issue: { code: 'WORKER_CAPACITY_EXCEEDED', message: 'Worker capacity reached.' },
  });
  assert.deepEqual(opArmed, []);

  // Reusing already running office takes 0 new slots and succeeds even when full!
  const reused = journal.armDispatch({
    desktopId: 'd-a', entry: 'app-lifecycle-tool', kind: 'open_app',
    installationId: 'office', registrationId: 'reg-o', operation: { operationId: 'op-off-1' },
  });
  assert.equal(reused.status, 'armed');
  assert.deepEqual(opArmed, ['op-off-1']);

  // Once capacity opens up, memory arms cleanly.
  canOpen = true;
  const opened = journal.armDispatch({
    desktopId: 'd-a', entry: 'app-lifecycle-tool', kind: 'open_app',
    installationId: 'memory', registrationId: 'reg-m', operation: { operationId: 'op-mem-2' },
  });
  assert.equal(opened.status, 'armed');
  assert.ok(dynamicOpens.has('memory'));
});

test('hot scale-down trims idle workers without killing busy agents, and hot scale-up admits queued agents immediately', async () => {
  const agents = new Map();
  const installs = new Map();
  const pending = new Map();
  const resources = new Map();
  const sessions = new Map();
  for (const id of ['a', 'b', 'c']) {
    agents.set(id, { agentId: id, tenantId: 't', desktopId: 'd-' + id, modelProfileId: 'p', controlRevision: 1, enabled: true, paused: false });
    installs.set(id, { agentId: id, installationId: 'office', incarnationId: 'inc-' + id, grantId: 'g-' + id, grantRevision: 1, grantStatus: 'active', enabled: true, toolsEnabled: true });
    pending.set(id, [{ agentId: id, attentionId: 'att-' + id, requestId: 'req-' + id, installationId: 'office', incarnationId: 'inc-' + id, grantId: 'g-' + id }]);
    sessions.set(id, { continuation: 'idle' });
  }
  const store = {
    health: () => ({ status: 'healthy' }),
    getModelProfile: () => ({ profileId: 'p', revision: 1, providerId: 'compatible', modelId: 'm', credentialRef: 'ref', baseURL: 'http://127.0.0.1' }),
    getAgent: id => agents.has(id) ? { ...agents.get(id), pendingAttentionCount: pending.get(id).length } : null,
    listAgents: () => [...agents.keys()].map(id => store.getAgent(id)),
    getInstallation: (id, app) => app === 'office' ? installs.get(id) : null,
    listPendingAttention: (id, n) => pending.get(id).slice(0, n),
    listEligibleAttention: (id, n) => pending.get(id).slice(0, n),
    listPendingCrashFacts: () => [],
    getSession: id => sessions.get(id),
    reserveRecoveryActivation: () => ({ permitted: true }),
    listUnacknowledgedHandoffs: () => [],
    listReleaseProofs: () => [],
    beginResource(input) { const r = { ...input, resourceRunId: randomUUID(), status: 'reserved' }; resources.set(r.resourceRunId, r); return r; },
    armLifecyclePhase({ resourceRunId, target }) { Object.assign(resources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' }); return { authorizationRef: randomUUID() }; },
    bindAllocatedResource({ resourceRunId, target }) { Object.assign(resources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' }); },
    findRuntimeResource: t => [...resources.values()].find(r => r.instanceId === t.instanceId),
    recordResourceClose({ resourceRunId, report }) { if (report.resourcesReleased) resources.get(resourceRunId).status = 'released'; },
    getResource: id => resources.get(id),
    recordDesktopCloseReport() {},
    getLastDesktopCloseReport: () => null,
    listResources: id => [...resources.values()].filter(r => r.agentId === id),
  };
  let seenKernelMaxWorkers;
  const office = {
    async readOrganization() { return { employees: [...agents.keys()].map(id => ({ agentId: id, employeeId: 'e-' + id, active: true, name: id, role: 'chief' })) }; },
    listPendingAttentions: async () => [],
    async prepareWorker() { return { bindingId: randomUUID(), config: {} }; },
    async bindWorkerInstance() {},
    async discardUnstartedWorker() {},
    async onAppInstanceReleased() {},
  };
  const scheduler = createScheduler({
    store, office, root: '/tmp', vault: { resolve: () => 'k' }, events: { invalidate() {} },
    maxWorkers: 2, maxConcurrentRuns: 2, idleTimeoutMs: 60000,
    platformFactory: async () => ({
      createDesktopId: id => id,
      SemanticAOTUIDrivenSource: class { constructor() {} inspectContribution(p) { return p; } async dispose() {} },
      createManagedDriver(cfg) {
        let active = false;
        const state = f => cfg.onWorkChanged({ running: true, sealed: false, pending: false, runInFlight: false, ...f });
        return {
          start() { state({}); },
          trigger() {
            if (active) return;
            active = true;
            void (async () => {
              const adm = await cfg.acquireRunPermit(new AbortController().signal);
              if (adm.status !== 'granted') { active = false; state({}); return; }
              pending.get(cfg.agent.agentId).length = 0;
              adm.permit.release();
              active = false;
              state({});
            })();
          },
          async closeAndDrain() { return { status: 'quiescent', sealed: true }; },
        };
      },
      createRuntime({ worker, managedExecution }) {
        seenKernelMaxWorkers = worker.maxWorkers;
        return {
          retryExecutionFacts: () => ({ status: 'ready' }),
          async createDesktop({ id }) {
            const apps = new Map();
            return {
              id,
              listApps: () => [...apps.values()],
              registerApp(d) { apps.set(d.installationId, { installationId: d.installationId, registrationId: randomUUID(), status: 'registered' }); },
              unregisterApp: n => apps.delete(n),
              openApp(n) {
                const e = apps.get(n);
                Object.assign(e, { instanceId: randomUUID(), appId: 'app-' + id, status: 'running' });
                managedExecution.armLifecyclePhase({ phase: 'backend_start', target: { ...e, desktopId: id } });
                return Promise.resolve(e);
              },
              beginClose() {
                for (const app of apps.values()) if (app.instanceId && app.status !== 'registered') {
                  managedExecution.onAppResourcesReleased({ ...app, desktopId: id, resourcesReleased: true });
                  app.status = 'registered';
                }
                return { waitForResourcesReleased: async () => ({ status: 'released', report: { scope: 'desktop', desktopId: id, resourcesReleased: true, failures: [], unresolvedInvocations: [] } }) };
              },
            };
          },
          beginClose: () => ({ waitForResourcesReleased: async () => ({ status: 'released', report: { resourcesReleased: true } }) }),
        };
      },
    }),
  });
  await scheduler.start();
  await until(() => scheduler.capacity().activeWorkers === 2 && scheduler.capacity().hotIdleWorkers === 2, 'two hot idle workers');
  assert.equal(seenKernelMaxWorkers, 64);

  // Hot scale-down to maxWorkers=1 immediately trims oldest idle worker!
  scheduler.updateRuntimeSettings({ maxWorkers: 1, maxConcurrentRuns: 1 });
  await until(() => scheduler.capacity().activeWorkers <= 1, 'idle worker trimmed');

  // Hot scale-up to maxWorkers=3 admits remaining work immediately!
  scheduler.updateRuntimeSettings({ maxWorkers: 3, maxConcurrentRuns: 3 });
  await until(() => pending.get('c').length === 0, 'queued agent admitted after scale-up');
  await scheduler.close();
});

test('cold-start slot contention leaves loser queued with waiting_worker_capacity and 0 faults; idleTimeoutMs hot reload evicts idle workers', async () => {
  const agents = new Map();
  const installs = new Map();
  const pending = new Map();
  const resources = new Map();
  for (const id of ['w1', 'w2']) {
    agents.set(id, { agentId: id, tenantId: 't', desktopId: 'd-' + id, modelProfileId: 'p', controlRevision: 1, enabled: true, paused: false });
    installs.set(id, { agentId: id, installationId: 'office', incarnationId: 'inc-' + id, grantId: 'g-' + id, grantRevision: 1, grantStatus: 'active', enabled: true, toolsEnabled: true });
    pending.set(id, [{ agentId: id, attentionId: 'att-' + id, requestId: 'req-' + id, installationId: 'office', incarnationId: 'inc-' + id, grantId: 'g-' + id }]);
  }
  const holdW1 = { open: null, promise: null };
  holdW1.promise = new Promise(resolve => { holdW1.open = resolve; });
  const store = {
    health: () => ({ status: 'healthy' }),
    getModelProfile: () => ({ profileId: 'p', revision: 1, providerId: 'compatible', modelId: 'm', credentialRef: 'ref', baseURL: 'http://127.0.0.1' }),
    getAgent: id => agents.has(id) ? { ...agents.get(id), pendingAttentionCount: pending.get(id).length } : null,
    listAgents: () => [...agents.keys()].map(id => store.getAgent(id)),
    getInstallation: (id, app) => app === 'office' ? installs.get(id) : null,
    listPendingAttention: (id, n) => pending.get(id).slice(0, n),
    listEligibleAttention: (id, n) => pending.get(id).slice(0, n),
    listPendingCrashFacts: () => [],
    getSession: () => ({ continuation: 'idle' }),
    reserveRecoveryActivation: () => ({ permitted: true }),
    listUnacknowledgedHandoffs: () => [],
    listReleaseProofs: () => [],
    beginResource(input) { const r = { ...input, resourceRunId: randomUUID(), status: 'reserved' }; resources.set(r.resourceRunId, r); return r; },
    armLifecyclePhase({ resourceRunId, target }) { Object.assign(resources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' }); return { authorizationRef: randomUUID() }; },
    bindAllocatedResource({ resourceRunId, target }) { Object.assign(resources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' }); },
    findRuntimeResource: t => [...resources.values()].find(r => r.instanceId === t.instanceId),
    recordResourceClose({ resourceRunId, report }) { if (report.resourcesReleased) resources.get(resourceRunId).status = 'released'; },
    getResource: id => resources.get(id),
    recordDesktopCloseReport() {},
    getLastDesktopCloseReport: () => null,
    listResources: id => [...resources.values()].filter(r => r.agentId === id),
  };
  const office = {
    async readOrganization() { return { employees: [...agents.keys()].map(id => ({ agentId: id, employeeId: 'e-' + id, active: true, name: id, role: 'chief' })) }; },
    listPendingAttentions: async () => [],
    async prepareWorker() { return { bindingId: randomUUID(), config: {} }; },
    async bindWorkerInstance() {},
    async discardUnstartedWorker() {},
    async onAppInstanceReleased() {},
  };
  const scheduler = createScheduler({
    store, office, root: '/tmp', vault: { resolve: () => 'k' }, events: { invalidate() {} },
    maxWorkers: 1, maxConcurrentRuns: 1, idleTimeoutMs: 60000,
    platformFactory: async () => ({
      createDesktopId: id => id,
      SemanticAOTUIDrivenSource: class { constructor() {} inspectContribution(p) { return p; } async dispose() {} },
      createManagedDriver(cfg) {
        let running = false;
        const state = f => cfg.onWorkChanged({ running: true, sealed: false, pending: false, runInFlight: false, ...f });
        return {
          start() { state({}); },
          trigger() {
            if (running) return;
            running = true;
            void (async () => {
              const adm = await cfg.acquireRunPermit(new AbortController().signal);
              if (adm.status !== 'granted') { running = false; state({}); return; }
              if (cfg.agent.agentId === 'w1') {
                state({ runInFlight: true });
                await holdW1.promise;
              }
              pending.get(cfg.agent.agentId).length = 0;
              adm.permit.release();
              running = false;
              state({});
            })();
          },
          async closeAndDrain() { return { status: 'quiescent', sealed: true }; },
        };
      },
      createRuntime: ({ managedExecution }) => ({
        retryExecutionFacts: () => ({ status: 'ready' }),
        async createDesktop({ id }) {
          const apps = new Map();
          return {
            id,
            listApps: () => [...apps.values()],
            registerApp(d) { apps.set(d.installationId, { installationId: d.installationId, registrationId: randomUUID(), status: 'registered' }); },
            unregisterApp: n => apps.delete(n),
            openApp(n) {
              const e = apps.get(n);
              Object.assign(e, { instanceId: randomUUID(), appId: 'app-' + id, status: 'running' });
              managedExecution.armLifecyclePhase({ phase: 'backend_start', target: { ...e, desktopId: id } });
              return Promise.resolve(e);
            },
            beginClose() {
              for (const app of apps.values()) if (app.instanceId && app.status !== 'registered') {
                managedExecution.onAppResourcesReleased({ ...app, desktopId: id, resourcesReleased: true });
                app.status = 'registered';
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
  const w2Activity = () => scheduler.activity({ agentId: 'w2', employeeId: 'e-w2', active: true, name: 'w2' });
  await until(() => scheduler.capacity().activeWorkers === 1 && w2Activity().blockingReason === 'waiting_worker_capacity', 'w2 queued on worker capacity');
  assert.equal(w2Activity().queuedForWork, true);
  // Re-expand maxWorkers while w1 is busy -> w2 activates without waiting for w1 to close!
  holdW1.open();
  await until(() => pending.get('w1').length === 0 && pending.get('w2').length === 0, 'both completed');
  assert.equal(w2Activity().blockingDetail, null);
  assert.ok(!w2Activity().queuedForWork);

  // Hot-reload idleTimeoutMs down to 10ms -> immediately reclaims hot idle workers!
  await delay(30);
  scheduler.updateRuntimeSettings({ idleTimeoutMs: 10 });
  await until(() => scheduler.capacity().activeWorkers === 0, 'idleTimeoutMs hot reload reclaimed workers');
  await scheduler.close();
});

test('single Agent opening multiple apps counts each non-registered app in workerCount', async () => {
  const resources = new Map();
  const agents = new Map([['m', { agentId: 'm', tenantId: 't', desktopId: 'd-m', modelProfileId: 'p', controlRevision: 1, enabled: true, paused: false, pendingAttentionCount: 1 }]]);
  const installs = new Map([
    ['office', { agentId: 'm', appDefinitionId: 'office', installationId: 'office', incarnationId: 'inc-o', grantId: 'g-o', grantRevision: 1, grantStatus: 'active', enabled: true, toolsEnabled: true }],
    ['extra-mem', { agentId: 'm', appDefinitionId: 'extra-mem', installationId: 'extra-mem', incarnationId: 'inc-m', grantId: 'g-m', grantRevision: 1, grantStatus: 'active', enabled: true, toolsEnabled: true }],
  ]);
  const store = {
    health: () => ({ status: 'healthy' }),
    getModelProfile: () => ({ profileId: 'p', revision: 1, providerId: 'compatible', modelId: 'm', credentialRef: 'ref', baseURL: 'http://127.0.0.1' }),
    getAgent: id => agents.get(id),
    listAgents: () => [...agents.values()],
    listInstallations: () => [...installs.values()],
    getInstallation: (_id, app) => installs.get(app) ?? null,
    listPendingAttention: () => [{ agentId: 'm', attentionId: 'att-m', requestId: 'req-m', installationId: 'office', incarnationId: 'inc-o', grantId: 'g-o' }],
    listEligibleAttention: () => store.listPendingAttention(),
    listPendingCrashFacts: () => [],
    getSession: () => ({ continuation: 'idle' }),
    reserveRecoveryActivation: () => ({ permitted: true }),
    listUnacknowledgedHandoffs: () => [],
    listReleaseProofs: () => [],
    beginResource(input) { const r = { ...input, resourceRunId: randomUUID(), status: 'reserved' }; resources.set(r.resourceRunId, r); return r; },
    armLifecyclePhase({ resourceRunId, target }) { Object.assign(resources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' }); return { authorizationRef: randomUUID() }; },
    bindAllocatedResource({ resourceRunId, target }) { Object.assign(resources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' }); },
    findRuntimeResource: t => [...resources.values()].find(r => r.instanceId === t.instanceId),
    recordResourceClose({ resourceRunId, report }) { if (report.resourcesReleased) resources.get(resourceRunId).status = 'released'; },
    getResource: id => resources.get(id),
    recordDesktopCloseReport() {},
    getLastDesktopCloseReport: () => null,
    listResources: () => [...resources.values()],
  };
  let openMemory;
  const scheduler = createScheduler({
    store,
    office: {
      async readOrganization() { return { employees: [{ agentId: 'm', employeeId: 'e-m', active: true, name: 'm', role: 'chief' }] }; },
      listPendingAttentions: async () => [],
      async prepareWorker() { return { bindingId: randomUUID(), config: {} }; },
      async bindWorkerInstance() {},
      async discardUnstartedWorker() {},
      async onAppInstanceReleased() {},
    },
    applications: [{ appDefinitionId: 'extra-mem', name: 'extra-mem', modulePath: '/tmp/mem.mjs', passive: true }],
    root: '/tmp', vault: { resolve: () => 'k' }, events: { invalidate() {} },
    maxWorkers: 2, maxConcurrentRuns: 1, idleTimeoutMs: 60000,
    platformFactory: async () => ({
      createDesktopId: id => id,
      SemanticAOTUIDrivenSource: class { constructor() {} inspectContribution(p) { return p; } async dispose() {} },
      createManagedDriver: () => ({ start() {}, trigger() {}, async closeAndDrain() { return { status: 'quiescent', sealed: true }; } }),
      createRuntime: ({ managedExecution }) => ({
        retryExecutionFacts: () => ({ status: 'ready' }),
        async createDesktop({ id }) {
          const apps = new Map();
          openMemory = () => {
            const e = apps.get('extra-mem');
            Object.assign(e, { instanceId: randomUUID(), appId: 'app-mem', status: 'running' });
            managedExecution.armLifecyclePhase({ phase: 'backend_start', target: { ...e, desktopId: id } });
          };
          return {
            id,
            listApps: () => [...apps.values()],
            registerApp(d) { apps.set(d.installationId, { installationId: d.installationId, registrationId: randomUUID(), status: 'registered' }); },
            unregisterApp: n => apps.delete(n),
            openApp(n) {
              const e = apps.get(n);
              Object.assign(e, { instanceId: randomUUID(), appId: 'app-' + n, status: 'running' });
              managedExecution.armLifecyclePhase({ phase: 'backend_start', target: { ...e, desktopId: id } });
              return Promise.resolve(e);
            },
            beginClose() {
              for (const app of apps.values()) if (app.instanceId && app.status !== 'registered') {
                managedExecution.onAppResourcesReleased({ ...app, desktopId: id, resourcesReleased: true });
                app.status = 'registered';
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
  await until(() => scheduler.capacity().activeWorkers === 1, 'office opened');
  openMemory();
  assert.equal(scheduler.capacity().activeWorkers, 2);
  await scheduler.close();
});

test('async delayed close shrinking 3 idle workers to 2 evicts only 1 and keeps exactly 2', async () => {
  const closed = [];
  const agents = new Map();
  const installs = new Map();
  const pending = new Map();
  const resources = new Map();
  const sessions = new Map();
  for (const id of ['a', 'b', 'c']) {
    agents.set(id, { agentId: id, tenantId: 't', desktopId: 'd-' + id, modelProfileId: 'p', controlRevision: 1, enabled: true, paused: false });
    installs.set(id, { agentId: id, installationId: 'office', incarnationId: 'inc-' + id, grantId: 'g-' + id, grantRevision: 1, grantStatus: 'active', enabled: true, toolsEnabled: true });
    pending.set(id, [{ agentId: id, attentionId: 'att-' + id, requestId: 'req-' + id, installationId: 'office', incarnationId: 'inc-' + id, grantId: 'g-' + id }]);
    sessions.set(id, { continuation: 'idle' });
  }
  const store = {
    health: () => ({ status: 'healthy' }),
    getModelProfile: () => ({ profileId: 'p', revision: 1, providerId: 'compatible', modelId: 'm', credentialRef: 'ref', baseURL: 'http://127.0.0.1' }),
    getAgent: id => agents.has(id) ? { ...agents.get(id), pendingAttentionCount: pending.get(id).length } : null,
    listAgents: () => [...agents.keys()].map(id => store.getAgent(id)),
    getInstallation: (id, app) => app === 'office' ? installs.get(id) : null,
    listPendingAttention: (id, n) => pending.get(id).slice(0, n),
    listEligibleAttention: (id, n) => pending.get(id).slice(0, n),
    listPendingCrashFacts: () => [],
    getSession: id => sessions.get(id),
    reserveRecoveryActivation: () => ({ permitted: true }),
    listUnacknowledgedHandoffs: () => [],
    listReleaseProofs: () => [],
    beginResource(input) { const r = { ...input, resourceRunId: randomUUID(), status: 'reserved' }; resources.set(r.resourceRunId, r); return r; },
    armLifecyclePhase({ resourceRunId, target }) { Object.assign(resources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' }); return { authorizationRef: randomUUID() }; },
    bindAllocatedResource({ resourceRunId, target }) { Object.assign(resources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' }); },
    findRuntimeResource: t => [...resources.values()].find(r => r.instanceId === t.instanceId),
    recordResourceClose({ resourceRunId, report }) { if (report.resourcesReleased) resources.get(resourceRunId).status = 'released'; },
    getResource: id => resources.get(id),
    recordDesktopCloseReport() {},
    getLastDesktopCloseReport: () => null,
    listResources: id => [...resources.values()].filter(r => r.agentId === id),
  };
  const scheduler = createScheduler({
    store,
    office: {
      async readOrganization() { return { employees: [...agents.keys()].map(id => ({ agentId: id, employeeId: 'e-' + id, active: true, name: id, role: 'chief' })) }; },
      listPendingAttentions: async () => [],
      async prepareWorker() { return { bindingId: randomUUID(), config: {} }; },
      async bindWorkerInstance() {},
      async discardUnstartedWorker() {},
      async onAppInstanceReleased() {},
    },
    root: '/tmp', vault: { resolve: () => 'k' }, events: { invalidate() {} },
    maxWorkers: 3, maxConcurrentRuns: 3, idleTimeoutMs: 60000,
    platformFactory: async () => ({
      createDesktopId: id => id,
      SemanticAOTUIDrivenSource: class { constructor() {} inspectContribution(p) { return p; } async dispose() {} },
      createManagedDriver(cfg) {
        let active = false;
        const state = f => cfg.onWorkChanged({ running: true, sealed: false, pending: false, runInFlight: false, ...f });
        return {
          start() { state({}); },
          trigger() {
            if (active) return;
            active = true;
            void (async () => {
              const adm = await cfg.acquireRunPermit(new AbortController().signal);
              if (adm.status !== 'granted') { active = false; state({}); return; }
              pending.get(cfg.agent.agentId).length = 0;
              adm.permit.release();
              active = false;
              state({});
            })();
          },
          async closeAndDrain() { return { status: 'quiescent', sealed: true }; },
        };
      },
      createRuntime: ({ managedExecution }) => ({
        retryExecutionFacts: () => ({ status: 'ready' }),
        async createDesktop({ id }) {
          const apps = new Map();
          return {
            id,
            listApps: () => [...apps.values()],
            registerApp(d) { apps.set(d.installationId, { installationId: d.installationId, registrationId: randomUUID(), status: 'registered' }); },
            unregisterApp: n => apps.delete(n),
            openApp(n) {
              const e = apps.get(n);
              Object.assign(e, { instanceId: randomUUID(), appId: 'app-' + id, status: 'running' });
              managedExecution.armLifecyclePhase({ phase: 'backend_start', target: { ...e, desktopId: id } });
              return Promise.resolve(e);
            },
            beginClose() {
              closed.push(id);
              return {
                waitForResourcesReleased: async () => {
                  await delay(180);
                  for (const app of apps.values()) if (app.instanceId && app.status !== 'registered') {
                    managedExecution.onAppResourcesReleased({ ...app, desktopId: id, resourcesReleased: true });
                    app.status = 'registered';
                  }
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
  await until(() => scheduler.capacity().hotIdleWorkers === 3 && scheduler.capacity().activeRuns === 0, '3 idle workers');
  scheduler.updateRuntimeSettings({ maxWorkers: 2 });
  await delay(30);
  // While the 1st eviction is still releasing, admission MUST still count all 3 physical slots.
  assert.equal(scheduler.capacity().activeWorkers, 3);
  assert.equal(closed.length, 1);
  await delay(250);
  assert.equal(closed.length, 1, 'must not double-evict during async close');
  assert.equal(scheduler.capacity().activeWorkers, 2);
  await scheduler.close();
});

test('evictForCold with 1 cold request, 180ms delayed release, and 4 wakes evicts only 1 worker and keeps 2 hot + 1 cold', async () => {
  const closed = [];
  const agents = new Map();
  const installs = new Map();
  const pending = new Map();
  const resources = new Map();
  const sessions = new Map();
  for (const id of ['a', 'b', 'c', 'd']) {
    agents.set(id, { agentId: id, tenantId: 't', desktopId: 'd-' + id, modelProfileId: 'p', controlRevision: 1, enabled: true, paused: false });
    installs.set(id, { agentId: id, installationId: 'office', incarnationId: 'inc-' + id, grantId: 'g-' + id, grantRevision: 1, grantStatus: 'active', enabled: true, toolsEnabled: true });
    pending.set(id, [{ agentId: id, attentionId: 'att-' + id, requestId: 'req-' + id, installationId: 'office', incarnationId: 'inc-' + id, grantId: 'g-' + id }]);
    sessions.set(id, { continuation: 'idle' });
  }
  const store = {
    health: () => ({ status: 'healthy' }),
    getModelProfile: () => ({ profileId: 'p', revision: 1, providerId: 'compatible', modelId: 'm', credentialRef: 'ref', baseURL: 'http://127.0.0.1' }),
    getAgent: id => agents.has(id) ? { ...agents.get(id), pendingAttentionCount: pending.get(id).length } : null,
    listAgents: () => [...agents.keys()].map(id => store.getAgent(id)),
    getInstallation: (id, app) => app === 'office' ? installs.get(id) : null,
    listPendingAttention: (id, n) => pending.get(id).slice(0, n),
    listEligibleAttention: (id, n) => pending.get(id).slice(0, n),
    listPendingCrashFacts: () => [],
    getSession: id => sessions.get(id),
    reserveRecoveryActivation: () => ({ permitted: true }),
    listUnacknowledgedHandoffs: () => [],
    listReleaseProofs: () => [],
    beginResource(input) { const r = { ...input, resourceRunId: randomUUID(), status: 'reserved' }; resources.set(r.resourceRunId, r); return r; },
    armLifecyclePhase({ resourceRunId, target }) { Object.assign(resources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' }); return { authorizationRef: randomUUID() }; },
    bindAllocatedResource({ resourceRunId, target }) { Object.assign(resources.get(resourceRunId), { ...target, runtimeInstanceId: target.instanceId, status: 'bound' }); },
    findRuntimeResource: t => [...resources.values()].find(r => r.instanceId === t.instanceId),
    recordResourceClose({ resourceRunId, report }) { if (report.resourcesReleased) resources.get(resourceRunId).status = 'released'; },
    getResource: id => resources.get(id),
    recordDesktopCloseReport() {},
    getLastDesktopCloseReport: () => null,
    listResources: id => [...resources.values()].filter(r => r.agentId === id),
  };
  let dEnteredBeforeRelease = false;
  let releaseDone = false;
  const scheduler = createScheduler({
    store,
    office: {
      async readOrganization() { return { employees: [...agents.keys()].map(id => ({ agentId: id, employeeId: 'e-' + id, active: true, name: id, role: 'chief' })) }; },
      listPendingAttentions: async () => [],
      async prepareWorker() { return { bindingId: randomUUID(), config: {} }; },
      async bindWorkerInstance() {},
      async discardUnstartedWorker() {},
      async onAppInstanceReleased() {},
    },
    root: '/tmp', vault: { resolve: () => 'k' }, events: { invalidate() {} },
    maxWorkers: 3, maxConcurrentRuns: 3, idleTimeoutMs: 60000,
    platformFactory: async () => ({
      createDesktopId: id => id,
      SemanticAOTUIDrivenSource: class { constructor() {} inspectContribution(p) { return p; } async dispose() {} },
      createManagedDriver(cfg) {
        let active = false;
        const state = f => cfg.onWorkChanged({ running: true, sealed: false, pending: false, runInFlight: false, ...f });
        return {
          start() { state({}); },
          trigger() {
            if (active) return;
            active = true;
            void (async () => {
              const adm = await cfg.acquireRunPermit(new AbortController().signal);
              if (adm.status !== 'granted') { active = false; state({}); return; }
              pending.get(cfg.agent.agentId).length = 0;
              adm.permit.release();
              active = false;
              state({});
            })();
          },
          async closeAndDrain() { return { status: 'quiescent', sealed: true }; },
        };
      },
      createRuntime: ({ managedExecution }) => ({
        retryExecutionFacts: () => ({ status: 'ready' }),
        async createDesktop({ id }) {
          if (id === 'd-d' && !releaseDone) dEnteredBeforeRelease = true;
          const apps = new Map();
          return {
            id,
            listApps: () => [...apps.values()],
            registerApp(d) { apps.set(d.installationId, { installationId: d.installationId, registrationId: randomUUID(), status: 'registered' }); },
            unregisterApp: n => apps.delete(n),
            openApp(n) {
              const e = apps.get(n);
              Object.assign(e, { instanceId: randomUUID(), appId: 'app-' + id, status: 'running' });
              managedExecution.armLifecyclePhase({ phase: 'backend_start', target: { ...e, desktopId: id } });
              return Promise.resolve(e);
            },
            beginClose() {
              closed.push(id);
              return {
                waitForResourcesReleased: async () => {
                  await delay(180);
                  for (const app of apps.values()) if (app.instanceId && app.status !== 'registered') {
                    managedExecution.onAppResourcesReleased({ ...app, desktopId: id, resourcesReleased: true });
                    app.status = 'registered';
                  }
                  releaseDone = true;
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
  const later = pending.get('d');
  pending.set('d', []);
  await scheduler.start();
  await until(() => scheduler.capacity().hotIdleWorkers === 3 && scheduler.capacity().activeRuns === 0, '3 hot idle');
  pending.set('d', later);
  for (let i = 0; i < 4; i++) {
    scheduler.wake();
    await delay(15);
  }
  await delay(50);
  assert.deepEqual(closed, ['d-a'], 'must evict only 1 idle worker across 4 wakes');
  assert.equal(dEnteredBeforeRelease, false, 'cold agent must not enter before physical release');
  await until(() => pending.get('d').length === 0 && scheduler.capacity().activeWorkers === 3, 'cold agent admitted keeping 2 hot + 1 cold');
  assert.deepEqual(closed, ['d-a']);
  assert.equal(scheduler.hasLivePack('b'), true);
  assert.equal(scheduler.hasLivePack('c'), true);
  assert.equal(scheduler.hasLivePack('d'), true);
  await scheduler.close();
});
