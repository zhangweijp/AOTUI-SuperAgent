import { createServer, type IncomingMessage } from 'node:http';
import { Worker } from 'node:worker_threads';
import type { PrivateChannelSeed, AppReleaseProof, ChiefMessagesQuery, DecideAppRequestInput, EditCompanyInput, EditOrganizationTextInput, HoldStaffingRegistrationInput, HumanTaskReviewInput, ListAppRequestsQuery, PublishStaffingRegistrationInput, ReadStaffingRegistrationInput, RenameOrganizationInput, OfficeAttentionCursor, OfficeServiceOptions, OfficeWorkerBinding,
  OfficeSkillActions, OfficeSkillSelection, OfficeWorkerLaunch, PrivilegeNarrowingScope, ProvisionTenantInput, ReconfirmAppRequestInput, SendChiefMessageInput, SubmitAppRequestInput, UpdatePositionAppsInput, UpdatePositionSkillsInput } from '../contracts.js';
import { OfficeError, requireOffice } from './database.js';
import { type OfficeMethod, type OfficeOperations, type Reply, type Request, workerMethods } from './operations.js';
import type { CompanyKnowledgeReleaseInput } from './knowledge.js';
import type { PublishedAttentionFilter } from './workers.js';
import type { AuditConversationsQuery, AuditMessagesQuery, HumanCancellationInput, TaskListQuery } from './human.js';
import type { GrantCleanupInput, HumanVerificationInput } from './cleanup.js';

export type * from '../contracts.js';
export type { PublishedAttention, PublishedAttentionFilter, WorkerPublicationState } from './workers.js';
export type { AuditConversationsQuery, AuditMessagesQuery, HumanCancellationInput, TaskListQuery } from './human.js';
export type { GrantCleanupInput, HumanVerificationInput } from './cleanup.js';
export type { CharterCommand } from './charters.js';
export { OfficeError };
export { assertCompatibleDatabaseFile } from './database.js';

const MAX_WORKER_BODY = 128 * 1024;
const skillMethods = ['list_skills', 'select_skill'] as const;
type WorkerRequestMethod = typeof workerMethods[number] | typeof skillMethods[number];
const methods = new Set<string>([...workerMethods, ...skillMethods]);
// Inspector reads, worker polls and reminder or delivery bookkeeping leave the
// employee, installation and task sources intact. Unknown operations invalidate the read.
const handoffPolls = new Set<OfficeMethod>([
  'readOrganization', 'getEmployeeWork', 'readTrustedGuidance', 'readStaffingAuthority', 'readStaffingRegistration', 'readCompany', 'readModelHandoffSource', 'readUnitHandoff', 'listUnitHandoffs',
  'readUnitCharter',
  'listTasks', 'readTask', 'overviewTasks', 'listChiefMessages', 'listPendingAttentions', 'listAuditConversations', 'readAuditMessages',
  'listOwnerPublishedKnowledge', 'readOwnerPublishedKnowledge',
  'canForwardAttention', 'readPublishedAttention', 'readAttentionSummaries', 'readWorkerPublication', 'acknowledgeAttention', 'acknowledgeHandoff',
  'snapshot', 'open_detail', 'conversation_window', 'renew', 'projection', 'expireReminders', 'readWorkerSkillScope',
  'readAppRequest', 'listAppRequests', 'readEmployeeEffectiveApps', 'listTenantEffectiveApps',
]);

// These calls can change work and its evidence without changing the approved
// guidance or the Office installation used to read it.
const guidanceIndependentMethods = new Set<OfficeMethod>([
  ...handoffPolls,
  'prepareWorker', 'setAttentionBatch', 'bindWorkerInstance', 'discardUnstartedWorker', 'register', 'onAppInstanceReleased',
  'sendChiefMessage', 'reviewHumanTask', 'grantCleanupRole', 'revokeCleanupRole', 'recordHumanVerification',
  'submitAuthorizedCleanupAction', 'initiateUnitHandoff', 'cancelUnitHandoff', 'publishCompanyKnowledge', 'configurePrivateChannels',
  'submitAppRequest', 'reconfirmAppRequest',
]);
const guidanceIndependentEmployeeOperations = new Set([
  'create_task', 'update_task', 'cancel_task', 'create_reminder', 'resolve_reminder',
  'open_dm', 'send_message', 'mark_read', 'set_subscription', 'create_private_channel',
  'submit_knowledge', 'change_knowledge', 'submit_app_request', 'reconfirm_app_request',
]);
// Role and position prose can change the next prompt without changing the employee's access.
const guidanceOnlyMethods = new Set<OfficeMethod>([
  'publishPositionBrief', 'publishRoleKindVersion', 'changePositionRoleKind',
]);

