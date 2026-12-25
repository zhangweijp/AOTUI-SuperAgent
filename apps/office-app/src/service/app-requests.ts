import { randomUUID } from 'node:crypto';
import type {
  AppRequestState,
  DecideAppRequestInput,
  EmployeeEffectiveApps,
  ListAppRequestsQuery,
  OfficeAppRequest,
  ReconfirmAppRequestInput,
  SubmitAppRequestInput,
} from '../contracts.js';
import { HUMAN, iso, requireOffice, text, type EmployeeRow, type OfficeDb } from './database.js';
import { tOffice } from '../i18n/index.js';
import { getCompanyHead, getEffectiveApproverForEmployee, getOrgUnit, getPosition } from './organization.js';

interface AppRequestRow {
  tenant_id: string;
  request_id: string;
  employee_id: string;
  app_id: string;
  position_id: string;
  prior_approval_id: string | null;
  reason: string;
  state: AppRequestState;
  decided_by_kind: 'employee' | 'human' | null;
  decided_by_employee_id: string | null;
  decision_reason: string | null;
  revision: number;
  created_at: number;
  updated_at: number;
  decided_at: number | null;
}

const VALID_STATES = new Set<AppRequestState>([
  'needs_reconfirmation',
  'pending_approval',
  'approved',
  'rejected',
  'superseded_by_transfer',
]);

function hydrateAppRequest(db: OfficeDb, row: AppRequestRow): OfficeAppRequest {
  const employee = db.employee(row.tenant_id, row.employee_id, false);
  let currentApproverKind: 'employee' | 'human' | null = null;
  let currentApproverEmployeeId: string | null = null;
  if (employee.active === 1 && row.state === 'pending_approval') {
    const approver = getEffectiveApproverForEmployee(db, row.tenant_id, row.employee_id);
    currentApproverKind = approver.kind;
    currentApproverEmployeeId = approver.kind === 'employee' ? approver.employeeId : null;
  }
  return {
    requestId: row.request_id,
    employeeId: row.employee_id,
    appId: row.app_id,
    positionId: row.position_id,
    priorApprovalId: row.prior_approval_id,
    reason: row.reason,
    state: row.state,
    decidedByKind: row.decided_by_kind,
    decidedByEmployeeId: row.decided_by_employee_id,
    decisionReason: row.decision_reason,
    currentApproverKind,
    currentApproverEmployeeId,
    revision: row.revision,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    decidedAt: row.decided_at !== null ? iso(row.decided_at) : null,
  };
}

function getAppRequestRow(db: OfficeDb, tenantId: string, requestId: string): AppRequestRow {
  const row = db.get<AppRequestRow>(
    'SELECT * FROM app_requests WHERE tenant_id = ? AND request_id = ?',
    tenantId,
    requestId,
  );
  requireOffice(row, 'NOT_FOUND', 'The requested personal application approval is unavailable.');
  return row;
}

function requireEmployeeActor(db: OfficeDb, tenantId: string, spaceId: string, principal: string): EmployeeRow {
  requireOffice(principal.startsWith('employee:'), 'FORBIDDEN', 'Only an active employee may perform this action.');
  const employeeId = principal.slice('employee:'.length);
  const actor = db.employee(tenantId, employeeId);
  requireOffice(actor.space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');
  return actor;
}

export function submitAppRequest(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  input: SubmitAppRequestInput,
): OfficeAppRequest {
  text(tenantId, 'company ID');
  text(spaceId, 'Host space');
  text(input.appId, 'app definition ID', 120);
  requireOffice(input.appId !== 'office', 'INVALID_INPUT', 'Office is provisioned automatically for every position.');
  text(input.reason, 'app request reason', 4096);
  const initialActor = requireEmployeeActor(db, tenantId, spaceId, principal);

  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    {
      kind: 'submit_app_request',
      employeeId: initialActor.employee_id,
      appId: input.appId,
      reason: input.reason.trim(),
    },
    () => {
      const actor = requireEmployeeActor(db, tenantId, spaceId, principal);
      const positionEquipped = db.get(
        'SELECT 1 FROM position_apps WHERE tenant_id = ? AND position_id = ? AND app_id = ? LIMIT 1',
        tenantId,
        actor.position_id,
        input.appId,
      );
      requireOffice(!positionEquipped, 'CONFLICT', tOffice('appRequest.positionEquipped'), { messageKey: 'appRequest.positionEquipped' });

      const existingLive = db.get(
        `SELECT 1 FROM app_requests
         WHERE tenant_id = ? AND employee_id = ? AND app_id = ?
           AND state IN ('needs_reconfirmation', 'pending_approval', 'approved')
         LIMIT 1`,
        tenantId,
        actor.employee_id,
        input.appId,
      );
      requireOffice(!existingLive, 'CONFLICT', tOffice('appRequest.existingLive'), { messageKey: 'appRequest.existingLive' });

      const requestId = randomUUID();
      const now = db.now();
      const reason = input.reason.trim();
      db.run(
        `INSERT INTO app_requests (
           tenant_id, request_id, employee_id, app_id, position_id, prior_approval_id,
           reason, state, revision, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, NULL, ?, 'pending_approval', 1, ?, ?)`,
        tenantId,
        requestId,
        actor.employee_id,
        input.appId,
        actor.position_id,
        reason,
        now,
        now,
      );

      const approver = getEffectiveApproverForEmployee(db, tenantId, actor.employee_id);
      const bumpTargets = approver.kind === 'employee' ? [actor.employee_id, approver.employeeId] : [actor.employee_id];
      db.bumpHome(tenantId, bumpTargets);
      if (approver.kind === 'employee' && db.installation(tenantId, approver.employeeId)) {
        db.enqueue(tenantId, approver.employeeId, 'approval', requestId, 1);
      }

      return hydrateAppRequest(db, getAppRequestRow(db, tenantId, requestId));
    },
  );
}

