import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {until} from './fixtures/real-host.mjs';
import {channelsSession,credentials} from './fixtures/channels-session.mjs';

const channels = ['feishu','slack','telegram'];
const privateData=/xapp-1-fake|xoxb-test|123456:fake|fixture-secret|ou_bound|oc_bound|T001|UBOT|U001|D001|(?:TG|SL|FS)-[\dA-F]{10}/;
function loop(h) {
  const {chief}=h.model;
  async function reply(content,key=content) {
    if (!(await chief.take()).hasView('Conversation','Owner')) await chief.open('Home','Owner');
    await chief.step('Conversation','send_message',()=>({operation_key:key,content,request_attention:false}),{name:'Owner'});
  }
  async function follow(platform,text,id) {
    const current=await chief.take();
    if (platform) await h.inject(platform,text,{id});
    else await h.chat({content:text});
    await until(h.chat,p=>p.items.some(m=>m.content===text && m.dispatchState==='host_accepted'),'committed and handed to Host');
    assert.ok(!JSON.stringify(current.wire).includes(text));
    await chief.step('Home','search',()=>({query:'Owner',entity_types:['dm']}));
    const packet=await chief.take();
    const wire=JSON.stringify(packet.wire);
    assert.ok(wire.includes(text));
    assert.ok(wire.includes('桌面 A'));
    assert.equal(packet.notes.length,1);
    assert.doesNotMatch(wire,privateData);
  }
  return {reply,follow,chief};
}

test('four origins, one uninterrupted Office loop, durable exclusive destinations', {timeout:70000},async t=>{
  const h=await channelsSession();
  const {chief,reply,follow}=loop(h);
  try {
    await h.chat({content:'桌面 A'});
    await chief.demand('Owner');
    await reply('回复 a');
    const codes=[];
    for(const platform of channels) codes.push(await h.enable(platform));
    for(const p of channels) {
      assert.doesNotMatch(JSON.stringify(await h.state(p)),privateData);
      for(const code of codes) await h.inject(p,code);
    }
    await follow('feishu','飞书 B','b');
    await reply('回复 b');
    await follow('slack','Slack C','EvC');
    await h.inject('feishu','飞书 B',{id:'b'});
    await h.inject('slack','Slack C',{id:'EvC'});
    await h.chat();
    await h.state('telegram');
    await reply('回复 c1');
    await until(()=>h.sent,rows=>rows.some(m=>m.text==='回复 c1'),'Slack first');
    h.command({type:'fault',method:'chat.postMessage',kind:'rate'});
    await reply('回复 c2');
    await follow('telegram','Telegram D',100);
    assert.ok(!h.sent.some(m=>m.text==='回复 c2'));
    await reply('回复 d');
    await follow(null,'桌面 E');
    await reply('回复 e');
    await chief.finish();
    await until(()=>h.api(h.base+'governance/host'),x=>!x.capacity.activeRuns,'idle');
    await until(()=>h.sent,s=>s.length>=4,'four external replies');
    const verify=async()=>{
      const {items}=await h.chat();
      assert.equal(new Set(items.map(m=>m.conversationId)).size,1);
      assert.deepEqual(items.map(m=>m.content),['桌面 A','回复 a','飞书 B','回复 b','Slack C','回复 c1','回复 c2','Telegram D','回复 d','桌面 E','回复 e']);
      assert.deepEqual(items.map(m=>m.channel??'desktop'),['desktop','desktop','feishu','feishu','slack','slack','slack','telegram','telegram','desktop','desktop']);
      assert.deepEqual(h.sent.map(m=>[m.platform??'feishu',m.text,m.chat??m.receive_id]),[
        ['feishu','回复 b','ou_bound'],['slack','回复 c1','D001'],['telegram','回复 d','456'],['slack','回复 c2','D001']]);
    };
    await verify();
    await h.restart();
    await Promise.all(channels.map(h.online));
    await h.inject('slack','Slack C',{id:'EvC'});
    await h.inject('telegram','Telegram D',{id:100});
    await h.inject('feishu','飞书 B',{id:'b'});
    await delay(400);
    await verify();
    await h.stop();
    const db=new DatabaseSync(join(h.root,'host.sqlite'),{readOnly:true});
    try {
      const requests=db.prepare('SELECT sessionId,status FROM modelRequests').all();
      assert.ok(requests.length>=10);
      assert.equal(new Set(requests.map(m=>m.sessionId)).size,1);
      assert.ok(requests.every(m=>m.status==='accepted'));
      t.diagnostic(requests.length+' model requests, one session, 11 messages, 4 private replies');
    } finally {db.close();}
  } catch(error) { t.diagnostic(h.model.trace.join(', '));throw error; }
  finally {await h.close();}
});

