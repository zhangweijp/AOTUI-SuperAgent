# Memory App Migration Provenance

- Source repository: AgentOrientedTUI
- Source path: demo-apps/memory-app
- Source HEAD: 1532a5e7421689fc64537ec999cedc6fa07e9f31
- Destination: AOTUI-SuperAgent/apps/memory-app
- Migrated files (excluding node_modules, .env, and .tmp from this count): 69
- Migrated file bytes (same exclusions): 574491
- Original package manifest: migration/original-package.json
- Original package lock: migration/legacy-pnpm-lock.yaml
- Active package metadata now consumes published @aotui/sdk@0.11.0-rc.1; monorepo link overrides were removed.
- Apache-2.0 license copied to the product repository root.
- benchmark/.env: present; mode 0o600; intentionally excluded from Git. Its bytes were copied locally without reading or printing its contents.
- .tmp: complete local copy preserved (88M); contains generated run logs, SQLite databases and benchmark outputs and is intentionally excluded from the public Git repository.
- node_modules was not copied; it is reproducibly regenerated from the root workspace lockfile.
- dist, source, tests, docs, benchmark scripts/data and configuration were copied.
- The workspace-level Driver patch was extracted from the verified published @aotui/agent-driver@0.3.2 tarball; SHA-256: 833211a1fb9d1cb1fd2e62464757d31855f00600a98f0f1a69760a699cb1e65e.

The local .env and .tmp copies are intentionally retained but Git-ignored. Do not force-add them to a public commit.
