import { existsInLocale, getActiveLocale, tNs, type I18nParams } from './index';
import type { ApiErrorDetail } from '../contracts/api';
import { ApiClientError } from '../services/local-api-client';

function isErrorDetail(value: unknown): value is ApiErrorDetail {
  return Boolean(
    value &&
      typeof value === 'object' &&
      'code' in value &&
      typeof (value as ApiErrorDetail).code === 'string' &&
      'message' in value &&
      typeof (value as ApiErrorDetail).message === 'string',
  );
}

export function formatApiError(
  error: unknown,
  fallbackKey?: string,
  fallbackParams?: I18nParams,
): string {
  const locale = getActiveLocale();
  if (error instanceof ApiClientError || isErrorDetail(error)) {
    const key = error.messageKey;
    if (key) {
      if (existsInLocale('errors', key, locale) || existsInLocale('errors', key, 'zh-CN')) {
        return tNs('errors', key, error.messageParams, locale);
      }
      if (existsInLocale('errors', `server.${key}`, locale) || existsInLocale('errors', `server.${key}`, 'zh-CN')) {
        return tNs('errors', `server.${key}`, error.messageParams, locale);
      }
    }
    if (error.message?.trim()) {
      return error.message;
    }
    const codeKey = `codes.${error.code}`;
    if (existsInLocale('errors', codeKey, locale) || existsInLocale('errors', codeKey, 'zh-CN')) {
      return tNs('errors', codeKey, undefined, locale);
    }
  }
  if (fallbackKey) {
    return tNs('errors', fallbackKey, fallbackParams, locale);
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return tNs('errors', 'codes.INTERNAL_ERROR', undefined, locale);
}
