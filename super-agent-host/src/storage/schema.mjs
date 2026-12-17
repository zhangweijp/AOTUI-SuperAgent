export const schemaVersion = 1;

export const lockSchema = `
CREATE TABLE pairing (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  spaceId TEXT NOT NULL,
  pairId TEXT NOT NULL
) STRICT;
`;

export const mainSchema = `
CREATE TABLE hostMeta (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  spaceId TEXT NOT NULL,
  pairId TEXT NOT NULL,
  dedupCutoffMs INTEGER NOT NULL,
  lastAttentionMs INTEGER NOT NULL
) STRICT;
CREATE TABLE hostRuns (
  hostEpoch INTEGER PRIMARY KEY CHECK (hostEpoch BETWEEN 1 AND 9007199254740991),
  launchId TEXT NOT NULL UNIQUE,
  parentPid INTEGER NOT NULL,
  childPid INTEGER NOT NULL,
  startedAtMs INTEGER NOT NULL,
  storageClosedAtMs INTEGER,
  parentObservedExitMs INTEGER
) STRICT;
CREATE TABLE modelProfiles (
  profileId TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  providerId TEXT NOT NULL,
  modelId TEXT NOT NULL,
  baseURL TEXT NOT NULL,
  credentialRef TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  updatedAt TEXT NOT NULL
) STRICT;
CREATE TABLE agents (
  agentId TEXT PRIMARY KEY,
  tenantId TEXT NOT NULL,
  desktopId TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  instructions TEXT NOT NULL,
  modelProfileId TEXT NOT NULL REFERENCES modelProfiles(profileId),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  paused INTEGER NOT NULL CHECK (paused IN (0, 1)),
  pauseReason TEXT,
  controlRevision INTEGER NOT NULL CHECK (controlRevision BETWEEN 1 AND 9007199254740991),
  recoveryBlocked INTEGER NOT NULL CHECK (recoveryBlocked IN (0, 1)),
  recoveryBlockReason TEXT,
  createdAt TEXT NOT NULL
) STRICT;
CREATE INDEX agentsTenant ON agents(tenantId, agentId);
CREATE TABLE installations (
  incarnationId TEXT PRIMARY KEY,
  agentId TEXT NOT NULL REFERENCES agents(agentId),
  installationId TEXT NOT NULL,
  appDefinitionId TEXT NOT NULL,
  configRef TEXT,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  toolsEnabled INTEGER NOT NULL CHECK (toolsEnabled IN (0, 1)),
  uninstalledAt TEXT
) STRICT;
CREATE UNIQUE INDEX activeInstallation ON installations(agentId, installationId) WHERE uninstalledAt IS NULL;
CREATE TABLE grants (
  grantId TEXT PRIMARY KEY,
  principalId TEXT NOT NULL,
  incarnationId TEXT NOT NULL REFERENCES installations(incarnationId),
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  status TEXT NOT NULL CHECK (status IN ('active', 'revoking', 'revoked')),
  updatedAt TEXT NOT NULL,
  UNIQUE (incarnationId, revision)
) STRICT;
CREATE UNIQUE INDEX oneLiveGrant ON grants(incarnationId) WHERE status <> 'revoked';
CREATE TABLE managementOps (
  scope TEXT NOT NULL, operationKey TEXT NOT NULL, digest TEXT NOT NULL,
  result TEXT NOT NULL, PRIMARY KEY (scope, operationKey)
) STRICT;
CREATE TABLE controlChanges (
  scope TEXT NOT NULL, operationKey TEXT NOT NULL, agentId TEXT NOT NULL REFERENCES agents(agentId),
  incarnationId TEXT REFERENCES installations(incarnationId), kind TEXT NOT NULL,
  reason TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('requested', 'converged')),
  PRIMARY KEY (scope, operationKey)
) STRICT;
CREATE INDEX outstandingControl ON controlChanges(agentId, status);
CREATE TABLE provisioning (
  principalId TEXT NOT NULL, operationKey TEXT NOT NULL,
  digest TEXT NOT NULL, input TEXT NOT NULL, allocation TEXT NOT NULL,
  stage TEXT CHECK (stage IN ('tenant_allocated', 'host_agents_bound', 'office_ready')),
  status TEXT NOT NULL CHECK (status IN ('in_progress', 'ready', 'unknown', 'failed')),
  error TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
  PRIMARY KEY (principalId, operationKey)
) STRICT;
CREATE TABLE sessions (
  sessionId TEXT PRIMARY KEY, agentId TEXT NOT NULL UNIQUE REFERENCES agents(agentId),
  continuation TEXT NOT NULL CHECK (continuation IN ('idle', 'awaiting_results', 'followup_pending', 'recovery_required')),
  sourceRequestId TEXT, publicationSeq INTEGER NOT NULL CHECK (publicationSeq BETWEEN 0 AND 9007199254740991)
) STRICT;
CREATE TABLE modelRequests (
  requestId TEXT PRIMARY KEY, sessionId TEXT NOT NULL REFERENCES sessions(sessionId),
  hostEpoch INTEGER NOT NULL REFERENCES hostRuns(hostEpoch), agentId TEXT NOT NULL REFERENCES agents(agentId),
  modelProfileId TEXT NOT NULL REFERENCES modelProfiles(profileId), profileRevision INTEGER NOT NULL,
  controlRevision INTEGER NOT NULL, purpose TEXT NOT NULL CHECK (purpose IN ('business', 'compaction')),
  status TEXT NOT NULL CHECK (status IN ('send_armed', 'accepted', 'interrupted')),
  armedAtMs INTEGER NOT NULL, acceptedAtMs INTEGER, responseDigest TEXT, finishReason TEXT, parts TEXT
) STRICT;
CREATE INDEX requestsEpoch ON modelRequests(hostEpoch, status);
CREATE TABLE attention (
  attentionId TEXT PRIMARY KEY, principalId TEXT NOT NULL, requestId TEXT NOT NULL,
  agentId TEXT NOT NULL REFERENCES agents(agentId), installationId TEXT NOT NULL,
  incarnationId TEXT NOT NULL REFERENCES installations(incarnationId), grantId TEXT NOT NULL REFERENCES grants(grantId),
  issuedAtMs INTEGER NOT NULL, acceptedAtMs INTEGER NOT NULL, digest TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('Pending', 'HandedOff', 'TerminalRejected')),
  handoffRequestId TEXT REFERENCES modelRequests(requestId), blockedReason TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  retryAtMs INTEGER, UNIQUE (principalId, requestId)
) STRICT;
CREATE INDEX attentionPending ON attention(agentId, status, acceptedAtMs, attentionId);
CREATE INDEX attentionByState ON attention(status, retryAtMs, acceptedAtMs, attentionId);
CREATE TABLE requestMembers (
  requestId TEXT NOT NULL REFERENCES modelRequests(requestId), attentionId TEXT NOT NULL REFERENCES attention(attentionId),
  covered INTEGER NOT NULL CHECK (covered IN (0, 1)), PRIMARY KEY (requestId, attentionId)
) STRICT;
CREATE INDEX membersAttention ON requestMembers(attentionId);
CREATE TABLE operations (
  operationId TEXT PRIMARY KEY, requestId TEXT NOT NULL REFERENCES modelRequests(requestId),
  hostEpoch INTEGER NOT NULL REFERENCES hostRuns(hostEpoch), agentId TEXT NOT NULL REFERENCES agents(agentId),
  ordinal INTEGER NOT NULL, toolCallId TEXT NOT NULL, publicToolName TEXT NOT NULL,
  installationId TEXT, incarnationId TEXT REFERENCES installations(incarnationId), grantId TEXT REFERENCES grants(grantId),
  reference TEXT, status TEXT NOT NULL CHECK (status IN ('intended', 'armed', 'succeeded', 'failed', 'unknown', 'not_dispatched', 'interrupted_before_arm')),
  armedAtMs INTEGER, UNIQUE (requestId, ordinal), UNIQUE (requestId, toolCallId)
) STRICT;
CREATE INDEX operationsRecovery ON operations(status, agentId, hostEpoch);
CREATE TABLE operationFacts (
  seq INTEGER PRIMARY KEY AUTOINCREMENT CHECK (seq BETWEEN 1 AND 9007199254740991),
  operationId TEXT NOT NULL REFERENCES operations(operationId), factId TEXT NOT NULL, status TEXT NOT NULL,
  digest TEXT NOT NULL, source TEXT NOT NULL, reference TEXT, result TEXT, atMs INTEGER NOT NULL,
  UNIQUE (operationId, factId)
) STRICT;
CREATE TABLE interactionUnits (
  sessionId TEXT NOT NULL REFERENCES sessions(sessionId), publicationSeq INTEGER NOT NULL,
  requestId TEXT NOT NULL UNIQUE REFERENCES modelRequests(requestId), messages TEXT NOT NULL,
  PRIMARY KEY (sessionId, publicationSeq)
) STRICT;
CREATE TABLE resourceRuns (
  resourceRunId TEXT PRIMARY KEY, hostEpoch INTEGER NOT NULL REFERENCES hostRuns(hostEpoch),
  agentId TEXT NOT NULL REFERENCES agents(agentId), installationId TEXT NOT NULL,
  incarnationId TEXT NOT NULL REFERENCES installations(incarnationId), grantId TEXT NOT NULL REFERENCES grants(grantId),
  ownership TEXT NOT NULL CHECK (ownership IN ('in_process_worker', 'external')), runtimeInstanceId TEXT,
  status TEXT NOT NULL CHECK (status IN ('reserved', 'bound', 'unverified', 'released')),
  createdAtMs INTEGER NOT NULL, lastCloseReport TEXT
) STRICT;
CREATE UNIQUE INDEX oneResource ON resourceRuns(incarnationId) WHERE status <> 'released';
CREATE TABLE releaseProofs (
  resourceRunId TEXT PRIMARY KEY REFERENCES resourceRuns(resourceRunId),
  reason TEXT NOT NULL CHECK (reason IN ('close_released', 'predecessor_host_exited')),
  releasedAtMs INTEGER NOT NULL, acknowledged INTEGER NOT NULL CHECK (acknowledged IN (0, 1))
) STRICT;
`;

