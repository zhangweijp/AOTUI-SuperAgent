import { randomUUID } from 'node:crypto';
import { constants, fstatSync, openSync, closeSync, readSync, writeFileSync, fsyncSync, renameSync, unlinkSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { assertCompatibleDatabaseFile, openOfficeService } from '@aotui/office-app/service';
import { assertCompatibleHostSpace, openHostFromParent } from './storage/index.mjs';
import { modelKeyFiles } from './model/profiles.mjs';
import { TenantEvents } from './human-api/tenant-events.mjs';
import { createHumanService } from './human-api/service.mjs';
import { listenHumanApi } from './human-api/http.mjs';
import { createScheduler } from './agent/scheduler.mjs';
import { createRuntimeSettings } from './agent/runtime-settings.mjs';
import { createStaffingApp } from './agent/staffing-app.mjs';
import { createAttachments } from './attachments/service.mjs';
import { createChannels } from './im/channels.mjs';
import { createWeb } from './web/service.mjs';
import { createHostSkills } from './agent/skills.mjs';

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

function loadPrivateChannels(path) {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=fstatSync(fd);
    if(!stat.isFile() || stat.uid!==process.getuid() || (stat.mode&0o077) || stat.size>256*1024)
      throw Object.assign(Error('Use an Owner-controlled private channel configuration.'),{code:'INVALID_CHANNEL_CONFIG'});
    const bytes=Buffer.alloc(256*1024+1);
    const size=readSync(fd,bytes,0,bytes.length,0);
    if(size!==stat.size) throw Object.assign(Error('The private channel configuration changed while being read.'),{code:'INVALID_CHANNEL_CONFIG'});
    const entries=JSON.parse(bytes.subarray(0,size).toString('utf8'));
    if(!Array.isArray(entries) || entries.length>40)
      throw Object.assign(Error('Use an array of private channel seeds.'),{code:'INVALID_CHANNEL_CONFIG'});
    return entries;
  } finally {closeSync(fd);}
}

async function run() {
  const { values } = parseArgs({ options: { 'desktop-proxy': { type: 'boolean' }, 'data-dir': { type: 'string' }, descriptor: { type: 'string' }, 'free-model-test': { type: 'boolean' }, 'office-collaboration': { type: 'boolean' }, 'office-calendar': { type: 'boolean' }, 'no-office-calendar': { type: 'boolean' }, 'office-knowledge': { type: 'boolean' }, 'office-channels': { type: 'string' } } });
  const root = values['data-dir'];
  let store, skills, office, im, scheduler, endpoint, removeDescriptor, stopProxy, unsubActivity;
  let stop;
  const requested = new Promise(resolve => { stop = resolve; });
  process.on('message', message => { if (message?.type === 'aotui.shutdown') stop(); });
  process.once('disconnect', stop);
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  try {
    const space = assertCompatibleHostSpace(root);
    assertCompatibleDatabaseFile(join(root, 'office.sqlite'), { expectedSpaceId: space.spaceId });
    store = await openHostFromParent(root, { requireCurrentSchema: true });
    if (values['desktop-proxy']) {
      const { installDesktopProxy } = await import('./model/desktop-proxy.mjs');
      stopProxy = installDesktopProxy(process);
    }
    const vault = modelKeyFiles(root);
    skills = createHostSkills(root, store);
    const web = createWeb({root,store,vault,resolveProxy:stopProxy?.resolve});
    const collaboration = values['office-collaboration'] === true;
    const channelSeeds = values['office-channels'] === undefined ? undefined : loadPrivateChannels(values['office-channels']);
    const isolatedPreview = !collaboration && (values['office-knowledge'] === true || channelSeeds !== undefined) && values['office-calendar'] !== true;
    const calendarEnabled = values['no-office-calendar'] === true
      ? false
      : (collaboration || values['office-calendar'] === true || !isolatedPreview);
    office = await openOfficeService({
      onConversationCommit: tenant => im?.kick(tenant),
      dbPath: join(root, 'office.sqlite'), spaceId: store.spaceId, hostEpoch: store.hostEpoch, launchId: store.launchId,
      ...(calendarEnabled ? { calendarEnabled: true } : {}),
      ...(collaboration || values['office-knowledge'] ? { knowledgeEnabled: true } : {}),
      ...(collaboration || channelSeeds !== undefined ? { channelsEnabled: true } : {}),
      ...(channelSeeds !== undefined && { channelSeeds }),
      requestableAppIds: ['memory'],
      onPrivilegeNarrowingStart: () => scheduler?.wake(),
      onPrivilegeNarrowingSettled: event => scheduler?.onPrivilegeNarrowingSettled(event),
      onEntitlementChanged: event => scheduler?.onEntitlementChanged(event),
    });
    const attachments = createAttachments({root,store,office});
    const events = new TenantEvents();
    unsubActivity = store.onActivity(({ tenantId }) => events.scheduleInvalidate(tenantId, ['agent_activities'], 200));
    const { supportsInProcessApps } = await import('@aotui/runtime');
    const staffing = supportsInProcessApps === true ? createStaffingApp({ store, office, events, vault }) : undefined;
    await staffing?.protectUnfinishedRegistrations();
    const runtimeSettings = createRuntimeSettings({ root, store, events });
    const initialRuntime = runtimeSettings.initialValues();
    scheduler = createScheduler({ store, office, events, vault, root, skills, web, attachments, staffing, freeModelsOnly: values['free-model-test'] === true,
      maxConcurrentRuns: initialRuntime.maxConcurrentRuns, maxWorkers: initialRuntime.maxWorkers, idleTimeoutMs: initialRuntime.idleTimeoutMs });
    const api = createHumanService({ store, office, events, vault, scheduler, web, attachments, staffing,
      runtimeSettings: createRuntimeSettings({ root, scheduler, store, events }),
      initIm(submit) {
        try {
          im = createChannels({root,vault,office,attachments,submit,resolveProxy:stopProxy?.resolve,
            refresh:tenant=>events.scheduleInvalidate(tenant,['chief_messages'])});
          return im;
        } catch { return undefined; } // Optional channel storage must not block the desktop.
      }
    });
    await api.recoverDepartments();
    await staffing?.resumeCreations();
    await scheduler.start();
    try { im?.start(); } catch { im?.close(); im = undefined; }
    endpoint = await listenHumanApi({ api, events });
    removeDescriptor = publishDescriptor(values.descriptor, endpoint);
    if (process.connected) process.send({ type: 'aotui.ready', launchId: store.launchId });
    await requested;
  } finally {
    unsubActivity?.();
    unsubActivity = undefined;
    removeDescriptor?.();
    // Let each owner settle its real receipts while the original databases are still held.
    im?.cancelRegistration();
    try { await endpoint?.close(); }
    finally {
      try {
        try { im?.close(); } finally { await scheduler?.close(); }
      }
      finally {
        stopProxy?.();
        try { await office?.close(); } finally { try { skills?.close(); } finally { store?.close(); } }
      }
    }
    if (process.connected) process.disconnect();
  }
}

try { await run(); }
catch (error) {
  process.stderr.write('Host unavailable (' + (/^[A-Z][A-Z0-9_]+$/.test(error?.code) ? error.code : 'HOST_START_OR_DRAIN_FAILED') + ').\n');
  if (process.connected) process.disconnect();
  process.exitCode = 1;
}
