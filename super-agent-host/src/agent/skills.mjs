import { createHash } from 'node:crypto';
import { constants, lstatSync, realpathSync } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { readRecord, statPrivate } from '../storage/files.mjs';

const entryFile = 'SKILL.md';
const maxTextBytes = 128 * 1024;
const skillId = /^[a-z0-9][a-z0-9_.-]{0,119}$/;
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

function fileStamp(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String);
}

function safeRelative(path) {
  return typeof path === 'string' && path.length <= 1024 && !/[\\:\u0000-\u001f\u007f]/u.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..');
}

async function readText(pack, relative) {
  if (!safeRelative(relative)) throw unavailable();
  const path = join(pack, relative);
  if (await realpath(path) !== path) throw unavailable();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(maxTextBytes)) throw unavailable();
    const expected = Number(before.size);
    const buffer = Buffer.alloc(expected + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const after = await file.stat({ bigint: true });
    const named = await lstat(path, { bigint: true });
    const identity = fileStamp(before).join(':');
    if (bytesRead !== expected || identity !== fileStamp(after).join(':') ||
      identity !== fileStamp(named).join(':') || !named.isFile() || await realpath(path) !== path) throw stale();
    const bytes = buffer.subarray(0, bytesRead);
    let body;
    try { body = utf8.decode(bytes); } catch { throw unavailable(); }
    if (body.includes('\0')) throw unavailable();
    return { body, revision: hash(relative, identity, createHash('sha256').update(bytes).digest('hex')),
      isCurrent() {
        try { return realpathSync(path) === path && fileStamp(lstatSync(path, { bigint: true })).join(':') === identity; }
        catch { return false; }
      } };
  } finally {
    await file.close();
  }
}

function isUnavailableSource(error) {
  return ['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM', 'SKILL_UNAVAILABLE', 'SKILL_REFERENCE_STALE'].includes(error?.code);
}

async function canonicalRoot(path) {
  if (path === undefined || path === null) return null;
  if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path) throw unavailable();
  try {
    if (await realpath(path) === path && (await lstat(path)).isDirectory()) return path;
  } catch (error) {
    if (!isUnavailableSource(error)) throw error;
  }
  return null;
}

