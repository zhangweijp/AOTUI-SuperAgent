import { defineViewType, type ToolResult } from '@aotui/sdk';
import type { KnowledgeCommand, KnowledgeObservation, KnowledgeView } from '../service/knowledge.js';
import { editSchema, entityRefs } from './schemas.js';

const operationKey = { type: 'string', minLength: 1, maxLength: 128 } as const;
const reviewSchema = { type: 'object', properties: {
  decision: { type: 'string', enum: ['publish', 'revise'] },
  feedback: { type: 'string', minLength: 1, maxLength: 8192 },
  audience: { type: 'string', enum: ['department'] },
  operation_key: operationKey,
}, required: ['decision', 'operation_key'], additionalProperties: false } as const;
const submitSchema = { type: 'object', properties: { operation_key: operationKey },
  required: ['operation_key'], additionalProperties: false } as const;

interface Actions {
  close(id: string): Promise<ToolResult>;
  write(observed: KnowledgeObservation, command: KnowledgeCommand): Promise<ToolResult>;
}
type Context = KnowledgeObservation & { canEdit: boolean; canReview: boolean; canSubmit: boolean };
const observation = ({ knowledgeId, revision }: Context): KnowledgeObservation => ({ knowledgeId, revision });

export function knowledgeViews(actions: Actions) {
  const type = defineViewType<Context>()({
    name: 'KnowledgeDetail',
    idPrefix: 'knowledge',
    multiplicity: 'multiple',
    onClose: { execute: ({ context }) => actions.close(context.knowledgeId) },
    tools: {
      edit: {
        description: 'Replace one exact occurrence in your draft, starting from the current published version if needed. This does not submit or replace the publication.',
        inputSchema: editSchema,
        enabled: ({ context }) => context.canEdit,
        execute: ({ input, context }) => actions.write(observation(context), {
          kind: 'edit', oldText: input.old_text, newText: input.new_text, operationKey: input.operation_key,
        }),
      },
      submit_for_review: {
        description: 'Submit the current revised draft to the department reviewer. Do not publish it yourself.',
        inputSchema: submitSchema,
        enabled: ({ context }) => context.canSubmit,
        execute: ({ input, context }) => actions.write(observation(context), { kind: 'submit_for_review', operationKey: input.operation_key }),
      },
      review_knowledge: {
        description: 'Publish the current reviewed text to its department, or return it to its author with specific feedback.',
        inputSchema: reviewSchema,
        enabled: ({ context }) => context.canReview,
        execute: ({ input, context }) => actions.write(observation(context), {
          kind: 'review', decision: input.decision, operationKey: input.operation_key,
          ...(input.feedback === undefined ? {} : { feedback: input.feedback }),
          ...(input.audience === undefined ? {} : { audience: input.audience }),
        }),
      },
    },
  });

  function frame(id: string, view?: KnowledgeView) {
    return type.frame(({ ref }) => {
      const links = view?.sourceTasks?.length ? ref('source_tasks', view.sourceTasks, { schema: entityRefs }) : undefined;
      return {
        key: id,
        ...(view ? { name: view.title } : {}),
        context: { knowledgeId: id, revision: view?.revision ?? 0, canEdit: view?.canEdit ?? false,
          canReview: view?.canReview ?? false, canSubmit: view?.canSubmit ?? false },
        body: view?.body === undefined ? 'This Knowledge item is unavailable.' : [
          '# ' + view.title.replace(/[\r\n]+/g, ' '),
          view.status.replaceAll('_', ' ') + ' · revision ' + view.revision +
            (view.publishedVersion ? view.status === 'published' ? ' · published v' + view.publishedVersion + ' · ' + (view.audience === 'company' ? 'company' : 'department') :
            ' · published v' + view.publishedVersion + ' remains current for readers' : ''),
          ...(view.feedback ? ['## Review feedback', view.feedback] : []),
          view.body,
          ...(links && view.sourceTasks ? ['## Source tasks',
            view.sourceTasks.map((_row, i) => '- ' + links.link('Source task ' + (i + 1), i)).join('\n')] : []),
        ].join('\n\n'),
      };
    });
  }
  return { type, frame };
}
