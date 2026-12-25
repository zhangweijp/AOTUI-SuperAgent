import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ConsoleRuntimeConfig, ResolvedTheme, SupportedLocale } from '../../shared/bridge';
import { resolveLocalePreference } from '../../shared/i18n/locales';
import { applyAppLocale, detectBrowserLocale, getActiveLocale } from '../i18n';
import type {
  HumanApiClient,
  SseConnectionState,
  TenantInvalidationResource,
} from '../contracts/api';
import { FixtureHumanApiClient } from '../services/fixture-client';
import { LocalHumanApiClient } from '../services/local-api-client';
import { useUiStore } from '../stores/ui-preferences';

interface AppRuntimeContextValue {
  config: ConsoleRuntimeConfig;
  client: HumanApiClient | null;
  fixtureClient: FixtureHumanApiClient | null;
  resolvedTheme: ResolvedTheme;
  resolvedLocale: SupportedLocale;
  reducedTransparency: boolean;
  sseState: SseConnectionState;
  lastEventAsOf: string | null;
  /** 返回当前租户绑定请求的 AbortSignal，switchTenant 时立即中止 */
  getTenantSignal: () => AbortSignal;
  /** 执行 5 步原子租户切换：中止旧请求与 SSE → 清空旧抽屉和选中态 → 切换命名空间 */
  performSwitchTenant: (nextTenantId: string | null) => void;
  forceRefreshActiveTenant: () => void;
}

const AppRuntimeContext = createContext<AppRuntimeContextValue | null>(null);

const FALLBACK_BROWSER_CONFIG: ConsoleRuntimeConfig = {
  apiUrl: null,
  fixtureMode: true,
  platform: 'darwin',
  glassCapability: 'web-refraction-only',
  resolvedTheme: 'light',
  reducedTransparency: false,
  descriptorError: null,
};

export function tenantQueryKey(tenantId: string, resource: TenantInvalidationResource, ...rest: unknown[]) {
  return ['tenant', tenantId, resource, ...rest] as const;
}

