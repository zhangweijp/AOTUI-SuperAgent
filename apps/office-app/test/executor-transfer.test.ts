import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRuntime } from '@aotui/runtime';
import { expect, it } from 'vitest';
import { openOfficeService, type OfficeWorkerBinding, type ProvisionTenantInput } from '../dist/service/index.js';
import { OfficeDb } from '../dist/service/database.js';
import { transferExecutor, type TransferExecutorInput } from '../dist/service/executor-transfer.js';
import type { TaskObservation } from '../dist/service/tasks.js';

const rootTenant = 'company';
const spaceId = 'space';
const seeds: ProvisionTenantInput = {
  operationKey: 'original', tenant: { tenantId: rootTenant, name: 'Sample company', overview: '' },
  department: { departmentId: 'source-dept', name: 'Source', overview: '' },
  employees: [
    { employeeId: 'chief', agentId: 'chief', role: 'chief', name: 'Chief', departmentId: null, profile: '' },
    { employeeId: 'source-lead', agentId: 'source-lead', role: 'department_router', name: 'Source lead', departmentId: 'source-dept', profile: '' },
    { employeeId: 'staff', agentId: 'staff', role: 'executor', name: 'Affected Executor', departmentId: 'source-dept', profile: 'Current profile' },
  ],
};
const binding = (employeeId: string): OfficeWorkerBinding => ({
  tenantId: rootTenant, employeeId, agentId: employeeId, installationId: 'office',
  incarnationId: 'installed-' + employeeId, grantId: 'grant-' + employeeId,
});
const employee = (id: string) => ({ entity_type: 'employee', id });
const department = (id: string) => ({ entity_type: 'department', id });

