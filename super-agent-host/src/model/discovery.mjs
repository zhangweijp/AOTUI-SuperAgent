import { modelEndpoint } from './profiles.mjs';
import { eligibleFreeModel } from './free-openrouter.mjs';
import { managedNativeProviders } from './native-providers.mjs';
import { catalogModelId, catalogRoute, supportsRoute, validCatalogEndpoint } from './provider-catalog.mjs';

const maxBytes = 4 * 1024 * 1024;
const maxModels = 1000;
const maxPages = 10;

function failure(code) {
  // Never include response text, URL, headers or the underlying fetch error.
  return Object.assign(new Error('Model discovery failed.'), { code });
}

async function listing(response, budget, providerId) {
  // Google reports some API key errors as INVALID_ARGUMENT with a structured reason.
  const googleBadRequest = providerId === 'google' && response.status === 400;
  if ((!response.ok && !googleBadRequest) || Number(response.headers.get('content-length')) > budget.remaining) {
    await response.body?.cancel();
    if ([401, 403].includes(response.status)) throw failure('MODEL_LIST_AUTH');
    if (response.status === 429) throw failure('MODEL_LIST_LIMIT');
    if (response.status >= 500) throw failure('MODEL_LIST_UNAVAILABLE');
    throw failure('MODEL_LIST_UNSUPPORTED');
  }
  const chunks = [];
  // Share one decompressed-byte budget across all pages, even without Content-Length.
  for await (const chunk of response.body ?? []) {
    budget.remaining -= chunk.length;
    if (budget.remaining < 0) throw failure('MODEL_LIST_UNSUPPORTED');
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw failure('MODEL_LIST_UNSUPPORTED'); }
  if (googleBadRequest) {
    const details = data?.error?.details;
    if (Array.isArray(details) && details.some(item => item?.reason === 'API_KEY_INVALID'))
      throw failure('MODEL_LIST_AUTH');
    throw failure('MODEL_LIST_UNSUPPORTED');
  }
  return data;
}

function requestFor(providerId, base, apiKey) {
  if (providerId === 'anthropic') {
    const root = base.endsWith('/v1') ? base : base + '/v1';
    return { url: root + '/models?limit=1000', cursor: 'after_id',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } };
  }
  if (providerId === 'google') {
    return { url: base + '/models?pageSize=1000', cursor: 'pageToken', headers: { 'x-goog-api-key': apiKey } };
  }
  return { url: base + '/models', headers: { authorization: 'Bearer ' + apiKey } };
}

function collect(data, route, key, ids) {
  const providerId = route.protocol;
  function add(id) {
    if (typeof id !== 'string' || !id || id.trim() !== id || Buffer.byteLength(id) > 512 ||
        /[\x00-\x1f\x7f]/.test(id) || id.includes(key)) return;
    if (ids.size <= maxModels) ids.add(id);
  }
  if (providerId === 'google') {
    if (!Array.isArray(data?.models)) throw failure('MODEL_LIST_UNSUPPORTED');
    for (const row of data.models) {
      const methods = row?.supportedGenerationMethods;
      if (methods !== undefined && (!Array.isArray(methods) || !methods.includes('generateContent'))) continue;
      add(typeof row?.name === 'string' && catalogModelId(route, row.name));
    }
    return data.nextPageToken ?? '';
  }
  if (providerId === 'anthropic') {
    if (!Array.isArray(data?.data) || (data.has_more !== undefined && typeof data.has_more !== 'boolean'))
      throw failure('MODEL_LIST_UNSUPPORTED');
    for (const row of data.data) add(typeof row?.id === 'string' && catalogModelId(route, row.id));
    if (data.has_more && !data.last_id) throw failure('MODEL_LIST_UNSUPPORTED');
    return data.has_more ? data.last_id : '';
  }
  if (Array.isArray(data?.data)) {
    for (const row of data.data) {
      if (route.id === 'openrouter') {
        if (Array.isArray(row?.supported_parameters) && !row.supported_parameters.includes('tools')) continue;
        if (typeof row?.id === 'string' && row.id.endsWith(':free') &&
            (!Array.isArray(row.supported_parameters) || !eligibleFreeModel(row))) continue;
      }
      add(row?.id);
    }
  } else if (data?.models && typeof data.models === 'object' && !Array.isArray(data.models)) {
    for (const [id, row] of Object.entries(data.models)) {
      if (row && typeof row === 'object' && !Array.isArray(row)) add(id);
    }
  } else throw failure('MODEL_LIST_UNSUPPORTED');
  return Boolean(data.has_more || data.nextPageToken);
}

// A draft can only use its own key. There is deliberately no vault or profile lookup.
export async function discoverModels({ providerId, baseURL, apiKey }, fetchImpl = fetch, supported = managedNativeProviders()) {
  const route = catalogRoute(providerId);
  if (!supportsRoute(route,supported) ||
      typeof baseURL !== 'string' || Buffer.byteLength(baseURL) > 2048 ||
      typeof apiKey !== 'string' || !/^[!-~]{1,32768}$/.test(apiKey)) throw failure('VALIDATION_ERROR');
  const base = modelEndpoint(baseURL).replace(/\/+$/, '');
  if (base.includes(apiKey) || !validCatalogEndpoint(route,base)) throw failure('VALIDATION_ERROR');
  if (route.offlineOnly) throw failure('MODEL_LIST_UNSUPPORTED');
  const request = requestFor(route.protocol, base, apiKey);
  if (route.keyHeader) {
    delete request.headers.authorization;
    delete request.headers['x-api-key'];
    request.headers[route.keyHeader] = 'Bearer ' + apiKey;
  }
  const signal = AbortSignal.timeout(10_000);
  const budget = { remaining: maxBytes };
  const ids = new Set();
  const seen = new Set();
  let url = request.url;
  try {
    for (let pageNumber = 1; ; pageNumber++) {
      const response = await fetchImpl(url, { headers: request.headers, redirect: 'error', signal });
      const next = collect(await listing(response, budget, route.protocol), route, apiKey, ids);
      if (!request.cursor || next === '' || ids.size >= maxModels || pageNumber >= maxPages) {
        return { modelIds: [...ids].slice(0, maxModels), truncated: ids.size > maxModels || Boolean(next) };
      }
      // Never follow provider-supplied URLs or put an echoed key into the query.
      if (typeof next !== 'string' || !next.trim() || Buffer.byteLength(next) > 2048 ||
          /[\x00-\x1f\x7f]/.test(next) || next.includes(apiKey) || seen.has(next))
        throw failure('MODEL_LIST_UNSUPPORTED');
      seen.add(next);
      const page = new URL(request.url);
      page.searchParams.set(request.cursor, next);
      url = page.href;
    }
  } catch (error) {
    if (['MODEL_LIST_AUTH', 'MODEL_LIST_LIMIT', 'MODEL_LIST_UNSUPPORTED'].includes(error?.code))
      throw failure(error.code);
    throw failure('MODEL_LIST_UNAVAILABLE');
  }
}
