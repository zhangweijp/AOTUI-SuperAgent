import { randomUUID } from 'node:crypto';
import { digest, employeePrincipal, HUMAN, requireOffice, text, type EmployeeRow, type OfficeDb } from './database.js';
import { getCompanyHead, getOrgUnit, requireSystemUnit, unitEmployeesAffectedByUnitChange, type OrgUnitRow } from './organization.js';
import { openWorkSql } from './read-model.js';

type Verdict = 'approve' | 'oppose' | 'request_changes';
type Observation = { proposalId: string; expectedRevision: number };
type CandidateInput = { body: string; proposedName?: string };
export type CharterCommand = { operationKey: string } & (
  | ({ kind: 'propose'; expectedCharterVersion: number } & CandidateInput)
  | ({ kind: 'revise' } & Observation & CandidateInput)
  | ({ kind: 'review'; verdict: Verdict; comment: string } & Observation)
  | ({ kind: 'decide'; decision: 'approve' | 'reject'; reason: string; expectedImpact: string } & Observation)
  | ({ kind: 'withdraw' } & Observation)
);

type Proposal = {
  proposal_id: string; unit_id: string; base_version: number; candidate_version: number;
  proposed_name: string | null; candidate_body: string; proposer_principal: string;
  state: 'pending_review' | 'reviewed'; revision: number;
};
type Review = { reviewer_employee_id: string; verdict: Verdict; comment: string; candidate_version: number };
const openStates = "state IN ('pending_review', 'reviewed')";

function authority(db: OfficeDb, unit: OrgUnitRow, actor: EmployeeRow | null) {
  const reviewerId = requireSystemUnit(db, unit.tenant_id, 'org_design').head_employee_id;
  const chiefId = getCompanyHead(db, unit.tenant_id).employee_id;
  const employeeId = actor?.employee_id;
  const canReview = employeeId === reviewerId;
  const canDecide = !actor || (unit.parent_id !== null && employeeId === chiefId && employeeId !== reviewerId);
  const canPropose = !actor || employeeId === chiefId || canReview || employeeId === unit.head_employee_id;
  return { reviewerId, chiefId, canPropose, canReview, canDecide, principal: actor ? employeePrincipal(actor.employee_id) : HUMAN };
}

function openProposal(db: OfficeDb, tenantId: string, unitId: string) {
  return db.get<Proposal>(`SELECT * FROM org_unit_charter_proposals WHERE tenant_id = ? AND unit_id = ? AND ${openStates}`,
    tenantId, unitId);
}

function reviews(db: OfficeDb, tenantId: string, proposal: Proposal) {
  return db.all<Review>(`SELECT reviewer_employee_id, verdict, comment, candidate_version FROM org_unit_charter_reviews
    WHERE tenant_id = ? AND proposal_id = ? ORDER BY candidate_version, created_at, review_id`, tenantId, proposal.proposal_id);
}

export function impact(db: OfficeDb, unit: OrgUnitRow) {
  const positions = db.all(`SELECT position_id, revision FROM positions WHERE tenant_id = ? AND unit_id = ? AND active = 1
    ORDER BY position_id`, unit.tenant_id, unit.unit_id);
  const tasks = db.all(`SELECT t.task_id,t.revision,t.assigned_unit_id FROM tasks t WHERE t.tenant_id=?
    AND ((${openWorkSql}) OR t.cleanup_status='cleanup_pending' OR
      (t.origin_message_id IS NOT NULL AND t.delivery_stopped_by IS NULL AND t.review_kind='deliverable' AND t.status IN ('accepted','cancelled')
      AND NOT EXISTS (SELECT 1 FROM human_deliveries d WHERE d.tenant_id=t.tenant_id AND d.root_task_id=t.task_id
        AND d.terminal_revision=t.revision AND d.status='delivered')))
    AND (t.assigned_unit_id=? OR EXISTS (SELECT 1 FROM employees e JOIN positions p USING (tenant_id,position_id)
      WHERE e.tenant_id=t.tenant_id AND p.unit_id=? AND e.employee_id IN (t.assignee_id,t.reviewer_id)))
    ORDER BY t.task_id`,unit.tenant_id,unit.unit_id,unit.unit_id);
  const holders = db.all(`SELECT e.employee_id, e.position_id FROM employees e JOIN positions p USING (tenant_id, position_id)
    WHERE e.tenant_id = ? AND p.unit_id = ? AND e.active = 1 ORDER BY e.employee_id`, unit.tenant_id, unit.unit_id);
  const handoff = db.get<{ handoff_id: string }>(`SELECT handoff_id FROM unit_handoffs WHERE tenant_id = ? AND unit_id = ? AND state = 'preparing'`,
    unit.tenant_id, unit.unit_id);
  return { token: digest(JSON.stringify([unit.revision, positions, holders, tasks, handoff?.handoff_id])),
    positions: positions.length, openTasks: tasks.length, handoffPending: Boolean(handoff) };
}

