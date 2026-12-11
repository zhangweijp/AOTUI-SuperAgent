import { createHmac, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { conflict, id, invalid, unavailable } from './validation.mjs';

const rule = 'toolcall.repeated-without-success.v1';
const nonSuccess = new Set([
  'terminal_failed',
  'terminal_rejected_not_dispatched',
  'terminal_rejected_after_admission_or_uncertain',
]);
const unresolved = new Set(['unresolved_accepted', 'unresolved_unknown']);
const unobserved = 'intent_or_unobserved_attempt';
const batchSize = 32,
  maxLag = 10000;
const iso = (t) => new Date(t).toISOString();
const ceiling = (db) => db.prepare('SELECT coalesce(max(seq),0) AS n FROM factHeaders').get().n;
const stateOf = (db) => db.prepare('SELECT cursorSeq,floorSeq FROM watchdogState WHERE singleton=1').get();

// Stream unambiguous canonical JSON. Stop before sorting an oversized key set
// or encoding a large string. Capture limits only affect observation.
function digest(key, material) {
  const hash = createHmac('sha256', key);
  hash.update('AOTUI-W01-match-v1\0');
  let bytes = 0,
    nodes = 0;
  function add(chunk) {
    bytes += Buffer.byteLength(chunk);
    if (bytes > 65536) throw new Error('budget');
    hash.update(chunk);
  }
  function visit(value, depth) {
    if (++nodes > 4096 || depth > 32) throw new Error('budget');
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      add(JSON.stringify(value));
      return;
    }
    if (typeof value === 'string') {
      if (value.length > 65536 - bytes) throw new Error('budget');
      add(JSON.stringify(value));
      return;
    }
    if (Array.isArray(value)) {
      if (value.length > 4096 - nodes) throw new Error('budget');
      add('[');
      for (let i = 0; i < value.length; i++) {
        if (i) add(',');
        visit(value[i], depth + 1);
      }
      add(']');
      return;
    }
    if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
      throw new Error('shape');
    const keys = [];
    let keyBytes = 0;
    for (const name in value)
      if (Object.hasOwn(value, name)) {
        keyBytes += name.length;
        if (keyBytes > 65536 - bytes || keys.length >= 4096 - nodes) throw new Error('budget');
        keys.push(name);
      }
    add('{');
    for (const [n, name] of keys.sort().entries()) {
      const item = Object.getOwnPropertyDescriptor(value, name);
      if (!item || !Object.hasOwn(item, 'value')) throw new Error('shape');
      if (n) add(',');
      add(JSON.stringify(name));
      add(':');
      visit(item.value, depth + 1);
    }
    add('}');
  }
  visit(material, 0);
  return hash.digest('hex');
}

function matching(secret, op, capture) {
  if (!secret) return { exclusion: 'matching_key_unavailable' };
  if (!['effective', 'raw_rejected'].includes(capture?.mode))
    return { exclusion: 'matching_evidence_unavailable' };
  try {
    const { tool, receiver } = capture.target;
    const app = receiver.app;
    const availableTool =
      (tool.kind === 'view-tool' && tool.viewType && tool.toolName) || (tool.kind === 'system' && tool.operation);
    const receiverUsable =
      (receiver.scope === 'view' && app?.instanceId && receiver.viewInstanceId) ||
      (receiver.scope === 'app' && app?.instanceId) ||
      (receiver.scope === 'desktop' && receiver.desktopId) ||
      (receiver.scope === 'installation' && receiver.installationId && receiver.registrationId) ||
      (receiver.scope === 'ref' &&
        app?.instanceId &&
        receiver.viewInstanceId &&
        receiver.refId &&
        capture.originalTurnId);
    if (!availableTool || !receiverUsable || (receiver.scope !== 'desktop' && !op.incarnationId))
      return { exclusion: 'receiver_unverified' };
    if (
      (app?.installationId && app.installationId !== op.installationId) ||
      (receiver.installationId && receiver.installationId !== op.installationId)
    )
      return { exclusion: 'receiver_unverified' };
    const args = capture.mode === 'effective' ? capture.effectiveArgs : capture.rawArgs;
    if (!args || typeof args !== 'object' || Array.isArray(args)) return { exclusion: 'input_unverified' };
    if (capture.mode === 'raw_rejected' && (!capture.originalTurnId || !Array.isArray(capture.refSlots)))
      return { exclusion: 'input_unverified' };
    const tuple = [
      op.agentId,
      op.installationId ?? null,
      op.incarnationId ?? null,
      tool,
      receiver,
      capture.target.originalViewContext ?? null,
      capture.mode,
      args,
    ];
    if (capture.mode === 'raw_rejected') tuple.push(capture.refSlots, capture.originalTurnId);
    if (receiver.scope === 'ref') tuple.push(capture.originalTurnId);
    return { matchKey: secret.keyId + '.' + digest(secret.key, tuple), mode: capture.mode };
  } catch {
    return { exclusion: 'input_uncapturable_or_over_budget' };
  }
}

