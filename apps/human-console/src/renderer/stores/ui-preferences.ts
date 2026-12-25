import { create } from 'zustand';
import type { LocalePreference, ThemePreference } from '../../shared/bridge';
import { isLocalePreference } from '../../shared/i18n/locales';
import type { SendChiefMessageInput } from '../contracts/api';
import { isStaffingPositionBrief, type AddExecutorInput, type CompanyKnowledgeReleaseInput, type ConfirmRouterHandoffInput, type CreateCompanyInput, type CreateDepartmentInput, type RestoreModelCutoverInput, type StageModelCutoverInput, type TransferExecutorInput } from '../contracts/api';

export type MainTab =
  | 'chief'
  | 'conversations'
  | 'tasks'
  | 'organization'
  | 'models'
  | 'governance';

export type LauncherView = 'hub' | 'wizard' | 'workspace' | 'models';

export type ChiefFloatingMode = 'orb' | 'panel';

export interface FloatingPosition {
  x: number;
  y: number;
}

export type PendingProvisioningDraft = CreateCompanyInput & { initialSetup?: true };
export type PendingStaffingDraft = { tenantId: string } & (
  { kind: 'executor' } & AddExecutorInput | { kind: 'department' } & CreateDepartmentInput
);

const STORAGE_PREFIX = 'human-console:v1';
const staffingKeys = {
  executor: STORAGE_PREFIX + ':pending-executor',
  department: STORAGE_PREFIX + ':pending-department',
};

export function pinnedConversationsStorageKey(tenantId: string): string {
  return `${STORAGE_PREFIX}:tenant:${tenantId}:pinned-conversations`;
}

export function readPinnedConversations(
  tenantId: string,
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined'
    ? localStorage
    : undefined,
): string[] {
  if (!storage || !tenantId) return [];
  try {
    const raw = storage.getItem(pinnedConversationsStorageKey(tenantId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string');
  } catch {
    return [];
  }
}

export function writePinnedConversations(
  tenantId: string,
  ids: string[],
  storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined'
    ? localStorage
    : undefined,
): void {
  if (!storage || !tenantId) return;
  try {
    storage.setItem(pinnedConversationsStorageKey(tenantId), JSON.stringify(Array.from(new Set(ids))));
  } catch {
    // 忽略受限环境存储异常
  }
}

function readStoredString(key: string): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStoredString(key: string, value: string | null): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    if (value === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, value);
    }
    return true;
  } catch {
    return false;
  }
}

type ModelCutoverScope = { tenantId: string; employeeId: string; agentId: string };

export type PendingModelCutover = ModelCutoverScope & { fromProfileId: string } & (
  { kind: 'stage'; input: StageModelCutoverInput } |
  { kind: 'restore'; input: RestoreModelCutoverInput; originalModelProfileId?: string }
);

function cutoverDraftKey({ tenantId, employeeId }: ModelCutoverScope) {
  return `${STORAGE_PREFIX}:tenant:${encodeURIComponent(tenantId)}:employee:${encodeURIComponent(employeeId)}:pending-model-cutover`;
}

const cutoverId = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 200 && !value.includes('\0');

