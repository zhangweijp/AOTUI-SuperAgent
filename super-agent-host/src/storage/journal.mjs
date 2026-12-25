import { randomUUID } from 'node:crypto';
import { fail, hashValue } from './files.mjs';
import { applyModelSwitch, checkOriginalModelAdmission, currentGrant, currentProviderRetry, currentSession, maxAttentionAttempts, modelValidationAuthorization, pendingCrashFacts, providerRefusalPolicy, providerScope, runnableAgent } from './registry.mjs';
import { armWorkerDispatch, checkOriginalTerminal, terminalStatus } from './runtime-receipts.mjs';
import { conflict, id, invalid, json, pageSize, unavailable, uniqueIds } from './validation.mjs';

export const withheldHistory = 'Prior interaction withheld after an application authorization change.';
export const historicalAttention = 'Earlier work began in response to authorized application attention.';

function publicHistory({ messages, anchor, hasAttention, crashOperations, ...row }) {
  const entries = JSON.parse(messages);
  const recorded = anchor && JSON.parse(anchor);
  if (!recorded || entries[0]?.role !== 'user' || entries[0].content !== recorded.content) return { ...row, messages: entries };
  const crashes = JSON.parse(crashOperations);
  const causes = [
    ...(hasAttention ? [historicalAttention] : []),
    ...(crashes.length ? ['Earlier Crash Note concerned these original operations: ' + crashes.join(', ')] : []),
  ];
  return { ...row, messages: [...(causes.length ? [{role:'user',content:causes.join('\n\n')}] : []), ...entries.slice(1)] };
}

const opsFor = (db, requestId) =>
  db
    .prepare('SELECT * FROM operations WHERE requestId=? ORDER BY ordinal')
    .all(requestId)
    .map((op) => ({ ...op, reference: op.reference && JSON.parse(op.reference) }));
const original = (db, key) =>
  db.prepare('SELECT * FROM modelRequests WHERE requestId=?').get(id(key, 'requestId'));

function normalizedOps(operations, parts, finishReason) {
  if (!Array.isArray(operations) || operations.length > 128 || !Array.isArray(parts) || parts.length === 0)
    invalid('A complete ordered model response is required.');
  const calls = parts.filter((part) => ['tool-call', 'tool_call'].includes(part?.type));
  if (calls.length !== operations.length || (finishReason === 'tool-calls') !== calls.length > 0)
    invalid('Response parts and client Tool intents disagree.');
  if (
    finishReason === 'stop' &&
    !parts.some((part) => part?.type === 'text' && typeof part.text === 'string' && part.text.trim())
  )
    invalid('An accepted Final must contain a nonempty text result.');
  const ops = operations.map((op, index) => {
    const {
      toolCallId,
      publicToolName,
      installationId = null,
      incarnationId = null,
      grantId = null,
      reference = null,
    } = op;
    id(toolCallId);
    id(publicToolName);
    const call = calls[index];
    if (
      call.toolCallId !== toolCallId ||
      (call.toolName ?? call.publicToolName) !== publicToolName ||
      call.providerExecuted === true
    )
      invalid('The accepted Tool intent must match its actual response part.');
    if ([installationId, incarnationId, grantId].some((x) => x !== null))
      [installationId, incarnationId, grantId].forEach((x) => id(x));
    return { toolCallId, publicToolName, installationId, incarnationId, grantId, reference };
  });
  uniqueIds(
    ops.map((op) => op.toolCallId),
    'toolCallId',
  );
  return ops;
}

export function publish(db, req, messages) {
  const body = json(req.anchor ? [JSON.parse(req.anchor), ...messages] : messages, 512 * 1024);
  const old = db.prepare('SELECT * FROM interactionUnits WHERE requestId=?').get(req.requestId);
  if (old) {
    if (old.messages !== body) conflict('Published model history is immutable.');
    return { requestId: req.requestId, sessionId: req.sessionId, publicationSeq: old.publicationSeq };
  }
  if (db.prepare(`SELECT 1 FROM runtimeReceiptIssues i JOIN operations o USING(operationId)
    WHERE o.requestId=? AND i.resolvedAtMs IS NULL LIMIT 1`).get(req.requestId)) conflict('Original Worker receipt evidence is disputed.');
  const session = db.prepare('SELECT * FROM sessions WHERE sessionId=?').get(req.sessionId);
  if (session.sourceRequestId !== req.requestId) conflict('The response no longer owns the session continuation.');
  const seq = session.publicationSeq + 1;
  if (!Number.isSafeInteger(seq)) conflict('Session publication sequence exhausted.');
  db.prepare('INSERT INTO interactionUnits VALUES(?,?,?,?)').run(req.sessionId, seq, req.requestId, body);
  const needsRecovery = Boolean(db.prepare('SELECT 1 FROM activeRecoveryItems WHERE requestId=? LIMIT 1').get(req.requestId));
  db.prepare('UPDATE sessions SET publicationSeq=?,continuation=? WHERE sessionId=?').run(
    seq,
    needsRecovery ? 'recovery_required' : req.finishReason === 'tool-calls' ? 'followup_pending' : 'idle',
    req.sessionId,
  );
  return { requestId: req.requestId, sessionId: req.sessionId, publicationSeq: seq };
}

// Only the last published business reply can supply a different summary route.
function lastAnswer(db,sessionId) {
  return db.prepare(`SELECT q.modelProfileId,q.profileRevision FROM interactionUnits u
    JOIN modelRequests q USING(requestId) WHERE u.sessionId=? AND q.sessionId=u.sessionId
    AND q.purpose='business' AND q.status='accepted' ORDER BY u.publicationSeq DESC LIMIT 1`).get(sessionId);
}
export function summaryOwner(db,req) {
  if (req.purpose!=='compaction') return false;
  const owner=lastAnswer(db,req.sessionId);
  return owner?.modelProfileId===req.modelProfileId && owner.profileRevision===req.profileRevision;
}

function recheckRequest(db, req, epoch, allowValidation = false) {
  if (!req || req.hostEpoch !== epoch) conflict('An original request in this Host generation is required.');
  const isolated=allowValidation&&modelValidationAuthorization(db,req.agentId,epoch);
  const validation=isolated&&isolated.session.sessionId===req.sessionId&&isolated.validation.requestId===req.requestId
    ? isolated.validation : null;
  const agent=validation?isolated.agent:runnableAgent(db,req.agentId);
  const profile = db.prepare('SELECT revision FROM modelProfiles WHERE profileId=?').get(req.modelProfileId);
  if (
    agent.controlRevision !== req.controlRevision ||
    profile?.revision !== req.profileRevision ||
    (agent.modelProfileId !== req.modelProfileId && !summaryOwner(db,req))
  ) {
    conflict('The original request authorization or model configuration has changed.');
  }
  return validation;
}

export { maxAttentionAttempts };
const retryLimitCode = 'HOST_PROVIDER_RETRY_LIMIT';

function refusal(db, req, h) {
  if (!req || req.purpose!=='business' || req.mode!=='normal' || req.status==='accepted' ||
      !['incomplete-or-failed','denied-or-cancelled'].includes(h?.kind) ||
      h.agentId!==req.agentId || h.runId!==req.runId || h.permitId!==req.permitId ||
      !h.attempts?.length || h.committedBatchRefs?.length || h.unresolvedOperationIds?.length ||
      db.prepare('SELECT 1 FROM operations WHERE requestId=? LIMIT 1').get(req.requestId)) return;
  const arms=db.prepare('SELECT attemptOrdinal,inputDigest FROM modelAttempts WHERE requestId=? ORDER BY attemptOrdinal').all(req.requestId);
  const sent=h.attempts.slice(0,arms.length);
  if(!sent.length || arms.length!==sent.length) return;
  for(const [i,item] of sent.entries()) {
    const a=item.attempt;
    if(item.transport!=='attempted' || item.acceptance!=='not-accepted' || item.issue?.code!=='E_PROVIDER_HTTP' ||
        !providerRefusalPolicy(item.httpStatus) || item.issue.httpStatus!==item.httpStatus ||
        a?.requestCorrelation!==req.requestId || a.run?.runId!==req.runId || a.run?.permitId!==req.permitId ||
        a.purpose!==req.purpose || a.mode!==req.mode ||
        a.attemptOrdinal!==arms[i].attemptOrdinal || a.inputDigest!==arms[i].inputDigest) return;
  }
  // The SDK may try a fourth physical send spread across two logical requests. Only our own
  // exact pre-send denial can follow the observed refusals, and it does not count as a transport.
  const denied=h.attempts.at(-1);
  if(h.kind==='denied-or-cancelled') {
    const a=denied.attempt;
    if(h.attempts.length!==arms.length+1 || denied.transport!=='not-dispatched' || denied.acceptance!=='not-applicable' ||
        denied.issue?.code!==retryLimitCode || denied.httpStatus!==undefined ||
        a?.requestCorrelation!==req.requestId || a.run?.runId!==req.runId || a.run?.permitId!==req.permitId ||
        a.purpose!==req.purpose || a.mode!==req.mode || a.attemptOrdinal!==arms.length+1 ||
        a.inputDigest!==arms.at(-1).inputDigest) return;
  } else if(h.attempts.length!==arms.length) return;
  return {status:sent.find(item=>providerRefusalPolicy(item.httpStatus)==='block')?.httpStatus ?? sent.at(-1).httpStatus,count:sent.length};
}

