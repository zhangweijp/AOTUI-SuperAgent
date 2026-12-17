import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { managedNativeProviders } from '../src/model/native-providers.mjs';
import { discoverModels } from '../src/model/discovery.mjs';

const draft = { providerId:'compatible', baseURL:'https://fixture.invalid/prefix/v1/', apiKey:'synthetic-key' };

test('discovery uses the adapter protocol and only returns bounded, unique candidate IDs', async () => {
  for (const providerId of ['compatible','deepseek','openai','openrouter','xai']) {
    const result = await discoverModels({ ...draft, providerId }, async (url, { headers, redirect, signal }) => {
      assert.equal(redirect, 'error');
      assert.ok(signal instanceof AbortSignal);
      assert.equal(url, draft.baseURL + 'models');
      assert.deepEqual(headers, {authorization:'Bearer ' + draft.apiKey});
      return Response.json({ data:[null,{id:'one',name:draft.apiKey},{id:'one'},{id:draft.apiKey},{id:'bad\n'}, {id:1}] });
    });
    assert.deepEqual(result,{ modelIds:['one'], truncated:false });
  }
  const probe = data => discoverModels(draft, async () => Response.json(data));
  assert.deepEqual(await probe({models:{'one/two':{},bad:null}}), {modelIds:['one/two'],truncated:false});
  const many = await probe({data:Array.from({length:1001},(_,i)=>({id:'m'+i}))});
  assert.equal(many.modelIds.length,1000);
  assert.equal(many.truncated,true);
  assert.deepEqual(await discoverModels({...draft,providerId:'openrouter'},async()=>Response.json({data:[
    {id:'no-tools',supported_parameters:[]},{id:'unverified:free'},{id:'a/good:free',supported_parameters:['tools'],pricing:{prompt:'0',completion:'0'}}
  ]})),{modelIds:['a/good:free'],truncated:false});
});

test('invalid drafts, upstream errors, non-JSON and oversized streams fail without exposing secrets', async () => {
  let calls=0;
  for (const invalid of [{baseURL:'http://example.org'}, {baseURL:'https://example.org?'}, {baseURL:'https://x:y@example.org'},
    {baseURL:draft.baseURL+draft.apiKey},
    {providerId:'other'}, {providerId:'anthropic'}, {providerId:'google'}, {apiKey:'bad\nvalue'}, {apiKey:''}]) {
    await assert.rejects(discoverModels({...draft,...invalid}, async()=>{ calls++; }, []),{code:'VALIDATION_ERROR'});
  }
  assert.equal(calls,0);
  for (const [response, code] of [
    [new Response(draft.apiKey,{status:401}),'MODEL_LIST_AUTH'], [new Response('',{status:429}),'MODEL_LIST_LIMIT'],
    [new Response(draft.apiKey,{status:500}),'MODEL_LIST_UNAVAILABLE'],[new Response('html'),'MODEL_LIST_UNSUPPORTED'],
    [new Response(' '.repeat(4*1024*1024) + '{"data":[]}'),'MODEL_LIST_UNSUPPORTED'],
    [Response.json({error:draft.apiKey}),'MODEL_LIST_UNSUPPORTED'], [null,'MODEL_LIST_UNAVAILABLE'],
  ]) {
    await assert.rejects(discoverModels(draft,async()=>{if (!response) throw Error(draft.apiKey); return response;}),
      error=>error.code===code && !String(error).includes(draft.apiKey));
  }
});

