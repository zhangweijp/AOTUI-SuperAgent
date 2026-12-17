export type MemoryId = string;
export type Timestamp = number;
export type Disclosure = 'content' | 'full';
export type TimeField = 'createdAt' | 'updatedAt' | 'occurredAt';
export type Sort = 'relevance' | 'newest' | 'oldest';
export type MemoryInput = {
    content: string;
    reason: string;
    keywords: readonly string[];
    occurredAt?: Timestamp;
    sources?: readonly string[];
};
export type Memory = Omit<MemoryInput, 'reason'> & {
    id: MemoryId;
    createdAt: Timestamp;
    updatedAt: Timestamp;
    reason?: string;
};
export type MemoryRecord = Memory & {
    revision: number;
};
export type MemoryPatch = {
    content?: string;
    reason?: string;
    keywords?: readonly string[];
    occurredAt?: Timestamp | null;
    sources?: readonly string[] | null;
};
export type SearchOptions = {
    ids?: readonly MemoryId[];
    query?: string;
    time?: {
        field: TimeField;
        from?: Timestamp;
        to?: Timestamp;
    };
    sort?: Sort;
    limit?: number;
};
export type EffectiveSearchOptions = SearchOptions & {
    query: string;
    sort: Sort;
    limit: number;
};
export type CandidateSet = {
    ids: readonly MemoryId[];
    truncated: boolean;
    options: EffectiveSearchOptions;
};
export type MemoryLaunchConfig = {
    spaceId: string;
    dbPath: string;
};
export declare const limits: {
    readonly content: 2000;
    readonly contentBytes: 8192;
    readonly reason: 512;
    readonly keywords: 24;
    readonly keyword: 80;
    readonly sources: 8;
    readonly source: 256;
    readonly query: 256;
    readonly cues: 64;
    readonly page: 5;
    readonly maxPage: 20;
    readonly candidates: 50;
    readonly batch: 20;
    readonly recall: 20;
    readonly recallBytes: number;
    readonly resident: 10;
    readonly residentBytes: 4096;
    readonly residentFullBytes: 8192;
    readonly frameBytes: 65536;
    readonly preview: 160;
};
export type ErrorCode = 'MEMORY_INVALID_INPUT' | 'MEMORY_UNAVAILABLE' | 'MEMORY_TARGET_STALE' | 'MEMORY_SEARCH_STALE' | 'MEMORY_NO_MORE' | 'MEMORY_CAPACITY' | 'MEMORY_SPACE_BUSY' | 'MEMORY_STORAGE_ERROR' | 'MEMORY_PROJECTION_FAILED';
export declare class MemoryError extends Error {
    readonly code: ErrorCode;
    constructor(code: ErrorCode, message: string);
}
export declare function fail(code: ErrorCode, message: string): never;
export declare function invalid(message: string): never;
export declare const normalize: (s: string) => string;
export declare function object(value: unknown, allowed: readonly string[]): Record<string, unknown>;
export declare function memoryId(value: unknown): MemoryId;
export declare function memoryIds(value: unknown): MemoryId[];
export declare function inputMemory(value: unknown): MemoryInput;
export declare function inputPatch(value: unknown): MemoryPatch;
export declare function searchOptions(value: unknown): EffectiveSearchOptions;
export declare function disclosure(value: unknown): Disclosure | undefined;
export declare function parseConfig(value: unknown): MemoryLaunchConfig;
