export const SCHEMA_VERSION = 5;
export const CALENDAR_SCHEMA_VERSION = 6;
export const FIRST_KNOWLEDGE_SCHEMA_VERSION = 7;
export const KNOWLEDGE_SCHEMA_VERSION = 8;

export const GRANT_HISTORY = `
CREATE TABLE revoked_installation_grants (
  tenant_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  incarnation_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  revoked_at INTEGER NOT NULL,
  restored_to_grant_id TEXT,
  PRIMARY KEY (tenant_id, employee_id, installation_id, incarnation_id, grant_id),
  FOREIGN KEY (tenant_id, employee_id, installation_id, incarnation_id)
    REFERENCES installations(tenant_id, employee_id, installation_id, incarnation_id)
) STRICT;
`;

const outboxSchema = (mode: 'core' | 'calendar' | 'knowledge') => `
CREATE TABLE outbox (
  request_id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  incarnation_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  home_projection_seq INTEGER NOT NULL,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('message', 'task'${mode === 'core' ? '' : ", 'reminder'"}${mode === 'knowledge' ? ", 'knowledge'" : ''})),
  subject_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  accepted_at INTEGER,
  handed_off_at INTEGER,${mode === 'knowledge' ? `
  subject_revision INTEGER CHECK (subject_revision > 0),
  CHECK ((subject_type = 'knowledge') = (subject_revision IS NOT NULL)),` : ''}
  FOREIGN KEY (tenant_id, employee_id, installation_id, incarnation_id)
    REFERENCES installations(tenant_id, employee_id, installation_id, incarnation_id)
) STRICT;
CREATE INDEX pending_outbox ON outbox(created_at, request_id) WHERE accepted_at IS NULL;
CREATE INDEX outbox_source ON outbox(tenant_id, subject_type, subject_id, employee_id);
`;

