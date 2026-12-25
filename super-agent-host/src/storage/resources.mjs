import { randomUUID } from 'node:crypto';
import { hashValue } from './files.mjs';
import { currentGrant, runnableAgent } from './registry.mjs';
import { conflict, id, invalid, json, pageSize, unavailable } from './validation.mjs';

function getResource(db, resourceRunId) {
  const row = db.prepare('SELECT * FROM resourceRuns WHERE resourceRunId=?').get(id(resourceRunId));
  return row ? { ...row, lastCloseReport: row.lastCloseReport && JSON.parse(row.lastCloseReport) } : null;
}
function closeGrant(db, row) {
  db.prepare("UPDATE grants SET status='revoked',updatedAt=? WHERE grantId=? AND status='revoking'").run(
    new Date().toISOString(),
    row.grantId,
  );
  db.prepare(
    `UPDATE controlChanges SET status='converged' WHERE agentId=? AND status='requested'
    AND (incarnationId=? OR (incarnationId IS NULL AND NOT EXISTS(
      SELECT 1 FROM resourceRuns WHERE agentId=? AND status<>'released')))`,
  ).run(row.agentId, row.incarnationId, row.agentId);
}
function originalIdentity(db, row, target) {
  if (row.runtimeInstanceId && target.instanceId !== row.runtimeInstanceId || target.installationId !== row.installationId ||
      db.prepare('SELECT desktopId FROM agents WHERE agentId=?').get(row.agentId)?.desktopId !== target.desktopId)
    conflict('The original Runtime target does not match this registration.');
  const keys = ['desktopId','registrationId','appId','instanceId'];
  const existing = db.prepare('SELECT * FROM runtimeResourceIdentities WHERE resourceRunId=?').get(row.resourceRunId);
  if (existing && keys.some(key => existing[key] !== target[key])) conflict('The original Runtime identity changed.');
  if (!existing) db.prepare('INSERT INTO runtimeResourceIdentities VALUES(?,?,?,?,?)')
    .run(row.resourceRunId, ...keys.map(key => id(target[key])));
  if (!row.runtimeInstanceId) db.prepare("UPDATE resourceRuns SET runtimeInstanceId=?,status='bound' WHERE resourceRunId=?")
    .run(target.instanceId,row.resourceRunId);
}

export function releaseResource(db, row, reason, releasedAtMs) {
  db.prepare("UPDATE resourceRuns SET status='released' WHERE resourceRunId=?").run(row.resourceRunId);
  db.prepare('INSERT INTO releaseProofs VALUES(?,?,?,0)').run(row.resourceRunId, reason, releasedAtMs);
  closeGrant(db, row);
}

