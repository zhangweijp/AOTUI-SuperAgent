import { AsyncLocalStorage } from 'node:async_hooks';
import { createApp, defineViewType } from '@aotui/sdk';
import { HostStorageError, fail } from '../storage/files.mjs';
import { permittedUnit, staffingInstallationId } from '../storage/autonomous-staffing.mjs';

const inputSchema = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'Display name of the new employee.' },
    position_id: { type: 'string', description: 'ID of an approved existing position.' },
    unit_id: { type: 'string', description: 'ID of an approved unit when creating a position.' },
    position_name: { type: 'string', description: 'Name for the new position.' },
    position_brief: { type: 'string', description: 'Work and verification responsibilities for the new position.' },
  },
  required: ['name'],
  additionalProperties: false,
};
const officeWriteRejections = new Set([
  'FORBIDDEN', 'NOT_FOUND', 'INSTALLATION_UNAVAILABLE', 'REVISION_CONFLICT', 'OPERATION_KEY_CONFLICT',
  'INVALID_INPUT', 'INVALID_ORGANIZATION',
]);
const officePublicationRejections = new Set([
  'NOT_FOUND', 'FORBIDDEN', 'INSTALLATION_UNAVAILABLE', 'INSTALLATION_CONFLICT', 'REVISION_CONFLICT',
  'OPERATION_KEY_CONFLICT', 'INVALID_ORGANIZATION', 'CONFLICT',
]);

function parseAction(input) {
  const { name, position_id: positionId, unit_id: unitId, position_name: positionName, position_brief: positionBrief } = input;
  if (positionId && unitId === undefined && positionName === undefined && positionBrief === undefined) return { name, positionId };
  if (positionId === undefined && unitId && positionName && positionBrief) return { name, unitId, positionName, positionBrief };
  fail('HOST_INVALID_INPUT', 'Choose one existing position or supply a new position within an approved unit.', 400);
}

function resultOf(plan) {
  const { employeeId, unitId, positionId } = plan.allocation;
  return { operationId: plan.operationId, state: plan.state, callerAgentId: plan.callerAgentId,
    employeeId, unitId, positionId, committedAtMs: plan.committedAtMs, ...(plan.failureReason && { failureReason: plan.failureReason }) };
}

function registrationRequest(plan) {
  const { employeeId, agentId } = plan.allocation;
  return { operationKey: 'autonomous-staffing:' + plan.operationId, callerEmployeeId: plan.officeBinding.employeeId, employeeId, agentId };
}

function matchesAppointment(row, plan) {
  const { employeeId, agentId, positionId, unitId } = plan.allocation;
  return row?.employeeId === employeeId && row.agentId === agentId && row.positionId === positionId && row.unitId === unitId;
}

