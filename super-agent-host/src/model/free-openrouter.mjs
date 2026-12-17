export const openRouterBaseURL = 'https://openrouter.ai/api/v1';

function hasZeroPrice(value) {
  return (typeof value === 'string' && /^0(?:\.0+)?$/.test(value)) || value === 0;
}

/** Only individually named free variants with advertised local tool support are eligible for live tests. */
export function eligibleFreeModel(model) {
  return typeof model?.id === 'string' && model.id.endsWith(':free') && !model.id.includes(':online') &&
    model.supported_parameters?.includes('tools') && hasZeroPrice(model.pricing?.prompt) && hasZeroPrice(model.pricing?.completion) &&
    Object.values(model.pricing).every(hasZeroPrice);
}

export async function readFreeModel({ modelId, fetchImpl = fetch } = {}) {
  if (modelId && !modelId.endsWith(':free')) throw new Error('The requested model is not an explicitly free OpenRouter variant.');
  let data;
  try {
    const response = await fetchImpl(openRouterBaseURL + '/models', { signal: AbortSignal.timeout(15_000), redirect: 'error' });
    if (!response.ok) throw new Error('Free model catalog unavailable.');
    ({ data } = await response.json());
    if (!Array.isArray(data)) throw new Error('Invalid free model catalog.');
  } catch {
    throw Object.assign(new Error('The official model catalog is temporarily unavailable.'), { code: 'PROVIDER_CATALOG_UNAVAILABLE' });
  }
  const choices = data.filter(eligibleFreeModel);
  const selected = modelId ? choices.find(m => m.id === modelId) : choices.find(m => m.id.startsWith('nvidia/nemotron-3-ultra')) ?? choices[0];
  if (!selected) throw new Error('No verified zero-price OpenRouter model with tool calling is available for this test.');
  return selected;
}

export async function selectFreeModel(options) {
  return (await readFreeModel(options)).id;
}

export function freeModelInputLimits(model) {
  const windows = [model.context_length, model.top_provider?.context_length].filter(n => Number.isSafeInteger(n) && n > 1);
  if (!windows.length) return;
  const contextWindow = Math.min(...windows);
  const offered = model.top_provider?.max_completion_tokens;
  const maxOutputTokens = Math.min(8192, Math.floor(contextWindow / 2), Number.isSafeInteger(offered) && offered > 0 ? offered : contextWindow);
  return { contextWindow, maxOutputTokens };
}

export const freeRoute = Object.freeze({ require_parameters: true, max_price: Object.freeze({ prompt: 0, completion: 0, request: 0, image: 0 }) });
