// Standalone packaged-window acceptance. Usage documented in composer-files.md.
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
const profile=await mkdtemp(join(tmpdir(),'sa-files-'));
const ctx={app,profile,descriptor:profile+'/human-api.json',out,executable:'AOTUI Super Agent',replyTimeoutMs:20000};
async function attach(){
 const port=(await readFile(profile+'/DevToolsActivePort','utf8')).split('\n')[0];
 const browser=await chromium.connectOverCDP('http://127.0.0.1:'+port);
 const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
 page.setDefaultTimeout(12000);
 return page;
}
try {
await withWindow(ctx,async(win,api)=>{
  const p=await attach();
  const button=name=>p.getByRole('button',{name,exact:true});
  const add=async files=>{
    const chooser=p.waitForEvent('filechooser');
    await button('添加文件').click();
    await (await chooser).setFiles(files,{timeout:60000});
  };
  const shot=async name=>{
    await p.waitForTimeout(350);
    await p.screenshot({path:out+'/attachments-'+name+'.png',scale:'css'});
  };
  try {
    const {profile}=await api('system/model-profiles',{operationKey:'profile',providerId:'compatible',
      modelId:'file-test',baseURL:'http://127.0.0.1:1/v1',apiKey:'local-test'});
    const company=await api('companies',{operationKey:'company',name:'产品工作室',employeeNames:{companyHead:'Johnny'},modelProfileId:profile.profileId});
    const path='tenants/'+company.tenantId;
    const chief=(await api(path+'/governance/host')).agents.find(a=>a.displayName==='Johnny');
    await api(path+'/governance/host/actions',{operationKey:'pause',agentId:chief.agentId,action:'pause',
      expectedControlRevision:chief.operationalControl.controlRevision,reason:'测试文件发送'});
    await p.reload();
    await p.locator('nav').waitFor();
    await p.locator('#chief-input-full').waitFor();
    await p.getByText('你想先完成什么？',{exact:true}).first().waitFor();
    assert.equal(await p.getByText('团队协作',{exact:true}).count(),0);
    const files=['项目需求.md','用户反馈.csv'].map(name=>({name,mimeType:'text/plain',buffer:Buffer.from('样例数据'.repeat(100))}));
    // Build the oversize fixture in the renderer to avoid sending 44 MB over CDP.
    await p.locator('input[type=file]').evaluate(input=>{
      const dt=new DataTransfer();
      dt.items.add(new File([new Uint8Array(32*1024*1024+1)],'large.csv'));
      input.files=dt.files;
      input.dispatchEvent(new Event('change',{bubbles:true}));
    });
    await p.getByText(/单次文件总大小/).waitFor();
    assert.ok(await button('发送消息给 SuperAgent').isDisabled());
    await button('移除 large.csv').click();
    console.log('Limit verified');
    await add(files);
    await button('移除 用户反馈.csv').click();
    await add([files[1]]);
    await button('移除 用户反馈.csv').waitFor({state:'attached'});
    await p.locator('#chief-input-full').fill('结合这两份资料，帮我梳理下一版的优先级。');
    await shot('composer');
    await win.click('任务','nav');
    await p.getByRole('button',{name:/打开 Chief 悬浮对话窗/}).click();
    await p.locator('#chief-input-floating').waitFor();
    assert.equal(await p.getByRole('group',{name:'待发送文件'}).getByTitle('项目需求.md').count(),1);
    await shot('floating');
    await button('发送消息给 SuperAgent').click();
    await p.getByRole('group',{name:'消息附件'}).waitFor();
    await p.locator('nav').getByText('Super Agent',{exact:true}).click();
    await p.locator('#chief-input-full').waitFor();
    assert.equal(await p.locator('#chief-input-full').inputValue(),'');
    assert.equal(await p.getByRole('group',{name:'待发送文件'}).count(),0);
    await add([files[0]]);
    await p.route('**/chief/messages',route=>route.request().method()==='POST'?route.abort():route.continue());
    await button('发送消息给 SuperAgent').click();
    await button('重试发送消息').waitFor();
    assert.equal(await p.getByRole('group',{name:'待发送文件'}).getByTitle('项目需求.md').count(),1);
    await p.unroute('**/chief/messages');
    await button('发送消息给 SuperAgent').click();
    await p.getByRole('group',{name:'消息附件'}).nth(1).waitFor();
    await p.reload();
    await p.getByRole('group',{name:'消息附件'}).nth(1).waitFor();
    await shot('sent');
    const sent=(await api(path+'/chief/messages')).items.filter(m=>m.sender.kind==='human_owner');
    assert.deepEqual(sent.map(m=>m.attachments.map(f=>f.name)),[['项目需求.md','用户反馈.csv'],['项目需求.md']]);
    assert.equal(sent[1].content,'');
    console.log('Attachment acceptance passed');
  }catch(e){console.error(e);await shot('failure').catch(()=>{});throw e}
});
} finally {await rm(profile,{recursive:true,force:true});}
