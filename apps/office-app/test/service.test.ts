import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openOfficeService, type OfficeService, type OfficeWorkerBinding, type OfficeWorkerLaunch,
  type EntityRef, type ProvisionTenantInput } from '../dist/service/index.js';
import { digest, HUMAN, OfficeDb } from '../dist/service/database.js';
import { sendChiefMessage } from '../dist/service/chat.js';
import { provisionTenant } from '../dist/service/organization.js';
import type { OfficeSnapshot } from '../dist/service/projections.js';
import { acknowledgeProjection, bindWorkerInstance, pendingAttentions, prepareWorker, registerWorker } from '../dist/service/workers.js';

const seed: ProvisionTenantInput = {
  operationKey: 'test-company',
  tenant: { tenantId: 'test', name: 'Test company', overview: 'Invoice review' },
  department: { departmentId: 'finance', name: 'Finance', overview: 'Independent reviews' },
  employees: [
    { employeeId: 'chief', agentId: 'agent-c', role: 'chief', name: 'Maya', departmentId: null, profile: 'Accountable for delivery' },
    { employeeId: 'router', agentId: 'agent-r', role: 'department_router', name: 'Alex', departmentId: 'finance', profile: 'Reviews work' },
    { employeeId: 'executor', agentId: 'agent-e', role: 'executor', name: 'David', departmentId: 'finance', profile: 'Checks invoices' },
  ],
};

const chief: OfficeWorkerBinding = {
  tenantId: 'test', employeeId: 'chief', agentId: 'agent-c', installationId: 'office-c', incarnationId: 'first', grantId: 'grant-c',
};

function workerCall<Result = { registrationId: string }>(config: OfficeWorkerLaunch['config'], method: string, args: unknown[] = []) {
  return fetch(config.office.endpoint, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + config.office.credential, 'content-type': 'application/json' },
    body: JSON.stringify({ method, args }),
  }).then(response => response.json() as Promise<{ ok: boolean; result?: Result; code?: string }>);
}

async function registeredWorker(office: OfficeService, binding: OfficeWorkerBinding) {
  await office.configureInstallation(binding);
  const launch = await office.prepareWorker(binding);
  await office.bindWorkerInstance(launch.bindingId, 'runtime-' + binding.employeeId);
  const id = (await workerCall(launch.config, 'register')).result!.registrationId;
  return <T>(method: string, ...args: unknown[]) => workerCall<T>(launch.config, method, [id, ...args]);
}

async function employeeWorker(office: OfficeService, binding: OfficeWorkerBinding) {
  const call = await registeredWorker(office, binding);
  return <T>(operation: unknown) => call<T>('execute', operation);
}

type Observation = { taskId: string; revision: number; reqVersion: number; submissionId: string | null };
type SendReceipt = { messageId: string; seq: number; receiptId?: string };

