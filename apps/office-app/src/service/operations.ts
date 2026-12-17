import { randomUUID } from 'node:crypto';
import type { AddEmployeeToPositionInput, AddPositionWithStaffInput, AppReleaseProof, ApplyUnitHandoffInput, AutonomousStaffingTarget, CancelUnitHandoffInput, ChangePositionRoleKindInput,
  ChiefMessagesQuery, CreateRoleKindInput, CreateUnitWithStaffInput, DeactivateRoleKindInput, DecideAppRequestInput, EditCompanyInput, EditOrganizationTextInput,
  EntityRef, HoldStaffingRegistrationInput, HumanTaskReviewInput, InitiateUnitHandoffInput, ListAppRequestsQuery, OfficeAttentionCursor, OfficeRef, OfficeServiceOptions, OfficeWorkerBinding, PrivateChannelSeed,
  ProvisionTenantInput, PublishPositionBriefInput, PublishRoleKindInput, PublishStaffingRegistrationInput, ReadStaffingRegistrationInput, ReconfirmAppRequestInput, RenameOrganizationInput, SendChiefMessageInput,
  SubmitAppRequestInput, TransferEmployeePositionInput, UpdatePositionAppsInput, UpdatePositionSkillsInput } from '../contracts.js';
import { currentApprovalNotice, decideAppRequest, listAppRequests, listTenantEffectiveApps, readAppRequest, readEmployeeEffectiveApps,
  reconfirmAppRequest, submitAppRequest } from './app-requests.js';
import { dueReminderIsCurrent, expireReminders } from './calendar.js';
import { listChiefMessages, sendChiefMessage } from './chat.js';
import { configurePrivateChannels } from './channels.js';
import { changeUnitCharter, currentCharterNotice, unitCharter, type CharterCommand } from './charters.js';
import { employeePrincipal, HUMAN, OfficeDb, OfficeError, requireOffice, text, type EmployeeRow } from './database.js';
import { getEmployeeWork, grantCleanupRole, listAuditConversations, listTasks, overviewTasks, readAuditMessages, readTask,
  recordHumanVerification, revokeCleanupRole, submitAuthorizedCleanupAction,
  type AuditConversationsQuery, type AuditMessagesQuery, type HumanCancellationInput, type TaskListQuery } from './human.js';
import type { GrantCleanupInput, HumanVerificationInput } from './cleanup.js';
import { emptyWindow, extendConversation, type ConversationWindow } from './conversation-view.js';
import { employeeOperation, type EmployeeOperation } from './employee-operations.js';
import { transferEmployeePosition } from './executor-transfer.js';
import { currentKnowledgeNotice } from './knowledge.js';
import { listOwnerPublishedKnowledge, publishCompanyKnowledge, readOwnerPublishedKnowledge, type CompanyKnowledgeReleaseInput } from './knowledge.js';
import { addEmployeeToPosition, addPositionWithStaff, changePositionRoleKind, createRoleKind, createUnitWithStaff,
  deactivateRoleKind, editCompany, editOwnerOrganizationText, getOrganization, getTrustedGuidance, holdStaffingRegistration, provisionTenant,
  publishPositionBrief, publishRoleKindVersion, publishStaffingRegistration, readStaffingAuthority, readStaffingRegistration, renameOrganization, updatePositionApps, updatePositionSkills } from './organization.js';
import { attentionViews, officeSnapshot, prepareAttentionDetails, privateMentionHome, openDetail,
  type AttentionDetail, type DetailNavigation, type Navigation, type PreparedAttentionView } from './projections.js';
import { assertReference, getTask, getVisibleMessage } from './read-model.js';
import { applyUnitHandoff, cancelUnitHandoff, enqueuePendingHandoffTasks, initiateUnitHandoff, listUnitHandoffs, readUnitHandoff } from './router-handoff.js';
import { readModelHandoffSource, reviewHumanTask } from './tasks.js';
import { acknowledgeAttention, acknowledgeProjection, bindWorkerInstance, discardUnstartedWorker,
  pendingAttentions, prepareWorker, readPublishedAttention, readWorkerPublication, recordRelease, registerWorker, renewWorker,
  getRegisteredWorker, requireCurrentInstallationBinding, workerActor,
  type AttentionViewClaim, type PublishedAttentionFilter } from './workers.js';

