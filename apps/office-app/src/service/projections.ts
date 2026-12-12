import type { ChannelRef, EntityRef, EntityType, KnowledgeRef, OfficeRef, ReminderRef } from '../contracts.js';
import { ownReminders, readReminder, type ReminderView } from './calendar.js';
import { cancellationAction, cancellationDetail } from './cleanup.js';
import { otherEmployee } from './chat.js';
import { channelScope, isChannelConversation, observeChannelRouter, privateMentions } from './channels.js';
import { conversationView, emptyWindow, extendConversation, type ConversationWindow } from './conversation-view.js';
import { employeePrincipal, HUMAN, OfficeError, type EmployeeRow, type OfficeDb, requireOffice, text } from './database.js';
import { readKnowledge, visibleKnowledge, type KnowledgeView } from './knowledge.js';
import { getDepartment, myRole, organizationDetail } from './organization.js';
import { assertReference, deliveryReceipt, deliveryStage, getConversation, getVisibleMessage, getTask, isTerminal, openWorkSql, visibleLinks,
  type ConversationRow, type MessageRow, type TaskRow } from './read-model.js';
import { awaitsSubmission, observation, taskCommands, taskDetail } from './tasks.js';
import { canAcknowledgeRouterHandoff, routerHandoffCandidate, routerHandoffReviewWaiting, routerHandoffView } from './router-handoff.js';

export interface SearchInput {
  query?: string;
  entityTypes?: readonly OfficeRef['entity_type'][];
  scope?: 'all' | 'mine' | 'department' | 'actionable' | 'unread';
  within?: EntityRef | ChannelRef;
  operationKey?: string;
}

export interface SearchNavigation { generation: string; visible: number; input: SearchInput; targetReminderId?: string }
export interface DetailNavigation { ref: EntityRef | KnowledgeRef | ChannelRef; window?: ConversationWindow }
export interface Navigation {
  search?: SearchNavigation;
  details: readonly DetailNavigation[];
}

export interface ResultItem<Ref extends OfficeRef = EntityRef> { ref: Ref; label: string; summary?: string; reminder?: ReminderView }
const types: readonly EntityType[] = ['employee', 'department', 'dm', 'message', 'task'];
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

function employeeItem(row: EmployeeRow): ResultItem {
  return { ref: ref('employee', row.employee_id), label: row.name, summary: teaser(row.profile) };
}

