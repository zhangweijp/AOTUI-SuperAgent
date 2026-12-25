import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readlinkSync, renameSync, readdirSync, unlinkSync, lstatSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createPersonalSkills } from '../src/agent/personal-skills.mjs';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { hashValue } from '../src/storage/files.mjs';

const day = 86_400_000;
const start = Date.parse('2026-12-18T01:00:00.000Z');
const tom = {tenantId: 'tenant-a', agentId: 'tom', isCurrent: () => true};
const sofia = {...tom, agentId: 'sofia'};
const otherTom = {...tom, tenantId: 'tenant-b'};
const databaseName = 'personal-skills.sqlite';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'aotui-personal-skill-')));
  let time = start;
  let service;
  const open = () => {
    service = createPersonalSkills(root, {now: () => time});
    return service;
  };
  const close = () => service?.close();
  t.after(() => {
    close();
    rmSync(root, {recursive: true, force: true});
  });
  return {root, open, close, setTime: value => { time = value; }};
}

function pack(overrides = {}) {
  const files = overrides.files ?? {'SKILL.md': '# Document review\nCheck that each claim has a source.'};
  const entries = Object.entries(files).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  return {origin: 'fixture-market', slug: 'document-review', version: '1.0.0',
    description: 'Review claims and sources.', digest: hashValue(entries), files, ...overrides};
}

const installArgs = (operationKey = 'install', days = 7) =>
  ({candidate_ref: 'candidate-a', duration_days: days, operation_key: operationKey});
const leaseArgs = (lease, operationKey) =>
  ({lease_id: lease.lease_id, expected_revision: lease.revision, operation_key: operationKey});
const resolvePack = async ref => {
  assert.equal(ref, 'candidate-a');
  return pack();
};

function payloads(root) {
  const db = new Database(join(root, databaseName), {fileMustExist: true, readonly: true});
  try {
    return db.prepare('SELECT tenant_id,manifest IS NOT NULL AS retained FROM personal_skill_packages ORDER BY tenant_id').all();
  } finally {
    db.close();
  }
}

