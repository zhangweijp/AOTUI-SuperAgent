import { departmentFollowups } from './department-work.js';
import { executionAllowed, pendingGoals } from './plans.js';
import type { AppRequestRef, ChannelRef, EntityRef, EntityType, KnowledgeRef, OfficeRef, ReminderRef } from '../contracts.js';
import { requestableApps, visibleAppRequest, visibleAppRequests, type AppRequestView } from './app-requests.js';
import { ownReminders, readReminder, type ReminderView } from './calendar.js';
import { cancellationAction, cancellationDetail } from './cleanup.js';
import { otherEmployee } from './chat.js';
import { channelScope, followedThreadUpdates, isChannelConversation, observeChannelRouter, privateMentions } from './channels.js';
import { actionableCharters, unitCharter } from './charters.js';
import { conversationView, emptyWindow, extendConversation, hasOutstandingDeliveries, type ConversationWindow } from './conversation-view.js';
import { employeePrincipal, HUMAN, OfficeError, type EmployeeRow, type OfficeDb, requireOffice, STAFFING_HOLD_PRINCIPAL, text } from './database.js';
import { readKnowledge, visibleKnowledge, type KnowledgeView } from './knowledge.js';
import { getEmployeeContext, getPosition, listChildDelegationCandidates, listRootDelegationCandidates,
  organizationDetail, type EmployeeOrgContext } from './organization.js';
import { assertReference, deliveryReceipt, deliveryStage, getConversation, getVisibleMessage, getTask, isTerminal, openWorkSql,
  awaitsFormalDelivery, ownsFormalDelivery, unresolvedChildren, visibleLinks,
  type ConversationRow, type MessageRow, type TaskRow } from './read-model.js';
import { awaitsSubmission, observation, readTaskRequirement, taskCommands, taskDetail } from './tasks.js';

export interface SearchInput {
  query?: string;
  entityTypes?: readonly OfficeRef['entity_type'][];
  scope?: 'all' | 'mine' | 'department' | 'actionable' | 'unread';
  within?: EntityRef | ChannelRef;
  operationKey?: string;
}

export interface SearchNavigation { generation: string; visible: number; input: SearchInput; targetReminderId?: string }
export interface DetailNavigation {
  ref: EntityRef | KnowledgeRef | ChannelRef | AppRequestRef;
  window?: ConversationWindow;
  openedForAttention?: true;
}
export interface Navigation {
  search?: SearchNavigation;
  details: readonly DetailNavigation[];
}

export interface ResultItem<Ref extends OfficeRef = EntityRef> {
  ref: Ref;
  label: string;
  summary?: string;
  reminder?: ReminderView;
  dueReminders?: ReminderView[];
}
const types: readonly EntityType[] = ['employee', 'org_unit', 'position', 'department', 'dm', 'message', 'task'];
const teaser = (value: string) => {
  const characters = Array.from(value.trim().replace(/\s+/g, ' '));
  return characters.length > 140 ? characters.slice(0, 140).join('') + '…' : characters.join('');
};
const ref = (entity_type: EntityType, id: string): EntityRef => ({ entity_type, id });

function reminderItem(reminder: ReminderView): ResultItem<ReminderRef> {
  return {
    ref: { entity_type: 'reminder', id: reminder.reminderId }, label: 'Reminder',
    summary: reminder.status + ' · revision ' + reminder.revision +
      (reminder.triggerAt ? ' · ' + reminder.triggerAt : ' · details unavailable'),
    reminder,
  };
}

function knowledgeItem(item: KnowledgeView): ResultItem<KnowledgeRef> {
  return { ref: { entity_type: 'knowledge', id: item.knowledgeId }, label: item.title,
    summary: item.status.replaceAll('_', ' ') + (item.publishedVersion ? ' · v' + item.publishedVersion + ' · ' + (item.audience ?? 'department') : '') };
}

function appRequestItem(item: AppRequestView): ResultItem<AppRequestRef> {
  const status = item.canDecide ? 'Your decision' : item.canReconfirm ? 'Reconfirm your application' : item.state.replaceAll('_', ' ');
  return { ref: { entity_type: 'app_request', id: item.requestId }, label: item.employeeName + ' · ' + item.appId,
    summary: status + ' · revision ' + item.revision };
}

type DirectoryEmployee = EmployeeRow & { position_name: string; unit_name: string; system_role: string | null };
const employeeDirectory = `SELECT e.*, p.name AS position_name, u.name AS unit_name, u.system_role
  FROM employees e JOIN positions p USING (tenant_id, position_id)
  JOIN org_units u ON u.tenant_id = p.tenant_id AND u.unit_id = p.unit_id`;

function employeeItem(row: DirectoryEmployee): ResultItem {
  return { ref: ref('employee', row.employee_id), label: row.name,
    summary: ['Position: ' + teaser(row.position_name), 'Unit: ' + teaser(row.unit_name), row.system_role === 'org_design' ? 'Internal governance only' : '', teaser(row.profile)].filter(Boolean).join(' · ') };
}

function deliverySignal(db: OfficeDb, actor: EmployeeRow, task: TaskRow) {
  if (!ownsFormalDelivery(task, actor.employee_id) || !task.origin_message_id ||
      !isTerminal(task) || task.cleanup_status === 'cleanup_pending') return;
  const stage = deliveryStage(task, deliveryReceipt(db, task));
  if (stage === 'delivered') return;
  if (stage === 'delivery_pending' || stage === 'delivery_unknown' || unresolvedChildren(db, task) ||
      !visibleLinks(db, task.tenant_id, employeePrincipal(actor.employee_id), JSON.stringify([ref('message', task.origin_message_id)])).length)
    return 'Check delivery';
  return 'Deliver';
}

