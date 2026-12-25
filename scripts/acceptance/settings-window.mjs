// Standalone packaged-window acceptance. Usage documented in web-settings.md.
import {withWindow} from './desktop-ui.mjs';
import {mkdtemp,readFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_ENTRY?pathToFileURL(process.env.PLAYWRIGHT_ENTRY).href:'playwright');
const app=process.argv[2];
assert.ok(app?.endsWith('.app'));
const out=join(process.cwd(),'output/playwright');
await mkdir(out,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'sa-settings-'));
const ctx={app,profile,descriptor:profile+'/human-api.json',out,executable:'AOTUI Super Agent',replyTimeoutMs:20000};
async function attach(){
 const port=(await readFile(profile+'/DevToolsActivePort','utf8')).split('\n')[0];
 const browser=await chromium.connectOverCDP('http://127.0.0.1:'+port);
 const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
 page.setDefaultTimeout(5000);
 return page;
}
try {
for(let n=0;n<2;n++)await withWindow(ctx,async(win,api)=>{
 const p=await attach(),click=name=>p.locator('main').getByRole('button',{name,exact:true}).click();
 const shot=async name=>{await p.waitForTimeout(300);await p.screenshot({path:out+'/settings-'+name+'.png',scale:'css'})};
 try{
 if(!n){
 await click('配置模型');
 await p.locator('#model-page-title').waitFor();
 await shot('model');
 await click('外观');
 await click('浅色');
 await p.locator('html[data-theme=light]').waitFor();
 await click('搜索');
 await p.locator('select:visible').first().waitFor();
 assert.equal(await p.locator('select:visible').nth(2).inputValue(),'auto');
 await api('system/model-profiles',{operationKey:'ds',providerId:'deepseek-official',modelId:'deepseek-flash',
    label:'研究部 · DeepSeek',baseURL:'https://api.deepseek.com/anthropic/v1',apiKey:'isolated-fixture'});
 await click('外观');await click('搜索');
 await p.getByText(/自动来源 · 研究部/).waitFor();
 await shot('search-auto');
 await api('system/model-profiles',{operationKey:'ds2',providerId:'deepseek',modelId:'deepseek-v4-pro',
    label:'第二个账户',baseURL:'https://api.deepseek.com',apiKey:'different-fixture'});
 await click('外观');await click('搜索');
 await p.getByText(/检测到多个官方密钥/).waitFor();
 await shot('search-multiple');
 await p.locator('select:visible').nth(0).selectOption('messages');
 await p.locator('select:visible').nth(2).selectOption('custom');
 await p.getByLabel('搜索 API Key').fill('simulated-fixture');
 await click('保存设置');
 await p.getByText('已保存',{exact:true}).waitFor();
 assert.equal((await api('system/web-settings')).search,'messages');
 await p.getByText('已配置凭据，未进行联网测试。',{exact:true}).waitFor();
 await p.locator('select:visible').nth(1).selectOption('off');
 await click('保存设置');
 await p.getByText('已保存',{exact:true}).waitFor();
 assert.equal((await api('system/web-settings')).fetch,'off');
 await p.locator('select:visible').nth(1).selectOption('http');
 await click('保存设置');
 await p.getByText('已保存',{exact:true}).waitFor();
 await shot('search');
 await click('外观');await click('深色');
 await p.locator('html[data-theme=dark]').waitFor();await shot('appearance');
 }else{
 await p.locator('html[data-theme=dark]').waitFor();
 await p.locator('nav button[aria-label="设置"]').click();
 await p.locator('#model-page-title').waitFor();
 await click('搜索');
 await p.getByLabel('搜索 API Key').waitFor();
 assert.equal(await p.getByLabel('搜索 API Key').inputValue(),'');
 assert.equal(await p.locator('select:visible').nth(0).inputValue(),'messages');
 await click('外观');await click('跟随系统');
 await p.getByRole('button',{name:'跟随系统',pressed:true}).waitFor();
 }
 console.log('settings ok',n);
 }catch(e){await shot('failure');throw e}
});
} finally {await rm(profile,{recursive:true,force:true});}
