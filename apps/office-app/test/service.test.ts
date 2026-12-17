import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openOfficeService, type OfficeService, type OfficeWorkerBinding, type OfficeWorkerLaunch,
  type EntityRef } from '../dist/service/index.js';
import { digest, HUMAN, OfficeDb } from '../dist/service/database.js';
import { sendChiefMessage } from '../dist/service/chat.js';
import { provisionTenant } from '../dist/service/organization.js';
import { initialCompany } from './fixtures/company.js';
import { prepareAttentionDetails, type DetailNavigation, type OfficeSnapshot } from '../dist/service/projections.js';
import { acknowledgeProjection, bindWorkerInstance, pendingAttentions, prepareWorker, registerWorker } from '../dist/service/workers.js';

const seed = initialCompany({ tenantId: 'test', name: 'Test company', overview: 'Invoice review' },
  { employeeId: 'chief', agentId: 'agent-c', name: 'Maya', profile: 'Accountable for delivery' },
  { employeeId: 'router', agentId: 'agent-r', name: 'Alex', profile: 'Reviews work' },
  { employeeId: 'rapid', agentId: 'agent-rapid', name: 'Rapid response employee', profile: '' },
  { operationKey: 'test-company', designUnitId: 'finance', designName: 'Finance', designOverview: 'Independent reviews' });

const executorEmployee = { employeeId: 'executor', agentId: 'agent-e', name: 'David', profile: 'Checks invoices' };
async function prepareCompany(office: OfficeService) {
  await office.provisionTenant(seed);
  await office.addPositionWithStaff('test', { operationKey: 'fixture-finance-executor', unitId: 'finance', positionId: 'finance-executor',
    name: 'Finance reviewer', brief: 'Check the invoice records.', employee: executorEmployee });
  return office.readOrganization('test');
}

async function prepareBusinessCompany(office: OfficeService) {
  await office.provisionTenant(initialCompany(seed.tenant,seed.employees.companyHead,
    {employeeId:'designer',agentId:'design',name:'Designer',profile:''},seed.employees.generalExecutor));
  await office.createUnitWithStaff('test',{operationKey:'finance',unitId:'finance',name:'Finance',
    positionId:'finance-head',positionName:'Finance lead',positionBrief:'Check invoices.',charterBody:'Verify invoices.',
    employee:seed.employees.orgDesignHead}, 'owner');
  await office.addPositionWithStaff('test',{operationKey:'executor',unitId:'finance',positionId:'finance-executor',
    name:'Reviewer',brief:'Review invoices.',employee:executorEmployee});
}

