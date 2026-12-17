import { createHash } from 'node:crypto';
import type { ToolResult } from '@aotui/sdk';

export async function executeTextEdit(field: string, id: string, revision: number, newText: string,
  execute: (operationKey: string) => Promise<ToolResult>): Promise<ToolResult> {
  const digest = createHash('sha256').update(JSON.stringify([field, id, revision, newText])).digest('hex');
  const operationKey = 'editable-text:' + digest;
  const result = await execute(operationKey);
  return result.success ? { ...result, data: { ...result.data, operationKey } } : result;
}
