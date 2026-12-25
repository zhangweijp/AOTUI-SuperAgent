import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, ShieldCheck } from 'lucide-react';
import type {
  BootstrapStatusResponse,
  ModelProvider,
  ModelProviderRoute,
  UpsertModelProfileInput,
} from '../../../contracts/api';
import { useAppRuntime } from '../../../context/AppRuntimeContext';
import { useTranslation } from '../../../i18n/react';
import { createOperationKey } from '../../../services/local-api-client';
import { apiKeyFailure } from '../apiKey';
import {
  parameterNames,
  protocolNames,
  resolveTemplate,
  settingsError,
  usableEndpoint,
} from '../model-settings';
import { ApiKeyInput } from './ApiKeyInput';
import { EditorFooter } from './EditorFooter';
import { FoldSection } from './FoldSection';
import {
  normalizeEndpointKey,
  profileToEditableRow,
  providerGroupKey,
  validateEditableModels,
  writeCustomProviderMeta,
  writeModelOrder,
  type EditableModelRow,
  type ProviderGroup,
} from './grouping';
import { ModelListEditor } from './ModelListEditor';
import { useInvalidFocus } from './useInvalidFocus';

const bootstrapQueryKey = ['system', 'bootstrap-status'];

const providerKeyPages: Readonly<Record<string, string | undefined>> = {
  deepseek: 'https://platform.deepseek.com/api_keys',
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://platform.claude.com/settings/keys',
  google: 'https://aistudio.google.com/app/api-keys',
  openrouter: 'https://openrouter.ai/settings/keys',
  xai: 'https://console.x.ai/team/default/api-keys',
};

export interface ProviderEditorProps {
  /** Existing provider group when editing an existing row. */
  group?: ProviderGroup;
  /** Selected catalog provider when adding a new catalog provider. */
  catalogProvider?: ModelProvider;
  assignments?: BootstrapStatusResponse['modelAssignments'];
  repairing?: boolean;
  onClose: (changed: boolean, savedInfo?: { name: string; providerId: string }) => void;
  onBusyChange?: (busy: boolean) => void;
}

