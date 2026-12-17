import { randomUUID } from 'node:crypto';
import { fail, hashValue, HostStorageError } from './files.mjs';

export const invalid = (message) => fail('HOST_INVALID_INPUT', message, 400);
export function conflict(message, publicCode) {
  const error = new HostStorageError('HOST_CONFLICT', message, 409);
  if (publicCode) error.publicCode = publicCode;
  throw error;
}
export const forbidden = () =>
  fail('HOST_FORBIDDEN', 'The current subject and target binding do not authorize this operation.', 403);
export const unavailable = () => fail('HOST_NOT_FOUND', 'The requested record is unavailable.', 404);

export function id(value, field = 'identifier') {
  if (
    typeof value !== 'string' ||
    !value.length ||
    value.length > 512 ||
    value.trim() !== value ||
    /[\x00-\x1f\x7f]/.test(value)
  ) {
    invalid('Invalid ' + field + '.');
  }
  return value;
}

export function string(value, field, max = 16384) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > max || value.includes('\0'))
    invalid('Invalid ' + field + '.');
  return value;
}

export function pageSize(limit = 100) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) invalid('The page size must be between 1 and 1000.');
  return limit;
}

const secretField =
  /^(?:apiKey|api_key|authorization|password|accessToken|access_token|refreshToken|bearerToken|secret|token|prompt)$/i;
export function json(value, max = 65536) {
  let count = 0;
  function visit(item, depth) {
    if (depth > 24 || ++count > 15000) invalid('The structured record is too complex.');
    if (
      item === null ||
      typeof item === 'boolean' ||
      typeof item === 'string' ||
      (typeof item === 'number' && Number.isFinite(item))
    )
      return item;
    if (Array.isArray(item)) return item.map((child) => visit(child, depth + 1));
    if (typeof item !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(item)))
      invalid('The record must contain JSON values.');
    const fields = Object.keys(item)
      .sort()
      .map((key) => {
        if (secretField.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key))
          invalid('The record contains a disallowed field.');
        return [key, visit(item[key], depth + 1)];
      });
    return Object.fromEntries(fields);
  }
  const result = JSON.stringify(visit(value, 0));
  if (Buffer.byteLength(result) > max) invalid('The persistent record is too large.');
  return result;
}

export function uniqueIds(value, name) {
  if (!Array.isArray(value) || value.length > 128) invalid('Invalid ' + name + ' collection.');
  const ids = value.map((x) => id(x, name));
  if (new Set(ids).size !== ids.length) invalid('Duplicate ' + name + '.');
  return ids;
}

export function createAttentionRequestId(grantId, issuedAtMs = Date.now(), nonce = randomUUID()) {
  id(grantId, 'grantId');
  if (
    grantId.includes(':') ||
    !Number.isSafeInteger(issuedAtMs) ||
    issuedAtMs < 0 ||
    typeof nonce !== 'string' ||
    !/^[A-Za-z0-9_-]{1,160}$/.test(nonce)
  )
    invalid('Invalid immutable Attention identity.');
  return grantId + ':' + issuedAtMs + ':' + nonce;
}

export function attentionIssuedAt(requestId, grantId) {
  id(requestId, 'requestId');
  const [originalGrant, time, nonce, extra] = requestId.split(':');
  const ms = Number(time);
  if (
    originalGrant !== grantId ||
    extra !== undefined ||
    typeof nonce !== 'string' ||
    !/^[A-Za-z0-9_-]{1,160}$/.test(nonce) ||
    !Number.isSafeInteger(ms) ||
    ms < 0 ||
    String(ms) !== time
  )
    invalid('The Attention request ID must bind its original grant, issue time and nonce.');
  return ms;
}

export function endpoint(value) {
  string(value, 'baseURL', 2048);
  let url;
  try {
    url = new URL(value);
  } catch {
    invalid('The model endpoint must be an explicit URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    invalid('A model endpoint must be HTTP(S) and contain no credential, query, or fragment.');
  }
  return value;
}

export function managementResult(db, scope, key, input, write) {
  id(key, 'operationKey');
  const digest = hashValue(json(input));
  const prior = db
    .prepare('SELECT digest,result FROM managementOps WHERE scope=? AND operationKey=?')
    .get(scope, key);
  if (prior) {
    if (prior.digest !== digest)
      conflict('The operation key is already bound to a different action or parameters.', 'IDEMPOTENCY_CONFLICT');
    return JSON.parse(prior.result);
  }
  const value = write();
  db.prepare('INSERT INTO managementOps VALUES(?,?,?,?)').run(scope, key, digest, json(value));
  return value;
}
