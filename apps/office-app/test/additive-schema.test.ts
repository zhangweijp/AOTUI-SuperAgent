import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { OfficeDb } from '../src/service/database.js';
import { REQUIRED_V20_TABLES, SCHEMA_VERSION } from '../src/service/schema.js';

function inspect(path: string) {
  const connection = new Database(path, { readonly: true, fileMustExist: true });
  try {
    return {
      version: connection.pragma('user_version', { simple: true }),
      schema: connection.prepare(`SELECT type, name, sql FROM sqlite_schema
        WHERE name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[],
      foreignKeys: connection.pragma('foreign_key_check'),
    };
  } finally { connection.close(); }
}

it('creates the same unified storage once with every combination of feature availability', async () => {
  const root = await mkdtemp(join(tmpdir(), 'office-unified-capabilities-'));
  try {
    const baseline = join(root, 'all.sqlite');
    new OfficeDb(baseline, Date.now, true, true, true).close();
    const expected = inspect(baseline);
    expect(expected.version).toBe(SCHEMA_VERSION);
    expect(expected.schema.map(item => item.name)).toEqual(expect.arrayContaining(REQUIRED_V20_TABLES));
    expect(expected.foreignKeys).toEqual([]);

    for (const mask of Array.from({ length: 8 }, (_, i) => i)) {
      const path = join(root, 'profile-' + mask + '.sqlite');
      new OfficeDb(path, Date.now, Boolean(mask & 1), Boolean(mask & 2), Boolean(mask & 4)).close();
      expect(inspect(path)).toEqual(expected);
      new OfficeDb(path, Date.now, !Boolean(mask & 1), !Boolean(mask & 2), !Boolean(mask & 4)).close();
      expect(inspect(path)).toEqual(expected);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