test('installation requires a bounded explicit duration and lists metadata before loading individual files', async t => {
  const {open} = fixture(t);
  const service = open();
  let resolutions = 0;
  const resolver = () => { resolutions++; return pack(); };
  for (const duration of [undefined, null, -1, 0, 0.5, 366, '7', Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(service.install(tom, {...installArgs(), duration_days: duration}, resolver),
      {code: 'SKILL_INVALID_DURATION'});
  }
  await assert.rejects(service.install(tom, {...installArgs(), operation_key: ''}, resolver), {code: 'SKILL_INVALID_INPUT'});
  assert.equal(resolutions, 0);

  const files = {'references/checklist.txt': 'Check every claim.', 'SKILL.md': '# Document review'};
  const installed = await service.install(tom, installArgs('one-day', 1), async () => pack({files}));
  assert.equal(installed.expires_at, new Date(start + day).toISOString());
  assert.equal(installed.revision, 1);
  assert.equal(installed.state, 'active');
  const [entry] = service.list(tom);
  assert.equal(entry.source, 'personal');
  assert.equal(entry.expires_at, installed.expires_at);
  assert.equal(entry.lease_id, installed.lease_id);
  assert.equal(entry.description, 'Review claims and sources.');
  assert.equal(Object.hasOwn(entry, 'body'), false);
  assert.equal(Object.hasOwn(entry, 'files'), false);
  assert.equal(service.read(tom, entry.ref).body, files['SKILL.md']);
  assert.equal(service.read(tom, entry.ref, 'references/checklist.txt').body, files['references/checklist.txt']);
  assert.throws(() => service.read(tom, entry.ref, '../another.txt'), {code: 'SKILL_UNAVAILABLE'});
  assert.throws(() => service.read(tom, entry.ref, 'missing.txt'), {code: 'SKILL_UNAVAILABLE'});
});

test('operation keys survive restart and an installation retry needs no live candidate', async t => {
  const {open, close, setTime} = fixture(t);
  let service = open();
  const args = installArgs();
  const installed = await service.install(tom, args, resolvePack);
  assert.deepEqual(await service.install(tom, args, () => assert.fail('Committed installs need no new download.')), installed);
  await assert.rejects(service.install(tom, {...args, duration_days: 1}, () => assert.fail('Conflicts precede download.')),
    {code: 'IDEMPOTENCY_CONFLICT'});
  await assert.rejects(service.install(tom, installArgs('different-operation'), resolvePack), {
    code: 'SKILL_ALREADY_INSTALLED',
    receipt: installed,
  });

  close();
  setTime(start + day);
  service = open();
  assert.deepEqual(await service.install(tom, args, () => assert.fail('The receipt must be durable.')), installed);
  assert.equal(service.list(tom).length, 1);
  assert.deepEqual(service.list(sofia), []);
});

test('concurrent retries can recover a committed receipt after their provider request fails', async t => {
  const service = fixture(t).open();
  const slow = Promise.withResolvers();
  const pending = service.install(tom, installArgs(), () => slow.promise);
  const winner = await service.install(tom, installArgs(), resolvePack);
  slow.reject(new Error('Provider disappeared after the other request committed'));
  assert.deepEqual(await pending, winner);
  assert.deepEqual(service.list(tom).map(entry => entry.lease_id), [winner.lease_id]);
});

test('the install transaction uses the current binding and starts the lifetime after the download', async t => {
  const {open, setTime} = fixture(t);
  const service = open();
  let enabled = true;
  const scope = {...tom, isCurrent: () => enabled};
  const revoked = Promise.withResolvers();
  const pending = service.install(scope, installArgs('revoked'), () => revoked.promise);
  enabled = false;
  revoked.resolve(pack());
  await assert.rejects(pending, {code: 'SKILL_UNAVAILABLE'});
  assert.throws(() => service.list(scope), {code: 'SKILL_UNAVAILABLE'});
  enabled = true;
  assert.deepEqual(service.list(scope), []);

  const slow = Promise.withResolvers();
  const installing = service.install(scope, installArgs('slow', 1), () => slow.promise);
  setTime(start + 38_000);
  slow.resolve(pack());
  assert.equal((await installing).expires_at, new Date(start + 38_000 + day).toISOString());
  const [entry] = service.list(scope);
  const selected = service.read(scope, entry.ref);
  enabled = false;
  assert.equal(selected.isCurrent(), false);
  assert.throws(() => service.read(scope, entry.ref), {code: 'SKILL_UNAVAILABLE'});
});

test('renewal adds to the original deadline once, changes the reference, and survives the previous cutoff', async t => {
  const {open, setTime} = fixture(t);
  const service = open();
  const installed = await service.install(tom, installArgs(), resolvePack);
  const previous = service.read(tom, service.list(tom)[0].ref);
  setTime(start + 6 * day);
  assert.equal(service.list(tom)[0].expires_at, installed.expires_at);
  const renewal = {...leaseArgs(installed, 'renew'), duration_days: 90};
  const renewed = service.renew(tom, renewal);
  assert.equal(renewed.expires_at, new Date(start + 97 * day).toISOString());
  assert.equal(renewed.revision, 2);
  assert.deepEqual(service.renew(tom, renewal), renewed);
  assert.equal(previous.isCurrent(), false);
  assert.throws(() => service.read(tom, previous.ref), {code: 'SKILL_REFERENCE_STALE'});
  assert.throws(() => service.uninstall(tom, leaseArgs(installed, 'old-uninstall')), {code: 'SKILL_REFERENCE_STALE'});

  setTime(start + 7 * day);
  assert.equal(service.sweep(), 0);
  assert.equal(service.list(tom)[0].expires_at, renewed.expires_at);
  assert.ok(service.read(tom, service.list(tom)[0].ref).body.includes('claim has a source'));
});

test('renewal bounds remaining lifetime without shortening an existing installation', async t => {
  const {open, setTime} = fixture(t);
  const service = open();
  const annual = await service.install(tom, installArgs('annual', 365), resolvePack);
  const twice = service.renew(tom, {...leaseArgs(annual, 'second-year'), duration_days: 365});
  assert.equal(twice.expires_at, new Date(start + 730 * day).toISOString());
  assert.throws(() => service.renew(tom, {...leaseArgs(twice, 'extra-day'), duration_days: 1}), {code: 'SKILL_DURATION_LIMIT'});
  assert.equal(service.list(tom)[0].revision, 2);
  setTime(start + day);
  const afterOneDay = service.renew(tom, {...leaseArgs(twice, 'extra-day'), duration_days: 1});
  assert.equal(afterOneDay.expires_at, new Date(start + 731 * day).toISOString());
});

test('reads stop exactly at the deadline and a backward clock after restart cannot restore expired access', async t => {
  const {open, close, setTime} = fixture(t);
  let service = open();
  const args = installArgs('short', 1);
  const old = await service.install(tom, args, resolvePack);
  const selected = service.read(tom, service.list(tom)[0].ref);
  setTime(start + day - 1);
  assert.equal(selected.isCurrent(), true);
  setTime(start + day);
  assert.deepEqual(service.list(tom), []);
  assert.throws(() => service.read(tom, selected.ref), {code: 'SKILL_EXPIRED'});
  assert.equal(selected.isCurrent(), false);
  assert.throws(() => service.renew(tom, {...leaseArgs(old, 'too-late'), duration_days: 1}), {code: 'SKILL_EXPIRED'});

  close();
  setTime(start + day - 3_600_000);
  service = open();
  assert.throws(() => service.list(tom), {code: 'SKILL_CLOCK_UNCERTAIN'});
  setTime(start + day);
  assert.deepEqual(await service.install(tom, args, () => assert.fail('The old receipt must not reinstall.')), old);
  assert.deepEqual(service.list(tom), []);

  const fresh = await service.install(tom, installArgs('reinstall'), resolvePack);
  assert.notEqual(fresh.lease_id, old.lease_id);
  assert.throws(() => service.uninstall(tom, leaseArgs(old, 'retired-lease')), {code: 'SKILL_EXPIRED'});
  assert.deepEqual(service.list(tom).map(entry => entry.lease_id), [fresh.lease_id]);
});

test('expired installations do not recover on restart even when the previous process never swept them', async t => {
  const {root, open, close, setTime} = fixture(t);
  const first = open();
  await first.install(tom, installArgs('one-day', 1), resolvePack);
  close();
  assert.deepEqual(payloads(root), [{tenant_id: 'tenant-a', retained: 1}]);
  setTime(start + day);
  const reopened = open();
  assert.deepEqual(reopened.list(tom), []);
  assert.deepEqual(payloads(root), [{tenant_id: 'tenant-a', retained: 0}]);
});

test('a failed expiry-time mutation also records the deadline across a small clock rollback', async t => {
  const {open, close, setTime} = fixture(t);
  const service = open();
  const installed = await service.install(tom, installArgs('short', 1), resolvePack);
  setTime(start + day);
  assert.throws(() => service.renew(tom, {...leaseArgs(installed, 'too-late'), duration_days: 1}),
    {code: 'SKILL_EXPIRED'});
  close();

  setTime(start + day - 1_000);
  assert.deepEqual(open().list(tom), []);
});

test('employee and tenant scopes isolate reads, operations, and reclamation of shared content', async t => {
  const {root, open, setTime, close} = fixture(t);
  let service = open();
  const first = await service.install(tom, installArgs('short', 1), resolvePack);
  const second = await service.install(sofia, installArgs(), resolvePack);
  await service.install(otherTom, installArgs('short'), resolvePack);
  const ref = service.list(tom)[0].ref;
  for (const stranger of [sofia, otherTom]) {
    assert.throws(() => service.read(stranger, ref), {code: 'SKILL_REFERENCE_STALE'});
    assert.throws(() => service.renew(stranger, {...leaseArgs(first, 'foreign-renew'), duration_days: 5}),
      {code: 'SKILL_REFERENCE_STALE'});
    assert.throws(() => service.uninstall(stranger, leaseArgs(first, 'foreign-remove')), {code: 'SKILL_REFERENCE_STALE'});
  }
  assert.deepEqual(payloads(root), [{tenant_id: 'tenant-a', retained: 1}, {tenant_id: 'tenant-b', retained: 1}]);

  setTime(start + day);
  assert.equal(service.sweep(), 1);
  assert.equal(service.sweep(), 0);
  assert.deepEqual(service.list(tom), []);
  assert.equal(service.list(sofia)[0].lease_id, second.lease_id);
  assert.deepEqual(payloads(root), [{tenant_id: 'tenant-a', retained: 1}, {tenant_id: 'tenant-b', retained: 1}]);
  const uninstall = leaseArgs(second, 'remove-last');
  const removed = service.uninstall(sofia, uninstall);
  assert.equal(removed.state, 'uninstalled');
  assert.equal(removed.revision, 2);
  assert.deepEqual(payloads(root), [{tenant_id: 'tenant-a', retained: 0}, {tenant_id: 'tenant-b', retained: 1}]);

  close();
  service = open();
  assert.deepEqual(service.uninstall(sofia, uninstall), removed);
  assert.ok(service.read(otherTom, service.list(otherTom)[0].ref).isCurrent());
  await assert.rejects(service.install(tom, installArgs('changed-version'), () => pack({files: {'SKILL.md': 'Changed contents'}})),
    {code: 'SKILL_PACKAGE_CONFLICT'});
  await service.install(tom, installArgs('same-version'), resolvePack);
  assert.deepEqual(payloads(root), [{tenant_id: 'tenant-a', retained: 1}, {tenant_id: 'tenant-b', retained: 1}]);
});

test('market packages require safe text filenames, a real entry, bounded text, and a matching fingerprint', async t => {
  const {root, open} = fixture(t);
  const service = open();
  const badFiles = [
    {'notes.md': 'Missing entry'},
    {'SKILL.md': '   '},
    {'SKILL.md': 'ok', '../escape': 'Outside'},
    {'SKILL.md': 'ok', 'nested\\escape.md': 'Outside'},
    {'SKILL.md': 'ok', 'binary.md': 'Binary\0data'},
    {'SKILL.md': 'ok', 'too-long.md': 'a'.repeat(128 * 1024 + 1)},
    {'SKILL.md': '\ud800'},
  ];
  for (const files of badFiles) {
    await assert.rejects(service.install(tom, installArgs(), () => pack({files})), {code: 'SKILL_PACKAGE_INVALID'});
  }
  await assert.rejects(service.install(tom, installArgs(), () => pack({digest: '0'.repeat(64)})), {code: 'SKILL_PACKAGE_INVALID'});
  assert.deepEqual(service.list(tom), []);
  assert.deepEqual(payloads(root), []);
});

test('a failed stored fingerprint check prevents reading corrupt package text', async t => {
  const {root, open, close} = fixture(t);
  const service = open();
  await service.install(tom, installArgs(), resolvePack);
  const {ref} = service.list(tom)[0];
  close();

  const db = new Database(join(root, databaseName), {fileMustExist: true});
  try {
    db.prepare('UPDATE personal_skill_packages SET digest=?').run('1'.repeat(64));
  } finally {
    db.close();
  }
  const reopened = open();
  assert.deepEqual(reopened.list(tom), []);
  assert.throws(() => reopened.read(tom, ref), {code: 'SKILL_REFERENCE_STALE'});
});

test('the sweep timer clears expired content and stops when the store closes', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {root, open, close, setTime} = fixture(t);
  const service = open();
  await service.install(tom, installArgs('one-day', 1), resolvePack);
  assert.deepEqual(payloads(root), [{tenant_id: 'tenant-a', retained: 1}]);
  setTime(start + day);
  t.mock.timers.tick(300_000);
  assert.deepEqual(payloads(root), [{tenant_id: 'tenant-a', retained: 0}]);
  close();
  t.mock.timers.tick(300_000);
  assert.throws(() => service.list(tom), {code: 'SKILL_UNAVAILABLE'});
});

