import { randomUUID } from 'node:crypto';
import { hashValue } from './files.mjs';
import { currentGrant, ensureAgentBindingInTransaction, findInstallation, runnableAgent } from './registry.mjs';
import { conflict, forbidden, id, invalid, json, managementResult, string, unavailable, uniqueIds } from './validation.mjs';

export const staffingInstallationId = 'staffing';
const authorityScope = 'autonomous-staffing-authority';
const staffingScope = 'autonomous-staffing';
const dayMs = 24 * 60 * 60 * 1000;
const maxCreatesPerHostPerDay = 32;

function policyIn(db, agentId) {
  const row = db.prepare('SELECT result FROM managementOps WHERE scope=? AND operationKey=?').get(authorityScope, agentId);
  return row ? JSON.parse(row.result) : null;
}

function policyInput(policy) {
  if (policy === null) return null;
  if (!policy || !Number.isSafeInteger(policy.maxActive) || policy.maxActive < 1 ||
      !Number.isSafeInteger(policy.maxCreatesPerDay) || policy.maxCreatesPerDay < 1 ||
      policy.maxCreatesPerDay > maxCreatesPerHostPerDay) invalid('Set positive staffing limits within the Host limit.');
  const parents = uniqueIds(policy.createUnitParentIds ?? [], 'creation parent').sort();
  const hires = uniqueIds(policy.hireUnderParentIds ?? [], 'hiring parent').sort();
  const unitIds = uniqueIds(policy.unitIds, 'unit ID').sort();
  const apps = uniqueIds(policy.apps ?? ['office'], 'App ID').sort();
  if (!(unitIds.length || parents.length || hires.length) || !apps.includes('office') || apps.some(appId => !['office', 'memory'].includes(appId))) {
    invalid('Staffing needs explicit units and approved application definitions.');
  }
  return { unitIds, ...(parents.length && {createUnitParentIds:parents}), ...(hires.length && {hireUnderParentIds:hires}), apps, modelProfileId: id(policy.modelProfileId, 'model profile ID'),
    maxActive: policy.maxActive, maxCreatesPerDay: policy.maxCreatesPerDay };
}

function currentInvocation(db, hostEpoch, scope) {
  if (scope.installationId !== staffingInstallationId || !scope.isActive()) forbidden();
  const invocation = db.prepare(`SELECT o.publicToolName,o.operationId,o.agentId,o.grantId,o.incarnationId,q.controlRevision,
      q.modelProfileId,q.profileRevision
    FROM workerDispatches d JOIN operations o USING(operationId)
    JOIN modelRequests q USING(requestId)
    JOIN resourceRuns r USING(resourceRunId)
    JOIN runtimeResourceIdentities i USING(resourceRunId)
    WHERE i.desktopId=? AND i.appId=? AND i.instanceId=? AND d.backendRequestId=?
      AND o.hostEpoch=? AND r.hostEpoch=o.hostEpoch AND q.hostEpoch=o.hostEpoch
      AND r.status='bound' AND r.runtimeInstanceId=i.instanceId
      AND o.status='armed' AND d.firstTerminalSeq IS NULL
      AND o.installationId=? AND r.installationId=o.installationId AND r.agentId=o.agentId
      AND r.incarnationId=o.incarnationId AND r.grantId=o.grantId AND q.agentId=o.agentId AND q.status='accepted'
      AND q.purpose='business'
      AND o.publicToolName IN ('staffing-Staffing-hire','staffing-Staffing-create_unit')`).get(
    id(scope.desktopId), id(scope.appId), id(scope.instanceId), id(scope.backendRequestId), hostEpoch, staffingInstallationId,
  );
  if (!invocation || !scope.isActive()) forbidden();
  const caller = runnableAgent(db, invocation.agentId);
  const grant = currentGrant(db, { ...invocation, installationId: staffingInstallationId });
  const converging = db.prepare(`SELECT 1 FROM installations i JOIN grants g ON g.incarnationId=i.incarnationId
    WHERE i.agentId=? AND g.status='revoking' LIMIT 1`).get(caller.agentId);
  if (converging || caller.desktopId !== scope.desktopId || caller.controlRevision !== invocation.controlRevision || !grant.toolsEnabled ||
      grant.appDefinitionId !== staffingInstallationId || caller.modelProfileId !== invocation.modelProfileId ||
      db.prepare('SELECT revision FROM modelProfiles WHERE profileId=?').get(invocation.modelProfileId)?.revision !== invocation.profileRevision) forbidden();
  const policy = policyIn(db, caller.agentId);
  if (!policy) forbidden();
  return { invocation, caller, policy };
}

