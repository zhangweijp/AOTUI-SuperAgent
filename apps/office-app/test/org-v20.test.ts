import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProvisionTenantInput } from '../src/contracts.js';
import { assertCompatibleDatabaseFile, OfficeDb, OfficeError } from '../src/service/database.js';
import { transferEmployeePosition } from '../src/service/executor-transfer.js';
import { getTask } from '../src/service/read-model.js';
import { createTask, observation, updateTask } from '../src/service/tasks.js';
import {
  applyUnitHandoff,
  cancelUnitHandoff,
  initiateUnitHandoff,
  isRequiredUnitHandoffTask,
  listUnitHandoffs,
  readUnitHandoff,
} from '../src/service/router-handoff.js';
import { SCHEMA, UNIFIED_SCHEMA_VERSION, REQUIRED_V20_TABLES } from '../src/service/schema.js';
import {
  addEmployeeToPosition,
  addPositionWithStaff,
  assertOrgInvariants,
  canDelegateChildTask,
  canDelegateRootTask,
  canManageOrgUnit,
  changePositionRoleKind,
  createRoleKind,
  createUnitWithStaff,
  deactivateRoleKind,
  editCompany,
  getDirectSupervisor,
  getEffectiveApproverForEmployee,
  getEmployeeContext,
  getManagedUnits,
  getOrganization,
  getRootUnit,
  getSystemUnit,
  getTrustedGuidance,
  isCompanyHead,
  listChildDelegationCandidates,
  listRootDelegationCandidates,
  provisionTenant,
  publishPositionBrief,
  publishRoleKindVersion,
  readStaffingAuthority,
  readableOrgUnitIds,
  setUnitHead,
} from '../src/service/organization.js';

const temps: string[] = [];

function makeTempDir(prefix = 'office-v20-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function snapshotDirState(dir: string) {
  return readdirSync(dir)
    .sort()
    .map(name => {
      const full = join(dir, name);
      const stat = lstatSync(full);
      return {
        name,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        hash: sha256File(full),
      };
    });
}

function sampleProvisionInput(suffix = 'a', overrides?: Partial<ProvisionTenantInput>): ProvisionTenantInput {
  return {
    operationKey: `prov-${suffix}`,
    tenant: { tenantId: `tenant-${suffix}`, name: `Acme ${suffix}`, overview: `Company ${suffix}`, timezone: 'Asia/Shanghai' },
    units: {
      root: { unitId: `unit-root-${suffix}` },
      orgDesign: { unitId: `unit-od-${suffix}` },
      rapidResponse: { unitId: `unit-rr-${suffix}` },
    },
    roleKinds: {
      chiefRouter: { roleKindId: `rk-chief-${suffix}` },
      departmentRouter: { roleKindId: `rk-dept-${suffix}` },
      executor: { roleKindId: `rk-exec-${suffix}` },
    },
    positions: {
      companyHead: { positionId: `pos-head-${suffix}` },
      orgDesignHead: { positionId: `pos-od-${suffix}` },
      generalExecutor: { positionId: `pos-exec-${suffix}` },
    },
    employees: {
      companyHead: { employeeId: `emp-johnny-${suffix}`, agentId: `agent-johnny-${suffix}`, name: 'Johnny', profile: '' },
      orgDesignHead: { employeeId: `emp-sofia-${suffix}`, agentId: `agent-sofia-${suffix}`, name: 'Sofia', profile: '' },
      generalExecutor: { employeeId: `emp-tom-${suffix}`, agentId: `agent-tom-${suffix}`, name: 'Tom', profile: '' },
    },
    ...overrides,
  };
}

function installOffice(db: OfficeDb, tenantId: string, employeeId: string, agentId: string, tag = '1'): void {
  db.write(() => {
    db.configureInstallation({
      tenantId,
      employeeId,
      agentId,
      installationId: 'office',
      incarnationId: `inc-${employeeId}-${tag}`,
      grantId: `grant-${employeeId}-${tag}`,
    });
  });
}

