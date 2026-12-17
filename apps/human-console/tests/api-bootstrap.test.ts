import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isSafeExternalUrl,
  isTargetApiRequest,
  resolveDaemonConnection,
  validateLoopbackApiUrl,
} from '../src/main/api-bootstrap';
import {
  buildPackagedLauncherPaths,
  isLauncherReadyLine,
  prepareOfficePreviewUserData,
  readOfficePreviewFlags,
} from '../src/main/packaged-launcher';

describe('api-bootstrap security & descriptor validation', () => {
  it('accepts valid 127.0.0.1 /api/v1 URLs and normalizes trailing slashes', () => {
    expect(validateLoopbackApiUrl('http://127.0.0.1:43120/api/v1/')).toBe(
      'http://127.0.0.1:43120/api/v1',
    );
  });

  it('rejects non-loopback hosts, https, embedded credentials, query strings, or wrong base paths', () => {
    expect(() => validateLoopbackApiUrl('http://192.168.1.5:43120/api/v1')).toThrow();
    expect(() => validateLoopbackApiUrl('http://example.com:43120/api/v1')).toThrow();
    expect(() => validateLoopbackApiUrl('https://127.0.0.1:43120/api/v1')).toThrow();
    expect(() => validateLoopbackApiUrl('http://user:pass@127.0.0.1:43120/api/v1')).toThrow();
    expect(() => validateLoopbackApiUrl('http://127.0.0.1:43120/api/v2')).toThrow();
    expect(() => validateLoopbackApiUrl('http://127.0.0.1:43120/api/v1?x=1')).toThrow();
  });

  it('resolves AOTUI_HUMAN_API_DESCRIPTOR { apiUrl, token } cleanly', () => {
    const conn = resolveDaemonConnection(
      { AOTUI_HUMAN_API_DESCRIPTOR: '/tmp/fake-descriptor.json' },
      () => JSON.stringify({ apiUrl: 'http://127.0.0.1:43121/api/v1', token: 'secret-tok-1' }),
    );
    expect(conn.apiUrl).toBe('http://127.0.0.1:43121/api/v1');
    expect(conn.token).toBe('secret-tok-1');
    expect(conn.fixtureMode).toBe(false);
    expect(conn.descriptorError).toBeNull();
  });

  it('fails closed when descriptor is malformed and never silently enters fixtureMode', () => {
    const conn = resolveDaemonConnection(
      { AOTUI_HUMAN_API_DESCRIPTOR: '/tmp/bad.json', AOTUI_FIXTURE_MODE: '1' },
      () => '{"apiUrl":"http://evil.com/api/v1","token":"t"}',
    );
    expect(conn.apiUrl).toBeNull();
    expect(conn.token).toBeNull();
    expect(conn.fixtureMode).toBe(false);
    expect(conn.descriptorError).toBeTruthy();
  });

  it('matches only exact loopback target API URLs for token header injection', () => {
    const base = 'http://127.0.0.1:43120/api/v1';
    expect(isTargetApiRequest('http://127.0.0.1:43120/api/v1/system/bootstrap-status', base)).toBe(
      true,
    );
    expect(isTargetApiRequest('http://127.0.0.1:43120/api/v1/tenants/t1/events', base)).toBe(true);
    expect(isTargetApiRequest('http://127.0.0.1:43120/api/v10/other', base)).toBe(false);
    expect(isTargetApiRequest('http://127.0.0.1:9999/api/v1/system/bootstrap-status', base)).toBe(
      false,
    );
  });

  it('only permits http/https external links and rejects file/javascript schemes', () => {
    expect(isSafeExternalUrl('https://openrouter.ai')).toBe(true);
    expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
  });

  it('recognizes exact single-line ready signal and builds absolute paths', () => {
    expect(isLauncherReadyLine('ready\n')).toBe(true);
    expect(isLauncherReadyLine('ready')).toBe(true);
    expect(isLauncherReadyLine('READY')).toBe(false);
    expect(isLauncherReadyLine('{"type":"ready"}')).toBe(false);
    expect(isLauncherReadyLine('booting...')).toBe(false);

    const paths = buildPackagedLauncherPaths('/App/Contents/Resources', '/Users/u/Library/Application Support/AOTUI');
    expect(paths.nodeBin).toContain('/backend/node/bin/node');
    expect(paths.launcherEntry).toContain('/backend/super-agent-host/src/desktop-launch.mjs');
    expect(paths.dataDir.endsWith('/space')).toBe(true);
    expect(paths.descriptorPath.endsWith('/human-api.json')).toBe(true);
  });
});

describe('packaged Office preview boundary', () => {
  it('only accepts the closed packaged-startup flags, never ambient or late overrides', () => {
    const manifest = join(realpathSync.native(tmpdir()), 'private channels=x.json');
    const calendar = '--aotui-office-calendar';
    const channels = `--aotui-office-channels=${manifest}`;
    expect(readOfficePreviewFlags(['--office-calendar', '--free-model-test'], { AOTUI_OFFICE_CALENDAR: '1' }, true)).toBeUndefined();
    expect(readOfficePreviewFlags([calendar, '--aotui-office-knowledge', channels], {}, true)).toEqual({
      calendar: true, knowledge: true, channelsPath: manifest,
    });
    for (const args of [
      [calendar, calendar], [channels, channels], ['--aotui-office-calendar=false'], ['--aotui-office-other'],
      ['--aotui-office-channels', manifest], ['--aotui-office-channels=relative.json'],
      [`--aotui-office-channels=${manifest}/../other.json`],
    ]) expect(() => readOfficePreviewFlags(args, {}, true)).toThrow();
    for (const key of ['AOTUI_HUMAN_API_DESCRIPTOR', 'AOTUI_HUMAN_API_URL', 'AOTUI_FIXTURE_MODE', 'ELECTRON_RENDERER_URL']) {
      expect(() => readOfficePreviewFlags([calendar], { [key]: '' }, true)).toThrow('随包后台');
    }
    expect(() => readOfficePreviewFlags([calendar], {}, false)).toThrow('随包后台');
  });

  it('checks manifest privacy before creating a profile and refuses aliases back into the normal store', () => {
    const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'aotui-preview-profile-'));
    const normal = join(root, 'normal');
    const preview = join(normal, 'office-preview');
    const manifest = join(root, 'rooms.json');
    try {
      writeFileSync(manifest, '[]', { mode: 0o644 });
      expect(() => prepareOfficePreviewUserData(normal, { channelsPath: manifest })).toThrow('仅本人');
      expect(existsSync(normal)).toBe(false);
      chmodSync(manifest, 0o600);
      const alias = join(root, 'alias.json');
      symlinkSync(manifest, alias);
      expect(() => prepareOfficePreviewUserData(normal, { channelsPath: alias })).toThrow('符号链接');
      expect(existsSync(normal)).toBe(false);

      mkdirSync(join(normal, 'space'), { recursive: true });
      symlinkSync(normal, preview);
      expect(() => prepareOfficePreviewUserData(normal, { channelsPath: manifest })).toThrow('独立目录');
      rmSync(preview);
      expect(prepareOfficePreviewUserData(normal, { channelsPath: manifest })).toBe(preview);
      expect(lstatSync(preview).mode & 0o777).toBe(0o700);
      expect(existsSync(join(preview, 'space'))).toBe(false);
      symlinkSync(join(normal, 'space'), join(preview, 'space'));
      expect(() => prepareOfficePreviewUserData(normal, {})).toThrow('后台数据目录');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
