import { WorkspaceHeader } from '../../components/workbench/WorkspaceHeader';
import { RoleModelsPanel } from './RoleModelsPanel';
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Check, Cpu, Globe2, Palette, Sun, Moon, Monitor, Languages, SlidersHorizontal } from 'lucide-react';
import { SUPPORTED_LOCALES, type LocalePreference } from '../../../shared/i18n/locales';
import { GlassButton } from '../../components/glass';
import { SidebarGlass, useSidebarGlass } from '../../components/glass/SidebarGlass';
import { CatAvatar } from '../../components/pixel-cat/CatAvatar';
import { useUiStore } from '../../stores/ui-preferences';
import { atelierEnabled, useCatPreviewStore } from '../../components/atelier-preview/preview-store';
import { useAppRuntime } from '../../context/AppRuntimeContext';
import { useTranslation } from '../../i18n/react';
import type { CatAvatarRecipe } from '../../contracts/cat-avatar';
import type { CompanySummary, ModelProfileSummary, WorkspaceLauncherSummary, RuntimeSettingsSnapshot, WebSettings } from '../../contracts/api';
import { ChannelsPage } from './ChannelsPage';
import './settings.css';

const generalPages = [
  ['models', 'nav.models', Cpu],
  ['search', 'nav.search', Globe2],
  ['runtime', 'nav.runtime', SlidersHorizontal],
  ['appearance', 'nav.appearance', Palette],
] as const;
type SettingsSection = (typeof generalPages)[number][0] | 'channels' | 'defaults';

type LauncherNavigation = { label: string; onBack: () => void; preview?: CatAvatarRecipe };

function SettingsSidebar({ navigation, children }: { navigation: LauncherNavigation; children: ReactNode }) {
  const { t } = useTranslation('settings');
  const glass = useSidebarGlass();
  return (
    <aside className="settings-sidebar glass-sidebar">
      {glass && <SidebarGlass />}
      <div className="settings-back titlebar-drag">
        <button type="button" onClick={navigation.onBack}>
          <ArrowLeft size={16} aria-hidden />{navigation.label}
        </button>
      </div>
      <h2>{t('title')}</h2>
      {children}
    </aside>
  );
}

