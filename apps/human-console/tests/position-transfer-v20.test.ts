import { expect, it } from 'vitest';
import type {
  OrganizationEmployee,
  OrganizationPosition,
  OrganizationUnit,
  TaskDetailResponse,
  TransferEmployeePositionResult,
} from '../src/renderer/contracts/api';
import {
  buildTransferEmployeePositionInput,
  classifyTransferScope,
  effectiveUnitHeadId,
  findLowestCommonAncestorUnit,
  isEligibleTransferEvidenceTask,
  TRANSFER_DECISION_REASON_MAX_BYTES,
  validateTransferReceipt,
} from '../src/renderer/features/organization/position-transfer-plan';
import { LocalHumanApiClient } from '../src/renderer/services/local-api-client';

function makeUnit(
  unitId: string,
  parentId: string | null,
  headEmployeeId: string,
  name = unitId,
): OrganizationUnit {
  return {
    unitId,
    parentId,
    headEmployeeId,
    systemRole: null,
    name,
    overview: '',
    charterVersion: 1,
    charterBody: 'Charter',
    active: true,
    revision: 1,
  };
}

function makePos(
  positionId: string,
  unitId: string,
  apps: string[] = ['office'],
  active = true,
  revision = 3,
): OrganizationPosition {
  return {
    positionId,
    unitId,
    name: positionId,
    roleKindId: 'rk-exec',
    brief: 'Position brief',
    briefVersion: 1,
    apps,
    skills: [],
    active,
    revision,
  };
}

function makeEmp(
  employeeId: string,
  unitId: string,
  positionId: string,
  opts: Partial<OrganizationEmployee> = {},
): OrganizationEmployee {
  return {
    employeeId,
    agentId: `agent-${employeeId}`,
    displayName: employeeId,
    name: employeeId,
    role: 'executor',
    departmentId: unitId,
    departmentName: unitId,
    employmentStatus: 'active',
    modelProfile: null,
    active: true,
    unitId,
    unitName: unitId,
    positionId,
    positionName: positionId,
    roleKindId: 'rk-exec',
    roleKindName: 'Executor',
    roleKindCode: 'executor',
    isCompanyHead: false,
    managedUnitIds: [],
    directSupervisorId: null,
    revision: 4,
    activity: {
      employeeId,
      agentId: `agent-${employeeId}`,
      displayName: employeeId,
      role: 'executor',
      employmentStatus: 'active',
      hostStatus: { primary: 'Dormant' },
      blockingReason: 'none',
      blockingDetail: null,
      blockingSince: null,
      nextRetryAt: null,
      pendingAttentionCount: 0,
      associatedTasks: [],
      asOf: '2026-12-15T00:00:00Z',
    },
    ...opts,
  };
}

function makeTaskDetail(
  overrides: Omit<Partial<TaskDetailResponse>, 'task'> & { task?: Partial<TaskDetailResponse['task']> } = {},
): TaskDetailResponse {
  const base: TaskDetailResponse = {
    task: {
      taskId: 'task-1',
      parentId: null,
      level: 'root',
      title: 'Confirm transfer',
      departmentId: null,
      departmentName: null,
      assignee: { kind: 'agent', employeeId: 'head-a', displayName: 'Head A' },
      reviewer: { kind: 'agent', employeeId: 'div-head', displayName: 'Div Head' },
      status: 'accepted',
      currentReqVersion: 2,
      latestSubmissionId: 'sub-2',
      revision: 5,
      dueAt: null,
      originMessageRef: null,
      internalOnly: true,
      cancellationCleanupStatus: null,
      deliveryStage: null,
      deliveryReceipt: null,
      childCounts: {
        total: 0,
        assigned: 0,
        pendingReview: 0,
        revisionRequested: 0,
        accepted: 0,
        cancelledPendingCleanup: 0,
        cancelledSettled: 0,
      },
      updatedAt: '2026-12-15T00:00:00Z',
      ...overrides.task,
    },
    parentSummary: overrides.parentSummary ?? null,
    children: [],
    requirements: overrides.requirements ?? [
      {
        reqVersion: 2,
        briefMarkdown: 'Check links in requirement',
        author: { kind: 'agent', employeeId: 'div-head', displayName: 'Div Head' },
        links: ['office://employees/worker%20one'],
        createdAt: '2026-12-15T00:00:00Z',
      },
    ],
    submissions: overrides.submissions ?? [
      {
        submissionId: 'sub-2',
        subVersion: 1,
        reqVersion: 2,
        submitter: { kind: 'agent', employeeId: 'head-a', displayName: 'Head A' },
        resultMarkdown: 'Approved outgoing move.',
        evidenceLinks: ['office://org-units/team-a', 'office://org-units/team-b'],
        createdAt: '2026-12-15T00:00:00Z',
      },
    ],
    reviewsAndChanges: overrides.reviewsAndChanges ?? [
      {
        recordId: 'rev-1',
        kind: 'accept',
        reqVersion: 2,
        subVersion: 1,
        actor: { kind: 'agent', employeeId: 'div-head', displayName: 'Div Head' },
        taskRevision: 5,
        createdAt: '2026-12-15T00:00:00Z',
      },
    ],
    cancellationRecord: null,
    asOf: '2026-12-15T00:00:00Z',
  };
  return base;
}

