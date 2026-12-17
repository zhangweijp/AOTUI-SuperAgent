import assert from 'node:assert/strict';
import { TEAM_MANAGEMENT_ENABLED } from '../../apps/human-console/src/renderer/features/organization/team-access.ts';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createFreeProfile, desktopOptions, ensureChiefPage, officePair, visiblePair, withWindow } from './desktop-ui.mjs';
import { allChiefMessages } from './local-host.mjs';
import { openRouterBaseURL, selectFreeModel } from '../../super-agent-host/src/model/free-openrouter.mjs';
import { scriptedActors } from '../../super-agent-host/test/fixtures/office-scripted-actors.mjs';
import { until } from '../../super-agent-host/test/fixtures/real-host.mjs';

const base=['--app','signed.app','--out','output'];
const name='fixture/tools:free';
const live=desktopOptions([...base,'--free-smoke','--model',name,'--key-file','fixture-path']);
const localFixtureValue='synthetic-credential-placeholder';

test('offline remains the default and a live run requires one named free model plus an explicit file',()=>{
  assert.equal(desktopOptions(base).live,false);
  assert.equal(live.live,true);
  for(const args of [
    ['--model',name,'--key-file','fixture-path'],['--free-smoke','--model',name],['--free-smoke','--key-file','fixture-path'],
    ...['openrouter/free','openrouter/auto','vendor/paid','vendor/model:online:free','vendor/model:FREE','https://example.org/v1:free']
      .map(model=>['--free-smoke','--model',model,'--key-file','fixture-path']),
    ['--timeout-seconds','20'],['--free-smoke','--key-file','fixture-path','--model',name,'--timeout-seconds','unbounded'],
  ]) assert.throws(()=>desktopOptions([...base,...args]));
});

function catalog(price='0',id=name) {
  return {id,supported_parameters:['tools'],pricing:{prompt:'0.00',completion:price,request:'0.0'}};
}
function fixture(models, options={}) {
  const calls=[];
  const installed={
    openRouterBaseURL:options.endpoint??openRouterBaseURL,
    selectFreeModel:({modelId})=>selectFreeModel({modelId,fetchImpl:async(url,init)=>{
      calls.push('official-catalog');assert.equal(url,openRouterBaseURL+'/models');assert.equal(init.redirect,'error');
      assert.equal(init.headers,undefined);return Response.json({data:models});
    }}),
    readFreeTestCredential(path){calls.push('private-input');assert.equal(path,'fixture-path');return localFixtureValue;},
  };
  const api=async(path,body)=>{
    calls.push('local-profile');
    assert.equal(path,'system/model-profiles'); assert.equal(body.baseURL,openRouterBaseURL);
    assert.equal(body.providerId,'openrouter');assert.equal(body.modelId,name);assert.equal(body.apiKey,localFixtureValue);
    return {profile:{profileId:'test-profile',status:'valid',providerId:'openrouter',modelId:options.echo??name,baseURL:body.baseURL}};
  };
  return {api,installed,calls};
}
test('strict official catalog selection precedes the private input and the one authenticated Host route',async()=>{
  const ok=fixture([catalog()]);
  assert.equal(await createFreeProfile(ok.api,live,ok.installed),'test-profile');
  assert.deepEqual(ok.calls,['official-catalog','private-input','local-profile']);
  for(const invalid of [
    fixture([catalog('0.0001')]),fixture([catalog('0','other/model:free')]),
    fixture([{...catalog(),supported_parameters:[]}]),fixture([{...catalog(),pricing:{prompt:'0',completion:'0',image:'0.001'}}]),
  ]){
    await assert.rejects(createFreeProfile(invalid.api,live,invalid.installed),/FREE_CATALOG_UNVERIFIED/);
    assert.deepEqual(invalid.calls,['official-catalog']);
  }
  const redirected=fixture([catalog()],{endpoint:'https://other.invalid/v1'});
  await assert.rejects(createFreeProfile(redirected.api,live,redirected.installed),/FREE_PROFILE_GUARD_FAILED/);
  assert.deepEqual(redirected.calls,[]);
  const mismatch=fixture([catalog()],{echo:'vendor/paid'});
  await assert.rejects(createFreeProfile(mismatch.api,live,mismatch.installed),/FREE_PROFILE_UNVERIFIED/);
});

test('Office evidence requires one original goal and one later exact reply from that company’s Chief in the same DM',()=>{
  const req={goal:'请在这里回复“已收到 abc”。',expected:'已收到 abc',chiefEmployeeId:'chief-employee'};
  const original={messageId:'goal',conversationId:'original-dm',seq:4,content:req.goal,sender:{kind:'human_owner'}};
  const reply={messageId:'reply',conversationId:'original-dm',seq:5,content:req.expected+'。',sender:{kind:'agent',employeeId:'chief-employee'}};
  assert.deepEqual(officePair([reply],req),{});
  const unrelated=[
    {...reply,conversationId:'unrelated'}, {...reply,seq:3}, {...reply,sender:{kind:'human_owner'}},
    {...reply,sender:{kind:'agent',employeeId:'router'}},{...reply,content:req.goal},{...reply,content:req.expected+' plus other content'},
  ];
  assert.deepEqual(officePair([original,...unrelated],req),{original,reply:undefined});
  assert.deepEqual(officePair([original,...unrelated,reply],req),{original,reply});
  assert.throws(()=>officePair([original,{...original,messageId:'repeat'},reply],req),/DUPLICATE_OWNER_GOAL/);
  assert.throws(()=>officePair([original,reply,{...reply,messageId:'repeat',seq:6}],req),/DUPLICATE_CHIEF_REPLY/);
});