test('a private database with a newer version or changed schema is left intact', t => {
  const {root, open, close} = fixture(t);
  const path = join(root, databaseName);
  open();
  close();
  assert.equal(lstatSync(path).mode & 0o777, 0o600);

  function modify(change) {
    const db = new Database(path, {fileMustExist: true});
    try { return change(db); } finally { db.close(); }
  }
  modify(db => db.pragma('user_version = 99'));
  assert.throws(open, {code: 'SKILL_STORAGE_VERSION'});
  assert.equal(modify(db => db.pragma('user_version', {simple: true})), 99);
  modify(db => {
    db.pragma('user_version = 1');
    db.exec('CREATE TABLE custom_payload(content TEXT)');
  });
  assert.throws(open, {code: 'SKILL_STORAGE_VERSION'});
  assert.equal(modify(db => db.prepare("SELECT name FROM sqlite_schema WHERE name='custom_payload'").get().name), 'custom_payload');
});

test('SQLite cannot open a symlink in the private store location', t => {
  const {root, open} = fixture(t);
  const canary = join(root, 'canary');
  writeFileSync(canary, 'fixture', {mode: 0o600});
  symlinkSync(canary, join(root, databaseName));
  assert.throws(open, {code: 'HOST_SPACE_IDENTITY'});
});