function applyRefusal(db,req,observed,legacy=false) {
  const {status}=observed;
  const agent=db.prepare('SELECT * FROM agents WHERE agentId=?').get(req.agentId);
  const profile=db.prepare('SELECT revision FROM modelProfiles WHERE profileId=?').get(req.modelProfileId);
  const session=db.prepare('SELECT * FROM sessions WHERE sessionId=?').get(req.sessionId);
  if(!agent?.enabled || agent.paused || agent.modelProfileId!==req.modelProfileId || agent.controlRevision!==req.controlRevision ||
      profile?.revision!==req.profileRevision || !session || session.publicationSeq!==req.originalPublicationSeq) return;
  const scope=providerScope(db,req,session);
  if(!scope.members.length && !scope.continuation) return;
  const prior=currentProviderRetry(db,req.agentId,legacy);
  if(prior?.requestId===req.requestId) return;
  const count=Math.min(maxAttentionAttempts,(prior?.attempts??0)+observed.count);
  const wait=providerRefusalPolicy(status)==='block' || count>=maxAttentionAttempts ? null : Date.now()+2000*2**(count-1);
  db.prepare(`INSERT INTO providerRetryState VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(sessionId) DO UPDATE SET requestId=excluded.requestId,sourceRequestId=excluded.sourceRequestId,
    failures=excluded.failures,httpStatus=excluded.httpStatus,sinceMs=excluded.sinceMs,retryAtMs=excluded.retryAtMs`)
    .run(req.sessionId,req.requestId,scope.continuation,count,status,prior?Date.parse(prior.since):req.armedAtMs,wait);
  for(const member of scope.members) {
    // The original counter is per logical C. Only its proved refusal may later be refunded.
    const a=db.prepare('SELECT attempts,providerAttempts,blockedReason FROM attention WHERE attentionId=?').get(member);
    if(!legacy && a.blockedReason!=='attempt_in_flight') continue;
    const providerAttempts=Math.min(a.attempts,a.providerAttempts+1);
    const otherExhausted=a.attempts>=maxAttentionAttempts && providerAttempts<a.attempts;
    const reason=otherExhausted?'context_blocked':wait===null?'provider_auth_or_config_error':'provider_retrying';
    db.prepare('UPDATE attention SET providerAttempts=?,blockedReason=?,retryAtMs=? WHERE attentionId=? AND status=\'Pending\'')
      .run(providerAttempts,reason,otherExhausted?null:wait,member);
  }
}

// A v7 counter alone cannot identify an HTTP refusal. Import only the most recent consecutive, still-authorized C/H evidence.
export function migrateProviderRetries(db, fromVersion) {
  let after='';
  for(;;) {
    const sessions=db.prepare('SELECT * FROM sessions WHERE sessionId>? ORDER BY sessionId LIMIT 128').all(after);
    if(!sessions.length) break;
    after=sessions.at(-1).sessionId;
    for(const session of sessions) {
      const rows=db.prepare(`SELECT r.*,h.body FROM modelRequests r LEFT JOIN runSettlements h
        ON h.hostEpoch=r.hostEpoch AND h.agentId=r.agentId AND h.runId=r.runId AND h.permitId=r.permitId
        WHERE r.sessionId=? AND r.originalPublicationSeq=? AND r.purpose='business' AND r.mode='normal'
        ORDER BY r.armedAtMs DESC,r.rowid DESC LIMIT 3`).all(session.sessionId,session.publicationSeq);
      const verified=[];
      for(const req of rows) {
        if(req.status!=='interrupted' || !req.body) break;
        const observed=refusal(db,req,JSON.parse(req.body));
        // v8 already owns its retry ledger, including deliberate resets. Import only the new 404 evidence.
        if(!observed || (fromVersion===8 && observed.status!==404)) break;
        verified.push({req,observed});
      }
      for(const {req,observed} of verified.reverse()) applyRefusal(db,req,observed,true);
    }
  }
}

export function refundPausedCandidateAttempts(db, req) {
  if (req.purpose !== 'business') return false;
  const pausedByUser =
    db.prepare(`SELECT 1 FROM controlChanges c JOIN managementOps m USING(scope, operationKey)
      WHERE c.agentId=? AND c.kind='pause'
      AND json_extract(m.result,'$.controlRevision')=? LIMIT 1`)
      .get(req.agentId, req.controlRevision + 1) ||
    db.prepare('SELECT 1 FROM agents WHERE agentId=? AND paused=1 AND controlRevision=?')
      .get(req.agentId, req.controlRevision + 1);
  if (!pausedByUser) return false;
  db.prepare(`UPDATE attention SET attempts=attempts-1,
    blockedReason=CASE WHEN providerAttempts>0 THEN 'provider_retrying' ELSE NULL END,
    retryAtMs=NULL
    WHERE agentId=? AND status='Pending' AND attempts>0 AND blockedReason='attempt_in_flight'
    AND attentionId IN (SELECT attentionId FROM requestMembers WHERE requestId=? AND covered=0)`)
    .run(req.agentId, req.requestId);
  return true;
}

export function releaseCandidateAttempts(db, requestId) {
  db.prepare(
    `UPDATE attention SET blockedReason=CASE WHEN attempts>=? THEN 'context_blocked' ELSE 'retry_scheduled' END,
    retryAtMs=CASE WHEN attempts>=? THEN NULL ELSE ? END WHERE status='Pending' AND blockedReason='attempt_in_flight'
    AND attentionId IN (SELECT attentionId FROM requestMembers WHERE requestId=? AND covered=0)`,
  ).run(maxAttentionAttempts, maxAttentionAttempts, Date.now() + 1000, requestId);
}

