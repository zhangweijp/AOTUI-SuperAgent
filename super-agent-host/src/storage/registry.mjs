import { reasoningLevels, selectedEffort, validateEfforts } from '../model/reasoning.mjs';
import { randomUUID } from 'node:crypto';
import { fail, hashValue, HostStorageError } from './files.mjs';
import { modelEndpoint } from '../model/profiles.mjs';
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
  uniqueIds,
} from './validation.mjs';
import { tHost } from '../i18n/index.mjs';

function staffingScope(kind, tenantId) {
  if (!['executor', 'department', 'position', 'employee'].includes(kind)) invalid('Invalid staffing operation.');
  return (kind === 'position' ? 'employee' : kind) + ':' + id(tenantId);
}

function normalizePersonality(value) {
  if (value === null || value === undefined) return null;
  const trimmed = string(value, 'personality', 2048).trim();
  return trimmed.length ? trimmed : null;
}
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
  requireRunnableSession(db, agent);
  return agent;
}
function getAgent(db, agentId) {
  return asAgent(db.prepare(agentQuery + ' WHERE a.agentId=?').get(id(agentId, 'agentId')));
}
export function currentSession(db, agentId) {
  return db.prepare('SELECT * FROM sessions WHERE agentId=? AND archivedAtMs IS NULL').get(agentId);
}
function modelCutover(session) {
  if (!session || session.modelCutover === null) return null;
  const state = JSON.parse(session.modelCutover);
  if (!state || !['restored','awaiting_source_approval'].includes(state.status))
    conflict('The current model cutover record is invalid.');
  return state;
}
const profileDigest = profile => profile && hashValue([profile.profileId,profile.revision,profile.providerId,profile.baseURL,profile.modelId,profile.credentialRef]);
// Versioned settings are committed with the profile in the existing management
// journal. Older profiles have no declaration and inherit the installed catalog.
const effortScope='system:profile-reasoning';
const effortKey=profile=>hashValue([profile.profileId,profile.revision]);
function withEfforts(db,profile) {
  if (!profile) return profile;
  const row=db.prepare('SELECT result FROM managementOps WHERE scope=? AND operationKey=?').get(effortScope,effortKey(profile));
  return row ? {...profile,reasoningEfforts:JSON.parse(row.result).reasoningEfforts} : profile;
}
const readProfile = (db, profileId) => withEfforts(db,db.prepare('SELECT * FROM modelProfiles WHERE profileId=?').get(profileId));
const sessionDigest = s => hashValue([s.sessionId,s.agentId,s.continuation,s.sourceRequestId,s.publicationSeq,s.activeCheckpointId,s.modelCutover]);
const grantDigest = (db, agentId) => hashValue(db.prepare(installQuery+' AND i.agentId=? ORDER BY i.installationId').all(agentId));

function validationProfile(db, agent, proof) {
  if (proof?.status !== 'awaiting_source_approval' || !agent?.enabled || !agent.paused ||
      agent.recoveryBlocked || agent.revocationConverging || proof.controlRevision !== agent.controlRevision ||
      proof.targetProfileId !== agent.modelProfileId) return null;
  const target = readProfile(db,agent.modelProfileId);
  if (target?.providerId !== 'compatible' || proof.targetProfileRevision !== target.revision ||
      proof.targetProfileDigest !== profileDigest(target)) return null;
  try { return modelEndpoint(target.baseURL) === target.baseURL ? target : null; } catch { return null; }
}

export function modelValidationAuthorization(db, agentId, hostEpoch) {
  const agent = getAgent(db,agentId), session = currentSession(db,agentId), proof = modelCutover(session);
  const validation = proof?.validation;
  if (!validation || validation.hostEpoch !== hostEpoch || validation.notSent || !validationProfile(db,agent,proof)) return null;
  return {agent,session,proof,validation};
}

function validationResult(db, validation, hostEpoch, target) {
  if (!validation.requestId) return {status:!target || validation.notSent || validation.hostEpoch !== hostEpoch ? 'not-sent' : 'queued'};
  const req=db.prepare('SELECT * FROM modelRequests WHERE requestId=?').get(validation.requestId);
  if (req?.status==='accepted') {
    const text=JSON.parse(req.parts).map(part=>part.text).join('');
    return {status:'answered',text};
  }
  const h=req&&db.prepare('SELECT body FROM runSettlements WHERE hostEpoch=? AND agentId=? AND runId=? AND permitId=?')
    .get(req.hostEpoch,req.agentId,req.runId,req.permitId);
  const refused=h&&JSON.parse(h.body).attempts.some(a=>a.attempt?.requestCorrelation===req.requestId&&
    a.attempt.attemptOrdinal===1&&a.transport==='attempted'&&a.httpStatus>=300);
  return {status:refused?'rejected':'sent-unconfirmed'};
}

function mayHandoff(db, agent, session, proof, hostEpoch, quiescent) {
  const office = findInstallation(db,agent.agentId,'office');
  return !!office?.enabled && office.appDefinitionId === 'office' && office.grantStatus === 'active' &&
    grantDigest(db,agent.agentId) === proof.grantDigest && !proof.validation?.handoff &&
    (!proof.validation || validationResult(db,proof.validation,hostEpoch,true).status === 'answered') &&
    // A successful isolated probe is deliberately not published as a business interaction.
    cutoverReady(db,agent,session,quiescent,false,proof.validation?.requestId);
}

function requireRunnableSession(db, agent) {
  const current = currentSession(db, agent.agentId);
  if (!current) conflict('The current Session is unavailable.');
  const guard = modelCutover(current);
  if (!guard) return;
  if (guard.status !== 'restored' || guard.profileDigest !== profileDigest(readProfile(db, agent.modelProfileId))) {
    conflict(tHost('registry.isolatedModel'));
  }
}

function pinnedProfile(db, profileId) {
  return Boolean(db.prepare(`SELECT 1 FROM sessions s
    WHERE s.archivedAtMs IS NULL AND
    (json_extract(s.modelCutover,'$.original.profileId')=? OR
     json_extract(s.modelCutover,'$.profileId')=?) LIMIT 1`).get(profileId,profileId));
}

const sameModelEndpoint = (a,b) => a === b ||
  new URL(a).href.replace(/\/$/, '') === new URL(b).href.replace(/\/$/, '');

function requireModelProfileEdit(db, prior, next) {
  if (!prior) return false;
  const recipientChanged = prior.providerId !== next.providerId || !sameModelEndpoint(prior.baseURL,next.baseURL);
  const changed = recipientChanged || prior.modelId !== next.modelId || prior.credentialRef !== next.credentialRef;
  if (changed && (pinnedProfile(db, prior.profileId) || db.prepare(`SELECT 1 FROM modelRequests
    WHERE modelProfileId=? AND (? OR status IN ('send_armed','accepted')) LIMIT 1`).get(prior.profileId,Number(recipientChanged))))
    conflict(tHost('registry.profileInUse'));
  const levelsChanged=next.reasoningEfforts!==undefined &&
    hashValue(prior.reasoningEfforts??null)!==hashValue(next.reasoningEfforts);
  if (levelsChanged && (pinnedProfile(db,prior.profileId) || db.prepare(`SELECT 1 FROM modelRequests q
    WHERE modelProfileId=? AND (status='send_armed' OR (runId IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM runSettlements h WHERE h.hostEpoch=q.hostEpoch AND h.agentId=q.agentId AND h.runId=q.runId))) LIMIT 1`)
    .get(prior.profileId))) conflict(tHost('registry.profileLockedReasoning'));
  return changed || levelsChanged;
}

function cutoverReady(db, agent, session, quiescent, requireNoPending = true, isolatedProbe = null) {
  return quiescent === true && agent?.paused && settledSession(db,agent,session,requireNoPending,isolatedProbe);
}

function settledSession(db,agent,session,requireNoPending,isolatedProbe = null) {
  return Boolean(agent?.enabled && !agent.recoveryBlocked && !agent.revocationConverging &&
    session?.continuation === 'idle' && (!requireNoPending || agent.pendingAttentionCount === 0) &&
    !db.prepare(`SELECT
      EXISTS(SELECT 1 FROM resourceRuns WHERE agentId=@agent AND status<>'released') OR
      EXISTS(SELECT 1 FROM operations WHERE agentId=@agent AND status IN ('intended','armed')) OR
      EXISTS(SELECT 1 FROM activeRecoveryItems WHERE agentId=@agent) OR
      EXISTS(SELECT 1 FROM runtimeReceiptIssues WHERE agentId=@agent AND resolvedAtMs IS NULL) OR
      EXISTS(SELECT 1 FROM controlChanges WHERE agentId=@agent AND status='requested') OR
      EXISTS(SELECT 1 FROM modelRequests q WHERE q.agentId=@agent AND (
        q.status='send_armed' OR (q.runId IS NOT NULL AND NOT EXISTS(SELECT 1 FROM runSettlements h
          WHERE h.hostEpoch=q.hostEpoch AND h.agentId=q.agentId AND h.runId=q.runId AND h.permitId=q.permitId)) OR
        (q.sessionId=@session AND q.purpose='business' AND q.status='accepted' AND q.requestId IS NOT @probe AND
          NOT EXISTS(SELECT 1 FROM interactionUnits u WHERE u.requestId=q.requestId))))`).pluck()
      .get({agent:agent.agentId,session:session.sessionId,probe:isolatedProbe}));
}

