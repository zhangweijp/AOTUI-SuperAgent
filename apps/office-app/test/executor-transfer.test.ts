import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRuntime } from '@aotui/runtime';
import { expect, it } from 'vitest';
import { openOfficeService, type OfficeWorkerBinding } from '../dist/service/index.js';
import { initialCompany } from './fixtures/company.js';
import type { TaskObservation } from '../dist/service/tasks.js';

const rootTenant = 'company';
const spaceId = 'space';
const staffSeed = (id: string, name: string, profile = '') => ({ employeeId: id, agentId: id, name, profile });
const chiefSeed = staffSeed('chief', 'Chief');
const sourceSeed = staffSeed('source-lead', 'Source lead');
const targetSeed = staffSeed('target-lead', 'Target lead');
const reassigned = staffSeed('staff', 'Affected employee', 'Current profile');
const seeds = initialCompany({ tenantId: rootTenant, name: 'Sample company', overview: '' },
  chiefSeed, sourceSeed, staffSeed('rapid', 'Rapid employee'), { designUnitId: 'source', designName: 'Source' });
const binding = (employeeId: string): OfficeWorkerBinding => ({
  tenantId: rootTenant, employeeId, agentId: employeeId, installationId: 'office',
  incarnationId: 'installed-' + employeeId, grantId: 'grant-' + employeeId,
});
const employee = (id: string) => ({ entity_type: 'employee', id });

