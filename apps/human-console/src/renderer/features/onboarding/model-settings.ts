import { ApiClientError } from '../../services/local-api-client';

import type { ModelProvider, ModelProtocol } from '../../contracts/api';

// Kept only for Host versions predating the catalog endpoint.
const presets = [
  { id: 'deepseek', name: 'DeepSeek', url: 'https://api.deepseek.com', example: 'deepseek-v4-flash' },
  { id: 'openai', name: 'OpenAI', url: 'https://api.openai.com/v1', example: 'gpt-5-mini' },
  { id: 'openrouter', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', example: 'nvidia/nemotron-3-ultra-550b-a55b:free' },
  { id: 'xai', name: 'xAI', url: 'https://api.x.ai/v1' },
  { id: 'anthropic', name: 'Anthropic', url: 'https://api.anthropic.com/v1' },
  { id: 'google', name: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta' },
  { id: 'compatible', name: '自定义 · OpenAI 兼容', url: '' },
];

export function nativeProvider(id: string) {
  return id === 'anthropic' || id === 'google';
}

export function providersFor(supported?: string[]) {
  return presets.filter(p => !nativeProvider(p.id) || (Array.isArray(supported) && supported.includes(p.id)));
}

export function providerOptions(directory?: ModelProvider[], native?: string[]): ModelProvider[] {
  if (directory?.some(entry => entry.routes.length)) return directory;
  return providersFor(native).map(p => ({
    id:p.id, name:p.name,
    routes:[{ id:p.id, url:p.url, count:0, protocol:
      p.id === 'google' || p.id === 'anthropic' ? p.id :
      p.id === 'openai' || p.id === 'xai' ? 'responses' : 'chat' }],
  }));
}

export const protocolNames: Record<ModelProtocol,string> = {
  chat: 'OpenAI Chat Completions', responses: 'OpenAI Responses',
  anthropic: 'Anthropic Messages', google: 'Google Gemini',
};

export const parameterNames: Record<string,string> = {
  region:'AWS 区域', resource:'Azure 资源名称',
  CLOUDFLARE_ACCOUNT_ID:'Cloudflare 账户 ID', CLOUDFLARE_GATEWAY_ID:'Cloudflare 网关 ID',
};

export function resolveTemplate(template: string, params: Record<string,string>) {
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
    case 'MODEL_LIST_AUTH': return '服务商拒绝访问。请检查密钥、接口地址和列出模型的权限。手填 ID 仍需有效密钥。';
    case 'MODEL_LIST_LIMIT': return '请求太频繁，请稍后再试。';
    case 'MODEL_LIST_UNSUPPORTED': return '无法解析模型列表，请确认服务商支持模型查询。';
    case 'MODEL_LIST_UNAVAILABLE': return '服务商暂时无法连接，请检查网络与接口地址后重试。';
    case 'NOT_FOUND': return '当前后台没有提供此功能。';
    case 'REVISION_CONFLICT': return '配置已变更，请返回列表重新选择。';
    case 'CONFLICT': return '此配置正在使用或用于会话恢复，请新建配置，再到团队中切换。';
    case 'CREDENTIAL_UNAVAILABLE': return '无法访问本机凭证，请检查存储权限后重试。';
    case 'VALIDATION_ERROR': return '请检查接口地址、密钥格式和字段长度。';
    default: return discovery ? '暂时无法获取模型列表。' : '未能确认保存结果。请检查本地服务后按原内容重试。';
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