test('CLI failures emit a bounded classification without echoing argv or UI text',()=>{
  const script=fileURLToPath(new URL('./desktop-ui.mjs',import.meta.url));
  const r=spawnSync(process.execPath,[script,...base,'--unknown-option','untrusted-synthetic-value'],{encoding:'utf8'});
  assert.equal(r.status,1);assert.equal(r.stdout,'');
  assert.deepEqual(JSON.parse(r.stderr),{status:'FAIL',code:'DESKTOP_ACCEPTANCE_FAILED'});
});

test('the native verifier loads while the acceptance CLI is awaiting it at module scope',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'aotui-acceptance-import-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await Promise.all(['desktop-ui.mjs','local-host.mjs'].map(file=>copyFile(new URL(file,import.meta.url),join(dir,file))));
  const cli=join(dir,'run-office.mjs');
  await writeFile(cli,`export function readRoster() {}\nconst verifier = await import('./desktop-ui.mjs');\nif (typeof verifier.verifyFormalDeliveryWindow !== 'function') process.exitCode = 1;\n`);
  const result=spawnSync(process.execPath,[cli],{encoding:'utf8',timeout:5000});
  assert.equal(result.status,0,result.stderr);
});

test('packaged Host uses Electron proxy resolution for model lists and inference, never loopback', {
  skip:process.platform !== 'darwin' || !process.env.AOTUI_DESKTOP_TEST_APP, timeout:60000,
}, async t => {
  const app = await realpath(process.env.AOTUI_DESKTOP_TEST_APP);
  const profile = await realpath(await mkdtemp(join(tmpdir(),'aotui-proxy-')));
  const proxy = createServer((req,res)=>res.writeHead(403).end());
  const tunnels = [];
  proxy.on('connect',(req,socket) => {
    if (req.url.endsWith('.example.invalid:443')) tunnels.push({host:req.url,headers:req.headers});
    socket.on('error',()=>{});
    socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
  });
  proxy.listen(0,'127.0.0.1');
  await once(proxy,'listening');
  t.after(async () => {
    proxy.closeAllConnections();
    proxy.close();
    await rm(profile,{recursive:true,force:true});
  });
  const ctx = {app,profile,out:profile,descriptor:join(profile,'human-api.json'),replyTimeoutMs:15000,
    testProxyPort:proxy.address().port,
    executable:execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleExecutable',join(app,'Contents/Info.plist')],
      {encoding:'utf8'}).trim()};
  await withWindow(ctx,async(page,api) => {
    await until(()=>page.exists('#welcome-heading'),Boolean,'Loopback Host not available');
    const { modelProviders } = await api('system/bootstrap-status');
    const compatible = modelProviders.find(p => p.id === 'compatible');
    const draft = {apiKey:localFixtureValue,providerId:compatible.routes.find(r => r.protocol === 'responses')?.id ?? 'compatible'};
    await assert.rejects(api('system/model-profiles/discover',{
      ...draft,baseURL:'https://catalog.example.invalid/v1',operationKey:'list',
    }),/LOCAL_HTTP_502|LOCAL_HTTP_503/);
    assert.ok(tunnels.some(r=>r.host==='catalog.example.invalid:443'));
    const {profile: saved}=await api('system/model-profiles',{
      ...draft,baseURL:'https://inference.example.invalid/v1',operationKey:'save',modelId:'fixture',
    });
    const company = await api('companies',{operationKey:'setup',name:'Proxy check',modelProfileId:saved.profileId});
    const tenant='tenants/'+company.tenantId;
    await api(tenant+'/chief/messages',{operationKey:'test-post',content:'Synthetic proxy check'});
    await until(()=>tunnels.some(r=>r.host==='inference.example.invalid:443'),Boolean,'Inference skipped Electron proxy');
    assert.ok(!JSON.stringify(tunnels).includes(localFixtureValue));
    assert.ok(tunnels.every(r=>!r.headers.authorization && !r.headers['x-aotui-local-token']));
    assert.equal((await allChiefMessages(api,tenant)).length,1);
  });
});

test('a Host 9 / Office 4 desktop stays intact while the new app starts and reopens independently', {
  skip: process.platform !== 'darwin' || !process.env.AOTUI_DESKTOP_TEST_APP || !process.env.AOTUI_LEGACY_DESKTOP_TEST_APP,
  timeout: 90000,
}, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(),'aotui-ui-legacy-')));
  t.after(() => rm(root,{recursive:true, force:true}));
  const context = (app,profile) => ({
    app, profile, launchProfile:root, descriptor:join(profile,'human-api.json'), out:root, replyTimeoutMs:30000,
    executable:execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleExecutable',join(app,'Contents/Info.plist')],
      {encoding:'utf8'}).trim(),
  });
  const legacy = context(process.env.AOTUI_LEGACY_DESKTOP_TEST_APP,root);
  const current = context(process.env.AOTUI_DESKTOP_TEST_APP,join(root,'desktop-v21'));
  const profileInput = {operationKey:'saved', providerId:'compatible',modelId:'local-test',
    baseURL:'http://127.0.0.1:1/v1', apiKey:localFixtureValue};
  let priorId, newId;
  await withWindow(legacy,async (page,api) => {
    await page.evaluate(() => localStorage.setItem('legacy-test','old'));
    priorId = (await api('system/model-profiles',profileInput)).profile.profileId;
    const result = await api('companies',{name:'Legacy',overview:'',operationKey:'legacy',modelProfileId:priorId,
      employeeNames:{chief:'A',router:'B',executor:'C'}});
    assert.equal(result.status,'ready');
  });
  const oldSpace = join(root,'space');
  async function snapshot() {
    const entries = await readdir(oldSpace,{withFileTypes:true,recursive:true});
    const paths = entries.filter(item=>item.isFile()).map(item=>join(item.parentPath,item.name)).sort();
    return Promise.all(paths.map(async path=>[path,createHash('sha256').update(await readFile(path)).digest('hex')]));
  }
  const before = await snapshot();
  await withWindow(current,async (page,api) => {
    await until(()=>page.exists('#welcome-heading'),Boolean,'new version did not open');
    assert.ok(await page.hasText('旧版中查看'));
    assert.equal(await page.evaluate(()=>localStorage.getItem('legacy-test')),null);
    assert.deepEqual((await api('system/bootstrap-status')).modelProfiles,[]);
    newId = (await api('system/model-profiles',{...profileInput,modelId:'new-model'})).profile.profileId;
    await page.evaluate(() => localStorage.setItem('legacy-test','new'));
  });
  await withWindow(current,async (page,api) => {
    assert.deepEqual((await api('system/bootstrap-status')).modelProfiles.map(p=>p.profileId),[newId]);
    assert.equal(await page.evaluate(()=>localStorage.getItem('legacy-test')),'new');
  });
  assert.deepEqual(await snapshot(),before);
  await withWindow(legacy,async (page,api) => {
    assert.deepEqual((await api('system/bootstrap-status')).modelProfiles.map(p=>p.profileId),[priorId]);
    assert.equal(await page.evaluate(()=>localStorage.getItem('legacy-test')),'old');
  });
});

