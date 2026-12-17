import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { allChiefMessages, descriptorClient } from './local-host.mjs';
import { provisionProfessionalRoster, readRoster } from './run-office.mjs';
import { scriptedActors } from '../../super-agent-host/test/fixtures/office-scripted-actors.mjs';

const USAGE =
  'Usage: node scripts/acceptance/desktop-429-recovery.mjs --app <signed.app> [--out-root <parent-directory>]\n' +
  '  Env fallback: AOTUI_RECOVERY_DESKTOP_APP or AOTUI_DESKTOP_TEST_APP\n' +
  '  Every run creates a fresh unique output directory inside --out-root (default: OS tmpdir) and never overwrites prior archives.';

const { values } = parseArgs({
  strict: true,
  options: {
    app: { type: 'string' },
    'out-root': { type: 'string' },
    help: { type: 'boolean' },
  },
});

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

const rawApp = values.app ?? process.env.AOTUI_RECOVERY_DESKTOP_APP ?? process.env.AOTUI_DESKTOP_TEST_APP;
if (!rawApp) {
  console.error(USAGE);
  process.exit(2);
}

assert.equal(process.platform, 'darwin', 'macOS is required to run the signed desktop window recovery check');
const APP = await realpath(rawApp);
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', APP], { stdio: 'ignore' });

const outRoot = values['out-root'] ? resolve(values['out-root']) : tmpdir();
await mkdir(outRoot, { recursive: true });
const OUT_DIR = await realpath(await mkdtemp(join(outRoot, 'aotui-desktop-429-evidence-')));
console.error(`[desktop-429-recovery] outputDir=${OUT_DIR}`);

const rootTitle = 'Department recommendation after invoice review';
const departmentResult =
  'Hold INV04 (PO04 and GR04) for a 9,000 RMB correction. Verify approved freight separately and keep the review evidence.';
const formalBody =
  'The reviewed department recommendation is to hold INV04 for the 9,000 RMB correction and retain the PO04 and GR04 evidence.';
const reviewCall = 'desktop-recovery-accept-root';
const exhaustedCode = 'PROVIDER_HTTP_429_RETRIES_EXHAUSTED';

function desktopExecutable(app) {
  return execFileSync(
    '/usr/libexec/PlistBuddy',
    ['-c', 'Print :CFBundleExecutable', join(app, 'Contents/Info.plist')],
    { encoding: 'utf8' },
  ).trim();
}

function findWindowId(pid) {
  const script = `
import CoreGraphics
let opts = CGWindowListOption(arrayLiteral: .optionOnScreenOnly, .excludeDesktopElements)
if let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] {
  for w in list {
    let ownerPid = w[kCGWindowOwnerPID as String] as? Int32 ?? -1
    let layer = w[kCGWindowLayer as String] as? Int ?? -1
    let bounds = w[kCGWindowBounds as String] as? [String: Any]
    let width = bounds?["Width"] as? Double ?? 0
    let height = bounds?["Height"] as? Double ?? 0
    if ownerPid == ${pid} && layer == 0 && width >= 600 && height >= 400 {
      if let num = w[kCGWindowNumber as String] as? Int {
        print(num)
        break
      }
    }
  }
}
`;
  try {
    const out = execFileSync('/usr/bin/swift', ['-e', script], { encoding: 'utf8' }).trim();
    return out ? Number(out) : null;
  } catch {
    return null;
  }
}

async function connectCdp(url) {
  const socket = new WebSocket(url);
  await once(socket, 'open', { signal: AbortSignal.timeout(15000) });
  const pending = new Map();
  let id = 0;
  socket.addEventListener('message', (event) => {
    const packet = JSON.parse(event.data);
    const waiting = pending.get(packet.id);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    pending.delete(packet.id);
    if (packet.error) waiting.reject(new Error(`CDP error: ${JSON.stringify(packet.error)}`));
    else waiting.resolve(packet.result);
  });
  function call(method, params = {}) {
    const requestId = ++id;
    return new Promise((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        rejectCall(new Error(`CDP timeout: ${method}`));
      }, 15000);
      pending.set(requestId, { resolve: resolveCall, reject: rejectCall, timer });
      socket.send(JSON.stringify({ id: requestId, method, params }));
    });
  }
  async function evaluate(fn, ...args) {
    const expression = `(${fn.toString()})(...${JSON.stringify(args)})`;
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(`Eval exception: ${JSON.stringify(result.exceptionDetails)}`);
    }
    return result.result.value;
  }
  return { call, evaluate, close: () => socket.close() };
}

