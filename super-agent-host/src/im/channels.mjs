import { createChannel } from './service.mjs';
import { localizedApiError } from '../i18n/index.mjs';

// Each channel owns its SQLite file, account uniqueness, cursor and retries.
// Keep the existing feishu.sqlite path and never load a network module for a
// disabled channel. Only these fixed module paths can be used by the daemon.
const loaders = {slack:()=>import('./slack.mjs'),telegram:()=>import('./telegram.mjs')};

export function createChannels(options) {
  const channels = new Map();
  for (const platform of ['feishu','slack','telegram']) {
    try {
      channels.set(platform,createChannel({...options,platform,load:loaders[platform]}));
    } catch { /* One inaccessible channel must not prevent desktop or sibling startup. */ }
  }
  function channel(platform) {
    const service = channels.get(platform);
    if (!service) throw localizedApiError('HOST_UNAVAILABLE', 'im.channelReadFailed');
    return service;
  }
  return {
    status:(tenant,platform='feishu')=>channel(platform).status(tenant),
    change:(tenant,input,platform='feishu')=>channel(platform).change(tenant,input),
    start() {
      for (const [platform,service] of channels) {
        try { service.start(); }
        catch { channels.delete(platform); service.close(); }
      }
    },
    kick(tenant) { for (const service of channels.values()) service.kick(tenant); },
    display(tenant,items) {
      for (const service of channels.values()) {
        try { items = service.display(tenant,items); } catch { /* Keep other route annotations. */ }
      }
      return items;
    },
    cancelRegistration() { for (const service of channels.values()) service.cancelRegistration(); },
    close() { for (const service of channels.values()) service.close(); }
  };
}
