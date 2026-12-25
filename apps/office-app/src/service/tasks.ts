import { proposal } from './governance.js';
import { executionAllowed, checkNewPlan, checkScope, currentApproval, planSubmission, taskScope, verifyExecution, verifyTask,
  type Goal, type Approval, type Scope } from './plans.js';
import { randomUUID } from 'node:crypto';
import type { EntityRef, HumanTaskReviewInput, HumanTaskReviewReceipt, TaskDraftReference, TaskStatus } from '../contracts.js';
import { writeMessage } from './chat.js';
import { employeePrincipal, HUMAN, iso, type EmployeeRow, type OfficeDb, OfficeError, parseTime, requireOffice, text } from './database.js';
import { tOffice } from '../i18n/index.js';
import { getOrgUnit, getPosition, getRoleKind, isCompanyHead,
  listChildDelegationCandidates, listRootDelegationCandidates } from './organization.js';
import { checkedLinks, childCounts, deliveryReceipt, deliveryStage, getConversation, getMessage, getTask, isTerminal, unresolvedChildren,
  visibleLinks, type TaskRow } from './read-model.js';
import { isRequiredUnitHandoffTask } from './router-handoff.js';
export { unresolvedChildren } from './read-model.js';

export interface NewTask {
  operationKey: string;
  title: string;
  assignee: EntityRef;
  brief: string;
  parentTask?: EntityRef;
  originMessage?: EntityRef;
  internalOnly?: boolean;
  assignedUnit?: EntityRef;
  reviewKind?: 'plan' | 'deliverable';
  predecessor?: string;
  affectedGoals?: string[];
  approval?: Approval;
  scope?: Scope;
  dueAt?: string;
}

export interface TaskObservation {
  taskId: string;
  revision: number;
  reqVersion: number;
  submissionId: string | null;
  draft?: TaskDraftReference;
}

export type TaskCommand =
  | { kind: 'submit_work'; governance?:string; goals?: readonly Goal[]; operationKey: string; result: string; links?: readonly EntityRef[] }
  | { kind: 'review_work'; approveAction?:'create_unit'|'retire_unit'; operationKey: string; decision: 'accept' | 'revise'; feedback?: string }
  | { kind: 'update_requirements'; scope?:Scope; approval?:Approval; operationKey: string; brief: string; reason: string; links?: readonly EntityRef[] }
  | { kind: 'reassign'; operationKey: string; assignee: EntityRef; assignedUnit?: EntityRef; reason: string }
  | { kind: 'set_hold'; operationKey: string; held: boolean };

interface RequirementRow {
  req_version: number;
  author_id: string;
  brief: string;
  reason: string | null;
  links: string;
  created_at: number;
}

interface SubmissionRow {
  plan_goals: string | null;
  governance_payload: string|null;
  submission_id: string;
  sub_version: number;
  req_version: number;
  submitter_id: string;
  result: string | null;
  links: string;
  delivery_message_id: string | null;
  delivery_operation_key: string | null;
  created_at: number;
}

interface ChangeRow {
  revision: number;
  kind: 'accept' | 'revise' | 'update_requirements' | 'reassign';
  req_version: number;
  sub_version: number | null;
  actor_id: string | null;
  feedback: string | null;
  feedback_message_id: string | null;
  old_assignee_id: string | null;
  new_assignee_id: string | null;
  created_at: number;
}

function parentOf(db: OfficeDb, task: TaskRow): TaskRow | undefined {
  return task.parent_id === null ? undefined : getTask(db, task.tenant_id, task.parent_id);
}

export function readTaskRequirement(db: OfficeDb, tenantId: string, taskId: string, reqVersion: number) {
  return db.get<Pick<RequirementRow, 'brief' | 'links'>>(
    'SELECT brief, links FROM requirements WHERE tenant_id = ? AND task_id = ? AND req_version = ?',
    tenantId, taskId, reqVersion);
}

export function readModelHandoffSource(db: OfficeDb, actor: EmployeeRow, taskId: string) {
  text(taskId, 'task ID');
  const unblocked = (task: TaskRow) => {
    if (task.held || task.status === 'cancelled') return false;
    const parent = parentOf(db, task);
    return !parent || !parent.held && !isTerminal(parent);
  };
  const excerpt = (task: TaskRow, brief: string) =>
    ({ taskId: task.task_id, revision: task.revision, reqVersion: task.req_version, brief });

  const task = getTask(db, actor.tenant_id, taskId);
  requireOffice((task.assignee_id === actor.employee_id || task.reviewer_id === actor.employee_id) &&
    !isTerminal(task) && unblocked(task), 'NOT_FOUND', 'The requested task source is unavailable.');
  const current = readTaskRequirement(db, task.tenant_id, task.task_id, task.req_version);
  requireOffice(current, 'OFFICE_STORAGE_ERROR', 'The current task requirements are unavailable.');
  const evidence: ReturnType<typeof excerpt>[] = [];
  const seen = new Set([taskId]);
  for (const ref of JSON.parse(current.links) as EntityRef[]) {
    if (ref.entity_type !== 'task' || seen.has(ref.id)) continue;
    seen.add(ref.id);
    let linked: TaskRow;
    try {
      // Task references use the existing tenant-scoped Office read ACL; do not resolve other kinds of links.
      linked = getTask(db, actor.tenant_id, ref.id);
    } catch (error) {
      if (error instanceof OfficeError && error.code === 'NOT_FOUND') continue;
      throw error;
    }
    if (!unblocked(linked)) continue;
    const linkedRequirement = readTaskRequirement(db, linked.tenant_id, linked.task_id, linked.req_version);
    if (linkedRequirement) evidence.push(excerpt(linked, linkedRequirement.brief));
  }
  return { ...excerpt(task, current.brief), evidence };
}