it('resolves LCA across a 3-level tree, same unit, root fallback, and cyclic parent pointers', () => {
  const units = [
    makeUnit('root', null, 'chief'),
    makeUnit('div', 'root', 'div-head'),
    makeUnit('team-a', 'div', 'head-a'),
    makeUnit('team-b', 'div', 'head-b'),
    makeUnit('ops', 'root', 'ops-head'),
  ];
  expect(findLowestCommonAncestorUnit(units, 'team-a', 'team-b')?.unitId).toBe('div');
  expect(findLowestCommonAncestorUnit(units, 'team-a', 'team-a')?.unitId).toBe('team-a');
  expect(findLowestCommonAncestorUnit(units, 'team-a', 'ops')?.unitId).toBe('root');
  expect(findLowestCommonAncestorUnit(units, 'missing', 'team-a')).toBeUndefined();

  const cyclic = [
    makeUnit('cyc-a', 'cyc-b', ''),
    makeUnit('cyc-b', 'cyc-a', ''),
  ];
  expect(findLowestCommonAncestorUnit(cyclic, 'cyc-a', 'other')).toBeUndefined();
  expect(effectiveUnitHeadId(cyclic, 'cyc-a')).toBeNull();
});

it('classifies same-unit, same-effective-head, cross-unit, independent unit-head transfer, and sole-occupant blocked', () => {
  const units = [
    makeUnit('root', null, 'chief'),
    makeUnit('div', 'root', 'div-head'),
    makeUnit('team-a', 'div', 'head-a'),
    makeUnit('team-a2', 'div', 'head-a'),
    makeUnit('team-b', 'div', 'head-b'),
  ];
  const positions = [
    makePos('pos-a-1', 'team-a', ['office', 'memory']),
    makePos('pos-a-2', 'team-a', ['office']),
    makePos('pos-a2-exec', 'team-a2', ['office']),
    makePos('pos-b-exec', 'team-b', ['office']),
    makePos('pos-head-a', 'team-a', ['office']),
    makePos('pos-inactive', 'team-b', ['office'], false),
  ];
  const employees = [
    makeEmp('head-a', 'team-a', 'pos-head-a', { managedUnitIds: ['team-a', 'team-a2'] }),
    makeEmp('head-a-backup', 'team-a', 'pos-head-a'),
    makeEmp('worker', 'team-a', 'pos-a-1'),
    makeEmp('backup', 'team-a', 'pos-a-1'),
    makeEmp('sole', 'team-a2', 'pos-a2-exec'),
  ];

  // Unit head WITH a position backup is independently eligible to transfer positions (appointment stays unchanged)
  expect(classifyTransferScope(units, positions, employees, employees[0]!, 'pos-b-exec')).toMatchObject({
    eligible: true,
    mode: 'cross_unit',
    lcaUnit: { unitId: 'div' },
  });

  // Blocked if sole occupant on active source position
  expect(classifyTransferScope(units, positions, employees, employees[4]!, 'pos-b-exec')).toMatchObject({
    eligible: false,
  });

  // Blocked if target position inactive or equal
  expect(classifyTransferScope(units, positions, employees, employees[2]!, 'pos-inactive')).toMatchObject({
    eligible: false,
  });
  expect(classifyTransferScope(units, positions, employees, employees[2]!, 'pos-a-1')).toMatchObject({
    eligible: false,
  });

  // Same unit -> same_manager
  expect(classifyTransferScope(units, positions, employees, employees[2]!, 'pos-a-2')).toMatchObject({
    eligible: true,
    mode: 'same_manager',
  });

  // Distinct unit with same head -> same_manager
  expect(classifyTransferScope(units, positions, employees, employees[2]!, 'pos-a2-exec')).toMatchObject({
    eligible: true,
    mode: 'same_manager',
  });

  // Cross-unit -> cross_unit with lcaUnit='div' and lcaHeadId='div-head'
  expect(classifyTransferScope(units, positions, employees, employees[2]!, 'pos-b-exec')).toMatchObject({
    eligible: true,
    mode: 'cross_unit',
    lcaUnit: { unitId: 'div' },
    sourceHeadId: 'head-a',
    targetHeadId: 'head-b',
    lcaHeadId: 'div-head',
  });
});

