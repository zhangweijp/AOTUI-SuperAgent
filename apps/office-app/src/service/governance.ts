import { employeePrincipal, OfficeError, requireOffice, text, type OfficeDb } from './database.js';
import type { TaskRow } from './read-model.js';
import type { TransferEvidence } from '../contracts.js';

export type Decision = { taskId: string; reqVersion: number; submissionId: string };
type Establish = {
  actionKind: 'create_unit';
  parentUnitId: string;
  unitName: string;
  unitOverview: string;
  charterBody: string;
  headName: string;
  positionName: string;
  positionBrief: string;
  roleKindId: string;
  apps: string[];
  skills: string[];
};
export type Placement = {
  employeeId: string;
  revision: number;
  sourcePositionId: string;
  sourceRevision: number;
  targetPositionId: string;
  targetRevision: number;
  evidence: TransferEvidence;
};
export type Retire = { actionKind: 'retire_unit'; targetUnitId: string; placements: Placement[] };

export function requireGovernanceParties(db: OfficeDb, t: TaskRow) {
  const head = db.chief(t.tenant_id);
  requireOffice(
    t.internal_only === 1 &&
      !t.parent_id &&
      t.reviewer_id === head.employee_id &&
      t.assignee_id !== head.employee_id &&
      db.get(
        `SELECT 1 FROM org_units WHERE tenant_id=? AND unit_id=? AND active=1 AND system_role='org_design'
      AND head_employee_id=?`,
        t.tenant_id,
        t.assigned_unit_id,
        t.assignee_id,
      ),
    'FORBIDDEN',
    'Use a Chief evaluation task assigned to the current organization design head.',
  );
}

export function proposal(db: OfficeDb, t: TaskRow, raw: string): Establish | Retire {
  requireGovernanceParties(db, t);
  text(raw, 'governance submission', 16384);
  let body: Establish | Retire;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new OfficeError('INVALID_INPUT', 'Invalid proposal JSON.');
  }
  requireOffice(body && typeof body === 'object', 'INVALID_INPUT', 'Invalid proposal.');
  if (body.actionKind === 'create_unit') {
    const fields = [
      'parentUnitId',
      'unitName',
      'unitOverview',
      'charterBody',
      'headName',
      'positionName',
      'positionBrief',
      'roleKindId',
    ] as const;
    requireOffice(Object.keys(body).length === fields.length + 3, 'INVALID_INPUT', 'Unexpected creation parameters.');
    for (const key of fields)
      text(
        body[key],
        key,
        key === 'charterBody' ? 16384 : key === 'positionBrief' || key === 'unitOverview' ? 8192 : 200,
      );
    requireOffice(
      Array.isArray(body.apps) && body.apps.every((id) => id === 'office' || id === 'memory'),
      'INVALID_INPUT',
      'Only supported staffing applications can be approved.',
    );
    for (const list of [body.apps, body.skills]) {
      requireOffice(
        Array.isArray(list) && list.length === new Set(list).size,
        'INVALID_INPUT',
        'List approved equipment.',
      );
      for (const value of list) text(value, 'equipment', 120);
    }
    requireOffice(
      body.apps.includes('office') &&
        db.get(
          `SELECT 1 FROM org_units WHERE tenant_id=? AND unit_id=?
      AND parent_id IS NULL AND active=1`,
          t.tenant_id,
          body.parentUnitId,
        ) &&
        db.get(
          `SELECT 1 FROM role_kinds
      WHERE tenant_id=? AND role_kind_id=? AND active=1`,
          t.tenant_id,
          body.roleKindId,
        ),
      'INVALID_INPUT',
      'Choose a company root, approved role and Office installation.',
    );
  } else {
    requireOffice(
      body.actionKind === 'retire_unit' && Array.isArray(body.placements) && body.placements.length,
      'INVALID_INPUT',
      'Provide each placement for retirement.',
    );
    text(body.targetUnitId, 'source unit');
    for (const placement of body.placements) {
      for (const id of [placement.employeeId, placement.sourcePositionId, placement.targetPositionId])
        text(id, 'placement identity');
      requireOffice(
        placement.evidence &&
          [placement.revision, placement.sourceRevision, placement.targetRevision].every(
            (v) => Number.isSafeInteger(v) && v > 0,
          ),
        'INVALID_INPUT',
        'Supply current placement revisions and evidence.',
      );
    }
  }
  return body;
}

export function approvedProposal(db: OfficeDb, tenant: string, principal: string, ref: Decision) {
  requireOffice(principal === employeePrincipal(db.chief(tenant).employee_id), 'FORBIDDEN', 'Current Chief required.');
  const row = db.get<TaskRow & { governance_payload: string }>(
    `SELECT t.*,s.governance_payload FROM tasks t
    JOIN submissions s ON s.tenant_id=t.tenant_id AND s.task_id=t.task_id AND s.submission_id=t.latest_submission_id
    JOIN task_changes c ON c.tenant_id=t.tenant_id AND c.task_id=t.task_id AND c.revision=t.revision
    WHERE t.tenant_id=? AND t.task_id=? AND t.req_version=? AND t.status='accepted' AND s.submission_id=?
      AND s.req_version=t.req_version AND s.submitter_id=t.assignee_id AND s.governance_payload IS NOT NULL
      AND c.kind='accept' AND c.actor_id=t.reviewer_id AND c.sub_version=s.sub_version`,
    tenant,
    ref.taskId,
    ref.reqVersion,
    ref.submissionId,
  );
  requireOffice(row, 'REVISION_CONFLICT', 'Use the approved operation and exact current proposal.');
  return proposal(db, row, row.governance_payload);
}
