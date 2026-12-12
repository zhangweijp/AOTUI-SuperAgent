import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// After building the Console: AOTUI_CONSOLE_TEST_CHROMIUM=/path/to/chromium node --test tests/model-cutover-handoff.browser.mjs
const browser = process.env.AOTUI_CONSOLE_TEST_CHROMIUM;
const renderer = new URL('../out/renderer/', import.meta.url);
const asOf = '2026-12-12T00:00:00.000Z';
const tenant = { tenantId: 'synthetic-company', name: '合成公司', overview: '', status: 'active', revision: 1, createdAt: asOf };
const profile = { profileId: 'chosen-profile', configurationRevision: 9, label: '目标配置', providerId: 'compatible',
  modelId: 'synthetic/selected', baseURL: 'https://receiver.test/v1', status: 'valid', updatedAt: asOf };
const employee = { employeeId: 'chief', agentId: 'chief-agent', displayName: '合成 Chief', role: 'chief',
  departmentId: null, departmentName: null, modelProfile: profile, employmentStatus: 'active' };
employee.activity = { ...employee, hostStatus: { primary: 'Dormant' }, blockingReason: 'none', pendingAttentionCount: 0, associatedTasks: [], asOf };

const mainExcerpt = '保留两格  \r\n公开结论 🚀';
const linkedExcerpt = '只选这个材料片段';
const oversize = 'X'.repeat(4097);
const source = { taskId: 'task-one', revision: 7, reqVersion: 3, brief: 'NO-MAIN-PRIVATE\n' + mainExcerpt + '\n' + oversize,
  evidence: [
    { taskId: 'linked-one', revision: 4, reqVersion: 2, brief: 'NO-LINK-PRIVATE\n' + linkedExcerpt },
    { taskId: 'linked-two', revision: 1, reqVersion: 1, brief: 'NO-OTHER-EVIDENCE' },
  ] };
const task = { taskId: source.taskId, title: '可选任务', parentId: null, level: 'root', status: 'assigned',
  assignee: { kind: 'agent', employeeId: employee.employeeId, displayName: employee.displayName },
  reviewer: { kind: 'human_owner', displayName: 'Owner' }, revision: 7, currentReqVersion: 3,
  childCounts: {}, updatedAt: asOf };
const tasks = { asAssignee: [task, { ...task, taskId: 'held', held: true }, { ...task, taskId: 'closed', status: 'accepted' }],
  asReviewer: [task], cleanupResponsibilities: [{ ...task, taskId: 'cleanup-only' }] };
const sections = Object.fromEntries(['needsYou','activePulse','activeTasks','upcoming','recentDeliveries']
  .map(key => [key, { availability: 'ok', data: [], asOf }]));
const target = { profileId: profile.profileId, configurationRevision: 9, providerId: profile.providerId,
  modelId: profile.modelId, baseURL: profile.baseURL };
const budget = { estimated: 600, inputLimit: 600, outputReserved: 200, contextWindow: 800 };
const system = 'Synthetic system notice.\nNo tools or write access.';
const modelText = '<img src="https://invalid.test/should-not-render"> 只读建议';
const employeePath = '/api/v1/tenants/' + tenant.tenantId + '/organization/employees/' + employee.employeeId;
const handoffPath = employeePath + '/model-cutover/handoff';