const modelSwitchScope = tenantId => 'model-switch:'+tenantId;
function latestModelSwitch(db, agent) {
  const row = db.prepare(`SELECT result FROM managementOps WHERE scope=?
    AND json_extract(result,'$.decision.agentId')=? ORDER BY json_extract(result,'$.decision.switchRevision') DESC LIMIT 1`)
    .get(modelSwitchScope(agent.tenantId),agent.agentId);
  return row ? JSON.parse(row.result) : null;
}
function modelSwitchBlockReason(db, agent, session, decision) {
  if (decision.sessionId!==session?.sessionId || session.modelCutover!==null ||
      agent.controlRevision!==decision.expectedControlRevision || agent.modelProfileId!==decision.currentProfileId ||
      grantDigest(db,agent.agentId)!==decision.grantDigest)
    return tHost('registry.stateChanged');
  if (readProfile(db,decision.currentProfileId)?.revision!==decision.currentProfileRevision ||
      readProfile(db,decision.modelProfileId)?.revision!==decision.expectedProfileRevision)
    return tHost('registry.profileChanged');
  return null;
}
function modelSwitchDecision(db, agent, session, row) {
  const decision = row?.decision;
  const reason = decision?.status==='pending' && modelSwitchBlockReason(db,agent,session,decision);
  return reason ? {...decision,status:'blocked',reason} : decision ?? null;
}
function saveModelSwitchDecision(db, agent, row, status, reason) {
  const {receipt,decision}=row;
  db.prepare('UPDATE managementOps SET result=? WHERE scope=? AND operationKey=?')
    .run(json({receipt,decision:{...decision,status,...(reason && {reason})}}),modelSwitchScope(agent.tenantId),decision.operationKey);
}
function retireIncompatibleModelSwitch(db, agent) {
  const row = latestModelSwitch(db, agent), decision = row?.decision;
  if (!decision || !['pending', 'blocked'].includes(decision.status) ||
      decision.expectedControlRevision === agent.controlRevision) return;
  const retired = {
    ...decision,
    status: 'available',
    modelProfileId: decision.currentProfileId,
    expectedProfileRevision: decision.currentProfileRevision,
    proofDigest: null,
  };
  if (decision.previousEffort !== undefined) retired.reasoningEffort = decision.previousEffort;
  else delete retired.reasoningEffort;
  delete retired.reason;
  db.prepare('UPDATE managementOps SET result=? WHERE scope=? AND operationKey=?')
    .run(json({ receipt: row.receipt, decision: retired }), modelSwitchScope(agent.tenantId), decision.operationKey);
}

export function readyForModelSwitch(db, agent, session, hostEpoch, applying) {
  return Boolean(agent?.enabled && !agent.paused && !agent.recoveryBlocked && !agent.revocationConverging &&
    session?.modelCutover===null && session.continuation==='idle' &&
    !db.prepare(`SELECT
      EXISTS(SELECT 1 FROM operations WHERE agentId=@agent AND status IN ('intended','armed')) OR
      EXISTS(SELECT 1 FROM activeRecoveryItems WHERE agentId=@agent) OR
      EXISTS(SELECT 1 FROM runtimeReceiptIssues WHERE agentId=@agent AND resolvedAtMs IS NULL) OR
      EXISTS(SELECT 1 FROM controlChanges WHERE agentId=@agent AND status='requested') OR
      EXISTS(SELECT 1 FROM modelRequests q LEFT JOIN hostRuns p
        ON p.hostEpoch=q.hostEpoch AND p.hostEpoch<@epoch AND p.parentObservedExitMs IS NOT NULL
        WHERE q.agentId=@agent AND (
          q.status='send_armed' OR
          (NOT (q.purpose='compaction' AND q.status='accepted' AND q.hostEpoch=@epoch AND q.runId IS @run AND q.permitId IS @permit) AND q.runId IS NOT NULL AND p.hostEpoch IS NULL AND NOT EXISTS(SELECT 1 FROM runSettlements h
            WHERE h.hostEpoch=q.hostEpoch AND h.agentId=q.agentId AND h.runId=q.runId AND h.permitId=q.permitId
            AND json_extract(h.body,'$.kind')<>'cleanup-incomplete')) OR
          (q.sessionId=@session AND q.purpose='business' AND q.status='accepted' AND
            (p.hostEpoch IS NULL OR q.requestId IS @source) AND
            NOT EXISTS(SELECT 1 FROM interactionUnits u WHERE u.requestId=q.requestId))))`).pluck()
      .get({agent:agent.agentId,session:session.sessionId,source:session.sourceRequestId,epoch:hostEpoch,run:applying?.runId??null,permit:applying?.permitId??null}));
}

export function pendingCrashFacts(db, agentId, hostEpoch, limit = 1) {
  return db.prepare(`SELECT o.* FROM activeRecoveryItems o JOIN modelRequests q USING(requestId) JOIN sessions s ON s.sessionId=q.sessionId
    WHERE o.agentId=? AND s.archivedAtMs IS NULL AND (
      o.hostEpoch<? OR (
        o.hostEpoch=? AND q.runId IS NOT NULL AND EXISTS(
          SELECT 1 FROM runSettlements h
          WHERE h.hostEpoch=q.hostEpoch AND h.agentId=q.agentId AND h.runId=q.runId AND h.permitId=q.permitId
        )
      )
    )
    AND (o.grantId IS NULL OR EXISTS(SELECT 1 FROM grants g WHERE g.grantId=o.grantId AND g.status='active'))
    AND NOT EXISTS(SELECT 1 FROM crashHandoffs h WHERE h.hostEpoch=? AND h.operationId=o.operationId AND h.factVersion=o.factVersion)
    ORDER BY o.hostEpoch,o.requestId,o.ordinal LIMIT ?`).all(id(agentId),hostEpoch,hostEpoch,hostEpoch,limit);
}

export function checkOriginalModelAdmission(db, agent, session, hostEpoch, candidates) {
  const {decision}=latestModelSwitch(db,agent) ?? {};
  if (['pending','blocked'].includes(decision?.status) &&
      (candidates.length || (session.continuation==='idle' && !pendingCrashFacts(db,agent.agentId,hostEpoch).length)))
    fail('HOST_MODEL_SWITCH_PENDING','The next business request belongs to the active model selection.',409);
}

export function applyModelSwitch(db, agent, session, hostEpoch, profileRevision, {operationKey,proofDigest,allowedResourceRunIds,runId,permitId}) {
  const row = latestModelSwitch(db,agent), decision = row?.decision;
  if (decision?.status!=='pending' || decision.operationKey!==operationKey || decision.proofDigest!==proofDigest ||
      decision.expectedProfileRevision!==profileRevision || modelSwitchBlockReason(db,agent,session,decision) ||
      !readyForModelSwitch(db,getAgent(db,agent.agentId),session,hostEpoch,{runId,permitId}))
    conflict('The staged model selection no longer owns the next business request.');
  const resources = db.prepare("SELECT * FROM resourceRuns WHERE agentId=? AND status<>'released'").all(agent.agentId);
  if (resources.length!==allowedResourceRunIds.length ||
      !resources.every(row=>row.hostEpoch===hostEpoch && row.ownership==='in_process_worker' && row.status==='bound' &&
        allowedResourceRunIds.includes(row.resourceRunId) && currentGrant(db,row)))
    conflict('The previous execution resources have not been released.');
  const controlRevision = nextControlRevision(agent);
  db.prepare('UPDATE agents SET modelProfileId=?,controlRevision=? WHERE agentId=?')
    .run(decision.modelProfileId,controlRevision,agent.agentId);
  saveModelSwitchDecision(db,agent,row,'applied');
  recordControlFact(db,{scope:modelSwitchScope(agent.tenantId),operationKey,agentId:agent.agentId,kind:'apply_model_switch'});
  return controlRevision;
}