interface AttentionBatch {
  id: string;
  requestIds: readonly string[];
  draft?: { registrationId: string; views: PreparedAttentionView[] };
  published?: { registrationId: string; sourceEpoch: number; views: AttentionViewClaim[] };
}

const attentionHints: Partial<Record<OfficeRef['entity_type'], string>> = {
  task: 'Find the task in current work on Office Home.',
  reminder: 'Check due reminders on Office Home.',
  knowledge: 'Check knowledge requiring review on Office Home.',
  app_request: 'Check pending applications on Office Home.',
  org_unit: 'Check charters requiring action on Office Home.',
};

export function officeOperations(options: OfficeServiceOptions) {
  text(options.dbPath, 'Office database path', 4096);
  text(options.spaceId, 'Host space');
  text(options.launchId, 'Host launch');
  requireOffice(Number.isSafeInteger(options.hostEpoch) && options.hostEpoch > 0,
    'INVALID_INPUT', 'Office requires a trusted positive Host epoch.');
  const db = new OfficeDb(options.dbPath, Date.now, options.calendarEnabled === true, options.knowledgeEnabled === true, options.channelsEnabled === true,
    options.channelSeeds === undefined ? undefined : db=>configurePrivateChannels(db,options.spaceId,options.channelSeeds!));
  const attentionBatches = new Map<string, AttentionBatch>();
  function organizationPrincipal(tenantId: string, binding?: OfficeWorkerBinding): string {
    if (!binding) return HUMAN;
    requireOffice(binding.tenantId === tenantId, 'NOT_FOUND', 'The employee binding is unavailable.');
    return employeePrincipal(requireCurrentInstallationBinding(db, options.spaceId, binding).employee_id);
  }
  function attentionSource(requestId: string) {
    return db.get<{ tenantId:string; employeeId:string; kind:string; subjectId:string; revision:number|null; room?:string|null; handedOff:number|null;
      acceptedAt:number|null; installationId:string; incarnationId:string; grantId:string; createdAt:number }>(
      `SELECT o.tenant_id AS tenantId,o.employee_id AS employeeId,o.subject_type AS kind,o.subject_id AS subjectId,
      o.accepted_at AS acceptedAt,o.installation_id AS installationId,o.incarnation_id AS incarnationId,o.grant_id AS grantId,o.created_at AS createdAt,
      o.handed_off_at AS handedOff,o.subject_revision AS revision${db.channelsEnabled ? ',c.kind AS room' : ''}
      FROM outbox o${db.channelsEnabled ? `
        LEFT JOIN messages m ON o.subject_type='message' AND m.tenant_id=o.tenant_id AND m.message_id=o.subject_id
        LEFT JOIN conversations c ON c.tenant_id=m.tenant_id AND c.conversation_id=m.conversation_id` : ''}
      WHERE o.request_id=?`,requestId);
  }
  function isCurrentNotice(source: NonNullable<ReturnType<typeof attentionSource>>): boolean | undefined {
    const { kind, tenantId, employeeId, subjectId, revision } = source;
    if (kind==='unit_published') return db.chief(tenantId).employee_id===employeeId &&
      !!db.get(`SELECT 1 FROM org_units WHERE tenant_id=? AND unit_id=? AND active=1
        AND (notice_message_id IS NULL OR cobuild_task_id IS NULL)`,tenantId,subjectId);
    if (kind === 'charter_proposal') return revision !== null && currentCharterNotice(db, tenantId, subjectId, revision, employeeId);
    if (kind === 'reminder') return db.calendarEnabled && dueReminderIsCurrent(db, source, subjectId);
    if (kind === 'knowledge') return db.knowledgeEnabled && revision !== null &&
      currentKnowledgeNotice(db, db.employee(tenantId, employeeId), subjectId, revision);
    if (kind === 'approval') return revision !== null &&
      currentApprovalNotice(db, tenantId, subjectId, revision, employeeId);
  }

  function currentAttention(requestId: string, actor: EmployeeRow) {
    const row = attentionSource(requestId);
    const installation = db.installation(actor.tenant_id, actor.employee_id);
    if (!row || !installation || row.tenantId !== actor.tenant_id || row.employeeId !== actor.employee_id ||
        row.acceptedAt === null || row.handedOff !== null || row.installationId !== installation.installation_id ||
        row.incarnationId !== installation.incarnation_id || row.grantId !== installation.grant_id || isCurrentNotice(row) === false) return;
    const principal = employeePrincipal(actor.employee_id);
    try {
      const target: OfficeRef | undefined = (() => {
        switch (row.kind) {
          case 'message': return { entity_type: 'message', id: row.subjectId };
          case 'task': return { entity_type: 'task', id: row.subjectId };
          case 'reminder': return { entity_type: 'reminder', id: row.subjectId };
          case 'knowledge': return { entity_type: 'knowledge', id: row.subjectId };
          case 'approval': return { entity_type: 'app_request', id: row.subjectId };
          case 'unit_published': return { entity_type: 'org_unit', id: row.subjectId };
          case 'charter_proposal': {
            const unit = db.get<{ unit_id: string }>('SELECT unit_id FROM org_unit_charter_proposals WHERE tenant_id = ? AND proposal_id = ?',
              row.tenantId, row.subjectId);
            return unit && { entity_type: 'org_unit', id: unit.unit_id };
          }
        }
      })();
      if (!target) return;
      let taskRevision: number | undefined;
      let message: AttentionDetail['message'];
      let summary = 'Office has a current ' + row.kind.replace('_', ' ') + ' for you.';
      let hint = attentionHints[target.entity_type];
      if (row.kind === 'unit_published') {
        summary = 'A new department has been published.';
        hint = 'Check the department details and remaining follow-up steps on Office Home.';
      }
      if (target.entity_type === 'message') {
        const original = getVisibleMessage(db, row.tenantId, target.id, principal);
        message = { conversationId: original.conversation_id, seq: original.seq };
        const name = original.author === HUMAN ? 'Owner' :
          db.employee(row.tenantId, original.author.slice('employee:'.length), false).name;
        const sender = [...name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim()].slice(0, 60).join('') || 'an employee';
        if (row.room === 'channel' || row.room === 'thread') {
          summary = `New mention from ${sender} in a private ${row.room}.`;
          hint = 'Open the discussion from Private mentions on Office Home.';
        } else {
          summary = `From ${sender}.`;
          hint = 'Read the direct conversation with that sender in Office.';
        }
      }
      if (target.entity_type === 'task') {
        assertReference(db, row.tenantId, principal, target);
        const task = getTask(db, row.tenantId, target.id);
        if (row.revision !== null && task.revision !== row.revision) return;
        taskRevision = task.revision;
      }
      return { requestId, target, taskRevision, ...(message && { message }),
        acceptedAt: row.acceptedAt, payload: { event: row.kind, summary, ...(hint && { hint }) } };
    } catch (error) {
      if (!(error instanceof OfficeError) || error.code !== 'NOT_FOUND') throw error;
    }
  }

  return {
    ready: () => true,
    close: () => db.close(),
    provisionTenant: (input: ProvisionTenantInput) => db.write(() => provisionTenant(db, options.spaceId, input)),
    createUnitWithStaff: (tenantId: string, input: CreateUnitWithStaffInput, actor: OfficeWorkerBinding | 'owner') =>
      db.write(() => {
        requireOffice(actor, 'FORBIDDEN', 'Supply the authorized creator.');
        const principal = actor === 'owner' ? HUMAN : organizationPrincipal(tenantId, actor);
        return createUnitWithStaff(db, tenantId, options.spaceId, principal, input);
      }),
    addPositionWithStaff: (tenantId: string, input: AddPositionWithStaffInput, actor?: OfficeWorkerBinding) =>
      db.write(() => addPositionWithStaff(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), input)),
    addEmployeeToPosition: (tenantId: string, input: AddEmployeeToPositionInput, actor?: OfficeWorkerBinding) =>
      db.write(() => addEmployeeToPosition(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), input)),
    createRoleKind: (tenantId: string, input: CreateRoleKindInput, actor?: OfficeWorkerBinding) =>
      db.write(() => createRoleKind(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), input)),
    publishRoleKindVersion: (tenantId: string, roleKindId: string, input: PublishRoleKindInput, actor?: OfficeWorkerBinding) =>
      db.write(() => publishRoleKindVersion(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), roleKindId, input)),
    deactivateRoleKind: (tenantId: string, roleKindId: string, input: DeactivateRoleKindInput, actor?: OfficeWorkerBinding) =>
      db.write(() => deactivateRoleKind(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), roleKindId, input)),
    changePositionRoleKind: (tenantId: string, positionId: string, input: ChangePositionRoleKindInput, actor?: OfficeWorkerBinding) =>
      db.write(() => changePositionRoleKind(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), positionId, input)),
    publishPositionBrief: (tenantId: string, positionId: string, input: PublishPositionBriefInput, actor?: OfficeWorkerBinding) =>
      db.write(() => publishPositionBrief(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), positionId, input)),
    updatePositionApps: (tenantId: string, positionId: string, input: UpdatePositionAppsInput, actor?: OfficeWorkerBinding) =>
      db.write(() => updatePositionApps(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), positionId, input)),
    updatePositionSkills: (tenantId: string, positionId: string, input: UpdatePositionSkillsInput, actor?: OfficeWorkerBinding) =>
      db.write(() => updatePositionSkills(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), positionId, input)),
    submitAppRequest: (tenantId: string, input: SubmitAppRequestInput, actor?: OfficeWorkerBinding) =>
      db.write(() => submitAppRequest(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), input)),
    reconfirmAppRequest: (tenantId: string, requestId: string, input: ReconfirmAppRequestInput, actor?: OfficeWorkerBinding) =>
      db.write(() => reconfirmAppRequest(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), requestId, input)),
    decideAppRequest: (tenantId: string, requestId: string, input: DecideAppRequestInput, actor?: OfficeWorkerBinding) =>
      db.write(() => decideAppRequest(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), requestId, input)),
    readAppRequest: (tenantId: string, requestId: string) => db.read(() => readAppRequest(db, tenantId, requestId)),
    listAppRequests: (tenantId: string, query?: ListAppRequestsQuery) => db.read(() => listAppRequests(db, tenantId, query)),
    readEmployeeEffectiveApps: (tenantId: string, employeeId: string) =>
      db.read(() => readEmployeeEffectiveApps(db, tenantId, employeeId)),
    listTenantEffectiveApps: (tenantId: string) => db.read(() => listTenantEffectiveApps(db, tenantId)),
    transferEmployeePosition: (tenantId: string, employeeId: string, input: TransferEmployeePositionInput, actor?: OfficeWorkerBinding) =>
      db.write(() => transferEmployeePosition(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), employeeId, input)),
    initiateUnitHandoff: (tenantId: string, input: InitiateUnitHandoffInput, actor?: OfficeWorkerBinding) =>
      db.write(() => initiateUnitHandoff(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), input)),
    applyUnitHandoff: (tenantId: string, handoffId: string, input: ApplyUnitHandoffInput, actor?: OfficeWorkerBinding) =>
      db.write(() => applyUnitHandoff(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), handoffId, input)),
    cancelUnitHandoff: (tenantId: string, handoffId: string, input: CancelUnitHandoffInput, actor?: OfficeWorkerBinding) =>
      db.write(() => cancelUnitHandoff(db, tenantId, options.spaceId, organizationPrincipal(tenantId, actor), handoffId, input)),
    readUnitHandoff: (tenantId: string, handoffId: string) => db.read(() => readUnitHandoff(db, tenantId, handoffId)),
    listUnitHandoffs: (tenantId: string, unitId?: string) => db.read(() => listUnitHandoffs(db, tenantId, unitId)),
    readUnitCharter: (tenantId: string, unitId: string) => db.read(() => unitCharter(db, tenantId, unitId, null)),
    changeUnitCharter: (tenantId: string, unitId: string, command: CharterCommand) =>
      db.write(() => changeUnitCharter(db, tenantId, unitId, null, command)),
    configurePrivateChannels: (entries: readonly PrivateChannelSeed[]) => db.write(() => configurePrivateChannels(db,options.spaceId,entries)),
    readCompany: (tenantId: string) => db.read(() => getOrganization(db, tenantId).tenant),
    editCompany: (tenantId: string, input: EditCompanyInput) => db.write(() => editCompany(db, tenantId, options.spaceId, input)),
    editOwnerOrganizationText: (tenantId: string, input: EditOrganizationTextInput) =>
      db.write(() => editOwnerOrganizationText(db, tenantId, options.spaceId, input)),
    renameOrganization: (tenantId: string, input: RenameOrganizationInput) =>
      db.write(() => renameOrganization(db, tenantId, options.spaceId, input)),
    readOrganization: (tenantId: string) => db.read(() => getOrganization(db, tenantId)),
    listOwnerPublishedKnowledge: (tenantId:string, query?: {limit?:number; cursor?:string}) =>
      db.read(() => listOwnerPublishedKnowledge(db,tenantId,options.spaceId,query)),
    readOwnerPublishedKnowledge: (tenantId:string, knowledgeId:string) =>
      db.read(() => readOwnerPublishedKnowledge(db,tenantId,options.spaceId,knowledgeId)),
    publishCompanyKnowledge: (tenantId:string, knowledgeId:string, input:CompanyKnowledgeReleaseInput) =>
      db.write(() => publishCompanyKnowledge(db,tenantId,options.spaceId,knowledgeId,input)),
    readTrustedGuidance: (binding: OfficeWorkerBinding) => db.read(() => {
      const employee = requireCurrentInstallationBinding(db, options.spaceId, binding);
      return getTrustedGuidance(db, employee.tenant_id, options.spaceId, employee.agent_id);
    }),
    readStaffingAuthority: (binding: OfficeWorkerBinding, target: AutonomousStaffingTarget) =>
      db.read(() => readStaffingAuthority(db, binding.tenantId, options.spaceId, organizationPrincipal(binding.tenantId, binding), target)),
    readStaffingRegistration: (tenantId: string, input: ReadStaffingRegistrationInput) =>
      db.read(() => readStaffingRegistration(db, tenantId, options.spaceId, input)),
    holdStaffingRegistration: (tenantId: string, input: HoldStaffingRegistrationInput) =>
      db.write(() => holdStaffingRegistration(db, tenantId, options.spaceId, input)),
    publishStaffingRegistration: (tenantId: string, input: PublishStaffingRegistrationInput) => db.write(() => {
      const result = publishStaffingRegistration(db, tenantId, options.spaceId, input);
      const activeEmployee = db.get<{ active: 0 | 1 }>(
        'SELECT active FROM employees WHERE tenant_id = ? AND employee_id = ?',
        tenantId,
        input.employeeId,
      );
      const installation = activeEmployee?.active === 1 ? db.installation(tenantId, input.employeeId) : undefined;
      if (installation) enqueuePendingHandoffTasks(db, tenantId, input.employeeId, installation.grant_id);
      return result;
    }),
    readWorkerPublication: (bindingId: string, runtimeInstanceId: string) =>
      db.read(() => readWorkerPublication(db, options, bindingId, runtimeInstanceId)),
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
      if (db.installation(binding.tenantId, binding.employeeId)) {
        enqueuePendingHandoffTasks(db, binding.tenantId, binding.employeeId, binding.grantId);
      }
    }),
    sendChiefMessage: (tenantId: string, input: SendChiefMessageInput) => db.write(() => sendChiefMessage(db, tenantId, input)),
    listChiefMessages: (tenantId: string, query?: ChiefMessagesQuery) => db.read(() => listChiefMessages(db, tenantId, query)),
    listTasks: (tenantId: string, query?: TaskListQuery) => db.read(() => listTasks(db, tenantId, query)),
    readTask: (tenantId: string, taskId: string) => db.read(() => readTask(db, tenantId, taskId)),
    reviewHumanTask: (tenantId: string, taskId: string, input: HumanTaskReviewInput) =>
      db.write(() => reviewHumanTask(db, tenantId, taskId, input)),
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
      const [candidate] = pendingAttentions(db, 1, undefined, requestId);
      if (!candidate) return false;
      const current = isCurrentNotice(original);
      if (current === false) return false;
      const privateNotice=original.room==='channel'||original.room==='thread';
      if (!privateNotice && current === undefined) return true;
      const { tenantId, employeeId, homeProjectionSeq } = candidate;
      const actor = db.employee(tenantId, employeeId);
      if (privateNotice && !privateMentionHome(db,actor).items.some(item=>item.requestId===requestId)) return false;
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
      if(!proof) return proof;
      const batch = attentionBatches.get(filter.bindingId);
      if (batch) {
        const published = batch.published;
        const views: AttentionViewClaim[] = [], superseded: string[] = [];
        for (const id of proof.requestIds) {
          const row = attentionSource(id);
          if (!row || !batch.requestIds.includes(id)) continue;
          const notice = currentAttention(id, db.employee(row.tenantId, row.employeeId));
          if (!notice) {
            superseded.push(id);
            continue;
          }
          if (published?.sourceEpoch !== proof.sourceEpoch || published?.registrationId !== proof.registrationId) continue;
          const view = published.views.find(item => item.requestId === id);
          if (view && view.taskRevision === notice.taskRevision) views.push(view);
        }
        return { ...proof, preparedBatchId: published?.registrationId === proof.registrationId &&
          published.sourceEpoch === proof.sourceEpoch ? batch.id : undefined,
          views, requestIds: views.map(view => view.requestId),
          ...(superseded.length && { supersededHandoffRequestIds: superseded }) };
      }
      let mentionCoverage: Set<string>|undefined;
      const superseded: string[] = [];
      const eligible=proof.requestIds.filter(id=>{
        const row=attentionSource(id);
        if (!row || db.channelsEnabled && row.kind==='message' && row.room===null) return false;
        if (isCurrentNotice(row) === false) {
          superseded.push(id);
          return false;
        }
        if (row.room!=='channel' && row.room!=='thread') return true;
        if (!mentionCoverage) {
          const actor=db.employee(row.tenantId,row.employeeId);
          mentionCoverage = new Set(actor.home_projection_seq > proof.homeProjectionSeq ? [] :
            privateMentionHome(db, actor).items.flatMap(item => item.requestId ? [item.requestId] : []));
        }
        return mentionCoverage.has(id);
      });
      return {...proof,requestIds:eligible,...(superseded.length > 0 && { supersededHandoffRequestIds: superseded })};
    }),
    readAttentionSummaries: (binding: OfficeWorkerBinding, requestIds: readonly string[]) => db.read(() => {
      const actor = requireCurrentInstallationBinding(db, options.spaceId, binding);
      return requestIds.slice(0, 100).flatMap(id => {
        const notice = currentAttention(id, actor);
        return notice ? [{ requestId: id, acceptedAt: notice.acceptedAt, payload: notice.payload }] : [];
      });
    }),
    setAttentionBatch: (bindingId: string, requestIds: readonly string[]) => {
      text(bindingId, 'Worker binding');
      requireOffice(Array.isArray(requestIds) && requestIds.length <= 100, 'INVALID_INPUT', 'Prepare at most 100 requests at a time.');
      for (const id of requestIds) text(id, 'attention request ID', 512);
      const prior = attentionBatches.get(bindingId);
      if (prior?.requestIds.length === requestIds.length && requestIds.every((id, index) => prior.requestIds[index] === id)) return prior.id;
      const batch = { id: randomUUID(), requestIds: [...new Set(requestIds)] };
      attentionBatches.set(bindingId, batch);
      return batch.id;
    },
    prepareWorker: (input: OfficeWorkerBinding) => db.write(() => prepareWorker(db, options, input)),
    bindWorkerInstance: (bindingId: string, runtimeInstanceId: string) => db.write(() => bindWorkerInstance(db, options, bindingId, runtimeInstanceId)),
    discardUnstartedWorker: (bindingId: string) => {
      db.write(() => discardUnstartedWorker(db, options, bindingId));
      attentionBatches.delete(bindingId);
    },
    onAppInstanceReleased: (proof: AppReleaseProof) => {
      const bindings = db.write(() => recordRelease(db, options, proof));
      for (const bindingId of bindings) attentionBatches.delete(bindingId);
      return bindings;
    },
    register: (credential: string) => db.write(() => registerWorker(db, options, credential)),
    renew: (credential: string, registrationId: string) => db.write(() => renewWorker(db, options, credential, registrationId)),
    projection: (credential: string, registrationId: string, input: Parameters<typeof acknowledgeProjection>[4] &
        { attention?: { batchId: string; views: AttentionViewClaim[] } }) => {
      const { launch } = getRegisteredWorker(db, options, credential, registrationId);
      const batch = attentionBatches.get(launch.binding_id);
      const ack = input.attention;
      const views = ack?.batchId === batch?.id && batch?.draft?.registrationId === registrationId
        ? ack?.views.filter(view => typeof view.viewId === 'string' && /^[A-Za-z0-9_]+$/.test(view.viewId) &&
            batch.draft?.views.some(item => item.requestId === view.requestId && item.reference === view.reference &&
              item.taskRevision === view.taskRevision)) : undefined;
      if (!db.write(() => acknowledgeProjection(db, options, credential, registrationId, input))) return;
      if (batch && !input.healthy) delete batch.published;
      if (batch && views && input.healthy && input.sourceEpoch)
        batch.published = { registrationId, sourceEpoch: input.sourceEpoch, views };
    },
    snapshot: (credential: string, registrationId: string, navigation: Navigation, deliveryConversationId?: string,
        skipped: { dismissed: string[]; prepared: string[] } = { dismissed: [], prepared: [] }) => db.read(() => {
      const { launch, actor } = getRegisteredWorker(db, options, credential, registrationId);
      const batch = attentionBatches.get(launch.binding_id);
      if (!batch) return officeSnapshot(db, actor, navigation, options.requestableAppIds, deliveryConversationId);
      const targets = batch.requestIds.flatMap(id => {
        const notice = currentAttention(id, actor);
        return notice ? [notice] : [];
      });
      const dismissed = new Set(skipped.dismissed), prepared = new Set(skipped.prepared);
      const next = prepareAttentionDetails(db, actor, navigation, targets, dismissed, prepared);
      const snapshot = officeSnapshot(db, actor, next, options.requestableAppIds, deliveryConversationId);
      const views = attentionViews(snapshot, targets);
      batch.draft = { registrationId, views };
      return { ...snapshot, attentionFrame: { batchId: batch.id, navigation: next, views } };
    }),
    open_detail: (credential: string, registrationId: string, target: OfficeRef, details: readonly DetailNavigation[]) =>
      db.read(() => openDetail(db, workerActor(db, options, credential, registrationId), target, details)),
    readWorkerSkillScope: (credential: string, registrationId: string) => db.read(() => {
      const actor = workerActor(db, options, credential, registrationId);
      const installation = db.installation(actor.tenant_id, actor.employee_id);
      requireOffice(installation, 'INSTALLATION_UNAVAILABLE', 'Office Skill access requires the current installation.');
      const guidance = getTrustedGuidance(db, actor.tenant_id, options.spaceId, actor.agent_id);
      return { binding: { tenantId: actor.tenant_id, employeeId: actor.employee_id, agentId: actor.agent_id,
        installationId: installation.installation_id, incarnationId: installation.incarnation_id, grantId: installation.grant_id },
        registrationId, positionId: guidance.positionId, positionRevision: guidance.positionRevision, positionSkills: guidance.positionSkills };
    }),
    conversation_window: (credential: string, registrationId: string, conversationId: string, window: ConversationWindow | undefined,
      anchor: EntityRef, direction: 'before' | 'after', count?: number) =>
      db.read(() => extendConversation(db, workerActor(db, options, credential, registrationId), conversationId,
        window ?? emptyWindow, anchor, direction, count)),
    execute: (credential: string, registrationId: string, operation: EmployeeOperation) => db.write(() => {
      const actor = workerActor(db, options, credential, registrationId);
      if (operation.kind === 'submit_app_request' && options.requestableAppIds !== undefined) {
        requireOffice(options.requestableAppIds.includes(operation.input.appId), 'INVALID_INPUT',
          'Choose an application available in this Office.');
      }
      return employeeOperation(db, actor, operation);
    }),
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
