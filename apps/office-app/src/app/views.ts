import { defineViewType, type ToolResult, type ViewFrame } from '@aotui/sdk';
import type { EntityRef, OfficeRef, ReminderRef } from '../contracts.js';
import type { EmployeeOperation } from '../service/employee-operations.js';
import type { OfficeSnapshot, ResultItem, SearchInput } from '../service/projections.js';
import type { TaskCommand, TaskObservation } from '../service/tasks.js';
import { appRequestViews, requestAppSchema } from './app-request-view.js';
import { arithmeticSchema, calculate } from './arithmetic.js';
import { knowledgeViews } from './knowledge-view.js';
import { executeTextEdit } from './editable-text.js';
import { skillView, type SkillActions, type SkillsPage } from './skill-view.js';
import { cancelSchema, charterDecisionSchema, charterDraftSchema, charterReviewSchema, charterWithdrawSchema,
  createPrivateChannelSchema, createReminderSchema, createTaskSchema, editSchema, entityRef, entityRefs, holdSchema, homeSchemas, messagesSchema, reassignSchema, requirementsSchema,
  resolveReminderSchema, reviewSchema, sendSchema, submitKnowledgeSchema, submitSchema } from './schemas.js';

const retirementSchema={type:'object',properties:{taskId:{type:'string'},reqVersion:{type:'integer'},
  submissionId:{type:'string'},step:{type:'string',enum:['pause','resume','retire']},operation_key:{type:'string'}},
  required:['taskId','reqVersion','submissionId','step','operation_key'],additionalProperties:false} as const;
const followSchema={type:'object',properties:{unit_id:{type:'string'},step:{type:'string',enum:['notice','cobuild']}},
  required:['unit_id','step'],additionalProperties:false} as const;
const metricsSchema = {type:'object',properties:{
  until:{type:'integer'},limit:{type:'integer',minimum:1,maximum:50},
  after:{type:'object',properties:{time:{type:'integer'},id:{type:'string'}},required:['time','id'],additionalProperties:false}},
  additionalProperties:false} as const;

type DetailContext = { target: EntityRef; revision: number; canEdit: boolean; canOpenDm: boolean; charter?: {
  unitId: string; charterVersion: number; canPropose: boolean;
  proposal?: { id: string; revision: number; canRevise: boolean; canReview: boolean; canDecide: boolean; impactToken?: string; proposedName?: string };
} };
type TaskContext = TaskObservation & { commands: readonly TaskCommand['kind'][]; canCancel: boolean };
type ConversationContext = { conversationId: string; roomKind?: 'channel'|'thread'; observedFloor?: number; unavailable?: boolean; observed: number; canSend: boolean; canMark: boolean; canPage: boolean };

interface Actions {
  search(input: SearchInput): Promise<ToolResult>;
  loadSearch(generation: string): Promise<ToolResult>;
  closeSearch(generation: string): Promise<ToolResult>;
  open(target: OfficeRef): Promise<ToolResult>;
  openDm(employeeId: string): Promise<ToolResult>;
  close(target: OfficeRef): Promise<ToolResult>;
  loadMessages(conversationId: string, anchor: EntityRef, direction: 'before' | 'after', count?: number): Promise<ToolResult>;
  execute(input: EmployeeOperation): Promise<ToolResult>;
}

function label(value: string): string {
  return value.replace(/[\n\r]+/g, ' ').replace(/[\\\[\]]/g, '\\$&');
}

function renderItems(items: readonly ResultItem<OfficeRef>[], link: (label: string, position: number) => string,
  sourceLink?: (label: string, position: number) => string, details?: (item: ResultItem<OfficeRef>) => string[]): string[] {
  let source = 0;
  return items.flatMap((item, index) => [
    '- ' + link(label(item.label), index) + (item.summary ? ' · ' + item.summary : ''),
    ...(item.reminder?.note === undefined ? [] : [item.reminder.note.split('\n').map(line => '  > ' + line).join('\n')]),
    ...(item.reminder?.linkedEntity && sourceLink ? ['  ' + sourceLink('Source task', source++)] : []),
    ...(details?.(item) ?? []),
  ]);
}

function renderSection(title: string, group: { items: ResultItem<OfficeRef>[]; total: number },
  link: (label: string, position: number) => string, next: string,
  sourceLink?: (label: string, position: number) => string, details?: (item: ResultItem<OfficeRef>) => string[]): string[] {
  const hidden = group.total - group.items.length;
  return ['### ' + title + ' (' + group.items.length + '/' + group.total + ')',
    ...(group.items.length ? renderItems(group.items, link, sourceLink, details) : ['None.']),
    ...(hidden > 0 ? [hidden + ' more. ' + next] : []), ''];
}

function observeTask(context: TaskContext): TaskObservation {
  return { taskId: context.taskId, revision: context.revision, reqVersion: context.reqVersion, submissionId: context.submissionId };
}

export const READY_DELIVERIES_REF = 'ready_deliveries';

