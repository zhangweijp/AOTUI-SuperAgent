import { expect, it } from 'vitest';
import { LocalHumanApiClient } from '../src/renderer/services/local-api-client';

it('uses only the scoped owner position route, preserves absent replies for exact retry, and accepts exact edit/no-op receipts', async () => {
  const tenantId = 'test/company', employeeId = 'selected/employee';
  const signal = new AbortController().signal;
  const input = { operationKey: 'original-position', expectedRevision: 4, positionBrief: '' };
  const requests: { method?: string; path: string; body: unknown }[] = [];
  const client = new LocalHumanApiClient('http://127.0.0.1:43120/api/v1', async (url, opts) => {
    expect(opts?.signal).toBe(signal);
    requests.push({ method: opts?.method, path: new URL(String(url)).pathname, body: JSON.parse(String(opts?.body)) });
    const changed = { employeeId, revision: 5 };
    switch (requests.length) {
      case 1: return new Response(null, { status: 200 });
      case 2: return Response.json({ ...changed, employeeId: 'selected/different' });
      case 3: return Response.json({ ...changed, revision: 3 });
      case 4: return Response.json({ ...changed, revision: 6 });
      case 5: return Response.json({ ...changed, role: 'untrusted-field' });
      default: return Response.json({ employeeId, revision: 4 });
    }
  });
  const onlyIntended = { ...input, role: 'do-not-send', position: 'do-not-send', hostQuiescent: true, tenantId: 'do-not-send' };
  const edit = () => client.editPositionBrief(tenantId, employeeId, onlyIntended, { signal });
  for (let i = 0; i < 4; i++) await expect(edit()).rejects.toMatchObject({ status: 502, retryable: true });
  await expect(edit()).resolves.toEqual({ employeeId, revision: 5 });
  await expect(edit()).resolves.toEqual({ employeeId, revision: 4 });
  const path = '/api/v1/tenants/test%2Fcompany/organization/employees/selected%2Femployee/position-brief';
  expect(requests).toEqual(Array.from({ length: 6 }, () => ({ method: 'POST', path, body: input })));
});