export function journalMethods({ read, write, finish, hostEpoch, observe, emitActivity }) {
  function createRequest(db, { agentId, requestId = randomUUID(), attentionIds = [], purpose = 'business' }, isolated, summaryRoute) {
    id(requestId, 'requestId');
    const candidates = uniqueIds(attentionIds, 'attentionId');
    if (!['business', 'compaction'].includes(purpose) || (purpose !== 'business' && candidates.length))
      invalid('Invalid request purpose or candidate set.');
    const agent = isolated?.agent??runnableAgent(db,agentId);
    const session = currentSession(db, agentId);
    const provider=purpose==='business' && currentProviderRetry(db,agentId);
    if(provider && (provider.retryAt===null || provider.retryAt>Date.now())) conflict('The original provider refusal is still in effect.');
    if (original(db, requestId)) conflict('The original send is already armed or settled.');
    if (
      db
        .prepare("SELECT 1 FROM modelRequests WHERE agentId=? AND purpose=? AND status='send_armed'")
        .get(agentId, purpose)
    )
      conflict('A send for this Agent and purpose is already in flight.');
    if (purpose === 'business' && session.continuation === 'awaiting_results')
      conflict('The previous Tool response still owns the session.');
    if (!isolated && (purpose==='business' || !summaryRoute)) checkOriginalModelAdmission(db,agent,session,hostEpoch,candidates);
    const profile = db.prepare('SELECT * FROM modelProfiles WHERE profileId=?').get(summaryRoute?.modelProfileId ?? agent.modelProfileId);
    if (summaryRoute && (profile?.revision!==summaryRoute.profileRevision ||
        !summaryOwner(db,{...summaryRoute,sessionId:session.sessionId,purpose})))
      conflict('The original answering model changed.');
    db.prepare(
      `INSERT INTO modelRequests(requestId,sessionId,hostEpoch,agentId,modelProfileId,profileRevision,controlRevision,purpose,status,armedAtMs)
          VALUES(?,?,?,?,?,?,?,?,'send_armed',?)`,
    ).run(
      requestId,
      session.sessionId,
      hostEpoch,
      agentId,
      profile.profileId,
      profile.revision,
      agent.controlRevision,
      purpose,
      Date.now(),
    );
    for (const attentionId of candidates) {
      const member = db.prepare('SELECT * FROM attention WHERE attentionId=?').get(attentionId);
      if (
        !member ||
        member.agentId !== agentId ||
        member.status !== 'Pending' ||
        member.attempts >= maxAttentionAttempts ||
        (member.blockedReason && !['retry_scheduled','provider_retrying'].includes(member.blockedReason)) ||
        (member.retryAtMs && member.retryAtMs > Date.now())
      ) {
        conflict('An original Attention candidate is currently ineligible.');
      }
      currentGrant(db, member);
      db.prepare('INSERT INTO requestMembers VALUES(?,?,0)').run(requestId, attentionId);
      db.prepare(
        "UPDATE attention SET attempts=attempts+1,blockedReason='attempt_in_flight',retryAtMs=NULL WHERE attentionId=?",
      ).run(attentionId);
    }
    return { requestId, sessionId: session.sessionId, hostEpoch, agentId, attentionIds: candidates };
  }
  return {
    beginModelRequest(input) {
      return write((db) => createRequest(db, input));
    },
    armModelAttempt(input) {
      const {
        agentId,
        requestId,
        runId,
        permitId,
        purpose,
        mode,
        attemptOrdinal,
        inputDigest,
        inputBytes,
        controlRevision,
        profileRevision,
        sessionId,
        publicationSeq,
        checkpointId = null,
        attentionIds = [],
        validationId = null,
        modelSwitch = null,
        summaryRoute,
      } = input;
      [agentId, requestId, runId, permitId, sessionId, inputDigest].forEach((v) => id(v));
      if (
        !['normal', 'managementOnly'].includes(mode) ||
        !['business', 'compaction'].includes(purpose) ||
        !Number.isSafeInteger(inputBytes) ||
        inputBytes < 1 ||
        !Number.isSafeInteger(attemptOrdinal) ||
        attemptOrdinal < 1 ||
        ((purpose !== 'business' || mode !== 'normal') && attentionIds.length)
      )
        invalid('Invalid final-wire attempt evidence.');
      const candidates = uniqueIds(attentionIds, 'attentionId').sort();
      if (modelSwitch !== null) {
        if (typeof modelSwitch!=='object' || purpose!=='business' || mode!=='normal' || attemptOrdinal!==1 ||
            validationId || !candidates.length)
          invalid('A model switch requires the first attempt of a new business request.');
        id(modelSwitch.operationKey); id(modelSwitch.proofDigest);
        uniqueIds(modelSwitch.allowedResourceRunIds,'resourceRunId');
      }
      return write((db) => {
        const provider=purpose==='business' && currentProviderRetry(db,agentId);
        if(provider && (provider.retryAt===null || provider.retryAt>Date.now() || provider.attempts+attemptOrdinal>maxAttentionAttempts))
          fail(retryLimitCode,'The original provider retry allowance is unavailable.',409);
        const session = currentSession(db, agentId);
        const isolated=validationId&&modelValidationAuthorization(db,agentId,hostEpoch);
        if (validationId && (isolated?.validation.id!==validationId || !isolated.validation.claimed || isolated.validation.requestId ||
            attemptOrdinal!==1 || candidates.length || session.continuation!=='idle' || session.publicationSeq!==0 ||
            session.sourceRequestId!==null || checkpointId!==null || purpose!=='business' || mode!=='normal'))
          conflict('The isolated validation does not own this single send.');
        const agent=isolated?.agent??runnableAgent(db,agentId);
        const profile = db
          .prepare('SELECT revision FROM modelProfiles WHERE profileId=?')
          .get(agent.modelProfileId);
        if (
          agent.controlRevision !== controlRevision ||
          (!modelSwitch && profile.revision !== profileRevision) ||
          session.sessionId !== sessionId ||
          session.publicationSeq !== publicationSeq ||
          session.activeCheckpointId !== checkpointId
        )
          conflict('The final-wire sample no longer has its original configuration or session revision.');
        const req = original(db, requestId);
        let appliedControlRevision;
        if (!req) {
          if (attemptOrdinal !== 1) conflict('The first admitted attempt must have ordinal one.');
          if (modelSwitch)
            appliedControlRevision=applyModelSwitch(db,agent,session,hostEpoch,profileRevision,{...modelSwitch,runId,permitId});
          createRequest(db, { agentId, requestId, attentionIds: candidates, purpose },isolated,summaryRoute);
          if (isolated) {
            const proof={...isolated.proof,validation:{...isolated.validation,requestId}};
            db.prepare('UPDATE sessions SET modelCutover=? WHERE sessionId=?').run(json(proof),sessionId);
          }
          db.prepare(
            'UPDATE modelRequests SET runId=?,permitId=?,mode=?,originalPublicationSeq=?,checkpointId=? WHERE requestId=?',
          ).run(runId, permitId, mode, publicationSeq, checkpointId, requestId);
        } else {
          if (modelSwitch) conflict('A model switch cannot join an original logical request.');
          recheckRequest(db, req, hostEpoch);
          const members = db
            .prepare('SELECT attentionId FROM requestMembers WHERE requestId=? ORDER BY attentionId')
            .all(requestId)
            .map((x) => x.attentionId);
          const previous = db
            .prepare('SELECT max(attemptOrdinal) AS previous FROM modelAttempts WHERE requestId=?')
            .get(requestId).previous;
          if (
            req.status !== 'send_armed' ||
            req.agentId !== agentId ||
            req.runId !== runId ||
            req.permitId !== permitId ||
            req.mode !== mode ||
            req.purpose !== purpose ||
            req.originalPublicationSeq !== publicationSeq ||
            req.checkpointId !== checkpointId ||
            attemptOrdinal !== previous + 1 ||
            json(candidates) !== json(members)
          )
            conflict('The actual transport attempt does not match its original logical request.');
        }
        const recordRef = randomUUID();
        db.prepare('INSERT INTO modelAttempts VALUES(?,?,?,?,?,?)').run(
          requestId,
          attemptOrdinal,
          inputDigest,
          inputBytes,
          Date.now(),
          recordRef,
        );
        return { recordRef, requestId, attemptOrdinal, ...(appliedControlRevision && {controlRevision:appliedControlRevision}) };
      });
    },
    interruptModelRequest({ requestId }) {
      return finish((db) => {
        const req = original(db, requestId);
        if (!req || req.hostEpoch !== hostEpoch || req.status === 'accepted')
          conflict('The request cannot be interrupted.');
        db.prepare("UPDATE modelRequests SET status='interrupted' WHERE requestId=?").run(requestId);
        releaseCandidateAttempts(db, requestId);
      });
    },
    recordAcceptedResponse({
      requestId,
      attemptOrdinal = null,
      inputDigest = null,
      finishReason,
      parts,
      coveredAttentionIds = [],
      operations = [],
      anchor = null,
      recoveryMembers = [],
    }) {
      if (!['stop', 'tool-calls'].includes(finishReason))
        invalid('Only a complete stop or Tool response can be accepted.');
      const covered = uniqueIds(coveredAttentionIds, 'covered Attention ID').sort();
      const ops = normalizedOps(operations, parts, finishReason);
      const response = json(parts, 256 * 1024);
      if (
        anchor !== null &&
        (anchor?.role !== 'user' || typeof anchor.content !== 'string' || Object.keys(anchor).length !== 2)
      )
        invalid('Only the actual sanitized Host user anchor is permitted.');
      if (!Array.isArray(recoveryMembers) || recoveryMembers.length > 128 || (recoveryMembers.length && !anchor))
        invalid('Crash handoff requires its actual Host Note anchor.');
      const anchorText = anchor === null ? null : json(anchor, 65536);
      const digest = hashValue([
        attemptOrdinal,
        inputDigest,
        finishReason,
        response,
        covered,
        json(ops),
        anchorText,
        json(recoveryMembers),
      ]);
      let notifyActivity = null;
      const result = write((db) => {
        const req = original(db, requestId);
        const isolated = recheckRequest(db, req, hostEpoch, true);
        if (isolated && (finishReason!=='stop' || ops.length || covered.length || recoveryMembers.length ||
            anchor!==null || !parts.every(p=>p.type==='text'&&typeof p.text==='string'&&Object.keys(p).length===2) ||
            Buffer.byteLength(parts.map(p=>p.text).join(''))>8192))
          conflict('Only a bounded, plain validation response can be accepted.');
        if (req.runId) {
          const actual = db
            .prepare('SELECT * FROM modelAttempts WHERE requestId=? ORDER BY attemptOrdinal DESC LIMIT 1')
            .get(requestId);
          if (!actual || actual.attemptOrdinal !== attemptOrdinal || actual.inputDigest !== inputDigest)
            conflict('The accepted response does not match its original final-wire attempt.');
          const current = db
            .prepare('SELECT publicationSeq,activeCheckpointId FROM sessions WHERE sessionId=?')
            .get(req.sessionId);
          if (
            req.status !== 'accepted' &&
            (current.publicationSeq !== req.originalPublicationSeq ||
              current.activeCheckpointId !== req.checkpointId)
          )
            conflict('The accepted response has a stale session revision.');
        }
        if (req.status === 'accepted') {
          if (req.responseDigest !== digest) conflict('The original accepted response differs.');
          return { requestId, operations: opsFor(db, requestId) };
        }
        if (req.status !== 'send_armed' || (req.purpose !== 'business' && (covered.length || ops.length)))
          conflict('No eligible original send owns this response.');
        for (const attentionId of covered) {
          const member = db
            .prepare(
              `SELECT a.* FROM requestMembers m JOIN attention a USING(attentionId)
            WHERE m.requestId=? AND m.attentionId=? AND a.status='Pending'`,
            )
            .get(requestId, attentionId);
          if (!member || member.agentId !== req.agentId)
            conflict('Coverage must belong to the exact original request and Agent.');
          currentGrant(db, member);
          db.prepare('UPDATE requestMembers SET covered=1 WHERE requestId=? AND attentionId=?').run(
            requestId,
            attentionId,
          );
          db.prepare(
            "UPDATE attention SET status='HandedOff',handoffRequestId=?,blockedReason=NULL,retryAtMs=NULL WHERE attentionId=?",
          ).run(requestId, attentionId);
        }
        if (
          (req.purpose !== 'business' || req.mode === 'managementOnly') &&
          (covered.length || recoveryMembers.length)
        )
          conflict('This request mode cannot hand off reliable business Notes.');
        for (const member of recoveryMembers) {
          const op = db
            .prepare('SELECT * FROM activeRecoveryItems WHERE operationId=?')
            .get(id(member.operationId));
          const settledSameEpoch = op && op.hostEpoch === hostEpoch && op.requestId !== requestId && Boolean(
            db.prepare(`SELECT 1 FROM modelRequests q JOIN runSettlements h
              ON h.hostEpoch=q.hostEpoch AND h.agentId=q.agentId AND h.runId=q.runId AND h.permitId=q.permitId
              WHERE q.requestId=?`).get(op.requestId),
          );
          if (
            !op ||
            op.agentId !== req.agentId ||
            op.hostEpoch !== member.hostEpoch ||
            (op.hostEpoch >= hostEpoch && !settledSameEpoch) ||
            op.status !== member.status ||
            (member.factVersion !== undefined && op.factVersion !== member.factVersion)
          )
            conflict('The original Crash Note fact changed.');
          db.prepare('INSERT INTO crashHandoffs VALUES(?,?,?,?)').run(
            hostEpoch,
            op.operationId,
            op.factVersion,
            requestId,
          );
        }
        releaseCandidateAttempts(db, requestId);
        for (const [ordinal, op] of ops.entries()) {
          if (op.incarnationId) currentGrant(db, { agentId: req.agentId, ...op });
          const operationId = randomUUID();
          db.prepare(
            `INSERT INTO operations(operationId,requestId,hostEpoch,agentId,ordinal,toolCallId,publicToolName,installationId,incarnationId,grantId,reference,status)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,'intended')`,
          ).run(
            operationId,
            requestId,
            hostEpoch,
            req.agentId,
            ordinal,
            op.toolCallId,
            op.publicToolName,
            op.installationId,
            op.incarnationId,
            op.grantId,
            op.reference === null ? null : json(op.reference, 8192),
          );
          observe?.(
            db,
            { operationId, agentId: req.agentId, ...op },
            'D',
            'intent_or_unobserved_attempt',
            operations[ordinal].matchingCapture,
          );
        }
        db.prepare(
          "UPDATE modelRequests SET status='accepted',responseDigest=?,acceptedAtMs=?,finishReason=?,parts=?,acceptedAttempt=?,anchor=? WHERE requestId=?",
        ).run(digest, Date.now(), finishReason, response, attemptOrdinal, anchorText, requestId);
        if (req.purpose === 'business' && !isolated) {
          db.prepare('DELETE FROM providerRetryState WHERE sessionId=?').run(req.sessionId);
          db.prepare('UPDATE sessions SET sourceRequestId=?,continuation=? WHERE sessionId=?').run(
            requestId,
            ops.length ? 'awaiting_results' : 'idle',
            req.sessionId,
          );
          if (ops.length === 0)
            publish(db, { ...req, finishReason, anchor: anchorText }, [{ role: 'assistant', content: parts }]);
          const owner = db.prepare('SELECT tenantId FROM agents WHERE agentId=?').get(req.agentId);
          if (owner) notifyActivity = { tenantId: owner.tenantId, agentId: req.agentId };
        }
        return { requestId, operations: opsFor(db, requestId) };
      });
      if (notifyActivity) emitActivity?.(notifyActivity);
      return result;
    },
    armOperation({ operationId, matchingCapture, targetBinding, workerDispatch }) {
      let notifyActivity = null;
      const result = write((db) => {
        const op = db.prepare('SELECT * FROM operations WHERE operationId=?').get(id(operationId));
        if (!op || op.hostEpoch !== hostEpoch || op.status !== 'intended')
          conflict('The original Tool intent is no longer dispatchable.');
        const req = original(db, op.requestId);
        recheckRequest(db, req, hostEpoch);
        if (targetBinding) {
          const binding = {
            installationId: id(targetBinding.installationId),
            incarnationId: id(targetBinding.incarnationId),
            grantId: id(targetBinding.grantId),
          };
          if (op.incarnationId && Object.keys(binding).some((k) => op[k] !== binding[k]))
            conflict('The trusted dispatch target differs from the original accepted route.');
          currentGrant(db, { agentId: op.agentId, ...binding });
          if (!op.incarnationId) {
            db.prepare('UPDATE operations SET installationId=?,incarnationId=?,grantId=? WHERE operationId=?').run(
              binding.installationId,
              binding.incarnationId,
              binding.grantId,
              operationId,
            );
            Object.assign(op, binding);
          }
        }
        if (op.incarnationId && !currentGrant(db, op).toolsEnabled)
          conflict('Tools are disabled for the original installation.');
        if (workerDispatch) armWorkerDispatch(db,op,workerDispatch);
        db.prepare("UPDATE operations SET status='armed',armedAtMs=? WHERE operationId=?").run(
          Date.now(),
          operationId,
        );
        observe?.(db, op, 'E', 'intent_or_unobserved_attempt', matchingCapture);
        const owner = db.prepare('SELECT tenantId FROM agents WHERE agentId=?').get(op.agentId);
        if (owner) notifyActivity = { tenantId: owner.tenantId, agentId: op.agentId };
        return {
          operationId,
          requestId: op.requestId,
          toolCallId: op.toolCallId,
          publicToolName: op.publicToolName,
          hostEpoch,
        };
      });
      if (notifyActivity) emitActivity?.(notifyActivity);
      return result;
    },
    recordOperationFact({
      operationId,
      factId,
      status,
      source,
      reference = null,
      result = null,
      matchingCapture,
      attempted = false,
      runtimeTerminal = false,
      conflictsWithEventId,
    }) {
      id(operationId);
      id(factId);
      id(source);
      if (
        ![
          'succeeded',
          'failed',
          'accepted',
          'unknown',
          'not_dispatched',
          'rejected_not_dispatched',
          'rejected_after_admission',
        ].includes(status)
      )
        invalid('Invalid observed Tool outcome.');
      const ref = reference === null ? null : json(reference, 8192);
      const body = result === null ? null : json(result, 256 * 1024);
      const digest = hashValue([status, source, ref, body, attempted]);
      let notifyActivity = null;
      const recorded = finish((db) => {
        const op = db.prepare('SELECT * FROM operations WHERE operationId=?').get(operationId);
        if (!op) unavailable();
        let worker;
        if (runtimeTerminal) {
          if (source!=='aotui_runtime' || terminalStatus(result)!==status) invalid('Invalid terminal Runtime receipt.');
          worker = checkOriginalTerminal(db,op,factId,reference,body,conflictsWithEventId,observe);
          if (worker?.recordRef) return {operationId,factId,status,recordRef:worker.recordRef,seq:Number(worker.recordRef.slice('execution:'.length))};
        }
        const old = db
          .prepare('SELECT seq,digest FROM operationFacts WHERE operationId=? AND factId=?')
          .get(operationId, factId);
        if (old) {
          if (old.digest !== digest) conflict('The original Tool receipt has conflicting evidence.');
          return { operationId, factId, status, seq: old.seq, recordRef: 'execution:' + old.seq };
        }
        if (db.prepare("SELECT 1 FROM runtimeReceiptIssues WHERE operationId=? AND code='EXECUTION_FACT_CONFLICT' AND resolvedAtMs IS NULL").get(operationId))
          conflict('Conflicting original terminal receipts require authoritative resolution.');
        if (
          ['not_dispatched', 'rejected_not_dispatched'].includes(status)
            ? !['intended', 'armed'].includes(op.status)
            : !['armed', 'unknown'].includes(op.status)
        ) {
          conflict('The observed evidence is inconsistent with the original dispatch stage.');
        }
        const row = db
          .prepare(
            'INSERT INTO operationFacts(operationId,factId,status,digest,source,reference,result,atMs) VALUES(?,?,?,?,?,?,?,?)',
          )
          .run(operationId, factId, status, digest, source, ref, body, Date.now());
        if (worker) db.prepare('UPDATE workerDispatches SET firstTerminalSeq=? WHERE operationId=? AND firstTerminalSeq IS NULL')
          .run(row.lastInsertRowid,operationId);
        const summary =
          { accepted: 'unknown', rejected_not_dispatched: 'not_dispatched', rejected_after_admission: 'failed' }[
            status
          ] ?? status;
        db.prepare('UPDATE operations SET status=? WHERE operationId=?').run(summary, operationId);
        const outcome = {
          succeeded: 'valid_success',
          failed: 'terminal_failed',
          accepted: 'unresolved_accepted',
          unknown: 'unresolved_unknown',
          not_dispatched: 'intent_or_unobserved_attempt',
          rejected_not_dispatched: attempted ? 'terminal_rejected_not_dispatched' : 'intent_or_unobserved_attempt',
          rejected_after_admission: 'terminal_rejected_after_admission_or_uncertain',
        }[status];
        observe?.(db, op, 'F', outcome, matchingCapture);
        if (status === 'unknown')
          db.prepare("UPDATE sessions SET continuation='recovery_required' WHERE sourceRequestId=?").run(
            op.requestId,
          );
        const owner = db.prepare('SELECT tenantId FROM agents WHERE agentId=?').get(op.agentId);
        if (owner) notifyActivity = { tenantId: owner.tenantId, agentId: op.agentId };
        return {
          operationId,
          factId,
          status,
          seq: Number(row.lastInsertRowid),
          recordRef: 'execution:' + row.lastInsertRowid,
        };
      });
      if (notifyActivity) emitActivity?.(notifyActivity);
      return recorded;
    },
    recordToolDelivery({ operationId, executionRecordRef, part }) {
      id(operationId);
      id(executionRecordRef);
      const body = json(part, 256 * 1024);
      return finish((db) => {
        const op = db.prepare('SELECT * FROM operations WHERE operationId=?').get(operationId);
        const fact = db
          .prepare("SELECT * FROM operationFacts WHERE operationId=? AND ('execution:' || seq)=?")
          .get(operationId, executionRecordRef);
        if (
          !op ||
          !fact ||
          part?.type !== 'tool-result' ||
          part.toolCallId !== op.toolCallId ||
          part.toolName !== op.publicToolName
        )
          conflict('Delivery must bind the original stored execution and Tool result identity.');
        const old = db.prepare('SELECT * FROM toolDeliveries WHERE operationId=?').get(operationId);
        if (old) {
          if (old.factSeq !== fact.seq || old.part !== body)
            conflict('The original model-visible Tool delivery is immutable.');
          return { recordRef: old.recordRef };
        }
        if (db.prepare('SELECT 1 FROM runtimeReceiptIssues WHERE operationId=? AND resolvedAtMs IS NULL').get(operationId))
          conflict('The original Runtime receipt must be reconciled before a new Tool delivery.');
        const recordRef = randomUUID();
        db.prepare('INSERT INTO toolDeliveries VALUES(?,?,?,?,?)').run(
          operationId,
          fact.seq,
          executionRecordRef,
          recordRef,
          body,
        );
        return { recordRef };
      });
    },
    publishInteraction({ requestId, toolResults, deliveryRecordRefs }) {
      if (!Array.isArray(toolResults)) invalid('The final ordered model-visible Tool results are required.');
      return finish((db) => {
        const req = original(db, requestId);
        if (!req || req.status !== 'accepted' || req.finishReason !== 'tool-calls')
          conflict('An accepted Tool response is required.');
        const ops = opsFor(db, requestId);
        if (toolResults.length !== ops.length) conflict('The ordered Tool batch is incomplete.');
        for (const [i, op] of ops.entries()) {
          if (req.runId || deliveryRecordRefs !== undefined) {
            const delivery = db.prepare('SELECT * FROM toolDeliveries WHERE operationId=?').get(op.operationId);
            if (
              !Array.isArray(deliveryRecordRefs) ||
              deliveryRecordRefs.length !== ops.length ||
              !delivery ||
              delivery.recordRef !== deliveryRecordRefs[i] ||
              delivery.part !== json(toolResults[i], 256 * 1024)
            )
              conflict('The complete Tool group differs from its stored final delivery.');
          }
          if (
            !['succeeded', 'failed', 'not_dispatched', 'unknown'].includes(op.status) ||
            toolResults[i]?.toolCallId !== op.toolCallId ||
            (toolResults[i]?.toolName ?? toolResults[i]?.publicToolName) !== op.publicToolName
          ) {
            conflict('A model-visible result lacks a matching settled Tool call.');
          }
        }
        return publish(db, req, [
          { role: 'assistant', content: JSON.parse(req.parts) },
          { role: 'tool', content: toolResults },
        ]);
      });
    },
    lastAnswerRoute(agentId) {
      return read(db=>lastAnswer(db,currentSession(db,id(agentId)).sessionId));
    },
    getModelRequest(requestId) {
      return read((db) => {
        const req = original(db, requestId);
        return req
          ? {
              ...req,
              parts: req.parts && JSON.parse(req.parts),
              anchor: req.anchor && JSON.parse(req.anchor),
              attempts: db
                .prepare('SELECT * FROM modelAttempts WHERE requestId=? ORDER BY attemptOrdinal')
                .all(requestId),
            }
          : null;
      });
    },
    getOperation(operationId) {
      return read((db) => {
        const row = db.prepare('SELECT * FROM operations WHERE operationId=?').get(id(operationId));
        return row ? { ...row, reference: row.reference && JSON.parse(row.reference) } : null;
      });
    },
    recordRunSettlement(input) {
      const {
        agentId,
        runId,
        permitId,
        kind,
        attempts = [],
        committedBatchRefs = [],
        unresolvedOperationIds = [],
        cleanup = [],
        omittedEvidence = [],
      } = input;
      [agentId, runId, permitId].forEach((v) => id(v));
      if (
        ![
          'normal-final',
          'tool-round',
          'input-skipped',
          'denied-or-cancelled',
          'incomplete-or-failed',
          'cleanup-incomplete',
        ].includes(kind) ||
        ![attempts, committedBatchRefs, unresolvedOperationIds, cleanup, omittedEvidence].every(Array.isArray)
      )
        invalid('Invalid Run settlement.');
      const body = json(input, 256 * 1024),
        digest = hashValue(body);
      return finish((db) => {
        if (!db.prepare('SELECT 1 FROM agents WHERE agentId=?').get(agentId)) unavailable();
        const prior = db
          .prepare('SELECT * FROM runSettlements WHERE hostEpoch=? AND agentId=? AND runId=?')
          .get(hostEpoch, agentId, runId);
        if (prior) {
          if (prior.digest === digest) return { recordRef: prior.recordRef };
          const historical = db
            .prepare(
              'SELECT recordRef FROM runSettlementHistory WHERE hostEpoch=? AND agentId=? AND runId=? AND body=?',
            )
            .get(hostEpoch, agentId, runId, body);
          if (historical) return historical;
          const before = JSON.parse(prior.body);
          const recovered =
            before.kind === 'cleanup-incomplete' &&
            cleanup.some((c) => c.state === 'released') &&
            prior.permitId === permitId &&
            json(before.attempts ?? []) === json(attempts) &&
            json(before.committedBatchRefs ?? []) === json(committedBatchRefs) &&
            before.cleanup
              ?.filter((c) => c.state !== 'released')
              .every((c) =>
                cleanup.some(
                  (n) => n.stage === c.stage && n.resourceRef === c.resourceRef && n.state === 'released',
                ),
              );
          if (!recovered) conflict('The original Run settlement conflicts.');
          db.prepare('INSERT OR IGNORE INTO runSettlementHistory VALUES(?,?,?,?,?)').run(
            prior.recordRef,
            hostEpoch,
            agentId,
            runId,
            prior.body,
          );
        }
        for (const item of attempts) {
          const attempt = item.attempt ?? item;
          const key = attempt.requestCorrelation ?? attempt.requestId;
          const req = original(db, key);
          if (attempt.run && (attempt.run.runId !== runId || attempt.run.permitId !== permitId))
            conflict('An attempt belongs to a different Run.');
          if (!req && item.transport === 'not-dispatched' && item.acceptance !== 'committed') continue;
          const arm =
            req &&
            db
              .prepare('SELECT * FROM modelAttempts WHERE requestId=? AND attemptOrdinal=?')
              .get(key, attempt.attemptOrdinal);
          if (
            !arm &&
            item.transport === 'not-dispatched' &&
            item.acceptance !== 'committed' &&
            req &&
            req.hostEpoch === hostEpoch &&
            req.agentId === agentId &&
            req.runId === runId &&
            req.permitId === permitId
          )
            continue;
          if (
            !arm ||
            req.hostEpoch !== hostEpoch ||
            req.agentId !== agentId ||
            req.runId !== runId ||
            req.permitId !== permitId ||
            (attempt.inputDigest !== undefined && arm.inputDigest !== attempt.inputDigest) ||
            (item.acceptance === 'committed' &&
              (req.status !== 'accepted' || req.acceptedAttempt !== attempt.attemptOrdinal))
          )
            conflict('The settlement conflicts with an original C/D attempt.');
        }
        for (const ref of committedBatchRefs) {
          const req = original(db, ref);
          if (
            !req ||
            req.hostEpoch !== hostEpoch ||
            req.agentId !== agentId ||
            req.runId !== runId ||
            req.permitId !== permitId ||
            req.status !== 'accepted'
          )
            conflict('Unverified committed batch in Run settlement.');
        }
        for (const opId of unresolvedOperationIds) {
          const row = db
            .prepare(
              'SELECT o.status,r.hostEpoch,r.agentId,r.runId,r.permitId FROM operations o JOIN modelRequests r USING(requestId) WHERE o.operationId=?',
            )
            .get(id(opId));
          if (
            !row ||
            row.hostEpoch !== hostEpoch ||
            row.agentId !== agentId ||
            row.runId !== runId ||
            row.permitId !== permitId
          )
            conflict('A reported unresolved call belongs to a different Run.');
        }
        const reqs = db
          .prepare('SELECT * FROM modelRequests WHERE hostEpoch=? AND agentId=? AND runId=?')
          .all(hostEpoch, agentId, runId);
        for (const req of reqs) {
          if (req.permitId !== permitId) conflict('The Run used a different permit.');
          if (req.status === 'send_armed') {
            const observed=refusal(db,req,input);
            if(observed && reqs.every(r=>r.status!=='accepted')) applyRefusal(db,req,observed);
            db.prepare("UPDATE modelRequests SET status='interrupted' WHERE requestId=?").run(req.requestId);
            // Only the Owner's pause of this in-flight run returns the reserved
            // attempt. Restarts must not reset attempts and bypass failure limits.
            if (!(kind === 'denied-or-cancelled' && !observed && refundPausedCandidateAttempts(db, req))) {
              releaseCandidateAttempts(db, req.requestId);
            }
          }
        }
        const recordRef = randomUUID();
        db.prepare(
          'INSERT INTO runSettlements VALUES(?,?,?,?,?,?,?) ON CONFLICT(hostEpoch,agentId,runId) DO UPDATE SET digest=excluded.digest,recordRef=excluded.recordRef,body=excluded.body',
        ).run(hostEpoch, agentId, runId, permitId, digest, recordRef, body);
        return { recordRef };
      });
    },
    getRunSettlement(agentId, runId, epoch = hostEpoch) {
      return read((db) => {
        const row =
          runId === undefined
            ? db.prepare('SELECT * FROM runSettlements WHERE hostEpoch=? AND runId=?').get(epoch, id(agentId))
            : db
                .prepare('SELECT * FROM runSettlements WHERE hostEpoch=? AND agentId=? AND runId=?')
                .get(epoch, id(agentId), id(runId));
        return row ? { ...JSON.parse(row.body), recordRef: row.recordRef } : null;
      });
    },
    listPendingCrashFacts(agentId, limit = 100) {
      return read(db=>pendingCrashFacts(db,agentId,hostEpoch,pageSize(limit))
        .map(r=>({...r,reference:r.reference&&JSON.parse(r.reference)})));
    },
    getSession(agentId) {
      return read((db) => currentSession(db, id(agentId)) ?? null);
    },
    listInteractionHistory(agentId, after = 0, limit = 100) {
      if (!Number.isSafeInteger(after) || after < 0) invalid('Invalid history sequence.');
      return read((db) =>
        db
          .prepare(
            `SELECT u.sessionId,u.publicationSeq,u.requestId,r.anchor,r.modelProfileId,r.profileRevision,
        EXISTS(SELECT 1 FROM requestMembers m WHERE m.requestId=u.requestId AND m.covered=1) AS hasAttention,
        (SELECT json_group_array(h.operationId) FROM crashHandoffs h WHERE h.requestId=u.requestId) AS crashOperations,
        CASE WHEN
        EXISTS(SELECT 1 FROM operations o JOIN grants g ON g.grantId=o.grantId
          JOIN installations i ON i.incarnationId=g.incarnationId
          WHERE o.requestId=u.requestId AND (g.status<>'active' OR i.enabled=0 OR i.uninstalledAt IS NOT NULL))
        OR EXISTS(SELECT 1 FROM requestMembers m JOIN attention a USING(attentionId) JOIN grants g USING(grantId)
          JOIN installations i ON i.incarnationId=g.incarnationId
          WHERE m.requestId=u.requestId AND m.covered=1 AND (g.status<>'active' OR i.enabled=0 OR i.uninstalledAt IS NOT NULL))
        OR EXISTS(SELECT 1 FROM crashHandoffs h JOIN operations o USING(operationId) JOIN grants g USING(grantId)
          JOIN installations i ON i.incarnationId=g.incarnationId
          WHERE h.requestId=u.requestId AND (g.status<>'active' OR i.enabled=0 OR i.uninstalledAt IS NOT NULL))
        THEN ? ELSE u.messages END AS messages FROM interactionUnits u JOIN sessions s USING(sessionId) LEFT JOIN modelRequests r ON r.requestId=u.requestId
        WHERE s.agentId=? AND s.archivedAtMs IS NULL AND u.publicationSeq>?
        ORDER BY u.publicationSeq LIMIT ?`,
          )
          .all(JSON.stringify([{ role: 'user', content: withheldHistory }]), id(agentId), after, pageSize(limit))
          .map(publicHistory),
      );
    },
    getOperationFacts(operationId) {
      return read((db) =>
        db
          .prepare(
            'SELECT seq,operationId,factId,status,source,reference,result,atMs FROM operationFacts WHERE operationId=? ORDER BY seq',
          )
          .all(id(operationId))
          .map((row) => ({
            ...row,
            reference: row.reference && JSON.parse(row.reference),
            result: row.result && JSON.parse(row.result),
          })),
      );
    },
    listRecoveryItems(agentId, limit = 100) {
      if (agentId !== undefined) id(agentId);
      return read((db) =>
        db
          .prepare(
            `SELECT * FROM activeRecoveryItems WHERE (? IS NULL OR agentId=?) ORDER BY hostEpoch,requestId,ordinal LIMIT ?`,
          )
          .all(agentId ?? null, agentId ?? null, pageSize(limit))
          .map((row) => ({ ...row, reference: row.reference && JSON.parse(row.reference) })),
      );
    },
    listAgentActivities({ tenantId, employeeId, agentId, cursor, limit = 30 }) {
      id(tenantId, 'tenantId');
      id(employeeId, 'employeeId');
      id(agentId, 'agentId');
      const take = pageSize(limit);
      const scope = hashValue(['agent_activities', tenantId, employeeId, agentId]);
      let anchor = null;
      if (cursor !== undefined) {
        if (typeof cursor !== 'string' || !cursor || cursor.length > 1024) {
          fail('INVALID_CURSOR', 'Invalid activity cursor.', 400);
        }
        let decoded;
        try { decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); }
        catch { fail('INVALID_CURSOR', 'Invalid activity cursor.', 400); }
        if (
          !Array.isArray(decoded) ||
          decoded.length !== 4 ||
          decoded[0] !== scope ||
          !Number.isSafeInteger(decoded[1]) ||
          decoded[1] < 0 ||
          typeof decoded[2] !== 'string' ||
          !decoded[2] ||
          !Number.isSafeInteger(decoded[3]) ||
          decoded[3] < -1
        ) {
          fail('INVALID_CURSOR', 'The cursor does not belong to this employee activity stream.', 400);
        }
        anchor = { sortAtMs: decoded[1], requestId: decoded[2], entryOrdinal: decoded[3] };
      }

      const clipText = (value, max) => {
        if (value === undefined || value === null) return { text: null, truncated: false };
        let str;
        if (typeof value === 'string') {
          str = value;
        } else {
          try { str = JSON.stringify(value); }
          catch { str = String(value); }
        }
        const chars = Array.from(str);
        if (chars.length <= max) return { text: str, truncated: false };
        return { text: chars.slice(0, max).join(''), truncated: true };
      };

      const unwrapFactResult = (rawJson) => {
        if (!rawJson) return { resultValue: null, errorCode: null };
        let parsed;
        try { parsed = JSON.parse(rawJson); }
        catch { return { resultValue: rawJson, errorCode: null }; }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          if (parsed.status === 'completed' && parsed.result && typeof parsed.result === 'object') {
            const inner = parsed.result;
            if (inner.success === false) {
              const code = typeof inner.error?.code === 'string' ? inner.error.code : null;
              return { resultValue: inner.error?.message ?? inner.error ?? inner, errorCode: code };
            }
            return { resultValue: inner.data !== undefined ? inner.data : inner, errorCode: null };
          }
          if ((parsed.status === 'rejected' || parsed.status === 'unknown') && parsed.issue && typeof parsed.issue === 'object') {
            const code = typeof parsed.issue.code === 'string' ? parsed.issue.code : null;
            return { resultValue: parsed.issue.message ?? parsed.issue, errorCode: code };
          }
          if (typeof parsed.code === 'string' && typeof parsed.message === 'string' && Object.keys(parsed).length <= 4) {
            return { resultValue: parsed.message, errorCode: parsed.code };
          }
          if (parsed.success === false && parsed.error && typeof parsed.error === 'object') {
            const code = typeof parsed.error.code === 'string' ? parsed.error.code : null;
            return { resultValue: parsed.error.message ?? parsed.error, errorCode: code };
          }
        }
        return { resultValue: parsed, errorCode: null };
      };

      const isRevokedRequestStmt = (db) => db.prepare(`
        SELECT 1 WHERE
          EXISTS(SELECT 1 FROM operations o JOIN grants g ON g.grantId=o.grantId
            JOIN installations i ON i.incarnationId=g.incarnationId
            WHERE o.requestId=? AND (g.status<>'active' OR i.enabled=0 OR i.uninstalledAt IS NOT NULL))
          OR EXISTS(SELECT 1 FROM requestMembers m JOIN attention a USING(attentionId) JOIN grants g USING(grantId)
            JOIN installations i ON i.incarnationId=g.incarnationId
            WHERE m.requestId=? AND m.covered=1 AND (g.status<>'active' OR i.enabled=0 OR i.uninstalledAt IS NOT NULL))
          OR EXISTS(SELECT 1 FROM crashHandoffs h JOIN operations o USING(operationId) JOIN grants g USING(grantId)
            JOIN installations i ON i.incarnationId=g.incarnationId
            WHERE h.requestId=? AND (g.status<>'active' OR i.enabled=0 OR i.uninstalledAt IS NOT NULL))
        LIMIT 1
      `);

      const firstRevokedSeqStmt = (db) => db.prepare(`
        SELECT MIN(r.originalPublicationSeq) AS minSeq
        FROM modelRequests r
        WHERE r.sessionId=? AND r.agentId=? AND r.purpose='business' AND r.status='accepted' AND r.originalPublicationSeq IS NOT NULL AND (
          EXISTS(SELECT 1 FROM operations o JOIN grants g ON g.grantId=o.grantId
            JOIN installations i ON i.incarnationId=g.incarnationId
            WHERE o.requestId=r.requestId AND (g.status<>'active' OR i.enabled=0 OR i.uninstalledAt IS NOT NULL))
          OR EXISTS(SELECT 1 FROM requestMembers m JOIN attention a USING(attentionId) JOIN grants g USING(grantId)
            JOIN installations i ON i.incarnationId=g.incarnationId
            WHERE m.requestId=r.requestId AND m.covered=1 AND (g.status<>'active' OR i.enabled=0 OR i.uninstalledAt IS NOT NULL))
          OR EXISTS(SELECT 1 FROM crashHandoffs h JOIN operations o USING(operationId) JOIN grants g USING(grantId)
            JOIN installations i ON i.incarnationId=g.incarnationId
            WHERE h.requestId=r.requestId AND (g.status<>'active' OR i.enabled=0 OR i.uninstalledAt IS NOT NULL))
        )
      `);

      return read((db) => {
        const owner = db.prepare('SELECT tenantId FROM agents WHERE agentId=?').get(agentId);
        if (!owner || owner.tenantId !== tenantId) unavailable();

        const directRevoked = isRevokedRequestStmt(db);
        const sessionRevokedFloor = firstRevokedSeqStmt(db);
        const revokedFloorCache = new Map();
        const opStmt = db.prepare(
          'SELECT operationId, ordinal, toolCallId, publicToolName, installationId, status, armedAtMs FROM operations WHERE requestId=? ORDER BY ordinal DESC',
        );
        const lastFactStmt = db.prepare(
          'SELECT status, result, atMs FROM operationFacts WHERE operationId=? ORDER BY seq DESC LIMIT 1',
        );
        const reqBatchStmt = db.prepare(`
          SELECT r.requestId, r.sessionId, r.modelProfileId, r.finishReason, r.status,
                 r.armedAtMs, r.acceptedAtMs, r.originalPublicationSeq, r.parts, r.mode,
                 p.label AS modelLabel, p.modelId AS modelId,
                 COALESCE(r.acceptedAtMs, r.armedAtMs) AS sortAtMs
          FROM modelRequests r
          LEFT JOIN modelProfiles p ON p.profileId = r.modelProfileId
          WHERE r.sessionId IN (SELECT sessionId FROM sessions WHERE agentId = ?)
            AND r.agentId = ?
            AND r.purpose = 'business'
            AND r.status = 'accepted'
            AND (r.mode IS NULL OR r.mode <> 'managementOnly')
            AND NOT EXISTS (
              SELECT 1 FROM sessions s
              WHERE s.sessionId = r.sessionId
                AND json_extract(s.modelCutover, '$.validation.requestId') = r.requestId
            )
            AND (? IS NULL OR COALESCE(r.acceptedAtMs, r.armedAtMs) < ? OR (COALESCE(r.acceptedAtMs, r.armedAtMs) = ? AND r.requestId < ?) OR (? = 1 AND COALESCE(r.acceptedAtMs, r.armedAtMs) = ? AND r.requestId = ?))
          ORDER BY sortAtMs DESC, r.requestId DESC
          LIMIT ?
        `);

        const batchSize = Math.min(50, Math.max(20, take));
        const collected = [];
        let cursorMs = anchor ? anchor.sortAtMs : null;
        let cursorReqId = anchor ? anchor.requestId : null;
        let inclusive = anchor ? 1 : 0;

        while (collected.length < take + 1) {
          const rows = reqBatchStmt.all(
            agentId,
            agentId,
            cursorMs,
            cursorMs,
            cursorMs,
            cursorReqId,
            inclusive,
            cursorMs,
            cursorReqId,
            batchSize,
          );
          if (!rows.length) break;

          for (const r of rows) {
            if (!revokedFloorCache.has(r.sessionId)) {
              const row = sessionRevokedFloor.get(r.sessionId, agentId);
              revokedFloorCache.set(r.sessionId, row?.minSeq ?? null);
            }
            const floorSeq = revokedFloorCache.get(r.sessionId);
            const isRedacted = Boolean(
              directRevoked.get(r.requestId, r.requestId, r.requestId) ||
              (floorSeq !== null && r.originalPublicationSeq !== null && r.originalPublicationSeq >= floorSeq),
            );

            let parts = [];
            if (r.parts) {
              try {
                const parsed = JSON.parse(r.parts);
                if (Array.isArray(parsed)) parts = parsed;
              } catch { parts = []; }
            }

            const callArgsById = new Map();
            const textSegments = [];
            for (const part of parts) {
              if (!part || typeof part !== 'object') continue;
              if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
                textSegments.push(part.text.trim());
              } else if ((part.type === 'tool-call' || part.type === 'tool_call') && typeof part.toolCallId === 'string') {
                callArgsById.set(part.toolCallId, part.input !== undefined ? part.input : part.args);
              }
            }

            const ops = opStmt.all(r.requestId);
            for (const op of ops) {
              if (
                anchor &&
                !(
                  r.sortAtMs < anchor.sortAtMs ||
                  (r.sortAtMs === anchor.sortAtMs && r.requestId < anchor.requestId) ||
                  (r.sortAtMs === anchor.sortAtMs && r.requestId === anchor.requestId && op.ordinal < anchor.entryOrdinal)
                )
              ) {
                continue;
              }
              const fact = lastFactStmt.get(op.operationId);
              let argsPreview = null;
              let resultPreview = null;
              let errorCode = null;
              let truncated = false;
              if (!isRedacted) {
                const rawArgs = callArgsById.get(op.toolCallId);
                const argsClip = clipText(rawArgs, 1024);
                argsPreview = argsClip.text;
                const unwrapped = unwrapFactResult(fact?.result ?? null);
                const resClip = clipText(unwrapped.resultValue, 1024);
                resultPreview = resClip.text;
                errorCode = unwrapped.errorCode;
                truncated = argsClip.truncated || resClip.truncated;
              }
              const createdAtMs = op.armedAtMs ?? r.acceptedAtMs ?? r.armedAtMs;
              const updatedAtMs = fact?.atMs ?? createdAtMs;
              collected.push({
                _sortAtMs: r.sortAtMs,
                _requestId: r.requestId,
                _entryOrdinal: op.ordinal,
                item: {
                  id: 'op:' + op.operationId,
                  kind: 'tool_call',
                  requestId: r.requestId,
                  operationId: op.operationId,
                  toolCallId: op.toolCallId,
                  toolName: op.publicToolName,
                  installationId: op.installationId ?? null,
                  status: op.status,
                  argsPreview,
                  resultPreview,
                  errorCode,
                  truncated,
                  redacted: isRedacted,
                  createdAt: new Date(createdAtMs).toISOString(),
                  updatedAt: new Date(updatedAtMs).toISOString(),
                },
              });
            }

            if (textSegments.length > 0) {
              const entryOrdinal = -1;
              if (
                !anchor ||
                r.sortAtMs < anchor.sortAtMs ||
                (r.sortAtMs === anchor.sortAtMs && r.requestId < anchor.requestId) ||
                (r.sortAtMs === anchor.sortAtMs && r.requestId === anchor.requestId && entryOrdinal < anchor.entryOrdinal)
              ) {
                const joined = textSegments.join('\n\n');
                const clipped = isRedacted ? { text: null, truncated: false } : clipText(joined, 2000);
                collected.push({
                  _sortAtMs: r.sortAtMs,
                  _requestId: r.requestId,
                  _entryOrdinal: entryOrdinal,
                  item: {
                    id: 'msg:' + r.requestId,
                    kind: 'agent_message',
                    requestId: r.requestId,
                    finishReason: r.finishReason ?? null,
                    status: 'accepted',
                    modelProfileId: r.modelProfileId,
                    modelLabel: r.modelLabel ?? r.modelId ?? null,
                    text: clipped.text,
                    truncated: clipped.truncated,
                    redacted: isRedacted,
                    createdAt: new Date(r.sortAtMs).toISOString(),
                  },
                });
              }
            }
            if (collected.length >= take + 1) break;
          }

          if (rows.length < batchSize) break;
          const tail = rows.at(-1);
          cursorMs = tail.sortAtMs;
          cursorReqId = tail.requestId;
          inclusive = 0;
        }

        const hasMore = collected.length > take;
        const page = collected.slice(0, take);
        const last = page.at(-1);
        const nextCursor = hasMore && last
          ? Buffer.from(JSON.stringify([scope, last._sortAtMs, last._requestId, last._entryOrdinal])).toString('base64url')
          : null;
        return {
          employeeId,
          agentId,
          items: page.map((entry) => entry.item),
          nextCursor,
          hasMore,
          asOf: new Date().toISOString(),
        };
      });
    },
  };
}

