import { randomUUID } from 'node:crypto';
import type { EntityRef, ExternalEffects } from '../contracts.js';
import { employeePrincipal, HUMAN, iso, type EmployeeRow, type OfficeDb, requireOffice, text } from './database.js';
import { checkedLinks, getTask, isTerminal, reviewerPrincipal, visibleLinks, type TaskRow } from './read-model.js';
import { notifyTaskParty, observation, requireObservation, touchTaskParties, unresolvedChildren, type TaskObservation } from './tasks.js';

type Duty = 'report' | 'confirm';
type Phase = 'cancel_request' | 'assignee_report' | 'reviewer_confirmation' | 'grant' | 'revoke';
export type CleanupActor = { kind: 'human_owner' } | { kind: 'agent'; employeeId: string };
export type HumanCleanupAction = 'cancel' | 'cancel_root_unavailable_reviewer' | 'cancel_child_cleanup' | 'assignee_report' | 'reviewer_confirmation';
export interface CancellationInput {
  operationKey: string;
  reason: string;
  externalEffects: ExternalEffects;
  partialResult?: string;
  links?: readonly EntityRef[];
  reportEntryId?: string;
  verificationRecordId?: string;
}

interface CleanupEntry {
  entry_id: string;
  phase: Phase;
  actor: string;
  actor_role: string;
  external_effects: ExternalEffects | null;
  partial_result: string | null;
  links: string;
  reason: string;
  grant_id: string | null;
  report_entry_id: string | null;
  verification_id: string | null;
  operation_key: string;
  revision: number;
  created_at: number;
}

interface Grant {
  grant_id: string;
  duty: Duty;
  substitute: string;
  original: string;
  reason: string;
  incapacity_evidence: string;
  created_revision: number;
  created_at: number;
  revoked_at: number | null;
  revoked_reason: string | null;
}

interface Verification {
  verification_id: string;
  observed_revision: number;
  external_effects: ExternalEffects;
  conclusion: string;
  evidence: string;
  created_at: number;
}

type EffectiveActor = { principal: string; grantId: string | null; minRevision: number };
const actorRef = (principal: string): CleanupActor => principal === HUMAN ? { kind: 'human_owner' } :
  { kind: 'agent', employeeId: principal.slice('employee:'.length) };

function activePrincipal(db: OfficeDb, task: TaskRow, principal: string): boolean {
  if (principal === HUMAN) return true;
  const { employeeId } = actorRef(principal) as Extract<CleanupActor, { kind: 'agent' }>;
  return db.employee(task.tenant_id, employeeId, false).active === 1 && Boolean(db.installation(task.tenant_id, employeeId));
}

function originalActor(task: TaskRow, duty: Duty): string {
  return duty === 'report' ? employeePrincipal(task.assignee_id) : reviewerPrincipal(task);
}

function activeGrant(db: OfficeDb, task: TaskRow, duty: Duty): Grant | undefined {
  return db.get<Grant>('SELECT * FROM cleanup_grants WHERE tenant_id = ? AND task_id = ? AND duty = ? AND revoked_at IS NULL',
    task.tenant_id, task.task_id, duty);
}

function effectiveActor(db: OfficeDb, task: TaskRow, duty: Duty): EffectiveActor | null {
  const grant = activeGrant(db, task, duty);
  const principal = grant?.substitute ?? originalActor(task, duty);
  if (!activePrincipal(db, task, principal)) return null;
  const lastChange = db.get<{ revision: number | null }>(`SELECT MAX(revision) AS revision FROM cancellation_entries
    WHERE tenant_id = ? AND task_id = ? AND phase IN ('grant', 'revoke') AND actor_role = ?`,
  task.tenant_id, task.task_id, duty);
  if (!grant && lastChange?.revision != null) return null;
  return { principal, grantId: grant?.grant_id ?? null, minRevision: lastChange?.revision ?? 0 };
}

function ownSettled(db: OfficeDb, task: TaskRow): boolean {
  return Boolean(db.get(`SELECT 1 FROM cancellation_entries WHERE tenant_id = ? AND task_id = ?
    AND phase = 'reviewer_confirmation' AND external_effects IN ('none', 'settled')`, task.tenant_id, task.task_id));
}