it('changes the current position while live work retains its original assignee, reviewer, and private evidence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'office-executor-transfer-'));
  const dbPath = join(directory, 'office.sqlite');
  const office = await openOfficeService({ dbPath, spaceId, launchId: 'launch', hostEpoch: 1, knowledgeEnabled: true });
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
      async guidance() { return (await office.readTrustedGuidance(route)).source; },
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
  const submit = (actor: Actor, observed: TaskObservation, key: string) =>
    actor.execute({ kind: 'update_task', observed, command: { kind: 'submit_work', operationKey: key,
      result: 'Synthetic work outcome.' } });
  const accept = (actor: Actor, observed: TaskObservation, key: string) =>
    actor.execute({ kind: 'update_task', observed, command: { kind: 'review_work', decision: 'accept', operationKey: key } });
  try {
    await office.provisionTenant(seeds);
    await office.createUnitWithStaff(rootTenant, {
      operationKey: 'destination', unitId: 'destination', name: 'Destination',
      charterBody: 'Review authorized records.', positionId: 'target-head', positionName: 'Target lead',
      positionBrief: 'Independently review the destination work.', employee: targetSeed,
    }, 'owner');
    await office.addPositionWithStaff(rootTenant, { operationKey: 'source-position', unitId: 'source', positionId: 'source-staff',
      name: 'Source reviewer', brief: 'Verify the original reconciliation remit.', employee: reassigned });
    await office.addEmployeeToPosition(rootTenant, { operationKey: 'keep-source-staff', positionId: 'source-staff',
      employee: staffSeed('writer', 'Source teammate') });
    await office.addPositionWithStaff(rootTenant, { operationKey: 'destination-position', unitId: 'destination', positionId: 'target-staff',
      name: 'Destination reviewer', brief: 'Verify only the destination records.', employee: staffSeed('target-peer', 'Target teammate') });
    for (const id of ['chief', 'source-lead', 'target-lead', 'staff']) await office.configureInstallation(binding(id));
    const [chief, source, target, staff] = await Promise.all(['chief', 'source-lead', 'target-lead', 'staff'].map(start));
    expect(await staff.guidance()).toMatchObject({ directSupervisorName:'Source lead' });

    const root = await createRoot(chief, 'Existing work', 'source-lead');
    const existing = await createChild(source, 'Still responsible', root.taskId, 'staff');
    const other = await createRoot(chief, 'Independent work', 'target-lead');
    const otherBefore = (await office.readTask(rootTenant, other.taskId)).task;
    const existingBefore = (await office.readTask(rootTenant, existing.taskId)).task;
    const { conversationId } = await source.execute<{ conversationId: string }>({ kind: 'open_dm', employeeId: 'staff' });
    await source.execute({ kind: 'send_message', conversationId, observed: 0, input: {
      operationKey: 'coordinate', content: 'Keep the original verifier for this work.', requestAttention: true,
    } });
    const dm = { entity_type: 'dm', id: conversationId };
    expect(await staff.rpc('open_detail', dm, [])).toMatchObject({ ok: true, result: { ref: dm } });
    expect(await target.rpc('open_detail', dm, [])).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    const roster = await office.readOrganization(rootTenant);
    const position = roster.positions.find(row => row.positionId === 'target-staff')!;
    const confirmLinks = [
      employee('staff'),
      { entity_type: 'org_unit' as const, id: 'source' },
      { entity_type: 'org_unit' as const, id: 'destination' },
    ];
    const srcConfirm = await createRoot(chief, 'Confirm outgoing transfer', 'source-lead');
    const srcSub = await source.execute({
      kind: 'update_task',
      observed: srcConfirm,
      command: { kind: 'submit_work', operationKey: 'src-confirm-sub', result: 'Outgoing lead agrees to transfer staff.', links: confirmLinks },
    });
    const srcAccepted = await accept(chief, srcSub, 'src-confirm-acc');
    const dstConfirm = await createRoot(chief, 'Confirm incoming transfer', 'target-lead');
    const dstSub = await target.execute({
      kind: 'update_task',
      observed: dstConfirm,
      command: { kind: 'submit_work', operationKey: 'dst-confirm-sub', result: 'Incoming lead agrees to receive staff.', links: confirmLinks },
    });
    const dstAccepted = await accept(chief, dstSub, 'dst-confirm-acc');

    const baseChange = { operationKey: 'transfer-original', targetPositionId: position.positionId,
      expectedEmployeeRevision: roster.employees.find(row => row.employeeId === 'staff')!.revision,
      expectedTargetPositionRevision: position.revision };
    const change = {
      ...baseChange,
      evidence: {
        kind: 'bilateral' as const,
        sourceTaskId: srcAccepted.taskId,
        expectedSourceTaskRevision: srcAccepted.revision,
        targetTaskId: dstAccepted.taskId,
        expectedTargetTaskRevision: dstAccepted.revision,
      },
    };
    await expect(office.transferEmployeePosition(rootTenant, 'staff', baseChange, binding('chief')))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(office.transferEmployeePosition(rootTenant, 'staff', change, binding('staff')))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(office.transferEmployeePosition(rootTenant, 'staff', {
      ...baseChange,
      evidence: { kind: 'lca_decision', decisionTaskId: srcAccepted.taskId, expectedDecisionTaskRevision: srcAccepted.revision, reason: 'No bilateral.' },
    }, binding('target-lead'))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(office.transferEmployeePosition('different-company', 'staff', change, binding('chief')))
      .rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(office.transferEmployeePosition(rootTenant, 'staff', { ...change, expectedTargetPositionRevision: position.revision + 1 }))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT' });

    const old = await office.readTrustedGuidance(binding('staff'));
    expect(old.isCurrent()).toBe(true);
    const committing = office.transferEmployeePosition(rootTenant, 'staff', change);
    expect(old.isCurrent()).toBe(false);
    const applied = await committing;
    expect(applied).toMatchObject({ employeeId: 'staff', previousPositionId: 'source-staff', positionId: 'target-staff',
      previousUnitId: 'source', unitId: 'destination', evidenceKind: 'bilateral',
      evidenceTaskIds: [dstAccepted.taskId, srcAccepted.taskId].sort(), revision: change.expectedEmployeeRevision + 1 });
    expect(await office.transferEmployeePosition(rootTenant, 'staff', change)).toEqual(applied);
    await expect(office.transferEmployeePosition(rootTenant, 'staff', { ...change, expectedEmployeeRevision: applied.revision }))
      .rejects.toMatchObject({ code: 'OPERATION_KEY_CONFLICT' });

    const current = await office.readTrustedGuidance(binding('staff'));
    expect(current.source.myRoleRevision).toBeGreaterThan(old.source.myRoleRevision);
    expect(await staff.guidance()).toMatchObject({ myRoleRevision:current.source.myRoleRevision,directSupervisorName:'Target lead' });
    expect((await office.readTask(rootTenant, existing.taskId)).task).toEqual({ ...existingBefore,
      departmentId: 'destination', departmentName: 'Destination' });
    expect((await office.readTask(rootTenant, other.taskId)).task).toEqual(otherBefore);
    expect(await target.rpc('open_detail', dm, [])).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await staff.rpc('open_detail', dm, [])).toMatchObject({ ok: true, result: { ref: dm } });

    await expect(createChild(source, 'No former assignment', root.taskId, 'staff')).rejects.toThrow(/NOT_FOUND/);
    const newChild = await createChild(target, 'New permitted work', other.taskId, 'staff');
    expect((await office.readTask(rootTenant, newChild.taskId)).task).toMatchObject({
      assignee: { employeeId: 'staff' }, reviewer: { employeeId: 'target-lead' },
    });
    const result = await submit(staff, existing, 'finish-original');
    await accept(source, result, 'confirm-original');
    expect((await office.readTask(rootTenant, existing.taskId)).task).toMatchObject({
      status: 'accepted', reviewer: { employeeId: 'source-lead' },
    });
    await staff.release();
    expect(await staff.rpc('snapshot', { details: [] })).toMatchObject({ ok: false, code: 'OFFICE_WORKER_UNAUTHORIZED' });
    const restored = await start('staff');
    expect(await restored.guidance()).toMatchObject({ myRoleRevision:current.source.myRoleRevision,directSupervisorName:'Target lead' });
  } finally {
    try { expect((await runtime.beginClose().completion).resourcesReleased).toBe(true); }
    finally { await office.close(); await rm(directory, { recursive: true, force: true }); }
  }
});
