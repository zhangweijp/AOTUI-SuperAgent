import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import * as runtime from '@aotui/runtime';
import { openOfficeService } from '@aotui/office-app/service';
import { createScheduler } from '../src/agent/scheduler.mjs';
import { createCompanies } from '../src/human-api/companies.mjs';
import { startHostProcess } from '../src/launcher/index.mjs';
import { modelKeyFiles } from '../src/model/profiles.mjs';
import { openHostFromParent, provisionHostSpace } from '../src/storage/index.mjs';

const entry = fileURLToPath(import.meta.url);
const childMode = '--superagent-m2-reconciliation-child';

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function writeMemorySqliteFixture(root, store, agentId, markerValue) {
  const agent = store.getAgent(agentId);
  assert.ok(agent?.desktopId, `Missing desktopId for ${agentId}`);
  const dir = join(root, 'memories', agent.desktopId);
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, 'memory.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS fixture_notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)');
    db.prepare('INSERT INTO fixture_notes (body) VALUES (?)').run(markerValue);
  } finally {
    db.close();
  }
  return { dbPath, hash: sha256File(dbPath) };
}

function readMemorySqliteMarkers(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    return db.prepare('SELECT body FROM fixture_notes ORDER BY id').all().map(row => row.body);
  } finally {
    db.close();
  }
}

function officeBinding(tenantId, store, employee) {
  const inst = store.getInstallation(employee.agentId, 'office');
  assert.ok(inst, `Missing Office installation for ${employee.agentId}`);
  return {
    tenantId,
    employeeId: employee.employeeId,
    agentId: employee.agentId,
    installationId: 'office',
    incarnationId: inst.incarnationId,
    grantId: inst.grantId,
  };
}

async function employeeById(office, tenantId, employeeId) {
  const org = await office.readOrganization(tenantId);
  const emp = org.employees.find(row => row.employeeId === employeeId);
  assert.ok(emp, `Missing employee ${employeeId}`);
  return emp;
}

async function openHarness(root, { wrapSettlement, wrapReconcile, applications = [] } = {}) {
  const store = await openHostFromParent(root, { requireCurrentSchema: true });
  let scheduler;
  const office = await openOfficeService({
    dbPath: join(root, 'office.sqlite'),
    spaceId: store.spaceId,
    hostEpoch: store.hostEpoch,
    launchId: store.launchId,
    requestableAppIds: ['memory'],
    onPrivilegeNarrowingStart: () => scheduler?.wake(),
    onPrivilegeNarrowingSettled: async event => {
      if (wrapSettlement) await wrapSettlement(event, () => scheduler.onPrivilegeNarrowingSettled(event));
      else await scheduler?.onPrivilegeNarrowingSettled(event);
    },
    onEntitlementChanged: event => scheduler?.onEntitlementChanged(event),
  });
  const vault = modelKeyFiles(root);
  const events = { invalidate() {} };
  scheduler = createScheduler({
    store: wrapReconcile ? {
      ...store,
      reconcileAgentApps: input => wrapReconcile(input, () => store.reconcileAgentApps(input)),
    } : store,
    office,
    events,
    vault,
    root,
    applications,
    freeModelsOnly: true,
  });
  const companies = createCompanies({ store, office, vault, events });
  const { profile } = companies.modelProfile(
    {},
    {},
    {
      operationKey: 'profile-m2-reconcile',
      providerId: 'compatible',
      modelId: 'fixture-m2',
      baseURL: 'http://127.0.0.1:1/v1',
      apiKey: 'fixture-loopback-only',
    },
  );
  return { store, office, scheduler, companies, profile };
}

async function createBaseCompany(companies, profileId, key = 'reconcile-co') {
  const created = await companies.createCompany(
    {},
    {},
    {
      operationKey: key,
      name: 'Reconcile Co ' + key,
      overview: 'Entitlement and reconciliation test company.',
      timezone: 'UTC',
      modelProfileId: profileId,
      employeeNames: {
        companyHead: 'Johnny',
        orgDesignHead: 'Sofia',
        generalExecutor: 'Tom',
      },
    },
  );
  assert.equal(created.status, 'ready');
  return created.tenantId;
}

async function startOfficeWorker(office, store, tenantId, employee) {
  const route = officeBinding(tenantId, store, employee);
  const launch = await office.prepareWorker(route);
  const rt = runtime.createRuntime();
  const desktop = await rt.createDesktop();
  desktop.registerApp({
    installationId: 'office',
    name: 'office',
    modulePath: fileURLToPath(new URL('../../apps/office-app/dist/entry.js', import.meta.url)),
    config: launch.config,
  });
  const opening = desktop.openApp('office');
  const instanceId = desktop.listApps().find(candidate => candidate.status === 'starting')?.instanceId;
  assert.ok(instanceId, 'Missing starting Office Runtime instance');
  await office.bindWorkerInstance(launch.bindingId, instanceId);
  const app = await opening;
  const rpcRaw = async (method, args) => {
    const res = await fetch(launch.config.office.endpoint, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + launch.config.office.credential,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ method, args }),
    });
    return res.json();
  };
  const reg = await rpcRaw('register', []);
  assert.equal(reg.ok, true, reg.code);
  const registrationId = reg.result.registrationId;
  return {
    async execute(operation) {
      const reply = await rpcRaw('execute', [registrationId, operation]);
      assert.equal(reply.ok, true, `${reply.code}: ${reply.message}`);
      return reply.result;
    },
    async release() {
      const close = await app.beginClose().completion;
      assert.equal(close.resourcesReleased, true);
      await office.onAppInstanceReleased({
        reason: 'close_released',
        hostEpoch: store.hostEpoch,
        agentId: route.agentId,
        installationId: 'office',
        incarnationId: route.incarnationId,
        runtimeInstanceId: app.instanceId,
        releasedAtMs: Date.now(),
      });
    },
  };
}

async function acceptTransferTask({ office, store, tenantId, reviewer, assignee, links, keyPrefix }) {
  const revWorker = await startOfficeWorker(office, store, tenantId, reviewer);
  const assWorker = await startOfficeWorker(office, store, tenantId, assignee);
  try {
    const created = await revWorker.execute({
      kind: 'create_task',
      input: {
        operationKey: `${keyPrefix}-create`,
        title: `Transfer evidence ${keyPrefix}`,
        brief: 'Confirm executor transfer scope.',
        internalOnly: true,
        assignee: { entity_type: 'employee', id: assignee.employeeId },
      },
    });
    const submitted = await assWorker.execute({
      kind: 'update_task',
      observed: created,
      command: {
        kind: 'submit_work',
        operationKey: `${keyPrefix}-submit`,
        result: 'Confirmed transfer evidence.',
        links,
      },
    });
    return await revWorker.execute({
      kind: 'update_task',
      observed: submitted,
      command: {
        kind: 'review_work',
        operationKey: `${keyPrefix}-accept`,
        decision: 'accept',
      },
    });
  } finally {
    await Promise.all([assWorker.release(), revWorker.release()]);
  }
}

