import { describe, expect, it } from 'vitest';
import { apiKeyFailure } from '../src/renderer/features/onboarding/apiKey';
import {
  buildSuperAgentProvisioning,
  describeModelAllocation,
  firstWorkspace,
  newSuperAgent,
  draftModelId,
  providersFor,
  matchesProvider,
  settingsError,
  usableEndpoint,
} from '../src/renderer/features/onboarding/model-settings';
import { ApiClientError, LocalHumanApiClient } from '../src/renderer/services/local-api-client';
import { FixtureHumanApiClient } from '../src/renderer/services/fixture-client';

describe('model setup', () => {
  it('only adds supported native presets, preserving existing choices for old hosts', () => {
    const existing = ['deepseek', 'openai', 'openrouter', 'xai', 'compatible'];
    expect(providersFor().map(p => p.id)).toEqual(existing);
    expect(providersFor(['unknown']).map(p => p.id)).toEqual(existing);
    for (const [id, url] of [
      ['anthropic', 'https://api.anthropic.com/v1'],
      ['google', 'https://generativelanguage.googleapis.com/v1beta'],
    ]) {
      const enabled = providersFor([id]);
      expect(enabled).toHaveLength(existing.length + 1);
      expect(enabled.find(p => p.id === id)?.url).toBe(url);
    }
  });

  it('normalizes Gemini resource names and keeps compatible model paths intact', () => {
    expect(draftModelId('google', ' models/gemini-demo ')).toBe('gemini-demo');
    expect(draftModelId('google', 'gemini-demo')).toBe('gemini-demo');
    for (const id of ['models/', 'models/models/demo', '../model', 'model?key=x', 'models/%2F']) {
      expect(draftModelId('google', id)).toBe('');
    }
    expect(draftModelId('anthropic', 'claude-demo')).toBe('claude-demo');
    expect(draftModelId('compatible', ' models/demo ')).toBe('models/demo');
  });

  it('rejects common paste mistakes without rejecting base64 padding', () => {
    for (const value of ['  ', 'KEY=secret', '“密钥”', '"secret"', 'two words', 'a\nb']) {
      expect(apiKeyFailure(value)).toBeTruthy();
    }
    for (const value of ['', ' ABCD== ', 'sk-demo=']) expect(apiKeyFailure(value)).toBeUndefined();
  });

  it('requires an explicit, trusted-form root and permits loopback test servers', () => {
    for (const url of [...providersFor(['google', 'anthropic']).map(p => p.url).filter(Boolean), 'http://127.0.0.1:9/v1', 'http://[::1]/api']) {
      expect(usableEndpoint(url)).toBe(true);
    }
    for (const url of ['http://public.test','https://user@host','https://host#','https://host?key=a',
      'https://host/v1/models','https://host/v1/chat/completions','']) expect(usableEndpoint(url)).toBe(false);
  });

  it('posts only to the loopback discovery route and never renders raw provider errors', async () => {
    const input = { operationKey:'request', providerId:'deepseek', baseURL:'https://fixture.invalid', apiKey:'test-secret' };
    const signal = new AbortController().signal;
    const client = new LocalHumanApiClient('http://127.0.0.1:43120/api/v1', async (url, init) => {
      expect(url).toBe('http://127.0.0.1:43120/api/v1/system/model-profiles/discover');
      expect(init?.method).toBe('POST');
      expect(init?.signal).toBe(signal);
      expect(JSON.parse(String(init?.body))).toEqual(input);
      return Response.json({modelIds:['demo'],truncated:false});
    });
    expect((await client.discoverModels(input,{signal})).modelIds).toEqual(['demo']);
    for (const code of ['MODEL_LIST_AUTH','MODEL_LIST_UNSUPPORTED','MODEL_LIST_LIMIT','NOT_FOUND','INTERNAL_ERROR']) {
      expect(settingsError(new ApiClientError(422,{code,message:input.apiKey}),true)).not.toContain(input.apiKey);
    }
  });

  it('offers the routed Harness directory in preview and rejects unsupported routes', async () => {
    const fx = new FixtureHumanApiClient({emptyStart:true});
    const {modelProviders = []} = await fx.getBootstrapStatus();
    const selectable = modelProviders.filter(p => p.routes.length);
    expect(selectable).toHaveLength(40);
    expect(selectable.filter(p => matchesProvider(p,'Kimi')).map(p => p.id))
      .toEqual(['moonshotai-cn','moonshotai','kimi-coding']);
    expect(selectable.filter(p => matchesProvider(p,'Kimi 中国')).map(p => p.id)).toEqual(['moonshotai-cn']);
    expect(modelProviders.filter(p => !p.routes.length).every(p => p.unavailable)).toBe(true);
    const routes = selectable.flatMap(p => p.routes);
    expect(routes).toHaveLength(54);
    for (const route of routes) {
      const {models} = await fx.getCatalogModels(route.id);
      expect(models).toHaveLength(route.count);
    }
    const {models} = await fx.getCatalogModels('moonshotai-cn');
    expect(models.length).toBeGreaterThan(0);
    await expect(fx.getCatalogModels('openai-codex')).rejects.toMatchObject({code:'NOT_FOUND'});
    await expect(fx.getCatalogModels('constructor')).rejects.toMatchObject({code:'NOT_FOUND'});
    const deepseek = routes.find(r => r.id === 'deepseek-official')!;
    const input = {operationKey:'test',providerId:deepseek.id,baseURL:deepseek.url,apiKey:'test-secret'};
    const {modelIds} = await fx.discoverModels(input);
    expect(modelIds).toContain('deepseek-v4-pro');
    const {profile} = await fx.upsertModelProfile({...input,modelId:'deepseek-v4-pro'});
    expect(profile.reasoningLevels).toContain('max');
    expect(profile.defaultEffort).toBe('high');
    await expect(fx.discoverModels({...input,providerId:'azure'})).rejects.toMatchObject({code:'MODEL_LIST_UNSUPPORTED'});
  });

  it('fixture discovery writes nothing and a rename preserves the revision and hides the key', async () => {
    const fx = new FixtureHumanApiClient({emptyStart:true});
    const draft = { operationKey:'discover', providerId:'compatible', baseURL:'https://fixture.invalid', apiKey:'test-secret' };
    await fx.discoverModels(draft);
    expect((await fx.getBootstrapStatus()).modelProfiles).toEqual([]);
    const { profile } = await fx.upsertModelProfile({...draft,operationKey:'save',modelId:'demo'});
    const rename = {profileId:profile.profileId,providerId:draft.providerId,baseURL:draft.baseURL,
      modelId:profile.modelId,expectedRevision:1,expectedLabel:profile.label,label:'new',keepCredential:true as const,operationKey:'rename'};
    await expect(fx.upsertModelProfile({...rename,baseURL:'https://other.invalid'})).rejects.toMatchObject({code:'VALIDATION_ERROR'});
    expect((await fx.upsertModelProfile(rename)).profile.configurationRevision).toBe(1);
    expect(JSON.stringify(await fx.getBootstrapStatus())).not.toContain(draft.apiKey);
  });
});

