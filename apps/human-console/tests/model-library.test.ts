import { describe, expect, it } from 'vitest';
import type { ModelProfileSummary, ModelProvider } from '../src/renderer/contracts/api';
import {
  formatCapacity,
  groupModelProfiles,
  parseCapacity,
  validateEditableModels,
} from '../src/renderer/features/onboarding/models/grouping';
import { FixtureHumanApiClient } from '../src/renderer/services/fixture-client';

const sampleProviders: ModelProvider[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    routes: [{ id: 'openai', protocol: 'responses', url: 'https://api.openai.com/v1', count: 2 }],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    routes: [{ id: 'deepseek-official', protocol: 'anthropic', url: 'https://api.deepseek.com/anthropic/v1', count: 2 }],
  },
  {
    id: 'compatible',
    name: 'Custom',
    routes: [{ id: 'compatible', protocol: 'chat', url: '', count: 0 }],
  },
];

const now = '2026-12-24T00:00:00.000Z';

describe('model library grouping & validation', () => {
  it('parses and formats decimal K/M token capacities cleanly', () => {
    expect(parseCapacity('256K')).toBe(256_000);
    expect(parseCapacity('1M')).toBe(1_000_000);
    expect(parseCapacity('131072')).toBe(131_072);
    expect(parseCapacity('  ')).toBeUndefined();
    expect(Number.isNaN(parseCapacity('abc'))).toBe(true);
    expect(formatCapacity(256_000)).toBe('256K');
    expect(formatCapacity(1_000_000)).toBe('1M');
    expect(formatCapacity(131_072)).toBe('131072');
  });

  it('groups profiles by provider + endpoint with DeepSeek first and custom last', () => {
    const profiles: ModelProfileSummary[] = [
      { profileId: 'p1', label: 'My Relay', providerId: 'compatible', modelId: 'relay-1', baseURL: 'https://relay.test/v1/', status: 'valid', updatedAt: now },
      { profileId: 'p2', label: 'GPT', providerId: 'openai', modelId: 'gpt-5', baseURL: 'https://api.openai.com/v1', status: 'valid', updatedAt: now },
      { profileId: 'p3', label: 'DS Flash', providerId: 'deepseek-official', modelId: 'deepseek-v4-flash', baseURL: 'https://api.deepseek.com/anthropic/v1', status: 'valid', updatedAt: now },
      { profileId: 'p4', label: 'DS Pro', providerId: 'deepseek-official', modelId: 'deepseek-v4-pro', baseURL: 'https://api.deepseek.com/anthropic/v1', status: 'invalid_or_revoked', updatedAt: now },
    ];
    const groups = groupModelProfiles(
      profiles,
      sampleProviders,
      { p2: [{ name: 'Nova', employeeCount: 2 }] },
      { 'compatible::https://relay.test/v1': { customId: 'my-relay', displayName: 'Acme Relay' } },
      { 'deepseek-official::https://api.deepseek.com/anthropic/v1': ['deepseek-v4-pro', 'deepseek-v4-flash'] },
    );

    expect(groups.map((g) => g.displayName)).toEqual(['DeepSeek', 'OpenAI', 'Acme Relay']);
    expect(groups[0].profiles.map((p) => p.modelId)).toEqual(['deepseek-v4-pro', 'deepseek-v4-flash']);
    expect(groups[0].allValid).toBe(false);
    expect(groups[0].sourceProfileId).toBe('p3');
    expect(groups[1].removable).toBe(false);
    expect(groups[1].assignedEmployees).toBe(2);
    expect(groups[2].isCustom).toBe(true);
    expect(groups[2].customRouteId).toBe('my-relay');
  });

  it('validates duplicate, empty, and Off-only reasoning model rows', () => {
    const result = validateEditableModels([
      { id: 'm1', name: '' },
      { id: 'm1', name: 'dup' },
      { id: '', name: 'missing' },
      { id: 'm2', name: '', reasoningEfforts: { off: null } },
    ]);
    expect(result.perRow[0].size).toBe(0);
    expect(result.perRow[1].get('id')).toBe('idDuplicate');
    expect(result.perRow[2].get('id')).toBe('idRequired');
    expect(result.perRow[3].get('reasoning')).toBe('reasoningNeedsLevel');
    expect(result.firstFailure).toEqual({ index: 1, field: 'id', key: 'idDuplicate' });
  });

  it('supports credentialSourceProfileId, sourceProfileId discovery, and deleteModelProfile in fixture client', async () => {
    const fx = new FixtureHumanApiClient({ emptyStart: true });
    const first = await fx.upsertModelProfile({
      operationKey: 'op-1',
      providerId: 'deepseek-official',
      modelId: 'deepseek-v4-flash',
      baseURL: 'https://api.deepseek.com/anthropic/v1',
      apiKey: 'synthetic-key',
    });
    const list = await fx.discoverModels({
      operationKey: 'disc-1',
      providerId: 'deepseek-official',
      baseURL: 'https://api.deepseek.com/anthropic/v1',
      sourceProfileId: first.profile.profileId,
    });
    expect(list.modelIds.length).toBeGreaterThan(0);

    const sibling = await fx.upsertModelProfile({
      operationKey: 'op-2',
      providerId: 'deepseek-official',
      modelId: 'deepseek-v4-pro',
      baseURL: 'https://api.deepseek.com/anthropic/v1',
      credentialSourceProfileId: first.profile.profileId,
    });
    expect(sibling.profile.status).toBe('valid');

    await expect(
      fx.discoverModels({
        operationKey: 'disc-bad',
        providerId: 'deepseek-official',
        baseURL: 'https://other.invalid/v1',
        sourceProfileId: first.profile.profileId,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const del = await fx.deleteModelProfile({ operationKey: 'del-1', profileId: sibling.profile.profileId });
    expect(del.deleted).toBe(true);
    expect(del.hasValidModelProfile).toBe(true);
  });
});
