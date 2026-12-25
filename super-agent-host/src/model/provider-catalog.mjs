import * as driver from '@aotui/agent-driver';
import reasoning from './reasoning-levels.json' with { type: 'json' };
import { buildRoutes, localizeProviderDirectory } from './catalog-routes.mjs';
import { nativeModelId, managedNativeProviders } from './native-providers.mjs';
import { getCurrentLocale } from '../i18n/index.mjs';

const {routes,entries,names}=buildRoutes(reasoning);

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

export function providerDirectory(native, catalogEndpoints, locale = getCurrentLocale()) {
  const filtered = entries.flatMap(entry => {
    const options = entry.routes.filter(r=>supportsRoute(routes.get(r.id),native,catalogEndpoints));
    return options.length || entry.unavailable ? [{...entry, routes:options}] : [];
  });
  return localizeProviderDirectory(filtered, locale);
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
  return matchesCatalogEndpoint(route,baseURL);
}

export function matchesCatalogEndpoint(route,baseURL) {
  if (!route?.url || !baseURL) return false;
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

// Only trust the directory for the exact recipient. Custom servers may reuse
// model names while exposing entirely different context windows.
export function catalogBudget(profile) {
  const route = catalogRoute(profile.providerId);
  if (!matchesCatalogEndpoint(route,profile.baseURL.replace(/\/$/, ''))) return;
  const model = route.models.find(item => item.id === profile.modelId);
  if (!model || ![model.contextWindow,model.maxTokens].every(n => Number.isSafeInteger(n) && n > 1)) return;
  const cap=route.protocol==='anthropic'?reasoning.outputCaps[model.id]:undefined;
  return {contextWindow:model.contextWindow, maxOutputTokens:Math.min(cap??Infinity,model.maxTokens, Math.floor(model.contextWindow / 2))};
}
