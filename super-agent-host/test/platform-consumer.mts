import type { SnapshotEvidence } from '@aotui/core';
import { supportsManagedNativeProvider, type AgentDriver, type SourceContribution } from '@aotui/agent-driver';
import type { SemanticAOTUIDrivenSource } from '@aotui/agent-driver-adapter';
import { createRuntime } from '@aotui/runtime';
import type { OfficeService, OfficeWorkerBinding, AppReleaseProof } from '@aotui/office-app/service';

// Compile a Host consumer through the public package names with every declaration checked.
export const nativeCapability: (providerId: string) => boolean = supportsManagedNativeProvider;

export async function inspectOfficeInput(source: SemanticAOTUIDrivenSource, evidence: SourceContribution, office: OfficeService,
  bindingId: string, requestIds: readonly string[]) {
  const captured = source.inspectContribution(evidence);
  for (const member of captured?.samples ?? []) {
    const sample: SnapshotEvidence = member.sample;
    const published = await office.readPublishedAttention({ bindingId, runtimeInstanceId: member.target.instanceId, requestIds });
    if (published?.sourceEpoch === sample.sourceEpoch && member.status === 'observed') return published.requestIds;
  }
  return [];
}

export async function verifyColdLifecycle(driver: AgentDriver, runtime: ReturnType<typeof createRuntime>, office: OfficeService,
  binding: OfficeWorkerBinding, formerGrant: string, proof: AppReleaseProof) {
  const drained = await driver.closeAndDrain({ timeoutMs: 1000 });
  const recovery = runtime.retryExecutionFacts();
  await office.onAppInstanceReleased(proof);
  await office.restoreInstallation(binding, formerGrant);
  return { drained, recovery };
}