async function buildBilateralEvidence({ office, store, tenantId, chief, sourceHead, targetHead, employeeId, sourceUnitId, targetUnitId, keyPrefix }) {
  const links = [
    { entity_type: 'employee', id: employeeId },
    { entity_type: 'org_unit', id: sourceUnitId },
    { entity_type: 'org_unit', id: targetUnitId },
  ];
  const srcAccepted = await acceptTransferTask({
    office,
    store,
    tenantId,
    reviewer: chief,
    assignee: sourceHead,
    links,
    keyPrefix: `${keyPrefix}-src`,
  });
  const dstAccepted = await acceptTransferTask({
    office,
    store,
    tenantId,
    reviewer: chief,
    assignee: targetHead,
    links,
    keyPrefix: `${keyPrefix}-dst`,
  });
  return {
    kind: 'bilateral',
    sourceTaskId: srcAccepted.taskId,
    expectedSourceTaskRevision: srcAccepted.revision,
    targetTaskId: dstAccepted.taskId,
    expectedTargetTaskRevision: dstAccepted.revision,
  };
}

async function runTest1Child(root) {
  const { store, office, scheduler, companies, profile } = await openHarness(root);
  try {
    const tenantId = await createBaseCompany(companies, profile.profileId, 'm2-t1');
    const opsDept = await companies.createDepartment(
      { tenantId },
      {},
      {
        operationKey: 'dept-ops',
        name: 'Ops',
        charterBody: '### 部门使命\nOps\n### 工作职责\nOps\n### 决策权限\nDept\n### 协作边界\nOps\n### 升级条件\nChief',
        headName: 'Grace',
        positionName: 'Ops Head',
        positionBrief: 'Lead Ops.',
        modelProfileId: profile.profileId,
        apps: ['office'],
      },
    );
    const delDept = await companies.createDepartment(
      { tenantId },
      {},
      {
        operationKey: 'dept-del',
        name: 'Delivery',
        charterBody: '### 部门使命\nDelivery\n### 工作职责\nDelivery\n### 决策权限\nDept\n### 协作边界\nDelivery\n### 升级条件\nChief',
        headName: 'Alex',
        positionName: 'Delivery Head',
        positionBrief: 'Lead Delivery.',
        modelProfileId: profile.profileId,
        apps: ['office'],
      },
    );
    const opsExec = await companies.addExecutor(
      { tenantId },
      {},
      {
        operationKey: 'ops-lin',
        unitId: opsDept.unitId,
        name: 'Lin',
        positionName: 'Ops Exec',
        positionBrief: 'Execute Ops tasks.',
        modelProfileId: profile.profileId,
        apps: ['office'],
      },
    );
    await companies.addExecutor(
      { tenantId },
      {},
      {
        operationKey: 'ops-backup',
        positionId: opsExec.positionId,
        name: 'OpsBackup',
        modelProfileId: profile.profileId,
      },
    );
    const delExec = await companies.addExecutor(
      { tenantId },
      {},
      {
        operationKey: 'del-peer',
        unitId: delDept.unitId,
        name: 'DelPeer',
        positionName: 'Delivery Exec',
        positionBrief: 'Execute Delivery tasks.',
        modelProfileId: profile.profileId,
        apps: ['office'],
      },
    );

    const t1Org0 = await office.readOrganization(tenantId);
    const t1Tom0 = t1Org0.employees.find(e => e.name === 'Tom');
    assert.ok(t1Tom0);
    await companies.addExecutor(
      { tenantId },
      {},
      {
        operationKey: 't1-tom-backup',
        positionId: t1Tom0.positionId,
        name: 'Jerry',
        modelProfileId: profile.profileId,
      },
    );

    const org = await office.readOrganization(tenantId);
    const johnny = org.employees.find(e => e.isCompanyHead);
    const tom = org.employees.find(e => e.name === 'Tom');
    const grace = await employeeById(office, tenantId, opsDept.employeeId);
    const alex = await employeeById(office, tenantId, delDept.employeeId);
    const lin = await employeeById(office, tenantId, opsExec.employeeId);
    const rapidUnit = org.orgUnits.find(u => u.systemRole === 'rapid_response');
    assert.ok(johnny && tom && rapidUnit);

    // 1. Tom starts Office-only and submits a personal request for 'memory'.
    assert.equal(store.getInstallation(tom.agentId, 'memory'), null);
    const tomReq = await office.submitAppRequest(
      tenantId,
      { operationKey: 'tom-req-1', appId: 'memory', reason: 'Personal notes for rapid work.' },
      officeBinding(tenantId, store, tom),
    );
    assert.equal(tomReq.state, 'pending_approval');
    assert.equal(tomReq.currentApproverKind, 'employee');
    assert.equal(tomReq.currentApproverEmployeeId, johnny.employeeId);

    // Owner cannot approve an ordinary executor's personal app request.
    await assert.rejects(
      office.decideAppRequest(tenantId, tomReq.requestId, {
        operationKey: 'owner-blocked',
        expectedRevision: tomReq.revision,
        decision: 'approve',
      }),
      { code: 'FORBIDDEN' },
    );

    // 2. Johnny approves -> onEntitlementChanged auto-installs active 'memory'.
    await office.decideAppRequest(
      tenantId,
      tomReq.requestId,
      { operationKey: 'johnny-approve-tom', expectedRevision: tomReq.revision, decision: 'approve', reason: 'Approved for checklists.' },
      officeBinding(tenantId, store, johnny),
    );
    const mem1 = store.getInstallation(tom.agentId, 'memory');
    assert.ok(mem1);
    assert.equal(mem1.enabled, true);
    assert.equal(mem1.toolsEnabled, true);
    assert.equal(mem1.grantStatus, 'active');

    // Write real SQLite content inside Tom's desktop memory directory and record its SHA-256.
    const { dbPath: tomMemPath, hash: tomHashBefore } = writeMemorySqliteFixture(root, store, tom.agentId, 'tom-secret-note-v1');

    // 3. Cross-unit transfer rapid_response -> Delivery pauses Tom's 'memory'.
    const rapidToDelLca = await acceptTransferTask({
      office,
      store,
      tenantId,
      reviewer: johnny,
      assignee: alex,
      links: [
        { entity_type: 'employee', id: tom.employeeId },
        { entity_type: 'org_unit', id: rapidUnit.unitId },
        { entity_type: 'org_unit', id: delDept.unitId },
      ],
      keyPrefix: 'tom-rapid-to-del',
    });
    const movedTom = await office.transferEmployeePosition(tenantId, tom.employeeId, {
      operationKey: 'move-tom-to-del',
      targetPositionId: delExec.positionId,
      expectedEmployeeRevision: tom.revision,
      evidence: {
        kind: 'lca_decision',
        decisionTaskId: rapidToDelLca.taskId,
        expectedDecisionTaskRevision: rapidToDelLca.revision,
        reason: 'Reassign Tom from rapid response to Delivery.',
      },
    });
    assert.equal(movedTom.unitId, delDept.unitId);

    // Prior request becomes superseded_by_transfer and a new needs_reconfirmation row is created.
    assert.equal((await office.readAppRequest(tenantId, tomReq.requestId)).state, 'superseded_by_transfer');
    const [tomNeedsReconf] = await office.listAppRequests(tenantId, {
      employeeId: tom.employeeId,
      appId: 'memory',
      state: 'needs_reconfirmation',
    });
    assert.ok(tomNeedsReconf);

    // Suspended during needs_reconfirmation: enabled=false, toolsEnabled=false, grantStatus stays active, not uninstalled, SQLite intact!
    const suspendedMem = store.getInstallation(tom.agentId, 'memory');
    assert.ok(suspendedMem);
    assert.equal(suspendedMem.incarnationId, mem1.incarnationId);
    assert.equal(suspendedMem.enabled, false);
    assert.equal(suspendedMem.toolsEnabled, false);
    assert.equal(suspendedMem.grantStatus, 'active');
    assert.equal(sha256File(tomMemPath), tomHashBefore);

    // 4. Tom reconfirms -> still suspended while pending_approval, SQLite byte-identical.
    const tomReconf = await office.reconfirmAppRequest(
      tenantId,
      tomNeedsReconf.requestId,
      { operationKey: 'tom-reconfirm-1', expectedRevision: tomNeedsReconf.revision, reason: 'Still useful in Delivery.' },
      officeBinding(tenantId, store, tom),
    );
    assert.equal(tomReconf.state, 'pending_approval');
    assert.equal(tomReconf.currentApproverEmployeeId, alex.employeeId);
    const pendingMem = store.getInstallation(tom.agentId, 'memory');
    assert.ok(pendingMem && pendingMem.enabled === false && pendingMem.toolsEnabled === false);
    assert.equal(sha256File(tomMemPath), tomHashBefore);

    // 5. Alex rejects -> Host safely uninstalls (no active resourceRuns) while preserving memory.sqlite byte-identically.
    await office.decideAppRequest(
      tenantId,
      tomReconf.requestId,
      { operationKey: 'alex-reject-tom', expectedRevision: tomReconf.revision, decision: 'reject', reason: 'Delivery uses shared tracker.' },
      officeBinding(tenantId, store, alex),
    );
    assert.equal(store.getInstallation(tom.agentId, 'memory'), null);
    assert.equal(sha256File(tomMemPath), tomHashBefore);
    assert.deepEqual(readMemorySqliteMarkers(tomMemPath), ['tom-secret-note-v1']);

    // 6. Later Tom requests 'memory' again and Alex approves -> fresh incarnation points to preserved memory.sqlite.
    const tomReq2 = await office.submitAppRequest(
      tenantId,
      { operationKey: 'tom-req-2', appId: 'memory', reason: 'Approved for phase 2 checklists.' },
      officeBinding(tenantId, store, tom),
    );
    await office.decideAppRequest(
      tenantId,
      tomReq2.requestId,
      { operationKey: 'alex-approve-tom-2', expectedRevision: tomReq2.revision, decision: 'approve', reason: 'Phase 2 justified.' },
      officeBinding(tenantId, store, alex),
    );
    const mem2 = store.getInstallation(tom.agentId, 'memory');
    assert.ok(mem2);
    assert.notEqual(mem2.incarnationId, mem1.incarnationId);
    assert.equal(mem2.enabled, true);
    assert.equal(mem2.toolsEnabled, true);
    assert.equal(mem2.grantStatus, 'active');
    assert.equal(sha256File(tomMemPath), tomHashBefore);

    // 7. Second employee Lin: approve in Ops -> bilateral Ops -> Delivery transfer -> reconfirm -> Alex approves -> SAME incarnationId restored!
    const linReq = await office.submitAppRequest(
      tenantId,
      { operationKey: 'lin-req-1', appId: 'memory', reason: 'Lin personal notes.' },
      officeBinding(tenantId, store, lin),
    );
    await office.decideAppRequest(
      tenantId,
      linReq.requestId,
      { operationKey: 'grace-approve-lin', expectedRevision: linReq.revision, decision: 'approve', reason: 'Allowed in Ops.' },
      officeBinding(tenantId, store, grace),
    );
    const linMemBefore = store.getInstallation(lin.agentId, 'memory');
    assert.ok(linMemBefore && linMemBefore.enabled === true && linMemBefore.grantStatus === 'active');

    const bilateral = await buildBilateralEvidence({
      office,
      store,
      tenantId,
      chief: johnny,
      sourceHead: grace,
      targetHead: alex,
      employeeId: lin.employeeId,
      sourceUnitId: opsDept.unitId,
      targetUnitId: delDept.unitId,
      keyPrefix: 'lin-ops-to-del',
    });
    const movedLin = await office.transferEmployeePosition(tenantId, lin.employeeId, {
      operationKey: 'move-lin-ops-to-del',
      targetPositionId: delExec.positionId,
      expectedEmployeeRevision: lin.revision,
      evidence: bilateral,
    });
    assert.equal(movedLin.evidenceKind, 'bilateral');
    assert.equal((await office.readAppRequest(tenantId, linReq.requestId)).state, 'superseded_by_transfer');
    const [linNeedsReconf] = await office.listAppRequests(tenantId, {
      employeeId: lin.employeeId,
      appId: 'memory',
      state: 'needs_reconfirmation',
    });
    assert.ok(linNeedsReconf);

    const linSuspended = store.getInstallation(lin.agentId, 'memory');
    assert.ok(linSuspended && linSuspended.incarnationId === linMemBefore.incarnationId);
    assert.equal(linSuspended.enabled, false);
    assert.equal(linSuspended.toolsEnabled, false);
    assert.equal(linSuspended.grantStatus, 'active');

    const linReconf = await office.reconfirmAppRequest(
      tenantId,
      linNeedsReconf.requestId,
      { operationKey: 'lin-reconf-1', expectedRevision: linNeedsReconf.revision, reason: 'Keep personal notes.' },
      officeBinding(tenantId, store, lin),
    );
    await office.decideAppRequest(
      tenantId,
      linReconf.requestId,
      { operationKey: 'alex-approve-lin-reconf', expectedRevision: linReconf.revision, decision: 'approve', reason: 'Re-approved in Delivery.' },
      officeBinding(tenantId, store, alex),
    );
    const linRestored = store.getInstallation(lin.agentId, 'memory');
    assert.ok(linRestored);
    assert.equal(linRestored.incarnationId, linMemBefore.incarnationId);
    assert.equal(linRestored.enabled, true);
    assert.equal(linRestored.toolsEnabled, true);
    assert.equal(linRestored.grantStatus, 'active');
  } finally {
    await scheduler.close();
    await office.close();
    store.close();
  }
}

