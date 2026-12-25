// Hermes 43bc3bc3 plugins/platforms/slack/{adapter,adapter_socket_lifecycle,
// adapter_authorship,file_urls}.py. MIT © 2025 Nous Research, hermes.LICENSE.
import WebSocket from 'ws';
import {agentFor,chunks,failure,fileLimit,leaf,network,rateLimit,request,retry,running,transient,unknown,verifyAccount} from './channel-transport.mjs';
import { tHost } from '../i18n/index.mjs';

export {transient};
export const split=text=>chunks(text,4000);
const dm=value=>typeof value==='string'&&/^D[A-Z0-9]{1,64}$/.test(value);
const user=value=>typeof value==='string'&&/^[UW][A-Z0-9]{1,64}$/.test(value);
const workspace=value=>typeof value==='string'&&/^T[A-Z0-9]{1,64}$/.test(value);
const text=value=>typeof value==='string'?value:'';

async function api({credentials,signal,resolveProxy},method,body={}){
  const app=credentials?.appToken,bot=credentials?.botToken;
  if(!/^xapp-[\w.-]+$/.test(text(app))||!/^(?:xoxe\.)?xoxb-[\w.-]+$/.test(text(bot)))throw failure('auth');
  const token=method==='apps.connections.open'?app:bot;
  const sending=method==='chat.postMessage';
  const result=await request({hostname:'slack.com',path:'/api/'+method,body,token,signal,resolveProxy,sending});
  if(result.ok)return result;
  switch(result.error){
    case 'ratelimited':case 'rate_limited':throw rateLimit(result.retry_after);
    case 'missing_scope':case 'not_allowed_token_type':case 'restricted_action':throw failure('permission');
    case 'invalid_auth':case 'account_inactive':case 'not_authed':case 'token_revoked':case 'token_expired':throw failure('auth');
    case 'internal_error':case 'fatal_error':case 'request_timeout':throw sending?unknown():network();
    default:throw failure('rejected');
  }
}

export async function identify(options){
  const auth=await api(options,'auth.test');
  if(!workspace(auth.team_id)||!user(auth.user_id)||!/^B[A-Z0-9]+$/.test(text(auth.bot_id)))throw failure('auth');
  return auth.team_id+':'+auth.user_id;
}

