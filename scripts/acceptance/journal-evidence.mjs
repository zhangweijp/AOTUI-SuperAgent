import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { isCallDifferenceKind, isHttpStatus, isResponseValidationReason } from '../../super-agent-host/src/agent/provider-diagnostics.mjs';

const visibleIssueCodes = new Set([
  'E_MODEL_RESPONSE_INVALID','E_PROVIDER_HTTP','E_PROVIDER_CONTEXT_OVERFLOW','E_TRANSPORT_UNCERTAIN','E_TRANSPORT_DENIED',
  'E_RESPONSE_INTERRUPTED','E_WIRE_UNVERIFIED','E_MANAGED_PROFILE','E_REQUEST_CLOSED','E_PERMIT_EXPIRED','E_SOURCE_REVOKED',
  'E_RUN_INCOMPLETE','MODEL_INPUT_BUDGET_EXCEEDED','E_RESPONSE_REJECTED','E_RESPONSE_UNCORRELATED','E_RESPONSE_COMMIT_UNCONFIRMED','E_TOOL_RECORD_UNCONFIRMED',
  'E_TOOL_DELIVERY_MISMATCH','E_JOURNAL_UNCONFIRMED','E_CLEANUP_UNCONFIRMED','E_PRESENTATION_REBUILD_REQUIRED',
  'HOST_BUDGET_BLOCKED','HOST_SOURCE_CHANGED','HOST_SESSION_CHANGED','HOST_SOURCE_UNVERIFIED','HOST_EXECUTION_UNCONFIRMED',
  'HOST_MODEL_CONFIGURATION','HOST_RECOVERY_BLOCKED','HOST_DRIVER_CONTRACT_UNAVAILABLE','PLATFORM_CONTRACT_UNAVAILABLE',
  'FREE_MODEL_REQUIRED','FREE_MODEL_UNVERIFIED','MODEL_INPUT_LIMITS_UNAVAILABLE','MODEL_RUN_INCOMPLETE','APP_UNAVAILABLE','CREDENTIAL_UNAVAILABLE',
  'PROVIDER_HTTP_401','PROVIDER_HTTP_403','PROVIDER_HTTP_404','PROVIDER_HTTP_429','PROVIDER_HTTP_502','PROVIDER_HTTP_503',
  'PROVIDER_HTTP_429_RETRIES_EXHAUSTED','PROVIDER_HTTP_502_RETRIES_EXHAUSTED','PROVIDER_HTTP_503_RETRIES_EXHAUSTED',
  'HOST_PROVIDER_RETRY_LIMIT','HOST_MODEL_ATTEMPT_UNCONFIRMED',
]);
export const boundedIssueCode = value => visibleIssueCodes.has(value)?value:null;