function taskSignal(db: OfficeDb, actor: EmployeeRow, task: TaskRow) {
  const responsible = task.assignee_id === actor.employee_id || task.reviewer_id === actor.employee_id;
  if (task.cleanup_status === 'cleanup_pending' || task.parent_id !== null && getTask(db, task.tenant_id, task.parent_id).status === 'cancelled') {
    if (cancellationAction(db, task, employeePrincipal(actor.employee_id))) return 'Cleanup action';
    if (task.cleanup_status === 'cleanup_pending' && responsible) return 'Cleanup waiting';
    return;
  }
  if (task.delivery_stopped_by) return;
  if (responsible && !executionAllowed(db,task)) return 'Plan review required';
  if (!isTerminal(task) && task.held) return responsible ? 'On hold' : undefined;
  if (task.reviewer_id === actor.employee_id && task.status === 'pending_review') return 'Review';
  if (task.assignee_id === actor.employee_id && awaitsSubmission(task.status))
    return task.status === 'revision_requested' ? 'Revise' : 'Submit';
  return deliverySignal(db, actor, task);
}

function taskItem(db: OfficeDb, actor: EmployeeRow, task: TaskRow & { signal?: string }, showActionCue = false): ResultItem {
  const canReview = showActionCue && task.status === 'pending_review' && taskCommands(db, actor, task).includes('review_work');
  const needsRevision = showActionCue && task.status === 'revision_requested' && taskCommands(db, actor, task).includes('submit_work');
  const submission = canReview ? db.get<{ subVersion: number; submitter: string }>(`
    SELECT s.sub_version AS subVersion, e.name AS submitter FROM submissions s
    JOIN employees e ON e.tenant_id = s.tenant_id AND e.employee_id = s.submitter_id
    WHERE s.tenant_id = ? AND s.task_id = ? AND s.submission_id = ? AND s.req_version = ?
  `, task.tenant_id, task.task_id, task.latest_submission_id, task.req_version) : undefined;
  const signal = task.signal ?? deliverySignal(db, actor, task);
  return { ref: ref('task', task.task_id), label: task.title, summary: [
    ...(!isTerminal(task) && task.held && signal !== 'Cleanup action' ? ['On hold · coordinate before resuming this task'] : []),
    task.status.replaceAll('_', ' '), 'requirements v' + task.req_version,
    submission ? 'Your review: submission v' + submission.subVersion + ' by ' + submission.submitter.replace(/\s+/g, ' ') +
      '. Open with `Home.open_detail`.' : db.employee(task.tenant_id, task.assignee_id, false).name,
    ...(task.cleanup_status === 'cleanup_pending' ? ['cleanup pending'] : []),
    ...(needsRevision ? ['Your revision: open with `Home.open_detail` and use the latest review feedback.'] : []),
    ...(signal === 'Cleanup action' ? ['Your cleanup action: open with `Home.open_detail` to check your current responsibility.'] : []),
    ...(signal === 'Cleanup waiting' ? ['No cleanup action assigned to you now.'] : []),
    ...(signal === 'Check delivery' ? ['Check the original delivery status; do not resend.'] : []),
    ...(signal === 'Deliver' ? ['formal delivery requires attention. Open with `Home.open_detail` and follow the Original Owner message link.'] : []),
  ].join(' · ') };
}

function actionableTasks(db: OfficeDb, actor: EmployeeRow) {
  return db.all<TaskRow>(`SELECT t.* FROM tasks t WHERE t.tenant_id = ? AND
    (t.assignee_id = ? OR t.reviewer_id = ? OR EXISTS (SELECT 1 FROM cleanup_grants g
      WHERE g.tenant_id = t.tenant_id AND g.task_id = t.task_id AND g.substitute = ? AND g.revoked_at IS NULL))
    ORDER BY t.updated_at DESC, t.task_id`, actor.tenant_id, actor.employee_id, actor.employee_id,
    employeePrincipal(actor.employee_id))
    .flatMap(task => {
      const signal = taskSignal(db, actor, task);
      return signal ? [{ ...task, signal }] : [];
    });
}

interface DmReadRow extends ConversationRow { unread: number; last_read: number }

function actorConversations(db: OfficeDb, actor: EmployeeRow, within?: string): DmReadRow[] {
  const principal = employeePrincipal(actor.employee_id);
  return db.all<DmReadRow>(`SELECT c.*, COALESCE(r.last_read_seq, 0) AS last_read,
    (SELECT COUNT(*) FROM messages m WHERE m.tenant_id = c.tenant_id AND m.conversation_id = c.conversation_id
      AND m.author <> ? AND m.seq > COALESCE(r.last_read_seq, 0)) AS unread
    FROM conversations c LEFT JOIN read_states r ON r.tenant_id = c.tenant_id AND r.conversation_id = c.conversation_id
      AND r.principal = ? WHERE c.tenant_id = ? AND ? IN (c.participant_a, c.participant_b)
      AND (? IS NULL OR c.conversation_id = ?) ORDER BY c.updated_at DESC, c.conversation_id`,
  principal, principal, actor.tenant_id, principal, within ?? null, within ?? null);
}

function dmItem(db: OfficeDb, actor: EmployeeRow, row: DmReadRow): ResultItem {
  const counterpart = otherEmployee(row, employeePrincipal(actor.employee_id));
  return { ref: ref('dm', row.conversation_id), label: counterpart === null ? 'Owner' :
    db.employee(actor.tenant_id, counterpart, false).name, summary: row.unread + ' unread' };
}