export function unitCharter(db: OfficeDb, tenantId: string, unitId: string, actor: EmployeeRow | null) {
  const unit = getOrgUnit(db, tenantId, unitId);
  const rights = authority(db, unit, actor);
  const published = db.get<{ body: string }>(`SELECT body FROM org_unit_charter_versions
    WHERE tenant_id = ? AND unit_id = ? AND version = ?`, tenantId, unitId, unit.charter_version);
  requireOffice(published, 'OFFICE_STORAGE_ERROR', 'The approved charter is unavailable.');
  const proposal = rights.canPropose ? openProposal(db, tenantId, unitId) : undefined;
  const notes = proposal ? reviews(db, tenantId, proposal) : [];
  const reviewed = notes.find(note => note.candidate_version === proposal?.candidate_version && note.reviewer_employee_id === rights.reviewerId);
  return { unitId, charterVersion: unit.charter_version, body: published.body, canPropose: rights.canPropose && !proposal,
    proposal: proposal && { id: proposal.proposal_id, candidateVersion: proposal.candidate_version, revision: proposal.revision,
      body: proposal.candidate_body, proposedName: proposal.proposed_name, status: proposal.state, reviews: notes,
      reviewVerdict: reviewed?.verdict,
      canRevise: rights.principal === proposal.proposer_principal || !actor,
      canReview: rights.canReview && !reviewed, canDecide: rights.canDecide && Boolean(reviewed),
      ...(rights.canDecide && { impact: impact(db, unit) }),
    },
  };
}

function recipient(db: OfficeDb, tenantId: string, proposal: Proposal) {
  const designer = requireSystemUnit(db, tenantId, 'org_design').head_employee_id;
  const hasReview = reviews(db, tenantId, proposal).some(r => r.candidate_version === proposal.candidate_version && r.reviewer_employee_id === designer);
  if (!hasReview) return designer;
  if (!getOrgUnit(db, tenantId, proposal.unit_id).parent_id) return null;
  const chief = getCompanyHead(db, tenantId).employee_id;
  return chief === designer ? null : chief;
}

export function currentCharterNotice(db: OfficeDb, tenantId: string, proposalId: string, revision: number, employeeId: string) {
  const proposal = db.get<Proposal>(`SELECT * FROM org_unit_charter_proposals WHERE tenant_id = ? AND proposal_id = ?
    AND revision = ? AND ${openStates}`, tenantId, proposalId, revision);
  return Boolean(proposal && recipient(db, tenantId, proposal) === employeeId);
}

export function actionableCharters(db: OfficeDb, actor: EmployeeRow) {
  if (actor.employee_id !== requireSystemUnit(db, actor.tenant_id, 'org_design').head_employee_id &&
    actor.employee_id !== getCompanyHead(db, actor.tenant_id).employee_id) return [];
  return db.all<Proposal & { name: string }>(`SELECT p.*, u.name FROM org_unit_charter_proposals p JOIN org_units u USING (tenant_id, unit_id)
    WHERE p.tenant_id = ? AND u.active = 1 AND ${openStates} ORDER BY p.updated_at DESC, p.proposal_id`, actor.tenant_id)
    .filter(proposal => recipient(db, actor.tenant_id, proposal) === actor.employee_id);
}

