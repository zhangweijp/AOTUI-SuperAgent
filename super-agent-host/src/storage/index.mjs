import Database from 'better-sqlite3';
import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, constants, copyFileSync, fsyncSync, lstatSync, mkdtempSync, openSync, readSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { awaitParentLaunch, confirmRegistration } from '../launcher/protocol.mjs';
import { checkpointMethods } from './checkpoints.mjs';
import { createObservationRecorder, watchdogService } from './watchdog.mjs';
import { attentionMethods } from './attention.mjs';
import {
  assertLocalFilesystem,
  assertSpaceStillOwned,
  checkSQLiteRuntime,
  createPrivateDirectory,
  fail,
  fileIdentity,
  hashValue,
  HostStorageError,
  inspectSpace,
  names,
  requireCanonical,
  statPrivate,
  protectDatabaseFiles,
  readRecord,
  sameIdentity,
  writeRecordOnce,
} from './files.mjs';
import { journalMethods, migrateProviderRetries } from './journal.mjs';
import { recoverPredecessors, recoveryMethods } from './recovery.mjs';
import { registryMethods } from './registry.mjs';
import { autonomousStaffingMethods } from './autonomous-staffing.mjs';
import { resourceMethods } from './resources.mjs';
import { runtimeReceiptMethods } from './runtime-receipts.mjs';
import { lockSchema, mainSchema, schemaVersion, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11 } from './schema.mjs';

export { HostStorageError } from './files.mjs';
export { createAttentionRequestId } from './validation.mjs';

const ownerKey = Symbol.for('@aotui/super-agent-host/unique-owner/v1');
function processOwner() {
  if (!Object.hasOwn(process, ownerKey))
    Object.defineProperty(process, ownerKey, { value: { opening: false, ownsOrOwned: false } });
  return process[ownerKey];
}
const value = (db, pragma) => db.pragma(pragma, { simple: true });
function requirePragma(db, pragma, expected) {
  if (value(db, pragma) !== expected)
    fail(
      'HOST_SQLITE_CONFIGURATION',
      'SQLite did not establish the required ' + pragma.split(' ')[0] + ' setting.',
    );
}
function configureLock(db, fresh) {
  requirePragma(db, 'busy_timeout', 0);
  requirePragma(db, fresh ? 'journal_mode = DELETE' : 'journal_mode', 'delete');
  db.pragma('synchronous = FULL');
  requirePragma(db, 'synchronous', 2);
}
function configureMain(db, fresh) {
  // This must be the *first* statement. In WAL mode, entering EXCLUSIVE
  // after the first WAL access cannot establish this connection's ownership.
  requirePragma(db, 'locking_mode = EXCLUSIVE', 'exclusive');
  requirePragma(db, fresh ? 'journal_mode = WAL' : 'journal_mode', 'wal');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = FULL');
  if (process.platform === 'darwin') db.pragma('fullfsync = ON');
  requirePragma(db, 'foreign_keys', 1);
  requirePragma(db, 'synchronous', 2);
  requirePragma(db, 'busy_timeout', 0);
}
function schemaHash(db) {
  return hashValue(
    db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all(),
  );
}
const mainHashes = {
  1: '08c85d99e328273181088e14c0f4766c3e6cb0740856898c85bfb2d223644b5a',
  2: '06a559bc51270a87a0d92bf6b4783b90352c09052b029f66eafd839d3105b160',
  3: '23c13262dd5f0ff90d312f0abaa31e529f7cb6a0e6b28b5ed430a5846aa09051',
  4: 'fcac581e9245ea20eee4113d0aa759ae41f9fdf5c4285afd0d938de55c257451',
  5: '7958f790fdedc670d2f34b480707f955b4d12f4c6b15e0421d8fe33403beadc7',
  6: '43583a72f3309cc98f8b8060fc8822d3b037da2c3fba63af4c042c54d5a762a4',
  7: 'ea02e51b8ca22a3584d2e67e18927fa72ee46ba58d4a38c736a5a577e9bb1100',
  8: '590cf791e3dc86b9974e068095bb2cd85e14a10702f1fd4ce3d77260a6e936d4',
  9: '4a98bf8d39e403f38f55e3d541168840a40b58fc1a24b8f5598c55b6e8713a3a',
  10: '9d815273746bb9a0bb9340619700307c1a40f6a9c01a9e4b4abc53e373fa32e1',
  11: 'b9377b5660fb5490dd52fef5a356b538ca86e5d33001554b86f80799ad9bb4ad',
};
const migrations = [null, null, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11];
const currentVersion = migrations.length - 1;
function verifySchema(db, expected, version = schemaVersion) {
  requirePragma(db, 'user_version', version);
  if (
    schemaHash(db) !== expected ||
    value(db, 'quick_check(1)') !== 'ok' ||
    db.pragma('foreign_key_check').length
  ) {
    fail(
      'HOST_SCHEMA_MISMATCH',
      'The database schema or consistency check does not match the provisioned data space.',
    );
  }
}
function initializeDatabase(path, ddl, pairing, setup, lock) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  const db = new Database(path, { fileMustExist: true, timeout: 0 });
  try {
    setup(db, true);
    db.transaction(() => {
      db.exec(ddl);
      if (lock) db.prepare('INSERT INTO pairing VALUES(1,?,?)').run(pairing.spaceId, pairing.pairId);
      else db.prepare('INSERT INTO hostMeta VALUES(1,?,?,0,0)').run(pairing.spaceId, pairing.pairId);
      if (!lock) db.exec(migrations.slice(2).join(''));
      db.pragma('user_version = ' + (lock ? 1 : currentVersion));
    }).exclusive();
    const hash = schemaHash(db);
    verifySchema(db, lock ? hash : mainHashes[currentVersion], lock ? 1 : currentVersion);
    return hash;
  } finally {
    db.close();
  }
}

