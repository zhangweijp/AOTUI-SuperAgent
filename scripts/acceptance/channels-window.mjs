// Run on a packaged macOS build with no credentials. Network delivery and
// pairing are exercised separately against the mock transports in feishu-ui.
import {withWindow} from './desktop-ui.mjs';
import {mkdtemp,readFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_ENTRY?pathToFileURL(process.env.PLAYWRIGHT_ENTRY).href:'playwright');
const app=process.env.AOTUI_DESKTOP_TEST_APP;
assert.ok(app?.endsWith('.app'));
const out=join(process.cwd(),'output/playwright/channels');
await mkdir(out,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'sa-channels-'));
const ctx={app,profile,descriptor:profile+'/human-api.json',out,executable:'AOTUI Super Agent',replyTimeoutMs:20000};
let tenant;
try {
  for (const first of [true,false]) await withWindow(ctx,async (_win,api)=>{
    const port=(await readFile(profile+'/DevToolsActivePort','utf8')).split('\n')[0];
    const browser=await chromium.connectOverCDP('http://127.0.0.1:'+port);
    const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
    page.setDefaultTimeout(10000);
    const click=name=>page.locator('main').getByRole('button',{name,exact:true}).click();
    const nav=name=>page.locator('nav button[aria-label="'+name+'"]').click();
    if (first) {
      const createProfile=async (modelId,label)=>(await api('system/model-profiles',{operationKey:'ui-'+modelId,
        providerId:'compatible',modelId,label,baseURL:'http://127.0.0.1:1/v1',apiKey:'local-test'})).profile;
      const model=await createProfile('deepseek-flash','DeepSeek Flash');
      const planning=await createProfile('deepseek-v4-pro','DeepSeek Pro');
      await createProfile('gpt-6','GPT-6');
      const company=await api('companies',{operationKey:'company',name:'松林工作室',employeeNames:{companyHead:'Johnny'},modelProfileId:model.profileId});
      await api('companies',{operationKey:'second',name:'Luna',employeeNames:{companyHead:'Luna'},
        modelProfileId:model.profileId,roleModelProfileIds:{companyHead:planning.profileId,orgDesignHead:planning.profileId}});
      tenant='tenants/'+company.tenantId+'/';
      const chief=(await api(tenant+'governance/host')).agents.find(a=>a.displayName==='Johnny');
      await api(tenant+'governance/host/actions',{operationKey:'hold',agentId:chief.agentId,action:'pause',
        expectedControlRevision:chief.operationalControl.controlRevision,reason:'验证桌面状态'});
      await page.reload();
    }
    await page.locator('#chief-input-full').waitFor();
    await nav('设置');
    const group=page.locator('.settings-menu');
    const current=await page.locator('.sidebar-workspace-trigger').getAttribute('aria-label');
    const other=current==='Luna'?'松林工作室':'Luna';
    await group.getByRole('group',{name:current+' 的设置'}).waitFor();
    if (first) {
      await click('外观'); await click('浅色'); await click('模型库');
    }
    const shared=page.locator('.model-list-item').filter({hasText:'DeepSeek Flash'});
    await shared.getByText('2 个 Super Agent · 4 名员工').waitFor();
    await page.getByText('1 个 Super Agent · 2 名员工').waitFor();
    await page.getByText('暂未分配').waitFor();
    await page.waitForTimeout(500);
    await page.screenshot({path:join(out,first?'model-library.png':'model-library-reopen.png'),scale:'css'});
    if (first) {
      const original=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
      await page.setViewportSize({width:840,height:700});
      await page.waitForTimeout(300);
      for (const selector of ['.settings-menu','.model-scroll','.model-page']) {
        assert.ok(await page.locator(selector).evaluate(el=>el.scrollWidth<=el.clientWidth+1),selector);
      }
      await page.screenshot({path:join(out,'model-library-narrow.png'),scale:'css'});
      await page.setViewportSize(original);
    }
    await shared.click();
    await page.getByText(/松林工作室（3 人）/).waitFor();
    await page.getByText(/Luna（1 人）/).waitFor();
    assert.equal(await page.locator('#mp-apikey').inputValue(),'');
    await page.screenshot({path:join(out,'model-impact.png'),scale:'css'});
    await click('返回');
    await click('消息渠道');
    await page.locator('.channel-settings').getByText('仅对「'+current+'」',{exact:false}).waitFor();
    await page.locator('.sidebar-workspace-trigger').click();
    await page.getByRole('button',{name:other,exact:true}).click();
    await group.getByRole('group',{name:other+' 的设置'}).waitFor();
    await page.locator('.channel-settings').getByText('仅对「'+other+'」',{exact:false}).waitFor();
    for(const [key,title,count] of [['feishu','飞书',2],['slack','Slack',2],['telegram','Telegram',1]]){
      await click(title);
      await page.locator('.channel-settings [role=status]').filter({hasText:'已关闭'}).waitFor();
      const inputs=page.locator('.channel-settings form input');
      assert.equal(await inputs.count(),count);
      assert.equal(await inputs.last().getAttribute('type'),'password');
      assert.ok(await page.getByRole('button',{name:'保存并连接'}).isDisabled());
      const state=await api(tenant+key);
      assert.ok(!state.bound&&!state.configured&&!state.enabled);
      if(first&&key==='slack'){
        await inputs.first().fill('example');
        await click('飞书');await click('Slack');
        assert.equal(await inputs.first().inputValue(),'');
      }
    }
    await page.waitForTimeout(400);
    await page.screenshot({path:join(out,first?'desktop-window.png':'desktop-reopen.png'),scale:'css'});
    await nav('任务');
    await page.getByRole('button',{name:/打开 .*悬浮对话窗/}).click();
    await page.locator('#chief-input-floating').waitFor();
    await page.getByRole('button',{name:'添加文件',exact:true}).waitFor();
    console.log(first?'Native launch, settings and floating composer passed':'Native reopen and configuration isolation passed');
  });
} finally {await rm(profile,{recursive:true,force:true});}
