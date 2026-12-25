import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, copyFileSync, fstatSync, lstatSync, mkdtempSync, openSync, readSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type { OfficeWorkerBinding } from '../contracts.js';
import { REQUIRED_V20_TABLES, SCHEMA, SCHEMA_VERSION, UNIFIED_SCHEMA_VERSION } from './schema.js';

export const HUMAN = 'human';
export const STAFFING_HOLD_PRINCIPAL = 'service:staffing-hold';
export const STAFFING_PUBLISH_PRINCIPAL = 'service:staffing-publish';
export const employeePrincipal = (employeeId: string) => 'employee:' + employeeId;
export const iso = (time: number) => new Date(time).toISOString();

export type OutboxKind = 'task' | 'message' | 'reminder' | 'knowledge' | 'approval' | 'charter_proposal' | 'unit_published';

export interface OfficeErrorOptions {
  messageKey?: string | undefined;
  messageParams?: Record<string, string | number> | undefined;
}

export class OfficeError extends Error {
  readonly messageKey?: string;
  readonly messageParams?: Record<string, string | number>;
  constructor(readonly code: string, message: string, options?: OfficeErrorOptions) {
    super(message);
    this.name = 'OfficeError';
    if (options?.messageKey !== undefined) this.messageKey = options.messageKey;
    if (options?.messageParams !== undefined) this.messageParams = options.messageParams;
  }
}

