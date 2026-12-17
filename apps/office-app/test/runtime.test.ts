import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createRuntime, type AppObservation, type IDesktop, type JsonObject, type RunningApp } from '@aotui/runtime';
import { adoptPresentation, projectDesktop } from '@aotui/runtime/adapters';
import { expect, it } from 'vitest';
import { openOfficeService, type OfficeWorkerBinding, type OfficeService } from '../dist/service/index.js';
import { initialCompany } from './fixtures/company.js';

type Actor = { app: RunningApp; desktop: IDesktop; bindingId: string; route: OfficeWorkerBinding };
type Employee = { employeeId: string; agentId: string; name: string; profile: string };
const financeUnit = 'finance';
const financePosition = 'finance-reviewer';
const employees = [
  { employeeId: 'maya', agentId: 'chief', name: 'Maya', profile: 'Chief reviewer' },
  { employeeId: 'alex', agentId: 'router', name: 'Alex', profile: 'Department reviewer' },
  { employeeId: 'david', agentId: 'exec', name: 'David', profile: 'Invoice reconciliation' },
] as const;
const rapidEmployee = { employeeId: 'rapid', agentId: 'rapid-agent', name: 'Rapid response employee', profile: '' };
const routeFor = (employee: Pick<Employee, 'employeeId' | 'agentId'>, tenantId = 'test'): OfficeWorkerBinding => ({
  tenantId, employeeId: employee.employeeId, agentId: employee.agentId,
  installationId: 'office_' + employee.employeeId, incarnationId: 'first', grantId: 'grant_' + employee.employeeId,
});
const chiefRoute = routeFor(employees[0]);
const routerRoute = routeFor(employees[1]);
const executorRoute = routeFor(employees[2]);

async function provisionRuntimeCompany(office: OfficeService, tenantId = 'test', employeePrefix = '') {
  const local = (employee: Employee) => ({ ...employee, employeeId: employeePrefix + employee.employeeId,
    agentId: (tenantId === 'test' ? '' : tenantId + '-') + employee.agentId });
  const chief = local(employees[0]);
  const reviewer = local(employees[1]);
  const executor = local(employees[2]);
  await office.provisionTenant(initialCompany({ tenantId, name: 'Example Co', overview: 'Review invoice evidence.' },
    chief, local({employeeId:'designer',agentId:'designer',name:'Designer',profile:''}), local(rapidEmployee)));
  await office.createUnitWithStaff(tenantId, {operationKey:'finance', unitId:financeUnit, name:'Finance',
    positionId:'finance-head', positionName:'Review lead', positionBrief:'Verify invoices.',
    overview:'Verify each invoice and its requirement.',charterBody:'Review invoice evidence.',employee:reviewer}, 'owner');
  await office.addPositionWithStaff(tenantId, { operationKey: 'finance-first-reviewer', unitId: financeUnit,
    positionId: financePosition, name: 'Invoice reviewer', brief: 'Check invoice evidence.', employee: executor });
  return [chief, reviewer, executor].map(employee => routeFor(employee, tenantId));
}

async function addUnitHead(office: OfficeService, operationKey: string, unitId: string, name: string,
  employee: Employee, binding: OfficeWorkerBinding) {
  await office.createUnitWithStaff(binding.tenantId, { operationKey, unitId, name, overview: '',
    charterBody: 'Coordinate and review the unit work.', positionId: unitId + '-head', positionName: 'Unit head',
    positionBrief: 'Manage the unit and review its work.', employee }, 'owner');
  await office.configureInstallation(binding);
}

async function startActor(runtime: ReturnType<typeof createRuntime>, office: OfficeService, route: OfficeWorkerBinding): Promise<Actor> {
  const launch = await office.prepareWorker(route);
  const desktop = await runtime.createDesktop();
  const modulePath = fileURLToPath(new URL('../dist/entry.js', import.meta.url));
  desktop.registerApp({ installationId: route.installationId, name: 'office', modulePath, config: launch.config });
  const opening = desktop.openApp(route.installationId);
  const instance = desktop.listApps().find(entry => entry.status === 'starting');
  if (!instance?.instanceId) throw new Error('Runtime did not identify the starting Office instance.');
  await office.bindWorkerInstance(launch.bindingId, instance.instanceId);
  return { app: await opening, desktop, bindingId: launch.bindingId, route };
}

async function observe(actor: Actor) {
  const turn = actor.desktop.beginTurn();
  try {
    const sample = await turn.observe([actor.app]);
    const app = sample.status === 'observed' ? sample.apps[0] : sample;
    if (app?.status !== 'observed') throw new Error('Office snapshot unavailable: ' + (app?.issue.code ?? 'empty'));
    return { turn, observation: app.observation };
  } catch (error) {
    turn.release();
    throw error;
  }
}

async function adopt(actor: Actor) {
  const { turn, observation } = await observe(actor);
  try {
    const adopted = turn.adopt({ turn, apps: [{
      appId: actor.app.appId, instanceId: actor.app.instanceId,
      views: observation.views.map(view => ({ viewId: view.id, toolIds: view.toolIds })),
      refs: observation.refs.map(ref => ({ viewId: ref.viewId, refId: ref.refId })),
      closeViewIds: observation.views.filter(view => view.canClose).map(view => view.id),
    }] });
    if (adopted.status !== 'adopted') throw new Error(adopted.issue.code);
    return { turn, observation };
  } catch (error) {
    turn.release();
    throw error;
  }
}

function locate(observation: AppObservation, viewType: string, name: string, containing?: string) {
  const candidates = observation.views.filter(view => view.type === viewType && (containing === undefined || view.body.includes(containing)));
  const named = candidates.find(view => view.name === containing);
  for (const view of named ? [named] : candidates) {
    const tool = observation.tools.find(tool => tool.name === name && view.toolIds.includes(tool.id));
    if (tool) return { view, tool };
  }
  return null;
}

function address(observation: AppObservation, viewType: string, slot: string, containing?: string): string {
  const view = observation.views.find(view => view.type === viewType && (containing === undefined || view.body.includes(containing)));
  if (!view) throw new Error('View unavailable: ' + viewType);
  return [observation.appId, view.id, slot].join('.');
}

function taskSignals(body: string | undefined) {
  const prefix = 'My task signals: ';
  return body?.split('\n').find(line => line.startsWith(prefix))?.slice(prefix.length).split(' · ').sort();
}

async function turnWithTool(actor: Actor, viewType: string, name: string, containing?: string) {
  const end = performance.now() + 5000;
  do {
    const active = await adopt(actor);
    const target = locate(active.observation, viewType, name, containing);
    if (target) return { ...active, ...target };
    active.turn.release();
    await delay(40);
  } while (performance.now() < end);
  throw new Error('Tool unavailable: ' + viewType + '.' + name + ' / ' + (containing ?? ''));
}

async function invoke(active: Awaited<ReturnType<typeof turnWithTool>>, args: JsonObject, refSlots: string[] = []) {
  try {
    const receipt = await active.turn.invoke({ invocationId: randomUUID(), kind: 'tool', appId: active.observation.appId,
      toolId: active.tool.id, viewId: active.view.id, args, refSlots });
    if (receipt.status !== 'completed') throw new Error('Invocation did not complete: ' + receipt.status +
      ('issue' in receipt ? ' (' + receipt.issue.code + ')' : ''));
    return receipt.result;
  } finally { active.turn.release(); }
}

async function openFrom(actor: Actor, slot: string) {
  const active = await turnWithTool(actor, 'Home', 'open_detail');
  const result = await invoke(active, { target: address(active.observation, 'Home', slot) }, ['target']);
  expect(result.success).toBe(true);
}

async function taskAction(actor: Actor, name: string, title: string, args: JsonObject) {
  const active = await turnWithTool(actor, 'TaskDetail', name, title);
  const result = await invoke(active, args);
  expect(result.success, JSON.stringify(result)).toBe(true);
  return result;
}

async function nativeTool(actor: Actor, viewType: string, name: string) {
  const { turn, observation } = await observe(actor);
  try {
    const target = locate(observation, viewType, name);
    if (!target) throw new Error('Office did not offer ' + viewType + '.' + name + '.');
    const presentation = projectDesktop({
      turn,
      apps: [{ appId: actor.app.appId, instanceId: actor.app.instanceId }],
      catalog: actor.desktop.listApps().map(app => ({ app })),
      capabilities: [],
      entrances: ['native'],
    });
    const tool = presentation.tools.find(candidate => candidate.route?.toolId === target.tool.id);
    if (!tool) throw new Error('Native projection did not offer ' + name + '.');
    const binding = adoptPresentation(actor.desktop, turn, presentation);
    if (binding.status !== 'adopted') throw new Error(binding.issue.code);
    return { turn, observation, view: target.view, modelViews: presentation.views, tool, invoke: (input: JsonObject) =>
      binding.invokeNative(tool.name, input, randomUUID()) };
  } catch (error) {
    turn.release();
    throw error;
  }
}

async function withOfficeRuntime(run: (runtime: ReturnType<typeof createRuntime>, office: OfficeService, dbPath: string) => Promise<void>,
  channelsEnabled?: true, calendarEnabled?: true, appRequestsEnabled?: true) {
  const root = await mkdtemp(join(tmpdir(), 'office-runtime-'));
  const dbPath = join(root, 'office.sqlite');
  const office = await openOfficeService({ dbPath, spaceId: 'test', launchId: 'test-launch', hostEpoch: 1,
    ...(channelsEnabled && { channelsEnabled }), ...(calendarEnabled && { calendarEnabled }),
    ...(appRequestsEnabled && {
      requestableAppIds: ['memory'], onPrivilegeNarrowingStart() {}, onPrivilegeNarrowingSettled() {}, onEntitlementChanged() {},
    }) });
  const runtime = createRuntime();
  try {
    for (const route of await provisionRuntimeCompany(office)) await office.configureInstallation(route);
    await run(runtime, office, dbPath);
  } finally {
    try {
      const close = await runtime.beginClose().completion;
      expect(close.resourcesReleased).toBe(true);
    } finally {
      await office.close();
      await rm(root, { recursive: true, force: true });
    }
  }
}

it('opens and decides a personal app request only for the observed requester and effective approver', async () => {
  await withOfficeRuntime(async (runtime, office) => {
    const requester = await startActor(runtime, office, executorRoute);
    const approver = await startActor(runtime, office, routerRoute);
    const unrelated = await startActor(runtime, office, chiefRoute);
    const reason = 'Keep the authorized evidence references across reviews.';
    const submitted = await invoke(await turnWithTool(requester, 'Home', 'request_app'),
      { app_id: 'memory', reason, operation_key: 'request-private-memory' });
    expect(submitted.success).toBe(true);
    const [original] = await office.listAppRequests('test', { employeeId: executorRoute.employeeId });
    expect(original).toMatchObject({ reason, state: 'pending_approval', currentApproverEmployeeId: routerRoute.employeeId });

    const search = await invoke(await turnWithTool(unrelated, 'Home', 'search'),
      { entity_types: ['app_request'], query: reason });
    expect(search.success).toBe(true);
    const { turn, observation } = await observe(unrelated);
    try {
      expect(observation.views.find(view => view.type === 'SearchResults')?.body).toContain('Search results (0/0)');
    } finally {
      turn.release();
    }
    const target = { entity_type: 'app_request', id: original!.requestId };
    const unavailable = await invoke(await turnWithTool(unrelated, 'Home', 'open_detail'), { target });
    expect(unavailable).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    const observedRequest = await turnWithTool(approver, 'Home', 'open_detail', 'David · memory');
    expect((await invoke(observedRequest, { target: address(observedRequest.observation, 'Home', 'approvals[0]') }, ['target'])).success).toBe(true);
    const decision = await turnWithTool(approver, 'AppRequestDetail', 'decide_app');
    expect(decision.view.body).toContain(reason);
    expect((await invoke(decision, { decision: 'approve', operation_key: 'grant-personal-memory' })).success).toBe(true);
    const approved = await office.readAppRequest('test', original!.requestId);
    expect(approved).toMatchObject({ state: 'approved', decidedByEmployeeId: routerRoute.employeeId, revision: 2 });
    expect(await office.readEmployeeEffectiveApps('test', executorRoute.employeeId)).toMatchObject({ approvedPersonalAppIds: ['memory'] });

    await office.addEmployeeToPosition('test', { operationKey: 'replacement-reviewer', positionId: financePosition,
      employee: { employeeId: 'peer', agentId: 'peer', name: 'Peer', profile: '' } });
    await office.addPositionWithStaff('test', { operationKey: 'alternate-position', unitId: financeUnit,
      positionId: 'alternate', name: 'Backup verifier', brief: 'Recheck records.',
      employee: { employeeId: 'backup', agentId: 'backup', name: 'Backup', profile: '' } });
    await office.transferEmployeePosition('test', executorRoute.employeeId, { operationKey: 'move-for-review',
      targetPositionId: 'alternate', expectedEmployeeRevision: 1 });
    const [recheck] = await office.listAppRequests('test', { employeeId: executorRoute.employeeId, state: 'needs_reconfirmation' });
    expect(recheck).toMatchObject({ reason, priorApprovalId: original!.requestId });
    expect((await invoke(await turnWithTool(requester, 'Home', 'open_detail'), {
      target: { entity_type: 'app_request', id: recheck!.requestId },
    })).success).toBe(true);
    const reconfirm = await turnWithTool(requester, 'AppRequestDetail', 'reconfirm_app');
    expect(reconfirm.view.body).toContain(reason);
    expect((await invoke(reconfirm, { reason: 'Keep current verification records.', operation_key: 'reconfirm-memory' })).success).toBe(true);
    expect(await office.readAppRequest('test', recheck!.requestId)).toMatchObject({ state: 'pending_approval', revision: 2 });
    expect(await office.readEmployeeEffectiveApps('test', executorRoute.employeeId)).toMatchObject({
      approvedPersonalAppIds: [], retainedForReReviewAppIds: ['memory'],
    });
    expect((await invoke(await turnWithTool(requester, 'Home', 'search'), { operation_key: 'reconfirm-memory' })).success).toBe(true);
    const receipt = await observe(requester);
    try {
      expect(receipt.observation.views.find(view => view.type === 'SearchResults')?.body).toContain('Open verified target');
    } finally {
      receipt.turn.release();
    }
  }, undefined, undefined, true);
});

async function releaseActor(office: OfficeService, actor: Actor) {
  expect((await actor.app.beginClose().completion).resourcesReleased).toBe(true);
  await office.onAppInstanceReleased({ reason: 'close_released', hostEpoch: 1, agentId: actor.route.agentId,
    installationId: actor.route.installationId, incarnationId: actor.route.incarnationId,
    runtimeInstanceId: actor.app.instanceId, releasedAtMs: Date.now() });
}

async function createTask(actor: Actor, title: string, args: JsonObject) {
  const active = await turnWithTool(actor, 'Home', 'create_task');
  const result = await invoke(active, { title, brief: 'Complete ' + title + '.', operation_key: title, ...args });
  if (!result.success || typeof result.data?.taskId !== 'string') throw new Error(JSON.stringify(result));
  return result.data.taskId;
}

async function openTask(actor: Actor, taskId: string) {
  const active = await turnWithTool(actor, 'Home', 'open_detail');
  expect((await invoke(active, { target: { entity_type: 'task', id: taskId } })).success).toBe(true);
}

async function openActionableTask(actor: Actor, title: string) {
  const label = '- [' + title + '](tasks[';
  const active = await turnWithTool(actor, 'Home', 'open_detail', label);
  const row = active.view.body.split('\n').find(line => line.startsWith(label));
  const slot = row?.match(/\]\((tasks\[\d+\]):EntityRef\)/)?.[1];
  if (!slot) {
    active.turn.release();
    throw Error('No current Home task link for ' + title);
  }
  expect((await invoke(active, { target: address(active.observation, 'Home', slot) }, ['target'])).success).toBe(true);
}

async function sendEmployeeDm(actor: Actor, employeeId: string, operationKey: string, content: string) {
  const select = await turnWithTool(actor, 'Home', 'open_detail');
  expect((await invoke(select, { target: { entity_type: 'employee', id: employeeId } })).success).toBe(true);
  const openDm = await turnWithTool(actor, 'OrganizationDetail', 'open_dm');
  expect((await invoke(openDm, {})).success).toBe(true);
  const send = await turnWithTool(actor, 'Conversation', 'send_message');
  expect((await invoke(send, { operation_key: operationKey, content, request_attention: false })).success).toBe(true);
}

async function startAdditionalExecutor(runtime: ReturnType<typeof createRuntime>, office: OfficeService, id: string, name: string) {
  const employee = { employeeId: id, agentId: id, name, profile: '' };
  await office.addEmployeeToPosition('test', { operationKey: 'add-' + id, positionId: financePosition, employee });
  const route = routeFor(employee);
  await office.configureInstallation(route);
  return startActor(runtime, office, route);
}

