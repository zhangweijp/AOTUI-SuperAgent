import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {provisionHostSpace} from '../src/storage/index.mjs';
import {startHostProcess} from '../src/launcher/index.mjs';
import {until,closeHost} from './fixtures/real-host.mjs';
import {createWeb} from '../src/web/service.mjs';
import {destination} from '../src/web/network.mjs';
import {modelKeyFiles} from '../src/model/profiles.mjs';

async function temp(t){
  const dir=await realpath(await mkdtemp(join(tmpdir(),'web-host-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

test('real Luna Host dispatches search using separate credentials, returns evidence and persists settings',async t=>{
  const dir=await temp(t),root=join(dir,'space'),descriptor=join(dir,'api.json');
  provisionHostSpace(root);
  const events=[];
  let host,entry=fileURLToPath(new URL('./fixtures/web-host.mjs',import.meta.url)),execPath;
  if(process.env.AOTUI_DESKTOP_TEST_APP){
    const backend=join(process.env.AOTUI_DESKTOP_TEST_APP,'Contents/Resources/backend');
    const fixture=(await readFile(entry,'utf8')).replace('./catalog-streams.mjs',new URL('./fixtures/catalog-streams.mjs',import.meta.url).href)
      .replace('../../src/daemon.mjs',pathToFileURL(join(backend,'super-agent-host/src/daemon.mjs')).href);
    entry=join(dir,'web-fixture.mjs');
    execPath=join(backend,'node/bin/node');
    await writeFile(entry,fixture);
  }
  async function start(){
    host=startHostProcess({root,entry,execPath,
      args:['--data-dir',root,'--descriptor',descriptor]});
    host.child.on('message',m=>{if(['model','search','page','summary'].includes(m.type))events.push(m)});
    const {apiUrl,token}=await until(()=>readFile(descriptor,'utf8').then(JSON.parse,()=>null),Boolean,'ready');
    return async(path,body)=>{
      const response=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',body:JSON.stringify(body),
        headers:{'x-aotui-local-token':token,'content-type':'application/json'}});
      const data=await response.json();assert.ok(response.ok,JSON.stringify(data));return data;
    };
  }
  try{
    const api=await start(),path='system/web-settings';
    const {profile}=await api('system/model-profiles',{operationKey:'openai',providerId:'openai',modelId:'gpt-6-luna',baseURL:'https://api.openai.com/v1',apiKey:'model-only'});
    const company=await api('companies',{operationKey:'team',name:'Sample',employeeNames:{companyHead:'Chief'},modelProfileId:profile.profileId});
    await api('system/model-profiles',{operationKey:'ds',providerId:'deepseek-official',modelId:'deepseek-flash',
      baseURL:'https://api.deepseek.com/anthropic/v1',apiKey:'search-only'});
    assert.equal((await api(path)).ready,true);
    const input={operationKey:'web',revision:0,credential:'auto',fetch:'api',search:'auto',denied:[]};
    const settings=await api(path,input);
    assert.ok(settings.ready);assert.doesNotMatch(JSON.stringify(settings),/search-only/);
    await api('tenants/'+company.tenantId+'/chief/messages',{operationKey:'first',content:'research confidential question'});
    await until(()=>events,r=>r.filter(m=>m.type==='model').length>=5,'tool loop');
    assert.deepEqual(events.map(x=>x.type),['model','search','model','page','model','model','model']);
    assert.ok(!events[4].middle&&events[4].tail&&events[5].middle&&events[6].readEnd);
    assert.ok(events[3].correct&&events[4].page);assert.deepEqual(events[3].keys,['url']);
    assert.ok(events[0].names.includes('web_search')&&events[0].names.includes('web_fetch'));
    assert.ok(events[1].correct&&events[2].evidence&&!events.some(x=>x.leak));
    assert.deepEqual(events[1].keys,['query','count','need_content']);
    const route='tenants/'+company.tenantId+'/governance/host';
    const current=await until(()=>api(route),r=>r.capacity.activeRuns===0,'settle');
    const {agentId}=current.agents.find(row=>row.displayName==='Chief');
    const control=(api,action,expectedControlRevision)=>api(route+'/actions',
      {action,operationKey:action,agentId,expectedControlRevision,reason:'test'});
    await control(api,'pause',1);
    await closeHost(host);host=undefined;
    const reopened=await start();assert.ok((await reopened(path)).ready);
    await control(reopened,'resume',2);
    await reopened('tenants/'+company.tenantId+'/chief/messages',{operationKey:'again',content:'check stored page again'});
    await until(()=>events,r=>r.length>=10,'restore after compaction');
    assert.deepEqual(events.slice(7).map(e=>e.type),['summary','model','model']);
    assert.ok(!events[8].middle&&events[9].middle);
    assert.equal(events.filter(e=>e.type==='page').length,1);
  }finally{if(host)await closeHost(host);}
});

test('network policy rejects local, metadata, credentials and mixed DNS',async()=>{
  for(const url of ['http://localhost/','http://127.1','http://169.254.169.254','http://10.0.0.1','http://[::1]',
    'http://[::ffff:127.0.0.1]','http://[fd00::1]','http://a:b@example.org','file:///tmp/x','https://example.org/?token=bad'])
    await assert.rejects(destination(url));
  await assert.rejects(destination('https://example.org',async()=>[{address:'1.1.1.1'},{address:'172.20.0.1'}]));
});

test('web settings dispatch and revoke by employee, credential and provider',async t=>{
  const root=await temp(t),vault=modelKeyFiles(root),agent={agentId:'worker',tenantId:'t',name:'test',enabled:true};
  const profile={profileId:'ds',modelId:'deepseek-flash',providerId:'deepseek-official',baseURL:'https://api.deepseek.com/anthropic/v1',
    revision:1,credentialRef:vault.put('fixture','fixture-key')};
  const store={listAgents:()=>[agent],getInstallation:()=>({enabled:true,grantStatus:'active',grantId:'g'}),
    listModelProfiles:()=>[],getModelProfile:()=>profile};
  const web=createWeb({root,vault,store,local:async url=>({url,statusCode:200,body:{kind:'html',content:'<h1>Public</h1><script>evil</script>'}})});
  const context=(model=profile)=>web.source(agent,model,()=>true).getContext();
  const invoke=(ctx,publicToolName,args)=>ctx.executeManagedTool({publicToolName,toolCallId:'one'},args,new AbortController().signal).then(r=>r.result);
  const anon=await context();
  assert.deepEqual(Object.keys(anon.tools),['web_fetch']);
  const page=await invoke(anon,'web_fetch',{url:'https://example.org'});
  assert.match(page.result,/# Public/);assert.doesNotMatch(page.result,/evil/);
  const log=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    log.push(url);
    assert.equal(init.redirect,'error');
    if(url.endsWith('/fetch'))return Response.json({content:'cloud content'});
    return Response.json({content:[{type:'web_search_tool_result',content:[{type:'web_search_result',title:'Valid',url:'https://example.org'}]}]});
  });
  const config={revision:0,credential:'ds',search:'auto',fetch:'api',denied:[]};
  web.save(config);
  const args={queries:['market','market']};
  assert.match((await invoke(await context(),'web_search',args)).result,/Valid/);
  assert.match((await invoke(await context(),'web_fetch',{url:'https://1.1.1.1/'})).result,/cloud content/);
  web.save({...config,revision:1,search:'messages'});
  const model=await context({providerId:'openai'});
  assert.match((await invoke(model,'web_search',args)).result,/Valid/);
  assert.deepEqual(log.map(url=>new URL(url).pathname),['/anthropic/v1/messages','/v1/tools/fetch','/anthropic/v1/messages']);
  web.save({...config,revision:2,denied:['worker']});
  assert.deepEqual(Object.keys((await context()).tools),[]);
  assert.equal((await invoke(model,'web_search',args)).outcomeStatus,'failed');
  assert.equal(log.length,3);
});

test('HTTP proxy uses verified IP CONNECT only, follows same origin and refuses cross-origin without forwarded secrets',async t=>{
  const {createServer}=await import('node:http');
  const {readPage}=await import('../src/web/network.mjs');
  const server=createServer(),requests=[],connections=[];
  server.on('connect',(req,socket)=>{
    connections.push(req.url);
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    socket.once('data',data=>{
      const text=data.toString();requests.push(text);
      const location=text.startsWith('GET /blocked ')?'https://elsewhere.invalid/':text.startsWith('GET /first ')?'/second':'';
      socket.end(location?'HTTP/1.1 302 Found\r\nLocation: '+location+'\r\nContent-Length: 0\r\n\r\n':
        'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 11\r\n\r\n<h1>OK</h1>');
    });
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>server.close());
  const read=path=>readPage('http://1.1.1.1/'+path,AbortSignal.timeout(3000),async()=> 'http://127.0.0.1:'+server.address().port);
  assert.equal((await read('first')).body.content,'<h1>OK</h1>');
  await assert.rejects(read('blocked'),e=>e.code==='WEB_REDIRECT_BLOCKED');
  assert.deepEqual(connections,Array(3).fill('1.1.1.1:80'));
  assert.doesNotMatch(requests.join(''),/cookie:|authorization:/i);
});

test('secret fields, stale credentials, disabled employees, percent queries and cancellation',async t=>{
  const root=await temp(t),vault=modelKeyFiles(root),agent={agentId:'user',tenantId:'t',name:'test',enabled:true};
  const profile={profileId:'ds',providerId:'deepseek',baseURL:'https://api.deepseek.com',revision:1,credentialRef:vault.put('one','mock')};
  const store={listAgents:()=>[agent],getInstallation:()=>({enabled:true,grantStatus:'active',grantId:'grant'}),
    listModelProfiles:()=>[profile],getModelProfile:()=>profile};
  const web=createWeb({root,vault,store});
  const cfg={revision:0,search:'api',fetch:'off',credential:'ds',denied:[]};
  web.save(cfg);
  const ctx=await web.source(agent,profile,()=>true).getContext();
  const run=q=>ctx.executeManagedTool({publicToolName:'web_search',toolCallId:'one'},{queries:[q]},new AbortController().signal);
  const started=Promise.withResolvers();
  const mock=t.mock.method(globalThis,'fetch',async(url,init)=>{
    started.resolve(JSON.parse(init.body));
    return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}));
  });
  assert.equal((await run('password=secret')).result.outcomeStatus,'failed');
  assert.equal(mock.mock.callCount(),0);
  const work=run('增长20%');
  assert.equal((await started.promise).query,'增长20%');
  web.save({...cfg,revision:1,denied:['user']});
  assert.equal((await work).result.error.code,'WEB_ABORTED');
  agent.enabled=false;
  assert.deepEqual(web.settings().denied,[]);
  web.save({...cfg,revision:2,search:'off'});
  profile.revision++;
  assert.equal(web.settings().ready,false);
  assert.throws(()=>web.save(cfg),{code:'REVISION_CONFLICT'});
});

