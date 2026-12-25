import { readFileSync } from 'node:fs';
import type { Session } from 'electron';
import { tMain } from '../shared/i18n/main-translator';

export interface ResolvedDaemonConnection {
  apiUrl: string | null;
  /** 仅驻留 Electron Main 内存，经 webRequest 注入回环请求头，严禁传递给 Preload/Renderer */
  token: string | null;
  fixtureMode: boolean;
  descriptorError: string | null;
}

/**
 * 强校验本地后端 API 地址：
 * 仅允许 http://127.0.0.1:<port>/api/v1（无用户名密码、无 query/hash、非公网/局域网地址）。
 */
export function validateLoopbackApiUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(tMain('bootstrap.emptyUrl'));
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(tMain('bootstrap.invalidUrlFormat', { url: trimmed }));
  }
  if (parsed.protocol !== 'http:') {
    throw new Error(tMain('bootstrap.invalidProtocol', { protocol: parsed.protocol }));
  }
  if (parsed.hostname !== '127.0.0.1') {
    throw new Error(tMain('bootstrap.invalidHostname', { hostname: parsed.hostname }));
  }
  if (!parsed.port) {
    throw new Error(tMain('bootstrap.missingPort'));
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(tMain('bootstrap.disallowedUrlParts'));
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  if (normalizedPath !== '/api/v1') {
    throw new Error(tMain('bootstrap.invalidBasePath', { path: normalizedPath || '/' }));
  }
  return `${parsed.origin}${normalizedPath}`;
}

/**
 * 按 Astra #8 对齐契约解析本地后端连接配置：
 * 1) AOTUI_HUMAN_API_DESCRIPTOR：读取当前用户私有 JSON { apiUrl, token }；
 * 2) AOTUI_HUMAN_API_URL：开发期直接指定回环 URL；
 * 3) AOTUI_FIXTURE_MODE=1：仅用于显式界面自检；
 * 4) 均未配置：fail-closed 返回未连接错误，绝不静默降级为演示数据。
 */
export function resolveDaemonConnection(
  env: Record<string, string | undefined>,
  readFile: (path: string) => string = (p) => readFileSync(p, 'utf8'),
): ResolvedDaemonConnection {
  const descriptorPath = env.AOTUI_HUMAN_API_DESCRIPTOR?.trim();
  if (descriptorPath) {
    try {
      const content = readFile(descriptorPath);
      const parsed = JSON.parse(content) as Record<string, unknown>;
      if (typeof parsed.apiUrl !== 'string' || typeof parsed.token !== 'string' || !parsed.token.trim()) {
        return {
          apiUrl: null,
          token: null,
          fixtureMode: false,
          descriptorError: tMain('bootstrap.descriptorMissingFields'),
        };
      }
      const apiUrl = validateLoopbackApiUrl(parsed.apiUrl);
      return {
        apiUrl,
        token: parsed.token.trim(),
        fixtureMode: false,
        descriptorError: null,
      };
    } catch (error) {
      return {
        apiUrl: null,
        token: null,
        fixtureMode: false,
        descriptorError: tMain('bootstrap.descriptorReadFailed', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      };
    }
  }

  const directUrl = env.AOTUI_HUMAN_API_URL?.trim();
  if (directUrl) {
    try {
      const apiUrl = validateLoopbackApiUrl(directUrl);
      return {
        apiUrl,
        token: null,
        fixtureMode: false,
        descriptorError: null,
      };
    } catch (error) {
      return {
        apiUrl: null,
        token: null,
        fixtureMode: false,
        descriptorError: error instanceof Error ? error.message : String(error),
      };
    }
  }

  if (env.AOTUI_FIXTURE_MODE === '1') {
    return {
      apiUrl: null,
      token: null,
      fixtureMode: true,
      descriptorError: null,
    };
  }

  return {
    apiUrl: null,
    token: null,
    fixtureMode: false,
    descriptorError: tMain('bootstrap.noConnectionConfig'),
  };
}

/**
 * 校验某次外发请求 URL 是否严格命中已校验的本地 API 根路径。
 */
export function isTargetApiRequest(requestUrl: string, validatedApiUrl: string): boolean {
  try {
    const req = new URL(requestUrl);
    const target = new URL(validatedApiUrl);
    if (req.origin !== target.origin) return false;
    return req.pathname === target.pathname || req.pathname.startsWith(`${target.pathname}/`);
  } catch {
    return false;
  }
}

/**
 * 仅由 Electron Main 为发往精确回环 apiUrl 的请求（含 fetch 与 EventSource SSE）附加 X-AOTUI-Local-Token，
 * Preload 与 Renderer 全程不接触 token。
 */
export function installLoopbackTokenInjector(
  targetSession: Session,
  validatedApiUrl: string,
  token: string,
): void {
  const filterUrls = [`${validatedApiUrl}/*`, validatedApiUrl];
  targetSession.webRequest.onBeforeSendHeaders({ urls: filterUrls }, (details, callback) => {
    if (isTargetApiRequest(details.url, validatedApiUrl)) {
      callback({
        requestHeaders: {
          ...details.requestHeaders,
          'X-AOTUI-Local-Token': token,
        },
      });
      return;
    }
    callback({ requestHeaders: details.requestHeaders });
  });
}

export function isSafeExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