export function requireOffice(
  condition: unknown,
  code: string,
  message: string,
  options?: OfficeErrorOptions,
): asserts condition {
  if (!condition) throw new OfficeError(code, message, options);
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

function readPrefix(path: string, length: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const buffer = Buffer.alloc(length);
    const bytesRead = readSync(fd, buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

function walHeaderChecksumValid(header: Buffer, magic: number): boolean {
  const littleEndianWords = magic === 0x377f0682;
  let s0 = 0;
  let s1 = 0;
  for (let i = 0; i < 24; i += 8) {
    const x0 = littleEndianWords ? header.readUInt32LE(i) : header.readUInt32BE(i);
    const x1 = littleEndianWords ? header.readUInt32LE(i + 4) : header.readUInt32BE(i + 4);
    s0 = (s0 + x0 + s1) >>> 0;
    s1 = (s1 + x1 + s0) >>> 0;
  }
  return s0 === header.readUInt32BE(24) && s1 === header.readUInt32BE(28);
}

interface WalPage1Inspection {
  found: boolean;
  pageSize?: number;
  userVersion?: number;
  schemaCookie?: number;
}

function inspectWalPage1(walPath: string, expectedPageSize?: number): WalPage1Inspection {
  const fd = openSync(walPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const walSize = fstatSync(fd).size;
    if (walSize < 32) return { found: false };
    const headerBuf = Buffer.alloc(32);
    if (readSync(fd, headerBuf, 0, 32, 0) !== 32) return { found: false };
    const magic = headerBuf.readUInt32BE(0);
    if (magic !== 0x377f0682 && magic !== 0x377f0683) {
      throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Unrecognized Office WAL file.');
    }
    if (!walHeaderChecksumValid(headerBuf, magic)) {
      throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Unrecognized or corrupt Office WAL header.');
    }
    const walPageSize = headerBuf.readUInt32BE(8);
    if (walPageSize < 512 || walPageSize > 65536 || (walPageSize & (walPageSize - 1)) !== 0) {
      throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Office WAL page size is invalid.');
    }
    if (expectedPageSize !== undefined && walPageSize !== expectedPageSize) {
      throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Office WAL page size does not match database header.');
    }
    const headerSalts = headerBuf.subarray(16, 24);
    const frameStride = 24 + walPageSize;
    const frameHeader = Buffer.alloc(24);
    const page1Header = Buffer.alloc(100);
    let pendingUserVersion: number | undefined;
    let pendingSchemaCookie: number | undefined;
    let committedUserVersion: number | undefined;
    let committedSchemaCookie: number | undefined;
    let found = false;

    for (let offset = 32; offset + frameStride <= walSize; offset += frameStride) {
      if (readSync(fd, frameHeader, 0, 24, offset) !== 24) break;
      if (!frameHeader.subarray(8, 16).equals(headerSalts)) break;
      const pageNumber = frameHeader.readUInt32BE(0);
      const commitDbPages = frameHeader.readUInt32BE(4);
      if (pageNumber === 1) {
        if (readSync(fd, page1Header, 0, 100, offset + 24) !== 100) break;
        pendingUserVersion = page1Header.readInt32BE(60);
        pendingSchemaCookie = page1Header.readUInt32BE(40);
      }
      if (commitDbPages > 0 && pendingUserVersion !== undefined) {
        committedUserVersion = pendingUserVersion;
        committedSchemaCookie = pendingSchemaCookie;
        found = true;
        pendingUserVersion = undefined;
        pendingSchemaCookie = undefined;
      }
    }
    return found
      ? {
          found: true,
          pageSize: walPageSize,
          ...(committedUserVersion !== undefined ? { userVersion: committedUserVersion } : {}),
          ...(committedSchemaCookie !== undefined ? { schemaCookie: committedSchemaCookie } : {}),
        }
      : { found: false, pageSize: walPageSize };
  } finally {
    closeSync(fd);
  }
}

interface SchemaReader {
  tableNames(): Set<string>;
  columns(table: string): Set<string>;
  spaceIds(): Set<string>;
}

function betterSqliteSchemaReader(db: Database.Database): SchemaReader {
  return {
    tableNames: () =>
      new Set(
        db
          .prepare<[], { name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
          .all()
          .map(row => row.name),
      ),
    columns: table =>
      new Set(
        db
          .prepare<[string], { name: string }>('SELECT name FROM pragma_table_info(?)')
          .all(table)
          .map(row => row.name),
      ),
    spaceIds: () => {
      const ids = new Set<string>();
      for (const row of db.prepare<[], { space_id: string }>('SELECT DISTINCT space_id FROM employees').all()) {
        ids.add(row.space_id);
      }
      for (const row of db.prepare<[], { space_id: string }>('SELECT DISTINCT space_id FROM worker_launches').all()) {
        ids.add(row.space_id);
      }
      return ids;
    },
  };
}

function nodeSqliteSchemaReader(db: DatabaseSync): SchemaReader {
  return {
    tableNames: () =>
      new Set(
        (db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map(
          row => row.name,
        ),
      ),
    columns: table =>
      new Set(
        (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map(row => row.name),
      ),
    spaceIds: () => {
      const ids = new Set<string>();
      for (const row of db.prepare('SELECT DISTINCT space_id FROM employees').all() as Array<{ space_id: string }>) {
        ids.add(row.space_id);
      }
      for (const row of db.prepare('SELECT DISTINCT space_id FROM worker_launches').all() as Array<{ space_id: string }>) {
        ids.add(row.space_id);
      }
      return ids;
    },
  };
}

function verifySchemaShape(reader: SchemaReader, expectedSpaceId?: string): void {
  const userTables = reader.tableNames();
  if (userTables.has('departments')) {
    throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Legacy Office space cannot be opened by this v21 build.');
  }
  for (const required of REQUIRED_V20_TABLES) {
    if (!userTables.has(required)) {
      throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Office database is missing required v21 schema tables.');
    }
  }
  for (const [table, required] of Object.entries({
    tasks: ['assigned_unit_id','assigned_charter_version','review_kind','plan_goal_key','approved_plan_task_id',
      'approved_plan_submission_id','predecessor_plan_task_id','delivery_stopped_by'],
    submissions: ['plan_goals','governance_payload'], requirements: ['affected_goals','execution_scope','approval_basis'],
    task_changes: ['old_unit_id','new_unit_id'],
    org_units: ['accepting_work','approval_task_id','approval_submission_id','notice_message_id','cobuild_task_id'],
  })) {
    const columns = reader.columns(table);
    if (required.some(name => !columns.has(name))) throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Incomplete Office schema.');
  }
  const employeeCols = reader.columns('employees');
  if (!employeeCols.has('position_id') || employeeCols.has('role') || employeeCols.has('department_id') || employeeCols.has('position_brief')) {
    throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Office employees table does not match v21 schema.');
  }
  if (expectedSpaceId !== undefined) {
    for (const spaceId of reader.spaceIds()) {
      if (spaceId !== expectedSpaceId) {
        throw new OfficeError('OFFICE_SPACE_IDENTITY', 'Existing Office database belongs to a different Host space.');
      }
    }
  }
}

function verifyReadonlySchemaShape(db: Database.Database, expectedSpaceId?: string): void {
  verifySchemaShape(betterSqliteSchemaReader(db), expectedSpaceId);
}

function verifyDatabaseFileBeforeOpen(
  path: string,
  options: { hasNonEmptyWal: boolean; hasNonEmptyJournal: boolean; schemaChangedInWal: boolean; expectEmpty: boolean; expectedSpaceId?: string },
): void {
  if (!options.hasNonEmptyJournal && !options.schemaChangedInWal && !(options.hasNonEmptyWal && options.expectedSpaceId !== undefined)) {
    let probe: DatabaseSync | undefined;
    try {
      const immutableUri = `${pathToFileURL(resolve(path)).href}?mode=ro&immutable=1`;
      probe = new DatabaseSync(immutableUri, { readOnly: true });
      if (options.expectEmpty) {
        const anyTable = probe.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get();
        if (anyTable) {
          throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Existing unversioned Office database cannot be taken over.');
        }
      } else {
        verifySchemaShape(nodeSqliteSchemaReader(probe), options.expectedSpaceId);
      }
      return;
    } catch (error) {
      if (error instanceof OfficeError) throw error;
      throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Existing Office database could not be verified as a compatible v21 schema.');
    } finally {
      try {
        probe?.close();
      } catch {
        // Ignore close errors after failed read-only probe.
      }
    }
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'aotui-office-probe-'));
  try {
    const tempDbPath = join(tempDir, 'probe.sqlite');
    copyFileSync(path, tempDbPath);
    if (options.hasNonEmptyWal) copyFileSync(path + '-wal', tempDbPath + '-wal');
    if (options.hasNonEmptyJournal) copyFileSync(path + '-journal', tempDbPath + '-journal');

    let shadow: Database.Database | undefined;
    try {
      shadow = new Database(tempDbPath, { fileMustExist: true });
      const actualVersion = shadow.pragma('user_version', { simple: true });
      const expectedVersion = options.expectEmpty ? 0 : UNIFIED_SCHEMA_VERSION;
      if (actualVersion !== expectedVersion) {
        throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Existing Office database version is incompatible with v21.');
      }
      if (options.expectEmpty) {
        const anyTable = shadow.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get();
        if (anyTable) {
          throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Existing unversioned Office database cannot be taken over.');
        }
      } else {
        verifyReadonlySchemaShape(shadow, options.expectedSpaceId);
      }
    } catch (error) {
      if (error instanceof OfficeError) throw error;
      throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Existing Office database could not be verified as a compatible v21 schema.');
    } finally {
      try {
        shadow?.close();
      } catch {
        // Ignore close errors inside shadow cleanup.
      }
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export function assertCompatibleDatabaseFile(path: string, options?: { expectedSpaceId?: string }): void {
  if (path === ':memory:') return;
  const stat = lstatSync(path, { throwIfNoEntry: false });
  const walStat = lstatSync(path + '-wal', { throwIfNoEntry: false });
  const shmStat = lstatSync(path + '-shm', { throwIfNoEntry: false });
  const journalStat = lstatSync(path + '-journal', { throwIfNoEntry: false });

  if (!stat) {
    if (walStat || shmStat || journalStat) {
      throw new OfficeError('OFFICE_SPACE_INVALID', 'Orphaned SQLite sidecar files detected in Office space.');
    }
    return;
  }
  requireOffice(stat.isFile(), 'OFFICE_SPACE_INVALID', 'Office database path must be a regular file.');
  if (walStat) requireOffice(walStat.isFile(), 'OFFICE_SPACE_INVALID', 'Invalid Office WAL file.');
  if (journalStat) requireOffice(journalStat.isFile(), 'OFFICE_SPACE_INVALID', 'Invalid Office journal file.');

  const hasNonEmptyWal = Boolean(walStat && walStat.size > 32);
  const hasNonEmptyJournal = Boolean(journalStat && journalStat.size > 0);
  if (stat.size === 0) {
    if (hasNonEmptyJournal) {
      throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Existing Office sidecar belongs to an incompatible space.');
    }
    if (hasNonEmptyWal) {
      const walCheck = inspectWalPage1(path + '-wal');
      if (!walCheck.found || walCheck.userVersion !== UNIFIED_SCHEMA_VERSION) {
        throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Existing Office WAL sidecar belongs to an incompatible space.');
      }
      verifyDatabaseFileBeforeOpen(path, {
        hasNonEmptyWal: true,
        hasNonEmptyJournal: false,
        schemaChangedInWal: true,
        expectEmpty: false,
        ...(options?.expectedSpaceId !== undefined ? { expectedSpaceId: options.expectedSpaceId } : {}),
      });
    }
    return;
  }
  if (stat.size < 100) {
    throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Existing Office file is not a valid SQLite database.');
  }

  const header = readPrefix(path, 100);
  if (header.byteLength < 100 || header.subarray(0, 16).toString('utf8') !== 'SQLite format 3\0') {
    throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Existing Office file is not a SQLite database.');
  }
  const rawPageSize = header.readUInt16BE(16);
  const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
  requireOffice(pageSize >= 512 && pageSize <= 65536 && (pageSize & (pageSize - 1)) === 0,
    'OFFICE_SCHEMA_VERSION', 'Office database header has an invalid page size.');
  const headerVersion = header.readInt32BE(60);
  const mainSchemaCookie = header.readUInt32BE(40);

  const walCheck = hasNonEmptyWal ? inspectWalPage1(path + '-wal', pageSize) : undefined;
  const effectiveVersion = walCheck?.found && walCheck.userVersion !== undefined ? walCheck.userVersion : headerVersion;
  const effectiveSchemaCookie = walCheck?.found && walCheck.schemaCookie !== undefined ? walCheck.schemaCookie : mainSchemaCookie;

  if (hasNonEmptyJournal && effectiveVersion !== UNIFIED_SCHEMA_VERSION) {
    throw new OfficeError('OFFICE_SCHEMA_VERSION', 'Legacy or incompatible Office space detected; choose a new space.');
  }
  if (effectiveVersion !== 0 && effectiveVersion !== UNIFIED_SCHEMA_VERSION) {
    throw new OfficeError('OFFICE_SCHEMA_VERSION',
      `Office space schema v${effectiveVersion} is unsupported by v${UNIFIED_SCHEMA_VERSION}; choose a new space.`);
  }

  const schemaChangedInWal = Boolean(hasNonEmptyWal && (mainSchemaCookie === 0 || (walCheck?.found && effectiveSchemaCookie !== mainSchemaCookie)));
  verifyDatabaseFileBeforeOpen(path, {
    hasNonEmptyWal,
    hasNonEmptyJournal,
    schemaChangedInWal,
    expectEmpty: effectiveVersion === 0,
    ...(options?.expectedSpaceId !== undefined ? { expectedSpaceId: options.expectedSpaceId } : {}),
  });
}

export interface EmployeeRow {
  employee_id: string;
  agent_id: string;
  tenant_id: string;
  space_id: string;
  name: string;
  position_id: string;
  profile: string;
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
  readonly calendarEnabled: boolean;
  readonly knowledgeEnabled: boolean;
  readonly channelsEnabled: boolean;

  constructor(
    path: string,
    readonly now: () => number = Date.now,
    calendarOrInit: boolean | ((db: OfficeDb) => void) = true,
    knowledgeEnabled = true,
    channelsEnabled = true,
    initialize?: (db: OfficeDb) => void,
  ) {
    const init = typeof calendarOrInit === 'function' ? calendarOrInit : initialize;
    this.calendarEnabled = typeof calendarOrInit === 'function' ? true : calendarOrInit;
    this.knowledgeEnabled = typeof calendarOrInit === 'function' ? true : knowledgeEnabled;
    this.channelsEnabled = typeof calendarOrInit === 'function' ? true : channelsEnabled;

    assertCompatibleDatabaseFile(path);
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
        const version = this.database.pragma('user_version', { simple: true });
        requireOffice(typeof version === 'number' && Number.isInteger(version) &&
          (version === 0 || version === UNIFIED_SCHEMA_VERSION),
        'OFFICE_SCHEMA_VERSION',
        'Office storage uses an unsupported schema version.');

        if (version === 0) {
          const existing = this.get("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1");
          requireOffice(!existing, 'OFFICE_SCHEMA_VERSION', 'Refusing to initialize non-empty unversioned Office database.');
          this.database.exec(SCHEMA);
          this.database.pragma('user_version = ' + SCHEMA_VERSION);
        } else {
          verifyReadonlySchemaShape(this.database);
          // Existing v21 spaces may still carry the retired position assignments.
          // Remove them only in the verified writable startup transaction.
          if (this.get("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='position_skills'")) {
            const fields = this.all<{name: string}>("SELECT name FROM pragma_table_info('position_skills') ORDER BY cid");
            requireOffice(fields.map(field => field.name).join(',') === 'tenant_id,position_id,skill_id,added_by,added_at',
              'OFFICE_SCHEMA_VERSION', 'Unrecognized legacy position assignment table.');
            this.database.exec('DROP TABLE position_skills');
          }
        }
        // Additive v21 index. Existing messages are desktop by default. No IM identities here.
        this.database.exec(`CREATE TABLE IF NOT EXISTS chief_message_sources (
          tenant_id TEXT NOT NULL, message_id TEXT NOT NULL, binding TEXT NOT NULL,
          PRIMARY KEY(tenant_id, message_id),
          FOREIGN KEY(tenant_id, message_id) REFERENCES messages(tenant_id, message_id)
        ) STRICT`);
        init?.(this);
      });
    } catch (error) {
      this.database.close();
      throw error;
    }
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

  pragma(sql: string): unknown {
    return this.database.pragma(sql);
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
    const chief = this.get<EmployeeRow>(`SELECT e.* FROM org_units u
      JOIN employees e ON e.tenant_id = u.tenant_id AND e.employee_id = u.head_employee_id
      WHERE u.tenant_id = ? AND u.parent_id IS NULL AND u.active = 1 AND e.active = 1`, tenantId);
    requireOffice(chief, 'NOT_FOUND', 'The company or its active head is unavailable.');
    return chief;
  }

  physicalInstallation(tenantId: string, employeeId: string): InstallationRow | undefined {
    return this.get<InstallationRow>(
      'SELECT * FROM installations WHERE tenant_id = ? AND employee_id = ? AND revoked_at IS NULL',
      tenantId,
      employeeId,
    );
  }

  installation(tenantId: string, employeeId: string): InstallationRow | undefined {
    return this.get<InstallationRow>(
      `SELECT i.* FROM installations i
       WHERE i.tenant_id = ? AND i.employee_id = ? AND i.revoked_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM operation_receipts hold
           WHERE hold.tenant_id = i.tenant_id
             AND hold.principal = ?
             AND hold.operation_key = i.employee_id
         )`,
      tenantId,
      employeeId,
      STAFFING_HOLD_PRINCIPAL,
    );
  }

  bumpHome(tenantId: string, employeeIds: Iterable<string>): void {
    for (const employeeId of new Set(employeeIds)) {
      this.run('UPDATE employees SET home_projection_seq = home_projection_seq + 1 WHERE tenant_id = ? AND employee_id = ? AND active = 1',
        tenantId, employeeId);
    }
  }

  bumpMyRole(tenantId: string, employeeIds: Iterable<string>): void {
    for (const employeeId of new Set(employeeIds)) {
      this.run(`UPDATE employees
        SET my_role_revision = my_role_revision + 1, home_projection_seq = home_projection_seq + 1
        WHERE tenant_id = ? AND employee_id = ? AND active = 1`,
      tenantId, employeeId);
    }
  }

  enqueue(tenantId: string, employeeId: string, kind: OutboxKind, subjectId: string, revision?: number): string {
    const employee = this.employee(tenantId, employeeId);
    const installation = this.installation(tenantId, employeeId);
    requireOffice(installation, 'INSTALLATION_UNAVAILABLE', 'The recipient has no current Office installation.');
    const now = this.now();
    const requestId = installation.grant_id + ':' + now + ':' + randomUUID();
    requireOffice(!['knowledge', 'approval', 'charter_proposal'].includes(kind) || (Number.isSafeInteger(revision) && revision! > 0),
      'INVALID_INPUT', 'A versioned Office event requires its exact revision.');
    this.run(`INSERT INTO outbox
      (request_id, tenant_id, employee_id, installation_id, incarnation_id, grant_id,
       home_projection_seq, subject_type, subject_id, subject_revision, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    requestId, tenantId, employeeId, installation.installation_id,
    installation.incarnation_id, installation.grant_id, employee.home_projection_seq,
    kind, subjectId, revision ?? null, now);
    return requestId;
  }

  configureInstallation(binding: OfficeWorkerBinding): void {
    const { tenantId, employeeId, agentId, installationId, incarnationId, grantId } = binding;
    for (const field of [tenantId, employeeId, agentId, installationId, incarnationId, grantId]) text(field, 'installation binding');
    requireOffice(this.employee(tenantId, employeeId).agent_id === agentId, 'NOT_FOUND', 'The employee binding is unavailable.');
    const current = this.physicalInstallation(tenantId, employeeId);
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
      !this.physicalInstallation(tenantId, employeeId) && !this.get(`SELECT 1 FROM revoked_installation_grants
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
