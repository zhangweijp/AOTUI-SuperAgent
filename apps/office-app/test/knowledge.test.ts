import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { officeViews } from '../src/app/views.js';
import { initialCompany } from './fixtures/company.js';
import type { OfficeWorkerBinding } from '../src/contracts.js';
import { createReminder, expireReminders } from '../src/service/calendar.js';
import { HUMAN, iso, OfficeDb } from '../src/service/database.js';
import { changeKnowledge, currentKnowledgeNotice, listOwnerPublishedKnowledge, publishCompanyKnowledge, readKnowledge,
  readOwnerPublishedKnowledge, submitKnowledge, visibleKnowledge } from '../src/service/knowledge.js';
import { addEmployeeToPosition, addPositionWithStaff, getOrgUnit, provisionTenant, setUnitHead } from '../src/service/organization.js';
import { createTask } from '../src/service/tasks.js';

const start = Date.parse('2040-02-14T10:00:00Z');
const route = (tenantId: string, employeeId: string): OfficeWorkerBinding => ({
  tenantId, employeeId, agentId: tenantId + '-' + employeeId, installationId: 'office',
  incarnationId: 'initial', grantId: tenantId + '-' + employeeId + '-grant',
});
function fixtureEmployee(tenantId: string, employeeId: string) {
  return { employeeId, agentId: route(tenantId, employeeId).agentId, name: employeeId, profile: '' };
}

function seed(db: OfficeDb, tenantId: string) {
  const [head, designer, executor] = ['chief', 'department_router', 'executor'].map(id => fixtureEmployee(tenantId, id));
  db.write(() => {
    provisionTenant(db, 'space', initialCompany({ tenantId, name: 'Test Company', overview: '' },
      head!, designer!, executor!, { designUnitId: 'elsewhere', rapidUnitId: 'team' }));
    setUnitHead(db, tenantId, 'space', HUMAN, { operationKey: 'appoint-reviewer', unitId: 'team',
      headEmployeeId: designer!.employeeId, expectedUnitRevision: getOrgUnit(db, tenantId, 'team').revision });
    for (const person of [head!, designer!, executor!]) db.configureInstallation(route(tenantId, person.employeeId));
  });
}

function addPeer(db: OfficeDb) {
  addEmployeeToPosition(db, 'company', 'space', HUMAN, { operationKey: 'add-peer', positionId: 'rapid-position',
    employee: fixtureEmployee('company', 'peer') });
}

function addOutsider(db: OfficeDb) {
  addPositionWithStaff(db, 'company', 'space', HUMAN, { operationKey: 'add-outsider', unitId: 'elsewhere',
    positionId: 'outside-position', name: 'Outside position', brief: 'Work in the other unit.',
    employee: fixtureEmployee('company', 'outsider') });
}

async function scratch(run: (path: string) => void | Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'office-knowledge-'));
  try { await run(join(dir, 'synthetic.sqlite')); } finally { await rm(dir, { recursive: true, force: true }); }
}
const version = (db: OfficeDb) => db.get('PRAGMA user_version');
const table = (db: OfficeDb, name: string) => db.get<{ name: string }>('SELECT name FROM sqlite_schema WHERE type = ? AND name = ?', 'table', name);
const rows = (db: OfficeDb) => db.all("SELECT * FROM outbox ORDER BY request_id");
const knowledgeNotices = (db: OfficeDb) => db.all<{ employee_id: string; subject_revision: number; request_id: string }>(
  "SELECT employee_id, subject_revision, request_id FROM outbox WHERE subject_type = 'knowledge' ORDER BY subject_revision");