function priorities(db: OfficeDb, actor: EmployeeRow): Set<string> {
  const rows = db.all<{ id: string }>(`SELECT COALESCE(m.conversation_id, o.subject_id) AS id FROM outbox o
    JOIN installations i ON i.tenant_id = o.tenant_id AND i.employee_id = o.employee_id AND i.installation_id = o.installation_id
      AND i.incarnation_id = o.incarnation_id AND i.grant_id = o.grant_id AND i.revoked_at IS NULL
    LEFT JOIN messages m ON o.subject_type = 'message' AND m.tenant_id = o.tenant_id AND m.message_id = o.subject_id
    WHERE o.tenant_id = ? AND o.employee_id = ? AND o.handed_off_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM operation_receipts hold
        WHERE hold.tenant_id = i.tenant_id AND hold.principal = ? AND hold.operation_key = i.employee_id
      )${db.channelsEnabled ?
    " AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.tenant_id=m.tenant_id AND c.conversation_id=m.conversation_id AND c.kind<>'dm')" : ''}`,
  actor.tenant_id, actor.employee_id, STAFFING_HOLD_PRINCIPAL);
  return new Set(rows.map(row => row.id));
}

function priorityFirst<T>(items: T[], ids: Set<string>, idOf: (item: T) => string): T[] {
  return items.sort((left, right) => Number(ids.has(idOf(right))) - Number(ids.has(idOf(left))));
}

function privateMentionItem(item: ReturnType<typeof privateMentions>[number]) {
  return { ref: ref('message', item.messageId), label: 'Mention in ' + item.roomTitle, summary: teaser(item.content),
    requestId: item.requestId };
}

export function privateMentionHome(db: OfficeDb, actor: EmployeeRow) {
  const mentions=privateMentions(db,actor);
  return { items: mentions.slice(0,5).map(privateMentionItem), total: mentions.length };
}

const openDelegations = `t.tenant_id = ? AND t.reviewer_id = ? AND ${openWorkSql}`;

function delegationCounts(db: OfficeDb, actor: EmployeeRow) {
  return new Map(db.all<{ assigneeId: string; open: number; review: number; held: number }>(`
    SELECT t.assignee_id AS assigneeId, COUNT(*) AS open, SUM(t.status = 'pending_review' AND NOT t.held) AS review,
      SUM(t.held) AS held FROM tasks t WHERE ${openDelegations} GROUP BY t.assignee_id`,
  actor.tenant_id, actor.employee_id).map(row => [row.assigneeId, row]));
}

function withDelegationCounts(item: ResultItem, row: EmployeeRow, candidates: ReadonlySet<string>,
  counts: ReturnType<typeof delegationCounts>): ResultItem {
  if (!candidates.has(row.employee_id) && !counts.has(row.employee_id)) return item;
  const current = counts.get(row.employee_id);
  return { ...item, summary: [item.summary, 'Open tasks you delegated: ' + (current?.open ?? 0),
    'Awaiting your review: ' + (current?.review ?? 0), ...(current?.held ? ['On hold: ' + current.held] : [])].filter(Boolean).join(' · ') };
}

