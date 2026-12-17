import * as driver from '@aotui/agent-driver';
import catalog from './catalog.generated.json' with { type: 'json' };
import { nativeModelId, managedNativeProviders } from './native-providers.mjs';

// Order also defines the first-run default. Route IDs are persisted, so adding
// protocols must never change which protocol an existing ID selects.
const names = {
  deepseek: 'DeepSeek', openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google Gemini',
  openrouter: 'OpenRouter', xai: 'xAI',
  'moonshotai-cn': '月之暗面 Kimi · 中国', moonshotai: 'Moonshot AI · 国际', 'kimi-coding': 'Kimi Coding',
  'minimax-cn': 'MiniMax · 中国', minimax: 'MiniMax · 国际',
  'zai-coding-cn': '智谱 GLM Coding · 中国', zai: 'Z.AI GLM Coding · 国际',
  'qwen-token-plan-individual-cn': '通义千问 Qwen Token Plan · 中国个人版',
  'qwen-token-plan-cn': '通义千问 Qwen Token Plan · 中国团队版',
  'qwen-token-plan-individual': 'Qwen Token Plan · 国际个人版',
  'qwen-token-plan': 'Qwen Token Plan · 国际团队版',
  xiaomi: '小米 MiMo', 'xiaomi-token-plan-cn': '小米 MiMo Token Plan · 中国',
  'xiaomi-token-plan-sgp': '小米 MiMo Token Plan · 新加坡', 'xiaomi-token-plan-ams': '小米 MiMo Token Plan · 阿姆斯特丹',
  'ant-ling': '蚂蚁 Ling', 'amazon-bedrock': 'Amazon Bedrock', azure: 'Azure OpenAI',
  baseten: 'Baseten', cerebras: 'Cerebras', 'cloudflare-ai-gateway': 'Cloudflare AI Gateway',
  'cloudflare-workers-ai': 'Cloudflare Workers AI', fireworks: 'Fireworks AI',
  'google-vertex': 'Google Vertex AI · Express', groq: 'Groq', huggingface: 'Hugging Face',
  meta: 'Meta', mistral: 'Mistral AI', nvidia: 'NVIDIA', opencode: 'OpenCode', 'opencode-go': 'OpenCode Go',
  together: 'Together AI', 'vercel-ai-gateway': 'Vercel AI Gateway',
  'github-copilot': 'GitHub Copilot', 'openai-codex': 'OpenAI Codex', radius: 'Radius',
  'google-ai-ultra': 'Google AI Ultra', typesafe: 'TypeSafe',
};
const unavailable = {
  'github-copilot': '需要 GitHub Copilot 登录和令牌交换',
  'openai-codex': '需要 ChatGPT 登录和 Codex 专用接口',
  radius: '需要 Pi Messages 协议',
  'google-ai-ultra': '需要 Google 登录和 Interactions 协议',
  typesafe: '仅提供分类模型',
};
const adapters = {
  'openai-completions':'chat', 'anthropic-messages':'anthropic', 'google-generative-ai':'google',
  'openai-responses':'responses', 'azure-openai-responses':'responses',
  'mistral-conversations':'chat', 'bedrock-converse-stream':'chat', 'google-vertex':'google',
};
const overrides = {
  azure: {url:'https://{resource}.openai.azure.com/openai/v1', keyHeader:'api-key', offlineOnly:true,
    note:'使用资源的 API Key，模型 ID 请填写部署名称。'},
  'cloudflare-ai-gateway': {keyHeader:'cf-aig-authorization'},
  'amazon-bedrock': {url:'https://bedrock-runtime.{region}.amazonaws.com/openai/v1', offlineOnly:true,
    note:'使用 Bedrock API Key，需选择所在区域支持 Chat Completions 的模型。'},
  'google-vertex': {url:'https://aiplatform.googleapis.com/v1/publishers/google', offlineOnly:true,
    note:'仅支持 Express 模式 API Key 和该模式可用的 Gemini 模型。'},
  mistral: {url:'https://api.mistral.ai/v1', note:'使用 Chat Completions 接口。'},
};
const primary = {azure:'responses', 'cloudflare-ai-gateway':'chat', fireworks:'chat', opencode:'chat', 'opencode-go':'chat', compatible:'chat'};
const routes = new Map();
const entries = [];

