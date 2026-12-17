export const TASK_SCHEMA = `
CREATE TABLE tasks (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  task_id TEXT NOT NULL,
  parent_id TEXT,
  title TEXT NOT NULL,
  assignee_id TEXT NOT NULL,
  assigned_unit_id TEXT,
  assigned_charter_version INTEGER,
  review_kind TEXT NOT NULL DEFAULT 'deliverable' CHECK (review_kind IN ('deliverable','plan')),
  predecessor_plan_task_id TEXT,
  approved_plan_task_id TEXT,
  approved_plan_submission_id TEXT,
  plan_goal_key TEXT,
  delivery_stopped_by TEXT,
  reviewer_kind TEXT NOT NULL DEFAULT 'employee' CHECK (reviewer_kind IN ('employee', 'human')),
  reviewer_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('assigned', 'pending_review', 'revision_requested', 'accepted', 'cancelled')),
  revision INTEGER NOT NULL,
  req_version INTEGER NOT NULL,
  latest_submission_id TEXT,
  due_at INTEGER,
  origin_message_id TEXT,
  internal_only INTEGER NOT NULL CHECK (internal_only IN (0, 1)),
  cleanup_status TEXT CHECK (cleanup_status IN ('cleanup_pending', 'settled')),
  held INTEGER NOT NULL DEFAULT 0 CHECK (held IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, task_id),
  CHECK ((assigned_unit_id IS NULL) = (assigned_charter_version IS NULL)),
  FOREIGN KEY (tenant_id, assigned_unit_id, assigned_charter_version)
    REFERENCES org_unit_charter_versions(tenant_id, unit_id, version),
  CHECK (delivery_stopped_by IS NULL OR (status = 'accepted' AND plan_goal_key IS NOT NULL)),
  FOREIGN KEY (tenant_id, delivery_stopped_by) REFERENCES submissions(tenant_id,submission_id),
  CHECK (review_kind <> 'plan' OR reviewer_kind = 'human'),
  CHECK (predecessor_plan_task_id IS NULL OR review_kind = 'plan'),
  FOREIGN KEY (tenant_id, predecessor_plan_task_id) REFERENCES tasks(tenant_id,task_id),
  CHECK ((approved_plan_task_id IS NULL) = (approved_plan_submission_id IS NULL)
    AND (approved_plan_task_id IS NULL) = (plan_goal_key IS NULL)),
  CHECK (plan_goal_key IS NULL OR (review_kind='deliverable' AND origin_message_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, approved_plan_task_id, approved_plan_submission_id) REFERENCES submissions(tenant_id,task_id,submission_id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES tasks(tenant_id, task_id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES employees(tenant_id, employee_id),
  FOREIGN KEY (tenant_id, reviewer_id) REFERENCES employees(tenant_id, employee_id),
  FOREIGN KEY (tenant_id, origin_message_id) REFERENCES messages(tenant_id, message_id),
  FOREIGN KEY (tenant_id, task_id, req_version) REFERENCES requirements(tenant_id, task_id, req_version)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, task_id, latest_submission_id) REFERENCES submissions(tenant_id, task_id, submission_id),
  CHECK (
    (reviewer_kind = 'employee' AND reviewer_id IS NOT NULL AND reviewer_id <> assignee_id)
    OR (reviewer_kind = 'human' AND reviewer_id IS NULL AND parent_id IS NULL AND origin_message_id IS NOT NULL AND internal_only = 0)
  ),
  CHECK ((status = 'cancelled') = (cleanup_status IS NOT NULL)),
  CHECK (
    (parent_id IS NULL AND ((origin_message_id IS NOT NULL) <> internal_only))
    OR (parent_id IS NOT NULL AND origin_message_id IS NULL AND internal_only = 0)
  )
) STRICT;
CREATE UNIQUE INDEX one_initial_plan_per_origin ON tasks(tenant_id,origin_message_id)
  WHERE review_kind='plan' AND predecessor_plan_task_id IS NULL;
CREATE UNIQUE INDEX one_successor_plan ON tasks(tenant_id,predecessor_plan_task_id) WHERE predecessor_plan_task_id IS NOT NULL;
CREATE UNIQUE INDEX one_root_per_goal ON tasks(tenant_id,origin_message_id,plan_goal_key) WHERE plan_goal_key IS NOT NULL;
CREATE INDEX tasks_by_parent ON tasks(tenant_id, parent_id);
CREATE INDEX tasks_by_assignee ON tasks(tenant_id, assignee_id, updated_at);
CREATE INDEX tasks_by_reviewer ON tasks(tenant_id, reviewer_id, updated_at);
CREATE INDEX tasks_by_origin ON tasks(tenant_id, origin_message_id);
CREATE INDEX user_delegations_by_date ON tasks(tenant_id, created_at)
  WHERE parent_id IS NULL AND origin_message_id IS NOT NULL AND reviewer_kind = 'employee';

CREATE TABLE requirements (
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  req_version INTEGER NOT NULL,
  author_id TEXT NOT NULL,
  affected_goals TEXT,
  execution_scope TEXT,
  approval_basis TEXT,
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
  plan_goals TEXT,
  governance_payload TEXT,
  result TEXT,
  links TEXT NOT NULL,
  delivery_message_id TEXT,
  delivery_operation_key TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, task_id, sub_version),
  UNIQUE (tenant_id, submission_id),
  UNIQUE (tenant_id, task_id, submission_id),
  UNIQUE (tenant_id, delivery_message_id),
  FOREIGN KEY (tenant_id, task_id, req_version) REFERENCES requirements(tenant_id, task_id, req_version),
  FOREIGN KEY (tenant_id, submitter_id) REFERENCES employees(tenant_id, employee_id),
  FOREIGN KEY (tenant_id, delivery_message_id) REFERENCES messages(tenant_id, message_id),
  CHECK ((delivery_message_id IS NULL) = (delivery_operation_key IS NULL)),
  CHECK ((delivery_message_id IS NULL) = (result IS NOT NULL))
) STRICT;

CREATE TABLE task_changes (
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('accept', 'revise', 'update_requirements', 'reassign')),
  req_version INTEGER NOT NULL,
  sub_version INTEGER,
  actor_kind TEXT NOT NULL DEFAULT 'employee' CHECK (actor_kind IN ('employee', 'human')),
  actor_id TEXT,
  feedback TEXT,
  feedback_message_id TEXT,
  old_assignee_id TEXT,
  new_assignee_id TEXT,
  old_unit_id TEXT,
  new_unit_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, task_id, revision),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks(tenant_id, task_id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES employees(tenant_id, employee_id),
  FOREIGN KEY (tenant_id, feedback_message_id) REFERENCES messages(tenant_id, message_id),
  CHECK (
    (actor_kind = 'employee' AND actor_id IS NOT NULL AND feedback_message_id IS NULL)
    OR (actor_kind = 'human' AND actor_id IS NULL AND kind IN ('accept', 'revise') AND feedback IS NULL
      AND (kind = 'revise') = (feedback_message_id IS NOT NULL))
  )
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
`;
