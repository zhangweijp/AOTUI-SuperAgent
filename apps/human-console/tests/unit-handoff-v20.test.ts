import { expect, it } from 'vitest';
import type { OrganizationEmployee, OrganizationUnit, UnitHandoff } from '../src/renderer/contracts/api';
import {
  buildApplyUnitHandoffInput,
  buildCancelUnitHandoffInput,
  buildInitiateUnitHandoffInput,
  describeHandoffReadinessBlockers,
  eligibleCoordinationCandidates,
  eligibleIncomingHeadCandidates,
  HANDOFF_REASON_MAX_BYTES,
  selectActiveUnitHandoff,
} from '../src/renderer/features/organization/unit-handoff-plan';
import { LocalHumanApiClient } from '../src/renderer/services/local-api-client';

function makeEmp(
  employeeId: string,
  unitId: string,
  displayName = employeeId,
  active = true,
): OrganizationEmployee {
  return {
    employeeId,
    agentId: `agent-${employeeId}`,
    displayName,
    name: displayName,
    role: 'executor',
    departmentId: unitId,
    departmentName: unitId,
    employmentStatus: active ? 'active' : 'inactive',
    modelProfile: null,
    active,
    unitId,
    unitName: unitId,
    positionId: `pos-${employeeId}`,
    positionName: `pos-${employeeId}`,
    roleKindId: 'rk-exec',
    roleKindName: 'Executor',
    roleKindCode: 'executor',
    isCompanyHead: false,
    managedUnitIds: [],
    directSupervisorId: null,
    revision: 1,
    activity: {
      employeeId,
      agentId: `agent-${employeeId}`,
      displayName,
      role: 'executor',
      employmentStatus: active ? 'active' : 'inactive',
      hostStatus: { primary: 'Dormant' },
      blockingReason: 'none',
      blockingDetail: null,
      blockingSince: null,
      nextRetryAt: null,
      pendingAttentionCount: 0,
      associatedTasks: [],
      asOf: '2026-12-15T00:00:00Z',
    },
  };
}

function makeHandoff(overrides: Partial<UnitHandoff> = {}): UnitHandoff {
  return {
    handoffId: 'handoff-1',
    unitId: 'dept-ops',
    outgoingEmployeeId: 'grace',
    incomingEmployeeId: 'lin',
    initiatedBy: 'human',
    state: 'preparing',
    revision: 2,
    createdAt: '2026-12-15T00:00:00Z',
    updatedAt: '2026-12-15T00:00:00Z',
    appliedAt: null,
    tasks: [
      {
        taskId: 't-out',
        duty: 'outgoing',
        required: true,
        assigneeId: 'grace',
        reviewerId: 'chief',
        status: 'accepted',
        revision: 3,
      },
      {
        taskId: 't-in',
        duty: 'incoming',
        required: true,
        assigneeId: 'lin',
        reviewerId: 'chief',
        status: 'accepted',
        revision: 2,
      },
    ],
    readiness: {
      readyToApply: true,
      unitHeadMatchesOutgoing: true,
      incomingActive: true,
      incomingHasOfficeInstallation: true,
      unacceptedRequiredTaskIds: [],
      mismatchedRequiredTaskIds: [],
      ...overrides.readiness,
    },
    ...overrides,
  };
}

const unit: OrganizationUnit = {
  unitId: 'dept-ops',
  parentId: 'root',
  headEmployeeId: 'grace',
  systemRole: null,
  name: 'Ops',
  overview: '',
  charterVersion: 1,
  charterBody: 'Ops charter',
  active: true,
  revision: 5,
};

it('selects active handoff and sorts incoming & coordination candidates cleanly', () => {
  const handoffs = [
    makeHandoff({ handoffId: 'old', state: 'completed' }),
    makeHandoff({ handoffId: 'other-unit', unitId: 'dept-del', state: 'preparing' }),
    makeHandoff({ handoffId: 'current', unitId: 'dept-ops', state: 'preparing' }),
  ];
  expect(selectActiveUnitHandoff(handoffs, 'dept-ops')?.handoffId).toBe('current');
  expect(selectActiveUnitHandoff(handoffs, 'missing')).toBeUndefined();

  const employees = [
    makeEmp('grace', 'dept-ops', 'Grace'),
    makeEmp('alex', 'dept-del', 'Alex'),
    makeEmp('inactive', 'dept-ops', 'Inactive', false),
    makeEmp('lin', 'dept-ops', 'Lin'),
    makeEmp('bob', 'dept-ops', 'Bob'),
  ];
  expect(eligibleIncomingHeadCandidates(employees, unit).map(e => e.employeeId)).toEqual([
    'bob',
    'lin',
    'alex',
  ]);
  expect(eligibleCoordinationCandidates(employees, 'grace', 'lin').map(e => e.employeeId)).toEqual([
    'alex',
    'bob',
  ]);
});

it('describes ready state and all five readiness blockers', () => {
  expect(describeHandoffReadinessBlockers(makeHandoff())).toEqual([]);

  const blocked = makeHandoff({
    readiness: {
      readyToApply: false,
      unitHeadMatchesOutgoing: false,
      incomingActive: false,
      incomingHasOfficeInstallation: false,
      unacceptedRequiredTaskIds: ['t-out', 't-in'],
      mismatchedRequiredTaskIds: ['t-in'],
    },
  });
  const messages = describeHandoffReadinessBlockers(blocked);
  expect(messages).toHaveLength(5);
  expect(messages.some(m => m.includes('2 项必需交接任务'))).toBe(true);
});

