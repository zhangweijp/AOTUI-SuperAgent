import { randomBytes, randomUUID } from 'node:crypto';
import type { AppReleaseProof, OfficeAttention, OfficeAttentionCursor, OfficeServiceOptions, OfficeWorkerBinding } from '../contracts.js';
import { digest, type EmployeeRow, type OfficeDb, requireOffice, STAFFING_HOLD_PRINCIPAL, text } from './database.js';

const LEASE_MS = 15_000;

interface LaunchRow {
  binding_id: string;
  tenant_id: string;
  employee_id: string;
  installation_id: string;
  incarnation_id: string;
  grant_id: string;
  runtime_instance_id: string | null;
  space_id: string;
  host_epoch: number;
  launch_id: string;
  released_at: number | null;
}

interface RegistrationRow {
  registration_id: string;
  binding_id: string;
  state: 'opening' | 'ready' | 'invalid' | 'released_verified';
  lease_expires_at: number;
  last_published_seq: number;
  last_attempt_no: number;
  last_attempt_seq: number;
  source_epoch: number | null;
  published_my_role_revision: number | null;
  healthy: 0 | 1;
}

export function requireCurrentInstallationBinding(db: OfficeDb, spaceId: string, binding: OfficeWorkerBinding): EmployeeRow {
  const { tenantId, employeeId, agentId, installationId, incarnationId, grantId } = binding;
  const employee = db.employee(tenantId, employeeId);
  const installation = db.installation(tenantId, employeeId);
  requireOffice(employee.space_id === spaceId && employee.agent_id === agentId && installation &&
    installation.installation_id === installationId && installation.incarnation_id === incarnationId &&
    installation.grant_id === grantId, 'INSTALLATION_UNAVAILABLE', 'The Office installation binding is not current.');
  return employee;
}

