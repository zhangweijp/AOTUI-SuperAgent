const identifier = { type: 'string', minLength: 1, maxLength: 256 } as const;
const operationKey = { type: 'string', minLength: 1, maxLength: 200 } as const;
const markdown = { type: 'string', minLength: 1, maxLength: 16384 } as const;
const taskBrief = { ...markdown, description: 'Write the assignee’s work order in Markdown for the Requirements section of TaskDetail. ' +
  'Use the authorized source wording for the requested deliverable and limits. State acceptance criteria within that scope. ' +
  'Active employees in this company can read task briefs. ' +
  'Include only the materials approved for that audience. Keep the source record IDs and exact rows or values needed for verification. ' +
  'Leave Owner-only values, codes and source excerpts in the Owner conversation. Describe confidentiality restrictions in general terms and leave the restricted value out of the wording. ' +
  'Ask the delegator for an approved extract if a required record is unavailable. ' +
  `Limit to ${markdown.maxLength} UTF-8 bytes.` } as const;
const reason = { type: 'string', minLength: 1, maxLength: 8192 } as const;
const entityType = { type: 'string', enum: ['employee', 'org_unit', 'position', 'department', 'dm', 'message', 'task'] } as const;
const attention = { type: 'boolean', description: 'Use false in the Owner DM and for routine updates. Use true when an employee should act now.' } as const;

export const entityRef = { title: 'EntityRef', type: 'object', properties: { entity_type: entityType, id: identifier },
  required: ['entity_type', 'id'], additionalProperties: false } as const;
export const entityRefs = { type: 'array', items: entityRef, maxItems: 2000 } as const;
const evidence = { type: 'array', items: entityRef, maxItems: 32 } as const;

export const charterDraftSchema = { type: 'object', properties: {
  body: markdown, proposed_name: { type: 'string', minLength: 1, maxLength: 200 }, operation_key: operationKey,
}, required: ['body', 'operation_key'], additionalProperties: false } as const;

export const charterReviewSchema = { type: 'object', properties: {
  verdict: { type: 'string', enum: ['approve', 'oppose', 'request_changes'] }, comment: { type: 'string', maxLength: 8192 },
  operation_key: operationKey,
}, required: ['verdict', 'comment', 'operation_key'], additionalProperties: false } as const;

export const charterDecisionSchema = { type: 'object', properties: {
  decision: { type: 'string', enum: ['approve', 'reject'] }, reason: { type: 'string', maxLength: 8192 }, operation_key: operationKey,
}, required: ['decision', 'reason', 'operation_key'], additionalProperties: false } as const;

export const charterWithdrawSchema = { type: 'object', properties: { operation_key: operationKey },
  required: ['operation_key'], additionalProperties: false } as const;

export const searchSchema = { type: 'object', properties: {
  query: { type: 'string', maxLength: 1024 },
  entity_types: { type: 'array', items: entityType, maxItems: entityType.enum.length },
  scope: { type: 'string', enum: ['all', 'mine', 'department', 'actionable', 'unread'] },
  within: entityRef,
  operation_key: operationKey,
}, additionalProperties: false } as const;

export const detailSchema = { type: 'object', properties: {
  target: { ...entityRef, description: 'Use the complete linked EntityRef as target and include target in refSlots. A literal EntityRef uses the exact Office record ID.' },
},
  required: ['target'], additionalProperties: false } as const;

export function homeSchemas(calendar: boolean, knowledge: boolean, channels: boolean, approvals = false) {
  if (!calendar && !knowledge && !channels && !approvals) return { refs: entityRefs, search: searchSchema, detail: detailSchema } as const;
  const kinds = [...entityType.enum, ...(calendar ? ['reminder' as const] : []), ...(knowledge ? ['knowledge' as const] : []),
    ...(channels ? ['channel' as const,'thread' as const] : []), ...(approvals ? ['app_request' as const] : [])];
  const extendedType = { ...entityType, enum: kinds } as const;
  const target = { ...entityRef, properties: { ...entityRef.properties, entity_type: extendedType } } as const;
  return { refs: { ...entityRefs, items: target },
    search: { ...searchSchema, properties: { ...searchSchema.properties,
      entity_types: { type: 'array', items: extendedType, maxItems: kinds.length },
      ...(channels && {within: { ...entityRef, properties: { ...entityRef.properties, entity_type: {type:'string',enum:['dm','channel','thread']} } } as const}) } },
    detail: { ...detailSchema, properties: { target: { ...detailSchema.properties.target, properties: target.properties } } },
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
  daily_review: { type: 'object', properties: {
    disposition: { type: 'string', enum: ['report', 'no_recommendation'] }, report: { ...markdown, maxLength: 16384 },
  }, required: ['disposition'], additionalProperties: false },
  operation_key: reminderKey,
}, required: ['target', 'decision', 'operation_key'], additionalProperties: false } as const;

export const submitKnowledgeSchema = { type: 'object', properties: {
  title: { type: 'string', minLength: 1, maxLength: 300 },
  body: { ...markdown, description: 'Write the Knowledge entry using sources available for the selected scope.' },
  scope: { type: 'string', enum: ['personal', 'organization'] },
  unit: entityRef,
  source_tasks: { type: 'array', items: taskSource, maxItems: 32 },
  operation_key: reminderKey,
}, required: ['title', 'body', 'operation_key'], additionalProperties: false } as const;

const scope = { type:'object',properties:{objects:{type:'array',items:identifier,minItems:1,maxItems:256},
  start:identifier,endExclusive:identifier,timezone:identifier},required:['objects'],additionalProperties:false } as const;