it('moves only the agreed Executor after real Office Worker drain, retaining targeted messages and unrelated work', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'office-executor-transfer-'));
  const dbPath = join(directory, 'office.sqlite');
  const office = await openOfficeService({ dbPath, spaceId, launchId: 'launch', hostEpoch: 1, knowledgeEnabled: true });
  const db = new OfficeDb(dbPath, Date.now, false, true);
  const runtime = createRuntime();
  type RpcResult<T> = { ok: true; result: T } | { ok: false; code: string; message: string };

  async function start(id: string) {
    const route = binding(id);
    const launch = await office.prepareWorker(route);
    const desktop = await runtime.createDesktop();
    desktop.registerApp({ installationId: 'office', name: 'office', modulePath: fileURLToPath(new URL('../dist/entry.js', import.meta.url)),
      config: launch.config });
    const opening = desktop.openApp('office');
    const instance = desktop.listApps().find(candidate => candidate.status === 'starting')?.instanceId;
    if (!instance) throw new Error('no actual Office Runtime instance');
    await office.bindWorkerInstance(launch.bindingId, instance);
    const app = await opening;
    const request = <T>(method: string, args: unknown[]) => fetch(launch.config.office.endpoint, { method: 'POST',
      headers: { authorization: 'Bearer ' + launch.config.office.credential, 'content-type': 'application/json' },
      body: JSON.stringify({ method, args }),
    }).then(response => response.json() as Promise<RpcResult<T>>);
    const registered = await request<{ registrationId: string }>('register', []);
    if (!registered.ok) throw new Error(registered.code);
    const rpc = <T>(method: string, ...args: unknown[]) => request<T>(method, [registered.result.registrationId, ...args]);
    return {
      rpc,
      async execute<T = TaskObservation>(operation: unknown): Promise<T> {
        const reply = await rpc<T>('execute', operation);
        if (!reply.ok) throw new Error(reply.code + ': ' + reply.message);
        return reply.result;
      },
      async myRole() {
        const turn = desktop.beginTurn();
        try {
          const sample = await turn.observe([app]);
          const actual = sample.status === 'observed' ? sample.apps[0] : sample;
          if (actual?.status !== 'observed') throw new Error('missing Office Runtime projection');
          return actual.observation.vstatic?.entries[0];
        } finally { turn.release(); }
      },
      async release() {
        expect((await app.beginClose().completion).resourcesReleased).toBe(true);
        await office.onAppInstanceReleased({ reason: 'close_released', hostEpoch: 1, agentId: route.agentId,
          installationId: 'office', incarnationId: route.incarnationId, runtimeInstanceId: app.instanceId, releasedAtMs: Date.now() });
      },
    };
  }

  type Actor = Awaited<ReturnType<typeof start>>;
  const createRoot = (actor: Actor, title: string, supervisor: string) =>
    actor.execute({ kind: 'create_task', input: { operationKey: title, title, brief: 'A wholly synthetic business brief.',
      internalOnly: true, assignee: employee(supervisor) } });
  const createChild = (actor: Actor, title: string, taskId: string, assignee: string) =>
    actor.execute({ kind: 'create_task', input: { operationKey: title, title, brief: 'Complete a single synthetic task.',
      parentTask: { entity_type: 'task', id: taskId }, assignee: employee(assignee) } });
  const submit = (actor: Actor, observed: TaskObservation, key: string, links: unknown[] = []) =>
    actor.execute({ kind: 'update_task', observed, command: { kind: 'submit_work', operationKey: key,
      result: 'Synthetic plan or work outcome.', links } });
  const accept = (actor: Actor, observed: TaskObservation, key: string) =>
    actor.execute({ kind: 'update_task', observed, command: { kind: 'review_work', decision: 'accept', operationKey: key } });
  const scoped = (id: string, input: TransferExecutorInput, quiescent = true, tenant = rootTenant) =>
    db.write(() => transferExecutor(db, tenant, spaceId, id, input, quiescent));
  const state = (id: string) => db.read(() => db.employee(rootTenant, id));
  const notices = (id: string) => db.read(() => db.all<{ request_id: string; subject_type: string; employee_id: string }>(
    'SELECT request_id,subject_type,employee_id FROM outbox WHERE tenant_id=? AND employee_id=? AND handed_off_at IS NULL', rootTenant, id));

  try {
    await office.provisionTenant(seeds);
    for (const item of seeds.employees) await office.configureInstallation(binding(item.employeeId));
    await office.addDepartment(rootTenant, { operationKey: 'staff-destination',
      department: { departmentId: 'destination-dept', name: 'Destination', overview: '' },
      employee: { employeeId: 'target-lead', agentId: 'target-lead', name: 'Destination lead',
        departmentId: 'destination-dept', role: 'department_router', profile: '' }, binding: binding('target-lead') });
    const oldPosition = 'Only the original department’s current reconciliation remit.';
    for (const [id, positionBrief] of [['writer', undefined], ['old-position', oldPosition]] as const) {
      await office.addExecutor(rootTenant, { operationKey: 'add-' + id, binding: binding(id),
        employee: { employeeId: id, agentId: id, role: 'executor', name: id, departmentId: 'source-dept', profile: '' },
        ...(positionBrief && { positionBrief }) });
    }
    const [chief, source, target, staff, writer] = await Promise.all(['chief','source-lead','target-lead','staff','writer'].map(start));
    expect(await staff.myRole()).toMatchObject({ version: 1, content: expect.stringContaining('Supervisor: Source lead') });

    const plan = await createRoot(chief, 'Plan a transfer', 'source-lead');
    const missingRefs = await createRoot(chief, 'A plan for something else', 'source-lead');
    const wrongPlan = await accept(chief, await submit(source, missingRefs, 'wrong-submit'), 'wrong-accept');
    const originalRoot = await createRoot(chief, 'Existing work', 'source-lead');
    const child = await createChild(source, 'Still responsible', originalRoot.taskId, 'staff');
    const apply = { operationKey: 'transfer-original', departmentId: 'destination-dept', expectedRevision: 1,
      planTaskId: plan.taskId, expectedPlanRevision: plan.revision };
    expect(() => scoped('staff', apply)).toThrow(/验收的内部协作任务/);
    expect(() => scoped('staff', { ...apply, planTaskId: wrongPlan.taskId, expectedPlanRevision: wrongPlan.revision })).toThrow(/引用这名员工和目标部门/);
    expect(() => scoped('staff', apply, true, 'another-tenant')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));

    for (const recipient of ['staff', 'target-lead']) {
      const { conversationId } = await source.execute<{conversationId:string}>({ kind: 'open_dm', employeeId: recipient });
      await source.execute({ kind: 'send_message', conversationId, observed: 0,
        input: { operationKey: 'coordinate-' + recipient, content: 'Please discuss the explicitly selected transfer plan.',
          requestAttention: true } });
      if (recipient === 'staff') {
        const dm = { entity_type: 'dm', id: conversationId };
        expect(await staff.rpc('open_detail', dm, [])).toMatchObject({ ok: true, result: { ref: dm } });
        expect(await target.rpc('open_detail', dm, [])).toMatchObject({ ok: false, code: 'NOT_FOUND' });
        await staff.execute({ kind: 'send_message', conversationId, observed: 0,
          input: { operationKey: 'affected-employee-plan', content: 'Keep the original verifier until I finish the outstanding child.',
            requestAttention: false } });
      }
    }
    expect([...notices('staff'), ...notices('target-lead')].filter(item => item.subject_type === 'message')
      .map(item => item.employee_id)).toEqual(['staff', 'target-lead']);
    expect(notices('chief').some(item => item.subject_type === 'message')).toBe(false);

    const unrelated = await createRoot(chief, 'An independent request', 'target-lead');
    const independent = await accept(chief, await submit(target, unrelated, 'independent-submit'), 'independent-accept');
    expect((await office.readTask(rootTenant, independent.taskId)).task.status).toBe('accepted');

    const accepted = await accept(chief, await submit(source, plan, 'proposed-plan',
      ['staff','writer','old-position'].map(employee).concat(department('destination-dept'))), 'plan-accept');
    const intent = { ...apply, expectedPlanRevision: accepted.revision };
    expect(() => scoped('staff', { ...intent, expectedPlanRevision: plan.revision })).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
    expect(() => scoped('staff', intent)).toThrow(/未结任务/);
    const term = await accept(source, await submit(staff, child, 'finished-child'), 'child-accept');
    expect(() => scoped('staff', intent)).toThrow(/任务通知尚未完成/);
    for (const item of notices('staff').filter(item => item.subject_type === 'task')) {
      await office.acknowledgeAttention(item.request_id);
      await office.acknowledgeHandoff(item.request_id);
    }
    expect(() => scoped('staff', intent)).toThrow(/未确认释放/);

    const draft = await writer.execute<{knowledgeId:string; revision:number}>({ kind: 'submit_knowledge',
      input: { operationKey:'new-private-draft', title:'Privately reviewed work', body:'Original unpublished material.' } });
    const returned = await source.execute({ kind: 'change_knowledge', observed:draft,
      command: { kind:'review', operationKey:'return-private-draft', decision:'revise', feedback:'Check the proof before sharing.' } });
    expect(returned).toMatchObject({ status:'revision_requested' });
    await writer.release();
    const draftState = () => db.read(() => db.get('SELECT * FROM knowledge WHERE tenant_id=? AND knowledge_id=?',rootTenant,draft.knowledgeId));
    const beforeDraft = draftState();
    for (const [id, reason] of [['writer', /未结.*知识稿/], ['old-position', /不能自动沿用/]] as const) {
      const blockedIntent = { ...intent, operationKey:'reject-' + id };
      const member = state(id);
      expect(db.read(() => db.get('SELECT 1 FROM tasks WHERE tenant_id=? AND (assignee_id=? OR reviewer_id=?)',rootTenant,id,id))).toBeUndefined();
      expect(() => scoped(id, blockedIntent)).toThrow(reason);
      expect(state(id)).toEqual(member);
      expect(db.read(() => db.receipt(rootTenant,'human',blockedIntent.operationKey))).toBeUndefined();
    }
    expect(draftState()).toEqual(beforeDraft);
    expect(draftState()).toMatchObject({ published_version:null,working_body:'Original unpublished material.' });
    expect(await target.rpc('open_detail',{ entity_type:'knowledge',id:draft.knowledgeId },[]))
      .toMatchObject({ ok:false,code:'NOT_FOUND' });
    expect(state('old-position').position_brief).toBe(oldPosition);

    const before = ['chief','staff','source-lead','target-lead'].map(state);
    const priorBinding = db.read(() => db.installation(rootTenant, 'staff'));
    const earlierTasks = db.read(() => db.all('SELECT * FROM tasks ORDER BY task_id'));
    const earlierOutbox = db.read(() => db.all('SELECT * FROM outbox ORDER BY request_id'));
    expect(db.read(() => db.receipt(rootTenant,'human',intent.operationKey))).toBeUndefined();
    await staff.release();
    expect(() => scoped('staff', intent, false)).toThrow(/未确认释放/);

    const applied = scoped('staff', intent);
    expect(applied).toEqual({ employeeId: 'staff', departmentId: 'destination-dept', revision: 2 });
    expect(scoped('staff', intent, false)).toEqual(applied);
    expect(() => scoped('staff', { ...intent, expectedRevision: 3 })).toThrow(expect.objectContaining({ code: 'OPERATION_KEY_CONFLICT' }));
    expect(db.read(() => db.installation(rootTenant, 'staff'))).toEqual(priorBinding);
    expect(db.read(() => db.all('SELECT * FROM tasks ORDER BY task_id'))).toEqual(earlierTasks);
    expect(db.read(() => db.all('SELECT * FROM outbox ORDER BY request_id'))).toEqual(earlierOutbox);
    for (const old of before) {
      const current = state(old.employee_id);
      expect(current.home_projection_seq).toBe(old.home_projection_seq + (old.employee_id === 'chief' ? 0 : 1));
      expect(current.my_role_revision).toBe(old.my_role_revision + (old.employee_id === 'staff' ? 1 : 0));
    }
    expect(state('staff')).toMatchObject({ agent_id: 'staff', role: 'executor', department_id: 'destination-dept', profile: 'Current profile' });
    expect((await office.readTask(rootTenant, term.taskId)).task.status).toBe('accepted');

    expect(await staff.rpc('snapshot', { details: [] })).toMatchObject({ ok: false, code: 'OFFICE_WORKER_UNAUTHORIZED' });
    expect(await source.rpc('execute', { kind: 'edit_organization', target: employee('staff'), revision: 2,
      input: { operationKey: 'outside-profile', oldText: 'Current profile', newText: 'Not authorized' } }))
      .toMatchObject({ ok: false, code: 'FORBIDDEN' });
    await expect(createChild(source, 'No former assignment', originalRoot.taskId, 'staff')).rejects.toThrow(/NOT_FOUND/);
    const fresh = await start('staff');
    expect(await fresh.myRole()).toMatchObject({ version: 2, content: expect.stringContaining('Supervisor: Destination lead') });
    const newRoot = await createRoot(chief, 'New lawful work', 'target-lead');
    const newChild = await createChild(target, 'First lawful new assignment', newRoot.taskId, 'staff');
    expect((await office.readTask(rootTenant, newChild.taskId)).task.assignee).toMatchObject({ employeeId: 'staff' });
  } finally {
    try { expect((await runtime.beginClose().completion).resourcesReleased).toBe(true); }
    finally { db.close(); await office.close(); await rm(directory, { recursive: true, force: true }); }
  }
});
