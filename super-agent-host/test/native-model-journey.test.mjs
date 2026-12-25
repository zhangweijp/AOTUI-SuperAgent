import { nativeStream } from './fixtures/catalog-streams.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { declaredFunctionNames } from '../src/agent/provider-diagnostics.mjs';
import { userTextReader } from '../src/agent/wire-text.mjs';
import { provisionHostSpace } from '../src/storage/index.mjs';
import { scriptedCompanyNames } from './fixtures/office-company.mjs';
import { launch, closeHost, until } from './fixtures/real-host.mjs';

const tool = 'office-Conversation-send_message';
const question = '请确认收到这条消息 🚀';
const answer = '已收到你的消息。';
const key = 'synthetic-native-journey';
const callId = 'local-call-1';

test('Chat and Responses keep message-level positions and function declarations', () => {
  const chat = { messages: [{ role: 'user', content: 'Hello' }], tools: [{ type: 'function', function: { name: tool } }] };
  const responses = { input: [{ role: 'user', content: [{ type: 'input_text', text: 'Hello' }] }],
    tools: [{ type: 'function', name: tool }] };
  for (const [id, body] of [['compatible', chat], ['openai', responses]]) {
    const read = userTextReader(body, id);
    assert.equal(read({ wireMessageIndex: 0, wireMessageCount: 1 }).toString(), 'Hello');
    assert.deepEqual([...declaredFunctionNames(body, id)], [tool]);
  }
});

