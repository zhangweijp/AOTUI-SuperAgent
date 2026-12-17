---
name: aotui-app-builder
description: Use when designing, implementing, packaging, or debugging an AOTUI application with @aotui/sdk, especially progressive disclosure, CQRS Views and receipts, ViewType tools and frozen page context, onClose disappearance handling, and typed Ref selection with refSlots.
---

# AOTUI App Builder

Build applications for LLM Agent use with `@aotui/sdk`. App source imports only `@aotui/sdk` (never `@aotui/runtime`). Views present current state as XML-wrapped Markdown; Tools are CQRS commands returning concise `ToolResult` receipts; previous dynamic View snapshots are replaced on the next Turn.

- Schema subset, `$ref` replacement, and typed `Ref` / `refSlots` details: [Schema & Ref Reference](references/schema-and-ref.md)
- Verification harness with `@aotui/runtime`: [Testing with @aotui/runtime](references/testing-with-runtime.md)

## 1. Core Design Principles

### View Disappearance = Physical Forgetting

**Removal from a Projection is physical forgetting, not model hallucination.** When the next Turn replaces, collapses, omits, or closes a dynamic View body, those tokens are physically absent from `Messages`. Losing evidence a later step still needs breaks continuous reasoning across turns—so every View must have intentional exit semantics.

| Exit pattern | When it is valid | How to design it |
| --- | --- | --- |
| **Intentional supersession** | The Agent's new action already implies prior content was evaluated or replaced (e.g. a new `search` query replaces unhelpful candidates; an edit replaces stale file text). | Overwrite the slot cleanly. For same-query pagination (`load_more`), prefer appending or letting the Agent promote useful items to a separate View before replacing earlier pages. |
| **Semantic deletion** | Removal itself is the requested business outcome (e.g. `forget` a memory, `delete_file`). | Remove the item/page from the next committed Frame after the business delete succeeds. |
| **Managed cleanup (default)** | The View holds an open work item or recalled set (e.g. `FileDetail`, `PlanDetail`, `RecalledMemories`), or you are unsure how the Agent should clear it. | **Do not build custom `close_*` / cleanup Tools.** Rely on Host `system-collapse_view` (reversible placeholder with `note`, restored via `system-expand_view`) and declare `onClose` so Host `system-close_view` enforces a non-empty `retained_note` before removal. |
| **External / budget loss** | External deletion, exited process, or Host budget omission (not initiated by the Agent). | Never vanish silently—keep an explicit status/marker (e.g. missing path, exit code, or Host budget `hint`) so the Agent knows what disappeared and how to recover. |

- **Critical `onClose` contract**: `retained_note` is validated by the Host and recorded in conversation history for the Agent—it is **never** passed to `onClose.execute`. `onClose.execute` takes only `({ context })` (contextual ViewType) or `()` (ordinary ViewType), and supports optional `enabled`.
- **Never auto-close or silently truncate**: mutating or completing work should refresh the View rather than auto-closing it (let the Agent decide when to close/collapse); if output is bounded (e.g. log tail or page window), explicitly show how much is hidden and which Tool/parameter expands it.

### Progressive Disclosure

- **Bind Tools to the ViewType that owns the object**, not to a permanent Home/Root View (e.g., `edit` belongs on `NoteDetail`, not `Notes`; `read` belongs on `SearchResults`, not `MemoryHome`). Tools appear only when matching Views are open.
- **Reveal depth on demand**: show lightweight lists/summaries first, then open Detail Views or expand detail depth only when requested.
- **Gate per-instance availability with `enabled({ context })`**: hide operations invalid for a page's current state (e.g., read-only notes hide `edit`), while still re-checking live state inside `execute()`.
- **Deduplicate across multiple pages**: `multiplicity: 'multiple'` exposes one shared Tool Schema for any number of open pages, routed by XML `view_id`.

### CQRS & 4-Place Information Architecture

| Surface | Owns | Must NOT contain |
| --- | --- | --- |
| **AOTUI System Instructions** (framework) | Generic View, Tool, `Ref`, `refSlots`, Native & Console rules | Domain workflow or App state |
| **App Root View** | What the App does, normal workflow, relevant ViewTypes & Tools, local Ref names & recovery, where to inspect updated state | Generic AOTUI `Ref`/`refSlots`/Console tutorials |
| **Data Views** | What is true now (current Markdown state + typed Ref links) | Generic framework guides or stale history |
| **Tool Descriptions** | Business action, target, effect, constraints (business How) | Generic invocation syntax or Ref tutorials |
| **Tool Receipts (`ToolResult`)** | Short execution facts, IDs, errors & recovery hints | Duplicated View body content |

Keep Root instructions in English unless the App requires another language. Do not hide required IDs in prose or print truncated UUIDs as Ref labels.

