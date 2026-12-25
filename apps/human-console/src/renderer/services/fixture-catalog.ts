import type { CatalogModel, ModelProfileSummary, ModelProvider } from '../contracts/api';
import fixtureCatalog from './fixture-catalog.generated.json';

// Generated from the public Host directory by scripts/generate-console-fixture-catalog.mjs.
// Discovery stays offline even if a user pastes a key in a preview window.
type ModelDefaults = Pick<ModelProfileSummary, 'reasoningLevels' | 'defaultEffort'>;
export const { entries: fixtureModelProviders, models: fixtureCatalogByRoute, defaults } = fixtureCatalog as {
  entries: ModelProvider[];
  models: Record<string, CatalogModel[]>;
  defaults: Record<string, Record<string, ModelDefaults>>;
};
export const fixtureRoutes = new Map(fixtureModelProviders.flatMap(p => p.routes.map(r => [r.id, r] as const)));