const center = root => join(root,'skills','packages');
const directory = (root,agent) => join(root,'skills','agents',hashValue(agent.tenantId),hashValue(agent.agentId),'skills');
const linkOf = (root,agent,lease) => join(directory(root,agent),lease.lease_id);
const missing = path => assert.equal(lstatSync(path,{throwIfNoEntry:false}),undefined);

test('employee directories share immutable content across leases and tenants and release only the final copy',async t=>{
  const {root,open,setTime}=fixture(t);
  const s=open();
  s.provision(tom);
  assert.deepEqual(readdirSync(directory(root,tom)),[]);
  const a=await s.install(tom,installArgs('tom',1),resolvePack);
  const b=await s.install(sofia,installArgs('sofia'),resolvePack);
  const c=await s.install(otherTom,installArgs('tom'),resolvePack);
  const one=linkOf(root,tom,a), two=linkOf(root,sofia,b), three=linkOf(root,otherTom,c);
  const target=join(center(root),pack().digest);
  for (const link of [one,two,three]) {
    assert.ok(lstatSync(link).isSymbolicLink());
    assert.ok(!readlinkSync(link).startsWith('/'));
    assert.equal(realpathSync(link),target);
    assert.equal(lstatSync(join(link,'SKILL.md')).mode & 0o777,0o400);
  }
  assert.deepEqual(readdirSync(center(root)),[pack().digest]);
  const initial=lstatSync(two).ino;
  const renewed=s.renew(sofia,{...leaseArgs(b,'renew'),duration_days:5});
  assert.equal(lstatSync(two).ino,initial);
  setTime(start+day);
  s.sweep();
  missing(one);
  assert.equal(realpathSync(two),target);
  s.uninstall(sofia,leaseArgs(renewed,'leave'));
  missing(two);
  assert.equal(realpathSync(three),target);
  s.uninstall(otherTom,leaseArgs(c,'retire'));
  missing(three);
  missing(target);
});

