import type Database from 'better-sqlite3';

export const CHANNEL_SCHEMA_VERSION = 9;

// Replace only the DM header's physical shape. Messages, read states, task
// origins, receipts, grants and Outbox stay in their original tables.
export function migrateChannelSchema(db: Database.Database): void {
  db.exec(`
    PRAGMA defer_foreign_keys = ON;
    CREATE TABLE channel_ready_conversations (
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
    INSERT INTO channel_ready_conversations
      (tenant_id, conversation_id, participant_a, participant_b, last_seq, updated_at)
      SELECT tenant_id, conversation_id, participant_a, participant_b, last_seq, updated_at FROM conversations;
    DROP TABLE conversations;
    ALTER TABLE channel_ready_conversations RENAME TO conversations;
    CREATE INDEX thread_by_channel ON conversations(tenant_id, channel_id, conversation_id) WHERE kind = 'thread';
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
    ALTER TABLE read_states ADD COLUMN subscribed INTEGER NOT NULL DEFAULT 0 CHECK (subscribed IN (0, 1));
  `);
  // A dropped parent leaves a deferred counter for the intermediate state in
  // SQLite. Check the final graph first, then clear it before commit.
  if ((db.pragma('foreign_key_check') as unknown[]).length !== 0)
    throw Object.assign(new Error('Office conversation references could not be preserved.'),{code:'OFFICE_SCHEMA_INTEGRITY'});
  db.pragma('defer_foreign_keys = OFF');
}
