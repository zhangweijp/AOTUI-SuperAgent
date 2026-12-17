import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  assertSpaceStillOwned,
  createPrivateDirectory,
  fail,
  inspectSpace,
  names,
  readRecord,
  statPrivate,
  writeRecordOnce,
  fileIdentity,
  sameIdentity,
} from '../storage/files.mjs';

export const awaitingLaunch = 'aotui.host.await-launch.v1';
export const authorizedLaunch = 'aotui.host.authorize-launch.v1';
export const storageRegistered = 'aotui.host.registered.v1';
export const storageAdmitted = 'aotui.host.admitted.v1';
const ticketDir = (space, epoch) => join(space.root, names.launches, String(epoch));

function slot(space, epoch) {
  const directory = ticketDir(space, epoch);
  statPrivate(directory, 'directory');
  const reserved = readRecord(join(directory, 'reserved.json'));
  if (
    reserved.spaceId !== space.spaceId ||
    reserved.pairId !== space.pairId ||
    reserved.hostEpoch !== epoch ||
    !Number.isSafeInteger(reserved.parentPid) ||
    typeof reserved.launchId !== 'string'
  ) {
    fail('HOST_LAUNCH_MISMATCH', 'The launch reservation does not belong to this data space.');
  }
  return reserved;
}

function validateBinding(reserved, record) {
  for (const field of ['spaceId', 'pairId', 'hostEpoch', 'launchId', 'parentPid']) {
    if (reserved[field] !== record[field])
      fail('HOST_LAUNCH_MISMATCH', 'Launch evidence belongs to a different process generation.');
  }
  if (!Number.isSafeInteger(record.childPid) || record.childPid < 1) {
    fail('HOST_LAUNCH_MISMATCH', 'Launch evidence has no bound OS child.');
  }
  return record;
}

export function predecessorExit(space, epoch) {
  try {
    const reserved = slot(space, epoch);
    const directory = ticketDir(space, epoch);
    const bound = validateBinding(reserved, readRecord(join(directory, 'bound.json')));
    const exit = validateBinding(reserved, readRecord(join(directory, 'exit.json')));
    if (
      exit.childPid !== bound.childPid ||
      !Number.isSafeInteger(exit.exitedAtMs) ||
      !(
        (Number.isInteger(exit.code) && exit.signal === null) ||
        (exit.code === null && typeof exit.signal === 'string')
      )
    ) {
      fail('HOST_EXIT_UNPROVEN', 'The previous Host has no matching OS exit evidence.');
    }
    return exit;
  } catch (err) {
    if (err.code === 'ENOENT')
      fail('HOST_EXIT_UNPROVEN', 'The trusted launcher has not recorded the previous Host process exit.');
    throw err;
  }
}

export function reserveLaunch(space) {
  const existing = readdirSync(join(space.root, names.launches));
  let latest = 0;
  for (const name of existing) {
    const epoch = Number(name);
    if (!Number.isSafeInteger(epoch) || epoch < 1 || name !== String(epoch)) {
      fail('HOST_LAUNCH_MISMATCH', 'The trusted launch ledger contains an unknown slot.');
    }
    latest = Math.max(latest, epoch);
  }
  if (existing.length !== latest)
    fail('HOST_LAUNCH_MISMATCH', 'The trusted launch ledger has a missing generation.');
  if (latest > 0) predecessorExit(space, latest);
  const hostEpoch = latest + 1;
  if (!Number.isSafeInteger(hostEpoch)) fail('HOST_LAUNCH_EXHAUSTED', 'The Host generation counter is exhausted.');
  const launch = {
    spaceId: space.spaceId,
    pairId: space.pairId,
    hostEpoch,
    launchId: randomUUID(),
    parentPid: process.pid,
  };
  const directory = ticketDir(space, hostEpoch);
  try {
    createPrivateDirectory(directory);
  } catch (err) {
    if (err.code === 'EEXIST') fail('HOST_LAUNCH_BUSY', 'Another trusted launcher reserved this Host generation.');
    throw err;
  }
  writeRecordOnce(join(directory, 'reserved.json'), launch);
  return launch;
}

