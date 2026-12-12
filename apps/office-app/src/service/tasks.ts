import { randomUUID } from 'node:crypto';
import type { EntityRef, TaskStatus } from '../contracts.js';
import { employeePrincipal, HUMAN, iso, type EmployeeRow, type OfficeDb, OfficeError, parseTime, requireOffice, text } from './database.js';
import { checkedLinks, childCounts, deliveryReceipt, deliveryStage, getMessage, getTask, isTerminal, visibleLinks, type TaskRow } from './read-model.js';
import { acknowledgeRouterHandoff, canAcknowledgeRouterHandoff, eligibleRouterHandoffMembers, notifyRouterHandoff, requireRouterHandoffAcknowledgment,
  routerHandoffCandidate, routerHandoffSuccessor, saveRouterHandoffDocument } from './router-handoff.js';

export interface NewTask {
  operationKey: string;
  title: string;
  assignee: EntityRef;
  brief: string;
  parentTask?: EntityRef;
  originMessage?: EntityRef;
  internalOnly?: boolean;
  handoffTo?: EntityRef;
  dueAt?: string;
}

export interface TaskObservation {
  taskId: string;
  revision: number;
  reqVersion: number;
  submissionId: string | null;
}

export type TaskCommand =
  | { kind: 'submit_work'; operationKey: string; result: string; links?: readonly EntityRef[] }
  | { kind: 'submit_handoff'; operationKey: string; body: string; candidateProof: string }
  | { kind: 'acknowledge_handoff'; operationKey: string }
  | { kind: 'review_work'; operationKey: string; decision: 'accept' | 'revise'; feedback?: string }
  | { kind: 'update_requirements'; operationKey: string; brief: string; reason: string; links?: readonly EntityRef[] }
  | { kind: 'reassign'; operationKey: string; assignee: EntityRef; reason: string }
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
  submission_id: string;
  sub_version: number;
  req_version: number;
  submitter_id: string;
  result: string;
  links: string;
  created_at: number;
}

interface ChangeRow {
  revision: number;
  kind: 'accept' | 'revise' | 'update_requirements' | 'reassign';
  req_version: number;
  sub_version: number | null;
  actor_id: string;
  feedback: string | null;
  old_assignee_id: string | null;
  new_assignee_id: string | null;
  created_at: number;
}

export function unresolvedChildren(db: OfficeDb, task: TaskRow): boolean {
  return Boolean(db.get(`SELECT 1 FROM tasks WHERE tenant_id = ? AND parent_id = ?
    AND status <> 'accepted' AND (status <> 'cancelled' OR cleanup_status <> 'settled')`, task.tenant_id, task.task_id));
}

function parentOf(db: OfficeDb, task: TaskRow): TaskRow | undefined {
  return task.parent_id === null ? undefined : getTask(db, task.tenant_id, task.parent_id);
}

export function readModelHandoffSource(db: OfficeDb, actor: EmployeeRow, taskId: string) {
  text(taskId, 'task ID');
  const unblocked = (task: TaskRow) => {
    if (task.held || task.status === 'cancelled') return false;
    const parent = parentOf(db, task);
    return !parent?.held && parent?.status !== 'cancelled';
  };
  const requirement = (task: TaskRow) => db.get<Pick<RequirementRow, 'brief' | 'links'>>(
    'SELECT brief, links FROM requirements WHERE tenant_id = ? AND task_id = ? AND req_version = ?',
    task.tenant_id, task.task_id, task.req_version);
  const excerpt = (task: TaskRow, brief: string) =>
    ({ taskId: task.task_id, revision: task.revision, reqVersion: task.req_version, brief });

  const task = getTask(db, actor.tenant_id, taskId);
  requireOffice((task.assignee_id === actor.employee_id || task.reviewer_id === actor.employee_id) &&
    !isTerminal(task) && unblocked(task), 'NOT_FOUND', 'The requested task source is unavailable.');
  const current = requirement(task);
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
    const linkedRequirement = requirement(linked);
    if (linkedRequirement) evidence.push(excerpt(linked, linkedRequirement.brief));
  }
  return { ...excerpt(task, current.brief), evidence };
}

export function touchTaskParties(db: OfficeDb, task: TaskRow, other: Iterable<string> = []): void {
  const affected = new Set([task.assignee_id, task.reviewer_id, ...other]);
  const successor = routerHandoffSuccessor(db, task);
  if (successor) affected.add(successor);
  const parent = parentOf(db, task);
  if (parent) {
    affected.add(parent.assignee_id);
    affected.add(parent.reviewer_id);
  }
  db.bumpHome(task.tenant_id, affected);
}

export function notifyTaskParty(db: OfficeDb, task: TaskRow, employeeId: string): void {
  if (db.installation(task.tenant_id, employeeId) && db.employee(task.tenant_id, employeeId, false).active) {
    db.enqueue(task.tenant_id, employeeId, 'task', task.task_id);
  }
}