function home(db: OfficeDb, actor: EmployeeRow, context: EmployeeOrgContext, counts: ReturnType<typeof delegationCounts>,
  candidates: ReadonlySet<string>, canDelegate: boolean, catalog: readonly string[], priority: Set<string>) {
  const dmRows = actorConversations(db, actor);
  const taskRows = new Map(actionableTasks(db, actor).map(row => [row.task_id, row]));
  const dueReminders = db.calendarEnabled ? ownReminders(db, actor, true) : null;
  const remindersByTask = new Map<string, ReminderView[]>();
  for (const reminder of dueReminders ?? []) {
    const id = reminder.linkedEntity?.id;
    if (!id) continue;
    const related = remindersByTask.get(id) ?? [];
    related.push(reminder);
    remindersByTask.set(id, related);
    if (!taskRows.has(id)) taskRows.set(id, { ...getTask(db, actor.tenant_id, id), signal: 'Reminder due' });
  }
  const attentionTasks = priorityFirst([...taskRows.values()], priority, row => row.task_id);
  const signals = new Map<string, number>();
  for (const { signal } of attentionTasks) signals.set(signal, (signals.get(signal) ?? 0) + 1);
  const conversations = priorityFirst(dmRows.filter(dm => dm.unread > 0 || priority.has(dm.conversation_id))
    .map(row => dmItem(db, actor, row)), priority, item => item.ref.id);
  const delegated = db.all<TaskRow>(`SELECT t.* FROM tasks t WHERE ${openDelegations}
    ORDER BY t.updated_at DESC, t.task_id`, actor.tenant_id, actor.employee_id).filter(row => !taskRows.has(row.task_id));
  const directoryIds = candidates.size ? [...candidates] : [actor.employee_id, context.directSupervisorId].filter(id => id !== null);
  const directory = db.all<DirectoryEmployee>(`${employeeDirectory}
    WHERE e.tenant_id = ? AND e.active = 1 AND e.employee_id IN (SELECT value FROM json_each(?))`,
  actor.tenant_id, JSON.stringify(directoryIds))
    .sort((first, second) => first.name.localeCompare(second.name) || first.employee_id.localeCompare(second.employee_id))
    .map(row => withDelegationCounts(employeeItem(row), row, candidates, counts));
  const canOpenPersonal = context.unit.system_role !== 'org_design' && dmRows.some(dm => otherEmployee(dm, employeePrincipal(actor.employee_id)) === null);
  const reminders = dueReminders?.filter(item => item.linkedEntity === undefined);
  const knowledge = db.knowledgeEnabled ? visibleKnowledge(db, actor, true) : null;
  const mentions = db.channelsEnabled ? privateMentions(db, actor) : null;
  const following = mentions && followedThreadUpdates(db, actor, new Set(mentions.flatMap(item => item.threadId ? [item.threadId] : [])));
  const charters = actionableCharters(db, actor).map(proposal => ({ ref: ref('org_unit', proposal.unit_id),
    label: proposal.name, summary: 'Charter draft v' + proposal.candidate_version }));
  const approvals = catalog.length > 0
    ? priorityFirst(visibleAppRequests(db, actor, priority), priority, item => item.requestId).map(appRequestItem) : [];
  return {
    ...(mentions && { privateMentions: { items: mentions.slice(0, 5).map(privateMentionItem), total: mentions.length } }),
    ...(following && { following: { total: following.length, items: following.slice(0, 5).map(item => ({
      ref: { entity_type: 'thread' as const, id: item.id }, label: item.title + ' · Thread', summary: item.unread + ' unread',
    })) } }),
    ...(reminders ? { reminders: { items: reminders.slice(0, 5).map(reminderItem), total: reminders.length } } : {}),
    ...(knowledge ? { knowledge: { items: knowledge.slice(0, 5).map(knowledgeItem), total: knowledge.length } } : {}),
    ...(charters.length > 0 && { charters: { items: charters.slice(0, 5), total: charters.length } }),
    ...(approvals.length > 0 && { approvals: { items: approvals.slice(0, 5), total: approvals.length } }),
    requestableApps: requestableApps(db, actor, catalog),
    canReviewMetrics:context.managedUnits.some(unit=>unit.system_role==='org_design'),
    canRetireUnit:context.isCompanyHead,
    departmentWork:context.isCompanyHead ? departmentFollowups(db,actor.tenant_id) : [],
    outstandingGoals: context.isCompanyHead ? pendingGoals(db,actor.tenant_id) : [],
    actorName: actor.name,
    ...(canOpenPersonal && { selfForPersonalTask: ref('employee', actor.employee_id) }),
    tasks: { items: attentionTasks.slice(0, 5).map(row => {
      const due = remindersByTask.get(row.task_id);
      return { ...taskItem(db, actor, row, true), ...(due && { dueReminders: due }) };
    }), total: attentionTasks.length,
      ...(signals.size && { signals: [...signals].map(([label, n]) => label + ': ' + n).join(' · ') }) },
    conversations: { items: conversations.slice(0, 5), total: conversations.length },
    delegated: { items: delegated.slice(0, 5).map(row => taskItem(db, actor, row)), total: delegated.length },
    directory: { items: directory.slice(0, 5), total: directory.length },
    canCreateTask: canOpenPersonal || canDelegate,
  };
}

function authorizedReceipt(db: OfficeDb, actor: EmployeeRow, key: string, approvalsEnabled: boolean) {
  const principal = employeePrincipal(actor.employee_id);
  const receipt = db.receipt(actor.tenant_id, principal, key);
  if (receipt === undefined) return { state: 'not_recorded' as const };
  if (!receipt || typeof receipt !== 'object') return { state: 'committed' as const };
  const value = receipt as Partial<{ channel: ChannelRef; reminderId: string; knowledgeId: string; requestId: string;
    appId: string; positionId: string; taskId: string; messageId: string; revision: number; reqVersion: number; seq: number; receiptId: string }>;
  if (value.requestId && value.appId && approvalsEnabled) {
    try {
      visibleAppRequest(db, actor, value.requestId);
      return { state: 'committed' as const, target: { entity_type: 'app_request' as const, id: value.requestId }, revision: value.revision };
    } catch (error) {
      if (!(error instanceof OfficeError) || error.code !== 'NOT_FOUND') throw error;
      return { state: 'unavailable' as const };
    }
  }
  if (value.channel) {
    try { channelScope(db, actor.tenant_id, value.channel.id, principal, 'channel'); }
    catch (error) {
      if (error instanceof OfficeError && error.code === 'NOT_FOUND') return { state: 'unavailable' as const };
      throw error;
    }
    return { state: 'committed' as const, target: value.channel };
  }
  if (value.reminderId && db.calendarEnabled) {
    const reminder = readReminder(db, actor, value.reminderId);
    return reminder.note === undefined ? { state: 'unavailable' as const } :
      { state: 'committed' as const, target: { entity_type: 'reminder' as const, id: value.reminderId }, revision: value.revision };
  }
  if (value.knowledgeId && db.knowledgeEnabled) {
    try {
      const known = readKnowledge(db, actor, value.knowledgeId);
      if (known.body !== undefined) return { state: 'committed' as const,
        target: { entity_type: 'knowledge' as const, id: known.knowledgeId }, revision: value.revision };
    } catch (error) {
      if (!(error instanceof OfficeError) || error.code !== 'NOT_FOUND') throw error;
    }
    return { state: 'unavailable' as const };
  }
  const target = value.taskId ? ref('task', value.taskId) : value.messageId ? ref('message', value.messageId) : value.positionId ? ref('position', value.positionId) : null;
  if (target) {
    try { assertReference(db, actor.tenant_id, principal, target); }
    catch (error) {
      if (error instanceof OfficeError && error.code === 'NOT_FOUND') return { state: 'unavailable' as const };
      throw error;
    }
  }
  return { state: 'committed' as const, target, revision: value.revision, reqVersion: value.reqVersion, seq: value.seq, receiptId: value.receiptId };
}

