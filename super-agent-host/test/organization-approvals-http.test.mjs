import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { openOfficeService } from '@aotui/office-app/service';
import { listenHumanApi } from '../src/human-api/http.mjs';
import { createHumanService } from '../src/human-api/service.mjs';

const tenantId = 'test-company';
const employee = id => ({ employeeId: id, agentId: 'agent-' + id, name: id, profile: '' });

async function provision(office) {
  await office.provisionTenant({
    operationKey: 'company',
    tenant: { tenantId, name: 'Approvals company', overview: 'Synthetic checks.' },
    units: { root: { unitId: 'company' }, orgDesign: { unitId: 'design' }, rapidResponse: { unitId: 'rapid' } },
    roleKinds: { chiefRouter: { roleKindId: 'chief-role' }, departmentRouter: { roleKindId: 'design-role' }, executor: { roleKindId: 'executor-role' } },
    positions: { companyHead: { positionId: 'chief-position', apps: ['office'] }, orgDesignHead: { positionId: 'design-position' },
      generalExecutor: { positionId: 'executor-position' } },
    employees: { companyHead: employee('chief'), orgDesignHead: employee('designer'), generalExecutor: employee('executor') },
  });
  const submit = async id => {
    const binding = { tenantId, employeeId: id, agentId: 'agent-' + id, installationId: 'office', incarnationId: 'instance-' + id, grantId: 'grant-' + id };
    await office.configureInstallation(binding);
    return office.submitAppRequest(tenantId, { operationKey: 'memory-' + id, appId: 'memory', reason: 'Keep my authorized work notes.' }, binding);
  };
  return { chief: await submit('chief'), executor: await submit('executor') };
}

