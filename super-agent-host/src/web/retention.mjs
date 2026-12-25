// Generated from DeepSeek Harness 9e7a095561 by scripts/generate-web-spill.mjs. MIT, see LICENSES.txt.

// ../../open_source/deepseek-harness/packages/spill/spill-policy/src/retention.ts
function textSlice(text, length, tail) {
  let cut = tail ? text.length - length : length;
  const previous = text.charCodeAt(cut - 1);
  const current = text.charCodeAt(cut);
  if (previous >= 55296 && previous <= 56319 && current >= 56320 && current <= 57343) {
    cut += tail ? 1 : -1;
  }
  return tail ? text.slice(cut) : text.slice(0, cut);
}
function fitText(text, budget, tail, price) {
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidate = textSlice(text, middle, tail);
    if (candidate.length === 0 || price({ type: "text", text: candidate }) <= budget) low = middle;
    else high = middle - 1;
  }
  return textSlice(text, low, tail);
}
function retainContent(content, budget, price) {
  const head = [];
  const tail = [];
  let first = 0;
  let last = content.length - 1;
  let headCharacters = 0;
  let remaining = Math.ceil(budget / 2);
  while (first <= last) {
    const block = content[first];
    const cost = price(block);
    if (cost <= remaining) {
      head.push(block);
      remaining -= cost;
      first++;
      continue;
    }
    if (block.type === "text") {
      const text = fitText(block.text, remaining, false, price);
      headCharacters = text.length;
      if (text.length > 0) head.push({ type: "text", text });
    }
    break;
  }
  remaining = Math.floor(budget / 2);
  while (last >= first) {
    const original = content[last];
    const block = last === first && original.type === "text" ? { type: "text", text: original.text.slice(headCharacters) } : original;
    const cost = price(block);
    if (cost <= remaining) {
      tail.push(block);
      remaining -= cost;
      last--;
      continue;
    }
    if (block.type === "text") {
      const text = fitText(block.text, remaining, true, price);
      if (text.length > 0) tail.push({ type: "text", text });
    }
    break;
  }
  tail.reverse();
  const bytes = (blocks) => blocks.reduce(
    (total, block) => total + (block.type === "text" ? Buffer.byteLength(block.text, "utf8") : 0),
    0
  );
  const images = (blocks) => blocks.filter((block) => block.type === "image").length;
  return {
    head,
    tail,
    omittedBytes: bytes(content) - bytes(head) - bytes(tail),
    omittedImages: images(content) - images(head) - images(tail)
  };
}

// ../../open_source/deepseek-harness/packages/util/output-retention/src/index.ts
var encoder = new TextEncoder();
var decoder = new TextDecoder();
function describeOmitted(omitted, unit) {
  switch (omitted.kind) {
    case "none":
      return "";
    case "exact":
      return `Omitted ${omitted.count} ${unit}.`;
    case "unknown":
      return `More ${unit} were omitted.`;
  }
}

// ../../open_source/deepseek-harness/packages/spill/spill-policy/src/notice.ts
var OPEN = "(";
var CLOSE = ")";
var LOCATION = " Full formatted result stored at: ";
var GUIDANCE_SEPARATOR = ". ";
var EXACT_OMISSION = describeOmitted({ kind: "exact", count: 0 }, "bytes");
var COUNT_OFFSET = EXACT_OMISSION.indexOf("0");
var COUNT_SUFFIX = EXACT_OMISSION.slice(COUNT_OFFSET + 1);
function formatSpillNotice(omitted, ref, images = 0) {
  const imageNotice = images > 0 ? ` Omitted ${images} images.` : "";
  return `${OPEN}${describeOmitted(omitted, "bytes")}${imageNotice}${LOCATION}${ref.locator}${GUIDANCE_SEPARATOR}${ref.retrievalHint}${CLOSE}`;
}
export {
  formatSpillNotice,
  retainContent
};
