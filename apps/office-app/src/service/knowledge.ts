import { randomUUID } from 'node:crypto';
import type { EntityRef } from '../contracts.js';
import { employeePrincipal, HUMAN, iso, OfficeError, requireOffice, text, type EmployeeRow, type OfficeDb } from './database.js';
import { canManageOrgUnit, getEmployeeContext, getOrgUnit, readableOrgUnitIds } from './organization.js';
import { assertReference } from './read-model.js';

type Status = 'draft' | 'pending_review' | 'revision_requested' | 'published';
type Audience = 'department' | 'company';
type TaskRef = Readonly<{ entity_type: 'task'; id: string }>;
type Scope = { kind: 'employee'; employeeId: string } | { kind: 'org_unit'; unitId: string };

export interface SubmitKnowledge {
  title: string;
  body: string;
  sourceTasks?: readonly EntityRef[];
  scope?: 'personal' | 'organization';
  unit?: EntityRef;
  operationKey: string;
}

export interface KnowledgeObservation { knowledgeId: string; revision: number }
export type KnowledgeCommand =
  | { kind: 'edit'; oldText: string; newText: string; operationKey: string }
  | { kind: 'delete_personal'; operationKey: string }
  | { kind: 'submit_for_review'; operationKey: string }
  | { kind: 'share_to_unit'; unit: EntityRef; operationKey: string }
  | { kind: 'review'; decision: 'publish' | 'revise'; feedback?: string; audience?: 'department'; operationKey: string };

export interface KnowledgeReceipt extends KnowledgeObservation {
  status: Status;
  publishedVersion?: number;
}

interface KnowledgeDeletionReceipt {
  deletedKnowledgeId: string;
  revision: number;
}

export interface KnowledgeView extends KnowledgeReceipt {
  title: string;
  authored: boolean;
  body: string;
  sourceTasks: TaskRef[];
  audience?: Audience | 'personal';
  feedback?: string;
  publishedAt?: string;
  canEdit: boolean;
  canSubmit: boolean;
  canReview: boolean;
  canShare: boolean;
  canDelete: boolean;
}

export interface OwnerPublishedKnowledgeQuery { limit?: number; cursor?: string }
export interface OwnerPublishedKnowledgeSummary {
  knowledgeId: string;
  title: string;
  departmentId: string;
  publishedVersion: number;
  audience: Audience;
}
export interface OwnerPublishedKnowledgeDetail extends OwnerPublishedKnowledgeSummary {
  revision: number;
  body: string;
  sourceTasks: TaskRef[];
  publishedAt: string;
}
export interface CompanyKnowledgeReleaseInput { operationKey: string; expectedRevision: number; publishedVersion: number }

interface KnowledgeRow {
  tenant_id: string;
  knowledge_id: string;
  owner_kind: 'employee' | 'org_unit';
  owner_employee_id: string | null;
  owner_unit_id: string | null;
  author_id: string;
  title: string;
  aggregate_revision: number;
  status: Status;
  working_body: string | null;
  working_sources: string | null;
  feedback: string | null;
  published_version: number | null;
  company_version: number | null;
}

const unavailable = 'The requested object is unavailable.';
const bodyLimit = 16384;

function requireKey(key: unknown): asserts key is string {
  requireOffice(typeof key === 'string' && /^[!-~]{1,128}$/.test(key), 'INVALID_INPUT',
    'Use a visible ASCII operation key of 1 to 128 characters.');
}

function sourceRefs(db: OfficeDb, tenantId: string, principal: string, input: unknown): TaskRef[] {
  requireOffice(Array.isArray(input) && input.length <= 32, 'INVALID_INPUT', 'Choose up to 32 current Task sources.');
  return input.map(item => {
    requireOffice(item && typeof item === 'object' && item.entity_type === 'task' && Object.keys(item).length === 2,
      'INVALID_INPUT', 'Only current Office tasks may be linked.');
    text(item.id, 'task ID');
    const ref = { entity_type: 'task' as const, id: item.id };
    assertReference(db, tenantId, principal, ref);
    return ref;
  });
}