export const SCHEMA = `
CREATE TABLE tenants (
  tenant_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  overview TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)
) STRICT;

CREATE TABLE departments (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  department_id TEXT NOT NULL,
  name TEXT NOT NULL,
  overview TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, department_id)
) STRICT;

CREATE TABLE employees (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  employee_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('chief', 'department_router', 'executor')),
  department_id TEXT,
  profile TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1,
  home_projection_seq INTEGER NOT NULL DEFAULT 1,
  my_role_revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, employee_id),
  UNIQUE (space_id, agent_id),
  FOREIGN KEY (tenant_id, department_id) REFERENCES departments(tenant_id, department_id),
  CHECK ((role = 'chief') = (department_id IS NULL))
) STRICT;
CREATE UNIQUE INDEX one_chief ON employees(tenant_id) WHERE role = 'chief' AND active = 1;
CREATE UNIQUE INDEX one_router ON employees(tenant_id, department_id)
  WHERE role = 'department_router' AND active = 1;

CREATE TABLE installations (
  tenant_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  incarnation_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (tenant_id, employee_id, installation_id, incarnation_id),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, employee_id)
) STRICT;
CREATE UNIQUE INDEX one_current_installation ON installations(tenant_id, employee_id)
  WHERE revoked_at IS NULL;

${GRANT_HISTORY}

CREATE TABLE worker_launches (
  binding_id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  incarnation_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  launch_id TEXT NOT NULL,
  host_epoch INTEGER NOT NULL,
  credential_digest TEXT NOT NULL UNIQUE,
  runtime_instance_id TEXT,
  released_at INTEGER,
  FOREIGN KEY (tenant_id, employee_id, installation_id, incarnation_id)
    REFERENCES installations(tenant_id, employee_id, installation_id, incarnation_id),
  UNIQUE (space_id, host_epoch, runtime_instance_id)
) STRICT;
CREATE UNIQUE INDEX one_unreleased_launch ON worker_launches(tenant_id, employee_id)
  WHERE released_at IS NULL;

CREATE TABLE worker_registrations (
  registration_id TEXT PRIMARY KEY NOT NULL,
  binding_id TEXT NOT NULL REFERENCES worker_launches(binding_id),
  state TEXT NOT NULL CHECK (state IN ('opening', 'ready', 'invalid', 'released_verified')),
  lease_expires_at INTEGER NOT NULL,
  last_published_seq INTEGER NOT NULL DEFAULT 0,
  last_attempt_no INTEGER NOT NULL DEFAULT 0,
  last_attempt_seq INTEGER NOT NULL DEFAULT 0,
  source_epoch INTEGER,
  healthy INTEGER NOT NULL DEFAULT 0 CHECK (healthy IN (0, 1))
) STRICT;
CREATE UNIQUE INDEX one_open_registration ON worker_registrations(binding_id)
  WHERE state IN ('opening', 'ready');

CREATE TABLE conversations (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  conversation_id TEXT NOT NULL,
  participant_a TEXT NOT NULL,
  participant_b TEXT NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, conversation_id),
  UNIQUE (tenant_id, participant_a, participant_b),
  CHECK (participant_a < participant_b)
) STRICT;

CREATE TABLE messages (
  tenant_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  author TEXT NOT NULL,
  content TEXT NOT NULL,
  links TEXT NOT NULL,
  mentions TEXT NOT NULL,
  quoted_context TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, message_id),
  UNIQUE (tenant_id, conversation_id, seq),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations(tenant_id, conversation_id)
) STRICT;

CREATE TABLE read_states (
  tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  principal TEXT NOT NULL,
  last_read_seq INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, conversation_id, principal),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations(tenant_id, conversation_id)
) STRICT;

CREATE TABLE tasks (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  task_id TEXT NOT NULL,
  parent_id TEXT,
  title TEXT NOT NULL,
  assignee_id TEXT NOT NULL,
  reviewer_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('assigned', 'pending_review', 'revision_requested', 'accepted', 'cancelled')),
  revision INTEGER NOT NULL,
  req_version INTEGER NOT NULL,
  latest_submission_id TEXT,
  due_at INTEGER,
  origin_message_id TEXT,
  internal_only INTEGER NOT NULL CHECK (internal_only IN (0, 1)),
  cleanup_status TEXT CHECK (cleanup_status IN ('cleanup_pending', 'settled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, task_id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES tasks(tenant_id, task_id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES employees(tenant_id, employee_id),
  FOREIGN KEY (tenant_id, reviewer_id) REFERENCES employees(tenant_id, employee_id),
  FOREIGN KEY (tenant_id, origin_message_id) REFERENCES messages(tenant_id, message_id),
  CHECK (assignee_id <> reviewer_id),
  CHECK ((status = 'cancelled') = (cleanup_status IS NOT NULL)),
  CHECK (
    (parent_id IS NULL AND ((origin_message_id IS NOT NULL) <> internal_only))
    OR (parent_id IS NOT NULL AND origin_message_id IS NULL AND internal_only = 0)
  )
) STRICT;
CREATE INDEX tasks_by_parent ON tasks(tenant_id, parent_id);
CREATE INDEX tasks_by_assignee ON tasks(tenant_id, assignee_id, updated_at);
CREATE INDEX tasks_by_reviewer ON tasks(tenant_id, reviewer_id, updated_at);
CREATE INDEX tasks_by_origin ON tasks(tenant_id, origin_message_id);

CREATE TABLE requirements (
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  req_version INTEGER NOT NULL,
  author_id TEXT NOT NULL,
  brief TEXT NOT NULL,
  reason TEXT,
  links TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, task_id, req_version),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks(tenant_id, task_id),
  FOREIGN KEY (tenant_id, author_id) REFERENCES employees(tenant_id, employee_id)
) STRICT;

CREATE TABLE submissions (
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  sub_version INTEGER NOT NULL,
  req_version INTEGER NOT NULL,
  submitter_id TEXT NOT NULL,
  result TEXT NOT NULL,
  links TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, task_id, sub_version),
  UNIQUE (tenant_id, submission_id),
  FOREIGN KEY (tenant_id, task_id, req_version) REFERENCES requirements(tenant_id, task_id, req_version),
  FOREIGN KEY (tenant_id, submitter_id) REFERENCES employees(tenant_id, employee_id)
) STRICT;

CREATE TABLE task_changes (
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('accept', 'revise', 'update_requirements', 'reassign')),
  req_version INTEGER NOT NULL,
  sub_version INTEGER,
  actor_id TEXT NOT NULL,
  feedback TEXT,
  old_assignee_id TEXT,
  new_assignee_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, task_id, revision),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks(tenant_id, task_id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES employees(tenant_id, employee_id)
) STRICT;

CREATE TABLE cancellation_entries (
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  phase_order INTEGER NOT NULL,
  entry_id TEXT NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('cancel_request', 'assignee_report', 'reviewer_confirmation', 'grant', 'revoke')),
  actor TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  reason TEXT NOT NULL,
  external_effects TEXT CHECK (external_effects IN ('none', 'settled', 'unknown')),
  partial_result TEXT,
  links TEXT NOT NULL,
  grant_id TEXT,
  report_entry_id TEXT,
  verification_id TEXT,
  operation_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, task_id, revision, phase_order),
  UNIQUE (tenant_id, entry_id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks(tenant_id, task_id)
) STRICT;

CREATE TABLE cleanup_grants (
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  duty TEXT NOT NULL CHECK (duty IN ('report', 'confirm')),
  substitute TEXT NOT NULL,
  original TEXT NOT NULL,
  reason TEXT NOT NULL,
  incapacity_evidence TEXT NOT NULL,
  created_revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoked_reason TEXT,
  PRIMARY KEY (tenant_id, task_id, grant_id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks(tenant_id, task_id)
) STRICT;
CREATE UNIQUE INDEX one_cleanup_grant ON cleanup_grants(tenant_id, task_id, duty) WHERE revoked_at IS NULL;

CREATE TABLE human_verifications (
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  verification_id TEXT NOT NULL,
  observed_revision INTEGER NOT NULL,
  external_effects TEXT NOT NULL CHECK (external_effects IN ('none', 'settled', 'unknown')),
  conclusion TEXT NOT NULL,
  evidence TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, task_id, verification_id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks(tenant_id, task_id)
) STRICT;

CREATE TABLE human_deliveries (
  tenant_id TEXT NOT NULL,
  root_task_id TEXT NOT NULL,
  terminal_revision INTEGER NOT NULL,
  human_target TEXT NOT NULL,
  receipt_id TEXT NOT NULL,
  operation_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'unknown', 'delivered')),
  delivered_message_id TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, root_task_id, terminal_revision, human_target),
  UNIQUE (tenant_id, delivered_message_id),
  FOREIGN KEY (tenant_id, root_task_id) REFERENCES tasks(tenant_id, task_id),
  FOREIGN KEY (tenant_id, delivered_message_id) REFERENCES messages(tenant_id, message_id)
) STRICT;

CREATE TABLE operation_receipts (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  principal TEXT NOT NULL,
  operation_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, principal, operation_key)
) STRICT;

${outboxSchema('core')}
`;