export function touchTaskParties(db: OfficeDb, task: TaskRow, other: Iterable<string> = []): void {
  const affected = new Set([task.assignee_id, ...other]);
  if (task.reviewer_id) affected.add(task.reviewer_id);
  const parent = parentOf(db, task);
  if (parent) {
    affected.add(parent.assignee_id);
    if (parent.reviewer_id) affected.add(parent.reviewer_id);
  }
  db.bumpHome(task.tenant_id, affected);
}

export function notifyTaskParty(db: OfficeDb, task: TaskRow, employeeId: string | null): void {
  if (employeeId !== null && db.installation(task.tenant_id, employeeId) && db.employee(task.tenant_id, employeeId, false).active) {
    db.enqueue(task.tenant_id, employeeId, 'task', task.task_id);
  }
}

function requireAssignee(db: OfficeDb, actor: EmployeeRow, child: boolean, ref: EntityRef, internal: boolean, unit?: EntityRef) {
  requireOffice(ref.entity_type === 'employee' && (!unit || unit.entity_type === 'org_unit'), 'NOT_FOUND', 'Invalid assignment.');
  const eligible = (child ? listChildDelegationCandidates : listRootDelegationCandidates)(db,actor,internal)
    .filter(item => item.employeeId === ref.id && (!unit || item.unitId === unit.id));
  requireOffice(eligible.length, 'NOT_FOUND', 'The proposed assignee is unavailable.');
  requireOffice(eligible.length === 1, 'INVALID_INPUT', 'Choose assigned_unit for this assignment.');
  return getOrgUnit(db,actor.tenant_id,eligible[0]!.unitId);
}

export function observation(task: TaskRow): TaskObservation {
  return { taskId: task.task_id, revision: task.revision, reqVersion: task.req_version, submissionId: task.latest_submission_id };
}

export function requireObservation(current: TaskRow, observed: TaskObservation): void {
  requireOffice(current.revision === observed.revision && current.req_version === observed.reqVersion &&
    current.latest_submission_id === observed.submissionId, 'REVISION_CONFLICT', 'The task changed. Inspect the current task before retrying.');
}

