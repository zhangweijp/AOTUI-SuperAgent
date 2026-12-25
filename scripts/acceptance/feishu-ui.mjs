import {until} from '../../super-agent-host/test/fixtures/real-host.mjs';
import {channelsSession,credentials} from '../../super-agent-host/test/fixtures/channels-session.mjs';
import {session,appId,secret} from '../../super-agent-host/test/fixtures/feishu-session.mjs';
import {mkdir} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_ENTRY?pathToFileURL(process.env.PLAYWRIGHT_ENTRY).href:'playwright');
const multi=process.argv.includes('--all');
const app=process.env.AOTUI_DESKTOP_TEST_APP;
const h=multi?await channelsSession():await session({app});
const renderer=app?resolve(app,'Contents/Resources/app/out/renderer'):resolve('apps/human-console/out/renderer');
const out=resolve('output/playwright',multi?'channels':'feishu');
let browser;
try {
  await mkdir(out,{recursive:true});

  browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking']});
  const page=await browser.newPage({viewport:{width:1320,height:910},colorScheme:'light'});
  page.setDefaultTimeout(8000);
  page.on('pageerror',e=>console.error(e.message));

  page.on('response',r=>{if(r.status()>=400)console.error(r.url().split('?')[0],r.status())});
  await page.route('**/*',async route=>{
    const url=route.request().url();
    if(url.startsWith(h.apiUrl+'/')) {
      const headers={...route.request().headers(),origin:'null','x-aotui-local-token':h.token};
      if(route.request().method()==='POST') return route.fulfill({response:await route.fetch({headers})});
      return route.continue({headers});
    }
    const path=new URL(url).pathname;
    if(url.startsWith(new URL(h.apiUrl).origin+'/') && /^\/(index.html|assets\/[\w.@-]+)$/.test(path))
      return route.fulfill({path:resolve(renderer,'.'+path)});
    return route.abort();
  });
  await page.addInitScript(apiUrl=>{
    window.humanConsoleBridge={getRuntimeConfig:async()=>({apiUrl,platform:'darwin',fixtureMode:false,
      glassCapability:'web-refraction-only',resolvedTheme:'light',reducedTransparency:false}),
      setThemePreference:async theme=>theme==='dark'?'dark':'light',onSystemAppearanceChange:()=>()=>{}};
  },h.apiUrl);
  const click=label=>page.getByRole('button',{name:label,exact:true}).click();
  const nav=label=>page.locator('nav button[aria-label="'+label+'"]').click();
  const shot=async name=>{await page.waitForTimeout(350);await page.screenshot({path:out+'/'+name+'.png'})};
  try {
    await page.goto(new URL(h.apiUrl).origin+'/index.html');
    await nav('设置');
    await click('消息渠道');
    await page.locator('.channel-settings [role=status]').filter({hasText:'已关闭'}).waitFor();
    await page.getByLabel('App ID',{exact:true}).fill(appId);
    await page.getByLabel('App Secret',{exact:true}).fill(secret);
    await click('保存并连接');
    await click('生成配对码');
    const code=await page.locator('.channel-settings strong').innerText();
    await h.incoming('pair',code);
    await click('确认是我本人');
    await page.getByText('已绑定个人账号').waitFor();
    assert.equal(await page.getByLabel('App Secret',{exact:true}).inputValue(),'');
    assert.ok((await h.status()).bound);
    if(multi) {
      for(const [platform,label] of [['telegram','Telegram'],['slack','Slack']]) {
        await click(label);
        for(const [field,value] of Object.entries(credentials[platform])){
          const input=page.getByLabel(field==='appToken'?'App Token':'Bot Token',{exact:true});
          assert.equal(await input.getAttribute('type'),'password');
          await input.fill(value);
        }
        await click('保存并连接');
        await click('生成配对码');
        await h.inject(platform,await page.locator('.channel-settings strong').innerText());
        await click('确认是我本人');
        await page.getByText('已绑定个人账号').waitFor();
        assert.equal(await page.getByLabel('Bot Token',{exact:true}).inputValue(),'');
        assert.ok((await h.state(platform)).bound);
      }
    }
    await shot('settings-light');
    await click('外观');await click('深色');await click('消息渠道');
    await page.getByText('已绑定个人账号').waitFor();
    if(multi)await click('Telegram');
    await shot('settings-dark');
    await click('外观');await click('浅色');
    await h.incoming('first','请记录松林项目今天启动，下周一我们再核对进度。');
    const {chief}=h.model;
    await chief.demand('Owner');
    await chief.open('Home','Owner');
    await chief.step('Conversation','send_message',()=>({operation_key:'first',content:'已记录松林项目今天启动。下周一核对进度时，我们可以一起查看各项交付的完成情况。',request_attention:false}),{name:'Owner'});
    if(multi) {
      for(const [platform,text,content] of [
        ['slack','把本周的交付节点也列出来。','本周先确认负责人和范围，周五整理第一版进度清单。'],
        ['telegram','周五的清单加一栏风险。','好的，清单会包含交付项、负责人、进度和风险。']
      ]) {
        await h.inject(platform,text);
        await until(h.chat,p=>p.items.some(m=>m.content===text&&m.dispatchState==='host_accepted'),'follow-up');
        await chief.step('Home','search',()=>({query:'Owner',entity_types:['dm']}));
        if(!(await chief.take()).hasView('Conversation','Owner')) await chief.open('Home','Owner');
        if(platform==='telegram') h.command({type:'fault',method:'sendMessage',kind:'unknown'});
        await chief.step('Conversation','send_message',()=>({operation_key:platform,content,request_attention:false}),{name:'Owner'});
      }
    }
    await chief.finish();
    await until(()=>h.api(h.base+'governance/host'),state=>!state.capacity.activeRuns,'idle');
    await nav('对话');
    await page.getByText('回复至飞书',{exact:true}).first().waitFor();
    if(multi) {
      await page.getByText(/送达待核实/).first().waitFor();
      await nav('设置');await click('消息渠道');await click('Telegram');
      await page.getByText(/无法确认上一段/).waitFor();
      await shot('uncertain');
      await click('未收到，重发这一段');
      await until(()=>h.sent,x=>x.some(m=>m.platform==='telegram'),'manual retransmission');
      await nav('对话');
      for(const label of ['来自 Slack','回复至 Slack','来自 Telegram','回复至 Telegram'])
        await page.getByText(label,{exact:true}).first().waitFor();
    }
    await shot('chat');
    await nav('任务');
    await page.getByRole('button',{name:/打开 .*悬浮对话窗/}).click();
    await page.getByText('来自飞书',{exact:true}).first().waitFor();
    await page.getByText('回复至飞书',{exact:true}).first().waitFor();
    await shot('floating');
    await nav('设置');
    await h.control('pause');
    const calls=h.model.trace.length;
    for(let i=1;i<=101;i++) await h.chat({content:'项目记录 '+i});
    await h.incoming('latest','请整理本周的交付清单。');
    await nav('对话');
    await page.getByText('来自飞书',{exact:true}).first().waitFor();
    await click('加载更早消息');
    await page.getByText('请记录松林项目今天启动，下周一我们再核对进度。',{exact:true}).first().waitFor();
    assert.ok(await page.locator('[data-message-id]').count()>=(multi?108:104));
    await nav('设置');await click('消息渠道');await click('解除绑定或换绑');await click('确认解绑');
    await page.getByText('绑定个人账号',{exact:true}).waitFor();
    await click('关闭连接');await click('确认关闭');await page.locator('.channel-settings [role=status]').filter({hasText:'已关闭'}).waitFor();
    assert.equal((await h.status()).enabled,false);
    if(multi) {
      for (const platform of ['slack','telegram']) assert.ok((await h.state(platform)).bound);
      await click('Telegram');
      await click('重新连接');
      await h.online('telegram');
      await click('关闭连接');await click('确认关闭');
      await page.locator('.channel-settings [role=status]').filter({hasText:'已关闭'}).waitFor();
      assert.ok((await h.state('slack')).bound);
    }
    assert.equal(h.model.trace.length,calls);
    console.log(multi?'Three channels and 108 messages':'Feishu and 104 messages','settings, two themes, pairing, floating, unbind and disable passed');
  } catch(error) {
    console.error((await page.locator('body').innerText()).replaceAll(secret,'***').replace(/(?:FS|SL|TG)-[0-9A-F]+/g,'***').slice(0,550));
    throw error;
  }
} finally {await browser?.close();await h.close();}