async function runTest2Child(root) {
  const { store, office, scheduler, companies, profile } = await openHarness(root);
  try {
    const tenantId = await createBaseCompany(companies, profile.profileId, 'm2-t2');
    const opsDept = await companies.createDepartment(
      { tenantId },
      {},
      {
        operationKey: 't2-dept-ops',
        name: 'Ops',
        charterBody: 'Ops charter.',
        headName: 'Grace',
        positionName: 'Ops Head',
        positionBrief: 'Ops Head brief.',
        modelProfileId: profile.profileId,
        apps: ['office'],
      },
    );
    const delDept = await companies.createDepartment(
      { tenantId },
      {},
      {
        operationKey: 't2-dept-del',
        name: 'Delivery',
        charterBody: 'Delivery charter.',
        headName: 'Alex',
        positionName: 'Delivery Head',
        positionBrief: 'Delivery Head brief.',
        modelProfileId: profile.profileId,
        apps: ['office'],
      },
    );
    const resDept = await companies.createDepartment(
      { tenantId },
      {},
      {
        operationKey: 't2-dept-res',
        name: 'Research',
        charterBody: 'Research charter.',
        headName: 'Nina',
        positionName: 'Research Head',
        positionBrief: 'Research Head brief.',
        modelProfileId: profile.profileId,
        apps: ['office'],
      },
    );
    const opsExec = await companies.addExecutor(
      { tenantId },
      {},
      {
        operationKey: 't2-ops-worker',
        unitId: opsDept.unitId,
        name: 'Worker',
        positionName: 'Ops Exec',
        positionBrief: 'Exec brief.',
        modelProfileId: profile.profileId,
        apps: ['office'],
      },
    );
    await companies.addExecutor(
      { tenantId },
      {},
      {
        operationKey: 't2-ops-backup',
        positionId: opsExec.positionId,
        name: 'OpsBackup',
        modelProfileId: profile.profileId,
      },
    );
    const delExec = await companies.addExecutor(
      { tenantId },
      {},
      {
        operationKey: 't2-del-peer',
        unitId: delDept.unitId,
        name: 'DelSeed',
        positionName: 'Del Exec',
        positionBrief: 'Del brief.',
        modelProfileId: profile.profileId,
        apps: ['office'],
      },
    );
    const resExec = await companies.addExecutor(
      { tenantId },
      {},
      {
        operationKey: 't2-res-peer',
        unitId: resDept.unitId,
        name: 'ResSeed',
        positionName: 'Res Exec',
        positionBrief: 'Res brief.',
        modelProfileId: profile.profileId,
        apps: ['office'],
      },
    );

    const org = await office.readOrganization(tenantId);
    const johnny = org.employees.find(e => e.isCompanyHead);
    const grace = await employeeById(office, tenantId, opsDept.employeeId);
    const alex = await employeeById(office, tenantId, delDept.employeeId);
    const nina = await employeeById(office, tenantId, resDept.employeeId);
    const worker = await employeeById(office, tenantId, opsExec.employeeId);

    const req = await office.submitAppRequest(
      tenantId,
      { operationKey: 't2-worker-req', appId: 'memory', reason: 'Personal notes.' },
      officeBinding(tenantId, store, worker),
    );
    await office.decideAppRequest(
      tenantId,
      req.requestId,
      { operationKey: 't2-grace-approve', expectedRevision: req.revision, decision: 'approve', reason: 'Yes.' },
      officeBinding(tenantId, store, grace),
    );
    const mem1 = store.getInstallation(worker.agentId, 'memory');
    assert.ok(mem1 && mem1.grantStatus === 'active');

    // Transfer Worker Ops -> Delivery -> needs_reconfirmation -> suspended in Host while grantStatus stays 'active'.
    const ev1 = await buildBilateralEvidence({
      office,
      store,
      tenantId,
      chief: johnny,
      sourceHead: grace,
      targetHead: alex,
      employeeId: worker.employeeId,
      sourceUnitId: opsDept.unitId,
      targetUnitId: delDept.unitId,
      keyPrefix: 't2-ops-del',
    });
    const moved1 = await office.transferEmployeePosition(tenantId, worker.employeeId, {
      operationKey: 't2-move-1',
      targetPositionId: delExec.positionId,
      expectedEmployeeRevision: worker.revision,
      evidence: ev1,
    });
    assert.equal((await office.readAppRequest(tenantId, req.requestId)).state, 'superseded_by_transfer');
    const [needsReconf1] = await office.listAppRequests(tenantId, {
      employeeId: worker.employeeId,
      appId: 'memory',
      state: 'needs_reconfirmation',
    });
    assert.ok(needsReconf1);

    const duringReReview = store.getInstallation(worker.agentId, 'memory');
    assert.ok(duringReReview && duringReReview.enabled === false && duringReReview.toolsEnabled === false);
    assert.equal(duringReReview.grantStatus, 'active');

    // Owner Governance revoke MUST succeed (not 409) during needs_reconfirmation.
    store.setControl({
      tenantId,
      agentId: worker.agentId,
      operationKey: 't2-gov-revoke',
      expectedControlRevision: store.getAgent(worker.agentId).controlRevision,
      action: 'revoke_app_grant',
      installationId: 'memory',
      grantId: mem1.grantId,
      reason: 'Governance suspends memory grant during re-review.',
    });
    assert.equal(store.getInstallation(worker.agentId, 'memory').grantStatus, 'revoked');

    // Reconfirm + supervisor approves -> enabled=true yet grantStatus stays 'revoked'!
    const reconf1 = await office.reconfirmAppRequest(
      tenantId,
      needsReconf1.requestId,
      { operationKey: 't2-reconf-1', expectedRevision: needsReconf1.revision, reason: 'Continue personal notes in Delivery.' },
      officeBinding(tenantId, store, worker),
    );
    await office.decideAppRequest(
      tenantId,
      reconf1.requestId,
      { operationKey: 't2-alex-approve', expectedRevision: reconf1.revision, decision: 'approve', reason: 'Supervisor approves.' },
      officeBinding(tenantId, store, alex),
    );
    const afterSupervisorApprove = store.getInstallation(worker.agentId, 'memory');
    assert.ok(afterSupervisorApprove);
    assert.equal(afterSupervisorApprove.incarnationId, mem1.incarnationId);
    assert.equal(afterSupervisorApprove.enabled, true);
    assert.equal(afterSupervisorApprove.toolsEnabled, true);
    assert.equal(afterSupervisorApprove.grantStatus, 'revoked');

    // Transfer Worker Delivery -> Research and reject -> Worker loses entitlement -> Host uninstalls 'memory'.
    const ev2 = await buildBilateralEvidence({
      office,
      store,
      tenantId,
      chief: johnny,
      sourceHead: alex,
      targetHead: nina,
      employeeId: worker.employeeId,
      sourceUnitId: delDept.unitId,
      targetUnitId: resDept.unitId,
      keyPrefix: 't2-del-res',
    });
    await office.transferEmployeePosition(tenantId, worker.employeeId, {
      operationKey: 't2-move-2',
      targetPositionId: resExec.positionId,
      expectedEmployeeRevision: moved1.revision,
      evidence: ev2,
    });
    assert.equal((await office.readAppRequest(tenantId, reconf1.requestId)).state, 'superseded_by_transfer');
    const [needsReconf2] = await office.listAppRequests(tenantId, {
      employeeId: worker.employeeId,
      appId: 'memory',
      state: 'needs_reconfirmation',
    });
    assert.ok(needsReconf2);

    const reconf2 = await office.reconfirmAppRequest(
      tenantId,
      needsReconf2.requestId,
      { operationKey: 't2-reconf-2', expectedRevision: needsReconf2.revision, reason: 'Requesting keep in Research.' },
      officeBinding(tenantId, store, worker),
    );
    await office.decideAppRequest(
      tenantId,
      reconf2.requestId,
      { operationKey: 't2-nina-reject', expectedRevision: reconf2.revision, decision: 'reject', reason: 'Not needed in Research.' },
      officeBinding(tenantId, store, nina),
    );
    assert.equal(store.getInstallation(worker.agentId, 'memory'), null);

    // Position re-adds 'memory' -> new incarnation MUST still be 'revoked' until explicit restore_app_grant!
    const resPos = (await office.readOrganization(tenantId)).positions.find(p => p.positionId === resExec.positionId);
    await office.updatePositionApps(tenantId, resExec.positionId, {
      operationKey: 't2-res-add-mem',
      expectedRevision: resPos.revision,
      apps: ['office', 'memory'],
    });
    const mem2 = store.getInstallation(worker.agentId, 'memory');
    assert.ok(mem2);
    assert.notEqual(mem2.incarnationId, mem1.incarnationId);
    assert.equal(mem2.enabled, true);
    assert.equal(mem2.toolsEnabled, true);
    assert.equal(mem2.grantStatus, 'revoked');

    // Explicit Governance restore_app_grant restores 'active'.
    store.setControl({
      tenantId,
      agentId: worker.agentId,
      operationKey: 't2-gov-restore',
      expectedControlRevision: store.getAgent(worker.agentId).controlRevision,
      action: 'restore_app_grant',
      installationId: 'memory',
      grantId: mem2.grantId,
      reason: 'Governance explicitly restores memory grant.',
    });
    assert.equal(store.getInstallation(worker.agentId, 'memory').grantStatus, 'active');
  } finally {
    await scheduler.close();
    await office.close();
    store.close();
  }
}