export function createTask(db: OfficeDb, actor: EmployeeRow, input: NewTask): TaskObservation {
  const tenantId = actor.tenant_id;
  const principal = employeePrincipal(actor.employee_id);
  text(input.title, 'task title', 300);
  text(input.brief, 'task requirements', 16384);
  const due = input.dueAt === undefined ? null : parseTime(input.dueAt);
  const parent = input.parentTask ? getTask(db, tenantId, input.parentTask.id) : undefined;
  let origin: string | null = null;
  if (parent) {
    requireOffice(input.parentTask?.entity_type === 'task' && parent.parent_id === null &&
      parent.assignee_id === actor.employee_id, 'FORBIDDEN', 'Only the employee assigned to a root task can delegate its child work.');
    requireOffice(input.originMessage === undefined && input.internalOnly === undefined,
      'INVALID_INPUT', 'Use parent_task to link a child to the original work. Reserve origin_message and internal_only for a root task.');
  } else {
    const internal = input.internalOnly === true;
    requireOffice(Boolean(input.originMessage) !== internal && (input.internalOnly === undefined || internal),
      'INVALID_INPUT', 'Choose one source for a root. Use origin_message for the exact Owner request or internal_only for work initiated within the company.');
    if (input.originMessage) {
      requireOffice(input.originMessage.entity_type === 'message', 'NOT_FOUND', 'The origin message is unavailable.');
      const message = getMessage(db, tenantId, input.originMessage.id, principal);
      requireOffice(message.author === HUMAN, 'NOT_FOUND', 'The origin message is unavailable.');
      origin = message.message_id;
    }
  }
  const personal = parent === undefined && origin !== null && input.assignee.entity_type === 'employee' &&
    input.assignee.id === actor.employee_id;
  return db.operation(tenantId, principal, input.operationKey, { kind: 'create_task', ...input }, () => {
    requireOffice(!parent || !isTerminal(parent), 'TASK_CLOSED', 'The parent task can no longer delegate work.');
    requireOffice(!parent?.held, 'TASK_ACTION_UNAVAILABLE', 'The parent task is on hold for coordination.');
    requireOffice(parent || personal || isCompanyHead(db, actor), 'FORBIDDEN', 'Only the current company head may delegate a root task.');
    const plan = input.reviewKind === 'plan';
    if (plan) {
      requireOffice(isCompanyHead(db,actor), 'FORBIDDEN', 'Only the current company head can prepare a plan.');
      requireOffice(personal && origin, 'INVALID_INPUT',
        'For plan=true, assign the plan to your own employee reference and use the original Owner message as origin_message. Omit parent_task and internal_only.');
      requireOffice(input.approval === undefined && input.scope === undefined, 'INVALID_INPUT',
        'For plan=true, omit scope and approval from create_task and retry. Put scope in each goals[].scope when you submit_work. Use approval and scope on execution tasks only after Owner approval.');
      checkNewPlan(db,tenantId,origin,input.predecessor,input.affectedGoals);
    } else {
      requireOffice(input.predecessor===undefined && !input.affectedGoals, 'INVALID_INPUT','Plan fields require a plan.');
      if (origin) {
        verifyExecution(db,tenantId,origin,input.approval,input.scope);
        if (input.approval) {
          const prior=db.get<TaskRow>('SELECT * FROM tasks WHERE tenant_id=? AND origin_message_id=? AND plan_goal_key=?',
            tenantId,origin,input.approval.goal);
          if (prior) {
            requireOffice(prior.approved_plan_submission_id===input.approval.submissionId && prior.assignee_id===input.assignee.id &&
              !isTerminal(prior), 'REVISION_CONFLICT','Inspect the existing execution root.');
            return observation(prior);
          }
          requireOffice(!db.get(`SELECT 1 FROM tasks WHERE tenant_id=? AND origin_message_id=? AND review_kind='deliverable'
            AND plan_goal_key IS NULL AND status NOT IN ('accepted','cancelled')`,tenantId,origin),
            'REVISION_CONFLICT','Resolve the earlier work before dispatch.');
        }
      } else {
        requireOffice(!input.approval,'INVALID_INPUT','Only execution roots can select a goal.');
        if (parent) {
          verifyTask(db,parent);
          if (parent.review_kind==='plan') requireOffice(awaitsSubmission(parent.status),'TASK_ACTION_UNAVAILABLE','Research is closed.');
          if (parent.plan_goal_key) checkScope(db,tenantId,input.scope,taskScope(db,parent));
          else requireOffice(!input.scope,'INVALID_INPUT','Unexpected child scope.');
        } else requireOffice(!input.scope,'INVALID_INPUT','Unexpected scope.');
      }
    }
    const unit = personal ? getOrgUnit(db, tenantId, getPosition(db,tenantId,actor.position_id).unit_id)
      : requireAssignee(db, actor, !!parent, input.assignee, parent ? !!parent.internal_only : !!input.internalOnly, input.assignedUnit);
    requireOffice(!personal || (!input.assignedUnit && unit.system_role !== 'org_design' && unit.accepting_work === 1),
      'FORBIDDEN','Personal work unavailable.');
    const assignee = db.employee(tenantId,input.assignee.id);
    const id = randomUUID();
    const now = db.now();
    db.run(`INSERT INTO tasks (tenant_id, task_id, parent_id, title, assignee_id, reviewer_kind, reviewer_id, status, revision, req_version,
      due_at, origin_message_id, internal_only, assigned_unit_id, assigned_charter_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'assigned', 1, 1, ?, ?, ?, ?, ?, ?, ?)`,
    tenantId, id, parent?.task_id ?? null, input.title, assignee.employee_id, personal ? 'human' : 'employee',
    personal ? null : actor.employee_id, due, origin,
    input.internalOnly === true ? 1 : 0, unit.unit_id, unit.charter_version, now, now);
    db.run(`INSERT INTO requirements (tenant_id, task_id, req_version, author_id, brief, links, created_at) VALUES (?, ?, 1, ?, ?, ?, ?)`,
      tenantId, id, actor.employee_id, input.brief, '[]', now);
    if (plan || input.approval) db.run(`UPDATE tasks SET review_kind=?,predecessor_plan_task_id=?,
      approved_plan_task_id=?,approved_plan_submission_id=?,plan_goal_key=? WHERE tenant_id=? AND task_id=?`,
      plan?'plan':'deliverable',input.predecessor ?? null,input.approval?.taskId ?? null,input.approval?.submissionId ?? null,
      input.approval?.goal ?? null,tenantId,id);
    if (input.affectedGoals || input.scope) db.run(`UPDATE requirements SET affected_goals=?,execution_scope=?,approval_basis=?
      WHERE tenant_id=? AND task_id=? AND req_version=1`,JSON.stringify(input.affectedGoals ?? null),JSON.stringify(input.scope ?? null),
      JSON.stringify(input.approval ?? (parent && currentApproval(parent)) ?? null),tenantId,id);
    const task = getTask(db, tenantId, id);
    touchTaskParties(db, task);
    if (!personal) db.enqueue(tenantId, assignee.employee_id, 'task', id);
    return observation(task);
  }, { recheck: result => { getTask(db, tenantId, result.taskId); } });
}