it('validates bilateral, shared bilateral, child-internal, department/position URI links, and lca_decision evidence', () => {
  const baseParams = {
    employeeId: 'worker one',
    sourceUnitId: 'team-a',
    sourcePositionId: 'pos-a',
    targetUnitId: 'team-b',
    targetPositionId: 'pos-b',
    sourceHeadId: 'head-a',
    targetHeadId: 'head-b',
    lcaHeadId: 'div-head',
  };

  // Valid bilateral_source (links split across requirement & submission) & lca_decision
  const srcDetail = makeTaskDetail();
  expect(isEligibleTransferEvidenceTask(srcDetail, { ...baseParams, role: 'bilateral_source' })).toBe(true);
  expect(isEligibleTransferEvidenceTask(srcDetail, { ...baseParams, role: 'lca_decision' })).toBe(true);
  expect(isEligibleTransferEvidenceTask(srcDetail, { ...baseParams, role: 'bilateral_target' })).toBe(false);

  // Shared bilateral task submitted by head-a, reviewed by head-b, using departments + positions links
  const sharedChildDetail = makeTaskDetail({
    task: {
      parentId: 'root-parent',
      level: 'child',
      internalOnly: false,
      assignee: { kind: 'agent', employeeId: 'head-a', displayName: 'Head A' },
      reviewer: { kind: 'agent', employeeId: 'head-b', displayName: 'Head B' },
    },
    parentSummary: {
      taskId: 'root-parent',
      parentId: null,
      level: 'root',
      internalOnly: true,
    } as TaskDetailResponse['parentSummary'],
    requirements: [
      {
        reqVersion: 2,
        briefMarkdown: 'Shared task req',
        author: { kind: 'agent', employeeId: 'head-b', displayName: 'Head B' },
        links: ['office://employees/worker%20one', 'office://departments/team-a'],
        createdAt: '2026-12-15T00:00:00Z',
      },
    ],
    submissions: [
      {
        submissionId: 'sub-2',
        subVersion: 1,
        reqVersion: 2,
        submitter: { kind: 'agent', employeeId: 'head-a', displayName: 'Head A' },
        resultMarkdown: 'Both heads agree',
        evidenceLinks: ['office://positions/pos-b'],
        createdAt: '2026-12-15T00:00:00Z',
      },
    ],
  });
  expect(isEligibleTransferEvidenceTask(sharedChildDetail, { ...baseParams, role: 'bilateral_shared' })).toBe(true);

  // Rejections: non-accepted, originMessageRef !== null, non-internal, stale reqVersion, missing link
  expect(
    isEligibleTransferEvidenceTask(makeTaskDetail({ task: { status: 'pending_review' } }), {
      ...baseParams,
      role: 'bilateral_source',
    }),
  ).toBe(false);
  expect(
    isEligibleTransferEvidenceTask(
      makeTaskDetail({ task: { originMessageRef: { conversationId: 'dm', messageId: 'm1' } } }),
      { ...baseParams, role: 'bilateral_source' },
    ),
  ).toBe(false);
  expect(
    isEligibleTransferEvidenceTask(makeTaskDetail({ task: { internalOnly: false }, parentSummary: null }), {
      ...baseParams,
      role: 'bilateral_source',
    }),
  ).toBe(false);
  expect(
    isEligibleTransferEvidenceTask(
      makeTaskDetail({
        submissions: [
          {
            submissionId: 'sub-2',
            subVersion: 1,
            reqVersion: 1,
            submitter: { kind: 'agent', employeeId: 'head-a', displayName: 'Head A' },
            resultMarkdown: 'Old req version',
            evidenceLinks: ['office://org-units/team-a', 'office://org-units/team-b'],
            createdAt: '2026-12-15T00:00:00Z',
          },
        ],
      }),
      { ...baseParams, role: 'bilateral_source' },
    ),
  ).toBe(false);
  expect(
    isEligibleTransferEvidenceTask(
      makeTaskDetail({
        submissions: [
          {
            submissionId: 'sub-2',
            subVersion: 1,
            reqVersion: 2,
            submitter: { kind: 'agent', employeeId: 'head-a', displayName: 'Head A' },
            resultMarkdown: 'Missing target link',
            evidenceLinks: ['office://org-units/team-a'],
            createdAt: '2026-12-15T00:00:00Z',
          },
        ],
      }),
      { ...baseParams, role: 'bilateral_source' },
    ),
  ).toBe(false);
});

