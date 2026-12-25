import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readAppManifest } from '@aotui/runtime';

function packagedApp(specifier, name) {
  const location = import.meta.resolve(specifier);
  const modulePath = fileURLToPath(location);
  let description;
  return { name, modulePath, describe: () => description ??= readAppManifest(location).then(manifest => {
    if (manifest.metadata.app_name !== name || manifest.modulePath !== modulePath)
      throw Object.assign(new Error('The built App manifest does not match its registered entry.'), { code: 'APP_IDENTITY_MISMATCH' });
    const { description, whatItIs, whenToUse } = manifest.metadata;
    return { description, whatItIs, whenToUse };
  }) };
}

// Only process-owned composition supplies executable modules and publication authorities.
export function productApplications({office, root, store}) {
  const memory = {appDefinitionId:'memory',...packagedApp('@aotui/system-memory', 'memory'),passive:true,
    config:({agent}) => ({memory:{spaceId:agent.desktopId,dbPath:join(root,'memories',agent.desktopId,'memory.sqlite')}})};
  if (!office) return [memory];

  const binding = (agent,employee,installation) => ({tenantId:agent.tenantId,employeeId:employee.employeeId,agentId:agent.agentId,
    installationId:installation.installationId,incarnationId:installation.incarnationId,grantId:installation.grantId});
  async function employeeFor(agent) {
    const organization = await office.readOrganization(agent.tenantId);
    const employee = organization.employees.find(e => e.agentId === agent.agentId && e.active);
    if (!employee) throw Object.assign(Error('Employee binding unavailable.'),{code:'OFFICE_EMPLOYEE_UNAVAILABLE'});
    return employee;
  }
  const app = {appDefinitionId:'office',fixedInstallationId:'office',...packagedApp('@aotui/office-app', 'office'),viewType:'Home',
    async prepare({agent,installation,resource,signal}) {
      let employee;
      try {employee = await employeeFor(agent);}
      catch (error) {throw Object.assign(error,{unstarted:true});}
      let launch;
      try {
        launch = await office.prepareWorker({
          ...binding(agent,employee,installation),
          ...(resource?.resourceRunId && { bindingId: resource.resourceRunId }),
        });
      }
      catch (error) {
        if (['RELEASE_UNVERIFIED','INSTALLATION_UNAVAILABLE','NOT_FOUND'].includes(error.code)) {
          error.unstarted = true;
        } else if (resource?.resourceRunId && typeof office.reconcileUnstartedWorker === 'function') {
          const check = await office.reconcileUnstartedWorker(resource.resourceRunId).catch(() => null);
          if (check?.unstarted === true) error.unstarted = true;
        }
        throw error;
      }
      return {...launch, employeeId:employee.employeeId, bind:instanceId => office.bindWorkerInstance(launch.bindingId,instanceId),
        discard:() => office.discardUnstartedWorker(launch.bindingId)};
    },
    ...(typeof office.readWorkerPublication === 'function' && {
      async readWorkerPublication({launch,runtimeInstanceId}) {
        const row = await office.readWorkerPublication(launch.bindingId,runtimeInstanceId);
        if (row?.registrationId && Number.isSafeInteger(row.homeProjectionSeq) && row.homeProjectionSeq >= 0) return row;
        return null;
      },
    }),
    ...(typeof office.readTrustedGuidance === 'function' && {
      async readTrustedGuidance({agent,installation,employeeId}) {
        const resolvedEmployeeId = employeeId ?? (await employeeFor(agent)).employeeId;
        return office.readTrustedGuidance(binding(agent,{employeeId:resolvedEmployeeId},installation));
      },
    }),
    ...(typeof office.setAttentionBatch === 'function' && {
      prepareAttention: ({launch, requestIds}) => office.setAttentionBatch(launch.bindingId, requestIds),
    }),
    ...(typeof office.readAttentionSummaries === 'function' && {
      async readAttentionSummaries({agent, installation, requestIds}) {
        const employee = await employeeFor(agent);
        return office.readAttentionSummaries(binding(agent, employee, installation), requestIds);
      },
    }),
    async readPublication({launch,runtimeInstanceId,requestIds}) {
      const filter = {bindingId:launch.bindingId,runtimeInstanceId,requestIds:requestIds.slice(0,100)};
      const captured = typeof office.captureAttentionPublication === 'function' ? await office.captureAttentionPublication(filter) : null;
      const row = captured ? captured.source : await office.readPublishedAttention(filter);
      if (row?.registrationId && Number.isSafeInteger(row.homeProjectionSeq) && row.homeProjectionSeq >= 0)
        return { ...row, ...(captured && { isCurrent: captured.isCurrent }) };
    },
    listOutbox:(limit,cursor) => office.listPendingAttentions(limit,cursor),
    ...(Object.hasOwn(office, 'canForwardAttention') && typeof office.canForwardAttention === 'function' && {beforeAccept:row => office.canForwardAttention(row.requestId)}),
    onAccept:row => office.acknowledgeAttention(row.requestId),
    onHandoff:row => office.acknowledgeHandoff(row.requestId),
    onRelease:row => {
      const {hostEpoch,agentId,installationId,incarnationId,reason,releasedAtMs} = row;
      return office.onAppInstanceReleased({hostEpoch,agentId,installationId,incarnationId,reason,releasedAtMs,
        ...(reason === 'close_released' && {runtimeInstanceId:row.runtimeInstanceId})});
    },
    async syncGrant({agent,installation:inst,employee}) {
      const current = binding(agent,employee ?? await employeeFor(agent),inst);
      const apply = () => inst.grantStatus !== 'active' ? office.revokeInstallation(current) :
        inst.previousGrantId ? office.restoreInstallation(current,inst.previousGrantId) : office.configureInstallation(current);
      try {await apply(); return;} catch (err) {
        if (!inst.previousGrantId || !['INSTALLATION_CONFLICT','NOT_FOUND'].includes(err.code)) throw err;
      }
      const history = store.listInstallationGrants(agent.agentId,inst.installationId);
      for (let i = 1; i < history.length; i++) {
        try {await office.revokeInstallation({...current,grantId:history[i-1].grantId});}
        catch (err) {if (err.code !== 'NOT_FOUND') throw err;}
        try {await office.restoreInstallation({...current,grantId:history[i].grantId},history[i-1].grantId);}
        catch (err) {if (err.code !== 'INSTALLATION_CONFLICT') throw err;}
      }
      await apply();
    },
  };
  return [app,memory];
}
