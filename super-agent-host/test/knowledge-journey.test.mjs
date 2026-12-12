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

test('independently enabled Knowledge reviews immutable versions and only Owner releases the selected one to the company', {
  timeout:60000,
}, async t => {
  const path=await realpath(await mkdtemp(join(tmpdir(),'aotui-knowledge-journey-')));
  const root=join(path,'space'), descriptor=join(path,'endpoint.json');
  const model=scriptedActors({additionalActors:['SecondRouter']}), {chief,router,executor}=model, second=model.actor('SecondRouter');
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
    async function api(path,body,status=200,credential=token) {
      const response=await fetch(apiUrl+'/'+path,{method:body?'POST':'GET',headers:{
        'content-type':'application/json','x-aotui-local-token':credential,
      },...(body&&{body:JSON.stringify(body)})});
      const result=await response.json();
      assert.equal(response.status,status,JSON.stringify(result));
      return result;
    }
    const {profile}=await api('system/model-profiles',{operationKey:'model',providerId:'compatible',modelId:'fixture',
      baseURL:'http://127.0.0.1:'+model.server.address().port+'/v1',apiKey:'knowledge-loopback-only'});
    const company=await api('companies',{operationKey:'company',name:'Knowledge Test',overview:'Synthetic invoice review',departmentName:'Finance',
      modelProfileId:profile.profileId,employeeNames:{chief:'Chief',router:'Router',executor:'Executor'}});
    assert.equal(company.status,'ready');
    const foreign=await api('companies',{operationKey:'other-company',name:'Separate company',overview:'No shared data.',
      modelProfileId:profile.profileId,employeeNames:{chief:'ForeignChief',router:'ForeignRouter',executor:'ForeignExecutor'}});
    assert.equal(foreign.status,'ready');
    const request=(path,body)=>api('tenants/'+company.tenantId+'/'+path,body);
    db=new DatabaseSync(join(root,'office.sqlite'),{readOnly:true});
    db.exec('PRAGMA busy_timeout=3000');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,8);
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
    const orgPath='organization/published-knowledge';
    const draftId=db.prepare('SELECT knowledge_id FROM knowledge WHERE tenant_id=?').get(company.tenantId).knowledge_id;
    assert.deepEqual((await request(orgPath)).items,[]);
    const hidden=await api('tenants/'+company.tenantId+'/'+orgPath+'/'+draftId,null,404);
    assert.deepEqual(hidden,await api('tenants/'+company.tenantId+'/'+orgPath+'/unknown-draft',null,404));
    await router.step('KnowledgeDetail','review_knowledge',()=>({decision:'revise',feedback:'Include verification of the unit price.',
      operation_key:'request-correction'}),{name:title});
    await router.finish();

    stage='real author correction and explicit resubmission';
    await executor.demand(title);
    await executor.open('Home',title);
    assert.ok((await executor.take()).view('KnowledgeDetail',title).body.includes('Include verification of the unit price.'));
    await executor.step('KnowledgeDetail','edit',()=>({old_text:original,new_text:updated,operation_key:'edit-correction'}),{name:title});
    await executor.step('KnowledgeDetail','submit_for_review',()=>({operation_key:'send-revised'}),{name:title});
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


    stage='two native first edits from the same adopted v1, and second independent approval';
    await executor.step('Home','search',()=>({entity_types:['knowledge'],scope:'mine'}));
    await executor.open('SearchResults',title);
    const v1=await executor.take();
    const selected=v1.view('KnowledgeDetail',title);
    assert.match(selected.body,/published v1 · department/);
    const edit='office-KnowledgeDetail-edit';
    assert.ok(names(v1).includes(edit));
    const choices=[updated+' Record each source identifier.',updated+' Record each verification date.'];
    const calls=choices.map((new_text,i)=>({id:'v2-first-edit-'+i,name:edit,args:{view_id:selected.view_id,
      args:{old_text:updated,new_text,operation_key:'new-draft-'+i},refSlots:[]}}));
    executor.release(v1,calls);
    const draft=await executor.take();
    const replies=calls.map(call=>draft.wire.messages.find(m=>m.role==='tool'&&m.tool_call_id===call.id));
    assert.ok(replies.every(Boolean),'both observed edit intents need concrete receipts');
    assert.equal(replies.filter(m=>JSON.stringify(m.content).includes('REVISION_CONFLICT')).length,1);
    const winningBody=choices.find(body=>draft.view('KnowledgeDetail',title).body.includes(body));
    assert.ok(winningBody,'exactly one of the original bodies must be saved');
    assert.match(draft.view('KnowledgeDetail',title).body,/draft · revision 6 · published v1 remains current for readers/);
    assert.deepEqual(db.prepare('SELECT status,published_version,working_body,aggregate_revision FROM knowledge').all()
      .map(row=>[row.status,row.published_version,row.working_body,row.aggregate_revision]),[['draft',1,winningBody,6]]);
    assert.deepEqual(db.prepare('SELECT version,body FROM knowledge_versions').all().map(v=>[v.version,v.body]),[[1,updated]]);
    await executor.step('KnowledgeDetail','submit_for_review',()=>({operation_key:'send-v2'}),{name:title});
    await executor.finish();
    await router.demand(title);
    await router.open('Home',title);
    assert.ok((await router.take()).view('KnowledgeDetail',title).body.includes(winningBody));
    await router.step('KnowledgeDetail','review_knowledge',()=>({decision:'publish',audience:'department',operation_key:'publish-v2'}),{name:title});
    assert.match((await router.take()).view('KnowledgeDetail',title).body,/published v2 · department/);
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
    assert.deepEqual(documents.map(r=>[r.status,r.published_version,r.working_body]),[['published',2,null]]);
    const versions=db.prepare('SELECT version,body,source_tasks FROM knowledge_versions ORDER BY version').all();
    const tasks=(await request('tasks')).items;
    const child=tasks.find(row=>row.title===childTitle);
    assert.equal(child.status,'assigned');
    assert.deepEqual(versions.map(r=>[r.version,r.body,JSON.parse(r.source_tasks)]),[[1,updated,[{entity_type:'task',id:child.taskId}]],[2,winningBody,[{entity_type:'task',id:child.taskId}]]]);
    const notices=()=>db.prepare("SELECT e.role,o.subject_revision,o.handed_off_at FROM outbox o JOIN employees e USING(tenant_id,employee_id) WHERE o.subject_type='knowledge' ORDER BY o.subject_revision").all();
    const stop=Date.now()+4500;
    while (!notices().every(row=>row.handed_off_at) && Date.now()<stop) await delay(60);
    assert.deepEqual(notices().map(row=>[row.role,row.subject_revision,Boolean(row.handed_off_at)]),
      [['department_router',1,true],['executor',2,true],['department_router',4,true],['department_router',7,true]]);
    stage='trusted Owner previews an exact published version and releases only that version';
    const list=await request(orgPath);
    assert.equal(list.items.length,1);
    assert.equal(list.items[0].title,title);
    assert.equal(list.items[0].audience,'department');
    assert.equal(Object.hasOwn(list.items[0],'body'),false);
    const {knowledgeId}=list.items[0];
    const detailPath=orgPath+'/'+encodeURIComponent(knowledgeId);
    const candidate=await request(detailPath);
    assert.equal(candidate.body,winningBody);
    assert.equal(candidate.publishedVersion,2);
    assert.deepEqual(candidate.sourceTasks,[{entity_type:'task',id:child.taskId}]);
    assert.match(candidate.publishedAt,/Z$/);
    assert.deepEqual(await api('tenants/'+foreign.tenantId+'/'+detailPath,null,404),
      await api('tenants/'+foreign.tenantId+'/'+orgPath+'/unknown',null,404));
    assert.equal((await api('tenants/'+company.tenantId+'/'+detailPath,null,403,'wrong-Owner-token')).error.code,'FORBIDDEN');
    const input={operationKey:'owner-company-v2',expectedRevision:candidate.revision,publishedVersion:candidate.publishedVersion};
    assert.equal((await api('tenants/'+company.tenantId+'/'+detailPath+'/company-release',{...input,publishedVersion:1},409)).error.code,'REVISION_CONFLICT');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,8);
    const immutable=db.prepare('SELECT * FROM knowledge_versions ORDER BY version').all();
    const originalNotices=notices();
    const released=await request(detailPath+'/company-release',input);
    assert.deepEqual(released,{knowledgeId,publishedVersion:2,revision:candidate.revision+1,audience:'company'});
    assert.deepEqual(await request(detailPath+'/company-release',input),released);
    assert.equal((await request(detailPath)).audience,'company');
    assert.deepEqual(notices(),originalNotices,'company release must not wake employees');
    assert.deepEqual(db.prepare('SELECT * FROM knowledge_versions ORDER BY version').all(),immutable);

    stage='authorized cross-department Worker reads without any company publish tool';
    await request('organization/departments',{operationKey:'other-dept',name:'Independent receiving team',
      routerName:'SecondRouter',modelProfileId:profile.profileId});
    const readingTitle='Independent cross-department read';
    await request('chief/messages',{operationKey:'check-company-release',content:'Check that only approved current material is shared.'});
    await chief.demand('Owner');
    await chief.step('Home','create_task',p=>({operation_key:'reader-task',title:readingTitle,brief:'Read the exact approved procedure.',
      internal_only:true,assignee:p.ref('Home','SecondRouter')}),{refs:['assignee']});
    await chief.finish();
    await second.demand(readingTitle);
    await second.step('Home','search',()=>({entity_types:['knowledge'],scope:'department'}));
    assert.match((await second.take()).view('SearchResults').body,/Search results \(0\/0\)/);
    await second.step('Home','search',()=>({entity_types:['knowledge'],scope:'all'}));
    assert.match((await second.take()).view('SearchResults').body,/v2 · company/);
    await second.open('SearchResults',title);
    const current=await second.take();
    const companyKnowledge=current.view('KnowledgeDetail',title);
    assert.match(companyKnowledge.body,/published v2 · company/);
    assert.ok(companyKnowledge.body.includes(winningBody));
    assert.ok(!companyKnowledge.body.includes('Include verification of the unit price.'));
    assert.ok(companyKnowledge.body.includes('Source task 1'));
    assert.ok(!names(current).some(name=>name.startsWith('office-KnowledgeDetail-') && /review_knowledge|edit|submit_for_review|company_release/.test(name)));
    await second.finish();
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);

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