function originalProfile(db, agent, session) {
  const last = db.prepare(`SELECT q.modelProfileId,q.profileRevision FROM interactionUnits u
    JOIN modelRequests q USING(requestId) JOIN modelAttempts a ON a.requestId=q.requestId AND a.attemptOrdinal=q.acceptedAttempt
    WHERE u.sessionId=? AND q.purpose='business' AND q.status='accepted' ORDER BY u.publicationSeq DESC LIMIT 1`).get(session.sessionId);
  const profile = last?.modelProfileId === agent.modelProfileId && readProfile(db,agent.modelProfileId);
  return profile && profile.revision === last.profileRevision ? profile : null;
}

function canRestoreModel(db, agent, session, proof, quiescent, availableProfile) {
  if (proof?.status !== 'awaiting_source_approval' || !cutoverReady(db,agent,session,quiescent,false) ||
      session.publicationSeq !== 0 || session.sourceRequestId !== null || session.activeCheckpointId !== null ||
      agent.controlRevision !== proof.controlRevision || agent.modelProfileId !== proof.targetProfileId ||
      db.prepare('SELECT 1 FROM modelRequests WHERE sessionId=? LIMIT 1').get(session.sessionId) ||
      grantDigest(db,agent.agentId) !== proof.grantDigest) return null;
  const old = db.prepare('SELECT * FROM sessions WHERE sessionId=? AND agentId=? AND archivedAtMs IS NOT NULL')
    .get(proof.original.sessionId,agent.agentId);
  const original = readProfile(db,proof.original.profileId);
  return old && original && sessionDigest(old) === proof.original.sessionDigest && profileDigest(original) === proof.original.profileDigest &&
    availableProfile(original) ? {old,original} : null;
}

function nextControlRevision(agent) {
  if (!Number.isSafeInteger(agent.controlRevision+1)) conflict('The employee control revision is exhausted.');
  return agent.controlRevision+1;
}

function recordControlFact(db,{scope,operationKey,agentId,kind}) {
  db.prepare("INSERT INTO controlChanges(scope,operationKey,agentId,kind,reason,status) VALUES(?,?,?,?,?,'converged')")
    .run(scope,operationKey,agentId,kind,kind);
}

