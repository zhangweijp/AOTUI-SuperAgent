import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openOfficeService } from '@aotui/office-app/service';
import { createHumanService } from '../src/human-api/service.mjs';
import { listenHumanApi } from '../src/human-api/http.mjs';

test('Office references retain identity through the Human API and return to Office for authorization', async () => {
  const ref = { entity_type:'message', id:'message:示例/1' };
  const unit = { entity_type:'org_unit', id:'unit:财务/1' };
  const detail = { requirements:[{links:[ref,unit]}], submissions:[{evidenceLinks:[ref]}], cancellationRecord:{entries:[{links:[ref]}]} };
  const writes = [];
  const service = createHumanService({
    store:{}, vault:{}, events:{invalidate(){}}, scheduler:{wake(){}},
    office:{readTask:()=>detail, submitAuthorizedCleanupAction(tenantId, taskId, body) { writes.push({tenantId,taskId,body}); return detail; }},
  });
  const tenant = { tenantId:'company-a', taskId:'task-1' };
  const task = await service.task(tenant);
  const link = task.submissions[0].evidenceLinks[0];
  assert.equal(link, 'office://messages/' + encodeURIComponent(ref.id));
  assert.deepEqual(task.cancellationRecord.entries[0].links,[link]);
  const unitLink = 'office://org-units/' + encodeURIComponent(unit.id);
  assert.deepEqual(task.requirements[0].links,[link,unitLink]);
  const input = { operationKey:'verify', expectedTaskRevision:2, links:[link,unitLink] };
  const written = await service.actCleanup(tenant,{},input);
  assert.deepEqual(writes,[{...tenant,body:{...input,links:[ref,unit]}}]);
  assert.deepEqual(written.requirements[0].links,[link,unitLink]);
  for (const invalid of ['https://example.invalid/item', 'office://tasks/%', 'office://tasks/%00id']) {
    await assert.rejects(service.actCleanup(tenant,{}, {...input,links:[invalid]}), {code:'VALIDATION_ERROR'});
  }
  assert.equal(writes.length,1);
});

test('the personal draft decision requires the trusted desktop and carries the observed draft into Office', async () => {
  const calls = [];
  const events = { invalidate() {}, close() {} };
  const service = createHumanService({
    store: {}, vault: {}, events, scheduler: { wake() {} },
    office: { reviewHumanTask(tenantId, taskId, body) {
      calls.push({ tenantId, taskId, body });
      return { task: { taskId, revision: 5, reqVersion: 1, submissionId: body.submissionId },
        delivery: { deliveryMessageId: 'original-draft' } };
    } },
  });
  const endpoint = await listenHumanApi({ api: { ...service, authorizeTenant: tenantId => assert.equal(tenantId, 'company-a') }, events });
  try {
    const body = { operationKey: 'accept-2', expectedTaskRevision: 4, expectedReqVersion: 1, submissionId: 's2', decision: 'accept' };
    const post = token => fetch(endpoint.apiUrl + '/tenants/company-a/tasks/task-1/review', {
      method: 'POST', headers: { 'content-type': 'application/json', ...(token && { 'x-aotui-local-token': token }) },
      body: JSON.stringify(body),
    });
    assert.equal((await post()).status, 403);
    assert.deepEqual(calls, []);
    const accepted = await post(endpoint.token);
    assert.equal(accepted.status, 200);
    assert.deepEqual((await accepted.json()).delivery, { deliveryMessageId: 'original-draft' });
    assert.deepEqual(calls, [{ tenantId: 'company-a', taskId: 'task-1', body }]);
  } finally {
    await endpoint.close();
  }
});

