import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { OfficeWorkerBinding, OfficeWorkerLaunch, PrivilegeNarrowingScope, PrivilegeNarrowingSettledEvent, ProvisionTenantInput } from '../dist/contracts.js';
import { OfficeError, openOfficeService, type OfficeService } from '../dist/service/index.js';
import { privateMentions } from '../dist/service/channels.js';
import { OfficeDb, STAFFING_HOLD_PRINCIPAL } from '../dist/service/database.js';
import {
  addEmployeeToPosition,
  addPositionWithStaff,
  assertOrgInvariants,
  canDelegateChildTask,
  canDelegateRootTask,
  getOrganization,
  holdStaffingRegistration,
  listChildDelegationCandidates,
  listRootDelegationCandidates,
  provisionTenant,
  publishStaffingRegistration,
  readStaffingRegistration,
  updatePositionApps,
} from '../dist/service/organization.js';
import { officeSnapshot, privateMentionHome } from '../dist/service/projections.js';
import { initiateUnitHandoff, readUnitHandoff } from '../dist/service/router-handoff.js';
import { createTask, updateTask } from '../dist/service/tasks.js';
import { acknowledgeProjection, bindWorkerInstance, prepareWorker, readWorkerPublication, registerWorker } from '../dist/service/workers.js';

const temps: string[] = [];

function makeTempDir(prefix = 'office-staffing-recovery-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

const tenantId = 'company';
const spaceId = 'space';

function seedCompany(): ProvisionTenantInput {
  return {
    operationKey: 'prov-recovery',
    tenant: { tenantId, name: 'Recovery Co', overview: 'Autonomous staffing recovery tests', timezone: 'Asia/Shanghai' },
    units: {
      root: { unitId: 'root' },
      orgDesign: { unitId: 'od' },
      rapidResponse: { unitId: 'rr' },
    },
    roleKinds: {
      chiefRouter: { roleKindId: 'rk-chief' },
      departmentRouter: { roleKindId: 'rk-dept' },
      executor: { roleKindId: 'rk-exec' },
    },
    positions: {
      companyHead: { positionId: 'pos-head' },
      orgDesignHead: { positionId: 'pos-od' },
      generalExecutor: { positionId: 'pos-exec' },
    },
    employees: {
      companyHead: { employeeId: 'chief', agentId: 'chief', name: 'Chief', profile: '' },
      orgDesignHead: { employeeId: 'sofia', agentId: 'sofia', name: 'Sofia', profile: '' },
      generalExecutor: { employeeId: 'tom', agentId: 'tom', name: 'Tom', profile: '' },
    },
  };
}

function binding(employeeId: string, tag = '1', agentId = employeeId): OfficeWorkerBinding {
  return {
    tenantId,
    employeeId,
    agentId,
    installationId: 'office',
    incarnationId: `inc-${employeeId}-${tag}`,
    grantId: `grant-${employeeId}-${tag}`,
  };
}

function workerCall<Result = unknown>(config: OfficeWorkerLaunch['config'], method: string, args: unknown[] = []) {
  return fetch(config.office.endpoint, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + config.office.credential, 'content-type': 'application/json' },
    body: JSON.stringify({ method, args }),
  }).then(response => response.json() as Promise<{ ok: boolean; result?: Result; code?: string; message?: string }>);
}

async function launchWorker(office: OfficeService, empBinding: OfficeWorkerBinding, runtimeInstanceId = 'runtime-' + empBinding.employeeId) {
  const launch = await office.prepareWorker(empBinding);
  await office.bindWorkerInstance(launch.bindingId, runtimeInstanceId);
  const reg = await workerCall<{ registrationId: string; leaseMs: number; lastAttemptNo: number }>(launch.config, 'register');
  expect(reg.ok).toBe(true);
  const registrationId = reg.result!.registrationId;
  return {
    launch,
    runtimeInstanceId,
    registrationId,
    call: <T>(method: string, ...args: unknown[]) => workerCall<T>(launch.config, method, [registrationId, ...args]),
  };
}

