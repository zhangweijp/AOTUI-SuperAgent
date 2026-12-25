import { randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync,
  readlinkSync, readSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import {
  createPrivateDirectory, hashValue, requireCanonical, sameIdentity, statPrivate, syncDirectory,
} from '../storage/files.mjs';

const digestName = /^[a-f0-9]{64}$/;
const leaseName = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const exists = path => lstatSync(path, {throwIfNoEntry:false});
const invalid = () => Object.assign(Error('The personal Skill package or its binding is invalid.'),
  {code:'SKILL_PACKAGE_INVALID'});

function directory(path, create = false) {
  if (create && !exists(path)) createPrivateDirectory(path);
  const stat = statPrivate(path,'directory');
  requireCanonical(path);
  return stat;
}

function writeFile(path, text) {
  const fd = openSync(path, 'wx', 0o400);
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

// Never follow a path supplied by the employee link. Reconstruct the expected directory
// from the authorized database row, then verify the entire bounded tree against its digest.
function contents(root, digest, manifest) {
  const expected = new Set(JSON.parse(manifest));
  if (!expected.size || expected.size > 64 || !expected.has('SKILL.md')) throw invalid();
  const folders = new Set();
  for (const path of expected) {
    if (typeof path !== 'string' || path.length > 1024) throw invalid();
    for (let parent=dirname(path); parent!=='.' && parent!=='/'; parent=dirname(parent)) folders.add(parent);
  }
  const entries = [];
  let total = 0;
  function walk(dir) {
    directory(dir);
    for (const name of readdirSync(dir)) {
      const path = join(dir,name);
      const key = relative(root,path);
      if (folders.has(key)) { walk(path); continue; }
      if (!expected.delete(key)) throw invalid();
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() ||
          (stat.mode & 0o777) !== 0o400 || stat.size > 131072 || (total+=stat.size)>1048576) throw invalid();
      requireCanonical(path);
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const opened = fstatSync(fd);
        if (!sameIdentity(stat,opened) || opened.size !== stat.size) throw invalid();
        const bytes = Buffer.alloc(stat.size);
        let read = 0;
        while (read < bytes.length) {
          const count = readSync(fd, bytes, read, bytes.length-read, read);
          if (!count) throw invalid();
          read += count;
        }
        const after = fstatSync(fd);
        if (after.size !== stat.size || after.nlink !== 1 || !sameIdentity(opened,lstatSync(path))) throw invalid();
        entries.push([key, new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)]);
      } finally { closeSync(fd); }
    }
  }
  walk(root);
  entries.sort(([a],[b])=>a<b?-1:a>b?1:0);
  if (expected.size || hashValue(entries)!==digest) throw invalid();
  return entries;
}

