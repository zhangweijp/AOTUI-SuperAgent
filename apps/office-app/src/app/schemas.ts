const identifier = { type: 'string', minLength: 1, maxLength: 256 } as const;
const operationKey = { type: 'string', minLength: 1, maxLength: 200 } as const;
const markdown = { type: 'string', minLength: 1, maxLength: 16384 } as const;
const taskBrief = { ...markdown, description: 'Write the assignee’s work order in Markdown for the Requirements section of TaskDetail. ' +
  'Include the deliverable and acceptance criteria. Active employees in this company can read task briefs. ' +
  'Include only the materials approved for that audience. Keep the source record IDs and exact rows or values needed for verification. ' +
  'Ask the delegator for an approved extract if a required record is unavailable. ' +
  `Limit to ${markdown.maxLength} UTF-8 bytes.` } as const;
const reason = { type: 'string', minLength: 1, maxLength: 8192 } as const;
const entityType = { type: 'string', enum: ['employee', 'department', 'dm', 'message', 'task'] } as const;
const attention = { type: 'boolean' } as const;

export const entityRef = { title: 'EntityRef', type: 'object', properties: { entity_type: entityType, id: identifier },
  required: ['entity_type', 'id'], additionalProperties: false } as const;
export const entityRefs = { type: 'array', items: entityRef, maxItems: 2000 } as const;
const evidence = { type: 'array', items: entityRef, maxItems: 32 } as const;

export const searchSchema = { type: 'object', properties: {
  query: { type: 'string', maxLength: 1024 },
  entity_types: { type: 'array', items: entityType, maxItems: 5 },
  scope: { type: 'string', enum: ['all', 'mine', 'department', 'actionable', 'unread'] },
  within: entityRef,
  operation_key: operationKey,
}, additionalProperties: false } as const;

export const detailSchema = { type: 'object', properties: {
  target: { ...entityRef, description: 'Select the complete EntityRef linked in the current Office page. A literal EntityRef uses the exact Office record ID.' },
},
  required: ['target'], additionalProperties: false } as const;

export function homeSchemas(calendar: boolean, knowledge: boolean, channels: boolean) {
  if (!calendar && !knowledge && !channels) return { refs: entityRefs, search: searchSchema, detail: detailSchema } as const;
  const kinds = [...entityType.enum, ...(calendar ? ['reminder' as const] : []), ...(knowledge ? ['knowledge' as const] : []), ...(channels ? ['channel' as const,'thread' as const] : [])];
  const extendedType = { ...entityType, enum: kinds } as const;
  const target = { ...entityRef, properties: { ...entityRef.properties, entity_type: extendedType } } as const;
  return { refs: { ...entityRefs, items: target },
    search: { ...searchSchema, properties: { ...searchSchema.properties,
      entity_types: { type: 'array', items: extendedType, maxItems: kinds.length },
      ...(channels && {within: { ...entityRef, properties: { ...entityRef.properties, entity_type: {type:'string',enum:['dm','channel','thread']} } } as const}) } },
    detail: { ...detailSchema, properties: { target } },
  } as const;
}

const reminderKey = { ...operationKey, maxLength: 128, description: 'Choose a visible ASCII operation key.' } as const;
const channelRouter = { ...entityRef, properties: { ...entityRef.properties, entity_type: { type: 'string', enum: ['employee'] } } } as const;
export const createPrivateChannelSchema = { type: 'object', properties: {
  title: { type: 'string', minLength: 1, maxLength: 240, description: 'A plain, single-line title, up to 240 UTF-8 bytes.' },
  members: { type: 'array', minItems: 2, maxItems: 8, items: channelRouter,
    description: 'Select two to eight distinct current department supervisors from Home or SearchResults. Do not select yourself.' },
  operation_key: reminderKey,
}, required: ['title', 'members', 'operation_key'], additionalProperties: false } as const;
const taskSource = { ...entityRef, properties: { ...entityRef.properties, entity_type: { type: 'string', enum: ['task'] } } } as const;
const reminderRef = { ...entityRef,
  properties: { ...entityRef.properties, entity_type: { type: 'string', enum: ['reminder'] } } } as const;
export const createReminderSchema = { type: 'object', properties: {
  trigger_at: { type: 'string', maxLength: 30, description: 'A future ISO 8601 timestamp in UTC, ending in Z.' },
  note: { ...markdown, maxLength: 1024 },
  linked_entity: taskSource,
  operation_key: reminderKey,
}, required: ['trigger_at', 'note', 'operation_key'], additionalProperties: false } as const;
export const resolveReminderSchema = { type: 'object', properties: {
  target: reminderRef,
  decision: { type: 'string', enum: ['cancel', 'acknowledge'] },
  operation_key: reminderKey,
}, required: ['target', 'decision', 'operation_key'], additionalProperties: false } as const;

