import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fork } from 'node:child_process';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import test from 'node:test';
import Database from 'better-sqlite3';
import { mainSchema } from '../src/storage/schema.mjs';
import { hashValue } from '../src/storage/files.mjs';
import { startHostProcess } from '../src/launcher/index.mjs';
import { createAttentionRequestId, openHostFromParent, provisionHostSpace } from '../src/storage/index.mjs';

const entry = fileURLToPath(import.meta.url);
const marker = 'host-storage-test';
const switchProof = (source, target) => hashValue([source.profileId,source.revision,target.profileId,target.revision]);

async function runChild() {
  process.once('disconnect', () => process.exit(0));
  try {
    const store = await openHostFromParent(process.argv[3], JSON.parse(process.argv[4] ?? '{}'));
    let worker;
    process.on('message', async (message) => {
      if (message?.group !== marker) return;
      const { seq, method, args } = message;
      try {
        let result;
        switch (method) {
          case 'duplicateOpen':
            await openHostFromParent();
            break;
          case 'stageModelSwitch':
            result = store.stageModelSwitch(args[0], args[1]===false ? ()=>{throw new Error('Proof unavailable.');} : switchProof);
            break;
          case 'startActualWorker': {
            const reservation = store.beginResource(args[0]);
            worker = new Worker(entry, { workerData: { action: 'effect-worker' } });
            await once(worker, 'online');
            result = store.bindResourceInstance({
              resourceRunId: reservation.resourceRunId,
              runtimeInstanceId: String(worker.threadId),
            });
            break;
          }
          case 'effectWithoutReceipt': {
            store.armOperation({ operationId: args[0] });
            const receipt = once(worker, 'message');
            worker.postMessage({ path: args[1], operationId: args[0] });
            [result] = await receipt;
            break;
          }
          default:
            result = await store[method](...args);
        }
        process.send({ group: marker, seq, result });
      } catch (err) {
        process.send({ group: marker, seq, error: { code: err.code, message: err.message } });
      }
    });
    process.send({ group: marker, ready: true, epoch: store.hostEpoch });
  } catch (err) {
    process.send({ group: marker, failed: true, code: err.code, message: err.message }, () => process.exit(2));
  }
}
async function databaseProbe() {
  const db = new Database(process.argv[3], { fileMustExist: true, timeout: 0 });
  try {
    db.exec('BEGIN IMMEDIATE');
    process.send({ held: true });
    process.once('message', () => {
      db.close();
      process.exit(0);
    });
  } catch (err) {
    process.send({ code: err.code }, () => process.exit(1));
  }
}

