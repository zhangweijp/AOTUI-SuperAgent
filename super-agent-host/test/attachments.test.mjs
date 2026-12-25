import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {provisionHostSpace} from '../src/storage/index.mjs';
import {startHostProcess} from '../src/launcher/index.mjs';
import {until,closeHost} from './fixtures/real-host.mjs';
import {createAttachments} from '../src/attachments/service.mjs';
async function temp(t){
  const dir=await realpath(await mkdtemp(join(tmpdir(),'attachment-host-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

test('file-only Owner messages reach the real Host, are idempotent and support sequential reads',async t=>{
  const dir=await temp(t),root=join(dir,'space'),descriptor=join(dir,'api.json');
  provisionHostSpace(root);
  const events=[];
  let host,entry=fileURLToPath(new URL('./fixtures/attachment-host.mjs',import.meta.url)),execPath;
  if(process.env.AOTUI_DESKTOP_TEST_APP){
    const backend=join(process.env.AOTUI_DESKTOP_TEST_APP,'Contents/Resources/backend');
    const fixture=(await readFile(entry,'utf8')).replace('./catalog-streams.mjs',new URL('./fixtures/catalog-streams.mjs',import.meta.url).href)
      .replace('../../src/daemon.mjs',pathToFileURL(join(backend,'super-agent-host/src/daemon.mjs')).href);
    entry=join(dir,'attachment-fixture.mjs');
    execPath=join(backend,'node/bin/node');
    await writeFile(entry,fixture);
  }
  async function start(){
    host=startHostProcess({root,entry,execPath,
      args:['--data-dir',root,'--descriptor',descriptor]});
    host.child.on('message',m=>{if(m.type==='model')events.push(m)});
    const {apiUrl,token}=await until(()=>readFile(descriptor,'utf8').then(JSON.parse,()=>null),Boolean,'ready');
    return async(path,body)=>{
      const response=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',body:JSON.stringify(body),
        headers:{'x-aotui-local-token':token,'content-type':'application/json'}});
      const data=await response.json();assert.ok(response.ok,JSON.stringify(data));return data;
    };
  }
  try{
    const api=await start();
    const {profile}=await api('system/model-profiles',{operationKey:'openai',providerId:'openai',modelId:'gpt-6-luna',baseURL:'https://api.openai.com/v1',apiKey:'model-only'});
    const company=await api('companies',{operationKey:'team',name:'Sample',employeeNames:{companyHead:'Chief'},modelProfileId:profile.profileId});
    const path='tenants/'+company.tenantId+'/chief/messages';
    const {apiUrl,token}=JSON.parse(await readFile(descriptor,'utf8'));
    const submit=async(fileText)=>{
      const body=new FormData();
      body.append('message',JSON.stringify({operationKey:'send',content:'',names:['证据.txt','empty.csv']}));
      body.append('file',new File([fileText],'upload'));
      body.append('file',new File([],'upload'));
      return fetch(apiUrl+'/'+path,{method:'POST',body,headers:{'x-aotui-local-token':token}});
    };
    const text='验收证据'+'汉'.repeat(1361)+'结尾证据';
    const response=await submit(text);
    const receipt=await response.json();
    assert.equal(response.status,200,JSON.stringify(receipt));
    assert.equal(receipt.message.content,'');
    assert.deepEqual(receipt.message.attachments,[{name:'证据.txt',bytes:Buffer.byteLength(text)},{name:'empty.csv',bytes:0}]);
    assert.equal((await (await submit(text)).json()).message.messageId,receipt.message.messageId);
    assert.equal((await submit('changed')).status,409);
    await until(()=>events,r=>r.length>=3,'read attachment: '+JSON.stringify(events));
    assert.ok(events[0].names.includes('read_attachment') && events[0].ref,JSON.stringify(events));
    assert.ok(!events[0].evidence && events[1].evidence && !events[1].tail && events[2].tail,JSON.stringify(events));
    await closeHost(host);host=undefined;
    const again=await start();
    const own=(await again(path)).items.filter(item=>item.sender.kind==='human_owner');
    assert.equal(own.length,1);
    assert.deepEqual(own[0].attachments,receipt.message.attachments);
  }finally{if(host)await closeHost(host);}
});

test('attachments: scoped grants, binary integrity, filenames, unavailable files and restart', async t=>{
  const root=await temp(t);
  const grant={enabled:true,grantStatus:'active',grantId:'g',incarnationId:'inc'};
  const host={root,store:{getInstallation:()=>({...grant})},office:{readOrganization:async()=>({employees:[{agentId:'a',active:true,isCompanyHead:true}]})}};
  const files=createAttachments(host);
  const message=await files.prepare('one',{operationKey:'op',content:'读取',names:['../../file.bin'],files:[new File([Uint8Array.of(0,255,1)],'upload')]});
  assert.ok(!message.content.includes('..'));
  const ref=message.content.match(/file_[a-f0-9]{64}/)[0];
  const restarted=createAttachments(host);
  const get=(tenantId,agentId)=>restarted.source({agentId,tenantId},()=>true).getContext();
  const source=await get('one','a');
  const read=async (ctx,token=ref)=> (await ctx.executeManagedTool({publicToolName:'read_attachment',toolCallId:'call'},
    {ref:token,index:1,offset:0},new AbortController().signal)).result;
  assert.deepEqual(JSON.parse((await read(source)).result),{encoding:'base64',content:'AP8B',offset:0,nextOffset:null,name:'file.bin',bytes:3});
  assert.equal((await read(await get('one','b'))).outcomeStatus,'failed');
  assert.equal((await read(await get('two','a'))).outcomeStatus,'failed');
  assert.equal((await read(source,'../../foo')).outcomeStatus,'failed');
  grant.grantId='revoked';
  assert.equal((await read(source)).outcomeStatus,'failed');
});
