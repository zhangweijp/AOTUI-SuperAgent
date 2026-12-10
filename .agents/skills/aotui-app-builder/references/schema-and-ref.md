# Schema Subset & Typed Ref Reference

Exact compile-time and runtime rules enforced by `@aotui/core` and `@aotui/sdk`.

## 1. AOTUI JSON Schema Subset

Default to plain JSON Schema objects with `as const` for TypeScript inference, or pass a `StandardJSONSchemaV1` object whose `~standard.jsonSchema.input({ target: 'draft-2020-12' })` exports within this subset.

### Root `inputSchema` Rules

- Must be a JSON Schema object with `type: 'object'`, `properties` (plain object), and optional `required` (array of declared property names).
- `additionalProperties` may only be `boolean` and defaults to `false` at the root.
- Omit `inputSchema` for zero-parameter tools (defaults to `{ type: 'object', properties: {}, additionalProperties: false }`).

### Supported Nested Keywords

| Schema `type` | Allowed type-specific keywords | Shared keywords |
| --- | --- | --- |
| `string` | `minLength`, `maxLength` | `type`, `description`, `default`, `enum`, `const`, `anyOf` |
| `number`, `integer` | `minimum`, `maximum` | same |
| `object` | `properties`, `required`, `additionalProperties` (`boolean` only) | same |
| `array` | `items` (schema object), `minItems`, `maxItems`; OR tuple form `items: false`, `prefixItems` (non-empty array), matching `minItems` | same |
| `boolean`, `null` | — | same |

- **Nullable shorthand**: `type: ['string', 'null']` (exactly 2 distinct types where one is `'null'`) is automatically normalized by `@aotui/sdk` into `anyOf`.
- **Untyped wildcard**: `{}` (without `type`) is accepted inside nested `inputSchema` property fields to allow any bounded JSON value.
- **Ref root schema rule**: a schema passed to `ref(id, value, { schema })` **cannot** be bare `{}`; its root must declare at least one of `type`, `enum`, `const`, or `anyOf`.
- **Annotations**: `title`, `$comment`, and `examples` are accepted as metadata annotations (and `$schema` on the root must equal `'https://json-schema.org/draft/2020-12/schema'` if present).
- **Export limits**: depth ≤ 24, nodes ≤ 5,000, UTF-8 encoded JSON bytes ≤ 64 KiB.

### Unsupported Keywords (`TOOL_SCHEMA_UNSUPPORTED` / `TOOL_SCHEMA_INVALID`)

| Unsupported keyword / form | Rewrite as |
| --- | --- |
| `$ref`, `$defs`, `definitions` | Share plain TypeScript `const` schema objects and inline them; use `refSlots` / `imports` for runtime Ref object selection |
| `oneOf`, `allOf`, `not` | Use `anyOf` or merge object properties statically in TypeScript |
| `additionalProperties: { ... }` (schema object) | Model dynamic maps as `type: 'array'` of `{ key, value }` entry objects |
| `pattern`, `format` | Validate string format inside `execute()` and return `{ success: false, error: ... }` |
| `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf` | Check numeric constraints inside `execute()` (or use `integer` / inclusive `minimum`/`maximum`) |
| `uniqueItems`, `minProperties`, `maxProperties` | Check uniqueness / property counts inside `execute()` |

## 2. Publishing & Selecting Objects Through `Ref`

Register Refs synchronously inside `Type.frame(({ ref }) => ...)`:

```ts
import { defineViewType, type ArgsOf } from '@aotui/sdk';

const NoteSchema = {
  title: 'Note',
  type: 'object',
  properties: { id: { type: 'string' }, title: { type: 'string' } },
  required: ['id', 'title'],
  additionalProperties: false,
} as const;
const NoteListSchema = { type: 'array', items: NoteSchema } as const;
type Note = { readonly id: string; readonly title: string };
type NotesContext = { notebookId: string };

export function defineNotes(
  inspect: (notebookId: string, selected: readonly Note[], whole?: readonly Note[], message?: string) => void,
) {
  return defineViewType<NotesContext>()({
    name: 'Notes',
    id: 'notes_view',
    multiplicity: 'single',
    tools: {
      inspect: {
        description: 'Inspect selected notes and read the Notes View.',
        inputSchema: {
          type: 'object',
          properties: {
            selected: { type: 'array', items: NoteSchema, maxItems: 50 },
            whole: NoteListSchema,
            message: { type: 'string' },
          },
          required: ['selected'],
          additionalProperties: false,
        } as const,
        execute({ input, context }) {
          inspect(context.notebookId, input.selected, input.whole, input.message);
          return { success: true };
        },
      },
    },
  });
}

// Type helper if needed elsewhere:
export type InspectArgs = ArgsOf<ReturnType<typeof defineNotes>['tools']['inspect']>;
```

### How `ref.link()` Formats Types

- Give reusable schemas an identifier `title` matching `/^[A-Za-z_][A-Za-z0-9_]{0,63}$/` (e.g., `title: 'Note'`).
- Inside `Type.frame(({ ref }) => ...)`:
  - `current.link('Current')` → `[Current](current:Note)`
  - `notes.link('Notes')` → `[Notes](notes:Note[])`
  - `notes.link('Note 1', 0)` → `[Note 1](notes[0]:Note)` (validates that index `0` exists in the array)
- Untitled schemas fall back to structural labels (`string`, `object`, `[number,string]`, `unknown[]`).
- **Anti-hallucination labeling**: use semantic or positional labels like `Note 1` or `Current draft`. Never place truncated IDs (such as 8-char UUID prefixes) in link labels or surrounding prose where the model may mistake them for full IDs.
- **Data boundary**: a selected Ref exposes its entire frozen JSON subtree to the Agent (including via `system-inspect_ref`). Put only public display/selection fields in the Ref, and keep secrets or internal invariants in App closures or private `context`.

### How Callers Address & Pass Refs

The bare address is `<app_id>.<view_id>.<ref_id>` plus optional `.field`, `[index]`, or `["key.with.dot"]` segments, **without** the `:Type` link suffix (max 4,096 UTF-8 bytes, max 44 segments).

- **Native Tool Calling**: place the bare address string at the target position in `args` and list that JSON path (relative to `args`) in `refSlots` (use `[]` when passing no Refs). Core resolves the frozen value from the Turn, verifies the selection and receiving mount, and validates the complete resolved `args` against `inputSchema`:
  - Single object: `{ args: { note: 'journal.notes_view.notes[0]' }, refSlots: ['note'] }`
  - Array of selected elements: `{ args: { selected: ['journal.notes_view.notes[1]', 'journal.notes_view.notes[0]'] }, refSlots: ['selected[0]', 'selected[1]'] }`
  - Entire collection: `{ args: { whole: 'journal.notes_view.notes' }, refSlots: ['whole'] }`
- **Scoped Console (PTC)**: list bare addresses in `imports` (e.g., `['journal.notes_view.notes']`), then pass ordinary values such as `refs.journal.notes_view.notes[0]` directly inside `args`.
- App `execute({ input })` always receives the already-resolved, Schema-validated business values; verify live business membership, ownership, and permissions before mutating state.