test('cross-workspace identity, stale pairing, disabled sibling, backlog, files and resumed work', {timeout:60000}, async t=>{
  const h=await channelsSession();
  try {
    await h.control('pause');
    const other=await h.company('独立工作空间');
    for(const p of ['slack','telegram']) {
      await h.change(p,'save',{},400);
      assert.equal((await h.state(p)).configured,false);
      await h.change(p,'save',credentials[p]);
      await h.online(p);
      await h.api(other+p,{action:'save',revision:0,...credentials[p]},400);
      await h.api(h.base+'chief/messages',{content:'禁止自报来源',channel:p},400);
      await h.api(h.base+'chief/messages',{content:'禁止自报来源',operationKey:p+'-spoof'},400);
      const {code}=await h.change(p,'pair');
      await h.api(h.base+'chief/messages',{content:'other '+code},400);
      await h.change(p,'pair');
      await h.inject(p,code);
      await delay(150);
      assert.equal((await h.state(p)).requestedAt,undefined);
      await h.bind(p);
      await h.inject(p,'非本人',{open:p==='slack'?'U002':'457'});
      await h.inject(p,'错过绑定时刻',{createdAt:Date.now()-30000});
    }
    h.command({type:'fault',method:'auth.test',kind:'other'});
    await h.change('slack','save',credentials.slack,400);
    assert.equal((await h.state('slack')).bound,true);
    const id='F001';
    await h.inject('slack','交付文件',{event:{subtype:'file_share',files:[
      {id,name:'报告.txt',url_private:'https://files.slack.com/files-pri/T001-F001/report.txt'}]}});
    await until(h.chat,p=>p.items.length===1,'Slack file');
    await h.inject('telegram','核对图片',{message:{photo:[{file_id:'pic1',file_size:5}]}});
    await until(h.chat,p=>p.items.length===2,'Telegram photo');
    await h.change('slack','disable');
    assert.equal((await h.state('telegram')).bound,true);
    const rows=(await h.chat()).items;
    assert.deepEqual(rows.map(m=>m.content),['交付文件','核对图片']);
    assert.deepEqual(rows.map(m=>m.channel),['slack','telegram']);
    assert.deepEqual(rows.map(m=>m.attachments?.[0]?.bytes),[5,5]);
    assert.equal(h.model.trace.length,0);
    assert.equal((await h.api(other+'chief/messages')).items.length,0);
    await h.restart();
    await h.online('telegram');
    assert.equal((await h.state('slack')).connection,'off');
    assert.deepEqual((await h.chat()).items.map(m=>m.channel),['slack','telegram']);
    await h.control('resume');
    const {chief,reply}=loop(h);
    await chief.demand('Owner');
    await chief.open('Home','Owner');
    assert.doesNotMatch(JSON.stringify((await chief.take()).wire),privateData);
    await reply('已收到两份附件');
    await chief.finish();
    await until(()=>h.sent,s=>s.length===1,'resumed delivery');
    assert.equal(h.sent[0].platform,'telegram');
    assert.equal(h.sent[0].chat,'456');
    await h.change('telegram','disable');
    h.command({type:'fault',method:'getWebhookInfo',kind:'webhook'});
    const result=await h.change('telegram','save',credentials.telegram,400);
    assert.match(result.error.message,/Webhook/);
    h.command({type:'fault',method:'getUpdates',kind:'conflict'});
    await h.change('telegram','reconnect');
    await until(()=>h.state('telegram'),s=>s.issue==='conflict'&&s.connection==='error','polling conflict');
  } catch(error){ t.diagnostic(h.model.trace.join(', '));throw error;}
  finally {await h.close();}
});

