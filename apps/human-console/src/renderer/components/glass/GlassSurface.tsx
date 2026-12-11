import React from 'react';

export type GlassVariant = 'sidebar' | 'control' | 'floating-bar' | 'popover' | 'sheet';

export interface GlassSurfaceProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: GlassVariant;
  interactive?: boolean;
  as?: 'div' | 'aside' | 'nav' | 'header' | 'section';
}

const VARIANT_CLASS: Record<GlassVariant, string> = {
  sidebar: 'glass-sidebar',
  control: 'glass-control',
  'floating-bar': 'glass-floating-bar',
  popover: 'glass-popover',
  sheet: 'glass-sheet',
};

/**
 * 统一自适应液态玻璃表面原语：
 * - 在 macOS 26+ 下叠加于原生 NSGlassEffectView 之上，呈现细腻光学高光边与适当通透度；
 * - 在旧版 macOS / Windows / Linux 及降低透明度模式下通过 CSS Design Tokens 自动降级，无需业务层感知。
 */
export const GlassSurface = React.forwardRef<HTMLDivElement, GlassSurfaceProps>(
  ({ variant = 'control', interactive = false, as = 'div', className = '', children, ...rest }, ref) => {
    const Component = as;
    const interactiveClass =
      interactive && variant === 'control'
        ? 'glass-control-interactive'
        : interactive && variant === 'floating-bar'
          ? 'glass-floating-bar-interactive'
          : '';

    return (
      <Component
        ref={ref as React.Ref<never>}
        className={`${VARIANT_CLASS[variant]} ${interactiveClass} ${className}`.trim()}
        {...rest}
      >
        {children}
      </Component>
    );
  },
);

GlassSurface.displayName = 'GlassSurface';
