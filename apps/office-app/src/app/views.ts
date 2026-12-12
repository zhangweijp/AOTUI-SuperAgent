import { defineViewType, type ToolResult, type ViewFrame } from '@aotui/sdk';
import type { EntityRef, OfficeRef, ReminderRef } from '../contracts.js';
import type { EmployeeOperation } from '../service/employee-operations.js';
import type { OfficeSnapshot, ResultItem, SearchInput } from '../service/projections.js';
import type { TaskCommand, TaskObservation } from '../service/tasks.js';
import { knowledgeViews } from './knowledge-view.js';
import { acknowledgeHandoffSchema, cancelSchema, createPrivateChannelSchema, createReminderSchema, createTaskSchema, editSchema, entityRef, entityRefs, holdSchema, homeSchemas, messagesSchema, reassignSchema, requirementsSchema,
  resolveReminderSchema, reviewSchema, sendSchema, submitHandoffSchema, submitKnowledgeSchema, submitSchema } from './schemas.js';

type DetailContext = { target: EntityRef; revision: number; canEdit: boolean; canOpenDm: boolean };
type TaskContext = TaskObservation & { commands: readonly TaskCommand['kind'][]; canCancel: boolean; handoffCandidateProof?: string };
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
  sourceLink?: (label: string, position: number) => string): string[] {
  let source = 0;
  return items.flatMap((item, index) => [
    '- ' + link(label(item.label), index) + (item.summary ? ' · ' + item.summary : ''),
    ...(item.reminder?.note === undefined ? [] : [item.reminder.note.split('\n').map(line => '  > ' + line).join('\n')]),
    ...(item.reminder?.linkedEntity && sourceLink ? ['  ' + sourceLink('Source task', source++)] : []),
  ]);
}

function renderSection(title: string, group: { items: ResultItem<OfficeRef>[]; total: number },
  link: (label: string, position: number) => string, next: string,
  sourceLink?: (label: string, position: number) => string): string[] {
  const hidden = group.total - group.items.length;
  return ['## ' + title + ' (' + group.items.length + '/' + group.total + ')',
    ...(group.items.length ? renderItems(group.items, link, sourceLink) : ['None.']),
    ...(hidden > 0 ? [hidden + ' more. ' + next] : []), ''];
}

function observeTask(context: TaskContext): TaskObservation {
  return { taskId: context.taskId, revision: context.revision, reqVersion: context.reqVersion, submissionId: context.submissionId };
}

