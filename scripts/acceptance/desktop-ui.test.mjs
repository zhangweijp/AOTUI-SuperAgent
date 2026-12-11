import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createFreeProfile, desktopOptions, ensureChiefPage, officePair, visiblePair, withWindow } from './desktop-ui.mjs';
import { allChiefMessages } from './local-host.mjs';
import { openRouterBaseURL, selectFreeModel } from '../../super-agent-host/src/model/free-openrouter.mjs';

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

// Opt in with a signed local .app path. This fixture binds to IPv4 loopback and supplies its own synthetic replies.
test('packaged window renders an Office tool reply on arrival and after native restart', {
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
    await poll(()=>page.emptyMaskedKey());
    const {profile}=await api('system/model-profiles',{operationKey:'profile',label:'Local UI test',providerId:'compatible',modelId:'fixture',
      baseURL:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:'local-offline-placeholder'});
    await page.reload();await poll(()=>page.boundProfile(profile.profileId));
    await page.click('创建公司','[role=dialog][aria-labelledby=create-company-dialog-title]');
    const company=await poll(async()=>(await api('system/bootstrap-status')).companies.find(c=>c.status==='active'));
    path='tenants/'+encodeURIComponent(company.tenantId);
    chief=(await api(path+'/organization')).chief;
    epoch=(await api(path+'/governance/host')).hostEpoch;
    await ensureChiefPage(page);await page.set('textarea',goal);await page.click('发送消息给 Chief');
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