async function runTest3Child(root) {
  const customModulePath = fileURLToPath(new URL('../../apps/office-app/dist/entry.js', import.meta.url));
  const { store, office, scheduler, companies, profile } = await openHarness(root, {
    applications: [
      {
        appDefinitionId: 'custom-probe',
        name: 'custom-probe',
        modulePath: customModulePath,
      },
    ],
  });
  try {
    const tenantId = await createBaseCompany(companies, profile.profileId, 'm2-t3');
    const opsDept = await companies.createDepartment(
      { tenantId },
      {},
      {
        operationKey: 't3-dept-ops',
        name: 'Ops',
        charterBody: 'Ops charter.',
        headName: 'Grace',
        positionName: 'Ops Head',
        positionBrief: 'Ops Head brief.',
        modelProfileId: profile.profileId,
        apps: ['office'],
      },
    );
    const aliceAdded = await companies.addExecutor(
      { tenantId },
      {},
      {
        operationKey: 't3-add-alice',
        unitId: opsDept.unitId,
        name: 'Alice',
        positionName: 'Shared Exec',
        positionBrief: 'Shared brief.',
        modelProfileId: profile.profileId,
        apps: ['office'],
      },
    );
    const bobAdded = await companies.addExecutor(
      { tenantId },
      {},
      {
        operationKey: 't3-add-bob',
        positionId: aliceAdded.positionId,
        name: 'Bob',
        modelProfileId: profile.profileId,
      },
    );

    const grace = await employeeById(office, tenantId, opsDept.employeeId);
    const alice = await employeeById(office, tenantId, aliceAdded.employeeId);
    const bob = await employeeById(office, tenantId, bobAdded.employeeId);

    // Give Alice an extra generic 'custom-probe' installation via Host store -> reconciliation must NOT uninstall it!
    const aliceAgent = store.getAgent(alice.agentId);
    store.ensureAgentBinding({
      tenantId,
      agentId: aliceAgent.agentId,
      desktopId: aliceAgent.desktopId,
      name: aliceAgent.name,
      modelProfileId: aliceAgent.modelProfileId,
      instructions: aliceAgent.instructions,
      ...(aliceAgent.personality !== undefined && { personality: aliceAgent.personality }),
      installationId: 'custom-probe',
      appDefinitionId: 'custom-probe',
    });
    assert.ok(store.getInstallation(alice.agentId, 'custom-probe'));

    // Alice obtains approved personal 'memory'; Bob does not.
    const aliceReq = await office.submitAppRequest(
      tenantId,
      { operationKey: 't3-alice-req', appId: 'memory', reason: 'Alice personal memory.' },
      officeBinding(tenantId, store, alice),
    );
    await office.decideAppRequest(
      tenantId,
      aliceReq.requestId,
      { operationKey: 't3-grace-approve', expectedRevision: aliceReq.revision, decision: 'approve', reason: 'Approved.' },
      officeBinding(tenantId, store, grace),
    );

    // Position adds 'memory' so both Alice and Bob hold it -> write Bob's memory.sqlite and bind an unreleased resourceRun.
    let sharedPos = (await office.readOrganization(tenantId)).positions.find(p => p.positionId === aliceAdded.positionId);
    await office.updatePositionApps(tenantId, sharedPos.positionId, {
      operationKey: 't3-pos-add-mem',
      expectedRevision: sharedPos.revision,
      apps: ['office', 'memory'],
    });
    const bobMem = store.getInstallation(bob.agentId, 'memory');
    assert.ok(bobMem && bobMem.enabled === true);
    const { dbPath: bobMemPath, hash: bobHash } = writeMemorySqliteFixture(root, store, bob.agentId, 'bob-shared-data');

    const resRun = store.beginResource({
      agentId: bob.agentId,
      installationId: 'memory',
      incarnationId: bobMem.incarnationId,
      grantId: bobMem.grantId,
      ownership: 'in_process_worker',
    });
    store.bindResourceInstance({ resourceRunId: resRun.resourceRunId, runtimeInstanceId: 'rt-bob-mem' });

    // Remove 'memory' from position: Alice retains approved personal 'memory'; Bob's uninstall waits on unreleased resourceRuns!
    sharedPos = (await office.readOrganization(tenantId)).positions.find(p => p.positionId === aliceAdded.positionId);
    await office.updatePositionApps(tenantId, sharedPos.positionId, {
      operationKey: 't3-pos-drop-mem',
      expectedRevision: sharedPos.revision,
      apps: ['office'],
    });

    const aliceAfter = store.getInstallation(alice.agentId, 'memory');
    assert.ok(aliceAfter && aliceAfter.enabled === true && aliceAfter.toolsEnabled === true && aliceAfter.grantStatus === 'active');
    assert.ok(store.getInstallation(alice.agentId, 'custom-probe'), 'Custom non-product app must remain untouched');

    const bobDeferred = store.getInstallation(bob.agentId, 'memory');
    assert.ok(bobDeferred, 'Unreleased resourceRun must prevent premature uninstall');
    assert.equal(bobDeferred.enabled, false);
    assert.equal(bobDeferred.toolsEnabled, false);

    assert.equal(sha256File(bobMemPath), bobHash);

    // Releasing the resource allows reconciliation to uninstall cleanly while preserving Bob's SQLite file.
    const release = {
      resourceRunId: resRun.resourceRunId,
      runtimeInstanceId: 'rt-bob-mem',
      report: { resourcesReleased: true, failures: [], unresolvedInvocations: [] },
    };
    store.recordResourceClose(release);
    await scheduler.reconcileTenantEntitlements(tenantId);
    assert.equal(store.getInstallation(bob.agentId, 'memory'), null);
    assert.equal(sha256File(bobMemPath), bobHash);
    assert.ok(store.getInstallation(alice.agentId, 'custom-probe'), 'Custom non-product app must remain untouched after full reconcile');

    const currentPosition = (await office.readOrganization(tenantId)).positions.find(p => p.positionId === sharedPos.positionId);
    await office.updatePositionApps(tenantId, currentPosition.positionId, {
      operationKey: 't3-pos-restore-mem',
      expectedRevision: currentPosition.revision,
      apps: ['office', 'memory'],
    });
    const newMemory = store.getInstallation(bob.agentId, 'memory');
    assert.ok(newMemory?.enabled);
    assert.notEqual(newMemory.incarnationId, bobMem.incarnationId);
    assert.equal(store.recordResourceClose(release).incarnationId, bobMem.incarnationId);
    await scheduler.reconcileTenantEntitlements(tenantId);
    assert.deepEqual(store.getInstallation(bob.agentId, 'memory'), newMemory);
  } finally {
    await scheduler.close();
    await office.close();
    store.close();
  }
}