function search(db: OfficeDb, actor: EmployeeRow, navigation: SearchNavigation, unitId: string,
  candidates: ReadonlySet<string>, counts: ReturnType<typeof delegationCounts>, approvalsEnabled: boolean) {
  const { input, generation, visible } = navigation;
  const principal = employeePrincipal(actor.employee_id);
  const tenantId = actor.tenant_id;
  requireOffice(Number.isSafeInteger(visible) && visible >= 1 && visible <= 2000, 'INVALID_INPUT', 'The search window is invalid.');
  if (navigation.targetReminderId !== undefined) {
    try {
      const item = reminderItem(readReminder(db, actor, navigation.targetReminderId));
      return { generation, items: [item], total: 1, receipt: null };
    } catch (error) {
      if (error instanceof OfficeError && error.code === 'NOT_FOUND') return { generation, items: [], total: 0, receipt: null };
      throw error;
    }
  }
  if (input.operationKey !== undefined) {
    requireOffice(input.query === undefined && input.entityTypes === undefined && input.scope === undefined && input.within === undefined,
      'INVALID_INPUT', 'Use the operation key on its own when looking up a receipt.');
    return { generation, items: [], total: 0, receipt: authorizedReceipt(db, actor, input.operationKey, approvalsEnabled) };
  }
  const query = input.query?.trim().toLowerCase() ?? '';
  text(query, 'search query', 1024, true);
  const scope = input.scope ?? (input.query === undefined && input.entityTypes === undefined && input.within === undefined ? 'actionable' : 'all');
  requireOffice(['all', 'mine', 'department', 'actionable', 'unread'].includes(scope), 'INVALID_INPUT', 'Choose an available search scope.');
  const enabledTypes: readonly OfficeRef['entity_type'][] = [...types, ...(db.calendarEnabled ? ['reminder' as const] : []),
    ...(db.knowledgeEnabled ? ['knowledge' as const] : []), ...(db.channelsEnabled ? ['channel' as const,'thread' as const] : []),
    ...(approvalsEnabled ? ['app_request' as const] : [])];
  const selected = input.entityTypes ?? enabledTypes;
  requireOffice(selected.every(type => enabledTypes.includes(type)), 'INVALID_INPUT', 'Choose only enabled Office entity types.');
  if (input.within) {
    const within=input.within;
    if (within.entity_type==='channel' || within.entity_type==='thread') {
      try { channelScope(db,tenantId,within.id,principal,within.entity_type); }
      catch (error) {
        if (!(error instanceof OfficeError) || error.code!=='NOT_FOUND') throw error;
        // A revoked scope clears only its search, not the rest of the Office.
        return {generation,items:[],total:0,receipt:null};
      }
    } else {
      requireOffice(within.entity_type==='dm','NOT_FOUND','The requested conversation is unavailable.');
      getConversation(db,tenantId,within.id,principal);
    }
  }
  const items: ResultItem<OfficeRef>[] = [];
  const matches = (...values: (string | null | undefined)[]) => values.some(value => value?.toLowerCase().includes(query));
  if (!input.within && scope !== 'actionable' && scope !== 'unread') {
    if (selected.includes('employee')) {
      const rows = db.all<DirectoryEmployee>(`${employeeDirectory}
        WHERE e.tenant_id = ? AND e.active = 1 AND (? <> 'mine' OR e.employee_id = ?)
        AND (? <> 'department' OR p.unit_id = ?) ORDER BY e.name, e.employee_id`,
      tenantId, scope, actor.employee_id, scope, unitId);
      items.push(...rows.filter(row => matches(row.name, row.profile))
        .map(row => withDelegationCounts(employeeItem(row), row, candidates, counts)));
    }
    if (selected.includes('org_unit') || selected.includes('department')) {
      const targetType = selected.includes('org_unit') ? 'org_unit' : 'department';
      const rows = db.all<{ unit_id: string; name: string; overview: string }>(`SELECT unit_id, name, overview FROM org_units
        WHERE tenant_id = ? AND active = 1 AND (? = 'all' OR unit_id = ?) ORDER BY name, unit_id`, tenantId, scope, unitId);
      items.push(...rows.filter(row => matches(row.name, row.overview)).map(row =>
        ({ ref: ref(targetType, row.unit_id), label: row.name, summary: teaser(row.overview) })));
    }
    if (selected.includes('position')) {
      const rows = db.all<{ position_id: string; name: string }>(`SELECT position_id, name FROM positions
        WHERE tenant_id = ? AND active = 1 AND (? = 'all' OR unit_id = ?) ORDER BY name, position_id`, tenantId, scope, unitId);
      items.push(...rows.filter(row => matches(row.name)).map(row => ({ ref: ref('position', row.position_id), label: row.name })));
    }
  }
  if (!input.within && selected.includes('task') && scope !== 'unread') {
    const rows = scope === 'actionable' ? actionableTasks(db, actor) : db.all<TaskRow>(`SELECT t.* FROM tasks t JOIN employees e
      ON e.tenant_id = t.tenant_id AND e.employee_id = t.assignee_id
      JOIN positions p ON p.tenant_id = e.tenant_id AND p.position_id = e.position_id WHERE t.tenant_id = ?
      AND (? <> 'mine' OR t.assignee_id = ? OR t.reviewer_id = ?) AND (? <> 'department' OR p.unit_id = ?)
      ORDER BY t.updated_at DESC, t.task_id`, tenantId, scope, actor.employee_id, actor.employee_id, scope, unitId);
    for (const row of rows) {
      const brief = query ? db.get<{ brief: string }>(
        'SELECT brief FROM requirements WHERE tenant_id = ? AND task_id = ? AND req_version = ?', tenantId, row.task_id, row.req_version) : undefined;
      if (matches(row.title, brief?.brief)) items.push(taskItem(db, actor, row, scope === 'actionable' && items.length < visible));
    }
  }
  if (!input.within && selected.includes('reminder') && scope !== 'department' && scope !== 'unread') {
    const reminders = ownReminders(db, actor, scope === 'actionable');
    items.push(...reminders.filter(row => !query || matches(row.note, row.triggerAt)).map(reminderItem));
  }
  if (!input.within && selected.includes('knowledge') && scope !== 'unread') {
    const all = visibleKnowledge(db, actor, scope === 'actionable', scope === 'all');
    items.push(...all.filter(row => (scope !== 'mine' || row.authored || row.canReview) &&
      (!query || matches(row.title, row.body))).map(knowledgeItem));
  }
  if (!input.within && selected.includes('app_request') && scope !== 'department' && scope !== 'unread') {
    const notices = scope === 'actionable' ? priorities(db, actor) : undefined;
    items.push(...visibleAppRequests(db, actor, notices)
      .filter(row => (scope !== 'mine' || row.employeeId === actor.employee_id) && matches(row.appId, row.employeeName, row.reason))
      .map(appRequestItem));
  }
  if (selected.includes('dm') || selected.includes('message')) {
    const priority = scope === 'actionable' ? priorities(db, actor) : null;
    for (const dm of actorConversations(db, actor, input.within?.id)) {
      const counterpart = otherEmployee(dm, principal);
      if (scope === 'department' && (counterpart === null ||
        getPosition(db, tenantId, db.employee(tenantId, counterpart, false).position_id, false).unit_id !== unitId)) continue;
      if (scope === 'unread' && dm.unread === 0 || scope === 'actionable' && dm.unread === 0 && !priority?.has(dm.conversation_id)) continue;
      const item = dmItem(db, actor, dm);
      if (selected.includes('dm') && matches(item.label)) items.push(item);
      if (selected.includes('message') && (scope !== 'actionable' || input.entityTypes?.includes('message'))) {
        const messages = db.all<MessageRow>(`SELECT * FROM messages WHERE tenant_id = ? AND conversation_id = ?
          AND (? = '' OR instr(lower(content), ?) > 0) AND (? = 0 OR (seq > ? AND author <> ?))
          ORDER BY seq ${scope === 'unread' ? 'ASC' : 'DESC'}`, tenantId, dm.conversation_id, query, query,
        Number(scope === 'unread' || scope === 'actionable'), dm.last_read, principal);
        items.push(...messages.map(message => ({
          ref: ref('message', message.message_id),
          label: message.author === HUMAN
            ? 'Owner message ' + message.seq : item.label + ' · message ' + message.seq,
          summary: teaser(message.content),
        })));
      }
    }
  }
  if (db.channelsEnabled && scope==='actionable' && selected.includes('message') && input.within?.entity_type!=='dm') {
    items.push(...privateMentions(db,actor).filter(row=>!input.within || row.conversationId===input.within.id)
      .filter(row=>matches(row.roomTitle,row.content)).map(privateMentionItem));
  }
  if (db.channelsEnabled && (scope==='all' || scope==='mine' || scope==='unread') && input.within?.entity_type!=='dm' &&
    selected.some(type=>type==='channel'||type==='thread'||type==='message')) {
    const groups=db.all<{conversation_id:string}>(`SELECT c.conversation_id FROM channel_members m JOIN conversations c
      ON c.tenant_id=m.tenant_id AND (c.conversation_id=m.channel_id OR c.channel_id=m.channel_id)
      WHERE m.tenant_id=? AND m.employee_id=? AND (? IS NULL OR c.conversation_id=?)
      ORDER BY c.updated_at DESC,c.conversation_id`,tenantId,actor.employee_id,input.within?.id??null,input.within?.id??null);
    for(const item of groups) {
      let room;
      try { room=channelScope(db,tenantId,item.conversation_id,principal); }
      catch(error) { if(error instanceof OfficeError && error.code==='NOT_FOUND') continue; throw error; }
      const last=db.get<{last_read_seq:number}>('SELECT last_read_seq FROM read_states WHERE tenant_id=? AND conversation_id=? AND principal=?',
        tenantId,room.conversation_id,principal)?.last_read_seq??0;
      const unread = scope==='unread';
      const queried = db.all<MessageRow>(`SELECT * FROM messages WHERE tenant_id=? AND conversation_id=? AND seq>=?
        AND (?='' OR instr(lower(content),?)>0) AND (?=0 OR (seq>? AND author<>?))
        ORDER BY seq ${unread?'ASC':'DESC'}`,tenantId,room.conversation_id,room.readFromSeq,query,query,Number(unread),last,principal);
      if (selected.includes(room.kind) && matches(room.displayTitle,room.description) && (!unread||queried.length)) items.push({
        ref:{entity_type:room.kind,id:room.conversation_id},label:room.displayTitle,summary:room.kind==='thread'?'Private thread':'Private channel',
      });
      if (selected.includes('message')) items.push(...queried.map(message=>({ref:ref('message',message.message_id),
        label:room.displayTitle+' · message',summary:teaser(message.content)})));
    }
  }
  return { generation, items: items.slice(0, visible), total: items.length, receipt: null };
}

