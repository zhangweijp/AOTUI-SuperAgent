import catalog from './catalog.generated.json' with { type: 'json' };
import { tHost } from '../i18n/index.mjs';

// Order also defines the first-run default. Route IDs are persisted, so adding
// protocols must never change which protocol an existing ID selects.
const names = {
  deepseek: 'DeepSeek', openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google Gemini',
  openrouter: 'OpenRouter', xai: 'xAI',
  'moonshotai-cn': 'Moonshot Kimi · China', moonshotai: 'Moonshot AI · Global', 'kimi-coding': 'Kimi Coding',
  'minimax-cn': 'MiniMax · China', minimax: 'MiniMax · Global',
  'zai-coding-cn': 'Zhipu GLM Coding · China', zai: 'Z.AI GLM Coding · Global',
  'qwen-token-plan-individual-cn': 'Qwen Token Plan · China Individual',
  'qwen-token-plan-cn': 'Qwen Token Plan · China Team',
  'qwen-token-plan-individual': 'Qwen Token Plan · Global Individual',
  'qwen-token-plan': 'Qwen Token Plan · Global Team',
  xiaomi: 'Xiaomi MiMo', 'xiaomi-token-plan-cn': 'Xiaomi MiMo Token Plan · China',
  'xiaomi-token-plan-sgp': 'Xiaomi MiMo Token Plan · Singapore', 'xiaomi-token-plan-ams': 'Xiaomi MiMo Token Plan · Amsterdam',
  'ant-ling': 'Ant Ling', 'amazon-bedrock': 'Amazon Bedrock', azure: 'Azure OpenAI',
  baseten: 'Baseten', cerebras: 'Cerebras', 'cloudflare-ai-gateway': 'Cloudflare AI Gateway',
  'cloudflare-workers-ai': 'Cloudflare Workers AI', fireworks: 'Fireworks AI',
  'google-vertex': 'Google Vertex AI · Express', groq: 'Groq', huggingface: 'Hugging Face',
  meta: 'Meta', mistral: 'Mistral AI', nvidia: 'NVIDIA', opencode: 'OpenCode', 'opencode-go': 'OpenCode Go',
  together: 'Together AI', 'vercel-ai-gateway': 'Vercel AI Gateway',
  'github-copilot': 'GitHub Copilot', 'openai-codex': 'OpenAI Codex', radius: 'Radius',
  'google-ai-ultra': 'Google AI Ultra', typesafe: 'TypeSafe',
};
const localizedNameIds = new Set([
  'moonshotai-cn', 'moonshotai', 'minimax-cn', 'minimax', 'zai-coding-cn', 'zai',
  'qwen-token-plan-individual-cn', 'qwen-token-plan-cn', 'qwen-token-plan-individual', 'qwen-token-plan',
  'xiaomi', 'xiaomi-token-plan-cn', 'xiaomi-token-plan-sgp', 'xiaomi-token-plan-ams', 'ant-ling', 'compatible',
]);
const localizedUnavailableIds = new Set(['github-copilot', 'openai-codex', 'radius', 'google-ai-ultra', 'typesafe']);
const localizedNoteIds = new Set(['azure', 'amazon-bedrock', 'google-vertex', 'mistral']);
const adapters = {
  'openai-completions':'chat', 'anthropic-messages':'anthropic', 'google-generative-ai':'google',
  'openai-responses':'responses', 'azure-openai-responses':'responses',
  'mistral-conversations':'chat', 'bedrock-converse-stream':'chat', 'google-vertex':'google',
};
const overrides = {
  azure: {url:'https://{resource}.openai.azure.com/openai/v1', keyHeader:'api-key', offlineOnly:true},
  'cloudflare-ai-gateway': {keyHeader:'cf-aig-authorization'},
  'amazon-bedrock': {url:'https://bedrock-runtime.{region}.amazonaws.com/openai/v1', offlineOnly:true},
  'google-vertex': {url:'https://aiplatform.googleapis.com/v1/publishers/google', offlineOnly:true},
  mistral: {url:'https://api.mistral.ai/v1'},
};
const primary = {azure:'responses', 'cloudflare-ai-gateway':'chat', fireworks:'chat', opencode:'chat', 'opencode-go':'chat', compatible:'chat'};

export function localizeProviderDirectory(entries, locale) {
  return entries.map((entry) => ({
    ...entry,
    name: localizedNameIds.has(entry.id) ? tHost(`catalog.names.${entry.id}`, undefined, locale) : entry.name,
    ...(localizedUnavailableIds.has(entry.id)
      ? { unavailable: tHost(`catalog.unavailable.${entry.id}`, undefined, locale) }
      : {}),
    routes: entry.routes.map((route) =>
      localizedNoteIds.has(entry.id)
        ? { ...route, note: tHost(`catalog.notes.${entry.id}`, undefined, locale) }
        : route,
    ),
  }));
}

export function buildRoutes(reasoning) {
  const routes = new Map();
  const entries = [];

  function add(id, name, definitions) {
    const options = definitions.map(({protocol, url, models = [], keyHeader, routeId: explicitId, ...rest}) => {
      const routeId = explicitId ?? (primary[id] && primary[id] !== protocol ? id + ':' + protocol : id);
      if (routes.has(routeId) || !protocol) throw new Error('Invalid provider catalog route: ' + routeId);
      const route = {id:routeId, protocol, url, count:models.length, ...rest,
        ...(routeId!=='deepseek-official' && {reasoningKeys:reasoning.protocolLevels[protocol].levels,
          fixedReasoningValues:reasoning.protocolLevels[protocol].levelsOnly})};
      routes.set(routeId, { ...route, models, keyHeader });
      return route;
    });
    entries.push({id, name, routes:id==='deepseek'?options:options.sort((a,b)=>Number(b.id===id)-Number(a.id===id)),
      ...(localizedUnavailableIds.has(id) && {unavailable:tHost(`catalog.unavailable.${id}`, undefined, 'zh-CN')})});
  }

  for (const [id,name] of Object.entries(names)) {
    const {groups} = catalog.providers[id];
    const definitions = [];
    // Keep existing Chat profiles on their original endpoint. New configurations
    // offer Harness's default DeepSeek Messages route first.
    if (id==='deepseek') definitions.push({routeId:'deepseek-official',protocol:'anthropic',
      url:'https://api.deepseek.com/anthropic/v1',models:reasoning.nativeModels});
    if (!localizedUnavailableIds.has(id)) for (const [api, group] of Object.entries(groups)) {
      // OpenRouter already handles its own routing and verified free-only policy.
      if (id === 'openrouter' && api !== 'openai-completions') continue;
      const protocol = adapters[api];
      const url = group.url + (protocol === 'anthropic' ? '/v1' : '');
      let models = group.models;
      if (id === 'openrouter') models = Object.values(groups).flatMap(g=>g.models).filter(m=>!m.id.endsWith(':free'));
      definitions.push({protocol,url,models,...overrides[id],
        ...(localizedNoteIds.has(id) ? { note: tHost(`catalog.notes.${id}`, undefined, 'zh-CN') } : {})});
    }
    add(id,localizedNameIds.has(id) ? tHost(`catalog.names.${id}`, undefined, 'zh-CN') : name,definitions);
  }
  add('compatible',tHost('catalog.names.compatible', undefined, 'zh-CN'),
    ['chat','responses','anthropic','google'].map(protocol=>({protocol,url:''})));

  return {routes,entries,names};
}