function changesTrustedGuidance(method: OfficeMethod, args: unknown[]): boolean {
  if (method !== 'execute') return !guidanceIndependentMethods.has(method);
  const operation = args[2] as { kind?: string } | null | undefined;
  return !guidanceIndependentEmployeeOperations.has(operation?.kind ?? '');
}

function isGuidanceOnlyWrite(method: OfficeMethod, args: unknown[]): boolean {
  if (guidanceOnlyMethods.has(method)) return true;
  if (method !== 'execute') return false;
  const operation = args[2] as { kind?: string; target?: { entity_type?: string } } | null | undefined;
  return operation?.kind === 'edit_organization' && operation.target?.entity_type === 'position';
}

async function decodeRequest(request: IncomingMessage): Promise<{ method: WorkerRequestMethod; args: unknown[] }> {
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
  return { method: body.method as WorkerRequestMethod, args: body.args };
}

function requireNonEmptyId(value: unknown, label: string): string {
  requireOffice(typeof value === 'string' && value.trim().length > 0 && !value.includes('\0'), 'INVALID_INPUT', 'Invalid ' + label + '.');
  return value;
}

type WorkerCredentialScope = {
  tenantId: string;
  employeeId: string;
  bindingId: string;
  agentId: string;
  incarnationId: string;
};

type GuidanceWriteScope = { tenantId?: string; employeeId?: string };

type GuidanceWatermark = {
  global: number;
  byTenant: Map<string, number>;
  byEmployee: Map<string, number>;
};

function empWatermarkKey(tenantId: string, employeeId: string): string {
  return JSON.stringify([tenantId, employeeId]);
}

function recordWatermark(watermark: GuidanceWatermark, id: number, scope: GuidanceWriteScope): void {
  if (!scope.tenantId) {
    if (id > watermark.global) watermark.global = id;
    return;
  }
  if (scope.employeeId) {
    const key = empWatermarkKey(scope.tenantId, scope.employeeId);
    const prev = watermark.byEmployee.get(key) ?? 0;
    if (id > prev) watermark.byEmployee.set(key, id);
    return;
  }
  const prev = watermark.byTenant.get(scope.tenantId) ?? 0;
  if (id > prev) watermark.byTenant.set(scope.tenantId, id);
}

function isBeforeWatermark(watermark: GuidanceWatermark, sourceId: number, tenantId: string, employeeId: string): boolean {
  if (watermark.global >= sourceId) return false;
  if ((watermark.byTenant.get(tenantId) ?? 0) >= sourceId) return false;
  return (watermark.byEmployee.get(empWatermarkKey(tenantId, employeeId)) ?? 0) < sourceId;
}

type PendingEntry = {
  resolve(value: unknown): void;
  reject(error: OfficeError): void;
  method: OfficeMethod;
  narrowing?: Omit<PrivilegeNarrowingScope, 'requestId'>;
  replayKey?: string;
  entitlementExpandTenantId?: string;
  reconciliationFailed?: boolean;
};

