#!/usr/bin/env node
/**
 * Full-stack i18n guard:
 * 1) Verifies exact key parity and non-empty values across zh-CN / en-US in:
 *    - apps/human-console/src/renderer/i18n/locales
 *    - apps/human-console/src/shared/i18n/main-messages
 *    - super-agent-host/src/i18n/locales
 *    - apps/office-app/src/i18n/locales (if present)
 * 2) Verifies {{var}} interpolation placeholder and <tag>...</tag> markup parity.
 * 3) Scans scoped user-facing source files for hardcoded CJK strings.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const errors = [];

const CJK_RE = /[\u4e00-\u9fff]/;
const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
const TAG_RE = /<\/?([a-zA-Z0-9_]+)\s*\/?>/g;

function flattenObject(obj, prefix = '', out = new Map()) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenObject(v, key, out);
    } else {
      out.set(key, v);
    }
  }
  return out;
}

function extractPlaceholders(str) {
  const vars = new Set();
  for (const m of str.matchAll(PLACEHOLDER_RE)) vars.add(m[1]);
  return [...vars].sort().join(',');
}

function extractTags(str) {
  const tags = new Map();
  for (const m of str.matchAll(TAG_RE)) {
    const tag = m[1];
    tags.set(tag, (tags.get(tag) ?? 0) + 1);
  }
  return [...tags.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}:${v}`).join(',');
}

function isPluralKey(key) {
  return /_(zero|one|two|few|many|other)$/.test(key);
}

function pluralBase(key) {
  return key.replace(/_(zero|one|two|few|many|other)$/, '');
}

const INTENTIONALLY_EMPTY_KEYS = new Set([
  'renderer:status.json:blocking.none.chiefBar',
]);

function checkJsonPair(label, basePath, targetPath) {
  if (!existsSync(basePath)) {
    errors.push(`[missing-base] ${label}: ${relative(root, basePath)}`);
    return;
  }
  if (!existsSync(targetPath)) {
    errors.push(`[missing-target] ${label}: ${relative(root, targetPath)}`);
    return;
  }
  const baseMap = flattenObject(JSON.parse(readFileSync(basePath, 'utf8')));
  const targetMap = flattenObject(JSON.parse(readFileSync(targetPath, 'utf8')));

  const basePluralBases = new Set([...baseMap.keys()].filter(isPluralKey).map(pluralBase));
  const targetPluralBases = new Set([...targetMap.keys()].filter(isPluralKey).map(pluralBase));

  for (const [key, val] of baseMap.entries()) {
    if (INTENTIONALLY_EMPTY_KEYS.has(`${label}:${key}`)) {
      if (val !== '' || targetMap.get(key) !== '') {
        errors.push(`[expected-empty] ${label} "${key}" must remain empty in both locales`);
      }
      continue;
    }
    if (typeof val !== 'string' || val.length === 0) {
      errors.push(`[empty-base] ${label} ${key}`);
      continue;
    }
    const hasExact = targetMap.has(key);
    const hasPluralMatch = targetPluralBases.has(pluralBase(key));
    if (!hasExact && !hasPluralMatch) {
      errors.push(`[missing-key] ${label} missing "${key}" in ${relative(root, targetPath)}`);
      continue;
    }
    if (hasExact) {
      const targetVal = targetMap.get(key);
      if (typeof targetVal !== 'string' || targetVal.length === 0) {
        errors.push(`[empty-target] ${label} "${key}" in ${relative(root, targetPath)}`);
        continue;
      }
      if (extractPlaceholders(val) !== extractPlaceholders(targetVal)) {
        errors.push(
          `[placeholder-mismatch] ${label} "${key}": base={${extractPlaceholders(val)}} target={${extractPlaceholders(targetVal)}}`,
        );
      }
      if (extractTags(val) !== extractTags(targetVal)) {
        errors.push(
          `[tag-mismatch] ${label} "${key}": base={${extractTags(val)}} target={${extractTags(targetVal)}}`,
        );
      }
    }
  }

  for (const key of targetMap.keys()) {
    if (baseMap.has(key)) continue;
    if (isPluralKey(key) && (baseMap.has(pluralBase(key)) || basePluralBases.has(pluralBase(key)))) {
      const targetVal = targetMap.get(key);
      const baseVal = baseMap.get(pluralBase(key));
      if (typeof baseVal === 'string' && typeof targetVal === 'string') {
        if (extractPlaceholders(baseVal) !== extractPlaceholders(targetVal)) {
          errors.push(
            `[placeholder-mismatch] ${label} "${key}": base={${extractPlaceholders(baseVal)}} target={${extractPlaceholders(targetVal)}}`,
          );
        }
      }
      continue;
    }
    errors.push(`[orphan-key] ${label} extra "${key}" in ${relative(root, targetPath)}`);
  }
}

// 1) Renderer namespace JSON parity
const rendererLocalesDir = join(root, 'apps/human-console/src/renderer/i18n/locales');
if (existsSync(join(rendererLocalesDir, 'zh-CN'))) {
  const files = readdirSync(join(rendererLocalesDir, 'zh-CN')).filter((f) => f.endsWith('.json')).sort();
  for (const file of files) {
    checkJsonPair(
      `renderer:${file}`,
      join(rendererLocalesDir, 'zh-CN', file),
      join(rendererLocalesDir, 'en-US', file),
    );
  }
}

// 2) Electron Main JSON parity
checkJsonPair(
  'main-messages',
  join(root, 'apps/human-console/src/shared/i18n/main-messages/zh-CN.json'),
  join(root, 'apps/human-console/src/shared/i18n/main-messages/en-US.json'),
);

// 3) Host JSON parity (once created)
const hostZh = join(root, 'super-agent-host/src/i18n/locales/zh-CN.json');
const hostEn = join(root, 'super-agent-host/src/i18n/locales/en-US.json');
if (existsSync(hostZh) || existsSync(hostEn)) {
  checkJsonPair('host', hostZh, hostEn);
}

// 4) Office TS locale parity (once created)
const officeZhTs = join(root, 'apps/office-app/src/i18n/locales/zh-CN.ts');
const officeEnTs = join(root, 'apps/office-app/src/i18n/locales/en-US.ts');
if (existsSync(officeZhTs) || existsSync(officeEnTs)) {
  if (!existsSync(officeZhTs) || !existsSync(officeEnTs)) {
    errors.push('[missing-office-locale] Both zh-CN.ts and en-US.ts must exist under apps/office-app/src/i18n/locales');
  } else {
    const extractTsKeys = (filePath) => {
      const src = readFileSync(filePath, 'utf8');
      const keys = new Map();
      const re = /^\s*(?:'([^']+)'|"([^"]+)"|([a-zA-Z0-9_]+))\s*:\s*(?:'((?:\\'|[^'])*)'|"((?:\\"|[^"])*)"|`((?:\\`|[^`])*)`)/gm;
      for (const m of src.matchAll(re)) {
        const key = m[1] ?? m[2] ?? m[3];
        const val = m[4] ?? m[5] ?? m[6] ?? '';
        if (key) keys.set(key, val);
      }
      return keys;
    };
    const bMap = extractTsKeys(officeZhTs);
    const tMap = extractTsKeys(officeEnTs);
    for (const [k, v] of bMap.entries()) {
      if (!tMap.has(k)) errors.push(`[missing-key] office-app missing "${k}" in en-US.ts`);
      else if (extractPlaceholders(v) !== extractPlaceholders(tMap.get(k))) {
        errors.push(`[placeholder-mismatch] office-app "${k}": base={${extractPlaceholders(v)}} target={${extractPlaceholders(tMap.get(k))}}`);
      }
    }
    for (const k of tMap.keys()) {
      if (!bMap.has(k)) errors.push(`[orphan-key] office-app extra "${k}" in en-US.ts`);
    }
  }
}

// 5) Hardcoded CJK scan in scoped user-facing files
const HARDCODED_ALLOWLIST = new Set([
  // Explicit per-user-decision #4 exclusions (seeded defaults & search aliases)
  'apps/human-console/src/renderer/features/onboarding/model-settings.ts',
  'apps/human-console/src/renderer/services/fixture-client.ts',
  // Intentional locale native name in registry
  'apps/human-console/src/shared/i18n/locales.ts',
]);

// Narrow line-level allowlist for model-settings.ts after migrating its UI errors
const MODEL_SETTINGS_ALLOWED_LINES = [
  /overview:\s*'理解用户目标/,
  /moonshotai:\s*'/,
  /'kimi-coding':\s*'/,
  /zai:\s*'/,
  /compatible:\s*'/,
];

function stripLineComment(line) {
  const trimmed = line.trim();
  if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return '';
  return line
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
}

function scanDirectoryForCjk(dir, exts, excludePred) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      scanDirectoryForCjk(full, exts, excludePred);
      continue;
    }
    if (!exts.has(extname(entry))) continue;
    const rel = relative(root, full).replaceAll('\\', '/');
    if (excludePred(rel)) continue;
    const lines = readFileSync(full, 'utf8').split('\n');
    let inBlockComment = false;
    lines.forEach((rawLine, idx) => {
      const trimmed = rawLine.trim();
      if (inBlockComment) {
        if (trimmed.includes('*/')) inBlockComment = false;
        return;
      }
      if (trimmed.startsWith('/*') && !trimmed.includes('*/')) {
        inBlockComment = true;
        return;
      }
      const line = stripLineComment(rawLine);
      if (!CJK_RE.test(line)) return;
      if (rel === 'apps/human-console/src/renderer/features/onboarding/model-settings.ts') {
        if (MODEL_SETTINGS_ALLOWED_LINES.some((re) => re.test(line))) return;
      }
      // Skip pure inline trailing comments after code when CJK only appears after //
      const beforeInlineComment = line.split('//')[0];
      if (!CJK_RE.test(beforeInlineComment)) return;
      errors.push(`[hardcoded-cjk] ${rel}:${idx + 1}: ${trimmed.slice(0, 120)}`);
    });
  }
}

