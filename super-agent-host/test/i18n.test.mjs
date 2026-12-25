import test from 'node:test';
import assert from 'node:assert/strict';
import { listenHumanApi } from '../src/human-api/http.mjs';
import { createHumanService } from '../src/human-api/service.mjs';
import { TenantEvents } from '../src/human-api/tenant-events.mjs';
import { parseAcceptLanguage, setDefaultLocale, tHost } from '../src/i18n/index.mjs';
import { providerDirectory } from '../src/model/provider-catalog.mjs';

const CJK_RE = /[\u4e00-\u9fff]/;

test('parseAcceptLanguage resolves zh/en priorities cleanly', () => {
  assert.equal(parseAcceptLanguage('en-US,en;q=0.9,zh-CN;q=0.8'), 'en-US');
  assert.equal(parseAcceptLanguage('zh-Hans-CN,zh;q=0.9,en;q=0.8'), 'zh-CN');
  assert.equal(parseAcceptLanguage('fr-FR,en;q=0.7'), 'en-US');
  assert.equal(parseAcceptLanguage(''), null);
  assert.equal(parseAcceptLanguage(undefined), null);
});

test('providerDirectory localizes names, notes, and unavailable reasons per locale', () => {
  const zh = providerDirectory(['anthropic', 'google'], true, 'zh-CN');
  const en = providerDirectory(['anthropic', 'google'], true, 'en-US');

  const zhCompat = zh.find((p) => p.id === 'compatible');
  const enCompat = en.find((p) => p.id === 'compatible');
  assert.match(zhCompat.name, CJK_RE);
  assert.doesNotMatch(enCompat.name, CJK_RE);

  const zhAzure = zh.find((p) => p.id === 'azure');
  const enAzure = en.find((p) => p.id === 'azure');
  assert.match(zhAzure.routes[0].note, CJK_RE);
  assert.doesNotMatch(enAzure.routes[0].note, CJK_RE);

  const zhCopilot = zh.find((p) => p.id === 'github-copilot');
  const enCopilot = en.find((p) => p.id === 'github-copilot');
  assert.match(zhCopilot.unavailable, CJK_RE);
  assert.doesNotMatch(enCopilot.unavailable, CJK_RE);
});

test('listenHumanApi allows Accept-Language CORS header and localizes responses & errors', async () => {
  setDefaultLocale('zh-CN');
  const store = {
    listProvisionings: () => [{ status: 'ready', allocation: { tenantId: 't1' } }],
    listModelAssignments: () => [],
    listModelProfiles: () => [],
  };
  const events = new TenantEvents();
  const api = createHumanService({
    store,
    office: { readCompany: async () => ({ name: 'Demo', overview: '', revision: 1 }) },
    events,
    vault: { available: () => false },
    scheduler: { wake: () => {} },
  });
  const endpoint = await listenHumanApi({ api, events, allowedOrigins: ['http://localhost:5173'] });

  try {
    // 1) CORS preflight must include Accept-Language
    const preflight = await fetch(`${endpoint.apiUrl}/system/bootstrap-status`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /Accept-Language/i);

    // 2) Localized bootstrap-status provider catalog (en-US)
    const bootEnRes = await fetch(`${endpoint.apiUrl}/system/bootstrap-status`, {
      headers: {
        'x-aotui-local-token': endpoint.token,
        'accept-language': 'en-US',
      },
    });
    assert.equal(bootEnRes.status, 200);
    const bootEn = await bootEnRes.json();
    const enCompat = bootEn.modelProviders.find((p) => p.id === 'compatible');
    assert.doesNotMatch(enCompat.name, CJK_RE);

    // 3) Localized bootstrap-status provider catalog (zh-CN)
    const bootZhRes = await fetch(`${endpoint.apiUrl}/system/bootstrap-status`, {
      headers: {
        'x-aotui-local-token': endpoint.token,
        'accept-language': 'zh-CN',
      },
    });
    assert.equal(bootZhRes.status, 200);
    const bootZh = await bootZhRes.json();
    const zhCompat = bootZh.modelProviders.find((p) => p.id === 'compatible');
    assert.match(zhCompat.name, CJK_RE);

    // 4) Localized error payload with messageKey (en-US vs zh-CN)
    const errEnRes = await fetch(`${endpoint.apiUrl}/tenants/t1/feishu`, {
      headers: {
        'x-aotui-local-token': endpoint.token,
        'accept-language': 'en-US',
      },
    });
    assert.equal(errEnRes.status, 503);
    const errEn = await errEnRes.json();
    assert.equal(errEn.error.messageKey, 'service.imSettingsUnavailable');
    assert.doesNotMatch(errEn.error.message, CJK_RE);

    const errZhRes = await fetch(`${endpoint.apiUrl}/tenants/t1/feishu`, {
      headers: {
        'x-aotui-local-token': endpoint.token,
        'accept-language': 'zh-CN',
      },
    });
    assert.equal(errZhRes.status, 503);
    const errZh = await errZhRes.json();
    assert.equal(errZh.error.messageKey, 'service.imSettingsUnavailable');
    assert.equal(errZh.error.message, tHost('service.imSettingsUnavailable', undefined, 'zh-CN'));
  } finally {
    setDefaultLocale('zh-CN');
    await endpoint.close();
  }
});