test('the local desktop replays the original acceptance when its second-draft response is lost', { timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'office-personal-http-'));
  const options = { dbPath: join(directory, 'office.sqlite'), spaceId: 'test-space', launchId: 'first', hostEpoch: 1 };
  const tenantId = 'company-a';
  const events = { invalidate() {}, close() {} };
  let office, endpoint;
  try {
    office = await openOfficeService(options);
    const employee = id => ({ employeeId: id, agentId: id, name: id, profile: '' });
    await office.provisionTenant({
      operationKey: 'company', tenant: { tenantId, name: 'Synthetic review', overview: 'Only test records.' },
      units: { root: { unitId: 'root' }, orgDesign: { unitId: 'design' }, rapidResponse: { unitId: 'rapid' } },
      roleKinds: { chiefRouter: { roleKindId: 'chief' }, departmentRouter: { roleKindId: 'router' }, executor: { roleKindId: 'executor' } },
      positions: { companyHead: { positionId: 'head' }, orgDesignHead: { positionId: 'designer' }, generalExecutor: { positionId: 'reviewer' } },
      employees: { companyHead: employee('Johnny'), orgDesignHead: employee('Sofia'), generalExecutor: employee('Tom') },
    });
    const store = {
      listProvisionings: () => [{ status: 'ready', allocation: { tenantId } }],
      unfinishedDepartments: () => [],
      getAgent: () => null,
      getInstallation: () => null,
    };
    const dropped = new AbortController();
    let committed;
    const openEndpoint = async (dropAcceptance = false) => {
      const api = createHumanService({ store, office, events, vault: {},
        scheduler: { wake() {}, activity: employee => ({ employeeId: employee.employeeId }) } });
      return listenHumanApi({ events, api: { ...api, async reviewHumanTask(params, query, body) {
        const result = await api.reviewHumanTask(params, query, body);
        if (dropAcceptance && body.operationKey === 'accept-v2') {
          committed = result;
          dropped.abort();
        }
        return result;
      } } });
    };
    endpoint = await openEndpoint(true);
    const request = async (path, body, status = 200, signal) => {
      const response = await fetch(endpoint.apiUrl + '/tenants/' + tenantId + '/' + path, {
        signal,
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', 'x-aotui-local-token': endpoint.token },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      const result = await response.json();
      assert.equal(response.status, status, JSON.stringify(result));
      return result;
    };
    const organization = await request('organization');
    assert.equal(organization.supportsV20Organization, true);
    assert.deepEqual(organization.orgUnits.map(unit => [unit.unitId, unit.headEmployeeId]).sort(), [
      ['design','Sofia'], ['rapid','Johnny'], ['root','Johnny'],
    ]);
    assert.equal(organization.positions.length, 3);
    assert.equal(organization.roleKinds.length, 3);
    assert.deepEqual(organization.employees.filter(row => row.active).map(row => [row.displayName, row.unitId, row.directSupervisorId]).sort(), [
      ['Johnny','root',null], ['Sofia','design','Johnny'], ['Tom','rapid','Johnny'],
    ]);
    const inspector = await request('organization/employees/Tom');
    assert.equal(inspector.profile.positionBrief, organization.positions.find(position => position.positionId === 'reviewer').brief);
    assert.equal(inspector.profile.directSupervisorId, 'Johnny');

    const binding = { tenantId, employeeId: 'Johnny', agentId: 'Johnny', installationId: 'office', incarnationId: 'first', grantId: 'grant' };
    await office.configureInstallation(binding);
    const launch = await office.prepareWorker(binding);
    await office.bindWorkerInstance(launch.bindingId, 'office-review-instance');
    const rpc = async (method, args = []) => {
      const response = await fetch(launch.config.office.endpoint, { method: 'POST',
        headers: { authorization: 'Bearer ' + launch.config.office.credential, 'content-type': 'application/json' },
        body: JSON.stringify({ method, args }),
      });
      const reply = await response.json();
      assert.equal(reply.ok, true, reply.code);
      return reply.result;
    };
    const { registrationId } = await rpc('register');
    const run = operation => rpc('execute', [registrationId, operation]);

    const { message: origin } = await request('chief/messages', { operationKey: 'owner-request', content: 'Verify the synthetic account.' });
    const task = await run({ kind: 'create_task', input: { operationKey: 'personal', title: 'Verify account', brief: 'Check the approved record.',
      assignee: { entity_type: 'employee', id: 'Johnny' }, originMessage: { entity_type: 'message', id: origin.messageId } } });
    const reviewPath = 'tasks/' + task.taskId + '/review';
    const submit = (observed, operationKey, result) => run({ kind: 'update_task', observed,
      command: { kind: 'submit_work', operationKey, result } });
    const decision = (draft, operationKey, choice) => ({ operationKey, expectedTaskRevision: draft.revision,
      expectedReqVersion: draft.reqVersion, submissionId: draft.submissionId, decision: choice });

    const first = await submit(task, 'v1', 'Counted eight records.');
    const revision = await request(reviewPath, { ...decision(first, 'revise-v1', 'revise'), feedback: 'Include the invoice number.' });
    const second = await submit(revision.task, 'v2', 'Counted eight records against invoice INV04.');
    const before = await request('chief/messages');
    assert.equal(before.items.find(row => row.messageId === second.draft.messageId)?.draftReview.status, 'pending_review');
    assert.equal((await request(reviewPath, decision(first, 'stale-accept', 'accept'), 409)).error.code, 'REVISION_CONFLICT');

    const accept = decision(second, 'accept-v2', 'accept');
    await assert.rejects(request(reviewPath, accept, 200, dropped.signal), { name: 'AbortError' });
    assert.equal(committed.delivery.deliveryMessageId, second.draft.messageId);
    assert.equal(committed.delivery.terminalRevision, committed.task.revision);

    await endpoint.close();
    endpoint = undefined;
    await office.close();
    office = await openOfficeService({ ...options, launchId: 'reopened', hostEpoch: 2 });
    endpoint = await openEndpoint();
    assert.deepEqual(await request(reviewPath, accept), committed);
    const changedIntent = await request(reviewPath, { ...accept, decision: 'revise', feedback: 'Check one more record.' }, 409);
    assert.equal(changedIntent.error.code, 'IDEMPOTENCY_CONFLICT');
    await request(reviewPath, { ...accept, operationKey: 'repeated-accept' }, 409);
    const reopened = await request('tasks/' + task.taskId);
    assert.deepEqual(reopened.task.deliveryReceipt, committed.delivery);
    const after = await request('chief/messages');
    assert.deepEqual(after.items.map(row => row.messageId), before.items.map(row => row.messageId));
    assert.deepEqual(after.items.filter(row => row.deliveredForRootTaskId === task.taskId).map(row => row.messageId), [second.draft.messageId]);
    assert.ok(after.items.every(row => row.conversationId === origin.conversationId));
  } finally {
    try { await endpoint?.close(); }
    finally {
      try { await office?.close(); }
      finally { await rm(directory, { recursive: true, force: true }); }
    }
  }
});