export function createObservationRecorder(secret) {
  const wall = Date.now(),
    monotonic = performance.now();
  return (db, op, phase, outcome, capture, atMs = Date.now()) => {
    let match;
    try {
      match =
        capture?.mode === 'raw_rejected' && !(phase === 'F' && outcome === 'terminal_rejected_not_dispatched')
          ? { exclusion: 'raw_rejection_unproven' }
          : matching(secret, op, capture);
    } catch {
      match = { exclusion: 'input_uncapturable_or_over_budget' };
    }
    const uncertain = Math.abs(Date.now() - wall - (performance.now() - monotonic)) > 300000;
    db.prepare(
      'INSERT INTO factHeaders(operationId,phase,outcome,atMs,matchKey,inputMode,exclusion) VALUES(?,?,?,?,?,?,?)',
    ).run(
      op.operationId,
      phase,
      outcome,
      atMs,
      match.matchKey ?? null,
      match.mode ?? null,
      uncertain ? 'time_uncertain' : (match.exclusion ?? null),
    );
  };
}

// A gap is independent of the reporting tables. Never advance the normal
// consumer cursor to claim that a discarded interval was processed.
function abandonRange(db, through, reason) {
  const { floorSeq } = stateOf(db);
  if (through <= floorSeq) return;
  db.prepare(
    `INSERT INTO watchdogCoverage VALUES('space',NULL,?,?,?,?)
    ON CONFLICT(scope) DO UPDATE SET toSeq=max(toSeq,excluded.toSeq),reason=excluded.reason,recordedAtMs=excluded.recordedAtMs`,
  ).run(floorSeq + 1, through, reason, Date.now());
  db.prepare('UPDATE watchdogState SET floorSeq=? WHERE singleton=1').run(through);
}

function pruneSlice(db, floor) {
  if (!floor) return;
  const old = db
    .prepare('SELECT incidentId FROM watchdogIncidents WHERE lastSeq<=? ORDER BY firstSeq LIMIT 8')
    .all(floor);
  for (const { incidentId } of old) {
    db.prepare('DELETE FROM watchdogMembers WHERE incidentId=?').run(incidentId);
    db.prepare('DELETE FROM watchdogTriggers WHERE incidentId=?').run(incidentId);
    db.prepare('DELETE FROM watchdogIncidents WHERE incidentId=?').run(incidentId);
  }
  db.prepare(
    'DELETE FROM watchdogObserved WHERE operationId IN(SELECT operationId FROM watchdogObserved WHERE lastSeq<=? LIMIT 128)',
  ).run(floor);
  db.prepare(
    'DELETE FROM watchdogKeys WHERE matchKey IN (SELECT k.matchKey FROM watchdogKeys k WHERE NOT EXISTS(SELECT 1 FROM watchdogObserved o WHERE o.matchKey=k.matchKey) LIMIT 32)',
  ).run();
}