function currentReport(db: OfficeDb, task: TaskRow, reporter: EffectiveActor | null): CleanupEntry | undefined {
  if (!reporter) return undefined;
  return db.get<CleanupEntry>(`SELECT * FROM cancellation_entries WHERE tenant_id = ? AND task_id = ?
    AND phase = 'assignee_report' AND actor = ? AND grant_id IS ? AND revision >= ?
    ORDER BY revision DESC, phase_order DESC LIMIT 1`,
  task.tenant_id, task.task_id, reporter.principal, reporter.grantId, reporter.minRevision);
}

function notify(db: OfficeDb, task: TaskRow, actor: EffectiveActor | null): void {
  if (actor === null || actor.principal === HUMAN) return;
  notifyTaskParty(db, task, actor.principal.slice('employee:'.length));
}

function touch(db: OfficeDb, task: TaskRow): void {
  const employees = (['report', 'confirm'] as const).flatMap(role => {
    const actor = effectiveActor(db, task, role);
    return actor && actor.principal !== HUMAN ? [actor.principal.slice('employee:'.length)] : [];
  });
  touchTaskParties(db, task, employees);
}

function changeRevision(db: OfficeDb, task: TaskRow): TaskRow {
  db.run('UPDATE tasks SET revision = revision + 1, updated_at = ? WHERE tenant_id = ? AND task_id = ?',
    db.now(), task.tenant_id, task.task_id);
  return getTask(db, task.tenant_id, task.task_id);
}

