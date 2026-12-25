import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { assertCompatibleDatabaseFile } from '@aotui/office-app/service';
import { startHostProcess } from './launcher/index.mjs';
import { assertCompatibleHostSpace, provisionHostSpace } from './storage/index.mjs';

function localPath(input) {
  if (!input || !isAbsolute(input) || resolve(input) !== input || input.includes('\0')) throw new Error('Use canonical absolute paths for the local data space and descriptor.');
  return input;
}

export async function launchDesktop(args = process.argv.slice(2)) {
  if (process.versions.node.split('.')[0] !== '24') throw new Error('This desktop requires the bundled Node 24 runtime.');
  const { values } = parseArgs({ args, options: { 'desktop-proxy': {type:'boolean'}, 'data-dir': { type: 'string' }, descriptor: { type: 'string' }, 'free-model-test': { type: 'boolean' }, 'office-collaboration': { type: 'boolean' }, 'office-calendar': { type: 'boolean' }, 'no-office-calendar': { type: 'boolean' }, 'office-knowledge': { type: 'boolean' }, 'office-channels': { type: 'string' } } });
  if (values['desktop-proxy'] && !process.connected) throw new Error('Desktop proxy resolution requires an IPC parent.');
  const inputRoot = localPath(values['data-dir']);
  const descriptor = localPath(values.descriptor);
  const parent = dirname(inputRoot);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  // macOS userData is already owned by Electron. The Host's private root has its own stricter identity checks.
  const root = resolve(realpathSync(parent), inputRoot.slice(parent.length + 1));
  if (realpathSync(dirname(descriptor)) !== realpathSync(parent) || descriptor === inputRoot) throw new Error('Place the session descriptor beside the local data space.');
  const existingRoot = lstatSync(root, { throwIfNoEntry: false });
  if (existingRoot) {
    const space = assertCompatibleHostSpace(root);
    assertCompatibleDatabaseFile(join(root, 'office.sqlite'), { expectedSpaceId: space.spaceId });
  } else {
    provisionHostSpace(root);
  }
  const childArgs = ['--data-dir', root, '--descriptor', descriptor];
  if (values['desktop-proxy']) childArgs.push('--desktop-proxy');
  if (values['free-model-test']) childArgs.push('--free-model-test');
  if (values['office-collaboration']) childArgs.push('--office-collaboration');
  if (values['office-calendar']) childArgs.push('--office-calendar');
  if (values['no-office-calendar']) childArgs.push('--no-office-calendar');
  if (values['office-knowledge']) childArgs.push('--office-knowledge');
  if (values['office-channels'] !== undefined) childArgs.push('--office-channels',localPath(values['office-channels']));
  const childEnv = Object.fromEntries(['PATH','HOME','TMPDIR','LANG','LC_ALL','TZ'].flatMap(k => typeof process.env[k] === 'string' ? [[k, process.env[k]]] : []));
  const worker = startHostProcess({ root, entry: fileURLToPath(new URL('./daemon.mjs', import.meta.url)), args: childArgs, env: childEnv });
  const stop = () => { if (worker.child.connected) worker.child.send({ type: 'aotui.shutdown' }, () => {}); };
  for (const event of ['SIGTERM','SIGINT','disconnect']) process.once(event, stop);
  const forwardProxyResult = message => {
    if (message?.type === 'aotui.proxy.result' && worker.child.connected)
      worker.child.send({type:message.type, id:message.id, rules:message.rules}, () => {});
  };
  if (values['desktop-proxy']) process.on('message', forwardProxyResult);
  worker.child.on('message', message => {
    if (values['desktop-proxy'] && message?.type === 'aotui.proxy.resolve' && process.connected)
      process.send({type:message.type, id:message.id, origin:message.origin}, () => {});
    if (message?.type === 'aotui.ready' && message.launchId === worker.launchId) {
      process.stdout.write('ready\n');
      if (process.connected) process.send({ type: 'ready' });
    }
  });
  try { return await worker.exited; }
  finally {
    process.off('message', forwardProxyResult);
    for (const event of ['SIGTERM','SIGINT','disconnect']) process.removeListener(event, stop);
    if (values['desktop-proxy'] && process.connected) process.disconnect();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { const exit = await launchDesktop(); process.exitCode = exit.code ?? 1; }
  catch (err) { process.stderr.write('Local Host start failed (' + (err.code || err.name) + ').\n'); process.exitCode = 1; }
}
