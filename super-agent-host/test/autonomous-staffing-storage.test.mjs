import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { autonomousStaffingMethods, staffingInstallationId } from '../src/storage/autonomous-staffing.mjs';
import { ensureAgentBindingInTransaction, findInstallation } from '../src/storage/registry.mjs';
import * as schema from '../src/storage/schema.mjs';

function isolatedStore(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.pragma('foreign_keys = ON');
  db.exec(schema.mainSchema);
  for (let version = 2; version <= 11; version++) db.exec(schema['v' + version]);
  db.exec(`
    INSERT INTO hostRuns (hostEpoch,launchId,parentPid,childPid,startedAtMs) VALUES(1,'launch',1,2,1);
    INSERT INTO modelProfiles VALUES ('profile','Fixture','compatible','demo','http://127.0.0.1:9','credential-ref',1,'now');
  `);
  const store = autonomousStaffingMethods({ read: fn => fn(db), write: fn => db.transaction(() => fn(db)).immediate(), hostEpoch: 1 });

  function configure(agentId, options = {}) {
    const controlRevision = db.prepare('SELECT controlRevision FROM agents WHERE agentId=?').get(agentId).controlRevision;
    return store.configureStaffingPolicy({ tenantId: 'test-company', callerAgentId: agentId,
      operationKey: agentId + '-policy-' + controlRevision, expectedControlRevision: controlRevision,
      policy: { unitIds: ['rapid'], modelProfileId: 'profile', maxActive: 8, maxCreatesPerDay: 8, ...options } });
  }
  function caller(agentId, options) {
    const office = ensureAgentBindingInTransaction(db, { tenantId: 'test-company', agentId, name: agentId,
      modelProfileId: 'profile', installationId: 'office', appDefinitionId: 'office' });
    configure(agentId, options);
    return { tenantId: 'test-company', agentId, employeeId: agentId + '-employee',
      installationId: office.installationId, incarnationId: office.incarnationId, grantId: office.grantId };
  }
  function dispatch(officeBinding, request) {
    const { agentId } = officeBinding;
    const identity = db.prepare('SELECT desktopId,controlRevision FROM agents WHERE agentId=?').get(agentId);
    const { sessionId } = db.prepare('SELECT sessionId FROM sessions WHERE agentId=?').get(agentId);
    const installation = findInstallation(db, agentId, staffingInstallationId);
    const resource = agentId + '-resource-' + installation.grantRevision;
    const instance = resource + '-instance';
    if (!db.prepare('SELECT 1 FROM resourceRuns WHERE resourceRunId=?').get(resource)) {
      db.prepare(`INSERT INTO resourceRuns(resourceRunId,hostEpoch,agentId,installationId,incarnationId,grantId,
        ownership,runtimeInstanceId,status,createdAtMs) VALUES(?,1,?,?,?,?,'in_process_worker',?,'bound',1)`)
        .run(resource, agentId, staffingInstallationId, installation.incarnationId, installation.grantId, instance);
      db.prepare('INSERT INTO runtimeResourceIdentities VALUES(?,?,?,?,?)')
        .run(resource, identity.desktopId, 'registration', 'staffing', instance);
    }
    db.prepare(`INSERT INTO modelRequests(requestId,sessionId,hostEpoch,agentId,modelProfileId,profileRevision,controlRevision,
      purpose,status,armedAtMs) VALUES(?,?,1,?,'profile',1,?,'business','accepted',1)`)
      .run(request, sessionId, agentId, identity.controlRevision);
    db.prepare(`INSERT INTO operations(operationId,requestId,hostEpoch,agentId,ordinal,toolCallId,publicToolName,
      installationId,incarnationId,grantId,status) VALUES(?,?,1,?,0,'hire','staffing-Staffing-hire',?,?,?,'armed')`)
      .run(request, request, agentId, staffingInstallationId, installation.incarnationId, installation.grantId);
    db.prepare('INSERT INTO workerDispatches(operationId,resourceRunId,backendRequestId,turnId,invocationId) VALUES(?,?,?,?,?)')
      .run(request, resource, request + '-backend', request + '-turn', request + '-invocation');
    let active = true;
    const scope = { desktopId: identity.desktopId, appId: 'staffing', installationId: staffingInstallationId,
      instanceId: instance, backendRequestId: request + '-backend', isActive: () => active };
    return { scope, end: () => { active = false; }, officeBinding, authorize: () => true, expectedModelRevision: 1,
      authority: { unitId: 'rapid', unitRevision: 1, headEmployeeId: officeBinding.employeeId,
        positionId: 'executor', positionRevision: 1, apps: ['office'] },
      action: { name: 'New colleague', positionId: 'executor' } };
  }
  return { db, store, caller, dispatch, configure };
}