export function openDetail(db: OfficeDb, actor: EmployeeRow, target: OfficeRef, existing: readonly DetailNavigation[],
  protectedHistory?: ReadonlySet<number>): DetailNavigation | { reminder: ReminderRef } {
  if (target.entity_type === 'reminder') {
    readReminder(db, actor, target.id);
    return { reminder: target };
  }
  if (target.entity_type === 'knowledge') {
    readKnowledge(db, actor, target.id);
    return { ref: target };
  }
  if (target.entity_type === 'app_request') {
    visibleAppRequest(db, actor, target.id);
    return { ref: target };
  }
  const principal=employeePrincipal(actor.employee_id);
  if(target.entity_type==='channel'||target.entity_type==='thread') channelScope(db,actor.tenant_id,target.id,principal,target.entity_type);
  else {
    assertReference(db, actor.tenant_id, principal, target as EntityRef);
    if (target.entity_type === 'message') {
      const message = getVisibleMessage(db, actor.tenant_id, target.id, principal);
      const kind = isChannelConversation(db,actor.tenant_id,message.conversation_id)
        ? channelScope(db,actor.tenant_id,message.conversation_id,principal).kind : 'dm';
      const previous = existing.find(item => item.ref.entity_type === kind && item.ref.id === message.conversation_id);
      const window = extendConversation(db, actor, message.conversation_id, previous?.window ?? emptyWindow, target, 'around', undefined, protectedHistory);
      return { ref: {entity_type:kind,id:message.conversation_id}, window };
    }
  }
  return existing.find(item => item.ref.entity_type === target.entity_type && item.ref.id === target.id) ?? { ref: target };
}

