import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { scriptedCompanyNames } from './fixtures/office-company.mjs';

const privateIntake = 'PRIVATE-OLD-OWNER-ONLY-533';
const withheldDuty = 'PRIVATE-QUEUED-OWNER-ONLY-723';
const oldBrief = 'REPLACED-REQUIREMENT-781';
const primaryExcerpt = '核对四月账单，下一步须确认 PO04 与 GR04 的数量差。';
const unselectedText = 'UNSELECTED-PRIMARY-855';
const largeExcerpt = '核'.repeat(820);
const primaryBrief = [unselectedText, primaryExcerpt, largeExcerpt].join('\n');
const evidenceExcerpt = 'PO04 and GR04 agree on 30 items.';
const evidenceBrief = 'UNSELECTED-EVIDENCE-373\n' + evidenceExcerpt;
const submitted = 'PRIVATE-SUBMISSION-650';
const probeText = 'New synthetic connectivity check, independent of the business task.';
const probeAnswer = 'Probe reached the selected recipient.';
const handoffAnswer = 'Read-only advice: compare the approved excerpts against the invoice.';
const primaryTitle = 'Reconcile April quantities';
const evidenceTitle = 'Approved April record';

const listen = async server => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
};

for (const scenario of ['answered', 'limits-changed-in-queue', 'grant-revoked-in-queue', 'partial']) {
  test('Owner-approved read-only Office handoff: ' + scenario, { timeout: 65000 }, t => exerciseHandoff(t, scenario));
}

