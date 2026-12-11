import { randomUUID } from 'node:crypto';
import { hashValue } from './files.mjs';
import {
  conflict,
  endpoint,
  forbidden,
  id,
  invalid,
  json,
  managementResult,
  string,
  unavailable,
} from './validation.mjs';

const clock = () => new Date().toISOString();
const installQuery = `SELECT i.*, g.grantId,g.principalId,g.status AS grantStatus,g.updatedAt,g.revision AS grantRevision,
 (SELECT prior.grantId FROM grants prior WHERE prior.incarnationId=i.incarnationId AND prior.revision=g.revision-1) AS previousGrantId
 FROM installations i JOIN grants g ON g.incarnationId=i.incarnationId
 AND g.revision=(SELECT max(z.revision) FROM grants z WHERE z.incarnationId=i.incarnationId)
 WHERE i.uninstalledAt IS NULL`;
const agentQuery = `SELECT a.*,
 (SELECT b.code FROM runtimeReceiptIssues b WHERE b.resolvedAtMs IS NULL AND (b.agentId=a.agentId OR b.agentId IS NULL)
   ORDER BY b.atMs,b.eventId LIMIT 1) AS runtimeReceiptBlock,
 (SELECT count(*) FROM attention x WHERE x.agentId=a.agentId AND x.status='Pending') AS pendingAttentionCount,
 EXISTS(SELECT 1 FROM installations i JOIN grants g USING(incarnationId)
        WHERE i.agentId=a.agentId AND g.status='revoking') AS revocationConverging
 FROM agents a`;

function asAgent(row) {
  if (!row) return null;
  return {
    ...row,
    enabled: !!row.enabled,
    paused: !!row.paused,
    recoveryBlocked: !!row.recoveryBlocked || !!row.runtimeReceiptBlock,
    recoveryBlockReason: row.runtimeReceiptBlock ?? row.recoveryBlockReason,
    revocationConverging: !!row.revocationConverging,
  };
}
function asInstallation(row) {
  return row ? { ...row, enabled: !!row.enabled, toolsEnabled: !!row.toolsEnabled } : null;
}
export function findInstallation(db, agentId, installationId) {
  return asInstallation(
    db.prepare(installQuery + ' AND i.agentId=? AND i.installationId=?').get(agentId, installationId),
  );
}
export function currentGrant(db, target, principalId) {
  const inst = findInstallation(db, target.agentId, target.installationId);
  if (
    !inst?.enabled ||
    inst.incarnationId !== target.incarnationId ||
    inst.grantId !== target.grantId ||
    inst.grantStatus !== 'active' ||
    (principalId !== undefined && principalId !== inst.principalId)
  )
    forbidden();
  const agent = db.prepare('SELECT enabled FROM agents WHERE agentId=?').get(target.agentId);
  if (!agent?.enabled) forbidden();
  return inst;
}
export function runnableAgent(db, agentId) {
  const agent = db.prepare('SELECT * FROM agents WHERE agentId=?').get(id(agentId, 'agentId'));
  if (!agent?.enabled) forbidden();
  if (db.prepare('SELECT 1 FROM runtimeReceiptIssues WHERE resolvedAtMs IS NULL AND (agentId=? OR agentId IS NULL) LIMIT 1').get(agentId))
    conflict('Original Runtime receipt reconciliation remains unresolved.');
  if (agent.paused || agent.recoveryBlocked)
    conflict('The Agent is paused or has an unresolved recovery blocker.');
  return agent;
}
function getAgent(db, agentId) {
  return asAgent(db.prepare(agentQuery + ' WHERE a.agentId=?').get(id(agentId, 'agentId')));
}
function canSetInitialModel(db, agent) {
  if (!agent?.enabled || !agent.paused || agent.recoveryBlocked || agent.revocationConverging) return false;
  const unused = db.prepare("SELECT sessionId FROM sessions WHERE agentId=? AND continuation='idle' AND publicationSeq=0 AND sourceRequestId IS NULL AND activeCheckpointId IS NULL").get(agent.agentId);
  return Boolean(unused && !db.prepare('SELECT 1 FROM modelRequests WHERE sessionId=? LIMIT 1').get(unused.sessionId) &&
    !db.prepare("SELECT 1 FROM resourceRuns WHERE agentId=? AND status<>'released' LIMIT 1").get(agent.agentId));
}
function continuationInstallations(db, agentId) {
  // Keep the business source when the latest Tool was supplied by a passive App.
  return db.prepare(`WITH RECURSIVE chain(sessionId,seq,requestId) AS (
        SELECT u.sessionId,u.publicationSeq,u.requestId FROM sessions s
        JOIN interactionUnits u ON u.sessionId=s.sessionId AND u.requestId=s.sourceRequestId
        WHERE s.agentId=? AND s.continuation='followup_pending'
        UNION ALL
        SELECT u.sessionId,u.publicationSeq,u.requestId FROM chain c
        JOIN interactionUnits u ON u.sessionId=c.sessionId AND u.publicationSeq=c.seq-1
        WHERE NOT EXISTS(SELECT 1 FROM requestMembers m WHERE m.requestId=c.requestId AND m.covered=1)
          AND EXISTS(SELECT 1 FROM operations o WHERE o.requestId=u.requestId)
      ), owners AS (
        SELECT a.installationId,a.incarnationId,a.grantId,0 AS priority,c.seq,0 AS ordinal
        FROM chain c JOIN requestMembers m USING(requestId) JOIN attention a USING(attentionId) WHERE m.covered=1
        UNION ALL
        SELECT o.installationId,o.incarnationId,o.grantId,1,c.seq,o.ordinal
        FROM chain c JOIN operations o USING(requestId) WHERE o.incarnationId IS NOT NULL
      ) SELECT installationId,incarnationId,grantId,MIN(priority)=0 AS covered FROM owners
        GROUP BY installationId,incarnationId,grantId ORDER BY MIN(priority),MAX(seq) DESC,MIN(ordinal),installationId`).all(id(agentId));
}