const officeTools = new Set([
  'office-Home-search','office-Home-open_detail','office-Home-calculate','office-Home-create_task','office-SearchResults-load_more',
  'office-OrganizationDetail-open_dm','office-OrganizationDetail-edit','office-TaskDetail-submit_work','office-TaskDetail-review_work',
  'office-TaskDetail-update_requirements','office-TaskDetail-reassign','office-TaskDetail-cancel_task',
  'office-Conversation-send_message','office-Conversation-mark_read','office-Conversation-load_more',
  'system-open_app','system-close_app','system-expand_app','system-collapse_app','system-expand_view',
  'system-collapse_view','system-close_view','system-inspect_ref','system-read_window_budget',
]);
const toolIssues = new Set([
  'TOOL_INVALID_ARGS','INVALID_INPUT','INVALID_OBSERVATION','INVALID_OPERATION','INVALID_SYSTEM_INPUT',
  'INVALID_VIEW_TARGET','VIEW_INSTANCE_REVOKED','VIEW_STATE_CHANGED','TURN_SELECTION_INVALID','TURN_NOT_ACTIVE',
  'SNAPSHOT_UNAVAILABLE','SNAPSHOT_INVALID','SNAPSHOT_CAPACITY','TOOL_UNAVAILABLE','TOOL_BINDING_INVALID',
  'TOOL_EXECUTION_UNAVAILABLE','TOOL_EXECUTION_THREW','TOOL_RESULT_INVALID','INVOCATION_BUSY','REF_UNAVAILABLE',
  'REF_NOT_FOUND','REF_INVALID','REF_SCOPE_MISMATCH','REF_TYPE_MISMATCH','REF_SOURCE_REVOKED',
  'INVOCATION_INVALID','REF_NOT_VISIBLE','REF_TARGET_UNSUPPORTED','REF_VALUE_UNSUPPORTED','REF_ARGUMENT_BUDGET_EXCEEDED',
  'TASK_ACTION_UNAVAILABLE','TASK_CLOSED','REVISION_CONFLICT','OPERATION_KEY_CONFLICT','NOT_FOUND',
  'NOT_DELIVERABLE','ALREADY_DELIVERED','LEASE_EXPIRED','OFFICE_PROJECTION_STALE','OFFICE_PROJECTION_FAILED',
  'FORBIDDEN','INSTALLATION_UNAVAILABLE','OFFICE_WORKER_UNAUTHORIZED','WORKER_BINDING_PENDING',
  'OFFICE_STORAGE_BUSY','OFFICE_SERVICE_UNAVAILABLE','OFFICE_WORKER_FAILED','OFFICE_WORKER_EXITED','OFFICE_CLOSED',
  'OFFICE_STORAGE_ERROR','OFFICE_SOURCE_EPOCH_REQUIRED','WORKER_BINDING_UNVERIFIED','INSTALLATION_REVOKED',
  'DESKTOP_CHANGED','TOOL_TARGET_UNAVAILABLE','VIEW_NOT_FOUND','APP_INSTANCE_CHANGED','APP_INTERACTION_UNAVAILABLE',
]);
const parameterNames = new Set(['view_id','args','refSlots','target','result','links','operation_key','brief',
  'content','request_attention','title','assignee','parent_task','origin_message','internal_only','due_at',
  'delivery_for','query','decision','feedback']);