export function createStaffingApp({ store, office, vault, events }) {
  const invocation = new AsyncLocalStorage();
  const registrations = new Map();

  function assertActive(scope) {
    if (!scope?.isActive()) fail('HOST_FORBIDDEN', 'The original staffing call is no longer active.', 403);
  }

  async function officeBinding(tenantId, agentId) {
    const org = await office.readOrganization(tenantId);
    const employee = org.employees.find(row => row.agentId === agentId && row.active);
    const installation = store.getInstallation(agentId, 'office');
    if (!employee || !installation?.enabled || installation.grantStatus !== 'active') {
      fail('HOST_FORBIDDEN', 'A current Office employee binding is required.', 403);
    }
    return { tenantId, agentId, employeeId: employee.employeeId, installationId: 'office',
      incarnationId: installation.incarnationId, grantId: installation.grantId };
  }

  function recordSettlement(plan, state, failureReason) {
    const settled = store.recordAutonomousStaffing(plan.tenantId, plan.operationId, state, failureReason);
    events.invalidate(plan.tenantId, ['organization', 'overview', 'governance_host']);
    return resultOf(settled);
  }

  async function registerEmployee(plan, checkActive) {
    if (plan.state !== 'reserved') return resultOf(plan);
    const { tenantId, callerAgentId, input, authority, allocation } = plan;
    const { agentId, employeeId, positionId, unitId, applications } = allocation;
    const officeGrant = applications.office;
    const binding = { tenantId, agentId, employeeId, installationId: 'office',
      incarnationId: officeGrant.incarnationId, grantId: officeGrant.grantId };
    const request = registrationRequest(plan);
    const readRegistration = () => office.readStaffingRegistration(tenantId, request).catch(error => {
      if ((error?.code === 'OPERATION_KEY_CONFLICT' || error?.code === 'INVALID_ORGANIZATION') &&
          !store.readAutonomousStaffing(tenantId, plan.operationId).activationApproved) {
        recordSettlement(plan, 'failed', 'office_registration_conflict');
      }
      throw error;
    });
    const requireCurrent = evidence => {
      if (!evidence.isCurrent()) fail('HOST_CONFLICT', 'Office changed during staffing recovery. Retry the original allocation.', 409);
      return evidence.registration;
    };
    const failureIn = registration => {
      if (!matchesAppointment(registration.receipt, plan) || !registration.registered ||
          !registration.employee?.active || !matchesAppointment(registration.employee, plan) ||
          JSON.stringify(registration.employee.approvedApps) !== JSON.stringify(input.apps)) return 'office_appointment_changed';
      const installed = registration.installation;
      if (installed?.installationId !== binding.installationId || installed.incarnationId !== binding.incarnationId ||
          installed.grantId !== binding.grantId || installed.revoked) return 'office_binding_changed';
    };
    checkActive();
    let evidence = await readRegistration();
    let registration = requireCurrent(evidence);
    if (!registration.receipt && !registration.employee) {
      if (!store.originalStaffingAllocationIsCurrent(tenantId, plan.operationId)) {
        return recordSettlement(plan, 'failed', 'host_binding_changed');
      }
      const actor = await officeBinding(tenantId, callerAgentId).catch(error => {
        if (error?.code === 'HOST_FORBIDDEN') recordSettlement(plan, 'failed', 'caller_office_access_lost');
        throw error;
      });
      checkActive();
      const shared = {
        operationKey: request.operationKey,
        positionId,
        employee: { employeeId, agentId, name: input.name, profile: '' },
        binding,
        deferAvailability: true,
        expectedUnitRevision: authority.unitRevision,
      };
      try {
        if (authority.creation) {
          const body=authority.creation;
          await office.createUnitWithStaff(tenantId,{...shared,unitId,parentUnitId:body.parentUnitId,
            name:body.unitName,overview:body.unitOverview,charterBody:body.charterBody,positionName:body.positionName,
            positionBrief:body.positionBrief,roleKindId:body.roleKindId,apps:input.apps,skills:body.skills,approval:authority.approval},actor);
        } else if ('positionId' in input) {
          await office.addEmployeeToPosition(tenantId, { ...shared, expectedPositionRevision: authority.positionRevision }, actor);
        } else {
          await office.addPositionWithStaff(tenantId, { ...shared, unitId, name: input.positionName, brief: input.positionBrief,
            apps: input.apps }, actor);
        }
      } catch (error) {
        // Office rejected the write transaction. This records its outcome even after the original call is revoked.
        if (officeWriteRejections.has(error?.code)) recordSettlement(plan, 'failed', 'office_registration_rejected');
        throw error;
      }
      checkActive();
      evidence = await readRegistration();
      registration = requireCurrent(evidence);
    }
    if (!registration.held && !registration.published && matchesAppointment(registration.receipt, plan)) {
      await office.holdStaffingRegistration(tenantId, request);
      evidence = await readRegistration();
      registration = requireCurrent(evidence);
    }
    if (registration.published && matchesAppointment(registration.receipt, plan)) return recordSettlement(plan, 'ready');
    const failure = failureIn(registration);
    if (failure) return recordSettlement(plan, 'failed', failure);
    if (!registration.held) fail('HOST_CONFLICT', 'The original Office appointment has no availability hold.', 409);
    checkActive();
    if (authority.creation) {
      const actor=await officeBinding(tenantId,callerAgentId);
      const latest=await office.readStaffingAuthority(actor,{approval:authority.approval});
      const policy=store.readStaffingPolicy(callerAgentId);
      const grant=store.getInstallation(callerAgentId,staffingInstallationId);
      const profile=store.getModelProfile(input.modelProfileId);
      if (!latest.isCurrent() || !grant?.enabled || !grant.toolsEnabled || grant.grantStatus!=='active' ||
          !permittedUnit(policy,latest.authority) || policy.modelProfileId!==input.modelProfileId ||
          !profile || profile.revision!==plan.modelRevision || !vault.available(profile.credentialRef) ||
          input.apps.some(id=>!policy.apps.includes(id)) || actor.employeeId!==plan.officeBinding.employeeId ||
          actor.grantId!==plan.officeBinding.grantId) fail('HOST_FORBIDDEN','Department authorization changed.',403);
      checkActive();
    }
    const approved = store.approveStaffingActivation(tenantId, plan.operationId, evidence.isCurrent);
    if (approved.state !== 'reserved') {
      events.invalidate(tenantId, ['organization', 'overview', 'governance_host']);
      return resultOf(approved);
    }
    try {
      await office.publishStaffingRegistration(tenantId, { ...request, binding, positionId, unitId, approvedApps: input.apps });
    } catch (error) {
      if (!officePublicationRejections.has(error?.code)) throw error;
      const current = requireCurrent(await readRegistration());
      if (current.published && matchesAppointment(current.receipt, plan)) return recordSettlement(plan, 'ready');
      const failure = failureIn(current);
      if (failure) return recordSettlement(plan, 'failed', failure);
      throw error;
    }
    return recordSettlement(plan, 'ready');
  }

  function reconcile(plan, checkActive) {
    const pending = registrations.get(plan.operationId);
    if (pending) return pending;
    // The original callback and an Owner retry share the same Office registration.
    const work = registerEmployee(plan, checkActive).finally(() => registrations.delete(plan.operationId));
    registrations.set(plan.operationId, work);
    return work;
  }

  async function createUnit(scope, approval, owner) {
    if (!approval || Object.keys(approval).some(k=>!['taskId','submissionId','reqVersion'].includes(k)) ||
        !Number.isSafeInteger(approval.reqVersion) || !approval.taskId || !approval.submissionId) {
      fail('HOST_INVALID_INPUT','Supply the exact approved proposal.',400);
    }
    if (!owner) assertActive(scope);
    const caller=owner ?? store.readStaffingInvocation(scope).caller;
    const binding=await officeBinding(caller.tenantId,caller.agentId);
    const {authority,isCurrent}=await office.readStaffingAuthority(binding,{approval});
    const policy=store.readStaffingPolicy(caller.agentId);
    const profile=policy && store.getModelProfile(policy.modelProfileId);
    if (!profile || !vault.available(profile.credentialRef)) fail('HOST_FORBIDDEN','Approved model unavailable.',403);
    const {headName:name,positionName,positionBrief}=authority.creation;
    const plan=store.commitAutonomousStaffing({scope,officeBinding:binding,authority,
      action:{name,unitId:authority.unitId,positionName,positionBrief},ownerOperationKey:owner?.operationKey,
      authorize:agent=>caller.agentId===agent && isCurrent(),expectedModelRevision:profile.revision});
    return reconcile(plan,()=>{if (!owner) assertActive(scope);});
  }

  async function hire(scope, input) {
    assertActive(scope);
    const action = parseAction(input);
    const { caller, policy } = store.readStaffingInvocation(scope);
    const binding = await officeBinding(caller.tenantId, caller.agentId);
    assertActive(scope);
    const target = action.positionId ? { positionId: action.positionId } : { unitId: action.unitId };
    const { authority, isCurrent } = await office.readStaffingAuthority(binding, target).catch(error => {
      if (['NOT_FOUND', 'FORBIDDEN', 'INSTALLATION_UNAVAILABLE'].includes(error?.code)) {
        fail('HOST_FORBIDDEN', 'The current Office appointment does not authorize staffing here.', 403);
      }
      throw error;
    });
    assertActive(scope);
    const profile = store.getModelProfile(policy.modelProfileId);
    if (!profile || !vault.available(profile.credentialRef)) fail('HOST_FORBIDDEN', 'The approved model profile is unavailable.', 403);
    const plan = store.commitAutonomousStaffing({ scope, officeBinding: binding, authority, action,
      authorize: agentId => caller.agentId === agentId && isCurrent(), expectedModelRevision: profile.revision });
    try {
      const result = await reconcile(plan, () => assertActive(scope));
      assertActive(scope);
      return result;
    } catch (error) {
      throw new Error('Staffing reconciliation is required after the Host committed the identity.', { cause: error });
    }
  }

  async function readCommittedFact(agent, item, installation) {
    if (item.installationId !== staffingInstallationId || !installation?.enabled ||
        installation.grantStatus !== 'active' || installation.grantId !== item.grantId || installation.incarnationId !== item.incarnationId) return;
    try {
      const plan = store.readAutonomousStaffing(agent.tenantId, item.operationId);
      if (plan.callerAgentId !== agent.agentId) return;
      const binding = await officeBinding(agent.tenantId, agent.agentId);
      const target=plan.authority.creation ? {approval:plan.authority.approval} : {unitId:plan.allocation.unitId};
      const { authority,isCurrent } = await office.readStaffingAuthority(binding,target);
      if (!isCurrent() || !permittedUnit(store.readStaffingPolicy(agent.agentId),authority)) return;
      return {
        result: { state: plan.state, agentId: plan.allocation.agentId },
        isCurrent: () => isCurrent() && store.readAutonomousStaffing(agent.tenantId, item.operationId).state === plan.state,
      };
    } catch (error) {
      if (['HOST_NOT_FOUND', 'NOT_FOUND', 'INSTALLATION_UNAVAILABLE', 'FORBIDDEN', 'HOST_FORBIDDEN'].includes(error?.code)) return;
      throw error;
    }
  }

  const factory = createApp({
    app_name: staffingInstallationId,
    async initialize(app) {
      const { tenantId, agentId } = app.launchConfig;
      const policy = store.readStaffingPolicy(agentId);
      const { employees, orgUnits, positions } = await office.readOrganization(tenantId);
      const member = employees.find(employee => employee.agentId === agentId && employee.active);
      const grant = store.getInstallation(agentId, 'office');
      const units = member && grant?.enabled && grant.grantStatus === 'active' ? orgUnits.filter(unit =>
        unit.active && unit.acceptingWork!==false && unit.headReady!==false &&
        permittedUnit(policy,{unitId:unit.unitId,professionalParentId:!unit.systemRole && unit.parentId}) && (member.isCompanyHead || unit.headEmployeeId === member.employeeId)) : [];
      const unitIds = new Set(units.map(unit => unit.unitId));
      const available = positions.filter(position => position.active && unitIds.has(position.unitId) &&
        position.apps.every(appId => policy.apps.includes(appId)));
      const Staffing = defineViewType()({
        name: 'Staffing', id: staffingInstallationId, multiplicity: 'single',
        tools: {
          create_unit: {
            description:'Establish the exact department approved on an internal organization design submission.',
            inputSchema:{type:'object',properties:{taskId:{type:'string'},reqVersion:{type:'integer'},submissionId:{type:'string'}},
              required:['taskId','reqVersion','submissionId'],additionalProperties:false},
            enabled:()=>!!(member?.isCompanyHead && policy?.createUnitParentIds?.length),
            async execute({input}) {
              const call=invocation.getStore();
              try { return {success:true,data:await createUnit(call,input)}; }
              catch(error) {
                if (error instanceof HostStorageError && error.statusCode<500)
                  return {success:false,error:{code:error.publicCode ?? error.code,message:error.message}};
                throw error;
              } finally { call?.close(); }
            },
          },
          hire: {
            description: 'Hire to an authorized position, or create a position and its first employee in an authorized unit.',
            inputSchema,
            enabled: () => units.length > 0,
            async execute({ input }) {
              const call = invocation.getStore();
              try {
                return { success: true, data: await hire(call, input) };
              } catch (error) {
                if (error instanceof HostStorageError && error.statusCode < 500) {
                  return { success: false, error: { code: error.publicCode ?? error.code, message: error.message } };
                }
                throw error;
              } finally {
                call?.close();
              }
            },
          },
        },
      });
      app.defineViewTypes([Staffing]);
      app.publish(() => ({ views: [Staffing.frame({ context: {}, body: [
        '# Authorized staffing', ...units.map(unit => `- Unit ${unit.name} · ${unit.unitId}`),
        ...available.map(position => `- Position ${position.name} · ${position.positionId}`),
      ].join('\n') })] }));
    },
  });
  return {
    factory,
    withInvocation(scope, deliver) {
      let open = true;
      return invocation.run(Object.freeze({
        ...scope,
        isActive: () => open && scope.isActive(),
        close: () => { open = false; },
      }), deliver);
    },
    readCommittedFact,
    async protectUnfinishedRegistrations() {
      for (const plan of store.listUnprotectedStaffing()) {
        await office.holdStaffingRegistration(plan.tenantId, registrationRequest(plan));
        store.recordStaffingAvailabilityProtection(plan.tenantId, plan.operationId);
      }
    },
    async executeApproved(tenantId,approval,operationKey) {
      if (!operationKey) fail('HOST_INVALID_INPUT','An operation key is required.',400);
      const org=await office.readOrganization(tenantId);
      const chief=org.employees.find(e=>e.active && e.isCompanyHead);
      if (!chief) fail('HOST_FORBIDDEN','No current Chief.',403);
      return createUnit(undefined,approval,{tenantId,agentId:chief.agentId,operationKey});
    },
    async resumeCreations(tenantId) {
      const pending=store.unfinishedCreations().filter(p=>!tenantId || p.tenantId===tenantId);
      return Promise.allSettled(pending.map(p=>reconcile(p,()=>{})));
    },
    configure: input => store.configureStaffingPolicy(input),
    policy: agentId => store.readStaffingPolicy(agentId),
    results: tenantId => store.listAutonomousStaffing(tenantId).map(resultOf),
    status: (tenantId, operationId) => resultOf(store.readAutonomousStaffing(tenantId, operationId)),
    resume: (tenantId, operationId) => reconcile(store.readAutonomousStaffing(tenantId, operationId), () => {}),
  };
}
