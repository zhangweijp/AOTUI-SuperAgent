import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GlassSurface } from './GlassSurface';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface GlassPopoverProps {
  open: boolean;
  onClose: () => void;
  trigger: React.ReactNode;
  children: React.ReactNode;
  align?: 'left' | 'right';
  placement?: 'top' | 'bottom' | 'auto';
  portal?: boolean;
  widthClassName?: string;
}

/**
 * 悬浮液态玻璃弹出菜单（Company Switcher、快捷操作菜单等）：
 * 支持点击外部与 Escape 收起，带原生苹果弹性浮现动效。
 * portal 模式下挂载到 document.body 并自动翻转/钳制在视口内，避免被 overflow:hidden 容器裁剪。
 */
export const GlassPopover: React.FC<GlassPopoverProps> = ({
  open,
  onClose,
  trigger,
  children,
  align = 'left',
  placement = 'bottom',
  portal = false,
  widthClassName = 'w-64',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [portalStyle, setPortalStyle] = useState<React.CSSProperties>({});

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (containerRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, onClose]);

  useIsomorphicLayoutEffect(() => {
    if (!open || !portal || typeof document === 'undefined') return;
    const computePosition = () => {
      const triggerEl = containerRef.current;
      if (!triggerEl) return;
      const rect = triggerEl.getBoundingClientRect();
      const popRect = popoverRef.current?.getBoundingClientRect();
      const popWidth = popRect?.width || 168;
      const popHeight = popRect?.height || 140;
      const gap = 6;
      const margin = 8;

      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      const openUpward =
        placement === 'top' ||
        (placement === 'auto' && spaceBelow < popHeight + gap + margin && spaceAbove > spaceBelow);

      const nextStyle: React.CSSProperties = {};
      if (openUpward) {
        if (rect.top >= popHeight + gap + margin) {
          nextStyle.bottom = Math.round(window.innerHeight - rect.top + gap);
        } else {
          nextStyle.top = margin;
        }
      } else {
        nextStyle.top = Math.min(
          Math.round(rect.bottom + gap),
          Math.max(margin, window.innerHeight - popHeight - margin),
        );
      }

      const preferredLeft = align === 'right' ? rect.right - popWidth : rect.left;
      nextStyle.left = Math.round(
        Math.max(margin, Math.min(preferredLeft, window.innerWidth - popWidth - margin)),
      );
      setPortalStyle(nextStyle);
    };

    computePosition();
    window.addEventListener('resize', computePosition);
    window.addEventListener('scroll', computePosition, true);
    return () => {
      window.removeEventListener('resize', computePosition);
      window.removeEventListener('scroll', computePosition, true);
    };
  }, [open, portal, placement, align]);

  const popoverNode = open ? (
    portal && typeof document !== 'undefined' ? (
      createPortal(
        <div ref={popoverRef} className={`fixed z-[9999] ${widthClassName}`} style={portalStyle}>
          <GlassSurface variant="popover" className="p-1.5">
            {children}
          </GlassSurface>
        </div>,
        document.body,
      )
    ) : (
      <div
        ref={popoverRef}
        className={`absolute z-50 ${placement === 'top' ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]'} ${
          align === 'right' ? 'right-0' : 'left-0'
        } ${widthClassName}`}
      >
        <GlassSurface variant="popover" className="p-1.5">
          {children}
        </GlassSurface>
      </div>
    )
  ) : null;

  return (
    <div ref={containerRef} className="relative">
      {trigger}
      {popoverNode}
    </div>
  );
};
