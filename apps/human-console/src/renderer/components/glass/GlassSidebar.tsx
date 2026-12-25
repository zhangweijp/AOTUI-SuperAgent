import React from 'react';
import {
  ArrowLeft,
  PanelLeft,
  Building2,
  Check,
  ChevronsUpDown,
  LayoutGrid,
  LogOut,
  Plus,
  RefreshCw,
} from 'lucide-react';
import type { ThemePreference } from '../../../shared/bridge';
import type { AgentActivitySummary, CompanySummary, SseConnectionState } from '../../contracts/api';
import type { MainTab } from '../../stores/ui-preferences';
import { useTranslation } from '../../i18n/react';
import { CatAvatar } from '../pixel-cat/CatAvatar';
import { GlassPopover } from './GlassPopover';
import { SidebarGlass, NavigationLens, useSidebarGlass } from './SidebarGlass';
import { WorkspaceSearch } from './WorkspaceSearch';
import { GlassSurface } from './GlassSurface';
import { AppearanceButton } from './AppearanceButton';

export interface SidebarNavItem {
  id: MainTab;
  label: string;
  shortcut?: string;
  icon: React.ComponentType<{
    className?: string;
    strokeWidth?: number;
    style?: React.CSSProperties;
  }>;
  badge?: number;
  statusMark?: React.ReactNode;
}

export interface GlassSidebarProps {
  companies: CompanySummary[];
  activeCompany: CompanySummary | null;
  chiefActivity?: AgentActivitySummary | null;
  activeTab: MainTab;
  onSelectTab: (tab: MainTab) => void;
  primaryItems: SidebarNavItem[];
  systemItems: SidebarNavItem[];
  companyMenuOpen: boolean;
  onToggleCompanyMenu: (open: boolean) => void;
  onSwitchCompany: (tenantId: string) => void;
  onCreateCompany: () => void;
  onOpenLauncherHub?: () => void;
  onMessage: (id: string) => void;
  guideModels?: boolean;
  setupOnly?: boolean;
  themePreference: ThemePreference;
  onChangeTheme: (theme: ThemePreference) => void;
  isMac: boolean;
  fixtureMode: boolean;
  connected: boolean;
  sseState: SseConnectionState;
  onForceRefresh: () => void;
}

function companyMonogram(name?: string | null): string {
  const trimmed = name?.trim();
  if (!trimmed) return 'A';
  return Array.from(trimmed)[0] ?? 'A';
}

