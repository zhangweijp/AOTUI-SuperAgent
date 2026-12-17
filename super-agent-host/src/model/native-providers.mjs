import * as agentDriver from '@aotui/agent-driver';

export const nativeProviders = ['anthropic', 'google'];

// Older drivers have adapters but cannot verify the native managed wire.
export function managedNativeProviders(driver = agentDriver) {
  return nativeProviders.filter(id => {
    try { return driver.supportsManagedNativeProvider?.(id) === true; }
    catch { return false; }
  });
}

export function nativeModelId(providerId, value) {
  if (typeof value !== 'string') return null;
  const id = providerId === 'google' ? value.replace(/^models\//, '') : value;
  // Gemini inserts the ID into a resource path. Keep it a single, bare segment.
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,511}$/.test(id) ? id : null;
}
