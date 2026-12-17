import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { buildPackagedLauncherPaths, prepareOfficePreviewUserData, selectPackagedUserData, startPackagedBackendLauncher } from '../src/main/packaged-launcher';

it('only a recognized legacy pair selects a new private profile and later launches keep it', async () => {
  const root = await mkdtemp(join(realpathSync.native(tmpdir()), 'aotui-profile-choice-'));
  const user = join(root,'user');
  const separate = join(user,'desktop-v21');
  const paths = buildPackagedLauncherPaths(root,user);
  const probe = join(dirname(paths.launcherEntry),'desktop-profile.mjs');
  try {
    expect(selectPackagedUserData(root,user)).toBe(user);
    await mkdir(paths.dataDir,{recursive:true});
    await mkdir(dirname(paths.nodeBin),{recursive:true});
    await mkdir(dirname(paths.launcherEntry),{recursive:true});
    await symlink(process.execPath,paths.nodeBin);
    for (const code of ['','process.exit(1)',"console.log('unrecognized')","console.log('legacy-desktop'); process.exit(1)"]) {
      await writeFile(probe,code);
      expect(selectPackagedUserData(root,user)).toBe(user);
    }
    await writeFile(probe,"console.log('legacy-desktop')");
    expect(selectPackagedUserData(root,user)).toBe(separate);
    await mkdir(join(separate,'space'),{mode:0o700});
    await writeFile(probe,'process.exit(1)');
    expect(selectPackagedUserData(root,user)).toBe(separate);
    const other = join(root,'other');
    await mkdir(other);
    await symlink(separate,join(other,'desktop-v21'));
    expect(() => selectPackagedUserData(root,other)).toThrow('目录权限');
  } finally {
    await rm(root,{recursive:true,force:true});
  }
});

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
      "const descriptor=process.argv[process.argv.indexOf('--descriptor')+1];",
      "writeFileSync(descriptor+'.args', JSON.stringify(process.argv.slice(2)));",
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
    expect(JSON.parse(await readFile(paths.descriptorPath + '.args', 'utf8'))).toEqual([
      '--data-dir', paths.dataDir, '--descriptor', paths.descriptorPath, '--office-collaboration',
    ]);
  } finally {
    await rm(root, { recursive:true, force:true });
  }
}, 15000);

it('spawns only the selected Office switches and never reads a stale preview descriptor on failed boot', async () => {
  const root = await mkdtemp(join(realpathSync.native(tmpdir()), 'aotui-launcher-preview-'));
  const normal = join(root, 'user');
  const normalPaths = buildPackagedLauncherPaths(root, normal);
  const manifest = join(root, 'rooms with spaces.json');
  try {
    await mkdir(dirname(normalPaths.nodeBin), { recursive: true });
    await mkdir(dirname(normalPaths.launcherEntry), { recursive: true });
    await symlink(process.execPath, normalPaths.nodeBin);
    await writeFile(manifest, '[]', { mode: 0o600 });
    const options = { calendar: true, knowledge: true, channelsPath: manifest } as const;
    const preview = prepareOfficePreviewUserData(normal, options);
    const paths = buildPackagedLauncherPaths(root, preview);
    const stale = JSON.stringify({ apiUrl: 'http://127.0.0.1:1/api/v1', token: 'stale-synthetic' });
    await writeFile(normalPaths.descriptorPath, stale);
    await writeFile(paths.descriptorPath, stale);
    await writeFile(paths.launcherEntry, [
      "import {writeFileSync} from 'node:fs';",
      "const args=process.argv.slice(2), output=args[3];",
      "writeFileSync(output+'.args',JSON.stringify(args));",
      'process.exitCode=1;',
    ].join('\n'));
    const failure = await startPackagedBackendLauncher({ resourcesPath: root, userDataPath: preview, officePreview: options });
    expect(failure.connection).toMatchObject({ apiUrl: null, token: null, fixtureMode: false });
    expect(failure.connection.descriptorError).toBeTruthy();
    expect(JSON.parse(await readFile(paths.descriptorPath + '.args', 'utf8'))).toEqual([
      '--data-dir', paths.dataDir, '--descriptor', paths.descriptorPath,
      '--office-calendar', '--office-knowledge', '--office-channels', manifest,
    ]);
    expect(await readFile(normalPaths.descriptorPath, 'utf8')).toBe(stale);
    await expect(readFile(normalPaths.descriptorPath + '.args')).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
