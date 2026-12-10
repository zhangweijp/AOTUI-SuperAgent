import { type EffectiveSearchOptions } from '../model.js';
export declare const segment: (s: string) => string[];
export declare const indexText: (s: string) => string;
export declare const indexProfile: string;
export declare function queryPlan(query: string): {
    full: string;
    terms: string[];
    cues: string[];
    match: string;
};
export declare function searchFilter(options: EffectiveSearchOptions): {
    sql: string;
    params: (string | number)[];
};
export declare function timeOrder(options: EffectiveSearchOptions): string;
export declare function matchedKeywords(keys: readonly string[], query: string): string[];
export declare function fuse(exact: readonly string[], fts: readonly string[]): string[];
