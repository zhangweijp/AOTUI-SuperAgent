import { useRef, type ChangeEvent } from 'react';
import { Plus } from 'lucide-react';
import { useTranslation } from '../../i18n/react';
import { AttachmentRail } from './harness/AttachmentRail';
import { FileCard } from './harness/FileCard';
import './composer-files.css';

export function AddFiles({ disabled, onAdd }: { disabled: boolean; onAdd: (files: File[]) => void }) {
  const { t } = useTranslation('chief');
  const input = useRef<HTMLInputElement>(null);
  // DeepSeek Harness ui-conversation/InputBar.tsx onPickFiles (MIT, see harness/LICENSE.txt).
  const onPickFiles = (e: ChangeEvent<HTMLInputElement>): void => {
    const picked = e.target.files === null ? [] : [...e.target.files];
    e.target.value = '';
    if (picked.length > 0) onAdd(picked);
  };
  return <>
    <button type="button" className="composer-add-files" title={t('files.add')} aria-label={t('files.add')}
      disabled={disabled} onClick={() => input.current?.click()}>
      <Plus size={18} strokeWidth={1.8} aria-hidden="true" />
    </button>
    <input ref={input} type="file" multiple disabled={disabled} hidden onChange={onPickFiles} />
  </>;
}

type DisplayFile = {name: string; bytes: number};
export function ComposerFiles({ files, sending, error, remove, retry }: {
  files: DisplayFile[]; sending?: boolean; error?: string;
  remove?: (index: number) => void; retry?: () => void;
}) {
  const { t } = useTranslation('chief');
  if (!files.length) return null;
  return <div className="composer-files">
    <AttachmentRail items={files.map((file, index) => ({ ...file, index, id: String(index) }))}
      labels={{
        group: remove ? t('files.pendingGroup') : t('files.messageAttachments'),
        scrollLeft: t('files.scrollLeft'),
        scrollRight: t('files.scrollRight'),
      }}
      renderItem={({name, bytes, index}) => <FileCard name={name} bytes={bytes}
        state={sending ? 'uploading' : error ? 'error' : 'ready'}
        labels={{
          label: name,
          remove: t('files.remove', { name }),
          uploading: t('files.uploading'),
          failed: t('files.failed'),
          retry: t('files.retry'),
        }}
        onRemove={remove && !sending ? () => remove(index) : undefined} onRetry={() => retry?.()} />}
    />
  </div>;
}
