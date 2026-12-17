import { createApp, type AppAuthorContext, type ToolResult } from '@aotui/sdk';
import type { OfficeRef, OfficeSkillSelection } from '../contracts.js';
import type { EmployeeOperation } from '../service/employee-operations.js';
import type { DetailNavigation, Navigation, OfficeSnapshot, PreparedAttentionView } from '../service/projections.js';
import type { AttentionViewClaim } from '../service/workers.js';
import { OfficeClientError, connectOffice } from './client.js';
import type { SkillsPage } from './skill-view.js';
import { officeViews, READY_DELIVERIES_REF } from './views.js';

const PAGE_SIZE = 10;
const TICK_MS = 750;
const LEASE_MARGIN_MS = 250;
const RENEW_BEFORE_MS = 5000;

type PublishOutcome = { ok: true; details: OfficeSnapshot['details'] } | { ok: false; code: string; message: string };
type ProjectionAttempt = { attemptNo: number; asOfSeq: number; healthy: boolean; sourceEpoch?: number;
  attention?: { batchId: string; views: AttentionViewClaim[] } };
type CompletedWork = { taskId: string; deliveryConversationId?: string };

function wait(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new OfficeClientError('OFFICE_CLOSED', 'The Office instance is stopping.'));
      return;
    }
    const stop = () => {
      clearTimeout(timer);
      reject(new OfficeClientError('OFFICE_CLOSED', 'The Office instance is stopping.'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, delay);
    signal.addEventListener('abort', stop, { once: true });
  });
}

function failure(error: unknown): Extract<PublishOutcome, { ok: false }> {
  return error instanceof OfficeClientError ? { ok: false, code: error.code, message: error.message } :
    { ok: false, code: 'OFFICE_PROJECTION_FAILED', message: 'Office could not publish a current complete view.' };
}

function toolError(issue: Extract<PublishOutcome, { ok: false }>): ToolResult {
  return { success: false, error: { code: issue.code, message: issue.message } };
}

const sameTarget = (left: OfficeRef, right: OfficeRef): boolean => left.entity_type === right.entity_type && left.id === right.id;

