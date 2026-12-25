export { catalogBudget } from '../model/provider-catalog.mjs';
import { historicalAttention, withheldHistory } from '../storage/journal.mjs';

const bytes = value => Buffer.byteLength(JSON.stringify(value));
function excerpt(text, limit) {
  if (Buffer.byteLength(text) <= limit) return text;
  const data = Buffer.from(text);
  let left = Math.floor(limit * .65), right = data.length - Math.floor(limit * .25);
  while ((data[left] & 192) === 128) left--;
  while ((data[right] & 192) === 128) right++;
  return data.toString('utf8',0,left) + ' […] ' + data.toString('utf8',right);
}

function resultText(output) {
  if (output?.type === 'content' && Array.isArray(output.value))
    return output.value.map(part => part.type === 'text' ? part.text : '[attachment omitted]').join('\n');
  return JSON.stringify(output, (key,value) => {
    if (['providerOptions','providerMetadata','thoughtSignature','reasoningEncryptedContent'].includes(key)) return;
    if (['image','file','image-data','file-data'].includes(value?.type)) return '[attachment omitted]';
    return value;
  });
}

// A publication is immutable and request-scoped. Never pair across publications,
// even if the provider reuses the same call ID in consecutive tool rounds.
function project(messages) {
  const anchor = messages[0]?.role === 'user';
  // This is the journal's public placeholder. Never reload the underlying
  // request to reconstruct a unit hidden after an authorization change.
  if (anchor && messages.length === 1 && messages[0].content === withheldHistory)
    return {anchor:false,text:withheldHistory};
  if (anchor && messages[0].content !== historicalAttention) return;
  const [assistant,...results] = messages.slice(Number(anchor));
  if (assistant?.role !== 'assistant' || !Array.isArray(assistant.content)) return;
  const pending = new Map(), lines = [];
  for (const part of assistant.content) {
    if (part.type === 'text' && typeof part.text === 'string') lines.push(part.text);
    else if (part.type === 'tool-call' && !part.providerExecuted && part.toolName && part.toolCallId && !pending.has(part.toolCallId))
      pending.set(part.toolCallId,part.toolName);
    else if (part.type === 'image' || part.type === 'file') lines.push('[attachment omitted]');
    else if (part.type !== 'reasoning') return;
  }
  for (const message of results) {
    if (message.role !== 'tool' || !Array.isArray(message.content)) return;
    for (const part of message.content) {
      if (part.type !== 'tool-result' || !pending.has(part.toolCallId) || pending.get(part.toolCallId) !== part.toolName || !part.output) return;
      pending.delete(part.toolCallId);
      lines.push('Recorded result of '+part.toolName+': '+excerpt(resultText(part.output),4096));
    }
  }
  if (!pending.size && lines.length) return {anchor,text:lines.join('\n')};
}

export function planHistory(units, base, measurement, settledPrefix, authorizedAnchor) {
  const limit = measurement?.inputLimit ?? 196608;
  // When substantially over budget (or after provider refusal), keep the
  // newest whole publication and use the remaining space for the live views.
  const tail = measurement && measurement.estimated < limit * 1.5 ? Math.floor(limit * .16) : 0;
  let keep = units.length - 1;
  if (keep < 1) return;
  let retained = bytes(units[keep].messages);
  while (keep > 1 && retained + bytes(units[keep-1].messages) <= tail)
    retained += bytes(units[--keep].messages);

  const texts = [];
  let anchored = false, through = base?.coveredThroughSeq ?? 0, original = 0;
  for (const message of base?.messages ?? []) {
    if (message.role !== 'user' || typeof message.content !== 'string') return;
    if (message.content.startsWith(settledPrefix) || message.content === historicalAttention) anchored = true;
    else texts.push(message.content);
    original += bytes(message);
  }
  for (const unit of units.slice(0,keep)) {
    const row = project(unit.messages);
    if (!row || (row.anchor && !authorizedAnchor(unit.requestId))) break;
    anchored ||= row.anchor;
    texts.push(row.text);
    original += bytes(unit.messages);
    through = unit.publicationSeq;
  }
  if (through === (base?.coveredThroughSeq ?? 0) || original < 512) return;
  // Budget the quoted JSON again as a string inside the summary wire. Prefer
  // complete entries, then distribute space before falling back to head/tail.
  const cap = Math.min(192*1024, Math.floor(limit * .75));
  if (cap < 512) return;
  let payload = JSON.stringify(texts);
  if (bytes(payload) > cap) {
    const share = Math.max(128,Math.floor(cap / texts.length));
    payload = JSON.stringify(texts.map(text => excerpt(text,share)));
    while (bytes(payload) > cap) payload = excerpt(payload, Math.floor(Buffer.byteLength(payload)*.8));
  }
  return {through,payload,original,anchors:anchored ? [historicalAttention] : []};
}
