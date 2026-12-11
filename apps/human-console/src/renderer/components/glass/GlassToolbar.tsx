import React from 'react';

export interface GlassToolbarProps {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  left?: React.ReactNode;
  right?: React.ReactNode;
  bordered?: boolean;
  className?: string;
}

/**
 * macOS 26 Tahoe 统一可拖动顶部工具栏：
 * 空白区保持 `-webkit-app-region: drag` 支持原生活动窗口拖动，交互控件自动豁免拖动。
 */
export const GlassToolbar: React.FC<GlassToolbarProps> = ({
  title,
  subtitle,
  left,
  right,
  bordered = false,
  className = '',
}) => {
  return (
    <header
      className={`titlebar-drag toolbar-glass flex min-h-[48px] shrink-0 items-center justify-between gap-4 px-6 select-none ${
        bordered ? 'border-b' : ''
      } ${className}`.trim()}
      style={bordered ? { borderColor: 'var(--canvas-hairline)' } : undefined}
    >
      <div className="titlebar-no-drag flex min-w-0 items-center gap-3">
        {left}
        {(title || subtitle) && (
          <div className="min-w-0">
            {title && (
              <div className="font-display truncate text-[16px] font-semibold tracking-[-0.02em]">
                {title}
              </div>
            )}
            {subtitle && (
              <div className="truncate text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                {subtitle}
              </div>
            )}
          </div>
        )}
      </div>

      {right && (
        <div className="titlebar-no-drag flex shrink-0 items-center gap-2">{right}</div>
      )}
    </header>
  );
};
