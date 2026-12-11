import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';

test('independently enabled Knowledge follows native author review, correction and department-only v1 publication', {
  timeout:60000,
}, async t => {
  const path=await realpath(await mkdtemp(join(tmpdir(),'aotui-knowledge-journey-')));
  const root=join(path,'space'), descriptor=join(path,'endpoint.json');
  const model=scriptedActors(), {chief,router,executor}=model;
  model.server.listen(0,'127.0.0.1');
  await once(model.server,'listening');
  const host=spawn(process.execPath,[fileURLToPath(new URL('../src/desktop-launch.mjs',import.meta.url)),
    '--data-dir',root,'--descriptor',descriptor,'--office-knowledge'],{stdio:['ignore','pipe','inherit']});
  const exited=once(host,'exit');
  let db,stage='startup';
  try {
    await Promise.race([once(host.stdout,'data',{signal:AbortSignal.timeout(12000)}),exited.then(([code])=> {
      throw Error('Knowledge Host exited before readiness: '+code);
    })]);
    const {apiUrl,token}=JSON.parse(await readFile(descriptor));
    async function api(path,body) {
      const response=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',headers:{
        'content-type':'application/json','x-aotui-local-token':token,
      },...(body&&{body:JSON.stringify(body)})});
      const result=await response.json();
      assert.ok(response.ok,JSON.stringify(result));
      return result;
    }
    const {profile}=await api('system/model-profiles',{operationKey:'model',providerId:'compatible',modelId:'fixture',
      baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1',apiKey:'knowledge-loopback-only'});
    const company=await api('companies',{operationKey:'company',name:'Knowledge Test',overview:'Synthetic invoice review',departmentName:'Finance',
      modelProfileId:profile.profileId,employeeNames:{chief:'Chief',router:'Router',executor:'Executor'}});
    assert.equal(company.status,'ready');
    const request=(path,body)=>api('tenants/'+company.tenantId+'/'+path,body);
    db=new DatabaseSync(join(root,'office.sqlite'),{readOnly:true});
    db.exec('PRAGMA busy_timeout=3000');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,7);
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='reminders'").get(),undefined);
    stage='original source Task through the actual role chain';
    await request('chief/messages',{operationKey:'goal',content:'Prepare an invoice records review.'});
    await chief.demand('Owner');
    const names=packet=>packet.wire.tools.map(t=>t.function.name);
    assert.ok(!names(await chief.take()).includes('office-Home-submit_knowledge'));
    const rootTitle='Review the invoice policy evidence', childTitle='Check the approved invoice records';
    await chief.step('Home','create_task',p=>({operation_key:'root',title:rootTitle,brief:'Review invoice rules.',
      internal_only:true,assignee:p.ref('Home','Router')}),{refs:['assignee']});
    await chief.finish();
    await router.demand(rootTitle);
    await router.step('Home','create_task',p=>({operation_key:'child',title:childTitle,brief:'Verify quantities and compare the unit price.',
      parent_task:p.ref('Home',rootTitle),assignee:p.ref('Home','Executor')}),{refs:['parent_task','assignee']});
    await router.finish();
    await executor.demand(childTitle);
    assert.ok(!names(await executor.take()).includes('office-Home-create_reminder'));

    stage='original Knowledge submission and current Router feedback';
    const title='Evidence-backed invoice procedure';
    const original='Verify authorized invoice quantities.', updated='Verify authorized invoice quantities and compare the unit price.';
    const submit=p=>({title,body:original,source_tasks:[p.ref('Home',childTitle)],operation_key:'first-sop'});
    await executor.step('Home','submit_knowledge',submit,{refs:['source_tasks[0]']});
    await executor.step('Home','submit_knowledge',submit,{refs:['source_tasks[0]']});
    await executor.finish();
    await router.demand(title);
    await router.open('Home',title);
    const first=(await router.take()).view('KnowledgeDetail',title);
    assert.ok(first.body.includes(original));
    assert.ok(first.body.includes('source_tasks[0]'));
    await router.step('KnowledgeDetail','review_knowledge',()=>({decision:'revise',feedback:'Include verification of the unit price.',
      operation_key:'request-correction'}),{name:title});
    await router.finish();

    stage='real author correction and explicit resubmission';
    await executor.demand(title);
    await executor.open('Home',title);
    assert.ok((await executor.take()).view('KnowledgeDetail',title).body.includes('Include verification of the unit price.'));
    await executor.step('KnowledgeDetail','edit',()=>({old_text:original,new_text:updated,operation_key:'edit-correction'}),{name:title});
    await executor.step('KnowledgeDetail','submit_for_review',()=>({operation_key:'send-revised'}),{name:title});
    await executor.finish();
    await router.demand(title);
    await router.open('Home',title);
    assert.ok((await router.take()).view('KnowledgeDetail',title).body.includes(updated));
    const beforePublish=executor.seenNotes();
    await router.step('KnowledgeDetail','review_knowledge',()=>({decision:'publish',audience:'department',operation_key:'publish-v1'}),{name:title});
    const visible=await router.take();
    assert.match(visible.view('KnowledgeDetail',title).body,/published v1 · department/);
    assert.ok(!names(visible).includes('office-KnowledgeDetail-review_knowledge'));
    assert.ok(!names(visible).includes('office-KnowledgeDetail-edit'));
    await router.finish();

    stage='published ACL, exact durable event revisions, and no extra notification';
    await request('chief/messages',{operationKey:'search-as-chief',content:'Check only material I may access.'});
    await chief.demand('Owner');
    await chief.step('Home','search',()=>({entity_types:['knowledge'],scope:'all'}));
    const chiefResults=await chief.take();
    assert.match(chiefResults.view('SearchResults').body,/Search results \(0\/0\)/);
    assert.doesNotMatch(JSON.stringify(chiefResults.wire),/Evidence-backed invoice procedure/);
    await chief.finish();
    assert.deepEqual(executor.seenNotes(),beforePublish);

    const documents=db.prepare('SELECT status,published_version,working_body FROM knowledge').all();
    assert.deepEqual(documents.map(r=>[r.status,r.published_version,r.working_body]),[['published',1,null]]);
    const versions=db.prepare('SELECT version,body,source_tasks FROM knowledge_versions').all();
    const tasks=(await request('tasks')).items;
    const child=tasks.find(row=>row.title===childTitle);
    assert.equal(child.status,'assigned');
    assert.deepEqual(versions.map(r=>[r.version,r.body,JSON.parse(r.source_tasks)]),[[1,updated,[{entity_type:'task',id:child.taskId}]]]);
    const notices=()=>db.prepare("SELECT e.role,o.subject_revision,o.handed_off_at FROM outbox o JOIN employees e USING(tenant_id,employee_id) WHERE o.subject_type='knowledge' ORDER BY o.subject_revision").all();
    const stop=Date.now()+4500;
    while (!notices().every(row=>row.handed_off_at) && Date.now()<stop) await delay(60);
    assert.deepEqual(notices().map(row=>[row.role,row.subject_revision,Boolean(row.handed_off_at)]),
      [['department_router',1,true],['executor',2,true],['department_router',4,true]]);
  } catch (error) {
    t.diagnostic(stage+' trace '+JSON.stringify(model.trace));
    throw error;
  } finally {
    db?.close();
    model.stop();
    host.kill('SIGTERM');
    const [code]=await bounded(exited,'Knowledge Host exit',17000).catch(async error=>{host.kill('SIGKILL');await exited;throw error;});
    await new Promise(resolve=>model.server.close(resolve));
    await rm(path,{recursive:true,force:true});
    assert.equal(code,0);
  }
});
