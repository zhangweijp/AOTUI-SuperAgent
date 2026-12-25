import type {
  BootstrapStatusResponse,
  ModelProfileSummary,
  ModelProtocol,
  ModelProvider,
  ModelProviderRoute,
  ReasoningMap,
} from '../../../contracts/api';
import { draftModelId } from '../model-settings';

const STORAGE_PREFIX = 'human-console:v1';
const CUSTOM_META_KEY = `${STORAGE_PREFIX}:model-custom-provider-meta`;
const MODEL_ORDER_KEY = `${STORAGE_PREFIX}:model-library-order`;

const CAPACITY_PATTERN = /^(\d+(?:\.\d+)?)([km])?$/i;
const CAPACITY_SCALE = { k: 1_000, m: 1_000_000 } as const;

export const CUSTOM_ROUTE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export interface CustomProviderMeta {
  customId?: string;
  displayName?: string;
}

export interface ProviderGroup {
  key: string;
  providerId: string;
  catalogProvider?: ModelProvider;
  route?: ModelProviderRoute;
  displayName: string;
  customRouteId?: string;
  baseURL: string;
  isCustom: boolean;
  profiles: ModelProfileSummary[];
  allValid: boolean;
  anyInvalid: boolean;
  sourceProfileId?: string;
  assignedEmployees: number;
  removable: boolean;
}

export interface EditableModelRow {
  profileId?: string;
  configurationRevision?: number;
  originalLabel?: string;
  originalModelId?: string;
  originalReasoningEfforts?: ReasoningMap | false;
  id: string;
  name: string;
  contextWindow?: number;
  maxTokens?: number;
  input?: string[];
  reasoningEfforts?: ReasoningMap | false;
  status?: 'valid' | 'invalid_or_revoked';
}

export type ModelRowFailureField = 'id' | 'name' | 'reasoning';
export type ModelRowFailureKey = 'idRequired' | 'idDuplicate' | 'idInvalid' | 'reasoningNeedsLevel';
export type ModelRowFailures = ReadonlyMap<ModelRowFailureField, ModelRowFailureKey>;

export function normalizeEndpointKey(url?: string | null): string {
  return (url ?? '').trim().replace(/\/+$/, '');
}

export function isCustomRouteId(providerId: string, providers: readonly ModelProvider[]): boolean {
  if (providerId === 'compatible' || providerId.startsWith('compatible:')) return true;
  return !providers.some((provider) => provider.routes.some((route) => route.id === providerId));
}

export function protocolRouteIdForCustom(protocol: ModelProtocol): string {
  return protocol === 'chat' ? 'compatible' : `compatible:${protocol}`;
}

export function parseCapacity(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) return undefined;
  const match = CAPACITY_PATTERN.exec(trimmed);
  if (match === null) return Number.NaN;
  const suffix = match[2]?.toLowerCase();
  const scale = suffix === 'k' || suffix === 'm' ? CAPACITY_SCALE[suffix] : 1;
  const scaled = Number(match[1]) * scale;
  const rounded = Math.round(scaled);
  return Math.abs(scaled - rounded) < 1e-6 ? rounded : scaled;
}

export function formatCapacity(value: number): string {
  if (!Number.isInteger(value) || value <= 0) return String(value);
  if (value % CAPACITY_SCALE.m === 0) return `${String(value / CAPACITY_SCALE.m)}M`;
  if (value % CAPACITY_SCALE.k === 0) return `${String(value / CAPACITY_SCALE.k)}K`;
  return String(value);
}

function readJsonRecord<T>(key: string): Record<string, T> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, T>;
  } catch {
    return {};
  }
}

function writeJsonRecord<T>(key: string, value: Record<string, T>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore restricted storage environments.
  }
}

export function readCustomProviderMeta(): Record<string, CustomProviderMeta> {
  return readJsonRecord<CustomProviderMeta>(CUSTOM_META_KEY);
}

export function writeCustomProviderMeta(key: string, meta: CustomProviderMeta | null): void {
  const current = readCustomProviderMeta();
  if (meta === null) {
    delete current[key];
  } else {
    current[key] = meta;
  }
  writeJsonRecord(CUSTOM_META_KEY, current);
}

export function readModelOrder(): Record<string, string[]> {
  return readJsonRecord<string[]>(MODEL_ORDER_KEY);
}

export function writeModelOrder(groupKey: string, modelIds: string[]): void {
  const current = readModelOrder();
  current[groupKey] = modelIds;
  writeJsonRecord(MODEL_ORDER_KEY, current);
}

export function providerGroupKey(providerId: string, baseURL?: string | null): string {
  return `${providerId}::${normalizeEndpointKey(baseURL)}`;
}

export function countAssignedEmployees(
  profileId: string,
  assignments?: BootstrapStatusResponse['modelAssignments'],
): number {
  if (!assignments) return 0;
  const rows = assignments[profileId];
  if (!rows?.length) return 0;
  return rows.reduce((sum, item) => sum + item.employeeCount, 0);
}