// The original paired space remains bound to its provisioning schema. Later
// versions are migrated in-place only under both locks, before Host admission.
export const v2 = `
ALTER TABLE modelRequests ADD COLUMN runId TEXT;
ALTER TABLE modelRequests ADD COLUMN permitId TEXT;
ALTER TABLE modelRequests ADD COLUMN mode TEXT;
ALTER TABLE modelRequests ADD COLUMN originalPublicationSeq INTEGER;
ALTER TABLE modelRequests ADD COLUMN acceptedAttempt INTEGER;
ALTER TABLE modelRequests ADD COLUMN anchor TEXT;
CREATE INDEX requestsRun ON modelRequests(hostEpoch,agentId,runId);
CREATE TABLE modelAttempts (
  requestId TEXT NOT NULL REFERENCES modelRequests(requestId), attemptOrdinal INTEGER NOT NULL,
  inputDigest TEXT NOT NULL, inputBytes INTEGER NOT NULL, armedAtMs INTEGER NOT NULL, recordRef TEXT NOT NULL UNIQUE,
  PRIMARY KEY(requestId,attemptOrdinal)
) STRICT;
CREATE TABLE toolDeliveries (
  operationId TEXT PRIMARY KEY REFERENCES operations(operationId), factSeq INTEGER NOT NULL REFERENCES operationFacts(seq),
  executionRecordRef TEXT NOT NULL, recordRef TEXT NOT NULL UNIQUE, part TEXT NOT NULL
) STRICT;
CREATE TABLE runSettlements (
  hostEpoch INTEGER NOT NULL REFERENCES hostRuns(hostEpoch), agentId TEXT NOT NULL REFERENCES agents(agentId),
  runId TEXT NOT NULL, permitId TEXT NOT NULL, digest TEXT NOT NULL, recordRef TEXT NOT NULL UNIQUE, body TEXT NOT NULL,
  PRIMARY KEY(hostEpoch,agentId,runId)
) STRICT;
CREATE TABLE crashHandoffs (
  hostEpoch INTEGER NOT NULL REFERENCES hostRuns(hostEpoch), operationId TEXT NOT NULL REFERENCES operations(operationId),
  factVersion INTEGER NOT NULL, requestId TEXT NOT NULL REFERENCES modelRequests(requestId),
  PRIMARY KEY(hostEpoch,operationId,factVersion)
) STRICT;
CREATE TABLE factHeaders (
  seq INTEGER PRIMARY KEY AUTOINCREMENT CHECK(seq BETWEEN 1 AND 9007199254740991),
  operationId TEXT NOT NULL REFERENCES operations(operationId), phase TEXT NOT NULL, outcome TEXT NOT NULL,
  atMs INTEGER NOT NULL, matchKey TEXT, inputMode TEXT, exclusion TEXT
) STRICT;
CREATE INDEX headerOperation ON factHeaders(operationId,seq);
CREATE TABLE watchdogState (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1), cursorSeq INTEGER NOT NULL, floorSeq INTEGER NOT NULL
) STRICT;
INSERT INTO watchdogState VALUES(1,0,0);
CREATE TABLE watchdogCoverage (
  scope TEXT PRIMARY KEY, agentId TEXT, fromSeq INTEGER NOT NULL, toSeq INTEGER NOT NULL,
  reason TEXT NOT NULL, recordedAtMs INTEGER NOT NULL
) STRICT;
CREATE TABLE watchdogObserved (
  operationId TEXT PRIMARY KEY,tenantId TEXT NOT NULL,agentId TEXT NOT NULL,dSeq INTEGER NOT NULL,dMs INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,requestId TEXT NOT NULL,toolName TEXT NOT NULL,targetRef TEXT NOT NULL,
  matchKey TEXT,mode TEXT,exclusion TEXT,attemptSeq INTEGER,outcome TEXT NOT NULL,lastSeq INTEGER NOT NULL,
  factVersion INTEGER NOT NULL,timeMs INTEGER NOT NULL, unresolvedFromSeq INTEGER
) STRICT;
CREATE INDEX observedTail ON watchdogObserved(matchKey,dSeq DESC,ordinal DESC) WHERE attemptSeq IS NOT NULL;
CREATE INDEX observedUnresolved ON watchdogObserved(matchKey,unresolvedFromSeq DESC) WHERE unresolvedFromSeq IS NOT NULL;
CREATE INDEX observedTenant ON watchdogObserved(tenantId,agentId,exclusion);
CREATE TABLE watchdogKeys (
  matchKey TEXT PRIMARY KEY,barrierSeq INTEGER NOT NULL,lastCallMs INTEGER NOT NULL
) STRICT;
CREATE TABLE watchdogIncidents (
  incidentId TEXT PRIMARY KEY,tenantId TEXT NOT NULL,agentId TEXT NOT NULL,matchKey TEXT NOT NULL,
  pattern TEXT NOT NULL,highest TEXT NOT NULL,sealed INTEGER NOT NULL,firstSeq INTEGER NOT NULL,lastSeq INTEGER NOT NULL,
  firstMs INTEGER NOT NULL,lastMs INTEGER NOT NULL,wasUnresolved INTEGER NOT NULL,targetRef TEXT NOT NULL,toolName TEXT NOT NULL
) STRICT;
CREATE INDEX reportsTenant ON watchdogIncidents(tenantId,agentId,firstSeq DESC);
CREATE UNIQUE INDEX oneWatchdogGroup ON watchdogIncidents(matchKey) WHERE sealed=0;
CREATE TABLE watchdogMembers (
  incidentId TEXT NOT NULL,operationId TEXT NOT NULL,PRIMARY KEY(incidentId,operationId)
) STRICT;
CREATE TABLE watchdogTriggers (
  operationId TEXT NOT NULL,branch TEXT NOT NULL,incidentId TEXT NOT NULL,PRIMARY KEY(operationId,branch)
) STRICT;
CREATE INDEX reportTriggers ON watchdogTriggers(incidentId);
`;

