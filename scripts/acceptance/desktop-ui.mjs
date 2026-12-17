import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { allChiefMessages, descriptorClient, preflight, readRoster } from './local-host.mjs';

const officialEndpoint = 'https://openrouter.ai/api/v1';
const namedFree = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*:free$/;
const modelPage = 'main section[aria-labelledby=model-page-title]';
const sendButton = 'button[aria-label="发送消息给 SuperAgent"]';
const usage = 'node scripts/acceptance/desktop-ui.mjs --app <signed.app> --out <directory> [--free-smoke --model <author/model:free> --key-file <private test file> --timeout-seconds 420]';
class DesktopFailure extends Error {}
function check(value, code) { if (!value) throw new DesktopFailure(code); }
function desktopExecutable(app) {
  return execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleExecutable',join(app,'Contents/Info.plist')],{encoding:'utf8'}).trim();
}

export function desktopOptions(args) {
  const { values } = parseArgs({ args, strict:true, options:{ app:{type:'string'}, out:{type:'string'},
    'free-smoke':{type:'boolean'}, model:{type:'string'}, 'key-file':{type:'string'},
    'timeout-seconds':{type:'string'}, help:{type:'boolean'} } });
  if (values.help) return { help:true };
  check(values.app && values.out, 'APP_AND_OUTPUT_REQUIRED');
  const live = values['free-smoke'] === true;
  check(live ? namedFree.test(values.model ?? '') && !!values['key-file'] :
    values.model === undefined && values['key-file'] === undefined && values['timeout-seconds'] === undefined, 'EXPLICIT_NAMED_FREE_MODEL_REQUIRED');
  const seconds = values['timeout-seconds'] ?? '420';
  check(/^\d+$/.test(seconds) && Number(seconds) >= 10 && Number(seconds) <= 1800, 'INVALID_TIMEOUT');
  return { app:values.app, out:resolve(values.out), live, model:values.model, keyFile:values['key-file'], replyTimeoutMs:Number(seconds)*1000 };
}

// The approved file reader and catalog selector come from the app under test. Only the local Host receives the credential.
export async function createFreeProfile(api, opt, installed) {
  check(opt.live && typeof opt.model === 'string' && namedFree.test(opt.model) &&
    typeof opt.keyFile === 'string' && opt.keyFile && installed.openRouterBaseURL === officialEndpoint, 'FREE_PROFILE_GUARD_FAILED');
  let selected;
  try { selected = await installed.selectFreeModel({modelId:opt.model}); } catch { throw new DesktopFailure('FREE_CATALOG_UNVERIFIED'); }
  check(selected === opt.model, 'FREE_CATALOG_UNVERIFIED');
  const { profile } = await api('system/model-profiles', { operationKey:randomUUID(), label:'Desktop zero-price acceptance',
    providerId:'openrouter', modelId:selected, baseURL:officialEndpoint, apiKey:installed.readFreeTestCredential(opt.keyFile) });
  check(profile?.status === 'valid' && profile.profileId && profile.providerId === 'openrouter' &&
    profile.modelId === selected && profile.baseURL === officialEndpoint, 'FREE_PROFILE_UNVERIFIED');
  return profile.profileId;
}

/** Match only the original owner's goal and the identified Chief's subsequent reply in the same Office DM. */
export function officePair(messages, {goal, expected, chiefEmployeeId}) {
  const goals = messages.filter(row => row.sender?.kind === 'human_owner' && row.content === goal);
  check(goals.length <= 1, 'DUPLICATE_OWNER_GOAL');
  const original = goals[0];
  if (!original) return {};
  check(original.messageId && original.conversationId && Number.isSafeInteger(original.seq), 'ORIGINAL_DM_INVALID');
  if (!expected) return { original };
  const replies = messages.filter(row => row.sender?.kind === 'agent' && row.sender.employeeId === chiefEmployeeId &&
    row.conversationId === original.conversationId && Number.isSafeInteger(row.seq) && row.seq > original.seq &&
    typeof row.content === 'string' && row.content.trim().replace(/[。.！!]$/u,'') === expected);
  check(replies.length <= 1, 'DUPLICATE_CHIEF_REPLY');
  if (replies.length) check(replies[0].messageId && replies[0].messageId !== original.messageId, 'CHIEF_REPLY_INVALID');
  return { original, reply:replies[0] };
}

