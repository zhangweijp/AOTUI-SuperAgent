import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
import {Agent,Pool,ProxyAgent,fetch} from 'undici';
import harness from './harness.cjs';

const blocked=()=>{throw Object.assign(Error('Public destinations only'),{code:'WEB_BLOCKED_URL'})};
export function publicUrl(input) {
  const url=harness.validateFetchUrl(input);
  const host=url.hostname.replace(/^\[|\]$/g,'').replace(/\.$/,'');
  if (/^(localhost|.*\.(local|localhost|internal|home|lan))$/i.test(host) ||
    (!isIP(host)&&!host.includes('.')) || url.port ||
    /(?:^|[?&])(?:key|api[_-]?key|token|access_token|password|signature|auth|session|x-amz-signature)=/i.test(url.search.replace(/%[0-9a-f]{2}/gi,s=>String.fromCharCode(parseInt(s.slice(1),16))))) blocked();
  url.hash='';
  return url;
}
export async function destination(input,resolve=lookup) {
  const url=publicUrl(input),host=url.hostname.replace(/^\[|\]$/g,'');
  const answers=isIP(host)?[{address:host,family:isIP(host)}]:await resolve(host,{all:true});
  if(!answers.length || answers.some(({address})=>{
    const ip=harness.ip.parse(address);
    return ip.range()!=='unicast'||(ip.kind()==='ipv6'&&!ip.match(harness.ip.parse('2000::'),3));
  })) blocked();
  return {url,...(answers.find(r=>r.family===4)??answers[0])};
}

// Only the verified IP may reach connect(), including the CONNECT tunnel.
// Keep the original hostname for Host, certificate validation and TLS SNI.
export function pinnedDispatcher({address,family,url},proxy) {
  if(!proxy) return new Agent({connect:{lookup:(_host,options,cb)=>options.all?
    cb(null,[{address,family}]):cb(null,address,family)}});
  if(!/^https?:/.test(proxy)) blocked();
  const path=(family===6?'['+address+']':address)+(url.protocol==='https:'?':443':':80');
  return new ProxyAgent({uri:proxy,proxyTunnel:true,clientFactory(origin,opts){
    const pool=new Pool(origin,opts),connect=pool.connect.bind(pool);
    pool.connect=params=>connect({...params,path,headers:{...params.headers,host:path}});
    return pool;
  }});
}

export async function readPage(input,signal,resolveProxy) {
  const clients=[];
  const reader=new harness.HttpFetchProvider({maxResponseBytes:5000000,maxBodyChars:100000,
    maxRedirects:5,timeoutMs:30000,userAgent:'AOTUI-SuperAgent/1.0',
    async fetch(raw,init){
      const target=await destination(String(raw));
      const proxy=await resolveProxy?.(target.url.origin);
      init.signal.throwIfAborted();
      const dispatcher=pinnedDispatcher(target,proxy);
      clients.push(dispatcher);
      return fetch(target.url,{...init,dispatcher});
    }});
  try{return await reader.fetch({url:input},signal);}
  finally{await Promise.allSettled(clients.map(c=>c.destroy()));}
}
