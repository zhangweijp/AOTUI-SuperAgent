import { createApp, defineViewType } from '@aotui/sdk';
import { resolveMemoryConfig } from './storage/config.js';
import { MemoryRepository } from './storage/repository.js';
import { MemoryService } from './service/memory-service.js';
import { HOME_BODY, renderCollection, renderEditableCollection, renderSearch, measureProjection, publishedMemories } from './ui/presentation.js';
import { SearchSchema, ReadSchema, WriteSchema, UpdateSchema, MemorySelectionSchema, MemoriesSelectionSchema, UnpinSchema, PublishedMemoryListSchema } from './ui/schemas.js';
export default createApp({
    app_name: 'memory',
    capabilities: ['versioned-static-view', 'editableText', 'editableLineNumbers'], requires: ['versioned-static-view'],
    initialize(app) {
        let repo;
        app.registerLifecycle({ close() { repo?.close(); repo = undefined; } });
        repo = new MemoryRepository(resolveMemoryConfig(app.launchConfig, app.desktopId));
        const service = new MemoryService(repo, measureProjection);
        const run = (cmd, input, evidence) => service.execute(cmd, input, evidence, publish);
        const selectedIds = (memories) => memories.map(m => m.id);
        function read(input, context) {
            return run('read', { ids: selectedIds(input.memories), ...(input.detail === undefined ? {} : { detail: input.detail }) }, context);
        }
        const Home = defineViewType({
            name: 'MemoryHome', id: 'home', multiplicity: 'single',
            tools: {
                search: { description: 'Find stored memories by keyword, exact IDs, or time (Unix epoch milliseconds). Query terms use OR; ID and time filters apply together. Replaces search results only. Narrow noisy queries.', inputSchema: SearchSchema, execute: ({ input }) => run('search', input) },
                write: { description: 'Create a persistent memory with content, why it is worth keeping, retrieval keywords, optional occurrence time (Unix epoch milliseconds) and sources. Returns its ID; does not recall or pin.', inputSchema: WriteSchema, execute: ({ input }) => run('write', input) }
            }
        });
        const Search = defineViewType()({
            name: 'SearchResults', id: 'search', multiplicity: 'single',
            tools: {
                read: { description: 'Recall selected candidates from the current Search Results. New memories enter Recall; already active memories stay in their current collection. Set detail=full to reveal extra metadata or detail=content to hide it. Omitting detail preserves existing disclosure and defaults new recalls to content.', inputSchema: ReadSchema, enabled: ({ context }) => context.loadedCount > 0, execute: ({ input, context }) => read(input, context) },
                load_more: { description: 'Append the next available candidates to the current search. Preserves previously loaded candidates. Available only while more candidates remain.', enabled: ({ context }) => context.hasMore, execute: ({ input, context }) => run('load_more', input, context) },
                clear: { description: 'Release the current search results. Does not remove recalled, resident, or stored memories.', execute: ({ input, context }) => run('clear', input, context) }
            }
        });
        const readDescription = 'Change the disclosure depth of selected memories in this collection. Set detail=full to reveal extra metadata or detail=content to hide it. Omitting detail preserves current disclosure. Does not add memories or change membership or storage.';
        const updateDescription = 'Modify the specified fields of a memory selected from this View. Unspecified fields remain unchanged; the new content replaces the previous visible version. Occurrence time is Unix epoch milliseconds. Use null to remove optional occurrence time or sources.';
        const forgetDescription = 'Permanently delete a memory selected from this View, including its stored record and associated memberships. This deletes only the selected record; it does not remove copies of the same knowledge in other records or independent conversation history, and is not temporary release.';
        const editContent = ({ input, context, editContext }) => run('update', { id: editContext.memoryId, patch: { content: input.newText } }, context);
        const Resident = defineViewType()({
            name: 'ResidentMemories', id: 'resident', multiplicity: 'single',
            editableTexts: { content: { onEditText: editContent } },
            tools: {
                read: { description: readDescription, inputSchema: ReadSchema, execute: ({ input, context }) => read(input, context) },
                update: { description: updateDescription, inputSchema: UpdateSchema, execute: ({ input, context }) => run('update', { id: input.memory.id, patch: input.patch }, context) },
                unpin: { description: 'Remove selected memories from persistent resident membership without deleting stored records. By default (keepRecalled=true), moves them into RecalledMemories with their current disclosure depth so they remain visible for the current task. Set keepRecalled=false only to immediately drop them from active context without keeping them in RecalledMemories.', inputSchema: UnpinSchema, execute: ({ input, context }) => run('unpin', { ids: selectedIds(input.memories), ...(input.keepRecalled === undefined ? {} : { keepRecalled: input.keepRecalled }) }, context) },
                forget: { description: forgetDescription, inputSchema: MemorySelectionSchema, execute: ({ input, context }) => run('forget', { id: input.memory.id }, context) }
            }
        });
        const Recall = defineViewType()({
            name: 'RecalledMemories', id: 'recall', multiplicity: 'single',
            editableTexts: { content: { onEditText: editContent } },
            onClose: { execute: ({ context }) => run('close_recall', {}, context) },
            tools: {
                read: { description: readDescription, inputSchema: ReadSchema, execute: ({ input, context }) => read(input, context) },
                update: { description: updateDescription, inputSchema: UpdateSchema, execute: ({ input, context }) => run('update', { id: input.memory.id, patch: input.patch }, context) },
                forget: { description: forgetDescription, inputSchema: MemorySelectionSchema, execute: ({ input, context }) => run('forget', { id: input.memory.id }, context) },
                pin: { description: 'Move selected recalled memories into persistent resident membership. Preserves their current disclosure depth.', inputSchema: MemoriesSelectionSchema, execute: ({ input, context }) => run('pin', { ids: selectedIds(input.memories) }, context) }
            }
        });
        app.defineViewTypes([Home, Resident, Search, Recall]);
        function publish(s) {
            const result = app.publish(() => {
                const frames = [Home.frame({ body: HOME_BODY })];
                if (s.resident.entries.length)
                    frames.push(Resident.frame(({ ref, editableText }) => {
                        const residentMemo = ref('residentMemo', publishedMemories(s.resident.entries), { schema: PublishedMemoryListSchema });
                        const body = app.capabilities.includes('editableText')
                            ? renderEditableCollection('resident', s.resident.entries, residentMemo.link, memory => editableText.content(memory.content, { editContext: { memoryId: memory.id }, lineNumbers: true }))
                            : renderCollection('resident', s.resident.entries, residentMemo.link);
                        return { body, context: s.resident.evidence };
                    }));
                if (s.search) {
                    const q = s.search;
                    frames.push(Search.frame(({ ref }) => {
                        const results = ref('results', publishedMemories(q.entries), { schema: PublishedMemoryListSchema });
                        return { key: q.evidence.generation, body: renderSearch(q, results.link), context: q.evidence };
                    }));
                }
                if (s.recall.entries.length)
                    frames.push(Recall.frame(({ ref, editableText }) => {
                        const recalledMemo = ref('recalledMemo', publishedMemories(s.recall.entries), { schema: PublishedMemoryListSchema });
                        const body = app.capabilities.includes('editableText')
                            ? renderEditableCollection('recall', s.recall.entries, recalledMemo.link, memory => editableText.content(memory.content, { editContext: { memoryId: memory.id }, lineNumbers: true }))
                            : renderCollection('recall', s.recall.entries, recalledMemo.link);
                        return { body, context: s.recall.evidence };
                    }));
                return { views: frames, vstatic: s.vstatic };
            });
            return result.ok ? { ok: true } : { ok: false, issue: result.issue.code };
        }
        const first = publish(service.snapshot());
        if (!first.ok)
            throw new Error('Unable to publish initial memory frame: ' + first.issue);
    }
});