export function permittedUnit(policy, authority) {
  return !!policy && (authority.creation ? !!policy.createUnitParentIds?.includes(authority.unitId) :
    policy.unitIds.includes(authority.unitId) || !!(authority.professionalParentId &&
      policy.hireUnderParentIds?.includes(authority.professionalParentId)));
}

function staffingIn(db, tenantId, operationId) {
  const row = db.prepare('SELECT result FROM managementOps WHERE scope=? AND operationKey=?').get(staffingScope, id(operationId));
  const plan = row ? JSON.parse(row.result) : null;
  if (plan?.tenantId !== id(tenantId)) unavailable();
  return plan;
}

function updateStaffing(db, plan) {
  db.prepare('UPDATE managementOps SET result=? WHERE scope=? AND operationKey=?').run(json(plan), staffingScope, plan.operationId);
  return plan;
}

function originalAllocationIsCurrent(db, plan) {
  const { agentId, desktopId, applications } = plan.allocation;
  const agent = db.prepare('SELECT desktopId,modelProfileId FROM agents WHERE agentId=? AND tenantId=?').get(agentId, plan.tenantId);
  return agent?.desktopId === desktopId && agent.modelProfileId === plan.input.modelProfileId &&
    Object.entries(applications).every(([installationId, binding]) => {
      const installation = findInstallation(db, agentId, installationId);
      return installation?.enabled && installation.grantStatus === 'active' &&
        Object.entries(binding).every(([key, value]) => installation[key] === value);
    });
}

function failStaffing(db, plan, failureReason) {
  const { agentId, desktopId } = plan.allocation;
  db.prepare('UPDATE agents SET enabled=0 WHERE tenantId=? AND agentId=? AND desktopId=?').run(plan.tenantId, agentId, desktopId);
  return updateStaffing(db, { ...plan, state: 'failed', failureReason });
}

