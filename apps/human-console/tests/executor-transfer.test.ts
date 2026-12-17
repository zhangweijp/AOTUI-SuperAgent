import { afterEach, expect, it, vi } from 'vitest';
import type { TaskDetailResponse } from '../src/renderer/contracts/api';
import { approvedTransferResult } from '../src/renderer/features/organization/executor-transfer-plan';
import { LocalHumanApiClient } from '../src/renderer/services/local-api-client';
import { clearExecutorTransferDraft, readExecutorTransferDraft, saveExecutorTransferDraft } from '../src/renderer/stores/ui-preferences';

afterEach(() => vi.unstubAllGlobals());

const source = { departmentId: 'original', routerId: 'source-router', chiefId: 'team-chief', employeeName: 'S. Employee', employeeRevision: 3 };
const intent = { tenantId: 'original-company', employeeId: 'move me', departmentId: 'destination dept', operationKey: 'selected-once',
  expectedRevision: 3, planTaskId: 'approved-plan', expectedPlanRevision: 5 };

function acceptedPlan(): TaskDetailResponse {
  return {
    task: { taskId: intent.planTaskId, status: 'accepted', level: 'root', parentId: null, internalOnly: true, revision: 5,
      assignee: { employeeId: source.routerId }, reviewer: { employeeId: source.chiefId }, currentReqVersion: 2, latestSubmissionId: 'checked' },
    reviewsAndChanges: [{ kind: 'accept', actor: { employeeId: source.chiefId }, taskRevision: 5, reqVersion: 2, subVersion: 3 }],
    submissions: [{ submissionId: 'checked', submitter: { employeeId: source.routerId }, subVersion: 3, reqVersion: 2,
      resultMarkdown: 'Original agreed plan', evidenceLinks: ['office://employees/move%20me','office://departments/destination%20dept'] }],
  } as TaskDetailResponse;
}

it('requires the actual accepted current submission and both complete, exact typed references', () => {
  const check = (row: TaskDetailResponse) => approvedTransferResult(row, source, intent.employeeId, intent.departmentId);
  expect(check(acceptedPlan())?.resultMarkdown).toBe('Original agreed plan');
  for (const invalidate of [
    (x: TaskDetailResponse) => { x.task.internalOnly = false; },
    (x: TaskDetailResponse) => { x.task.status = 'pending_review'; },
    (x: TaskDetailResponse) => { x.task.assignee.employeeId = 'different-router'; },
    (x: TaskDetailResponse) => { x.reviewsAndChanges[0]!.actor.employeeId = 'not-the-chief'; },
    (x: TaskDetailResponse) => { x.reviewsAndChanges[0]!.subVersion = 2; },
    (x: TaskDetailResponse) => { x.task.revision += 1; },
    (x: TaskDetailResponse) => { x.submissions[0]!.evidenceLinks[1] = 'office://tasks/destination%20dept'; },
    (x: TaskDetailResponse) => { x.submissions[0]!.evidenceLinks[0] += '/suffix'; },
    (x: TaskDetailResponse) => { x.task.latestSubmissionId = 'other-submission'; },
  ]) {
    const row = acceptedPlan(); invalidate(row);
    expect(check(row)).toBeUndefined();
  }
});

it('posts only the exact plan and employee revisions and verifies the returned employee and department', async () => {
  const posts: string[] = [];
  const receipt = { employeeId: intent.employeeId, departmentId: intent.departmentId, revision: 4 };
  const client = new LocalHumanApiClient('http://127.0.0.1:4000/api/v1', async (url, opts) => {
    expect(String(url)).toBe('http://127.0.0.1:4000/api/v1/tenants/original-company/organization/employees/move%20me/department-transfer');
    expect(opts?.method).toBe('POST');
    posts.push(String(opts?.body));
    return Response.json(posts.length === 1 ? { ...receipt, revision: 6 } : receipt);
  });
  const input = { ...intent, planSummary: 'not written by endpoint', jobRole: 'should not change' };
  await expect(client.transferExecutor(intent.tenantId, intent.employeeId, input)).rejects.toMatchObject({ status: 502, retryable: true });
  expect(await client.transferExecutor(intent.tenantId, intent.employeeId, input)).toEqual(receipt);
  expect(posts[1]).toBe(posts[0]);
  expect(JSON.parse(posts[0]!)).toEqual({
    operationKey: 'selected-once', departmentId: 'destination dept', expectedRevision: 3, planTaskId: 'approved-plan', expectedPlanRevision: 5,
  });
});

it('can recover an operation without retaining its plan content or crossing a tenant', () => {
  const memory = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key),
  });
  const input = { ...intent, plan: acceptedPlan() };
  expect(saveExecutorTransferDraft(input)).toBe(true);
  expect(readExecutorTransferDraft('another-company')).toBeNull();
  expect(readExecutorTransferDraft(intent.tenantId)).toEqual(intent);
  expect([...memory.values()].join('')).not.toContain('Original agreed plan');
  expect(clearExecutorTransferDraft({ ...intent, operationKey: 'different-commitment' })).toBe(false);
  expect(clearExecutorTransferDraft(intent)).toBe(true);
  expect(readExecutorTransferDraft(intent.tenantId)).toBeNull();
});
