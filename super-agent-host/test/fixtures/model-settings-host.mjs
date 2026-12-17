// Run the normal Host ownership and HTTP boundaries with only the capability probe doubled.
// No scheduler or provider inference is started by this fixture.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createCompanies } from '../../src/human-api/companies.mjs';
import { listenHumanApi } from '../../src/human-api/http.mjs';
import { startHostProcess } from '../../src/launcher/index.mjs';
import { modelKeyFiles } from '../../src/model/profiles.mjs';
import { openHostFromParent, provisionHostSpace } from '../../src/storage/index.mjs';

const entry = fileURLToPath(import.meta.url);

if (process.argv[1] === entry) {
  const [, , root, ...ids] = process.argv;
  const store = await openHostFromParent(root);
  const driver = ids.length ? { supportsManagedNativeProvider: id => ids.includes(id) } : {};
  const api = createCompanies({ store, vault: modelKeyFiles(root), driver });
  const server = await listenHumanApi({ api, events: { close() {} } });
  process.once('disconnect', async () => {
    await server.close();
    store.close();
  });
  process.send({ type: 'settings.ready', apiUrl: server.apiUrl, token: server.token });
}

export async function startSettingsHost(root, ids) {
  if (!existsSync(root)) provisionHostSpace(root);
  const { child, exited } = startHostProcess({ root, entry, args: [root, ...ids], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let logs = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { logs += data; });
  const ready = Promise.withResolvers();
  child.on('message', message => { if (message.type === 'settings.ready') ready.resolve(message); });
  const timer = setTimeout(() => ready.reject(Error('Settings Host startup timed out')), 10000);
  try {
    const endpoint = await Promise.race([ready.promise, exited.then(() => { throw Error('Settings Host exited: ' + logs); })]);
    return { ...endpoint, async close() {
      if (child.connected) child.disconnect();
      const { code } = await exited;
      if (code !== 0) throw Error('Settings Host failed: ' + logs);
      return logs;
    } };
  } catch (error) {
    child.kill();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
