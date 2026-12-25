import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Plus, X } from 'lucide-react';
import type {
  BootstrapStatusResponse,
  ModelProfileSummary,
  ModelProvider,
} from '../../contracts/api';
import { GlassButton, GlassSurface, SegmentedControl } from '../../components/glass';
import { useAppRuntime } from '../../context/AppRuntimeContext';
import { useTranslation } from '../../i18n/react';
import { createOperationKey } from '../../services/local-api-client';
import { useUiStore } from '../../stores/ui-preferences';
import { matchesProvider, providerOptions, settingsError } from './model-settings';
import { CustomProviderCard } from './models/CustomProviderCard';
import {
  groupModelProfiles,
  readCustomProviderMeta,
  readModelOrder,
  writeCustomProviderMeta,
  type ProviderGroup,
} from './models/grouping';
import { ProviderEditor } from './models/ProviderEditor';
import './model-settings.css';

const bootstrapQueryKey = ['system', 'bootstrap-status'];

type Assignments = BootstrapStatusResponse['modelAssignments'];
type AddMode = 'catalog' | 'custom';

function formatProviderTarget(name: string, id: string): string {
  return name === id ? id : `${name} (${id})`;
}

type ModelPageProps = {
  profiles: ModelProfileSummary[];
  modelAssignments?: Assignments;
  repairProfile?: ModelProfileSummary;
  supported?: string[];
  directory?: ModelProvider[];
};