function incident(db, member, branch, members, header, floor) {
  if (
    db.prepare('SELECT 1 FROM watchdogTriggers WHERE operationId=? AND branch=?').get(member.operationId, branch)
  )
    return;
  let group = db.prepare('SELECT * FROM watchdogIncidents WHERE matchKey=? AND sealed=0').get(member.matchKey);
  if (group) {
    const present = db.prepare('SELECT operationId FROM watchdogMembers WHERE incidentId=?').all(group.incidentId);
    const count = new Set([...present.map((x) => x.operationId), ...members]).size;
    if (group.firstSeq <= floor || count > 128) {
      db.prepare('UPDATE watchdogIncidents SET sealed=1 WHERE incidentId=?').run(group.incidentId);
      group = null;
    }
  }
  const isB = branch === 'B';
  const pattern = isB ? 'reissued_while_unresolved_B' : 'repeated_non_success_A';
  if (!group) {
    const counts = db
      .prepare('SELECT count(*) AS total,count(*) FILTER(WHERE agentId=?) AS owned FROM watchdogIncidents')
      .get(member.agentId);
    if (counts.total >= 1024 || counts.owned >= 128) throw new Error('Watchdog report capacity');
    const incidentId = randomUUID();
    db.prepare('INSERT INTO watchdogIncidents VALUES(?,?,?,?,?,?,0,?,?,?,?,?,?,?)').run(
      incidentId,
      member.tenantId,
      member.agentId,
      member.matchKey,
      pattern,
      isB ? 'warning' : 'notice',
      header.seq,
      header.seq,
      header.atMs,
      header.atMs,
      isB ? 1 : 0,
      member.targetRef,
      member.toolName,
    );
    group = { incidentId };
  } else
    db.prepare(
      `UPDATE watchdogIncidents SET lastSeq=?,lastMs=max(lastMs,?),highest=CASE WHEN ? THEN 'warning' ELSE highest END,
    pattern=CASE WHEN ? THEN 'reissued_while_unresolved_B' ELSE pattern END,wasUnresolved=max(wasUnresolved,?) WHERE incidentId=?`,
    ).run(header.seq, header.atMs, isB ? 1 : 0, isB ? 1 : 0, isB ? 1 : 0, group.incidentId);
  for (const opId of members)
    db.prepare('INSERT OR IGNORE INTO watchdogMembers VALUES(?,?)').run(group.incidentId, opId);
  db.prepare('INSERT INTO watchdogTriggers VALUES(?,?,?)').run(member.operationId, branch, group.incidentId);
}

function project(db, h, floor) {
  let row = db.prepare('SELECT * FROM watchdogObserved WHERE operationId=?').get(h.operationId);
  if (!row) {
    const op = db
      .prepare(
        'SELECT o.operationId,o.requestId,o.ordinal,o.agentId,o.installationId,o.incarnationId,o.publicToolName,a.tenantId,a.desktopId FROM operations o JOIN agents a USING(agentId) WHERE operationId=?',
      )
      .get(h.operationId);
    const first = h.phase === 'D';
    const reference = op.incarnationId ? op.installationId + '/' + op.incarnationId : 'desktop/' + op.desktopId;
    db.prepare(
      `INSERT INTO watchdogObserved(operationId,tenantId,agentId,dSeq,dMs,ordinal,requestId,toolName,targetRef,exclusion,outcome,lastSeq,factVersion,timeMs)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,?)`,
    ).run(
      op.operationId,
      op.tenantId,
      op.agentId,
      first ? h.seq : 0,
      h.atMs,
      op.ordinal,
      op.requestId,
      op.publicToolName,
      reference,
      first ? 'matching_evidence_unavailable' : 'original_intent_outside_coverage',
      unobserved,
      h.seq,
      h.atMs,
    );
    row = db.prepare('SELECT * FROM watchdogObserved WHERE operationId=?').get(h.operationId);
  }
  let matchKey = row.matchKey,
    mode = row.mode,
    exclusion = row.exclusion;
  if (!row.dSeq || row.dSeq <= floor) {
    matchKey = null;
    exclusion = 'original_intent_outside_coverage';
  } else if (exclusion === 'matching_identity_conflict' || (matchKey && h.matchKey && matchKey !== h.matchKey)) {
    matchKey = null;
    exclusion = 'matching_identity_conflict';
  } else if (h.matchKey) {
    matchKey = h.matchKey;
    mode = h.inputMode;
    exclusion = null;
  } else if (!matchKey) exclusion = h.exclusion ?? 'matching_evidence_unavailable';
  if (h.exclusion === 'time_uncertain' || row.exclusion === 'time_uncertain') exclusion = 'time_uncertain';
  const isAttempt = h.phase === 'E' || (h.phase === 'F' && h.outcome === 'terminal_rejected_not_dispatched');
  const hadAttempt = row.attemptSeq !== null;
  const firstAttempt = row.attemptSeq ?? (isAttempt ? h.seq : null);
  const outcome = h.phase === 'D' || h.phase === 'E' ? row.outcome : h.outcome;
  const since = unresolved.has(outcome) ? (row.unresolvedFromSeq ?? h.seq) : null;
  db.prepare(
    'UPDATE watchdogObserved SET matchKey=?,mode=?,exclusion=?,attemptSeq=?,outcome=?,lastSeq=?,factVersion=factVersion+1,timeMs=?,unresolvedFromSeq=? WHERE operationId=?',
  ).run(matchKey, mode, exclusion, firstAttempt, outcome, h.seq, h.atMs, since, h.operationId);
  if (!matchKey) return;
  row = { ...row, matchKey, mode, exclusion, attemptSeq: firstAttempt, outcome };
  const key = db.prepare('SELECT * FROM watchdogKeys WHERE matchKey=?').get(matchKey);
  let barrier = Math.max(floor, key?.barrierSeq ?? 0);
  const callCut = h.phase === 'D' || (isAttempt && !hadAttempt);
  const trustedTime = exclusion !== 'time_uncertain' && (!key || h.atMs >= key.lastCallMs);
  if (trustedTime && key && callCut && h.atMs - key.lastCallMs > 1800000) {
    db.prepare('UPDATE watchdogIncidents SET sealed=1 WHERE matchKey=? AND sealed=0').run(matchKey);
    barrier = h.seq - 1;
  }
  if (outcome === 'valid_success') {
    db.prepare('UPDATE watchdogIncidents SET sealed=1 WHERE matchKey=? AND sealed=0').run(matchKey);
    barrier = h.seq;
  }
  db.prepare(
    'INSERT INTO watchdogKeys VALUES(?,?,?) ON CONFLICT(matchKey) DO UPDATE SET barrierSeq=excluded.barrierSeq,lastCallMs=excluded.lastCallMs',
  ).run(matchKey, barrier, callCut ? Math.max(key?.lastCallMs ?? 0, h.atMs) : (key?.lastCallMs ?? h.atMs));
  if (mode === 'effective' && callCut && row.dSeq > floor) {
    const witness = db
      .prepare(
        'SELECT operationId FROM watchdogObserved WHERE matchKey=? AND unresolvedFromSeq IS NOT NULL AND dSeq<? AND dSeq>? ORDER BY unresolvedFromSeq DESC LIMIT 1',
      )
      .get(matchKey, row.dSeq, floor);
    if (witness) incident(db, row, 'B', [witness.operationId, row.operationId], h, floor);
  }
  if (!trustedTime || !nonSuccess.has(outcome) || h.phase !== 'F') return;
  const tail = db
    .prepare(
      'SELECT * FROM watchdogObserved WHERE matchKey=? AND attemptSeq>? AND dSeq>? ORDER BY dSeq DESC,ordinal DESC LIMIT 3',
    )
    .all(matchKey, barrier, floor);
  if (
    tail.length === 3 &&
    tail.every((x) => nonSuccess.has(x.outcome) && x.exclusion !== 'time_uncertain') &&
    Math.max(...tail.map((x) => x.dMs)) - Math.min(...tail.map((x) => x.dMs)) <= 900000
  ) {
    incident(
      db,
      tail[0],
      'A',
      tail.map((x) => x.operationId),
      h,
      floor,
    );
  }
}

