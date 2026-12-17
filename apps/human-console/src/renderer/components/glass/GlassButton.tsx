import React from 'react';

export type GlassButtonVariant = 'glass' | 'prominent' | 'subtle' | 'ghost' | 'danger';
export type GlassButtonSize = 'sm' | 'md' | 'icon';

export interface GlassButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: GlassButtonVariant;
  size?: GlassButtonSize;
  pill?: boolean;
}

const SIZE_CLASS: Record<GlassButtonSize, string> = {
  sm: 'h-[28px] px-3 text-[12px] gap-1.5',
  md: 'h-[32px] px-3.5 text-[13px] gap-1.5',
  icon: 'h-[30px] w-[30px] p-0 justify-center',
};

/**
 * Liquid Glass × Architectural Monochrome Button Primitive:
 * - `glass`: floating optical glass control (toolbars, secondary floating controls)
 * - `prominent`: high-contrast inverted monochrome primary action
 * - `subtle`: crisp 1px hairlined neutral surface button
 * - `ghost`: borderless icon or inline text action
 * - `danger`: high-risk confirmation or recovery action
 */
export const GlassButton = React.forwardRef<HTMLButtonElement, GlassButtonProps>(
  (
    {
      variant = 'glass',
      size = 'md',
      pill = true,
      type = 'button',
      className = '',
      style,
      children,
      ...rest
    },
    ref,
  ) => {
    const radiusClass = pill ? 'rounded-full' : 'rounded-[9px]';
    let variantClass = '';
    let variantStyle: React.CSSProperties = {};

    switch (variant) {
      case 'glass':
        variantClass = 'glass-control glass-control-interactive font-medium';
        variantStyle = { color: 'var(--text-primary)' };
        break;
      case 'prominent':
        variantClass = 'apple-btn-prominent font-medium';
        break;
      case 'subtle':
        variantClass =
          'border font-medium transition-[background-color,transform] duration-150 hover:bg-[var(--canvas-row-hover)] active:scale-[0.975]';
        variantStyle = {
          backgroundColor: 'var(--canvas-surface-elevated)',
          borderColor: 'var(--canvas-hairline-strong)',
          color: 'var(--text-primary)',
        };
        break;
      case 'ghost':
        variantClass =
          'font-medium transition-[background-color,color,transform] duration-150 hover:bg-[var(--sidebar-item-hover)] active:scale-[0.97]';
        variantStyle = { color: 'var(--text-secondary)' };
        break;
      case 'danger':
        variantClass =
          'font-medium text-white transition-[opacity,transform] duration-150 hover:opacity-92 active:scale-[0.97]';
        variantStyle = {
          backgroundColor: 'var(--state-danger-dot)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.22)',
        };
        break;
    }

    return (
      <button
        ref={ref}
        type={type}
        className={`inline-flex shrink-0 items-center justify-center whitespace-nowrap select-none disabled:opacity-40 disabled:pointer-events-none cursor-pointer ${radiusClass} ${SIZE_CLASS[size]} ${variantClass} ${className}`.trim()}
        style={{ ...variantStyle, ...style }}
        {...rest}
      >
        {children}
      </button>
    );
  },
);

GlassButton.displayName = 'GlassButton';