function deliverySignal(db: OfficeDb, actor: EmployeeRow, task: TaskRow) {
  if (actor.role !== 'chief' || task.reviewer_id !== actor.employee_id || !task.origin_message_id ||
      !isTerminal(task) || task.cleanup_status === 'cleanup_pending') return;
  const stage = deliveryStage(task, deliveryReceipt(db, task));
  if (stage === 'delivered') return;
  if (stage === 'delivery_pending' || stage === 'delivery_unknown' ||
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
  if (!isTerminal(task) && task.held) return responsible ? 'On hold' : undefined;
  if (canAcknowledgeRouterHandoff(db, task, actor)) return 'Acknowledge handoff';
  if (task.reviewer_id === actor.employee_id && task.status === 'pending_review') return 'Review';
  if (task.assignee_id === actor.employee_id && awaitsSubmission(task.status))
    return task.status === 'revision_requested' ? 'Revise' : 'Submit';
  return deliverySignal(db, actor, task);
}

function taskItem(db: OfficeDb, actor: EmployeeRow, task: TaskRow & { signal?: string }, showActionCue = false): ResultItem {
  const canReview = showActionCue && task.status === 'pending_review' && taskCommands(db, actor, task).includes('review_work');
  const needsRevision = showActionCue && task.status === 'revision_requested' && taskCommands(db, actor, task).includes('submit_work');
  const waitingForHandoff = canReview && routerHandoffReviewWaiting(db, task);
  const submission = canReview && !waitingForHandoff ? db.get<{ subVersion: number; submitter: string }>(`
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
    ...(waitingForHandoff ? ['Waiting for the designated successor to acknowledge the current handoff. You can request revisions, but cannot accept yet.'] : []),
    ...(signal === 'Cleanup action' ? ['Your cleanup action: open with `Home.open_detail` to check your current responsibility.'] : []),
    ...(signal === 'Acknowledge handoff' ? ['You are the designated successor. Open this task to read and explicitly acknowledge the current document.'] : []),
    ...(signal === 'Cleanup waiting' ? ['No cleanup action assigned to you now.'] : []),
    ...(signal === 'Check delivery' ? ['Check the original delivery status; do not resend.'] : []),
    ...(signal === 'Deliver' ? ['formal delivery requires attention. Open with `Home.open_detail` and follow the Original Owner message link.'] : []),
  ].join(' · ') };
}

function actionableTasks(db: OfficeDb, actor: EmployeeRow) {
  const handoff = actor.role === 'executor' && db.hasRouterHandoffs() ? ` OR EXISTS (SELECT 1 FROM router_handoff_documents h
      WHERE h.tenant_id = t.tenant_id AND h.submission_id = t.latest_submission_id
        AND h.incoming_employee_id = ? AND h.acknowledged_at IS NULL)` : '';
  return db.all<TaskRow>(`SELECT t.* FROM tasks t WHERE t.tenant_id = ? AND
    (t.assignee_id = ? OR t.reviewer_id = ? OR EXISTS (SELECT 1 FROM cleanup_grants g
      WHERE g.tenant_id = t.tenant_id AND g.task_id = t.task_id AND g.substitute = ? AND g.revoked_at IS NULL)${handoff})
    ORDER BY t.updated_at DESC, t.task_id`, actor.tenant_id, actor.employee_id, actor.employee_id,
    employeePrincipal(actor.employee_id), ...(handoff ? [actor.employee_id] : []))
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
    WHERE o.tenant_id = ? AND o.employee_id = ? AND o.handed_off_at IS NULL${db.channelsEnabled ?
    " AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.tenant_id=m.tenant_id AND c.conversation_id=m.conversation_id AND c.kind<>'dm')" : ''}`,
  actor.tenant_id, actor.employee_id);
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
  // Older Office spaces acquire held only on the first original hold write.
  const held = db.hasTaskHold() ? 't.held' : '0';
  return new Map(db.all<{ assigneeId: string; open: number; review: number; held: number }>(`
    SELECT t.assignee_id AS assigneeId, COUNT(*) AS open, SUM(t.status = 'pending_review' AND NOT ${held}) AS review,
      SUM(${held}) AS held FROM tasks t WHERE ${openDelegations} GROUP BY t.assignee_id`,
  actor.tenant_id, actor.employee_id).map(row => [row.assigneeId, row]));
}

function withDelegationCounts(item: ResultItem, row: EmployeeRow, viewer: EmployeeRow,
  counts: ReturnType<typeof delegationCounts> | undefined): ResultItem {
  if (!counts || !(viewer.role === 'chief' && row.role === 'department_router' ||
    viewer.role === 'department_router' && row.role === 'executor' && row.department_id === viewer.department_id)) return item;
  const current = counts.get(row.employee_id);
  return { ...item, summary: [item.summary, 'Open tasks you delegated: ' + (current?.open ?? 0),
    'Awaiting your review: ' + (current?.review ?? 0), ...(current?.held ? ['On hold: ' + current.held] : [])].filter(Boolean).join(' · ') };
}

function home(db: OfficeDb, actor: EmployeeRow, counts: ReturnType<typeof delegationCounts> | undefined) {
  const dmRows = actorConversations(db, actor);
  const priority = priorities(db, actor);
  const taskRows = priorityFirst(actionableTasks(db, actor), priority, row => row.task_id);
  const signals = new Map<string, number>();
  if (actor.role !== 'executor') {
    for (const { signal } of taskRows) signals.set(signal, (signals.get(signal) ?? 0) + 1);
  }
  const conversations = priorityFirst(dmRows.filter(dm => dm.unread > 0 || priority.has(dm.conversation_id))
    .map(row => dmItem(db, actor, row)), priority, item => item.ref.id);
  const delegated = db.all<TaskRow>(`SELECT t.* FROM tasks t WHERE ${openDelegations}
    ORDER BY t.updated_at DESC, t.task_id LIMIT 5`, actor.tenant_id, actor.employee_id);
  const employees = db.all<EmployeeRow>(`SELECT * FROM employees WHERE tenant_id = ? AND active = 1
    AND (? = 'chief' AND role = 'department_router' OR ? = 'department_router' AND role = 'executor' AND department_id IS ?
      OR ? = 'executor' AND (employee_id = ? OR role = 'department_router' AND department_id IS ?))
    ORDER BY name, employee_id`, actor.tenant_id, actor.role, actor.role, actor.department_id, actor.role, actor.employee_id, actor.department_id);
  const directory = employees.map(row => {
    const item = employeeItem(row);
    const department = actor.role === 'chief' && row.department_id !== null
      ? getDepartment(db, actor.tenant_id, row.department_id) : undefined;
    if (department) item.summary = teaser(department.name + ' · ' + department.overview);
    return withDelegationCounts(item, row, actor, counts);
  });
  const delegatedTotal = db.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM tasks t WHERE ${openDelegations}`, actor.tenant_id, actor.employee_id)?.count ?? 0;
  const reminders = db.calendarEnabled ? ownReminders(db, actor, true) : null;
  const knowledge = db.knowledgeEnabled ? visibleKnowledge(db, actor, true) : null;
  return {
    ...(db.channelsEnabled ? { privateMentions: privateMentionHome(db,actor) } : {}),
    ...(reminders ? { reminders: { items: reminders.slice(0, 5).map(reminderItem), total: reminders.length } } : {}),
    ...(knowledge ? { knowledge: { items: knowledge.slice(0, 5).map(knowledgeItem), total: knowledge.length } } : {}),
    actorName: actor.name, role: actor.role,
    tasks: { items: taskRows.slice(0, 5).map(row => taskItem(db, actor, row, true)), total: taskRows.length,
      ...(signals.size && { signals: [...signals].map(([label, n]) => label + ': ' + n).join(' · ') }) },
    conversations: { items: conversations.slice(0, 5), total: conversations.length },
    delegated: { items: delegated.map(row => taskItem(db, actor, row)), total: delegatedTotal },
    directory: { items: directory.slice(0, 5), total: directory.length },
    canCreateTask: actor.role === 'chief' || actor.role === 'department_router' && db.all<TaskRow>(`SELECT * FROM tasks
      WHERE tenant_id = ? AND assignee_id = ? AND parent_id IS NULL AND status NOT IN ('accepted', 'cancelled')`, actor.tenant_id, actor.employee_id)
      .some(task => !task.held),
  };
}

function authorizedReceipt(db: OfficeDb, actor: EmployeeRow, key: string) {
  const principal = employeePrincipal(actor.employee_id);
  const receipt = db.receipt(actor.tenant_id, principal, key);
  if (receipt === undefined) return { state: 'not_recorded' as const };
  if (!receipt || typeof receipt !== 'object') return { state: 'committed' as const };
  const value = receipt as Partial<{ channel: ChannelRef; reminderId: string; knowledgeId: string; taskId: string; messageId: string; revision: number; reqVersion: number; seq: number; receiptId: string }>;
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
  const target = value.taskId ? ref('task', value.taskId) : value.messageId ? ref('message', value.messageId) : null;
  if (target) {
    try { assertReference(db, actor.tenant_id, principal, target); }
    catch (error) {
      if (error instanceof OfficeError && error.code === 'NOT_FOUND') return { state: 'unavailable' as const };
      throw error;
    }
  }
  return { state: 'committed' as const, target, revision: value.revision, reqVersion: value.reqVersion, seq: value.seq, receiptId: value.receiptId };
}

function search(db: OfficeDb, actor: EmployeeRow, navigation: SearchNavigation, counts: ReturnType<typeof delegationCounts> | undefined) {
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
    return { generation, items: [], total: 0, receipt: authorizedReceipt(db, actor, input.operationKey) };
  }
  const query = input.query?.trim().toLowerCase() ?? '';
  text(query, 'search query', 1024, true);
  const scope = input.scope ?? (input.query === undefined && input.entityTypes === undefined && input.within === undefined ? 'actionable' : 'all');
  requireOffice(['all', 'mine', 'department', 'actionable', 'unread'].includes(scope), 'INVALID_INPUT', 'Choose an available search scope.');
  const enabledTypes: readonly OfficeRef['entity_type'][] = [...types, ...(db.calendarEnabled ? ['reminder' as const] : []),
    ...(db.knowledgeEnabled ? ['knowledge' as const] : []), ...(db.channelsEnabled ? ['channel' as const,'thread' as const] : [])];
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
      const rows = db.all<EmployeeRow>(`SELECT * FROM employees WHERE tenant_id = ? AND active = 1
        AND (? <> 'mine' OR employee_id = ?) AND (? <> 'department' OR department_id IS ?) ORDER BY name, employee_id`,
      tenantId, scope, actor.employee_id, scope, actor.department_id);
      items.push(...rows.filter(row => matches(row.name, row.profile)).map(row => withDelegationCounts(employeeItem(row), row, actor, counts)));
    }
    if (selected.includes('department')) {
      const rows = db.all<{ department_id: string; name: string; overview: string }>(`SELECT department_id, name, overview FROM departments
        WHERE tenant_id = ? AND (? = 'all' OR department_id = ?) ORDER BY name, department_id`, tenantId, scope, actor.department_id);
      items.push(...rows.filter(row => matches(row.name, row.overview)).map(row =>
        ({ ref: ref('department', row.department_id), label: row.name, summary: teaser(row.overview) })));
    }
  }
  if (!input.within && selected.includes('task') && scope !== 'unread') {
    const rows = scope === 'actionable' ? actionableTasks(db, actor) : db.all<TaskRow>(`SELECT t.* FROM tasks t JOIN employees e
      ON e.tenant_id = t.tenant_id AND e.employee_id = t.assignee_id WHERE t.tenant_id = ?
      AND (? <> 'mine' OR t.assignee_id = ? OR t.reviewer_id = ?) AND (? <> 'department' OR e.department_id IS ?)
      ORDER BY t.updated_at DESC, t.task_id`, tenantId, scope, actor.employee_id, actor.employee_id, scope, actor.department_id);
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
  if (selected.includes('dm') || selected.includes('message')) {
    const priority = scope === 'actionable' ? priorities(db, actor) : null;
    for (const dm of actorConversations(db, actor, input.within?.id)) {
      const counterpart = otherEmployee(dm, principal);
      if (scope === 'department' && (counterpart === null || db.employee(tenantId, counterpart, false).department_id !== actor.department_id)) continue;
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
          label: actor.role === 'chief' && message.author === HUMAN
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

export function openDetail(db: OfficeDb, actor: EmployeeRow, target: OfficeRef, existing: readonly DetailNavigation[]): DetailNavigation | { reminder: ReminderRef } {
  if (target.entity_type === 'reminder') {
    readReminder(db, actor, target.id);
    return { reminder: target };
  }
  if (target.entity_type === 'knowledge') {
    readKnowledge(db, actor, target.id);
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
      const window = extendConversation(db, actor, message.conversation_id, previous?.window ?? emptyWindow, target, 'around');
      return { ref: {entity_type:kind,id:message.conversation_id}, window };
    }
  }
  return existing.find(item => item.ref.entity_type === target.entity_type && item.ref.id === target.id) ?? { ref: target };
}

function detailView(db: OfficeDb, actor: EmployeeRow, navigation: DetailNavigation) {
  const target = navigation.ref;
  const principal = employeePrincipal(actor.employee_id);
  try {
    if (target.entity_type === 'knowledge') return { kind: 'knowledge' as const, target, view: readKnowledge(db, actor, target.id) };
    if (target.entity_type === 'dm' || target.entity_type === 'channel' || target.entity_type === 'thread') {
      if (target.entity_type !== 'dm') channelScope(db,actor.tenant_id,target.id,principal,target.entity_type);
      else getConversation(db,actor.tenant_id,target.id,principal);
      return { kind: 'dm' as const, target, view: conversationView(db, actor, target.id, navigation.window ?? emptyWindow) };
    }
    if (target.entity_type === 'task') {
      const row = getTask(db, actor.tenant_id, target.id);
      const { asOf: _asOf, ...view } = taskDetail(db, row, principal, true);
      const canDeliver = actor.role === 'chief' && actor.employee_id === row.reviewer_id && view.task.originMessageRef !== null &&
        (view.task.deliveryStage === 'accepted_awaiting_chief_delivery' || view.task.deliveryStage === 'cancelled_awaiting_chief_delivery');
      const parent = view.parentSummary;
      const canSubmitParent = row.status === 'accepted' && parent?.assignee.employeeId === actor.employee_id && !parent.held && awaitsSubmission(parent.status);
      const showChildProgress = view.task.childCounts.total > 0 && (
        actor.role === 'chief' && row.reviewer_id === actor.employee_id ||
        actor.role === 'department_router' && row.assignee_id === actor.employee_id);
      const commands = taskCommands(db, actor, row);
      const handoff = routerHandoffView(db, row, actor);
      const handoffCandidate = commands.includes('submit_handoff') ? routerHandoffCandidate(db, row, actor) : undefined;
      return { kind: 'task' as const, target, view, showChildProgress,
        ...(handoff && { handoff: { ...handoff, incomingName: db.employee(row.tenant_id, handoff.incomingEmployeeId, false).name } }),
        ...(handoffCandidate && { handoffCandidate }),
        observation: observation(row), commands, canDeliver, canSubmitParent,
        cleanupAction: cancellationAction(db, row, principal) ?? null,
        cancellation: cancellationDetail(db, row, principal) };
    }
    return { kind: 'organization' as const, target, view: organizationDetail(db, actor, target as EntityRef) };
  } catch (error) {
    if (error instanceof OfficeError && error.code === 'NOT_FOUND') return { kind: 'unavailable' as const, target };
    throw error;
  }
}

export function officeSnapshot(db: OfficeDb, actor: EmployeeRow, navigation: Navigation) {
  requireOffice(Array.isArray(navigation.details) && navigation.details.length <= 64, 'SNAPSHOT_CAPACITY', 'Close an open detail to inspect another.');
  const counts = actor.role === 'executor' ? undefined : delegationCounts(db, actor);
  const currentHome = home(db, actor, counts);
  const currentSearch = navigation.search ? search(db, actor, navigation.search, counts) : null;
  const channelCandidates = db.channelsEnabled && actor.role === 'chief' ? Object.fromEntries(
    [...currentHome.directory.items, ...(currentSearch?.items ?? [])].flatMap(({ ref }) => {
      const observed = ref.entity_type === 'employee' && observeChannelRouter(db, actor, ref.id);
      return observed ? [[ref.id, observed]] : [];
    })) : undefined;
  return {
    asOfSeq: actor.home_projection_seq,
    home: currentHome,
    vstatic: myRole(db, actor),
    search: currentSearch,
    ...(channelCandidates && { channelCandidates }),
    details: navigation.details.map(item => detailView(db, actor, item)),
  };
}

export type OfficeSnapshot = ReturnType<typeof officeSnapshot>;