async function until(read, code, timeoutMs = 25000, pollMs = 125) {
  const deadline = Date.now() + timeoutMs;
  do {
    const value = await read();
    if (value) return value;
    await delay(pollMs);
  } while (Date.now() < deadline);
  throw new DesktopFailure(code);
}

async function inspectWindow(url, out) {
  const socket = new WebSocket(url);
  await once(socket, 'open', {signal:AbortSignal.timeout(15000)});
  const pending = new Map();
  let id = 0;
  socket.addEventListener('message', event => {
    const packet = JSON.parse(event.data);
    const waiting = pending.get(packet.id);
    if (!waiting) return;
    clearTimeout(waiting.timer); pending.delete(packet.id);
    if (packet.error) waiting.reject(new DesktopFailure('WINDOW_COMMAND_FAILED'));
    else waiting.resolve(packet.result);
  });
  socket.addEventListener('close', () => {
    for (const req of pending.values()) { clearTimeout(req.timer); req.reject(new DesktopFailure('WINDOW_CLOSED')); }
    pending.clear();
  });
  function call(method, params) {
    const requestId = ++id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(requestId); reject(new DesktopFailure('WINDOW_COMMAND_TIMEOUT')); }, 15000);
      pending.set(requestId, { resolve, reject, timer });
      socket.send(JSON.stringify({ id:requestId, method, params }));
    });
  }
  async function evaluate(fn, ...args) {
    const expression = '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')';
    const result = await call('Runtime.evaluate', {expression,returnByValue:true,awaitPromise:true});
    check(!result.exceptionDetails, 'WINDOW_INTERACTION_FAILED');
    return result.result.value;
  }
  async function textBox(selector, text) {
    return evaluate((selector, text) => {
      const e = [...document.querySelectorAll(selector)].find(e => e.innerText.trim() === text && e.checkVisibility());
      if (!e) return null;
      const range = document.createRange(); range.selectNodeContents(e);
      const r = range.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) return null;
      if (!e.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))) return null;
      return {x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height,scale:1};
    }, selector, text);
  }
  async function snapshot(name, clip) {
    const {data} = await call('Page.captureScreenshot', {format:'png',...(clip && {clip})});
    await writeFile(join(out,name+'.png'),Buffer.from(data,'base64'));
  }
  return {
    close:() => socket.close(), evaluate, textBox, snapshot,
    async reload() {
      const original=await evaluate(()=>performance.timeOrigin);
      await call('Page.reload',{ignoreCache:true});
      await until(async()=>{
        try { return await evaluate(prior=>performance.timeOrigin!==prior && document.readyState==='complete',original); }
        catch(error) { if(error.message!=='WINDOW_COMMAND_FAILED') throw error; }
      },'WINDOW_RELOAD_TIMEOUT');
    },
    exists:selector => evaluate(s => !!document.querySelector(s)?.checkVisibility(),selector),
    emptyMaskedKey:() => evaluate(() => { const e=document.querySelector('input[name=apiKey]'); return e?.type === 'password' && e.value.length === 0; }),
    boundProfile:id => evaluate(id => document.querySelector('#default-model')?.value === id,id),
    hasText:text => evaluate(s => document.body.innerText.includes(s),text),
    async click(labels, scope = 'body') {
      if (typeof labels === 'string') labels = [labels];
      await until(() => evaluate((labels,scope) => {
        const b = [...(document.querySelector(scope)?.querySelectorAll('button') ?? [])].find(e =>
          labels.some(s => e.innerText.trim() === s || e.getAttribute('aria-label') === s) && e.checkVisibility() && !e.disabled);
        if (b) { b.click(); return true; } return false;
      },labels,scope),'VISIBLE_ENABLED_BUTTON_MISSING');
    },
    async set(selector, value) {
      check(await evaluate((selector,value) => {
        const e=document.querySelector(selector); if (!e?.checkVisibility()) return false;
        if (e.tagName === 'SELECT') {
          e.value=value;
          e.dispatchEvent(new Event('change',{bubbles:true}));
          return e.value === value;
        }
        const proto=e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto,'value').set.call(e,value); e.dispatchEvent(new Event('input',{bubbles:true})); return true;
      },selector,value),'VISIBLE_FORM_FIELD_MISSING');
    },
  };
}

