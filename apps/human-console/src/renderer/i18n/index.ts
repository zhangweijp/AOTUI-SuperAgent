import common from './locales/zh-CN/common.json';
import nav from './locales/zh-CN/nav.json';
import launcher from './locales/zh-CN/launcher.json';
import chief from './locales/zh-CN/chief.json';
import tasks from './locales/zh-CN/tasks.json';
import conversations from './locales/zh-CN/conversations.json';
import organization from './locales/zh-CN/organization.json';
import governance from './locales/zh-CN/governance.json';
import settings from './locales/zh-CN/settings.json';
import status from './locales/zh-CN/status.json';
import wardrobe from './locales/zh-CN/wardrobe.json';
import errors from './locales/zh-CN/errors.json';
import {
  DEFAULT_LOCALE,
  getLocaleDirection,
  normalizeLocale,
  type SupportedLocale,
} from '../../shared/i18n/locales';
import type { I18nNamespace, I18nParams, NamespaceKey } from './types';

export const I18N_NAMESPACES = [
  'common',
  'nav',
  'launcher',
  'chief',
  'tasks',
  'conversations',
  'organization',
  'governance',
  'settings',
  'status',
  'wardrobe',
  'errors',
] as const satisfies readonly I18nNamespace[];

type Dict = Record<string, unknown>;
type LocaleBundle = Partial<Record<I18nNamespace, Dict>>;

const zhCNBundle: Record<I18nNamespace, Dict> = {
  common,
  nav,
  launcher,
  chief,
  tasks,
  conversations,
  organization,
  governance,
  settings,
  status,
  wardrobe,
  errors,
};

const resourceStore: Partial<Record<SupportedLocale, LocaleBundle>> = {
  'zh-CN': zhCNBundle,
};

const loadedLocales = new Set<SupportedLocale>(['zh-CN']);
const inFlightLoads = new Map<SupportedLocale, Promise<void>>();
const pluralRulesCache = new Map<SupportedLocale, Intl.PluralRules>();
const listeners = new Set<() => void>();

// Vite lazy-splits every non-base locale JSON chunk out of the initial renderer bundle.
const lazyLocaleModules = import.meta.glob([
  './locales/*/*.json',
  '!./locales/zh-CN/*.json',
]) as Record<string, () => Promise<{ default?: Dict } & Dict>>;

let activeLocale: SupportedLocale = DEFAULT_LOCALE;
let snapshotVersion = 0;

function notify(): void {
  snapshotVersion += 1;
  for (const listener of listeners) {
    listener();
  }
}

function getPluralRules(locale: SupportedLocale): Intl.PluralRules {
  let rules = pluralRulesCache.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRulesCache.set(locale, rules);
  }
  return rules;
}

function lookupRaw(dict: Dict | undefined, key: string): string | null {
  if (!dict) return null;
  const parts = key.split('.');
  let node: unknown = dict;
  for (const part of parts) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
    node = (node as Dict)[part];
  }
  return typeof node === 'string' ? node : null;
}

function resolveFromDict(
  dict: Dict | undefined,
  key: string,
  locale: SupportedLocale,
  params?: I18nParams,
): string | null {
  if (!dict) return null;
  const count = params?.count;
  if (typeof count === 'number' && Number.isFinite(count)) {
    if (count === 0) {
      const zero = lookupRaw(dict, `${key}_zero`);
      if (zero !== null) return zero;
    }
    const category = getPluralRules(locale).select(count);
    const plural = lookupRaw(dict, `${key}_${category}`);
    if (plural !== null) return plural;
    const other = lookupRaw(dict, `${key}_other`);
    if (other !== null) return other;
  }
  return lookupRaw(dict, key);
}

function interpolate(template: string, params?: I18nParams): string {
  if (!params) return template;
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, name: string) => {
    const value = params[name];
    if (value === undefined || value === null) return match;
    return String(value);
  });
}