export function groupModelProfiles(
  profiles: readonly ModelProfileSummary[],
  providers: readonly ModelProvider[],
  assignments?: BootstrapStatusResponse['modelAssignments'],
  customMeta: Readonly<Record<string, CustomProviderMeta>> = {},
  modelOrder: Readonly<Record<string, readonly string[]>> = {},
): ProviderGroup[] {
  const providerOrder = new Map<string, number>();
  providers.forEach((p, idx) => providerOrder.set(p.id, idx));

  const buckets = new Map<string, {
    key: string;
    providerId: string;
    baseURL: string;
    profiles: ModelProfileSummary[];
  }>();

  for (const profile of profiles) {
    const baseURL = normalizeEndpointKey(profile.baseURL);
    const key = providerGroupKey(profile.providerId, baseURL);
    const existing = buckets.get(key);
    if (existing) {
      existing.profiles.push(profile);
    } else {
      buckets.set(key, { key, providerId: profile.providerId, baseURL, profiles: [profile] });
    }
  }

  const groups: ProviderGroup[] = [];
  for (const bucket of buckets.values()) {
    const catalogProvider = providers.find((p) => p.routes.some((r) => r.id === bucket.providerId));
    const route = catalogProvider?.routes.find((r) => r.id === bucket.providerId);
    const isCustom = isCustomRouteId(bucket.providerId, providers);
    const meta = customMeta[bucket.key];

    const preferredOrder = modelOrder[bucket.key] ?? [];
    const orderIndex = new Map<string, number>();
    preferredOrder.forEach((id, idx) => orderIndex.set(id, idx));
    const sortedProfiles = [...bucket.profiles].sort((a, b) => {
      const ia = orderIndex.get(a.modelId);
      const ib = orderIndex.get(b.modelId);
      if (ia !== undefined && ib !== undefined) return ia - ib;
      if (ia !== undefined) return -1;
      if (ib !== undefined) return 1;
      return a.modelId.localeCompare(b.modelId);
    });

    const assignedEmployees = sortedProfiles.reduce(
      (sum, p) => sum + countAssignedEmployees(p.profileId, assignments),
      0,
    );
    const allValid = sortedProfiles.length > 0 && sortedProfiles.every((p) => p.status === 'valid');
    const anyInvalid = sortedProfiles.some((p) => p.status !== 'valid');
    const firstValid = sortedProfiles.find((p) => p.status === 'valid');
    const hostFallback = (() => {
      try {
        return bucket.baseURL ? new URL(bucket.baseURL).host : bucket.providerId;
      } catch {
        return bucket.providerId;
      }
    })();

    const displayName = meta?.displayName?.trim()
      || (isCustom ? hostFallback : catalogProvider?.name ?? bucket.providerId);

    groups.push({
      key: bucket.key,
      providerId: bucket.providerId,
      catalogProvider,
      route,
      displayName,
      customRouteId: meta?.customId?.trim() || undefined,
      baseURL: bucket.baseURL,
      isCustom,
      profiles: sortedProfiles,
      allValid,
      anyInvalid,
      sourceProfileId: firstValid?.profileId,
      assignedEmployees,
      removable: assignedEmployees === 0,
    });
  }

  return groups.sort((a, b) => {
    const aDeepSeek = a.catalogProvider?.id === 'deepseek';
    const bDeepSeek = b.catalogProvider?.id === 'deepseek';
    if (aDeepSeek !== bDeepSeek) return aDeepSeek ? -1 : 1;
    if (a.isCustom !== b.isCustom) return a.isCustom ? 1 : -1;
    const aOrder = a.catalogProvider ? (providerOrder.get(a.catalogProvider.id) ?? 9999) : 9999;
    const bOrder = b.catalogProvider ? (providerOrder.get(b.catalogProvider.id) ?? 9999) : 9999;
    if (aOrder !== bOrder) return aOrder - bOrder;
    return a.displayName.localeCompare(b.displayName);
  });
}

export function profileToEditableRow(profile: ModelProfileSummary): EditableModelRow {
  return {
    profileId: profile.profileId,
    configurationRevision: profile.configurationRevision,
    originalLabel: profile.label,
    originalModelId: profile.modelId,
    originalReasoningEfforts: profile.reasoningEfforts,
    id: profile.modelId,
    name: profile.label === profile.modelId ? '' : profile.label,
    reasoningEfforts: profile.reasoningEfforts,
    status: profile.status,
  };
}

export function validateEditableModels(
  rows: readonly EditableModelRow[],
  route?: ModelProviderRoute,
): {
  perRow: ModelRowFailures[];
  firstFailure: { index: number; field: ModelRowFailureField; key: ModelRowFailureKey } | null;
} {
  const seen = new Set<string>();
  const perRow: ModelRowFailures[] = [];
  let firstFailure: { index: number; field: ModelRowFailureField; key: ModelRowFailureKey } | null = null;

  rows.forEach((row, index) => {
    const failures = new Map<ModelRowFailureField, ModelRowFailureKey>();
    const trimmed = row.id.trim();
    if (!trimmed) {
      failures.set('id', 'idRequired');
    } else if (seen.has(trimmed)) {
      failures.set('id', 'idDuplicate');
    } else {
      seen.add(trimmed);
      if (!row.profileId && route && !draftModelId(route.id, trimmed, route.protocol)) {
        failures.set('id', 'idInvalid');
      }
    }

    if (row.reasoningEfforts && typeof row.reasoningEfforts === 'object') {
      const keys = Object.keys(row.reasoningEfforts);
      if (!keys.some((k) => k !== 'off')) {
        failures.set('reasoning', 'reasoningNeedsLevel');
      }
    }

    if (!firstFailure && failures.size > 0) {
      const [[field, key]] = failures.entries();
      firstFailure = { index, field, key };
    }
    perRow.push(failures);
  });

  return { perRow, firstFailure };
}