export function resourceMethods({ read, write, finish, hostEpoch }) {
  return {
    beginResource(input) {
      const { agentId, installationId, incarnationId, grantId, ownership } = input;
      if (!['in_process_worker', 'external'].includes(ownership))
        invalid('Specify the trusted executor ownership profile.');
      for (const value of [agentId, installationId, incarnationId, grantId]) id(value);
      return write((db) => {
        runnableAgent(db, agentId);
        currentGrant(db, input);
        const resourceRunId = randomUUID();
        db.prepare(
          `INSERT INTO resourceRuns(resourceRunId,hostEpoch,agentId,installationId,incarnationId,grantId,ownership,status,createdAtMs)
          VALUES(?,?,?,?,?,?,?,'reserved',?)`,
        ).run(resourceRunId, hostEpoch, agentId, installationId, incarnationId, grantId, ownership, Date.now());
        return getResource(db, resourceRunId);
      });
    },
    reserveRejectedStart(input) {
      const { agentId, installationId, incarnationId, grantId, ownership } = input;
      if (!['in_process_worker', 'external'].includes(ownership))
        invalid('Specify the trusted executor ownership profile.');
      for (const value of [agentId, installationId, incarnationId, grantId]) id(value);
      return finish((db) => {
        if (!db.prepare('SELECT 1 FROM agents WHERE agentId=?').get(agentId)) unavailable();
        const inst = db.prepare('SELECT 1 FROM installations WHERE agentId=? AND installationId=? AND incarnationId=?')
          .get(agentId, installationId, incarnationId);
        const grant = db.prepare('SELECT 1 FROM grants WHERE grantId=? AND incarnationId=?')
          .get(grantId, incarnationId);
        if (!inst || !grant) unavailable();
        const resourceRunId = randomUUID();
        db.prepare(
          `INSERT INTO resourceRuns(resourceRunId,hostEpoch,agentId,installationId,incarnationId,grantId,ownership,status,createdAtMs)
          VALUES(?,?,?,?,?,?,?,'reserved',?)`,
        ).run(resourceRunId, hostEpoch, agentId, installationId, incarnationId, grantId, ownership, Date.now());
        return getResource(db, resourceRunId);
      });
    },
    bindResourceInstance({ resourceRunId, runtimeInstanceId }) {
      id(runtimeInstanceId);
      return write((db) => {
        const row = getResource(db, resourceRunId);
        if (!row || row.hostEpoch !== hostEpoch || !['reserved', 'bound'].includes(row.status))
          conflict('The original resource reservation is unavailable.');
        if (row.runtimeInstanceId && row.runtimeInstanceId !== runtimeInstanceId)
          conflict('The resource reservation is bound to another instance.');
        currentGrant(db, row);
        db.prepare("UPDATE resourceRuns SET runtimeInstanceId=?,status='bound' WHERE resourceRunId=?").run(
          runtimeInstanceId,
          resourceRunId,
        );
        return getResource(db, resourceRunId);
      });
    },
    cancelUnstartedResource(resourceRunId) {
      return finish((db) => {
        const row = getResource(db, resourceRunId);
        if (!row || row.hostEpoch !== hostEpoch || row.runtimeInstanceId !== null ||
            !['reserved', 'released'].includes(row.status) ||
            db.prepare('SELECT 1 FROM lifecycleArms WHERE resourceRunId=?').get(resourceRunId))
          conflict('A resource which entered Runtime startup needs original release evidence.');
        // Its trusted coordinator did not enter openApp and retired any Office reservation.
        // There was no App instance to issue a CloseReport or release notification for.
        if (row.status === 'released') return;
        db.prepare("UPDATE resourceRuns SET status='released' WHERE resourceRunId=?").run(resourceRunId);
        closeGrant(db, row);
      });
    },
    bindAllocatedResource({resourceRunId,target}) {
      return finish(db => {
        const row = getResource(db,resourceRunId);
        if (!row || row.hostEpoch !== hostEpoch || row.status === 'released') conflict('The original allocation is unavailable.');
        originalIdentity(db,row,target);
      });
    },
    armLifecyclePhase({ resourceRunId, runtimeInstanceId, phase, target, backendRequestId = null, operationId = null }) {
      id(runtimeInstanceId);
      if (backendRequestId !== null) id(backendRequestId);
      if (!['backend_start', 'initialize', 'open', 'stop', 'close'].includes(phase))
        invalid('Unknown lifecycle phase.');
      const closing = ['stop', 'close'].includes(phase);
      return (closing ? finish : write)((db) => {
        const row = getResource(db, resourceRunId);
        if (
          !row ||
          row.hostEpoch !== hostEpoch ||
          row.status === 'released' ||
          (row.runtimeInstanceId && row.runtimeInstanceId !== runtimeInstanceId)
        )
          conflict('This lifecycle phase does not own the original resource.');
        if (!closing) {
          runnableAgent(db, row.agentId);
          currentGrant(db, row);
        }
        if (operationId !== null) {
          const op = db.prepare('SELECT * FROM operations WHERE operationId=?').get(id(operationId));
          if (
            !op ||
            op.hostEpoch !== hostEpoch ||
            op.agentId !== row.agentId ||
            op.status !== 'armed' ||
            (op.incarnationId && op.incarnationId !== row.incarnationId)
          )
            conflict('The lifecycle operation is not dispatchable for this resource.');
        }
        if (!row.runtimeInstanceId)
          db.prepare("UPDATE resourceRuns SET runtimeInstanceId=?,status='bound' WHERE resourceRunId=?").run(
            runtimeInstanceId,
            resourceRunId,
          );
        if (target) {
          if (target.instanceId !== runtimeInstanceId) conflict('The lifecycle phase belongs to a different Runtime allocation.');
          originalIdentity(db,row,target);
        }
        const authorizationRef = randomUUID();
        db.prepare('INSERT INTO lifecycleArms VALUES(?,?,?,?,?,?,?)').run(
          authorizationRef,
          resourceRunId,
          runtimeInstanceId,
          phase,
          backendRequestId ?? '',
          operationId,
          Date.now(),
        );
        return { authorizationRef };
      });
    },
    recordLifecycleFact({ resourceRunId, eventId, phase, status, backendRequestId = null, issue = null }) {
      id(eventId);
      id(resourceRunId);
      if (
        !['backend_start', 'initialize', 'open', 'stop', 'close'].includes(phase) ||
        !['not-dispatched', 'completed', 'failed', 'unknown'].includes(status)
      )
        invalid('Invalid lifecycle outcome.');
      const detail = issue === null ? null : json(issue, 8192);
      const digest = hashValue([resourceRunId, phase, status, backendRequestId, detail]);
      return finish((db) => {
        const old = db.prepare('SELECT * FROM lifecycleFacts WHERE eventId=?').get(eventId);
        if (old) {
          if (old.digest !== digest) conflict('The original lifecycle receipt conflicts.');
          return { recordRef: old.recordRef };
        }
        const row = getResource(db, resourceRunId);
        if (!row) unavailable();
        const arm = db
          .prepare('SELECT * FROM lifecycleArms WHERE resourceRunId=? AND phase=? AND backendKey=?')
          .get(resourceRunId, phase, backendRequestId ?? '');
        if (!arm && status !== 'not-dispatched') conflict('No original dispatch arm matches this lifecycle fact.');
        const recordRef = randomUUID();
        db.prepare('INSERT INTO lifecycleFacts VALUES(?,?,?,?,?,?,?,?,?)').run(
          eventId,
          resourceRunId,
          arm?.authorizationRef ?? null,
          phase,
          status,
          digest,
          detail,
          recordRef,
          Date.now(),
        );
        return { recordRef };
      });
    },
    getResource(resourceRunId) {
      return read((db) => getResource(db, resourceRunId));
    },
    findRuntimeResource(target) {
      return read(db => db.prepare(`SELECT r.*,i.desktopId,i.registrationId,i.appId,i.instanceId FROM resourceRuns r
        JOIN runtimeResourceIdentities i USING(resourceRunId) WHERE r.hostEpoch=? AND i.instanceId=? AND i.desktopId=?
        AND r.installationId=? AND i.registrationId=? AND i.appId=?`).get(hostEpoch,
        ...['instanceId','desktopId','installationId','registrationId','appId'].map(key => id(target[key]))) ?? null);
    },
    recordDesktopCloseReport({activationId, agentId, report}) {
      if (report?.scope !== 'desktop' || typeof report.resourcesReleased !== 'boolean' ||
          !Array.isArray(report.failures) || !Array.isArray(report.unresolvedInvocations))
        invalid('The original Desktop close report is incomplete.');
      return finish(db => {
        if (db.prepare('SELECT desktopId FROM agents WHERE agentId=?').get(id(agentId))?.desktopId !== report.desktopId)
          conflict('A close report only covers its original Desktop.');
        db.prepare('INSERT INTO desktopCloseReports(activationId,hostEpoch,agentId,desktopId,atMs,report) VALUES(?,?,?,?,?,?)')
          .run(id(activationId),hostEpoch,agentId,report.desktopId,Date.now(),json(report,512 * 1024));
      });
    },
    getLastDesktopCloseReport(agentId) {
      return read(db => {
        const row = db.prepare('SELECT atMs,report FROM desktopCloseReports WHERE agentId=? ORDER BY seq DESC LIMIT 1').get(id(agentId));
        return row ? {...JSON.parse(row.report),closedAt:new Date(row.atMs).toISOString()} : null;
      });
    },
    listResources(agentId) {
      return read((db) =>
        db
          .prepare('SELECT resourceRunId FROM resourceRuns WHERE agentId=? ORDER BY hostEpoch,createdAtMs')
          .all(id(agentId))
          .map((r) => getResource(db, r.resourceRunId)),
      );
    },
    hasUnreleasedResource(incarnationId) {
      return read((db) =>
        Boolean(
          db
            .prepare("SELECT 1 FROM resourceRuns WHERE incarnationId=? AND status<>'released' LIMIT 1")
            .get(id(incarnationId)),
        ),
      );
    },
    recordResourceClose({ resourceRunId, runtimeInstanceId, report }) {
      id(runtimeInstanceId, 'runtimeInstanceId');
      if (typeof report?.resourcesReleased !== 'boolean')
        invalid('The original runtime close report must state resourcesReleased.');
      const body = json(report, 32768);
      return finish((db) => {
        const row = getResource(db, resourceRunId);
        if (!row || row.runtimeInstanceId !== runtimeInstanceId)
          conflict('The close report does not match the original runtime instance.');
        if (row.status === 'released') return row;
        // Reports from a live or already released instance are matched to the
        // original durable reservation, even if a newer grant exists.
        db.prepare('UPDATE resourceRuns SET lastCloseReport=?,status=? WHERE resourceRunId=?').run(
          body,
          'unverified',
          resourceRunId,
        );
        if (report.resourcesReleased) releaseResource(db, row, 'close_released', Date.now());
        return getResource(db, resourceRunId);
      });
    },
    listReleaseProofs(limit = 100, after = '') {
      return read((db) =>
        db
          .prepare(
            `SELECT p.resourceRunId,
        CASE WHEN r.hostEpoch < @epoch AND r.ownership='in_process_worker' AND h.parentObservedExitMs IS NOT NULL
          THEN 'predecessor_host_exited' ELSE p.reason END AS reason,
        CASE WHEN r.hostEpoch < @epoch AND r.ownership='in_process_worker' AND h.parentObservedExitMs IS NOT NULL
          THEN h.parentObservedExitMs ELSE p.releasedAtMs END AS releasedAtMs,
        r.hostEpoch,r.agentId,r.installationId,r.incarnationId,r.runtimeInstanceId
        FROM releaseProofs p JOIN resourceRuns r USING(resourceRunId) JOIN hostRuns h USING(hostEpoch)
        WHERE p.acknowledged=0 AND p.resourceRunId>@after ORDER BY p.resourceRunId LIMIT @limit`,
          )
          .all({ epoch: hostEpoch, after, limit: pageSize(limit) }),
      );
    },
    acknowledgeReleaseProof(resourceRunId) {
      return finish((db) => {
        if (!db.prepare('SELECT 1 FROM releaseProofs WHERE resourceRunId=?').get(id(resourceRunId))) unavailable();
        db.prepare('UPDATE releaseProofs SET acknowledged=1 WHERE resourceRunId=?').run(resourceRunId);
      });
    },
  };
}
