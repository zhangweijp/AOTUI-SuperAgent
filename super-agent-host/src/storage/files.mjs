import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  constants,
  fsyncSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { isMainThread } from 'node:worker_threads';

export class HostStorageError extends Error {
  constructor(code, message, status = 503) {
    super(message);
    this.name = 'HostStorageError';
    this.code = code;
    this.status = status;
    this.statusCode = status;
  }
}

export function fail(code, message, status) {
  throw new HostStorageError(code, message, status);
}

export function mainThread() {
  if (!isMainThread) fail('HOST_MAIN_THREAD_REQUIRED', 'Only the main thread may own or launch the Host.');
}

const privateModes = { file: 0o600n, directory: 0o700n };
export function statPrivate(path, kind) {
  const info = lstatSync(path, { bigint: true });
  const correctType = kind === 'file' ? info.isFile() && info.nlink === 1n : info.isDirectory();
  if (!correctType || info.uid !== BigInt(process.getuid()) || (info.mode & 0o777n) !== privateModes[kind]) {
    fail('HOST_SPACE_IDENTITY', 'The data space contains an unexpected file type, owner, link, or permissions.');
  }
  return info;
}

export function fileIdentity(info) {
  return { dev: String(info.dev), ino: String(info.ino) };
}

export function sameIdentity(left, right) {
  return left?.dev === right?.dev && left?.ino === right?.ino;
}

export function requireCanonical(path, fresh = false) {
  if (typeof path !== 'string' || !isAbsolute(path) || normalize(path) !== path || path.endsWith('/')) {
    fail('HOST_SPACE_PATH', 'The data-space path must be absolute and canonical.', 400);
  }
  const check = fresh ? dirname(path) : path;
  if (realpathSync.native(check) !== check) fail('HOST_SPACE_PATH', 'Data-space path aliases are unsupported.');
}

export function assertLocalFilesystem(path) {
  // Darwin assigns filesystem type numbers dynamically. Resolve the actual volume
  // through df, including APFS firmlinks such as /Users on the Data volume.
  if (process.platform === 'darwin') {
    const volume = execFileSync('/bin/df', ['-P', path], { encoding: 'utf8' }).trim().split('\n').at(-1);
    const mount = volume?.match(/\s+\d+%\s+(.+)$/)?.[1];
    const mounts = execFileSync('/sbin/mount', ['-t', 'apfs'], { encoding: 'utf8' }).split('\n');
    if (
      mount &&
      mounts.some((line) => {
        const split = line.lastIndexOf(' (');
        return (
          split > 0 &&
          line.slice(0, split).endsWith(' on ' + mount) &&
          line
            .slice(split + 2, -1)
            .split(', ')
            .includes('local')
        );
      })
    )
      return;
  }
  if (process.platform === 'linux') {
    const type = Number(BigInt.asUintN(32, statfsSync(path, { bigint: true }).type));
    if ([0xef53, 0x58465342, 0x9123683e, 0x01021994].includes(type)) return; // ext, XFS, Btrfs, tmpfs
  }
  fail('HOST_FILESYSTEM_UNSUPPORTED', 'The Host requires a supported local filesystem.');
}

export function syncDirectory(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function createPrivateDirectory(path) {
  mkdirSync(path, { mode: 0o700 });
  syncDirectory(dirname(path));
}

const inodeKey = Symbol.for('@aotui/super-agent-host/original-db-inodes/v1');
const identityKey = (f) => f.dev + '/' + f.ino;
export function protectDatabaseFiles(space) {
  const originals = [space.files.main, space.files.lock].map(identityKey);
  if (!Object.hasOwn(process, inodeKey)) Object.defineProperty(process, inodeKey, { value: new Set() });
  if (originals.some((i) => process[inodeKey].has(i)))
    fail('HOST_ALREADY_OWNED', 'These SQLite files already have an owner in this process.');
  for (const inode of originals) process[inodeKey].add(inode);
}
export function readRecord(path) {
  const stat = statPrivate(path, 'file');
  if (process[inodeKey]?.has(identityKey(fileIdentity(stat))))
    fail('HOST_SPACE_IDENTITY', 'A trusted metadata record aliases an owned database.');
  if (stat.size < 2n || stat.size > 32768n) fail('HOST_RECORD_INVALID', 'Invalid trusted record size.');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!sameIdentity(fileIdentity(stat), fileIdentity(fstatSync(fd, { bigint: true })))) {
      fail('HOST_RECORD_INVALID', 'The trusted record changed during inspection.');
    }
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}

// link() publishes a completely written record without replacing any existing
// record. Both directory entries are synced before a caller acts on the result.
export function writeRecordOnce(path, record) {
  const directory = dirname(path);
  const tmp = join(directory, '.pending-' + randomUUID());
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, JSON.stringify(record) + '\n');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    linkSync(tmp, path);
  } finally {
    unlinkSync(tmp);
  }
  syncDirectory(directory);
}

export function hashValue(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export const names = { main: 'host.sqlite', lock: 'owner.lock.sqlite', launches: 'launches' };

export function inspectSpace(root, verifyVolume = false) {
  mainThread();
  requireCanonical(root);
  const rootId = fileIdentity(statPrivate(root, 'directory'));
  if (verifyVolume) assertLocalFilesystem(root);
  const lock = fileIdentity(statPrivate(join(root, names.lock), 'file'));
  const main = fileIdentity(statPrivate(join(root, names.main), 'file'));
  const launches = fileIdentity(statPrivate(join(root, names.launches), 'directory'));
  const identityPath = join(root, 'space.identity');
  const manifest = fileIdentity(statPrivate(identityPath, 'file'));
  if (sameIdentity(lock, main) || sameIdentity(manifest, main) || sameIdentity(manifest, lock)) {
    fail('HOST_SPACE_IDENTITY', 'The main database, lock and manifest must be distinct files.');
  }
  const identity = readRecord(identityPath);
  if (
    identity.version !== 1 ||
    identity.root !== root ||
    !sameIdentity(identity.files?.root, rootId) ||
    !sameIdentity(identity.files?.launches, launches) ||
    !sameIdentity(identity.files?.main, main) ||
    !sameIdentity(identity.files?.lock, lock) ||
    typeof identity.spaceId !== 'string' ||
    typeof identity.pairId !== 'string'
  ) {
    fail('HOST_SPACE_IDENTITY', 'The initialized data space does not match its trusted pairing record.');
  }
  return { ...identity, manifest };
}

export function assertSpaceStillOwned(space) {
  const root = space.root;
  requireCanonical(root);
  const actual = (name, kind) => fileIdentity(statPrivate(join(root, name), kind));
  if (
    !sameIdentity(space.files.root, actual('', 'directory')) ||
    !sameIdentity(space.files.launches, actual(names.launches, 'directory')) ||
    !sameIdentity(space.manifest, actual('space.identity', 'file')) ||
    !sameIdentity(space.files.main, actual(names.main, 'file')) ||
    !sameIdentity(space.files.lock, actual(names.lock, 'file'))
  ) {
    fail('HOST_SPACE_IDENTITY', 'The active Host data space or one of its paired files was replaced.');
  }
  for (const base of [names.main, names.lock]) {
    for (const suffix of ['-wal', '-shm', '-journal']) {
      try {
        statPrivate(join(root, base + suffix), 'file');
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
  }
}

export function checkSQLiteRuntime() {
  mainThread();
  if (process.versions.electron || process.versions.node.split('.')[0] !== '24') {
    fail('HOST_NODE_RUNTIME', 'Host SQLite requires a separate Node 24 process.');
  }
}
