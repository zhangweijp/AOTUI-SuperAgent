import { AsyncLocalStorage } from 'node:async_hooks';
import zhCN from './locales/zh-CN.json' with { type: 'json' };
import enUS from './locales/en-US.json' with { type: 'json' };

const catalogs = {
  'zh-CN': zhCN,
  'en-US': enUS,
};

const localeStore = new AsyncLocalStorage();
let lastKnownLocale = 'zh-CN';

export function normalizeHostLocale(raw) {
  if (!raw || typeof raw !== 'string') return 'zh-CN';
  const lower = raw.trim().toLowerCase();
  if (lower.startsWith('zh')) return 'zh-CN';
  if (lower.startsWith('en')) return 'en-US';
  return 'zh-CN';
}

export function parseAcceptLanguage(header) {
  if (!header || typeof header !== 'string') return null;
  const parts = header
    .split(',')
    .map((entry) => {
      const [tagPart, ...rest] = entry.trim().split(';');
      const qParam = rest.find((p) => p.trim().startsWith('q='));
      const q = qParam ? Number.parseFloat(qParam.trim().slice(2)) : 1;
      return { tag: (tagPart ?? '').trim().toLowerCase(), q: Number.isFinite(q) ? q : 0 };
    })
    .filter((item) => item.tag.length > 0 && item.q > 0)
    .sort((a, b) => b.q - a.q);

  for (const item of parts) {
    if (item.tag.startsWith('zh')) return 'zh-CN';
    if (item.tag.startsWith('en')) return 'en-US';
  }
  return null;
}

export function setDefaultLocale(locale) {
  lastKnownLocale = normalizeHostLocale(locale);
}

export function getCurrentLocale() {
  return localeStore.getStore() ?? lastKnownLocale;
}

export function runWithLocale(locale, fn) {
  const resolved = locale ? normalizeHostLocale(locale) : getCurrentLocale();
  return localeStore.run(resolved, fn);
}

function lookup(dict, key) {
  let cur = dict;
  for (const seg of key.split('.')) {
    if (!cur || typeof cur !== 'object' || !(seg in cur)) return undefined;
    cur = cur[seg];
  }
  return typeof cur === 'string' ? cur : undefined;
}

export function tHost(key, params, locale) {
  const active = locale ? normalizeHostLocale(locale) : getCurrentLocale();
  const template = lookup(catalogs[active], key) ?? lookup(catalogs['zh-CN'], key) ?? key;
  if (!params) return template;
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, name) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : '',
  );
}

export function localizedApiError(code, messageKey, messageParams, extra) {
  const err = new Error(tHost(messageKey, messageParams));
  err.code = code;
  err.messageKey = messageKey;
  if (messageParams) err.messageParams = messageParams;
  if (extra) Object.assign(err, extra);
  return err;
}