const sourceExts = new Set(['.ts', '.tsx', '.mjs', '.js']);
scanDirectoryForCjk(
  join(root, 'apps/human-console/src'),
  sourceExts,
  (rel) =>
    rel.includes('/i18n/locales/') ||
    rel.includes('/i18n/main-messages/') ||
    rel.endsWith('.test.ts') ||
    rel.endsWith('.test.tsx') ||
    (HARDCODED_ALLOWLIST.has(rel) &&
      rel !== 'apps/human-console/src/renderer/features/onboarding/model-settings.ts'),
);

if (existsSync(hostZh)) {
  scanDirectoryForCjk(
    join(root, 'super-agent-host/src'),
    sourceExts,
    (rel) => rel.includes('/i18n/') || rel.endsWith('.test.mjs'),
  );
}

const officeI18n = join(root, 'apps/office-app/src/i18n/index.ts');
if (existsSync(officeI18n)) {
  const officeScoped = [
    'apps/office-app/src/service/app-requests.ts',
    'apps/office-app/src/service/executor-transfer.ts',
    'apps/office-app/src/service/router-handoff.ts',
    'apps/office-app/src/service/department-work.ts',
    'apps/office-app/src/service/tasks.ts',
  ];
  for (const rel of officeScoped) {
    const full = join(root, rel);
    if (!existsSync(full)) continue;
    const lines = readFileSync(full, 'utf8').split('\n');
    lines.forEach((rawLine, idx) => {
      const line = stripLineComment(rawLine).split('//')[0];
      if (CJK_RE.test(line)) {
        errors.push(`[hardcoded-cjk] ${rel}:${idx + 1}: ${rawLine.trim().slice(0, 120)}`);
      }
    });
  }
}

if (errors.length > 0) {
  console.error(`[check:i18n] FAILED (${errors.length} issue${errors.length === 1 ? '' : 's'}):`);
  for (const err of errors.slice(0, 80)) {
    console.error(`  - ${err}`);
  }
  if (errors.length > 80) {
    console.error(`  ... and ${errors.length - 80} more`);
  }
  process.exit(1);
}

console.log('[check:i18n] PASS — full key parity, placeholder parity, zero hardcoded CJK in scoped files.');
