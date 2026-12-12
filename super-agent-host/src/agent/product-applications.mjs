import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

// Only process-owned composition supplies executable modules and publication authorities.
export function productApplications({office, root, store}) {
  const memory = {appDefinitionId:'memory',name:'memory',passive:true,
    modulePath:fileURLToPath(import.meta.resolve('@aotui/system-memory')),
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
  const app = {appDefinitionId:'office',fixedInstallationId:'office',name:'office',viewType:'Home',monotonicPublication:true,
    modulePath:fileURLToPath(import.meta.resolve('@aotui/office-app')),requires:['versioned-static-view'],
    async prepare({agent,installation}) {
      let employee;
      try {employee = await employeeFor(agent);}
      catch (error) {throw Object.assign(error,{unstarted:true});}
      let launch;
      try {launch = await office.prepareWorker(binding(agent,employee,installation));}
      catch (error) {
        if (['RELEASE_UNVERIFIED','INSTALLATION_UNAVAILABLE','NOT_FOUND'].includes(error.code)) error.unstarted = true;
        throw error;
      }
      return {...launch, bind:instanceId => office.bindWorkerInstance(launch.bindingId,instanceId),
        discard:() => office.discardUnstartedWorker(launch.bindingId)};
    },
    async readPublication({launch,runtimeInstanceId,requestIds}) {
      // Office proves at most 100 notices. The rest stay pending for the next publication.
      const row = await office.readPublishedAttention({bindingId:launch.bindingId,runtimeInstanceId,requestIds:requestIds.slice(0,100)});
      // Office proves its current Worker lease and the original requests' Home projection watermark.
      if (row?.registrationId && Number.isSafeInteger(row.homeProjectionSeq) && row.homeProjectionSeq >= 0) return row;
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
