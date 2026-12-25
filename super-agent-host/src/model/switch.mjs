import { createHash } from 'node:crypto';
import { catalogBudget, catalogRoute } from './provider-catalog.mjs';
import { conflict } from '../storage/validation.mjs';
import { tHost } from '../i18n/index.mjs';

const unverified = (key, params) => conflict(tHost(key, params), 'MODEL_SWITCH_UNVERIFIED');

export function switchProof(vault,source,target,expected) {
  // The Owner's explicit selection authorizes this exact destination. Bind
  // the credential and route again at first send, even across providers.
  if (!source || !target) unverified('modelSwitch.profileUnavailable');
  const key=vault.resolve(target.credentialRef);
  if (!key) unverified('modelSwitch.credentialUnavailable');
  const legacy=source.providerId==='compatible' && target.providerId==='compatible'
    ? vault.switchLimits?.(source,target) : null;
  const budget=catalogBudget(target);
  const protocol=catalogRoute(target.providerId)?.protocol ?? 'chat';
  const proofDigest=legacy?.proofDigest ?? createHash('sha256').update(JSON.stringify([
    source.profileId,source.revision,target.profileId,target.revision,target.providerId,
    target.baseURL,target.modelId,protocol,budget,key])).digest('hex');
  if (expected && proofDigest!==expected) unverified('modelSwitch.proofChanged');
  return legacy ? {...legacy,legacyLimits:true} : {...budget,protocol,proofDigest};
}

// Extra bounds for legacy Chat deployments with a private capacity record.
// All other profiles use the normal managed Driver's native wire verifier.
export function checkSwitchWire(encoded,model,{contextWindow,maxInputTokens,maxOutputTokens}) {
  const body=JSON.parse(encoded);
  const {tools=[],messages}=body;
  if (body.model!==model || body.max_tokens!==maxOutputTokens || !Array.isArray(messages) || !messages.length ||
      !Array.isArray(tools) || tools.some(t=>t.type!=='function' || !t.function?.name) ||
      !Object.keys(body).every(k=>['messages','model','tools','tool_choice','max_tokens','temperature','stream','stream_options'].includes(k)) ||
      !messages.every(m=>['system','user','assistant','tool'].includes(m.role) &&
        Object.keys(m).every(k=>['role','name','content','tool_calls','tool_call_id'].includes(k)) &&
        (!m.tool_calls || m.role==='assistant' && Array.isArray(m.tool_calls) &&
          m.tool_calls.every(call=>call.type==='function' && typeof call.function?.arguments==='string')) &&
        (m.content==null || typeof m.content==='string' ||
          Array.isArray(m.content) && m.content.every(c=>c.type==='text' && typeof c.text==='string'))))
    conflict(tHost('modelSwitch.incompatibleRequest'));
  const bytes=Buffer.byteLength(encoded);
  const estimated=bytes+Math.max(256,Math.ceil(bytes*0.05))+8*(messages.length+tools.length);
  const inputLimit=Math.min(maxInputTokens,contextWindow-maxOutputTokens);
  if (estimated>inputLimit)
    conflict(tHost('modelSwitch.contextExceeded', { estimated, maxOutputTokens, inputLimit }));
  return {estimated,inputLimit};
}
