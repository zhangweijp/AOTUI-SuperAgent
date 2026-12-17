import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import * as runtime from '@aotui/runtime';
import * as adapter from '@aotui/agent-driver-adapter';
import { openOfficeService } from '@aotui/office-app/service';
import { createManagedDriver } from '../src/agent/managed-driver.mjs';
import { createScheduler } from '../src/agent/scheduler.mjs';
import { createHumanService } from '../src/human-api/service.mjs';
import { TenantEvents } from '../src/human-api/tenant-events.mjs';
import { startHostProcess } from '../src/launcher/index.mjs';
import { modelKeyFiles } from '../src/model/profiles.mjs';
import { openHostFromParent, provisionHostSpace } from '../src/storage/index.mjs';
import { scriptedCompanyNames } from './fixtures/office-company.mjs';

const employeeName = 'Linden Chief';
const currentProfile = 'Check the amber inventory reference before making a decision.';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function until(read, description, ms = 6500) {
  const expires = Date.now() + ms;
  do {
    const result = await read();
    if (result) return result;
    await delay(15);
  } while (Date.now() < expires);
  assert.fail('Timed out waiting for ' + description);
}

function localProvider() {
  const packets = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    packets.push({ wire: JSON.parse(raw), digest: digest(raw), bytes: raw.length, res });
  });
  let next = 0;
  return {
    server, packets,
    take: label => until(() => packets[next], label).then(packet => { next++; return packet; }),
  };
}