async function until(read, label, timeoutMs = 25000, pollMs = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await read();
    if (v) return v;
    await delay(pollMs);
  }
  throw new Error(`Timeout waiting for: ${label}`);
}

async function launchSignedDesktop(profile, descriptor) {
  await rm(join(profile, 'DevToolsActivePort'), { force: true });
  const executable = desktopExecutable(APP);
  const ui = spawn(
    join(APP, 'Contents/MacOS', executable),
    ['--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'],
    {
      env: Object.fromEntries(
        ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])),
      ),
      stdio: 'ignore',
    },
  );
  const exited = once(ui, 'exit');
  let page;
  try {
    const wsUrl = await until(async () => {
      assert.equal(ui.exitCode, null, 'Signed app exited early');
      try {
        const port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim();
        if (!/^\d+$/.test(port)) return null;
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        return targets.find((t) => t.type === 'page' && t.url.startsWith('file:'))?.webSocketDebuggerUrl ?? null;
      } catch {
        return null;
      }
    }, 'signed desktop CDP target');
    page = await connectCdp(wsUrl);
    await until(() => existsSync(descriptor), 'packaged Host descriptor');
    const api = descriptorClient(descriptor, AbortSignal.timeout(90000));
    await until(() => findWindowId(ui.pid), 'macOS CGWindowID');

    async function stop() {
      page?.close();
      if (ui.exitCode === null && ui.signalCode === null) {
        execFileSync(
          '/usr/bin/osascript',
          [
            '-l',
            'JavaScript',
            '-e',
            `ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${ui.pid}).terminate;`,
          ],
          { stdio: 'ignore' },
        );
        await until(() => ui.exitCode !== null || ui.signalCode !== null, 'native app quit', 30000);
      }
      const [code, signal] = await exited;
      assert.equal(code, 0, `unexpected exit code ${code}`);
      assert.equal(signal, null, `unexpected exit signal ${signal}`);
      await until(() => !existsSync(descriptor), 'descriptor cleanup after quit', 15000);
    }

    async function clickSidebar(label) {
      await until(
        () =>
          page.evaluate((target) => {
            const btn = [...document.querySelectorAll('button')].find(
              (b) => (b.innerText.trim() === target || b.getAttribute('aria-label') === target) && b.checkVisibility() && !b.disabled,
            );
            if (!btn) return false;
            btn.click();
            return true;
          }, label),
        `sidebar click ${label}`,
      );
    }

    async function inspectGovernanceRows() {
      return page.evaluate(() => {
        const rows = [...document.querySelectorAll('[data-agent-id]')];
        return rows.map((row) => {
          const agentId = row.getAttribute('data-agent-id');
          const buttons = [...row.querySelectorAll('button')]
            .filter((b) => b.checkVisibility())
            .map((b) => b.innerText.trim());
          const text = row.innerText.replace(/\s+/g, ' ').trim();
          return {
            agentId,
            text,
            hasResumeButton: buttons.includes('恢复运行'),
            resumeButtonCount: buttons.filter((b) => b === '恢复运行').length,
            hasPauseButton: buttons.includes('暂停准入'),
            visibleButtons: buttons,
          };
        });
      });
    }

    async function shot(name) {
      const target = join(OUT_DIR, name);
      const { data } = await page.call('Page.captureScreenshot', { format: 'png' });
      await writeFile(target, Buffer.from(data, 'base64'));
      return target;
    }

    return { ui, page, api, stop, clickSidebar, inspectGovernanceRows, shot };
  } catch (err) {
    page?.close();
    if (ui.exitCode === null && ui.signalCode === null) ui.kill('SIGKILL');
    throw err;
  }
}

