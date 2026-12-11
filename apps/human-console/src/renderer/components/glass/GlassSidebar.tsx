import React from 'react';
import {
  Check,
  ChevronsUpDown,
  KeyRound,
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
  onOpenModelConfig: () => void;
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

/**
 * Floating Optical Liquid Glass Sidebar:
 * - Native macOS traffic light drag header;
 * - Monochrome architectural workspace switcher popover;
 * - High-contrast crystal active capsule with hairline precision;
 * - Quiet sync telemetry & appearance control footer.
 */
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
  onOpenModelConfig,
  themePreference,
  onChangeTheme,
  isMac,
  fixtureMode,
  connected,
  sseState,
  onForceRefresh,
}) => {
  return (
    <GlassSurface
      as="aside"
      variant="sidebar"
      aria-label="主导航侧栏"
      className="flex h-full w-[var(--sidebar-width)] shrink-0 flex-col select-none"
    >
      {/* Top Drag Region reserving space for native macOS traffic lights */}
      <div
        className={`titlebar-drag shrink-0 ${isMac ? 'h-[44px]' : 'h-[14px]'}`}
        aria-hidden="true"
      />

      {/* Workspace / Company Switcher */}
      <div className="px-2.5 pb-3">
        <GlassPopover
          open={companyMenuOpen}
          onClose={() => onToggleCompanyMenu(false)}
          widthClassName="w-[244px]"
          trigger={
            <button
              type="button"
              onClick={() => onToggleCompanyMenu(!companyMenuOpen)}
              aria-haspopup="menu"
              aria-expanded={companyMenuOpen}
              className="titlebar-no-drag flex w-full items-center gap-2.5 rounded-[9px] border border-transparent px-2 py-1.5 text-left transition-colors duration-150 hover:bg-[var(--sidebar-item-hover)] hover:border-[var(--canvas-hairline)] cursor-pointer"
            >
              <span
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border text-[12px] font-semibold"
                style={{
                  backgroundColor: 'var(--cta-bg)',
                  color: 'var(--cta-fg)',
                  borderColor: 'var(--canvas-hairline-strong)',
                }}
              >
                {companyMonogram(activeCompany?.name)}
              </span>
              <div className="min-w-0 flex-1">
                <div
                  className="truncate text-[13px] font-semibold tracking-[-0.015em] leading-tight"
                  style={{ color: 'var(--sidebar-item-active-fg)' }}
                >
                  {activeCompany?.name ?? (connected ? '创建或选择公司' : '未连接后台')}
                </div>
                <div
                  className="mt-0.5 truncate text-[11px] leading-none"
                  style={{ color: 'var(--sidebar-text-muted)' }}
                >
                  {fixtureMode
                    ? '演示空间'
                    : companies.length > 0
                      ? `${companies.length} 个数字公司`
                      : 'AOTUI Super Agent'}
                </div>
              </div>
              <ChevronsUpDown
                className="h-3.5 w-3.5 shrink-0"
                strokeWidth={1.75}
                style={{ color: 'var(--sidebar-text-muted)' }}
                aria-hidden="true"
              />
            </button>
          }
        >
          <div className="px-2.5 py-1.5 text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
            工作空间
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
              新建数字公司
            </button>
            <button
              type="button"
              onClick={() => {
                onToggleCompanyMenu(false);
                onOpenModelConfig();
              }}
              className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors hover:bg-[var(--sidebar-item-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <KeyRound className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              模型与凭证设置
            </button>
          </div>
        </GlassPopover>
      </div>

      {/* Grouped Navigation */}
      <nav aria-label="主导航" className="flex-1 overflow-y-auto px-2.5 space-y-4">
        <div>
          <div
            className="px-2.5 pb-1.5 text-[11px] font-medium"
            style={{ color: 'var(--sidebar-text-muted)' }}
          >
            工作区
          </div>
          <div className="space-y-0.5">
            {primaryItems.map((item) => (
              <SidebarRow
                key={item.id}
                item={item}
                active={activeTab === item.id}
                onClick={() => onSelectTab(item.id)}
              />
            ))}
          </div>
        </div>

        <div>
          <div
            className="px-2.5 pb-1.5 text-[11px] font-medium"
            style={{ color: 'var(--sidebar-text-muted)' }}
          >
            治理与系统
          </div>
          <div className="space-y-0.5">
            {systemItems.map((item) => (
              <SidebarRow
                key={item.id}
                item={item}
                active={activeTab === item.id}
                onClick={() => onSelectTab(item.id)}
              />
            ))}
          </div>
        </div>
      </nav>

      {/* Quiet Bottom Footer: Sync notice + Appearance Segmented Control */}
      <div
        className="mt-auto border-t px-3 py-2.5 space-y-2"
        style={{ borderColor: 'var(--canvas-hairline)' }}
      >
        {connected && activeCompany && sseState !== 'open' && (
          <button
            type="button"
            onClick={onForceRefresh}
            className="flex w-full items-center justify-between gap-2 rounded-[8px] border px-2 py-1.5 text-[11.5px] font-medium transition-colors hover:opacity-85 cursor-pointer"
            style={{
              backgroundColor: 'var(--state-warning-bg)',
              borderColor: 'var(--state-warning-border)',
              color: 'var(--state-warning)',
            }}
          >
            <span className="inline-flex items-center gap-1.5 truncate">
              <RefreshCw
                className={`h-3 w-3 shrink-0 ${sseState === 'connecting' ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {sseState === 'connecting' ? '同步连接中…' : '实时同步中断 · 点此刷新'}
            </span>
          </button>
        )}

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0 pl-0.5">
            <span
              className="h-1.5 w-1.5 rounded-full shrink-0"
              style={{
                backgroundColor: !connected
                  ? 'var(--state-danger-dot)'
                  : sseState === 'open'
                    ? 'var(--state-success-dot)'
                    : 'var(--state-warning-dot)',
              }}
              aria-hidden="true"
            />
            <span className="truncate text-[11.5px]" style={{ color: 'var(--sidebar-text-muted)' }}>
              {!connected ? '离线' : fixtureMode ? '演示模式' : '实时同步'}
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
  onClick: () => void;
}> = ({ item, active, onClick }) => {
  const Icon = item.icon;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={item.label}
      aria-current={active ? 'page' : undefined}
      data-shortcut={item.shortcut}
      className="sidebar-nav-item flex h-[34px] w-full items-center gap-2.5 px-2.5 text-left text-[13px] cursor-pointer"
      style={{ fontWeight: active ? 600 : 480 }}
    >
      <Icon
        className="h-[15px] w-[15px] shrink-0"
        strokeWidth={active ? 2 : 1.7}
        style={{
          color: active ? 'var(--sidebar-item-active-fg)' : 'var(--sidebar-text-muted)',
        }}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.statusDot && (
        <span
          className="h-[7px] w-[7px] rounded-full shrink-0"
          style={{ backgroundColor: item.statusDot }}
          aria-hidden="true"
        />
      )}
      {typeof item.badge === 'number' && item.badge > 0 && (
        <span
          className="rounded-full border px-1.5 py-[1px] font-mono text-[10.5px] font-medium tabular-nums leading-[16px]"
          style={{
            backgroundColor: active ? 'var(--cta-bg)' : 'var(--state-neutral-bg)',
            borderColor: active ? 'transparent' : 'var(--canvas-hairline)',
            color: active ? 'var(--cta-fg)' : 'var(--sidebar-text)',
          }}
        >
          {item.badge}
        </span>
      )}
    </button>
  );
};
