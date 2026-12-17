import type { AppLaunchConfig } from '@aotui/sdk';
import type { OfficeSkillSelection, OfficeSkillSummary } from '../contracts.js';
import type { OfficeOperations, workerMethods } from '../service/operations.js';

type WorkerOperations = Pick<OfficeOperations, typeof workerMethods[number]> & {
  list_skills(credential: string, registrationId: string): OfficeSkillSummary[];
  select_skill(credential: string, registrationId: string, selection: OfficeSkillSelection | null): OfficeSkillSelection | null;
};
type WorkerMethod = keyof WorkerOperations;
type NoCredential<Args> = Args extends [string, ...infer Rest] ? Rest : never;

export class OfficeClientError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'OfficeClientError';
  }
}

export function connectOffice(config: AppLaunchConfig | undefined, signal: AbortSignal) {
  const office = config?.office;
  if (!office || typeof office !== 'object' || Array.isArray(office) ||
    !('endpoint' in office) || typeof office.endpoint !== 'string' ||
    !('credential' in office) || typeof office.credential !== 'string') {
    throw new OfficeClientError('OFFICE_CONFIG_REQUIRED', 'Office requires a trusted Worker launch configuration.');
  }
  const url = new URL(office.endpoint);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== '/office-worker' ||
    url.username || url.password || url.search || url.hash || !/^[A-Za-z0-9_-]{43}$/.test(office.credential)) {
    throw new OfficeClientError('OFFICE_CONFIG_REQUIRED', 'The Office Worker launch configuration is invalid.');
  }
  const credential = office.credential;
  return async function call<Key extends WorkerMethod>(method: Key, ...args: NoCredential<Parameters<WorkerOperations[Key]>>):
    Promise<ReturnType<WorkerOperations[Key]>> {
    let reply: { ok: true; result: ReturnType<WorkerOperations[Key]> } | { ok: false; code: string; message: string };
    try {
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        headers: { authorization: 'Bearer ' + credential, 'content-type': 'application/json' },
        body: JSON.stringify({ method, args }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
      });
      reply = await response.json() as typeof reply;
    } catch {
      throw new OfficeClientError('OFFICE_SERVICE_UNAVAILABLE', 'Office service could not confirm this request. Look up the original operation key before retrying a write.');
    }
    if (!reply.ok) throw new OfficeClientError(reply.code, reply.message);
    return reply.result;
  };
}
