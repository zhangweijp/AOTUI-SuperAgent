import { ApiClientError } from '../../services/local-api-client';
import type { ModelProvider, ModelProtocol } from '../../contracts/api';
import { tNs } from '../../i18n';

// Kept only for Host versions predating the catalog endpoint.
const presets = [
  { id: 'deepseek', name: 'DeepSeek', url: 'https://api.deepseek.com', example: 'deepseek-v4-flash' },
  { id: 'openai', name: 'OpenAI', url: 'https://api.openai.com/v1', example: 'gpt-5-mini' },
  { id: 'openrouter', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', example: 'nvidia/nemotron-3-ultra-550b-a55b:free' },
  { id: 'xai', name: 'xAI', url: 'https://api.x.ai/v1' },
  { id: 'anthropic', name: 'Anthropic', url: 'https://api.anthropic.com/v1' },
  { id: 'google', name: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta' },
  { id: 'compatible', name: 'Custom · OpenAI Compatible', url: '' },
];

// Keep regional presets discoverable under both Chinese and English names.
export function matchesProvider(provider: ModelProvider, query: string): boolean {
  const aliases: Record<string, string> = {
    moonshotai: 'Kimi 月之暗面', 'kimi-coding': 'Moonshot 月之暗面',
    zai: '智谱 Zhipu', 'zai-coding-cn': 'Z.AI Zhipu',
    compatible: '自定义 Custom OpenAI Anthropic Google',
  };
  const searchable = [provider.name, provider.id, aliases[provider.id],
    ...provider.routes.map(r => r.id)].join(' ').toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(term => searchable.includes(term));
}

export function nativeProvider(id: string) {
  return id === 'anthropic' || id === 'google';
}

export function providersFor(supported?: string[]) {
  return presets.filter(p => !nativeProvider(p.id) || (Array.isArray(supported) && supported.includes(p.id)));
}

export function providerOptions(directory?: ModelProvider[], native?: string[]): ModelProvider[] {
  if (directory?.some(entry => entry.routes.length)) return directory;
  return providersFor(native).map(p => ({
    id: p.id,
    name: p.id === 'compatible' ? tNs('settings', 'models.compatibleProviderName') : p.name,
    routes: [{
      id: p.id, url: p.url, count: 0, protocol:
        p.id === 'google' || p.id === 'anthropic' ? p.id :
          p.id === 'openai' || p.id === 'xai' ? 'responses' : 'chat',
    }],
  }));
}

export const protocolNames: Record<ModelProtocol, string> = {
  chat: 'OpenAI Chat Completions', responses: 'OpenAI Responses',
  anthropic: 'Anthropic Messages', google: 'Google Gemini',
};

export const parameterNames: Record<string, string> = {
  get region() { return tNs('settings', 'models.params.region'); },
  get resource() { return tNs('settings', 'models.params.resource'); },
  get CLOUDFLARE_ACCOUNT_ID() { return tNs('settings', 'models.params.CLOUDFLARE_ACCOUNT_ID'); },
  get CLOUDFLARE_GATEWAY_ID() { return tNs('settings', 'models.params.CLOUDFLARE_GATEWAY_ID'); },
};

export function resolveTemplate(template: string, params: Record<string, string>) {
  return template.replace(/\{(\w+)\}/g, (token, key) =>
    /^[a-zA-Z0-9_-]{1,128}$/.test(params[key] ?? '') ? params[key] : token);
}

export function draftModelId(providerId: string, input: string, protocol?: ModelProtocol) {
  const id = input.trim();
  if (protocol === 'anthropic' && providerId !== 'anthropic')
    return /^[\w~.-]+(?:\/[\w.~-]+)*$/.test(id) ? id : '';
  if (protocol === 'google') providerId = 'google';
  if (!nativeProvider(providerId)) return id;
  const bare = providerId === 'google' ? id.replace(/^models\//, '') : id;
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,511}$/.test(bare) ? bare : '';
}

export function usableEndpoint(input: string) {
  try {
    const url = new URL(input);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    return (url.protocol === 'https:' || (loopback && url.protocol === 'http:')) &&
      !url.username && !url.password && !/[?#]/.test(url.href) &&
      !/\/(models|chat\/completions|responses)\/?$/i.test(url.pathname);
  } catch {
    return false;
  }
}

export function settingsError(error: unknown, discovery = false) {
  const code = error instanceof ApiClientError ? error.code : '';
  switch (code) {
    case 'MODEL_LIST_AUTH': return tNs('settings', 'models.errors.MODEL_LIST_AUTH');
    case 'MODEL_LIST_LIMIT': return tNs('settings', 'models.errors.MODEL_LIST_LIMIT');
    case 'MODEL_LIST_UNSUPPORTED': return tNs('settings', 'models.errors.MODEL_LIST_UNSUPPORTED');
    case 'MODEL_LIST_UNAVAILABLE': return tNs('settings', 'models.errors.MODEL_LIST_UNAVAILABLE');
    case 'NOT_FOUND': return tNs('settings', 'models.errors.NOT_FOUND');
    case 'REVISION_CONFLICT': return tNs('settings', 'models.errors.REVISION_CONFLICT');
    case 'CONFLICT': return tNs('settings', 'models.errors.CONFLICT');
    case 'CREDENTIAL_UNAVAILABLE': return tNs('settings', 'models.errors.CREDENTIAL_UNAVAILABLE');
    case 'VALIDATION_ERROR': return tNs('settings', 'models.errors.VALIDATION_ERROR');
    default: return tNs('settings', discovery ? 'models.errors.defaultDiscovery' : 'models.errors.defaultSave');
  }
}

export function firstWorkspace(operationKey: string, modelProfileId: string, planning = '', execution = '') {
  const roles = {
    ...(planning && planning !== modelProfileId && { chief: planning, router: planning }),
    ...(execution && execution !== modelProfileId && { executor: execution }),
  };
  return {
    operationKey,
    name: 'SuperAgent',
    overview: '理解用户目标、安排协作并汇报成果。',
    employeeNames: { chief: 'Johnny', router: 'Sofia', executor: 'Tom' },
    modelProfileId,
    ...(Object.keys(roles).length && { roleModelProfileIds: roles }),
  };
}

// The execution profile is also the fallback for future hires. Override only
// the two planning roles, so the Host retains its normal inheritance rules.
export function newSuperAgent(operationKey: string, nickname: string, execution: string, planning = '') {
  const name = nickname.trim();
  const request = firstWorkspace(operationKey, execution, planning);
  return {
    ...request,
    name,
    employeeNames: { ...request.employeeNames, chief: name },
  };
}

export function buildSuperAgentProvisioning(
  operationKey: string,
  nickname: string,
  executionProfileId: string,
  planningProfileId = '',
) {
  const exec = executionProfileId.trim();
  const plan = planningProfileId.trim();
  const effectiveDefault = exec || plan;
  const effectivePlanning = exec && plan && exec !== plan ? plan : '';
  return newSuperAgent(operationKey, nickname, effectiveDefault, effectivePlanning);
}

export function describeModelAllocation(
  executionLabel: string | null,
  planningLabel: string | null,
): string {
  const exec = executionLabel?.trim() || null;
  const plan = planningLabel?.trim() || null;
  if (exec && plan && exec !== plan) {
    return tNs('settings', 'models.allocation.split', { plan, exec });
  }
  if (exec) {
    return tNs('settings', 'models.allocation.singleExec', { exec });
  }
  if (plan) {
    return tNs('settings', 'models.allocation.singlePlan', { plan });
  }
  return tNs('settings', 'models.allocation.none');
}