async function runTest4Child(root) {
  let gatePromise = null;
  let releaseGate = null;
  let reachedGatePromise = null;
  let markReachedGate = null;
  let failSettlement = false;

  const { store, office, scheduler, companies, profile } = await openHarness(root, {
    wrapSettlement: async (event, settle) => {
      assert.equal(event.ok, true, `Expected committed narrowing operation before settlement, got ${event.code}`);
      if (gatePromise) {
        markReachedGate();
        await gatePromise;
      }
      if (failSettlement) {
        throw new Error('Synthetic settlement failure');
      }
      await settle();
    },
  });

  try {
    const tenantId = await createBaseCompany(companies, profile.profileId, 'm2-t4');
    const delDept = await companies.createDepartment(
      { tenantId },
      {},
      {
        operationKey: 't4-dept-del',
        name: 'Delivery',
        charterBody: 'Delivery charter.',
        headName: 'Alex',
        positionName: 'Delivery Head',
        positionBrief: 'Delivery Head brief.',
        modelProfileId: profile.profileId,
        apps: ['office'],
      },
    );
    const delExec = await companies.addExecutor(
      { tenantId },
      {},
      {
        operationKey: 't4-del-exec',
        unitId: delDept.unitId,
        name: 'DelPeer',
        positionName: 'Delivery Exec',
        positionBrief: 'Exec.',
        modelProfileId: profile.profileId,
        apps: ['office'],
      },
    );

    // No model runs in this reconciliation test. Consume the new department notification before starting the scheduler.
    const publications = await office.listPendingAttentions();
    assert.equal(publications.length, 1);
    await office.acknowledgeAttention(publications[0].requestId);
    const t4Org0 = await office.readOrganization(tenantId);
    const t4Tom0 = t4Org0.employees.find(e => e.name === 'Tom');
    assert.ok(t4Tom0);
    await companies.addExecutor(
      { tenantId },
      {},
      {
        operationKey: 't4-tom-backup',
        positionId: t4Tom0.positionId,
        name: 'Jerry',
        modelProfileId: profile.profileId,
      },
    );

    const org = await office.readOrganization(tenantId);
    const johnny = org.employees.find(e => e.isCompanyHead);
    const tom = org.employees.find(e => e.name === 'Tom');
    const alex = await employeeById(office, tenantId, delDept.employeeId);
    const rapidUnit = org.orgUnits.find(u => u.systemRole === 'rapid_response');

    // Give Tom approved personal 'memory' under Johnny so transfer triggers privilege narrowing.
    const tomReq = await office.submitAppRequest(
      tenantId,
      { operationKey: 't4-tom-req', appId: 'memory', reason: 'Tom notes.' },
      officeBinding(tenantId, store, tom),
    );
    await office.decideAppRequest(
      tenantId,
      tomReq.requestId,
      { operationKey: 't4-johnny-approve', expectedRevision: tomReq.revision, decision: 'approve', reason: 'Yes.' },
      officeBinding(tenantId, store, johnny),
    );

    const tomGuidance = await office.readTrustedGuidance(officeBinding(tenantId, store, tom));
    const chiefGuidance = await office.readTrustedGuidance(officeBinding(tenantId, store, johnny));
    assert.equal(tomGuidance.hasCurrentAccess(), true);
    assert.equal(chiefGuidance.hasCurrentAccess(), true);

    const lcaTask = await acceptTransferTask({
      office,
      store,
      tenantId,
      reviewer: johnny,
      assignee: alex,
      links: [
        { entity_type: 'employee', id: tom.employeeId },
        { entity_type: 'org_unit', id: rapidUnit.unitId },
        { entity_type: 'org_unit', id: delDept.unitId },
      ],
      keyPrefix: 't4-lca',
    });

    // Pause during settlement: Tom is gated/paused; Chief stays completely unblocked!
    gatePromise = new Promise(resolve => { releaseGate = resolve; });
    reachedGatePromise = new Promise(resolve => { markReachedGate = resolve; });
    failSettlement = true;

    const transferring = office.transferEmployeePosition(tenantId, tom.employeeId, {
      operationKey: 't4-move-tom',
      targetPositionId: delExec.positionId,
      expectedEmployeeRevision: tom.revision,
      evidence: {
        kind: 'lca_decision',
        decisionTaskId: lcaTask.taskId,
        expectedDecisionTaskRevision: lcaTask.revision,
        reason: 'Transfer Tom while testing concurrent narrowing.',
      },
    });
    await reachedGatePromise;

    assert.equal(office.hasPendingRestriction({ tenantId, employeeId: tom.employeeId }), true);
    assert.equal(scheduler.isChangingPosition(tom.agentId), true);
    assert.equal(scheduler.modelCutoverQuiescent(tom.agentId), false);
    assert.equal(scheduler.activity(tom).blockingReason, 'revocation_converging');
    assert.equal(tomGuidance.hasCurrentAccess(), false);
    assert.equal(tomGuidance.isCurrent(), false);

    assert.equal(office.hasPendingRestriction({ tenantId, employeeId: johnny.employeeId }), false);
    assert.equal(scheduler.isChangingPosition(johnny.agentId), false);
    assert.equal(scheduler.modelCutoverQuiescent(johnny.agentId), true);
    assert.equal(scheduler.activity(johnny).blockingReason, 'none');
    assert.equal(chiefGuidance.hasCurrentAccess(), true);
    assert.equal(chiefGuidance.isCurrent(), true);

    // Fail settlement -> fails closed with HOST_RESTRICTION_UNVERIFIED; Tom remains restricted, Chief remains unblocked.
    releaseGate();
    await assert.rejects(transferring, { code: 'HOST_RESTRICTION_UNVERIFIED' });
    assert.equal((await employeeById(office, tenantId, tom.employeeId)).unitId, delDept.unitId);

    assert.equal(office.hasPendingRestriction({ tenantId, employeeId: tom.employeeId }), true);
    assert.equal(scheduler.isChangingPosition(tom.agentId), true);
    assert.equal(scheduler.modelCutoverQuiescent(tom.agentId), false);
    assert.equal(scheduler.activity(tom).blockingReason, 'revocation_converging');
    assert.equal(tomGuidance.hasCurrentAccess(), false);

    assert.equal(scheduler.isChangingPosition(johnny.agentId), false);
    assert.equal(scheduler.modelCutoverQuiescent(johnny.agentId), true);
    assert.equal(scheduler.activity(johnny).blockingReason, 'none');
    assert.equal(chiefGuidance.hasCurrentAccess(), true);
    assert.equal(chiefGuidance.isCurrent(), true);
  } finally {
    await scheduler.close();
    await office.close();
    store.close();
  }
}