export async function withWindow(ctx, run) {
  const {profile,launchProfile = profile,app,executable,descriptor,out,replyTimeoutMs} = ctx;
  await rm(join(profile,'DevToolsActivePort'),{force:true});
  const ui = spawn(join(app,'Contents/MacOS',executable),[
    '--user-data-dir='+launchProfile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',
    ...(ctx.testProxyPort ? ['--proxy-server=http://127.0.0.1:'+ctx.testProxyPort] : []),
  ],{env:Object.fromEntries(['PATH','HOME','TMPDIR','LANG','LC_ALL','TZ'].flatMap(k=>process.env[k]?[[k,process.env[k]]]:[])),stdio:'ignore'});
  const exited = once(ui,'exit');
  let page;
  try {
    const url = await until(async () => {
      check(ui.exitCode === null && ui.signalCode === null,'DESKTOP_EARLY_EXIT');
      try {
        const port=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];
        if (!/^\d+$/.test(port)) return;
        const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list',{redirect:'error',signal:AbortSignal.timeout(1500)})).json();
        const address=targets.find(t=>t.type==='page' && t.url.startsWith('file:'))?.webSocketDebuggerUrl;
        if (!address) return;
        const parsed=new URL(address);
        if(parsed.protocol==='ws:' && parsed.host==='127.0.0.1:'+port && !parsed.username && !parsed.password) return address;
      } catch { /* DevTools starts before the renderer target is registered. */ }
    },'PACKAGED_WINDOW_UNAVAILABLE');
    page = await inspectWindow(url,out);
    await until(()=>existsSync(descriptor),'LOCAL_HOST_UNAVAILABLE');
    // CDP can advertise the file URL while the initial blank document is
    // still active. That origin cannot access the profile's localStorage.
    await until(()=>page.evaluate(()=>location.protocol === 'file:' && document.readyState === 'complete' &&
      !!document.body && typeof window.humanConsoleBridge?.getRuntimeConfig === 'function').catch(()=>false),
      'DESKTOP_DOCUMENT_UNAVAILABLE');
    const api=descriptorClient(descriptor,AbortSignal.timeout(replyTimeoutMs+180000));
    return await run(page,api);
  } finally {
    page?.close();
    if(ui.exitCode === null && ui.signalCode === null) {
      execFileSync('/usr/bin/osascript',['-l','JavaScript','-e',
        'ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier('+ui.pid+').terminate;'],{stdio:'ignore'});
      await until(()=>ui.exitCode !== null || ui.signalCode !== null,'NATIVE_QUIT_TIMEOUT',35000);
    }
    const [code,signal]=await exited;
    check(code === 0 && signal === null,'NATIVE_QUIT_UNCONFIRMED');
    await until(()=>!existsSync(descriptor),'HOST_SESSION_NOT_RELEASED');
  }
}

export async function ensureChiefPage(page) {
  if (!await page.exists(sendButton)) await page.click('对话');
  await until(()=>page.exists(sendButton),'CHIEF_COMPOSER_UNAVAILABLE');
}

export async function visiblePair(page, pair, expected, shotName) {
  await until(()=>page.textBox('p.whitespace-pre-wrap',pair.original.content),'OWNER_GOAL_NOT_VISIBLE');
  if (expected) {
    // Only the short expected acknowledgment (plus optional punctuation) is in this clip.
    const clip=await until(()=>page.textBox('.safe-markdown p',pair.reply.content.trim()),'CHIEF_REPLY_NOT_VISIBLE');
    await page.snapshot(shotName,clip);
  }
}

