export const CONVERSATION_SCHEMA = `
CREATE TABLE conversations (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  conversation_id TEXT NOT NULL,
  participant_a TEXT,
  participant_b TEXT,
  last_seq INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'dm' CHECK (kind IN ('dm', 'channel', 'thread')),
  title TEXT,
  purpose TEXT,
  channel_id TEXT,
  root_message_id TEXT,
  PRIMARY KEY (tenant_id, conversation_id),
  UNIQUE (tenant_id, participant_a, participant_b),
  UNIQUE (tenant_id, root_message_id),
  FOREIGN KEY (tenant_id, channel_id) REFERENCES conversations(tenant_id, conversation_id),
  FOREIGN KEY (tenant_id, root_message_id) REFERENCES messages(tenant_id, message_id),
  CHECK (
    (kind = 'dm' AND participant_a IS NOT NULL AND participant_b IS NOT NULL AND participant_a < participant_b
      AND title IS NULL AND purpose IS NULL AND channel_id IS NULL AND root_message_id IS NULL)
    OR (kind = 'channel' AND participant_a IS NULL AND participant_b IS NULL
      AND title IS NOT NULL AND purpose IS NOT NULL AND channel_id IS NULL AND root_message_id IS NULL)
    OR (kind = 'thread' AND participant_a IS NULL AND participant_b IS NULL
      AND title IS NULL AND purpose IS NULL AND channel_id IS NOT NULL AND root_message_id IS NOT NULL)
  )
) STRICT;
CREATE INDEX thread_by_channel ON conversations(tenant_id, channel_id, conversation_id) WHERE kind = 'thread';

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

CREATE TABLE channel_members (
  tenant_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  read_from_seq INTEGER NOT NULL CHECK (read_from_seq > 0),
  PRIMARY KEY (tenant_id, channel_id, employee_id),
  FOREIGN KEY (tenant_id, channel_id) REFERENCES conversations(tenant_id, conversation_id),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, employee_id)
) STRICT;
CREATE INDEX channels_by_member ON channel_members(tenant_id, employee_id, channel_id);

CREATE TABLE read_states (
  tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  principal TEXT NOT NULL,
  last_read_seq INTEGER NOT NULL,
  follow_state TEXT NOT NULL DEFAULT 'uninvolved' CHECK (follow_state IN ('uninvolved', 'following', 'unfollowed')),
  PRIMARY KEY (tenant_id, conversation_id, principal),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations(tenant_id, conversation_id)
) STRICT;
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

CREATE TABLE daily_review_runs (
  tenant_id TEXT NOT NULL,
  org_design_unit_id TEXT NOT NULL,
  local_date TEXT NOT NULL,
  reminder_id TEXT NOT NULL,
  assignee_employee_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'completed')),
  completion_receipt_key TEXT,
  skipped_days INTEGER NOT NULL DEFAULT 0 CHECK (skipped_days >= 0),
  completed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, org_design_unit_id, local_date),
  UNIQUE (tenant_id, reminder_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id),
  FOREIGN KEY (tenant_id, org_design_unit_id) REFERENCES org_units(tenant_id, unit_id),
  FOREIGN KEY (tenant_id, assignee_employee_id) REFERENCES employees(tenant_id, employee_id),
  FOREIGN KEY (tenant_id, reminder_id) REFERENCES reminders(tenant_id, reminder_id),
  CHECK ((status = 'completed') = (completion_receipt_key IS NOT NULL AND completed_at IS NOT NULL)),
  CHECK ((completion_receipt_key IS NULL) = (completed_at IS NULL))
) STRICT;
`;

export const KNOWLEDGE_SCHEMA = `
CREATE TABLE knowledge (
  tenant_id TEXT NOT NULL,
  knowledge_id TEXT NOT NULL,
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('employee', 'org_unit')),
  owner_employee_id TEXT,
  owner_unit_id TEXT,
  author_id TEXT NOT NULL,
  title TEXT NOT NULL,
  aggregate_revision INTEGER NOT NULL CHECK (aggregate_revision > 0),
  status TEXT NOT NULL CHECK (status IN ('draft', 'pending_review', 'revision_requested', 'published')),
  working_body TEXT,
  working_sources TEXT,
  feedback TEXT,
  published_version INTEGER CHECK (published_version > 0),
  company_version INTEGER CHECK (company_version > 0),
  PRIMARY KEY (tenant_id, knowledge_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id),
  FOREIGN KEY (tenant_id, owner_employee_id) REFERENCES employees(tenant_id, employee_id),
  FOREIGN KEY (tenant_id, owner_unit_id) REFERENCES org_units(tenant_id, unit_id),
  FOREIGN KEY (tenant_id, author_id) REFERENCES employees(tenant_id, employee_id),
  CHECK (
    (owner_kind = 'employee' AND owner_employee_id IS NOT NULL AND owner_unit_id IS NULL)
    OR (owner_kind = 'org_unit' AND owner_unit_id IS NOT NULL AND owner_employee_id IS NULL)
  ),
  CHECK (status NOT IN ('draft', 'published') OR published_version IS NOT NULL),
  CHECK ((status <> 'published') = (working_body IS NOT NULL)),
  CHECK ((status <> 'published') = (working_sources IS NOT NULL)),
  CHECK ((status = 'revision_requested') = (feedback IS NOT NULL))
) STRICT;
CREATE INDEX knowledge_by_unit ON knowledge(tenant_id, owner_unit_id, status, knowledge_id)
  WHERE owner_kind = 'org_unit';
CREATE INDEX knowledge_by_employee ON knowledge(tenant_id, owner_employee_id, status, knowledge_id)
  WHERE owner_kind = 'employee';

CREATE TABLE knowledge_versions (
  tenant_id TEXT NOT NULL,
  knowledge_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  body TEXT NOT NULL,
  source_tasks TEXT NOT NULL,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('personal', 'org_unit', 'company')),
  scope_unit_id TEXT,
  reviewer_id TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  publication_revision INTEGER NOT NULL CHECK (publication_revision > 0),
  PRIMARY KEY (tenant_id, knowledge_id, version),
  FOREIGN KEY (tenant_id, knowledge_id) REFERENCES knowledge(tenant_id, knowledge_id),
  FOREIGN KEY (tenant_id, scope_unit_id) REFERENCES org_units(tenant_id, unit_id),
  FOREIGN KEY (tenant_id, reviewer_id) REFERENCES employees(tenant_id, employee_id),
  CHECK ((scope_kind = 'personal') = (scope_unit_id IS NULL))
) STRICT;
`;