describe('Office service consumer', () => {
  let root: string;
  let office: OfficeService;
  const options = () => ({ dbPath: join(root, 'office.sqlite'), spaceId: 'space', hostEpoch: 1, launchId: 'launch' });

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'office-c0-'));
    office = await openOfficeService(options());
  });
  afterEach(async () => {
    await office.close();
    await rm(root, { recursive: true, force: true });
  });

  it('provisions a company and preserves Human messages and reliable attention across reopen', async () => {
    const organization = await office.provisionTenant(seed);
    expect(organization.employees).toHaveLength(3);
    expect(await office.provisionTenant({ ...seed, employees: [...seed.employees].reverse() })).toEqual(organization);
    await expect(office.provisionTenant({ ...seed, tenant: { ...seed.tenant, name: 'different' } })).rejects.toMatchObject({
      code: 'OPERATION_KEY_CONFLICT',
    });
    await expect(office.sendChiefMessage('test', { operationKey: 'first', content: 'Review an invoice.' })).rejects.toMatchObject({
      code: 'INSTALLATION_UNAVAILABLE',
    });
    expect((await office.listChiefMessages('test')).items).toHaveLength(0);
    await office.configureInstallation(chief);
    const [first, replay] = await Promise.all([
      office.sendChiefMessage('test', { operationKey: 'first', content: 'Review an invoice.' }),
      office.sendChiefMessage('test', { operationKey: 'first', content: 'Review an invoice.' }),
    ]);
    expect(first && replay).toBeTruthy();
    expect(replay.message.messageId).toBe(first.message.messageId);
    await expect(office.sendChiefMessage('test', { operationKey: 'first', content: 'Change the work.' })).rejects.toMatchObject({
      code: 'OPERATION_KEY_CONFLICT',
    });
    await office.sendChiefMessage('test', { operationKey: 'second', content: 'Use the PDF copy.' });
    const newest = await office.listChiefMessages('test', { limit: 1 });
    expect(newest.items.map(message => message.seq)).toEqual([2]);
    expect(newest.hasMore).toBe(true);
    expect((await office.listChiefMessages('test', { limit: 1, cursor: newest.nextCursor! })).items.map(message => message.seq))
      .toEqual([1]);
    const pending = await office.listPendingAttentions();
    expect(pending).toHaveLength(2);
    expect(pending.every(event => event.agentId === chief.agentId)).toBe(true);
    expect(pending[0]?.requestId).toMatch(/^grant-c:[0-9]+:[0-9a-f-]{36}$/);
    const firstRequest = pending.find(event => event.homeProjectionSeq === 2)!;
    await office.acknowledgeAttention(firstRequest.requestId);
    await office.acknowledgeAttention(firstRequest.requestId);
    expect((await office.listChiefMessages('test')).items[0]?.dispatchState).toBe('host_accepted');
    await office.close();
    office = await openOfficeService({ ...options(), hostEpoch: 2, launchId: 'next' });
    expect((await office.listPendingAttentions()).map(event => event.homeProjectionSeq)).toEqual([3]);
    expect((await office.listChiefMessages('test')).items.map(message => message.seq)).toEqual([1, 2]);
  });

  it('reopens v4 company facts and publishes new metadata in all three MyRole views without an Attention', async () => {
    const original = await office.provisionTenant(seed);
    await office.close();
    const previous = new Database(options().dbPath);
    try {
      previous.exec('ALTER TABLE tenants DROP COLUMN revision; PRAGMA user_version = 4');
    } finally { previous.close(); }
    office = await openOfficeService({ ...options(), hostEpoch: 2, launchId: 'metadata' });
    expect(await office.provisionTenant(seed)).toEqual(original);
    expect(await office.readCompany('test')).toEqual({ ...seed.tenant, revision: 1 });
    const calls = await Promise.all(seed.employees.map(employee => registeredWorker(office, {
      ...chief, employeeId: employee.employeeId, agentId: employee.agentId,
      installationId: 'office-' + employee.employeeId, grantId: 'new-grant-' + employee.employeeId,
    })));
    const getViews = () => Promise.all(calls.map(call => call<OfficeSnapshot>('snapshot', { details: [] })));
    const before = await getViews();
    const input = { operationKey: 'metadata', expectedRevision: 1, name: 'Review group', overview: 'Check the source records.' };
    expect(await calls[0]!('editCompany', 'test', input)).toMatchObject({ ok: false, code: 'INVALID_OPERATION' });
    expect(await getViews()).toEqual(before);
    const receipt = await office.editCompany('test', input);
    expect(receipt).toEqual({ tenantId: 'test', name: input.name, overview: input.overview, revision: 2 });
    expect(await office.editCompany('test', input)).toEqual(receipt);
    expect(await office.editCompany('test', { ...input, operationKey: 'no-change', expectedRevision: 2 })).toEqual(receipt);
    const after = await getViews();
    for (const [i, view] of after.entries()) {
      const old = before[i]!.result!;
      const current = view.result!;
      expect(view.ok).toBe(true);
      expect(current.asOfSeq).toBe(old.asOfSeq + 1);
      expect(current.vstatic.snapshotRevision).toBe(old.vstatic.snapshotRevision + 1);
      expect(current.vstatic.entries).toEqual([{ key: 'my_role', version: current.vstatic.snapshotRevision,
        content: expect.stringContaining('## Company · Review group\n\nCheck the source records.') }]);
    }
    expect(await office.listPendingAttentions()).toEqual([]);
    expect((await office.readOrganization('test')).employees).toEqual(original.employees);
    expect(await office.provisionTenant(seed)).toEqual(original);

    const department = { operationKey: 'dept-text', expectedRevision: 1, text: 'Approved department introduction.',
      target: { entity_type: 'department' as const, id: 'finance' } };
    expect(await calls[0]!('editOwnerOrganizationText', 'test', department)).toMatchObject({ ok: false, code: 'INVALID_OPERATION' });
    await expect(office.editOwnerOrganizationText('test', { ...department, target: { entity_type: 'department', id: 'other' } }))
      .rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await getViews()).toEqual(after);
    expect(await office.editOwnerOrganizationText('test', department)).toEqual({ revision: 2 });
    const afterDepartment = await getViews();
    for (const [i, view] of afterDepartment.entries()) {
      expect(view.result!.vstatic.snapshotRevision).toBe(after[i]!.result!.vstatic.snapshotRevision + Number(i !== 0));
      expect(view.result!.vstatic.entries[0]!.content.includes(department.text)).toBe(i !== 0);
    }
    const profile = { operationKey: 'profile-text', expectedRevision: 1, text: 'Ordinary employee background only.',
      target: { entity_type: 'employee' as const, id: 'executor' } };
    expect(await office.editOwnerOrganizationText('test', profile)).toEqual({ revision: 2 });
    const afterEmployee = await getViews();
    for (const [i, view] of afterEmployee.entries()) {
      expect(view.result!.vstatic.snapshotRevision).toBe(afterDepartment[i]!.result!.vstatic.snapshotRevision + Number(i === 2));
      expect(view.result!.vstatic.entries[0]!.content.includes(profile.text)).toBe(i === 2);
    }
    expect(await office.editOwnerOrganizationText('test', profile)).toEqual({ revision: 2 });
    await expect(office.editOwnerOrganizationText('test', { ...profile, operationKey: department.operationKey }))
      .rejects.toMatchObject({ code: 'OPERATION_KEY_CONFLICT' });
    expect(await getViews()).toEqual(afterEmployee);
    expect(await office.listPendingAttentions()).toEqual([]);
  });

  it('renames only current Office labels and their MyRole dependents, not identity or authority', async () => {
    const org=await office.provisionTenant(seed);
    const callers=await Promise.all(org.employees.map(employee=>registeredWorker(office,{
      ...chief,employeeId:employee.employeeId,agentId:employee.agentId,
      installationId:'office-'+employee.employeeId,grantId:'rename-'+employee.employeeId,
    })));
    const [asChief,asRouter,asExecutor]=['chief','router','executor'].map(id=>callers[org.employees.findIndex(e=>e.employeeId===id)]!);
    const views=async()=>Promise.all([asChief,asRouter,asExecutor].map(async call=>(await call<OfficeSnapshot>('snapshot',{details:[]})).result!));
    const before=await views();
    const update={operationKey:'rename-supervisor',target:{entity_type:'employee' as const,id:'router'},expectedRevision:1,name:'  A new label  '};
    expect(await asChief('renameOrganization','test',update)).toMatchObject({ok:false,code:'INVALID_OPERATION'});
    await expect(office.renameOrganization('test',{...update,name:'invalid\nlabel'})).rejects.toMatchObject({code:'INVALID_INPUT'});
    await expect(office.renameOrganization('test',{...update,target:{...update.target,id:'unknown'}})).rejects.toMatchObject({code:'NOT_FOUND'});
    expect(await views()).toEqual(before);
    expect(await office.renameOrganization('test',update)).toEqual({revision:2});
    const after=await views();
    expect(after.map((view,i)=>view.vstatic.snapshotRevision-before[i]!.vstatic.snapshotRevision)).toEqual([0,1,1]);
    expect(after.map((view,i)=>view.asOfSeq-before[i]!.asOfSeq)).toEqual([1,1,1]);
    expect(after[1]!.vstatic.entries[0]!.content).toContain('A new label · department router');
    expect(after[2]!.vstatic.entries[0]!.content).toContain('Supervisor: A new label');
    const roster=(await office.readOrganization('test')).employees;
    expect(roster).toEqual(org.employees.map(e=>e.employeeId==='router'?{...e,name:'A new label',revision:2}:e));
    await expect(office.renameOrganization('test',{...update,operationKey:'late'})).rejects.toMatchObject({code:'REVISION_CONFLICT'});
    expect(await office.renameOrganization('test',{...update,operationKey:'same',expectedRevision:2})).toEqual({revision:2});
    expect(await views()).toEqual(after);
    const dept={operationKey:'rename-dept',target:{entity_type:'department' as const,id:'finance'},expectedRevision:1,name:'Audit'};
    expect(await office.renameOrganization('test',dept)).toEqual({revision:2});
    const renamed=await views();
    expect(renamed.map((view,i)=>view.vstatic.snapshotRevision-after[i]!.vstatic.snapshotRevision)).toEqual([0,1,1]);
    expect(renamed[1]!.vstatic.entries[0]!.content).toContain('## Department · Audit');
    expect(await office.renameOrganization('test',update)).toEqual({revision:2});
    expect(await office.provisionTenant(seed)).toEqual(org);
    expect(await office.listPendingAttentions()).toEqual([]);
  });

  it('makes a new department and its Router visible together without widening task authority', async () => {
    await office.provisionTenant(seed);
    const asChief=await registeredWorker(office,chief);
    const {asOf:_originalTime,...original}=await office.readOrganization('test');
    const origHome=await asChief<OfficeSnapshot>('snapshot',{details:[]});
    const binding={tenantId:'test',employeeId:'research-supervisor',agentId:'research-agent',
      installationId:'office',incarnationId:'initial-research',grantId:'grant-research'};
    const input={operationKey:'new-department',department:{departmentId:'research',name:'Research',overview:''},
      employee:{employeeId:binding.employeeId,agentId:binding.agentId,role:'department_router' as const,
        departmentId:'research',name:'New supervisor',profile:''},binding};
    expect(await asChief('addDepartment','test',input)).toMatchObject({ok:false,code:'INVALID_OPERATION'});
    const mismatch={...input,binding:{...binding,employeeId:'router'}};
    await expect(office.addDepartment('test',mismatch)).rejects.toMatchObject({code:'INVALID_ORGANIZATION'});
    expect(await office.readAddedDepartment('test',mismatch)).toBeNull();
    const {asOf:_currentTime,...unchanged}=await office.readOrganization('test');
    expect(unchanged).toEqual(original);
    expect(await asChief<OfficeSnapshot>('snapshot',{details:[]})).toEqual(origHome);
    expect(await office.listPendingAttentions()).toEqual([]);
    const result=await office.addDepartment('test',input);
    expect(result).toEqual({departmentId:'research',employeeId:binding.employeeId,agentId:binding.agentId});
    expect(await office.readAddedDepartment('test',input)).toEqual(result);
    expect(await office.addDepartment('test',input)).toEqual(result);
    expect((await asChief<OfficeSnapshot>('snapshot',{details:[]})).result!.asOfSeq).toBe(origHome.result!.asOfSeq+1);
    expect(await office.listPendingAttentions()).toEqual([]);
    const task=await asChief<Observation>('execute',{kind:'create_task',input:{operationKey:'department-root',
      title:'Research review',brief:'Review the approved records.',internalOnly:true,assignee:{entity_type:'employee',id:result.employeeId}}});
    expect(task).toMatchObject({ok:true,result:{taskId:expect.any(String)}});
    expect((await office.listPendingAttentions()).map(row=>row.agentId)).toEqual([binding.agentId]);
    // Register the persisted binding as-is, without reconfiguring the installation.
    const launch=await office.prepareWorker(binding);
    await office.bindWorkerInstance(launch.bindingId,'actual-department-worker');
    const registration=(await workerCall(launch.config,'register')).result!.registrationId;
    const snapshot=()=>workerCall<OfficeSnapshot>(launch.config,'snapshot',[registration,{details:[]}]);
    const beforeTask=await snapshot();
    expect(beforeTask.result?.home.tasks.items.map(row=>row.ref.id)).toEqual([task.result!.taskId]);
    const attempt=await workerCall(launch.config,'execute',[registration,{kind:'create_task',input:{operationKey:'wrong-department-child',
      title:'Forbidden reassignment',brief:'Do not send.',parentTask:{entity_type:'task',id:task.result!.taskId},
      assignee:{entity_type:'employee',id:'executor'}}}]);
    expect(attempt).toMatchObject({ok:false,code:'NOT_FOUND'});
    expect((await office.listTasks('test')).items.map(task=>task.taskId)).toEqual([task.result!.taskId]);
    expect(await snapshot()).toEqual(beforeTask);
  });

  it('commits the first trusted staffing brief with its binding and receipt, independently of preview modes', async () => {
    const original=await office.provisionTenant(seed);
    const staff={operationKey:'trusted-hire',department:{departmentId:'new-team',name:'New team',overview:''},
      employee:{employeeId:'new-staff',agentId:'new-agent',role:'department_router' as const,name:'Specialist',departmentId:'new-team',profile:''},
      binding:{...chief,employeeId:'new-staff',agentId:'new-agent',installationId:'office',incarnationId:'new-office',grantId:'new-grant'},
      positionBrief:'APPROVED-ONLY: check the synthetic records.'};
    const disk=<T>(read:(db:Database)=>T)=>{const db=new Database(options().dbPath);try {return read(db);}finally {db.close();}};
    expect(await office.readPositionBrief('test','agent-c')).toBeNull();
    await office.close();
    disk(db=>db.exec("CREATE TRIGGER lose_original BEFORE INSERT ON operation_receipts WHEN NEW.operation_key='trusted-hire' BEGIN SELECT RAISE(ABORT,'synthetic loss before final receipt'); END"));
    office=await openOfficeService(options());
    await expect(office.addDepartment('test',staff)).rejects.toThrow();
    expect((await office.readOrganization('test')).employees).toEqual(original.employees);
    expect(await office.listPendingAttentions()).toEqual([]);
    await office.close();
    disk(db=>{
      expect(db.pragma('user_version',{simple:true})).toBe(5);
      expect(db.prepare("SELECT 1 FROM pragma_table_info('employees') WHERE name='position_brief'").get()).toBeUndefined();
      expect(db.prepare("SELECT 1 FROM installations WHERE grant_id='new-grant'").get()).toBeUndefined();
      db.exec('DROP TRIGGER lose_original');
    });
    office=await openOfficeService(options());
    const success=await office.addDepartment('test',staff);
    expect(await office.readAddedDepartment('test',staff)).toEqual(success);
    expect(await office.readPositionBrief('test','new-agent')).toBe(staff.positionBrief);
    await expect(office.readPositionBrief('wrong-company','new-agent')).rejects.toMatchObject({code:'NOT_FOUND'});
    await expect(office.readAddedDepartment('test',{...staff,positionBrief:'Different approved brief'})).rejects.toMatchObject({code:'OPERATION_KEY_CONFLICT'});
    const worker=await registeredWorker(office,staff.binding);
    expect(await worker('readPositionBrief','test','new-agent')).toMatchObject({ok:false,code:'INVALID_OPERATION'});
    expect(JSON.stringify(await worker('snapshot',{details:[]}))).not.toContain(staff.positionBrief);
    expect(JSON.stringify(await office.readOrganization('test'))).not.toContain(staff.positionBrief);
    await office.close();
    expect(disk(db=>db.pragma('user_version',{simple:true}))).toBe(10);
    office=await openOfficeService({...options(),calendarEnabled:true,knowledgeEnabled:true,channelsEnabled:true});
    expect(await office.addDepartment('test',staff)).toEqual(success);
    expect(await office.readPositionBrief('test','new-agent')).toBe(staff.positionBrief);
    await office.close();
    await expect(openOfficeService(options())).rejects.toMatchObject({code:'OFFICE_SCHEMA_VERSION'});
    office=await openOfficeService({...options(),calendarEnabled:true,knowledgeEnabled:true,channelsEnabled:true});
    expect(await office.readPositionBrief('test','new-agent')).toBe(staff.positionBrief);
    expect(disk(db=>db.pragma('foreign_key_check'))).toEqual([]);
  });

  it('deduplicates parallel employee sends across read frontiers while checking sender and conversation', async () => {
    await office.provisionTenant(seed);
    const router = { ...chief, employeeId: 'router', agentId: 'agent-r', installationId: 'office-r', grantId: 'grant-r' };
    const asChief = await employeeWorker(office, chief);
    const asRouter = await employeeWorker(office, router);
    const open = { kind: 'open_dm' };
    const shared = (await asChief<{ conversationId: string }>({ ...open, employeeId: 'router' })).result!.conversationId;
    const another = (await asChief<{ conversationId: string }>({ ...open, employeeId: 'executor' })).result!.conversationId;
    const privateDm = (await asRouter<{ conversationId: string }>({ ...open, employeeId: 'executor' })).result!.conversationId;
    const send = { kind: 'send_message', conversationId: shared, observed: 0,
      input: { operationKey: 'one-send', content: 'Please review these results.', requestAttention: true } };

    const [first, duplicate] = await Promise.all([asChief<SendReceipt>(send), asChief<SendReceipt>(send)]);
    expect(first).toMatchObject({ ok: true, result: { messageId: expect.any(String), seq: 1 } });
    expect(duplicate.result).toEqual(first.result);
    const [stale, current, changed] = await Promise.all([
      asChief<SendReceipt>(send),
      asChief<SendReceipt>({ ...send, observed: 1 }),
      asChief({ ...send, observed: 1, input: { ...send.input, content: 'Different work.' } }),
    ]);
    expect(stale.result).toEqual(first.result);
    expect(current.result).toEqual(first.result);
    expect(changed).toMatchObject({ ok: false, code: 'OPERATION_KEY_CONFLICT' });
    expect(await asChief({ ...send, input: { ...send.input, requestAttention: false } }))
      .toMatchObject({ ok: false, code: 'OPERATION_KEY_CONFLICT' });
    expect(await asChief({ ...send, conversationId: another })).toMatchObject({ ok: false, code: 'OPERATION_KEY_CONFLICT' });
    expect(await asChief({ ...send, conversationId: privateDm })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect((await office.readAuditMessages('test', shared)).items.map(message => message.messageId)).toEqual([first.result!.messageId]);
    expect((await office.readAuditMessages('test', another)).items).toEqual([]);
    expect((await office.readAuditMessages('test', privateDm)).items).toEqual([]);
    const fromRouter = await asRouter<SendReceipt>({ ...send, observed: 1, input: { ...send.input, requestAttention: false } });
    expect(fromRouter).toMatchObject({ ok: true, result: { messageId: expect.any(String), seq: 2 } });
    expect(fromRouter.result?.messageId).not.toBe(first.result?.messageId);
    await office.revokeInstallation(chief);
    expect(await asChief(send)).toMatchObject({ ok: false, code: 'OFFICE_WORKER_UNAUTHORIZED' });
  });

  it('keeps a private intake and Profile edits within the current employee authority', async () => {
    const org = await office.provisionTenant(seed);
    const employee = org.employees.find(row => row.role === 'executor')!;
    const executor = { ...chief, employeeId: employee.employeeId, agentId: employee.agentId, installationId: 'office-e', grantId: 'grant-e' };
    const asChief = await registeredWorker(office, chief);
    const asExecutor = await registeredWorker(office, executor);
    const privateText = 'Synthetic Owner intake for Chief alone.';
    const { message } = await office.sendChiefMessage('test', { operationKey: 'private-intake', content: privateText });
    const target = { entity_type: 'message', id: message.messageId };
    const navigation = await asChief('open_detail', target, []);
    expect(navigation.ok).toBe(true);
    expect(JSON.stringify((await asChief('snapshot', { details: [navigation.result] })).result)).toContain(privateText);

    const operationKey = 'write-profile';
    const probe = { details: [], search: { generation: 'operation', visible: 10, input: { operationKey } } };
    const before = await asExecutor('snapshot', probe);
    expect(before).toMatchObject({ ok: true, result: { search: { receipt: { state: 'not_recorded' } } } });
    const attention = await office.listPendingAttentions();
    const denied = await asExecutor('open_detail', target, []);
    expect(denied).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(denied).toEqual(await asExecutor('open_detail', { ...target, id: 'absent-synthetic-message' }, []));
    expect(JSON.stringify(denied)).not.toContain(privateText);
    expect(JSON.stringify(before)).not.toContain(privateText);

    const edit = { kind: 'edit_organization', target: { entity_type: 'employee', id: employee.employeeId }, revision: employee.revision,
      input: { operationKey, oldText: employee.profile, newText: 'New ordinary Profile, not trusted instructions.' } };
    expect(await asExecutor('execute', edit)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(await asExecutor('snapshot', probe)).toEqual(before);
    expect((await office.readOrganization('test')).employees).toEqual(org.employees);
    expect(await office.listPendingAttentions()).toEqual(attention);
    expect(await asChief('execute', edit)).toMatchObject({ ok: true, result: { revision: employee.revision + 1 } });
    expect((await office.readOrganization('test')).employees.find(row => row.employeeId === employee.employeeId))
      .toMatchObject({ role: employee.role, profile: edit.input.newText, revision: employee.revision + 1 });
  });

  it.each(['pending', 'unknown'] as const)('keeps a %s delivery with the Chief and only escalates unknown receipts to the Owner', async status => {
    await office.provisionTenant(seed);
    const router = { ...chief, employeeId: 'router', agentId: 'agent-r', installationId: 'office-r', grantId: 'grant-r' };
    let asChief = await registeredWorker(office, chief);
    let asRouter = await registeredWorker(office, router);
    const acceptRoot = async (key: string) => {
      const { message } = await office.sendChiefMessage('test', { operationKey: key + '-request', content: 'Review ' + key });
      const task = (await asChief<Observation>('execute', { kind: 'create_task', input: {
        operationKey: key + '-root', title: key, brief: 'Compare the approved records.',
        assignee: { entity_type: 'employee', id: 'router' }, originMessage: { entity_type: 'message', id: message.messageId },
      } })).result!;
      const submitted = (await asRouter<Observation>('execute', { kind: 'update_task', observed: task,
        command: { kind: 'submit_work', operationKey: key + '-submit', result: 'The records agree.' } })).result!;
      const accepted = (await asChief<Observation>('execute', { kind: 'update_task', observed: submitted,
        command: { kind: 'review_work', operationKey: key + '-accept', decision: 'accept' } })).result!;
      return { message, accepted, ref: { entity_type: 'task' as const, id: task.taskId } };
    };
    const snapshot = async (call: typeof asChief, ref: EntityRef) => {
      const view = await call<OfficeSnapshot>('snapshot', { details: [{ ref }],
        search: { generation: 'deliveries', visible: 10, input: { scope: 'actionable', entityTypes: ['task'] } } });
      expect(view.ok).toBe(true);
      return view.result!;
    };

    const normal = await acceptRoot('Normal delivery');
    const ready = await snapshot(asChief, normal.ref);
    expect(ready.home.tasks.signals).toContain('Deliver: 1');
    expect(ready.details).toMatchObject([{ kind: 'task', canDeliver: true }]);
    expect(await asChief<SendReceipt>('execute', { kind: 'send_message', conversationId: normal.message.conversationId,
      observed: normal.message.seq, input: { operationKey: 'formal-result', content: 'The records agree.',
        requestAttention: false, deliveryFor: normal.ref } }))
      .toMatchObject({ ok: true, result: { receiptId: expect.any(String) } });
    const delivered = await snapshot(asChief, normal.ref);
    expect(delivered.home.tasks.signals ?? '').not.toMatch(/(?:Deliver|Check delivery):/);
    expect(delivered.home.tasks.items).not.toContainEqual(expect.objectContaining({ ref: normal.ref }));
    expect(delivered.search?.items).not.toContainEqual(expect.objectContaining({ ref: normal.ref }));

    const unresolved = await acceptRoot('Unresolved delivery');
    for (const worker of [chief, router]) {
      await office.onAppInstanceReleased({ reason: 'close_released', hostEpoch: 1, agentId: worker.agentId,
        installationId: worker.installationId, incarnationId: worker.incarnationId,
        runtimeInstanceId: 'runtime-' + worker.employeeId, releasedAtMs: Date.now() });
    }
    await office.close();
    const storage = new OfficeDb(options().dbPath);
    try {
      storage.write(() => storage.run(`INSERT INTO human_deliveries
        (tenant_id, root_task_id, terminal_revision, human_target, receipt_id, operation_key, status, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, 'test', unresolved.ref.id, unresolved.accepted.revision, HUMAN,
      'fixture-unresolved-receipt', 'fixture-unresolved-delivery', status, storage.now()));
    } finally { storage.close(); }
    office = await openOfficeService({ ...options(), hostEpoch: 2, launchId: 'delivery-check' });
    asChief = await registeredWorker(office, chief);
    asRouter = await registeredWorker(office, router);
    const waiting = await snapshot(asChief, unresolved.ref);
    expect(waiting.home.tasks.signals).toContain('Check delivery: 1');
    expect(waiting.home.tasks.signals).not.toContain('Deliver:');
    for (const items of [waiting.home.tasks.items, waiting.search?.items]) {
      const item = items?.find(row => row.ref.id === unresolved.ref.id);
      expect(item?.summary).toContain('do not resend');
      expect(item?.summary).not.toContain('follow the Original Owner message link');
    }
    expect(waiting.details).toMatchObject([{ kind: 'task', canDeliver: false, view: { task: {
      deliveryStage: 'delivery_' + status, deliveryReceipt: { status, deliveryMessageId: null },
    } } }]);
    const teammate = await snapshot(asRouter, unresolved.ref);
    expect(teammate.home.tasks.signals ?? '').not.toMatch(/(?:Deliver|Check delivery):/);
    expect(teammate.home.tasks.items).not.toContainEqual(expect.objectContaining({ ref: unresolved.ref }));
    expect(teammate.search?.items).not.toContainEqual(expect.objectContaining({ ref: unresolved.ref }));
    expect(teammate.details).toMatchObject([{ kind: 'task', canDeliver: false }]);

    // Neither the Owner's 24-row preview nor the employee's last 100 records bound current duties.
    const newerRoots: string[] = [];
    for (let i = 0; i < 100; i++) {
      const created = await asChief<Observation>('execute', { kind: 'create_task', input: {
        operationKey: 'newer-' + i, title: 'Newer ' + i, brief: 'Check supporting records.',
        assignee: { entity_type: 'employee', id: 'router' }, internalOnly: true,
      } });
      expect(created.ok).toBe(true);
      newerRoots.push(created.result!.taskId);
    }
    await office.configureInstallation({ ...chief, employeeId: 'executor', agentId: 'agent-e',
      installationId: 'office-e', grantId: 'grant-e' });
    expect(await asRouter('execute', { kind: 'create_task', input: { operationKey: 'pagination-child',
      title: 'Not a root', brief: 'Check one record.', parentTask: { entity_type: 'task', id: newerRoots[0] },
      assignee: { entity_type: 'employee', id: 'executor' },
    } })).toMatchObject({ ok: true });

    const query = { rootOnly: true, limit: 100 };
    const first = await office.listTasks('test', query);
    const firstIds = first.items.map(task => task.taskId);
    expect(firstIds).toHaveLength(100);
    expect(new Set(firstIds)).toEqual(new Set(newerRoots));
    expect(first).toMatchObject({ hasMore: true, nextCursor: expect.any(String) });
    const cursor = first.nextCursor!;
    const second = await office.listTasks('test', { ...query, cursor });
    const secondIds = second.items.map(task => task.taskId);
    expect(secondIds.sort()).toEqual([normal.ref.id, unresolved.ref.id].sort());
    expect(second).toMatchObject({ hasMore: false, nextCursor: null });
    expect(new Set([...firstIds, ...secondIds]).size).toBe(102);
    for (const filter of [{ status: 'accepted' as const }, { rootOnly: false }]) {
      await expect(office.listTasks('test', { ...query, ...filter, cursor })).rejects.toMatchObject({ code: 'INVALID_CURSOR' });
    }
    await office.provisionTenant({ ...seed, tenant: { ...seed.tenant, tenantId: 'other' },
      employees: seed.employees.map(employee => ({ ...employee, agentId: 'other-' + employee.agentId })) });
    await expect(office.listTasks('other', { ...query, cursor })).rejects.toMatchObject({ code: 'INVALID_CURSOR' });

    const work = await office.getEmployeeWork('test', chief.employeeId);
    expect(work.tasks.asReviewer).toHaveLength(100);
    expect(work.tasks.asReviewer.map(item => item.taskId)).not.toContain(unresolved.ref.id);
    expect(work.associatedTasks).toHaveLength(101);
    expect(work.associatedTasks.filter(item => item.relation === 'chief_delivery').map(item => item.taskId))
      .toEqual([unresolved.ref.id]);
    expect(work.associatedTasks.map(item => item.taskId)).not.toContain(normal.ref.id);
    const { activeTasks, needsYou } = await office.overviewTasks('test');
    expect(activeTasks).toHaveLength(24);
    expect(activeTasks.map(task => task.taskId)).not.toContain(unresolved.ref.id);
    expect(needsYou.filter(item => item.kind === 'delivery_unknown').map(item => item.relatedTaskId))
      .toEqual(status === 'unknown' ? [unresolved.ref.id] : []);
  });

  it('recovers old send receipts using the stored message, attention and delivery after reopening the database', async () => {
    await office.provisionTenant(seed);
    const router = { ...chief, employeeId: 'router', agentId: 'agent-r', installationId: 'office-r', grantId: 'grant-r' };
    const asChief = await employeeWorker(office, chief);
    const asRouter = await employeeWorker(office, router);
    const { message: original } = await office.sendChiefMessage('test', { operationKey: 'request', content: 'Send me the result.' });
    const task = (await asChief<Observation>({ kind: 'create_task', input: {
      operationKey: 'root-for-legacy', title: 'Review', brief: 'Compare the records.',
      assignee: { entity_type: 'employee', id: 'router' }, originMessage: { entity_type: 'message', id: original.messageId },
    } })).result!;
    const submitted = (await asRouter<Observation>({ kind: 'update_task', observed: task,
      command: { kind: 'submit_work', operationKey: 'legacy-submit-root', result: 'The records agree.' } })).result!;
    const accepted = (await asChief<Observation>({ kind: 'update_task', observed: submitted,
      command: { kind: 'review_work', operationKey: 'legacy-accept-root', decision: 'accept' } })).result!;
    const taskRef = { entity_type: 'task', id: task.taskId };
    const formal = { kind: 'send_message', conversationId: original.conversationId, observed: 0,
      input: { operationKey: 'legacy-delivery', content: '## Result\n\nThe records agree.', requestAttention: false, deliveryFor: taskRef } };
    const formalReceipt = (await asChief<SendReceipt>(formal)).result!;
    expect(formalReceipt).toMatchObject({ seq: 2, receiptId: expect.any(String) });

    const teamDm = (await asChief<{ conversationId: string }>({ kind: 'open_dm', employeeId: 'router' })).result!.conversationId;
    const ordinary = { kind: 'send_message', conversationId: teamDm, observed: 0, input: {
      operationKey: 'legacy-note', content: 'I sent the result to the Owner.', requestAttention: true,
      links: [taskRef], mentions: [{ entity_type: 'employee', id: 'router' }],
    } };
    const ordinaryReceipt = (await asChief<SendReceipt>(ordinary)).result!;
    expect(ordinaryReceipt).toMatchObject({ seq: 1, messageId: expect.any(String) });
    await office.onAppInstanceReleased({ reason: 'close_released', hostEpoch: 1, agentId: chief.agentId,
      installationId: chief.installationId, incarnationId: chief.incarnationId,
      runtimeInstanceId: 'runtime-chief', releasedAtMs: Date.now() });
    await office.close();

    const storage = new OfficeDb(options().dbPath);
    try {
      storage.write(() => {
        // Recreate the pre-fix hashes in the same database format. The messages and receipts came from real writes.
        for (const send of [formal, ordinary]) {
          const intent = { kind: send.kind, conversationId: send.conversationId, observed: send.observed,
            links: 'links' in send.input ? send.input.links : [], mentions: 'mentions' in send.input ? send.input.mentions : [],
            ...send.input, terminalRevision: send === formal ? accepted.revision : undefined };
          const json = JSON.stringify(intent, (_key, value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ?
            Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)) : value);
          expect(storage.run('UPDATE operation_receipts SET fingerprint = ? WHERE tenant_id = ? AND principal = ? AND operation_key = ?',
            digest(json), 'test', 'employee:chief', send.input.operationKey).changes).toBe(1);
        }
      });
    } finally {
      storage.close();
    }
    office = await openOfficeService({ ...options(), hostEpoch: 2, launchId: 'next' });
    const recoveredChief = await employeeWorker(office, chief);
    expect(await recoveredChief({ ...ordinary, observed: 1, input: { ...ordinary.input, requestAttention: false } }))
      .toMatchObject({ ok: false, code: 'OPERATION_KEY_CONFLICT' });
    expect(await recoveredChief({ ...formal, observed: 2, input: { ...formal.input, content: 'Other content.' } }))
      .toMatchObject({ ok: false, code: 'OPERATION_KEY_CONFLICT' });
    const [recovered, race] = await Promise.all([
      recoveredChief<SendReceipt>({ ...formal, observed: 2 }),
      recoveredChief<SendReceipt>({ ...formal, observed: 1 }),
    ]);
    expect(recovered.result).toEqual(formalReceipt);
    expect(race.result).toEqual(formalReceipt);
    expect((await recoveredChief<SendReceipt>({ ...ordinary, observed: 1 })).result).toEqual(ordinaryReceipt);
    expect(await recoveredChief({ ...ordinary, observed: 1, input: { ...ordinary.input, links: [] } }))
      .toMatchObject({ ok: false, code: 'OPERATION_KEY_CONFLICT' });
    expect((await office.listChiefMessages('test')).items.map(message => message.messageId)).toEqual([original.messageId, formalReceipt.messageId]);
    expect((await office.readAuditMessages('test', teamDm)).items.map(message => message.messageId)).toEqual([ordinaryReceipt.messageId]);
    expect((await office.readTask('test', task.taskId)).task.deliveryReceipt?.receiptId).toBe(formalReceipt.receiptId);
  });

  it('requires trusted instance mapping and a projection covering the pending event before hot attention', async () => {
    await office.provisionTenant(seed);
    await office.configureInstallation(chief);
    const launch = await office.prepareWorker(chief);
    expect((await workerCall(launch.config, 'register')).code).toBe('WORKER_BINDING_PENDING');
    expect((await workerCall(launch.config, 'configureInstallation')).code).toBe('INVALID_OPERATION');
    await office.bindWorkerInstance(launch.bindingId, 'actual-instance');
    const registration = (await workerCall(launch.config, 'register')).result!.registrationId;
    await office.sendChiefMessage('test', { operationKey: 'hot', content: 'Review the new item.' });
    const acknowledge = (attemptNo: number, asOfSeq: number, healthy: boolean) =>
      workerCall(launch.config, 'projection', [registration, { attemptNo, asOfSeq, healthy, sourceEpoch: attemptNo }]);
    expect((await acknowledge(1, 1, true)).ok).toBe(true);
    expect(await office.listPendingAttentions()).toEqual([]);
    expect((await acknowledge(2, 2, true)).ok).toBe(true);
    const [pending] = await office.listPendingAttentions();
    expect(pending?.homeProjectionSeq).toBe(2);
    const publication = { bindingId: launch.bindingId, runtimeInstanceId: 'actual-instance', requestIds: [pending!.requestId, 'unknown'] };
    expect((await office.readPublishedAttention(publication))?.requestIds).toEqual([]);
    await office.acknowledgeAttention(pending!.requestId);
    expect(await office.readPublishedAttention(publication)).toEqual({
      registrationId: registration, requestIds: [pending!.requestId], homeProjectionSeq: 2, sourceEpoch: 2,
    });
    expect((await acknowledge(3, 2, false)).ok).toBe(true);
    expect((await acknowledge(2, 2, true)).ok).toBe(true);
    expect(await office.readPublishedAttention(publication)).toBeNull();
    await office.sendChiefMessage('test', { operationKey: 'later', content: 'Check one more item.' });
    expect(await office.listPendingAttentions()).toEqual([]);
    const release = { reason: 'close_released', hostEpoch: 1, agentId: chief.agentId, installationId: chief.installationId,
      incarnationId: chief.incarnationId, releasedAtMs: Date.now() } as const;
    await expect(office.onAppInstanceReleased({ ...release, runtimeInstanceId: 'mismatch' })).rejects.toMatchObject({
      code: 'WORKER_BINDING_UNVERIFIED',
    });
    await office.onAppInstanceReleased({ ...release, runtimeInstanceId: 'actual-instance' });
    expect(await office.listPendingAttentions()).toHaveLength(1);
    expect((await workerCall(launch.config, 'renew', [registration])).code).toBe('OFFICE_WORKER_UNAUTHORIZED');
    const next = await office.prepareWorker(chief);
    await office.bindWorkerInstance(next.bindingId, 'new-instance');
    await office.onAppInstanceReleased({ ...release, runtimeInstanceId: 'actual-instance' });
    expect(await office.listPendingAttentions()).toEqual([]);
  });

  it('projects only the current primary brief and eligible direct task evidence through the trusted handoff entry', async () => {
    await office.provisionTenant(seed);
    const router = { ...chief, employeeId: 'router', agentId: 'agent-r', installationId: 'office-r', grantId: 'grant-r' };
    const executor = { ...chief, employeeId: 'executor', agentId: 'agent-e', installationId: 'office-e', grantId: 'grant-e' };
    const asChief = await employeeWorker(office, chief);
    const asRouter = await employeeWorker(office, router);
    const worker = await registeredWorker(office, executor);
    const asExecutor = <T>(operation: unknown) => worker<T>('execute', operation);
    const taskRef = (task: Observation): EntityRef => ({ entity_type: 'task', id: task.taskId });
    const source = ({ taskId, revision, reqVersion }: Observation, brief: string) => ({ taskId, revision, reqVersion, brief });
    async function execute<T = Observation>(actor: typeof asChief, operation: unknown): Promise<T> {
      const receipt = await actor<T>(operation);
      expect(receipt).toMatchObject({ ok: true });
      return receipt.result!;
    }
    const newRoot = (name: string, brief: string, ownerMessageId?: string) => execute(asChief, { kind: 'create_task', input: {
      operationKey: name, title: 'Excluded title: ' + name, brief, assignee: { entity_type: 'employee', id: 'router' },
      ...(ownerMessageId ? { originMessage: { entity_type: 'message', id: ownerMessageId } } : { internalOnly: true }),
    } });
    const newChild = (name: string, brief: string, parent: Observation) => execute(asRouter, { kind: 'create_task', input: {
      operationKey: name, title: 'Excluded title: ' + name, brief,
      assignee: { entity_type: 'employee', id: 'executor' }, parentTask: taskRef(parent),
    } });
    const change = (actor: typeof asChief, observed: Observation, operationKey: string, brief: string, links: EntityRef[]) =>
      execute(actor, { kind: 'update_task', observed,
        command: { kind: 'update_requirements', operationKey, brief, links, reason: 'Not part of the candidate source.' } });
    const hold = (observed: Observation) => execute(asChief, { kind: 'update_task', observed,
      command: { kind: 'set_hold', operationKey: 'hold-' + observed.taskId, held: true } });
    const cancel = (observed: Observation) => execute(asChief, { kind: 'cancel_task', observed,
      input: { operationKey: 'cancel-' + observed.taskId, reason: 'Excluded cancellation reason.', externalEffects: 'unknown' } });

    const { message } = await office.sendChiefMessage('test', { operationKey: 'private-intake', content: 'Private Owner DM sentinel.' });
    const parent = await newRoot('approved parent', 'Parent brief, not explicitly referenced.', message.messageId);
    let primary = await newChild('primary', 'Obsolete primary brief.', parent);
    const historicalOnly = await newRoot('old ref', 'Prior-only evidence sentinel.');
    primary = await change(asRouter, primary, 'old-links', 'Old requirements sentinel.', [taskRef(historicalOnly)]);
    const nested = await newRoot('nested ref', 'Transitive evidence sentinel.');
    const initialEvidence = await newRoot('approved evidence', 'Obsolete linked brief.');
    const approved = 'Approved evidence: PO02 / GR02, both 40 units.';
    const revisedEvidence = await change(asChief, initialEvidence, 'approve-facts', approved, [taskRef(nested)]);
    const submission = await execute(asRouter, { kind: 'update_task', observed: revisedEvidence,
      command: { kind: 'submit_work', operationKey: 'evidence-submission', result: 'Excluded linked submission.' } });
    const evidence = await execute(asChief, { kind: 'update_task', observed: submission,
      command: { kind: 'review_work', operationKey: 'evidence-acceptance', decision: 'accept', feedback: 'Excluded review.' } });
    const held = await newRoot('held link', 'Held evidence sentinel.');
    const cancelled = await newRoot('cancelled link', 'Cancelled evidence sentinel.');
    const otherParent = await newRoot('other parent', 'Unreferenced parent brief.');
    const otherChild = await newChild('other child', 'Independent evidence.', otherParent);
    const { conversationId } = await execute<{ conversationId: string }>(asRouter, { kind: 'open_dm', employeeId: 'executor' });
    const { messageId } = await execute<SendReceipt>(asRouter, { kind: 'send_message', conversationId, observed: 0,
      input: { operationKey: 'direct-dm', content: 'Excluded even though both parties can read it.', requestAttention: false } });
    const current = 'Current requirement: reconcile the two approved records.';
    primary = await change(asRouter, primary, 'current-links', current, [taskRef(primary), taskRef(evidence), taskRef(evidence),
      taskRef(held), taskRef(cancelled), taskRef(otherChild), { entity_type: 'dm', id: conversationId }, { entity_type: 'message', id: messageId }]);
    primary = await execute(asExecutor, { kind: 'update_task', observed: primary,
      command: { kind: 'submit_work', operationKey: 'primary-submission', result: 'Excluded primary submission.', links: [taskRef(nested)] } });
    await hold(held);
    await cancel(cancelled);

    const expected = { ...source(primary, current), evidence: [source(evidence, approved), source(otherChild, 'Independent evidence.')] };
    expect((await office.readModelHandoffSource(executor, primary.taskId)).source).toEqual(expected);
    expect((await office.readModelHandoffSource(router, primary.taskId)).source).toEqual(expected);
    await expect(office.readModelHandoffSource(chief, primary.taskId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(office.readModelHandoffSource(router, evidence.taskId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const unavailable of [held, cancelled]) {
      await expect(office.readModelHandoffSource(router, unavailable.taskId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(await worker('readModelHandoffSource', executor, primary.taskId)).toMatchObject({ ok: false, code: 'INVALID_OPERATION' });

    const parentHeld = await hold(otherParent);
    const oneSource = { ...expected, evidence: [source(evidence, approved)] };
    expect((await office.readModelHandoffSource(executor, primary.taskId)).source).toEqual(oneSource);
    await expect(office.readModelHandoffSource(executor, otherChild.taskId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const parentReleased = await execute(asChief, { kind: 'update_task', observed: parentHeld,
      command: { kind: 'set_hold', operationKey: 'release-other-parent', held: false } });
    expect((await office.readModelHandoffSource(executor, primary.taskId)).source).toEqual(expected);
    await cancel(parentReleased);
    expect((await office.readModelHandoffSource(executor, primary.taskId)).source).toEqual(oneSource);
    await expect(office.readModelHandoffSource(executor, otherChild.taskId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('keeps a handoff source through polling but invalidates it on task edits, grant changes and close', async () => {
    await office.provisionTenant(seed);
    const poll = await registeredWorker(office, chief);
    const asChief = <T>(operation: unknown) => poll<T>('execute', operation);
    const router = { ...chief, employeeId: 'router', agentId: 'agent-r', installationId: 'office-r', grantId: 'grant-r' };
    await office.configureInstallation(router);
    const task = await asChief<Observation>({ kind: 'create_task', input: { operationKey: 'handoff-root', title: 'One task',
      assignee: { entity_type: 'employee', id: router.employeeId }, brief: 'Current source.', internalOnly: true } });
    expect(task).toMatchObject({ ok: true });
    const taskId = task.result!.taskId;
    for (const key of ['tenantId', 'employeeId', 'agentId', 'installationId', 'incarnationId', 'grantId'] as const) {
      const code = key === 'tenantId' || key === 'employeeId' ? 'NOT_FOUND' : 'INSTALLATION_UNAVAILABLE';
      await expect(office.readModelHandoffSource({ ...router, [key]: 'wrong-' + key }, taskId)).rejects.toMatchObject({ code });
    }
    const wrongSpace = await openOfficeService({ ...options(), spaceId: 'another-space' });
    try {
      await expect(wrongSpace.readModelHandoffSource(router, taskId)).rejects.toMatchObject({ code: 'INSTALLATION_UNAVAILABLE' });
    } finally { await wrongSpace.close(); }
    const pending = office.readModelHandoffSource(router, taskId);
    const laterReads = Promise.all([office.readCompany('test'), office.readOrganization('test'), office.listPendingAttentions()]);
    const duringPolling = await pending;
    await laterReads;
    expect(duringPolling.isCurrent()).toBe(true);
    expect(await poll('renew')).toMatchObject({ ok: true });
    expect(await poll('snapshot', { details: [] })).toMatchObject({ ok: true });
    expect(await poll('projection', { attemptNo: 1, asOfSeq: 0, healthy: true })).toMatchObject({ ok: true });
    expect(duringPolling.isCurrent()).toBe(true);
    expect(await asChief({ kind: 'update_task', observed: task.result!,
      command: { kind: 'update_requirements', operationKey: 'edit', brief: 'Changed source.', reason: 'Corrected amount.' } }))
      .toMatchObject({ ok: true });
    expect(duringPolling.isCurrent()).toBe(false);
    const observed = await office.readModelHandoffSource(router, taskId);
    expect(observed.isCurrent()).toBe(true);
    const revocation = office.revokeInstallation(router);
    expect(observed.isCurrent()).toBe(false);
    await revocation;
    await expect(office.readModelHandoffSource(router, taskId)).rejects.toMatchObject({ code: 'INSTALLATION_UNAVAILABLE' });
    const restored = { ...router, grantId: 'new-router-grant' };
    await office.restoreInstallation(restored, router.grantId);
    await expect(office.readModelHandoffSource(router, taskId)).rejects.toMatchObject({ code: 'INSTALLATION_UNAVAILABLE' });
    const latest = await office.readModelHandoffSource(restored, taskId);
    expect(latest.isCurrent()).toBe(true);
    const closing = office.close();
    expect(latest.isCurrent()).toBe(false);
    await closing;
  });

  it('preserves independent cleanup and formal delivery through a revoked worker and a verified substitute', async () => {
    await office.provisionTenant(seed);
    const router = { ...chief, employeeId: 'router', agentId: 'agent-r', installationId: 'office-r', grantId: 'grant-r' };
    const executor = { ...chief, employeeId: 'executor', agentId: 'agent-e', installationId: 'office-e', grantId: 'grant-e' };
    const asChief = await employeeWorker(office, chief);
    const asRouter = await employeeWorker(office, router);
    const asExecutor = await employeeWorker(office, executor);
    const { message } = await office.sendChiefMessage('test', { operationKey: 'goal', content: 'Review the invoices.' });
    const rootTask = (await asChief<Observation>({ kind: 'create_task', input: {
      operationKey: 'root', title: 'Invoice review', brief: 'Review the records carefully.',
      assignee: { entity_type: 'employee', id: 'router' }, originMessage: { entity_type: 'message', id: message.messageId },
    } })).result!;
    const child = (await asRouter<Observation>({ kind: 'create_task', input: {
      operationKey: 'child', title: 'Find differences', brief: 'Compare the invoices.',
      assignee: { entity_type: 'employee', id: 'executor' }, parentTask: { entity_type: 'task', id: rootTask.taskId },
    } })).result!;
    const rootCancelled = (await asChief<Observation>({ kind: 'cancel_task', observed: rootTask,
      input: { operationKey: 'cancel-root', reason: 'Owner withdrew the request.', externalEffects: 'unknown' },
    })).result!;
    expect(await asExecutor({ kind: 'update_task', observed: child,
      command: { kind: 'submit_work', result: 'A result after withdrawal.', operationKey: 'stopped-work' } }))
      .toMatchObject({ ok: false, code: 'TASK_ACTION_UNAVAILABLE' });

    const rootReport = (await asRouter<Observation>({ kind: 'cancel_task', observed: rootCancelled,
      input: { operationKey: 'root-report', reason: 'Office review stopped before external work.', externalEffects: 'none' },
    })).result!;
    expect(await asChief({ kind: 'cancel_task', observed: rootReport,
      input: { operationKey: 'unverified-root', reason: 'Confirm stop.', externalEffects: 'none' } }))
      .toMatchObject({ ok: false, code: 'CLEANUP_EVIDENCE_REQUIRED' });
    const verifiedRoot = await office.recordHumanVerification('test', rootTask.taskId, {
      expectedTaskRevision: rootReport.revision, operationKey: 'verify-root', externalEffects: 'none',
      conclusion: 'I checked the fixture ledger and reviewed the department stop report.',
    });
    expect(await asChief({ kind: 'cancel_task', observed: { ...rootReport, revision: verifiedRoot.task.revision },
      input: { operationKey: 'confirm-root', reason: 'Confirmed against the verified fixture ledger.', externalEffects: 'none' } }))
      .toMatchObject({ ok: true });
    expect((await office.readTask('test', rootTask.taskId)).cancellationRecord).toMatchObject({
      ownCleanupConfirmed: true, waitingOnChildren: true,
    });
    const formal = { kind: 'send_message', conversationId: message.conversationId, observed: message.seq, input: {
      content: 'The withdrawn request is closed.', requestAttention: false, deliveryFor: { entity_type: 'task', id: rootTask.taskId },
      operationKey: 'formal-cancellation',
    } };
    expect(await asChief(formal)).toMatchObject({ ok: false, code: 'NOT_DELIVERABLE' });

    await office.revokeInstallation(executor);
    expect(await asExecutor({ kind: 'cancel_task', observed: child,
      input: { operationKey: 'revoked-actor', reason: 'Requested stop.', externalEffects: 'unknown' } }))
      .toMatchObject({ ok: false, code: 'OFFICE_WORKER_UNAUTHORIZED' });
    const grant = await office.grantCleanupRole('test', child.taskId, {
      expectedTaskRevision: child.revision, operationKey: 'substitute', role: 'report', substituteActor: { kind: 'human_owner' },
      reason: 'The original executor installation was revoked.', incapacityEvidence: 'Fixture installation revocation.',
    });
    await expect(office.grantCleanupRole('test', child.taskId, {
      expectedTaskRevision: grant.task.revision, operationKey: 'dual-role', role: 'confirm', substituteActor: { kind: 'human_owner' },
      reason: 'Confirm the substitute report.', incapacityEvidence: 'Fixture record.',
    })).rejects.toMatchObject({ code: 'CLEANUP_SEPARATION' });
    const childReport = await office.submitAuthorizedCleanupAction('test', child.taskId, {
      expectedTaskRevision: grant.task.revision, operationKey: 'substitute-report', action: 'cancel_child_cleanup',
      reason: 'Stopped and awaiting external verification.', externalEffects: 'unknown',
    });
    expect((await office.overviewTasks('test')).needsYou.some(item => item.kind === 'cleanup_verification_unknown')).toBe(true);
    const checked = await office.recordHumanVerification('test', child.taskId, {
      expectedTaskRevision: childReport.task.revision, operationKey: 'verify-child', externalEffects: 'settled',
      conclusion: 'The fixture receipt shows the synthetic external check has ended.', evidenceRefs: ['fixture-check-receipt'],
    });
    expect(await asRouter({ kind: 'cancel_task', observed: { ...child, revision: checked.task.revision },
      input: { operationKey: 'confirm-child', reason: 'Reviewed the verified receipt.', externalEffects: 'settled' } }))
      .toMatchObject({ ok: true });
    const finished = await office.readTask('test', rootTask.taskId);
    expect(finished.task.cancellationCleanupStatus).toBe('settled');
    expect(finished.children[0]?.assignee.employeeId).toBe('executor');
    expect(await asChief(formal)).toMatchObject({ ok: true });
    expect(await asChief(formal)).toMatchObject({ ok: true });
    expect((await office.listChiefMessages('test')).items).toHaveLength(2);
  });

  it('reassigns the same task without transferring the former assignee’s write permission', async () => {
    await office.provisionTenant(seed);
    const router = { ...chief, employeeId: 'router', agentId: 'agent-r', installationId: 'office-r', grantId: 'grant-r' };
    const executor = { ...chief, employeeId: 'executor', agentId: 'agent-e', installationId: 'office-e', grantId: 'grant-e' };
    const replacement = { ...executor, employeeId: 'backup', agentId: 'agent-backup', installationId: 'office-backup', grantId: 'grant-backup' };
    const newEmployee = { operationKey: 'add-executor', employee: {
      employeeId: 'backup', agentId: 'agent-backup', role: 'executor' as const, departmentId: 'finance', name: 'Nina', profile: 'Invoice reviewer',
    } };
    expect(await office.addExecutor('test', newEmployee)).toEqual(await office.addExecutor('test', newEmployee));
    const asChief = await employeeWorker(office, chief);
    const asRouter = await employeeWorker(office, router);
    const asExecutor = await employeeWorker(office, executor);
    const asReplacement = await employeeWorker(office, replacement);
    const root = (await asChief<Observation>({ kind: 'create_task', input: { operationKey: 'internal', title: 'Internal work',
      brief: 'Review the records.', assignee: { entity_type: 'employee', id: 'router' }, internalOnly: true,
      dueAt: '2027-01-02T03:04:05Z' } })).result!;
    expect((await office.readTask('test', root.taskId)).task.dueAt).toBe('2027-01-02T03:04:05.000Z');
    const original = (await asRouter<Observation>({ kind: 'create_task', input: { operationKey: 'child', title: 'Invoice review',
      brief: 'Review the invoice ledger.', parentTask: { entity_type: 'task', id: root.taskId },
      assignee: { entity_type: 'employee', id: 'executor' } } })).result!;
    const moved = (await asRouter<Observation>({ kind: 'update_task', observed: original, command: {
      kind: 'reassign', operationKey: 'handover', reason: 'Transfer the remaining responsibility.',
      assignee: { entity_type: 'employee', id: 'backup' },
    } })).result!;
    expect(moved.taskId).toBe(original.taskId);
    await expect(office.readModelHandoffSource(executor, original.taskId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await office.readModelHandoffSource(replacement, original.taskId)).source).toEqual({
      taskId: moved.taskId, revision: moved.revision, reqVersion: moved.reqVersion, brief: 'Review the invoice ledger.', evidence: [],
    });
    expect(await asExecutor({ kind: 'update_task', observed: original,
      command: { kind: 'submit_work', result: 'Attempt from former assignee.', operationKey: 'former-write' } }))
      .toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(await asReplacement({ kind: 'update_task', observed: moved,
      command: { kind: 'submit_work', result: 'Reviewed the ledger.', operationKey: 'replacement-write' } }))
      .toMatchObject({ ok: true });
    expect((await office.readTask('test', original.taskId)).reviewsAndChanges[0]).toMatchObject({
      kind: 'reassign', taskRevision: moved.revision, feedbackOrReason: 'Transfer the remaining responsibility.',
      fromAssignee: { employeeId: 'executor' }, toAssignee: { employeeId: 'backup' },
    });
    await office.provisionTenant({ ...seed, tenant: { ...seed.tenant, tenantId: 'other' },
      employees: seed.employees.map(employee => ({ ...employee, agentId: 'other-' + employee.agentId })) });
    await expect(office.readTask('other', original.taskId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await office.listTasks('other')).items).toEqual([]);
  });

  it('keeps unread history and the observed read frontier when newer messages arrive', async () => {
    await office.provisionTenant(seed);
    await office.configureInstallation(chief);
    const launch = await office.prepareWorker(chief);
    await office.bindWorkerInstance(launch.bindingId, 'worker-unread');
    const id = (await workerCall(launch.config, 'register')).result!.registrationId;
    const sent = [];
    for (let seq = 1; seq <= 105; seq++) {
      sent.push((await office.sendChiefMessage('test', { operationKey: 'incoming-' + seq, content: 'Note ' + seq })).message);
    }
    const first = sent[0]!;
    const opened = (await workerCall<{ ref: { entity_type: 'dm'; id: string } }>(launch.config, 'open_detail',
      [id, { entity_type: 'dm', id: first.conversationId }, []])).result!;
    type ConversationSnapshot = { details: [{ view: { observedContiguousSeq: number; unread: number; messages: Array<{ seq: number }> } }] };
    const read = (details: unknown[]) => workerCall<ConversationSnapshot>(launch.config, 'snapshot', [id, { details }]);
    expect((await read([opened])).result?.details[0].view.observedContiguousSeq).toBe(0);
    const anchored = (await workerCall(launch.config, 'open_detail',
      [id, { entity_type: 'message', id: first.messageId }, [opened]])).result!;
    const observed = (await read([anchored])).result!.details[0].view;
    expect(observed.observedContiguousSeq).toBe(3);
    expect(observed.messages.map(item => item.seq)).toEqual([1, 2, 3, 101, 102, 103, 104, 105]);
    await office.sendChiefMessage('test', { operationKey: 'concurrent', content: 'A newer unread note.' });
    expect(await workerCall(launch.config, 'execute', [id, { kind: 'mark_read', conversationId: first.conversationId,
      observed: observed.observedContiguousSeq }])).toMatchObject({ ok: true, result: { lastReadSeq: 3 } });
    expect((await read([anchored])).result!.details[0].view.unread).toBe(103);
    const audit = await office.readAuditMessages('test', first.conversationId, { aroundMessageId: first.messageId, limit: 5 });
    expect(audit.items.map(item => item.seq)).toEqual([1, 2, 3, 4, 5]);
    expect((await read([anchored])).result!.details[0].view.unread).toBe(103);
  });

  it('holds an attention after lease expiry until the same physical Worker re-registers and publishes', () => {
    let now = Date.now();
    const local = new OfficeDb(join(root, 'lease.sqlite'), () => now);
    try {
      local.write(() => {
        provisionTenant(local, options().spaceId, seed);
        local.configureInstallation(chief);
        const launch = prepareWorker(local, options(), chief);
        bindWorkerInstance(local, options(), launch.bindingId, 'existing-worker');
        const original = registerWorker(local, options(), launch.credential);
        acknowledgeProjection(local, options(), launch.credential, original.registrationId,
          { attemptNo: 1, asOfSeq: 1, healthy: true, sourceEpoch: 1 });
        now += original.leaseMs + 1;
        sendChiefMessage(local, 'test', { operationKey: 'lease-gap', content: 'Work during the registration gap.' });
        expect(pendingAttentions(local)).toEqual([]);
        expect(() => prepareWorker(local, options(), chief)).toThrow(expect.objectContaining({ code: 'RELEASE_UNVERIFIED' }));
        const current = registerWorker(local, options(), launch.credential);
        expect(current.registrationId).not.toBe(original.registrationId);
        expect(pendingAttentions(local)).toEqual([]);
        expect(() => acknowledgeProjection(local, options(), launch.credential, original.registrationId,
          { attemptNo: 2, asOfSeq: 2, healthy: true, sourceEpoch: 2 })).toThrow(expect.objectContaining({ code: 'LEASE_EXPIRED' }));
        acknowledgeProjection(local, options(), launch.credential, current.registrationId,
          { attemptNo: 1, asOfSeq: 2, healthy: true, sourceEpoch: 2 });
        expect(pendingAttentions(local)).toMatchObject([{ employeeId: 'chief', homeProjectionSeq: 2 }]);
      });
    } finally { local.close(); }
  });

  it('pages equal-timestamp attentions by the original request ID', () => {
    const now = Date.now();
    const local = new OfficeDb(join(root, 'pages.sqlite'), () => now);
    try {
      local.write(() => {
        provisionTenant(local, options().spaceId, seed);
        local.configureInstallation(chief);
        for (let index = 0; index < 5; index++) {
          sendChiefMessage(local, 'test', { operationKey: 'page-' + index, content: 'Item ' + index });
        }
      });
      const all = pendingAttentions(local);
      const first = pendingAttentions(local, 2);
      const cursor = first[1]!;
      expect(first.map(event => event.createdAt)).toEqual([now, now]);
      expect([...first, ...pendingAttentions(local, 100, cursor)]).toEqual(all);
    } finally { local.close(); }
  });

  it('restores an installation with a new grant without reviving its original Worker or Outbox', async () => {
    await office.provisionTenant(seed);
    await office.configureInstallation(chief);
    await office.sendChiefMessage('test', { operationKey: 'old-task', content: 'Old attention.' });
    const [oldAttention] = await office.listPendingAttentions();
    const oldLaunch = await office.prepareWorker(chief);
    await office.bindWorkerInstance(oldLaunch.bindingId, 'old-grant-worker');
    const oldRegistration = (await workerCall(oldLaunch.config, 'register')).result!.registrationId;
    await office.revokeInstallation(chief);
    const restored = { ...chief, grantId: 'grant-c-restored' };
    await expect(office.restoreInstallation(restored, 'wrong-grant')).rejects.toMatchObject({ code: 'INSTALLATION_CONFLICT' });
    await office.restoreInstallation(restored, chief.grantId);
    await office.restoreInstallation(restored, chief.grantId);
    await expect(office.prepareWorker(restored)).rejects.toMatchObject({ code: 'RELEASE_UNVERIFIED' });
    expect((await workerCall(oldLaunch.config, 'renew', [oldRegistration])).code).toBe('OFFICE_WORKER_UNAUTHORIZED');
    await office.onAppInstanceReleased({ reason: 'close_released', hostEpoch: 1, agentId: chief.agentId,
      installationId: chief.installationId, incarnationId: chief.incarnationId, runtimeInstanceId: 'old-grant-worker', releasedAtMs: Date.now() });
    expect(await office.listPendingAttentions()).toEqual([]);
    await office.sendChiefMessage('test', { operationKey: 'new-task', content: 'New attention.' });
    const [event] = await office.listPendingAttentions();
    expect(event?.requestId).toMatch(/^grant-c-restored:/);
    expect(event?.requestId).not.toBe(oldAttention?.requestId);
    const newLaunch = await office.prepareWorker(restored);
    await office.bindWorkerInstance(newLaunch.bindingId, 'new-grant-worker');
    expect((await workerCall(newLaunch.config, 'register')).ok).toBe(true);
    await office.revokeInstallation(restored);
    await expect(office.restoreInstallation(chief, restored.grantId)).rejects.toMatchObject({ code: 'INSTALLATION_CONFLICT' });
  });

  it('accepts verified predecessor exit with no Office launch and rejects an unmatched regular close', async () => {
    await office.provisionTenant(seed);
    await office.configureInstallation(chief);
    await office.close();
    office = await openOfficeService({ ...options(), hostEpoch: 2, launchId: 'next' });
    const scope = { agentId: chief.agentId, installationId: chief.installationId, incarnationId: chief.incarnationId, releasedAtMs: Date.now() };
    await expect(office.onAppInstanceReleased({ ...scope, hostEpoch: 1, reason: 'predecessor_host_exited' })).resolves.toBeUndefined();
    await expect(office.onAppInstanceReleased({ ...scope, hostEpoch: 2, reason: 'close_released', runtimeInstanceId: 'unmatched' }))
      .rejects.toMatchObject({ code: 'WORKER_BINDING_UNVERIFIED' });
  });
});