export function ModelSettingsPage({
  profiles,
  modelAssignments,
  repairProfile,
  supported,
  directory,
}: ModelPageProps) {
  const { t, locale } = useTranslation('settings');
  const { client } = useAppRuntime();
  const queries = useQueryClient();
  const draft = useUiStore((s) => s.pendingProvisioningDraft);

  const providers = useMemo(() => providerOptions(directory, supported), [directory, supported]);
  const catalogProviders = useMemo(
    () => providers.filter((p) => p.routes.length > 0 && p.id !== 'compatible'),
    [providers],
  );
  const compatibleProvider = useMemo(
    () => providers.find((p) => p.id === 'compatible' && p.routes.length > 0),
    [providers],
  );

  const [metaVersion, setMetaVersion] = useState(0);
  const customMeta = useMemo(() => readCustomProviderMeta(), [metaVersion, profiles]);
  const modelOrder = useMemo(() => readModelOrder(), [metaVersion, profiles]);

  const groups = useMemo(
    () => groupModelProfiles(profiles, providers, modelAssignments, customMeta, modelOrder),
    [customMeta, modelAssignments, modelOrder, profiles, providers],
  );

  const hasValidProfile = profiles.some((p) => p.status === 'valid');
  const [editingGroupKey, setEditingGroupKey] = useState<string | null>(() => {
    if (!repairProfile) return null;
    const match = groups.find((g) => g.profiles.some((p) => p.profileId === repairProfile.profileId));
    return match?.key ?? null;
  });
  const [addOpen, setAddOpen] = useState(() => !repairProfile && profiles.length === 0 && !draft);
  const [addMode, setAddMode] = useState<AddMode>('catalog');
  const [visitedModes, setVisitedModes] = useState<ReadonlySet<AddMode>>(() => new Set(['catalog']));
  const [selectedCatalogId, setSelectedCatalogId] = useState<string>(catalogProviders[0]?.id ?? '');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [customBusy, setCustomBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ProviderGroup | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | undefined>();
  const [savedNotice, setSavedNotice] = useState<string | undefined>();

  useEffect(() => {
    void queries.invalidateQueries({ queryKey: bootstrapQueryKey, exact: true });
  }, [queries]);

  useEffect(() => {
    if (!deleteTarget) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !deleting) {
        setDeleteTarget(null);
        setDeleteError(undefined);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deleteTarget, deleting]);

  const filteredCatalog = useMemo(
    () => catalogProviders.filter((p) => matchesProvider(p, catalogSearch)),
    [catalogProviders, catalogSearch],
  );
  const activeCatalogProvider =
    catalogProviders.find((p) => p.id === selectedCatalogId) ?? filteredCatalog[0] ?? catalogProviders[0];

  const takenRouteIds = useMemo(() => {
    const ids = new Set<string>();
    for (const p of providers) {
      ids.add(p.id);
      for (const r of p.routes) ids.add(r.id);
    }
    for (const g of groups) {
      if (g.customRouteId) ids.add(g.customRouteId);
    }
    return [...ids];
  }, [groups, providers]);

  const handleSaved = useCallback((
    changed: boolean,
    info?: { name: string; providerId: string },
    wasRepairing = false,
  ) => {
    setEditingGroupKey(null);
    setAddOpen(false);
    setCatalogBusy(false);
    setCustomBusy(false);
    if (!changed) {
      if (wasRepairing) useUiStore.getState().setActiveTab('chief');
      return;
    }
    setMetaVersion((v) => v + 1);
    if (info) {
      setSavedNotice(t('models.library.savedNotice', {
        provider: formatProviderTarget(info.name, info.providerId),
      }));
    }
    if (wasRepairing) {
      useUiStore.getState().setActiveTab('chief');
    }
  }, [t]);

  const confirmDelete = useCallback(async () => {
    if (!client?.deleteModelProfile || !deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError(undefined);
    try {
      for (const profile of deleteTarget.profiles) {
        await client.deleteModelProfile({
          operationKey: createOperationKey(),
          profileId: profile.profileId,
        });
      }
      writeCustomProviderMeta(deleteTarget.key, null);
      setMetaVersion((v) => v + 1);
      await queries.invalidateQueries({ queryKey: bootstrapQueryKey });
      if (editingGroupKey === deleteTarget.key) setEditingGroupKey(null);
      setDeleteTarget(null);
      setSavedNotice(undefined);
    } catch (err) {
      setDeleteError(settingsError(err));
    } finally {
      setDeleting(false);
    }
  }, [client, deleteTarget, deleting, editingGroupKey, queries]);

  const switchMode = (next: AddMode) => {
    setAddMode(next);
    setVisitedModes((prev) => new Set([...prev, next]));
  };

  const bothOffered = catalogProviders.length > 0 && Boolean(compatibleProvider);
  const effectiveAddMode: AddMode = bothOffered ? addMode : compatibleProvider ? 'custom' : 'catalog';
  const switchLocked = catalogBusy || customBusy;
  const isMounted = (mode: AddMode) => effectiveAddMode === mode || visitedModes.has(mode);
  const canDeleteGroups = Boolean(client?.deleteModelProfile);

  return (
    <div className="model-scroll flex-1 min-h-0 overflow-y-auto">
      <section aria-labelledby="model-page-title" className="model-page dsh-models-section">
        <div className="model-heading">
          <h1 className="font-display text-[22px] tracking-[-0.025em] font-semibold" id="model-page-title">
            {t('models.titleLibrary')}
          </h1>
          {repairProfile && (
            <GlassButton variant="ghost" onClick={() => useUiStore.getState().setActiveTab('chief')}>
              <ArrowLeft size={15} aria-hidden="true" />{t('models.backToChat')}
            </GlassButton>
          )}
        </div>
        <p className="mt-1.5 mb-5 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
          {t(!hasValidProfile && profiles.length > 0 ? 'models.descNoValid' : 'models.library.intro')}
        </p>

        {savedNotice && (
          <p className="dsh-saved-notice" role="status" aria-live="polite">
            {savedNotice}
          </p>
        )}

        {/* Provider Rows (DeepSeek Harness pattern) */}
        {groups.length > 0 && (
          <ul className="dsh-provider-rows" aria-label={t('models.savedModelsLabel')}>
            {groups.map((group) => {
              const isOpen = !addOpen && editingGroupKey === group.key;
              const isRepairing = Boolean(
                repairProfile && group.profiles.some((p) => p.profileId === repairProfile.profileId),
              );
              const routeLabel = group.customRouteId ?? group.providerId;
              const modelPreview = group.profiles.map((p) => p.modelId).join(locale === 'zh-CN' ? '、' : ', ');

              return (
                <li
                  key={group.key}
                  className={`dsh-row-card ${isOpen ? 'dsh-row-card-open' : ''}`}
                >
                  <div className="dsh-row-head">
                    <span className="dsh-row-identity">
                      <span className="dsh-row-name">{group.displayName}</span>
                      {isOpen && routeLabel !== group.displayName && (
                        <span className="dsh-editor-route font-mono">{routeLabel}</span>
                      )}
                      {group.isCustom && (
                        <span className="dsh-row-tag">{t('models.library.customTag')}</span>
                      )}
                      {group.allValid ? (
                        <span
                          className="dsh-credential-dot dsh-credential-dot-valid"
                          role="img"
                          aria-label={t('models.library.credentialConfigured')}
                          title={t('models.library.credentialConfigured')}
                        />
                      ) : (
                        <span className="dsh-credential-missing">
                          <span className="dsh-credential-dot dsh-credential-dot-missing" aria-hidden="true" />
                          {t('models.library.credentialMissing')}
                        </span>
                      )}
                    </span>

                    <span className="dsh-row-actions">
                      {!isOpen && (
                        <button
                          type="button"
                          className="dsh-compact-btn"
                          aria-label={t('models.library.editProvider', { provider: formatProviderTarget(group.displayName, routeLabel) })}
                          onClick={() => {
                            setSavedNotice(undefined);
                            setAddOpen(false);
                            setEditingGroupKey(group.key);
                          }}
                        >
                          {t('models.library.edit')}
                        </button>
                      )}
                      {canDeleteGroups && (
                        <button
                          type="button"
                          className="dsh-compact-btn dsh-compact-btn-danger"
                          disabled={!group.removable}
                          title={group.removable ? undefined : t('models.library.deleteBlockedInUse')}
                          aria-label={t('models.library.removeProvider', { provider: formatProviderTarget(group.displayName, routeLabel) })}
                          onClick={() => {
                            setSavedNotice(undefined);
                            setDeleteError(undefined);
                            setDeleteTarget(group);
                          }}
                        >
                          {t('models.library.remove')}
                        </button>
                      )}
                    </span>
                  </div>

                  {!isOpen && (
                    <div className="dsh-row-sub">
                      <span className="font-mono truncate" title={modelPreview}>
                        {modelPreview}
                      </span>
                      {group.assignedEmployees > 0 && (
                        <span className="dsh-row-usage">
                          {t('models.library.inUseCount', { count: group.assignedEmployees })}
                        </span>
                      )}
                    </div>
                  )}

                  {isOpen && (
                    <ProviderEditor
                      key={group.key}
                      group={group}
                      assignments={modelAssignments}
                      repairing={isRepairing}
                      onClose={(changed, info) => handleSaved(changed, info, isRepairing)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {/* Inline Add Provider Block */}
        <div className="dsh-add-block">
          {addOpen ? (
            <div className="dsh-add-card">
              <div className="dsh-add-modes">
                {bothOffered ? (
                  <SegmentedControl
                    ariaLabel={t('models.library.addMode')}
                    value={effectiveAddMode}
                    disabled={switchLocked}
                    onChange={switchMode}
                    options={[
                      { id: 'catalog', label: t('models.library.addCatalog') },
                      { id: 'custom', label: t('models.library.addCustom') },
                    ]}
                  />
                ) : (
                  <span className="dsh-row-name">
                    {t(effectiveAddMode === 'catalog' ? 'models.library.addCatalog' : 'models.library.addCustom')}
                  </span>
                )}
                <p className="dsh-field-hint">
                  {t(effectiveAddMode === 'catalog' ? 'models.library.addCatalogHint' : 'models.library.addCustomHint')}
                </p>
              </div>

              {isMounted('catalog') && activeCatalogProvider && (
                <div className="dsh-add-panel" hidden={effectiveAddMode !== 'catalog'}>
                  <div className="dsh-field">
                    <div className="flex items-center justify-between gap-2">
                      <span className="dsh-field-label">{t('models.providerLabel')}</span>
                      {catalogProviders.length > 10 && (
                        <input
                          type="search"
                          className="apple-input h-7 w-48 px-2.5 text-[12px]"
                          value={catalogSearch}
                          disabled={catalogBusy}
                          placeholder={t('models.searchProviderPlaceholder')}
                          aria-label={t('models.searchProvider')}
                          onChange={(event) => {
                            const next = event.target.value;
                            setCatalogSearch(next);
                            const matched = catalogProviders.filter((p) => matchesProvider(p, next));
                            if (matched.length > 0 && !matched.some((p) => p.id === selectedCatalogId)) {
                              setSelectedCatalogId(matched[0].id);
                            }
                          }}
                        />
                      )}
                    </div>
                    <select
                      className="apple-input w-full min-w-0 px-3 py-2 text-[13px]"
                      value={activeCatalogProvider.id}
                      disabled={catalogBusy}
                      aria-label={t('models.providerLabel')}
                      onChange={(event) => setSelectedCatalogId(event.target.value)}
                    >
                      {(filteredCatalog.length > 0 ? filteredCatalog : catalogProviders).map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </div>

                  <ProviderEditor
                    key={activeCatalogProvider.id}
                    catalogProvider={activeCatalogProvider}
                    assignments={modelAssignments}
                    onClose={(changed, info) => handleSaved(changed, info, false)}
                    onBusyChange={setCatalogBusy}
                  />
                </div>
              )}

              {isMounted('custom') && compatibleProvider && (
                <div className="dsh-add-panel" hidden={effectiveAddMode !== 'custom'}>
                  <CustomProviderCard
                    compatibleProvider={compatibleProvider}
                    takenRouteIds={takenRouteIds}
                    onClose={(changed, info) => handleSaved(changed, info, false)}
                    onBusyChange={setCustomBusy}
                  />
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              className="dsh-add-btn"
              onClick={() => {
                setSavedNotice(undefined);
                setEditingGroupKey(null);
                setAddMode(catalogProviders.length > 0 ? 'catalog' : 'custom');
                setVisitedModes(new Set([catalogProviders.length > 0 ? 'catalog' : 'custom']));
                setAddOpen(true);
              }}
            >
              <Plus size={15} aria-hidden="true" />
              {t('models.library.addProvider')}
            </button>
          )}
        </div>

        {/* Delete Provider Confirmation Modal */}
        {deleteTarget && typeof document !== 'undefined' && createPortal(
          <div
            className="dsh-modal-backdrop"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && !deleting) {
                setDeleteTarget(null);
                setDeleteError(undefined);
              }
            }}
          >
            <GlassSurface
              variant="sheet"
              role="dialog"
              aria-modal="true"
              aria-label={t('models.library.deleteTitle', {
                provider: formatProviderTarget(deleteTarget.displayName, deleteTarget.customRouteId ?? deleteTarget.providerId),
              })}
              className="dsh-modal dsh-delete-dialog"
            >
              <header className="dsh-modal-header">
                <h2 className="dsh-modal-title">
                  {t('models.library.deleteTitle', {
                    provider: formatProviderTarget(deleteTarget.displayName, deleteTarget.customRouteId ?? deleteTarget.providerId),
                  })}
                </h2>
                <button
                  type="button"
                  className="dsh-icon-btn"
                  disabled={deleting}
                  aria-label={t('models.library.close')}
                  onClick={() => {
                    setDeleteTarget(null);
                    setDeleteError(undefined);
                  }}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </header>

              <p className="dsh-modal-desc">
                {t('models.library.deleteDescription', {
                  provider: formatProviderTarget(deleteTarget.displayName, deleteTarget.customRouteId ?? deleteTarget.providerId),
                  count: deleteTarget.profiles.length,
                })}
              </p>

              {deleteError && <p className="dsh-error mt-3" role="alert">{deleteError}</p>}

              <footer className="dsh-modal-footer">
                <GlassButton
                  type="button"
                  variant="subtle"
                  disabled={deleting}
                  onClick={() => {
                    setDeleteTarget(null);
                    setDeleteError(undefined);
                  }}
                >
                  {t('models.library.cancel')}
                </GlassButton>
                <button
                  type="button"
                  className="dsh-delete-confirm-btn"
                  disabled={deleting}
                  onClick={() => void confirmDelete()}
                >
                  {t(deleting ? 'models.library.deleting' : 'models.library.deleteConfirm', {
                    provider: deleteTarget.displayName,
                  })}
                </button>
              </footer>
            </GlassSurface>
          </div>,
          document.body,
        )}
      </section>
    </div>
  );
}
