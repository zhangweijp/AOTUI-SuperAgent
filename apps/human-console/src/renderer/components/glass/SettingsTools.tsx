import { Settings } from 'lucide-react';
import type { ThemePreference } from '../../../shared/bridge';
import { useTranslation } from '../../i18n/react';
import { AppearanceButton } from './AppearanceButton';
import { LanguageButton } from './LanguageButton';

interface SettingsToolsProps {
  onSettings: () => void;
  theme: ThemePreference;
  onChangeTheme: (theme: ThemePreference) => void;
}

export function SettingsTools({
  onSettings, theme, onChangeTheme,
}: SettingsToolsProps) {
  const { t } = useTranslation('nav');
  return (
    <div className="settings-tools titlebar-no-drag">
      <button type="button" className="settings-button" onClick={onSettings}
        aria-label={t('sidebar.settingsButton')} title={t('sidebar.settingsButton')}>
        <Settings size={18} strokeWidth={1.7} aria-hidden />
      </button>
      <LanguageButton />
      <AppearanceButton value={theme} onChange={onChangeTheme} />
    </div>
  );
}