async function runTest5SetupChild(root) {
  const { store, office, scheduler, companies, profile } = await openHarness(root);
  try {
    const tenantId = await createBaseCompany(companies, profile.profileId, 'm2-t5');
    const org = await office.readOrganization(tenantId);
    const johnny = org.employees.find(e => e.isCompanyHead);
    const sofia = org.employees.find(e => e.name === 'Sofia');
    const tom = org.employees.find(e => e.name === 'Tom');

    const headPos = org.positions.find(p => p.positionId === johnny.positionId);
    await office.updatePositionApps(tenantId, headPos.positionId, {
      operationKey: 't5-head-add-mem',
      expectedRevision: headPos.revision,
      apps: ['office', 'memory'],
    });
    const johnnyMem = store.getInstallation(johnny.agentId, 'memory');
    assert.ok(johnnyMem && johnnyMem.enabled === true);
    const { dbPath: johnnyMemPath, hash: johnnyHash } = writeMemorySqliteFixture(root, store, johnny.agentId, 'johnny-persisted-v1');

    const tomReq = await office.submitAppRequest(
      tenantId,
      { operationKey: 't5-tom-req', appId: 'memory', reason: 'Tom memory.' },
      officeBinding(tenantId, store, tom),
    );
    await office.decideAppRequest(
      tenantId,
      tomReq.requestId,
      { operationKey: 't5-johnny-approve-tom', expectedRevision: tomReq.revision, decision: 'approve', reason: 'Yes.' },
      officeBinding(tenantId, store, johnny),
    );
    const tomMem = store.getInstallation(tom.agentId, 'memory');
    assert.ok(tomMem);
    store.setControl({
      tenantId,
      agentId: tom.agentId,
      operationKey: 't5-gov-revoke-tom',
      expectedControlRevision: store.getAgent(tom.agentId).controlRevision,
      action: 'revoke_app_grant',
      installationId: 'memory',
      grantId: tomMem.grantId,
      reason: 'Keep Tom memory revoked across restart.',
    });
    assert.equal(store.getInstallation(tom.agentId, 'memory').grantStatus, 'revoked');

    writeFileSync(
      join(root, '..', 't5-state.json'),
      JSON.stringify({
        tenantId,
        spaceId: store.spaceId,
        hostEpoch: store.hostEpoch,
        launchId: store.launchId,
        johnnyAgentId: johnny.agentId,
        johnnyMemPath,
        johnnyHash,
        sofiaId: sofia.employeeId,
        sofiaAgentId: sofia.agentId,
        tomAgentId: tom.agentId,
      }),
    );
  } finally {
    await scheduler.close();
    await office.close();
    store.close();
  }
}