## 2. Minimal End-to-End App Skeleton

```ts
import { createApp, defineViewType, type ToolResult } from '@aotui/sdk';

const NoteSchema = {
  title: 'Note',
  type: 'object',
  properties: { id: { type: 'string' }, title: { type: 'string' }, writable: { type: 'boolean' } },
  required: ['id', 'title', 'writable'],
  additionalProperties: false,
} as const;
const NoteListSchema = { type: 'array', items: NoteSchema } as const;

type NoteRecord = { id: string; title: string; text: string; version: number; writable: boolean };
type NoteContext = { id: string; version: number; writable: boolean };

export default createApp({
  app_name: 'notes',
  initialize(app) {
    const folder = typeof app.launchConfig?.folder === 'string' ? app.launchConfig.folder : 'default';
    const notes = new Map<string, NoteRecord>([
      ['n1', { id: 'n1', title: 'Welcome', text: 'Initial draft.', version: 1, writable: true }],
    ]);
    const openIds = new Set<string>();
    const timer = setInterval(() => { /* background sync, if any */ }, 60_000);
    app.registerLifecycle({ close() { clearInterval(timer); } });
    app.signal.addEventListener('abort', () => clearInterval(timer), { once: true });

    const RootType = defineViewType({
      name: 'Root',
      id: 'root',
      staticText: [
        '# Notes',
        `Workspace: ${folder}.`,
        '1. Inspect `notes` and open a page with `open_note` (passing a `Note` Ref from `items`).',
        '2. Edit an open `note_detail` page using its XML `view_id` and inspect the updated View.',
        '3. Close finished `note_detail` pages via the Host page-close action.',
      ].join('\n'),
    });

    const NotesType = defineViewType({
      name: 'Notes',
      id: 'notes',
      multiplicity: 'single',
      tools: {
        open_note: {
          description: 'Open a NoteDetail page for the selected note.',
          inputSchema: { type: 'object', properties: { note: NoteSchema }, required: ['note'] } as const,
          execute({ input }): ToolResult {
            const target = notes.get(input.note.id);
            if (!target) return { success: false, error: { code: 'NOTE_NOT_FOUND', message: 'Note does not exist.' } };
            const existingId = app.readViewId(NoteDetailType, target.id);
            if (existingId !== undefined) return { success: true, data: { view_id: existingId } };
            const nextOpen = new Set(openIds).add(target.id);
            const result = publish(nextOpen);
            if (!result.ok) return { success: false, error: { code: result.issue.code, message: result.issue.message } };
            openIds.add(target.id);
            const viewId = result.viewId(NoteDetailType, target.id);
            return viewId === undefined ? { success: true } : { success: true, data: { view_id: viewId } };
          },
        },
      },
    });

    const NoteDetailType = defineViewType<NoteContext>()({
      name: 'NoteDetail',
      idPrefix: 'note',
      multiplicity: 'multiple',
      onClose: {
        execute({ context }): ToolResult {
          const nextOpen = new Set(openIds);
          nextOpen.delete(context.id);
          const result = publish(nextOpen);
          if (!result.ok) return { success: false, error: { code: result.issue.code, message: result.issue.message } };
          openIds.delete(context.id);
          return { success: true };
        },
      },
      tools: {
        edit: {
          description: 'Replace the note body text.',
          inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } as const,
          enabled: ({ context }) => context.writable,
          execute({ input, context }): ToolResult {
            const current = notes.get(context.id);
            if (!current) return { success: false, error: { code: 'NOTE_NOT_FOUND', message: 'Note was deleted.' } };
            if (!current.writable) return { success: false, error: { code: 'NOTE_READONLY', message: 'Note is read-only.' } };
            if (current.version !== context.version) {
              return { success: false, error: { code: 'NOTE_CONFLICT', message: 'Note changed; inspect the latest View.' } };
            }
            notes.set(context.id, { ...current, text: input.text, version: current.version + 1 });
            const result = publish();
            if (!result.ok) return { success: true, data: { projection: 'failed', issue: result.issue.code } };
            app.requestAttention();
            return { success: true, data: { version: current.version + 1 } };
          },
        },
      },
    });

    app.defineViewTypes([RootType, NotesType, NoteDetailType]);

    function publish(visibleIds: ReadonlySet<string> = openIds) {
      return app.publish(() => [
        RootType.frame(),
        NotesType.frame(({ ref }) => {
          const list = [...notes.values()].map(({ id, title, writable }) => ({ id, title, writable }));
          const items = ref('items', list, { schema: NoteListSchema });
          const lines = list.map((item, idx) => `- ${items.link(`Note ${idx + 1}: ${item.title}`, idx)}`);
          return { body: `## Notes\n\n${items.link('All notes')}\n\n${lines.join('\n')}` };
        }),
        ...[...visibleIds].flatMap(id => {
          const note = notes.get(id);
          return note ? [NoteDetailType.frame({
            key: note.id,
            name: note.title,
            body: `## ${note.title}\n\n\`\`\`\n${note.text}\n\`\`\``,
            context: { id: note.id, version: note.version, writable: note.writable },
          })] : [];
        }),
      ]);
    }

    const first = publish();
    if (!first.ok) throw first.cause ?? new Error(first.issue.message);
  },
});
```

## 3. API & Contract Quick Reference

### `AppAuthorContext` (`initialize(app)`)

`initialize(app)` must return `void` (or `Promise<void>`); returning any value throws `APP_INVALID_INSTANCE`. Call `app.defineViewTypes([...])` once inside `initialize`.

| Member | Role |
| --- | --- |
| `appId`, `desktopId` | Runtime-assigned App ID and Host Desktop ID |
| `launchConfig` | Optional Host-provided JSON configuration (`app.launchConfig?.<key>`) |
| `signal` | `AbortSignal` aborted when the App is stopping |
| `defineViewTypes(types)` | Register all `ViewType` definitions once per App instance |
| `registerLifecycle({ close?, onDiagnostic? })` | Join saves / release resources on shutdown; observe execution diagnostics |
| `publish(build)` | Synchronously commit a complete `readonly ViewFrame[]` and return `PublishResult` |
| `readViewId(Type, key?)` | Query the current healthy local Frame's XML `view_id` (`key` required for `multiple`) |
| `requestAttention(payload?)` | Signal the Host when current state warrants Agent attention. Older v9 peers receive the bare signal |

### ViewType Modes

The model receives dynamic pages as `<view>` and read-only pages as `<static_view>`. Only versioned static pages carry `version`. Use dynamic page IDs for Tool routing.

| Mode | Declaration | `id` / `idPrefix` | `key` in `frame()` | `context` | Routing |
| --- | --- | --- | --- | --- | --- |
| **Static** | `defineViewType({ name, id?, staticText })` | Optional `id` (default `name`) | None (`Type.frame()`) | Forbidden | No tools or `onClose` |
| **Single** | `defineViewType({ name, id?, multiplicity: 'single', ... })` | Optional `id`; **no** `idPrefix` | Optional (changing `key` replaces opening under same `id`) | Only with `<Ctx>()` | Framework selects page |
| **Multiple** | `defineViewType({ name, idPrefix?, multiplicity: 'multiple', ... })` | Optional `idPrefix`; **no** `id` | **Required** non-empty string (keep stable across renames) | Only with `<Ctx>()` | Caller passes XML `view_id` |

- `defineViewType<Context>()({...})` **must** declare at least one Tool or `onClose`, and every Frame for it **must** pass plain JSON `context` (copied and deeply frozen at Commit for `enabled`, `execute`, and `onClose.execute`).
- Ordinary `defineViewType({...})` omits `context` from Frames and uses zero-argument `enabled()` / `onClose.execute()`.

### Naming, Schema & Ref Limits

- **Identifiers (no hyphens `-`)**: `app_name`, `id`, `idPrefix` match `[A-Za-z0-9_]+` with at least one letter or `_`; `ViewType.name` matches `[A-Za-z0-9_]+` with at least one ASCII letter; `toolName` matches `[A-Za-z0-9_]+`; `refId` matches `[A-Za-z_][A-Za-z0-9_]*` (unique per Frame); Ref schema `title` matches `[A-Za-z_][A-Za-z0-9_]{0,63}`.
- **Native tool alias**: `appId-viewType-toolName` must be **≤ 64 characters**.
- **Schemas**: default to plain JSON Schema with `as const` (or Standard JSON Schema v1 exporting `draft-2020-12`). JSON Schema `$ref`/`$defs` are **not supported** — share reusable TypeScript `const` schema objects instead, and let the Agent select published objects at call time via `refSlots` (Native) or `imports` (Console) against ordinary business Schemas.
- **Forbidden Schema keywords (`TOOL_SCHEMA_UNSUPPORTED`)**: `pattern`, `format`, `oneOf`, `allOf`, `not`, `$ref`, `$defs`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`, `uniqueItems`, `minProperties`, `maxProperties`, and object-valued `additionalProperties` (only boolean is allowed; root defaults to `additionalProperties: false`).
- **Ref safety**: publish Refs inside the synchronous `Type.frame(({ ref }) => ...)` callback; never print truncated UUIDs in link labels (`[Note 1](notes[0]:Note)` is safe); keep private/sensitive fields in closure state or private `context`, never in published Refs.