export function awaitsSubmission(status: TaskStatus): boolean {
  return status === 'assigned' || status === 'revision_requested';
}

function personalTaskConversation(db: OfficeDb, task: TaskRow, principal: string) {
  requireOffice(task.reviewer_kind === 'human' && task.origin_message_id !== null && task.parent_id === null,
    'NOT_FOUND', 'The requested review is unavailable.');
  const origin = getMessage(db, task.tenant_id, task.origin_message_id, principal);
  const conversation = getConversation(db, task.tenant_id, origin.conversation_id, employeePrincipal(task.assignee_id));
  requireOffice(origin.author === HUMAN, 'NOT_FOUND', 'The original request is unavailable.');
  return conversation;
}

function requireReviewableSubmission(db: OfficeDb, task: TaskRow, latest: SubmissionRow | undefined, decision: unknown): asserts latest is SubmissionRow {
  requireOffice(task.status === 'pending_review' && !task.held && latest?.req_version === task.req_version,
    'REVISION_CONFLICT', 'The current submission or requirement changed.');
  requireOffice(decision === 'accept' || decision === 'revise', 'INVALID_INPUT', 'Select accept or revise.');
  if (decision === 'accept') {
    requireOffice(!unresolvedChildren(db, task), 'REVISION_CONFLICT', 'Resolve all child tasks before accepting this work.');
  }
}

export function taskCommands(db: OfficeDb, actor: EmployeeRow, current: TaskRow): TaskCommand['kind'][] {
  const parent = parentOf(db, current);
  if (isTerminal(current) || parent && isTerminal(parent)) return [];
  const available: TaskCommand['kind'][] = [];
  const isAssignee = current.assignee_id === actor.employee_id;
  const isReviewer = current.reviewer_id === actor.employee_id;
  if (!executionAllowed(db,current)) {
    if (isReviewer && !current.parent_id && current.plan_goal_key && !unresolvedChildren(db,current)) return ['update_requirements'];
    return [];
  }
  if (!current.held) {
    if (isAssignee && awaitsSubmission(current.status)) available.push('submit_work');
    if (isReviewer && current.status === 'pending_review') available.push('review_work');
  }
  if (isReviewer) available.push('set_hold');
  if (isReviewer && !unresolvedChildren(db, current)) {
    available.push('update_requirements');
    if (!isRequiredUnitHandoffTask(db, current.tenant_id, current.task_id)) {
      const candidates = current.parent_id === null ? listRootDelegationCandidates(db, actor, !!current.internal_only) : listChildDelegationCandidates(db, actor, !!parent?.internal_only);
      if (candidates.some(candidate => candidate.employeeId !== current.assignee_id)) available.push('reassign');
    }
  }
  return available;
}

