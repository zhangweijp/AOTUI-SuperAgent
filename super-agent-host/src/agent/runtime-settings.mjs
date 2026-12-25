import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hashValue } from '../storage/files.mjs';
import { apiError } from '../human-api/http.mjs';

export const RUNTIME_SETTINGS_LIMITS = Object.freeze({
  maxConcurrentRuns: Object.freeze({ min: 1, max: 16, default: 2 }),
  maxWorkers: Object.freeze({ min: 2, max: 64, default: 6 }),
  idleTimeoutSeconds: Object.freeze({ min: 10, max: 600, default: 30 }),
});

const ALLOWED_KEYS = new Set([
  'operationKey',
  'expectedRevision',
  'revision',
  'maxConcurrentRuns',
  'maxWorkers',
  'idleTimeoutSeconds',
]);

function defaultSettings() {
  return {
    revision: 0,
    maxConcurrentRuns: RUNTIME_SETTINGS_LIMITS.maxConcurrentRuns.default,
    maxWorkers: RUNTIME_SETTINGS_LIMITS.maxWorkers.default,
    idleTimeoutSeconds: RUNTIME_SETTINGS_LIMITS.idleTimeoutSeconds.default,
  };
}

function validateValues(input) {
  const result = {};
  for (const [key, bounds] of Object.entries(RUNTIME_SETTINGS_LIMITS)) {
    const value = input?.[key];
    if (!Number.isSafeInteger(value) || value < bounds.min || value > bounds.max) {
      throw apiError(
        'VALIDATION_ERROR',
        `${key} must be an integer between ${bounds.min} and ${bounds.max}.`,
      );
    }
    result[key] = value;
  }
  if (result.maxWorkers < result.maxConcurrentRuns) {
    throw apiError(
      'VALIDATION_ERROR',
      'maxWorkers must be greater than or equal to maxConcurrentRuns.',
    );
  }
  return result;
}

function writeAtomic(file, content) {
  const tmp = join(dirname(file), `.runtime-settings-${randomUUID()}.tmp`);
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, content, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  } finally {
    if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
  }
}

export function createRuntimeSettings({ root, scheduler, store, events }) {
  const file = join(root, 'runtime-settings.json');
  const receipts = new Map();
  let state = defaultSettings();
  let corruptedError = null;

  function loadFromDisk() {
    let raw;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        corruptedError = null;
        return;
      }
      corruptedError = apiError('STORAGE_UNAVAILABLE', 'Unable to read runtime-settings.json.');
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Expected JSON object.');
      }
      if (!Number.isSafeInteger(parsed.revision) || parsed.revision < 0) {
        throw new Error('Invalid revision.');
      }
      const values = validateValues(parsed);
      state = { revision: parsed.revision, ...values };
      corruptedError = null;
    } catch {
      corruptedError = apiError(
        'STORAGE_UNAVAILABLE',
        'runtime-settings.json is corrupted; refusing to overwrite automatically.',
      );
    }
  }

  loadFromDisk();

  function assertHealthy() {
    if (corruptedError) throw corruptedError;
  }

  function snapshot() {
    return {
      revision: state.revision,
      maxConcurrentRuns: state.maxConcurrentRuns,
      maxWorkers: state.maxWorkers,
      idleTimeoutSeconds: state.idleTimeoutSeconds,
      limits: RUNTIME_SETTINGS_LIMITS,
      capacity: scheduler?.capacity?.() ?? {
        maxConcurrentRuns: state.maxConcurrentRuns,
        activeRuns: 0,
        queuedRuns: 0,
        maxWorkers: state.maxWorkers,
        activeWorkers: 0,
        hotIdleWorkers: 0,
        overCapacity: false,
      },
    };
  }

  return {
    initialValues() {
      return {
        maxConcurrentRuns: state.maxConcurrentRuns,
        maxWorkers: state.maxWorkers,
        idleTimeoutMs: state.idleTimeoutSeconds * 1000,
      };
    },
    get() {
      assertHealthy();
      return snapshot();
    },
    save(body) {
      assertHealthy();
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw apiError('VALIDATION_ERROR', 'Invalid runtime settings payload.');
      }
      for (const key of Object.keys(body)) {
        if (!ALLOWED_KEYS.has(key)) {
          throw apiError('VALIDATION_ERROR', `Unsupported runtime setting field: ${key}.`);
        }
      }
      const expectedRevision = body.expectedRevision ?? body.revision;
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw apiError('VALIDATION_ERROR', 'A valid expectedRevision integer is required.');
      }
      const values = validateValues(body);
      const operationKey = body.operationKey;
      const digest = hashValue({ expectedRevision, ...values });
      if (operationKey !== undefined) {
        const prior = receipts.get(operationKey);
        if (prior) {
          if (prior.digest !== digest) {
            throw apiError('IDEMPOTENCY_CONFLICT', 'The operation key is bound to different runtime settings.');
          }
          return prior.result;
        }
      }
      if (expectedRevision !== state.revision) {
        throw apiError('REVISION_CONFLICT', 'Runtime settings changed; reload and try again.');
      }
      const next = { revision: state.revision + 1, ...values };
      try {
        writeAtomic(file, JSON.stringify(next, null, 2) + '\n');
      } catch (error) {
        if (error?.code && ['VALIDATION_ERROR', 'REVISION_CONFLICT', 'IDEMPOTENCY_CONFLICT'].includes(error.code)) {
          throw error;
        }
        throw apiError('STORAGE_UNAVAILABLE', 'Failed to persist runtime-settings.json.');
      }
      state = next;
      scheduler?.updateRuntimeSettings?.({
        maxConcurrentRuns: state.maxConcurrentRuns,
        maxWorkers: state.maxWorkers,
        idleTimeoutMs: state.idleTimeoutSeconds * 1000,
      });
      if (events && store?.listAgents) {
        const tenants = new Set(store.listAgents().map(agent => agent.tenantId).filter(Boolean));
        for (const tenantId of tenants) {
          events.invalidate(tenantId, ['governance_host']);
        }
      }
      const result = snapshot();
      if (operationKey !== undefined) {
        if (receipts.size >= 256) receipts.delete(receipts.keys().next().value);
        receipts.set(operationKey, { digest, result });
      }
      return result;
    },
  };
}
