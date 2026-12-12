import Database from 'better-sqlite3';
import { CHANNEL_SCHEMA_VERSION, migrateChannelSchema } from './channel-schema.js';
import { createHash, randomUUID } from 'node:crypto';
import type { EmployeeRole, OfficeWorkerBinding } from '../contracts.js';
import { CALENDAR_MIGRATION, CALENDAR_SCHEMA, CALENDAR_SCHEMA_VERSION, FIRST_KNOWLEDGE_SCHEMA_VERSION, GRANT_HISTORY,
  KNOWLEDGE_MIGRATION, KNOWLEDGE_SCHEMA_VERSION, KNOWLEDGE_V8_MIGRATION, SCHEMA, SCHEMA_VERSION,
  COMPANY_KNOWLEDGE_MIGRATION, COMPANY_KNOWLEDGE_SCHEMA_VERSION, STAFFING_POSITION_MIGRATION, STAFFING_POSITION_SCHEMA_VERSION,
  ROUTER_HANDOFF_MIGRATION, ROUTER_HANDOFF_SCHEMA_VERSION, TASK_HOLD_MIGRATION, TASK_HOLD_SCHEMA_VERSION } from './schema.js';

export const HUMAN = 'human';
export const employeePrincipal = (employeeId: string) => 'employee:' + employeeId;
export const iso = (time: number) => new Date(time).toISOString();

export class OfficeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'OfficeError';
  }
}

export function requireOffice(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new OfficeError(code, message);
}

export function text(value: unknown, label: string, max = 256, allowEmpty = false): asserts value is string {
  const invalid = 'Invalid ' + label + '.';
  requireOffice(typeof value === 'string', 'INVALID_INPUT', invalid);
  if (Buffer.byteLength(value) > max) {
    throw new OfficeError('INVALID_INPUT', `${invalid} Use at most ${max} UTF-8 bytes.`);
  }
  requireOffice(!value.includes('\0') && (allowEmpty || value.trim().length > 0), 'INVALID_INPUT', invalid);
}

export function parseTime(value: string): number {
  text(value, 'date', 30);
  const matched = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  requireOffice(matched, 'INVALID_INPUT', 'Use a UTC ISO timestamp.');
  const time = Date.parse(value);
  const normalized = matched[1] + '.' + (matched[2] ?? '').padEnd(3, '0') + 'Z';
  requireOffice(Number.isFinite(time) && iso(time) === normalized, 'INVALID_INPUT', 'Use a UTC ISO timestamp.');
  return time;
}

export function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalJSON(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (entry === null || Array.isArray(entry) || typeof entry !== 'object') return entry;
    const object = entry as Record<string, unknown>;
    return Object.fromEntries(Object.keys(object).sort().map(key => [key, object[key]]));
  });
}

export interface EmployeeRow {
  employee_id: string;
  agent_id: string;
  tenant_id: string;
  space_id: string;
  name: string;
  role: EmployeeRole;
  department_id: string | null;
  profile: string;
  position_brief?: string | null;
  active: 0 | 1;
  revision: number;
  home_projection_seq: number;
  my_role_revision: number;
  created_at: number;
}

export interface InstallationRow {
  tenant_id: string;
  employee_id: string;
  installation_id: string;
  incarnation_id: string;
  grant_id: string;
}

interface OperationReplay<T> {
  recheck?: (result: T) => void;
  fingerprintVersion?: string;
  matchesLegacy?: (result: T) => boolean;
}

export class OfficeDb {
  private readonly database: Database.Database;