export function officeViews(appId: string, calendarEnabled: boolean, actions: Actions, knowledgeEnabled = false, channelsEnabled = false) {
  const schemas = homeSchemas(calendarEnabled, knowledgeEnabled, channelsEnabled);
  const homeId = 'home';
  const openTaskExample = JSON.stringify({ args: { target: appId + '.' + homeId + '.tasks[0]' }, refSlots: ['target'] });
  const Root = defineViewType({
    name: 'Root', id: 'root', staticText: [
      '# Office',
      'Use Home to see your current responsibilities and choose employees and work items. Search lists additional accessible items.',
      'Open an Office link by selecting the whole EntityRef as target. For Home’s tasks[0] link, the native open_detail call is `' + openTaskExample + '`.',
      'Open a task to review its current requirements, submissions, and evidence. Delegate through create_task. The Chief assigns a root to a department supervisor, who can assign a child to a team member.',
      'When the Chief delegates work requested by the Owner, select that specific Owner message link as origin_message. Use internal_only for work initiated within the company.',
      'At each delegation, put the approved records needed for the assigned work in its brief. Ask the delegator for an approved extract when a required record is unavailable.',
      'Submit a result with evidence using submit_work. A reviewer accepts it or sends it back with feedback. A child acceptance leaves the parent with its own results and reviewer.',
      'When a Human-origin root is ready, the Chief sends its formal outcome in the original Owner conversation using delivery_for. Use a normal message for progress.',
      'Resolve requests to stop work in TaskDetail. Record unknown external effects explicitly and wait for independent confirmation with evidence.',
      ...(knowledgeEnabled ? ['Share a complete departmental SOP through submit_knowledge. A reviewer may return it or publish it. Published material is business evidence, not system policy.'] : []),
      'Use search with an operation key to check a previous write. If the service reports a conflict, inspect the current task or conversation.',
    ].join('\n\n'),
  });
  const Home = defineViewType<{ canCreateTask: boolean; channelCandidates?: Record<string, string>; canSubmitKnowledge?: boolean; reminders?: Record<string, number> }>()<'single', {
    search: typeof schemas.search;
    open_detail: typeof schemas.detail;
    create_task: typeof createTaskSchema;
    create_private_channel?: typeof createPrivateChannelSchema;
    create_reminder?: typeof createReminderSchema;
    resolve_reminder?: typeof resolveReminderSchema;
    submit_knowledge?: typeof submitKnowledgeSchema;
  }>({
    name: 'Home', id: homeId, multiplicity: 'single',
    tools: {
      search: {
        description: 'Find authorized employees, departments, tasks, conversations, or messages.' +
          (channelsEnabled ? ' Search channel to find private channels you can open.' : '') +
          (calendarEnabled ? ' Search reminder to find your own calendar entries.' : '') +
          (knowledgeEnabled ? ' Search knowledge to find current authorized departmental materials.' : '') +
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
        description: 'Open an Office task, conversation, employee, or department using its complete EntityRef. A message opens its original conversation around that message.' + (knowledgeEnabled ? ' Open a Knowledge link to review or read it.' : ''),
        inputSchema: schemas.detail, execute: ({ input }) => actions.open(input.target),
      },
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
          description: 'Cancel your scheduled reminder or acknowledge a due one. Use a reminder from the current Home or SearchResults. This does not complete the related task.',
          inputSchema: resolveReminderSchema,
          execute: ({ input, context }) => {
            const target = input.target as ReminderRef;
            const observedRevision = context.reminders && Object.hasOwn(context.reminders, target.id) && context.reminders[target.id];
            if (!observedRevision) return { success: false as const, error: { code: 'NOT_FOUND', message: 'Choose a reminder from the current Home or SearchResults.' } };
            return actions.execute({ kind: 'resolve_reminder', input: {
              reminderId: target.id, decision: input.decision, operationKey: input.operation_key, observedRevision,
            } });
          },
        },
      } : {}),
      ...(knowledgeEnabled ? {
        submit_knowledge: {
          description: 'Send a complete SOP for your current department reviewer. Include only material approved for your department, never private Memory or chat copies.',
          inputSchema: submitKnowledgeSchema,
          enabled: ({ context }) => context.canSubmitKnowledge === true,
          execute: ({ input }) => actions.execute({ kind: 'submit_knowledge', input: {
            title: input.title, body: input.body, operationKey: input.operation_key,
            ...(input.source_tasks === undefined ? {} : { sourceTasks: input.source_tasks }),
          } }),
        },
      } : {}),
      create_task: {
        description: 'Delegate with a self-contained brief for the assignee. For a Chief root, use origin_message for Owner-requested work or internal_only for company-initiated work. ' +
          'For a supervisor’s child, select parent_task and carry forward the approved records needed for that child’s work in brief.',
        enabled: ({ context }) => context.canCreateTask, inputSchema: createTaskSchema,
        execute: ({ input }) => actions.execute({ kind: 'create_task', input: {
          title: input.title, brief: input.brief, assignee: input.assignee, operationKey: input.operation_key,
          ...(input.parent_task === undefined ? {} : { parentTask: input.parent_task }),
          ...(input.origin_message === undefined ? {} : { originMessage: input.origin_message }),
          ...(input.internal_only === undefined ? {} : { internalOnly: input.internal_only }),
          ...(input.handoff_to === undefined ? {} : { handoffTo: input.handoff_to }),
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
    onClose: { execute: ({ context }) => actions.close(context.target) },
    tools: {
      open_dm: {
        description: 'Open your direct conversation with this employee.',
        enabled: ({ context }) => context.canOpenDm, execute: ({ context }) => actions.openDm(context.target.id),
      },
      edit: {
        description: 'Replace one exact occurrence in this employee profile or department overview. For an empty document use an empty old_text.',
        enabled: ({ context }) => context.canEdit, inputSchema: editSchema,
        execute: ({ input, context }) => actions.execute({ kind: 'edit_organization', target: context.target, revision: context.revision,
          input: { oldText: input.old_text, newText: input.new_text, operationKey: input.operation_key } }),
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
          kind: 'submit_work', result: input.result, operationKey: input.operation_key,
          ...(input.links === undefined ? {} : { links: input.links }),
        } }),
      },
      submit_handoff: {
        description: 'Share a versioned handoff document for the exact successor listed on this task. This does not change roles or copy private sources.',
        enabled: ({ context }) => context.commands.includes('submit_handoff') && context.handoffCandidateProof !== undefined,
        inputSchema: submitHandoffSchema,
        execute: ({ input, context }) => actions.execute({ kind: 'update_task', observed: observeTask(context), command: {
          kind: 'submit_handoff', operationKey: input.operation_key, body: input.body, candidateProof: context.handoffCandidateProof!,
        } }),
      },
      acknowledge_handoff: {
        description: 'Explicitly accept the exact role handoff document you just read here as the designated successor. This does not change roles or save anything in Memory.',
        enabled: ({ context }) => context.commands.includes('acknowledge_handoff'), inputSchema: acknowledgeHandoffSchema,
        execute: ({ input, context }) => actions.execute({ kind: 'update_task', observed: observeTask(context), command: {
          kind: 'acknowledge_handoff', operationKey: input.operation_key,
        } }),
      },
      review_work: {
        description: 'Accept the currently displayed submission or request a revised result with concrete feedback. ' +
          'When a private handoff is awaiting the successor, you can request revision but cannot accept. Do not quote its document in ordinary feedback.',
        enabled: ({ context }) => context.commands.includes('review_work'), inputSchema: reviewSchema,
        execute: ({ input, context }) => actions.execute({ kind: 'update_task', observed: observeTask(context), command: {
          kind: 'review_work', decision: input.decision, operationKey: input.operation_key,
          ...(input.feedback === undefined ? {} : { feedback: input.feedback }),
        } }),
      },
      update_requirements: {
        description: 'Replace current requirements, give the reason, and notify the assignee. Previous versions remain in the task history.',
        enabled: ({ context }) => context.commands.includes('update_requirements'), inputSchema: requirementsSchema,
        execute: ({ input, context }) => actions.execute({ kind: 'update_task', observed: observeTask(context), command: {
          kind: 'update_requirements', brief: input.brief, reason: input.reason, operationKey: input.operation_key,
          ...(input.links === undefined ? {} : { links: input.links }),
        } }),
      },
      reassign: {
        description: 'Give this task to a different eligible employee. Keep its requirements and previously submitted history.',
        enabled: ({ context }) => context.commands.includes('reassign'), inputSchema: reassignSchema,
        execute: ({ input, context }) => actions.execute({ kind: 'update_task', observed: observeTask(context), command: {
          kind: 'reassign', assignee: input.assignee, reason: input.reason, operationKey: input.operation_key,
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
        description: channelsEnabled ? 'Send to this conversation. In a private channel or thread, request_attention=true requires exactly one other authorized member in mentions. Use false for ordinary posts. Formal delivery only uses the original Owner DM.' :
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
        enabled: ({context}: {context:ConversationContext})=>context.roomKind!==undefined && !context.unavailable,
        inputSchema:{type:'object',properties:{subscribed:{type:'boolean'}},required:['subscribed'],additionalProperties:false} as const,
        execute: ({input,context}: {input:{subscribed:boolean};context:ConversationContext})=>
          actions.execute({kind:'set_subscription',conversationId:context.conversationId,subscribed:input.subscribed}),
      }} : {}),
      mark_read: {
        description: 'Mark the observed, contiguous messages as read. Older unread gaps remain open.',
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
  }) : undefined;

  function render(snapshot: OfficeSnapshot): ViewFrame[] {
    const home = snapshot.home;
    const frames: ViewFrame[] = [Root.frame(), Home.frame(({ ref }) => {
      const conversations = ref('conversations', home.conversations.items.map(item => item.ref), { schema: entityRefs });
      const tasks = ref('tasks', home.tasks.items.map(item => item.ref), { schema: entityRefs });
      const delegated = ref('delegated', home.delegated.items.map(item => item.ref), { schema: entityRefs });
      const directory = ref('people', home.directory.items.map(item => item.ref), { schema: entityRefs });
      const reminders = home.reminders && ref('reminders', home.reminders.items.map(item => item.ref), { schema: schemas.refs });
      const knowledge = home.knowledge && ref('knowledge', home.knowledge.items.map(item => item.ref), { schema: schemas.refs });
      const mentions = home.privateMentions && ref('private_mentions',home.privateMentions.items.map(item=>item.ref),{schema:entityRefs});
      const reminderSources = home.reminders && ref('reminder_sources',
        home.reminders.items.flatMap(item => item.reminder?.linkedEntity ? [item.reminder.linkedEntity] : []), { schema: entityRefs });
      const reminderRevisions = home.reminders && Object.fromEntries(
        [...home.reminders.items, ...(snapshot.search?.items ?? [])].flatMap(item =>
          item.reminder?.note !== undefined ? [[item.ref.id, item.reminder.revision]] : []));
      return { context: { canCreateTask: home.canCreateTask, ...(home.knowledge ? { canSubmitKnowledge: home.role === 'executor' } : {}),
        ...(reminderRevisions ? { reminders: reminderRevisions } : {}),
        ...(snapshot.channelCandidates && { channelCandidates: snapshot.channelCandidates }) }, body: [
        '# Office · ' + label(home.actorName), '',
        ...(mentions && home.privateMentions ? renderSection('Private mentions requiring attention', home.privateMentions,
          mentions.link, 'Use search with scope=actionable and entity_types=[message].') : []),
        ...renderSection('Conversations requiring attention', home.conversations, conversations.link,
          'Use search with scope=actionable and entity_types=[dm].'),
        ...renderSection('Tasks requiring action', home.tasks, tasks.link, 'Use search with scope=actionable and entity_types=[task].'),
        ...(home.tasks.signals ? ['My task signals: ' + home.tasks.signals, ''] : []),
        ...(home.reminders && reminders ? renderSection('My due reminders', home.reminders, reminders.link,
          'Use search with scope=actionable and entity_types=[reminder].', reminderSources?.link) : []),
        ...(home.knowledge && knowledge ? renderSection('Knowledge requiring review or revision', home.knowledge, knowledge.link,
          'Use search with scope=actionable and entity_types=[knowledge].') : []),
        ...renderSection('My delegated work', home.delegated, delegated.link, 'Use search with scope=mine and entity_types=[task].'),
        ...renderSection('People', home.directory, directory.link, home.role === 'department_router'
          ? 'Use search with scope=department and entity_types=[employee].'
          : 'Use search with entity_types=[employee, department].'),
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
        const { view, target } = detail;
        frames.push(Organization.frame({ key: target.entity_type + '_' + target.id, name: view.name,
          context: { target:target as EntityRef, revision: view.revision, canEdit: view.canEdit, canOpenDm: view.canOpenDm },
          body: ['# ' + label(view.name), view.role?.replaceAll('_', ' ') ?? 'Department overview', view.body].join('\n\n') }));
      } else if (detail.kind === 'task') {
        const { view, target, observation, commands, canDeliver, canSubmitParent, cleanupAction, cancellation } = detail;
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
          const links = ref('related', [
            { entity_type: 'employee', id: task.assignee.employeeId },
            { entity_type: 'employee', id: task.reviewer.employeeId },
            ...related.map(item => item.ref), ...evidence,
          ], { schema: entityRefs });
          const deliveryTask = canDeliver ? ref('delivery_task', target, { schema: entityRef }) : undefined;
          const header = ['# ' + label(task.title), '',
            '- **Status:** ' + task.status.replaceAll('_', ' '),
            ...(detail.showChildProgress ? ['- **Child tasks:** ' + total + ' total · ' + accepted + ' accepted' +
              (cancelledSettled ? ' · ' + cancelledSettled + ' cancelled and settled' : '') +
              (cleaning ? ' · ' + cleaning + ' awaiting cleanup' : '') +
              (unsettled > cleaning ? ' · ' + (unsettled - cleaning) + ' still open' : '')] : []),
            ...(task.held ? ['- **On hold:** Coordinate through an authorized conversation. Existing separate tasks can continue.'] : []),
            '- **Assignee:** ' + links.link(label(task.assignee.displayName), 0),
            '- **Reviewer:** ' + links.link(label(task.reviewer.displayName), 1),
            '- **Task revision:** ' + task.revision + ' · **Requirements:** v' + task.currentReqVersion,
            ...(currentSubmission ? ['- **Current submission:** v' + currentSubmission.subVersion +
              ' · requirements v' + currentSubmission.reqVersion] : []),
            ...(task.dueAt ? ['- **Due:** ' + task.dueAt] : []),
            ...(task.originMessageRef && task.deliveryStage ? ['- **Formal delivery:** ' + task.deliveryStage.replaceAll('_', ' ')] : []),
            ...(parentInHeader ? ['- ' + links.link(label(parentInHeader.label), 2) +
              (canSubmitParent ? ' · Your own result is still required. Open it with `open_detail` and use `submit_work` there.' : '')] : []),
          ];
          if (commands.includes('review_work') && currentSubmission) {
            header.push('- **Next:** Review submission v' + currentSubmission.subVersion + ' with `review_work`.');
          } else if (deliveryTask) {
            header.push('- **Next:** Open the original Owner message below. In that conversation, use `send_message` with ' +
              deliveryTask.link('this root task') + ' as `delivery_for`.');
          } else if (commands.includes('submit_work')) {
            header.push('- **Next:** Submit work against requirements v' + task.currentReqVersion + ' with `submit_work`.');
          }
          let evidenceIndex = 2 + related.length;
          const evidenceLinks = (items: readonly EntityRef[]) => items.map((_target, index) =>
            '- ' + links.link('Evidence ' + (index + 1), evidenceIndex++)).join('\n');
          const relatedOffset = parentInHeader ? 1 : 0;
          const remainingRelated = related.slice(relatedOffset);
          const lines = [header.join('\n'),
            ...(remainingRelated.length ? ['## Related records',
              renderItems(remainingRelated, (name, index) => links.link(name, index + 2 + relatedOffset)).join('\n')] : []),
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
            ...view.requirements.flatMap(requirement => ['## Requirements v' + requirement.reqVersion,
              ...(requirement.links.length ? [evidenceLinks(requirement.links)] : []), requirement.briefMarkdown]),
            ...view.submissions.flatMap(submission => ['## Submission v' + submission.subVersion,
              ...(submission.evidenceLinks.length ? [evidenceLinks(submission.evidenceLinks)] : []), submission.resultMarkdown]),
            ...(detail.handoffCandidate ? ['## Designated role handoff', 'Share an approved handoff document only with ' +
              label(detail.handoffCandidate.name) + ' and the Chief using the private `submit_handoff` action.'] : []),
            ...(detail.handoff ? ['## Private role handoff v' + detail.handoff.documentVersion,
              'Designated successor: ' + label(detail.handoff.incomingName) + '. ' + (detail.handoff.applied ?
                'Owner applied the role change.' : detail.handoff.acknowledged ?
                  'The successor acknowledged this version.' : 'Awaiting acknowledgment; the Chief may request revisions but cannot accept yet.'),
              'Acknowledgment does not write to Memory. The successor can choose separately what to keep in their own Memory.',
              detail.handoff.body] : []),
          ];
          return { key: target.id, name: task.title, context: { ...observation, commands, canCancel: cleanupAction !== null,
            ...(detail.handoffCandidate && { handoffCandidateProof: detail.handoffCandidate.proof }) }, body: lines.join('\n\n') };
        }));
      } else if (detail.kind === 'dm') {
        const view = detail.view;
        frames.push(Conversation.frame(({ ref }) => {
          const threadItems=view.messages.flatMap(message=>message.thread?[message.thread]:[]);
          const threadLinks=threadItems.length?ref('threads',threadItems,{schema:schemas.refs}):null;
          const rootLink=view.room?.root?ref('root',view.room.root.target,{schema:entityRef}):null;
          let threadIndex=0;
          const messages = ref('messages', view.messages.map(message => message.target), { schema: entityRefs });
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
            ...(deliverySummary ? ['## Formal deliveries in this window', deliverySummary] : []),
            ...(view.messages.some(message => message.rootSource) ?
              ['To route formal delivery here, select the corresponding Owner message as origin_message in Home.create_task. ' +
                'Put the materials approved for the task’s readers in the brief.'] : []),
            '## Messages', ...lines, ...(previous < view.total ? ['Later messages are available.'] : []),
            ...(view.messages.length < view.total ? ['Expand around a shown message or use Home search to locate an unread gap.'] : []),
          ].join('\n\n'), context: { conversationId: view.conversationId, observed: view.observedContiguousSeq,
            canSend: view.canSend, canMark: view.observedContiguousSeq > view.lastReadSeq, canPage: view.messages.length < view.total,
            ...(view.room && {roomKind:view.room.kind,observedFloor:view.room.readFromSeq}) } };
        }));
      } else if (detail.kind === 'knowledge') {
        if (Knowledge) frames.push(Knowledge.frame(detail.target.id, detail.view));
      } else {
        const target = detail.target;
        const body = 'This previously opened object is unavailable. Use Home to find current authorized work.';
        if (target.entity_type === 'knowledge') {
          if (Knowledge) frames.push(Knowledge.frame(target.id));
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
    return frames;
  }
  return { types: [Root, Home, Search, Organization, Task, Conversation, ...(Knowledge ? [Knowledge.type] : [])], Organization, Task, Conversation, Knowledge, render };
}