test('saved models and unconfirmed choices survive closing the signed app before first use', {
  skip: process.platform !== 'darwin' || !process.env.AOTUI_DESKTOP_TEST_APP, timeout: 60000,
}, async t => {
  const app = await realpath(process.env.AOTUI_DESKTOP_TEST_APP);
  const executable = execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleExecutable',join(app,'Contents/Info.plist')],
    {encoding:'utf8'}).trim();
  const profile = await realpath(await mkdtemp(join(tmpdir(),'aotui-ui-resume-')));
  const ctx = {app, executable, profile, descriptor:join(profile,'human-api.json'), out:profile, replyTimeoutMs:30000};
  const ids = {};
  let requests = 0;
  const server = createServer((req,res) => { requests++; res.writeHead(400).end(); });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(profile,{recursive:true,force:true});
  });
  const choices = '分别设置思考与执行模型（可选）';
  const waitFor = (page,selector) => until(() => page.exists(selector), Boolean, 'Missing ' + selector);
  await withWindow(ctx, async (page,api) => {
    await waitFor(page,'#welcome-heading');
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown',{key:'6',metaKey:true})));
    await waitFor(page,'#mp-provider');
    await page.set('#mp-provider','moonshotai-cn');
    await waitFor(page,'#mp-catalog');
    await until(()=>page.evaluate(()=>document.querySelector('#mp-catalog')?.options[1]?.value?.startsWith('kimi-')),
      Boolean,'Packaged Kimi catalog missing');
    assert.ok(await page.hasText('https://api.moonshot.cn/v1'));
    const { modelProviders } = await api('system/bootstrap-status');
    assert.deepEqual(await page.evaluate(()=>Array.from(document.querySelector('#mp-provider').options,o=>o.value).sort()),
      modelProviders.map(p=>p.id).sort());
    for (const id of ['primary','light']) {
      if (id === 'light') await page.click('添加模型','main');
      await waitFor(page,'#mp-provider');
      await page.set('#mp-provider','compatible');
      await waitFor(page,'#mp-baseurl');
      await page.set('#mp-baseurl','http://127.0.0.1:'+server.address().port+'/v1');
      await page.set('#mp-model',id);
      await page.set('#mp-apikey',localFixtureValue);
      await page.click(id === 'primary' ? '保存并继续' : '保存配置','main');
      await waitFor(page,'#default-model');
      const boot = await api('system/bootstrap-status');
      ids[id] = boot.modelProfiles.find(p => p.modelId === id).profileId;
      assert.equal(boot.companies.length,0);
      assert.ok(await page.boundProfile(ids.primary));
    }
    await page.click(choices,'main');
    await waitFor(page,'#execution-model');
    await page.set('#execution-model',ids.light);
  });
  await withWindow(ctx, async (page,api) => {
    await page.click('模型配置','nav');
    await waitFor(page,'#execution-model');
    assert.ok(await page.boundProfile(ids.primary));
    assert.equal(await page.evaluate(() => document.querySelector('#execution-model').value),ids.light);
    assert.equal(await page.exists('#mp-apikey'),false);
    assert.equal(await page.evaluate(key => JSON.stringify([localStorage,sessionStorage]).includes(key), localFixtureValue), false);
    await page.click(choices,'main');
    await page.click('直接开始','main');
    await waitFor(page,'main [aria-label="首次对话引导"]');
    const {companies} = await api('system/bootstrap-status');
    assert.equal(companies.length,1);
    const path = 'tenants/' + companies[0].tenantId;
    const {employees} = await api(path + '/organization');
    assert.equal(employees.length,3);
    assert.ok(employees.every(e => e.modelProfile.profileId === ids.primary));
    assert.deepEqual(await allChiefMessages(api,path),[]);
    assert.equal(requests,0);
  });
});