function projectBatch(db) {
  const { cursorSeq, floorSeq } = stateOf(db),
    high = ceiling(db);
  const last = Math.max(cursorSeq, floorSeq);
  if (last >= high) return false;
  if (high - last > maxLag) {
    abandonRange(db, high - batchSize, 'consumer_lag_budget');
    return true;
  }
  if (db.prepare('SELECT 1 FROM watchdogObserved LIMIT 1 OFFSET 10000').get()) {
    abandonRange(db, high - 1, 'observation_retention_budget');
  }
  const floor = stateOf(db).floorSeq;
  pruneSlice(db, floor);
  const batch = db
    .prepare('SELECT * FROM factHeaders WHERE seq>? ORDER BY seq LIMIT ?')
    .all(Math.max(last, floor), batchSize);
  // D is one committed response. Do not leave the read watermark inside its
  // ordered intent batch (the D-admission contract caps it at 128).
  const end = batch.at(-1);
  if (end?.phase === 'D' && batch.length === batchSize) {
    const request = db.prepare('SELECT requestId FROM operations WHERE operationId=?').get(end.operationId);
    const same = db
      .prepare(
        `SELECT h.* FROM factHeaders h JOIN operations o USING(operationId) WHERE o.requestId=? AND h.phase='D' AND h.seq>? ORDER BY h.seq LIMIT 128`,
      )
      .all(request.requestId, end.seq);
    batch.push(...same);
  }
  for (const h of batch) project(db, h, floor);
  if (batch.length) db.prepare('UPDATE watchdogState SET cursorSeq=? WHERE singleton=1').run(batch.at(-1).seq);
  return batch.length > 0 && batch.at(-1).seq < high;
}

