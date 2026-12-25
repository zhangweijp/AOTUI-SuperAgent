import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { tMain } from '../shared/i18n/main-translator';
import { resolveDaemonConnection, type ResolvedDaemonConnection } from './api-bootstrap';

export interface PackagedBackendHandle {
  connection: ResolvedDaemonConnection;
  stop(): Promise<void>;
}

interface OfficePreviewFlags {
  calendar?: true;
  knowledge?: true;
  channelsPath?: string;
}

export function readOfficePreviewFlags(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  isPackaged: boolean,
): OfficePreviewFlags | undefined {
  const args = argv.filter(arg => arg.startsWith('--aotui-office'));
  if (!args.length) return;
  if (!isPackaged || [
    'AOTUI_HUMAN_API_DESCRIPTOR', 'AOTUI_HUMAN_API_URL', 'AOTUI_FIXTURE_MODE', 'ELECTRON_RENDERER_URL',
  ].some(key => env[key] !== undefined)) {
    throw new Error(tMain('launcher.previewRequiresBundled'));
  }

  const flags: OfficePreviewFlags = {};
  const seen = new Set<string>();
  const channelsFlag = '--aotui-office-channels=';
  for (const arg of args) {
    const [key] = arg.split('=', 1);
    if (seen.has(key)) throw new Error(tMain('launcher.previewDuplicateFlag'));
    seen.add(key);
    if (arg === '--aotui-office-calendar') flags.calendar = true;
    else if (arg === '--aotui-office-knowledge') flags.knowledge = true;
    else if (arg.startsWith(channelsFlag)) {
      const path = arg.slice(channelsFlag.length);
      if (!isAbsolute(path) || resolve(path) !== path || path.includes('\0')) {
        throw new Error(tMain('launcher.previewInvalidChannelsPath'));
      }
      flags.channelsPath = path;
    } else {
      throw new Error(tMain('launcher.previewInvalidFlag'));
    }
  }
  return flags;
}

export function prepareOfficePreviewUserData(userDataPath: string, flags: OfficePreviewFlags): string {
  // Keep unsafe file types/permissions away from first-launch provisioning; Host validates the contents.
  if (flags.channelsPath) {
    const stat = lstatSync(flags.channelsPath, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) ||
        realpathSync.native(flags.channelsPath) !== flags.channelsPath) {
      throw new Error(tMain('launcher.previewChannelsFileUnsafe'));
    }
  }
  mkdirSync(userDataPath, { recursive: true, mode: 0o700 });
  const path = join(realpathSync.native(userDataPath), 'office-preview');
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) ||
      realpathSync.native(path) !== path) {
    throw new Error(tMain('launcher.previewUserDataUnsafe'));
  }
  const space = lstatSync(join(path, 'space'), { throwIfNoEntry: false });
  if (space && !space.isDirectory()) throw new Error(tMain('launcher.previewSpaceUnsafe'));
  return path;
}

/**
 * 判断来自本次受控启动器子进程 stdout 的单行输出是否为就绪信号：
 * 按 Astra #8 对齐契约，固定为单行 "ready"。
 */
export function isLauncherReadyLine(line: string): boolean {
  return line.trim() === 'ready';
}

export function buildPackagedLauncherPaths(resourcesPath: string, userDataPath: string) {
  const nodeBin = resolve(join(resourcesPath, 'backend', 'node', 'bin', 'node'));
  const launcherEntry = resolve(
    join(resourcesPath, 'backend', 'super-agent-host', 'src', 'desktop-launch.mjs'),
  );
  const dataDir = resolve(join(userDataPath, 'space'));
  const descriptorPath = resolve(join(userDataPath, 'human-api.json'));
  return { nodeBin, launcherEntry, dataDir, descriptorPath };
}

/** Use one stable, separate Electron profile for the pre-unified desktop.
 * Both localStorage and the backend must switch together. Never retry an
 * arbitrary startup failure against a fresh database. */