function readFilePrefix(path, length) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const buffer = Buffer.alloc(length);
    const bytesRead = readSync(fd, buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

function inspectSqliteReadOnly(dbPath, inspectFn) {
  const stat = lstatSync(dbPath, { throwIfNoEntry: false });
  if (!stat?.isFile()) fail('HOST_SCHEMA_MISMATCH', 'Host database file is missing or invalid.');
  const walStat = lstatSync(dbPath + '-wal', { throwIfNoEntry: false });
  const shmStat = lstatSync(dbPath + '-shm', { throwIfNoEntry: false });
  const journalStat = lstatSync(dbPath + '-journal', { throwIfNoEntry: false });
  for (const sidecar of [walStat, shmStat, journalStat]) {
    if (sidecar && !sidecar.isFile()) fail('HOST_SPACE_IDENTITY', 'Invalid SQLite sidecar file in Host data space.');
  }
  const hasNonEmptyWal = Boolean(walStat && walStat.size > 0);
  const hasNonEmptyJournal = Boolean(journalStat && journalStat.size > 0);
  if (!hasNonEmptyWal && !hasNonEmptyJournal) {
    if (stat.size < 100 || readFilePrefix(dbPath, 100).subarray(0, 16).toString('utf8') !== 'SQLite format 3\0') {
      fail('HOST_SCHEMA_MISMATCH', 'Existing Host file is not a valid SQLite database.');
    }
    let probe;
    try {
      const immutableUri = `${pathToFileURL(resolve(dbPath)).href}?mode=ro&immutable=1`;
      probe = new DatabaseSync(immutableUri, { readOnly: true });
      return inspectFn({
        userVersion: probe.prepare('PRAGMA user_version').get()?.user_version,
        schemaRows: probe.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all(),
        getRow: sql => probe.prepare(sql).get(),
      });
    } catch (err) {
      if (err instanceof HostStorageError) throw err;
      fail('HOST_SCHEMA_MISMATCH', 'Host database could not be verified.');
    } finally {
      try { probe?.close(); } catch { /* Ignore close errors after read-only probe. */ }
    }
  }
  if (stat.size >= 100 && readFilePrefix(dbPath, 100).subarray(0, 16).toString('utf8') !== 'SQLite format 3\0') {
    fail('HOST_SCHEMA_MISMATCH', 'Existing Host file is not a valid SQLite database.');
  }
  const tempDir = mkdtempSync(join(tmpdir(), 'aotui-host-probe-'));
  try {
    const tempDbPath = join(tempDir, 'probe.sqlite');
    copyFileSync(dbPath, tempDbPath);
    if (hasNonEmptyWal) copyFileSync(dbPath + '-wal', tempDbPath + '-wal');
    if (hasNonEmptyJournal) copyFileSync(dbPath + '-journal', tempDbPath + '-journal');
    let shadow;
    try {
      shadow = new Database(tempDbPath, { fileMustExist: true });
      return inspectFn({
        userVersion: shadow.pragma('user_version', { simple: true }),
        schemaRows: shadow.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all(),
        getRow: sql => shadow.prepare(sql).get(),
      });
    } catch (err) {
      if (err instanceof HostStorageError) throw err;
      fail('HOST_SCHEMA_MISMATCH', 'Host database could not be verified.');
    } finally {
      try { shadow?.close(); } catch { /* Ignore close errors inside shadow cleanup. */ }
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function verifyHostSpaceVersion(root, expectedVersion) {
  checkSQLiteRuntime();
  const space = inspectSpace(root);
  if (space.schema?.main !== mainHashes[expectedVersion]) {
    fail('HOST_SCHEMA_MISMATCH', 'Legacy or incompatible Host data space cannot be opened by this build.');
  }
  inspectSqliteReadOnly(join(space.root, names.lock), ({ userVersion, schemaRows, getRow }) => {
    if (userVersion !== 1 || hashValue(schemaRows) !== space.schema?.lock) {
      fail('HOST_SCHEMA_MISMATCH', 'The Host lock database does not match the provisioned data space.');
    }
    checkPair(getRow('SELECT * FROM pairing WHERE singleton=1'), space);
  });
  inspectSqliteReadOnly(join(space.root, names.main), ({ userVersion, schemaRows, getRow }) => {
    if (userVersion !== expectedVersion || hashValue(schemaRows) !== mainHashes[expectedVersion]) {
      fail('HOST_SCHEMA_MISMATCH', 'Legacy or incompatible Host database schema cannot be opened by this build.');
    }
    checkPair(getRow('SELECT * FROM hostMeta WHERE singleton=1'), space);
    if (expectedVersion !== currentVersion) checkLegacyIntegrity(getRow);
  });
  return space;
}

export function assertCompatibleHostSpace(root) {
  return verifyHostSpaceVersion(root, currentVersion);
}

function checkLegacyIntegrity(getRow) {
  if (getRow('PRAGMA quick_check(1)')?.quick_check !== 'ok' || getRow('PRAGMA foreign_key_check'))
    fail('HOST_SCHEMA_MISMATCH', 'Legacy database integrity check failed.');
}

// Only the packaged profile selector uses this read-only probe. Neither the
// daemon nor an explicit --data-dir launch may open or upgrade this pair.
export function isLegacyDesktopSpace(root) {
  try {
    const space = verifyHostSpaceVersion(root, 9);
    const office = join(root, 'office.sqlite');
    const stat = lstatSync(office);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid()) return false;
    return inspectSqliteReadOnly(office, ({ userVersion, schemaRows, getRow }) => {
      // Office 4 as shipped with Host 9. A version number alone also matches
      // partially initialized, unrelated or modified databases.
      if (userVersion !== 4 || hashValue(schemaRows) !== 'b1c6450dcd175752195dd03f5b322743dd159fb56ff7a516e226037efc2af61d')
        return false;
      checkLegacyIntegrity(getRow);
      const ids = getRow('SELECT min(space_id) AS first, max(space_id) AS last FROM employees');
      return ids.first === null || (ids.first === space.spaceId && ids.last === space.spaceId);
    });
  } catch {
    // An unknown identity, version, or unreadable database must still go
    // through the normal strict launch and report its original error.
    return false;
  }
}

export function provisionHostSpace(root) {
  checkSQLiteRuntime();
  requireCanonical(root, true);
  const owner = processOwner();
  if (owner.opening || owner.ownsOrOwned)
    fail('HOST_ALREADY_OWNED', 'A Host owner cannot create a new data space in this process.');
  // mkdir without recursive is the admission point for a brand new directory.
  // Any interruption leaves the partial directory for authorized offline review.
  owner.opening = true;
  try {
    createPrivateDirectory(root);
    assertLocalFilesystem(root);
    const pairing = { spaceId: randomUUID(), pairId: randomUUID() };
    createPrivateDirectory(join(root, names.launches));
    const lock = initializeDatabase(join(root, names.lock), lockSchema, pairing, configureLock, true);
    const main = initializeDatabase(join(root, names.main), mainSchema, pairing, configureMain, false);
    const files = {
      root: fileIdentity(statPrivate(root, 'directory')),
      main: fileIdentity(statPrivate(join(root, names.main), 'file')),
      lock: fileIdentity(statPrivate(join(root, names.lock), 'file')),
      launches: fileIdentity(statPrivate(join(root, names.launches), 'directory')),
    };
    provisionObservationKey(root, pairing);
    writeRecordOnce(join(root, 'space.identity'), { version: 1, root, ...pairing, files, schema: { main, lock } });
    inspectSpace(root);
    return { root, ...pairing };
  } finally {
    owner.opening = false;
  }
}

function provisionObservationKey(root, pairing) {
  writeRecordOnce(join(root, 'watchdog.key'), {
    ...{ spaceId: pairing.spaceId, pairId: pairing.pairId },
    keyId: randomUUID(),
    key: randomBytes(32).toString('base64url'),
  });
}

function observerKey(space) {
  try {
    const path = join(space.root, 'watchdog.key');
    const identity = fileIdentity(statPrivate(path, 'file'));
    if ([space.files.main, space.files.lock].some((i) => sameIdentity(i, identity))) return null;
    const source = readRecord(path);
    if (
      source.spaceId !== space.spaceId ||
      source.pairId !== space.pairId ||
      typeof source.keyId !== 'string' ||
      typeof source.key !== 'string'
    )
      return null;
    const key = Buffer.from(source.key, 'base64url');
    return key.length === 32 ? { keyId: source.keyId, key } : null;
  } catch {
    return null;
  }
}

function checkPair(record, space) {
  if (!record || record.spaceId !== space.spaceId || record.pairId !== space.pairId) {
    fail('HOST_SPACE_IDENTITY', 'The database belongs to a different initialized data space.');
  }
}

function makeStore(space, bound, lock, main, attentionOptions, secret, observe) {
  let watchdog;
  let sealed = false;
  let closed = false;
  let faulted = false;
  function healthy() {
    if (closed || faulted) fail('HOST_STORAGE_UNAVAILABLE', 'The Host storage gate is closed.');
    try {
      assertSpaceStillOwned(space);
      if (!main.open || !lock.open || !lock.inTransaction)
        fail('HOST_SPACE_IDENTITY', 'The Host no longer owns its original database pair.');
    } catch (err) {
      faulted = true;
      if (err instanceof HostStorageError) throw err;
      fail('HOST_SPACE_IDENTITY', 'The Host cannot verify its original data space.');
    }
  }
  function access(fn, mutation, admission, observation = false) {
    healthy();
    if (admission && sealed) fail('HOST_SEALED', 'The Host has sealed new admissions.');
    try {
      const result = mutation ? main.transaction(() => fn(main)).immediate() : fn(main);
      if (mutation && !observation) watchdog?.schedule();
      return result;
    } catch (err) {
      if (err instanceof HostStorageError) throw err;
      if (
        observation &&
        (!err.code ||
          err.code === 'SQLITE_ERROR' ||
          err.code === 'SQLITE_TOOBIG' ||
          err.code.startsWith('SQLITE_CONSTRAINT'))
      )
        throw err;
      if (err.code?.startsWith('SQLITE_CONSTRAINT_UNIQUE') || err.code === 'SQLITE_CONSTRAINT_PRIMARYKEY') {
        fail('HOST_CONFLICT', 'An existing identity, operation, or resource already owns this binding.', 409);
      }
      faulted = true;
      fail('HOST_STORAGE_UNAVAILABLE', 'Unable to verify the durable Host operation. New admissions are sealed.');
    }
  }
  const activityListeners = new Set();
  const emitActivity = (event) => {
    if (!event?.tenantId || !event?.agentId || closed) return;
    for (const listener of activityListeners) {
      try { listener(event); } catch { /* Activity notifications are best-effort UI hints. */ }
    }
  };
  const internal = {
    observe,
    emitActivity,
    hostEpoch: bound.hostEpoch,
    read: (fn) => access(fn, false, false),
    write: (fn) => access(fn, true, true),
    finish: (fn) => access(fn, true, false),
  };
  watchdog = watchdogService({
    read: internal.read,
    maintenance: (fn) => access(fn, true, false, true),
    secret,
    spaceId: space.spaceId,
  });
  watchdog.schedule();
  return Object.freeze({
    spaceId: space.spaceId,
    pairId: space.pairId,
    hostEpoch: bound.hostEpoch,
    launchId: bound.launchId,
    ...registryMethods(internal),
    ...autonomousStaffingMethods(internal),
    ...attentionMethods(internal, attentionOptions),
    ...journalMethods(internal),
    ...resourceMethods(internal),
    ...runtimeReceiptMethods(internal),
    ...recoveryMethods(internal),
    ...checkpointMethods(internal),
    ...watchdog.methods,
    onActivity(listener) {
      if (typeof listener !== 'function') throw new TypeError('Activity listener must be a function.');
      activityListeners.add(listener);
      return () => { activityListeners.delete(listener); };
    },
    health() {
      return internal.read((db) => ({
        status: 'healthy',
        sealed,
        hostEpoch: bound.hostEpoch,
        sqliteVersion: db.prepare('SELECT sqlite_version() AS v').get().v,
        lockingMode: value(db, 'locking_mode'),
        journalMode: value(db, 'journal_mode'),
        synchronous: value(db, 'synchronous'),
        foreignKeys: value(db, 'foreign_keys'),
        lifecycleTransaction: lock.inTransaction,
      }));
    },
    sealAdmissions() {
      sealed = true;
    },
    close() {
      if (closed) return;
      sealed = true;
      internal.finish((db) => {
        const live = db
          .prepare("SELECT 1 FROM resourceRuns WHERE hostEpoch=? AND status<>'released' LIMIT 1")
          .get(bound.hostEpoch);
        const sending = db
          .prepare("SELECT 1 FROM modelRequests WHERE hostEpoch=? AND status='send_armed' LIMIT 1")
          .get(bound.hostEpoch);
        const armed = db
          .prepare("SELECT 1 FROM operations WHERE hostEpoch=? AND status='armed' LIMIT 1")
          .get(bound.hostEpoch);
        if (live || sending || armed)
          fail('HOST_DRAIN_REQUIRED', 'The original Host still owns an unsettled resource, send, or dispatch.');
        db.prepare('UPDATE hostRuns SET storageClosedAtMs=? WHERE hostEpoch=?').run(Date.now(), bound.hostEpoch);
      });
      try {
        activityListeners.clear();
        watchdog.stop();
        main.close();
        lock.close();
        closed = true;
      } catch {
        faulted = true;
        fail('HOST_STORAGE_UNAVAILABLE', 'Unable to verify closure of both original Host connections.');
      }
    },
  });
}

export async function openHostFromParent(expectedRoot, options = {}) {
  checkSQLiteRuntime();
  const owner = processOwner();
  if (owner.opening || owner.ownsOrOwned)
    fail('HOST_ALREADY_OWNED', 'This process already has a Host owner or pending start.');
  owner.opening = true; // Before the first await or any DB file descriptor.
  let lock;
  let main;
  try {
    const { space, bound } = await awaitParentLaunch(expectedRoot);
    assertSpaceStillOwned(space);
    if (options.requireCurrentSchema === true) assertCompatibleHostSpace(space.root);
    protectDatabaseFiles(space);
    owner.ownsOrOwned = true;
    const flags = { fileMustExist: true, timeout: 0 };
    lock = new Database(join(space.root, names.lock), flags);
    configureLock(lock, false);
    lock.exec('BEGIN IMMEDIATE');
    checkPair(lock.prepare('SELECT * FROM pairing WHERE singleton=1').get(), space);
    verifySchema(lock, space.schema?.lock);
    assertSpaceStillOwned(space);
    main = new Database(join(space.root, names.main), flags);
    configureMain(main, false);
    const version = value(main, 'user_version');
    if (options.requireCurrentSchema === true && version !== currentVersion) {
      fail('HOST_SCHEMA_MISMATCH', 'Legacy or incompatible Host database schema cannot be opened by this build.');
    }
    if (!Object.values(mainHashes).includes(space.schema?.main) || !mainHashes[version])
      fail('HOST_SCHEMA_MISMATCH', 'The Host schema version is unsupported.');
    const provisionedVersion = Number(Object.keys(mainHashes).find((n) => mainHashes[n] === space.schema.main));
    if (version < provisionedVersion)
      fail('HOST_DATABASE_ROLLBACK', 'The database is older than its own trusted provisioning identity.');
    const verifyPair = () => {
      verifySchema(main, mainHashes[version], version);
      checkPair(main.prepare('SELECT * FROM hostMeta WHERE singleton=1').get(), space);
      assertSpaceStillOwned(space);
    };
    if (version < currentVersion) {
      // SQLite's parent-table rebuild needs FK enforcement off only on this paired connection,
      // with the old schema verified first and the full FK check inside the same exclusive commit.
      main.pragma('foreign_keys = OFF');
      requirePragma(main, 'foreign_keys', 0);
      try {
        main.transaction(() => {
          verifyPair();
          for (let next = version + 1; next <= currentVersion; next++) {
            main.exec(migrations[next]);
            main.pragma('user_version = ' + next);
            verifySchema(main, mainHashes[next], next);
            if (next === 2) {
              if (main.prepare('SELECT 1 FROM operations LIMIT 1').get())
                main.prepare("INSERT INTO watchdogCoverage VALUES('space',NULL,0,0,'pre_observer_execution_history',?)").run(Date.now());
              try { provisionObservationKey(space.root, space); }
              catch (err) { if (err.code !== 'EEXIST') throw err; }
            }
          }
          if (version < 9) migrateProviderRetries(main,version);
          verifySchema(main, mainHashes[currentVersion], currentVersion);
        }).exclusive();
      } finally {
        main.pragma('foreign_keys = ON');
      }
      requirePragma(main, 'foreign_keys', 1);
    }
    let secret, observe;
    main.transaction(() => {
      if (version === currentVersion) verifyPair();
      secret = observerKey(space);
      observe = createObservationRecorder(secret);
      recoverPredecessors(main, space, bound, observe);
      main.prepare('INSERT INTO hostRuns(hostEpoch,launchId,parentPid,childPid,startedAtMs) VALUES(?,?,?,?,?)')
        .run(bound.hostEpoch, bound.launchId, bound.parentPid, bound.childPid, Date.now());
    }).exclusive();
    assertSpaceStillOwned(space);
    await confirmRegistration(bound);
    assertSpaceStillOwned(space);
    const store = makeStore(space, bound, lock, main, options, secret, observe);
    owner.ownsOrOwned = true;
    return store;
  } catch (err) {
    if (main?.open) main.close();
    if (lock?.open) lock.close();
    if (err.code?.startsWith('SQLITE_BUSY') || err.code?.startsWith('SQLITE_LOCKED'))
      fail('HOST_SPACE_BUSY', 'Another owner holds one of the paired Host databases.');
    throw err;
  } finally {
    owner.opening = false;
  }
}
