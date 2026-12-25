import type {
  CompanySummary, EmployeeModelSwitch, EmployeeProfileSummary, EmployeeRole,
  ModelProfileSummary, OrganizationSnapshot, RequestModelSwitchInput, WorkspaceLauncherSummary,
} from '../contracts/api';
import { createOperationKey } from '../services/local-api-client';

export type RoleModels = { fast: string; thinking: string };
type Binding = { profileId: string; revision: number; manual: boolean };

// The host stores individual bindings. Keep only profile IDs and their provenance here.
const key = (tenant: string, employee?: string) => JSON.stringify(['workbench-models-v1', tenant, employee]);
function read(tenant: string, employee?: string) {
  try { return JSON.parse(localStorage.getItem(key(tenant, employee)) ?? 'null'); }
  catch { return null; }
}

export function roleModels(company: CompanySummary, summary?: WorkspaceLauncherSummary): RoleModels {
  const saved = read(company.tenantId);
  if (typeof saved?.fast === 'string' && saved.fast && typeof saved.thinking === 'string') return saved;
  const fast = company.staffingModels?.executor ?? summary?.executionModel?.profileId ?? '';
  const planning = company.staffingModels?.router ?? summary?.planningModel?.profileId;
  return { fast, thinking: planning && planning !== fast ? planning : '' };
}

export function saveDefaults(tenant: string, models: RoleModels) {
  if (!models.fast) throw new Error('Missing fast model');
  localStorage.setItem(key(tenant), JSON.stringify(models));
}

export function defaultFor(models: RoleModels, role: EmployeeRole) {
  return role === 'executor' ? models.fast : models.thinking || models.fast;
}

export function rememberBinding(tenant: string, employee: string, binding: Binding) {
  localStorage.setItem(key(tenant, employee), JSON.stringify(binding));
}

export function isManual(tenant: string, employee: string, state: EmployeeModelSwitch, previous: string) {
  const record: Binding | null = read(tenant, employee);
  const selected = state.targetProfileId ?? state.currentProfileId;
  if (record?.manual) return true;
  if (record?.revision === state.switchRevision && record.profileId === selected && record.manual === false) return false;
  // A decision from another client or a pre-existing nonstandard assignment is protected.
  return state.switchRevision !== 0 || !previous || selected !== previous;
}

export function switchInput(state: EmployeeModelSwitch, target: ModelProfileSummary): RequestModelSwitchInput {
  if (!target.configurationRevision || target.status !== 'valid') throw new Error('Unavailable model');
  return {
    operationKey: createOperationKey(), expectedControlRevision: state.controlRevision,
    expectedSwitchRevision: state.switchRevision, currentProfileId: state.currentProfileId,
    currentProfileRevision: state.currentProfileRevision, modelProfileId: target.profileId,
    expectedProfileRevision: target.configurationRevision, reasoningEffort: target.defaultEffort,
  };
}

export function activeMembers(org: OrganizationSnapshot) {
  const people = [org.chief, ...(org.employees ?? []), ...org.departments.flatMap(d => [d.router, ...d.executors]),
    ...org.unassignedOrInactiveEmployees];
  return [...new Map(people.filter((p): p is EmployeeProfileSummary => p?.employmentStatus === 'active')
    .map(p => [p.employeeId, p])).values()];
}
