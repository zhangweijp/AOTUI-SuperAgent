import { randomUUID } from 'node:crypto';
import { openSync, closeSync, writeFileSync, fsyncSync, renameSync, unlinkSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { openOfficeService } from '@aotui/office-app/service';
import { openHostFromParent } from './storage/index.mjs';
import { modelKeyFiles } from './model/profiles.mjs';
import { TenantEvents } from './human-api/tenant-events.mjs';
import { createHumanService } from './human-api/service.mjs';
import { listenHumanApi } from './human-api/http.mjs';
import { createScheduler } from './agent/scheduler.mjs';

function publishDescriptor(path, connection) {
  const temp = join(dirname(path), '.aotui-endpoint-' + randomUUID());
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try { writeFileSync(fd, JSON.stringify({ apiUrl: connection.apiUrl, token: connection.token })); fsyncSync(fd); }
    finally { closeSync(fd); }
    renameSync(temp, path);
  } finally { if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp); }
  const saved = lstatSync(path, { bigint: true });
  return () => {
    const current = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (current?.ino === saved.ino && current.dev === saved.dev) unlinkSync(path);
  };
}

async function run() {
  const { values } = parseArgs({ options: { 'data-dir': { type: 'string' }, descriptor: { type: 'string' }, 'free-model-test': { type: 'boolean' }, 'office-calendar': { type: 'boolean' }, 'office-knowledge': { type: 'boolean' } } });
  const root = values['data-dir'];
  let store, office, scheduler, endpoint, removeDescriptor;
  let stop;
  const requested = new Promise(resolve => { stop = resolve; });
  process.on('message', message => { if (message?.type === 'aotui.shutdown') stop(); });
  process.once('disconnect', stop);
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  try {
    store = await openHostFromParent(root);
    const vault = modelKeyFiles(root);
    office = await openOfficeService({ dbPath: join(root, 'office.sqlite'), spaceId: store.spaceId, hostEpoch: store.hostEpoch, launchId: store.launchId,
      ...(values['office-calendar'] && { calendarEnabled: true }), ...(values['office-knowledge'] && { knowledgeEnabled: true }) });
    const events = new TenantEvents();
    scheduler = createScheduler({ store, office, events, vault, root, freeModelsOnly: values['free-model-test'] === true });
    const api = createHumanService({ store, office, events, vault, scheduler });
    await scheduler.start();
    endpoint = await listenHumanApi({ api, events });
    removeDescriptor = publishDescriptor(values.descriptor, endpoint);
    if (process.connected) process.send({ type: 'aotui.ready', launchId: store.launchId });
    await requested;
  } finally {
    removeDescriptor?.();
    // Let each owner settle its real receipts while the original databases are still held.
    try { await endpoint?.close(); }
    finally { try { await scheduler?.close(); } finally { try { await office?.close(); } finally { store?.close(); } } }
    if (process.connected) process.disconnect();
  }
}

try { await run(); }
catch (error) {
  process.stderr.write('Host unavailable (' + (/^[A-Z][A-Z0-9_]+$/.test(error?.code) ? error.code : 'HOST_START_OR_DRAIN_FAILED') + ').\n');
  if (process.connected) process.disconnect();
  process.exitCode = 1;
}
