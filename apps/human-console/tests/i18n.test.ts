import { afterEach, describe, expect, it } from 'vitest';
import {
  SUPPORTED_LOCALES,
  DEFAULT_LOCALE,
  normalizeLocale,
  resolveLocalePreference,
} from '../src/shared/i18n/locales';
import { setMainLocale, tMain } from '../src/shared/i18n/main-translator';
import {
  applyAppLocale,
  ensureLocaleLoaded,
  getActiveLocale,
  tNs,
} from '../src/renderer/i18n';
import { formatApiError } from '../src/renderer/i18n/errors';
import {
  BLOCKING_REASON_MAP,
  DELIVERY_STAGE_MAP,
  describeBlockingReason,
  describeHostStatus,
} from '../src/renderer/contracts/status-mapping';
import { CAT_BREEDS, CAT_EYES } from '../src/renderer/components/pixel-cat/catalog';
import { wardrobe } from '../src/renderer/contracts/wardrobe';
import { formatCatActivityLabel } from '../src/renderer/contracts/cat-avatar';

const CJK_RE = /[\u4e00-\u9fff]/;

afterEach(async () => {
  await applyAppLocale('zh-CN');
  setMainLocale('zh-CN');
});

describe('i18n locale resolution & switching', () => {
  it('normalizes tags and resolves system preference', () => {
    expect(SUPPORTED_LOCALES.map((l) => l.code)).toEqual(['zh-CN', 'en-US']);
    expect(DEFAULT_LOCALE).toBe('zh-CN');
    expect(normalizeLocale('zh-Hans-CN')).toBe('zh-CN');
    expect(normalizeLocale('en-GB')).toBe('en-US');
    expect(normalizeLocale('fr-FR')).toBe('zh-CN');
    expect(resolveLocalePreference('system', 'fr-FR')).toBe('en-US');
    expect(resolveLocalePreference('system', 'zh-TW')).toBe('zh-CN');
    expect(resolveLocalePreference('system', 'en-US')).toBe('en-US');
    expect(resolveLocalePreference('en-US', 'zh-CN')).toBe('en-US');
    expect(resolveLocalePreference('zh-CN', 'en-US')).toBe('zh-CN');
  });

  it('lazy-loads en-US and hot-switches dynamic getters without CJK leakage', async () => {
    expect(getActiveLocale()).toBe('zh-CN');
    expect(describeHostStatus({ primary: 'Resident', substate: 'Running' }).overviewLabel).toBe('正在运行');
    expect(formatCatActivityLabel('working')).toBe('工作中');

    await ensureLocaleLoaded('en-US');
    await applyAppLocale('en-US');
    expect(getActiveLocale()).toBe('en-US');

    expect(Object.keys(BLOCKING_REASON_MAP)).toHaveLength(12);
    expect(Object.keys(DELIVERY_STAGE_MAP)).toHaveLength(8);
    expect(describeHostStatus({ primary: 'Resident', substate: 'Running' }).overviewLabel).toBe('Running');
    expect(formatCatActivityLabel('working')).toBe('Working');

    for (const reason of Object.values(BLOCKING_REASON_MAP)) {
      expect(reason.overviewLabel).not.toMatch(CJK_RE);
      expect(reason.chiefBarLabel).not.toMatch(CJK_RE);
      expect(reason.inspectorDetail).not.toMatch(CJK_RE);
    }
    for (const breed of CAT_BREEDS) {
      expect(breed.name).not.toMatch(CJK_RE);
      expect(breed.tag).not.toMatch(CJK_RE);
    }
    for (const eye of CAT_EYES) {
      expect(eye.name).not.toMatch(CJK_RE);
    }
    for (const garment of [...wardrobe.male, ...wardrobe.female]) {
      expect(garment.name).not.toMatch(CJK_RE);
      expect(garment.style).not.toMatch(CJK_RE);
    }
  });

  it.each(SUPPORTED_LOCALES.map(locale => locale.code))('keeps status badges short and explanations separate in %s', async locale => {
    await applyAppLocale(locale);
    const queued = describeBlockingReason('waiting_permit');
    expect(queued.overviewLabel).toBe(locale === 'en-US' ? 'Queued' : '排队中');
    expect(describeHostStatus({ primary: 'Resident', substate: 'WaitingPermit' }).overviewLabel)
      .toBe(queued.overviewLabel);
    const invalid = describeBlockingReason('provider_retrying', 'E_MODEL_RESPONSE_INVALID:invalid_tool_arguments');
    expect(invalid.inspectorDetail).toContain('JSON');
    const badges = [
      ...Object.values(BLOCKING_REASON_MAP),
      ...Object.values(DELIVERY_STAGE_MAP),
      invalid,
      describeBlockingReason('provider_auth_or_config_error', 'PROVIDER_HTTP_401'),
      describeBlockingReason('provider_auth_or_config_error', 'PROVIDER_HTTP_503_RETRIES_EXHAUSTED'),
      describeBlockingReason('provider_auth_or_config_error', 'PROVIDER_HTTP_429_RETRIES_EXHAUSTED'),
      describeBlockingReason('recovery_blocked', 'E_WIRE_UNVERIFIED'),
      describeBlockingReason('context_blocked', 'E_SUMMARY_NOT_SMALLER'),
    ];
    for (const { overviewLabel } of badges) {
      expect(overviewLabel.length).toBeGreaterThan(0);
      expect(overviewLabel.length).toBeLessThanOrEqual(locale === 'en-US' ? 18 : 6);
    }
  });

  it('translates Electron Main messages and API errors per locale', async () => {
    setMainLocale('en-US');
    expect(tMain('bootstrap.descriptorMissingFields')).not.toMatch(CJK_RE);
    setMainLocale('zh-CN');
    expect(tMain('bootstrap.descriptorMissingFields')).toMatch(CJK_RE);

    await applyAppLocale('en-US');
    expect(formatApiError({ code: 'NOT_FOUND', message: '' })).toBe(
      tNs('errors', 'codes.NOT_FOUND'),
    );
    expect(formatApiError({ code: 'NOT_FOUND', message: 'Custom server message' })).toBe(
      'Custom server message',
    );
    expect(
      formatApiError({
        code: 'INTERNAL_ERROR',
        message: '请求失败（HTTP 502）',
        messageKey: 'client.httpFailed',
        messageParams: { status: 502 },
      }),
    ).toBe('Request failed (HTTP 502)');
  });
});
