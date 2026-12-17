import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

export function acceptedNotices(db, {inputDigest,inputBytes}) {
  return db.prepare(`SELECT a.requestId,a.agentId,a.grantId,a.attentionId,a.handoffRequestId AS modelRequestId
    FROM attention a JOIN requestMembers m ON m.requestId=a.handoffRequestId AND m.attentionId=a.attentionId
    JOIN modelRequests q ON q.requestId=m.requestId AND q.agentId=a.agentId
    JOIN modelAttempts w ON w.requestId=q.requestId AND w.attemptOrdinal=q.acceptedAttempt
    WHERE a.status='HandedOff' AND m.covered=1 AND q.status='accepted' AND w.inputDigest=? AND w.inputBytes=?`)
    .all(inputDigest,inputBytes);
}

export function bounded(promise, description, ms = 14000) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('Timed out awaiting ' + description)), ms);
  })]).finally(() => clearTimeout(timer));
}

function modelPacket(raw, res) {
  const wire = JSON.parse(raw);
  const text = wire.messages.map(m => typeof m.content === 'string' ? m.content : '').join('\n');
  const views = [...text.matchAll(/<view\s+([^>]+)>([\s\S]*?)<\/view>/g)].map(match => ({
    ...Object.fromEntries([...match[1].matchAll(/(\w+)="([^"]*)"/g)].map(attr => [attr[1], attr[2]])),
    body: match[2],
  })).filter(view => view.app_name === 'office');
  const findView = (type, name) => views.find(v => v.view_type === type && (!name || v.view_name === name));
  const view = (type, name) => {
    const result = findView(type, name);
    assert.ok(result, 'Missing ' + type + '/' + name + ' in ' + views.map(v => v.view_type + '/' + v.view_name).join(', '));
    return result;
  };
  const home = findView('Home');
  const system = wire.messages.find(message=>message.role==='system')?.content;
  const role = home?.body.match(/^# Office · (.+)$/m)?.[1] ??
    (typeof system==='string' ? system.match(/^Employee: (.+)$/m)?.[1] : undefined);
  assert.ok(role, 'Missing Office employee identity');
  const closed = once(res, 'close');
  const tail = wire.messages.at(-1)?.content;
  const notes = typeof tail === 'string' && tail.startsWith('<attention_events>')
    ? [...tail.matchAll(/<event\b[^>]*>[\s\S]*?<\/event>/g)].map(match => match[0]) : [];
  return { role, view, wire, res, closed, hasView: (type, name) => Boolean(findView(type, name)),
    inputDigest:createHash('sha256').update(raw).digest('hex'), inputBytes:Buffer.byteLength(raw),
    // Compare rendered notices across turns without depending on private Outbox IDs in model input.
    noteIds: notes.map(note => createHash('sha256').update(note).digest('hex')), notes,
    ref(type, label, name) {
      const v = view(type, name);
      const selected = [...v.body.matchAll(/\[([^\]]+)\]\(([^):]+):EntityRef\)/g)].find(m => m[1] === label);
      assert.ok(selected, 'Missing current ' + type + ' link ' + label + ' in ' + v.body);
      return v.app_id + '.' + v.view_id + '.' + selected[2];
    },
  };
}

