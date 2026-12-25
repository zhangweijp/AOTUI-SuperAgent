import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createWorkspaceSkills } from '../src/agent/workspace-skills.mjs';

async function fixture(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'aotui-workspace-skills-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const host = join(directory, 'host');
  await mkdir(host, { mode: 0o700 });
  const settings = join(host, 'skill-sources.json');
  return {
    directory, settings, skills: createWorkspaceSkills(host),
    async configure(project) {
      const pending = settings + '.new';
      await writeFile(pending, JSON.stringify({ projects: { 'agent-1': project } }), { mode: 0o600 });
      await rename(pending, settings);
    },
  };
}

function subject(extra = {}) {
  return { tenantId: 'tenant-1', agentId: 'agent-1', sessionId: 'session-1', isCurrent: () => true, ...extra };
}

function skillText(marker) {
  return '---\ndescription: ' + marker + ' summary\n---\n\n' + marker + ' body\n';
}

async function writeSkill(root, id, marker, { provider = '.agents', flat = false } = {}) {
  const path = flat
    ? join(root, provider, 'skills', id + '.md')
    : join(root, provider, 'skills', id, 'SKILL.md');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, skillText(marker));
  return path;
}

function ids(catalog) {
  return catalog.items.map(skill => skill.id);
}

test('sibling directories share a Git root and only the winning same-root Skill is listed', async t => {
  const { directory, skills, configure } = await fixture(t);
  const root = join(directory, 'project');
  await mkdir(join(root, '.git'), { recursive: true });
  await writeSkill(root, 'review', 'PROJECT AGENTS');
  await writeSkill(root, 'review', 'PROJECT DSH', { provider: '.dsh' });
  await writeSkill(root, 'root-only', 'ROOT');
  await writeSkill(join(root, 'frontend'), 'frontend-only', 'FRONTEND');
  await writeSkill(join(root, 'backend'), 'backend-only', 'BACKEND');
  await configure({ root });

  const user = subject();
  const first = await skills.snapshot(user);
  assert.deepEqual(ids(first), ['review', 'root-only']);
  const [review] = first.items;
  assert.deepEqual(Object.keys(review).sort(), ['description', 'id', 'ref', 'source']);
  assert.equal(review.source, 'workspace');
  assert.equal(review.description, 'PROJECT DSH summary');
  assert.equal(first.complete, true);
  assert.doesNotMatch(JSON.stringify(first), /PROJECT DSH body|aotui-workspace-skills-/);

  for (const cwd of ['frontend', 'backend']) {
    user.cwd = cwd;
    const same = await skills.snapshot(user);
    assert.deepEqual(same.items, first.items);
    assert.equal(same.revision, first.revision);
    assert.equal(first.isCurrent(), true);
    assert.match((await same.read(review.ref)).body, /PROJECT DSH body/);
  }
});

test('a nested Git marker selects only the nested project, including file markers and empty repositories', async t => {
  const { directory, skills, configure } = await fixture(t);
  const root = join(directory, 'project');
  const nested = join(root, 'frontend');
  const child = join(nested, 'src');
  await mkdir(join(root, '.git'), { recursive: true });
  await mkdir(child, { recursive: true });
  await writeSkill(root, 'review', 'PARENT');
  await writeSkill(nested, 'review', 'NESTED');
  await configure({ root, cwd: child });

  const first = await skills.snapshot(subject());
  const [outer] = first.items;
  assert.equal(outer.description, 'PARENT summary');
  await writeFile(join(nested, '.git'), 'gitdir: private-reference\n');
  assert.equal(first.isCurrent(), false);
  await assert.rejects(first.read(outer.ref), { code: 'SKILL_REFERENCE_STALE' });

  const second = await skills.snapshot(subject());
  assert.deepEqual(ids(second), ['review']);
  const [inner] = second.items;
  assert.equal(inner.description, 'NESTED summary');
  assert.notEqual(inner.ref, outer.ref);
  await assert.rejects(second.read(outer.ref), { code: 'SKILL_REFERENCE_STALE' });
  assert.match((await second.read(inner.ref)).body, /NESTED body/);

  const emptyNested = join(root, 'independent');
  await mkdir(join(emptyNested, '.git'), { recursive: true });
  await mkdir(join(emptyNested, 'src'));
  const empty = await skills.snapshot(subject({ cwd: join(emptyNested, 'src') }));
  assert.equal(empty.complete, true);
  assert.deepEqual(ids(empty), []);
});

