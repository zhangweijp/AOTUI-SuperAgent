import React from 'react';
import {
  ArrowLeft,
  PanelLeft,
  Building2,
  Check,
  ChevronsUpDown,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Sun,
} from 'lucide-react';
import type { ThemePreference } from '../../../shared/bridge';
import type { CompanySummary, SseConnectionState } from '../../contracts/api';
import type { MainTab } from '../../stores/ui-preferences';
import { GlassPopover } from './GlassPopover';
import { SidebarGlass, NavigationLens, useSidebarGlass } from './SidebarGlass';
import { WorkspaceSearch } from './WorkspaceSearch';
import { GlassSurface } from './GlassSurface';
import { SegmentedControl } from './SegmentedControl';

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
  statusDot?: string;
}

export interface GlassSidebarProps {
  companies: CompanySummary[];
  activeCompany: CompanySummary | null;
  activeTab: MainTab;
  onSelectTab: (tab: MainTab) => void;
  primaryItems: SidebarNavItem[];
  systemItems: SidebarNavItem[];
  companyMenuOpen: boolean;
  onToggleCompanyMenu: (open: boolean) => void;
  onSwitchCompany: (tenantId: string) => void;
  onCreateCompany: () => void;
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
  activeTab,
  onSelectTab,
  primaryItems,
  systemItems,
  companyMenuOpen,
  onToggleCompanyMenu,
  onSwitchCompany,
  onCreateCompany,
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
  const [compact, setCompact] = React.useState(false);
  const glass = useSidebarGlass();
  return (
    <GlassSurface
      as="aside"
      data-compact={compact || undefined}
      variant="sidebar"
      aria-label="主导航侧栏"
      className="flex h-full w-[var(--sidebar-width)] shrink-0 flex-col select-none"
    >
      {glass && <SidebarGlass />}
      <div className="sidebar-brand titlebar-drag flex items-center font-display font-semibold" data-mac={isMac}>
        <span>SuperAgent</span>
        <button type="button" className="titlebar-no-drag" aria-label={compact ? '展开侧栏' : '收起侧栏'}
          aria-expanded={!compact} onClick={() => setCompact(!compact)}>
          <PanelLeft size={16} strokeWidth={1.65} />
        </button>
      </div>

      <div className="sidebar-workspace order-3 px-3 pb-3">
        {setupOnly ? (
          <div className="sidebar-workspace-trigger flex items-center gap-2 rounded-[var(--radius-row)] px-2.5 py-2">
            <Building2 className="size-4 shrink-0" strokeWidth={1.7} aria-hidden="true" />
            <span className="sidebar-workspace-name text-[12px] font-medium">本机</span>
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
              <span
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold"
                style={{
                  backgroundColor: 'var(--cta-bg)',
                  color: 'var(--cta-fg)',
                  borderColor: 'var(--canvas-hairline-strong)',
                }}
              >
                {companyMonogram(activeCompany?.name)}
              </span>
              <div className="sidebar-workspace-name min-w-0 flex-1">
                <div
                  className="truncate text-[13px] font-semibold tracking-[-0.015em] leading-tight"
                  style={{ color: 'var(--sidebar-item-active-fg)' }}
                >
                  {activeCompany?.name ?? (connected ? '选择 SuperAgent' : '未连接后台')}
                </div>
                <div
                  className="mt-0.5 truncate text-[11px] leading-none"
                  style={{ color: 'var(--sidebar-text-muted)' }}
                >
                  {fixtureMode
                    ? '演示空间'
                    : companies.length > 1
                      ? `${companies.length} 个 SuperAgent`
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
            切换 SuperAgent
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
                  <span
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] border text-[11px] font-semibold"
                    style={{
                      backgroundColor: isCurrent ? 'var(--cta-bg)' : 'var(--state-neutral-bg)',
                      color: isCurrent ? 'var(--cta-fg)' : 'var(--text-secondary)',
                      borderColor: 'var(--canvas-hairline)',
                    }}
                  >
                    {companyMonogram(comp.name)}
                  </span>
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
              新建 SuperAgent
            </button>
          </div>
        </GlassPopover>}
      </div>

      <nav aria-label="主导航" className="sidebar-links flex flex-1 flex-col gap-4 overflow-y-auto px-3 py-1">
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
        <div className="mt-auto order-3 space-y-0.5">
          {!setupOnly && systemItems.map((item) => (
            <SidebarRow
              key={item.id}
              item={item}
              active={activeTab === item.id}
              onClick={() => onSelectTab(item.id)}
            />
          ))}
        </div>
      </nav>

      {/* Quiet Bottom Footer: Sync notice + Appearance Segmented Control */}
      <div
        className="sidebar-footer px-3 py-2.5 space-y-2"
      >
        {connected && activeCompany && sseState !== 'open' && (
          <button
            type="button"
            onClick={onForceRefresh}
            className="sidebar-sync flex w-full items-center justify-between gap-2 rounded-[var(--radius-row)] px-2 py-1.5 text-[11.5px] font-medium transition-colors hover:opacity-85 cursor-pointer"
            aria-label={sseState === 'connecting' ? '同步连接中' : '实时同步中断，刷新'}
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
              <span className="sidebar-sync-label truncate">{sseState === 'connecting' ? '同步连接中…' : '实时同步中断 · 点此刷新'}</span>
            </span>
          </button>
        )}

        <div className="sidebar-appearance flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0 pl-0.5">
            <span
              className="h-1.5 w-1.5 rounded-full shrink-0"
              style={{
                backgroundColor: !connected
                  ? 'var(--state-danger-dot)'
                  : setupOnly || sseState === 'open'
                    ? 'var(--state-success-dot)'
                    : 'var(--state-warning-dot)',
              }}
              aria-hidden="true"
            />
            <span className="sidebar-sync-label truncate text-[11.5px]" style={{ color: 'var(--sidebar-text-muted)' }}>
              {!connected ? '离线' : fixtureMode ? '演示模式' : setupOnly ? '本机已连接' : '实时同步'}
            </span>
          </div>

          <SegmentedControl
            size="sm"
            iconOnly
            ariaLabel="外观模式"
            value={themePreference}
            onChange={onChangeTheme}
            options={[
              { id: 'light', label: '浅色', icon: Sun, ariaLabel: '浅色外观' },
              { id: 'dark', label: '深色', icon: Moon, ariaLabel: '深色外观' },
              { id: 'system', label: '自动', icon: Monitor, ariaLabel: '跟随系统外观' },
            ]}
          />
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
      {item.statusDot && (
        <span
          className="sidebar-row-indicator h-[7px] w-[7px] rounded-full shrink-0"
          style={{ backgroundColor: item.statusDot }}
          aria-hidden="true"
        />
      )}
      {typeof item.badge === 'number' && item.badge > 0 && (
        <span
          className="sidebar-row-indicator rounded-full px-1.5 py-[1px] font-mono text-[10.5px] font-medium tabular-nums leading-[16px]"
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
