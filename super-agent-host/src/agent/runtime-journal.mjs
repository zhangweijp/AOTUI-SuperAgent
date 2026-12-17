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

export function bindRuntimeJournal({ store, byDesktop, allowAdmission, released, onUnconfirmed }) {
  // Pending facts may be retried after a Desktop is released. The durable original
  // instance identity is used on cache misses, including after a newer registration.
  const resources = new Map();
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
  return {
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
        } else required(!op.installationId);
        const workerDispatch = input.entry === 'worker' ? {target:input.target,backendRequestId:input.backendRequestId,
          turnId:input.turnId,invocationId:input.invocationId} : undefined;
        store.armOperation({ operationId: op.operationId, matchingCapture: input.matching, targetBinding, workerDispatch });
        return { status: 'armed', authorizationRef: op.operationId };
      } catch (error) { return { status: 'rejected', issue: issue(error) }; }
    },
    armLifecyclePhase(input) {
      try {
        const { target, phase } = input;
        let original;
        if (phase === 'backend_start') {
          const { pack, inst } = slot(target);
          requireAdmission(pack);
          authorized(pack, inst);
          let reserved;
          if (inst.preparedLaunch) {
            const launch = required(pack.launches.get(inst.installationId));
            required(launch.openEntered && !launch.released && launch.registrationId === target.registrationId &&
              (!launch.instanceId || launch.instanceId === target.instanceId));
            reserved = launch.resource;
            launch.instanceId = target.instanceId;
          } else {
            reserved = store.beginResource({ agentId: pack.agent.agentId, installationId: inst.installationId,
              incarnationId: inst.incarnationId, grantId: inst.grantId, ownership: 'in_process_worker' });
          }
          original = { ...reserved, ...target };
          resources.set(target.instanceId, original);
          pack.resourceIds.add(original.resourceRunId);
        } else original = resource(target);
        if (phase === 'initialize' || phase === 'open') {
          const { pack, inst } = slot(target);
          requireAdmission(pack);
          authorized(pack, inst);
        }
        const arm = store.armLifecyclePhase({ resourceRunId: original.resourceRunId, runtimeInstanceId: target.instanceId,
          phase, target, backendRequestId: input.backendRequestId, operationId: input.operation?.operationId });
        return { status: 'armed', authorizationRef: arm.authorizationRef };
      } catch (error) { return { status: 'rejected', issue: issue(error) }; }
    },
    recordExecutionFact(fact) {
      try {
        let committed;
        if ('phase' in fact) {
          const row = resource(fact.phase.target);
          committed = store.recordLifecycleFact({ resourceRunId: row.resourceRunId, eventId: fact.eventId, phase: fact.phase.phase,
            status: fact.status, backendRequestId: fact.phase.backendRequestId, issue: fact.issue });
        } else {
          committed = store.recordOperationFact({ operationId: fact.operation.operationId, factId: fact.eventId, status: factStatus(fact),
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
      const row = resource(proof);
      store.recordResourceClose({ resourceRunId: row.resourceRunId, runtimeInstanceId: proof.instanceId,
        report: { scope: 'app', appId: proof.appId, instanceId: proof.instanceId, resourcesReleased: true, closedAt: new Date().toISOString() } });
      released(row);
      resources.delete(proof.instanceId);
    },
  };
}
