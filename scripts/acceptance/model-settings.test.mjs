import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Build the workspace first. This test uses a disposable desktop Host and a loopback model listing.
const browser = process.env.AOTUI_CONSOLE_TEST_CHROMIUM;
const renderer = new URL('../../apps/human-console/out/renderer/', import.meta.url);

async function exercise(native, expectedProviders, mode, directory) {
  const find = selector => document.querySelector(selector);
  const wait = async (fn, reason) => {
    for (let n = 0; n < 180; n++) {
      if (fn()) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw Error(reason);
  };
  const check = (value, message) => { if (!value) throw Error(message); };
  const checkSetupLanguage = stage => {
    check(!find('nav button[aria-label="概览"]'), 'Overview should be absent from navigation');
    const labels = [...document.querySelectorAll('[aria-label],[placeholder],[title]')]
      .filter(element => element.checkVisibility())
      .flatMap(element => ['aria-label','placeholder','title'].map(attr => element.getAttribute(attr)));
    check(!/数字公司|创建公司|部门|负责人|员工|\b(Chief|Router|Executor)\b/i.test([document.body.innerText, ...labels].join('\n')),
      'Internal terms at ' + stage);
  };
  const change = (selector, value) => {
    const el = find(selector);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles:true }));
  };
  const click = async text => {
    const button = () => [...document.querySelectorAll('button')].find(e =>
      !e.disabled && (e.textContent.trim() === text || e.getAttribute('aria-label') === text));
    await wait(button, 'Missing button ' + text);
    button().click();
  };
  const secret = 'fixture-only-secret';
  const modelsTab = 'nav button[aria-label="模型配置"]';
  await wait(() => find('#welcome-heading'), 'Missing welcome');
  check(!find('[role=dialog],#mp-apikey'), 'Unexpected onboarding overlay');
  checkSetupLanguage('welcome');
  check(find(modelsTab)?.dataset.guide === 'true' && find(modelsTab).parentElement.querySelector('[aria-label="团队"]'), 'Missing inline sidebar guide');
  await click('模型配置');
  await wait(() => find('#mp-apikey'), 'Missing first-run editor');
  checkSetupLanguage('editor');
  check(!find('[role=dialog]') && !find(modelsTab).dataset.guide && find(modelsTab).getAttribute('aria-current') === 'page', 'Model settings should occupy the main canvas');
  check(find('#mp-apikey').type === 'password' && !find('#mp-apikey').value, 'Unexpected saved key');
  const options = [...find('#mp-provider').options].map(option => option.value);
  for (const id of ['anthropic', 'google']) {
    check(options.includes(id) === expectedProviders.includes(id), 'Incorrect preset visibility for ' + id);
  }
  if (mode === 'catalog') {
    const option = id => [...find('#mp-provider').options].find(o => o.value === id);
    check(JSON.stringify([...options].sort()) === JSON.stringify(directory.map(p => p.id).sort()), 'Provider list differs from Host capabilities');
    check(option('github-copilot')?.disabled && option('typesafe')?.disabled,
      'Directory or unavailable reasons missing');
    await wait(()=>find('#mp-catalog')?.options.length > 1, 'Default offline catalog missing');
    change('#mp-apikey',secret);
    await click('搜索服务商');
    const miniMax = !!option('minimax-cn');
    change('#mp-provider-search',miniMax ? 'MiniMax' : 'Kimi');
    await click(miniMax ? 'MiniMax · 中国' : '月之暗面 Kimi · 中国');
    await wait(()=>find('#mp-catalog')?.options[1]?.value.startsWith(miniMax ? 'MiniMax-' : 'kimi-'), 'Regional catalog missing');
    check(!find('#mp-apikey').value && document.body.innerText.includes(miniMax ? 'https://api.minimaxi.com/anthropic/v1' : 'https://api.moonshot.cn/v1'),
      'Region change failed');
    change('#mp-catalog',find('#mp-catalog').options[1].value);
    check(find('#mp-capabilities')?.innerText.includes('上下文'), 'Missing model capabilities');
    change('#mp-provider','opencode');
    const routes = directory.find(p => p.id === 'opencode').routes;
    if (routes.length > 1) {
      check(find('#mp-protocol').options.length === routes.length, 'Missing protocol variants');
      if (routes.some(r => r.id === 'opencode:google')) {
        change('#mp-apikey',secret);
        change('#mp-protocol','opencode:google');
        check(!find('#mp-apikey').value && !find('#mp-model').value, 'Protocol change retained secrets');
        await wait(()=>find('#mp-catalog')?.options[1]?.value.startsWith('gemini-'), 'Protocol catalog missing');
      }
    } else {
      check(!find('#mp-protocol') && routes[0].protocol === 'chat', 'Unsupported routes exposed');
    }
    if (option('azure')) {
      change('#mp-provider','azure');
      change('#mp-resource','test-resource');
      check(document.body.innerText.includes('https://test-resource.openai.azure.com/openai/v1'), 'Azure root missing');
    }
    change('#mp-provider','qwen-token-plan-individual-cn');
    await wait(()=>find('#mp-catalog')?.options.length > 12,'Qwen offline catalog missing');
    change('input[aria-label="筛选候选模型"]','qwen');
    const id = find('#mp-catalog').options[1]?.value;
    check(id && id.toLowerCase().includes('qwen'), 'Local filter missed Qwen');
    change('#mp-catalog',id);
    change('#mp-apikey', secret);
    await click('保存并继续');
    await wait(()=>find('#default-model')?.value, 'Catalog profile was not saved');
    await click('直接开始');
    await wait(()=>find('main [aria-label="首次对话引导"]'), 'Cannot enter the first conversation');
    return {first:id};
  }
  if (native) {
    for (const id of ['anthropic', 'google']) {
      const first = id === 'anthropic';
      if (!first) {
        await click('添加模型');
      }
      change('#mp-provider', id);
      check(!find('#mp-apikey').value && find('#mp-provider').value === id, 'Missing preset or retained key');
      change('#mp-apikey', secret);
      await click('获取模型');
      await wait(() => find('#mp-list'), 'No native list for ' + id);
      const model = id + '-demo';
      change('#mp-list', model);
      check(find('#mp-model').value === model, 'Incorrect native ID');
      if (!first) change('#mp-model', 'models/' + model);
      await click(first ? '保存并继续' : '保存配置');
      await wait(() => find('#default-model')?.innerText.includes(model), 'Missing saved ' + id);
    }
    const target = [...document.querySelectorAll('main li button')].find(el => el.innerText.includes('google-demo'));
    target.click();
    await wait(() => find('#mp-apikey'), 'Missing native editor');
    check(!find('#mp-apikey').value && !document.body.innerText.includes('不支持此原生协议'), 'Unexpected native edit state');
    check(document.body.innerText.includes('所有使用这份配置'), 'Missing shared key warning');
    change('#mp-apikey', 'rotated-fixture-secret');
    change('#mp-label', 'Updated Gemini');
    await click('保存配置');
    await wait(() => find('#default-model')?.innerText.includes('Updated Gemini'), 'Rotation failed');
    check(!/fixture-only-secret|rotated-fixture-secret/.test(JSON.stringify([localStorage, sessionStorage])), 'Key persisted');
    return {};
  }
  change('#mp-apikey', secret);
  await click('显示输入的密钥');
  change('#mp-provider','compatible');
  check(!find('#mp-apikey').value && find('#mp-apikey').type === 'password', 'Key crossed providers');
  change('#mp-baseurl', location.origin + '/mock');
  change('#mp-apikey', secret);
  await click('获取模型');
  await wait(() => find('#mp-list'), 'Missing candidates');
  change('input[type=search]', 'fixture-chat');
  check(find('#mp-list').options.length === 2, 'Candidate filter failed');
  change('#mp-list','fixture-chat');
  check(find('#mp-model').value === 'fixture-chat', 'Selection not applied');
  change('#mp-baseurl', location.origin + '/slow');
  change('#mp-apikey', secret);
  await click('获取模型');
  await wait(() => document.body.innerText.includes('读取中'), 'Missing request state');
  await new Promise(resolve => setTimeout(resolve, 100));
  change('#mp-baseurl', location.origin + '/refusal');
  check(!find('#mp-list') && !find('#mp-apikey').value && !find('#mp-model').value, 'Draft crossed endpoints');
  change('#mp-apikey', secret);
  await click('获取模型');
  await wait(() => document.body.innerText.includes('服务商拒绝访问'), 'Missing recovery');
  checkSetupLanguage('discovery refused');
  await new Promise(resolve => setTimeout(resolve, 400));
  check(!find('#mp-list'), 'Late response replaced the current endpoint');
  check(!document.body.innerText.includes(secret), 'Error leaked secret');
  change('#mp-model','manual');
  change('#mp-label','First');
  await click('保存并继续');
  await wait(() => find('#default-model')?.value, 'Default model not shown');
  const first = find('#default-model').value;
  check(!find('[role=dialog]'), 'Company form exposed');
  checkSetupLanguage('default model');
  if (mode === 'single' || mode === 'resume' || mode === 'receipt') {
    await click('直接开始');
    if (mode === 'resume') {
      await wait(() => find('main [role=alert]'), 'Lost initialization response not reported');
      checkSetupLanguage('interrupted setup');
      await click('对话');
      await wait(() => find('#welcome-heading'), 'Welcome not restored');
      await click('模型配置');
      await click('继续设置');
    }
    await wait(() => find('main section[aria-label="首次对话引导"]'), 'First conversation missing');
    checkSetupLanguage('first conversation');
    check(!find(modelsTab).dataset.guide, 'Guide restarted after provisioning');
    if (mode === 'receipt') {
      const input = 'main textarea';
      change(input, 'First test message');
      await click('发送消息给 SuperAgent');
      await wait(() => find('main [role=alert]')?.innerText.includes('无法确认发送结果'), 'Lost send not reported');
      await click('模型配置');
      await wait(() => find('main li button'), 'Settings unavailable during recovery');
      await click('对话');
      await wait(() => find(input)?.value === 'First test message', 'Draft lost');
      await click('发送消息给 SuperAgent');
      await wait(() => find(input)?.value === '', 'Retry receipt missing');
      // The receipt clears the composer before the message query has refreshed.
      await wait(() => find('main [data-message-id]')?.innerText.includes('First test message'), 'Message missing after retry');
      check(document.querySelectorAll('main [data-message-id]').length === 1, 'Duplicate chat message');
      return { first, visibleId: find('main [data-message-id]').dataset.messageId };
    }
    await click('模型配置');
    await wait(() => find('main li button'), 'Saved profile unavailable');
    check(!find('#default-model') && !find('#mp-apikey'), 'Reopened onboarding in an existing space');
    return { first };
  }
  await wait(() => find('main li button'), 'Missing saved profile');
  find('main li button').click();
  await wait(() => find('#mp-label'), 'Missing profile editor');
  check(!find('#mp-apikey').value, 'Key was restored');
  change('#mp-label','Renamed');
  await click('保存配置');
  await wait(() => find('#default-model')?.innerText.includes('Renamed'), 'Rename failed');
  await click('添加模型');
  change('#mp-provider','compatible');
  change('#mp-baseurl',location.origin + '/mock');
  change('#mp-apikey',secret);
  await click('获取模型');
  await wait(() => find('#mp-list'), 'Cannot rediscover');
  change('#mp-list','fixture-chat');
  await click('保存配置');
  await wait(() => find('#default-model')?.options.length === 2, 'Second profile missing');
  check(find('#default-model').value === first, 'Default model lost');
  const second = [...find('#default-model').options].find(item => item.value !== first).value;
  await click('分别设置思考与执行模型（可选）');
  await wait(() => find('main button[aria-controls=model-choices][aria-expanded=true]') && document.body.innerText.includes('开始对话'), 'No split choices');
  checkSetupLanguage('planning and execution');
  change('#planning-model',second);
  await click('对话');
  await wait(() => find('#welcome-heading'), 'Welcome not restored');
  await click('模型配置');
  await wait(() => find('main button[aria-controls=model-choices][aria-expanded=true]'), 'Split settings discarded');
  check(find('#default-model').value === first && find('#planning-model').value === second, 'Selections changed on navigation');
  await click('开始对话');
  await wait(() => !find('[role=dialog]') && find('main button[aria-label="发送消息给 SuperAgent"]'), 'Chief conversation missing');
  checkSetupLanguage('first conversation with split models');
  check(!JSON.stringify([localStorage,sessionStorage]).includes(secret), 'Browser storage contains key');
  return {first,second};
}

