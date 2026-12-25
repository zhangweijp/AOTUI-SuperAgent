-- Frozen schema of the SQLite-only personal Skill store.
PRAGMA auto_vacuum=INCREMENTAL;
PRAGMA application_id=0x534b494c;
PRAGMA user_version=1;

CREATE TABLE personal_skill_clock (
  singleton INTEGER PRIMARY KEY CHECK (singleton=1),
  last_seen_ms INTEGER NOT NULL CHECK (last_seen_ms>=0)
) STRICT;
INSERT INTO personal_skill_clock VALUES (1,0);
CREATE TABLE personal_skill_packages (
  tenant_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  slug TEXT NOT NULL,
  version TEXT NOT NULL,
  digest TEXT NOT NULL,
  description TEXT NOT NULL,
  files TEXT CHECK (files IS NULL OR json_valid(files)),
  PRIMARY KEY (tenant_id,origin,slug,version)
) STRICT, WITHOUT ROWID;
CREATE TABLE personal_skill_leases (
  lease_id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  slug TEXT NOT NULL,
  version TEXT NOT NULL,
  installed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at>installed_at),
  revision INTEGER NOT NULL CHECK (revision>0),
  state TEXT NOT NULL CHECK (state IN ('active','expired','uninstalled')),
  FOREIGN KEY (tenant_id,origin,slug,version)
    REFERENCES personal_skill_packages(tenant_id,origin,slug,version)
) STRICT;
CREATE UNIQUE INDEX personal_skill_active_owner
  ON personal_skill_leases(tenant_id,agent_id,origin,slug) WHERE state='active';
CREATE INDEX personal_skill_expirations
  ON personal_skill_leases(expires_at,lease_id) WHERE state='active';
CREATE INDEX personal_skill_active_package
  ON personal_skill_leases(tenant_id,origin,slug,version) WHERE state='active';
CREATE TABLE personal_skill_receipts (
  tenant_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  operation_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  receipt TEXT NOT NULL CHECK (json_valid(receipt)),
  PRIMARY KEY (tenant_id,agent_id,operation_key)
) STRICT, WITHOUT ROWID;
