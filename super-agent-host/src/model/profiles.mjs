import { catalogRoute } from './provider-catalog.mjs';
import { defaultEffort, reasoningLevels } from './reasoning.mjs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { constants, renameSync, lstatSync, mkdirSync, openSync, closeSync, readFileSync, fstatSync, fsyncSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const maxSecretBytes = 32 * 1024;

function invalid(code) {
  return Object.assign(new Error(code === 'CREDENTIAL_UNAVAILABLE' ? 'The configured model credential is unavailable.' : 'Invalid model profile configuration.'), { code });
}

function readPrivateFile(path) {
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(descriptor);
    if (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid() || (file.mode & 0o077) || file.size > maxSecretBytes) throw invalid('CREDENTIAL_UNAVAILABLE');
    return readFileSync(descriptor, 'utf8');
  } finally {
    closeSync(descriptor);
  }
}

export function modelEndpoint(value) {
  let url;
  try { url = new URL(value); } catch { throw invalid('VALIDATION_ERROR'); }
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || /[?#]/.test(url.href)) throw invalid('VALIDATION_ERROR');
  return url.href.replace(/\/$/, '');
}

export const modelCredentialRef = operationKey => 'key-' + createHash('sha256').update(operationKey).digest('hex');

export function modelKeyFiles(dataDir) {
  const root = join(dataDir, 'model-credentials');
  mkdirSync(root, { mode: 0o700, recursive: true });
  const folder = lstatSync(root);
  if (!folder.isDirectory() || folder.uid !== process.getuid() || (folder.mode & 0o077)) throw invalid('CREDENTIAL_UNAVAILABLE');
  const filename = (ref) => {
    if (typeof ref !== 'string' || !/^key-[a-f0-9]{64}$/.test(ref)) throw invalid('CREDENTIAL_UNAVAILABLE');
    return join(root, ref);
  };
  return {
    put(operationKey, secret) {
      if (typeof operationKey !== 'string' || !operationKey.length || typeof secret !== 'string' || !secret.length || secret.trim() !== secret || /[\x00-\x1f\x7f]/.test(secret) || Buffer.byteLength(secret) > maxSecretBytes) throw invalid('VALIDATION_ERROR');
      const ref = modelCredentialRef(operationKey);
      const target = filename(ref);
      // The paired Host ownership lock and the synchronous main-thread writer serialize profile changes.
      if (lstatSync(target, { throwIfNoEntry: false })) {
        const previous = Buffer.from(readPrivateFile(target));
        const candidate = Buffer.from(secret);
        if (previous.length !== candidate.length || !timingSafeEqual(previous, candidate)) {
          throw Object.assign(new Error('The operation key was used for different credentials.'), { code: 'IDEMPOTENCY_CONFLICT' });
        }
        return ref;
      }
      const temp = join(root, '.' + randomBytes(20).toString('hex'));
      const descriptor = openSync(temp, 'wx', 0o600);
      try {
        try { writeFileSync(descriptor, secret); fsyncSync(descriptor); } finally { closeSync(descriptor); }
        renameSync(temp, target);
      } finally { if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp); }
      const directory = openSync(root, 'r');
      try { fsyncSync(directory); } finally { closeSync(directory); }
      return ref;
    },
    resolve(ref) {
      try { return readPrivateFile(filename(ref)); } catch { throw invalid('CREDENTIAL_UNAVAILABLE'); }
    },
    switchLimits(source,target) {
      try {
        const rows=JSON.parse(readPrivateFile(join(dataDir,'model-switch-limits.json')));
        const matches=rows.filter(r=>r.sourceProfileId===source.profileId && r.targetProfileId===target.profileId);
        if (matches.length!==1) return null;
        const row=matches[0];
        const {contextWindow,maxInputTokens,maxOutputTokens,validUntilMs}=row;
        if (Object.keys(row).length!==14 || row.wirePolicy!=='same-recipient-compatible-chat-tools-utf8-v1' ||
            row.providerId!=='compatible' || source.providerId!==row.providerId || target.providerId!==row.providerId ||
            row.baseURL!==source.baseURL || row.baseURL!==target.baseURL ||
            row.sourceRevision!==source.revision || row.targetRevision!==target.revision ||
            row.sourceModelId!==source.modelId || row.targetModelId!==target.modelId ||
            ![contextWindow,maxInputTokens,maxOutputTokens,validUntilMs].every(v=>Number.isSafeInteger(v)&&v>0) ||
            validUntilMs<=Date.now() || maxOutputTokens>=contextWindow) return null;
        const credential=this.resolve(source.credentialRef);
        if (!credential || credential!==this.resolve(target.credentialRef) ||
            row.credentialSha256!==createHash('sha256').update(credential).digest('hex')) return null;
        return {contextWindow,maxInputTokens,maxOutputTokens,validUntilMs,
          proofDigest:createHash('sha256').update(JSON.stringify(row)).digest('hex')};
      } catch {return null;}
    },
    handoffLimits(profile) {
      try {
        const record = JSON.parse(readPrivateFile(join(dataDir, 'model-handoff-limits.json')));
        const { contextWindow, maxInputTokens, maxOutputTokens, validUntilMs } = record;
        if (Object.keys(record).length !== 10 || record.wirePolicy !== 'compatible-chat-utf8-total-v1' ||
            profile.providerId !== 'compatible' || record.providerId !== profile.providerId ||
            record.profileId !== profile.profileId || record.configurationRevision !== profile.revision ||
            record.modelId !== profile.modelId || record.baseURL !== profile.baseURL ||
            ![contextWindow,maxInputTokens,maxOutputTokens,validUntilMs].every(v => Number.isSafeInteger(v) && v > 0) ||
            validUntilMs <= Date.now() || maxOutputTokens >= contextWindow) return null;
        return { contextWindow, maxInputTokens, maxOutputTokens, validUntilMs };
      } catch { return null; }
    },
    available(ref) {
      try { return this.resolve(ref).length > 0; } catch { return false; }
    },
    remove(ref) {
      const target = filename(ref);
      if (lstatSync(target, { throwIfNoEntry: false })) {
        unlinkSync(target);
        const directory = openSync(root, 'r');
        try { fsyncSync(directory); } finally { closeSync(directory); }
      }
    },
  };
}

