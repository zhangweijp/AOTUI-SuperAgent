import { changeUnitCharter, unitCharter } from '../src/service/charters.js';
import { retireUnit } from "../src/service/executor-transfer.js";
import { departmentFollowups, followDepartment } from "../src/service/department-work.js";
import { publishStaffingRegistration, readStaffingAuthority } from "../src/service/organization.js";
import { queryOrgReviewMetrics } from "../src/service/daily-review.js";
import { pendingGoals, executionAllowed } from "../src/service/plans.js";
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { expireReminders, ownReminders, resolveReminder } from '../src/service/calendar.js';
import { sendAgentMessage, sendChiefMessage } from '../src/service/chat.js';
import { cancelTask } from '../src/service/cleanup.js';
import { employeePrincipal, HUMAN, OfficeDb } from '../src/service/database.js';
import { changeKnowledge, publishCompanyKnowledge, readKnowledge, submitKnowledge, visibleKnowledge } from '../src/service/knowledge.js';
import { addPositionWithStaff, createUnitWithStaff, getOrgUnit, provisionTenant, setUnitHead } from '../src/service/organization.js';
import { createTask, reviewHumanTask, taskDetail, updateTask } from '../src/service/tasks.js';
import { getTask } from '../src/service/read-model.js';

const tenant = 'company';
const space = 'test-space';
const employee = (id: string) => ({ employeeId: id, agentId: 'agent-' + id, name: id, profile: '' });
const who = (id: string) => ({ entity_type: 'employee' as const, id });
const taskRef = (id: string) => ({ entity_type: 'task' as const, id });
const unitRef = (id: string) => ({ entity_type: 'org_unit' as const, id });
const messageRef = (id: string) => ({ entity_type: 'message' as const, id });