/** Open the same cleanly stopped test company with the packaged Electron app and follow its formal delivery to the task. */
export async function verifyFormalDeliveryWindow({app,profile,out,tenantId,originalMessageId,receipt,expectedPlainText}) {
  const descriptor=join(profile,'human-api.json');
  return withWindow({app,executable:desktopExecutable(app),profile,descriptor,out,replyTimeoutMs:30000},async(page,api)=>{
    const tenant='tenants/'+encodeURIComponent(tenantId);
    const [messages,detail,governance]=await Promise.all([allChiefMessages(api,tenant),
      api(tenant+'/tasks/'+encodeURIComponent(receipt.rootTaskId)),api(tenant+'/governance/host')]);
    const original=messages.find(row=>row.messageId===originalMessageId);
    const formal=messages.filter(row=>row.deliveredForRootTaskId===receipt.rootTaskId);
    const current=detail.task.deliveryReceipt;
    check(original?.sender.kind==='human_owner' && detail.task.originMessageRef?.messageId===originalMessageId &&
      current?.status==='delivered' && current.receiptId===receipt.receiptId && current.terminalRevision===receipt.terminalRevision &&
      formal.length===1 && formal[0].messageId===receipt.deliveryMessageId && formal[0].conversationId===original.conversationId,
    'FORMAL_DELIVERY_RECEIPT_MISMATCH');
    await ensureChiefPage(page);
    const messageSelector='[data-message-id="'+receipt.deliveryMessageId+'"]';
    await until(()=>page.evaluate((selector,ownerId,expected)=>{
      const owners=[...document.querySelectorAll('[data-message-id]')].filter(row=>row.dataset.messageId===ownerId);
      const rows=document.querySelectorAll(selector);
      if(owners.length!==1 || rows.length!==1) return false;
      const card=rows[0], text=card.querySelector('.safe-markdown')?.innerText.trim();
      const button=[...card.querySelectorAll('button')].find(el=>el.innerText.trim()==='查看证据链');
      if(!text || expected!==null && text!==expected || !button || button.disabled) return false;
      button.scrollIntoView({block:'center'});
      const bounds=button.getBoundingClientRect();
      return button.checkVisibility() && button.contains(document.elementFromPoint(bounds.x+bounds.width/2,bounds.y+bounds.height/2));
    },messageSelector,originalMessageId,expectedPlainText??null),'FORMAL_DELIVERY_CARD_NOT_VISIBLE');
    await page.snapshot('formal-delivery');
    await page.click('查看证据链',messageSelector);
    await until(()=>page.evaluate((taskId,title)=>{
      const drawer=document.querySelector('[role="dialog"][data-task-id="'+CSS.escape(taskId)+'"]');
      const heading=drawer?.querySelector('h2');
      return heading?.innerText.trim()===title && heading.checkVisibility();
    },receipt.rootTaskId,detail.task.title),'DELIVERED_TASK_DRAWER_MISSING');
    await page.snapshot('formal-task');
    return {hostEpoch:governance.hostEpoch,originalMessageId,deliveryMessageId:receipt.deliveryMessageId,receiptId:receipt.receiptId,
      rootTaskId:receipt.rootTaskId,terminalRevision:receipt.terminalRevision,visibleFormalMessages:1,openedDeliveredTask:true};
  });
}

