import { hashValue } from '../storage/files.mjs';

function issue(error) {
  const code = /^[A-Z][A-Z0-9_]{0,80}$/.test(error?.code) ? error.code : 'HOST_EXECUTION_UNCONFIRMED';
  return { code, message: 'The Host could not confirm the original execution binding.' };
}

function required(value) {
  if (!value) throw Object.assign(new Error('Original Host binding unavailable.'), { code: 'HOST_BINDING_UNAVAILABLE' });
  return value;
}

function targetFor(input) {
  if (input.entry === 'worker' || input.entry === 'app-lifecycle-tool' && input.kind === 'close_app') return input.target;
  if (input.entry === 'app-lifecycle-tool') return input;
  return input.target?.app;
}

function factStatus(fact) {
  switch (fact.kind) {
    case 'rejected-before-dispatch': return 'rejected_not_dispatched';
    case 'pending': return 'accepted';
    case 'result-unavailable': return 'unknown';
    case 'terminal':
      if (fact.result?.status === 'rejected') return 'rejected_after_admission';
      if (fact.result?.status === 'unknown') return 'unknown';
      if (fact.result?.status === 'completed' && typeof fact.result.result?.success === 'boolean')
        return fact.result.result.success ? 'succeeded' : 'failed';
  }
  throw Object.assign(new Error('Missing original Runtime outcome.'), { code: 'HOST_EXECUTION_UNCONFIRMED' });
}

