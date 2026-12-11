import type { PrivateChannelSeed, AddExecutorInput, AppReleaseProof, ChiefMessagesQuery, CreateDepartmentInput, EditCompanyInput, EditOrganizationTextInput, RenameOrganizationInput, EntityRef, OfficeAttentionCursor, OfficeRef, OfficeServiceOptions, OfficeWorkerBinding,
  ProvisionTenantInput, SendChiefMessageInput } from '../contracts.js';
import { dueReminderIsCurrent, expireReminders } from './calendar.js';
import { listChiefMessages, sendChiefMessage } from './chat.js';
import { configurePrivateChannels } from './channels.js';
import { OfficeDb, requireOffice, text } from './database.js';
import { getEmployeeWork, grantCleanupRole, listAuditConversations, listTasks, overviewTasks, readAuditMessages, readTask,
  recordHumanVerification, revokeCleanupRole, submitAuthorizedCleanupAction,
  type AuditConversationsQuery, type AuditMessagesQuery, type HumanCancellationInput, type TaskListQuery } from './human.js';
import type { GrantCleanupInput, HumanVerificationInput } from './cleanup.js';
import { emptyWindow, extendConversation, type ConversationWindow } from './conversation-view.js';
import { employeeOperation, type EmployeeOperation } from './employee-operations.js';
import { currentKnowledgeNotice } from './knowledge.js';
import { addDepartment, addExecutor, editCompany, editOwnerOrganizationText, getOrganization, getTenant, provisionTenant, readAddedDepartment, readAddedExecutor, renameOrganization } from './organization.js';
import { officeSnapshot, openDetail, type DetailNavigation, type Navigation } from './projections.js';
import { acknowledgeAttention, acknowledgeProjection, bindWorkerInstance, discardUnstartedWorker,
  pendingAttentions, prepareWorker, readPublishedAttention, recordRelease, registerWorker, renewWorker, workerActor,
  type PublishedAttentionFilter } from './workers.js';