export function providerScope(db, req, session, requireProvedMember = false) {
  const members=db.prepare(`SELECT a.attentionId FROM requestMembers m JOIN attention a USING(attentionId)
    JOIN installations i ON i.incarnationId=a.incarnationId AND i.agentId=a.agentId AND i.installationId=a.installationId
    JOIN grants g ON g.grantId=a.grantId AND g.incarnationId=i.incarnationId
    WHERE m.requestId=? AND m.covered=0 AND a.agentId=? AND a.status='Pending'
      AND i.enabled=1 AND i.uninstalledAt IS NULL AND g.status='active'
      AND (?=0 OR (a.providerAttempts>0 AND a.blockedReason IN ('provider_retrying','provider_auth_or_config_error','attempt_in_flight')))`)
    .pluck().all(req.requestId,req.agentId,requireProvedMember?1:0);
  let continuation=null;
  if(session?.continuation==='followup_pending' && session.sourceRequestId && session.publicationSeq===req.originalPublicationSeq) {
    const origins=continuationInstallations(db,req.agentId);
    const primary=origins.some(o=>o.covered) ? origins.filter(o=>o.covered) : origins;
    if(primary.some(o=>{
      const current=findInstallation(db,req.agentId,o.installationId);
      return current?.enabled && current.grantStatus==='active' && current.grantId===o.grantId && current.incarnationId===o.incarnationId;
    })) continuation=session.sourceRequestId;
  }
  return {members,continuation};
}

export function providerRefusalPolicy(status) {
  if ([401,403,404].includes(status)) return 'block';
  if ([429,502,503].includes(status)) return 'retry';
  return null;
}

export function currentProviderRetry(db, agentId, importingLegacy = false) {
  const row=db.prepare(`SELECT p.* FROM providerRetryState p JOIN sessions s USING(sessionId) WHERE s.agentId=?`).get(id(agentId));
  if(!row || !providerRefusalPolicy(row.httpStatus)) return null;
  const req=db.prepare('SELECT * FROM modelRequests WHERE requestId=?').get(row.requestId);
  const session=db.prepare('SELECT * FROM sessions WHERE sessionId=?').get(row.sessionId);
  const scope=providerScope(db,req,session,!importingLegacy);
  if(!scope.members.length && !(row.sourceRequestId && row.sourceRequestId===scope.continuation)) return null;
  const permanent=row.retryAtMs===null;
  const detail=permanent && providerRefusalPolicy(row.httpStatus)==='retry'?'PROVIDER_HTTP_'+row.httpStatus+'_RETRIES_EXHAUSTED':'PROVIDER_HTTP_'+row.httpStatus;
  return {attempts:row.failures,httpStatus:row.httpStatus,code:detail,reason:permanent?'provider_auth_or_config_error':'provider_retrying',
    since:new Date(row.sinceMs).toISOString(),retryAt:row.retryAtMs,requestId:row.requestId,
    runId:req.runId,permitId:req.permitId,sourceRequestId:row.sourceRequestId};
}