describe('first workspace model choices', () => {
  it.each([
    ['', '', undefined],
    ['A', 'A', undefined],
    ['B', '', { chief: 'B', router: 'B' }],
    ['', 'C', { executor: 'C' }],
    ['B', 'C', { chief: 'B', router: 'B', executor: 'C' }],
  ] as const)('keeps A as the default with planning %s and execution %s', (plan, run, expected) => {
    const input = firstWorkspace('test', 'A', plan, run);
    expect(input.modelProfileId).toBe('A');
    expect(input.roleModelProfileIds).toEqual(expected);
  });
});

describe('new SuperAgent', () => {
  it.each(['execution only', 'same model', 'separate planning'])('binds the nickname and models for %s', async mode => {
    const fx = new FixtureHumanApiClient();
    const execution = (await fx.getBootstrapStatus()).modelProfiles[0].profileId;
    const planning = mode === 'execution only' ? '' : mode === 'same model' ? execution :
      (await fx.upsertModelProfile({
        operationKey: 'planning', providerId: 'fixture', modelId: 'planner',
        baseURL: 'http://127.0.0.1:1/v1', apiKey: 'synthetic-fixture-only',
      })).profile.profileId;
    const draft = newSuperAgent('create-test', '  星河  ', execution, planning);
    expect(draft.name).toBe('星河');
    expect(draft.employeeNames.chief).toBe('星河');
    expect(draft.modelProfileId).toBe(execution);
    expect(draft.roleModelProfileIds).toEqual(mode === 'separate planning' ? { chief: planning, router: planning } : undefined);
    const result = await fx.createCompany(draft);
    const org = await fx.getOrganization(result.tenantId!);
    expect(org.chief?.modelProfile?.profileId).toBe(planning || execution);
    expect(org.departments[0].router?.modelProfile?.profileId).toBe(planning || execution);
    expect(org.departments[0].executors[0].modelProfile?.profileId).toBe(execution);
    expect(org.tenant.staffingModels).toEqual({ router: planning || execution, executor: execution });
    expect(await fx.createCompany(draft)).toEqual(result);
  });
});

describe('buildSuperAgentProvisioning & describeModelAllocation', () => {
  it.each([
    ['exec-only', 'E', '', 'E', undefined],
    ['plan-only', '', 'P', 'P', undefined],
    ['same-pair', 'E', 'E', 'E', undefined],
    ['split-dual', 'E', 'P', 'E', { chief: 'P', router: 'P' }],
  ] as const)('maps %s cleanly', (_label, exec, plan, expectedDefault, expectedRoles) => {
    const input = buildSuperAgentProvisioning('op-1', '  灵安  ', exec, plan);
    expect(input.name).toBe('灵安');
    expect(input.modelProfileId).toBe(expectedDefault);
    expect(input.roleModelProfileIds).toEqual(expectedRoles);
  });

  it('produces clear user-facing copy without internal role terms', () => {
    const cases = [
      describeModelAllocation(null, null),
      describeModelAllocation('deepseek-flash', null),
      describeModelAllocation(null, 'deepseek-v4-pro'),
      describeModelAllocation('deepseek-flash', 'deepseek-flash'),
      describeModelAllocation('deepseek-flash', 'deepseek-v4-pro'),
    ];
    expect(cases[0]).toContain('至少配置一个模型');
    expect(cases[1]).toContain('成本最低');
    expect(cases[2]).toContain('单模型共用');
    expect(cases[3]).toContain('单模型共用');
    expect(cases[4]).toContain('双模型分工');
    for (const text of cases) {
      expect(text).not.toMatch(/Chief|Router|Executor/i);
    }
  });
});