function respond(packet, toolName, args, toolCallId) {
  const delta = toolName ? {role:'assistant', tool_calls:[{index:0, type:'function', id:toolCallId,
    function:{ name:toolName, arguments:JSON.stringify(args) }}]} : {role:'assistant', content:'Current role reviewed.'};
  const chunk = (part, finish) => 'data: ' + JSON.stringify({id:'response-' + packet.digest.slice(0, 12),
    model:'local-fixture',object:'chat.completion.chunk',choices:[{index:0,delta:part,finish_reason:finish}]}) + '\n\n';
  if (toolName) assert.ok(packet.wire.tools.some(t => t.function.name === toolName), 'Tool must be present on the actual request: ' + toolName);
  packet.res.writeHead(200, {'content-type':'text/event-stream'});
  packet.res.end(chunk(delta, null) + chunk({}, toolName ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
}

function blocks(packet, tag) {
  const pattern = new RegExp('<' + tag + '\\b([^>]*)>([\\s\\S]*?)</' + tag + '>', 'g');
  return packet.wire.messages
    .filter(m => m.role === 'user' && typeof m.content === 'string')
    .flatMap(m => [...m.content.matchAll(pattern)].map(match => ({
      ...Object.fromEntries([...match[1].matchAll(/([\w_]+)="([^"]*)"/g)].map(a => [a[1], a[2]])),
      content:match[2],
    })));
}

function systemText(packet) {
  const messages = packet.wire.messages.filter(message=>message.role==='system');
  assert.equal(messages.length,1);
  return messages[0].content;
}
function findView(packet, type) {
  const found = blocks(packet, 'view').find(v => v.app_name === 'office' && v.view_type === type);
  assert.ok(found, 'Missing actual Office ' + type);
  return found;
}
function refIn(view, label) {
  const link = [...view.content.matchAll(/\[([^\]]+)\]\(([^):]+):EntityRef\)/g)].find(m => m[1].includes(label));
  assert.ok(link, 'Missing live ' + label + ' in ' + view.view_type);
  return view.app_id + '.' + view.view_id + '.' + link[2];
}
function toolResult(packet, id) {
  const result = packet.wire.messages.find(m => m.role === 'tool' && m.tool_call_id === id);
  assert.ok(result, 'Missing model delivery for ' + id);
  return typeof result.content === 'string' ? result.content : JSON.stringify(result.content);
}

async function exercise(root) {
  const store = await openHostFromParent(root);
  const provider = localProvider();
  let office, scheduler;
  const attempts = new Map(), committed = new Map(), presentations = new Map();
  const sources = new Map(), catalogs = new Map();
  const budgets = new Set(), settlements = [], resets = [], publications = [];
  let inputLimit = 128 * 1024;
  let afterVerifiedPresentation;
  try {
    provider.server.listen(0,'127.0.0.1');
    await once(provider.server, 'listening');
    office = await openOfficeService({dbPath:join(root,'office.sqlite'), spaceId:store.spaceId, hostEpoch:store.hostEpoch, launchId:store.launchId});
    const events = new TenantEvents(), vault = modelKeyFiles(root);
    const observedStore = { ...store,
      armModelAttempt(input) {
        const apps = sources.get(input.agentId).listApps();
        const fact = store.armModelAttempt(input);
        attempts.set(input.inputDigest, input.requestId);
        catalogs.set(input.requestId, apps.map(({installationId, instanceId, status}) => ({installationId, instanceId, status})));
        return fact;
      },
      recordAcceptedResponse(input) {
        const fact = store.recordAcceptedResponse(input);
        committed.set(input.requestId, fact);
        return fact;
      },
      recordRunSettlement(input) {
        const fact = store.recordRunSettlement(input);
        settlements.push({input, fact});
        return fact;
      },
    };
    const observedOffice = { ...office,
      async captureAttentionPublication(input) {
        const capture = await office.captureAttentionPublication(input);
        if (capture.source?.requestIds.length) publications.push({input,row:capture.source});
        return capture;
      },
    };
    class ObservedSource extends adapter.SemanticAOTUIDrivenSource {
      resetStaticPresentation() {
        super.resetStaticPresentation();
        resets.push(inputLimit);
      }
    }
    const executionLog = join(root,'receipt-invocations');
    const receiptApp = {name:'receipt',appDefinitionId:'receipt',passive:true,config:() => ({executionLog}),
      modulePath:fileURLToPath(new URL('./fixtures/static-receipt.mjs',import.meta.url))};
    scheduler = createScheduler({root,store:observedStore,office:observedOffice,events,vault,idleTimeoutMs:60000,applications:[receiptApp],
      // An ordinary compatible/loopback profile has no catalog. Supply only its measured-input
      // limit here. The installed Driver, Encoder, Adapter, Runtime and Office all run normally.
      platformFactory:async () => ({...runtime,...adapter,SemanticAOTUIDrivenSource:ObservedSource,createManagedDriver(opts) {
        const source = opts.sources[0];
        sources.set(opts.agent.agentId,source);
        function recordPresentation(input) {
          const contributions = input.contributions.map(p => source.inspectContribution(p)).filter(Boolean);
          presentations.set(input.attempt.requestCorrelation, {
            staticEntries:contributions.flatMap(c => c.staticEntry ? [c.staticEntry] : []),
            samples:contributions.flatMap(c => c.samples),
          });
        }
        return createManagedDriver({...opts,
          async verifyAttentionCoverage(input) {
            recordPresentation(input);
            const coverage = await opts.verifyAttentionCoverage(input);
            if (coverage.covered.length && afterVerifiedPresentation) {
              const publish = afterVerifiedPresentation;
              afterVerifiedPresentation = undefined;
              publish();
            }
            return coverage;
          },
          resolveToolBinding(input) { recordPresentation(input); return opts.resolveToolBinding(input); },
          llm:{...opts.llm,inputBudget(identity) {
            assert.equal(identity.providerId, 'compatible');
            budgets.add(inputLimit);
            return {contextWindow:inputLimit + 256, maxOutputTokens:256};
          }}});
      }})});
    await scheduler.start();
    const api = createHumanService({store,office,events,vault,scheduler});
    const { profile } = api.modelProfile({}, {}, {operationKey:'profile',providerId:'compatible',modelId:'local-fixture',
      baseURL:'http://127.0.0.1:' + provider.server.address().port + '/v1',apiKey:'loopback-fixture'});
    const company = await api.createCompany({}, {}, {operationKey:'company',name:'Static Evidence Co', overview:'A synthetic reference & a safe <example>.',
      modelProfileId:profile.profileId,employeeNames:{...scriptedCompanyNames,companyHead:employeeName}});
    assert.equal(company.status, 'ready');
    const params = {tenantId:company.tenantId};
    const chief = (await office.readOrganization(company.tenantId)).employees.find(e => e.isCompanyHead);
    const agent = chief.agentId, original = store.getInstallation(agent,'office');
    const registered = store.getAgent(agent);
    const { source } = await office.readTrustedGuidance({
      tenantId: company.tenantId, employeeId: chief.employeeId, agentId: agent, installationId: 'office',
      incarnationId: original.incarnationId, grantId: original.grantId,
    });
    const trustedInstructions = source.roleInstruction.trim();
    assert.ok(trustedInstructions);
    store.ensureAgentBinding({tenantId:company.tenantId,agentId:agent,name:registered.name,instructions:registered.instructions,
      modelProfileId:profile.profileId,installationId:'receipt',appDefinitionId:'receipt'});
    const send = key => api.chiefSend(params, {}, {operationKey:key,content:'Please check the current profile. ' + key});
    const control = (action, key, grantId) => api.control(params,{}, {action,operationKey:key,agentId:agent,installationId:'office',
      grantId, expectedControlRevision:store.getAgent(agent).controlRevision,reason:'Verify a change of authorization.'});
    function assertRoleOrigins(packet) {
      const system = systemText(packet);
      assert.equal(system.split(trustedInstructions).length - 1, 1, 'The persisted behavior occurs once in System');
      assert.ok(!system.includes(currentProfile), 'Ordinary Office Profile stays in the business view');
      assert.ok(!blocks(packet, 'static_view').some(item => item.view_id === 'static-my_role'));
    }
    function request(packet) {
      const row = store.getModelRequest(attempts.get(packet.digest));
      assert.ok(row, 'Every captured HTTP request needs its original durable C');
      assert.ok(row.attempts.some(a => a.inputDigest === packet.digest && a.inputBytes === packet.bytes));
      return row;
    }
    function accepted(packet) {
      const row = request(packet);
      assert.equal(row.status, 'accepted');
      assert.equal(row.mode, 'normal');
      assert.equal(row.purpose, 'business');
      assert.ok(committed.has(row.requestId));
      return row;
    }
    function provenFrame(packet) {
      const row = accepted(packet);
      const presentation = presentations.get(row.requestId);
      const live = presentation?.samples.find(sample => sample.status === 'observed' && sample.target.installationId === 'office');
      assert.ok(live?.sample.sourceEpoch > 0);
      return live;
    }
    async function finish(packet) {
      respond(packet);
      await until(() => request(packet).status === 'accepted' &&
        store.getRunSettlement(agent,request(packet).runId)?.kind === 'normal-final', 'the original D and H');
      return accepted(packet);
    }

    await send('start');
    const first = await provider.take('the first real Office frame');
    assertRoleOrigins(first);
    const originalSystem = systemText(first);
    assert.ok(originalSystem.includes(employeeName));
    assert.ok(originalSystem.includes('safe <example>'));
    findView(first, 'Home');
    assert.equal(request(first).status, 'send_armed');
    respond(first, 'office-Home-search', {args:{query:employeeName,entity_types:['employee']}}, 'find-profile');

    const found = await provider.take('a fresh presentation after the accepted search');
    const initialSample = provenFrame(first);
    assert.ok(publications.some(p => p.input.runtimeInstanceId === initialSample.target.instanceId &&
      Number.isSafeInteger(p.row.sourceEpoch) && p.row.sourceEpoch > 0 &&
      p.row.sourceEpoch <= initialSample.sample.sourceEpoch));
    assert.match(toolResult(found,'find-profile'), /success|result/i);
    assert.equal(systemText(found),originalSystem);
    findView(found,'Home');
    const oldRef = refIn(findView(found,'SearchResults'), employeeName);
    respond(found,'office-Home-open_detail',{args:{target:oldRef},refSlots:['target']},'open-profile');

    const opened = await provider.take('the adopted employee profile');
    accepted(found);
    const detail = findView(opened,'OrganizationDetail');
    assert.ok(detail.content.includes(chief.profile));
    editProfile(opened,chief.profile,currentProfile,'edit-profile');

    const revised = await provider.take('the publication after the actual profile edit');
    const edit = accepted(opened);
    assert.match(toolResult(revised,'edit-profile'), /revision/);
    assert.equal((await office.readOrganization(company.tenantId)).employees.find(e => e.agentId === agent).profile, currentProfile);
    assertRoleOrigins(revised);
    assert.equal(store.getAgent(agent).controlRevision, registered.controlRevision);
    const current = store.getInstallation(agent,'office');
    assert.deepEqual([current.grantId,current.incarnationId],[original.grantId,original.incarnationId]);
    assert.equal(systemText(revised),originalSystem);
    assert.ok(findView(revised,'OrganizationDetail').content.includes(currentProfile));
    const editOp = committed.get(edit.requestId).operations.find(op => op.toolCallId === 'edit-profile');
    assert.equal(store.getOperation(editOp.operationId).status,'succeeded');
    assert.equal(store.getOperation(editOp.operationId).grantId,original.grantId);
    // Repeated profile edits affect the current authorized business view.
    function editProfile(packet, oldText, newText, key) {
      const target=findView(packet,'OrganizationDetail').content.match(/^@starttext(?:_[1-9][0-9]*)? (\S+)$/m)?.[1];
      assert.ok(target);
      respond(packet,'system-edit_text',{target,old_text:oldText,new_text:newText},key);
    }
    editProfile(revised,currentProfile,chief.profile,'return-to-first-body');
    const returned = await provider.take('the earlier body republished at a newer version');
    assert.match(toolResult(returned,'return-to-first-body'), /revision/);
    assert.ok(findView(returned,'OrganizationDetail').content.includes(chief.profile));
    assert.equal(systemText(returned),originalSystem);
    editProfile(returned,chief.profile,currentProfile,'reinstate-current-body');
    const reinstated = await provider.take('the final durable employee profile');
    assert.equal(systemText(reinstated),originalSystem);
    assert.ok(findView(reinstated,'OrganizationDetail').content.includes(currentProfile));
    assert.match(toolResult(reinstated,'reinstate-current-body'), /revision/);
    respond(reinstated,'office-Home-search',{args:{query:employeeName,entity_types:['employee']}},'refresh-profile');
    const held = await provider.take('a request carrying the confirmed revised profile');
    assert.equal(systemText(held),originalSystem);
    const revoked = await control('revoke_app_grant','revoke',original.grantId);
    await until(() => held.res.destroyed, 'the original in-flight request to close');
    assert.equal(revoked.agent.lastCloseReport.resourcesReleased, true);
    assert.equal(revoked.agent.appGrants.find(g => g.installationId === 'office').status, 'revoked');
    assert.notEqual(request(held).status,'accepted');
    const released = store.listResources(agent).find(r => r.runtimeInstanceId === initialSample.target.instanceId);
    assert.equal(released.status,'released');
    assert.equal(released.lastCloseReport.resourcesReleased,true);
    const restored = await control('restore_app_grant','restore',original.grantId);
    const grant = restored.agent.appGrants.find(g => g.installationId === 'office');
    assert.equal(grant.status, 'active');
    assert.notEqual(grant.grantId,original.grantId);

    assert.equal(store.getSession(agent).continuation,'followup_pending');
    assert.ok(store.getContinuationInstallations(agent).some(row => row.covered && row.grantId === original.grantId));
    const restoredMessage = (await send('after-restore')).message;
    const reopened = await provider.take('the new authorized Office Worker');
    const restoredNotice = store.listPendingAttention(agent).find(row => row.grantId === grant.grantId);
    assert.ok(restoredNotice);
    assertRoleOrigins(reopened);
    assert.equal(systemText(reopened),originalSystem);
    assert.equal(blocks(reopened,'view').some(v => v.view_type === 'SearchResults'), false);
    findView(reopened,'Home');
    respond(reopened,'office-Home-open_detail',{args:{target:oldRef},refSlots:['target']},'stale-ref');
    const rejected = await provider.take('the captured rejection of the former turn Ref');
    const newRequest = accepted(reopened);
    const newSample = provenFrame(reopened);
    assert.notEqual(newSample.target.instanceId,initialSample.target.instanceId);
    assert.ok(publications.some(p => p.input.runtimeInstanceId === newSample.target.instanceId &&
      p.row.requestIds.includes(restoredNotice.requestId) &&
      Number.isSafeInteger(p.row.sourceEpoch) && p.row.sourceEpoch > 0 &&
      p.row.sourceEpoch <= newSample.sample.sourceEpoch));
    await until(async () => (await office.listChiefMessages(company.tenantId)).items.some(message =>
      message.messageId === restoredMessage.messageId && message.dispatchState === 'handoff_completed'),
    'the new notice to be handed off on the restored installation');
    const stale = committed.get(newRequest.requestId).operations.find(op => op.toolCallId === 'stale-ref');
    assert.equal(store.getOperation(stale.operationId).status,'not_dispatched');
    assert.match(toolResult(rejected,'stale-ref'),/REF_|TOOL_INVALID_ARGS|INVALID_REF/);
    assert.equal(blocks(rejected,'view').some(v => v.view_type === 'OrganizationDetail'), false);
    respond(rejected,'system-open_app',{installation_id:'receipt'},'open-receipt');
    const receiptTurn = await provider.take('the original Worker receipt tool');
    assert.match(toolResult(receiptTurn,'open-receipt'),/success/i);
    const reader = receiptTurn.wire.tools.find(t => t.function.name.endsWith('-Report-read'))?.function.name;
    assert.ok(reader,'The actual receipt Worker tool must be offered');
    const oldSettlements = settlements.length, previousCalls = provider.packets.length, oldResets = resets.length;
    const before = store.getActiveCheckpoint(agent);
    inputLimit = 512;
    respond(receiptTurn,reader,{args:{}},'read-six-kib');
    const failed = await until(() => settlements.slice(oldSettlements).find(s => s.input.agentId === agent &&
      s.input.kind === 'incomplete-or-failed'), 'bounded local settlement at an impossible input budget');
    const receiptRequest = accepted(receiptTurn);
    assert.equal(receiptRequest.sessionId,edit.sessionId);
    const receiptOp = committed.get(receiptRequest.requestId).operations.find(op => op.toolCallId === 'read-six-kib');
    const payload = 'Ledger row 017. '.repeat(384);
    assert.equal(Buffer.byteLength(payload),6144);
    assert.equal(store.getOperation(receiptOp.operationId).status,'succeeded');
    const unit = store.listInteractionHistory(agent).find(item => item.requestId === receiptRequest.requestId);
    assert.ok(unit?.messages.some(m => m.role === 'tool' && JSON.stringify(m.content).includes(payload)),
      'The durable G must retain the complete original 6 KiB F-delivery before any follow-up reaches the model');
    assert.ok(budgets.has(inputLimit));
    assert.equal(provider.packets.length, previousCalls);
    assert.equal(store.getActiveCheckpoint(agent)?.checkpointId, before?.checkpointId);
    assert.equal(resets.length-oldResets,1);
    assert.ok(failed.input.cleanup.length && failed.input.cleanup.every(s => s.state === 'released'));
    const pending = (await send('small-budget')).message;
    const pendingState = async () => (await office.listChiefMessages(company.tenantId)).items
      .find(message => message.messageId === pending.messageId)?.dispatchState;
    await until(() => store.listPendingAttention(agent).some(a => a.grantId === grant.grantId),
      'the new original Office responsibility to remain pending');
    assert.notEqual(await pendingState(),'handoff_completed');
    assert.equal(provider.packets.length,previousCalls);
    const activity = (await api.governance(params)).agents.find(a => a.agentId === agent).activity;
    const durableIssue = store.getRunSettlement(agent,failed.input.runId)?.issue?.code;
    assert.equal(durableIssue,'MODEL_INPUT_BUDGET_EXCEEDED');
    assert.equal(activity.blockingReason,'context_blocked');
    const lowSends = provider.packets.length - previousCalls;
    inputLimit = 128 * 1024;
    const resumed = await provider.take('the original delivery after the input fits again');
    assert.ok(toolResult(resumed,'read-six-kib').includes(payload));
    const resumedOffice = catalogs.get(request(resumed).requestId).find(app => app.installationId === 'office');
    assertRoleOrigins(resumed);
    assert.equal(systemText(resumed),originalSystem);
    const end = await finish(resumed);
    assert.equal(end.sessionId,edit.sessionId);
    const delivered = await until(async () => (await pendingState()) === 'handoff_completed' ? 'handed_off' :
      provider.packets[previousCalls + 1] && 'next_request', 'the original Office responsibility to become eligible');
    if (delivered === 'next_request') {
      const officeTurn = await provider.take('the pending Office request after the receipt continuation');
      findView(officeTurn,'Home');
      assert.equal(systemText(officeTurn),originalSystem);
      assert.equal((await finish(officeTurn)).sessionId,edit.sessionId);
    }
    await until(async () => (await pendingState()) === 'handoff_completed','durable handoff of the original Office message');
    assert.equal(store.getActiveCheckpoint(agent)?.checkpointId, before?.checkpointId);
    assert.equal([...committed.values()].flatMap(row => row.operations).filter(op => op.publicToolName === reader).length,1);
    assert.equal(await readFile(executionLog,'utf8'),'fixture-record-017\n');

    const beforeChange = { wires: provider.packets.length, permits: attempts.size, settlements: settlements.length };
    const { promise: publication, resolve: publishing } = Promise.withResolvers();
    const position = (await office.readOrganization(company.tenantId)).positions.find(row => row.positionId === chief.positionId);
    const newBrief = 'Cross-check both signed inventory totals before reporting.';
    afterVerifiedPresentation = () => {
      publishing(office.publishPositionBrief(company.tenantId, position.positionId, {
        operationKey: 'publish-between-send-checks', expectedRevision: position.revision, brief: newBrief,
      }));
    };
    await send('race-with-published-brief');
    const published = await publication;
    assert.equal(published.briefVersion, source.briefVersion + 1);
    const refreshed = await provider.take('a re-captured Office frame after the send gate rejects the stale one');
    assert.equal(provider.packets.length, beforeChange.wires + 1);
    assert.equal(attempts.size, beforeChange.permits + 1);
    assert.ok(settlements.slice(beforeChange.settlements).some(row => row.input.issue?.code === 'HOST_GUIDANCE_CHANGED'));
    const system = refreshed.wire.messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
    assert.match(system, /Cross-check both signed inventory totals before reporting\./);
    assert.ok(!system.includes(source.positionBrief));
    await finish(refreshed);
    assert.ok(provenFrame(refreshed).sample.sourceEpoch > 0);

    for (const packet of provider.packets) {
      if (packet === held) assert.equal(committed.has(request(packet).requestId),false);
      else accepted(packet);
    }
    return {wireRequests:provider.packets.length,
      initialEpoch:initialSample.sample.sourceEpoch,restoredEpoch:newSample.sample.sourceEpoch,
      editRequest:edit.requestId,staleOperation:stale.operationId,receiptOperation:receiptOp.operationId,
      resumedRequest:end.requestId,resumedOfficeStatus:resumedOffice?.status ?? 'absent',
      retainedPayloadBytes:Buffer.byteLength(payload),unfitSends:lowSends,
      unfitResets:resets.slice(oldResets).filter(limit => limit === 512).length,
      staleGuidanceSends:provider.packets.length - beforeChange.wires - 1, publishedBriefVersion:published.briefVersion,
      unfitIssue:durableIssue,reportedBlockingReason:activity.blockingReason};
  } finally {
    for (const packet of provider.packets) if (!packet.res.writableEnded) packet.res.destroy();
    try { await scheduler?.close(); } finally {
      try { await office?.close(); } finally { store.close(); await new Promise(resolve => provider.server.close(resolve)); }
    }
  }
}

if (process.argv[2] === '--static-test-host') {
  try { const proof = await exercise(process.argv[3]); process.send({type:'static-result',proof}); }
  catch (error) { process.send({type:'static-error',error:error.stack}); process.exitCode = 1; }
  finally { process.disconnect(); }
} else {
  test('actual Office guidance and private profile follow authorization and bounded input recovery', { timeout:45000 }, async t => {
    const dir = await realpath(await mkdtemp(join(tmpdir(),'office-static-proof-'))), root = join(dir,'space');
    let owner;
    try {
      provisionHostSpace(root);
      owner = startHostProcess({root,entry:fileURLToPath(import.meta.url),args:['--static-test-host',root],stdio:['ignore','ignore','pipe','ipc']});
      let evidence, error, stderr = '';
      owner.child.stderr.on('data', chunk => {stderr += chunk.toString().slice(-1500);});
      owner.child.on('message', msg => {if (msg.type === 'static-result') evidence = msg.proof; if (msg.type === 'static-error') error = msg.error;});
      const abort = () => { if (owner.child.exitCode === null && owner.child.signalCode === null) owner.child.kill('SIGKILL'); };
      t.signal.addEventListener('abort',abort,{once:true});
      const exit = await owner.exited;
      assert.equal(exit.code,0,error || stderr);
      assert.ok(evidence, 'The bound child must report the observed phases');
      t.diagnostic(JSON.stringify(evidence));
    } finally {
      if (owner && owner.child.exitCode === null && owner.child.signalCode === null) { owner.child.kill('SIGKILL'); await owner.exited; }
      await rm(dir,{recursive:true,force:true});
    }
  });
}
