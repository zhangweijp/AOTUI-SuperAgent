import React, { useRef } from 'react';
import { MessageCircle, Quote } from 'lucide-react';
import type { AgentActivitySummary } from '../../contracts/api';
import { describeBlockingReason, describeHostStatus } from '../../contracts/status-mapping';
import { isChiefFloatingVisible, useUiStore } from '../../stores/ui-preferences';
import { GlassSurface } from '../glass';
import { getToneDotColor } from '../status/StatusBadges';
import { ChiefConversationPanel } from './ChiefConversationPanel';

interface ChiefFloatingSystemProps {
  tenantId: string;
  chiefActivity?: AgentActivitySummary | null;
}

const PILL_WIDTH = 140;
const PILL_HEIGHT = 40;
const PANEL_WIDTH = 424;
const PANEL_HEIGHT = 556;
const VIEWPORT_MARGIN = 22;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Floating Refractive Liquid Glass Chief Command Dock / Panel:
 * Strictly mutually exclusive with the Chief main tab (D05 §8.1).
 */
export const ChiefFloatingSystem: React.FC<ChiefFloatingSystemProps> = ({
  tenantId,
  chiefActivity,
}) => {
  const activeTab = useUiStore((s) => s.activeTab);
  const floatingMode = useUiStore((s) => s.chiefFloatingMode);
  const pinned = useUiStore((s) => s.chiefPanelPinned);
  const orbPos = useUiStore((s) => s.chiefOrbPos);
  const panelPos = useUiStore((s) => s.chiefPanelPos);
  const setFloatingMode = useUiStore((s) => s.setChiefFloatingMode);
  const setPinned = useUiStore((s) => s.setChiefPanelPinned);
  const setOrbPos = useUiStore((s) => s.setChiefOrbPos);
  const setPanelPos = useUiStore((s) => s.setChiefPanelPos);
  const setActiveTab = useUiStore((s) => s.setActiveTab);
  const quoteDraft = useUiStore((s) => s.chiefQuoteDraft);
  const selectedTaskId = useUiStore((s) => s.selectedTaskId);

  const dragStateRef = useRef<{
    startX: number;
    startY: number;
    originRight: number;
    originBottom: number;
    moved: boolean;
  } | null>(null);

  if (!isChiefFloatingVisible(activeTab)) {
    return null;
  }

  const hasQuote = Boolean(quoteDraft && quoteDraft.tenantId === tenantId);
  const blocking = chiefActivity?.blockingReason ?? 'none';
  const dotColor =
    blocking !== 'none'
      ? getToneDotColor(describeBlockingReason(blocking, chiefActivity?.blockingDetail).tone)
      : chiefActivity
        ? getToneDotColor(describeHostStatus(chiefActivity.hostStatus).tone)
        : 'var(--state-neutral-dot)';

  const handlePillPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      originRight: orbPos.x,
      originBottom: orbPos.y,
      moved: false,
    };
  };

  const handlePillPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      drag.moved = true;
    }
    if (!drag.moved) return;
    const nextRight = clamp(
      drag.originRight - dx,
      VIEWPORT_MARGIN,
      Math.max(VIEWPORT_MARGIN, window.innerWidth - PILL_WIDTH - VIEWPORT_MARGIN),
    );
    const nextBottom = clamp(
      drag.originBottom - dy,
      VIEWPORT_MARGIN,
      Math.max(VIEWPORT_MARGIN, window.innerHeight - PILL_HEIGHT - VIEWPORT_MARGIN),
    );
    setOrbPos({ x: nextRight, y: nextBottom });
  };

  const handlePillPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragStateRef.current;
    dragStateRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (drag && !drag.moved) {
      setFloatingMode('panel');
    }
  };

  const handlePanelDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      originRight: panelPos.x,
      originBottom: panelPos.y,
      moved: false,
    };
  };

  const handlePanelDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    drag.moved = true;
    const nextRight = clamp(
      drag.originRight - dx,
      VIEWPORT_MARGIN,
      Math.max(VIEWPORT_MARGIN, window.innerWidth - PANEL_WIDTH - VIEWPORT_MARGIN),
    );
    const nextBottom = clamp(
      drag.originBottom - dy,
      VIEWPORT_MARGIN,
      Math.max(VIEWPORT_MARGIN, window.innerHeight - PANEL_HEIGHT - VIEWPORT_MARGIN),
    );
    setPanelPos({ x: nextRight, y: nextBottom });
  };

  const handlePanelDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    dragStateRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  if (floatingMode === 'orb') {
    const effectiveRight = selectedTaskId ? Math.max(orbPos.x, 572) : orbPos.x;
    return (
      <div
        className="fixed z-40 transition-[right] duration-200"
        style={{ right: `${effectiveRight}px`, bottom: `${orbPos.y}px` }}
      >
        <GlassSurface variant="floating-bar" interactive className="rounded-full">
          <button
            type="button"
            onPointerDown={handlePillPointerDown}
            onPointerMove={handlePillPointerMove}
            onPointerUp={handlePillPointerUp}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setFloatingMode('panel');
              }
            }}
            aria-label="打开 Chief 悬浮对话窗（可拖动位置）"
            title="与 Chief 对话（点击展开，按住拖动）"
            className="flex h-[40px] items-center gap-2 rounded-full pl-2 pr-3.5 text-[12.5px] font-medium cursor-grab active:cursor-grabbing select-none"
            style={{ color: 'var(--text-primary)' }}
          >
            <span
              className="relative flex h-6 w-6 items-center justify-center rounded-full"
              style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
            >
              <MessageCircle className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
              <span
                aria-hidden="true"
                className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full ring-2 ring-[var(--canvas-surface)]"
                style={{ backgroundColor: dotColor }}
              />
            </span>
            <span>{chiefActivity?.displayName ?? 'Chief'}</span>
            {hasQuote && (
              <span
                aria-label="有待发送引用摘录"
                className="inline-flex h-5 w-5 items-center justify-center rounded-full border"
                style={{
                  backgroundColor: 'var(--canvas-surface-subtle)',
                  borderColor: 'var(--canvas-hairline-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                <Quote className="h-2.5 w-2.5" aria-hidden="true" />
              </span>
            )}
          </button>
        </GlassSurface>
      </div>
    );
  }

  return (
    <div
      className="fixed z-40"
      style={{
        right: `${panelPos.x}px`,
        bottom: `${panelPos.y}px`,
        width: `${PANEL_WIDTH}px`,
        height: `${PANEL_HEIGHT}px`,
        maxWidth: 'calc(100vw - 44px)',
        maxHeight: 'calc(100vh - 64px)',
      }}
    >
      <GlassSurface variant="sheet" className="flex h-full w-full flex-col overflow-hidden">
        <ChiefConversationPanel
          tenantId={tenantId}
          variant="floating"
          chiefActivity={chiefActivity}
          isPinned={pinned}
          onTogglePin={() => setPinned(!pinned)}
          onExpandToFull={() => setActiveTab('chief')}
          onMinimizeToOrb={() => setFloatingMode('orb')}
          dragHandleProps={{
            onPointerDown: handlePanelDragStart,
            onPointerMove: handlePanelDragMove,
            onPointerUp: handlePanelDragEnd,
          }}
        />
      </GlassSurface>
    </div>
  );
};
