import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {inspect} from 'node:util';
import {mockChannels} from './fixtures/slack-telegram.mjs';
import {identify,openGateway,split,transient} from '../src/im/telegram.mjs';

const credentials={botToken:'123456:fake'};
const accountId='123456';
async function until(predicate,description){
  for(let i=0;i<400;i++){if(predicate())return;await delay(10);}
  assert.fail(description);
}
async function setup(t,respond){
  const mock=await mockChannels({respond}),states=[],events=[],cursors=[],controllers=[];
  t.after(async()=>{for(const controller of controllers)controller.abort();await mock.close();});
  const start=async(options={})=>{
    const controller=new AbortController();
    controllers.push(controller);
    const gateway=await openGateway({credentials,signal:controller.signal,accountId,
      state:(...args)=>states.push(args),receive:e=>events.push(e),
      loadCursor:()=>cursors.at(-1),saveCursor:value=>cursors.push(value),...options});
    return {controller,gateway};
  };
  return {mock,start,states,events,cursors};
}

test('Telegram private humans only, ordered IDs in the same second, safe plain text and long polling',async t=>{
  const {mock,start,events,states,cursors}=await setup(t);
  const origins=[];
  const {gateway}=await start({resolveProxy:async url=>{origins.push(url);}});
  await until(()=>states.length,'connected');
  assert.equal(states[0][0],'online');
  const now=Math.floor(Date.now()/1000)*1000;
  mock.update({update_id:0,edited_message:{message_id:1}});
  mock.update({update_id:1,channel_post:{}});
  let id=2;
  for(const message of [{chat:{id:-1,type:'group'}},{chat:{id:456,type:'channel'}},{chat:{id:456,type:'supergroup'}},
    {chat:{id:455,type:'private'}},{from:{id:456,is_bot:true}},{via_bot:{}},{sender_chat:{}},
    {date:1},{date:now/1000+3600},{text:'/approve 42'},{text:'/start@sample_bot'}])
    mock.telegram('ignore',{id:id++,message});
  const first=id;
  mock.telegram('TG-1122334455',{id:id++,createdAt:now});
  mock.telegram('你好 👨‍💻',{id:id++,createdAt:now});
  await until(()=>cursors.at(-1)?.offset===id,'cursor on committed input');
  assert.deepEqual(events.map(e=>[e.id,e.messageId,e.createdAt,e.content]),[
    ['456:'+first,String(first),now,'TG-1122334455'],['456:'+(first+1),String(first+1),now,'你好 👨‍💻']]);
  assert.ok(events.every(e=>e.open==='456'&&e.chat==='456'&&e.tenant===accountId&&!e.unsupported&&!e.files.length));
  const text='@example <b>正文</b> https://example.org/a';
  await gateway.send('456',text,'not-used-by-bot-api');
  assert.deepEqual(mock.requests.find(r=>r.method==='sendMessage').body,{chat_id:'456',text,link_preview_options:{is_disabled:true}});
  assert.ok(origins.every(x=>x==='https://api.telegram.org'));
  assert.ok(mock.requests.every(r=>!r.headers.authorization));
  assert.ok(mock.requests.some(r=>r.method==='getUpdates' && r.body.timeout===25 && r.body.offset===id));
  await assert.rejects(gateway.send('-1','test'),{code:'recipient'});
});

test('webhook and polling conflicts never trigger deletion, a forced poll or another reconnect',async t=>{
  let conflict=false;
  const {mock,states,start}=await setup(t,({method})=>{
    if(!conflict&&method==='getWebhookInfo')return {body:{ok:true,result:{url:'https://private.invalid/123456:fake'}}};
    if(method==='getUpdates')return {status:409,body:{error_code:409,description:'123456:fake'}};
  });
  await assert.rejects(identify({credentials}),{code:'webhook'});
  assert.deepEqual(mock.requests.map(r=>r.method),['getMe','getWebhookInfo']);
  conflict=true;
  await assert.rejects(start({accountId:'789'}),{code:'account'});
  await start();
  await until(()=>states.length,'poll conflict');
  assert.deepEqual(states,[['error','conflict']]);
  await delay(650);
  assert.equal(mock.requests.filter(r=>r.method==='getUpdates').length,1);
  assert.ok(mock.requests.every(r=>r.method!=='deleteWebhook'));
});