export function createOfficeApp() {
  async function initialize(app: AppAuthorContext): Promise<void> {
    const call = connectOffice(app.launchConfig, app.signal);
    const launch = app.launchConfig?.office;
    const options = launch && typeof launch === 'object' && !Array.isArray(launch) ? launch : {};
    const calendarEnabled = 'calendarEnabled' in options && options.calendarEnabled === true;
    const knowledgeEnabled = 'knowledgeEnabled' in options && options.knowledgeEnabled === true;
    const channelsEnabled = 'channelsEnabled' in options && options.channelsEnabled === true;
    const skillsEnabled = 'skillsEnabled' in options && options.skillsEnabled === true;
    const requestableAppIds = 'requestableAppIds' in options && Array.isArray(options.requestableAppIds)
      ? options.requestableAppIds.filter((value): value is string => typeof value === 'string') : [];
    let registrationId: string | undefined;
    let leaseDeadline = 0;
    let attemptNo = 0;
    let ack: ProjectionAttempt | undefined;
    let lastSeq = 0;
    let signature: string | undefined;
    let navigation: Navigation = { details: [] };
    let preparedViews: PreparedAttentionView[] = [];
    let preparedBatchId: string | undefined;
    const dismissed = new Set<string>();
    let skillSelection: OfficeSkillSelection | null | undefined;
    let searchGeneration = 0;
    let queue = Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopping = false;

    function serialize<T>(work: () => Promise<T>): Promise<T> {
      const result = queue.then(work);
      queue = result.then(() => undefined, () => undefined);
      return result;
    }

    async function register(): Promise<void> {
      const deadline = performance.now() + 4000;
      for (;;) {
        const started = performance.now();
        try {
          const registration = await call('register');
          registrationId = registration.registrationId;
          attemptNo = registration.lastAttemptNo;
          leaseDeadline = started + registration.leaseMs - LEASE_MARGIN_MS;
          ack = undefined;
          signature = undefined;
          return;
        } catch (error) {
          if (!(error instanceof OfficeClientError) || error.code !== 'WORKER_BINDING_PENDING' || performance.now() >= deadline) throw error;
          await wait(30, app.signal);
        }
      }
    }

    function activeRegistration(): string {
      if (registrationId && !stopping && !app.signal.aborted && performance.now() < leaseDeadline) return registrationId;
      throw new OfficeClientError('LEASE_EXPIRED', 'The Office Worker requires a current lease.');
    }

    async function flushAck(): Promise<void> {
      if (!ack) return;
      const sent = ack;
      try {
        await call('projection', activeRegistration(), sent);
        if (ack === sent) ack = undefined;
      } catch (error) {
        if (error instanceof OfficeClientError && ['LEASE_EXPIRED', 'OFFICE_WORKER_UNAUTHORIZED'].includes(error.code)) throw error;
        // A lost acknowledgment keeps the exact attempt eligible for the next tick.
      }
    }

    async function fault(issue: Extract<PublishOutcome, { ok: false }>, alreadyRecorded = false): Promise<typeof issue> {
      if (!alreadyRecorded && signature !== undefined && !stopping && !app.signal.aborted) {
        app.publish(() => { throw new Error(issue.message); });
      }
      signature = undefined;
      if (issue.code === 'OFFICE_WORKER_UNAUTHORIZED') {
        stop();
        return issue;
      }
      if (issue.code === 'LEASE_EXPIRED') leaseDeadline = 0;
      if (registrationId && performance.now() < leaseDeadline && !app.signal.aborted) {
        ack = { attemptNo: ++attemptNo, asOfSeq: lastSeq, healthy: false };
        try { await flushAck(); } catch { /* Lease loss already fences the registration at the service. */ }
      }
      return issue;
    }

    async function publish(next: Navigation, completed?: CompletedWork): Promise<PublishOutcome> {
      try {
        const observed = await call('snapshot', activeRegistration(), next, completed?.deliveryConversationId, {
          dismissed: [...dismissed], prepared: preparedViews.map(view => view.requestId),
        });
        const { canCloseDeliveryConversation, attentionFrame, ...snapshot } =
          observed as typeof observed & { attentionFrame?: { navigation: Navigation; batchId: string; views: PreparedAttentionView[] } };
        if (attentionFrame) next = attentionFrame.navigation;
        let skillPage: SkillsPage | undefined;
        if (skillSelection !== undefined) {
          try {
            const items = await call('list_skills', activeRegistration());
            const selected = items.some(item => item.id === skillSelection?.id && item.revision === skillSelection?.revision)
              ? skillSelection : null;
            skillPage = { items, selected };
          } catch {
            skillPage = { items: [], selected: null, unavailable: true };
          }
        }
        activeRegistration();
        if (snapshot.asOfSeq < lastSeq) throw new OfficeClientError('OFFICE_PROJECTION_STALE', 'Office received an older snapshot.');
        if (completed) {
          const closeTask = snapshot.details.some(detail => detail.kind === 'task' && detail.target.id === completed.taskId &&
            !detail.actionable && !detail.canSubmitParent);
          if (closeTask || canCloseDeliveryConversation) {
            const keep = (target: OfficeRef): boolean =>
              !(closeTask && target.entity_type === 'task' && target.id === completed.taskId) &&
              !(canCloseDeliveryConversation && target.entity_type === 'dm' && target.id === completed.deliveryConversationId);
            next = { ...next, details: next.details.filter(item => keep(item.ref)) };
            snapshot.details = snapshot.details.filter(item => keep(item.target));
          }
        }
        const currentSignature = JSON.stringify({ snapshot, skillPage, batch: attentionFrame?.batchId, attention: attentionFrame?.views });
        if (currentSignature !== signature) {
          const result = app.publish(() => views.render(snapshot, skillPage));
          if (!result.ok) return fault({ ok: false, code: result.issue.code, message: result.issue.message }, true);
          const sourceEpoch = result.sourceEpoch;
          if (sourceEpoch === undefined || !Number.isSafeInteger(sourceEpoch) || sourceEpoch < 1) {
            app.publish(() => { throw new Error('Office requires the source revision from its successful Runtime publication.'); });
            return fault({ ok: false, code: 'OFFICE_SOURCE_EPOCH_REQUIRED',
              message: 'Office requires a compatible SDK with publication evidence.' }, true);
          }
          lastSeq = snapshot.asOfSeq;
          signature = currentSignature;
          const claims = (attentionFrame?.views ?? []).flatMap(({ detail, ...claim }) => {
            if (detail && !snapshot.details.some(item => sameTarget(item.target, detail) && item.kind !== 'unavailable')) return [];
            const viewId = detail ? detailViewId(detail) : app.readViewId(views.Home);
            return viewId ? [{ ...claim, viewId }] : [];
          });
          ack = {
            attemptNo: ++attemptNo,
            asOfSeq: lastSeq,
            healthy: true,
            sourceEpoch,
            ...(attentionFrame && { attention: { batchId: attentionFrame.batchId, views: claims } }),
          };
          if (attentionFrame?.batchId !== preparedBatchId && claims.length > 0) app.requestAttention();
          preparedBatchId = attentionFrame?.batchId;
          preparedViews = (attentionFrame?.views ?? []).filter(view => claims.some(claim => claim.requestId === view.requestId));
        }
        navigation = next;
        await flushAck();
        return { ok: true, details: snapshot.details };
      } catch (error) {
        return fault(failure(error));
      }
    }

    function detailViewId(ref: DetailNavigation['ref']): string | undefined {
      const { Organization, Task, Conversation, Knowledge, AppRequest } = views;
      if (ref.entity_type === 'dm' || ref.entity_type === 'channel' || ref.entity_type === 'thread')
        return app.readViewId(Conversation, ref.id);
      if (ref.entity_type === 'task') return app.readViewId(Task, ref.id);
      if (ref.entity_type === 'knowledge') return Knowledge && app.readViewId(Knowledge.type, ref.id);
      if (ref.entity_type === 'app_request') return AppRequest && app.readViewId(AppRequest.type, ref.id);
      return app.readViewId(Organization, ref.entity_type + '_' + ref.id);
    }

    async function openDetail(target: OfficeRef): Promise<ToolResult> {
      const selected = await call('open_detail', activeRegistration(), target, navigation.details).catch((error: unknown) => {
        if (error instanceof OfficeClientError && error.code === 'NOT_FOUND') {
          throw new OfficeClientError(error.code,
            'This Office item is unavailable. Choose a link from the current Home or SearchResults and pass the whole EntityRef as target.');
        }
        throw error;
      });
      if ('reminder' in selected) {
        const result = await publish({ ...navigation, search: {
          generation: String(++searchGeneration), visible: PAGE_SIZE, input: {}, targetReminderId: selected.reminder.id,
        } });
        return result.ok ? { success: true, data: { opened: 'reminder' } } : toolError(result);
      }
      const result = await publish(withDetail(selected));
      if (!result.ok) return toolError(result);
      const viewId = detailViewId(selected.ref);
      const detail = result.details.find(item => sameTarget(item.target, selected.ref));
      const readyDeliveries = detail?.kind === 'dm' && viewId ? detail.view.readyDeliveries.map(({ title }, index) => ({
        title, delivery_for: `${app.appId}.${viewId}.${READY_DELIVERIES_REF}[${index}]`,
      })) : [];
      return { success: true, data: { opened: selected.ref.entity_type, ...(viewId ? { view_id: viewId } : {}),
        ...(readyDeliveries.length ? { ready_deliveries: readyDeliveries } : {}) } };
    }

    function withDetail({ ref, window }: DetailNavigation): Navigation {
      const selected: DetailNavigation = { ref, ...(window && { window }) };
      const exists = navigation.details.some(item => sameTarget(item.ref, selected.ref));
      return { ...navigation, details: exists ?
        navigation.details.map(item => sameTarget(item.ref, selected.ref) ? selected : item) : [...navigation.details, selected] };
    }

    function run(work: () => Promise<ToolResult>): Promise<ToolResult> {
      return serialize(async () => {
        try { return await work(); } catch (error) { return toolError(failure(error)); }
      });
    }

    const views = officeViews(calendarEnabled, {
      search: input => run(async () => {
        if (input.operationKey !== undefined && (input.query !== undefined || input.entityTypes !== undefined ||
          input.scope !== undefined || input.within !== undefined)) {
          throw new OfficeClientError('INVALID_INPUT', 'Use the operation key on its own when looking up a receipt.');
        }
        const generation = String(++searchGeneration);
        const result = await publish({ ...navigation, search: { generation, visible: PAGE_SIZE, input } });
        return result.ok ? { success: true } : toolError(result);
      }),
      loadSearch: generation => run(async () => {
        const current = navigation.search;
        if (!current || current.generation !== generation) throw new OfficeClientError('SEARCH_REPLACED', 'Use the current search results.');
        const result = await publish({ ...navigation, search: { ...current, visible: current.visible + PAGE_SIZE } });
        return result.ok ? { success: true } : toolError(result);
      }),
      closeSearch: generation => run(async () => {
        if (navigation.search?.generation !== generation) throw new OfficeClientError('SEARCH_REPLACED', 'Use the current search results.');
        const result = await publish({ details: navigation.details });
        return result.ok ? { success: true } : toolError(result);
      }),
      open: target => run(() => openDetail(target)),
      openDm: employeeId => run(async () => {
        const opened = await call('execute', activeRegistration(), { kind: 'open_dm', employeeId });
        if (!('conversationId' in opened) || typeof opened.conversationId !== 'string') {
          throw new OfficeClientError('OFFICE_SERVICE_UNAVAILABLE', 'The Office service did not identify the conversation.');
        }
        return openDetail({ entity_type: 'dm', id: opened.conversationId });
      }),
      close: target => run(async () => {
        const added = preparedViews.filter(item => item.detail && sameTarget(item.detail, target) && !dismissed.has(item.requestId));
        for (const item of added) dismissed.add(item.requestId);
        const result = await publish({ ...navigation, details: navigation.details.filter(item => !sameTarget(item.ref, target)) });
        if (!result.ok) for (const item of added) dismissed.delete(item.requestId);
        return result.ok ? { success: true } : toolError(result);
      }),
      loadMessages: (conversationId, anchor, direction, count) => run(async () => {
        const current = navigation.details.find(item => item.ref.id===conversationId &&
          (item.ref.entity_type==='dm'||item.ref.entity_type==='channel'||item.ref.entity_type==='thread'));
        if (!current) throw new OfficeClientError('NOT_FOUND', 'The conversation is no longer open.');
        const window = await call('conversation_window', activeRegistration(), conversationId, current.window, anchor, direction, count);
        const { capacityLimited, ...nextWindow } = window;
        const result = await publish(withDetail({ ref: current.ref, window: nextWindow }));
        return result.ok ? { success: true, ...(capacityLimited ? { data: { capacity_limited: true } } : {}) } : toolError(result);
      }),
      execute: (operation: EmployeeOperation) => run(async () => {
        const receipt = await call('execute', activeRegistration(), operation).catch(async (error: unknown) => {
          if (error instanceof OfficeClientError && error.code === 'REVISION_CONFLICT') {
            // Give the caller the current view along with the rejection, before the periodic refresh.
            await publish(navigation);
          }
          throw error;
        });
        let completed: CompletedWork | undefined;
        if (operation.kind === 'update_task' &&
          (operation.command.kind === 'submit_work' || operation.command.kind === 'review_work')) {
          completed = { taskId: operation.observed.taskId };
        } else if (operation.kind === 'send_message' && operation.input.deliveryFor?.entity_type === 'task' &&
          'receiptId' in receipt && typeof receipt.receiptId === 'string') {
          completed = { taskId: operation.input.deliveryFor.id, deliveryConversationId: operation.conversationId };
        }
        const result = await publish(navigation, completed);
        return { success: true, data: { ...receipt,
          ...(result.ok ? {} : { projection: 'failed', issue: result.code }) } };
      }),
    }, knowledgeEnabled, channelsEnabled, skillsEnabled ? {
      browse: () => run(async () => {
        skillSelection ??= null;
        const result = await publish(navigation);
        return result.ok ? { success: true } : toolError(result);
      }),
      select: selection => run(async () => {
        skillSelection = await call('select_skill', activeRegistration(), selection);
        const result = await publish(navigation);
        return result.ok ? { success: true, ...(skillSelection && { data: { ...skillSelection } }) } : toolError(result);
      }),
      close: () => run(async () => {
        await call('select_skill', activeRegistration(), null);
        skillSelection = undefined;
        const result = await publish(navigation);
        return result.ok ? { success: true } : toolError(result);
      }),
    } : undefined, requestableAppIds, app.capabilities.includes('editableText'));
    app.defineViewTypes(views.types);

    async function tick(): Promise<void> {
      if (stopping) return;
      try {
        if (!registrationId || performance.now() >= leaseDeadline) {
          await fault({ ok: false, code: 'LEASE_EXPIRED', message: 'Office is obtaining a current Worker registration.' });
          await register();
        } else if (leaseDeadline - performance.now() < RENEW_BEFORE_MS) {
          const started = performance.now();
          const renewal = await call('renew', activeRegistration());
          leaseDeadline = started + renewal.leaseMs - LEASE_MARGIN_MS;
        }
        await publish(navigation);
      } catch (error) {
        if (error instanceof OfficeClientError && error.code === 'LEASE_EXPIRED') leaseDeadline = 0;
        await fault(failure(error));
      } finally {
        if (!stopping && !app.signal.aborted) timer = setTimeout(() => { void serialize(tick); }, TICK_MS);
      }
    }

    function stop(): void {
      stopping = true;
      if (timer !== undefined) clearTimeout(timer);
    }
    app.signal.addEventListener('abort', stop, { once: true });
    app.registerLifecycle({ async close() { stop(); await queue; } });

    await register();
    const initial = await publish(navigation);
    if (!initial.ok) throw new OfficeClientError(initial.code, initial.message);
    timer = setTimeout(() => { void serialize(tick); }, TICK_MS);
  }

  return createApp({ app_name: 'office', initialize,
    capabilities: ['attention', 'attention-payload', 'editableText', 'editableLineNumbers'] });
}