let sequence = 0;
function answer(packet, calls = []) {
  const { res } = packet;
  if (res.writableEnded || res.destroyed) return;
  const completionId = 'fixture-' + (++sequence);
  const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({ id: completionId,
    object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
  const delta = calls.length ? { role: 'assistant', tool_calls: calls.map(({ id, name, args }, index) =>
    ({ index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } :
    { role: 'assistant', content: 'I have reviewed the current Office responsibilities.' };
  res.end(frame(delta, null) + frame({}, calls.length ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
}

export function scriptedActors({ httpErrorForRole, additionalActors = [] } = {}) {
  const roles = new Map(), pending = new Set(), trace = [];
  const failed = Promise.withResolvers();
  failed.promise.catch(() => {});
  let stopping = false;
  for (const role of ['Chief', 'Router', 'Executor', ...additionalActors]) {
    let current, waiting = Promise.withResolvers();
    const observedNotes = new Set(), presentedNotes = new Set();
    const actor = {
      seenNotes: () => new Set(presentedNotes),
      receive(packet) {
        assert.ok(!current || current.res.destroyed, role + ' received simultaneous model requests.');
        for (const id of packet.noteIds) presentedNotes.add(id);
        trace.push(role + ' received ' + packet.noteIds.length + ' Notes');
        current = packet;
        waiting.resolve(packet);
      },
      async take() { return current ?? bounded(Promise.race([waiting.promise,failed.promise]), role + ' model request'); },
      release(packet, calls) {
        assert.equal(packet, current);
        current = null;
        waiting = Promise.withResolvers();
        trace.push(role + ' sent ' + (calls?.map(c=>c.name).join(',') || 'Final'));
        answer(packet, calls);
      },
      async finish() {
        const packet = await this.take();
        this.release(packet);
      },
      async step(type, toolName, argsFor, { name, refs = [], error, duplicate = false } = {}) {
        const packet = await this.take(), view = packet.view(type, name);
        const publicName = 'office-' + type + '-' + toolName;
        assert.ok(packet.wire.tools.some(t => t.function.name === publicName), role + ' not offered ' + publicName);
        const args = { args: argsFor(packet), refSlots: refs };
        if (packet.wire.tools.find(t => t.function.name === publicName).function.parameters.required.includes('view_id'))
          args.view_id = view.view_id;
        const calls = Array.from({ length: duplicate ? 2 : 1 }, () => ({ id: 'call-' + (++sequence), name: publicName, args }));
        this.release(packet, calls);
        const following = await this.take();
        return calls.map(call => {
          const result = following.wire.messages.find(m => m.role === 'tool' && m.tool_call_id === call.id);
          assert.ok(result, 'Missing original tool result ' + publicName + ' / ' + call.id + ': ' + JSON.stringify(following.wire.messages.map(m =>
            ({r:m.role, id:m.tool_call_id, calls:m.tool_calls?.map(c=>c.id), match:JSON.stringify(m).includes(call.id), heads:m.role==='tool'?m.content:undefined}))));
          const output = JSON.stringify(result.content);
          if (error) assert.ok(output.includes(error), publicName + ' result ' + output);
          else {
            const raw = typeof result.content === 'string' ? result.content : output;
            assert.doesNotMatch(raw, /"code"\s*:|"success"\s*:\s*false/, publicName + ' result ' + output);
          }
          return result;
        });
      },
      async demand(label, before = observedNotes) {
        const packet = await this.take();
        const fresh = packet.noteIds.filter(id => !before.has(id));
        assert.ok(fresh.length, role + ' lacks new durable demand for ' + label);
        assert.ok(packet.view('Home').body.includes(label), role + ' Home did not surface ' + label);
        for (const id of packet.noteIds) observedNotes.add(id);
        return fresh.at(-1);
      },
      async open(type, label, name) {
        return this.step('Home', 'open_detail', p => ({target:p.ref(type, label, name)}), {refs:['target']});
      },
      async deliverAndReplay(title, argsFor) {
        const args = argsFor(await this.take());
        const options = { name: 'Owner', refs: ['delivery_for'] };
        const [delivered] = await this.step('Conversation', 'send_message', () => args, options);
        if (!(await this.take()).hasView('Conversation', 'Owner')) {
          await this.step('Home', 'search', () => ({ query: 'Owner', entity_types: ['dm'] }));
          await this.open('SearchResults', 'Owner');
        }
        const [replayed] = await this.step('Conversation', 'send_message', packet => ({
          ...args,
          delivery_for: packet.ref('Conversation', title, 'Owner'),
        }), options);
        assert.equal(replayed.content, delivered.content);
        return [delivered, replayed];
      },
      async cancel(taskName, operationKey, effects, reason, error) {
        return this.step('TaskDetail', 'cancel_task', () => ({ operation_key: operationKey, external_effects: effects, reason }),
          { name: taskName, error });
      },
    };
    roles.set(role, actor);
  }
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const packet = modelPacket(Buffer.concat(chunks), res);
      const actor = roles.get(packet.role);
      assert.ok(actor, 'Unexpected fixture employee ' + packet.role);
      const status = !stopping && httpErrorForRole?.(packet.role);
      if (status) {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: status, message: 'Fixture refused the request.' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      pending.add(packet);
      res.once('close', () => pending.delete(packet));
      if (stopping) answer(packet);
      else actor.receive(packet);
    } catch (error) { failed.reject(error); res.destroy(error); }
  });
  return { server, trace, chief:roles.get('Chief'), router:roles.get('Router'), executor:roles.get('Executor'),
    actor: name => roles.get(name),
    stop() { stopping = true; for (const packet of pending) answer(packet); } };
}