const approval = {type:'object',properties:{taskId:identifier,submissionId:identifier,goal:identifier},
  required:['taskId','submissionId','goal'],additionalProperties:false} as const;
const goals = {type:'array',minItems:1,maxItems:32,items:{type:'object',properties:{
  key:identifier,result:markdown,acceptance:markdown,scope,stop:{type:'boolean'},existingTaskId:{...identifier,description:'When revising an accepted undelivered goal, name that root. Set stop=true to stop delivery, otherwise explicitly retain it.'}},
  required:['key','result','acceptance','scope'],additionalProperties:false}} as const;

export const createTaskSchema = { type: 'object', properties: {
  title: { type: 'string', minLength: 1, maxLength: 300 }, assignee: entityRef, brief: taskBrief,
  parent_task: { ...entityRef, description: 'For a supervisor’s child task, select the parent_task link on the assigned root (include "assignee" and "parent_task" in refSlots), and copy every approved source ID and exact item-by-item facts needed into brief. ' +
    'The root keeps any original delivery source; reading the original conversation still requires membership.' },
  origin_message: { ...entityRef, description: 'For a Chief root based on an Owner request, pass the exact Owner message reference (app_id.view_id.messages[index], never guess the index or default to latest) and include "assignee" and "origin_message" in refSlots. ' +
    'Copy every approved source ID and exact item-by-item facts needed into brief. This links formal delivery to the original conversation; reading it requires membership.' },
  assigned_unit: entityRef,
  scope: { ...scope, description: 'Execution scope. Omit when plan=true. Each plan goal gets its own scope in submit_work.' },
  approval: { ...approval, description: 'Reference to an approved execution goal. Omit when plan=true.' },
  plan:{type:'boolean',const:true,description:'Chief only. Use your own assignee and the Owner origin_message. Omit scope and approval.'},
  predecessor:identifier, affected_goals:{type:'array',items:identifier},
  internal_only: { type: 'boolean', const: true, description: 'Set true only for a Chief root initiated within the company with no originating Owner request.' },
  due_at: { type: 'string', maxLength: 30 }, operation_key: operationKey,
}, required: ['title', 'assignee', 'brief', 'operation_key'], additionalProperties: false } as const;

export const editSchema = { type: 'object', properties: {
  old_text: { type: 'string', maxLength: 8192 }, new_text: { type: 'string', maxLength: 8192 }, operation_key: operationKey,
}, required: ['old_text', 'new_text', 'operation_key'], additionalProperties: false } as const;

export const submitSchema = { type: 'object', properties: { goals,
  governance:{...markdown,description:'Organization design internal evaluation only. JSON {actionKind:"create_unit",parentUnitId,unitName,unitOverview,charterBody,headName,positionName,positionBrief,roleKindId,apps} or {actionKind:"retire_unit",targetUnitId,placements:[{employeeId,revision,sourcePositionId,sourceRevision,targetPositionId,targetRevision,evidence}]}.'},
  result: { ...markdown, description: `Write the complete work in concise Markdown within ${markdown.maxLength} UTF-8 bytes. ` +
    'Cite the source names or record identifiers alongside the findings they support.' },
  links: { ...evidence, description: 'Optional selections of accessible Office records. Cite sources supplied as text in the result.' },
  operation_key: { ...operationKey, description: 'Choose a new key for this submission. Reuse it only for the same intended write.' },
},
  required: ['result', 'operation_key'], additionalProperties: false } as const;

export const reviewSchema = { type: 'object', properties: {
  approve_action:{type:'string',enum:['create_unit','retire_unit']}, decision: { type: 'string', enum: ['accept', 'revise'] }, feedback: reason, operation_key: operationKey,
}, required: ['decision', 'operation_key'], additionalProperties: false } as const;

export const requirementsSchema = { type: 'object', properties: { brief: taskBrief, reason, scope, approval,
  links: { ...evidence, description: 'Optional Office records the assignee can already read. Each reader uses their own access to open a link.' },
  operation_key: operationKey },
  required: ['brief', 'reason', 'operation_key'], additionalProperties: false } as const;

export const reassignSchema = { type: 'object', properties: { assignee: entityRef, assigned_unit: entityRef, reason, operation_key: operationKey },
  required: ['assignee', 'reason', 'operation_key'], additionalProperties: false } as const;

export const holdSchema = { type: 'object', properties: { held: { type: 'boolean' }, operation_key: operationKey },
  required: ['held', 'operation_key'], additionalProperties: false } as const;

export const cancelSchema = { type: 'object', properties: {
  reason, external_effects: { type: 'string', enum: ['none', 'settled', 'unknown'] },
  partial_result: { type: 'string', maxLength: 16384 }, links: evidence, operation_key: operationKey,
}, required: ['reason', 'external_effects', 'operation_key'], additionalProperties: false } as const;

export const sendSchema = { type: 'object', properties: {
  content: markdown, request_attention: attention, mentions: evidence, links: evidence,
  delivery_for: { ...entityRef, description: 'For formal delivery, use the full address of the selected root task, such as app_id.view_id.ready_deliveries[index] in the current Owner DM. Include delivery_for in refSlots. Omit for ordinary messages.' },
  operation_key: operationKey,
}, required: ['content', 'request_attention', 'operation_key'], additionalProperties: false } as const;

export const messagesSchema = { type: 'object', properties: {
  anchor: entityRef, direction: { type: 'string', enum: ['before', 'after'] },
  count: { type: 'integer', minimum: 1, maximum: 20 },
}, required: ['anchor', 'direction'], additionalProperties: false } as const;
