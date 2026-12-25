import { AsyncLocalStorage } from 'node:async_hooks';
import { OFFICE_ZH_MESSAGES, type OfficeMessageKey } from './locales/zh-CN.js';
import { OFFICE_EN_MESSAGES } from './locales/en-US.js';

export type OfficeLocale = 'zh-CN' | 'en-US';
export type OfficeParams = Record<string, string | number>;

const localeStorage = new AsyncLocalStorage<OfficeLocale>();
let defaultLocale: OfficeLocale = 'zh-CN';

const catalogs: Record<OfficeLocale, Record<OfficeMessageKey, string>> = {
  'zh-CN': OFFICE_ZH_MESSAGES,
  'en-US': OFFICE_EN_MESSAGES,
};

export function normalizeOfficeLocale(raw?: string | null): OfficeLocale {
  return raw && raw.toLowerCase().startsWith('en') ? 'en-US' : 'zh-CN';
}

export function setDefaultOfficeLocale(locale: OfficeLocale): void {
  defaultLocale = normalizeOfficeLocale(locale);
}

export function getOfficeLocale(): OfficeLocale {
  return localeStorage.getStore() ?? defaultLocale;
}

export function runWithOfficeLocale<T>(locale: OfficeLocale | string | undefined, fn: () => T): T {
  const resolved = locale ? normalizeOfficeLocale(locale) : getOfficeLocale();
  return localeStorage.run(resolved, fn);
}

export function tOffice(key: OfficeMessageKey, params?: OfficeParams, locale?: OfficeLocale): string {
  const active = locale ? normalizeOfficeLocale(locale) : getOfficeLocale();
  const template = catalogs[active][key] ?? catalogs['zh-CN'][key] ?? key;
  if (!params) return template;
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : '',
  );
}

export type { OfficeMessageKey };