it('completes an empty daily review once from the real organization design Worker', () =>
  withOfficeRuntime(async (runtime, office, dbPath) => {
    const db = new Database(dbPath, { fileMustExist: true });
    try {
      // The empty company existed before its most recent local review time.
      db.prepare('UPDATE tenants SET created_at = ? WHERE tenant_id = ?').run(Date.now() - 86_400_000, 'test');
      const designRoute = routeFor({employeeId:'designer',agentId:'designer'});
      await office.configureInstallation(designRoute);
      const designer = await startActor(runtime, office, designRoute);
      const due = await turnWithTool(designer, 'Home', 'resolve_reminder', 'Review day:');
      const statistics = due.view.body.split('\n').filter(line => line.includes('days: {'));
      expect(statistics).toHaveLength(2);
      expect(statistics.every(line => line.includes('"deliverables":0'))).toBe(true);
      const target = address(due.observation, 'Home', 'reminders[0]');
      const command = { target, decision: 'acknowledge', operation_key: 'empty-daily-review',
        daily_review: { disposition: 'no_recommendation' } };
      expect(await invoke(due, command, ['target'])).toMatchObject({ success: true });
      const stored = () => db.prepare('SELECT status, completion_receipt_key FROM daily_review_runs').all();
      expect(stored()).toEqual([{ status: 'completed', completion_receipt_key: 'empty-daily-review' }]);
      await delay(1100);
      expect(stored()).toEqual([{ status: 'completed', completion_receipt_key: 'empty-daily-review' }]);
      expect((await office.listTasks('test')).items).toEqual([]);
    } finally { db.close(); }
  }, undefined, true), 20_000);

it('drives three Office Workers through cold Chief review, long Markdown delivery and cross-turn replay',
  () => withOfficeRuntime(async (runtime, office) => {
    const ownerGoal = await office.sendChiefMessage('test', { operationKey: 'owner-goal', content: 'Review eight invoices and write a verification SOP.' });
    const [coldRequest] = await office.listPendingAttentions();
    expect(coldRequest?.employeeId).toBe('maya');
    await office.acknowledgeAttention(coldRequest!.requestId);
    const laterNote = await office.sendChiefMessage('test', { operationKey: 'later-note', content: 'A separate note for tomorrow.' });
    let chief = await startActor(runtime, office, chiefRoute);
    const original = await adopt(chief);
    try {
      expect(original.observation.vstatic).toBeUndefined();
      const published = await office.readPublishedAttention({ bindingId: chief.bindingId, runtimeInstanceId: chief.app.instanceId,
        requestIds: [coldRequest!.requestId] });
      expect(published?.requestIds).toEqual([coldRequest!.requestId]);
      expect(published?.sourceEpoch).toBeTypeOf('number');
      expect(original.observation).toHaveProperty('sample.sourceEpoch', published?.sourceEpoch);
    } finally { original.turn.release(); }
    await openFrom(chief, 'conversations[0]');
    const acknowledge = await turnWithTool(chief, 'Conversation', 'send_message');
    expect((await invoke(acknowledge, { operation_key: 'chief-note', content: 'I received the two messages.', request_attention: false }))
      .success).toBe(true);
    const findOriginal = await turnWithTool(chief, 'Home', 'search');
    expect((await invoke(findOriginal, { query: 'Review eight invoices', entity_types: ['message'] })).success).toBe(true);
    const chiefCreate = await nativeTool(chief, 'Home', 'create_task');
    let rootTaskId: string;
    try {
      const conversation = chiefCreate.modelViews.find(view => view.content.includes('view_type="Conversation"'));
      expect(conversation?.content).toContain('[Owner message 1](messages[0]:EntityRef)');
      expect(conversation?.content).toContain('[Owner message 2](messages[1]:EntityRef)');
      expect(conversation?.content).toContain('[Message 3](messages[2]:EntityRef) · Maya');
      expect(conversation?.content).toContain('Reply to the Owner here with `send_message`');
      expect(conversation?.content).toContain('the exact Owner message Ref as `origin_message`');
      expect(conversation?.content.match(/`origin_message`/g)).toHaveLength(1);
      expect(chiefCreate.modelViews.find(view => view.viewId === 'search')?.content)
        .toContain('[Owner message 1](results[0]:EntityRef)');
      const chiefHomeView = chiefCreate.observation.views.find(view => view.type === 'Home')?.body ?? '';
      expect(chiefHomeView.indexOf('### People')).toBeGreaterThan(-1);
      expect(chiefHomeView.indexOf('### People')).toBeLessThan(chiefHomeView.indexOf('My employee reference for personal commitments'));
      expect(chiefCreate.tool.inputSchema).toMatchObject({ properties: { args: { properties: {
        parent_task: { description: expect.stringContaining('refSlots') },
        origin_message: { description: expect.stringContaining('exact Owner message') },
        internal_only: { description: expect.stringContaining('with no originating Owner request') },
      } } } });
      const assignee = address(chiefCreate.observation, 'Home', 'people[0]');
      const origin = address(chiefCreate.observation, 'Conversation', 'messages[0]');
      const source = { status: 'ready', value: { entity_type: 'message', id: ownerGoal.message.messageId } };
      expect(chiefCreate.turn.inspectRef(origin, 'value')).toEqual(source);
      expect(chiefCreate.turn.inspectRef(address(chiefCreate.observation, 'SearchResults', 'results[0]'), 'value')).toEqual(source);
      const args = { title: 'Invoice review', brief: 'Review eight invoices and deliver a verification SOP.', assignee,
        due_at: '2027-01-02T03:04:05Z' };
      const invalidSource = { kind: 'invocation', result: { status: 'completed',
        result: { success: false, error: { code: 'INVALID_INPUT' } } } };
      expect(await chiefCreate.invoke({ args: { ...args, operation_key: 'missing-source' }, refSlots: ['assignee'] }))
        .toMatchObject(invalidSource);
      expect(await chiefCreate.invoke({
        args: { ...args, operation_key: 'two-sources', origin_message: origin, internal_only: true },
        refSlots: ['assignee', 'origin_message'],
      })).toMatchObject(invalidSource);
      expect(await chiefCreate.invoke({
        args: { ...args, operation_key: 'chief-is-not-owner', origin_message: address(chiefCreate.observation, 'Conversation', 'messages[2]') },
        refSlots: ['assignee', 'origin_message'],
      })).toMatchObject({ kind: 'invocation', result: { status: 'completed',
        result: { success: false, error: { code: 'NOT_FOUND' } } } });
      expect((await office.listTasks('test')).items).toEqual([]);

      const rootReceipt = await chiefCreate.invoke({
        args: { ...args, operation_key: 'root', origin_message: origin }, refSlots: ['assignee', 'origin_message'],
      });
      if (rootReceipt.kind !== 'invocation' || rootReceipt.result.status !== 'completed' ||
        !rootReceipt.result.result.success || typeof rootReceipt.result.result.data?.taskId !== 'string') {
        throw new Error('Office did not create the Owner-origin root.');
      }
      rootTaskId = rootReceipt.result.result.data.taskId;
    } finally { chiefCreate.turn.release(); }
    expect((await office.readTask('test', rootTaskId)).task).toMatchObject({
      internalOnly: false,
      originMessageRef: { conversationId: ownerGoal.message.conversationId, messageId: ownerGoal.message.messageId },
    });
    const router = await startActor(runtime, office, routerRoute);
    await openFrom(router, 'tasks[0]');
    const wrongChild = await turnWithTool(router, 'Home', 'create_task');
    expect(await invoke(wrongChild, {
      operation_key: 'child-source-override', title: 'Change source', brief: 'Attempt to override the parent source.',
      assignee: address(wrongChild.observation, 'Home', 'people[0]'),
      parent_task: address(wrongChild.observation, 'Home', 'tasks[0]'),
      origin_message: { entity_type: 'message', id: laterNote.message.messageId },
    }, ['assignee', 'parent_task'])).toMatchObject({ success: false, error: { code: 'INVALID_INPUT' } });
    const routerCreate = await turnWithTool(router, 'Home', 'create_task');
    const childReceipt = await invoke(routerCreate, { operation_key: 'child', title: 'Check invoice evidence',
      brief: 'Check invoice differences and include the source rows.',
      assignee: address(routerCreate.observation, 'Home', 'people[0]'),
      parent_task: address(routerCreate.observation, 'Home', 'tasks[0]'),
    }, ['assignee', 'parent_task']);
    expect(childReceipt.success).toBe(true);
    const childId = (childReceipt.success && childReceipt.data?.taskId) as string;
    const executor = await startActor(runtime, office, executorRoute);
    const homeSelection = await nativeTool(executor, 'Home', 'open_detail');
    try {
      const taskRef = address(homeSelection.observation, 'Home', 'tasks[0]');
      const example = { args: { target: taskRef }, refSlots: ['target'] };
      expect(homeSelection.view.body).toContain('[Check invoice evidence](tasks[0]:EntityRef)');
      expect(homeSelection.modelViews.find(view => view.viewId === 'root')?.content)
        .toContain('Open an item with `open_detail` and its complete EntityRef.');
      expect(homeSelection.turn.inspectRef(taskRef, 'value')).toEqual({ status: 'ready', value: { entity_type: 'task', id: childId } });
      const unavailable = await homeSelection.invoke({ args: { target: { entity_type: 'task', id: 'tasks[0]' } }, refSlots: [] });
      expect(unavailable).toMatchObject({ kind: 'invocation', result: { status: 'completed', admitted: true,
        result: { success: false, error: { code: 'NOT_FOUND', message: expect.stringContaining('current Home or SearchResults') } } } });
      const privateMessage = await homeSelection.invoke({
        args: { target: { entity_type: 'message', id: ownerGoal.message.messageId } }, refSlots: [],
      });
      if (unavailable.kind !== 'invocation' || unavailable.result.status !== 'completed') throw new Error('Expected an Office rejection.');
      expect(privateMessage).toMatchObject({ kind: 'invocation', result: { status: 'completed', result: unavailable.result.result } });
      expect(await homeSelection.invoke(example)).toMatchObject({ kind: 'invocation',
        result: { status: 'completed', result: { success: true, data: { opened: 'task', view_id: expect.any(String) } } } });
    } finally { homeSelection.turn.release(); }

    const search = await turnWithTool(executor, 'Home', 'search');
    expect((await invoke(search, { query: 'Check invoice', entity_types: ['task'], scope: 'mine' })).success).toBe(true);
    const searchSelection = await nativeTool(executor, 'Home', 'open_detail');
    try {
      const taskRef = address(searchSelection.observation, 'SearchResults', 'results[0]');
      expect(searchSelection.turn.inspectRef(taskRef, 'value')).toEqual({ status: 'ready', value: { entity_type: 'task', id: childId } });
      const taskView = searchSelection.observation.views.find(view => view.type === 'TaskDetail');
      expect(taskView?.name).toBe('Check invoice evidence');
      expect(taskView?.body).not.toContain('parent_task:EntityRef');
      expect(await searchSelection.invoke({ args: { target: taskRef }, refSlots: ['target'] })).toMatchObject({
        kind: 'invocation', result: { status: 'completed', result: { success: true, data: { view_id: taskView?.id } } },
      });
    } finally { searchSelection.turn.release(); }
    const openChild = await turnWithTool(router, 'Home', 'open_detail');
    const openRootBody = openChild.observation.views.find(view => view.type === 'TaskDetail' && view.name === 'Invoice review')?.body;
    expect(openRootBody).toContain('[this root task](parent_task:EntityRef)');
    expect(openRootBody).toContain('Check 1 unsettled child task');
    expect((await invoke(openChild, { target: address(openChild.observation, 'TaskDetail', 'related[2]', 'Invoice review') }, ['target'])).success)
      .toBe(true);
    const old = await nativeTool(executor, 'TaskDetail', 'submit_work');
    try {
      await taskAction(router, 'update_requirements', 'Check invoice evidence',
        { operation_key: 'child-v2', reason: 'Separate freight.', brief: 'Check invoice differences and list freight separately.' });
      expect(await old.invoke({ view_id: old.view.id, refSlots: [],
        args: { operation_key: 'obsolete', result: 'Here is the original answer.' } })).toMatchObject({
        kind: 'invocation', result: { status: 'completed', result: { success: false, error: { code: 'REVISION_CONFLICT' } } },
      });
    } finally { old.turn.release(); }
    const current = await nativeTool(executor, 'TaskDetail', 'submit_work');
    try {
      // The first observation after a rejected stale write already shows the current requirements.
      expect(current.view.body).toContain('Requirements v2');
      expect(current.view.body).toContain('list freight separately');
      expect(current.tool.inputSchema).toMatchObject({
        required: ['view_id', 'args', 'refSlots'],
        properties: { args: { required: ['operation_key', 'result'], additionalProperties: false, properties: {
          result: { description: expect.stringContaining('source names or record identifiers') },
          links: { description: expect.stringContaining('sources supplied as text in the result') },
        } } },
      });
      const parentRef = address(current.observation, 'TaskDetail', 'related[2]');
      const submission = { operation_key: 'submit-first', result: 'Differences are 9,000 and 5,200.', links: [parentRef] };
      expect(await current.invoke({ view_id: 'home', args: submission, refSlots: ['links[0]'] }))
        .toMatchObject({ kind: 'rejected', issue: { code: 'TOOL_UNAVAILABLE', path: '$.view_id' } });
      expect(await current.invoke({ view_id: current.view.id, args: submission, refSlots: [] })).toMatchObject({
        kind: 'invocation', result: { status: 'rejected', admitted: false,
          issue: { code: 'TOOL_INVALID_ARGS', path: '$.args.links[0]' } },
      });
      const tooLong = { ...submission, result: '核'.repeat(5462) };
      expect(await current.invoke({ view_id: current.view.id, args: tooLong, refSlots: ['links[0]'] })).toMatchObject({
        kind: 'invocation', result: { status: 'completed', result: { success: false,
          error: { code: 'INVALID_INPUT', message: 'Invalid submitted work. Use at most 16384 UTF-8 bytes.' } } },
      });
      expect(current.tool.inputSchema).toMatchObject({ properties: { args: { properties: {
        result: { description: expect.stringContaining('16384 UTF-8 bytes') },
      } } } });
      expect(await current.invoke({ view_id: current.view.id, args: submission, refSlots: ['links[0]'] })).toMatchObject({
        kind: 'invocation', result: { status: 'completed', result: { success: true } },
      });
    } finally { current.turn.release(); }
    expect((await office.readTask('test', childId)).submissions[0]?.evidenceLinks)
      .toEqual([{ entity_type: 'task', id: rootTaskId }]);
    const waiting = await nativeTool(executor, 'Home', 'open_detail');
    try {
      expect(waiting.observation.views.some(view => view.type === 'TaskDetail' && view.name === 'Check invoice evidence')).toBe(false);
      expect(taskSignals(waiting.view.body)).toBeUndefined();
    } finally { waiting.turn.release(); }
    const firstChildReview = await turnWithTool(router, 'TaskDetail', 'review_work', 'Check invoice evidence');
    expect(firstChildReview.observation.views.find(view => view.type === 'Home')?.body).toContain(
      'pending review · requirements v2 · Your review: submission v1 by David. Open with `Home.open_detail`.',
    );
    expect((await invoke(firstChildReview,
      { operation_key: 'needs-freight', decision: 'revise', feedback: 'Add the separately listed freight.' })).success).toBe(true);
    const returned = await nativeTool(router, 'Home', 'open_detail');
    try {
      expect(returned.view.body).toContain('[Check invoice evidence](delegated[0]:EntityRef) · revision requested');
      expect(returned.view.body).not.toContain('Your review:');
      expect(returned.observation.views.some(view => view.type === 'TaskDetail' && view.name === 'Check invoice evidence')).toBe(false);
    } finally { returned.turn.release(); }
    await openActionableTask(executor, 'Check invoice evidence');
    const attemptedReplay = await turnWithTool(executor, 'TaskDetail', 'submit_work', 'Add the separately listed freight.');
    expect(await invoke(attemptedReplay, {
      operation_key: 'submit-first', result: 'Differences are 9,000 and 5,200.',
      links: [address(attemptedReplay.observation, 'TaskDetail', 'related[2]')],
    }, ['links[0]'])).toMatchObject({ success: false, error: { code: 'OPERATION_KEY_CONFLICT' } });
    const revision = await turnWithTool(executor, 'TaskDetail', 'submit_work', 'Add the separately listed freight.');
    expect((await invoke(revision, { operation_key: 'submit-current', result: 'Differences are 9,000 and 5,200. Freight is 680.' })).success).toBe(true);
    await openActionableTask(router, 'Check invoice evidence');
    const secondChildReview = await turnWithTool(router, 'TaskDetail', 'review_work', 'Check invoice evidence');
    expect(secondChildReview.observation.views.find(view => view.type === 'Home')?.body).toContain(
      'pending review · requirements v2 · Your review: submission v2 by David. Open with `Home.open_detail`.',
    );
    expect((await invoke(secondChildReview, { operation_key: 'accept-child', decision: 'accept' })).success).toBe(true);
    expect((await office.readTask('test', rootTaskId)).task.status).toBe('assigned');
    expect((await office.readTask('test', childId)).submissions.map(submission => submission.reqVersion)).toEqual([2, 2]);
    const settledRootView = await adopt(router);
    try {
      const settledRootBody = settledRootView.observation.views.find(view => view.type === 'TaskDetail' && view.name === 'Invoice review')?.body;
      expect(settledRootBody).toContain('[this root task](parent_task:EntityRef)');
      expect(settledRootBody).toContain('Split independent child tasks');
    } finally { settledRootView.turn.release(); }
    const formerChief = chief.app.instanceId;
    await releaseActor(office, chief);
    const report = [
      '### Findings\n\n- [x] Verified each purchase order and goods receipt.',
      '| Invoice | PO | GRN | Difference |\n| --- | --- | --- | --- |\n| INV04 | PO04 | GRN04 | **9,000** |\n| INV07 | PO07 | GRN07 | **5,200** |',
      '### SOP\n\n1. Reconcile.\n2. Verify.\n3. Audit.\n\n> 运费 680 元单列。',
      '```json\n{"freight": 680, "note": "Reviewed & separate"}\n```',
      '### Verification notes\n\n' + Array.from({ length: 100 }, (_, index) =>
        '- Row ' + (index + 1) + ': compared signed originals and retained both record IDs and the difference calculation.').join('\n'),
    ].join('\n\n');
    expect(Buffer.byteLength(report)).toBeGreaterThan(8192);
    expect(Buffer.byteLength(report)).toBeLessThan(16384);
    await taskAction(router, 'submit_work', 'Invoice review', { operation_key: 'submit-root',
      result: report });
    const submitterHome = await nativeTool(router, 'Home', 'open_detail');
    try {
      const xml = submitterHome.modelViews.find(view => view.viewId === submitterHome.view.id)?.content;
      expect(xml).toContain('# Office · Alex');
      expect(xml).not.toContain('[Invoice review]');
      expect(xml).not.toContain('Your review:');
      const submitted = submitterHome.observation.views.find(view => view.type === 'TaskDetail' && view.name === 'Invoice review');
      expect(submitted).toBeUndefined();
      expect(locate(submitterHome.observation, 'TaskDetail', 'review_work', 'Invoice review')).toBeNull();
    } finally { submitterHome.turn.release(); }
    expect(await office.readTask('test', rootTaskId)).toMatchObject({
      task: { status: 'pending_review' }, submissions: [{ subVersion: 1, reqVersion: 1, resultMarkdown: report }],
    });
    await openTask(router, rootTaskId);
    const submittedRoot = await adopt(router);
    try {
      const body = submittedRoot.observation.views.find(view => view.type === 'TaskDetail' && view.name === 'Invoice review')?.body;
      expect(body).toContain('**Status:** pending review');
      expect(body).not.toContain('parent_task:EntityRef');
    } finally { submittedRoot.turn.release(); }
    chief = await startActor(runtime, office, chiefRoute);
    expect(chief.app.instanceId).not.toBe(formerChief);
    const chiefTask = await nativeTool(chief, 'Home', 'open_detail');
    try {
      expect(chiefTask.observation.views.some(view => view.type === 'TaskDetail' || view.type === 'Conversation')).toBe(false);
      expect(chiefTask.modelViews.find(view => view.viewId === chiefTask.view.id)?.content).toContain(
        '[Invoice review](tasks[0]:EntityRef) · pending review · requirements v1 · Your review: submission v1 by Alex. Open with `Home.open_detail`.',
      );
      expect(await chiefTask.invoke({ args: { target: address(chiefTask.observation, 'Home', 'tasks[0]') }, refSlots: ['target'] }))
        .toMatchObject({ kind: 'invocation', result: { status: 'completed', result: { success: true, data: { opened: 'task' } } } });
    } finally { chiefTask.turn.release(); }
    const review = await nativeTool(chief, 'TaskDetail', 'review_work');
    try {
      const summary = review.view.body.split('## Requirements v')[0];
      expect(summary).toContain('**Status:** pending review');
      expect(summary).toContain('**Assignee:** [Alex](related[0]:EntityRef)');
      expect(summary).toContain('**Reviewer:** [Maya](related[1]:EntityRef)');
      expect(summary).toContain('**Task revision:** 2');
      expect(summary).toContain('**Current submission:** v1 · requirements v1');
      expect(summary).toContain('**Due:** 2027-01-02T03:04:05.000Z');
      expect(summary).toContain('**Formal delivery:** in execution');
      expect(summary).toContain('**Next:** Review submission v1');
      expect(review.view.body.includes(report)).toBe(true);
      const xml = review.modelViews.find(view => view.viewId === review.view.id)?.content;
      expect(xml?.includes('&gt; 运费 680 元单列。')).toBe(true);
      expect(xml?.includes('Reviewed &amp; separate')).toBe(true);
      expect(await review.invoke({ view_id: review.view.id, args: { decision: 'accept', operation_key: 'accept-root' }, refSlots: [] }))
        .toMatchObject({ kind: 'invocation', result: { status: 'completed', result: { success: true } } });
    } finally { review.turn.release(); }

    const origin = await nativeTool(chief, 'Home', 'open_detail');
    let openedConversation: Awaited<ReturnType<typeof origin.invoke>>;
    try {
      const xml = origin.modelViews.find(view => view.viewId === origin.view.id)?.content;
      expect(xml).toContain('[Invoice review](tasks[0]:EntityRef) · accepted');
      expect(xml).toContain('formal delivery requires attention');
      expect(xml).not.toContain('Your review:');
      expect(locate(origin.observation, 'TaskDetail', 'review_work', 'Invoice review')).toBeNull();
      const approved = origin.observation.views.find(view => view.type === 'TaskDetail')!;
      const approvedSummary = approved.body.split('## Requirements v')[0];
      expect(approvedSummary).toContain('**Status:** accepted');
      expect(approvedSummary).toContain('**Formal delivery:** accepted awaiting chief delivery');
      expect(approvedSummary).toContain('against the accepted result');
      expect(approvedSummary).toContain('Ready for formal delivery as `delivery_for`');
      expect(approvedSummary).toContain('[this root task](delivery_task:EntityRef)');
      expect(approvedSummary).toContain('## Review decision');
      expect(approvedSummary).toContain('[Original Owner message](related[3]:EntityRef)');
      expect(approved.body.includes(report)).toBe(true);
      openedConversation = await origin.invoke({ args: { target: address(origin.observation, 'TaskDetail', 'related[3]') }, refSlots: ['target'] });
    } finally { origin.turn.release(); }

    const deliver = await turnWithTool(chief, 'Conversation', 'send_message');
    const formal = { content: report, request_attention: false };
    expect(deliver.view.body).toContain('[Invoice review](ready_deliveries[0]:EntityRef) · [Owner message 1](messages[0]:EntityRef)');
    const deliveryFor = address(deliver.observation, 'Conversation', 'ready_deliveries[0]');
    expect(openedConversation).toMatchObject({ kind: 'invocation', result: { status: 'completed', result: { success: true,
      data: { opened: 'dm', ready_deliveries: [{ title: 'Invoice review', delivery_for: deliveryFor }] } } } });
    const sent = await invoke(deliver, { ...formal, operation_key: 'delivery', delivery_for: deliveryFor }, ['delivery_for']);
    expect(sent).toMatchObject({ success: true, data: { receiptId: expect.any(String), messageId: expect.any(String) } });
    if (!sent.success) throw new Error('The formal delivery was rejected.');
    const afterDelivery = await nativeTool(chief, 'Home', 'open_detail');
    try {
      expect(afterDelivery.observation.views.some(view => view.type === 'TaskDetail' && view.name === 'Invoice review')).toBe(false);
    } finally { afterDelivery.turn.release(); }
    await openTask(chief, rootTaskId);
    const replay = await nativeTool(chief, 'Conversation', 'send_message');
    try {
      const messageHeader = replay.view.body.split('## Messages')[0];
      expect(messageHeader).toContain('## Formal deliveries in this window');
      expect(messageHeader).toContain('[Message 4](messages[3]:EntityRef)');
      expect(messageHeader).toContain('[Invoice review](delivery_tasks[0]:EntityRef)');
      expect(messageHeader).not.toContain('ready_deliveries');
      expect(messageHeader).toContain('receipt `' + sent.data?.receiptId + '`');
      expect(replay.view.body.includes(report)).toBe(true);
      expect(taskSignals(replay.observation.views.find(view => view.type === 'Home')?.body)).toBeUndefined();
      const completed = replay.observation.views.find(view => view.type === 'TaskDetail');
      expect(completed?.body.split('## Requirements v')[0]).toContain('**Formal delivery:** delivered');
      expect(completed?.body).not.toContain('delivery_task:EntityRef');
      const retry = { view_id: replay.view.id, args: { ...formal, operation_key: 'delivery',
        delivery_for: address(replay.observation, 'Conversation', 'delivery_tasks[0]') }, refSlots: ['delivery_for'] };
      expect(await replay.invoke(retry)).toMatchObject({ kind: 'invocation',
        result: { status: 'completed', result: sent } });
      expect(await replay.invoke({ ...retry, args: { ...retry.args, content: report + '\n\nCorrection.' } })).toMatchObject({
        kind: 'invocation', result: { status: 'completed', result: { success: false, error: { code: 'OPERATION_KEY_CONFLICT' } } },
      });
    } finally { replay.turn.release(); }
    const dm = await office.listChiefMessages('test');
    expect(dm.items).toHaveLength(4);
    expect(dm.items[0]).toMatchObject({ messageId: ownerGoal.message.messageId, linkedRootTasks: [{ rootTaskId }] });
    expect(dm.items[1]).toMatchObject({ messageId: laterNote.message.messageId, linkedRootTasks: [] });
    const deliveryMessage = dm.items.at(-1);
    expect(deliveryMessage).toMatchObject({ content: report, deliveredForRootTaskId: rootTaskId,
      conversationId: ownerGoal.message.conversationId, messageId: sent.data?.messageId });
    expect((await office.readTask('test', rootTaskId)).task.deliveryReceipt).toMatchObject({
      status: 'delivered', deliveryMessageId: deliveryMessage?.messageId,
    });
    expect((await office.overviewTasks('test')).recentDeliveries).toHaveLength(1);

    const internal = await turnWithTool(chief, 'Home', 'create_task');
    const internalReceipt = await invoke(internal, { operation_key: 'internal-root', title: 'Team checklist',
      brief: 'Refresh the internal checklist.', internal_only: true, assignee: address(internal.observation, 'Home', 'people[0]'),
    }, ['assignee']);
    expect(internalReceipt.success).toBe(true);
    const internalId = (internalReceipt.success && internalReceipt.data?.taskId) as string;
    expect((await office.readTask('test', internalId)).task).toMatchObject({ internalOnly: true, originMessageRef: null, deliveryReceipt: null });
    const invalidDelivery = await turnWithTool(chief, 'Conversation', 'send_message');
    expect(await invoke(invalidDelivery, {
      ...formal, operation_key: 'internal-delivery', delivery_for: { entity_type: 'task', id: internalId },
    })).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });

    const closingView = await adopt(chief);
    try {
      const conversation = closingView.observation.views.find(view => view.type === 'Conversation');
      expect(conversation?.canClose).toBe(true);
      const closedView = await closingView.turn.invoke({ kind: 'closeView', invocationId: randomUUID(),
        appId: chief.app.appId, viewId: conversation!.id });
      expect(closedView).toMatchObject({ status: 'completed', result: { success: true } });
    } finally { closingView.turn.release(); }
    const afterClose = await chief.app.preview();
    expect(afterClose.status).toBe('previewed');
    expect(afterClose.status === 'previewed' && afterClose.views.some(view => view.type === 'Conversation')).toBe(false);
    expect((await office.listChiefMessages('test')).items.at(-1)?.messageId).toBe(deliveryMessage?.messageId);
    await releaseActor(office, executor);
    const reopened = await startActor(runtime, office, executorRoute);
    expect(reopened.app.instanceId).not.toBe(executor.app.instanceId);
    expect((await office.getEmployeeWork('test', 'david')).tasks.asAssignee[0]?.taskId).toBe(childId);
  }), 25_000);

