import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { officeViews } from '../dist/app/views.js';
import { openOfficeService } from '../dist/service/index.js';
import type { OfficeWorkerBinding, ProvisionTenantInput } from '../src/contracts.js';
import { createReminder, expireReminders, ownReminders, readReminder, resolveReminder } from '../src/service/calendar.js';
import { cancelTask } from '../src/service/cleanup.js';
import { iso, OfficeDb } from '../src/service/database.js';
import { provisionTenant } from '../src/service/organization.js';
import { getTask } from '../src/service/read-model.js';
import { createTask } from '../src/service/tasks.js';

const start = Date.parse('2040-01-14T10:00:00Z');
const makeBinding = (tenantId: string, employeeId: string): OfficeWorkerBinding => ({
  tenantId, employeeId, agentId: tenantId + '-' + employeeId, installationId: 'office',
  incarnationId: 'original', grantId: tenantId + '-' + employeeId + '-grant',
});
const seed = (db: OfficeDb, tenantId: string) => db.write(() => {
  const employees = ['chief', 'department_router', 'executor'].map((role, index) => ({
    role: role as ProvisionTenantInput['employees'][number]['role'], employeeId: role, name: role,
    agentId: tenantId + '-' + role, departmentId: index === 0 ? null : 'department', profile: '',
  }));
  provisionTenant(db, 'space', { operationKey: 'provision', tenant: { tenantId, name: 'Workshop', overview: '' },
    department: { departmentId: 'department', name: 'Department', overview: '' }, employees });
  for (const { employeeId } of employees) db.configureInstallation(makeBinding(tenantId, employeeId));
});

async function sandbox(run: (path: string) => void) {
  const root = await mkdtemp(join(tmpdir(), 'office-calendar-'));
  try { run(join(root, 'synthetic.sqlite')); }
  finally { await rm(root, { recursive: true, force: true }); }
}

const outbox = (db: OfficeDb) => db.all('SELECT * FROM outbox ORDER BY request_id');
const calendarRows = (db: OfficeDb) => db.all("SELECT * FROM outbox WHERE subject_type = 'reminder' ORDER BY subject_id");
const version = (db: OfficeDb) => db.get('PRAGMA user_version');

it('keeps v5 as default and upgrades old rows verbatim before an opt-in v6 startup', async () => {
  await sandbox(path => {
    let db = new OfficeDb(path, () => start);
    seed(db, 'company');
    expect(version(db)).toEqual({ user_version: 5 });
    expect(db.get("SELECT name FROM sqlite_schema WHERE name = 'reminders'")).toBeUndefined();
    db.write(() => {
      db.enqueue('company', 'chief', 'message', 'old-delivered');
      db.enqueue('company', 'department_router', 'task', 'old-task');
      db.enqueue('company', 'executor', 'message', 'old-pending');
      db.run('UPDATE outbox SET accepted_at = ?, handed_off_at = ? WHERE subject_id = ?', start + 1, start + 2, 'old-delivered');
      db.run('UPDATE outbox SET accepted_at = ? WHERE subject_id = ?', start + 3, 'old-task');
    });
    const before = outbox(db);
    db.close();
    db = new OfficeDb(path, () => start);
    expect(outbox(db)).toEqual(before);
    expect(version(db)).toEqual({ user_version: 5 });
    db.close();

    db = new OfficeDb(path, () => start, true);
    try {
      expect(version(db)).toEqual({ user_version: 6 });
      expect(outbox(db)).toEqual(before);
      expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
      expect(db.all<{ name: string }>("SELECT name FROM sqlite_schema WHERE type='index' AND tbl_name='outbox'").map(i => i.name))
        .toEqual(expect.arrayContaining(['pending_outbox', 'outbox_source', 'one_reminder_occurrence']));
    } finally { db.close(); }
    expect(() => new OfficeDb(path, () => start)).toThrow(expect.objectContaining({ code: 'OFFICE_SCHEMA_VERSION' }));
    db = new OfficeDb(path, () => start, true);
    try { expect(outbox(db)).toEqual(before); } finally { db.close(); }
  });
});

