import { parentPort, workerData } from 'node:worker_threads';
import type { OfficeServiceOptions } from '../contracts.js';
import { runWithOfficeLocale } from '../i18n/index.js';
import { OfficeError } from './database.js';
import { officeOperations, type Reply, type Request } from './operations.js';

const port = parentPort;
if (!port) throw new Error('The Office executor requires a Worker parent.');

try {
  const operations = officeOperations(workerData as OfficeServiceOptions);
  port.on('message', (request: Request) => {
    let reply: Reply;
    try {
      if (!Object.hasOwn(operations, request.method)) throw new OfficeError('INVALID_OPERATION', 'Unknown Office operation.');
      const operation = operations[request.method] as (...args: unknown[]) => unknown;
      const result = runWithOfficeLocale(request.locale, () => operation(...request.args));
      reply = result === undefined ? { id: request.id, ok: true } : { id: request.id, ok: true, result };
    } catch (error) {
      const known = error instanceof OfficeError;
      const busy = error instanceof Error && 'code' in error && typeof error.code === 'string' && error.code.startsWith('SQLITE_BUSY');
      reply = {
        id: request.id,
        ok: false,
        code: known ? error.code : busy ? 'OFFICE_STORAGE_BUSY' : 'OFFICE_STORAGE_ERROR',
        message: known ? error.message : busy ? 'Office storage is temporarily busy. Retry with the original operation key.' :
          'Office storage could not complete the operation. Check its original receipt before retrying a write.',
        ...(known && error.messageKey !== undefined ? { messageKey: error.messageKey } : {}),
        ...(known && error.messageParams !== undefined ? { messageParams: error.messageParams } : {}),
      };
    }
    port.postMessage(reply);
    if (request.method === 'close') port.close();
  });
} catch (error) {
  port.postMessage({
    id: 0, ok: false, code: error instanceof OfficeError ? error.code : 'OFFICE_STORAGE_ERROR',
    message: error instanceof OfficeError ? error.message : 'Office storage could not open its database.',
  } satisfies Reply);
  port.close();
}
