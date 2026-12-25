import { useState } from 'react';
import { Check, Globe } from 'lucide-react';
import { SUPPORTED_LOCALES, type LocalePreference } from '../../../shared/i18n/locales';
import { useUiStore } from '../../stores/ui-preferences';
import { useTranslation } from '../../i18n/react';
import { GlassPopover } from './GlassPopover';

export function LanguageButton() {
  const { t } = useTranslation('common');
  const localePreference = useUiStore((s) => s.localePreference);
  const setLocalePreference = useUiStore((s) => s.setLocalePreference);
  const [open, setOpen] = useState(false);

  const options: Array<{ value: LocalePreference; label: string }> = [
    { value: 'system', label: t('language.system') },
    ...SUPPORTED_LOCALES.map((entry) => ({ value: entry.code, label: entry.nativeName })),
  ];

  return (
    <GlassPopover
      open={open}
      onClose={() => setOpen(false)}
      placement="auto"
      portal
      widthClassName="w-[168px]"
      trigger={
        <button
          type="button"
          className="appearance-button"
          onClick={() => setOpen((prev) => !prev)}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={t('language.select')}
          title={t('language.select')}
        >
          <Globe size={18} strokeWidth={1.7} aria-hidden />
        </button>
      }
    >
      <div role="menu" aria-label={t('language.select')} className="flex flex-col gap-0.5 p-1">
        {options.map((option) => {
          const active = localePreference === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              aria-checked={active}
              onClick={() => {
                setLocalePreference(option.value);
                setOpen(false);
              }}
              className="flex items-center justify-between gap-2 rounded-[var(--radius-row)] px-2.5 py-1.5 text-left text-[12.5px] font-medium cursor-pointer transition-colors hover:bg-[var(--sidebar-item-hover)]"
              style={{ color: active ? 'var(--text-heading)' : 'var(--text-primary)' }}
            >
              <span>{option.label}</span>
              {active && <Check size={14} aria-hidden />}
            </button>
          );
        })}
      </div>
    </GlassPopover>
  );
}
