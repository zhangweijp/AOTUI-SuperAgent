import { readFileSync } from 'node:fs';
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
      const tokens = readFileSync(new URL('../src/renderer/styles/tokens.css', import.meta.url), 'utf8');
      const radius = Number(tokens.match(/--radius-window:\s*(\d+)px/)?.[1]);
      expect(radius).toBe(45);
      expect(addViewMock).toHaveBeenCalledWith(expect.any(Buffer), expect.objectContaining({ cornerRadius: radius }));
    } else {
      expect(first).toBe('web-refraction-only');
      expect(second).toBe('web-refraction-only');
      expect(addViewMock).not.toHaveBeenCalled();
    }
  });

  it('leaves the outer corners transparent when native glass is unavailable', () => {
    isGlassSupportedMock.mockReturnValueOnce(false);
    const win = { setVibrancy: vi.fn() } as unknown as Electron.BrowserWindow;
    expect(applyWindowLiquidGlass(win)).toBe('web-refraction-only');
    expect(win.setVibrancy).not.toHaveBeenCalled();
  });
});
