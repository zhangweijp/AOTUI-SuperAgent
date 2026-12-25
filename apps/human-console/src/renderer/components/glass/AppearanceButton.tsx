import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Moon, Sun, SunMoon } from 'lucide-react';
import type { ThemePreference } from '../../../shared/bridge';
import { useTranslation } from '../../i18n/react';

const modes = {
  light: { key: 'theme.lightMode', icon: Moon, next: 'dark' },
  dark: { key: 'theme.darkMode', icon: Sun, next: 'system' },
  system: { key: 'theme.system', icon: SunMoon, next: 'light' },
} as const;

export function AppearanceButton({ value, onChange }: {
  value: ThemePreference;
  onChange: (mode: ThemePreference) => void;
}) {
  const { t } = useTranslation('common');
  const { key, icon: Icon, next } = modes[value] ?? modes.system;
  const [notice, setNotice] = useState<ThemePreference | null>(null);
  const description = t('theme.toggleDescription', {
    current: t(key),
    next: t(modes[next].key),
  });

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 1400);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return (
    <>
      <button type="button" className="appearance-button" title={description}
        aria-label={t('theme.label')} aria-description={description} data-mode={value}
        onClick={() => {
          onChange(next);
          setNotice(next);
        }}>
        <Icon size={18} strokeWidth={1.7} aria-hidden />
      </button>
      {notice && notice === value && createPortal(
        <div key={notice} className="appearance-toast" role="status">
          {t('theme.switched', { label: t(modes[notice].key) })}
        </div>,
        document.body,
      )}
    </>
  );
}