function description(text) {
  const preamble = /^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/.exec(text)?.[1];
  const summary = preamble?.match(/^description:[ \t]*(.*(?:\r?\n[ \t]+.+)*)/m)?.[1];
  return (summary ?? '').replace(/^[>|][+-]?\s*/, '').replace(/^(['"])(.*)\1$/s, '$2').trim().replace(/\s+/g, ' ').slice(0, 300);
}

// The caller supplies current Host permissions. No tool input supplies a workspace or package directory.
export function createSkillReader(resolveAccess) {
  if (typeof resolveAccess !== 'function') throw new TypeError('Skill reads require a trusted access resolver.');

  async function current(subject) {
    const access = await resolveAccess(subject);
    if (!access || typeof access.stamp !== 'string' || !access.stamp || !Array.isArray(access.positionSkills)) throw unavailable();
    const positionSkills = new Set(access.positionSkills.filter(id => typeof id === 'string' && skillId.test(id)));
    const positionRoot = positionSkills.size ? await canonicalRoot(access.positionRoot) : null;
    const workspace = await canonicalRoot(access.projectRoot);
    const projectRoot = workspace && await canonicalRoot(join(workspace, '.agents', 'skills'));
    return { positionSkills, positionRoot, projectRoot,
      stamp: hash(access.stamp, [...positionSkills].sort(), positionRoot, workspace, projectRoot),
      hasAccess: access.hasAccess ?? (() => true) };
  }

  async function entry(scope, id) {
    const position = scope.positionSkills.has(id) ? scope.positionRoot : null;
    for (const [source, root] of [['project', scope.projectRoot], ['position', position]]) {
      if (!root) continue;
      const pack = join(root, id);
      try {
        const text = await readText(pack, entryFile);
        if (!text.body.trim()) continue;
        return { pack, text, reference: { id, source, description: description(text.body),
          revision: hash(scope.stamp, source, pack, text.revision) } };
      } catch (error) {
        if (!isUnavailableSource(error)) throw error;
      }
    }
    return null;
  }

  async function checkAccess(subject, scope) {
    const latest = await current(subject);
    if (latest.stamp !== scope.stamp) throw stale();
  }

  return {
    async list(subject) {
      const scope = await current(subject);
      const ids = new Set(scope.positionSkills);
      if (scope.projectRoot) {
        try {
          for (const candidate of await readdir(scope.projectRoot, { withFileTypes: true })) {
            if (candidate.isDirectory() && skillId.test(candidate.name)) ids.add(candidate.name);
          }
        } catch (error) {
          if (!isUnavailableSource(error)) throw error;
        }
      }
      const skills = [];
      for (const id of [...ids].sort()) {
        const selected = await entry(scope, id);
        if (selected) skills.push(selected.reference);
      }
      await checkAccess(subject, scope);
      return skills;
    },

    async read(subject, { id, revision, path = entryFile, fileRevision }) {
      if (typeof id !== 'string' || !skillId.test(id) || !safeRelative(path)) throw unavailable();
      const scope = await current(subject);
      const selected = await entry(scope, id);
      if (!selected || selected.reference.revision !== revision) throw stale();
      let text = selected.text;
      if (path !== entryFile) {
        try { text = await readText(selected.pack, path); }
        catch (error) {
          if (error.code === 'SKILL_REFERENCE_STALE') throw error;
          if (isUnavailableSource(error)) throw unavailable();
          throw error;
        }
      }
      if (fileRevision !== undefined && fileRevision !== text.revision) throw stale();
      await checkAccess(subject, scope);
      const isCurrent = () => scope.hasAccess() && selected.text.isCurrent() && text.isCurrent();
      if (!isCurrent()) throw stale();
      return { ...selected.reference, file: { path, revision: text.revision }, body: text.body, isCurrent };
    },
  };
}

export function createHostSkills(root, store) {
  const settingsPath = join(root, 'skill-sources.json');
  const selections = new Map();
  const bindingKey = ({ binding, registrationId }) =>
    hash(binding.tenantId, binding.agentId, binding.incarnationId, binding.grantId, registrationId);
  function hasAccess(work) {
    const { binding } = work;
    const agent = store.getAgent(binding.agentId);
    const app = store.getInstallation(binding.agentId, binding.installationId);
    return work.isCurrent() && agent?.tenantId === binding.tenantId && agent.enabled && !agent.paused &&
      !agent.recoveryBlocked && !agent.revocationConverging && app?.enabled && app.appDefinitionId === 'office' &&
      app.grantStatus === 'active' && app.incarnationId === binding.incarnationId && app.grantId === binding.grantId;
  }

  const settingsStamp = () => {
    try { return fileStamp(statPrivate(settingsPath, 'file')).join(':'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw unavailable(); }
  };
  const reader = createSkillReader(work => {
    if (!hasAccess(work)) return null;
    const settingsRevision = settingsStamp();
    let settings = {};
    if (settingsRevision !== null) {
      try { settings = readRecord(settingsPath); } catch { throw unavailable(); }
      if (!settings || typeof settings !== 'object' || Array.isArray(settings) || settingsStamp() !== settingsRevision) throw unavailable();
    }
    const projects = settings.projects ?? {};
    if (!projects || typeof projects !== 'object' || Array.isArray(projects)) throw unavailable();
    const projectRoot = Object.hasOwn(projects, work.binding.agentId) ? projects[work.binding.agentId] : undefined;
    return { positionSkills: work.positionSkills, positionRoot: settings.positionRoot, projectRoot,
      stamp: hash(bindingKey(work), work.positionId, work.positionRevision, settingsRevision),
      hasAccess: () => {
        try { return hasAccess(work) && settingsStamp() === settingsRevision; } catch { return false; }
      } };
  });

  return {
    list: reader.list,
    hasSelection: agentId => selections.has(agentId),
    async select(work, reference) {
      const agentId = work.binding.agentId;
      const key = bindingKey(work);
      if (reference === null) {
        if (!hasAccess(work)) throw unavailable();
        if (selections.get(agentId)?.key === key) selections.delete(agentId);
        return null;
      }
      const opened = await reader.read(work, reference);
      const selection = { id: opened.id, revision: opened.revision, path: opened.file.path, fileRevision: opened.file.revision };
      selections.set(agentId, { key, selection });
      return selection;
    },
    async capture(work) {
      const agentId = work.binding.agentId;
      const saved = selections.get(agentId);
      if (!saved || !hasAccess(work)) return undefined;
      if (saved.key !== bindingKey(work)) {
        selections.delete(agentId);
        return undefined;
      }
      try {
        const loaded = await reader.read(work, saved.selection);
        const isCurrent = () => selections.get(agentId) === saved && loaded.isCurrent();
        return isCurrent() ? { ...loaded, isCurrent } : undefined;
      } catch (error) {
        if (!isUnavailableSource(error)) throw error;
        if (selections.get(agentId) === saved) selections.delete(agentId);
        return undefined;
      }
    },
  };
}
