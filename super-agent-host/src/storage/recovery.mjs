import { randomUUID } from 'node:crypto';
import { conflict, id, unavailable } from './validation.mjs';
import { predecessorExit, wasRegistered } from '../launcher/protocol.mjs';
import { fail } from './files.mjs';
import { publish, recoverUnpublishedResponses, refundPausedCandidateAttempts, releaseCandidateAttempts } from './journal.mjs';
import { releaseResource } from './resources.mjs';
import { historicalTransportIds } from './registry.mjs';

// Run under both locks before exposing admission. The parent proof only settles
// resources covered by its trusted process boundary, never remote tool effects.
export function recoverPredecessors(db, space, bound, observe) {
  const latest = db.prepare('SELECT * FROM hostRuns ORDER BY hostEpoch DESC LIMIT 1').get();
  if (latest && latest.hostEpoch >= bound.hostEpoch)
    fail('HOST_LAUNCH_MISMATCH', 'The database generation does not precede this launch.');
  const runs = db.prepare('SELECT * FROM hostRuns WHERE parentObservedExitMs IS NULL ORDER BY hostEpoch').all();
  if (latest && !runs.some((row) => row.hostEpoch === latest.hostEpoch)) runs.push(latest);
  for (const run of runs) {
    const proof = predecessorExit(space, run.hostEpoch);
    if (proof.launchId !== run.launchId || proof.parentPid !== run.parentPid || proof.childPid !== run.childPid) {
      fail('HOST_LAUNCH_MISMATCH', 'The previous database owner differs from its trusted parent evidence.');
    }
    db.prepare('UPDATE hostRuns SET parentObservedExitMs=? WHERE hostEpoch=?').run(
      proof.exitedAtMs,
      run.hostEpoch,
    );
    for (const resource of db
      .prepare("SELECT * FROM resourceRuns WHERE hostEpoch=? AND status<>'released'")
      .all(run.hostEpoch)) {
      if (resource.ownership === 'in_process_worker')
        releaseResource(db, resource, 'predecessor_host_exited', proof.exitedAtMs);
      else {
        db.prepare("UPDATE resourceRuns SET status='unverified' WHERE resourceRunId=?").run(
          resource.resourceRunId,
        );
        db.prepare(
          "UPDATE agents SET recoveryBlocked=1,recoveryBlockReason='external_executor_unverified',controlRevision=controlRevision+1 WHERE agentId=? AND recoveryBlocked=0",
        ).run(resource.agentId);
      }
    }
    for (const req of db
      .prepare("SELECT * FROM modelRequests WHERE hostEpoch=? AND status='send_armed'")
      .all(run.hostEpoch)) {
      if (!refundPausedCandidateAttempts(db, req)) releaseCandidateAttempts(db, req.requestId);
    }
    db.prepare("UPDATE modelRequests SET status='interrupted' WHERE hostEpoch=? AND status='send_armed'").run(
      run.hostEpoch,
    );
    const unfinished = db
      .prepare("SELECT * FROM operations WHERE hostEpoch=? AND status IN ('intended','armed')")
      .all(run.hostEpoch);
    for (const op of unfinished) {
      const status = op.status === 'armed' ? 'unknown' : 'interrupted_before_arm';
      db.prepare('UPDATE operations SET status=? WHERE operationId=?').run(status, op.operationId);
      db.prepare(
        `INSERT INTO operationFacts(operationId,factId,status,digest,source,atMs) VALUES(?,?,?,?,?,?)`,
      ).run(
        op.operationId,
        'host-exit:' + run.launchId,
        status,
        run.launchId,
        'trusted_parent_exit',
        proof.exitedAtMs,
      );
      observe?.(
        db,
        op,
        'recovery',
        status === 'unknown' ? 'unresolved_unknown' : 'intent_or_unobserved_attempt',
        undefined,
        proof.exitedAtMs,
      );
      db.prepare("UPDATE sessions SET continuation='recovery_required' WHERE sourceRequestId=?").run(op.requestId);
    }
    recoverUnpublishedResponses(db, run, proof.exitedAtMs);
  }
  // A fork may have died before writing hostRuns. Check every intervening
  // launch's independently durable exit, without inventing missing DB history.
  for (let epoch = (latest?.hostEpoch ?? 0) + 1; epoch < bound.hostEpoch; epoch++) {
    predecessorExit(space, epoch);
    if (wasRegistered(space, epoch))
      fail(
        'HOST_DATABASE_ROLLBACK',
        'A trusted previous Host registration is missing from the authority database. Offline recovery is required.',
      );
  }
}