/** Report public receipt codes and the shape of a failed task request, keeping argument values inside SQLite. */
export function readToolOutcomes(db) {
  const rows = db.prepare(`WITH taskInputs AS (
    SELECT o.operationId, json_object(
      'assignee',json_type(part.value,'$.input.args.assignee'),
      'parent_task',json_type(part.value,'$.input.args.parent_task'),
      'origin_message',json_type(part.value,'$.input.args.origin_message'),
      'internal_only',json_type(part.value,'$.input.args.internal_only'),
      'refSlots',json((SELECT json_group_array(value) FROM (
        SELECT DISTINCT value FROM json_each(part.value,'$.input.refSlots')
        WHERE value IN ('assignee','assignee.id','parent_task','parent_task.id','origin_message','origin_message.id')
        ORDER BY value)))
    ) AS shape
    FROM operations o JOIN modelRequests request ON request.requestId=o.requestId JOIN json_each(request.parts) part
    WHERE o.publicToolName='office-Home-create_task' AND o.status IN ('failed','not_dispatched')
      AND json_extract(part.value,'$.type')='tool-call' AND json_extract(part.value,'$.toolName')=o.publicToolName
      AND json_extract(part.value,'$.toolCallId')=o.toolCallId AND json_type(part.value,'$.input.args')='object'
    GROUP BY o.operationId HAVING count(*)=1
  ) SELECT o.agentId,o.publicToolName,o.status,
    coalesce(json_extract(f.result,'$.result.error.code'),json_extract(f.result,'$.issue.code'),json_extract(f.result,'$.error.code'),json_extract(f.result,'$.code')) AS code,
    coalesce(json_extract(f.result,'$.result.error.path'),json_extract(f.result,'$.issue.path'),json_extract(f.result,'$.error.path'),json_extract(f.result,'$.path')) AS path,
    taskInputs.shape,count(*) AS calls FROM operations o LEFT JOIN taskInputs USING(operationId) LEFT JOIN operationFacts f ON f.seq=(
      SELECT max(x.seq) FROM operationFacts x WHERE x.operationId=o.operationId AND x.result IS NOT NULL)
    GROUP BY 1,2,3,4,5,6`).all();
  const groups = new Map();
  for (const row of rows) {
    const leaf = typeof row.path === 'string' && row.path.match(/(?:^|\.)([a-zA-Z_]+)(?:\[\d+\])?$/)?.[1];
    const argument = typeof row.path === 'string' && row.path.match(/^\$\.args\.([a-zA-Z_]+)(?:[.\[]|$)/)?.[1];
    const field = parameterNames.has(leaf) ? leaf : argument;
    const group = {agentId:row.agentId,tool:officeTools.has(row.publicToolName)?row.publicToolName:'other',
      status:row.status,issue:row.code===null?null:toolIssues.has(row.code)?row.code:'other',
      field:parameterNames.has(field)?field:null,
      ...(row.shape !== null && {taskInputShape:JSON.parse(row.shape)})};
    const key=JSON.stringify(group);
    const current=groups.get(key)??{...group,calls:0};
    current.calls+=row.calls;
    groups.set(key,current);
  }
  return [...groups.values()];
}

// Retain only the encoding chosen for the public Office navigation input. Never export a literal ID or address.
export function readNavigationEncodings(db) {
  return db.prepare(`WITH calls AS (
    SELECT o.agentId,o.status,
      json_extract(part.value,'$.input.args.target') target,
      json_type(part.value,'$.input.args.target') targetType,
      json_extract(part.value,'$.input.args.target.id') id,
      json_extract(part.value,'$.input.args.target.entity_type') entityType,
      EXISTS (SELECT 1 FROM json_each(part.value,'$.input.refSlots') WHERE value='target') AS targetSlot,
      EXISTS (SELECT 1 FROM json_each(part.value,'$.input.refSlots') WHERE value='target.id') AS idSlot
    FROM operations o JOIN modelRequests request ON request.requestId=o.requestId JOIN json_each(request.parts) part
    WHERE o.publicToolName='office-Home-open_detail' AND json_extract(part.value,'$.toolCallId')=o.toolCallId
  ), classified AS (
    SELECT agentId,status,
      CASE WHEN targetType='text' AND targetSlot THEN 'selected-target'
        WHEN targetType='text' THEN 'unmarked-string'
        WHEN targetType='object' AND idSlot THEN 'selected-id-in-object'
        WHEN targetType='object' THEN 'literal-object' ELSE 'other' END AS encoding,
      CASE WHEN entityType IN ('task','employee','department','dm','message') THEN entityType
        WHEN entityType IS NULL THEN NULL ELSE 'other' END AS entity,
      CASE WHEN id IS NULL THEN NULL WHEN id GLOB 'office.*' THEN 'office-ref-address'
        WHEN length(id)=36 AND substr(id,9,1)='-' AND substr(id,14,1)='-' AND substr(id,19,1)='-' AND substr(id,24,1)='-' THEN 'uuid-format'
        ELSE 'other-literal' END AS idForm FROM calls)
    SELECT agentId,status,encoding,entity,idForm,count(*) AS calls FROM classified GROUP BY 1,2,3,4,5`).all();
}

export function readModelDiagnostics(db) {
  const output={observedHttpStatuses:{},validationReasons:{},settlementIssueCodes:{},attemptIssueCodes:{},transportOutcomes:{},responseAcceptance:{},toolCallComparisons:[]};
  const add=(table,key,n)=>{table[key]=(table[key]??0)+n;};
  const issue=(table,code,n)=>{if(code)add(table,boundedIssueCode(code)??'other',n);};
  for(const row of db.prepare(`SELECT json_extract(body,'$.issue.code') code,count(*) n FROM runSettlements GROUP BY 1`).all())
    issue(output.settlementIssueCodes,row.code,row.n);
  const rows=db.prepare(`SELECT json_extract(a.value,'$.httpStatus') httpStatus,json_extract(a.value,'$.issue.code') code,
    json_extract(a.value,'$.issue.validationReason') reason,json_extract(a.value,'$.transport') transport,
    json_extract(a.value,'$.acceptance') acceptance,count(*) n FROM runSettlements s,json_each(s.body,'$.attempts') a GROUP BY 1,2,3,4,5`).all();
  for(const row of rows){
    issue(output.attemptIssueCodes,row.code,row.n);
    if(isHttpStatus(row.httpStatus))add(output.observedHttpStatuses,row.httpStatus,row.n);
    if(row.code==='E_MODEL_RESPONSE_INVALID'&&isResponseValidationReason(row.reason))add(output.validationReasons,row.reason,row.n);
    if(['not-dispatched','attempted','uncertain'].includes(row.transport))add(output.transportOutcomes,row.transport,row.n);
    if(['not-applicable','not-accepted','unconfirmed','committed'].includes(row.acceptance))add(output.responseAcceptance,row.acceptance,row.n);
  }
  if (output.validationReasons.normalized_calls_mismatch) {
    const comparisons = db.prepare(`SELECT json_extract(a.value,'$.attempt.requestCorrelation') AS requestId,
      json_extract(a.value,'$.attempt.attemptOrdinal') AS attemptOrdinal, json_extract(a.value,'$.callComparison') AS details
      FROM runSettlements s,json_each(s.body,'$.attempts') a
      WHERE json_extract(a.value,'$.issue.code')='E_MODEL_RESPONSE_INVALID'
        AND json_extract(a.value,'$.issue.validationReason')='normalized_calls_mismatch'
        AND json_extract(a.value,'$.acceptance')='not-accepted' AND json_type(a.value,'$.callComparison')='object'
      ORDER BY s.rowid,CAST(a.key AS INTEGER)`).all();
    for (const {requestId, attemptOrdinal, details} of comparisons) {
      const {kind, wireCalls, sdkAssistantCalls, sdkToolResults, ordinal, declared} = JSON.parse(details);
      const count = n => Number.isSafeInteger(n) && n >= 0;
      if (!isCallDifferenceKind(kind) || ![wireCalls, sdkAssistantCalls, sdkToolResults].every(count) ||
        !count(attemptOrdinal) || typeof requestId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId)) continue;
      output.toolCallComparisons.push({requestId, attemptOrdinal, kind, wireCalls, sdkAssistantCalls, sdkToolResults,
        ...(count(ordinal) && {ordinal}), ...(typeof declared === 'boolean' && {declared})});
    }
  }
  return output;
}