export function reconfirmAppRequest(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  requestId: string,
  input: ReconfirmAppRequestInput,
): OfficeAppRequest {
  text(tenantId, 'company ID');
  text(spaceId, 'Host space');
  text(requestId, 'request ID');
  requireOffice(Number.isSafeInteger(input.expectedRevision) && input.expectedRevision > 0, 'INVALID_INPUT', 'Use the current request revision.');
  text(input.reason, 'app request reason', 4096);
  const initialActor = requireEmployeeActor(db, tenantId, spaceId, principal);
  const initialRow = getAppRequestRow(db, tenantId, requestId);
  requireOffice(initialRow.employee_id === initialActor.employee_id, 'FORBIDDEN', 'Only the requesting employee may reconfirm this application request.');

  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    {
      kind: 'reconfirm_app_request',
      requestId,
      expectedRevision: input.expectedRevision,
      reason: input.reason.trim(),
    },
    () => {
      const actor = requireEmployeeActor(db, tenantId, spaceId, principal);
      const row = getAppRequestRow(db, tenantId, requestId);
      requireOffice(row.employee_id === actor.employee_id, 'FORBIDDEN', 'Only the requesting employee may reconfirm this application request.');
      requireOffice(row.state === 'needs_reconfirmation', 'CONFLICT', tOffice('appRequest.onlyReconfirm'), { messageKey: 'appRequest.onlyReconfirm' });
      requireOffice(row.revision === input.expectedRevision, 'REVISION_CONFLICT', tOffice('appRequest.statusUpdated'), { messageKey: 'appRequest.statusUpdated' });
      requireOffice(row.position_id === actor.position_id, 'CONFLICT', tOffice('appRequest.positionMismatch'), { messageKey: 'appRequest.positionMismatch' });

      const now = db.now();
      const nextRevision = row.revision + 1;
      db.run(
        `UPDATE app_requests
         SET state = 'pending_approval', reason = ?, revision = ?, updated_at = ?
         WHERE tenant_id = ? AND request_id = ?`,
        input.reason.trim(),
        nextRevision,
        now,
        tenantId,
        requestId,
      );

      const approver = getEffectiveApproverForEmployee(db, tenantId, actor.employee_id);
      const bumpTargets = approver.kind === 'employee' ? [actor.employee_id, approver.employeeId] : [actor.employee_id];
      db.bumpHome(tenantId, bumpTargets);
      if (approver.kind === 'employee' && db.installation(tenantId, approver.employeeId)) {
        db.enqueue(tenantId, approver.employeeId, 'approval', requestId, nextRevision);
      }

      return hydrateAppRequest(db, getAppRequestRow(db, tenantId, requestId));
    },
  );
}

