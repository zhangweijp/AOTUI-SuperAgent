import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createSkillReader } from '../src/agent/skills.mjs';
import { createReviewDepartment } from './fixtures/office-company.mjs';
import { bounded, scriptedActors } from './fixtures/office-scripted-actors.mjs';

async function writeSkill(directory, name, scope) {
  const path = join(directory, name, 'SKILL.md');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, '---\nname: ' + name + '\ndescription: Synthetic ' + scope + ' summary.\n---\n\n# ' + scope + ' body\n');
  return dirname(path);
}

test('selects only current approved Skill sources and rejects stale package and file references', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'aotui-skill-sources-')));
  try {
    const positionRoot = join(dir, 'position');
    const projectA = join(dir, 'project-a');
    const projectB = join(dir, 'project-b');
    const projectSkills = root => join(root, '.agents', 'skills');
    await writeSkill(positionRoot, 'review', 'POSITION');
    await writeSkill(positionRoot, 'unassigned', 'UNASSIGNED');
    const packA = await writeSkill(projectSkills(projectA), 'review', 'PROJECT A');
    const packB = await writeSkill(projectSkills(projectB), 'review', 'PROJECT B');
    await writeSkill(projectSkills(projectA), 'invoice', 'PROJECT SUPPLEMENT');
    const other = join(dir, 'outside');
    await mkdir(other);
    await writeFile(join(other, 'private.md'), 'SYNTHETIC OUTSIDE MARKER');
    await mkdir(join(packB, 'references'));
    await writeFile(join(packB, 'references', 'rules.md'), 'ORIGINAL RULES');
    await symlink(other, join(packB, 'outside'));
    await symlink(join(other, 'private.md'), join(packA, 'private.md'));

    const employee = 'fixture-employee';
    let access = { stamp: 'position-v1:grant-a', positionRoot, positionSkills: ['review', '../outside'] };
    const skills = createSkillReader(actor => actor === employee ? access : null);
    const [base, ...others] = await skills.list(employee);
    assert.deepEqual(others, []);
    assert.equal(base.source, 'position');
    assert.match((await skills.read(employee, base)).body, /POSITION body/);
    await assert.rejects(skills.read('different-employee', base), { code: 'SKILL_UNAVAILABLE' });

    access = { ...access, stamp: 'position-v1:grant-a:project-a-1', projectRoot: projectA };
    const inventory = await skills.list(employee);
    assert.deepEqual(inventory.map(({ id, source }) => [id, source]), [['invoice', 'project'], ['review', 'project']]);
    const a = inventory.find(item => item.id === 'review');
    assert.equal(a.description, 'Synthetic PROJECT A summary.');
    await assert.rejects(skills.read(employee, base), { code: 'SKILL_REFERENCE_STALE' });
    assert.match((await skills.read(employee, a)).body, /PROJECT A body/);
    await assert.rejects(skills.read(employee, { ...a, path: 'private.md' }), { code: 'SKILL_UNAVAILABLE' });

    access = { ...access, stamp: 'position-v1:grant-a:project-b-1', projectRoot: projectB };
    await assert.rejects(skills.read(employee, a), { code: 'SKILL_REFERENCE_STALE' });
    const [b] = await skills.list(employee);
    assert.match((await skills.read(employee, b)).body, /PROJECT B body/);
    for (const path of ['../private.md', join(other, 'private.md'), 'outside/private.md']) {
      await assert.rejects(skills.read(employee, { ...b, path }), { code: 'SKILL_UNAVAILABLE' });
    }
    const path = 'references/rules.md';
    const original = await skills.read(employee, { ...b, path });
    assert.equal(original.body, 'ORIGINAL RULES');
    assert.equal(original.isCurrent(), true);
    await writeFile(join(packB, path), 'REVISED RULES');
    assert.equal(original.isCurrent(), false);
    await assert.rejects(skills.read(employee, { ...b, path, fileRevision: original.file.revision }), { code: 'SKILL_REFERENCE_STALE' });
    assert.equal((await skills.read(employee, { ...b, path })).body, 'REVISED RULES');
    await writeSkill(projectSkills(projectB), 'review', 'PROJECT B REVISED');
    await assert.rejects(skills.read(employee, b), { code: 'SKILL_REFERENCE_STALE' });

    access = { ...access, stamp: 'position-v2:grant-a:project-a-2', projectRoot: projectA };
    await assert.rejects(skills.read(employee, a), { code: 'SKILL_REFERENCE_STALE' });
    access = { ...access, stamp: 'position-v3:grant-a', projectRoot: undefined, positionSkills: [] };
    assert.deepEqual(await skills.list(employee), []);
    await assert.rejects(skills.read(employee, base), { code: 'SKILL_REFERENCE_STALE' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('does not return Skill contents when access changes while a read is pending', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'aotui-skill-revocation-')));
  try {
    await writeSkill(dir, 'review', 'AUTHORIZED');
    const access = { stamp: 'office:grant-before', positionRoot: dir, positionSkills: ['review'] };
    const [selected] = await createSkillReader(() => access).list('employee');
    let checks = 0;
    const skills = createSkillReader(() => ++checks === 1 ? access : null);
    await assert.rejects(skills.read('employee', selected), { code: 'SKILL_UNAVAILABLE' });
    assert.equal(checks, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the desktop sends only Skills from the currently authorized position or project', { timeout: 65000 }, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'aotui-skill-desktop-')));
  const root = join(dir, 'space'), descriptor = join(dir, 'endpoint.json');
  const model = scriptedActors(), { chief, router, executor } = model;
  model.server.listen(0, '127.0.0.1');
  await once(model.server, 'listening');
  const host = spawn(process.execPath, [fileURLToPath(new URL('../src/desktop-launch.mjs', import.meta.url)),
    '--data-dir', root, '--descriptor', descriptor], { stdio: ['ignore', 'pipe', 'inherit'] });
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
    const employee = await post('organization/employees', { operationKey: 'skills-reviewer', unitId: department.unitId,
      modelProfileId, name: 'Executor', positionName: 'Reviewer', positionBrief: 'Check synthetic evidence.', skills: ['review'] });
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
    await executor.step('Home', 'browse_skills', () => ({}));
    const initial = await executor.take();
    assert.match(initial.view('Skills').body, /PROJECT A summary/);
    assert.doesNotMatch(JSON.stringify(initial.wire), /PROJECT A body|UNASSIGNED summary/);

    const skill = packet => {
      const view = packet.view('Skills');
      const address = view.body.match(/\[review\]\(([^):]+):SkillRef\)/)?.[1];
      assert.ok(address);
      return view.app_id + '.' + view.view_id + '.' + address;
    };
    await selectProject(projectB);
    await executor.step('Skills', 'read_skill', packet => ({ skill: skill(packet) }), { refs: ['skill'], error: 'SKILL_REFERENCE_STALE' });
    await executor.step('Home', 'browse_skills', () => ({}));
    assert.match((await executor.take()).view('Skills').body, /PROJECT B summary/);
    await executor.step('Skills', 'read_skill', packet => ({ skill: skill(packet) }), { refs: ['skill'] });
    const opened = await executor.take();
    assert.ok(opened.wire.messages.some(message => message.role === 'user' && message.content.includes('PROJECT B body')));
    assert.ok(opened.wire.messages.filter(message => message.role === 'system').every(message => !message.content.includes('PROJECT B body')));
    assert.doesNotMatch(JSON.stringify(opened.wire), /PROJECT A body|POSITION body/);
    await executor.step('Skills', 'read_skill', packet => ({ skill: skill(packet), path: 'rules.md' }), { refs: ['skill'] });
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

    await selectProject(projectA);
    await assign('second');
    const next = await executor.take();
    assert.doesNotMatch(JSON.stringify(next.wire), /PROJECT B body|CURRENT FILE MARKER/);
    await executor.step('Home', 'browse_skills', () => ({}));
    assert.match((await executor.take()).view('Skills').body, /PROJECT A summary/);
    await executor.finish();
    await waitForIdle();

    await selectProject(undefined);
    await assign('position');
    await executor.step('Home', 'browse_skills', () => ({}));
    assert.match((await executor.take()).view('Skills').body, /POSITION summary/);
    await executor.step('Skills', 'read_skill', packet => ({ skill: skill(packet) }), { refs: ['skill'] });
    assert.ok((await executor.take()).wire.messages.some(message => message.role === 'user' && message.content.includes('POSITION body')));
    await executor.finish();
    await waitForIdle();

    const organization = await post('organization');
    assert.equal(organization.supportsOrganizationChanges, true);
    const current = organization.positions.find(position => position.positionId === employee.positionId);
    const path = 'organization/positions/' + current.positionId + '/skills';
    const removal = { operationKey: 'remove-position-skill', expectedRevision: current.revision, skills: [] };
    const removed = await post(path, removal);
    assert.deepEqual(removed.skills, []);
    assert.equal(removed.revision, current.revision + 1);
    assert.deepEqual(await post(path, removal), removed);
    await assign('removed');
    assert.doesNotMatch(JSON.stringify((await executor.take()).wire), /POSITION body|UNASSIGNED summary/);
    await executor.step('Home', 'browse_skills', () => ({}));
    const unassigned = await executor.take();
    assert.match(unassigned.view('Skills').body, /No Skills are currently configured/);
    assert.ok(!unassigned.wire.tools.some(tool => tool.function.name === 'office-Skills-read_skill'));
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
