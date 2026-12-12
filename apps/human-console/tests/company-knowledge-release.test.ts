import { afterEach, expect, it, vi } from 'vitest';
import type { PublishedKnowledgeDetail } from '../src/renderer/contracts/api';
import { FixtureHumanApiClient } from '../src/renderer/services/fixture-client';
import { LocalHumanApiClient } from '../src/renderer/services/local-api-client';
import {
  clearCompanyKnowledgeDraft, readCompanyKnowledgeDraft, saveCompanyKnowledgeDraft,
} from '../src/renderer/stores/ui-preferences';

afterEach(() => vi.unstubAllGlobals());

const intent = {
  tenantId: 'company-a', knowledgeId: 'knowledge-a', operationKey: 'owner-release-a',
  expectedRevision: 7, publishedVersion: 2,
};
const snapshot: PublishedKnowledgeDetail = {
  knowledgeId: intent.knowledgeId, title: 'Synthetic checklist', departmentId: 'department-a',
  audience: 'department', revision: intent.expectedRevision, publishedVersion: intent.publishedVersion,
  body: 'Approved text only <img src="https://example.invalid/proof"><script>test only</script>',
  sourceTasks: [{ entity_type: 'task', id: 'source-a' }], publishedAt: '2026-12-12T00:00:00.000Z',
};
const base = 'http://127.0.0.1:4500/api/v1';
const path = '/tenants/company-a/organization/published-knowledge';

it('only loads approved list and the exact selected version using scoped GET paths', async () => {
  const urls: string[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  const request = new AbortController();
  const client = new LocalHumanApiClient(base, async (url, options) => {
    urls.push(String(url));
    signals.push(options?.signal);
    expect(options?.method).toBe('GET');
    expect(options?.body).toBeUndefined();
    if (urls.length === 1) return Response.json({ items: [{ ...snapshot, body: undefined }], nextCursor: 'new+key' });
    if (urls.length === 2) return Response.json(snapshot);
    if (urls.length === 3) return Response.json({ ...snapshot, knowledgeId: 'wrong-record' });
    return Response.json({ ...snapshot, sourceTasks: [{ entity_type: 'message', id: 'not-authorized' }] });
  });
  const page = await client.listOwnerPublishedKnowledge(intent.tenantId, { limit: 20, cursor: 'old+key' }, { signal: request.signal });
  expect(page.nextCursor).toBe('new+key');
  expect(await client.readOwnerPublishedKnowledge(intent.tenantId, intent.knowledgeId, { signal: request.signal })).toEqual(snapshot);
  await expect(client.readOwnerPublishedKnowledge(intent.tenantId, intent.knowledgeId)).rejects.toMatchObject({ status: 502 });
  await expect(client.readOwnerPublishedKnowledge(intent.tenantId, intent.knowledgeId)).rejects.toMatchObject({ status: 502 });
  expect(urls).toEqual([
    base + path + '?limit=20&cursor=old%2Bkey',
    base + path + '/knowledge-a',
    base + path + '/knowledge-a',
    base + path + '/knowledge-a',
  ]);
  expect(signals.slice(0, 2)).toEqual([request.signal, request.signal]);
});

it('keeps exact receipt identity and refuses to treat a malformed success as approval', async () => {
  const sends: string[] = [];
  const receipt = { knowledgeId: intent.knowledgeId, publishedVersion: 2, revision: 8, audience: 'company' };
  const client = new LocalHumanApiClient(base, async (url, options) => {
    expect(String(url)).toBe(base + path + '/knowledge-a/company-release');
    expect(options?.method).toBe('POST');
    sends.push(String(options?.body));
    return Response.json(sends.length === 1 ? { ...receipt, publishedVersion: 3 } : receipt);
  });
  const supplied = { ...intent, body: snapshot.body, sourceTasks: snapshot.sourceTasks, audience: 'company' };
  await expect(client.publishCompanyKnowledge(intent.tenantId, intent.knowledgeId, supplied)).rejects.toMatchObject({
    status: 502, retryable: true,
  });
  expect(await client.publishCompanyKnowledge(intent.tenantId, intent.knowledgeId, supplied)).toEqual(receipt);
  expect(sends).toHaveLength(2);
  expect(sends[0]).toBe(sends[1]);
  expect(JSON.parse(sends[0]!)).toEqual({ operationKey: 'owner-release-a', expectedRevision: 7, publishedVersion: 2 });
});

it('stores only scoped retry metadata and will not clear a different intent', () => {
  const disk = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => disk.set(key, value),
    removeItem: (key: string) => disk.delete(key),
  });
  const supplied = { ...intent, body: snapshot.body, sources: snapshot.sourceTasks };
  expect(saveCompanyKnowledgeDraft(supplied)).toBe(true);
  expect(readCompanyKnowledgeDraft(intent.tenantId)).toEqual(intent);
  expect(readCompanyKnowledgeDraft('company-b')).toBeNull();
  expect([...disk.values()]).toEqual([JSON.stringify(intent)]);
  expect(clearCompanyKnowledgeDraft({ ...intent, operationKey: 'new-approval' })).toBe(false);
  expect(clearCompanyKnowledgeDraft(intent)).toBe(true);
  expect(readCompanyKnowledgeDraft(intent.tenantId)).toBeNull();

  const valid = { ...intent, expectedRevision: -3 };
  disk.set('human-console:v1:tenant:company-a:pending-company-knowledge', JSON.stringify(valid));
  expect(readCompanyKnowledgeDraft(intent.tenantId)).toBeNull();
  vi.stubGlobal('localStorage', { setItem: () => { throw new Error('disk denied'); } });
  expect(saveCompanyKnowledgeDraft(intent)).toBe(false);
});

it('does not advertise or simulate a company approval in the older fixture', async () => {
  const fixture = new FixtureHumanApiClient();
  const company = (await fixture.getBootstrapStatus()).companies[0]!;
  expect((await fixture.getOrganization(company.tenantId)).supportsCompanyKnowledgeRelease).toBeUndefined();
  await expect(fixture.listOwnerPublishedKnowledge()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(fixture.readOwnerPublishedKnowledge()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(fixture.publishCompanyKnowledge()).rejects.toMatchObject({ code: 'NOT_FOUND' });
});