test('unknown delivery blocks only one destination through restart until reviewed', {timeout:60000},async t=>{
  const h=await channelsSession();
  try {
    await h.enable('slack');
    await h.enable('telegram');
    const {chief,reply,follow}=loop(h);
    await h.chat({content:'桌面 A'});
    await chief.demand('Owner');
    await chief.open('Home','Owner');
    await follow('telegram','同一个会话',101);
    h.command({type:'fault',method:'sendMessage',kind:'unknown'});
    await reply('需核实的回复');
    const uncertain=await until(()=>h.state('telegram'),s=>s.uncertain,'unknown');
    assert.ok(uncertain.reviewKey);
    await reply('排队的回复');
    await follow('slack','其他渠道仍可用','EvSibling');
    await reply('独立回复');
    await chief.finish();
    await until(()=>h.api(h.base+'governance/host'),x=>!x.capacity.activeRuns,'idle');
    assert.deepEqual(h.sent.map(m=>m.text),['独立回复']);
    await h.restart();
    await h.online('telegram');
    assert.equal((await h.state('telegram')).uncertain,true);
    await h.change('telegram','retry');
    await h.change('telegram','received',{reviewKey:'stale'},400);
    await delay(450);
    assert.deepEqual(h.sent.map(m=>m.text),['独立回复']);
    await h.change('telegram','retryUnknown',{reviewKey:uncertain.reviewKey});
    await until(()=>h.sent,x=>x.length>=3,'reviewed');
    assert.deepEqual(h.sent.map(m=>m.text),['独立回复','需核实的回复','排队的回复']);
    const count=(await h.chat()).items.length;
    await h.change('telegram','unbind');
    await h.bind('telegram',{open:'567',id:110});
    await h.inject('telegram','原账号',{open:'456',id:111});
    await h.inject('telegram','重新配对',{open:'567',id:112});
    await until(h.chat,p=>p.items.at(-1).content==='重新配对','new owner');
    await chief.demand('Owner');
    h.command({type:'fault',method:'sendMessage',kind:'unknown'});
    await reply('人工确认已收到');
    const second=await until(()=>h.state('telegram'),s=>s.uncertain,'second unknown');
    await reply('新目标');
    await chief.finish();
    await h.change('telegram','received',{reviewKey:second.reviewKey});
    await until(()=>h.sent,x=>x.length===4,'next segment');
    assert.equal(h.sent.at(-1).chat,'567');
    assert.equal(h.sent.at(-1).text,'新目标');
    assert.equal((await h.chat()).items.length,count+3);
  } catch(error){ t.diagnostic(h.model.trace.join(', '));throw error; }
  finally {await h.close();}
});

test('long Chinese replies stay ordered, old queued segments cannot reach replacement users', {timeout:50000},async()=>{
  const h=await channelsSession();
  try {
    const {chief,reply,follow}=loop(h);
    await h.enable('slack');
    await h.enable('telegram');
    await h.chat({content:'桌面 A'});
    await chief.demand('Owner');
    await chief.open('Home','Owner');
    const long='松林🌲'.repeat(1100);
    await follow('slack','第一份长文','EvLong');
    await reply(long,'slack-long');
    await until(()=>h.sent,a=>a.length===2,'Slack two parts');
    assert.equal(h.sent.map(x=>x.text).join(''),long);
    assert.ok(h.sent.every(x=>x.text.length<=4000 && x.text.isWellFormed() && x.chat==='D001'));
    await follow('telegram','第二份长文',125);
    await reply(long,'telegram-long');
    await until(()=>h.sent,a=>a.length===4,'Telegram two parts');
    assert.equal(h.sent.slice(2).map(x=>x.text).join(''),long);
    assert.ok(h.sent.slice(2).every(x=>x.text.length<=4096 && x.text.isWellFormed() && x.chat==='456'));
    await follow('slack','排队后解绑','EvQueued');
    h.command({type:'fault',method:'chat.postMessage',kind:'unknown'});
    await reply('仅旧账号可读');
    await until(()=>h.state('slack'),s=>s.uncertain,'uncertain before unbind');
    await reply('不能转给新账号');
    await h.change('slack','unbind');
    await h.bind('slack',{open:'U002',chat:'D002'});
    await reply('换绑后尚未输入');
    await h.inject('slack','新账号消息',{open:'U002',chat:'D002'});
    await until(h.chat,p=>p.items.at(-1)?.dispatchState==='host_accepted','new Slack user');
    await chief.step('Home','search',()=>({query:'Owner',entity_types:['dm']}));
    await reply('新账号可读');
    await chief.finish();
    await until(()=>h.sent,x=>x.length>=5,'replacement');
    assert.deepEqual(h.sent.slice(4).map(m=>[m.chat,m.text]),[['D002','新账号可读']]);
  } finally {await h.close();}
});
