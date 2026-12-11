import { limits } from '../model.js';
const id = { type: 'string', minLength: 1, maxLength: 64 };
const ids = { type: 'array', items: id, minItems: 1, maxItems: limits.batch };
const timestamp = { type: 'integer', description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.', minimum: -8640000000000000, maximum: 8640000000000000 };
const text = { type: 'string', minLength: 1, maxLength: limits.content };
const reason = { type: 'string', minLength: 1, maxLength: limits.reason, description: 'Why this memory is worth keeping for future work.' };
const keywords = { type: 'array', items: { type: 'string', minLength: 1, maxLength: limits.keyword }, minItems: 1, maxItems: limits.keywords };
const sources = { type: 'array', items: { type: 'string', minLength: 1, maxLength: limits.source }, maxItems: limits.sources };
const nullValue = { type: 'null' };
// One truthful, minimal model-facing object; only currently disclosed fields are published.
export const PublishedMemorySchema = {
    title: 'Memory', type: 'object', properties: {
        id, preview: { type: 'string', maxLength: limits.preview }, content: text,
        occurredAt: timestamp, createdAt: timestamp, updatedAt: timestamp, keywords, sources, reason
    }, required: ['id'], additionalProperties: false
};
export const PublishedMemoryListSchema = { type: 'array', items: PublishedMemorySchema, maxItems: limits.candidates };
const memories = { type: 'array', items: PublishedMemorySchema, minItems: 1, maxItems: limits.batch };
export const SearchSchema = {
    type: 'object', properties: {
        ids, query: { type: 'string', maxLength: limits.query },
        time: { type: 'object', properties: { field: { type: 'string', enum: ['createdAt', 'updatedAt', 'occurredAt'] }, from: timestamp, to: timestamp }, required: ['field'], additionalProperties: false },
        sort: { type: 'string', enum: ['relevance', 'newest', 'oldest'] },
        limit: { type: 'integer', minimum: 1, maximum: limits.maxPage }
    }, additionalProperties: false
};
export const ReadSchema = { type: 'object', properties: { memories, detail: { type: 'string', enum: ['content', 'full'] } }, required: ['memories'], additionalProperties: false };
export const WriteSchema = { type: 'object', properties: { content: text, reason, keywords, occurredAt: timestamp, sources }, required: ['content', 'reason', 'keywords'], additionalProperties: false };
export const UpdateSchema = { type: 'object', properties: { memory: PublishedMemorySchema, patch: { type: 'object', properties: {
                content: text, reason, keywords, occurredAt: { anyOf: [timestamp, nullValue] }, sources: { anyOf: [sources, nullValue] }
            }, additionalProperties: false } }, required: ['memory', 'patch'], additionalProperties: false };
export const MemorySelectionSchema = { type: 'object', properties: { memory: PublishedMemorySchema }, required: ['memory'], additionalProperties: false };
export const MemoriesSelectionSchema = { type: 'object', properties: { memories }, required: ['memories'], additionalProperties: false };
export const UnpinSchema = { type: 'object', properties: { memories, keepRecalled: { type: 'boolean', description: 'Controls what happens to unpinned memories in active context (stored records are never deleted). Defaults to true: moves them into RecalledMemories so they remain visible for the current task. Set to false only to drop them from active context immediately without moving them to RecalledMemories.' } }, required: ['memories'], additionalProperties: false };
