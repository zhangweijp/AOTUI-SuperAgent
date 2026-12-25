import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  Brain,
  Check,
  CheckCircle2,
  Circle,
  CircleAlert,
  Dices,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Zap,
} from 'lucide-react';
import type {
  CatalogModel,
  ChannelChange,
  MessagePlatform,
  ModelProfileSummary,
  ModelProvider,
  ModelProviderRoute,
  ProvisioningStage,
} from '../../contracts/api';
import type { CatAvatarRecipe } from '../../contracts/cat-avatar';
import { useAppRuntime } from '../../context/AppRuntimeContext';
import { useTranslation } from '../../i18n/react';
import { formatApiError } from '../../i18n/errors';
import { ApiClientError, createOperationKey } from '../../services/local-api-client';
import { useCatAvatarStore } from '../../stores/avatar-store';
import { useUiStore, type PendingProvisioningDraft } from '../../stores/ui-preferences';
import { CompanionStage } from './CompanionStage';
import { CatAvatar } from '../../components/pixel-cat/CatAvatar';
import { CatWardrobe } from '../../components/pixel-cat/CatWardrobe';
import { selectedGarment } from '../../contracts/wardrobe';
import { getBreedById } from '../../components/pixel-cat/catalog';
import { normalizeCatRecipe, randomizeCatRecipe, rerollCat } from '../../components/pixel-cat/deterministic';
import { apiKeyFailure } from '../onboarding/apiKey';
import {
  buildSuperAgentProvisioning,
  describeModelAllocation,
  draftModelId,
  matchesProvider,
  parameterNames,
  protocolNames,
  providerOptions,
  resolveTemplate,
  settingsError,
  usableEndpoint,
} from '../onboarding/model-settings';

const PRIORITY_PROVIDER_IDS = ['deepseek', 'openai', 'anthropic', 'google', 'openrouter', 'compatible'];
const PLATFORMS: readonly MessagePlatform[] = ['feishu', 'slack', 'telegram'];
const CHANNEL_FIELDS = {
  feishu: [
    ['appId', 'App ID'],
    ['secret', 'App Secret'],
  ],
  slack: [
    ['appToken', 'App Token'],
    ['botToken', 'Bot Token'],
  ],
  telegram: [['botToken', 'Bot Token']],
} as const;
const PROVIDER_KEY_PAGES: Readonly<Record<string, string | undefined>> = {
  deepseek: 'https://platform.deepseek.com/api_keys',
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://platform.claude.com/settings/keys',
  google: 'https://aistudio.google.com/app/api-keys',
  openrouter: 'https://openrouter.ai/settings/keys',
  xai: 'https://console.x.ai/team/default/api-keys',
};
const PROVISION_STAGE_IDS: ProvisioningStage[] = [
  'tenant_allocated',
  'host_agents_bound',
  'office_ready',
];

const pendingAvatarKey = (operationKey: string) =>
  `human-console:v1:pending-company-avatar:${operationKey}`;

function savePendingAvatar(operationKey: string, recipe: CatAvatarRecipe): void {
  try {
    localStorage.setItem(pendingAvatarKey(operationKey), JSON.stringify(recipe));
  } catch {
    // Ignore storage quota errors in restricted environments
  }
}

function takePendingAvatar(operationKey: string, fallback: CatAvatarRecipe): CatAvatarRecipe {
  try {
    const raw = localStorage.getItem(pendingAvatarKey(operationKey));
    localStorage.removeItem(pendingAvatarKey(operationKey));
    if (!raw) return fallback;
    return normalizeCatRecipe(JSON.parse(raw)) ?? fallback;
  } catch {
    return fallback;
  }
}

function clearPendingAvatar(operationKey?: string): void {
  if (!operationKey) return;
  try {
    localStorage.removeItem(pendingAvatarKey(operationKey));
  } catch {
    // Ignore
  }
}

function isReasoningHint(id: string, name?: string, reasoningFlag?: boolean): boolean {
  const s = `${id} ${name ?? ''}`.toLowerCase();
  if (/reasoner|r1|v4-pro|\bpro\b|opus|^o[134]/.test(s)) return true;
  if (/flash|mini|haiku|chat|nano|lite/.test(s)) return false;
  return Boolean(reasoningFlag);
}

function pickDefaultFastModel(models: { id: string; name?: string; reasoning?: boolean }[]): string {
  if (!models.length) return '';
  const preferred = models.find((m) => /deepseek-flash|deepseek-chat|flash|mini|haiku|nano/i.test(m.id));
  return (preferred ?? models.find((m) => !isReasoningHint(m.id, m.name, m.reasoning)) ?? models[0]).id;
}

export interface LauncherWizardProps {
  renderToolbar?: (recipe: CatAvatarRecipe) => React.ReactNode;
  modelProfiles: ModelProfileSummary[];
  modelProviders?: ModelProvider[];
  managedNativeProviderIds?: string[];
  supportsRoleModelProfileIds: boolean;
  isInitialSetup: boolean;
  initialStep?: 1 | 2 | 3;
  initialCreatedTenant?: { tenantId: string; name: string } | null;
  onComplete: (tenantId: string) => void;
  onCancel?: () => void;
}