function append(db: OfficeDb, task: TaskRow, phase: Phase, principal: string, role: string,
  input: Pick<CancellationInput, 'reason' | 'operationKey' | 'partialResult' | 'verificationRecordId'> & { externalEffects?: ExternalEffects },
  links: readonly EntityRef[], actor: EffectiveActor | null = null, reportId: string | null = null, order = 0): void {
  db.run(`INSERT INTO cancellation_entries (tenant_id, task_id, revision, phase_order, entry_id, phase, actor, actor_role, reason,
    external_effects, partial_result, links, grant_id, report_entry_id, verification_id, operation_key, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  task.tenant_id, task.task_id, task.revision, order, randomUUID(), phase, principal, role, input.reason, input.externalEffects ?? null,
  input.partialResult ?? null, JSON.stringify(links), actor?.grantId ?? null, reportId, input.verificationRecordId ?? null,
  input.operationKey, db.now());
}

function settle(db: OfficeDb, task: TaskRow, alreadyAdvanced: boolean): TaskRow {
  if (task.cleanup_status !== 'cleanup_pending' || !ownSettled(db, task) || unresolvedChildren(db, task)) return task;
  db.run(`UPDATE tasks SET cleanup_status = 'settled', revision = revision + ?, updated_at = ?
    WHERE tenant_id = ? AND task_id = ?`, alreadyAdvanced ? 0 : 1, db.now(), task.tenant_id, task.task_id);
  const next = getTask(db, task.tenant_id, task.task_id);
  touch(db, next);
  if (next.parent_id) settle(db, getTask(db, next.tenant_id, next.parent_id), false);
  else if (next.origin_message_id) notifyTaskParty(db, next, next.reviewer_id);
  return next;
}

function childOfCancelledRoot(db: OfficeDb, task: TaskRow): boolean {
  return task.parent_id !== null && getTask(db, task.tenant_id, task.parent_id).status === 'cancelled';
}

function verification(db: OfficeDb, task: TaskRow, report: CleanupEntry, effect: ExternalEffects, id?: string): Verification | undefined {
  const row = id ? db.get<Verification>(`SELECT * FROM human_verifications WHERE tenant_id = ? AND task_id = ? AND verification_id = ?`,
    task.tenant_id, task.task_id, id) : db.get<Verification>(`SELECT * FROM human_verifications WHERE tenant_id = ? AND task_id = ?
      AND observed_revision >= ? AND external_effects = ? ORDER BY observed_revision DESC LIMIT 1`,
  task.tenant_id, task.task_id, report.revision, effect);
  if (row && row.observed_revision >= report.revision && row.external_effects === effect) return row;
  return undefined;
}

export function cancellationAction(db: OfficeDb, task: TaskRow, principal: string): HumanCleanupAction | undefined {
  const reporter = effectiveActor(db, task, 'report');
  const confirmer = effectiveActor(db, task, 'confirm');
  if (!isTerminal(task)) {
    if (childOfCancelledRoot(db, task)) {
      if (principal === reporter?.principal || principal === confirmer?.principal) return 'cancel_child_cleanup';
      return undefined;
    }
    if (principal === originalActor(task, 'confirm') && activePrincipal(db, task, principal)) return 'cancel';
    if (principal === HUMAN && task.parent_id === null && !activePrincipal(db, task, originalActor(task, 'confirm'))) {
      return 'cancel_root_unavailable_reviewer';
    }
    return undefined;
  }
  if (task.cleanup_status !== 'cleanup_pending' || ownSettled(db, task)) return undefined;
  if (principal === reporter?.principal) return 'assignee_report';
  const report = currentReport(db, task, reporter);
  if (principal === confirmer?.principal && report && report.actor !== principal) return 'reviewer_confirmation';
  return undefined;
}

function initialCancellation(db: OfficeDb, current: TaskRow, principal: string, role: string, input: CancellationInput,
  links: EntityRef[], reportNow: boolean): TaskRow {
  db.run(`UPDATE tasks SET status = 'cancelled', cleanup_status = 'cleanup_pending', revision = revision + 1, updated_at = ?
    WHERE tenant_id = ? AND task_id = ?`, db.now(), current.tenant_id, current.task_id);
  const task = getTask(db, current.tenant_id, current.task_id);
  const reporter = effectiveActor(db, task, 'report');
  const confirmer = effectiveActor(db, task, 'confirm');
  append(db, task, 'cancel_request', principal, role, input, links);
  if (reportNow) append(db, task, 'assignee_report', principal, 'report', input, links, reporter, null, 1);
  touch(db, task);
  notify(db, task, reportNow ? confirmer : reporter);
  for (const child of db.all<TaskRow>(`SELECT * FROM tasks WHERE tenant_id = ? AND parent_id = ?
    AND status <> 'accepted' AND (status <> 'cancelled' OR cleanup_status <> 'settled')`, task.tenant_id, task.task_id)) {
    const childReport = effectiveActor(db, child, 'report');
    const hasReport = currentReport(db, child, childReport);
    touch(db, child);
    notify(db, child, hasReport ? effectiveActor(db, child, 'confirm') : childReport);
  }
  return task;
}

export function cancelTask(db: OfficeDb, task: TaskRow, principal: string, observed: TaskObservation, input: CancellationInput,
  actor?: EmployeeRow, requestedAction?: HumanCleanupAction): TaskObservation {
  requireOffice(principal === HUMAN || actor && principal === employeePrincipal(actor.employee_id), 'FORBIDDEN', 'Invalid cleanup actor.');
  text(input.reason, 'cleanup reason', 8192);
  if (input.partialResult !== undefined) text(input.partialResult, 'partial result', 16384, true);
  requireOffice(input.externalEffects === 'none' || input.externalEffects === 'settled' || input.externalEffects === 'unknown',
    'INVALID_INPUT', 'State whether external effects are none, settled, or unknown.');
  const reporter = effectiveActor(db, task, 'report');
  const confirmer = effectiveActor(db, task, 'confirm');
  requireOffice(principal === HUMAN || principal === reporter?.principal || principal === confirmer?.principal,
    'FORBIDDEN', 'The employee holds no current cleanup responsibility here.');
  const links = checkedLinks(db, task.tenant_id, principal, input.links);
  return db.operation(task.tenant_id, principal, input.operationKey, { kind: 'cancel_task', observed, input, requestedAction }, () => {
    requireObservation(task, observed);
    const action = cancellationAction(db, task, principal);
    requireOffice(action && (requestedAction === undefined || requestedAction === action), 'CLEANUP_ACTION_UNAVAILABLE',
      'This cleanup action is unavailable to the current actor.');
    if (action === 'cancel' || action === 'cancel_root_unavailable_reviewer' || action === 'cancel_child_cleanup') {
      return observation(initialCancellation(db, task, principal, actor ? 'employee' : HUMAN, input, links,
        action === 'cancel_child_cleanup' && reporter?.principal === principal));
    }
    const report = currentReport(db, task, reporter);
    if (action === 'assignee_report') {
      if (report?.external_effects === input.externalEffects && report.reason === input.reason &&
        report.partial_result === (input.partialResult ?? null) && report.links === JSON.stringify(links)) return observation(task);
      const next = changeRevision(db, task);
      append(db, next, 'assignee_report', principal, 'report', input, links, reporter);
      touch(db, next);
      notify(db, next, confirmer);
      return observation(next);
    }
    requireOffice(report && report.actor !== principal && (input.reportEntryId === undefined || input.reportEntryId === report.entry_id),
      'CLEANUP_REPORT_REQUIRED', 'Confirm the current report from a different actor.');
    const proof = verification(db, task, report, input.externalEffects, input.verificationRecordId);
    if (input.externalEffects !== 'unknown') {
      requireOffice(proof && (report.external_effects === 'unknown' || report.external_effects === input.externalEffects),
        'CLEANUP_EVIDENCE_REQUIRED', 'Record a trusted verification of these external effects before confirming them.');
    }
    const next = changeRevision(db, task);
    append(db, next, 'reviewer_confirmation', principal, 'confirm',
      { ...input, ...(proof ? { verificationRecordId: proof.verification_id } : {}) }, links, confirmer, report.entry_id);
    touch(db, next);
    return observation(settle(db, next, true));
  });
}

export interface GrantCleanupInput {
  operationKey: string;
  expectedTaskRevision: number;
  role: Duty;
  substituteActor: CleanupActor;
  reason: string;
  incapacityEvidence: string;
}

function requireExpected(task: TaskRow, expected: number): void {
  requireOffice(task.revision === expected, 'REVISION_CONFLICT', 'Inspect the current task and try again.');
}

export function grantCleanup(db: OfficeDb, task: TaskRow, input: GrantCleanupInput): TaskObservation {
  requireOffice(input.role === 'report' || input.role === 'confirm', 'INVALID_INPUT', 'Select a cleanup responsibility.');
  text(input.incapacityEvidence, 'incapacity evidence', 8192);
  text(input.reason, 'grant reason', 8192);
  requireOffice(input.substituteActor.kind === 'human_owner' || input.substituteActor.kind === 'agent',
    'INVALID_INPUT', 'Select a current employee or the trusted Owner.');
  const substitute = input.substituteActor.kind === 'human_owner' ? HUMAN : employeePrincipal(input.substituteActor.employeeId);
  return db.operation(task.tenant_id, HUMAN, input.operationKey, { kind: 'grant_cleanup', taskId: task.task_id, ...input }, () => {
    requireExpected(task, input.expectedTaskRevision);
    requireOffice(!ownSettled(db, task) && (task.cleanup_status === 'cleanup_pending' ||
      !isTerminal(task) && childOfCancelledRoot(db, task)), 'CLEANUP_ACTION_UNAVAILABLE', 'The task has no assignable cleanup responsibility.');
    const restoredOriginal = substitute === originalActor(task, input.role) && db.get(`SELECT 1 FROM cleanup_grants
      WHERE tenant_id = ? AND task_id = ? AND duty = ? AND revoked_at IS NOT NULL`, task.tenant_id, task.task_id, input.role);
    requireOffice(activePrincipal(db, task, substitute) && (substitute !== originalActor(task, input.role) || restoredOriginal) &&
      substitute !== effectiveActor(db, task, input.role === 'report' ? 'confirm' : 'report')?.principal,
    'CLEANUP_SEPARATION', 'Choose an authorized substitute distinct from the other cleanup actor.');
    requireOffice(!activeGrant(db, task, input.role), 'CLEANUP_GRANT_EXISTS', 'Revoke the existing substitute before selecting another.');
    const next = changeRevision(db, task);
    const grantId = randomUUID();
    db.run(`INSERT INTO cleanup_grants (tenant_id, task_id, grant_id, duty, substitute, original, reason, incapacity_evidence,
      created_revision, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, next.tenant_id, next.task_id, grantId,
    input.role, substitute, originalActor(task, input.role), input.reason, input.incapacityEvidence, next.revision, db.now());
    append(db, next, 'grant', HUMAN, input.role, input, [],
      effectiveActor(db, next, input.role));
    touch(db, next);
    const report = currentReport(db, next, effectiveActor(db, next, 'report'));
    if (input.role === 'report' || report) notify(db, next, effectiveActor(db, next, input.role));
    return observation(next);
  });
}