export function updateTask(db: OfficeDb, actor: EmployeeRow, observed: TaskObservation, command: TaskCommand): TaskObservation {
  const tenantId = actor.tenant_id;
  const principal = employeePrincipal(actor.employee_id);
  const current = getTask(db, tenantId, observed.taskId);
  const links = 'links' in command ? checkedLinks(db, tenantId, principal, command.links) : [];
  return db.operation(tenantId, principal, command.operationKey, { observed, command, links }, () => {
    if (command.kind==='update_requirements' && command.approval) {
      requireOffice(current.origin_message_id && command.approval.goal === current.plan_goal_key,
        'FORBIDDEN','Rebind only the same goal.');
      verifyExecution(db,tenantId,current.origin_message_id,command.approval,command.scope);
    } else if (command.kind!=='set_hold' || !command.held) verifyTask(db,current);
    const required = command.kind === 'submit_work' ? current.assignee_id : current.reviewer_id;
    requireOffice(actor.employee_id === required,
      'FORBIDDEN', 'The employee does not hold this task responsibility.');
    requireObservation(current, observed);
    requireOffice(taskCommands(db, actor, current).includes(command.kind), 'TASK_ACTION_UNAVAILABLE',
      'This action is unavailable in the current task state.');
    const now = db.now();
    const nextRev = current.revision + 1;
    if (command.kind === 'set_hold') {
      requireOffice(typeof command.held === 'boolean' &&
        Object.keys(command).every(key => ['kind', 'held', 'operationKey'].includes(key)),
        'INVALID_INPUT', 'Set or release this task hold.');
      if (Boolean(current.held) === command.held) return observation(current);
      db.run('UPDATE tasks SET held = ?, revision = ?, updated_at = ? WHERE tenant_id = ? AND task_id = ?',
        Number(command.held), nextRev, now, tenantId, current.task_id);
      const result = getTask(db, tenantId, current.task_id);
      touchTaskParties(db, result);
      notifyTaskParty(db, result, result.assignee_id);
      return observation(result);
    }
    const latest = current.latest_submission_id ? db.get<SubmissionRow>(
      'SELECT * FROM submissions WHERE tenant_id = ? AND submission_id = ?', tenantId, current.latest_submission_id) : undefined;
    let notify: string | null = null;
    let draft: TaskDraftReference | undefined;
    let status = current.status;
    let reqVersion = current.req_version;
    let submissionId = current.latest_submission_id;
    let assigneeId = current.assignee_id;
    let history: { kind: ChangeRow['kind']; feedback: string | null; newAssignee: string | null } | undefined;
    switch (command.kind) {
      case 'submit_work': {
        const goals = planSubmission(db,current,command.goals);
        if (goals) requireOffice(!unresolvedChildren(db,current) && isCompanyHead(db,actor),
          'TASK_ACTION_UNAVAILABLE','The Chief must close all research before submission.');
        const governance = command.governance===undefined ? null : JSON.stringify(proposal(db,current,command.governance));
        const details = governance ? [tOffice('tasks.governanceHeading'), governance] :
          goals ? [tOffice('tasks.goalsHeading'), ...command.goals!.map(g => [
            ...(g.existingTaskId ? [tOffice(g.stop ? 'tasks.existingStop' : 'tasks.existingKeep', { id: g.existingTaskId })] : []),
            tOffice(g.stop ? 'tasks.goalStop' : 'tasks.goalItem', { key: g.key, result: g.result }),
            tOffice('tasks.acceptance', { text: g.acceptance }),
            tOffice('tasks.scope', { items: g.scope.objects.join(tOffice('tasks.listSeparator')) }),
            ...(g.scope.start ? [tOffice('tasks.dateRange', { start: g.scope.start, end: g.scope.endExclusive ?? '', tz: g.scope.timezone ?? '' })] : []),
          ].join('\n'))] : [];
        const resultText = [command.result, ...details.map((part, i) => i === 0 ? part :
          part.split('\n').map(line => '    ' + line).join('\n'))].join('\n\n');
        text(resultText, 'submitted work', 16384);
        const reviewer = current.reviewer_id === null ? HUMAN : employeePrincipal(current.reviewer_id);
        checkedLinks(db, tenantId, reviewer, links);
        const latestVersion = db.get<{ version: number }>(`SELECT COALESCE(MAX(sub_version), 0) AS version FROM submissions
          WHERE tenant_id = ? AND task_id = ?`, tenantId, current.task_id)?.version ?? 0;
        submissionId = randomUUID();
        if (current.reviewer_kind === 'human') {
          const conversation = personalTaskConversation(db, current, principal);
          const message = writeMessage(db, conversation, principal, resultText, links, []);
          draft = { conversationId: message.conversation_id, messageId: message.message_id, sentAt: iso(message.created_at) };
        }
        db.run(`INSERT INTO submissions (tenant_id, task_id, submission_id, sub_version, req_version, submitter_id, result, links,
          delivery_message_id, delivery_operation_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        tenantId, current.task_id, submissionId, latestVersion + 1, reqVersion, actor.employee_id,
        draft ? null : resultText, JSON.stringify(draft ? [] : links), draft?.messageId ?? null, draft ? command.operationKey : null, now);
        if (governance) db.run('UPDATE submissions SET governance_payload=? WHERE tenant_id=? AND submission_id=?',governance,tenantId,submissionId);
        if (goals) db.run('UPDATE submissions SET plan_goals=? WHERE tenant_id=? AND submission_id=?',goals,tenantId,submissionId);
        status = 'pending_review';
        notify = current.reviewer_id;
        break;
      }
      case 'review_work':
        requireReviewableSubmission(db, current, latest, command.decision);
        if (latest.governance_payload && command.decision==='accept') {
          requireOffice(latest.submitter_id===current.assignee_id && command.approveAction===proposal(db,current,latest.governance_payload).actionKind,
            'FORBIDDEN','Explicitly approve this governance action or request revision.');
        } else requireOffice(!command.approveAction,'INVALID_INPUT','No governance action to approve.');
        if (command.decision === 'accept') checkedLinks(db, tenantId, principal, JSON.parse(latest.links) as EntityRef[]);
        if (command.decision === 'revise' || command.feedback !== undefined) text(command.feedback, 'review feedback', 8192);
        status = command.decision === 'accept' ? 'accepted' : 'revision_requested';
        history = { kind: command.decision, feedback: command.feedback ?? null, newAssignee: null };
        if (command.decision === 'revise') notify = current.assignee_id;
        break;
      case 'update_requirements':
        text(command.brief, 'task requirements', 16384);
        text(command.reason, 'change reason', 8192);
        checkedLinks(db, tenantId, employeePrincipal(current.assignee_id), links);
        const root = parentOf(db,current) ?? current;
        if (root.plan_goal_key) {
          if (root===current) verifyExecution(db,tenantId,current.origin_message_id!,command.approval ?? currentApproval(current),command.scope);
          else checkScope(db,tenantId,command.scope,taskScope(db,root));
        } else requireOffice(!command.scope,'INVALID_INPUT','Unexpected scope.');
        reqVersion += 1;
        db.run(`INSERT INTO requirements (tenant_id, task_id, req_version, author_id, brief, reason, links, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, tenantId, current.task_id, reqVersion, actor.employee_id, command.brief,
        command.reason, JSON.stringify(links), now);
        if (command.approval) db.run('UPDATE tasks SET approved_plan_task_id=?,approved_plan_submission_id=? WHERE tenant_id=? AND task_id=?',
          command.approval.taskId,command.approval.submissionId,tenantId,current.task_id);
        if (command.scope) db.run('UPDATE requirements SET execution_scope=?,approval_basis=? WHERE tenant_id=? AND task_id=? AND req_version=?',
          JSON.stringify(command.scope),JSON.stringify(command.approval ?? currentApproval(root)),tenantId,current.task_id,reqVersion);
        status = 'assigned';
        submissionId = null;
        notify = current.assignee_id;
        history = { kind: command.kind, feedback: command.reason, newAssignee: null };
        break;
      case 'reassign': {
        text(command.reason, 'reassignment reason', 8192);
        const unit = requireAssignee(db,actor,!!current.parent_id,command.assignee,
          !!(parentOf(db,current) ?? current).internal_only, command.assignedUnit);
        const replacement = db.employee(tenantId,command.assignee.id);
        db.run('UPDATE tasks SET assigned_unit_id=?,assigned_charter_version=? WHERE tenant_id=? AND task_id=?',
          unit.unit_id,unit.charter_version,tenantId,current.task_id);
        requireOffice(replacement.employee_id !== current.assignee_id, 'INVALID_INPUT', 'Select an eligible replacement assignee.');
        const requirement = db.get<Pick<RequirementRow, 'links'>>(
          'SELECT links FROM requirements WHERE tenant_id = ? AND task_id = ? AND req_version = ?', tenantId, current.task_id, reqVersion);
        requireOffice(requirement, 'OFFICE_STORAGE_ERROR', 'The current task requirements are unavailable.');
        checkedLinks(db, tenantId, employeePrincipal(replacement.employee_id), JSON.parse(requirement.links) as EntityRef[]);
        assigneeId = replacement.employee_id;
        status = 'assigned';
        submissionId = null;
        notify = assigneeId;
        history = { kind: command.kind, feedback: command.reason, newAssignee: assigneeId };
        break;
      }
    }
    db.run(`UPDATE tasks SET assignee_id = ?, status = ?, revision = ?, req_version = ?, latest_submission_id = ?, updated_at = ?
      WHERE tenant_id = ? AND task_id = ?`, assigneeId, status, nextRev, reqVersion, submissionId, now, tenantId, current.task_id);
    if (history) db.run(`INSERT INTO task_changes (tenant_id, task_id, revision, kind, req_version, sub_version, actor_id, feedback,
      old_assignee_id, new_assignee_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    tenantId, current.task_id, nextRev, history.kind, reqVersion, latest?.sub_version ?? null, actor.employee_id, history.feedback,
    history.newAssignee === null ? null : current.assignee_id, history.newAssignee, now);
    const result = getTask(db, tenantId, current.task_id);
    if (history?.newAssignee) db.run(`UPDATE task_changes SET old_unit_id=?,new_unit_id=?
      WHERE tenant_id=? AND task_id=? AND revision=?`,current.assigned_unit_id,result.assigned_unit_id,tenantId,current.task_id,nextRev);
    touchTaskParties(db, result, [current.assignee_id]);
    if (notify) notifyTaskParty(db, result, notify);
    return draft ? { ...observation(result), draft } : observation(result);
  });
}

export function reviewHumanTask(db: OfficeDb, tenantId: string, taskId: string, input: HumanTaskReviewInput): HumanTaskReviewReceipt {
  requireOffice(Object.keys(input).every(key => ['operationKey', 'expectedTaskRevision', 'expectedReqVersion', 'submissionId',
    'decision', 'feedback'].includes(key)), 'INVALID_INPUT', 'Submit only a decision on the selected draft.');
  requireOffice(Number.isSafeInteger(input.expectedTaskRevision) && input.expectedTaskRevision > 0 &&
    Number.isSafeInteger(input.expectedReqVersion) && input.expectedReqVersion > 0, 'INVALID_INPUT', 'Inspect the current task revision.');
  text(input.submissionId, 'submission ID');
  const task = getTask(db, tenantId, taskId);
  const conversation = personalTaskConversation(db, task, HUMAN);
  return db.operation(tenantId, HUMAN, input.operationKey, { kind: 'review_personal_task', taskId, ...input }, () => {
    requireObservation(task, { taskId, revision: input.expectedTaskRevision, reqVersion: input.expectedReqVersion,
      submissionId: input.submissionId });
    const draft = db.get<SubmissionRow>(`SELECT * FROM submissions
      WHERE tenant_id = ? AND task_id = ? AND submission_id = ?`, tenantId, taskId, input.submissionId);
    if (input.decision==='accept') verifyTask(db,task);
    requireReviewableSubmission(db, task, draft, input.decision);
    requireOffice(draft.delivery_message_id && draft.delivery_operation_key, 'OFFICE_STORAGE_ERROR', 'The draft delivery is unavailable.');
    const message = getMessage(db, tenantId, draft.delivery_message_id, HUMAN);
    const sender = employeePrincipal(draft.submitter_id);
    const sent = db.receipt(tenantId, sender, draft.delivery_operation_key) as TaskObservation | undefined;
    requireOffice(message.conversation_id === conversation.conversation_id && message.author === sender &&
      draft.submitter_id === task.assignee_id && sent?.taskId === taskId && sent.submissionId === draft.submission_id &&
      sent.draft?.messageId === message.message_id, 'OFFICE_STORAGE_ERROR', 'The original draft delivery could not be confirmed.');
    if (input.decision === 'accept') checkedLinks(db, tenantId, HUMAN, JSON.parse(message.links) as EntityRef[]);

    let feedbackMessageId: string | null = null;
    if (input.decision === 'revise') {
      text(input.feedback, 'review feedback', 8192);
      feedbackMessageId = writeMessage(db, conversation, HUMAN, input.feedback, [{ entity_type: 'task', id: taskId }], []).message_id;
    } else requireOffice(input.feedback === undefined, 'INVALID_INPUT', 'Use the revision decision to send feedback.');

    const revision = task.revision + 1;
    const now = db.now();
    db.run(`UPDATE tasks SET status = ?, revision = ?, updated_at = ? WHERE tenant_id = ? AND task_id = ?`,
      input.decision === 'accept' ? 'accepted' : 'revision_requested', revision, now, tenantId, taskId);
    db.run(`INSERT INTO task_changes (tenant_id, task_id, revision, kind, req_version, sub_version, actor_kind, feedback_message_id,
      created_at) VALUES (?, ?, ?, ?, ?, ?, 'human', ?, ?)`,
    tenantId, taskId, revision, input.decision, task.req_version, draft.sub_version, feedbackMessageId, now);
    const current = getTask(db, tenantId, taskId);
    touchTaskParties(db, current);
    if (task.review_kind === 'plan' && input.decision === 'accept') {
      const goals: Goal[] = JSON.parse(draft.plan_goals!);
      planSubmission(db, task, goals);
      for (const goal of goals) {
        if (!goal.stop || !goal.existingTaskId) continue;
        db.run('UPDATE tasks SET delivery_stopped_by=? WHERE tenant_id=? AND task_id=?',
          input.submissionId, tenantId, goal.existingTaskId);
        touchTaskParties(db, getTask(db, tenantId, goal.existingTaskId));
      }
    }
    if (task.review_kind==='plan' || input.decision === 'revise') notifyTaskParty(db, current, task.assignee_id);
    else {
      db.run(`INSERT INTO human_deliveries (tenant_id, root_task_id, terminal_revision, human_target, receipt_id,
        operation_key, status, delivered_message_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'delivered', ?, ?)`,
      tenantId, taskId, revision, HUMAN, randomUUID(), draft.delivery_operation_key, message.message_id, now);
    }
    return { task: observation(current), delivery: deliveryReceipt(db, current) };
  });
}

const ownerParticipant = { kind: 'human_owner' as const, employeeId: null, name: 'Owner', displayName: 'Owner', role: null };

function participant(db: OfficeDb, tenantId: string, employeeId: string) {
  const row = db.employee(tenantId, employeeId, false);
  const role = getRoleKind(db, tenantId, getPosition(db, tenantId, row.position_id, false).role_kind_id, false).code;
  return { kind: 'agent' as const, employeeId, name: row.name, displayName: row.name, role: role === 'chief_router' ? 'chief' as const : role,
    employmentStatus: row.active === 1 ? 'active' as const : 'inactive' as const };
}

export function taskSummary(db: OfficeDb, task: TaskRow, principal: string) {
  const { tenant_id: tenantId } = task;
  const assignee = db.employee(tenantId, task.assignee_id, false);
  const unit = getOrgUnit(db, tenantId, getPosition(db, tenantId, assignee.position_id, false).unit_id, false);
  let originMessageRef: { conversationId: string; messageId: string } | null = null;
  if (task.origin_message_id) {
    const ref = { entity_type: 'message', id: task.origin_message_id } as const;
    if (visibleLinks(db, tenantId, principal, JSON.stringify([ref])).length) {
      const origin = getMessage(db, tenantId, task.origin_message_id, principal);
      originMessageRef = { conversationId: origin.conversation_id, messageId: origin.message_id };
    }
  }
  const receipt = task.parent_id === null && task.origin_message_id !== null && originMessageRef !== null ? deliveryReceipt(db, task) : null;
  return {
    taskId: task.task_id,
    parentId: task.parent_id,
    level: task.parent_id === null ? 'root' as const : 'child' as const,
    title: task.title,
    assignedUnitId: task.assigned_unit_id, assignedCharterVersion: task.assigned_charter_version,
    departmentId: unit.unit_id,
    departmentName: unit.name,
    assignee: participant(db, tenantId, task.assignee_id),
    reviewer: task.reviewer_id === null ? ownerParticipant : participant(db, tenantId, task.reviewer_id),
    status: task.status,
    ...(!isTerminal(task) && task.held === 1 && { held: true as const }),
    currentReqVersion: task.req_version,
    latestSubmissionId: task.latest_submission_id,
    revision: task.revision,
    dueAt: task.due_at === null ? null : iso(task.due_at),
    originMessageRef,
    internalOnly: task.parent_id === null ? Boolean(task.internal_only) : null,
    cancellationCleanupStatus: task.cleanup_status,
    deliveryStage: task.review_kind!=='plan' && task.parent_id === null && task.origin_message_id ? deliveryStage(task, receipt) : null,
    deliveryReceipt: receipt,
    childCounts: childCounts(db, task),
    updatedAt: iso(task.updated_at),
  };
}

export function taskDetail(db: OfficeDb, task: TaskRow, viewer: string, currentOnly = false) {
  const { tenant_id: tenantId, task_id: taskId } = task;
  const parent = parentOf(db, task);
  const requirements = db.all<RequirementRow>(`SELECT * FROM requirements WHERE tenant_id = ? AND task_id = ?
    AND (? = 0 OR req_version = ?) ORDER BY req_version`, tenantId, taskId, Number(currentOnly), task.req_version);
  const submissions = db.all<SubmissionRow>(`SELECT * FROM submissions WHERE tenant_id = ? AND task_id = ?
    AND (? = 0 OR submission_id = ?) ORDER BY sub_version`, tenantId, taskId, Number(currentOnly), task.latest_submission_id);
  const changes = db.all<ChangeRow>(`SELECT * FROM task_changes WHERE tenant_id = ? AND task_id = ?
    ORDER BY revision DESC LIMIT ?`, tenantId, taskId, currentOnly ? 1 : -1);
  const children = db.all<TaskRow>('SELECT * FROM tasks WHERE tenant_id = ? AND parent_id = ? ORDER BY created_at, task_id', tenantId, taskId);
  const canReadDrafts = task.reviewer_kind === 'human' && (viewer === HUMAN || viewer === employeePrincipal(task.assignee_id));
  return {
    task: taskSummary(db, task, viewer),
    parentSummary: parent ? taskSummary(db, parent, viewer) : null,
    children: children.slice(0, currentOnly ? 10 : children.length).map(child => taskSummary(db, child, viewer)),
    requirements: requirements.map(row => ({ reqVersion: row.req_version, author: participant(db, tenantId, row.author_id),
      briefMarkdown: row.brief, reason: row.reason, links: visibleLinks(db, tenantId, viewer, row.links), createdAt: iso(row.created_at) })),
    submissions: submissions.map(row => {
      const draft = canReadDrafts && row.delivery_message_id ? getMessage(db, tenantId, row.delivery_message_id, viewer) : null;
      return { submissionId: row.submission_id, subVersion: row.sub_version, reqVersion: row.req_version,
        ...(viewer === HUMAN && row.governance_payload && task.status === 'accepted' &&
          task.latest_submission_id === row.submission_id && JSON.parse(row.governance_payload).actionKind === 'create_unit' &&
          { approvedUnit: JSON.parse(row.governance_payload).unitName as string }),
        submitter: participant(db, tenantId, row.submitter_id), resultMarkdown: draft?.content ?? row.result,
        evidenceLinks: visibleLinks(db, tenantId, viewer, draft?.links ?? row.links), createdAt: iso(row.created_at),
        ...(draft && { draftMessageRef: { conversationId: draft.conversation_id, messageId: draft.message_id, sentAt: iso(draft.created_at) } }) };
    }),
    reviewsAndChanges: changes.reverse().map(row => ({ recordId: taskId + ':' + row.revision, kind: row.kind, reqVersion: row.req_version,
      subVersion: row.sub_version, actor: row.actor_id === null ? ownerParticipant : participant(db, tenantId, row.actor_id),
      feedbackOrReason: canReadDrafts && row.feedback_message_id ? getMessage(db, tenantId, row.feedback_message_id, viewer).content : row.feedback,
      fromAssignee: row.old_assignee_id === null ? null : participant(db, tenantId, row.old_assignee_id),
      toAssignee: row.new_assignee_id === null ? null : participant(db, tenantId, row.new_assignee_id),
      taskRevision: row.revision, createdAt: iso(row.created_at) })),
    ...(viewer === HUMAN && task.reviewer_kind === 'human' && task.status === 'pending_review' && !task.held &&
      { humanReview: { canAccept: !unresolvedChildren(db, task) && executionAllowed(db, task), ...(task.review_kind === 'plan' && { isPlan: true }) } }),
    asOf: iso(db.now()),
  };
}