test('restart repairs missing and misdirected links, drops forged and pending links, never follows them',async t=>{
  const {root,open,close}=fixture(t);
  const s=open();
  const a=await s.install(tom,installArgs(),resolvePack);
  const b=await s.install(sofia,installArgs(),resolvePack);
  const one=linkOf(root,tom,a), two=linkOf(root,sofia,b);
  const target=realpathSync(one);
  const selected=s.read(tom,s.list(tom)[0].ref);
  const elsewhere=join(root,'not-owned');
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere,'SKILL.md'),'unrelated');
  unlinkSync(one);
  symlinkSync(elsewhere,one);
  unlinkSync(two);
  assert.equal(selected.isCurrent(),false);
  assert.throws(()=>s.read(tom,selected.ref),{code:'SKILL_REFERENCE_STALE'});
  const forged=join(directory(root,tom),b.lease_id);
  symlinkSync(target,forged);
  assert.deepEqual(s.list(tom),[]);
  const loop=join(directory(root,tom),'.pending-'+randomUUID());
  symlinkSync(loop,loop);
  const staged=join(center(root),'.pending-'+randomUUID());
  mkdirSync(staged,{mode:0o700});
  symlinkSync(elsewhere,join(staged,'external'));
  const orphan=join(center(root),'c'.repeat(64));
  mkdirSync(orphan,{mode:0o700});
  close();
  const restarted=open();
  assert.equal(realpathSync(one),target);
  assert.equal(realpathSync(two),target);
  assert.equal(restarted.read(tom,selected.ref).body,pack().files['SKILL.md']);
  for(const path of [loop,forged,staged,orphan])missing(path);
  assert.equal(readFileSync(join(elsewhere,'SKILL.md'),'utf8'),'unrelated');
});

