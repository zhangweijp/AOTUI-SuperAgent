import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { hashValue } from '../src/storage/files.mjs';
import { createHostSkills } from '../src/agent/skills.mjs';
import { createPersonalSkills } from '../src/agent/personal-skills.mjs';
import { createHash } from 'node:crypto';
import { createReviewDepartment } from './fixtures/office-company.mjs';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';

async function writeSkill(directory, name, scope) {
  const path = join(directory, name, 'SKILL.md');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, '---\nname: ' + name + '\ndescription: Synthetic ' + scope + ' summary.\n---\n\n# ' + scope + ' body\n');
  return dirname(path);
}

test('the desktop sends only Skills from the current workspace and ignores legacy position settings', { timeout: 65000 }, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'aotui-skill-desktop-')));
  const root = join(dir, 'space'), descriptor = join(dir, 'endpoint.json');
  const model = scriptedActors(), { chief, router, executor } = model;
  model.server.listen(0, '127.0.0.1');
  await once(model.server, 'listening');
  const app = process.env.AOTUI_DESKTOP_TEST_APP;
  const backend = app && join(app,'Contents','Resources','backend');
  const entry = backend ? join(backend,'super-agent-host','src','desktop-launch.mjs') :
    fileURLToPath(new URL('../src/desktop-launch.mjs', import.meta.url));
  // Public probes can exercise the same per-origin IPC route as the Electron launcher.
  const route = process.env.AOTUI_SKILL_PUBLIC_SMOKE === '1' && process.env.AOTUI_SKILL_TEST_PROXY;
  const routed = new Set();
  const host = spawn(backend ? join(backend,'node','bin','node') : process.execPath, [entry,
    '--data-dir', root, '--descriptor', descriptor, ...(route ? ['--desktop-proxy'] : [])],
    { stdio: ['ignore', 'pipe', 'inherit', ...(route ? ['ipc'] : [])] });
  if (route) host.on('message', message=>{
    if (message?.type!=='aotui.proxy.resolve') return;
    routed.add(message.origin);
    host.send({type:'aotui.proxy.result',id:message.id,rules:route});
  });
  const exited = once(host, 'exit');
  try {
    await Promise.race([once(host.stdout, 'data', { signal: AbortSignal.timeout(12000) }), exited.then(() => {
      throw new Error('Desktop Host exited before announcing the local service.');
    })]);
    const { apiUrl, token } = JSON.parse(await readFile(descriptor));
    const request = async (path, body) => {
      const response = await fetch(apiUrl + '/' + path, { method: body === undefined ? 'GET' : 'POST',
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { 'content-type': 'application/json', 'x-aotui-local-token': token } });
      const data = await response.json();
      assert.equal(response.status, 200, JSON.stringify(data));
      return data;
    };
    const { profile } = await request('system/model-profiles', { operationKey: 'skills-model', providerId: 'compatible', modelId: 'fixture',
      baseURL: 'http://127.0.0.1:' + model.server.address().port + '/v1', apiKey: 'synthetic-local-transport' });
    const modelProfileId = profile.profileId;
    const company = await request('companies', { operationKey: 'skills-company', name: 'Skill fixture', modelProfileId,
      employeeNames: { companyHead: 'Chief', orgDesignHead: 'Sofia', generalExecutor: 'Tom' } });
    const post = (path, body) => request('tenants/' + company.tenantId + '/' + path, body);
    const department = await createReviewDepartment(post, { operationKey: 'review-department', name: 'Review', headName: 'Router', modelProfileId });
    // Drain the department notice before sending an unrelated Owner message.
    // Otherwise a second Chief turn can occupy the slot needed for Router's follow-up.
    await chief.demand('Published department');
    await chief.finish();
    const employee = await post('organization/employees', { operationKey: 'skills-reviewer', unitId: department.unitId,
      modelProfileId, name: 'Executor', positionName: 'Reviewer', positionBrief: 'Check synthetic evidence.' });
    const employeeDirectory = join(root, 'skills','agents',hashValue(company.tenantId),hashValue(employee.agentId),'skills');
    const deadline = Date.now()+5000;
    while (!await lstat(employeeDirectory).catch(()=>false) && Date.now()<deadline) await delay(40);
    assert.deepEqual(await readdir(employeeDirectory),[]);
    const positionRoot = join(dir, 'position'), projectA = join(dir, 'project-a'), projectB = join(dir, 'project-b');
    await writeSkill(positionRoot, 'review', 'POSITION');
    await writeSkill(positionRoot, 'other', 'UNASSIGNED');
    await writeSkill(join(projectA, '.agents', 'skills'), 'review', 'PROJECT A');
    const packB = await writeSkill(join(projectB, '.agents', 'skills'), 'review', 'PROJECT B');
    await writeFile(join(packB, 'rules.md'), 'CURRENT FILE MARKER');
    const selectProject = async project => {
      const target = join(root, '.skill-sources-next');
      await writeFile(target, JSON.stringify({ positionRoot, projects: { [employee.agentId]: project } }), { mode: 0o600 });
      await rename(target, join(root, 'skill-sources.json'));
    };
    await selectProject(projectA);

    async function assign(suffix) {
      const rootTitle = 'Review synthetic records ' + suffix, childTitle = 'Check approved records ' + suffix;
      await post('chief/messages', { operationKey: 'owner-' + suffix, content: 'Check one synthetic record.' });
      await chief.demand('Owner');
      await chief.step('Home', 'create_task', p => ({ operation_key: 'root-' + suffix, title: rootTitle, brief: 'Review one record.',
        assignee: p.ref('Home', 'Router'), internal_only: true }), { refs: ['assignee'] });
      await chief.finish();
      await router.demand(rootTitle);
      await router.step('Home', 'create_task', p => ({ operation_key: 'child-' + suffix, title: childTitle, brief: 'Check the approved record.',
        assignee: p.ref('Home', 'Executor'), parent_task: p.ref('Home', rootTitle) }), { refs: ['assignee', 'parent_task'] });
      await router.finish();
      await executor.demand(childTitle);
    }

    await assign('first');
    let serial = 0;
    async function tool(name,args) {
      const packet = await executor.take(), id = 'skill-' + ++serial;
      assert.ok(packet.wire.tools.some(t => t.function.name === name), name);
      executor.release(packet,[{id,name,args}]);
      const following = await executor.take();
      const result = following.wire.messages.find(m=>m.role==='tool' && m.tool_call_id===id);
      assert.ok(result, 'Missing receipt for ' + name);
      return result.content;
    }
    const initial = await executor.take();
    const text = packet => packet.wire.messages.filter(m=>m.role==='user').map(m=>m.content).join('\n');
    const skill = packet => {
      const ref = text(packet).match(/([0-9a-f]{32}) \| workspace \| review \|/)?.[1];
      assert.ok(ref,'current review ref');
      return ref;
    };
    assert.match(text(initial), /PROJECT A summary/);
    assert.doesNotMatch(JSON.stringify(initial.wire), /PROJECT A body|UNASSIGNED summary|browse_skills|office-Skills/);
    assert.ok(!JSON.stringify(initial.wire).includes(projectA));
    for (const name of ['list_skills','search_skills','read_skill','install_skill','renew_skill','uninstall_skill'])
      assert.ok(initial.wire.tools.some(tool=>tool.function.name===name), name);
    // The Host must derive the task from the accepted Office notice, not from model arguments.
    const task=(await post('tasks')).items.find(row=>row.title==='Check approved records first');
    assert.ok(task?.taskId);
    await selectProject({root:dir,cwd:'project-a',tasks:{[task.taskId]:'project-b'}});
    assert.match(await tool('read_skill',{ref:skill(initial)}), /SKILL_REFERENCE_STALE/);
    assert.match(text(await executor.take()), /PROJECT B summary/);
    assert.match(await tool('list_skills',{}), /PROJECT B summary/);
    assert.match(await tool('search_skills',{scope:'local',query:'review'}), /PROJECT B summary/);
    const ref = skill(await executor.take());
    assert.doesNotMatch(await tool('read_skill',{ref}), /PROJECT B body/);
    const opened = await executor.take();
    assert.ok(opened.wire.messages.some(message => message.role === 'user' && message.content.includes('PROJECT B body')));
    assert.ok(opened.wire.messages.filter(message => message.role === 'system').every(message => !message.content.includes('PROJECT B body')));
    assert.doesNotMatch(JSON.stringify(opened.wire), /PROJECT A body|POSITION body/);
    assert.doesNotMatch(await tool('read_skill',{ref,path:'rules.md'}), /CURRENT FILE MARKER/);
    const fileTurn = await executor.take();
    assert.ok(fileTurn.wire.messages.some(message => message.role === 'user' && message.content.includes('CURRENT FILE MARKER')));
    await executor.finish();
    const idle = async () => {
      const { capacity } = await post('governance/host');
      return capacity.activeRuns === 0 && capacity.queuedRuns === 0;
    };
    async function waitForIdle() {
      const deadline = Date.now() + 5000;
      while (!await idle() && Date.now() < deadline) await delay(40);
      assert.ok(await idle());
    }
    await waitForIdle();

    // A new assignment must use the default again without changing any settings.
    await assign('second');
    const next = await executor.take();
    assert.doesNotMatch(JSON.stringify(next.wire), /PROJECT B body|CURRENT FILE MARKER/);
    assert.match(text(next), /PROJECT A summary/);
    await executor.finish();
    await waitForIdle();

    await selectProject(undefined);
    const organization = await post('organization');
    assert.equal(organization.supportsOrganizationChanges, true);
    const current = organization.positions.find(position => position.positionId === employee.positionId);
    assert.ok(current && !Object.hasOwn(current, 'skills'));
    const retired = await fetch(apiUrl + '/tenants/' + company.tenantId + '/organization/positions/' + current.positionId + '/skills', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-aotui-local-token': token },
      body: JSON.stringify({ operationKey: 'removed-route', expectedRevision: current.revision, skills: ['review'] }),
    });
    assert.equal(retired.status, 404);
    await assign('no-workspace');
    assert.doesNotMatch(JSON.stringify((await executor.take()).wire), /POSITION body|UNASSIGNED summary/);
    assert.match(await tool('list_skills',{}), /"total":0/);
    const unassigned = await executor.take();
    assert.doesNotMatch(JSON.stringify(unassigned.wire), /POSITION summary|POSITION body|UNASSIGNED summary/);
    assert.ok(!unassigned.wire.tools.some(tool => tool.function.name === 'office-Skills-read_skill'));
    if (process.env.AOTUI_SKILL_PUBLIC_SMOKE === '1') {
      const claw=process.env.AOTUI_SKILL_SMOKE_MARKET==='clawhub';
      const search=JSON.parse(await tool('search_skills',{scope:'market',limit:3,
        ...(claw ? {market:'clawhub',query:'pdf'} : {query:'weekly report'})}));
      assert.ok(Array.isArray(search.items),'Public search failed: '+JSON.stringify(search));
      if (route) assert.ok(routed.has(claw?'https://clawhub.ai':'https://api.skillhub.cn'));
      const candidate=search.items.find(item=>claw
        ? item.id==='pdf' && item.origin==='clawhub.ai/awspace'
        : item.id==='weekly-report-pro' && item.origin==='skillhub.cn/@user_c5e5dc86');
      assert.ok(candidate);
      const install=JSON.parse(await tool('install_skill',{candidate_ref:candidate.candidate_ref,duration_days:1,operation_key:'add'}));
      assert.ok(install.lease_id, 'Public package installation failed: '+JSON.stringify(install));
      const installed=JSON.parse(await tool('list_skills',{})).items[0];
      assert.ok(installed,'Expected an active installation after the public package receipt.');
      const link=join(employeeDirectory,installed.lease_id);
      assert.ok((await lstat(link)).isSymbolicLink());
      assert.equal(dirname(await realpath(link)),join(root,'skills','packages'));
      assert.equal(installed.source,'personal');
      assert.equal(installed.version,candidate.version);
      assert.equal(installed.origin,candidate.origin);
      assert.equal(installed.lease_id,install.lease_id);
      const read=JSON.parse(await tool('read_skill',{ref:installed.ref}));
      assert.equal(read.selected,installed.id);
      assert.match(text(await executor.take()),/Selected skill[.]/);
      const renew=JSON.parse(await tool('renew_skill',{lease_id:installed.lease_id,expected_revision:installed.revision,
        duration_days:1,operation_key:'extend'}));
      assert.equal(Date.parse(renew.expires_at)-Date.parse(install.expires_at),86400000);
      await tool('uninstall_skill',{lease_id:installed.lease_id,expected_revision:renew.revision,operation_key:'remove'});
      assert.equal(JSON.parse(await tool('list_skills',{})).total,0);
      assert.deepEqual(await readdir(employeeDirectory),[]);
      assert.deepEqual(await readdir(join(root,'skills','packages')),[]);
      assert.doesNotMatch(text(await executor.take()),/Selected skill[.]/);
      t.diagnostic('Public market → ' + candidate.id + ' @ ' + candidate.version + ' → read, renew, remove completed.');
    }
    await executor.finish();
  } catch (error) {
    t.diagnostic(JSON.stringify(model.trace));
    throw error;
  } finally {
    model.stop();
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGTERM');
    const [code] = await bounded(exited, 'desktop Skill Host exit', 13000).catch(async error => {
      host.kill('SIGKILL'); await exited; throw error;
    });
    await new Promise(resolve => model.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
    assert.equal(code, 0);
  }
});