export const CALENDAR_SCHEMA = `
CREATE TABLE reminders (
  tenant_id TEXT NOT NULL,
  reminder_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  incarnation_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  trigger_at INTEGER NOT NULL,
  note TEXT NOT NULL,
  source_task_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'due', 'acknowledged', 'cancelled')),
  revision INTEGER NOT NULL CHECK (revision > 0),
  PRIMARY KEY (tenant_id, reminder_id),
  FOREIGN KEY (tenant_id, employee_id, installation_id, incarnation_id)
    REFERENCES installations(tenant_id, employee_id, installation_id, incarnation_id),
  FOREIGN KEY (tenant_id, source_task_id) REFERENCES tasks(tenant_id, task_id)
) STRICT;
CREATE INDEX scheduled_reminders ON reminders(trigger_at, tenant_id, reminder_id) WHERE status = 'scheduled';
CREATE INDEX owner_reminders ON reminders(tenant_id, employee_id, trigger_at, reminder_id);

`;

const migrateOutbox = (mode: 'calendar' | 'knowledge') => `
ALTER TABLE outbox RENAME TO previous_outbox;
DROP INDEX pending_outbox;
DROP INDEX outbox_source;
DROP INDEX IF EXISTS one_reminder_occurrence;
${outboxSchema(mode)}
INSERT INTO outbox
 (request_id, tenant_id, employee_id, installation_id, incarnation_id, grant_id,
  home_projection_seq, subject_type, subject_id, created_at, accepted_at, handed_off_at)
SELECT request_id, tenant_id, employee_id, installation_id, incarnation_id, grant_id,
 home_projection_seq, subject_type, subject_id, created_at, accepted_at, handed_off_at
FROM previous_outbox;
DROP TABLE previous_outbox;
CREATE UNIQUE INDEX one_reminder_occurrence ON outbox(tenant_id, subject_id) WHERE subject_type = 'reminder';
`;

export const CALENDAR_MIGRATION = CALENDAR_SCHEMA + migrateOutbox('calendar');

const knowledgeSchema = (revisioned: boolean) => `
CREATE TABLE knowledge (
  tenant_id TEXT NOT NULL,
  knowledge_id TEXT NOT NULL,
  department_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  title TEXT NOT NULL,
  aggregate_revision INTEGER NOT NULL CHECK (aggregate_revision > 0),
  status TEXT NOT NULL CHECK (status IN ('pending_review', 'revision_requested', 'published'${revisioned ? ", 'draft'" : ''})),
  working_body TEXT,
  working_sources TEXT,
  feedback TEXT,
  published_version INTEGER CHECK (published_version > 0),
  PRIMARY KEY (tenant_id, knowledge_id),
  FOREIGN KEY (tenant_id, department_id) REFERENCES departments(tenant_id, department_id),
  FOREIGN KEY (tenant_id, author_id) REFERENCES employees(tenant_id, employee_id),
  ${revisioned ?
    "CHECK (status NOT IN ('draft', 'published') OR published_version IS NOT NULL)," :
    "CHECK ((status = 'published') = (published_version IS NOT NULL)),"}
  CHECK ((status <> 'published') = (working_body IS NOT NULL)),
  CHECK ((status <> 'published') = (working_sources IS NOT NULL)),
  CHECK ((status = 'revision_requested') = (feedback IS NOT NULL))
) STRICT;
CREATE INDEX knowledge_in_department ON knowledge(tenant_id, department_id, status, knowledge_id);

CREATE TABLE knowledge_versions (
  tenant_id TEXT NOT NULL,
  knowledge_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  body TEXT NOT NULL,
  source_tasks TEXT NOT NULL,
  reviewer_id TEXT NOT NULL,
  published_at INTEGER NOT NULL,${revisioned ? `
  publication_revision INTEGER NOT NULL CHECK (publication_revision > 0),` : ''}
  PRIMARY KEY (tenant_id, knowledge_id, version),
  FOREIGN KEY (tenant_id, knowledge_id) REFERENCES knowledge(tenant_id, knowledge_id),
  FOREIGN KEY (tenant_id, reviewer_id) REFERENCES employees(tenant_id, employee_id)
) STRICT;
`;