export function refreshCharterAssignments(db: OfficeDb, tenantId: string) {
  for (const proposal of db.all<Proposal>(`SELECT * FROM org_unit_charter_proposals WHERE tenant_id = ? AND ${openStates}`, tenantId)) {
    const employeeId = recipient(db, tenantId, proposal);
    const installation = employeeId && db.installation(tenantId, employeeId);
    if (!employeeId || !installation) continue;
    const alreadyQueued = db.get(`SELECT 1 FROM outbox WHERE tenant_id = ? AND subject_type = 'charter_proposal'
      AND subject_id = ? AND subject_revision = ? AND employee_id = ? AND grant_id = ?`, tenantId, proposal.proposal_id,
    proposal.revision, employeeId, installation.grant_id);
    if (!alreadyQueued) {
      db.bumpHome(tenantId, [employeeId]);
      db.enqueue(tenantId, employeeId, 'charter_proposal', proposal.proposal_id, proposal.revision);
    }
  }
}

function addCandidate(db: OfficeDb, unit: OrgUnitRow, input: CandidateInput, options: {
  id: string; candidateVersion: number; revision: number; principal: string; baseVersion: number; createdAt: number;
}) {
  text(input.body, 'proposed charter', 16384);
  const name = input.proposedName;
  if (name !== undefined) {
    text(name, 'proposed unit name', 200);
    requireOffice(unit.parent_id !== null && !/[\u0000-\u001f\u007f]/u.test(name), 'INVALID_INPUT', 'Select a valid department name.');
  }
  db.run(`INSERT INTO org_unit_charter_proposals (tenant_id, proposal_id, unit_id, base_version, candidate_version, proposed_name,
    candidate_body, proposer_principal, state, revision, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_review', ?, ?, ?)`,
  unit.tenant_id, options.id, unit.unit_id, options.baseVersion, options.candidateVersion, name ?? null, input.body,
  options.principal, options.revision, options.createdAt, db.now());
}