// An opportunity is reserved *before* the scheduler starts rebuilding the
// execution package. Losing the child after that commit consumes the chance.
const oldResponsibilities = `
  SELECT 'attention' AS kind,attentionId AS ref FROM attention WHERE agentId=@agent AND status='Pending' AND coalesce(acceptedHostEpoch,0)<@epoch
    AND attentionId NOT IN (SELECT value FROM json_each(@historical))
    AND (providerAttempts=0 OR coalesce(blockedReason,'') NOT IN ('provider_retrying','provider_auth_or_config_error'))
  UNION ALL SELECT 'operation',o.operationId FROM activeRecoveryItems o JOIN modelRequests q USING(requestId)
    JOIN sessions s ON s.sessionId=q.sessionId
    WHERE o.agentId=@agent AND o.hostEpoch<@epoch AND s.archivedAtMs IS NULL
    AND (o.grantId IS NULL OR EXISTS(SELECT 1 FROM grants g WHERE g.grantId=o.grantId AND g.status='active'))
  UNION ALL SELECT 'continuation',s.sourceRequestId FROM sessions s JOIN modelRequests r ON s.sourceRequestId=r.requestId
    WHERE s.agentId=@agent AND s.archivedAtMs IS NULL AND s.continuation<>'idle' AND r.hostEpoch<@epoch
    AND NOT EXISTS(SELECT 1 FROM providerRetryState p WHERE p.sessionId=s.sessionId AND p.sourceRequestId=s.sourceRequestId)`;

