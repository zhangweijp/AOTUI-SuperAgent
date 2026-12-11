import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { buildPackagedLauncherPaths, startPackagedBackendLauncher } from '../src/main/packaged-launcher';

it('waits for the real launcher exit even when app shutdown is requested twice', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aotui-launcher-exit-'));
  const userDataPath = join(root, 'user');
  const paths = buildPackagedLauncherPaths(root, userDataPath);
  try {
    await mkdir(dirname(paths.nodeBin), { recursive: true });
    await mkdir(dirname(paths.launcherEntry), { recursive: true });
    await symlink(process.execPath, paths.nodeBin);
    await writeFile(paths.launcherEntry, [
      "import {writeFileSync} from 'node:fs';",
      "const descriptor=process.argv.at(-1);",
      "writeFileSync(descriptor,JSON.stringify({apiUrl:'http://127.0.0.1:1/api/v1',token:'local-fixture'}),{mode:0o600});",
      "let signals=0;",
      "process.on('SIGTERM',()=>{ if(++signals===1)setTimeout(()=>{writeFileSync(descriptor+'.drained',String(signals));process.exit(0);},6200); });",
      "setInterval(()=>{},1000);process.stdout.write('ready\\n');",
    ].join('\n'));
    const handle = await startPackagedBackendLauncher({ resourcesPath: root, userDataPath });
    const first = handle.stop();
    expect(handle.stop()).toBe(first);
    await first;
    expect(await readFile(paths.descriptorPath + '.drained', 'utf8')).toBe('1');
  } finally {
    await rm(root, { recursive:true, force:true });
  }
}, 15000);