test('changed body, injected package links and aliased employee parents cannot authorize a read',async t=>{
  const {root,open}=fixture(t);
  const s=open();
  const lease=await s.install(tom,installArgs(),resolvePack);
  const selected=s.read(tom,s.list(tom)[0].ref);
  const link=linkOf(root,tom,lease);
  const original=join(realpathSync(link),'SKILL.md');
  const outside=join(root,'canary');
  writeFileSync(outside,'other',{mode:0o400});
  unlinkSync(original);
  symlinkSync(outside,original);
  assert.equal(selected.isCurrent(),false);
  assert.throws(()=>s.read(tom,selected.ref),{code:'SKILL_PACKAGE_INVALID'});
  unlinkSync(original);
  writeFileSync(original,'changed',{mode:0o400});
  assert.throws(()=>s.read(tom,selected.ref),{code:'SKILL_PACKAGE_INVALID'});
  const dir=directory(root,tom);
  renameSync(dir,dir+'-old');
  symlinkSync(dir+'-old',dir);
  assert.deepEqual(s.list(tom),[]);
  assert.throws(()=>s.read(tom,selected.ref),{code:'SKILL_REFERENCE_STALE'});
  assert.equal(readFileSync(outside,'utf8'),'other');
});

test('a fresh version uses another directory without changing colleagues or reviving retired references',async t=>{
  const {root,open}=fixture(t);
  const s=open();
  const first=await s.install(tom,installArgs(),resolvePack);
  const peer=await s.install(sofia,installArgs(),resolvePack);
  const v1=s.read(tom,s.list(tom)[0].ref);
  const v2=pack({version:'2.0.0',files:{'SKILL.md':'v2'}});
  s.uninstall(tom,leaseArgs(first,'remove'));
  const second=await s.install(tom,installArgs('upgrade'),()=>v2);
  assert.equal(v1.isCurrent(),false);
  missing(linkOf(root,tom,first));
  assert.equal(readFileSync(join(linkOf(root,sofia,peer),'SKILL.md'),'utf8'),v1.body);
  assert.equal(realpathSync(linkOf(root,tom,second)),join(center(root),v2.digest));
  assert.equal(readdirSync(center(root)).length,2);
});

function seedLegacy(root,{corrupt=false}={}) {
  const path=join(root,databaseName);
  writeFileSync(path,'',{mode:0o600});
  const db=new Database(path);
  try {
    db.exec(readFileSync(new URL('./fixtures/personal-skills-v1.sql',import.meta.url),'utf8'));
    const original=pack({files:{'SKILL.md':'Original instruction','references/template.txt':'Template'}});
    const {origin,slug,version,digest,description}=original;
    const id=randomUUID();
    const receipt={id:slug,source:'personal',origin,lease_id:id,version,revision:1,state:'active',
      expires_at:new Date(start+day*7).toISOString()};
    db.prepare('INSERT INTO personal_skill_packages VALUES (?,?,?,?,?,?,?)').run(tom.tenantId,origin,slug,version,
      corrupt?'0'.repeat(64):digest,description,JSON.stringify(Object.entries(original.files)));
    const insert=db.prepare("INSERT INTO personal_skill_leases VALUES (?,?,?,?,?,?,?,?,1,'active')");
    insert.run(id,tom.tenantId,tom.agentId,origin,slug,version,start,start+day*7);
    insert.run(randomUUID(),sofia.tenantId,sofia.agentId,origin,slug,version,start,start+day);
    db.prepare('INSERT INTO personal_skill_receipts VALUES(?,?,?,?,?)').run(tom.tenantId,tom.agentId,'install',
      hashValue(['install','candidate-a',7*day]),JSON.stringify(receipt));
    return {receipt,original};
  } finally { db.close(); }
}