function canSetInitialModel(db, agent) {
  if (!agent?.enabled || !agent.paused || agent.recoveryBlocked || agent.revocationConverging) return false;
  const unused = db.prepare("SELECT sessionId FROM sessions WHERE agentId=? AND archivedAtMs IS NULL AND modelCutover IS NULL AND continuation='idle' AND publicationSeq=0 AND sourceRequestId IS NULL AND activeCheckpointId IS NULL").get(agent.agentId);
  return Boolean(unused && !db.prepare('SELECT 1 FROM modelRequests WHERE agentId=? LIMIT 1').get(agent.agentId) &&
    !db.prepare("SELECT 1 FROM resourceRuns WHERE agentId=? AND status<>'released' LIMIT 1").get(agent.agentId));
}
function continuationInstallations(db, agentId) {
  // Keep the business source when the latest Tool was supplied by a passive App.
  return db.prepare(`WITH RECURSIVE chain(sessionId,seq,requestId) AS (
        SELECT u.sessionId,u.publicationSeq,u.requestId FROM sessions s
        JOIN interactionUnits u ON u.sessionId=s.sessionId AND u.requestId=s.sourceRequestId
        WHERE s.agentId=? AND s.archivedAtMs IS NULL AND s.continuation='followup_pending'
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

export const maxAttentionAttempts = 3;

// Older Hosts stored exhausted transport failures under context_blocked.
// First prove the entire series of unaccepted transports. A later successful
// handoff can clear the current warning, but cannot acknowledge or retry them.
function transportInterruptions(db, agentId) {
  const pending = db.prepare(`SELECT a.attentionId, a.grantId, s.sessionId, s.publicationSeq, s.continuation,
      e.modelProfileId, e.controlRevision, e.recoveryBlocked, p.revision
    FROM attention a JOIN agents e USING(agentId)
    JOIN sessions s ON s.agentId=e.agentId AND s.archivedAtMs IS NULL
    JOIN modelProfiles p ON p.profileId=e.modelProfileId
    JOIN installations i ON i.incarnationId=a.incarnationId AND i.agentId=a.agentId AND i.installationId=a.installationId
    JOIN grants g ON g.grantId=a.grantId AND g.incarnationId=i.incarnationId
    WHERE a.agentId=? AND a.status='Pending' AND a.blockedReason='context_blocked'
      AND a.attempts=? AND a.providerAttempts=0 AND a.handoffRequestId IS NULL
      AND e.enabled=1 AND e.paused=0 AND (e.recoveryBlocked=0 OR e.recoveryBlockReason='recovery_attempts_exhausted')
      AND i.enabled=1 AND i.uninstalledAt IS NULL AND g.status='active'`).all(agentId,maxAttentionAttempts);
  if (!pending.length) return [];
  const requests = db.prepare(`SELECT r.rowid AS ordinal,r.requestId,r.runId,r.permitId,r.status,r.mode,r.purpose,r.sessionId,
      r.controlRevision,r.modelProfileId,r.profileRevision,r.originalPublicationSeq,m.covered,h.body,h.digest,
      EXISTS(SELECT 1 FROM operations o WHERE o.requestId=r.requestId) AS hasOperations
    FROM requestMembers m JOIN modelRequests r USING(requestId)
    LEFT JOIN runSettlements h ON h.agentId=r.agentId AND h.hostEpoch=r.hostEpoch AND h.runId=r.runId AND h.permitId=r.permitId
    WHERE m.attentionId=? AND r.agentId=? ORDER BY r.rowid DESC LIMIT ?`);
  const attempts = db.prepare('SELECT attemptOrdinal,inputDigest FROM modelAttempts WHERE requestId=? ORDER BY attemptOrdinal');
  const laterHandoff = db.prepare(`SELECT 1 FROM interactionUnits u
    JOIN modelRequests r ON r.requestId=u.requestId AND r.sessionId=u.sessionId
    JOIN requestMembers m ON m.requestId=r.requestId AND m.covered=1
    JOIN attention a ON a.attentionId=m.attentionId AND a.handoffRequestId=r.requestId
    WHERE u.sessionId=? AND u.publicationSeq>? AND u.publicationSeq<=?
      AND r.rowid>? AND r.agentId=? AND r.status='accepted' AND r.mode='normal' AND r.purpose='business'
      AND a.agentId=r.agentId AND a.grantId=? AND a.status='HandedOff' LIMIT 1`);
  return pending.flatMap(member => {
    const rows = requests.all(member.attentionId,agentId,maxAttentionAttempts);
    const proven = rows.length === maxAttentionAttempts && rows.every(r => {
      if (r.covered || r.hasOperations || r.status !== 'interrupted' || r.mode !== 'normal' || r.purpose !== 'business' ||
          r.sessionId !== member.sessionId || !r.body || hashValue(r.body) !== r.digest) return false;
      const h = JSON.parse(r.body);
      if (h.agentId !== agentId || h.runId !== r.runId || h.permitId !== r.permitId ||
          h.kind !== 'incomplete-or-failed' || h.issue?.code !== 'E_TRANSPORT_UNCERTAIN' ||
          h.committedBatchRefs?.length || h.unresolvedOperationIds?.length) return false;
      const arms = attempts.all(r.requestId);
      return arms.length > 0 && arms.length === h.attempts?.length && arms.every((arm,index) => {
        const sent = h.attempts[index], a = sent.attempt;
        return sent.transport === 'uncertain' && sent.acceptance === 'not-accepted' &&
          sent.issue?.code === h.issue.code && a?.requestCorrelation === r.requestId &&
          a.run?.runId === r.runId && a.run?.permitId === r.permitId &&
          a.mode === r.mode && a.purpose === r.purpose &&
          a.attemptOrdinal === arm.attemptOrdinal && a.inputDigest === arm.inputDigest;
      });
    });
    if (!proven) return [];
    const retryable = !member.recoveryBlocked && member.continuation === 'idle' && rows.every(r =>
      r.originalPublicationSeq === member.publicationSeq && r.controlRevision === member.controlRevision &&
      r.modelProfileId === member.modelProfileId && r.profileRevision === member.revision);
    const historical = rows.every(r => r.originalPublicationSeq < member.publicationSeq) &&
      !!laterHandoff.get(member.sessionId, rows[0].originalPublicationSeq, member.publicationSeq,
        rows[0].ordinal, agentId, member.grantId);
    return [{ attentionId: member.attentionId, retryable, historical }];
  });
}

// Re-evaluate the same evidence in the recovery transaction. These receipts
// remain Pending for audit and must never become eligible for replay here.
export function historicalTransportIds(db, agentId) {
  return transportInterruptions(db,agentId).filter(row => row.historical).map(row => row.attentionId);
}

export function providerRefusalPolicy(status) {
  if ([401,403,404].includes(status)) return 'block';
  if ([429,502,503].includes(status)) return 'retry';
  return null;
}

export function currentProviderRetry(db, agentId, importingLegacy = false) {
  const row=db.prepare(`SELECT p.* FROM providerRetryState p JOIN sessions s USING(sessionId) WHERE s.agentId=? AND s.archivedAtMs IS NULL`).get(id(agentId));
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

const convergeAgentCloseRequests = (db, agentId) => {
  if (!db.prepare("SELECT 1 FROM resourceRuns WHERE agentId=? AND status<>'released' LIMIT 1").get(agentId)) {
    db.prepare("UPDATE controlChanges SET status='converged' WHERE agentId=? AND incarnationId IS NULL AND status='requested'")
      .run(agentId);
  }
};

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
  db.prepare('DELETE FROM providerRetryState WHERE sessionId=(SELECT sessionId FROM sessions WHERE agentId=? AND archivedAtMs IS NULL)').run(agentId);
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

export function ensureAgentBindingInTransaction(db, input) {
  const {
    tenantId,
    agentId,
    name,
    modelProfileId,
    installationId,
    appDefinitionId,
    instructions = '',
    configRef = null,
    enabled = true,
    personality,
  } = input;
  for (const key of [tenantId, agentId, name, modelProfileId, installationId, appDefinitionId]) id(key);
  string(instructions, 'instructions');
  if (typeof enabled !== 'boolean') invalid('Invalid agent enabled state.');
  const normalizedPersonality = normalizePersonality(personality);
  for (const key of ['desktopId', 'incarnationId', 'grantId', 'principalId'])
    if (input[key] !== undefined) id(input[key], key);
  if (input.grantId?.includes(':')) invalid('A grant ID cannot contain the Attention ID delimiter.');
  if (configRef !== null) id(configRef);
  if (!db.prepare('SELECT 1 FROM modelProfiles WHERE profileId=?').get(modelProfileId)) unavailable();
  const old = getAgent(db, agentId);
  if (
    old &&
    (old.tenantId !== tenantId ||
      old.name !== name ||
      old.modelProfileId !== modelProfileId ||
      old.instructions !== instructions ||
      (personality !== undefined && (old.personality ?? null) !== normalizedPersonality) ||
      (input.desktopId !== undefined && old.desktopId !== input.desktopId))
  ) {
    conflict('The permanent Agent identity is already bound to different configuration.');
  }
  if (!old) {
    db.prepare(
      `INSERT INTO agents(agentId,tenantId,desktopId,name,instructions,personality,modelProfileId,enabled,
      paused,controlRevision,recoveryBlocked,createdAt) VALUES(?,?,?,?,?,?,?,?,0,1,0,?)`,
    ).run(
      agentId,
      tenantId,
      input.desktopId ?? randomUUID(),
      name,
      instructions,
      normalizedPersonality,
      modelProfileId,
      enabled ? 1 : 0,
      clock(),
    );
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
}

export function registryMethods({ read, write, finish, hostEpoch }) {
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
        'expectedRevision',
        'expectedLabel',
        'reasoningEfforts',
        'label',
      ]);
      if (Object.keys(input).some((key) => !allowed.has(key)))
        invalid('The profile accepts metadata and an opaque credential reference only.');
      if (input.reasoningEfforts!==undefined) validateEfforts(providerId,input.reasoningEfforts);
      const metadata = {
        ...(input.reasoningEfforts!==undefined && {reasoningEfforts:input.reasoningEfforts}),
        profileId,
        providerId: id(providerId),
        modelId: id(modelId),
        baseURL: endpoint(baseURL),
        credentialRef: id(credentialRef, 'credentialRef'),
        label: id(label, 'label'),
        ...(input.expectedRevision !== undefined && {expectedRevision:input.expectedRevision, expectedLabel:input.expectedLabel}),
      };
      if (profileId !== null) id(profileId, 'profileId');
      return write((db) =>
        managementResult(db, 'system:profiles', operationKey, metadata, () => {
          const key = profileId ?? randomUUID();
          const prior=readProfile(db,key);
          // Check after replay lookup so a lost response can be recovered with the original key.
          if (input.expectedRevision !== undefined &&
              (!prior || prior.revision !== input.expectedRevision || prior.label !== input.expectedLabel))
            conflict('Model profile changed.', 'REVISION_CONFLICT');
          const effectiveRef=prior && prior.credentialRef===sameCredentialAs ? prior.credentialRef : credentialRef;
          const changed=requireModelProfileEdit(db,prior,{...metadata,credentialRef:effectiveRef});
          const effectiveURL=prior && sameModelEndpoint(prior.baseURL,metadata.baseURL) ? prior.baseURL : metadata.baseURL;
          db.prepare(
            `INSERT INTO modelProfiles VALUES(?,?,?,?,?,?,1,?)
          ON CONFLICT(profileId) DO UPDATE SET label=excluded.label,providerId=excluded.providerId,
          modelId=excluded.modelId,baseURL=excluded.baseURL,credentialRef=excluded.credentialRef,
          revision=modelProfiles.revision+?,updatedAt=excluded.updatedAt`,
          ).run(key, label, providerId, modelId, effectiveURL, effectiveRef, clock(),changed?1:0);
          if(changed) for(const row of db.prepare('SELECT agentId FROM agents WHERE modelProfileId=?').all(key)) resetProviderRetry(db,row.agentId);
          const saved=db.prepare('SELECT * FROM modelProfiles WHERE profileId=?').get(key);
          const sameModel=prior && prior.providerId===providerId && prior.modelId===modelId && sameModelEndpoint(prior.baseURL,effectiveURL);
          const efforts=input.reasoningEfforts===undefined ? (sameModel ? prior.reasoningEfforts : undefined) : input.reasoningEfforts;
          if (efforts!=null && (!prior || changed)) {
            const declaration={reasoningEfforts:efforts};
            managementResult(db,effortScope,effortKey(saved),declaration,()=>declaration);
          }
          return withEfforts(db,saved);
        }),
      );
    },
    checkModelProfileEdit(input) {
      return read(db => requireModelProfileEdit(db, readProfile(db, id(input.profileId)), input));
    },
    getModelProfile(profileId) {
      return read((db) => readProfile(db,id(profileId)) ?? null);
    },
    deleteModelProfile({ operationKey, profileId }) {
      const targetId = id(profileId, 'profileId');
      return write((db) =>
        managementResult(db, 'system:profile-deletes', operationKey, { profileId: targetId }, () => {
          const prior = readProfile(db, targetId);
          if (!prior) unavailable(tHost('registry.profileNotFound'));
          const inAgents = Boolean(db.prepare('SELECT 1 FROM agents WHERE modelProfileId=? LIMIT 1').get(targetId));
          const inRequests = Boolean(db.prepare('SELECT 1 FROM modelRequests WHERE modelProfileId=? LIMIT 1').get(targetId));
          const inCutover = pinnedProfile(db, targetId);
          let inProvisioning = false;
          for (const row of db.prepare("SELECT input FROM provisioning WHERE status IN ('in_progress', 'unknown')").all()) {
            try {
              const parsed = JSON.parse(row.input);
              if (parsed?.modelProfileId === targetId || Object.values(parsed?.roleModelProfileIds ?? {}).includes(targetId)) {
                inProvisioning = true;
                break;
              }
            } catch { /* ignore malformed historical record */ }
          }
          let inSwitch = false;
          for (const row of db.prepare("SELECT result FROM managementOps WHERE scope LIKE 'model-switch:%'").all()) {
            try {
              const parsed = JSON.parse(row.result);
              if (parsed?.decision?.status === 'pending' && parsed.decision.modelProfileId === targetId) {
                inSwitch = true;
                break;
              }
            } catch { /* ignore non-decision op */ }
          }
          if (inAgents || inRequests || inCutover || inProvisioning || inSwitch) {
            conflict(tHost('registry.profileInUseDelete'));
          }
          db.prepare('DELETE FROM modelProfiles WHERE profileId=?').run(targetId);
          const stillUsed = Boolean(db.prepare('SELECT 1 FROM modelProfiles WHERE credentialRef=? LIMIT 1').get(prior.credentialRef));
          return {
            deleted: true,
            profileId: targetId,
            ...(!stillUsed && { unreferencedCredentialRef: prior.credentialRef }),
          };
        }),
      );
    },
    listModelProfiles() {
      return read((db) => db.prepare('SELECT * FROM modelProfiles ORDER BY profileId').all().map(row=>withEfforts(db,row)));
    },
    listModelAssignments() {
      // Pausing does not release a model binding. Pending switches take effect
      // only once agents.modelProfileId changes.
      return read(db => db.prepare(`SELECT modelProfileId, tenantId, COUNT(*) AS employeeCount
        FROM agents WHERE enabled=1 GROUP BY modelProfileId, tenantId ORDER BY tenantId`).all());
    },
    staffingReservation(kind, tenantId, operationKey) {
      const scope = staffingScope(kind, tenantId);
      return read(db => {
        const row = db.prepare('SELECT result FROM managementOps WHERE scope=? AND operationKey=?').get(scope, id(operationKey));
        return row ? JSON.parse(row.result) : null;
      });
    },
    reserveStaffing(kind, tenantId, operationKey, input, allocation) {
      const scope = staffingScope(kind, tenantId);
      const intent = kind === 'employee' || kind === 'position' ? { kind, input } : input;
      return write(db => managementResult(db, scope, operationKey, intent, () => ({ input, allocation })));
    },
    unfinishedDepartments(tenantId) {
      return read(db => db.prepare(`SELECT operationKey,result FROM managementOps
        WHERE scope=? AND json_extract(result,'$.ready') IS NOT 1`).all(staffingScope('department',tenantId))
        .map(row=>({operationKey:row.operationKey,...JSON.parse(row.result)})));
    },
    completeStaffing(kind, tenantId, operationKey, published = false) {
      const scope = staffingScope(kind, tenantId);
      return write(db => {
        const saved = db.prepare('SELECT result FROM managementOps WHERE scope=? AND operationKey=?').get(scope, id(operationKey));
        if (!saved) unavailable();
        const plan = JSON.parse(saved.result);
        if (plan.ready) return;
        const { agentId, desktopId, applications } = plan.allocation;
        const agent = getAgent(db, agentId);
        if (agent?.tenantId !== tenantId || agent.desktopId !== desktopId) unavailable();
        for (const [installationId, binding] of Object.entries(applications)) {
          const current = findInstallation(db, agentId, installationId);
          if (!current?.enabled || current.grantStatus !== 'active' ||
              current.incarnationId !== binding.incarnationId || current.grantId !== binding.grantId ||
              current.principalId !== binding.principalId) {
            conflict('The staffing installation changed before the operation completed.');
          }
        }
        if (kind==='department' && (agent.paused || agent.recoveryBlocked || (plan.activated && !agent.enabled))) {
          conflict('Department head is unavailable.');
        }
        if (!plan.activated) db.prepare('UPDATE agents SET enabled=1 WHERE tenantId=? AND agentId=?').run(tenantId, agentId);
        const ready=kind!=='department' || published;
        db.prepare('UPDATE managementOps SET result=? WHERE scope=? AND operationKey=?')
          .run(json({ ...plan, ...(kind==='department' && {activated:true}), ready }), scope, operationKey);
      });
    },
    ensureAgentBinding(input) {
      return write(db => ensureAgentBindingInTransaction(db, input));
    },
    setAgentPersonality({ tenantId, agentId, operationKey, expectedControlRevision, personality }) {
      id(tenantId, 'tenantId');
      id(agentId, 'agentId');
      if (!Number.isSafeInteger(expectedControlRevision) || expectedControlRevision < 1) {
        invalid('A current control revision is required.');
      }
      const normalized = normalizePersonality(personality);
      return write((db) => {
        const agent = getAgent(db, agentId);
        if (!agent || agent.tenantId !== tenantId) unavailable();
        const scope = 'agent-personality:' + tenantId;
        return managementResult(
          db,
          scope,
          operationKey,
          { agentId, expectedControlRevision, personality: normalized },
          () => {
            const current = getAgent(db, agentId);
            if (!current || current.tenantId !== tenantId) unavailable();
            if (current.controlRevision !== expectedControlRevision) {
              conflict(tHost('registry.controlRevUpdated'), 'REVISION_CONFLICT');
            }
            if ((current.personality ?? null) === normalized) {
              return { agentId, personality: normalized, controlRevision: current.controlRevision };
            }
            const controlRevision = nextControlRevision(current);
            db.prepare('UPDATE agents SET personality = ?, controlRevision = ? WHERE agentId = ?').run(
              normalized,
              controlRevision,
              agentId,
            );
            recordControlFact(db, { scope, operationKey, agentId, kind: 'set_personality' });
            return { agentId, personality: normalized, controlRevision };
          },
        );
      });
    },
    getAgent(agentId) {
      return read((db) => getAgent(db, agentId));
    },
    getProviderRetry(agentId) {return read(db=>currentProviderRetry(db,agentId));},
    transportInterruptions(agentId) {return read(db=>transportInterruptions(db,id(agentId)));},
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
    reconcileAgentApps({ tenantId, agentId, entitledAppIds, retainedForReReviewAppIds = [], availableAppIds = ['memory'] }) {
      id(tenantId, 'tenantId');
      id(agentId, 'agentId');
      if (!Array.isArray(entitledAppIds) || !Array.isArray(retainedForReReviewAppIds) || !Array.isArray(availableAppIds)) {
        invalid('Invalid application entitlement collection.');
      }
      const managedIds = new Set(availableAppIds.map(v => id(v, 'appDefinitionId')).filter(a => a !== 'office'));
      const entitled = new Set(entitledAppIds.map(v => id(v, 'appDefinitionId')).filter(a => managedIds.has(a)));
      const retained = new Set(
        retainedForReReviewAppIds.map(v => id(v, 'appDefinitionId')).filter(a => managedIds.has(a) && !entitled.has(a)),
      );
      const isGovernanceRevoked = (db, targetAgentId, appId) => {
        const row = db
          .prepare(
            `SELECT c.kind FROM controlChanges c
             JOIN installations i ON i.incarnationId = c.incarnationId
             WHERE c.agentId = ? AND i.appDefinitionId = ?
               AND c.kind IN ('revoke_app_grant', 'restore_app_grant')
             ORDER BY c.rowid DESC LIMIT 1`,
          )
          .get(targetAgentId, appId);
        return row?.kind === 'revoke_app_grant';
      };
      return write((db) => {
        const agent = getAgent(db, agentId);
        if (!agent || agent.tenantId !== tenantId) unavailable();
        const at = clock();
        let changed = false;
        let needsClose = false;
        const installed = [];
        const restored = [];
        const revoked = [];
        const uninstalled = [];

        // Pass 1: ensure entitled managed apps are installed and enabled (preserving explicit Governance revocations).
        for (const appId of [...entitled].sort()) {
          const inst = findInstallation(db, agentId, appId);
          if (!inst) {
            const govRevoked = isGovernanceRevoked(db, agentId, appId);
            const incarnationId = randomUUID();
            const grantId = randomUUID();
            const principalId = randomUUID();
            db.prepare('INSERT INTO installations VALUES(?,?,?,?,?,1,1,NULL)').run(
              incarnationId,
              agentId,
              appId,
              appId,
              null,
            );
            db.prepare('INSERT INTO grants VALUES(?,?,?,1,?,?)').run(
              grantId,
              principalId,
              incarnationId,
              govRevoked ? 'revoked' : 'active',
              at,
            );
            changed = true;
            installed.push(appId);
          } else if (!inst.enabled || !inst.toolsEnabled) {
            // Re-enable business entitlement without mutating technical Governance grant state.
            db.prepare('UPDATE installations SET enabled=1,toolsEnabled=1 WHERE incarnationId=? AND uninstalledAt IS NULL').run(
              inst.incarnationId,
            );
            changed = true;
            restored.push(appId);
          } else if (inst.grantStatus === 'revoking') {
            needsClose = true;
          }
        }

        // Pass 2: suspend retained apps by disabling enabled/toolsEnabled (leaving technical grant intact for Governance);
        // disable and uninstall-after-release apps no longer entitled or retained.
        const currentInstalls = db
          .prepare(installQuery + ' AND i.agentId=? ORDER BY i.installationId')
          .all(agentId)
          .map(asInstallation);
        for (const inst of currentInstalls) {
          if (inst.appDefinitionId === 'office' || inst.installationId === 'office') continue;
          if (!managedIds.has(inst.appDefinitionId) || entitled.has(inst.appDefinitionId)) continue;
          const isRetained = retained.has(inst.appDefinitionId);
          const live = db
            .prepare("SELECT 1 FROM resourceRuns WHERE incarnationId=? AND status<>'released'")
            .get(inst.incarnationId);
          if (inst.enabled || inst.toolsEnabled) {
            db.prepare('UPDATE sessions SET activeCheckpointId=NULL WHERE agentId=? AND archivedAtMs IS NULL').run(agentId);
            db.prepare('UPDATE installations SET enabled=0,toolsEnabled=0 WHERE incarnationId=? AND uninstalledAt IS NULL').run(
              inst.incarnationId,
            );
            db.prepare(
              "UPDATE attention SET status='TerminalRejected',blockedReason='grant_revoked',retryAtMs=NULL WHERE grantId=? AND status='Pending'",
            ).run(inst.grantId);
            changed = true;
            revoked.push(inst.installationId);
            if (live) needsClose = true;
          } else if (inst.grantStatus === 'revoking' || live) {
            needsClose = true;
          }

          if (!isRetained && !live) {
            // Mark uninstalled after confirmed release while preserving disk data and avoiding synthetic controlChanges.
            const res = db
              .prepare('UPDATE installations SET uninstalledAt=?,enabled=0,toolsEnabled=0 WHERE incarnationId=? AND uninstalledAt IS NULL')
              .run(at, inst.incarnationId);
            db.prepare("UPDATE grants SET status='revoked',updatedAt=? WHERE grantId=? AND status<>'revoked'").run(
              at,
              inst.grantId,
            );
            if (res.changes > 0) {
              changed = true;
              uninstalled.push(inst.installationId);
            }
          }
        }

        if (changed) {
          db.prepare('UPDATE agents SET controlRevision=controlRevision+1 WHERE agentId=?').run(agentId);
        }
        return {
          agentId,
          changed,
          needsClose,
          installed,
          restored,
          revoked,
          uninstalled,
          controlRevision: getAgent(db, agentId).controlRevision,
        };
      });
    },
    routerHandoffReady(tenantId,agentId) {
      return read(db=>{
        const agent=getAgent(db,agentId), session=currentSession(db,agentId);
        return agent?.tenantId===tenantId && session?.modelCutover===null &&
          Number.isSafeInteger(agent.controlRevision+1) && settledSession(db,agent,session,true);
      });
    },
    // Office owns the role. Reconcile before *any* new business run, including after a lost Owner reply.
    adoptRouterPosition(tenantId,agentId,position) {
      const scope='router-position:'+id(agentId);
      const previous=read(db=>db.prepare(`SELECT operationKey, result FROM managementOps WHERE scope=?
        ORDER BY json_extract(result,'$.controlRevision') DESC LIMIT 1`).get(scope));
      if (position===null && !previous) return;
      if (!position || !['department_router','executor'].includes(position.role))
        conflict(tHost('registry.positionUnconfirmed'));
      const {role,submissionId}=position;
      id(submissionId);
      if (previous?.operationKey===submissionId) {
        const receipt=JSON.parse(previous.result);
        if (receipt.role!==role || receipt.tenantId!==tenantId) conflict(tHost('registry.positionMismatch'));
        return;
      }
      return write(db=>{
        const agent=getAgent(db,agentId), session=currentSession(db,agentId);
        if (agent?.tenantId!==tenantId || session?.modelCutover!==null ||
            !settledSession(db,agent,session,false) ||
            db.prepare('SELECT 1 FROM managementOps WHERE scope=? AND operationKey=?').get(scope,submissionId))
          conflict(tHost('registry.cannotSwitchSession'));
        const controlRevision=nextControlRevision(agent);
        managementResult(db,scope,submissionId,{tenantId,role},()=>{
          db.prepare('UPDATE sessions SET archivedAtMs=? WHERE sessionId=?').run(Date.now(),session.sessionId);
          db.prepare("INSERT INTO sessions(sessionId,agentId,continuation,publicationSeq) VALUES(?,?,'idle',0)").run(randomUUID(),agentId);
          db.prepare('UPDATE agents SET controlRevision=? WHERE agentId=?').run(controlRevision,agentId);
          recordControlFact(db,{scope,operationKey:submissionId,agentId,kind:'router_handoff'});
          return {tenantId,role,controlRevision};
        });
        return controlRevision;
      });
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
          if(!canSetInitialModel(db,agent)) conflict(tHost('registry.mustPauseBeforeInitial'));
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
    stageModelSwitch({tenantId,agentId,employeeId,operationKey,expectedControlRevision,expectedSwitchRevision,
      currentProfileId,currentProfileRevision,modelProfileId,expectedProfileRevision,reasoningEffort}, proofFor) {
      [tenantId,agentId,employeeId,currentProfileId,modelProfileId].forEach(value=>id(value));
      if (![expectedControlRevision,currentProfileRevision,expectedProfileRevision].every(v=>Number.isSafeInteger(v)&&v>0) ||
          !Number.isSafeInteger(expectedSwitchRevision) || expectedSwitchRevision<0)
        invalid('Use current control, selection and model configuration revisions.');
      return write(db=>{
        const agent=getAgent(db,agentId);
        if (agent?.tenantId!==tenantId) unavailable();
        const input={agentId,employeeId,expectedControlRevision,expectedSwitchRevision,currentProfileId,currentProfileRevision,
          modelProfileId,expectedProfileRevision,...(reasoningEffort!==undefined && {reasoningEffort})};
        return managementResult(db,modelSwitchScope(tenantId),operationKey,input,()=>{
          const latest=latestModelSwitch(db,agent)?.decision, session=currentSession(db,agentId);
          const source=readProfile(db,currentProfileId), target=readProfile(db,modelProfileId);
          if (expectedControlRevision!==agent.controlRevision || expectedSwitchRevision!==(latest?.switchRevision??0) ||
              currentProfileId!==agent.modelProfileId || source?.revision!==currentProfileRevision ||
              target?.revision!==expectedProfileRevision)
            conflict('The employee, selection or model configuration revision changed.','REVISION_CONFLICT');
          const switchRevision=expectedSwitchRevision+1, cancel=currentProfileId===modelProfileId;
          if (!Number.isSafeInteger(switchRevision)) conflict('The model selection revision is exhausted.');
          if (reasoningEffort!==undefined && reasoningEffort!=='default' && !reasoningLevels(target).includes(reasoningEffort))
            invalid(tHost('registry.unsupportedReasoning'));
          const previousEffort=selectedEffort(latest,source,session?.sessionId);
          if (!session || ((!cancel || reasoningEffort!==undefined) && (!agent.enabled || agent.paused || agent.recoveryBlocked || agent.revocationConverging ||
              session.modelCutover!==null || !Number.isSafeInteger(agent.controlRevision+1))))
            conflict(tHost('registry.cannotSwitchModel'));
          let proofDigest=null;
          if (!cancel) {
            try { proofDigest=id(proofFor(source,target),'model switch proof'); }
            catch (error) {
              if (error instanceof HostStorageError && error.publicCode==='MODEL_SWITCH_UNVERIFIED') throw error;
              conflict(tHost('registry.targetUnverified'),'MODEL_SWITCH_UNVERIFIED');
            }
          }
          const status=cancel?'available':'pending';
          return {receipt:{status,modelProfileId},decision:{...input,status,switchRevision,operationKey,proofDigest,
            ...(previousEffort && {previousEffort,...(cancel && reasoningEffort===undefined && {reasoningEffort:previousEffort})}),
            sessionId:session.sessionId,grantDigest:grantDigest(db,agentId)}};
        }).receipt;
      });
    },
    getModelSwitch(agentId) {
      return read(db=>{
        const agent=getAgent(db,agentId);
        return agent ? modelSwitchDecision(db,agent,currentSession(db,agentId),latestModelSwitch(db,agent)) : null;
      });
    },
    modelSwitchReady(agentId) {
      return read(db=>readyForModelSwitch(db,getAgent(db,agentId),currentSession(db,agentId),hostEpoch));
    },
    modelSwitchState(tenantId,agentId) {
      id(tenantId);
      return read(db=>{
        const agent=getAgent(db,agentId);
        if (agent?.tenantId!==tenantId) return null;
        const session=currentSession(db,agentId), profile=readProfile(db,agent.modelProfileId);
        const decision=modelSwitchDecision(db,agent,session,latestModelSwitch(db,agent));
        if (!decision && (!agent.enabled || agent.paused || agent.recoveryBlocked || agent.revocationConverging ||
            session?.modelCutover!==null)) return null;
        const status=decision?.status ?? 'available';
        const reason=decision?.reason ?? (status==='pending' && !readyForModelSwitch(db,agent,session,hostEpoch)
          ? tHost('registry.originalUnsettled') : null);
        const effort=selectedEffort(decision,profile,session?.sessionId);
        return {...(effort && {currentEffort:effort}),
          ...(status==='pending' && decision.reasoningEffort && {targetEffort:decision.reasoningEffort}),
          controlRevision:agent.controlRevision,switchRevision:decision?.switchRevision ?? 0,
          currentProfileId:profile.profileId,currentProfileRevision:profile.revision,status,
          ...(status!=='available' && {targetProfileId:decision.modelProfileId}),...(reason && {reason})};
      });
    },
    blockModelSwitch(agentId,operationKey,reason) {
      id(operationKey); id(reason,'model switch reason');
      return write(db=>{
        const agent=getAgent(db,agentId), row=agent&&latestModelSwitch(db,agent);
        if (row?.decision.status!=='pending' || row.decision.operationKey!==operationKey) return false;
        const evidenceChanged=modelSwitchBlockReason(db,agent,currentSession(db,agentId),row.decision);
        saveModelSwitchDecision(db,agent,row,'blocked',evidenceChanged ?? reason);
        return true;
      });
    },
    modelCutoverState(tenantId, agentId, quiescent, availableProfile = () => false, exposeValidation = false, exposeHandoff = false) {
      return read(db => {
        const agent = getAgent(db,agentId);
        if (!agent || agent.tenantId !== tenantId) return null;
        const session = currentSession(db,agentId), proof = modelCutover(session);
        const state = {controlRevision:agent.controlRevision,modelProfileId:agent.modelProfileId};
        if (proof?.status === 'awaiting_source_approval') {
          const target=exposeValidation&&validationProfile(db,agent,proof);
          const ready = target && availableProfile(target);
          const probe = proof.validation?.handoff ? proof.probe : proof.validation;
          return {...state,status:proof.status,originalModelProfileId:proof.original.profileId,
            canRestore:!!canRestoreModel(db,agent,session,proof,quiescent,availableProfile),
            ...(exposeValidation && probe && {validation:validationResult(db,probe,hostEpoch,target)}),
            ...(exposeHandoff && proof.validation?.handoff && {handoff:validationResult(db,proof.validation,hostEpoch,target)}),
            ...(ready && !proof.validation && cutoverReady(db,agent,session,quiescent,false) &&
              {canValidate:true,targetProfileRevision:target.revision}),
            ...(ready && exposeHandoff && mayHandoff(db,agent,session,proof,hostEpoch,quiescent) &&
              {canHandoff:true,targetProfileRevision:target.revision})};
        }
        const original = cutoverReady(db,agent,session,quiescent) && originalProfile(db,agent,session);
        return original && availableProfile(original) ? {...state,status:'available'} : null;
      });
    },
    stageModelCutover({tenantId,agentId,operationKey,expectedControlRevision,modelProfileId,expectedProfileRevision}, availableProfile, quiescent) {
      [tenantId,agentId,modelProfileId].forEach(value=>id(value));
      for(const revision of [expectedControlRevision,expectedProfileRevision])
        if(!Number.isSafeInteger(revision)||revision<1) invalid('Use current control and model configuration revisions.');
      return write(db=>{
        const agent = getAgent(db,agentId);
        if (!agent || agent.tenantId !== tenantId) unavailable();
        const scope = 'stage-model-cutover:'+tenantId;
        return managementResult(db,scope,operationKey,{agentId,expectedControlRevision,modelProfileId,expectedProfileRevision},()=>{
          if (agent.controlRevision !== expectedControlRevision) conflict('The employee control revision changed.','REVISION_CONFLICT');
          if (agent.modelProfileId === modelProfileId) invalid('Select a different model profile.');
          const session = currentSession(db,agentId);
          if (!cutoverReady(db,agent,session,quiescent) || modelCutover(session)?.status === 'awaiting_source_approval')
            conflict(tHost('registry.mustPauseBeforeCutover'));
          const original = originalProfile(db,agent,session);
          if (!original || !availableProfile(original)) conflict(tHost('registry.cannotVerifyOriginal'));
          const target = readProfile(db,modelProfileId);
          if (!target || !availableProfile(target)) invalid('Choose an existing valid model configuration.');
          if (target.revision !== expectedProfileRevision) conflict('The selected model configuration changed.','REVISION_CONFLICT');
          const status = 'awaiting_source_approval', controlRevision = nextControlRevision(agent);
          const proof = {status,controlRevision,targetProfileId:modelProfileId,targetProfileRevision:target.revision,
            targetProfileDigest:profileDigest(target),grantDigest:grantDigest(db,agentId),
            original:{sessionId:session.sessionId,sessionDigest:sessionDigest(session),profileId:original.profileId,profileDigest:profileDigest(original)}};
          db.prepare('UPDATE sessions SET archivedAtMs=? WHERE sessionId=?').run(Date.now(),session.sessionId);
          db.prepare("INSERT INTO sessions(sessionId,agentId,continuation,publicationSeq,modelCutover) VALUES(?,?,'idle',0,?)")
            .run(randomUUID(),agentId,json(proof));
          db.prepare('UPDATE agents SET modelProfileId=?,controlRevision=? WHERE agentId=?').run(modelProfileId,controlRevision,agentId);
          recordControlFact(db,{scope,operationKey,agentId,kind:'stage_model_cutover'});
          return {agentId,modelProfileId,controlRevision,status};
        });
      });
    },
    modelHandoffReceipt(tenantId,operationKey,input) {
      return read(db=>{
        const scope='model-handoff:'+id(tenantId);
        if (!db.prepare('SELECT 1 FROM managementOps WHERE scope=? AND operationKey=?').get(scope,id(operationKey))) return null;
        return managementResult(db,scope,operationKey,input,unavailable);
      });
    },
    validateModelCutover({tenantId,agentId,operationKey,expectedControlRevision,modelProfileId,expectedProfileRevision,content}, availableProfile, quiescent, handoffInput) {
      [tenantId,agentId,modelProfileId].forEach(value=>id(value));
      if (!string(content,'isolated input',handoffInput ? 49152 : 2048).trim() ||
          ![expectedControlRevision,expectedProfileRevision].every(v=>Number.isSafeInteger(v)&&v>0))
        invalid('An explicit new text and current configuration revisions are required.');
      return write(db=>{
        const agent=getAgent(db,agentId);
        if (!agent || agent.tenantId!==tenantId) unavailable();
        const scope=(handoffInput ? 'model-handoff:' : 'validate-model-cutover:')+tenantId;
        return managementResult(db,scope,operationKey,handoffInput ?? {agentId,expectedControlRevision,modelProfileId,expectedProfileRevision,content},()=>{
          const session=currentSession(db,agentId), proof=modelCutover(session);
          const target=validationProfile(db,agent,proof);
          if (agent.controlRevision!==expectedControlRevision || agent.modelProfileId!==modelProfileId ||
              !target || target.revision!==expectedProfileRevision)
            conflict('The selected model or control configuration changed.','REVISION_CONFLICT');
          const ready = handoffInput ? mayHandoff(db,agent,session,proof,hostEpoch,quiescent)
            : !proof.validation && cutoverReady(db,agent,session,quiescent,false);
          if (!ready || !availableProfile(target))
            conflict('The employee is not available for an isolated model validation.');
          const validation={id:randomUUID(),hostEpoch,content,requestId:null};
          if (handoffInput) {
            validation.handoff={employeeId:handoffInput.employeeId,approval:handoffInput.approval};
            if (proof.validation) proof.probe={requestId:proof.validation.requestId};
          }
          db.prepare('UPDATE sessions SET modelCutover=? WHERE sessionId=?').run(json({...proof,validation}),session.sessionId);
          return {agentId,modelProfileId,controlRevision:expectedControlRevision,status:'queued'};
        });
      });
    },
    getModelValidation(agentId) {
      return read(db=>modelValidationAuthorization(db,agentId,hostEpoch)?.validation??null);
    },
    claimModelValidation(agentId, validationId) {
      return write(db=>{
        const current=modelValidationAuthorization(db,agentId,hostEpoch);
        if (current?.validation.id!==validationId || current.validation.claimed) return false;
        const proof={...current.proof,validation:{...current.validation,claimed:true}};
        db.prepare('UPDATE sessions SET modelCutover=? WHERE sessionId=?').run(json(proof),current.session.sessionId);
        return true;
      });
    },
    finishUnsentModelValidation(agentId, validationId) {
      return finish(db=>{
        const session=currentSession(db,agentId), proof=modelCutover(session), validation=proof?.validation;
        if (validation?.id!==validationId || validation.hostEpoch!==hostEpoch || validation.requestId || validation.notSent) return;
        db.prepare('UPDATE sessions SET modelCutover=? WHERE sessionId=?')
          .run(json({...proof,validation:{...validation,notSent:true}}),session.sessionId);
      });
    },
    restoreModelCutover({tenantId,agentId,operationKey,expectedControlRevision}, availableProfile, quiescent) {
      [tenantId,agentId].forEach(value=>id(value));
      if(!Number.isSafeInteger(expectedControlRevision)||expectedControlRevision<1) invalid('A current control revision is required.');
      return write(db=>{
        const agent = getAgent(db,agentId);
        if (!agent || agent.tenantId !== tenantId) unavailable();
        const scope = 'restore-model-cutover:'+tenantId;
        return managementResult(db,scope,operationKey,{agentId,expectedControlRevision},()=>{
          if(agent.controlRevision!==expectedControlRevision) conflict('The employee control revision changed.','REVISION_CONFLICT');
          const session = currentSession(db,agentId), state = canRestoreModel(db,agent,session,modelCutover(session),quiescent,availableProfile);
          if (!state) conflict(tHost('registry.cannotVerifyRestore'));
          const {old,original} = state, controlRevision = nextControlRevision(agent), status = 'restored';
          const modelProfileId = original.profileId, pin = {status,profileId:modelProfileId,profileDigest:profileDigest(original)};
          db.prepare('UPDATE sessions SET archivedAtMs=? WHERE sessionId=?').run(Date.now(),session.sessionId);
          db.prepare('UPDATE sessions SET archivedAtMs=NULL,modelCutover=? WHERE sessionId=?').run(json(pin),old.sessionId);
          db.prepare('UPDATE agents SET modelProfileId=?,controlRevision=? WHERE agentId=?').run(modelProfileId,controlRevision,agentId);
          recordControlFact(db,{scope,operationKey,agentId,kind:'restore_model_cutover'});
          return {agentId,modelProfileId,controlRevision,status};
        });
      });
    },
    setControl(input, options = {}) {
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
      [tenantId, operationKey, agentId, reason].forEach((value) => id(value));
      id(action);
      if (!Number.isSafeInteger(expectedControlRevision) || expectedControlRevision < 1)
        invalid('A current control revision is required.');
      if (installationId !== null) id(installationId);
      if (grantId !== null) id(grantId);
      if (action === 'restart' && (installationId !== null || grantId !== null))
        invalid('Restart does not accept an installation or grant target.');
      return write((db) => {
        const agent = getAgent(db, agentId);
        if (!agent || agent.tenantId !== tenantId) unavailable();
        const scope = 'control:' + tenantId;
        const payload = { agentId, expectedControlRevision, action, reason, installationId, grantId };
        const canonicalDigest = hashValue(json(payload));
        const legacyRestartDigest = action === 'restart' ? hashValue(payload) : null;
        const prior = db
          .prepare('SELECT digest,result FROM managementOps WHERE scope=? AND operationKey=?')
          .get(scope, operationKey);
        if (prior) {
          if (prior.digest !== canonicalDigest && prior.digest !== legacyRestartDigest)
            conflict('The operation key is already bound to a different action or parameters.', 'IDEMPOTENCY_CONFLICT');
          const replayed = JSON.parse(prior.result);
          return options?.withReplay ? { agent: replayed, replayed: true } : replayed;
        }
        if (agent.controlRevision !== expectedControlRevision) conflict('The Agent control revision changed.', 'REVISION_CONFLICT');
        const inst = installationId && findInstallation(db, agentId, installationId);
        let status = 'converged';
        switch (action) {
          case 'pause':
          case 'resume':
            requireRunnableSession(db, agent);
            if (action === 'resume') {
              if (!agent.enabled) conflict('The Agent is not enabled.');
              // Recheck receipts inside the same revision-fenced Owner action.
              // Restarts and automatic key rotation never release these messages.
              for (const member of transportInterruptions(db,agentId)) {
                if (!member.retryable) continue;
                db.prepare('UPDATE attention SET attempts=0,blockedReason=NULL,retryAtMs=NULL WHERE attentionId=?')
                  .run(member.attentionId);
              }
              resetProviderRetry(db,agentId);
              convergeAgentCloseRequests(db, agentId);
            }
            db.prepare('UPDATE agents SET paused=?,pauseReason=? WHERE agentId=?').run(
              action === 'pause' ? 1 : 0,
              action === 'pause' ? reason : null,
              agentId,
            );
            break;
          case 'restart': {
            if (!agent.enabled) conflict('The Agent is not enabled.');
            if (agent.recoveryBlocked || agent.revocationConverging)
              conflict('Resolve the active recovery or revocation blocker before restarting.');
            requireRunnableSession(db, agent);
            // Deliberately do NOT release transportInterruptions (E_TRANSPORT_UNCERTAIN requires explicit resume).
            resetProviderRetry(db, agentId);
            convergeAgentCloseRequests(db, agentId);
            const unreleased = Boolean(
              db.prepare("SELECT 1 FROM resourceRuns WHERE agentId=? AND status<>'released' LIMIT 1").get(agentId),
            );
            status = unreleased ? 'requested' : 'converged';
            db.prepare('UPDATE agents SET paused=0,pauseReason=NULL WHERE agentId=?').run(agentId);
            break;
          }
          case 'revoke_app_grant': {
            db.prepare('UPDATE sessions SET activeCheckpointId=NULL WHERE agentId=? AND archivedAtMs IS NULL').run(agentId);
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
            const historical = agent.recoveryBlockReason === 'recovery_attempts_exhausted'
              ? historicalTransportIds(db,agentId) : [];
            const unresolved = db
              .prepare(
                `SELECT 1 FROM recoveryEpisodeMembers m JOIN recoveryEpisodes e USING(episodeId)
              WHERE e.agentId=? AND e.completed=0 AND (
                (m.kind='operation' AND EXISTS(SELECT 1 FROM activeRecoveryItems o WHERE o.operationId=m.ref)) OR
                (m.kind='attention' AND EXISTS(SELECT 1 FROM attention a WHERE a.attentionId=m.ref AND a.status='Pending'
                  AND a.attentionId NOT IN (SELECT value FROM json_each(?)))) OR
                (m.kind='continuation' AND EXISTS(SELECT 1 FROM sessions s WHERE s.sourceRequestId=m.ref AND s.continuation<>'idle'))) LIMIT 1`,
              )
              .get(agentId, JSON.stringify(historical));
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
        const updated = getAgent(db, agentId);
        retireIncompatibleModelSwitch(db, updated);
        db.prepare('INSERT INTO managementOps VALUES(?,?,?,?)').run(scope, operationKey, canonicalDigest, json(updated));
        return options?.withReplay ? { agent: updated, replayed: false } : updated;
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
    advanceProvisioning({ principalId, operationKey, stage, status = 'in_progress', error = null, enableAgentIds }) {
      const stages = [null, 'tenant_allocated', 'host_agents_bound', 'office_ready'];
      if (
        !stages.includes(stage) ||
        !['in_progress', 'unknown', 'failed', 'ready'].includes(status) ||
        (status === 'ready') !== (stage === 'office_ready') ||
        (status === 'failed' && !error) ||
        (enableAgentIds !== undefined && status !== 'ready')
      )
        invalid('Invalid provisioning state.');
      const ids = enableAgentIds === undefined ? null : uniqueIds(enableAgentIds, 'agentId');
      if (ids && !ids.length) invalid('At least one provisioned Agent ID is required.');
      const detail = error === null ? null : json(error, 4096);
      return write((db) => {
        const old = getProvisioning(db, principalId, operationKey);
        if (!old) unavailable();
        const from = stages.indexOf(old.stage),
          to = stages.indexOf(stage);
        if (to < from || old.status === 'ready') return old;
        if (to > from + 1 || (old.status === 'failed' && status !== 'failed'))
          conflict('The recorded provisioning stage does not permit this transition.');
        if (ids) {
          const tenantId = old.allocation?.tenantId;
          id(tenantId, 'tenantId');
          for (const agentId of ids) {
            const agent = getAgent(db, agentId);
            if (!agent || agent.tenantId !== tenantId) unavailable();
            if (!db.prepare('SELECT 1 FROM modelProfiles WHERE profileId=?').get(agent.modelProfileId)) unavailable();
          }
          for (const agentId of ids) {
            db.prepare('UPDATE agents SET enabled = 1 WHERE tenantId = ? AND agentId = ? AND enabled = 0').run(tenantId, agentId);
          }
        }
        db.prepare(
          'UPDATE provisioning SET stage=?,status=?,error=?,updatedAt=? WHERE principalId=? AND operationKey=?',
        ).run(stage, status, detail, clock(), principalId, operationKey);
        return getProvisioning(db, principalId, operationKey);
      });
    },
  };
}
