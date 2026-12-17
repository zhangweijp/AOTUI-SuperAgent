import { nativeTheme, type BrowserWindow } from 'electron';
import liquidGlass from 'electron-liquid-glass';
import type { GlassCapability, ResolvedTheme, SystemAppearanceState } from '../shared/bridge';

const mountedNativeGlassWindows = new WeakSet<BrowserWindow>();

/**
 * 读取 Electron 45+ 公开的 nativeTheme.prefersReducedTransparency 无障碍状态，
 * 在 macOS 开启/关闭“降低透明度”时配合 nativeTheme.on('updated') 实时更新。
 */
export function getSystemReducedTransparency(
  theme: Pick<typeof nativeTheme, 'prefersReducedTransparency'> = nativeTheme,
): boolean {
  try {
    return Boolean(theme.prefersReducedTransparency);
  } catch {
    return false;
  }
}

export function getCurrentAppearanceState(
  theme: Pick<typeof nativeTheme, 'shouldUseDarkColors' | 'prefersReducedTransparency'> = nativeTheme,
): SystemAppearanceState {
  const resolvedTheme: ResolvedTheme = theme.shouldUseDarkColors ? 'dark' : 'light';
  return {
    resolvedTheme,
    reducedTransparency: getSystemReducedTransparency(theme),
  };
}

/**
 * 在 BrowserWindow did-finish-load 之后安全挂载 macOS 26 原生 NSGlassEffectView：
 * - 严格只调用 electron-liquid-glass 公开稳定的 addView 接口，绝不触碰任何私有实验方法；
 * - 每个 BrowserWindow 仅挂载一次原生 NSGlassEffectView，防止运行时切换明暗主题时重复叠层引发合成伪影；
 * - 绝不与 Electron 内置 vibrancy 同时开启，避免毛玻璃冲突与发糊；
 * - 若运行在 macOS 26 以下版本则平滑降级为原生 under-window vibrancy；非 macOS 降级为纯 Web 材质。
 */
export function applyWindowLiquidGlass(win: BrowserWindow): GlassCapability {
  if (process.platform !== 'darwin') {
    return 'web-refraction-only';
  }

  if (mountedNativeGlassWindows.has(win)) {
    return 'native-liquid-glass';
  }

  const reducedTransparency = getSystemReducedTransparency();

  try {
    if (liquidGlass.isGlassSupported()) {
      const handle = win.getNativeWindowHandle();
      const glassId = liquidGlass.addView(handle, {
        cornerRadius: 22,
        opaque: reducedTransparency,
      });
      if (typeof glassId === 'number' && glassId >= 0) {
        mountedNativeGlassWindows.add(win);
        return 'native-liquid-glass';
      }
    }
  } catch (error) {
    console.warn('[human-console] Native NSGlassEffectView unavailable, falling back:', error);
  }

  if (reducedTransparency) {
    try {
      win.setVibrancy(null);
    } catch {
      // ignore
    }
    return 'web-refraction-only';
  }

  try {
    win.setVibrancy('under-window');
    return 'vibrancy-fallback';
  } catch {
    return 'web-refraction-only';
  }
}