async function exerciseHandoff(t, scenario) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'aotui-model-handoff-')));
  const root = join(parent, 'space'), descriptor = join(parent, 'endpoint.json');
  const launcher = fileURLToPath(new URL('../src/desktop-launch.mjs', import.meta.url));
  const model = scriptedActors({ additionalActors: ['Hold1','Hold2'] }), { chief, executor: router } = model;
  const packets = [];
  const target = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    packets.push({ method: req.method, path: req.url, raw: Buffer.concat(parts),
      intendedCredential: req.headers.authorization === 'Bearer handoff-target-synthetic' });
    const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({ id: 'handoff-fixture-' + packets.length,
      object: 'chat.completion.chunk', model: 'handoff-model', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' }).end(frame({
      role: 'assistant', content: packets.length === 1 ? probeAnswer : handoffAnswer,
    }, null) + frame({}, scenario === 'partial' ? 'length' : 'stop') + 'data: [DONE]\n\n');
  });
  const [oldURL, targetURL] = await Promise.all([listen(model.server), listen(target)]);
  let child, exit, api, stderr = '', stage = 'launcher';
  async function start() {
    child = spawn(process.execPath, [launcher, '--data-dir', root, '--descriptor', descriptor], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-5000); });
    exit = once(child, 'exit');
    await Promise.race([once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) }), exit.then(() => { throw Error(stderr); })]);
    const { apiUrl, token } = JSON.parse(await readFile(descriptor));
    api = async (path, body, status = 200, ownerToken = token) => {
      const res = await fetch(apiUrl + '/' + path, { method: body ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json', 'x-aotui-local-token': ownerToken },
        ...(body && { body: JSON.stringify(body) }) });
      const result = await res.json();
      assert.equal(res.status, status, path + ' ' + JSON.stringify(result));
      assert.doesNotMatch(JSON.stringify(result), /handoff-target-synthetic|handoff-prior-synthetic/);
      return result;
    };
  }
  async function stop() {
    if (!child) return;
    const launched = child, pending = exit;
    child = undefined;
    launched.kill('SIGTERM');
    const [code] = await bounded(pending, 'handoff Host finalization').catch(async error => {
      launched.kill('SIGKILL');
      await pending;
      throw error;
    });
    assert.equal(code, 0, stderr);
  }
  async function until(read, predicate) {
    let value;
    for (let i = 0; i < 140; i++) {
      value = await read();
      if (predicate(value)) return value;
      await delay(70);
    }
    assert.fail('State did not converge: ' + JSON.stringify(value));
  }
  const ledger = read => {
    const db = new DatabaseSync(join(root, 'host.sqlite'), { readOnly: true });
    try { db.exec('PRAGMA busy_timeout=3000'); return read(db); } finally { db.close(); }
  };

  try {
    await start();
    const { profile: prior } = await api('system/model-profiles', { operationKey: 'prior', providerId: 'compatible',
      modelId: 'prior-model', baseURL: oldURL + '/v1', apiKey: 'handoff-prior-synthetic' });
    const { profile: alternative } = await api('system/model-profiles', { operationKey: 'target', providerId: 'compatible',
      modelId: 'handoff-model', baseURL: targetURL + '/explicit', apiKey: 'handoff-target-synthetic' });
    const seed = { operationKey: 'company', name: 'Explicit read-only handoff', overview: 'Synthetic data only',
      modelProfileId: prior.profileId, employeeNames: scriptedCompanyNames };
    const company = await api('companies', seed), other = await api('companies', { ...seed, operationKey: 'other-company' });
    const path = 'tenants/' + company.tenantId + '/', governance = path + 'governance/host', intake = path + 'chief/messages';
    const governs = async () => (await api(governance)).agents.find(row => row.displayName === scriptedCompanyNames.companyHead);
    const employee = await governs();
    const relative = 'organization/employees/' + employee.employeeId, profilePath = path + relative, route = profilePath + '/model-cutover';
    const status = async () => (await api(profilePath)).profile.modelCutover;
    const control = (action, operationKey, expectedControlRevision, httpStatus) => api(governance + '/actions',
      { action, operationKey, expectedControlRevision, agentId: employee.agentId, reason: 'Only the synthetic Chief.' }, httpStatus);
    const detail = async taskId => {
      const { asOf, ...current } = await api(path + 'tasks/' + taskId);
      return current;
    };

    stage = 'real Office writes and settled prior Chief review turn';
    const { message } = await api(intake, { operationKey: 'private-intake', content: privateIntake });
    await chief.demand('Owner');
    await chief.open('Home', 'Owner');
    assert.ok((await chief.take()).view('Conversation', 'Owner').body.includes(privateIntake));
    await chief.step('Home', 'create_task', p => ({ operation_key: 'approved-record', title: evidenceTitle,
      brief: evidenceBrief, assignee: p.ref('Home', 'Executor'), internal_only: true }), { refs: ['assignee'] });
    await router.demand(evidenceTitle);
    await router.finish();
    await chief.step('Home', 'create_task', p => ({ operation_key: 'primary-task', title: primaryTitle, brief: oldBrief,
      assignee: p.ref('Home', 'Executor'), origin_message: p.ref('Conversation', 'Owner message ' + message.seq, 'Owner') }),
    { refs: ['assignee', 'origin_message'] });
    await router.demand(primaryTitle);
    await router.finish();
    await chief.open('Home', primaryTitle);
    await chief.step('TaskDetail', 'update_requirements', p => ({ operation_key: 'share-current-task-source',
      brief: primaryBrief, reason: 'EXCLUDED-REVIEW-CHANGE-953', links: [p.ref('Home', evidenceTitle)] }),
    { name: primaryTitle, refs: ['links[0]'] });
    await chief.finish();
    await router.demand(primaryTitle);
    await router.open('Home', primaryTitle);
    await router.step('TaskDetail', 'submit_work', () => ({ operation_key: 'excluded-submission', result: submitted }), { name: primaryTitle });
    await router.finish();
    await chief.demand(primaryTitle);
    await chief.open('Home', primaryTitle);
    assert.ok((await chief.take()).view('TaskDetail', primaryTitle).body.includes(submitted));
    await chief.finish();
    await until(() => api(governance), view => view.capacity.activeRuns === 0 &&
      view.agents.find(a => a.agentId === employee.agentId).pendingAttentionCount === 0);
    const { items } = await api(path + 'tasks');
    const primaryId = items.find(task => task.title === primaryTitle).taskId;
    const evidenceId = items.find(task => task.title === evidenceTitle).taskId;
    const primaryBefore = await detail(primaryId), evidenceBefore = await detail(evidenceId);
    assert.equal(primaryBefore.task.status, 'pending_review');
    assert.equal(primaryBefore.task.reviewer.employeeId, employee.employeeId);
    const sourceRow = ({ task }, brief) => ({ taskId: task.taskId, revision: task.revision, reqVersion: task.currentReqVersion, brief });
    const expectedSource = { ...sourceRow(primaryBefore, primaryBrief), evidence: [sourceRow(evidenceBefore, evidenceBrief)] };
    const selected = ({ taskId, revision, reqVersion }, excerpt) => ({ taskId, revision, reqVersion, excerpt });

    stage = 'verified Pause, isolated successor, and separate successful connectivity probe';
    const initialRevision = employee.operationalControl.controlRevision;
    await control('pause', 'pause', initialRevision);
    const available = await until(status, s => s?.status === 'available');
    const afterOldResourcesReleased = Date.now();
    const targetBinding = { modelProfileId: alternative.profileId, expectedProfileRevision: alternative.configurationRevision };
    const staged = await api(route, { operationKey: 'stage', expectedControlRevision: available.controlRevision, ...targetBinding });
    const expectedControlRevision = staged.controlRevision;
    const modelIntent = { expectedControlRevision, ...targetBinding };
    const queued = { agentId: employee.agentId, modelProfileId: alternative.profileId, controlRevision: expectedControlRevision, status: 'queued' };
    const baseLimits = { profileId: alternative.profileId, configurationRevision: alternative.configurationRevision,
      providerId: 'compatible', baseURL: alternative.baseURL, modelId: alternative.modelId,
      contextWindow: 2200, maxInputTokens: 1500, maxOutputTokens: 196, validUntilMs: Date.now() + 3600000,
      wirePolicy: 'compatible-chat-utf8-total-v1' };
    const setLimits = async limits => {
      const file = join(root, 'model-handoff-limits.json');
      await writeFile(file + '.fixture', JSON.stringify(limits), { mode: 0o600, flag: 'wx' });
      await rename(file + '.fixture', file);
    };
    if (scenario !== 'answered') {
      // No probe, no evidence selected. Keep the actual permits occupied until
      // after commit to separate the final-wire check from preview and admission.
      stage = scenario;
      await setLimits(baseLimits);
      const input = { ...modelIntent, operationKey: 'one-task', task: selected(expectedSource, primaryExcerpt) };
      const preview = await api(route + '/handoff/preview', input);
      assert.deepEqual(JSON.parse(preview.content), { task: input.task });
      const intent = { ...input, approval: preview.approval };
      const blocked = scenario !== 'partial';
      const holders = blocked ? ['Hold1', 'Hold2'] : [];
      for (const name of holders) {
        const { tenantId } = await api('companies', { ...seed, operationKey: name, employeeNames: { ...seed.employeeNames, companyHead: name } });
        await api('tenants/' + tenantId + '/chief/messages', { operationKey: 'hold', content: 'Hold one ordinary permit.' });
        await model.actor(name).take();
      }
      assert.deepEqual(await api(route + '/handoff', intent), queued);
      let resumeRevision = expectedControlRevision;
      if (blocked) {
        assert.deepEqual((await status()).handoff, { status: 'queued' });
        assert.equal(packets.length, 0);
        if (scenario === 'grant-revoked-in-queue') {
          const { agents, capacity } = await api(governance);
          assert.equal(capacity.activeRuns, holders.length);
          const officeGrant = agents.find(a => a.agentId === employee.agentId).appGrants
            .find(grant => grant.appDefinitionId === 'office' && grant.status === 'active');
          assert.ok(officeGrant);
          const { agent } = await api(governance + '/actions', { action: 'revoke_app_grant', operationKey: 'revoke-queued-handoff-source',
            expectedControlRevision, agentId: employee.agentId, reason: 'Withdraw the already queued synthetic task source.',
            installationId: officeGrant.installationId, grantId: officeGrant.grantId });
          assert.equal(agent.operationalControl.paused, true);
          assert.equal(agent.appGrants.find(grant =>
            grant.installationId === officeGrant.installationId && grant.grantId === officeGrant.grantId)?.status, 'revoked');
          resumeRevision = agent.operationalControl.controlRevision;
          assert.equal(resumeRevision, expectedControlRevision + 1);
        } else {
          // Still fits; a different approved budget must nevertheless block the old request.
          await setLimits({ ...baseLimits, maxInputTokens: baseLimits.maxInputTokens + 1 });
        }
        for (const name of holders) await model.actor(name).finish();
      }
      const expected = { status: blocked ? 'not-sent' : 'sent-unconfirmed' };
      await until(status, s => s?.handoff?.status === expected.status);
      await until(() => api(governance), view => view.capacity.activeRuns === 0);
      assert.deepEqual((await status()).handoff, expected);
      assert.equal((await status()).validation, undefined);
      assert.deepEqual(await detail(primaryId), primaryBefore);
      const denied = await control('resume', 'still-isolated', resumeRevision, 409);
      assert.equal(denied.error.code, 'CONFLICT');
      assert.match(denied.error.message, /仍与旧数据隔离/);
      await stop();
      await start();
      assert.deepEqual(await api(route + '/handoff', intent), queued);
      await api(route + '/handoff', { ...intent, operationKey: 'another-attempt', expectedControlRevision: resumeRevision }, 409);
      assert.deepEqual((await status()).handoff, expected);
      await delay(500);
      await stop();
      assert.equal(packets.length, blocked ? 0 : 1);
      if (!blocked) assert.equal(JSON.parse(packets[0].raw).messages[1].content, preview.content);
      ledger(db => {
        const requests = db.prepare('SELECT requestId,status FROM modelRequests WHERE modelProfileId=?').all(alternative.profileId);
        assert.deepEqual(requests.map(row => row.status), blocked ? [] : ['interrupted']);
        for (const { requestId } of requests) {
          for (const table of ['operations', 'interactionUnits', 'requestMembers'])
            assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table + ' WHERE requestId=?').get(requestId).n, 0);
        }
      });
      return;
    }
    assert.deepEqual(await api(route + '/validate', { ...modelIntent, operationKey: 'separate-probe', content: probeText }), queued);
    await until(status, s => s?.validation?.status === 'answered');
    await until(() => api(governance), view => view.capacity.activeRuns === 0);
    const usedProbe = { status: 'answered', text: probeAnswer };
    assert.deepEqual((await status()).validation, usedProbe);
    assert.equal(packets.length, 1);
    assert.equal(JSON.parse(packets[0].raw).messages[1].content, probeText);

    const { message: ordinary } = await api(intake, { operationKey: 'do-not-handoff-ordinary-duty', content: withheldDuty });
    const pausedBefore = await until(governs, a => a.pendingAttentionCount === 1);
    const pendingMessage = async () => (await api(intake)).items.find(row => row.messageId === ordinary.messageId);
    const originalDuty = await until(pendingMessage, row => row?.dispatchState === 'host_accepted');

    stage = 'source, preview, budget, version, and approval refusals while there is no handoff dispatch';
    const sourceURL = route + '/handoff/source/' + primaryId, previewURL = route + '/handoff/preview';
    const previewInput = { ...modelIntent, operationKey: 'preview-handoff',
      task: selected(expectedSource, primaryExcerpt), evidence: selected(expectedSource.evidence[0], evidenceExcerpt) };
    await api(previewURL, previewInput, 409);
    assert.equal(packets.length, 1);
    assert.equal((await status()).handoff, undefined);
    await setLimits(baseLimits);
    await until(status, s => s?.canHandoff === true);
    await api(sourceURL, undefined, 403, 'wrong-owner-token');
    await api('tenants/' + other.tenantId + '/' + relative + '/model-cutover/handoff/source/' + primaryId, undefined, 404);
    assert.deepEqual(await api(sourceURL), expectedSource);
    await api(previewURL, { ...previewInput, expectedProfileRevision: alternative.configurationRevision + 1 }, 409);
    await api(previewURL, { ...previewInput, task: { ...previewInput.task, revision: previewInput.task.revision - 1 } }, 409);
    await api(previewURL, { ...previewInput, task: { ...previewInput.task, reqVersion: previewInput.task.reqVersion - 1 } }, 409);
    await api(previewURL, { ...previewInput, evidence: selected(expectedSource, primaryExcerpt) }, 409);
    await api(previewURL, { ...previewInput, evidence: [previewInput.evidence] }, 400);
    await api(previewURL, { ...previewInput, messages: [privateIntake] }, 400);
    await api(previewURL, { ...previewInput, task: selected(expectedSource, largeExcerpt) }, 409);
    const widePreview = await api(previewURL, previewInput);
    const { estimated } = widePreview.budget, output = baseLimits.maxOutputTokens;
    assert.ok(estimated < Math.min(baseLimits.maxInputTokens, baseLimits.contextWindow - output));
    await setLimits({ ...baseLimits, maxInputTokens: estimated - 1 });
    await api(previewURL, previewInput, 409);
    await setLimits({ ...baseLimits, contextWindow: estimated + output - 1 });
    await api(previewURL, previewInput, 409);
    assert.equal(packets.length, 1);
    const limits = { ...baseLimits, contextWindow: estimated + output };
    await setLimits(limits);
    const preview = await api(previewURL, previewInput);
    assert.equal(preview.budget.inputLimit, estimated);
    assert.equal(preview.budget.estimated, estimated);
    assert.match(preview.approval, /^[0-9a-f]{64}$/u);
    assert.deepEqual(preview.target, { profileId: alternative.profileId, configurationRevision: alternative.configurationRevision,
      providerId: alternative.providerId, baseURL: alternative.baseURL, modelId: alternative.modelId });
    assert.match(preview.system, /read.only/i);
    assert.deepEqual(JSON.parse(preview.content), { task: previewInput.task, evidence: previewInput.evidence });
    const intent = { ...previewInput, operationKey: 'commit-handoff', approval: preview.approval };
    await api(route + '/handoff', { ...intent, approval: widePreview.approval }, 409);
    await api(route + '/handoff', { ...intent, approval: '0'.repeat(64) }, 409);
    await api(route + '/handoff', { ...intent, task: selected(expectedSource, unselectedText) }, 409);
    assert.equal(packets.length, 1);
    assert.equal((await status()).handoff, undefined);
    assert.deepEqual((await status()).validation, usedProbe);
    assert.deepEqual(await pendingMessage(), originalDuty);

    stage = 'single explicit send, actual wire, and unchanged ordinary business state';
    assert.deepEqual(await api(route + '/handoff', intent), queued);
    const answered = await until(status, s => ['answered', 'not-sent', 'rejected'].includes(s?.handoff?.status));
    if (answered.handoff.status !== 'answered') {
      await stop();
      const failures = ledger(db => db.prepare('SELECT body FROM runSettlements WHERE agentId=?')
        .all(employee.agentId).map(({ body }) => JSON.parse(body)).filter(row => row.issue || row.attempts.some(a => a.issue))
        .map(row => ({ kind: row.kind, issue: row.issue?.code,
          attempts: row.attempts.map(a => ({ transport: a.transport, issue: a.issue?.code })) })));
      assert.fail('Handoff was ' + answered.handoff.status + ': ' + JSON.stringify(failures));
    }
    assert.deepEqual(answered.handoff, { status: 'answered', text: handoffAnswer });
    assert.deepEqual(answered.validation, usedProbe);
    assert.equal(answered.canRestore, false);
    assert.equal(answered.canHandoff, undefined);
    assert.equal(packets.length, 2);
    const packet = packets[1], wire = JSON.parse(packet.raw);
    assert.deepEqual([packet.method, packet.path, packet.intendedCredential], ['POST', '/explicit/chat/completions', true]);
    assert.equal(wire.model, alternative.modelId);
    assert.equal(wire.max_tokens, limits.maxOutputTokens);
    assert.equal(wire.tools, undefined);
    assert.deepEqual(wire.messages, [{ role: 'system', content: preview.system }, { role: 'user', content: preview.content }]);
    assert.deepEqual(preview.budget, { estimated: packet.raw.length + Math.max(256, Math.ceil(packet.raw.length * 0.05)) + 16,
      inputLimit: estimated, outputReserved: limits.maxOutputTokens, contextWindow: limits.contextWindow });
    t.diagnostic('Actual handoff wire: ' + packet.raw.length + ' UTF-8 bytes; estimate ' + estimated + '; output reserve ' + output +
      '; maxInputTokens=' + (estimated - 1) + ' and contextWindow=' + (estimated + output - 1) +
      ' both rejected; contextWindow=' + limits.contextWindow + ' accepted at exact limit.');
    for (const excluded of [privateIntake, withheldDuty, oldBrief, submitted, probeText, unselectedText,
      'UNSELECTED-EVIDENCE-373', 'EXCLUDED-REVIEW-CHANGE-953', 'Host Attention', 'MyRole', 'Resident']) {
      assert.ok(!packet.raw.includes(excluded), 'Unexpected extra input: ' + excluded);
    }
    await api(route + '/handoff', { ...intent, operationKey: 'must-not-send-twice' }, 409);
    await api(route + '/restore', { operationKey: 'blocked-restore-after-handoff', expectedControlRevision }, 409);
    await control('resume', 'blocked-normal-work', expectedControlRevision, 409);
    assert.deepEqual((await governs()).appGrants, pausedBefore.appGrants);
    assert.equal((await governs()).operationalControl.paused, true);
    assert.deepEqual(await detail(primaryId), primaryBefore);
    assert.deepEqual(await detail(evidenceId), evidenceBefore);
    assert.deepEqual(await pendingMessage(), originalDuty);
    assert.equal((await governs()).pendingAttentionCount, 1);

    stage = 'restart readback, no resends, and actual isolated journal entries';
    await stop();
    await start();
    assert.deepEqual((await status()).handoff, { status: 'answered', text: handoffAnswer });
    assert.deepEqual((await status()).validation, usedProbe);
    await delay(1100);
    assert.equal(packets.length, 2);
    await stop();
    const officeDb = new DatabaseSync(join(root, 'office.sqlite'), { readOnly: true });
    let pendingNotice;
    try {
      pendingNotice = officeDb.prepare('SELECT request_id,accepted_at,handed_off_at FROM outbox WHERE tenant_id=? AND subject_id=?')
        .get(company.tenantId, ordinary.messageId);
      assert.ok(pendingNotice.accepted_at);
      assert.equal(pendingNotice.handed_off_at, null);
    } finally { officeDb.close(); }
    ledger(db => {
      const requests = db.prepare('SELECT * FROM modelRequests WHERE modelProfileId=? ORDER BY armedAtMs')
        .all(alternative.profileId);
      assert.equal(requests.length, 2);
      for (const [index, req] of requests.entries()) {
        const raw = packets[index].raw;
        assert.equal(req.status, 'accepted');
        assert.deepEqual(JSON.parse(req.parts), [{ type: 'text', text: index === 0 ? probeAnswer : handoffAnswer }]);
        const [c, ...others] = db.prepare('SELECT * FROM modelAttempts WHERE requestId=?').all(req.requestId);
        assert.deepEqual(others, []);
        assert.equal(c.inputDigest, createHash('sha256').update(raw).digest('hex'));
        assert.equal(c.inputBytes, raw.length);
        const h = db.prepare('SELECT body FROM runSettlements WHERE hostEpoch=? AND agentId=? AND runId=? AND permitId=?')
          .get(req.hostEpoch, req.agentId, req.runId, req.permitId);
        const settled = JSON.parse(h.body);
        assert.equal(settled.kind, 'normal-final');
        assert.equal(settled.attempts.filter(attempt => attempt.transport === 'attempted').length, 1);
        for (const table of ['requestMembers', 'operations', 'interactionUnits']) {
          assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table + ' WHERE requestId=?').get(req.requestId).n, 0);
        }
        const session = db.prepare('SELECT publicationSeq,activeCheckpointId FROM sessions WHERE sessionId=?').get(req.sessionId);
        assert.equal(session.publicationSeq, 0);
        assert.equal(session.activeCheckpointId, null);
      }
      const pending = db.prepare('SELECT requestId,status,handoffRequestId,attempts FROM attention WHERE agentId=? AND status=?')
        .all(employee.agentId, 'Pending');
      assert.deepEqual(pending.map(row => ({ ...row })), [
        { requestId: pendingNotice.request_id, status: 'Pending', handoffRequestId: null, attempts: 0 },
      ]);
      assert.equal(db.prepare('SELECT count(*) AS n FROM resourceRuns WHERE agentId=? AND createdAtMs>=?')
        .get(employee.agentId, afterOldResourcesReleased).n, 0);
    });
  } catch (error) {
    throw Error(stage + ': ' + error.message + '\nFixture: ' + model.trace.slice(-14).join(', ') + '\nHost: ' + stderr, { cause: error });
  } finally {
    model.stop();
    try { await stop(); } finally {
      await Promise.all([model.server, target].map(server => new Promise(resolve => server.close(resolve))));
      await rm(parent, { recursive: true, force: true });
    }
  }
}
