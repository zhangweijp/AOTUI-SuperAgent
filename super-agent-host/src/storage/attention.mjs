import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { fail, hashValue } from './files.mjs';
import { currentGrant } from './registry.mjs';
import { attentionIssuedAt, conflict, forbidden, id, invalid, pageSize } from './validation.mjs';

const fields = new Set(['requestId', 'agentId', 'installationId', 'incarnationId', 'grantId', 'issuedAtMs']);
const select =
  'SELECT attentionId,principalId,requestId,agentId,installationId,incarnationId,grantId,issuedAtMs,acceptedAtMs,status,handoffRequestId,blockedReason,attempts,retryAtMs FROM attention';

export function attentionMethods({ read, write, finish, hostEpoch }, options = {}) {
  const {
    attentionWindowMs = 7 * 86400000,
    allowedSkewMs = 300000,
    maxPendingPerAgent = 256,
    maxPendingTotal = 4096,
  } = options;
  for (const n of [attentionWindowMs, maxPendingPerAgent, maxPendingTotal]) {
    if (!Number.isSafeInteger(n) || n < 1) invalid('Invalid Attention admission limits.');
  }
  if (!Number.isSafeInteger(allowedSkewMs) || allowedSkewMs < 0) invalid('Invalid allowed clock skew.');
  const initialWall = Date.now(),
    initialMonotonic = performance.now();
  function time(db) {
    const now = Date.now();
    const meta = db.prepare('SELECT dedupCutoffMs,lastAttentionMs FROM hostMeta WHERE singleton=1').get();
    const elapsedWall = now - initialWall;
    if (
      now + allowedSkewMs < meta.lastAttentionMs ||
      Math.abs(elapsedWall - (performance.now() - initialMonotonic)) > Math.max(1000, allowedSkewMs)
    ) {
      fail('HOST_CLOCK_UNCERTAIN', 'The trusted clock must be verified before a new time-sensitive admission.');
    }
    return { now, cutoff: Math.max(meta.dedupCutoffMs, now - attentionWindowMs - allowedSkewMs) };
  }
  return {
    acceptAttention(auth, request) {
      if (!auth?.principalId || !auth.grantId || auth.grantId !== request?.grantId) forbidden();
      const principalId = id(auth.principalId, 'principalId');
      return write((db) => {
        for (const field of ['agentId', 'installationId', 'incarnationId', 'grantId']) id(request[field], field);
        currentGrant(db, request, principalId);
        if (Object.keys(request).some((key) => !fields.has(key)))
          invalid('Attention accepts only its immutable target and request identity.');
        const issued = attentionIssuedAt(request.requestId, request.grantId);
        if (request.issuedAtMs !== undefined && request.issuedAtMs !== issued)
          invalid('The issue time differs from the original request ID.');
        const { agentId, installationId, incarnationId, grantId, requestId } = request;
        const digest = hashValue([
          principalId,
          requestId,
          agentId,
          installationId,
          incarnationId,
          grantId,
          issued,
        ]);
        const old = db
          .prepare('SELECT attentionId,digest FROM attention WHERE principalId=? AND requestId=?')
          .get(principalId, requestId);
        if (old) {
          if (old.digest !== digest) conflict('This Attention request already has a different binding.');
          return db.prepare(select + ' WHERE attentionId=?').get(old.attentionId);
        }
        const { now, cutoff } = time(db);
        if (issued <= cutoff || issued > now + allowedSkewMs)
          fail('HOST_ATTENTION_EXPIRED', 'The original request is outside the first-admission window.', 409);
        const pending = db
          .prepare(
            "SELECT count(*) AS total, count(*) FILTER(WHERE agentId=?) AS agent FROM attention WHERE status='Pending'",
          )
          .get(agentId);
        if (pending.agent >= maxPendingPerAgent || pending.total >= maxPendingTotal)
          fail('HOST_ATTENTION_CAPACITY', 'Reliable Attention capacity is full.', 429);
        const attentionId = randomUUID();
        db.prepare(
          `INSERT INTO attention(attentionId,principalId,requestId,agentId,installationId,incarnationId,grantId,issuedAtMs,acceptedAtMs,digest,status,acceptedHostEpoch)
          VALUES(?,?,?,?,?,?,?,?,?,?,'Pending',?)`,
        ).run(
          attentionId,
          principalId,
          requestId,
          agentId,
          installationId,
          incarnationId,
          grantId,
          issued,
          now,
          digest,
          hostEpoch,
        );
        db.prepare('UPDATE hostMeta SET lastAttentionMs=max(lastAttentionMs,?) WHERE singleton=1').run(now);
        return db.prepare(select + ' WHERE attentionId=?').get(attentionId);
      });
    },
    retireSupersededHandoffs(members) {
      return write((db) => {
        const retire = db.prepare(`UPDATE attention SET status='TerminalRejected',
          blockedReason='router_handoff_superseded',retryAtMs=NULL
          WHERE attentionId=? AND requestId=? AND principalId=? AND agentId=? AND installationId=?
          AND incarnationId=? AND grantId=? AND status='Pending' AND handoffRequestId IS NULL
          AND NOT EXISTS (SELECT 1 FROM requestMembers m JOIN modelRequests r USING(requestId)
            WHERE m.attentionId=attention.attentionId AND r.status='send_armed')`);
        for (const member of members) {
          const { attentionId, requestId, principalId, agentId, installationId, incarnationId, grantId } = member;
          if (currentGrant(db, member, principalId).appDefinitionId !== 'office') forbidden();
          if (!retire.run(attentionId, requestId, principalId, agentId, installationId, incarnationId, grantId).changes)
            conflict('This Office notice cannot be retired.');
        }
      });
    },
    listUnacknowledgedHandoffs(limit = 100, after = '') {
      return read((db) =>
        db
          .prepare(
            `SELECT a.attentionId,a.requestId,a.agentId,a.installationId,a.incarnationId,a.grantId FROM attention a
        WHERE a.status='HandedOff' AND NOT EXISTS(SELECT 1 FROM handoffAcknowledgements h WHERE h.attentionId=a.attentionId)
        AND a.attentionId>? ORDER BY a.attentionId LIMIT ?`,
          )
          .all(after, pageSize(limit)),
      );
    },
    acknowledgePublishedHandoff(attentionId) {
      return finish((db) => {
        if (!db.prepare("SELECT 1 FROM attention WHERE attentionId=? AND status='HandedOff'").get(id(attentionId)))
          conflict('The original Attention has no committed cognitive handoff.');
        db.prepare('INSERT INTO handoffAcknowledgements VALUES(?,?) ON CONFLICT(attentionId) DO NOTHING').run(
          attentionId,
          Date.now(),
        );
      });
    },
    listPendingAttention(agentId, limit = 100) {
      return read((db) =>
        agentId === undefined
          ? db
              .prepare(select + " WHERE status='Pending' ORDER BY acceptedAtMs,attentionId LIMIT ?")
              .all(pageSize(limit))
          : db
              .prepare(select + " WHERE status='Pending' AND agentId=? ORDER BY acceptedAtMs,attentionId LIMIT ?")
              .all(id(agentId), pageSize(limit)),
      );
    },
    listEligibleAttention(agentId, limit = 100) {
      return read((db) =>
        db
          .prepare(
            select +
              ` WHERE status='Pending' AND agentId=? AND (retryAtMs IS NULL OR retryAtMs<=?)
        AND (blockedReason IS NULL OR blockedReason IN ('retry_scheduled','provider_retrying')) ORDER BY acceptedAtMs,attentionId LIMIT ?`,
          )
          .all(id(agentId), Date.now(), pageSize(limit)),
      );
    },
    collectExpiredAttention(limit = 100) {
      return write((db) => {
        const { now, cutoff } = time(db);
        db.prepare(
          'UPDATE hostMeta SET dedupCutoffMs=?,lastAttentionMs=max(lastAttentionMs,?) WHERE singleton=1',
        ).run(cutoff, now);
        const { changes } = db
          .prepare(
            `DELETE FROM attention WHERE attentionId IN (
          SELECT a.attentionId FROM attention a WHERE a.status<>'Pending' AND a.issuedAtMs<=?
          AND NOT EXISTS(SELECT 1 FROM requestMembers m WHERE m.attentionId=a.attentionId)
          ORDER BY a.issuedAtMs,a.attentionId LIMIT ?)`,
          )
          .run(cutoff, pageSize(limit));
        return { cutoffMs: cutoff, deleted: changes };
      });
    },
  };
}
