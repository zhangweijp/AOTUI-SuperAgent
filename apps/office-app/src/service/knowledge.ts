import { randomUUID } from 'node:crypto';
import type { EntityRef } from '../contracts.js';
import { employeePrincipal, iso, OfficeError, requireOffice, text, type EmployeeRow, type OfficeDb } from './database.js';
import { assertReference } from './read-model.js';

type Status = 'draft' | 'pending_review' | 'revision_requested' | 'published';
type TaskRef = Readonly<{ entity_type: 'task'; id: string }>;

export interface SubmitKnowledge {
  title: string;
  body: string;
  sourceTasks?: readonly EntityRef[];
  operationKey: string;
}

export interface KnowledgeObservation { knowledgeId: string; revision: number }
export type KnowledgeCommand =
  | { kind: 'edit'; oldText: string; newText: string; operationKey: string }
  | { kind: 'submit_for_review'; operationKey: string }
  | { kind: 'review'; decision: 'publish' | 'revise'; feedback?: string; audience?: 'department'; operationKey: string };

export interface KnowledgeReceipt extends KnowledgeObservation {
  status: Status;
  publishedVersion?: number;
}

export interface KnowledgeView extends KnowledgeReceipt {
  title: string;
  authored: boolean;
  body?: string;
  sourceTasks?: TaskRef[];
  feedback?: string;
  publishedAt?: string;
  canEdit: boolean;
  canSubmit: boolean;
  canReview: boolean;
}

interface KnowledgeRow {
  tenant_id: string;
  knowledge_id: string;
  department_id: string;
  author_id: string;
  title: string;
  aggregate_revision: number;
  status: Status;
  working_body: string | null;
  working_sources: string | null;
  feedback: string | null;
  published_version: number | null;
}

const unavailable = 'The requested object is unavailable.';
const bodyLimit = 16384;

function requireKey(key: unknown): asserts key is string {
  requireOffice(typeof key === 'string' && /^[!-~]{1,128}$/.test(key), 'INVALID_INPUT',
    'Use a visible ASCII operation key of 1 to 128 characters.');
}

function isReviewer(actor: EmployeeRow, row: KnowledgeRow): boolean {
  return actor.active === 1 && actor.tenant_id === row.tenant_id && actor.department_id === row.department_id &&
    actor.role === 'department_router' && actor.employee_id !== row.author_id;
}

function canAuthor(actor: EmployeeRow, row: KnowledgeRow): boolean {
  return actor.active === 1 && actor.tenant_id === row.tenant_id && actor.department_id === row.department_id &&
    actor.role === 'executor' && actor.employee_id === row.author_id;
}

function departmentReviewer(db: OfficeDb, tenantId: string, departmentId: string): EmployeeRow {
  const reviewer = db.get<EmployeeRow>(`SELECT * FROM employees WHERE tenant_id = ? AND department_id = ?
    AND role = 'department_router' AND active = 1`, tenantId, departmentId);
  requireOffice(reviewer, 'NOT_FOUND', 'The current department reviewer is unavailable.');
  return reviewer;
}

function readRow(db: OfficeDb, actor: EmployeeRow, id: string): KnowledgeRow {
  requireOffice(db.knowledgeEnabled, 'NOT_FOUND', unavailable);
  text(id, 'knowledge ID');
  const row = db.get<KnowledgeRow>('SELECT * FROM knowledge WHERE tenant_id = ? AND knowledge_id = ?', actor.tenant_id, id);
  requireOffice(row && actor.active && actor.department_id === row.department_id &&
    (row.published_version !== null || canAuthor(actor, row) || isReviewer(actor, row)), 'NOT_FOUND', unavailable);
  return row;
}

function sourceRefs(db: OfficeDb, actor: EmployeeRow, input: unknown): TaskRef[] {
  requireOffice(Array.isArray(input) && input.length <= 32, 'INVALID_INPUT', 'Choose up to 32 current Task sources.');
  return input.map(item => {
    requireOffice(item && typeof item === 'object' && item.entity_type === 'task' && Object.keys(item).length === 2,
      'INVALID_INPUT', 'Only current Office tasks may be linked.');
    text(item.id, 'task ID');
    const ref = { entity_type: 'task' as const, id: item.id };
    assertReference(db, actor.tenant_id, employeePrincipal(actor.employee_id), ref);
    return ref;
  });
}

function receipt(row: KnowledgeRow): KnowledgeReceipt {
  return { knowledgeId: row.knowledge_id, status: row.status, revision: row.aggregate_revision,
    ...(row.published_version === null ? {} : { publishedVersion: row.published_version }) };
}

function publishedRecord(db: OfficeDb, row: KnowledgeRow) {
  const version = db.get<{ version: number; body: string; source_tasks: string; published_at: number; publication_revision: number }>(
    `SELECT version, body, source_tasks, published_at, publication_revision FROM knowledge_versions
      WHERE tenant_id = ? AND knowledge_id = ? AND version = ?`, row.tenant_id, row.knowledge_id, row.published_version);
  requireOffice(version, 'KNOWLEDGE_UNAVAILABLE', 'The published Knowledge version is unavailable.');
  return version;
}