export function officeViews(calendarEnabled: boolean, actions: Actions, knowledgeEnabled = false, channelsEnabled = false,
  skillActions?: SkillActions, requestableAppIds: readonly string[] = [], editableTextEnabled = false) {
  const approvalsEnabled = requestableAppIds.length > 0;
  const schemas = homeSchemas(calendarEnabled, knowledgeEnabled, channelsEnabled, approvalsEnabled);
  const homeId = 'home';
  const Root = defineViewType({
    name: 'Root', id: 'root', staticText: [
      '# Office',
      'Company workspace for messages, two-level task delegation, review, cancellation and formal delivery.',
      '## Workflow',
      '1. Read prepared conversations. Use the `messages` reference for the exact original message.',
      '2. Browse `home` or `search` for other work. Open an item with `open_detail` and its complete EntityRef.',
      '3. Create work with `create_task`. Select the original Owner message for `origin_message`, or use `internal_only` for work initiated within the company. Put approved source facts in the brief.',
      '4. Submit or review from the task detail. Use the original Owner conversation and its `ready_deliveries` reference for a completed formal delivery.',
      '5. Check the receipt and refreshed page after a write. Use `search` with the original operation key to verify an uncertain result.',
      '## Views and tools',
      '- Home (`home`) offers `search`, `open_detail`, `create_task` and `calculate`.',
      '- Search results offer `load_more`. Conversation pages (`dm_*`) offer `send_message`, `mark_read` and `load_more`.',
      '- Task detail (`task_*`) offers submission, review, requirements, reassignment, hold and cancellation tools according to the current task.',
      '- Organization details show employee, unit and position records. Use the available edit, messaging or charter actions.',
      ...(channelsEnabled ? ['- Use `create_private_channel` in Home and `set_subscription` in eligible conversation pages.'] : []),
      ...(calendarEnabled ? ['- Create and resolve reminders in Home.'] : []),
      ...(knowledgeEnabled ? ['- Submit knowledge in Home and open the Knowledge detail to read or review it.'] : []),
      ...(skillActions ? ['- Open Skills with `browse_skills` in Home.'] : []),
      ...(approvalsEnabled ? ['- Use `request_app` in Home and open the request detail to review it.'] : []),
      'Close finished details through the Desktop page controls.',
    ].join('\n\n'),
  });
  const Home = defineViewType<{ retireUnit:boolean; followDepartment:boolean; canReviewMetrics:boolean; canCreateTask: boolean; channelCandidates?: Record<string, string>; canSubmitKnowledge?: boolean;
    reminders?: Record<string, number>; requestableApps: readonly string[] }>()<'single', {
    search: typeof schemas.search;
    calculate: typeof arithmeticSchema;
    open_detail: typeof schemas.detail;
    retire_unit:typeof retirementSchema;
    department_followup: typeof followSchema;
    review_metrics: typeof metricsSchema;
    create_task: typeof createTaskSchema;
    browse_skills?: { readonly type: 'object'; readonly properties: {}; readonly additionalProperties: false };
    create_private_channel?: typeof createPrivateChannelSchema;
    create_reminder?: typeof createReminderSchema;
    resolve_reminder?: typeof resolveReminderSchema;
    submit_knowledge?: typeof submitKnowledgeSchema;
    request_app?: ReturnType<typeof requestAppSchema>;
  }>({
    name: 'Home', id: homeId, multiplicity: 'single',
    tools: {
      retire_unit:{
        description:'Chief only. Use a reviewed retirement decision. Pause new intake, resolve obligations, then retire atomically or resume.',
        enabled:({context})=>context.retireUnit,inputSchema:retirementSchema,
        execute:({input:{operation_key,...rest}})=>actions.execute({kind:'retire_unit',input:{...rest,operationKey:operation_key}}),
      },
      department_followup:{
        description:'Chief: complete each missing step after publication. Notify Owner and assign internal calibration to the current head.',
        enabled:({context})=>context.followDepartment, inputSchema:followSchema,
        execute:({input})=>actions.execute({kind:'department_followup',unitId:input.unit_id,step:input.step}),
      },
      review_metrics: {
        description:'Inspect authorized 7/28-day and weekly delegations. Start with {} and use next for each further page. Does not acknowledge a daily review.',
        enabled:({context})=>context.canReviewMetrics, inputSchema:metricsSchema,
        execute:({input})=>actions.execute({kind:'review_metrics',input}),
      },
      calculate: {
        description: 'Calculate exact decimal sums, differences, and products from the numbers you provide.',
        inputSchema: arithmeticSchema,
        execute: ({ input }) => calculate(input),
      },
      search: {
        description: 'Find authorized employees, departments, positions, tasks, conversations, or messages. To find a position brief, search for the position name with entity_types=[position].' +
          (channelsEnabled ? ' Search channel to find private channels you can open.' : '') +
          (calendarEnabled ? ' Search reminder to find your own calendar entries.' : '') +
          (knowledgeEnabled ? ' Search knowledge to find current authorized departmental materials.' : '') +
          (approvalsEnabled ? ' Search app_request for personal application records you can read.' : '') +
          ' Use the actionable or unread scopes for more items, or an operation key by itself to check your earlier write.',
        inputSchema: schemas.search,
        execute: ({ input }) => actions.search({
          ...(input.query === undefined ? {} : { query: input.query }),
          ...(input.entity_types === undefined ? {} : { entityTypes: input.entity_types }),
          ...(input.scope === undefined ? {} : { scope: input.scope }),
          ...(input.within === undefined ? {} : { within: input.within }),
          ...(input.operation_key === undefined ? {} : { operationKey: input.operation_key }),
        }),
      },
      open_detail: {
        description: 'Open an Office task, conversation, employee, department, or position using its complete EntityRef. A message opens its original conversation around that message.' + (knowledgeEnabled ? ' Open a Knowledge link to review or read it.' : ''),
        inputSchema: schemas.detail, execute: ({ input }) => actions.open(input.target),
      },
      ...(skillActions && { browse_skills: {
        description: 'List Skills available to your current position or trusted project.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false } as const,
        execute: () => skillActions.browse(),
      } }),
      ...(channelsEnabled ? {
        create_private_channel: {
          description: 'Create an empty private channel for yourself and two to eight department supervisors. ' +
            'Select complete employee refs from the current Home or SearchResults. This does not move work, import messages, or wake anyone.',
          enabled: ({ context }) => context.channelCandidates !== undefined,
          inputSchema: createPrivateChannelSchema,
          execute: ({ input, context }) => {
            const members = input.members as readonly EntityRef[];
            return actions.execute({ kind: 'create_private_channel', input: {
              title: input.title, members, operationKey: input.operation_key,
              observed: Object.fromEntries(members.flatMap(({ id }) =>
                context.channelCandidates && Object.hasOwn(context.channelCandidates, id) ? [[id, context.channelCandidates[id]!]] : [])),
            } });
          },
        },
      } : {}),
      ...(calendarEnabled ? {
        create_reminder: {
          description: 'Arrange one future reminder for yourself. A task link does not grant access or change the task. Use a new operation key.',
          inputSchema: createReminderSchema,
          execute: ({ input }) => actions.execute({ kind: 'create_reminder', input: {
            triggerAt: input.trigger_at, note: input.note, operationKey: input.operation_key,
            ...(input.linked_entity === undefined ? {} : { linkedEntity: input.linked_entity }),
          } }),
        },
        resolve_reminder: {
          description: 'Cancel a scheduled reminder or acknowledge a due reminder. For a daily review, include the report or select no recommendations. Any related task retains its existing status.',
          inputSchema: resolveReminderSchema,
          execute: ({ input, context }) => {
            const target = input.target as ReminderRef;
            const observedRevision = context.reminders && Object.hasOwn(context.reminders, target.id) && context.reminders[target.id];
            if (!observedRevision) return { success: false as const, error: { code: 'NOT_FOUND', message: 'Choose a reminder from the current Home or SearchResults.' } };
            return actions.execute({ kind: 'resolve_reminder', input: {
              reminderId: target.id, decision: input.decision, operationKey: input.operation_key, observedRevision,
              ...(input.daily_review === undefined ? {} : { dailyReview: input.daily_review }),
            } });
          },
        },
      } : {}),
      ...(knowledgeEnabled ? {
        submit_knowledge: {
          description: 'Save personal knowledge or submit organization knowledge to a specific unit. Include only material authorized for that scope.',
          inputSchema: submitKnowledgeSchema,
          enabled: ({ context }) => context.canSubmitKnowledge === true,
          execute: ({ input }) => actions.execute({ kind: 'submit_knowledge', input: {
            title: input.title, body: input.body, operationKey: input.operation_key,
            ...(input.scope === undefined ? {} : { scope: input.scope }),
            ...(input.unit === undefined ? {} : { unit: input.unit }),
            ...(input.source_tasks === undefined ? {} : { sourceTasks: input.source_tasks }),
          } }),
        },
      } : {}),
      ...(approvalsEnabled && { request_app: {
        description: 'Request a personal application for your current work. Explain the work that needs the application.',
        inputSchema: requestAppSchema(requestableAppIds),
        enabled: ({ context }) => context.requestableApps.length > 0,
        execute: ({ input }) => actions.execute({ kind: 'submit_app_request',
          input: { appId: input.app_id, reason: input.reason, operationKey: input.operation_key } }),
      } }),
      create_task: {
        description: 'Create work with a self-contained brief containing the approved source identifiers and values needed for verification. ' +
          'Chief: for major, multi-stage or explicitly requested reviews, create a personal plan=true and submit goals before execution. ' +
          'Bind each execution root to approval {taskId,submissionId,goal} and scope {objects,start,endExclusive,timezone}. Resubmit changed goals with predecessor and affected_goals. ' +
          'Use origin_message for an Owner request or internal_only for company work. ' +
          'For a personal commitment, select your own employee reference and the original Owner request. For a child, select parent_task and an eligible assignee.',
        enabled: ({ context }) => context.canCreateTask, inputSchema: createTaskSchema,
        execute: ({ input }) => actions.execute({ kind: 'create_task', input: {
          title: input.title, brief: input.brief, assignee: input.assignee, operationKey: input.operation_key,
          ...(input.plan && {reviewKind:'plan' as const}), ...(input.predecessor && {predecessor:input.predecessor}),
          ...(input.affected_goals && {affectedGoals:[...input.affected_goals]}),
          ...(input.approval && {approval:input.approval}), ...(input.scope && {scope:input.scope}),
          ...(input.parent_task === undefined ? {} : { parentTask: input.parent_task }),
          ...(input.origin_message === undefined ? {} : { originMessage: input.origin_message }),
          ...(input.assigned_unit && {assignedUnit:input.assigned_unit}),
          ...(input.internal_only === undefined ? {} : { internalOnly: input.internal_only }),
          ...(input.due_at === undefined ? {} : { dueAt: input.due_at }),
        } }),
      },
    },
  });
  const Search = defineViewType<{ generation: string; hasMore: boolean }>()({
    name: 'SearchResults', id: 'search', multiplicity: 'single',
    onClose: { execute: ({ context }) => actions.closeSearch(context.generation) },
    tools: {
      load_more: {
        description: 'Append the next results to this search and keep the selected items available.',
        enabled: ({ context }) => context.hasMore, execute: ({ context }) => actions.loadSearch(context.generation),
      },
    },
  });
  const Organization = defineViewType<DetailContext>()({
    name: 'OrganizationDetail', idPrefix: 'org', multiplicity: 'multiple',
    editableTexts: {
      overview: { onEditText: ({ input, context }) => executeTextEdit(
        context.target.entity_type, context.target.id, context.revision, input.newText, operationKey => actions.execute({
          kind: 'edit_organization', target: context.target, revision: context.revision,
          input: { oldText: input.previousText, newText: input.newText, operationKey },
        })) },
      charter: { onEditText: ({ input, context }) => {
        const charter = context.charter!;
        return executeTextEdit('charter', charter.unitId, charter.charterVersion, input.newText, operationKey =>
          actions.execute({ kind: 'change_unit_charter', unitId: charter.unitId, command: {
            kind: 'propose', expectedCharterVersion: charter.charterVersion, body: input.newText, operationKey,
          } }));
      } },
      charterDraft: { onEditText: ({ input, context }) => {
        const charter = context.charter!;
        const draft = charter.proposal!;
        return executeTextEdit('charter-draft', draft.id, draft.revision, input.newText, operationKey =>
          actions.execute({ kind: 'change_unit_charter', unitId: charter.unitId, command: {
            kind: 'revise', proposalId: draft.id, expectedRevision: draft.revision, body: input.newText,
            ...(draft.proposedName ? { proposedName: draft.proposedName } : {}), operationKey,
          } }));
      } },
    },
    onClose: { execute: ({ context }) => actions.close(context.target) },
    tools: {
      open_dm: {
        description: 'Open your direct conversation with this employee.',
        enabled: ({ context }) => context.canOpenDm, execute: ({ context }) => actions.openDm(context.target.id),
      },
      edit: {
        description: 'Replace one exact occurrence in this employee profile, department overview, or position brief. For an empty profile or overview use an empty old_text.',
        enabled: ({ context }) => !editableTextEnabled && context.canEdit, inputSchema: editSchema,
        execute: ({ input, context }) => actions.execute({ kind: 'edit_organization', target: context.target, revision: context.revision,
          input: { oldText: input.old_text, newText: input.new_text, operationKey: input.operation_key } }),
      },
      propose_charter: {
        description: 'Submit a charter draft with a proposed department name when requesting a rename. For changes to the charter text alone, use the editable block when offered.',
        enabled: ({ context }) => Boolean(context.charter?.canPropose || context.charter?.proposal?.canRevise), inputSchema: charterDraftSchema,
        execute: ({ input, context }) => {
          const charter = context.charter!;
          const draft = { operationKey: input.operation_key, body: input.body, ...(input.proposed_name && { proposedName: input.proposed_name }) };
          const proposal = charter.proposal;
          return actions.execute({ kind: 'change_unit_charter', unitId: charter.unitId, command: proposal ?
            { kind: 'revise', proposalId: proposal.id, expectedRevision: proposal.revision, ...draft } :
            { kind: 'propose', expectedCharterVersion: charter.charterVersion, ...draft } });
        },
      },
      review_charter: {
        description: 'Review the exact draft on this page. Explain objections or give the changes needed.',
        enabled: ({ context }) => Boolean(context.charter?.proposal?.canReview), inputSchema: charterReviewSchema,
        execute: ({ input, context }) => {
          const { unitId, proposal } = context.charter!;
          return actions.execute({ kind: 'change_unit_charter', unitId, command: { kind: 'review',
            proposalId: proposal!.id, expectedRevision: proposal!.revision, verdict: input.verdict, comment: input.comment,
            operationKey: input.operation_key } });
        },
      },
      decide_charter: {
        description: 'Decide on the reviewed draft after inspecting the current positions and open work. Explain a rejection or an approval over objections.',
        enabled: ({ context }) => Boolean(context.charter?.proposal?.canDecide), inputSchema: charterDecisionSchema,
        execute: ({ input, context }) => {
          const { unitId, proposal } = context.charter!;
          return actions.execute({ kind: 'change_unit_charter', unitId, command: { kind: 'decide', proposalId: proposal!.id,
            expectedRevision: proposal!.revision, expectedImpact: proposal!.impactToken!, decision: input.decision,
            reason: input.reason, operationKey: input.operation_key } });
        },
      },
      withdraw_charter: {
        description: 'Withdraw your current proposal and keep its previous drafts and reviews in the record.',
        enabled: ({ context }) => Boolean(context.charter?.proposal?.canRevise), inputSchema: charterWithdrawSchema,
        execute: ({ input, context }) => {
          const { unitId, proposal } = context.charter!;
          return actions.execute({ kind: 'change_unit_charter', unitId, command: { kind: 'withdraw', proposalId: proposal!.id,
            expectedRevision: proposal!.revision, operationKey: input.operation_key } });
        },
      },
    },
  });
  const Task = defineViewType<TaskContext>()({
    name: 'TaskDetail', idPrefix: 'task', multiplicity: 'multiple',
    onClose: { execute: ({ context }) => actions.close({ entity_type: 'task', id: context.taskId }) },
    tools: {
      submit_work: {
        description: 'Send the completed result to the reviewer for this task. Office uses the requirement version shown on the selected page.',
        enabled: ({ context }) => context.commands.includes('submit_work'), inputSchema: submitSchema,
        execute: ({ input, context }) => actions.execute({ kind: 'update_task', observed: observeTask(context), command: {
          kind: 'submit_work', ...(input.governance!==undefined && {governance:input.governance}), ...(input.goals && {goals:input.goals}), result: input.result, operationKey: input.operation_key,
          ...(input.links === undefined ? {} : { links: input.links }),
        } }),
      },
      review_work: {
        description: 'Decide whether the current submission satisfies authorized requirements. If the brief itself expands scope or assumes facts or rules without a source, use update_requirements first when available. ' +
          'Return a draft with factual errors or unsupported obligations, identifying the exact defect and evidence. Keep relevant optional suggestions. ' +
          'Accept a qualifying first draft when child tasks are settled. For a governance proposal, approve_action must name the exact operation.',
        enabled: ({ context }) => context.commands.includes('review_work'), inputSchema: reviewSchema,
        execute: ({ input, context }) => actions.execute({ kind: 'update_task', observed: observeTask(context), command: {
          kind: 'review_work', ...(input.approve_action && {approveAction:input.approve_action}), decision: input.decision, operationKey: input.operation_key,
          ...(input.feedback === undefined ? {} : { feedback: input.feedback }),
        } }),
      },
      update_requirements: {
        description: 'Replace current requirements to reflect an authorized change or correct the brief when it adds unsupported work, facts, or rules. ' +
          'Explain the correction and notify the assignee. Previous versions and submissions remain in the task history.',
        enabled: ({ context }) => context.commands.includes('update_requirements'), inputSchema: requirementsSchema,
        execute: ({ input, context }) => actions.execute({ kind: 'update_task', observed: observeTask(context), command: {
          kind: 'update_requirements', ...(input.scope && {scope:input.scope}), ...(input.approval && {approval:input.approval}), brief: input.brief, reason: input.reason, operationKey: input.operation_key,
          ...(input.links === undefined ? {} : { links: input.links }),
        } }),
      },
      reassign: {
        description: 'Give this task to a different eligible employee. Keep its requirements and previously submitted history.',
        enabled: ({ context }) => context.commands.includes('reassign'), inputSchema: reassignSchema,
        execute: ({ input, context }) => actions.execute({ kind: 'update_task', observed: observeTask(context), command: {
          kind: 'reassign', assignee: input.assignee, ...(input.assigned_unit && {assignedUnit:input.assigned_unit}), reason: input.reason, operationKey: input.operation_key,
        } }),
      },
      set_hold: {
        description: 'Pause or resume this task’s Office submission, review, and new delegation while people coordinate. ' +
          'This does not pause other tasks or existing children, change permissions, or undo external effects.',
        enabled: ({ context }) => context.commands.includes('set_hold'), inputSchema: holdSchema,
        execute: ({ input, context }) => actions.execute({ kind: 'update_task', observed: observeTask(context), command: {
          kind: 'set_hold', held: input.held, operationKey: input.operation_key,
        } }),
      },
      cancel_task: {
        description: 'Request cancellation or record your current cleanup report or confirmation. Report unknown effects when evidence is missing. Confirmation needs independent verified evidence.',
        enabled: ({ context }) => context.canCancel, inputSchema: cancelSchema,
        execute: ({ input, context }) => actions.execute({ kind: 'cancel_task', observed: observeTask(context), input: {
          reason: input.reason, externalEffects: input.external_effects, operationKey: input.operation_key,
          ...(input.partial_result === undefined ? {} : { partialResult: input.partial_result }),
          ...(input.links === undefined ? {} : { links: input.links }),
        } }),
      },
    },
  });
  const Conversation = defineViewType<ConversationContext>()({
    name: 'Conversation', idPrefix: 'dm', multiplicity: 'multiple',
    onClose: { execute: ({ context }) => actions.close({ entity_type: context.roomKind??'dm', id: context.conversationId }) },
    tools: {
      send_message: {
        description: channelsEnabled ? 'Send to this conversation. In a channel or thread, mention at least one other authorized member. Set request_attention=true with exactly one recipient when that person should act now. Formal delivery uses the original Owner DM.' :
          'Send a message in this conversation. Request attention when the recipient should act. In the original Owner DM, select an eligible root task for a formal delivery.',
        enabled: ({ context }) => context.canSend, inputSchema: sendSchema,
        execute: ({ input, context }) => actions.execute({ kind: 'send_message', conversationId: context.conversationId,
          observed: context.observed, ...(context.observedFloor===undefined?{}:{observedFloor:context.observedFloor}), input: {
            content: input.content, requestAttention: input.request_attention, operationKey: input.operation_key,
            ...(input.mentions === undefined ? {} : { mentions: input.mentions }),
            ...(input.links === undefined ? {} : { links: input.links }),
            ...(input.delivery_for === undefined ? {} : { deliveryFor: input.delivery_for }),
          } }),
      },
      ...(channelsEnabled ? {set_subscription: {
        description:'Choose whether to subscribe to this private channel or thread. Subscribing does not give access or send a notice.',
        enabled: ({context}: {context:ConversationContext})=>context.roomKind==='thread' && !context.unavailable,
        inputSchema:{type:'object',properties:{subscribed:{type:'boolean'}},required:['subscribed'],additionalProperties:false} as const,
        execute: ({input,context}: {input:{subscribed:boolean};context:ConversationContext})=>
          actions.execute({kind:'set_subscription',conversationId:context.conversationId,subscribed:input.subscribed}),
      }} : {}),
      mark_read: {
        description: 'Mark the observed, contiguous messages as read. Send any reply due to a new Owner message first. Older unread gaps remain open.',
        enabled: ({ context }) => context.canMark,
        execute: ({ context }) => actions.execute({ kind: 'mark_read', conversationId: context.conversationId, observed: context.observed,
          ...(context.observedFloor===undefined?{}:{observedFloor:context.observedFloor}) }),
      },
      load_more: {
        description: 'Expand authorized messages before or after the selected anchor in this conversation.',
        enabled: ({ context }) => context.canPage, inputSchema: messagesSchema,
        execute: ({ input, context }) => actions.loadMessages(context.conversationId, input.anchor, input.direction, input.count),
      },
    },
  });

  const Knowledge = knowledgeEnabled ? knowledgeViews({
    close: id => actions.close({ entity_type: 'knowledge', id }),
    write: (observed, command) => actions.execute({ kind: 'change_knowledge', observed, command }),
  }, editableTextEnabled) : undefined;

  const Skills = skillActions ? skillView(skillActions) : undefined;
  const AppRequest = approvalsEnabled ? appRequestViews({
    close: id => actions.close({ entity_type: 'app_request', id }),
    execute: actions.execute,
  }) : undefined;
  function render(snapshot: OfficeSnapshot, skillPage?: SkillsPage): ViewFrame[] {
    const home = snapshot.home;
    const frames: ViewFrame[] = [Root.frame(), Home.frame(({ ref }) => {
      const conversations = ref('conversations', home.conversations.items.map(item => item.ref), { schema: entityRefs });
      const tasks = ref('tasks', home.tasks.items.map(item => item.ref), { schema: entityRefs });
      const delegated = ref('delegated', home.delegated.items.map(item => item.ref), { schema: entityRefs });
      const directory = ref('people', home.directory.items.map(item => item.ref), { schema: entityRefs });
      const self = home.selfForPersonalTask && ref('self', home.selfForPersonalTask, { schema: entityRef });
      const reminders = home.reminders && ref('reminders', home.reminders.items.map(item => item.ref), { schema: schemas.refs });
      const knowledge = home.knowledge && ref('knowledge', home.knowledge.items.map(item => item.ref), { schema: schemas.refs });
      const mentions = home.privateMentions && ref('private_mentions',home.privateMentions.items.map(item=>item.ref),{schema:entityRefs});
      const following = home.following && ref('followed_threads', home.following.items.map(item => item.ref), { schema: schemas.refs });
      const charters = home.charters && ref('charters', home.charters.items.map(item => item.ref), { schema: entityRefs });
      const approvals = home.approvals && ref('approvals', home.approvals.items.map(item => item.ref), { schema: schemas.refs });
      const taskReminders = home.tasks.items.flatMap(item => item.dueReminders ?? []);
      const reminderRefs = taskReminders.length > 0 ? ref('task_reminders',
        taskReminders.map(item => ({ entity_type: 'reminder' as const, id: item.reminderId })), { schema: schemas.refs }) : undefined;
      let reminderIndex = 0;
      const reminderSources = home.reminders && ref('reminder_sources',
        home.reminders.items.flatMap(item => item.reminder?.linkedEntity ? [item.reminder.linkedEntity] : []), { schema: entityRefs });
      const reviewSamples = home.reminders?.items.flatMap(item => item.reminder?.reviewSamples ?? []) ?? [];
      const sampleTasks = reviewSamples.length > 0 ? ref('review_samples',
        reviewSamples.map(item => ({ entity_type: 'task' as const, id: item.id })), { schema: entityRefs }) : undefined;
      let sampleIndex = 0;
      const reminderRevisions = home.reminders && Object.fromEntries(
        [...home.reminders.items.flatMap(item => item.reminder ? [[item.ref.id, item.reminder.revision]] : []),
          ...taskReminders.map(item => [item.reminderId, item.revision]),
          ...(snapshot.search?.items ?? []).flatMap(item =>
            item.reminder?.note !== undefined ? [[item.ref.id, item.reminder.revision]] : [])]);
      return { context: { retireUnit:home.canRetireUnit, followDepartment:home.departmentWork.length>0, canReviewMetrics:home.canReviewMetrics, canCreateTask: home.canCreateTask, requestableApps: home.requestableApps,
        ...(home.knowledge ? { canSubmitKnowledge: true } : {}),
        ...(reminderRevisions ? { reminders: reminderRevisions } : {}),
        ...(snapshot.channelCandidates && { channelCandidates: snapshot.channelCandidates }) }, body: [
        '# Office · ' + label(home.actorName), '', '## Needs my attention',
        ...home.departmentWork.slice(0,8).map(item=>'Published department, complete missing steps: '+JSON.stringify(item)),
        ...home.outstandingGoals.slice(0,8).map(g => 'Approved goal: ' + JSON.stringify(g)),
        ...(mentions && home.privateMentions ? renderSection('Private mentions requiring attention', home.privateMentions,
          mentions.link, 'Use search with scope=actionable and entity_types=[message].') : []),
        ...renderSection('Conversations requiring attention', home.conversations, conversations.link,
          'Use search with scope=actionable and entity_types=[dm].'),
        ...renderSection('Tasks requiring action', home.tasks, tasks.link,
          home.reminders ? 'Use search with scope=actionable and entity_types=[task, reminder].' :
            'Use search with scope=actionable and entity_types=[task].', undefined,
          reminderRefs && (item => (item.dueReminders ?? []).map(reminder =>
            '  ' + reminderRefs.link('Due reminder', reminderIndex++) + ' · ' + reminder.note?.replaceAll('\n', ' ')))),
        ...(home.tasks.signals ? ['My task signals: ' + home.tasks.signals, ''] : []),
        ...(home.reminders && reminders ? renderSection('My due reminders', home.reminders, reminders.link,
          'Use search with scope=actionable and entity_types=[reminder].', reminderSources?.link,
          sampleTasks && (item => (item.reminder?.reviewSamples ?? []).map(sample => '  ' + sampleTasks.link(label(sample.title), sampleIndex++)))) : []),
        ...(home.knowledge && knowledge ? renderSection('Knowledge requiring review or revision', home.knowledge, knowledge.link,
          'Use search with scope=actionable and entity_types=[knowledge].') : []),
        ...(home.charters && charters ? renderSection('Charters requiring a review or decision', home.charters, charters.link,
          'Use search with entity_types=[org_unit] to open the relevant unit.') : []),
        ...(home.approvals && approvals ? renderSection('Personal applications requiring attention', home.approvals, approvals.link,
          'Use search with scope=actionable and entity_types=[app_request].') : []),
        '## I am following',
        ...renderSection('My delegated work', home.delegated, delegated.link, 'Use search with scope=mine and entity_types=[task].'),
        ...(following && home.following ? renderSection('Followed threads with unread replies', home.following, following.link,
          'Use search to find other authorized discussions.') : []),
        '## Directory',
        ...renderSection('People', home.directory, directory.link, 'Use search with entity_types=[employee, org_unit].'),
        ...(self ? [self.link('My employee reference for personal commitments')] : []),
        ...(home.requestableApps.length > 0 ? ['Personal applications you can request: ' + home.requestableApps.map(label).join(', ')] : []),
      ].join('\n') };
    })];
    if (snapshot.search) {
      const result = snapshot.search;
      frames.push(Search.frame(({ ref }) => {
        const refSchema = schemas.refs;
        const results = ref('results', result.items.map(item => item.ref), { schema: refSchema });
        const reminderSources = calendarEnabled ? ref('reminder_sources',
          result.items.flatMap(item => item.reminder?.linkedEntity ? [item.reminder.linkedEntity] : []), { schema: entityRefs }) : undefined;
        const hasMore = result.items.length < result.total;
        const body = result.receipt ? ['# Operation receipt', result.receipt.state,
          ...(result.receipt.state === 'not_recorded' ? ['The service has no committed receipt for this key. Check the current state before retrying.'] : []),
          ...(result.receipt.state === 'committed' && 'target' in result.receipt && result.receipt.target ?
            [ref('target', [result.receipt.target], { schema: refSchema }).link('Open verified target', 0)] : []),
        ] : ['# Search results (' + result.items.length + '/' + result.total + ')',
          ...(result.items.length ? renderItems(result.items, results.link, reminderSources?.link) : ['No matches.']),
          ...(hasMore ? ['More results are available through load_more.'] : [])];
        return { key: result.generation, context: { generation: result.generation, hasMore }, body: body.join('\n') };
      }));
    }
    for (const detail of snapshot.details) {
      if (detail.kind === 'organization') {
        const { view, target, charter } = detail;
        const draft = charter?.proposal;
        const charterContext = charter && { unitId: charter.unitId, charterVersion: charter.charterVersion, canPropose: charter.canPropose,
          ...(draft && { proposal: { id: draft.id, revision: draft.revision, canRevise: draft.canRevise,
            canReview: draft.canReview, canDecide: draft.canDecide, ...(draft.proposedName ? { proposedName: draft.proposedName } : {}),
            ...(draft.impact && { impactToken: draft.impact.token }) } }) };
        frames.push(Organization.frame(({ editableText }) => ({ key: target.entity_type + '_' + target.id, name: view.name,
          context: { target:target as EntityRef, revision: view.revision, canEdit: view.canEdit, canOpenDm: view.canOpenDm,
            ...(charterContext && { charter: charterContext }) },
          body: ['# ' + label(view.name), ...(view.roleKindCode ? [view.roleKindCode.replaceAll('_', ' ')] : []),
            editableTextEnabled && view.canEdit ? editableText.overview(view.body, { lineNumbers: true }) : view.body,
            ...(charter ? ['## Approved charter v' + charter.charterVersion,
              ...(editableTextEnabled && charter.canPropose ? ['Editing this text submits a draft for review.', editableText.charter(charter.body, { lineNumbers: true })] : [charter.body])] : []),
            ...(draft ? ['## Charter draft v' + draft.candidateVersion,
              ...(editableTextEnabled && draft.canRevise ? ['Editing this draft sends it for a fresh review.', editableText.charterDraft(draft.body, { lineNumbers: true })] : [draft.body]),
              ...(draft.proposedName ? ['Proposed name · ' + label(draft.proposedName)] : []),
              ...draft.reviews.map(review => 'Draft v' + review.candidate_version + ' · ' + review.verdict.replaceAll('_', ' ') +
                (review.comment ? '\n\n' + review.comment : '')),
              ...(draft.impact ? [draft.impact.positions + ' active positions · ' + draft.impact.openTasks + ' open tasks',
                ...(draft.impact.handoffPending ? ['The unit has a pending handoff.'] : [])] : []),
            ] : [])],
        })));
      } else if (detail.kind === 'task') {
        const { view, target, observation, commands, canDeliver, canSubmitParent, canDelegateChild, cleanupAction, cancellation } = detail;
        frames.push(Task.frame(({ ref }) => {
          const task = view.task;
          const parent = view.parentSummary;
          const parentItem: ResultItem | null = parent ? {
            ref: { entity_type: 'task', id: parent.taskId }, label: 'Parent · ' + parent.title,
          } : null;
          const parentInHeader = task.status === 'accepted' ? parentItem : null;
          const currentSubmission = view.submissions[0];
          const { total, accepted, cancelledSettled, cancelledPendingCleanup } = task.childCounts;
          const unsettled = total - accepted - cancelledSettled;
          const cleaning = task.status === 'cancelled' ? unsettled : cancelledPendingCleanup;
          const related: ResultItem[] = [
            ...(parentItem ? [parentItem] : []),
            ...view.children.map(child => ({ ref: { entity_type: 'task' as const, id: child.taskId },
              label: child.title, summary: child.cancellationCleanupStatus === 'settled' ? 'cancelled · settled' :
                child.cancellationCleanupStatus === 'cleanup_pending' || (task.status === 'cancelled' && child.status !== 'accepted')
                  ? 'cleanup unresolved' : child.status.replaceAll('_', ' ') + (child.held ? ' · on hold' : '') })),
            ...(task.originMessageRef ? [{ ref: { entity_type: 'message' as const, id: task.originMessageRef.messageId }, label: 'Original Owner message' }] : []),
          ];
          const evidence = [...view.requirements.flatMap(requirement => requirement.links),
            ...view.submissions.flatMap(submission => submission.evidenceLinks)];
          const people: EntityRef[] = [{ entity_type: 'employee', id: task.assignee.employeeId }];
          if (task.reviewer.employeeId !== null) people.push({ entity_type: 'employee', id: task.reviewer.employeeId });
          const links = ref('related', [...people, ...related.map(item => item.ref), ...evidence], { schema: entityRefs });
          const deliveryTask = canDeliver ? ref('delivery_task', target, { schema: entityRef }) : undefined;
          const parentTaskRef = canDelegateChild ? ref('parent_task', target, { schema: entityRef }) : undefined;
          const header = ['# ' + label(task.title), '',
            '- **Status:** ' + task.status.replaceAll('_', ' '),
            ...(detail.showChildProgress ? ['- **Child tasks:** ' + total + ' total · ' + accepted + ' accepted' +
              (cancelledSettled ? ' · ' + cancelledSettled + ' cancelled and settled' : '') +
              (cleaning ? ' · ' + cleaning + ' awaiting cleanup' : '') +
              (unsettled > cleaning ? ' · ' + (unsettled - cleaning) + ' still open' : '')] : []),
            ...(task.held ? ['- **On hold:** Coordinate through an authorized conversation. Existing separate tasks can continue.'] : []),
            '- **Assignee:** ' + links.link(label(task.assignee.displayName), 0),
            '- **Reviewer:** ' + (people.length === 2 ? links.link(label(task.reviewer.displayName), 1) : label(task.reviewer.displayName)),
            '- **Task revision:** ' + task.revision + ' · **Requirements:** v' + task.currentReqVersion,
            ...(currentSubmission ? ['- **Current submission:** v' + currentSubmission.subVersion +
              ' · requirements v' + currentSubmission.reqVersion] : []),
            ...(task.dueAt ? ['- **Due:** ' + task.dueAt] : []),
            ...(task.originMessageRef && task.deliveryStage ? ['- **Formal delivery:** ' + task.deliveryStage.replaceAll('_', ' ')] : []),
            ...(parentInHeader ? ['- ' + links.link(label(parentInHeader.label), people.length) +
              (canSubmitParent ? ' · Your own result is still required. Open it with `open_detail` and use `submit_work` there.' : '')] : []),
          ];
          if (commands.includes('review_work') && currentSubmission) {
            const source = detail.originalRequest !== undefined ? 'the Original Owner request'
              : detail.parentRequirements !== undefined ? 'the parent requirements' : undefined;
            header.push('- **Next:** Review submission v' + currentSubmission.subVersion + ' against ' +
              (source ?? 'the current requirements') + ' and the approved evidence.');
            if (source && commands.includes('update_requirements')) {
              header.push('- Use `update_requirements` first for unsupported duties, facts, or rules in the brief. Consider any later authorized changes.');
            }
            header.push('- Verify factual claims. For binding rules, check who issued them, what version is in effect, and whether it applies to this work. ' +
              'Keep relevant optional suggestions. Use `review_work` to return specific defects or accept a qualifying draft' +
              (unsettled > 0 ? ' once the remaining ' + unsettled + ' child task' + (unsettled === 1 ? ' is' : 's are') + ' settled.' : '.'));
          } else if (deliveryTask) {
            const deliverySource = task.status === 'cancelled' ? 'the confirmed cancellation record' : 'the accepted result';
            header.push('- **Next:** Verify the outgoing facts, decisions, and commitments against ' + deliverySource + '. ' +
              'Use `Home.open_detail` with the Original Owner message below. In the opened conversation, ' +
              'use its matching task address under Ready for formal delivery as `delivery_for` in `send_message`.',
              '- **Task reference:** ' + deliveryTask.link('this root task'));
          } else if (commands.includes('submit_work')) {
            if (parentTaskRef && unsettled > 0) {
              header.push('- **Next:** Check ' + unsettled + ' unsettled child task' + (unsettled === 1 ? '' : 's') +
                ' below first, delegate further child tasks via `Home.create_task` using ' +
                parentTaskRef.link('this root task') + ' as `parent_task` (with `"assignee"` and `"parent_task"` in `refSlots`), or submit consolidated work against requirements v' +
                task.currentReqVersion + ' with `submit_work` once all children finish.');
            } else if (parentTaskRef) {
              header.push('- **Next:** Split independent child tasks via `Home.create_task` using ' +
                parentTaskRef.link('this root task') + ' as `parent_task` (with `"assignee"` and `"parent_task"` in `refSlots`), or execute and submit directly against requirements v' +
                task.currentReqVersion + ' with `submit_work`.');
            } else if (unsettled > 0) {
              header.push('- **Next:** Check ' + unsettled + ' unsettled child task' + (unsettled === 1 ? '' : 's') +
                ' before submitting work against requirements v' + task.currentReqVersion + ' with `submit_work`.');
            } else {
              header.push('- **Next:** Submit work against requirements v' + task.currentReqVersion + ' with `submit_work`.');
            }
          }
          let evidenceIndex = people.length + related.length;
          const evidenceLinks = (items: readonly EntityRef[]) => items.map((_target, index) =>
            '- ' + links.link('Evidence ' + (index + 1), evidenceIndex++)).join('\n');
          const relatedOffset = parentInHeader ? 1 : 0;
          const remainingRelated = related.slice(relatedOffset);
          const lines = [header.join('\n'),
            ...(remainingRelated.length ? ['## Related records',
              renderItems(remainingRelated, (name, index) => links.link(name, index + people.length + relatedOffset)).join('\n')] : []),
            ...(task.childCounts.total > view.children.length ? [task.childCounts.total + ' child tasks. Search tasks for further details.'] : []),
            ...view.reviewsAndChanges.flatMap(change => {
              if (change.kind === 'accept' || change.kind === 'revise') {
                const decision = change.kind === 'accept' ? 'Accepted' : 'Revision requested';
                const details = [decision, 'task revision ' + change.taskRevision,
                  ...(change.subVersion === null ? [] : ['submission v' + change.subVersion]), label(change.actor.displayName)];
                return ['## Review decision', details.join(' · '), ...(change.feedbackOrReason ? [change.feedbackOrReason] : [])];
              }
              return change.feedbackOrReason ? ['## Latest change', change.feedbackOrReason] : [];
            }),
            ...(cancellation ? ['## Cancellation and cleanup',
              ...(cancellation.reason ? [cancellation.reason] : []),
              cancellation.ownCleanupConfirmed ? 'Own cleanup confirmed.' : 'Own cleanup awaits a verified confirmation.',
              ...(cancellation.waitingOnChildren ? ['Some child responsibilities remain unresolved.'] : []),
              ...(cleanupAction ? ['Current action: ' + cleanupAction.replaceAll('_', ' ') + '.'] : []),
              ...cancellation.entries.slice(-3).map(entry => '- ' + entry.phase.replaceAll('_', ' ') + ' · ' +
                (entry.externalEffects ?? '') + ' · ' + entry.reason),
              ...cancellation.humanVerifications.slice(-2).map(item => '- Recorded human verification: ' + item.externalEffects),
            ] : []),
            ...(detail.originalRequest !== undefined ? ['## Original Owner request', detail.originalRequest] : []),
            ...view.requirements.flatMap(requirement => ['## Requirements v' + requirement.reqVersion,
              ...(requirement.links.length ? [evidenceLinks(requirement.links)] : []), requirement.briefMarkdown]),
            ...(parent && detail.parentRequirements !== undefined
              ? ['## Parent requirements v' + parent.currentReqVersion, detail.parentRequirements] : []),
            ...view.submissions.flatMap(submission => ['## Submission v' + submission.subVersion,
              ...(submission.evidenceLinks.length ? [evidenceLinks(submission.evidenceLinks)] : []),
              submission.resultMarkdown ?? 'Draft delivered in the original private conversation.']),
          ];
          return { key: target.id, name: task.title, context: { ...observation, commands, canCancel: cleanupAction !== null },
            body: lines.join('\n\n') };
        }));
      } else if (detail.kind === 'dm') {
        const view = detail.view;
        frames.push(Conversation.frame(({ ref }) => {
          const threadItems=view.messages.flatMap(message=>message.thread?[message.thread]:[]);
          const threadLinks=threadItems.length?ref('threads',threadItems,{schema:schemas.refs}):null;
          const rootLink=view.room?.root?ref('root',view.room.root.target,{schema:entityRef}):null;
          let threadIndex=0;
          const messages = ref('messages', view.messages.map(message => message.target), { schema: entityRefs });
          const ready = view.readyDeliveries.length ? ref(READY_DELIVERIES_REF, view.readyDeliveries.map(delivery =>
            ({ entity_type: 'task' as const, id: delivery.taskId })), { schema: entityRefs }) : null;
          const readySummary = ready ? view.readyDeliveries.map((delivery, index) => {
            const sourceIndex = view.messages.findIndex(message => message.target.id === delivery.originMessageId);
            return '- ' + ready.link(label(delivery.title), index) + ' · ' +
              messages.link('Owner message ' + view.messages[sourceIndex]!.seq, sourceIndex);
          }).join('\n') : '';
          const linked = view.messages.flatMap(message => message.links);
          const links = ref('links', linked, { schema: entityRefs });
          const deliveries = view.messages.flatMap((message, index) => message.delivery ?
            [{ ...message.delivery, seq: message.seq, messageIndex: index }] : []);
          const deliveryTasks = deliveries.length ?
            ref('delivery_tasks', deliveries.map(delivery => ({ entity_type: 'task' as const, id: delivery.taskId })), { schema: entityRefs }) : null;
          const deliverySummary = deliveryTasks ? deliveries.map((delivery, index) =>
            '- ' + messages.link('Message ' + delivery.seq, delivery.messageIndex) + ' · ' +
            deliveryTasks.link(label(delivery.title), index) + ' · task revision ' + delivery.terminalRevision +
            ' · receipt `' + delivery.receiptId + '`').join('\n') : '';
          let previous = 0;
          let linkedIndex = 0;
          const lines = view.messages.flatMap((message, index) => {
            const gap = message.seq > previous + 1 ? ['Messages ' + (previous + 1) + '–' + (message.seq - 1) + ' are outside this window.'] : [];
            previous = message.seq;
            const heading = message.rootSource ? messages.link('Owner message ' + message.seq, index) :
              messages.link('Message ' + message.seq, index) + ' · ' + label(message.author);
            return [...gap,
              '### ' + (message.delivery ? 'Formal delivery · ' : '') + heading + ' · ' + message.read,
              message.content,
              ...(message.thread && threadLinks ? [threadLinks.link('Open thread',threadIndex++)] : []),
              ...(message.share ? ['Owner shared an excerpt from ' + label(message.share.sourceLabel) + ':', message.share.excerpt] : []),
              ...message.links.map(() => links.link('Evidence link ' + (linkedIndex + 1), linkedIndex++)),
            ];
          });
          return { key: view.conversationId, name: view.name, body: [
            (view.room ? '# Private '+view.room.kind+' · ' : '# Direct conversation · ') + label(view.name),
            ...(view.room ? [view.room.subscribed?'Subscribed':'Not subscribed',view.room.description].filter(Boolean):[]),
            ...(rootLink && view.room?.root ? ['## '+rootLink.link('Root message'),view.room.root.content]:[]),
            view.messages.length + '/' + view.total + ' messages shown · ' + view.unread + ' unread',
            ...(readySummary ? ['## Ready for formal delivery', readySummary,
              'Send each result separately. In `send_message`, use the full address of the selected row as `delivery_for`, ' +
                'include `"delivery_for"` in the `refSlots` array, put the reviewed result in `content`, and set `request_attention` to `false`.'] : []),
            ...(deliverySummary ? ['## Formal deliveries in this window', deliverySummary] : []),
            ...(view.messages.some(message => message.rootSource) ?
              ['Reply to the Owner here with `send_message` and `request_attention=false` before marking the message read. ' +
                'Use `links` to connect replies and progress to the exact Owner message and related tasks.',
                'For a formal task, give `Home.create_task` the exact Owner message Ref as `origin_message` and the eligible employee Ref as `assignee`. ' +
                'Name both arguments in `refSlots`. Include the approved source IDs and facts needed to verify the work in `brief`.'] : []),
            '## Messages', ...lines, ...(previous < view.total ? ['Later messages are available.'] : []),
            ...(view.messages.length < view.total ? ['Expand around a shown message or use Home search to locate an unread gap.'] : []),
          ].join('\n\n'), context: { conversationId: view.conversationId, observed: view.observedContiguousSeq,
            canSend: view.canSend, canMark: view.observedContiguousSeq > view.lastReadSeq, canPage: view.messages.length < view.total,
            ...(view.room && {roomKind:view.room.kind,observedFloor:view.room.readFromSeq}) } };
        }));
      } else if (detail.kind === 'knowledge') {
        if (Knowledge) frames.push(Knowledge.frame(detail.target.id, detail.view));
      } else if (detail.kind === 'app_request') {
        if (AppRequest) frames.push(AppRequest.frame(detail.target.id, detail.view));
      } else {
        const target = detail.target;
        const body = 'This previously opened object is unavailable. Use Home to find current authorized work.';
        if (target.entity_type === 'knowledge') {
          if (Knowledge) frames.push(Knowledge.frame(target.id));
        } else if (target.entity_type === 'app_request') {
          if (AppRequest) frames.push(AppRequest.frame(target.id));
        } else if (target.entity_type === 'task') frames.push(Task.frame({
          key: target.id, body, context: { taskId: target.id, revision: 0, reqVersion: 0, submissionId: null, commands: [], canCancel: false },
        }));
        else if (target.entity_type === 'dm' || target.entity_type === 'channel' || target.entity_type === 'thread') frames.push(Conversation.frame({
          key: target.id, body, context: { conversationId: target.id, observed: 0, canSend: false, canPage: false, canMark: false,
            ...(target.entity_type !== 'dm' && {roomKind:target.entity_type}), unavailable:true },
        }));
        else frames.push(Organization.frame({ key: target.entity_type + '_' + target.id, body,
          context: { target:target as EntityRef, revision: 0, canEdit: false, canOpenDm: false } }));
      }
    }
    if (Skills && skillPage) frames.push(Skills.frame(skillPage));
    return frames;
  }
  return { types: [Root, Home, Search, Organization, Task, Conversation, ...(Knowledge ? [Knowledge.type] : []),
    ...(Skills ? [Skills.type] : []), ...(AppRequest ? [AppRequest.type] : [])], Home, Organization, Task, Conversation, Knowledge, AppRequest, render };
}