export function decideAppRequest(
  db: OfficeDb,
  tenantId: string,
  spaceId: string,
  principal: string,
  requestId: string,
  input: DecideAppRequestInput,
): OfficeAppRequest {
  text(tenantId, 'company ID');
  text(spaceId, 'Host space');
  text(requestId, 'request ID');
  requireOffice(Number.isSafeInteger(input.expectedRevision) && input.expectedRevision > 0, 'INVALID_INPUT', 'Use the current request revision.');
  requireOffice(input.decision === 'approve' || input.decision === 'reject', 'INVALID_INPUT', 'Choose approve or reject.');
  if (input.decision === 'reject') {
    text(input.reason ?? '', 'decision reason', 4096);
  } else if (input.reason !== undefined) {
    text(input.reason, 'decision reason', 4096, true);
  }
  const companyHead = getCompanyHead(db, tenantId);
  requireOffice(companyHead.space_id === spaceId, 'NOT_FOUND', 'The company is unavailable.');

  const trimmedReason = input.reason !== undefined ? input.reason.trim() : '';
  const decisionReason = trimmedReason.length > 0 ? trimmedReason : null;

  return db.operation(
    tenantId,
    principal,
    input.operationKey,
    {
      kind: 'decide_app_request',
      requestId,
      expectedRevision: input.expectedRevision,
      decision: input.decision,
      reason: decisionReason,
    },
    () => {
      const row = getAppRequestRow(db, tenantId, requestId);
      requireOffice(row.state === 'pending_approval', 'CONFLICT', tOffice('appRequest.onlyPending'), { messageKey: 'appRequest.onlyPending' });
      requireOffice(row.revision === input.expectedRevision, 'REVISION_CONFLICT', tOffice('appRequest.statusUpdatedDecide'), { messageKey: 'appRequest.statusUpdatedDecide' });

      const requester = db.employee(tenantId, row.employee_id);
      requireOffice(requester.space_id === spaceId, 'NOT_FOUND', 'The requesting employee is unavailable.');
      requireOffice(row.position_id === requester.position_id, 'CONFLICT', tOffice('appRequest.transferred'), { messageKey: 'appRequest.transferred' });

      const approver = getEffectiveApproverForEmployee(db, tenantId, row.employee_id);
      let decidedByKind: 'employee' | 'human';
      let decidedByEmployeeId: string | null = null;
      if (principal === HUMAN) {
        requireOffice(
          approver.kind === 'human',
          'FORBIDDEN',
          tOffice('appRequest.humanOnlyRoot'),
          { messageKey: 'appRequest.humanOnlyRoot' },
        );
        decidedByKind = 'human';
      } else {
        const actor = requireEmployeeActor(db, tenantId, spaceId, principal);
        requireOffice(actor.employee_id !== row.employee_id, 'FORBIDDEN', tOffice('appRequest.noSelfApprove'), { messageKey: 'appRequest.noSelfApprove' });
        requireOffice(
          approver.kind === 'employee' && approver.employeeId === actor.employee_id,
          'FORBIDDEN',
          tOffice('appRequest.onlyDirectManager'),
          { messageKey: 'appRequest.onlyDirectManager' },
        );
        decidedByKind = 'employee';
        decidedByEmployeeId = actor.employee_id;
      }

      const now = db.now();
      const nextRevision = row.revision + 1;
      const nextState: AppRequestState = input.decision === 'approve' ? 'approved' : 'rejected';
      db.run(
        `UPDATE app_requests
         SET state = ?, decided_by_kind = ?, decided_by_employee_id = ?, decision_reason = ?,
             decided_at = ?, updated_at = ?, revision = ?
         WHERE tenant_id = ? AND request_id = ?`,
        nextState,
        decidedByKind,
        decidedByEmployeeId,
        decisionReason,
        now,
        now,
        nextRevision,
        tenantId,
        requestId,
      );

      const bumpTargets = decidedByEmployeeId !== null ? [row.employee_id, decidedByEmployeeId] : [row.employee_id];
      db.bumpHome(tenantId, bumpTargets);
      if (db.installation(tenantId, row.employee_id)) {
        db.enqueue(tenantId, row.employee_id, 'approval', requestId, nextRevision);
      }

      return hydrateAppRequest(db, getAppRequestRow(db, tenantId, requestId));
    },
  );
}

export function readAppRequest(db: OfficeDb, tenantId: string, requestId: string): OfficeAppRequest {
  text(tenantId, 'company ID');
  text(requestId, 'request ID');
  return hydrateAppRequest(db, getAppRequestRow(db, tenantId, requestId));
}

