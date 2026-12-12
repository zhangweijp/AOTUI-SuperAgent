import type { PrivateChannelSeed, AddExecutorInput, AppReleaseProof, ChiefMessagesQuery, CreateDepartmentInput, EditCompanyInput, EditOrganizationTextInput, EditPositionBriefInput, RenameOrganizationInput, EntityRef, OfficeAttentionCursor, OfficeRef, OfficeServiceOptions, OfficeWorkerBinding,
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
import { listOwnerPublishedKnowledge, publishCompanyKnowledge, readOwnerPublishedKnowledge, type CompanyKnowledgeReleaseInput } from './knowledge.js';
import { transferExecutor, type TransferExecutorInput } from './executor-transfer.js';
import { confirmRouterHandoff, isRouterHandoffNotice, readRouterHandoff, readRouterPosition, type ConfirmRouterHandoffInput } from './router-handoff.js';
import { addDepartment, addExecutor, editCompany, editOwnerOrganizationText, editPositionBrief, getOrganization, getPositionBrief, getTenant, provisionTenant, readAddedDepartment, readAddedExecutor, renameOrganization } from './organization.js';
import { officeSnapshot, privateMentionHome, openDetail, type DetailNavigation, type Navigation } from './projections.js';
import { readModelHandoffSource } from './tasks.js';
import { acknowledgeAttention, acknowledgeProjection, bindWorkerInstance, discardUnstartedWorker,
  pendingAttentions, prepareWorker, readPublishedAttention, recordRelease, registerWorker, renewWorker, requireCurrentInstallationBinding, workerActor,
  type PublishedAttentionFilter } from './workers.js';

export function officeOperations(options: OfficeServiceOptions) {
  text(options.dbPath, 'Office database path', 4096);
  text(options.spaceId, 'Host space');
  text(options.launchId, 'Host launch');
  requireOffice(Number.isSafeInteger(options.hostEpoch) && options.hostEpoch > 0,
    'INVALID_INPUT', 'Office requires a trusted positive Host epoch.');
  const db = new OfficeDb(options.dbPath, Date.now, options.calendarEnabled === true, options.knowledgeEnabled === true, options.channelsEnabled === true,
    options.channelSeeds === undefined ? undefined : db=>configurePrivateChannels(db,options.spaceId,options.channelSeeds!));
  function attentionSource(requestId: string) {
    return db.get<{ tenantId:string; employeeId:string; kind:string; subjectId:string; revision?:number; room?:string|null; handedOff:number|null }>(
      `SELECT o.tenant_id AS tenantId,o.employee_id AS employeeId,o.subject_type AS kind,o.subject_id AS subjectId,
      o.handed_off_at AS handedOff${db.knowledgeEnabled ? ',o.subject_revision AS revision' : ''}${db.channelsEnabled ? ',c.kind AS room' : ''}
      FROM outbox o${db.channelsEnabled ? `
        LEFT JOIN messages m ON o.subject_type='message' AND m.tenant_id=o.tenant_id AND m.message_id=o.subject_id
        LEFT JOIN conversations c ON c.tenant_id=m.tenant_id AND c.conversation_id=m.conversation_id` : ''}
      WHERE o.request_id=?`,requestId);
  }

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
    transferExecutor: (tenantId:string, employeeId:string, input:TransferExecutorInput, hostQuiescent:boolean) =>
      db.write(() => transferExecutor(db,tenantId,options.spaceId,employeeId,input,hostQuiescent)),
    readRouterHandoff: (tenantId: string, taskId: string) => db.read(() => readRouterHandoff(db, tenantId, options.spaceId, taskId)),
    readRouterPosition: (tenantId: string, agentId: string) => db.read(() => readRouterPosition(db, tenantId, options.spaceId, agentId)),
    confirmRouterHandoff: (tenantId: string, input: ConfirmRouterHandoffInput, hostQuiescent: boolean) =>
      db.write(() => confirmRouterHandoff(db, tenantId, options.spaceId, input, hostQuiescent)),
    listOwnerPublishedKnowledge: (tenantId:string, query?: {limit?:number; cursor?:string}) =>
      db.read(() => listOwnerPublishedKnowledge(db,tenantId,options.spaceId,query)),
    readOwnerPublishedKnowledge: (tenantId:string, knowledgeId:string) =>
      db.read(() => readOwnerPublishedKnowledge(db,tenantId,options.spaceId,knowledgeId)),
    publishCompanyKnowledge: (tenantId:string, knowledgeId:string, input:CompanyKnowledgeReleaseInput) =>
      db.write(() => publishCompanyKnowledge(db,tenantId,options.spaceId,knowledgeId,input)),
    readPositionBrief: (tenantId: string, agentId: string) => db.read(() => getPositionBrief(db, tenantId, options.spaceId, agentId)),
    editPositionBrief: (tenantId:string, employeeId:string, input:EditPositionBriefInput, hostQuiescent:boolean) =>
      db.write(() => editPositionBrief(db,tenantId,options.spaceId,employeeId,input,hostQuiescent)),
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
    readModelHandoffSource: (binding: OfficeWorkerBinding, taskId: string) => db.read(() =>
      readModelHandoffSource(db, requireCurrentInstallationBinding(db, options.spaceId, binding), taskId)),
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
      const original = attentionSource(requestId);
      if (!original || (db.channelsEnabled && original.kind==='message' && original.room===null)) return false;
      if (original.kind === 'task' && isRouterHandoffNotice(db, requestId)) {
        return pendingAttentions(db, 1, undefined, requestId).length === 1;
      }
      const privateNotice=original.room==='channel'||original.room==='thread';
      if (!privateNotice && original.kind !== 'reminder' && original.kind !== 'knowledge') return true;
      const [candidate] = pendingAttentions(db, 1, undefined, requestId);
      if (!candidate) return false;
      const { tenantId, employeeId, homeProjectionSeq } = candidate;
      const actor = db.employee(tenantId, employeeId);
      if (privateNotice) {
        if (!privateMentionHome(db,actor).items.some(item=>item.requestId===requestId)) return false;
      } else if (original.kind === 'reminder') {
        if (!db.calendarEnabled || !dueReminderIsCurrent(db, candidate, original.subjectId)) return false;
      } else if (!db.knowledgeEnabled || original.revision === undefined ||
        !currentKnowledgeNotice(db, actor, original.subjectId, original.revision)) return false;
      const launched = db.get<{asOfSeq:number|null}>(`SELECT r.last_published_seq AS asOfSeq FROM worker_launches l
        LEFT JOIN worker_registrations r ON r.binding_id=l.binding_id AND r.state='ready' AND r.healthy=1 AND r.lease_expires_at>?
        WHERE l.tenant_id=? AND l.employee_id=? AND l.released_at IS NULL`,db.now(),tenantId,employeeId);
      if (launched) return !privateNotice || (launched.asOfSeq??-1)>=actor.home_projection_seq;
      // A verified-cold candidate must also have a sound, complete business snapshot before a Host wake.
      return officeSnapshot(db, actor, { details: [] }).asOfSeq >= homeProjectionSeq;
    }),
    acknowledgeAttention: (requestId: string) => db.write(() => acknowledgeAttention(db, requestId)),
    acknowledgeHandoff: (requestId: string) => db.write(() => {
      const original=db.channelsEnabled ? attentionSource(requestId) : undefined;
      acknowledgeAttention(db, requestId, true);
      if(original?.handedOff===null && (original.room==='channel'||original.room==='thread'))
        db.bumpHome(original.tenantId,[original.employeeId]);
    }),
    readPublishedAttention: (filter: PublishedAttentionFilter) => db.read(() => {
      const proof=readPublishedAttention(db,options,filter);
      if(!db.channelsEnabled || !proof) return proof;
      let mentionCoverage: Set<string>|undefined;
      const eligible=proof.requestIds.filter(id=>{
        const row=attentionSource(id);
        if (!row || row.kind==='message' && row.room===null) return false;
        if (row.room!=='channel' && row.room!=='thread') return true;
        if (!mentionCoverage) {
          const actor=db.employee(row.tenantId,row.employeeId);
          mentionCoverage=new Set(actor.home_projection_seq>proof.homeProjectionSeq ? [] :
            privateMentionHome(db,actor).items.map(item=>item.requestId));
        }
        return mentionCoverage.has(id);
      });
      return {...proof,requestIds:eligible};
    }),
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
