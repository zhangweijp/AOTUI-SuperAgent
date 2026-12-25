import { createHash } from 'node:crypto';

// Only a digest of the non-conversation fields and a scalar cost enter the
// settlement. The actual prompt, tool definitions and credentials stay out.
export function measureConversation(encoded) {
  const { messages, input, contents, ...header } = encoded;
  const surface = messages ?? input ?? contents;
  if (!Array.isArray(surface)) return;
  const system = surface.filter(m => m?.role === 'system' || m?.role === 'developer');
  const envelope = JSON.stringify([header,system]);
  const text = JSON.stringify(encoded);
  // Attachments have route-dependent costs. Leave them on the original path.
  if (/"(?:inlineData|fileData|image_url|audio_url|input_audio|file_id|file_data)":|"type":"(?:image|document|input_image|input_file|input_audio|file)"/.test(text)) return;
  // Approximate the change in text density, not a provider tokenizer. Charge
  // non-ASCII text more than the Harness's four characters per token.
  const estimated = Math.ceil(text.length / 4 + (Buffer.byteLength(text) - text.length) * .625);
  return { headerDigest:createHash('sha256').update(envelope).digest('hex'), estimated };
}

export function previousCommittedAttempt(store, session, agent, profile) {
  if (!session.sourceRequestId) return;
  const request = store.getModelRequest(session.sourceRequestId);
  if (!request?.runId || request.agentId !== agent.agentId || request.sessionId !== session.sessionId ||
      request.status !== 'accepted' || request.purpose !== 'business' || request.mode !== 'normal' ||
      request.modelProfileId !== profile.profileId || request.profileRevision !== profile.revision ||
      request.controlRevision !== agent.controlRevision || request.checkpointId !== session.activeCheckpointId ||
      request.originalPublicationSeq + 1 !== session.publicationSeq) return;
  const run = store.getRunSettlement(agent.agentId,request.runId,request.hostEpoch);
  if (!run || run.permitId !== request.permitId || !Array.isArray(run.attempts) ||
      !['normal-final','tool-round'].includes(run.kind)) return;
  const sent = run.attempts.find(item => item.acceptance === 'committed' && item.transport === 'attempted' &&
    item.attempt?.requestCorrelation === request.requestId && item.attempt.attemptOrdinal === request.acceptedAttempt);
  // Cross-check the durable transport receipt when supplied by the store.
  // A missing or changed attempt invalidates both baselines.
  if (request.attempts && !request.attempts.some(row=>row.attemptOrdinal===request.acceptedAttempt &&
      row.inputDigest===sent?.attempt.inputDigest)) return;
  return sent;
}

export function previousMeasurement(store, session, agent, profile) {
  const sent = previousCommittedAttempt(store, session, agent, profile);
  const prior = sent?.inputMeasurement;
  const {inputTokens, outputTokens, totalTokens} = sent?.usage ?? {};
  // Some streams report the two disjoint counters only as total and output.
  // Never treat the entire bill (or an explicit invalid input) as prompt usage.
  const input = inputTokens === undefined && Number.isSafeInteger(totalTokens) &&
    Number.isSafeInteger(outputTokens) && outputTokens >= 0 ? totalTokens - outputTokens : inputTokens;
  if (!prior || !/^[a-f0-9]{64}$/.test(prior.headerDigest) ||
      !Number.isSafeInteger(prior.estimated) || prior.estimated <= 0 ||
      !Number.isSafeInteger(input) || input <= 0 || (totalTokens != null &&
        (!Number.isSafeInteger(totalTokens) || totalTokens < input))) return;
  return { ...prior, input };
}

export function estimateFromUsage(prior, encodedRequest) {
  if (!prior) return;
  const current = measureConversation(JSON.parse(encodedRequest));
  if (!current || current.headerDigest !== prior.headerDigest) return;
  // Price both *inputs*. Earlier outputs that are replayed are already in
  // the new input. Adding outputTokens again would count them twice.
  // A high heuristic for unchanged text must not override measured usage.
  // A large deletion can exhaust the anchor. Reprice that input independently.
  const calibrated = prior.input + (current.estimated - prior.estimated);
  return Number.isSafeInteger(calibrated) && calibrated > 0 ? calibrated : current.estimated;
}