it('keeps the Owner conversation for a delivery outside its window and preserves opened history',
  () => withOfficeRuntime(async (runtime, office) => {
    const chief = await startActor(runtime, office, chiefRoute);
    const router = await startActor(runtime, office, routerRoute);
    const intake = async (title: string) => {
      const { message } = await office.sendChiefMessage('test', { operationKey: title + '-source', content: title });
      const taskId = await createTask(chief, title, {
        origin_message: { entity_type: 'message', id: message.messageId },
        assignee: { entity_type: 'employee', id: router.route.employeeId },
      });
      return { title, message, taskId };
    };
    const older = await intake('Review warehouse counts');
    const conversationId = older.message.conversationId;
    expect((await invoke(await turnWithTool(chief, 'Home', 'open_detail'),
      { target: { entity_type: 'dm', id: conversationId } })).success).toBe(true);
    expect((await invoke(await turnWithTool(chief, 'Conversation', 'mark_read'), {})).success).toBe(true);
    await openActionableTask(router, older.title);

    for (let number = 1; number <= 5; number++) {
      const note = 'Owner update ' + number;
      await office.sendChiefMessage('test', { operationKey: 'update-' + number, content: note });
      expect((await invoke(await turnWithTool(chief, 'Conversation', 'mark_read', note), {})).success).toBe(true);
    }
    const newer = await intake('Summarize delivery times');
    expect((await invoke(await turnWithTool(chief, 'Conversation', 'mark_read', newer.title), {})).success).toBe(true);

    const both = await turnWithTool(router, 'Home', 'open_detail', '[' + newer.title + '](tasks[');
    both.turn.release();
    const first = await turnWithTool(router, 'TaskDetail', 'submit_work', older.title);
    expect(taskSignals(first.observation.views.find(view => view.type === 'Home')?.body)).toEqual(['Submit: 2']);
    expect(first.observation.views.some(view => view.type === 'TaskDetail' && view.name === newer.title)).toBe(false);
    expect((await invoke(first, { operation_key: 'warehouse-result', result: 'All warehouse counts match.' })).success).toBe(true);
    const next = await nativeTool(router, 'Home', 'open_detail');
    try {
      expect(next.observation.views.some(view => view.type === 'TaskDetail')).toBe(false);
      expect(next.view.body).toContain('[' + newer.title + '](tasks[0]:EntityRef)');
    } finally { next.turn.release(); }
    await openActionableTask(router, newer.title);
    await taskAction(router, 'submit_work', newer.title, { operation_key: 'delivery-times-result', result: 'Five orders arrived on schedule.' });
    for (const work of [older, newer]) {
      await openTask(chief, work.taskId);
      await taskAction(chief, 'review_work', work.title, { operation_key: work.title + '-accept', decision: 'accept' });
    }
    for (const notice of await office.listPendingAttentions()) {
      await office.acknowledgeAttention(notice.requestId);
      await office.acknowledgeHandoff(notice.requestId);
    }
    const ready = await turnWithTool(chief, 'Conversation', 'send_message');
    expect(ready.view.body).toContain('0 unread');
    expect(ready.view.body).toContain('[' + newer.title + '](ready_deliveries[0]:EntityRef)');
    expect(ready.view.body).not.toContain(older.title);
    const recentDelivery = await invoke(ready, {
      operation_key: 'send-delivery-times', content: 'Five orders arrived on schedule.', request_attention: false,
      delivery_for: address(ready.observation, 'Conversation', 'ready_deliveries[0]'),
    }, ['delivery_for']);
    expect(recentDelivery).toMatchObject({ success: true, data: { receiptId: expect.any(String) } });
    const retained = await nativeTool(chief, 'Home', 'open_detail');
    try {
      const dm = retained.observation.views.find(view => view.type === 'Conversation');
      expect(dm?.body).toContain('0 unread');
      expect(dm?.body).not.toContain('ready_deliveries');
      expect(retained.observation.views.filter(view => view.type === 'TaskDetail').map(view => view.name)).toEqual([older.title]);
      expect(taskSignals(retained.view.body)).toEqual(['Deliver: 1']);
      const source = address(retained.observation, 'TaskDetail', 'related[2]', older.title);
      expect(await retained.invoke({ args: { target: source }, refSlots: ['target'] })).toMatchObject({
        kind: 'invocation', result: { status: 'completed', result: { success: true } },
      });
    } finally { retained.turn.release(); }
    const history = await turnWithTool(chief, 'Conversation', 'send_message');
    expect(history.view.body).toContain('[' + older.title + '](ready_deliveries[0]:EntityRef)');
    expect((await invoke(history, {
      operation_key: 'send-warehouse-counts', content: 'All warehouse counts match.', request_attention: false,
      delivery_for: address(history.observation, 'Conversation', 'ready_deliveries[0]'),
    }, ['delivery_for'])).success).toBe(true);
    const finished = await nativeTool(chief, 'Home', 'open_detail');
    try {
      expect(finished.observation.views.find(view => view.type === 'Conversation')?.body).toContain(older.title);
      expect(finished.observation.views.some(view => view.type === 'TaskDetail')).toBe(false);
      expect(taskSignals(finished.view.body)).toBeUndefined();
    } finally { finished.turn.release(); }
    const delivered = (await office.listChiefMessages('test')).items.filter(message => message.deliveredForRootTaskId);
    expect(delivered.map(message => message.deliveredForRootTaskId)).toEqual([newer.taskId, older.taskId]);
    expect(delivered.every(message => message.conversationId === conversationId)).toBe(true);
  }), 25_000);

