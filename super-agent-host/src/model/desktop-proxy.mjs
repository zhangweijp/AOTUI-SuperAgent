import { getGlobalDispatcher, ProxyAgent, setGlobalDispatcher } from 'undici';

const lookupError = () => new Error('System proxy lookup failed.');
const schemes = new Map([['PROXY','http'], ['HTTP','http'], ['HTTPS','https'], ['SOCKS5','socks5']]);

// Chromium returns an ordered PAC result. Never retry an uncertain POST via
// another proxy or silently go direct when the selected proxy is unavailable.
export function proxyFor(rules) {
  if (typeof rules !== 'string') throw lookupError();
  const first = rules.split(';',1)[0].trim();
  if (first === 'DIRECT') return null;
  const match = /^([A-Z0-9]+)\s+(\[[0-9a-fA-F:]+\]|[\w.-]+):(\d{1,5})$/.exec(first);
  if (!match || !schemes.has(match[1]) || +match[3] < 1 || +match[3] > 65535) throw lookupError();
  return new URL(schemes.get(match[1])+'://'+match[2]+':'+match[3]).href;
}

// Only installed inside the packaged Host. All model-related fetches use the
// same transport, including model discovery, budget checks and streamed runs.
export function installDesktopProxy(channel, timeoutMs = 5000) {
  const direct = getGlobalDispatcher();
  const agents = new Map(), pending = new Map();
  let sequence = 0, closed = false;
  const receive = message => {
    if (message?.type === 'aotui.proxy.result') pending.get(message.id)?.(message.rules);
  };
  function disconnect() {
    for (const finish of pending.values()) finish(null);
  }
  channel.on('message',receive);
  channel.on('disconnect',disconnect);

  function resolve(origin) {
    return new Promise((accept,reject) => {
      if (closed || !channel.connected) return reject(lookupError());
      const id = ++sequence;
      const finish = rules => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        try { accept(proxyFor(rules)); } catch { reject(lookupError()); }
      };
      const timer = setTimeout(finish,timeoutMs);
      pending.set(id,finish);
      try {
        channel.send({type:'aotui.proxy.resolve', id, origin}, error => { if (error) finish(null); });
      } catch { finish(null); }
    });
  }

  function agentFor(uri) {
    if (!agents.has(uri)) {
      const agent = new ProxyAgent(uri);
      if (agents.size >= 16) {
        const [key, old] = agents.entries().next().value;
        agents.delete(key);
        old.close().catch(()=>{});
      }
      agents.set(uri,agent);
    }
    return agents.get(uri);
  }

  const routed = direct.compose(dispatch => (options,handler) => {
    const url = new URL(options.origin);
    if (url.protocol !== 'https:' || /^(localhost\.?|127(?:\.\d+){3}|\[::1\])$/i.test(url.hostname))
      return dispatch(options,handler);
    resolve(url.origin).then(uri => {
      if (closed) throw lookupError();
      if (uri === null) dispatch(options,handler);
      else agentFor(uri).dispatch(options,handler);
    }).catch(error => handler.onResponseError(null,error));
    return false;
  });
  setGlobalDispatcher(routed);
  const stop = () => {
    closed = true;
    if (getGlobalDispatcher() === routed) setGlobalDispatcher(direct);
    channel.off('message',receive);
    channel.off('disconnect',disconnect);
    disconnect();
    for (const agent of agents.values()) agent.destroy().catch(()=>{});
    agents.clear();
  };
  return Object.assign(stop,{resolve});
}