describe('H05 post-Office staffing crash recovery', () => {
  it('supports same-transaction deferAvailability on both staffing mutations while preserving invariants and legacy fingerprints', () => {
    const dir = makeTempDir();
    const db = new OfficeDb(join(dir, 'office.sqlite'));
    try {
      db.write(() => {
        provisionTenant(db, spaceId, seedCompany());
        for (const empId of ['chief', 'sofia', 'tom']) {
          db.configureInstallation(binding(empId));
        }

        const bNewExec = binding('emp-rr', '1', 'agent-rr');
        addEmployeeToPosition(db, tenantId, spaceId, 'employee:chief', {
          operationKey: 'op-add-emp-rr',
          positionId: 'pos-exec',
          employee: { employeeId: 'emp-rr', agentId: 'agent-rr', name: 'New Rapid', profile: '' },
          binding: bNewExec,
          deferAvailability: true,
        });

        const bOdExec = binding('emp-od', '1', 'agent-od');
        addPositionWithStaff(db, tenantId, spaceId, 'employee:chief', {
          operationKey: 'op-add-pos-od',
          unitId: 'od',
          positionId: 'pos-od-exec',
          name: 'OD Analyst',
          brief: 'Analyze organization data.',
          apps: ['office'],
          employee: { employeeId: 'emp-od', agentId: 'agent-od', name: 'New OD Analyst', profile: '' },
          binding: bOdExec,
          deferAvailability: true,
        });

        // Legacy call without deferAvailability remains immediately available and idempotent.
        addEmployeeToPosition(db, tenantId, spaceId, 'employee:chief', {
          operationKey: 'op-legacy-immediate',
          positionId: 'pos-exec',
          employee: { employeeId: 'emp-imm', agentId: 'agent-imm', name: 'Immediate Hire', profile: '' },
          binding: binding('emp-imm', '1', 'agent-imm'),
        });
      });

      const chief = db.employee(tenantId, 'chief');
      const sofia = db.employee(tenantId, 'sofia');
      expect(getOrganization(db, tenantId).employees.map(e => e.employeeId)).toEqual(
        expect.arrayContaining(['emp-rr', 'emp-od', 'emp-imm']),
      );
      expect(() => assertOrgInvariants(db, tenantId)).not.toThrow();

      // Held employees are excluded from delegation, installation business reads, and enqueue.
      expect(listRootDelegationCandidates(db, chief).map(c => c.employeeId)).not.toContain('emp-rr');
      expect(listRootDelegationCandidates(db, chief).map(c => c.employeeId)).toContain('emp-imm');
      expect(canDelegateRootTask(db, chief, 'emp-rr')).toBe(false);
      expect(listChildDelegationCandidates(db, sofia).map(c => c.employeeId)).not.toContain('emp-od');
      expect(canDelegateChildTask(db, sofia, 'emp-od', true)).toBe(false);
      expect(db.installation(tenantId, 'emp-rr')).toBeUndefined();
      expect(db.physicalInstallation(tenantId, 'emp-rr')?.grant_id).toBe('grant-emp-rr-1');
      expect(db.installation(tenantId, 'emp-od')).toBeUndefined();
      expect(() => db.write(() => db.enqueue(tenantId, 'emp-rr', 'task', 'task-1'))).toThrowError(OfficeError);
      expect(() => prepareWorker(db, { dbPath: '', spaceId, launchId: 'l1', hostEpoch: 1 }, binding('emp-rr', '1', 'agent-rr'))).toThrowError(
        OfficeError,
      );

      const regOd = readStaffingRegistration(db, tenantId, spaceId, {
        operationKey: 'op-add-pos-od',
        callerEmployeeId: 'chief',
        employeeId: 'emp-od',
        agentId: 'agent-od',
      });
      expect(regOd).toEqual({
        registered: true,
        held: true,
        published: false,
        receipt: { unitId: 'od', positionId: 'pos-od-exec', employeeId: 'emp-od', agentId: 'agent-od' },
        employee: {
          employeeId: 'emp-od',
          agentId: 'agent-od',
          active: true,
          positionId: 'pos-od-exec',
          unitId: 'od',
          approvedApps: ['office'],
        },
        installation: {
          installationId: 'office',
          incarnationId: 'inc-emp-od-1',
          grantId: 'grant-emp-od-1',
          revoked: false,
        },
      });

      const regLegacy = readStaffingRegistration(db, tenantId, spaceId, {
        operationKey: 'op-legacy-immediate',
        callerEmployeeId: 'chief',
        employeeId: 'emp-imm',
        agentId: 'agent-imm',
      });
      expect(regLegacy.registered).toBe(true);
      expect(regLegacy.held).toBe(false);
      expect(regLegacy.published).toBe(false);

      // Legacy receipt with omitted vs explicit deferAvailability: false preserves identical fingerprint.
      const replayLegacy = db.write(() =>
        addEmployeeToPosition(db, tenantId, spaceId, 'employee:chief', {
          operationKey: 'op-legacy-immediate',
          positionId: 'pos-exec',
          employee: { employeeId: 'emp-imm', agentId: 'agent-imm', name: 'Immediate Hire', profile: '' },
          binding: binding('emp-imm', '1', 'agent-imm'),
          deferAvailability: false,
        }),
      );
      expect(replayLegacy.employeeId).toBe('emp-imm');
      expect(() =>
        db.write(() =>
          addEmployeeToPosition(db, tenantId, spaceId, 'employee:chief', {
            operationKey: 'op-legacy-immediate',
            positionId: 'pos-exec',
            employee: { employeeId: 'emp-imm', agentId: 'agent-imm', name: 'Immediate Hire', profile: '' },
            binding: binding('emp-imm', '1', 'agent-imm'),
            deferAvailability: true,
          }),
        ),
      ).toThrowError(OfficeError);

      // Publishing an unheld legacy registration rejects with CONFLICT; must hold first.
      expect(() =>
        db.write(() =>
          publishStaffingRegistration(db, tenantId, spaceId, {
            operationKey: 'op-legacy-immediate',
            callerEmployeeId: 'chief',
            employeeId: 'emp-imm',
            agentId: 'agent-imm',
            binding: binding('emp-imm', '1', 'agent-imm'),
            unitId: 'rr',
            positionId: 'pos-exec',
            approvedApps: ['office'],
          }),
        ),
      ).toThrowError(OfficeError);
      db.write(() =>
        holdStaffingRegistration(db, tenantId, spaceId, {
          operationKey: 'op-legacy-immediate',
          callerEmployeeId: 'chief',
          employeeId: 'emp-imm',
          agentId: 'agent-imm',
        }),
      );
      const publishedImm = db.write(() =>
        publishStaffingRegistration(db, tenantId, spaceId, {
          operationKey: 'op-legacy-immediate',
          callerEmployeeId: 'chief',
          employeeId: 'emp-imm',
          agentId: 'agent-imm',
          binding: binding('emp-imm', '1', 'agent-imm'),
          unitId: 'rr',
          positionId: 'pos-exec',
          approvedApps: ['office'],
        }),
      );
      expect(publishedImm.published).toBe(true);

      // Publish emp-od and verify replaying addPositionWithStaff with exact same operationKey does NOT re-hold it.
      db.write(() =>
        publishStaffingRegistration(db, tenantId, spaceId, {
          operationKey: 'op-add-pos-od',
          callerEmployeeId: 'chief',
          employeeId: 'emp-od',
          agentId: 'agent-od',
          binding: binding('emp-od', '1', 'agent-od'),
          unitId: 'od',
          positionId: 'pos-od-exec',
          approvedApps: ['office'],
        }),
      );
      expect(canDelegateChildTask(db, sofia, 'emp-od', true)).toBe(true);
      db.write(() =>
        addPositionWithStaff(db, tenantId, spaceId, 'employee:chief', {
          operationKey: 'op-add-pos-od',
          unitId: 'od',
          positionId: 'pos-od-exec',
          name: 'OD Analyst',
          brief: 'Analyze organization data.',
          apps: ['office'],
          employee: { employeeId: 'emp-od', agentId: 'agent-od', name: 'New OD Analyst', profile: '' },
          binding: binding('emp-od', '1', 'agent-od'),
          deferAvailability: true,
        }),
      );
      const afterReplay = readStaffingRegistration(db, tenantId, spaceId, {
        operationKey: 'op-add-pos-od',
        callerEmployeeId: 'chief',
        employeeId: 'emp-od',
        agentId: 'agent-od',
      });
      expect(afterReplay.held).toBe(false);
      expect(afterReplay.published).toBe(true);
      expect(canDelegateChildTask(db, sofia, 'emp-od', true)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('recovers Michael equipment conflict via readStaffingRegistration + publishStaffingRegistration and bumps Home without triggering Host restriction hooks', async () => {
    const dir = makeTempDir();
    const narrowingStarts: PrivilegeNarrowingScope[] = [];
    const narrowingSettled: PrivilegeNarrowingSettledEvent[] = [];
    const entitlements: Array<{ tenantId: string; method: string; result?: unknown }> = [];
    const office = await openOfficeService({
      dbPath: join(dir, 'office.sqlite'),
      spaceId,
      launchId: 'launch-1',
      hostEpoch: 1,
      onPrivilegeNarrowingStart: event => {
        narrowingStarts.push(event);
      },
      onPrivilegeNarrowingSettled: event => {
        narrowingSettled.push(event);
      },
      onEntitlementChanged: event => {
        entitlements.push(event);
      },
    });
    try {
      await office.provisionTenant(seedCompany());
      for (const empId of ['chief', 'sofia', 'tom']) {
        await office.configureInstallation(binding(empId));
      }

      const bNew = binding('emp-eq', '1', 'agent-eq');
      await office.addPositionWithStaff(
        tenantId,
        {
          operationKey: 'staff-eq-1',
          unitId: 'od',
          positionId: 'pos-eq',
          name: 'Equipment Analyst',
          brief: 'Inspect equipment changes.',
          apps: ['office'],
          employee: { employeeId: 'emp-eq', agentId: 'agent-eq', name: 'Dana', profile: '' },
          binding: bNew,
          deferAvailability: true,
        },
        binding('chief'),
      );

      // Owner updates position apps to include memory after Office committed but before Host settled.
      await office.updatePositionApps(tenantId, 'pos-eq', {
        operationKey: 'owner-add-memory',
        expectedRevision: 1,
        apps: ['office', 'memory'],
      });
      narrowingStarts.length = 0;
      narrowingSettled.length = 0;
      entitlements.length = 0;

      const regRead = await office.readStaffingRegistration(tenantId, {
        operationKey: 'staff-eq-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-eq',
        agentId: 'agent-eq',
      });
      expect(regRead.isCurrent()).toBe(true);
      expect(regRead.registration.registered).toBe(true);
      expect(regRead.registration.held).toBe(true);
      expect(regRead.registration.published).toBe(false);
      expect(regRead.registration.employee?.approvedApps).toEqual(['memory', 'office']);

      // Old approvedApps must reject with CONFLICT and keep hold active.
      await expect(
        office.publishStaffingRegistration(tenantId, {
          operationKey: 'staff-eq-1',
          callerEmployeeId: 'chief',
          employeeId: 'emp-eq',
          agentId: 'agent-eq',
          binding: bNew,
          unitId: 'od',
          positionId: 'pos-eq',
          approvedApps: ['office'],
        }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(regRead.isCurrent()).toBe(false);
      await expect(office.prepareWorker(bNew)).rejects.toMatchObject({ code: 'INSTALLATION_UNAVAILABLE' });

      const chiefBefore = (await office.readTrustedGuidance(binding('chief'))).source.homeProjectionSeq;
      const sofiaBefore = (await office.readTrustedGuidance(binding('sofia'))).source.homeProjectionSeq;

      const published = await office.publishStaffingRegistration(tenantId, {
        operationKey: 'staff-eq-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-eq',
        agentId: 'agent-eq',
        binding: bNew,
        unitId: 'od',
        positionId: 'pos-eq',
        approvedApps: ['memory', 'office'],
      });
      expect(published).toEqual({
        unitId: 'od',
        positionId: 'pos-eq',
        employeeId: 'emp-eq',
        agentId: 'agent-eq',
        published: true,
      });
      expect(narrowingStarts).toEqual([]);
      expect(narrowingSettled).toEqual([]);
      expect(entitlements).toEqual([]);

      const chiefAfter = (await office.readTrustedGuidance(binding('chief'))).source.homeProjectionSeq;
      const sofiaAfter = (await office.readTrustedGuidance(binding('sofia'))).source.homeProjectionSeq;
      expect(chiefAfter).toBeGreaterThan(chiefBefore);
      expect(sofiaAfter).toBeGreaterThan(sofiaBefore);

      const postRead = await office.readStaffingRegistration(tenantId, {
        operationKey: 'staff-eq-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-eq',
        agentId: 'agent-eq',
      });
      expect(postRead.registration.held).toBe(false);
      expect(postRead.registration.published).toBe(true);

      const danaWorker = await launchWorker(office, bNew);
      const danaSnap = await danaWorker.call('snapshot', { details: [] });
      expect(danaSnap.ok).toBe(true);

      const chiefWorker = await launchWorker(office, binding('chief'));
      const rootTaskRes = await chiefWorker.call<{ taskId: string }>('execute', {
        kind: 'create_task',
        input: {
          operationKey: 'root-od-1',
          title: 'Delegate OD review',
          brief: 'Have OD unit review equipment.',
          assignee: { entity_type: 'employee', id: 'sofia' },
          internalOnly: true,
        },
      });
      expect(rootTaskRes.ok).toBe(true);

      const sofiaWorker = await launchWorker(office, binding('sofia'));
      const delegateRes = await sofiaWorker.call('execute', {
        kind: 'create_task',
        input: {
          operationKey: 'delegate-dana-1',
          title: 'Verify equipment recovery',
          brief: 'Confirm task delegation works after publish.',
          assignee: { entity_type: 'employee', id: 'emp-eq' },
          parentTask: { entity_type: 'task', id: rootTaskRes.result!.taskId },
        },
      });
      expect(delegateRes.ok).toBe(true);
    } finally {
      await office.close();
    }
  });

  it('supports revoke + restore while held without exposing employee or triggering enqueuePendingHandoffTasks until publish', async () => {
    const dir = makeTempDir();
    const dbPath = join(dir, 'office.sqlite');
    const g1 = binding('emp-grant', 'g1', 'agent-grant');
    const g2 = binding('emp-grant', 'g2', 'agent-grant');
    g2.incarnationId = g1.incarnationId;
    const office = await openOfficeService({ dbPath, spaceId, launchId: 'launch-1', hostEpoch: 1 });
    try {
      await office.provisionTenant(seedCompany());
      for (const empId of ['chief', 'sofia', 'tom']) {
        await office.configureInstallation(binding(empId));
      }

      await office.addEmployeeToPosition(
        tenantId,
        {
          operationKey: 'staff-grant-1',
          positionId: 'pos-exec',
          employee: { employeeId: 'emp-grant', agentId: 'agent-grant', name: 'Evan', profile: '' },
          binding: g1,
          deferAvailability: true,
        },
        binding('chief'),
      );

      // Revoke G1 while still held.
      await office.revokeInstallation(g1);
      const whileRevoked = await office.readStaffingRegistration(tenantId, {
        operationKey: 'staff-grant-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-grant',
        agentId: 'agent-grant',
      });
      expect(whileRevoked.registration).toMatchObject({
        registered: true,
        held: true,
        published: false,
        installation: {
          installationId: 'office',
          incarnationId: g1.incarnationId,
          grantId: g1.grantId,
          revoked: true,
        },
      });
      // Unrestored revocation rejects publish and preserves hold.
      await expect(
        office.publishStaffingRegistration(tenantId, {
          operationKey: 'staff-grant-1',
          callerEmployeeId: 'chief',
          employeeId: 'emp-grant',
          agentId: 'agent-grant',
          binding: g1,
          unitId: 'rr',
          positionId: 'pos-exec',
          approvedApps: ['office'],
        }),
      ).rejects.toMatchObject({ code: 'INSTALLATION_UNAVAILABLE' });

      // Restore to G2 while STILL held -> succeeds, preserves grant history, still excluded from candidates & workers.
      await office.restoreInstallation(g2, g1.grantId);
      const afterRestore = await office.readStaffingRegistration(tenantId, {
        operationKey: 'staff-grant-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-grant',
        agentId: 'agent-grant',
      });
      expect(afterRestore.registration).toMatchObject({
        registered: true,
        held: true,
        published: false,
        installation: {
          installationId: 'office',
          incarnationId: g1.incarnationId,
          grantId: g2.grantId,
          revoked: false,
        },
      });
      await expect(office.prepareWorker(g2)).rejects.toMatchObject({ code: 'INSTALLATION_UNAVAILABLE' });
      await expect(office.readTrustedGuidance(g2)).rejects.toMatchObject({ code: 'INSTALLATION_UNAVAILABLE' });

      // Stale G1 cannot publish when physical row has G2.
      await expect(
        office.publishStaffingRegistration(tenantId, {
          operationKey: 'staff-grant-1',
          callerEmployeeId: 'chief',
          employeeId: 'emp-grant',
          agentId: 'agent-grant',
          binding: g1,
          unitId: 'rr',
          positionId: 'pos-exec',
          approvedApps: ['office'],
        }),
      ).rejects.toMatchObject({ code: 'INSTALLATION_UNAVAILABLE' });

      // Publishing with G2 releases hold, preserves revokedGrantIds, and unlocks delegation & Worker launch.
      await office.publishStaffingRegistration(tenantId, {
        operationKey: 'staff-grant-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-grant',
        agentId: 'agent-grant',
        binding: g2,
        unitId: 'rr',
        positionId: 'pos-exec',
        approvedApps: ['office'],
      });
      const finalReg = await office.readStaffingRegistration(tenantId, {
        operationKey: 'staff-grant-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-grant',
        agentId: 'agent-grant',
      });
      expect(finalReg.registration.held).toBe(false);
      expect(finalReg.registration.published).toBe(true);

      const evanWorker = await launchWorker(office, g2);
      expect((await evanWorker.call('snapshot', { details: [] })).ok).toBe(true);
    } finally {
      await office.close();
    }

    const grantHistoryDb = new OfficeDb(dbPath);
    try {
      const grantHistory = grantHistoryDb.all<{ grant_id: string; restored_to_grant_id: string | null }>(
        `SELECT grant_id, restored_to_grant_id FROM revoked_installation_grants
         WHERE tenant_id = ? AND employee_id = ? ORDER BY revoked_at, grant_id`,
        tenantId,
        'emp-grant',
      );
      expect(grantHistory).toEqual([{ grant_id: g1.grantId, restored_to_grant_id: g2.grantId }]);
    } finally {
      grantHistoryDb.close();
    }

    // Verify restoreInstallation while held skips enqueuePendingHandoffTasks even if a preparing handoff targets the held employee.
    const handoffDir = makeTempDir();
    const db = new OfficeDb(join(handoffDir, 'handoff.sqlite'));
    try {
      db.write(() => {
        provisionTenant(db, spaceId, seedCompany());
        for (const empId of ['chief', 'sofia', 'tom']) db.configureInstallation(binding(empId));
        addEmployeeToPosition(db, tenantId, spaceId, 'employee:chief', {
          operationKey: 'handoff-hire',
          positionId: 'pos-od',
          employee: { employeeId: 'emp-sub', agentId: 'agent-sub', name: 'Successor', profile: '' },
          binding: binding('emp-sub', 'h1', 'agent-sub'),
        });
        initiateUnitHandoff(db, tenantId, spaceId, 'employee:chief', {
          operationKey: 'init-handoff-1',
          handoffId: 'hoff-1',
          unitId: 'od',
          incomingEmployeeId: 'emp-sub',
          expectedUnitRevision: 1,
        });
      });
      expect(readUnitHandoff(db, tenantId, 'hoff-1').readiness.incomingHasOfficeInstallation).toBe(true);
      db.write(() => {
        holdStaffingRegistration(db, tenantId, spaceId, {
          operationKey: 'handoff-hire',
          callerEmployeeId: 'chief',
          employeeId: 'emp-sub',
          agentId: 'agent-sub',
        });
      });
      expect(readUnitHandoff(db, tenantId, 'hoff-1').readiness.incomingHasOfficeInstallation).toBe(false);
      const hg1 = binding('emp-sub', 'h1', 'agent-sub');
      const hg2 = binding('emp-sub', 'h2', 'agent-sub');
      hg2.incarnationId = hg1.incarnationId;
      db.write(() => {
        db.revokeInstallation(hg1);
        db.restoreInstallation(hg2, hg1.grantId);
        // Must NOT throw despite active preparing handoff task!
        if (db.installation(tenantId, 'emp-sub')) {
          throw new Error('Held employee should not have active db.installation');
        }
      });
      const outboxForG2 = db.all<{ request_id: string }>(
        'SELECT request_id FROM outbox WHERE tenant_id = ? AND employee_id = ? AND grant_id = ?',
        tenantId,
        'emp-sub',
        hg2.grantId,
      );
      expect(outboxForG2).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('backfills legacy unheld registrations with holdStaffingRegistration and isolates all 5 direct installation queries', async () => {
    const dir = makeTempDir();
    const dbPath = join(dir, 'office.sqlite');
    const bLegacy = binding('emp-leg', '1', 'agent-leg');
    const office = await openOfficeService({
      dbPath,
      spaceId,
      launchId: 'launch-leg',
      hostEpoch: 1,
      channelsEnabled: true,
    });
    try {
      await office.provisionTenant(seedCompany());
      for (const empId of ['chief', 'sofia', 'tom']) await office.configureInstallation(binding(empId));

      // Missing receipt returns idempotent { registered: false, held: false, published: false }.
      const missingHold = await office.holdStaffingRegistration(tenantId, {
        operationKey: 'never-created',
        callerEmployeeId: 'chief',
        employeeId: 'emp-leg',
        agentId: 'agent-leg',
      });
      expect(missingHold).toEqual({ registered: false, held: false, published: false });

      // Legacy registration WITHOUT deferAvailability.
      await office.addEmployeeToPosition(
        tenantId,
        {
          operationKey: 'leg-op-1',
          positionId: 'pos-exec',
          employee: { employeeId: 'emp-leg', agentId: 'agent-leg', name: 'Legacy Hire', profile: '' },
          binding: bLegacy,
        },
        binding('chief'),
      );

      // Mismatched employeeId/agentId on existing receipt must fail with OPERATION_KEY_CONFLICT.
      await expect(
        office.holdStaffingRegistration(tenantId, {
          operationKey: 'leg-op-1',
          callerEmployeeId: 'chief',
          employeeId: 'other-emp',
          agentId: 'agent-leg',
        }),
      ).rejects.toMatchObject({ code: 'OPERATION_KEY_CONFLICT' });

      // Add emp-leg to the private channel, publish its Worker, send a mention & delegate a task -> verify active pre-hold.
      await office.configurePrivateChannels!([
        {
          tenantId,
          channelId: 'ops',
          title: 'Ops Channel',
          members: [
            { employeeId: 'chief', readFromSeq: 1 },
            { employeeId: 'sofia', readFromSeq: 1 },
            { employeeId: 'emp-leg', readFromSeq: 1 },
          ],
        },
      ]);
      const legWorker = await launchWorker(office, bLegacy, 'runtime-leg-1');
      const chiefWorker = await launchWorker(office, binding('chief'), 'runtime-chief-1');
      await office.sendChiefMessage(tenantId, { operationKey: 'dm-1', content: 'Delegate to legacy hire' });
      const msgRes = await chiefWorker.call('execute', {
        kind: 'send_message',
        conversationId: 'ops',
        observed: 0,
        input: {
          operationKey: 'mention-leg',
          content: 'Ping @Legacy',
          requestAttention: true,
          mentions: [{ entity_type: 'employee', id: 'emp-leg' }],
        },
      });
      expect(msgRes.ok).toBe(true);
      const taskRes = await chiefWorker.call('execute', {
        kind: 'create_task',
        input: {
          operationKey: 'task-leg',
          title: 'Task for Legacy',
          brief: 'Check task',
          assignee: { entity_type: 'employee', id: 'emp-leg' },
          internalOnly: true,
        },
      });
      expect(taskRes.ok).toBe(true);

      // Acknowledge projection ready so activePublication and pendingAttentions see current home_projection_seq before backfill.
      const preSnap = await legWorker.call<{ asOfSeq: number }>('snapshot', {
        details: [],
      });
      expect(preSnap.ok).toBe(true);
      const ackRes = await legWorker.call('projection', {
        attemptNo: 1,
        asOfSeq: preSnap.result!.asOfSeq,
        healthy: true,
        sourceEpoch: 1,
      });
      expect(ackRes.ok).toBe(true);

      const preAttentions = await office.listPendingAttentions(50);
      const legAttentionIds = preAttentions.filter(a => a.employeeId === 'emp-leg').map(a => a.requestId);
      expect(legAttentionIds.length).toBeGreaterThanOrEqual(2);
      expect(await office.readWorkerPublication(legWorker.launch.bindingId, legWorker.runtimeInstanceId)).not.toBeNull();
      expect(await office.canForwardAttention(legAttentionIds[0]!)).toBe(true);

      // Apply holdStaffingRegistration backfill.
      const heldRes = await office.holdStaffingRegistration(tenantId, {
        operationKey: 'leg-op-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-leg',
        agentId: 'agent-leg',
      });
      expect(heldRes).toEqual({ registered: true, held: true, published: false });
      expect(
        await office.holdStaffingRegistration(tenantId, {
          operationKey: 'leg-op-1',
          callerEmployeeId: 'chief',
          employeeId: 'emp-leg',
          agentId: 'agent-leg',
        }),
      ).toEqual({ registered: true, held: true, published: false });

      // All 5 direct SQL installation surfaces now exclude the held employee!
      expect(await office.readWorkerPublication(legWorker.launch.bindingId, legWorker.runtimeInstanceId)).toBeNull();
      expect(
        await office.readPublishedAttention({
          bindingId: legWorker.launch.bindingId,
          runtimeInstanceId: legWorker.runtimeInstanceId,
          requestIds: legAttentionIds,
        }),
      ).toBeNull();
      expect((await legWorker.call('snapshot', { details: [] })).code).toBe('OFFICE_WORKER_UNAUTHORIZED');
      expect((await legWorker.call('register')).code).toBe('OFFICE_WORKER_UNAUTHORIZED');
      expect((await office.listPendingAttentions(50)).some(a => a.employeeId === 'emp-leg')).toBe(false);
      expect(await office.canForwardAttention(legAttentionIds[0]!)).toBe(false);

      // Close HTTP service and directly verify privateMentions & priorities & worker_registrations state in OfficeDb.
      await office.close();
      const db = new OfficeDb(dbPath, Date.now, true, true, true);
      try {
        const empLeg = db.employee(tenantId, 'emp-leg');
        const regStates = db
          .all<{ state: string; healthy: number }>(
            'SELECT state, healthy FROM worker_registrations WHERE binding_id = ?',
            legWorker.launch.bindingId,
          );
        expect(regStates).toEqual([{ state: 'invalid', healthy: 0 }]);
        expect(db.get('SELECT 1 FROM operation_receipts WHERE tenant_id = ? AND principal = ? AND operation_key = ?', tenantId, STAFFING_HOLD_PRINCIPAL, 'emp-leg')).toBeTruthy();

        // privateMentions requestId must be null while held; after read, unread=0 so mention disappears completely.
        const mentionsUnread = privateMentions(db, empLeg);
        expect(mentionsUnread.every(m => m.requestId === null)).toBe(true);
        // Simulate priorities via officeSnapshot: unread channel is skipped; task item won't be prioritized by held outbox.
        const snap = officeSnapshot(db, empLeg, { details: [] });
        expect(snap.home.tasks.total).toBe(1);
        expect(privateMentionHome(db, empLeg).items.every(i => i.requestId === null)).toBe(true);
      } finally {
        db.close();
      }
    } finally {
      await office.close().catch(() => {});
    }
  });

  it('replays publishStaffingRegistration idempotently after lost reply even across post-publish edits, transfers, and revocations, and invalidates isCurrent on business writes', async () => {
    const dir = makeTempDir();
    const office = await openOfficeService({ dbPath: join(dir, 'office.sqlite'), spaceId, launchId: 'launch-2', hostEpoch: 1 });
    try {
      await office.provisionTenant(seedCompany());
      for (const empId of ['chief', 'sofia', 'tom']) await office.configureInstallation(binding(empId));

      const bPub = binding('emp-pub', '1', 'agent-pub');
      await office.addPositionWithStaff(
        tenantId,
        {
          operationKey: 'op-pub-1',
          unitId: 'rr',
          positionId: 'pos-pub',
          name: 'Publisher',
          brief: 'Test post-publish immutability.',
          apps: ['office'],
          employee: { employeeId: 'emp-pub', agentId: 'agent-pub', name: 'Pia', profile: '' },
          binding: bPub,
          deferAvailability: true,
        },
        binding('chief'),
      );
      await office.addEmployeeToPosition(
        tenantId,
        {
          operationKey: 'op-pub-backup',
          positionId: 'pos-pub',
          employee: { employeeId: 'emp-pub-backup', agentId: 'agent-pub-backup', name: 'Pia Backup', profile: '' },
          binding: binding('emp-pub-backup', '1', 'agent-pub-backup'),
        },
        binding('chief'),
      );

      // isCurrent checks: poll keeps true; guidance and org writes flip to false.
      const r1 = await office.readStaffingRegistration(tenantId, {
        operationKey: 'op-pub-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-pub',
        agentId: 'agent-pub',
      });
      await office.readOrganization(tenantId);
      await office.listTasks(tenantId);
      expect(r1.isCurrent()).toBe(true);

      await office.publishPositionBrief(tenantId, 'pos-pub', {
        operationKey: 'edit-brief-1',
        expectedRevision: 1,
        brief: 'Updated brief after read.',
      });
      expect(r1.isCurrent()).toBe(false);

      const r2 = await office.readStaffingRegistration(tenantId, {
        operationKey: 'op-pub-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-pub',
        agentId: 'agent-pub',
      });
      const customRole = await office.createRoleKind(tenantId, {
        operationKey: 'create-custom-rk',
        roleKindId: 'rk-custom-pub',
        name: 'Custom Executor',
        instruction: 'Follow instructions.',
        workLoop: 'Execute tasks.',
      });
      expect(r2.isCurrent()).toBe(false);

      const r3 = await office.readStaffingRegistration(tenantId, {
        operationKey: 'op-pub-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-pub',
        agentId: 'agent-pub',
      });
      await office.changePositionRoleKind(tenantId, 'pos-pub', {
        operationKey: 'change-rk-1',
        expectedRevision: 2,
        roleKindId: customRole.roleKindId,
      });
      expect(r3.isCurrent()).toBe(false);

      const bPub2 = binding('emp-pub', '2', 'agent-pub');
      bPub2.incarnationId = bPub.incarnationId;
      const r4 = await office.readStaffingRegistration(tenantId, {
        operationKey: 'op-pub-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-pub',
        agentId: 'agent-pub',
      });
      await office.revokeInstallation(bPub);
      expect(r4.isCurrent()).toBe(false);
      await office.restoreInstallation(bPub2, bPub.grantId);

      // holdStaffingRegistration on an already-held registration also counts as write watermark.
      const r5 = await office.readStaffingRegistration(tenantId, {
        operationKey: 'op-pub-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-pub',
        agentId: 'agent-pub',
      });
      await office.holdStaffingRegistration(tenantId, {
        operationKey: 'op-pub-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-pub',
        agentId: 'agent-pub',
      });
      expect(r5.isCurrent()).toBe(false);

      const beforePublish = await office.readStaffingRegistration(tenantId, {
        operationKey: 'op-pub-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-pub',
        agentId: 'agent-pub',
      });
      expect(beforePublish.isCurrent()).toBe(true);

      const publishInput = {
        operationKey: 'op-pub-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-pub',
        agentId: 'agent-pub',
        binding: bPub2,
        unitId: 'rr',
        positionId: 'pos-pub',
        approvedApps: ['office'],
      };
      const firstPublish = await office.publishStaffingRegistration(tenantId, publishInput);
      expect(firstPublish).toEqual({
        unitId: 'rr',
        positionId: 'pos-pub',
        employeeId: 'emp-pub',
        agentId: 'agent-pub',
        published: true,
      });
      expect(beforePublish.isCurrent()).toBe(false);

      // holdStaffingRegistration leaves already-published registration untouched.
      expect(
        await office.holdStaffingRegistration(tenantId, {
          operationKey: 'op-pub-1',
          callerEmployeeId: 'chief',
          employeeId: 'emp-pub',
          agentId: 'agent-pub',
        }),
      ).toEqual({ registered: true, held: false, published: true });

      // Post-publish mutations: edit apps, transfer employee, and revoke grant -> isCurrent invalidates,
      // readStaffingRegistration still reports published: true, and lost-reply replay still succeeds!
      const r6 = await office.readStaffingRegistration(tenantId, {
        operationKey: 'op-pub-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-pub',
        agentId: 'agent-pub',
      });
      await office.updatePositionApps(tenantId, 'pos-pub', {
        operationKey: 'post-pub-apps',
        expectedRevision: 3,
        apps: ['office', 'memory'],
      });
      expect(r6.isCurrent()).toBe(false);

      const r7 = await office.readStaffingRegistration(tenantId, {
        operationKey: 'op-pub-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-pub',
        agentId: 'agent-pub',
      });
      await office.transferEmployeePosition(
        tenantId,
        'emp-pub',
        {
          operationKey: 'post-pub-transfer',
          targetPositionId: 'pos-exec',
          expectedEmployeeRevision: 1,
        },
        binding('chief'),
      );
      expect(r7.isCurrent()).toBe(false);

      await office.revokeInstallation(bPub2);

      const postMutRead = await office.readStaffingRegistration(tenantId, {
        operationKey: 'op-pub-1',
        callerEmployeeId: 'chief',
        employeeId: 'emp-pub',
        agentId: 'agent-pub',
      });
      expect(postMutRead.registration).toMatchObject({
        registered: true,
        held: false,
        published: true,
        employee: { positionId: 'pos-exec', unitId: 'rr', approvedApps: ['office'] },
        installation: { grantId: bPub2.grantId, revoked: true },
      });

      const replayAfterEdits = await office.publishStaffingRegistration(tenantId, publishInput);
      expect(replayAfterEdits).toEqual(firstPublish);

      // Replaying with different publish parameters throws OPERATION_KEY_CONFLICT.
      await expect(
        office.publishStaffingRegistration(tenantId, { ...publishInput, approvedApps: ['office', 'memory'] }),
      ).rejects.toMatchObject({ code: 'OPERATION_KEY_CONFLICT' });
    } finally {
      await office.close();
    }
  });

  it('surfaces inactive position or unit in readStaffingRegistration and rejects publish with CONFLICT while preserving hold', () => {
    const dir = makeTempDir();
    const db = new OfficeDb(join(dir, 'office.sqlite'));
    try {
      db.write(() => {
        provisionTenant(db, spaceId, seedCompany());
        for (const empId of ['chief', 'sofia', 'tom']) db.configureInstallation(binding(empId));

        addPositionWithStaff(db, tenantId, spaceId, 'employee:chief', {
          operationKey: 'op-inactive-pos',
          unitId: 'od',
          positionId: 'pos-deact',
          name: 'Deactivated Pos',
          brief: 'Test inactive position.',
          apps: ['office'],
          employee: { employeeId: 'emp-pos-dead', agentId: 'agent-pos-dead', name: 'Dead Pos', profile: '' },
          binding: binding('emp-pos-dead', '1', 'agent-pos-dead'),
          deferAvailability: true,
        });
        addEmployeeToPosition(db, tenantId, spaceId, 'employee:chief', {
          operationKey: 'op-inactive-unit',
          positionId: 'pos-od',
          employee: { employeeId: 'emp-unit-dead', agentId: 'agent-unit-dead', name: 'Dead Unit', profile: '' },
          binding: binding('emp-unit-dead', '1', 'agent-unit-dead'),
          deferAvailability: true,
        });
        db.run('UPDATE positions SET active = 0 WHERE tenant_id = ? AND position_id = ?', tenantId, 'pos-deact');
        db.run('UPDATE org_units SET active = 0 WHERE tenant_id = ? AND unit_id = ?', tenantId, 'od');
      });

      const posDeadRead = readStaffingRegistration(db, tenantId, spaceId, {
        operationKey: 'op-inactive-pos',
        callerEmployeeId: 'chief',
        employeeId: 'emp-pos-dead',
        agentId: 'agent-pos-dead',
      });
      expect(posDeadRead.registered).toBe(true);
      expect(posDeadRead.held).toBe(true);
      expect(posDeadRead.published).toBe(false);
      expect(posDeadRead.employee?.active).toBe(false);

      expect(() =>
        db.write(() =>
          publishStaffingRegistration(db, tenantId, spaceId, {
            operationKey: 'op-inactive-pos',
            callerEmployeeId: 'chief',
            employeeId: 'emp-pos-dead',
            agentId: 'agent-pos-dead',
            binding: binding('emp-pos-dead', '1', 'agent-pos-dead'),
            unitId: 'od',
            positionId: 'pos-deact',
            approvedApps: ['office'],
          }),
        ),
      ).toThrowError(OfficeError);

      const unitDeadRead = readStaffingRegistration(db, tenantId, spaceId, {
        operationKey: 'op-inactive-unit',
        callerEmployeeId: 'chief',
        employeeId: 'emp-unit-dead',
        agentId: 'agent-unit-dead',
      });
      expect(unitDeadRead.registered).toBe(true);
      expect(unitDeadRead.held).toBe(true);
      expect(unitDeadRead.employee?.active).toBe(false);

      expect(() =>
        db.write(() =>
          publishStaffingRegistration(db, tenantId, spaceId, {
            operationKey: 'op-inactive-unit',
            callerEmployeeId: 'chief',
            employeeId: 'emp-unit-dead',
            agentId: 'agent-unit-dead',
            binding: binding('emp-unit-dead', '1', 'agent-unit-dead'),
            unitId: 'od',
            positionId: 'pos-od',
            approvedApps: ['office'],
          }),
        ),
      ).toThrowError(OfficeError);
    } finally {
      db.close();
    }
  });
});