function otherCompany() {
  return { ...seed, tenant: { ...seed.tenant, tenantId: 'other' }, employees: {
    companyHead: { ...seed.employees.companyHead, agentId: 'other-agent-c' },
    orgDesignHead: { ...seed.employees.orgDesignHead, agentId: 'other-agent-r' },
    generalExecutor: { ...seed.employees.generalExecutor, agentId: 'other-agent-rapid' },
  } };
}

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

  it('makes room for the next original notice without closing explicitly opened pages', () => {
    const local = new OfficeDb(join(root, 'attention-detail-capacity.sqlite'));
    try {
      const original = local.write(() => {
        provisionTenant(local,'space',seed);
        local.configureInstallation(chief);
        return sendChiefMessage(local,'test',{ operationKey:'oldest-pending',content:'The earliest original message.' }).message;
      });
      const manual: DetailNavigation[] = Array.from({length:63},(_,index)=>({
        ref:{entity_type:'task',id:'manually-opened-'+index},
      }));
      const earlier: DetailNavigation = {ref:{entity_type:'dm',id:'earlier-prepared'},openedForAttention:true};
      const next = local.read(() => prepareAttentionDetails(local,local.chief('test'),{details:[...manual,earlier]},[
        {requestId:'original-notice',target:{entity_type:'message',id:original.messageId}},
      ],new Set(),new Set()));
      expect(next.details).toHaveLength(64);
      expect(next.details.slice(0,63)).toEqual(manual);
      expect(next.details.at(-1)).toMatchObject({
        ref:{entity_type:'dm',id:original.conversationId},openedForAttention:true,window:{anchor:original.seq},
      });
      const dismissed = new Set(['original-notice']);
      const closed = local.read(() => prepareAttentionDetails(local,local.chief('test'),{details:manual},[
        {requestId:'original-notice',target:{entity_type:'message',id:original.messageId}},
      ],dismissed,new Set()));
      expect(closed.details).toEqual(manual);
      const newer = local.write(() => sendChiefMessage(local,'test',{ operationKey:'new-notice-in-same-chat',content:'A new original message.' }).message);
      const reopened = local.read(() => prepareAttentionDetails(local,local.chief('test'),closed,[
        {requestId:'original-notice',target:{entity_type:'message',id:original.messageId}},
        {requestId:'new-notice',target:{entity_type:'message',id:newer.messageId}},
      ],dismissed,new Set()));
      expect(reopened.details.at(-1)?.window?.anchor).toBe(newer.seq);
    } finally { local.close(); }
  });

  it('provisions a company and preserves Human messages and reliable attention across reopen', async () => {
    const organization = await office.provisionTenant(seed);
    expect(organization.employees).toHaveLength(3);
    expect(await office.provisionTenant(seed)).toEqual(organization);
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

  it('reopens v20 company facts and refreshes trusted guidance without creating attention', async () => {
    const original = await prepareCompany(office);
    await office.close();
    office = await openOfficeService({ ...options(), hostEpoch: 2, launchId: 'metadata' });
    expect((await office.readOrganization('test')).positions).toEqual(original.positions);
    expect(await office.readCompany('test')).toMatchObject({ ...seed.tenant, revision: 1 });
    const bindings = [seed.employees.companyHead, seed.employees.orgDesignHead, executorEmployee].map(employee => ({
      ...chief, employeeId: employee.employeeId, agentId: employee.agentId,
      installationId: 'office-' + employee.employeeId, grantId: 'new-grant-' + employee.employeeId,
    }));
    const calls = await Promise.all(bindings.map(binding => registeredWorker(office,binding)));
    const getViews = () => Promise.all(calls.map(async (call,i) => ({
      ...await call<OfficeSnapshot>('snapshot', { details: [] }), guidance:(await office.readTrustedGuidance(bindings[i]!)).source,
    })));
    const before = await getViews();
    const input = { operationKey: 'metadata', expectedRevision: 1, name: 'Review group', overview: 'Check the source records.' };
    expect(await calls[0]!('editCompany', 'test', input)).toMatchObject({ ok: false, code: 'INVALID_OPERATION' });
    expect(await getViews()).toEqual(before);
    const receipt = await office.editCompany('test', input);
    expect(receipt).toEqual({ ...original.tenant, name: input.name, overview: input.overview, revision: 2 });
    expect(await office.editCompany('test', input)).toEqual(receipt);
    expect(await office.editCompany('test', { ...input, operationKey: 'no-change', expectedRevision: 2 })).toEqual(receipt);
    const after = await getViews();
    for (const [i, view] of after.entries()) {
      const old = before[i]!.result!;
      const current = view.result!;
      expect(view.ok).toBe(true);
      expect(current.asOfSeq).toBe(old.asOfSeq + 1);
      expect(current).not.toHaveProperty('vstatic');
      expect(view.guidance).toMatchObject({companyName:input.name,companyOverview:input.overview,
        myRoleRevision:before[i]!.guidance.myRoleRevision + 1});
    }
    expect(await office.listPendingAttentions()).toEqual([]);
    expect((await office.readOrganization('test')).employees).toEqual(original.employees.map(employee =>
      employee.isCompanyHead ? { ...employee, unitName: input.name } : employee));
    expect((await office.readOrganization('test')).positions).toEqual(original.positions);

    const department = { operationKey: 'dept-text', expectedRevision: 1, text: 'Approved department introduction.',
      target: { entity_type: 'org_unit' as const, id: 'finance' } };
    expect(await calls[0]!('editOwnerOrganizationText', 'test', department)).toMatchObject({ ok: false, code: 'INVALID_OPERATION' });
    await expect(office.editOwnerOrganizationText('test', { ...department, target: { entity_type: 'org_unit', id: 'other' } }))
      .rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await getViews()).toEqual(after);
    expect(await office.editOwnerOrganizationText('test', department)).toEqual({ revision: 2 });
    const afterDepartment = await getViews();
    for (const [i, view] of afterDepartment.entries()) {
      expect(view.guidance.myRoleRevision).toBe(after[i]!.guidance.myRoleRevision);
      expect(JSON.stringify(view.guidance)).not.toContain(department.text);
    }
    const profile = { operationKey: 'profile-text', expectedRevision: 1, text: 'Ordinary employee background only.',
      target: { entity_type: 'employee' as const, id: 'executor' } };
    expect(await office.editOwnerOrganizationText('test', profile)).toEqual({ revision: 2 });
    const afterEmployee = await getViews();
    for (const [i, view] of afterEmployee.entries()) {
      expect(view.guidance.myRoleRevision).toBe(afterDepartment[i]!.guidance.myRoleRevision);
      expect(JSON.stringify(view.guidance)).not.toContain(profile.text);
    }
    expect(await office.editOwnerOrganizationText('test', profile)).toEqual({ revision: 2 });
    await expect(office.editOwnerOrganizationText('test', { ...profile, operationKey: department.operationKey }))
      .rejects.toMatchObject({ code: 'OPERATION_KEY_CONFLICT' });
    expect(await getViews()).toEqual(afterEmployee);
    expect(await office.listPendingAttentions()).toEqual([]);
  });

  it('renames Office labels and refreshes trusted guidance while preserving authority', async () => {
    const org=await prepareCompany(office);
    const bindings=org.employees.map(employee=>({
      ...chief,employeeId:employee.employeeId,agentId:employee.agentId,
      installationId:'office-'+employee.employeeId,grantId:'rename-'+employee.employeeId,
    }));
    const callers=await Promise.all(bindings.map(binding=>registeredWorker(office,binding)));
    const [asChief,asRouter]=['chief','router'].map(id=>callers[org.employees.findIndex(e=>e.employeeId===id)]!);
    const views=()=>Promise.all(['chief','router','executor'].map(async id=>
      (await office.readTrustedGuidance(bindings.find(binding=>binding.employeeId===id)!)).source));
    const before=await views();
    const update={operationKey:'rename-supervisor',target:{entity_type:'employee' as const,id:'router'},expectedRevision:1,name:'  A new label  '};
    expect(await asChief('renameOrganization','test',update)).toMatchObject({ok:false,code:'INVALID_OPERATION'});
    await expect(office.renameOrganization('test',{...update,name:'invalid\nlabel'})).rejects.toMatchObject({code:'INVALID_INPUT'});
    await expect(office.renameOrganization('test',{...update,target:{...update.target,id:'unknown'}})).rejects.toMatchObject({code:'NOT_FOUND'});
    expect(await views()).toEqual(before);
    expect(await office.renameOrganization('test',update)).toEqual({revision:2});
    const after=await views();
    expect(after.map((view,i)=>view.myRoleRevision-before[i]!.myRoleRevision)).toEqual([1,1,1]);
    expect(after[0]!.employeeName).toBe(before[0]!.employeeName);
    expect(after.every((view,i)=>view.homeProjectionSeq>before[i]!.homeProjectionSeq)).toBe(true);
    expect(after[1]!.employeeName).toBe('A new label');
    expect(after[2]!.directSupervisorName).toBe('A new label');
    const roster=(await office.readOrganization('test')).employees;
    expect(roster).toEqual(org.employees.map(e=>e.employeeId==='router'?{...e,name:'A new label',revision:2}:e));
    await expect(office.renameOrganization('test',{...update,operationKey:'late'})).rejects.toMatchObject({code:'REVISION_CONFLICT'});
    expect(await office.renameOrganization('test',{...update,operationKey:'same',expectedRevision:2})).toEqual({revision:2});
    expect(await views()).toEqual(after);
    const dept={operationKey:'rename-dept',target:{entity_type:'org_unit' as const,id:'finance'},expectedRevision:1,name:'Audit'};
    await expect(office.renameOrganization('test',dept)).rejects.toMatchObject({code:'FORBIDDEN'});
    const charter=await office.readUnitCharter('test','finance');
    const proposal=await office.changeUnitCharter('test','finance',{kind:'propose', operationKey:'rename-charter',
      expectedCharterVersion:charter.charterVersion, body:charter.body, proposedName:'Audit'});
    expect(await asRouter('execute',{kind:'change_unit_charter',unitId:'finance',command:{kind:'review', operationKey:'review-rename',
      proposalId:proposal.proposalId, expectedRevision:proposal.revision, verdict:'approve', comment:'The remit remains clear.'}}))
      .toMatchObject({ok:true});
    const reviewed=(await office.readUnitCharter('test','finance')).proposal!;
    expect(await office.changeUnitCharter('test','finance',{kind:'decide',operationKey:'approve-rename', proposalId:proposal.proposalId,
      expectedRevision:reviewed.revision, expectedImpact:reviewed.impact!.token, decision:'approve', reason:''}))
      .toMatchObject({state:'published'});
    const renamed=await views();
    expect(renamed.map((view,i)=>view.myRoleRevision-after[i]!.myRoleRevision)).toEqual([1,1,1]);
    expect(renamed[1]!.unitName).toBe('Audit');
    expect(await office.renameOrganization('test',update)).toEqual({revision:2});
    expect((await office.readOrganization('test')).employees.map(employee => employee.employeeId)).toEqual(org.employees.map(employee => employee.employeeId));
    expect(await office.listPendingAttentions()).toEqual([]);
  });

  it('keeps former charter drafts and reviews and publishes only after reviewing the current scope', async () => {
    await prepareCompany(office);
    const asChief = await registeredWorker(office, chief);
    const asDesigner = await registeredWorker(office, { ...chief, employeeId: 'router', agentId: 'agent-r', grantId: 'designer' });
    const asEmployee = await registeredWorker(office, { ...chief, employeeId: 'executor', agentId: 'agent-e', grantId: 'employee' });
    const tenantId = 'test', unitId = 'finance';
    const initial = await office.readUnitCharter(tenantId, unitId);
    const send = (caller: typeof asChief, command: Record<string, unknown>) =>
      caller('execute', { kind: 'change_unit_charter', unitId, command });
    const inputs = ['first', 'competing'].map(operationKey => ({ kind: 'propose', operationKey,
      expectedCharterVersion: initial.charterVersion, body: operationKey + ' exact charter' }));
    const [first, duplicate] = await Promise.all(inputs.map(input => office.changeUnitCharter(tenantId, unitId,
      { ...input, kind: 'propose' }).then(value => value, error => error)));
    expect(first).toMatchObject({ state: 'pending_review', candidateVersion: 1 });
    expect(duplicate).toMatchObject({ code: 'CONFLICT' });
    const proposalId = first.proposalId;
    const read = () => office.readUnitCharter(tenantId, unitId);
    const privateSnapshot = await asEmployee<OfficeSnapshot>('snapshot', { details: [{ ref: { entity_type: 'org_unit', id: unitId } }] });
    expect(JSON.stringify(privateSnapshot)).not.toContain('first exact charter');
    expect(await send(asEmployee, { ...inputs[0], operationKey: 'employee-proposal' })).toMatchObject({ ok: false, code: 'FORBIDDEN' });

    expect(await send(asDesigner, { kind: 'review', operationKey: 'review-first', proposalId, expectedRevision: 1,
      verdict: 'approve', comment: 'First version reviewed.' })).toMatchObject({ ok: true });
    const revised = await office.changeUnitCharter(tenantId, unitId, { kind: 'revise', operationKey: 'second', proposalId,
      expectedRevision: 2, body: 'Second exact charter' });
    const pending = (await read()).proposal!;
    expect(pending).toMatchObject({ candidateVersion: 2, canDecide: false, reviews: [{ candidate_version: 1, verdict: 'approve' }] });
    const approval = { kind: 'decide' as const, operationKey: 'approve', proposalId, expectedRevision: revised.revision,
      expectedImpact: pending.impact!.token, decision: 'approve' as const, reason: '' };
    await expect(office.changeUnitCharter(tenantId, unitId, approval)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await send(asDesigner, { kind: 'review', operationKey: 'review-second', proposalId, expectedRevision: revised.revision,
      verdict: 'oppose', comment: 'Preserve the current audit obligations.' })).toMatchObject({ ok: true });
    const evaluated = (await read()).proposal!;
    const reviewedApproval = { ...approval, expectedRevision: evaluated.revision, expectedImpact: evaluated.impact!.token };
    await expect(office.changeUnitCharter(tenantId, unitId, reviewedApproval)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const audit=await asChief<Observation>('execute', { kind: 'create_task', input: { operationKey: 'new-audit', title: 'An active audit',
      brief: 'Keep this obligation assigned to its reviewer.', internalOnly: true,
      assignee: { entity_type: 'employee', id: 'router' } } });
    expect(audit.ok).toBe(true);
    const withReason = { ...reviewedApproval, reason: 'The active audit remains assigned and the new remit preserves it.' };
    await expect(office.changeUnitCharter(tenantId, unitId, withReason)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(await read()).toMatchObject({ charterVersion: initial.charterVersion, body: initial.body });
    const latest = (await read()).proposal!;
    await expect(office.changeUnitCharter(tenantId,unitId,{...withReason,expectedImpact:latest.impact!.token})).rejects.toMatchObject({code:'CONFLICT'});
    const report=await asDesigner<Observation>('execute',{kind:'update_task',observed:audit.result,
      command:{kind:'submit_work',result:'Audit completed.',operationKey:'audit-report'}});
    expect(await asChief('execute',{kind:'update_task',observed:report.result,
      command:{kind:'review_work',decision:'accept',operationKey:'audit-accept'}})).toMatchObject({ok:true});
    const decision = { ...withReason, expectedImpact: (await read()).proposal!.impact!.token };
    const published = await office.changeUnitCharter(tenantId, unitId, decision);
    expect(published).toMatchObject({ state: 'published', publishedVersion: initial.charterVersion + 1 });
    expect(await office.changeUnitCharter(tenantId, unitId, decision)).toEqual(published);
    expect(await read()).toMatchObject({ charterVersion: initial.charterVersion + 1, body: 'Second exact charter' });
    const database = new Database(options().dbPath, { readonly: true });
    try {
      expect(database.prepare(`SELECT candidate_body, state FROM org_unit_charter_proposals WHERE proposal_id = ? ORDER BY candidate_version`)
        .all(proposalId)).toEqual([{ candidate_body: 'first exact charter', state: 'superseded' },
        { candidate_body: 'Second exact charter', state: 'published' }]);
    } finally { database.close(); }
  });

  it('makes a new department and its Router visible together without widening task authority', async () => {
    await prepareCompany(office);
    const asChief=await registeredWorker(office,chief);
    const {asOf:_originalTime,...original}=await office.readOrganization('test');
    const origHome=await asChief<OfficeSnapshot>('snapshot',{details:[]});
    const binding={tenantId:'test',employeeId:'research-supervisor',agentId:'research-agent',
      installationId:'office',incarnationId:'initial-research',grantId:'grant-research'};
    const input={operationKey:'new-department',unitId:'research',name:'Research',overview:'',charterBody:'Review research.',
      positionId:'research-lead',positionName:'Research lead',positionBrief:'Review the approved findings.',
      employee:{employeeId:binding.employeeId,agentId:binding.agentId,name:'New supervisor',profile:''},binding};
    expect(await asChief('createUnitWithStaff','test',input)).toMatchObject({ok:false,code:'INVALID_OPERATION'});
    const mismatch={...input,binding:{...binding,employeeId:'router'}};
    await expect(office.createUnitWithStaff('test',mismatch, 'owner')).rejects.toMatchObject({code:'INVALID_ORGANIZATION'});
    const {asOf:_currentTime,...unchanged}=await office.readOrganization('test');
    expect(unchanged).toEqual(original);
    expect(await asChief<OfficeSnapshot>('snapshot',{details:[]})).toEqual(origHome);
    expect(await office.listPendingAttentions()).toEqual([]);
    await expect(office.createUnitWithStaff('test',input, undefined as never)).rejects.toMatchObject({code:'FORBIDDEN'});
    const result=await office.createUnitWithStaff('test',input, 'owner');
    expect(result).toEqual({unitId:'research',positionId:'research-lead',employeeId:binding.employeeId,agentId:binding.agentId});
    expect(await office.createUnitWithStaff('test',input, 'owner')).toEqual(result);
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
    const original=await prepareCompany(office);
    const staff={operationKey:'trusted-hire',unitId:'new-team',name:'New team',overview:'',charterBody:'Review synthetic records.',
      positionId:'trusted-role',positionName:'Specialist lead',
      employee:{employeeId:'new-staff',agentId:'new-agent',name:'Specialist',profile:''},
      binding:{...chief,employeeId:'new-staff',agentId:'new-agent',installationId:'office',incarnationId:'new-office',grantId:'new-grant'},
      positionBrief:'APPROVED-ONLY: check the synthetic records.'};
    const disk=<T>(read:(db:Database)=>T)=>{const db=new Database(options().dbPath);try {return read(db);}finally {db.close();}};
    await office.close();
    disk(db=>db.exec("CREATE TRIGGER lose_original BEFORE INSERT ON operation_receipts WHEN NEW.operation_key='trusted-hire' BEGIN SELECT RAISE(ABORT,'synthetic loss before final receipt'); END"));
    office=await openOfficeService(options());
    await expect(office.createUnitWithStaff('test',staff, 'owner')).rejects.toThrow();
    expect((await office.readOrganization('test')).employees).toEqual(original.employees);
    expect(await office.listPendingAttentions()).toEqual([]);
    await office.close();
    disk(db=>{
      expect(db.pragma('user_version',{simple:true})).toBe(21);
      expect(db.prepare("SELECT 1 FROM pragma_table_info('employees') WHERE name='position_brief'").get()).toBeUndefined();
      expect(db.prepare("SELECT 1 FROM installations WHERE grant_id='new-grant'").get()).toBeUndefined();
      db.exec('DROP TRIGGER lose_original');
    });
    office=await openOfficeService(options());
    const success=await office.createUnitWithStaff('test',staff, 'owner');
    expect((await office.readTrustedGuidance(staff.binding)).source.positionBrief).toBe(staff.positionBrief);
    await expect(office.readTrustedGuidance({ ...staff.binding, tenantId: 'wrong-company' })).rejects.toMatchObject({code:'NOT_FOUND'});
    await expect(office.createUnitWithStaff('test',{...staff,positionBrief:'Different approved brief'}, 'owner')).rejects.toMatchObject({code:'OPERATION_KEY_CONFLICT'});
    const worker=await registeredWorker(office,staff.binding);
    expect(await worker('readTrustedGuidance',staff.binding)).toMatchObject({ok:false,code:'INVALID_OPERATION'});
    expect(JSON.stringify(await worker('snapshot',{details:[]}))).not.toContain(staff.positionBrief);
    expect((await office.readOrganization('test')).positions.find(position => position.positionId === staff.positionId)?.brief).toBe(staff.positionBrief);
    await office.close();
    expect(disk(db=>db.pragma('user_version',{simple:true}))).toBe(21);
    office=await openOfficeService({...options(),calendarEnabled:true,knowledgeEnabled:true,channelsEnabled:true});
    expect(await office.createUnitWithStaff('test',staff, 'owner')).toEqual(success);
    expect((await office.readTrustedGuidance(staff.binding)).source.positionBrief).toBe(staff.positionBrief);
    await office.close();
    office=await openOfficeService({...options(),calendarEnabled:true,knowledgeEnabled:true,channelsEnabled:true});
    expect((await office.readTrustedGuidance(staff.binding)).source.positionBrief).toBe(staff.positionBrief);
    expect(disk(db=>db.pragma('foreign_key_check'))).toEqual([]);
  });

  it('deduplicates parallel employee sends across read frontiers while checking sender and conversation', async () => {
    await prepareCompany(office);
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
    const org = await prepareCompany(office);
    const employee = org.employees.find(row => row.employeeId === 'executor')!;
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

    const peer = org.employees.find(row => row.employeeId === 'router')!;
    const edit = { kind: 'edit_organization', target: { entity_type: 'employee', id: peer.employeeId }, revision: peer.revision,
      input: { operationKey, oldText: peer.profile, newText: 'New ordinary Profile, not trusted instructions.' } };
    expect(await asExecutor('execute', edit)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(await asExecutor('snapshot', probe)).toEqual(before);
    expect((await office.readOrganization('test')).employees).toEqual(org.employees);
    expect(await office.listPendingAttentions()).toEqual(attention);
    expect(await asChief('execute', edit)).toMatchObject({ ok: true, result: { revision: peer.revision + 1 } });
    expect((await office.readOrganization('test')).employees.find(row => row.employeeId === peer.employeeId))
      .toMatchObject({ roleKindId: peer.roleKindId, profile: edit.input.newText, revision: peer.revision + 1 });
  });

  it.each(['pending', 'unknown'] as const)('keeps a %s delivery with the Chief and only escalates unknown receipts to the Owner', async status => {
    await prepareBusinessCompany(office);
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
    await office.provisionTenant(otherCompany());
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
    await prepareBusinessCompany(office);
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
    await prepareCompany(office);
    await office.configureInstallation(chief);
    const launch = await office.prepareWorker(chief);
    expect((await workerCall(launch.config, 'register')).code).toBe('WORKER_BINDING_PENDING');
    expect((await workerCall(launch.config, 'configureInstallation')).code).toBe('INVALID_OPERATION');
    await office.bindWorkerInstance(launch.bindingId, 'actual-instance');
    const registration = (await workerCall(launch.config, 'register')).result!.registrationId;
    await office.sendChiefMessage('test', { operationKey: 'hot', content: 'Review the new item.' });
    const { source } = await office.readTrustedGuidance(chief);
    const acknowledge = (attemptNo: number, asOfSeq: number, healthy: boolean) =>
      workerCall(launch.config, 'projection', [registration, { attemptNo, asOfSeq, healthy, sourceEpoch: attemptNo,
        ...(healthy && { myRoleRevision: source.myRoleRevision }) }]);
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
      publishedMyRoleRevision: source.myRoleRevision,
    });
    expect(await office.readWorkerPublication(launch.bindingId, 'actual-instance')).toEqual({
      registrationId: registration, homeProjectionSeq: 2, sourceEpoch: 2, publishedMyRoleRevision: source.myRoleRevision,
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
    await prepareBusinessCompany(office);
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
    await prepareCompany(office);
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

  it('records two private drafts and accepts the selected delivery without sending it again', async () => {
    await prepareCompany(office);
    const asChief = await registeredWorker(office, chief);
    const asRouter = await registeredWorker(office, {
      ...chief, employeeId: 'router', agentId: 'agent-r', installationId: 'office-r', grantId: 'grant-r',
    });
    const { message } = await office.sendChiefMessage('test', {
      operationKey: 'personal-request', content: 'Please check this privately yourself.',
    });
    const task = (await asChief<Observation>('execute', { kind: 'create_task', input: {
      operationKey: 'start-personal', title: 'Check the account', brief: 'Verify the account.',
      originMessage: { entity_type: 'message', id: message.messageId }, assignee: { entity_type: 'employee', id: chief.employeeId },
    } })).result!;
    type DraftObservation = Observation & { draft: { messageId: string; conversationId: string } };
    const submission = (observed: Observation, operationKey: string, result: string) => ({
      kind: 'update_task', observed, command: { kind: 'submit_work', operationKey, result },
    });
    const firstIntent = submission(task, 'draft-1', 'Private draft one.');
    const first = (await asChief<DraftObservation>('execute', firstIntent)).result!;
    expect(first.draft.conversationId).toBe(message.conversationId);
    expect(await asChief('execute', firstIntent)).toMatchObject({ ok: true, result: first });
    expect(await asChief('execute', { kind: 'update_task', observed: first,
      command: { kind: 'review_work', operationKey: 'impostor', decision: 'accept' } }))
      .toMatchObject({ ok: false, code: 'FORBIDDEN' });
    const review = (observed: DraftObservation, key: string) => ({ operationKey: key,
      expectedTaskRevision: observed.revision, expectedReqVersion: observed.reqVersion, submissionId: observed.submissionId! });
    const revise = { ...review(first, 'revise-1'), decision: 'revise' as const, feedback: 'Private correction for the first draft.' };
    expect(await asRouter('reviewHumanTask', 'test', task.taskId, revise)).toMatchObject({ ok: false, code: 'INVALID_OPERATION' });
    const revised = await office.reviewHumanTask('test', task.taskId, revise);
    expect(revised.task.reqVersion).toBe(first.reqVersion);
    const second = (await asChief<DraftObservation>('execute',
      submission(revised.task, 'draft-2', 'Private draft two.'))).result!;
    const decision = { ...review(second, 'accept-2'), decision: 'accept' as const };
    await expect(office.reviewHumanTask('test', task.taskId, { ...decision, ...review(first, 'stale-first') }))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    const beforeReview = (await office.listChiefMessages('test')).items;
    expect(beforeReview.at(-1)?.draftReview).toMatchObject({ taskId: task.taskId, submissionId: second.submissionId, status: 'pending_review' });
    const accepted = await office.reviewHumanTask('test', task.taskId, decision);
    expect(accepted.delivery).toMatchObject({ status: 'delivered', terminalRevision: accepted.task.revision, deliveryMessageId: second.draft.messageId });
    expect(await office.reviewHumanTask('test', task.taskId, decision)).toEqual(accepted);
    await expect(office.reviewHumanTask('test', task.taskId, { ...decision, decision: 'revise', feedback: 'Different intent.' }))
      .rejects.toMatchObject({ code: 'OPERATION_KEY_CONFLICT' });
    await expect(office.reviewHumanTask('test', task.taskId, { ...decision, operationKey: 'accept-again' }))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    const afterReview = (await office.listChiefMessages('test')).items;
    expect(afterReview.map(item => item.messageId)).toEqual(beforeReview.map(item => item.messageId));
    expect(afterReview.filter(item => item.deliveredForRootTaskId).map(item => item.messageId)).toEqual([second.draft.messageId]);

    const ref = { entity_type: 'task', id: task.taskId } as const;
    const visible = await asRouter<OfficeSnapshot>('snapshot', { details: [{ ref }] });
    expect(visible.result?.details).toMatchObject([{ kind: 'task', view: { task: {
      taskId: task.taskId, reviewer: { kind: 'human_owner' }, originMessageRef: null, deliveryReceipt: null,
    }, submissions: [{ resultMarkdown: null }] } }]);
    expect(JSON.stringify(visible.result)).not.toContain('Private draft two.');
    expect(JSON.stringify(visible.result)).not.toContain('Private correction');
    await office.close();
    office = await openOfficeService({ ...options(), hostEpoch: 2, launchId: 'restarted' });
    expect(await office.reviewHumanTask('test', task.taskId, decision)).toEqual(accepted);
    const history = await office.readTask('test', task.taskId);
    expect(history.submissions.map(item => item.draftMessageRef?.messageId)).toEqual([first.draft.messageId, second.draft.messageId]);
    expect(history.reviewsAndChanges.map(item => [item.kind, item.actor.kind]))
      .toEqual([['revise', 'human_owner'], ['accept', 'human_owner']]);
  });

  it('rechecks children when accepting a submitted parent without a change to its revision', async () => {
    await prepareCompany(office);
    const asChief = await employeeWorker(office, chief);
    const asRouter = await employeeWorker(office, {
      ...chief, employeeId: 'router', agentId: 'agent-r', installationId: 'office-r', grantId: 'grant-r',
    });
    const asExecutor = await employeeWorker(office, {
      ...chief, employeeId: 'executor', agentId: 'agent-e', installationId: 'office-e', grantId: 'grant-e',
    });
    const root = (await asChief<Observation>({ kind: 'create_task', input: {
      operationKey: 'joint-report', title: 'Joint report', brief: 'Review the supporting records.',
      assignee: { entity_type: 'employee', id: 'router' }, internalOnly: true,
    } })).result!;
    const submit = (observed: Observation, operationKey: string) => ({
      kind: 'update_task', observed, command: { kind: 'submit_work', operationKey, result: 'Report draft.' },
    });
    const review = (observed: Observation, operationKey: string, decision: 'accept' | 'revise') => ({
      kind: 'update_task', observed, command: { kind: 'review_work', operationKey, decision,
        ...(decision === 'revise' && { feedback: 'Recheck the totals.' }) },
    });
    const firstSubmission = submit(root, 'first-report');
    const submitted = (await asRouter<Observation>(firstSubmission)).result!;
    const childInput = (operationKey: string) => ({ kind: 'create_task', input: {
      operationKey, title: 'Check totals', brief: 'Compare the totals in the source records.',
      assignee: { entity_type: 'employee', id: 'executor' },
      parentTask: { entity_type: 'task', id: root.taskId },
    } });
    const child = (await asRouter<Observation>(childInput('first-child'))).result!;
    expect((await office.readTask('test', root.taskId)).task.revision).toBe(submitted.revision);
    expect(await asChief(review(submitted, 'early-accept', 'accept'))).toMatchObject({
      ok: false, code: 'REVISION_CONFLICT',
    });
    const revised = (await asChief<Observation>(review(submitted, 'revise-report', 'revise'))).result!;
    expect(await asRouter(firstSubmission)).toMatchObject({ ok: true, result: submitted });
    expect(await asRouter(submit(revised, 'first-report'))).toMatchObject({ ok: false, code: 'OPERATION_KEY_CONFLICT' });
    const second = (await asRouter<Observation>(submit(revised, 'second-report'))).result!;
    expect(second.submissionId).not.toBe(submitted.submissionId);
    expect(await asRouter(firstSubmission)).toMatchObject({ ok: true, result: submitted });
    const cancelled = await asRouter<Observation>({ kind: 'cancel_task', observed: child,
      input: { operationKey: 'cancel-check', reason: 'Stop this check.', externalEffects: 'unknown' } });
    expect(cancelled).toMatchObject({ ok: true });
    expect(await asChief(review(second, 'accept-before-cleanup', 'accept'))).toMatchObject({
      ok: false, code: 'REVISION_CONFLICT',
    });
    const report = (await asExecutor<Observation>({ kind: 'cancel_task', observed: cancelled.result!,
      input: { operationKey: 'report-check', reason: 'Stopped before any external effect.', externalEffects: 'none' } })).result!;
    const verified = await office.recordHumanVerification('test', child.taskId, {
      expectedTaskRevision: report.revision, operationKey: 'verify-check', externalEffects: 'none',
      conclusion: 'The synthetic external ledger has no writes.',
    });
    expect(await asRouter({ kind: 'cancel_task', observed: { ...report, revision: verified.task.revision },
      input: { operationKey: 'confirm-cleanup', reason: 'Matched the independent evidence.', externalEffects: 'none' } }))
      .toMatchObject({ ok: true });
    expect((await office.readTask('test', root.taskId)).task.status).toBe('pending_review');
    expect(await asChief(review(second, 'accept-after-cleanup', 'accept'))).toMatchObject({ ok: true });
    expect(await asRouter(childInput('late-child'))).toMatchObject({ ok: false, code: 'TASK_CLOSED' });
    expect(await asExecutor(submit(child, 'late-child-submission'))).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
    expect(await asRouter(childInput('first-child'))).toMatchObject({ ok: true, result: child });
    const detail = await office.readTask('test', root.taskId);
    expect(detail.children.map(item => item.taskId)).toEqual([child.taskId]);
    expect(detail.reviewsAndChanges.map(item => item.kind)).toEqual(['revise', 'accept']);
  });

  it('preserves independent cleanup and formal delivery through a revoked worker and a verified substitute', async () => {
    await prepareBusinessCompany(office);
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
    await prepareCompany(office);
    const router = { ...chief, employeeId: 'router', agentId: 'agent-r', installationId: 'office-r', grantId: 'grant-r' };
    const executor = { ...chief, employeeId: 'executor', agentId: 'agent-e', installationId: 'office-e', grantId: 'grant-e' };
    const replacement = { ...executor, employeeId: 'backup', agentId: 'agent-backup', installationId: 'office-backup', grantId: 'grant-backup' };
    const newEmployee = { operationKey: 'add-executor', positionId: 'finance-executor', employee: {
      employeeId: 'backup', agentId: 'agent-backup', name: 'Nina', profile: 'Invoice reviewer',
    } };
    expect(await office.addEmployeeToPosition('test', newEmployee)).toEqual(await office.addEmployeeToPosition('test', newEmployee));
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
    await office.provisionTenant(otherCompany());
    await expect(office.readTask('other', original.taskId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await office.listTasks('other')).items).toEqual([]);
  });

  it('keeps unread history and the observed read frontier when newer messages arrive', async () => {
    await prepareCompany(office);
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
    await prepareCompany(office);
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
    await prepareCompany(office);
    await office.configureInstallation(chief);
    await office.close();
    office = await openOfficeService({ ...options(), hostEpoch: 2, launchId: 'next' });
    const scope = { agentId: chief.agentId, installationId: chief.installationId, incarnationId: chief.incarnationId, releasedAtMs: Date.now() };
    await expect(office.onAppInstanceReleased({ ...scope, hostEpoch: 1, reason: 'predecessor_host_exited' })).resolves.toBeUndefined();
    await expect(office.onAppInstanceReleased({ ...scope, hostEpoch: 2, reason: 'close_released', runtimeInstanceId: 'unmatched' }))
      .rejects.toMatchObject({ code: 'WORKER_BINDING_UNVERIFIED' });
  });
});