test('one original staffing dispatch reserves one disabled identity and retains its quota across policy changes', t => {
  const { db, store, caller, dispatch, configure } = isolatedStore(t);
  const binding = caller('leader', { maxCreatesPerDay: 1 });
  const ongoing = dispatch(binding, 'first');
  assert.throws(() => store.commitAutonomousStaffing({ ...ongoing, scope: { ...ongoing.scope, appId: 'another-app' } }),
    { code: 'HOST_FORBIDDEN' });
  assert.throws(() => store.commitAutonomousStaffing({ ...ongoing, authorize: () => false }), { code: 'HOST_FORBIDDEN' });
  const committed = store.commitAutonomousStaffing(ongoing);
  assert.equal(committed.state, 'reserved');
  const agent = db.prepare('SELECT enabled FROM agents WHERE agentId=?');
  assert.equal(agent.get(committed.allocation.agentId).enabled, 0);
  assert.deepEqual(store.commitAutonomousStaffing(ongoing), committed);
  assert.throws(() => store.commitAutonomousStaffing({ ...ongoing, action: { ...ongoing.action, name: 'Different hire' } }),
    { publicCode: 'IDEMPOTENCY_CONFLICT' });
  ongoing.end();
  assert.throws(() => store.commitAutonomousStaffing(ongoing), { code: 'HOST_FORBIDDEN' });
  assert.throws(() => store.approveStaffingActivation(binding.tenantId, 'first', () => false), { code: 'HOST_CONFLICT' });
  assert.throws(() => store.recordAutonomousStaffing(binding.tenantId, 'first', 'ready'), { code: 'HOST_CONFLICT' });
  assert.equal(agent.get(committed.allocation.agentId).enabled, 0);
  assert.equal(store.approveStaffingActivation(binding.tenantId, 'first', () => true).state, 'reserved');
  assert.equal(agent.get(committed.allocation.agentId).enabled, 1);
  assert.equal(store.recordAutonomousStaffing(binding.tenantId, 'first', 'ready').state, 'ready');
  assert.equal(findInstallation(db, committed.allocation.agentId, staffingInstallationId), null);
  db.prepare('UPDATE agents SET enabled=0 WHERE agentId=?').run(committed.allocation.agentId);
  configure(binding.agentId, { maxCreatesPerDay: 1 });
  const next = dispatch(binding, 'next');
  assert.throws(() => store.commitAutonomousStaffing(next), { publicCode: 'STAFFING_QUOTA_REACHED' });
  const replacement = caller('replacement-leader', { maxCreatesPerDay: 1 });
  assert.throws(() => store.commitAutonomousStaffing(dispatch(replacement, 'replacement')), { publicCode: 'STAFFING_QUOTA_REACHED' });
  assert.deepEqual(store.listAutonomousStaffing(binding.tenantId).map(plan => plan.operationId), ['first']);
});