/** Count only SDK usage fields explicitly present on settled response attempts. Missing counters stay unavailable. */
export function readReportedUsage(db) {
  const rows=db.prepare(`SELECT json_extract(a.value,'$.usage.inputTokens') inputTokens,
    json_extract(a.value,'$.usage.outputTokens') outputTokens,json_extract(a.value,'$.usage.totalTokens') totalTokens
    FROM runSettlements s,json_each(s.body,'$.attempts') a WHERE json_extract(a.value,'$.transport')='attempted'`).all();
  const sums={inputTokens:null,outputTokens:null,totalTokens:null},counts={inputTokens:0,outputTokens:0,totalTokens:0};
  for(const row of rows)for(const key of Object.keys(sums)){
    if(Number.isSafeInteger(row[key])&&row[key]>=0){sums[key]=(sums[key]??0)+row[key];counts[key]++;}
  }
  const reported=Math.max(...Object.values(counts));
  return {availability:!reported?'unavailable':Object.values(counts).every(n=>n===rows.length)?'complete':'partial',
    source:'provider-reported usage in durable attempt settlements',attemptsWithHttpResponse:rows.length,reportedCounterCounts:counts,...sums};
}

// A task notification is handed off only if both ledgers identify the same original grant,
// recipient and request, and the accepted model response covered that exact member.
export function readOfficeHandoffs(host, office, tenantId) {
  const originals=office.prepare(`SELECT o.employee_id employeeId,e.agent_id agentId,o.request_id requestId,o.installation_id installationId,
    o.incarnation_id incarnationId,o.grant_id grantId,o.subject_type subjectType,o.subject_id subjectId,o.home_projection_seq homeProjectionSeq,
    o.created_at createdAtMs,o.accepted_at acceptedAtMs,o.handed_off_at handedOffAtMs
    FROM outbox o JOIN employees e ON e.tenant_id=o.tenant_id AND e.employee_id=o.employee_id
    WHERE o.tenant_id=? ORDER BY o.employee_id,o.home_projection_seq,o.created_at,o.request_id`).all(tenantId);
  const match=host.prepare(`SELECT a.status, q.requestId AS coveredModelRequestId,q.finishReason
    FROM attention a JOIN agents agent ON agent.agentId=a.agentId
    LEFT JOIN requestMembers m ON m.attentionId=a.attentionId AND m.requestId=a.handoffRequestId AND m.covered=1
    LEFT JOIN modelRequests q ON q.requestId=m.requestId AND q.agentId=a.agentId AND q.status='accepted' AND a.status='HandedOff'
    WHERE agent.tenantId=? AND a.agentId=? AND a.requestId=? AND a.installationId=? AND a.incarnationId=? AND a.grantId=?`);
  return originals.map(({employeeId,agentId,requestId,subjectType,subjectId,homeProjectionSeq,createdAtMs,acceptedAtMs,handedOffAtMs,installationId,incarnationId,grantId})=>{
    const saved=match.get(tenantId,agentId,requestId,installationId,incarnationId,grantId);
    return {employeeId,agentId,requestId,subjectType,subjectId,homeProjectionSeq,createdAtMs,acceptedAtMs,handedOffAtMs,
      hostStatus:saved?.status??null,coveredModelRequestId:saved?.coveredModelRequestId??null,finishReason:saved?.finishReason??null};
  });
}

