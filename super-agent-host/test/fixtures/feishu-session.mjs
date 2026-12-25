import {startHostProcess} from '../../src/launcher/index.mjs';
import {provisionHostSpace} from '../../src/storage/index.mjs';
import {readFile,realpath,mkdtemp,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {scriptedActors} from './office-scripted-actors.mjs';
import {until,closeHost} from './real-host.mjs';
import assert from 'node:assert/strict';

export const appId='cli_0123456789abcdef';
export const secret='fixture-secret-only';
export async function session({multi=false,app}={}) {

  const dir=await realpath(await mkdtemp(join(tmpdir(),'feishu-')));
  const root=join(dir,'space'), descriptor=join(dir,'api.json'), model=scriptedActors();
  provisionHostSpace(root);
  model.server.listen(0,'127.0.0.1');
  await once(model.server,'listening');
  const sent=[],acks=new Map();
  let connections=0, owner, apiUrl, token, base, serial=0,profile;
  async function start(bundle){
    const backend=bundle && join(await realpath(bundle),'Contents/Resources/backend');
    owner=startHostProcess({root,entry:fileURLToPath(new URL(multi?'./channels-host.mjs':'./feishu-host.mjs',import.meta.url)),
      ...(backend && {execPath:join(backend,'node/bin/node')}),
      args:[...(backend?['--fixture-daemon',join(backend,'super-agent-host/src/daemon.mjs')]:[]),'--data-dir',root,'--descriptor',descriptor]});
    owner.child.on('message',m=>{
      if(m.type==='connected') connections++;
      if(m.type==='ack') acks.set(m.id,m.code);
      if(m.type==='sent') sent.push(m);
    });
    ({apiUrl,token}=await until(()=>readFile(descriptor,'utf8').then(JSON.parse,()=>null),Boolean,'Host ready'));
  }
  async function api(path,body,status) {
    const response=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',headers:{'x-aotui-local-token':token,
      'content-type':'application/json'},body:body?JSON.stringify({operationKey:'op-'+(++serial),...body}):undefined});
    const result=await response.json();
    assert.ok(status?response.status===status:response.ok,path+' '+JSON.stringify(result.error));
    return result;
  }
  const company=async name=>'tenants/'+(await api('companies',{name,employeeNames:{companyHead:'Chief'},modelProfileId:profile.profileId})).tenantId+'/';
  const status=()=>api(base+'feishu');
  const change=async (action,options={},code)=>api(base+'feishu',{action,revision:(await status()).revision,...options},code);
  const online=()=>until(status,s=>s.connection==='online','SDK online');
  const chat=async body=>api(base+'chief/messages?limit=100',body);
  async function incoming(id,text,{user='ou_bound',tenant='fixture',app=appId,sender='user',...message}={}) {
    const n=++serial;
    owner.child.send({type:'packet',id:n,packet:{schema:'2.0',header:{app_id:app,tenant_key:tenant,event_type:'im.message.receive_v1'},
      event:{sender:{sender_id:{open_id:user},tenant_key:tenant,sender_type:sender},message:{message_id:'om_'+id,
        chat_id:'oc_bound',chat_type:'p2p',message_type:'text',create_time:String(Date.now()),content:JSON.stringify({text}),...message}}}});
    assert.equal(await until(()=>acks.get(n),Boolean,'SDK acknowledgement'),200);
  }
  async function pair(user='ou_bound'){
    const {code}=await change('pair');
    await incoming('pair'+serial,code,{user});
    const {requestedAt}=await status();
    assert.ok(requestedAt);
    assert.ok((await change('confirm',{requestedAt})).bound);
  }
  async function control(action) {
    const route=base+'governance/host';
    const agent=(await api(route)).agents.find(a=>a.displayName==='Chief');
    return api(route+'/actions',{action,agentId:agent.agentId,expectedControlRevision:agent.operationalControl.controlRevision,reason:'isolated test'});
  }
  async function close() {
    model.stop();
    try {if (owner) await closeHost(owner);}
    finally {model.server.close(); await rm(dir,{recursive:true,force:true});}
  }
  try {
    await start(app);
    ({profile}=await api('system/model-profiles',{providerId:'compatible',modelId:'fixture',
      baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1',apiKey:'loopback-only'}));
    base=await company('松林工作室');
    return {api,base,apiUrl,token,root,model,chat,company,control,sent,status,change,online,incoming,pair,close,
      async stop(){ await closeHost(owner); owner=undefined; },
      async reconnect() {
        const prior=connections;
        owner.child.send({type:'disconnectWS'});
        await until(()=>connections,n=>n>prior,'WS auto reconnect');
        await online();
      },
      command:m=>owner.child.send(m),restart:async({bundle=app}={})=>{await closeHost(owner);await start(bundle);if(!multi)await online();}};
  } catch(e) {await close();throw e;}
}
