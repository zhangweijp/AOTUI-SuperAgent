import zhCN from './main-messages/zh-CN.json';
import enUS from './main-messages/en-US.json';
import { DEFAULT_LOCALE, type SupportedLocale } from './locales';

type LeafKeys<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends Record<string, unknown>
    ? LeafKeys<T[K], `${Prefix}${K}.`>
    : `${Prefix}${K}`;
}[keyof T & string];

export type MainMessageKey = LeafKeys<typeof zhCN>;

const CATALOGS: Record<SupportedLocale, Record<string, unknown>> = {
  'zh-CN': zhCN,
  'en-US': enUS,
};

let currentMainLocale: SupportedLocale = DEFAULT_LOCALE;

export function setMainLocale(locale: SupportedLocale): void {
  currentMainLocale = locale;
}

export function getMainLocale(): SupportedLocale {
  return currentMainLocale;
}

function lookupPath(root: Record<string, unknown>, key: string): string | null {
  const parts = key.split('.');
  let node: unknown = root;
  for (const part of parts) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : null;
}

function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined || value === null ? match : String(value);
  });
}

export function tMain(
  key: MainMessageKey,
  params?: Record<string, string | number>,
  locale: SupportedLocale = currentMainLocale,
): string {
  const template =
    lookupPath(CATALOGS[locale] ?? CATALOGS[DEFAULT_LOCALE], key) ??
    lookupPath(CATALOGS[DEFAULT_LOCALE], key) ??
    key;
  return interpolate(template, params);
}