it('offers one native calculator on Office Home without reading or changing tasks', () => withOfficeRuntime(async (runtime, office) => {
  const chief = await startActor(runtime, office, chiefRoute);
  const coworker = await startActor(runtime, office, executorRoute);
  const beforeTask = await nativeTool(chief, 'Home', 'calculate');
  try {
    expect(beforeTask.observation.views.some(view => view.type === 'TaskDetail')).toBe(false);
    expect(await beforeTask.invoke({ args: { calculations: [
      { label: 'total', operation: 'sum', operands: ['0.1', '0.2'] },
      { label: 'variance', operation: 'difference', operands: ['1', '1.25'] },
      { label: 'product', operation: 'product', operands: ['-2.000001', '0.000001'] },
    ] } })).toMatchObject({ kind: 'invocation', result: { status: 'completed', result: {
      success: true, data: { results: [
        { label: 'total', value: '0.3' },
        { label: 'variance', value: '-0.25' },
        { label: 'product', value: '-0.000002000001' },
      ] },
    } } });
  } finally { beforeTask.turn.release(); }

  const taskId = await createTask(chief, 'Check measured stock', { internal_only: true,
    assignee: { entity_type: 'employee', id: routerRoute.employeeId } });
  await openTask(coworker,taskId);
  const before = (await office.readTask('test',taskId)).task;
  const observed = await nativeTool(coworker, 'Home', 'calculate');
  try {
    expect(observed.observation.tools.filter(tool => tool.name === 'calculate')).toHaveLength(1);
    expect(locate(observed.observation, 'TaskDetail', 'calculate')).toBeNull();
    expect(await observed.invoke({ args: { calculations: [
      { label: 'invalid difference', operation: 'difference', operands: ['1', '1.25', '0.7'] },
    ] } })).toMatchObject({ kind: 'invocation', result: { status: 'completed', result: {
      success: false, error: { code: 'INVALID_INPUT' },
    } } });
  } finally { observed.turn.release(); }
  const result = await invoke(await turnWithTool(coworker, 'Home', 'calculate'), { calculations: [
    { label: 'total', operation: 'sum', operands: ['1e6', '2'] },
  ] });
  expect(result).toMatchObject({ success: false, error: { code: 'INVALID_INPUT' } });
  expect((await office.readTask('test',taskId)).task).toEqual(before);
}), 25_000);

it('opens and reviews the sixth pending task through actionable SearchResults',
  () => withOfficeRuntime(async (runtime, office) => {
    const chief = await startActor(runtime, office, chiefRoute);
    const router = await startActor(runtime, office, routerRoute);
    const { message } = await office.sendChiefMessage('test', {
      operationKey: 'overflow-owner-intake', content: 'Review the synthetic overflow request.',
    });
    const submit = async (title: string, ownerMessageId?: string) => {
      const origin = ownerMessageId ? { origin_message: { entity_type: 'message', id: ownerMessageId } } : { internal_only: true };
      const id = await createTask(chief, title, { ...origin, assignee: { entity_type: 'employee', id: 'alex' } });
      await openTask(router, id);
      await taskAction(router, 'submit_work', title, { operation_key: 'submit-' + title, result: 'Draft for ' + title + '.' });
      return id;
    };
    const title = 'Overflow invoice review';
    const taskId = await submit(title, message.messageId);
    for (let number = 1; number <= 5; number++) await submit('Later review ' + number);
    const laterRequest = 'This unrelated message must stay out of the anchored task review.';
    await office.sendChiefMessage('test', { operationKey: 'overflow-unrelated', content: laterRequest });

    await releaseActor(office, chief);
    const reviewer = await startActor(runtime, office, chiefRoute);
    const search = await nativeTool(reviewer, 'Home', 'search');
    try {
      expect(search.view.body).toContain('## Tasks requiring action (5/6)');
      expect(search.view.body).toMatch(/1 more\. Use search with scope=actionable and entity_types=\[task\]\.\n+My task signals: Review: 6\n/);
      expect(search.view.body).not.toContain(title);
      expect(await search.invoke({ args: { scope: 'actionable', entity_types: ['task'] }, refSlots: [] }))
        .toMatchObject({ kind: 'invocation', result: { status: 'completed', result: { success: true } } });
    } finally { search.turn.release(); }

    const selection = await nativeTool(reviewer, 'Home', 'open_detail');
    try {
      const results = selection.observation.views.find(view => view.type === 'SearchResults');
      expect(selection.modelViews.find(view => view.viewId === results?.id)?.content).toContain(
        '[Overflow invoice review](results[5]:EntityRef) · pending review · requirements v1 · ' +
        'Your review: submission v1 by Alex. Open with `Home.open_detail`.',
      );
      const target = address(selection.observation, 'SearchResults', 'results[5]');
      expect(await selection.invoke({ args: { target }, refSlots: ['target'] }))
        .toMatchObject({ kind: 'invocation', result: { status: 'completed', result: { success: true, data: { opened: 'task' } } } });
    } finally { selection.turn.release(); }

    const review = await nativeTool(reviewer, 'TaskDetail', 'review_work');
    try {
      expect(review.view.name).toBe(title);
      const reviewInput = review.modelViews.find(view => view.viewId === review.view.id)?.content;
      expect(reviewInput).toContain('Draft for ' + title + '.');
      expect(reviewInput).toContain(message.content);
      expect(review.view.body).toContain('Review submission v1 against the Original Owner request');
      expect(review.view.body).toContain('Use `update_requirements` first');
      expect(reviewInput).not.toContain(laterRequest);
      expect(await review.invoke({ view_id: review.view.id, args: { operation_key: 'accept-overflow', decision: 'accept' }, refSlots: [] }))
        .toMatchObject({ kind: 'invocation', result: { status: 'completed', result: { success: true } } });
    } finally { review.turn.release(); }
    expect(await office.readTask('test', taskId)).toMatchObject({
      task: { taskId, status: 'accepted', deliveryStage: 'accepted_awaiting_chief_delivery', deliveryReceipt: null },
      reviewsAndChanges: [{ kind: 'accept', subVersion: 1, actor: { employeeId: 'maya' } }],
    });
    const mixed = await nativeTool(reviewer, 'Home', 'open_detail');
    try {
      expect(taskSignals(mixed.view.body)).toEqual(['Deliver: 1', 'Review: 5']);
      const results = mixed.observation.views.find(view => view.type === 'SearchResults');
      const rows = mixed.modelViews.find(view => view.viewId === results?.id)?.content.split('\n') ?? [];
      const delivery = rows.find(row => row.includes('[Overflow invoice review]'));
      const pending = rows.find(row => row.includes('[Later review 5]'));
      expect(delivery).toContain('formal delivery requires attention. Open with');
      expect(delivery).not.toContain('Your review:');
      expect(pending).toContain('Your review: submission v1 by Alex');
      expect(pending).not.toContain('formal delivery requires attention');
    } finally { mixed.turn.release(); }
  }), 25_000);

it('hands off approved source rows through two tasks and keeps the original DM private',
  () => withOfficeRuntime(async (runtime, office) => {
    const sourceRecords = [
      '| Source record | Invoice | Quantity | Unit price |',
      '| --- | --- | ---: | ---: |',
      '| PO-104 line 2 | INV-104 | 12 | 24.50 |',
      '| GR-104 line 1 | INV-104 | 10 | 24.50 |',
    ].join('\n');
    const privateNote = 'Private compensation note PVT-534';
    const privateFollowup = 'Private compensation follow-up PVT-535';
    const original = await office.sendChiefMessage('test', { operationKey: 'source-request', content: [
      'Reconcile INV-104. You may share the two source rows below in company task briefs for this work.', sourceRecords, privateNote,
    ].join('\n\n') });
    const followup = await office.sendChiefMessage('test', { operationKey: 'private-followup', content: privateFollowup });
    const chief = await startActor(runtime, office, chiefRoute);
    await openFrom(chief, 'conversations[0]');
    const chiefCreate = await nativeTool(chief, 'Home', 'create_task');
    const sourceHeading = '\n\n### Approved source records\n\n';
    const rootTitle = 'Reconcile INV-104';
    let rootId: string;
    try {
      const ownerView = chiefCreate.modelViews.find(view => view.content.includes('view_type="Conversation"'))?.content;
      for (const text of [sourceRecords, privateNote, privateFollowup]) expect(ownerView).toContain(text);
      expect(chiefCreate.tool.inputSchema).toMatchObject({ properties: { args: { properties: {
        brief: { description: expect.stringMatching(/acceptance criteria.*active employees.*approved.*record IDs and exact/i) },
        parent_task: { description: expect.stringMatching(/delivery source.*conversation.*membership/i) },
        origin_message: { description: expect.stringMatching(/exact Owner message.*formal delivery.*membership/i) },
      } } } });
      const created = await chiefCreate.invoke({ args: {
        title: rootTitle, operation_key: 'root-handoff',
        assignee: address(chiefCreate.observation, 'Home', 'people[0]'),
        origin_message: address(chiefCreate.observation, 'Conversation', 'messages[0]'),
        brief: 'Report the ordered and received quantities for INV-104 with both source line IDs.' + sourceHeading + sourceRecords,
      }, refSlots: ['assignee', 'origin_message'] });
      if (created.kind !== 'invocation' || created.result.status !== 'completed' ||
        !created.result.result.success || typeof created.result.result.data?.taskId !== 'string') {
        throw new Error('Office did not create the Owner-origin root.');
      }
      rootId = created.result.result.data.taskId;
    } finally { chiefCreate.turn.release(); }
    expect((await office.readTask('test', rootId)).task.originMessageRef).toEqual({
      messageId: original.message.messageId, conversationId: original.message.conversationId,
    });

    const router = await startActor(runtime, office, routerRoute);
    await openFrom(router, 'tasks[0]');
    const rootPage = await router.app.preview();
    if (rootPage.status !== 'previewed') throw new Error(rootPage.issue.code);
    const routedRecords = rootPage.views.find(view => view.type === 'TaskDetail' && view.name === rootTitle)
      ?.body.split(sourceHeading)[1];
    expect(routedRecords).toBe(sourceRecords);
    const childTitle = 'Check the receiving variance';
    const childId = await createTask(router, childTitle, {
      parent_task: { entity_type: 'task', id: rootId }, assignee: { entity_type: 'employee', id: executorRoute.employeeId },
      brief: 'Compare both quantities and cite the original PO and GR lines.',
    });
    expect((await office.readTask('test', childId)).task).toMatchObject({ parentId: rootId, originMessageRef: null });

    const executor = await startActor(runtime, office, executorRoute);
    await openFrom(executor, 'tasks[0]');
    for (const actor of [router, executor]) {
      const search = await turnWithTool(actor, 'Home', 'search');
      expect((await invoke(search, { entity_types: ['dm', 'message'] })).success).toBe(true);
      const open = await nativeTool(actor, 'Home', 'open_detail');
      try {
        expect(open.modelViews.find(view => view.viewId === 'search')?.content).toContain('Search results (0/0)');
        const title = actor === router ? rootTitle : childTitle;
        const detail = open.observation.views.find(view => view.type === 'TaskDetail' && view.name === title);
        expect(open.modelViews.find(view => view.viewId === detail?.id)?.content).toContain(sourceRecords);
        for (const view of open.modelViews) {
          for (const text of [privateNote, privateFollowup, 'Original Owner message']) expect(view.content).not.toContain(text);
          expect(view.content).not.toContain('view_type="Conversation"');
        }
        const missing = await open.invoke({ args: { target: { entity_type: 'message', id: 'missing-message' } } });
        expect(missing).toMatchObject({ kind: 'invocation', result: { status: 'completed',
          result: { success: false, error: { code: 'NOT_FOUND' } } } });
        if (missing.kind !== 'invocation' || missing.result.status !== 'completed') throw new Error('Expected an Office rejection.');
        for (const target of [
          { entity_type: 'dm', id: original.message.conversationId },
          { entity_type: 'message', id: original.message.messageId },
          { entity_type: 'message', id: followup.message.messageId },
        ]) {
          expect(await open.invoke({ args: { target } })).toMatchObject({ kind: 'invocation',
            result: { status: 'completed', result: missing.result.result } });
        }
      } finally { open.turn.release(); }
    }
    const checked = 'INV-104 is short by 2 units. PO-104 line 2 orders 12 and GR-104 line 1 records 10.';
    await taskAction(executor, 'submit_work', childTitle, { operation_key: 'checked-variance', result: checked });
    expect((await office.readTask('test', childId)).submissions).toMatchObject([{ resultMarkdown: checked }]);
    await openTask(router, childId);
    const review = await nativeTool(router, 'TaskDetail', 'review_work');
    try {
      const reviewInput = review.modelViews.find(view => view.viewId === review.view.id)?.content;
      expect(reviewInput).toContain(sourceRecords);
      expect(reviewInput).toContain(checked);
      expect(review.view.body).toContain('Review submission v1 against the parent requirements');
      expect(reviewInput).not.toContain(privateNote);
      expect(reviewInput).not.toContain(privateFollowup);
    } finally { review.turn.release(); }
  }), 25_000);

it.each(['root', 'child'] as const)('keeps %s responsibility when a replacement cannot read current requirements',
  (level) => withOfficeRuntime(async (runtime, office, dbPath) => {
    const chief = await startActor(runtime, office, chiefRoute);
    const router = await startActor(runtime, office, routerRoute);
    const reviewer = level === 'root' ? chief : router;
    const former = level === 'root' ? router : await startActor(runtime, office, executorRoute);
    let replacement: Actor;
    if (level === 'root') {
      const employee = { employeeId: 'riley', agentId: 'ops-router', name: 'Riley', profile: '' };
      const binding = { ...routeFor(employee), installationId: 'office' };
      await addUnitHead(office, 'add-operations', 'ops', 'Operations', employee, binding);
      replacement = await startActor(runtime, office, binding);
    } else {
      replacement = await startAdditionalExecutor(runtime, office, 'riley', 'Riley');
    }
    const owner = await office.sendChiefMessage('test', { operationKey: 'handoff-owner-source', content: 'Check the approved source.' });
    const rootTitle = 'Review source evidence';
    const rootId = await createTask(chief, rootTitle, { assignee: { entity_type: 'employee', id: routerRoute.employeeId },
      origin_message: { entity_type: 'message', id: owner.message.messageId } });
    const title = level === 'root' ? rootTitle : 'Verify source totals';
    const taskId = level === 'root' ? rootId : await createTask(router, title, { parent_task: { entity_type: 'task', id: rootId },
      assignee: { entity_type: 'employee', id: executorRoute.employeeId } });
    const sharedId = level === 'child' ? rootId : await createTask(chief, 'Shared reference task', { internal_only: true,
      assignee: { entity_type: 'employee', id: routerRoute.employeeId } });
    const privateNote = 'Synthetic private evidence: PO-156 confirms 12 items. Internal handling note: PRIVATE-156.';
    await sendEmployeeDm(reviewer, former.route.employeeId, 'handoff-private-evidence', privateNote);
    await openTask(reviewer, taskId);
    const requirement = await turnWithTool(reviewer, 'TaskDetail', 'update_requirements', title);
    const sourceSlot = address(requirement.observation, 'Conversation', 'messages[0]', privateNote);
    const privateLink = requirement.turn.inspectRef(sourceSlot, 'value');
    expect(privateLink).toMatchObject({ status: 'ready', value: { entity_type: 'message', id: expect.any(String) } });
    if (privateLink.status !== 'ready') throw new Error('The reviewer did not receive the private message Ref.');
    expect((await invoke(requirement, { operation_key: 'attach-handoff-evidence', brief: 'Verify the cited PO total.',
      reason: 'Supply the original evidence.', links: [sourceSlot] }, ['links[0]'])).success).toBe(true);
    const missing = await invoke(await turnWithTool(replacement, 'Home', 'open_detail'),
      { target: { entity_type: 'message', id: 'does-not-exist' } });
    expect(missing).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    expect(await invoke(await turnWithTool(replacement, 'Home', 'open_detail'), { target: privateLink.value })).toEqual(missing);

    const outbox = () => {
      const db = new Database(dbPath, { readonly: true, fileMustExist: true });
      try {
        return db.prepare<[string], { request_id: string; employee_id: string }>(`SELECT request_id, employee_id FROM outbox
          WHERE tenant_id = 'test' AND subject_type = 'task' AND subject_id = ? ORDER BY request_id`).all(taskId);
      } finally { db.close(); }
    };
    const before = await office.readTask('test', taskId);
    const pendingBefore = outbox();
    const args = { operation_key: 'transfer-responsibility', assignee: { entity_type: 'employee', id: replacement.route.employeeId },
      reason: 'Move the work to the available colleague.' };
    expect(await invoke(await turnWithTool(reviewer, 'TaskDetail', 'reassign', 'Verify the cited PO total.'), args))
      .toEqual({ success: false, error: { code: 'NOT_FOUND', message: 'The requested object is unavailable.' } });
    const denied = await office.readTask('test', taskId);
    for (const key of ['task', 'requirements', 'submissions', 'reviewsAndChanges'] as const) expect(denied[key]).toEqual(before[key]);
    expect(outbox()).toEqual(pendingBefore);
    const lookup = await turnWithTool(reviewer, 'Home', 'search');
    expect((await invoke(lookup, { operation_key: args.operation_key })).success).toBe(true);
    const missingReceipt = await adopt(reviewer);
    try {
      expect(missingReceipt.observation.views.find(view => view.type === 'SearchResults')?.body).toContain('not_recorded');
    } finally { missingReceipt.turn.release(); }

    const sharedBrief = 'Approved requirement: check the 12 items in PO-156.';
    await taskAction(reviewer, 'update_requirements', title, { operation_key: 'share-approved-evidence', brief: sharedBrief,
      reason: 'Share only the approved facts and a company-readable record.', links: [{ entity_type: 'task', id: sharedId }] });
    const prior = outbox();
    await openTask(former, taskId);
    const stale = await nativeTool(former, 'TaskDetail', 'submit_work');
    try {
      const assigned = await nativeTool(reviewer, 'TaskDetail', 'reassign');
      try {
        expect(assigned.view.body).toContain(sharedBrief);
        const command = { view_id: assigned.view.id, args, refSlots: [] };
        const receipt = { kind: 'invocation', result: { status: 'completed', result: {
          success: true, data: { taskId, revision: before.task.revision + 2, reqVersion: 3 },
        } } };
        expect(await assigned.invoke(command)).toMatchObject(receipt);
        expect(await assigned.invoke(command)).toMatchObject(receipt);
      } finally { assigned.turn.release(); }
      expect(await stale.invoke({ view_id: stale.view.id, args: { operation_key: 'former-after-handoff', result: 'Old responsibility.' } }))
        .toMatchObject({ kind: 'invocation', result: { status: 'completed', result: { success: false, error: { code: 'FORBIDDEN' } } } });
    } finally { stale.turn.release(); }
    const after = await office.readTask('test', taskId);
    expect(after.task).toMatchObject({ assignee: { employeeId: replacement.route.employeeId }, reviewer: before.task.reviewer,
      originMessageRef: before.task.originMessageRef, currentReqVersion: 3 });
    expect(after.requirements).toMatchObject([...before.requirements, { reqVersion: 3, briefMarkdown: sharedBrief,
      links: [{ entity_type: 'task', id: sharedId }] }]);
    expect(outbox().filter(row => !prior.some(item => item.request_id === row.request_id)))
      .toMatchObject([{ employee_id: replacement.route.employeeId }]);
    await openTask(replacement, taskId);
    const next = await turnWithTool(replacement, 'TaskDetail', 'submit_work', sharedBrief);
    try {
      expect(next.view.body).not.toContain('PRIVATE-156');
      expect(next.turn.inspectRef(address(next.observation, 'TaskDetail', level === 'root' ? 'related[2]' : 'related[3]', sharedBrief), 'value'))
        .toEqual({ status: 'ready', value: { entity_type: 'task', id: sharedId } });
    } finally { next.turn.release(); }
  }), 25_000);