export function prepareWorker(db: OfficeDb, options: OfficeServiceOptions, binding: OfficeWorkerBinding):
  { bindingId: string; credential: string } {
  requireCurrentInstallationBinding(db, options.spaceId, binding);
  const { tenantId, employeeId, installationId, incarnationId, grantId } = binding;
  if (binding.bindingId !== undefined) text(binding.bindingId, 'Worker binding');
  const requestedId = binding.bindingId;
  const existing = requestedId !== undefined
    ? db.get<LaunchRow>('SELECT * FROM worker_launches WHERE binding_id = ?', requestedId)
    : undefined;
  if (existing) {
    const sameIdentity =
      existing.tenant_id === tenantId &&
      existing.employee_id === employeeId &&
      existing.installation_id === installationId &&
      existing.incarnation_id === incarnationId &&
      existing.grant_id === grantId &&
      existing.space_id === options.spaceId &&
      existing.launch_id === options.launchId &&
      existing.host_epoch === options.hostEpoch;
    requireOffice(sameIdentity, 'WORKER_BINDING_CONFLICT', 'The Office launch binding conflicts with an existing record.');
    requireOffice(
      existing.released_at === null && existing.runtime_instance_id === null,
      existing.released_at === null ? 'RELEASE_UNVERIFIED' : 'WORKER_BINDING_CONFLICT',
      existing.released_at === null
        ? 'An earlier Office Worker has no confirmed release.'
        : 'The Office launch binding has already been released.',
    );
    const credential = randomBytes(32).toString('base64url');
    db.run('UPDATE worker_launches SET credential_digest = ? WHERE binding_id = ?', digest(credential), existing.binding_id);
    return { bindingId: existing.binding_id, credential };
  }
  requireOffice(!db.get('SELECT 1 FROM worker_launches WHERE tenant_id = ? AND employee_id = ? AND released_at IS NULL',
    tenantId, employeeId), 'RELEASE_UNVERIFIED', 'An earlier Office Worker has no confirmed release.');
  const bindingId = requestedId ?? randomUUID();
  const credential = randomBytes(32).toString('base64url');
  db.run(`INSERT INTO worker_launches (binding_id, tenant_id, employee_id, installation_id, incarnation_id, grant_id,
    space_id, launch_id, host_epoch, credential_digest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  bindingId, tenantId, employeeId, installationId, incarnationId, grantId, options.spaceId, options.launchId, options.hostEpoch, digest(credential));
  return { bindingId, credential };
}

export function reconcileUnstartedWorker(db: OfficeDb, options: OfficeServiceOptions, bindingId: string): { unstarted: boolean } {
  text(bindingId, 'Worker binding');
  const row = db.get<LaunchRow>('SELECT * FROM worker_launches WHERE binding_id = ?', bindingId);
  if (!row) return { unstarted: true };
  if (row.space_id !== options.spaceId || row.launch_id !== options.launchId || row.host_epoch !== options.hostEpoch) {
    return { unstarted: false };
  }
  if (row.runtime_instance_id !== null) return { unstarted: false };
  if (row.released_at === null) {
    db.run('UPDATE worker_launches SET released_at = ? WHERE binding_id = ? AND runtime_instance_id IS NULL AND released_at IS NULL',
      db.now(), bindingId);
  }
  return { unstarted: true };
}

export function bindWorkerInstance(db: OfficeDb, options: OfficeServiceOptions, bindingId: string, runtimeInstanceId: string): void {
  text(bindingId, 'Worker binding');
  text(runtimeInstanceId, 'Runtime instance');
  const row = db.get<LaunchRow>(`SELECT * FROM worker_launches WHERE binding_id = ? AND space_id = ? AND launch_id = ?
    AND host_epoch = ? AND released_at IS NULL`, bindingId, options.spaceId, options.launchId, options.hostEpoch);
  requireOffice(row && (row.runtime_instance_id === null || row.runtime_instance_id === runtimeInstanceId),
    'WORKER_BINDING_CONFLICT', 'The Office launch binding cannot adopt this Runtime instance.');
  if (row.runtime_instance_id === null) {
    requireOffice(!db.get('SELECT 1 FROM worker_launches WHERE space_id = ? AND host_epoch = ? AND runtime_instance_id = ?',
      options.spaceId, options.hostEpoch, runtimeInstanceId), 'WORKER_BINDING_CONFLICT', 'The Runtime instance is already bound.');
    db.run('UPDATE worker_launches SET runtime_instance_id = ? WHERE binding_id = ?', runtimeInstanceId, bindingId);
  }
}

export function discardUnstartedWorker(db: OfficeDb, options: OfficeServiceOptions, bindingId: string): void {
  // The trusted caller invokes this only when Runtime open was never initiated.
  const changed = db.run(`UPDATE worker_launches SET released_at = ? WHERE binding_id = ? AND space_id = ? AND launch_id = ?
    AND host_epoch = ? AND runtime_instance_id IS NULL AND released_at IS NULL`,
  db.now(), bindingId, options.spaceId, options.launchId, options.hostEpoch);
  requireOffice(changed.changes === 1, 'WORKER_BINDING_CONFLICT', 'The launch is no longer an unstarted Office Worker.');
}

export function recordRelease(db: OfficeDb, options: OfficeServiceOptions, proof: AppReleaseProof): string[] {
  requireOffice(Number.isSafeInteger(proof.releasedAtMs) && proof.releasedAtMs > 0 &&
    Number.isSafeInteger(proof.hostEpoch) && proof.hostEpoch > 0, 'INVALID_RELEASE_PROOF', 'The release proof is incomplete.');
  requireOffice(proof.reason === 'close_released' ? proof.hostEpoch === options.hostEpoch && Boolean(proof.runtimeInstanceId) :
    proof.reason === 'predecessor_host_exited' && proof.hostEpoch < options.hostEpoch,
  'INVALID_RELEASE_PROOF', 'The release proof does not cover that Host epoch.');
  const launches = db.all<LaunchRow>(`SELECT launch.* FROM worker_launches launch JOIN employees employee
    ON employee.tenant_id = launch.tenant_id AND employee.employee_id = launch.employee_id
    WHERE launch.space_id = ? AND launch.host_epoch = ? AND launch.installation_id = ? AND launch.incarnation_id = ?
    AND employee.agent_id = ? AND (? IS NULL OR launch.runtime_instance_id = ?)
    AND (? = 'predecessor_host_exited' OR launch.launch_id = ?)`, options.spaceId, proof.hostEpoch, proof.installationId,
  proof.incarnationId, proof.agentId, proof.runtimeInstanceId ?? null, proof.runtimeInstanceId ?? null, proof.reason, options.launchId);
  if (proof.reason === 'close_released') {
    requireOffice(launches.length > 0, 'WORKER_BINDING_UNVERIFIED', 'No trusted launch record matches that release proof.');
  }
  for (const launch of launches) {
    if (launch.released_at !== null) continue;
    db.run('UPDATE worker_launches SET released_at = ? WHERE binding_id = ?', proof.releasedAtMs, launch.binding_id);
    db.run("UPDATE worker_registrations SET state = 'released_verified', healthy = 0 WHERE binding_id = ?", launch.binding_id);
  }
  return launches.map(launch => launch.binding_id);
}

function workerLaunch(db: OfficeDb, options: OfficeServiceOptions, credential: string): LaunchRow {
  text(credential, 'Worker credential', 100);
  const row = db.get<LaunchRow>(`SELECT l.* FROM worker_launches l JOIN installations i
    ON i.tenant_id = l.tenant_id AND i.employee_id = l.employee_id AND i.installation_id = l.installation_id
    AND i.incarnation_id = l.incarnation_id AND i.grant_id = l.grant_id
    WHERE l.credential_digest = ? AND l.space_id = ? AND l.host_epoch = ? AND l.launch_id = ? AND
    l.released_at IS NULL AND i.revoked_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM operation_receipts hold
      WHERE hold.tenant_id = i.tenant_id AND hold.principal = ? AND hold.operation_key = i.employee_id
    )`, digest(credential), options.spaceId, options.hostEpoch, options.launchId, STAFFING_HOLD_PRINCIPAL);
  requireOffice(row, 'OFFICE_WORKER_UNAUTHORIZED', 'The Office Worker binding is unavailable.');
  requireOffice(row.runtime_instance_id !== null, 'WORKER_BINDING_PENDING', 'The trusted Runtime binding is pending.');
  return row;
}

export function registerWorker(db: OfficeDb, options: OfficeServiceOptions, credential: string): {
  registrationId: string; leaseMs: number; lastAttemptNo: number;
} {
  const launch = workerLaunch(db, options, credential);
  db.employee(launch.tenant_id, launch.employee_id);
  const now = db.now();
  const current = db.get<RegistrationRow>(`SELECT * FROM worker_registrations
    WHERE binding_id = ? AND state IN ('opening', 'ready')`, launch.binding_id);
  if (current && current.lease_expires_at > now) {
    return { registrationId: current.registration_id, leaseMs: current.lease_expires_at - now, lastAttemptNo: current.last_attempt_no };
  }
  if (current) db.run("UPDATE worker_registrations SET state = 'invalid', healthy = 0 WHERE registration_id = ?", current.registration_id);
  const registrationId = randomUUID();
  db.run(`INSERT INTO worker_registrations (registration_id, binding_id, state, lease_expires_at) VALUES (?, ?, 'opening', ?)`,
    registrationId, launch.binding_id, now + LEASE_MS);
  return { registrationId, leaseMs: LEASE_MS, lastAttemptNo: 0 };
}

export function getRegisteredWorker(db: OfficeDb, options: OfficeServiceOptions, credential: string, registrationId: string) {
  const launch = workerLaunch(db, options, credential);
  const registration = db.get<RegistrationRow>(`SELECT * FROM worker_registrations
    WHERE registration_id = ? AND binding_id = ? AND state IN ('opening', 'ready') AND lease_expires_at > ?`,
  registrationId, launch.binding_id, db.now());
  requireOffice(registration, 'LEASE_EXPIRED', 'The Office Worker must obtain a current registration.');
  return { launch, registration, actor: db.employee(launch.tenant_id, launch.employee_id) };
}

export function workerActor(db: OfficeDb, options: OfficeServiceOptions, credential: string, registrationId: string): EmployeeRow {
  return getRegisteredWorker(db, options, credential, registrationId).actor;
}

export function renewWorker(db: OfficeDb, options: OfficeServiceOptions, credential: string, registrationId: string): { leaseMs: number } {
  getRegisteredWorker(db, options, credential, registrationId);
  db.run('UPDATE worker_registrations SET lease_expires_at = ? WHERE registration_id = ?', db.now() + LEASE_MS, registrationId);
  return { leaseMs: LEASE_MS };
}

export function acknowledgeProjection(
  db: OfficeDb,
  options: OfficeServiceOptions,
  credential: string,
  registrationId: string,
  input: { attemptNo: number; asOfSeq: number; healthy: boolean; sourceEpoch?: number; myRoleRevision?: number },
): boolean {
  const { registration, actor } = getRegisteredWorker(db, options, credential, registrationId);
  requireOffice(
    Number.isSafeInteger(input.attemptNo) && input.attemptNo >= 1 && Number.isSafeInteger(input.asOfSeq) &&
      input.asOfSeq >= 0 && input.asOfSeq <= actor.home_projection_seq && typeof input.healthy === 'boolean' &&
      (input.sourceEpoch === undefined || (Number.isSafeInteger(input.sourceEpoch) && input.sourceEpoch > 0)) &&
      (input.myRoleRevision === undefined || (Number.isSafeInteger(input.myRoleRevision) && input.myRoleRevision >= 0 && input.myRoleRevision <= actor.my_role_revision)),
    'INVALID_PROJECTION_ACK',
    'The projection confirmation does not match a valid Office snapshot.',
  );
  if (input.attemptNo < registration.last_attempt_no) return false;
  if (input.attemptNo === registration.last_attempt_no) {
    requireOffice(
      registration.last_attempt_seq === input.asOfSeq &&
        Boolean(registration.healthy) === input.healthy &&
        registration.source_epoch === (input.sourceEpoch ?? null) &&
        (input.myRoleRevision === undefined || registration.published_my_role_revision === input.myRoleRevision),
      'INVALID_PROJECTION_ACK',
      'That attempt number already records a different result.',
    );
    return true;
  }
  requireOffice(!input.healthy || input.asOfSeq >= registration.last_published_seq,
    'INVALID_PROJECTION_ACK', 'A published Office snapshot cannot go backward.');
  requireOffice(!input.healthy || input.sourceEpoch === undefined || registration.source_epoch === null ||
    input.sourceEpoch >= registration.source_epoch, 'INVALID_PROJECTION_ACK', 'The Runtime source revision cannot go backward.');
  requireOffice(!input.healthy || input.myRoleRevision === undefined || registration.published_my_role_revision === null ||
    input.myRoleRevision >= registration.published_my_role_revision, 'INVALID_PROJECTION_ACK', 'The published MyRole revision cannot go backward.');
  const nextMyRoleRevision = input.healthy ? (input.myRoleRevision ?? registration.published_my_role_revision) : registration.published_my_role_revision;
  db.run(
    `UPDATE worker_registrations SET state = ?, last_attempt_no = ?, last_attempt_seq = ?, last_published_seq = ?,
      healthy = ?, source_epoch = ?, published_my_role_revision = ?
     WHERE registration_id = ?`,
    input.healthy ? 'ready' : 'opening',
    input.attemptNo,
    input.asOfSeq,
    input.healthy ? input.asOfSeq : registration.last_published_seq,
    Number(input.healthy),
    input.sourceEpoch ?? null,
    nextMyRoleRevision,
    registrationId,
  );
  return true;
}

export interface AttentionViewClaim {
  requestId: string;
  viewId: string;
  reference?: string;
  taskRevision?: number;
}

export interface PublishedAttentionFilter {
  bindingId: string;
  runtimeInstanceId: string;
  requestIds: readonly string[];
}

export interface WorkerPublicationState {
  registrationId: string;
  homeProjectionSeq: number;
  sourceEpoch: number | null;
  publishedMyRoleRevision: number | null;
}

export interface PublishedAttention extends WorkerPublicationState {
  requestIds: string[];
  preparedBatchId?: string;
  views?: AttentionViewClaim[];
  supersededHandoffRequestIds?: string[];
}

function activePublication(db: OfficeDb, options: OfficeServiceOptions, bindingId: string, runtimeInstanceId: string) {
  return db.get<{
    tenant_id: string;
    employee_id: string;
    installation_id: string;
    incarnation_id: string;
    grant_id: string;
    registration_id: string;
    last_published_seq: number;
    source_epoch: number | null;
    published_my_role_revision: number | null;
  }>(
    `SELECT l.tenant_id, l.employee_id, l.installation_id, l.incarnation_id, i.grant_id, r.registration_id,
      r.last_published_seq, r.source_epoch, r.published_my_role_revision
     FROM worker_launches l
     JOIN employees e ON e.tenant_id = l.tenant_id AND e.employee_id = l.employee_id AND e.active = 1
     JOIN installations i ON i.tenant_id = l.tenant_id AND i.employee_id = l.employee_id AND i.installation_id = l.installation_id
       AND i.incarnation_id = l.incarnation_id AND i.grant_id = l.grant_id AND i.revoked_at IS NULL
     JOIN worker_registrations r ON r.binding_id = l.binding_id AND r.state = 'ready' AND r.healthy = 1 AND r.lease_expires_at > ?
     WHERE l.binding_id = ? AND l.runtime_instance_id = ? AND l.space_id = ? AND l.launch_id = ? AND l.host_epoch = ?
       AND l.released_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM operation_receipts hold
         WHERE hold.tenant_id = i.tenant_id AND hold.principal = ? AND hold.operation_key = i.employee_id
       )`,
    db.now(),
    bindingId,
    runtimeInstanceId,
    options.spaceId,
    options.launchId,
    options.hostEpoch,
    STAFFING_HOLD_PRINCIPAL,
  );
}

export function readWorkerPublication(
  db: OfficeDb,
  options: OfficeServiceOptions,
  bindingId: string,
  runtimeInstanceId: string,
): WorkerPublicationState | null {
  text(bindingId, 'Worker binding');
  text(runtimeInstanceId, 'Runtime instance');
  const publication = activePublication(db, options, bindingId, runtimeInstanceId);
  if (!publication) return null;
  return {
    registrationId: publication.registration_id,
    homeProjectionSeq: publication.last_published_seq,
    sourceEpoch: publication.source_epoch,
    publishedMyRoleRevision: publication.published_my_role_revision,
  };
}

export function readPublishedAttention(db: OfficeDb, options: OfficeServiceOptions, filter: PublishedAttentionFilter): PublishedAttention | null {
  text(filter.bindingId, 'Worker binding');
  text(filter.runtimeInstanceId, 'Runtime instance');
  requireOffice(Array.isArray(filter.requestIds) && filter.requestIds.length <= 100, 'INVALID_INPUT', 'Check at most 100 requests at a time.');
  for (const id of filter.requestIds) text(id, 'attention request ID', 512);
  const publication = activePublication(db, options, filter.bindingId, filter.runtimeInstanceId);
  if (!publication) return null;
  const requestIds: string[] = [];
  for (const id of new Set(filter.requestIds)) {
    const fact = db.get<{ current: number }>(
      `SELECT (o.accepted_at IS NOT NULL) AS current
       FROM outbox o WHERE o.request_id = ? AND o.tenant_id = ? AND o.employee_id = ? AND o.installation_id = ?
         AND o.incarnation_id = ? AND o.grant_id = ? AND o.home_projection_seq <= ?`,
      id,
      publication.tenant_id,
      publication.employee_id,
      publication.installation_id,
      publication.incarnation_id,
      publication.grant_id,
      publication.last_published_seq,
    );
    if (fact?.current) requestIds.push(id);
  }
  return {
    requestIds,
    registrationId: publication.registration_id,
    homeProjectionSeq: publication.last_published_seq,
    sourceEpoch: publication.source_epoch,
    publishedMyRoleRevision: publication.published_my_role_revision,
  };
}

export function pendingAttentions(db: OfficeDb, limit = 32, after?: OfficeAttentionCursor, requestId?: string): OfficeAttention[] {
  requireOffice(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'INVALID_INPUT', 'Use an attention page size from 1 to 100.');
  if (after) {
    requireOffice(Number.isSafeInteger(after.createdAt) && after.createdAt >= 0, 'INVALID_CURSOR', 'The attention timestamp is invalid.');
    text(after.requestId, 'attention cursor request ID', 512);
  }
  return db.all<OfficeAttention>(
    `SELECT o.request_id AS requestId, o.tenant_id AS tenantId, o.employee_id AS employeeId,
      e.agent_id AS agentId, o.installation_id AS installationId, o.incarnation_id AS incarnationId, o.grant_id AS grantId,
      o.home_projection_seq AS homeProjectionSeq, o.created_at AS createdAt FROM outbox o
     JOIN employees e ON e.tenant_id = o.tenant_id AND e.employee_id = o.employee_id AND e.active = 1
     JOIN installations i ON i.tenant_id = o.tenant_id AND i.employee_id = o.employee_id AND i.revoked_at IS NULL
       AND i.installation_id = o.installation_id AND i.incarnation_id = o.incarnation_id AND i.grant_id = o.grant_id
     LEFT JOIN worker_launches l ON l.tenant_id = o.tenant_id AND l.employee_id = o.employee_id AND l.released_at IS NULL
     LEFT JOIN worker_registrations r ON r.binding_id = l.binding_id AND r.state = 'ready' AND r.healthy = 1
       AND r.lease_expires_at > ? AND r.last_published_seq >= o.home_projection_seq
     WHERE o.accepted_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM operation_receipts hold
         WHERE hold.tenant_id = i.tenant_id AND hold.principal = ? AND hold.operation_key = i.employee_id
       )
       AND (? IS NULL OR o.request_id = ?) AND (l.binding_id IS NULL OR (l.installation_id = i.installation_id
       AND l.incarnation_id = i.incarnation_id AND l.grant_id = i.grant_id AND r.registration_id IS NOT NULL))
     AND (o.subject_type <> 'task' OR EXISTS (
       SELECT 1 FROM tasks t WHERE t.tenant_id = o.tenant_id AND t.task_id = o.subject_id
         AND (t.assignee_id = o.employee_id OR (t.reviewer_kind = 'employee' AND t.reviewer_id = o.employee_id) OR EXISTS (SELECT 1 FROM cleanup_grants g
           WHERE g.tenant_id = t.tenant_id AND g.task_id = t.task_id AND g.revoked_at IS NULL AND g.substitute = 'employee:' || o.employee_id))))
     AND (? IS NULL OR o.created_at > ? OR o.created_at = ? AND o.request_id > ?)
     ORDER BY o.created_at, o.request_id LIMIT ?`,
    db.now(),
    STAFFING_HOLD_PRINCIPAL,
    requestId ?? null,
    requestId ?? null,
    after?.createdAt ?? null,
    after?.createdAt ?? null,
    after?.createdAt ?? null,
    after?.requestId ?? null,
    limit,
  );
}

export function acknowledgeAttention(db: OfficeDb, requestId: string, handedOff = false): void {
  text(requestId, 'attention request ID');
  const count = handedOff
    ? db.run(`UPDATE outbox SET handed_off_at = COALESCE(handed_off_at, ?)
        WHERE request_id = ? AND accepted_at IS NOT NULL`, db.now(), requestId)
    : db.run('UPDATE outbox SET accepted_at = COALESCE(accepted_at, ?) WHERE request_id = ?', db.now(), requestId);
  requireOffice(count.changes === 1, 'NOT_FOUND', 'The original attention request is unavailable.');
}