export function revokeCleanup(db: OfficeDb, task: TaskRow, grantId: string,
  input: { expectedTaskRevision: number; operationKey: string; reason: string }): TaskObservation {
  text(input.reason, 'revocation reason', 8192);
  return db.operation(task.tenant_id, HUMAN, input.operationKey, { kind: 'revoke_cleanup', taskId: task.task_id, grantId, ...input }, () => {
    requireExpected(task, input.expectedTaskRevision);
    requireOffice(!ownSettled(db, task), 'CLEANUP_ACTION_UNAVAILABLE', 'The cleanup responsibility has already been confirmed.');
    const grant = db.get<Grant>('SELECT * FROM cleanup_grants WHERE tenant_id = ? AND task_id = ? AND grant_id = ? AND revoked_at IS NULL',
      task.tenant_id, task.task_id, grantId);
    requireOffice(grant, 'NOT_FOUND', 'The specified cleanup authorization is unavailable.');
    const next = changeRevision(db, task);
    db.run('UPDATE cleanup_grants SET revoked_at = ?, revoked_reason = ? WHERE tenant_id = ? AND task_id = ? AND grant_id = ?',
      db.now(), input.reason, task.tenant_id, task.task_id, grantId);
    append(db, next, 'revoke', HUMAN, grant.duty, input, [],
      { principal: grant.substitute, grantId, minRevision: grant.created_revision });
    touch(db, next);
    if (grant.substitute !== HUMAN) db.bumpHome(task.tenant_id, [grant.substitute.slice('employee:'.length)]);
    const report = currentReport(db, next, effectiveActor(db, next, 'report'));
    if (grant.duty === 'report' || report) notify(db, next, effectiveActor(db, next, grant.duty));
    return observation(next);
  });
}