/** Aggregate only execution identity/status from this run's newly created data space. Never read model/tool payloads. */
export function readJournal(space,businessCutoffMs,officeTenantId) {
  const db=new DatabaseSync(join(space,'host.sqlite'),{readOnly:true});
  try {
    const count=sql=>db.prepare(sql).get().n;
    const grouped=(sql)=>Object.fromEntries(db.prepare(sql).all().map(row=>[row.label,row.n]));
    let atBusinessCompletion;
    if(Number.isSafeInteger(businessCutoffMs)){
      const bounds=db.prepare('SELECT count(*) AS modelSendAuthorizations,coalesce(sum(inputBytes),0) AS encodedInputBytes FROM modelAttempts WHERE armedAtMs<=?').get(businessCutoffMs);
      const deliveryWindow=db.prepare(`SELECT json_extract(a.value,'$.transport') outcome,count(*) n FROM runSettlements s,json_each(s.body,'$.attempts') a
        JOIN modelAttempts t ON t.requestId=json_extract(a.value,'$.attempt.requestCorrelation') AND t.attemptOrdinal=json_extract(a.value,'$.attempt.attemptOrdinal')
        WHERE t.armedAtMs<=? GROUP BY 1`).all(businessCutoffMs);
      atBusinessCompletion={...bounds,confirmedHttpResponses:deliveryWindow.find(r=>r.outcome==='attempted')?.n??0,
        uncertainTransportAttempts:deliveryWindow.find(r=>r.outcome==='uncertain')?.n??0};
    }
    const activity=db.prepare(`SELECT a.agentId,
      a.paused,a.controlRevision,
      (SELECT count(*) FROM modelAttempts t JOIN modelRequests q ON q.requestId=t.requestId WHERE q.agentId=a.agentId) AS armedAttempts,
      (SELECT count(*) FROM modelRequests q WHERE q.agentId=a.agentId AND q.status='accepted' AND q.purpose='business') AS acceptedRequests,
      (SELECT count(*) FROM attention n JOIN requestMembers m ON m.attentionId=n.attentionId AND m.requestId=n.handoffRequestId
         JOIN modelRequests q ON q.requestId=m.requestId WHERE n.agentId=a.agentId AND n.status='HandedOff' AND m.covered=1 AND q.status='accepted') AS exactHandoffs,
      (SELECT count(*) FROM operations o WHERE o.agentId=a.agentId) AS operations
      FROM agents a ORDER BY a.agentId`).all();
    let officeHandoffs;
    if (officeTenantId) {
      const office=new DatabaseSync(join(space,'office.sqlite'),{readOnly:true});
      try {officeHandoffs=readOfficeHandoffs(db,office,officeTenantId);} finally {office.close();}
    }
    return {activity,atBusinessCompletion,...(officeHandoffs && {officeHandoffs}),hostEpoch:count('SELECT max(hostEpoch) AS n FROM hostRuns'),attempts:count('SELECT count(*) AS n FROM modelAttempts'),
      encodedInputBytes:count('SELECT coalesce(sum(inputBytes),0) AS n FROM modelAttempts'),
      tokenUsage:readReportedUsage(db),
      requestStates:grouped('SELECT status AS label,count(*) AS n FROM modelRequests GROUP BY status'),
      operationStates:grouped('SELECT status AS label,count(*) AS n FROM operations GROUP BY status'),
      toolOutcomes:readToolOutcomes(db),
      navigationEncodings:readNavigationEncodings(db),
      fullToolDeliveries:count('SELECT count(*) AS n FROM toolDeliveries'),
      publications:count('SELECT count(*) AS n FROM interactionUnits'),
      settlements:grouped("SELECT json_extract(body,'$.kind') AS label,count(*) AS n FROM runSettlements GROUP BY label"),
      ...readModelDiagnostics(db),
      missingToolDeliveries:count('SELECT count(*) AS n FROM operations o LEFT JOIN toolDeliveries d ON d.operationId=o.operationId WHERE d.operationId IS NULL'),
      publishedWithMissingDelivery:count(`SELECT count(*) AS n FROM operations o JOIN interactionUnits u ON o.requestId=u.requestId
        LEFT JOIN toolDeliveries d ON d.operationId=o.operationId WHERE d.operationId IS NULL`),
      acceptedBusinessWithoutPublication:count(`SELECT count(*) AS n FROM modelRequests q LEFT JOIN interactionUnits u ON u.requestId=q.requestId
        WHERE q.status='accepted' AND q.purpose='business' AND u.requestId IS NULL`),
      reliableColdReactivations:count(`SELECT count(*) AS n FROM releaseProofs p JOIN resourceRuns old ON old.resourceRunId=p.resourceRunId
        WHERE p.reason='close_released' AND p.acknowledged=1 AND old.installationId='office' AND EXISTS
        (SELECT 1 FROM resourceRuns fresh WHERE fresh.agentId=old.agentId AND fresh.incarnationId=old.incarnationId AND
          fresh.runtimeInstanceId<>old.runtimeInstanceId AND fresh.createdAtMs>=p.releasedAtMs)`)};
  } finally {db.close();}
}

/** Called with the original Host stopped. Restrict proof to the observed original agents, epoch and time before shutdown. */
export function readColdReleases(space,{agentIds,hostEpoch,observedAtMs}) {
  const db=new DatabaseSync(join(space,'host.sqlite'),{readOnly:true});
  try {
    const query=db.prepare(`SELECT r.resourceRunId,r.agentId,r.incarnationId,r.runtimeInstanceId,p.releasedAtMs
      FROM releaseProofs p JOIN resourceRuns r ON r.resourceRunId=p.resourceRunId
      WHERE r.agentId=? AND r.hostEpoch=? AND r.installationId='office' AND r.runtimeInstanceId IS NOT NULL
      AND json_extract(r.lastCloseReport,'$.resourcesReleased')=1 AND p.reason='close_released' AND p.acknowledged=1
      AND p.releasedAtMs<=? ORDER BY p.releasedAtMs DESC LIMIT 1`);
    return agentIds.map(agentId=>query.get(agentId,hostEpoch,observedAtMs)).filter(Boolean);
  } finally {db.close();}
}
