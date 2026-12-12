import type { ModelCutoverResult, ModelProfileSummary } from '../../contracts/api';
import type { PendingModelCutover } from '../../stores/ui-preferences';

export const positiveRevision = (value?: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function versionedModelOptions(profiles: ModelProfileSummary[], from?: string) {
  return profiles.flatMap(profile => profile.status === 'valid' && positiveRevision(profile.configurationRevision) &&
    profile.profileId !== from
    ? [{ ...profile, configurationRevision: profile.configurationRevision,
        value: JSON.stringify([profile.profileId, profile.configurationRevision]) }] : []);
}

export function matchesModelCutoverReceipt(draft: PendingModelCutover, result: ModelCutoverResult): boolean {
  return result.agentId === draft.agentId && result.controlRevision === draft.input.expectedControlRevision + 1 &&
    (draft.kind === 'stage'
      ? result.status === 'awaiting_source_approval' && result.modelProfileId === draft.input.modelProfileId
      : result.status === 'restored' && result.modelProfileId !== draft.fromProfileId &&
        (!draft.originalModelProfileId || result.modelProfileId === draft.originalModelProfileId));
}

export function validModelValidationContent(content: string): boolean {
  return !!content.trim() && !content.includes('\0') && new TextEncoder().encode(content).byteLength <= 2048;
}
