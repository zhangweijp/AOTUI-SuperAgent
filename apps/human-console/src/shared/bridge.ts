import type { LocalePreference, SupportedLocale } from './i18n/locales';

export type { LocalePreference, SupportedLocale };
export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';
export type GlassCapability =
  | 'native-liquid-glass'
  | 'vibrancy-fallback'
  | 'web-refraction-only';

export interface SystemAppearanceState {
  resolvedTheme: ResolvedTheme;
  reducedTransparency: boolean;
}

export interface ConsoleRuntimeConfig {
  /** 非敏感回环 API 根地址，如 http://127.0.0.1:43120/api/v1；未连接时为 null。绝不含 token */
  apiUrl: string | null;
  /** 仅当显式启用 AOTUI_FIXTURE_MODE=1 时为 true */
  fixtureMode: boolean;
  platform: string;
  glassCapability: GlassCapability;
  resolvedTheme: ResolvedTheme;
  reducedTransparency: boolean;
  localePreference?: LocalePreference;
  resolvedLocale?: SupportedLocale;
  systemLocale?: string;
  descriptorError?: string | null;
  legacyProfilePreserved?: boolean;
}

export interface HumanConsoleBridge {
  getRuntimeConfig(): Promise<ConsoleRuntimeConfig>;
  setThemePreference(theme: ThemePreference): Promise<ResolvedTheme>;
  setLocalePreference(locale: LocalePreference): Promise<SupportedLocale>;
  onSystemAppearanceChange(cb: (state: SystemAppearanceState) => void): () => void;
  openExternal(url: string): Promise<boolean>;
  windowControl(action: 'minimize' | 'maximize' | 'close'): Promise<void>;
}

export const IPC_CHANNELS = {
  GET_RUNTIME_CONFIG: 'human-console:get-runtime-config',
  SET_THEME_PREFERENCE: 'human-console:set-theme-preference',
  SET_LOCALE_PREFERENCE: 'human-console:set-locale-preference',
  APPEARANCE_CHANGED: 'human-console:appearance-changed',
  OPEN_EXTERNAL: 'human-console:open-external',
  WINDOW_CONTROL: 'human-console:window-control',
} as const;