test('without Git markers in the authorized workspace only the current directory contributes Skills', async t => {
  const { directory, skills, configure } = await fixture(t);
  await mkdir(join(directory, '.git'));
  await writeSkill(directory, 'out-of-scope', 'OUTER REPO');
  const root = join(directory, 'allowed');
  await writeSkill(root, 'root-only', 'ROOT');
  await writeSkill(join(root, 'src'), 'child-only', 'CHILD');
  await mkdir(join(root, 'src', 'empty'));
  await configure({ root });

  assert.deepEqual(ids(await skills.snapshot(subject())), ['root-only']);
  const child = await skills.snapshot(subject({ cwd: 'src' }));
  assert.equal(child.complete, true);
  assert.deepEqual(ids(child), ['child-only']);
  assert.deepEqual(ids(await skills.snapshot(subject({ cwd: 'src/empty' }))), []);
});

test('private legacy, session, task and live working-directory bindings resolve in priority order', async t => {
  const { directory, skills, configure } = await fixture(t);
  const root = join(directory, 'project');
  for (const id of ['default', 'session', 'task', 'live']) await writeSkill(join(root, id), id, id.toUpperCase());
  await configure(join(root, 'default'));
  assert.deepEqual(ids(await skills.snapshot(subject())), ['default']);

  await configure({ root, cwd: 'default', sessions: { 'session-1': join(root, 'session') }, tasks: { 'task-1': 'task' } });
  assert.deepEqual(ids(await skills.snapshot(subject({ sessionId: 'other-session' }))), ['default']);
  assert.deepEqual(ids(await skills.snapshot(subject())), ['session']);
  const active = await skills.snapshot(subject({ taskId: 'task-1' }));
  assert.deepEqual(ids(active), ['task']);
  assert.deepEqual(ids(await skills.snapshot(subject({ taskId: 'task-1', cwd: 'live' }))), ['live']);
  const unbound = await skills.snapshot(subject({ taskId: 'task-1', cwd: null }));
  assert.equal(unbound.complete, true);
  assert.deepEqual(ids(unbound), []);

  const secondSession = await skills.snapshot(subject({ taskId: 'task-1', sessionId: 'second-session' }));
  const secondTenant = await skills.snapshot(subject({ taskId: 'task-1', tenantId: 'second-tenant' }));
  for (const other of [secondSession, secondTenant]) {
    assert.deepEqual(ids(other), ['task']);
    assert.notEqual(other.items[0].ref, active.items[0].ref);
    await assert.rejects(other.read(active.items[0].ref), { code: 'SKILL_REFERENCE_STALE' });
  }
});

test('a flat Markdown Skill loads its text and a bundle can load only its own attachments', async t => {
  const { directory, skills, configure } = await fixture(t);
  const root = join(directory, 'project');
  const main = await writeSkill(root, 'review', 'BUNDLE');
  await writeSkill(root, 'flat', 'FLAT', { flat: true });
  await writeSkill(root, 'review', 'LOWER SAME ID', { flat: true });
  await mkdir(join(dirname(main), 'references'));
  const attachment = join(dirname(main), 'references', 'rules.md');
  await writeFile(attachment, 'Rules version 1');
  await writeFile(join(directory, 'outside.md'), 'Outside marker');
  await symlink(join(directory, 'outside.md'), join(dirname(main), 'escape.md'));
  await configure({ root });

  const current = await skills.snapshot(subject());
  const [flat, bundle] = current.items;
  assert.deepEqual(ids(current), ['flat', 'review']);
  assert.match((await current.read(flat.ref)).body, /FLAT body/);
  await assert.rejects(current.read(flat.ref, 'review/SKILL.md'), { code: 'SKILL_UNAVAILABLE' });
  assert.match((await current.read(bundle.ref)).body, /BUNDLE body/);
  for (const path of ['../flat.md', 'references/../SKILL.md', '/etc/hosts', 'escape.md']) {
    await assert.rejects(current.read(bundle.ref, path), { code: 'SKILL_UNAVAILABLE' });
  }
  const file = await current.read(bundle.ref, 'references/rules.md');
  assert.equal(file.body, 'Rules version 1');
  assert.equal(file.isCurrent(), true);
  await writeFile(attachment, 'Rules version 2');
  assert.equal(file.isCurrent(), false);
  assert.equal((await current.read(bundle.ref, 'references/rules.md')).body, 'Rules version 2');
});