async function runTest5RestartChild(root) {
  const saved = JSON.parse(readFileSync(join(root, '..', 't5-state.json'), 'utf8'));
  const { store, office, scheduler } = await openHarness(root);
  try {
    // Before start(): Host still shows Sofia missing 'memory' and Johnny having 'memory'.
    assert.equal(store.getInstallation(saved.sofiaAgentId, 'memory'), null);
    assert.ok(store.getInstallation(saved.johnnyAgentId, 'memory'));

    await scheduler.start();

    // After start(): Sofia has active 'memory', Johnny's 'memory' is uninstalled (file preserved), Tom stays 'revoked'.
    const sofiaMem = store.getInstallation(saved.sofiaAgentId, 'memory');
    assert.ok(sofiaMem && sofiaMem.enabled === true && sofiaMem.toolsEnabled === true && sofiaMem.grantStatus === 'active');
    assert.equal(store.getInstallation(saved.johnnyAgentId, 'memory'), null);
    assert.equal(sha256File(saved.johnnyMemPath), saved.johnnyHash);
    assert.deepEqual(readMemorySqliteMarkers(saved.johnnyMemPath), ['johnny-persisted-v1']);
    const tomMemAfter = store.getInstallation(saved.tomAgentId, 'memory');
    assert.ok(tomMemAfter && tomMemAfter.grantStatus === 'revoked');
  } finally {
    await scheduler.close();
    await office.close();
    store.close();
  }
}

async function runExpansionRetryChild(root) {
  let targetAgentId, failures = 0;
  const { store, office, scheduler, companies, profile } = await openHarness(root, {
    wrapReconcile(input, reconcile) {
      if (input.agentId === targetAgentId && input.entitledAppIds.includes('memory') && failures === 0) {
        assert.equal(store.getInstallation(targetAgentId, 'memory'), null);
        failures++;
        throw new Error('Temporary Host write failure after approval committed.');
      }
      return reconcile();
    },
  });
  try {
    const tenantId = await createBaseCompany(companies, profile.profileId, 'expansion-retry');
    const { employees } = await office.readOrganization(tenantId);
    const approver = employees.find(row => row.isCompanyHead);
    const applicant = employees.find(row => row.name === 'Tom');
    targetAgentId = applicant.agentId;
    await scheduler.start();
    const request = await office.submitAppRequest(tenantId, {
      operationKey: 'apply-for-memory', appId: 'memory', reason: 'Keep individual quality notes.',
    }, officeBinding(tenantId, store, applicant));
    const intent = { operationKey: 'approve-memory', expectedRevision: request.revision, decision: 'approve' };
    const binding = officeBinding(tenantId, store, approver);
    const approved = await office.decideAppRequest(tenantId, request.requestId, intent, binding);
    assert.equal(approved.state, 'approved');
    assert.equal(failures, 1);
    const deadline = Date.now() + 4000;
    while (!store.getInstallation(targetAgentId, 'memory') && Date.now() < deadline) await delay(50);
    const memory = store.getInstallation(targetAgentId, 'memory');
    assert.ok(memory?.enabled && memory.grantStatus === 'active', 'The approval must converge on its own during the same Host lifetime.');
    const historical = await office.decideAppRequest(tenantId, request.requestId, intent, binding);
    assert.deepEqual(historical, approved);
    assert.equal(store.getInstallation(targetAgentId, 'memory').incarnationId, memory.incarnationId);
  } finally {
    await scheduler.close();
    await office.close();
    store.close();
  }
}

