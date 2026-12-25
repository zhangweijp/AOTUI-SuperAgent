// FeishuAdapter lifecycle and send policy adapted from Hermes (hermes.LICENSE).
// SDK diagnostics may include raw event frames, tokens or HTTP request objects.
const noop = () => {};
const logger = {trace:noop, debug:noop, info:noop, warn:noop, error:noop, fatal:noop};

export async function openGateway({appId, appSecret, resolveProxy, receive, state, signal}) {
  const sdk = await import('@larksuiteoapi/node-sdk');
  // Chromium resolves SOCKS5 destinations at the proxy. Share the same
  // origin-only resolver and abort semantics as the other private channels.
  const agent = resolveProxy ? await (await import('./channel-transport.mjs'))
    .agentFor('https://open.feishu.cn',resolveProxy,signal) : undefined;
  signal.throwIfAborted();
  const httpInstance = {
    request(config) {
      return sdk.defaultHttpInstance.request({...config, signal, timeout:15000, maxRedirects:0,
        ...(resolveProxy && {proxy:false}), httpsAgent:agent});
    },
    post(url,data,config) { return this.request({...config,url,data,method:'post'}); }
  };
  const options = {appId,appSecret,httpInstance,logger,domain:sdk.Domain.Feishu};
  const client = new sdk.Client({...options,cache:new sdk.DefaultCache()});
  const dispatcher = new sdk.EventDispatcher({logger}).register({'im.message.receive_v1':receive});
  const ready = () => state('online');
  const ws = new sdk.WSClient({...options,agent,handshakeTimeoutMs:5000,autoReconnect:true,onReady:ready,onReconnected:ready,
    onReconnecting:()=>state('reconnecting'),onError:()=>state('error')});
  signal.addEventListener('abort',()=>{ws.close({force:true});agent?.destroy();},{once:true});
  await ws.start({eventDispatcher:dispatcher});
  return {
    async send(open,text,uuid) {
      const result = await client.im.message.create({params:{receive_id_type:'open_id'},
        data:{receive_id:open, msg_type:'text', content:JSON.stringify({text}),uuid}});
      if (result.code !== 0) throw Object.assign(Error('Send failed'),{platformCode:result.code});
    },
    async download(id,{key,type,name}) {
      const response = await client.im.messageResource.get({path:{message_id:id,file_key:key},params:{type}});
      const stream = response.getReadableStream();
      if (/application\/json/.test(response.headers?.['content-type'] ?? '') && !name.endsWith('.json')) {
        stream.destroy(); throw Error('Resource unavailable');
      }
      let size = 0;
      const chunks = [];
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > 20*1024*1024) throw Error('File too large');
        chunks.push(chunk);
      }
      if (!size) throw Error('Empty resource');
      return new File(chunks,name);
    }
  };
}

export function transient(error) {
  const status = error.response?.status;
  const code = error.response?.data?.code ?? error.platformCode;
  if (status === 429 || status >= 500 || [99991400,99991401,230020,230021].includes(code)) return true;
  return !status && !code;
}
