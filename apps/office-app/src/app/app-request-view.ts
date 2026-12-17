import { defineViewType, type ToolResult } from '@aotui/sdk';
import type { AppRequestView } from '../service/app-requests.js';
import type { EmployeeOperation } from '../service/employee-operations.js';

const operationKey = { type: 'string', minLength: 1, maxLength: 200 } as const;
const reason = { type: 'string', minLength: 1, maxLength: 4096 } as const;
const reconfirmSchema = { type: 'object', properties: { reason, operation_key: operationKey },
  required: ['reason', 'operation_key'], additionalProperties: false } as const;
const decideSchema = { type: 'object', properties: {
  decision: { type: 'string', enum: ['approve', 'reject'] }, reason, operation_key: operationKey,
}, required: ['decision', 'operation_key'], additionalProperties: false } as const;

export function requestAppSchema(appIds: readonly string[]) {
  return { type: 'object', properties: { app_id: { type: 'string', enum: appIds }, reason, operation_key: operationKey },
    required: ['app_id', 'reason', 'operation_key'], additionalProperties: false } as const;
}

interface Actions {
  close(requestId: string): Promise<ToolResult>;
  execute(operation: EmployeeOperation): Promise<ToolResult>;
}

function plainLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ');
}

export function appRequestViews(actions: Actions) {
  const type = defineViewType<{ requestId: string; revision: number; canDecide: boolean; canReconfirm: boolean }>()({
    name: 'AppRequestDetail',
    idPrefix: 'app_request',
    multiplicity: 'multiple',
    onClose: { execute: ({ context }) => actions.close(context.requestId) },
    tools: {
      reconfirm_app: {
        description: 'Confirm the original reason or supply an updated one for this application under your current position. This sends it to the current approver.',
        inputSchema: reconfirmSchema,
        enabled: ({ context }) => context.canReconfirm,
        execute: ({ input, context }) => actions.execute({ kind: 'reconfirm_app_request', requestId: context.requestId,
          input: { reason: input.reason, expectedRevision: context.revision, operationKey: input.operation_key } }),
      },
      decide_app: {
        description: 'Decide this exact personal application within your current responsibilities. Include a reason when rejecting.',
        inputSchema: decideSchema,
        enabled: ({ context }) => context.canDecide,
        execute: ({ input, context }) => actions.execute({ kind: 'decide_app_request', requestId: context.requestId,
          input: { decision: input.decision, expectedRevision: context.revision, operationKey: input.operation_key,
            ...(input.reason === undefined ? {} : { reason: input.reason }) } }),
      },
    },
  });

  function frame(requestId: string, view?: AppRequestView) {
    const name = view && plainLine(view.employeeName) + ' · ' + plainLine(view.appId);
    const state = view?.state.replaceAll('_', ' ');
    return type.frame({
      key: requestId,
      ...(name && { name: name + ' · ' + state }),
      context: { requestId, revision: view?.revision ?? 0, canDecide: view?.canDecide ?? false,
        canReconfirm: view?.canReconfirm ?? false },
      body: view ? [
        '# ' + name,
        plainLine(view.positionName) + ' · ' + plainLine(view.unitName),
        state + ' · revision ' + view.revision,
        ...(view.approverName ? [(view.decidedAt ? 'Decided by ' : 'Current approver ') + plainLine(view.approverName)] : []),
        '## Application reason', view.reason,
        ...(view.decisionReason ? ['## Decision reason', view.decisionReason] : []),
      ].join('\n\n') : 'This application request is unavailable.',
    });
  }
  return { type, frame };
}