afterEach(() => {
  while (temps.length) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

describe('Office v20 space protection, unified schema & organization core', () => {
  it('T1: rejects legacy v5/v13 spaces (DELETE, closed WAL, live WAL) and non-SQLite files with zero writes', () => {
    // 1. Legacy v5 in DELETE mode
    const dirDelete = makeTempDir('legacy-del-');
    const delPath = join(dirDelete, 'office.sqlite');
    const rawDel = new Database(delPath);
    rawDel.exec(`
      CREATE TABLE tenants (tenant_id TEXT PRIMARY KEY, name TEXT NOT NULL, overview TEXT NOT NULL);
      CREATE TABLE departments (tenant_id TEXT NOT NULL, department_id TEXT NOT NULL, name TEXT NOT NULL);
      CREATE TABLE employees (tenant_id TEXT NOT NULL, employee_id TEXT NOT NULL, role TEXT NOT NULL);
      INSERT INTO tenants VALUES ('t1', 'Legacy', 'Old');
    `);
    rawDel.pragma('user_version = 5');
    rawDel.close();

    const delHashBefore = sha256File(delPath);
    const delFilesBefore = readdirSync(dirDelete).sort();

    expect(() => new OfficeDb(delPath)).toThrowError(OfficeError);
    try {
      new OfficeDb(delPath);
    } catch (err) {
      expect((err as OfficeError).code).toBe('OFFICE_SCHEMA_VERSION');
    }
    expect(sha256File(delPath)).toBe(delHashBefore);
    expect(readdirSync(dirDelete).sort()).toEqual(delFilesBefore);
    expect(existsSync(delPath + '-wal')).toBe(false);
    expect(existsSync(delPath + '-shm')).toBe(false);

    // 2. Legacy v13 in closed WAL mode
    const dirClosedWal = makeTempDir('legacy-wal-closed-');
    const closedWalPath = join(dirClosedWal, 'office.sqlite');
    const rawClosedWal = new Database(closedWalPath);
    rawClosedWal.pragma('journal_mode = WAL');
    rawClosedWal.exec('CREATE TABLE departments (id TEXT); CREATE TABLE router_handoff_documents (id TEXT);');
    rawClosedWal.pragma('user_version = 13');
    rawClosedWal.close();

    const closedWalHashBefore = sha256File(closedWalPath);
    expect(() => new OfficeDb(closedWalPath)).toThrowError(OfficeError);
    expect(sha256File(closedWalPath)).toBe(closedWalHashBefore);
    expect(existsSync(closedWalPath + '-wal')).toBe(false);
    expect(existsSync(closedWalPath + '-shm')).toBe(false);

    // 3. Legacy v5 in live uncheckpointed WAL mode (main header user_version=0, WAL page 1 has user_version=5)
    const dirLiveWal = makeTempDir('legacy-wal-live-');
    const liveWalPath = join(dirLiveWal, 'office.sqlite');
    const rawLiveWal = new Database(liveWalPath);
    rawLiveWal.pragma('journal_mode = WAL');
    rawLiveWal.exec('CREATE TABLE departments (id TEXT);');
    rawLiveWal.pragma('user_version = 5');
    const mainBefore = sha256File(liveWalPath);
    const walBefore = sha256File(liveWalPath + '-wal');
    try {
      expect(() => new OfficeDb(liveWalPath)).toThrowError(OfficeError);
      expect(sha256File(liveWalPath)).toBe(mainBefore);
      expect(sha256File(liveWalPath + '-wal')).toBe(walBefore);
    } finally {
      rawLiveWal.close();
    }

    // 4. Non-SQLite file
    const dirGarbage = makeTempDir('legacy-garbage-');
    const garbagePath = join(dirGarbage, 'office.sqlite');
    writeFileSync(garbagePath, 'not-a-sqlite-database-at-all-bytes-0123456789');
    const garbageBefore = sha256File(garbagePath);
    expect(() => new OfficeDb(garbagePath)).toThrowError(OfficeError);
    expect(sha256File(garbagePath)).toBe(garbageBefore);

    const previousPath = join(makeTempDir('previous-version-'), 'office.sqlite');
    new OfficeDb(previousPath).close();
    const previous = new Database(previousPath);
    previous.pragma('user_version = 20');
    previous.close();
    const previousHash = sha256File(previousPath);
    expect(() => new OfficeDb(previousPath)).toThrowError(OfficeError);
    expect(sha256File(previousPath)).toBe(previousHash);

    // 5. Tampered file claiming user_version = 21 with legacy departments table
    const dirTampered = makeTempDir('legacy-tampered-');
    const tamperedPath = join(dirTampered, 'office.sqlite');
    const rawTampered = new Database(tamperedPath);
    rawTampered.exec('CREATE TABLE departments (id TEXT);');
    rawTampered.pragma('user_version = 21');
    rawTampered.close();
    const tamperedBefore = sha256File(tamperedPath);
    expect(() => new OfficeDb(tamperedPath)).toThrowError(OfficeError);
    expect(sha256File(tamperedPath)).toBe(tamperedBefore);
    expect(existsSync(tamperedPath + '-wal')).toBe(false);
  });

  it('T1: initializes unified v21 schema regardless of legacy feature flags and provisions 3-person company', () => {
    const dir = makeTempDir();
    const dbPath = join(dir, 'office.sqlite');
    let clock = 1_765_700_000_000;
    const db = new OfficeDb(dbPath, () => clock, false, false, false);

    try {
      expect(db.pragma('user_version')).toEqual([{ user_version: UNIFIED_SCHEMA_VERSION }]);
      const tables = new Set(
        db.all<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
          .map(r => r.name),
      );
      expect(tables.has('departments')).toBe(false);
      for (const name of REQUIRED_V20_TABLES) {
        expect(tables.has(name), `missing v20 table ${name}`).toBe(true);
      }

      const input = sampleProvisionInput('1');
      const org = db.write(() => provisionTenant(db, 'space-1', input));

      expect(org.tenant).toEqual({
        tenantId: 'tenant-1',
        name: 'Acme 1',
        overview: 'Company 1',
        timezone: 'Asia/Shanghai',
        revision: 1,
        createdAt: new Date(clock).toISOString(),
      });
      expect(org.orgUnits).toHaveLength(3);
      expect(org.roleKinds).toHaveLength(3);
      expect(org.positions).toHaveLength(3);
      expect(org.employees).toHaveLength(3);

      const root = org.orgUnits.find(u => u.parentId === null)!;
      const od = org.orgUnits.find(u => u.systemRole === 'org_design')!;
      const rr = org.orgUnits.find(u => u.systemRole === 'rapid_response')!;
      expect(root.headEmployeeId).toBe('emp-johnny-1');
      expect(od.headEmployeeId).toBe('emp-sofia-1');
      expect(rr.headEmployeeId).toBe('emp-johnny-1'); // Johnny explicitly acting-manages rapid_response

      const headPos = org.positions.find(p => p.positionId === 'pos-head-1')!;
      const odPos = org.positions.find(p => p.positionId === 'pos-od-1')!;
      const execPos = org.positions.find(p => p.positionId === 'pos-exec-1')!;
      expect(headPos.apps).toEqual(['memory', 'office']);
      expect(odPos.apps).toEqual(['office']);
      expect(execPos.apps).toEqual(['office']);

      const johnny = org.employees.find(e => e.employeeId === 'emp-johnny-1')!;
      const sofia = org.employees.find(e => e.employeeId === 'emp-sofia-1')!;
      const tom = org.employees.find(e => e.employeeId === 'emp-tom-1')!;
      expect(johnny.isCompanyHead).toBe(true);
      expect(johnny.directSupervisorId).toBeNull();
      expect(johnny.managedUnitIds).toEqual(['unit-root-1', 'unit-rr-1']);
      expect(sofia.isCompanyHead).toBe(false);
      expect(sofia.directSupervisorId).toBe('emp-johnny-1');
      expect(sofia.managedUnitIds).toEqual(['unit-od-1']);
      expect(tom.isCompanyHead).toBe(false);
      expect(tom.directSupervisorId).toBe('emp-johnny-1');
      expect(tom.managedUnitIds).toEqual([]);

      // Idempotent replay with same operationKey + same intent
      clock += 5000;
      const replay = db.write(() => provisionTenant(db, 'space-1', input));
      expect(replay.tenant.tenantId).toBe('tenant-1');
      expect(replay.tenant.createdAt).toBe(org.tenant.createdAt);

      // Different intent with same operationKey conflicts
      expect(() =>
        db.write(() => provisionTenant(db, 'space-1', sampleProvisionInput('1', {
          tenant: { ...input.tenant, name: 'Different Name' },
        }))),
      ).toThrowError(OfficeError);

      // Different operationKey on same tenant fails with TENANT_ALREADY_EXISTS
      expect(() =>
        db.write(() => provisionTenant(db, 'space-1', { ...input, operationKey: 'prov-1-other' })),
      ).toThrowError(OfficeError);

      // Duplicate agentId across companies in same space rejected
      expect(() =>
        db.write(() =>
          provisionTenant(
            db,
            'space-1',
            sampleProvisionInput('2', {
              employees: {
                companyHead: { employeeId: 'emp-x', agentId: 'agent-johnny-1', name: 'Dup', profile: '' },
                orgDesignHead: { employeeId: 'emp-y', agentId: 'agent-y', name: 'Y', profile: '' },
                generalExecutor: { employeeId: 'emp-z', agentId: 'agent-z', name: 'Z', profile: '' },
              },
            }),
          ),
        ),
      ).toThrowError(OfficeError);
    } finally {
      db.close();
    }

    // Reopening existing v20 database succeeds seamlessly
    const reopened = new OfficeDb(dbPath, () => clock);
    try {
      const org = reopened.read(() => getOrganization(reopened, 'tenant-1'));
      expect(org.employees).toHaveLength(3);
    } finally {
      reopened.close();
    }
  });

  it('A1: enforces tenant isolation, rejects cycles/empty positions/missing roots, and supports multi-employee shared positions', () => {
    const dir = makeTempDir();
    const db = new OfficeDb(join(dir, 'office.sqlite'));
    try {
      // Two tenants sharing identical local unit/position/roleKind IDs (distinct agentIds in space)
      const sharedUnits = {
        root: { unitId: 'u-root' },
        orgDesign: { unitId: 'u-od' },
        rapidResponse: { unitId: 'u-rr' },
      };
      const sharedRks = {
        chiefRouter: { roleKindId: 'rk-chief' },
        departmentRouter: { roleKindId: 'rk-dept' },
        executor: { roleKindId: 'rk-exec' },
      };
      const sharedPos = {
        companyHead: { positionId: 'p-head' },
        orgDesignHead: { positionId: 'p-od' },
        generalExecutor: { positionId: 'p-exec' },
      };
      db.write(() =>
        provisionTenant(db, 'space-a', {
          ...sampleProvisionInput('a'),
          units: sharedUnits,
          roleKinds: sharedRks,
          positions: sharedPos,
        }),
      );
      db.write(() =>
        provisionTenant(db, 'space-a', {
          ...sampleProvisionInput('b'),
          units: sharedUnits,
          roleKinds: sharedRks,
          positions: sharedPos,
        }),
      );

      // Cycle detection & rollback
      expect(() =>
        db.write(() => {
          db.run('UPDATE org_units SET parent_id = ? WHERE tenant_id = ? AND unit_id = ?', 'u-rr', 'tenant-a', 'u-od');
          db.run('UPDATE org_units SET parent_id = ? WHERE tenant_id = ? AND unit_id = ?', 'u-od', 'tenant-a', 'u-rr');
          assertOrgInvariants(db, 'tenant-a');
        }),
      ).toThrowError(OfficeError);
      const odAfterRollback = db.read(() => getSystemUnit(db, 'tenant-a', 'org_design')!);
      expect(odAfterRollback.parent_id).toBe('u-root');

      // Empty active position rejected & rolled back
      expect(() =>
        db.write(() => {
          db.run(
            `INSERT INTO positions (tenant_id, position_id, unit_id, name, role_kind_id, brief_version, active, revision, created_at, updated_at)
             VALUES ('tenant-a', 'p-empty', 'u-rr', 'Empty Pos', 'rk-exec', 1, 1, 1, 1, 1)`,
          );
          db.run(
            `INSERT INTO position_brief_versions (tenant_id, position_id, version, brief, published_by, published_at)
             VALUES ('tenant-a', 'p-empty', 1, 'Brief', 'human', 1)`,
          );
          assertOrgInvariants(db, 'tenant-a');
        }),
      ).toThrowError(OfficeError);

      // Add Jerry to existing Tom position (1 position -> multiple employees sharing brief & apps)
      db.write(() =>
        addEmployeeToPosition(db, 'tenant-a', 'space-a', 'human', {
          operationKey: 'add-jerry',
          positionId: 'p-exec',
          employee: { employeeId: 'emp-jerry', agentId: 'agent-jerry', name: 'Jerry', profile: 'UI specialist' },
        }),
      );
      const tomGuidance = db.read(() => getTrustedGuidance(db, 'tenant-a', 'space-a', 'agent-tom-a'));
      const jerryGuidance = db.read(() => getTrustedGuidance(db, 'tenant-a', 'space-a', 'agent-jerry'));
      expect(jerryGuidance.positionId).toBe(tomGuidance.positionId);
      expect(jerryGuidance.positionBrief).toBe(tomGuidance.positionBrief);
      expect(jerryGuidance.approvedApps).toEqual(tomGuidance.approvedApps);
      expect(jerryGuidance.employeeId).not.toBe(tomGuidance.employeeId);
    } finally {
      db.close();
    }
  });

  it('derives directSupervisorId by employee_id (even with duplicate names), checks delegation & acting management', () => {
    const dir = makeTempDir();
    const db = new OfficeDb(join(dir, 'office.sqlite'));
    try {
      db.write(() => provisionTenant(db, 'space-1', sampleProvisionInput('1')));
      installOffice(db, 'tenant-1', 'emp-johnny-1', 'agent-johnny-1');
      installOffice(db, 'tenant-1', 'emp-sofia-1', 'agent-sofia-1');
      installOffice(db, 'tenant-1', 'emp-tom-1', 'agent-tom-1');

      const johnny = db.read(() => db.employee(db.chief('tenant-1').tenant_id, 'emp-johnny-1'));
      const sofia = db.read(() => db.employee('tenant-1', 'emp-sofia-1'));
      const tom = db.read(() => db.employee('tenant-1', 'emp-tom-1'));

      // Initial 3-person state: Johnny heads root & acting-manages rapid_response
      expect(db.read(() => listRootDelegationCandidates(db, johnny).map(c => c.employeeId))).toEqual([
        'emp-tom-1',
      ]);
      expect(db.read(() => canDelegateRootTask(db, johnny, 'emp-tom-1'))).toBe(true);
      expect(db.read(() => canDelegateRootTask(db, johnny, 'emp-sofia-1'))).toBe(false);
      expect(db.read(() => canDelegateRootTask(db, johnny, 'emp-sofia-1', true))).toBe(true);
      expect(db.read(() => canDelegateRootTask(db, johnny, 'emp-johnny-1'))).toBe(false);
      // Single-person org_design has 0 child delegation candidates
      expect(db.read(() => listChildDelegationCandidates(db, sofia))).toEqual([]);
      expect(db.read(() => listChildDelegationCandidates(db, tom))).toEqual([]);
      expect(db.read(() => getEffectiveApproverForEmployee(db, 'tenant-1', 'emp-johnny-1'))).toEqual({ kind: 'human' });
      expect(db.read(() => getEffectiveApproverForEmployee(db, 'tenant-1', 'emp-tom-1'))).toMatchObject({
        kind: 'employee',
        employeeId: 'emp-johnny-1',
      });
      expect(db.read(() => readableOrgUnitIds(db, johnny))).toEqual(['unit-root-1', 'unit-rr-1']);
      expect(db.read(() => readableOrgUnitIds(db, sofia))).toEqual(['unit-od-1', 'unit-root-1']);
      expect(db.read(() => readableOrgUnitIds(db, tom))).toEqual(['unit-root-1', 'unit-rr-1']);

      // Revoking Tom's Office installation immediately blocks root & child delegation to Tom
      db.write(() =>
        db.revokeInstallation({
          tenantId: 'tenant-1',
          employeeId: 'emp-tom-1',
          agentId: 'agent-tom-1',
          installationId: 'office',
          incarnationId: 'inc-emp-tom-1-1',
          grantId: 'grant-emp-tom-1-1',
        }),
      );
      expect(db.read(() => canDelegateRootTask(db, johnny, 'emp-tom-1'))).toBe(false);
      db.write(() =>
        db.restoreInstallation(
          {
            tenantId: 'tenant-1',
            employeeId: 'emp-tom-1',
            agentId: 'agent-tom-1',
            installationId: 'office',
            incarnationId: 'inc-emp-tom-1-1',
            grantId: 'grant-emp-tom-1-2',
          },
          'grant-emp-tom-1-1',
        ),
      );
      expect(db.read(() => canDelegateRootTask(db, johnny, 'emp-tom-1'))).toBe(true);

      // Create F02 Delivery department (Alex head, Lin & Kai executors; Lin intentionally named "Johnny" to prove ID comparison)
      db.write(() =>
        createUnitWithStaff(db, 'tenant-1', 'space-1', 'human', {
          operationKey: 'add-delivery',
          unitId: 'unit-delivery',
          name: '交付部',
          charterBody: '### 部门使命\n交付部负责客户交付。\n### 工作职责\n执行与验收。\n### 决策权限\n部门内决定。\n### 协作边界\n仅限本部门。\n### 升级条件\n超界找公司负责人。',
          positionId: 'pos-delivery-head',
          positionName: '交付负责人',
          positionBrief: '### 专业要求\n管理交付。\n### 工作职责\n统筹。\n### 决策范围\n部门内。\n### 升级条件\n超限升级。',
          employee: { employeeId: 'emp-alex', agentId: 'agent-alex', name: 'Alex', profile: '' },
        }),
      );
      installOffice(db, 'tenant-1', 'emp-alex', 'agent-alex');

      db.write(() =>
        addPositionWithStaff(db, 'tenant-1', 'space-1', 'human', {
          operationKey: 'add-delivery-exec',
          unitId: 'unit-delivery',
          positionId: 'pos-delivery-exec',
          name: '交付专员',
          brief: '### 专业要求\n执行交付。\n### 工作职责\n交付。\n### 决策范围\n任务内。\n### 升级条件\n找主管。',
          employee: { employeeId: 'emp-lin', agentId: 'agent-lin', name: 'Johnny', profile: 'Same name test' },
        }),
      );
      installOffice(db, 'tenant-1', 'emp-lin', 'agent-lin');

      const alex = db.read(() => db.employee('tenant-1', 'emp-alex'));
      // Alex's supervisor is Johnny; Lin's supervisor is Alex (not skipped even if Alex were also named Johnny)
      expect(db.read(() => getDirectSupervisor(db, 'tenant-1', 'emp-lin')?.employee_id)).toBe('emp-alex');
      // Johnny can delegate root task to Alex, Sofia, Tom — NOT Lin!
      expect(db.read(() => canDelegateRootTask(db, johnny, 'emp-alex'))).toBe(true);
      expect(db.read(() => canDelegateRootTask(db, johnny, 'emp-lin'))).toBe(false);
      // Alex can delegate child task to Lin
      expect(db.read(() => canDelegateChildTask(db, alex, 'emp-lin'))).toBe(true);
      expect(db.read(() => canManageOrgUnit(db, johnny, 'unit-delivery'))).toBe(false);
      expect(db.read(() => canManageOrgUnit(db, alex, 'unit-delivery'))).toBe(true);

      // End Johnny's acting management of rapid_response by hiring dedicated head Sam
      db.write(() =>
        addPositionWithStaff(db, 'tenant-1', 'space-1', 'human', {
          operationKey: 'add-rr-head',
          unitId: 'unit-rr-1',
          positionId: 'pos-rr-head',
          name: '快速响应负责人',
          brief: '### 专业要求\n快速响应统筹。\n### 工作职责\n统筹。\n### 决策范围\n部内。\n### 升级条件\n找公司负责人。',
          roleKindId: 'rk-dept-1',
          employee: { employeeId: 'emp-sam', agentId: 'agent-sam', name: 'Sam', profile: '' },
        }),
      );
      installOffice(db, 'tenant-1', 'emp-sam', 'agent-sam');
      const rrBefore = db.read(() => getSystemUnit(db, 'tenant-1', 'rapid_response')!);
      db.write(() =>
        setUnitHead(db, 'tenant-1', 'space-1', 'human', {
          operationKey: 'handoff-rr-to-sam',
          unitId: 'unit-rr-1',
          headEmployeeId: 'emp-sam',
          expectedUnitRevision: rrBefore.revision,
        }),
      );

      // After ending acting management:
      expect(db.read(() => getDirectSupervisor(db, 'tenant-1', 'emp-tom-1')?.employee_id)).toBe('emp-sam');
      expect(db.read(() => canDelegateRootTask(db, johnny, 'emp-tom-1'))).toBe(false);
      expect(db.read(() => canDelegateRootTask(db, johnny, 'emp-sam'))).toBe(true);
      const sam = db.read(() => db.employee('tenant-1', 'emp-sam'));
      expect(db.read(() => canDelegateChildTask(db, sam, 'emp-tom-1'))).toBe(true);
      expect(db.read(() => getManagedUnits(db, 'tenant-1', 'emp-johnny-1').map(u => u.unit_id))).toEqual(['unit-root-1']);
      expect(db.read(() => readableOrgUnitIds(db, johnny))).toEqual(['unit-root-1']);
    } finally {
      db.close();
    }
  });

  it('T5: RoleKind switching, shared RoleKind publishing, Position.brief publishing, deactivation guard & trusted guidance', () => {
    const dir = makeTempDir();
    const db = new OfficeDb(join(dir, 'office.sqlite'));
    try {
      db.write(() => provisionTenant(db, 'space-1', sampleProvisionInput('1')));
      const johnnyBefore = db.read(() => db.employee('tenant-1', 'emp-johnny-1'));

      // Create Entrepreneur custom RoleKind (only company head or Owner)
      db.write(() =>
        createRoleKind(db, 'tenant-1', 'space-1', 'employee:emp-johnny-1', {
          operationKey: 'create-entrepreneur',
          roleKindId: 'rk-entrepreneur',
          name: 'Entrepreneur',
          instruction: 'Entrepreneur instruction v1',
          workLoop: 'Entrepreneur work loop v1',
        }),
      );

      // Ordinary executor cannot create RoleKind
      expect(() =>
        db.write(() =>
          createRoleKind(db, 'tenant-1', 'space-1', 'employee:emp-tom-1', {
            operationKey: 'forbidden-rk',
            roleKindId: 'rk-bad',
            name: 'Bad',
            instruction: 'x',
            workLoop: 'y',
          }),
        ),
      ).toThrowError(OfficeError);

      // Switch companyHead position from Chief Router -> Entrepreneur
      db.write(() =>
        changePositionRoleKind(db, 'tenant-1', 'space-1', 'human', 'pos-head-1', {
          operationKey: 'switch-entrepreneur',
          expectedRevision: 1,
          roleKindId: 'rk-entrepreneur',
        }),
      );

      const johnnyAfterSwitch = db.read(() => db.employee('tenant-1', 'emp-johnny-1'));
      expect(johnnyAfterSwitch.my_role_revision).toBeGreaterThan(johnnyBefore.my_role_revision);
      const johnnyGuidance = db.read(() => getTrustedGuidance(db, 'tenant-1', 'space-1', 'agent-johnny-1'));
      expect(johnnyGuidance.roleKindId).toBe('rk-entrepreneur');
      expect(johnnyGuidance.roleKindName).toBe('Entrepreneur');
      expect(johnnyGuidance.roleKindCode).toBeNull();
      expect(johnnyGuidance.roleInstruction).toBe('Entrepreneur instruction v1');
      expect(johnnyGuidance.workLoop).toBe('Entrepreneur work loop v1');
      expect(johnnyGuidance.approvedApps).toEqual(['memory', 'office']); // Memory stays on companyHead position
      expect(db.read(() => isCompanyHead(db, johnnyAfterSwitch))).toBe(true);
      expect(db.read(() => getManagedUnits(db, 'tenant-1', 'emp-johnny-1').map(u => u.unit_id))).toEqual(['unit-root-1', 'unit-rr-1']);

      // Now rk-chief-1 is unreferenced and can be deactivated; rk-executor is still referenced and cannot!
      expect(() =>
        db.write(() =>
          deactivateRoleKind(db, 'tenant-1', 'space-1', 'human', 'rk-exec-1', {
            operationKey: 'deact-exec',
            expectedRevision: 1,
          }),
        ),
      ).toThrowError(OfficeError);
      const deactChief = db.write(() =>
        deactivateRoleKind(db, 'tenant-1', 'space-1', 'human', 'rk-chief-1', {
          operationKey: 'deact-chief',
          expectedRevision: 1,
        }),
      );
      expect(deactChief.active).toBe(false);

      // Publish shared RoleKind v2 -> bumps my_role_revision for referencing employees (Tom)
      const tomBefore = db.read(() => db.employee('tenant-1', 'emp-tom-1'));
      db.write(() =>
        publishRoleKindVersion(db, 'tenant-1', 'space-1', 'human', 'rk-exec-1', {
          operationKey: 'pub-exec-v2',
          expectedRevision: 1,
          name: 'Executor',
          instruction: 'Executor instruction v2',
          workLoop: 'Executor work loop v2',
        }),
      );
      const tomGuidance = db.read(() => getTrustedGuidance(db, 'tenant-1', 'space-1', 'agent-tom-1'));
      expect(tomGuidance.roleKindVersion).toBe(2);
      expect(tomGuidance.roleInstruction).toBe('Executor instruction v2');
      expect(tomGuidance.myRoleRevision).toBeGreaterThan(tomBefore.my_role_revision);

      // Publish Position.brief v2
      db.write(() =>
        publishPositionBrief(db, 'tenant-1', 'space-1', 'employee:emp-johnny-1', 'pos-exec-1', {
          operationKey: 'pub-brief-v2',
          expectedRevision: 1,
          brief: '### 专业要求\nUpdated brief v2',
        }),
      );
      const tomGuidanceAfterBrief = db.read(() => getTrustedGuidance(db, 'tenant-1', 'space-1', 'agent-tom-1'));
      expect(tomGuidanceAfterBrief.briefVersion).toBe(2);
      expect(tomGuidanceAfterBrief.positionBrief).toContain('Updated brief v2');
      expect(tomGuidanceAfterBrief.myRoleRevision).toBeGreaterThan(tomGuidance.myRoleRevision);

      // Personal approved app_request for current position appears in approvedApps; unapproved/stale does not
      db.write(() => {
        db.run(
          `INSERT INTO app_requests (tenant_id, request_id, employee_id, app_id, position_id, reason, state,
            decided_by_kind, decided_by_employee_id, decided_at, created_at, updated_at)
           VALUES ('tenant-1', 'req-1', 'emp-tom-1', 'db-client', 'pos-exec-1', 'Need DB read', 'approved',
            'employee', 'emp-johnny-1', 100, 90, 100)`,
        );
        db.run(
          `INSERT INTO app_requests (tenant_id, request_id, employee_id, app_id, position_id, reason, state,
            created_at, updated_at)
           VALUES ('tenant-1', 'req-2', 'emp-tom-1', 'pending-app', 'pos-exec-1', 'Pending', 'pending_approval',
            90, 90)`,
        );
      });
      const tomApps = db.read(() => getTrustedGuidance(db, 'tenant-1', 'space-1', 'agent-tom-1').approvedApps);
      expect(tomApps).toEqual(['db-client', 'office']);

      // Company edits update the authorized role source and preserve managed units.
      db.write(() =>
        editCompany(db, 'tenant-1', 'space-1', {
          operationKey: 'edit-co',
          expectedRevision: 1,
          name: 'Acme Renamed',
          overview: 'New mission',
        }),
      );
      const guidance = db.read(() => getTrustedGuidance(db, 'tenant-1', 'space-1', 'agent-johnny-1'));
      expect(guidance).toMatchObject({companyName:'Acme Renamed',companyOverview:'New mission',employeeName:'Johnny',
        directSupervisorName:null,positionName:'公司负责人'});
      expect(guidance.managedUnitNames).toHaveLength(2);
    } finally {
      db.close();
    }
  });

  it('T1/WAL-guard: verifies closed/live WAL spaces claiming v20 with O(1) scan and zero writes', () => {
    // 1. Cleanly closed WAL-mode legacy DB masquerading user_version = 21 (legacy departments/employees.role)
    const dirClosedWalV20 = makeTempDir('legacy-wal-v20-closed-');
    const closedWalV20Path = join(dirClosedWalV20, 'office.sqlite');
    const rawClosed = new Database(closedWalV20Path);
    rawClosed.pragma('journal_mode = WAL');
    rawClosed.exec(`
      CREATE TABLE tenants (tenant_id TEXT PRIMARY KEY);
      CREATE TABLE departments (tenant_id TEXT NOT NULL, department_id TEXT NOT NULL);
      CREATE TABLE employees (tenant_id TEXT NOT NULL, employee_id TEXT NOT NULL, role TEXT NOT NULL);
    `);
    rawClosed.pragma('user_version = 21');
    rawClosed.close();

    const closedBefore = snapshotDirState(dirClosedWalV20);
    expect(closedBefore.map(f => f.name)).toEqual(['office.sqlite']);
    expect(() => assertCompatibleDatabaseFile(closedWalV20Path)).toThrowError(OfficeError);
    expect(() => new OfficeDb(closedWalV20Path)).toThrowError(OfficeError);
    expect(snapshotDirState(dirClosedWalV20)).toEqual(closedBefore);

    // 2. Live uncheckpointed WAL where main is legacy departments (v5), and -wal sets PRAGMA user_version = 21 (same schema_cookie!)
    const dirLiveWalMask = makeTempDir('legacy-wal-v20-same-cookie-');
    const liveWalMaskPath = join(dirLiveWalMask, 'office.sqlite');
    const rawMask = new Database(liveWalMaskPath);
    rawMask.pragma('journal_mode = WAL');
    rawMask.pragma('wal_autocheckpoint = 0');
    rawMask.exec(`
      CREATE TABLE tenants (tenant_id TEXT PRIMARY KEY);
      CREATE TABLE departments (tenant_id TEXT NOT NULL, department_id TEXT NOT NULL);
      CREATE TABLE employees (tenant_id TEXT NOT NULL, employee_id TEXT NOT NULL, role TEXT NOT NULL);
      PRAGMA user_version = 5;
    `);
    rawMask.pragma('wal_checkpoint(TRUNCATE)');
    rawMask.pragma('user_version = 21');
    const maskCopyDir = makeTempDir('legacy-wal-v20-same-cookie-sealed-');
    const maskCopyPath = join(maskCopyDir, 'office.sqlite');
    copyFileSync(liveWalMaskPath, maskCopyPath);
    copyFileSync(liveWalMaskPath + '-wal', maskCopyPath + '-wal');
    rawMask.close();

    const maskBefore = snapshotDirState(maskCopyDir);
    expect(() => assertCompatibleDatabaseFile(maskCopyPath)).toThrowError(OfficeError);
    expect(() => new OfficeDb(maskCopyPath)).toThrowError(OfficeError);
    expect(snapshotDirState(maskCopyDir)).toEqual(maskBefore);

    // 3. Live uncheckpointed WAL containing legacy DDL + PRAGMA user_version = 21 (changed schema_cookie in -wal!)
    const dirLiveWalDdl = makeTempDir('legacy-wal-v20-ddl-');
    const liveWalDdlPath = join(dirLiveWalDdl, 'office.sqlite');
    const rawDdl = new Database(liveWalDdlPath);
    rawDdl.pragma('journal_mode = WAL');
    rawDdl.pragma('wal_autocheckpoint = 0');
    rawDdl.exec('CREATE TABLE placeholder (id TEXT);');
    rawDdl.pragma('wal_checkpoint(TRUNCATE)');
    rawDdl.exec('CREATE TABLE departments (tenant_id TEXT NOT NULL); CREATE TABLE employees (id TEXT, role TEXT);');
    rawDdl.pragma('user_version = 21');
    const ddlCopyDir = makeTempDir('legacy-wal-v20-ddl-sealed-');
    const ddlCopyPath = join(ddlCopyDir, 'office.sqlite');
    copyFileSync(liveWalDdlPath, ddlCopyPath);
    copyFileSync(liveWalDdlPath + '-wal', ddlCopyPath + '-wal');
    rawDdl.close();

    const ddlBefore = snapshotDirState(ddlCopyDir);
    expect(() => assertCompatibleDatabaseFile(ddlCopyPath)).toThrowError(OfficeError);
    expect(() => new OfficeDb(ddlCopyPath)).toThrowError(OfficeError);
    expect(snapshotDirState(ddlCopyDir)).toEqual(ddlBefore);

    // 4. Unversioned (user_version = 0) WAL-mode DB with existing tables (both checkpointed and uncheckpointed)
    const dirUnversionedWal = makeTempDir('unversioned-wal-');
    const unversionedWalPath = join(dirUnversionedWal, 'office.sqlite');
    const rawUnver = new Database(unversionedWalPath);
    rawUnver.pragma('journal_mode = WAL');
    rawUnver.exec('CREATE TABLE someone_elses_table (id TEXT);');
    rawUnver.close();
    const unverBefore = snapshotDirState(dirUnversionedWal);
    expect(() => new OfficeDb(unversionedWalPath)).toThrowError(OfficeError);
    expect(snapshotDirState(dirUnversionedWal)).toEqual(unverBefore);

    // 5. Large multi-frame WAL (> 500 frames) with latest committed Page 1 setting user_version = 19 -> O(1) scan rejects with zero writes
    const dirLargeWal = makeTempDir('large-wal-');
    const largeWalPath = join(dirLargeWal, 'office.sqlite');
    const rawLarge = new Database(largeWalPath);
    rawLarge.pragma('journal_mode = WAL');
    rawLarge.pragma('wal_autocheckpoint = 0');
    rawLarge.exec('CREATE TABLE pad (id INTEGER PRIMARY KEY, payload TEXT);');
    rawLarge.pragma('wal_checkpoint(TRUNCATE)');
    const insertPad = rawLarge.prepare('INSERT INTO pad (payload) VALUES (?)');
    const bigText = 'x'.repeat(2500);
    const bulkInsert = rawLarge.transaction(() => {
      for (let i = 0; i < 650; i++) insertPad.run(bigText);
    });
    bulkInsert();
    rawLarge.pragma('user_version = 19');
    expect(lstatSync(largeWalPath + '-wal').size).toBeGreaterThan(2_000_000);
    const largeCopyDir = makeTempDir('large-wal-sealed-');
    const largeCopyPath = join(largeCopyDir, 'office.sqlite');
    copyFileSync(largeWalPath, largeCopyPath);
    copyFileSync(largeWalPath + '-wal', largeCopyPath + '-wal');
    rawLarge.close();

    const largeBefore = snapshotDirState(largeCopyDir);
    expect(() => assertCompatibleDatabaseFile(largeCopyPath)).toThrowError(OfficeError);
    expect(() => new OfficeDb(largeCopyPath)).toThrowError(OfficeError);
    expect(snapshotDirState(largeCopyDir)).toEqual(largeBefore);

    // 6. Uncheckpointed legacy v20 WAL (both 4KB main and truncated 0-byte main + -wal) -> rejected with zero writes!
    const dirZeroLegacy = makeTempDir('zero-main-legacy-wal-');
    const zeroLegacyPath = join(dirZeroLegacy, 'office.sqlite');
    const rawZeroLegacy = new Database(zeroLegacyPath);
    rawZeroLegacy.pragma('journal_mode = WAL');
    rawZeroLegacy.pragma('wal_autocheckpoint = 0');
    rawZeroLegacy.exec('CREATE TABLE departments (tenant_id TEXT);');
    rawZeroLegacy.pragma('user_version = 21');
    const zeroLegacySealedDir = makeTempDir('zero-main-legacy-wal-sealed-');
    const zeroLegacySealedPath = join(zeroLegacySealedDir, 'office.sqlite');
    copyFileSync(zeroLegacyPath, zeroLegacySealedPath);
    copyFileSync(zeroLegacyPath + '-wal', zeroLegacySealedPath + '-wal');

    const truncDir = makeTempDir('trunc-main-legacy-wal-');
    const truncPath = join(truncDir, 'office.sqlite');
    writeFileSync(truncPath, Buffer.alloc(0));
    copyFileSync(zeroLegacyPath + '-wal', truncPath + '-wal');
    rawZeroLegacy.close();

    expect(lstatSync(zeroLegacySealedPath).size).toBe(4096);
    const zeroLegacyBefore = snapshotDirState(zeroLegacySealedDir);
    expect(() => assertCompatibleDatabaseFile(zeroLegacySealedPath)).toThrowError(OfficeError);
    expect(() => new OfficeDb(zeroLegacySealedPath)).toThrowError(OfficeError);
    expect(snapshotDirState(zeroLegacySealedDir)).toEqual(zeroLegacyBefore);

    expect(lstatSync(truncPath).size).toBe(0);
    const truncBefore = snapshotDirState(truncDir);
    expect(() => assertCompatibleDatabaseFile(truncPath)).toThrowError(OfficeError);
    expect(() => new OfficeDb(truncPath)).toThrowError(OfficeError);
    expect(snapshotDirState(truncDir)).toEqual(truncBefore);

    // 7. Valid v21 DB created purely in uncheckpointed WAL (zero-byte main AND checkpointed+extra-WAL) opens cleanly
    const dirValidWal = makeTempDir('valid-wal-v20-');
    const validWalPath = join(dirValidWal, 'office.sqlite');
    const rawValid = new Database(validWalPath);
    rawValid.pragma('journal_mode = WAL');
    rawValid.pragma('wal_autocheckpoint = 0');
    rawValid.exec(SCHEMA);
    rawValid.pragma(`user_version = ${UNIFIED_SCHEMA_VERSION}`);
    const validCopyDir = makeTempDir('valid-wal-v20-sealed-');
    const validCopyPath = join(validCopyDir, 'office.sqlite');
    copyFileSync(validWalPath, validCopyPath);
    copyFileSync(validWalPath + '-wal', validCopyPath + '-wal');
    rawValid.close();

    assertCompatibleDatabaseFile(validCopyPath);
    const openedValid = new OfficeDb(validCopyPath);
    try {
      expect(openedValid.pragma('user_version')).toEqual([{ user_version: UNIFIED_SCHEMA_VERSION }]);
    } finally {
      openedValid.close();
    }
  });

  it('M2: transferEmployeePosition enforces no-empty-position invariant, reconfirms uncovered apps, and preserves history', () => {
    const dir = makeTempDir('transfer-v20-');
    const db = new OfficeDb(join(dir, 'office.sqlite'));
    try {
      db.write(() => provisionTenant(db, 'space-1', sampleProvisionInput('1')));
      installOffice(db, 'tenant-1', 'emp-johnny-1', 'agent-johnny-1');
      db.write(() =>
        addEmployeeToPosition(db, 'tenant-1', 'space-1', 'human', {
          operationKey: 'hire-jerry',
          positionId: 'pos-exec-1',
          employee: { employeeId: 'emp-jerry', agentId: 'agent-jerry', name: 'Jerry', profile: '' },
        }),
      );
      db.write(() =>
        createUnitWithStaff(db, 'tenant-1', 'space-1', 'human', {
          operationKey: 'create-delivery',
          unitId: 'unit-delivery',
          name: '交付部',
          charterBody: '### 部门使命\n交付。\n### 工作职责\n执行。\n### 决策权限\n部门内。\n### 协作边界\n本部门。\n### 升级条件\n升级。',
          positionId: 'pos-del-head',
          positionName: '交付负责人',
          positionBrief: '### 专业要求\n统筹。\n### 工作职责\n负责。\n### 决策范围\n部门。\n### 升级条件\n升级。',
          employee: { employeeId: 'emp-alex', agentId: 'agent-alex', name: 'Alex', profile: '' },
        }),
      );
      installOffice(db, 'tenant-1', 'emp-alex', 'agent-alex');
      db.write(() =>
        addPositionWithStaff(db, 'tenant-1', 'space-1', 'human', {
          operationKey: 'create-del-exec',
          unitId: 'unit-delivery',
          positionId: 'pos-del-exec',
          name: '交付专员',
          brief: '### 专业要求\n交付。\n### 工作职责\n执行。\n### 决策范围\n任务内。\n### 升级条件\n找主管。',
          apps: ['office', 'figma'],
          employee: { employeeId: 'emp-lin', agentId: 'agent-lin', name: 'Lin', profile: '' },
        }),
      );

      // Cannot transfer Sofia when she is the sole active employee in pos-od-1
      const sofiaBefore = db.read(() => db.employee('tenant-1', 'emp-sofia-1'));
      expect(() =>
        db.write(() =>
          transferEmployeePosition(db, 'tenant-1', 'space-1', 'human', 'emp-sofia-1', {
            operationKey: 'vacate-sofia',
            targetPositionId: 'pos-del-exec',
            expectedEmployeeRevision: sofiaBefore.revision,
          }),
        ),
      ).toThrowError(OfficeError);

      // Tom holds personal approvals for 'figma' (covered by pos-del-exec) and 'db-client' (NOT covered by pos-del-exec)
      db.write(() => {
        db.run(
          `INSERT INTO app_requests (tenant_id, request_id, employee_id, app_id, position_id, reason, state,
             decided_by_kind, decided_by_employee_id, decision_reason, decided_at, created_at, updated_at)
           VALUES ('tenant-1', 'req-tom-figma', 'emp-tom-1', 'figma', 'pos-exec-1', 'UI inspect', 'approved',
             'employee', 'emp-johnny-1', 'Approved in RR', 100, 90, 100)`,
        );
        db.run(
          `INSERT INTO app_requests (tenant_id, request_id, employee_id, app_id, position_id, reason, state,
             decided_by_kind, decided_by_employee_id, decision_reason, decided_at, created_at, updated_at)
           VALUES ('tenant-1', 'req-tom-db', 'emp-tom-1', 'db-client', 'pos-exec-1', 'Read reporting DB', 'approved',
             'employee', 'emp-johnny-1', 'Approved in RR', 105, 95, 105)`,
        );
      });

      const tomBefore = db.read(() => db.employee('tenant-1', 'emp-tom-1'));
      // Cross-unit transfer without bilateral/LCA evidence is rejected
      expect(() =>
        db.write(() =>
          transferEmployeePosition(db, 'tenant-1', 'space-1', 'employee:emp-johnny-1', 'emp-tom-1', {
            operationKey: 'transfer-without-evidence',
            targetPositionId: 'pos-del-exec',
            expectedEmployeeRevision: tomBefore.revision,
          }),
        ),
      ).toThrowError(OfficeError);

      // Bilateral shared confirmation task signed off by Johnny (outgoing unit head) and Alex (incoming unit head)
      const sharedConfirm = db.write(() => {
        const johnnyRow = db.employee('tenant-1', 'emp-johnny-1');
        const alexRow = db.employee('tenant-1', 'emp-alex');
        const created = createTask(db, johnnyRow, {
          operationKey: 'create-tom-transfer-confirm',
          title: 'Confirm Tom transfer to Delivery',
          brief: 'Both outgoing and incoming heads confirm Tom moves to Delivery.',
          internalOnly: true,
          assignee: { entity_type: 'employee', id: 'emp-alex' },
        });
        const submitted = updateTask(db, alexRow, created, {
          kind: 'submit_work',
          operationKey: 'sub-tom-transfer-confirm',
          result: 'Delivery head agrees to receive Tom.',
          links: [
            { entity_type: 'employee', id: 'emp-tom-1' },
            { entity_type: 'org_unit', id: 'unit-rr-1' },
            { entity_type: 'org_unit', id: 'unit-delivery' },
          ],
        });
        return updateTask(db, johnnyRow, submitted, {
          kind: 'review_work',
          operationKey: 'acc-tom-transfer-confirm',
          decision: 'accept',
        });
      });

      const transferred = db.write(() =>
        transferEmployeePosition(db, 'tenant-1', 'space-1', 'employee:emp-johnny-1', 'emp-tom-1', {
          operationKey: 'transfer-tom-to-del',
          targetPositionId: 'pos-del-exec',
          expectedEmployeeRevision: tomBefore.revision,
          evidence: {
            kind: 'bilateral',
            sourceTaskId: sharedConfirm.taskId,
            expectedSourceTaskRevision: sharedConfirm.revision,
            targetTaskId: sharedConfirm.taskId,
            expectedTargetTaskRevision: sharedConfirm.revision,
          },
        }),
      );
      expect(transferred.evidenceKind).toBe('bilateral');
      expect(transferred.evidenceTaskIds).toEqual([sharedConfirm.taskId]);
      expect(transferred.positionId).toBe('pos-del-exec');
      expect(transferred.previousPositionId).toBe('pos-exec-1');
      expect(transferred.unitId).toBe('unit-delivery');
      expect(transferred.previousUnitId).toBe('unit-rr-1');
      expect(transferred.coveredByNewPositionAppIds).toEqual(['figma']);
      expect(transferred.reconfirmationRequiredAppIds).toEqual(['db-client']);

      const tomAfter = db.read(() => db.employee('tenant-1', 'emp-tom-1'));
      expect(tomAfter.position_id).toBe('pos-del-exec');
      expect(tomAfter.my_role_revision).toBeGreaterThan(tomBefore.my_role_revision);

      // Historical approval decisions remain intact in app_requests; db-client has a fresh needs_reconfirmation linked to prior_approval_id
      const oldDbReq = db.read(() =>
        db.get<{ state: string; decided_by_employee_id: string | null; decision_reason: string | null }>(
          'SELECT state, decided_by_employee_id, decision_reason FROM app_requests WHERE tenant_id = ? AND request_id = ?',
          'tenant-1',
          'req-tom-db',
        ),
      )!;
      expect(oldDbReq).toEqual({
        state: 'superseded_by_transfer',
        decided_by_employee_id: 'emp-johnny-1',
        decision_reason: 'Approved in RR',
      });

      const newDbReq = db.read(() =>
        db.get<{ state: string; prior_approval_id: string | null; reason: string; position_id: string }>(
          "SELECT state, prior_approval_id, reason, position_id FROM app_requests WHERE tenant_id = ? AND employee_id = ? AND app_id = 'db-client' AND state = 'needs_reconfirmation'",
          'tenant-1',
          'emp-tom-1',
        ),
      )!;
      expect(newDbReq).toEqual({
        state: 'needs_reconfirmation',
        prior_approval_id: 'req-tom-db',
        reason: 'Read reporting DB',
        position_id: 'pos-del-exec',
      });

      // Trusted guidance immediately uses new position brief, figma via new position, and blocks db-client until reconfirmed!
      const guidanceAfter = db.read(() => getTrustedGuidance(db, 'tenant-1', 'space-1', 'agent-tom-1'));
      expect(guidanceAfter.unitId).toBe('unit-delivery');
      expect(guidanceAfter.positionId).toBe('pos-del-exec');
      expect(guidanceAfter.approvedApps).toEqual(['figma', 'office']);
    } finally {
      db.close();
    }
  });

  it('M2: unit_handoffs auto-creates internal handoff Tasks, enforces completion before apply, and leaves unrelated units unchanged', () => {
    const dir = makeTempDir('handoff-v20-');
    const db = new OfficeDb(join(dir, 'office.sqlite'));
    try {
      db.write(() => provisionTenant(db, 'space-1', sampleProvisionInput('1')));
      for (const [emp, agent] of [
        ['emp-johnny-1', 'agent-johnny-1'],
        ['emp-sofia-1', 'agent-sofia-1'],
        ['emp-tom-1', 'agent-tom-1'],
      ] as const) {
        installOffice(db, 'tenant-1', emp, agent);
      }

      // Hire Alice into rapid_response (new head candidate) and Bob into org_design (parallel second unit)
      db.write(() =>
        addPositionWithStaff(db, 'tenant-1', 'space-1', 'human', {
          operationKey: 'hire-alice',
          unitId: 'unit-rr-1',
          positionId: 'pos-rr-head',
          name: '快速响应负责人',
          brief: '### 专业要求\n快速响应。\n### 工作职责\n统筹。\n### 决策范围\n部内。\n### 升级条件\n升级。',
          roleKindId: 'rk-dept-1',
          employee: { employeeId: 'emp-alice', agentId: 'agent-alice', name: 'Alice', profile: '' },
        }),
      );
      installOffice(db, 'tenant-1', 'emp-alice', 'agent-alice');

      // Seed a pending approval request for Tom so we verify acting manager -> Alice changes effective approver
      db.write(() =>
        db.run(
          `INSERT INTO app_requests (tenant_id, request_id, employee_id, app_id, position_id, reason, state, created_at, updated_at)
           VALUES ('tenant-1', 'req-tom-pend', 'emp-tom-1', 'notebook', 'pos-exec-1', 'Need notes', 'pending_approval', 100, 100)`,
        ),
      );
      expect(db.read(() => getEffectiveApproverForEmployee(db, 'tenant-1', 'emp-tom-1'))).toMatchObject({
        kind: 'employee',
        employeeId: 'emp-johnny-1',
      });

      const rrBefore = db.read(() => getSystemUnit(db, 'tenant-1', 'rapid_response')!);
      const handoff = db.write(() =>
        initiateUnitHandoff(db, 'tenant-1', 'space-1', 'human', {
          operationKey: 'init-rr-handoff',
          unitId: 'unit-rr-1',
          incomingEmployeeId: 'emp-alice',
          expectedUnitRevision: rrBefore.revision,
          reason: 'Transfer acting rapid_response head from Johnny to Alice',
          coordinationEmployeeIds: ['emp-tom-1'],
        }),
      );
      expect(handoff.state).toBe('preparing');
      expect(handoff.outgoingEmployeeId).toBe('emp-johnny-1');
      expect(handoff.incomingEmployeeId).toBe('emp-alice');
      expect(handoff.tasks.map(t => t.duty)).toEqual(['outgoing', 'incoming', 'coordination']);
      expect(handoff.readiness.readyToApply).toBe(false);
      expect(handoff.readiness.incomingHasOfficeInstallation).toBe(true);
      const outgoingTask = handoff.tasks.find(t => t.duty === 'outgoing')!;
      const incomingTask = handoff.tasks.find(t => t.duty === 'incoming')!;
      const coordTask = handoff.tasks.find(t => t.duty === 'coordination')!;
      expect(handoff.readiness.unacceptedRequiredTaskIds).toEqual([outgoingTask.taskId, incomingTask.taskId]);
      expect(db.read(() => isRequiredUnitHandoffTask(db, 'tenant-1', outgoingTask.taskId))).toBe(true);
      expect(db.read(() => isRequiredUnitHandoffTask(db, 'tenant-1', incomingTask.taskId))).toBe(true);
      expect(db.read(() => isRequiredUnitHandoffTask(db, 'tenant-1', coordTask.taskId))).toBe(false);
      for (const taskRef of handoff.tasks) {
        expect(taskRef.assigneeId).not.toBe(taskRef.reviewerId);
        expect(taskRef.status).toBe('assigned');
      }
      // Outbox wake notifications created for outgoing, incoming, coordination tasks
      const outboxTasks = db.read(() =>
        db.all<{ employee_id: string; subject_id: string }>(
          "SELECT employee_id, subject_id FROM outbox WHERE tenant_id = 'tenant-1' AND subject_type = 'task'",
        ),
      );
      expect(new Set(outboxTasks.map(r => r.employee_id))).toEqual(new Set(['emp-johnny-1', 'emp-alice', 'emp-tom-1']));

      // Head is still Johnny while handoff is preparing
      expect(db.read(() => getSystemUnit(db, 'tenant-1', 'rapid_response')!.head_employee_id)).toBe('emp-johnny-1');

      // applyUnitHandoff rejects while required tasks are not accepted
      expect(() =>
        db.write(() =>
          applyUnitHandoff(db, 'tenant-1', 'space-1', 'human', handoff.handoffId, {
            operationKey: 'apply-early',
            expectedHandoffRevision: handoff.revision,
            expectedUnitRevision: rrBefore.revision,
          }),
        ),
      ).toThrowError(OfficeError);

      db.write(() => {
        for (const taskRef of handoff.tasks.filter(t => t.required)) {
          const assignee = db.employee('tenant-1', taskRef.assigneeId);
          const reviewer = db.employee('tenant-1', taskRef.reviewerId);
          const submitted = updateTask(db, assignee, observation(getTask(db, 'tenant-1', taskRef.taskId)), {
            kind: 'submit_work', operationKey: 'submit-' + taskRef.duty, result: 'Verified the handoff responsibilities.',
          });
          updateTask(db, reviewer, submitted, { kind: 'review_work', operationKey: 'accept-' + taskRef.duty, decision: 'accept' });
        }
      });
      const acceptedSubmission = getTask(db, 'tenant-1', incomingTask.taskId).latest_submission_id;

      // Counterexample 1: Incoming employee's Office installation is revoked AFTER required handoff tasks are accepted -> readiness false & apply rejected!
      db.write(() =>
        db.revokeInstallation({
          tenantId: 'tenant-1',
          employeeId: 'emp-alice',
          agentId: 'agent-alice',
          installationId: 'office',
          incarnationId: 'inc-emp-alice-1',
          grantId: 'grant-emp-alice-1',
        }),
      );
      const revokedReadiness = db.read(() => readUnitHandoff(db, 'tenant-1', handoff.handoffId).readiness);
      expect(revokedReadiness.readyToApply).toBe(false);
      expect(revokedReadiness.incomingHasOfficeInstallation).toBe(false);
      let revokeErr: unknown;
      try {
        db.write(() =>
          applyUnitHandoff(db, 'tenant-1', 'space-1', 'human', handoff.handoffId, {
            operationKey: 'apply-while-alice-revoked',
            expectedHandoffRevision: handoff.revision,
            expectedUnitRevision: rrBefore.revision,
          }),
        );
      } catch (err) {
        revokeErr = err;
      }
      expect(revokeErr).toBeInstanceOf(OfficeError);
      expect((revokeErr as OfficeError).code).toBe('INSTALLATION_UNAVAILABLE');
      expect(db.read(() => getSystemUnit(db, 'tenant-1', 'rapid_response')!.head_employee_id)).toBe('emp-johnny-1');

      // Restore incoming employee's Office installation
      db.write(() =>
        db.restoreInstallation(
          {
            tenantId: 'tenant-1',
            employeeId: 'emp-alice',
            agentId: 'agent-alice',
            installationId: 'office',
            incarnationId: 'inc-emp-alice-1',
            grantId: 'grant-emp-alice-2',
          },
          'grant-emp-alice-1',
        ),
      );
      expect(db.read(() => readUnitHandoff(db, 'tenant-1', handoff.handoffId).readiness.readyToApply)).toBe(true);

      // Counterexample 2: Required handoff task assignee/submitter mutated -> readiness catches mismatch & apply fails!
      db.write(() =>
        db.run('UPDATE tasks SET assignee_id = ? WHERE tenant_id = ? AND task_id = ?', 'emp-tom-1', 'tenant-1', incomingTask.taskId),
      );
      const reassignedReadiness = db.read(() => readUnitHandoff(db, 'tenant-1', handoff.handoffId).readiness);
      expect(reassignedReadiness.readyToApply).toBe(false);
      expect(reassignedReadiness.mismatchedRequiredTaskIds).toEqual([incomingTask.taskId]);
      expect(() =>
        db.write(() =>
          applyUnitHandoff(db, 'tenant-1', 'space-1', 'human', handoff.handoffId, {
            operationKey: 'apply-while-task-reassigned',
            expectedHandoffRevision: handoff.revision,
            expectedUnitRevision: rrBefore.revision,
          }),
        ),
      ).toThrowError(OfficeError);

      // Restore assignee_id, then test mismatched latest_submission_id submitter
      db.write(() => {
        db.run('UPDATE tasks SET assignee_id = ? WHERE tenant_id = ? AND task_id = ?', 'emp-alice', 'tenant-1', incomingTask.taskId);
        db.run(
          `INSERT INTO submissions (tenant_id, task_id, submission_id, sub_version, req_version, submitter_id, result, links, created_at)
           VALUES ('tenant-1', ?, 'sub-tom-spoof', 2, 1, 'emp-tom-1', 'Delivered by someone else', '[]', 200)`,
          incomingTask.taskId,
        );
        db.run("UPDATE tasks SET latest_submission_id = 'sub-tom-spoof' WHERE tenant_id = ? AND task_id = ?", 'tenant-1', incomingTask.taskId);
      });
      const spoofedReadiness = db.read(() => readUnitHandoff(db, 'tenant-1', handoff.handoffId).readiness);
      expect(spoofedReadiness.readyToApply).toBe(false);
      expect(spoofedReadiness.mismatchedRequiredTaskIds).toEqual([incomingTask.taskId]);
      expect(() =>
        db.write(() =>
          applyUnitHandoff(db, 'tenant-1', 'space-1', 'human', handoff.handoffId, {
            operationKey: 'apply-while-submission-spoofed',
            expectedHandoffRevision: handoff.revision,
            expectedUnitRevision: rrBefore.revision,
          }),
        ),
      ).toThrowError(OfficeError);

      db.write(() => {
        db.run('UPDATE tasks SET latest_submission_id = NULL WHERE tenant_id = ? AND task_id = ?', 'tenant-1', incomingTask.taskId);
        expect(readUnitHandoff(db, 'tenant-1', handoff.handoffId).readiness.mismatchedRequiredTaskIds).toEqual([incomingTask.taskId]);
        db.run('UPDATE tasks SET latest_submission_id = ? WHERE tenant_id = ? AND task_id = ?', acceptedSubmission, 'tenant-1', incomingTask.taskId);
        db.run("DELETE FROM submissions WHERE tenant_id = 'tenant-1' AND submission_id = 'sub-tom-spoof'");
      });
      expect(db.read(() => readUnitHandoff(db, 'tenant-1', handoff.handoffId).readiness.readyToApply)).toBe(true);

      const position = { positionId: 'pos-exec-1' };
      const priorStaffing = db.read(() =>
        readStaffingAuthority(db, 'tenant-1', 'space-1', 'employee:emp-johnny-1', position),
      );
      expect(priorStaffing.headEmployeeId).toBe('emp-johnny-1');
      expect(() => db.read(() =>
        readStaffingAuthority(db, 'tenant-1', 'space-1', 'employee:emp-alice', position),
      )).toThrow(/authorized unit head/);

      const applied = db.write(() =>
        applyUnitHandoff(db, 'tenant-1', 'space-1', 'human', handoff.handoffId, {
          operationKey: 'apply-rr-handoff',
          expectedHandoffRevision: handoff.revision,
          expectedUnitRevision: rrBefore.revision,
        }),
      );
      expect(applied.state).toBe('completed');
      expect(applied.appliedAt).not.toBeNull();
      expect(applied.readiness.readyToApply).toBe(false);
      expect(db.read(() => isRequiredUnitHandoffTask(db, 'tenant-1', outgoingTask.taskId))).toBe(false);
      expect(db.read(() => getSystemUnit(db, 'tenant-1', 'rapid_response')!.head_employee_id)).toBe('emp-alice');
      expect(db.read(() => getRootUnit(db, 'tenant-1').head_employee_id)).toBe('emp-johnny-1'); // Root untouched!
      expect(db.read(() => getSystemUnit(db, 'tenant-1', 'org_design')!.head_employee_id)).toBe('emp-sofia-1'); // Unrelated unit untouched!
      expect(db.read(() => getEffectiveApproverForEmployee(db, 'tenant-1', 'emp-tom-1'))).toMatchObject({
        kind: 'employee',
        employeeId: 'emp-alice',
      });
      const currentStaffing = db.read(() =>
        readStaffingAuthority(db, 'tenant-1', 'space-1', 'employee:emp-alice', position),
      );
      expect(currentStaffing.headEmployeeId).toBe('emp-alice');
      expect(currentStaffing.unitRevision).toBeGreaterThan(priorStaffing.unitRevision);
      expect(() => db.write(() => addEmployeeToPosition(db, 'tenant-1', 'space-1', 'employee:emp-johnny-1', {
        operationKey: 'staffing-with-superseded-appointment',
        ...position,
        expectedUnitRevision: priorStaffing.unitRevision,
        employee: { employeeId: 'stale-staff', agentId: 'stale-agent', name: 'Stale staff', profile: '' },
      }))).toThrow(/unit changed after staffing was authorized/);

      // Cancel flow check on another initiated handoff
      const rrAfter = db.read(() => getSystemUnit(db, 'tenant-1', 'rapid_response')!);
      const second = db.write(() =>
        initiateUnitHandoff(db, 'tenant-1', 'space-1', 'employee:emp-johnny-1', {
          operationKey: 'init-rr-cancel',
          unitId: 'unit-rr-1',
          incomingEmployeeId: 'emp-tom-1',
          expectedUnitRevision: rrAfter.revision,
        }),
      );
      const cancelled = db.write(() =>
        cancelUnitHandoff(db, 'tenant-1', 'space-1', 'employee:emp-johnny-1', second.handoffId, {
          operationKey: 'cancel-rr-handoff',
          expectedHandoffRevision: second.revision,
        }),
      );
      expect(cancelled.state).toBe('cancelled');
      expect(db.read(() => readUnitHandoff(db, 'tenant-1', applied.handoffId).state)).toBe('completed');
      expect(db.read(() => listUnitHandoffs(db, 'tenant-1', 'unit-rr-1'))).toHaveLength(2);
    } finally {
      db.close();
    }
  });
});
