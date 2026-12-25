// Index the verified request once per attempt. Native drivers count individual
// blocks, including system and tool blocks. Only user text can prove coverage.
function nativeText(body, google) {
  const system = google ? body.systemInstruction?.parts : body.system;
  const text = new Array(system?.length ?? 0).fill(undefined);
  for (const turn of google ? body.contents : body.messages) {
    for (const part of google ? turn.parts : turn.content) {
      const plain = google
        ? !part.thought && !part.functionCall && !part.functionResponse
        : part.type === 'text';
      text.push(turn.role === 'user' && plain ? part.text : undefined);
    }
  }
  return text;
}

export function userTextReader(body, providerId) {
  const native = providerId === 'anthropic' || providerId === 'google';
  const blocks = native && nativeText(body, providerId === 'google');
  return ({ wireMessageIndex: index, wireMessageCount: count, textRange }) => {
    if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(count) || count < 1) return;
    let text;
    if (native) {
      if (index + count > blocks.length) return;
      const selected = blocks.slice(index, index + count);
      if (!selected.every(value => typeof value === 'string')) return;
      text = selected.join('');
    } else {
      const entry = (body.messages ?? body.input)?.[index];
      if (count !== 1 || entry?.role !== 'user') return;
      text = Array.isArray(entry.content) ? entry.content.map(part => part.text).join('') : entry.content;
    }
    if (typeof text !== 'string') return;
    const bytes = Buffer.from(text);
    if (!textRange) return bytes;
    const { startUtf8, endUtf8 } = textRange;
    if (!Number.isSafeInteger(startUtf8) || !Number.isSafeInteger(endUtf8) ||
        startUtf8 < 0 || endUtf8 > bytes.length || endUtf8 <= startUtf8) return;
    return bytes.subarray(startUtf8, endUtf8);
  };
}
