import { validateEfforts } from '../model/reasoning.mjs';
import { randomUUID } from 'node:crypto';
import { discoverModels } from '../model/discovery.mjs';
import { managedNativeProviders } from '../model/native-providers.mjs';
import { catalogModelId, catalogRoute, profileRoute, providerDirectory, supportsRoute, validCatalogEndpoint } from '../model/provider-catalog.mjs';
import { modelCredentialRef, modelEndpoint, publicProfile } from '../model/profiles.mjs';
import { apiError } from './http.mjs';
import { getCurrentLocale, localizedApiError, tHost } from '../i18n/index.mjs';

const owner = 'human:local';
const employeeSlots = ['companyHead', 'orgDesignHead', 'generalExecutor'];
const defaultEmployeeNames = {
  companyHead: 'Johnny',
  orgDesignHead: 'Sofia',
  generalExecutor: 'Tom',
};
const allowedHostApps = new Set(['office', 'memory']);

export const now = () => new Date().toISOString();

function textField(value, label, max = 512, required = true) {
  if (typeof value !== 'string' || (required && !value.trim()) || Buffer.byteLength(value) > max || value.includes('\0')) {
    throw apiError('VALIDATION_ERROR', 'Invalid ' + label + '.');
  }
  return value.trim();
}

function optionalPlainText(value, label, max = 8192) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || Buffer.byteLength(value) > max || value.includes('\0')) {
    throw apiError('VALIDATION_ERROR', 'Invalid ' + label + '.');
  }
  return value;
}

function optionalPersonality(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || Buffer.byteLength(value) > 2048 || value.includes('\0')) {
    throw apiError('VALIDATION_ERROR', 'Invalid personality.');
  }
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

function validTimezone(value) {
  if (value === undefined) return 'UTC';
  const tz = textField(value, 'timezone', 100);
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0);
    return tz;
  } catch {
    throw apiError('VALIDATION_ERROR', 'Choose a valid IANA timezone.');
  }
}

