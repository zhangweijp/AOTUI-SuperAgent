// Hermes 43bc3bc3 plugins/platforms/telegram/{adapter,update_admission,
// telegram_ingress,telegram_flood_cooldown}.py, adapted to a single Owner DM.
// MIT, Copyright (c) 2025 Nous Research. See hermes.LICENSE.
import {chunks,failure,fileLimit,leaf,network,rateLimit,request,retry,running,transient,unknown,verifyAccount} from './channel-transport.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import { tHost } from '../i18n/index.mjs';

export {transient};
export const split=text=>chunks(text,4096);
const ttl=24*60*60*1000;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const fileId=value=>typeof value==='string'&&/^[\w-]{1,1024}$/.test(value);

function client({credentials,signal,resolveProxy}){
  const token=credentials?.botToken;
  if(typeof token!=='string'||!/^\d+:[\w-]+$/.test(token))throw failure('auth');
  const config={hostname:'api.telegram.org',signal,resolveProxy};
  async function api(method,body={}){
    const sending=method==='sendMessage';
    const data=await request({...config,path:'/bot'+token+'/'+method,body,sending,
      timeout:method==='getUpdates'?40000:15000});
    if(!data.ok){
      switch(data.error_code){
        case 409:throw failure('conflict');
        case 429:throw rateLimit(data.parameters?.retry_after);
        case 401:throw failure('auth');
        case 403:throw failure('permission');
        default:throw failure('rejected');
      }
    }
    return data.result;
  }
  async function identity(){
    const me=await api('getMe');
    if(!positive(me?.id)||me.is_bot!==true||!token.startsWith(me.id+':'))throw failure('auth');
    const info=await api('getWebhookInfo');
    if(typeof info?.url!=='string')throw network();
    if(info.url)throw failure('webhook');
    return String(me.id);
  }
  return {api,identity,
    async send(chat,text){
      if(!/^[1-9]\d*$/.test(chat)||!positive(Number(chat)))throw failure('recipient');
      const receipt=await api('sendMessage',{chat_id:chat,text,link_preview_options:{is_disabled:true}});
      if(!positive(receipt?.message_id))throw unknown();
    },
    async download(_id,file){
      if(!fileId(file?.key))throw failure('file');
      const data=await api('getFile',{file_id:file.key});
      const path=data?.file_path;
      if(data?.file_id!==file.key||typeof path!=='string'||!/^([\w-]+\/)+[\w-]+(?:\.[\w-]+)*$/.test(path)||
          data.file_size>fileLimit)throw failure('file');
      const {bytes,type}=await request({...config,path:'/file/bot'+token+'/'+path,binary:true});
      return new File([bytes],leaf(file.name,tHost('im.telegramFile')),{type});
    },
  };
}

export async function identify(options){return client(options).identity();}

// Port of telegram_entities.expand_link_entities. JS string indexes already
// count UTF-16 units. Keep only public web links, never tg:// user metadata.
function expandLinks(message){
  const raw=message.text??message.caption;
  if(typeof raw!=='string')return '';
  const entities=message.text?message.entities:message.caption_entities;
  if(!Array.isArray(entities))return raw;
  let result=raw;
  for(const entity of [...entities].sort((a,b)=>b?.offset-a?.offset)){
    if(entity?.type!=='text_link'||typeof entity.url!=='string')continue;
    const {offset,length}=entity,end=offset+length,url=entity.url.trim();
    if(!Number.isSafeInteger(offset)||offset<0||!positive(length)||end>raw.length||
       !/^https?:\/\//i.test(url)||!raw.slice(offset,end).isWellFormed()||
       raw.slice(offset,end).trim()===url)continue;
    const link=URL.parse(url);
    if(!link||link.username||link.password)continue;
    const inline=' ('+url+')';
    if(!result.startsWith(inline,end))result=result.slice(0,end)+inline+result.slice(end);
  }
  return result;
}

function messageOf(update,tenant,token){
  const m=update?.message;
  if(!m||m.chat?.type!=='private'||m.from?.is_bot!==false||!positive(m.from.id)||
      m.from.id!==m.chat.id||String(m.from.id)===tenant||m.sender_chat||m.via_bot||m.edit_date||
      !positive(m.message_id)||!positive(m.date))return;
  const createdAt=m.date*1000,now=Date.now();
  if(createdAt<now-ttl||createdAt>now+60000)return;
  const content=expandLinks(m).replaceAll(token,'[redacted]').trim();
  if(/^\/[a-z\d_]+(?:@[\w]+)?(?:\s|$)/i.test(content))return;
  const files=[];
  const photo=Array.isArray(m.photo)&&m.photo.length;
  const resource=m.document??(photo?m.photo.at(-1):null);
  let unsupported=!!(m.audio||m.voice||m.video||m.video_note||m.sticker||m.animation||m.contact||m.location||m.poll||m.dice);
  if(resource && !unsupported){
    if(fileId(resource.file_id) && !(resource.file_size>fileLimit)){
      const name=leaf(resource.file_name,tHost(photo?'im.telegramImage':'im.telegramFile')).replaceAll(token,'[redacted]');
      files.push({key:resource.file_id,name});
    }else unsupported=true;
  }
  if(!files.length&&!content&&!unsupported)return; // service messages
  const chat=String(m.chat.id),messageId=String(m.message_id);
  return {id:chat+':'+messageId,messageId,tenant,open:chat,chat,createdAt,content,files,unsupported};
}

export async function openGateway(input){
  const options={...input,credentials:{...input.credentials}};
  const {accountId,credentials,signal,receive,state,loadCursor,saveCursor}=options;
  const bot=client(options);
  const verify=()=>verifyAccount(options,bot.identity);
  await verify();
  let ready=true;
  let cursor;
  try{cursor=loadCursor?.();}catch{throw failure('storage');}
  async function poll(){
    let failures=0,online=false;
    while(!signal.aborted){
      try{
        if(!ready)await verify();
        ready=true;
        // Telegram can randomize update IDs after a week of silence. Never
        // refresh the receipt age on empty polls, including after a reboot.
        const age=Date.now()-cursor?.at;
        const offset=positive(cursor?.offset)&&age>=0&&age<ttl?cursor.offset:0;
        const updates=await bot.api('getUpdates',{offset,limit:100,timeout:online?25:0,allowed_updates:['message']});
        running(signal);
        if(!Array.isArray(updates))throw network();
        let next=offset;
        for(const update of updates){
          running(signal);
          const id=update?.update_id;
          if(!Number.isSafeInteger(id)||id<0||!Number.isSafeInteger(id+1))throw network();
          if(id<next)continue;
          const message=messageOf(update,accountId,credentials.botToken);
          const saved={offset:id+1,at:Date.now()};
          // receive is the durable inbox boundary. A thrown write must
          // prevent the next offset from acknowledging this message.
          try{
            if(message)receive(message);
            running(signal);
            saveCursor?.(saved);
          }catch{throw network();}
          cursor=saved;
          next=saved.offset;
        }
        if(!online)state('online');
        online=true;
        failures=0;
        if(!updates.length)await delay(100,null,{signal,ref:false});
      }catch(error){
        if(signal.aborted)return;
        online=ready=false;
        if(!transient(error)){state('error',error.code);return;}
        state('reconnecting');
        await retry(signal,failures++,error);
      }
    }
  }
  void poll().catch(()=>{if(!signal.aborted)state('error','network');});
  function checked(method){
    return async (...args)=>{
      running(signal);
      if(!ready)throw network();
      return method(...args);
    };
  }
  return {send:checked(bot.send),download:checked(bot.download)};
}
