import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Database from 'better-sqlite3';
import test from 'node:test';
import { provisionHostSpace } from '../src/storage/index.mjs';
import { journalMethods } from '../src/storage/journal.mjs';
import { registryMethods } from '../src/storage/registry.mjs';
import { TenantEvents } from '../src/human-api/tenant-events.mjs';
import { scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { launch, closeHost, until } from './fixtures/real-host.mjs';

test('TenantEvents schedules coalesced agent_activities invalidations and cancels timers on close', async () => {
  const events = new TenantEvents();
  const written = [];
  const res = {
    writeHead() {},
    write(chunk) { written.push(String(chunk)); return true; },
    end() {},
    once() {},
  };
  events.subscribe('t1', '', res);
  events.scheduleInvalidate('t1', ['agent_activities'], 40);
  events.scheduleInvalidate('t1', ['agent_activities'], 40);
  await new Promise((r) => setTimeout(r, 80));
  const activityFrames = written.filter((chunk) => chunk.includes('"agent_activities"'));
  // Initial snapshot frame + 1 coalesced scheduled invalidation frame
  assert.equal(activityFrames.length, 2);

  events.scheduleInvalidate('t1', ['agent_activities'], 50);
  events.close();
  await new Promise((r) => setTimeout(r, 90));
  const afterClose = written.filter((chunk) => chunk.includes('"agent_activities"'));
  assert.equal(afterClose.length, 2);
});

test('Host exposes activities, schedule, default Calendar, and two-phase restart safely', { timeout: 45000 }, async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'agent-profile-host-')));
  const space = join(dir, 'space');
  const model = scriptedActors();
  const { chief } = model;
  let host;
  let ledger;
  try {
    model.server.listen(0, '127.0.0.1');
    await once(model.server, 'listening');
    provisionHostSpace(space);
    host = await launch(space, join(dir, 'endpoint.json'), process.env.AOTUI_DESKTOP_TEST_APP);
    const { profile } = await host.api('system/model-profiles', {
      operationKey: 'profile',
      providerId: 'compatible',
      modelId: 'fixture',
      baseURL: 'http://127.0.0.1:' + model.server.address().port + '/v1',
      apiKey: 'loopback-only',
    });
    const company = await host.api('companies', {
      operationKey: 'company',
      name: 'ProfileCorp',
      employeeNames: { companyHead: 'Chief' },
      modelProfileId: profile.profileId,
    });
    const org = await host.api(`tenants/${company.tenantId}/organization`);
    const chiefEmp = org.chief;
    assert.ok(chiefEmp);

    // 1) Default Calendar is enabled on standard Host launch.
    const schedule = await host.api(`tenants/${company.tenantId}/organization/employees/${chiefEmp.employeeId}/schedule`);
    assert.equal(schedule.calendarEnabled, true);
    assert.equal(schedule.employeeId, chiefEmp.employeeId);
    assert.ok(Array.isArray(schedule.reminders));
    assert.ok(Array.isArray(schedule.taskDeadlines));

    // 2) Drive a real multi-step turn: tool call (search) followed by final text message.
    const send = (operationKey, content) =>
      host.api(`tenants/${company.tenantId}/chief/messages`, { operationKey, content });
    await send('msg-1', 'Check Sofia and reply.');
    await chief.demand('Owner');
    await chief.step('Home', 'search', () => ({ query: 'Sofia', entity_types: ['employee'] }));
    await chief.finish('Checked Sofia successfully.');
    const govRoute = `tenants/${company.tenantId}/governance/host`;
    const readChiefHost = async () =>
      (await host.api(govRoute)).agents.find((a) => a.agentId === chiefEmp.agentId);
    await until(readChiefHost, (a) => a.activity.hostStatus.substate === 'HotIdle', 'chief settled');

    // 3) Activities endpoint returns newest-first flattened items with lossless cursor pagination.
    const actRoute = `tenants/${company.tenantId}/organization/employees/${chiefEmp.employeeId}/activities`;
    const all = await host.api(`${actRoute}?limit=30`);
    assert.ok(all.items.some((i) => i.kind === 'tool_call' && i.toolName === 'office-Home-search' && i.status === 'succeeded'));
    assert.ok(all.items.some((i) => i.kind === 'agent_message' && typeof i.text === 'string' && i.text.trim().length > 0));
    // Pure tool-call request without text should not emit a blank agent_message.
    assert.equal(all.items.filter((i) => i.kind === 'agent_message').length, 1);

    // Paginate limit=1 and verify exact sequence parity with full list.
    const walked = [];
    let cursor = null;
    for (let step = 0; step < all.items.length + 2; step++) {
      const page = await host.api(`${actRoute}?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      assert.equal(page.items.length, 1);
      walked.push(page.items[0].id);
      if (!page.hasMore) break;
      cursor = page.nextCursor;
    }
    assert.deepEqual(walked, all.items.map((i) => i.id));

    // Invalid cursor returns 400.
    await assert.rejects(
      () => host.api(`${actRoute}?cursor=not-a-valid-cursor`),
      (err) => err?.status === 400 || /cursor|INVALID_CURSOR|VALIDATION_ERROR/i.test(String(err)),
    );

    // 4) Single-transaction restart returns immediately with paused=false, incremented revision,
    //    and converges old worker cleanly to Dormant / activeWorkers=0.
    const beforeRestart = await readChiefHost();
    const restarted = await host.api(`${govRoute}/actions`, {
      operationKey: 'restart-1',
      agentId: chiefEmp.agentId,
      action: 'restart',
      expectedControlRevision: beforeRestart.operationalControl.controlRevision,
      reason: 'User requested restart',
    });
    assert.equal(restarted.agent.operationalControl.paused, false);
    assert.equal(restarted.agent.operationalControl.controlRevision, beforeRestart.operationalControl.controlRevision + 1);
    await until(readChiefHost, (a) => a.activity.hostStatus.primary === 'Dormant', 'restart drained');
    const afterCap = await host.api(govRoute);
    assert.equal(afterCap.capacity.activeWorkers, 0);

    // Replaying restart-1 returns the exact receipt without bumping controlRevision.
    const replayedRestart = await host.api(`${govRoute}/actions`, {
      operationKey: 'restart-1',
      agentId: chiefEmp.agentId,
      action: 'restart',
      expectedControlRevision: beforeRestart.operationalControl.controlRevision,
      reason: 'User requested restart',
    });
    assert.equal(replayedRestart.agent.operationalControl.controlRevision, restarted.agent.operationalControl.controlRevision);

    // 5) Pause then restart works cleanly and brings paused back to false.
    const paused = await host.api(`${govRoute}/actions`, {
      operationKey: 'pause-1',
      agentId: chiefEmp.agentId,
      action: 'pause',
      expectedControlRevision: restarted.agent.operationalControl.controlRevision,
      reason: 'Manual close',
    });
    assert.equal(paused.agent.operationalControl.paused, true);
    const restartedFromPaused = await host.api(`${govRoute}/actions`, {
      operationKey: 'restart-2',
      agentId: chiefEmp.agentId,
      action: 'restart',
      expectedControlRevision: paused.agent.operationalControl.controlRevision,
      reason: 'Restart from closed',
    });
    assert.equal(restartedFromPaused.agent.operationalControl.paused, false);

    // 6) Revoking the office grant redacts BOTH tool calls and followup agent messages in the same session.
    const officeGrant = restartedFromPaused.agent.appGrants.find((g) => g.installationId === 'office');
    await host.api(`${govRoute}/actions`, {
      operationKey: 'revoke-office',
      agentId: chiefEmp.agentId,
      action: 'revoke_app_grant',
      expectedControlRevision: restartedFromPaused.agent.operationalControl.controlRevision,
      installationId: 'office',
      grantId: officeGrant.grantId,
      reason: 'Revoke test',
    });
    const afterRevoke = await host.api(`${actRoute}?limit=30`);
    assert.ok(afterRevoke.items.length > 0);
    for (const item of afterRevoke.items) {
      assert.equal(item.redacted, true);
      if (item.kind === 'agent_message') assert.equal(item.text, null);
      if (item.kind === 'tool_call') {
        assert.equal(item.argsPreview, null);
        assert.equal(item.resultPreview, null);
      }
    }

    await closeHost(host.owner);
    host = undefined;
    ledger = new DatabaseSync(join(space, 'host.sqlite'), { readOnly: true });
    assert.equal(ledger.prepare("SELECT count(*) n FROM controlChanges WHERE kind='restart' AND status='converged'").get().n, 2);
    ledger.close();
    ledger = undefined;

    // 7) Minimalist V1 single-transaction restart tracks unreleased resourceRuns as 'requested',
    //    never leaves paused=1 stranded, and replays legacy v11 restart receipt digests idempotently.
    const rw = new Database(join(space, 'host.sqlite'), { fileMustExist: true });
    try {
      const store = registryMethods({
        read: (fn) => fn(rw),
        write: (fn) => rw.transaction(() => fn(rw))(),
      });
      const agentBefore = rw.prepare('SELECT agentId, controlRevision, paused FROM agents WHERE agentId=?').get(chiefEmp.agentId);
      const runRow = rw.prepare('SELECT hostEpoch FROM hostRuns ORDER BY hostEpoch DESC LIMIT 1').get();
      const instRow = rw.prepare('SELECT installationId, incarnationId FROM installations WHERE agentId=? LIMIT 1').get(chiefEmp.agentId);
      const grantRow = rw.prepare('SELECT grantId FROM grants WHERE incarnationId=? LIMIT 1').get(instRow.incarnationId);
      rw.prepare(`INSERT INTO resourceRuns(resourceRunId,hostEpoch,agentId,installationId,incarnationId,grantId,ownership,runtimeInstanceId,status,createdAtMs,lastCloseReport)
        VALUES(?,?,?,?,?,?,'in_process_worker',NULL,'bound',?,NULL)`)
        .run('rr-restart-guard', runRow.hostEpoch, chiefEmp.agentId, instRow.installationId, instRow.incarnationId, grantRow.grantId, Date.now());

      const r1 = store.setControl({
        tenantId: company.tenantId,
        operationKey: 'restart-single-tx',
        agentId: chiefEmp.agentId,
        expectedControlRevision: agentBefore.controlRevision,
        action: 'restart',
        reason: 'Single tx restart test',
      }, { withReplay: true });
      assert.equal(r1.replayed, false);
      assert.equal(r1.agent.paused, false);
      assert.equal(r1.agent.controlRevision, agentBefore.controlRevision + 1);
      const changeRow = rw.prepare(
        'SELECT kind, status FROM controlChanges WHERE scope=? AND operationKey=?',
      ).get('control:' + company.tenantId, 'restart-single-tx');
      assert.deepEqual(changeRow, { kind: 'restart', status: 'requested' });

      const replay = store.setControl({
        tenantId: company.tenantId,
        operationKey: 'restart-single-tx',
        agentId: chiefEmp.agentId,
        expectedControlRevision: agentBefore.controlRevision,
        action: 'restart',
        reason: 'Single tx restart test',
      }, { withReplay: true });
      assert.equal(replay.replayed, true);
      assert.equal(replay.agent.controlRevision, r1.agent.controlRevision);

      assert.throws(
        () => store.setControl({
          tenantId: company.tenantId,
          operationKey: 'restart-single-tx',
          agentId: chiefEmp.agentId,
          expectedControlRevision: agentBefore.controlRevision,
          action: 'restart',
          reason: 'Different reason',
        }, { withReplay: true }),
        (err) => err?.publicCode === 'IDEMPOTENCY_CONFLICT',
      );

      // Legacy v11 restart receipt digest (single JSON-encoded hashValue(payload)) replays cleanly.
      const { hashValue } = await import('../src/storage/files.mjs');
      const legacyPayload = {
        agentId: chiefEmp.agentId,
        expectedControlRevision: r1.agent.controlRevision,
        action: 'restart',
        reason: 'Legacy v11 restart',
        installationId: null,
        grantId: null,
      };
      const legacyResult = { ...r1.agent, controlRevision: r1.agent.controlRevision + 1 };
      rw.prepare('INSERT INTO managementOps VALUES(?,?,?,?)').run(
        'control:' + company.tenantId,
        'legacy-v11-restart',
        hashValue(legacyPayload),
        JSON.stringify(legacyResult),
      );
      const legacyReplay = store.setControl({
        tenantId: company.tenantId,
        operationKey: 'legacy-v11-restart',
        agentId: chiefEmp.agentId,
        expectedControlRevision: r1.agent.controlRevision,
        action: 'restart',
        reason: 'Legacy v11 restart',
      }, { withReplay: true });
      assert.equal(legacyReplay.replayed, true);
      assert.equal(legacyReplay.agent.controlRevision, legacyResult.controlRevision);

      // 8) Clean up rr-restart-guard and confirm resume converges stale requested rows.
      rw.prepare("UPDATE resourceRuns SET status='released' WHERE resourceRunId='rr-restart-guard'").run();
      rw.prepare('INSERT INTO controlChanges VALUES(?,?,?,?,?,?,?)').run(
        'control:' + company.tenantId,
        'stale-close-request',
        chiefEmp.agentId,
        null,
        'restart_close',
        'Simulated crash before complete',
        'requested',
      );
      store.setControl({
        tenantId: company.tenantId,
        operationKey: 'resume-converges-stale',
        agentId: chiefEmp.agentId,
        expectedControlRevision: r1.agent.controlRevision,
        action: 'resume',
        reason: 'Resume converges stale close request',
      });
      const staleAfter = rw.prepare(
        'SELECT status FROM controlChanges WHERE scope=? AND operationKey=?',
      ).get('control:' + company.tenantId, 'stale-close-request');
      assert.equal(staleAfter.status, 'converged');

      // 9) P1-2: an interrupted (never accepted, covered=0) request referencing a revoked grant
      //    at originalPublicationSeq=0 must NOT falsely redact subsequent accepted activities.
      const grantMeta = rw.prepare('SELECT principalId, incarnationId FROM grants WHERE grantId=?').get(grantRow.grantId);
      rw.prepare("UPDATE grants SET status='active' WHERE grantId=?").run(grantRow.grantId);
      rw.prepare('INSERT INTO grants VALUES(?,?,?,?,?,?)').run(
        'g-revoked-interrupted',
        grantMeta.principalId,
        grantMeta.incarnationId,
        99,
        'revoked',
        new Date().toISOString(),
      );
      const sessionRow = rw.prepare('SELECT sessionId FROM sessions WHERE agentId=? AND archivedAtMs IS NULL').get(chiefEmp.agentId);
      const agentRow = rw.prepare('SELECT modelProfileId, controlRevision FROM agents WHERE agentId=?').get(chiefEmp.agentId);
      const profileRow = rw.prepare('SELECT revision FROM modelProfiles WHERE profileId=?').get(agentRow.modelProfileId);
      rw.prepare(`INSERT INTO modelRequests(requestId,sessionId,hostEpoch,agentId,modelProfileId,profileRevision,controlRevision,purpose,status,armedAtMs,originalPublicationSeq)
        VALUES(?,?,?,?,?,?,?,'business','interrupted',?,0)`)
        .run('req-interrupted-seq0', sessionRow.sessionId, runRow.hostEpoch, chiefEmp.agentId, agentRow.modelProfileId, profileRow.revision, agentRow.controlRevision, Date.now());
      rw.prepare(`INSERT INTO attention(attentionId,principalId,requestId,agentId,installationId,incarnationId,grantId,issuedAtMs,acceptedAtMs,digest,status,attempts)
        VALUES(?,?,?,?,?,?,?,?,?,?,'TerminalRejected',0)`)
        .run('att-revoked-interrupted', grantMeta.principalId, 'ext-req-interrupted', chiefEmp.agentId, instRow.installationId, instRow.incarnationId, 'g-revoked-interrupted', Date.now(), Date.now(), 'digest-interrupted');
      rw.prepare('INSERT INTO requestMembers(requestId,attentionId,covered) VALUES(?,?,0)')
        .run('req-interrupted-seq0', 'att-revoked-interrupted');

      const journal = journalMethods({ read: (fn) => fn(rw) });
      const activities = journal.listAgentActivities({
        tenantId: company.tenantId,
        employeeId: chiefEmp.employeeId,
        agentId: chiefEmp.agentId,
        limit: 30,
      });
      assert.ok(activities.items.length > 0);
      for (const item of activities.items) {
        assert.equal(item.redacted, false);
      }
      // Even if covered=1 somehow existed on an interrupted request, status='accepted' gate prevents pollution.
      rw.prepare("UPDATE requestMembers SET covered=1 WHERE requestId='req-interrupted-seq0'").run();
      const activitiesWithCoveredInterrupted = journal.listAgentActivities({
        tenantId: company.tenantId,
        employeeId: chiefEmp.employeeId,
        agentId: chiefEmp.agentId,
        limit: 30,
      });
      for (const item of activitiesWithCoveredInterrupted.items) {
        assert.equal(item.redacted, false);
      }
    } finally {
      rw.close();
    }
  } catch (error) {
    t.diagnostic(JSON.stringify(model.trace));
    throw error;
  } finally {
    model.stop();
    ledger?.close();
    try { if (host) await closeHost(host.owner); }
    finally {
      await new Promise((resolve) => model.server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    }
  }
});
