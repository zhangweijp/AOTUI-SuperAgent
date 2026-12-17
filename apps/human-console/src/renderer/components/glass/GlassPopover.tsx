import React, { useEffect, useRef } from 'react';
import { GlassSurface } from './GlassSurface';

export interface GlassPopoverProps {
  open: boolean;
  onClose: () => void;
  trigger: React.ReactNode;
  children: React.ReactNode;
  align?: 'left' | 'right';
  widthClassName?: string;
}

/**
 * 悬浮液态玻璃弹出菜单（Company Switcher、快捷操作菜单等）：
 * 支持点击外部与 Escape 收起，带原生苹果弹性浮现动效。
 */
export const GlassPopover: React.FC<GlassPopoverProps> = ({
  open,
  onClose,
  trigger,
  children,
  align = 'left',
  widthClassName = 'w-64',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, onClose]);

  return (
    <div ref={containerRef} className="relative">
      {trigger}
      {open && (
        <div
          className={`absolute top-[calc(100%+6px)] z-50 ${
            align === 'right' ? 'right-0' : 'left-0'
          } ${widthClassName}`}
        >
          <GlassSurface variant="popover" className="p-1.5">
            {children}
          </GlassSurface>
        </div>
      )}
    </div>
  );
};
