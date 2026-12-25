import { getActiveLocale } from './index';
import type { SupportedLocale } from '../../shared/i18n/locales';

const dateTimeCache = new Map<string, Intl.DateTimeFormat>();
const numberCache = new Map<string, Intl.NumberFormat>();
const collatorCache = new Map<string, Intl.Collator>();
const listCache = new Map<string, Intl.ListFormat>();

function getDateTimeFormatter(
  locale: SupportedLocale,
  cacheKey: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${locale}:${cacheKey}`;
  let formatter = dateTimeCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    dateTimeCache.set(key, formatter);
  }
  return formatter;
}

function getNumberFormatter(
  locale: SupportedLocale,
  cacheKey: string,
  options?: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  const key = `${locale}:${cacheKey}`;
  let formatter = numberCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options);
    numberCache.set(key, formatter);
  }
  return formatter;
}

function getCollator(locale: SupportedLocale): Intl.Collator {
  let collator = collatorCache.get(locale);
  if (!collator) {
    collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
    collatorCache.set(locale, collator);
  }
  return collator;
}

function getListFormatter(
  locale: SupportedLocale,
  style: Intl.ListFormatStyle = 'short',
  type: Intl.ListFormatType = 'conjunction',
): Intl.ListFormat {
  const key = `${locale}:${type}:${style}`;
  let formatter = listCache.get(key);
  if (!formatter) {
    formatter = new Intl.ListFormat(locale, { style, type });
    listCache.set(key, formatter);
  }
  return formatter;
}

export function formatShortDateTime(
  iso: string | null | undefined,
  locale: SupportedLocale = getActiveLocale(),
): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return getDateTimeFormatter(locale, 'short-dt', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatFullDateTime(
  iso: string | null | undefined,
  locale: SupportedLocale = getActiveLocale(),
): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return getDateTimeFormatter(locale, 'full-dt', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatLocalTime(
  value: string | number | Date | null | undefined,
  locale: SupportedLocale = getActiveLocale(),
): string {
  if (value === null || value === undefined || value === '') return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return getDateTimeFormatter(locale, 'time', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatNumber(
  value: number,
  locale: SupportedLocale = getActiveLocale(),
  options?: Intl.NumberFormatOptions,
): string {
  const cacheKey = options ? JSON.stringify(options) : 'default';
  return getNumberFormatter(locale, cacheKey, options).format(value);
}

export function compareLocaleText(
  a: string,
  b: string,
  locale: SupportedLocale = getActiveLocale(),
): number {
  return getCollator(locale).compare(a, b);
}

export function formatList(
  items: readonly string[],
  locale: SupportedLocale = getActiveLocale(),
  style: Intl.ListFormatStyle = 'short',
  type: Intl.ListFormatType = 'conjunction',
): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0];
  return getListFormatter(locale, style, type).format(items);
}