function receipt(row: KnowledgeRow): KnowledgeReceipt {
  return { knowledgeId: row.knowledge_id, status: row.status, revision: row.aggregate_revision,
    ...(row.published_version === null ? {} : { publishedVersion: row.published_version }) };
}

function publishedRecord(db: OfficeDb, row: KnowledgeRow, version = row.published_version) {
  const publication = db.get<{ version: number; body: string; source_tasks: string; published_at: number;
    publication_revision: number; scope_kind: 'personal' | 'org_unit' | 'company' }>(
    `SELECT version, body, source_tasks, published_at, publication_revision, scope_kind FROM knowledge_versions
      WHERE tenant_id = ? AND knowledge_id = ? AND version = ?`, row.tenant_id, row.knowledge_id, version);
  requireOffice(publication, 'KNOWLEDGE_UNAVAILABLE', 'The published Knowledge version is unavailable.');
  return publication;
}

function access(db: OfficeDb, actor: EmployeeRow, row: KnowledgeRow, units: ReadonlySet<string>) {
  const personalOwner = row.owner_kind === 'employee' && row.owner_employee_id === actor.employee_id;
  const unit = row.owner_unit_id;
  const unitReader = unit !== null && units.has(unit);
  const unitHead = unitReader && canManageOrgUnit(db, actor, unit);
  const editor = personalOwner || unitHead || unitReader && row.author_id === actor.employee_id;
  return { personalOwner, unitReader, unitHead, editor };
}

function view(db: OfficeDb, actor: EmployeeRow, row: KnowledgeRow, units: ReadonlySet<string>): KnowledgeView | undefined {
  const { personalOwner, unitReader, unitHead, editor } = access(db, actor, row, units);
  const working = (editor || unitHead) && row.status !== 'published';
  const version = personalOwner || unitReader ? row.published_version : row.company_version;
  if (!working && version === null) return undefined;
  const publication = working ? undefined : publishedRecord(db, row, version);
  const body = publication?.body ?? row.working_body;
  const sources = publication?.source_tasks ?? row.working_sources;
  requireOffice(body !== null && sources !== null, 'KNOWLEDGE_UNAVAILABLE', 'This Knowledge body is unavailable.');
  const principal = employeePrincipal(actor.employee_id);
  let links: TaskRef[];
  try { links = sourceRefs(db, actor.tenant_id, principal, JSON.parse(sources)); }
  catch (error) {
    if (!(error instanceof OfficeError) || error.code !== 'NOT_FOUND') throw error;
    return undefined;
  }
  const canEdit = editor && row.status !== 'pending_review';
  return {
    knowledgeId: row.knowledge_id, title: row.title, authored: row.author_id === actor.employee_id, body, sourceTasks: links,
    status: publication ? 'published' : row.status,
    revision: editor ? row.aggregate_revision : publication?.publication_revision ?? row.aggregate_revision,
    ...(publication ? { publishedVersion: publication.version, publishedAt: iso(publication.published_at),
      audience: publication.scope_kind === 'personal' ? 'personal' : publication.scope_kind === 'company' ? 'company' : 'department' } :
      row.published_version !== null ? { publishedVersion: row.published_version } : {}),
    ...(working && row.feedback !== null ? { feedback: row.feedback } : {}),
    canEdit, canSubmit: canEdit && (row.status === 'draft' || row.status === 'revision_requested'),
    canReview: unitHead && row.author_id !== actor.employee_id && row.status === 'pending_review',
    canShare: personalOwner && row.status === 'published',
    canDelete: personalOwner,
  };
}

function getRow(db: OfficeDb, tenantId: string, id: string): KnowledgeRow {
  text(id, 'knowledge ID');
  const row = db.get<KnowledgeRow>('SELECT * FROM knowledge WHERE tenant_id = ? AND knowledge_id = ?', tenantId, id);
  requireOffice(row, 'NOT_FOUND', unavailable);
  return row;
}

export function readKnowledge(db: OfficeDb, actor: EmployeeRow, id: string): KnowledgeView {
  requireOffice(db.knowledgeEnabled && actor.active, 'NOT_FOUND', unavailable);
  const item = view(db, actor, getRow(db, actor.tenant_id, id), new Set(readableOrgUnitIds(db, actor)));
  requireOffice(item, 'NOT_FOUND', unavailable);
  return item;
}

