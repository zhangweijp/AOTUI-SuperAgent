import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {session,appId,secret} from './fixtures/feishu-session.mjs';
import {until} from './fixtures/real-host.mjs';
import {normalize,split} from '../src/im/messages.mjs';

test('Hermes language fallback, link, mention and scalar boundaries',()=>{
  const post=data=>normalize({message_type:'post',content:JSON.stringify(data)}).content;
  assert.equal(post({zh_cn:{title:'Title',content:[[{tag:'text',text:'hello '}],[{tag:'a',text:'doc',href:'https://example.com'}]]}}),
    'Title\nhello\n[doc](https://example.com)');
  assert.equal(post({fr_fr:{title:'Subject',content:[[{tag:'text',text:'bonjour'}]]}}),'Subject\nbonjour');
  assert.equal(post({content:[[{tag:'at',user_name:'Alice'},{tag:'text',text:' please check'}]]}),'@Alice please check');
  const input='🌲飞书'.repeat(8000);
  assert.equal(split(input).join(''),input);
  assert.ok(split(input).every(p=>Buffer.byteLength(p)<=12000 && p.isWellFormed()));
});

test('real daemon, loopback WSClient and Office route only new committed Chief replies', {timeout:70000}, async t=>{
  const h=await session();
  const {chief}=h.model;
  const items=async()=>(await h.chat()).items;
  const received=text=>until(items,rows=>rows.some(m=>m.content===text&&m.dispatchState==='host_accepted'),'accepted '+text);
  async function reply(text) {
    if (!(await chief.take()).hasView('Conversation','Owner')) await chief.open('Home','Owner');
    await chief.step('Conversation','send_message',()=>({operation_key:text,content:text,request_attention:false}),{name:'Owner'});
  }
  try {
    assert.equal((await h.status()).connection,'off');
    await h.chat({content:'伪造',channel:'feishu'}).then(()=>assert.fail('spoof accepted'),e=>assert.match(e.message,/VALIDATION_ERROR/));
    await h.chat({content:'桌面 A'});
    await chief.demand('Owner');
    await reply('回复 a');
    await h.change('save',{appId,secret});
    await h.online();
    const other=await h.company('小溪');
    await h.api(other+'feishu',{revision:0,action:'save',appId,secret},400);
    await h.incoming('unknown','陌生人');
    assert.equal((await h.status()).bound,false);
    await h.pair();
    await h.reconnect();
    for (const opt of [{user:'ou_other'},{sender:'app'},{chat_type:'group'},{tenant:'elsewhere'},{app:'cli_wrong'},{chat_id:'oc_other'}])
      await h.incoming('bad','忽略',opt);
    await h.incoming('B','飞书 B');
    await h.incoming('B','飞书 B');
    await received('飞书 B');
    await chief.step('Home','search',()=>({query:'Owner',entity_types:['dm']}));
    const wire=JSON.stringify((await chief.take()).wire);
    assert.match(wire,/飞书 B/);
    assert.match(wire,/桌面 A/);
    assert.doesNotMatch(wire,/ou_bound|oc_bound|mock-only|fixture-secret|FS-[\dA-F]{10}/);
    h.command({type:'failSend',code:99991400});
    await reply('回复 b1');
    await items();
    await reply('回复 b2');
    await h.chat({content:'桌面 C'});
    await received('桌面 C');
    await chief.step('Home','search',()=>({query:'Owner',entity_types:['dm']}));
    await reply('回复 c');
    await chief.finish();
    await until(()=>h.sent,x=>x.length>=3,'outgoing');
    const rows=await items();
    assert.deepEqual(rows.map(m=>m.content),['桌面 A','回复 a','飞书 B','回复 b1','回复 b2','桌面 C','回复 c']);
    assert.equal(new Set(rows.map(m=>m.conversationId)).size,1);
    assert.deepEqual(rows.filter(m=>m.channel==='feishu').map(m=>m.content),['飞书 B','回复 b1','回复 b2']);
    assert.deepEqual(h.sent.map(m=>m.text),['回复 b1','回复 b1','回复 b2']);
    assert.equal(h.sent[0].uuid,h.sent[1].uuid);
    assert.ok(h.sent.every(m=>m.receive_id==='ou_bound'));
    await h.restart();
    await h.incoming('B','飞书 B');
    await delay(300);
    assert.equal((await items()).length,7);
    assert.equal(h.sent.length,3);
  } catch(e){ t.diagnostic(h.model.trace.join(', ')); throw e; }
  finally {await h.close();}
});