it('builds initiate/apply/cancel payloads cleanly with deduped coordination IDs and byte guard', () => {
  expect(() =>
    buildInitiateUnitHandoffInput({
      operationKey: 'op-init-bad',
      unit,
      incomingEmployeeId: 'grace',
    }),
  ).toThrow();
  expect(() =>
    buildInitiateUnitHandoffInput({
      operationKey: 'op-init-long',
      unit,
      incomingEmployeeId: 'lin',
      reason: 'r'.repeat(HANDOFF_REASON_MAX_BYTES + 1),
    }),
  ).toThrow();

  const init = buildInitiateUnitHandoffInput({
    operationKey: 'op-init',
    unit,
    incomingEmployeeId: 'lin',
    reason: '  Rotate Ops head  ',
    coordinationEmployeeIds: ['alex', 'grace', 'lin', 'bob', 'alex'],
  });
  expect(init).toEqual({
    operationKey: 'op-init',
    unitId: 'dept-ops',
    incomingEmployeeId: 'lin',
    expectedUnitRevision: 5,
    reason: 'Rotate Ops head',
    coordinationEmployeeIds: ['alex', 'bob'],
  });

  expect(() =>
    buildApplyUnitHandoffInput({
      operationKey: 'op-apply-blocked',
      handoff: makeHandoff({
        readiness: {
          readyToApply: false,
          unitHeadMatchesOutgoing: true,
          incomingActive: true,
          incomingHasOfficeInstallation: true,
          unacceptedRequiredTaskIds: ['t-out'],
          mismatchedRequiredTaskIds: [],
        },
      }),
      unit,
    }),
  ).toThrow();

  expect(
    buildApplyUnitHandoffInput({ operationKey: 'op-apply', handoff: makeHandoff(), unit }),
  ).toEqual({
    operationKey: 'op-apply',
    expectedHandoffRevision: 2,
    expectedUnitRevision: 5,
  });

  expect(
    buildCancelUnitHandoffInput({
      operationKey: 'op-cancel',
      handoff: makeHandoff(),
      reason: '  Postpone until next sprint  ',
    }),
  ).toEqual({
    operationKey: 'op-cancel',
    expectedHandoffRevision: 2,
    reason: 'Postpone until next sprint',
  });
});

it('calls LocalHumanApiClient unit handoff endpoints with exact paths and query encoding', async () => {
  const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
  const preparing = makeHandoff({ state: 'preparing', revision: 1 });
  const completed = makeHandoff({ state: 'completed', revision: 2 });
  const cancelled = makeHandoff({ state: 'cancelled', revision: 2 });
  const replies: unknown[] = [[preparing], preparing, completed, cancelled];

  const client = new LocalHumanApiClient('http://127.0.0.1:43120/api/v1', async (url, opts) => {
    calls.push({
      url: String(url),
      method: opts?.method,
      body: opts?.body ? JSON.parse(String(opts.body)) : undefined,
    });
    return Response.json(replies.shift());
  });

  await expect(client.listUnitHandoffs('co/1', 'unit/ops')).resolves.toEqual([preparing]);
  await expect(
    client.initiateUnitHandoff('co/1', {
      operationKey: 'op-i',
      unitId: 'unit/ops',
      incomingEmployeeId: 'lin',
      expectedUnitRevision: 5,
    }),
  ).resolves.toEqual(preparing);
  await expect(
    client.applyUnitHandoff('co/1', 'handoff/1', {
      operationKey: 'op-a',
      expectedHandoffRevision: 1,
      expectedUnitRevision: 5,
    }),
  ).resolves.toEqual(completed);
  await expect(
    client.cancelUnitHandoff('co/1', 'handoff/1', {
      operationKey: 'op-c',
      expectedHandoffRevision: 1,
      reason: 'No longer needed',
    }),
  ).resolves.toEqual(cancelled);

  expect(calls).toEqual([
    {
      url: 'http://127.0.0.1:43120/api/v1/tenants/co%2F1/organization/unit-handoffs?unitId=unit%2Fops',
      method: 'GET',
      body: undefined,
    },
    {
      url: 'http://127.0.0.1:43120/api/v1/tenants/co%2F1/organization/unit-handoffs',
      method: 'POST',
      body: {
        operationKey: 'op-i',
        unitId: 'unit/ops',
        incomingEmployeeId: 'lin',
        expectedUnitRevision: 5,
      },
    },
    {
      url: 'http://127.0.0.1:43120/api/v1/tenants/co%2F1/organization/unit-handoffs/handoff%2F1/apply',
      method: 'POST',
      body: {
        operationKey: 'op-a',
        expectedHandoffRevision: 1,
        expectedUnitRevision: 5,
      },
    },
    {
      url: 'http://127.0.0.1:43120/api/v1/tenants/co%2F1/organization/unit-handoffs/handoff%2F1/cancel',
      method: 'POST',
      body: {
        operationKey: 'op-c',
        expectedHandoffRevision: 1,
        reason: 'No longer needed',
      },
    },
  ]);
});
