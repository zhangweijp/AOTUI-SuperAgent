import { afterEach, expect, it, vi } from 'vitest';
import { LocalHumanApiClient } from '../src/renderer/services/local-api-client';
import {
  clearRouterHandoffDraft, readRouterHandoffDraft, saveRouterHandoffDraft,
} from '../src/renderer/stores/ui-preferences';

afterEach(() => vi.unstubAllGlobals());

const tenantId = 'test company', taskId = 'accepted task';
const reference = { departmentId: 'finance', taskRevision: 7, submissionId: 'selected-document', documentVersion: 3,
  outgoingEmployeeId: 'original-router', outgoingRevision: 4, incomingEmployeeId: 'next-router', incomingRevision: 6 };
const body = '正文第一行\n\n已共享的交接说明仅作工作参考。';
const preview = { ...reference, taskId, body };
const intent = { ...reference, operationKey: 'one-approved-handoff' };
const receipt = { ...reference, taskId, outgoingRevision: 5, incomingRevision: 7 };
const apiUrl = 'http://127.0.0.1:43120/api/v1';

it('reads the authoritative exact task and sends only the approved version and people, never the document', async () => {
  const calls: unknown[] = [];
  const signal = new AbortController().signal;
  const replies = [preview, { ...receipt, taskId: 'another' }, { ...receipt, documentVersion: 2 },
    { ...receipt, incomingEmployeeId: 'another-executor' }, { ...receipt, outgoingRevision: 4 }, { ...receipt, body: 'ignore' }];
  const client = new LocalHumanApiClient(apiUrl, async (url, options) => {
    expect(String(url)).toBe(apiUrl + '/tenants/test%20company/organization/router-handoffs/accepted%20task');
    expect(options?.signal).toBe(signal);
    calls.push({ method: options?.method, body: options?.body && JSON.parse(String(options.body)) });
    return Response.json(replies.shift());
  });
  await expect(client.readRouterHandoff(tenantId, taskId, { signal })).resolves.toEqual(preview);
  const extra = { ...intent, body, taskId };
  const send = () => client.confirmRouterHandoff(tenantId, taskId, extra, { signal });
  for (let i = 0; i < 4; i++) await expect(send()).rejects.toMatchObject({ status: 502, retryable: true });
  await expect(send()).resolves.toEqual(receipt);
  expect(calls).toEqual([{ method: 'GET', body: undefined },
    ...Array.from({ length: 5 }, () => ({ method: 'POST', body: intent }))]);
});

it('refuses a wrong task, empty document, same participant, or unversioned preview and preserves the precise Host refusal', async () => {
  const replies = [
    Response.json({ ...preview, taskId: 'different' }),
    Response.json({ ...preview, body: '  ' }),
    Response.json({ ...preview, incomingEmployeeId: preview.outgoingEmployeeId }),
    Response.json({ ...preview, documentVersion: 0 }),
    Response.json({ error: { code: 'REVISION_CONFLICT', message: '接任者尚未认可此版本。' } }, { status: 409 }),
  ];
  const client = new LocalHumanApiClient(apiUrl, async () => replies.shift()!);
  for (let i = 0; i < 4; i++) await expect(client.readRouterHandoff(tenantId, taskId)).rejects.toMatchObject({ status: 502 });
  await expect(client.readRouterHandoff(tenantId, taskId)).rejects.toMatchObject({
    status: 409, code: 'REVISION_CONFLICT', message: '接任者尚未认可此版本。',
  });
});

it('retains only scoped original IDs and revisions for a retry and does not overwrite an outstanding operation', () => {
  const records = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => records.set(key, value),
    removeItem: (key: string) => records.delete(key),
  });
  const draft = { tenantId, taskId, ...intent };
  const extra = { ...draft, body, document: preview, otherText: 'no-body-storage' };
  expect(saveRouterHandoffDraft(extra)).toBe(true);
  expect([...records.values()].join()).not.toContain('no-body-storage');
  expect([...records.values()].join()).not.toContain('正文第一行');
  expect(readRouterHandoffDraft('other tenant')).toBeNull();
  expect(readRouterHandoffDraft(tenantId)).toEqual(draft);
  const different = { ...draft, operationKey: 'attempted-replacement' };
  expect(saveRouterHandoffDraft(different)).toBe(false);
  expect(clearRouterHandoffDraft(different)).toBe(false);
  expect(clearRouterHandoffDraft(draft)).toBe(true);
  expect(readRouterHandoffDraft(tenantId)).toBeNull();
});
