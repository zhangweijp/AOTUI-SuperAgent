import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import type { BootstrapStatusResponse, CatalogModel, ModelProviderRoute } from '../../../contracts/api';
import { GlassButton, GlassSurface } from '../../../components/glass';
import { useAppRuntime } from '../../../context/AppRuntimeContext';
import { useTranslation } from '../../../i18n/react';
import { createOperationKey } from '../../../services/local-api-client';
import { settingsError } from '../model-settings';
import { FoldSection } from './FoldSection';
import {
  countAssignedEmployees,
  formatCapacity,
  type EditableModelRow,
  type ModelRowFailureField,
  type ModelRowFailures,
} from './grouping';
import { ModelRow } from './ModelRow';
import { shownFailures, useModelRows } from './useModelRows';

interface CandidateItem {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  input?: string[];
}

export interface ModelListEditorProps {
  models: readonly EditableModelRow[];
  route?: ModelProviderRoute;
  baseURL: string;
  apiKey?: string;
  sourceProfileId?: string;
  assignments?: BootstrapStatusResponse['modelAssignments'];
  collapsible?: boolean;
  attempt: number;
  listFailure?: string;
  perRowFailures: readonly ModelRowFailures[];
  probeBlocked?: string;
  disabled: boolean;
  onChange: (next: EditableModelRow[]) => void;
  onBusyChange?: (busy: boolean) => void;
}