it('builds TransferEmployeePositionInput, validates receipts, and posts exact v20 position-transfer path', async () => {
  expect(() =>
    buildTransferEmployeePositionInput({
      operationKey: 'op-bad',
      employee: { revision: 4 },
      sourcePosition: { positionId: 'pos-a', revision: 2 },
      targetPosition: { positionId: 'pos-b', revision: 5 },
      mode: 'cross_unit',
      evidence: {
        kind: 'lca_decision',
        decisionTaskId: 'dec-1',
        expectedDecisionTaskRevision: 7,
        reason: 'a'.repeat(TRANSFER_DECISION_REASON_MAX_BYTES + 1),
      },
    }),
  ).toThrow();

  const payload = buildTransferEmployeePositionInput({
    operationKey: 'op-transfer-1',
    employee: { revision: 4 },
    sourcePosition: { positionId: 'pos-a', revision: 2 },
    targetPosition: { positionId: 'pos-b', revision: 5 },
    mode: 'cross_unit',
    evidence: {
      kind: 'bilateral',
      sourceTaskId: 'src-task',
      expectedSourceTaskRevision: 3,
      targetTaskId: 'dst-task',
      expectedTargetTaskRevision: 6,
    },
  });

  const receipt: TransferEmployeePositionResult = {
    employeeId: 'emp/1',
    previousPositionId: 'pos-a',
    positionId: 'pos-b',
    previousUnitId: 'team-a',
    unitId: 'team-b',
    revision: 5,
    evidenceKind: 'bilateral',
    lcaUnitId: 'div',
    evidenceTaskIds: ['dst-task', 'src-task'],
    reconfirmationRequiredAppIds: ['memory'],
    coveredByNewPositionAppIds: ['office'],
  };

  expect(validateTransferReceipt(receipt, 'emp/1', 'pos-b', 4)).toBe(true);
  expect(validateTransferReceipt({ ...receipt, revision: 4 }, 'emp/1', 'pos-b', 4)).toBe(false);
  expect(validateTransferReceipt(receipt, 'emp/other', 'pos-b', 4)).toBe(false);

  const requests: Array<{ url: string; method?: string; body?: unknown }> = [];
  const client = new LocalHumanApiClient('http://127.0.0.1:43120/api/v1', async (url, opts) => {
    requests.push({
      url: String(url),
      method: opts?.method,
      body: opts?.body ? JSON.parse(String(opts.body)) : undefined,
    });
    return Response.json(receipt);
  });

  await expect(client.transferEmployeePosition('co/1', 'emp/1', payload)).resolves.toEqual(receipt);
  expect(requests).toEqual([
    {
      url: 'http://127.0.0.1:43120/api/v1/tenants/co%2F1/organization/employees/emp%2F1/position-transfer',
      method: 'POST',
      body: payload,
    },
  ]);
});