  constructor(path: string, readonly now: () => number = Date.now, readonly calendarEnabled = false, readonly knowledgeEnabled = false, readonly channelsEnabled = false, initialize?: (db: OfficeDb) => void) {
    this.database = new Database(path, { timeout: 5000 });
    try {
      this.database.pragma('locking_mode = NORMAL');
      this.database.pragma('journal_mode = WAL');
      this.database.pragma('synchronous = FULL');
      this.database.pragma('foreign_keys = ON');
      this.database.pragma('busy_timeout = 5000');
      const settings = { locking_mode: 'normal', journal_mode: 'wal', synchronous: 2, foreign_keys: 1, busy_timeout: 5000 };
      for (const [name, expected] of Object.entries(settings)) {
        requireOffice(this.database.pragma(name, { simple: true }) === expected, 'OFFICE_STORAGE_CONFIG',
          'Office storage could not establish its required SQLite settings.');
      }
      this.write(() => {
        const supportedVersion = channelsEnabled ? CHANNEL_SCHEMA_VERSION : knowledgeEnabled ? KNOWLEDGE_SCHEMA_VERSION : calendarEnabled ? CALENDAR_SCHEMA_VERSION : SCHEMA_VERSION;
        const version = this.database.pragma('user_version', { simple: true });
        const additiveVersion = Math.max(
          this.hasColumn('employees','position_brief') ? STAFFING_POSITION_SCHEMA_VERSION : 0,
          this.hasColumn('tasks','held') ? TASK_HOLD_SCHEMA_VERSION : 0,
          this.hasCompanyKnowledge() ? COMPANY_KNOWLEDGE_SCHEMA_VERSION : 0,
          this.hasRouterHandoffs() ? ROUTER_HANDOFF_SCHEMA_VERSION : 0);
        const hasAdditions = additiveVersion > 0;
        requireOffice(typeof version === 'number' && Number.isInteger(version) && version >= 0 &&
          (hasAdditions ? version === additiveVersion : version <= supportedVersion),
          'OFFICE_SCHEMA_VERSION',
          'Office storage uses an unsupported schema version for this startup configuration.');
        const hasTable = (name: string) => Boolean(this.get("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?", name));
        const hasCalendar = hasTable('reminders'), hasKnowledge = hasTable('knowledge'), hasChannels = hasTable('channel_members');
        requireOffice((!hasCalendar || (calendarEnabled && version >= CALENDAR_SCHEMA_VERSION)) &&
          (version !== CALENDAR_SCHEMA_VERSION || hasCalendar) &&
          (!hasKnowledge || knowledgeEnabled) &&
          (hasAdditions || version === CHANNEL_SCHEMA_VERSION || hasKnowledge === (version >= FIRST_KNOWLEDGE_SCHEMA_VERSION)) &&
          hasKnowledge === hasTable('knowledge_versions') && (!hasChannels || channelsEnabled) &&
          (hasAdditions || (version === CHANNEL_SCHEMA_VERSION) === hasChannels),
        'OFFICE_SCHEMA_VERSION', 'Stored Office domains do not match this startup configuration.');
        if (version === 0) {
          this.database.exec(SCHEMA);
        }
        if (version === 1) this.database.exec('ALTER TABLE worker_registrations ADD COLUMN source_epoch INTEGER');
        if (version === 1 || version === 2) this.database.exec('ALTER TABLE task_changes ADD COLUMN old_assignee_id TEXT');
        if (version > 0 && version < 4) {
          this.database.exec(`
            ${GRANT_HISTORY}
            INSERT INTO revoked_installation_grants
              (tenant_id, employee_id, installation_id, incarnation_id, grant_id, revoked_at)
              SELECT tenant_id, employee_id, installation_id, incarnation_id, grant_id, revoked_at
              FROM installations WHERE revoked_at IS NOT NULL;
            ALTER TABLE worker_launches ADD COLUMN grant_id TEXT;
            UPDATE worker_launches SET grant_id = (SELECT i.grant_id FROM installations i
              WHERE i.tenant_id = worker_launches.tenant_id AND i.employee_id = worker_launches.employee_id
              AND i.installation_id = worker_launches.installation_id AND i.incarnation_id = worker_launches.incarnation_id);
          `);
        }
        if (version > 0 && version < 5)
          this.database.exec('ALTER TABLE tenants ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)');
        if (knowledgeEnabled) {
          if (!hasKnowledge) this.database.exec(KNOWLEDGE_MIGRATION);
          else if (version === FIRST_KNOWLEDGE_SCHEMA_VERSION) this.database.exec(KNOWLEDGE_V8_MIGRATION);
          if (calendarEnabled && !hasCalendar) this.database.exec(CALENDAR_SCHEMA);
        } else if (calendarEnabled && !hasCalendar) this.database.exec(CALENDAR_MIGRATION);
        if (channelsEnabled && !hasChannels) migrateChannelSchema(this.database);
        if (!hasAdditions && version !== supportedVersion) this.database.pragma('user_version = ' + supportedVersion);
        initialize?.(this);
      });
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  private hasColumn(table: string, column: string): boolean {
    return Boolean(this.get('SELECT 1 FROM pragma_table_info(?) WHERE name=?',table,column));
  }

  private ensureAdditiveColumn(table: string, column: string, version: number, migration: string): void {
    requireOffice(this.database.inTransaction,'OFFICE_STORAGE_CONFIG','Schema changes must be part of the original committed operation.');
    if (this.hasColumn(table,column)) return;
    const current = this.database.pragma('user_version', {simple:true}) as number;
    this.database.exec(migration);
    this.database.pragma('user_version = ' + Math.max(current,version));
  }

  setPositionBrief(tenantId: string, employeeId: string, brief: string | null): void {
    this.ensureAdditiveColumn('employees','position_brief',STAFFING_POSITION_SCHEMA_VERSION,STAFFING_POSITION_MIGRATION);
    this.run('UPDATE employees SET position_brief = ? WHERE tenant_id = ? AND employee_id = ?', brief, tenantId, employeeId);
  }

  ensureTaskHold(): void {
    this.ensureAdditiveColumn('tasks','held',TASK_HOLD_SCHEMA_VERSION,TASK_HOLD_MIGRATION);
  }

  hasTaskHold(): boolean {
    return this.hasColumn('tasks','held');
  }

  hasCompanyKnowledge(): boolean {
    return this.hasColumn('knowledge','company_version');
  }

  ensureCompanyKnowledge(): void {
    requireOffice(this.knowledgeEnabled,'NOT_FOUND','Knowledge is not enabled in this space.');
    this.ensureAdditiveColumn('knowledge','company_version',COMPANY_KNOWLEDGE_SCHEMA_VERSION,COMPANY_KNOWLEDGE_MIGRATION);
  }

  hasRouterHandoffs(): boolean {
    return Boolean(this.get("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'router_handoff_documents'"));
  }

  ensureRouterHandoffs(): void {
    requireOffice(this.database.inTransaction, 'OFFICE_STORAGE_CONFIG', 'Schema changes must be part of the original committed operation.');
    if (this.hasRouterHandoffs()) return;
    this.database.exec(ROUTER_HANDOFF_MIGRATION);
    this.database.pragma('user_version = ' + ROUTER_HANDOFF_SCHEMA_VERSION);
  }

  get<Row>(sql: string, ...params: unknown[]): Row | undefined {
    return this.database.prepare<unknown[], Row>(sql).get(...params);
  }

  all<Row>(sql: string, ...params: unknown[]): Row[] {
    return this.database.prepare<unknown[], Row>(sql).all(...params);
  }

  run(sql: string, ...params: unknown[]): Database.RunResult {
    return this.database.prepare(sql).run(...params);
  }

  read<T>(work: () => T): T {
    return this.database.transaction(work).deferred();
  }

  write<T>(work: () => T): T {
    return this.database.transaction(work).immediate();
  }

  employee(tenantId: string, employeeId: string, activeOnly = true): EmployeeRow {
    const employee = this.get<EmployeeRow>(
      'SELECT * FROM employees WHERE tenant_id = ? AND employee_id = ?', tenantId, employeeId);
    requireOffice(employee && (!activeOnly || employee.active), 'NOT_FOUND', 'The requested object is unavailable.');
    return employee;
  }

  chief(tenantId: string): EmployeeRow {
    const chief = this.get<EmployeeRow>("SELECT * FROM employees WHERE tenant_id = ? AND role = 'chief' AND active = 1", tenantId);
    requireOffice(chief, 'NOT_FOUND', 'The company or its active Chief is unavailable.');
    return chief;
  }

  installation(tenantId: string, employeeId: string): InstallationRow | undefined {
    return this.get<InstallationRow>(
      'SELECT * FROM installations WHERE tenant_id = ? AND employee_id = ? AND revoked_at IS NULL', tenantId, employeeId);
  }

  bumpHome(tenantId: string, employeeIds: Iterable<string>): void {
    for (const employeeId of new Set(employeeIds)) {
      this.run('UPDATE employees SET home_projection_seq = home_projection_seq + 1 WHERE tenant_id = ? AND employee_id = ? AND active = 1',
        tenantId, employeeId);
    }
  }

  enqueue(tenantId: string, employeeId: string, kind: 'task' | 'message' | 'reminder' | 'knowledge', subjectId: string, revision?: number): string {
    const employee = this.employee(tenantId, employeeId);
    const installation = this.installation(tenantId, employeeId);
    requireOffice(installation, 'INSTALLATION_UNAVAILABLE', 'The recipient has no current Office installation.');
    const now = this.now();
    const requestId = installation.grant_id + ':' + now + ':' + randomUUID();
    requireOffice(kind !== 'knowledge' || (this.knowledgeEnabled && Number.isSafeInteger(revision) && revision! > 0),
      'INVALID_INPUT', 'A Knowledge event requires its exact revision.');
    this.run(`INSERT INTO outbox
      (request_id, tenant_id, employee_id, installation_id, incarnation_id, grant_id,
       home_projection_seq, subject_type, subject_id, created_at${this.knowledgeEnabled ? ', subject_revision' : ''})
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?${this.knowledgeEnabled ? ', ?' : ''})`, requestId, tenantId, employeeId, installation.installation_id,
    installation.incarnation_id, installation.grant_id, employee.home_projection_seq, kind, subjectId, now,
    ...(this.knowledgeEnabled ? [revision ?? null] : []));
    return requestId;
  }

  configureInstallation(binding: OfficeWorkerBinding): void {
    const { tenantId, employeeId, agentId, installationId, incarnationId, grantId } = binding;
    for (const field of [tenantId, employeeId, agentId, installationId, incarnationId, grantId]) text(field, 'installation binding');
    requireOffice(this.employee(tenantId, employeeId).agent_id === agentId, 'NOT_FOUND', 'The employee binding is unavailable.');
    const current = this.installation(tenantId, employeeId);
    if (current) {
      requireOffice(current.installation_id === installationId && current.incarnation_id === incarnationId &&
        current.grant_id === grantId, 'INSTALLATION_CONFLICT', 'Revoke the current Office installation before changing its identity.');
      return;
    }
    requireOffice(!this.get(`SELECT 1 FROM installations WHERE tenant_id = ? AND employee_id = ?
      AND installation_id = ? AND incarnation_id = ?`, tenantId, employeeId, installationId, incarnationId),
    'INSTALLATION_REVOKED', 'A revoked Office installation incarnation cannot be reactivated.');
    this.run(`INSERT INTO installations (tenant_id, employee_id, installation_id, incarnation_id, grant_id)
      VALUES (?, ?, ?, ?, ?)`, tenantId, employeeId, installationId, incarnationId, grantId);
  }

  revokeInstallation(binding: OfficeWorkerBinding): void {
    const employee = this.employee(binding.tenantId, binding.employeeId, false);
    requireOffice(employee.agent_id === binding.agentId, 'NOT_FOUND', 'The employee binding is unavailable.');
    const installation = this.get<{ revoked_at: number | null }>(`SELECT revoked_at FROM installations WHERE tenant_id = ? AND employee_id = ?
      AND installation_id = ? AND incarnation_id = ? AND grant_id = ?`, binding.tenantId, binding.employeeId,
    binding.installationId, binding.incarnationId, binding.grantId);
    requireOffice(installation, 'NOT_FOUND', 'The Office installation is unavailable.');
    if (installation.revoked_at !== null) return;
    const revokedAt = this.now();
    this.run(`INSERT INTO revoked_installation_grants
      (tenant_id, employee_id, installation_id, incarnation_id, grant_id, revoked_at) VALUES (?, ?, ?, ?, ?, ?)`,
    binding.tenantId, binding.employeeId, binding.installationId, binding.incarnationId, binding.grantId, revokedAt);
    this.run(`UPDATE installations SET revoked_at = ? WHERE tenant_id = ? AND employee_id = ?
      AND installation_id = ? AND incarnation_id = ?`, revokedAt, binding.tenantId, binding.employeeId,
    binding.installationId, binding.incarnationId);
    this.run(`UPDATE worker_registrations SET state = 'invalid', healthy = 0
      WHERE state IN ('opening', 'ready') AND binding_id IN (SELECT binding_id FROM worker_launches
        WHERE tenant_id = ? AND employee_id = ? AND installation_id = ? AND incarnation_id = ?)`,
    binding.tenantId, binding.employeeId, binding.installationId, binding.incarnationId);
    this.bumpHome(binding.tenantId, [binding.employeeId]);
  }

  restoreInstallation(binding: OfficeWorkerBinding, previousGrantId: string): void {
    const { tenantId, employeeId, installationId, incarnationId, agentId, grantId } = binding;
    for (const field of [tenantId, employeeId, installationId, incarnationId, agentId, grantId, previousGrantId]) text(field, 'installation binding');
    requireOffice(this.employee(tenantId, employeeId).agent_id === agentId, 'NOT_FOUND', 'The employee binding is unavailable.');
    requireOffice(grantId !== previousGrantId, 'INSTALLATION_CONFLICT', 'A restored installation requires a new grant.');
    const identity = [tenantId, employeeId, installationId, incarnationId];
    const installation = this.get<InstallationRow & { revoked_at: number | null }>(`SELECT * FROM installations WHERE tenant_id = ?
      AND employee_id = ? AND installation_id = ? AND incarnation_id = ?`, ...identity);
    const prior = this.get<{ restored_to_grant_id: string | null }>(`SELECT restored_to_grant_id FROM revoked_installation_grants
      WHERE tenant_id = ? AND employee_id = ? AND installation_id = ? AND incarnation_id = ? AND grant_id = ?`, ...identity, previousGrantId);
    requireOffice(installation && prior, 'INSTALLATION_CONFLICT', 'The previous Office grant is not a known revoked binding.');
    if (installation.revoked_at === null && installation.grant_id === grantId && prior.restored_to_grant_id === grantId) return;
    requireOffice(installation.revoked_at !== null && installation.grant_id === previousGrantId && prior.restored_to_grant_id === null &&
      !this.installation(tenantId, employeeId) && !this.get(`SELECT 1 FROM revoked_installation_grants
        WHERE tenant_id = ? AND employee_id = ? AND grant_id = ?`, tenantId, employeeId, grantId),
    'INSTALLATION_CONFLICT', 'Restore only the current revoked binding with a fresh grant.');
    this.run(`UPDATE installations SET grant_id = ?, revoked_at = NULL WHERE tenant_id = ? AND employee_id = ?
      AND installation_id = ? AND incarnation_id = ?`, grantId, ...identity);
    this.run(`UPDATE revoked_installation_grants SET restored_to_grant_id = ? WHERE tenant_id = ? AND employee_id = ?
      AND installation_id = ? AND incarnation_id = ? AND grant_id = ?`, grantId, ...identity, previousGrantId);
    this.bumpHome(tenantId, [employeeId]);
  }

  operation<T>(tenantId: string, principal: string, key: string, intent: unknown, perform: () => T, replay?: OperationReplay<T>): T {
    text(key, 'operation key', 200);
    const hash = digest(canonicalJSON(intent));
    const fingerprint = replay?.fingerprintVersion ? replay.fingerprintVersion + ':' + hash : hash;
    const original = this.get<{ fingerprint: string; result: string }>(`SELECT fingerprint, result FROM operation_receipts
      WHERE tenant_id = ? AND principal = ? AND operation_key = ?`, tenantId, principal, key);
    if (original) {
      const result = JSON.parse(original.result) as T;
      if (original.fingerprint !== fingerprint) {
        requireOffice(replay?.fingerprintVersion && /^[0-9a-f]{64}$/.test(original.fingerprint) && replay.matchesLegacy?.(result),
          'OPERATION_KEY_CONFLICT', 'That operation key belongs to a different intent.');
        this.run('UPDATE operation_receipts SET fingerprint = ? WHERE tenant_id = ? AND principal = ? AND operation_key = ?',
          fingerprint, tenantId, principal, key);
      }
      replay?.recheck?.(result);
      return result;
    }
    const result = perform();
    this.run(`INSERT INTO operation_receipts (tenant_id, principal, operation_key, fingerprint, result, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`, tenantId, principal, key, fingerprint, JSON.stringify(result), this.now());
    return result;
  }

  verifiedReceipt<T>(tenantId: string, principal: string, key: string, intent: unknown): T | undefined {
    text(key, 'operation key', 200);
    const row = this.get<{ fingerprint: string; result: string }>('SELECT fingerprint, result FROM operation_receipts WHERE tenant_id = ? AND principal = ? AND operation_key = ?',
      tenantId, principal, key);
    if (!row) return undefined;
    requireOffice(row.fingerprint === digest(canonicalJSON(intent)), 'OPERATION_KEY_CONFLICT', 'That operation key belongs to a different intent.');
    return JSON.parse(row.result) as T;
  }

  receipt(tenantId: string, principal: string, key: string): unknown {
    text(key, 'operation key', 200);
    const row = this.get<{ result: string }>(`SELECT result FROM operation_receipts
      WHERE tenant_id = ? AND principal = ? AND operation_key = ?`, tenantId, principal, key);
    return row ? JSON.parse(row.result) as unknown : undefined;
  }

  close(): void {
    this.database.close();
  }
}