it('rejects publication of a queued task when its Office authorization is revoked before Host accepts',
  () => withOfficeRuntime(async (runtime, office, dbPath) => {
    const chief = await startActor(runtime, office, chiefRoute);
    const outgoing = await startActor(runtime, office, routerRoute);
    const taskId = await createTask(chief, 'New handoff work', { internal_only: true,
      assignee: { entity_type: 'employee', id: outgoing.route.employeeId } });
    const notice = async () => (await office.listPendingAttentions()).find(row => row.employeeId === outgoing.route.employeeId);
    await expect.poll(notice, { timeout: 5000 }).toBeDefined();
    const { requestId } = (await notice())!;
    const proof = () => office.readPublishedAttention({ bindingId: outgoing.bindingId,
      runtimeInstanceId: outgoing.app.instanceId, requestIds: [requestId] });
    expect(await office.canForwardAttention(requestId)).toBe(true);
    expect(await proof()).toMatchObject({ requestIds: [] });

    await office.revokeInstallation(outgoing.route);
    expect(await notice()).toBeUndefined();
    expect(await office.canForwardAttention(requestId)).toBe(false);
    expect(await proof()).toBeNull();
    expect((await office.readTask('test', taskId)).task).toMatchObject({
      status: 'assigned', assignee: { employeeId: outgoing.route.employeeId },
    });
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      expect(db.prepare('SELECT accepted_at, handed_off_at FROM outbox WHERE request_id = ?').get(requestId))
        .toEqual({ accepted_at: null, handed_off_at: null });
    } finally { db.close(); }
  }), 20_000);

it('applies a unit appointment only after its original Worker handoff tasks and current installation are verified',
  () => withOfficeRuntime(async (runtime, office, dbPath) => {
    const tenant = 'test';
    const chief = await startActor(runtime, office, chiefRoute);
    const outgoing = await startActor(runtime, office, routerRoute);
    const incoming = await startActor(runtime, office, executorRoute);
    const colleague = await startAdditionalExecutor(runtime, office, 'casey', 'Casey');
    await office.configureInstallation(routeFor(rapidEmployee));
    const employee = (actor: Actor) => ({ entity_type: 'employee', id: actor.route.employeeId });
    const oldWork = await createTask(chief, 'Unfinished Finance work', { internal_only: true, assignee: employee(outgoing) });
    const existing = await createTask(outgoing, 'Existing invoice check', { parent_task: { entity_type: 'task', id: oldWork },
      assignee: employee(incoming) });
    const finance = (await office.readOrganization(tenant)).orgUnits.find(row => row.unitId === financeUnit)!;
    const prepare = { operationKey: 'confirm-finance-successor', unitId: financeUnit, expectedUnitRevision: finance.revision,
      incomingEmployeeId: incoming.route.employeeId };
    const handoff = await office.initiateUnitHandoff(tenant, prepare, chief.route);
    expect(await office.initiateUnitHandoff(tenant, prepare, chief.route)).toEqual(handoff);
    expect(handoff).toMatchObject({ state: 'preparing', readiness: { readyToApply: false } });
    const apply = { operationKey: 'apply-finance-successor', expectedHandoffRevision: handoff.revision,
      expectedUnitRevision: finance.revision };
    await expect(office.applyUnitHandoff(tenant, handoff.handoffId, apply, chief.route)).rejects.toMatchObject({ code: 'CONFLICT' });
    const outgoingTask = handoff.tasks.find(task => task.duty === 'outgoing')!;
    const incomingTask = handoff.tasks.find(task => task.duty === 'incoming')!;
    const outTitle = (await office.readTask(tenant, outgoingTask.taskId)).task.title;
    const inTitle = (await office.readTask(tenant, incomingTask.taskId)).task.title;
    expect(outgoingTask).toMatchObject({ assigneeId: outgoing.route.employeeId, reviewerId: chief.route.employeeId });
    expect(incomingTask).toMatchObject({ assigneeId: incoming.route.employeeId, reviewerId: chief.route.employeeId });
    await openTask(chief, outgoingTask.taskId);
    const before = await adopt(chief);
    try { expect(locate(before.observation, 'TaskDetail', 'reassign', outTitle)).toBeNull(); }
    finally { before.turn.release(); }

    const privateText = 'OUTGOING-DM-ONLY: Private follow-up for a different responsibility.';
    await sendEmployeeDm(outgoing, colleague.route.employeeId, 'old-private-dm', privateText);
    const dm = await turnWithTool(outgoing, 'Conversation', 'send_message', privateText);
    const oldMessage = dm.turn.inspectRef(address(dm.observation, 'Conversation', 'messages[0]', privateText), 'value');
    dm.turn.release();
    if (oldMessage.status !== 'ready') throw new Error('The private DM reference was not adopted.');

    await openTask(outgoing, outgoingTask.taskId);
    const privateDraft = await turnWithTool(outgoing, 'TaskDetail', 'submit_work', outTitle);
    expect(await invoke(privateDraft, { operation_key: 'private-evidence', result: 'The checklist is attached.',
      links: [address(privateDraft.observation, 'Conversation', 'messages[0]', privateText)] }, ['links[0]']))
      .toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    expect((await office.readTask(tenant, outgoingTask.taskId)).submissions).toEqual([]);
    expect(await invoke(await turnWithTool(incoming, 'Home', 'open_detail'), { target: oldMessage.value }))
      .toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });

    await taskAction(outgoing, 'submit_work', outTitle, { operation_key: 'prepare-checklist', result: 'Checklist prepared for review.' });
    await taskAction(chief, 'review_work', outTitle, { operation_key: 'accept-checklist', decision: 'accept' });
    await openTask(incoming, incomingTask.taskId);
    await openTask(chief, incomingTask.taskId);
    await taskAction(incoming, 'submit_work', inTitle, { operation_key: 'verify-checklist', result: 'The register is missing.' });
    await taskAction(chief, 'review_work', inTitle, { operation_key: 'revise-checklist', decision: 'revise', feedback: 'Add the monthly register.' });
    const corrections = 'Finance checklist and monthly register verified.';
    await openTask(incoming, incomingTask.taskId);
    await taskAction(incoming, 'submit_work', inTitle, { operation_key: 'verified-revision', result: corrections });
    await openTask(chief, incomingTask.taskId);
    await taskAction(chief, 'review_work', inTitle, { operation_key: 'accept-handoff', decision: 'accept' });
    expect((await office.readUnitHandoff(tenant, handoff.handoffId)).readiness.readyToApply).toBe(true);

    await releaseActor(office, incoming);
    await office.revokeInstallation(incoming.route);
    const waiting = await office.readUnitHandoff(tenant, handoff.handoffId);
    expect(waiting.readiness).toMatchObject({ readyToApply: false, incomingHasOfficeInstallation: false });
    await expect(office.applyUnitHandoff(tenant, handoff.handoffId, apply, chief.route))
      .rejects.toMatchObject({ code: 'INSTALLATION_UNAVAILABLE' });
    const restored = { ...incoming.route, grantId: 'restored-incoming-office' };
    await office.restoreInstallation(restored, incoming.route.grantId);
    const applied = await office.applyUnitHandoff(tenant, handoff.handoffId, apply, chief.route);
    expect(applied).toMatchObject({ state: 'completed', incomingEmployeeId: incoming.route.employeeId });
    expect(await office.applyUnitHandoff(tenant, handoff.handoffId, apply, chief.route)).toEqual(applied);
    expect((await office.readTask(tenant, existing)).task).toMatchObject({ status: 'assigned', reviewer: { employeeId: outgoing.route.employeeId } });
    const nextWork = await createTask(chief, 'New Finance work', { internal_only: true, assignee: employee(incoming) });
    expect((await office.readTask(tenant, nextWork)).task.assignee.employeeId).toBe(incoming.route.employeeId);

    for (const actor of [chief, outgoing, colleague]) await releaseActor(office, actor);
    await office.close();
    const reopened = await openOfficeService({ dbPath, spaceId: tenant, launchId: 'after-handoff', hostEpoch: 2 });
    try {
      expect((await reopened.readUnitHandoff(tenant, handoff.handoffId)).state).toBe('completed');
      const successor = await startActor(runtime, reopened, restored);
      try {
        await openTask(successor, incomingTask.taskId);
        const history = await adopt(successor);
        try {
          const body = history.observation.views.find(view => view.type === 'TaskDetail' && view.name === inTitle)?.body;
          expect(body).toContain(corrections);
          expect(body).not.toContain(privateText);
          expect(history.observation.vstatic).toBeUndefined();
          expect((await reopened.readTrustedGuidance(restored)).source.managedUnitNames).not.toHaveLength(0);
        } finally { history.turn.release(); }
      } finally { expect((await successor.app.beginClose().completion).resourcesReleased).toBe(true); }
    } finally { await reopened.close(); }
  }), 30_000);

it('rejects a requirement evidence link its assignee cannot read and allows explicitly shared rows',
  () => withOfficeRuntime(async (runtime, office) => {
    const chief = await startActor(runtime, office, chiefRoute);
    const router = await startActor(runtime, office, routerRoute);
    const executor = await startActor(runtime, office, executorRoute);
    const rootTitle = 'Review invoice source records';
    const childTitle = 'Check PO and GR quantities';
    const rootId = await createTask(chief, rootTitle, { internal_only: true,
      assignee: { entity_type: 'employee', id: routerRoute.employeeId } });
    const childId = await createTask(router, childTitle, { parent_task: { entity_type: 'task', id: rootId },
      assignee: { entity_type: 'employee', id: executorRoute.employeeId } });
    const rows = [
      'INV04 | PO04: 30 ordered at RMB 3,000 | GR04: 30 received | invoiced: 33',
      'INV07 | PO07: 26 ordered at RMB 2,600 | GR07: 26 received | invoiced: 28',
    ];
    const privateNote = 'Private routing note PVT-147';
    await sendEmployeeDm(chief, routerRoute.employeeId, 'private-invoice-source',
      ['The two invoice rows below are approved for this company task. Do not forward the routing note.', ...rows, privateNote].join('\n'));
    const [dm] = (await office.listAuditConversations('test')).items;
    const [source] = (await office.readAuditMessages('test', dm!.conversationId)).items;
    const privateSource = { entity_type: 'message', id: source!.messageId };
    expect((await invoke(await turnWithTool(router, 'Home', 'open_detail'), { target: privateSource })).success).toBe(true);
    await openTask(router, childId);
    await openTask(executor, childId);
    const before = await office.readTask('test', childId);
    const pendingBefore = await office.listPendingAttentions();
    const missingSource = { entity_type: 'message', id: 'missing-invoice-source' };
    const deniedOpen = { success: false, error: { code: 'NOT_FOUND', message: 'The requested object is unavailable.' } };
    expect(await invoke(await turnWithTool(executor, 'Home', 'open_detail'), { target: privateSource }))
      .toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });

    const target = await nativeTool(router, 'TaskDetail', 'update_requirements');
    try {
      const sourceRef = address(target.observation, 'Conversation', 'messages[0]', privateNote);
      expect(target.turn.inspectRef(sourceRef, 'value')).toEqual({ status: 'ready', value: privateSource });
      const args = { brief: 'Check both source rows.', reason: 'Supply the missing evidence.' };
      const missing = await target.invoke({ view_id: target.view.id, args: { ...args, operation_key: 'missing-source-link', links: [missingSource] }, refSlots: [] });
      const inaccessible = await target.invoke({ view_id: target.view.id, args: { ...args, operation_key: 'reviewer-only-source-link', links: [sourceRef] },
        refSlots: ['links[0]'] });
      for (const attempt of [missing, inaccessible]) {
        expect(attempt).toMatchObject({ kind: 'invocation', result: { status: 'completed', result: deniedOpen } });
      }
    } finally { target.turn.release(); }
    const unchanged = await office.readTask('test', childId);
    expect(unchanged.task).toEqual(before.task);
    expect(unchanged.requirements).toEqual(before.requirements);
    expect(await office.listPendingAttentions()).toEqual(pendingBefore);

    const parentLink = { entity_type: 'task', id: rootId };
    await taskAction(router, 'update_requirements', childTitle, {
      operation_key: 'approved-source-rows', brief: ['Approved invoice extracts:', ...rows].join('\n'),
      reason: 'Provide only the two rows approved for the task.', links: [parentLink],
    });
    const updated = await office.readTask('test', childId);
    expect(updated.task).toMatchObject({ revision: before.task.revision + 1, currentReqVersion: 2 });
    expect(updated.requirements.at(-1)?.links).toEqual([parentLink]);
    (await turnWithTool(executor, 'TaskDetail', 'submit_work', 'Requirements v2')).turn.release();
    const present = await nativeTool(executor, 'TaskDetail', 'submit_work');
    try {
      expect(present.view.body).toContain('Requirements v2');
      for (const row of rows) expect(present.view.body).toContain(row);
      for (const view of present.modelViews) expect(view.content).not.toContain(privateNote);
      expect(present.turn.inspectRef(address(present.observation, 'TaskDetail', 'related[3]', childTitle), 'value'))
        .toEqual({ status: 'ready', value: parentLink });
    } finally { present.turn.release(); }
    expect((await office.listPendingAttentions()).filter(({requestId}) =>
      !pendingBefore.some(item => item.requestId === requestId))).toHaveLength(1);
  }), 25_000);