// A durable F-delivery already contains the exact part accepted by the Driver.
// If that part never arrived, keep the actual execution outcome and its original
// locator visible for review. A successful tool effect is not replayed.
export function recoverUnpublishedResponses(db, run, exitAt) {
  const requests = db
    .prepare(
      `SELECT r.* FROM modelRequests r JOIN sessions s ON s.sourceRequestId=r.requestId
    WHERE r.hostEpoch=? AND r.status='accepted' AND r.finishReason='tool-calls' AND
    NOT EXISTS(SELECT 1 FROM interactionUnits u WHERE u.requestId=r.requestId)`,
    )
    .all(run.hostEpoch);
  for (const req of requests) {
    if (db.prepare('SELECT 1 FROM runtimeReceiptIssues i JOIN operations o USING(operationId) WHERE o.requestId=? AND i.resolvedAtMs IS NULL')
      .get(req.requestId)) {
      db.prepare("UPDATE sessions SET continuation='recovery_required' WHERE sourceRequestId=?").run(req.requestId);
      continue;
    }
    const ops = opsFor(db, req.requestId);
    const delivered = [];
    for (const op of ops) {
      const row = db.prepare('SELECT part FROM toolDeliveries WHERE operationId=?').get(op.operationId);
      if (row) delivered.push(JSON.parse(row.part));
      else if (['succeeded', 'failed', 'not_dispatched'].includes(op.status)) {
        db.prepare(
          `INSERT OR IGNORE INTO operationFacts(operationId,factId,status,digest,source,atMs) VALUES(?,?,?,?,?,?)`,
        ).run(
          op.operationId,
          'missing-delivery:' + run.launchId,
          op.status,
          run.launchId,
          'missing_model_delivery',
          exitAt,
        );
      }
    }
    if (delivered.length === ops.length && ops.length) {
      publish(db, req, [
        { role: 'assistant', content: JSON.parse(req.parts) },
        { role: 'tool', content: delivered },
      ]);
    } else db.prepare("UPDATE sessions SET continuation='recovery_required' WHERE sessionId=?").run(req.sessionId);
  }
}
