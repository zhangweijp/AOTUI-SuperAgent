// Shared transport for Slack and Telegram. Do not let an HTTP library's URL,
// headers, response or exception escape to the Host (Bot API paths contain keys).
import https from 'node:https';
import {setTimeout as delay} from 'node:timers/promises';
import {HttpsProxyAgent} from 'https-proxy-agent';
import {SocksProxyAgent} from 'socks-proxy-agent';

export const fileLimit=20*1024*1024;
class ChannelError extends Error {
  constructor(code,details) {
    super('Channel request failed');
    this.code=code;
    Object.assign(this,details);
  }
}
export const failure=(code,details)=>new ChannelError(code,details);
export const transient=error=>error?.retryable===true && error.unknown!==true;
export const network=()=>failure('network',{retryable:true});
export const unknown=()=>failure('network',{unknown:true});
export function rateLimit(seconds){
  const wait=Math.ceil(Number(seconds)*1000);
  return failure('rate_limit',{retryable:true,retryAfterMs:Number.isSafeInteger(wait)&&wait>0?wait:1000});
}

export function running(signal){
  if(signal?.aborted)throw failure('stopped');
}

// Abort proxy discovery even if the desktop proxy resolver never settles.
export async function agentFor(origin,resolveProxy,signal){
  running(signal);
  if(!resolveProxy)return;
  const {promise,reject}=Promise.withResolvers();
  const onAbort=()=>reject(network());
  signal?.addEventListener('abort',onAbort,{once:true});
  try{
    const uri=await Promise.race([resolveProxy(origin),promise]);
    running(signal);
    if(!uri)return;
    const url=new URL(uri);
    // Chromium SOCKS5 resolves destination hosts at the proxy. The Node
    // agent calls that mode socks5h; avoid leaking a separate DNS query.
    if(url.protocol==='socks5:')url.protocol='socks5h:';
    if(/^socks(?:4a?|5h?)?:$/.test(url.protocol))return new SocksProxyAgent(url);
    if(['https:','http:'].includes(url.protocol))return new HttpsProxyAgent(url);
    throw network();
  } catch {throw network();}
  finally {signal?.removeEventListener('abort',onAbort);}
}

// Fixed platform endpoints only. Native https.request never follows Location.
// The size cap also applies to chunked responses and partial downloads.
export async function request({hostname,path,token,body,signal,resolveProxy,binary=false,sending=false,timeout=15000}){
  running(signal);
  const timeoutSignal=AbortSignal.timeout(timeout);
  const stop=signal?AbortSignal.any([signal,timeoutSignal]):timeoutSignal;
  let agent,req,submitted=false;
  try{
    agent=await agentFor('https://'+hostname,resolveProxy,stop);
    running(stop);
    const data=body===undefined?undefined:Buffer.from(JSON.stringify(body));
    const response=await new Promise((resolve,reject)=>{
      req=https.request({hostname,path,agent,signal:stop,method:data?'POST':'GET',headers:{
        ...(data&&{'content-type':'application/json; charset=utf-8','content-length':data.length}),
        ...(token&&{authorization:'Bearer '+token}),
      }},resolve);
      req.on('error',reject);
      req.on('finish',()=>{submitted=true;});
      req.end(data);
    });
    const {statusCode:status,headers}=response;
    const limit=binary?fileLimit:4*1024*1024;
    if(status===429 && headers['retry-after'])throw rateLimit(headers['retry-after']);
    if(status>=500||status===408)throw sending?unknown():network();
    if(status>=300&&status<400)throw failure('redirect');
    if(Number(headers['content-length'])>limit)throw sending?unknown():failure('size');
    let length=0;
    const chunks=[];
    for await(const chunk of response){
      length+=chunk.length;
      if(length>limit)throw sending?unknown():failure('size');
      chunks.push(chunk);
    }
    if(sending&&stop.aborted)throw unknown();
    running(stop);
    const bytes=Buffer.concat(chunks);
    const type=String(headers['content-type']??'').split(';')[0].toLowerCase();
    if(binary && status===200){
      if(!length||type==='text/html')throw failure('file');
      return {bytes,type};
    }
    let result;
    try{result=JSON.parse(bytes.toString('utf8'));}catch{}
    if(status===429)throw rateLimit(result?.parameters?.retry_after);
    if(status===409)throw failure('conflict');
    if(status===401||status===404)throw failure('auth');
    if(status===403)throw failure('permission');
    if(status!==200||binary)throw failure('rejected');
    if(typeof result?.ok!=='boolean')throw sending?unknown():network();
    return result;
  } catch(error){
    if(error instanceof ChannelError)throw error;
    if(sending&&submitted)throw unknown();
    running(signal);
    throw network();
  } finally {req?.destroy();agent?.destroy();}
}

export async function retry(signal,failures,error){
  const ms=Math.max(Math.min(30000,500*2**Math.min(failures,6)),error?.retryAfterMs??0);
  // Node treats timeouts above 2^31-1 as a 1 ms delay.
  let left=ms;
  while(left>0&&!signal.aborted){
    const slice=Math.min(left,2147483647);
    await delay(slice,null,{signal,ref:false}).catch(()=>{});
    left-=slice;
  }
}

// Never return an unverified account handle, even if the first request is
// throttled. A reconnect must recheck identity before consuming any updates.
export async function verifyAccount({signal,state,accountId},identify){
  for(let attempt=0;;attempt++){
    running(signal);
    try{
      const actual=await identify();
      running(signal);
      if(actual!==accountId)throw failure('account');
      return;
    }catch(error){
      running(signal);
      if(!transient(error))throw error;
      state('reconnecting');
      await retry(signal,attempt,error);
    }
  }
}

export function leaf(name,fallback){
  const part=typeof name==='string'?name.split(/[\\/]/).at(-1).replace(/[\x00-\x1f\x7f]/g,'').trim():'';
  return part && part!=='.' && part!=='..' && Buffer.byteLength(part)<=240 ? part : fallback;
}

// Adapt Hermes telegram_chunking.py's preference for natural boundaries.
// Plain text needs no formatting carry. Preserve whole links/words when they
// fit; split long runs on graphemes, with a scalar fallback for oversized ones.
export function chunks(text,limit){
  if(!text.trim())return [];
  if(text.length<=limit)return [text];
  const result=[];
  let current='';
  function append(piece){
    if(current.length+piece.length>limit){
      // A whitespace-only send is rejected and would stall later segments.
      if(current.trim())result.push(current);
      current='';
    }
    current+=piece;
  }
  const segmenter=new Intl.Segmenter(undefined,{granularity:'grapheme'});
  for(const [word] of text.matchAll(/\S+|\s+/gu)){
    if(word.length<=limit && (word.length+current.length<=limit || current.trim())){
      append(word);
      continue;
    }
    for(const {segment} of segmenter.segment(word)){
      if(segment.length<=limit)append(segment);
      else for(const scalar of segment)append(scalar);
    }
  }
  if(current.trim())result.push(current);
  return result;
}
