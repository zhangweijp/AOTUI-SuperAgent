import { createServer, type IncomingMessage } from 'node:http';
import { Worker } from 'node:worker_threads';
import type { PrivateChannelSeed, AddExecutorInput, AppReleaseProof, ChiefMessagesQuery, CreateDepartmentInput, EditCompanyInput, EditOrganizationTextInput, EditPositionBriefInput, RenameOrganizationInput, OfficeAttentionCursor, OfficeServiceOptions, OfficeWorkerBinding,
  OfficeWorkerLaunch, ProvisionTenantInput, SendChiefMessageInput } from '../contracts.js';
import { OfficeError, requireOffice } from './database.js';
import { type OfficeMethod, type OfficeOperations, type Reply, type Request, workerMethods } from './operations.js';
import type { TransferExecutorInput } from './executor-transfer.js';
import type { ConfirmRouterHandoffInput } from './router-handoff.js';
import type { CompanyKnowledgeReleaseInput } from './knowledge.js';
import type { PublishedAttentionFilter } from './workers.js';
import type { AuditConversationsQuery, AuditMessagesQuery, HumanCancellationInput, TaskListQuery } from './human.js';
import type { GrantCleanupInput, HumanVerificationInput } from './cleanup.js';

export type * from '../contracts.js';
export type { PublishedAttention, PublishedAttentionFilter } from './workers.js';
export type { AuditConversationsQuery, AuditMessagesQuery, HumanCancellationInput, TaskListQuery } from './human.js';
export type { GrantCleanupInput, HumanVerificationInput } from './cleanup.js';
export type { ConfirmRouterHandoffInput, RouterHandoffSelection } from './router-handoff.js';
export { OfficeError };

const MAX_WORKER_BODY = 128 * 1024;
const methods = new Set<string>(workerMethods);
// Inspector reads, worker polls and delivery bookkeeping cannot change the
// employee, installation or task sources. Unknown operations invalidate the read.
const handoffPolls = new Set<OfficeMethod>([
  'readOrganization', 'getEmployeeWork', 'readPositionBrief', 'readCompany', 'readModelHandoffSource', 'readRouterHandoff', 'readRouterPosition',
  'listTasks', 'readTask', 'overviewTasks', 'listChiefMessages', 'listPendingAttentions',
  'canForwardAttention', 'readPublishedAttention', 'acknowledgeAttention', 'acknowledgeHandoff',
  'snapshot', 'open_detail', 'conversation_window', 'renew', 'projection',
]);

async function decodeRequest(request: IncomingMessage): Promise<{ method: OfficeMethod; args: unknown[] }> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += (chunk as Buffer).byteLength;
    requireOffice(bytes <= MAX_WORKER_BODY, 'INVALID_INPUT', 'The Office Worker request is too large.');
    chunks.push(chunk as Buffer);
  }
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  requireOffice(body && typeof body === 'object' && 'method' in body && typeof body.method === 'string' &&
    methods.has(body.method) && 'args' in body && Array.isArray(body.args),
  'INVALID_OPERATION', 'Unknown Office Worker operation.');
  return { method: body.method as OfficeMethod, args: body.args };
}

