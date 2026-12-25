import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ModelProtocol, ModelProvider } from '../../../contracts/api';
import { useAppRuntime } from '../../../context/AppRuntimeContext';
import { useTranslation } from '../../../i18n/react';
import { createOperationKey } from '../../../services/local-api-client';
import { apiKeyFailure } from '../apiKey';
import { protocolNames, settingsError, usableEndpoint } from '../model-settings';
import { ApiKeyInput } from './ApiKeyInput';
import { EditorFooter } from './EditorFooter';
import {
  CUSTOM_ROUTE_PATTERN,
  normalizeEndpointKey,
  protocolRouteIdForCustom,
  providerGroupKey,
  validateEditableModels,
  writeCustomProviderMeta,
  writeModelOrder,
  type EditableModelRow,
} from './grouping';
import { ModelListEditor } from './ModelListEditor';
import { useInvalidFocus } from './useInvalidFocus';

const bootstrapQueryKey = ['system', 'bootstrap-status'];

const ENDPOINT_PLACEHOLDERS: Readonly<Record<ModelProtocol, string>> = {
  chat: 'https://gateway.example/v1',
  responses: 'https://gateway.example/v1',
  anthropic: 'https://gateway.example',
  google: 'https://gateway.example/v1beta',
};

export interface CustomProviderCardProps {
  compatibleProvider: ModelProvider;
  takenRouteIds: readonly string[];
  onClose: (changed: boolean, savedInfo?: { name: string; providerId: string }) => void;
  onBusyChange?: (busy: boolean) => void;
}

