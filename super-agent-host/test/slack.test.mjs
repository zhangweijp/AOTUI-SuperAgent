import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {inspect} from 'node:util';
import {mockChannels} from './fixtures/slack-telegram.mjs';
import {identify,openGateway,split,transient} from '../src/im/slack.mjs';

const credentials={appToken:'xapp-1-fake',botToken:'xoxb-test'};
const accountId='T001:UBOT';
async function until(predicate,description){
  for(let i=0;i<400;i++){if(predicate())return;await delay(10);}
  assert.fail(description);
}
async function setup(t,extra={},options={}){
  const mock=await mockChannels(extra),controller=new AbortController(),events=[],states=[];
  t.after(async()=>{controller.abort();await mock.close();});
  const input={credentials,accountId,signal:controller.signal,receive:e=>events.push(e),state:(...args)=>states.push(args),...options};
  const gateway=await openGateway(input);
  const online=()=>states.filter(([state])=>state==='online').length;
  await until(online,'Slack online');
  return {mock,controller,events,states,gateway,online};
}

test('Socket Mode binds bot and app tokens, accepts only human workspace DMs and posts plain text',async t=>{
  const origins=[];
  const {mock,events,gateway}=await setup(t,{}, {resolveProxy:async url=>{origins.push(url);}});
  assert.deepEqual(origins,['https://slack.com','https://slack.com','https://wss.slack.com']);
  assert.deepEqual(mock.requests.map(r=>[r.method,r.headers.authorization]),[
    ['auth.test','Bearer xoxb-test'],['apps.connections.open','Bearer xapp-1-fake']]);
  for(const event of [{user:'UBOT'},{channel_type:'channel'},{channel:'C100'},{channel_type:'mpim'},
    {bot_id:'B009'},{subtype:'bot_message'},{bot_profile:{id:'B009'}},{app_id:'A002'},{user_profile:{is_bot:true}},
    {subtype:'message_changed'},{edited:{ts:'123'}},{subtype:'message_deleted'},{user_team:'T002'},{ts:'bad'}])
    mock.slack('ignore',{event});
  for(const payload of [{team_id:'T002'},{api_app_id:'A002'},{is_ext_shared_channel:true},
    {authorizations:[{team_id:'T001',is_bot:true,user_id:'UOTHER'}]}])mock.slack('ignore',{payload});
  mock.slack('/approve task');
  const createdAt=Date.now();
  mock.slack('你好 <@U001|alice> <!here> <https://example.org/a|网页> &amp; 👩‍💻',{createdAt,id:'EvHello'});
  await until(()=>mock.acks.length===20,'ack all envelopes');
  assert.deepEqual(events,[{id:'EvHello',tenant:'T001',open:'U001',chat:'D001',createdAt,
    content:'你好 [用户] [提及] 网页 https://example.org/a & 👩‍💻',files:[],unsupported:false}]);
  const text='<!channel> <@U001> https://example.org/你好';
  await gateway.send('D001',text,'stable-id');
  assert.deepEqual(mock.requests.at(-1).body,{channel:'D001',text,client_msg_id:'stable-id',mrkdwn:false,
    parse:'none',link_names:false,unfurl_links:false,unfurl_media:false});
  await assert.rejects(gateway.send('C001',text,'other'),{code:'recipient'});
  assert.equal(mock.sent.length,1);
});

test('uncommitted receives are not acknowledged; reconnect dedup uses event_id across envelopes',async t=>{
  let count=0;
  const {mock,controller,online,states}=await setup(t,{}, {receive(){if(++count===1)throw Error('storage');}});
  mock.slack('test',{id:'EvFixed'});
  await until(()=>online()===2,'recover after local failure');
  assert.deepEqual(mock.acks,[]);
  mock.slack('test',{id:'EvFixed'});
  await until(()=>mock.acks.length===1,'ack after durable write');
  mock.frame({type:'disconnect',reason:'refresh_requested'});
  await until(()=>online()===3,'refresh socket');
  mock.slack('test',{id:'EvFixed'});
  await until(()=>mock.acks.length===2,'ack replay');
  assert.deepEqual(mock.acks,[{envelope_id:'env-2'},{envelope_id:'env-3'}]);
  assert.equal(count,2);
  assert.ok(states.some(([s])=>s==='reconnecting'));
  const requests=mock.requests.length;
  controller.abort();
  await until(()=>!mock.ws.clients.size,'socket closed');
  await delay(600);
  assert.equal(mock.requests.length,requests);
});

test('auth mismatch and invalid credentials fail before socket startup, without exposing either token',async t=>{
  const mock=await mockChannels();
  t.after(()=>mock.close());
  const signal=new AbortController().signal;
  assert.equal(await identify({credentials,signal}),accountId);
  await assert.rejects(openGateway({accountId:'T002:UBOT',credentials,signal}),{code:'account'});
  await assert.rejects(identify({credentials:{...credentials,botToken:'xapp-1-fake'},signal}),{code:'auth'});
  assert.ok(mock.requests.every(r=>r.method==='auth.test'));
});