test('stale package references fail after file edits, new higher-priority entries and a binding switch', async t => {
  const { directory, skills, configure } = await fixture(t);
  const first = join(directory, 'first');
  const second = join(directory, 'second');
  await writeSkill(first, 'review', 'A');
  await writeSkill(second, 'review', 'B');
  // An empty higher-priority bundle can become active without adding a new
  // entry to the discovery directory.
  await mkdir(join(first, '.dsh', 'skills', 'review'), { recursive: true });
  await configure(first);
  const before = await skills.snapshot(subject());
  const [old] = before.items;
  await writeSkill(first, 'review', 'HIGHER', { provider: '.dsh' });
  assert.equal(before.isCurrent(), false);
  await assert.rejects(before.read(old.ref), { code: 'SKILL_REFERENCE_STALE' });

  const changed = await skills.snapshot(subject());
  const [selected] = changed.items;
  assert.match((await changed.read(selected.ref)).body, /HIGHER body/);
  await assert.rejects(changed.read(old.ref), { code: 'SKILL_REFERENCE_STALE' });
  await writeSkill(first, 'review', 'HIGHER EDITED', { provider: '.dsh' });
  assert.equal(changed.isCurrent(), false);
  await assert.rejects(changed.read(selected.ref), { code: 'SKILL_REFERENCE_STALE' });

  const edited = await skills.snapshot(subject());
  const [latest] = edited.items;
  const loaded = await edited.read(latest.ref);
  await configure(second);
  assert.equal(loaded.isCurrent(), false);
  assert.equal(edited.isCurrent(), false);
  await assert.rejects(edited.read(latest.ref), { code: 'SKILL_REFERENCE_STALE' });
  const current = await skills.snapshot(subject());
  assert.match((await current.read(current.items[0].ref)).body, /B body/);
  await assert.rejects(current.read(latest.ref), { code: 'SKILL_REFERENCE_STALE' });
});

test('authorization is checked again after an asynchronous read and after revocation', async t => {
  const { directory, skills, configure } = await fixture(t);
  const root = join(directory, 'project');
  await writeSkill(root, 'review', 'AUTHORIZED');
  await configure(root);

  let remaining = 100;
  const user = subject({ isCurrent: () => remaining-- > 0 });
  const current = await skills.snapshot(user);
  const [review] = current.items;
  const alreadyLoaded = await current.read(review.ref);
  remaining = 1;
  await assert.rejects(current.read(review.ref), { code: 'SKILL_REFERENCE_STALE' });
  assert.equal(alreadyLoaded.isCurrent(), false);
  assert.equal(current.isCurrent(), false);
  const revoked = await skills.snapshot(user);
  assert.equal(revoked.complete, false);
  assert.deepEqual(ids(revoked), []);
});

test('a new provider after Host restart issues fresh references for the same files', async t => {
  const { directory, skills, configure } = await fixture(t);
  const root = join(directory, 'project');
  await writeSkill(root, 'review', 'ACTIVE');
  await configure(root);
  const previous = await skills.snapshot(subject());
  const reopened = createWorkspaceSkills(join(directory, 'host'));
  const current = await reopened.snapshot(subject());
  assert.deepEqual(ids(current), ids(previous));
  assert.notEqual(current.items[0].ref, previous.items[0].ref);
  await assert.rejects(current.read(previous.items[0].ref), { code: 'SKILL_REFERENCE_STALE' });
  assert.match((await current.read(current.items[0].ref)).body, /ACTIVE body/);
});

test('missing configuration is complete, while unsafe paths, malformed settings and an unverified source are incomplete', async t => {
  const { directory, settings, skills, configure } = await fixture(t);
  assert.equal((await skills.snapshot(subject())).complete, true);

  const root = join(directory, 'project');
  const outside = join(directory, 'private');
  await writeSkill(root, 'review', 'LOWER');
  await writeSkill(outside, 'private', 'OUTSIDE');
  await symlink(outside, join(root, 'alias'));
  await mkdir(join(root, '.dsh'));
  await symlink(join(outside, '.agents', 'skills'), join(root, '.dsh', 'skills'));
  await configure({ root });

  for (const cwd of [outside, '../private', 'alias']) {
    const denied = await skills.snapshot(subject({ cwd }));
    assert.equal(denied.complete, false);
    assert.deepEqual(ids(denied), []);
  }
  const unverified = await skills.snapshot(subject());
  assert.equal(unverified.complete, false);
  assert.deepEqual(ids(unverified), []);
  assert.equal(unverified.isCurrent(), true);

  await rm(join(root, '.dsh', 'skills'));
  const checked = await skills.snapshot(subject());
  assert.equal(unverified.isCurrent(), false);
  assert.equal(checked.complete, true);
  assert.deepEqual(ids(checked), ['review']);
  await chmod(settings, 0o644);
  assert.equal(checked.isCurrent(), false);
  assert.equal((await skills.snapshot(subject())).complete, false);
  await chmod(settings, 0o600);
  await writeFile(settings, 'not valid JSON');
  assert.equal((await skills.snapshot(subject())).complete, false);
});
