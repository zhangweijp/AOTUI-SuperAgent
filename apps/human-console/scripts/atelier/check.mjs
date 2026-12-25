// Run with Electron after a production build. No real workspace, API or user profile.
import { app } from 'electron';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'wardrobe-check-'));
const noWebGL = process.argv.includes('--without-webgl');
const testFallbacks = noWebGL || process.argv.includes('--fallbacks');
app.setPath('userData', dir);
app.setPath('sessionData', dir);
app.on('quit', () => rmSync(dir, { recursive: true, force: true }));
for (const key of ['ELECTRON_RENDERER_URL', 'AOTUI_HUMAN_API_DESCRIPTOR', 'AOTUI_HUMAN_API_URL']) delete process.env[key];
process.env.AOTUI_FIXTURE_MODE = '1';
process.env.AOTUI_PREVIEW_HASH = testFallbacks ? 'view=hub' : 'tab=organization';
const ready = new Promise(resolve => app.once('browser-window-created', (_, win) =>
  win.webContents.once('did-finish-load', () => resolve(win))));
const timeout = setTimeout(() => app.exit(2), 150000);

async function verify() {
  const build = process.env.CAT_BUILD_DIR || join(import.meta.dirname, '../../out');
  await import(pathToFileURL(join(build, 'main/index.js')).href);
  const win = await ready;
  win.setIgnoreMouseEvents(true);
  // macOS can occlude the fixture while snapshots are being taken.
  win.webContents.setBackgroundThrottling(false);
  const run = code => win.webContents.executeJavaScript(code);
  const snapshot = async name => {
    if (!process.env.CAT_SHOTS) return;
    await wait(300);
    writeFileSync(join(process.env.CAT_SHOTS, name + '.png'), (await win.webContents.capturePage()).resize({ width: 1350 }).toPNG());
  };
  const until = async (code, label) => {
    for (let i = 0; i < 260; i++) {
      const outcome = await run(code);
      if (outcome) return outcome;
      await wait(50);
    }
    throw new Error('Timeout: ' + label + '\n' + await run('document.body.innerText.slice(-350)'));
  };
  const click = async (name, parent = '') => {
    const query = JSON.stringify(parent + ' button');
    await until(`(() => {const b = [...document.querySelectorAll(${query})].find(x =>
      x.checkVisibility() && (x.textContent.trim() === ${JSON.stringify(name)} || x.getAttribute('aria-label') === ${JSON.stringify(name)}));
      if(!b) return false; b.click();return true;})()`, name);
    await wait(40);
  };
  const painted = (selector, id, clip) => until(`(() => {
    const c = document.querySelector('${selector} canvas');
    return c && c.dataset.painted === '${id}' && (!'${clip}' || c.dataset.clip === '${clip}')
      && c.getContext('2d').getImageData(0,0,c.width,c.height).data.some((v,i)=>i%4===3 && v>128)
  })()`, [selector, id, clip].join(' '));
  if (testFallbacks) {
    const actor = '.scene-actor [data-cat-mode=sprite]';
    const editor = '.roster-editor';
    const avatar = '.scene-caption [data-cat-mode=icon]';
    const stored = "localStorage.getItem('human-console:v1:cat-avatars')";
    const original = await run(stored);
    const block = pattern => win.webContents.session.webRequest.onBeforeRequest((details, next) => {
      next({ cancel: details.url.startsWith('file:') && pattern.test(details.url) });
    });
    const look = async (selector, kind) => {
      await until(`(() => {
        const frame = document.querySelector('${selector}[data-cat-source=look] [data-garment-look=${kind}]');
        if (!frame || (frame.tagName === 'IMG' && frame.naturalWidth !== 168)) return false;
        const box = frame.getBoundingClientRect(), outer = frame.parentElement.getBoundingClientRect();
        return box.width > 0 && Math.abs(box.width - outer.width) < 1 && Math.abs(box.height - outer.height) < 1;
      })()`, selector + ' ' + kind);
    };
    if (noWebGL) {
      // Electron can still provide software WebGL with hardware acceleration disabled.
      // Simulate a missing context before the shared compositor is first constructed.
      const devtools = win.webContents.debugger;
      devtools.attach();
      await devtools.sendCommand('Page.enable');
      await devtools.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: `
        const getContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
          return kind === 'webgl2' ? null : getContext.call(this, kind, ...args);
        };
      ` });
      const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
      win.webContents.reloadIgnoringCache();
      await loaded;
      assert.equal(await run("document.createElement('canvas').getContext('webgl2') === null"), true);
      devtools.detach();
    }
    await click('换装', '.companion-scene');
    await click('♂', editor);
    await click('招财三花', editor);
    await click('套装', editor);
    if (!noWebGL && !await run("matchMedia('(prefers-reduced-motion: reduce)').matches")) {
      await click('明 · 青云', editor);
      await painted(actor + '[data-cat-source=hd-motion]', 'ming', 'idle_breathe');
      let failedURL;
      win.webContents.session.webRequest.onBeforeRequest(({ url }, next) => {
        if (url.startsWith('file:') && /\/idle_breathe-.*\.mp4$/.test(url)) failedURL ??= url;
        next({ cancel: url === failedURL });
      });
      await click('唐 · 紫阙', editor);
      await painted(actor + '[data-cat-source=motion]', 'tang', 'idle_breathe');
      console.log('PASS: HD failure → compact motion');
      await click('明 · 青云', editor);
    }
    if (!noWebGL) block(/\.mp4$/);
    await click('唐 · 紫阙', editor);
    const tang = actor + '[data-outfit=tang][data-breed=calico_lucky]';
    if (!noWebGL) {
      await painted(tang + '[data-cat-source=stage]', 'tang', 'idle_breathe');
      const frame = () => run("document.querySelector('.scene-actor canvas').toDataURL()");
      await click('颜色', editor);
      await click('翡翠绿', editor);
      const green = await frame();
      await click('紫罗兰', editor);
      const violet = await frame();
      assert.ok(green !== violet, 'the fallback frame must retain iris selection');
      await click('品种', editor);
      await click('纯白异瞳', editor);
      assert.ok(await frame() !== violet, 'the fallback frame must retain breed selection');
      await snapshot('fallback-still');
      await click('套装', editor);
      block(/\.(mp4|webp)$|\/portrait-[^/]+\.png$/);
      await click('汉 · 玄章', editor);
    }
    await look(noWebGL ? tang : actor + '[data-outfit=han]', 'image');
    await look(avatar, 'image');
    assert.equal(await run("getComputedStyle(document.querySelector('.scene-caption img')).outlineStyle"), 'solid');
    await snapshot(noWebGL ? 'no-webgl' : 'fallback-look');
    if (noWebGL) {
      assert.equal(await run(stored), original);
      console.log('PASS: unavailable WebGL2 → outfit image, dimensions, status ring and unchanged storage');
      return;
    }
    block(/\.(mp4|webp|png)$/);
    // Switch to a garment outside the cached set of thumbnails.
    await click('品种', editor);
    await click('♀', editor);
    await click('套装', editor);
    await click('丝路流霞', editor);
    await look(actor + '[data-outfit=uz-bukhara]', 'icon');
    await look(avatar, 'icon');
    await until("document.querySelectorAll('.cat-wardrobe-outfit-card svg[data-garment-look=icon]').length === 10", 'thumbnail icons');
    await snapshot('fallback-icon');
    await click('返回', editor);
    assert.equal(await run(stored), original);
    console.log('PASS: video failure, recolored still and missing packed images',
      '→ outfit image → built-in icon, dimensions, status ring, choice and cancel');
    return;
  }
  const stage = '.agent-profile-stage [data-cat-mode=sprite]';
  await click('换装');
  const editor = '.agent-wardrobe-layout';
  const sexChoice = () => run("document.querySelector('.agent-wardrobe-layout .cat-wardrobe-gender-btn[aria-pressed=true]').getAttribute('aria-label')");
  assert.equal(await sexChoice(), '不限');
  for (const sex of ['♀', '♂', '不限']) {
    await click(sex, editor);
    for (let i = 0; i < 3; ++i) {
      await click('随机摇猫', editor);
      assert.equal(await sexChoice(), sex);
      if (sex !== '不限') assert.equal(await run("document.querySelector('.agent-wardrobe-layout .cat-wardrobe-hint').textContent"), '随机时保留性别');
    }
  }
  await click('♂', editor);
  await click('套装', '.agent-wardrobe-layout');
  assert.equal(await run("document.querySelectorAll('.agent-wardrobe-layout .cat-wardrobe-gender-btn').length"), 0);
  await click('唐 · 紫阙', '.agent-wardrobe-layout');
  await painted(stage, 'tang', 'idle_breathe');
  await snapshot('team-suits');
  if (!await run("matchMedia('(prefers-reduced-motion: reduce)').matches")) {
    await painted(stage, 'tang', 'idle_stretch');
    await painted(stage, 'tang', 'idle_coffee');
  }
  await click('品种', '.agent-wardrobe-layout');
  await click('招财三花', '.agent-wardrobe-layout');
  await snapshot('team-breeds');
  await click('颜色', '.agent-wardrobe-layout');
  await click('紫罗兰', '.agent-wardrobe-layout');
  await painted('.cat-wardrobe-portrait', 'tang', '');
  const backgrounds = new Set();
  for (let i = 0; i < 10; i++) {
    await run(`document.querySelectorAll('.agent-wardrobe-layout .cat-wardrobe-backgrounds button')[${i}].click()`);
    await wait(55);
    backgrounds.add(await run("getComputedStyle(document.querySelector('.cat-wardrobe-portrait canvas')).backgroundColor"));
  }
  assert.equal(backgrounds.size, 10);
  await click('薄荷露', editor);
  await snapshot('team-eyes');
  const portrait = () => run("document.querySelector('.cat-wardrobe-portrait canvas').toDataURL()");
  const eyes = new Set();
  for (let i = 0; i < 10; i++) {
    await run(`document.querySelectorAll('.agent-wardrobe-layout .cat-wardrobe-chip')[${i}].click()`);
    await wait(60);
    eyes.add(await portrait());
  }
  assert.equal(eyes.size, 10);
  await click('紫罗兰', '.agent-wardrobe-layout');
  await click('品种', '.agent-wardrobe-layout');
  await until(`[...document.querySelectorAll('.cat-wardrobe-breed canvas')].filter(c=>c.dataset.painted).length===16`, '16 breeds');
  assert.equal(await run("new Set([...document.querySelectorAll('.cat-wardrobe-breed canvas')].map(c=>c.toDataURL())).size"),16);
  await click('保存', '.agent-wardrobe-layout');
  const stored = "JSON.parse(localStorage.getItem('human-console:v1:cat-avatars'))";
  const saved = await run(stored);
  const chosen = Object.values(saved)[0];
  assert.equal(chosen.wardrobeId, 'tang');
  assert.equal(chosen.bodyTypeLocked, true);
  assert.equal(chosen.badgeBg, 'mint_dew');
  assert.equal(chosen.eyeId, 'violet');
  assert.equal(chosen.breedId, 'calico_lucky');
  await run("location.hash='tab=organization&modal=wardrobe'");
  const modal = 'dialog[open]';
  const body = modal + ' [data-cat-mode=sprite]';
  await painted(body, 'tang', 'idle_breathe');
  const checked = new Set();
  for (const sex of ['♂', '♀']) {
    await click('品种', modal);
    await click(sex, modal);
    await click('套装', modal);
    const cards = modal + ' .cat-wardrobe-outfit-card';
    assert.equal(await run(`document.querySelectorAll('${cards}').length`), 10);
    await until(`[...document.querySelectorAll('${cards} img')].filter(i=>i.naturalWidth>0).length===10`, 'outfit thumbnails');
    for (let i=0; i<10; i++) {
      await run(`document.querySelectorAll('${cards}')[${i}].click()`);
      await wait(60);
      const id = await run(`document.querySelector('${body}').dataset.outfit`);
      checked.add(id);
      await painted(body, id, 'idle_breathe');
      if (i===9) await snapshot('modal-' + sex);
    }
  }
  assert.equal(checked.size, 20);
  assert.equal(await run("document.querySelectorAll('[data-atelier-fallback], [data-cat-fallback], [data-garment-look=icon]').length"), 0);
  await click('取消', modal);
  assert.deepEqual(await run(stored), saved);
  await run("location.hash='tab=organization'");
  await wait(300);
  const loaded = new Promise(resolve => win.webContents.once('did-finish-load',resolve));
  win.webContents.reload();
  await loaded;
  await wait(800);
  assert.deepEqual(await run(stored), saved);
  await until(`!document.hidden`, 'window visible');
  await until(`document.querySelector('[data-outfit=tang][data-breed=calico_lucky][data-eyes=violet] canvas[data-painted=tang]') !== null`, 'saved after reload');
  await snapshot('after-reload');
  console.log('PASS: sex lock, reroll, 10 backgrounds, team save, 16 breeds, 10 iris palettes, 20 idle garments, cancel and reload');
}

verify().then(() => {clearTimeout(timeout);app.exit(0);}, e => {console.error(e);app.exit(1);});