it('lets only the personal owner delete a current item and preserves the independently shared copy', async () => {
  await scratch(path => {
    const open = () => new OfficeDb(path, () => start, false, true);
    let db = open();
    try {
      seed(db, 'company');
      seed(db, 'foreign');
      const authorship = () => db.employee('company', 'executor');
      const owner = authorship(), reviewer = db.employee('company', 'department_router');
      const draft = {
        operationKey: 'private', scope: 'personal', title: 'Private calculation', body: 'Approved excerpt.',
      } as const;
      const original = db.write(() => submitKnowledge(db, owner, draft));
      const first = { knowledgeId: original.knowledgeId, revision: original.revision };
      expect(readKnowledge(db, owner, original.knowledgeId).canDelete).toBe(true);
      const shared = db.write(() => changeKnowledge(db, owner, first, {
        kind: 'share_to_unit', operationKey: 'share', unit: { entity_type: 'org_unit', id: 'team' },
      }));
      if (!('knowledgeId' in shared)) throw new Error('Expected a new organization copy.');
      expect(readKnowledge(db, reviewer, shared.knowledgeId).canDelete).toBe(false);
      const edited = db.write(() => changeKnowledge(db, owner, first, {
        kind: 'edit', operationKey: 'edit', oldText: 'Approved excerpt.', newText: 'New private calculation.',
      }));
      const current = { knowledgeId: original.knowledgeId, revision: edited.revision };
      const remove = { kind: 'delete_personal', operationKey: 'delete' } as const;
      const deny = expect.objectContaining({ code: 'NOT_FOUND' });
      expect(() => db.write(() => changeKnowledge(db, reviewer, current, remove))).toThrow(deny);
      expect(() => db.write(() => changeKnowledge(db, db.employee('foreign', 'executor'), current, remove))).toThrow(deny);
      expect(() => db.write(() => changeKnowledge(db, owner, shared, remove))).toThrow(deny);
      expect(() => db.write(() => changeKnowledge(db, owner, first, remove))).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
      expect(readKnowledge(db, owner, original.knowledgeId).body).toBe('New private calculation.');

      const notices = knowledgeNotices(db);
      const deleted = db.write(() => changeKnowledge(db, owner, current, remove));
      expect(deleted).toEqual({ deletedKnowledgeId: original.knowledgeId, revision: current.revision + 1 });
      db.close();
      db = open();
      expect(db.write(() => changeKnowledge(db, authorship(), current, remove))).toEqual(deleted);
      expect(() => db.write(() => changeKnowledge(db, authorship(), first, remove)))
        .toThrow(expect.objectContaining({ code: 'OPERATION_KEY_CONFLICT' }));
      expect(() => db.write(() => submitKnowledge(db, authorship(), draft))).toThrow(deny);
      expect(() => readKnowledge(db, authorship(), original.knowledgeId)).toThrow(deny);
      expect(db.all('SELECT version FROM knowledge_versions WHERE tenant_id = ? AND knowledge_id = ?', 'company', original.knowledgeId)).toEqual([]);
      expect(readKnowledge(db, db.employee('company', 'department_router'), shared.knowledgeId).body).toBe('Approved excerpt.');
      expect(knowledgeNotices(db)).toEqual(notices);
      expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
    } finally { db.close(); }
  });
});

it('keeps acknowledgment and publication facts when enabling Calendar and Knowledge in one v20 space', async () => {
  await scratch(path => {
    let now = start;
    const open = (calendar = false, knowledge = false) => new OfficeDb(path, () => now, calendar, knowledge);
    let db = open();
    seed(db, 'company');
    expect(version(db)).toEqual({ user_version: 21 });
    expect(table(db, 'reminders')).toEqual({ name: 'reminders' });
    expect(table(db, 'knowledge')).toEqual({ name: 'knowledge' });
    expect(visibleKnowledge(db, db.employee('company', 'executor'), false)).toEqual([]);
    db.write(() => {
      db.enqueue('company', 'chief', 'message', 'current');
      db.run("UPDATE outbox SET accepted_at = ?, handed_off_at = ? WHERE subject_id = 'current'", now, now + 1);
    });
    db.close();

    db = open(true, true);
    const reminder = db.write(() => createReminder(db, db.employee('company', 'executor'), {
      operationKey: 'calendar', triggerAt: iso(start + 100), note: 'Existing original reminder',
    }));
    const working = db.write(() => submitKnowledge(db, db.employee('company', 'executor'), {
      operationKey: 'knowledge', title: 'Knowledge installation', body: 'Original working draft',
    }));
    now += 100;
    expireReminders(db);
    db.write(() => db.run('UPDATE outbox SET accepted_at = ? WHERE subject_id = ?', now, reminder.reminderId));
    const before = rows(db);
    db.close();
    db = open();
    expect(rows(db)).toEqual(before);
    expect(visibleKnowledge(db, db.employee('company', 'executor'), false)).toEqual([]);
    db.close();
    db = open(true, true);
    try {
      expect(version(db)).toEqual({ user_version: 21 });
      expect(rows(db)).toEqual(before);
      expect(db.get('SELECT status FROM reminders WHERE reminder_id = ?', reminder.reminderId)).toEqual({ status: 'due' });
      expect(readKnowledge(db, db.employee('company', 'executor'), working.knowledgeId).body).toBe('Original working draft');
      expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
    } finally { db.close(); }
  });
});

