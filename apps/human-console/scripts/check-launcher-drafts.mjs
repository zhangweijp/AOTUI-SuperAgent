// Run after electron-vite build with pnpm exec electron scripts/check-launcher-drafts.mjs.
import { app } from 'electron';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'launcher-drafts-'));
app.setPath('userData', dir);
app.setPath('sessionData', dir);
writeFileSync(join(dir, 'preferences.json'), JSON.stringify({ localePreference: 'zh-CN' }));
app.on('quit', () => rmSync(dir, { recursive: true, force: true }));
for (const key of ['ELECTRON_RENDERER_URL', 'AOTUI_HUMAN_API_DESCRIPTOR', 'AOTUI_HUMAN_API_URL']) delete process.env[key];
process.env.AOTUI_FIXTURE_MODE = '1';
process.env.AOTUI_PREVIEW_HASH = 'empty=1';
const ready = new Promise(resolve => app.once('browser-window-created', (_, win) =>
  win.webContents.once('did-finish-load', () => resolve(win))));
const timeout = setTimeout(() => app.exit(2), 90_000);

async function verify() {
  const build = process.env.CAT_BUILD_DIR || join(import.meta.dirname, '../out');
  await import(pathToFileURL(join(build, 'main/index.js')).href);
  const win = await ready;
  win.setIgnoreMouseEvents(true);
  const web = win.webContents;
  web.setBackgroundThrottling(false);
  const run = code => web.executeJavaScript(code);
  const until = async (probe, label) => {
    for (let i = 0; i < 160; i++) {
      if (await run(probe)) return;
      await wait(50);
    }
    throw new Error('Timeout: ' + label);
  };
  const click = (name, scope = '') => until(`(() => {
    const b = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find(el =>
      !el.disabled && el.checkVisibility() && (el.textContent.trim() === ${JSON.stringify(name)}
      || el.getAttribute('aria-label') === ${JSON.stringify(name)}));
    if (!b) return false;
    b.click();
    return true;
  })()`, name);
  const input = async (id, value) => {
    await until(`!!document.getElementById('${id}')`, id);
    await run(`(() => {
      const el = document.getElementById('${id}');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  };
  const step = n => until(`!!document.querySelector('.launcher-wizard-wrap[data-step="${n}"]')`, 'wizard step ' + n);
  const selected = name => until(`document.querySelector('.sidebar-primary [aria-current=page]')?.getAttribute('aria-label') === '${name}'`, name);
  const shortcut = async (keyCode, expected) => {
    await run(`window.lastShortcut = null;
      window.addEventListener('keydown', event => { window.lastShortcut = event; }, { capture: true, once: true })`);
    const modifiers = [process.platform === 'darwin' ? 'meta' : 'control'];
    web.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    web.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await until(`window.lastShortcut?.isTrusted && window.lastShortcut.key === '${keyCode}'`, 'keyboard input');
    assert.equal(await run('window.lastShortcut.defaultPrevented'), !!expected, 'workspace shortcut ' + keyCode);
    if (expected) await selected(expected);
  };
  const pending = "localStorage.getItem('human-console:v1:pending-provisioning')";
  const oldChoices = "localStorage.getItem('human-console:v1:first-models')";
  const workspace = async () => {
    await selected('对话');
    assert.equal(await run(pending), null);
    await shortcut('3', '任务');
    await shortcut('6', '设置');
    await shortcut('1', '对话');
  };
  const finish = async () => {
    await step(3);
    assert.equal(await run(pending), null);
    await shortcut('3');
    await click('暂时跳过，进入工作台');
    await workspace();
  };

  await step(1);
  await shortcut('3');
  await input('launcher-agent-name', '首次创建');
  await click('下一步：配置模型');
  await step(2);
  await click('设置', '.launcher-topbar');
  await until("document.querySelector('#model-page-title')?.textContent === '模型库'", 'model library');
  assert.equal(await run("!!document.querySelector('#default-model, #welcome-heading')"), false);
  await click('返回创建向导');
  await input('lw-apikey', 'synthetic-fixture-only');
  await input('lw-exec-model', 'fixture-execution');
  await input('lw-plan-model', 'fixture-planning');
  await click('创建并继续');
  await finish();
  assert.equal(await run("JSON.stringify(localStorage).includes('synthetic-fixture-only')"), false);
  console.log('PASS: empty launch, model library return, dual models and workspace keys');

  // Reload with real persisted inputs. The nonempty fixture always provides this profile.
  const profile = 'prof_openrouter_free';
  const legacy = JSON.stringify({ selected: profile, planning: '', execution: '', split: false });
  await run(`localStorage.setItem('human-console:v1:first-models', ${JSON.stringify(legacy)})`);
  for (const scenario of ['initial', 'discard', 'resume']) {
    const draft = {
      operationKey: 'fixture/' + scenario, name: '草稿-' + scenario, overview: 'Fixture',
      modelProfileId: profile, employeeNames: { chief: 'A', router: 'B', executor: 'C' },
      ...(scenario === 'initial' && { initialSetup: true }),
      ...(scenario === 'discard' && { roleModelProfileIds: { chief: 'planning', router: 'planning', executor: 'execution' } }),
    };
    await run(`localStorage.setItem('human-console:v1:pending-provisioning', ${JSON.stringify(JSON.stringify(draft))})`);
    await web.loadFile(join(build, 'renderer/index.html'));
    await step(2);
    await until(`document.body.innerText.includes('${draft.name}')`, 'restored draft');
    assert.deepEqual(JSON.parse(await run(pending)), draft);
    await shortcut('3');
    await click('核查进度');
    await until("document.querySelector('.launcher-error-banner')?.textContent.includes('没有查到创建记录')", 'missing receipt');
    assert.deepEqual(JSON.parse(await run(pending)), draft);
    if (scenario === 'discard') {
      await click('放弃草稿');
      await until("!!document.querySelector('#lw-reuse-exec')", 'saved models');
      await click('返回全部 SuperAgent', '.launcher-topbar');
      await click('进入工作台');
      await workspace();
    } else {
      await click('继续创建');
      await finish();
    }
    assert.equal(await run(oldChoices), legacy);
    console.log('PASS: draft', scenario, 'and workspace keys');
  }

  await click('返回全部 SuperAgent', '.sidebar-footer');
  await click('新建 SuperAgent', '.partner-panel');
  await input('launcher-agent-name', '新增伙伴');
  await click('下一步：配置模型');
  await step(2);
  assert.equal(await run("document.querySelector('#lw-reuse-exec').value"), profile);
  assert.equal(await run("document.querySelector('#lw-reuse-plan').value"), '');
  await click('创建并继续');
  await finish();
  console.log('PASS: added companion, single saved model and workspace keys');
}

verify().then(() => { clearTimeout(timeout); app.exit(0); }, error => { console.error(error); app.exit(1); });
