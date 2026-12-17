import type {
  DecideAppRequestInput,
  EntityRef,
  ReconfirmAppRequestInput,
  SubmitAppRequestInput,
} from '../contracts.js';
import { decideAppRequest, reconfirmAppRequest, submitAppRequest } from './app-requests.js';
import { createReminder, resolveReminder, type CreateReminder, type ResolveReminder } from './calendar.js';
import { cancelTask, type CancellationInput } from './cleanup.js';
import { channelScope, createPrivateChannel, isChannelConversation, setSubscription, type CreatePrivateChannel } from './channels.js';
import { changeUnitCharter, type CharterCommand } from './charters.js';
import { markRead, openEmployeeDm, sendAgentMessage, type AgentMessageInput } from './chat.js';
import { retireUnit, type RetirementCommand } from './executor-transfer.js';
import { followDepartment } from './department-work.js';
import { queryOrgReviewMetrics, type ReviewPage } from './daily-review.js';
import { employeePrincipal, type EmployeeRow, type OfficeDb, requireOffice } from './database.js';
import { changeKnowledge, submitKnowledge, type KnowledgeCommand, type KnowledgeObservation, type SubmitKnowledge } from './knowledge.js';
import { editOrganization } from './organization.js';
import { getConversation, getTask } from './read-model.js';
import { createTask, updateTask, type NewTask, type TaskCommand, type TaskObservation } from './tasks.js';

export type EmployeeOperation =
  | {kind:'retire_unit';input:RetirementCommand}
  | {kind:'department_followup'; unitId:string; step:'notice'|'cobuild'}
  | {kind:'review_metrics'; input:ReviewPage}
  | { kind: 'create_task'; input: NewTask }
  | { kind: 'create_private_channel'; input: CreatePrivateChannel }
  | { kind: 'create_reminder'; input: CreateReminder }
  | { kind: 'resolve_reminder'; input: ResolveReminder }
  | { kind: 'submit_knowledge'; input: SubmitKnowledge }
  | { kind: 'change_knowledge'; observed: KnowledgeObservation; command: KnowledgeCommand }
  | { kind: 'update_task'; observed: TaskObservation; command: TaskCommand }
  | { kind: 'cancel_task'; observed: TaskObservation; input: CancellationInput }
  | { kind: 'open_dm'; employeeId: string }
  | { kind: 'edit_organization'; target: EntityRef; revision: number; input: { operationKey: string; oldText: string; newText: string } }
  | { kind: 'change_unit_charter'; unitId: string; command: CharterCommand }
  | { kind: 'send_message'; conversationId: string; observed: number; observedFloor?: number; input: AgentMessageInput }
  | { kind: 'mark_read'; conversationId: string; observed: number; observedFloor?: number }
  | { kind: 'set_subscription'; conversationId: string; subscribed: boolean }
  | { kind: 'submit_app_request'; input: SubmitAppRequestInput }
  | { kind: 'reconfirm_app_request'; requestId: string; input: ReconfirmAppRequestInput }
  | { kind: 'decide_app_request'; requestId: string; input: DecideAppRequestInput };

export function employeeOperation(db: OfficeDb, actor: EmployeeRow, operation: EmployeeOperation) {
  const principal = employeePrincipal(actor.employee_id);
  switch (operation.kind) {
    case 'retire_unit': return retireUnit(db,actor,operation.input);
    case 'department_followup': return followDepartment(db,actor,operation.unitId,operation.step);
    case 'review_metrics': return queryOrgReviewMetrics(db,actor,operation.input);
    case 'open_dm':
      return { conversationId: openEmployeeDm(db, actor, operation.employeeId) };
    case 'create_private_channel':
      return createPrivateChannel(db, actor, operation.input);
    case 'create_task':
      return createTask(db, actor, operation.input);
    case 'create_reminder':
      return createReminder(db, actor, operation.input);
    case 'resolve_reminder':
      return resolveReminder(db, actor, operation.input);
    case 'submit_knowledge':
      return submitKnowledge(db, actor, operation.input);
    case 'change_knowledge':
      return changeKnowledge(db, actor, operation.observed, operation.command);
    case 'update_task':
      return updateTask(db, actor, operation.observed, operation.command);
    case 'cancel_task':
      return cancelTask(db, getTask(db, actor.tenant_id, operation.observed.taskId), principal, operation.observed, operation.input, actor);
    case 'edit_organization':
      return editOrganization(db, actor, operation.target, operation.revision, operation.input);
    case 'change_unit_charter':
      return changeUnitCharter(db, actor.tenant_id, operation.unitId, actor, operation.command);
    case 'send_message':
      return sendAgentMessage(db, actor, operation.conversationId, operation.observed, operation.input,operation.observedFloor);
    case 'set_subscription':
      return setSubscription(db,actor.tenant_id,operation.conversationId,principal,operation.subscribed);
    case 'mark_read': {
      const room = isChannelConversation(db,actor.tenant_id,operation.conversationId)
        ? channelScope(db,actor.tenant_id,operation.conversationId,principal) : null;
      const conversation = room ?? getConversation(db, actor.tenant_id, operation.conversationId, principal);
      const previous = db.get<{ last_read_seq: number }>(`SELECT last_read_seq FROM read_states WHERE tenant_id = ?
        AND conversation_id = ? AND principal = ?`, actor.tenant_id, conversation.conversation_id, principal)?.last_read_seq ?? 0;
      if(room) requireOffice(operation.observedFloor===room.readFromSeq,'REVISION_CONFLICT','Inspect the current conversation history.');
      const lastReadSeq = markRead(db, conversation, principal, room ? Math.max(room.readFromSeq-1,operation.observed) : operation.observed);
      if (lastReadSeq !== previous) db.bumpHome(actor.tenant_id, [actor.employee_id]);
      return { lastReadSeq:room ? lastReadSeq-room.readFromSeq+1 : lastReadSeq };
    }
    case 'submit_app_request':
      return submitAppRequest(db, actor.tenant_id, actor.space_id, principal, operation.input);
    case 'reconfirm_app_request':
      return reconfirmAppRequest(db, actor.tenant_id, actor.space_id, principal, operation.requestId, operation.input);
    case 'decide_app_request':
      return decideAppRequest(db, actor.tenant_id, actor.space_id, principal, operation.requestId, operation.input);
    default:
      requireOffice(false, 'INVALID_OPERATION', 'Unknown Office employee operation.');
  }
}