function view(db: OfficeDb, actor: EmployeeRow, row: KnowledgeRow): KnowledgeView {
  const author = canAuthor(actor, row), reviewer = isReviewer(actor, row);
  const version = row.published_version !== null && (row.status === 'published' || (!author && !reviewer)) ?
    publishedRecord(db, row) : undefined;
  const display = version ? { knowledgeId: row.knowledge_id, status: 'published' as const,
    revision: version.publication_revision, publishedVersion: version.version } : receipt(row);
  try {
    const rawSources = version?.source_tasks ?? row.working_sources;
    const body = version?.body ?? row.working_body;
    requireOffice(rawSources !== null && body !== null, 'KNOWLEDGE_UNAVAILABLE', 'This Knowledge body is unavailable.');
    const sourceTasks = sourceRefs(db, actor, JSON.parse(rawSources));
    const revising = (row.status === 'draft' || row.status === 'revision_requested') && author;
    return { ...display, title: row.title, authored: author, body, sourceTasks,
      ...(version || row.feedback === null ? {} : { feedback: row.feedback }),
      ...(version ? { publishedAt: iso(version.published_at) } : {}),
      canEdit: revising || (author && row.status === 'published'), canSubmit: revising,
      canReview: row.status === 'pending_review' && reviewer };
  } catch (error) {
    if (!(error instanceof OfficeError) || error.code !== 'NOT_FOUND') throw error;
    return { ...display, title: 'Knowledge details unavailable', authored: author, canEdit: false, canSubmit: false, canReview: false };
  }
}

export function readKnowledge(db: OfficeDb, actor: EmployeeRow, id: string): KnowledgeView {
  return view(db, actor, readRow(db, actor, id));
}

