import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import { useTranslation } from '../../i18n/react';
import './workspace.css';

export function WorkspaceHeader({ title, children, actions, query, onSearch, searchLabel, searchId, searchResults }: {
  title: string; children?: ReactNode; actions?: ReactNode;
  query: string; onSearch: (value: string) => void; searchLabel?: string; searchId?: string; searchResults?: ReactNode;
}) {
  const { t } = useTranslation('nav');
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const label = searchLabel ?? t('search.inPage', { title });
  useEffect(() => {
    function find(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'f' || document.querySelector('dialog[open], [aria-modal=true]')) return;
      e.preventDefault();
      setOpen(true);
      input.current?.select();
    }
    window.addEventListener('keydown', find);
    return () => window.removeEventListener('keydown', find);
  }, []);
  function close() {
    onSearch('');
    setOpen(false);
    toggle.current?.focus();
  }
  return (
    <header className="workspace-header titlebar-drag" data-search-open={open || undefined}>
      <h1>{title}</h1>
      <div className="workspace-views titlebar-no-drag">{children}</div>
      <div className="workspace-search-slot">
        {actions && <div className="workspace-actions">{actions}</div>}
        <div className="page-search titlebar-no-drag" role="search"
          onKeyDown={e => {
            if (open && e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              close();
            }
          }}
          onBlur={e => {
            if (!query && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
          }}>
          {open && <>
            <div className="page-search-field">
              <Search size={16} aria-hidden />
              <input autoFocus ref={input} id={searchId ?? id} type="search" value={query}
                aria-label={label} placeholder={label} onChange={e => onSearch(e.target.value)} />
            </div>
            {searchResults}
          </>}
          <button className="page-search-toggle" type="button" ref={toggle}
            title={open ? t('search.close') : label} aria-label={open ? t('search.close') : label}
            aria-expanded={open} onClick={() => open ? close() : setOpen(true)}>
            {open ? <X size={16} /> : <Search size={17} />}
          </button>
        </div>
      </div>
    </header>
  );
}