export function SettingsPage({ children, workspace, companies, launcher, profiles = [], summary, openLibrary }: {
  children: ReactNode;
  workspace?: CompanySummary;
  companies: CompanySummary[];
  launcher?: LauncherNavigation;
  profiles?: ModelProfileSummary[];
  summary?: WorkspaceLauncherSummary;
  openLibrary?: boolean;
}) {
  const { t } = useTranslation('settings');
  const [selected, setSelected] = useState<SettingsSection>(workspace && !openLibrary ? 'defaults' : 'models');
  const [query, setQuery] = useState('');
  const page = !workspace && (selected === 'channels' || selected === 'defaults') ? 'models' : selected;
  const entries = generalPages.map(([id, labelKey, Icon]) => ({
    id, label: id === 'models' && workspace ? t('defaults.libraryTab') : t(labelKey), Icon,
  }));
  const go = (id: SettingsSection) => { setSelected(id); setQuery(''); };
  const globalMenu = <nav className="settings-menu" aria-label={t('categoriesLabel')}>
    {entries.map(({ id, label, Icon }) => (
      <button key={id} type="button" aria-pressed={page === id} onClick={() => go(id)}>
        {launcher && <Icon size={16} aria-hidden />}{label}
      </button>
    ))}
  </nav>;
  const personal = [
    { id: 'defaults', label: t('defaults.models') },
    { id: 'channels', label: t('nav.channels') },
  ] as const;
  const results = [...entries, ...(workspace ? personal : [])].filter(item =>
    [item.label, ...(item.id === 'models' ? profiles.flatMap(p => [p.label, p.modelId]) : []),
      ...(item.id === 'defaults' ? [t('defaults.fast'), t('defaults.thinking')] : []),
      ...(item.id === 'channels' ? ['Feishu', 'Telegram', 'Slack'] : [])]
      .some(word => word.toLowerCase().includes(query.trim().toLowerCase())));
  return (
    <div className={launcher ? 'settings-layout' : 'settings-layout workspace-page'} data-launcher={!!launcher}>
      {launcher ? <SettingsSidebar navigation={launcher}>{globalMenu}</SettingsSidebar> : (
        <WorkspaceHeader title={t('title')} query={query} onSearch={setQuery}
          searchResults={query.trim() && <div className="settings-results">
            {results.map(r => <button type="button" key={r.id} onClick={() => go(r.id)}>{r.label}</button>)}
            {!results.length && t('defaults.empty')}
          </div>}>
          <div className="scope-groups">
            <div className="scope-group"><strong><Globe2 size={16}/>{t('defaults.global')}</strong>{globalMenu}</div>
            {workspace && <div className="scope-group">
              <strong title={workspace.name}>
                <CatAvatar tenantId={workspace.tenantId} employeeId={summary?.chiefEmployeeId} role="chief" size={22} mode="icon"/>
                <span className="truncate">{workspace.name}</span>
              </strong>
              <nav className="settings-menu" aria-label={workspace.name}>
                {personal.map(({ id, label }) =>
                  <button type="button" key={id} aria-pressed={page === id} onClick={() => go(id)}>{label}</button>)}
              </nav>
            </div>}
          </div>
        </WorkspaceHeader>
      )}
      <div className="settings-content">
        {/* Keep an unfinished model configuration when changing sections. */}
        <div className="min-h-0 flex-1 flex-col" style={{ display: page === 'models' ? 'flex' : 'none' }}>{children}</div>
        {page !== 'models' && (
          <div key={page} className="model-scroll flex-1 min-h-0 overflow-y-auto">
            <section className="model-page settings-panel">
              {page === 'defaults' && workspace ?
                <RoleModelsPanel key={workspace.tenantId} company={workspace} profiles={profiles} summary={summary} openLibrary={() => go('models')}/> :
                page === 'runtime' ? <RuntimeSettingsSection /> :
                page === 'search' ? <WebPage /> : page === 'appearance' ?
                  <Appearance singleAgent={companies.length === 1} tenantId={workspace?.tenantId ?? companies[0]?.tenantId} preview={launcher?.preview} /> :
                  workspace && <ChannelsPage key={workspace.tenantId} tenantId={workspace.tenantId} name={workspace.name} />}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

function Appearance({ singleAgent, tenantId, preview }: { singleAgent: boolean; tenantId?: string; preview?: CatAvatarRecipe }) {
  const { t } = useTranslation('settings');
  const { t: tCommon } = useTranslation('common');
  const direct = useUiStore(s => s.directWhenSingle);
  const setDirect = useUiStore(s => s.setDirectWhenSingle);
  const theme = useUiStore(s => s.themePreference);
  const update = useUiStore(s => s.setThemePreference);
  const localePreference = useUiStore(s => s.localePreference);
  const setLocalePreference = useUiStore(s => s.setLocalePreference);
  const catPreviewMode = useCatPreviewStore(s => s.mode);
  const setCatPreviewMode = useCatPreviewStore(s => s.setMode);
  const setCompareModalOpen = useCatPreviewStore(s => s.setCompareModalOpen);

  const languageOptions: Array<{ value: LocalePreference; label: string }> = [
    { value: 'system', label: tCommon('language.system') },
    ...SUPPORTED_LOCALES.map(entry => ({ value: entry.code, label: entry.nativeName })),
  ];

  return (
    <>
      <h1>{t('appearance.title')}</h1>
      <p>{t('appearance.description')}</p>
      <div className="settings-themes" role="group" aria-label={t('appearance.themeGroupLabel')}>
        {([
          ['light', 'appearance.light', Sun],
          ['dark', 'appearance.dark', Moon],
          ['system', 'appearance.system', Monitor],
        ] as const).map(([id, labelKey, Icon]) => (
          <button type="button" key={id} aria-pressed={theme === id} onClick={() => update(id)}>
            <span className={'theme-example ' + id} aria-hidden="true">
              <span className="theme-rail"><i /><i /><i /></span>
              <span className="theme-scene">
                <CatAvatar mode="sprite" recipe={preview} tenantId={tenantId} role="chief" size={116} state="idle" animate={false} />
              </span>
            </span>
            <span className="theme-name"><Icon size={15} />{t(labelKey)}{theme === id && <Check size={15} />}</span>
          </button>
        ))}
      </div>

      <div className="settings-web-row mt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-[14px] font-semibold">
              <Languages size={15} aria-hidden />
              {t('appearance.languageTitle')}
            </h2>
            <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
              {t('appearance.languageDesc')}
            </p>
          </div>
          <div role="group" aria-label={t('appearance.languageGroupLabel')} className="inline-flex flex-wrap gap-1.5 rounded-[10px] p-1" style={{ background: 'var(--canvas-surface-elevated)' }}>
            {languageOptions.map(opt => {
              const active = localePreference === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setLocalePreference(opt.value)}
                  className="inline-flex items-center gap-1.5 rounded-[8px] px-3 py-1.5 text-[12.5px] font-medium cursor-pointer transition-colors"
                  style={{
                    background: active ? 'var(--sidebar-item-active-bg)' : 'transparent',
                    color: active ? 'var(--text-heading)' : 'var(--text-secondary)',
                  }}
                >
                  <span>{opt.label}</span>
                  {active && <Check size={13} aria-hidden />}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {singleAgent && (
        <label className="settings-start">
          {t('appearance.directWhenSingle')}
          <input type="checkbox" role="switch" checked={direct} onChange={e => setDirect(e.target.checked)} />
        </label>
      )}

      {atelierEnabled && (
        <div className="mt-6 rounded-[14px] border p-4 space-y-2.5" style={{ borderColor: 'var(--canvas-hairline)' }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold">{t('appearance.previewTitle')}</h2>
              <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                {t('appearance.previewDesc')}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <GlassButton
                variant={catPreviewMode === 'atelier-preview' ? 'prominent' : 'subtle'}
                size="sm"
                onClick={() => setCatPreviewMode(catPreviewMode === 'atelier-preview' ? 'wardrobe' : 'atelier-preview')}
              >
                {t(catPreviewMode === 'atelier-preview' ? 'appearance.switchToWardrobe' : 'appearance.switchToAtelier')}
              </GlassButton>
              <GlassButton variant="subtle" size="sm" onClick={() => setCompareModalOpen(true)}>
                {t('appearance.openCompareModal')}
              </GlassButton>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function WebPage() {
  const { t } = useTranslation('settings');
  const { client } = useAppRuntime();
  const q = useQuery({
    queryKey: ['system', 'web-settings'],
    queryFn: async () => {
      if (!client?.getWebSettings) throw Error();
      return client.getWebSettings();
    },
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  if (q.isError) return <button onClick={() => void q.refetch()}>{t('web.loadError')}</button>;
  if (!q.data || q.isFetching) return <p>{t('web.loading')}</p>;
  return <WebForm initial={q.data} reload={() => void q.refetch()} />;
}

function WebForm({ initial, reload }: { initial: WebSettings; reload: () => void }) {
  const { t } = useTranslation('settings');
  const { client } = useAppRuntime();
  const [baseline, setBaseline] = useState(initial);
  const [data, set] = useState(initial);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const { revision, search, fetch, credential, denied } = data;
  const automatic = data.profiles.find(p => p.id === data.autoProfile);
  const missing = credential === 'auto'
    ? !automatic
    : !credential || (credential === 'custom'
      ? !key && !(baseline.credential === 'custom' && baseline.ready)
      : !data.profiles.some(p => p.id === credential));

  function change(next: Partial<WebSettings>) {
    set({ ...data, ...next });
    setSaved(false);
    setError('');
  }

  return (
    <form className="settings-web" onSubmit={async e => {
      e.preventDefault();
      if (busy || !client?.updateWebSettings) return;
      setBusy(true);
      setError('');
      try {
        const next = await client.updateWebSettings({
          revision, search, fetch, credential, denied,
          ...(key && credential === 'custom' ? { apiKey: key } : {}),
        });
        setBaseline(next);
        set(next);
        setKey('');
        setSaved(true);
      } catch {
        setError(t('web.saveError'));
      } finally {
        setBusy(false);
      }
    }}>
      <h1>{t('web.title')}</h1>
      <p>{t('web.description')}</p>
      <fieldset disabled={busy}>
        <div className="settings-web-row">
          <label>
            {t('web.searchLabel')}
            <select value={search} onChange={e => change({ search: e.target.value as WebSettings['search'] })}>
              <option value="auto">{t('web.searchOptions.auto')}</option>
              <option value="messages">{t('web.searchOptions.messages')}</option>
              <option value="api">{t('web.searchOptions.api')}</option>
              <option value="off">{t('web.searchOptions.off')}</option>
            </select>
          </label>
          <p>{t(`web.searchHints.${search}`)}</p>
        </div>
        <div className="settings-web-row">
          <label>
            {t('web.fetchLabel')}
            <select value={fetch} onChange={e => change({ fetch: e.target.value as WebSettings['fetch'] })}>
              <option value="http">{t('web.fetchOptions.http')}</option>
              <option value="api">{t('web.fetchOptions.api')}</option>
              <option value="off">{t('web.fetchOptions.off')}</option>
            </select>
          </label>
          <p>{t(`web.fetchHints.${fetch}`)}</p>
        </div>
        <div className="settings-web-row">
          <label>
            {t('web.credentialLabel')}
            <select value={credential} onChange={e => { setKey(''); change({ credential: e.target.value }); }}>
              <option value="auto">{t('web.credentialAuto')}</option>
              <option value="">{t('web.credentialNone')}</option>
              {data.profiles.map(p => (
                <option key={p.id} value={p.id}>{t('web.credentialReuse', { label: p.label })}</option>
              ))}
              {credential && credential !== 'auto' && credential !== 'custom' && !data.profiles.some(p => p.id === credential) && (
                <option value={credential} disabled>{t('web.credentialUnavailable')}</option>
              )}
              <option value="custom">{t('web.credentialCustom')}</option>
            </select>
          </label>
          {credential === 'custom' && (
            <input
              className="apple-input"
              type="password"
              aria-label={t('web.apiKeyLabel')}
              autoComplete="off"
              placeholder={t(baseline.ready && baseline.credential === 'custom' ? 'web.apiKeySavedPlaceholder' : 'web.apiKeyPlaceholder')}
              value={key}
              onChange={e => { setKey(e.target.value); setSaved(false); }}
            />
          )}
          {(search !== 'off' || fetch === 'api') && (
            <p className="web-state">
              {credential === 'auto'
                ? automatic
                  ? t('web.stateAutoFound', { label: automatic.label })
                  : data.autoAmbiguous
                    ? t('web.stateAutoAmbiguous')
                    : t('web.stateAutoNone')
                : missing
                  ? t('web.stateMissing')
                  : saved || (credential === baseline.credential && baseline.ready)
                    ? t('web.stateReady')
                    : t('web.statePending')}
            </p>
          )}
        </div>
        <p className="settings-cost">{t('web.costNotice')}</p>
        <div className="flex items-center justify-end gap-3">
          {error ? <button type="button" onClick={reload}>{error}</button> : saved && <span role="status">{t('web.saved')}</span>}
          <GlassButton type="submit" variant="prominent" disabled={busy || (credential === 'custom' && missing)}>
            {t('web.saveButton')}
          </GlassButton>
        </div>
      </fieldset>
    </form>
  );
}

function RuntimeSettingsSection() {
  const { t } = useTranslation('settings');
  const { client } = useAppRuntime();
  const [draft, setDraft] = useState<{
    maxConcurrentRuns: string;
    maxWorkers: string;
    idleTimeoutSeconds: string;
  } | null>(null);
  const [baseline, setBaseline] = useState<RuntimeSettingsSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const query = useQuery({
    queryKey: ['system', 'runtime-settings', version],
    enabled: Boolean(client?.getRuntimeSettings),
    queryFn: async () => {
      if (!client?.getRuntimeSettings) throw new Error('Runtime settings unavailable');
      const snap = await client.getRuntimeSettings();
      setBaseline(snap);
      setDraft({
        maxConcurrentRuns: String(snap.maxConcurrentRuns),
        maxWorkers: String(snap.maxWorkers),
        idleTimeoutSeconds: String(snap.idleTimeoutSeconds),
      });
      setError(null);
      return snap;
    },
  });

  if (query.isError) {
    return (
      <div className="settings-web">
        <h1>{t('runtime.title')}</h1>
        <p>{t('runtime.description')}</p>
        <div className="settings-web-row mt-4">
          <button type="button" onClick={() => setVersion(v => v + 1)}>
            {t('runtime.loadError')}
          </button>
        </div>
      </div>
    );
  }

  const snap = baseline ?? query.data;
  if (!snap || !draft) {
    return (
      <div className="settings-web">
        <h1>{t('runtime.title')}</h1>
        <p>{t('runtime.loading')}</p>
      </div>
    );
  }

  const parseField = (raw: string, min: number, max: number) => {
    if (!/^\d+$/.test(raw.trim())) return null;
    const num = Number(raw.trim());
    return Number.isSafeInteger(num) && num >= min && num <= max ? num : null;
  };
  const maxConcurrentRuns = parseField(draft.maxConcurrentRuns, snap.limits.maxConcurrentRuns.min, snap.limits.maxConcurrentRuns.max);
  const maxWorkers = parseField(draft.maxWorkers, snap.limits.maxWorkers.min, snap.limits.maxWorkers.max);
  const idleTimeoutSeconds = parseField(draft.idleTimeoutSeconds, snap.limits.idleTimeoutSeconds.min, snap.limits.idleTimeoutSeconds.max);
  const invalidRelation = maxConcurrentRuns !== null && maxWorkers !== null && maxWorkers < maxConcurrentRuns;
  const formInvalid = maxConcurrentRuns === null || maxWorkers === null || idleTimeoutSeconds === null || invalidRelation;

  return (
    <form
      className="settings-web"
      onSubmit={async e => {
        e.preventDefault();
        if (busy || formInvalid || !client?.saveRuntimeSettings) return;
        setBusy(true);
        setSaved(false);
        setError(null);
        try {
          const next = await client.saveRuntimeSettings({
            expectedRevision: snap.revision,
            maxConcurrentRuns: maxConcurrentRuns!,
            maxWorkers: maxWorkers!,
            idleTimeoutSeconds: idleTimeoutSeconds!,
          });
          setBaseline(next);
          setDraft({
            maxConcurrentRuns: String(next.maxConcurrentRuns),
            maxWorkers: String(next.maxWorkers),
            idleTimeoutSeconds: String(next.idleTimeoutSeconds),
          });
          setSaved(true);
        } catch (err) {
          setError(err instanceof Error ? err.message : t('runtime.saveError'));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h1>{t('runtime.title')}</h1>
      <p>{t('runtime.description')}</p>
      <div className="settings-web-row mt-4">
        <p>
          {t('runtime.usageSummary', {
            activeRuns: snap.capacity.activeRuns,
            maxConcurrentRuns: snap.capacity.maxConcurrentRuns,
            activeWorkers: snap.capacity.activeWorkers,
            maxWorkers: snap.capacity.maxWorkers,
            hotIdleWorkers: snap.capacity.hotIdleWorkers,
          })}
        </p>
        {snap.capacity.overCapacity && (
          <p className="web-state">{t('runtime.overCapacityHint')}</p>
        )}
      </div>
      <fieldset disabled={busy}>
        <div className="settings-web-row">
          <label>
            {t('runtime.maxConcurrentRunsLabel')}
            <input
              className="apple-input"
              type="number"
              inputMode="numeric"
              min={snap.limits.maxConcurrentRuns.min}
              max={snap.limits.maxConcurrentRuns.max}
              value={draft.maxConcurrentRuns}
              onChange={e => {
                setDraft({ ...draft, maxConcurrentRuns: e.target.value });
                setSaved(false);
              }}
            />
          </label>
          <p>
            {t('runtime.maxConcurrentRunsHint', {
              min: snap.limits.maxConcurrentRuns.min,
              max: snap.limits.maxConcurrentRuns.max,
              default: snap.limits.maxConcurrentRuns.default,
            })}
          </p>
        </div>
        <div className="settings-web-row">
          <label>
            {t('runtime.maxWorkersLabel')}
            <input
              className="apple-input"
              type="number"
              inputMode="numeric"
              min={snap.limits.maxWorkers.min}
              max={snap.limits.maxWorkers.max}
              value={draft.maxWorkers}
              onChange={e => {
                setDraft({ ...draft, maxWorkers: e.target.value });
                setSaved(false);
              }}
            />
          </label>
          <p>
            {t('runtime.maxWorkersHint', {
              min: snap.limits.maxWorkers.min,
              max: snap.limits.maxWorkers.max,
              default: snap.limits.maxWorkers.default,
            })}
          </p>
        </div>
        <div className="settings-web-row">
          <label>
            {t('runtime.idleTimeoutSecondsLabel')}
            <input
              className="apple-input"
              type="number"
              inputMode="numeric"
              min={snap.limits.idleTimeoutSeconds.min}
              max={snap.limits.idleTimeoutSeconds.max}
              value={draft.idleTimeoutSeconds}
              onChange={e => {
                setDraft({ ...draft, idleTimeoutSeconds: e.target.value });
                setSaved(false);
              }}
            />
          </label>
          <p>
            {t('runtime.idleTimeoutSecondsHint', {
              min: snap.limits.idleTimeoutSeconds.min,
              max: snap.limits.idleTimeoutSeconds.max,
              default: snap.limits.idleTimeoutSeconds.default,
            })}
          </p>
        </div>
        {invalidRelation && (
          <p className="settings-cost">{t('runtime.relationError')}</p>
        )}
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              setDraft({
                maxConcurrentRuns: String(snap.limits.maxConcurrentRuns.default),
                maxWorkers: String(snap.limits.maxWorkers.default),
                idleTimeoutSeconds: String(snap.limits.idleTimeoutSeconds.default),
              });
              setSaved(false);
            }}
          >
            {t('runtime.resetDefaults')}
          </button>
          <div className="flex items-center gap-3">
            {error ? (
              <button type="button" onClick={() => setVersion(v => v + 1)}>{error}</button>
            ) : saved && (
              <span role="status">{t('runtime.saved')}</span>
            )}
            <GlassButton type="submit" variant="prominent" disabled={busy || formInvalid}>
              {t('runtime.saveButton')}
            </GlassButton>
          </div>
        </div>
      </fieldset>
    </form>
  );
}
