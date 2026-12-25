import type { ReactNode } from 'react';
import { GlassButton } from '../../../components/glass';

export interface EditorFooterProps {
  busy: boolean;
  submitDisabled: boolean;
  submitLabel: string;
  submitBusyLabel: string;
  cancelLabel: string;
  onCancel: () => void;
  onSubmit: () => void;
  sticky?: boolean;
  children?: ReactNode;
}

/**
 * Sticky bottom action row for provider editing cards (ported from DeepSeek Harness).
 */
export function EditorFooter({
  busy,
  submitDisabled,
  submitLabel,
  submitBusyLabel,
  cancelLabel,
  onCancel,
  onSubmit,
  sticky = true,
  children,
}: EditorFooterProps) {
  return (
    <div className={`dsh-editor-footer ${sticky ? 'dsh-editor-footer-sticky' : ''}`}>
      <div className="dsh-editor-notes">{children}</div>
      <div className="dsh-editor-actions">
        <GlassButton type="button" variant="subtle" disabled={busy} onClick={onCancel}>
          {cancelLabel}
        </GlassButton>
        <GlassButton type="button" variant="prominent" disabled={submitDisabled} onClick={onSubmit}>
          {busy ? submitBusyLabel : submitLabel}
        </GlassButton>
      </div>
    </div>
  );
}