export const v3 = `
ALTER TABLE sessions ADD COLUMN activeCheckpointId TEXT;
CREATE TABLE checkpoints (
  checkpointId TEXT PRIMARY KEY,sessionId TEXT NOT NULL REFERENCES sessions(sessionId),baseCheckpointId TEXT,
  coveredThroughSeq INTEGER NOT NULL,publicationSeq INTEGER NOT NULL,controlRevision INTEGER NOT NULL,
  createdAtMs INTEGER NOT NULL,messages TEXT NOT NULL
) STRICT;
CREATE TABLE lifecycleArms (
  authorizationRef TEXT PRIMARY KEY,resourceRunId TEXT NOT NULL REFERENCES resourceRuns(resourceRunId),
  runtimeInstanceId TEXT NOT NULL,phase TEXT NOT NULL,backendKey TEXT NOT NULL,operationId TEXT REFERENCES operations(operationId),
  armedAtMs INTEGER NOT NULL,UNIQUE(resourceRunId,phase,backendKey)
) STRICT;
CREATE TABLE lifecycleFacts (
  eventId TEXT PRIMARY KEY,resourceRunId TEXT NOT NULL REFERENCES resourceRuns(resourceRunId),
  authorizationRef TEXT REFERENCES lifecycleArms(authorizationRef),phase TEXT NOT NULL,status TEXT NOT NULL,
  digest TEXT NOT NULL,detail TEXT,recordRef TEXT NOT NULL UNIQUE,atMs INTEGER NOT NULL
) STRICT;
CREATE TABLE runSettlementHistory (
  recordRef TEXT PRIMARY KEY,hostEpoch INTEGER NOT NULL,agentId TEXT NOT NULL,runId TEXT NOT NULL,body TEXT NOT NULL
) STRICT;
CREATE TABLE handoffAcknowledgements (
  attentionId TEXT PRIMARY KEY REFERENCES attention(attentionId),acknowledgedAtMs INTEGER NOT NULL
) STRICT;
`;