test('paused Chief receives rich text and attachments, restart, permanent failure, retry and rebind', {timeout:65000},async t=>{
  const h=await session();
  const {chief}=h.model;
  try {
    await h.control('pause');
    await h.change('save',{appId,secret});await h.online();
    const {code}=await h.change('pair');
    await h.incoming('code',code);
    const pending=await h.status();
    assert.ok(pending.requestedAt);
    assert.doesNotMatch(JSON.stringify(pending),/FS-|ou_|fixture-secret|oc_bound|cli_/);
    await h.change('confirm',{requestedAt:pending.requestedAt-1},400);
    await h.change('confirm',{requestedAt:pending.requestedAt});
    await h.incoming('replay',code);
    await h.incoming('post','',{message_type:'post',content:JSON.stringify({zh_cn:{title:'松林',
      content:[[{tag:'text',text:'核对附件'},{tag:'img',image_key:'img_v3_demo'}]]}})});
    await h.incoming('file','',{message_type:'file',content:JSON.stringify({file_key:'file_v3_demo',file_name:'材料.txt'})});
    const rows=(await until(h.chat,p=>p.items.length===2,'two attachments')).items;
    assert.deepEqual(rows.map(m=>m.attachments[0].bytes),[13,13]);
    assert.equal(rows[0].content,'松林\n核对附件');
    assert.equal(rows[1].attachments[0].name,'材料.txt');
    assert.equal(h.model.trace.length,0);
    await h.restart();
    await h.control('resume');
    await chief.demand('Owner');
    await chief.open('Home','Owner');
    h.command({type:'failSend',code:230001});
    const send=key=>chief.step('Conversation','send_message',()=>({operation_key:key,content:key,request_attention:false}),{name:'Owner'});
    await send('第一次');
    await until(h.status,s=>s.failed,'permanent failure');
    assert.equal((await h.chat()).items.at(-1).content,'第一次');
    const calls=h.model.trace.length;
    await h.change('retry');
    await until(()=>h.sent,x=>x.length===2,'retry');
    assert.equal(h.sent[0].uuid,h.sent[1].uuid);
    assert.equal(h.model.trace.length,calls);
    h.command({type:'failSend',code:230001});
    await send('不再发送');
    await until(h.status,s=>s.failed,'failure before revocation');
    await h.change('unbind');await h.online();await h.pair('ou_new');
    await h.incoming('old','来自旧账号');
    await send('尚无新输入');
    await h.incoming('new','来自新账号',{user:'ou_new'});
    await until(h.chat,p=>p.items.at(-1).dispatchState==='host_accepted','new owner');
    await chief.step('Home','search',()=>({query:'Owner',entity_types:['dm']}));
    await send('仅新账号');
    await chief.finish();
    await until(()=>h.sent,x=>x.length>=4,'new delivery');
    assert.deepEqual(h.sent.map(o=>o.text),['第一次','第一次','不再发送','仅新账号']);
    assert.equal(h.sent.at(-1).receive_id,'ou_new');
    assert.ok(!(await h.chat()).items.some(m=>m.content==='来自旧账号'));
    await h.change('disable');
    assert.equal((await h.status()).bound,false);
  } catch(error) {t.diagnostic(h.model.trace.join(', '));throw error;}
  finally {await h.close();}
});

test('invalid credentials and unreadable attachments leave the desktop usable', {timeout:35000},async()=>{
  const h=await session();
  try {
    await h.control('pause');
    await h.change('save',{appId,secret:'invalid-fixture'});
    await until(h.status,s=>s.connection==='error','authentication rejected');
    await h.chat({content:'仍然可以在桌面发送'});
    await h.change('save',{appId,secret});
    await h.online();
    const stale=await h.change('pair');
    await h.change('pair');
    await h.incoming('stale',stale.code);
    assert.equal((await h.status()).requestedAt,undefined);
    await h.pair();
    await h.incoming('denied','',{message_type:'file',content:JSON.stringify({file_key:'unavailable',file_name:'材料.txt'})});
    await until(()=>h.sent,x=>x.length===1,'attachment failure notice');
    assert.match(h.sent[0].text,/附件未送达/);
    assert.deepEqual((await h.chat()).items.map(m=>m.content),['仍然可以在桌面发送']);
    assert.equal(h.model.trace.length,0);
    await h.change('disable');
    await h.change('reconnect');await h.online();
    await h.incoming('old','上一次的账号');
    assert.equal((await h.chat()).items.length,1);
    assert.equal((await h.status()).bound,false);
  } finally {await h.close();}
});

test('Feishu resolves only its origin, sharing one remote-DNS SOCKS agent for HTTP and WS',async t=>{
  const {openGateway}=await import('../src/im/gateway.mjs');
  const sdk=await import('@larksuiteoapi/node-sdk');
  const controller=new AbortController();
  const origins=[];
  let wsAgent;
  t.mock.method(sdk.WSClient.prototype,'start',async function(){wsAgent=this.agent;});
  t.mock.method(sdk.defaultHttpInstance,'request',async config=>{
    assert.equal(config.httpsAgent,wsAgent);
    assert.equal(config.proxy,false);
    if(config.url.endsWith('/internal'))return {tenant_access_token:'local-test',expire:3600};
    return {code:0};
  });
  try {
    const gw=await openGateway({appId,appSecret:secret,signal:controller.signal,receive:()=>{},state:()=>{},
      resolveProxy:async origin=>{origins.push(origin);return 'socks5://127.0.0.1:1080';}});
    assert.deepEqual(origins,['https://open.feishu.cn']);
    assert.equal(wsAgent.shouldLookup,false);
    await gw.send('ou_fixture','回环验收','fixture-message');
  } finally {controller.abort();}
});
