import { useState, type InputHTMLAttributes } from 'react';
import { Eye, EyeOff, Pencil } from 'lucide-react';
import { useTranslation } from '../../../i18n/react';

const MASK = '•';
const SAVED_KEY_MASK = MASK.repeat(8);

export interface ApiKeyInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'type' | 'className' | 'autoComplete' | 'onBlur' | 'onKeyDown' | 'aria-invalid'
> {
  readonly value: string;
  readonly saved?: boolean;
  readonly invalid?: boolean;
  readonly onKeyDraftChange: (next: string) => void;
}

/**
 * Write-only API key input modeled after DeepSeek Harness `ApiKeyInput`:
 * saved keys render as read-only masked dots with a Replace action; clicking
 * Replace opens a focused password input with a reveal toggle. Valid drafts
 * collapse back to masked text on blur or Enter.
 */
export function ApiKeyInput({
  value,
  saved = false,
  invalid = false,
  onKeyDraftChange,
  disabled,
  placeholder,
  autoFocus,
  ...props
}: ApiKeyInputProps) {
  const { t } = useTranslation('settings');
  const [mode, setMode] = useState<'readOnly' | 'editing' | 'returned'>('readOnly');
  const [revealedValue, setRevealedValue] = useState<string | undefined>();

  if (saved && mode !== 'editing') {
    const trimmedLen = value.trim().length;
    return (
      <div className="dsh-key-display">
        <span className="dsh-key-display-value">
          {trimmedLen === 0 ? SAVED_KEY_MASK : MASK.repeat(Math.min(Math.max(Array.from(value.trim()).length, 8), 32))}
        </span>
        <button
          type="button"
          className="dsh-icon-btn"
          aria-label={t('models.library.keyReplace')}
          title={t('models.library.keyReplace')}
          autoFocus={mode === 'returned'}
          disabled={disabled}
          onClick={() => setMode('editing')}
        >
          <Pencil size={14} aria-hidden="true" />
        </button>
      </div>
    );
  }

  const canReveal = value.length > 0 && !disabled;
  const revealed = canReveal && revealedValue === value;
  const settles = saved && !invalid;

  const leave = (next: 'readOnly' | 'returned') => {
    setRevealedValue(undefined);
    setMode(next);
  };

  return (
    <div
      className="dsh-key-input"
      onBlur={(event) => {
        if (!settles || event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        if (typeof document !== 'undefined' && !document.hasFocus()) return;
        leave('readOnly');
      }}
    >
      <input
        {...props}
        className={`apple-input w-full min-w-0 px-3 py-2 text-[13px] ${canReveal ? 'pr-10' : ''}`}
        type={revealed ? 'text' : 'password'}
        autoComplete="new-password"
        spellCheck={false}
        value={value}
        disabled={disabled}
        placeholder={saved ? t('models.library.keyReplacementPlaceholder') : placeholder}
        aria-invalid={invalid}
        autoFocus={mode === 'editing' || autoFocus === true}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || !settles) return;
          event.preventDefault();
          leave('returned');
        }}
        onChange={(event) => {
          setRevealedValue(undefined);
          onKeyDraftChange(event.target.value);
        }}
      />
      {canReveal && (
        <button
          type="button"
          className="dsh-key-toggle"
          aria-label={t(revealed ? 'models.hideKey' : 'models.showKey')}
          aria-pressed={revealed}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setRevealedValue(revealed ? undefined : value)}
        >
          {revealed ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
        </button>
      )}
    </div>
  );
}
