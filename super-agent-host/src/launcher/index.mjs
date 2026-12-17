import { fork } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fail, inspectSpace } from '../storage/files.mjs';
import {
  authorizedLaunch,
  awaitingLaunch,
  persistBinding,
  persistExit,
  reserveLaunch,
  persistRegistration,
  storageAdmitted,
  storageRegistered,
} from './protocol.mjs';

// This module is also safe to import in a trusted Electron parent. Only the
// forked Node 24 Host loads better-sqlite3. The child must await its binding.
export function startHostProcess({
  root,
  entry,
  args = [],
  execPath = process.execPath,
  env = {},
  stdio = ['ignore', 'inherit', 'inherit', 'ipc'],
}) {
  if (!isAbsolute(execPath) || !isAbsolute(entry))
    fail('HOST_LAUNCH_PATH', 'Host entry and Node binary must be absolute paths.', 400);
  if (!Array.isArray(stdio) || stdio.filter((fd) => fd === 'ipc').length !== 1) {
    fail('HOST_LAUNCH_IPC', 'The Host requires one dedicated parent IPC channel.', 400);
  }
  accessSync(execPath, constants.X_OK);
  accessSync(entry, constants.R_OK);
  if (!statSync(execPath).isFile() || !statSync(entry).isFile())
    fail('HOST_LAUNCH_PATH', 'Host entry and Node binary must resolve to regular files.', 400);
  const space = inspectSpace(root, true);
  const launch = reserveLaunch(space);
  const child = fork(entry, args, { execPath, execArgv: [], env, stdio });
  let bound;
  let requested = false;
  let registered = false;
  let sent = false;
  let resolveExit;
  let rejectExit;
  const exited = new Promise((resolve, reject) => {
    resolveExit = resolve;
    rejectExit = reject;
  });
  exited.catch(() => {}); // consumers can attach after receiving an early child failure

  function authorize() {
    if (!bound || !requested || sent || !child.connected) return;
    sent = true;
    child.send({ type: authorizedLaunch, root, hostEpoch: launch.hostEpoch, launchId: launch.launchId }, (err) => {
      if (err && child.exitCode === null && child.signalCode === null) child.kill();
    });
  }
  child.on('message', (msg) => {
    if (msg?.type === awaitingLaunch) {
      requested = true;
      authorize();
    }
    if (
      msg?.type === storageRegistered &&
      sent &&
      bound &&
      msg.launchId === bound.launchId &&
      msg.hostEpoch === bound.hostEpoch
    ) {
      try {
        if (!registered) {
          persistRegistration(space, bound);
          registered = true;
        }
        child.send({ type: storageAdmitted, launchId: bound.launchId, hostEpoch: bound.hostEpoch }, (err) => {
          if (err) child.kill();
        });
      } catch (err) {
        rejectExit(err);
        child.kill();
      }
    }
  });
  child.once('error', rejectExit);
  child.once('spawn', () => {
    try {
      bound = persistBinding(space, launch, child.pid);
      authorize();
    } catch (err) {
      rejectExit(err);
      child.kill();
    }
  });
  child.once('exit', (code, signal) => {
    try {
      if (!bound) fail('HOST_LAUNCH_MISMATCH', 'The parent could not persistently bind its child before exit.');
      resolveExit(persistExit(space, bound, code, signal));
    } catch (err) {
      rejectExit(err);
    }
  });
  return { child, hostEpoch: launch.hostEpoch, launchId: launch.launchId, exited };
}
