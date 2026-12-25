import { isDeepStrictEqual } from 'node:util';
import directory from './reasoning-levels.json' with {type:'json'};
import { catalogRoute, matchesCatalogEndpoint } from './provider-catalog.mjs';
import { invalid } from '../storage/validation.mjs';
import { tHost } from '../i18n/index.mjs';

// Preserve the upstream order and distinguish omitted, false and explicit Off.
export function validateEfforts(providerId,efforts) {
  const route=catalogRoute(providerId);
  if (!route || providerId==='deepseek-official' || !Object.hasOwn(directory.generic,providerId))
    invalid(tHost('reasoning.unsupported'));
  if (efforts===false || efforts===null) return;
  if (!efforts || typeof efforts!=='object' || Array.isArray(efforts) ||
      !Object.keys(efforts).some(id=>id!=='off')) invalid(tHost('reasoning.requireNonOff'));
  for (const [id,value] of Object.entries(efforts)) {
    if (!route.reasoningKeys.includes(id) || (route.fixedReasoningValues && value!==id)) invalid(tHost('reasoning.unsupportedKey'));
    if (!(id==='off' && value===null) && (typeof value!=='string' || !value.trim() ||
        /[\x00-\x1f\x7f]/.test(value) || Buffer.byteLength(value)>512)) invalid(tHost('reasoning.missingWireValue'));
  }
}

// Substitution is limited to pi-ai's scalar wire value, never an object key or
// an arbitrary request field. Native Off and an undeclared Off differ.
function declaredPolicy(providerId,modelId,efforts) {
  validateEfforts(providerId,efforts);
  const known=directory.overrides[providerId]?.[modelId];
  const index=known??(catalogRoute(providerId).protocol==='google'?directory.overrides.google?.[modelId]:undefined);
  const template=directory.templates[Number.isInteger(index)?index:directory.generic[providerId]];
  const levels={};
  for (const id of directory.levels) {
    if (!Object.hasOwn(efforts,id)) continue;
    const value=efforts[id];
    const fields=value===null ? template.offNative : template[id];
    levels[id]=JSON.parse(JSON.stringify(fields),(_,v)=>v===directory.marker?value:v);
  }
  if (Object.hasOwn(levels,'off')) return {levels,defaultEffort:'off'};
  const fallback=template.defaultByFirst?.[Object.keys(levels)[0]]??template.default;
  return {levels:{default:fallback,...levels}};
}

function policy({providerId,modelId,baseURL,reasoningEfforts}) {
  const route=catalogRoute(providerId);
  if (!route || reasoningEfforts===false) return;
  if (reasoningEfforts) return declaredPolicy(providerId,modelId,reasoningEfforts);
  if (!matchesCatalogEndpoint(route,baseURL)) return;
  if (providerId==='deepseek-official') return directory.native;
  const models=directory.providers[providerId];
  if (!models || !Object.hasOwn(models,modelId)) return;
  return directory.policies[models[modelId]];
}

export function reasoningLevels(profile) {
  return Object.keys(policy(profile)?.levels??{}).filter(id=>id!=='default');
}

export function defaultEffort(profile) {
  return policy(profile)?.defaultEffort;
}

export function reasoningChoice(profile,level) {
  const entry=policy(profile);
  if (!entry) return;
  const id=!level || level==='default' ? entry.defaultEffort??'default' : level;
  if (!Object.hasOwn(entry.levels,id)) throw new Error('Unsupported reasoning level.');
  return entry.levels[id];
}

export function selectedEffort(decision,profile,sessionId) {
  if (!decision || !profile || sessionId!==decision.sessionId) return;
  const current = decision.status==='pending' || decision.status==='blocked';
  const id = current ? decision.currentProfileId : decision.modelProfileId;
  const revision = current ? decision.currentProfileRevision : decision.expectedProfileRevision;
  const level = current ? decision.previousEffort : decision.reasoningEffort;
  if (profile.profileId===id && profile.revision===revision && reasoningLevels(profile).includes(level)) return level;
}

// Validate the actual generation controls, without trusting a Driver version string.
export function matchesReasoning(body,choice) {
  return Object.entries(choice).every(([key,value])=>isDeepStrictEqual(
    key==='thinkingConfig'?body.generationConfig?.thinkingConfig:body[key],value));
}