if (!isMainThread) {
  if (workerData.action === 'effect-worker') {
    parentPort.on('message', ({ path, operationId }) => {
      writeFileSync(path, operationId + '\n', { flag: 'a', mode: 0o600 });
      parentPort.postMessage({ operationId, observed: 'file_appended' });
    });
  } else {
    try {
      await openHostFromParent(workerData.root);
    } catch (err) {
      parentPort.postMessage(err.code);
    }
  }
} else if (process.argv[2] === 'host-child') {
  await runChild();
} else if (process.argv[2] === 'probe') {
  await databaseProbe();
} else if (process.argv[2] === 'short-parent') {
  const owned = startHostProcess({ root: process.argv[3], entry, args: ['host-child', process.argv[3]] });
  owned.child.on('message', (msg) => {
    if (msg?.ready) process.send({ ready: true });
  });
} else {
  const profile = {
    operationKey: 'profile-op',
    profileId: 'model',
    label: 'Private model',
    providerId: 'local',
    modelId: 'test-model',
    baseURL: 'http://127.0.0.1/model',
    credentialRef: 'vault:1',
  };
  const definition = {
    tenantId: 'tenant',
    agentId: 'agent',
    name: 'A',
    desktopId: 'desktop',
    modelProfileId: 'model',
    installationId: 'app',
    appDefinitionId: 'test.office',
  };
  function temp(t, provision = true) {
    const directory = mkdtempSync(join(realpathSync(tmpdir()), 'aotui-host-storage-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const root = join(directory, 'space');
    if (provision) provisionHostSpace(root);
    return { root, directory };
  }
  let seq = 0;
  function response(stream, predicate) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Timed out waiting for isolated process.'));
      }, 6000);
      const cleanup = () => {
        clearTimeout(timer);
        stream.off('message', got);
        stream.off('exit', ended);
      };
      const got = (value) => {
        if (predicate(value)) {
          cleanup();
          resolve(value);
        }
      };
      const ended = () => {
        cleanup();
        reject(new Error('Isolated process exited before its expected message.'));
      };
      stream.on('message', got);
      stream.once('exit', ended);
    });
  }
  function launch(t, root, options) {
    const h = startHostProcess({ root, entry, args: ['host-child', root, JSON.stringify(options ?? {})] });
    t.after(async () => {
      if (h.child.exitCode === null && h.child.signalCode === null) h.child.kill('SIGKILL');
      await h.exited.catch(() => {});
    });
    const ready = response(h.child, (m) => m.group === marker && (m.ready || m.failed));
    const call = async (method, ...args) => {
      const serial = ++seq;
      const wait = response(h.child, (m) => m.group === marker && m.seq === serial);
      h.child.send({ group: marker, seq: serial, method, args });
      const { error, result } = await wait;
      if (error) throw Object.assign(new Error(error.message), { code: error.code });
      return result;
    };
    const stop = async () => {
      h.child.kill('SIGKILL');
      return h.exited;
    };
    const clean = async () => {
      await call('close');
      h.child.disconnect();
      return h.exited;
    };
    return { ...h, ready, call, stop, clean };
  }
  async function open(t, root, options) {
    const h = launch(t, root, options),
      startup = await h.ready;
    assert.equal(startup.ready, true, JSON.stringify(startup));
    return h;
  }
  async function seed(host) {
    await host.call('putModelProfile', profile);
    return host.call('ensureAgentBinding', definition);
  }
  function notice(binding, ms = Date.now(), nonce) {
    const { agentId, installationId, incarnationId, grantId, principalId } = binding;
    return [
      { principalId, grantId },
      { agentId, installationId, incarnationId, grantId, requestId: createAttentionRequestId(grantId, ms, nonce) },
    ];
  }
  const scopedOp = (name, binding) => ({
    publicToolName: name,
    toolCallId: name + '-id',
    installationId: binding.installationId,
    incarnationId: binding.incarnationId,
    grantId: binding.grantId,
    reference: { original: 'event' },
  });
  const partsFor = (ops) =>
    ops.map((op) => ({ type: 'tool-call', toolCallId: op.toolCallId, toolName: op.publicToolName, input: {} }));
  const targetProfile = {...profile,operationKey:'model-b-create',profileId:'model-b',modelId:'test-model-b'};
  const modelSelection = {tenantId:definition.tenantId,agentId:definition.agentId,employeeId:'employee',
    operationKey:'switch-b',expectedControlRevision:1,expectedSwitchRevision:0,currentProfileId:profile.profileId,
    currentProfileRevision:1,modelProfileId:targetProfile.profileId,expectedProfileRevision:1};
  const switchAttempt = (session,requestId,attentionIds=[],extra={}) => ({
    agentId:session.agentId,sessionId:session.sessionId,requestId,runId:requestId+'-run',permitId:requestId+'-permit',
    purpose:'business',mode:'normal',attemptOrdinal:1,inputDigest:requestId+'-digest',inputBytes:128,controlRevision:1,
    profileRevision:1,publicationSeq:session.publicationSeq,checkpointId:session.activeCheckpointId,attentionIds,...extra,
  });
  const acceptSwitchAttempt = (h,req,fields={}) => h.call('recordAcceptedResponse',{
    requestId:req.requestId,attemptOrdinal:req.attemptOrdinal,inputDigest:req.inputDigest,
    finishReason:'stop',parts:[{type:'text',text:'Settled.'}],...fields,
  });
  const settleSwitchAttempt = (h,req,kind='normal-final') => h.call('recordRunSettlement',{
    agentId:req.agentId,runId:req.runId,permitId:req.permitId,kind,
    attempts:[{attempt:{...req,requestCorrelation:req.requestId,run:{runId:req.runId,permitId:req.permitId}},
      transport:'attempted',acceptance:'committed'}],committedBatchRefs:[req.requestId],
  });
  const code = (expected) => (error) => error.code === expected;
  const probe = (path) => {
    const p = fork(entry, ['probe', path], {
      execArgv: [],
      env: {},
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    return { p, state: response(p, (x) => x.held || x.code), exit: once(p, 'exit') };
  };

  test('fresh provision binds private canonical files and preserves partial, replaced and aliased data spaces', async (t) => {
    const { root, directory } = temp(t, false);
    assert.throws(() => startHostProcess({ root, entry }), /ENOENT/);
    mkdirSync(root, { mode: 0o700 });
    assert.throws(() => provisionHostSpace(root), code('EEXIST'));
    assert.throws(() => startHostProcess({ root, entry }));
    rmSync(root, { recursive: true });
    const manifest = provisionHostSpace(root);
    assert.equal(manifest.root, root);
    assert.equal(statSync(root).mode & 0o777, 0o700);
    for (const name of ['host.sqlite', 'owner.lock.sqlite', 'space.identity'])
      assert.equal(statSync(join(root, name)).mode & 0o777, 0o600);
    assert.throws(() => provisionHostSpace(root), code('EEXIST'));
    symlinkSync(root, join(directory, 'alias'));
    assert.throws(() => startHostProcess({ root: join(directory, 'alias'), entry }), code('HOST_SPACE_PATH'));
    linkSync(join(root, 'host.sqlite'), join(directory, 'main-link'));
    assert.throws(() => startHostProcess({ root, entry }), code('HOST_SPACE_IDENTITY'));
    unlinkSync(join(directory, 'main-link'));
    renameSync(join(root, 'owner.lock.sqlite'), join(root, 'original-lock'));
    writeFileSync(join(root, 'owner.lock.sqlite'), 'mismatch', { mode: 0o600 });
    assert.throws(() => startHostProcess({ root, entry }), code('HOST_SPACE_IDENTITY'));
    unlinkSync(join(root, 'owner.lock.sqlite'));
    assert.throws(() => startHostProcess({ root, entry }));
    assert.throws(() => statSync(join(root, 'owner.lock.sqlite')), code('ENOENT'));
    await assert.rejects(openHostFromParent(root), code('HOST_PARENT_REQUIRED'));
    const w = new Worker(entry, { workerData: { action: 'wrong-thread', root } });
    assert.deepEqual(await once(w, 'message'), ['HOST_MAIN_THREAD_REQUIRED']);
    await w.terminate();
  });

  test('actual sidecar and main locks are independently exclusive across processes; exit evidence is mandatory even after sealing', async (t) => {
    const { root } = temp(t);
    const h = await open(t, root);
    assert.deepEqual(
      await h
        .call('health')
        .then(({ lockingMode, journalMode, synchronous, foreignKeys, lifecycleTransaction }) => [
          lockingMode,
          journalMode,
          synchronous,
          foreignKeys,
          lifecycleTransaction,
        ]),
      ['exclusive', 'wal', 2, 1, true],
    );
    await assert.rejects(h.call('duplicateOpen'), code('HOST_ALREADY_OWNED'));
    for (const name of ['host.sqlite', 'owner.lock.sqlite']) {
      const x = probe(join(root, name));
      assert.match((await x.state).code, /SQLITE_(BUSY|LOCKED)/);
      await x.exit;
    }
    await h.call('close');
    assert.throws(() => startHostProcess({ root, entry }), code('HOST_EXIT_UNPROVEN'));
    h.child.disconnect();
    assert.equal((await h.exited).code, 0);
    const next = await open(t, root);
    assert.equal(next.hostEpoch, 2);
    await next.clean();
    for (const name of ['host.sqlite', 'owner.lock.sqlite']) {
      const other = probe(join(root, name));
      assert.equal((await other.state).held, true);
      try {
        const attempt = launch(t, root);
        assert.equal((await attempt.ready).code, 'HOST_SPACE_BUSY');
        await attempt.exited;
      } finally {
        other.p.send('done');
        await other.exit;
      }
    }
    await (await open(t, root)).clean();
  });

  test('an inode replacement seals the existing owner; a lost parent cannot grant takeover even after the child exits', async (t) => {
    const { root } = temp(t);
    const h = await open(t, root);
    const original = join(root, 'owner.lock.sqlite');
    renameSync(original, original + '.old');
    writeFileSync(original, 'replacement', { mode: 0o600 });
    await assert.rejects(h.call('health'), (err) =>
      ['HOST_SPACE_IDENTITY', 'HOST_STORAGE_UNAVAILABLE'].includes(err.code),
    );
    await assert.rejects(h.call('listAgents'), code('HOST_STORAGE_UNAVAILABLE'));
    assert.throws(() => startHostProcess({ root, entry }), code('HOST_SPACE_IDENTITY'));
    await h.stop();
    unlinkSync(original);
    renameSync(original + '.old', original);
    const parent = fork(entry, ['short-parent', root], {
      env: {},
      execArgv: [],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    const exit = once(parent, 'exit');
    await response(parent, (x) => x.ready);
    parent.kill('SIGKILL');
    await exit;
    assert.throws(() => startHostProcess({ root, entry }), code('HOST_EXIT_UNPROVEN'));
  });

  test('the applied role gets a clean Session once; a prior receipt cannot roll back the current role', async t => {
    const {root}=temp(t);
    let host=await open(t,root);
    const binding=await seed(host);
    const old=await host.call('getSession','agent');
    const apply=position=>host.call('adoptRouterPosition','tenant','agent',position);
    const first={role:'executor',submissionId:'first-approved-document'};
    assert.equal(await host.call('routerHandoffReady','tenant','agent'),true);
    await apply(null);
    assert.deepEqual(await host.call('getSession','agent'),old);
    await assert.rejects(apply({...first,role:'chief'}),code('HOST_CONFLICT'));
    assert.equal(await apply(first),2);
    const fresh=await host.call('getSession','agent');
    assert.notEqual(fresh.sessionId,old.sessionId);
    assert.equal(fresh.publicationSeq,0);
    assert.equal(fresh.activeCheckpointId,null);
    await host.clean();
    host=await open(t,root);
    await apply(first);
    assert.deepEqual(await host.call('getSession','agent'),fresh);
    await assert.rejects(apply({...first,role:'department_router'}),code('HOST_CONFLICT'));
    await assert.rejects(apply(null),code('HOST_CONFLICT'));
    await host.call('acceptAttention',...notice(binding));
    assert.equal(await host.call('routerHandoffReady','tenant','agent'),false);
    // A notification arriving *after* an Office commit survives interrupted Host-side reconciliation.
    assert.equal(await apply({role:'department_router',submissionId:'second-approved-document'}),3);
    assert.equal((await host.call('getAgent','agent')).pendingAttentionCount,1);
    await assert.rejects(apply(first),code('HOST_CONFLICT'));
    assert.equal((await host.call('getAgent','agent')).controlRevision,3);
    await host.clean();
  });

  test('registry, private profile references, provisioning checkpoints, grant revocation and attention admission survive restart', async (t) => {
    const { root } = temp(t);
    const h = await open(t, root, { maxPendingPerAgent: 1 });
    const binding = await seed(h);
    await assert.rejects(
      h.call('putModelProfile', { ...profile, apiKey: 'synthetic-test-input' }),
      code('HOST_INVALID_INPUT'),
    );
    await assert.rejects(
      h.call('putModelProfile', { ...profile, baseURL: 'http://user:password@localhost' }),
      code('HOST_INVALID_INPUT'),
    );
    const args = notice(binding);
    const ack = await h.call('acceptAttention', ...args);
    assert.equal(ack.status, 'Pending');
    assert.equal((await h.call('acceptAttention', ...args)).attentionId, ack.attentionId);
    await assert.rejects(h.call('acceptAttention', ...notice(binding)), code('HOST_ATTENTION_CAPACITY'));
    await assert.rejects(
      h.call('acceptAttention', { ...args[0], principalId: 'other' }, args[1]),
      code('HOST_FORBIDDEN'),
    );
    await assert.rejects(
      h.call('acceptAttention', ...notice(binding, Date.now() - 9 * 86400000)),
      code('HOST_ATTENTION_EXPIRED'),
    );
    await assert.rejects(
      h.call('acceptAttention', args[0], { ...args[1], issuedAtMs: 0 }),
      code('HOST_INVALID_INPUT'),
    );
    const provision = {
      principalId: 'owner',
      operationKey: 'company',
      input: { name: 'A' },
      allocation: { tenantId: 'allocated-once', agentIds: ['a', 'b', 'c'] },
    };
    assert.equal((await h.call('beginProvisioning', provision)).stage, null);
    await assert.rejects(
      h.call('advanceProvisioning', { ...provision, stage: 'host_agents_bound' }),
      code('HOST_CONFLICT'),
    );
    await h.call('advanceProvisioning', { ...provision, stage: 'tenant_allocated' });
    await h.clean();
    const next = await open(t, root);
    assert.deepEqual(await next.call('ensureAgentBinding', definition), { ...binding, pendingAttentionCount: 1 });
    assert.equal((await next.call('listModelProfiles'))[0].credentialRef, profile.credentialRef);
    assert.equal(
      (await next.call('beginProvisioning', { ...provision, allocation: { tenantId: 'wrong' } })).allocation
        .tenantId,
      'allocated-once',
    );
    assert.equal((await next.call('getProvisioning', 'owner', 'company')).stage, 'tenant_allocated');
    await assert.rejects(
      next.call('beginProvisioning', { ...provision, input: { name: 'B' } }),
      code('HOST_CONFLICT'),
    );
    assert.equal((await next.call('acceptAttention', ...args)).attentionId, ack.attentionId);
    const control = {
      tenantId: 'tenant',
      agentId: 'agent',
      operationKey: 'revocation',
      expectedControlRevision: 1,
      reason: 'operator request',
      action: 'revoke_app_grant',
      installationId: 'app',
      grantId: binding.grantId,
    };
    const revoked = await next.call('setControl', control);
    assert.equal(revoked.controlRevision, 2);
    assert.deepEqual(await next.call('setControl', control), revoked);
    await assert.rejects(next.call('acceptAttention', ...args), code('HOST_FORBIDDEN'));
    assert.equal((await next.call('listPendingAttention')).length, 0);
    await next.call('setControl', {
      ...control,
      action: 'restore_app_grant',
      operationKey: 'restore',
      expectedControlRevision: 2,
    });
    const freshGrant = await next.call('getInstallation', 'agent', 'app');
    assert.notEqual(freshGrant.grantId, binding.grantId);
    assert.equal(freshGrant.principalId, binding.principalId);
    await assert.rejects(next.call('acceptAttention', ...args), code('HOST_FORBIDDEN'));
    await next.clean();
  });

  test('accepted response hands off exactly its observed candidates and publishes a complete Tool exchange once', async (t) => {
    const { root } = temp(t);
    const h = await open(t, root);
    const b = await seed(h);
    const a = await h.call('acceptAttention', ...notice(b));
    const unobserved = await h.call('acceptAttention', ...notice(b));
    const unrelated = await h.call('acceptAttention', ...notice(b));
    await h.call('beginModelRequest', {
      agentId: b.agentId,
      requestId: 'real-send',
      attentionIds: [a.attentionId, unobserved.attentionId],
    });
    const operations = [scopedOp('app.lookup', b)];
    const response = {
      requestId: 'real-send',
      finishReason: 'tool-calls',
      parts: partsFor(operations),
      operations,
      coveredAttentionIds: [a.attentionId],
    };
    await assert.rejects(
      h.call('recordAcceptedResponse', {
        ...response,
        coveredAttentionIds: [a.attentionId, unrelated.attentionId],
      }),
      code('HOST_CONFLICT'),
    );
    assert.equal((await h.call('listPendingAttention')).length, 3);
    const accepted = await h.call('recordAcceptedResponse', response);
    assert.deepEqual(await h.call('recordAcceptedResponse', response), accepted);
    assert.equal((await h.call('listPendingAttention')).length, 2);
    assert.equal((await h.call('getSession', b.agentId)).continuation, 'awaiting_results');
    const { operationId } = accepted.operations[0];
    await h.call('armOperation', { operationId });
    await assert.rejects(h.call('armOperation', { operationId }), code('HOST_CONFLICT'));
    const fact = { operationId, factId: 'receipt', source: 'runtime', status: 'succeeded', result: { found: 1 } };
    const settled = await h.call('recordOperationFact', fact);
    assert.deepEqual(await h.call('recordOperationFact', fact), settled);
    await assert.rejects(h.call('recordOperationFact', { ...fact, result: { found: 3 } }), code('HOST_CONFLICT'));
    const delivered = {
      requestId: 'real-send',
      toolResults: [
        {
          type: 'tool-result',
          toolCallId: operations[0].toolCallId,
          toolName: operations[0].publicToolName,
          output: { type: 'json', value: { found: 1 } },
        },
      ],
    };
    assert.equal((await h.call('publishInteraction', delivered)).publicationSeq, 1);
    assert.equal((await h.call('publishInteraction', delivered)).publicationSeq, 1);
    assert.equal((await h.call('getSession', b.agentId)).continuation, 'followup_pending');
    await h.clean();
    const next = await open(t, root);
    assert.equal(
      (await next.call('listInteractionHistory', b.agentId))[0].messages[1].content[0].toolCallId,
      operations[0].toolCallId,
    );
    assert.equal((await next.call('getSession', b.agentId)).continuation, 'followup_pending');
    await next.call('beginModelRequest', { agentId: b.agentId, requestId: 'followup' });
    await next.call('recordAcceptedResponse', {
      requestId: 'followup',
      finishReason: 'stop',
      parts: [{ type: 'text', text: 'Reviewed.' }],
    });
    assert.equal((await next.call('getSession', b.agentId)).continuation, 'idle');
    assert.equal((await next.call('listInteractionHistory', b.agentId)).length, 2);
    await next.call('setControl',{tenantId:definition.tenantId,agentId:b.agentId,installationId:b.installationId,
      operationKey:'redact-original',action:'revoke_app_grant',expectedControlRevision:1,grantId:b.grantId,reason:'revoke original grant'});
    const filtered = await next.call('listInteractionHistory', b.agentId);
    assert.deepEqual(filtered.map(row => row.publicationSeq), [1,2]);
    assert.equal(filtered[0].messages.length,1);
    assert.equal(filtered[0].messages[0].role,'user');
    assert.equal(JSON.stringify(filtered[0]).includes(operations[0].toolCallId),false);
    await next.clean();
  });

  test('a real Worker write followed by SIGKILL leaves the original effect unknown and produces only matched process release proof', async (t) => {
    const { root, directory } = temp(t);
    const h = await open(t, root);
    const binding = await seed(h);
    const resource = await h.call('startActualWorker', { ...binding, ownership: 'in_process_worker' });
    const ack = await h.call('acceptAttention', ...notice(binding));
    await h.call('beginModelRequest', {
      agentId: binding.agentId,
      requestId: 'before-crash',
      attentionIds: [ack.attentionId],
    });
    const operations = ['app.write', 'app.followup'].map((name) => scopedOp(name, binding));
    const accepted = await h.call('recordAcceptedResponse', {
      requestId: 'before-crash',
      finishReason: 'tool-calls',
      parts: partsFor(operations),
      operations,
      coveredAttentionIds: [ack.attentionId],
    });
    const [armed, unarmed] = accepted.operations;
    const effect = join(directory, 'external-effect');
    const receipt = await h.call('effectWithoutReceipt', armed.operationId, effect);
    assert.equal(receipt.operationId, armed.operationId);
    await assert.rejects(h.call('close'), code('HOST_DRAIN_REQUIRED'));
    await h.stop();
    const next = await open(t, root);
    assert.equal((await next.call('listPendingAttention')).length, 0);
    assert.equal((await next.call('getSession', binding.agentId)).continuation, 'recovery_required');
    const items = await next.call('listRecoveryItems', binding.agentId);
    assert.deepEqual(
      items.map((x) => [x.operationId, x.status]),
      [
        [armed.operationId, 'unknown'],
        [unarmed.operationId, 'interrupted_before_arm'],
      ],
    );
    await assert.rejects(next.call('armOperation', { operationId: armed.operationId }), code('HOST_CONFLICT'));
    const proofs = await next.call('listReleaseProofs');
    assert.equal(proofs.length, 1);
    assert.equal(proofs[0].reason, 'predecessor_host_exited');
    assert.equal(proofs[0].resourceRunId, resource.resourceRunId);
    assert.equal(proofs[0].hostEpoch, h.hostEpoch);
    assert.equal(proofs[0].runtimeInstanceId, resource.runtimeInstanceId);
    await next.stop();
    const again = await open(t, root);
    assert.deepEqual(await again.call('listRecoveryItems', binding.agentId), items);
    assert.deepEqual(await again.call('listReleaseProofs'), proofs);
    await again.call('acknowledgeReleaseProof', resource.resourceRunId);
    assert.deepEqual(await again.call('listReleaseProofs'), []);
    assert.equal(readFileSync(effect, 'utf8'), armed.operationId + '\n');
    await again.clean();
  });

  test('the next Host forwards actual predecessor exit when a prior App close was recorded but never acknowledged', async t => {
    const {root} = temp(t);
    const first = await open(t,root), binding = await seed(first);
    const reserved = await first.call('beginResource',{...binding,ownership:'in_process_worker'});
    const target = {desktopId:definition.desktopId,installationId:binding.installationId,
      registrationId:'real-registration',appId:'original-app',instanceId:'original-instance'};
    await first.call('bindAllocatedResource',{resourceRunId:reserved.resourceRunId,target});
    assert.equal((await first.call('findRuntimeResource',target)).resourceRunId,reserved.resourceRunId);
    assert.equal(await first.call('findRuntimeResource',{...target,registrationId:'different'}),null);
    await first.call('recordResourceClose',{resourceRunId:reserved.resourceRunId,runtimeInstanceId:target.instanceId,
      report:{scope:'app',appId:target.appId,instanceId:target.instanceId,resourcesReleased:true}});
    assert.equal((await first.call('listReleaseProofs'))[0].reason,'close_released');
    await first.stop();
    const next = await open(t,root);
    const [proof] = await next.call('listReleaseProofs');
    assert.equal(proof.reason,'predecessor_host_exited');
    assert.equal(proof.hostEpoch,first.hostEpoch);
    assert.equal(proof.resourceRunId,reserved.resourceRunId);
    assert.equal((await next.call('getResource',reserved.resourceRunId)).lastCloseReport.resourcesReleased,true);
    await next.clean();
  });

  test('evicted backend receipts require matching E and first terminal F; a genuine conflict preserves both results through restart',async t=>{
    const {root}=temp(t);const h=await open(t,root),b=await seed(h);
    const target={desktopId:definition.desktopId,installationId:b.installationId,registrationId:'reg',appId:'app',instanceId:'instance'};
    const resource=await h.call('beginResource',{...b,ownership:'in_process_worker'});
    await h.call('bindAllocatedResource',{resourceRunId:resource.resourceRunId,target});
    await h.call('beginModelRequest',{agentId:b.agentId,requestId:'worker-call'});
    const ops=[scopedOp('office.lookup',b)],d=await h.call('recordAcceptedResponse',{requestId:'worker-call',finishReason:'tool-calls',parts:partsFor(ops),operations:ops});
    const {operationId}=d.operations[0],backendRequestId='backend/1',turnId='turn/1',invocationId='invoke/1';
    const workerDispatch={target,backendRequestId,turnId,invocationId};
    await assert.rejects(h.call('armOperation',{operationId,workerDispatch:{...workerDispatch,target:{...target,registrationId:'wrong'}}}),code('HOST_CONFLICT'));
    await h.call('armOperation',{operationId,workerDispatch});
    const result={status:'completed',result:{success:true,data:{x:1,y:2}}};
    const late={target,backendRequestId,eventId:'late-duplicate',result};
    assert.equal((await h.call('reconcileBackendReceipt',late)).issue.code,'LATE_RECEIPT_FIRST_FACT_UNCONFIRMED');
    const reference={desktopId:target.desktopId,appId:target.appId,instanceId:target.instanceId,turnId,invocationId};
    const fact={operationId,reference,runtimeTerminal:true,status:'succeeded',factId:'first-f',source:'aotui_runtime',attempted:true,result};
    await assert.rejects(h.call('recordOperationFact',{...fact,reference:{...reference,invocationId:'some-other-invocation'}}),code('HOST_CONFLICT'));
    const original=await h.call('recordOperationFact',fact);
    assert.deepEqual(await h.call('reconcileBackendReceipt',{...late,result:{result:{data:{y:2,x:1},success:true},status:'completed'}}),
      {status:'duplicate',recordRef:original.recordRef});
    assert.deepEqual(await h.call('listRuntimeReceiptIssues',b.agentId),[]);
    const opposite={...late,eventId:'different-result',result:{status:'completed',result:{success:false,error:{code:'ORIGINAL_ERROR',message:'test failure'}}}};
    const conflict=await h.call('reconcileBackendReceipt',opposite);
    assert.equal(conflict.status,'conflict');assert.notEqual(conflict.recordRef,original.recordRef);
    assert.deepEqual(await h.call('reconcileBackendReceipt',opposite),conflict);
    const facts=await h.call('getOperationFacts',operationId);
    assert.deepEqual(facts.map(r=>r.result),[result,opposite.result]);
    assert.equal((await h.call('getAgent',b.agentId)).recoveryBlockReason,'EXECUTION_FACT_CONFLICT');
    await h.stop();const next=await open(t,root);
    const [note]=await next.call('listPendingCrashFacts',b.agentId);
    assert.equal(note.operationId,operationId);assert.equal(note.status,'conflicting_terminal_receipts');
    assert.equal((await next.call('getOperationFacts',operationId)).length,2);
    await next.call('recordRecoveryResolution',{operationId,expectedFactVersion:note.factVersion,source:'authorized_human_review',evidenceRef:'review/1'});
    assert.equal((await next.call('getAgent',b.agentId)).recoveryBlocked,false);
    await next.clean();
  });

  test('an authenticated but unbound late receipt is durable, blocks new admissions and never attaches to a guessed operation',async t=>{
    const {root}=temp(t);const h=await open(t,root),b=await seed(h);
    const target={desktopId:definition.desktopId,installationId:b.installationId,registrationId:'reg',appId:'app',instanceId:'instance'};
    const resource=await h.call('beginResource',{...b,ownership:'in_process_worker'});
    await h.call('bindAllocatedResource',{resourceRunId:resource.resourceRunId,target});
    const receipt={target,backendRequestId:'absent-from-original-E',eventId:'unbound',result:{status:'completed',result:{success:true}}};
    assert.equal((await h.call('reconcileBackendReceipt',receipt)).issue.code,'LATE_RECEIPT_UNBOUND');
    const [block]=await h.call('listRuntimeReceiptIssues',b.agentId);
    assert.equal(block.operationId,null);assert.equal(block.agentId,b.agentId);
    assert.deepEqual(await h.call('listRecoveryItems',b.agentId),[]);
    await assert.rejects(h.call('beginModelRequest',{agentId:b.agentId,requestId:'unsafe-new-admission'}),code('HOST_CONFLICT'));
    await h.stop();const after=await open(t,root);
    assert.deepEqual(await after.call('listRuntimeReceiptIssues',b.agentId),[block]);
    assert.equal((await after.call('getAgent',b.agentId)).recoveryBlockReason,'LATE_RECEIPT_UNBOUND');
    await after.clean();
  });

  test('staging waits for the original retry, Tool result, A follow-up and H; only the first real B attempt applies', async t=>{
    const {root}=temp(t), h=await open(t,root), b=await seed(h);
    const target=await h.call('putModelProfile',targetProfile);
    await h.call('ensureAgentBinding',{...definition,agentId:'peer',desktopId:'peer-desktop'});
    const originalSession=await h.call('getSession',b.agentId);
    const first=await h.call('acceptAttention',...notice(b,Date.now(),'first'));
    const next=await h.call('acceptAttention',...notice(b,Date.now(),'next'));
    const a=switchAttempt(originalSession,'a',[first.attentionId]);
    await h.call('armModelAttempt',a);
    const receipt={status:'pending',modelProfileId:target.profileId};
    assert.deepEqual(await h.call('stageModelSwitch',modelSelection),receipt);
    assert.equal((await h.call('getAgent',b.agentId)).controlRevision,1);
    const decision=await h.call('getModelSwitch',b.agentId);
    const proof={operationKey:decision.operationKey,proofDigest:decision.proofDigest,allowedResourceRunIds:[]};
    await assert.rejects(h.call('armModelAttempt',switchAttempt(originalSession,'too-early',[next.attentionId],{modelSwitch:proof})),code('HOST_CONFLICT'));
    const retry={...a,attemptOrdinal:2,inputDigest:'a-retry'};
    await h.call('armModelAttempt',retry);
    const ops=[scopedOp('example',b)];
    const [op]=(await acceptSwitchAttempt(h,retry,{finishReason:'tool-calls',parts:partsFor(ops),operations:ops,
      coveredAttentionIds:[first.attentionId]})).operations;
    assert.equal(await h.call('modelSwitchReady',b.agentId),false);
    await h.call('armOperation',{operationId:op.operationId});
    const f=await h.call('recordOperationFact',{operationId:op.operationId,factId:'original-result',status:'succeeded',
      source:'runtime',result:{ok:true}});
    const part={type:'tool-result',toolCallId:op.toolCallId,toolName:op.publicToolName,output:{type:'json',value:{ok:true}}};
    const delivery=await h.call('recordToolDelivery',{operationId:op.operationId,executionRecordRef:f.recordRef,part});
    await h.call('publishInteraction',{requestId:a.requestId,toolResults:[part],deliveryRecordRefs:[delivery.recordRef]});
    await settleSwitchAttempt(h,retry,'tool-round');
    assert.equal(await h.call('modelSwitchReady',b.agentId),false);
    const followup=switchAttempt(await h.call('getSession',b.agentId),'a-followup');
    await assert.rejects(h.call('armModelAttempt',{...followup,attentionIds:[next.attentionId]}),code('HOST_MODEL_SWITCH_PENDING'));
    await h.call('armModelAttempt',followup);
    assert.equal((await h.call('getModelRequest',followup.requestId)).modelProfileId,profile.profileId);
    await acceptSwitchAttempt(h,followup);
    assert.equal(await h.call('modelSwitchReady',b.agentId),false);
    await assert.rejects(h.call('armModelAttempt',switchAttempt(await h.call('getSession',b.agentId),'a-too-early')),
      code('HOST_MODEL_SWITCH_PENDING'));
    await settleSwitchAttempt(h,followup);
    assert.equal(await h.call('modelSwitchReady',b.agentId),true);

    const session=await h.call('getSession',b.agentId), nextRequest=switchAttempt(session,'b',[next.attentionId]);
    assert.equal(session.sessionId,originalSession.sessionId);
    await assert.rejects(h.call('armModelAttempt',nextRequest),code('HOST_MODEL_SWITCH_PENDING'));
    const worker=await h.call('beginResource',{...b,ownership:'in_process_worker'});
    await h.call('bindResourceInstance',{resourceRunId:worker.resourceRunId,runtimeInstanceId:'b-instance'});
    await assert.rejects(h.call('armModelAttempt',{...nextRequest,modelSwitch:proof}),code('HOST_CONFLICT'));
    proof.allowedResourceRunIds=[worker.resourceRunId];
    // Even a failure after the switch write rolls back the profile, receipt and C together.
    await assert.rejects(h.call('armModelAttempt',{...nextRequest,attentionIds:['unknown-candidate'],modelSwitch:proof}),code('HOST_CONFLICT'));
    assert.equal((await h.call('getAgent',b.agentId)).modelProfileId,profile.profileId);
    assert.equal((await h.call('getModelSwitch',b.agentId)).status,'pending');
    assert.equal(await h.call('getModelRequest',nextRequest.requestId),null);
    assert.equal((await h.call('listPendingAttention',b.agentId))[0].attempts,0);
    const c=await h.call('armModelAttempt',{...nextRequest,modelSwitch:proof});
    assert.equal(c.controlRevision,2);
    const bRequest=await h.call('getModelRequest',nextRequest.requestId);
    assert.deepEqual([bRequest.modelProfileId,bRequest.controlRevision,bRequest.sessionId],[target.profileId,2,originalSession.sessionId]);
    assert.equal((await h.call('getAgent','peer')).modelProfileId,profile.profileId);
    assert.equal((await h.call('getInstallation',b.agentId,b.installationId)).grantId,b.grantId);
    assert.equal((await h.call('getModelSwitch',b.agentId)).status,'applied');
    assert.deepEqual(await h.call('stageModelSwitch',modelSelection,false),receipt);
    await assert.rejects(h.call('armModelAttempt',{...nextRequest,modelSwitch:proof}),code('HOST_CONFLICT'));
    const bRetry={...nextRequest,controlRevision:c.controlRevision,attemptOrdinal:2,inputDigest:'b-retry'};
    await h.call('armModelAttempt',bRetry);
    await acceptSwitchAttempt(h,bRetry,{coveredAttentionIds:[next.attentionId]});
    await settleSwitchAttempt(h,bRetry);
    assert.deepEqual((await h.call('listInteractionHistory',b.agentId)).map(unit=>unit.requestId),['a','a-followup','b']);
    assert.equal((await h.call('listPendingAttention',b.agentId)).length,0);
    await h.call('recordResourceClose',{resourceRunId:worker.resourceRunId,runtimeInstanceId:'b-instance',report:{resourcesReleased:true}});
    await h.clean();
  });

  test('selection compare-and-swap, restart, changed profile/grant evidence and explicit cancellation preserve original attention', async t=>{
    const {root}=temp(t), h=await open(t,root), b=await seed(h);
    await h.call('putModelProfile',targetProfile);
    assert.deepEqual(await h.call('modelSwitchState',b.tenantId,b.agentId),{status:'available',controlRevision:1,
      switchRevision:0,currentProfileId:profile.profileId,currentProfileRevision:1});
    assert.equal(await h.call('modelSwitchState','other-tenant',b.agentId),null);
    await assert.rejects(h.call('stageModelSwitch',{...modelSelection,tenantId:'other-tenant'}),code('HOST_NOT_FOUND'));
    await assert.rejects(h.call('stageModelSwitch',modelSelection,false),code('HOST_CONFLICT'));
    await h.call('stageModelSwitch',modelSelection);
    await assert.rejects(h.call('stageModelSwitch',{...modelSelection,expectedProfileRevision:2}),code('HOST_CONFLICT'));
    await assert.rejects(h.call('stageModelSwitch',{...modelSelection,operationKey:'other-stale-key'}),code('HOST_CONFLICT'));
    const attention=await h.call('acceptAttention',...notice(b,Date.now(),'next'));
    await h.clean();

    const after=await open(t,root), first=await after.call('getModelSwitch',b.agentId);
    assert.equal(first.status,'pending');
    const edited=await after.call('putModelProfile',{...targetProfile,operationKey:'edit-target',modelId:'different-b'});
    assert.equal((await after.call('getModelSwitch',b.agentId)).status,'blocked');
    const publicState=await after.call('modelSwitchState',b.tenantId,b.agentId);
    assert.equal(publicState.status,'blocked');
    assert.match(publicState.reason,/模型配置已变化/);
    assert.equal(Object.hasOwn(publicState,'proofDigest'),false);
    assert.equal(await after.call('blockModelSwitch',b.agentId,first.operationKey,'目标模型不符合要求。'),true);
    const retry={...modelSelection,operationKey:'replace-b',expectedSwitchRevision:1,expectedProfileRevision:edited.revision};
    await after.call('stageModelSwitch',retry);
    assert.equal(await after.call('blockModelSwitch',b.agentId,first.operationKey,'迟到的检查。'),false);
    const session=await after.call('getSession',b.agentId), next=switchAttempt(session,'next',[attention.attentionId]);
    await assert.rejects(after.call('armModelAttempt',{...next,modelSwitch:{operationKey:first.operationKey,
      proofDigest:first.proofDigest,allowedResourceRunIds:[]}}),code('HOST_CONFLICT'));
    await after.call('ensureAgentBinding',{...definition,installationId:'second-app',appDefinitionId:'test.extra'});
    assert.match((await after.call('getModelSwitch',b.agentId)).reason,/授权已变化/);
    await assert.rejects(after.call('armModelAttempt',next),code('HOST_MODEL_SWITCH_PENDING'));
    assert.equal((await after.call('listPendingAttention',b.agentId))[0].attempts,0);
    assert.deepEqual(await after.call('stageModelSwitch',{...modelSelection,operationKey:'keep-a',expectedSwitchRevision:2,
      modelProfileId:profile.profileId},false),{status:'available',modelProfileId:profile.profileId});
    assert.equal((await after.call('modelSwitchState',b.tenantId,b.agentId)).switchRevision,3);
    await after.call('armModelAttempt',next);
    await acceptSwitchAttempt(after,next,{coveredAttentionIds:[attention.attentionId]});
    await settleSwitchAttempt(after,next);
    assert.equal((await after.call('getModelRequest',next.requestId)).modelProfileId,profile.profileId);
    await after.clean();
  });

  test('proved predecessor exit does not strand a staged switch after a published A final without H', async t=>{
    const {root}=temp(t), h=await open(t,root), b=await seed(h);
    await h.call('putModelProfile',targetProfile);
    const session=await h.call('getSession',b.agentId), a=switchAttempt(session,'a-final');
    await h.call('armModelAttempt',a);
    await h.call('stageModelSwitch',modelSelection);
    await acceptSwitchAttempt(h,a);
    assert.equal(await h.call('modelSwitchReady',b.agentId),false);
    await h.stop();
    const after=await open(t,root);
    assert.equal(await after.call('modelSwitchReady',b.agentId),true);
    const decision=await after.call('getModelSwitch',b.agentId);
    assert.equal(decision.status,'pending');
    assert.equal((await after.call('getSession',b.agentId)).sessionId,session.sessionId);
    assert.deepEqual((await after.call('listInteractionHistory',b.agentId)).map(unit=>unit.requestId),['a-final']);
    await after.clean();
  });

  test('a staged switch preserves lawful A recovery but cannot consume new attention or bypass unresolved evidence', async t=>{
    const {root}=temp(t), h=await open(t,root), b=await seed(h);
    await h.call('putModelProfile',targetProfile);
    const a=switchAttempt(await h.call('getSession',b.agentId),'a-before-crash');
    await h.call('armModelAttempt',a);
    await h.call('stageModelSwitch',modelSelection);
    const ops=[scopedOp('original-effect',b)];
    const [op]=(await acceptSwitchAttempt(h,a,{finishReason:'tool-calls',parts:partsFor(ops),operations:ops})).operations;
    await h.call('armOperation',{operationId:op.operationId});
    await h.stop();
    const after=await open(t,root);
    const [fact]=await after.call('listPendingCrashFacts',b.agentId);
    const review=switchAttempt(await after.call('getSession',b.agentId),'review-crash');
    await after.call('armModelAttempt',review);
    await acceptSwitchAttempt(after,review);
    await settleSwitchAttempt(after,review);
    const attention=await after.call('acceptAttention',...notice(b,Date.now(),'new-during-recovery'));
    const current=await after.call('getSession',b.agentId);
    assert.equal(current.continuation,'idle');
    assert.equal(await after.call('modelSwitchReady',b.agentId),false);
    const recovery=switchAttempt(current,'original-recovery');
    await assert.rejects(after.call('armModelAttempt',{...recovery,attentionIds:[attention.attentionId]}),code('HOST_MODEL_SWITCH_PENDING'));
    await after.call('armModelAttempt',recovery);
    await acceptSwitchAttempt(after,recovery,{anchor:{role:'user',content:'Crash Note with the original operation '+op.operationId},
      recoveryMembers:[fact]});
    await settleSwitchAttempt(after,recovery);
    assert.equal((await after.call('getModelRequest',recovery.requestId)).modelProfileId,profile.profileId);
    assert.equal(await after.call('modelSwitchReady',b.agentId),false);
    assert.equal((await after.call('listPendingAttention',b.agentId))[0].attempts,0);
    await after.call('recordRecoveryResolution',{operationId:op.operationId,expectedFactVersion:fact.factVersion,
      source:'authorized_human_review',evidenceRef:'original-case'});
    assert.equal(await after.call('modelSwitchReady',b.agentId),true);
    await after.clean();
  });

  test('strict send attempts, exact delivery references, settlement, lifecycle phases and checkpoints bind to the original source', async (t) => {
    const { root } = temp(t);
    const h = await open(t, root),
      b = await seed(h),
      session = await h.call('getSession', b.agentId);
    const req = {
      agentId: b.agentId,
      requestId: 'req',
      runId: 'run',
      permitId: 'permit',
      purpose: 'business',
      mode: 'normal',
      attentionIds: [],
      attemptOrdinal: 1,
      inputDigest: 'digest-A',
      inputBytes: 128,
      controlRevision: 1,
      profileRevision: 1,
      sessionId: session.sessionId,
      publicationSeq: 0,
      checkpointId: null,
    };
    assert.ok((await h.call('armModelAttempt', req)).recordRef);
    await assert.rejects(h.call('armModelAttempt', req), code('HOST_CONFLICT'));
    assert.ok((await h.call('armModelAttempt', { ...req, inputDigest: 'digest-B', attemptOrdinal: 2 })).recordRef);
    const ops = [scopedOp('planned', b)];
    const d = {
      requestId: 'req',
      attemptOrdinal: 2,
      inputDigest: 'digest-B',
      finishReason: 'tool-calls',
      operations: ops,
      parts: partsFor(ops),
    };
    await assert.rejects(
      h.call('recordAcceptedResponse', { ...d, inputDigest: 'digest-A' }),
      code('HOST_CONFLICT'),
    );
    const [op] = (await h.call('recordAcceptedResponse', d)).operations;
    await h.call('armOperation', { operationId: op.operationId });
    const f = await h.call('recordOperationFact', {
      operationId: op.operationId,
      factId: 'real',
      source: 'runtime',
      status: 'accepted',
      result: { job: 'original' },
    });
    const part = {
      type: 'tool-result',
      toolCallId: op.toolCallId,
      toolName: op.publicToolName,
      output: { type: 'json', value: { job: 'original' } },
    };
    await assert.rejects(
      h.call('recordToolDelivery', { operationId: op.operationId, executionRecordRef: 'foreign', part }),
      code('HOST_CONFLICT'),
    );
    const delivery = await h.call('recordToolDelivery', {
      operationId: op.operationId,
      executionRecordRef: f.recordRef,
      part,
    });
    await assert.rejects(
      h.call('publishInteraction', { requestId: 'req', toolResults: [part], deliveryRecordRefs: ['foreign'] }),
      code('HOST_CONFLICT'),
    );
    await h.call('publishInteraction', {
      requestId: 'req',
      toolResults: [part],
      deliveryRecordRefs: [delivery.recordRef],
    });
    const settle = {
      agentId: b.agentId,
      runId: 'run',
      permitId: 'permit',
      kind: 'tool-round',
      attempts: [],
      committedBatchRefs: ['req'],
      unresolvedOperationIds: [op.operationId],
      cleanup: [],
      omittedEvidence: [],
    };
    assert.ok((await h.call('recordRunSettlement', settle)).recordRef);
    assert.equal((await h.call('getRunSettlement', b.agentId, 'run')).kind, 'tool-round');
    const cp = {
      agentId: b.agentId,
      sessionId: session.sessionId,
      expectedPublicationSeq: 1,
      coveredThroughSeq: 1,
      baseCheckpointId: null,
      messages: [{ role: 'assistant', content: 'Verified summary' }],
      profileRevision: 1,
      controlRevision: 1,
    };
    await assert.rejects(h.call('commitCheckpoint', cp), code('HOST_CONFLICT'));
    await h.call('recordOperationFact', {
      operationId: op.operationId,
      factId: 'terminal',
      source: 'trusted-job-receipt',
      status: 'succeeded',
      result: { finished: true },
    });
    const c = await h.call('commitCheckpoint', cp);
    assert.equal((await h.call('getActiveCheckpoint', b.agentId)).checkpointId, c.checkpointId);
    await assert.rejects(
      h.call('armModelAttempt', { ...req, requestId: 'new', publicationSeq: 1 }),
      code('HOST_CONFLICT'),
    );
    const r = await h.call('beginResource', { ...b, ownership: 'in_process_worker' });
    const arm = await h.call('armLifecyclePhase', {
      resourceRunId: r.resourceRunId,
      runtimeInstanceId: 'real-instance',
      phase: 'backend_start',
    });
    assert.ok(arm.authorizationRef);
    await assert.rejects(
      h.call('armLifecyclePhase', {
        resourceRunId: r.resourceRunId,
        runtimeInstanceId: 'real-instance',
        phase: 'backend_start',
      }),
      code('HOST_CONFLICT'),
    );
    await assert.rejects(
      h.call('recordLifecycleFact', {
        resourceRunId: r.resourceRunId,
        eventId: 'wrong',
        phase: 'open',
        status: 'completed',
      }),
      code('HOST_CONFLICT'),
    );
    const fact = {
      resourceRunId: r.resourceRunId,
      eventId: 'started',
      phase: 'backend_start',
      status: 'completed',
    };
    assert.deepEqual(await h.call('recordLifecycleFact', fact), await h.call('recordLifecycleFact', fact));
    await h.call('recordResourceClose', {
      resourceRunId: r.resourceRunId,
      runtimeInstanceId: 'real-instance',
      report: { resourcesReleased: true },
    });
    await h.clean();
    const next = await open(t, root);
    assert.equal((await next.call('getModelRequest', 'req')).attempts.length, 2);
    assert.equal((await next.call('getActiveCheckpoint', b.agentId)).checkpointId, c.checkpointId);
    await next.clean();
  });

  test('W01 projects finite A and historical B cuts, separates actual receivers, preserves gaps, and keeps the read API tenant-private', async (t) => {
    const { root } = temp(t);
    const h = await open(t, root),
      b = await seed(h);
    const receiver = {
      scope: 'view',
      viewId: 'view',
      viewInstanceId: 'opening',
      app: { desktopId: b.desktopId, installationId: b.installationId, instanceId: 'worker' },
    };
    const matchingCapture = {
      mode: 'effective',
      target: {
        tool: { kind: 'view-tool', viewType: 'home', toolName: 'write' },
        receiver,
        originalViewContext: { private: 'view marker' },
      },
      effectiveArgs: { businessText: 'sensitive business input for correlation' },
    };
    let number = 0;
    async function run(state, capture = matchingCapture, sameBatch = false) {
      const n = ++number,
        requestId = 'r' + n;
      await h.call('beginModelRequest', { agentId: b.agentId, requestId });
      const count = sameBatch ? 2 : 1;
      const operations = Array.from({ length: count }, (_, i) => ({
        ...scopedOp('op' + n + '-' + i, b),
        ...(capture ? { matchingCapture: capture } : {}),
      }));
      const d = await h.call('recordAcceptedResponse', {
        requestId,
        finishReason: 'tool-calls',
        operations,
        parts: partsFor(operations),
      });
      for (const [i, op] of d.operations.entries()) {
        await h.call('armOperation', {
          operationId: op.operationId,
          ...(capture ? { matchingCapture: capture } : {}),
        });
        await h.call('recordOperationFact', {
          operationId: op.operationId,
          factId: 'receipt',
          source: 'actual-native',
          status: Array.isArray(state) ? state[i] : state,
          attempted: true,
          ...(capture ? { matchingCapture: capture } : {}),
          result: { privateResult: 'sensitive result' },
        });
      }
      const toolResults = d.operations.map((op) => ({
        type: 'tool-result',
        toolCallId: op.toolCallId,
        toolName: op.publicToolName,
        output: { type: 'text', value: 'result' },
      }));
      await h.call('publishInteraction', { requestId, toolResults });
      return d.operations;
    }
    await run('failed');
    await run('failed');
    const other = {
      ...matchingCapture,
      target: { ...matchingCapture.target, receiver: { ...receiver, viewInstanceId: 'different-view' } },
    };
    await run('succeeded', other);
    await run('failed');
    let view = await h.call('watchdogReports', 'tenant', {});
    assert.equal(view.items.length, 1, JSON.stringify(view));
    assert.equal(view.items[0].patternKind, 'repeated_non_success_A');
    assert.equal(view.items[0].triggerCount, 1);
    assert.equal(view.items[0].uniqueMemberCount, 3);
    assert.equal(view.coverageSummary.processedCount, 4);
    assert.equal(view.coverageSummary.excludedCount, 0);
    await run('succeeded');
    const [earlier, later] = await run(['accepted', 'failed'], matchingCapture, true);
    view = await h.call('watchdogReports', 'tenant', {});
    const warning = view.items.find((r) => r.highestSeverity === 'warning');
    assert.ok(warning, JSON.stringify(view));
    assert.equal(warning.uniqueMemberCount, 2);
    assert.equal(warning.evidenceStatus, 'unresolved');
    await h.call('recordOperationFact', {
      operationId: earlier.operationId,
      factId: 'later',
      source: 'trusted-late-receipt',
      status: 'succeeded',
      attempted: true,
    });
    const missing = await run('failed', null);
    view = await h.call('watchdogReports', 'tenant', { limit: 1 });
    assert.equal(view.items[0].incidentId, warning.incidentId);
    assert.equal(view.items[0].evidenceStatus, 'evidence_reconciled');
    assert.equal(view.items[0].sealed, true);
    assert.ok(view.coverageSummary.excludedCount >= 1);
    assert.equal(view.hasMore, true);
    assert.ok(
      !(
        JSON.stringify(view).includes('sensitive') ||
        JSON.stringify(view).includes('view marker') ||
        JSON.stringify(view).includes('matchKey')
      ),
    );
    assert.equal(
      (await h.call('watchdogReports', 'tenant', { cursor: view.nextCursor, limit: 1 })).items[0].severity,
      'notice',
    );
    await assert.rejects(
      h.call('watchdogReports', 'other', { cursor: view.nextCursor }),
      code('HOST_INVALID_INPUT'),
    );
    assert.equal((await h.call('watchdogReports', 'other', {})).items.length, 0);
    await assert.rejects(h.call('watchdogReports', 'other', { agentId: b.agentId }), code('HOST_NOT_FOUND'));
    assert.equal((await h.call('getAgent', b.agentId)).paused, false);
    const marked = await h.call('recordWatchdogCoverageGap', {
      throughSeq: view.asOfSeq,
      reason: 'verified_coverage_loss',
    });
    assert.ok(marked.floorSeq > 0);
    assert.equal((await h.call('watchdogReports', 'tenant', {})).coverageGaps[0].reason, 'verified_coverage_loss');
    await h.clean();
    const next = await open(t, root);
    const retained = await next.call('watchdogReports', 'tenant', {});
    assert.equal(retained.gcFloorSeq, marked.floorSeq);
    assert.equal(retained.autoInterventionEnabled, false);
    await next.clean();
  });

  test('offline database rollback, unsupported schema, and tampered schema are rejected without creating a fresh Host', async (t) => {
    const { root } = temp(t);
    const database = join(root, 'host.sqlite');
    const baseline = readFileSync(database);
    const h = await open(t, root);
    await seed(h);
    await h.clean();
    // Overwrite the now-offline fixture in place. Device/inode alone still match.
    writeFileSync(database, baseline);
    let rejected = launch(t, root);
    assert.equal((await rejected.ready).code, 'HOST_DATABASE_ROLLBACK');
    await rejected.exited;
    const second = temp(t);
    const offline = new Database(join(second.root, 'host.sqlite'), { fileMustExist: true });
    offline.pragma('user_version = 439');
    offline.close();
    rejected = launch(t, second.root);
    assert.equal((await rejected.ready).code, 'HOST_SCHEMA_MISMATCH');
    await rejected.exited;
    const third = temp(t);
    const altered = new Database(join(third.root, 'host.sqlite'), { fileMustExist: true });
    altered.exec('DROP INDEX activeInstallation');
    altered.close();
    rejected = launch(t, third.root);
    assert.equal((await rejected.ready).code, 'HOST_SCHEMA_MISMATCH');
    await rejected.exited;
  });

  test('recovery does not replay F; durable ordered delivery is published, missing delivery is shown alongside its actual successful outcome', async (t) => {
    const { root } = temp(t);
    let h = await open(t, root);
    const b = await seed(h);
    async function tool(req, withDelivery) {
      await h.call('beginModelRequest', { agentId: b.agentId, requestId: req });
      const operations = [scopedOp(req, b)];
      const [op] = (
        await h.call('recordAcceptedResponse', {
          requestId: req,
          finishReason: 'tool-calls',
          operations,
          parts: partsFor(operations),
        })
      ).operations;
      await h.call('armOperation', { operationId: op.operationId });
      const actual = await h.call('recordOperationFact', {
        operationId: op.operationId,
        factId: 'real',
        source: 'fixture-worker',
        status: 'succeeded',
        result: { receipt: req },
      });
      if (withDelivery)
        await h.call('recordToolDelivery', {
          operationId: op.operationId,
          executionRecordRef: actual.recordRef,
          part: {
            type: 'tool-result',
            toolCallId: op.toolCallId,
            toolName: op.publicToolName,
            output: { type: 'text', value: 'ack' },
          },
        });
      return op;
    }
    await tool('complete', true);
    await h.stop();
    h = await open(t, root);
    assert.equal((await h.call('listInteractionHistory', b.agentId)).length, 1);
    assert.equal((await h.call('getSession', b.agentId)).continuation, 'followup_pending');
    assert.equal((await h.call('listPendingCrashFacts', b.agentId)).length, 0);
    const original = await tool('missing', false);
    await h.stop();
    h = await open(t, root);
    let [item] = await h.call('listPendingCrashFacts', b.agentId);
    assert.equal(item.operationId, original.operationId);
    assert.equal(item.status, 'succeeded_delivery_unconfirmed');
    assert.equal((await h.call('getOperation', original.operationId)).status, 'succeeded');
    await h.call('beginModelRequest', { agentId: b.agentId, requestId: 'review' });
    await h.call('recordAcceptedResponse', {
      requestId: 'review',
      finishReason: 'stop',
      parts: [{ type: 'text', text: 'Checking original application.' }],
      anchor: { role: 'user', content: 'Crash Note with the original operation ' + item.operationId },
      recoveryMembers: [item],
    });
    assert.equal((await h.call('listPendingCrashFacts', b.agentId)).length, 0);
    assert.equal((await h.call('listRecoveryItems', b.agentId)).length, 1);
    await h.stop();
    h = await open(t, root);
    [item] = await h.call('listPendingCrashFacts', b.agentId);
    assert.equal(item.operationId, original.operationId);
    await h.call('recordRecoveryResolution', {
      operationId: item.operationId,
      expectedFactVersion: item.factVersion,
      source: 'authoritative_app_receipt',
      evidenceRef: 'confirmed-business-receipt',
    });
    assert.equal((await h.call('listRecoveryItems', b.agentId)).length, 0);
    await h.clean();
  });

  test('a poison Pending retains its responsibility through three real child exits, then blocks only its own Agent before a fourth activation', async (t) => {
    const { root } = temp(t);
    let h = await open(t, root);
    const b = await seed(h);
    await h.call('ensureAgentBinding', {
      ...definition,
      agentId: 'other-agent',
      desktopId: 'second-desktop',
      name: 'B',
    });
    await h.call('acceptAttention', ...notice(b));
    await h.stop();
    for (let count = 1; count <= 3; count++) {
      h = await open(t, root);
      const reservation = await h.call('reserveRecoveryActivation', b.agentId, 'original-opportunity');
      assert.equal(reservation.attempts, count);
      assert.equal(reservation.permitted, true);
      assert.deepEqual(await h.call('reserveRecoveryActivation', b.agentId, 'original-opportunity'), reservation);
      await h.stop();
    }
    h = await open(t, root);
    assert.equal((await h.call('reserveRecoveryActivation', b.agentId, 'next')).permitted, false);
    assert.equal((await h.call('getAgent', b.agentId)).recoveryBlockReason, 'recovery_attempts_exhausted');
    assert.equal((await h.call('reserveRecoveryActivation', 'other-agent', 'next')).permitted, true);
    assert.equal((await h.call('listPendingAttention', b.agentId)).length, 1);
    await h.clean();
  });

  test('a recognized earlier schema upgrades on the original inode and keeps its profile and pairing', async (t) => {
    const { root } = temp(t);
    const manifestPath = join(root, 'space.identity'),
      dbPath = join(root, 'host.sqlite');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const ino = statSync(dbPath, { bigint: true }).ino;
    // Construct the original historical v1 fixture before any Host owns it.
    writeFileSync(dbPath, '');
    unlinkSync(join(root, 'watchdog.key'));
    const old = new Database(dbPath, { fileMustExist: true });
    old.pragma('locking_mode=EXCLUSIVE');
    old.pragma('journal_mode=WAL');
    old.pragma('foreign_keys=ON');
    old
      .transaction(() => {
        old.exec(mainSchema);
        old.prepare('INSERT INTO hostMeta VALUES(1,?,?,0,0)').run(manifest.spaceId, manifest.pairId);
        old
          .prepare('INSERT INTO modelProfiles VALUES(?,?,?,?,?,?,1,?)')
          .run('prior', 'Prior', 'local', 'model', 'http://127.0.0.1', 'vault:prior', new Date().toISOString());
        old.pragma('user_version=1');
      })
      .exclusive();
    manifest.schema.main = hashValue(
      old
        .prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name")
        .all(),
    );
    old.close();
    writeFileSync(manifestPath, JSON.stringify(manifest) + '\n');
    const h = await open(t, root);
    assert.equal((await h.call('getModelProfile', 'prior')).credentialRef, 'vault:prior');
    assert.equal((await h.call('watchdogReports', 'tenant', {})).coverageStatus, 'complete');
    assert.equal(statSync(dbPath, { bigint: true }).ino, ino);
    await h.clean();
    const after = await open(t, root);
    assert.equal((await after.call('getModelProfile', 'prior')).profileId, 'prior');
    await after.clean();
  });

  test('unacknowledged handoffs, independent grants, and unconfirmed external executors remain scoped after real exit', async (t) => {
    const { root } = temp(t);
    let h = await open(t, root);
    const b = await seed(h);
    const request = notice(b),
      ack = await h.call('acceptAttention', ...request);
    await h.call('beginModelRequest', {
      requestId: 'notice',
      agentId: b.agentId,
      attentionIds: [ack.attentionId],
    });
    await h.call('recordAcceptedResponse', {
      requestId: 'notice',
      finishReason: 'stop',
      parts: [{ type: 'text', text: 'Reviewed.' }],
      coveredAttentionIds: [ack.attentionId],
    });
    const original = (await h.call('listUnacknowledgedHandoffs'))[0];
    assert.equal(original.requestId, request[1].requestId);
    const res = await h.call('beginResource', { ...b, ownership: 'external' });
    await h.call('bindResourceInstance', {
      resourceRunId: res.resourceRunId,
      runtimeInstanceId: 'external-instance',
    });
    await h.call('recordResourceClose', {
      resourceRunId: res.resourceRunId,
      runtimeInstanceId: 'external-instance',
      report: { resourcesReleased: false },
    });
    await h.stop();
    h = await open(t, root);
    assert.deepEqual(await h.call('listUnacknowledgedHandoffs'), [original]);
    await h.call('acknowledgePublishedHandoff', ack.attentionId);
    assert.equal((await h.call('listUnacknowledgedHandoffs')).length, 0);
    assert.equal((await h.call('listReleaseProofs')).length, 0);
    const state = await h.call('getAgent', b.agentId);
    assert.equal(state.recoveryBlockReason, 'external_executor_unverified');
    const clear = {
      tenantId: 'tenant',
      agentId: b.agentId,
      operationKey: 'clear',
      action: 'clear_recovery_blocker',
      expectedControlRevision: state.controlRevision,
      reason: 'verified executor',
    };
    await assert.rejects(h.call('setControl', clear), code('HOST_CONFLICT'));
    await h.call('recordResourceClose', {
      resourceRunId: res.resourceRunId,
      runtimeInstanceId: 'external-instance',
      report: { resourcesReleased: true },
    });
    assert.equal((await h.call('setControl', clear)).recoveryBlocked, false);
    assert.equal((await h.call('listReleaseProofs'))[0].reason, 'close_released');
    await h.clean();
  });
}