export function selectPackagedUserData(resourcesPath: string, userDataPath: string): string {
  const separate = join(userDataPath, 'desktop-v21');
  const existing = lstatSync(separate, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isDirectory() || existing.uid !== process.getuid?.() || (existing.mode & 0o077) ||
        realpathSync.native(separate) !== separate) {
      throw new Error(tMain('launcher.v21ProfileUnsafe'));
    }
    // Once provisioned, keep this selection even if the old app is removed.
    // An unrelated empty directory cannot by itself redirect a current user.
    if (lstatSync(join(separate, 'space'), { throwIfNoEntry: false })) return separate;
  }
  const { nodeBin, launcherEntry, dataDir } = buildPackagedLauncherPaths(resourcesPath, userDataPath);
  if (!lstatSync(dataDir, { throwIfNoEntry: false })?.isDirectory()) return userDataPath;
  const probe = spawnSync(nodeBin, [join(dirname(launcherEntry), 'desktop-profile.mjs'), dataDir], {
    encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (probe.status !== 0 || probe.stdout !== 'legacy-desktop\n') return userDataPath;
  if (!existing) mkdirSync(separate, { mode: 0o700 });
  return separate;
}

/**
 * 打包态受控启动 Astra 提供的独立 Node 24 后台启动器：
 * - 严格等待本次子进程发出 ready 标记后，才读取 descriptorPath；
 * - 绝不读取启动前遗留的旧 descriptor 文件；
 * - 应用退出时向子进程发 SIGTERM 并等待退出。
 */
export async function startPackagedBackendLauncher(options: {
  resourcesPath: string;
  userDataPath: string;
  readyTimeoutMs?: number;
  officePreview?: OfficePreviewFlags;
  resolveProxy?: (origin: string) => Promise<string>;
}): Promise<PackagedBackendHandle> {
  const { nodeBin, launcherEntry, dataDir, descriptorPath } = buildPackagedLauncherPaths(
    options.resourcesPath,
    options.userDataPath,
  );
  const readyTimeoutMs = options.readyTimeoutMs ?? 20_000;

  if (!existsSync(nodeBin) || !existsSync(launcherEntry)) {
    return {
      connection: {
        apiUrl: null,
        token: null,
        fixtureMode: false,
        descriptorError: tMain('launcher.missingBundledBackend', { nodeBin, launcherEntry }),
      },
      stop: async () => undefined,
    };
  }

  // 严禁提前 mkdirSync(dataDir)：Node 24 后台需原子创建全新 space 并配对两库（X01）
  mkdirSync(dirname(dataDir), { recursive: true });
  mkdirSync(dirname(descriptorPath), { recursive: true });

  const args = [launcherEntry, '--data-dir', dataDir, '--descriptor', descriptorPath];
  const preview = options.officePreview;
  if (preview) {
    if (preview.calendar) args.push('--office-calendar');
    if (preview.knowledge) args.push('--office-knowledge');
    if (preview.channelsPath) args.push('--office-channels', preview.channelsPath);
  } else {
    args.push('--office-collaboration');
  }
  const resolveProxy = options.resolveProxy;
  if (resolveProxy) args.push('--desktop-proxy');
  const child: ChildProcess = spawn(
    nodeBin,
    args,
    {
      stdio: resolveProxy ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  if (resolveProxy) {
    // Only the bundled Host can use this channel. Keep the entire model request,
    // including its URL path, credentials and body, out of the main process.
    child.on('message', async (message: unknown) => {
      if (!message || typeof message !== 'object') return;
      const { type, id, origin } = message as Record<string,unknown>;
      if (type !== 'aotui.proxy.resolve' || !Number.isSafeInteger(id) ||
          typeof origin !== 'string' || origin.length > 2048) return;
      let rules: string | null = null;
      try {
        const url = new URL(origin);
        if (['https:', 'http:'].includes(url.protocol) && origin === url.origin) rules = await resolveProxy(origin);
      } catch { /* Return a failed lookup, never a silent direct connection. */ }
      if (child.connected) child.send({ type: 'aotui.proxy.result', id, rules }, () => {});
    });
  }

  // The launcher records its child's actual exit. A sent signal cannot stand in for that record.
  const closed = new Promise<void>((resolveClose) => child.once('close', () => resolveClose()));
  let stopRequested = false;
  const stop = (): Promise<void> => {
    if (!stopRequested) {
      stopRequested = true;
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    }
    return closed;
  };

  const readyResult = await new Promise<{ ok: true } | { ok: false; reason: string }>((res) => {
    let settled = false;
    let stdoutBuf = '';
    let stderrTail = '';

    const finish = (outcome: { ok: true } | { ok: false; reason: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      res(outcome);
    };

    const timeout = setTimeout(() => {
      finish({
        ok: false,
        reason: tMain('launcher.readyTimeout', {
          timeoutMs: readyTimeoutMs,
          tail: stderrTail ? `: ${stderrTail.slice(-240)}` : '',
        }),
      });
    }, readyTimeoutMs);

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdoutBuf += chunk;
      let idx = stdoutBuf.indexOf('\n');
      while (idx >= 0) {
        const line = stdoutBuf.slice(0, idx);
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (isLauncherReadyLine(line)) {
          finish({ ok: true });
          return;
        }
        idx = stdoutBuf.indexOf('\n');
      }
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderrTail = `${stderrTail}${chunk}`.slice(-1000);
    });

    child.once('error', (err) => {
      finish({ ok: false, reason: tMain('launcher.spawnFailed', { reason: err.message }) });
    });

    child.once('exit', (code, signal) => {
      if (/\b(HOST_SCHEMA_MISMATCH|OFFICE_SCHEMA_VERSION)\b/.test(stderrTail)) {
        finish({ ok: false, reason: tMain('launcher.schemaMismatch') });
        return;
      }
      finish({
        ok: false,
        reason: tMain('launcher.exitedBeforeReady', {
          code: String(code),
          signal: String(signal),
          tail: stderrTail ? `: ${stderrTail.slice(-240)}` : '',
        }),
      });
    });
  });

  if (!readyResult.ok) {
    await stop();
    return {
      connection: {
        apiUrl: null,
        token: null,
        fixtureMode: false,
        descriptorError: readyResult.reason,
      },
      stop,
    };
  }

  const connection = resolveDaemonConnection({ AOTUI_HUMAN_API_DESCRIPTOR: descriptorPath });
  return { connection, stop };
}
