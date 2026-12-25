import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,realpath,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {startHostProcess} from '../src/launcher/index.mjs';
import {provisionHostSpace} from '../src/storage/index.mjs';
import {nativeStream} from './fixtures/catalog-streams.mjs';
import {until,closeHost} from './fixtures/real-host.mjs';

test('real scheduler, Memory Worker and Flash Messages keep edit authority on the current window', {timeout:40000}, async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'flash-host-')));
  const root=join(dir,'space'), descriptor=join(dir,'api.json');
  const wires=[],digests=[];
  const server=createServer(async (req,res)=>{
    const pieces=[];
    for await (const piece of req) pieces.push(piece);
    const raw=Buffer.concat(pieces);
    digests.push(createHash('sha256').update(raw).digest('hex'));
    const body=JSON.parse(raw);
    wires.push({body,res});
  });
  let owner, db;
  try {
    server.listen(0,'127.0.0.1');await once(server,'listening');
    provisionHostSpace(root);
    owner=startHostProcess({root,entry:fileURLToPath(new URL('./fixtures/progressive-host.mjs',import.meta.url)),
      args:[String(server.address().port),'--data-dir',root,'--descriptor',descriptor],stdio:['ignore','ignore','inherit','ipc']});
    const {apiUrl,token}=await until(()=>readFile(descriptor,'utf8').then(JSON.parse,()=>null),Boolean,'ready');
    const api=async(path,body)=>{
      const response=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',body:JSON.stringify(body),
        headers:{'x-aotui-local-token':token,'content-type':'application/json'}});
      const result=await response.json();assert.ok(response.ok,JSON.stringify(result));return result;
    };
    const {profile}=await api('system/model-profiles',{operationKey:'flash',providerId:'deepseek-official',
      modelId:'deepseek-flash',baseURL:'https://api.deepseek.com/anthropic/v1',apiKey:'local-only'});
    const company=await api('companies',{operationKey:'team',name:'Example',employeeNames:{companyHead:'Chief'},modelProfileId:profile.profileId});
    const tenant='tenants/'+company.tenantId+'/';
    const send=content=>api(tenant+'chief/messages',{operationKey:content,content});
    await send('check-memory');
    let index=0;
    const take=async()=>{
      await until(()=>wires.length,n=>n>index,'model step '+index);
      const body=wires[index].body;
      assert.equal(body.model,'deepseek-flash');
      assert.equal(body.messages.filter(m=>m.role==='user').flatMap(m=>m.content).filter(p=>p.text?.startsWith('<aotui_projection>')).length,1);
      return body;
    };
    const step=async(id,tool,args)=>{
      const body=await take();
      const {res}=wires[index++];
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.end(nativeStream(false,body.model,args,tool,id));
      if(!tool)return;
      const next=await take();
      const receipt=next.messages.flatMap(m=>m.content).find(p=>p.type==='tool_result' && p.tool_use_id===id);
      assert.ok(receipt,id);
      t.diagnostic([id,next.tools.length,next.tools.filter(x=>x.defer_loading).length,receipt.content.slice(0,100)].join(' '));
      return receipt.content;
    };
    const edit='system-edit_text', replacement={target:'memory.recall.text_1',old_text:'amber',new_text:'blue'};
    const initial=await take();
    assert.ok(!initial.tools.some(t=>t.name===edit||t.name.startsWith('memory-')));
    assert.match(await step('unopened',edit,replacement),/E_TOOL_NOT_FOUND/);
    await step('open','system-open_app',{installation_id:'memory'});
    await step('write','memory-MemoryHome-write',{args:{content:'amber sample',keywords:['sample'],reason:'test'}});
    await step('search','memory-MemoryHome-search',{args:{query:'sample'}});
    const read={args:{memories:['memory.search.results[0]']},refSlots:['memories[0]']};
    const question=await send('second-notice');
    await until(()=>api(tenant+'chief/messages'),r=>r.items.some(m=>m.messageId===question.message.messageId &&
      m.dispatchState==='host_accepted'),'concurrent notice');
    await step('read','memory-SearchResults-read',read);
    const open=await take();
    const target=JSON.stringify(open).match(/@starttext(?:_\d+)? (memory\.recall\.[\w-]+)/)?.[1];
    assert.ok(target);replacement.target=target;
    assert.match(JSON.stringify(open.messages.at(-1)),/second-notice/);
    assert.match(await step('edit',edit,replacement),/changed/);
    assert.doesNotMatch(JSON.stringify((await take()).messages.at(-1)),/From Owner\./);
    assert.match(await step('old-text',edit,replacement),/EDIT_TEXT_MATCH_NOT_FOUND/);
    assert.match(await step('wrong-target',edit,{...replacement,target:'memory.missing.text_1',old_text:'blue'}),/EDIT_TEXT_NOT_GRANTED/);
    await step('close','system-close_view',{app_id:'memory',view_id:'recall',retained_note:'done'});
    const closed=await take();
    assert.doesNotMatch(JSON.stringify(closed),/@starttext(?:_\d+)? memory\.recall\./);
    assert.match(await step('stale',edit,{...replacement,old_text:'blue',new_text:'wrong'}),/E_TOOL_NOT_FOUND/);
    await step('reopen','memory-SearchResults-read',read);
    assert.match(JSON.stringify(await take()),/1: blue sample/);
    assert.match(JSON.stringify(await take()),/Tool available again: system-edit_text/);
    await step('clear-search','memory-SearchResults-clear',{args:{}});
    assert.match(await step('stale-ref','memory-SearchResults-read',read),/E_TOOL_NOT_FOUND/);
    for (const {body} of wires) {
      assert.deepEqual(body.system,initial.system);
      assert.deepEqual(body.tools.slice(0,initial.tools.length),initial.tools);
      assert.doesNotMatch(JSON.stringify(body),/"tool_removal"/);
    }
    await step('final');
    await until(()=>api(tenant+'governance/host'),r=>r.capacity.activeRuns===0,'settlement');
    await closeHost(owner);owner=undefined;
    db=new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
    const rows=db.prepare("SELECT o.toolCallId,o.status,w.backendRequestId FROM operations o LEFT JOIN workerDispatches w USING(operationId) WHERE o.publicToolName='system-edit_text'").all();
    assert.deepEqual(Object.fromEntries(rows.map(r=>[r.toolCallId,!!r.backendRequestId])),
      {unopened:false,edit:true,'old-text':false,'wrong-target':false,stale:false});
    assert.equal(db.prepare("SELECT armedAtMs FROM operations WHERE toolCallId='stale-ref'").get().armedAtMs,null);
    assert.equal(rows.find(r=>r.toolCallId==='edit').status,'succeeded');
    for(const digest of digests) assert.ok(db.prepare('SELECT 1 FROM modelAttempts WHERE inputDigest=?').get(digest));
    assert.ok(open.tools.find(x=>x.name===edit)?.defer_loading);
    assert.match(JSON.stringify(closed),/Tool unavailable: system-edit_text/);
  } finally {
    server.closeAllConnections();server.close();db?.close();
    try{if(owner)await closeHost(owner);}finally{await rm(dir,{recursive:true,force:true});}
  }
});