## 4. Concurrency, Commit Discipline & Long-Running Work

- **`enabled()` vs. live re-checks**: `enabled({ context })` controls only whether a Tool is projected in that Frame. Publishing `enabled: false` later does **not** retract calls already issued from an earlier adopted Turn to the same `viewInstanceId` (Core only rejects calls after the opening closes/reopens). Always re-check live permissions, ownership, and versions inside `execute()` and `onClose.execute()`.
- **Synchronous `app.publish()` & failure handling**:
  - Require the first Commit in `initialize` to succeed. A failed Commit keeps prior opening identities intact and causes the next Runtime sample to report a projection fault.
  - For tentative opens/closes, compute the next navigation locally, call `app.publish()`, and commit the local navigation only when `result.ok`. On `SNAPSHOT_CAPACITY`, recover with a valid complete Frame or explain what needs to shrink.
  - If a durable write already succeeded and a subsequent `publish()` fails, return `{ success: true, data: { projection: 'failed', issue: result.issue.code } }` and repair the projection from live state — never report the write as failed.
- **Attention**. Publish the authorized page before signaling. A negotiated payload has `event`, `summary` and optional `details`, `hint` and `priority` within 1 KiB of JSON. Runtime supplies the App identity and acceptance time. For reliable delivery across restart, durably store the original notification and use the immediate signal to prompt a read. The recipient prepares the original page and its typed Ref under current authorization.
- **Single active operation & background jobs**: an App admits one active business operation at a time. For long-running work needing interim updates or cancellation, confirm start, publish the running state, return a start receipt (do not await completion in `execute()`), update Views from background callbacks, call `app.requestAttention()` only when warranted, expose cancellation as a Tool, and stop/drain work on `app.signal` + `registerLifecycle({ close })`. Start receipt ≠ completion; cancel request ≠ confirmed termination.
- **`ToolResult` & Markdown**: return `{ success: true, data?: JsonObject }` or `{ success: false, error: { code, message, context? }, data?: JsonObject }`. Submit raw Markdown in `body` (use code fences for exact file/patch/log text); Runtime escapes XML once.
- **Persistence**: the App owns its own storage using `app.launchConfig` and `app.desktopId`; confirm saves before returning completion receipts and close/flush in `registerLifecycle({ close })`.