it('shows only the current reviewer’s open delegation counts in the role’s Office people rows',
  () => withOfficeRuntime(async (runtime, office, path) => {
    const chief = await startActor(runtime, office, chiefRoute);
    const router = await startActor(runtime, office, routerRoute);
    const executor = await startActor(runtime, office, executorRoute);
    const nina = { employeeId: 'nina', agentId: 'nina', name: 'Nina', profile: '' };
    await office.addEmployeeToPosition('test', { operationKey: 'dashboard-nina', positionId: financePosition, employee: nina });
    await office.configureInstallation(routeFor(nina));
    for (const name of ['Ava','Bo','Cara','Zulu']) {
      const employee = { ...nina, employeeId: name.toLowerCase(), agentId: name.toLowerCase(), name };
      await office.addEmployeeToPosition('test', { operationKey: 'dashboard-' + employee.employeeId, positionId: financePosition, employee });
      await office.configureInstallation(routeFor(employee));
    }
    const otherLead = { ...nina, employeeId: 'outside-lead', agentId: 'outside-lead', name: 'Other lead' };
    await addUnitHead(office, 'dashboard-other-department', 'outside-dept', 'Other department', otherLead,
      { ...routeFor(otherLead), installationId: 'office' });
    const outside = { ...nina, employeeId: 'outside', agentId: 'outside', name: 'Outside Employee' };
    await office.addPositionWithStaff('test', { operationKey: 'dashboard-outside-employee', unitId: 'outside-dept',
      positionId: 'outside-reviewer', name: 'Outside reviewer', brief: 'Review outside department work.', employee: outside });
    await office.configureInstallation({ ...routeFor(outside), installationId: 'office' });
    const assignee = (id: string) => ({ entity_type: 'employee', id });
    const parent = (id: string) => ({ entity_type: 'task', id });
    const root = await createTask(chief, 'Open invoice work', { internal_only: true, assignee: assignee(routerRoute.employeeId) });
    const pending = await createTask(router, 'Pending current review', {
      parent_task: parent(root), assignee: assignee(executorRoute.employeeId), due_at: '2027-01-03T00:00:00Z',
    });
    const done = await createTask(router, 'Accepted invoice', { parent_task: parent(root), assignee: assignee(executorRoute.employeeId) });
    await createTask(router, 'Nina open task', { parent_task: parent(root), assignee: assignee(nina.employeeId) });
    await createTask(router, 'Zulu has a real assignment', { parent_task: parent(root), assignee: assignee('zulu') });
    await openTask(executor, pending);
    await taskAction(executor, 'submit_work', 'Pending current review', { operation_key: 'submit-current', result: 'Ready for review.' });
    await openTask(executor, done);
    await taskAction(executor, 'submit_work', 'Accepted invoice', { operation_key: 'submit-finished', result: 'Complete.' });
    await openTask(router, done);
    await taskAction(router, 'review_work', 'Accepted invoice', { operation_key: 'accept-finished', decision: 'accept' });
    const cancelled = await createTask(chief, 'Cancelled invoice work', { internal_only: true, assignee: assignee(routerRoute.employeeId) });
    const orphan = await createTask(router, 'Still open child under a cancelled parent',
      { parent_task: parent(cancelled), assignee: assignee(executorRoute.employeeId), due_at: '2027-01-02T00:00:00Z' });
    await openTask(executor, orphan);
    await taskAction(executor, 'submit_work', 'Still open child under a cancelled parent', {
      operation_key: 'submit-before-parent-cancel', result: 'A draft that cannot now be accepted.',
    });
    const upcoming = async () => (await office.overviewTasks('test')).upcoming.map(task => task.taskId);
    expect(await upcoming()).toEqual([orphan, pending]);
    await openTask(chief, cancelled);
    await taskAction(chief, 'cancel_task', 'Cancelled invoice work',
      { operation_key: 'cancel-dashboard-parent', reason: 'Owner withdrew the assignment.', external_effects: 'none' });
    expect((await office.readTask('test', orphan)).task).toMatchObject({ status: 'pending_review', dueAt: '2027-01-02T00:00:00.000Z' });
    expect(await upcoming()).toEqual([pending]);

    async function home(actor: Actor, containing: string) {
      const active = await turnWithTool(actor, 'Home', 'open_detail', containing);
      try { return active.view.body; } finally { active.turn.release(); }
    }
    const person = (body: string, name: string) => body.split('\n').find(line => line.startsWith('- [' + name + '](people['));
    const chiefHome = await home(chief, 'Open tasks you delegated: 1 · Awaiting your review: 0');
    expect(taskSignals(chiefHome)).toEqual(['Cleanup waiting: 1']);
    const organization = await office.readOrganization('test');
    const alex = organization.employees.find(employee => employee.employeeId === routerRoute.employeeId)!;
    const alexPosition = organization.positions.find(position => position.positionId === alex.positionId)!;
    const alexUnit = organization.orgUnits.find(unit => unit.unitId === alexPosition.unitId)!;
    expect(person(chiefHome, 'Alex')).toContain('Position: ' + alexPosition.name + ' · Unit: ' + alexUnit.name);
    expect(chiefHome.indexOf('### People')).toBeGreaterThan(-1);
    expect(person(chiefHome, 'Alex')).toContain('Open tasks you delegated: 1 · Awaiting your review: 0');
    expect(person(chiefHome, 'David')).toBeUndefined();
    const beforeHold = await home(router, 'Open tasks you delegated: 1 · Awaiting your review: 1');
    expect(taskSignals(beforeHold)).toEqual(['Cleanup action: 2', 'Review: 1', 'Submit: 1']);
    expect(person(beforeHold, 'David')).toContain('Open tasks you delegated: 1 · Awaiting your review: 1');
    expect(person(beforeHold, 'Nina')).toContain('Open tasks you delegated: 1 · Awaiting your review: 0');
    expect(beforeHold).toContain('### My delegated work (2/2)');
    expect(beforeHold).not.toMatch(/\[Pending current review\]\(delegated\[/);
    expect(beforeHold).not.toMatch(/\[Still open child under a cancelled parent\]\(delegated\[/);
    await openTask(router, orphan); // Still a readable record, not an open assignment.
    await openTask(router, pending);
    await taskAction(router, 'set_hold', 'Pending current review', { operation_key: 'hold-current-review', held: true });
    const held = await home(router, 'Awaiting your review: 0 · On hold: 1');
    expect(await upcoming()).toEqual([pending]);
    expect(taskSignals(held)).toEqual(['Cleanup action: 2', 'On hold: 1', 'Submit: 1']);
    expect(person(held, 'David')).toContain('Open tasks you delegated: 1 · Awaiting your review: 0 · On hold: 1');
    expect(held).not.toContain('Your review: submission');
    for (const actor of [chief, router, executor]) {
      await openTask(actor, root);
      const state = await adopt(actor);
      try {
        const detail = state.observation.views.find(item => item.type === 'TaskDetail' && item.name === 'Open invoice work')!;
        expect(detail.body).toMatch(/\[Pending current review\].*pending review · on hold/);
        if (actor === router) expect(detail.body).toContain('[this root task](parent_task:EntityRef)');
        else expect(detail.body).not.toContain('parent_task:EntityRef');
        if (actor === executor) expect(detail.body).not.toContain('**Child tasks:**');
        else expect(detail.body).toContain('**Child tasks:** 4 total · 1 accepted · 3 still open');
      } finally { state.turn.release(); }
    }
    expect((await office.readTask('test', pending)).task.status).toBe('pending_review');
    await taskAction(router, 'set_hold', 'Pending current review', { operation_key: 'release-current-review', held: false });
    const routerHome = await home(router, 'Open tasks you delegated: 1 · Awaiting your review: 1');

    async function searchEmployee(actor: Actor, query: string, scope: string, expected: string) {
      expect((await invoke(await turnWithTool(actor, 'Home', 'search'), { query, scope, entity_types: ['employee'] })).success).toBe(true);
      const state = await adopt(actor);
      try {
        const view = state.observation.views.find(item => item.type === 'SearchResults' && item.body.includes(expected));
        expect(view?.body).toContain(expected);
        return { body: view!.body,
          ref: state.turn.inspectRef(address(state.observation, 'SearchResults', 'results[0]', expected), 'value') };
      } finally { state.turn.release(); }
    }

    expect(routerHome).toContain('## People (5/6)');
    expect(routerHome).toContain('Use search with entity_types=[employee, org_unit].');
    expect(person(routerHome, 'Zulu')).toBeUndefined();
    const persisted = new Database(path, { readonly: true });
    persisted.pragma('busy_timeout = 3000');
    try {
      const rows = persisted.prepare('SELECT * FROM outbox ORDER BY request_id');
      const beforeSearch = rows.all();
      const found = await searchEmployee(router, 'Zulu', 'department', 'Open tasks you delegated: 1 · Awaiting your review: 0');
      expect(found.ref).toEqual({ status: 'ready', value: assignee('zulu') });
      expect((await searchEmployee(router, 'Outside Employee', 'all', '[Outside Employee]')).body).not.toContain('Open tasks you delegated:');
      expect((await searchEmployee(executor, 'Zulu', 'department', '[Zulu]')).body).not.toContain('Open tasks you delegated:');
      expect((await searchEmployee(chief, 'Alex', 'all', '[Alex]')).body).toContain('Open tasks you delegated: 1 · Awaiting your review: 0');
      expect(rows.all()).toEqual(beforeSearch);
    } finally { persisted.close(); }
    const executorHome = await home(executor, '# Office · David');
    expect(executorHome).not.toContain('Open tasks you delegated:');
    expect(taskSignals(executorHome)).toEqual(['Cleanup action: 1']);
    await releaseActor(office, chief);

    // Reused employee IDs in another tenant must not change these counts or notify the original reviewer.
    const tenantId = 'other-office';
    const routes = (await provisionRuntimeCompany(office, tenantId))
      .map(route => ({ ...route, grantId: 'other-grant-' + route.employeeId }));
    for (const route of routes) await office.configureInstallation(route);
    const otherChief = await startActor(runtime, office, routes[0]!);
    const otherRouter = await startActor(runtime, office, routes[1]!);
    const originalNotices = (await office.listPendingAttentions()).filter(item => item.tenantId === 'test');
    const otherRoot = await createTask(otherChief, 'Other tenant root', { internal_only: true, assignee: assignee(routerRoute.employeeId) });
    await createTask(otherRouter, 'Other tenant child', { parent_task: parent(otherRoot), assignee: assignee(executorRoute.employeeId) });
    const otherHome = await home(otherRouter, 'Open tasks you delegated: 1 · Awaiting your review: 0');
    expect(taskSignals(otherHome)).toEqual(['Submit: 1']);
    expect(person(otherHome, 'David')).toContain('Open tasks you delegated: 1 · Awaiting your review: 0');
    expect(await home(router, '# Office · Alex')).toBe(routerHome);
    expect((await office.listPendingAttentions()).filter(item => item.tenantId === 'test')).toEqual(originalNotices);
  }), 25_000);

it('B01 delegates and reviews entirely in Task, and a later DM creates no task', () => withOfficeRuntime(async (runtime, office) => {
  const chief = await startActor(runtime, office, chiefRoute);
  const rootId = await createTask(chief, 'Internal checks', { internal_only: true,
    assignee: { entity_type: 'employee', id: routerRoute.employeeId } });
  await releaseActor(office, chief);

  const router = await startActor(runtime, office, routerRoute);
  const executor = await startActor(runtime, office, executorRoute);
  const title = 'Verify inventory counts';
  const childId = await createTask(router, title, { parent_task: { entity_type: 'task', id: rootId },
    assignee: { entity_type: 'employee', id: executorRoute.employeeId } });
  await openTask(executor, childId);
  await taskAction(executor, 'submit_work', title, { operation_key: 'counts-result', result: 'The counts reconcile.' });
  await openTask(router, childId);
  await taskAction(router, 'review_work', title, { operation_key: 'accept-counts', decision: 'accept' });

  const decision = await office.readTask('test', childId);
  expect(decision.reviewsAndChanges).toMatchObject([{ kind: 'accept', subVersion: 1, taskRevision: decision.task.revision,
    actor: { employeeId: routerRoute.employeeId } }]);
  expect((await office.listAuditConversations('test')).items).toEqual([]);
  for (const actor of [router, executor]) {
    const search = await turnWithTool(actor, 'Home', 'search');
    expect((await invoke(search, { query: title, entity_types: ['task'] })).success).toBe(true);
    const result = await nativeTool(actor, 'Home', 'open_detail');
    try {
      const taskRef = address(result.observation, 'SearchResults', 'results[0]');
      expect(result.turn.inspectRef(taskRef, 'value')).toEqual({ status: 'ready', value: { entity_type: 'task', id: childId } });
      expect(await result.invoke({ args: { target: taskRef }, refSlots: ['target'] })).toMatchObject({
        kind: 'invocation', result: { status: 'completed', result: { success: true } },
      });
    } finally { result.turn.release(); }
    const snapshot = await actor.app.preview();
    if (snapshot.status !== 'previewed') throw new Error(snapshot.issue.code);
    const page = snapshot.views.find(view => view.type === 'TaskDetail' && view.name === title);
    expect(page?.body).toContain('Accepted · task revision ' + decision.task.revision + ' · submission v1 · Alex');
    expect(snapshot.views.some(view => view.type === 'Conversation')).toBe(false);
  }

  const before = (await office.listTasks('test')).items;
  await sendEmployeeDm(router, executorRoute.employeeId, 'inventory-dm', 'The office closes at five.');
  const conversations = (await office.listAuditConversations('test')).items;
  expect(conversations).toHaveLength(1);
  const dm = await office.readAuditMessages('test', conversations[0]!.conversationId);
  expect(dm.items).toMatchObject([{ content: 'The office closes at five.' }]);
  expect((await office.listTasks('test')).items).toEqual(before);
}), 25_000);

it('offers the parent submission after child acceptance only to the current assignee when a result is due',
  () => withOfficeRuntime(async (runtime, office) => {
    const chief = await startActor(runtime, office, chiefRoute);
    const router = await startActor(runtime, office, routerRoute);
    const executor = await startActor(runtime, office, executorRoute);
    const rootTitle = 'Inventory review';
    const childTitle = 'Check warehouse counts';
    const rootId = await createTask(chief, rootTitle, { internal_only: true,
      assignee: { entity_type: 'employee', id: routerRoute.employeeId } });
    const childId = await createTask(router, childTitle, { parent_task: { entity_type: 'task', id: rootId },
      assignee: { entity_type: 'employee', id: executorRoute.employeeId } });
    await openTask(executor, childId);
    await taskAction(executor, 'submit_work', childTitle, { operation_key: 'warehouse-counts', result: 'The counts reconcile.' });
    await openTask(router, childId);
    const pendingBeforeReview = await office.listPendingAttentions();
    await taskAction(router, 'review_work', childTitle, { operation_key: 'accept-warehouse-counts', decision: 'accept' });

    const parentLink = '- [Parent · Inventory review](related[2]:EntityRef)';
    const handoff = parentLink + ' · Your own result is still required. Open it with `open_detail` and use `submit_work` there.';
    const next = await nativeTool(router, 'Home', 'open_detail');
    try {
      const child = next.observation.views.find(view => view.type === 'TaskDetail' && view.name === childTitle);
      const xml = next.modelViews.find(view => view.viewId === child?.id)?.content;
      expect(xml?.split('\n## ')[0]).toContain(handoff);
      expect(child?.toolIds).toEqual([]);
      const target = address(next.observation, 'TaskDetail', 'related[2]', childTitle);
      expect(next.turn.inspectRef(target, 'value')).toEqual({ status: 'ready', value: { entity_type: 'task', id: rootId } });
      expect(await next.invoke({ args: { target }, refSlots: ['target'] })).toMatchObject({ kind: 'invocation',
        result: { status: 'completed', result: { success: true } } });
    } finally { next.turn.release(); }
    expect((await office.readTask('test', rootId)).task.status).toBe('assigned');
    expect(await office.listPendingAttentions()).toEqual(pendingBeforeReview);

    async function parentLine(actor: Actor, expectedSignal?: string) {
      await openTask(actor, childId);
      const snapshot = await actor.app.preview();
      if (snapshot.status !== 'previewed') throw new Error(snapshot.issue.code);
      if (expectedSignal) expect(taskSignals(snapshot.views.find(view => view.type === 'Home')?.body)).toEqual([expectedSignal]);
      const child = snapshot.views.find(view => view.type === 'TaskDetail' && view.name === childTitle);
      return child?.body.split('\n## ')[0]?.split('\n').find(line => line.startsWith(parentLink));
    }

    const peer = await startAdditionalExecutor(runtime, office, 'riley', 'Riley');
    for (const actor of [executor, peer, chief]) expect(await parentLine(actor)).toBe(parentLink);
    await taskAction(router, 'submit_work', rootTitle, { operation_key: 'submit-inventory', result: 'Finance checked the counts.' });
    expect(await parentLine(router)).toBe(parentLink);
    await openTask(chief, rootId);
    await taskAction(chief, 'review_work', rootTitle, { operation_key: 'revise-inventory', decision: 'revise', feedback: 'Cite the ledger.' });
    expect(await parentLine(router, 'Revise: 1')).toBe(handoff);
    await openTask(router, rootId);
    await taskAction(router, 'submit_work', rootTitle, { operation_key: 'resubmit-inventory', result: 'Ledger L-4 reconciles.' });
    await openTask(chief, rootId);
    await taskAction(chief, 'review_work', rootTitle, { operation_key: 'accept-inventory', decision: 'accept' });
    expect(await parentLine(router)).toBe(parentLink);
  }), 25_000);

it('V10-EXT-02 replaces the departed Router’s root reporting and child confirmation separately',
  () => withOfficeRuntime(async (runtime, office) => {
    const owner = await office.sendChiefMessage('test', { operationKey: 'source', content: 'Review the expense report.' });
    const chief = await startActor(runtime, office, chiefRoute);
    const router = await startActor(runtime, office, routerRoute);
    const executor = await startActor(runtime, office, executorRoute);
    const chiefToRouter = { entity_type: 'employee', id: routerRoute.employeeId };
    const rootTitle = 'Expense report';
    const rootId = await createTask(chief, rootTitle, {
      assignee: chiefToRouter, origin_message: { entity_type: 'message', id: owner.message.messageId },
    });
    const childTitle = 'Match expense records';
    const childId = await createTask(router, childTitle, { parent_task: { entity_type: 'task', id: rootId },
      assignee: { entity_type: 'employee', id: executorRoute.employeeId } });
    const otherTitle = 'Other assigned task';
    const otherId = await createTask(chief, otherTitle, { assignee: chiefToRouter, internal_only: true });
    const otherBefore = await office.readTask('test', otherId);
    await sendEmployeeDm(router, executorRoute.employeeId, 'private-dm', 'Private departmental follow-up.');
    const privateConversation = (await office.listAuditConversations('test')).items
      .find(conversation => conversation.conversationId !== owner.message.conversationId);
    if (!privateConversation) throw new Error('The Router’s private DM was not saved.');

    await openTask(router, rootId);
    const formerRouter = await nativeTool(router, 'TaskDetail', 'submit_work');
    try {
      await office.revokeInstallation(routerRoute);
      expect(await formerRouter.invoke({ view_id: formerRouter.view.id, refSlots: [],
        args: { operation_key: 'former-router-write', result: 'Attempt after revocation.' } })).toMatchObject({
        kind: 'invocation', result: { status: 'completed', result: { success: false,
          error: { code: expect.stringMatching(/^(OFFICE_WORKER_UNAUTHORIZED|LEASE_EXPIRED)$/) } } },
      });
    } finally { formerRouter.turn.release(); }
    await releaseActor(office, router);
    await expect(office.prepareWorker(routerRoute)).rejects.toMatchObject({ code: 'INSTALLATION_UNAVAILABLE' });

    await openTask(chief, rootId);
    await taskAction(chief, 'cancel_task', rootTitle, {
      operation_key: 'cancel-expense-root', reason: 'The Owner withdrew the expense review.', external_effects: 'unknown',
    });
    const root = await office.readTask('test', rootId);
    const child = await office.readTask('test', childId);
    expect(root.task).toMatchObject({ status: 'cancelled', cancellationCleanupStatus: 'cleanup_pending' });
    expect(child.task).toMatchObject({ status: 'assigned', cancellationCleanupStatus: null });

    const reporter = await startAdditionalExecutor(runtime, office, 'nina', 'Nina');
    const confirmer = await startAdditionalExecutor(runtime, office, 'omar', 'Omar');
    const rootGrant = await office.grantCleanupRole('test', rootId, {
      operationKey: 'root-report-grant', expectedTaskRevision: root.task.revision, role: 'report',
      substituteActor: { kind: 'agent', employeeId: reporter.route.employeeId },
      reason: 'Cover the root stop report.', incapacityEvidence: 'The Router’s installation was revoked and its Worker released.',
    });
    const childGrant = await office.grantCleanupRole('test', childId, {
      operationKey: 'child-confirm-grant', expectedTaskRevision: child.task.revision, role: 'confirm',
      substituteActor: { kind: 'agent', employeeId: confirmer.route.employeeId },
      reason: 'Independently confirm the child stop.', incapacityEvidence: 'The Router’s installation was revoked and its Worker released.',
    });
    expect(rootGrant.cancellationRecord?.activeGrants).toMatchObject([{ taskId: rootId, role: 'report',
      originalActor: { employeeId: routerRoute.employeeId }, substituteActor: { employeeId: reporter.route.employeeId } }]);
    expect(childGrant.cancellationRecord?.activeGrants).toMatchObject([{ taskId: childId, role: 'confirm',
      originalActor: { employeeId: routerRoute.employeeId }, substituteActor: { employeeId: confirmer.route.employeeId } }]);

    for (const [actor, taskId] of [[reporter, rootId], [confirmer, childId]] as const) {
      expect((await office.getEmployeeWork('test', actor.route.employeeId)).tasks.cleanupResponsibilities.map(task => task.taskId))
        .toEqual([taskId]);
      await openTask(actor, taskId);
      await openTask(actor, otherId);
      const cleanup = await nativeTool(actor, 'TaskDetail', 'cancel_task');
      try {
        expect(cleanup.view.toolIds).toHaveLength(1);
        const other = cleanup.observation.views.find(view => view.type === 'TaskDetail' && view.name === otherTitle);
        expect(other?.toolIds).toEqual([]);
        expect(await cleanup.invoke({ view_id: other!.id, refSlots: [],
          args: { operation_key: 'foreign-cleanup', reason: 'Attempt on another task.', external_effects: 'unknown' } }))
          .toMatchObject({ kind: 'rejected', issue: { code: 'TOOL_UNAVAILABLE' } });
      } finally { cleanup.turn.release(); }
      const read = await nativeTool(actor, 'Home', 'open_detail');
      try {
        for (const target of [
          { entity_type: 'dm', id: privateConversation.conversationId },
          { entity_type: 'message', id: owner.message.messageId },
        ]) {
          expect(await read.invoke({ args: { target }, refSlots: [] })).toMatchObject({
            kind: 'invocation', result: { status: 'completed', result: { success: false, error: { code: 'NOT_FOUND' } } },
          });
        }
      } finally { read.turn.release(); }
      expect(actor.desktop.listApps().map(app => app.installationId)).toEqual([actor.route.installationId]);
    }

    await taskAction(reporter, 'cancel_task', rootTitle, {
      operation_key: 'root-stop-report', reason: 'Root work stopped. External effects await a check.', external_effects: 'unknown',
    });
    const rootReport = await office.readTask('test', rootId);
    await office.recordHumanVerification('test', rootId, { expectedTaskRevision: rootReport.task.revision,
      operationKey: 'root-external-check', externalEffects: 'none', conclusion: 'The independent fixture log shows no root external effects.' });
    await openTask(chief, rootId);
    await taskAction(chief, 'cancel_task', rootTitle, {
      operation_key: 'confirm-root-stop', reason: 'Checked the root report and the verification record.', external_effects: 'none',
    });
    expect(await office.readTask('test', rootId)).toMatchObject({ task: { cancellationCleanupStatus: 'cleanup_pending' },
      cancellationRecord: { ownCleanupConfirmed: true, waitingOnChildren: true } });
    const waiting = await nativeTool(chief, 'Home', 'open_detail');
    try {
      expect(taskSignals(waiting.view.body)).toEqual(['Cleanup waiting: 1']);
      const root = waiting.observation.views.find(view => view.type === 'TaskDetail' && view.name === rootTitle)!;
      expect(root.body).toContain('**Child tasks:** 1 total · 0 accepted · 1 awaiting cleanup');
      expect(root.body.split('\n').find(line => line.includes('[' + childTitle + ']'))).toContain('cleanup unresolved');
      expect(locate(waiting.observation, 'TaskDetail', 'cancel_task', rootTitle)).toBeNull();
    } finally { waiting.turn.release(); }

    await taskAction(confirmer, 'cancel_task', childTitle, {
      operation_key: 'cancel-expense-child', reason: 'Stop the child after the root was cancelled.', external_effects: 'unknown',
    });
    await openTask(executor, childId);
    await taskAction(executor, 'cancel_task', childTitle, {
      operation_key: 'child-stop-report', reason: 'Child work stopped. External effects await a check.', external_effects: 'unknown',
    });
    const childReport = await office.readTask('test', childId);
    await openTask(confirmer, childId);
    const unverified = await turnWithTool(confirmer, 'TaskDetail', 'cancel_task', childTitle);
    expect(await invoke(unverified, { operation_key: 'unverified-child-stop',
      reason: 'Attempt before independent verification.', external_effects: 'none' }))
      .toMatchObject({ success: false, error: { code: 'CLEANUP_EVIDENCE_REQUIRED' } });
    await office.recordHumanVerification('test', childId, { expectedTaskRevision: childReport.task.revision,
      operationKey: 'child-external-check', externalEffects: 'none', conclusion: 'The independent fixture log shows no child external effects.' });
    await openTask(confirmer, childId);
    await taskAction(confirmer, 'cancel_task', childTitle, {
      operation_key: 'confirm-child-stop', reason: 'Checked the separate child report and verification.', external_effects: 'none',
    });
    expect(await office.readTask('test', rootId)).toMatchObject({ task: { cancellationCleanupStatus: 'settled',
      assignee: { employeeId: routerRoute.employeeId }, reviewer: { employeeId: chiefRoute.employeeId } },
      cancellationRecord: { ownCleanupConfirmed: true, waitingOnChildren: false, entries: expect.arrayContaining([
        expect.objectContaining({ phase: 'assignee_report', actor: { kind: 'agent', employeeId: reporter.route.employeeId },
          grantId: rootGrant.cancellationRecord?.activeGrants[0]?.grantId }),
      ]) } });
    expect(await office.readTask('test', childId)).toMatchObject({ task: { cancellationCleanupStatus: 'settled',
      assignee: { employeeId: executorRoute.employeeId }, reviewer: { employeeId: routerRoute.employeeId } },
      cancellationRecord: { entries: expect.arrayContaining([
        expect.objectContaining({ phase: 'reviewer_confirmation', actor: { kind: 'agent', employeeId: confirmer.route.employeeId },
          grantId: childGrant.cancellationRecord?.activeGrants[0]?.grantId,
          boundReportEntryId: childReport.cancellationRecord?.currentReportEntryId, verificationRecordId: expect.any(String) }),
      ]) } });
    await openTask(chief, rootId);
    const settledRoot = await adopt(chief);
    try {
      const root = settledRoot.observation.views.find(view => view.type === 'TaskDetail' && view.name === rootTitle);
      expect(root?.body).toContain('against the confirmed cancellation record');
      expect(root?.body).toContain('Ready for formal delivery as `delivery_for`');
    } finally { settledRoot.turn.release(); }
    expect(await office.readTask('test', otherId)).toMatchObject({ task: otherBefore.task, cancellationRecord: null });
    expect((await office.readAuditMessages('test', privateConversation.conversationId)).items)
      .toMatchObject([{ content: 'Private departmental follow-up.' }]);
  }), 25_000);

it('coordinates a held task across departments without stopping its workers or unrelated responsibilities',
  () => withOfficeRuntime(async (runtime, office, dbPath) => {
    const member = { employeeId: 'incoming-router', agentId: 'incoming-agent', name: 'Casey', profile: '' };
    const binding = { ...routeFor(member), installationId: 'office' };
    await addUnitHead(office, 'add-incoming', 'incoming', 'Incoming department', member, binding);

    const chief = await startActor(runtime, office, chiefRoute);
    const coordinator = await startActor(runtime, office, routerRoute);
    const worker = await startActor(runtime, office, executorRoute);
    const replacement = await startActor(runtime, office, binding);

    async function talk(actor: Actor, employeeId: string, name: string, key: string, content: string, attention: boolean) {
      const select = await turnWithTool(actor, 'Home', 'open_detail');
      expect((await invoke(select, { target: { entity_type: 'employee', id: employeeId } })).success).toBe(true);
      expect((await invoke(await turnWithTool(actor, 'OrganizationDetail', 'open_dm', name), {})).success).toBe(true);
      const result = await invoke(await turnWithTool(actor, 'Conversation', 'send_message', name), {
        operation_key: key, content, request_attention: attention,
      });
      expect(result).toMatchObject({ success: true, data: { messageId: expect.any(String) } });
      return { entity_type: 'message', id: result.data!.messageId as string };
    }
    function envelopes() {
      const db = new Database(dbPath, { readonly: true, fileMustExist: true });
      try {
        return db.prepare<[], { request_id: string; employee_id: string; subject_type: string; subject_id: string }>(
          'SELECT request_id, employee_id, subject_type, subject_id FROM outbox ORDER BY request_id').all();
      } finally { db.close(); }
    }
    const newEnvelopes = (before: ReturnType<typeof envelopes>) => envelopes().filter(row => !before.some(old => old.request_id === row.request_id));
    const briefing = 'Do not give out the private note PRIVATE-HOLD-421. You may share approved source PO-21 contains 8 units.';
    const privateRef = await talk(chief, routerRoute.employeeId, 'Alex', 'private-material', briefing, false);
    const owner = await office.sendChiefMessage('test', { operationKey: 'request-recheck', content: 'Recheck the approved invoice inputs.' });
    const title = 'Current invoice follow-up';
    const rootId = await createTask(chief, title, { assignee: { entity_type: 'employee', id: routerRoute.employeeId },
      origin_message: { entity_type: 'message', id: owner.message.messageId } });
    const unrelatedTitle = 'Unrelated payroll calculation';
    const unrelatedId = await createTask(chief, unrelatedTitle, { assignee: { entity_type: 'employee', id: routerRoute.employeeId },
      internal_only: true });
    const childTitle = 'Finish the original source check';
    const childId = await createTask(coordinator, childTitle, { assignee: { entity_type: 'employee', id: executorRoute.employeeId },
      parent_task: { entity_type: 'task', id: rootId } });
    await openTask(chief, rootId);
    await openTask(coordinator, rootId);
    await openTask(coordinator, unrelatedId);
    await openTask(coordinator, childId);
    await openTask(worker, childId);
    const beforeRoot = await office.readTask('test', rootId);
    const beforeChild = await office.readTask('test', childId);
    const beforeNotices = envelopes();

    const first = await nativeTool(chief, 'TaskDetail', 'set_hold');
    const beforeHoldSubmit = await turnWithTool(coordinator, 'TaskDetail', 'submit_work', title);
    try {
      const params = { view_id: first.view.id, args: { held: true, operation_key: 'hold-one-task' } };
      const fixed = { kind: 'invocation', result: { status: 'completed', result: {
        success: true, data: { taskId: rootId, revision: beforeRoot.task.revision + 1 },
      } } };
      expect(await first.invoke(params)).toMatchObject(fixed);
      expect(await first.invoke(params)).toMatchObject(fixed);
      expect(await invoke(beforeHoldSubmit, { operation_key: 'stale-held-root', result: 'This attempt must not commit.' }))
        .toMatchObject({ success: false, error: { code: 'REVISION_CONFLICT' } });
    } finally { first.turn.release(); beforeHoldSubmit.turn.release(); }

    const held = await office.readTask('test', rootId);
    expect(held.task).toMatchObject({ held: true, status: 'assigned', assignee: { employeeId: routerRoute.employeeId },
      reviewer: beforeRoot.task.reviewer, originMessageRef: beforeRoot.task.originMessageRef,
      currentReqVersion: beforeRoot.task.currentReqVersion });
    expect(held.requirements).toEqual(beforeRoot.requirements);
    expect(held.submissions).toEqual([]);
    expect((await office.readTask('test', childId)).task).toEqual(beforeChild.task);
    expect(newEnvelopes(beforeNotices)).toMatchObject([{ subject_type: 'task', subject_id: rootId, employee_id: routerRoute.employeeId }]);

    // The same live coordinator has no selected-task submit, may not delegate fresh
    // work beneath it, but keeps using work and conversations elsewhere.
    const creating = await turnWithTool(coordinator, 'Home', 'create_task');
    expect(creating.observation.views.find(view => view.type === 'Home')?.body).toContain('On hold');
    expect(locate(creating.observation, 'TaskDetail', 'submit_work', title)).toBeNull();
    expect(await invoke(creating, { operation_key: 'child-while-held', title: 'Must not create', brief: 'Check the invoice.',
      parent_task: { entity_type: 'task', id: rootId }, assignee: { entity_type: 'employee', id: executorRoute.employeeId } }))
      .toMatchObject({ success: false, error: { code: 'TASK_ACTION_UNAVAILABLE' } });
    const early = await adopt(chief);
    try {
      expect(locate(early.observation, 'TaskDetail', 'reassign', title)).toBeNull();
    } finally { early.turn.release(); }
    await taskAction(coordinator, 'submit_work', unrelatedTitle, {
      operation_key: 'unrelated-kept-running', result: 'The independent payroll totals agree.',
    });
    expect((await office.readTask('test', unrelatedId)).task).toMatchObject({ status: 'pending_review' });

    const beforeMessages = envelopes();
    const employeeNotice = await talk(coordinator, executorRoute.employeeId, 'David', 'consult-worker',
      'Please finish your existing source check. We are reviewing the plan for the parent only.', true);
    const managerNotice = await talk(coordinator, binding.employeeId, 'Casey', 'consult-incoming',
      'Would you take the formal review when the current source check is ready?', true);
    await talk(replacement, routerRoute.employeeId, 'Alex', 'return-coordination-plan',
      'Yes, after the original child is closed and only approved facts are shared.', false);
    expect(newEnvelopes(beforeMessages).map(row => [row.subject_type, row.subject_id, row.employee_id]).sort()).toEqual([
      ['message', employeeNotice.id, executorRoute.employeeId], ['message', managerNotice.id, binding.employeeId],
    ].sort());
    expect((await office.readTask('test', rootId)).task).toEqual(held.task);

    await taskAction(worker, 'submit_work', childTitle, {
      operation_key: 'settle-existing-child', result: 'PO-21 contains 8 approved units.',
    });
    await taskAction(coordinator, 'review_work', childTitle, { operation_key: 'accept-settled-child', decision: 'accept' });
    expect((await office.readTask('test', childId)).task.status).toBe('accepted');

    await taskAction(chief, 'update_requirements', title, { operation_key: 'attach-original-private-source',
      brief: 'Check the invoice with the original sources.', reason: 'Current assignee can read this source.', links: [privateRef] });
    const transfer = { operation_key: 'explicit-handoff', assignee: { entity_type: 'employee', id: binding.employeeId },
      reason: 'Move the formal invoice work to the authorized incoming department.' };
    const beforeBlocked = await office.readTask('test', rootId);
    const beforeBlockedNotices = envelopes();
    expect(await invoke(await turnWithTool(chief, 'TaskDetail', 'reassign', title), transfer))
      .toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    expect((await office.readTask('test', rootId)).task).toEqual(beforeBlocked.task);
    expect(envelopes()).toEqual(beforeBlockedNotices);
    expect(await invoke(await turnWithTool(replacement, 'Home', 'open_detail'), { target: privateRef }))
      .toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });

    const approved = 'Approved extract: PO-21 contains 8 units. Verify this amount.';
    await taskAction(chief, 'update_requirements', title, { operation_key: 'replace-with-approved-extract',
      brief: approved, reason: 'Send only the approved facts and already readable task.', links: [{ entity_type: 'task', id: childId }] });
    const handoffNotices = envelopes();
    await taskAction(chief, 'reassign', title, transfer);
    const transferred = await office.readTask('test', rootId);
    expect(transferred.task).toMatchObject({ held: true, assignee: { employeeId: binding.employeeId },
      reviewer: beforeRoot.task.reviewer, originMessageRef: beforeRoot.task.originMessageRef });
    expect(newEnvelopes(handoffNotices)).toMatchObject([{ subject_id: rootId, employee_id: binding.employeeId }]);
    await openTask(replacement, rootId);
    const whileHeld = await turnWithTool(replacement, 'Home', 'open_detail');
    try {
      const detail = whileHeld.observation.views.find(view => view.type === 'TaskDetail' && view.name === title);
      expect(detail?.body).toContain(approved);
      expect(detail?.body).toContain('**On hold:**');
      expect(detail?.body).not.toContain('PRIVATE-HOLD-421');
      expect(locate(whileHeld.observation, 'TaskDetail', 'submit_work', title)).toBeNull();
    } finally { whileHeld.turn.release(); }

    const beforeRelease = envelopes();
    await taskAction(chief, 'set_hold', title, { operation_key: 'release-after-coordination', held: false });
    expect((await office.readTask('test', rootId)).task.held).toBeUndefined();
    expect(newEnvelopes(beforeRelease)).toMatchObject([{ subject_id: rootId, employee_id: binding.employeeId }]);
    await taskAction(replacement, 'submit_work', title, { operation_key: 'replacement-submit', result: 'Approved source PO-21 confirms 8 units.' });
    await taskAction(chief, 'review_work', title, { operation_key: 'chief-review-final', decision: 'accept' });
    const original = await turnWithTool(chief, 'Home', 'open_detail');
    expect((await invoke(original, { target: { entity_type: 'message', id: owner.message.messageId } })).success).toBe(true);
    const deliver = await turnWithTool(chief, 'Conversation', 'send_message', 'Owner');
    expect((await invoke(deliver, { operation_key: 'chief-formally-delivers', content: 'PO-21 confirms 8 units.',
      request_attention: false, delivery_for: { entity_type: 'task', id: rootId } })).success).toBe(true);
    const result = await office.readTask('test', rootId);
    expect(result.task).toMatchObject({ status: 'accepted', deliveryStage: 'delivered',
      deliveryReceipt: { status: 'delivered', rootTaskId: rootId }, reviewer: beforeRoot.task.reviewer });
    expect(result.task.originMessageRef).toEqual(beforeRoot.task.originMessageRef);
    expect(result.submissions).toMatchObject([{ submitter: { employeeId: binding.employeeId } }]);
  }), 25_000);

it('lets only an enabled Chief open one empty private channel for current supervisors without moving work or waking anyone', async () => {
  async function view(actor: Actor, type: string) {
    const current = await observe(actor);
    try {
      return current.observation.views.find(frame => frame.type === type)?.body ?? '';
    } finally { current.turn.release(); }
  }
  async function noCreate(actor: Actor) {
    const current = await observe(actor);
    try { expect(locate(current.observation, 'Home', 'create_private_channel')).toBeNull(); }
    finally { current.turn.release(); }
  }
  await withOfficeRuntime(async (runtime, office) => {
    const chief = await startActor(runtime, office, chiefRoute);
    await noCreate(chief);
    expect(await view(chief, 'Home')).toContain('Tasks requiring action');
  });

  await withOfficeRuntime(async (runtime, office, path) => {
    const tenantId = chiefRoute.tenantId;
    const initialOtherRoute = { tenantId, employeeId:'robin', agentId:'second-router', installationId:'office',
      incarnationId:'first', grantId:'original-grant' };
    const otherRoute = {...initialOtherRoute, grantId:'restored-grant'};
    const inactiveRoute = {...otherRoute, employeeId:'inactive-router', agentId:'inactive-agent', grantId:'inactive-grant'};
    for (const [route, departmentId, name] of [[initialOtherRoute,'risk','Robin'],[inactiveRoute,'another','Inactive']] as const) {
      await addUnitHead(office, 'department-' + departmentId, departmentId, departmentId,
        { employeeId: route.employeeId, agentId: route.agentId, name, profile: '' }, route);
    }
    for (const name of ['Beta','Delta','Echo','Fifth']) {
      const employeeId='extra-'+name;
      const route={...otherRoute,employeeId,agentId:employeeId+'-agent'};
      await addUnitHead(office, 'extra-department-' + name, name, name,
        { employeeId, agentId: route.agentId, name, profile: '' }, route);
    }
    await provisionRuntimeCompany(office, 'foreign', 'foreign-');
    const disable = new Database(path);
    try { // No offboarding command: seed one synthetic inactive employee.
      disable.prepare('UPDATE employees SET active=0 WHERE tenant_id=? AND employee_id=?').run(tenantId,inactiveRoute.employeeId);
    } finally { disable.close(); }
    const chief = await startActor(runtime, office, chiefRoute);
    const owner = (await office.sendChiefMessage(tenantId,{operationKey:'private-owner-source',content:'Owner-only financial note.'})).message;
    const employee = (id: string) => ({ entity_type: 'employee', id });
    const origin = { entity_type:'message', id:owner.messageId };
    const rootTitle='original-owned-task';
    const root = await createTask(chief, rootTitle, { assignee:employee(routerRoute.employeeId),origin_message:origin });
    const title='Private department coordination';
    const chosen=[employee(routerRoute.employeeId),employee(otherRoute.employeeId)];
    const fresh=(active: Actor, data: JsonObject, refs: string[] = []) =>
      turnWithTool(active, 'Home', 'create_private_channel').then(turn=>invoke(turn,data,refs));
    const command=(operation_key: string, members=chosen) => ({title,members,operation_key});
    const database=new Database(path,{readonly:true});
    database.pragma('busy_timeout=3000');
    const capture=() => Object.fromEntries(['conversations','channel_members','messages','read_states','tasks','outbox','human_deliveries',
      'operation_receipts'].map(table=>[table,database.prepare('SELECT * FROM '+table).all()]));
    const memberScope=() => database.prepare('SELECT employee_id, read_from_seq FROM channel_members ORDER BY employee_id').all();
    try {
      const baseline=capture();
      for (const candidate of [chiefRoute.employeeId,executorRoute.employeeId,inactiveRoute.employeeId,'foreign-alex']) {
        expect(await fresh(chief, command('denied-'+candidate,[chosen[0]!,employee(candidate)])))
          .toEqual({success:false,error:{code:'NOT_FOUND',message:'The requested object is unavailable.'}});
      }
      expect(await fresh(chief,command('duplicate',[chosen[0]!,chosen[0]!])))
        .toMatchObject({success:false,error:{code:'INVALID_INPUT'}});
      expect(await fresh(chief,{...command('overlong'),title:'界'.repeat(81)}))
        .toMatchObject({success:false,error:{code:'INVALID_INPUT'}});
      expect(await fresh(chief,{...command('linebreak'),title:'Private\nchannel'}))
        .toMatchObject({success:false,error:{code:'INVALID_INPUT'}});
      expect(await fresh(chief,command(rootTitle))).toMatchObject({success:false,error:{code:'OPERATION_KEY_CONFLICT'}});

      const search=()=>turnWithTool(chief,'Home','search');
      expect(await view(chief,'Home')).not.toContain('Robin');
      expect((await invoke(await search(),{query:'Robin',entity_types:['employee']})).success).toBe(true);
      const stale=await turnWithTool(chief,'Home','create_private_channel');
      await office.revokeInstallation(initialOtherRoute);
      expect(await invoke(stale,command('stale-while-revoked'))).toEqual({
        success:false,error:{code:'NOT_FOUND',message:'The requested object is unavailable.'},
      });
      const missing=await turnWithTool(chief,'Home','create_private_channel');
      await office.restoreInstallation(otherRoute,initialOtherRoute.grantId);
      expect(await invoke(missing,command('stale-after-regrant'))).toMatchObject({success:false,error:{code:'NOT_FOUND'}});
      expect(capture()).toEqual(baseline);

      // Refresh the adopted SearchResults before choosing the sixth supervisor.
      expect((await invoke(await search(),{query:'Robin',entity_types:['employee']})).success).toBe(true);
      const mint=await turnWithTool(chief,'Home','create_private_channel');
      const input={ ...command('new-room'), members:[
        address(mint.observation,'SearchResults','results[0]'),address(mint.observation,'Home','people[0]'),
      ] };
      const minted=await invoke(mint,input,['members[0]','members[1]']);
      expect(minted).toMatchObject({success:true,data:{channel:{entity_type:'channel',id:expect.stringMatching(/^[0-9a-f-]{36}$/)}}});
      const channel=minted.success ? minted.data?.channel as unknown as {entity_type:'channel';id:string} : null;
      if (!channel) throw new Error('No channel Ref.');
      expect(await fresh(chief,command('new-room'))).toEqual(minted);
      expect(await fresh(chief,command('new-room',[...chosen].reverse()))).toEqual(minted);
      expect(await fresh(chief,{...command('new-room'),title:'Different intent'}))
        .toMatchObject({success:false,error:{code:'OPERATION_KEY_CONFLICT'}});
      expect(await invoke(await search(),{operation_key:'new-room'})).toMatchObject({success:true});
      expect(await view(chief,'SearchResults')).toMatch(/committed[\s\S]*Open verified target/);
      const saved=capture();
      expect(saved.conversations).toEqual([...baseline.conversations!,expect.objectContaining({conversation_id:channel.id,
        kind:'channel',title,purpose:'',last_seq:0,participant_a:null,participant_b:null,root_message_id:null})]);
      expect(saved.operation_receipts).toHaveLength(baseline.operation_receipts!.length+1);
      expect(memberScope()).toEqual([routerRoute,chiefRoute,otherRoute].map(route=>({employee_id:route.employeeId,read_from_seq:1})));
      for (const table of ['messages','read_states','tasks','outbox','human_deliveries']) expect(saved[table]).toEqual(baseline[table]);
      expect((await office.readTask(tenantId,root)).task.originMessageRef?.messageId).toBe(owner.messageId);
      await expect(office.readAuditMessages(tenantId,channel.id,{})).rejects.toMatchObject({code:'NOT_FOUND'});
      expect(JSON.stringify(await office.listAuditConversations(tenantId))).not.toContain(channel.id);
      expect(database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

      const [first,second,nonmember]=await Promise.all([routerRoute,otherRoute,executorRoute].map(route=>startActor(runtime,office,route)));
      const open=(actor: Actor, target: JsonObject)=>turnWithTool(actor,'Home','open_detail').then(active=>invoke(active,{target}));
      for (const router of [first!,second!]) {
        await noCreate(router);
        expect(await open(router,channel)).toMatchObject({success:true});
        expect(await view(router,'Conversation')).toMatch(/Private department coordination[\s\S]*0\/0 messages shown/);
        expect(await open(router,origin)).toMatchObject({success:false,error:{code:'NOT_FOUND'}});
      }
      await noCreate(nonmember!);
      expect(await open(nonmember!,channel)).toMatchObject({success:false,error:{code:'NOT_FOUND'}});
      await invoke(await turnWithTool(nonmember!,'Home','search'),{query:title,entity_types:['channel']});
      expect(await view(nonmember!,'SearchResults')).toContain('Search results (0/0)');

      const members=(...ids: string[])=>ids.map(employeeId=>({employeeId,readFromSeq:1}));
      await office.configurePrivateChannels!([{tenantId,channelId:channel.id,title,members:members(chiefRoute.employeeId,otherRoute.employeeId)}]);
      expect(await fresh(chief,command('new-room'))).toEqual(minted);
      expect(await open(first!,channel)).toMatchObject({success:false,error:{code:'NOT_FOUND'}});
      await office.configurePrivateChannels!([{tenantId,channelId:channel.id,title,members:members(otherRoute.employeeId)}]);
      expect(await fresh(chief,command('new-room'))).toEqual({
        success:false,error:{code:'NOT_FOUND',message:'The requested object is unavailable.'},
      });
      await invoke(await search(),{operation_key:'new-room'});
      expect(await view(chief,'SearchResults')).toContain('unavailable');
      expect(await view(chief,'SearchResults')).not.toContain('Open verified target');
      expect(memberScope()).toEqual(members(otherRoute.employeeId).map(member=>({employee_id:member.employeeId,read_from_seq:1})));
      const final=capture();
      expect(final.conversations).toEqual(saved.conversations);
      expect(final.operation_receipts).toEqual(saved.operation_receipts);
      expect(final.outbox).toEqual(baseline.outbox);
    } finally { database.close(); }
  }, true);
}, 20000);

// Append to a temporary copy of the Office Runtime test to reuse its fixture and native tool helpers.
it('edits Tom’s current position from Johnny’s existing Office page', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-position-edit-peer-'));
  const office = await openOfficeService({ dbPath: join(dir, 'office.sqlite'), spaceId: 'test', launchId: 'test-launch', hostEpoch: 1 });
  const runtime = createRuntime();
  const employee = (name: string) => ({ employeeId: name, agentId: 'agent-' + name, name, profile: '' });
  const staff = [employee('Johnny'), employee('Sofia'), employee('Tom')] as const;
  const [head, designer, writer] = staff.map(person => routeFor(person)) as [OfficeWorkerBinding, OfficeWorkerBinding, OfficeWorkerBinding];
  try {
    await office.provisionTenant(initialCompany({ tenantId: 'test', name: '岗位操作复验', overview: '合成样例' }, ...staff));
    for (const route of [head, designer, writer]) await office.configureInstallation(route);
    const before = await office.readTrustedGuidance(writer);
    const initial = before.source;
    const replacement = initial.positionBrief + '\n按已有规定保留必要的核对来源。';
    let operationKey: string | undefined;
    for (const route of [designer, head]) {
      const actor = await startActor(runtime, office, route);
      const query = await turnWithTool(actor, 'Home', 'search');
      expect(await invoke(query, { query: initial.positionName, entity_types: ['position'], scope: 'all' })).toMatchObject({ success: true });
      const open = await turnWithTool(actor, 'Home', 'open_detail');
      const target = address(open.observation, 'SearchResults', 'results[0]', initial.positionName);
      expect(await invoke(open, { target }, ['target'])).toMatchObject({ success: true });
      const {turn, observation} = await observe(actor);
      try {
        const position = observation.views.find(v => v.type === 'OrganizationDetail' && v.name === initial.positionName);
        expect(position?.body).toContain(initial.positionBrief);
        const projection = projectDesktop({turn, apps:[{appId:actor.app.appId,instanceId:actor.app.instanceId}],
          catalog:actor.desktop.listApps().map(app=>({app})),capabilities:['editText']});
        const offered = projection.views.find(v=>v.viewId===position?.id)?.content.match(/^@starttext(?:_[1-9][0-9]*)? (\S+)$/m);
        expect(Boolean(offered)).toBe(route === head);
        if (!offered) continue;
        const bound = adoptPresentation(actor.desktop,turn,projection);
        if (bound.status !== 'adopted') throw new Error(bound.issue.code);
        const edit = await bound.invokeNative('system-edit_text', {target:offered[1], old_text:initial.positionBrief,
          new_text:replacement}, 'peer-edit');
        expect(edit).toMatchObject({ kind:'invocation', result:{status:'completed',
          result:{success:true,data:{revision:initial.positionRevision+1,operationKey:expect.any(String)}}} });
        if (edit.kind !== 'invocation' || edit.result.status !== 'completed' || !edit.result.result.success) throw new Error('Edit failed');
        const key = edit.result.result.data?.operationKey;
        if (typeof key !== 'string') throw new Error('Missing edit receipt key');
        operationKey=key;
      } finally { turn.release(); }
      const lookup = await turnWithTool(actor, 'Home', 'search');
      expect(await invoke(lookup, { operation_key: operationKey! })).toMatchObject({ success: true });
      const receiptPage = await adopt(actor);
      try {
        const body = receiptPage.observation.views.find(view => view.type === 'SearchResults')?.body;
        expect(body).toContain('committed');
        expect(body).toContain('[Open verified target](target[0]:EntityRef)');
      } finally { receiptPage.turn.release(); }
    }
    expect(before.isCurrent()).toBe(false);
    expect(before.hasCurrentAccess()).toBe(true);
    const after = (await office.readTrustedGuidance(writer)).source;
    expect(after.positionBrief).toBe(replacement);
    expect(after.approvedApps).toEqual(initial.approvedApps);
    expect(after.roleKindId).toBe(initial.roleKindId);
    expect(after.myRoleRevision).toBe(initial.myRoleRevision + 1);
    const stale = { operationKey: 'stale-owner-edit', brief: replacement, expectedRevision: initial.positionRevision };
    await expect(office.publishPositionBrief('test', initial.positionId, stale)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    const db = new Database(join(dir, 'office.sqlite'), { readonly: true });
    try {
      expect(db.prepare(`SELECT published_by FROM position_brief_versions WHERE tenant_id = 'test' AND position_id = ? AND version = 2`)
        .get(initial.positionId)).toEqual({ published_by: 'employee:Johnny' });
      expect(db.prepare(`SELECT operation_key FROM operation_receipts WHERE tenant_id = 'test' AND principal = 'employee:Johnny'
        AND operation_key = ?`).all(operationKey!)).toEqual([{ operation_key: operationKey }]);
    } finally { db.close(); }
  } finally {
    try { expect((await runtime.beginClose().completion).resourcesReleased).toBe(true); }
    finally { await office.close(); await rm(dir, { recursive: true, force: true }); }
  }
}, 20_000);