export function ModelListEditor({
  models,
  route,
  baseURL,
  apiKey,
  sourceProfileId,
  assignments,
  collapsible = true,
  attempt,
  listFailure,
  perRowFailures,
  probeBlocked,
  disabled,
  onChange,
  onBusyChange,
}: ModelListEditorProps) {
  const { t } = useTranslation('settings');
  const { client } = useAppRuntime();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | undefined>();
  const [candidates, setCandidates] = useState<readonly CandidateItem[] | undefined>();
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(() => new Set());
  const [query, setQuery] = useState('');

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  const catalogQuery = useQuery({
    queryKey: ['system', 'model-catalog', route?.id],
    enabled: Boolean(client && route && route.count > 0),
    queryFn: ({ signal }) => client!.getCatalogModels(route!.id, { signal }),
    retry: false,
    staleTime: Infinity,
  });

  const builtinModels = catalogQuery.data?.models ?? [];
  const catalogById = useMemo(() => {
    const map = new Map<string, CatalogModel>();
    for (const item of builtinModels) map.set(item.id, item);
    return map;
  }, [builtinModels]);

  const failingSets = useMemo(
    () => perRowFailures.map((row) => new Set<ModelRowFailureField>(row.keys())),
    [perRowFailures],
  );
  const rowState = useModelRows(models, onChange, disabled, { attempt, failing: failingSets });

  const trimmedKey = apiKey?.trim() ?? '';
  const canProbeOnline = Boolean(
    client && route && !route.offlineOnly && baseURL.trim() && (trimmedKey || sourceProfileId) && !probeBlocked,
  );
  const canBrowseCatalog = Boolean(builtinModels.length > 0 && !disabled);

  const openPickerWith = (items: readonly CandidateItem[]) => {
    const deduped = [...new Map(items.map((item) => [item.id, item])).values()];
    if (deduped.length === 0) {
      setFailure(t('models.library.fetchEmpty'));
      return;
    }
    setQuery('');
    setFlipped(new Set());
    setCandidates(deduped);
  };

  const fetchOnlineModels = useCallback(async () => {
    if (!client || !route || !canProbeOnline) return;
    setBusy(true);
    setFailure(undefined);
    try {
      const payload = trimmedKey
        ? { operationKey: createOperationKey(), providerId: route.id, baseURL: baseURL.trim(), apiKey: trimmedKey }
        : { operationKey: createOperationKey(), providerId: route.id, baseURL: baseURL.trim(), sourceProfileId: sourceProfileId! };
      const result = await client.discoverModels(payload);
      if (!result.modelIds.length) {
        setFailure(t(result.truncated ? 'models.partialNoModels' : 'models.library.fetchEmpty'));
        return;
      }
      openPickerWith(
        result.modelIds.map((id) => {
          const cat = catalogById.get(id);
          return cat
            ? { id: cat.id, name: cat.name, contextWindow: cat.contextWindow, maxTokens: cat.maxTokens, input: cat.input }
            : { id };
        }),
      );
    } catch (err) {
      setFailure(settingsError(err, true));
    } finally {
      setBusy(false);
    }
  }, [baseURL, canProbeOnline, catalogById, client, route, sourceProfileId, t, trimmedKey]);

  const openBuiltinCatalog = () => {
    setFailure(undefined);
    openPickerWith(
      builtinModels.map((item) => ({
        id: item.id,
        name: item.name,
        contextWindow: item.contextWindow,
        maxTokens: item.maxTokens,
        input: item.input,
      })),
    );
  };

  const closePicker = useCallback(() => {
    setCandidates(undefined);
    setFlipped(new Set());
    setQuery('');
  }, []);

  useEffect(() => {
    if (!candidates) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closePicker();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [candidates, closePicker]);

  const configuredIds = useMemo(
    () => new Set(models.map((m) => m.id.trim()).filter(Boolean)),
    [models],
  );
  const pickedByDefault = (id: string) => configuredIds.size > 0 && configuredIds.has(id);
  const isPicked = (id: string) => pickedByDefault(id) !== flipped.has(id);

  const isRowProtected = (model: EditableModelRow) =>
    Boolean(model.profileId && countAssignedEmployees(model.profileId, assignments) > 0);

  const activeCandidates = candidates ?? [];
  const listedIds = new Set(activeCandidates.map((c) => c.id));
  const removedRows = new Set<number>();
  models.forEach((model, index) => {
    const id = model.id.trim();
    if (listedIds.has(id) && !isPicked(id) && !isRowProtected(model)) {
      removedRows.add(index);
    }
  });
  const keptRows = models.filter((_m, index) => !removedRows.has(index));
  const keptIds = new Set(keptRows.map((m) => m.id.trim()));
  const addedRows: EditableModelRow[] = activeCandidates
    .filter((c) => isPicked(c.id) && !keptIds.has(c.id))
    .map((c) => ({
      id: c.id,
      name: c.name && c.name !== c.id ? c.name : '',
      ...(c.contextWindow && { contextWindow: c.contextWindow }),
      ...(c.maxTokens && { maxTokens: c.maxTokens }),
      ...(c.input && { input: c.input }),
    }));

  const adoptPicked = () => {
    onChange([...keptRows, ...addedRows]);
    rowState.forget(removedRows);
    closePicker();
  };

  const trimmedQuery = query.trim().toLowerCase();
  const visibleCandidates = activeCandidates.filter((c) =>
    !trimmedQuery || `${c.id} ${c.name ?? ''}`.toLowerCase().includes(trimmedQuery),
  );
  const allVisiblePicked =
    visibleCandidates.length > 0 && visibleCandidates.every((c) => isPicked(c.id));

  const toggleCandidate = (id: string) => {
    const matchingRow = models.find((m) => m.id.trim() === id);
    if (matchingRow && isRowProtected(matchingRow) && isPicked(id)) return;
    setFlipped((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const toggleVisible = () => {
    const target = !allVisiblePicked;
    setFlipped((current) => {
      const next = new Set(current);
      for (const candidate of visibleCandidates) {
        const matchingRow = models.find((m) => m.id.trim() === candidate.id);
        if (!target && matchingRow && isRowProtected(matchingRow)) continue;
        if (pickedByDefault(candidate.id) === target) next.delete(candidate.id);
        else next.add(candidate.id);
      }
      return next;
    });
  };

  const totalAfterAdopt = keptRows.length + addedRows.length;
  const disableAdopt = totalAfterAdopt === 0;

  return (
    <FoldSection
      title={t('models.library.modelsTitle')}
      open={rowState.listOpen}
      collapsible={collapsible}
      onToggle={rowState.setListOpen}
      actions={
        <div className="flex items-center gap-1.5">
          {builtinModels.length > 0 && (
            <GlassButton
              type="button"
              variant="subtle"
              size="sm"
              disabled={!canBrowseCatalog || busy}
              onClick={openBuiltinCatalog}
            >
              {t('models.library.browseCatalog')}
            </GlassButton>
          )}
          {route && !route.offlineOnly && (
            <GlassButton
              type="button"
              variant="subtle"
              size="sm"
              disabled={disabled || busy || !canProbeOnline}
              title={
                probeBlocked
                  ? probeBlocked
                  : !baseURL.trim()
                    ? t('models.library.fetchNeedsBaseUrl')
                    : !trimmedKey && !sourceProfileId
                      ? t('models.library.fetchNeedsKey')
                      : undefined
              }
              onClick={() => void fetchOnlineModels()}
            >
              {busy ? t('models.library.fetching') : t('models.library.fetchModels')}
            </GlassButton>
          )}
        </div>
      }
      notice={
        (listFailure || failure) ? (
          <div className="space-y-1">
            {listFailure && <p className="dsh-error" role="alert">{listFailure}</p>}
            {failure && <p className="dsh-error" role="alert">{failure}</p>}
          </div>
        ) : null
      }
    >
      {models.length === 0 && (
        <p className="dsh-model-empty">{t('models.library.modelsEmptyHint')}</p>
      )}

      {rowState.rows.length > 0 && (
        <div className="dsh-model-list">
          {rowState.rows.map(({ model, key, expanded, order, marked }, index) => (
            <ModelRow
              key={key}
              model={model}
              rowKey={key}
              position={index + 1}
              order={order}
              route={route}
              catalogInfo={catalogById.get(model.id.trim())}
              assignments={assignments}
              expanded={expanded}
              failures={shownFailures(marked, perRowFailures[index] ?? new Map())}
              disabled={disabled}
              onChange={(next) => {
                onChange(models.map((row, at) => (at === index ? next : row)));
              }}
              onToggle={() => rowState.toggle(index)}
              onRemove={() => {
                onChange(models.filter((_row, at) => at !== index));
                rowState.forget(new Set([index]));
              }}
            />
          ))}
        </div>
      )}

      <button
        type="button"
        className="dsh-add-model-btn"
        disabled={disabled}
        onClick={() => onChange([...models, { id: '', name: '' }])}
      >
        <Plus size={14} aria-hidden="true" />
        {t('models.library.addModelRow')}
      </button>

      {candidates !== undefined && typeof document !== 'undefined' && createPortal(
        <div
          className="dsh-modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closePicker();
          }}
        >
          <GlassSurface
            variant="sheet"
            role="dialog"
            aria-modal="true"
            aria-label={t('models.library.fetchTitle')}
            className="dsh-modal dsh-fetch-dialog"
          >
            <header className="dsh-modal-header">
              <div>
                <h2 className="dsh-modal-title">{t('models.library.fetchTitle')}</h2>
                <p className="dsh-modal-desc">{t('models.library.fetchDescription')}</p>
              </div>
              <button
                type="button"
                className="dsh-icon-btn"
                aria-label={t('models.library.close')}
                onClick={closePicker}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            <div className="dsh-candidate-toolbar">
              <input
                className="apple-input flex-1 min-w-0 px-3 py-1.5 text-[13px]"
                type="search"
                autoFocus
                value={query}
                placeholder={t('models.library.fetchSearch')}
                aria-label={t('models.library.fetchSearch')}
                onChange={(event) => setQuery(event.target.value)}
              />
              <GlassButton
                type="button"
                variant="ghost"
                size="sm"
                disabled={visibleCandidates.length === 0}
                onClick={toggleVisible}
              >
                {t(allVisiblePicked ? 'models.library.fetchDeselectAll' : 'models.library.fetchSelectAll')}
              </GlassButton>
            </div>

            {visibleCandidates.length === 0 ? (
              <p className="dsh-candidate-empty" role="status">{t('models.library.fetchNoMatches')}</p>
            ) : (
              <ul className="dsh-candidate-list">
                {visibleCandidates.map((candidate) => {
                  const matchingRow = models.find((m) => m.id.trim() === candidate.id);
                  const protectedRow = Boolean(matchingRow && isRowProtected(matchingRow));
                  const checked = isPicked(candidate.id);
                  return (
                    <li key={candidate.id} className="dsh-candidate-item">
                      <label
                        className="dsh-candidate-label"
                        title={candidate.name ? `${candidate.name} (${candidate.id})` : candidate.id}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={protectedRow}
                          onChange={() => toggleCandidate(candidate.id)}
                        />
                        <span className="dsh-candidate-id font-mono">{candidate.id}</span>
                        <span className="dsh-candidate-meta">
                          {candidate.contextWindow ? formatCapacity(candidate.contextWindow) : null}
                          {candidate.input?.includes('image') ? ` · ${t('models.library.inputImage')}` : null}
                          {protectedRow ? ` · ${t('models.library.inUseShort')}` : null}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}

            <footer className="dsh-modal-footer">
              <GlassButton type="button" variant="subtle" onClick={closePicker}>
                {t('models.library.cancel')}
              </GlassButton>
              <GlassButton
                type="button"
                variant="prominent"
                disabled={disableAdopt}
                title={disableAdopt ? t('models.library.fetchKeepOne') : undefined}
                onClick={adoptPicked}
              >
                {t('models.library.fetchAdopt')}
              </GlassButton>
            </footer>
          </GlassSurface>
        </div>,
        document.body,
      )}
    </FoldSection>
  );
}