export const v4 = 'ALTER TABLE modelRequests ADD COLUMN checkpointId TEXT;';

export const v5 = `
ALTER TABLE attention ADD COLUMN acceptedHostEpoch INTEGER REFERENCES hostRuns(hostEpoch);
CREATE INDEX availableRecoveryFacts ON operationFacts(source,operationId,seq);
CREATE VIEW activeRecoveryItems AS
  SELECT o.operationId,o.requestId,o.agentId,o.hostEpoch,o.ordinal,o.publicToolName,o.toolCallId,
    o.installationId,o.incarnationId,o.grantId,o.reference,f.seq AS factVersion,
    CASE WHEN o.status IN ('unknown','interrupted_before_arm') THEN o.status ELSE o.status||'_delivery_unconfirmed' END AS status
  FROM operations o JOIN operationFacts f ON f.operationId=o.operationId
    AND f.seq=(SELECT max(last.seq) FROM operationFacts last WHERE last.operationId=o.operationId)
  WHERE f.source<>'authorized_recovery_resolution' AND (o.status IN ('unknown','interrupted_before_arm') OR f.source='missing_model_delivery');
CREATE TABLE recoveryEpisodes (
  episodeId TEXT PRIMARY KEY,agentId TEXT NOT NULL REFERENCES agents(agentId),attempts INTEGER NOT NULL,completed INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX activeRecoveryEpisode ON recoveryEpisodes(agentId) WHERE completed=0;
CREATE TABLE recoveryEpisodeMembers (
  episodeId TEXT NOT NULL REFERENCES recoveryEpisodes(episodeId),kind TEXT NOT NULL,ref TEXT NOT NULL,PRIMARY KEY(episodeId,kind,ref)
) STRICT;
CREATE TABLE recoveryReservations (
  episodeId TEXT NOT NULL REFERENCES recoveryEpisodes(episodeId),hostEpoch INTEGER NOT NULL REFERENCES hostRuns(hostEpoch),
  opportunityId TEXT NOT NULL,PRIMARY KEY(episodeId,hostEpoch,opportunityId)
) STRICT;
`;

