import { CALENDAR_SCHEMA, CONVERSATION_SCHEMA, KNOWLEDGE_SCHEMA } from './collaboration-schema.js';
import { TASK_SCHEMA } from './task-schema.js';

export const UNIFIED_SCHEMA_VERSION = 21;
export const SCHEMA_VERSION = UNIFIED_SCHEMA_VERSION;

export const REQUIRED_V20_TABLES = [
  'tenants',
  'role_kinds',
  'role_kind_versions',
  'org_units',
  'org_unit_charter_versions',
  'org_unit_charter_proposals',
  'org_unit_charter_reviews',
  'positions',
  'position_brief_versions',
  'position_apps',
  'position_skills',
  'employees',
  'app_requests',
  'installations',
  'revoked_installation_grants',
  'worker_launches',
  'worker_registrations',
  'conversations',
  'messages',
  'channel_members',
  'read_states',
  'tasks',
  'requirements',
  'submissions',
  'task_changes',
  'cancellation_entries',
  'cleanup_grants',
  'human_verifications',
  'human_deliveries',
  'unit_handoffs',
  'unit_handoff_tasks',
  'reminders',
  'daily_review_runs',
  'knowledge',
  'knowledge_versions',
  'operation_receipts',
  'outbox',
] as const;

export const SCHEMA = `
CREATE TABLE tenants (
  tenant_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  overview TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE role_kinds (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  role_kind_id TEXT NOT NULL,
  code TEXT CHECK (code IS NULL OR code IN ('chief_router', 'department_router', 'executor')),
  name TEXT NOT NULL,
  current_version INTEGER NOT NULL CHECK (current_version > 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, role_kind_id),
  FOREIGN KEY (tenant_id, role_kind_id, current_version)
    REFERENCES role_kind_versions(tenant_id, role_kind_id, version)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE UNIQUE INDEX one_preset_role_kind ON role_kinds(tenant_id, code)
  WHERE code IS NOT NULL AND active = 1;

CREATE TABLE role_kind_versions (
  tenant_id TEXT NOT NULL,
  role_kind_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  name TEXT NOT NULL,
  instruction TEXT NOT NULL,
  work_loop TEXT NOT NULL,
  published_by TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, role_kind_id, version),
  FOREIGN KEY (tenant_id, role_kind_id) REFERENCES role_kinds(tenant_id, role_kind_id)
) STRICT;

CREATE TABLE org_units (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  unit_id TEXT NOT NULL,
  parent_id TEXT,
  name TEXT NOT NULL,
  overview TEXT NOT NULL,
  head_employee_id TEXT NOT NULL,
  accepting_work INTEGER NOT NULL DEFAULT 1 CHECK (accepting_work IN (0,1)),
  approval_task_id TEXT,
  approval_submission_id TEXT,
  notice_message_id TEXT,
  cobuild_task_id TEXT,
  system_role TEXT CHECK (system_role IS NULL OR system_role IN ('org_design', 'rapid_response')),
  charter_version INTEGER NOT NULL CHECK (charter_version > 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, unit_id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES org_units(tenant_id, unit_id),
  FOREIGN KEY (tenant_id, head_employee_id) REFERENCES employees(tenant_id, employee_id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, unit_id, charter_version) REFERENCES org_unit_charter_versions(tenant_id, unit_id, version)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((approval_task_id IS NULL) = (approval_submission_id IS NULL)),
  FOREIGN KEY (tenant_id,approval_task_id,approval_submission_id) REFERENCES submissions(tenant_id,task_id,submission_id),
  FOREIGN KEY (tenant_id,notice_message_id) REFERENCES messages(tenant_id,message_id),
  FOREIGN KEY (tenant_id,cobuild_task_id) REFERENCES tasks(tenant_id,task_id),
  CHECK (parent_id IS NULL OR parent_id <> unit_id),
  CHECK (parent_id IS NOT NULL OR system_role IS NULL)
) STRICT;
CREATE UNIQUE INDEX one_unit_per_approval ON org_units(tenant_id,approval_task_id,approval_submission_id)
  WHERE approval_task_id IS NOT NULL;
CREATE UNIQUE INDEX one_root_org_unit ON org_units(tenant_id) WHERE parent_id IS NULL AND active = 1;
CREATE UNIQUE INDEX one_system_org_unit ON org_units(tenant_id, system_role)
  WHERE system_role IS NOT NULL AND active = 1;
CREATE INDEX org_units_by_parent ON org_units(tenant_id, parent_id) WHERE active = 1;
CREATE INDEX org_units_by_head ON org_units(tenant_id, head_employee_id) WHERE active = 1;

CREATE TABLE org_unit_charter_versions (
  tenant_id TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  body TEXT NOT NULL,
  published_by TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, unit_id, version),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES org_units(tenant_id, unit_id)
) STRICT;

CREATE TABLE org_unit_charter_proposals (
  tenant_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  base_version INTEGER NOT NULL CHECK (base_version > 0),
  candidate_version INTEGER NOT NULL DEFAULT 1 CHECK (candidate_version > 0),
  proposed_name TEXT,
  candidate_body TEXT NOT NULL,
  proposer_principal TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN (
    'pending_review',
    'reviewed',
    'superseded',
    'published',
    'rejected',
    'withdrawn'
  )),
  decision TEXT CHECK (decision IS NULL OR decision IN ('approve', 'reject', 'request_changes')),
  decision_by TEXT,
  decision_reason TEXT,
  decision_at INTEGER,
  published_version INTEGER CHECK (published_version IS NULL OR published_version > 0),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, proposal_id, candidate_version),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES org_units(tenant_id, unit_id),
  FOREIGN KEY (tenant_id, unit_id, base_version) REFERENCES org_unit_charter_versions(tenant_id, unit_id, version),
  FOREIGN KEY (tenant_id, unit_id, published_version) REFERENCES org_unit_charter_versions(tenant_id, unit_id, version)
) STRICT;
CREATE UNIQUE INDEX one_open_charter_proposal ON org_unit_charter_proposals(tenant_id, unit_id)
  WHERE state IN ('pending_review', 'reviewed');

CREATE TABLE org_unit_charter_reviews (
  tenant_id TEXT NOT NULL,
  review_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  candidate_version INTEGER NOT NULL CHECK (candidate_version > 0),
  reviewer_employee_id TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('approve', 'oppose', 'request_changes')),
  comment TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, review_id),
  UNIQUE (tenant_id, proposal_id, candidate_version, reviewer_employee_id),
  FOREIGN KEY (tenant_id, proposal_id, candidate_version) REFERENCES org_unit_charter_proposals(tenant_id, proposal_id, candidate_version),
  FOREIGN KEY (tenant_id, reviewer_employee_id) REFERENCES employees(tenant_id, employee_id)
) STRICT;
CREATE INDEX charter_reviews_by_proposal ON org_unit_charter_reviews(tenant_id, proposal_id, candidate_version, created_at);

CREATE TABLE positions (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  position_id TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  name TEXT NOT NULL,
  role_kind_id TEXT NOT NULL,
  brief_version INTEGER NOT NULL CHECK (brief_version > 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, position_id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES org_units(tenant_id, unit_id),
  FOREIGN KEY (tenant_id, role_kind_id) REFERENCES role_kinds(tenant_id, role_kind_id),
  FOREIGN KEY (tenant_id, position_id, brief_version) REFERENCES position_brief_versions(tenant_id, position_id, version)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE INDEX positions_by_unit ON positions(tenant_id, unit_id) WHERE active = 1;
CREATE INDEX positions_by_role_kind ON positions(tenant_id, role_kind_id) WHERE active = 1;

CREATE TABLE position_brief_versions (
  tenant_id TEXT NOT NULL,
  position_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  brief TEXT NOT NULL CHECK (length(CAST(brief AS BLOB)) BETWEEN 1 AND 8192),
  published_by TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, position_id, version),
  FOREIGN KEY (tenant_id, position_id) REFERENCES positions(tenant_id, position_id)
) STRICT;

CREATE TABLE position_apps (
  tenant_id TEXT NOT NULL,
  position_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  added_by TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, position_id, app_id),
  FOREIGN KEY (tenant_id, position_id) REFERENCES positions(tenant_id, position_id)
) STRICT;

CREATE TABLE position_skills (
  tenant_id TEXT NOT NULL,
  position_id TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  added_by TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, position_id, skill_id),
  FOREIGN KEY (tenant_id, position_id) REFERENCES positions(tenant_id, position_id)
) STRICT;

CREATE TABLE employees (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  employee_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  name TEXT NOT NULL,
  position_id TEXT NOT NULL,
  profile TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  home_projection_seq INTEGER NOT NULL DEFAULT 1 CHECK (home_projection_seq > 0),
  my_role_revision INTEGER NOT NULL DEFAULT 1 CHECK (my_role_revision > 0),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, employee_id),
  UNIQUE (space_id, agent_id),
  FOREIGN KEY (tenant_id, position_id) REFERENCES positions(tenant_id, position_id)
) STRICT;
CREATE INDEX employees_by_position ON employees(tenant_id, position_id) WHERE active = 1;

CREATE TABLE app_requests (
  tenant_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  position_id TEXT NOT NULL,
  prior_approval_id TEXT,
  reason TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN (
    'needs_reconfirmation',
    'pending_approval',
    'approved',
    'rejected',
    'superseded_by_transfer'
  )),
  decided_by_kind TEXT CHECK (decided_by_kind IS NULL OR decided_by_kind IN ('employee', 'human')),
  decided_by_employee_id TEXT,
  decision_reason TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  decided_at INTEGER,
  PRIMARY KEY (tenant_id, request_id),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, employee_id),
  FOREIGN KEY (tenant_id, position_id) REFERENCES positions(tenant_id, position_id),
  FOREIGN KEY (tenant_id, prior_approval_id) REFERENCES app_requests(tenant_id, request_id),
  FOREIGN KEY (tenant_id, decided_by_employee_id) REFERENCES employees(tenant_id, employee_id),
  CHECK (
    (state IN ('approved', 'rejected') AND decided_by_kind IS NOT NULL AND decided_at IS NOT NULL)
    OR (state = 'superseded_by_transfer' AND ((decided_by_kind IS NULL AND decided_by_employee_id IS NULL AND decided_at IS NULL) OR (decided_by_kind IS NOT NULL AND decided_at IS NOT NULL)))
    OR (state IN ('needs_reconfirmation', 'pending_approval') AND decided_by_kind IS NULL AND decided_by_employee_id IS NULL AND decided_at IS NULL)
  ),
  CHECK (
    (decided_by_kind IS NULL AND decided_by_employee_id IS NULL)
    OR (decided_by_kind = 'human' AND decided_by_employee_id IS NULL)
    OR (decided_by_kind = 'employee' AND decided_by_employee_id IS NOT NULL AND decided_by_employee_id <> employee_id)
  )
) STRICT;
CREATE UNIQUE INDEX one_live_app_request ON app_requests(tenant_id, employee_id, app_id)
  WHERE state IN ('needs_reconfirmation', 'pending_approval', 'approved');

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
  published_my_role_revision INTEGER CHECK (published_my_role_revision IS NULL OR published_my_role_revision >= 0),
  healthy INTEGER NOT NULL DEFAULT 0 CHECK (healthy IN (0, 1))
) STRICT;
CREATE UNIQUE INDEX one_open_registration ON worker_registrations(binding_id)
  WHERE state IN ('opening', 'ready');

${CONVERSATION_SCHEMA}

${TASK_SCHEMA}

CREATE TABLE unit_handoffs (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  handoff_id TEXT NOT NULL,
  change_key TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  outgoing_employee_id TEXT NOT NULL,
  incoming_employee_id TEXT NOT NULL,
  initiated_by TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('preparing', 'completed', 'cancelled')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  applied_at INTEGER,
  PRIMARY KEY (tenant_id, handoff_id),
  UNIQUE (tenant_id, change_key),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES org_units(tenant_id, unit_id),
  FOREIGN KEY (tenant_id, outgoing_employee_id) REFERENCES employees(tenant_id, employee_id),
  FOREIGN KEY (tenant_id, incoming_employee_id) REFERENCES employees(tenant_id, employee_id),
  CHECK (outgoing_employee_id <> incoming_employee_id),
  CHECK ((state = 'completed') = (applied_at IS NOT NULL))
) STRICT;
CREATE INDEX unit_handoffs_by_unit ON unit_handoffs(tenant_id, unit_id, state);

CREATE TABLE unit_handoff_tasks (
  tenant_id TEXT NOT NULL,
  handoff_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  duty TEXT NOT NULL CHECK (duty IN ('outgoing', 'incoming', 'coordination')),
  required INTEGER NOT NULL DEFAULT 1 CHECK (required IN (0, 1)),
  PRIMARY KEY (tenant_id, handoff_id, task_id),
  FOREIGN KEY (tenant_id, handoff_id) REFERENCES unit_handoffs(tenant_id, handoff_id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks(tenant_id, task_id)
) STRICT;
CREATE UNIQUE INDEX handoff_tasks_by_task ON unit_handoff_tasks(tenant_id, task_id);

${CALENDAR_SCHEMA}

${KNOWLEDGE_SCHEMA}

CREATE TABLE operation_receipts (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  principal TEXT NOT NULL,
  operation_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, principal, operation_key)
) STRICT;

CREATE TABLE outbox (
  request_id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  incarnation_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  home_projection_seq INTEGER NOT NULL,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('message', 'task', 'reminder', 'knowledge', 'approval', 'charter_proposal', 'unit_published')),
  subject_id TEXT NOT NULL,
  subject_revision INTEGER CHECK (subject_revision IS NULL OR subject_revision > 0),
  created_at INTEGER NOT NULL,
  accepted_at INTEGER,
  handed_off_at INTEGER,
  CHECK ((subject_type IN ('knowledge', 'approval', 'charter_proposal')) = (subject_revision IS NOT NULL)),
  FOREIGN KEY (tenant_id, employee_id, installation_id, incarnation_id)
    REFERENCES installations(tenant_id, employee_id, installation_id, incarnation_id)
) STRICT;
CREATE INDEX pending_outbox ON outbox(created_at, request_id) WHERE accepted_at IS NULL;
CREATE INDEX outbox_source ON outbox(tenant_id, subject_type, subject_id, employee_id);
CREATE UNIQUE INDEX one_reminder_occurrence ON outbox(tenant_id, subject_id) WHERE subject_type = 'reminder';
`;
