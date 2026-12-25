import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import Database from 'better-sqlite3';
import { createSkillDirectories } from './skill-directories.mjs';
import { fileIdentity, hashValue, requireCanonical, sameIdentity, statPrivate, syncDirectory } from '../storage/files.mjs';

const dayMs = 86_400_000;
const maxDays = 365;
const maxRemainingMs = 730 * dayMs;
const maxClock = 8_640_000_000_000_000 - maxRemainingMs;
const clockSkewMs = 300_000;
const sweepIntervalMs = 300_000;
const sweepBatchSize = 100;
const maxFileBytes = 128 * 1024;
const maxPackageBytes = 1024 * 1024;
const maxFiles = 64;
const entryFile = 'SKILL.md';
const databaseVersion = 2;
const applicationId = 0x534b494c;
const schemaDigest = '83bea060142fca1c3e818ce7c910602bd4eaf6f26be87691b3e8409010d53757';
const legacyDigest = 'ac520b530babf651cf67b3cb19775fb3921bc4ad1709c8fd8c5ec6eaaa38fd6a';

const schema = `
CREATE TABLE personal_skill_clock (
  singleton INTEGER PRIMARY KEY CHECK (singleton=1),
  last_seen_ms INTEGER NOT NULL CHECK (last_seen_ms>=0)
) STRICT;
INSERT INTO personal_skill_clock VALUES (1,0);
CREATE TABLE personal_skill_packages (
  tenant_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  slug TEXT NOT NULL,
  version TEXT NOT NULL,
  digest TEXT NOT NULL,
  description TEXT NOT NULL,
  files TEXT CHECK (files IS NULL OR json_valid(files)),
  PRIMARY KEY (tenant_id,origin,slug,version)
) STRICT, WITHOUT ROWID;
CREATE TABLE personal_skill_leases (
  lease_id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  slug TEXT NOT NULL,
  version TEXT NOT NULL,
  installed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at>installed_at),
  revision INTEGER NOT NULL CHECK (revision>0),
  state TEXT NOT NULL CHECK (state IN ('active','expired','uninstalled')),
  FOREIGN KEY (tenant_id,origin,slug,version)
    REFERENCES personal_skill_packages(tenant_id,origin,slug,version)
) STRICT;
CREATE UNIQUE INDEX personal_skill_active_owner
  ON personal_skill_leases(tenant_id,agent_id,origin,slug) WHERE state='active';
CREATE INDEX personal_skill_expirations
  ON personal_skill_leases(expires_at,lease_id) WHERE state='active';
CREATE INDEX personal_skill_active_package
  ON personal_skill_leases(tenant_id,origin,slug,version) WHERE state='active';
CREATE TABLE personal_skill_receipts (
  tenant_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  operation_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  receipt TEXT NOT NULL CHECK (json_valid(receipt)),
  PRIMARY KEY (tenant_id,agent_id,operation_key)
) STRICT, WITHOUT ROWID;
`;

const schemaQuery =
  "SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name";

function skillError(code, message) {
  return Object.assign(new Error(message), {code});
}

function stale() {
  return skillError('SKILL_REFERENCE_STALE', 'Refresh the personal Skill list and select the current entry.');
}

function expired() {
  return skillError('SKILL_EXPIRED', 'This personal Skill expired. Select a new installation with an explicit duration.');
}