test('desktop discovery never persists drafts or follows redirects, edits are fenced and replayable', {timeout:30000}, async t => {
  const dir=await realpath(await mkdtemp(join(tmpdir(),'model-discovery-')));
  const root=join(dir,'space'), descriptor=join(dir,'endpoint.json');
  const traffic=[];
  const provider=createServer((req,res)=>{
    traffic.push([req.method,req.url,req.headers.authorization]);
    if (req.url==='/redirect/models') return res.writeHead(302,{location:'/stolen'}).end();
    res.end(JSON.stringify({data:[{id:'one'},{id:draft.apiKey}]}));
  });
  provider.listen(0,'127.0.0.1');
  await once(provider,'listening');
  const child=spawn(process.execPath,[fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url)),
    '--data-dir',root,'--descriptor',descriptor],{stdio:['ignore','pipe','pipe']});
  const exit=once(child,'exit');
  let log='';
  child.stderr.on('data',chunk=>{log+=chunk;});
  t.after(async()=>{
    child.kill('SIGTERM');
    await exit;
    provider.closeAllConnections();
    provider.close();
    await rm(dir,{recursive:true,force:true});
    assert.doesNotMatch(log,/synthetic-key|rotation-secret/);
  });
  await Promise.race([once(child.stdout,'data',{signal:AbortSignal.timeout(10000)}),exit.then(()=>{throw Error(log);})]);
  const {apiUrl,token}=JSON.parse(await readFile(descriptor));
  async function call(path,input,status=200,localToken=token) {
    const response=await fetch(apiUrl+'/system/'+path,{method:input?'POST':'GET',body:JSON.stringify(input),
      headers:{'content-type':'application/json','x-aotui-local-token':localToken}});
    const result=await response.text();
    assert.doesNotMatch(result,/synthetic-key|rotation-secret|credentialRef/);
    assert.equal(response.status,status,result);
    return JSON.parse(result);
  }
  const origin='http://127.0.0.1:'+provider.address().port;
  const probe={...draft,baseURL:origin+'/proxy/v1',operationKey:'probe'};
  const path='model-profiles/discover';
  await call(path,probe,403,'wrong');
  await call(path,{...probe,baseURL:origin+'/redirect'},502);
  assert.deepEqual(await call(path,probe),{modelIds:['one'],truncated:false});
  const bootstrap = await call('bootstrap-status');
  assert.deepEqual(bootstrap.managedNativeProviderIds, managedNativeProviders());
  assert.deepEqual(bootstrap.modelProfiles,[]);
  const keys=()=>readdir(join(root,'model-credentials'));
  assert.deepEqual(await keys(),[]);
  const save=(input,status)=>call('model-profiles',input,status);
  for (const bad of [{label:'Key '+draft.apiKey}, {modelId:draft.apiKey}, {baseURL:origin+'/'+draft.apiKey},
    {operationKey:draft.apiKey}, {providerId:draft.apiKey}]) {
    await save({...probe,modelId:'one',...bad},400);
  }
  assert.deepEqual(await keys(),[]);
  const {profile}=await save({...probe,modelId:'one',label:'First',operationKey:'save'});
  const edit={profileId:profile.profileId,providerId:probe.providerId,modelId:'one',baseURL:probe.baseURL,
    expectedRevision:1,expectedLabel:'First',label:'Updated',operationKey:'rename',keepCredential:true};
  await save({...edit,baseURL:origin+'/wrong'},400);
  await save({...edit,label:draft.apiKey},400);
  await save({...edit,modelId:'two'},400);
  const renamed=await save(edit);
  assert.equal(renamed.profile.configurationRevision,1);
  assert.deepEqual((await save(edit)).profile,renamed.profile);
  const rotation={...edit,keepCredential:undefined,apiKey:'rotation-secret',operationKey:'rotate'};
  await save(rotation,409);
  assert.equal((await keys()).length,1);
  rotation.expectedLabel='Updated';
  const rotated=await save(rotation);
  assert.equal(rotated.profile.configurationRevision,2);
  assert.deepEqual((await save(rotation)).profile,rotated.profile);
  await save({...rotation,operationKey:'stale'},409);
  assert.equal((await keys()).length,2);
  assert.deepEqual((await call('bootstrap-status')).modelProfiles,[rotated.profile]);
  assert.deepEqual(traffic,['/redirect/models','/proxy/v1/models'].map(route=>['GET',route,'Bearer '+draft.apiKey]));
});
