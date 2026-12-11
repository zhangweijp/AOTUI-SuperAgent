import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { resolveDaemonConnection, type ResolvedDaemonConnection } from './api-bootstrap';

export interface PackagedBackendHandle {
  connection: ResolvedDaemonConnection;
  stop(): Promise<void>;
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
        descriptorError: `打包目录缺少随包 Node 24 后台资产（检查 ${nodeBin} 与 ${launcherEntry}）。`,
      },
      stop: async () => undefined,
    };
  }

  // 严禁提前 mkdirSync(dataDir)：Node 24 后台需原子创建全新 space 并配对两库（X01）
  mkdirSync(dirname(dataDir), { recursive: true });
  mkdirSync(dirname(descriptorPath), { recursive: true });

  const child: ChildProcess = spawn(
    nodeBin,
    [launcherEntry, '--data-dir', dataDir, '--descriptor', descriptorPath],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );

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
        reason: `等待本地 Node 24 后台 ready 超时（${readyTimeoutMs}ms）${stderrTail ? `：${stderrTail.slice(-240)}` : ''}`,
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
      finish({ ok: false, reason: `拉起随包 Node 24 后台失败：${err.message}` });
    });

    child.once('exit', (code, signal) => {
      finish({
        ok: false,
        reason: `随包 Node 24 后台在就绪前退出（code=${String(code)}, signal=${String(signal)}）${stderrTail ? `：${stderrTail.slice(-240)}` : ''}`,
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