async function main(opt) {
  check(process.platform === 'darwin','MACOS_REQUIRED');
  const app=await realpath(opt.app), resources=join(app,'Contents/Resources'), hostRoot=join(resources,'backend','super-agent-host');
  await mkdir(opt.out,{recursive:true});
  let installed;
  if (opt.live) {
    try { execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',app],{stdio:'ignore'}); }
    catch { throw new DesktopFailure('BUNDLE_SIGNATURE_UNVERIFIED'); }
    await preflight(resources);
    const model=await import(pathToFileURL(join(hostRoot,'src/model/free-openrouter.mjs')));
    const credential=await import(pathToFileURL(join(hostRoot,'src/model/profiles.mjs')));
    installed={openRouterBaseURL:model.openRouterBaseURL,selectFreeModel:model.selectFreeModel,readFreeTestCredential:credential.readFreeTestCredential};
  }
  const executable=desktopExecutable(app);
  const profile=await realpath(await mkdtemp(join(tmpdir(),'aotui-desktop-ui-'))), descriptor=join(profile,'human-api.json');
  const ctx={...opt,profile,app,executable,descriptor};
  const nonce=randomUUID().slice(0,8), expected=opt.live?'已收到 '+nonce:undefined;
  const goal=expected?'请在这里直接回复“'+expected+'”，无需委派。':'请核对入职清单 '+nonce;
  let tenantPath, chief, firstEpoch, secondEpoch, original, reply, replyElapsedMs, idleBeforeQuit, journalProof;
  try {
    await withWindow(ctx,async(page,api)=>{
      const boot=await api('system/bootstrap-status');
      check(boot.hostOnline && !boot.companies.length && !boot.modelProfiles.length,'FRESH_SPACE_REQUIRED');
      await until(()=>page.exists('#welcome-heading'),'WELCOME_MISSING');
      check(!await page.exists(modelPage),'UNEXPECTED_MODEL_FORM');
      await page.snapshot('first-launch');
      await page.click('模型配置','nav');
      await until(()=>page.exists('#mp-apikey'),'FIRST_MODEL_FORM_MISSING');
      check(await page.emptyMaskedKey(),'FIRST_MODEL_KEY_FIELD_UNEXPECTED');
      let profileId;
      if (opt.live) {
        profileId=await createFreeProfile(api,opt,installed);
        await page.reload();
        await page.click('模型配置','nav');
      } else {
        await page.set('#mp-provider','compatible');
        await page.set('#mp-baseurl','http://127.0.0.1:1/v1');
        await page.set('#mp-model','ui-loopback-fixture');
        await page.set('input[name=apiKey]','local-ui-fixture');
        await page.click('保存并继续',modelPage);
      }
      await until(()=>page.exists('#default-model'),'DEFAULT_MODEL_MISSING');
      if (profileId) check(await page.boundProfile(profileId),'FREE_PROFILE_NOT_SELECTED_IN_UI');
      await page.click('直接开始',modelPage);
      const company=await until(async()=> (await api('system/bootstrap-status')).companies.find(c=>c.status==='active'),'COMPANY_NOT_CREATED');
      tenantPath='tenants/'+encodeURIComponent(company.tenantId);
      const org=await api(tenantPath+'/organization');
      const roster=readRoster(org);
      const employees=Object.values(roster.employees).map(employeeId=>org.employees.find(e=>e.employeeId===employeeId));
      if (opt.live) check(employees.every(e=>e.modelProfile?.profileId===profileId && e.modelProfile?.status==='valid' &&
        e.modelProfile.modelId===opt.model && e.modelProfile.providerId==='openrouter' && e.modelProfile.baseURL===officialEndpoint),'EMPLOYEE_FREE_PROFILE_MISMATCH');
      chief=employees.find(employee=>employee.employeeId===roster.employees.chief);
      await until(async()=>await page.hasText(company.name) && !await page.exists(modelPage),'COMPANY_WORKSPACE_MISSING');
      if (!opt.live) await page.snapshot('company-overview');
      const gov=await api(tenantPath+'/governance/host');
      firstEpoch=gov.hostEpoch;
      const control=gov.agents.find(a=>a.agentId===chief.agentId)?.operationalControl;
      check(control && control.paused===false,'CHIEF_UNAVAILABLE');
      if (!opt.live) await api(tenantPath+'/governance/host/actions',{operationKey:'pause-for-ui-restart',agentId:chief.agentId,
        expectedControlRevision:control.controlRevision,action:'pause',reason:'桌面消息持久化验证'});
      await ensureChiefPage(page);
      check(!(await allChiefMessages(api,tenantPath)).some(m=>m.content===goal),'DUPLICATE_OWNER_GOAL');
      await page.set('textarea',goal);
      const sent=Date.now();
      await page.click('发送消息给 SuperAgent');
      const readPair=async()=>officePair(await allChiefMessages(api,tenantPath),{goal,expected,chiefEmployeeId:chief.employeeId});
      original=await until(async()=>(await readPair()).original,'ORIGINAL_DM_MISSING');
      if (opt.live) {
        const pair=await until(async()=>{const row=await readPair();return row.reply && row.original.dispatchState==='handoff_completed' && row;},
          'DURABLE_CHIEF_REPLY_TIMEOUT',opt.replyTimeoutMs,800);
        check(pair.original.messageId===original.messageId,'ORIGINAL_DM_CHANGED');
        reply=pair.reply;
        await visiblePair(page,pair,expected,'first-chief-reply');
        replyElapsedMs=Date.now()-sent;
        // Allow a final in-flight tool delivery/settlement to finish before asking macOS to quit.
        try {
          idleBeforeQuit=await until(async()=>{const g=await api(tenantPath+'/governance/host');return g.capacity.activeRuns===0 && g.capacity.queuedRuns===0;},
            'CHIEF_STILL_WORKING',30000,350);
        } catch(error) { if(error.message!=='CHIEF_STILL_WORKING') throw error; idleBeforeQuit=false; }
      } else await visiblePair(page,{original});
    });
    if (opt.live) {
      // The first Host has released its exclusive SQLite handle. Read only bounded journal evidence.
      const {readJournal}=await import('./journal-evidence.mjs');
      const ledger=readJournal(join(profile,'space')), activity=ledger.activity.find(a=>a.agentId===chief.agentId);
      const sent=ledger.toolOutcomes.filter(r=>r.agentId===chief.agentId && r.tool==='office-Conversation-send_message' && r.status==='succeeded')
        .reduce((n,r)=>n+r.calls,0);
      check(activity?.acceptedRequests>0 && activity.exactHandoffs>0 && sent>0 &&
        (ledger.observedHttpStatuses[200]??0)>0,'REAL_CHIEF_EXECUTION_UNCONFIRMED');
      journalProof={acceptedChiefRequests:activity.acceptedRequests,exactChiefHandoffs:activity.exactHandoffs,
        successfulChiefMessageTools:sent,http200:ledger.observedHttpStatuses[200]};
    }
    await withWindow(ctx,async(page,api)=>{
      secondEpoch=(await api(tenantPath+'/governance/host')).hostEpoch;
      check(Number.isSafeInteger(firstEpoch) && secondEpoch>firstEpoch,'HOST_REOPEN_UNCONFIRMED');
      const pair=officePair(await allChiefMessages(api,tenantPath),{goal,expected,chiefEmployeeId:chief.employeeId});
      check(pair.original?.messageId===original.messageId && pair.original.conversationId===original.conversationId &&
        pair.original.seq===original.seq,'RESTORED_OWNER_GOAL_MISMATCH');
      if (opt.live) check(pair.reply?.messageId===reply.messageId && pair.reply.content===reply.content &&
        pair.reply.seq===reply.seq && pair.original.dispatchState==='handoff_completed','RESTORED_CHIEF_REPLY_MISMATCH');
      await ensureChiefPage(page);
      await visiblePair(page,pair,expected,'reopened-chief-reply');
      if (!opt.live) await page.snapshot('reopened-chief-dm');
    });
    const report={status:'PASS',mode:opt.live?'free-smoke':'offline',realDesktop:true,initialCompany:true,employees:3,nativeQuitAndReopen:true,
      persistedChiefMessage:true,firstEpoch,secondEpoch,originalMessageId:original.messageId,
      ...(opt.live&&{model:opt.model,originalGoalCount:1,matchingChiefReplyCount:1,replyMessageId:reply.messageId,
        sameVisibleConversation:true,replyElapsedMs,idleBeforeQuit,...journalProof})};
    await writeFile(join(opt.out,'desktop-result.json'),JSON.stringify(report,null,2)+'\n');
    process.stdout.write(JSON.stringify(report)+'\n');
  } finally {
    if(!existsSync(descriptor)) await rm(profile,{recursive:true,force:true});
  }
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  try {
    const opt=desktopOptions(process.argv.slice(2));
    if(opt.help) process.stdout.write(usage+'\n'); else await main(opt);
  } catch(error) {
    // Arbitrary UI text, provider responses, CLI values and credential material must never become diagnostics.
    const publicCodes=['PACKAGE_PROBE_FAILED','CREDENTIAL_UNAVAILABLE','DESCRIPTOR_IDENTITY','OFFICE_MESSAGE_PAGE_INVALID'];
    const code=error instanceof DesktopFailure ? error.message : publicCodes.includes(error?.code) || /^LOCAL_HTTP_[1-5]\d{2}$/.test(error?.code) ? error.code : 'DESKTOP_ACCEPTANCE_FAILED';
    process.stderr.write(JSON.stringify({status:'FAIL',code})+'\n');
    process.exitCode=1;
  }
}