export const v6 = `
CREATE TABLE runtimeResourceIdentities (
  resourceRunId TEXT PRIMARY KEY REFERENCES resourceRuns(resourceRunId),
  desktopId TEXT NOT NULL,registrationId TEXT NOT NULL,appId TEXT NOT NULL,instanceId TEXT NOT NULL UNIQUE
) STRICT;
CREATE TABLE desktopCloseReports (
  seq INTEGER PRIMARY KEY,activationId TEXT NOT NULL,hostEpoch INTEGER NOT NULL REFERENCES hostRuns(hostEpoch),
  agentId TEXT NOT NULL REFERENCES agents(agentId),desktopId TEXT NOT NULL,atMs INTEGER NOT NULL,report TEXT NOT NULL
) STRICT;
CREATE INDEX lastDesktopReport ON desktopCloseReports(agentId,seq);
`;

export const v7 = `
CREATE TABLE workerDispatches (
  operationId TEXT PRIMARY KEY REFERENCES operations(operationId),resourceRunId TEXT NOT NULL REFERENCES runtimeResourceIdentities(resourceRunId),
  backendRequestId TEXT NOT NULL,turnId TEXT NOT NULL,invocationId TEXT NOT NULL,firstTerminalSeq INTEGER REFERENCES operationFacts(seq),
  UNIQUE(resourceRunId,backendRequestId)
) STRICT;
CREATE TABLE runtimeReceiptIssues (
  hostEpoch INTEGER NOT NULL REFERENCES hostRuns(hostEpoch),eventId TEXT NOT NULL,code TEXT NOT NULL,
  agentId TEXT REFERENCES agents(agentId),operationId TEXT REFERENCES operations(operationId),
  target TEXT NOT NULL,backendRequestId TEXT,result TEXT,atMs INTEGER NOT NULL,resolvedAtMs INTEGER,
  PRIMARY KEY(hostEpoch,eventId)
) STRICT;
CREATE INDEX openRuntimeIssues ON runtimeReceiptIssues(agentId,operationId) WHERE resolvedAtMs IS NULL;
DROP VIEW activeRecoveryItems;
CREATE VIEW activeRecoveryItems AS
  SELECT o.operationId,o.requestId,o.agentId,o.hostEpoch,o.ordinal,o.publicToolName,o.toolCallId,
    o.installationId,o.incarnationId,o.grantId,o.reference,f.seq AS factVersion,
    CASE WHEN f.status='conflicting_terminal_receipts' THEN f.status
      WHEN o.status IN ('unknown','interrupted_before_arm') THEN o.status ELSE o.status||'_delivery_unconfirmed' END AS status
  FROM operations o JOIN operationFacts f ON f.operationId=o.operationId
    AND f.seq=(SELECT max(last.seq) FROM operationFacts last WHERE last.operationId=o.operationId)
  WHERE f.source<>'authorized_recovery_resolution' AND (o.status IN ('unknown','interrupted_before_arm') OR f.source='missing_model_delivery');
`;

