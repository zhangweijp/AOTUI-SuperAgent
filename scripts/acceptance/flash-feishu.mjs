// Run with Node 24. Supply AOTUI_DESKTOP_TEST_APP to test the shipping Host & SDK.
import assert from 'node:assert/strict';
import {mkdtemp,realpath,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {provisionHostSpace} from '../../super-agent-host/src/storage/index.mjs';
import {startHostProcess} from '../../super-agent-host/src/launcher/index.mjs';
import {until,closeHost} from '../../super-agent-host/test/fixtures/real-host.mjs';
import {nativeStream} from '../../super-agent-host/test/fixtures/catalog-streams.mjs';

for (const multi of [false,true]) test(multi
  ? 'Flash interruptions from all four channels preserve tool authority and reply destinations'
  : 'Flash native tool additions and Feishu interruptions share one Chief conversation',
  {timeout:75000},async t=>{
  const app=process.env.AOTUI_DESKTOP_TEST_APP;
  const backend=app ? join(app,'Contents/Resources/backend') : fileURLToPath(new URL('../../',import.meta.url));
  const dir=await realpath(await mkdtemp(join(tmpdir(),'flash-feishu-')));
  const root=join(dir,'space'),descriptor=join(dir,'api.json');
  const appId='cli_0123456789abcdef', tenantKey='fixture-tenant',open='ou_verified';
  const wires=[],deliveries=[],injected=[];
  let owner,api;
  async function start(){
    owner=startHostProcess({root,entry:fileURLToPath(new URL('./flash-feishu-host.mjs',import.meta.url)),
      execPath:app?join(backend,'node/bin/node'):process.execPath,
      args:[...(multi?['--four-channels']:[]),'--fixture-daemon',join(backend,'super-agent-host/src/daemon.mjs'),'--data-dir',root,'--descriptor',descriptor]});
    owner.child.on('message',m=>{
      if(m.type==='wire')wires.push(m);
      if(m.type==='sent')deliveries.push(m);
      if(m.type==='ack'&&m.code===200)injected.push(m.id);
    });
    const {apiUrl,token}=await until(()=>readFile(descriptor,'utf8').then(JSON.parse,()=>null),Boolean,'ready');
    api=async(path,data)=>{
      const res=await fetch(apiUrl+'/'+path,{headers:{'x-aotui-local-token':token,'content-type':'application/json'},
        method:data?'POST':'GET',body:JSON.stringify(data)});
      const value=await res.json();assert.ok(res.ok,path+' '+JSON.stringify(value));return value;
    };
  }
  const inbound=async(id,text)=>{
    const key=injected.length+1;
    owner.child.send({type:'packet',id:key,packet:{schema:'2.0',header:{app_id:appId,event_id:'evt_'+key,
      tenant_key:tenantKey,event_type:'im.message.receive_v1'},event:{
        sender:{sender_id:{open_id:open},tenant_key:tenantKey,sender_type:'user'},
        message:{message_id:'om_'+id,chat_id:'oc_private',chat_type:'p2p',message_type:'text',
          create_time:String(Date.now()),content:JSON.stringify({text})}}}});
    await until(()=>injected.includes(key),Boolean,'SDK event handling');
  };
  try {
    provisionHostSpace(root);await start();
    const {profile}=await api('system/model-profiles',{operationKey:'profile',providerId:'deepseek-official',
      modelId:'deepseek-flash',baseURL:'https://api.deepseek.com/anthropic/v1',apiKey:'mock-flash-only'});
    const company=await api('companies',{operationKey:'tenant',name:'测试团队',employeeNames:{companyHead:'Chief'},modelProfileId:profile.profileId});
    const base='tenants/'+company.tenantId+'/';
    const channel=()=>api(base+'feishu');
    const inject=(platform,id,text)=>owner.child.send({type:'inject',platform,text,options:{id}});
    const bind=async(platform,credentials,id)=>{
      const state=()=>api(base+platform);
      const update=async(action,extra)=>api(base+platform,{action,revision:(await state()).revision,operationKey:platform+action,...extra});
      await update('save',credentials);
      await until(state,s=>s.connection==='online',platform+' connection');
      const {code}=await update('pair');
      inject(platform,id,code);
      const {requestedAt}=await until(state,s=>!!s.requestedAt,platform+' pairing');
      assert.ok((await update('confirm',{requestedAt})).bound);
    };
    const change=async(action,options={})=>api(base+'feishu',{operationKey:action,revision:(await channel()).revision,action,...options});
    const chat=async()=> (await api(base+'chief/messages')).items;
    const send=content=>api(base+'chief/messages',{content,operationKey:content});
    let n=0;
    async function next(){
      await until(()=>wires.length,k=>k>n,'Flash request '+n);
      const wire=wires[n].body;
      assert.equal(wire.model,'deepseek-flash');
      assert.doesNotMatch(JSON.stringify(wire),/ou_verified|oc_private|mock-only|fixture-secret|123456:fake|xoxb-test|xapp-1-fake|(?:FS|SL|TG)-[0-9A-F]{10}/);
      return wire;
    }
    const projection=wire=>wire.messages.flatMap(m=>m.content).find(p=>p.text?.startsWith('<aotui_projection>'))?.text;
    async function step(id,tool,args){
      const wire=await next();
      owner.child.send({type:'answer',key:wires[n++].key,data:nativeStream(false,wire.model,args,tool,id)});
      if(!tool)return;
      const after=await next();
      const receipt=after.messages.flatMap(m=>m.content).find(p=>p.type==='tool_result'&&p.tool_use_id===id);
      assert.ok(receipt,id);
      return receipt.content;
    }
    const reply=async text=>{
      const view=projection(await next()).match(/<view view_id="([^"]+)" view_type="Conversation"/)?.[1];
      assert.ok(view,'missing Owner DM');
      await step(text,'office-Conversation-send_message',{view_id:view,refSlots:[],
        args:{content:text,operation_key:text,request_attention:false}});
      assert.ok((await chat()).some(m=>m.content===text),'missing '+text);
    };
    await send('desktop-A');
    await step('open','office-Home-open_detail',{args:{target:'office.home.conversations[0]'},refSlots:['target']});
    await step('memory','system-open_app',{installation_id:'memory'});
    const opened=await next();
    assert.ok(opened.tools.some(t=>t.name==='memory-MemoryHome-write'&&t.defer_loading));
    assert.match(JSON.stringify(opened.messages),/tool_addition/);
    await reply('answer-a');
    await change('save',{appId,secret:'fixture-secret'});
    await until(channel,x=>x.connection==='online','SDK ready');
    const pairing=await change('pair');
    await inbound('pair',pairing.code);
    const {requestedAt}=await until(channel,x=>!!x.requestedAt,'pairing');
    assert.ok((await change('confirm',{requestedAt})).bound);
    await inbound('B','feishu-B');await inbound('B','feishu-B');
    const accepted=async content=>until(chat,items=>items.some(m=>m.content===content&&m.dispatchState==='host_accepted'),'Owner attention '+content);
    await accepted('feishu-B');
    assert.doesNotMatch(JSON.stringify(await next()),/feishu-B/);
    await step('memory-write','memory-MemoryHome-write',{args:{content:'amber sample',keywords:['sample'],reason:'test'}});
    const tail=await next();
    assert.match(projection(tail),/feishu-B/);
    assert.equal(JSON.stringify(tail.messages.at(-1)).match(/From Owner\./g)?.length,1);
    if (multi) {
      await bind('slack',{appToken:'xapp-1-fake',botToken:'xoxb-test'},'EvPair');
      await bind('telegram',{botToken:'123456:fake'},1);
      await reply('answer-b');
      inject('slack','EvC','slack-C');
      await accepted('slack-C');
    } else await reply('answer-b1');
    await step('lookup','memory-MemoryHome-search',{args:{query:'sample'}});
    if (multi) {
      assert.match(projection(await next()),/slack-C/);
      await reply('answer-c1');
    }
    await step('read','memory-SearchResults-read',{args:{memories:['memory.search.results[0]']},refSlots:['memories[0]']});
    const editor=await next();
    const target=projection(editor).match(/@starttext(?:_\d+)? (memory\.recall\.[\w-]+)/)?.[1];
    assert.ok(target);
    const edit={target,old_text:'amber',new_text:'blue'};
    assert.match(await step('edit','system-edit_text',edit),/changed/);
    await step('close','system-close_view',{app_id:'memory',view_id:'recall',retained_note:'done'});
    assert.match(await step('stale','system-edit_text',{...edit,old_text:'blue',new_text:'wrong'}),/E_TOOL_NOT_FOUND/);
    if (multi) {
      await reply('answer-c2');
      inject('telegram',2,'telegram-D');
      await accepted('telegram-D');
      await step('skills1','list_skills',{});
      assert.match(projection(await next()),/telegram-D/);
      await reply('answer-d');
    } else await reply('answer-b2');
    const last=multi?'desktop-E':'desktop-C';
    await send(last);await accepted(last);
    await step('skills2','list_skills',{});
    assert.ok(projection(await next()).includes(last));
    await reply(multi?'answer-e':'answer-c');
    await step('final');
    await until(()=>api(base+'governance/host'),g=>g.capacity.activeRuns===0,'idle');
    await until(()=>deliveries.length,k=>k>=(multi?4:2),'external deliveries');
    const verify=async()=>{
      const items=await chat();
      assert.equal(new Set(items.map(m=>m.conversationId)).size,1);
      if (multi) {
        assert.deepEqual(items.map(m=>m.content),['desktop-A','answer-a','feishu-B','answer-b','slack-C','answer-c1','answer-c2','telegram-D','answer-d','desktop-E','answer-e']);
        assert.deepEqual(items.map(m=>m.channel??'desktop'),['desktop','desktop','feishu','feishu','slack','slack','slack','telegram','telegram','desktop','desktop']);
        assert.deepEqual(deliveries.map(m=>[m.platform??'feishu',m.chat??m.receive_id,m.text]).sort(),[
          ['feishu',open,'answer-b'],['slack','D001','answer-c1'],['slack','D001','answer-c2'],['telegram','456','answer-d']]);
        return;
      }
      assert.deepEqual(items.map(m=>m.content),['desktop-A','answer-a','feishu-B','answer-b1','answer-b2','desktop-C','answer-c']);
      assert.deepEqual(items.filter(m=>m.channel==='feishu').map(m=>m.content),['feishu-B','answer-b1','answer-b2']);
      assert.deepEqual(deliveries.map(m=>m.text),['answer-b1','answer-b2']);
      assert.ok(deliveries.every(d=>d.receive_id===open && d.uuid));
      assert.equal(new Set(deliveries.map(m=>m.uuid)).size,2);
    };
    await verify();
    await closeHost(owner);owner=undefined;await start();
    await until(channel,x=>x.connection==='online','restart');
    await inbound('B','feishu-B');
    await verify();
    await closeHost(owner);owner=undefined;
    const db=new DatabaseSync(join(root,'host.sqlite'),{readOnly:true});
    try {
      assert.equal(db.prepare('SELECT count(DISTINCT sessionId) n FROM modelRequests').get().n,1);
      const edits=db.prepare("SELECT o.toolCallId, w.backendRequestId FROM operations o LEFT JOIN workerDispatches w USING(operationId) WHERE o.publicToolName='system-edit_text'").all();
      assert.deepEqual(edits.map(row=>[row.toolCallId,Boolean(row.backendRequestId)]).sort(),[['edit',true],['stale',false]]);
    }finally{db.close();}
    for (const [platform,count] of Object.entries(multi?{feishu:1,slack:2,telegram:1}:{feishu:2})) {
      const im=new DatabaseSync(join(root,'im',platform+'.sqlite'),{readOnly:true});
      try {
        assert.equal(im.prepare('SELECT count(*) n FROM inbox').get().n,1);
        assert.equal(im.prepare("SELECT count(*) n FROM outbox WHERE status='sent'").get().n,count);
        assert.equal(im.prepare("SELECT count(*) n FROM outbox WHERE status<>'sent'").get().n,0);
      }finally{im.close();}
    }
    t.diagnostic('one conversation, '+(multi?11:7)+' messages, '+deliveries.length+' deliveries, '+wires.length+' Flash requests');
  } finally {
    try{if(owner)await closeHost(owner);}finally{await rm(dir,{recursive:true,force:true});}
  }
});