export function readModelCutoverDraft(scope: ModelCutoverScope): PendingModelCutover | null {
  try {
    const raw = readStoredString(cutoverDraftKey(scope));
    if (!raw) return null;
    const { tenantId, employeeId, agentId, kind, fromProfileId, originalModelProfileId, input } = JSON.parse(raw);
    if (scope.tenantId !== tenantId || scope.employeeId !== employeeId || scope.agentId !== agentId ||
        !cutoverId(fromProfileId) || !cutoverId(input?.operationKey) ||
        !Number.isSafeInteger(input.expectedControlRevision) || input.expectedControlRevision < 1) return null;
    const identity = { ...scope, fromProfileId };
    const fixed = { operationKey: input.operationKey, expectedControlRevision: input.expectedControlRevision };
    if (kind === 'stage' && cutoverId(input.modelProfileId) && input.modelProfileId !== fromProfileId &&
        Number.isSafeInteger(input.expectedProfileRevision) && input.expectedProfileRevision > 0) {
      return { ...identity, kind, input: { ...fixed, modelProfileId: input.modelProfileId, expectedProfileRevision: input.expectedProfileRevision } };
    }
    if (kind === 'restore' && (originalModelProfileId === undefined ||
      cutoverId(originalModelProfileId) && originalModelProfileId !== fromProfileId)) {
      return { ...identity, kind, input: fixed, ...(originalModelProfileId !== undefined && { originalModelProfileId }) };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveModelCutoverDraft(draft: PendingModelCutover): boolean {
  const { tenantId, employeeId, agentId, fromProfileId, kind, input: { operationKey, expectedControlRevision } } = draft;
  const key = cutoverDraftKey(draft);
  if (readStoredString(key) !== null) return false;
  const base = { tenantId, employeeId, agentId, fromProfileId, kind, input: { operationKey, expectedControlRevision } };
  return writeStoredString(key, JSON.stringify(draft.kind === 'stage' ? {
    ...base, input: { ...base.input, modelProfileId: draft.input.modelProfileId, expectedProfileRevision: draft.input.expectedProfileRevision },
  } : { ...base, originalModelProfileId: draft.originalModelProfileId }));
}

export function clearModelCutoverDraft(draft: PendingModelCutover): boolean {
  const current = readModelCutoverDraft(draft);
  return current?.input.operationKey === draft.input.operationKey && writeStoredString(cutoverDraftKey(draft), null);
}

function modelValidationKey({ tenantId, employeeId, agentId }: ModelCutoverScope) {
  return `${STORAGE_PREFIX}:model-validation:${JSON.stringify([tenantId, employeeId, agentId])}`;
}

export function modelValidationAttempted(scope: ModelCutoverScope, modelProfileId: string, controlRevision: number): boolean {
  return readStoredString(modelValidationKey(scope)) === JSON.stringify([modelProfileId, controlRevision]);
}

export function markModelValidationAttempt(scope: ModelCutoverScope, modelProfileId: string, controlRevision: number): boolean {
  if (modelValidationAttempted(scope, modelProfileId, controlRevision)) return false;
  return writeStoredString(modelValidationKey(scope), JSON.stringify([modelProfileId, controlRevision]));
}

export type PendingCompanyKnowledgeRelease = CompanyKnowledgeReleaseInput & { tenantId: string; knowledgeId: string };

function knowledgeDraftKey(tenantId: string) {
  return `${STORAGE_PREFIX}:tenant:${encodeURIComponent(tenantId)}:pending-company-knowledge`;
}

export function readCompanyKnowledgeDraft(tenantId: string): PendingCompanyKnowledgeRelease | null {
  try {
    const raw = readStoredString(knowledgeDraftKey(tenantId));
    if (!raw) return null;
    const { tenantId: storedTenant, knowledgeId, operationKey, expectedRevision, publishedVersion } = JSON.parse(raw);
    if (storedTenant !== tenantId ||
        ![knowledgeId, operationKey].every(value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 200 && !value.includes('\0')) ||
        ![expectedRevision, publishedVersion].every(value => Number.isSafeInteger(value) && value > 0)) return null;
    return { tenantId, knowledgeId, operationKey, expectedRevision, publishedVersion };
  } catch {
    return null;
  }
}

export function saveCompanyKnowledgeDraft({ tenantId, knowledgeId, operationKey, expectedRevision, publishedVersion }: PendingCompanyKnowledgeRelease): boolean {
  return writeStoredString(knowledgeDraftKey(tenantId), JSON.stringify({ tenantId, knowledgeId, operationKey, expectedRevision, publishedVersion }));
}

export function clearCompanyKnowledgeDraft(draft: PendingCompanyKnowledgeRelease): boolean {
  const current = readCompanyKnowledgeDraft(draft.tenantId);
  if (current?.operationKey !== draft.operationKey) return false;
  return writeStoredString(knowledgeDraftKey(draft.tenantId), null);
}

export type PendingExecutorTransfer = TransferExecutorInput & { tenantId: string; employeeId: string };

function transferDraftKey(tenantId: string) {
  return `${STORAGE_PREFIX}:tenant:${encodeURIComponent(tenantId)}:pending-executor-transfer`;
}

export function readExecutorTransferDraft(tenantId: string): PendingExecutorTransfer | null {
  try {
    const raw = readStoredString(transferDraftKey(tenantId));
    if (!raw) return null;
    const { tenantId: storedTenant, employeeId, operationKey, departmentId, expectedRevision, planTaskId,
      expectedPlanRevision } = JSON.parse(raw);
    if (storedTenant !== tenantId ||
        ![employeeId, operationKey, departmentId, planTaskId].every(value => typeof value === 'string' &&
          value.trim() === value && value.length > 0 && value.length <= 200 && !/[\x00-\x1f]/.test(value)) ||
        ![expectedRevision, expectedPlanRevision].every(value => Number.isSafeInteger(value) && value > 0)) return null;
    return { tenantId, employeeId, operationKey, departmentId, expectedRevision, planTaskId, expectedPlanRevision };
  } catch {
    return null;
  }
}

export function saveExecutorTransferDraft({ tenantId, employeeId, operationKey, departmentId, expectedRevision, planTaskId,
  expectedPlanRevision }: PendingExecutorTransfer): boolean {
  return writeStoredString(transferDraftKey(tenantId),
    JSON.stringify({ tenantId, employeeId, operationKey, departmentId, expectedRevision, planTaskId, expectedPlanRevision }));
}

export function clearExecutorTransferDraft(draft: PendingExecutorTransfer): boolean {
  if (readExecutorTransferDraft(draft.tenantId)?.operationKey !== draft.operationKey) return false;
  return writeStoredString(transferDraftKey(draft.tenantId), null);
}

export type PendingRouterHandoff = ConfirmRouterHandoffInput & { tenantId: string; taskId: string };

function routerHandoffDraftKey(tenantId: string) {
  return STORAGE_PREFIX + ':tenant:' + encodeURIComponent(tenantId) + ':pending-router-handoff';
}

function exactRouterHandoffDraft({ tenantId, taskId, operationKey, departmentId, taskRevision, submissionId,
  documentVersion, outgoingEmployeeId, outgoingRevision, incomingEmployeeId, incomingRevision }: PendingRouterHandoff): PendingRouterHandoff {
  return { tenantId, taskId, operationKey, departmentId, taskRevision, submissionId, documentVersion, outgoingEmployeeId,
    outgoingRevision, incomingEmployeeId, incomingRevision };
}

export function readRouterHandoffDraft(tenantId: string): PendingRouterHandoff | null {
  try {
    const raw = readStoredString(routerHandoffDraftKey(tenantId));
    if (!raw) return null;
    const draft = exactRouterHandoffDraft(JSON.parse(raw));
    return draft.tenantId === tenantId && draft.outgoingEmployeeId !== draft.incomingEmployeeId &&
      [draft.taskId, draft.operationKey, draft.departmentId, draft.submissionId, draft.outgoingEmployeeId, draft.incomingEmployeeId].every(cutoverId) &&
      [draft.taskRevision, draft.documentVersion, draft.outgoingRevision, draft.incomingRevision]
        .every(value => Number.isSafeInteger(value) && value > 0) ? draft : null;
  } catch {
    return null;
  }
}

export function saveRouterHandoffDraft(draft: PendingRouterHandoff): boolean {
  const key = routerHandoffDraftKey(draft.tenantId);
  return readStoredString(key) === null && writeStoredString(key, JSON.stringify(exactRouterHandoffDraft(draft)));
}

export function clearRouterHandoffDraft(draft: PendingRouterHandoff): boolean {
  return readRouterHandoffDraft(draft.tenantId)?.operationKey === draft.operationKey &&
    writeStoredString(routerHandoffDraftKey(draft.tenantId), null);
}

function readStaffingDraft(kind: PendingStaffingDraft['kind']): PendingStaffingDraft | null {
  const raw = readStoredString(staffingKeys[kind]);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const withPosition = Object.hasOwn(parsed, 'withPosition');
    const withoutMemory = Object.hasOwn(parsed, 'withoutMemory');
    if (withPosition && withoutMemory) return null;
    const { tenantId, operationKey, departmentId, routerName, name, modelProfileId, positionBrief, memoryEnabled } =
      withoutMemory ? parsed.withoutMemory : withPosition ? parsed.withPosition : parsed;
    if (![tenantId, operationKey, name, modelProfileId, kind === 'executor' ? departmentId : routerName].every(
      value => typeof value === 'string' && value.trim() === value && value.length > 0 && !value.includes('\0')) ||
        (withoutMemory ? memoryEnabled !== false : memoryEnabled !== undefined) ||
        (withPosition || positionBrief !== undefined) &&
          (!(withPosition || withoutMemory) || !isStaffingPositionBrief(positionBrief))) return null;
    const base = { tenantId, operationKey, name, modelProfileId,
      ...(positionBrief !== undefined && { positionBrief }), ...(withoutMemory && { memoryEnabled: false as const }) };
    return kind === 'executor' ? { ...base, kind, departmentId } : { ...base, kind, routerName };
  } catch {
    return null;
  }
}

const storedProvisioningDraft: PendingProvisioningDraft | null = (() => {
  const raw = readStoredString(`${STORAGE_PREFIX}:pending-provisioning`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PendingProvisioningDraft;
  } catch {
    return null;
  }
})();

export interface UiState {
  // 主题与外观
  themePreference: ThemePreference;
  localePreference: LocalePreference;
  // 当前租户与切户代际令牌（防慢响应跨租户覆盖）
  activeTenantId: string | null;
  tenantSwitchGeneration: number;
  // 主导航
  activeTab: MainTab;
  governanceSubTab: 'host' | 'watchdog';
  // Chief 主入口与跨 Tab 悬浮球/浮窗互斥状态
  chiefFloatingMode: ChiefFloatingMode;
  chiefPanelPinned: boolean;
  chiefOrbPos: FloatingPosition;
  chiefPanelPos: FloatingPosition;
  chiefDraftFiles: Record<string, File[] | undefined>;
  setChiefFiles: (tenantId: string, files: File[]) => void;
  chiefDraftTextByTenant: Record<string, string>;
  chiefSends: Record<string, { input: SendChiefMessageInput; error?: string } | undefined>;
  repairProfileId: string | null;
  // 租户绑定的临时详情抽屉/选中态（switchTenant 必须原子清空）
  selectedTaskId: string | null;
  selectedConversationId: string | null;
  selectedEmployeeId: string | null;
  // 按 tenantId 隔离的本地 Pin 缓存
  pinnedConversationsByTenant: Record<string, string[]>;
  // 未完成的创建与招聘草稿（绝不存 apiKey）
  pendingProvisioningDraft: PendingProvisioningDraft | null;
  pendingStaffingDraft: PendingStaffingDraft | null;
  // 前置伙伴画廊与三步创建向导视图状态
  launcherView: LauncherView | null;
  launcherReturnView: 'hub' | 'wizard';
  directWhenSingle: boolean;

  // Actions
  setThemePreference: (theme: ThemePreference) => void;
  setLocalePreference: (locale: LocalePreference) => void;
  setActiveTab: (tab: MainTab) => void;
  setGovernanceSubTab: (sub: 'host' | 'watchdog') => void;
  switchTenant: (nextTenantId: string | null) => number;
  setChiefFloatingMode: (mode: ChiefFloatingMode) => void;
  setChiefPanelPinned: (pinned: boolean) => void;
  setChiefOrbPos: (pos: FloatingPosition) => void;
  setChiefPanelPos: (pos: FloatingPosition) => void;
  setChiefDraftText: (tenantId: string, text: string) => void;
  beginChiefSend: (tenantId: string, input: SendChiefMessageInput) => SendChiefMessageInput | null;
  settleChiefSend: (tenantId: string, operationKey: string, error?: string) => void;
  repairModel: (tenantId: string, profileId: string) => void;
  openTaskDrawer: (taskId: string | null) => void;
  selectConversation: (conversationId: string | null) => void;
  selectEmployee: (employeeId: string | null) => void;
  togglePinConversation: (tenantId: string, conversationId: string) => void;
  loadPinsForTenant: (tenantId: string) => void;
  setPendingProvisioningDraft: (draft: PendingProvisioningDraft | null) => void;
  setPendingStaffingDraft: (draft: PendingStaffingDraft | null) => boolean;
  setLauncherView: (view: LauncherView | null) => void;
  openLauncherHub: () => void;
  openLauncherWizard: () => void;
  openLauncherModels: (returnTo: 'hub' | 'wizard') => void;
  setDirectWhenSingle: (value: boolean) => void;
}

/**
 * 纯派生：当前是否应当展示跨 Tab 的 Chief 悬浮入口（球或浮窗）。
 * 规则（D05 §8.1）：处于 Chief 主 Tab 时悬浮球与浮窗严格隐藏，切到非 Chief Tab 时立即呈现。
 */
export function isChiefFloatingVisible(activeTab: MainTab): boolean {
  return activeTab !== 'chief';
}

export const useUiStore = create<UiState>((set, get) => ({
  themePreference:
    (readStoredString(`${STORAGE_PREFIX}:theme`) as ThemePreference | null) ?? 'system',
  localePreference: (() => {
    const raw = readStoredString(`${STORAGE_PREFIX}:locale`);
    return isLocalePreference(raw) ? raw : 'system';
  })(),
  activeTenantId: readStoredString(`${STORAGE_PREFIX}:active-tenant`),
  tenantSwitchGeneration: 1,
  activeTab: 'chief',
  governanceSubTab: 'host',
  chiefFloatingMode: 'orb',
  chiefPanelPinned: false,
  chiefOrbPos: { x: 22, y: 18 },
  chiefPanelPos: { x: 22, y: 18 },
  chiefDraftTextByTenant: {},
  chiefDraftFiles: {},
  setChiefFiles: (tenantId, files) => set(state => ({
    chiefDraftFiles: { ...state.chiefDraftFiles, [tenantId]: files.length ? files : undefined },
  })),
  chiefSends: {},
  repairProfileId: null,
  selectedTaskId: null,
  selectedConversationId: null,
  selectedEmployeeId: null,
  pinnedConversationsByTenant: {},
  pendingProvisioningDraft: storedProvisioningDraft,
  pendingStaffingDraft: readStaffingDraft('executor') ?? readStaffingDraft('department'),
  launcherView: storedProvisioningDraft ? 'wizard' : null,
  launcherReturnView: 'hub',
  directWhenSingle: readStoredString(`${STORAGE_PREFIX}:launcher-direct-when-single`) === 'true',

  setThemePreference: (theme) => {
    writeStoredString(`${STORAGE_PREFIX}:theme`, theme);
    set({ themePreference: theme });
  },

  setLocalePreference: (locale) => {
    writeStoredString(`${STORAGE_PREFIX}:locale`, locale);
    set({ localePreference: locale });
  },

  setActiveTab: (tab) => {
    set((state) => ({
      activeTab: tab,
      repairProfileId: null,
      // 切至 Chief 主入口时若未 Pin 则默认收回浮窗到 orb，离开时保持清爽
      chiefFloatingMode: tab === 'chief' && !state.chiefPanelPinned ? 'orb' : state.chiefFloatingMode,
    }));
  },

  setGovernanceSubTab: (sub) => set({ governanceSubTab: sub }),

  /**
   * switchTenant 原子清理（对齐契约 §2.4.8 步骤 2 & 4）：
   * 同步递增 tenantSwitchGeneration、清空旧租户 Task 抽屉 / 选中审计会话 / 员工主页。
   */
  switchTenant: (nextTenantId) => {
    const prev = get();
    if (prev.activeTenantId === nextTenantId) {
      return prev.tenantSwitchGeneration;
    }
    const nextGen = prev.tenantSwitchGeneration + 1;
    writeStoredString(`${STORAGE_PREFIX}:active-tenant`, nextTenantId);
    const loadedPins = nextTenantId ? readPinnedConversations(nextTenantId) : [];

    set((state) => ({
      activeTenantId: nextTenantId,
      repairProfileId: null,
      tenantSwitchGeneration: nextGen,
      selectedTaskId: null,
      selectedConversationId: null,
      selectedEmployeeId: null,
      // A quoted retry must not retain an excerpt after its workspace closes.
      chiefSends: state.activeTenantId && state.chiefSends[state.activeTenantId]?.input.quotedContext
        ? { ...state.chiefSends, [state.activeTenantId]: undefined }
        : state.chiefSends,
      pinnedConversationsByTenant: nextTenantId
        ? {
            ...state.pinnedConversationsByTenant,
            [nextTenantId]: loadedPins,
          }
        : state.pinnedConversationsByTenant,
    }));
    return nextGen;
  },

  setChiefFloatingMode: (mode) => set({ chiefFloatingMode: mode }),
  setChiefPanelPinned: (pinned) => set({ chiefPanelPinned: pinned }),
  setChiefOrbPos: (pos) => set({ chiefOrbPos: pos }),
  setChiefPanelPos: (pos) => set({ chiefPanelPos: pos }),

  setChiefDraftText: (tenantId, text) =>
    set((state) => ({
      chiefDraftTextByTenant: {
        ...state.chiefDraftTextByTenant,
        [tenantId]: text,
      },
    })),

  // The floating and full conversation share an in-memory send intent. Keep
  // the operation key after a lost receipt, but never replay a legacy quote.
  beginChiefSend: (tenantId, input) => {
    const state = get();
    if (state.activeTenantId !== tenantId || input.quotedContext) return null;
    const prior = state.chiefSends[tenantId];
    if (prior && !prior.error) return null;
    const intent = prior && prior.input.content === input.content &&
      prior.input.files === input.files && prior.input.quotedContext === input.quotedContext ? prior.input : input;
    set({ chiefSends: { ...state.chiefSends, [tenantId]: { input: intent } } });
    return intent;
  },

  settleChiefSend: (tenantId, operationKey, error) => {
    const state = get();
    const send = state.chiefSends[tenantId];
    if (!send || send.input.operationKey !== operationKey) return;
    const sameDraft = (state.chiefDraftTextByTenant[tenantId]?.trim() ?? '') === send.input.content &&
      !send.input.quotedContext;
    set({
      chiefSends: { ...state.chiefSends, [tenantId]: error ? { input: send.input, error } : undefined },
      ...(!error && send.input.files && state.chiefDraftFiles[tenantId] === send.input.files && {
        chiefDraftFiles: { ...state.chiefDraftFiles, [tenantId]: undefined },
      }),
      ...(!error && sameDraft && {
        chiefDraftTextByTenant: { ...state.chiefDraftTextByTenant, [tenantId]: '' },
      }),
    });
  },

  repairModel: (tenantId, profileId) => {
    if (get().activeTenantId === tenantId) set({ activeTab: 'models', repairProfileId: profileId });
  },

  openTaskDrawer: (taskId) => set({ selectedTaskId: taskId }),
  selectConversation: (conversationId) => set({ selectedConversationId: conversationId }),
  selectEmployee: (employeeId) => set({ selectedEmployeeId: employeeId }),

  togglePinConversation: (tenantId, conversationId) => {
    const current =
      get().pinnedConversationsByTenant[tenantId] ?? readPinnedConversations(tenantId);
    const exists = current.includes(conversationId);
    const updated = exists
      ? current.filter((id) => id !== conversationId)
      : [conversationId, ...current];
    writePinnedConversations(tenantId, updated);
    set((state) => ({
      pinnedConversationsByTenant: {
        ...state.pinnedConversationsByTenant,
        [tenantId]: updated,
      },
    }));
  },

  loadPinsForTenant: (tenantId) => {
    const loaded = readPinnedConversations(tenantId);
    set((state) => ({
      pinnedConversationsByTenant: {
        ...state.pinnedConversationsByTenant,
        [tenantId]: loaded,
      },
    }));
  },

  setPendingStaffingDraft: (draft) => {
    const prior = get().pendingStaffingDraft;
    if (draft && (prior || draft.positionBrief !== undefined && !isStaffingPositionBrief(draft.positionBrief) ||
        draft.memoryEnabled !== undefined && draft.memoryEnabled !== false)) return false;
    const kind = draft?.kind ?? prior?.kind;
    if (!kind) return true;
    const saved = draft && { tenantId: draft.tenantId, operationKey: draft.operationKey,
      name: draft.name, modelProfileId: draft.modelProfileId,
      ...(draft.kind === 'executor' ? { departmentId: draft.departmentId } : { routerName: draft.routerName }) };
    // An older Console must not recover an intent after silently dropping a staffing option.
    const position = draft?.positionBrief !== undefined ? { positionBrief: draft.positionBrief } : {};
    const record = draft?.memoryEnabled === false ? { withoutMemory: { ...saved, ...position, memoryEnabled: false } } :
      draft?.positionBrief !== undefined ? { withPosition: { ...saved, ...position } } : saved;
    if (!writeStoredString(staffingKeys[kind], record ? JSON.stringify(record) : null)) return false;
    const recovered = readStaffingDraft('executor') ?? readStaffingDraft('department');
    if (draft && (recovered?.kind !== kind || recovered.operationKey !== draft.operationKey ||
        recovered.positionBrief !== draft.positionBrief || recovered.memoryEnabled !== draft.memoryEnabled)) return false;
    set({ pendingStaffingDraft: recovered });
    return true;
  },

  setPendingProvisioningDraft: (draft) => {
    writeStoredString(
      `${STORAGE_PREFIX}:pending-provisioning`,
      draft ? JSON.stringify(draft) : null,
    );
    set({ pendingProvisioningDraft: draft });
  },

  setLauncherView: (view) => set({ launcherView: view }),

  openLauncherHub: () => set({ launcherView: 'hub', selectedTaskId: null }),

  openLauncherWizard: () => set({ launcherView: 'wizard', selectedTaskId: null }),

  openLauncherModels: (returnTo) => set({ launcherView: 'models', launcherReturnView: returnTo }),

  setDirectWhenSingle: (value) => {
    writeStoredString(`${STORAGE_PREFIX}:launcher-direct-when-single`, value ? 'true' : 'false');
    set({ directWhenSingle: value });
  },
}));