export async function openOfficeService(options: OfficeServiceOptions, skills?: OfficeSkillActions) {
  const { onPrivilegeNarrowingStart, onPrivilegeNarrowingSettled, onEntitlementChanged, requestableAppIds, ...workerOptions } = options;
  const supportsOrganizationChanges = Boolean(onPrivilegeNarrowingStart && onPrivilegeNarrowingSettled && onEntitlementChanged);
  const approvalCatalog = supportsOrganizationChanges ? requestableAppIds : undefined;
  const thread = new Worker(new URL('./executor.js', import.meta.url), {
    workerData: { ...workerOptions, ...(requestableAppIds !== undefined && { requestableAppIds: approvalCatalog ?? [] }) },
  });
  const pending = new Map<number, PendingEntry>();
  const credentialScopes = new Map<string, WorkerCredentialScope>();
  let nextId = 1;
  let lastPotentialWrite = 0;
  const guidanceWrites: GuidanceWatermark = { global: 0, byTenant: new Map(), byEmployee: new Map() };
  const guidanceAccessWrites: GuidanceWatermark = { global: 0, byTenant: new Map(), byEmployee: new Map() };
  let closing: Promise<void> | undefined;
  let fatal: OfficeError | undefined;
  let closeRequested = false;
  let reminderTimer: ReturnType<typeof setTimeout> | undefined;

  function hasPendingRestriction(scope: { tenantId: string; employeeId?: string }): boolean {
    for (const entry of pending.values()) {
      if (!entry.narrowing || entry.narrowing.tenantId !== scope.tenantId) continue;
      if (!entry.narrowing.employeeId || !scope.employeeId || entry.narrowing.employeeId === scope.employeeId) {
        return true;
      }
    }
    return false;
  }

  function optionalId(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 && !value.includes('\0') ? value : undefined;
  }

  function classifyGuidanceWriteScope(method: OfficeMethod, args: unknown[]): GuidanceWriteScope {
    switch (method) {
      case 'transferEmployeePosition': {
        const tenantId = optionalId(args[0]);
        const employeeId = optionalId(args[1]);
        return tenantId && employeeId ? { tenantId, employeeId } : tenantId ? { tenantId } : {};
      }
      case 'configureInstallation':
      case 'revokeInstallation':
      case 'restoreInstallation': {
        const binding = args[0] as Partial<OfficeWorkerBinding> | undefined;
        const tenantId = optionalId(binding?.tenantId);
        const employeeId = optionalId(binding?.employeeId);
        return tenantId && employeeId ? { tenantId, employeeId } : tenantId ? { tenantId } : {};
      }
      case 'provisionTenant': {
        const tenantId = optionalId((args[0] as Partial<ProvisionTenantInput> | undefined)?.tenant?.tenantId);
        return tenantId ? { tenantId } : {};
      }
      case 'createUnitWithStaff':
      case 'addPositionWithStaff':
      case 'addEmployeeToPosition':
      case 'holdStaffingRegistration':
      case 'publishStaffingRegistration':
      case 'createRoleKind':
      case 'publishRoleKindVersion':
      case 'deactivateRoleKind':
      case 'changePositionRoleKind':
      case 'publishPositionBrief':
      case 'updatePositionApps':
      case 'updatePositionSkills':
      case 'decideAppRequest':
      case 'applyUnitHandoff':
      case 'changeUnitCharter':
      case 'editCompany':
      case 'editOwnerOrganizationText':
      case 'renameOrganization': {
        const tenantId = optionalId(args[0]);
        return tenantId ? { tenantId } : {};
      }
      case 'execute': {
        const scope = typeof args[0] === 'string' ? credentialScopes.get(args[0]) : undefined;
        return scope ? { tenantId: scope.tenantId } : {};
      }
      default:
        return {};
    }
  }

  function classifyEntitlementExpansion(method: OfficeMethod, args: unknown[]): string | undefined {
    if (method === 'decideAppRequest') {
      const decision = (args[2] as { decision?: unknown } | undefined)?.decision;
      if (decision === 'approve') return requireNonEmptyId(args[0], 'company ID');
      return undefined;
    }
    if (method === 'execute') {
      const op = args[2] as { kind?: unknown; input?: { decision?: unknown } } | null | undefined;
      if (op?.kind === 'decide_app_request' && op.input?.decision === 'approve') {
        const credential = args[0];
        const scope = typeof credential === 'string' ? credentialScopes.get(credential) : undefined;
        return scope?.tenantId;
      }
    }
    return undefined;
  }

  function classifyPrivilegeNarrowing(method: OfficeMethod, args: unknown[]): Omit<PrivilegeNarrowingScope, 'requestId'> | null {
    switch (method) {
      case 'transferEmployeePosition':
        return { tenantId: requireNonEmptyId(args[0], 'company ID'), employeeId: requireNonEmptyId(args[1], 'employee ID'), method };
      case 'applyUnitHandoff':
        requireNonEmptyId(args[1], 'handoff ID');
        return { tenantId: requireNonEmptyId(args[0], 'company ID'), method };
      case 'updatePositionApps':
      case 'updatePositionSkills':
        requireNonEmptyId(args[1], 'position ID');
        return { tenantId: requireNonEmptyId(args[0], 'company ID'), method };
      case 'decideAppRequest': {
        const decision = (args[2] as { decision?: unknown } | undefined)?.decision;
        if (decision !== 'reject') return null;
        requireNonEmptyId(args[1], 'request ID');
        return { tenantId: requireNonEmptyId(args[0], 'company ID'), method };
      }
      case 'revokeInstallation': {
        const binding = args[0] as Partial<OfficeWorkerBinding> | undefined;
        return {
          tenantId: requireNonEmptyId(binding?.tenantId, 'company ID'),
          employeeId: requireNonEmptyId(binding?.employeeId, 'employee ID'),
          method,
        };
      }
      case 'execute': {
        const op = args[2] as { kind?: unknown; requestId?: unknown; input?: { decision?: unknown } } | null | undefined;
        if (op?.kind === 'retire_unit') {
          requireOffice(supportsOrganizationChanges, 'FORBIDDEN', 'Retirement requires live Host reconciliation.');
        } else {
          if (op?.kind !== 'decide_app_request' || op.input?.decision !== 'reject') return null;
          requireNonEmptyId(op.requestId, 'request ID');
        }
        const credential = args[0];
        const scope = typeof credential === 'string' ? credentialScopes.get(credential) : undefined;
        requireOffice(scope, 'OFFICE_WORKER_UNAUTHORIZED', 'The Office Worker request was not authorized.');
        return { tenantId: scope.tenantId, method };
      }
      default:
        return null;
    }
  }

  function restrictionReplayKey(method: OfficeMethod, args: unknown[], tenantId: string): string | undefined {
    if (method === 'revokeInstallation') {
      const binding = args[0] as OfficeWorkerBinding;
      return JSON.stringify([method, tenantId, binding.employeeId, binding.agentId,
        binding.installationId, binding.incarnationId, binding.grantId]);
    }
    if (method === 'execute') {
      const credential = args[0] as string;
      const actor = credentialScopes.get(credential);
      const operationKey = (args[2] as { input?: { operationKey?: unknown } }).input?.operationKey;
      if (actor && typeof operationKey === 'string') return JSON.stringify([method, tenantId, actor.employeeId, operationKey]);
      return undefined;
    }
    const operationKey = (args[2] as { operationKey?: unknown } | undefined)?.operationKey;
    const actor = args[3] as OfficeWorkerBinding | undefined;
    if (typeof operationKey === 'string') return JSON.stringify([method, tenantId, actor?.employeeId ?? null, operationKey]);
    return undefined;
  }

  function confirmRestrictionReplay(requestId: number, replayKey: string | undefined, result: unknown): void {
    if (replayKey === undefined) return;
    for (const [priorId, prior] of pending) {
      // A reconciled replay confirms every older attempt for the same Office receipt.
      if (priorId >= requestId || prior.replayKey !== replayKey) continue;
      pending.delete(priorId);
      prior.resolve(result);
    }
  }

  function fail(error: OfficeError): void {
    fatal ??= error;
    for (const [id, entry] of pending.entries()) {
      if (!entry.reconciliationFailed) entry.reject(fatal);
      if (entry.narrowing) entry.reconciliationFailed = true;
      else pending.delete(id);
    }
  }
  thread.on('message', (reply: Reply) => {
    if (reply.id === 0 && !reply.ok) {
      fail(new OfficeError(reply.code, reply.message));
      return;
    }
    const entry = pending.get(reply.id);
    if (!entry) return;
    if (!entry.narrowing) {
      pending.delete(reply.id);
      if (reply.ok && entry.entitlementExpandTenantId && onEntitlementChanged) {
        void (async () => {
          try {
            await Promise.resolve(onEntitlementChanged({
              tenantId: entry.entitlementExpandTenantId!,
              method: entry.method,
              result: reply.result,
            }));
          } catch {
            // Host reconciles entitlement expansion defensively on startup or next tick too.
          }
          entry.resolve(reply.result);
        })();
        return;
      }
      if (reply.ok) entry.resolve(reply.result);
      else entry.reject(new OfficeError(reply.code, reply.message));
      return;
    }
    const narrowing = entry.narrowing;
    void (async () => {
      try {
        await onPrivilegeNarrowingSettled?.({
          requestId: reply.id,
          ...narrowing,
          ok: reply.ok,
          ...(reply.ok ? { result: reply.result } : { code: reply.code }),
        });
        if (!pending.delete(reply.id)) return;
        if (reply.ok) {
          confirmRestrictionReplay(reply.id, entry.replayKey, reply.result);
          entry.resolve(reply.result);
        }
        else entry.reject(new OfficeError(reply.code, reply.message));
      } catch {
        // Keep this entry in pending so hasPendingRestriction holds until explicit recovery or close.
        if (!pending.has(reply.id)) return;
        entry.reconciliationFailed = true;
        entry.reject(
          new OfficeError(
            'HOST_RESTRICTION_UNVERIFIED',
            'Office committed or returned, but Host restriction verification did not complete.',
          ),
        );
      }
    })();
  });
  thread.on('error', () => fail(new OfficeError('OFFICE_WORKER_FAILED', 'The Office storage Worker failed.')));
  const exited = new Promise<number>(resolve => thread.once('exit', code => {
    const unfinished = [...pending.values()].filter(entry => !entry.reconciliationFailed).length;
    if (!closeRequested || unfinished > 0) fail(new OfficeError('OFFICE_WORKER_EXITED', 'The Office storage Worker exited.'));
    resolve(code);
  }));
  function invoke(method: OfficeMethod, args: unknown[]): Promise<unknown> {
    if (fatal) return Promise.reject(fatal);
    if (closeRequested && method !== 'close') return Promise.reject(new OfficeError('OFFICE_CLOSED', 'The Office service is closing.'));
    let narrowing: Omit<PrivilegeNarrowingScope, 'requestId'> | null = null;
    let entitlementExpandTenantId: string | undefined;
    try {
      narrowing = classifyPrivilegeNarrowing(method, args);
      if (!narrowing) entitlementExpandTenantId = classifyEntitlementExpansion(method, args);
    } catch (error) {
      return Promise.reject(error);
    }
    const replayKey = narrowing ? restrictionReplayKey(method, args, narrowing.tenantId) : undefined;
    const id = nextId++;
    if (!handoffPolls.has(method)) lastPotentialWrite = id;
    if (changesTrustedGuidance(method, args)) {
      const writeScope = classifyGuidanceWriteScope(method, args);
      recordWatermark(guidanceWrites, id, writeScope);
      if (!isGuidanceOnlyWrite(method, args)) recordWatermark(guidanceAccessWrites, id, writeScope);
    }
    return new Promise((resolve, reject) => {
      pending.set(id, {
        resolve,
        reject,
        method,
        ...(narrowing ? { narrowing } : {}),
        ...(replayKey !== undefined ? { replayKey } : {}),
        ...(entitlementExpandTenantId ? { entitlementExpandTenantId } : {}),
      });
      let startedNarrowing = false;
      try {
        if (narrowing) {
          onPrivilegeNarrowingStart?.({ requestId: id, ...narrowing });
          startedNarrowing = true;
        }
        thread.postMessage({ id, method, args } satisfies Request);
      } catch {
        pending.delete(id);
        if (startedNarrowing && narrowing) {
          void Promise.resolve(
            onPrivilegeNarrowingSettled?.({ requestId: id, ...narrowing, ok: false, code: 'OFFICE_WORKER_FAILED' }),
          ).catch(() => {});
        }
        reject(new OfficeError('OFFICE_WORKER_FAILED', 'Could not reach the Office storage Worker.'));
      }
    });
  }
  function call<Key extends OfficeMethod>(
    name: Key, ...args: Parameters<OfficeOperations[Key]>
  ): Promise<ReturnType<OfficeOperations[Key]>> {
    return invoke(name, args) as Promise<ReturnType<OfficeOperations[Key]>>;
  }
  async function useSkills(method: typeof skillMethods[number], credential: string, args: unknown[]) {
    const [registrationId, rawSelection] = args;
    requireOffice(skills && typeof registrationId === 'string' && args.length === (method === 'list_skills' ? 1 : 2),
      'INVALID_OPERATION', 'A current Office registration is required to use Skills.');
    if (method === 'select_skill' && rawSelection !== null) {
      const selection = rawSelection as Partial<OfficeSkillSelection> | undefined;
      requireOffice(selection && typeof selection === 'object' && typeof selection.id === 'string' &&
        typeof selection.revision === 'string' && /^[0-9a-f]{64}$/.test(selection.revision) &&
        (selection.path === undefined || typeof selection.path === 'string') &&
        (selection.fileRevision === undefined || typeof selection.fileRevision === 'string' && /^[0-9a-f]{64}$/.test(selection.fileRevision)),
        'INVALID_INPUT', 'Choose a current Skill reference.');
    }
    const sourceId = nextId;
    const scope = await call('readWorkerSkillScope', credential, registrationId);
    const access = {
      ...scope,
      isCurrent: () =>
        !fatal &&
        !closeRequested &&
        !hasPendingRestriction({ tenantId: scope.binding.tenantId, employeeId: scope.binding.employeeId }) &&
        isBeforeWatermark(guidanceWrites, sourceId, scope.binding.tenantId, scope.binding.employeeId),
    };
    try {
      return await (method === 'list_skills' ? skills.list(access) : skills.select(access, rawSelection as OfficeSkillSelection | null));
    } catch (error) {
      if (error instanceof Error && 'code' in error && ['SKILL_UNAVAILABLE', 'SKILL_REFERENCE_STALE'].some(code => code === error.code)) {
        throw new OfficeError(String(error.code), error.message);
      }
      throw error;
    }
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
      const credential = auth.slice(7);
      const result = await (method === 'list_skills' || method === 'select_skill' ? useSkills(method, credential, args) :
        invoke(method, [credential, ...args]));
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
    supportsOrganizationChanges,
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
          pending.clear();
          credentialScopes.clear();
          await stopped;
        }
      })();
      return closing;
    },
    provisionTenant: (input: ProvisionTenantInput) => call('provisionTenant', input),
    createUnitWithStaff: (...args: Parameters<OfficeOperations['createUnitWithStaff']>) => call('createUnitWithStaff', ...args),
    addPositionWithStaff: (...args: Parameters<OfficeOperations['addPositionWithStaff']>) => call('addPositionWithStaff', ...args),
    addEmployeeToPosition: (...args: Parameters<OfficeOperations['addEmployeeToPosition']>) => call('addEmployeeToPosition', ...args),
    createRoleKind: (...args: Parameters<OfficeOperations['createRoleKind']>) => call('createRoleKind', ...args),
    publishRoleKindVersion: (...args: Parameters<OfficeOperations['publishRoleKindVersion']>) => call('publishRoleKindVersion', ...args),
    deactivateRoleKind: (...args: Parameters<OfficeOperations['deactivateRoleKind']>) => call('deactivateRoleKind', ...args),
    changePositionRoleKind: (...args: Parameters<OfficeOperations['changePositionRoleKind']>) => call('changePositionRoleKind', ...args),
    publishPositionBrief: (...args: Parameters<OfficeOperations['publishPositionBrief']>) => call('publishPositionBrief', ...args),
    updatePositionApps: (...args: Parameters<OfficeOperations['updatePositionApps']>) => call('updatePositionApps', ...args),
    updatePositionSkills: (...args: Parameters<OfficeOperations['updatePositionSkills']>) => call('updatePositionSkills', ...args),
    submitAppRequest: (...args: Parameters<OfficeOperations['submitAppRequest']>) => call('submitAppRequest', ...args),
    reconfirmAppRequest: (...args: Parameters<OfficeOperations['reconfirmAppRequest']>) => call('reconfirmAppRequest', ...args),
    decideAppRequest: (...args: Parameters<OfficeOperations['decideAppRequest']>) => call('decideAppRequest', ...args),
    readAppRequest: (tenantId: string, requestId: string) => call('readAppRequest', tenantId, requestId),
    listAppRequests: (tenantId: string, query?: ListAppRequestsQuery) => call('listAppRequests', tenantId, query),
    readEmployeeEffectiveApps: (tenantId: string, employeeId: string) => call('readEmployeeEffectiveApps', tenantId, employeeId),
    listTenantEffectiveApps: (tenantId: string) => call('listTenantEffectiveApps', tenantId),
    hasPendingRestriction,
    transferEmployeePosition: (...args: Parameters<OfficeOperations['transferEmployeePosition']>) => call('transferEmployeePosition', ...args),
    initiateUnitHandoff: (...args: Parameters<OfficeOperations['initiateUnitHandoff']>) => call('initiateUnitHandoff', ...args),
    applyUnitHandoff: (...args: Parameters<OfficeOperations['applyUnitHandoff']>) => call('applyUnitHandoff', ...args),
    cancelUnitHandoff: (...args: Parameters<OfficeOperations['cancelUnitHandoff']>) => call('cancelUnitHandoff', ...args),
    readUnitHandoff: (tenantId: string, handoffId: string) => call('readUnitHandoff', tenantId, handoffId),
    listUnitHandoffs: (tenantId: string, unitId?: string) => call('listUnitHandoffs', tenantId, unitId),
    readUnitCharter: (tenantId: string, unitId: string) => call('readUnitCharter', tenantId, unitId),
    changeUnitCharter: (...args: Parameters<OfficeOperations['changeUnitCharter']>) => call('changeUnitCharter', ...args),
    ...(options.channelsEnabled === true ? { configurePrivateChannels: (entries: readonly PrivateChannelSeed[]) => call('configurePrivateChannels',entries) } : {}),
    readCompany: (tenantId: string) => call('readCompany', tenantId),
    editCompany: (tenantId: string, input: EditCompanyInput) => call('editCompany', tenantId, input),
    editOwnerOrganizationText: (tenantId: string, input: EditOrganizationTextInput) => call('editOwnerOrganizationText', tenantId, input),
    renameOrganization: (tenantId: string, input: RenameOrganizationInput) => call('renameOrganization', tenantId, input),
    readOrganization: (tenantId: string) => call('readOrganization', tenantId),
    ...(options.knowledgeEnabled === true && {
      listOwnerPublishedKnowledge: (tenantId:string, query?: {limit?:number; cursor?:string}) => call('listOwnerPublishedKnowledge',tenantId,query),
      readOwnerPublishedKnowledge: (tenantId:string, knowledgeId:string) => call('readOwnerPublishedKnowledge',tenantId,knowledgeId),
      publishCompanyKnowledge: (tenantId:string, knowledgeId:string, input:CompanyKnowledgeReleaseInput) => call('publishCompanyKnowledge',tenantId,knowledgeId,input),
    }),
    async readTrustedGuidance(binding: OfficeWorkerBinding) {
      const sourceId = nextId;
      const source = await call('readTrustedGuidance', binding);
      const hasCurrentAccess = () =>
        !fatal &&
        !closeRequested &&
        !hasPendingRestriction({ tenantId: binding.tenantId, employeeId: binding.employeeId }) &&
        isBeforeWatermark(guidanceAccessWrites, sourceId, binding.tenantId, binding.employeeId);
      return {
        source,
        hasCurrentAccess,
        isCurrent: () =>
          hasCurrentAccess() && isBeforeWatermark(guidanceWrites, sourceId, binding.tenantId, binding.employeeId),
      };
    },
    async readStaffingAuthority(...args: Parameters<OfficeOperations['readStaffingAuthority']>) {
      const [{ tenantId, employeeId }] = args;
      const sourceId = nextId;
      const authority = await call('readStaffingAuthority', ...args);
      const current = (id: string) => !hasPendingRestriction({ tenantId, employeeId: id }) &&
        isBeforeWatermark(guidanceWrites, sourceId, tenantId, id);
      return { authority, isCurrent: () => !fatal && !closeRequested && current(employeeId) && current(authority.headEmployeeId) };
    },
    async readStaffingRegistration(tenantId: string, input: ReadStaffingRegistrationInput) {
      const sourceId = nextId;
      const registration = await call('readStaffingRegistration', tenantId, input);
      return {
        registration,
        isCurrent: () =>
          !fatal &&
          !closeRequested &&
          !hasPendingRestriction({ tenantId, employeeId: input.employeeId }) &&
          isBeforeWatermark(guidanceWrites, sourceId, tenantId, input.employeeId),
      };
    },
    holdStaffingRegistration: (tenantId: string, input: HoldStaffingRegistrationInput) =>
      call('holdStaffingRegistration', tenantId, input),
    publishStaffingRegistration: (tenantId: string, input: PublishStaffingRegistrationInput) =>
      call('publishStaffingRegistration', tenantId, input),
    readWorkerPublication: (bindingId: string, runtimeInstanceId: string) =>
      call('readWorkerPublication', bindingId, runtimeInstanceId),
    configureInstallation: (input: OfficeWorkerBinding) => call('configureInstallation', input),
    revokeInstallation: (input: OfficeWorkerBinding) => call('revokeInstallation', input),
    restoreInstallation: (input: OfficeWorkerBinding, previousGrantId: string) => call('restoreInstallation', input, previousGrantId),
    sendChiefMessage: (tenantId: string, input: SendChiefMessageInput) => call('sendChiefMessage', tenantId, input),
    listChiefMessages: (tenantId: string, query?: ChiefMessagesQuery) => call('listChiefMessages', tenantId, query),
    listTasks: (tenantId: string, query?: TaskListQuery) => call('listTasks', tenantId, query),
    readTask: (tenantId: string, taskId: string) => call('readTask', tenantId, taskId),
    reviewHumanTask: (tenantId: string, taskId: string, input: HumanTaskReviewInput) =>
      call('reviewHumanTask', tenantId, taskId, input),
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
    canForwardAttention: (requestId: string) => call('canForwardAttention', requestId),
    acknowledgeAttention: (requestId: string) => call('acknowledgeAttention', requestId),
    acknowledgeHandoff: (requestId: string) => call('acknowledgeHandoff', requestId),
    readPublishedAttention: (filter: PublishedAttentionFilter) => call('readPublishedAttention', filter),
    setAttentionBatch: (bindingId: string, requestIds: readonly string[]) => call('setAttentionBatch', bindingId, requestIds),
    async captureAttentionPublication(filter: PublishedAttentionFilter) {
      const sourceId = nextId;
      const source = await call('readPublishedAttention', filter);
      return { source, isCurrent: () => !fatal && !closeRequested && lastPotentialWrite < sourceId };
    },
    async readAttentionSummaries(binding: OfficeWorkerBinding, requestIds: readonly string[]) {
      const sourceId = nextId;
      const source = await call('readAttentionSummaries', binding, requestIds);
      return { source, isCurrent: () => !fatal && !closeRequested && lastPotentialWrite < sourceId };
    },
    async prepareWorker(input: OfficeWorkerBinding): Promise<OfficeWorkerLaunch> {
      const { bindingId, credential } = await call('prepareWorker', input);
      credentialScopes.set(credential, {
        tenantId: input.tenantId,
        employeeId: input.employeeId,
        bindingId,
        agentId: input.agentId,
        incarnationId: input.incarnationId,
      });
      return { bindingId, config: { office: { endpoint, credential, ...(skills && { skillsEnabled: true as const }),
        ...(options.calendarEnabled === true ? { calendarEnabled: true as const } : {}),
        ...(options.knowledgeEnabled === true ? { knowledgeEnabled: true as const } : {}),
        ...(approvalCatalog?.length ? { requestableAppIds: approvalCatalog } : {}),
        ...(options.channelsEnabled === true ? { channelsEnabled: true as const } : {}) } } };
    },
    bindWorkerInstance: (bindingId: string, runtimeInstanceId: string) => call('bindWorkerInstance', bindingId, runtimeInstanceId),
    async discardUnstartedWorker(bindingId: string): Promise<void> {
      await call('discardUnstartedWorker', bindingId);
      for (const [credential, scope] of credentialScopes.entries()) {
        if (scope.bindingId === bindingId) credentialScopes.delete(credential);
      }
    },
    async onAppInstanceReleased(proof: AppReleaseProof): Promise<void> {
      const releasedBindingIds = await call('onAppInstanceReleased', proof);
      if (releasedBindingIds.length === 0) return;
      const released = new Set(releasedBindingIds);
      for (const [credential, scope] of credentialScopes.entries()) {
        if (released.has(scope.bindingId)) {
          credentialScopes.delete(credential);
        }
      }
    },
  };
}

export type OfficeService = Awaited<ReturnType<typeof openOfficeService>>;