export const LauncherWizard: React.FC<LauncherWizardProps> = ({
  renderToolbar,
  modelProfiles,
  modelProviders,
  managedNativeProviderIds,
  supportsRoleModelProfileIds,
  isInitialSetup,
  initialStep,
  initialCreatedTenant = null,
  onComplete,
  onCancel,
}) => {
  const { t } = useTranslation('launcher');
  const { t: tSettings } = useTranslation('settings');
  const { client } = useAppRuntime();
  const queryClient = useQueryClient();
  const pendingDraft = useUiStore((s) => s.pendingProvisioningDraft);
  const setPendingDraft = useUiStore((s) => s.setPendingProvisioningDraft);

  const validProfiles = useMemo(
    () => modelProfiles.filter((p) => p.status === 'valid'),
    [modelProfiles],
  );
  const selectableProviders = useMemo(() => {
    const all = providerOptions(modelProviders, managedNativeProviderIds).filter((p) => p.routes.length > 0);
    const ranked = PRIORITY_PROVIDER_IDS
      .map((id) => all.find((p) => p.id === id))
      .filter((p): p is ModelProvider => Boolean(p));
    const rest = all.filter((p) => !PRIORITY_PROVIDER_IDS.includes(p.id));
    return { quick: ranked, extra: rest, all: [...ranked, ...rest] };
  }, [modelProviders, managedNativeProviderIds]);

  const [step, setStep] = useState<1 | 2 | 3>(() => {
    if (initialStep) return initialStep;
    if (pendingDraft) return 2;
    return 1;
  });
  const [nickname, setNickname] = useState(pendingDraft?.name ?? '');
  const [catRecipe, setCatRecipe] = useState<CatAvatarRecipe>(() =>
    randomizeCatRecipe(undefined, 'chief'),
  );
  const [createdTenant, setCreatedTenant] = useState<{ tenantId: string; name: string } | null>(
    initialCreatedTenant,
  );

  // Step 2: model setup state (never persisted raw API key!)
  const [modelMode, setModelMode] = useState<'reuse' | 'new'>(() =>
    validProfiles.length > 0 ? 'reuse' : 'new',
  );
  const [reuseExecId, setReuseExecId] = useState<string>(() => validProfiles[0]?.profileId ?? '');
  const [reusePlanId, setReusePlanId] = useState<string>('');

  const defaultProvider = selectableProviders.all[0];
  const [provider, setProvider] = useState<ModelProvider>(defaultProvider);
  const [route, setRoute] = useState<ModelProviderRoute>(defaultProvider.routes[0]);
  const [routeParams, setRouteParams] = useState<Record<string, string>>({});
  const [customUrl, setCustomUrl] = useState('');
  const [moreProvidersOpen, setMoreProvidersOpen] = useState(false);
  const [providerFilter, setProviderFilter] = useState('');

  const [apiKey, setApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [execModelInput, setExecModelInput] = useState('');
  const [planModelInput, setPlanModelInput] = useState('');
  const [discoveredIds, setDiscoveredIds] = useState<string[] | null>(null);
  const [discoverBusy, setDiscoverBusy] = useState(false);
  const [discoverNotice, setDiscoverNotice] = useState('');
  const discoverAbort = useRef<AbortController | null>(null);
  const savedProfileCache = useRef<Record<string, string>>({});
  const userTouchedModelRef = useRef(false);

  const [submitBusy, setSubmitBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [provisionStage, setProvisionStage] = useState<ProvisioningStage | null>(null);

  // Keep reuse selection valid if profile list updates
  useEffect(() => {
    if (modelMode === 'reuse' && validProfiles.length > 0) {
      if (!reuseExecId && !reusePlanId) {
        setReuseExecId(validProfiles[0].profileId);
      }
    }
  }, [modelMode, validProfiles, reuseExecId, reusePlanId]);

  useEffect(() => () => discoverAbort.current?.abort(), []);

  const baseURL = route.url ? resolveTemplate(route.url, routeParams) : customUrl.trim();
  const endpointOK = !/[{}]/.test(baseURL) && usableEndpoint(baseURL);
  const invalidKey = apiKeyFailure(apiKey);
  const trimmedKey = apiKey.trim();
  const canDiscover = Boolean(!route.offlineOnly && client && endpointOK && trimmedKey && !invalidKey);

  const catalogQuery = useQuery({
    queryKey: ['system', 'model-catalog', route.id],
    enabled: Boolean(client && route.count > 0 && modelMode === 'new' && step === 2),
    queryFn: ({ signal }) => client!.getCatalogModels(route.id, { signal }),
    retry: false,
    staleTime: Infinity,
  });

  const catalogModels: CatalogModel[] = catalogQuery.data?.models ?? [];
  const availableModels = useMemo(
    () =>
      discoveredIds
        ? discoveredIds.map((id) => ({ id, name: id, reasoning: isReasoningHint(id) }))
        : catalogModels,
    [discoveredIds, catalogModels],
  );

  // Prefill recommended fast model when entering a route with catalog models
  useEffect(() => {
    if (modelMode !== 'new' || userTouchedModelRef.current) return;
    if (!execModelInput && availableModels.length > 0) {
      setExecModelInput(pickDefaultFastModel(availableModels));
    }
  }, [modelMode, availableModels, execModelInput]);

  function resetProviderDraft() {
    discoverAbort.current?.abort();
    setApiKey('');
    setShowApiKey(false);
    setDiscoveredIds(null);
    setDiscoverNotice('');
    setDiscoverBusy(false);
    setExecModelInput('');
    setPlanModelInput('');
    userTouchedModelRef.current = false;
    savedProfileCache.current = {};
    setSubmitError('');
  }

  function handleSelectProvider(next: ModelProvider, nextRoute = next.routes[0]) {
    setProvider(next);
    setRoute(nextRoute);
    setRouteParams({});
    setCustomUrl('');
    setMoreProvidersOpen(false);
    setProviderFilter('');
    resetProviderDraft();
  }

  async function handleDiscoverModels() {
    if (!client || !canDiscover || discoverBusy) return;
    discoverAbort.current?.abort();
    const controller = new AbortController();
    discoverAbort.current = controller;
    setDiscoverBusy(true);
    setDiscoverNotice('');
    try {
      const result = await client.discoverModels(
        {
          operationKey: createOperationKey(),
          providerId: route.id,
          baseURL,
          apiKey: trimmedKey,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (result.modelIds.length) {
        setDiscoveredIds(result.modelIds);
        if (!execModelInput) {
          setExecModelInput(
            pickDefaultFastModel(result.modelIds.map((id) => ({ id, reasoning: isReasoningHint(id) }))),
          );
        }
      } else {
        setDiscoverNotice(t(result.truncated ? 'wizard.step2.partialNoModels' : 'wizard.step2.noModels'));
      }
    } catch (err) {
      if (!controller.signal.aborted) setDiscoverNotice(settingsError(err, true));
    } finally {
      if (!controller.signal.aborted) setDiscoverBusy(false);
    }
  }

  // Dynamic allocation readout
  const activeExecLabel = useMemo(() => {
    if (modelMode === 'reuse') {
      const p = validProfiles.find((item) => item.profileId === reuseExecId);
      return p ? p.modelId : null;
    }
    const id = draftModelId(route.id, execModelInput, route.protocol);
    return id || null;
  }, [modelMode, validProfiles, reuseExecId, route.id, route.protocol, execModelInput]);

  const activePlanLabel = useMemo(() => {
    if (!supportsRoleModelProfileIds) return null;
    if (modelMode === 'reuse') {
      const p = validProfiles.find((item) => item.profileId === reusePlanId);
      return p ? p.modelId : null;
    }
    const id = draftModelId(route.id, planModelInput, route.protocol);
    return id || null;
  }, [supportsRoleModelProfileIds, modelMode, validProfiles, reusePlanId, route.id, route.protocol, planModelInput]);

  const allocationSummary = describeModelAllocation(activeExecLabel, activePlanLabel);

  const trimmedName = nickname.trim();
  const nameTooLong = new TextEncoder().encode(trimmedName).length > 200;
  const canLeaveStep1 = Boolean(trimmedName) && !nameTooLong;

  const newExecId = draftModelId(route.id, execModelInput, route.protocol);
  const newPlanId = supportsRoleModelProfileIds
    ? draftModelId(route.id, planModelInput, route.protocol)
    : '';

  const canCreate = useMemo(() => {
    if (!client || submitBusy || !canLeaveStep1) return false;
    if (modelMode === 'reuse') {
      return Boolean(reuseExecId || (supportsRoleModelProfileIds && reusePlanId));
    }
    return Boolean(endpointOK && trimmedKey && !invalidKey && (newExecId || newPlanId));
  }, [client, submitBusy, canLeaveStep1, modelMode, reuseExecId, reusePlanId, supportsRoleModelProfileIds, endpointOK, trimmedKey, invalidKey, newExecId, newPlanId]);

  async function runProvisioning(draft: PendingProvisioningDraft, checkOnly: boolean) {
    if (!client) return;
    setSubmitBusy(true);
    setSubmitError('');
    try {
      const result = checkOnly
        ? await client.getCompanyProvisioning(draft.operationKey)
        : await client.createCompany(draft);
      if (result.stage) setProvisionStage(result.stage);
      if (result.status === 'ready' && result.tenantId) {
        const chosen = takePendingAvatar(draft.operationKey, catRecipe);
        useCatAvatarStore.getState().setRecipe({ tenantId: result.tenantId, role: 'chief' }, chosen);
        setPendingDraft(null);
        await queryClient.invalidateQueries({ queryKey: ['system', 'bootstrap-status'] });
        setCreatedTenant({ tenantId: result.tenantId, name: draft.name });
        setStep(3);
      } else if (result.error?.message) {
        setSubmitError(result.error.message);
      } else {
        setSubmitError(t('wizard.step2.unconfirmed'));
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'NOT_FOUND') {
        setSubmitError(t('wizard.step2.notFoundRecord'));
      } else {
        setSubmitError(t('wizard.step2.unconfirmed'));
      }
    } finally {
      setSubmitBusy(false);
    }
  }

  async function handleStep2Submit() {
    if (!client || submitBusy || !canCreate) return;
    setSubmitBusy(true);
    setSubmitError('');
    try {
      let execProfileId = reuseExecId;
      let planProfileId = supportsRoleModelProfileIds ? reusePlanId : '';

      if (modelMode === 'new') {
        const upsertOnce = async (modelId: string) => {
          const cacheKey = `${route.id}|${baseURL}|${modelId}`;
          if (savedProfileCache.current[cacheKey]) return savedProfileCache.current[cacheKey];
          const res = await client.upsertModelProfile({
            operationKey: createOperationKey(),
            providerId: route.id,
            modelId,
            baseURL,
            apiKey: trimmedKey,
            label: `${provider.name} · ${modelId}`.slice(0, 120),
          });
          if (!res?.profile?.profileId || res.profile.status !== 'valid') {
            throw new Error(t('wizard.step2.saveModelFailed'));
          }
          savedProfileCache.current[cacheKey] = res.profile.profileId;
          return res.profile.profileId;
        };

        execProfileId = newExecId ? await upsertOnce(newExecId) : '';
        planProfileId = newPlanId && newPlanId !== newExecId ? await upsertOnce(newPlanId) : '';
        // Immediately wipe raw key from React state once saved
        setApiKey('');
        setShowApiKey(false);
        await queryClient.invalidateQueries({ queryKey: ['system', 'bootstrap-status'] });
      }

      const provisioning = buildSuperAgentProvisioning(
        createOperationKey(),
        trimmedName,
        execProfileId,
        planProfileId,
      );
      const draft: PendingProvisioningDraft = isInitialSetup
        ? { ...provisioning, initialSetup: true }
        : provisioning;
      savePendingAvatar(draft.operationKey, catRecipe);
      setPendingDraft(draft);
      await runProvisioning(draft, false);
    } catch (err) {
      setSubmitError(err instanceof ApiClientError ? settingsError(err) : t('wizard.step2.saveModelCatch'));
      setSubmitBusy(false);
    }
  }

  // Step 3: Multi-channel parallel state
  const [activePlatform, setActivePlatform] = useState<MessagePlatform>('feishu');
  const [channelDrafts, setChannelDrafts] = useState<Record<MessagePlatform, Record<string, string>>>({
    feishu: {},
    slack: {},
    telegram: {},
  });
  const [channelPairs, setChannelPairs] = useState<
    Partial<Record<MessagePlatform, { code: string; expires?: number }>>
  >({});
  const [channelBusy, setChannelBusy] = useState<MessagePlatform | null>(null);
  const [channelError, setChannelError] = useState('');

  const channelQueries = useQueries({
    queries: PLATFORMS.map((platform) => ({
      queryKey: ['tenant', createdTenant?.tenantId ?? 'none', 'channels', platform],
      enabled: Boolean(step === 3 && createdTenant?.tenantId && client?.getChannel),
      retry: false,
      refetchInterval: 2000,
      staleTime: 0,
      queryFn: async () => client!.getChannel!(createdTenant!.tenantId, platform),
    })),
  });

  const connectedPlatforms = PLATFORMS.filter((_, idx) => {
    const s = channelQueries[idx]?.data;
    return Boolean(s && s.enabled && (s.connection === 'online' || s.bound));
  });

  async function handleChannelAction(platform: MessagePlatform, action: ChannelChange['action']) {
    if (!client?.changeChannel || !createdTenant || channelBusy) return;
    const idx = PLATFORMS.indexOf(platform);
    const current = channelQueries[idx]?.data;
    if (!current) return;
    setChannelBusy(platform);
    setChannelError('');
    try {
      const qKey = ['tenant', createdTenant.tenantId, 'channels', platform];
      await queryClient.cancelQueries({ queryKey: qKey });
      const { code, ...next } = await client.changeChannel(createdTenant.tenantId, platform, {
        action,
        revision: current.revision,
        ...(action === 'save' ? channelDrafts[platform] : {}),
        ...(action === 'confirm' ? { requestedAt: current.requestedAt } : {}),
        ...(action === 'received' || action === 'retryUnknown' ? { reviewKey: current.reviewKey } : {}),
      });
      await queryClient.cancelQueries({ queryKey: qKey });
      queryClient.setQueryData(qKey, next);
      if (code) {
        setChannelPairs((prev) => ({ ...prev, [platform]: { code, expires: next.expires } }));
      } else if (action === 'unbind' || action === 'disable' || action === 'confirm') {
        setChannelPairs((prev) => ({ ...prev, [platform]: undefined }));
      }
      if (action === 'save') {
        setChannelDrafts((prev) => ({ ...prev, [platform]: {} }));
      }
      void queryClient.invalidateQueries({ queryKey: ['system', 'bootstrap-status'] });
    } catch (err) {
      setChannelError(err instanceof ApiClientError && err.status === 400 ? formatApiError(err) : t('wizard.step3.actionFailed'));
      void queryClient.invalidateQueries({ queryKey: ['tenant', createdTenant.tenantId, 'channels', platform] });
    } finally {
      setChannelBusy(null);
    }
  }

  function finishAndEnter() {
    if (!createdTenant) return;
    void queryClient.invalidateQueries({ queryKey: ['system', 'bootstrap-status'] });
    onComplete(createdTenant.tenantId);
  }

  const breed = getBreedById(catRecipe.breedId);
  const outfit = selectedGarment(catRecipe);
  const stageRank = provisionStage ? PROVISION_STAGE_IDS.indexOf(provisionStage) : -1;
  const activeChannelIdx = PLATFORMS.indexOf(activePlatform);
  const activeChannel = channelQueries[activeChannelIdx]?.data;
  const keyPage = PROVIDER_KEY_PAGES[provider.id];

  const reasoningChips = availableModels.filter((m) => isReasoningHint(m.id, m.name, m.reasoning));
  const fastChips = availableModels.filter((m) => !reasoningChips.some((r) => r.id === m.id));
  const execChipList = [...fastChips, ...reasoningChips].slice(0, 8);
  const planChipList = [...reasoningChips, ...fastChips].slice(0, 8);

  const visibleProviders = selectableProviders.quick.some(p => p.id === provider.id)
    ? selectableProviders.quick : [...selectableProviders.quick, provider];
  const filteredProviders = selectableProviders.all.filter(p => matchesProvider(p, providerFilter));

  return (
    <div className="launcher-wizard-wrap" data-step={step}>
      {step !== 1 && renderToolbar?.(catRecipe)}
      <div className="launcher-wizard-grid">
        {step === 1 ? (
          <CompanionStage recipe={catRecipe} name={trimmedName} />
        ) : (
        <aside className="launcher-companion" aria-label={t('stage.previewLabel')}>
          <div className="launcher-companion-stage">
            <CatAvatar recipe={catRecipe} mode="sprite" size={128} state="idle" />
            <div className="launcher-companion-name">{trimmedName || t('wizard.sidebar.yourAgent')}</div>
            <div className="launcher-companion-desc">
              {breed.name} · {catRecipe.bodyType === 'male' ? '♂' : '♀'} · {outfit.name}
            </div>
          </div>

          <div className="launcher-companion-progress">
            <div className="launcher-progress-row">
              <div className="launcher-progress-head">
                <span>{t('wizard.sidebar.step1Title')}</span>
                <span className={`launcher-tag ${canLeaveStep1 ? 'launcher-tag-green' : 'launcher-tag-muted'}`}>
                  {t(canLeaveStep1 ? 'wizard.sidebar.step1Ready' : 'wizard.sidebar.step1Pending')}
                </span>
              </div>
              <div className="launcher-progress-detail">{trimmedName || t('wizard.sidebar.step1Hint')}</div>
            </div>

            <div className="launcher-progress-row">
              <div className="launcher-progress-head">
                <span>{t('wizard.sidebar.step2Title')}</span>
                <span
                  className={`launcher-tag ${
                    createdTenant ? 'launcher-tag-green' : activeExecLabel || activePlanLabel ? 'launcher-tag-white' : 'launcher-tag-muted'
                  }`}
                >
                  {createdTenant
                    ? t('wizard.sidebar.step2Bound')
                    : activeExecLabel && activePlanLabel && activeExecLabel !== activePlanLabel
                      ? t('wizard.sidebar.step2Dual')
                      : activeExecLabel || activePlanLabel
                        ? t('wizard.sidebar.step2Single')
                        : t('wizard.sidebar.step2Pending')}
                </span>
              </div>
              <div className="launcher-progress-detail tabular-nums">
                {activeExecLabel && activePlanLabel && activeExecLabel !== activePlanLabel
                  ? t('wizard.sidebar.step2DualDetail', { exec: activeExecLabel, plan: activePlanLabel })
                  : activeExecLabel || activePlanLabel || t('wizard.sidebar.step2Hint')}
              </div>
            </div>

            <div className="launcher-progress-row">
              <div className="launcher-progress-head">
                <span>{t('wizard.sidebar.step3Title')}</span>
                <span className={`launcher-tag ${connectedPlatforms.length > 0 ? 'launcher-tag-green' : 'launcher-tag-muted'}`}>
                  {connectedPlatforms.length > 0
                    ? t('wizard.sidebar.step3Count', { count: connectedPlatforms.length })
                    : t('wizard.sidebar.step3Skip')}
                </span>
              </div>
              {connectedPlatforms.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {connectedPlatforms.map((p) => (
                    <span key={p} className="launcher-tag launcher-tag-muted">
                      {t(`wizard.platforms.${p}`)}
                    </span>
                  ))}
                </div>
              ) : (
                <div className="launcher-progress-detail">{t('wizard.sidebar.step3Hint')}</div>
              )}
            </div>
          </div>
        </aside>
        )}

        {/* First step keeps the editor beside the full-size stage. */}
        <section className="launcher-wizard-panel" aria-label={t('wizard.ariaLabel')}>
          <header className="launcher-wizard-head">
            {step === 1 && onCancel && (
              <button type="button" className="launcher-wizard-back" onClick={onCancel}
                aria-label={t('topbar.backToAll')} title={t('topbar.backToAll')}>
                <ArrowLeft size={16} aria-hidden="true" />
              </button>
            )}
            <div className="launcher-step-track" role="tablist" aria-label={t('wizard.stepsLabel')}>
              {(
                [
                  { id: 1, label: t('wizard.steps.identity') },
                  { id: 2, label: t('wizard.steps.models') },
                  { id: 3, label: t('wizard.steps.channel') },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={step === item.id}
                  data-active={step === item.id}
                  disabled={
                    submitBusy ||
                    (item.id === 3 && !createdTenant) ||
                    (item.id === 2 && !canLeaveStep1 && !pendingDraft) ||
                    Boolean(createdTenant && item.id !== 3)
                  }
                  className="launcher-step-pill"
                  onClick={() => setStep(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            {onCancel && step !== 1 && !createdTenant && (
              <button type="button" className="launcher-cta-ghost" disabled={submitBusy} onClick={onCancel}>
                {t('wizard.backToHub')}
              </button>
            )}
          </header>

          {/* Step 1: Avatar + Name */}
          {step === 1 && (
            <>
              <div className="launcher-wizard-scroll">
                <div className="launcher-white-card">
                  <label htmlFor="launcher-agent-name" className="text-[12.5px] font-semibold text-[var(--text-heading)]">
                    {t('wizard.step1.nameLabel')}
                  </label>
                  <input
                    id="launcher-agent-name"
                    type="text"
                    className="launcher-field-input"
                    placeholder={t('wizard.step1.namePlaceholder')}
                    autoComplete="off"
                    value={nickname}
                    aria-invalid={nameTooLong}
                    onChange={(e) => setNickname(e.target.value)}
                  />
                  {nameTooLong && (
                    <p role="alert" className="text-[12px] text-[var(--state-danger-dot)]">
                      {t('wizard.step1.nameTooLong')}
                    </p>
                  )}
                </div>

                <div className="launcher-white-card">
                  <CatWardrobe variant="panel" value={catRecipe} onChange={setCatRecipe} role="chief" />
                </div>
              </div>

              <footer className="launcher-wizard-footer">
                <button
                  type="button"
                  className="launcher-cta-secondary"
                  onClick={() => setCatRecipe(rerollCat)}
                >
                  <Dices size={15} strokeWidth={2} aria-hidden="true" />
                  {t('wizard.step1.randomRoll')}
                </button>
                <button
                  type="button"
                  className="launcher-cta-primary"
                  disabled={!canLeaveStep1}
                  onClick={() => setStep(2)}
                >
                  {t('wizard.step1.next')}
                  <ArrowRight size={15} strokeWidth={2} aria-hidden="true" />
                </button>
              </footer>
            </>
          )}

          {/* Step 2: Recovery View or Dual-Model Setup */}
          {step === 2 && pendingDraft && (
            <>
              <div className="launcher-wizard-scroll">
                <div className="launcher-white-card" aria-live="polite">
                  <div className="flex items-center justify-between gap-2">
                    <strong className="text-[15px] text-[var(--text-heading)]">{t('wizard.step2.continueTitle', { name: pendingDraft.name })}</strong>
                    <span className="launcher-tag launcher-tag-amber">{t('wizard.step2.draftSaved')}</span>
                  </div>
                  <p className="text-[12.5px] text-[var(--text-secondary)]">
                    {t(submitBusy ? 'wizard.step2.preparing' : 'wizard.step2.draftDesc')}
                  </p>
                  <div className="flex flex-wrap gap-4 pt-1">
                    {PROVISION_STAGE_IDS.map((stageId, idx) => {
                      const done = idx <= stageRank;
                      const Icon = done ? CheckCircle2 : Circle;
                      return (
                        <span key={stageId} className="inline-flex items-center gap-1.5 text-[12.5px]">
                          <Icon
                            size={15}
                            aria-hidden="true"
                            className={done ? 'text-[var(--state-success-dot)]' : 'text-[var(--text-tertiary)]'}
                          />
                          {t(`wizard.stages.${stageId}`)}
                        </span>
                      );
                    })}
                  </div>
                  {submitError && (
                    <div role="alert" className="launcher-error-banner">
                      <CircleAlert size={15} className="shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{submitError}</span>
                    </div>
                  )}
                </div>
              </div>
              <footer className="launcher-wizard-footer">
                <button
                  type="button"
                  className="launcher-cta-ghost"
                  disabled={submitBusy}
                  onClick={() => {
                    clearPendingAvatar(pendingDraft.operationKey);
                    setPendingDraft(null);
                    setSubmitError('');
                    setProvisionStage(null);
                  }}
                >
                  {t('wizard.step2.discardDraft')}
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="launcher-cta-secondary"
                    disabled={submitBusy}
                    onClick={() => void runProvisioning(pendingDraft, true)}
                  >
                    {t('wizard.step2.checkProgress')}
                  </button>
                  <button
                    type="button"
                    className="launcher-cta-primary"
                    disabled={submitBusy}
                    onClick={() => void runProvisioning(pendingDraft, false)}
                  >
                    {submitBusy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                    {t('wizard.step2.continueCreate')}
                  </button>
                </div>
              </footer>
            </>
          )}

          {step === 2 && !pendingDraft && (
            <>
              <div className="launcher-wizard-scroll">
                {validProfiles.length > 0 && (
                  <div className="launcher-mode-switch" role="group" aria-label={t('wizard.step2.modelSource')}>
                    <button
                      type="button"
                      className="launcher-mode-btn"
                      data-active={modelMode === 'reuse'}
                      onClick={() => { setModelMode('reuse'); setSubmitError(''); }}
                    >
                      {t('wizard.step2.reuseSaved')}
                    </button>
                    <button
                      type="button"
                      className="launcher-mode-btn"
                      data-active={modelMode === 'new'}
                      onClick={() => { setModelMode('new'); setSubmitError(''); }}
                    >
                      {t('wizard.step2.addNew')}
                    </button>
                  </div>
                )}

                {modelMode === 'reuse' ? (
                  <div className="launcher-white-card">
                    <div className="space-y-1.5">
                      <label htmlFor="lw-reuse-exec" className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-heading)]">
                        <Zap size={14} aria-hidden="true" />
                        {t('wizard.step2.execModel')}
                        <span className="launcher-tag launcher-tag-green">{t('wizard.step2.execTag')}</span>
                      </label>
                      <p className="text-[12px] text-[var(--text-secondary)]">{t('wizard.step2.execHint')}</p>
                      <select
                        id="lw-reuse-exec"
                        className="launcher-field-input"
                        value={reuseExecId}
                        onChange={(e) => setReuseExecId(e.target.value)}
                      >
                        <option value="">{t('wizard.step2.execReuseNone')}</option>
                        {validProfiles.map((p) => (
                          <option key={p.profileId} value={p.profileId}>
                            {p.label.endsWith(p.modelId) ? p.label : `${p.label} · ${p.modelId}`}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1.5 pt-2">
                      <label htmlFor="lw-reuse-plan" className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-heading)]">
                        <Brain size={14} aria-hidden="true" />
                        {t('wizard.step2.planModel')}
                        <span className="launcher-tag launcher-tag-muted">{t('wizard.step2.planTag')}</span>
                      </label>
                      <p className="text-[12px] text-[var(--text-secondary)]">
                        {t(supportsRoleModelProfileIds ? 'wizard.step2.planHintSplit' : 'wizard.step2.planHintSingle')}
                      </p>
                      <select
                        id="lw-reuse-plan"
                        className="launcher-field-input"
                        disabled={!supportsRoleModelProfileIds}
                        value={reusePlanId}
                        onChange={(e) => setReusePlanId(e.target.value)}
                      >
                        <option value="">{t('wizard.step2.planReuseNone')}</option>
                        {validProfiles.map((p) => (
                          <option key={p.profileId} value={p.profileId}>
                            {p.label.endsWith(p.modelId) ? p.label : `${p.label} · ${p.modelId}`}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="launcher-white-card">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-[var(--text-heading)]">{t('wizard.step2.selectProvider')}</span>
                        {selectableProviders.extra.length > 0 && (
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] cursor-pointer"
                            onClick={() => setMoreProvidersOpen((v) => !v)}
                          >
                            <Search size={12} aria-hidden="true" />
                            {moreProvidersOpen
                              ? t('wizard.step2.collapseProviders')
                              : t('wizard.step2.allProviders', { count: selectableProviders.all.length })}
                          </button>
                        )}
                      </div>

                      <div className="launcher-provider-grid" role="group" aria-label={t('wizard.step2.commonProviders')}>
                        {visibleProviders.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            data-selected={provider.id === item.id}
                            className="launcher-provider-tile"
                            onClick={() => handleSelectProvider(item)}
                          >
                            <span className="truncate">{item.id === 'compatible' ? t('wizard.step2.customProvider') : item.name}</span>
                            {item.id === 'deepseek' && (
                              <span className="launcher-tag launcher-tag-green">
                                {t('wizard.step2.recommended')}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>

                      {moreProvidersOpen && (
                        <div className="space-y-2 pt-1">
                          <input
                            type="search"
                            className="launcher-field-input"
                            placeholder={t('wizard.step2.searchProviderPlaceholder')}
                            aria-label={t('wizard.step2.searchProvider')}
                            value={providerFilter}
                            onChange={(e) => setProviderFilter(e.target.value)}
                          />
                          <div className="max-h-32 overflow-y-auto grid grid-cols-2 gap-1.5">
                            {!filteredProviders.length && <p className="text-[12px]">{t('wizard.step2.noProviderMatch')}</p>}
                            {filteredProviders.map((item) => (
                              <button
                                key={item.id}
                                type="button"
                                className="rounded-[8px] px-2.5 py-1.5 text-left text-[12.5px] bg-[var(--canvas-surface-grouped)] hover:bg-[var(--glass-control-bg-hover)] cursor-pointer truncate"
                                onClick={() => handleSelectProvider(item)}
                              >
                                {item.name}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {provider.routes.length > 1 && (
                        <div className="space-y-1 pt-1">
                          <label htmlFor="lw-route" className="text-[12px] font-medium text-[var(--text-secondary)]">
                            {t('wizard.step2.protocolLabel')}
                          </label>
                          <select
                            id="lw-route"
                            className="launcher-field-input"
                            value={route.id}
                            onChange={(e) => {
                              const nextRoute = provider.routes.find((r) => r.id === e.target.value);
                              if (nextRoute) handleSelectProvider(provider, nextRoute);
                            }}
                          >
                            {provider.routes.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.id === 'deepseek-official' ? t('wizard.step2.deepseekRecommended') : protocolNames[r.protocol]}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {Array.from(route.url.matchAll(/\{(\w+)\}/g), ([, key]) => (
                        <div className="space-y-1" key={key}>
                          <label htmlFor={`lw-param-${key}`} className="text-[12px] font-medium text-[var(--text-secondary)]">
                            {parameterNames[key] ?? key}
                          </label>
                          <input
                            id={`lw-param-${key}`}
                            className="launcher-field-input"
                            value={routeParams[key] ?? ''}
                            autoComplete="off"
                            onChange={(e) => {
                              setRouteParams((prev) => ({ ...prev, [key]: e.target.value.trim() }));
                              resetProviderDraft();
                            }}
                          />
                        </div>
                      ))}

                      {!route.url && (
                        <div className="space-y-1">
                          <label htmlFor="lw-baseurl" className="text-[12px] font-medium text-[var(--text-secondary)]">
                            {t('wizard.step2.baseUrlLabel')}
                          </label>
                          <input
                            id="lw-baseurl"
                            type="url"
                            className="launcher-field-input"
                            placeholder="https://example.com/v1"
                            autoComplete="off"
                            spellCheck={false}
                            value={customUrl}
                            onChange={(e) => {
                              setCustomUrl(e.target.value);
                              resetProviderDraft();
                            }}
                          />
                        </div>
                      )}

                      <div className="space-y-1 pt-1">
                        <div className="flex items-center justify-between gap-2">
                          <label htmlFor="lw-apikey" className="text-[12.5px] font-semibold text-[var(--text-heading)]">
                            {t('wizard.step2.apiKeyLabel')}
                          </label>
                          {keyPage && (
                            <a
                              href={keyPage}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                            >
                              {t('wizard.step2.getKey')} <ExternalLink size={11} aria-hidden="true" />
                            </a>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="relative flex-1">
                            <input
                              id="lw-apikey"
                              type={showApiKey ? 'text' : 'password'}
                              className="launcher-field-input pr-9"
                              placeholder={t('wizard.step2.apiKeyPlaceholder')}
                              autoComplete="new-password"
                              value={apiKey}
                              onChange={(e) => {
                                discoverAbort.current?.abort();
                                setDiscoverBusy(false);
                                setDiscoveredIds(null);
                                savedProfileCache.current = {};
                                setApiKey(e.target.value);
                                setDiscoverNotice('');
                              }}
                            />
                            <button
                              type="button"
                              aria-label={t(showApiKey ? 'wizard.step2.hideKey' : 'wizard.step2.showKey')}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] hover:text-[var(--text-heading)] cursor-pointer"
                              onClick={() => setShowApiKey((v) => !v)}
                            >
                              {showApiKey ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                            </button>
                          </div>
                          {!route.offlineOnly && (
                            <button
                              type="button"
                              className="launcher-cta-secondary shrink-0"
                              disabled={!canDiscover || discoverBusy}
                              onClick={() => void handleDiscoverModels()}
                            >
                              {discoverBusy ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
                              {t('wizard.step2.fetchModels')}
                            </button>
                          )}
                        </div>
                        {client?.mode === 'fixture' && <p className="text-[12px] text-[var(--text-secondary)]">{t('wizard.step2.fixtureNoKey')}</p>}
                        {invalidKey && <p role="alert" className="text-[12px] text-[var(--state-danger-dot)]">{tSettings(`models.apiKeyErrors.${invalidKey}`)}</p>}
                        {discoverNotice && <p className="text-[12px] text-[var(--text-secondary)]">{discoverNotice}</p>}
                      </div>
                    </div>

                    <datalist id="lw-route-models">
                      {availableModels.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                    </datalist>
                    {/* Dual-Model Slots */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="launcher-white-card">
                        <div className="flex items-center justify-between gap-2">
                          <label htmlFor="lw-exec-model" className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-heading)]">
                            <Zap size={14} aria-hidden="true" />
                            {t('wizard.step2.execModel')}
                          </label>
                          <span className="launcher-tag launcher-tag-green">{t('wizard.step2.execTag')}</span>
                        </div>
                        <p className="text-[11.5px] text-[var(--text-secondary)]">{t('wizard.step2.execSlotHint')}</p>
                        <input
                          id="lw-exec-model" list="lw-route-models"
                          type="text"
                          className="launcher-field-input tabular-nums"
                          placeholder={execChipList[0]?.id ?? t('wizard.step2.execPlaceholder')}
                          autoComplete="off"
                          value={execModelInput}
                          onChange={(e) => {
                            userTouchedModelRef.current = true;
                            setExecModelInput(e.target.value);
                          }}
                        />
                        {execChipList.length > 0 && (
                          <div className="launcher-model-chips">
                            {execChipList.map((m) => (
                              <button
                                key={m.id}
                                type="button"
                                data-selected={execModelInput === m.id}
                                className="launcher-model-chip tabular-nums"
                                onClick={() => {
                                  userTouchedModelRef.current = true;
                                  setExecModelInput(m.id);
                                }}
                              >
                                {m.id}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="launcher-white-card">
                        <div className="flex items-center justify-between gap-2">
                          <label htmlFor="lw-plan-model" className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-heading)]">
                            <Brain size={14} aria-hidden="true" />
                            {t('wizard.step2.planModel')}
                          </label>
                          <span className="launcher-tag launcher-tag-muted">{t('wizard.step2.planTag')}</span>
                        </div>
                        <p className="text-[11.5px] text-[var(--text-secondary)]">{t('wizard.step2.planSlotHint')}</p>
                        <input
                          id="lw-plan-model" list="lw-route-models"
                          type="text"
                          className="launcher-field-input tabular-nums"
                          disabled={!supportsRoleModelProfileIds}
                          placeholder={t('wizard.step2.planPlaceholder')}
                          autoComplete="off"
                          value={planModelInput}
                          onChange={(e) => setPlanModelInput(e.target.value)}
                        />
                        {supportsRoleModelProfileIds && planChipList.length > 0 && (
                          <div className="launcher-model-chips">
                            {planModelInput && (
                              <button
                                type="button"
                                className="launcher-model-chip"
                                onClick={() => setPlanModelInput('')}
                              >
                                {t('wizard.step2.switchToShared')}
                              </button>
                            )}
                            {planChipList.map((m) => (
                              <button
                                key={m.id}
                                type="button"
                                data-selected={planModelInput === m.id}
                                className="launcher-model-chip tabular-nums"
                                onClick={() => setPlanModelInput(m.id)}
                              >
                                {m.id}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                )}

                <div className="launcher-allocation-bar" aria-live="polite">
                  <Sparkles size={15} className="shrink-0 text-[var(--state-ai-dot)]" aria-hidden="true" />
                  <span>{allocationSummary}</span>
                </div>

                {submitError && (
                  <div role="alert" className="launcher-error-banner">
                    <CircleAlert size={15} className="shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{submitError}</span>
                  </div>
                )}
              </div>

              <footer className="launcher-wizard-footer">
                <button
                  type="button"
                  className="launcher-cta-secondary"
                  disabled={submitBusy}
                  onClick={() => setStep(1)}
                >
                  <ArrowLeft size={15} strokeWidth={2} aria-hidden="true" />
                  {t('wizard.step2.prev')}
                </button>
                <button
                  type="button"
                  className="launcher-cta-primary"
                  disabled={!canCreate}
                  onClick={() => void handleStep2Submit()}
                >
                  {submitBusy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                  {t(submitBusy ? 'wizard.step2.creating' : 'wizard.step2.createAndNext')}
                  {!submitBusy && <ArrowRight size={15} strokeWidth={2} aria-hidden="true" />}
                </button>
              </footer>
            </>
          )}

          {/* Step 3: Multi-Channel Parallel Binding (Skippable) */}
          {step === 3 && (
            <>
              <div className="launcher-wizard-scroll">
                <div className="launcher-channel-tabs" role="tablist" aria-label={t('wizard.step3.selectChannel')}>
                  {PLATFORMS.map((platform, idx) => {
                    const s = channelQueries[idx]?.data;
                    const badgeLabel = !s
                      ? platform === 'feishu'
                        ? t('wizard.step3.recommended')
                        : t('wizard.connection.off')
                      : s.bound
                        ? t('wizard.step3.bound')
                        : s.connection === 'online'
                          ? t('wizard.step3.waitingPair')
                          : s.connection === 'connecting'
                            ? t('wizard.step3.connecting')
                            : platform === 'feishu'
                              ? t('wizard.step3.recommended')
                              : t(`wizard.connection.${s.connection}`);
                    const badgeClass = s?.bound
                      ? 'launcher-tag-green'
                      : s?.connection === 'online'
                        ? 'launcher-tag-amber'
                        : 'launcher-tag-muted';
                    return (
                      <button
                        key={platform}
                        type="button"
                        role="tab"
                        aria-selected={activePlatform === platform}
                        data-active={activePlatform === platform}
                        className="launcher-channel-tab"
                        onClick={() => {
                          setActivePlatform(platform);
                          setChannelError('');
                        }}
                      >
                        <span>{t(`wizard.platforms.${platform}`)}</span>
                        <span className={`launcher-tag ${badgeClass}`}>{badgeLabel}</span>
                      </button>
                    );
                  })}
                </div>

                {!client?.getChannel ? (
                  <div className="launcher-white-card">
                    <p className="text-[13px] text-[var(--text-secondary)]">
                      {t('wizard.step3.unsupportedBackend')}
                    </p>
                  </div>
                ) : !createdTenant ? (
                  <div className="launcher-white-card">
                    <p className="text-[13px] text-[var(--text-secondary)]">
                      {t('wizard.step3.createFirst')}
                    </p>
                  </div>
                ) : !activeChannel ? (
                  <div className="launcher-white-card">
                    <p className="text-[13px] text-[var(--text-secondary)]">
                      {t('wizard.step3.loadingChannel', { name: t(`wizard.platforms.${activePlatform}`) })}
                    </p>
                  </div>
                ) : (
                  <div className="launcher-white-card">
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-[14px] text-[var(--text-heading)]">
                        {t('wizard.step3.connectHeading', { name: t(`wizard.platforms.${activePlatform}`) })}
                      </strong>
                      <span
                        className={`launcher-tag ${
                          activeChannel.bound
                            ? 'launcher-tag-green'
                            : activeChannel.connection === 'online'
                              ? 'launcher-tag-amber'
                              : 'launcher-tag-muted'
                        }`}
                      >
                        {activeChannel.bound ? t('wizard.step3.bound') : t(`wizard.connection.${activeChannel.connection}`)}
                      </span>
                    </div>
                    <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
                      {t(`wizard.channelTips.${activePlatform}`)}
                    </p>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {CHANNEL_FIELDS[activePlatform].map(([field, label]) => (
                        <div key={field} className="space-y-1">
                          <label
                            htmlFor={`lw-ch-${activePlatform}-${field}`}
                            className="text-[12px] font-medium text-[var(--text-secondary)]"
                          >
                            {label}
                          </label>
                          <input
                            id={`lw-ch-${activePlatform}-${field}`}
                            type={field === 'appId' ? 'text' : 'password'}
                            className="launcher-field-input"
                            placeholder={t(activeChannel.configured ? 'wizard.step3.fieldSaved' : 'wizard.step3.fieldPlaceholder', { label })}
                            autoComplete={field === 'appId' ? 'off' : 'new-password'}
                            value={channelDrafts[activePlatform][field] ?? ''}
                            onChange={(e) =>
                              setChannelDrafts((prev) => ({
                                ...prev,
                                [activePlatform]: {
                                  ...prev[activePlatform],
                                  [field]: e.target.value.trim(),
                                },
                              }))
                            }
                          />
                        </div>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        className="launcher-cta-primary"
                        disabled={
                          channelBusy === activePlatform ||
                          CHANNEL_FIELDS[activePlatform].some(([field]) => !channelDrafts[activePlatform][field])
                        }
                        onClick={() => void handleChannelAction(activePlatform, 'save')}
                      >
                        {channelBusy === activePlatform && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
                        {t('wizard.step3.saveAndConnect')}
                      </button>
                      {activeChannel.configured && !activeChannel.enabled && (
                        <button
                          type="button"
                          className="launcher-cta-secondary"
                          disabled={channelBusy === activePlatform}
                          onClick={() => void handleChannelAction(activePlatform, 'reconnect')}
                        >
                          {t('wizard.step3.enableSaved')}
                        </button>
                      )}
                      {activeChannel.enabled && (
                        <button
                          type="button"
                          className="launcher-cta-ghost"
                          disabled={channelBusy === activePlatform}
                          onClick={() => void handleChannelAction(activePlatform, 'disable')}
                        >
                          {t('wizard.step3.disable')}
                        </button>
                      )}
                    </div>

                    {activeChannel.enabled && (
                      <div className="mt-1 pt-3 border-t border-[var(--canvas-hairline)] flex flex-wrap items-center justify-between gap-3">
                        {activeChannel.bound ? (
                          <>
                            <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--state-success-dot)]">
                              <Check size={14} aria-hidden="true" />
                              {t('wizard.step3.boundHint', { name: t(`wizard.platforms.${activePlatform}`) })}
                            </span>
                            <button
                              type="button"
                              className="launcher-cta-ghost"
                              disabled={channelBusy === activePlatform}
                              onClick={() => void handleChannelAction(activePlatform, 'unbind')}
                            >
                              {t('wizard.step3.unbind')}
                            </button>
                          </>
                        ) : activeChannel.requestedAt ? (
                          <>
                            <span className="text-[12.5px] text-[var(--text-primary)]">
                              {t('wizard.step3.pairRequest')}
                            </span>
                            <button
                              type="button"
                              className="launcher-cta-primary"
                              disabled={channelBusy === activePlatform}
                              onClick={() => void handleChannelAction(activePlatform, 'confirm')}
                            >
                              {t('wizard.step3.confirmMe')}
                            </button>
                          </>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[12.5px] text-[var(--text-secondary)]">
                                {t('wizard.step3.pairHint')}
                              </span>
                              {channelPairs[activePlatform]?.code && (
                                <span className="launcher-pair-code">{channelPairs[activePlatform]!.code}</span>
                              )}
                            </div>
                            <button
                              type="button"
                              className="launcher-cta-secondary"
                              disabled={channelBusy === activePlatform || activeChannel.connection !== 'online'}
                              onClick={() => void handleChannelAction(activePlatform, 'pair')}
                            >
                              {t(channelPairs[activePlatform]?.code ? 'wizard.step3.regenerateCode' : 'wizard.step3.generateCode')}
                            </button>
                          </>
                        )}
                      </div>
                    )}

                    {channelError && (
                      <div role="alert" className="launcher-error-banner">
                        <CircleAlert size={15} className="shrink-0 mt-0.5" aria-hidden="true" />
                        <span>{channelError}</span>
                      </div>
                    )}
                  </div>
                )}

                <p className="text-[12px] text-[var(--text-tertiary)] px-1">
                  {t('wizard.step3.footerHint')}
                </p>
              </div>

              <footer className="launcher-wizard-footer">
                <button type="button" className="launcher-cta-ghost" onClick={finishAndEnter}>
                  {t('wizard.step3.skip')}
                </button>
                <button type="button" className="launcher-cta-primary" onClick={finishAndEnter}>
                  {connectedPlatforms.length > 0
                    ? t('wizard.step3.finishWithCount', { count: connectedPlatforms.length })
                    : t('wizard.step3.finish')}
                </button>
              </footer>
            </>
          )}
        </section>
      </div>
    </div>
  );
};