function add(id, name, definitions) {
  const options = definitions.map(({protocol, url, models = [], keyHeader, ...rest}) => {
    const routeId = primary[id] && primary[id] !== protocol ? id + ':' + protocol : id;
    if (routes.has(routeId) || !protocol) throw new Error('Invalid provider catalog route: ' + routeId);
    const route = {id:routeId, protocol, url, count:models.length, ...rest};
    routes.set(routeId, { ...route, models, keyHeader });
    return route;
  });
  entries.push({id, name, routes:options.sort((a,b)=>Number(b.id===id)-Number(a.id===id)),
    ...(unavailable[id] && {unavailable:unavailable[id]})});
}

for (const [id,name] of Object.entries(names)) {
  const {groups} = catalog.providers[id];
  const definitions = [];
  if (!unavailable[id]) for (const [api, group] of Object.entries(groups)) {
    // OpenRouter already handles its own routing and verified free-only policy.
    if (id === 'openrouter' && api !== 'openai-completions') continue;
    const protocol = adapters[api];
    const url = group.url + (protocol === 'anthropic' ? '/v1' : '');
    let models = group.models;
    if (id === 'openrouter') models = Object.values(groups).flatMap(g=>g.models).filter(m=>!m.id.endsWith(':free'));
    definitions.push({protocol,url,models,...overrides[id]});
  }
  add(id,name,definitions);
}
add('compatible','自定义 · OpenAI 兼容 / 其他协议',
  ['chat','responses','anthropic','google'].map(protocol=>({protocol,url:''})));

export function catalogRoute(id) {
  return routes.get(id);
}

// Older API clients can name their own compatible endpoints. Directory names
// and protocol suffixes are reserved, including unsupported account routes.
export function profileRoute(id) {
  return routes.get(id) ?? (!id.includes(':') && !Object.hasOwn(names,id) && id !== 'responses-compatible'
    ? routes.get('compatible') : undefined);
}

export function supportsRoute(route, native, catalogEndpoints = driver.supportsManagedCatalogEndpoints) {
  if (!route) return false;
  if ((route.protocol === 'google' || route.protocol === 'anthropic') && !native.includes(route.protocol)) return false;
  return catalogEndpoints === true || (!route.keyHeader &&
    (route.protocol !== 'responses' || route.id === 'openai' || route.id === 'xai'));
}

export function providerDirectory(native, catalogEndpoints) {
  return entries.flatMap(entry => {
    const options = entry.routes.filter(r=>supportsRoute(routes.get(r.id),native,catalogEndpoints));
    return options.length || entry.unavailable ? [{...entry, routes:options}] : [];
  });
}

export function catalogModelId(route, value) {
  if (route.protocol === 'google' || route.id === 'anthropic') return nativeModelId(route.protocol,value);
  if (route.protocol === 'anthropic' && !/^[\w~.-]+(?:\/[\w.~-]+)*$/.test(value)) return null;
  return value;
}

export function validCatalogEndpoint(route, baseURL) {
  if (!route.url || ['openai','anthropic','google','openrouter','xai','deepseek'].includes(route.id)) return true;
  if (['127.0.0.1','[::1]','localhost'].includes(new URL(baseURL).hostname)) return true;
  // Template fields are a single DNS label or path segment, never a full address.
  const chunks = route.url.split(/\{\w+\}/);
  if (chunks.length === 1) return baseURL === route.url;
  return new RegExp('^'+chunks.map(c=>c.replaceAll('.', '\\.')).join('[a-zA-Z0-9_-]{1,128}')+'$').test(baseURL);
}

// Binding changes only the protocol adapter, after the Host has checked the
// original persisted ID, model, recipient and credential. No ambient auth.
export function catalogDriverConfig(llm) {
  const route = profileRoute(llm.provider.id);
  if (route && route.id !== llm.provider.id) return llm;
  if (!supportsRoute(route,managedNativeProviders()) || !validCatalogEndpoint(route,llm.provider.baseURL))
    throw Object.assign(new Error('Unsupported model route.'),{code:'HOST_MODEL_CONFIGURATION'});
  let id = route.id;
  if (route.protocol === 'anthropic' || route.protocol === 'google') id = route.protocol;
  if (route.protocol === 'responses' && id !== 'openai' && id !== 'xai') id = 'responses-compatible';
  if (route.protocol === 'chat' && !['openrouter','deepseek'].includes(id)) id = 'compatible';
  return { ...llm, provider:{ ...llm.provider, id, ...(route.keyHeader && {apiKeyHeader:route.keyHeader}) } };
}
