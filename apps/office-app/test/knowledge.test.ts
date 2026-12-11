import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { officeViews } from '../dist/app/views.js';
import type { OfficeWorkerBinding, ProvisionTenantInput } from '../src/contracts.js';
import { createReminder, expireReminders } from '../src/service/calendar.js';
import { iso, OfficeDb } from '../src/service/database.js';
import { changeKnowledge, currentKnowledgeNotice, readKnowledge, submitKnowledge, visibleKnowledge } from '../src/service/knowledge.js';
import { addExecutor, provisionTenant } from '../src/service/organization.js';
import { createTask } from '../src/service/tasks.js';

const start = Date.parse('2040-02-14T10:00:00Z');
const route = (tenantId: string, employeeId: string): OfficeWorkerBinding => ({
  tenantId, employeeId, agentId: tenantId + '-' + employeeId, installationId: 'office',
  incarnationId: 'initial', grantId: tenantId + '-' + employeeId + '-grant',
});
function seed(db: OfficeDb, tenantId: string) {
  const employees = ['chief', 'department_router', 'executor'].map((role, index) => ({
    role: role as ProvisionTenantInput['employees'][number]['role'], employeeId: role, name: role,
    agentId: route(tenantId, role).agentId, departmentId: index === 0 ? null : 'team', profile: '',
  }));
  db.write(() => {
    provisionTenant(db, 'space', { operationKey: 'provision', tenant: { tenantId, name: 'Test Company', overview: '' },
      department: { departmentId: 'team', name: 'Test Team', overview: '' }, employees });
    for (const { employeeId } of employees) db.configureInstallation(route(tenantId, employeeId));
  });
}
async function scratch(run: (path: string) => void) {
  const dir = await mkdtemp(join(tmpdir(), 'office-knowledge-'));
  try { run(join(dir, 'synthetic.sqlite')); } finally { await rm(dir, { recursive: true, force: true }); }
}
const version = (db: OfficeDb) => db.get('PRAGMA user_version');
const table = (db: OfficeDb, name: string) => db.get<{ name: string }>('SELECT name FROM sqlite_schema WHERE type = ? AND name = ?', 'table', name);
const rows = (db: OfficeDb) => db.all("SELECT * FROM outbox ORDER BY request_id");
const knowledgeNotices = (db: OfficeDb) => db.all<{ employee_id: string; subject_revision: number; request_id: string }>(
  "SELECT employee_id, subject_revision, request_id FROM outbox WHERE subject_type = 'knowledge' ORDER BY subject_revision");

it('keeps C0 at v5 and Calendar-only at v6; upgrades opt-in domains and original acknowledgments without default exposure', async () => {
  await scratch(path => {
    let now = start;
    const open = (calendar = false, knowledge = false) => new OfficeDb(path, () => now, calendar, knowledge);
    let db = open();
    seed(db, 'company');
    db.write(() => {
      db.enqueue('company', 'chief', 'message', 'old');
      db.run("UPDATE outbox SET accepted_at = ?, handed_off_at = ? WHERE subject_id = 'old'", now, now + 1);
    });
    expect(version(db)).toEqual({ user_version: 5 });
    expect(table(db, 'reminders')).toBeUndefined();
    expect(table(db, 'knowledge')).toBeUndefined();
    db.close();

    db = open(true);
    expect(version(db)).toEqual({ user_version: 6 });
    const reminder = db.write(() => createReminder(db, db.employee('company', 'executor'), {
      operationKey: 'old-calendar', triggerAt: iso(start + 100), note: 'Existing original reminder',
    }));
    now += 100;
    expireReminders(db);
    db.write(() => db.run('UPDATE outbox SET accepted_at = ? WHERE subject_id = ?', now, reminder.reminderId));
    const before = rows(db);
    db.close();
    expect(() => open(false, true)).toThrow(expect.objectContaining({ code: 'OFFICE_SCHEMA_VERSION' }));
    db = open(true, true);
    try {
      expect(version(db)).toEqual({ user_version: 7 });
      expect(rows(db)).toEqual(before.map(row => ({ ...(row as object), subject_revision: null })));
      expect(db.get('SELECT status FROM reminders WHERE reminder_id = ?', reminder.reminderId)).toEqual({ status: 'due' });
      expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
    } finally { db.close(); }
    for (const flags of [[true, false], [false, true]] as const)
      expect(() => open(...flags)).toThrow(expect.objectContaining({ code: 'OFFICE_SCHEMA_VERSION' }));
  });
  await scratch(path => {
    let db = new OfficeDb(path, () => start, false, true);
    seed(db, 'company');
    expect(version(db)).toEqual({ user_version: 7 });
    expect(table(db, 'reminders')).toBeUndefined();
    const submitted = db.write(() => submitKnowledge(db, db.employee('company', 'executor'), {
      operationKey: 'preserve-knowledge', title: 'Knowledge-first installation', body: 'Original working draft',
    }));
    const before = rows(db);
    db.close();
    db = new OfficeDb(path, () => start, true, true);
    try {
      expect(version(db)).toEqual({ user_version: 7 });
      expect(table(db, 'reminders')).toEqual({ name: 'reminders' });
      expect(rows(db)).toEqual(before);
      expect(readKnowledge(db, db.employee('company', 'executor'), submitted.knowledgeId).body).toBe('Original working draft');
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
        addExecutor(db, 'company', 'space', { operationKey: 'add-peer', employee: {
          departmentId: 'team', role: 'executor', employeeId: 'peer', agentId: route('company', 'peer').agentId, name: 'Peer', profile: '',
        } });
        db.run("INSERT INTO departments (tenant_id, department_id, name, overview) VALUES ('company','elsewhere','Other Department','')");
        addExecutor(db, 'company', 'space', { operationKey: 'add-outsider', employee: {
          departmentId: 'elsewhere', role: 'executor', employeeId: 'outsider', agentId: route('company', 'outsider').agentId, name: 'Outsider', profile: '',
        } });
      });
      const employee = (id: string) => db.employee('company', id);
      const author = employee('executor'), chief = employee('chief'), reviewer = employee('department_router'), peer = employee('peer');
      const sourceTask = db.write(() => createTask(db, chief, { operationKey: 'source', title: 'Approved invoice evidence',
        brief: 'Review actual documents.', internalOnly: true, assignee: { entity_type: 'employee', id: reviewer.employee_id } }));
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
      expect(() => change(author, 5, { ...edit, operationKey: 'post-publication-v2-not-supported' }))
        .toThrow(expect.objectContaining({ code: 'KNOWLEDGE_ACTION_UNAVAILABLE' }));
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

it('registers only the requested E1 View, Tool, and entity kinds in all four feature combinations', () => {
  const noop = async () => ({ success: true as const });
  for (const [calendar, knowledge] of [[false, false], [true, false], [false, true], [true, true]] as const) {
    const views = officeViews('office', calendar, {
      search: noop, loadSearch: noop, closeSearch: noop, open: noop, openDm: noop, close: noop, loadMessages: noop, execute: noop,
    }, knowledge).types;
    const home = views.find(view => view.name === 'Home');
    expect(home && 'tools' in home && 'submit_knowledge' in home.tools).toBe(knowledge);
    expect(home && 'tools' in home && 'create_reminder' in home.tools).toBe(calendar);
    const schema = home && 'tools' in home ? JSON.stringify(home.tools.search?.inputSchema) : '';
    expect(schema.includes('"knowledge"')).toBe(knowledge);
    expect(schema.includes('"reminder"')).toBe(calendar);
    expect(views.some(view => view.name === 'KnowledgeDetail')).toBe(knowledge);
  }
});
