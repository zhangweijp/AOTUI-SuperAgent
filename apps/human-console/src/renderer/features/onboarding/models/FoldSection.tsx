import { useId, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

export interface FoldSectionProps {
  title: string;
  open: boolean;
  collapsible?: boolean;
  status?: ReactNode;
  actions?: ReactNode;
  notice?: ReactNode;
  onToggle: (open: boolean) => void;
  children: ReactNode;
}

/**
 * Collapsible titled editor section ported from DeepSeek Harness `FoldSection`.
 * Keeps children mounted while folded so inner drafts and requests survive.
 */
export function FoldSection({
  title,
  open,
  collapsible = true,
  status,
  actions,
  notice,
  onToggle,
  children,
}: FoldSectionProps) {
  const bodyId = useId();
  const shown = !collapsible || open;
  return (
    <section className="dsh-fold" aria-label={title}>
      <div className="dsh-fold-head">
        {!collapsible ? (
          <span className="dsh-fold-title">{title}</span>
        ) : (
          <button
            type="button"
            className="dsh-fold-toggle"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => onToggle(!open)}
          >
            {title}
            {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          </button>
        )}
        {status}
        {actions !== undefined && <span className="dsh-fold-actions">{actions}</span>}
      </div>
      {notice}
      <div id={bodyId} className="dsh-fold-body" hidden={!shown}>
        {children}
      </div>
    </section>
  );
}