function requireAssignee(db: OfficeDb, tenantId: string, child: boolean, departmentId: string | null, ref: EntityRef): EmployeeRow {
  requireOffice(ref.entity_type === 'employee', 'NOT_FOUND', 'The proposed assignee is unavailable.');
  const assignee = db.employee(tenantId, ref.id);
  requireOffice(child ? assignee.role === 'executor' && assignee.department_id === departmentId : assignee.role === 'department_router',
    'NOT_FOUND', 'The proposed assignee is unavailable.');
  requireOffice(db.installation(tenantId, assignee.employee_id), 'INSTALLATION_UNAVAILABLE', 'The proposed assignee has no current Office installation.');
  return assignee;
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
    requireOffice(input.parentTask?.entity_type === 'task' && actor.role === 'department_router' && parent.parent_id === null &&
      parent.assignee_id === actor.employee_id, 'FORBIDDEN', 'Only the assigned department supervisor may create a child task.');
    requireOffice(input.originMessage === undefined && input.internalOnly === undefined,
      'INVALID_INPUT', 'Use parent_task to link a child to the original work. Reserve origin_message and internal_only for a root task.');
  } else {
    requireOffice(actor.role === 'chief', 'FORBIDDEN', 'Only the Chief may create a root task.');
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
  const assignee = requireAssignee(db, tenantId, Boolean(parent), actor.department_id, input.assignee);
  return db.operation(tenantId, principal, input.operationKey, { kind: 'create_task', ...input }, () => {
    requireOffice(!parent || !isTerminal(parent), 'TASK_CLOSED', 'The parent task can no longer delegate work.');
    requireOffice(!parent?.held, 'TASK_ACTION_UNAVAILABLE', 'The parent task is on hold for coordination.');
    if (input.handoffTo !== undefined) {
      requireOffice(!parent && actor.role === 'chief' && input.internalOnly === true, 'INVALID_INPUT',
        'Choose a successor only for an internal root task initiated by the Chief.');
      requireOffice(input.handoffTo?.entity_type === 'employee' && eligibleRouterHandoffMembers(db, actor, assignee, input.handoffTo.id),
        'NOT_FOUND', 'The proposed successor is not a current Executor in the assigned supervisor’s department.');
    }
    const id = randomUUID();
    const now = db.now();
    db.run(`INSERT INTO tasks (tenant_id, task_id, parent_id, title, assignee_id, reviewer_id, status, revision, req_version,
      due_at, origin_message_id, internal_only, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'assigned', 1, 1, ?, ?, ?, ?, ?)`,
    tenantId, id, parent?.task_id ?? null, input.title, assignee.employee_id, actor.employee_id, due, origin,
    input.internalOnly === true ? 1 : 0, now, now);
    db.run(`INSERT INTO requirements (tenant_id, task_id, req_version, author_id, brief, links, created_at) VALUES (?, ?, 1, ?, ?, ?, ?)`,
      tenantId, id, actor.employee_id, input.brief, JSON.stringify(input.handoffTo === undefined ? [] : [input.handoffTo]), now);
    const task = getTask(db, tenantId, id);
    touchTaskParties(db, task);
    db.enqueue(tenantId, assignee.employee_id, 'task', id);
    return observation(task);
  }, { recheck: result => { getTask(db, tenantId, result.taskId); } });
}

export function awaitsSubmission(status: TaskStatus): boolean {
  return status === 'assigned' || status === 'revision_requested';
}

export function taskCommands(db: OfficeDb, actor: EmployeeRow, current: TaskRow): TaskCommand['kind'][] {
  const parent = parentOf(db, current);
  if (isTerminal(current) || parent?.status === 'cancelled') return [];
  const available: TaskCommand['kind'][] = [];
  const isAssignee = current.assignee_id === actor.employee_id;
  const isReviewer = current.reviewer_id === actor.employee_id;
  if (!current.held) {
    if (isAssignee && awaitsSubmission(current.status)) {
      available.push('submit_work');
      if (routerHandoffCandidate(db, current, actor)) available.push('submit_handoff');
    }
    if (isReviewer && current.status === 'pending_review') available.push('review_work');
    if (canAcknowledgeRouterHandoff(db, current, actor)) available.push('acknowledge_handoff');
  }
  if (isReviewer) available.push('set_hold');
  if (isReviewer && !unresolvedChildren(db, current)) {
    available.push('update_requirements');
    const candidate = current.parent_id === null ?
      db.get(`SELECT 1 FROM employees JOIN installations USING (tenant_id, employee_id)
        WHERE tenant_id = ? AND employee_id <> ? AND active = 1 AND revoked_at IS NULL AND role = 'department_router'`,
      current.tenant_id, current.assignee_id) :
      db.get(`SELECT 1 FROM employees JOIN installations USING (tenant_id, employee_id)
        WHERE tenant_id = ? AND employee_id <> ? AND active = 1 AND revoked_at IS NULL AND role = 'executor' AND department_id = ?`,
      current.tenant_id, current.assignee_id, actor.department_id);
    if (candidate) available.push('reassign');
  }
  return available;
}