const dir = await realpath(await mkdtemp(join(tmpdir(), 'aotui-desktop-429-')));
const descriptor = join(dir, 'human-api.json');
const traffic = [];
let refuseChief = false;

const model = scriptedActors({
  httpErrorForRole(role) {
    const refused = role === 'Chief' && refuseChief;
    traffic.push({ role, httpStatus: refused ? 429 : 200, at: new Date().toISOString() });
    return refused ? 429 : undefined;
  },
});
const { chief, router } = model;

// Thin local wrapper so HTTP 429 carries OpenRouter's `upstream_provider_shared_pool` metadata,
// causing Host itself to schedule run-level `provider_retrying` (2s -> 4s backoff) before exhausting at 3 attempts.
const proxyServer = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const bodyBuf = Buffer.concat(chunks);
  const upstream = await fetch(`http://127.0.0.1:${model.server.address().port}${req.url}`, {
    method: req.method,
    headers: { 'content-type': req.headers['content-type'] ?? 'application/json' },
    body: bodyBuf,
  });
  if (upstream.status === 429) {
    res.writeHead(429, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        error: {
          code: 429,
          message: 'Fixture refused the request (shared pool rate limit).',
          metadata: { limit_source: 'upstream_provider_shared_pool' },
        },
      }),
    );
    return;
  }
  const text = await upstream.text();
  res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'text/event-stream' });
  res.end(text);
});

const evidence = {
  appPath: APP,
  outputDir: OUT_DIR,
  screenshotSource: 'Electron renderer of the verified macOS window',
  traffic,
  stages: {},
};