function resetProviderRetry(db, agentId) {
  const gate=currentProviderRetry(db,agentId);
  // A recovery episode can be retired only when every still-live member is the proved provider duty.
  if(gate) {
    const retired=db.prepare(`UPDATE recoveryEpisodes AS e SET completed=1 WHERE e.agentId=@agent AND e.completed=0
      AND NOT EXISTS(SELECT 1 FROM resourceRuns WHERE agentId=@agent AND ownership='external' AND status='unverified')
      AND NOT EXISTS(SELECT 1 FROM activeRecoveryItems WHERE agentId=@agent)
      AND EXISTS(SELECT 1 FROM recoveryEpisodeMembers owned WHERE owned.episodeId=e.episodeId AND
        ((owned.kind='continuation' AND owned.ref=@source) OR
         (owned.kind='attention' AND owned.ref IN(SELECT attentionId FROM requestMembers WHERE requestId=@request AND covered=0))))
      AND NOT EXISTS(
      SELECT 1 FROM recoveryEpisodeMembers m WHERE m.episodeId=e.episodeId AND (
        (m.kind='attention' AND EXISTS(SELECT 1 FROM attention a WHERE a.attentionId=m.ref AND a.status='Pending'
          AND (a.providerAttempts=0 OR coalesce(a.blockedReason,'') NOT IN ('provider_retrying','provider_auth_or_config_error')))) OR
        (m.kind='continuation' AND EXISTS(SELECT 1 FROM sessions s WHERE s.agentId=@agent AND s.sourceRequestId=m.ref
          AND s.continuation<>'idle' AND m.ref IS NOT @source))))`).run({agent:agentId,source:gate.sourceRequestId,request:gate.requestId});
    if(retired.changes) db.prepare(`UPDATE agents SET recoveryBlocked=0,recoveryBlockReason=NULL
      WHERE agentId=? AND recoveryBlockReason='recovery_attempts_exhausted'`).run(agentId);
  }
  db.prepare(`UPDATE attention AS a SET attempts=max(0,attempts-providerAttempts),providerAttempts=0,
    blockedReason=CASE WHEN blockedReason='attempt_in_flight' THEN blockedReason ELSE NULL END,retryAtMs=NULL
    WHERE agentId=? AND status='Pending' AND providerAttempts>0
    AND blockedReason IN ('provider_retrying','provider_auth_or_config_error','attempt_in_flight')
    AND EXISTS(SELECT 1 FROM grants g JOIN installations i USING(incarnationId) WHERE g.grantId=a.grantId
      AND i.incarnationId=a.incarnationId AND i.agentId=a.agentId AND i.installationId=a.installationId
      AND i.enabled=1 AND i.uninstalledAt IS NULL AND g.status='active')`).run(agentId);
  db.prepare('DELETE FROM providerRetryState WHERE sessionId=(SELECT sessionId FROM sessions WHERE agentId=?)').run(agentId);
}

function getProvisioning(db, principalId, operationKey) {
  const row = db
    .prepare('SELECT * FROM provisioning WHERE principalId=? AND operationKey=?')
    .get(id(principalId), id(operationKey));
  if (!row) return null;
  const { digest, ...op } = row;
  return {
    ...op,
    input: JSON.parse(op.input),
    allocation: JSON.parse(op.allocation),
    error: op.error && JSON.parse(op.error),
  };
}