// Opt in with a signed local .app path. This fixture binds to IPv4 loopback and supplies its own synthetic replies.
for (const repair of [false, true]) test(repair
  ? 'packaged desktop recovers the same message after a rejected credential, without resending'
  : 'packaged window renders an Office tool reply on arrival and after native restart', {
  skip:process.platform!=='darwin' || !process.env.AOTUI_DESKTOP_TEST_APP,
}, async t=>{
  const app=await realpath(process.env.AOTUI_DESKTOP_TEST_APP);
  const executable=execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleExecutable',join(app,'Contents/Info.plist')],{encoding:'utf8'}).trim();
  const profile=await realpath(await mkdtemp(join(tmpdir(),'aotui-ui-offline-reply-')));
  t.after(()=>rm(profile,{recursive:true,force:true}));
  const ctx={app,executable,profile,descriptor:join(profile,'human-api.json'),out:profile,replyTimeoutMs:30000};
  const expected='已收到 '+randomUUID().slice(0,8),goal='请直接回复“'+expected+'”。';
  const issuedTools=[];
  let wireRequests=0,sawGoal=false,sawConversation=false;
  const server=createServer(async(req,res)=>{
    const bytes=[]; for await(const chunk of req) bytes.push(chunk);
    const input=JSON.parse(Buffer.concat(bytes));
    wireRequests++;
    if (req.headers.authorization !== 'Bearer local-offline-placeholder') {
      res.writeHead(401, {'content-type':'application/json'});
      res.end(JSON.stringify({error:{message:'Denied synthetic key'}}));
      return;
    }
    const names=new Set(input.tools?.map(tool=>tool.function.name));
    const view=input.messages.filter(m=>typeof m.content==='string').map(m=>m.content).join('\n');
    const conversationView=view.match(/<view view_id="([^"]+)" view_type="Conversation"/)?.[1];
    sawGoal ||= view.includes(goal);
    sawConversation ||= names.has('office-Conversation-send_message');
    let name,args;
    if(names.has('office-Home-open_detail') && !issuedTools.includes('office-Home-open_detail')){
      name='office-Home-open_detail';args={args:{target:'office.home.conversations[0]'},refSlots:['target']};
    }else if(conversationView && names.has('office-Conversation-send_message') && !issuedTools.includes('office-Conversation-send_message') && sawGoal){
      name='office-Conversation-send_message';args={view_id:conversationView,args:{content:expected,request_attention:false,operation_key:'reply-local'},refSlots:[]};
    }
    if(name)issuedTools.push(name);
    const delta=name?{role:'assistant',tool_calls:[{id:randomUUID(),index:0,type:'function',function:{name,arguments:JSON.stringify(args)}}]}:
      {role:'assistant',content:'Offline complete.'};
    const responseId=randomUUID();
    const frame=(delta,finish_reason)=>'data: '+JSON.stringify({id:responseId,object:'chat.completion.chunk',created:1,model:'fixture',
      choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(frame(delta,null)+frame({},name?'tool_calls':'stop')+'data: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  let path,chief,first,epoch;
  async function poll(read) {
    const deadline=Date.now()+25000;
    do {const value=await read();if(value)return value;await delay(150);} while(Date.now()<deadline);
    throw Error('Local desktop reply was not confirmed.');
  }
  await withWindow(ctx,async(page,api)=>{
    await page.click('模型配置','nav');
    await poll(()=>page.emptyMaskedKey());
    await page.set('#mp-provider', 'compatible');
    await page.set('#mp-baseurl','http://127.0.0.1:'+server.address().port+'/v1');
    await page.set('#mp-model','fixture');
    await page.set('#mp-label','Local UI test');
    await page.set('input[name=apiKey]',repair ? 'rejected-fixture-key' : 'local-offline-placeholder');
    await page.click('保存并继续', 'main');
    const profile=await poll(async()=>(await api('system/bootstrap-status')).modelProfiles.find(item=>item.label==='Local UI test'));
    await poll(()=>page.boundProfile(profile.profileId));
    await page.click('直接开始','main');
    const company=await poll(async()=>(await api('system/bootstrap-status')).companies.find(c=>c.status==='active'));
    path='tenants/'+encodeURIComponent(company.tenantId);
    chief=(await api(path+'/organization')).chief;
    epoch=(await api(path+'/governance/host')).hostEpoch;
    await ensureChiefPage(page);
    await poll(()=>page.exists('main [aria-label="首次对话引导"] button'));
    const example = await page.evaluate(()=>{
      const item = document.querySelector('main [aria-label="首次对话引导"] button');
      item.click();
      // The short label previews a full, editable prompt in the tooltip.
      return item.title;
    });
    assert.ok(example.trim(), 'The conversation starter should supply a nonempty prompt');
    await poll(()=>page.evaluate(text => document.querySelector('main textarea')?.value === text,example));
    assert.equal(wireRequests,0);
    assert.deepEqual(await allChiefMessages(api,path),[]);
    await page.set('textarea',goal);
    await page.click('发送消息给 SuperAgent');
    if (repair) {
      await page.click('修复模型配置', 'main');
      await poll(()=>page.emptyMaskedKey());
      assert.ok(await page.hasText('fixture'));
      assert.equal(wireRequests,1);
      assert.equal((await allChiefMessages(api,path)).length,1);
      await page.set('#mp-apikey','local-offline-placeholder');
      await page.click('更新密钥并重试','main');
      await poll(()=>page.exists('main textarea'));
      const updated=(await api('system/bootstrap-status')).modelProfiles;
      assert.equal(updated.length,1);
      assert.equal(updated[0].profileId,profile.profileId);
      assert.equal(updated[0].configurationRevision,2);
    }
    first=await poll(async()=>{
      const pair=officePair(await allChiefMessages(api,path),{goal,expected,chiefEmployeeId:chief.employeeId});
      return pair.original?.dispatchState==='handoff_completed' && pair.reply && pair;
    });
    await visiblePair(page,first,expected,'local-before-quit');
    await poll(async()=>(await api(path+'/governance/host')).capacity.activeRuns===0);
  }).catch(async error=>{
    const {readJournal}=await import('./journal-evidence.mjs');
    const ledger=readJournal(join(profile,'space'));
    throw new Error(JSON.stringify({wireRequests,sawGoal,sawConversation,issuedTools,
      originalToolOutcomes:ledger.toolOutcomes.map(r=>[r.tool,r.status,r.issue,r.field]),http:ledger.observedHttpStatuses}),{cause:error});
  });
  const {readJournal}=await import('./journal-evidence.mjs');
  const ledger=readJournal(join(profile,'space'));
  assert.ok(ledger.activity.some(row=>row.agentId===chief.agentId && row.acceptedRequests>0 && row.exactHandoffs>0));
  assert.ok(ledger.toolOutcomes.some(r=>r.agentId===chief.agentId && r.tool==='office-Conversation-send_message' && r.status==='succeeded'));
  assert.ok(ledger.observedHttpStatuses[200]>0);
  await withWindow(ctx,async(page,api)=>{
    assert.ok((await api(path+'/governance/host')).hostEpoch>epoch);
    const second=officePair(await allChiefMessages(api,path),{goal,expected,chiefEmployeeId:chief.employeeId});
    assert.deepEqual([second.original.messageId,second.reply?.messageId],[first.original.messageId,first.reply.messageId]);
    await ensureChiefPage(page); await visiblePair(page,second,expected,'local-after-reopen');
  });
});


test('the signed desktop revises the first personal draft and accepts the second in the original conversation after reopening', {
  skip: process.platform !== 'darwin' || !process.env.AOTUI_DESKTOP_TEST_APP, timeout: 90000,
}, async t => {
  const app = await realpath(process.env.AOTUI_DESKTOP_TEST_APP);
  const executable = execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleExecutable',join(app,'Contents/Info.plist')],
    {encoding:'utf8'}).trim();
  const profile = await realpath(await mkdtemp(join(tmpdir(),'aotui-ui-personal-')));
  const ctx = { app, executable, profile, descriptor: join(profile,'human-api.json'), out: profile, replyTimeoutMs: 30000 };
  const model = scriptedActors({additionalActors:['Johnny']}), johnny = model.actor('Johnny');
  model.server.listen(0,'127.0.0.1');
  await once(model.server,'listening');
  t.after(async () => {
    model.stop();
    await new Promise(resolve => model.server.close(resolve));
    await rm(profile,{recursive:true,force:true});
  });
  async function waitFor(read, label) {
    const deadline = Date.now()+15000;
    do {
      const observed = await read();
      if (observed) return observed;
      await delay(100);
    } while (Date.now()<deadline);
    assert.fail(label);
  }
  const card = id => '[data-message-id="' + id + '"]';
  const goal = 'Personally verify the synthetic invoice and send it to me for review.';
  const title = 'Personal invoice review';
  const feedback = 'Please include the synthetic invoice number INV04.';
  const draftText = ['I confirmed eight line items.', 'I confirmed eight line items on synthetic invoice INV04.'];
  let tenantPath, original, first, second, epoch;
  await withWindow(ctx, async (page, api) => {
    await page.click('模型配置','nav');
    await waitFor(() => page.emptyMaskedKey(), 'The model form did not load');
    const { profile: selected } = await api('system/model-profiles', {
      operationKey:'personal-ui-profile', label:'Personal review test', providerId:'compatible', modelId:'fixture',
      baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1', apiKey:'loopback-personal-ui-fixture',
    });
    await page.reload();
    await page.click('模型配置','nav');
    await waitFor(() => page.boundProfile(selected.profileId), 'The model page did not select the local test model');
    await page.click('直接开始','main');
    const company = await waitFor(async()=> (await api('system/bootstrap-status')).companies.find(row=>row.status==='active'),
      'The company did not become active');
    tenantPath = 'tenants/' + encodeURIComponent(company.tenantId);
    epoch = (await api(tenantPath+'/governance/host')).hostEpoch;
    await ensureChiefPage(page);
    await page.set('textarea',goal);
    await page.click('发送消息给 SuperAgent');
    original = await waitFor(async()=> (await allChiefMessages(api,tenantPath)).find(row=>row.content===goal),
      'The original goal was not recorded');
    const pendingDraft = text => waitFor(async()=> (await allChiefMessages(api,tenantPath)).find(row=>
      row.conversationId===original.conversationId && row.content===text && row.draftReview?.status==='pending_review'),
    'The current draft was not recorded');
    const submit = (text, operationKey) => johnny.step('TaskDetail','submit_work',()=>({operation_key:operationKey,result:text}),{name:title});
    await johnny.demand('Owner');
    await johnny.open('Home','Owner');
    await johnny.step('Home','create_task',p=>({operation_key:'personal-ui-task',title,brief:'Verify the authorized synthetic invoice.',
      assignee:p.ref('Home','My employee reference for personal commitments'),
      origin_message:p.ref('Conversation','Owner message '+original.seq,'Owner')}),{refs:['assignee','origin_message']});
    await johnny.open('Home',title);
    await submit(draftText[0], 'ui-first-draft');
    await johnny.finish();
    first = await pendingDraft(draftText[0]);

    const oldCard=card(first.messageId);
    await page.click('退修',oldCard);
    await page.set(oldCard+' textarea',feedback);
    await page.click('提交退修',oldCard);
    const revised = await waitFor(async()=> (await allChiefMessages(api,tenantPath)).find(row=>row.content===feedback),
      'The Owner feedback was not saved');
    assert.equal(revised.conversationId,original.conversationId);
    await johnny.demand(title);
    await johnny.open('Home',title);
    await submit(draftText[1], 'ui-second-draft');
    await johnny.finish();
    second = await pendingDraft(draftText[1]);
    assert.notEqual(first.draftReview.submissionId,second.draftReview.submissionId);
    assert.equal(first.draftReview.taskId,second.draftReview.taskId);
    await waitFor(async() => (await api(tenantPath+'/governance/host')).capacity.activeRuns===0,'The first Host did not settle');
  });
  await withWindow(ctx, async (page, api) => {
    assert.ok((await api(tenantPath+'/governance/host')).hostEpoch>epoch);
    const before = await allChiefMessages(api,tenantPath);
    await ensureChiefPage(page);
    await page.click('接受此稿',card(second.messageId));
    const delivered = await waitFor(async()=> (await api(tenantPath+'/tasks/'+second.draftReview.taskId)).task.deliveryReceipt,
      'The exact approved draft was not recorded');
    assert.equal(delivered.deliveryMessageId,second.messageId);
    const after = await allChiefMessages(api,tenantPath);
    assert.deepEqual(after.map(row=>row.messageId),before.map(row=>row.messageId));
    assert.deepEqual(after.filter(row=>row.deliveredForRootTaskId).map(row=>row.messageId),[second.messageId]);
    assert.ok(after.every(row=>row.conversationId===original.conversationId));
    await page.click('查看证据链',card(second.messageId));
    await waitFor(() => page.exists('[data-task-id="'+second.draftReview.taskId+'"]'),'The accepted draft did not open its task');
    t.diagnostic(JSON.stringify({ originalMessageId:original.messageId, firstDraft:first.messageId,
      acceptedDraft:delivered.deliveryMessageId, receiptId:delivered.receiptId }));
  });
});

test(!TEAM_MANAGEMENT_ENABLED ? 'the signed desktop keeps the team read-only after reopening' :
  'the signed desktop retains the new department, transfer and appointment after reopening', {
  skip: process.platform !== 'darwin' || !process.env.AOTUI_DESKTOP_TEST_APP, timeout: 120000,
}, async t => {
  const app = await realpath(process.env.AOTUI_DESKTOP_TEST_APP);
  const executable = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleExecutable', join(app, 'Contents/Info.plist')],
    { encoding: 'utf8' }).trim();
  const profile = await realpath(await mkdtemp(join(tmpdir(), 'aotui-ui-organization-')));
  const ctx = { app, executable, profile, descriptor: join(profile, 'human-api.json'), out: profile, replyTimeoutMs: 30000 };
  const model = scriptedActors({ additionalActors: ['Johnny', 'Morgan', 'Skyler', 'Casey'] });
  model.server.listen(0, '127.0.0.1');
  await once(model.server, 'listening');
  t.after(async () => {
    model.stop();
    await new Promise(resolve => model.server.close(resolve));
    await rm(profile, { recursive: true, force: true });
  });

  async function waitFor(read, label) {
    const deadline = Date.now() + 15000;
    do {
      const observed = await read();
      if (observed) return observed;
      await delay(100);
    } while (Date.now() < deadline);
    assert.fail(label);
  }

  async function select(page, name, value) {
    await waitFor(() => page.evaluate((name, value) => {
      const selects = [...document.querySelectorAll('dialog[open] select')].filter(field =>
        (!name || field.name === name) && field.checkVisibility() &&
        [...field.options].some(option => option.value === value && !option.disabled));
      if (selects.length !== 1) return false;
      const [field] = selects;
      field.value = value;
      field.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }, name, value), 'Missing unique visible option for ' + (name || value));
  }

  async function verifyReadOnlyTeam(page) {
    await waitFor(() => page.hasText('共享工作方式'), 'Organization panel did not open');
    const actions = await page.evaluate(() => [...document.querySelectorAll('main button, main summary')]
      .map(el => el.getAttribute('aria-label') || el.textContent.trim())
      .filter(text => /^(编辑|新建|新增|更正|调岗|授权|添加|交接|任命)/.test(text)));
    assert.deepEqual(actions, []);
  }

  const teamTree = 'nav[aria-label="组织架构"]';
  const dialog = 'dialog[open]';
  const unitName = '证据审查部', headName = 'Morgan', employeeName = 'Skyler';
  const roleName = '证据审核', positionName = '凭据审核员';
  let tenantPath, epoch, unit, position, employee, role, targetPosition, appointment;
  await withWindow(ctx, async (page, api) => {
    await page.click('模型配置','nav');
    await waitFor(() => page.emptyMaskedKey(), 'The model form did not load');
    const { profile: selected } = await api('system/model-profiles', {
      operationKey: 'organization-ui-profile', label: 'Organization test', providerId: 'compatible', modelId: 'fixture',
      baseURL: 'http://127.0.0.1:' + model.server.address().port + '/v1', apiKey: 'loopback-organization-ui-fixture',
    });
    await page.reload();
    await page.click('模型配置','nav');
    await waitFor(() => page.boundProfile(selected.profileId), 'The model page did not select the local model');
    await page.click('直接开始','main');
    const company = await waitFor(async () => (await api('system/bootstrap-status')).companies.find(row => row.status === 'active'),
      'The company did not become active');
    tenantPath = 'tenants/' + encodeURIComponent(company.tenantId);
    const readOrganization = () => api(tenantPath + '/organization');
    const initial = await readOrganization();
    assert.equal(initial.employees.length, 3);
    const root = initial.orgUnits.find(row => row.parentId === null);
    assert.ok(root);
    epoch = (await api(tenantPath + '/governance/host')).hostEpoch;
    await page.click('团队');
    await page.click('公司组织', teamTree);
    if (!TEAM_MANAGEMENT_ENABLED) return verifyReadOnlyTeam(page);
    if (initial.delegation) {
      await waitFor(() => page.evaluate(id => {
        const field = document.querySelector('details input[name=create]');
        if (!field) return false;
        const form = field.form;
        field.closest('details').open = true;
        field.click();
        form.elements.namedItem('model').value = id;
        form.elements.namedItem('active').value = '3';
        form.elements.namedItem('daily').value = '1';
        form.requestSubmit();
        return true;
      }, selected.profileId), 'Missing Chief policy settings');
      const granted = await waitFor(async () => (await readOrganization()).delegation.policy, 'Owner grant was not saved');
      assert.deepEqual(granted.createUnitParentIds, [root.unitId]);
      assert.equal(granted.hireUnderParentIds, undefined);
      assert.deepEqual(granted.unitIds, []);
      assert.equal(granted.maxCreatesPerDay, 1);
    }
    await page.click('新建工作方式');
    await page.set(dialog + ' [name=roleName]', roleName);
    await page.set(dialog + ' [name=instruction]', '先区分原始凭据和转录，再记录复核证据。');
    await page.set(dialog + ' [name=workLoop]', '读当前任务，核对凭据，提交可复核的结论。');
    await page.click('创建', dialog);
    role = await waitFor(async () => (await readOrganization()).roleKinds.find(row => row.name === roleName),
      'The new work mode was not published');
    assert.equal(role.currentVersion, 1);

    await waitFor(async () => !(await page.exists(dialog)), 'The work-mode form did not close');
    await page.click('新建部门');
    await page.set(dialog + ' [name=unitName]', unitName);
    await page.set(dialog + ' [name=charterBody]', '核对合成档案的采购单与收货凭据。');
    await page.set(dialog + ' [name=employeeName]', headName);
    await page.set(dialog + ' [name=positionName]', positionName);
    await page.set(dialog + ' [name=positionBrief]', '独立复核两类凭据，记录差异。');
    await page.click('确认', dialog);
    const staffed = await waitFor(async () => {
      const snapshot = await readOrganization();
      const newUnit = snapshot.orgUnits.find(row => row.name === unitName);
      const head = snapshot.employees.find(row => row.displayName === headName);
      const newPosition = snapshot.positions.find(row => row.name === positionName);
      return newUnit && head && newPosition && { newUnit, head, newPosition };
    }, 'The new department did not acquire its first appointee and position');
    ({ newUnit: unit, newPosition: position } = staffed);
    assert.equal(unit.parentId, root.unitId);
    const reviewer = model.actor(initial.chief.displayName);
    assert.ok(reviewer);
    await reviewer.demand('Published department');
    const publication = await reviewer.take();
    assert.match(publication.view('Home').body, /证据审查部/);
    assert.match(publication.view('OrganizationDetail', unitName).body, /核对合成档案的采购单与收货凭据/);
    await reviewer.finish();
    assert.equal(unit.headEmployeeId, staffed.head.employeeId);
    assert.equal(staffed.head.positionId, position.positionId);
    assert.deepEqual(position.apps, ['office']);
    const unitInTree = teamTree + ' [data-unit-id="' + root.unitId + '"] [data-unit-id="' + unit.unitId + '"]';
    await waitFor(() => page.exists(unitInTree), 'The new department did not appear under its parent');
    await page.click(unitName, teamTree);
    await page.click('改选工作方式', '[data-position-id="' + position.positionId + '"]');
    await select(page, 'roleKindId', role.roleKindId);
    await page.click('确认改选', dialog);
    await waitFor(async () => (await readOrganization()).positions.some(row =>
      row.positionId === position.positionId && row.roleKindId === role.roleKindId), 'The position did not adopt the shared work mode');
    await waitFor(async () => !(await page.exists(dialog)), 'The role change form did not close');

    await page.click('新增员工');
    await select(page, 'staffingMode', 'existing');
    await select(page, 'positionId', position.positionId);
    await page.set(dialog + ' [name=employeeName]', employeeName);
    await page.click('确认', dialog);
    employee = await waitFor(async () => (await readOrganization()).employees.find(row => row.displayName === employeeName),
      'The existing position was not used for the new employee');
    assert.equal(employee.positionId, position.positionId);
    assert.equal(employee.directSupervisorId, staffed.head.employeeId);
    assert.equal(employee.roleKindId, role.roleKindId);

    await waitFor(async () => !(await page.exists(dialog)), 'The staffed employee form did not close');
    await page.click(unitName, teamTree);
    await page.click('新增员工');
    await page.set(dialog + ' [name=employeeName]', 'Casey');
    await page.set(dialog + ' [name=positionName]', '初审专员');
    await page.set(dialog + ' [name=positionBrief]', '检查原始凭据是否齐全，并记录待补项。');
    await page.click('确认', dialog);
    targetPosition = await waitFor(async () => (await readOrganization()).positions.find(row => row.name === '初审专员'),
      'The department did not acquire a second position');
    await waitFor(async () => !(await page.exists(dialog)), 'The second position form did not close');
    assert.ok(await page.evaluate(id => {
      const row = document.querySelector('nav [data-employee-id="' + id + '"]');
      if (!row?.checkVisibility()) return false;
      row.click();
      return true;
    }, employee.employeeId));
    await page.click('调岗');
    await select(page, null, targetPosition.positionId);
    await page.click('确认调岗', dialog);
    await waitFor(async () => (await readOrganization()).employees.some(row =>
      row.employeeId === employee.employeeId && row.positionId === targetPosition.positionId),
      'The employee did not move to the new position');
    await page.click('完成', dialog);
    await waitFor(async () => !(await page.exists(dialog)), 'The transfer form did not close');
    assert.equal((await readOrganization()).orgUnits.find(row => row.unitId === unit.unitId).headEmployeeId, unit.headEmployeeId);

    const handoffs = tenantPath + '/organization/unit-handoffs';
    async function changeIncomingOfficeGrant(action) {
      const host = await api(tenantPath + '/governance/host');
      const actor = host.agents.find(row => row.agentId === employee.agentId);
      const grant = actor.appGrants.find(row => row.installationId === 'office');
      await api(tenantPath + '/governance/host/actions', {
        agentId: employee.agentId, action, installationId: 'office', grantId: grant.grantId,
        expectedControlRevision: actor.operationalControl.controlRevision,
        operationKey: 'appointment-' + action, reason: 'Test readiness when the incoming Office installation is unavailable.',
      });
      return grant.grantId;
    }
    const revokedOfficeGrant = await changeIncomingOfficeGrant('revoke_app_grant');
    await page.click(unitName, teamTree);
    await page.click('负责人交接');
    await select(page, null, employee.employeeId);
    await page.click('发起负责人交接', dialog);
    const preparing = await waitFor(async () => (await api(handoffs + '?unitId=' + encodeURIComponent(unit.unitId)))
      .find(row => row.incomingEmployeeId === employee.employeeId), 'The handoff did not retain the designated incoming employee');
    assert.equal(preparing.state, 'preparing');
    assert.equal(preparing.readiness.readyToApply, false);
    assert.equal(preparing.readiness.incomingHasOfficeInstallation, false);
    assert.equal((await readOrganization()).orgUnits.find(row => row.unitId === unit.unitId).headEmployeeId, unit.headEmployeeId);
    await waitFor(() => page.evaluate(() => [...document.querySelectorAll('dialog[open] button')].some(button =>
      button.textContent.trim() === '应用负责人交接' && button.disabled)), 'The incomplete handoff did not disable applying the appointment');
    const endpoint = handoffs + '/' + encodeURIComponent(preparing.handoffId);
    assert.equal(await changeIncomingOfficeGrant('restore_app_grant'), revokedOfficeGrant);
    await waitFor(async () => (await api(endpoint)).readiness.incomingHasOfficeInstallation,
      'Office still reports the incoming installation unavailable after authorization was restored');
    try {
      for (const duty of preparing.tasks.filter(task => task.required)) {
        const actor = model.actor(duty.duty === 'outgoing' ? headName : employeeName);
        const { task } = await api(tenantPath + '/tasks/' + encodeURIComponent(duty.taskId));
        const title = task.title.replace('->', '-&gt;');
        const label = task.title.replace('->', '-\\&gt;');
        await Promise.all([
          (async () => {
            await actor.demand(label);
            await actor.open('Home', label);
            await actor.step('TaskDetail', 'submit_work', () => ({
              operation_key: 'submit-' + duty.duty, result: '已核对交接范围与待办，保留原任务责任。',
            }), { name: title });
            await actor.finish();
          })(),
          (async () => {
            await reviewer.demand(label);
            await reviewer.open('Home', label);
            await reviewer.step('TaskDetail', 'review_work', () => ({
              operation_key: 'accept-' + duty.duty, decision: 'accept',
            }), { name: title });
            await reviewer.finish();
          })(),
        ]);
      }
    } catch (error) {
      const { agents, capacity } = await api(tenantPath + '/governance/host');
      const assigned = (await api(endpoint)).tasks.map(({ duty, status }) => ({ duty, status }));
      t.diagnostic(JSON.stringify({ capacity, assigned, model: model.trace, agents: agents.map(agent => ({
        name: agent.displayName, pending: agent.pendingAttentionCount, reason: agent.activity?.blockingReason,
        detail: agent.activity?.blockingDetail, status: agent.activity?.hostStatus,
      })) }));
      throw error;
    }
    await waitFor(async () => (await api(endpoint)).readiness.readyToApply, 'Both accepted duties did not satisfy readiness');
    await page.click('刷新进度', dialog);
    await page.click('应用负责人交接', dialog);
    appointment = await waitFor(async () => {
      const handoff = await api(endpoint);
      return handoff.state === 'completed' && handoff;
    }, 'The Owner confirmation did not apply the appointment');
    assert.equal(appointment.incomingEmployeeId, employee.employeeId);
  });

  await withWindow(ctx, async (page, api) => {
    assert.ok((await api(tenantPath + '/governance/host')).hostEpoch > epoch);
    await page.click('团队');
    if (!TEAM_MANAGEMENT_ENABLED) {
      await page.click('公司组织', teamTree);
      await verifyReadOnlyTeam(page);
      assert.equal((await api(tenantPath + '/organization')).employees.length, 3);
      return;
    }
    await page.click(unitName, teamTree);
    const visible = await page.evaluate((unitId, positionId, employeeName, roleName) => {
      const branch = document.querySelector('[data-unit-id="' + unitId + '"]');
      const position = document.querySelector('[data-position-id="' + positionId + '"]');
      return branch?.innerText.includes(employeeName) && position?.innerText.includes(roleName);
    }, unit.unitId, position.positionId, employeeName, roleName);
    assert.ok(visible, 'The reopened organization lost the saved employee or shared work mode');
    const snapshot = await api(tenantPath + '/organization');
    assert.equal(snapshot.employees.find(row => row.employeeId === employee.employeeId)?.positionId, targetPosition.positionId);
    assert.equal(snapshot.orgUnits.find(row => row.unitId === unit.unitId)?.headEmployeeId, employee.employeeId);
    assert.equal((await api(tenantPath + '/organization/unit-handoffs/' + encodeURIComponent(appointment.handoffId))).state, 'completed');
  });
});