function detailView(db: OfficeDb, actor: EmployeeRow, navigation: DetailNavigation, hasChildCandidates: boolean) {
  const target = navigation.ref;
  const principal = employeePrincipal(actor.employee_id);
  try {
    if (target.entity_type === 'knowledge') return { kind: 'knowledge' as const, target, view: readKnowledge(db, actor, target.id) };
    if (target.entity_type === 'app_request') return { kind: 'app_request' as const, target, view: visibleAppRequest(db, actor, target.id) };
    if (target.entity_type === 'dm' || target.entity_type === 'channel' || target.entity_type === 'thread') {
      if (target.entity_type !== 'dm') channelScope(db,actor.tenant_id,target.id,principal,target.entity_type);
      else getConversation(db,actor.tenant_id,target.id,principal);
      return { kind: 'dm' as const, target, view: conversationView(db, actor, target.id, navigation.window ?? emptyWindow) };
    }
    if (target.entity_type === 'task') {
      const row = getTask(db, actor.tenant_id, target.id);
      const { asOf: _asOf, ...view } = taskDetail(db, row, principal, true);
      const canDeliver = view.task.originMessageRef !== null && awaitsFormalDelivery(db, row, actor.employee_id, view.task.deliveryReceipt);
      const parent = view.parentSummary;
      const canSubmitParent = row.status === 'accepted' && parent?.assignee.employeeId === actor.employee_id && !parent.held && awaitsSubmission(parent.status);
      const showChildProgress = view.task.childCounts.total > 0 &&
        (row.reviewer_id === actor.employee_id || row.assignee_id === actor.employee_id);
      const canDelegateChild = row.parent_id === null && (row.reviewer_kind === 'employee' || row.review_kind==='plan') && row.assignee_id === actor.employee_id &&
        awaitsSubmission(row.status) && !row.held && hasChildCandidates && listChildDelegationCandidates(db,actor,!!row.internal_only).length > 0;
      const commands = taskCommands(db, actor, row);
      const reviewing = commands.includes('review_work');
      const origin = view.task.originMessageRef;
      const originalRequest = reviewing && origin ? getVisibleMessage(db, actor.tenant_id, origin.messageId, principal).content : undefined;
      const parentRequirements = parent && (reviewing || commands.includes('submit_work'))
        ? readTaskRequirement(db, actor.tenant_id, parent.taskId, parent.currentReqVersion)?.brief
        : undefined;
      return { kind: 'task' as const, target, view, showChildProgress, originalRequest, parentRequirements,
        observation: observation(row), commands, canDeliver, canSubmitParent, canDelegateChild,
        actionable: Boolean(taskSignal(db, actor, row)),
        cleanupAction: cancellationAction(db, row, principal) ?? null,
        cancellation: cancellationDetail(db, row, principal) };
    }
    const view = organizationDetail(db, actor, target as EntityRef);
    const charter = target.entity_type === 'org_unit' || target.entity_type === 'department' ?
      unitCharter(db, actor.tenant_id, target.id, actor) : undefined;
    return { kind: 'organization' as const, target, view, charter };
  } catch (error) {
    if (error instanceof OfficeError && error.code === 'NOT_FOUND') return { kind: 'unavailable' as const, target };
    throw error;
  }
}