export function registryMethods({ read, write }) {
  return {
    putModelProfile(input, sameCredentialAs = null) {
      const {
        operationKey,
        profileId = null,
        providerId,
        modelId,
        baseURL,
        credentialRef,
        label = modelId,
      } = input;
      const allowed = new Set([
        'operationKey',
        'profileId',
        'providerId',
        'modelId',
        'baseURL',
        'credentialRef',
        'label',
      ]);
      if (Object.keys(input).some((key) => !allowed.has(key)))
        invalid('The profile accepts metadata and an opaque credential reference only.');
      const metadata = {
        profileId,
        providerId: id(providerId),
        modelId: id(modelId),
        baseURL: endpoint(baseURL),
        credentialRef: id(credentialRef, 'credentialRef'),
        label: id(label, 'label'),
      };
      if (profileId !== null) id(profileId, 'profileId');
      return write((db) =>
        managementResult(db, 'system:profiles', operationKey, metadata, () => {
          const key = profileId ?? randomUUID();
          const prior=db.prepare('SELECT * FROM modelProfiles WHERE profileId=?').get(key);
          const effectiveRef=prior && prior.credentialRef===sameCredentialAs ? prior.credentialRef : credentialRef;
          const changed=prior && (prior.credentialRef!==effectiveRef || ['providerId','modelId','baseURL'].some(field=>prior[field]!==metadata[field]));
          db.prepare(
            `INSERT INTO modelProfiles VALUES(?,?,?,?,?,?,1,?)
          ON CONFLICT(profileId) DO UPDATE SET label=excluded.label,providerId=excluded.providerId,
          modelId=excluded.modelId,baseURL=excluded.baseURL,credentialRef=excluded.credentialRef,
          revision=modelProfiles.revision+?,updatedAt=excluded.updatedAt`,
          ).run(key, label, providerId, modelId, metadata.baseURL, effectiveRef, clock(),changed?1:0);
          if(changed) for(const row of db.prepare('SELECT agentId FROM agents WHERE modelProfileId=?').all(key)) resetProviderRetry(db,row.agentId);
          return db.prepare('SELECT * FROM modelProfiles WHERE profileId=?').get(key);
        }),
      );
    },
    getModelProfile(profileId) {
      return read((db) => db.prepare('SELECT * FROM modelProfiles WHERE profileId=?').get(id(profileId)) ?? null);
    },
    listModelProfiles() {
      return read((db) => db.prepare('SELECT * FROM modelProfiles ORDER BY profileId').all());
    },
    staffingReservation(kind, tenantId, operationKey) {
      if (!['executor','department'].includes(kind)) invalid('Invalid staffing operation.');
      return read(db => {
        const row = db.prepare('SELECT result FROM managementOps WHERE scope=? AND operationKey=?')
          .get(kind + ':' + id(tenantId), id(operationKey));
        return row ? JSON.parse(row.result) : null;
      });
    },
    reserveStaffing(kind, tenantId, operationKey, input, allocation) {
      if (!['executor','department'].includes(kind)) invalid('Invalid staffing operation.');
      return write(db => managementResult(db, kind + ':' + id(tenantId), operationKey, input,
        () => ({ input, allocation })));
    },
    ensureAgentBinding(input) {
      const {
        tenantId,
        agentId,
        name,
        modelProfileId,
        installationId,
        appDefinitionId,
        instructions = '',
        configRef = null,
      } = input;
      for (const key of [tenantId, agentId, name, modelProfileId, installationId, appDefinitionId]) id(key);
      string(instructions, 'instructions');
      for (const key of ['desktopId', 'incarnationId', 'grantId', 'principalId'])
        if (input[key] !== undefined) id(input[key], key);
      if (input.grantId?.includes(':')) invalid('A grant ID cannot contain the Attention ID delimiter.');
      if (configRef !== null) id(configRef);
      return write((db) => {
        if (!db.prepare('SELECT 1 FROM modelProfiles WHERE profileId=?').get(modelProfileId)) unavailable();
        const old = getAgent(db, agentId);
        if (
          old &&
          (old.tenantId !== tenantId ||
            old.name !== name ||
            old.modelProfileId !== modelProfileId ||
            old.instructions !== instructions ||
            (input.desktopId !== undefined && old.desktopId !== input.desktopId))
        ) {
          conflict('The permanent Agent identity is already bound to different configuration.');
        }
        if (!old) {
          db.prepare(
            `INSERT INTO agents(agentId,tenantId,desktopId,name,instructions,modelProfileId,enabled,
            paused,controlRevision,recoveryBlocked,createdAt) VALUES(?,?,?,?,?,?,1,0,1,0,?)`,
          ).run(agentId, tenantId, input.desktopId ?? randomUUID(), name, instructions, modelProfileId, clock());
          db.prepare(
            "INSERT INTO sessions(sessionId,agentId,continuation,sourceRequestId,publicationSeq) VALUES(?,?,'idle',NULL,0)",
          ).run(randomUUID(), agentId);
        }
        const existing = findInstallation(db, agentId, installationId);
        if (existing) {
          if (
            existing.appDefinitionId !== appDefinitionId ||
            existing.configRef !== configRef ||
            ['incarnationId', 'principalId', 'grantId'].some(
              (k) => input[k] !== undefined && input[k] !== existing[k],
            )
          ) {
            conflict('The installation identity is already bound to a different configuration.');
          }
        } else {
          const incarnationId = input.incarnationId ?? randomUUID();
          db.prepare('INSERT INTO installations VALUES(?,?,?,?,?,1,1,NULL)').run(
            incarnationId,
            agentId,
            installationId,
            appDefinitionId,
            configRef,
          );
          db.prepare("INSERT INTO grants VALUES(?,?,?,1,'active',?)").run(
            input.grantId ?? randomUUID(),
            input.principalId ?? randomUUID(),
            incarnationId,
            clock(),
          );
        }
        return { ...getAgent(db, agentId), ...findInstallation(db, agentId, installationId) };
      });
    },
    getAgent(agentId) {
      return read((db) => getAgent(db, agentId));
    },
    getProviderRetry(agentId) {return read(db=>currentProviderRetry(db,agentId));},
    listAgents(tenantId) {
      return read((db) =>
        (tenantId === undefined
          ? db.prepare(agentQuery + ' ORDER BY a.agentId').all()
          : db.prepare(agentQuery + ' WHERE a.tenantId=? ORDER BY a.agentId').all(id(tenantId))
        ).map(asAgent),
      );
    },
    getInstallation(agentId, installationId) {
      return read((db) => findInstallation(db, id(agentId), id(installationId)));
    },
    getInstallationDefinition({ agentId, installationId, incarnationId, grantId }) {
      // Original receipts retain their owner after revocation, uninstall or a different installation at the same name.
      return read(db => db.prepare(`SELECT i.appDefinitionId FROM installations i
        WHERE i.agentId=@agent AND i.installationId=@installation AND i.incarnationId=@incarnation
        AND (@grant IS NULL OR EXISTS(SELECT 1 FROM grants g WHERE g.incarnationId=i.incarnationId AND g.grantId=@grant))`)
        .pluck().get({agent:id(agentId),installation:id(installationId),incarnation:id(incarnationId),grant:grantId == null ? null : id(grantId)}) ?? null);
    },
    getContinuationInstallations(agentId) {
      return read(db => continuationInstallations(db, agentId));
    },
    listInstallationGrants(agentId, installationId) {
      return read(db => db.prepare(`SELECT g.grantId,g.revision,g.status FROM grants g JOIN installations i USING(incarnationId)
        WHERE i.agentId=? AND i.installationId=? AND i.uninstalledAt IS NULL ORDER BY g.revision`).all(id(agentId),id(installationId)));
    },
    listInstallations(agentId) {
      return read((db) =>
        db
          .prepare(installQuery + ' AND i.agentId=? ORDER BY i.installationId')
          .all(id(agentId))
          .map(asInstallation),
      );
    },
    initialModelControlRevision(tenantId, agentId) {
      return read(db => {
        const agent = getAgent(db, agentId);
        return agent?.tenantId === tenantId && canSetInitialModel(db, agent) ? agent.controlRevision : null;
      });
    },
    setInitialEmployeeModel({tenantId,agentId,operationKey,modelProfileId,expectedControlRevision,expectedProfileRevision}, available) {
      [tenantId,agentId,modelProfileId].forEach(value=>id(value));
      for(const revision of [expectedControlRevision,expectedProfileRevision])
        if(!Number.isSafeInteger(revision)||revision<1) invalid('Use current control and model configuration revisions.');
      return write(db=>{
        const agent=getAgent(db,agentId);
        if(!agent || agent.tenantId!==tenantId) unavailable();
        const scope='initial-model:'+tenantId;
        return managementResult(db,scope,operationKey,{agentId,modelProfileId,expectedControlRevision,expectedProfileRevision},()=>{
          if(agent.controlRevision!==expectedControlRevision) conflict('The employee control revision changed.','REVISION_CONFLICT');
          if(!canSetInitialModel(db,agent)) conflict('首次调用前须暂停员工且确认旧资源已释放。');
          const profile=db.prepare('SELECT * FROM modelProfiles WHERE profileId=?').get(modelProfileId);
          if(!profile || !available(profile)) invalid('Choose an existing valid model configuration.');
          if(profile.revision!==expectedProfileRevision) conflict('The selected model configuration changed.','REVISION_CONFLICT');
          if(agent.modelProfileId===modelProfileId) return {agentId,modelProfileId,controlRevision:expectedControlRevision};
          db.prepare('UPDATE agents SET modelProfileId=?,controlRevision=controlRevision+1 WHERE agentId=?').run(modelProfileId,agentId);
          db.prepare("INSERT INTO controlChanges (scope,operationKey,agentId,kind,reason,status) VALUES(?,?,?,'set_initial_model',?,'converged')")
            .run(scope,operationKey,agentId,'Owner changed supervised model selection before any send.');
          return {agentId,modelProfileId,controlRevision:expectedControlRevision+1};
        });
      });
    },
    setControl(input) {
      const {
        tenantId,
        operationKey,
        agentId,
        expectedControlRevision,
        action,
        reason,
        installationId = null,
        grantId = null,
      } = input;
      [tenantId, agentId, action, reason].forEach((value) => id(value));
      if (!Number.isSafeInteger(expectedControlRevision) || expectedControlRevision < 1)
        invalid('A current control revision is required.');
      if (installationId !== null) id(installationId);
      if (grantId !== null) id(grantId);
      return write((db) => {
        const agent = getAgent(db, agentId);
        if (!agent || agent.tenantId !== tenantId) unavailable();
        const scope = 'control:' + tenantId;
        return managementResult(
          db,
          scope,
          operationKey,
          { agentId, expectedControlRevision, action, reason, installationId, grantId },
          () => {
            if (agent.controlRevision !== expectedControlRevision) conflict('The Agent control revision changed.', 'REVISION_CONFLICT');
            const inst = installationId && findInstallation(db, agentId, installationId);
            let status = 'converged';
            switch (action) {
              case 'pause':
              case 'resume':
                if(action==='resume') resetProviderRetry(db,agentId);
                db.prepare('UPDATE agents SET paused=?,pauseReason=? WHERE agentId=?').run(
                  action === 'pause' ? 1 : 0,
                  action === 'pause' ? reason : null,
                  agentId,
                );
                break;
              case 'revoke_app_grant': {
                db.prepare('UPDATE sessions SET activeCheckpointId=NULL WHERE agentId=?').run(agentId);
                if (!inst || inst.grantId !== grantId || inst.grantStatus !== 'active')
                  conflict('The original active grant is required.');
                const live = db
                  .prepare("SELECT 1 FROM resourceRuns WHERE incarnationId=? AND status<>'released'")
                  .get(inst.incarnationId);
                if (live) status = 'requested';
                db.prepare('UPDATE grants SET status=?,updatedAt=? WHERE grantId=?').run(
                  live ? 'revoking' : 'revoked',
                  clock(),
                  grantId,
                );
                db.prepare(
                  "UPDATE attention SET status='TerminalRejected',blockedReason='grant_revoked',retryAtMs=NULL WHERE grantId=? AND status='Pending'",
                ).run(grantId);
                break;
              }
              case 'restore_app_grant':
                if (!inst || inst.grantId !== grantId || inst.grantStatus !== 'revoked')
                  conflict('The previous grant must have completed revocation.');
                db.prepare("INSERT INTO grants VALUES(?,?,?,?,'active',?)").run(
                  randomUUID(),
                  inst.principalId,
                  inst.incarnationId,
                  inst.grantRevision + 1,
                  clock(),
                );
                break;
              case 'retry_close': {
                const outstanding = db
                  .prepare(
                    "SELECT 1 FROM resourceRuns WHERE agentId=? AND (? IS NULL OR incarnationId=?) AND status<>'released'",
                  )
                  .get(agentId, inst?.incarnationId ?? null, inst?.incarnationId ?? null);
                if ((installationId && !inst) || !outstanding)
                  conflict('There is no matching resource close to retry.');
                status = 'requested';
                break;
              }
              case 'clear_recovery_blocker': {
                const external = db
                  .prepare(
                    "SELECT 1 FROM resourceRuns WHERE agentId=? AND ownership='external' AND status='unverified'",
                  )
                  .get(agentId);
                const recoveryFence = agent.recoveryBlockReason?.startsWith('recovery_');
                const unresolved = db
                  .prepare(
                    `SELECT 1 FROM recoveryEpisodeMembers m JOIN recoveryEpisodes e USING(episodeId)
                  WHERE e.agentId=? AND e.completed=0 AND (
                    (m.kind='operation' AND EXISTS(SELECT 1 FROM activeRecoveryItems o WHERE o.operationId=m.ref)) OR
                    (m.kind='attention' AND EXISTS(SELECT 1 FROM attention a WHERE a.attentionId=m.ref AND a.status='Pending')) OR
                    (m.kind='continuation' AND EXISTS(SELECT 1 FROM sessions s WHERE s.sourceRequestId=m.ref AND s.continuation<>'idle'))) LIMIT 1`,
                  )
                  .get(agentId);
                if (!agent.recoveryBlocked || external || (recoveryFence && unresolved))
                  conflict('The recovery blocker has no reliable release evidence.');
                db.prepare('UPDATE agents SET recoveryBlocked=0,recoveryBlockReason=NULL WHERE agentId=?').run(
                  agentId,
                );
                break;
              }
              default:
                invalid('Unknown Host control action.');
            }
            db.prepare('UPDATE agents SET controlRevision=controlRevision+1 WHERE agentId=?').run(agentId);
            db.prepare('INSERT INTO controlChanges VALUES(?,?,?,?,?,?,?)').run(
              scope,
              operationKey,
              agentId,
              inst?.incarnationId ?? null,
              action,
              reason,
              status,
            );
            return getAgent(db, agentId);
          },
        );
      });
    },
    listControlChanges(agentId) {
      return read((db) =>
        db.prepare('SELECT * FROM controlChanges WHERE agentId=? ORDER BY operationKey').all(id(agentId)),
      );
    },
    beginProvisioning({ principalId, operationKey, input, allocation }) {
      id(principalId);
      id(operationKey);
      const source = json(input);
      const digest = hashValue(source);
      return write((db) => {
        const prior = db
          .prepare('SELECT digest FROM provisioning WHERE principalId=? AND operationKey=?')
          .get(principalId, operationKey);
        if (prior && prior.digest !== digest)
          conflict('This provisioning operation key has different parameters.', 'IDEMPOTENCY_CONFLICT');
        if (!prior) {
          id(allocation?.tenantId, 'allocated tenantId');
          const now = clock();
          db.prepare("INSERT INTO provisioning VALUES(?,?,?,?,?,NULL,'in_progress',NULL,?,?)").run(
            principalId,
            operationKey,
            digest,
            source,
            json(allocation),
            now,
            now,
          );
        }
        return getProvisioning(db, principalId, operationKey);
      });
    },
    getProvisioning(principalId, operationKey) {
      return read((db) => getProvisioning(db, principalId, operationKey));
    },
    listProvisionings(principalId) {
      return read((db) =>
        db
          .prepare('SELECT operationKey FROM provisioning WHERE principalId=? ORDER BY createdAt,operationKey')
          .all(id(principalId))
          .map((row) => getProvisioning(db, principalId, row.operationKey)),
      );
    },
    advanceProvisioning({ principalId, operationKey, stage, status = 'in_progress', error = null }) {
      const stages = [null, 'tenant_allocated', 'host_agents_bound', 'office_ready'];
      if (
        !stages.includes(stage) ||
        !['in_progress', 'unknown', 'failed', 'ready'].includes(status) ||
        (status === 'ready') !== (stage === 'office_ready') ||
        (status === 'failed' && !error)
      )
        invalid('Invalid provisioning state.');
      const detail = error === null ? null : json(error, 4096);
      return write((db) => {
        const old = getProvisioning(db, principalId, operationKey);
        if (!old) unavailable();
        const from = stages.indexOf(old.stage),
          to = stages.indexOf(stage);
        if (to < from || old.status === 'ready') return old;
        if (to > from + 1 || (old.status === 'failed' && status !== 'failed'))
          conflict('The recorded provisioning stage does not permit this transition.');
        db.prepare(
          'UPDATE provisioning SET stage=?,status=?,error=?,updatedAt=? WHERE principalId=? AND operationKey=?',
        ).run(stage, status, detail, clock(), principalId, operationKey);
        return getProvisioning(db, principalId, operationKey);
      });
    },
  };
}
