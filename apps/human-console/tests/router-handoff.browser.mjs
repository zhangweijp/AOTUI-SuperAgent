import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TEAM_MANAGEMENT_ENABLED } from '../src/renderer/features/organization/team-access.ts';

// After a Console build: AOTUI_CONSOLE_TEST_CHROMIUM=/path/to/chromium node --test tests/router-handoff.browser.mjs
const browser = process.env.AOTUI_CONSOLE_TEST_CHROMIUM;
const renderer = new URL('../out/renderer/', import.meta.url);
const asOf = '2026-12-12T00:00:00.000Z';
const tenant = { tenantId: 'test-company', name: '合成公司', overview: '', revision: 1, status: 'active', createdAt: asOf };
const taskId = 'verified-plan', declinedId = 'unverified-plan', cursor = 'opaque/+/second';
const oldBody = '合成正文旧版：只保留公开工作信息。\n保留原文换行。';
const newBody = '合成正文新版：从已核对清单开始。\n不要导入旧私聊。';
const oldPreview = { departmentId: 'finance', taskId, taskRevision: 8, submissionId: 'doc-3', documentVersion: 3, body: oldBody,
  outgoingEmployeeId: 'old-router', outgoingRevision: 4, incomingEmployeeId: 'next-router', incomingRevision: 6 };
const newPreview = { ...oldPreview, taskRevision: 9, submissionId: 'doc-4', documentVersion: 4, body: newBody };
const department = (swapped) => {
  const outgoing = employee('old-router', '原任合成主管', swapped ? 'executor' : 'department_router');
  const incoming = employee('next-router', '指定合成接任', swapped ? 'department_router' : 'executor');
  return { departmentId: 'finance', name: '财务', revision: 1, overview: '', canAddExecutor: true, router: swapped ? incoming : outgoing, executors: [swapped ? outgoing : incoming], inactiveMembers: [] };
};
function employee(employeeId, displayName, role) {
  const identity = { employeeId, agentId: employeeId + '-agent', displayName, role, employmentStatus: 'active' };
  return { ...identity, departmentId: role === 'chief' ? null : 'finance', departmentName: role === 'chief' ? null : '财务',
    modelProfile: null, activity: { ...identity, hostStatus: { primary: 'Dormant' }, blockingReason: 'none',
      pendingAttentionCount: 0, associatedTasks: [], asOf } };
}
const chief = employee('chief', '合成 Chief', 'chief');
const tenantPath = '/api/v1/tenants/' + tenant.tenantId;
const handoffPath = tenantPath + '/organization/router-handoffs/';
const task = { taskId, title: '经过明确认可的内部交接', parentId: null, level: 'root', status: 'accepted', internalOnly: true,
  assignee: { employeeId: 'old-router' }, reviewer: { employeeId: 'chief' }, revision: 8 };
const sections = Object.fromEntries(['needsYou','activePulse','activeTasks','upcoming','recentDeliveries']
  .map(key => [key, { availability:'ok', data:[], asOf }]));