// Port of file_urls.py. Scope the route to the original team and file.
// Store neither query parameters nor signed public URLs in the inbox.
function privateFile(value,team,key){
  if(!/^F[A-Z0-9]+$/.test(text(key))||!/^https:\/\//.test(text(value))||/[\\\x00-\x20]/.test(value))return;
  try{
    const url=new URL(value);
    if(url.username||url.password||url.port||url.hash||
        !/^(?:[a-z0-9-]+\.)*slack(?:-files)?\.com$/.test(url.hostname))return;
    const parts=url.pathname.split('/');
    if(!['files-pri','files-tmb'].includes(parts[1])||parts[2]!==team+'-'+key||!parts[3])return;
    for(const part of parts.slice(3)){
      const decoded=decodeURIComponent(part);
      if(/[\\/;%\x00-\x1f]/.test(decoded)||decoded==='.'||decoded==='..')return;
    }
    return url.origin+url.pathname;
  }catch{return;}
}

function normalize(payload,team,self,credentials){
  const event=payload.event;
  if(payload.type!=='event_callback'||payload.team_id!==team||payload.is_ext_shared_channel||
      event?.type!=='message'||event.channel_type!=='im'||!dm(event.channel)||!user(event.user)||event.user===self||
      event.bot_id||event.bot_profile||event.is_bot||event.user_profile?.is_bot||event.bot_user_id||
      event.app_id||event.edited||event.hidden||
      (event.team && event.team!==team)||(event.user_team && event.user_team!==team)||
      (event.subtype && event.subtype!=='file_share'))return;
  if(!/^\d{1,12}\.\d{1,6}$/.test(text(event.ts)))return;
  const [seconds,fraction]=event.ts.split('.');
  const createdAt=Number(seconds)*1000+Number(fraction.padEnd(3,'0').slice(0,3));
  if(!createdAt||createdAt>Date.now()+60000)return;
  const id=text(payload.event_id)||event.channel+':'+event.ts;
  const clean=value=>value.replaceAll(credentials.botToken,'[redacted]').replaceAll(credentials.appToken,'[redacted]');
  const content=clean(text(event.text).replace(/<@[A-Z0-9]+(?:\|[^<>]*)?>/g, () => tHost('im.slackUser'))
    .replace(/<![^<>]*>/g, () => tHost('im.slackMention')).replace(/<#[A-Z0-9]+(?:\|[^<>]*)?>/g, () => tHost('im.slackChannel'))
    .replace(/<(https?:\/\/[^<>|]+)(?:\|([^<>]+))?>/g,(_,url,label)=>label?label+' '+url:url)
    .replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&')).trim();
  if(/^\/[a-z][\w-]*(?:\s|$)/i.test(content))return;
  const files=[];
  let unsupported=(!content&&!!event.attachments?.length) || (event.subtype==='file_share'&&!event.files?.length);
  for(const file of Array.isArray(event.files)?event.files:[]){
    const url=privateFile(file?.url_private_download??file?.url_private,team,file?.id);
    if(!url||clean(url)!==url||file.is_external||file.size>fileLimit||files.length>=10){
      unsupported=true;
      continue;
    }
    const name=clean(leaf(file.name,tHost(text(file.mimetype).startsWith('image/')?'im.slackImage':'im.slackFile')));
    files.push({key:file.id,url,name});
  }
  if(!files.length&&!content&&!unsupported)return;
  return {id,tenant:team,open:event.user,chat:event.channel,createdAt,content,files,unsupported};
}

function socketURL(value){
  let url;
  try{url=new URL(value);}catch{throw failure('auth');}
  if(url.protocol!=='wss:'||url.port||url.hash||url.username||url.password||
      !/^wss(?:-[a-z0-9-]+)?\.slack\.com$/.test(url.hostname))throw failure('auth');
  return url;
}

async function session(options,team,self,seen){
  const {signal,resolveProxy,credentials,receive,state}=options;
  const url=socketURL((await api(options,'apps.connections.open')).url);
  const agent=await agentFor('https://'+url.hostname,resolveProxy,AbortSignal.any([signal,AbortSignal.timeout(10000)]));
  try{
    running(signal);
    await new Promise((resolve,reject)=>{
      const socket=new WebSocket(url,{agent,handshakeTimeout:10000,followRedirects:false,
        perMessageDeflate:false,maxPayload:4*1024*1024});
      let appId,alive=true,stopped=false;
      function finish(error){
        if(stopped)return;
        stopped=true;
        clearTimeout(hello);
        clearInterval(watchdog);
        signal.removeEventListener('abort',stop);
        socket.terminate();
        if(error)reject(error);else resolve();
      }
      const stop=()=>finish();
      const hello=setTimeout(()=>finish(network()),15000);
      const watchdog=setInterval(()=>{
        if(!alive||socket.readyState!==WebSocket.OPEN)return finish(network());
        alive=false;
        socket.ping();
      },25000);
      socket.on('pong',()=>{alive=true;});
      socket.on('error',()=>finish(network()));
      socket.on('close',()=>finish(network()));
      signal.addEventListener('abort',stop,{once:true});
      socket.on('message',raw=>{
        if(stopped||signal.aborted)return;
        try{
          const data=JSON.parse(String(raw));
          if(data.type==='hello'){
            const app=data.connection_info?.app_id;
            if(!/^A[A-Z0-9]+$/.test(text(app))||appId)return finish(failure('account'));
            appId=app;
            clearTimeout(hello);
            state('online');
            return;
          }
          if(data.type==='disconnect')return finish(data.reason==='link_disabled'?failure('auth'):network());
          const {envelope_id:envelope,payload}=data;
          if(!appId||!text(envelope))return;
          if(data.type==='events_api' && payload?.api_app_id===appId && Array.isArray(payload.authorizations) &&
              payload.authorizations.some(auth=>auth.is_bot===true&&auth.team_id===team&&auth.user_id===self)){
            const message=normalize(payload,team,self,credentials);
            const previous=message && seen.get(message.id);
            if(message && (previous===undefined||Date.now()-previous>=3600000)){
              receive(message);
              seen.delete(message.id);
              seen.set(message.id,Date.now());
              for(const [key,time] of seen){
                if(seen.size<=4096&&time>Date.now()-3600000)break;
                seen.delete(key);
              }
            }
          }
          // Ack safe ignores and committed inputs only. An inbox exception
          // closes the socket without ack so Slack can redeliver the event.
          if(!stopped&&!signal.aborted)socket.send(JSON.stringify({envelope_id:envelope}));
        }catch{finish(network());}
      });
    });
  }finally{agent?.destroy();}
}

export async function openGateway(input){
  const options={...input,credentials:{...input.credentials}};
  const {accountId,credentials,signal,resolveProxy,state}=options;
  const [team,self]=accountId.split(':');
  const seen=new Map();
  const verify=()=>verifyAccount(options,()=>identify(options));
  await verify();
  let verified=true;
  async function connect(){
    let failures=0;
    while(!signal.aborted){
      const started=Date.now();
      try{
        if(!verified)await verify();
        verified=true;
        await session(options,team,self,seen);
      }catch(error){
        if(signal.aborted)return;
        verified=false;
        if(!transient(error)){state('error',error.code);return;}
        state('reconnecting');
        if(Date.now()-started>60000)failures=0;
        await retry(signal,failures++,error);
      }
    }
  }
  void connect().catch(()=>{if(!signal.aborted)state('error','network');});
  return {
    async send(chat,text,uuid){
      running(signal);
      if(!verified)throw network();
      if(!dm(chat))throw failure('recipient');
      const result=await api(options,'chat.postMessage',{channel:chat,text,client_msg_id:uuid,
        mrkdwn:false,parse:'none',link_names:false,unfurl_links:false,unfurl_media:false});
      if(!result.ts||result.channel!==chat)throw unknown();
    },
    async download(_id,file){
      running(signal);
      if(!verified)throw network();
      const value=privateFile(file?.url,team,file?.key);
      if(!value)throw failure('file');
      const {hostname,pathname:path}=new URL(value);
      const {bytes,type}=await request({hostname,path,token:credentials.botToken,resolveProxy,signal,binary:true});
      return new File([bytes],leaf(file.name,tHost('im.slackFile')),{type});
    },
  };
}
