import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CheckSquare,
  Settings,
  Sparkles,
  MessagesSquare,
  ShieldCheck,
  Users,
  WifiOff,
} from 'lucide-react';
import {
  deriveAgentPanelStatus,
} from './contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from './context/AppRuntimeContext';
import { useTranslation } from './i18n/react';
import { useUiStore, type LauncherView, type MainTab } from './stores/ui-preferences';
import { GlassSidebar, type SidebarNavItem } from './components/glass';
import { ChiefConversationPanel } from './components/chief/ChiefConversationPanel';
import { ChiefFloatingSystem } from './components/chief/ChiefFloatingSystem';
import { CatWardrobeModal } from './components/pixel-cat/CatWardrobe';
import { AtelierPreviewModal } from './components/atelier-preview/AtelierPreviewModal';
import { atelierEnabled, useCatPreviewStore } from './components/atelier-preview/preview-store';
import { FailClosedBanner, AgentStatusMark } from './components/status/StatusBadges';
import { ConversationsPage } from './features/conversations/ConversationsPage';
import { TasksPage } from './features/tasks/TasksPage';
import { TaskDetailDrawer } from './features/tasks/TaskDetailDrawer';
import { OrganizationPage } from './features/organization/OrganizationPage';
import { GovernancePage } from './features/governance/GovernancePage';
import { SettingsPage } from './features/onboarding/SettingsPage';
import { ModelSettingsPage } from './features/onboarding/ModelSettingsPage';
import { SuperAgentLauncher } from './features/launcher/SuperAgentLauncher';

