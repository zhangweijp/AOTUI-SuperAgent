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