## 5. Packaging & Verification

1. Set `version`, `description`, `main` (and optional `types`) at the top level of `package.json`, and set `aotui: { app_name, whatItIs?, whenToUse? }` matching `createApp({ app_name })`.
2. Build the App first so `main` (and `types` if declared) exist on disk, then run `generate-aoapp <app-dir>` to write `aoapp.json`.
3. Verify against matching built `@aotui/sdk` and `@aotui/runtime` packages (see [Testing with @aotui/runtime](references/testing-with-runtime.md)): cover View activation/closure, progressive disclosure, `enabled` + stale-Turn live re-checks, valid & invalid `Ref` / `refSlots`, optional field omission, ordering/duplicates, `SNAPSHOT_CAPACITY`, and clean `runtime.beginClose()` shutdown.

## 6. Common Pitfalls

| Don't | Do instead |
| --- | --- |
| Use hyphens in `app_name`, `ViewType.name`, `id`, `idPrefix`, or `toolName` | Use ASCII letters, digits, and underscores (`notes_app`, `note_detail`) |
| Use `$ref`, `$defs`, `format`, `pattern`, `oneOf`, or object `additionalProperties` | Share TS `const` schemas; stick to the supported AOTUI subset |
| Skip live state/version checks in `execute()` because `enabled()` checked `context` | Re-check live state, ownership, permissions, and version inside `execute()` |
| Expect `retained_note` in `onClose.execute`, or invent custom `close_*` / cleanup Tools when unsure how the Agent should clear a View | Declare `onClose` (receiving only `{ context }` or nothing) and rely on `system-close_view` / `system-collapse_view` |
| Auto-close a View after an edit/command, overwrite page 1 during `load_more`, or silently truncate logs/lists | Keep updated state visible until the Agent closes/collapses it; append or promote items before replacing; always display hidden counts and expansion controls |
| Return an object from `initialize(app)` or omit tools + `onClose` on `<Ctx>()` | Return `void`; declare at least one Tool or `onClose` on contextual ViewTypes |
| Put generic Ref/Native/PTC guides in Root or full View text in `ToolResult` | Explain domain workflow in Root; keep receipts short and state in Views |
| Print truncated UUIDs in Ref link labels or put secrets in published Refs | Use positional/semantic labels (`Note 1`) and keep secrets in closure or `context` |
| Import `@aotui/runtime` in App source code | Import only `@aotui/sdk` in App source; use `@aotui/runtime` only in tests/hosts |
