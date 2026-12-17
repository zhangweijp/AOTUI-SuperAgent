import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CheckSquare,
  Cpu,
  Sparkles,
  MessagesSquare,
  ShieldCheck,
  Users,
  WifiOff,
} from 'lucide-react';
import { describeBlockingReason, describeHostStatus } from './contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from './context/AppRuntimeContext';
import { useUiStore, type MainTab } from './stores/ui-preferences';
import { GlassSidebar, type SidebarNavItem } from './components/glass';
import { ChiefConversationPanel } from './components/chief/ChiefConversationPanel';
import { ChiefFloatingSystem } from './components/chief/ChiefFloatingSystem';
import { FailClosedBanner, getToneDotColor } from './components/status/StatusBadges';
import { ConversationsPage } from './features/conversations/ConversationsPage';
import { TasksPage } from './features/tasks/TasksPage';
import { TaskDetailDrawer } from './features/tasks/TaskDetailDrawer';
import { OrganizationPage } from './features/organization/OrganizationPage';
import { GovernancePage } from './features/governance/GovernancePage';
import { ModelSettingsPage, WelcomePage } from './features/onboarding/ModelSettingsPage';
import { CreateCompanyModal } from './features/onboarding/OnboardingModals';

export const App: React.FC = () => {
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
  const createCompanyModalOpen = useUiStore((s) => s.createCompanyModalOpen);
  const repairProfileId = useUiStore(s => s.repairProfileId);
  const pending = useUiStore((s) => s.pendingProvisioningDraft);
  const setCreateCompanyModalOpen = useUiStore((s) => s.setCreateCompanyModalOpen);
  const [returnToCompany, setReturnToCompany] = useState<MainTab | null>(null);
  const [jump, setJump] = useState<{ tenantId: string; messageId: string }>();
  const [companyMenuOpen, setCompanyMenuOpen] = useState(false);

  // Fixture-only preview hash hook for deterministic visual inspection
  useEffect(() => {
    if (!config.fixtureMode) return;
    const raw = window.location.hash.replace(/^#/, '');
    if (!raw) return;
    const params = new URLSearchParams(raw);
    const tab = params.get('tab') as MainTab | null;
    if (
      tab &&
      ['chief', 'conversations', 'tasks', 'organization', 'models', 'governance'].includes(tab)
    ) {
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
    const modal = params.get('modal');
    if (modal === 'company') {
      setCreateCompanyModalOpen(true);
    } else if (modal === 'model') {
      setActiveTab('models');
    }
  }, [
    config.fixtureMode,
    openTaskDrawer,
    setActiveTab,
    setChiefFloatingMode,
    setCreateCompanyModalOpen,
    setGovernanceSubTab,
  ]);

  const bootstrapQuery = useQuery({
    queryKey: ['system', 'bootstrap-status'],
    enabled: Boolean(client),
    queryFn: () => client!.getBootstrapStatus(),
    refetchInterval: 15000,
  });

  const companies = (bootstrapQuery.data?.companies ?? []).filter(company => company.status === 'active');
  const setupOnly = !companies.length || Boolean(pending?.initialSetup);
  const firstRun = bootstrapQuery.isSuccess && setupOnly;
  const unfinished = bootstrapQuery.data?.companies.some(c => c.status === 'provisioning_incomplete') ?? false;
  const modelProfiles = bootstrapQuery.data?.modelProfiles ?? [];
  const hasValidModelProfile = bootstrapQuery.data?.hasValidModelProfile ?? true;
  const hostOnline = Boolean(client && (bootstrapQuery.data?.hostOnline ?? true));

  // 自动落位到首个可用公司（不跨租户覆盖用户显式选择）
  useEffect(() => {
    if (!bootstrapQuery.data || setupOnly) return;
    const stillExists = companies.some((c) => c.tenantId === activeTenantId);
    if (!activeTenantId || !stillExists) {
      performSwitchTenant(companies[0].tenantId);
    }
  }, [bootstrapQuery.data, companies, activeTenantId, performSwitchTenant, setupOnly]);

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
      if (createCompanyModalOpen && !setupOnly && !returnToCompany) return;
      if (e.key === 'Escape') {
        if (companyMenuOpen) {
          setCompanyMenuOpen(false);
        } else if (selectedTaskId) {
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
  }, [companyMenuOpen, selectedTaskId, openTaskDrawer, setActiveTab, setupOnly, createCompanyModalOpen, returnToCompany]);

  // 共享读取当前公司概览（供 Chief 顶栏、悬浮条与侧栏徽标共用）
  const overviewForShell = useQuery({
    queryKey: activeTenantId
      ? tenantQueryKey(activeTenantId, 'overview')
      : ['tenant', 'none', 'overview'],
    enabled: Boolean(client && activeTenantId && !setupOnly),
    queryFn: ({ signal }) =>
      client!.getCompanyOverview(activeTenantId!, { signal: signal ?? getTenantSignal() }),
  });

  const chiefActivity =
    overviewForShell.data?.sections.activePulse.data?.find((a) => a.role === 'chief') ?? null;
  const activeTaskCount = overviewForShell.data?.sections.activeTasks.data?.length ?? 0;

  const activeCompany = companies.find((c) => c.tenantId === activeTenantId) ?? null;

  const chiefDotColor = chiefActivity
    ? chiefActivity.blockingReason !== 'none'
      ? getToneDotColor(
          describeBlockingReason(chiefActivity.blockingReason, chiefActivity.blockingDetail).tone,
        )
      : getToneDotColor(describeHostStatus(chiefActivity.hostStatus).tone)
    : undefined;

  const isMac = config.platform === 'darwin';
  const shortcutPrefix = isMac ? '⌘' : '^';

  const primaryItems: SidebarNavItem[] = [
    {
      id: 'chief',
      label: '对话',
      shortcut: `${shortcutPrefix}1`,
      icon: Sparkles,
      statusDot: chiefDotColor,
    },
    {
      id: 'tasks',
      label: '任务',
      shortcut: `${shortcutPrefix}3`,
      icon: CheckSquare,
      badge: activeTaskCount > 0 ? activeTaskCount : undefined,
    },
    { id: 'conversations', label: '消息审计', shortcut: `${shortcutPrefix}4`, icon: MessagesSquare },
    { id: 'organization', label: '团队', shortcut: `${shortcutPrefix}5`, icon: Users },
    { id: 'models', label: '模型配置', shortcut: `${shortcutPrefix}6`, icon: Cpu },
  ];

  const systemItems: SidebarNavItem[] = [
    { id: 'governance', label: '运行治理', shortcut: `${shortcutPrefix}7`, icon: ShieldCheck },
  ];

  const openConversation = (tenantId: string) => {
    performSwitchTenant(tenantId);
    setCreateCompanyModalOpen(false);
    setActiveTab('chief');
  };
  const resumeCompany = () => {
    if (returnToCompany) setActiveTab(returnToCompany);
    setReturnToCompany(null);
  };
  const guideModels = bootstrapQuery.isSuccess && hostOnline && activeTab !== 'models' &&
    (firstRun || !hasValidModelProfile);

  return (
    <div className="tahoe-window-shell relative flex h-full w-full overflow-hidden" data-mac={isMac}>
      {/* Layer 1 · Floating Apple macOS 26 Liquid Glass Sidebar */}
      <GlassSidebar
        companies={companies}
        activeCompany={activeCompany}
        activeTab={activeTab}
        onSelectTab={tab => {
          if (tab !== 'models') setReturnToCompany(null);
          setActiveTab(tab);
        }}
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
        onCreateCompany={() => setCreateCompanyModalOpen(true)}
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
              本地后台服务未连接
            </h1>
            <p
              className="mt-2 max-w-md text-[13.5px] leading-relaxed"
              style={{ color: 'var(--text-secondary)' }}
            >
              {config.descriptorError ??
                '尚未检测到本地后台连接凭证，当前保持离线保护状态。请确认后台守护进程已正常运行。'}
            </p>
          </div>
        ) : !hostOnline || bootstrapQuery.isError ? (
          <div className="p-6">
            <FailClosedBanner
              title="无法连接本地服务"
              error={{
                code: 'HOST_UNAVAILABLE',
                message:
                  bootstrapQuery.error instanceof Error
                    ? bootstrapQuery.error.message
                    : '本地后台暂时不可达，请稍后重试。',
              }}
              onRetry={() => void bootstrapQuery.refetch()}
            />
          </div>
        ) : bootstrapQuery.isPending ? (
          <div className="m-auto text-[var(--text-secondary)]" role="status">正在连接 SuperAgent…</div>
        ) : activeTab === 'models' ? (
          <ModelSettingsPage
            key={repairProfileId ?? 'settings'}
            repairProfile={repairProfileId ? modelProfiles.find(p => p.profileId === repairProfileId) : undefined}
            initial={firstRun}
            profiles={modelProfiles}
            unfinished={unfinished}
            supported={bootstrapQuery.data.managedNativeProviderIds}
            directory={bootstrapQuery.data.modelProviders}
            supportsRoles={bootstrapQuery.data.supportsRoleModelProfileIds === true}
            onReady={openConversation}
            onReturn={returnToCompany ? resumeCompany : undefined}
          />
        ) : firstRun ? (
          <WelcomePage onConfigure={() => setActiveTab('models')} saved={hasValidModelProfile} legacyProfilePreserved={config.legacyProfilePreserved} />
        ) : !activeTenantId || !activeCompany ? (
          <div className="m-auto" role="status">正在打开工作空间…</div>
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
                modelLabel={modelProfiles.find(profile => profile.profileId === chiefActivity?.modelProfileId)?.label}
                chiefActivity={chiefActivity}
              />
            )}
            {activeTab === 'conversations' && <ConversationsPage tenantId={activeTenantId} />}
            {activeTab === 'tasks' && <TasksPage tenantId={activeTenantId} />}
            {activeTab === 'organization' && <OrganizationPage tenantId={activeTenantId}
              modelProfiles={bootstrapQuery.isSuccess && bootstrapQuery.data.hostOnline ? modelProfiles : []} />}
            {activeTab === 'governance' && <GovernancePage tenantId={activeTenantId} />}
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

      {/* Retain selections during model management, reset them on dismissal. */}
      {!setupOnly && createCompanyModalOpen && <CreateCompanyModal
        onManageModels={() => {
          setReturnToCompany(activeTab);
          setActiveTab('models');
        }}
        open={!returnToCompany}
        modelProfiles={modelProfiles}
        supportsRoleModelProfileIds={bootstrapQuery.data?.supportsRoleModelProfileIds === true}
        onClose={() => setCreateCompanyModalOpen(false)}
        onCompanyReady={openConversation}
      />}
    </div>
  );
};
