import { conflict } from '../storage/validation.mjs';

const unverified=message=>conflict(message,'MODEL_SWITCH_UNVERIFIED');

export function switchProof(vault,source,target,expected) {
  if (!source || !target || source.providerId!=='compatible' || target.providerId!==source.providerId ||
      source.baseURL!==target.baseURL) unverified('接收方不同或接口不兼容，不能沿用当前会话。');
  const proof=vault.switchLimits(source,target);
  if (!proof) unverified('尚未核实这两个配置的同一接收方、工具兼容性或有效容量，未切换模型。');
  if (expected && proof.proofDigest!==expected) unverified('接收方或容量凭据已变化，请重新选择模型。');
  return proof;
}

// Same conservative envelope as the pinned Driver. Only valid for the exact attested
// text and function-call protocol; never infer token bounds from a model name.
export function checkSwitchWire(encoded,model,{contextWindow,maxInputTokens,maxOutputTokens}) {
  const body=JSON.parse(encoded);
  const {messages,tools=[]}=body;
  if (body.model!==model || body.max_tokens!==maxOutputTokens || !Array.isArray(messages) || !messages.length ||
      !Array.isArray(tools) || tools.some(t=>t.type!=='function' || !t.function?.name) ||
      !Object.keys(body).every(k=>['messages','model','tools','tool_choice','max_tokens','temperature','stream','stream_options'].includes(k)) ||
      !messages.every(m=>['system','user','assistant','tool'].includes(m.role) &&
        Object.keys(m).every(k=>['role','name','content','tool_calls','tool_call_id'].includes(k)) &&
        (!m.tool_calls || m.role==='assistant' && Array.isArray(m.tool_calls) &&
          m.tool_calls.every(call=>call.type==='function' && typeof call.function?.arguments==='string')) &&
        (m.content==null || typeof m.content==='string' ||
          Array.isArray(m.content) && m.content.every(c=>c.type==='text' && typeof c.text==='string'))))
    conflict('当前请求的编码、工具或输出上限与新模型不兼容，未发送。');
  const bytes=Buffer.byteLength(encoded);
  const estimated=bytes+Math.max(256,Math.ceil(bytes*0.05))+8*(messages.length+tools.length);
  const inputLimit=Math.min(maxInputTokens,contextWindow-maxOutputTokens);
  if (estimated>inputLimit)
    conflict(`完整请求的输入上界为 ${estimated}，预留 ${maxOutputTokens} 输出后最多容纳 ${inputLimit}。请改选更大的模型或继续当前模型。`);
  return {estimated,inputLimit};
}
