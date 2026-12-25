import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { provisionHostSpace } from '../src/storage/index.mjs';
import { acceptedNotices, scriptedActors } from './fixtures/office-scripted-actors.mjs';
import { launch, closeHost, until } from './fixtures/real-host.mjs';

test('Owner messages join consecutive tool follow-ups once, before any final answer', {timeout:45000}, async t=>{
  const dir = await realpath(await mkdtemp(join(tmpdir(),'owner-active-tail-')));
  const space = join(dir,'space');
  const model = scriptedActors();
  const {chief} = model;
  let host, ledger;
  try {
    model.server.listen(0,'127.0.0.1');
    await once(model.server,'listening');
    provisionHostSpace(space);
    host = await launch(space,join(dir,'endpoint.json'),process.env.AOTUI_DESKTOP_TEST_APP);
    const {profile} = await host.api('system/model-profiles',{operationKey:'profile',providerId:'compatible',
      modelId:'fixture',baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1',apiKey:'loopback-only'});
    const company = await host.api('companies',{operationKey:'company',name:'Interleave',employeeNames:{companyHead:'Chief'},
      modelProfileId:profile.profileId});
    const chat = body=>host.api('tenants/'+company.tenantId+'/chief/messages',body);
    const send = async (operationKey,content)=>(await chat({operationKey,content})).message;
    const state = async message=>(await chat()).items.find(row=>row.messageId===message.messageId)?.dispatchState;
    const first = await send('start','Review the sample records.');
    await chief.demand('Owner');
    // Also exercise Office-only Hosts which do not expose the optional Skill tools.
    const withSkills = (await chief.take()).wire.tools.some(t=>t.function.name==='list_skills');
    const toolName = withSkills ? 'list_skills' : 'office-Home-calculate';
    const step = async id=>{
      const current = await chief.take();
      const args = withSkills ? {} : {
        args:{calculations:[{label:id,operation:'sum',operands:['1','2']}]},refSlots:[],
      };
      if (!withSkills && current.wire.tools.find(t=>t.function.name===toolName).function.parameters.required.includes('view_id'))
        args.view_id=current.view('Home').view_id;
      chief.release(current,[{id,name:toolName,args}]);
      const next = await chief.take();
      const result = next.wire.messages.find(m=>m.role==='tool' && m.tool_call_id===id);
      assert.ok(result);
      if (withSkills) assert.ok(Array.isArray(JSON.parse(result.content).items));
      else assert.deepEqual(JSON.parse(result.content).results,[{label:id,value:'3'}]);
      return next;
    };
    // Each step is held at the mock provider until another Owner message is durable.
    let packet = await step('skill-1');
    await until(()=>state(first),s=>s==='handoff_completed','initial message');
    assert.deepEqual(packet.notes,[]);
    const firstTool = packet, interrupts = [];
    for (const [i,body] of ['你在干嘛？','先检查重复的记录。'].entries()) {
      const question = await send('question-'+i,body);
      await until(()=>state(question),s=>s==='host_accepted','message arrived during tool chain');
      assert.ok(!JSON.stringify(packet.wire).includes(body),'already-sent inputs are immutable');
      packet = await step('skill-'+(i+2));
      interrupts.push(packet);
      assert.equal(packet.notes.length,1);
      assert.match(packet.notes[0],/From Owner\./);
      assert.equal(packet.wire.messages.at(-1).role,'user');
      const messages=packet.wire.messages;
      const resultIndex=messages.findIndex(m=>m.tool_call_id==='skill-'+(i+2));
      assert.ok(resultIndex>0 && resultIndex<messages.length-1);
      assert.ok(messages[resultIndex-1].tool_calls?.some(call=>call.id===messages[resultIndex].tool_call_id),
        'the new Owner turn cannot split a tool call from its receipt');
      assert.ok(messages.slice(resultIndex+1).every(m=>m.role==='user'),
        'only current projections and the active tail can follow the tool round');
      assert.ok(packet.view('Conversation','Owner').body.includes(body));
      assert.ok(!packet.notes[0].includes(body));
      assert.equal(await state(question),'host_accepted','handoff waits for response acceptance');
    }
    const last = await step('skill-4');
    assert.deepEqual(last.notes,[]);
    await chief.finish();
    await until(async()=> (await chat()).items.filter(m=>m.dispatchState==='handoff_completed').length,
      n=>n===3,'each message handed off once');
    await closeHost(host.owner);
    host = undefined;
    ledger = new DatabaseSync(join(space,'host.sqlite'),{readOnly:true});
    assert.deepEqual(acceptedNotices(ledger,firstTool),[]);
    const received = interrupts.map(packet=>{
      const records = acceptedNotices(ledger,packet);
      assert.equal(records.length,1);
      return records[0].attentionId;
    });
    assert.equal(new Set(received).size,2);
    assert.equal(ledger.prepare('SELECT COUNT(*) n FROM operations WHERE publicToolName=?').get(toolName).n,4);
  } catch (error) {
    t.diagnostic(JSON.stringify(model.trace));
    throw error;
  } finally {
    model.stop(); ledger?.close();
    try { if(host) await closeHost(host.owner); }
    finally { await new Promise(resolve=>model.server.close(resolve)); await rm(dir,{recursive:true,force:true}); }
  }
});