export function createSkillDirectories(root) {
  const home = join(root,'skills');
  const packages = join(home,'packages');
  const agents = join(home,'agents');
  const marker = join(home,'.personal-skills-v2');
  const homeId = directory(home,true);
  if (!exists(marker) && readdirSync(home).length===0) {
    writeFile(marker,'2\n');
    syncDirectory(home);
  }
  const markerStat = exists(marker);
  if (!markerStat?.isFile() || markerStat.nlink!==1 || markerStat.size!==2 ||
      readFileSync(marker,'utf8')!=='2\n') throw invalid();
  const packageId = directory(packages,true);
  const agentsId = directory(agents,true);

  function owned() {
    if (!sameIdentity(homeId,directory(home)) || !sameIdentity(packageId,directory(packages)) ||
        !sameIdentity(agentsId,directory(agents))) throw invalid();
  }

  function location(digest) {
    if (!digestName.test(digest)) throw invalid();
    return join(packages,digest);
  }

  function employee(tenantId,agentId,create=true) {
    owned();
    const tenant = join(agents,hashValue(tenantId));
    const agent = join(tenant,hashValue(agentId));
    const links = join(agent,'skills');
    for (const dir of [tenant,agent,links]) directory(dir,create);
    return links;
  }

  function binding(row,create=false) {
    if (!leaseName.test(row.lease_id)) throw invalid();
    const dir = employee(row.tenant_id,row.agent_id,create);
    const target = location(row.digest);
    return {dir,link:join(dir,row.lease_id),target,relativeTarget:relative(dir,target)};
  }

  function linked(row) {
    try {
      const {link,target,relativeTarget} = binding(row);
      directory(target);
      return exists(link)?.isSymbolicLink() && readlinkSync(link)===relativeTarget &&
        realpathSync.native(link)===target;
    } catch { return false; }
  }

  function connect(row) {
    const {dir,link,target,relativeTarget} = binding(row,true);
    directory(target);
    if (linked(row)) return;
    const prior=exists(link);
    if (prior && !prior.isSymbolicLink()) throw invalid();
    const temp=join(dir,'.pending-'+randomUUID());
    symlinkSync(relativeTarget,temp,'dir');
    try {
      renameSync(temp,link);
      syncDirectory(dir);
      if (!linked(row)) throw invalid();
    } finally {
      if (exists(temp)?.isSymbolicLink()) unlinkSync(temp);
    }
  }

  function load(row) {
    try {
      owned();
      return contents(location(row.digest),row.digest,row.manifest);
    } catch { throw invalid(); }
  }

  function publish(pack) {
    owned();
    const target=location(pack.digest);
    if (exists(target)) { load(pack); return; }
    const stage=join(packages,'.pending-'+randomUUID());
    createPrivateDirectory(stage);
    try {
      for (const [path,body] of pack.entries) {
        let parent=stage;
        const parts=path.split('/');
        const file=parts.pop();
        for (const part of parts) {
          parent=join(parent,part);
          directory(parent,true);
        }
        writeFile(join(parent,file),body);
        syncDirectory(parent);
      }
      contents(stage,pack.digest,pack.manifest);
      owned();
      renameSync(stage,target);
      syncDirectory(packages);
    } finally {
      if (exists(stage)) rmSync(stage,{recursive:true});
    }
  }

  // Never follow an employee directory that was replaced by an alias. A single
  // invalid employee tree should not prevent other employees from recovering.
  function safeToScan(dir) {
    try { directory(dir); return true; }
    catch { return false; }
  }

  function removePackage(digest) {
    owned();
    const path = location(digest);
    if (!exists(path)) return;
    if (exists(path).isSymbolicLink()) unlinkSync(path);
    else {
      directory(path);
      rmSync(path,{recursive:true});
    }
    syncDirectory(packages);
  }

  function disconnect(row) {
    const {dir,link} = binding(row);
    if (exists(link)?.isSymbolicLink()) {
      unlinkSync(link);
      syncDirectory(dir);
    }
  }

  // The Host owns the space exclusively. SQLite decides which links and digests
  // survive a restart, including interruptions on either side of a commit.
  function reconcile(rows, strict=false) {
    owned();
    const keep = new Set(rows.map(row=>row.digest));
    const expected = new Set();
    const verified = new Map();
    for (const row of rows) {
      try {
        if (!verified.has(row.digest)) {
          load(row);
          verified.set(row.digest,row.manifest);
        }
        if (verified.get(row.digest)!==row.manifest) throw invalid();
        connect(row);
        expected.add(binding(row).link);
      } catch (error) {
        if (strict) throw error;
        // A missing or corrupted package cannot be projected. Keep the lease for recovery.
      }
    }
    for (const tenant of readdirSync(agents).filter(name=>digestName.test(name))) {
      const tenantDir=join(agents,tenant);
      if (!safeToScan(tenantDir)) continue;
      for (const agent of readdirSync(tenantDir).filter(name=>digestName.test(name))) {
        const agentDir=join(tenantDir,agent);
        if (!safeToScan(agentDir)) continue;
        const dir=join(agentDir,'skills');
        if (!safeToScan(dir)) continue;
        let changed=false;
        for (const name of readdirSync(dir)) {
          const link=join(dir,name);
          if (!expected.has(link) && exists(link)?.isSymbolicLink()) {
            unlinkSync(link);
            changed=true;
          }
        }
        if (changed) syncDirectory(dir);
      }
    }
    owned();
    for (const name of readdirSync(packages)) {
      if (keep.has(name)) continue;
      if (digestName.test(name)) { removePackage(name); continue; }
      if (!name.startsWith('.pending-') || !leaseName.test(name.slice(9))) continue;
      const path=join(packages,name);
      if (exists(path)?.isSymbolicLink()) unlinkSync(path);
      else {
        directory(path);
        rmSync(path,{recursive:true});
      }
      syncDirectory(packages);
    }
  }

  return {employee,linked,load,connect,publish,reconcile,disconnect,removePackage};
}
