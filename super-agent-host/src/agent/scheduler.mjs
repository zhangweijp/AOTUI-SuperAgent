import { createHash, randomUUID } from 'node:crypto';
import { productApplications } from './product-applications.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { bindRuntimeJournal } from './runtime-journal.mjs';
import { openRouterBaseURL, readFreeModel, freeModelInputLimits } from '../model/free-openrouter.mjs';
import { providerRefusalPolicy } from '../storage/registry.mjs';
import { prepareHandoff } from '../model/handoff.mjs';
import { checkSwitchWire, switchProof } from '../model/switch.mjs';
import { hashValue } from '../storage/files.mjs';
import { staffingInstallationId } from '../storage/autonomous-staffing.mjs';
import { tHost } from '../i18n/index.mjs';

const validCode = err => /^[A-Z][A-Z0-9_]{1,80}$/.test(err?.code) ? err.code : 'APP_UNAVAILABLE';
const blocked = (code, message) => Object.assign(new Error(message), { code });
const cancelled = () => blocked('HOST_CONTROL_CHANGED','The original execution authorization changed.');
const drainError = () => blocked('RESOURCE_DRAIN_UNCONFIRMED','Release of the original resources remains unconfirmed.');
const runnable = a => a?.enabled && !a.paused && !a.recoveryBlocked && !a.revocationConverging;
const working = state => state?.waitingAdmission || state?.preparing || state?.runInFlight || state?.settling;
const pendingWork = state => working(state) || state?.pending || state?.debounceArmed;
const parked = () => ({status:'parked',issue:{code:'HOST_PERMIT_CANCELLED',message:'The original run permit is unavailable.'}});
async function importPlatform() {
  const [runtime,adapter,driver] = await Promise.all([import('@aotui/runtime'),import('@aotui/agent-driver-adapter'),import('./managed-driver.mjs')]);
  return {...runtime,...adapter,...driver};
}
function deadline(promise, timeoutMs) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(drainError()), timeoutMs); timer.unref(); })])
    .finally(() => clearTimeout(timer));
}
function untilAborted(work,signal) {
  let cancel;
  const aborted = new Promise((_,reject) => {
    cancel = () => reject(signal.reason);
    if (signal.aborted) cancel(); else signal.addEventListener('abort',cancel,{once:true});
  });
  return Promise.race([work,aborted]).finally(() => signal.removeEventListener('abort',cancel));
}