test('automatic key discovery tracks official profiles without guessing among accounts',async t=>{
  const root=await temp(t),vault=modelKeyFiles(root),rows=[];
  const store={listAgents:()=>[],getInstallation:()=>({enabled:true,grantStatus:'active',grantId:'g'}),
    listModelProfiles:()=>rows,getModelProfile:id=>rows.find(p=>p.profileId===id)};
  const ds={profileId:'first',providerId:'deepseek',baseURL:'https://api.deepseek.com',modelId:'flash',revision:1,
    credentialRef:vault.put('first','one')};
  const gpt={...ds,profileId:'gpt',providerId:'openai',credentialRef:vault.put('gpt','other')};
  rows.push(gpt,{...ds,profileId:'impostor',baseURL:'https://other.invalid'});
  let web=createWeb({root,vault,store});
  const ctx=p=>web.source({agentId:'chief'},p,()=>true).getContext();
  assert.equal(web.settings().credential,'auto');
  assert.equal(web.settings().ready,false);
  assert.ok((await ctx(gpt)).tools.web_fetch);
  rows.push(ds);
  assert.ok(web.settings().ready);
  const auth=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    auth.push(new Headers(init.headers).get('authorization'));
    return Response.json(url.endsWith('search')?{results:[]}:{content:[{type:'web_search_tool_result',content:[]}]});
  });
  const search=c=>c.executeManagedTool({publicToolName:'web_search',toolCallId:'call'},{queries:['market']},new AbortController().signal);
  await search(await ctx(gpt));
  const second={...ds,profileId:'second',credentialRef:vault.put('second','one')};
  rows.push(second);
  assert.equal(web.settings().autoAmbiguous,false);
  const stale=await ctx(gpt);
  second.credentialRef=vault.put('third','two');second.revision++;
  assert.equal((await search(stale)).result.outcomeStatus,'failed');
  assert.equal(web.settings().autoAmbiguous,true);
  assert.ok(!(await ctx(gpt)).tools.web_search);
  await search(await ctx(second));
  await search(await ctx(ds));
  rows.splice(rows.indexOf(ds),1);
  await search(await ctx(gpt));
  assert.deepEqual(auth,['Bearer one','Bearer two','Bearer one','Bearer two']);
  web.save({search:'auto',fetch:'http',credential:'',revision:0,denied:[]});
  web=createWeb({root,vault,store});
  assert.equal(web.settings().credential,'');
  assert.ok(!(await ctx(gpt)).tools.web_search);
});