async function exercise() {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const wait = async (probe, message) => {
    for (let i = 0; i < 100; i++) {
      const result = probe();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error(message + '\n' + document.body.innerText.slice(-350));
  };
  const button = (label, root = document) => [...root.querySelectorAll('button')]
    .find(el => el.checkVisibility() && (el.textContent.trim() === label || el.getAttribute('aria-label') === label));
  const click = async (label, root = document) => (await wait(() => {
    const el = button(label, root);
    return el && !el.disabled && el;
  }, 'Enabled button missing: ' + label)).click();
  const change = (select, value) => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const selectText = (name, snippet) => {
    const field = document.querySelector('textarea[aria-label="' + name + '"]');
    const index = field.value.indexOf(snippet);
    check(index >= 0, 'Fixture excerpt absent');
    field.focus();
    field.setSelectionRange(index, index + snippet.length);
  };
  const stage = enabled => fetch('/test-stage', { method: 'POST', body: enabled ? 'ready' : 'answered' });
  const chooseTask = async () => {
    await click('只读交接一项任务');
    const dialog = await wait(() => document.querySelector('dialog[open]'), 'Handoff dialog missing');
    const select = dialog.querySelector('select');
    check([...select.options].map(option => option.value).join(',') === ',task-one', 'Task option widened/duplicated');
    change(select, 'task-one');
    await wait(() => dialog.querySelector('textarea[aria-label="任务要求原文"]'), 'Current Office source missing');
    return dialog;
  };

  await click('团队');
  await wait(() => button('隔离验证新模型'), 'Independent validation unavailable');
  check(!button('只读交接一项任务'), 'Handoff offered without capability');
  await stage(true);
  const localBefore = JSON.stringify({ ...localStorage });
  const sessionBefore = JSON.stringify({ ...sessionStorage });
  let dialog = await chooseTask();
  check(button('生成出站预览', dialog).disabled, 'Excerpts must be explicitly selected');
  check(dialog.querySelectorAll('select')[1].value === '', 'Default material should be none');
  await click('关闭', dialog);
  dialog = await chooseTask();
  check(button('生成出站预览', dialog).disabled, 'Selection retained after closing');
  selectText('任务要求原文', 'X'.repeat(4097));
  await click('选用任务摘录', dialog);
  check(button('生成出站预览', dialog).disabled, 'Oversize selection was clipped or allowed');
  selectText('任务要求原文', '保留两格  \n公开结论 🚀');
  await click('选用任务摘录', dialog);
  await click('生成出站预览', dialog);
  await wait(() => dialog.innerText.includes('目标模型上下文上限未知。'), 'Host refusal not shown');
  check(!button('确认发送这份只读交接', dialog), 'Unknown limit allowed confirmation');

  change(dialog.querySelectorAll('select')[1], 'linked-one');
  await wait(() => dialog.querySelector('textarea[aria-label="材料要求原文"]'), 'Selected material missing');
  check(button('生成出站预览', dialog).disabled, 'Material automatically selected its text');
  selectText('材料要求原文', '只选这个材料片段');
  await click('选用材料摘录', dialog);
  await click('生成出站预览', dialog);
  await wait(() => button('返回修改', dialog), 'Full preview unavailable');
  const [system, content] = [...dialog.querySelectorAll('section pre')].map(node => node.textContent);
  check(system === 'Synthetic system notice.\nNo tools or write access.', 'The exact system text was not shown');
  check(content.includes('"evidence"') && !content.includes('NO-'), 'Outbound preview did not isolate excerpts');
  for (const value of ['https://receiver.test/v1', 'synthetic/selected', 'chosen-profile', '版本 9', '600 / 上限 600', '输出预留 200', '上下文上限 800'])
    check(dialog.innerText.includes(value), 'Preview missing: ' + value);
  await click('返回修改', dialog);
  change(dialog.querySelectorAll('select')[1], '');
  check(!button('确认发送这份只读交接', dialog), 'Old preview survived material change');
  await click('生成出站预览', dialog);
  await wait(() => button('确认发送这份只读交接', dialog), 'New preview unavailable');
  check(!dialog.querySelector('section[aria-label="任务交接正文"] pre').textContent.includes('"evidence"'), 'Optional material still included');
  const confirm = button('确认发送这份只读交接', dialog);
  confirm.click();
  confirm.click();
  await wait(() => document.body.innerText.includes('尚未确认交接结果'), 'Uncertain send was not status-only');
  check(!button('只读交接一项任务'), 'Uncertain send offered another submission');
  const tabs = document.querySelector('[aria-label="员工主页视图"]');
  await click('任务', tabs);
  await wait(() => !button('刷新只读交接状态'), 'Task tab did not dismount the control');
  await click('档案', tabs);
  await wait(() => button('刷新只读交接状态'), 'Switching views lost the status-only lock');
  check(!button('只读交接一项任务'), 'Switching views offered another submission');
  check(button('隔离验证新模型'), 'Handoff status was substituted for the independent validation control');
  check(localBefore === JSON.stringify({ ...localStorage }) && sessionBefore === JSON.stringify({ ...sessionStorage }), 'Handoff wrote to browser storage');

  await stage(false);
  await click('刷新只读交接状态');
  await wait(() => document.body.innerText.includes('已收到只读建议'), 'Authoritative status did not refresh');
  check(document.body.innerText.includes('<img src="https://invalid.test/should-not-render"> 只读建议'), 'Accepted reply not rendered as text');
  check(!document.querySelector('img[src*="should-not-render"]'), 'Provider text was rendered as HTML');
}

test('built Organization Console uses exact excerpts and only the confirmed read-only preview', { skip: !browser, timeout: 30000 }, async t => {
  const userData = await mkdtemp(join(tmpdir(), 'sa-handoff-browser-'));
  const reported = Promise.withResolvers();
  let stage = 'hidden';
  const reads = [], previews = [], submits = [];
  const wrongPosts = [];
  const streams = new Set();
  const inspector = () => ({
    supportsModelCutover: true, profile: { ...employee, createdAt: asOf, modelCutover: {
      status: 'awaiting_source_approval', modelProfileId: profile.profileId, controlRevision: 5,
      targetProfileRevision: 9, canValidate: true,
      ...(stage === 'ready' && { canHandoff: true }),
      ...(stage === 'answered' && { handoff: { status: 'answered', text: modelText } }),
    } }, tasks, recentConversations: [], asOf,
  });
  const body = async req => {
    let text = ''; for await (const chunk of req) text += chunk; return text;
  };
  const server = createServer(async (req, res) => {
    const send = (data, mime, status = 200) => res.writeHead(status, { 'content-type': mime, 'cache-control': 'no-store' }).end(data);
    const json = (obj, status) => send(JSON.stringify(obj), 'application/json', status);
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    try {
      if (path === '/') return send((await readFile(new URL('index.html', renderer), 'utf8'))
        .replace('</head>', '<script src="/bridge.js"></script></head>'), 'text/html');
      if (path === '/bridge.js') return send('window.humanConsoleBridge={ getRuntimeConfig:async()=>({apiUrl:location.origin+"/api/v1",fixtureMode:false, platform:"linux",glassCapability:"web-refraction-only",resolvedTheme:"light",reducedTransparency:false,descriptorError:null}),onSystemAppearanceChange:()=>()=>{},setThemePreference:async()=>"light" }; window.addEventListener("load",async()=>{let result; try { await (' + exercise.toString() + ')(); result={ok:true}; } catch(error) { result={error:String(error)}; } await fetch("/test-result",{method:"POST",body:JSON.stringify(result)});});', 'text/javascript');
      if (/^\/assets\/[\w.-]+$/.test(path)) return send(await readFile(new URL('.' + path, renderer)),
        path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'font/woff2');
      if (path === '/test-stage') {
        stage = await body(req);
        if (stage === 'ready') for (const stream of streams) stream.write('event: invalidation\ndata: ' +
          JSON.stringify({ tenantId: tenant.tenantId, streamEpoch: 'test', seq: 1, resources: ['organization'], asOf }) + '\n\n');
        return send('', 'text/plain', 204);
      }
      if (path === '/test-result') { reported.resolve(JSON.parse(await body(req))); return send('', 'text/plain', 204); }
      if (path.endsWith('/events')) {
        streams.add(res);
        res.on('close', () => streams.delete(res));
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(': ready\n\n');
        return;
      }
      if (path === '/api/v1/system/bootstrap-status') return json({ hostOnline: true, hasValidModelProfile: true, modelProfiles: [profile], companies: [tenant], asOf });
      if (path.endsWith('/overview')) return json({ tenant, hostOnline: true, sections, asOf });
      if (path.endsWith('/organization')) return json({ tenant, chief: employee, departments: [], unassignedOrInactiveEmployees: [], asOf });
      if (path === employeePath) return json(inspector());
      if (path === handoffPath + '/source/task-one' && req.method === 'GET') { reads.push(path); return json(source); }
      if (path === handoffPath + '/preview' && req.method === 'POST') {
        const input = JSON.parse(await body(req));
        previews.push(input);
        if (previews.length === 1) return json({ error: { code: 'CONFLICT', message: '目标模型上下文上限未知。' } }, 409);
        return json({ target, system, budget, content: JSON.stringify({ task: input.task, evidence: input.evidence }),
          approval: 'approved-' + previews.length });
      }
      if (path === handoffPath && req.method === 'POST') {
        submits.push(JSON.parse(await body(req)));
        return json({ error: { code: 'HOST_UNAVAILABLE', message: 'Queue result lost', retryable: true } }, 503);
      }
      if (req.method === 'POST') wrongPosts.push(path);
      return json({ error: { code: 'NOT_FOUND', message: 'Unmapped synthetic route' } }, 404);
    } catch (error) {
      reported.resolve({ error: String(error) }); res.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const proc = spawn(browser, ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--disable-background-networking', '--user-data-dir=' + userData, origin], { stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  proc.stderr.on('data', data => { log = (log + data).slice(-2000); });
  const exited = once(proc, 'exit');
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    await exited.catch(() => {});
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(userData, { recursive: true, force: true });
  });
  const result = await Promise.race([reported.promise, exited.then(([code]) => ({ error: 'Chromium exited ' + code + ': ' + log }))]);
  assert.equal(result.ok, true, result.error);
  assert.equal(reads.length, 2);
  assert.equal(previews.length, 3);
  assert.equal(new Set(previews.map(row => row.operationKey)).size, 3);
  const pick = { taskId: source.taskId, revision: source.revision, reqVersion: source.reqVersion, excerpt: mainExcerpt };
  previews.forEach(({ operationKey, ...rest }, index) => assert.deepEqual(rest, {
    task: pick, expectedControlRevision: 5, modelProfileId: profile.profileId, expectedProfileRevision: 9,
    ...(index === 1 && { evidence: { taskId: 'linked-one', revision: 4, reqVersion: 2, excerpt: linkedExcerpt } }),
  }));
  assert.deepEqual(submits, [{ ...previews.at(-1), approval: 'approved-3' }]);
  assert.deepEqual(wrongPosts, []);
});
