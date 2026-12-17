import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openOfficeService } from '@aotui/office-app/service';
import Database from 'better-sqlite3';
import { hashValue } from '../src/storage/files.mjs';
import { provisionHostSpace } from '../src/storage/index.mjs';
import { mainSchema, v2, v3, v4, v5, v6, v7, v8, v9, v10 } from '../src/storage/schema.mjs';
import { bounded } from './fixtures/office-scripted-actors.mjs';

const entry = fileURLToPath(new URL('../src/desktop-launch.mjs', import.meta.url));

function legacyHostFixture(root) {
  const hostPath = join(root, 'host.sqlite'), identityPath = join(root, 'space.identity');
  const identity = JSON.parse(readFileSync(identityPath, 'utf8'));
  writeFileSync(hostPath, '');
  const old = new Database(hostPath, { fileMustExist: true });
  try {
    old.pragma('locking_mode=EXCLUSIVE');
    old.pragma('journal_mode=WAL');
    old.pragma('foreign_keys=ON');
    old.transaction(() => {
      old.exec(mainSchema);
      old.prepare('INSERT INTO hostMeta VALUES(1,?,?,0,0)').run(identity.spaceId, identity.pairId);
      old.exec([v2, v3, v4, v5, v6, v7, v8, v9, v10].join(''));
      old.pragma('user_version=10');
    }).exclusive();
    identity.schema.main = hashValue(old.prepare(
      "SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
    ).all());
    assert.equal(identity.schema.main, '9d815273746bb9a0bb9340619700307c1a40f6a9c01a9e4b4abc53e373fa32e1');
  } finally { old.close(); }
  writeFileSync(identityPath, JSON.stringify(identity) + '\n');
}

function snapshot(root) {
  const records = [];
  function walk(relative) {
    const path = join(root, relative);
    const stat = lstatSync(path, { bigint: true });
    const digest = stat.isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : '';
    records.push({ relative, mode: stat.mode, ino: stat.ino, time: stat.mtimeNs, digest });
    if (stat.isDirectory()) for (const name of readdirSync(path).sort()) walk(join(relative, name));
  }
  walk('');
  return records;
}

async function foreignOfficeFixture(root) {
  const office = await openOfficeService({ dbPath: join(root,'office.sqlite'), spaceId:'another-test-space', launchId:'first', hostEpoch:1 });
  const employee = id=>({ employeeId:id, agentId:id, name:id, profile:'' });
  try {
    await office.provisionTenant({ operationKey:'foreign-company', tenant:{tenantId:'foreign',name:'Separate synthetic company',overview:''},
      units:{root:{unitId:'root'},orgDesign:{unitId:'design'},rapidResponse:{unitId:'rapid'}},
      roleKinds:{chiefRouter:{roleKindId:'chief'},departmentRouter:{roleKindId:'router'},executor:{roleKindId:'executor'}},
      positions:{companyHead:{positionId:'head'},orgDesignHead:{positionId:'designer'},generalExecutor:{positionId:'reviewer'}},
      employees:{companyHead:employee('Johnny'),orgDesignHead:employee('Sofia'),generalExecutor:employee('Tom')},
    });
  } finally { await office.close(); }
}

async function runUntilExit(root, descriptor) {
  let becameReady = false;
  const child = spawn(process.execPath, [entry, '--data-dir', root, '--descriptor', descriptor], { stdio: ['ignore','pipe','ignore'] });
  const exited = once(child, 'exit');
  child.stdout.on('data', chunk => {
    if (chunk.toString().includes('ready\n')) {
      becameReady = true;
      child.kill('SIGTERM');
    }
  });
  const [code] = await bounded(exited, 'Desktop startup and shutdown', 14000).catch(async error => {
    child.kill('SIGTERM');
    await bounded(exited, 'Desktop shutdown', 8000).catch(() => child.kill('SIGKILL'));
    throw error;
  });
  return { code, becameReady };
}

for (const [scenario, makeLegacy] of [
  ['a paired legacy Host with no Office file', legacyHostFixture],
  ['a current Host paired with an older Office file', root => {
    const old = new Database(join(root, 'office.sqlite'));
    try { old.exec("CREATE TABLE departments (id TEXT); INSERT INTO departments VALUES ('synthetic'); PRAGMA user_version=13;"); }
    finally { old.close(); }
  }],
  ['a current Office company belonging to a different Host space', foreignOfficeFixture],
]) test('the desktop rejects ' + scenario + ' before either database or the lock directory changes', { timeout: 25000 }, async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'aotui-desktop-space-isolation-')));
  const root = join(directory, 'space'), descriptor = join(directory, 'endpoint.json');
  try {
    provisionHostSpace(root);
    await makeLegacy(root);
    const before = snapshot(root);
    const { code,becameReady } = await runUntilExit(root,descriptor);
    assert.equal(becameReady, false);
    assert.equal(Number.isInteger(code) && code !== 0, true);
    assert.throws(() => lstatSync(descriptor), { code:'ENOENT' });
    const after = snapshot(root);
    assert.deepEqual(after.map(record => record.relative), before.map(record => record.relative));
    for (const [index, previous] of before.entries()) {
      const current = after[index];
      assert.equal(current.digest === previous.digest && current.time === previous.time &&
        current.ino === previous.ino && current.mode === previous.mode, true, 'A rejected launch changed ' + previous.relative);
    }
  } finally { await rm(directory, { recursive:true, force:true }); }
});

test('a new paired Host can initialize Office and reopen from the same space', { timeout:25000 }, async () => {
  const directory=await realpath(await mkdtemp(join(tmpdir(),'aotui-desktop-space-new-')));
  const root=join(directory,'space'), descriptor=join(directory,'endpoint.json');
  try {
    provisionHostSpace(root);
    assert.throws(()=>lstatSync(join(root,'office.sqlite')),{code:'ENOENT'});
    assert.deepEqual(await runUntilExit(root,descriptor),{becameReady:true,code:0});
    assert.throws(()=>lstatSync(descriptor),{code:'ENOENT'});
    const original=lstatSync(join(root,'office.sqlite')).ino;
    assert.deepEqual(await runUntilExit(root,descriptor),{becameReady:true,code:0});
    assert.equal(lstatSync(join(root,'office.sqlite')).ino,original);
  } finally { await rm(directory,{recursive:true,force:true}); }
});
