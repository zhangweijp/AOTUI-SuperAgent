import { defineViewType, type ToolResult } from '@aotui/sdk';
import type { OfficeSkillSelection, OfficeSkillSummary } from '../contracts.js';

export interface SkillsPage {
  items: OfficeSkillSummary[];
  selected: OfficeSkillSelection | null;
  unavailable?: boolean;
}

export interface SkillActions {
  browse(): Promise<ToolResult>;
  select(selection: OfficeSkillSelection): Promise<ToolResult>;
  close(): Promise<ToolResult>;
}

const skillRef = { title: 'SkillRef', type: 'object', properties: {
  id: { type: 'string' }, revision: { type: 'string' },
}, required: ['id', 'revision'], additionalProperties: false } as const;
const listSchema = { type: 'array', items: skillRef } as const;
const readSkillSchema = { type: 'object', properties: { skill: skillRef, path: { type: 'string', minLength: 1, maxLength: 1024 } },
  required: ['skill'], additionalProperties: false } as const;

export function skillView(actions: SkillActions) {
  const type = defineViewType<{ hasEntries: boolean }>()<'single', { read_skill: typeof readSkillSchema }>({
    name: 'Skills', id: 'skills', multiplicity: 'single',
    onClose: { execute: () => actions.close() },
    tools: {
      read_skill: {
        description: 'Load the selected Skill instructions into the current request context. A relative path selects a text file inside the same package.',
        inputSchema: readSkillSchema,
        enabled: ({ context }) => context.hasEntries,
        execute: ({ input }) => actions.select({ id: input.skill.id, revision: input.skill.revision,
          ...(input.path === undefined ? {} : { path: input.path }) }),
      },
    },
  });

  function frame(page: SkillsPage) {
    return type.frame(({ ref }) => {
      const entries = ref('skills', page.items.map(({ id, revision }) => ({ id, revision })), { schema: listSchema });
      const rows = page.items.map((item, index) => '- ' + entries.link(item.id, index) + ' · ' + item.source +
        (item.description ? ' · ' + item.description : ''));
      return { context: { hasEntries: rows.length > 0 }, body: ['# Available Skills', ...rows,
        ...(page.unavailable ? ['Office could not verify the current Skill sources. Browse Skills to try again.'] :
          rows.length ? [] : ['No Skills are currently configured for this position or trusted project.']),
        ...(page.selected ? ['Selected file' + ' · ' + page.selected.id + '/' + (page.selected.path ?? 'SKILL.md')] : []),
      ].join('\n') };
    });
  }

  return { type, frame };
}