for (const [mode, title] of [
  ['catalog', 'provider search → local directory → region and protocol isolation → offline Qwen setup'],
  ['compatible', 'sidebar → discovery and manual fallback → profile management → planning model → chat'],
  ['single', 'sidebar → one default → direct chat → reopen model settings'],
  ['resume', 'sidebar → lost setup response → resume without creating twice'],
  ['receipt', 'first message → lost receipt → navigation → same-operation retry'],
  ['fixture', 'native capability double → loopback discovery → bare IDs → credential maintenance'],
  ['installed', 'installed native driver → desktop bootstrap → discovery → saved profiles and key rotation'],
]) test(title, {
  skip: !browser, timeout:40000,
}, async t => {
  const native = mode === 'fixture' || mode === 'installed';
  const providers = ['anthropic', 'google'];
  const { managedNativeProviders } = await import('../../super-agent-host/src/model/native-providers.mjs');
  const expectedProviders = mode === 'fixture' ? providers : managedNativeProviders();
  if (mode === 'installed' && expectedProviders.length !== providers.length) {
    if (process.env.AOTUI_REQUIRE_NATIVE_DRIVER === '1') assert.fail('Installed driver must support Anthropic and Gemini');
    return t.skip('Installed driver does not advertise both native protocols');
  }
  const dir = await realpath(await mkdtemp(join(tmpdir(),'sa-model-setup-')));
  let endpoint;
  if (mode === 'fixture') {
    const { startSettingsHost } = await import('../../super-agent-host/test/fixtures/model-settings-host.mjs');
    endpoint = await startSettingsHost(join(dir,'space'), providers);
    t.after(async () => assert.doesNotMatch(await endpoint.close(), /fixture-only-secret|rotated-fixture-secret/));
  } else {
    const descriptor = join(dir,'descriptor.json');
    const host = spawn(process.execPath,[fileURLToPath(new URL('../../super-agent-host/src/desktop-launch.mjs',import.meta.url)),
      '--data-dir',join(dir,'space'),'--descriptor',descriptor],{stdio:['ignore','pipe','pipe']});
    const exit = once(host,'exit');
    t.after(async () => { host.kill('SIGTERM'); await exit; });
    await Promise.race([once(host.stdout,'data',{signal:AbortSignal.timeout(10000)}),exit.then(()=>{throw Error('Host exited');})]);
    endpoint = JSON.parse(await readFile(descriptor));
  }
  t.after(() => rm(dir,{recursive:true,force:true}));
  const {apiUrl,token} = endpoint;
  let directory;
  async function readProfiles() {
    const response = await fetch(apiUrl + '/system/bootstrap-status', { headers: { 'x-aotui-local-token':token } });
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.doesNotMatch(text, /fixture-only-secret|rotated-fixture-secret|credentialRef|apiKey/);
    const status = JSON.parse(text);
    assert.deepEqual(status.managedNativeProviderIds, expectedProviders);
    directory = status.modelProviders;
    return status.modelProfiles;
  }
  assert.deepEqual(await readProfiles(), []);
  const result = Promise.withResolvers();
  const nonce = '/' + randomUUID();
  const traffic = [];
  const receipts = [];
  let company;
  const server = createServer(async (req,res) => {
    const send = (data,type,status=200) => res.writeHead(status,{'content-type':type,'cache-control':'no-store'}).end(data);
    try {
      const path = req.url;
      if (path === nonce) return send((await readFile(new URL('index.html',renderer),'utf8'))
        .replace('</head>', '<script src="'+nonce+'/bridge.js"></script></head>'),'text/html');
      if (path === nonce+'/bridge.js') return send(`
        window.humanConsoleBridge={getRuntimeConfig:async()=>({apiUrl:location.href+'/api',fixtureMode:false,
          platform:'linux',resolvedTheme:'light',glassCapability:'web-refraction-only'}),
          onSystemAppearanceChange:()=>()=>{},setThemePreference:async()=>'light'};
        addEventListener('load',async()=>{
          let data;
          try { data=await (${exercise.toString()})(${native},${JSON.stringify(expectedProviders)},${JSON.stringify(mode)},${JSON.stringify(directory)}); } catch(error) { data={error:String(error)}; }
          await fetch(location.href+'/result',{method:'POST',body:JSON.stringify(data)});
        });`,'text/javascript');
      if (/^\/assets\/[\w.-]+$/.test(path)) return send(await readFile(new URL('.'+path,renderer)),
        path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'font/woff2');
      if (native && (path.startsWith('/v1/') || path.startsWith('/v1beta/'))) {
        traffic.push(req.method+' '+path);
        const google = path.startsWith('/v1beta/');
        assert.equal(req.headers.authorization, undefined);
        assert.equal(req.headers['x-aotui-local-token'], undefined);
        assert.equal(req.headers['x-api-key'], google ? undefined : 'fixture-only-secret');
        assert.equal(req.headers['anthropic-version'], google ? undefined : '2023-06-01');
        assert.equal(req.headers['x-goog-api-key'], google ? 'fixture-only-secret' : undefined);
        if (path === '/v1/models?limit=1000')
          return send(JSON.stringify({data:[{id:'first'}],has_more:true,last_id:'first'}),'application/json');
        if (path === '/v1beta/models?pageSize=1000')
          return send(JSON.stringify({models:[{name:'models/first'}],nextPageToken:'page+2'}),'application/json');
        return send(JSON.stringify(google ? {models:[{name:'models/google-demo'}]} : {data:[{id:'anthropic-demo'}]}), 'application/json');
      }
      if (path === '/slow/models') {
        setTimeout(() => send('{"data":[{"id":"stale"}]}','application/json'),300);
        return;
      }
      if (path.startsWith('/mock/') || path.startsWith('/refusal/')) {
        traffic.push(req.method+' '+path);
        return send(JSON.stringify({data:[{id:'fixture-chat'},...Array.from({length:15},(_,i)=>({id:'demo-'+i}))],detail:req.headers.authorization}),
          'application/json',path === '/mock/models' ? 200 : 401);
      }
      let body='';
      for await (const part of req) body+=part;
      if (path === nonce+'/result') { result.resolve(JSON.parse(body)); return send('','text/plain'); }
      if (!path.startsWith(nonce+'/api/')) return send('','text/plain',404);
      const route = path.slice((nonce+'/api').length);
      if (route.endsWith('/events')) { res.writeHead(200,{'content-type':'text/event-stream'}); res.write(': ready\n\n'); return; }
      if (route === '/companies') {
        assert.equal(native, false, 'Native configuration must stop before provisioning');
        assert.equal(company, undefined, 'Unexpected second workspace');
        company=JSON.parse(body);
      }
      if (route.startsWith('/system/model-profiles')) {
        const input = JSON.parse(body);
        if (mode === 'catalog') {
          assert.equal(route, '/system/model-profiles');
          assert.equal(input.providerId,'qwen-token-plan-individual-cn');
          assert.equal(input.baseURL,'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1');
        } else if (native) {
          const google = input.providerId === 'google';
          assert.equal(input.baseURL, google ? 'https://generativelanguage.googleapis.com/v1beta' : 'https://api.anthropic.com/v1');
          if (!route.endsWith('/discover')) assert.equal(input.modelId, input.providerId + '-demo');
          // Only the test proxy routes discovery to loopback. Save the original preset URL.
          if (route.endsWith('/discover')) body = JSON.stringify({ ...input, baseURL:origin + new URL(input.baseURL).pathname });
        } else if (!input.baseURL.startsWith(origin+'/')) throw Error('Unexpected external endpoint');
      }
      const upstream = await fetch(apiUrl+route,{method:req.method,headers:{
        'content-type':'application/json','x-aotui-local-token':token},body:body||undefined});
      if (mode === 'receipt' && route.endsWith('/chief/messages') && req.method === 'POST') {
        assert.ok(upstream.ok);
        const reply = await upstream.json();
        receipts.push({ route, key: JSON.parse(body).operationKey, id: reply.message.messageId });
        if (receipts.length === 1) return send('{"error":{"code":"HOST_UNAVAILABLE","message":"lost receipt"}}','application/json',503);
        return send(JSON.stringify(reply),'application/json');
      }
      if (mode === 'resume' && route === '/companies') {
        assert.ok(upstream.ok);
        await upstream.text();
        return send('{"error":{"code":"HOST_UNAVAILABLE","message":"lost response"}}','application/json',503);
      }
      send(await upstream.text(),'application/json',upstream.status);
    } catch (error) { result.resolve({error:String(error)}); res.destroy(); }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const chrome=spawn(browser,['--headless','--disable-background-networking','--disable-gpu','--no-first-run',
    '--user-data-dir='+join(dir,'browser'),origin+nonce],{stdio:'ignore'});
  const closed=once(chrome,'exit');
  try {
    const {error, first, second, visibleId}=await Promise.race([result.promise,closed.then(()=>({error:'Chrome exited'}))]);
    assert.ifError(error);
    if (mode === 'catalog') {
      const profiles = await readProfiles();
      assert.equal(profiles.length,1);
      assert.equal(profiles[0].modelId,first);
      assert.equal(profiles[0].providerId,'qwen-token-plan-individual-cn');
      assert.equal(company.modelProfileId,profiles[0].profileId);
      assert.deepEqual(traffic,[]);
      return;
    }
    if (native) {
      assert.equal(company, undefined);
      assert.deepEqual(traffic, [
        'GET /v1/models?limit=1000', 'GET /v1/models?limit=1000&after_id=first',
        'GET /v1beta/models?pageSize=1000', 'GET /v1beta/models?pageSize=1000&pageToken=page%2B2',
      ]);
      const profiles = await readProfiles();
      assert.equal(profiles.length, 2);
      for (const id of providers) {
        const profile = profiles.find(p => p.providerId === id);
        assert.ok(profile);
        assert.equal(profile.status, 'valid');
        assert.equal(profile.modelId, id + '-demo');
        assert.equal(profile.baseURL, id === 'google' ? 'https://generativelanguage.googleapis.com/v1beta' : 'https://api.anthropic.com/v1');
        assert.equal(profile.configurationRevision, id === 'google' ? 2 : 1);
        if (id === 'google') assert.equal(profile.label, 'Updated Gemini');
      }
      return;
    }
    assert.equal(company.modelProfileId,first);
    assert.equal(company.name, 'SuperAgent');
    assert.ok(!('initialSetup' in company));
    if (mode === 'receipt') {
      assert.equal(receipts.length,2);
      assert.ok(receipts[0].id && receipts[0].key);
      assert.deepEqual(receipts[1],receipts[0]);
      assert.equal(visibleId, receipts[0].id);
      const history = await fetch(apiUrl + receipts[0].route, { headers: { 'x-aotui-local-token':token } });
      assert.equal(history.status,200);
      assert.deepEqual((await history.json()).items.map(item => item.messageId), [visibleId]);
      return;
    }
    if (mode === 'single' || mode === 'resume') {
      assert.ok(!('roleModelProfileIds' in company));
      assert.deepEqual(traffic,['GET /mock/models','GET /refusal/models']);
      return;
    }
    assert.deepEqual(company.roleModelProfileIds,{companyHead:second,orgDesignHead:second});
    assert.deepEqual(traffic,['GET /mock/models','GET /refusal/models','GET /mock/models']);
  } finally {
    chrome.kill('SIGTERM');
    await closed;
    server.closeAllConnections();
    server.close();
  }
});
