// Start just the baseline Host against synthetic data, then reopen those exact
// receipts and credentials with the new Host. Never launch the real desktop.
import {session,secret,appId} from '../../super-agent-host/test/fixtures/feishu-session.mjs';
import {until} from '../../super-agent-host/test/fixtures/real-host.mjs';
import {strict as assert} from 'node:assert';
const app=process.argv[2];
assert.ok(app?.endsWith('.app'),'Supply the signed Feishu-only baseline .app');
const h=await session({app});
try {
  await h.change('save',{appId,secret});
  await h.online();
  await h.pair();
  await h.incoming('original','升级前的问题');
  const {chief}=h.model;
  await chief.demand('Owner');
  await chief.open('Home','Owner');
  h.command({type:'failSend',code:230001});
  await chief.step('Conversation','send_message',()=>({
    operation_key:'old-reply',content:'旧版待发回复',request_attention:false}),{name:'Owner'});
  await chief.finish();
  await until(()=>h.api(h.base+'governance/host'),g=>!g.capacity.activeRuns,'idle');
  await until(h.status,s=>s.failed,'baseline failed segment');
  const before=(await h.chat()).items;
  assert.equal(before.length,2);
  assert.ok(before.every(m=>m.channel==='feishu'));
  const old=h.sent[0];
  await h.restart({bundle:process.env.AOTUI_DESKTOP_TEST_APP??null});
  assert.ok((await h.status()).bound);
  assert.ok((await h.status()).failed);
  assert.ok(!(await h.api(h.base+'telegram')).enabled);
  assert.ok(!(await h.api(h.base+'slack')).enabled);
  await h.incoming('original','升级前的问题');
  await h.change('retry');
  await until(()=>h.sent,m=>m.length===2,'retry old segment');
  assert.equal(old.uuid,h.sent[1].uuid);
  assert.equal(old.receive_id,h.sent[1].receive_id);
  assert.equal(h.sent[1].text,'旧版待发回复');
  await h.control('pause');
  await h.incoming('after','沿用原有绑定');
  const after=(await until(h.chat,p=>p.items.length===3&&p.items.at(-1).channel==='feishu','same binding')).items;
  assert.deepEqual(after.slice(0,2).map(m=>m.messageId),before.map(m=>m.messageId));
  assert.equal(new Set(after.map(m=>m.conversationId)).size,1);
  assert.ok(after.every(m=>m.channel==='feishu'));
  assert.equal(after.at(-1).content,'沿用原有绑定');
  console.log('Baseline upgrade passed: preserved Feishu binding, UUID, recipient, dedup, conversation and history');
} finally {await h.close();}
