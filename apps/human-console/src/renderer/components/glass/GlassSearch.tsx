import React from 'react';
import { Search, X } from 'lucide-react';
import { useTranslation } from '../../i18n/react';

export interface GlassSearchProps {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
}

export const GlassSearch: React.FC<GlassSearchProps> = ({
  id,
  value,
  onChange,
  placeholder,
  ariaLabel,
  className = '',
}) => {
  const { t } = useTranslation('nav');
  const resolvedPlaceholder = placeholder ?? t('search.placeholder');
  const resolvedAriaLabel = ariaLabel ?? t('search.placeholder');
  return (
    <div
      className={`glass-control flex h-[32px] items-center gap-2 rounded-full px-3 transition-[border-color,box-shadow] duration-150 focus-within:border-[var(--accent)] focus-within:shadow-[0_0_0_3px_var(--accent-ring)] ${className}`.trim()}
    >
      <Search
        className="h-3.5 w-3.5 shrink-0"
        strokeWidth={1.8}
        style={{ color: 'var(--text-tertiary)' }}
        aria-hidden="true"
      />
      <label htmlFor={id} className="sr-only">
        {resolvedAriaLabel}
      </label>
      <input
        id={id}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={resolvedPlaceholder}
        className="w-full min-w-0 bg-transparent text-[13px] outline-none placeholder:text-[var(--text-tertiary)]"
        style={{ color: 'var(--text-primary)' }}
      />
      {value.length > 0 && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label={t('search.clear')}
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-[var(--sidebar-item-hover)]"
          style={{ color: 'var(--text-tertiary)' }}
        >
          <X className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
        </button>
      )}
    </div>
  );
};