export function visibleKnowledge(db: OfficeDb, actor: EmployeeRow, actionable: boolean): KnowledgeView[] {
  if (!db.knowledgeEnabled || !actor.active || actor.department_id === null) return [];
  const rows = db.all<KnowledgeRow>(`SELECT * FROM knowledge WHERE tenant_id = ? AND department_id = ?
    AND (published_version IS NOT NULL OR author_id = ? OR ? = 1) ORDER BY title, knowledge_id`,
  actor.tenant_id, actor.department_id, actor.employee_id, Number(actor.role === 'department_router'));
  const items = rows.filter(row => row.published_version !== null || canAuthor(actor, row) || isReviewer(actor, row))
    .map(row => view(db, actor, row));
  return actionable ? items.filter(row => row.canReview || row.canSubmit) : items;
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

export function submitKnowledge(db: OfficeDb, actor: EmployeeRow, input: SubmitKnowledge): KnowledgeReceipt {
  requireOffice(db.knowledgeEnabled, 'INVALID_OPERATION', 'Knowledge is not enabled.');
  const { title, body, sourceTasks, operationKey } = input;
  text(title, 'knowledge title', 300);
  text(body, 'knowledge body', bodyLimit);
  requireKey(operationKey);
  const { tenant_id: tenantId, employee_id: employeeId, department_id: departmentId } = actor;
  requireOffice(actor.active && actor.role === 'executor' && departmentId !== null, 'FORBIDDEN',
    'This initial Knowledge path requires an employee with a current department reviewer.');
  const links = sourceRefs(db, actor, sourceTasks === undefined ? [] : sourceTasks);
  return db.operation(tenantId, employeePrincipal(employeeId), operationKey, { kind: 'submit_knowledge', title, body, sourceTasks: links }, () => {
    const reviewer = departmentReviewer(db, tenantId, departmentId);
    sourceRefs(db, reviewer, links);
    const knowledgeId = randomUUID();
    db.run(`INSERT INTO knowledge (tenant_id, knowledge_id, department_id, author_id, title, aggregate_revision,
      status, working_body, working_sources) VALUES (?, ?, ?, ?, ?, 1, 'pending_review', ?, ?)`,
    tenantId, knowledgeId, departmentId, employeeId, title, body, JSON.stringify(links));
    db.bumpHome(tenantId, [employeeId, reviewer.employee_id]);
    db.enqueue(tenantId, reviewer.employee_id, 'knowledge', knowledgeId, 1);
    return { knowledgeId, status: 'pending_review', revision: 1 } as const;
  }, { recheck: result => { readRow(db, actor, result.knowledgeId); } });
}

export function changeKnowledge(db: OfficeDb, actor: EmployeeRow, observed: KnowledgeObservation, command: KnowledgeCommand): KnowledgeReceipt {
  requireOffice(db.knowledgeEnabled, 'INVALID_OPERATION', 'Knowledge is not enabled.');
  const { knowledgeId, revision } = observed;
  const { kind, operationKey } = command;
  requireKey(operationKey);
  requireOffice(Number.isSafeInteger(revision) && revision > 0, 'INVALID_INPUT', 'Inspect the current Knowledge review.');
  requireOffice(kind === 'review' || kind === 'edit' || kind === 'submit_for_review', 'INVALID_OPERATION', 'Unknown Knowledge operation.');
  const row = readRow(db, actor, knowledgeId);
  requireOffice(kind === 'review' ? isReviewer(actor, row) : canAuthor(actor, row), 'NOT_FOUND', unavailable);
  return db.operation(actor.tenant_id, employeePrincipal(actor.employee_id), operationKey,
    { kind: 'change_knowledge', observed: { knowledgeId, revision }, command }, () => {
      requireOffice(row.aggregate_revision === revision, 'REVISION_CONFLICT', 'Inspect the latest Knowledge revision before retrying.');
      const startingDraft = kind === 'edit' && row.status === 'published';
      const revising = row.status === 'draft' || row.status === 'revision_requested';
      requireOffice(kind === 'review' ? row.status === 'pending_review' : startingDraft || revising,
        'KNOWLEDGE_ACTION_UNAVAILABLE', 'The requested action is not available for this Knowledge revision.');
      const prior = startingDraft ? publishedRecord(db, row) : undefined;
      const body = prior?.body ?? row.working_body, savedSources = prior?.source_tasks ?? row.working_sources;
      requireOffice(body !== null && savedSources !== null, 'KNOWLEDGE_UNAVAILABLE', 'This Knowledge body is unavailable.');
      const author = db.employee(row.tenant_id, row.author_id);
      requireOffice(canAuthor(author, row), 'NOT_FOUND', unavailable);
      const reviewer = departmentReviewer(db, row.tenant_id, row.department_id);
      const links = sourceRefs(db, author, JSON.parse(savedSources));
      sourceRefs(db, reviewer, links);
      const next = revision + 1;
      const parties = [author.employee_id, reviewer.employee_id];
      if (kind === 'edit') {
        text(command.oldText, 'old text', bodyLimit, true);
        text(command.newText, 'new text', bodyLimit, true);
        const first = body.indexOf(command.oldText);
        const unique = command.oldText === '' ? body === '' :
          first >= 0 && body.indexOf(command.oldText, first + 1) === -1;
        requireOffice(unique, 'EDIT_MATCH_NOT_UNIQUE', 'Select one exact occurrence in the working Knowledge body.');
        const updated = body.slice(0, first) + command.newText + body.slice(first + command.oldText.length);
        text(updated, 'knowledge body', bodyLimit);
        if (updated === body) return receipt(row);
        const status = startingDraft ? 'draft' : row.status;
        db.run(`UPDATE knowledge SET status = ?, working_body = ?, working_sources = ?, aggregate_revision = ?
          WHERE tenant_id = ? AND knowledge_id = ?`, status, updated, savedSources, next, row.tenant_id, knowledgeId);
        db.bumpHome(row.tenant_id, parties);
        return { ...receipt(row), status, revision: next };
      }
      if (kind === 'review' && command.decision === 'publish') {
        requireOffice(command.audience === undefined || command.audience === 'department',
          'INVALID_INPUT', 'This Knowledge path only publishes to the current department.');
        if (command.feedback !== undefined) text(command.feedback, 'review feedback', 8192);
        const version = (row.published_version ?? 0) + 1;
        db.run(`INSERT INTO knowledge_versions
          (tenant_id, knowledge_id, version, body, source_tasks, reviewer_id, published_at, publication_revision)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, row.tenant_id, knowledgeId, version, body, savedSources, reviewer.employee_id, db.now(), next);
        db.run(`UPDATE knowledge SET status = 'published', aggregate_revision = ?, published_version = ?,
          working_body = NULL, working_sources = NULL, feedback = NULL WHERE tenant_id = ? AND knowledge_id = ?`,
        next, version, row.tenant_id, knowledgeId);
        const audience = db.all<{ employee_id: string }>(
          'SELECT employee_id FROM employees WHERE tenant_id = ? AND department_id = ? AND active = 1', row.tenant_id, row.department_id);
        db.bumpHome(row.tenant_id, audience.map(member => member.employee_id));
        return { knowledgeId, status: 'published', revision: next, publishedVersion: version };
      }
      let status: 'revision_requested' | 'pending_review', feedback: string | null, recipient: string;
      if (kind === 'review') {
        requireOffice(command.decision === 'revise' && command.audience === undefined, 'INVALID_INPUT',
          'Use a review decision with feedback or publish to the department.');
        text(command.feedback, 'review feedback', 8192);
        status = 'revision_requested'; feedback = command.feedback; recipient = author.employee_id;
      } else {
        status = 'pending_review'; feedback = null; recipient = reviewer.employee_id;
      }
      db.run('UPDATE knowledge SET status = ?, feedback = ?, aggregate_revision = ? WHERE tenant_id = ? AND knowledge_id = ?',
        status, feedback, next, row.tenant_id, knowledgeId);
      db.bumpHome(row.tenant_id, parties);
      db.enqueue(row.tenant_id, recipient, 'knowledge', knowledgeId, next);
      return { ...receipt(row), status, revision: next };
    });
}