export const AppRuntimeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const activeTenantId = useUiStore((s) => s.activeTenantId);
  const themePreference = useUiStore((s) => s.themePreference);
  const localePreference = useUiStore((s) => s.localePreference);
  const setLocalePreference = useUiStore((s) => s.setLocalePreference);
  const storeSwitchTenant = useUiStore((s) => s.switchTenant);

  const [config, setConfig] = useState<ConsoleRuntimeConfig | null>(null);
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>('light');
  const [resolvedLocale, setResolvedLocale] = useState<SupportedLocale>(getActiveLocale);
  const [reducedTransparency, setReducedTransparency] = useState(false);
  const [sseState, setSseState] = useState<SseConnectionState>('offline');
  const [lastEventAsOf, setLastEventAsOf] = useState<string | null>(null);

  const fixtureInstanceRef = useRef<FixtureHumanApiClient | null>(null);
  const tenantAbortRef = useRef<AbortController>(new AbortController());

  // 1) 初始化 Electron 运行时配置（绝不含 token）
  useEffect(() => {
    let active = true;
    const bridge = window.humanConsoleBridge;

    if (!bridge) {
      const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
      const prefersReducedTransp =
        window.matchMedia?.('(prefers-reduced-transparency: reduce)').matches ?? false;
      const initialLocale = resolveLocalePreference(
        useUiStore.getState().localePreference,
        detectBrowserLocale(),
      );
      void applyAppLocale(initialLocale).then((applied) => {
        if (!active) return;
        setResolvedLocale(applied);
        setConfig({
          ...FALLBACK_BROWSER_CONFIG,
          resolvedTheme: prefersDark ? 'dark' : 'light',
          reducedTransparency: prefersReducedTransp,
          resolvedLocale: applied,
        });
      });
      setResolvedTheme(prefersDark ? 'dark' : 'light');
      setReducedTransparency(prefersReducedTransp);
      return () => {
        active = false;
      };
    }

    void bridge.getRuntimeConfig().then(async (runtimeCfg) => {
      if (!active) return;
      const storedPref = useUiStore.getState().localePreference;
      const hasLocalChoice =
        typeof localStorage !== 'undefined' && localStorage.getItem('human-console:v1:locale') !== null;
      const effectivePref =
        !hasLocalChoice && runtimeCfg.localePreference ? runtimeCfg.localePreference : storedPref;
      if (!hasLocalChoice && runtimeCfg.localePreference && runtimeCfg.localePreference !== storedPref) {
        setLocalePreference(runtimeCfg.localePreference);
      }
      const targetLocale = resolveLocalePreference(
        effectivePref,
        runtimeCfg.systemLocale ? [runtimeCfg.systemLocale] : detectBrowserLocale(),
      );
      const applied = await applyAppLocale(targetLocale);
      if (!active) return;
      setResolvedLocale(applied);
      setConfig({ ...runtimeCfg, resolvedLocale: applied });
      setResolvedTheme(runtimeCfg.resolvedTheme);
      setReducedTransparency(runtimeCfg.reducedTransparency);
    });

    const unsub = bridge.onSystemAppearanceChange((state) => {
      if (!active) return;
      setResolvedTheme(state.resolvedTheme);
      setReducedTransparency(state.reducedTransparency);
    });

    return () => {
      active = false;
      unsub();
    };
  }, []);

  // 2) 同步日/夜主题与降低透明度到根文档属性与 Electron nativeTheme
  useEffect(() => {
    const bridge = window.humanConsoleBridge;
    if (bridge) {
      void bridge.setThemePreference(themePreference).then((resolved) => {
        setResolvedTheme(resolved);
      });
    } else {
      const sysDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
      setResolvedTheme(themePreference === 'system' ? (sysDark ? 'dark' : 'light') : themePreference);
    }
  }, [themePreference]);

  // 2b) 同步语言偏好到 i18n 运行时、DOM lang/dir、Electron Main 与服务端目录缓存
  useEffect(() => {
    if (!config) return;
    let active = true;
    const bridge = window.humanConsoleBridge;
    const sync = async () => {
      const target = bridge?.setLocalePreference
        ? await bridge.setLocalePreference(localePreference)
        : resolveLocalePreference(
            localePreference,
            config.systemLocale ? [config.systemLocale] : detectBrowserLocale(),
          );
      const applied = await applyAppLocale(target);
      if (!active) return;
      setResolvedLocale((prev) => {
        if (prev !== applied) {
          void queryClient.invalidateQueries({ queryKey: ['system', 'bootstrap-status'] });
        }
        return applied;
      });
    };
    void sync();
    return () => {
      active = false;
    };
  }, [localePreference, config, queryClient]);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', resolvedTheme);
    root.classList.toggle('dark', resolvedTheme === 'dark');
    root.setAttribute('data-reduced-transparency', reducedTransparency ? 'true' : 'false');
    if (config) {
      root.setAttribute('data-glass-capability', config.glassCapability);
    }
  }, [resolvedTheme, reducedTransparency, config]);

  // 3) 构造唯一 HumanApiClient（仅在显式 fixtureMode 时提供 FixtureHumanApiClient）
  const { client, fixtureClient } = useMemo(() => {
    if (!config) return { client: null, fixtureClient: null };
    if (config.apiUrl) {
      return { client: new LocalHumanApiClient(config.apiUrl), fixtureClient: null };
    }
    if (config.fixtureMode) {
      if (!fixtureInstanceRef.current) {
        const emptyStart =
          typeof window !== 'undefined' &&
          new URLSearchParams(window.location.hash.replace(/^#/, '')).get('empty') === '1';
        fixtureInstanceRef.current = new FixtureHumanApiClient({ emptyStart });
      }
      return { client: fixtureInstanceRef.current, fixtureClient: fixtureInstanceRef.current };
    }
    return { client: null, fixtureClient: null };
  }, [config]);

  const getTenantSignal = useCallback(() => tenantAbortRef.current.signal, []);

  // 4) 原子切换租户：步骤 1 中止旧租户全部请求与 SSE → 步骤 2-4 清空 UI 瞬态与递增代际 → 步骤 5 重新挂载
  const performSwitchTenant = useCallback(
    (nextTenantId: string | null) => {
      const current = useUiStore.getState().activeTenantId;
      if (current === nextTenantId) return;

      tenantAbortRef.current.abort('tenant_switched');
      if (current) {
        void queryClient.cancelQueries({ queryKey: ['tenant', current] });
      }
      tenantAbortRef.current = new AbortController();
      storeSwitchTenant(nextTenantId);
      setSseState(nextTenantId && client ? 'connecting' : 'offline');
    },
    [client, queryClient, storeSwitchTenant],
  );

  const forceRefreshActiveTenant = useCallback(() => {
    const tid = useUiStore.getState().activeTenantId;
    if (!tid) return;
    void queryClient.invalidateQueries({ queryKey: ['tenant', tid] });
    void queryClient.invalidateQueries({ queryKey: ['system', 'bootstrap-status'] });
  }, [queryClient]);

  // 5) 当前租户 SSE 实时失效流订阅（X10：首连/重连/换代/跳号全量重查）
  useEffect(() => {
    if (!client || !activeTenantId) {
      setSseState('offline');
      return;
    }

    const signal = tenantAbortRef.current.signal;
    const sub = client.subscribeTenantEvents(
      activeTenantId,
      {
        onConnectionStateChange: (state) => {
          if (useUiStore.getState().activeTenantId === activeTenantId) {
            setSseState(state);
          }
        },
        onInvalidation: (event) => {
          if (event.tenantId !== useUiStore.getState().activeTenantId) return;
          setLastEventAsOf(event.asOf);
          for (const res of event.resources) {
            void queryClient.invalidateQueries({
              queryKey: ['tenant', activeTenantId, res],
            });
          }
        },
        onFullRefreshRequired: () => {
          if (useUiStore.getState().activeTenantId !== activeTenantId) return;
          void queryClient.invalidateQueries({ queryKey: ['tenant', activeTenantId] });
        },
      },
      { signal },
    );

    return () => {
      sub.close();
    };
  }, [client, activeTenantId, queryClient]);

  if (!config) {
    return null;
  }

  return (
    <AppRuntimeContext.Provider
      value={{
        config,
        client,
        fixtureClient,
        resolvedTheme,
        resolvedLocale,
        reducedTransparency,
        sseState,
        lastEventAsOf,
        getTenantSignal,
        performSwitchTenant,
        forceRefreshActiveTenant,
      }}
    >
      {children}
    </AppRuntimeContext.Provider>
  );
};

export function useAppRuntime(): AppRuntimeContextValue {
  const ctx = useContext(AppRuntimeContext);
  if (!ctx) {
    throw new Error('useAppRuntime must be used inside AppRuntimeProvider');
  }
  return ctx;
}