export function changeUnitCharter(db: OfficeDb, tenantId: string, unitId: string, actor: EmployeeRow | null, input: CharterCommand) {
  const unit = getOrgUnit(db, tenantId, unitId);
  const rights = authority(db, unit, actor);
  requireOffice(rights.canPropose, 'FORBIDDEN', 'You cannot change the selected unit charter.');
  return db.operation(tenantId, rights.principal, input.operationKey, { unitId, charter: input }, () => {
    const proposal = openProposal(db, tenantId, unitId);
    const now = db.now();
    if (input.kind === 'propose') {
      requireOffice(unit.charter_version === input.expectedCharterVersion, 'REVISION_CONFLICT', 'Read the current charter before proposing changes.');
      requireOffice(!proposal, 'CONFLICT', 'An open charter proposal already exists for this unit.');
      const id = randomUUID();
      addCandidate(db, unit, input, { id, candidateVersion: 1, revision: 1, principal: rights.principal, baseVersion: unit.charter_version, createdAt: now });
      refreshCharterAssignments(db, tenantId);
      return { proposalId: id, candidateVersion: 1, revision: 1, state: 'pending_review' as const };
    }
    requireOffice(proposal && proposal.proposal_id === input.proposalId && proposal.revision === input.expectedRevision &&
      proposal.base_version === unit.charter_version, 'REVISION_CONFLICT', 'Read the current charter proposal before continuing.');

    let state: 'superseded' | 'withdrawn' | 'reviewed' | 'rejected' | 'published';
    let publishedVersion: number | null = null;
    if (input.kind === 'revise' || input.kind === 'withdraw') {
      requireOffice(!actor || rights.principal === proposal.proposer_principal, 'FORBIDDEN', 'Only its proposer or the Owner may change this draft.');
      state = input.kind === 'revise' ? 'superseded' : 'withdrawn';
    } else if (input.kind === 'review') {
      requireOffice(actor && rights.canReview, 'FORBIDDEN', 'The organization design head reviews this proposal.');
      requireOffice(['approve', 'oppose', 'request_changes'].includes(input.verdict), 'INVALID_INPUT', 'Choose a review verdict.');
      text(input.comment, 'review comment', 8192, input.verdict === 'approve');
      requireOffice(!reviews(db, tenantId, proposal).some(note => note.reviewer_employee_id === actor.employee_id &&
        note.candidate_version === proposal.candidate_version), 'CONFLICT', 'This reviewer already decided on the current draft.');
      db.run(`INSERT INTO org_unit_charter_reviews (tenant_id, review_id, proposal_id, candidate_version, reviewer_employee_id,
        verdict, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, tenantId, randomUUID(), proposal.proposal_id,
      proposal.candidate_version, actor.employee_id, input.verdict, input.comment, now);
      state = 'reviewed';
    } else {
      requireOffice(input.kind === 'decide' && rights.canDecide, 'FORBIDDEN', 'The company head or Owner decides this proposal.');
      const review = reviews(db, tenantId, proposal).find(note => note.reviewer_employee_id === rights.reviewerId &&
        note.candidate_version === proposal.candidate_version);
      requireOffice(review, 'CONFLICT', 'The current organization design head must review this exact draft.');
      requireOffice(input.decision === 'approve' || input.decision === 'reject', 'INVALID_INPUT', 'Choose a decision.');
      text(input.reason, 'decision reason', 8192, input.decision === 'approve' && review.verdict === 'approve');
      state = input.decision === 'approve' ? 'published' : 'rejected';
      if (state === 'published') {
        const current = impact(db, unit);
        requireOffice(current.token === input.expectedImpact, 'REVISION_CONFLICT', 'Standing positions or live work changed. Review the current impact.');
        requireOffice(!current.handoffPending, 'CONFLICT', 'Finish the current unit handoff before publishing this charter.');
        requireOffice(!current.openTasks || !unit.parent_id, 'CONFLICT','Resolve or hand off outstanding work before changing department responsibilities.');
        publishedVersion = unit.charter_version + 1;
        db.run(`INSERT INTO org_unit_charter_versions (tenant_id, unit_id, version, body, published_by, published_at)
          VALUES (?, ?, ?, ?, ?, ?)`, tenantId, unitId, publishedVersion, proposal.candidate_body, rights.principal, now);
        db.run(`UPDATE org_units SET charter_version = ?, name = COALESCE(?, name), revision = revision + 1, updated_at = ?
          WHERE tenant_id = ? AND unit_id = ?`, publishedVersion, proposal.proposed_name, now, tenantId, unitId);
        db.bumpMyRole(tenantId, unitEmployeesAffectedByUnitChange(db, tenantId, unitId));
      }
    }
    db.run(`UPDATE org_unit_charter_proposals SET state = ?, revision = revision + 1, updated_at = ?, decision = ?,
      decision_by = ?, decision_reason = ?, decision_at = ?, published_version = ?
      WHERE tenant_id = ? AND proposal_id = ? AND candidate_version = ?`, state, now,
    input.kind === 'decide' ? input.decision : null, input.kind === 'decide' ? rights.principal : null,
    input.kind === 'decide' ? input.reason : null, input.kind === 'decide' ? now : null, publishedVersion,
    tenantId, proposal.proposal_id, proposal.candidate_version);

    if (input.kind === 'revise') {
      addCandidate(db, unit, input, { id: proposal.proposal_id, candidateVersion: proposal.candidate_version + 1,
        revision: proposal.revision + 1, principal: rights.principal, baseVersion: proposal.base_version, createdAt: now });
    }
    db.bumpHome(tenantId, [unit.head_employee_id, rights.reviewerId, rights.chiefId]);
    refreshCharterAssignments(db, tenantId);
    return { proposalId: proposal.proposal_id, candidateVersion: proposal.candidate_version + Number(input.kind === 'revise'),
      revision: proposal.revision + 1, state: input.kind === 'revise' ? 'pending_review' as const : state, publishedVersion };
  });
}