export function officeSnapshot(db: OfficeDb, actor: EmployeeRow, navigation: Navigation,
  requestableAppIds: readonly string[] = [], deliveryConversationId?: string) {
  requireOffice(Array.isArray(navigation.details) && navigation.details.length <= 64, 'SNAPSHOT_CAPACITY', 'Close an open detail to inspect another.');
  const context = getEmployeeContext(db, actor.tenant_id, actor.employee_id);
  const rootCandidates = listRootDelegationCandidates(db, actor, true);
  const canDelegateChildren = Boolean(db.get(`SELECT 1 FROM tasks WHERE tenant_id = ? AND assignee_id = ? AND parent_id IS NULL
    AND status NOT IN ('accepted', 'cancelled') AND held = 0 LIMIT 1`, actor.tenant_id, actor.employee_id));
  const internal = Boolean(canDelegateChildren && db.get(`SELECT 1 FROM tasks WHERE tenant_id=? AND assignee_id=?
    AND internal_only=1 AND status NOT IN ('accepted','cancelled') AND held=0 LIMIT 1`,actor.tenant_id,actor.employee_id));
  const childCandidates = canDelegateChildren ? listChildDelegationCandidates(db, actor, internal) : [];
  const candidates = new Set([...rootCandidates, ...childCandidates].map(item => item.employeeId));
  const counts = delegationCounts(db, actor);
  const priority = priorities(db, actor);
  const currentHome = home(db, actor, context, counts, candidates, candidates.size > 0, requestableAppIds, priority);
  const currentSearch = navigation.search
    ? search(db, actor, navigation.search, context.unit.unit_id, candidates, counts, requestableAppIds.length > 0) : null;
  const channelCandidates = db.channelsEnabled && context.isCompanyHead ? Object.fromEntries(
    [...currentHome.directory.items, ...(currentSearch?.items ?? [])].flatMap(({ ref }) => {
      const observed = ref.entity_type === 'employee' && observeChannelRouter(db, actor, ref.id);
      return observed ? [[ref.id, observed]] : [];
    })) : undefined;
  const details = navigation.details.map(item => detailView(db, actor, item, childCandidates.length > 0));
  const deliveryConversation = deliveryConversationId && details.find(detail =>
    detail.kind === 'dm' && detail.target.entity_type === 'dm' && detail.target.id === deliveryConversationId);
  const canCloseDeliveryConversation = Boolean(deliveryConversation && deliveryConversation.kind === 'dm' &&
    deliveryConversation.view.unread === 0 && !priority.has(deliveryConversation.view.conversationId) &&
    !deliveryConversation.view.messages.some(message => !message.recent) &&
    !hasOutstandingDeliveries(db, actor, deliveryConversation.view.conversationId));
  return {
    asOfSeq: actor.home_projection_seq,
    home: currentHome,
    search: currentSearch,
    ...(channelCandidates && { channelCandidates }),
    details,
    ...(canCloseDeliveryConversation && { canCloseDeliveryConversation }),
  };
}

export type OfficeSnapshot = ReturnType<typeof officeSnapshot>;

export interface AttentionDetail {
  requestId: string;
  target: OfficeRef;
  message?: { conversationId: string; seq: number };
}

export interface PreparedAttentionView {
  requestId: string;
  detail?: DetailNavigation['ref'];
  reference?: string;
  taskRevision?: number;
}

export function prepareAttentionDetails(db: OfficeDb, actor: EmployeeRow, navigation: Navigation,
  targets: readonly AttentionDetail[], dismissed: ReadonlySet<string>, prepared: ReadonlySet<string>): Navigation {
  const details = [...navigation.details];
  const active = targets.filter(item=>!dismissed.has(item.requestId));
  const needed = (detail: DetailNavigation) => active.some(({target,message}) => message
    ? message.conversationId === detail.ref.id && ['dm', 'channel', 'thread'].includes(detail.ref.entity_type)
    : target.id === detail.ref.id && target.entity_type === detail.ref.entity_type);
  const protectedByConversation = new Map<string, Set<number>>();
  for (const item of active) {
    if (item.target.entity_type === 'reminder') continue;
    const message = item.message;
    const protectedHistory = message ? protectedByConversation.get(message.conversationId) ?? new Set<number>() : undefined;
    if (message && protectedHistory) protectedByConversation.set(message.conversationId, protectedHistory);
    if (prepared.has(item.requestId)) {
      if (message) protectedHistory?.add(message.seq);
      continue;
    }
    try {
      const selected = openDetail(db, actor, item.target, details, protectedHistory);
      if ('reminder' in selected) continue;
      const index = details.findIndex(({ ref }) => ref.entity_type === selected.ref.entity_type && ref.id === selected.ref.id);
      if (index >= 0) {
        details[index] = { ...selected, ...(details[index]?.openedForAttention && { openedForAttention: true }) };
      } else {
        if (details.length >= 64) {
          const replace = details.findIndex(detail=>detail.openedForAttention && !needed(detail));
          if (replace < 0) continue;
          details.splice(replace,1);
        }
        details.push({ ...selected, openedForAttention: true });
      }
      if (message) protectedHistory?.add(message.seq);
    } catch (error) {
      if (!(error instanceof OfficeError) || !['NOT_FOUND', 'CONVERSATION_CAPACITY'].includes(error.code)) throw error;
    }
  }
  return { ...navigation, details };
}

export function attentionViews(snapshot: OfficeSnapshot, targets: readonly AttentionDetail[]): PreparedAttentionView[] {
  return targets.flatMap(({ requestId, target }): PreparedAttentionView[] => {
    if (target.entity_type === 'message') {
      for (const detail of snapshot.details) {
        if (detail.kind !== 'dm') continue;
        const index = detail.view.messages.findIndex(message => message.target.id === target.id);
        if (index !== -1) return [{ requestId, detail: detail.target, reference: `messages[${index}]` }];
      }
      return [];
    }
    if (target.entity_type === 'reminder') {
      const reminder = snapshot.home.reminders?.items.findIndex(item => item.ref.id === target.id) ?? -1;
      if (reminder !== -1) return [{ requestId, reference: `reminders[${reminder}]` }];
      const linked = snapshot.home.tasks.items.flatMap(item => item.dueReminders ?? []).findIndex(item => item.reminderId === target.id);
      return linked === -1 ? [] : [{ requestId, reference: `task_reminders[${linked}]` }];
    }
    const detail = snapshot.details.find(item => item.target.entity_type === target.entity_type && item.target.id === target.id);
    if (!detail || detail.kind === 'unavailable') return [];
    if (detail.kind === 'task') return [{ requestId, detail: detail.target, taskRevision: detail.observation.revision }];
    return [{ requestId, detail: detail.target }];
  });
}
