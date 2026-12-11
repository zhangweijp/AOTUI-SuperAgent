import React from 'react';
import { Search, X } from 'lucide-react';

export interface GlassSearchProps {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
}

/**
 * Apple macOS 26 Tahoe 胶囊搜索栏：
 * 柔和通透胶囊材质 + 清晰放大镜图标 + 一键清除按钮 + Apple Blue 聚焦环。
 */
export const GlassSearch: React.FC<GlassSearchProps> = ({
  id,
  value,
  onChange,
  placeholder = '搜索',
  ariaLabel = '搜索',
  className = '',
}) => {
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
        {ariaLabel}
      </label>
      <input
        id={id}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full min-w-0 bg-transparent text-[13px] outline-none placeholder:text-[var(--text-tertiary)]"
        style={{ color: 'var(--text-primary)' }}
      />
      {value.length > 0 && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="清除搜索内容"
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-[var(--sidebar-item-hover)]"
          style={{ color: 'var(--text-tertiary)' }}
        >
          <X className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
        </button>
      )}
    </div>
  );
};