test('bounded directory, personal alternates, expiry and independent task captures for one Agent',async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'skill-sources-')));
  const directory=join(root,'A','.agents','skills');
  const second=join(root,'B','.agents','skills');
  const agent={tenantId:'tenant',agentId:'agent'};
  let now=Date.now();
  const personal=createPersonalSkills(root,{now:()=>now});
  const store={getSession:()=>({sessionId:'session'})};
  const skills=createHostSkills(root,store,{personal});
  t.after(async()=>{skills.close();await rm(root,{recursive:true,force:true});});
  const tasks={first:'A',second:'B'};
  await writeFile(join(root,'skill-sources.json'),JSON.stringify({projects:{agent:{root,tasks}}}),{mode:0o600});
  for(let n=0;n<100;n++) await writeSkill(directory,'skill-'+String(n).padStart(3,'0'),'A-'+n);
  await writeSkill(second,'skill-000','B');
  const body='---\ndescription: Alternate\n---\n'+'🍒'.repeat(6000)+'END-PAGE';
  const pkg={origin:'test',slug:'skill-000',version:'v1',description:'Alternate',files:{'SKILL.md':body},
    digest:createHash('sha256').update(JSON.stringify([['SKILL.md',body]])).digest('hex')};
  await personal.install({...agent,isCurrent:()=>true},{duration_days:1,candidate_ref:'example',operation_key:'one'},async()=>pkg);
  const source=taskId=>skills.source(agent,()=>({taskId,sessionId:'session',continuation:true,isCurrent:()=>true}));
  const a=source('first'), b=source('second');
  const [one,two]=await Promise.all([a.getContext(),b.getContext()]);
  const invoke=async(snapshot,publicToolName,args)=>
    (await snapshot.executeManagedTool({toolCallId:'id',publicToolName},args)).result;
  const listing=one.messages[0].content;
  assert.ok(listing.length<=1200);
  assert.ok(listing.split('\n').filter(l=>l.includes(' | ')).length<=12);
  assert.match(listing,/workspace \| skill-000/);
  assert.doesNotMatch(listing,/🍒|Alternate|body/);
  assert.match(two.messages[0].content,/B summary/);
  const page=(await invoke(one,'list_skills',{limit:20,offset:80})).result;
  assert.equal(page.total,101);
  assert.equal(page.next_offset,100);
  const matches=(await invoke(one,'search_skills',{scope:'local',query:'skill-000'})).result.items;
  assert.deepEqual(matches.map(m=>m.source),['workspace','personal']);
  const ref=matches[1].ref;
  assert.equal((await invoke(two,'read_skill',{ref})).error.code,'SKILL_REFERENCE_STALE');
  const read=await invoke(one,'read_skill',{ref});
  assert.equal(read.result.next_offset,6000);
  const start=await a.getContext();
  assert.match(JSON.stringify(start.messages),/🍒/);
  assert.doesNotMatch(JSON.stringify(start.messages),/END-PAGE/);
  await invoke(start,'read_skill',{ref,offset:6000});
  const end=await a.getContext();
  assert.match(JSON.stringify(end.messages),/END-PAGE/);
  assert.doesNotMatch(JSON.stringify((await b.getContext()).messages),/END-PAGE|🍒/);
  now+=86400000;
  assert.equal(end.isPresentationCurrent(),false);
  assert.doesNotMatch(JSON.stringify((await a.getContext()).messages),/END-PAGE|🍒|Personal installations/);
  assert.equal((await invoke(end,'read_skill',{ref})).error.code,'SKILL_REFERENCE_STALE');
  assert.equal((await invoke(await a.getContext(),'list_skills',{})).result.total,100);
});