export function bindRuntimeJournal({ store, byDesktop, allowAdmission, released, onUnconfirmed, unpersistedReleases, reserveDynamicOpen, releaseDynamicOpen, onBackendStartNotDispatched }) {
  // Pending facts may be retried after a Desktop is released. The durable original
  // instance identity is used on cache misses, including after a newer registration.
  const resources = new Map();
  const dynamicOpens = new Map();
  const rejectedStarts = new Map();
  const notDispatchedInstances = new Set();
  function slot(identity) {
    const pack = required(byDesktop(identity.desktopId));
    const inst = required(pack.installations.get(identity.installationId));
    required(inst.registrationId === identity.registrationId);
    return { pack, inst };
  }
  function resource(target) {
    const row = required(resources.get(target.instanceId) || store.findRuntimeResource(target));
    required(['desktopId','installationId','registrationId','appId','instanceId'].every(key => row[key] === target[key]));
    return row;
  }
  function authorized(pack, inst) {
    const active = required(store.getInstallation(pack.agent.agentId, inst.installationId));
    required(pack.permit?.isCurrent() && !pack.sealed && active.enabled && active.grantStatus === 'active' &&
      active.grantId === inst.grantId && active.incarnationId === inst.incarnationId);
    return active;
  }
  function requireAdmission(pack) {
    if (allowAdmission?.(pack) === false) {
      throw Object.assign(new Error('The current Office restriction has not been verified.'), { code: 'HOST_RESTRICTION_PENDING' });
    }
  }
  function flushBufferedReleases(filter) {
    if (!unpersistedReleases?.size) return;
    for (const [instanceId, entry] of [...unpersistedReleases]) {
      const { proof, row } = entry;
      if (filter) {
        const matches = (filter.incarnationId && row.incarnationId === filter.incarnationId) ||
          (row.agentId === filter.agentId && row.installationId === filter.installationId);
        if (!matches) continue;
      }
      try {
        store.recordResourceClose({
          resourceRunId: row.resourceRunId,
          runtimeInstanceId: proof.instanceId,
          report: { scope: 'app', appId: proof.appId, instanceId: proof.instanceId, resourcesReleased: true, closedAt: new Date().toISOString() },
        });
        unpersistedReleases.delete(instanceId);
        resources.delete(instanceId);
        released?.(row);
      } catch {
        /* Retain raw proof until the next retry pass succeeds. */
      }
    }
  }
  return {
    flushBufferedReleases,
    armDispatch(input) {
      try {
        const pack = required(byDesktop(input.desktopId));
        required(pack.permit?.isCurrent() && !pack.sealed);
        requireAdmission(pack);
        const op = required(store.getOperation(input.operation.operationId));
        const request = required(store.getModelRequest(op.requestId));
        required(op.agentId === pack.agent.agentId && request.permitId === pack.permit.permitId && request.runId === pack.currentRun?.runId);
        const target = targetFor(input);
        if (op.publicToolName === 'system-edit_text') {
          required(op.incarnationId && input.entry === 'worker' && input.source.kind === 'editText' &&
            op.reference?.kind === 'edit-text' && input.nativeEditTextInput);
          const expected = op.reference.target;
          const actual = {...input.target, viewId:input.source.receiver.viewId,
            viewInstanceId:input.source.receiver.viewInstanceId, editableId:input.source.editableId};
          required(expected && Object.entries(actual).every(([key, value]) => expected[key] === value));
          const {target: address, old_text, new_text} = input.nativeEditTextInput;
          required(hashValue([address, old_text, new_text]) === op.reference.argsDigest);
        }
        let targetBinding;
        if (target) {
          const { inst } = slot({ ...target, desktopId: input.desktopId });
          const active = authorized(pack, inst);
          required(active.toolsEnabled);
          targetBinding = { installationId:active.installationId, incarnationId:active.incarnationId, grantId:active.grantId };
          if (op.installationId) required(Object.entries(targetBinding).every(([key,value]) => op[key] === value));
          if (target.instanceId) resource({ ...target, desktopId: input.desktopId });
          if (input.entry === 'app-lifecycle-tool' && input.kind === 'open_app' && inst.preparedLaunch) {
            const launch = required(pack.launches.get(target.installationId));
            required(launch.registrationId === target.registrationId && !launch.released);
          }
          if (input.entry === 'app-lifecycle-tool' && input.kind === 'open_app') {
            const existingApp = pack.desktop?.listApps().find(a => a.installationId === target.installationId);
            if (!existingApp || existingApp.status === 'registered') {
              flushBufferedReleases({ agentId: pack.agent.agentId, installationId: target.installationId, incarnationId: active.incarnationId });
              const hasBufferedRelease = [...(unpersistedReleases?.values() ?? [])].some(({ row }) =>
                (active.incarnationId && row.incarnationId === active.incarnationId) ||
                (row.agentId === pack.agent.agentId && row.installationId === target.installationId));
              const hasUnreleasedDynamic = !inst.preparedLaunch && Boolean(
                active.incarnationId && (
                  typeof store.hasUnreleasedResource === 'function'
                    ? store.hasUnreleasedResource(active.incarnationId)
                    : store.listResources?.(pack.agent.agentId)?.some(r =>
                        r.incarnationId === active.incarnationId && r.status !== 'released')
                ));
              if (hasBufferedRelease || hasUnreleasedDynamic) {
                return {
                  status: 'rejected',
                  issue: { code: 'APP_RELEASE_PENDING', message: 'Previous application instance release is still pending.' },
                };
              }
              if (reserveDynamicOpen) {
                if (!reserveDynamicOpen(pack, target.installationId)) {
                  return { status: 'rejected', issue: { code: 'WORKER_CAPACITY_EXCEEDED', message: 'Worker capacity reached.' } };
                }
                dynamicOpens.set(op.operationId, { pack, installationId: target.installationId });
              }
            }
          }
        } else required(!op.installationId);
        const workerDispatch = input.entry === 'worker' ? {target:input.target,backendRequestId:input.backendRequestId,
          turnId:input.turnId,invocationId:input.invocationId} : undefined;
        try {
          store.armOperation({ operationId: op.operationId, matchingCapture: input.matching, targetBinding, workerDispatch });
        } catch (err) {
          const reservedOpen = dynamicOpens.get(op.operationId);
          if (reservedOpen) {
            dynamicOpens.delete(op.operationId);
            releaseDynamicOpen?.(reservedOpen.pack, reservedOpen.installationId);
          }
          throw err;
        }
        return { status: 'armed', authorizationRef: op.operationId };
      } catch (error) { return { status: 'rejected', issue: issue(error) }; }
    },
    armLifecyclePhase(input) {
      try {
        const { target, phase } = input;
        let original;
        let packRef;
        let reservedRef;
        if (phase === 'backend_start') {
          const { pack, inst } = slot(target);
          packRef = pack;
          let reserved;
          if (inst.preparedLaunch) {
            const launch = required(pack.launches.get(inst.installationId));
            required(launch.openEntered && !launch.released && launch.registrationId === target.registrationId &&
              (!launch.instanceId || launch.instanceId === target.instanceId));
            reserved = launch.resource;
            launch.instanceId = target.instanceId;
            reservedRef = reserved;
            original = { ...reserved, ...target };
          }
          try {
            requireAdmission(pack);
            authorized(pack, inst);
            if (!reserved) {
              reserved = store.beginResource({ agentId: pack.agent.agentId, installationId: inst.installationId,
                incarnationId: inst.incarnationId, grantId: inst.grantId, ownership: 'in_process_worker' });
              reservedRef = reserved;
              original = { ...reserved, ...target };
            }
          } catch (err) {
            if (!reservedRef && !inst.preparedLaunch && typeof store.reserveRejectedStart === 'function') {
              try {
                reservedRef = store.reserveRejectedStart({ agentId: pack.agent.agentId, installationId: inst.installationId,
                  incarnationId: inst.incarnationId, grantId: inst.grantId, ownership: 'in_process_worker' });
              } catch {}
            }
            if (reservedRef) {
              rejectedStarts.set(target.instanceId, { ...reservedRef, ...target, dynamic: !inst.preparedLaunch });
              onBackendStartNotDispatched?.(reservedRef.resourceRunId, pack, target.installationId);
            }
            throw err;
          }
        } else original = resource(target);
        if (phase === 'initialize' || phase === 'open') {
          const { pack, inst } = slot(target);
          requireAdmission(pack);
          authorized(pack, inst);
        }
        let arm;
        try {
          arm = store.armLifecyclePhase({ resourceRunId: original.resourceRunId, runtimeInstanceId: target.instanceId,
            phase, target, backendRequestId: input.backendRequestId, operationId: input.operation?.operationId });
        } catch (err) {
          if (phase === 'backend_start' && reservedRef) {
            const { inst } = slot(target);
            rejectedStarts.set(target.instanceId, { ...reservedRef, ...target, dynamic: !inst.preparedLaunch });
            onBackendStartNotDispatched?.(reservedRef.resourceRunId, packRef, target.installationId);
          }
          throw err;
        }
        if (phase === 'backend_start') {
          rejectedStarts.delete(target.instanceId);
          resources.set(target.instanceId, original);
          packRef.resourceIds.add(original.resourceRunId);
          releaseDynamicOpen?.(packRef, target.installationId);
        }
        return { status: 'armed', authorizationRef: arm.authorizationRef };
      } catch (error) { return { status: 'rejected', issue: issue(error) }; }
    },
    recordExecutionFact(fact) {
      try {
        let committed;
        if ('phase' in fact) {
          const isNotDispatchedStart = fact.phase.phase === 'backend_start' && fact.status === 'not-dispatched';
          const pendingReject = isNotDispatchedStart ? rejectedStarts.get(fact.phase.target.instanceId) : undefined;
          let row;
          if (pendingReject) {
            required(['desktopId','installationId','registrationId','appId','instanceId'].every(key => pendingReject[key] === fact.phase.target[key]));
            row = pendingReject;
          } else {
            row = resource(fact.phase.target);
          }
          committed = store.recordLifecycleFact({ resourceRunId: row.resourceRunId, eventId: fact.eventId, phase: fact.phase.phase,
            status: fact.status, backendRequestId: fact.phase.backendRequestId, issue: fact.issue });
          if (isNotDispatchedStart) {
            if (pendingReject?.dynamic) {
              store.cancelUnstartedResource(row.resourceRunId);
            }
            rejectedStarts.delete(fact.phase.target.instanceId);
            notDispatchedInstances.add(fact.phase.target.instanceId);
            unpersistedReleases?.delete(fact.phase.target.instanceId);
            onBackendStartNotDispatched?.(row.resourceRunId, byDesktop(fact.phase.target.desktopId), fact.phase.target.installationId);
          }
        } else {
          const status = factStatus(fact);
          const reservedOpen = dynamicOpens.get(fact.operation.operationId);
          if (reservedOpen && status !== 'accepted') {
            dynamicOpens.delete(fact.operation.operationId);
            releaseDynamicOpen?.(reservedOpen.pack, reservedOpen.installationId);
          }
          committed = store.recordOperationFact({ operationId: fact.operation.operationId, factId: fact.eventId, status,
            source: 'aotui_runtime', reference: fact.locator ?? null, result: fact.result ?? fact.issue ?? null,
            matchingCapture: fact.matching, attempted: fact.kind === 'rejected-before-dispatch' || fact.dispatch === 'attempted',
            runtimeTerminal:fact.kind==='terminal',conflictsWithEventId:fact.conflictsWithEventId });
          if (fact.conflictsWithEventId) onUnconfirmed?.({code:'EXECUTION_FACT_CONFLICT'});
        }
        return { status: 'committed', recordRef: committed.recordRef };
      } catch (error) {
        const failure=issue(error);
        onUnconfirmed?.(failure);
        return { status: 'unconfirmed', issue: failure };
      }
    },
    onAppResourcesReleased(proof) {
      required(proof.resourcesReleased === true);
      if (notDispatchedInstances.delete(proof.instanceId) || rejectedStarts.has(proof.instanceId)) {
        unpersistedReleases?.delete(proof.instanceId);
        return;
      }
      const cached = resources.get(proof.instanceId);
      const row = cached || store.findRuntimeResource(proof);
      if (!row) {
        unpersistedReleases?.delete(proof.instanceId);
        throw Object.assign(new Error('Original Host binding unavailable.'), { code: 'HOST_BINDING_UNAVAILABLE' });
      }
      required(['desktopId','installationId','registrationId','appId','instanceId'].every(key => row[key] === proof[key]));
      if (proof.instanceId) unpersistedReleases?.set(proof.instanceId, { proof, row });
      store.recordResourceClose({ resourceRunId: row.resourceRunId, runtimeInstanceId: proof.instanceId,
        report: { scope: 'app', appId: proof.appId, instanceId: proof.instanceId, resourcesReleased: true, closedAt: new Date().toISOString() } });
      unpersistedReleases?.delete(proof.instanceId);
      released(row);
      resources.delete(proof.instanceId);
    },
  };
}