export function CustomProviderCard({
  compatibleProvider,
  takenRouteIds,
  onClose,
  onBusyChange,
}: CustomProviderCardProps) {
  const { t } = useTranslation('settings');
  const { client } = useAppRuntime();
  const queryClient = useQueryClient();

  const availableRoutes = compatibleProvider.routes;
  const [routeId, setRouteId] = useState(availableRoutes[0]?.id ?? 'compatible');
  const activeRoute = availableRoutes.find((r) => r.id === routeId) ?? availableRoutes[0];
  const protocol: ModelProtocol = activeRoute?.protocol ?? 'chat';

  const [customId, setCustomId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [baseURL, setBaseURL] = useState('');
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [models, setModels] = useState<readonly EditableModelRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [listBusy, setListBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [refusedAttempt, setRefusedAttempt] = useState(0);
  const [failure, setFailure] = useState<string | undefined>();
  const cardRef = useInvalidFocus(attempt);

  useEffect(() => {
    onBusyChange?.(busy || listBusy);
  }, [busy, listBusy, onBusyChange]);

  const trimmedId = customId.trim();
  const idSyntaxInvalid = trimmedId.length > 0 && !CUSTOM_ROUTE_PATTERN.test(trimmedId);
  const idTaken = trimmedId.length > 0 && takenRouteIds.includes(trimmedId);
  const trimmedUrl = baseURL.trim();
  const urlSyntaxInvalid = trimmedUrl.length > 0 && !usableEndpoint(trimmedUrl);
  const trimmedKey = apiKeyDraft.trim();
  const keySyntaxError = apiKeyFailure(apiKeyDraft);
  const validation = useMemo(() => validateEditableModels(models, activeRoute), [activeRoute, models]);

  const showRefused = refusedAttempt > 0;
  const idError = idTaken
    ? t('models.library.customRouteTaken')
    : idSyntaxInvalid || (showRefused && !trimmedId)
      ? t('models.library.customRouteInvalid')
      : undefined;
  const urlError = urlSyntaxInvalid
    ? t('models.library.customBaseUrlInvalid')
    : showRefused && !trimmedUrl
      ? t('models.library.customNeedsBaseUrl')
      : undefined;
  const keyError = keySyntaxError
    ? t(`models.apiKeyErrors.${keySyntaxError}`)
    : showRefused && !trimmedKey
      ? t('models.library.keyRequired')
      : undefined;
  const listError = showRefused && models.length === 0 ? t('models.library.customNeedsModels') : undefined;

  const handleCreate = useCallback(async () => {
    if (!client || busy || listBusy) return;
    setFailure(undefined);

    if (
      !trimmedId
      || idSyntaxInvalid
      || idTaken
      || !trimmedUrl
      || urlSyntaxInvalid
      || !trimmedKey
      || keySyntaxError
      || models.length === 0
      || validation.firstFailure !== null
    ) {
      setAttempt((prev) => prev + 1);
      setRefusedAttempt((prev) => prev + 1);
      return;
    }

    setBusy(true);
    try {
      const targetRouteId = activeRoute?.id ?? protocolRouteIdForCustom(protocol);
      const targetBaseURL = normalizeEndpointKey(trimmedUrl);
      let sourceProfileId: string | undefined;

      for (const row of models) {
        const modelId = row.id.trim();
        const label = (row.name.trim() || modelId).slice(0, 120);
        const res = await client.upsertModelProfile({
          operationKey: createOperationKey(),
          providerId: targetRouteId,
          modelId,
          baseURL: targetBaseURL,
          label,
          ...(sourceProfileId ? { credentialSourceProfileId: sourceProfileId } : { apiKey: trimmedKey }),
          ...(row.reasoningEfforts !== undefined && { reasoningEfforts: row.reasoningEfforts }),
        });
        if (!sourceProfileId) sourceProfileId = res.profile.profileId;
      }

      const gKey = providerGroupKey(targetRouteId, targetBaseURL);
      const effectiveName = displayName.trim() || trimmedId;
      writeCustomProviderMeta(gKey, { customId: trimmedId, displayName: effectiveName });
      writeModelOrder(gKey, models.map((m) => m.id.trim()));
      await queryClient.invalidateQueries({ queryKey: bootstrapQueryKey });

      onClose(true, { name: effectiveName, providerId: trimmedId });
    } catch (err) {
      setFailure(settingsError(err));
    } finally {
      setBusy(false);
    }
  }, [
    activeRoute,
    busy,
    client,
    displayName,
    idSyntaxInvalid,
    idTaken,
    keySyntaxError,
    listBusy,
    models,
    onClose,
    protocol,
    queryClient,
    trimmedId,
    trimmedKey,
    trimmedUrl,
    urlSyntaxInvalid,
    validation.firstFailure,
  ]);

  return (
    <div ref={cardRef} className="dsh-editor" data-footer-note={Boolean(failure) || undefined}>
      <div className="dsh-field-pair">
        <div className="dsh-field">
          <span className="dsh-field-label">{t('models.library.customRoute')}</span>
          <input
            className="apple-input w-full min-w-0 px-3 py-2 text-[13px] font-mono"
            type="text"
            value={customId}
            placeholder="acme-gateway"
            aria-label={t('models.library.customRoute')}
            aria-invalid={Boolean(idError)}
            disabled={busy}
            onChange={(event) => setCustomId(event.target.value)}
          />
          {idError ? (
            <p className="dsh-error" role="alert">{idError}</p>
          ) : (
            <p className="dsh-field-hint">{t('models.library.customRouteHint')}</p>
          )}
        </div>

        <div className="dsh-field">
          <span className="dsh-field-label">{t('models.library.displayName')}</span>
          <input
            className="apple-input w-full min-w-0 px-3 py-2 text-[13px]"
            type="text"
            value={displayName}
            placeholder={trimmedId || t('models.library.displayName')}
            aria-label={t('models.library.displayName')}
            disabled={busy}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </div>
      </div>

      <div className="dsh-field-pair">
        <div className="dsh-field">
          <span className="dsh-field-label">{t('models.library.customApi')}</span>
          <select
            className="apple-input w-full min-w-0 px-3 py-2 text-[13px]"
            value={routeId}
            aria-label={t('models.library.customApi')}
            disabled={busy}
            onChange={(event) => setRouteId(event.target.value)}
          >
            {availableRoutes.map((route) => (
              <option key={route.id} value={route.id}>
                {protocolNames[route.protocol]}
              </option>
            ))}
          </select>
        </div>

        <div className="dsh-field">
          <span className="dsh-field-label">{t('models.baseUrlLabel')}</span>
          <input
            className="apple-input w-full min-w-0 px-3 py-2 text-[13px] font-mono"
            type="url"
            value={baseURL}
            placeholder={ENDPOINT_PLACEHOLDERS[protocol]}
            aria-label={t('models.baseUrlLabel')}
            aria-invalid={Boolean(urlError)}
            disabled={busy}
            onChange={(event) => setBaseURL(event.target.value)}
          />
          {urlError && <p className="dsh-error" role="alert">{urlError}</p>}
        </div>
      </div>

      <div className="dsh-field">
        <span className="dsh-field-label">{t('models.library.keyLabel')}</span>
        <ApiKeyInput
          value={apiKeyDraft}
          invalid={Boolean(keyError)}
          disabled={busy}
          placeholder={t('models.pasteKeyPlaceholder')}
          onKeyDraftChange={(next) => {
            setApiKeyDraft(next);
            setFailure(undefined);
          }}
        />
        {keyError && <p className="dsh-error" role="alert">{keyError}</p>}
      </div>

      <ModelListEditor
        models={models}
        route={activeRoute}
        baseURL={trimmedUrl}
        apiKey={trimmedKey || undefined}
        collapsible={false}
        attempt={attempt}
        listFailure={listError}
        perRowFailures={validation.perRow}
        probeBlocked={urlSyntaxInvalid ? t('models.library.customBaseUrlInvalid') : keySyntaxError ? t(`models.apiKeyErrors.${keySyntaxError}`) : undefined}
        disabled={busy}
        onChange={setModels}
        onBusyChange={setListBusy}
      />

      <EditorFooter
        busy={busy}
        submitDisabled={busy || listBusy}
        submitLabel={t('models.library.create')}
        submitBusyLabel={t('models.library.creating')}
        cancelLabel={t('models.library.cancel')}
        onCancel={() => onClose(false)}
        onSubmit={() => void handleCreate()}
      >
        {failure && <p className="dsh-error" role="alert">{failure}</p>}
      </EditorFooter>
    </div>
  );
}