export const v8 = `
ALTER TABLE attention ADD COLUMN providerAttempts INTEGER NOT NULL DEFAULT 0 CHECK(providerAttempts>=0);
CREATE TABLE providerRetryState (
  sessionId TEXT PRIMARY KEY REFERENCES sessions(sessionId),requestId TEXT NOT NULL REFERENCES modelRequests(requestId),
  sourceRequestId TEXT REFERENCES modelRequests(requestId),failures INTEGER NOT NULL CHECK(failures BETWEEN 1 AND 3),
  httpStatus INTEGER NOT NULL CHECK(httpStatus IN (401,403,429,502,503)),sinceMs INTEGER NOT NULL,retryAtMs INTEGER
) STRICT;
CREATE INDEX requestsSessionSequence ON modelRequests(sessionId,originalPublicationSeq,armedAtMs DESC);
`;

export const v9 = `
ALTER TABLE providerRetryState RENAME TO providerRetryStateV8;
CREATE TABLE providerRetryState (
  sessionId TEXT PRIMARY KEY REFERENCES sessions(sessionId),requestId TEXT NOT NULL REFERENCES modelRequests(requestId),
  sourceRequestId TEXT REFERENCES modelRequests(requestId),failures INTEGER NOT NULL CHECK(failures BETWEEN 1 AND 3),
  httpStatus INTEGER NOT NULL CHECK(httpStatus BETWEEN 100 AND 599),sinceMs INTEGER NOT NULL,retryAtMs INTEGER
) STRICT;
INSERT INTO providerRetryState SELECT sessionId,requestId,sourceRequestId,failures,httpStatus,sinceMs,retryAtMs FROM providerRetryStateV8;
DROP TABLE providerRetryStateV8;
`;

export const v10 = `
CREATE TABLE sessionsV10 (
  sessionId TEXT PRIMARY KEY, agentId TEXT NOT NULL REFERENCES agents(agentId),
  continuation TEXT NOT NULL CHECK (continuation IN ('idle', 'awaiting_results', 'followup_pending', 'recovery_required')),
  sourceRequestId TEXT, publicationSeq INTEGER NOT NULL CHECK (publicationSeq BETWEEN 0 AND 9007199254740991),
  activeCheckpointId TEXT,
  archivedAtMs INTEGER CHECK (archivedAtMs IS NULL OR archivedAtMs BETWEEN 1 AND 9007199254740991),
  modelCutover TEXT CHECK (modelCutover IS NULL OR json_valid(modelCutover))
) STRICT;
INSERT INTO sessionsV10(sessionId,agentId,continuation,sourceRequestId,publicationSeq,activeCheckpointId)
  SELECT sessionId,agentId,continuation,sourceRequestId,publicationSeq,activeCheckpointId FROM sessions;
DROP TABLE sessions;
ALTER TABLE sessionsV10 RENAME TO sessions;
CREATE UNIQUE INDEX oneCurrentSession ON sessions(agentId) WHERE archivedAtMs IS NULL;
`;

export const v11 = 'ALTER TABLE agents ADD COLUMN personality TEXT;';