if (process.argv[2] === childMode) {
  try {
    const root = process.argv[3];
    const phase = process.argv[4];
    if (phase === 'test1') await runTest1Child(root);
    else if (phase === 'test2') await runTest2Child(root);
    else if (phase === 'test3') await runTest3Child(root);
    else if (phase === 'test4') await runTest4Child(root);
    else if (phase === 'test5-setup') await runTest5SetupChild(root);
    else if (phase === 'test5-restart') await runTest5RestartChild(root);
    else if (phase === 'expansion-retry') await runExpansionRetryChild(root);
    else throw new Error('Unknown child phase: ' + phase);
  } finally {
    process.disconnect();
  }
} else {
  async function withHostSpace(prefix, fn) {
    const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
    const root = join(dir, 'space');
    let activeRun;
    const runChild = async phase => {
      activeRun = startHostProcess({
        root,
        entry,
        args: [childMode, root, phase],
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      });
      let diagnostics = '';
      activeRun.child.stderr.on('data', chunk => {
        diagnostics = (diagnostics + chunk).slice(-8000);
      });
      const exit = await activeRun.exited;
      activeRun = undefined;
      assert.equal(exit.code, 0, `${phase}: ${diagnostics}`);
    };
    try {
      provisionHostSpace(root);
      await fn({ dir, root, runChild });
    } finally {
      if (activeRun && activeRun.child.exitCode === null && activeRun.child.signalCode === null) {
        activeRun.child.kill('SIGKILL');
        await activeRun.exited;
      }
      await rm(dir, { recursive: true, force: true });
    }
  }

  test('Test 1 (A3/T6): full personal app lifecycle, suspend vs safe uninstall preserving byte-identical memory.sqlite, re-approve and re-review approval', { timeout: 30000 }, async () => {
    await withHostSpace('aotui-m2-t1-', async ({ runChild }) => {
      await runChild('test1');
    });
  });

  test('Test 2 (A3 / f64babb0): Governance revoke during re-review succeeds and persists across uninstall and position re-equip until restore_app_grant', { timeout: 30000 }, async () => {
    await withHostSpace('aotui-m2-t2-', async ({ runChild }) => {
      await runChild('test2');
    });
  });

  test('Test 3 (A3 / e374b711): unreleased resourceRuns blocks uninstall, overlapping personal+position apps & custom applications stay untouched', { timeout: 30000 }, async () => {
    await withHostSpace('aotui-m2-t3-', async ({ runChild }) => {
      await runChild('test3');
    });
  });

  test('Test 4 (A3 / 3b682169): concurrent narrowing hold & fail-closed HOST_RESTRICTION_UNVERIFIED remain scoped to narrowing employee', { timeout: 30000 }, async () => {
    await withHostSpace('aotui-m2-t4-', async ({ runChild }) => {
      await runChild('test4');
    });
  });

  test('Test 5 (A3): scheduler.start() offline startup reconciliation installs Sofia, uninstalls Johnny preserving data, and keeps Tom revoked', { timeout: 30000 }, async () => {
    await withHostSpace('aotui-m2-t5-', async ({ root, runChild }) => {
      await runChild('test5-setup');

      // Mutate Office offline while no Host process holds the space:
      // Approve Sofia's 'memory' and drop 'memory' from Johnny's head position.
      const saved = JSON.parse(readFileSync(join(root, '..', 't5-state.json'), 'utf8'));
      const offlineOffice = await openOfficeService({
        dbPath: join(root, 'office.sqlite'),
        spaceId: saved.spaceId,
        hostEpoch: saved.hostEpoch,
        launchId: saved.launchId,
        requestableAppIds: ['memory'],
      });
      try {
        const org = await offlineOffice.readOrganization(saved.tenantId);
        const johnny = org.employees.find(e => e.isCompanyHead);
        const sofia = org.employees.find(e => e.employeeId === saved.sofiaId);
        const officeDb = new DatabaseSync(join(root, 'office.sqlite'));
        let johnnyBind;
        let sofiaBind;
        try {
          const jRow = officeDb.prepare('SELECT incarnation_id, grant_id FROM installations WHERE tenant_id=? AND employee_id=?').get(saved.tenantId, johnny.employeeId);
          const sRow = officeDb.prepare('SELECT incarnation_id, grant_id FROM installations WHERE tenant_id=? AND employee_id=?').get(saved.tenantId, sofia.employeeId);
          johnnyBind = { tenantId: saved.tenantId, employeeId: johnny.employeeId, agentId: johnny.agentId, installationId: 'office', incarnationId: jRow.incarnation_id, grantId: jRow.grant_id };
          sofiaBind = { tenantId: saved.tenantId, employeeId: sofia.employeeId, agentId: sofia.agentId, installationId: 'office', incarnationId: sRow.incarnation_id, grantId: sRow.grant_id };
        } finally {
          officeDb.close();
        }
        const sofiaReq = await offlineOffice.submitAppRequest(
          saved.tenantId,
          { operationKey: 't5-sofia-req', appId: 'memory', reason: 'Sofia offline approval.' },
          sofiaBind,
        );
        await offlineOffice.decideAppRequest(
          saved.tenantId,
          sofiaReq.requestId,
          { operationKey: 't5-johnny-approve-sofia', expectedRevision: sofiaReq.revision, decision: 'approve', reason: 'Yes.' },
          johnnyBind,
        );
        const headPos = org.positions.find(p => p.positionId === johnny.positionId);
        await offlineOffice.updatePositionApps(saved.tenantId, headPos.positionId, {
          operationKey: 't5-head-drop-mem',
          expectedRevision: headPos.revision,
          apps: ['office'],
        });
      } finally {
        await offlineOffice.close();
      }

      await runChild('test5-restart');
    });
  });

  test('a committed personal app approval converges after a temporary Host write failure', { timeout: 10000 }, async () => {
    await withHostSpace('aotui-m2-expand-retry-', async ({ runChild }) => {
      await runChild('expansion-retry');
    });
  });
}