export function listAppRequests(db: OfficeDb, tenantId: string, query: ListAppRequestsQuery = {}): OfficeAppRequest[] {
  text(tenantId, 'company ID');
  const clauses = ['tenant_id = ?'];
  const params: unknown[] = [tenantId];
  if (query.employeeId !== undefined) {
    text(query.employeeId, 'employee ID');
    clauses.push('employee_id = ?');
    params.push(query.employeeId);
  }
  if (query.appId !== undefined) {
    text(query.appId, 'app definition ID', 120);
    clauses.push('app_id = ?');
    params.push(query.appId);
  }
  if (query.state !== undefined) {
    requireOffice(VALID_STATES.has(query.state), 'INVALID_INPUT', 'Unknown app request state filter.');
    clauses.push('state = ?');
    params.push(query.state);
  }
  const rows = db.all<AppRequestRow>(
    `SELECT * FROM app_requests WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC, request_id`,
    ...params,
  );
  return rows.map(row => hydrateAppRequest(db, row));
}

export function readEmployeeEffectiveApps(db: OfficeDb, tenantId: string, employeeId: string): EmployeeEffectiveApps {
  text(tenantId, 'company ID');
  text(employeeId, 'employee ID');
  const employee = db.employee(tenantId, employeeId, false);
  if (employee.active !== 1) {
    return {
      employeeId: employee.employee_id,
      agentId: employee.agent_id,
      positionId: employee.position_id,
      active: false,
      entitledAppIds: [],
      retainedForReReviewAppIds: [],
      positionAppIds: [],
      approvedPersonalAppIds: [],
    };
  }

  getPosition(db, tenantId, employee.position_id);
  const positionAppIds = [
    ...new Set([
      'office',
      ...db
        .all<{ app_id: string }>(
          'SELECT app_id FROM position_apps WHERE tenant_id = ? AND position_id = ? ORDER BY app_id',
          tenantId,
          employee.position_id,
        )
        .map(row => row.app_id),
    ]),
  ].sort();

  const approvedPersonalAppIds = [
    ...new Set(
      db
        .all<{ app_id: string }>(
          `SELECT app_id FROM app_requests
           WHERE tenant_id = ? AND employee_id = ? AND position_id = ? AND state = 'approved'
           ORDER BY app_id`,
          tenantId,
          employeeId,
          employee.position_id,
        )
        .map(row => row.app_id),
    ),
  ].sort();

  const entitledAppIds = [...new Set([...positionAppIds, ...approvedPersonalAppIds])].sort();
  const entitledSet = new Set(entitledAppIds);

  const retainedForReReviewAppIds = [
    ...new Set(
      db
        .all<{ app_id: string }>(
          `SELECT app_id FROM app_requests
           WHERE tenant_id = ? AND employee_id = ? AND position_id = ?
             AND state IN ('needs_reconfirmation', 'pending_approval')
             AND prior_approval_id IS NOT NULL
           ORDER BY app_id`,
          tenantId,
          employeeId,
          employee.position_id,
        )
        .map(row => row.app_id)
        .filter(appId => !entitledSet.has(appId)),
    ),
  ].sort();

  return {
    employeeId: employee.employee_id,
    agentId: employee.agent_id,
    positionId: employee.position_id,
    active: true,
    entitledAppIds,
    retainedForReReviewAppIds,
    positionAppIds,
    approvedPersonalAppIds,
  };
}

export function listTenantEffectiveApps(db: OfficeDb, tenantId: string): EmployeeEffectiveApps[] {
  text(tenantId, 'company ID');
  return db
    .all<{ employee_id: string }>(
      'SELECT employee_id FROM employees WHERE tenant_id = ? ORDER BY created_at, employee_id',
      tenantId,
    )
    .map(row => readEmployeeEffectiveApps(db, tenantId, row.employee_id));
}

export function currentApprovalNotice(
  db: OfficeDb,
  tenantId: string,
  requestId: string,
  revision: number,
  employeeId: string,
): boolean {
  const row = db.get<AppRequestRow>(
    'SELECT * FROM app_requests WHERE tenant_id = ? AND request_id = ? AND revision = ?',
    tenantId,
    requestId,
    revision,
  );
  if (!row) return false;
  const requester = db.employee(tenantId, row.employee_id, false);
  if (requester.active !== 1 || requester.position_id !== row.position_id) return false;
  if (row.state === 'pending_approval') {
    const approver = getEffectiveApproverForEmployee(db, tenantId, row.employee_id);
    return approver.kind === 'employee' && approver.employeeId === employeeId;
  }
  if (row.state === 'needs_reconfirmation' || row.state === 'approved' || row.state === 'rejected') {
    return row.employee_id === employeeId;
  }
  return false;
}