function report(db, group, floor, asOfSeq) {
  const members = db
    .prepare(
      `SELECT m.operationId,o.outcome,o.requestId,o.ordinal,o.factVersion,o.timeMs,o.exclusion FROM watchdogMembers m
    LEFT JOIN watchdogObserved o USING(operationId) WHERE m.incidentId=? ORDER BY
    CASE WHEN o.outcome IN('unresolved_accepted','unresolved_unknown') THEN 0 ELSE 1 END,o.dSeq,m.operationId LIMIT 128`,
    )
    .all(group.incidentId);
  const missing = group.firstSeq <= floor || members.some((m) => !m.outcome || m.exclusion);
  const outstanding = members.some((m) => unresolved.has(m.outcome));
  const openAttempt = members.some((m) => m.outcome === unobserved);
  const evidenceStatus = missing
    ? 'incomplete'
    : outstanding
      ? 'unresolved'
      : openAttempt
        ? 'incomplete'
        : group.wasUnresolved
          ? 'evidence_reconciled'
          : 'terminal_only';
  return {
    incidentId: group.incidentId,
    ruleVersion: rule,
    patternKind: group.pattern,
    severity: group.highest,
    highestSeverity: group.highest,
    sealed: !!group.sealed,
    evidenceStatus,
    agentId: group.agentId,
    targetInstallationRef: group.targetRef,
    publicToolName: group.toolName,
    firstObservedAt: iso(group.firstMs),
    lastObservedAt: iso(group.lastMs),
    uniqueMemberCount: members.length,
    triggerCount: db.prepare('SELECT count(*) AS n FROM watchdogTriggers WHERE incidentId=?').get(group.incidentId)
      .n,
    samples: members.slice(0, 16).map((m) => ({
      operationId: m.operationId,
      requestCorrelation: m.requestId ?? null,
      callOrdinal: m.ordinal ?? null,
      outcomeClass: m.outcome ?? 'insufficient_evidence',
      factVersion: m.factVersion ?? 0,
      observedAt: iso(m.timeMs ?? group.lastMs),
    })),
    asOfSeq,
  };
}

function pageToken(secret, tenantId, agentId, seq, through) {
  const payload = Buffer.from(JSON.stringify([tenantId, agentId, seq, through])).toString('base64url');
  return (
    payload +
    '.' +
    createHmac('sha256', secret)
      .update('AOTUI-W01-cursor-v1\0' + payload)
      .digest('base64url')
  );
}

