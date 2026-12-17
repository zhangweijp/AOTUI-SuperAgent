import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRuntime } from '@aotui/runtime';
import { afterEach, describe, expect, it } from 'vitest';
import type { OfficeWorkerBinding, PrivilegeNarrowingSettledEvent, ProvisionTenantInput } from '../dist/contracts.js';
import { openOfficeService, OfficeError } from '../dist/service/index.js';
import {
  currentApprovalNotice,
  decideAppRequest,
  listAppRequests,
  readAppRequest,
  readEmployeeEffectiveApps,
  reconfirmAppRequest,
  submitAppRequest,
} from '../dist/service/app-requests.js';
import { OfficeDb } from '../dist/service/database.js';
import { transferEmployeePosition } from '../dist/service/executor-transfer.js';
import {
  addEmployeeToPosition,
  addPositionWithStaff,
  createUnitWithStaff,
  getTrustedGuidance,
  provisionTenant,
  setUnitHead,
} from '../dist/service/organization.js';
import { getTask } from '../dist/service/read-model.js';
import { applyUnitHandoff, initiateUnitHandoff } from '../dist/service/router-handoff.js';
import { createTask, observation, updateTask } from '../dist/service/tasks.js';

const temps: string[] = [];
function makeTempDir(prefix = 'office-m2-'): string {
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
    operationKey: 'prov-m2',
    tenant: { tenantId, name: 'M2 Co', overview: 'Approval and transfer tests', timezone: 'Asia/Shanghai' },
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

function binding(employeeId: string, tag = '1'): OfficeWorkerBinding {
  return {
    tenantId,
    employeeId,
    agentId: employeeId,
    installationId: 'office',
    incarnationId: `inc-${employeeId}-${tag}`,
    grantId: `grant-${employeeId}-${tag}`,
  };
}

function install(db: OfficeDb, employeeId: string, tag = '1'): void {
  db.write(() => db.configureInstallation(binding(employeeId, tag)));
}

function acceptInternalTask(
  db: OfficeDb,
  reviewerId: string,
  assigneeId: string,
  links: Array<{ entity_type: 'employee' | 'org_unit' | 'position'; id: string }>,
  keyPrefix: string,
  parentTaskId?: string,
) {
  return db.write(() => {
    const reviewer = db.employee(tenantId, reviewerId);
    const assignee = db.employee(tenantId, assigneeId);
    const created = createTask(db, reviewer, {
      operationKey: keyPrefix + '-create',
      title: 'Transfer confirmation ' + keyPrefix,
      brief: 'Confirm transfer terms and scope.',
      ...(parentTaskId ? { parentTask: { entity_type: 'task' as const, id: parentTaskId } } : { internalOnly: true as const }),
      assignee: { entity_type: 'employee', id: assigneeId },
    });
    const submitted = updateTask(db, assignee, created, {
      kind: 'submit_work',
      operationKey: keyPrefix + '-sub',
      result: 'Confirmed transfer request.',
      links,
    });
    return updateTask(db, reviewer, submitted, {
      kind: 'review_work',
      operationKey: keyPrefix + '-acc',
      decision: 'accept',
    });
  });
}

describe('M2-A: Personal app_requests, position apps/skills, cross-unit transfer LCA/anti-reuse & narrowing guard', () => {
  it('A3/T6/13-08: enforces personal app_requests lifecycle, Owner-only-for-chief rule, unit handoff approver transfer & reconfirmation', async () => {
    const dir = makeTempDir('office-app-req-');
    const office = await openOfficeService({ dbPath: join(dir, 'office.sqlite'), spaceId, launchId: 'launch', hostEpoch: 1 });
    try {
      await office.provisionTenant(seedCompany());
      await office.addEmployeeToPosition(tenantId, {
        operationKey: 'add-jerry',
        positionId: 'pos-exec',
        employee: { employeeId: 'jerry', agentId: 'jerry', name: 'Jerry', profile: '' },
      });
      await office.createUnitWithStaff(tenantId, {
        operationKey: 'create-del',
        unitId: 'delivery',
        name: 'Delivery',
        charterBody: '### 部门使命\n交付\n### 工作职责\n交付\n### 决策权限\n部门内\n### 协作边界\n本部门\n### 升级条件\n找负责人',
        positionId: 'pos-del-head',
        positionName: 'Delivery Head',
        positionBrief: '### 专业要求\n管理\n### 工作职责\n负责\n### 决策范围\n部门\n### 升级条件\n升级',
        employee: { employeeId: 'alex', agentId: 'alex', name: 'Alex', profile: '' },
      }, 'owner');
      await office.addPositionWithStaff(tenantId, {
        operationKey: 'add-del-exec',
        unitId: 'delivery',
        positionId: 'pos-del-exec',
        name: 'Delivery Exec',
        brief: '### 专业要求\n执行\n### 工作职责\n交付\n### 决策范围\n任务\n### 升级条件\n找主管',
        apps: ['office'],
        employee: { employeeId: 'lin', agentId: 'lin', name: 'Lin', profile: '' },
      });
      for (const id of ['chief', 'sofia', 'tom', 'alex']) {
        await office.configureInstallation(binding(id));
      }

      // Lin submits personal app request for 'memory' (direct supervisor is Alex, NOT Owner)
      const submitted = await office.submitAppRequest(
        tenantId,
        { operationKey: 'lin-req-mem', appId: 'memory', reason: 'Need persistent notes for recurring deliveries.' },
        binding('lin'),
      ).catch(() => null);
      expect(submitted).toBeNull(); // lin has no Office installation yet
      await office.configureInstallation(binding('lin'));

      const linReq = await office.submitAppRequest(
        tenantId,
        { operationKey: 'lin-req-mem', appId: 'memory', reason: 'Need persistent notes for recurring deliveries.' },
        binding('lin'),
      );
      expect(linReq.state).toBe('pending_approval');
      expect(linReq.currentApproverKind).toBe('employee');
      expect(linReq.currentApproverEmployeeId).toBe('alex');

      // Outbox approval notification queued for current direct supervisor Alex
      const pendingNotices = await office.listPendingAttentions(32);
      const alexNotice = pendingNotices.find(n => n.employeeId === 'alex');
      expect(alexNotice).toBeTruthy();
      expect(await office.canForwardAttention(alexNotice!.requestId)).toBe(true);

      // Self-approval, non-supervisor, AND HUMAN Owner on ordinary employee request all rejected FORBIDDEN!
      await expect(
        office.decideAppRequest(tenantId, linReq.requestId, { operationKey: 'lin-self', expectedRevision: 1, decision: 'approve' }, binding('lin')),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        office.decideAppRequest(tenantId, linReq.requestId, { operationKey: 'sofia-other', expectedRevision: 1, decision: 'approve' }, binding('sofia')),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        office.decideAppRequest(tenantId, linReq.requestId, { operationKey: 'owner-blocked', expectedRevision: 1, decision: 'approve' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });

      // Hand off Delivery head from Alex -> Tom while linReq is pending_approval
      await office.addPositionWithStaff(tenantId, {
        operationKey: 'add-del-advisor',
        unitId: 'delivery',
        positionId: 'pos-del-alt',
        name: 'Delivery Co-Lead',
        brief: '### 专业要求\n协作\n### 工作职责\n统筹\n### 决策范围\n部门\n### 升级条件\n升级',
        employee: { employeeId: 'sam', agentId: 'sam', name: 'Sam', profile: '' },
      });
      await office.configureInstallation(binding('sam'));
      const orgBeforeHandoff = await office.readOrganization(tenantId);
      const delUnit = orgBeforeHandoff.orgUnits.find(u => u.unitId === 'delivery')!;
      const handoff = await office.initiateUnitHandoff(tenantId, {
        operationKey: 'handoff-del',
        unitId: 'delivery',
        incomingEmployeeId: 'sam',
        expectedUnitRevision: delUnit.revision,
        reason: 'Hand delivery leadership to Sam',
      });
      // Complete required handoff tasks via direct DB helper is cumbersome over RPC; use direct service db? Here create child/root isn't needed—let's check Owner-only-for-chief & Alex approval first, then test handoff approver transfer via direct OfficeDb below!

      // Direct supervisor Alex approves Lin's personal app request
      const approved = await office.decideAppRequest(
        tenantId,
        linReq.requestId,
        { operationKey: 'alex-approve-lin', expectedRevision: 1, decision: 'approve', reason: 'Approved for delivery tracking' },
        binding('alex'),
      );
      expect(approved.state).toBe('approved');
      expect(approved.decidedByKind).toBe('employee');
      expect(approved.decidedByEmployeeId).toBe('alex');
      expect((await office.readEmployeeEffectiveApps(tenantId, 'lin')).entitledAppIds).toEqual(['memory', 'office']);
      expect((await office.readTrustedGuidance(binding('lin'))).source.approvedApps).toEqual(['memory', 'office']);

      // Updating position skills & apps (removing 'memory' from a position retains approved personal 'memory'; cannot remove 'office')
      await expect(
        office.updatePositionApps(tenantId, 'pos-head', { operationKey: 'drop-office', expectedRevision: 1, apps: ['memory'] }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      const chiefGuidanceBefore = await office.readTrustedGuidance(binding('chief'));
      const updatedSkills = await office.updatePositionSkills(tenantId, 'pos-head', {
        operationKey: 'set-head-skills',
        expectedRevision: chiefGuidanceBefore.source.positionRevision,
        skills: ['company-routing', 'org-oversight'],
      });
      expect(updatedSkills.skills).toEqual(['company-routing', 'org-oversight']);
      expect(chiefGuidanceBefore.isCurrent()).toBe(false);
      const chiefGuidanceAfter = await office.readTrustedGuidance(binding('chief'));
      expect(chiefGuidanceAfter.source.positionSkills).toEqual(['company-routing', 'org-oversight']);
      expect(chiefGuidanceAfter.source.myRoleRevision).toBeGreaterThan(chiefGuidanceBefore.source.myRoleRevision);

      // Update pos-head apps to ['office'] only, while Chief has personal approved 'db-client': overlapping personal stays entitled!
      const chiefReq = await office.submitAppRequest(
        tenantId,
        { operationKey: 'chief-req-db', appId: 'db-client', reason: 'Chief needs audit DB read' },
        binding('chief'),
      );
      expect(chiefReq.currentApproverKind).toBe('human');
      await expect(
        office.decideAppRequest(tenantId, chiefReq.requestId, { operationKey: 'sofia-chief', expectedRevision: 1, decision: 'approve' }, binding('sofia')),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      const chiefApproved = await office.decideAppRequest(
        tenantId,
        chiefReq.requestId,
        { operationKey: 'owner-chief', expectedRevision: 1, decision: 'approve', reason: 'Owner approves chief DB read' },
      );
      expect(chiefApproved.decidedByKind).toBe('human');
      await office.updatePositionApps(tenantId, 'pos-head', {
        operationKey: 'head-office-only',
        expectedRevision: updatedSkills.revision,
        apps: ['office'],
      });
      const chiefApps = await office.readEmployeeEffectiveApps(tenantId, 'chief');
      expect(chiefApps.positionAppIds).toEqual(['office']);
      expect(chiefApps.approvedPersonalAppIds).toEqual(['db-client']);
      expect(chiefApps.entitledAppIds).toEqual(['db-client', 'office']);

      // Transfer Chief -> no-op check, then test Lin reconfirmation + reject + handoff approver transfer
      expect(handoff.state).toBe('preparing');
    } finally {
      await office.close();
    }

    // Direct DB verification of handoff shifting approval attention, transfer creating needs_reconfirmation -> reconfirm -> reject
    const dbDir = makeTempDir('office-app-db-');
    const db = new OfficeDb(join(dbDir, 'office.sqlite'));
    try {
      db.write(() => provisionTenant(db, spaceId, seedCompany()));
      db.write(() => {
        createUnitWithStaff(db, tenantId, spaceId, 'human', {
          operationKey: 'c-del',
          unitId: 'delivery',
          name: 'Delivery',
          charterBody: 'Delivery charter',
          positionId: 'pos-del-head',
          positionName: 'Delivery Head',
          positionBrief: 'Delivery head brief',
          employee: { employeeId: 'alex', agentId: 'alex', name: 'Alex', profile: '' },
        });
        addEmployeeToPosition(db, tenantId, spaceId, 'human', {
          operationKey: 'hire-jerry',
          positionId: 'pos-exec',
          employee: { employeeId: 'jerry', agentId: 'jerry', name: 'Jerry', profile: '' },
        });
        addPositionWithStaff(db, tenantId, spaceId, 'human', {
          operationKey: 'hire-alex2',
          unitId: 'delivery',
          positionId: 'pos-del-sub',
          name: 'Delivery Sub',
          brief: 'Sub brief',
          apps: ['office'],
          employee: { employeeId: 'sam', agentId: 'sam', name: 'Sam', profile: '' },
        });
      });
      for (const id of ['chief', 'sofia', 'tom', 'jerry', 'alex', 'sam']) install(db, id);

      // Tom in RR submits 'memory' -> pending under Johnny ('chief')
      const tomReq = db.write(() =>
        submitAppRequest(db, tenantId, spaceId, 'employee:tom', {
          operationKey: 'tom-mem',
          appId: 'memory',
          reason: 'Keep checklists',
        }),
      );
      expect(tomReq.currentApproverEmployeeId).toBe('chief');
      // Verify unit handoff shifts approval attention to new head and invalidates old approver notice
      db.write(() => {
        addEmployeeToPosition(db, tenantId, spaceId, 'human', {
          operationKey: 'hire-pete',
          positionId: 'pos-del-sub',
          employee: { employeeId: 'pete', agentId: 'pete', name: 'Pete', profile: '' },
        });
      });
      install(db, 'pete');
      const peteReq = db.write(() =>
        submitAppRequest(db, tenantId, spaceId, 'employee:pete', {
          operationKey: 'pete-cal',
          appId: 'calendar',
          reason: 'Schedule sync',
        }),
      );
      expect(peteReq.currentApproverEmployeeId).toBe('alex');
      expect(db.read(() => currentApprovalNotice(db, tenantId, peteReq.requestId, 1, 'alex'))).toBe(true);

      const delUnit = db.read(() => db.all<{ unit_id: string; revision: number }>("SELECT unit_id, revision FROM org_units WHERE tenant_id = ? AND unit_id = 'delivery'", tenantId)[0]);
      const delHandoff = db.write(() =>
        initiateUnitHandoff(db, tenantId, spaceId, 'human', {
          operationKey: 'init-del-handoff',
          unitId: 'delivery',
          incomingEmployeeId: 'sam',
          expectedUnitRevision: delUnit.revision,
        }),
      );
      db.write(() => {
        for (const t of delHandoff.tasks.filter(x => x.required)) {
          const assignee = db.employee(tenantId, t.assigneeId);
          const reviewer = db.employee(tenantId, t.reviewerId);
          const sub = updateTask(db, assignee, observation(getTask(db, tenantId, t.taskId)), {
            kind: 'submit_work',
            operationKey: 'h-sub-' + t.duty,
            result: 'Completed handoff duty ' + t.duty,
          });
          updateTask(db, reviewer, sub, { kind: 'review_work', operationKey: 'h-acc-' + t.duty, decision: 'accept' });
        }
      });
      const delApplied = db.write(() =>
        applyUnitHandoff(db, tenantId, spaceId, 'human', delHandoff.handoffId, {
          operationKey: 'apply-del-handoff',
          expectedHandoffRevision: delHandoff.revision,
          expectedUnitRevision: delUnit.revision,
        }),
      );
      expect(delApplied.state).toBe('completed');
      expect(db.read(() => readAppRequest(db, tenantId, peteReq.requestId).currentApproverEmployeeId)).toBe('sam');
      expect(db.read(() => currentApprovalNotice(db, tenantId, peteReq.requestId, 1, 'alex'))).toBe(false);
      expect(db.read(() => currentApprovalNotice(db, tenantId, peteReq.requestId, 1, 'sam'))).toBe(true);
      expect(() =>
        db.write(() =>
          decideAppRequest(db, tenantId, spaceId, 'employee:alex', peteReq.requestId, {
            operationKey: 'stale-alex-decide',
            expectedRevision: 1,
            decision: 'approve',
          }),
        ),
      ).toThrowError(OfficeError);
      const samApprovedPete = db.write(() =>
        decideAppRequest(db, tenantId, spaceId, 'employee:sam', peteReq.requestId, {
          operationKey: 'sam-approve-pete',
          expectedRevision: 1,
          decision: 'approve',
        }),
      );
      expect(samApprovedPete.state).toBe('approved');
      expect(samApprovedPete.decidedByEmployeeId).toBe('sam');

      // Now Sam is Delivery head, approve tomReq by chief before transferring Tom to Delivery
      const tomApproved = db.write(() =>
        decideAppRequest(db, tenantId, spaceId, 'employee:chief', tomReq.requestId, {
          operationKey: 'chief-ok-tom',
          expectedRevision: 1,
          decision: 'approve',
        }),
      );
      expect(tomApproved.state).toBe('approved');
      expect(db.read(() => readEmployeeEffectiveApps(db, tenantId, 'tom')).entitledAppIds).toEqual(['memory', 'office']);

      // Transfer Tom from RR (chief) -> Delivery (now headed by sam, pos-del-sub apps=['office']) using bilateral task
      const tomConfirm = acceptInternalTask(
        db,
        'chief',
        'sam',
        [
          { entity_type: 'employee', id: 'tom' },
          { entity_type: 'org_unit', id: 'rr' },
          { entity_type: 'position', id: 'pos-del-sub' },
        ],
        'tom-move-del',
      );
      const tomRow = db.read(() => db.employee(tenantId, 'tom'));
      const moved = db.write(() =>
        transferEmployeePosition(db, tenantId, spaceId, 'employee:chief', 'tom', {
          operationKey: 'move-tom-del',
          targetPositionId: 'pos-del-sub',
          expectedEmployeeRevision: tomRow.revision,
          evidence: {
            kind: 'bilateral',
            sourceTaskId: tomConfirm.taskId,
            expectedSourceTaskRevision: tomConfirm.revision,
            targetTaskId: tomConfirm.taskId,
            expectedTargetTaskRevision: tomConfirm.revision,
          },
        }),
      );
      expect(moved.reconfirmationRequiredAppIds).toEqual(['memory']);
      const effAfterMove = db.read(() => readEmployeeEffectiveApps(db, tenantId, 'tom'));
      expect(effAfterMove.entitledAppIds).toEqual(['office']);
      expect(effAfterMove.retainedForReReviewAppIds).toEqual(['memory']);

      // Reconfirmation row created with priorApprovalId; cannot decide while needs_reconfirmation
      const [reconf] = db.read(() => listAppRequests(db, tenantId, { employeeId: 'tom', state: 'needs_reconfirmation' }));
      expect(reconf.priorApprovalId).toBe(tomApproved.requestId);
      expect(() =>
        db.write(() =>
          decideAppRequest(db, tenantId, spaceId, 'employee:sam', reconf.requestId, {
            operationKey: 'early-decide',
            expectedRevision: reconf.revision,
            decision: 'approve',
          }),
        ),
      ).toThrowError(OfficeError);

      // Reconfirm moves it to pending_approval under new supervisor Sam while keeping retainedForReReviewAppIds
      const reconfirmed = db.write(() =>
        reconfirmAppRequest(db, tenantId, spaceId, 'employee:tom', reconf.requestId, {
          operationKey: 'tom-reconf',
          expectedRevision: reconf.revision,
          reason: 'Still need personal checklists in Delivery',
        }),
      );
      expect(reconfirmed.state).toBe('pending_approval');
      expect(reconfirmed.currentApproverEmployeeId).toBe('sam');
      expect(db.read(() => readEmployeeEffectiveApps(db, tenantId, 'tom')).retainedForReReviewAppIds).toEqual(['memory']);

      // Reject removes 'memory' from BOTH entitled and retained lists (empty reject reason rejected INVALID_INPUT)
      expect(() =>
        db.write(() =>
          decideAppRequest(db, tenantId, spaceId, 'employee:sam', reconfirmed.requestId, {
            operationKey: 'bad-reject',
            expectedRevision: reconfirmed.revision,
            decision: 'reject',
            reason: '   ',
          }),
        ),
      ).toThrowError(OfficeError);

      const rejected = db.write(() =>
        decideAppRequest(db, tenantId, spaceId, 'employee:sam', reconfirmed.requestId, {
          operationKey: 'sam-reject',
          expectedRevision: reconfirmed.revision,
          decision: 'reject',
          reason: 'Delivery uses shared checklist workflow',
        }),
      );
      expect(rejected.state).toBe('rejected');
      const effAfterReject = db.read(() => readEmployeeEffectiveApps(db, tenantId, 'tom'));
      expect(effAfterReject.entitledAppIds).toEqual(['office']);
      expect(effAfterReject.retainedForReReviewAppIds).toEqual([]);
      expect(db.read(() => readAppRequest(db, tenantId, tomApproved.requestId).state)).toBe('superseded_by_transfer');
    } finally {
      db.close();
    }
  });

  it('A4/1d9b7d5e: enforces source+target+employee bindings, 3-level tree LCA adjudication, single-use evidence & tenure freshness', () => {
    const dir = makeTempDir('office-lca-');
    const db = new OfficeDb(join(dir, 'office.sqlite'));
    try {
      db.write(() => provisionTenant(db, spaceId, seedCompany()));
      db.write(() => {
        createUnitWithStaff(db, tenantId, spaceId, 'human', {
          operationKey: 'u-div',
          unitId: 'div',
          name: 'Division',
          charterBody: 'Division charter',
          positionId: 'pos-div-head',
          positionName: 'Division Head',
          positionBrief: 'Division brief',
          employee: { employeeId: 'div-head', agentId: 'div-head', name: 'DivHead', profile: '' },
        });
        createUnitWithStaff(db, tenantId, spaceId, 'human', {
          operationKey: 'u-team-a',
          parentUnitId: 'div',
          unitId: 'team-a',
          name: 'Team A',
          charterBody: 'Team A charter',
          positionId: 'pos-a-head',
          positionName: 'Head A',
          positionBrief: 'Head A brief',
          employee: { employeeId: 'head-a', agentId: 'head-a', name: 'HeadA', profile: '' },
        });
        createUnitWithStaff(db, tenantId, spaceId, 'human', {
          operationKey: 'u-team-b',
          parentUnitId: 'div',
          unitId: 'team-b',
          name: 'Team B',
          charterBody: 'Team B charter',
          positionId: 'pos-b-head',
          positionName: 'Head B',
          positionBrief: 'Head B brief',
          employee: { employeeId: 'head-b', agentId: 'head-b', name: 'HeadB', profile: '' },
        });
        createUnitWithStaff(db, tenantId, spaceId, 'human', {
          operationKey: 'u-team-c',
          parentUnitId: 'div',
          unitId: 'team-c',
          name: 'Team C',
          charterBody: 'Team C charter',
          positionId: 'pos-c-head',
          positionName: 'Head C',
          positionBrief: 'Head C brief',
          employee: { employeeId: 'head-c', agentId: 'head-c', name: 'HeadC', profile: '' },
        });
        addPositionWithStaff(db, tenantId, spaceId, 'human', {
          operationKey: 'p-a-exec',
          unitId: 'team-a',
          positionId: 'pos-a-exec',
          name: 'Exec A',
          brief: 'Exec A brief',
          employee: { employeeId: 'worker', agentId: 'worker', name: 'Worker', profile: '' },
        });
        addEmployeeToPosition(db, tenantId, spaceId, 'human', {
          operationKey: 'p-a-backup',
          positionId: 'pos-a-exec',
          employee: { employeeId: 'backup-a', agentId: 'backup-a', name: 'Backup A', profile: '' },
        });
        addPositionWithStaff(db, tenantId, spaceId, 'human', {
          operationKey: 'p-b-exec',
          unitId: 'team-b',
          positionId: 'pos-b-exec',
          name: 'Exec B',
          brief: 'Exec B brief',
          employee: { employeeId: 'seed-b', agentId: 'seed-b', name: 'Seed B', profile: '' },
        });
        addPositionWithStaff(db, tenantId, spaceId, 'human', {
          operationKey: 'p-c-exec',
          unitId: 'team-c',
          positionId: 'pos-c-exec',
          name: 'Exec C',
          brief: 'Exec C brief',
          employee: { employeeId: 'seed-c', agentId: 'seed-c', name: 'Seed C', profile: '' },
        });
      });
      for (const id of ['chief', 'div-head', 'head-a', 'head-b', 'head-c', 'worker', 'backup-a', 'seed-b', 'seed-c']) {
        install(db, id);
      }

      // Root internal task under div-head -> child tasks have internal_only = 0 in DB, still recognized as internal via parent!
      const divRoot = db.write(() =>
        createTask(db, db.employee(tenantId, 'chief'), {
          operationKey: 'div-root',
          title: 'Division mobility governance',
          brief: 'Coordinate cross-team staffing inside Division.',
          internalOnly: true,
          assignee: { entity_type: 'employee', id: 'div-head' },
        }),
      );

      // Missing source link rejected CONFLICT even when target & employee are present
      const missingSource = acceptInternalTask(
        db,
        'div-head',
        'head-a',
        [{ entity_type: 'employee', id: 'worker' }, { entity_type: 'org_unit', id: 'team-b' }],
        'missing-src',
        divRoot.taskId,
      );
      expect(() =>
        db.write(() =>
          transferEmployeePosition(db, tenantId, spaceId, 'employee:div-head', 'worker', {
            operationKey: 'fail-missing-src',
            targetPositionId: 'pos-b-exec',
            expectedEmployeeRevision: 1,
            evidence: {
              kind: 'lca_decision',
              decisionTaskId: missingSource.taskId,
              expectedDecisionTaskRevision: missingSource.revision,
              reason: 'Missing source link check',
            },
          }),
        ),
      ).toThrowError(OfficeError);

      // Valid bilateral child tasks (one accepted by head-a / submitted by div-head, one submitted by head-b / accepted by div-head)
      const abBilateral1 = acceptInternalTask(
        db,
        'div-head',
        'head-a',
        [
          { entity_type: 'employee', id: 'worker' },
          { entity_type: 'org_unit', id: 'team-a' },
          { entity_type: 'org_unit', id: 'team-b' },
        ],
        'ab-bilat-1',
        divRoot.taskId,
      );
      const abBilateral2 = acceptInternalTask(
        db,
        'div-head',
        'head-b',
        [
          { entity_type: 'employee', id: 'worker' },
          { entity_type: 'org_unit', id: 'team-a' },
          { entity_type: 'org_unit', id: 'team-b' },
        ],
        'ab-bilat-2',
        divRoot.taskId,
      );

      // Prepare an extra valid LCA decision BEFORE an intervening move to test pre-transfer staleness (1d9b7d5e)
      const stalePreMoveLca = acceptInternalTask(
        db,
        'div-head',
        'head-a',
        [
          { entity_type: 'employee', id: 'worker' },
          { entity_type: 'org_unit', id: 'team-a' },
          { entity_type: 'org_unit', id: 'team-b' },
        ],
        'stale-lca',
        divRoot.taskId,
      );

      // Team A / Team B heads CANNOT invoke lca_decision -> FORBIDDEN
      expect(() =>
        db.write(() =>
          transferEmployeePosition(db, tenantId, spaceId, 'employee:head-a', 'worker', {
            operationKey: 'head-a-lca-forbidden',
            targetPositionId: 'pos-b-exec',
            expectedEmployeeRevision: 1,
            evidence: {
              kind: 'lca_decision',
              decisionTaskId: stalePreMoveLca.taskId,
              expectedDecisionTaskRevision: stalePreMoveLca.revision,
              reason: 'Head A cannot adjudicate own disagreement',
            },
          }),
        ),
      ).toThrowError(OfficeError);

      // DivHead executes bilateral move A -> B under original key 'move-a-b-1' (performed by HeadA!)
      const move1Input = {
        operationKey: 'move-a-b-1',
        targetPositionId: 'pos-b-exec',
        expectedEmployeeRevision: 1,
        evidence: {
          kind: 'bilateral' as const,
          sourceTaskId: abBilateral1.taskId,
          expectedSourceTaskRevision: abBilateral1.revision,
          targetTaskId: abBilateral2.taskId,
          expectedTargetTaskRevision: abBilateral2.revision,
        },
      };
      const move1 = db.write(() => transferEmployeePosition(db, tenantId, spaceId, 'employee:head-a', 'worker', move1Input));
      expect(move1.evidenceKind).toBe('bilateral');
      expect(move1.lcaUnitId).toBe('div');
      expect(move1.evidenceTaskIds).toEqual([abBilateral1.taskId, abBilateral2.taskId].sort());

      // Bounce back B -> A via LCA decision by DivHead (not Chief!)
      const baLca = acceptInternalTask(
        db,
        'div-head',
        'head-b',
        [
          { entity_type: 'employee', id: 'worker' },
          { entity_type: 'org_unit', id: 'team-b' },
          { entity_type: 'org_unit', id: 'team-a' },
        ],
        'ba-lca',
        divRoot.taskId,
      );
      const move2 = db.write(() =>
        transferEmployeePosition(db, tenantId, spaceId, 'employee:div-head', 'worker', {
          operationKey: 'move-b-a-2',
          targetPositionId: 'pos-a-exec',
          expectedEmployeeRevision: move1.revision,
          evidence: {
            kind: 'lca_decision',
            decisionTaskId: baLca.taskId,
            expectedDecisionTaskRevision: baLca.revision,
            reason: 'Division head orders return to Team A',
          },
        }),
      );
      expect(move2.evidenceKind).toBe('lca_decision');
      expect(move2.lcaUnitId).toBe('div');

      // Same-operationKey replay STILL returns original receipt (even after employee moved back to A and head-a calls it)!
      expect(db.write(() => transferEmployeePosition(db, tenantId, spaceId, 'employee:head-a', 'worker', move1Input))).toEqual(move1);

      // NEW operationKey reusing already-consumed abBilateral1/2 MUST fail CONFLICT!
      expect(() =>
        db.write(() =>
          transferEmployeePosition(db, tenantId, spaceId, 'employee:head-a', 'worker', {
            ...move1Input,
            operationKey: 'reuse-consumed-ab',
            expectedEmployeeRevision: move2.revision,
          }),
        ),
      ).toThrowError(OfficeError);

      // NEW operationKey using previously-UNCONSUMED stalePreMoveLca (accepted before move1 & move2!) MUST ALSO fail CONFLICT!
      expect(() =>
        db.write(() =>
          transferEmployeePosition(db, tenantId, spaceId, 'employee:div-head', 'worker', {
            operationKey: 'reuse-stale-premove-lca',
            targetPositionId: 'pos-b-exec',
            expectedEmployeeRevision: move2.revision,
            evidence: {
              kind: 'lca_decision',
              decisionTaskId: stalePreMoveLca.taskId,
              expectedDecisionTaskRevision: stalePreMoveLca.revision,
              reason: 'Should be rejected as pre-transfer stale consent',
            },
          }),
        ),
      ).toThrowError(OfficeError);

      // Manager moving to manage another unit cannot reuse Team A consent to move from Team C -> Team B
      const teamCBefore = db.read(() => db.all<{ revision: number }>("SELECT revision FROM org_units WHERE tenant_id = ? AND unit_id = 'team-c'", tenantId)[0]);
      db.write(() =>
        setUnitHead(db, tenantId, spaceId, 'employee:div-head', {
          operationKey: 'head-a-takes-c',
          unitId: 'team-c',
          headEmployeeId: 'head-a',
          expectedUnitRevision: teamCBefore.revision,
        }),
      );
      // Fresh A -> B evidence accepted while Team A / Team B / Div heads are unchanged succeeds; Team A task cannot move seed-c (in Team C) -> Team B
      expect(() =>
        db.write(() =>
          transferEmployeePosition(db, tenantId, spaceId, 'employee:head-a', 'seed-c', {
            operationKey: 'wrong-source-unit',
            targetPositionId: 'pos-b-exec',
            expectedEmployeeRevision: 1,
            evidence: {
              kind: 'bilateral',
              sourceTaskId: abBilateral1.taskId,
              expectedSourceTaskRevision: abBilateral1.revision,
              targetTaskId: abBilateral2.taskId,
              expectedTargetTaskRevision: abBilateral2.revision,
            },
          }),
        ),
      ).toThrowError(OfficeError);

      // After returning Team C to head-c, accept preHeadChangeLca then change Team A's head -> stale across unit head change!
      const teamCUpdated = db.read(() => db.all<{ revision: number }>("SELECT revision FROM org_units WHERE tenant_id = ? AND unit_id = 'team-c'", tenantId)[0]);
      db.write(() =>
        setUnitHead(db, tenantId, spaceId, 'employee:div-head', {
          operationKey: 'head-c-reassigned',
          unitId: 'team-c',
          headEmployeeId: 'head-c',
          expectedUnitRevision: teamCUpdated.revision,
        }),
      );
      const preHeadChangeLca = acceptInternalTask(
        db,
        'div-head',
        'head-c',
        [
          { entity_type: 'employee', id: 'worker' },
          { entity_type: 'org_unit', id: 'team-a' },
          { entity_type: 'org_unit', id: 'team-c' },
        ],
        'pre-head-change-ac',
        divRoot.taskId,
      );
      const teamABefore = db.read(() => db.all<{ revision: number }>("SELECT revision FROM org_units WHERE tenant_id = ? AND unit_id = 'team-a'", tenantId)[0]);
      db.write(() =>
        setUnitHead(db, tenantId, spaceId, 'employee:div-head', {
          operationKey: 'backup-takes-team-a',
          unitId: 'team-a',
          headEmployeeId: 'backup-a',
          expectedUnitRevision: teamABefore.revision,
        }),
      );
      expect(() =>
        db.write(() =>
          transferEmployeePosition(db, tenantId, spaceId, 'employee:div-head', 'worker', {
            operationKey: 'use-pre-head-change',
            targetPositionId: 'pos-c-exec',
            expectedEmployeeRevision: move2.revision,
            evidence: {
              kind: 'lca_decision',
              decisionTaskId: preHeadChangeLca.taskId,
              expectedDecisionTaskRevision: preHeadChangeLca.revision,
              reason: 'Stale across unit head change',
            },
          }),
        ),
      ).toThrowError(OfficeError);
    } finally {
      db.close();
    }
  });

  it('A3/af077291: enforces pending concurrent narrowing guard without DataCloneError & isolates late Runtime release cleanup', async () => {
    const dir = makeTempDir('office-narrow-');
    const dbPath = join(dir, 'office.sqlite');
    const started: number[] = [];
    const gates = new Map<number, { resolve: () => void; reject: (err: Error) => void }>();
    const settledEvents: PrivilegeNarrowingSettledEvent[] = [];
    let shouldFailSettlement = false;

    const office = await openOfficeService({
      dbPath,
      spaceId,
      launchId: 'launch',
      hostEpoch: 1,
      onPrivilegeNarrowingStart(event) {
        started.push(event.requestId);
      },
      async onPrivilegeNarrowingSettled(event) {
        settledEvents.push(event);
        if (shouldFailSettlement) throw new Error('Host reconciliation failed');
        await new Promise<void>((resolve, reject) => {
          gates.set(event.requestId, { resolve, reject });
        });
      },
    });
    const runtime = createRuntime();

    try {
      await office.provisionTenant(seedCompany());
      await office.addEmployeeToPosition(tenantId, {
        operationKey: 'hire-jerry',
        positionId: 'pos-exec',
        employee: { employeeId: 'jerry', agentId: 'jerry', name: 'Jerry', profile: '' },
      });
      await office.configureInstallation(binding('chief'));
      await office.configureInstallation(binding('tom'));
      await office.configureInstallation(binding('jerry'));

      // Invalid target missing ID must fail BEFORE entering pending!
      await expect(
        office.updatePositionApps(tenantId, '   ', { operationKey: 'bad-id', expectedRevision: 1, apps: ['office'] }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      expect(office.hasPendingRestriction({ tenantId })).toBe(false);

      // Pause first narrowing (Tom same-unit transfer? Transfer tom -> pos-exec? No, transfer jerry -> pos-head to change position in same-manager? Only chief has 1 person in pos-head, so same-unit new position pos-exec-2)
      await office.addPositionWithStaff(tenantId, {
        operationKey: 'pos-exec-2',
        unitId: 'rr',
        positionId: 'pos-exec-2',
        name: 'Rapid Lead Helper',
        brief: '### 专业要求\n支持\n### 工作职责\n协助\n### 决策范围\n任务\n### 升级条件\n找主管',
        apps: ['office', 'memory'],
        employee: { employeeId: 'helper', agentId: 'helper', name: 'Helper', profile: '' },
      });
      const tomOrg = (await office.readOrganization(tenantId)).employees.find(e => e.employeeId === 'tom')!;
      const chiefGuidanceBeforeTransfer = await office.readTrustedGuidance(binding('chief'));
      const jerryGuidanceBeforeTransfer = await office.readTrustedGuidance(binding('jerry'));
      const tomGuidanceBeforeTransfer = await office.readTrustedGuidance(binding('tom'));
      expect(chiefGuidanceBeforeTransfer.hasCurrentAccess()).toBe(true);
      expect(jerryGuidanceBeforeTransfer.hasCurrentAccess()).toBe(true);
      expect(tomGuidanceBeforeTransfer.hasCurrentAccess()).toBe(true);

      const transferPromise = office.transferEmployeePosition(tenantId, 'tom', {
        operationKey: 'tom-same-unit-move',
        targetPositionId: 'pos-exec-2',
        expectedEmployeeRevision: tomOrg.revision,
      });

      await expect.poll(() => gates.size).toBe(1);
      const req1 = started[0]!;
      expect(office.hasPendingRestriction({ tenantId, employeeId: 'tom' })).toBe(true);
      expect(office.hasPendingRestriction({ tenantId, employeeId: 'jerry' })).toBe(false);
      expect(office.hasPendingRestriction({ tenantId, employeeId: 'chief' })).toBe(false);
      expect(office.hasPendingRestriction({ tenantId })).toBe(true);
      // 3b682169: employee-specific narrowing invalidates ONLY target employee, leaving Chief and teammates current!
      expect(tomGuidanceBeforeTransfer.hasCurrentAccess()).toBe(false);
      expect(tomGuidanceBeforeTransfer.isCurrent()).toBe(false);
      expect(chiefGuidanceBeforeTransfer.hasCurrentAccess()).toBe(true);
      expect(chiefGuidanceBeforeTransfer.isCurrent()).toBe(true);
      expect(jerryGuidanceBeforeTransfer.hasCurrentAccess()).toBe(true);
      expect(jerryGuidanceBeforeTransfer.isCurrent()).toBe(true);

      // Second interleaved tenant-wide narrowing keeps restriction held even after first finishes!
      const appsPromise = office.updatePositionApps(tenantId, 'pos-exec', {
        operationKey: 'pos-exec-apps',
        expectedRevision: 1,
        apps: ['office', 'notes'],
      });
      await expect.poll(() => gates.size).toBe(2);
      const req2 = started[1]!;

      gates.get(req1)!.resolve();
      await transferPromise;
      expect(office.hasPendingRestriction({ tenantId, employeeId: 'tom' })).toBe(true);
      expect(office.hasPendingRestriction({ tenantId, employeeId: 'jerry' })).toBe(true);

      gates.get(req2)!.resolve();
      await appsPromise;
      expect(office.hasPendingRestriction({ tenantId })).toBe(false);

      // Late Runtime release for old Runtime inst-1 MUST NOT clear replacement Runtime inst-2's credentialScopes
      // while tom's Worker executes a decide_app_request ('reject') command!
      const tomReq = await office.submitAppRequest(
        tenantId,
        { operationKey: 'jerry-req-cal', appId: 'calendar', reason: 'Schedule check' },
        binding('jerry'),
      );
      const launch1 = await office.prepareWorker(binding('chief'));
      const d1 = await runtime.createDesktop();
      d1.registerApp({
        installationId: 'office',
        name: 'office',
        modulePath: fileURLToPath(new URL('../dist/entry.js', import.meta.url)),
        config: launch1.config,
      });
      const opening1 = d1.openApp('office');
      const inst1 = d1.listApps().find(a => a.status === 'starting')!.instanceId;
      await office.bindWorkerInstance(launch1.bindingId, inst1);
      const app1 = await opening1;
      expect((await app1.beginClose().completion).resourcesReleased).toBe(true);
      // Close proof is intentionally NOT forwarded yet (late release simulation? wait: prepareWorker requires release!)
      // Release inst1 cleanly, open inst2 with the SAME (agentId, incarnationId), then re-deliver stale/late proof for inst1:
      const releaseProof1 = {
        reason: 'close_released' as const,
        hostEpoch: 1,
        agentId: 'chief',
        installationId: 'office',
        incarnationId: binding('chief').incarnationId,
        runtimeInstanceId: inst1,
        releasedAtMs: Date.now(),
      };
      await office.onAppInstanceReleased(releaseProof1);

      const launch2 = await office.prepareWorker(binding('chief'));
      const d2 = await runtime.createDesktop();
      d2.registerApp({
        installationId: 'office',
        name: 'office',
        modulePath: fileURLToPath(new URL('../dist/entry.js', import.meta.url)),
        config: launch2.config,
      });
      const opening2 = d2.openApp('office');
      const inst2 = d2.listApps().find(a => a.status === 'starting')!.instanceId;
      await office.bindWorkerInstance(launch2.bindingId, inst2);
      const app2 = await opening2;

      // Late duplicate release of inst1 MUST NOT delete launch2's credentialScope!
      await office.onAppInstanceReleased(releaseProof1);

      const req2Reg = await fetch(launch2.config.office.endpoint, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + launch2.config.office.credential, 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'register', args: [] }),
      }).then(r => r.json() as Promise<{ ok: true; result: { registrationId: string } }>);

      const rejectPromise = fetch(launch2.config.office.endpoint, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + launch2.config.office.credential, 'content-type': 'application/json' },
        body: JSON.stringify({
          method: 'execute',
          args: [
            req2Reg.result.registrationId,
            {
              kind: 'decide_app_request',
              requestId: tomReq.requestId,
              input: { operationKey: 'chief-rej-jerry', expectedRevision: 1, decision: 'reject', reason: 'Use shared team app.' },
            },
          ],
        }),
      }).then(r => r.json() as Promise<{ ok: boolean; code?: string }>);

      await expect.poll(() => gates.size).toBe(3);
      const req3 = started[2]!;
      expect(office.hasPendingRestriction({ tenantId })).toBe(true);
      gates.get(req3)!.resolve();
      const rejectResp = await rejectPromise;
      expect(rejectResp.ok).toBe(true);
      expect(office.hasPendingRestriction({ tenantId })).toBe(false);

      // Clean release of inst2
      expect((await app2.beginClose().completion).resourcesReleased).toBe(true);
      await office.onAppInstanceReleased({
        reason: 'close_released',
        hostEpoch: 1,
        agentId: 'chief',
        installationId: 'office',
        incarnationId: binding('chief').incarnationId,
        runtimeInstanceId: inst2,
        releasedAtMs: Date.now(),
      });

      // Failed employee-specific narrowing settles HOST_RESTRICTION_UNVERIFIED & blocks ONLY target employee; Chief stays current!
      shouldFailSettlement = true;
      const chiefBeforeFailedTomTransfer = await office.readTrustedGuidance(binding('chief'));
      const helperAfter = (await office.readOrganization(tenantId)).employees.find(e => e.employeeId === 'tom')!;
      await expect(
        office.transferEmployeePosition(tenantId, 'tom', {
          operationKey: 'tom-failed-settlement',
          targetPositionId: 'pos-exec',
          expectedEmployeeRevision: helperAfter.revision,
        }),
      ).rejects.toMatchObject({ code: 'HOST_RESTRICTION_UNVERIFIED' });
      expect(office.hasPendingRestriction({ tenantId, employeeId: 'tom' })).toBe(true);
      expect(office.hasPendingRestriction({ tenantId, employeeId: 'chief' })).toBe(false);
      expect(chiefBeforeFailedTomTransfer.hasCurrentAccess()).toBe(true);
      expect(chiefBeforeFailedTomTransfer.isCurrent()).toBe(true);
      const freshTomGuidanceWhileBlocked = await office.readTrustedGuidance(binding('tom'));
      expect(freshTomGuidanceWhileBlocked.hasCurrentAccess()).toBe(false);
      expect(freshTomGuidanceWhileBlocked.isCurrent()).toBe(false);
      expect(office.hasPendingRestriction({ tenantId })).toBe(true);
    } finally {
      try {
        await runtime.beginClose().completion;
      } finally {
        await office.close();
      }
    }
  });
});