export function persistBinding(space, launch, childPid) {
  const bound = validateBinding(launch, { ...launch, childPid });
  assertSpaceStillOwned(space);
  writeRecordOnce(join(ticketDir(space, launch.hostEpoch), 'bound.json'), bound);
  return bound;
}

export function persistExit(space, bound, code, signal) {
  // The caller is the original ChildProcess 'exit' listener. The child cannot
  // manufacture this record with a "shutdown complete" message or IPC EOF.
  assertLedger(space);
  const exit = { ...bound, exitedAtMs: Date.now(), code, signal };
  writeRecordOnce(join(ticketDir(space, bound.hostEpoch), 'exit.json'), exit);
  return exit;
}

export async function awaitParentLaunch(expectedRoot) {
  if (!process.connected || typeof process.send !== 'function') {
    fail('HOST_PARENT_REQUIRED', 'The Host must be started by its trusted parent over child-process IPC.');
  }
  const message = await new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      process.off('message', receive);
      process.off('disconnect', disconnected);
    };
    const disconnected = () => {
      cleanup();
      reject(new Error('The parent disconnected before binding this Host.'));
    };
    const receive = (msg) => {
      if (msg?.type === authorizedLaunch) {
        cleanup();
        resolve(msg);
      }
    };
    const timer = setTimeout(disconnected, 15000);
    process.on('message', receive);
    process.once('disconnect', disconnected);
    process.send({ type: awaitingLaunch }, (err) => {
      if (err) disconnected();
    });
  });
  if (expectedRoot !== undefined && message.root !== expectedRoot)
    fail('HOST_LAUNCH_MISMATCH', 'The parent authorized a different data space.');
  const space = inspectSpace(message.root, true);
  const epoch = message.hostEpoch;
  if (!Number.isSafeInteger(epoch) || epoch < 1) fail('HOST_LAUNCH_MISMATCH', 'Invalid Host generation.');
  if (epoch > 1) predecessorExit(space, epoch - 1);
  const reserved = slot(space, epoch);
  const bound = validateBinding(reserved, readRecord(join(ticketDir(space, epoch), 'bound.json')));
  if (bound.launchId !== message.launchId || bound.childPid !== process.pid || bound.parentPid !== process.ppid) {
    fail('HOST_LAUNCH_MISMATCH', 'The trusted reservation does not identify this parent and child.');
  }
  return { space, bound };
}

function assertLedger(space) {
  const identity = fileIdentity(statPrivate(join(space.root, names.launches), 'directory'));
  if (!sameIdentity(identity, space.files.launches))
    fail('HOST_LAUNCH_MISMATCH', 'The trusted launch ledger was replaced.');
}

export function persistRegistration(space, bound) {
  assertLedger(space);
  writeRecordOnce(join(ticketDir(space, bound.hostEpoch), 'registered.json'), bound);
}

export function wasRegistered(space, epoch) {
  try {
    const slotRecord = slot(space, epoch);
    validateBinding(slotRecord, readRecord(join(ticketDir(space, epoch), 'registered.json')));
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

export function confirmRegistration(bound) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      process.off('message', onMessage);
      process.off('disconnect', lost);
    };
    const lost = () => {
      cleanup();
      reject(new Error('No independent durable confirmation of this Host registration.'));
    };
    const onMessage = (m) => {
      if (m?.type !== storageAdmitted || m.launchId !== bound.launchId || m.hostEpoch !== bound.hostEpoch) return;
      cleanup();
      resolve();
    };
    const timer = setTimeout(lost, 15000);
    process.on('message', onMessage);
    process.once('disconnect', lost);
    process.send({ type: storageRegistered, launchId: bound.launchId, hostEpoch: bound.hostEpoch }, (err) => {
      if (err) lost();
    });
  });
}
