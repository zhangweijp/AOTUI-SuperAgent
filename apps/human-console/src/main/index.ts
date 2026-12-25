import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, session, shell } from 'electron';
import {
  IPC_CHANNELS,
  type ConsoleRuntimeConfig,
  type GlassCapability,
  type LocalePreference,
  type ThemePreference,
} from '../shared/bridge';
import { isLocalePreference, resolveLocalePreference } from '../shared/i18n/locales';
import { getMainLocale, setMainLocale, tMain } from '../shared/i18n/main-translator';
import {
  installLoopbackTokenInjector,
  isSafeExternalUrl,
  resolveDaemonConnection,
  type ResolvedDaemonConnection,
} from './api-bootstrap';
import {
  prepareOfficePreviewUserData,
  readOfficePreviewFlags,
  selectPackagedUserData,
  startPackagedBackendLauncher,
  type PackagedBackendHandle,
} from './packaged-launcher';
import { applyWindowLiquidGlass, getCurrentAppearanceState } from './window-glass';

let mainWindow: BrowserWindow | null = null;
let glassCapability: GlassCapability = 'web-refraction-only';
let daemonConnection: ResolvedDaemonConnection;
let packagedBackend: PackagedBackendHandle | null = null;
let isShuttingDown = false;
let currentLocalePreference: LocalePreference = 'system';

function preferencesFilePath(userDataPath: string): string {
  return join(userDataPath, 'preferences.json');
}

function readPersistedLocalePreference(userDataPath: string): LocalePreference {
  try {
    const raw = readFileSync(preferencesFilePath(userDataPath), 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return isLocalePreference(parsed.localePreference) ? parsed.localePreference : 'system';
  } catch {
    return 'system';
  }
}

function writePersistedLocalePreference(userDataPath: string, locale: LocalePreference): void {
  try {
    const filePath = preferencesFilePath(userDataPath);
    mkdirSync(dirname(filePath), { recursive: true });
    let existing: Record<string, unknown> = {};
    try {
      const raw = readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existing = parsed as Record<string, unknown>;
      }
    } catch {
      existing = {};
    }
    writeFileSync(filePath, JSON.stringify({ ...existing, localePreference: locale }, null, 2));
  } catch {
    // Ignore restricted filesystem persistence errors
  }
}

function readSystemLocales(): string[] {
  const list: string[] = [];
  try {
    const preferred = app.getPreferredSystemLanguages?.();
    if (Array.isArray(preferred)) list.push(...preferred);
  } catch {
    // Ignore if unavailable before app ready
  }
  try {
    const appLoc = app.getLocale?.();
    if (appLoc) list.push(appLoc);
  } catch {
    // Ignore if unavailable before app ready
  }
  const envLocale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG;
  if (envLocale) list.push(envLocale);
  return list;
}

function syncMainLocaleFromPreference(preference: LocalePreference) {
  currentLocalePreference = preference;
  const resolved = resolveLocalePreference(preference, readSystemLocales());
  setMainLocale(resolved);
  return resolved;
}

function hasExplicitDevOverride(env: Record<string, string | undefined>): boolean {
  return Boolean(
    env.AOTUI_HUMAN_API_DESCRIPTOR?.trim() ||
      env.AOTUI_HUMAN_API_URL?.trim() ||
      env.AOTUI_FIXTURE_MODE === '1',
  );
}

function createMainWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin';

  const win = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    transparent: isMac,
    backgroundColor: isMac ? '#00000000' : '#f5f5f7',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    // Center the native group at (58, 44) in both sidebar layouts.
    trafficLightPosition: isMac ? { x: 28, y: 37 } : undefined,
    hasShadow: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  if (isMac) {
    win.setWindowButtonVisibility(true);
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.once('did-finish-load', () => {
    glassCapability = applyWindowLiquidGlass(win);
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.APPEARANCE_CHANGED, getCurrentAppearanceState());
    }
    if (!win.isVisible()) {
      win.show();
    }
  });

  win.once('ready-to-show', () => {
    if (!win.isVisible()) {
      win.show();
    }
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  const previewHash =
    daemonConnection.fixtureMode && process.env.AOTUI_PREVIEW_HASH
      ? process.env.AOTUI_PREVIEW_HASH.replace(/^#/, '')
      : undefined;
  if (devUrl) {
    void win.loadURL(previewHash ? `${devUrl}#${previewHash}` : devUrl);
  } else {
    void win.loadFile(
      join(__dirname, '../renderer/index.html'),
      previewHash ? { hash: previewHash } : undefined,
    );
  }

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.GET_RUNTIME_CONFIG, (): ConsoleRuntimeConfig => {
    const appearance = getCurrentAppearanceState();
    const systemLocales = readSystemLocales();
    return {
      apiUrl: daemonConnection.apiUrl,
      fixtureMode: daemonConnection.fixtureMode,
      platform: process.platform,
      glassCapability,
      resolvedTheme: appearance.resolvedTheme,
      reducedTransparency: appearance.reducedTransparency,
      localePreference: currentLocalePreference,
      resolvedLocale: getMainLocale(),
      systemLocale: systemLocales[0],
      descriptorError: daemonConnection.descriptorError,
      ...(legacyProfilePreserved && { legacyProfilePreserved: true }),
    };
  });

  ipcMain.handle(IPC_CHANNELS.SET_LOCALE_PREFERENCE, (_event, locale: LocalePreference) => {
    if (!isLocalePreference(locale)) {
      return getMainLocale();
    }
    writePersistedLocalePreference(app.getPath('userData'), locale);
    return syncMainLocaleFromPreference(locale);
  });

  ipcMain.handle(IPC_CHANNELS.SET_THEME_PREFERENCE, (_event, theme: ThemePreference) => {
    const previewTheme = daemonConnection.fixtureMode ? process.env.AOTUI_PREVIEW_THEME : undefined;
    if (previewTheme === 'light' || previewTheme === 'dark') {
      nativeTheme.themeSource = previewTheme;
    } else if (theme === 'system' || theme === 'light' || theme === 'dark') {
      nativeTheme.themeSource = theme;
    }
    return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  });

  ipcMain.handle(IPC_CHANNELS.OPEN_EXTERNAL, async (_event, url: string) => {
    if (!isSafeExternalUrl(url)) return false;
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle(
    IPC_CHANNELS.WINDOW_CONTROL,
    (_event, action: 'minimize' | 'maximize' | 'close') => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (action === 'minimize') {
        mainWindow.minimize();
      } else if (action === 'maximize') {
        if (mainWindow.isMaximized()) {
          mainWindow.unmaximize();
        } else {
          mainWindow.maximize();
        }
      } else if (action === 'close') {
        mainWindow.close();
      }
    },
  );
}

let officePreview: ReturnType<typeof readOfficePreviewFlags>;
let legacyProfilePreserved = false;
let startupError: string | undefined;
try {
  syncMainLocaleFromPreference(readPersistedLocalePreference(app.getPath('userData')));
  officePreview = readOfficePreviewFlags(process.argv.slice(1), process.env, app.isPackaged);
  const original = app.getPath('userData');
  const userData = officePreview ? prepareOfficePreviewUserData(original, officePreview)
    : app.isPackaged && !hasExplicitDevOverride(process.env)
      ? selectPackagedUserData(process.resourcesPath, original) : original;
  if (userData !== original) {
    legacyProfilePreserved = !officePreview;
    app.setPath('userData', userData);
    app.setPath('sessionData', userData);
    syncMainLocaleFromPreference(readPersistedLocalePreference(userData));
  }
} catch (error) {
  startupError = error instanceof Error && !('code' in error)
    ? error.message
    : tMain('startup.prepareUserDataFailed');
}

if (startupError) {
  process.stderr.write(`${startupError}\n`);
  if (!officePreview && app.isPackaged) dialog.showErrorBox(tMain('startup.errorTitle'), startupError);
  app.exit(1);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.on('before-quit', (event) => {
    if (packagedBackend && !isShuttingDown) {
      event.preventDefault();
      isShuttingDown = true;
      void packagedBackend.stop().finally(() => {
        packagedBackend = null;
        app.quit();
      });
    }
  });

  app.whenReady().then(async () => {
    app.setName('AOTUI Super Agent');

    if (app.isPackaged && !hasExplicitDevOverride(process.env)) {
      packagedBackend = await startPackagedBackendLauncher({
        resourcesPath: process.resourcesPath,
        userDataPath: app.getPath('userData'),
        officePreview,
        resolveProxy: origin => session.defaultSession.resolveProxy(origin),
      });
      daemonConnection = packagedBackend.connection;
    } else {
      daemonConnection = resolveDaemonConnection(process.env);
    }

    if (
      daemonConnection.fixtureMode &&
      (process.env.AOTUI_PREVIEW_THEME === 'light' || process.env.AOTUI_PREVIEW_THEME === 'dark')
    ) {
      nativeTheme.themeSource = process.env.AOTUI_PREVIEW_THEME;
    }

    if (daemonConnection.apiUrl && daemonConnection.token) {
      installLoopbackTokenInjector(
        session.defaultSession,
        daemonConnection.apiUrl,
        daemonConnection.token,
      );
    }

    registerIpcHandlers();
    mainWindow = createMainWindow();

    nativeTheme.on('updated', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        glassCapability = applyWindowLiquidGlass(mainWindow);
        mainWindow.webContents.send(IPC_CHANNELS.APPEARANCE_CHANGED, getCurrentAppearanceState());
      }
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