function withOffice(run: (db: OfficeDb, setTime: (time: string) => void) => void) {
  const root = mkdtempSync(join(tmpdir(), 'office-v20-work-'));
  let now = Date.parse('2026-11-10T00:00:00Z');
  const db = new OfficeDb(join(root, 'office.sqlite'), () => now);
  try {
    db.write(() => {
      provisionTenant(db, space, {
        operationKey: 'company',
        tenant: { tenantId: tenant, name: 'Review company', overview: 'Authorized test records', timezone: 'Asia/Shanghai' },
        units: { root: { unitId: 'company' }, orgDesign: { unitId: 'design' }, rapidResponse: { unitId: 'rapid' } },
        roleKinds: { chiefRouter: { roleKindId: 'chief' }, departmentRouter: { roleKindId: 'router' }, executor: { roleKindId: 'executor' } },
        positions: { companyHead: { positionId: 'chief' }, orgDesignHead: { positionId: 'designer' }, generalExecutor: { positionId: 'worker' } },
        employees: { companyHead: employee('Johnny'), orgDesignHead: employee('Sofia'), generalExecutor: employee('Tom') },
      });
      for (const id of ['Johnny', 'Sofia', 'Tom']) install(db, id);
    });
    run(db, time => { now = Date.parse(time); });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}

function install(db: OfficeDb, id: string) {
  db.configureInstallation({ tenantId: tenant, employeeId: id, agentId: employee(id).agentId,
    installationId: 'office', incarnationId: 'instance-' + id, grantId: 'grant-' + id });
}

function request(db: OfficeDb, key: string, content = 'Please review the approved records.') {
  return sendChiefMessage(db, tenant, { operationKey: key, content }).message;
}

it('verifies direct assignment and independent two-level delegation in the v20 organization', () => {
  withOffice(db => {
    const johnny = db.employee(tenant, 'Johnny'), tom = db.employee(tenant, 'Tom');
    const original = db.write(() => request(db, 'first-request'));
    const direct = db.write(() => createTask(db, johnny, {
      operationKey: 'direct', title: 'Rapid response', brief: 'Check the requested record.', assignee: who('Tom'),
      originMessage: messageRef(original.messageId),
    }));
    expect(getTask(db,tenant,direct.taskId)).toMatchObject({assigned_unit_id:'rapid', assigned_charter_version:1});
    expect(() => db.write(() => createTask(db, johnny, {operationKey:'wrong-root', title:'wrong',brief:'no',
      assignee:who('Sofia'), originMessage:messageRef(original.messageId)}))).toThrow();
    expect(() => db.write(() => updateTask(db, johnny, direct, {kind:'reassign', operationKey:'wrong-move',
      assignee:who('Sofia'),reason:'no'}))).toThrow();
    const internal = db.write(() => createTask(db,johnny,{operationKey:'gov',title:'internal',brief:'review',
      assignee:who('Sofia'),internalOnly:true}));
    expect(getTask(db,tenant,internal.taskId).assigned_unit_id).toBe('design');
    const submitted = db.write(() => updateTask(db, tom, direct, { kind: 'submit_work', result: 'Checked.', operationKey: 'direct-submit' }));
    const accepted = db.write(() => updateTask(db, johnny, submitted, { kind: 'review_work', decision: 'accept', operationKey: 'direct-accept' }));
    const sent = db.write(() => sendAgentMessage(db, johnny, original.conversationId, original.seq, {
      operationKey: 'send-result', content: 'Result delivered.', requestAttention: false, deliveryFor: taskRef(accepted.taskId),
    }));
    expect(sent.receiptId).toBeTypeOf('string');
    expect(() => db.write(() => sendAgentMessage(db, johnny, original.conversationId, original.seq, {
      operationKey: 'duplicate-result', content: 'Result delivered.', requestAttention: false, deliveryFor: taskRef(accepted.taskId),
    }))).toThrow(expect.objectContaining({ code: 'ALREADY_DELIVERED' }));

    db.write(() => {
      createUnitWithStaff(db, tenant, space, HUMAN, {
        operationKey: 'finance', unitId: 'finance', name: 'Finance', charterBody: 'Review procurement evidence.',
        positionId: 'review-lead', positionName: 'Review lead', positionBrief: 'Independently review invoices.',
        employee: employee('Alex'),
      });
      addPositionWithStaff(db, tenant, space, HUMAN, {
        operationKey: 'finance-hire', unitId: 'finance', positionId: 'reviewer', name: 'Reviewer', brief: 'Prepare invoice evidence.',
        employee: employee('David'),
      });
      install(db, 'Alex');
      install(db, 'David');
    });
    const alex = db.employee(tenant, 'Alex'), david = db.employee(tenant, 'David');
    const jointSource = db.write(() => request(db, 'joint-request'));
    const joint = db.write(() => createTask(db, johnny, { operationKey: 'joint', title: 'Joint report', brief: 'Review purchases.',
      assignee: who('Alex'), originMessage: messageRef(jointSource.messageId) }));
    const parentDraft = db.write(() => updateTask(db, alex, joint, { kind: 'submit_work', operationKey: 'draft', result: 'Parent draft.' }));
    const sub = db.write(() => createTask(db, alex, { operationKey: 'child', title: 'Evidence', brief: 'Verify receipts.',
      assignee: who('David'), parentTask: taskRef(joint.taskId),
    }));
    expect(getTask(db, tenant, joint.taskId).revision).toBe(parentDraft.revision);
    expect(() => db.write(() => updateTask(db, johnny, parentDraft, {
      kind: 'review_work', operationKey: 'early', decision: 'accept',
    }))).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
    const evidence = db.write(() => updateTask(db, david, sub, { kind: 'submit_work', operationKey: 'evidence', result: 'Lines match.' }));
    db.write(() => updateTask(db, alex, evidence, { kind: 'review_work', decision: 'accept', operationKey: 'checked' }));
    expect(getTask(db, tenant, joint.taskId).status).toBe('pending_review');
    db.write(() => updateTask(db, johnny, parentDraft, { kind: 'review_work', operationKey: 'joint-accept', decision: 'accept' }));
    expect(getTask(db, tenant, joint.taskId).status).toBe('accepted');
  });
});

it('keeps original draft, feedback, and private Knowledge within their original access scopes', () => {
  withOffice(db => {
    const johnny = db.employee(tenant, 'Johnny'), sofia = db.employee(tenant, 'Sofia'), tom = db.employee(tenant, 'Tom');
    const original = db.write(() => request(db, 'personal'));
    const work = db.write(() => createTask(db, johnny, { operationKey: 'own-task', title: 'Private review', brief: 'Check the record.',
      assignee: who('Johnny'), originMessage: messageRef(original.messageId) }));
    const first = db.write(() => updateTask(db, johnny, work, { kind: 'submit_work', operationKey: 'first', result: 'private-v1' }));
    const revised = db.write(() => reviewHumanTask(db, tenant, work.taskId, {
      operationKey: 'revise', expectedTaskRevision: first.revision, expectedReqVersion: first.reqVersion,
      submissionId: first.submissionId!, decision: 'revise', feedback: 'private-feedback',
    }));
    const second = db.write(() => updateTask(db, johnny, revised.task, { kind: 'submit_work', operationKey: 'second', result: 'private-v2' }));
    const count = () => db.get<{ total: number }>('SELECT COUNT(*) AS total FROM messages WHERE tenant_id = ?', tenant)!.total;
    const before = count();
    const accept = { operationKey: 'accept', expectedTaskRevision: second.revision, expectedReqVersion: second.reqVersion,
      submissionId: second.submissionId!, decision: 'accept' as const };
    const decided = db.write(() => reviewHumanTask(db, tenant, work.taskId, accept));
    expect(db.write(() => reviewHumanTask(db, tenant, work.taskId, accept))).toEqual(decided);
    expect(decided.delivery?.deliveryMessageId).toBe(second.draft?.messageId);
    expect(count()).toBe(before);
    const coworker = taskDetail(db, getTask(db, tenant, work.taskId), 'employee:Tom');
    expect(coworker.task).toMatchObject({ taskId: work.taskId, originMessageRef: null, deliveryReceipt: null });
    expect(JSON.stringify(coworker)).not.toMatch(/private-v[12]|private-feedback/);

    const personal = db.write(() => submitKnowledge(db, tom, { operationKey: 'private-note', title: 'Personal process',
      body: 'private process v1', scope: 'personal' }));
    expect(visibleKnowledge(db, sofia, false).some(item => item.knowledgeId === personal.knowledgeId)).toBe(false);
    expect(() => readKnowledge(db, johnny, personal.knowledgeId)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    const shared = db.write(() => changeKnowledge(db, tom, personal, { kind: 'share_to_unit', unit: unitRef('rapid'), operationKey: 'share' }));
    expect(shared.status).toBe('pending_review');
    const published = db.write(() => changeKnowledge(db, johnny, shared, { kind: 'review', decision: 'publish', operationKey: 'publish' }));
    const release = db.write(() => publishCompanyKnowledge(db, tenant, space, published.knowledgeId, {
      operationKey: 'release', expectedRevision: published.revision, publishedVersion: published.publishedVersion!,
    }));
    const edit = db.write(() => changeKnowledge(db, tom, release, {
      kind: 'edit', operationKey: 'edit', oldText: 'private process v1', newText: 'restricted process v2',
    }));
    const resubmitted = db.write(() => changeKnowledge(db, tom, edit, { kind: 'submit_for_review', operationKey: 'resubmit' }));
    db.write(() => changeKnowledge(db, johnny, resubmitted, { kind: 'review', decision: 'publish', operationKey: 'publish-v2' }));
    expect(readKnowledge(db, sofia, shared.knowledgeId)).toMatchObject({ audience: 'company', publishedVersion: 1, body: 'private process v1' });
    expect(readKnowledge(db, tom, shared.knowledgeId)).toMatchObject({ audience: 'department', publishedVersion: 2, body: 'restricted process v2' });
    expect(readKnowledge(db, tom, personal.knowledgeId).body).toBe('private process v1');
  });
});

it('moves a daily review on appointment change and retains one result per company-local day', () => {
  withOffice((db, setTime) => {
    const johnny = db.employee(tenant, 'Johnny');
    const delegate = (key: string) => db.write(() => {
      const source = request(db, key, 'private-source-' + key);
      createTask(db, johnny, { operationKey: key + '-task', title: 'Approved ' + key, brief: 'Verify the source.',
        assignee: who('Tom'), originMessage: messageRef(source.messageId) });
    });
    setTime('2026-11-16T15:59:00Z'); delegate('too-early');
    setTime('2026-11-16T16:00:00Z'); delegate('first-28');
    setTime('2026-12-07T15:59:00Z'); delegate('before-seven');
    setTime('2026-12-07T16:00:00Z');
    db.write(() => {
      createUnitWithStaff(db, tenant, space, HUMAN, {
        operationKey: 'invoice-unit', unitId: 'finance', name: 'Finance', charterBody: 'Independently verify purchases.',
        positionId: 'finance-head', positionName: 'Finance lead', positionBrief: 'Validate invoices.',
        employee: employee('Alex'),
      });
      addPositionWithStaff(db, tenant, space, HUMAN, {
        operationKey: 'finance-executor', unitId: 'finance', positionId: 'finance-reviewer', name: 'Reviewer',
        brief: 'Verify the authorized records.', employee: employee('David'),
      });
      install(db, 'Alex');
      install(db, 'David');
      const alex = db.employee(tenant, 'Alex');
      const source = request(db, 'common-source', 'private-common-source');
      const root = (title: string) => createTask(db, johnny, { operationKey: title, title, brief: 'Independent result.',
        assignee: who('Tom'), originMessage: messageRef(source.messageId) });
      const report = updateTask(db, johnny, root('Report'), {
        kind: 'reassign', operationKey: 'reassign-report', assignee: who('Alex'), reason: 'Review requires invoice expertise.',
      });
      for (const title of ['Purchase orders', 'Receipts', 'Freight']) createTask(db, alex, {
        operationKey: title, title, brief: 'Verify the current evidence.', assignee: who('David'), parentTask: taskRef(report.taskId),
      });
      let current = report;
      for (const draft of [1, 2]) {
        const submitted = updateTask(db, alex, current, { kind: 'submit_work', operationKey: 'draft-' + draft, result: 'Draft ' + draft });
        current = updateTask(db, johnny, submitted, { kind: 'review_work', operationKey: 'revise-' + draft,
          decision: 'revise', feedback: 'Include the original invoice number.' });
      }
      updateTask(db, johnny, root('FAQ'), { kind: 'set_hold', operationKey: 'hold-faq', held: true });
    });
    setTime('2026-12-12T01:00:00Z');
    db.write(() => {
      const privateRequest = request(db, 'private-review');
      createTask(db, johnny, { operationKey: 'private-task', title: 'Personal result', brief: 'Owner reviews this result.',
        assignee: who('Johnny'), originMessage: messageRef(privateRequest.messageId) });
      createTask(db, johnny, { operationKey: 'internal', title: 'Internal check', brief: 'Verify the organization records.',
        assignee: who('Tom'), internalOnly: true });
    });
    setTime('2026-12-14T01:00:00Z');
    expireReminders(db);
    expireReminders(db);

    const sofia = db.employee(tenant, 'Sofia');
    const [first] = ownReminders(db, sofia, true);
    const windows = (note: string | undefined) => (note ?? '').split('\n')
      .filter(line => /^Last (7|28) days: /.test(line))
      .map(line => JSON.parse(line.slice(line.indexOf('{'))));
    expect(windows(first?.note)).toMatchObject([
      { deliverables: 2, sourceGroups: 1, inaccessibleSources: 1, subTasks: 3, revisions: 2,
        reassignments: 1, heldForCoordination: 1, assigned: { Alex: 1, Tom: 1 } },
      { deliverables: 4, sourceGroups: 3, inaccessibleSources: 3, subTasks: 3, revisions: 2,
        reassignments: 1, heldForCoordination: 1, assigned: { Alex: 1, Tom: 3 } },
    ]);
    expect(first?.note).not.toContain('private-common-source');
    expect(first?.reviewSamples?.map(sample => sample.title).sort()).toEqual(['Approved before-seven', 'Approved first-28', 'FAQ', 'Report']);
    expect(db.all('SELECT reminder_id FROM daily_review_runs')).toHaveLength(1);

    db.write(() => {
      const source = request(db, 'withdrawn-source');
      const task = createTask(db, johnny, { operationKey: 'withdrawn', title: 'Withdrawn result',
        brief: 'Verify the original request.', assignee: who('Tom'), originMessage: messageRef(source.messageId) });
      cancelTask(db, getTask(db, tenant, task.taskId), employeePrincipal(johnny.employee_id), task, {
        operationKey: 'cancel-withdrawn', reason: 'Owner withdrew the request.', externalEffects: 'unknown',
      }, johnny);
    });
    expect(windows(ownReminders(db, sofia, true)[0]?.note)).toMatchObject([
      { deliverables: 3, completed: 0, cancelled: 1 }, { deliverables: 5, completed: 0, cancelled: 1 },
    ]);

    db.write(() => setUnitHead(db, tenant, space, HUMAN, { operationKey: 'head-change',
      unitId: 'design', expectedUnitRevision: getOrgUnit(db, tenant, 'design').revision, headEmployeeId: 'Johnny' }));
    expireReminders(db);
    expect(ownReminders(db, sofia, true)).toEqual([]);
    expect(() => db.write(() => resolveReminder(db, sofia, { reminderId: first!.reminderId, observedRevision: first!.revision,
      operationKey: 'late-review', decision: 'acknowledge', dailyReview: { disposition: 'no_recommendation' } })))
      .toThrow();

    const [next] = ownReminders(db, johnny, true);
    expect(next?.reminderId).not.toBe(first?.reminderId);
    const completion = { reminderId: next!.reminderId, observedRevision: next!.revision, operationKey: 'complete-review',
      decision: 'acknowledge' as const, dailyReview: { disposition: 'no_recommendation' as const } };
    const result = db.write(() => resolveReminder(db, johnny, completion));
    expect(result.dailyReview).toMatchObject({ localDate: '2026-12-14', disposition: 'no_recommendation' });
    expect(db.write(() => resolveReminder(db, johnny, completion))).toEqual(result);
    expireReminders(db);
    expect(ownReminders(db, johnny, true)).toEqual([]);
    expect(db.all('SELECT status FROM daily_review_runs')).toEqual([{ status: 'completed' }]);

    setTime('2026-12-13T23:00:00Z');
    expireReminders(db);
    expect(ownReminders(db, johnny, true)).toEqual([]);
    setTime('2026-12-15T01:00:00Z');
    expireReminders(db);
    const [missed] = ownReminders(db, johnny, true);
    expect(missed?.note).toContain('Review day: 2026-12-15');
    setTime('2026-12-18T01:00:00Z');
    expireReminders(db);
    const [resumed] = ownReminders(db, johnny, true);
    expect(resumed?.note).toContain('Review day: 2026-12-18');
    expect(ownReminders(db, johnny, true)).toHaveLength(1);
    expect(db.all('SELECT local_date, skipped_days FROM daily_review_runs ORDER BY local_date').slice(1)).toEqual([
      { local_date: '2026-12-15', skipped_days: 0 }, { local_date: '2026-12-18', skipped_days: 3 },
    ]);
  });
});

it('distinguishes malformed personal plans from a missing Chief role and permits a corrected retry', () => {
  withOffice(db => {
    const chief = db.employee(tenant,'Johnny');
    const originMessage = messageRef(db.write(() => request(db,'research')).messageId);
    const plan = {title:'Research',brief:'Prepare scope',assignee:who('Johnny'),originMessage,
      reviewKind:'plan' as const,operationKey:'prepare-research'};
    for (const extra of [{scope:{objects:['market analysis','competitor analysis']}},
      {approval:{taskId:'task',submissionId:'draft',goal:'analysis'}}]) {
      expect(() => db.write(() => createTask(db,chief,{...plan,...extra}))).toThrowError(
        expect.objectContaining({code:'INVALID_INPUT',message:expect.stringContaining('omit scope and approval')}));
    }
    expect(() => db.write(() => createTask(db,chief,{...plan,assignee:who('Tom')}))).toThrowError(
      expect.objectContaining({code:'INVALID_INPUT',message:expect.stringContaining('own employee reference')}));
    expect(() => db.write(() => createTask(db,db.employee(tenant,'Tom'),{
      title:'Unauthorized',brief:'No authority',assignee:who('Tom'),reviewKind:'plan',
      internalOnly:true,operationKey:'unauthorized',
    }))).toThrowError(expect.objectContaining({code:'FORBIDDEN'}));
    expect(db.all('SELECT task_id FROM tasks')).toHaveLength(0);
    const draft=db.write(() => createTask(db,chief,plan));
    expect(db.write(() => createTask(db,chief,plan))).toEqual(draft);
    expect(db.all('SELECT review_kind,assignee_id FROM tasks')).toEqual([{review_kind:'plan',assignee_id:'Johnny'}]);
  });
});

it('requires exact goal coverage and recovers only the missing execution after a lost wake', () => {
  withOffice(db => {
    const chief = db.employee(tenant,'Johnny'), tom = db.employee(tenant,'Tom');
    const originMessage = messageRef(db.write(() => request(db,'april')).messageId);
    const scope = {objects:['I1','I2'],timezone:'Asia/Shanghai',start:'2026-04-01',endExclusive:'2026-05-01'};
    const plan = {title:'Review April',brief:'Plan',assignee:who('Johnny'),originMessage,reviewKind:'plan' as const};
    const task = db.write(() => createTask(db,chief,{...plan,operationKey:'first'}));
    expect(() => db.write(() => createTask(db,chief,{...plan,operationKey:'another'}))).toThrow();
    const root = {title:'April',brief:'Check',assignee:who('Tom'),originMessage};
    expect(() => db.write(() => createTask(db,chief,{...root,operationKey:'early'}))).toThrow();
    const submitted = db.write(() => updateTask(db,chief,task,{kind:'submit_work',operationKey:'submit',
      result:'Review invoices',goals:['table','exceptions'].map(key=>({key,result:key,acceptance:'Cite every invoice',scope}))}));
    const submissionId=submitted.submissionId!;
    const approve={operationKey:'accept',decision:'accept' as const,expectedTaskRevision:submitted.revision,expectedReqVersion:1,submissionId};
    expect(db.write(() => reviewHumanTask(db,tenant,task.taskId,approve)).delivery).toBeNull();
    expect(db.all('SELECT * FROM human_deliveries')).toHaveLength(0);
    const dispatch=(goal:string,operationKey:string) => db.write(() => createTask(db,chief,
      {...root,operationKey,scope,approval:{taskId:task.taskId,submissionId,goal}}));
    const first=dispatch('table','a');
    expect(dispatch('table','again')).toEqual(first);
    expect(pendingGoals(db,tenant).map(g=>g.goal)).toEqual(['exceptions']);
    const next=dispatch('exceptions','b');
    expect(pendingGoals(db,tenant)).toEqual([]);
    for (const invalid of [{...scope,start:'2026-01-01'}, {...scope,objects:['I3']}, undefined]) {
      expect(() => db.write(() => updateTask(db,chief,first,{kind:'update_requirements',operationKey:'expand',
        brief:'More records',reason:'No decision',scope:invalid}))).toThrow();
    }
    expect(getTask(db,tenant,first.taskId).req_version).toBe(1);
    db.write(() => createTask(db,chief,{...plan,operationKey:'second',predecessor:task.taskId,affectedGoals:['exceptions']}));
    expect(() => db.write(() => updateTask(db,tom,next,{kind:'submit_work',result:'bad',operationKey:'still'}))).toThrow();
    db.write(() => updateTask(db,tom,first,{kind:'submit_work',result:'ok',operationKey:'unaffected'}));
  });
});

it('counts true first delegations before windowing and pages tied timestamps without exposing origins', () => {
  withOffice((db,setTime) => {
    const chief = db.employee(tenant,'Johnny'), designer=db.employee(tenant,'Sofia');
    const time=(d:number)=>setTime(new Date(Date.UTC(2026,0,d,4)).toISOString());
    const sources=new Map<number,string>();
    db.write(()=>{
      for(const [day,n,title] of [[1,1,'old'],[80,2,'invoice'],[94,3,'invoice'],[94,3,'FAQ'],
          ...[4,5,6,7,8,9].map(i=>[96,i,'other'] as const),[99,1,'extra']] as const) {
        time(day);
        if(!sources.has(n)) sources.set(n,request(db,'o'+n,'secret'+n).messageId);
        createTask(db,chief,{operationKey:title+n,title,brief:'review',originMessage:messageRef(sources.get(n)!),assignee:who('Tom')});
      }
    });
    time(100);
    const result=queryOrgReviewMetrics(db,designer,{limit:2});
    expect(result.sevenDays).toMatchObject({deliverables:9,activeSourceGroups:8,firstDelegatedSources:7});
    expect(result.twentyEightDays).toMatchObject({deliverables:10,activeSourceGroups:9,firstDelegatedSources:8});
    expect(result.weeks.map(w=>w.deliverables)).toEqual([0,1,0,9]);
    const samples=[...result.samples];
    for(let next=result.next;next;) {
      const page=queryOrgReviewMetrics(db,designer,next);
      samples.push(...page.samples);
      next=page.next;
    }
    expect(new Set(samples.map(r=>r.id)).size).toBe(10);
    expect(samples.slice(0,5).some(r=>r.title==='invoice')).toBe(false);
    expect(samples.filter(r=>r.title==='invoice')).toHaveLength(2);
    for(const id of sources.values()) expect(JSON.stringify(samples)).not.toContain(id);
    expect(db.all('SELECT * FROM daily_review_runs')).toHaveLength(0);
    expect(()=>queryOrgReviewMetrics(db,db.employee(tenant,'Tom'))).toThrow();
  });
});

it('binds formation to one exact proposal and reconciles publication, notice and calibration separately',()=>{
  withOffice(db=>{
    const chief=db.employee(tenant,'Johnny'),sofia=db.employee(tenant,'Sofia'),principal=employeePrincipal('Johnny');
    const governance={actionKind:'create_unit',unitName:'Audit',unitOverview:'Check invoices',parentUnitId:tenant,
      charterBody:'Review receipts.',headName:'Ada',positionName:'Head',positionBrief:'Review receipts.',roleKindId:'router',
      apps:['office']};
    const task=db.write(()=>createTask(db,chief,{operationKey:'evaluate',title:'Evaluate',brief:'Study',
      internalOnly:true,assignee:who('Sofia')}));
    const sub=db.write(()=>updateTask(db,sofia,task,{kind:'submit_work',operationKey:'propose',
      governance:JSON.stringify(governance),result:'Proposal'}));
    const approval={taskId:task.taskId,reqVersion:1,submissionId:sub.submissionId!};
    const read=()=>readStaffingAuthority(db,tenant,space,principal,{approval});
    expect(read).toThrow();
    const decision={kind:'review_work' as const,decision:'accept' as const,operationKey:'approve'};
    expect(()=>db.write(()=>updateTask(db,chief,sub,decision))).toThrow();
    db.write(()=>updateTask(db,chief,sub,{...decision,approveAction:'create_unit'}));
    expect(read()).toMatchObject({creation:governance});
    const binding={tenantId:tenant,employeeId:'Ada',agentId:'agent-Ada',installationId:'office',
      incarnationId:'initial',grantId:'test-grant'};
    const registration={operationKey:'create',approval,unitId:'audit',positionId:'lead',employee:employee('Ada'),
      binding,deferAvailability:true,name:'Audit',overview:governance.unitOverview,roleKindId:'router',
      charterBody:governance.charterBody,positionName:'Head',positionBrief:governance.positionBrief};
    expect(()=>db.write(()=>createUnitWithStaff(db,tenant,space,principal,{...registration,name:'other'}))).toThrow();
    db.write(()=>createUnitWithStaff(db,tenant,space,principal,registration));
    expect(db.installation(tenant,'Ada')).toBeUndefined();
    expect(departmentFollowups(db,tenant)).toEqual([]);
    const publish=()=>db.write(()=>publishStaffingRegistration(db,tenant,space,{operationKey:'create',callerEmployeeId:'Johnny',
      employeeId:'Ada',agentId:'agent-Ada',unitId:'audit',positionId:'lead',binding,approvedApps:['office']}));
    publish();
    expect(departmentFollowups(db,tenant)[0].missing).toEqual(['notice','cobuild']);
    const step=(name:'notice'|'cobuild')=>db.write(()=>followDepartment(db,chief,'audit',name));
    const notice=step('notice');
    publish();
    expect(step('notice')).toEqual(notice);
    expect(departmentFollowups(db,tenant)[0].missing).toEqual(['cobuild']);
    expect(step('cobuild')).toEqual(step('cobuild'));
    expect(departmentFollowups(db,tenant)).toEqual([]);
    expect(db.all("SELECT task_id FROM tasks WHERE assigned_unit_id='audit'")).toHaveLength(1);
  });
});

it('retires two singleton positions together, rolling back both on stale destination or second move failure',()=>{
  withOffice(db=>{
    const chief=db.employee(tenant,'Johnny'),designer=db.employee(tenant,'Sofia');
    db.write(()=>{
      createUnitWithStaff(db,tenant,space,HUMAN,{operationKey:'finance',unitId:'finance',name:'Finance',charterBody:'Review',
        positionId:'head',positionName:'Head',positionBrief:'Review',employee:employee('Alex')});
      addPositionWithStaff(db,tenant,space,HUMAN,{operationKey:'audit',unitId:'finance',positionId:'auditor',name:'Auditor',
        brief:'Audit',employee:employee('David')});
      addPositionWithStaff(db,tenant,space,HUMAN,{operationKey:'target',unitId:'rapid',positionId:'second',name:'Analyst',
        brief:'Analyze',employee:employee('Bob')});
      for(const id of ['Alex','David','Bob']) install(db,id);
    });
    const placements=['Alex','David'].map((id,i)=>{
      const sourcePositionId=i?'auditor':'head', targetPositionId=i?'second':'worker';
      const confirm=db.write(()=>createTask(db,chief,{operationKey:'transfer'+id,title:'Decision',brief:'Placement',internalOnly:true,
        assignee:who('Alex')}));
      const submission=db.write(()=>updateTask(db,db.employee(tenant,'Alex'),confirm,{kind:'submit_work',result:'Confirmed',
        operationKey:'confirm'+id,links:[who(id),unitRef('finance'),unitRef('rapid')]}));
      const accepted=db.write(()=>updateTask(db,chief,submission,{kind:'review_work',operationKey:'agree'+id,decision:'accept'}));
      return {employeeId:id,revision:1,sourcePositionId,sourceRevision:1,targetPositionId,targetRevision:1,
        evidence:{kind:'lca_decision',decisionTaskId:confirm.taskId,expectedDecisionTaskRevision:accepted.revision,reason:'Confirmed'}};
    });
    const root=db.write(()=>createTask(db,chief,{operationKey:'merge',title:'Consider retirement',brief:'Assess',internalOnly:true,assignee:who('Sofia')}));
    const approved=db.write(()=>updateTask(db,designer,root,{kind:'submit_work',result:'Evidence',operationKey:'merge-plan',
      governance:JSON.stringify({actionKind:'retire_unit',targetUnitId:'finance',placements})}));
    db.write(()=>updateTask(db,chief,approved,{kind:'review_work',decision:'accept',approveAction:'retire_unit',operationKey:'approve'}));
    const run=(step:'pause'|'resume'|'retire',operationKey:string)=>db.write(()=>retireUnit(db,chief,
      {taskId:root.taskId,reqVersion:1,submissionId:approved.submissionId!,step,operationKey}));
    run('pause','first'); run('resume','restore'); run('pause','again');
    const unchanged=()=>{
      expect(db.employee(tenant,'Alex').position_id).toBe('head');
      expect(db.employee(tenant,'David').position_id).toBe('auditor');
      expect(getOrgUnit(db,tenant,'finance')).toMatchObject({active:1,accepting_work:0});
    };
    db.write(()=>db.run("UPDATE positions SET revision=2 WHERE position_id='second'"));
    expect(()=>run('retire','batch')).toThrow(); unchanged();
    db.write(()=>{
      db.run("UPDATE positions SET revision=1 WHERE position_id='second'");
      db.run("CREATE TRIGGER fail_move BEFORE UPDATE OF position_id ON employees WHEN OLD.employee_id='David' BEGIN SELECT RAISE(ABORT,'injected'); END");
    });
    expect(()=>run('retire','batch')).toThrow('injected'); unchanged();
    db.write(()=>db.run("DROP TRIGGER fail_move"));
    expect(run('retire','batch')).toEqual(run('retire','batch'));
    expect(getOrgUnit(db,tenant,'finance',false).active).toBe(0);
    expect(db.employee(tenant,'Alex').position_id).toBe('worker');
    expect(db.employee(tenant,'David').position_id).toBe('second');
    expect(db.all("SELECT * FROM positions WHERE active=1 AND unit_id='finance'")).toHaveLength(0);
  });
});

it.each([false, true])('requires a new explicit Owner decision for accepted but unsent results (stop=%s)', stop => {
  withOffice(db => {
    const chief = db.employee(tenant, 'Johnny'), tom = db.employee(tenant, 'Tom');
    const original = db.write(() => request(db, 'review-prior-result'));
    const originMessage = messageRef(original.messageId);
    const base = { title: 'Review invoices', brief: 'Plan', assignee: who('Johnny'), originMessage, reviewKind: 'plan' as const };
    const goal = { key: 'one', result: 'Report', acceptance: 'Cite invoice', scope: { objects: ['invoice'] } };
    const approve = (draft: ReturnType<typeof updateTask>) => db.write(() => reviewHumanTask(db, tenant, draft.taskId, {
      decision: 'accept', operationKey: 'approve-' + draft.taskId, expectedTaskRevision: draft.revision,
      expectedReqVersion: draft.reqVersion, submissionId: draft.submissionId!,
    }));
    const plan = db.write(() => createTask(db, chief, { ...base, operationKey: 'first' }));
    const draft = db.write(() => updateTask(db, chief, plan, { kind: 'submit_work', operationKey: 'first-plan',
      result: 'Check invoice', goals: [goal] }));
    approve(draft);
    const root = db.write(() => createTask(db, chief, { title: 'Invoice', brief: 'Check', assignee: who('Tom'),
      originMessage, operationKey: 'dispatch', scope: goal.scope,
      approval: { taskId: draft.taskId, submissionId: draft.submissionId!, goal: goal.key } }));
    const result = db.write(() => updateTask(db, tom, root, { kind: 'submit_work', operationKey: 'submit', result: 'Invoice OK' }));
    db.write(() => updateTask(db, chief, result, { kind: 'review_work', operationKey: 'verify', decision: 'accept' }));
    const second = db.write(() => createTask(db, chief, { ...base, predecessor: plan.taskId, affectedGoals: ['one'], operationKey: 'next' }));
    const current = () => getTask(db, tenant, root.taskId);
    expect(executionAllowed(db, current())).toBe(false);
    const submit = { kind: 'submit_work' as const, operationKey: 'revise-plan', result: 'Consider the prior result' };
    expect(() => db.write(() => updateTask(db, chief, second, { ...submit, goals: [goal] }))).toThrow();
    const decision = db.write(() => updateTask(db, chief, second, { ...submit,
      goals: [{ ...goal, existingTaskId: root.taskId, stop }] }));
    approve(decision);
    expect(executionAllowed(db, current())).toBe(!stop);
    expect(current().delivery_stopped_by).toBe(stop ? decision.submissionId : null);
    expect(db.all('SELECT * FROM human_deliveries')).toHaveLength(0);
    expect(pendingGoals(db, tenant)).toEqual([]);
    const send = () => db.write(() => sendAgentMessage(db, chief, original.conversationId, original.seq, {
      operationKey: 'formal', content: 'Invoice OK', requestAttention: false, deliveryFor: taskRef(root.taskId),
    }));
    if (stop) expect(send).toThrow();
    else send();
    expect(db.all('SELECT * FROM human_deliveries')).toHaveLength(stop ? 0 : 1);
  });
});

it('requires Owner adjudication of the company charter even after an affirmative design review', () => {
  withOffice(db => {
    const chief = db.employee(tenant, 'Johnny'), designer = db.employee(tenant, 'Sofia');
    const view = () => unitCharter(db, tenant, tenant, null);
    db.write(() => changeUnitCharter(db, tenant, tenant, chief, {
      kind: 'propose', operationKey: 'propose-root', expectedCharterVersion: view().charterVersion, body: 'Proposed scope',
    }));
    const first = view().proposal!;
    db.write(() => changeUnitCharter(db, tenant, tenant, designer, {
      kind: 'review', operationKey: 'review-root', proposalId: first.id, expectedRevision: first.revision,
      verdict: 'approve', comment: 'Reviewed',
    }));
    const second = view().proposal!;
    const decision = { kind: 'decide' as const, decision: 'approve' as const, operationKey: 'decide-root',
      proposalId: second.id, expectedRevision: second.revision, expectedImpact: second.impact!.token, reason: 'Approved' };
    expect(() => db.write(() => changeUnitCharter(db, tenant, tenant, chief, decision))).toThrow();
    db.write(() => changeUnitCharter(db, tenant, tenant, null, decision));
    expect(view().body).toBe('Proposed scope');
  });
});
