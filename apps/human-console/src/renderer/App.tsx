import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CheckSquare,
  LayoutGrid,
  MessageCircle,
  MessagesSquare,
  ShieldCheck,
  Users,
  WifiOff,
} from 'lucide-react';
import { describeBlockingReason, describeHostStatus } from './contracts/status-mapping';
import { tenantQueryKey, useAppRuntime } from './context/AppRuntimeContext';
import { useUiStore, type MainTab } from './stores/ui-preferences';
import { GlassButton, GlassSidebar, type SidebarNavItem } from './components/glass';
import { ChiefConversationPanel } from './components/chief/ChiefConversationPanel';
import { ChiefFloatingSystem } from './components/chief/ChiefFloatingSystem';
import { FailClosedBanner, getToneDotColor } from './components/status/StatusBadges';
import { OverviewPage } from './features/overview/OverviewPage';
import { ConversationsPage } from './features/conversations/ConversationsPage';
import { TasksPage } from './features/tasks/TasksPage';
import { TaskDetailDrawer } from './features/tasks/TaskDetailDrawer';
import { OrganizationPage } from './features/organization/OrganizationPage';
import { GovernancePage } from './features/governance/GovernancePage';
import { CreateCompanyModal, ModelProfileModal } from './features/onboarding/OnboardingModals';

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
  const hasPendingProvisioning = useUiStore((s) => Boolean(s.pendingProvisioningDraft));
  const pendingStaffingTenant = useUiStore((s) => s.pendingStaffingDraft?.tenantId);
  const setCreateCompanyModalOpen = useUiStore((s) => s.setCreateCompanyModalOpen);
  const modelConfigModalOpen = useUiStore((s) => s.modelConfigModalOpen);
  const setModelConfigModalOpen = useUiStore((s) => s.setModelConfigModalOpen);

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
      ['chief', 'overview', 'conversations', 'tasks', 'organization', 'governance'].includes(tab)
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
      setModelConfigModalOpen(true);
    }
  }, [
    config.fixtureMode,
    openTaskDrawer,
    setActiveTab,
    setChiefFloatingMode,
    setCreateCompanyModalOpen,
    setGovernanceSubTab,
    setModelConfigModalOpen,
  ]);

  const bootstrapQuery = useQuery({
    queryKey: ['system', 'bootstrap-status'],
    enabled: Boolean(client),
    queryFn: () => client!.getBootstrapStatus(),
    refetchInterval: 15000,
  });

  const companies = bootstrapQuery.data?.companies ?? [];
  const modelProfiles = bootstrapQuery.data?.modelProfiles ?? [];
  const hasValidModelProfile = bootstrapQuery.data?.hasValidModelProfile ?? true;
  const hostOnline = Boolean(client && (bootstrapQuery.data?.hostOnline ?? true));

  // 自动落位到首个可用公司（不跨租户覆盖用户显式选择）
  useEffect(() => {
    if (!bootstrapQuery.data || companies.length === 0) return;
    const stillExists = companies.some((c) => c.tenantId === activeTenantId);
    if (!activeTenantId || !stillExists) {
      performSwitchTenant(companies[0].tenantId);
    }
  }, [bootstrapQuery.data, companies, activeTenantId, performSwitchTenant]);

  // 原生 macOS 快捷键：⌘1–⌘6 严格按侧栏视觉顺序切换工作区，Esc 收起弹层与抽屉
  useEffect(() => {
    const tabOrder: MainTab[] = [
      'overview',
      'chief',
      'tasks',
      'conversations',
      'organization',
      'governance',
    ];
    const onKeyDown = (e: KeyboardEvent) => {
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
          setActiveTab(tabOrder[idx]);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [companyMenuOpen, selectedTaskId, openTaskDrawer, setActiveTab]);

  // 共享读取当前公司概览（供 Chief 顶栏、悬浮条与侧栏徽标共用）
  const overviewForShell = useQuery({
    queryKey: activeTenantId
      ? tenantQueryKey(activeTenantId, 'overview')
      : ['tenant', 'none', 'overview'],
    enabled: Boolean(client && activeTenantId),
    queryFn: ({ signal }) =>
      client!.getCompanyOverview(activeTenantId!, { signal: signal ?? getTenantSignal() }),
  });

  const chiefActivity =
    overviewForShell.data?.sections.activePulse.data?.find((a) => a.role === 'chief') ?? null;
  const needsYouCount = overviewForShell.data?.sections.needsYou.data?.length ?? 0;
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
      id: 'overview',
      label: '概览',
      shortcut: `${shortcutPrefix}1`,
      icon: LayoutGrid,
      badge: needsYouCount > 0 ? needsYouCount : undefined,
    },
    {
      id: 'chief',
      label: 'Chief',
      shortcut: `${shortcutPrefix}2`,
      icon: MessageCircle,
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
  ];

  const systemItems: SidebarNavItem[] = [
    { id: 'governance', label: '运行治理', shortcut: `${shortcutPrefix}6`, icon: ShieldCheck },
  ];

  const needsFirstRunModel =
    Boolean(client) &&
    bootstrapQuery.isSuccess &&
    bootstrapQuery.data.hostOnline &&
    !hasValidModelProfile &&
    !(activeCompany && pendingStaffingTenant === activeCompany.tenantId) &&
    !(hasPendingProvisioning && createCompanyModalOpen);

  const needsFirstRunCompany =
    Boolean(client) &&
    bootstrapQuery.isSuccess &&
    bootstrapQuery.data.hostOnline &&
    hasValidModelProfile &&
    companies.length === 0;

  const anyOnboardingModalOpen =
    modelConfigModalOpen ||
    needsFirstRunModel ||
    createCompanyModalOpen ||
    needsFirstRunCompany;

  return (
    <div className="tahoe-window-shell relative flex h-full w-full gap-[10px] p-[10px] overflow-hidden">
      {/* Layer 1 · Floating Apple macOS 26 Liquid Glass Sidebar */}
      <GlassSidebar
        companies={companies}
        activeCompany={activeCompany}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        primaryItems={primaryItems}
        systemItems={systemItems}
        companyMenuOpen={companyMenuOpen}
        onToggleCompanyMenu={setCompanyMenuOpen}
        onSwitchCompany={(tid) => performSwitchTenant(tid)}
        onCreateCompany={() => setCreateCompanyModalOpen(true)}
        onOpenModelConfig={() => setModelConfigModalOpen(true)}
        themePreference={themePreference}
        onChangeTheme={setThemePreference}
        isMac={isMac}
        fixtureMode={config.fixtureMode}
        connected={Boolean(client) && hostOnline}
        sseState={sseState}
        onForceRefresh={forceRefreshActiveTenant}
      />

      {/* Layer 2 · Clear High-Contrast Content Canvas */}
      <main className="content-canvas relative flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col">
        {!client ? (
          <div className="flex h-full flex-col items-center justify-center p-10 text-center">
            <div
              className="flex h-12 w-12 items-center justify-center rounded-[14px] mb-4"
              style={{ backgroundColor: 'var(--state-danger-bg)', color: 'var(--state-danger)' }}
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
        ) : anyOnboardingModalOpen && (!activeCompany || needsFirstRunModel || needsFirstRunCompany) ? (
          <div className="flex h-full flex-col items-center justify-center p-10" aria-hidden="true" />
        ) : !activeTenantId ? (
          <div className="flex h-full flex-col items-center justify-center p-10 text-center">
            <h1 className="font-display text-[22px] font-semibold tracking-[-0.025em]">
              欢迎使用 AOTUI Super Agent
            </h1>
            <p
              className="mt-2 max-w-md text-[14px] leading-relaxed"
              style={{ color: 'var(--text-secondary)' }}
            >
              {!hasValidModelProfile
                ? '先配置一个支持工具调用的模型凭证，随后一步建立你的第一家数字公司。'
                : '模型已就绪，现在建立你的第一家数字公司与三位协作员工。'}
            </p>
            <div className="mt-6">
              {!hasValidModelProfile ? (
                <GlassButton variant="prominent" onClick={() => setModelConfigModalOpen(true)}>
                  配置首个模型
                </GlassButton>
              ) : (
                <GlassButton variant="prominent" onClick={() => setCreateCompanyModalOpen(true)}>
                  创建数字公司
                </GlassButton>
              )}
            </div>
          </div>
        ) : (
          <>
            {activeTab === 'chief' && (
              <ChiefConversationPanel
                tenantId={activeTenantId}
                variant="full"
                chiefActivity={chiefActivity}
              />
            )}
            {activeTab === 'overview' && <OverviewPage tenantId={activeTenantId} />}
            {activeTab === 'conversations' && <ConversationsPage tenantId={activeTenantId} />}
            {activeTab === 'tasks' && <TasksPage tenantId={activeTenantId} />}
            {activeTab === 'organization' && <OrganizationPage tenantId={activeTenantId}
              modelProfiles={bootstrapQuery.isSuccess && bootstrapQuery.data.hostOnline ? modelProfiles : []} />}
            {activeTab === 'governance' && <GovernancePage tenantId={activeTenantId} />}
          </>
        )}
      </main>

      {/* Layer 3 · Floating Chief Pill / Sheet (mutually exclusive with Chief main tab) */}
      {activeTenantId && client && (
        <ChiefFloatingSystem tenantId={activeTenantId} chiefActivity={chiefActivity} />
      )}

      {/* Layer 3 · Floating Liquid Glass Task Evidence Inspector Sheet */}
      {activeTenantId && (
        <TaskDetailDrawer
          tenantId={activeTenantId}
          taskId={selectedTaskId}
          onClose={() => openTaskDrawer(null)}
        />
      )}

      {/* Layer 3 · Onboarding & Provisioning Sheets */}
      <ModelProfileModal
        open={modelConfigModalOpen || needsFirstRunModel}
        mandatory={needsFirstRunModel}
        existingProfiles={modelProfiles}
        onClose={() => setModelConfigModalOpen(false)}
      />
      <CreateCompanyModal
        open={!needsFirstRunModel && (createCompanyModalOpen || needsFirstRunCompany)}
        mandatory={needsFirstRunCompany}
        modelProfiles={modelProfiles}
        supportsRoleModelProfileIds={bootstrapQuery.isSuccess && bootstrapQuery.data.supportsRoleModelProfileIds === true}
        onClose={() => setCreateCompanyModalOpen(false)}
        onCompanyReady={(newTenantId) => {
          performSwitchTenant(newTenantId);
          setActiveTab('chief');
        }}
      />
    </div>
  );
};