export function visibleKnowledge(db: OfficeDb, actor: EmployeeRow, actionable: boolean, includeCompany = true): KnowledgeView[] {
  if (!db.knowledgeEnabled || !actor.active) return [];
  const units = new Set(readableOrgUnitIds(db, actor));
  const rows = db.all<KnowledgeRow>(`SELECT * FROM knowledge WHERE tenant_id = ? AND (
      owner_employee_id = ? OR owner_unit_id IN (SELECT value FROM json_each(?)) OR (? AND company_version IS NOT NULL))
    ORDER BY title, knowledge_id`, actor.tenant_id, actor.employee_id, JSON.stringify([...units]), Number(!actionable && includeCompany));
  return rows.flatMap(row => {
    const item = view(db, actor, row, units);
    return item && (!actionable || item.canReview || item.canSubmit) ? [item] : [];
  });
}

export function currentKnowledgeNotice(db: OfficeDb, actor: EmployeeRow, id: string, revision: number): boolean {
  try {
    const item = readKnowledge(db, actor, id);
    return item.revision === revision && (item.canReview || item.canSubmit);
  } catch (error) {
    if (error instanceof OfficeError && error.code === 'NOT_FOUND') return false;
    throw error;
  }
}

function ownerSpace(db: OfficeDb, tenantId: string, spaceId: string) {
  requireOffice(db.knowledgeEnabled && db.chief(tenantId).space_id === spaceId, 'NOT_FOUND', unavailable);
}

function ownerSummary(row: KnowledgeRow, version: number): OwnerPublishedKnowledgeSummary {
  return { knowledgeId: row.knowledge_id, title: row.title, departmentId: row.owner_unit_id!,
    publishedVersion: version, audience: row.company_version === version ? 'company' : 'department' };
}

export function listOwnerPublishedKnowledge(db: OfficeDb, tenantId: string, spaceId: string,
  { limit = 25, cursor }: OwnerPublishedKnowledgeQuery = {}): { items: OwnerPublishedKnowledgeSummary[]; nextCursor: string | null } {
  ownerSpace(db, tenantId, spaceId);
  requireOffice(Number.isSafeInteger(limit) && limit >= 1 && limit <= 50, 'INVALID_INPUT', 'Choose a limit between 1 and 50.');
  if (cursor !== undefined) text(cursor, 'knowledge cursor');
  const rows = db.all<KnowledgeRow & { published_version: number }>(`SELECT * FROM knowledge
    WHERE tenant_id = ? AND owner_kind = 'org_unit' AND status = 'published' AND published_version IS NOT NULL
      AND (? IS NULL OR knowledge_id > ?) ORDER BY knowledge_id LIMIT ?`, tenantId, cursor ?? null, cursor ?? null, limit + 1);
  const remaining = rows.length > limit;
  if (remaining) rows.pop();
  return { items: rows.map(row => ownerSummary(row, row.published_version)),
    nextCursor: remaining ? rows.at(-1)!.knowledge_id : null };
}

function settledPublication(db: OfficeDb, tenantId: string, knowledgeId: string) {
  const row = getRow(db, tenantId, knowledgeId);
  requireOffice(row.owner_kind === 'org_unit' && row.status === 'published' && row.published_version !== null, 'NOT_FOUND', unavailable);
  return row;
}

export function readOwnerPublishedKnowledge(db: OfficeDb, tenantId: string, spaceId: string,
  knowledgeId: string): OwnerPublishedKnowledgeDetail {
  ownerSpace(db, tenantId, spaceId);
  const row = settledPublication(db, tenantId, knowledgeId);
  const version = publishedRecord(db, row);
  return { ...ownerSummary(row, version.version), revision: row.aggregate_revision, body: version.body,
    sourceTasks: sourceRefs(db, tenantId, HUMAN, JSON.parse(version.source_tasks)), publishedAt: iso(version.published_at) };
}

