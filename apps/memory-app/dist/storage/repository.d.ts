import { type MemoryRecord, type MemoryInput, type MemoryPatch, type MemoryLaunchConfig, type EffectiveSearchOptions, type CandidateSet } from '../model.js';
import { type ResidentFact } from '../ui/presentation.js';
export declare class MemoryRepository {
    private readonly clock;
    private readonly db;
    constructor(config: MemoryLaunchConfig, clock?: () => number);
    transaction<T>(fn: () => T): T;
    private requireTransaction;
    private row;
    get(id: string): MemoryRecord | undefined;
    getMany(ids: readonly string[]): MemoryRecord[];
    private index;
    private unindex;
    insert(input: MemoryInput): MemoryRecord;
    private checkedRow;
    update(id: string, expectedRevision: number, patch: MemoryPatch): MemoryRecord;
    delete(id: string, expectedRevision: number): void;
    residentFacts(): ResidentFact[];
    residentRevision(): number;
    advanceResidentRevision(): void;
    listResidentIds(): string[];
    addResident(ids: readonly string[]): void;
    removeResident(ids: readonly string[]): void;
    matchedKeywords(m: MemoryRecord, options: EffectiveSearchOptions): string[];
    private where;
    matches(id: string, options: EffectiveSearchOptions): boolean;
    searchCandidates(options: EffectiveSearchOptions): CandidateSet;
    close(): void;
}