for (const providerId of ['anthropic', 'google']) {
  const google = providerId === 'google';
  const model = google ? 'gemini-2.5-flash' : 'claude-sonnet-4-5';

  test(providerId + ' indexes individual blocks and rejects non-user evidence', () => {
    const text = value => google ? { text: value } : { type: 'text', text: value };
    const system = [text('first'), text('second')];
    const calls = ['a','b'].map(id => google ? { functionCall: { id } } : { type: 'tool_use', id });
    const results = ['a','b'].map(id => google ? { functionResponse: { id } } : { type: 'tool_result', tool_use_id: id });
    const user = [text('page'), text('通知检查🚀')];
    const read = userTextReader(google ? { systemInstruction: { parts: system }, contents: [
      { role: 'user', parts: [text('prompt')] }, { role: 'model', parts: calls },
      { role: 'user', parts: results }, { role: 'user', parts: user },
    ] } : { system, messages: [
      { role: 'user', content: [text('prompt')] }, { role: 'assistant', content: calls },
      { role: 'user', content: [...results, ...user] },
    ] }, providerId);
    const at = (wireMessageIndex, wireMessageCount = 1, textRange) => read({ wireMessageIndex, wireMessageCount, textRange });
    for (const i of [0, 1, 3, 4, 5, 6, 9]) assert.equal(at(i), undefined);
    assert.equal(at(6, 2), undefined);
    assert.equal(at(7).toString(), 'page');
    assert.equal(at(8, 1, { startUtf8: 6, endUtf8: 16 }).toString(), '检查🚀');
    assert.equal(at(8, 1, { startUtf8: 6, endUtf8: 17 }), undefined);
  });

  for (const repair of [false, true]) test(providerId + (repair ? ' revoked key → repair →' : ' discovery →') +
    ' real Host → Office reply → restart and replay', { timeout: 70000 }, async t => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'native-journey-')));
    const root = join(dir, 'space'), descriptor = join(dir, 'api.json');
    const refused = google ? 403 : 401;
    let host, failure, turns = 0, rejections = 0;
    const provider = createServer(async (req, res) => {
      try {
        const credential = req.headers[google ? 'x-goog-api-key' : 'x-api-key'];
        assert.equal(req.headers.authorization, undefined);
        if (!google) assert.equal(req.headers['anthropic-version'], '2023-06-01');
        if (req.method === 'GET') {
          assert.equal(credential, key);
          assert.equal(new URL(req.url, 'http://localhost').pathname, google ? '/v1beta/models' : '/v1/models');
          res.end(JSON.stringify(google ? { models: [{ name: 'models/' + model }] } : { data: [{ id: model }] }));
          return;
        }
        assert.equal(req.url, google ? '/v1beta/models/' + model + ':streamGenerateContent?alt=sse' : '/v1/messages');
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        if (repair && credential === key) {
          rejections++;
          res.writeHead(refused, {'content-type':'application/json'}).end('{"error":{"message":"invalid credential"}}');
          return;
        }
        assert.equal(credential, repair ? key + '-updated' : key);
        const body = JSON.parse(Buffer.concat(chunks));
        if (!google) assert.equal(body.model, model);
        const blocks = google ? body.contents.flatMap(m => m.parts) : body.messages.flatMap(m => m.content);
        let args;
        if (++turns === 1) {
          assert.ok(declaredFunctionNames(body, providerId).has(tool));
          const text = blocks.map(b => b.text).join('\n');
          assert.ok(text.includes(question));
          const owner = text.match(/<view [^>]*view_type="Conversation"[^>]*view_name="Owner"[^>]*>/)?.[0];
          assert.ok(owner, 'Expected the current Owner conversation');
          const declaration = google ? body.tools.flatMap(g => g.functionDeclarations).find(f => f.name === tool).parametersJsonSchema
            : body.tools.find(f => f.name === tool).input_schema;
          args = { args: { operation_key: 'native-reply', content: answer, request_attention: false }, refSlots: [] };
          if (declaration.required.includes('view_id')) args.view_id = owner.match(/view_id="([^"]+)"/)[1];
        } else {
          const result = blocks.find(b => google ? b.functionResponse?.id === callId : b.tool_use_id === callId);
          assert.ok(result, 'Expected the tool result in the active or restored conversation');
          if (google) assert.ok(blocks.some(b => b.functionCall?.id === callId && b.thoughtSignature === 'fixture-signature'));
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(nativeStream(google, model, args, tool, callId));
      } catch (error) {
        failure ??= error;
        res.writeHead(400).end();
      }
    });
    t.after(async () => {
      try { if (host) await closeHost(host.owner); }
      finally { provider.closeAllConnections(); provider.close(); await rm(dir, { recursive: true, force: true }); }
    });
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    provisionHostSpace(root);
    host = await launch(root, descriptor);
    const draft = { providerId, apiKey: key, baseURL: 'http://127.0.0.1:' + provider.address().port + (google ? '/v1beta' : '/v1') };
    assert.ok((await host.api('system/bootstrap-status')).managedNativeProviderIds.includes(providerId));
    const list = await host.api('system/model-profiles/discover', { ...draft, operationKey: 'list' });
    assert.deepEqual(list.modelIds, [model]);
    const { profile } = await host.api('system/model-profiles', { ...draft, operationKey: 'save', modelId: list.modelIds[0] });
    const company = await host.api('companies', { operationKey: 'create', name: 'Synthetic', modelProfileId: profile.profileId,
      employeeNames: scriptedCompanyNames });
    assert.equal(company.status, 'ready');
    const path = 'tenants/' + company.tenantId + '/chief/messages';
    async function send(operationKey, content, expected) {
      const {message} = await host.api(path, { operationKey, content });
      if (repair && operationKey === 'initial') {
        const blocked = await until(async () => {
          if (failure) throw failure;
          const state = await host.api('tenants/' + company.tenantId + '/governance/host');
          return state.agents.find(row => row.role === 'chief').activity;
        }, a => a.blockingReason === 'provider_auth_or_config_error', 'Expected a blocked message');
        assert.equal(blocked.blockingDetail, 'PROVIDER_HTTP_' + refused);
        assert.equal(blocked.modelProfileId, profile.profileId);
        assert.equal(turns, 0);
        const {profile:updated} = await host.api('system/model-profiles', {
          ...draft, modelId:model, operationKey:'rotate', profileId:blocked.modelProfileId, label:profile.label,
          expectedLabel:profile.label, expectedRevision:profile.configurationRevision, apiKey:key + '-updated',
        });
        assert.equal(updated.configurationRevision, profile.configurationRevision + 1);
      }
      await until(async () => {
        if (failure) throw failure;
        const state = await host.api('tenants/' + company.tenantId + '/governance/host');
        const chief = state.agents.find(row => row.role === 'chief');
        return { turns, pending: chief.pendingAttentionCount, state: chief.activity.hostStatus,
          reason: chief.activity.blockingReason, detail: chief.activity.blockingDetail };
      }, row => row.turns >= expected && !row.pending && (row.state.primary === 'Dormant' || row.state.substate === 'HotIdle'),
      'Expected completed runs');
      const messages = (await host.api(path)).items;
      assert.equal(messages.filter(m => m.content === answer).length, 1);
      assert.deepEqual(messages.filter(m => m.content === content).map(m => [m.messageId, m.dispatchState]),
        [[message.messageId, 'handoff_completed']]);
      assert.equal(turns, expected);
      assert.equal(rejections, repair ? 1 : 0);
    }
    await send('initial', question, 2);
    await closeHost(host.owner);
    host = null;
    host = await launch(root, descriptor);
    await send('follow-up', '请继续。', 3);
    await closeHost(host.owner);
    host = null;
    const db = new DatabaseSync(join(root, 'host.sqlite'), { readOnly: true });
    try {
      const runs = db.prepare('SELECT body FROM runSettlements ORDER BY rowid').all().map(row => JSON.parse(row.body));
      if (repair) assert.equal(runs.shift().attempts[0].httpStatus, refused);
      assert.deepEqual(runs.map(r => r.kind), ['tool-round', 'normal-final', 'normal-final']);
      for (const row of runs) {
        assert.equal(row.attempts[0].usage.inputTokens, 8);
        assert.equal(row.attempts[0].usage.outputTokens, 5);
      }
    } finally { db.close(); }
  });
}
