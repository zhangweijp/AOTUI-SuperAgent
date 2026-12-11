import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';

test('enabled private Channel has a native first Thread reply without implicit wake or Chief access', {timeout:60000}, async t=>{
  const parent=await realpath(await mkdtemp(join(tmpdir(),'aotui-private-channel-')));
  const root=join(parent,'space'),descriptor=join(parent,'endpoint.json'),channelPath=join(parent,'private.json');
  const launch=fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url));
  const model=scriptedActors(),{chief,router,executor}=model;
  model.server.listen(0,'127.0.0.1');
  await once(model.server,'listening');
  let host,exited,api,diagnostic='',phase='legacy startup';
  async function start(...flags) {
    host=spawn(process.execPath,[launch,'--data-dir',root,'--descriptor',descriptor,...flags],{stdio:['ignore','pipe','pipe']});
    host.stderr.on('data',bytes=>{diagnostic=(diagnostic+bytes).slice(-10000);});
    exited=once(host,'exit');
    await Promise.race([once(host.stdout,'data',{signal:AbortSignal.timeout(10000)}),exited.then(([code])=>{
      throw Error('Host exited before readiness: '+code+' '+diagnostic);
    })]);
    const {apiUrl,token}=JSON.parse(await readFile(descriptor));
    api=async(path,body)=>{
      const response=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',headers:{
        'content-type':'application/json','x-aotui-local-token':token,
      },...(body&&{body:JSON.stringify(body)})});
      const result=await response.json();
      assert.ok(response.ok,JSON.stringify(result));
      return result;
    };
  }
  async function close() {
    if(!host) return;
    const stopping=host,death=exited;
    host=undefined;
    stopping.kill('SIGTERM');
    const [code]=await bounded(death,'private-channel Host exit',16000).catch(async error=>{
      stopping.kill('SIGKILL');await death;throw error;
    });
    assert.equal(code,0,diagnostic);
  }

  try {
    await start();
    const {profile}=await api('system/model-profiles',{operationKey:'model',providerId:'compatible',modelId:'fixture',
      baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1',apiKey:'channel-loopback-only'});
    const company=await api('companies',{operationKey:'company',name:'Channel test company',overview:'Synthetic records only',
      modelProfileId:profile.profileId,employeeNames:{chief:'Chief',router:'Router',executor:'Executor'}});
    assert.equal(company.status,'ready');
    const call=(path,body)=>api('tenants/'+company.tenantId+'/'+path,body);
    const {departments:[dept]}=await call('organization');
    const title='Private invoice review',subTitle=title+' · Thread',channelId='invoice-channel';
    await close();
    await writeFile(channelPath,JSON.stringify([{tenantId:company.tenantId,channelId,title,purpose:'Only current reviewers.',
      members:[dept.router,...dept.executors].map(row=>({employeeId:row.employeeId,readFromSeq:1}))}]),{mode:0o600});
    await start('--office-channels',channelPath);

    phase='legitimate responsibility wakes Router and Executor';
    await call('chief/messages',{operationKey:'owner-request',content:'Check the authorized synthetic invoice.'});
    await chief.demand('Owner');
    await chief.step('Home','search',()=>({query:title,entity_types:['channel','thread','message'],scope:'all'}));
    assert.match((await chief.take()).view('SearchResults').body,/Search results \(0\/0\)/);
    const rootTitle='Review approved invoice',childTitle='Check invoice quantity';
    await chief.step('Home','create_task',p=>({operation_key:'work',title:rootTitle,brief:'Use only the approved invoice.',
      internal_only:true,assignee:p.ref('Home','Router')}),{refs:['assignee']});
    await chief.finish();
    await router.demand(rootTitle);
    await router.step('Home','search',()=>({query:title,entity_types:['channel'],scope:'all'}));
    await router.open('SearchResults',title);
    await router.step('Conversation','send_message',()=>({operation_key:'private-root',content:'Authorized root marker 173.',
      request_attention:false}),{name:title});
    assert.match((await router.take()).view('Conversation',title).body,/Authorized root marker 173\./);
    assert.ok((await router.take()).ref('Conversation','Open thread',title));
    await router.step('Home','create_task',p=>({operation_key:'child',title:childTitle,brief:'Check a line in the approved invoice.',
      parent_task:p.ref('Home',rootTitle),assignee:p.ref('Home','Executor')}),{refs:['parent_task','assignee']});
    await router.finish();

    phase='native Thread first reply and subscription independent of membership';
    await executor.demand(childTitle);
    await executor.step('Home','search',()=>({query:title,entity_types:['channel'],scope:'all'}));
    await executor.open('SearchResults',title);
    await executor.open('Conversation','Open thread',title);
    const zero=(await executor.take()).view('Conversation',subTitle).body;
    assert.match(zero,/Authorized root marker 173/);
    assert.match(zero,/0\/0 messages shown/);
    assert.match(zero,/Not subscribed/);
    await executor.step('Conversation','set_subscription',()=>({subscribed:true}),{name:subTitle});
    await executor.step('Conversation','send_message',()=>({operation_key:'private-reply',content:'First reply marker 288.',
      request_attention:false}),{name:subTitle});
    assert.match((await executor.take()).view('Conversation',subTitle).body,/First reply marker 288/);
    assert.doesNotMatch((await executor.take()).view('Conversation',title).body,/First reply marker 288/);
    await executor.finish();

    phase='Chief cannot discover or read former private content and normal DM continues';
    await call('chief/messages',{operationKey:'other-goal',content:'Do not read anything outside authorized sources.'});
    await chief.demand('Owner');
    await chief.step('Home','search',()=>({query:'marker',entity_types:['channel','thread','message'],scope:'all'}));
    const denied=await chief.take();
    assert.match(denied.view('SearchResults').body,/Search results \(0\/0\)/);
    assert.doesNotMatch(JSON.stringify(denied.wire),/Authorized root marker 173|First reply marker 288/);
    await chief.finish();
    await close();

    phase='durable one thread, one reply, zero implicit group Attention';
    const db=new DatabaseSync(join(root,'office.sqlite'),{readOnly:true});
    try {
      assert.equal(db.prepare('PRAGMA user_version').get().user_version,9);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
      const thread=db.prepare("SELECT conversation_id,root_message_id FROM conversations WHERE kind='thread'").get();
      assert.ok(thread);
      const posts=db.prepare('SELECT message_id,conversation_id,content FROM messages WHERE conversation_id IN (?,?)')
        .all(channelId,thread.conversation_id);
      assert.equal(posts.length,2);
      assert.equal(posts.find(row=>row.conversation_id===channelId).message_id,thread.root_message_id);
      assert.equal(posts.find(row=>row.conversation_id===thread.conversation_id).content,'First reply marker 288.');
      assert.equal(db.prepare('SELECT count(*) AS n FROM outbox WHERE subject_id IN (?,?)').get(...posts.map(row=>row.message_id)).n,0);
      assert.equal(db.prepare('SELECT count(*) AS n FROM read_states WHERE conversation_id=? AND subscribed=1').get(thread.conversation_id).n,1);
    } finally { db.close(); }
  } catch(error) {
    t.diagnostic(phase+' trace '+JSON.stringify(model.trace)+' '+diagnostic);
    throw error;
  } finally {
    model.stop();
    try {await close();} finally {
      await new Promise(resolve=>model.server.close(resolve));
      await rm(parent,{recursive:true,force:true});
    }
  }
});