function initializeDatabase(root) {
  requireCanonical(root);
  statPrivate(root, 'directory');
  const path = join(root, 'personal-skills.sqlite');
  try {
    const fd = openSync(path, 'wx', 0o600);
    try { fsyncSync(fd); } finally { closeSync(fd); }
    syncDirectory(root);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const identity = fileIdentity(statPrivate(path, 'file'));
  for (const suffix of ['-journal', '-wal', '-shm']) {
    try { statPrivate(path + suffix, 'file'); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  const db = new Database(path, {fileMustExist: true, timeout: 0});
  const pragma = name => db.pragma(name, {simple: true});
  try {
    if (!sameIdentity(identity, fileIdentity(statPrivate(path, 'file')))) {
      throw skillError('SKILL_STORAGE_UNAVAILABLE', 'The personal Skill database changed during startup.');
    }
    db.pragma('trusted_schema = OFF');
    db.pragma('foreign_keys = ON');
    db.pragma('synchronous = FULL');
    db.pragma('secure_delete = ON');
    if (process.platform === 'darwin') db.pragma('fullfsync = ON');

    if (pragma('user_version') === 0 && pragma('application_id') === 0 && db.prepare(schemaQuery).all().length === 0) {
      db.pragma('auto_vacuum = INCREMENTAL');
      db.transaction(() => {
        db.exec(schema);
        db.pragma('application_id = ' + applicationId);
        db.pragma('user_version = 1');
      }).immediate();
      syncDirectory(root);
    }
    const version = pragma('user_version');
    if (pragma('application_id') !== applicationId || ![1,databaseVersion].includes(version) ||
        hashValue(db.prepare(schemaQuery).all()) !== (version === 1 ? legacyDigest : schemaDigest) ||
        pragma('quick_check(1)') !== 'ok' || db.pragma('foreign_key_check').length) {
      throw skillError('SKILL_STORAGE_VERSION', 'The personal Skill database has an unsupported version or structure.');
    }
    if (pragma('journal_mode') !== 'delete' || pragma('foreign_keys') !== 1 ||
        pragma('auto_vacuum') !== 2 || pragma('secure_delete') !== 1 || pragma('synchronous') !== 2) {
      throw skillError('SKILL_STORAGE_UNAVAILABLE', 'SQLite did not establish the required personal Skill settings.');
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function field(value, maxBytes) {
  return typeof value === 'string' && value.length > 0 && value === value.trim() &&
    value.length <= maxBytes && Buffer.byteLength(value) <= maxBytes &&
    value.isWellFormed() && !/[\u0000-\u001f\u007f]/u.test(value);
}

function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validPath(path) {
  return field(path, 1024) && !/[\\:]/.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..');
}

function packageData(value) {
  const invalid = () => skillError('SKILL_PACKAGE_INVALID', 'The selected Skill package did not pass text and fingerprint validation.');
  if (!record(value) || !record(value.files) ||
      !field(value.origin, 240) || !field(value.version, 200) ||
      !field(value.slug, 120) || !/^[a-z0-9][a-z0-9_.-]*$/.test(value.slug) ||
      typeof value.digest !== 'string' || !/^[0-9a-f]{64}$/.test(value.digest) ||
      typeof value.description !== 'string' || value.description.length > 1200 ||
      !value.description.isWellFormed() || value.description.includes('\0')) throw invalid();

  const files = Object.entries(value.files).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  if (files.length > maxFiles) throw invalid();
  let totalBytes = 0;
  for (const [path, body] of files) {
    if (!validPath(path) || typeof body !== 'string' || body.length > maxFileBytes ||
        !body.isWellFormed() || body.includes('\0')) throw invalid();
    const bytes = Buffer.byteLength(body);
    totalBytes += bytes + Buffer.byteLength(path);
    if (bytes > maxFileBytes || totalBytes > maxPackageBytes) throw invalid();
  }
  if (!files.some(([path, body]) => path === entryFile && body.trim()) || hashValue(files) !== value.digest) throw invalid();
  const {origin, slug, version, digest} = value;
  const description = value.description.trim().replace(/\s+/gu, ' ');
  return {origin, slug, version, digest, description, entries:files, manifest:JSON.stringify(files.map(([name])=>name))};
}

function durationMs(days) {
  if (!Number.isInteger(days) || days < 1 || days > maxDays) {
    throw skillError('SKILL_INVALID_DURATION', 'Specify an integer duration between 1 and 365 days.');
  }
  return days * dayMs;
}

function activeScope(subject) {
  if (!field(subject?.tenantId, 256) || !field(subject?.agentId, 256) || typeof subject.isCurrent !== 'function') {
    throw skillError('SKILL_UNAVAILABLE', 'Personal Skills require a current Agent binding.');
  }
  const {tenantId, agentId, isCurrent} = subject;
  const scope = {tenantId, agentId, isCurrent: () =>
    subject.tenantId === tenantId && subject.agentId === agentId && isCurrent.call(subject) === true};
  ensureCurrent(scope);
  return scope;
}

function ensureCurrent(scope) {
  if (!scope.isCurrent()) throw skillError('SKILL_UNAVAILABLE', 'The Agent binding is no longer current.');
}

function validateOperation(key) {
  if (!field(key, 200)) throw skillError('SKILL_INVALID_INPUT', 'Specify an operation key for the personal Skill change.');
}

function receipt(row) {
  return {
    id: row.slug,
    source: 'personal',
    origin: row.origin,
    lease_id: row.lease_id,
    revision: row.revision,
    version: row.version,
    expires_at: new Date(row.expires_at).toISOString(),
    state: row.state,
  };
}

function summary(row) {
  const {state, ...entry} = receipt(row);
  const versionDigest = hashValue([row.tenant_id, row.agent_id, row.lease_id, row.revision, row.digest]);
  return {...entry, description: row.description, ref: 'personal:' + row.lease_id + ':' + versionDigest};
}

const livePackages = `SELECT lease.tenant_id,lease.agent_id,lease.lease_id,package.digest,package.manifest
  FROM personal_skill_leases AS lease JOIN personal_skill_packages AS package
  USING(tenant_id,origin,slug,version) WHERE lease.state='active'`;

// Keep v1 readable on any failed export. A committed v2 never relies on an
// unflushed body. A crash before commit can leave only recoverable projections.
function migrate(db, disk, now) {
  db.transaction(() => {
    const observed = db.prepare('SELECT last_seen_ms FROM personal_skill_clock').pluck().get();
    const time = Math.max(observed,now());
    if (!Number.isSafeInteger(time) || time<0 || time>maxClock)
      throw skillError('SKILL_CLOCK_UNCERTAIN','Cannot establish the personal Skill migration time.');
    db.prepare("UPDATE personal_skill_leases SET state='expired',revision=revision+1 WHERE state='active' AND expires_at<=?").run(time);
    db.prepare('UPDATE personal_skill_clock SET last_seen_ms=?').run(time);
    db.exec('ALTER TABLE personal_skill_packages RENAME COLUMN files TO manifest');
    const update = db.prepare('UPDATE personal_skill_packages SET manifest=? WHERE tenant_id=? AND origin=? AND slug=? AND version=?');
    const active = db.prepare("SELECT 1 FROM personal_skill_leases WHERE tenant_id=? AND origin=? AND slug=? AND version=? AND state='active'");
    const payload = db.prepare('SELECT manifest FROM personal_skill_packages WHERE tenant_id=? AND origin=? AND slug=? AND version=?').pluck();
    for (const row of db.prepare('SELECT tenant_id,origin,slug,version,digest,description FROM personal_skill_packages').all()) {
      const key=[row.tenant_id,row.origin,row.slug,row.version];
      let manifest=null;
      if (active.get(...key)) {
        const entries=JSON.parse(payload.get(...key));
        if (!Array.isArray(entries) || hashValue(entries)!==row.digest)
          throw skillError('SKILL_PACKAGE_INVALID','The original Skill body failed verification.');
        const pack=packageData({...row,files:Object.fromEntries(entries)});
        disk.publish(pack);
        manifest=pack.manifest;
      }
      update.run(manifest,...key);
    }
    disk.reconcile(db.prepare(livePackages).all(),true);
    if (hashValue(db.prepare(schemaQuery).all())!==schemaDigest)
      throw skillError('SKILL_STORAGE_VERSION','Unexpected personal Skill migration schema.');
    db.pragma('user_version = ' + databaseVersion);
  }).immediate();
}

export function createPersonalSkills(root, {now = Date.now} = {}) {
  if (typeof now !== 'function') throw new TypeError('The Skill clock must be a function.');
  const db = initializeDatabase(root);
  try {
    const disk=createSkillDirectories(root);
    if (db.pragma('user_version',{simple:true})===1) migrate(db,disk,now);
    return createService(db, now, disk);
  } catch (error) {
    db.close();
    throw error;
  }
}

function createService(db, now, disk) {
  const prepare = sql => db.prepare(sql);
  const joined = `FROM personal_skill_leases AS lease JOIN personal_skill_packages AS package
    USING (tenant_id,origin,slug,version)`;
  const queries = {
    list: prepare(`SELECT lease.*, package.digest, package.description ${joined}
      WHERE lease.tenant_id=? AND lease.agent_id=? AND lease.state='active'
      AND lease.installed_at<=? AND lease.expires_at>? AND package.manifest IS NOT NULL
      ORDER BY lease.slug,lease.origin,lease.version`),
    lease: prepare(`SELECT lease.*, package.digest, package.description, package.manifest ${joined}
      WHERE lease.tenant_id=? AND lease.agent_id=? AND lease.lease_id=?`),
    live: prepare(livePackages),
    retained: prepare(livePackages + ' AND package.digest=? LIMIT 1'),
    package: prepare(`SELECT digest,manifest,description FROM personal_skill_packages
      WHERE tenant_id=? AND origin=? AND slug=? AND version=?`),
    active: prepare(`SELECT * FROM personal_skill_leases
      WHERE tenant_id=? AND agent_id=? AND origin=? AND slug=? AND state='active'`),
    storePackage: prepare(`INSERT INTO personal_skill_packages VALUES (@tenantId,@origin,@slug,@version,@digest,@description,@manifest)
      ON CONFLICT(tenant_id,origin,slug,version) DO UPDATE SET manifest=excluded.manifest
      WHERE personal_skill_packages.manifest IS NULL AND personal_skill_packages.digest=excluded.digest`),
    clearPackage: prepare(`UPDATE personal_skill_packages AS package SET manifest=NULL
      WHERE tenant_id=? AND origin=? AND slug=? AND version=? AND manifest IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM personal_skill_leases AS lease WHERE lease.tenant_id=package.tenant_id
        AND lease.origin=package.origin AND lease.slug=package.slug AND lease.version=package.version
        AND lease.state='active'
      )`),
    addLease: prepare(`INSERT INTO personal_skill_leases VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'active')`),
    expire: prepare(`UPDATE personal_skill_leases SET state='expired', revision=revision+1
      WHERE lease_id=? AND revision=? AND state='active' AND expires_at<=?`),
    change: prepare(`UPDATE personal_skill_leases SET state=?, expires_at=?, revision=revision+1
      WHERE lease_id=? AND revision=? AND state='active' AND expires_at>?`),
    due: prepare(`SELECT * FROM personal_skill_leases WHERE state='active' AND expires_at<=?
      ORDER BY expires_at,lease_id LIMIT ?`),
    deadline: prepare(`SELECT expires_at FROM personal_skill_leases WHERE state='active' ORDER BY expires_at LIMIT 1`),
    replay: prepare(`SELECT fingerprint,receipt FROM personal_skill_receipts WHERE tenant_id=? AND agent_id=? AND operation_key=?`),
    storeReceipt: prepare('INSERT INTO personal_skill_receipts VALUES (?,?,?,?,?)'),
    clock: prepare('SELECT last_seen_ms FROM personal_skill_clock WHERE singleton=1'),
    storeClock: prepare('UPDATE personal_skill_clock SET last_seen_ms=? WHERE singleton=1 AND last_seen_ms<?'),
  };

  let closed = false;
  let sweepTimer;
  const startedAt = now();
  const monotonicStart = performance.now();
  let observedAt = queries.clock.get()?.last_seen_ms;
  if (!Number.isSafeInteger(observedAt) || observedAt < 0 || observedAt > maxClock) {
    throw skillError('SKILL_STORAGE_VERSION', 'The personal Skill database clock is invalid.');
  }

  function ensureOpen() {
    if (closed) throw skillError('SKILL_UNAVAILABLE', 'The personal Skill store is closed.');
  }

  function timestamp() {
    ensureOpen();
    const value = now();
    const monotonicBound = now === Date.now ? startedAt + performance.now() - monotonicStart : 0;
    if (!Number.isSafeInteger(value) || value < 0 || value > maxClock ||
        value + clockSkewMs < Math.max(observedAt, monotonicBound)) {
      throw skillError('SKILL_CLOCK_UNCERTAIN', 'The Host clock changed. Verify the system time before using personal Skills.');
    }
    observedAt = Math.max(observedAt, value);
    return observedAt;
  }

  function timeForRead() {
    const time = timestamp();
    // Persist an observed expiry before reporting it, even if the cleanup timer missed its deadline.
    if (queries.deadline.get()?.expires_at <= time) queries.storeClock.run(time, time);
    return time;
  }

  function usable(scope, leaseId, time) {
    const row = queries.lease.get(scope.tenantId, scope.agentId, leaseId);
    if (!row || row.state === 'uninstalled') throw stale();
    if (row.state === 'expired' || row.expires_at <= time) throw expired();
    if (row.installed_at > time || !row.manifest) throw stale();
    return row;
  }

  function replay(scope, key, fingerprint) {
    const saved = queries.replay.get(scope.tenantId, scope.agentId, key);
    if (!saved) return null;
    if (saved.fingerprint !== fingerprint) {
      throw skillError('IDEMPOTENCY_CONFLICT', 'This operation key already identifies a different personal Skill change.');
    }
    return JSON.parse(saved.receipt);
  }

  const commitChange = db.transaction((scope, key, fingerprint, change) => {
    ensureOpen();
    ensureCurrent(scope);
    const existing = replay(scope, key, fingerprint);
    if (existing !== null) return existing;
    const time = timestamp();
    const result = change(time);
    queries.storeClock.run(time, time);
    queries.storeReceipt.run(scope.tenantId, scope.agentId, key, fingerprint, JSON.stringify(result));
    return result;
  }).immediate;

  // No await occurs between staging a link and the SQLite commit. If the
  // transaction rolls back, discard any filesystem changes against the old rows.
  let staged = false;
  function commit(scope, key, fingerprint, change) {
    staged = false;
    try {
      return commitChange(scope, key, fingerprint, change);
    } catch (error) {
      if (staged) {
        try { reconcile(); } catch { schedule(); }
      }
      // Observing expiry must survive a failed change and a later clock correction.
      if (error.code === 'SKILL_EXPIRED') queries.storeClock.run(observedAt, observedAt);
      throw error;
    }
  }

  const sweepExpired = db.transaction(time => {
    const due = queries.due.all(time, sweepBatchSize);
    for (const row of due) {
      if (queries.expire.run(row.lease_id, row.revision, time).changes) {
        queries.clearPackage.run(row.tenant_id, row.origin, row.slug, row.version);
      }
    }
    if (due.length || queries.deadline.get()) queries.storeClock.run(time, time);
    return due.length;
  }).immediate;

  function schedule(delayMs = sweepIntervalMs) {
    if (closed) return;
    clearTimeout(sweepTimer);
    sweepTimer = setTimeout(() => {
      try { sweep(); } catch (error) {
        if (error.code !== 'SKILL_CLOCK_UNCERTAIN') {
          console.warn('Personal Skill cleanup will retry.', error.code ?? error.name);
        }
        schedule();
      }
    }, delayMs).unref();
  }

  function scheduleNext() {
    const next = queries.deadline.get()?.expires_at;
    const delay = next === undefined ? sweepIntervalMs : Math.max(0, Math.min(sweepIntervalMs, next - observedAt));
    schedule(delay);
  }

  function reconcile() {
    disk.reconcile(queries.live.all());
  }

  function sweep() {
    const time = timestamp();
    let count = 0, batch;
    do {
      batch = sweepExpired(time);
      count += batch;
    } while (batch === sweepBatchSize);
    reconcile();
    db.pragma('incremental_vacuum(64)');
    scheduleNext();
    return count;
  }

  function retire(row) {
    // Never undo a committed revocation on an I/O failure. The next sweep retries it.
    try {
      disk.disconnect(row);
      if (!queries.retained.get(row.digest)) disk.removePackage(row.digest);
    } catch {
      console.warn('Personal Skill cleanup deferred to the next sweep.');
    }
  }

  function changeLease(subject, input, action) {
    ensureOpen();
    const scope = activeScope(subject);
    const leaseId = input?.lease_id;
    const revision = input?.expected_revision;
    const key = input?.operation_key;
    validateOperation(key);
    if (!field(leaseId, 80) || !Number.isSafeInteger(revision) || revision < 1) {
      throw skillError('SKILL_INVALID_INPUT', 'Select an installation and specify its current revision.');
    }
    const extension = action === 'renew' ? durationMs(input.duration_days) : 0;
    const fingerprint = hashValue([action, leaseId, revision, extension]);
    const saved = replay(scope, key, fingerprint);
    if (saved !== null) return saved;
    let removed;
    const result = commit(scope, key, fingerprint, time => {
      const row = usable(scope, leaseId, time);
      if (row.revision !== revision) throw stale();
      if (action==='renew' && !disk.linked(row)) throw stale();
      const expiresAt = row.expires_at + extension;
      if (expiresAt - time > maxRemainingMs) {
        throw skillError('SKILL_DURATION_LIMIT', 'A personal Skill may have at most 730 days remaining.');
      }
      const state = action === 'renew' ? 'active' : 'uninstalled';
      if (queries.change.run(state, expiresAt, leaseId, revision, time).changes !== 1) throw stale();
      if (state === 'uninstalled') {
        queries.clearPackage.run(row.tenant_id, row.origin, row.slug, row.version);
        removed = row;
      }
      return receipt({...row, expires_at: expiresAt, revision: revision + 1, state});
    });
    scheduleNext();
    if (removed) retire(removed);
    return result;
  }

  try {
    sweep();
  } catch (error) {
    if (error.code !== 'SKILL_CLOCK_UNCERTAIN') throw error;
    schedule();
  }

  return {
    provision({tenantId,agentId}) {
      ensureOpen();
      if (!field(tenantId,256) || !field(agentId,256)) throw stale();
      disk.employee(tenantId,agentId);
    },

    list(subject) {
      ensureOpen();
      const scope = activeScope(subject);
      const time = timeForRead();
      return queries.list.all(scope.tenantId, scope.agentId, time, time).filter(disk.linked).map(summary);
    },

    read(subject, ref, path = entryFile) {
      ensureOpen();
      const scope = activeScope(subject);
      const parts = typeof ref === 'string' && /^personal:([0-9a-f-]{36}):[0-9a-f]{64}$/.exec(ref);
      if (!parts) throw stale();
      if (!validPath(path)) throw skillError('SKILL_UNAVAILABLE', 'Specify a relative path inside the personal Skill package.');
      const leaseId = parts[1];
      const row = usable(scope, leaseId, timeForRead());
      const entry = summary(row);
      if (entry.ref !== ref) throw stale();
      if (!disk.linked(row)) throw stale();
      const contents = disk.load(row);
      const body = contents.find(([name]) => name === path)?.[1];
      if (body === undefined) throw skillError('SKILL_UNAVAILABLE', 'The selected personal Skill file is unavailable.');
      function verifyRead(recheck = true) {
        ensureCurrent(scope);
        const latest = usable(scope, leaseId, timeForRead());
        if (latest.revision !== row.revision || latest.digest !== row.digest || !disk.linked(latest)) throw stale();
        if (recheck) disk.load(latest);
      }
      verifyRead(false);
      return {...entry, file: {path}, body, isCurrent() {
        try { verifyRead(); return true; } catch { return false; }
      }};
    },

    async install(subject, input, resolvePackage) {
      ensureOpen();
      const scope = activeScope(subject);
      const candidate = input?.candidate_ref;
      const key = input?.operation_key;
      validateOperation(key);
      const duration = durationMs(input?.duration_days);
      if (!field(candidate, 4096) || typeof resolvePackage !== 'function') {
        throw skillError('SKILL_INVALID_INPUT', 'Select a current market candidate before installing a personal Skill.');
      }
      const fingerprint = hashValue(['install', candidate, duration]);
      const saved = replay(scope, key, fingerprint);
      if (saved !== null) return saved;

      let pack;
      try {
        timestamp();
        const resolved = await resolvePackage(candidate, (origin,slug,version) => {
          ensureOpen();
          ensureCurrent(scope);
          const cached=queries.package.get(scope.tenantId,origin,slug,version);
          return cached?.manifest ? Object.fromEntries(disk.load(cached)) : null;
        });
        ensureOpen();
        ensureCurrent(scope);
        pack = packageData(resolved);
      } catch (error) {
        ensureOpen();
        ensureCurrent(scope);
        const completedWhileWaiting = replay(scope, key, fingerprint);
        if (completedWhileWaiting !== null) return completedWhileWaiting;
        throw error;
      }

      let replaced;
      const result = commit(scope, key, fingerprint, time => {
        const {tenantId, agentId} = scope;
        const target = [tenantId, pack.origin, pack.slug, pack.version];
        const previousPackage = queries.package.get(...target);
        if (previousPackage && previousPackage.digest !== pack.digest) {
          throw skillError('SKILL_PACKAGE_CONFLICT', 'This Skill version was previously verified with a different fingerprint.');
        }
        const previousLease = queries.active.get(tenantId, agentId, pack.origin, pack.slug);
        if (previousLease) {
          if (previousLease.expires_at > time) {
            const current = receipt(previousLease);
            throw Object.assign(skillError('SKILL_ALREADY_INSTALLED', 'The personal Skill is already installed until ' + current.expires_at + '.'),
              {receipt: current});
          }
          replaced = queries.lease.get(tenantId, agentId, previousLease.lease_id);
          queries.expire.run(previousLease.lease_id, previousLease.revision, time);
          queries.clearPackage.run(tenantId, previousLease.origin, previousLease.slug, previousLease.version);
        }
        staged = true;
        disk.publish(pack);
        queries.storePackage.run({tenantId, ...pack});
        const leaseId = randomUUID();
        const expiresAt = time + duration;
        queries.addLease.run(leaseId, tenantId, agentId, pack.origin, pack.slug, pack.version, time, expiresAt);
        disk.connect({tenant_id:tenantId, agent_id:agentId, lease_id:leaseId, digest:pack.digest});
        ensureCurrent(scope);
        return receipt({lease_id: leaseId, origin: pack.origin, slug: pack.slug, version: pack.version,
          expires_at: expiresAt, revision: 1, state: 'active'});
      });
      scheduleNext();
      if (replaced) retire(replaced);
      return result;
    },

    renew: (subject, input) => changeLease(subject, input, 'renew'),
    uninstall: (subject, input) => changeLease(subject, input, 'uninstall'),
    sweep,

    close() {
      if (closed) return;
      closed = true;
      clearTimeout(sweepTimer);
      db.close();
    },
  };
}