test('Slack limits cooldown, distinguishes uncertain sends and keeps secrets out of errors',async t=>{
  const answers=[{status:429,headers:{'retry-after':'7'},body:{ok:false}},
    {body:{ok:false,error:'missing_scope'}},{drop:true},{status:503,body:{}},{body:{ok:true}}];
  const {gateway}=await setup(t,{respond:({method})=>method==='chat.postMessage'?answers.shift():undefined});
  for(const [retry,unknown,seconds] of [[true,false,7],[false,false],[false,true],[false,true],[false,true]]){
    await assert.rejects(gateway.send('D001','hello','stable'),err=>{
      assert.equal(transient(err),retry);assert.equal(!!err.unknown,unknown);
      if(seconds)assert.equal(err.retryAfterMs,seconds*1000);
      assert.doesNotMatch(inspect(err,{showHidden:true}),/xoxb-|xapp-|Bearer|ticket=/);return true;
    });
  }
});

test('Slack file routes use the original team and file ID, reject auth redirects, path rewrites and oversize',async t=>{
  const {mock,events,gateway}=await setup(t,{respond:({url})=>{
    if(url.endsWith('redirect'))return {status:302,headers:{location:'https://example.invalid/'},body:{}};
    if(url.endsWith('oversize'))return {headers:{'content-length':String(21*1024*1024)},body:Buffer.alloc(0)};
    if(url.endsWith('signin'))return {headers:{'content-type':'text/html; charset=utf-8'},body:Buffer.from('login')};
  }});
  const root='https://files.slack.com/files-pri/T001-F001/';
  const file={id:'F001',name:'../报告.txt',url_private_download:root+'download/test.txt?ticket=private'};
  mock.slack('附件',{event:{subtype:'file_share',files:[file,{id:'F002',is_external:true}]}});
  await until(()=>events.length,'file delivery');
  const [resource]=events[0].files;
  assert.equal(resource.name,'报告.txt');assert.equal(events[0].unsupported,true);
  assert.doesNotMatch(JSON.stringify(resource),/ticket|private|xoxb/);
  const attachment=await gateway.download('Ev1',resource);
  assert.ok(attachment instanceof File);assert.equal(await attachment.text(),'hello');
  assert.equal(mock.requests.at(-1).headers.authorization,'Bearer xoxb-test');
  // Ported from Hermes tests/gateway/test_slack_download_ssrf.py.
  const count=mock.requests.length;
  for(const url of ['https://slack.com/api/chat.postMessage','https://files.slack.com//api/auth.test',
    root+'..;/..;/api/auth.test',root+'../../api/auth.test',root+'%2e%2e/%2e%2e/api/auth.test',
    root+'x%5c..%5capi',root+'%252e%252e/api',root.replace('T001','T009')+'x',root.replace('F001','F009')+'x',
    'https://files.slack.com.evil.example.com/files-pri/T001-F001/a',root.replace('https:','http:')+'x'])
    await assert.rejects(gateway.download('Ev1',{...resource,url}),{code:'file'});
  assert.equal(mock.requests.length,count);
  for(const [last,code] of [['redirect','redirect'],['oversize','size'],['signin','file']])
    await assert.rejects(gateway.download('Ev1',{...resource,url:root+last}),{code});
  assert.equal(mock.requests.length,count+3);
});

test('Slack chunks preserve Chinese, emoji and links',()=>{
  const link='https://example.com/page?lang=zh';
  const body='测试'.repeat(1998)+' '+link+' '+'👩‍💻'.repeat(2000);
  const parts=split(body);
  assert.equal(parts.join(''),body);assert.ok(parts.every(p=>p.length<=4000&&p.isWellFormed()));
  assert.ok(parts.some(p=>p.includes(link)));
});

test('first auth respects Retry-After; reconnect with a different bot cannot open another socket or send',async t=>{
  const times=[];
  const {mock,states,gateway}=await setup(t,{respond:({method})=>{
    if(method!=='auth.test')return;
    times.push(Date.now());
    if(times.length===1)return {status:429,headers:{'retry-after':'1'},body:{}};
    if(times.length===3)return {body:{ok:true,team_id:'T001',user_id:'UOTHER',bot_id:'B002'}};
  }});
  assert.ok(times[1]-times[0]>=990);
  mock.frame({type:'disconnect',reason:'refresh_requested'});
  await until(()=>states.some(([state])=>state==='error'),'reconnect identity check');
  assert.deepEqual(states.at(-1),['error','account']);
  await assert.rejects(gateway.send('D001','replay','id'));
  assert.equal(mock.sent.length,0);
  assert.equal(mock.requests.filter(r=>r.method==='apps.connections.open').length,1);
});

test('Slack rejects an untrusted socket URL without opening or resolving its destination',async t=>{
  const mock=await mockChannels({respond:({method})=>method==='apps.connections.open'?
    {body:{ok:true,url:'wss://outside.invalid/test?ticket=private'}}:undefined});
  const controller=new AbortController(),origins=[],states=[];
  t.after(async()=>{controller.abort();await mock.close();});
  await openGateway({credentials,signal:controller.signal,accountId,resolveProxy:url=>{origins.push(url);},
    receive:()=>assert.fail('unexpected message'),state:(...args)=>states.push(args)});
  await until(()=>states.length,'socket refused');
  assert.deepEqual(states,[['error','auth']]);
  assert.deepEqual(origins,['https://slack.com','https://slack.com']);
});

test('a newline between two full-sized messages does not become an empty send',()=>{
  const text='甲'.repeat(4000)+'\n'+'乙'.repeat(4000);
  const parts=split(text);
  assert.ok(parts.every(part=>part.trim().length>0&&part.length<=4000));
  assert.equal(parts.join(''),text);
  assert.deepEqual(split('   '),[]);
});