export function publishCompanyKnowledge(db: OfficeDb, tenantId: string, spaceId: string, knowledgeId: string,
  { operationKey, expectedRevision, publishedVersion }: CompanyKnowledgeReleaseInput) {
  ownerSpace(db, tenantId, spaceId);
  text(knowledgeId, 'knowledge ID');
  requireKey(operationKey);
  requireOffice(Number.isSafeInteger(expectedRevision) && expectedRevision > 0 &&
    Number.isSafeInteger(publishedVersion) && publishedVersion > 0,
  'INVALID_INPUT', 'Use the exact observed Knowledge release revision and publication version.');
  return db.operation(tenantId, HUMAN, operationKey,
    { kind: 'publish_company_knowledge', knowledgeId, expectedRevision, publishedVersion }, () => {
      const row = settledPublication(db, tenantId, knowledgeId);
      requireOffice(row.aggregate_revision === expectedRevision && row.published_version === publishedVersion,
        'REVISION_CONFLICT', 'Inspect the current organization publication before approving it.');
      const version = publishedRecord(db, row);
      sourceRefs(db, tenantId, HUMAN, JSON.parse(version.source_tasks));
      if (row.company_version === publishedVersion) return { knowledgeId, publishedVersion, revision: expectedRevision, audience: 'company' as const };
      const revision = expectedRevision + 1;
      db.run('UPDATE knowledge SET company_version = ?, aggregate_revision = ? WHERE tenant_id = ? AND knowledge_id = ?',
        publishedVersion, revision, tenantId, knowledgeId);
      db.run(`UPDATE knowledge_versions SET scope_kind = 'company' WHERE tenant_id = ? AND knowledge_id = ? AND version = ?`,
        tenantId, knowledgeId, publishedVersion);
      db.bumpHome(tenantId, db.all<{ employee_id: string }>(
        'SELECT employee_id FROM employees WHERE tenant_id = ? AND active = 1', tenantId).map(employee => employee.employee_id));
      return { knowledgeId, publishedVersion, revision, audience: 'company' as const };
    });
}

function targetScope(db: OfficeDb, actor: EmployeeRow, unit?: EntityRef): Scope {
  requireOffice(unit === undefined || unit.entity_type === 'department' || unit.entity_type === 'org_unit',
    'INVALID_INPUT', 'Choose an organization unit.');
  const unitId = unit?.id ?? getEmployeeContext(db, actor.tenant_id, actor.employee_id).unit.unit_id;
  requireOffice(readableOrgUnitIds(db, actor).includes(unitId), 'NOT_FOUND', unavailable);
  return { kind: 'org_unit', unitId };
}

