import { describe, expect, it, vi } from 'vitest';

const addViewMock = vi.fn((..._args: unknown[]) => 1);
const isGlassSupportedMock = vi.fn(() => true);

vi.mock('electron', () => ({
  nativeTheme: {
    shouldUseDarkColors: false,
    prefersReducedTransparency: false,
  },
}));

vi.mock('electron-liquid-glass', () => ({
  default: {
    isGlassSupported: () => isGlassSupportedMock(),
    addView: (...args: unknown[]) => addViewMock(...args),
  },
}));

import {
  applyWindowLiquidGlass,
  getCurrentAppearanceState,
  getSystemReducedTransparency,
} from '../src/main/window-glass';

describe('window-glass accessibility & appearance state', () => {
  it('reads Electron 45+ nativeTheme.prefersReducedTransparency accurately', () => {
    expect(getSystemReducedTransparency({ prefersReducedTransparency: false })).toBe(false);
    expect(getSystemReducedTransparency({ prefersReducedTransparency: true })).toBe(true);
  });

  it('derives resolvedTheme and reducedTransparency together on appearance changes', () => {
    expect(
      getCurrentAppearanceState({
        shouldUseDarkColors: true,
        prefersReducedTransparency: true,
      }),
    ).toEqual({
      resolvedTheme: 'dark',
      reducedTransparency: true,
    });

    expect(
      getCurrentAppearanceState({
        shouldUseDarkColors: false,
        prefersReducedTransparency: false,
      }),
    ).toEqual({
      resolvedTheme: 'light',
      reducedTransparency: false,
    });
  });

  it('mounts native NSGlassEffectView at most once per BrowserWindow across runtime theme updates', () => {
    addViewMock.mockClear();
    const fakeWin = {
      getNativeWindowHandle: () => Buffer.from([1, 2, 3, 4]),
      setVibrancy: vi.fn(),
    } as unknown as Electron.BrowserWindow;

    const first = applyWindowLiquidGlass(fakeWin);
    const second = applyWindowLiquidGlass(fakeWin);
    if (process.platform === 'darwin') {
      expect(first).toBe('native-liquid-glass');
      expect(second).toBe('native-liquid-glass');
      expect(addViewMock).toHaveBeenCalledTimes(1);
    } else {
      expect(first).toBe('web-refraction-only');
      expect(second).toBe('web-refraction-only');
      expect(addViewMock).not.toHaveBeenCalled();
    }
  });
});
