import { isDeepStrictEqual } from 'node:util';
import { ModelInputError } from '@aotui/agent-driver';

// Only the original Driver error identifies a terminal local budget failure on versions with a generic settlement.
export const isModelInputBudgetError = error => error instanceof ModelInputError && error.code === 'MODEL_INPUT_BUDGET_EXCEEDED';

// These public Driver codes are safe to persist and export across package versions. Unknown values are omitted.
const validationReasons = new Set([
  'duplicate_done', 'frame_out_of_order', 'malformed_sse_json', 'stream_size_limit',
  'response_id_mismatch', 'invalid_choices', 'empty_choice', 'invalid_choice',
  'post_finish_output', 'invalid_assistant_role', 'legacy_tool_call', 'invalid_tool_fragments',
  'invalid_tool_position', 'missing_tool_declaration', 'conflicting_tool_declaration', 'response_creation_invalid',
  'response_creation_missing', 'response_progress_mismatch', 'response_completion_invalid', 'response_item_invalid',
  'response_item_duplicate', 'response_item_mismatch', 'response_function_incomplete', 'response_event_unbound',
  'response_event_unsupported', 'duplicate_tool_id', 'invalid_tool_arguments', 'missing_assistant_header',
  'missing_done', 'missing_finish_reason', 'normalized_calls_mismatch', 'normalized_text_mismatch',
  'invalid_tool_finish', 'invalid_final_finish', 'empty_final_text', 'length_limit',
  'content_filter', 'provider_error_frame', 'summary_contains_tool', 'sdk_step_mismatch',
  'sdk_normalization_failed', 'stream_read_failed',
]);

export const isResponseValidationReason = value => validationReasons.has(value);
export const isHttpStatus = value => Number.isSafeInteger(value) && value >= 100 && value <= 599;

// Only these field categories and counts from a rejected response may enter the journal.
const differenceKinds = new Set(['sdk_error_result', 'sdk_tool_result', 'sdk_provider_executed',
  'call_count', 'call_order', 'call_id', 'tool_name', 'arguments', 'unresolved']);
export const isCallDifferenceKind = value => differenceKinds.has(value);

export function declaredFunctionNames(body, providerId) {
  // Keep only names from the actual declarations after input fitting.
  const tools = body.tools ?? [];
  if (!Array.isArray(tools)) return;
  const names = providerId === 'google'
    ? tools.flatMap(group => Array.isArray(group?.functionDeclarations) ? group.functionDeclarations.map(fn => fn?.name) : [])
    : providerId === 'anthropic'
      ? tools.map(tool => tool?.name)
      : tools.filter(tool => tool?.type === 'function').map(tool => tool.function?.name ?? tool.name);
  return new Set(names.filter(name => typeof name === 'string'));
}

export function describeToolCallMismatch(candidate, declared) {
  const wire = candidate.calls;
  const content = candidate.assistant?.content;
  const sdk = Array.isArray(content) ? content.filter(part => part.type === 'tool-call') : [];
  const messages = candidate.providerToolMessages;
  const results = messages.flatMap(message => message.content).filter(part => part.type === 'tool-result');
  const counts = { wireCalls: wire.length, sdkAssistantCalls: sdk.length, sdkToolResults: results.length };
  const difference = (kind, ordinal) => ({
    kind, ...counts, ...(ordinal >= 0 && { ordinal }),
    ...(wire[ordinal] && declared && { declared: declared.has(wire[ordinal].publicToolName) }),
  });
  if (messages.length) {
    const result = results[0];
    const index = result ? wire.findIndex(call => call.toolCallId === result.toolCallId) : -1;
    const error = result?.output?.type === 'error-text' || result?.output?.type === 'error-json';
    return difference(error ? 'sdk_error_result' : 'sdk_tool_result', index);
  }
  for (let i = 0; i < Math.min(wire.length, sdk.length); i++) {
    const original = wire[i], parsed = sdk[i];
    if (parsed.providerExecuted === true) return difference('sdk_provider_executed', i);
    if (original.toolCallId !== parsed.toolCallId) {
      const byId = new Map(sdk.map(call => [call.toolCallId, call]));
      const reordered = wire.length === sdk.length && byId.size === wire.length && wire.every(call => {
        const matched = byId.get(call.toolCallId);
        return matched && !matched.providerExecuted && matched.toolName === call.publicToolName && isDeepStrictEqual(matched.input, call.args);
      });
      return difference(reordered ? 'call_order' : 'call_id', i);
    }
    if (original.publicToolName !== parsed.toolName) return difference('tool_name', i);
    if (!isDeepStrictEqual(original.args, parsed.input)) return difference('arguments', i);
  }
  if (wire.length !== sdk.length) return difference('call_count', Math.min(wire.length, sdk.length));
  // A public SDK assistant message need not retain every internal normalization detail.
  return difference('unresolved', -1);
}