test('local spill recovers Chinese content after restart, with owner, grant and revocation checks',async t=>{
  const root=await temp(t),vault=modelKeyFiles(root);
  let grantId='grant',sessionId='session',calls=0;
  const store={listAgents:()=>[{agentId:'A',enabled:true,tenantId:'T'}],listModelProfiles:()=>[],
    getSession:()=>({sessionId}),getInstallation:()=>({enabled:true,grantStatus:'active',grantId})};
  const local=async url=>{calls++;return {url,statusCode:200,truncated:true,body:{kind:'html',
    content:'<p>'+'甲'.repeat(16000)+'中间证据'+'乙'.repeat(16000)+'最后证据</p>'}}};
  let web=createWeb({root,vault,store,local});
  async function invoke(agentId,name,args){
    const ctx=await web.source({agentId,tenantId:'T'},{},()=>true).getContext();
    return (await ctx.executeManagedTool({publicToolName:name,toolCallId:'call'},args,new AbortController().signal)).result;
  }
  const page=await invoke('A','web_fetch',{url:'https://example.org/story'});
  assert.match(page.result,/retrieval truncated/);
  assert.match(page.result,/最后证据/);assert.doesNotMatch(page.result,/中间证据/);
  const ref=page.result.match(/web_[0-9a-f]{32}/)[0];
  const read=(id='A',offset=15000)=>invoke(id,'web_read',{ref,offset});
  web=createWeb({root,vault,store,local});
  assert.match((await invoke('A','web_read',{ref:'list',offset:0})).result,new RegExp(ref));
  assert.match((await read()).result,/中间证据/);
  assert.match((await read('A',30000)).result,/最后证据/);
  assert.equal((await read('B')).outcomeStatus,'failed');
  sessionId='other';assert.equal((await read()).outcomeStatus,'failed');sessionId='session';
  grantId='new';assert.equal((await read()).outcomeStatus,'failed');grantId='grant';
  const config={credential:'auto',search:'auto',fetch:'http'};
  web.save({...config,revision:0,denied:['A']});
  web.save({...config,revision:1,denied:[]});
  assert.equal((await read()).outcomeStatus,'failed');
  assert.equal(calls,1);
});