export const App: React.FC = () => {
  const { t } = useTranslation('nav');
  const {
    config,
    client,
    sseState,
    performSwitchTenant,
    forceRefreshActiveTenant,
    getTenantSignal,
  } = useAppRuntime();

  const activeTenantId = useUiStore((s) => s.activeTenantId);
  const activeTab = useUiStore((s) => s.activeTab);
  const setActiveTab = useUiStore((s) => s.setActiveTab);
  const setGovernanceSubTab = useUiStore((s) => s.setGovernanceSubTab);
  const setChiefFloatingMode = useUiStore((s) => s.setChiefFloatingMode);
  const themePreference = useUiStore((s) => s.themePreference);
  const setThemePreference = useUiStore((s) => s.setThemePreference);
  const selectedTaskId = useUiStore((s) => s.selectedTaskId);
  const openTaskDrawer = useUiStore((s) => s.openTaskDrawer);
  const repairProfileId = useUiStore(s => s.repairProfileId);
  const pending = useUiStore((s) => s.pendingProvisioningDraft);
  const launcherView = useUiStore((s) => s.launcherView);
  const launcherReturnView = useUiStore((s) => s.launcherReturnView);
  const directWhenSingle = useUiStore((s) => s.directWhenSingle);
  const setLauncherView = useUiStore((s) => s.setLauncherView);
  const openLauncherHub = useUiStore((s) => s.openLauncherHub);
  const openLauncherWizard = useUiStore((s) => s.openLauncherWizard);
  const openLauncherModels = useUiStore((s) => s.openLauncherModels);
  const setCatPreviewMode = useCatPreviewStore((s) => s.setMode);
  const setCatPreviewModalOpen = useCatPreviewStore((s) => s.setCompareModalOpen);
  const [jump, setJump] = useState<{ tenantId: string; messageId: string }>();
  const [companyMenuOpen, setCompanyMenuOpen] = useState(false);
  const [wardrobeModalOpen, setWardrobeModalOpen] = useState(false);
  const [wizardInitialStep, setWizardInitialStep] = useState<1 | 2 | 3 | undefined>(undefined);

  // Fixture-only preview hash hook for deterministic visual inspection
  useEffect(() => {
    if (!config.fixtureMode) return;
    const applyHash = () => {
      const raw = window.location.hash.replace(/^#/, '');
      if (!raw) return;
      const params = new URLSearchParams(raw);
      const catPreview = atelierEnabled ? params.get('catPreview') : null;
      if (catPreview === 'atelier') {
        setCatPreviewMode('atelier-preview');
      } else if (catPreview === 'wardrobe') {
        setCatPreviewMode('wardrobe');
      }
      const modal = params.get('modal');
      setCatPreviewModalOpen(atelierEnabled && modal === 'cat-preview');
      const view = params.get('view');
      const stepParam = params.get('step');
      if (view === 'hub') {
        setWizardInitialStep(undefined);
        setLauncherView('hub');
        return;
      }
      if (view === 'wizard') {
        const parsed = stepParam === '1' || stepParam === '2' || stepParam === '3'
          ? (Number(stepParam) as 1 | 2 | 3)
          : undefined;
        setWizardInitialStep(parsed);
        setLauncherView('wizard');
        return;
      }
      if (view === 'models') {
        openLauncherModels('hub');
        return;
      }
      const tab = params.get('tab') as MainTab | null;
      if (
        tab &&
        ['chief', 'conversations', 'tasks', 'organization', 'models', 'governance'].includes(tab)
      ) {
        setLauncherView('workspace');
        setActiveTab(tab);
      }
      const sub = params.get('sub');
      if (sub === 'host' || sub === 'watchdog') {
        setGovernanceSubTab(sub);
      }
      const drawer = params.get('drawer');
      if (drawer) {
        openTaskDrawer(drawer);
      }
      const floating = params.get('floating');
      if (floating === 'panel' || floating === 'orb') {
        setChiefFloatingMode(floating);
      }
      const modalName = params.get('modal');
      if (modalName === 'company') {
        openLauncherWizard();
      }
      setWardrobeModalOpen(modalName === 'wardrobe');
      if (modalName === 'model') {
        setLauncherView('workspace');
        setActiveTab('models');
      }
    };
    applyHash();
    window.addEventListener('hashchange', applyHash);
    return () => window.removeEventListener('hashchange', applyHash);
  }, [
    config.fixtureMode,
    openLauncherModels,
    openLauncherWizard,
    openTaskDrawer,
    setActiveTab,
    setChiefFloatingMode,
    setGovernanceSubTab,
    setLauncherView,
    setCatPreviewMode,
    setCatPreviewModalOpen,
  ]);

  const bootstrapQuery = useQuery({
    queryKey: ['system', 'bootstrap-status'],
    enabled: Boolean(client),
    queryFn: () => client!.getBootstrapStatus(),
    refetchInterval: 15000,
  });

  const companies = (bootstrapQuery.data?.companies ?? []).filter(company => company.status === 'active');
  const setupOnly = !companies.length || Boolean(pending?.initialSetup);
  const modelProfiles = bootstrapQuery.data?.modelProfiles ?? [];
  const hasValidModelProfile = bootstrapQuery.data?.hasValidModelProfile ?? true;
  const hostOnline = Boolean(client && (bootstrapQuery.data?.hostOnline ?? true));

  const needsWizard = setupOnly || Boolean(pending);
  const effectiveLauncherView: LauncherView = needsWizard
    ? launcherView === 'models' ? 'models' : 'wizard'
    : (launcherView ?? (companies.length === 1 && directWhenSingle ? 'workspace' : 'hub'));
  const inLauncher = Boolean(
    client && hostOnline && bootstrapQuery.isSuccess && effectiveLauncherView !== 'workspace',
  );

  // 首次启动与多伙伴场景自动落位到启动台或工作台
  useEffect(() => {
    if (!bootstrapQuery.isSuccess || !hostOnline) return;
    if (needsWizard) {
      if (launcherView !== 'models' && launcherView !== 'wizard') {
        setLauncherView('wizard');
      }
      return;
    }
    if (launcherView === null) {
      setLauncherView(companies.length === 1 && directWhenSingle ? 'workspace' : 'hub');
    }
  }, [bootstrapQuery.isSuccess, hostOnline, needsWizard, launcherView, companies.length, directWhenSingle, setLauncherView]);

  // 自动落位到首个可用公司（不跨租户覆盖用户显式选择）
  useEffect(() => {
    if (!bootstrapQuery.data || setupOnly || inLauncher) return;
    const stillExists = companies.some((c) => c.tenantId === activeTenantId);
    if (!activeTenantId || !stillExists) {
      performSwitchTenant(companies[0].tenantId);
    }
  }, [bootstrapQuery.data, companies, activeTenantId, performSwitchTenant, setupOnly, inLauncher]);

  // Super Agent takes the first slot. Keep the existing shortcuts for all other views.
  useEffect(() => {
    const tabOrder: MainTab[] = [
      'chief',
      'chief', // Previous conversation shortcut (⌘2).
      'tasks',
      'conversations',
      'organization',
      'models',
      'governance',
    ];
    const onKeyDown = (e: KeyboardEvent) => {
      // A persisted draft can outlive the launcher while bootstrap reconnects.
      if (inLauncher || pending) return;
      if (e.key === 'Escape') {
        if (document.querySelector('.composer-options')) return;
        if (companyMenuOpen) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setCompanyMenuOpen(false);
        } else if (selectedTaskId) {
          e.preventDefault();
          e.stopImmediatePropagation();
          openTaskDrawer(null);
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        const idx = Number(e.key) - 1;
        if (idx >= 0 && idx < tabOrder.length) {
          e.preventDefault();
          const tab = tabOrder[idx];
          if (setupOnly && tab !== 'chief' && tab !== 'models') return;
          setActiveTab(tab);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inLauncher, companyMenuOpen, selectedTaskId, openTaskDrawer, setActiveTab, setupOnly, pending]);

  // 共享读取当前公司概览（供 Chief 顶栏、悬浮条与侧栏徽标共用）
  const overviewForShell = useQuery({
    queryKey: activeTenantId
      ? tenantQueryKey(activeTenantId, 'overview')
      : ['tenant', 'none', 'overview'],
    enabled: Boolean(client && activeTenantId && !setupOnly && !inLauncher),
    queryFn: ({ signal }) =>
      client!.getCompanyOverview(activeTenantId!, { signal: signal ?? getTenantSignal() }),
  });

  const chiefActivity =
    overviewForShell.data?.sections.activePulse.data?.find((a) => a.role === 'chief') ?? null;
  const activeTaskCount = overviewForShell.data?.sections.activeTasks.data?.length ?? 0;

  const activeCompany = companies.find((c) => c.tenantId === activeTenantId) ?? null;

  const isMac = config.platform === 'darwin';
  const shortcutPrefix = isMac ? '⌘' : '^';

  const primaryItems: SidebarNavItem[] = [
    {
      id: 'chief',
      label: t('tabs.chief'),
      shortcut: `${shortcutPrefix}1`,
      icon: Sparkles,
      statusMark: chiefActivity && <AgentStatusMark status={deriveAgentPanelStatus(chiefActivity)} />,
    },
    {
      id: 'tasks',
      label: t('tabs.tasks'),
      shortcut: `${shortcutPrefix}3`,
      icon: CheckSquare,
      badge: activeTaskCount > 0 ? activeTaskCount : undefined,
    },
    { id: 'conversations', label: t('tabs.conversations'), shortcut: `${shortcutPrefix}4`, icon: MessagesSquare },
    { id: 'organization', label: t('tabs.organization'), shortcut: `${shortcutPrefix}5`, icon: Users },
    { id: 'models', label: t('tabs.models'), shortcut: `${shortcutPrefix}6`, icon: Settings },
    { id: 'governance', label: t('tabs.governance'), shortcut: `${shortcutPrefix}7`, icon: ShieldCheck },
  ];

  const systemItems: SidebarNavItem[] = [];

  const openConversation = (tenantId: string) => {
    performSwitchTenant(tenantId);
    setWizardInitialStep(undefined);
    setLauncherView('workspace');
    setActiveTab('chief');
  };
  const guideModels = bootstrapQuery.isSuccess && hostOnline && activeTab !== 'models' && !hasValidModelProfile;

  if (inLauncher && bootstrapQuery.data) {
    return (
      <div className="tahoe-window-shell relative flex h-full w-full overflow-hidden" data-mac={isMac}>
        <SuperAgentLauncher
          view={effectiveLauncherView === 'workspace' ? 'hub' : effectiveLauncherView}
          returnView={launcherReturnView}
          companies={companies}
          launcherSummaries={bootstrapQuery.data.launcherSummaries}
          modelAssignments={bootstrapQuery.data.modelAssignments}
          modelProfiles={modelProfiles}
          modelProviders={bootstrapQuery.data.modelProviders}
          managedNativeProviderIds={bootstrapQuery.data.managedNativeProviderIds}
          supportsRoleModelProfileIds={bootstrapQuery.data.supportsRoleModelProfileIds === true}
          isInitialSetup={setupOnly}
          wizardInitialStep={wizardInitialStep}
          themePreference={themePreference}
          onChangeTheme={setThemePreference}
          isMac={isMac}
          onEnterWorkspace={openConversation}
          onOpenWizard={() => {
            setWizardInitialStep(undefined);
            openLauncherWizard();
          }}
          onOpenHub={() => {
            setWizardInitialStep(undefined);
            openLauncherHub();
          }}
          onOpenModels={openLauncherModels}
          onReturnFromModels={() => setLauncherView(launcherReturnView)}
        />
        {atelierEnabled && <AtelierPreviewModal />}
      </div>
    );
  }

  return (
    <div className="tahoe-window-shell relative flex h-full w-full overflow-hidden" data-mac={isMac}>
      {/* Layer 1 · Floating Apple macOS 26 Liquid Glass Sidebar */}
      <GlassSidebar
        companies={companies}
        activeCompany={activeCompany}
        chiefActivity={chiefActivity}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onMessage={messageId => {
          if (!activeTenantId) return;
          setJump({ tenantId: activeTenantId, messageId });
          setActiveTab('chief');
        }}
        guideModels={guideModels}
        setupOnly={setupOnly}
        primaryItems={primaryItems}
        systemItems={systemItems}
        companyMenuOpen={companyMenuOpen}
        onToggleCompanyMenu={setCompanyMenuOpen}
        onSwitchCompany={(tid) => performSwitchTenant(tid)}
        onCreateCompany={() => {
          setWizardInitialStep(undefined);
          openLauncherWizard();
        }}
        onOpenLauncherHub={openLauncherHub}
        themePreference={themePreference}
        onChangeTheme={setThemePreference}
        isMac={isMac}
        fixtureMode={config.fixtureMode}
        connected={Boolean(client) && hostOnline}
        sseState={sseState}
        onForceRefresh={forceRefreshActiveTenant}
      />

      {/* Layer 2 · Clear High-Contrast Content Canvas */}
      <main className={`content-canvas relative flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col ${activeTab === 'chief' && !setupOnly && activeCompany && hostOnline && bootstrapQuery.isSuccess ? 'conversation-workbench' : ''}`}>
        {!client ? (
          <div className="flex h-full flex-col items-center justify-center p-10 text-center">
            <div
              className="flex h-12 w-12 items-center justify-center rounded-[14px] mb-4"
              style={{ backgroundColor: 'var(--state-danger-bg)', color: 'var(--state-danger-dot)' }}
            >
              <WifiOff className="h-6 w-6" strokeWidth={1.75} aria-hidden="true" />
            </div>
            <h1 className="font-display text-[19px] font-semibold tracking-[-0.02em]">
              {t('shell.backendDisconnectedTitle')}
            </h1>
            <p
              className="mt-2 max-w-md text-[13.5px] leading-relaxed"
              style={{ color: 'var(--text-secondary)' }}
            >
              {config.descriptorError ?? t('shell.backendDisconnectedFallback')}
            </p>
          </div>
        ) : !hostOnline || bootstrapQuery.isError ? (
          <div className="p-6">
            <FailClosedBanner
              title={t('shell.cannotConnectHost')}
              error={{
                code: 'HOST_UNAVAILABLE',
                message:
                  bootstrapQuery.error instanceof Error
                    ? bootstrapQuery.error.message
                    : t('shell.hostUnavailableFallback'),
              }}
              onRetry={() => void bootstrapQuery.refetch()}
            />
          </div>
        ) : bootstrapQuery.isPending ? (
          <div className="m-auto text-[var(--text-secondary)]" role="status">{t('shell.connecting')}</div>
        ) : activeTab === 'models' ? (
          <SettingsPage companies={companies} workspace={activeCompany ?? undefined}
            profiles={modelProfiles} summary={activeTenantId ? bootstrapQuery.data.launcherSummaries?.[activeTenantId] : undefined}
            openLibrary={!!repairProfileId || !hasValidModelProfile}
            key={JSON.stringify([activeTenantId, repairProfileId])}>
          <ModelSettingsPage
            key={repairProfileId ?? 'settings'}
            repairProfile={repairProfileId ? modelProfiles.find(p => p.profileId === repairProfileId) : undefined}
            profiles={modelProfiles}
            modelAssignments={bootstrapQuery.data.modelAssignments}
            supported={bootstrapQuery.data.managedNativeProviderIds}
            directory={bootstrapQuery.data.modelProviders}
          />
          </SettingsPage>
        ) : !activeTenantId || !activeCompany ? (
          <div className="m-auto" role="status">{t('shell.openingWorkspace')}</div>
        ) : (
          <>
            {activeTab === 'chief' && (
              <ChiefConversationPanel
                tenantId={activeTenantId}
                key={activeTenantId}
                variant="full"
                agentName={activeCompany.name}
                jump={jump?.tenantId === activeTenantId ? jump : undefined}
                onJumpComplete={() => setJump(undefined)}
                pulse={overviewForShell.data?.sections.activePulse.data ?? []}
                modelId={modelProfiles.find(profile => profile.profileId === chiefActivity?.modelProfileId)?.modelId}
                chiefActivity={chiefActivity}
              />
            )}
            {activeTab === 'conversations' && <ConversationsPage key={activeTenantId} tenantId={activeTenantId} />}
            {activeTab === 'tasks' && <TasksPage tenantId={activeTenantId} />}
            {activeTab === 'organization' && <OrganizationPage tenantId={activeTenantId}
              modelProfiles={bootstrapQuery.isSuccess && bootstrapQuery.data.hostOnline ? modelProfiles : []} />}
            {activeTab === 'governance' && <GovernancePage key={activeTenantId} tenantId={activeTenantId} />}
          </>
        )}
      </main>

      {/* Layer 3 · Floating Chief Pill / Sheet (mutually exclusive with Chief main tab) */}
      {!setupOnly && activeTab !== 'models' && activeTenantId && client && (
        <ChiefFloatingSystem tenantId={activeTenantId} chiefActivity={chiefActivity} />
      )}

      {/* Layer 3 · Floating Liquid Glass Task Evidence Inspector Sheet */}
      {!setupOnly && activeTab !== 'models' && activeTenantId && (
        <TaskDetailDrawer
          tenantId={activeTenantId}
          taskId={selectedTaskId}
          onClose={() => openTaskDrawer(null)}
        />
      )}

      {!setupOnly && activeTab !== 'models' && activeTenantId && (
        <CatWardrobeModal
          open={wardrobeModalOpen}
          tenantId={activeTenantId}
          role="chief"
          employeeId={chiefActivity?.employeeId}
          displayName={activeCompany?.name ?? 'SuperAgent'}
          onClose={() => setWardrobeModalOpen(false)}
        />
      )}
      {atelierEnabled && <AtelierPreviewModal />}
    </div>
  );
};