let desktop;
try {
  await new Promise((resolveListen) => model.server.listen(0, '127.0.0.1', resolveListen));
  await new Promise((resolveListen) => proxyServer.listen(0, '127.0.0.1', resolveListen));

  // === EPOCH 1: Launch real signed Mac app ===
  desktop = await launchSignedDesktop(dir, descriptor);
  const { profile } = await desktop.api('system/model-profiles', {
    operationKey: 'desktop-recovery-profile',
    providerId: 'openrouter',
    modelId: 'fixture',
    baseURL: `http://127.0.0.1:${proxyServer.address().port}/v1`,
    apiKey: 'loopback-desktop-429-fixture',
  });
  const company = await desktop.api('companies', {
    operationKey: 'desktop-recovery-company',
    name: '限流恢复桌面验收公司',
    overview: '本地受控模型 429 重试耗尽与治理恢复实测',
    modelProfileId: profile.profileId,
    employeeNames: { companyHead: 'Chief', orgDesignHead: 'Sofia', generalExecutor: 'Tom' },
  });
  assert.equal(company.status, 'ready');
  evidence.tenantId = company.tenantId;
  const tenantPath = `tenants/${company.tenantId}`;
  const req = (path, body) => desktop.api(`${tenantPath}/${path}`, body);
  const unitId = await provisionProfessionalRoster(desktop.api, tenantPath, profile.profileId, { router: 'Router', executor: 'Executor' });
  const org = await req('organization');
  const roster = readRoster(org, unitId);
  const chiefId = roster.agents.chief;
  const employeeAgents = org.employees.filter(employee => employee.active).map(employee => employee.agentId).sort();
  const matchesRoster = rows => rows.length === employeeAgents.length &&
    rows.map(row => row.agentId).sort().every((agentId, index) => agentId === employeeAgents[index]);

  const { message: goal } = await req('chief/messages', {
    operationKey: 'desktop-recovery-goal',
    content:
      'Review synthetic invoice INV04. PO04 and GR04 show 30 units at 3,000 RMB. The invoice bills 33 units. Return the reviewed recommendation here.',
  });

  await chief.demand('Owner');
  await chief.open('Home', 'Owner');
  await chief.step(
    'Home',
    'create_task',
    (p) => ({
      operation_key: 'desktop-recovery-root',
      title: rootTitle,
      brief: goal.content,
      assignee: p.ref('Home', 'Router'),
      origin_message: p.ref('Conversation', `Owner message ${goal.seq}`, 'Owner'),
    }),
    { refs: ['assignee', 'origin_message'] },
  );
  await chief.finish();

  const [root] = (await req('tasks')).items;
  const taskId = root.taskId;
  await router.demand(rootTitle);
  await router.open('Home', rootTitle);
  await router.step(
    'TaskDetail',
    'submit_work',
    () => ({ operation_key: 'desktop-recovery-dept-v1', result: departmentResult }),
    { name: rootTitle },
  );
  await router.finish();

  await desktop.page.call('Page.reload', { ignoreCache: true });
  await delay(800);
  await desktop.clickSidebar('运行治理');
  await until(async () => matchesRoster(await desktop.inspectGovernanceRows()), 'the current company roster in Governance');

  await chief.demand(rootTitle);
  await chief.open('Home', rootTitle);
  const reviewPacket = await chief.take();
  const reviewView = reviewPacket.view('TaskDetail', rootTitle);
  const reviewTool = 'office-TaskDetail-review_work';
  refuseChief = true;
  chief.release(reviewPacket, [
    {
      id: reviewCall,
      name: reviewTool,
      args: {
        view_id: reviewView.view_id,
        args: { operation_key: 'desktop-accept-root', decision: 'accept' },
        refSlots: [],
      },
    },
  ]);

  // CONTROL CHECK 1: Capture auto-backoff state (`provider_retrying`, `nextRetryAt !== null`) in signed window
  const retryingApiState = await until(
    async () => {
      const gov = await req('governance/host');
      const c = gov.agents.find((a) => a.agentId === chiefId);
      if (c?.activity.blockingReason === 'provider_retrying' && c.activity.nextRetryAt) {
        return { hostEpoch: gov.hostEpoch, chief: c };
      }
      return null;
    },
    'Chief enters provider_retrying backoff',
    12000,
    50,
  );

  const retryingDom = await until(
    async () => {
      const rows = await desktop.inspectGovernanceRows();
      const cRow = rows.find((r) => r.agentId === chiefId);
      if (matchesRoster(rows) && cRow?.text.includes('自动重试中')) return rows;
      return null;
    },
    'Governance DOM shows provider_retrying backoff',
    8000,
    60,
  );

  const retryingChiefRow = retryingDom.find((r) => r.agentId === chiefId);
  const retryingNormalRows = retryingDom.filter((r) => r.agentId !== chiefId);
  assert.equal(retryingChiefRow.hasResumeButton, false, 'Auto-backoff row MUST NOT show 恢复运行');
  assert.equal(retryingChiefRow.hasPauseButton, true, 'Auto-backoff row should keep 暂停准入');
  for (const nr of retryingNormalRows) {
    assert.equal(nr.hasResumeButton, false, 'Normal employee row MUST NOT show 恢复运行');
    assert.equal(nr.hasPauseButton, true);
  }
  const shotBackoff = await desktop.shot('01-governance-retrying-backoff.png');
  evidence.stages.autoBackoffControl = {
    hostEpoch: retryingApiState.hostEpoch,
    chiefPaused: retryingApiState.chief.operationalControl.paused,
    chiefControlRevision: retryingApiState.chief.operationalControl.controlRevision,
    chiefBlockingReason: retryingApiState.chief.activity.blockingReason,
    chiefBlockingDetail: retryingApiState.chief.activity.blockingDetail,
    chiefNextRetryAt: retryingApiState.chief.activity.nextRetryAt,
    domRows: retryingDom,
    screenshot: shotBackoff,
  };

  // Wait for 3x HTTP 429 retries to exhaust
  const exhaustedApiBeforeStop = await until(
    async () => {
      const gov = await req('governance/host');
      const c = gov.agents.find((a) => a.agentId === chiefId);
      if (c?.activity.blockingDetail === exhaustedCode) return { hostEpoch: gov.hostEpoch, chief: c };
      return null;
    },
    'Chief exhausts 429 retries',
    25000,
    120,
  );

  assert.equal(exhaustedApiBeforeStop.chief.operationalControl.paused, false);
  assert.equal(exhaustedApiBeforeStop.chief.activity.nextRetryAt, null);
  assert.equal(traffic.filter((t) => t.httpStatus === 429).length, 3);

  await desktop.stop();
  desktop = undefined;

  // === EPOCH 2: Restore local model service, reopen SAME signed Mac app ===
  const trafficCountBeforeRestart = traffic.length;
  refuseChief = false;
  desktop = await launchSignedDesktop(dir, descriptor);
  const req2 = (path, body) => desktop.api(`tenants/${company.tenantId}/${path}`, body);

  await delay(650);
  assert.equal(
    traffic.length,
    trafficCountBeforeRestart,
    'Restored service must NOT auto-fire requests before explicit resume',
  );

  const govAfterRestart = await req2('governance/host');
  const chiefAfterRestart = govAfterRestart.agents.find((a) => a.agentId === chiefId);
  assert.equal(govAfterRestart.hostEpoch, 2);
  assert.equal(chiefAfterRestart.operationalControl.paused, false);
  assert.equal(chiefAfterRestart.operationalControl.controlRevision, 1);
  assert.equal(chiefAfterRestart.activity.blockingReason, 'provider_auth_or_config_error');
  assert.equal(chiefAfterRestart.activity.blockingDetail, exhaustedCode);
  assert.equal(chiefAfterRestart.activity.nextRetryAt, null);

  await desktop.clickSidebar('运行治理');
  const exhaustedDom = await until(async () => {
    const rows = await desktop.inspectGovernanceRows();
    const cRow = rows.find((r) => r.agentId === chiefId);
    if (matchesRoster(rows) && cRow?.text.includes('模型服务限流') && cRow.hasResumeButton) return rows;
    return null;
  }, 'Governance DOM shows 恢复运行 on exhausted Chief row');

  const exhaustedChiefRow = exhaustedDom.find((r) => r.agentId === chiefId);
  const exhaustedNormalRows = exhaustedDom.filter((r) => r.agentId !== chiefId);
  assert.equal(exhaustedChiefRow.resumeButtonCount, 1, 'Exhausted Chief row must show exactly 1 恢复运行 button');
  assert.equal(exhaustedChiefRow.hasPauseButton, true, 'paused=false row retains 暂停准入');
  for (const nr of exhaustedNormalRows) {
    assert.equal(nr.hasResumeButton, false, 'Normal employee control MUST NOT show 恢复运行');
    assert.equal(nr.hasPauseButton, true);
  }
  await delay(350);
  const shotBeforeResume = await desktop.shot('02-governance-429-exhausted-before-resume.png');
  evidence.stages.beforeUiResume = {
    hostEpoch: govAfterRestart.hostEpoch,
    chiefPaused: chiefAfterRestart.operationalControl.paused,
    chiefControlRevision: chiefAfterRestart.operationalControl.controlRevision,
    chiefBlockingReason: chiefAfterRestart.activity.blockingReason,
    chiefBlockingDetail: chiefAfterRestart.activity.blockingDetail,
    chiefNextRetryAt: chiefAfterRestart.activity.nextRetryAt,
    domRows: exhaustedDom,
    screenshot: shotBeforeResume,
  };

  // === CLICK REAL 「恢复运行」 BUTTON IN THE SIGNED MAC WINDOW ===
  const clicked = await desktop.page.evaluate((agentId) => {
    const row = document.querySelector(`[data-agent-id="${CSS.escape(agentId)}"]`);
    const btn = [...(row?.querySelectorAll('button') ?? [])].find(
      (b) => b.innerText.trim() === '恢复运行' && b.checkVisibility() && !b.disabled,
    );
    if (!btn) return false;
    btn.click();
    return true;
  }, chiefId);
  assert.equal(clicked, true, 'Failed to click 恢复运行 button in Governance UI');

  const recovered = await chief.take();
  const originalReview = recovered.wire.messages.find((m) => m.role === 'tool' && m.tool_call_id === reviewCall);
  assert.ok(originalReview?.content.includes(taskId), 'Recovered Chief request must include original committed review result');

  await chief.open('Home', rootTitle);
  const acceptedView = await chief.take();
  assert.ok(acceptedView.view('TaskDetail', rootTitle).body.includes('**Status:** accepted'));
  assert.equal(acceptedView.wire.tools.some((t) => t.function.name === reviewTool), false);
  await chief.open('TaskDetail', 'Original Owner message', rootTitle);
  await chief.step(
    'Conversation',
    'send_message',
    (p) => ({
      operation_key: 'desktop-recovery-formal-delivery',
      content: formalBody,
      delivery_for: p.ref('TaskDetail', 'this root task', rootTitle),
      request_attention: false,
    }),
    { name: 'Owner', refs: ['delivery_for'] },
  );
  await chief.finish();

  const afterResumeDom = await until(async () => {
    const rows = await desktop.inspectGovernanceRows();
    const cRow = rows.find((r) => r.agentId === chiefId);
    if (cRow && cRow.text.includes('rev 2') && !cRow.hasResumeButton && !cRow.text.includes('限流')) return rows;
    return null;
  }, 'Governance DOM updated after resume click');
  await delay(350);
  const shotAfterResume = await desktop.shot('03-governance-after-resume.png');

  const govAfterResume = await req2('governance/host');
  const chiefAfterResume = govAfterResume.agents.find((a) => a.agentId === chiefId);
  const taskDetailAfter = await req2(`tasks/${taskId}`);
  const dmMessagesAfter = await allChiefMessages(desktop.api, `tenants/${company.tenantId}`);
  const formalMessages = dmMessagesAfter.filter((m) => m.deliveredForRootTaskId === taskId);
  assert.equal(taskDetailAfter.reviewsAndChanges.length, 1, 'Root task must still have ONLY 1 review');
  assert.equal(formalMessages.length, 1, 'Original DM must have ONLY 1 formal delivery card');
  const receipt = taskDetailAfter.task.deliveryReceipt;
  assert.equal(receipt?.status, 'delivered');
  assert.equal(receipt.deliveryMessageId, formalMessages[0].messageId);
  assert.equal(receipt.terminalRevision, 3);

  await desktop.clickSidebar('Chief');
  const deliverySelector = `[data-message-id="${receipt.deliveryMessageId}"]`;
  const chiefDom = await until(
    () =>
      desktop.page.evaluate((origId, delSel) => {
        const origRows = document.querySelectorAll(`[data-message-id="${origId}"]`);
        const delRows = document.querySelectorAll(delSel);
        const formalBadges = [...document.querySelectorAll('[data-message-id]')].filter((el) =>
          el.innerText.includes('正式成果已交付'),
        );
        if (origRows.length !== 1 || delRows.length !== 1) return null;
        const card = delRows[0];
        const btn = [...card.querySelectorAll('button')].find((b) => b.innerText.trim() === '查看证据链');
        if (!btn || btn.disabled || !btn.checkVisibility()) return null;
        btn.scrollIntoView({ block: 'center' });
        return {
          origCount: origRows.length,
          delCount: delRows.length,
          visibleFormalCards: formalBadges.length,
        };
      }, goal.messageId, deliverySelector),
    'Single formal delivery card visible in Chief DM',
  );
  assert.equal(chiefDom.visibleFormalCards, 1);
  await delay(450);
  const shotChiefDelivery = await desktop.shot('04-chief-formal-delivery.png');

  await desktop.page.evaluate((delSel) => {
    const card = document.querySelector(delSel);
    const btn = [...card.querySelectorAll('button')].find((b) => b.innerText.trim() === '查看证据链');
    btn.click();
  }, deliverySelector);

  const drawerDom = await until(
    () =>
      desktop.page.evaluate((expectedId, expectedTitle) => {
        const drawer = document.querySelector(`[role="dialog"][data-task-id="${CSS.escape(expectedId)}"]`);
        if (!drawer?.checkVisibility()) return null;
        const h2 = drawer.querySelector('h2')?.innerText.trim() ?? '';
        if (h2 !== expectedTitle) return null;
        return {
          taskId: drawer.getAttribute('data-task-id'),
          heading: h2,
          containsDelivered: drawer.innerText.includes('已交付'),
          containsRev3: drawer.innerText.includes('rev 3'),
        };
      }, taskId, rootTitle),
    'Root task drawer opened from formal delivery card',
  );
  await delay(450);
  const shotTaskDrawer = await desktop.shot('05-root-task-drawer.png');

  await desktop.stop();
  desktop = undefined;

  // === STAGE 3: Post-exit durable SQLite ledger verification ===
  const hostDb = new DatabaseSync(join(dir, 'space', 'host.sqlite'), { readOnly: true });
  const officeDb = new DatabaseSync(join(dir, 'space', 'office.sqlite'), { readOnly: true });
  let ledgers;
  try {
    const ops = hostDb
      .prepare(
        `SELECT o.operationId, o.hostEpoch, o.toolCallId, o.publicToolName, o.status
         FROM operations o
         WHERE o.agentId=? AND o.publicToolName IN ('office-TaskDetail-review_work','office-Conversation-send_message')
         ORDER BY o.armedAtMs, o.operationId`,
      )
      .all(chiefId);
    const deliveries = officeDb
      .prepare(
        `SELECT receipt_id receiptId, terminal_revision terminalRevision, status, delivered_message_id deliveryMessageId
         FROM human_deliveries WHERE tenant_id=? AND root_task_id=?`,
      )
      .all(company.tenantId, taskId);
    ledgers = { ops, deliveries };
  } finally {
    officeDb.close();
    hostDb.close();
  }

  assert.equal(ledgers.ops.filter((o) => o.publicToolName === 'office-TaskDetail-review_work').length, 1);
  assert.equal(ledgers.ops.filter((o) => o.publicToolName === 'office-Conversation-send_message').length, 1);
  assert.equal(ledgers.deliveries.length, 1);
  assert.equal(ledgers.deliveries[0].receiptId, receipt.receiptId);

  evidence.stages.afterUiResumeAndDelivery = {
    hostEpoch: govAfterResume.hostEpoch,
    chiefControlRevision: chiefAfterResume.operationalControl.controlRevision,
    chiefPaused: chiefAfterResume.operationalControl.paused,
    chiefBlockingReason: chiefAfterResume.activity.blockingReason,
    chiefBlockingDetail: chiefAfterResume.activity.blockingDetail,
    domRows: afterResumeDom,
    rootTaskId: taskId,
    reviewCount: taskDetailAfter.reviewsAndChanges.length,
    reviews: taskDetailAfter.reviewsAndChanges.map((r) => ({
      kind: r.kind,
      subVersion: r.subVersion,
      actorEmployeeId: r.actor.employeeId,
    })),
    originalMessageId: goal.messageId,
    deliveryMessageId: receipt.deliveryMessageId,
    receiptId: receipt.receiptId,
    terminalRevision: receipt.terminalRevision,
    chiefDom,
    drawerDom,
    ledgers,
    screenshots: {
      afterResume: shotAfterResume,
      chiefDelivery: shotChiefDelivery,
      taskDrawer: shotTaskDrawer,
    },
  };

  await writeFile(join(OUT_DIR, 'recovery-window-evidence.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  model.stop();
  if (desktop) {
    try {
      await desktop.stop();
    } catch {
      // ignore cleanup error
    }
  }
  await new Promise((resolveClose) => proxyServer.close(resolveClose));
  await new Promise((resolveClose) => model.server.close(resolveClose));
  await rm(dir, { recursive: true, force: true });
}