it('keeps a complete draft private, returns and explicitly resubmits once, and publishes immutable v1 to its current department', async () => {
  await scratch(path => {
    const db = new OfficeDb(path, () => start, false, true);
    try {
      seed(db, 'company');
      seed(db, 'foreign');
      db.write(() => {
        addPeer(db);
        addOutsider(db);
      });
      const employee = (id: string) => db.employee('company', id);
      const author = employee('executor'), chief = employee('chief'), reviewer = employee('department_router'), peer = employee('peer');
      const sourceTask = db.write(() => createTask(db, chief, { operationKey: 'source', title: 'Approved invoice evidence',
        brief: 'Review actual documents.', internalOnly: true, assignedUnit: {entity_type:'org_unit',id:'team'}, assignee: { entity_type: 'employee', id: reviewer.employee_id } }));
      const source = [{ entity_type: 'task', id: sourceTask.taskId }] as const;
      const proposal = { operationKey: 'sop', title: 'Invoice checks', body: 'Check quantity.', sourceTasks: source };
      const submitted = db.write(() => submitKnowledge(db, author, proposal));
      const id = submitted.knowledgeId;
      const change = (actor: typeof author, revision: number, command: Parameters<typeof changeKnowledge>[3]) =>
        db.write(() => changeKnowledge(db, actor, { knowledgeId: id, revision }, command));
      expect(db.write(() => submitKnowledge(db, author, proposal))).toEqual(submitted);
      expect(readKnowledge(db, reviewer, id)).toMatchObject({ title: proposal.title, body: proposal.body, sourceTasks: source, canReview: true });
      for (const outsider of [peer, chief, employee('outsider'), db.employee('foreign', 'executor')]) {
        expect(visibleKnowledge(db, outsider, false)).toEqual([]);
        expect(() => readKnowledge(db, outsider, id)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      }
      expect(() => change(author, 1, { kind: 'review', decision: 'publish', operationKey: 'self-publish' }))
        .toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      expect(() => db.write(() => submitKnowledge(db, db.employee('foreign', 'executor'), proposal)))
        .toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      expect(knowledgeNotices(db)).toEqual([expect.objectContaining({ employee_id: 'department_router', subject_revision: 1 })]);
      expect(currentKnowledgeNotice(db, reviewer, id, 1)).toBe(true);

      const revise = { kind: 'review', decision: 'revise', feedback: 'Include the unit price.', operationKey: 'revise' } as const;
      expect(change(reviewer, 1, revise)).toMatchObject({ revision: 2, status: 'revision_requested' });
      expect(readKnowledge(db, author, id)).toMatchObject({ feedback: revise.feedback, canEdit: true, canSubmit: true, canReview: false });
      expect(currentKnowledgeNotice(db, author, id, 2)).toBe(true);
      expect(currentKnowledgeNotice(db, reviewer, id, 1)).toBe(false);
      const edit = { kind: 'edit', oldText: 'quantity', newText: 'quantity and unit price', operationKey: 'edit' } as const;
      expect(change(author, 2, edit)).toMatchObject({ revision: 3, status: 'revision_requested' });
      expect(() => change(author, 2, { ...edit, operationKey: 'concurrent-old-revision' }))
        .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
      expect(knowledgeNotices(db)).toHaveLength(2);
      expect(change(author, 3, { kind: 'submit_for_review', operationKey: 'resubmit' }))
        .toMatchObject({ revision: 4, status: 'pending_review' });
      expect(currentKnowledgeNotice(db, reviewer, id, 1)).toBe(false);
      expect(currentKnowledgeNotice(db, reviewer, id, 4)).toBe(true);
      expect(() => change(reviewer, 1, { kind: 'review', decision: 'publish', operationKey: 'stale-approval' }))
        .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
      expect(() => change(reviewer, 4, { kind: 'review', decision: 'publish', audience: 'company', operationKey: 'company' } as unknown as Parameters<typeof changeKnowledge>[3]))
        .toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
      const publish = { kind: 'review', decision: 'publish', operationKey: 'publish' } as const;
      const accepted = change(reviewer, 4, publish);
      expect(accepted).toMatchObject({ revision: 5, status: 'published', publishedVersion: 1 });
      expect(change(reviewer, 4, publish)).toEqual(accepted);
      expect(readKnowledge(db, peer, id)).toMatchObject({ body: 'Check quantity and unit price.', sourceTasks: source, canReview: false, canEdit: false });
      expect(readKnowledge(db, peer, id)).not.toHaveProperty('feedback');
      expect(readKnowledge(db, author, id).canEdit).toBe(true);
      expect(() => change(peer, 5, { ...edit, operationKey: 'peer-cannot-edit' }))
        .toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      for (const outsider of [chief, employee('outsider'), db.employee('foreign', 'executor')])
        expect(() => readKnowledge(db, outsider, id)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      expect(db.all('SELECT version, reviewer_id, body FROM knowledge_versions WHERE knowledge_id = ?', id))
        .toEqual([{ version: 1, reviewer_id: reviewer.employee_id, body: 'Check quantity and unit price.' }]);
      expect(knowledgeNotices(db).map(row => [row.employee_id, row.subject_revision]))
        .toEqual([['department_router', 1], ['executor', 2], ['department_router', 4]]);
      expect(currentKnowledgeNotice(db, reviewer, id, 4)).toBe(false);

      const before = db.all('SELECT * FROM knowledge');
      db.write(() => db.revokeInstallation(route('company', 'department_router')));
      expect(() => db.write(() => submitKnowledge(db, author, { ...proposal, operationKey: 'unroutable' })))
        .toThrow(expect.objectContaining({ code: 'INSTALLATION_UNAVAILABLE' }));
      expect(db.all('SELECT * FROM knowledge')).toEqual(before);
      expect(db.receipt('company', 'employee:executor', 'unroutable')).toBeUndefined();
    } finally { db.close(); }
  });
});

it('rejects a simulated v7 publication space without modifying its bytes or notice', async () => {
  await scratch(async path => {
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE knowledge_versions(version INTEGER, body TEXT);
      CREATE TABLE outbox(request_id TEXT, accepted_at INTEGER);
      INSERT INTO knowledge_versions VALUES (1, 'Original v1 bytes');
      INSERT INTO outbox VALUES ('original-notice', 25);
      PRAGMA user_version = 7;`);
    old.close();
    const original = await readFile(path);
    expect(() => new OfficeDb(path, () => start, true, true)).toThrow(expect.objectContaining({ code: 'OFFICE_SCHEMA_VERSION' }));
    expect(await readFile(path)).toEqual(original);
  });
});

it('keeps ordinary published reads and permissions stable through a private v2 working revision', async () => {
  await scratch(path => {
    const db = new OfficeDb(path, () => start, false, true);
    try {
      seed(db, 'company');
      db.write(() => addPeer(db));
      const author = db.employee('company', 'executor'), reviewer = db.employee('company', 'department_router'), peer = db.employee('company', 'peer');
      const { knowledgeId } = db.write(() => submitKnowledge(db, author, { operationKey: 'sop', title: 'Procedure', body: 'Use the original terms.' }));
      const change = (actor: typeof author, revision: number, command: Parameters<typeof changeKnowledge>[3]) =>
        db.write(() => changeKnowledge(db, actor, { knowledgeId, revision }, command));
      change(reviewer, 1, { kind: 'review', decision: 'publish', operationKey: 'v1' });
      const old = readKnowledge(db, peer, knowledgeId), peerWatermark = peer.home_projection_seq + 1, firstNotice = knowledgeNotices(db);
      const noop = { kind: 'edit', oldText: 'original', newText: 'original', operationKey: 'noop' } as const;
      expect(change(author, 2, noop)).toMatchObject({ status: 'published', revision: 2 });
      const firstEdit = { ...noop, newText: 'new private draft', operationKey: 'start' };
      expect(change(author, 2, firstEdit)).toMatchObject({ status: 'draft', revision: 3, publishedVersion: 1 });
      expect(() => change(author, 2, { ...firstEdit, operationKey: 'would-make-second-draft' }))
        .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
      expect(knowledgeNotices(db)).toEqual(firstNotice);
      expect(db.employee('company', 'peer').home_projection_seq).toBe(peerWatermark);
      expect(readKnowledge(db, peer, knowledgeId)).toEqual(old);
      change(author, 3, { kind: 'submit_for_review', operationKey: 'send-v2' });
      expect(readKnowledge(db, peer, knowledgeId)).toEqual(old);
      change(reviewer, 4, { kind: 'review', decision: 'publish', operationKey: 'v2' });
      expect(readKnowledge(db, peer, knowledgeId)).toMatchObject({ revision: 5, status: 'published', publishedVersion: 2, body: 'Use the new private draft terms.' });
      expect(db.all('SELECT version,publication_revision,body FROM knowledge_versions ORDER BY version')).toEqual([
        { version: 1, publication_revision: 2, body: 'Use the original terms.' }, { version: 2, publication_revision: 5, body: 'Use the new private draft terms.' },
      ]);
      db.write(() => {
        addOutsider(db);
        db.run("UPDATE employees SET position_id = 'outside-position' WHERE tenant_id = 'company' AND employee_id = 'executor'");
      });
      expect(() => change(db.employee('company', 'executor'), 2, firstEdit)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    } finally { db.close(); }
  });
});

it('registers only the requested E1 View, Tool, and entity kinds in all four feature combinations', () => {
  const noop = async () => ({ success: true as const });
  for (const [calendar, knowledge] of [[false, false], [true, false], [false, true], [true, true]] as const) {
    const views = officeViews(calendar, {
      search: noop, loadSearch: noop, closeSearch: noop, open: noop, openDm: noop, close: noop, loadMessages: noop, execute: noop,
    }, knowledge).types;
    const home = views.find(view => view.name === 'Home');
    expect(home && 'tools' in home && 'submit_knowledge' in home.tools).toBe(knowledge);
    expect(home && 'tools' in home && 'create_reminder' in home.tools).toBe(calendar);
    const schema = home && 'tools' in home ? JSON.stringify(home.tools.search?.inputSchema) : '';
    expect(schema.includes('"knowledge"')).toBe(knowledge);
    expect(schema.includes('"reminder"')).toBe(calendar);
    const detail = home && 'tools' in home ? JSON.stringify(home.tools.open_detail?.inputSchema) : '';
    expect(detail).toContain('include target in refSlots');
    expect(views.some(view => view.name === 'KnowledgeDetail')).toBe(knowledge);
  }
});

it('releases exactly an Owner-inspected settled version across the tenant, never private drafts or new department-only versions', async () => {
  await scratch(path => {
    const db = new OfficeDb(path, () => start, false, true);
    try {
      seed(db, 'company');
      seed(db, 'foreign');
      db.write(() => {
        addOutsider(db);
      });
      const actor = (id: string) => db.employee('company', id);
      const author = actor('executor'), reviewer = actor('department_router'), chief = actor('chief'), outsider = actor('outsider');
      const foreign = db.employee('foreign', 'chief');
      const sourceTask = db.write(() => createTask(db, chief, { operationKey: 'source', title: 'Shared source',
        brief: 'Review synthetic source.', internalOnly: true, assignedUnit: {entity_type:'org_unit',id:'team'}, assignee: { entity_type: 'employee', id: reviewer.employee_id } }));
      const source = [{ entity_type: 'task', id: sourceTask.taskId }] as const;
      const { knowledgeId } = db.write(() => submitKnowledge(db, author,
        { operationKey: 'procedure', title: 'Invoice inspection', body: 'Department-approved text only.', sourceTasks: source }));
      const change = (who: typeof author, revision: number, command: Parameters<typeof changeKnowledge>[3]) =>
        db.write(() => changeKnowledge(db, who, { knowledgeId, revision }, command));
      const preview = () => readOwnerPublishedKnowledge(db, 'company', 'space', knowledgeId);
      const list = () => listOwnerPublishedKnowledge(db, 'company', 'space');
      const release = (input: Parameters<typeof publishCompanyKnowledge>[4]) =>
        db.write(() => publishCompanyKnowledge(db, 'company', 'space', knowledgeId, input));
      const deny = expect.objectContaining({ code: 'NOT_FOUND', message: 'The requested object is unavailable.' });
      expect(list()).toEqual({ items: [], nextCursor: null });
      expect(() => preview()).toThrow(deny);
      expect(() => release({ operationKey: 'no-private-draft', expectedRevision: 1, publishedVersion: 1 })).toThrow(deny);
      expect(db.receipt('company', 'human', 'no-private-draft')).toBeUndefined();
      expect(() => change(reviewer, 1, { kind: 'review', decision: 'publish', audience: 'company', operationKey: 'not-a-company-reviewer' } as unknown as Parameters<typeof changeKnowledge>[3]))
        .toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
      const department = { kind: 'review', decision: 'publish', operationKey: 'dept-v1' } as const;
      expect(change(reviewer, 1, department)).toMatchObject({ revision: 2, publishedVersion: 1 });
      const exact = preview();
      expect(exact).toEqual({ knowledgeId, title: 'Invoice inspection', departmentId: 'team', publishedVersion: 1,
        audience: 'department', revision: 2, body: 'Department-approved text only.', sourceTasks: source, publishedAt: iso(start) });
      expect(list()).toEqual({ items: [{ knowledgeId, title: 'Invoice inspection', departmentId: 'team',
        publishedVersion: 1, audience: 'department' }], nextCursor: null });
      expect(listOwnerPublishedKnowledge(db, 'company', 'space', { limit: 1, cursor: knowledgeId }).items).toEqual([]);
      expect(() => readOwnerPublishedKnowledge(db, 'foreign', 'space', knowledgeId)).toThrow(deny);
      expect(() => readOwnerPublishedKnowledge(db, 'company', 'other-host-space', knowledgeId)).toThrow(deny);
      for (const who of [chief, outsider, foreign]) expect(() => readKnowledge(db, who, knowledgeId)).toThrow(deny);
      const request = { operationKey: 'owner-release', expectedRevision: exact.revision, publishedVersion: exact.publishedVersion };
      const notices = rows(db), immutableV1 = db.all('SELECT version, body, source_tasks, reviewer_id, publication_revision FROM knowledge_versions');
      const outsiderHome = actor('outsider').home_projection_seq, foreignHome = db.employee('foreign', 'chief').home_projection_seq;
      expect(() => release({ ...request, expectedRevision: 1 })).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
      expect(() => release({ ...request, publishedVersion: 2 })).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
      expect(version(db)).toEqual({ user_version: 21 });
      expect(db.receipt('company', 'human', request.operationKey)).toBeUndefined();
      const approved = release(request);
      expect(approved).toEqual({ knowledgeId, publishedVersion: 1, revision: 3, audience: 'company' });
      expect(release(request)).toEqual(approved);
      expect(() => release({ ...request, publishedVersion: 2 })).toThrow(expect.objectContaining({ code: 'OPERATION_KEY_CONFLICT' }));
      expect(preview().audience).toBe('company');
      expect(db.all('SELECT version, body, source_tasks, reviewer_id, publication_revision FROM knowledge_versions')).toEqual(immutableV1);
      expect(rows(db)).toEqual(notices);
      expect(actor('outsider').home_projection_seq).toBe(outsiderHome + 1);
      expect(db.employee('foreign', 'chief').home_projection_seq).toBe(foreignHome);
      expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
      for (const who of [chief, outsider]) {
        expect(readKnowledge(db, who, knowledgeId)).toMatchObject({ body: exact.body, sourceTasks: source,
          revision: exact.revision, audience: 'company', canEdit: false, canReview: false, canSubmit: false });
        expect(visibleKnowledge(db, who, false).map(item => item.knowledgeId)).toEqual([knowledgeId]);
        expect(visibleKnowledge(db, who, true)).toEqual([]);
        expect(visibleKnowledge(db, who, false, false)).toEqual([]);
      }
      expect(visibleKnowledge(db, foreign, false)).toEqual([]);
      expect(() => readKnowledge(db, foreign, knowledgeId)).toThrow(deny);
      expect(readKnowledge(db, author, knowledgeId).revision).toBe(3);

      const firstEdit = change(author, 3, { kind: 'edit', oldText: 'Department-approved', newText: 'Unapproved private draft',
        operationKey: 'prepare-v2' });
      expect(firstEdit).toMatchObject({ revision: 4, status: 'draft' });
      expect(readKnowledge(db, outsider, knowledgeId)).toMatchObject({ body: exact.body, audience: 'company', revision: exact.revision });
      expect(list().items).toEqual([]);
      expect(() => preview()).toThrow(deny);
      change(author, 4, { kind: 'submit_for_review', operationKey: 'submit-v2' });
      expect(currentKnowledgeNotice(db, reviewer, knowledgeId, 5)).toBe(true);
      const replacement = change(reviewer, 5, { ...department, operationKey: 'dept-v2' });
      expect(replacement).toMatchObject({ revision: 6, publishedVersion: 2 });
      expect(readKnowledge(db, outsider, knowledgeId)).toMatchObject({ publishedVersion: 1, body: exact.body, audience: 'company' });
      expect(visibleKnowledge(db, chief, false).map(item => item.knowledgeId)).toEqual([knowledgeId]);
      expect(actor('outsider').home_projection_seq).toBe(outsiderHome + 1);
      expect(release(request)).toEqual(approved);
      expect(preview()).toMatchObject({ audience: 'department', publishedVersion: 2 });
      // A synthetic corrupted legacy source fails closed; none of its title, body, or Ref reaches other departments.
      db.write(() => db.run("UPDATE knowledge_versions SET source_tasks=? WHERE tenant_id='company' AND knowledge_id=? AND version=2",
        JSON.stringify([{ entity_type: 'task', id: 'nonexisting-current-source' }]), knowledgeId));
      expect(() => preview()).toThrow(deny);
      expect(() => release({ operationKey: 'bad-sources', expectedRevision: 6, publishedVersion: 2 })).toThrow(deny);
      expect(db.receipt('company', 'human', 'bad-sources')).toBeUndefined();
      expect(db.all('SELECT version, body, source_tasks, reviewer_id, publication_revision FROM knowledge_versions WHERE version=1')).toEqual(immutableV1);
    } finally { db.close(); }
    const reopened = new OfficeDb(path, () => start, false, true);
    try { expect(reopened.get('SELECT company_version FROM knowledge')).toEqual({ company_version: 1 }); }
    finally { reopened.close(); }
  });
});