export function createScheduler({ store, office, vault, events, root, applications = [], readTrustedGuidance, skills, web, attachments, staffing, freeModelsOnly = false, maxConcurrentRuns = 2,
  maxWorkers = 6, idleTimeoutMs = 30000, drainTimeoutMs = 15000, closeGraceMs = 1500, closeDrainTimeoutMs, platformFactory = importPlatform }) {
  if (![maxConcurrentRuns,maxWorkers,idleTimeoutMs,drainTimeoutMs,closeGraceMs].every(n => Number.isSafeInteger(n) && n > 0))
    throw new TypeError('Positive scheduler limits are required.');
  const activationTimeoutMs = drainTimeoutMs;
  const effectiveCloseDrainMs = closeDrainTimeoutMs ?? Math.min(drainTimeoutMs, 8000);
  if (!Number.isSafeInteger(effectiveCloseDrainMs) || effectiveCloseDrainMs <= 0)
    throw new TypeError('Positive scheduler close drain timeout is required.');
  const definitions = new Map(), productApps = productApplications({office,root,store});
  for (const app of [...productApps,...applications]) {
    if (!app.appDefinitionId || !app.name || !app.modulePath || definitions.has(app.appDefinitionId) ||
        (app.readPublication && !app.viewType) || (app.listOutbox && !app.onAccept)) throw new TypeError('An original trusted App definition is required.');
    definitions.set(app.appDefinitionId,app);
  }
  if (staffing) {
    if (definitions.has(staffingInstallationId)) throw new TypeError('The built-in staffing definition cannot be replaced.');
    definitions.set(staffingInstallationId, { appDefinitionId: staffingInstallationId, name: staffingInstallationId,
      inProcessApp: staffingInstallationId, passive: true, config: ({agent}) => ({ tenantId: agent.tenantId, agentId: agent.agentId }) });
  }
  const installed = id => store.listInstallations ? store.listInstallations(id) :
    [...definitions.keys()].map(name => store.getInstallation(id,name)).filter(Boolean);
  function definition(inst) {
    if (!inst) return;
    if (inst.appDefinitionId) return definitions.get(inst.appDefinitionId);
    if (!store.listInstallations) {
      const fixed = definitions.get(inst.installationId);
      if (fixed?.fixedInstallationId === inst.installationId) return fixed;
    }
  }
  const enabled = inst => inst?.enabled && inst.grantStatus === 'active';
  const sameBinding = (left,right) => left && right && left.installationId === right.installationId &&
    left.incarnationId === right.incarnationId && left.grantId === right.grantId;
  const grantKey = inst => JSON.stringify([inst.agentId,inst.installationId]);
  function needsGrantSync(inst) {
    return definition(inst)?.syncGrant && (inst.grantStatus !== 'active' || inst.grantRevision > 1) &&
      appliedGrants.get(grantKey(inst))?.stamp !== grantStamp(inst);
  }
  const supportsSwitch = !freeModelsOnly && typeof store.stageModelSwitch==='function' && typeof vault?.resolve==='function';
  function outstandingChoice(agentId) {
    if (!supportsSwitch) return;
    const choice=store.getModelSwitch(agentId);
    if (choice?.status==='pending' || choice?.status==='blocked') return choice;
  }
  const samePlan = (plan,pack) => sameBinding(plan?.target,pack.target) &&
    plan.selection?.operationKey===pack.selection?.operationKey;
  function planFor(agent,pack,installations = installed(agent.agentId)) {
    const id = agent.agentId, pending = store.listEligibleAttention(id,256);
    const facts = store.listPendingCrashFacts(id,128), session = store.getSession(id);
    const followup = session?.continuation === 'followup_pending' && session.sourceRequestId;
    if (!pending.length && !facts.length && !followup) return;
    const choice = outstandingChoice(id);
    // Finish the original tool chain and recovery on the original model before applying a staged selection.
    const selection = !followup && !facts.length ? choice : undefined;
    if (selection && (selection.status!=='pending' || !store.modelSwitchReady(id))) return;
    const choices = new Map(installations.filter(inst => enabled(inst) && definition(inst) &&
      !needsGrantSync(inst) && !backoff(agent,inst)).map(inst => [inst.installationId,inst]));
    const forMember = member => {
      const inst = choices.get(member.installationId);
      return sameBinding(inst,member) && inst;
    };
    const eligible = choice && !selection ? [] : pending.filter(m => definition(forMember(m))?.readPublication);
    const origins = followup ? store.getContinuationInstallations?.(id) ?? [] : [];
    const primary = origins.filter(row => row.covered);
    let target = primary.map(forMember).find(Boolean);
    if (followup && !primary.length) {
      const legal = origins.map(forMember).filter(Boolean);
      target = (pack && forMember(pack.target)) || legal.find(inst => !definition(inst).passive) || legal[0];
    }
    target ||= eligible.length && choices.get(eligible[0].installationId);
    if (!target && (facts.length || followup && !origins.length)) {
      const original = facts.map(forMember).find(Boolean);
      // Staffing recovery uses current Office evidence and does not reopen the original management tool.
      target = (original?.installationId === staffingInstallationId ? choices.get('office') : original) ||
        [...choices.values()].find(inst => !definition(inst).passive) ||
        [...choices.values()].find(inst => inst.installationId !== staffingInstallationId);
    }
    if (!target) return;
    const owners = primary.length ? primary : origins;
    // A revoked source cannot reserve a turn ahead of a newly authorized notice.
    const continuesOriginal = followup && (!owners.length || owners.some(origin =>
      installations.some(inst => enabled(inst) && sameBinding(inst,origin))));
    const matching = eligible.filter(member => sameBinding(target,member));
    const attention = continuesOriginal ? [] : matching;
    // Do not switch the active App or recipient model to service a follow-up.
    // Office will identify Owner messages using the original authorized message.
    const duringTools = continuesOriginal && definition(target)?.appDefinitionId === 'office' ? matching : [];
    return {target,selection,attention,duringTools,stamp:JSON.stringify([attention[0]?.attentionId,facts[0]?.operationId,facts[0]?.factVersion,followup])};
  }
  const packs = new Map(), desktops = new Map(), faults = new Map(), appFaults = new Map(), permits = new Set();
  // One FIFO for both cold activations and later Run admissions. Waiting does not reserve a Worker or a permit.
  const queue = new Map(), workerBindings = new Map(), grantSync = new Map(), appliedGrants = new Map();
  const scopedChanges = new Set(), employeeIdByAgent = new Map(), pendingEntitlementTenants = new Set();
  const unpersistedReleases = new Map(), forwardingAgents = new Map(), deferredActivationIds = new Map();
  const managedAppIds = productApps.map(app => app.appDefinitionId).filter(id => id !== 'office');
  let stopped = false, pulse, pumping, scheduled = false, dirty = false, loading, kernel, runtimeJournal;
  let journalBlock, journalRetryAt = 0, journalAttempts = 0;
  const invalidate = tenantId => events.invalidate(tenantId, ['overview','governance_host','governance_watchdog','organization','tasks','conversations','chief_messages']);
  function hasPendingRestriction(agent) {
    if (!agent || typeof office?.hasPendingRestriction !== 'function') return false;
    const employeeId = employeeIdByAgent.get(agent.agentId);
    return office.hasPendingRestriction({ tenantId: agent.tenantId, ...(employeeId ? { employeeId } : {}) });
  }

  function wake() {
    if (stopped) return;
    dirty = true;
    if (scheduled || pumping) return;
    scheduled = true;
    setImmediate(() => {
      scheduled = false;
      if (stopped) return;
      dirty = false;
      pumping = pump().catch(error => {
        if (['HOST_STORAGE_UNAVAILABLE','HOST_SPACE_IDENTITY'].includes(error.code))
          for (const pack of packs.values()) closePack(pack).catch(() => {});
      }).finally(() => { pumping = undefined; if (dirty) wake(); });
    });
  }
  function modelCutoverQuiescent(agentId, allowUnsentValidation = false) {
    const pack=packs.get(agentId), item=queue.get(agentId), validation=allowUnsentValidation&&store.getModelValidation?.(agentId);
    const agent=store.getAgent(agentId);
    if (stopped || journalBlock || scopedChanges.has(agentId) || hasPendingRestriction(agent) ||
        pack&&(!validation||validation.requestId||pack.validation?.id!==validation.id) ||
        item&&(!validation||validation.requestId||item.validationId!==validation.id)) return false;
    return Boolean(agent?.enabled && !agent.recoveryBlocked && !agent.revocationConverging &&
      !installed(agentId).some(inst=>grantSync.has(grantKey(inst))) &&
      store.listResources?.(agentId).every(row=>row.status==='released'));
  }
  async function withQuiescentAgent(agentId,apply) {
    if (!modelCutoverQuiescent(agentId)) return apply(false);
    // This is an admission guard for one commit after real release, not a Pause or a reason to close live work.
    scopedChanges.add(agentId);
    try {return await apply(true);}
    finally {scopedChanges.delete(agentId);wake();}
  }
  function current(pack) {
    if (stopped || journalBlock || scopedChanges.has(pack.agent.agentId) || pack.sealed || packs.get(pack.agent.agentId) !== pack) return false;
    const live = store.getAgent(pack.agent.agentId);
    const allowed=pack.validation ? store.getModelValidation(pack.agent.agentId)?.id===pack.validation.id : runnable(live);
    return allowed && live.controlRevision === pack.agent.controlRevision && live.modelProfileId === pack.agent.modelProfileId &&
      store.getModelProfile(live.modelProfileId)?.revision === pack.profileRevision;
  }
  function check(pack, signal) {
    signal?.throwIfAborted();
    if (!current(pack)) throw cancelled();
  }
  function localFault(agent,inst) {
    const map = inst ? appFaults : faults, key = inst ? grantKey(inst) : agent.agentId;
    const fault = map.get(key);
    if (fault && (fault.revision !== agent.controlRevision || fault.modelRevision !== store.getModelProfile(agent.modelProfileId)?.revision ||
        inst && fault.binding !== grantStamp(inst))) {
      map.delete(key);
      return;
    }
    return fault;
  }
  function faultFor(agent,inst) {
    const local = localFault(agent,inst);
    const durable = !inst && store.getProviderRetry?.(agent.agentId);
    if (!durable) return local;
    // An expired HTTP wait cannot mask a subsequent distinct input-budget or uncertain-transport failure.
    if (durable.retryAt !== null && local && (local.retryAt === null || local.retryAt > durable.retryAt)) return local;
    return durable;
  }
  function backoff(agent,inst) {
    const fault = faultFor(agent,inst);
    return fault && (fault.retryAt === null || fault.retryAt > Date.now());
  }
  function markFailure(agent, error, target) {
    const code = validCode(error);
    const policy = providerRefusalPolicy(error?.httpStatus), transient = policy === 'retry';
    const config = policy === 'block' ||
      !transient && /AUTH|CREDENTIAL|MODEL_CONFIGURATION|FREE_MODEL|PLATFORM_CONTRACT|PROVIDER_PROFILE/.test(code);
    const summary = code.startsWith('E_SUMMARY_');
    const context = summary || /CONTEXT|BUDGET|NO_PROGRESS/.test(code);
    const providerFault = transient || /MODEL|PROVIDER|TRANSPORT|RESPONSE/.test(code);
    const reason = config ? 'provider_auth_or_config_error' : context ? 'context_blocked' :
      providerFault ? 'provider_retrying' : 'app_unavailable_retrying';
    const scoped = target && (reason === 'app_unavailable_retrying' || code === 'HOST_RUN_NO_PROGRESS') ? target : undefined;
    const prior = localFault(agent, scoped), attempts = Math.min(3, (prior?.attempts ?? 0) + 1);
    const fastCoherenceRetry = ['HOST_GUIDANCE_CHANGED', 'HOST_MY_ROLE_STALE', 'HOST_SKILL_CHANGED'].includes(code);
    const delayMs = fastCoherenceRetry ? 200 * 2 ** (attempts - 1) : 2000 * 2 ** (attempts - 1);
    const retryAt = summary || config || attempts >= 3 ? null : Date.now() + delayMs;
    const exhausted = transient && retryAt === null;
    const detail = exhausted
      ? 'PROVIDER_HTTP_' + error.httpStatus + '_RETRIES_EXHAUSTED'
      : code === 'E_MODEL_RESPONSE_INVALID' && typeof error?.validationReason === 'string' && /^[a-z0-9_]{1,64}$/.test(error.validationReason)
        ? `${code}:${error.validationReason}`
        : code;
    const finalReason = exhausted || (providerFault && !context && retryAt === null)
      ? 'provider_auth_or_config_error'
      : !config && retryAt === null
        ? (context ? 'context_blocked' : 'recovery_blocked')
        : reason;
    (scoped ? appFaults : faults).set(scoped ? grantKey(scoped) : agent.agentId, {
      attempts,
      code: detail,
      reason: finalReason,
      since: prior?.since ?? new Date().toISOString(),
      retryAt,
      revision: agent.controlRevision,
      binding: scoped && grantStamp(scoped),
      modelRevision: store.getModelProfile(agent.modelProfileId)?.revision,
    });
    invalidate(agent.tenantId);
    if (fastCoherenceRetry && retryAt !== null) {
      const timer = setTimeout(wake, Math.max(20, retryAt - Date.now() + 5));
      timer.unref();
    }
  }
  function demand(agentId) {
    const agent = store.getAgent(agentId);
    return agent && planFor(agent,packs.get(agentId))?.stamp;
  }
  function occupiedWorkers(pack) {
    const occupied = new Set();
    const apps = pack.desktop?.listApps() ?? [];
    for (const app of apps) {
      if (app.status !== 'registered') {
        occupied.add(app.installationId);
        pack.pendingOpens?.delete(app.installationId);
      }
    }
    for (const [installationId, slot] of pack.launches) {
      if (!slot.released && store.getResource?.(slot.resource.resourceRunId)?.status !== 'released') {
        occupied.add(installationId);
      }
    }
    if (pack.pendingOpens) {
      for (const installationId of pack.pendingOpens) occupied.add(installationId);
    }
    if (!pack.validation && pack.activating && !pack.sealed && pack.target?.installationId) {
      occupied.add(pack.target.installationId);
    }
    return occupied.size;
  }
  function workerCount() {
    let count = 0;
    for (const pack of packs.values()) count += occupiedWorkers(pack);
    return count;
  }
  function closingWorkerCount() {
    let count = 0;
    for (const p of packs.values()) {
      if ((p.sealed || p.closing) && !p.closeFault) count += occupiedWorkers(p);
    }
    return count;
  }
  function projectedWorkerCount() {
    return workerCount() - closingWorkerCount();
  }
  function deferActivation(agentId, existingActivationId, reason) {
    const prior = deferredActivationIds.get(agentId);
    const activationId = existingActivationId ?? prior?.activationId ?? randomUUID();
    const attempts = prior && prior.activationId === activationId ? prior.attempts + 1 : 1;
    const delayMs = Math.min(2000, 250 * 2 ** Math.min(3, attempts - 1));
    clearTimeout(prior?.timer);
    const timer = setTimeout(() => {
      const entry = deferredActivationIds.get(agentId);
      if (entry?.timer === timer) entry.timer = undefined;
      wake();
    }, delayMs);
    timer.unref?.();
    deferredActivationIds.set(agentId, { activationId, retryAt: Date.now() + delayMs, attempts, timer, reason });
  }
  function clearDeferredBackoff(agentId, expectedReason) {
    const entry = deferredActivationIds.get(agentId);
    if (!entry || (expectedReason && entry.reason !== expectedReason)) return;
    clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.retryAt = 0;
  }
  function clearDeferredActivation(agentId) {
    const entry = deferredActivationIds.get(agentId);
    if (!entry) return;
    clearTimeout(entry.timer);
    deferredActivationIds.delete(agentId);
  }
  function reserveDynamicOpen(pack, installationId) {
    if (!pack || !installationId) return false;
    pack.pendingOpens ??= new Set();
    if (pack.pendingOpens.has(installationId)) return true;
    const apps = pack.desktop?.listApps() ?? [];
    if (apps.some(a => a.installationId === installationId && a.status !== 'registered')) return true;
    const slot = pack.launches.get(installationId);
    if (slot && !slot.released && store.getResource?.(slot.resource.resourceRunId)?.status !== 'released') return true;
    if (workerCount() >= maxWorkers) {
      trimExcessIdleWorkers();
      if (workerCount() >= maxWorkers) return false;
    }
    pack.pendingOpens.add(installationId);
    return true;
  }
  function releaseDynamicOpen(pack, installationId) {
    pack?.pendingOpens?.delete(installationId);
  }
  function onBackendStartNotDispatched(resourceRunId, pack, installationId) {
    releaseDynamicOpen(pack, installationId);
    if (!pack) return;
    const slot = pack.launches.get(installationId);
    if (slot?.resource.resourceRunId === resourceRunId) {
      slot.backendStartNotDispatched = true;
    }
  }
  function newPermit(pack) {
    if (pack.permit) throw blocked('HOST_PERMIT_CONFLICT','The Agent already owns a permit.');
    const permitId = randomUUID();
    const permit = { permitId, isCurrent: () => permits.has(permitId) && current(pack),
      release() {
        if (!permits.delete(permitId)) return;
        if (pack.permit === permit) pack.permit = undefined;
        if (pack.validation) {
          try {store.finishUnsentModelValidation(pack.agent.agentId,pack.validation.id);}
          finally {setImmediate(()=>closePack(pack).catch(()=>{}));}
          return;
        }
        const run = pack.currentRun;
        if (run?.permitId === permitId) {
          pack.currentRun = undefined;
          pack.coverage = undefined;
          if (!pack.sealed && !stopped) {
            const settlement = store.getRunSettlement(pack.agent.agentId,run.runId);
            if (settlement && ['normal-final','tool-round','input-skipped'].includes(settlement.kind)) {
              const remaining = demand(pack.agent.agentId);
              if (remaining && remaining === run.demand) markFailure(pack.agent,{code:'HOST_RUN_NO_PROGRESS'},pack.target);
              else {faults.delete(pack.agent.agentId);appFaults.delete(grantKey(pack.target));}
            }
          }
        }
        pack.lastActive = Date.now();
        wake();
      } };
    permits.add(permitId);
    pack.permit = permit;
    return permit;
  }
  function ticket(pack, signal) {
    if (pack.validation) {
      const permit=pack.initialPermit;
      if (!current(pack)||signal.aborted||!permit) return parked();
      pack.initialPermit=undefined;
      return {status:'granted',permit};
    }
    if (!current(pack) || hasPendingRestriction(pack.agent) || signal.aborted || backoff(pack.agent)) {pack.parked = true; return parked();}
    const next = planFor(pack.agent,pack);
    if (!next && !pack.initialPermit) {pack.parked = true;return parked();}
    if (!samePlan(next,pack)) {
      pack.parked = true;
      setImmediate(() => closePack(pack).catch(() => {}));
      return parked();
    }
    pack.parked = false;
    if (pack.initialPermit) {
      const permit = pack.initialPermit;
      pack.initialPermit = undefined;
      return {status:'granted',permit};
    }
    return new Promise(resolve => {
      const id = pack.agent.agentId;
      if (queue.has(id) || pack.permit) { resolve(parked()); return; }
      const item = {pack,signal,finish(permit) {
        if (queue.get(id) !== item) return;
        queue.delete(id);
        signal.removeEventListener('abort', cancel);
        resolve(permit ? {status:'granted',permit} : parked());
      }};
      const cancel = () => item.finish();
      queue.set(id,item);
      signal.addEventListener('abort',cancel,{once:true});
      wake();
    });
  }
  function grantQueued() {
    if (journalBlock) return;
    for (const [id,item] of queue) {
      if (stopped || permits.size >= maxConcurrentRuns) break;
      if (scopedChanges.has(id) || hasPendingRestriction(store.getAgent(id))) continue;
      if (item.pack) {
        const next = !item.signal.aborted && current(item.pack) && !backoff(item.pack.agent) && planFor(item.pack.agent,item.pack);
        if (!samePlan(next,item.pack)) {
          item.finish();
          if (next) closePack(item.pack).catch(() => {});
          continue;
        }
        if (workerCount() > maxWorkers) {
          trimExcessIdleWorkers(item.pack.agent.agentId);
          const apps = item.pack.desktop?.listApps().filter(a => a.status !== 'registered') ?? [];
          if (workerCount() > maxWorkers && apps.length > 1 && !working(item.pack.work) &&
              store.getSession?.(item.pack.agent.agentId)?.continuation === 'idle') {
            item.finish();
            closePack(item.pack).catch(() => {});
            continue;
          }
        }
        item.finish(newPermit(item.pack));
        continue;
      }
      const agent = store.getAgent(id), validation=item.validationId&&store.getModelValidation(id);
      if (packs.has(id) || (item.validationId ? validation?.id!==item.validationId||validation.claimed : !runnable(agent)||backoff(agent))) {
        queue.delete(id);continue;
      }
      const {target,selection} = (validation ? undefined : planFor(agent)) ?? {};
      if (!validation&&!target) {queue.delete(id);continue;}
      if (!validation && target.installationId === 'office' && hasInFlightForwardRelease(id)) continue;
      const deferred = !validation ? deferredActivationIds.get(id) : undefined;
      if (deferred && deferred.retryAt > Date.now()) continue;
      if (!validation&&workerCount() >= maxWorkers) continue;
      queue.delete(id);
      if (validation&&!store.claimModelValidation(id,validation.id)) continue;
      const activationId = validation ? randomUUID() : (deferred?.activationId ?? randomUUID());
      const pack = {agent,target,selection,validation,launches:new Map(),pendingOpens:new Set(),profileRevision:store.getModelProfile(agent.modelProfileId)?.revision,activationId,
        installations:new Map(),resourceIds:new Set(),lastActive:Date.now(),activating:true,abort:new AbortController()};
      packs.set(id,pack);
      pack.initialPermit = newPermit(pack);
      pack.setup = validation ? activateValidation(pack) : activate(pack);
      const guard = setTimeout(() => {
        if (!pack.sealed && (pack.activating||validation)) {
          if (!validation) markFailure(pack.agent,{code:'HOST_STARTUP_DEADLINE'},pack.target);
          closePack(pack).catch(() => {});
        }
      },activationTimeoutMs);
      guard.unref();
      if (validation) pack.validationDeadline=guard;
      pack.setup.then(() => {
        pack.activating = false;
        clearDeferredActivation(id);
        if (current(pack)) dispatch(pack);
      }, err => {
        pack.activating = false;
        if (!validation&&!pack.sealed&&!stopped&&!pack.selectionBlocked) {
          if (err?.code === 'RELEASE_UNVERIFIED' || err?.code === 'WORKER_CAPACITY_EXCEEDED') {
            deferActivation(id, pack.activationId, err.code);
            if (err.code === 'RELEASE_UNVERIFIED') releaseBridge().catch(() => {});
          } else if (selection && /CREDENTIAL|MODEL_CONFIGURATION/.test(validCode(err))) {
            clearDeferredActivation(id);
            blockSelection(pack,tHost('scheduler.targetChanged'));
          } else {
            clearDeferredActivation(id);
            markFailure(agent,err,pack.target);
          }
        }
        closePack(pack).catch(() => {});
      }).catch(() => {}).finally(() => {if (!validation) clearTimeout(guard);wake();});
    }
  }

  const pages = {releases:'',handoffs:'',outbox:new Map()}, bridges = new Map(), forwarding = new Map();
  function bridge(name, run) {
    if (bridges.has(name)) return bridges.get(name);
    const work = Promise.resolve().then(run).finally(() => bridges.delete(name));
    bridges.set(name,work);
    return work;
  }
  function hasInFlightForwardRelease(agentId) {
    for (const [key, trackedAgent] of forwardingAgents) {
      if (trackedAgent === agentId && forwarding.has(key)) return true;
    }
    return false;
  }
  async function forward(key,invoke,meta) {
    let call = forwarding.get(key);
    if (!call) {
      if (forwarding.size >= 128) return false;
      if (meta?.agentId) forwardingAgents.set(key, meta.agentId);
      call = Promise.resolve().then(invoke).then(
        () => { meta?.onSuccess?.(); },
      ).finally(() => {
        forwarding.delete(key);
        if (meta?.agentId && forwardingAgents.get(key) === meta.agentId) forwardingAgents.delete(key);
      });
      forwarding.set(key,call);
    }
    // A deadline stops waiting for this pass. A later pass attaches to the same
    // outstanding call until it settles, so a slow receiver cannot accumulate duplicates.
    try {await deadline(call,Math.min(drainTimeoutMs,1000));return true;} catch {return false;}
  }
  // Retry original durable rows independently. Advance even on refusal and wrap at
  // the end so an unreachable receiver cannot exclude the rest of a bounded page.
  function proofOwner(row) {
    if (store.getInstallationDefinition) return definitions.get(store.getInstallationDefinition(row));
    const inst = store.getInstallation(row.agentId,row.installationId);
    if (inst) return inst.incarnationId === row.incarnationId && definition(inst);
    const fixed = definitions.get(row.installationId);
    return fixed?.fixedInstallationId === row.installationId ? fixed : undefined;
  }
  function acknowledgeRelease(resourceRunId, agentId) {
    if (!store.listReleaseProofs?.(100, '').some?.(r => r.resourceRunId === resourceRunId)) {
      workerBindings.delete(resourceRunId);
      return;
    }
    try { store.acknowledgeReleaseProof(resourceRunId); }
    catch { /* Already acknowledged by an earlier completion pass. */ }
    workerBindings.delete(resourceRunId);
    if (agentId) clearDeferredBackoff(agentId, 'RELEASE_UNVERIFIED');
    wake();
  }
  function releaseBridge() { return bridge('releases', async () => {
    const rows = store.listReleaseProofs(100,pages.releases);
    await Promise.all(rows.map(async row => {
      const binding = workerBindings.get(row.resourceRunId), resource = store.getResource(row.resourceRunId);
      if (store.getInstallationDefinition && (!resource || ['hostEpoch','agentId','installationId','incarnationId','runtimeInstanceId']
        .some(field => resource[field] !== row[field]))) return;
      const original = {...row,grantId:resource?.grantId ?? row.grantId};
      const app = proofOwner(original);
      if (!app || binding && binding.definition !== app) return;
      if (app.onRelease) {
        const key = 'release/'+row.resourceRunId;
        const ok = await forward(key, async () => {
          if (binding && !binding.bound && binding.instanceId) await bindWorker(binding);
          await app.onRelease(original);
        }, {
          agentId: row.agentId,
          onSuccess: () => {
            try { store.acknowledgeReleaseProof(row.resourceRunId); } catch {}
            workerBindings.delete(row.resourceRunId);
            clearDeferredBackoff(row.agentId, 'RELEASE_UNVERIFIED');
            wake();
          },
        });
        if (!ok) return;
      } else {
        acknowledgeRelease(row.resourceRunId, row.agentId);
        return;
      }
      workerBindings.delete(row.resourceRunId);
    }));
    pages.releases = rows.length === 100 ? rows.at(-1).resourceRunId : '';
  }); }
  function handoffBridge() { return bridge('handoffs', async () => {
    const rows = store.listUnacknowledgedHandoffs(100,pages.handoffs);
    await Promise.all(rows.map(async row => {
      const app = proofOwner(row);
      if (!app || app.onHandoff && !await forward('handoff/'+row.attentionId,() => app.onHandoff(row))) return;
      store.acknowledgePublishedHandoff(row.attentionId);
      const agent = store.getAgent(row.agentId);
      if (agent) invalidate(agent.tenantId);
    }));
    pages.handoffs = rows.length === 100 ? rows.at(-1).attentionId : '';
  }); }
  async function acceptOutbox(app) {
    let rows;
    try { rows = await app.listOutbox(100,pages.outbox.get(app)); } catch { return; }
    await Promise.all(rows.map(async row => {
      if (stopped) return;
      if (app.beforeAccept) {
        try { if (!await app.beforeAccept(row)) return; } catch { return; }
        if (stopped) return;
      }
      const { requestId,agentId,installationId,incarnationId,grantId,employeeId } = row;
      if (employeeId && agentId) employeeIdByAgent.set(agentId, employeeId);
      const inst = store.getInstallation(agentId,installationId);
      if (definition(inst) !== app || !inst?.enabled || inst.incarnationId !== incarnationId || inst.grantId !== grantId || inst.grantStatus !== 'active') return;
      try { store.acceptAttention({principalId:inst.principalId,grantId},{requestId,agentId,installationId,incarnationId,grantId}); }
      catch (err) {
        if (['HOST_ATTENTION_CAPACITY','HOST_ATTENTION_EXPIRED','HOST_FORBIDDEN','HOST_INVALID_INPUT','HOST_CONFLICT'].includes(err.code)) return;
        throw err;
      }
      if (app.onAccept && !await forward('accept/'+requestId,() => app.onAccept(row))) return;
      invalidate(store.getAgent(agentId).tenantId);
      wake();
    }));
    const end = rows.at(-1);
    pages.outbox.set(app,rows.length === 100 && end.createdAt !== undefined ? {createdAt:end.createdAt,requestId:end.requestId} : undefined);
  }

  function journalUnconfirmed(failure) {
    if (!journalBlock) {journalBlock=validCode(failure);journalRetryAt=0;}
    wake();
  }
  function retryRuntime(force=false) {
    runtimeJournal?.flushBufferedReleases();
    if (!kernel || !force && Date.now()<journalRetryAt) return;
    let failure;
    try {
      if (store.health().status!=='healthy') throw blocked('HOST_STORAGE_UNAVAILABLE','The original Host storage is unavailable.');
      const checked=new Set();
      const reconcile = receipt => {
        checked.add(receipt.eventId);
        const proof=store.reconcileBackendReceipt(receipt);
        if (proof.status==='unconfirmed') failure=validCode(proof.issue);
        return proof;
      };
      // Runtime replays the original F, without invoking any author code. Its
      // backend buffer contains at most 256 authenticated late receipts.
      const result=kernel.retryExecutionFacts(reconcile);
      if (result?.status==='ready') {
        journalBlock=undefined;journalAttempts=0;journalRetryAt=Date.now()+1000;return;
      }
      if (result?.backendReceipts) for (const receipt of result.backendReceipts) {
        if (!checked.has(receipt.eventId)) reconcile(receipt);
      }
      failure??=validCode(result?.issue);
    } catch (err) {failure=validCode(err);}
    journalBlock=failure;
    journalAttempts++;
    journalRetryAt=journalAttempts>=3 ? Infinity : Date.now()+1000*2**(journalAttempts-1);
  }
  function platform() {
    if (!loading) loading = (async () => {
      const api = await platformFactory();
      if (typeof api.SemanticAOTUIDrivenSource?.prototype.inspectContribution !== 'function')
        throw blocked('PLATFORM_CONTRACT_UNAVAILABLE','Managed AOTUI is unavailable.');
      const managedExecution = bindRuntimeJournal({store,byDesktop:id => desktops.get(id),allowAdmission:pack => !hasPendingRestriction(pack?.agent),onUnconfirmed:journalUnconfirmed,
        unpersistedReleases,reserveDynamicOpen,releaseDynamicOpen,onBackendStartNotDispatched,
        released:row => {
        const pack = desktops.get(row.desktopId);
        const slot = pack?.launches.get(row.installationId);
        if (slot?.resource.resourceRunId === row.resourceRunId && slot.instanceId === row.instanceId) {
          slot.released = true;
          if (slot.bound) workerBindings.delete(row.resourceRunId);
        }
        if (pack?.missingReleaseProofs?.delete(row.resourceRunId)) retryProvedClose(pack);
        wake();
      }});
      runtimeJournal = managedExecution;
      const inProcessApps = staffing && {
        [staffingInstallationId]: {
          factory: staffing.factory,
          enterInvocation(scope, deliver) {
            const pack = desktops.get(scope.desktopId);
            const permit = pack?.permit;
            return staffing.withInvocation({
              ...scope,
              signal: pack ? AbortSignal.any([scope.signal, pack.abort.signal]) : scope.signal,
              isActive: () => scope.isActive() && Boolean(permit?.isCurrent()) && !hasPendingRestriction(pack?.agent),
            }, deliver);
          },
        },
      };
      kernel = api.createRuntime({worker:{maxWorkers:Math.max(64,maxWorkers)},managedExecution,...(inProcessApps && {inProcessApps})});
      if (typeof kernel.retryExecutionFacts !== 'function') throw blocked('PLATFORM_CONTRACT_UNAVAILABLE','Missing Runtime execution journal.');
      return {...api,managedExecution};
    })();
    return loading;
  }
  async function modelFor(agent) {
    const record = store.getModelProfile(agent.modelProfileId);
    if (!record) throw blocked('HOST_MODEL_CONFIGURATION','Explicit model profile unavailable.');
    let limits;
    if (freeModelsOnly || record.providerId === 'openrouter' && record.modelId.endsWith(':free')) {
      if (record.providerId !== 'openrouter' || record.baseURL !== openRouterBaseURL) throw blocked('FREE_MODEL_REQUIRED','Select an official free test model.');
      try { limits = freeModelInputLimits(await readFreeModel({ modelId: record.modelId })); }
      catch (error) {
        if (error.code === 'PROVIDER_CATALOG_UNAVAILABLE') throw error;
        throw blocked('FREE_MODEL_UNVERIFIED','The selected model is not a verified zero-price, tool-capable model.');
      }
    }
    return {credentialMode:'explicit',model:record.modelId,apiKey:vault.resolve(record.credentialRef),
      ...(limits && {inputBudget:({providerId,modelId}) => providerId === record.providerId && modelId === record.modelId ? limits : undefined}),modelCapabilities:{toolCall:true},
      provider:{id:record.providerId,baseURL:record.baseURL,...(record.providerId === 'openrouter' && record.modelId.endsWith(':free') && {openRouterFreeOnly:true})}};
  }
  async function bindWorker(slot) {
    if (slot.bound) return;
    if (!slot.binding) slot.binding = Promise.resolve().then(() => slot.launch.bind?.(slot.instanceId))
      .then(() => {slot.bound = true;}).finally(() => {slot.binding = undefined;});
    await slot.binding;
  }
  async function prepareTarget(pack, signal, requestIds = []) {
    check(pack,signal);
    const {agent,desktop} = pack, {installationId} = pack.target;
    const inst = store.getInstallation(agent.agentId,installationId), app = definition(inst);
    if (!enabled(inst) || inst.incarnationId !== pack.target.incarnationId || inst.grantId !== pack.target.grantId || !app)
      throw cancelled();
    let slot = pack.launches.get(installationId);
    if (slot && !slot.released) {
      if (slot.resource.grantId !== inst.grantId || !slot.bound) throw cancelled();
      return slot;
    }
    if (slot) {
      await releaseBridge();
      check(pack,signal);
      desktop.unregisterApp(installationId);
      pack.installations.delete(installationId);
      pack.launches.delete(installationId);
    }
    const alreadyRunning = desktop.listApps().some(a => a.installationId === installationId && a.status !== 'registered');
    if (!alreadyRunning && !pack.activating && workerCount() >= maxWorkers) {
      trimExcessIdleWorkers(agent.agentId);
      if (workerCount() >= maxWorkers) {
        throw Object.assign(blocked('WORKER_CAPACITY_EXCEEDED','Worker capacity reached.'),{unstarted:true});
      }
    }
    const resource = store.beginResource({agentId:agent.agentId,installationId,incarnationId:inst.incarnationId,
      grantId:inst.grantId,ownership:'in_process_worker'});
    slot = {resource,definition:app};
    pack.launches.set(installationId,slot);
    pack.resourceIds.add(resource.resourceRunId);
    const context = {agent,installation:inst,resource,signal};
    try {
      slot.launch = app.prepare ? await app.prepare(context) : {config:app.config?.(context)};
      if (slot.launch?.employeeId) employeeIdByAgent.set(agent.agentId, slot.launch.employeeId);
    } catch (err) {
      if (err.unstarted === true) {
        store.cancelUnstartedResource(resource.resourceRunId);pack.launches.delete(installationId);
      }
      throw err;
    }
    workerBindings.set(resource.resourceRunId,slot);
    try {
      check(pack,signal);
      if (app.prepareAttention && requestIds.length)
        slot.attentionBatchId = await app.prepareAttention({launch:slot.launch,requestIds});
      const description = await app.describe?.();
      check(pack,signal);
      desktop.registerApp({installationId,name:app.name,...description,
        ...(app.inProcessApp ? {inProcessApp:app.inProcessApp} : {modulePath:app.modulePath}),config:slot.launch.config,
        ...(app.requires && {requires:app.requires})});
      const entry = desktop.listApps().find(a => a.installationId === installationId);
      slot.registrationId = entry.registrationId;
      pack.installations.set(installationId,{...inst,registrationId:entry.registrationId,preparedLaunch:true});
      check(pack,signal);
      slot.openEntered = true;
      const opening = desktop.openApp(installationId,{registrationId:entry.registrationId});
      opening.catch(() => {});
      if (slot.backendStartNotDispatched) {
        await opening.catch(() => {});
        await slot.launch.discard?.();
        store.cancelUnstartedResource(resource.resourceRunId);
        workerBindings.delete(resource.resourceRunId);
        pack.launches.delete(installationId);
        throw Object.assign(blocked('HOST_BACKEND_START_REJECTED','The App backend start was rejected before launch.'),{unstarted:true});
      }
      const actual = desktop.listApps().find(a => a.registrationId === entry.registrationId && a.instanceId);
      if (!actual || slot.instanceId && slot.instanceId !== actual.instanceId)
        throw blocked('HOST_APP_START_UNCONFIRMED','The App instance was not assigned.');
      slot.instanceId = actual.instanceId;
      store.bindAllocatedResource({resourceRunId:resource.resourceRunId,target:{...actual,desktopId:desktop.id}});
      await bindWorker(slot);
      check(pack,signal);
      await opening;
      check(pack,signal);
      return slot;
    } catch (err) {
      if (!slot.openEntered) {
        await slot.launch.discard?.();
        store.cancelUnstartedResource(resource.resourceRunId);
        workerBindings.delete(resource.resourceRunId);
        pack.launches.delete(installationId);
      }
      throw err;
    }
  }
  function sourceBinding(pack, app) {
    if (!current(pack)) return;
    const slot = pack.installations.get(app.installationId), live = store.getInstallation(pack.agent.agentId,app.installationId);
    if (slot?.registrationId !== app.registrationId || !live?.enabled || live.grantStatus !== 'active' ||
        live.grantId !== slot.grantId || live.incarnationId !== slot.incarnationId) return;
    return {sourceRef:slot.incarnationId,authorizationProof:slot};
  }
  async function prepareRun(pack,run,driverSignal) {
    const timeout = AbortSignal.timeout(drainTimeoutMs);
    const signal = AbortSignal.any([driverSignal,pack.abort.signal,timeout]);
    const preparation = prepareAuthorizedRun(pack,run,signal);
    pack.preparation = preparation;
    preparation.then(clear,clear);
    function clear() {if (pack.preparation === preparation) pack.preparation = undefined;}
    try {return await untilAborted(preparation,signal);} catch (failure) {
      const err = timeout.aborted ? blocked('HOST_PREPARATION_DEADLINE','The original target missed its preparation deadline.') : failure;
      const code = validCode(err);
      if (!driverSignal.aborted && !pack.sealed && !stopped) {
        if (code === 'RELEASE_UNVERIFIED' || code === 'WORKER_CAPACITY_EXCEEDED') {
          deferActivation(pack.agent.agentId, pack.activationId, code);
          if (code === 'RELEASE_UNVERIFIED') releaseBridge().catch(() => {});
        } else {
          markFailure(pack.agent,err,pack.target);
        }
        setImmediate(() => closePack(pack).catch(() => {}));
      }
      return {status:'rejected',issue:{code,message:'The original Run could not be prepared.'}};
    }
  }
  async function prepareAuthorizedRun(pack,run,signal) {
    const assertRun = () => {
      check(pack,signal);
      if (run.permitId !== pack.permit?.permitId) throw cancelled();
    };
    assertRun();
    pack.coverage = undefined;
    const plan = planFor(pack.agent, pack);
    const candidates = samePlan(plan,pack) ? plan.attention.slice(0,100) : [];
    const waiting = samePlan(plan,pack) ? plan.duringTools : [];
    if (waiting.length) {
      const officeApp = definition(pack.target);
      // Use trusted author identity, not a display name or the text of a notice.
      // Normal batch publication and final wire coverage still gate handoff.
      for (let i=0; i<waiting.length && candidates.length<100; i+=100) {
        const page = waiting.slice(i,i+100);
        const summaries = await officeApp.readAttentionSummaries?.({
          agent:pack.agent, installation:pack.target, requestIds:page.map(row=>row.requestId),
        });
        assertRun();
        if (!summaries) break;
        if (!summaries.isCurrent()) throw cancelled();
        const ownerIds = new Set(summaries.source.filter(item=>item.ownerMessage).map(item=>item.requestId));
        candidates.push(...page.filter(member=>ownerIds.has(member.requestId)).slice(0,100-candidates.length));
      }
    }
    const requestIds = candidates.map(member => member.requestId);
    pack.currentRun = {...run,demand:demand(pack.agent.agentId),candidates};
    const slot = await prepareTarget(pack,signal,requestIds);
    assertRun();
    const {installationId} = pack.target, spec = slot.definition;
    const app = pack.desktop.listApps().find(a => a.status === 'running' && a.installationId === installationId &&
      a.registrationId === slot.registrationId && a.instanceId === slot.instanceId);
    const source = app && sourceBinding(pack,app);
    if (!source || slot.released) throw blocked('HOST_APP_NOT_READY','The original App Worker is unavailable.');
    const args = {agent:pack.agent,installation:pack.target,launch:slot.launch,runtimeInstanceId:slot.instanceId,requestIds,signal};
    if (candidates.length && spec.readPublication) {
      const batchId = await spec.prepareAttention?.(args);
      assertRun();
      const expanded = await pack.source.prepareAttentionTarget({target:{desktopId:pack.desktop.id,...app},source,permitId:run.permitId},signal);
      assertRun();
      if (expanded.status !== 'ready') throw blocked(validCode(expanded.issue),'The original App target could not be prepared.');
      const until = Date.now() + 4000;
      for (;;) {
        const publication = await spec.readPublication(args);
        assertRun();
        if (slot !== pack.launches.get(installationId) || slot.released || !sourceBinding(pack,app)) throw cancelled();
        if (publication?.requestIds && Number.isSafeInteger(publication.sourceEpoch) && publication.sourceEpoch > 0) {
          const covered = new Set(publication.requestIds.filter(id => requestIds.includes(id)));
          const obsoleteIds = new Set(publication.supersededHandoffRequestIds ?? []);
          const obsolete = candidates.filter(member => obsoleteIds.has(member.requestId) && !covered.has(member.requestId));
          if (spec.appDefinitionId === 'office' && obsolete.length) {
            store.retireSupersededHandoffs(obsolete);
            if (obsolete.length === candidates.length) {
              setImmediate(() => closePack(pack).catch(() => {}));
              return {status:'rejected',issue:{code:'HOST_PERMIT_CANCELLED',message:'The Office notifications were superseded.'}};
            }
          }
          if (batchId ? publication.preparedBatchId === batchId : covered.size > 0) {
            pack.coverage = {runId:run.runId,permitId:run.permitId,slot,appId:app.appId,source,batchId,args,publication};
            break;
          }
        }
        if (Date.now() >= until) throw blocked('HOST_APP_PUBLICATION_PENDING','No original request has a verified publication.');
        await sleep(80,undefined,{signal});
      }
    } else if (spec.appDefinitionId === 'office' && typeof spec.readWorkerPublication === 'function') {
      const until = Date.now() + 4000;
      for (;;) {
        const publication = await spec.readWorkerPublication(args);
        assertRun();
        if (slot !== pack.launches.get(installationId) || slot.released || !sourceBinding(pack,app)) throw cancelled();
        if (publication?.registrationId && Number.isSafeInteger(publication.sourceEpoch) && publication.sourceEpoch > 0) break;
        if (Date.now() >= until) throw blocked('HOST_APP_PUBLICATION_PENDING','Office has not published a healthy view.');
        await sleep(80,undefined,{signal});
      }
    }
    return {status:'ready'};
  }
  async function readRunAttention(pack, signal) {
    const returned = [], checks = [];
    const primaryTasks = new Set();
    const active = pack.currentRun?.candidates ?? [];
    const groups = new Map();
    for (const member of store.listEligibleAttention(pack.agent.agentId, 256)) {
      const installation = store.getInstallation(pack.agent.agentId, member.installationId);
      const spec = definition(installation);
      if (!enabled(installation) || !sameBinding(installation, member) || !spec?.readPublication ||
          (sameBinding(installation,pack.target) && !active.some(item => item.requestId === member.requestId))) continue;
      if (!groups.has(installation.installationId)) groups.set(installation.installationId, {installation,spec,members:[]});
      groups.get(installation.installationId).members.push(member);
    }
    for (const {installation,spec,members} of groups.values()) {
      const primary = sameBinding(installation,pack.target);
      let result;
      try {
        result = await spec.readAttentionSummaries?.({agent:pack.agent,installation,requestIds:members.map(row => row.requestId)});
      } catch (error) {
        check(pack,signal);
        if (primary) throw error;
        continue;
      }
      check(pack,signal);
      if (result && !result.isCurrent()) {
        if (primary) throw cancelled();
        continue;
      }
      if (result?.isCurrent) checks.push(result.isCurrent);
      checks.push(() => {
        const currentInstallation = store.getInstallation(pack.agent.agentId, installation.installationId);
        return enabled(currentInstallation) && sameBinding(currentInstallation, installation);
      });
      const app = pack.desktop.listApps().find(entry => entry.installationId === installation.installationId);
      const proof = pack.coverage;
      const locators = primary && spec.appDefinitionId === 'office' && proof?.batchId &&
        proof.runId === pack.currentRun?.runId && proof.permitId === pack.currentRun?.permitId &&
        app?.status === 'running' && app.appId === proof.appId && !proof.slot.released &&
        app.registrationId === proof.slot.registrationId && app.instanceId === proof.slot.instanceId
        ? new Map(proof.publication.views?.map(view => [view.requestId, view.viewId])) : undefined;
      const summaries = new Map(result?.source.map(item => [item.requestId,item]));
      for (const member of members) {
        const summary = summaries.get(member.requestId);
        if (result && !summary) continue;
        if (primary && spec.appDefinitionId === 'office' && summary?.taskId) primaryTasks.add(summary.taskId);
        const payload = summary?.payload ?? {event:'attention',summary:'This App requested attention.'};
        const viewId = locators?.get(member.requestId);
        // Publication precedes window fitting. The displayed page is still the source of content and Refs.
        const hint = viewId && viewId.length <= 64 ? `See view_id=${viewId} if visible. ${payload.hint ?? 'Look on Office Home.'}` : payload.hint;
        returned.push({ member, primary, event: {
          id:member.attentionId, installationId:installation.installationId, appName:spec.name,
          ...(app?.status === 'running' && {appId:app.appId}),
          acceptedAt:summary?.acceptedAt ?? member.createdAtMs ?? member.acceptedAtMs ?? Date.now(),
          payload:hint ? { ...payload, hint } : payload,
        } });
      }
    }
    // Only a unique, trusted Office task can select a task-specific directory.
    if (primaryTasks.size || store.getSession(pack.agent.agentId)?.continuation !== 'followup_pending') {
      pack.skillTaskId = primaryTasks.size === 1 ? [...primaryTasks][0] : undefined;
    }
    return { notifications:returned, primaryInstallationId:pack.target.installationId,
      requiresOriginalBody: Boolean(pack.coverage?.batchId),
      isCurrent: () => current(pack) && checks.every(check => check()) };
  }
  async function attemptAttentionCoverage(pack,{attempt,contributions,candidates,textOf,signal}) {
    const proof = pack.coverage, slot = proof?.slot;
    if (!proof || !slot || !candidates.length || !current(pack) || slot.released ||
        proof.runId !== attempt.run.runId || proof.permitId !== attempt.run.permitId)
      return { covered:[], isCurrent:() => current(pack) };
    const publication = proof.batchId ? await slot.definition.readPublication({ ...proof.args, signal }) : proof.publication;
    check(pack,signal);
    const covered = [];
    if (publication && (!proof.batchId || publication.preparedBatchId === proof.batchId)) {
      const eligible = new Set(publication.requestIds);
      for (const candidate of candidates) {
        if (!eligible.has(candidate.requestId) || !sameBinding(candidate,slot.resource)) continue;
        const claim = publication.views?.find(item => item.requestId === candidate.requestId);
        if (proof.batchId && !claim) continue;
        const matched = contributions.some(piece => {
          const input = pack.source.inspectContribution(piece);
          return input?.samples.some(s => s.status === 'observed' && s.target.desktopId === pack.desktop.id &&
            s.target.appId === proof.appId && s.target.instanceId === slot.instanceId && s.target.registrationId === slot.registrationId &&
            s.target.installationId === candidate.installationId && s.source.sourceRef === candidate.incarnationId &&
            s.source.authorizationProof === proof.source.authorizationProof &&
            (s.sample.sourceEpoch === publication.sourceEpoch || !proof.batchId && slot.definition.monotonicPublication &&
              s.sample.sourceEpoch > publication.sourceEpoch) &&
            s.views.some(view => {
              if (!view.hasBusinessBody || view.presentation !== 'body') return false;
              if (!claim) return view.viewType === slot.definition.viewType;
              if (view.viewId !== claim.viewId || !view.textRange || !view.digest) return false;
              const text = textOf(piece);
              if (!text || view.textRange.endUtf8 > text.length) return false;
              const body = text.subarray(view.textRange.startUtf8,view.textRange.endUtf8);
              return createHash('sha256').update(body).digest('hex') === view.digest &&
                (!claim.reference || view.refIds.includes(claim.reference.split('[')[0]) && body.includes('(' + claim.reference + ':'));
            }));
        });
        if (matched) covered.push(candidate);
      }
    }
    return {covered,isCurrent: () => current(pack) && pack.coverage === proof && !slot.released &&
      (publication?.isCurrent?.() ?? true)};
  }
  async function activateValidation(pack) {
    const {agent,validation}=pack;
    const {createManagedDriver}=await import('./managed-driver.mjs');
    check(pack);
    const profile=store.getModelProfile(agent.modelProfileId), llm=await modelFor(agent);
    check(pack);
    const keyDigest=hashValue(llm.apiKey);
    const checkRecipient=()=>profile.baseURL===llm.provider.baseURL&&profile.providerId==='compatible'&&
      hashValue(vault.resolve(profile.credentialRef))===keyDigest;
    if (validation.handoff) {
      llm.inputBudget=({providerId,modelId})=>providerId===profile.providerId && modelId===profile.modelId
        ? vault.handoffLimits(profile) ?? undefined : undefined;
    }
    const recheckHandoff=()=>prepareHandoff({store,office,vault},agent,
      validation.handoff.employeeId,JSON.parse(validation.content));
    pack.driver=createManagedDriver({store,agent,llm:{...llm,modelCapabilities:{toolCall:false}},sources:[],
      allowAdmission:() => !hasPendingRestriction(pack.agent),
      validation:{...validation,checkRecipient,recheckHandoff},acquireRunPermit:signal=>ticket(pack,signal),
      prepareRun:()=>({status:'ready'}),onWorkChanged:state=>{pack.work=state;invalidate(agent.tenantId);}});
    pack.driver.start();
  }
  function blockSelection(pack,reason) {
    if (store.blockModelSwitch(pack.agent.agentId,pack.selection.operationKey,reason)) invalidate(pack.agent.tenantId);
    pack.selectionBlocked=true;
    wake();
  }
  async function prepareSwitch(pack) {
    const {agent,selection} = pack;
    const source=store.getModelProfile(agent.modelProfileId), target=store.getModelProfile(selection.modelProfileId);
    function verify() {
      try { return switchProof(vault,source,target,selection.proofDigest); }
      catch (error) {
        blockSelection(pack,error.publicCode==='MODEL_SWITCH_UNVERIFIED' ? error.message : tHost('scheduler.cannotVerifyTarget'));
        throw error;
      }
    }
    const limits=verify();
    const llm=await modelFor({modelProfileId:target.profileId});
    // Use the ordinary destination planner, including provider-discovered
    // limits and overflow recovery. Older explicit Chat limits remain binding.
    if (limits.legacyLimits) llm.inputBudget=()=>({
      contextWindow:Math.min(limits.contextWindow,limits.maxInputTokens+limits.maxOutputTokens),
      maxOutputTokens:limits.maxOutputTokens,
    });
    return {llm,modelSwitch:{source,target,reasoningEffort:selection.reasoningEffort,
      isCurrent() {
        const current=store.getModelSwitch(agent.agentId);
        return current?.status==='pending' && current.operationKey===selection.operationKey;
      },
      authorize(wire) {
        const now=verify();
        if (llm.apiKey!==vault.resolve(target.credentialRef)) {
          blockSelection(pack,tHost('scheduler.credentialChanged'));
          throw cancelled();
        }
        try { if (now.legacyLimits) checkSwitchWire(wire.encodedBody,target.modelId,now); }
        catch (error) {
          blockSelection(pack,error.code==='HOST_CONFLICT' ? error.message : tHost('scheduler.cannotVerifyRequest'));
          throw error;
        }
        return {operationKey:selection.operationKey,proofDigest:now.proofDigest,
          allowedResourceRunIds:[...pack.resourceIds].filter(id=>store.getResource(id)?.status!=='released')};
      },
      applied(controlRevision) {
        agent.modelProfileId=target.profileId;
        agent.controlRevision=controlRevision;
        pack.profileRevision=target.revision;
        pack.selection=undefined;
      }}};
  }
  async function activate(pack) {
    const {agent} = pack;
    if (!store.reserveRecoveryActivation(agent.agentId,pack.activationId).permitted) throw blocked('HOST_RECOVERY_BLOCKED','Previous recovery work needs inspection.');
    const api = await platform();
    check(pack);
    const {llm,modelSwitch}=pack.selection ? await prepareSwitch(pack) : {llm:await modelFor(agent)};
    check(pack);
    const desktopId = api.createDesktopId(agent.desktopId);
    pack.desktop = await kernel.createDesktop({id:desktopId});
    desktops.set(pack.desktop.id,pack);
    check(pack);
    for (const inst of installed(agent.agentId)) {
      const app = definition(inst);
      if (!enabled(inst) || !app?.passive || inst.installationId === pack.target.installationId) continue;
      const description = await app.describe?.();
      check(pack);
      pack.desktop.registerApp({installationId:inst.installationId,name:app.name,...description,
        ...(app.inProcessApp ? {inProcessApp:app.inProcessApp} : {modulePath:app.modulePath}),
        config:app.config?.({agent,installation:inst})});
      const entry = pack.desktop.listApps().find(a => a.installationId === inst.installationId);
      pack.installations.set(inst.installationId,{...inst,registrationId:entry.registrationId});
    }
    const initialPlan = planFor(agent,pack);
    const firstRequests = samePlan(initialPlan,pack) ? initialPlan.attention.slice(0,100).map(row => row.requestId) : [];
    await prepareTarget(pack,pack.abort.signal,firstRequests);
    check(pack);
    pack.source = new api.SemanticAOTUIDrivenSource(pack.desktop,{toolEntrances:['native'],includeInstruction:false,managed:{
      resolveSourceBinding:a => sourceBinding(pack,a),localExecution:api.managedExecution,
      attentionViews: () => pack.coverage?.publication.views && {appId:pack.coverage.appId,
        viewIds:pack.coverage.publication.views.map(view => view.viewId)}}});
    const targetSpec = definition(pack.target);
    const officeSpec = definitions.get('office');
    const hasOfficeCompany = targetSpec?.appDefinitionId === 'office' || store.listProvisionings?.('human:local').some(
      record => record.status === 'ready' && record.allocation.tenantId === agent.tenantId);
    const officeGuidance = typeof readTrustedGuidance === 'function'
      ? signal => readTrustedGuidance(agent, pack.target, signal)
      : hasOfficeCompany && officeSpec?.readTrustedGuidance ? () => {
        const installation = store.getInstallation(agent.agentId, 'office');
        if (!enabled(installation)) throw blocked('OFFICE_POSITION_UNAVAILABLE','The current Office guidance binding is unavailable.');
        return officeSpec.readTrustedGuidance({agent,installation,employeeId:pack.launches.get('office')?.launch?.employeeId});
      } : null;
    const skillSource = skills?.source(agent, () => {
      const {sessionId,continuation} = store.getSession(agent.agentId);
      const taskId = pack.skillTaskId;
      return {sessionId,taskId,continuation:continuation === 'followup_pending',
        isCurrent:() => current(pack) && !hasPendingRestriction(pack.agent) && pack.skillTaskId === taskId};
    });
    const fileSource = !freeModelsOnly && attachments?.source(agent, () => current(pack) && !hasPendingRestriction(pack.agent));
    const webSource=!freeModelsOnly && web?.source(agent,modelSwitch?.target??store.getModelProfile(agent.modelProfileId),
      ()=>current(pack)&&!hasPendingRestriction(pack.agent));
    pack.driver = api.createManagedDriver({store,agent,llm,modelSwitch,modelFor,readTrustedGuidance:officeGuidance,
      allowAdmission:() => !hasPendingRestriction(pack.agent),
      readToolScope:() => pack.desktop.listApps().filter(app=>app.status==='running')
        .map(app=>[app.installationId,app.registrationId,app.appId,app.instanceId]),
      readCommittedManagementFact:staffing && ((item, installation) => staffing.readCommittedFact(agent,item,installation)),
      sources:[pack.source,skillSource,webSource,fileSource].filter(Boolean),acquireRunPermit:signal => ticket(pack,signal),
      prepareRun:(run,signal) => prepareRun(pack,run,signal),
      onWorkChanged:state => {pack.work = state; invalidate(agent.tenantId); wake();},
      resolveToolBinding:({contributions,call}) => {
        if ((fileSource && call.publicToolName === 'read_attachment') ||
            (webSource && ['web_search','web_fetch','web_read'].includes(call.publicToolName))) {
          const inst=store.getInstallation(agent.agentId,'office');
          if(enabled(inst)) return {installationId:inst.installationId,incarnationId:inst.incarnationId,grantId:inst.grantId};
        }
        if (call.publicToolName === 'system-edit_text') {
          const {target, old_text, new_text} = call.args ?? {};
          if (![target, old_text, new_text].every(value => typeof value === 'string')) return;
          let binding;
          for (const piece of contributions) {
            const original = pack.source.inspectContribution(piece);
            if (original?.region !== 'projection') continue;
            const candidate = original.editableBindings.get(target);
            if (candidate && binding && binding !== candidate) return;
            binding = candidate ?? binding;
          }
          if (!binding) return;
          const {installationId, incarnationId, grantId} = binding.source.authorizationProof;
          return {installationId, incarnationId, grantId,
            reference: {kind:'edit-text', target:binding.target, argsDigest:hashValue([target, old_text, new_text])}};
        }
        for (const piece of contributions) {
          const bound = pack.source.inspectContribution(piece)?.toolBindings.get(call.publicToolName)?.authorizationProof;
          if (bound) return {installationId:bound.installationId,incarnationId:bound.incarnationId,grantId:bound.grantId};
        }
      },
      captureAttention: signal => readRunAttention(pack,signal),
      verifyAttentionCoverage: args => attemptAttentionCoverage(pack,args),
      onHandoff:() => { wake(); return handoffBridge(); },
      onRunFailure:result => {
        if (!current(pack) || stopped) return;
        if (result.issue?.code === 'RELEASE_UNVERIFIED' || result.issue?.code === 'WORKER_CAPACITY_EXCEEDED') return;
        if (pack.selection || result.issue?.code==='HOST_MODEL_SWITCH_PENDING') {
          if (pack.selection && !pack.selectionBlocked) blockSelection(pack,tHost('scheduler.cannotContinueRequest'));
          setImmediate(()=>closePack(pack).catch(()=>{}));
          return;
        }
        const gate = store.getProviderRetry?.(agent.agentId);
        if (gate && gate.runId === result.runId && gate.permitId === result.permitId) {
          faults.delete(agent.agentId);
          invalidate(agent.tenantId);wake();
        } else if (store.getProviderRetry && providerRefusalPolicy(result.issue?.httpStatus)) {
          // Unconfirmed or mixed H evidence cannot identify the status of every original attempt.
          markFailure(agent,{code:'HOST_MODEL_ATTEMPT_UNCONFIRMED'});
        } else markFailure(agent,result.issue ?? {code:'MODEL_RUN_INCOMPLETE'});
        if (result.kind === 'cleanup-incomplete') setImmediate(() => closePack(pack).catch(() => {}));
      }});
    check(pack);
    pack.driver.start();
  }
  function dispatch(pack) {
    if (pack.triggering || pack.sealed || stopped || !pack.driver || working(pack.work) || !pack.parked && pendingWork(pack.work)) return;
    pack.parked = false;
    pack.triggering = true;
    Promise.resolve().then(() => { if (current(pack)) return pack.driver.trigger(); })
      .catch(err => {if (pack.validation) closePack(pack).catch(()=>{});else if (current(pack)) markFailure(pack.agent,err,pack.target);})
      .finally(() => {pack.triggering = false; wake();});
  }
  function seal(pack) {
    if (pack.sealed) return;
    pack.sealed = true;
    pack.abort.abort(cancelled());
    const item = queue.get(pack.agent.agentId);
    if (item?.pack === pack) item.finish();
  }
  async function closeDesktop(pack, remainingMs, forceTerminate = false) {
    if (!pack.desktop) return;
    const desktop = pack.desktop;
    let emergency = forceTerminate || !!journalBlock;
    try { store.health(); } catch { emergency = true; }
    const budget = Math.max(1, remainingMs());
    let graceTimer;
    let settled = false;
    const upgrade = () => {
      if (settled) return;
      clearTimeout(graceTimer);
      try { desktop.beginClose({ terminateOnly: true }); } catch {}
    };
    const handle = desktop.beginClose(emergency ? { terminateOnly: true } : undefined);
    pack.upgradeClose = upgrade;
    if (!emergency) {
      const grace = Math.min(closeGraceMs, Math.max(1, Math.floor(budget / 2)));
      graceTimer = setTimeout(upgrade, grace);
      graceTimer.unref?.();
    }
    try {
      const result = await handle.waitForResourcesReleased({ timeoutMs: budget });
      store.recordDesktopCloseReport({activationId:pack.activationId,agentId:pack.agent.agentId,report:result.report});
      if (result.status !== 'released' || result.report.resourcesReleased !== true) throw drainError();
    } finally {
      settled = true;
      clearTimeout(graceTimer);
      if (pack.upgradeClose === upgrade) pack.upgradeClose = undefined;
    }
  }
  function retryProvedClose(pack) {
    if (pack.closeRetryAt === null && pack.missingReleaseProofs?.size === 0) {
      // The exact original resources that kept this close fenced now have durable proof.
      // Recheck the Desktop and Driver once, including their outstanding invocations.
      pack.missingReleaseProofs = undefined;
      pack.closeRetryAt = Date.now();
    }
  }
  function closePack(pack, options = {}) {
    clearTimeout(pack.validationDeadline);
    seal(pack);
    if (pack.closing) {
      if (options.forceTerminate) pack.upgradeClose?.();
      return pack.closing;
    }
    // No Driver has claimed this startup permit. Every remaining startup callback
    // observes the seal, while its physical Worker reservation remains independently fenced.
    if (!pack.driver && pack.initialPermit) {pack.initialPermit.release();pack.initialPermit = undefined;}
    pack.closeFault = undefined;
    pack.missingReleaseProofs = undefined;
    const deadlineAt = Date.now() + effectiveCloseDrainMs;
    const remainingMs = () => Math.max(1, deadlineAt - Date.now());
    const close = async () => {
      // Seal and initiate both sides before awaiting either: an in-flight Tool can need
      // its original Desktop to terminate before the Driver can deliver its last fact.
      const drain = pack.driver ? pack.driver.closeAndDrain({timeoutMs:remainingMs()}) : Promise.resolve();
      const closingDesktop = pack.desktop;
      const desktop = closeDesktop(pack, remainingMs, options.forceTerminate === true);
      const setup = Promise.allSettled([pack.setup,pack.preparation]);
      const [driverResult,desktopResult,setupResult] = await Promise.allSettled([drain,desktop,deadline(setup,remainingMs())]);
      if (setupResult.status !== 'fulfilled') throw drainError();
      // A createDesktop call already in progress may have returned after the first close check.
      if (!closingDesktop && pack.desktop && desktopResult.status === 'fulfilled') await closeDesktop(pack, remainingMs, options.forceTerminate === true);
      if (driverResult.status === 'rejected' || (pack.driver && (driverResult.value?.status !== 'quiescent' || !driverResult.value.sealed))) throw drainError();
      try {
        if (pack.source) await deadline(Promise.resolve().then(() => pack.source.dispose()), remainingMs());
      } finally {
        // A sealed and quiescent Driver cannot consume this permit, even if its original Worker remains fenced.
        pack.permit?.release();
      }
      if (desktopResult.status === 'rejected') throw desktopResult.reason;
      runtimeJournal?.flushBufferedReleases();
      const missing = [...pack.resourceIds].filter(id => store.getResource(id)?.status !== 'released');
      if (missing.length) {
        pack.missingReleaseProofs = new Set(missing);
        throw drainError();
      }
      pack.pendingOpens?.clear();
      pack.restarting = false;
      if (pack.desktop && desktops.get(pack.desktop.id) === pack) desktops.delete(pack.desktop.id);
      if (packs.get(pack.agent.agentId) === pack) packs.delete(pack.agent.agentId);
      if (pendingEntitlementTenants.has(pack.agent.tenantId)) {
        void convergePendingEntitlements(pack.agent.tenantId).catch(() => {});
      }
      invalidate(pack.agent.tenantId);
      wake();
    };
    pack.closing = Promise.resolve().then(close).catch(err => {
      pack.closeFault = validCode(err);
      pack.closeAttempts = (pack.closeAttempts ?? 0) + 1;
      pack.closeRetryAt = pack.closeAttempts < 3 ? Date.now() + 2000 * 2 ** (pack.closeAttempts - 1) : null;
      retryProvedClose(pack);
      pack.closing = undefined;
      invalidate(pack.agent.tenantId);
      throw err;
    });
    return pack.closing;
  }
  function grantStamp(inst) { return inst.incarnationId + '/' + inst.grantId + '/' + (inst.grantStatus === 'active' ? 'active' : 'revoked'); }
  function syncGrant(agent,inst,employee) {
    if (!needsGrantSync(inst)) return Promise.resolve();
    const key = grantKey(inst), stamp = grantStamp(inst);
    if (grantSync.has(key)) return grantSync.get(key).then(() => {
      const latest = store.getInstallation(agent.agentId,inst.installationId);
      return latest && syncGrant(store.getAgent(agent.agentId),latest,employee);
    });
    const work = Promise.resolve().then(() => definition(inst).syncGrant({agent,installation:inst,employee}))
      .then(() => appliedGrants.set(key,{stamp})).catch(err => {
        appliedGrants.set(key,{failed:stamp,retryAt:Date.now()+2000});throw err;
      }).finally(() => {grantSync.delete(key);wake();});
    grantSync.set(key,work);
    return work;
  }
  function trimExcessIdleWorkers(excludeAgentId) {
    if (workerCount() <= maxWorkers) return;
    let remaining = projectedWorkerCount() - maxWorkers;
    if (remaining <= 0) return;
    const candidates = [...packs.values()].filter(p =>
      p.agent.agentId !== excludeAgentId &&
      !p.activating && !p.sealed && !p.closing && !p.triggering && !p.permit && p.driver &&
      !pendingWork(p.work)
    ).sort((a, b) => a.lastActive - b.lastActive);
    for (const candidate of candidates) {
      if (remaining <= 0) break;
      const held = occupiedWorkers(candidate);
      closePack(candidate).catch(() => {});
      remaining -= Math.max(1, held);
    }
  }
  function evictForCold() {
    trimExcessIdleWorkers();
    const now = Date.now();
    const coldWaiting = [];
    for (const [id, item] of queue) {
      if (item.pack || item.validationId) continue;
      if (packs.has(id) || scopedChanges.has(id)) continue;
      const agent = store.getAgent(id);
      if (!runnable(agent) || backoff(agent) || hasPendingRestriction(agent)) continue;
      const deferred = deferredActivationIds.get(id);
      if (deferred && deferred.retryAt > now) continue;
      const plan = planFor(agent);
      if (!plan?.target) continue;
      if (plan.target.installationId === 'office' && hasInFlightForwardRelease(id)) continue;
      coldWaiting.push({ id, item });
    }
    if (!coldWaiting.length) return;
    const coldDemand = Math.min(coldWaiting.length, maxWorkers);
    let remaining = projectedWorkerCount() + coldDemand - maxWorkers;
    if (remaining <= 0) return;
    const first = coldWaiting[0];
    const position = new Map([...queue.keys()].map((id,index) => [id,index]));
    const candidates = [...packs.values()].filter(p => {
      if (p.activating || p.sealed || p.closing || p.triggering || p.permit || !p.driver) return false;
      if (!pendingWork(p.work)) return !demand(p.agent.agentId) || backoff(p.agent);
      // The oldest cold Agent precedes this hot Agent's next, durably requested Run.
      return p.work.waitingAdmission && !p.work.preparing && !p.work.runInFlight && !p.work.settling &&
        position.get(first.id) < position.get(p.agent.agentId) && demand(p.agent.agentId);
    }).sort((a,b) => a.lastActive-b.lastActive);
    for (const candidate of candidates) {
      if (remaining <= 0) break;
      const held = occupiedWorkers(candidate);
      closePack(candidate).catch(() => {});
      remaining -= Math.max(1, held);
    }
  }
  async function reconcileTenantEntitlements(tenantId, employeeIds) {
    if (!office || typeof store.reconcileAgentApps !== 'function') return [];
    let entries = [];
    if (Array.isArray(employeeIds) && employeeIds.length > 0 && typeof office.readEmployeeEffectiveApps === 'function') {
      entries = await Promise.all(employeeIds.map(id => office.readEmployeeEffectiveApps(tenantId, id)));
    } else if (typeof office.listTenantEffectiveApps === 'function') {
      entries = await office.listTenantEffectiveApps(tenantId);
    } else {
      return [];
    }
    const results = [];
    let anyChanged = false;
    let stillNeedsClose = false;
    for (const entry of entries) {
      if (entry.employeeId && entry.agentId) employeeIdByAgent.set(entry.agentId, entry.employeeId);
      const agent = store.getAgent(entry.agentId);
      if (!agent || agent.tenantId !== tenantId) continue;
      const res = store.reconcileAgentApps({
        tenantId,
        agentId: agent.agentId,
        entitledAppIds: entry.entitledAppIds,
        retainedForReReviewAppIds: entry.retainedForReReviewAppIds,
        availableAppIds: managedAppIds,
      });
      if (res.needsClose) stillNeedsClose = true;
      if (res.changed) anyChanged = true;
      results.push(res);
    }
    if (stillNeedsClose) pendingEntitlementTenants.add(tenantId);
    if (anyChanged) {
      invalidate(tenantId);
      wake();
    }
    return results;
  }
  async function convergePendingEntitlements(tenantId) {
    await bridge('reconcile-entitlements/' + tenantId, async () => {
      if (!pendingEntitlementTenants.delete(tenantId)) return;
      try {
        await reconcileTenantEntitlements(tenantId);
      } catch (error) {
        pendingEntitlementTenants.add(tenantId);
        throw error;
      }
    });
  }
  async function onPrivilegeNarrowingSettled(event) {
    if (event?.ok) {
      await reconcileTenantEntitlements(event.tenantId, event.employeeId ? [event.employeeId] : undefined);
    } else {
      wake();
    }
  }
  async function onEntitlementChanged(event) {
    const tenantId = event?.tenantId;
    if (!tenantId) return;
    try {
      await reconcileTenantEntitlements(tenantId);
    } catch {
      pendingEntitlementTenants.add(tenantId);
    }
  }

  async function pump() {
    retryRuntime();
    // Each App forwards its own durable receipts independently of global admission.
    releaseBridge().catch(() => {});
    handoffBridge().catch(() => {});
    for (const tenantId of pendingEntitlementTenants) convergePendingEntitlements(tenantId).catch(() => {});
    for (const app of definitions.values()) if (app.listOutbox) bridge('outbox/'+app.appDefinitionId,() => acceptOutbox(app)).catch(() => {});
    if (stopped) return;
    for (const agent of store.listAgents()) {
      const id = agent.agentId;
      // Provision even idle employees. A damaged Skill directory must not stop unrelated work.
      try { skills?.provision?.(agent); }
      catch { /* A later pass retries. Personal reads still require a verified binding. */ }
      if (scopedChanges.has(id)) continue;
      const restricted = hasPendingRestriction(agent);
      const pack = packs.get(id), installs = installed(id);
      for (const inst of installs) {
        const key = grantKey(inst);
        if (needsGrantSync(inst) && !grantSync.has(key) && !(appliedGrants.get(key)?.retryAt > Date.now()))
          syncGrant(agent,inst).catch(() => {});
      }
      if (pack) {
        if (pack.closing) continue;
        if (pack.sealed) {
          if (pack.closeRetryAt && pack.closeRetryAt <= Date.now()) closePack(pack).catch(() => {});
          continue;
        }
        if (!current(pack)) { closePack(pack).catch(() => {}); continue; }
        if (restricted || pack.validation||pack.activating||pack.triggering) continue;
      }
      if (restricted) {
        if (queue.has(id) && !queue.get(id)?.pack) queue.delete(id);
        continue;
      }
      const validation=!pack&&!journalBlock&&agent.paused&&!freeModelsOnly&&store.getModelValidation?.(id);
      if (validation&&!validation.claimed) {
        if (!queue.has(id)) queue.set(id,{agentId:id,validationId:validation.id});
        continue;
      }
      const plan = !journalBlock && runnable(agent) && !backoff(agent) && planFor(agent,pack,installs);
      const eligible = !!plan;
      if (pack && plan && !samePlan(plan,pack) && !working(pack.work) && !pack.permit) {
        closePack(pack).catch(() => {});continue;
      }
      if (!pack) {
        if (eligible && !queue.has(id)) queue.set(id,{agentId:id});
        if (!eligible && !queue.get(id)?.pack) queue.delete(id);
        continue;
      }
      if (eligible && (!pendingWork(pack.work) || pack.parked && !working(pack.work))) dispatch(pack);
      else if (!working(pack.work) && (!pendingWork(pack.work) || backoff(agent)) &&
          !pack.permit && Date.now() - pack.lastActive >= idleTimeoutMs) closePack(pack).catch(() => {});
    }
    evictForCold();
    grantQueued();
  }
  function activity(employee) {
    if (employee?.employeeId && employee?.agentId) employeeIdByAgent.set(employee.agentId, employee.employeeId);
    const agent = store.getAgent(employee.agentId), pack = packs.get(employee.agentId), work = pack?.work;
    const plan = agent && planFor(agent,pack);
    const pending = agent?.pendingAttentionCount ?? 0;
    let fault = agent && (faultFor(agent) ?? (!plan && installed(agent.agentId).map(inst => faultFor(agent,inst)).find(Boolean)));
    let memberBlocked = false;
    if (!fault && pending) {
      const blocked = store.listPendingAttention(employee.agentId,256).filter(a => a.blockedReason === 'context_blocked');
      if (blocked.length) {
        const interruptions = store.transportInterruptions?.(employee.agentId) ?? [];
        const historical = new Set(interruptions.filter(x => x.historical).map(x => x.attentionId));
        memberBlocked = blocked.some(a => !historical.has(a.attentionId));
        if (interruptions.some(x => x.retryable)) {
          fault = {reason:'provider_auth_or_config_error',code:'E_TRANSPORT_UNCERTAIN'};
        }
      }
    }
    const restricted = hasPendingRestriction(agent);
    const hostStatus = !agent ? {primary:'OfflineUnknown'} : !pack ? {primary:'Dormant'} : pack.closeFault ? {primary:'ResourceBlocked'} :
      pack.sealed ? {primary:'Closing'} : pack.activating ? {primary:'Activating'} :
      {primary:'Resident',substate:work?.waitingAdmission ? 'WaitingPermit' : working(work) ? 'Running' : 'HotIdle'};
    const missingPublisher = pending && store.listEligibleAttention(employee.agentId,256).some(member =>
      !definition(store.getInstallation(employee.agentId,member.installationId))?.readPublication) && !plan;
    const blockingReason = !agent ? 'offline_unknown' : agent.paused ? 'admin_paused' : agent.recoveryBlocked || journalBlock ? 'recovery_blocked' :
      agent.revocationConverging || restricted ? 'revocation_converging' : pack?.closeFault ? 'resource_blocked' : fault?.reason ??
      (missingPublisher ? 'app_unavailable_retrying' : memberBlocked ? 'context_blocked' : work?.waitingAdmission ? 'waiting_permit' : !pack && pending && workerCount() >= maxWorkers ?
        'waiting_worker_capacity' : !pack && pending && permits.size >= maxConcurrentRuns ? 'waiting_permit' : 'none');
    const queuedForWork = !!plan && (!pack || pack.sealed || pack.activating || work?.waitingAdmission);
    const pendingRecoveryCount = agent && store.listRecoveryItems?.(agent.agentId, 100)?.length;
    const compatRole = employee.isCompanyHead ? 'chief' : (employee.roleKindCode ?? employee.roleKindName ?? employee.role ?? null);
    return {employeeId:employee.employeeId,agentId:employee.agentId,displayName:employee.name,role:compatRole,
      employmentStatus:employee.active?'active':'inactive',hostStatus,blockingReason,blockingDetail:agent?.recoveryBlockReason ?? journalBlock ?? pack?.closeFault ?? fault?.code ?? (missingPublisher ? 'HOST_ATTENTION_PUBLISHER_UNAVAILABLE' : null) ?? agent?.pauseReason ?? null,
      blockingSince:fault?.since ?? null,nextRetryAt:fault?.retryAt ? new Date(fault.retryAt).toISOString() : null,
      ...(queuedForWork && {queuedForWork:true}),
      ...(pendingRecoveryCount !== undefined && {pendingRecoveryCount}),
      pendingAttentionCount:pending,associatedTasks:[],asOf:new Date().toISOString()};
  }
  function clearTransientFaults(agentId) {
    clearDeferredActivation(agentId);
    faults.delete(agentId);
    const prefix = JSON.stringify([agentId, '']).slice(0, -3);
    for (const key of appFaults.keys()) {
      if (key.startsWith(prefix)) appFaults.delete(key);
    }
  }
  return {wake,activity,hasLivePack: agentId => packs.has(agentId),
    isRestarting: agentId => { const p = packs.get(agentId); return Boolean(p?.restarting && p.sealed && !p.closeFault); },
    isScopedChangeActive: agentId => scopedChanges.has(agentId),
    modelCutoverQuiescent,withQuiescentAgent,supportsIsolatedModelValidation:!freeModelsOnly,
    isChangingPosition: agentId => scopedChanges.has(agentId) || hasPendingRestriction(store.getAgent(agentId)),
    updateRuntimeSettings(next) {
      const prevMaxWorkers = maxWorkers;
      if (next.maxConcurrentRuns !== undefined) maxConcurrentRuns = next.maxConcurrentRuns;
      if (next.maxWorkers !== undefined) maxWorkers = next.maxWorkers;
      if (next.idleTimeoutMs !== undefined) idleTimeoutMs = next.idleTimeoutMs;
      if (next.maxWorkers !== undefined && next.maxWorkers > prevMaxWorkers) {
        for (const [agentId] of deferredActivationIds) {
          clearDeferredBackoff(agentId, 'WORKER_CAPACITY_EXCEEDED');
        }
      }
      trimExcessIdleWorkers();
      wake();
    },
    applyControl(employee, action) {
      const pack = packs.get(employee.agentId);
      const tenantId = employee.tenantId ?? store.getAgent(employee.agentId)?.tenantId;
      if (['resume', 'restart'].includes(action.action)) clearTransientFaults(employee.agentId);
      if (action.action === 'pause' && pack) {
        pack.restarting = false;
        const alreadyClosing = Boolean(pack.closing);
        seal(pack);
        closePack(pack, alreadyClosing ? { forceTerminate: true } : undefined).catch(() => {}).finally(() => {
          if (tenantId) invalidate(tenantId);
          wake();
        });
      } else if (action.action === 'restart' && pack) {
        pack.restarting = true;
        pack.closeAttempts = 0;
        const alreadyClosing = Boolean(pack.closing);
        seal(pack);
        closePack(pack, alreadyClosing ? { forceTerminate: true } : undefined).catch(() => {}).finally(() => {
          if (tenantId) invalidate(tenantId);
          wake();
        });
      } else if (action.action === 'resume' && pack && (!current(pack) || pack.closeFault || pack.sealed)) {
        pack.restarting = true;
        pack.closeAttempts = 0;
        retryRuntime(true);
        seal(pack);
        closePack(pack).catch(() => {}).finally(() => {
          if (tenantId) invalidate(tenantId);
          wake();
        });
      }
      wake();
    },
    reconcileTenantEntitlements,onPrivilegeNarrowingSettled,onEntitlementChanged,
    ...(supportsSwitch && {
      modelSwitchState:agent=>store.modelSwitchState(agent.tenantId,agent.agentId),
      requestModelSwitch(agent,input) {
        const receipt=store.stageModelSwitch({...input,tenantId:agent.tenantId,agentId:agent.agentId},
          (source,target)=>switchProof(vault,source,target).proofDigest);
        wake();
        return receipt;
      }
    }),
    async start() {
      if (stopped || pulse) return;
      const tenantIds = [...new Set(store.listAgents().map(agent => agent.tenantId).filter(Boolean))];
      for (const tenantId of tenantIds) {
        try {
          await reconcileTenantEntitlements(tenantId);
        } catch (err) {
          if (err?.code !== 'NOT_FOUND') throw err;
        }
      }
      pulse = setInterval(wake,1000);
      pulse.unref();
      wake();
    },
    capacity:() => {
      const activeWorkers = workerCount();
      return {maxConcurrentRuns,activeRuns:permits.size,queuedRuns:queue.size,maxWorkers,
        activeWorkers,
        hotIdleWorkers:[...packs.values()].filter(p => p.driver && !p.sealed && !pendingWork(p.work)).reduce((n,p) => n+(p.desktop?.listApps().filter(a => a.status === 'running').length??0),0),
        overCapacity:activeWorkers > maxWorkers};
    },
    lastCloseReport(agentId) {
      let report = store.getLastDesktopCloseReport(agentId);
      let installationId;
      if (!report) {
        const row = store.listResources(agentId).filter(r => r.lastCloseReport).at(-1);
        if (!row) return null;
        installationId = row.installationId;
        report = {...row.lastCloseReport,closedAt:row.lastCloseReport.closedAt ?? new Date(row.createdAtMs).toISOString()};
      }
      return {resourcesReleased:report.resourcesReleased,unresolvedInvocationCount:report.unresolvedInvocations?.length ?? 0,
        failureCount:report.failures?.length ?? 0,closedAt:report.closedAt,
        ...(installationId ? {scope:'app',installationId} : {scope:'desktop'})};
    },
    async control(employee,action) {
      const pack = packs.get(employee.agentId);
      if (['retry_close','clear_recovery_blocker','restart_close'].includes(action.action) ||
          (action.action === 'resume' && pack?.sealed)) retryRuntime(true);
      if (['resume','restart_close','restart'].includes(action.action)) {
        clearTransientFaults(employee.agentId);
      }
      const agent = store.getAgent(employee.agentId);
      const shouldClose = pack && (!current(pack) || action.action === 'retry_close' || action.action === 'restart_close');
      const close = shouldClose ? closePack(pack) : Promise.resolve();
      const inst = action.installationId && store.getInstallation(agent.agentId,action.installationId);
      const grant = inst && ['revoke_app_grant','restore_app_grant'].includes(action.action) ? syncGrant(agent,inst,employee) : Promise.resolve();
      try {
        await Promise.all([close,grant]);
        if (action.action === 'restart_close') {
          if (packs.has(employee.agentId) || store.listResources(employee.agentId).some(r => r.status !== 'released')) {
            throw drainError();
          }
        }
      } finally {wake();}
    },
    async close() {
      stopped = true;
      clearInterval(pulse);
      for (const entry of deferredActivationIds.values()) clearTimeout(entry.timer);
      deferredActivationIds.clear();
      retryRuntime(true);
      for (const item of queue.values()) item.finish?.();
      queue.clear();
      const results = await Promise.allSettled([...packs.values()].map(closePack));
      await pumping;
      if (kernel) {
        let emergency = !!journalBlock;
        try {store.health();} catch {emergency = true;}
        const result = await kernel.beginClose(emergency ? {terminateOnly:true} : undefined).waitForResourcesReleased({timeoutMs:drainTimeoutMs});
        if (result.status !== 'released' || !result.report.resourcesReleased) throw drainError();
        retryRuntime(true);
        if (journalBlock) throw blocked(journalBlock,'The original Runtime execution journal remains unresolved.');
      }
      await deadline(Promise.all([releaseBridge(),handoffBridge(),...grantSync.values(),...bridges.values()]),drainTimeoutMs);
      const failed = results.find(r => r.status === 'rejected');
      if (failed) throw failed.reason;
    },
  };
}