test('v1 migration exports attachments once, preserves receipts and deadlines, skips expired links, and reopens offline',async t=>{
  const {root,open,close,setTime}=fixture(t);
  const {receipt,original}=seedLegacy(root);
  setTime(start+2*day);
  for (let i=0;i<2;i++){
    const s=open();
    const [item]=s.list(tom);
    assert.equal(item.revision,receipt.revision);
    assert.equal(item.expires_at,receipt.expires_at);
    assert.deepEqual(s.list(sofia),[]);
    assert.deepEqual(await s.install(tom,installArgs(),()=>assert.fail('no download')),receipt);
    assert.equal(realpathSync(linkOf(root,tom,item)),join(center(root),original.digest));
    assert.equal(s.read(tom,item.ref,'references/template.txt').body,'Template');
    close();
  }
  const db=new Database(join(root,databaseName),{readonly:true});
  try {
    assert.equal(db.pragma('user_version',{simple:true}),2);
    assert.deepEqual(JSON.parse(db.prepare('SELECT manifest FROM personal_skill_packages').pluck().get()),
      ['SKILL.md','references/template.txt']);
  } finally { db.close(); }
});

test('a failed v1 export leaves the old schema, original payloads and receipts intact',t=>{
  const {root,open}=fixture(t);
  const {original}=seedLegacy(root,{corrupt:true});
  assert.throws(open,{code:'SKILL_PACKAGE_INVALID'});
  const db=new Database(join(root,databaseName),{readonly:true});
  try {
    assert.equal(db.pragma('user_version',{simple:true}),1);
    assert.equal(db.prepare('SELECT files FROM personal_skill_packages').pluck().get(),JSON.stringify(Object.entries(original.files)));
    assert.equal(db.prepare('SELECT count(*) FROM personal_skill_receipts').pluck().get(),1);
  } finally {db.close();}
});

test('abrupt exit after publishing a real link but before commit leaves no authorization or orphan after restart',async t=>{
  const {root,open}=fixture(t);
  const moduleUrl=new URL('../src/agent/personal-skills.mjs',import.meta.url).href;
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import {createPersonalSkills} from ${JSON.stringify(moduleUrl)};
    import {existsSync,readdirSync} from 'node:fs';
    const dir=${JSON.stringify(directory(root,tom))};
    const service=createPersonalSkills(${JSON.stringify(root)}, {now:()=>${start}});
    const subject={tenantId:'tenant-a',agentId:'tom',isCurrent:()=>{
      if (existsSync(dir) && readdirSync(dir).length) process.exit(77);
      return true;
    }};
    await service.install(subject,${JSON.stringify(installArgs())},()=>${'('+JSON.stringify(pack())+')'});
  `],{timeout:10000,encoding:'utf8'});
  assert.equal(child.status,77,child.stderr);
  assert.equal(readdirSync(directory(root,tom)).length,1);
  assert.equal(readdirSync(center(root)).length,1);
  const s=open();
  assert.deepEqual(s.list(tom),[]);
  assert.deepEqual(readdirSync(directory(root,tom)),[]);
  assert.deepEqual(readdirSync(center(root)),[]);
  assert.ok((await s.install(tom,installArgs(),resolvePack)).lease_id);
});

test('interrupted unlink cannot revive access and restart completes cleanup without touching a redirected path',async t=>{
  const {root,open,close}=fixture(t);
  const s=open();
  const first=await s.install(tom,installArgs(),resolvePack);
  const before=s.read(tom,s.list(tom)[0].ref);
  const original=directory(root,tom);
  const other=join(root,'outside');
  mkdirSync(other,{mode:0o700});
  const canary=join(other,first.lease_id);
  symlinkSync('untouched',canary);
  renameSync(original,original+'-paused');
  symlinkSync(other,original);
  const remove=leaseArgs(first,'remove');
  const receipt=s.uninstall(tom,remove);
  assert.equal(receipt.state,'uninstalled');
  assert.equal(readlinkSync(canary),'untouched');
  unlinkSync(original);
  renameSync(original+'-paused',original);
  assert.ok(lstatSync(linkOf(root,tom,first)).isSymbolicLink());
  assert.equal(before.isCurrent(),false);
  assert.throws(()=>s.read(tom,before.ref),{code:'SKILL_REFERENCE_STALE'});
  close();
  const restarted=open();
  assert.deepEqual(restarted.uninstall(tom,remove),receipt);
  assert.deepEqual(readdirSync(original),[]);
  assert.deepEqual(readdirSync(center(root)),[]);
  assert.equal(readlinkSync(canary),'untouched');
});
