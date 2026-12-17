import { expect, it } from 'vitest';
import { LocalHumanApiClient } from '../src/renderer/services/local-api-client';

it('accepts only the selected equipment and Owner-decision receipts and repeats the original write on retry', async () => {
  const company = 'test/company', positionId = 'selected/position', requestId = 'selected/request';
  const expected = { positionId, unitId: 'unit', revision: 8 };
  const recorded = { requestId, revision: 5, state: 'approved', decidedByKind: 'human' };
  const replies = [
    null, { ...expected, apps: ['office'] }, { ...expected, apps: ['memory', 'office'] },
    { ...expected, skills: ['policy'] },
    { ...recorded, decidedByKind: 'employee' }, recorded,
  ];
  const calls: { path: string; body: unknown }[] = [];
  const client = new LocalHumanApiClient('http://127.0.0.1:43120/api/v1', async (url, options) => {
    calls.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(options?.body)) });
    const response = replies.shift();
    return response === null ? new Response(null, { status: 200 }) : Response.json(response);
  });

  const apps = { operationKey: 'change-apps', expectedRevision: 7, apps: ['office', 'memory'] };
  const update = () => client.updatePositionApps(company, positionId, apps);
  await expect(update()).rejects.toMatchObject({ status: 502, retryable: true });
  await expect(update()).rejects.toMatchObject({ status: 502, retryable: true });
  await expect(update()).resolves.toEqual({ ...expected, apps: ['memory', 'office'] });
  const skills = { operationKey: 'change-skills', expectedRevision: 7, skills: ['policy'] };
  await expect(client.updatePositionSkills(company, positionId, skills)).resolves.toEqual({ ...expected, skills: ['policy'] });

  const decision = { operationKey: 'approve-once', expectedRevision: 4, decision: 'approve' as const };
  const approve = () => client.decideAppRequest(company, requestId, decision);
  await expect(approve()).rejects.toMatchObject({ status: 502, retryable: true });
  await expect(approve()).resolves.toEqual(recorded);
  const root = '/api/v1/tenants/test%2Fcompany/organization';
  expect(calls).toEqual([
    ...Array.from({ length: 3 }, () => ({ path: root + '/positions/selected%2Fposition/apps', body: apps })),
    { path: root + '/positions/selected%2Fposition/skills', body: skills },
    ...Array.from({ length: 2 }, () => ({ path: root + '/app-requests/selected%2Frequest/decision', body: decision })),
  ]);
});