export function updateTask(db: OfficeDb, actor: EmployeeRow, observed: TaskObservation, command: TaskCommand): TaskObservation {
  const tenantId = actor.tenant_id;
  const principal = employeePrincipal(actor.employee_id);
  const current = getTask(db, tenantId, observed.taskId);
  const required = command.kind === 'submit_work' || command.kind === 'submit_handoff' ? current.assignee_id : current.reviewer_id;
  requireOffice(command.kind === 'acknowledge_handoff' || actor.employee_id === required,
    'FORBIDDEN', 'The employee does not hold this task responsibility.');
  const links = 'links' in command ? checkedLinks(db, tenantId, principal, command.links) : [];
  return db.operation(tenantId, principal, command.operationKey, { observed, command, links }, () => {
    requireObservation(current, observed);
    if (command.kind === 'acknowledge_handoff') {
      requireOffice(Object.keys(command).every(key => key === 'kind' || key === 'operationKey'),
        'INVALID_INPUT', 'Acknowledge only the handoff shown on this task.');
      if (!acknowledgeRouterHandoff(db, current, actor)) return observation(current);
      db.run('UPDATE tasks SET revision = revision + 1, updated_at = ? WHERE tenant_id = ? AND task_id = ?',
        db.now(), tenantId, current.task_id);
      const result = getTask(db, tenantId, current.task_id);
      touchTaskParties(db, result, [actor.employee_id]);
      notifyTaskParty(db, result, result.reviewer_id);
      return observation(result);
    }
    requireOffice(taskCommands(db, actor, current).includes(command.kind), 'TASK_ACTION_UNAVAILABLE',
      'This action is unavailable in the current task state.');
    const now = db.now();
    const nextRev = current.revision + 1;
    if (command.kind === 'set_hold') {
      requireOffice(typeof command.held === 'boolean' &&
        Object.keys(command).every(key => ['kind', 'held', 'operationKey'].includes(key)),
        'INVALID_INPUT', 'Set or release this task hold.');
      if (Boolean(current.held) === command.held) return observation(current);
      db.ensureTaskHold();
      db.run('UPDATE tasks SET held = ?, revision = ?, updated_at = ? WHERE tenant_id = ? AND task_id = ?',
        Number(command.held), nextRev, now, tenantId, current.task_id);
      const result = getTask(db, tenantId, current.task_id);
      touchTaskParties(db, result);
      notifyTaskParty(db, result, result.assignee_id);
      return observation(result);
    }
    const latest = current.latest_submission_id ? db.get<SubmissionRow>(
      'SELECT * FROM submissions WHERE tenant_id = ? AND submission_id = ?', tenantId, current.latest_submission_id) : undefined;
    let notify: string | undefined;
    let handoffRecipient: string | undefined;
    let status = current.status;
    let reqVersion = current.req_version;
    let submissionId = current.latest_submission_id;
    let assigneeId = current.assignee_id;
    let history: { kind: ChangeRow['kind']; feedback: string | null; newAssignee: string | null } | undefined;
    switch (command.kind) {
      case 'submit_handoff':
      case 'submit_work': {
        if (command.kind === 'submit_handoff') {
          requireOffice(Object.keys(command).every(key => ['kind', 'operationKey', 'body', 'candidateProof'].includes(key)),
            'INVALID_INPUT', 'Submit only the handoff document for the designated executor.');
        }
        const resultText = command.kind === 'submit_work' ? command.result : 'A restricted role handoff document was submitted.';
        text(resultText, 'submitted work', 16384);
        const latestVersion = db.get<{ version: number }>(`SELECT COALESCE(MAX(sub_version), 0) AS version FROM submissions
          WHERE tenant_id = ? AND task_id = ?`, tenantId, current.task_id)?.version ?? 0;
        submissionId = randomUUID();
        db.run(`INSERT INTO submissions (tenant_id, task_id, submission_id, sub_version, req_version, submitter_id, result, links,
          created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, tenantId, current.task_id, submissionId, latestVersion + 1,
        reqVersion, actor.employee_id, resultText, JSON.stringify(links), now);
        status = 'pending_review';
        if (command.kind === 'submit_handoff') {
          handoffRecipient = saveRouterHandoffDocument(db, current, submissionId, command.body, command.candidateProof);
        }
        else notify = current.reviewer_id;
        break;
      }
      case 'review_work':
        requireOffice(latest?.req_version === reqVersion, 'REVISION_CONFLICT', 'The current submission or requirement changed.');
        requireOffice(command.decision === 'accept' || command.decision === 'revise', 'INVALID_INPUT', 'Select accept or revise.');
        if (command.decision === 'accept') requireRouterHandoffAcknowledgment(db, current);
        if (command.decision === 'revise' || command.feedback !== undefined) text(command.feedback, 'review feedback', 8192);
        status = command.decision === 'accept' ? 'accepted' : 'revision_requested';
        history = { kind: command.decision, feedback: command.feedback ?? null, newAssignee: null };
        if (command.decision === 'revise') notify = current.assignee_id;
        break;
      case 'update_requirements':
        text(command.brief, 'task requirements', 16384);
        text(command.reason, 'change reason', 8192);
        checkedLinks(db, tenantId, employeePrincipal(current.assignee_id), links);
        reqVersion += 1;
        db.run(`INSERT INTO requirements (tenant_id, task_id, req_version, author_id, brief, reason, links, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, tenantId, current.task_id, reqVersion, actor.employee_id, command.brief,
        command.reason, JSON.stringify(links), now);
        status = 'assigned';
        submissionId = null;
        notify = current.assignee_id;
        history = { kind: command.kind, feedback: command.reason, newAssignee: null };
        break;
      case 'reassign': {
        text(command.reason, 'reassignment reason', 8192);
        const replacement = requireAssignee(db, tenantId, current.parent_id !== null, actor.department_id, command.assignee);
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
    const previousSuccessor = submissionId !== current.latest_submission_id ? routerHandoffSuccessor(db, current) : undefined;
    touchTaskParties(db, result, previousSuccessor ? [current.assignee_id, previousSuccessor] : [current.assignee_id]);
    if (handoffRecipient) notifyRouterHandoff(db, result, handoffRecipient);
    if (notify) notifyTaskParty(db, result, notify);
    return observation(result);
  });
}

function participant(db: OfficeDb, tenantId: string, employeeId: string) {
  const row = db.employee(tenantId, employeeId, false);
  return { kind: 'agent' as const, employeeId, name: row.name, displayName: row.name, role: row.role,
    employmentStatus: row.active === 1 ? 'active' as const : 'inactive' as const };
}

export function taskSummary(db: OfficeDb, task: TaskRow, principal: string) {
  const { tenant_id: tenantId } = task;
  const assignee = db.employee(tenantId, task.assignee_id, false);
  const department = assignee.department_id === null ? undefined : db.get<{ name: string }>(
    'SELECT name FROM departments WHERE tenant_id = ? AND department_id = ?', tenantId, assignee.department_id);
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
    departmentId: assignee.department_id,
    departmentName: department?.name ?? null,
    assignee: participant(db, tenantId, task.assignee_id),
    reviewer: participant(db, tenantId, task.reviewer_id),
    status: task.status,
    ...(!isTerminal(task) && task.held === 1 && { held: true as const }),
    currentReqVersion: task.req_version,
    latestSubmissionId: task.latest_submission_id,
    revision: task.revision,
    dueAt: task.due_at === null ? null : iso(task.due_at),
    originMessageRef,
    internalOnly: task.parent_id === null ? Boolean(task.internal_only) : null,
    cancellationCleanupStatus: task.cleanup_status,
    deliveryStage: task.parent_id === null && task.origin_message_id ? deliveryStage(task, receipt) : null,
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
  return {
    task: taskSummary(db, task, viewer),
    parentSummary: parent ? taskSummary(db, parent, viewer) : null,
    children: children.slice(0, currentOnly ? 10 : children.length).map(child => taskSummary(db, child, viewer)),
    requirements: requirements.map(row => ({ reqVersion: row.req_version, author: participant(db, tenantId, row.author_id),
      briefMarkdown: row.brief, reason: row.reason, links: visibleLinks(db, tenantId, viewer, row.links), createdAt: iso(row.created_at) })),
    submissions: submissions.map(row => ({ submissionId: row.submission_id, subVersion: row.sub_version,
      reqVersion: row.req_version, submitter: participant(db, tenantId, row.submitter_id), resultMarkdown: row.result,
      evidenceLinks: visibleLinks(db, tenantId, viewer, row.links), createdAt: iso(row.created_at) })),
    reviewsAndChanges: changes.reverse().map(row => ({ recordId: taskId + ':' + row.revision, kind: row.kind, reqVersion: row.req_version,
      subVersion: row.sub_version, actor: participant(db, tenantId, row.actor_id), feedbackOrReason: row.feedback,
      fromAssignee: row.old_assignee_id === null ? null : participant(db, tenantId, row.old_assignee_id),
      toAssignee: row.new_assignee_id === null ? null : participant(db, tenantId, row.new_assignee_id),
      taskRevision: row.revision, createdAt: iso(row.created_at) })),
    asOf: iso(db.now()),
  };
}