export async function ensureLocaleLoaded(locale: SupportedLocale): Promise<void> {
  if (loadedLocales.has(locale)) return;
  const existing = inFlightLoads.get(locale);
  if (existing) return existing;

  const prefix = `./locales/${locale}/`;
  const matching = Object.entries(lazyLocaleModules).filter(([path]) => path.startsWith(prefix));
  if (!matching.length) {
    loadedLocales.add(locale);
    return;
  }

  const task = (async () => {
    const bundle: LocaleBundle = { ...(resourceStore[locale] ?? {}) };
    await Promise.all(
      matching.map(async ([path, loader]) => {
        const ns = path.slice(prefix.length).replace(/\.json$/, '') as I18nNamespace;
        const mod = await loader();
        const data = mod.default && typeof mod.default === 'object' ? mod.default : mod;
        bundle[ns] = data;
      }),
    );
    resourceStore[locale] = bundle;
    loadedLocales.add(locale);
  })().finally(() => {
    inFlightLoads.delete(locale);
  });

  inFlightLoads.set(locale, task);
  return task;
}

export function getActiveLocale(): SupportedLocale {
  return activeLocale;
}

export function detectBrowserLocale(): SupportedLocale {
  const procEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  if (procEnv?.VITEST) {
    return DEFAULT_LOCALE;
  }
  if (typeof navigator === 'undefined') {
    return DEFAULT_LOCALE;
  }
  const langs = Array.isArray(navigator.languages) && navigator.languages.length > 0
    ? navigator.languages
    : navigator.language
      ? [navigator.language]
      : [];
  return normalizeLocale(langs, 'en-US');
}

export function syncDocumentLocale(locale: SupportedLocale): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = locale;
  document.documentElement.dir = getLocaleDirection(locale);
}

export async function applyAppLocale(locale: SupportedLocale): Promise<SupportedLocale> {
  const normalized = normalizeLocale(locale, DEFAULT_LOCALE);
  await ensureLocaleLoaded(normalized);
  const changed = activeLocale !== normalized;
  activeLocale = normalized;
  syncDocumentLocale(normalized);
  if (changed) notify();
  return normalized;
}

export function registerLocaleBundle(locale: SupportedLocale, ns: I18nNamespace, data: Dict): void {
  resourceStore[locale] = { ...(resourceStore[locale] ?? {}), [ns]: data };
  loadedLocales.add(locale);
  if (locale === activeLocale) notify();
}

export function existsInLocale(
  ns: I18nNamespace,
  key: string,
  locale: SupportedLocale = activeLocale,
): boolean {
  return lookupRaw(resourceStore[locale]?.[ns], key) !== null ||
    lookupRaw(resourceStore[locale]?.[ns], `${key}_other`) !== null;
}

export function tNs<NS extends I18nNamespace>(
  ns: NS,
  key: NamespaceKey<NS> | (string & {}),
  params?: I18nParams,
  locale: SupportedLocale = activeLocale,
): string {
  const raw =
    resolveFromDict(resourceStore[locale]?.[ns], key, locale, params) ??
    resolveFromDict(resourceStore[DEFAULT_LOCALE]?.[ns], key, DEFAULT_LOCALE, params) ??
    key;
  return interpolate(raw, params);
}

export function translate(
  qualifiedKey: string,
  params?: I18nParams,
  defaultNs: I18nNamespace = 'common',
  locale: SupportedLocale = activeLocale,
): string {
  const colonIdx = qualifiedKey.indexOf(':');
  if (colonIdx > 0) {
    const ns = qualifiedKey.slice(0, colonIdx) as I18nNamespace;
    const key = qualifiedKey.slice(colonIdx + 1);
    return tNs(ns, key, params, locale);
  }
  return tNs(defaultNs, qualifiedKey, params, locale);
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getLocaleSnapshot(): number {
  return snapshotVersion;
}

export const i18n = {
  get language() {
    return activeLocale;
  },
  get resolvedLanguage() {
    return activeLocale;
  },
  t: translate,
  tNs,
  exists: existsInLocale,
  changeLanguage: applyAppLocale,
  subscribe: subscribeLocale,
  getSnapshot: getLocaleSnapshot,
};

export type { I18nNamespace, I18nParams, NamespaceKey };
