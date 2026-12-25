// Run with Electron after the atelier build. Uses the real main, preload and renderer.
import { app } from 'electron';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, cpus } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const dir = mkdtempSync(join(tmpdir(), 'atelier-bench-'));
app.setPath('userData', dir);
app.setPath('sessionData', dir);
app.on('quit', () => rmSync(dir, { recursive: true, force: true }));
for (const key of ['ELECTRON_RENDERER_URL', 'AOTUI_HUMAN_API_DESCRIPTOR', 'AOTUI_HUMAN_API_URL']) delete process.env[key];
process.env.AOTUI_FIXTURE_MODE = '1';
process.env.AOTUI_PREVIEW_HASH = 'tab=organization&modal=cat-preview';
const windowReady = new Promise(resolve => app.once('browser-window-created', (_, win) =>
  win.webContents.once('did-finish-load', () => resolve(win))));
const timeout = setTimeout(() => app.exit(2), 120_000);
async function check() {
  const build = process.env.CAT_BUILD_DIR || join(import.meta.dirname, '../.tmp/atelier');
  await import(pathToFileURL(join(build, 'main/index.js')).href);
  const win = await windowReady;
  // Keep test selection fixed while measuring. Do not intercept desktop clicks.
  win.setIgnoreMouseEvents(true);
  const run = code => win.webContents.executeJavaScript(code);
  const metrics = () => run('window.__ATELIER_PREVIEW_METRICS__()');
  const click = async name => {
    await run(`[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === ${JSON.stringify(name)}).click()`);
    await wait(180);
  };
  const processes = () => app.getAppMetrics().filter(m => ['Tab', 'GPU'].includes(m.type));
  await wait(1500);
  console.log('Environment', process.versions.electron, cpus()[0].model,
    await run('[innerWidth, innerHeight, devicePixelRatio]'));
  assert.equal(await run('matchMedia("(prefers-reduced-motion: reduce)").matches'), false,
    'Animation benchmark requires reduced motion off');
  assert.equal(await run('document.querySelectorAll("#root [data-cat-renderer^=atelier-]").length'), 0);
  assert.equal(await run('document.querySelectorAll("[role=dialog] [data-cat-renderer=wardrobe]").length'), 6);
  assert.equal(await run('document.querySelectorAll("[role=dialog] [data-cat-renderer^=atelier-]").length'), 6);
  await click('多人同屏');
  await click('全身 88 px');
  for (const [name, count] of [['全身 88 px', 4], ['全身 88 px', 12], ['全身 88 px', 24],
    ['全身 88 px', 36], ['混合', 36], ['头像 32 px', 36]]) {
    await click(name);
    await click(count + ' 人');
    await wait(1300);
    const fullyVisible = await run(`[...document.querySelectorAll('#atelier-stress-scroll canvas')].filter(c=>{
      const r=c.getBoundingClientRect(),box=c.closest('[role=dialog]').getBoundingClientRect();
      return r.top>=box.top && r.bottom<=box.bottom && r.left>=box.left && r.right<=box.right;
    }).length`);
    assert.equal(fullyVisible, count);
    processes();
    const result = await run(`new Promise(resolve => {
      const read = window.__ATELIER_PREVIEW_METRICS__;
      const start = performance.now(), before = read();
      const gaps = [];
      let prev = start;
      function sample() {
        const now = performance.now();
        gaps.push(now-prev);
        prev=now;
        if (now-start < 6000) return requestAnimationFrame(sample);
        const after=read();
        const sum=(metrics,key)=>metrics.sources.reduce((acc,v)=>acc+v[key],0);
        const delta=key=>sum(after,key)-sum(before,key);
        const seconds=(now-start)/1000;
        resolve({active:after.playingDecoders, animated:after.visibleAnimatedSubscribers,
          static:after.staticSubscribers, hidden:after.hiddenAnimatedSubscribers, fallback:after.fallbackCount,
          rafHz:gaps.length/seconds, p95ms:gaps.sort((a,b)=>a-b)[Math.floor(gaps.length*.95)],
          presentedHz:delta('presented')/seconds/after.playingDecoders,
          dropped:delta('dropped'), total:delta('total')});
      }
      requestAnimationFrame(sample);
    })`);
    const usage = Object.fromEntries(processes().map(m => [m.type, {
      cpu:m.cpu.percentCPUUsage, workingSetMiB:m.memory.workingSetSize/1024,
    }]));
    console.log(JSON.stringify({name,count,...result,...usage}, (_,v) => typeof v === 'number' ? +v.toFixed(2) : v));
    assert.equal(result.fallback + result.hidden, 0);
    assert.equal(result.animated + result.static, count);
    assert.equal(result.active, name === '头像 32 px' ? 2 : 4);
  }
  await click('全身 88 px');
  await run("document.querySelector('#atelier-stress-scroll').parentElement.querySelector('input').click()");
  await wait(500);
  const list = await metrics();
  console.log('Scrolled list', list.visibleAnimatedSubscribers, list.hiddenAnimatedSubscribers);
  assert.ok(list.hiddenAnimatedSubscribers > 0);
  // Inject failures after the decoder measurements to keep fallback counts independent.
  await click('原尺寸对照');
  const toggleFailure = () => run(`[...document.querySelectorAll('[role=dialog] label')].find(label =>
    label.textContent.trim() === '模拟加载失败').querySelector('input').click()`);
  await toggleFailure();
  const fallback = '[role=dialog] [data-atelier-fallback=wardrobe] [data-cat-renderer=wardrobe][data-cat-state=working]';
  for (let i = 0; i < 100; i++) {
    if (await run(`document.querySelectorAll('${fallback} canvas[data-painted]').length === 6`)) break;
    await wait(50);
  }
  assert.equal(await run(`document.querySelectorAll('${fallback} canvas[data-painted]').length`), 6);
  assert.equal(await run('document.querySelectorAll("[role=dialog] [data-cat-renderer^=atelier-]").length'), 0);
  await toggleFailure();
  await click('多人同屏');
  await wait(900);
  assert.ok((await metrics()).drawsPerSecond > 0);
  console.log('PASS: 6 comparison avatars fall back to the wardrobe and playback resumes');
  win.hide();
  await wait(1600);
  const hidden = await metrics();
  console.log('Hidden', hidden.documentHidden, hidden.playingDecoders, hidden.drawsPerSecond);
  assert.ok(hidden.documentHidden && !hidden.playingDecoders && !hidden.drawsPerSecond);
  win.show();
  await wait(900);
  assert.ok((await metrics()).drawsPerSecond > 0);
  console.log('PASS');
  clearTimeout(timeout);
  app.exit(0);
}

check().catch(error => {
  console.error(error);
  app.exit(1);
});