export function refreshApprovalAssignments(db: OfficeDb, tenantId: string): void {
  const pendingRows = db.all<AppRequestRow>(
    `SELECT * FROM app_requests WHERE tenant_id = ? AND state = 'pending_approval' ORDER BY created_at, request_id`,
    tenantId,
  );
  for (const row of pendingRows) {
    const requester = db.employee(tenantId, row.employee_id, false);
    if (requester.active !== 1 || requester.position_id !== row.position_id) continue;
    const approver = getEffectiveApproverForEmployee(db, tenantId, row.employee_id);
    if (approver.kind !== 'employee' || !db.installation(tenantId, approver.employeeId)) continue;
    const existingNotice = db.get(
      `SELECT 1 FROM outbox
       WHERE tenant_id = ? AND employee_id = ? AND subject_type = 'approval'
         AND subject_id = ? AND subject_revision = ? AND handed_off_at IS NULL
       LIMIT 1`,
      tenantId,
      approver.employeeId,
      row.request_id,
      row.revision,
    );
    if (!existingNotice) {
      db.bumpHome(tenantId, [approver.employeeId]);
      db.enqueue(tenantId, approver.employeeId, 'approval', row.request_id, row.revision);
    }
  }
}

export interface AppRequestView extends OfficeAppRequest {
  employeeName: string;
  positionName: string;
  unitName: string;
  approverName: string | null;
  canDecide: boolean;
  canReconfirm: boolean;
}

function appRequestView(db: OfficeDb, actor: EmployeeRow, row: AppRequestRow): AppRequestView | undefined {
  const request = hydrateAppRequest(db, row);
  const requester = db.employee(actor.tenant_id, row.employee_id, false);
  const own = row.employee_id === actor.employee_id;
  const currentPosition = requester.active === 1 && requester.position_id === row.position_id;
  const canDecide = currentPosition && request.currentApproverEmployeeId === actor.employee_id && !own;
  if (!own && !canDecide && request.decidedByEmployeeId !== actor.employee_id) return;
  const position = getPosition(db, actor.tenant_id, row.position_id, false);
  const approverId = request.decidedByEmployeeId ?? request.currentApproverEmployeeId;
  const approverName = approverId !== null ? db.employee(actor.tenant_id, approverId, false).name :
    request.currentApproverKind === 'human' || request.decidedByKind === 'human' ? 'Owner' : null;
  return {
    ...request, employeeName: requester.name, positionName: position.name,
    unitName: getOrgUnit(db, actor.tenant_id, position.unit_id, false).name, approverName,
    canDecide, canReconfirm: own && currentPosition && row.state === 'needs_reconfirmation',
  };
}

export function visibleAppRequest(db: OfficeDb, actor: EmployeeRow, requestId: string): AppRequestView {
  const request = appRequestView(db, actor, getAppRequestRow(db, actor.tenant_id, requestId));
  requireOffice(request, 'NOT_FOUND', 'The requested personal application approval is unavailable.');
  return request;
}

export function visibleAppRequests(db: OfficeDb, actor: EmployeeRow, pendingNoticeIds?: ReadonlySet<string>): AppRequestView[] {
  const noticeIds = pendingNoticeIds ? JSON.stringify([...pendingNoticeIds]) : null;
  return db.all<AppRequestRow>(
    `SELECT * FROM app_requests WHERE tenant_id = ?
       AND (employee_id = ? OR decided_by_employee_id = ? OR state = 'pending_approval')
       AND (? IS NULL OR state IN ('pending_approval', 'needs_reconfirmation')
         OR request_id IN (SELECT value FROM json_each(?)))
       ORDER BY updated_at DESC, request_id`, actor.tenant_id, actor.employee_id, actor.employee_id,
    noticeIds, noticeIds,
  ).flatMap(row => {
    const request = appRequestView(db, actor, row);
    if (!request || pendingNoticeIds && !request.canDecide && !request.canReconfirm && !pendingNoticeIds.has(row.request_id)) return [];
    return [request];
  });
}

export function requestableApps(db: OfficeDb, actor: EmployeeRow, catalog: readonly string[]): string[] {
  if (catalog.length === 0) return [];
  const unavailable = new Set(db.all<{ app_id: string }>(
    `SELECT app_id FROM position_apps WHERE tenant_id = ? AND position_id = ?
     UNION
     SELECT app_id FROM app_requests WHERE tenant_id = ? AND employee_id = ?
       AND state IN ('needs_reconfirmation', 'pending_approval', 'approved')`,
    actor.tenant_id, actor.position_id, actor.tenant_id, actor.employee_id,
  ).map(row => row.app_id));
  return catalog.filter(appId => appId !== 'office' && !unavailable.has(appId));
}
