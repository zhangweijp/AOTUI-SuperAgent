import { type MemoryLaunchConfig } from '../model.js';
/**
 * An explicitly configured space can outlive a Desktop. Otherwise use the
 * public Desktop identity, not a guessed Agent identity or a shared global DB.
 */
export declare function resolveMemoryConfig(config: Readonly<Record<string, unknown>> | undefined, desktopId: string): MemoryLaunchConfig;
