import assert from 'node:assert/strict';
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startHostProcess } from '../../src/launcher/index.mjs';
import { bounded } from './office-scripted-actors.mjs';

export async function launch(root, descriptor, packagedApp) {
  const backend=packagedApp && join(await realpath(packagedApp),'Contents','Resources','backend');
  const owner = startHostProcess({ root,
    ...(backend ? {entry:join(backend,'super-agent-host','src','daemon.mjs'),execPath:join(backend,'node','bin','node')}
      : {entry:fileURLToPath(new URL('../../src/daemon.mjs',import.meta.url))}),
    args:['--data-dir',root,'--descriptor',descriptor],stdio:['ignore','ignore','inherit','ipc'] });
  try {
    await bounded(new Promise((ok,no) => {
      owner.child.on('message',message => { if (message.type === 'aotui.ready') ok(); });
      owner.exited.then(() => no(Error('Host exited before ready')),no);
    }), 'product Host ready');
    const { apiUrl,token } = JSON.parse(await readFile(descriptor));
    return { owner, async api(path, body, expectedStatus) {
      const response = await fetch(apiUrl + '/' + path,{method:body ? 'POST' : 'GET',
        headers:{'x-aotui-local-token':token,'content-type':'application/json'},...(body && {body:JSON.stringify(body)})});
      const data = await response.json();
      if (expectedStatus === undefined) assert.ok(response.ok,path+' '+JSON.stringify(data));
      else assert.equal(response.status,expectedStatus,path+' '+JSON.stringify(data));
      return data;
    } };
  } catch (error) { await closeHost(owner); throw error; }
}

export async function closeHost(owner) {
  if (owner.child.connected) owner.child.send({type:'aotui.shutdown'});
  try { assert.equal((await bounded(owner.exited,'actual Host exit',15000)).code,0); }
  catch (error) { if (owner.child.exitCode === null) owner.child.kill('SIGKILL'); await owner.exited; throw error; }
}

export async function until(read,predicate,description,ms=12000) {
  const stop = Date.now()+ms;
  let value;
  do {
    value = await read();
    if (predicate(value)) return value;
    await delay(70);
  } while (Date.now()<stop);
  assert.fail(description+' '+JSON.stringify(value));
}