export async function openOfficeService(options: OfficeServiceOptions) {
  const thread = new Worker(new URL('./executor.js', import.meta.url), { workerData: options });
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: OfficeError): void }>();
  let nextId = 1;
  let lastPotentialWrite = 0;
  let closing: Promise<void> | undefined;
  let fatal: OfficeError | undefined;
  let closeRequested = false;
  let reminderTimer: ReturnType<typeof setTimeout> | undefined;
  function fail(error: OfficeError): void {
    fatal ??= error;
    for (const entry of pending.values()) entry.reject(fatal);
    pending.clear();
  }
  thread.on('message', (reply: Reply) => {
    if (reply.id === 0 && !reply.ok) {
      fail(new OfficeError(reply.code, reply.message));
      return;
    }
    const entry = pending.get(reply.id);
    if (!entry) return;
    pending.delete(reply.id);
    if (reply.ok) entry.resolve(reply.result);
    else entry.reject(new OfficeError(reply.code, reply.message));
  });
  thread.on('error', () => fail(new OfficeError('OFFICE_WORKER_FAILED', 'The Office storage Worker failed.')));
  const exited = new Promise<number>(resolve => thread.once('exit', code => {
    if (!closeRequested || pending.size) fail(new OfficeError('OFFICE_WORKER_EXITED', 'The Office storage Worker exited.'));
    resolve(code);
  }));
  function invoke(method: OfficeMethod, args: unknown[]): Promise<unknown> {
    if (fatal) return Promise.reject(fatal);
    if (closeRequested && method !== 'close') return Promise.reject(new OfficeError('OFFICE_CLOSED', 'The Office service is closing.'));
    const id = nextId++;
    if (!handoffPolls.has(method)) lastPotentialWrite = id;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try { thread.postMessage({ id, method, args } satisfies Request); }
      catch {
        pending.delete(id);
        reject(new OfficeError('OFFICE_WORKER_FAILED', 'Could not reach the Office storage Worker.'));
      }
    });
  }
  function call<Key extends OfficeMethod>(
    name: Key, ...args: Parameters<OfficeOperations[Key]>
  ): Promise<ReturnType<OfficeOperations[Key]>> {
    return invoke(name, args) as Promise<ReturnType<OfficeOperations[Key]>>;
  }
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 5_000 }, async (request, response) => {
    response.setHeader('content-type', 'application/json; charset=utf-8');
    response.setHeader('cache-control', 'no-store');
    try {
      const auth = request.headers.authorization;
      requireOffice(request.method === 'POST' && request.url === '/office-worker' && typeof auth === 'string' &&
        auth.startsWith('Bearer '),
        'OFFICE_WORKER_UNAUTHORIZED', 'The Office Worker request was not authorized.');
      const { method, args } = await decodeRequest(request);
      const result = await invoke(method, [auth.slice(7), ...args]);
      response.end(JSON.stringify({ ok: true, result }));
    } catch (error) {
      const fault = error instanceof OfficeError ? error : new OfficeError('INVALID_INPUT', 'The Office Worker request was invalid.');
      response.statusCode = fault.code === 'OFFICE_WORKER_UNAUTHORIZED' ? 403 : 400;
      response.end(JSON.stringify({ ok: false, code: fault.code, message: fault.message }));
    }
  });
  let endpoint: string;
  try {
    await call('ready');
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const address = server.address();
    requireOffice(address && typeof address === 'object', 'OFFICE_WORKER_FAILED', 'Office could not establish its Worker endpoint.');
    endpoint = 'http://127.0.0.1:' + address.port + '/office-worker';
  } catch (error) {
    server.close();
    await thread.terminate();
    throw error;
  }
  if (options.calendarEnabled === true) {
    const tick = async () => {
      try { await call('expireReminders'); }
      catch { /* No expiry is claimed without a committed transaction; retry on the next healthy tick. */ }
      if (!closeRequested && !fatal) reminderTimer = setTimeout(tick, 1000);
    };
    reminderTimer = setTimeout(tick, 0);
  }
  return {
    close(): Promise<void> {
      closing ??= (async () => {
        closeRequested = true;
        clearTimeout(reminderTimer);
        const stopped = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        server.closeAllConnections();
        try {
          await call('close');
          await exited;
        } finally {
          await stopped;
        }
      })();
      return closing;
    },
    provisionTenant: (input: ProvisionTenantInput) => call('provisionTenant', input),
    addExecutor: (tenantId: string, input: AddExecutorInput) => call('addExecutor', tenantId, input),
    readAddedExecutor: (tenantId: string, input: AddExecutorInput) => call('readAddedExecutor', tenantId, input),
    addDepartment: (tenantId: string, input: CreateDepartmentInput) => call('addDepartment', tenantId, input),
    readAddedDepartment: (tenantId: string, input: CreateDepartmentInput) => call('readAddedDepartment', tenantId, input),
    ...(options.channelsEnabled === true ? { configurePrivateChannels: (entries: readonly PrivateChannelSeed[]) => call('configurePrivateChannels',entries) } : {}),
    readCompany: (tenantId: string) => call('readCompany', tenantId),
    editCompany: (tenantId: string, input: EditCompanyInput) => call('editCompany', tenantId, input),
    editOwnerOrganizationText: (tenantId: string, input: EditOrganizationTextInput) => call('editOwnerOrganizationText', tenantId, input),
    renameOrganization: (tenantId: string, input: RenameOrganizationInput) => call('renameOrganization', tenantId, input),
    readOrganization: (tenantId: string) => call('readOrganization', tenantId),
    transferExecutor: (tenantId:string, employeeId:string, input:TransferExecutorInput, hostQuiescent:boolean) =>
      call('transferExecutor',tenantId,employeeId,input,hostQuiescent),
    readRouterHandoff: (tenantId: string, taskId: string) => call('readRouterHandoff', tenantId, taskId),
    readRouterPosition: (tenantId: string, agentId: string) => call('readRouterPosition', tenantId, agentId),
    confirmRouterHandoff: (tenantId: string, input: ConfirmRouterHandoffInput, hostQuiescent: boolean) =>
      call('confirmRouterHandoff', tenantId, input, hostQuiescent),
    ...(options.knowledgeEnabled === true && {
      listOwnerPublishedKnowledge: (tenantId:string, query?: {limit?:number; cursor?:string}) => call('listOwnerPublishedKnowledge',tenantId,query),
      readOwnerPublishedKnowledge: (tenantId:string, knowledgeId:string) => call('readOwnerPublishedKnowledge',tenantId,knowledgeId),
      publishCompanyKnowledge: (tenantId:string, knowledgeId:string, input:CompanyKnowledgeReleaseInput) => call('publishCompanyKnowledge',tenantId,knowledgeId,input),
    }),
    readPositionBrief: (tenantId: string, agentId: string) => call('readPositionBrief', tenantId, agentId),
    editPositionBrief: (tenantId:string, employeeId:string, input:EditPositionBriefInput, hostQuiescent:boolean) =>
      call('editPositionBrief',tenantId,employeeId,input,hostQuiescent),
    configureInstallation: (input: OfficeWorkerBinding) => call('configureInstallation', input),
    revokeInstallation: (input: OfficeWorkerBinding) => call('revokeInstallation', input),
    restoreInstallation: (input: OfficeWorkerBinding, previousGrantId: string) => call('restoreInstallation', input, previousGrantId),
    sendChiefMessage: (tenantId: string, input: SendChiefMessageInput) => call('sendChiefMessage', tenantId, input),
    listChiefMessages: (tenantId: string, query?: ChiefMessagesQuery) => call('listChiefMessages', tenantId, query),
    listTasks: (tenantId: string, query?: TaskListQuery) => call('listTasks', tenantId, query),
    readTask: (tenantId: string, taskId: string) => call('readTask', tenantId, taskId),
    async readModelHandoffSource(binding: OfficeWorkerBinding, taskId: string) {
      const sourceId = nextId;
      const source = await call('readModelHandoffSource', binding, taskId);
      return { source, isCurrent: () => !fatal && !closeRequested && lastPotentialWrite < sourceId };
    },
    overviewTasks: (tenantId: string) => call('overviewTasks', tenantId),
    getEmployeeWork: (tenantId: string, employeeId: string) => call('getEmployeeWork', tenantId, employeeId),
    listAuditConversations: (tenantId: string, query?: AuditConversationsQuery) => call('listAuditConversations', tenantId, query),
    readAuditMessages: (tenantId: string, conversationId: string, query?: AuditMessagesQuery) =>
      call('readAuditMessages', tenantId, conversationId, query),
    grantCleanupRole: (tenantId: string, taskId: string, input: GrantCleanupInput) => call('grantCleanupRole', tenantId, taskId, input),
    revokeCleanupRole: (tenantId: string, taskId: string, grantId: string,
      input: { expectedTaskRevision: number; operationKey: string; reason: string }) =>
      call('revokeCleanupRole', tenantId, taskId, grantId, input),
    recordHumanVerification: (tenantId: string, taskId: string, input: HumanVerificationInput) =>
      call('recordHumanVerification', tenantId, taskId, input),
    submitAuthorizedCleanupAction: (tenantId: string, taskId: string, input: HumanCancellationInput) =>
      call('submitAuthorizedCleanupAction', tenantId, taskId, input),
    listPendingAttentions: (limit?: number, after?: OfficeAttentionCursor) => call('listPendingAttentions', limit, after),
    ...(options.calendarEnabled === true || options.knowledgeEnabled === true || options.channelsEnabled === true ? { canForwardAttention: (requestId: string) => call('canForwardAttention', requestId) } : {}),
    acknowledgeAttention: (requestId: string) => call('acknowledgeAttention', requestId),
    acknowledgeHandoff: (requestId: string) => call('acknowledgeHandoff', requestId),
    readPublishedAttention: (filter: PublishedAttentionFilter) => call('readPublishedAttention', filter),
    async prepareWorker(input: OfficeWorkerBinding): Promise<OfficeWorkerLaunch> {
      const { bindingId, credential } = await call('prepareWorker', input);
      return { bindingId, config: { office: { endpoint, credential, ...(options.calendarEnabled === true ? { calendarEnabled: true as const } : {}),
        ...(options.knowledgeEnabled === true ? { knowledgeEnabled: true as const } : {}),
        ...(options.channelsEnabled === true ? { channelsEnabled: true as const } : {}) } } };
    },
    bindWorkerInstance: (bindingId: string, runtimeInstanceId: string) => call('bindWorkerInstance', bindingId, runtimeInstanceId),
    discardUnstartedWorker: (bindingId: string) => call('discardUnstartedWorker', bindingId),
    onAppInstanceReleased: (proof: AppReleaseProof) => call('onAppInstanceReleased', proof),
  };
}

export type OfficeService = Awaited<ReturnType<typeof openOfficeService>>;