export function watchdogService({ read, maintenance, secret, spaceId }) {
  let scheduled = null,
    stopped = false,
    failures = 0;
  const cursorKey = secret?.key ?? Buffer.from(spaceId);
  function advance() {
    if (stopped) return false;
    try {
      const more = maintenance(projectBatch);
      failures = 0;
      return more;
    } catch (err) {
      if (err.code === 'HOST_STORAGE_UNAVAILABLE' || err.code === 'HOST_SPACE_IDENTITY') return false;
      if (++failures < 3) return true;
      maintenance((db) => abandonRange(db, ceiling(db), 'observation_projection_incomplete'));
      failures = 0;
      return false;
    }
  }
  function schedule() {
    if (stopped || scheduled !== null) return;
    scheduled = setImmediate(() => {
      scheduled = null;
      try {
        if (advance()) schedule();
      } catch {
        /* The shared storage gate records any actual SQLite I/O failure. */
      }
    });
  }
  function query(tenantId, { cursor, limit = 25, agentId = null } = {}) {
    id(tenantId);
    if (agentId !== null) id(agentId);
    const size = Number(limit);
    if (!Number.isSafeInteger(size) || size < 1 || size > 100)
      invalid('Watchdog page size must be between 1 and 100.');
    return read((db) => {
      if (agentId && !db.prepare('SELECT 1 FROM agents WHERE tenantId=? AND agentId=?').get(tenantId, agentId)) {
        unavailable();
      }
      const scoped = ` FROM operations o JOIN agents a USING(agentId) JOIN factHeaders h USING(operationId)
        WHERE a.tenantId=? AND (? IS NULL OR o.agentId=?)`;
      const args = [tenantId, agentId, agentId];
      const asOfSeq = db.prepare('SELECT coalesce(max(h.seq),0) AS n' + scoped).get(...args).n;
      const { cursorSeq, floorSeq } = stateOf(db);
      const projected = Math.min(asOfSeq, cursorSeq),
        floor = Math.min(asOfSeq, floorSeq);
      let before = Number.MAX_SAFE_INTEGER,
        through = projected;
      if (cursor !== undefined && cursor !== null) {
        try {
          if (typeof cursor !== 'string' || cursor.length > 4096) throw Error();
          const [t, a, n, upper] = JSON.parse(Buffer.from(cursor.split('.')[0], 'base64url').toString('utf8'));
          if (
            t !== tenantId ||
            a !== agentId ||
            !Number.isSafeInteger(n) ||
            !Number.isSafeInteger(upper) ||
            n < 1 ||
            upper > projected ||
            pageToken(cursorKey, t, a, n, upper) !== cursor
          )
            throw Error();
          before = n;
          through = upper;
        } catch {
          invalid('The report cursor belongs to a different tenant, Agent, or query.');
        }
      }
      const groups = db
        .prepare(
          `SELECT * FROM watchdogIncidents WHERE tenantId=? AND (? IS NULL OR agentId=?) AND firstSeq<? AND firstSeq<=?
        ORDER BY firstSeq DESC LIMIT ?`,
        )
        .all(...args, before, through, size + 1);
      const counts = db
        .prepare(
          `SELECT exclusion,count(*) AS n FROM watchdogObserved WHERE tenantId=? AND (? IS NULL OR agentId=?) GROUP BY exclusion`,
        )
        .all(...args);
      const excludedReasonCounts = {};
      let matchable = 0,
        excluded = 0;
      for (const { exclusion, n } of counts) {
        if (exclusion) {
          excluded += n;
          excludedReasonCounts[exclusion] = n;
        } else matchable += n;
      }
      const gaps = [];
      for (const lost of db
        .prepare(
          "SELECT * FROM watchdogCoverage WHERE scope='space' OR agentId IN(SELECT agentId FROM agents WHERE tenantId=? AND (? IS NULL OR agentId=?))",
        )
        .all(...args)) {
        if (lost.fromSeq > asOfSeq && asOfSeq !== 0) continue;
        gaps.push({
          gapId: 'gap-' + (lost.agentId ?? 'space') + '-' + lost.fromSeq,
          fromSeq: Math.min(asOfSeq, lost.fromSeq),
          toSeq: Math.min(asOfSeq, lost.toSeq),
          reason: lost.reason,
          affectedScope: lost.agentId ? 'agent' : 'space',
          agentId: lost.agentId,
          recordedAt: iso(lost.recordedAtMs),
        });
      }
      const asOf = iso(Date.now());
      if (asOfSeq > Math.max(projected, floor))
        gaps.push({
          gapId: 'consumer-' + asOfSeq,
          fromSeq: Math.max(projected, floor) + 1,
          toSeq: asOfSeq,
          reason: 'projection_not_yet_committed',
          affectedScope: agentId ? 'agent' : 'space',
          agentId,
          recordedAt: asOf,
        });
      const items = groups.slice(0, size).map((g) => report(db, g, floor, projected)),
        hasMore = groups.length > size;
      return {
        autoInterventionEnabled: false,
        asOfSeq,
        committedCursorSeq: projected,
        gcFloorSeq: floor,
        coverageStatus: !secret ? 'unavailable' : gaps.length || excluded ? 'partial_with_gaps' : 'complete',
        coverageSummary: {
          processedCount: floor ? null : matchable + excluded,
          matchableCount: floor ? null : matchable,
          excludedCount: floor ? null : excluded,
          excludedReasonCounts,
        },
        coverageGaps: gaps,
        items,
        hasMore,
        nextCursor: hasMore ? pageToken(cursorKey, tenantId, agentId, groups[size - 1].firstSeq, through) : null,
        asOf,
      };
    });
  }
  return {
    schedule,
    stop() {
      stopped = true;
      if (scheduled !== null) clearImmediate(scheduled);
    },
    methods: {
      watchdogReports: query,
      runWatchdogMaintenance() {
        const more = advance();
        if (more) schedule();
        return { more };
      },
      recordWatchdogCoverageGap({ throughSeq, reason }) {
        if (!['observation_retention_budget', 'consumer_lag_budget', 'verified_coverage_loss'].includes(reason))
          invalid('Unknown coverage gap reason.');
        return maintenance((db) => {
          if (!Number.isSafeInteger(throughSeq) || throughSeq < 0 || throughSeq > ceiling(db))
            conflict('Invalid observation floor.');
          abandonRange(db, throughSeq, reason);
          return stateOf(db);
        });
      },
    },
  };
}
