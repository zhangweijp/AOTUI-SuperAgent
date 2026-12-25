import React from 'react';

export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
  icon?: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  ariaLabel?: string;
  disabled?: boolean;
  title?: string;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  iconOnly?: boolean;
  disabled?: boolean;
  className?: string;
}

/**
 * 原生 Apple macOS 分段控制器（Segmented Control）
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  iconOnly = false,
  disabled = false,
  className = '',
}: SegmentedControlProps<T>): React.ReactElement {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`apple-segmented inline-flex items-center ${className}`.trim()}
    >
      {options.map((opt) => {
        const active = value === opt.id;
        const isDisabled = disabled || opt.disabled === true;
        const Icon = opt.icon;
        return (
          <button
            key={opt.id}
            type="button"
            role="tab"
            aria-selected={active}
            aria-label={opt.ariaLabel ?? opt.label}
            title={opt.title ?? opt.ariaLabel ?? opt.label}
            disabled={isDisabled}
            onClick={() => {
              if (!isDisabled) onChange(opt.id);
            }}
            className={`apple-segmented-item inline-flex items-center justify-center font-medium cursor-pointer select-none disabled:opacity-40 disabled:cursor-not-allowed ${
              iconOnly
                ? size === 'sm'
                  ? 'h-[24px] w-[28px]'
                  : 'h-[26px] w-[32px]'
                : size === 'sm'
                  ? 'h-[24px] px-2.5 text-[12px] gap-1.5'
                  : 'h-[26px] px-3 text-[12.5px] gap-1.5'
            }`}
          >
            {Icon && <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />}
            {!iconOnly && <span>{opt.label}</span>}
          </button>
        );
      })}
    </div>
  );
}