export interface HumanVerificationInput {
  expectedTaskRevision: number;
  operationKey: string;
  externalEffects: ExternalEffects;
  conclusion: string;
  evidenceRefs?: readonly string[];
}

export function recordVerification(db: OfficeDb, task: TaskRow, input: HumanVerificationInput): TaskObservation {
  text(input.conclusion, 'verification conclusion', 8192);
  requireOffice(['none', 'settled', 'unknown'].includes(input.externalEffects), 'INVALID_INPUT', 'Select the verified external effect.');
  const evidence = input.evidenceRefs ?? [];
  requireOffice(Array.isArray(evidence) && evidence.length <= 32, 'INVALID_INPUT', 'Too many verification evidence references.');
  for (const reference of evidence) text(reference, 'verification evidence', 1024);
  return db.operation(task.tenant_id, HUMAN, input.operationKey, { kind: 'human_verification', taskId: task.task_id, ...input }, () => {
    requireExpected(task, input.expectedTaskRevision);
    requireOffice(task.cleanup_status === 'cleanup_pending' && !ownSettled(db, task),
      'CLEANUP_ACTION_UNAVAILABLE', 'The task has no unresolved own cleanup.');
    const next = changeRevision(db, task);
    db.run(`INSERT INTO human_verifications (tenant_id, task_id, verification_id, observed_revision, external_effects,
      conclusion, evidence, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, task.tenant_id, task.task_id, randomUUID(), task.revision,
    input.externalEffects, input.conclusion, JSON.stringify(evidence), db.now());
    touch(db, next);
    const report = currentReport(db, next, effectiveActor(db, next, 'report'));
    if (report && input.externalEffects !== 'unknown') notify(db, next, effectiveActor(db, next, 'confirm'));
    return observation(next);
  });
}

export function cancellationDetail(db: OfficeDb, task: TaskRow, viewer: string) {
  if (task.cleanup_status === null && !childOfCancelledRoot(db, task)) return null;
  const reporter = effectiveActor(db, task, 'report');
  const confirmer = effectiveActor(db, task, 'confirm');
  const settled = ownSettled(db, task);
  const entries = db.all<CleanupEntry>(`SELECT * FROM cancellation_entries WHERE tenant_id = ? AND task_id = ?
    ORDER BY revision, phase_order`, task.tenant_id, task.task_id);
  const initial = entries.find(entry => entry.phase === 'cancel_request');
  const grants = db.all<Grant>('SELECT * FROM cleanup_grants WHERE tenant_id = ? AND task_id = ? AND revoked_at IS NULL',
    task.tenant_id, task.task_id);
  const verifications = db.all<Verification>(`SELECT * FROM human_verifications WHERE tenant_id = ? AND task_id = ?
    ORDER BY observed_revision`, task.tenant_id, task.task_id);
  const action = cancellationAction(db, task, HUMAN);
  const grantable = !settled && (task.cleanup_status === 'cleanup_pending' || !isTerminal(task) && childOfCancelledRoot(db, task));
  return {
    cancelledBy: initial ? actorRef(initial.actor) : null,
    reason: initial?.reason ?? null,
    ownCleanupConfirmed: settled,
    waitingOnChildren: unresolvedChildren(db, task),
    effectiveReportActor: reporter ? actorRef(reporter.principal) : null,
    effectiveConfirmActor: confirmer ? actorRef(confirmer.principal) : null,
    currentReportEntryId: currentReport(db, task, reporter)?.entry_id ?? null,
    activeGrants: grants.map(grant => ({ grantId: grant.grant_id, role: grant.duty,
      taskId: task.task_id, grantedBy: { kind: 'human_owner' as const }, active: true,
      substituteActor: actorRef(grant.substitute), originalActor: actorRef(grant.original),
      reason: grant.reason, incapacityEvidence: viewer === HUMAN ? grant.incapacity_evidence : null,
      createdAt: iso(grant.created_at), grantedAtRevision: grant.created_revision })),
    humanVerifications: verifications.map(row => ({ verificationRecordId: row.verification_id, taskId: task.task_id,
      recordedBy: { kind: 'human_owner' as const }, externalEffects: row.external_effects,
      conclusion: viewer === HUMAN ? row.conclusion : null, evidenceRefs: viewer === HUMAN ? JSON.parse(row.evidence) as string[] : [],
      observedTaskRevision: row.observed_revision, createdAt: iso(row.created_at) })),
    entries: entries.map(entry => ({ entryId: entry.entry_id, phase: entry.phase, actor: actorRef(entry.actor), actorRole: entry.actor_role,
      grantId: entry.grant_id, reason: entry.reason, externalEffects: entry.external_effects, partialResult: entry.partial_result,
      links: visibleLinks(db, task.tenant_id, viewer, entry.links), boundReportEntryId: entry.report_entry_id,
      verificationRecordId: entry.verification_id, operationKey: viewer === HUMAN || viewer === entry.actor ? entry.operation_key : null,
      taskRevision: entry.revision, createdAt: iso(entry.created_at) })),
    humanActionEligibility: { canGrantReport: grantable && !activeGrant(db, task, 'report'),
      canGrantConfirm: grantable && !activeGrant(db, task, 'confirm'), canRecordVerification: !settled && task.cleanup_status === 'cleanup_pending',
      canCancelRootUnavailableReviewer: action === 'cancel_root_unavailable_reviewer',
      canSubmitCleanupAction: action && action !== 'cancel' && action !== 'cancel_root_unavailable_reviewer' ? [action] : [] },
  };
}
