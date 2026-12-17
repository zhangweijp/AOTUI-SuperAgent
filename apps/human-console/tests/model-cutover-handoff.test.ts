import { expect, it } from 'vitest';
import type { ModelHandoffPreview, PreviewModelHandoffInput } from '../src/renderer/contracts/api';
import { LocalHumanApiClient } from '../src/renderer/services/local-api-client';

const route = '/api/v1/tenants/own%20company/organization/employees/employee%20one/model-cutover/handoff';
const signal = new AbortController().signal;
const task = { taskId: 'task one', revision: 8, reqVersion: 3, excerpt: ' 是这段\r\n文字 ' };
const evidence = { taskId: 'linked', revision: 6, reqVersion: 5, excerpt: '关联原文' };
const input: PreviewModelHandoffInput = {
  operationKey: 'original-key', expectedControlRevision: 6, modelProfileId: 'selected-profile', expectedProfileRevision: 9,
  task, evidence,
};
const preview: ModelHandoffPreview = {
  approval: 'one-snapshot', target: { profileId: input.modelProfileId, configurationRevision: 9, providerId: 'compatible',
    modelId: 'approved-synthetic-target', baseURL: 'https://approved.test/v1' },
  system: 'Fixed synthetic system', content: 'Exact synthetic outbound text',
  budget: { estimated: 600, inputLimit: 600, outputReserved: 200, contextWindow: 800 },
};
const receipt = { status: 'queued', agentId: 'selected-agent', modelProfileId: input.modelProfileId, controlRevision: 6 };
const source = { taskId: task.taskId, revision: task.revision, reqVersion: task.reqVersion, brief: 'before' + task.excerpt + 'after',
  evidence: [{ taskId: evidence.taskId, revision: evidence.revision, reqVersion: evidence.reqVersion, brief: evidence.excerpt }] };
const who = ['own company', 'employee one'] as const;
const opts = { signal };

it('uses scoped routes, keeps exact source text, and sends only the same narrow selection + approval', async () => {
  const calls: unknown[] = [];
  const client = new LocalHumanApiClient('http://127.0.0.1:43120/api/v1', async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push({ path, method: init?.method, body: init?.body && JSON.parse(String(init.body)) });
    expect(init?.signal).toBe(signal);
    return Response.json(path.endsWith('/source/task%20one') ? source : path.endsWith('/preview') ? preview :
      { ...receipt, text: 'not a queue result' });
  });
  const extra = {
    ...input, task: { ...task, brief: 'private-task-brief' }, evidence: { ...evidence, brief: 'private-evidence' },
    apiKey: 'do-not-send', content: 'do-not-send', system: 'do-not-send', budget: 'do-not-send',
  };
  await expect(client.readModelHandoffSource(...who, task.taskId, opts)).resolves.toEqual(source);
  const approved = await client.previewModelHandoff(...who, extra, opts);
  expect(approved).toEqual(preview);
  await expect(client.submitModelHandoff(...who, { ...extra, approval: approved.approval }, opts)).resolves.toEqual(receipt);
  expect(calls).toEqual([
    { path: route + '/source/task%20one', method: 'GET', body: undefined },
    { path: route + '/preview', method: 'POST', body: input },
    { path: route, method: 'POST', body: { ...input, approval: preview.approval } },
  ]);
});

it('fails closed on inconsistent source, recipient, context budget, or queue receipts and forwards a precise refusal', async () => {
  const replies = [
    Response.json({ ...source, taskId: 'other-task' }),
    Response.json({ ...source, evidence: [{ ...source.evidence[0], reqVersion: 0 }] }),
    Response.json({ ...preview, target: { ...preview.target, configurationRevision: 10 } }),
    Response.json({ ...preview, target: { ...preview.target, profileId: 'different' } }),
    Response.json({ ...preview, budget: { ...preview.budget, estimated: 601 } }),
    Response.json({ ...preview, budget: { ...preview.budget, outputReserved: 201 } }),
    Response.json({ error: { code: 'CONFLICT', message: '目标模型上下文上限未知。' } }, { status: 409 }),
    Response.json({ ...receipt, controlRevision: 7 }),
    Response.json({ ...receipt, status: 'answered', text: 'not a queue result' }),
  ];
  const client = new LocalHumanApiClient('http://127.0.0.1:43120/api/v1', async () => replies.shift()!);
  for (let i = 0; i < 2; i++) await expect(client.readModelHandoffSource(...who, task.taskId)).rejects.toMatchObject({ status: 502 });
  for (let i = 0; i < 4; i++) await expect(client.previewModelHandoff(...who, input)).rejects.toMatchObject({ status: 502 });
  await expect(client.previewModelHandoff(...who, input)).rejects.toMatchObject({ status: 409, message: '目标模型上下文上限未知。' });
  for (let i = 0; i < 2; i++) await expect(client.submitModelHandoff(...who, { ...input, approval: preview.approval })).rejects.toMatchObject({ status: 502 });
});
