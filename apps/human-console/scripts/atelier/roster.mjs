// Run with Electron after a production build. No real workspace, API or user profile.
import { app } from 'electron';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

// For iris alignment, hold the same frame via the app's reduced-motion path.
const measureFraming = process.argv.includes('--measure');
if (measureFraming) app.commandLine.appendSwitch('force-prefers-reduced-motion');
const dir = mkdtempSync(join(tmpdir(), 'wardrobe-check-'));
app.setPath('userData', dir);
app.setPath('sessionData', dir);
app.on('quit', () => rmSync(dir, { recursive: true, force: true }));
for (const key of ['ELECTRON_RENDERER_URL', 'AOTUI_HUMAN_API_DESCRIPTOR', 'AOTUI_HUMAN_API_URL']) delete process.env[key];
process.env.AOTUI_FIXTURE_MODE = '1';
process.env.AOTUI_PREVIEW_HASH = 'view=hub';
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
  const readyStage = () => until(`(() => {
    const c=document.querySelector('.scene-space canvas');
    return c && c.width===1024 && c.dataset.painted===c.parentElement.dataset.outfit &&
      c.parentElement.dataset.catState==='idle' && c.dataset.clip?.startsWith('idle_');
  })()`, 'HD frame');
  async function checkTools(parent) {
    const tools = await run(`Array.from(document.querySelectorAll('${parent} .settings-tools button'), b => {
      const {x,y,width,height}=b.getBoundingClientRect();
      return {x,y,width,height,label:b.getAttribute('aria-label'),text:b.textContent,bg:getComputedStyle(b).backgroundColor};
    })`);
    assert.deepEqual(tools.map(item=>item.label),['设置','选择语言','外观模式']);
    assert.equal(tools[0].text,'');
    assert.equal(tools[0].bg,'rgba(0, 0, 0, 0)');
    for (let i=1; i<tools.length; i++) {
      assert.equal(tools[i].y,tools[0].y);
      const gap=tools[i].x-tools[i-1].x-tools[i-1].width;
      assert.ok(gap>=0 && gap<=6);
    }
  }
  async function checkInlineScene() {
    await readyStage();
    assert.equal(await run(`(() => {
      const scene = document.querySelector('.companion-scene');
      const canvas = scene.querySelector('.scene-actor canvas');
      canvas.click();
      scene.querySelector('.scene-space').click();
      return !canvas.closest('button') && !scene.querySelector('dialog, .scene-expand')
        && !document.fullscreenElement;
    })()`), true);
    assert.equal(win.isFullScreen(), false);
  }
  const stage = '.companion-scene';
  await readyStage();
  assert.equal(await run("!!document.querySelector('.scene-poses,.partner-info,.launcher-topbar')"), false);
  const inset = await run("document.querySelector('.partner-panel').getBoundingClientRect().top");
  assert.equal(await run("document.querySelector('.companion-scene').getBoundingClientRect().top"), inset);
  await checkTools('.partner-panel');
  await checkInlineScene();
  await snapshot('home');
  await click('设置','.partner-panel');
  await click('返回启动台','.settings-layout');
  await readyStage();
  const count = await run("document.querySelectorAll('.partner-row').length");
  if(count>1) {
    await click('下一位伙伴',stage);
    assert.equal(await run("document.querySelector('.partner-row[aria-pressed=true]').id"),'partner-1');
    await click('上一位伙伴',stage);
  }
  await click('换装',stage);
  await checkInlineScene();
  assert.equal(await run("!!document.querySelector('.roster-editor .settings-tools')"),false);
  await snapshot('fitting');
  await click('♂','.roster-editor');
  await click('招财三花','.roster-editor');
  await click('套装','.roster-editor');
  await click('唐 · 紫阙','.roster-editor');
  await readyStage();
  await snapshot('outfits');
  await click('保存形象','.roster-editor');
  await readyStage();
  await snapshot('saved');
  if (measureFraming) {
    await click('换装',stage);
    const samples=[];
    for (const sex of ['♂','♀']) {
      await click('品种','.roster-editor');
      await click(sex,'.roster-editor');
      for(let i=0;i<10;i++) {
        await click('套装','.roster-editor');
        await run(`document.querySelectorAll('.roster-editor .cat-wardrobe-outfit-card')[${i}].click()`);
        await wait(65);
        await readyStage();
        await click('颜色','.roster-editor');
        await click('翡翠绿','.roster-editor');
        await run(`window.baseFrame=document.querySelector('.scene-space canvas').getContext('2d').getImageData(0,0,1024,1024).data;true`);
        await click('紫罗兰','.roster-editor');
        const measure=await run(`(() => {
          const c=document.querySelector('.scene-space canvas');
          const d=c.getContext('2d').getImageData(0,0,1024,1024).data;
          let first=1024,last=0,ys=0,n=0;
          for(let j=0;j<d.length;j+=4){
            if(d[j+3]<128) continue;
            const y=Math.floor(j/4096);first=Math.min(first,y);last=Math.max(last,y);
            if(Math.abs(d[j+1]-window.baseFrame[j+1])>20){ys+=y;n++}
          }
          const box=c.getBoundingClientRect();
          return {id:c.dataset.painted,top:first,sole:last,iris:ys/n,changed:n,height:box.height};
        })()`);
        assert.ok(measure.changed>40 && measure.top>5 && measure.sole<1022,JSON.stringify(measure));
        samples.push(measure);
        if(i===3 && sex==='♂')await snapshot('ming');
      }
    }
    console.log(JSON.stringify(samples));
    assert.equal(new Set(samples.map(s=>s.id)).size,20);
    for (const key of ['iris','sole','height']) {
      const values=samples.map(s=>s[key]);
      assert.ok(Math.max(...values)-Math.min(...values)<=3,key+' mismatch');
    }
    await click('返回','.roster-editor');
    await readyStage();
  }
  await click('新建 SuperAgent');
  await until("!!document.querySelector('#launcher-agent-name')",'wizard');
  await run(`const field=document.querySelector('#launcher-agent-name');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'流霞');field.dispatchEvent(new Event('input',{bubbles:true}));true`);
  await click('♀','.launcher-wizard-panel');
  await click('纯白异瞳','.launcher-wizard-panel');
  await click('套装','.launcher-wizard-panel');
  await click('丝路流霞','.launcher-wizard-panel');
  await click('颜色','.launcher-wizard-panel');
  await click('蓝金异瞳','.launcher-wizard-panel');
  await click('薄荷露','.launcher-wizard-panel');
  await readyStage();
  await snapshot('create');
  assert.equal(await run("!!document.querySelector('.launcher-wizard-panel .settings-tools')"), false);
  assert.equal(await run("document.querySelector('#launcher-agent-name').value"),'流霞');
  await click('品种','.launcher-wizard-panel');
  win.setSize(1040,680);
  await wait(400);
  await snapshot('narrow');
  await click('下一步：配置模型');
  await until("!!document.querySelector('.launcher-wizard-wrap[data-step=\"2\"]')",'step 2');
  await click('设置','.launcher-topbar');
  await click('返回创建向导','.settings-layout');
  await until("!!document.querySelector('.launcher-wizard-wrap[data-step=\"2\"]')",'wizard state preserved');
  await click('返回全部 SuperAgent','.launcher-topbar');
  await readyStage();
  for (const mode of ['light','dark','system','light','dark']) {
    await click('外观模式','.partner-panel');
    assert.equal(await run("document.querySelector('.partner-panel .appearance-button[data-mode]').dataset.mode"), mode);
  }
  await snapshot('dark');
  await click('进入工作台',stage);
  await until("!document.querySelector('.launcher-shell')",'workspace');
  await until("!!document.querySelector('.glass-sidebar')",'workspace sidebar');
  assert.equal(await run("document.querySelector('.glass-sidebar').getBoundingClientRect().top"), inset);
  const checkWorkspaceSettings = async () => {
    const labels = await run("[...document.querySelectorAll('.sidebar-primary button')].map(b=>b.getAttribute('aria-label'))");
    assert.deepEqual(labels.slice(-3), ['团队','设置','运行治理']);
    assert.equal(await run("!!document.querySelector('.sidebar-footer [aria-label=设置]')"),false);
  };
  await checkWorkspaceSettings();
  await click('外观模式','.sidebar-footer');
  await click('外观模式','.sidebar-footer');
  await until("!!document.querySelector('.conversation-rail canvas[data-painted]')",'workspace companion');
  await until("!document.querySelector('.appearance-toast')", 'theme notification dismissed');
  await snapshot('work-compact');
  await click('展开侧栏');
  await checkWorkspaceSettings();
  await click('设置','.sidebar-primary');
  await until("!!document.querySelector('.settings-layout.workspace-page .settings-menu [aria-pressed=true]')",'workspace settings');
  assert.equal(await run("document.querySelector('.sidebar-primary [aria-current=page]').getAttribute('aria-label')"),'设置');
  await snapshot('work-settings');
  await click('返回全部 SuperAgent','.sidebar-footer');
  await readyStage();
  console.log('PASS: launcher, HD idle, edit, inline preview, settings, creation and workspace alignment');
}
verify().then(() => {clearTimeout(timeout);app.exit(0);}, e => {console.error(e);app.exit(1);});
