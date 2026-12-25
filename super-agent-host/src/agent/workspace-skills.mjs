import { createHash, randomUUID } from 'node:crypto';
import { constants, lstatSync, realpathSync } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readRecord, statPrivate } from '../storage/files.mjs';

const skillId = /^[a-z0-9][a-z0-9_.-]{0,119}$/;
const entryFile = 'SKILL.md';
const maxTextBytes = 128 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });

function unavailable() {
  return Object.assign(Error('The selected Skill source is unavailable.'), { code: 'SKILL_UNAVAILABLE' });
}

function stale() {
  return Object.assign(Error('Refresh Skills and select the current source.'), { code: 'SKILL_REFERENCE_STALE' });
}

function hash(...parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function identity(stat) {
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function stamp(stat) {
  return [identity(stat), stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function own(record, key) {
  return key !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

function subjectKey(subject) {
  if (!subject || typeof subject.isCurrent !== 'function' || subject.isCurrent() !== true) throw unavailable();
  const { tenantId, agentId, sessionId, taskId } = subject;
  const ids = [tenantId, agentId, sessionId];
  if (taskId !== undefined) ids.push(taskId);
  if (!ids.every(id => typeof id === 'string' && id.length > 0)) throw unavailable();
  return hash(ids);
}

function safeRelative(path) {
  return typeof path === 'string' && path.length <= 1024 && !/[\\:\u0000-\u001f\u007f]/u.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..');
}

function isWithin(root, path) {
  const offset = relative(root, path);
  return !isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep);
}

function workspaceLocation(project, subject) {
  const binding = typeof project === 'string' ? { root: project } : project;
  if (!record(binding)) throw unavailable();
  const { root, cwd, tasks = {}, sessions = {} } = binding;
  if (typeof root !== 'string' || !isAbsolute(root) || resolve(root) !== root ||
    !record(tasks) || !record(sessions)) throw unavailable();

  // The live Host can override the private defaults. Tool calls do not provide cwd.
  const work = [subject.cwd, own(tasks, subject.taskId), own(sessions, subject.sessionId), cwd, root]
    .find(value => value !== undefined);
  if (work === null) return { root, cwd: null };
  if (typeof work !== 'string' || !work || work.includes('\0')) throw unavailable();
  const directory = resolve(root, work);
  if (!isWithin(root, directory)) throw unavailable();
  return { root, cwd: directory };
}

function canonicalDirectory(path) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isDirectory() || realpathSync(path) !== path) throw unavailable();
  return identity(stat);
}

function projectRoot(root, cwd) {
  let current = cwd;
  for (;;) {
    const marker = join(current, '.git');
    try {
      const stat = lstatSync(marker);
      // Git worktrees and submodules can use a file as their marker.
      if ((!stat.isFile() && !stat.isDirectory()) || realpathSync(marker) !== marker) throw unavailable();
      return current;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (current === root) return cwd;
    current = dirname(current);
  }
}

// A missing directory or entry is a confirmed absence. An inaccessible or
// unexpected object must not make a lower-priority same-name Skill appear.
function observe(path, type) {
  try {
    const stat = lstatSync(path, { bigint: true });
    const expected = type === 'directory' ? stat.isDirectory() : stat.isFile();
    if (expected && realpathSync(path) === path) return { kind: 'present', version: stamp(stat) };
    return { kind: 'unavailable', version: stamp(stat) };
  } catch (error) {
    return { kind: error.code === 'ENOENT' ? 'absent' : 'unavailable', version: error.code };
  }
}

function matches(left, right) {
  return left.kind === right.kind && left.version === right.version;
}

async function readText(path, expected) {
  let file;
  try {
    if (await realpath(path) !== path) throw unavailable();
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await file.stat({ bigint: true });
    if (expected !== undefined && stamp(before) !== expected) throw stale();
    if (!before.isFile() || before.size > BigInt(maxTextBytes)) throw unavailable();
    const size = Number(before.size);
    const buffer = Buffer.alloc(size + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const after = await file.stat({ bigint: true });
    const named = await lstat(path, { bigint: true });
    const version = stamp(before);
    if (bytesRead !== size || stamp(after) !== version || !named.isFile() ||
      stamp(named) !== version || await realpath(path) !== path) throw stale();

    let body;
    try { body = utf8.decode(buffer.subarray(0, bytesRead)); } catch { throw unavailable(); }
    if (body.includes('\0')) throw unavailable();
    return { body, version };
  } catch (error) {
    if (error.code === 'SKILL_REFERENCE_STALE') throw error;
    throw unavailable();
  } finally {
    await file?.close();
  }
}

function description(text) {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/.exec(text)?.[1];
  const summary = frontmatter?.match(/^description:[ \t]*(.*(?:\r?\n[ \t]+.+)*)/m)?.[1];
  return (summary ?? '').replace(/^[>|][+-]?\s*/, '').replace(/^(['"])(.*)\1$/s, '$2')
    .trim().replace(/\s+/g, ' ').slice(0, 300);
}

function skillCandidates(directory, results) {
  const bundles = [];
  const flatFiles = [];
  for (const entry of results) {
    const path = join(directory, entry.name);
    if (entry.name.endsWith('.md') && (entry.isFile() || entry.isSymbolicLink())) {
      const id = entry.name.slice(0, -3);
      if (skillId.test(id)) flatFiles.push({ id, path });
    } else if (skillId.test(entry.name) && (entry.isDirectory() || entry.isSymbolicLink())) {
      bundles.push({ id: entry.name, path: join(path, entryFile), bundle: path });
    }
  }
  // Within a source the bundle wins over a flat file with the same ID.
  return [...bundles, ...flatFiles];
}

async function discover(scope) {
  const proof = [];
  const entries = new Map();
  const blocked = new Set();
  let complete = scope.complete;
  if (!scope.project) return { proof, ordered: [], complete };

  function inspect(path, type) {
    const current = observe(path, type);
    proof.push({ path, type, current });
    return current;
  }

  for (const hidden of ['.dsh', '.agents']) {
    const directory = join(scope.project, hidden, 'skills');
    const observed = inspect(directory, 'directory');
    if (observed.kind === 'absent') continue;
    if (observed.kind === 'unavailable') {
      complete = false;
      break;
    }

    let entriesInDirectory;
    try { entriesInDirectory = await readdir(directory, { withFileTypes: true }); }
    catch {
      complete = false;
      break;
    }

    for (const candidate of skillCandidates(directory, entriesInDirectory)) {
      const { id, path, bundle } = candidate;
      if (entries.has(id) || blocked.has(id)) continue;
      if (bundle && inspect(bundle, 'directory').kind !== 'present') {
        complete = false;
        blocked.add(id);
        continue;
      }
      const file = inspect(path, 'file');
      if (file.kind === 'absent') continue;
      try {
        if (file.kind !== 'present') throw unavailable();
        const { body, version } = await readText(path, file.version);
        if (!body.trim()) continue;
        const ref = 'workspace:' + hash(scope.key, id, path, version, hash(body));
        const item = Object.freeze({ id, source: 'workspace', description: description(body), ref });
        entries.set(id, { ...candidate, item, version });
      } catch {
        complete = false;
        blocked.add(id);
      }
    }
  }

  const ordered = [...entries.keys()].sort().map(id => entries.get(id));
  return { proof, ordered, complete };
}

export function createWorkspaceSkills(root) {
  const settingsPath = join(root, 'skill-sources.json');
  const catalogOwner = randomUUID();

  function capture(subject) {
    let key;
    let config;
    try { key = hash(catalogOwner, subjectKey(subject)); }
    catch { return { key: null, complete: false }; }
    try {
      try {
        config = stamp(statPrivate(settingsPath, 'file'));
        if (realpathSync(settingsPath) !== settingsPath) throw unavailable();
      } catch (error) {
        if (error.code !== 'ENOENT' || config !== undefined) throw error;
        return { key: hash(key, 'unconfigured'), complete: true };
      }
      const settings = readRecord(settingsPath);
      if (stamp(statPrivate(settingsPath, 'file')) !== config || !record(settings)) throw unavailable();
      const projects = settings.projects === undefined ? {} : settings.projects;
      if (!record(projects)) throw unavailable();
      const project = own(projects, subject.agentId);
      if (project === undefined || project === null) return { key: hash(key, config, 'unbound'), complete: true };
      const location = workspaceLocation(project, subject);
      const { root, cwd } = location;
      if (cwd === null) return { key: hash(key, config, 'unbound'), complete: true };
      const authorization = canonicalDirectory(root);
      canonicalDirectory(cwd);
      const selected = projectRoot(root, cwd);
      const projectIdentity = selected === root ? authorization : canonicalDirectory(selected);
      return { key: hash(key, config, root, authorization, selected, projectIdentity), project: selected, complete: true };
    } catch {
      return { key: hash(key, config, 'incomplete'), complete: false };
    }
  }

  function catalog(subject, scope, { proof, ordered, complete }) {
    const items = Object.freeze(ordered.map(entry => entry.item));
    const byRef = new Map(ordered.map(entry => [entry.item.ref, entry]));
    const revision = hash(scope.key, complete, items);
    function isCurrent() {
      return scope.key !== null && capture(subject).key === scope.key &&
        proof.every(({ path, type, current }) => matches(current, observe(path, type)));
    }
    return Object.freeze({
      items, complete, revision, isCurrent,
      async read(ref, path = entryFile) {
        if (!safeRelative(path)) throw unavailable();
        const entry = byRef.get(ref);
        if (!entry || !isCurrent()) throw stale();
        if (path !== entryFile && !entry.bundle) throw unavailable();
        const selected = path === entryFile ? entry.path : join(entry.bundle, path);
        const { body, version } = await readText(selected, path === entryFile ? entry.version : undefined);
        const contentIsCurrent = () => {
          if (!isCurrent()) return false;
          const file = observe(selected, 'file');
          return file.kind === 'present' && file.version === version;
        };
        if (!contentIsCurrent()) throw stale();
        return { ...entry.item, body, isCurrent: contentIsCurrent };
      },
    });
  }

  return {
    async snapshot(subject) {
      // Retry once when workspace files or the binding change during discovery.
      for (let attempt = 0; attempt < 2; attempt++) {
        const scope = capture(subject);
        const current = catalog(subject, scope, await discover(scope));
        if (scope.key === null || current.isCurrent()) return current;
      }
      return catalog(subject, capture(subject), { proof: [], ordered: [], complete: false });
    },
  };
}
