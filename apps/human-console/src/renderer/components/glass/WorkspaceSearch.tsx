import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Search, X } from 'lucide-react';
import { tenantQueryKey, useAppRuntime } from '../../context/AppRuntimeContext';
import { formatUtcTime } from '../../contracts/status-mapping';
import type { SidebarNavItem } from './GlassSidebar';
import type { MainTab } from '../../stores/ui-preferences';

interface Props {
  tenantId?: string;
  items: SidebarNavItem[];
  onSelect: (tab: MainTab) => void;
  onMessage: (id: string) => void;
  isMac: boolean;
}

export function WorkspaceSearch({ tenantId, items, onSelect, onMessage, isMac }: Props) {
  const { client } = useAppRuntime();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState(false);
  const [query, setQuery] = useState('');
  const term = query.trim().toLocaleLowerCase();
  const searchMessages = shown && !!tenantId && !!term;
  const history = useQuery({
    queryKey: tenantQueryKey(tenantId ?? '', 'chief_messages'),
    enabled: searchMessages && !!client,
    queryFn: ({ signal }) => client!.listChiefMessages(tenantId!, { limit: 100 }, { signal }),
    staleTime: 15000,
  });
  const match = (text: string) => text.toLocaleLowerCase().includes(term);
  const routes = items.filter(item => match(item.id === 'chief' ? 'Super Agent 对话' : item.label));
  const results = searchMessages
    ? (history.data?.items ?? []).filter(m => match(m.content) || m.linkedRootTasks.some(t => match(t.title))).reverse()
    : [];
  function open() {
    setQuery('');
    setShown(true);
  }
  useEffect(() => {
    if (!shown) return;
    dialog.current?.showModal();
    field.current?.focus();
  }, [shown]);
  useEffect(() => {
    function handle(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' &&
          !document.querySelector('dialog[open], [role="dialog"]:not(dialog)')) {
        event.preventDefault();
        open();
      }
    }
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, []);

  return <>
    <button type="button" className="workspace-search" onClick={open} aria-label="搜索" aria-haspopup="dialog">
      <Search size={16} strokeWidth={1.7} /><span>搜索</span><kbd>{isMac ? '⌘ K' : 'Ctrl K'}</kbd>
    </button>
    {shown && <dialog ref={dialog} aria-label="搜索工作台" className="workspace-finder glass-sheet"
      onClose={() => setShown(false)}
      onClick={e => { if (e.target === dialog.current) dialog.current.close(); }}>
      <div className="p-4">
        <div className="flex items-center gap-3">
          <Search size={18} />
          <input ref={field} type="search" value={query} onChange={e => setQuery(e.target.value)}
            aria-label="搜索页面和最近消息" className="min-w-0 grow bg-transparent p-2"
            placeholder={tenantId ? '搜索页面和最近 100 条消息' : '搜索页面'} />
          <button type="button" aria-label="关闭搜索" onClick={() => dialog.current?.close()}><X size={16} /></button>
        </div>
        {routes.map(({ id, label, icon: Icon }) =>
          <button type="button" key={id} onClick={() => { dialog.current?.close(); onSelect(id); }}>
            <Icon className="size-4" />{id === 'chief' ? 'Super Agent' : label}
          </button>)}
        {results.length > 0 && <h3>匹配的消息</h3>}
        {results.map(m => <button key={m.messageId} type="button"
          onClick={() => { dialog.current?.close(); onMessage(m.messageId); }}>
          <ArrowUpRight className="size-4 shrink-0" />
          <span className="truncate">{m.content}</span><time>{formatUtcTime(m.createdAt)}</time>
        </button>)}
        {searchMessages && history.isLoading ? <p role="status" className="p-3 text-sm">正在搜索消息…</p>
          : searchMessages && history.isError ? <p role="alert" className="p-3 text-sm">暂时无法搜索消息</p>
          : !results.length && !routes.length && <p className="p-3 text-sm">没有匹配结果</p>}
      </div>
    </dialog>}
  </>;
}