export const KNOWLEDGE_V7_MIGRATION = knowledgeSchema(false) + migrateOutbox('knowledge');
export const KNOWLEDGE_MIGRATION = knowledgeSchema(true) + migrateOutbox('knowledge');

export const KNOWLEDGE_V8_MIGRATION = `
ALTER TABLE knowledge_versions RENAME TO previous_knowledge_versions;
ALTER TABLE knowledge RENAME TO previous_knowledge;
DROP INDEX knowledge_in_department;
${knowledgeSchema(true)}
INSERT INTO knowledge
  (tenant_id, knowledge_id, department_id, author_id, title, aggregate_revision, status,
   working_body, working_sources, feedback, published_version)
SELECT tenant_id, knowledge_id, department_id, author_id, title, aggregate_revision, status,
  working_body, working_sources, feedback, published_version
FROM previous_knowledge;
INSERT INTO knowledge_versions
  (tenant_id, knowledge_id, version, body, source_tasks, reviewer_id, published_at, publication_revision)
SELECT v.tenant_id, v.knowledge_id, v.version, v.body, v.source_tasks, v.reviewer_id, v.published_at,
  CASE WHEN k.status = 'published' AND k.published_version = v.version THEN k.aggregate_revision END
FROM previous_knowledge_versions v JOIN previous_knowledge k USING (tenant_id, knowledge_id);
DROP TABLE previous_knowledge_versions;
DROP TABLE previous_knowledge;
`;

// The first explicit staffing brief upgrades only that Office space.
export const STAFFING_POSITION_SCHEMA_VERSION = 10;
export const STAFFING_POSITION_MIGRATION = `ALTER TABLE employees ADD COLUMN position_brief TEXT
  CHECK (position_brief IS NULL OR length(CAST(position_brief AS BLOB)) BETWEEN 1 AND 2048)`;

export const TASK_HOLD_SCHEMA_VERSION = 11;
export const TASK_HOLD_MIGRATION = 'ALTER TABLE tasks ADD COLUMN held INTEGER NOT NULL DEFAULT 0 CHECK (held IN (0, 1))';

export const COMPANY_KNOWLEDGE_SCHEMA_VERSION = 12;
export const COMPANY_KNOWLEDGE_MIGRATION = 'ALTER TABLE knowledge ADD COLUMN company_version INTEGER CHECK (company_version > 0)';

export const ROUTER_HANDOFF_SCHEMA_VERSION = 13;
export const ROUTER_HANDOFF_MIGRATION = `
CREATE TABLE router_handoff_documents (
  tenant_id TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  department_id TEXT NOT NULL,
  outgoing_employee_id TEXT NOT NULL,
  outgoing_revision INTEGER NOT NULL CHECK (outgoing_revision > 0),
  outgoing_binding TEXT NOT NULL,
  incoming_employee_id TEXT NOT NULL,
  incoming_revision INTEGER NOT NULL CHECK (incoming_revision > 0),
  incoming_binding TEXT NOT NULL,
  body TEXT NOT NULL CHECK (length(CAST(body AS BLOB)) BETWEEN 1 AND 16384),
  incoming_notice_id TEXT UNIQUE REFERENCES outbox(request_id),
  acknowledged_at INTEGER,
  applied_order INTEGER CHECK (applied_order > 0 AND acknowledged_at IS NOT NULL),
  PRIMARY KEY (tenant_id, submission_id),
  UNIQUE (tenant_id, applied_order),
  FOREIGN KEY (tenant_id, submission_id) REFERENCES submissions(tenant_id, submission_id),
  FOREIGN KEY (tenant_id, department_id) REFERENCES departments(tenant_id, department_id),
  FOREIGN KEY (tenant_id, outgoing_employee_id) REFERENCES employees(tenant_id, employee_id),
  FOREIGN KEY (tenant_id, incoming_employee_id) REFERENCES employees(tenant_id, employee_id),
  CHECK (outgoing_employee_id <> incoming_employee_id)
) STRICT;
`;