function installPublication(db: OfficeDb, row: KnowledgeRow, actor: EmployeeRow, body: string, sources: string, revision: number) {
  const version = (row.published_version ?? 0) + 1;
  db.run(`INSERT INTO knowledge_versions (tenant_id, knowledge_id, version, body, source_tasks, scope_kind, scope_unit_id, reviewer_id,
    published_at, publication_revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, row.tenant_id, row.knowledge_id, version, body, sources,
  row.owner_kind === 'employee' ? 'personal' : 'org_unit', row.owner_unit_id, actor.employee_id, db.now(), revision);
  db.run(`UPDATE knowledge SET status = 'published', aggregate_revision = ?, published_version = ?,
    working_body = NULL, working_sources = NULL, feedback = NULL WHERE tenant_id = ? AND knowledge_id = ?`,
  revision, version, row.tenant_id, row.knowledge_id);
  const audience = row.owner_unit_id === null ? [actor.employee_id] : db.all<EmployeeRow>(
    'SELECT * FROM employees WHERE tenant_id = ? AND active = 1', row.tenant_id)
    .filter(employee => readableOrgUnitIds(db, employee).includes(row.owner_unit_id!)).map(employee => employee.employee_id);
  db.bumpHome(row.tenant_id, audience);
  return { knowledgeId: row.knowledge_id, status: 'published' as const, revision, publishedVersion: version };
}

function createKnowledge(db: OfficeDb, actor: EmployeeRow, scope: Scope, title: string, body: string, links: TaskRef[]): KnowledgeReceipt {
  const { tenant_id: tenantId, employee_id: employeeId } = actor;
  const knowledgeId = randomUUID();
  const bodySources = JSON.stringify(links);
  const unit = scope.kind === 'org_unit' ? getOrgUnit(db, tenantId, scope.unitId) : undefined;
  const headId = unit?.head_employee_id;
  const direct = !headId || headId === employeeId;
  if (headId) requireOffice(db.installation(tenantId, headId), 'INSTALLATION_UNAVAILABLE', 'The current organization reviewer is unavailable.');
  db.run(`INSERT INTO knowledge (tenant_id, knowledge_id, owner_kind, owner_employee_id, owner_unit_id, author_id,
    title, aggregate_revision, status, working_body, working_sources) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'pending_review', ?, ?)`,
  tenantId, knowledgeId, scope.kind, scope.kind === 'employee' ? employeeId : null, unit?.unit_id ?? null, employeeId, title, body, bodySources);
  if (direct) return installPublication(db, getRow(db, tenantId, knowledgeId), actor, body, bodySources, 1);
  db.bumpHome(tenantId, [employeeId, headId]);
  db.enqueue(tenantId, headId, 'knowledge', knowledgeId, 1);
  return { knowledgeId, status: 'pending_review', revision: 1 };
}

export function submitKnowledge(db: OfficeDb, actor: EmployeeRow, input: SubmitKnowledge): KnowledgeReceipt {
  requireOffice(db.knowledgeEnabled && actor.active, 'INVALID_OPERATION', 'Knowledge is not enabled.');
  const { title, body, sourceTasks, operationKey } = input;
  text(title, 'knowledge title', 300);
  text(body, 'knowledge body', bodyLimit);
  requireKey(operationKey);
  requireOffice(input.scope === undefined || input.scope === 'organization' || input.scope === 'personal' && !input.unit,
    'INVALID_INPUT', 'Choose personal knowledge or an organization unit.');
  const principal = employeePrincipal(actor.employee_id);
  const links = sourceRefs(db, actor.tenant_id, principal, sourceTasks ?? []);
  const scope: Scope = input.scope === 'personal' ? { kind: 'employee', employeeId: actor.employee_id } : targetScope(db, actor, input.unit);
  return db.operation(actor.tenant_id, principal, operationKey, { kind: 'submit_knowledge', title, body, sourceTasks: links, scope },
    () => createKnowledge(db, actor, scope, title, body, links), { recheck: result => { readKnowledge(db, actor, result.knowledgeId); } });
}

export function changeKnowledge(db: OfficeDb, actor: EmployeeRow, observed: KnowledgeObservation,
  command: KnowledgeCommand): KnowledgeReceipt | KnowledgeDeletionReceipt {
  const { knowledgeId, revision } = observed;
  const { kind, operationKey } = command;
  requireKey(operationKey);
  requireOffice(Number.isSafeInteger(revision) && revision > 0, 'INVALID_INPUT', 'Inspect the current Knowledge revision.');
  const tenantId = actor.tenant_id;
  const principal = employeePrincipal(actor.employee_id);
  const intent = { kind: 'change_knowledge', observed, command };
  if (kind === 'delete_personal') {
    requireOffice(db.knowledgeEnabled && actor.active, 'NOT_FOUND', unavailable);
    return db.operation(tenantId, principal, operationKey, intent, () => {
      const owned = getRow(db, tenantId, knowledgeId);
      requireOffice(owned.owner_kind === 'employee' && owned.owner_employee_id === actor.employee_id, 'NOT_FOUND', unavailable);
      requireOffice(owned.aggregate_revision === revision, 'REVISION_CONFLICT', 'Inspect the latest Knowledge revision before retrying.');
      db.run('DELETE FROM knowledge_versions WHERE tenant_id = ? AND knowledge_id = ?', tenantId, knowledgeId);
      db.run('DELETE FROM knowledge WHERE tenant_id = ? AND knowledge_id = ?', tenantId, knowledgeId);
      db.bumpHome(tenantId, [actor.employee_id]);
      return { deletedKnowledgeId: knowledgeId, revision: revision + 1 };
    });
  }
  const row = getRow(db, actor.tenant_id, knowledgeId);
  const current = readKnowledge(db, actor, knowledgeId);
  return db.operation(tenantId, principal, operationKey, intent, () => {
      const permissions = access(db, actor, row, new Set(readableOrgUnitIds(db, actor)));
      const allowed = kind === 'review' ? permissions.unitHead && row.author_id !== actor.employee_id :
        kind === 'share_to_unit' ? permissions.personalOwner : permissions.editor;
      requireOffice(allowed, 'NOT_FOUND', unavailable);
      requireOffice(row.aggregate_revision === revision, 'REVISION_CONFLICT', 'Inspect the latest Knowledge revision before retrying.');
      if (kind === 'share_to_unit') {
        requireOffice(current.canShare, 'NOT_FOUND', unavailable);
        return createKnowledge(db, actor, targetScope(db, actor, command.unit), row.title, current.body, current.sourceTasks);
      }
      const next = revision + 1;
      const sources = JSON.stringify(current.sourceTasks);
      const headId = row.owner_unit_id === null ? null : getOrgUnit(db, row.tenant_id, row.owner_unit_id).head_employee_id;
      if (kind === 'edit') {
        requireOffice(current.canEdit, 'KNOWLEDGE_ACTION_UNAVAILABLE', 'Inspect the current Knowledge review.');
        text(command.oldText, 'old text', bodyLimit, true);
        text(command.newText, 'new text', bodyLimit, true);
        const match = current.body.indexOf(command.oldText);
        const unique = command.oldText === '' ? current.body === '' : match >= 0 && current.body.indexOf(command.oldText, match + 1) === -1;
        requireOffice(unique, 'EDIT_MATCH_NOT_UNIQUE', 'Select one exact occurrence in the working Knowledge body.');
        const body = current.body.slice(0, match) + command.newText + current.body.slice(match + command.oldText.length);
        text(body, 'knowledge body', bodyLimit);
        if (body === current.body) return receipt(row);
        if (headId === null || headId === actor.employee_id) return installPublication(db, row, actor, body, sources, next);
        const status = row.status === 'published' ? 'draft' : row.status;
        db.run(`UPDATE knowledge SET status = ?, working_body = ?, working_sources = ?, aggregate_revision = ?
          WHERE tenant_id = ? AND knowledge_id = ?`, status, body, sources, next, row.tenant_id, knowledgeId);
        db.bumpHome(row.tenant_id, [actor.employee_id, headId]);
        return { ...receipt(row), status, revision: next };
      }
      if (kind === 'review') {
        requireOffice(current.canReview, 'NOT_FOUND', unavailable);
        if (command.decision === 'publish') {
          requireOffice(command.audience === undefined || command.audience === 'department',
            'INVALID_INPUT', 'Publish to the owning organization unit.');
          if (command.feedback !== undefined) text(command.feedback, 'review feedback', 8192);
          return installPublication(db, row, actor, current.body, sources, next);
        }
        requireOffice(command.decision === 'revise' && command.audience === undefined, 'INVALID_INPUT', 'Choose a review decision.');
        text(command.feedback, 'review feedback', 8192);
      } else {
        requireOffice(kind === 'submit_for_review' && current.canSubmit && headId, 'KNOWLEDGE_ACTION_UNAVAILABLE',
          'Choose a current draft for review.');
      }
      const status = kind === 'review' ? 'revision_requested' : 'pending_review';
      const recipient = kind === 'review' ? row.author_id : headId!;
      db.run('UPDATE knowledge SET status = ?, feedback = ?, aggregate_revision = ? WHERE tenant_id = ? AND knowledge_id = ?',
        status, kind === 'review' ? command.feedback! : null, next, row.tenant_id, knowledgeId);
      db.bumpHome(row.tenant_id, [actor.employee_id, recipient]);
      if (db.installation(row.tenant_id, recipient)) db.enqueue(row.tenant_id, recipient, 'knowledge', knowledgeId, next);
      return { ...receipt(row), status, revision: next };
    }, { recheck: result => { readKnowledge(db, actor, result.knowledgeId); } });
}