test('opening a v21 space drops old position skill assignments and preserves position apps and approvals', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'aotui-retire-position-skills-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'office.sqlite');
  const open = hostEpoch => openOfficeService({ dbPath, spaceId: 'space', hostEpoch, launchId: 'launch-' + hostEpoch,
    onPrivilegeNarrowingStart() {}, onPrivilegeNarrowingSettled() {}, onEntitlementChanged() {} });
  let office = await open(1);
  let before, requests;
  try {
    requests = await provision(office);
    before = (await office.readOrganization(tenantId)).positions;
  } finally { await office.close(); }
  const legacy = new DatabaseSync(dbPath);
  try {
    assert.equal(legacy.prepare("SELECT 1 FROM sqlite_schema WHERE name='position_skills'").get(), undefined);
    legacy.exec(`CREATE TABLE position_skills (
      tenant_id TEXT NOT NULL, position_id TEXT NOT NULL, skill_id TEXT NOT NULL, added_by TEXT NOT NULL, added_at INTEGER NOT NULL,
      PRIMARY KEY (tenant_id,position_id,skill_id), FOREIGN KEY(tenant_id,position_id) REFERENCES positions(tenant_id,position_id)
    ) STRICT;`);
    legacy.prepare("INSERT INTO position_skills VALUES(?, 'executor-position','retired-skill','owner',1)").run(tenantId);
  } finally { legacy.close(); }
  for (const epoch of [2,3]) {
    office = await open(epoch);
    try {
      assert.equal(office.updatePositionSkills, undefined);
      assert.deepEqual((await office.readOrganization(tenantId)).positions, before);
      assert.equal((await office.readAppRequest(tenantId, requests.chief.requestId)).state, requests.chief.state);
    } finally { await office.close(); }
  }
  const db = new DatabaseSync(dbPath, {readOnly:true});
  try {
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='position_skills'").get(), undefined);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});

test('the local Owner can decide the company head app request and can audit a subordinate request', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aotui-owner-app-approvals-'));
  let office, listener;
  try {
    office = await openOfficeService({ dbPath: join(directory, 'office.sqlite'), spaceId: 'space', hostEpoch: 1, launchId: 'launch',
      onPrivilegeNarrowingStart() {}, onPrivilegeNarrowingSettled() {}, onEntitlementChanged() {} });
    const { chief, executor } = await provision(office);
    const store = { listProvisionings: () => [{ allocation: { tenantId }, status: 'ready' }] };
    const events = { invalidate() {}, close() {} };
    const scheduler = { wake() {} };
    listener = await listenHumanApi({ api: createHumanService({ store, office, events, scheduler }), events });
    async function request(path, { body, status = 200, credential = listener.token, company = tenantId } = {}) {
      const response = await fetch(`${listener.apiUrl}/tenants/${company}/organization/app-requests${path}`, {
        method: body ? 'POST' : 'GET', headers: { 'x-aotui-local-token': credential, 'content-type': 'application/json' },
        ...(body && { body: JSON.stringify(body) }),
      });
      const result = await response.json();
      assert.equal(response.status, status, JSON.stringify(result));
      return result;
    }
    const listed = await request('?employeeId=executor&state=pending_approval');
    assert.deepEqual(listed.map(row => [row.requestId, row.currentApproverKind, row.currentApproverEmployeeId]), [[executor.requestId, 'employee', 'chief']]);
    assert.equal((await request('', { status: 403, credential: 'invalid' })).error.code, 'FORBIDDEN');
    assert.equal((await request('', { status: 404, company: 'another-company' })).error.code, 'NOT_FOUND');
    const body = { operationKey: 'owner-decision', expectedRevision: 1, decision: 'approve' };
    assert.equal((await request(`/${executor.requestId}/decision`, { body, status: 403 })).error.code, 'FORBIDDEN');
    assert.equal((await office.readAppRequest(tenantId, executor.requestId)).state, 'pending_approval');
    const target = `/${chief.requestId}/decision`;
    assert.equal((await request(target, { body: { ...body, employeeId: 'executor' }, status: 400 })).error.code, 'VALIDATION_ERROR');
    const decision = await request(target, { body });
    assert.equal(decision.state, 'approved');
    assert.equal(decision.decidedByKind, 'human');
    assert.deepEqual(await request(target, { body }), decision);
    assert.equal((await request(target, { body: { ...body, decision: 'reject', reason: 'Changed intent' }, status: 409 })).error.code, 'IDEMPOTENCY_CONFLICT');
  } finally {
    try {
      await listener?.close();
    } finally {
      try { await office?.close(); }
      finally { await rm(directory, { recursive: true, force: true }); }
    }
  }
});

test('a verified original Office receipt clears its unconfirmed restriction without clearing a different intent', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aotui-retry-organization-restriction-'));
  let office;
  let failOnce = true;
  try {
    office = await openOfficeService({ dbPath: join(directory, 'office.sqlite'), spaceId: 'space', hostEpoch: 1, launchId: 'launch',
      onPrivilegeNarrowingStart() {},
      onPrivilegeNarrowingSettled({ ok }) {
        if (ok && failOnce) {
          failOnce = false;
          throw new Error('Unconfirmed Host reconciliation.');
        }
      },
      onEntitlementChanged() {},
    });
    await provision(office);
    const positionId = 'executor-position';
    const original = { operationKey: 'original-app-change', expectedRevision: 1, apps: ['memory', 'office'] };
    await assert.rejects(office.updatePositionApps(tenantId, positionId, original), { code: 'HOST_RESTRICTION_UNVERIFIED' });
    assert.equal(office.hasPendingRestriction({ tenantId }), true);
    await assert.rejects(office.updatePositionApps(tenantId, positionId, { ...original, apps: ['office'] }),
      { code: 'OPERATION_KEY_CONFLICT' });
    assert.equal(office.hasPendingRestriction({ tenantId }), true);
    await office.updatePositionApps(tenantId, positionId, { operationKey: 'second-app-change', expectedRevision: 2, apps: ['office'] });
    assert.equal(office.hasPendingRestriction({ tenantId }), true);
    const receipt = await office.updatePositionApps(tenantId, positionId, original);
    assert.deepEqual(receipt, { positionId, unitId: 'rapid', apps: ['memory', 'office'], revision: 2 });
    assert.equal(office.hasPendingRestriction({ tenantId }), false);
    assert.deepEqual((await office.readOrganization(tenantId)).positions.find(row => row.positionId === positionId).apps, ['office']);
  } finally {
    try { await office?.close(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  }
});

test('a concurrent verified replay settles the same restriction while the first Host reconciliation is still pending', { timeout: 10000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aotui-concurrent-organization-restriction-'));
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let office, first, settleCount = 0;
  try {
    office = await openOfficeService({ dbPath: join(directory, 'office.sqlite'), spaceId: 'space', hostEpoch: 1, launchId: 'launch',
      onPrivilegeNarrowingStart() {},
      async onPrivilegeNarrowingSettled({ ok }) {
        if (ok && ++settleCount === 1) {
          entered.resolve();
          await release.promise;
          throw new Error('The first Host reconciliation failed.');
        }
      },
      onEntitlementChanged() {},
    });
    await provision(office);
    const intent = { operationKey: 'concurrent-retry', expectedRevision: 1, apps: ['memory', 'office'] };
    first = office.updatePositionApps(tenantId, 'executor-position', intent);
    first.catch(() => {});
    await entered.promise;
    assert.equal(office.hasPendingRestriction({ tenantId }), true);
    const verified = await office.updatePositionApps(tenantId, 'executor-position', intent);
    assert.equal(office.hasPendingRestriction({ tenantId }), false);
    assert.deepEqual(await first, verified);
    release.resolve();
    await office.readOrganization(tenantId);
    assert.equal(office.hasPendingRestriction({ tenantId }), false);
  } finally {
    release.resolve();
    await first?.catch(() => {});
    try { await office?.close(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  }
});
