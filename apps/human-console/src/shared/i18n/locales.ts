export const SUPPORTED_LOCALES = [
  { code: 'zh-CN', nativeName: '简体中文', dir: 'ltr' },
  { code: 'en-US', nativeName: 'English', dir: 'ltr' },
] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number]['code'];
export type LocalePreference = 'system' | SupportedLocale;

export const DEFAULT_LOCALE: SupportedLocale = 'zh-CN';
const DEFAULT_FALLBACK_WHEN_SYSTEM_KNOWN: SupportedLocale = 'en-US';

const LOCALE_CODE_MAP = new Map<string, SupportedLocale>(
  SUPPORTED_LOCALES.map((entry) => [entry.code.toLowerCase(), entry.code]),
);

const PREFIX_MAP = new Map<string, SupportedLocale>([
  ['zh', 'zh-CN'],
  ['en', 'en-US'],
]);

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === 'string' && SUPPORTED_LOCALES.some((entry) => entry.code === value);
}

export function isLocalePreference(value: unknown): value is LocalePreference {
  return value === 'system' || isSupportedLocale(value);
}

function matchSingleLocale(raw: string): SupportedLocale | null {
  const cleaned = raw.trim().replaceAll('_', '-').toLowerCase();
  if (!cleaned || cleaned === 'c' || cleaned === 'posix') return null;
  const tag = cleaned.split('.')[0].split('@')[0];
  if (!tag) return null;
  const exact = LOCALE_CODE_MAP.get(tag);
  if (exact) return exact;
  const primary = tag.split('-')[0];
  return PREFIX_MAP.get(primary) ?? null;
}

export function normalizeLocale(
  input?: string | readonly string[] | null,
  fallback: SupportedLocale = DEFAULT_LOCALE,
): SupportedLocale {
  if (!input) return fallback;
  const candidates = typeof input === 'string' ? [input] : input;
  let sawKnownTag = false;
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue;
    const trimmed = candidate.trim().replaceAll('_', '-').toLowerCase();
    if (trimmed === 'c' || trimmed === 'posix') continue;
    sawKnownTag = true;
    const matched = matchSingleLocale(candidate);
    if (matched) return matched;
  }
  return sawKnownTag ? fallback : DEFAULT_LOCALE;
}

export function resolveLocalePreference(
  preference: LocalePreference,
  systemLocales?: string | readonly string[] | null,
): SupportedLocale {
  if (isSupportedLocale(preference)) return preference;
  return normalizeLocale(systemLocales, DEFAULT_FALLBACK_WHEN_SYSTEM_KNOWN);
}

export function getLocaleDirection(locale: SupportedLocale): 'ltr' | 'rtl' {
  return SUPPORTED_LOCALES.find((entry) => entry.code === locale)?.dir ?? 'ltr';
}