export function officeOperations(options: OfficeServiceOptions) {
  text(options.dbPath, 'Office database path', 4096);
  text(options.spaceId, 'Host space');
  text(options.launchId, 'Host launch');
  requireOffice(Number.isSafeInteger(options.hostEpoch) && options.hostEpoch > 0,
    'INVALID_INPUT', 'Office requires a trusted positive Host epoch.');
  const db = new OfficeDb(options.dbPath, Date.now, options.calendarEnabled === true, options.knowledgeEnabled === true, options.channelsEnabled === true,
    options.channelSeeds === undefined ? undefined : db=>configurePrivateChannels(db,options.spaceId,options.channelSeeds!));
  return {
    ready: () => true,
    close: () => db.close(),
    provisionTenant: (input: ProvisionTenantInput) => db.write(() => provisionTenant(db, options.spaceId, input)),
    addExecutor: (tenantId: string, input: AddExecutorInput) => db.write(() => addExecutor(db, tenantId, options.spaceId, input)),
    readAddedExecutor: (tenantId: string, input: AddExecutorInput) => db.read(() => readAddedExecutor(db, tenantId, options.spaceId, input)),
    addDepartment: (tenantId: string, input: CreateDepartmentInput) => db.write(() => addDepartment(db, tenantId, options.spaceId, input)),
    readAddedDepartment: (tenantId: string, input: CreateDepartmentInput) => db.read(() => readAddedDepartment(db, tenantId, options.spaceId, input)),
    configurePrivateChannels: (entries: readonly PrivateChannelSeed[]) => db.write(() => configurePrivateChannels(db,options.spaceId,entries)),
    readCompany: (tenantId: string) => db.read(() => getTenant(db, tenantId)),
    editCompany: (tenantId: string, input: EditCompanyInput) => db.write(() => editCompany(db, tenantId, options.spaceId, input)),
    editOwnerOrganizationText: (tenantId: string, input: EditOrganizationTextInput) =>
      db.write(() => editOwnerOrganizationText(db, tenantId, options.spaceId, input)),
    renameOrganization: (tenantId: string, input: RenameOrganizationInput) =>
      db.write(() => renameOrganization(db, tenantId, options.spaceId, input)),
    readOrganization: (tenantId: string) => db.read(() => getOrganization(db, tenantId)),
    configureInstallation: (binding: OfficeWorkerBinding) => db.write(() => {
      requireOffice(db.employee(binding.tenantId, binding.employeeId).space_id === options.spaceId,
        'NOT_FOUND', 'The employee binding is unavailable.');
      db.configureInstallation(binding);
    }),
    revokeInstallation: (binding: OfficeWorkerBinding) => db.write(() => {
      requireOffice(db.employee(binding.tenantId, binding.employeeId, false).space_id === options.spaceId,
        'NOT_FOUND', 'The employee binding is unavailable.');
      db.revokeInstallation(binding);
    }),
    restoreInstallation: (binding: OfficeWorkerBinding, previousGrantId: string) => db.write(() => {
      requireOffice(db.employee(binding.tenantId, binding.employeeId).space_id === options.spaceId,
        'NOT_FOUND', 'The employee binding is unavailable.');
      db.restoreInstallation(binding, previousGrantId);
    }),
    sendChiefMessage: (tenantId: string, input: SendChiefMessageInput) => db.write(() => sendChiefMessage(db, tenantId, input)),
    listChiefMessages: (tenantId: string, query?: ChiefMessagesQuery) => db.read(() => listChiefMessages(db, tenantId, query)),
    listTasks: (tenantId: string, query?: TaskListQuery) => db.read(() => listTasks(db, tenantId, query)),
    readTask: (tenantId: string, taskId: string) => db.read(() => readTask(db, tenantId, taskId)),
    overviewTasks: (tenantId: string) => db.read(() => overviewTasks(db, tenantId)),
    getEmployeeWork: (tenantId: string, employeeId: string) => db.read(() => getEmployeeWork(db, tenantId, employeeId)),
    listAuditConversations: (tenantId: string, query?: AuditConversationsQuery) =>
      db.read(() => listAuditConversations(db, tenantId, query)),
    readAuditMessages: (tenantId: string, conversationId: string, query?: AuditMessagesQuery) =>
      db.read(() => readAuditMessages(db, tenantId, conversationId, query)),
    grantCleanupRole: (tenantId: string, taskId: string, input: GrantCleanupInput) =>
      db.write(() => grantCleanupRole(db, tenantId, taskId, input)),
    revokeCleanupRole: (tenantId: string, taskId: string, grantId: string,
      input: { expectedTaskRevision: number; operationKey: string; reason: string }) =>
      db.write(() => revokeCleanupRole(db, tenantId, taskId, grantId, input)),
    recordHumanVerification: (tenantId: string, taskId: string, input: HumanVerificationInput) =>
      db.write(() => recordHumanVerification(db, tenantId, taskId, input)),
    submitAuthorizedCleanupAction: (tenantId: string, taskId: string, input: HumanCancellationInput) =>
      db.write(() => submitAuthorizedCleanupAction(db, tenantId, taskId, input)),
    expireReminders: () => expireReminders(db),
    listPendingAttentions: (limit?: number, after?: OfficeAttentionCursor) => db.read(() => pendingAttentions(db, limit, after)),
    canForwardAttention: (requestId: string) => db.read(() => {
      const original = db.get<{ subject_type: string; subject_id: string; subject_revision?: number }>(
        'SELECT subject_type, subject_id' + (db.knowledgeEnabled ? ', subject_revision' : '') + ' FROM outbox WHERE request_id = ?', requestId);
      if (!original) return false;
      if (original.subject_type !== 'reminder' && original.subject_type !== 'knowledge') return true;
      const [candidate] = pendingAttentions(db, 1, undefined, requestId);
      if (!candidate) return false;
      const { tenantId, employeeId, homeProjectionSeq } = candidate;
      const actor = db.employee(tenantId, employeeId);
      if (original.subject_type === 'reminder') {
        if (!db.calendarEnabled || !dueReminderIsCurrent(db, candidate, original.subject_id)) return false;
      } else if (!db.knowledgeEnabled || original.subject_revision === undefined ||
        !currentKnowledgeNotice(db, actor, original.subject_id, original.subject_revision)) return false;
      const launched = db.get('SELECT 1 FROM worker_launches WHERE tenant_id = ? AND employee_id = ? AND released_at IS NULL',
        tenantId, employeeId);
      // A live candidate has already proved the current registration and its Home watermark.
      if (launched) return true;
      // A verified-cold candidate must also have a sound, complete business snapshot before a Host wake.
      return officeSnapshot(db, actor, { details: [] }).asOfSeq >= homeProjectionSeq;
    }),
    acknowledgeAttention: (requestId: string) => db.write(() => acknowledgeAttention(db, requestId)),
    acknowledgeHandoff: (requestId: string) => db.write(() => acknowledgeAttention(db, requestId, true)),
    readPublishedAttention: (filter: PublishedAttentionFilter) => db.read(() => readPublishedAttention(db, options, filter)),
    prepareWorker: (input: OfficeWorkerBinding) => db.write(() => prepareWorker(db, options, input)),
    bindWorkerInstance: (bindingId: string, runtimeInstanceId: string) => db.write(() => bindWorkerInstance(db, options, bindingId, runtimeInstanceId)),
    discardUnstartedWorker: (bindingId: string) => db.write(() => discardUnstartedWorker(db, options, bindingId)),
    onAppInstanceReleased: (proof: AppReleaseProof) => db.write(() => recordRelease(db, options, proof)),
    register: (credential: string) => db.write(() => registerWorker(db, options, credential)),
    renew: (credential: string, registrationId: string) => db.write(() => renewWorker(db, options, credential, registrationId)),
    projection: (credential: string, registrationId: string, input: { attemptNo: number; asOfSeq: number; healthy: boolean; sourceEpoch?: number }) =>
      db.write(() => acknowledgeProjection(db, options, credential, registrationId, input)),
    snapshot: (credential: string, registrationId: string, navigation: Navigation) =>
      db.read(() => officeSnapshot(db, workerActor(db, options, credential, registrationId), navigation)),
    open_detail: (credential: string, registrationId: string, target: OfficeRef, details: readonly DetailNavigation[]) =>
      db.read(() => openDetail(db, workerActor(db, options, credential, registrationId), target, details)),
    conversation_window: (credential: string, registrationId: string, conversationId: string, window: ConversationWindow | undefined,
      anchor: EntityRef, direction: 'before' | 'after', count?: number) =>
      db.read(() => extendConversation(db, workerActor(db, options, credential, registrationId), conversationId,
        window ?? emptyWindow, anchor, direction, count)),
    execute: (credential: string, registrationId: string, operation: EmployeeOperation) =>
      db.write(() => employeeOperation(db, workerActor(db, options, credential, registrationId), operation)),
  };
}

export type OfficeOperations = ReturnType<typeof officeOperations>;
export type OfficeMethod = keyof OfficeOperations;
export const workerMethods = [
  'register', 'renew', 'projection', 'snapshot', 'open_detail', 'conversation_window', 'execute',
] as const satisfies readonly OfficeMethod[];

export interface Request {
  id: number;
  method: OfficeMethod;
  args: unknown[];
}

export type Reply = { id: number; ok: true; result?: unknown } | { id: number; ok: false; code: string; message: string };