export function autonomousStaffingMethods({ read, write, hostEpoch }) {
  return {
    readStaffingPolicy(agentId) {
      return read(db => policyIn(db, id(agentId)));
    },
    configureStaffingPolicy({ tenantId, callerAgentId, operationKey, expectedControlRevision, policy }) {
      id(tenantId); id(callerAgentId);
      const input = policyInput(policy);
      return write(db => managementResult(db, 'staffing-policy:' + tenantId, operationKey,
        { callerAgentId, expectedControlRevision, policy: input }, () => {
          const agent = db.prepare('SELECT * FROM agents WHERE tenantId=? AND agentId=?').get(tenantId, callerAgentId);
          if (!agent) unavailable();
          if (expectedControlRevision !== agent.controlRevision) conflict('The Agent control changed.', 'REVISION_CONFLICT');
          if (input && !db.prepare('SELECT 1 FROM modelProfiles WHERE profileId=?').get(input.modelProfileId)) unavailable();
          const installation = findInstallation(db, callerAgentId, staffingInstallationId);
          if (input && !installation) {
            ensureAgentBindingInTransaction(db, { tenantId, agentId: callerAgentId, name: agent.name, modelProfileId: agent.modelProfileId,
              instructions: agent.instructions, installationId: staffingInstallationId, appDefinitionId: staffingInstallationId });
          } else if (installation) {
            // Business policy never restores a revoked technical grant.
            const enabled = Number(input !== null);
            db.prepare('UPDATE installations SET enabled=?,toolsEnabled=? WHERE incarnationId=?').run(enabled, enabled, installation.incarnationId);
          }
          const record = json(input);
          db.prepare(`INSERT INTO managementOps VALUES(?,?,?,?) ON CONFLICT(scope,operationKey)
            DO UPDATE SET digest=excluded.digest,result=excluded.result`).run(authorityScope, callerAgentId, hashValue(record), record);
          db.prepare('UPDATE agents SET controlRevision=controlRevision+1 WHERE agentId=?').run(callerAgentId);
          return { callerAgentId, controlRevision: agent.controlRevision + 1, policy: input };
        }));
    },
    readStaffingInvocation(scope) {
      return read(db => currentInvocation(db, hostEpoch, scope));
    },
    commitAutonomousStaffing({ scope, authorize, officeBinding, authority, action, expectedModelRevision, ownerOperationKey }) {
      const name = string(action.name, 'employee name', 200).trim();
      if (!name) invalid('Enter a non-empty employee name.');
      const position = action.positionId ? { positionId: id(action.positionId) } : {
        unitId: id(action.unitId), positionName: string(action.positionName, 'position name', 200).trim(),
        positionBrief: string(action.positionBrief, 'position brief', 8192).trim(),
      };
      if ('unitId' in position && (!position.positionName || !position.positionBrief)) invalid('Provide a position name and brief.');
      return write(db => {
        const delegated = ownerOperationKey !== undefined;
        if (delegated && (!authority.creation || scope)) forbidden();
        const { invocation, caller, policy } = delegated ? {
          caller:runnableAgent(db,officeBinding.agentId), policy:policyIn(db,officeBinding.agentId),
          invocation:{operationId:'owner:'+hashValue(json([officeBinding.tenantId,id(ownerOperationKey)]))},
        } : currentInvocation(db, hostEpoch, scope);
        if (!policy || (!delegated && !!authority.creation !== (invocation.publicToolName==='staffing-Staffing-create_unit'))) forbidden();
        if (authority.creation) {
          const grant=findInstallation(db,caller.agentId,staffingInstallationId);
          if (!grant?.enabled || !grant.toolsEnabled || grant.grantStatus!=='active') forbidden();
        }
        const office = currentGrant(db, officeBinding);
        const model = db.prepare('SELECT revision FROM modelProfiles WHERE profileId=?').get(policy.modelProfileId);
        if (office.appDefinitionId !== 'office' || officeBinding.installationId !== 'office' ||
            officeBinding.agentId !== caller.agentId || officeBinding.tenantId !== caller.tenantId ||
            !permittedUnit(policy,authority) || !authority.apps.includes('office') ||
            authority.apps.some(app => !policy.apps.includes(app)) ||
            ('positionId' in position ? position.positionId !== authority.positionId : position.unitId !== authority.unitId) ||
            !model || model.revision !== expectedModelRevision || !authorize(caller.agentId) || (!delegated && !scope.isActive())) forbidden();

        if (authority.creation) {
          const {taskId,submissionId}=authority.approval;
          const old=db.prepare(`SELECT result FROM managementOps WHERE scope=? AND json_extract(result,'$.tenantId')=?
            AND json_extract(result,'$.authority.approval.taskId')=? AND json_extract(result,'$.authority.approval.submissionId')=?`)
            .get(staffingScope,caller.tenantId,id(taskId),id(submissionId));
          if (old) return JSON.parse(old.result);
        }
        const input = { name, ...position, ...(authority.creation && {approval:authority.approval}), apps: authority.apps, modelProfileId: policy.modelProfileId };
        return managementResult(db, staffingScope, invocation.operationId, input, () => {
          const committedAtMs = Date.now();
          // An Owner's company retains its usage when any caller or installation changes.
          const counts = db.prepare(`SELECT
               count(*) FILTER (WHERE json_extract(result,'$.committedAtMs')>=?) AS hostCount,
               count(*) FILTER (WHERE json_extract(result,'$.tenantId')=? AND json_extract(result,'$.committedAtMs')>=?) AS tenantCount,
               count(*) FILTER (WHERE json_extract(result,'$.tenantId')=?
                 AND json_extract(result,'$.state') IN ('reserved','ready') AND EXISTS (
                 SELECT 1 FROM agents WHERE agentId=json_extract(result,'$.allocation.agentId'))) AS activeCount
             FROM managementOps WHERE scope=?`).get(
            committedAtMs - dayMs, caller.tenantId, committedAtMs - dayMs, caller.tenantId, staffingScope,
          );
          if (counts.hostCount >= maxCreatesPerHostPerDay || counts.tenantCount >= policy.maxCreatesPerDay ||
              counts.activeCount >= policy.maxActive) conflict('The authorized staffing quota has been reached.', 'STAFFING_QUOTA_REACHED');
          const agentId = randomUUID(), desktopId = randomUUID();
          const applications = Object.fromEntries(input.apps.map(installationId => {
            const binding = { incarnationId: randomUUID(), grantId: randomUUID(), principalId: randomUUID() };
            ensureAgentBindingInTransaction(db, { tenantId: caller.tenantId, agentId, desktopId, name, modelProfileId: input.modelProfileId,
              enabled: false, installationId, appDefinitionId: installationId, ...binding });
            return [installationId, binding];
          }));
          return { operationId: invocation.operationId, tenantId: caller.tenantId, callerAgentId: caller.agentId, committedAtMs,
            ...(authority.creation && {initiatedBy:delegated?'owner_delegate':'chief',modelRevision:expectedModelRevision}),
            officeAvailabilityProtected: true,
            input, officeBinding, authority, allocation: { agentId, desktopId, applications, employeeId: randomUUID(),
              unitId: authority.creation ? randomUUID() : authority.unitId, positionId: authority.positionId ?? randomUUID() }, state: 'reserved' };
        });
      });
    },
    readAutonomousStaffing(tenantId, operationId) {
      return read(db => staffingIn(db, tenantId, operationId));
    },
    listAutonomousStaffing(tenantId) {
      return read(db => db.prepare(`SELECT result FROM managementOps WHERE scope=? AND json_extract(result,'$.tenantId')=?
        ORDER BY json_extract(result,'$.committedAtMs') DESC,operationKey LIMIT 100`)
        .all(staffingScope, id(tenantId)).map(row => JSON.parse(row.result)));
    },
    unfinishedCreations() {
      return read(db=>db.prepare(`SELECT result FROM managementOps WHERE scope=? AND json_extract(result,'$.state')='reserved'
        AND json_extract(result,'$.authority.creation') IS NOT NULL`).all(staffingScope).map(r=>JSON.parse(r.result)));
    },
    listUnprotectedStaffing() {
      return read(db => db.prepare(`SELECT result FROM managementOps WHERE scope=?
        AND json_extract(result,'$.state') IN ('reserved','failed') AND json_extract(result,'$.officeAvailabilityProtected') IS NULL`)
        .all(staffingScope).map(row => JSON.parse(row.result)));
    },
    recordStaffingAvailabilityProtection(tenantId, operationId) {
      return write(db => {
        const plan = staffingIn(db, tenantId, operationId);
        if (!plan.officeAvailabilityProtected) updateStaffing(db, { ...plan, officeAvailabilityProtected: true });
      });
    },
    originalStaffingAllocationIsCurrent(tenantId, operationId) {
      return read(db => originalAllocationIsCurrent(db, staffingIn(db, tenantId, operationId)));
    },
    approveStaffingActivation(tenantId, operationId, officeIsCurrent) {
      return write(db => {
        const plan = staffingIn(db, tenantId, operationId);
        if (plan.state !== 'reserved') return plan;
        if (officeIsCurrent?.() !== true) conflict('Office changed during staffing recovery. Retry the original allocation.');
        if (!originalAllocationIsCurrent(db, plan)) return failStaffing(db, plan, 'host_binding_changed');
        if (plan.activationApproved) return plan;
        // Office already confirmed the appointment. Its availability remains held until publication.
        db.prepare('UPDATE agents SET enabled=1 WHERE agentId=?').run(plan.allocation.agentId);
        return updateStaffing(db, { ...plan, activationApproved: true });
      });
    },
    recordAutonomousStaffing(tenantId, operationId, state, failureReason) {
      if (!['ready', 'failed'].includes(state)) invalid('Invalid staffing settlement.');
      return write(db => {
        const plan = staffingIn(db, tenantId, operationId);
        if (plan.state !== 'reserved') return plan;
        if (state === 'failed') return failStaffing(db, plan, string(failureReason, 'staffing failure reason', 100));
        if (!plan.activationApproved) conflict('The original staffing activation has not been approved.');
        return updateStaffing(db, { ...plan, state });
      });
    },
  };
}