test('spill cleanup follows private file permissions, age and count limits without deleting unrelated files',async t=>{
  const {webSpill}=await import('../src/web/spill.mjs');
  const {stat,utimes,readdir}=await import('node:fs/promises');
  const root=await temp(t),cache=webSpill(root),dir=join(root,'web-spill'),owner=['team','agent','session'];
  const preview=cache.store(owner,{url:'https://example.org',statusCode:200,body:{kind:'text',content:'汉字🌱'.repeat(4000)}});
  const ref=preview.match(/web_[a-f0-9]{32}/)[0],path=join(dir,(await readdir(dir))[0]);
  assert.equal((await stat(path)).mode&0o777,0o600);
  const pieces=[];
  for(let offset=0;Number.isFinite(offset);){
    const section=cache.read(owner,{ref,offset});
    pieces.push(section.split('\n').slice(3).join('\n'));
    offset=Number(section.match(/nextOffset=(\d+|end)/)[1]);
  }
  assert.ok(pieces.join('').endsWith('汉字🌱'.repeat(4000)));
  await utimes(path,new Date(0),new Date(0));
  assert.throws(()=>cache.read(owner,{ref,offset:0}),{code:'WEB_REFERENCE_UNAVAILABLE'});
  await writeFile(join(dir,'keep.txt'),'untouched');
  for(let i=0;i<258;i++)await writeFile(join(dir,'a'.repeat(64)+'-web_'+i.toString(16).padStart(32,'0')+'.json'),'{}');
  webSpill(root);
  assert.equal((await readdir(dir)).length,257);
  assert.equal(await readFile(join(dir,'keep.txt'),'utf8'),'untouched');
});