test('an input error leaves its offset unconfirmed; a persisted cursor survives shutdown and expires after 24h',async t=>{
  const {mock,start,cursors,states}=await setup(t);
  const observed=[];
  mock.telegram('one',{id:200});
  mock.telegram('two',{id:201});
  const first=await start({receive:e=>{
    observed.push(e.id);
    if(observed.length===2)throw Error('simulated storage failure');
  }});
  await until(()=>states.some(([s])=>s==='reconnecting'),'decline failed input');
  assert.equal(cursors.at(-1).offset,201);
  await until(()=>cursors.at(-1).offset===202,'retry the uncommitted input');
  assert.deepEqual(observed,['456:200','456:201','456:201']);
  assert.deepEqual(mock.requests.filter(r=>r.method==='getUpdates').slice(0,2).map(r=>r.body.offset),[0,201]);
  first.controller.abort();
  const previous=mock.requests.length;
  const second=await start();
  await until(()=>mock.requests.slice(previous).some(r=>r.method==='getUpdates'),'reopen');
  assert.equal(mock.requests.slice(previous).find(r=>r.method==='getUpdates').body.offset,202);
  second.controller.abort();
  cursors.at(-1).at=Date.now()-8*86400000;
  mock.telegram('random reset',{id:7});
  const reset=[];
  await start({receive:e=>reset.push(e.id)});
  await until(()=>reset.length,'new smaller ID accepted');
  assert.deepEqual(reset,['456:7']);
});

test('Telegram 429 observes retry_after on polling and send; ambiguous delivery is never silently retried',async t=>{
  const times=[];
  const responses=[{status:429,body:{ok:false,parameters:{retry_after:8}}},{drop:true},
    {status:400,body:{ok:false,description:'secret 123456:fake'}},{status:502,body:{ok:false}}];
  const {mock,start,states}=await setup(t,({method})=>{
    if(method==='getUpdates'&&times.push(Date.now())===1)return {status:429,body:{ok:false,parameters:{retry_after:1}}};
    if(method==='sendMessage')return responses.shift();
  });
  const {gateway}=await start();
  await until(()=>states.some(([s])=>s==='online'),'recover from 429');
  assert.ok(times[1]-times[0]>=990);
  assert.deepEqual(states.slice(0,2),[['reconnecting'],['online']]);
  for(const [retry,unknown] of [[true,false],[false,true],[false,false],[false,true]]){
    await assert.rejects(gateway.send('456','hello'),error=>{
      assert.equal(transient(error),retry);
      if(retry)assert.equal(error.retryAfterMs,8000);
      assert.equal(!!error.unknown,unknown);
      assert.doesNotMatch(inspect(error,{showHidden:true}),/123456:fake|secret|api.telegram.org/);return true;
    });
  }
  assert.equal(mock.requests.filter(r=>r.method==='sendMessage').length,4);
});

