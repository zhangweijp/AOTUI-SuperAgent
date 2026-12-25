import { contextBridge, ipcRenderer } from 'electron';
import {
  IPC_CHANNELS,
  type HumanConsoleBridge,
  type LocalePreference,
  type SystemAppearanceState,
  type ThemePreference,
} from '../shared/bridge';

const bridge: HumanConsoleBridge = {
  getRuntimeConfig: () => ipcRenderer.invoke(IPC_CHANNELS.GET_RUNTIME_CONFIG),
  setThemePreference: (theme: ThemePreference) =>
    ipcRenderer.invoke(IPC_CHANNELS.SET_THEME_PREFERENCE, theme),
  setLocalePreference: (locale: LocalePreference) =>
    ipcRenderer.invoke(IPC_CHANNELS.SET_LOCALE_PREFERENCE, locale),
  onSystemAppearanceChange: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, state: SystemAppearanceState) => {
      cb(state);
    };
    ipcRenderer.on(IPC_CHANNELS.APPEARANCE_CHANGED, listener);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.APPEARANCE_CHANGED, listener);
    };
  },
  openExternal: (url: string) => ipcRenderer.invoke(IPC_CHANNELS.OPEN_EXTERNAL, url),
  windowControl: (action) => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CONTROL, action),
};

contextBridge.exposeInMainWorld('humanConsoleBridge', bridge);