test('expired and revoked dispatches cannot consume the last Host quota reserved atomically for one caller', t => {
  const { db, store, caller, dispatch } = isolatedStore(t);
  const left = caller('first-leader'), right = caller('second-leader');
  const history = db.prepare('INSERT INTO managementOps VALUES(?,?,?,?)');
  for (let count = 0; count < 31; count++) {
    history.run('autonomous-staffing', 'previous-' + count, 'synthetic', JSON.stringify({ committedAtMs: Date.now() }));
  }
  const expired = dispatch(left, 'expired');
  expired.end();
  assert.throws(() => store.commitAutonomousStaffing(expired), { code: 'HOST_FORBIDDEN' });
  const revoked = dispatch(right, 'revoked');
  const rightGrant = findInstallation(db, right.agentId, staffingInstallationId);
  db.prepare("UPDATE grants SET status='revoked' WHERE grantId=?").run(rightGrant.grantId);
  assert.throws(() => store.commitAutonomousStaffing(revoked), { code: 'HOST_FORBIDDEN' });
  db.prepare("UPDATE grants SET status='active' WHERE grantId=?").run(rightGrant.grantId);
  const eligibleLeft = dispatch(left, 'last-left'), eligibleRight = dispatch(right, 'last-right');
  const winner = store.commitAutonomousStaffing(eligibleLeft);
  assert.throws(() => store.commitAutonomousStaffing(eligibleRight), { publicCode: 'STAFFING_QUOTA_REACHED' });
  assert.deepEqual(store.commitAutonomousStaffing(eligibleLeft), winner);
  assert.equal(db.prepare('SELECT count(*) AS n FROM agents').get().n, 3);
});

test('a terminal Office failure keeps its original disabled identity and daily charge', t => {
  const { db, store, caller, dispatch } = isolatedStore(t);
  const binding = caller('leader', { maxActive: 1, maxCreatesPerDay: 2 });
  const original = store.commitAutonomousStaffing(dispatch(binding, 'original'));
  const second = dispatch(binding, 'second');
  assert.throws(() => store.commitAutonomousStaffing(second), { publicCode: 'STAFFING_QUOTA_REACHED' });
  assert.equal(store.approveStaffingActivation(binding.tenantId, 'original', () => true).activationApproved, true);
  const failure = store.recordAutonomousStaffing(binding.tenantId, 'original', 'failed', 'office_registration_rejected');
  assert.deepEqual(failure.allocation, original.allocation);
  assert.equal(store.recordAutonomousStaffing(binding.tenantId, 'original', 'ready').state, 'failed');
  assert.equal(db.prepare('SELECT enabled FROM agents WHERE agentId=?').get(original.allocation.agentId).enabled, 0);
  store.commitAutonomousStaffing(second);
  store.recordAutonomousStaffing(binding.tenantId, 'second', 'failed', 'office_registration_rejected');
  assert.throws(() => store.commitAutonomousStaffing(dispatch(binding, 'third')), { publicCode: 'STAFFING_QUOTA_REACHED' });
});

test('Chief and Owner delegate share a single departmental allocation, independent of hire coverage', t=>{
  const {db,store,caller,dispatch}=isolatedStore(t);
  const officeBinding=caller('director',{unitIds:[],createUnitParentIds:['root'],maxCreatesPerDay:1});
  const call=dispatch(officeBinding,'formation');
  const approval={taskId:'proposal',submissionId:'submission',reqVersion:1};
  const authority={unitId:'root',unitRevision:1,headEmployeeId:officeBinding.employeeId,
    apps:['office'],creation:{unitName:'Finance'},approval};
  const args={...call,authority,action:{unitId:'root',positionName:'Lead',positionBrief:'Review invoices',name:'Ada'}};
  assert.throws(()=>store.commitAutonomousStaffing(args),{code:'HOST_FORBIDDEN'});
  db.prepare("UPDATE operations SET publicToolName='staffing-Staffing-create_unit' WHERE operationId=?").run('formation');
  const first=store.commitAutonomousStaffing(args);
  assert.notEqual(first.allocation.unitId,'root');
  const second=store.commitAutonomousStaffing({...args,scope:undefined,ownerOperationKey:'from-console'});
  assert.equal(first.operationId,second.operationId);
  assert.equal(store.unfinishedCreations().length,1);
  const another=dispatch(officeBinding,'hire-employee');
  assert.throws(()=>store.commitAutonomousStaffing({...another,authority:{...another.authority,professionalParentId:'root'}}),
    {code:'HOST_FORBIDDEN'});
});