export function ProviderEditor({
  group,
  catalogProvider,
  assignments,
  repairing = false,
  onClose,
  onBusyChange,
}: ProviderEditorProps) {
  const { t } = useTranslation('settings');
  const { client } = useAppRuntime();
  const queryClient = useQueryClient();

  const isEditing = Boolean(group);
  const routes = group
    ? (group.route ? [group.route] : [])
    : (catalogProvider?.routes ?? []);
  const [routeId, setRouteId] = useState<string>(group?.providerId ?? routes[0]?.id ?? '');
  const activeRoute: ModelProviderRoute | undefined =
    group?.route ?? routes.find((r) => r.id === routeId) ?? routes[0];

  const [params, setParams] = useState<Record<string, string>>({});
  const [customUrl, setCustomUrl] = useState(group?.baseURL ?? '');
  const [displayName, setDisplayName] = useState(group?.displayName ?? '');
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [models, setModels] = useState<readonly EditableModelRow[]>(() =>
    group ? group.profiles.map(profileToEditableRow) : [],
  );
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [listBusy, setListBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saveError, setSaveError] = useState<string | undefined>();
  const cardRef = useInvalidFocus(attempt);

  useEffect(() => {
    onBusyChange?.(busy || listBusy);
  }, [busy, listBusy, onBusyChange]);

  const effectiveBaseURL = useMemo(() => {
    if (group) return group.baseURL;
    if (!activeRoute) return '';
    return activeRoute.url ? resolveTemplate(activeRoute.url, params) : customUrl.trim();
  }, [activeRoute, customUrl, group, params]);

  const templateKeys = useMemo(
    () => (group || !activeRoute?.url ? [] : Array.from(activeRoute.url.matchAll(/\{(\w+)\}/g), ([, k]) => k)),
    [activeRoute, group],
  );
  const hasSavedKey = Boolean(group?.allValid && !repairing);
  const trimmedKey = apiKeyDraft.trim();
  const keySyntaxError = apiKeyFailure(apiKeyDraft);
  const keyRequiredMissing = !hasSavedKey && !trimmedKey;
  const endpointInvalid = !effectiveBaseURL || /[{}]/.test(effectiveBaseURL) || !usableEndpoint(effectiveBaseURL);

  const validation = useMemo(
    () => validateEditableModels(models, activeRoute),
    [activeRoute, models],
  );
  const listEmpty = models.length === 0;
  const providerIdForLinks = group?.catalogProvider?.id ?? catalogProvider?.id;
  const keyPageUrl = providerIdForLinks ? providerKeyPages[providerIdForLinks] : undefined;

  const [refusedAttempt, setRefusedAttempt] = useState(0);
  const showRefused = refusedAttempt > 0;
  const showKeyError = Boolean(keySyntaxError || (showRefused && keyRequiredMissing));
  const showEndpointError = Boolean(showRefused && endpointInvalid);
  const showListError = Boolean(showRefused && listEmpty);

  const handleSubmit = useCallback(async () => {
    if (!client || busy || listBusy) return;
    setSaveError(undefined);

    if (
      keySyntaxError
      || keyRequiredMissing
      || endpointInvalid
      || listEmpty
      || validation.firstFailure !== null
    ) {
      if (endpointInvalid) setAdvancedOpen(true);
      setAttempt((prev) => prev + 1);
      setRefusedAttempt((prev) => prev + 1);
      return;
    }

    setBusy(true);
    try {
      const targetProviderId = group?.providerId ?? activeRoute!.id;
      const targetBaseURL = normalizeEndpointKey(effectiveBaseURL);
      const originalProfiles = group?.profiles ?? [];
      const retainedIds = new Set(models.map((m) => m.profileId).filter((id): id is string => Boolean(id)));
      const removedProfiles = originalProfiles.filter((p) => !retainedIds.has(p.profileId));

      // 1) Delete removed model profiles first so any active-usage conflict aborts cleanly.
      if (removedProfiles.length > 0) {
        if (!client.deleteModelProfile) {
          setSaveError(t('models.library.deleteUnsupported'));
          return;
        }
        for (const removed of removedProfiles) {
          await client.deleteModelProfile({
            operationKey: createOperationKey(),
            profileId: removed.profileId,
          });
        }
      }

      // 2) Upsert added and modified profiles.
      let sharedSourceProfileId: string | undefined = trimmedKey ? undefined : group?.sourceProfileId;

      for (const row of models) {
        const modelId = row.id.trim();
        const label = (row.name.trim() || modelId).slice(0, 120);
        const effortsChanged = JSON.stringify(row.reasoningEfforts ?? null) !== JSON.stringify(row.originalReasoningEfforts ?? null);

        if (row.profileId) {
          const labelChanged = label !== row.originalLabel;
          const mustRotateKey = Boolean(trimmedKey) || row.status !== 'valid';
          if (!mustRotateKey && !labelChanged && !effortsChanged) continue;
          const basePayload = {
            operationKey: createOperationKey(),
            profileId: row.profileId,
            providerId: targetProviderId,
            modelId: row.originalModelId ?? modelId,
            baseURL: targetBaseURL,
            label,
            ...(row.configurationRevision && {
              expectedRevision: row.configurationRevision,
              expectedLabel: row.originalLabel ?? row.id,
            }),
            ...(effortsChanged && { reasoningEfforts: row.reasoningEfforts ?? null }),
          };
          const payload: UpsertModelProfileInput =
            !mustRotateKey && row.configurationRevision && row.originalLabel !== undefined
              ? {
                  ...basePayload,
                  profileId: row.profileId,
                  expectedRevision: row.configurationRevision,
                  expectedLabel: row.originalLabel,
                  keepCredential: true,
                }
              : {
                  ...basePayload,
                  apiKey: trimmedKey,
                };
          const res = await client.upsertModelProfile(payload);
          sharedSourceProfileId ??= res.profile.profileId;
        } else {
          const basePayload = {
            operationKey: createOperationKey(),
            providerId: targetProviderId,
            modelId,
            baseURL: targetBaseURL,
            label,
            ...(row.reasoningEfforts !== undefined && { reasoningEfforts: row.reasoningEfforts }),
          };
          const payload: UpsertModelProfileInput = sharedSourceProfileId
            ? { ...basePayload, credentialSourceProfileId: sharedSourceProfileId }
            : { ...basePayload, apiKey: trimmedKey };
          const res = await client.upsertModelProfile(payload);
          if (!sharedSourceProfileId && res.profile.status === 'valid') {
            sharedSourceProfileId = res.profile.profileId;
          }
        }
      }

      // 3) Save non-secret local display metadata (order & optional custom display name).
      const gKey = providerGroupKey(targetProviderId, targetBaseURL);
      writeModelOrder(gKey, models.map((m) => m.id.trim()));
      if (group?.isCustom) {
        const nextName = displayName.trim();
        writeCustomProviderMeta(gKey, {
          ...(group.customRouteId && { customId: group.customRouteId }),
          ...(nextName && { displayName: nextName }),
        });
      }

      await queryClient.invalidateQueries({ queryKey: bootstrapQueryKey });
      if (isEditing) void queryClient.invalidateQueries({ queryKey: ['tenant'] });

      setApiKeyDraft('');
      const savedName = group?.isCustom
        ? (displayName.trim() || group.displayName)
        : (group?.displayName ?? catalogProvider?.name ?? targetProviderId);
      onClose(true, { name: savedName, providerId: targetProviderId });
    } catch (err) {
      setSaveError(settingsError(err));
      if (isEditing) void queryClient.invalidateQueries({ queryKey: bootstrapQueryKey });
    } finally {
      setBusy(false);
    }
  }, [
    activeRoute,
    busy,
    catalogProvider,
    client,
    displayName,
    effectiveBaseURL,
    endpointInvalid,
    group,
    isEditing,
    keyRequiredMissing,
    keySyntaxError,
    listBusy,
    listEmpty,
    models,
    onClose,
    queryClient,
    t,
    trimmedKey,
    validation.firstFailure,
  ]);

  const showAdvancedSection = Boolean(
    isEditing
    || routes.length > 1
    || templateKeys.length > 0
    || !activeRoute?.url
    || group?.isCustom,
  );

  return (
    <div ref={cardRef} className="dsh-editor" data-footer-note={Boolean(saveError) || undefined}>
      {/* Primary field: API key */}
      <div className="dsh-field">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="dsh-field-label">{t('models.library.keyLabel')}</span>
          {keyPageUrl && (
            <a
              href={keyPageUrl}
              target="_blank"
              rel="noreferrer"
              className="text-link inline-flex items-center gap-1 text-[12px]"
              onClick={(event) => {
                if (!window.humanConsoleBridge?.openExternal) return;
                event.preventDefault();
                void window.humanConsoleBridge.openExternal(keyPageUrl);
              }}
            >
              {t('models.getKey')} <ExternalLink size={12} aria-hidden="true" />
            </a>
          )}
        </div>
        <ApiKeyInput
          value={apiKeyDraft}
          saved={hasSavedKey}
          invalid={showKeyError}
          disabled={busy}
          autoFocus={repairing}
          placeholder={t(hasSavedKey ? 'models.library.keyReplacementPlaceholder' : 'models.pasteKeyPlaceholder')}
          onKeyDraftChange={(next) => {
            setApiKeyDraft(next);
            setSaveError(undefined);
          }}
        />
        {keySyntaxError ? (
          <p className="dsh-error" role="alert">{t(`models.apiKeyErrors.${keySyntaxError}`)}</p>
        ) : showRefused && keyRequiredMissing ? (
          <p className="dsh-error" role="alert">{t('models.library.keyRequired')}</p>
        ) : (
          <p className="dsh-field-hint flex items-center gap-1.5">
            <ShieldCheck size={13} className="shrink-0" aria-hidden="true" />
            <span>{t(hasSavedKey ? 'models.library.keyKeepHint' : 'models.localKeyNotice')}</span>
          </p>
        )}
      </div>

      {/* Model list editor */}
      <ModelListEditor
        models={models}
        route={activeRoute}
        baseURL={effectiveBaseURL}
        apiKey={trimmedKey || undefined}
        sourceProfileId={trimmedKey ? undefined : group?.sourceProfileId}
        assignments={assignments}
        collapsible={true}
        attempt={attempt}
        listFailure={showListError ? t('models.library.modelsRequired') : undefined}
        perRowFailures={validation.perRow}
        probeBlocked={keySyntaxError ? t(`models.apiKeyErrors.${keySyntaxError}`) : undefined}
        disabled={busy}
        onChange={(next) => {
          setModels(next);
          setSaveError(undefined);
        }}
        onBusyChange={setListBusy}
      />

      {/* Folded Advanced settings */}
      {showAdvancedSection && (
        <FoldSection
          title={t('models.library.advancedSettings')}
          open={advancedOpen}
          onToggle={setAdvancedOpen}
        >
          {group?.isCustom && (
            <div className="dsh-field">
              <span className="dsh-field-label">{t('models.library.displayName')}</span>
              <input
                className="apple-input w-full min-w-0 px-3 py-2 text-[13px]"
                type="text"
                value={displayName}
                placeholder={group.customRouteId ?? group.baseURL}
                disabled={busy}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </div>
          )}

          {!isEditing && routes.length > 1 && (
            <div className="dsh-field">
              <span className="dsh-field-label">{t('models.protocolLabel')}</span>
              <select
                className="apple-input w-full min-w-0 px-3 py-2 text-[13px]"
                value={activeRoute?.id ?? ''}
                disabled={busy}
                onChange={(event) => {
                  setRouteId(event.target.value);
                  setParams({});
                  setModels([]);
                }}
              >
                {routes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id === 'deepseek-official' ? 'DeepSeek Messages' : protocolNames[r.protocol]}
                  </option>
                ))}
              </select>
            </div>
          )}

          {templateKeys.map((paramKey) => (
            <div className="dsh-field" key={paramKey}>
              <span className="dsh-field-label">{parameterNames[paramKey] ?? paramKey}</span>
              <input
                className="apple-input w-full min-w-0 px-3 py-2 text-[13px]"
                type="text"
                value={params[paramKey] ?? ''}
                autoComplete="off"
                disabled={busy}
                aria-invalid={showEndpointError && !params[paramKey]?.trim()}
                onChange={(event) => setParams({ ...params, [paramKey]: event.target.value.trim() })}
              />
            </div>
          ))}

          <div className="dsh-field">
            <span className="dsh-field-label">{t('models.baseUrlLabel')}</span>
            <input
              className="apple-input w-full min-w-0 px-3 py-2 text-[13px] font-mono"
              type="url"
              value={effectiveBaseURL}
              readOnly={isEditing || Boolean(activeRoute?.url)}
              disabled={busy}
              placeholder="https://example.com/v1"
              aria-invalid={showEndpointError}
              onChange={(event) => setCustomUrl(event.target.value)}
            />
            {activeRoute?.note && <p className="dsh-field-hint">{activeRoute.note}</p>}
            {showEndpointError && <p className="dsh-error" role="alert">{t('models.baseUrlInvalid')}</p>}
          </div>

          {activeRoute && isEditing && (
            <p className="dsh-field-hint">
              {t('models.library.protocolReadOnly', { protocol: protocolNames[activeRoute.protocol] })}
            </p>
          )}
        </FoldSection>
      )}

      <EditorFooter
        busy={busy}
        submitDisabled={busy || listBusy}
        submitLabel={t(repairing ? 'models.updateKeyAndRetry' : 'models.library.apply')}
        submitBusyLabel={t('models.library.applying')}
        cancelLabel={t('models.library.cancel')}
        onCancel={() => onClose(false)}
        onSubmit={() => void handleSubmit()}
      >
        {saveError && <p className="dsh-error" role="alert">{saveError}</p>}
      </EditorFooter>
    </div>
  );
}
