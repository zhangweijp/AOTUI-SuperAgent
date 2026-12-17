import { type Disclosure, type EffectiveSearchOptions, type TimeField } from '../model.js';
import { MemoryRepository } from '../storage/repository.js';
import type { VersionedStaticSnapshot } from '@aotui/sdk';
export type SearchEvidence = {
    generation: string;
    pageVersion: number;
    hasMore: boolean;
    loadedCount: number;
};
export type ItemEvidence = {
    id: string;
    membership: number;
    revision: number;
    detail: Disclosure;
};
export type CollectionEvidence = {
    area: 'resident' | 'recall';
    items: readonly ItemEvidence[];
};
export type Evidence = SearchEvidence | CollectionEvidence;
type ActiveItem = {
    id: string;
    detail: Disclosure;
    membership: number;
};
type SearchState = {
    generation: string;
    pageVersion: number;
    options: EffectiveSearchOptions;
    candidates: readonly string[];
    cursor: number;
    loadedIds: string[];
    truncated: boolean;
};
type SessionState = {
    search: SearchState | null;
    recalled: ActiveItem[];
    resident: ActiveItem[];
    nextMembership: number;
};
export type ActiveView = {
    id: string;
    content: string;
    occurredAt?: number;
    summaryKeywords?: readonly string[];
    metadata?: {
        keywords: readonly string[];
        createdAt: number;
        updatedAt: number;
        sources?: readonly string[];
        reason?: string;
    };
};
export type CandidateView = {
    id: string;
    preview: string;
    clipped: boolean;
    matchedKeywords: readonly string[];
    relevantTime?: {
        field: TimeField;
        value?: number;
    };
    resident: boolean;
    recalled: boolean;
    noLongerMatches: boolean;
};
export type RenderSnapshot = {
    vstatic: VersionedStaticSnapshot;
    resident: {
        entries: readonly ActiveView[];
        evidence: CollectionEvidence;
    };
    recall: {
        entries: readonly ActiveView[];
        evidence: CollectionEvidence;
    };
    search: null | {
        options: EffectiveSearchOptions;
        entries: readonly CandidateView[];
        hasMore: boolean;
        truncated: boolean;
        evidence: SearchEvidence;
    };
};
export type Command = 'search' | 'load_more' | 'clear' | 'read' | 'write' | 'update' | 'close_recall' | 'forget' | 'pin' | 'unpin';
type Data = Record<string, string | number | boolean | string[]>;
export type Receipt = {
    success: true;
    data: Data;
} | {
    success: false;
    error: {
        code: string;
        message: string;
    };
    data?: Data;
};
export type Publication = {
    ok: true;
} | {
    ok: false;
    issue: string;
};
type Publish = (snapshot: RenderSnapshot) => Publication;
export declare class MemoryService {
    private readonly repo;
    private readonly measure;
    private state;
    constructor(repo: MemoryRepository, measure?: (snapshot: RenderSnapshot) => number);
    private item;
    private get;
    private nextAvailable;
    private append;
    private collection;
    snapshot(s?: SessionState): RenderSnapshot;
    private checkBudget;
    private searchEvidence;
    private target;
    private changedSearch;
    private apply;
    private safePublish;
    private prepare;
    execute(cmd: Command, input: unknown, evidence: Evidence | undefined, publish: Publish): Receipt;
}
export {};