export const submitKnowledgeSchema = { type: 'object', properties: {
  title: { type: 'string', minLength: 1, maxLength: 300 },
  body: { ...markdown, description: 'Write a complete SOP using only material approved for your department.' },
  source_tasks: { type: 'array', items: taskSource, maxItems: 32 },
  operation_key: reminderKey,
}, required: ['title', 'body', 'operation_key'], additionalProperties: false } as const;

export const createTaskSchema = { type: 'object', properties: {
  title: { type: 'string', minLength: 1, maxLength: 300 }, assignee: entityRef, brief: taskBrief,
  parent_task: { ...entityRef, description: 'For a supervisor’s child task, select the assigned root. The root keeps any original delivery source. ' +
    'Reading the original conversation still requires membership.' },
  origin_message: { ...entityRef, description: 'For a Chief root based on an Owner request, select the exact Owner message that requested the work. ' +
    'This links formal delivery to the original conversation. Reading it requires membership.' },
  internal_only: { type: 'boolean', const: true, description: 'Set true only for a Chief root initiated within the company with no originating Owner request.' },
  handoff_to: { ...entityRef, title: 'EmployeeRef', properties: { ...entityRef.properties, entity_type: { type: 'string', const: 'employee' } },
    description: 'Only for a Chief’s internal root for a supervisor handoff. Select one current Executor in the assignee’s department.' },
  due_at: { type: 'string', maxLength: 30 }, operation_key: operationKey,
}, required: ['title', 'assignee', 'brief', 'operation_key'], additionalProperties: false } as const;

export const editSchema = { type: 'object', properties: {
  old_text: { type: 'string', maxLength: 8192 }, new_text: { type: 'string', maxLength: 8192 }, operation_key: operationKey,
}, required: ['old_text', 'new_text', 'operation_key'], additionalProperties: false } as const;

export const submitSchema = { type: 'object', properties: {
  result: { ...markdown, description: `Write the complete work in concise Markdown within ${markdown.maxLength} UTF-8 bytes. ` +
    'Cite the source names or record identifiers alongside the findings they support.' },
  links: { ...evidence, description: 'Optional selections of accessible Office records. Cite sources supplied as text in the result.' },
  operation_key: { ...operationKey, description: 'Choose a new key for this submission. Reuse it only for the same intended write.' },
},
  required: ['result', 'operation_key'], additionalProperties: false } as const;

export const submitHandoffSchema = { type: 'object', properties: {
  body: { ...markdown, description: 'Write only the approved handoff document. No copied private chat, Memory or Session content.' },
  operation_key: operationKey,
}, required: ['body', 'operation_key'], additionalProperties: false } as const;

export const acknowledgeHandoffSchema = { type: 'object', properties: { operation_key: operationKey },
  required: ['operation_key'], additionalProperties: false } as const;

export const reviewSchema = { type: 'object', properties: {
  decision: { type: 'string', enum: ['accept', 'revise'] }, feedback: reason, operation_key: operationKey,
}, required: ['decision', 'operation_key'], additionalProperties: false } as const;

export const requirementsSchema = { type: 'object', properties: { brief: taskBrief, reason,
  links: { ...evidence, description: 'Optional Office records the assignee can already read. Each reader uses their own access to open a link.' },
  operation_key: operationKey },
  required: ['brief', 'reason', 'operation_key'], additionalProperties: false } as const;

export const reassignSchema = { type: 'object', properties: { assignee: entityRef, reason, operation_key: operationKey },
  required: ['assignee', 'reason', 'operation_key'], additionalProperties: false } as const;

export const holdSchema = { type: 'object', properties: { held: { type: 'boolean' }, operation_key: operationKey },
  required: ['held', 'operation_key'], additionalProperties: false } as const;

export const cancelSchema = { type: 'object', properties: {
  reason, external_effects: { type: 'string', enum: ['none', 'settled', 'unknown'] },
  partial_result: { type: 'string', maxLength: 16384 }, links: evidence, operation_key: operationKey,
}, required: ['reason', 'external_effects', 'operation_key'], additionalProperties: false } as const;

export const sendSchema = { type: 'object', properties: {
  content: markdown, request_attention: attention, mentions: evidence, links: evidence, delivery_for: entityRef, operation_key: operationKey,
}, required: ['content', 'request_attention', 'operation_key'], additionalProperties: false } as const;

export const messagesSchema = { type: 'object', properties: {
  anchor: entityRef, direction: { type: 'string', enum: ['before', 'after'] },
  count: { type: 'integer', minimum: 1, maximum: 20 },
}, required: ['anchor', 'direction'], additionalProperties: false } as const;