async function exercise(f) {
  const check = (yes, message) => { if (!yes) throw new Error(message); };
  const wait = async (probe, message) => {
    for (let i = 0; i < 150; i++) {
      const result = probe();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    throw new Error(message + '\n' + document.body.innerText.slice(-450));
  };
  const button = (label, root = document) => [...root.querySelectorAll('button')]
    .find(el => el.checkVisibility() && (el.textContent.trim() === label || el.getAttribute('aria-label') === label));
  const click = async (label, root = document) => (await wait(() => {
    const el = button(label, root); return el && !el.disabled && el;
  }, 'Missing enabled button: ' + label)).click();
  const dialogOpen = () => document.querySelector('dialog[aria-labelledby="router-handoff-title"][open]');
  const storage = () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);
  const confirm = '确认主管交接';

  await click('进入工作台');
  await click('团队');
  if (!f.management) {
    await wait(() => {
      const profile = document.querySelector('.agent-profile-side');
      return document.body.innerText.includes('指定合成接任') && profile?.innerText.includes('合成 Chief') &&
        button('切换模型：未配置模型', profile);
    }, 'Missing department or employee model binding');
    for (const label of ['主管交接', '编辑公司资料', '新建部门', '编辑部门简介', '新增执行员工', '编辑员工资料']) {
      check(!button(label), 'Unexpected management action: ' + label);
    }
    return;
  }
  if (f.swapped) {
    await click('核对上次主管交接');
    const dialog = await wait(dialogOpen, 'Pending retry dialog missing after reload and role change');
    check(dialog.innerText.includes('文档第 4 版') && !dialog.innerText.includes(f.newBody), 'Wrong original version or persisted body');
    check(!button(confirm, dialog), 'Unexpected fresh confirmation while original receipt is unknown');
    await click('按原参数重试主管交接', dialog);
    await wait(() => dialog.innerText.includes('已核对主管交接回执'), 'Exact retry did not confirm receipt');
    check(!storage().includes('pending-router-handoff') && !storage().includes(f.oldBody.split('\n')[0]) &&
      !storage().includes(f.newBody.split('\n')[0]), 'Receipt did not clear private-free original draft');
    return;
  }

  await click('主管交接');
  const dialog = await wait(dialogOpen, 'Department handoff dialog missing');
  check(dialog.innerText.includes('先和 Chief 沟通') && !button(confirm, dialog), 'Handoff offered before a document was read');
  const select = async id => {
    const el = await wait(() => {
      const e = dialog.querySelector('select');
      return e && !e.disabled && [...e.options].some(option => option.value === id) && e;
    }, 'Requested eligible task missing: ' + id);
    el.value = id; el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  await click('下一页', dialog);
  await select(f.taskId);
  const old = await wait(() => dialog.querySelector('pre'), 'Authoritative document missing');
  check(old.textContent === f.oldBody && dialog.innerText.includes('文档第 3 版'), 'The exact old version was not shown');
  await select(f.declinedId);
  await wait(() => dialog.innerText.includes('接任者尚未认可'), 'Host refusal was not rendered');
  check(!dialog.querySelector('pre') && !button(confirm, dialog), 'A previous preview survived a refusal');

  await select(f.taskId);
  await click(confirm, dialog);
  await wait(() => dialog.innerText.includes('交接正文版本已变化'), 'Stale Host refusal missing');
  check(!dialog.querySelector('pre') && !button(confirm, dialog), 'Stale approval could be reused');

  await select(f.taskId);
  await wait(() => dialog.querySelector('pre')?.textContent === f.newBody, 'Exact revised document not shown');
  check(dialog.innerText.includes('文档第 4 版') && dialog.innerText.includes('原任「原任合成主管」仍在职') &&
    dialog.innerText.includes('接任「指定合成接任」成为本部门主管'), 'Destination roles, names, or version were not shown');
  await click(confirm, dialog);
  await wait(() => dialog.innerText.includes('交接结果未确认'), 'Dropped receipt not made explicit');
  check(!storage().includes(f.newBody.split('\n')[0]) && storage().includes('doc-4'), 'Retry did not hold IDs without document text');
  return 'reload';
}

test(!TEAM_MANAGEMENT_ENABLED ? 'legacy departments stay read-only even with Host management capabilities' :
  'built team UI confirms one reviewed handoff version and replays the same receipt after roles change', {
  skip: !browser, timeout: 30000,
}, async t => {
  const profile = await mkdtemp(join(tmpdir(), 'sa-router-handoff-'));
  const finished = Promise.withResolvers();
  const getCalls = [], posts = [], cursors = [], otherPosts = [];
  let current = oldPreview, swapped = false, swappedOrgReads = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname;
    const send = (data, mime, status = 200) => res.writeHead(status, {'content-type':mime, 'cache-control':'no-store'}).end(data);
    const json = (data, status) => send(JSON.stringify(data), 'application/json', status);
    const read = async () => { let text = ''; for await (const chunk of req) text += chunk; return JSON.parse(text); };
    try {
      if (path === '/') return send((await readFile(new URL('index.html', renderer), 'utf8'))
        .replace('</head>', '<script src="/test-bridge.js"></script></head>'), 'text/html');
      if (path === '/test-bridge.js') return send('window.humanConsoleBridge={getRuntimeConfig:async()=>({apiUrl:location.origin+"/api/v1",fixtureMode:false,platform:"linux",glassCapability:"web-refraction-only",resolvedTheme:"light",reducedTransparency:false,descriptorError:null}),onSystemAppearanceChange:()=>()=>{},setThemePreference:async()=>"light"};' +
        'window.addEventListener("load",async()=>{let result;try{if(await (' + exercise.toString() + ')(' +
        JSON.stringify({ management: TEAM_MANAGEMENT_ENABLED, swapped, taskId, declinedId, oldBody, newBody }) +
        ')==="reload"){location.reload();return;}result={ok:true};}catch(error){result={error:String(error)};}' +
        'await fetch("/test-result",{method:"POST",body:JSON.stringify(result)});});', 'text/javascript');
      if (/^\/assets\/[\w.-]+$/.test(path)) return send(await readFile(new URL('.' + path, renderer)),
        path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'font/woff2');
      if (path === '/test-result') { finished.resolve(await read()); return send('', 'text/plain', 204); }
      if (path === tenantPath + '/events') { res.writeHead(200, { 'content-type':'text/event-stream' }); res.write(': ready\n\n'); return; }
      if (path === '/api/v1/system/bootstrap-status') return json({ hostOnline:true, hasValidModelProfile:true, modelProfiles:[], companies:[tenant], asOf });
      if (path === tenantPath + '/overview') return json({ tenant, hostOnline:true, sections, asOf });
      if (path === tenantPath + '/organization') {
        if (swapped) swappedOrgReads++;
        return json({ tenant, chief, canRenameOrganization:true, canCreateDepartment:true, supportsRouterHandoff:true, departments:[department(swapped)], unassignedOrInactiveEmployees:[], asOf });
      }
      if (path === tenantPath + '/organization/employees/chief')
        return json({ profile:{ ...chief, profileRevision:1, createdAt:asOf }, tasks:{ asAssignee:[], asReviewer:[], cleanupResponsibilities:[] }, recentConversations:[], asOf });
      if (path === tenantPath + '/tasks') {
        cursors.push(url.searchParams.get('cursor'));
        assert.equal(url.searchParams.get('status'), 'accepted');
        assert.equal(url.searchParams.get('rootOnly'), 'true');
        assert.equal(url.searchParams.get('assigneeId'), 'old-router');
        if (!url.searchParams.has('cursor')) return json({ items:[], hasMore:true, nextCursor:cursor, asOf });
        assert.equal(url.searchParams.get('cursor'), cursor);
        return json({ items:[{ ...task, revision:current.taskRevision }, { ...task, taskId:declinedId, title:'普通已验收任务' }],
          hasMore:false, nextCursor:null, asOf });
      }
      if (path.startsWith(handoffPath) && req.method === 'GET') {
        getCalls.push(path);
        return path === handoffPath + taskId ? json(current) :
          json({ error:{ code:'CONFLICT', message:'接任者尚未认可此版本。' } }, 409);
      }
      if (path === handoffPath + taskId && req.method === 'POST') {
        posts.push(await read());
        if (posts.length === 1) {
          current = newPreview;
          return json({ error:{ code:'REVISION_CONFLICT', message:'交接正文版本已变化，请重新核对。' } }, 409);
        }
        if (posts.length === 2) {
          swapped = true;
          return json({ error:{ code:'HOST_UNAVAILABLE', message:'Synthetic receipt loss' } }, 503);
        }
        const { body:_body, ...reference } = newPreview;
        return json({ ...reference, outgoingRevision:5, incomingRevision:7 });
      }
      if (req.method === 'POST') otherPosts.push(path);
      return json({ error:{ code:'NOT_FOUND', message:'Unmapped local fixture route' } }, 404);
    } catch (error) { finished.resolve({ error:String(error) }); res.destroy(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const proc = spawn(browser, ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--disable-background-networking',
    '--user-data-dir=' + profile, origin], { stdio:['ignore', 'ignore', 'pipe'] });
  let log = '';
  proc.stderr.on('data', data => { log = (log + data).slice(-1800); });
  const exited = once(proc, 'exit');
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    await exited.catch(() => {});
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(profile,{recursive:true,force:true});
  });
  const result = await Promise.race([finished.promise, exited.then(([code]) => ({error:'Chromium exited '+code+': '+log}))]);
  assert.equal(result.ok, true, result.error);
  if (!TEAM_MANAGEMENT_ENABLED) {
    assert.deepEqual({ getCalls, posts, cursors, otherPosts }, { getCalls: [], posts: [], cursors: [], otherPosts: [] });
    return;
  }
  assert.deepEqual(getCalls, [taskId, declinedId, taskId, taskId].map(id => handoffPath + id));
  assert.ok(cursors.includes(null) && cursors.includes(cursor));
  assert.ok(swappedOrgReads > 0);
  assert.equal(posts.length, 3);
  for (const [i, { operationKey, ...selection }] of posts.entries()) {
    const { taskId:_id, body:_body, ...reference } = i === 0 ? oldPreview : newPreview;
    assert.ok(operationKey);
    assert.deepEqual(selection, reference);
  }
  assert.notEqual(posts[0].operationKey, posts[1].operationKey);
  assert.deepEqual(posts[1], posts[2]);
  assert.deepEqual(otherPosts, []);
});