test('Telegram files use getFile and a bounded API download, never an arbitrary redirect or path',async t=>{
  let override;
  const {mock,events,start}=await setup(t,({method})=>{
    if(method==='getFile'&&override)return {body:{ok:true,result:{file_id:'doc',file_path:override}}};
    if(method==='redirect.txt')return {status:302,headers:{location:'https://example.invalid/file'},body:{}};
  });
  const {gateway}=await start();
  mock.telegram(undefined,{message:{caption:'报告',document:{file_id:'doc',file_name:'../报告.txt',file_size:5}}});
  mock.telegram(undefined,{message:{photo:[{file_id:'small'},{file_id:'large'}]}});
  mock.telegram(undefined,{message:{document:{file_id:'big',file_size:20971521}}});
  mock.telegram(undefined,{message:{voice:{file_id:'audio'}}});
  await until(()=>events.length===4,'attachments delivered');
  assert.equal(events[0].content,'报告');
  const [file]=events[0].files;
  const result=await gateway.download(events[0].id,file);
  assert.equal(result.name,'报告.txt');assert.equal(await result.text(),'hello');
  assert.equal(events[1].files[0].key,'large');
  assert.ok(events[2].unsupported&&events[3].unsupported);
  assert.doesNotMatch(JSON.stringify(events),/123456:fake/);
  const count=mock.requests.filter(r=>r.url.startsWith('/file/')).length;
  for(override of ['https://private.invalid/a','/doc/a','doc/../file','doc/%2e%2e/b','a/file?secret','a/b\\c']){
    await assert.rejects(gateway.download('1',file),{code:'file'});
  }
  assert.equal(mock.requests.filter(r=>r.url.startsWith('/file/')).length,count);
  override='doc/redirect.txt';
  await assert.rejects(gateway.download('1',file),{code:'redirect'});
});

test('aborting long poll stops callbacks and retries, including delayed proxy lookup',async t=>{
  const {mock,start,events}=await setup(t);
  const {controller,gateway}=await start();
  await until(()=>mock.requests.some(r=>r.body.timeout===25),'poll started');
  controller.abort();
  mock.telegram('after stop');
  const before=mock.requests.length;
  await delay(650);
  assert.equal(mock.requests.length,before);assert.equal(events.length,0);
  await assert.rejects(gateway.send('456','no'),{code:'stopped'});
  const stop=new AbortController();
  const pending=identify({credentials,resolveProxy:()=>new Promise(()=>{}),signal:stop.signal});
  stop.abort();
  await assert.rejects(pending);
});

test('long plain messages keep links and whole emoji inside 4096 UTF-16 units',()=>{
  const link='https://example.org/中文?x=1';
  const text='一'.repeat(4095)+' '+link+' '+('👨‍👩‍👧‍👦'.repeat(500));
  const parts=split(text);
  assert.ok(parts.every(p=>p.length<=4096&&p.isWellFormed()&&!p.startsWith('\u200d')));
  assert.equal(parts.join(''),text);assert.ok(parts.includes(link+' ')||parts.some(p=>p.includes(link)));
  assert.deepEqual(split(''),[]);
});

test('Telegram inline URLs honor UTF-16 anchors; hidden identity and token paths never enter content',async t=>{
  const {mock,start,events}=await setup(t);
  await start();
  mock.telegram('🪴文档 小组 123456:fake',{message:{entities:[
    {type:'text_link',offset:2,length:2,url:'https://example.org/help'},
    {type:'text_link',offset:5,length:2,url:'tg://user?id=123'},
    {type:'text_link',offset:0,length:1,url:'https://broken.invalid/'},
    {type:'text_link',offset:0,length:2,url:'https://user:password@broken.invalid/'},
  ]}});
  await until(()=>events.length,'link message');
  assert.equal(events[0].content,'🪴文档 (https://example.org/help) 小组 [redacted]');
});

test('a cursor write failure cannot move the Telegram acknowledgement ahead of the inbox',async t=>{
  const {mock,start,states}=await setup(t);
  const accepted=new Set(),observed=[];
  let failures=0;
  mock.telegram('committed',{id:41});
  await start({receive:e=>{observed.push(e.id);accepted.add(e.id);},saveCursor(){if(!failures++)throw Error('disk');}});
  await until(()=>states.some(([s])=>s==='online'),'redelivery after local cursor failure');
  assert.deepEqual(observed,['456:41','456:41']);assert.equal(accepted.size,1);
  assert.deepEqual(mock.requests.filter(r=>r.method==='getUpdates').slice(0,2).map(r=>r.body.offset),[0,0]);
});