/** Explicit local test input only. Never load a dotenv file into the daemon environment. */
export function readFreeTestCredential(file) {
  let source;
  try { source = readPrivateFile(file); } catch { throw invalid('CREDENTIAL_UNAVAILABLE'); }
  const entries = source.split(/\r?\n/).filter(line => /^\s*OPENROUTER_API_KEY\s*=/.test(line));
  if (entries.length !== 1) throw invalid('CREDENTIAL_UNAVAILABLE');
  let value = entries[0].slice(entries[0].indexOf('=') + 1).trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
  if (!value || /[\s\x00-\x1f]/.test(value)) throw invalid('CREDENTIAL_UNAVAILABLE');
  return value;
}

export function publicProfile(record, vault) {
  const efforts=reasoningLevels(record), defaultLevel=defaultEffort(record);
  const route=catalogRoute(record.providerId);
  const modelName=route?.url===record.baseURL && route?.models.find(m=>m.id===record.modelId)?.name;
  return { ...(record.reasoningEfforts!==undefined && {reasoningEfforts:record.reasoningEfforts}),
    ...(efforts.length && {reasoningLevels:efforts}), ...(defaultLevel && {defaultEffort:defaultLevel}), ...(modelName && {modelName}), profileId: record.profileId, label: record.label ?? record.modelId, providerId: record.providerId,
    ...(Number.isSafeInteger(record.revision) && record.revision>0 && {configurationRevision:record.revision}),
    modelId: record.modelId, baseURL: record.baseURL, status: vault.available(record.credentialRef) ? 'valid' : 'invalid_or_revoked', updatedAt: record.updatedAt };
}