function normalizeApps(apps, fallback = ['office']) {
  const source = apps === undefined ? fallback : apps;
  if (!Array.isArray(source)) throw apiError('VALIDATION_ERROR', 'apps must be an array of application IDs.');
  const set = new Set(['office']);
  for (const appId of source) {
    const clean = textField(appId, 'application ID', 120);
    if (!allowedHostApps.has(clean)) {
      throw apiError('VALIDATION_ERROR', `Application "${clean}" is not supported for Host staffing.`);
    }
    set.add(clean);
  }
  return [...set].sort();
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function inputForCompany(body) {
  const namesInput = body.employeeNames;
  if (namesInput !== undefined) {
    if (!isPlainObject(namesInput) || Object.keys(namesInput).some(key => !employeeSlots.includes(key))) {
      throw apiError('VALIDATION_ERROR', 'Choose employee names only for companyHead, orgDesignHead, or generalExecutor.');
    }
  }
  const employeeNames = Object.fromEntries(
    employeeSlots.map(slot => [
      slot,
      namesInput?.[slot] !== undefined ? textField(namesInput[slot], slot + ' name', 200) : defaultEmployeeNames[slot],
    ]),
  );

  const unitNamesInput = body.unitNames;
  let unitNames;
  if (unitNamesInput !== undefined) {
    if (!isPlainObject(unitNamesInput) || Object.keys(unitNamesInput).some(key => !['orgDesign', 'rapidResponse'].includes(key))) {
      throw apiError('VALIDATION_ERROR', 'Choose unit names only for orgDesign or rapidResponse.');
    }
    const entries = Object.entries(unitNamesInput).map(([k, v]) => [k, textField(v, k + ' unit name', 240)]);
    if (entries.length) unitNames = Object.fromEntries(entries);
  }

  const input = {
    name: textField(body.name, 'company name', 240),
    overview: optionalPlainText(body.overview ?? '', 'overview', 8192),
    timezone: validTimezone(body.timezone),
    modelProfileId: textField(body.modelProfileId, 'model profile ID'),
    employeeNames,
    ...(unitNames && { unitNames }),
  };

  const overrides = body.roleModelProfileIds;
  if (overrides === undefined) return input;
  if (!isPlainObject(overrides) || Object.keys(overrides).some(key => !employeeSlots.includes(key))) {
    throw apiError('VALIDATION_ERROR', 'Choose model profiles only for companyHead, orgDesignHead, or generalExecutor.');
  }
  const selected = Object.entries(overrides).map(([slot, value]) => [slot, textField(value, slot + ' model profile ID')]);
  if (selected.length) input.roleModelProfileIds = Object.fromEntries(selected);
  return input;
}

function appBindings(appIds) {
  return Object.fromEntries(
    appIds.map(appId => [appId, { incarnationId: randomUUID(), grantId: randomUUID(), principalId: randomUUID() }]),
  );
}

function allocate() {
  return {
    tenantId: randomUUID(),
    units: {
      root: randomUUID(),
      orgDesign: randomUUID(),
      rapidResponse: randomUUID(),
    },
    roleKinds: {
      chiefRouter: randomUUID(),
      departmentRouter: randomUUID(),
      executor: randomUUID(),
    },
    positions: {
      companyHead: randomUUID(),
      orgDesignHead: randomUUID(),
      generalExecutor: randomUUID(),
    },
    employees: {
      companyHead: {
        employeeId: randomUUID(),
        agentId: randomUUID(),
        desktopId: randomUUID(),
        applications: appBindings(['office', 'memory']),
      },
      orgDesignHead: {
        employeeId: randomUUID(),
        agentId: randomUUID(),
        desktopId: randomUUID(),
        applications: appBindings(['office']),
      },
      generalExecutor: {
        employeeId: randomUUID(),
        agentId: randomUUID(),
        desktopId: randomUUID(),
        applications: appBindings(['office']),
      },
    },
  };
}

function isNonEmptyId(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 512 && !value.includes('\0');
}

function validBindingTriple(binding) {
  return isPlainObject(binding) &&
    Object.keys(binding).length === 3 &&
    isNonEmptyId(binding.incarnationId) &&
    isNonEmptyId(binding.grantId) &&
    isNonEmptyId(binding.principalId);
}

function validCompanyAllocation(allocation) {
  if (!isPlainObject(allocation) || !isNonEmptyId(allocation.tenantId)) return false;
  if (!isPlainObject(allocation.units) || !['root', 'orgDesign', 'rapidResponse'].every(k => isNonEmptyId(allocation.units[k]))) return false;
  if (!isPlainObject(allocation.roleKinds) || !['chiefRouter', 'departmentRouter', 'executor'].every(k => isNonEmptyId(allocation.roleKinds[k]))) return false;
  if (!isPlainObject(allocation.positions) || !employeeSlots.every(k => isNonEmptyId(allocation.positions[k]))) return false;
  if (!isPlainObject(allocation.employees)) return false;
  for (const slot of employeeSlots) {
    const emp = allocation.employees[slot];
    const expectedApps = slot === 'companyHead' ? ['office', 'memory'] : ['office'];
    if (
      !isPlainObject(emp) ||
      !isNonEmptyId(emp.employeeId) ||
      !isNonEmptyId(emp.agentId) ||
      !isNonEmptyId(emp.desktopId) ||
      !isPlainObject(emp.applications) ||
      Object.keys(emp.applications).length !== expectedApps.length ||
      !expectedApps.every(appId => validBindingTriple(emp.applications[appId]))
    ) {
      return false;
    }
  }
  return true;
}

// Provisioning is the stable workspace preference. Later individual switches
// must not silently change which model is offered to new members.
function staffingModels({ modelProfileId, roleModelProfileIds }) {
  return {
    router: roleModelProfileIds?.orgDesignHead ?? modelProfileId,
    executor: roleModelProfileIds?.generalExecutor ?? modelProfileId,
  };
}

export function companySummary(record, metadata) {
  const ready = record.status === 'ready';
  const current = !ready ? record.input : metadata ?? { name: tHost('companies.unreadable'), overview: '' };
  return {
    tenantId: record.allocation.tenantId,
    name: current.name,
    ...(ready && record.input?.modelProfileId && { staffingModels: staffingModels(record.input) }),
    overview: current.overview,
    ...(current.timezone && { timezone: current.timezone }),
    status: ready ? 'active' : 'provisioning_incomplete',
    createdAt: record.createdAt,
    ...(ready && Number.isSafeInteger(current.revision) && { revision: current.revision }),
  };
}

function progress(record) {
  return {
    operationKey: record.operationKey,
    tenantId: record.allocation.tenantId,
    stage: record.stage,
    status: record.status,
    error: record.error,
    asOf: record.updatedAt,
  };
}

export function hasOfficeGrant(store, agentId) {
  const installation = store.getInstallation(agentId, 'office');
  return Boolean(installation?.enabled && installation.grantStatus === 'active');
}

export function createCompanies({ store, office, vault, events, driver }) {
  const managedNativeProviderIds = Object.freeze(managedNativeProviders(driver));
  const inProgress = new Map();
  const additions = new Map();

  function company(tenantId) {
    const match = store.listProvisionings(owner).find(record => record.allocation.tenantId === tenantId && record.status === 'ready');
    if (!match) throw apiError('NOT_FOUND', 'Company unavailable.');
    return match;
  }

  function validateProfiles(input) {
    for (const id of new Set([input.modelProfileId, ...Object.values(input.roleModelProfileIds ?? {})])) {
      const profile = store.getModelProfile(id);
      if (!profile || !vault.available(profile.credentialRef)) throw apiError('VALIDATION_ERROR', 'Choose a valid model profile.');
    }
  }

  async function finishStaffing(kind, tenantId, operationKey, plan) {
    const { input, allocation } = plan;
    const { employeeId, agentId, desktopId, applications } = allocation;
    const appIds = input.apps;

    if (
      !Array.isArray(appIds) ||
      !isPlainObject(applications) ||
      Object.keys(applications).length !== appIds.length ||
      !appIds.every(appId => allowedHostApps.has(appId) && validBindingTriple(applications[appId])) ||
      !isNonEmptyId(employeeId) ||
      !isNonEmptyId(agentId) ||
      !isNonEmptyId(desktopId) ||
      !isNonEmptyId(allocation.positionId) ||
      !isNonEmptyId(allocation.unitId)
    ) {
      throw localizedApiError('PROVISIONING_CONFLICT', 'companies.invalidStaffingRecord');
    }

    const result = {
      unitId: allocation.unitId,
      positionId: allocation.positionId,
      employeeId,
      agentId,
    };

    if (plan.ready) return result;

    try {
      validateProfiles({ modelProfileId: input.modelProfileId });
      if (!appIds.includes('memory') && store.getInstallation(agentId, 'memory')) {
        throw apiError('PROVISIONING_CONFLICT', 'The original staffing allocation must not have extra apps.');
      }

      const displayName = kind === 'department' ? input.headName : input.name;
      for (const installationId of appIds) {
        const { incarnationId, grantId, principalId } = applications[installationId];
        const installed = store.ensureAgentBinding({
          tenantId,
          agentId,
          desktopId,
          name: displayName,
          instructions: '',
          ...(input.personality !== undefined && { personality: input.personality }),
          modelProfileId: input.modelProfileId,
          enabled: false,
          installationId,
          appDefinitionId: installationId,
          incarnationId,
          grantId,
          principalId,
        });
        if (!installed.enabled || installed.grantStatus !== 'active') {
          throw apiError('PROVISIONING_CONFLICT', 'The original installation is not currently authorized.');
        }
      }

      const binding = {
        tenantId,
        employeeId,
        agentId,
        installationId: 'office',
        incarnationId: applications.office.incarnationId,
        grantId: applications.office.grantId,
      };

      if (kind === 'department') {
        await office.createUnitWithStaff(tenantId, {
          operationKey: 'create-unit:' + agentId, deferAvailability:true,
          ...(input.parentUnitId !== undefined && { parentUnitId: input.parentUnitId }),
          unitId: allocation.unitId,
          name: input.name,
          ...(input.overview !== undefined && { overview: input.overview }),
          charterBody: input.charterBody,
          positionId: allocation.positionId,
          positionName: input.positionName,
          positionBrief: input.positionBrief,
          ...(input.roleKindId !== undefined && { roleKindId: input.roleKindId }),
          apps: appIds,
          employee: { employeeId, agentId, name: input.headName, profile: input.profile },
          binding,
        }, 'owner');
      } else if (kind === 'position') {
        await office.addPositionWithStaff(tenantId, {
          operationKey: 'add-position:' + agentId,
          unitId: allocation.unitId,
          positionId: allocation.positionId,
          name: input.positionName,
          brief: input.positionBrief,
          ...(input.roleKindId !== undefined && { roleKindId: input.roleKindId }),
          apps: appIds,
          employee: { employeeId, agentId, name: input.name, profile: input.profile },
          binding,
        });
      } else {
        await office.addEmployeeToPosition(tenantId, {
          operationKey: 'add-employee:' + agentId,
          positionId: allocation.positionId,
          employee: { employeeId, agentId, name: input.name, profile: input.profile },
          binding,
        });
      }

      store.completeStaffing(kind, tenantId, operationKey);
      if (kind==='department') {
        await office.publishStaffingRegistration(tenantId, {operationKey:'create-unit:'+agentId,
          ...result,binding,approvedApps:appIds});
        store.completeStaffing(kind,tenantId,operationKey,true);
      }
    } catch (error) {
      if (['VALIDATION_ERROR', 'INVALID_INPUT', 'HOST_INVALID_INPUT', 'INVALID_ORGANIZATION', 'NOT_FOUND', 'HOST_NOT_FOUND', 'CONFLICT'].includes(error?.code)) {
        throw localizedApiError('PROVISIONING_CONFLICT', 'companies.preservedRetry');
      }
      throw error;
    }

    events.invalidate(tenantId, ['overview', 'organization', 'governance_host']);
    return result;
  }

  async function staff(kind, tenantId, operationKey, input, makeAllocation) {
    company(tenantId);
    let allocation = store.staffingReservation(kind, tenantId, operationKey)?.allocation;
    if (!allocation) {
      validateProfiles({ modelProfileId: input.modelProfileId });
      allocation = makeAllocation();
    }
    const plan = store.reserveStaffing(kind, tenantId, operationKey, input, allocation);
    const key = JSON.stringify([kind, tenantId, operationKey]);
    if (!additions.has(key)) additions.set(key, finishStaffing(kind, tenantId, operationKey, plan).finally(() => additions.delete(key)));
    return additions.get(key);
  }

  async function provision(record) {
    const { operationKey, input, allocation } = record;
    if (!validCompanyAllocation(allocation)) {
      record = store.advanceProvisioning({
        principalId: owner,
        operationKey,
        stage: record.stage,
        status: 'failed',
        error: { code: 'PROVISIONING_CONFLICT', message: tHost('companies.invalidInitialAllocation'), messageKey: 'companies.invalidInitialAllocation', retryable: false },
      });
      return progress(record);
    }

    const { tenantId } = allocation;
    function advance(stage, status = 'in_progress', error = null) {
      record = store.advanceProvisioning({ principalId: owner, operationKey, stage, status, error });
    }

    try {
      validateProfiles(input);

      // 1. Bind Host agent identities and app allocations as pending-ready (enabled = false).
      for (const slot of employeeSlots) {
        const emp = allocation.employees[slot];
        const modelProfileId = input.roleModelProfileIds?.[slot] ?? input.modelProfileId;
        const appIds = slot === 'companyHead' ? ['office', 'memory'] : ['office'];
        for (const installationId of appIds) {
          const { incarnationId, grantId, principalId } = emp.applications[installationId];
          const installed = store.ensureAgentBinding({
            tenantId,
            agentId: emp.agentId,
            desktopId: emp.desktopId,
            name: input.employeeNames[slot],
            instructions: '',
            modelProfileId,
            enabled: false,
            installationId,
            appDefinitionId: installationId,
            incarnationId,
            grantId,
            principalId,
          });
          if (!installed.enabled || installed.grantStatus !== 'active') {
            throw apiError('PROVISIONING_CONFLICT', 'The provisioned installation is not active.');
          }
        }
      }

      // 2. Provision v20 Office tenant (3 units, 3 RoleKinds, 3 positions, 3 employees, head & acting assignments).
      await office.provisionTenant({
        operationKey,
        tenant: { tenantId, name: input.name, overview: input.overview, ...(input.timezone ? { timezone: input.timezone } : {}) },
        units: {
          root: { unitId: allocation.units.root },
          orgDesign: {
            unitId: allocation.units.orgDesign,
            ...(input.unitNames?.orgDesign ? { name: input.unitNames.orgDesign } : {}),
          },
          rapidResponse: {
            unitId: allocation.units.rapidResponse,
            ...(input.unitNames?.rapidResponse ? { name: input.unitNames.rapidResponse } : {}),
          },
        },
        roleKinds: {
          chiefRouter: { roleKindId: allocation.roleKinds.chiefRouter },
          departmentRouter: { roleKindId: allocation.roleKinds.departmentRouter },
          executor: { roleKindId: allocation.roleKinds.executor },
        },
        positions: {
          companyHead: { positionId: allocation.positions.companyHead },
          orgDesignHead: { positionId: allocation.positions.orgDesignHead },
          generalExecutor: { positionId: allocation.positions.generalExecutor },
        },
        employees: Object.fromEntries(
          employeeSlots.map(slot => [
            slot,
            {
              employeeId: allocation.employees[slot].employeeId,
              agentId: allocation.employees[slot].agentId,
              name: input.employeeNames[slot],
              profile: '',
            },
          ]),
        ),
      });
      if (!record.stage) advance('tenant_allocated');

      // 3. Configure Office installations for all 3 employees.
      for (const slot of employeeSlots) {
        const emp = allocation.employees[slot];
        await office.configureInstallation({
          tenantId,
          employeeId: emp.employeeId,
          agentId: emp.agentId,
          installationId: 'office',
          incarnationId: emp.applications.office.incarnationId,
          grantId: emp.applications.office.grantId,
        });
      }
      if (record.stage === 'tenant_allocated') advance('host_agents_bound');

      // 4. Verify complete readiness across Host and Office before enabling agents.
      const org = await office.readOrganization(tenantId);
      const activeEmployees = org.employees.filter(e => e.active);
      const allEmployeesPresent = employeeSlots.every(slot =>
        activeEmployees.some(
          e =>
            e.employeeId === allocation.employees[slot].employeeId &&
            e.agentId === allocation.employees[slot].agentId &&
            e.positionId === allocation.positions[slot],
        ),
      );
      const memoryOk = Boolean(store.getInstallation(allocation.employees.companyHead.agentId, 'memory')?.grantStatus === 'active');
      const noExtraMemory = ['orgDesignHead', 'generalExecutor'].every(
        slot => !store.getInstallation(allocation.employees[slot].agentId, 'memory'),
      );
      const officeOk = employeeSlots.every(slot => hasOfficeGrant(store, allocation.employees[slot].agentId));
      if (!allEmployeesPresent || !memoryOk || !noExtraMemory || !officeOk) {
        throw new Error('Provisioned company readiness check failed.');
      }

      record = store.advanceProvisioning({
        principalId: owner,
        operationKey,
        stage: 'office_ready',
        status: 'ready',
        enableAgentIds: employeeSlots.map(slot => allocation.employees[slot].agentId),
      });
      events.invalidate(tenantId);
    } catch {
      // Persist only a safe classification. A failed reply can follow a successful Office commit.
      advance(record.stage, 'unknown', { code: 'STORAGE_UNAVAILABLE', message: tHost('companies.continueAfterCheck'), messageKey: 'companies.continueAfterCheck' });
    }
    return progress(record);
  }

  return {
    company,
    async recoverDepartments(onlyTenant) {
      const failures=[];
      for (const record of store.listProvisionings(owner)) {
        const tenantId=record.allocation.tenantId;
        if (record.status!=='ready' || (onlyTenant && onlyTenant!==tenantId)) continue;
        for (const plan of store.unfinishedDepartments(tenantId)) {
          try { await staff('department',tenantId,plan.operationKey,plan.input,()=>plan.allocation); }
          catch (error) { failures.push({unitId:plan.allocation.unitId,code:error.code ?? 'UNAVAILABLE'}); }
        }
      }
      return failures;
    },
    supportsStaffingPositionBrief: true,
    async bootstrap() {
      const companies = await Promise.all(
        store.listProvisionings(owner).map(async record => {
          if (record.status !== 'ready') return companySummary(record);
          try {
            return companySummary(record, await office.readCompany(record.allocation.tenantId));
          } catch {
            return companySummary(record);
          }
        }),
      );
      const names = new Map(companies.filter(c => c.status === 'active').map(c => [c.tenantId, c.name]));
      const assignments = new Map();
      for (const {modelProfileId, tenantId, employeeCount} of store.listModelAssignments()) {
        if (!names.has(tenantId)) continue;
        if (!assignments.has(modelProfileId)) assignments.set(modelProfileId, []);
        assignments.get(modelProfileId).push({ name: names.get(tenantId), employeeCount });
      }
      const profiles = store.listModelProfiles().map(profile => publicProfile(profile, vault));
      return {
        hostOnline: true,
        hasValidModelProfile: profiles.some(profile => profile.status === 'valid'),
        supportsRoleModelProfileIds: true,
        managedNativeProviderIds,
        modelProviders: providerDirectory(managedNativeProviderIds, undefined, getCurrentLocale()),
        supportsV20Organization: true,
        modelProfiles: profiles,
        modelAssignments: Object.fromEntries(profiles.map(({profileId}) => [profileId, assignments.get(profileId) ?? []])),
        companies,
        asOf: now(),
      };
    },
    catalogModels({routeId}) {
      const route = catalogRoute(routeId);
      if (!supportsRoute(route, managedNativeProviderIds)) throw apiError('NOT_FOUND','Unknown model catalog.');
      return { models:route.models };
    },
    discoverModels(_p, _q, body) {
      if (body.apiKey === undefined && typeof body.sourceProfileId === 'string' && body.sourceProfileId.trim()) {
        const source = store.getModelProfile(body.sourceProfileId.trim());
        let sameUrl = false;
        try { sameUrl = Boolean(source && modelEndpoint(source.baseURL) === modelEndpoint(body.baseURL)); } catch { sameUrl = false; }
        if (!source || source.providerId !== body.providerId || !sameUrl || !vault.available(source.credentialRef)) {
          throw apiError('VALIDATION_ERROR', 'Saved provider credential does not match this endpoint.');
        }
        const apiKey = vault.resolve(source.credentialRef);
        return discoverModels({ providerId: body.providerId, baseURL: body.baseURL, apiKey }, fetch, managedNativeProviderIds);
      }
      return discoverModels(body, fetch, managedNativeProviderIds);
    },
    deleteModelProfile({ profileId }, _q, body) {
      const result = store.deleteModelProfile({ operationKey: body.operationKey, profileId });
      if (result.unreferencedCredentialRef) {
        try { vault.remove?.(result.unreferencedCredentialRef); } catch { /* leave unreferenced secret cleanup best-effort */ }
      }
      const hasValidModelProfile = store.listModelProfiles().some(profile => vault.available(profile.credentialRef));
      return { deleted: true, profileId: result.profileId, hasValidModelProfile, asOf: now() };
    },
    modelProfile(_p, _q, body) {
      const providerId = textField(body.providerId, 'provider ID', 100);
      let modelId = textField(body.modelId, 'model ID');
      const baseURL = modelEndpoint(textField(body.baseURL, 'provider URL', 2048));
      if (/[\u0000-\u001f\u007f]/.test(providerId + modelId)) throw apiError('VALIDATION_ERROR', 'Invalid model or provider ID.');
      const optional = {};
      if (body.profileId !== undefined) optional.profileId = textField(body.profileId, 'profile ID');
      if (body.label !== undefined) optional.label = textField(body.label, 'profile label');
      if (/[\u0000-\u001f\u007f]/.test((optional.profileId ?? '') + (optional.label ?? '')))
        throw apiError('VALIDATION_ERROR', 'Invalid profile ID or label.');
      const prior = optional.profileId && store.getModelProfile(optional.profileId);
      const priorKey = prior && vault.available(prior.credentialRef) ? vault.resolve(prior.credentialRef) : null;
      // Preserve the ID of an existing configuration during downgrade or key rotation.
      const unchanged = prior?.providerId === providerId && prior.modelId === modelId &&
        modelEndpoint(prior.baseURL) === baseURL;
      const route = profileRoute(providerId);
      if (!unchanged) {
        if (!supportsRoute(route,managedNativeProviderIds) || !validCatalogEndpoint(route,baseURL))
          throw apiError('VALIDATION_ERROR', 'Unsupported provider or endpoint.');
        modelId = catalogModelId(route,modelId);
        if (!modelId) throw apiError('VALIDATION_ERROR', 'Invalid model ID.');
      }
      const renameOnly = body.keepCredential === true;
      let reuseSourceRef = null;
      let reuseSourceKey = null;
      if (!renameOnly && body.apiKey === undefined && body.credentialSourceProfileId !== undefined) {
        const sourceId = textField(body.credentialSourceProfileId, 'credential source profile ID');
        const source = store.getModelProfile(sourceId);
        let sameUrl = false;
        try { sameUrl = Boolean(source && modelEndpoint(source.baseURL) === baseURL); } catch { sameUrl = false; }
        if (!source || source.providerId !== providerId || !sameUrl) {
          throw apiError('VALIDATION_ERROR', 'Saved provider credential does not match this endpoint.');
        }
        if (!vault.available(source.credentialRef)) {
          throw apiError('CREDENTIAL_UNAVAILABLE', 'The configured model credential is unavailable.');
        }
        reuseSourceRef = source.credentialRef;
        reuseSourceKey = vault.resolve(source.credentialRef);
      }
      if (!renameOnly && !reuseSourceRef && (typeof body.apiKey !== 'string' || !/^[!-~]{1,32768}$/.test(body.apiKey)))
        throw apiError('VALIDATION_ERROR', 'Invalid model credential.');
      // Public profile fields and operation keys must never contain a pasted credential.
      const metadata = [providerId, baseURL, modelId, optional.label, optional.profileId, body.operationKey];
      if (body.reasoningEfforts!==undefined) {
        validateEfforts(providerId,body.reasoningEfforts);
        optional.reasoningEfforts=body.reasoningEfforts;
        metadata.push(...Object.values(body.reasoningEfforts??{}));
      }
      if ([priorKey, body.apiKey, reuseSourceKey].some(key => typeof key === 'string' && metadata.some(field => field?.includes(key))))
        throw apiError('VALIDATION_ERROR', 'Invalid model metadata.');
      if (body.expectedRevision !== undefined || body.expectedLabel !== undefined) {
        if (!prior || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 1 ||
            typeof body.expectedLabel !== 'string') throw apiError('VALIDATION_ERROR', 'Invalid profile edit.');
        optional.expectedRevision = body.expectedRevision;
        optional.expectedLabel = body.expectedLabel;
      }
      if (renameOnly && (!optional.expectedRevision || body.apiKey !== undefined || prior.providerId !== providerId ||
          prior.modelId !== modelId || modelEndpoint(prior.baseURL) !== baseURL || !priorKey)) {
        throw apiError('VALIDATION_ERROR', 'Only an existing profile label can change without a key.');
      }
      const effectiveInputKey = reuseSourceKey ?? body.apiKey;
      const sameCredentialAs =
        !renameOnly && priorKey && priorKey === effectiveInputKey
          ? prior.credentialRef
          : (prior && reuseSourceRef && prior.credentialRef === reuseSourceRef ? prior.credentialRef : null);
      const operationRef = modelCredentialRef(body.operationKey);
      if (prior && !renameOnly && !vault.available(operationRef)) {
        if (optional.expectedRevision && (prior.revision !== optional.expectedRevision || prior.label !== optional.expectedLabel))
          throw apiError('REVISION_CONFLICT', 'Model profile changed.');
        store.checkModelProfileEdit({
          profileId: prior.profileId,
          providerId,
          modelId,
          baseURL,
          credentialRef: sameCredentialAs ?? reuseSourceRef ?? operationRef,
          reasoningEfforts:optional.reasoningEfforts,
        });
      }
      const credentialRef = renameOnly ? prior.credentialRef : (reuseSourceRef ?? vault.put(body.operationKey, body.apiKey));
      const record = store.putModelProfile(
        { operationKey: body.operationKey, providerId, modelId, baseURL, credentialRef, ...optional },
        sameCredentialAs,
      );
      return { profile: publicProfile(record, vault), hasValidModelProfile: true, asOf: now() };
    },
    createCompany(_p, _q, body) {
      const { operationKey } = body;
      const input = inputForCompany(body);
      const prior = store.getProvisioning(owner, operationKey);
      if (!prior) validateProfiles(input);
      const record = store.beginProvisioning({ principalId: owner, operationKey, input, allocation: prior?.allocation ?? allocate() });
      if (['ready', 'failed'].includes(record.status)) return progress(record);
      if (!inProgress.has(operationKey)) {
        if (prior && record.input.roleModelProfileIds) validateProfiles(record.input);
        inProgress.set(operationKey, provision(record).finally(() => inProgress.delete(operationKey)));
      }
      return inProgress.get(operationKey);
    },
    async createDepartment({ tenantId }, _q, body) {
      const { operationKey, name, overview, charterBody, parentUnitId, headName, positionName, positionBrief, modelProfileId, roleKindId, apps, profile, personality } = body;
      if (Object.hasOwn(body, 'skills')) throw apiError('VALIDATION_ERROR', 'Position skills are no longer supported.');
      const workspace = company(tenantId);
      const cleanName = textField(name, 'unit name', 240);
      const cleanCharter = textField(charterBody, 'unit charter', 16384);
      const cleanHead = textField(headName, 'head name', 200);
      const cleanPosName = textField(positionName, 'position name', 200);
      const cleanPosBrief = textField(positionBrief, 'position brief', 8192);
      const cleanModel = textField(modelProfileId === undefined ? staffingModels(workspace.input).router : modelProfileId, 'model profile ID');
      const cleanOverview = overview !== undefined ? optionalPlainText(overview, 'unit overview', 8192) : undefined;
      const cleanParent = parentUnitId !== undefined ? textField(parentUnitId, 'parent unit ID') : undefined;
      const cleanRoleKind = roleKindId !== undefined ? textField(roleKindId, 'RoleKind ID') : undefined;
      const cleanApps = normalizeApps(apps, ['office']);
      const cleanProfile = optionalPlainText(profile ?? '', 'employee profile', 8192);
      const cleanPersonality = optionalPersonality(personality);

      if (!store.staffingReservation('department', tenantId, operationKey)) {
        const org = await office.readOrganization(tenantId);
        if (cleanParent !== undefined && !org.orgUnits.some(u => u.active && u.unitId === cleanParent)) {
          throw apiError('NOT_FOUND', 'Parent org unit unavailable.');
        }
        if (cleanRoleKind !== undefined && !org.roleKinds.some(r => r.active && r.roleKindId === cleanRoleKind)) {
          throw apiError('NOT_FOUND', 'RoleKind unavailable.');
        }
      }

      return staff(
        'department',
        tenantId,
        operationKey,
        {
          name: cleanName,
          ...(cleanOverview !== undefined && { overview: cleanOverview }),
          charterBody: cleanCharter,
          ...(cleanParent !== undefined && { parentUnitId: cleanParent }),
          headName: cleanHead,
          positionName: cleanPosName,
          positionBrief: cleanPosBrief,
          modelProfileId: cleanModel,
          ...(cleanRoleKind !== undefined && { roleKindId: cleanRoleKind }),
          apps: cleanApps,
          profile: cleanProfile,
          ...(cleanPersonality !== undefined && { personality: cleanPersonality }),
        },
        () => ({
          unitId: randomUUID(),
          positionId: randomUUID(),
          employeeId: randomUUID(),
          agentId: randomUUID(),
          desktopId: randomUUID(),
          applications: appBindings(cleanApps),
        }),
      );
    },
    async addExecutor({ tenantId }, _q, body) {
      const { operationKey, unitId, positionId, name, positionName, positionBrief, modelProfileId, roleKindId, apps, profile, personality } = body;
      if (Object.hasOwn(body, 'skills')) throw apiError('VALIDATION_ERROR', 'Position skills are no longer supported.');
      const workspace = company(tenantId);
      const cleanName = textField(name, 'employee name', 200);
      const cleanModel = textField(modelProfileId === undefined ? staffingModels(workspace.input).executor : modelProfileId, 'model profile ID');
      const cleanProfile = optionalPlainText(profile ?? '', 'employee profile', 8192);
      const cleanPersonality = optionalPersonality(personality);

      if (positionId !== undefined) {
        if ([unitId, positionName, positionBrief, roleKindId, apps].some(v => v !== undefined)) {
          throw apiError('VALIDATION_ERROR', 'Choose either an existing positionId or a new position definition, not both.');
        }
        const cleanPosId = textField(positionId, 'position ID');
        const prior = store.staffingReservation('employee', tenantId, operationKey);
        let posApps = prior?.input?.apps;
        let resolvedUnitId = prior?.allocation?.unitId;
        if (!prior) {
          const org = await office.readOrganization(tenantId);
          const pos = org.positions.find(p => p.active && p.positionId === cleanPosId);
          const unit = pos && org.orgUnits.find(u => u.active && u.unitId === pos.unitId);
          if (!pos || !unit) throw apiError('NOT_FOUND', 'Position unavailable.');
          posApps = normalizeApps(pos.apps, ['office']);
          resolvedUnitId = unit.unitId;
        }
        return staff(
          'employee',
          tenantId,
          operationKey,
          {
            positionId: cleanPosId,
            name: cleanName,
            modelProfileId: cleanModel,
            apps: posApps,
            profile: cleanProfile,
            ...(cleanPersonality !== undefined && { personality: cleanPersonality }),
          },
          () => ({
            unitId: resolvedUnitId,
            positionId: cleanPosId,
            employeeId: randomUUID(),
            agentId: randomUUID(),
            desktopId: randomUUID(),
            applications: appBindings(posApps),
          }),
        );
      }

      const cleanUnitId = textField(unitId, 'org unit ID');
      const cleanPosName = textField(positionName, 'position name', 200);
      const cleanPosBrief = textField(positionBrief, 'position brief', 8192);
      const cleanRoleKind = roleKindId !== undefined ? textField(roleKindId, 'RoleKind ID') : undefined;
      const cleanApps = normalizeApps(apps, ['office']);

      if (!store.staffingReservation('position', tenantId, operationKey)) {
        const org = await office.readOrganization(tenantId);
        if (!org.orgUnits.some(u => u.active && u.unitId === cleanUnitId)) {
          throw apiError('NOT_FOUND', 'Choose an active org unit.');
        }
        if (cleanRoleKind !== undefined && !org.roleKinds.some(r => r.active && r.roleKindId === cleanRoleKind)) {
          throw apiError('NOT_FOUND', 'RoleKind unavailable.');
        }
      }

      return staff(
        'position',
        tenantId,
        operationKey,
        {
          unitId: cleanUnitId,
          name: cleanName,
          positionName: cleanPosName,
          positionBrief: cleanPosBrief,
          modelProfileId: cleanModel,
          ...(cleanRoleKind !== undefined && { roleKindId: cleanRoleKind }),
          apps: cleanApps,
          profile: cleanProfile,
          ...(cleanPersonality !== undefined && { personality: cleanPersonality }),
        },
        () => ({
          unitId: cleanUnitId,
          positionId: randomUUID(),
          employeeId: randomUUID(),
          agentId: randomUUID(),
          desktopId: randomUUID(),
          applications: appBindings(cleanApps),
        }),
      );
    },
    provisioning({ operationKey }) {
      const record = store.getProvisioning(owner, operationKey);
      if (!record) throw apiError('NOT_FOUND', 'Provisioning operation unavailable.');
      return progress(record);
    },
    authorizeTenant: company,
  };
}