export const GlassSidebar: React.FC<GlassSidebarProps> = ({
  companies,
  activeCompany,
  chiefActivity,
  activeTab,
  onSelectTab,
  primaryItems,
  systemItems,
  companyMenuOpen,
  onToggleCompanyMenu,
  onSwitchCompany,
  onCreateCompany,
  onOpenLauncherHub,
  guideModels,
  onMessage,
  setupOnly,
  themePreference,
  onChangeTheme,
  isMac,
  fixtureMode,
  connected,
  sseState,
  onForceRefresh,
}) => {
  const { t } = useTranslation('nav');
  const [compact, setCompact] = React.useState(true);
  const glass = useSidebarGlass();
  return (
    <GlassSurface
      as="aside"
      data-compact={compact || undefined}
      variant="sidebar"
      aria-label={t('sidebar.ariaLabel')}
      className="flex h-full w-[var(--sidebar-width)] shrink-0 flex-col select-none"
    >
      {glass && <SidebarGlass />}
      <div className="sidebar-brand titlebar-drag flex items-center font-display font-semibold" data-mac={isMac}>
        {!compact && (onOpenLauncherHub && !setupOnly ? (
          <button
            type="button"
            className="titlebar-no-drag flex items-center gap-1.5 text-left font-display font-semibold cursor-pointer"
            title={t('sidebar.backToAll')}
            aria-label={t('sidebar.backToAll')}
            onClick={onOpenLauncherHub}
          >
            <span>SuperAgent</span>
          </button>
        ) : (
          <span>SuperAgent</span>
        ))}
        <button type="button" className="titlebar-no-drag sidebar-toggle" title={compact ? t('sidebar.expand') : t('sidebar.collapse')} aria-label={compact ? t('sidebar.expand') : t('sidebar.collapse')}
          aria-expanded={!compact} onClick={() => setCompact(!compact)}>
          <PanelLeft size={16} strokeWidth={1.65} />
        </button>
      </div>

      <div className="sidebar-workspace order-3 px-3 pb-3">
        {setupOnly ? (
          <div className="sidebar-workspace-trigger flex items-center gap-2 rounded-[var(--radius-row)] px-2.5 py-2">
            <Building2 className="size-4 shrink-0" strokeWidth={1.7} aria-hidden="true" />
            <span className="sidebar-workspace-name text-[12px] font-medium">{t('sidebar.thisDevice')}</span>
          </div>
        ) : <GlassPopover
          open={companyMenuOpen}
          onClose={() => onToggleCompanyMenu(false)}
          placement="top"
          widthClassName="w-[244px]"
          trigger={
            <button
              type="button"
              onClick={() => onToggleCompanyMenu(!companyMenuOpen)}
              aria-haspopup="menu"
              aria-expanded={companyMenuOpen}
              aria-label={activeCompany?.name ?? 'SuperAgent'}
              className="sidebar-workspace-trigger titlebar-no-drag flex w-full items-center gap-2.5 rounded-[var(--radius-row)] px-2 py-1.5 text-left transition-colors cursor-pointer"
            >
              {activeCompany ? (
                <CatAvatar
                  tenantId={activeCompany.tenantId}
                  role="chief"
                  employeeId={chiefActivity?.employeeId}
                  activity={chiefActivity}
                  mode="icon"
                  size={28}
                />
              ) : (
                <span
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold"
                  style={{
                    backgroundColor: 'var(--cta-bg)',
                    color: 'var(--cta-fg)',
                    borderColor: 'var(--canvas-hairline-strong)',
                  }}
                >
                  {companyMonogram()}
                </span>
              )}
              <div className="sidebar-workspace-name min-w-0 flex-1">
                <div
                  className="truncate text-[13px] font-semibold tracking-[-0.015em] leading-tight"
                  style={{ color: 'var(--sidebar-item-active-fg)' }}
                >
                  {activeCompany?.name ?? (connected ? t('sidebar.selectWorkspace') : t('sidebar.disconnected'))}
                </div>
                <div
                  className="mt-0.5 truncate text-[11px] leading-none"
                  style={{ color: 'var(--sidebar-text-muted)' }}
                >
                  {fixtureMode
                    ? t('sidebar.demoSpace')
                    : companies.length > 1
                      ? t('sidebar.agentCount', { count: companies.length })
                      : 'SuperAgent'}
                </div>
              </div>
              <ChevronsUpDown
                className="sidebar-workspace-name h-3.5 w-3.5 shrink-0"
                strokeWidth={1.75}
                style={{ color: 'var(--sidebar-text-muted)' }}
                aria-hidden="true"
              />
            </button>
          }
        >
          <div className="px-2.5 py-1.5 text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
            {t('sidebar.switchMenu')}
          </div>
          <div className="space-y-0.5 max-h-56 overflow-y-auto">
            {companies.map((comp) => {
              const isCurrent = comp.tenantId === activeCompany?.tenantId;
              return (
                <button
                  key={comp.tenantId}
                  type="button"
                  onClick={() => {
                    onSwitchCompany(comp.tenantId);
                    onToggleCompanyMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[13px] transition-colors hover:bg-[var(--sidebar-item-hover)] cursor-pointer"
                  style={{
                    backgroundColor: isCurrent ? 'var(--canvas-row-selected)' : 'transparent',
                    color: 'var(--text-primary)',
                  }}
                >
                  <CatAvatar
                    tenantId={comp.tenantId}
                    role="chief"
                    activity={isCurrent ? chiefActivity : undefined}
                    mode="icon"
                    size={24}
                    shape="rounded"
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">{comp.name}</span>
                  {isCurrent && (
                    <Check
                      className="h-3.5 w-3.5 shrink-0"
                      strokeWidth={2.2}
                      style={{ color: 'var(--text-primary)' }}
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
          <div
            className="mt-1.5 border-t pt-1.5 space-y-0.5"
            style={{ borderColor: 'var(--canvas-hairline)' }}
          >
            {onOpenLauncherHub && (
              <button
                type="button"
                onClick={() => {
                  onToggleCompanyMenu(false);
                  onOpenLauncherHub();
                }}
                className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium transition-colors hover:bg-[var(--sidebar-item-hover)] cursor-pointer"
                style={{ color: 'var(--text-primary)' }}
              >
                <LayoutGrid className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                {t('sidebar.openLauncher')}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onToggleCompanyMenu(false);
                onCreateCompany();
              }}
              className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium transition-colors hover:bg-[var(--sidebar-item-hover)] cursor-pointer"
              style={{ color: 'var(--text-primary)' }}
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
              {t('sidebar.createNew')}
            </button>
          </div>
        </GlassPopover>}
      </div>

      <nav aria-label={t('sidebar.ariaLabel')} className="sidebar-links flex flex-1 flex-col gap-4 overflow-y-auto px-3 py-1">
        <WorkspaceSearch key={activeCompany?.tenantId ?? 'initial'}
          tenantId={!setupOnly && connected ? activeCompany?.tenantId : undefined}
          items={setupOnly ? primaryItems.filter(i => ['models', 'chief'].includes(i.id)) : [...primaryItems, ...systemItems]}
          isMac={isMac} onSelect={onSelectTab} onMessage={onMessage} />
        <div className="sidebar-primary" data-glass-host="">
          {glass && <NavigationLens value={activeTab} />}
          {primaryItems.map((item) => (
            <SidebarRow
              guide={guideModels && item.id === 'models'}
              disabled={setupOnly && item.id !== 'models' && item.id !== 'chief'}
              key={item.id}
              item={item}
              active={activeTab === item.id}
              onClick={() => onSelectTab(item.id)}
            />
          ))}
        </div>
        {!setupOnly && systemItems.length > 0 && (
          <div className="mt-auto order-3 space-y-0.5">
            {systemItems.map((item) => (
              <SidebarRow
                key={item.id}
                item={item}
                active={activeTab === item.id}
                onClick={() => onSelectTab(item.id)}
              />
            ))}
          </div>
        )}
      </nav>

      <div
        className="sidebar-footer px-3 py-2.5 space-y-2"
      >
        {connected && activeCompany && sseState !== 'open' && (
          <button
            type="button"
            onClick={onForceRefresh}
            className="sidebar-sync flex w-full items-center justify-between gap-2 rounded-[var(--radius-row)] px-2 py-1.5 text-[11.5px] font-medium transition-colors hover:opacity-85 cursor-pointer"
            aria-label={sseState === 'connecting' ? t('sidebar.sse.connecting') : t('sidebar.forceRefresh')}
            style={{
              backgroundColor: 'var(--state-warning-bg)',
              borderColor: 'var(--state-warning-border)',
              color: 'var(--state-warning)',
            }}
          >
            <span className="inline-flex items-center gap-1.5 truncate">
              <RefreshCw
                className={`h-3 w-3 shrink-0 text-[var(--state-warning-dot)] ${sseState === 'connecting' ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span className="sidebar-sync-label truncate">{sseState === 'connecting' ? t('sidebar.sse.connecting') : t('sidebar.sse.reconnecting')}</span>
            </span>
          </button>
        )}

        <div className="sidebar-appearance flex items-center justify-between gap-2">
          {onOpenLauncherHub && !setupOnly && (
            <button type="button" onClick={onOpenLauncherHub} title={t('sidebar.backToAll')}
              aria-label={t('sidebar.backToAll')} className="sidebar-launcher-btn">
              <LogOut size={17} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
          <AppearanceButton value={themePreference} onChange={onChangeTheme} />
        </div>
      </div>
    </GlassSurface>
  );
};

const SidebarRow: React.FC<{
  item: SidebarNavItem;
  active: boolean;
  guide?: boolean;
  disabled?: boolean;
  onClick: () => void;
}> = ({ item, active, onClick, guide, disabled }) => {
  const Icon = item.icon;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={item.label}
      aria-current={active ? 'page' : undefined}
      disabled={disabled}
      data-glass-option=""
      data-guide={guide || undefined}
      data-shortcut={guide ? undefined : item.shortcut}
      className="sidebar-nav-item flex h-[36px] w-full items-center gap-2.5 px-2.5 text-left text-[13px] cursor-pointer"
      title={item.label}
    >
      {active && <span aria-hidden="true" data-glass-highlight="" />}
      <Icon
        className="h-[17px] w-[17px] shrink-0"
        strokeWidth={active ? 2 : 1.7}
        style={{
          color: guide ? 'currentColor' : active ? 'var(--sidebar-item-active-fg)' : 'var(--sidebar-text-muted)',
        }}
        aria-hidden="true"
      />
      <span className="sidebar-row-label min-w-0 flex-1 truncate">{item.id === 'chief' ? 'Super Agent' : item.label}</span>
      {guide && <ArrowLeft aria-hidden="true" className="model-guide-arrow size-[17px]" />}
      {item.statusMark && <span className="sidebar-row-indicator inline-flex">{item.statusMark}</span>}
      {typeof item.badge === 'number' && item.badge > 0 && (
        <span
          className="sidebar-row-indicator status-badge rounded-[6px] px-1.5 py-[1px] font-mono text-[10.5px] font-medium tabular-nums leading-[16px]"
          style={{
            backgroundColor: 'var(--state-neutral-bg)',
            color: 'var(--text-primary)',
          }}
        >
          {item.badge}
        </span>
      )}
    </button>
  );
};
