import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {provisionHostSpace} from '../src/storage/index.mjs';
import {launch,closeHost,until} from './fixtures/real-host.mjs';
import {responsesStream} from './fixtures/catalog-streams.mjs';
import {bounded} from './fixtures/office-scripted-actors.mjs';

for(const responses of [false,true]) test('Office Host recaptures new demand during overflow summary and reopens the checkpoint '+(responses?'mixed Responses':'Chat'), {timeout:45000},async()=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'host-compaction-')));
  const space=join(dir,'space'), descriptor=join(dir,'endpoint.json');
  const wires=[], summary=Promise.withResolvers(), release=Promise.withResolvers();
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    const index=wires.push(body);
    if(index===3) {
      res.writeHead(400,{'content-type':'application/json'});
      res.end(JSON.stringify({error:{code:'context_length_exceeded',message:'Maximum context length exceeded'}}));
      return;
    }
    if(index===4) { summary.resolve(body); await release.promise; }
    const content=index===1?'EARLY FINDINGS '+'x'.repeat(9000):index===4?'RETAINED SUMMARY':'Latest decision';
    const frame=(delta,finish_reason)=>'data: '+JSON.stringify({id:'answer-'+index,model:'fixture',object:'chat.completion.chunk',
      choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    if(responses) {
      const reasoning=index===4?{type:'reasoning',id:'rs_hidden',encrypted_content:'private-summary-ciphertext',summary:[]}:undefined;
      res.end(responsesStream(body.model,false,undefined,undefined,{reasoning}).replaceAll('Done',content));
      return;
    }
    res.end(frame({role:'assistant',content},null)+frame({},'stop')+'data: [DONE]\n\n');
  });
  let host,ledger;
  try {
    server.listen(0,'127.0.0.1');await once(server,'listening');
    provisionHostSpace(space);
    host=await launch(space,descriptor,process.env.AOTUI_DESKTOP_TEST_APP);
    const {profile}=await host.api('system/model-profiles',{operationKey:'profile',providerId:responses?'compatible:responses':'compatible',
      modelId:responses?'gpt-6-luna':'fixture',baseURL:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:'loopback-only'});
    const company=await host.api('companies',{operationKey:'company',name:'Office',employeeNames:{companyHead:'Chief'},
      modelProfileId:profile.profileId});
    const path='tenants/'+company.tenantId+'/chief/messages';
    const send=content=>host.api(path,{operationKey:content,content});
    const done=async content=>{
      await until(()=>host.api(path),r=>r.items.some(m=>m.content===content&&m.dispatchState==='handoff_completed'),content);
      await until(()=>host.api('tenants/'+company.tenantId+'/governance/host'),r=>r.capacity.activeRuns===0,'idle');
    };
    for(const text of ['first','second']) {await send(text);await done(text);}
    await send('third');
    const request=await bounded(summary.promise,'summary');
    assert.equal(request.tools?.length??0,0);
    assert.match(JSON.stringify(request),/EARLY FINDINGS/);
    assert.doesNotMatch(JSON.stringify(request),/Latest decision|third/);
    await send('concurrent');
    release.resolve();
    await done('third');await done('concurrent');
    assert.match(JSON.stringify(wires[4]),/RETAINED SUMMARY/);
    await closeHost(host.owner);host=undefined;
    host=await launch(space,descriptor,process.env.AOTUI_DESKTOP_TEST_APP);
    await send('after-restart');await done('after-restart');
    assert.match(JSON.stringify(wires.at(-1)),/RETAINED SUMMARY/);
    assert.doesNotMatch(JSON.stringify(wires.at(-1)),/EARLY FINDINGS/);
    await closeHost(host.owner);host=undefined;
    ledger=new DatabaseSync(join(space,'host.sqlite'),{readOnly:true});
    assert.equal(ledger.prepare('SELECT count(DISTINCT sessionId) n FROM modelRequests').get().n,1);
    assert.equal(ledger.prepare('SELECT count(*) n FROM checkpoints').get().n,1);
    const summaries=ledger.prepare("SELECT status,parts FROM modelRequests WHERE purpose='compaction'").all();
    assert.equal(summaries.length,1);
    assert.equal(summaries[0].status,'accepted');
    assert.deepEqual(JSON.parse(summaries[0].parts),[{type:'text',text:'RETAINED SUMMARY'}]);
    assert.doesNotMatch(JSON.stringify([wires,ledger.prepare('SELECT messages FROM checkpoints').all()]),/private-summary-ciphertext|rs_hidden/);
  } finally {
    release.resolve();ledger?.close();
    try {if(host) await closeHost(host.owner);}
    finally {server.close();await rm(dir,{recursive:true,force:true});}
  }
});