export function recoveryMethods({ write, hostEpoch, observe }) {
  return {
    reserveRecoveryActivation(agentId, opportunityId = 'host-activation') {
      id(agentId);
      id(opportunityId);
      return write((db) => {
        const agent = db.prepare('SELECT * FROM agents WHERE agentId=?').get(agentId);
        if (!agent) unavailable();
        if (!agent.enabled || agent.paused || agent.recoveryBlocked)
          return { permitted: false, attempts: 0, reason: agent.recoveryBlockReason ?? 'control_blocked' };
        const scope = { agent: agentId, epoch: hostEpoch, historical: JSON.stringify(historicalTransportIds(db,agentId)) };
        let prior = db.prepare('SELECT * FROM recoveryEpisodes WHERE agentId=? AND completed=0').get(agentId);
        if (prior) {
          const carries = db
            .prepare(
              'SELECT 1 FROM recoveryEpisodeMembers m JOIN (' +
                oldResponsibilities +
                ') r USING(kind,ref) WHERE m.episodeId=@episode LIMIT 1',
            )
            .get({ ...scope, episode: prior.episodeId });
          if (!carries) {
            db.prepare('UPDATE recoveryEpisodes SET completed=1 WHERE episodeId=?').run(prior.episodeId);
            prior = null;
          }
        }
        if (!prior) {
          const members = db.prepare(oldResponsibilities + ' LIMIT 129').all(scope);
          if (!members.length) return { permitted: true, attempts: 0 };
          if (members.length > 128) {
            db.prepare(
              "UPDATE agents SET recoveryBlocked=1,recoveryBlockReason='recovery_evidence_capacity',controlRevision=controlRevision+1 WHERE agentId=?",
            ).run(agentId);
            return { permitted: false, attempts: 0, reason: 'recovery_evidence_capacity' };
          }
          prior = { episodeId: randomUUID(), attempts: 0 };
          db.prepare('INSERT INTO recoveryEpisodes VALUES(?,?,0,0)').run(prior.episodeId, agentId);
          for (const source of members)
            db.prepare('INSERT INTO recoveryEpisodeMembers VALUES(?,?,?)').run(
              prior.episodeId,
              source.kind,
              source.ref,
            );
        }
        const existing = db
          .prepare('SELECT 1 FROM recoveryReservations WHERE episodeId=? AND hostEpoch=? AND opportunityId=?')
          .get(prior.episodeId, hostEpoch, opportunityId);
        if (existing) return { permitted: true, episodeId: prior.episodeId, attempts: prior.attempts };
        if (prior.attempts >= 3) {
          db.prepare(
            "UPDATE agents SET recoveryBlocked=1,recoveryBlockReason='recovery_attempts_exhausted',controlRevision=controlRevision+1 WHERE agentId=?",
          ).run(agentId);
          return { permitted: false, attempts: prior.attempts, reason: 'recovery_attempts_exhausted' };
        }
        db.prepare('INSERT INTO recoveryReservations VALUES(?,?,?)').run(
          prior.episodeId,
          hostEpoch,
          opportunityId,
        );
        db.prepare('UPDATE recoveryEpisodes SET attempts=attempts+1 WHERE episodeId=?').run(prior.episodeId);
        return { permitted: true, episodeId: prior.episodeId, attempts: prior.attempts + 1 };
      });
    },
    recordRecoveryResolution({ operationId, expectedFactVersion, source, evidenceRef }) {
      id(operationId);
      id(evidenceRef);
      if (!['authoritative_app_receipt', 'authorized_human_review'].includes(source))
        conflict('A trusted recovery evidence source is required.');
      return write((db) => {
        const current = db.prepare('SELECT * FROM activeRecoveryItems WHERE operationId=?').get(operationId);
        if (!current || current.factVersion !== expectedFactVersion)
          conflict('The original recovery item has changed.');
        db.prepare("UPDATE runtimeReceiptIssues SET resolvedAtMs=? WHERE operationId=? AND code='EXECUTION_FACT_CONFLICT' AND resolvedAtMs IS NULL")
          .run(Date.now(),operationId);
        const result = db
          .prepare(
            'INSERT INTO operationFacts(operationId,factId,status,digest,source,reference,atMs) VALUES(?,?,?,?,?,?,?)',
          )
          .run(
            operationId,
            'resolved:' + expectedFactVersion,
            'reviewed',
            source,
            'authorized_recovery_resolution',
            JSON.stringify({ source, evidenceRef }),
            Date.now(),
          );
        observe?.(db, current, 'recovery', 'closed_uncertain', undefined);
        const session = db.prepare('SELECT * FROM sessions WHERE agentId=? AND archivedAtMs IS NULL').get(current.agentId);
        if (session && session.continuation === 'recovery_required' && session.sourceRequestId &&
            !db.prepare('SELECT 1 FROM activeRecoveryItems WHERE agentId=? LIMIT 1').get(current.agentId) &&
            !db.prepare('SELECT 1 FROM runtimeReceiptIssues WHERE agentId=? AND resolvedAtMs IS NULL LIMIT 1').get(current.agentId)) {
          const req = db.prepare('SELECT * FROM modelRequests WHERE requestId=?').get(session.sourceRequestId);
          if (req) {
            if (db.prepare('SELECT 1 FROM interactionUnits WHERE requestId=?').get(req.requestId)) {
              db.prepare('UPDATE sessions SET continuation=? WHERE sessionId=?').run(
                req.finishReason === 'tool-calls' ? 'followup_pending' : 'idle',
                session.sessionId,
              );
            } else if (req.status === 'accepted' && req.finishReason === 'tool-calls') {
              const ops = db.prepare('SELECT operationId FROM operations WHERE requestId=? ORDER BY ordinal').all(req.requestId);
              const delivered = ops.map(op => db.prepare('SELECT part FROM toolDeliveries WHERE operationId=?').get(op.operationId));
              if (ops.length && delivered.every(Boolean)) {
                publish(db, req, [
                  { role: 'assistant', content: JSON.parse(req.parts) },
                  { role: 'tool', content: delivered.map(row => JSON.parse(row.part)) },
                ]);
              }
            }
          }
        }
        return { operationId, factVersion: Number(result.lastInsertRowid) };
      });
    },
  };
}