it('keeps tenant/owner scope, original key and revision while expiry and cancellation serialize', async () => {
  await sandbox(path => {
    let now = start;
    let db = new OfficeDb(path, () => now, true);
    seed(db, 'company');
    seed(db, 'other');
    const actor = () => db.employee('company', 'executor');
    const create = (operationKey: string) => ({ operationKey, triggerAt: iso(start + 100), note: 'Read invoice terms' });
    const scheduled = db.write(() => createReminder(db, actor(), create('invoice')));
    const cancelled = db.write(() => createReminder(db, actor(), create('cancelled')));
    const cancel = { reminderId: cancelled.reminderId, observedRevision: 1, decision: 'cancel', operationKey: 'cancel-before-due' } as const;
    const cancelledReceipt = db.write(() => resolveReminder(db, actor(), cancel));
    expect(cancelledReceipt).toEqual({ reminderId: cancelled.reminderId, status: 'cancelled', revision: 2 });
    expect(db.write(() => resolveReminder(db, actor(), cancel))).toEqual(cancelledReceipt);
    expect(() => db.write(() => createReminder(db, actor(), { ...create('invoice'), note: 'Different intent' })))
      .toThrow(expect.objectContaining({ code: 'OPERATION_KEY_CONFLICT' }));
    for (const unauthorized of [db.employee('company', 'chief'), db.employee('other', 'executor')]) {
      expect(ownReminders(db, unauthorized, false)).toEqual([]);
      expect(() => readReminder(db, unauthorized, scheduled.reminderId)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      expect(() => db.write(() => resolveReminder(db, unauthorized, { ...cancel, reminderId: scheduled.reminderId })))
        .toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    }
    expireReminders(db);
    expect(calendarRows(db)).toEqual([]);
    expect(ownReminders(db, actor(), true)).toEqual([]);
    const ownerBefore = actor().home_projection_seq;
    const chiefBefore = db.employee('company', 'chief').home_projection_seq;
    db.close();

    now += 100;
    db = new OfficeDb(path, () => now, true);
    try {
      expireReminders(db);
      expireReminders(db);
      const [notice] = calendarRows(db);
      expect(calendarRows(db)).toEqual([expect.objectContaining({ tenant_id: 'company', employee_id: 'executor',
        subject_id: scheduled.reminderId, grant_id: 'company-executor-grant', home_projection_seq: ownerBefore + 1 })]);
      expect(db.employee('company', 'chief').home_projection_seq).toBe(chiefBefore);
      expect(db.write(() => createReminder(db, actor(), create('invoice')))).toEqual(scheduled);
      expect(ownReminders(db, actor(), true)).toMatchObject([{ reminderId: scheduled.reminderId, status: 'due',
        revision: 2, triggerAt: iso(now), note: 'Read invoice terms' }]);
      const dueCancel = { ...cancel, reminderId: scheduled.reminderId, operationKey: 'cancel-after-due' };
      expect(() => db.write(() => resolveReminder(db, actor(), dueCancel))).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
      expect(() => db.write(() => resolveReminder(db, actor(), { ...dueCancel, observedRevision: 2 })))
        .toThrow(expect.objectContaining({ code: 'REMINDER_ALREADY_TRIGGERED' }));
      const ack = { reminderId: scheduled.reminderId, observedRevision: 2, decision: 'acknowledge', operationKey: 'ack-due' } as const;
      expect(db.write(() => resolveReminder(db, actor(), ack))).toEqual({ reminderId: scheduled.reminderId, status: 'acknowledged', revision: 3 });
      expect(db.write(() => resolveReminder(db, actor(), ack)).revision).toBe(3);
      expect(ownReminders(db, actor(), true)).toEqual([]);
      expect(calendarRows(db)).toEqual([notice]);
    } finally { db.close(); }
  });
});

it('does not fire for a cancelled Task or under a replacement grant, even when linked source and owner still exist', async () => {
  await sandbox(path => {
    let now = start;
    const db = new OfficeDb(path, () => now, true);
    try {
      seed(db, 'company');
      seed(db, 'other');
      const chief = db.employee('company', 'chief'), executor = db.employee('company', 'executor');
      const task = db.write(() => createTask(db, chief, { operationKey: 'root', title: 'Current source', brief: 'Read invoice rows',
        internalOnly: true, assignee: { entity_type: 'employee', id: 'department_router' } }));
      const source = { entity_type: 'task', id: task.taskId } as const;
      const input = { operationKey: 'source-key', triggerAt: iso(start + 100), note: 'Do not expose source note', linkedEntity: source };
      expect(() => db.write(() => createReminder(db, db.employee('other', 'executor'), input)))
        .toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      const linked = db.write(() => createReminder(db, executor, input));
      expect(readReminder(db, executor, linked.reminderId).linkedEntity).toEqual(source);
      const chiefOriginal = makeBinding('company', 'chief');
      const own = db.write(() => createReminder(db, chief, { operationKey: 'earlier-grant', triggerAt: iso(start + 100), note: 'Old grant' }));
      db.write(() => cancelTask(db, getTask(db, 'company', task.taskId), 'employee:chief', task,
        { operationKey: 'stop-work', reason: 'No longer needed', externalEffects: 'none' }, chief));
      db.write(() => {
        db.revokeInstallation(chiefOriginal);
        db.restoreInstallation({ ...chiefOriginal, grantId: 'replacement-grant' }, chiefOriginal.grantId);
      });
      expect(readReminder(db, executor, linked.reminderId)).toEqual(linked);
      expect(() => db.write(() => createReminder(db, executor, input))).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      now += 100;
      expireReminders(db);
      expect(calendarRows(db)).toEqual([]);
      expect(readReminder(db, executor, linked.reminderId)).toEqual({ reminderId: linked.reminderId, status: 'cancelled', revision: 2 });
      expect(readReminder(db, chief, own.reminderId)).toEqual({ reminderId: own.reminderId, status: 'cancelled', revision: 2 });
      expect(getTask(db, 'company', task.taskId).status).toBe('cancelled');
    } finally { db.close(); }
  });
});

it('keeps Calendar out of the C0 View definitions and all model-facing expiry/admission methods', async () => {
  const path = await mkdtemp(join(tmpdir(), 'office-calendar-gate-'));
  const options = { dbPath: join(path, 'db.sqlite'), spaceId: 'space', launchId: 'launch', hostEpoch: 1 };
  const office = await openOfficeService(options);
  try {
    const methods = (enabled: boolean) => officeViews('office', enabled, {
      search: async () => ({ success: true }), loadSearch: async () => ({ success: true }), closeSearch: async () => ({ success: true }),
      open: async () => ({ success: true }), openDm: async () => ({ success: true }), close: async () => ({ success: true }),
      loadMessages: async () => ({ success: true }), execute: async () => ({ success: true }),
    }).types.find(type => type.name === 'Home');
    const c0 = methods(false), e1 = methods(true);
    expect(c0 && 'tools' in c0 && Object.keys(c0.tools)).toEqual(['search', 'open_detail', 'create_task']);
    expect(e1 && 'tools' in e1 && Object.keys(e1.tools)).toEqual(['search', 'open_detail', 'create_reminder', 'resolve_reminder', 'create_task']);
    expect(JSON.stringify(c0)).not.toContain('reminder');

    // Use the actual registered HTTP boundary, not a mock authorization check.
    const db = new OfficeDb(options.dbPath);
    try { seed(db, 'company'); } finally { db.close(); }
    const launch = await office.prepareWorker(makeBinding('company', 'executor'));
    expect(launch.config.office).not.toHaveProperty('calendarEnabled');
    await office.bindWorkerInstance(launch.bindingId, 'synthetic-runtime-instance');
    const call = async (method: string, ...args: unknown[]) => (await fetch(launch.config.office.endpoint, {
      method: 'POST', headers: { authorization: 'Bearer ' + launch.config.office.credential, 'content-type': 'application/json' },
      body: JSON.stringify({ method, args }),
    })).json();
    const { result } = await call('register');
    expect(result.registrationId).toEqual(expect.any(String));
    expect(await call('execute', result.registrationId, { kind: 'create_reminder',
      input: { operationKey: 'not-enabled', triggerAt: iso(Date.now() + 30_000), note: 'Should not be saved' } }))
      .toMatchObject({ ok: false, code: 'INVALID_OPERATION' });
    for (const method of ['expireReminders', 'canForwardAttention'])
      expect(await call(method, result.registrationId)).toMatchObject({ ok: false, code: 'INVALID_OPERATION' });
    expect(await office.listPendingAttentions()).toEqual([]);
  } finally {
    await office.close();
    await rm(path, { recursive: true, force: true });
  }
});
