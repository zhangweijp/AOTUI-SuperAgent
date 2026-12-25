import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createSkillMarket } from '../src/agent/skill-market.mjs';

const sha = 'a'.repeat(40);
const repo = { owner: 'fixture', repo: 'skills', revision: sha, directory: 'catalog' };
const indexUrl = 'https://api.github.com/repos/fixture/skills/git/trees/' + sha + '?recursive=1';
const raw = 'https://raw.githubusercontent.com/fixture/skills/' + sha + '/catalog/';
const subject = { tenantId: 'tenant-1', agentId: 'reader', sessionId: 'session-1', isCurrent: () => true };
const header = (id, description, body = 'Read the example. Then review the document.') =>
  '---\nname: ' + id + '\ndescription: ' + description + '\n---\n\n' + body + '\n';

function blob(path, body, mode = '100644') {
  const bytes = Buffer.from(body);
  return { path: 'catalog/' + path, mode, type: 'blob', size: bytes.length,
    sha: createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex') };
}

function fixture(t, extraFiles = {}) {
  const files = {
    'brief-review/SKILL.md': header('brief-review', '"Coauthor a product plan and review the scope."'),
    'brief-review/examples/brief.md': 'An outline for the review.\n',
    'writing/SKILL.md': header('writing', '>\n  A technical documentation\n  and editing workflow.\ncompatibility: Plain-text project files'),
    ...extraFiles,
  };
  const rows = Object.entries(files).map(([path, body]) => blob(path, body));
  const calls = [];
  let now = 17000;
  let intercept;
  const market = createSkillMarket({ repositories: [repo], now: () => now, fetch: async (url, options) => {
    calls.push({ url, options });
    if (intercept) {
      const result = await intercept(url, options);
      if (result !== undefined) return result;
    }
    if (url === indexUrl) return Response.json({ sha, truncated: false, tree: rows });
    if (url.startsWith(raw) && Object.hasOwn(files, url.slice(raw.length)))
      return new Response(files[url.slice(raw.length)]);
    return new Response(null, { status: 404 });
  } });
  t.after(() => market.close());
  return { files, rows, calls, market, setTime: value => { now = value; }, getTime: () => now,
    mock: fn => { intercept = fn; } };
}

test('searches a pinned public repository, reads useful comparison data and installs the selected file set', async t => {
  const { files, calls, market } = fixture(t);
  const indexed = await market.search(subject, { query: '', limit: 1 });
  assert.equal(indexed.complete, true);
  assert.equal(indexed.total, 2);
  assert.equal(indexed.next_offset, 1);
  const first = indexed.items[0];
  assert.equal(first.id, 'brief-review');
  assert.equal(first.origin, 'github.com/fixture/skills/catalog');
  assert.equal(first.version, sha);
  assert.equal(first.files_count, 2);
  assert.equal(first.description, 'Coauthor a product plan and review the scope.');
  assert.equal(first.compatibility, null);
  const next = await market.search(subject, { query: '', limit: 1, offset: indexed.next_offset });
  assert.equal(next.next_offset, null);
  assert.equal(next.items[0].description, 'A technical documentation and editing workflow.');
  assert.equal(next.items[0].compatibility, 'Plain-text project files');
  // Search by an actual description from the catalog. The search text stays local.
  const query = await market.search(subject, { query: 'coauthor private-regression-marker' });
  assert.deepEqual(query.items.map(row => row.id), ['brief-review']);
  assert.equal(calls.filter(({ url }) => url === indexUrl).length, 1);
  assert.ok(calls.every(({ url, options }) => !url.includes('private-regression-marker') &&
    options.credentials === 'omit' && !new Headers(options.headers).has('authorization') && options.redirect === 'error'));

  const installed = await market.resolvePackage(subject, first.candidate_ref);
  assert.deepEqual(installed.files, { 'SKILL.md': files['brief-review/SKILL.md'],
    'examples/brief.md': files['brief-review/examples/brief.md'] });
  assert.equal(installed.slug, 'brief-review');
  assert.equal(installed.origin, first.origin);
  assert.equal(installed.version, first.version);
  assert.equal(installed.digest, createHash('sha256').update(JSON.stringify(Object.entries(installed.files))).digest('hex'));
  assert.equal(calls.filter(({ url }) => url === raw + 'brief-review/SKILL.md').length, 2);
  assert.equal((await market.resolvePackage(subject, next.items[0].candidate_ref)).slug, 'writing');
});

test('excludes whole packages with executable, linked, binary, oversized or unsafe members', async t => {
  const ids = ['script', 'executable', 'linked', 'binary', 'large', 'escape', 'submodule', 'direct-link'];
  const extra = Object.fromEntries(ids.map(id => [id + '/SKILL.md', header(id, 'Should be rejected.')]));
  const { rows, calls, market } = fixture(t, extra);
  rows.push(
    blob('script/scripts/run.py', 'print("fixture")'),
    blob('executable/run.md', '# Execute', '100755'),
    blob('linked/example.md', '../somewhere', '120000'),
    blob('binary/example.pdf', '%PDF'),
    blob('large/huge.txt', 'x'.repeat(128 * 1024 + 1)),
    blob('escape/../example.md', '# Bad path'),
    { path: 'catalog/submodule/embedded', mode: '160000', type: 'commit', sha },
    { path: 'catalog/direct-link', mode: '120000', type: 'blob', size: 5, sha },
  );
  const result = await market.search(subject, { limit: 20 });
  assert.deepEqual(result.items.map(row => row.id), ['brief-review', 'writing']);
  assert.equal(result.complete, true);
  assert.ok(calls.every(({ url }) => url === indexUrl || /^https:\/\/raw\.githubusercontent\.com\/fixture\/skills\/a+\/catalog\/(brief-review|writing)\/SKILL\.md$/.test(url)));
});

test('binds candidate references to the original tenant, agent and session and expires them at the deadline', async t => {
  const { calls, market, getTime, setTime } = fixture(t);
  const { items: [item] } = await market.search(subject, { query: 'brief', limit: 1 });
  const afterSearch = calls.length;
  for (const change of [{ tenantId: 'another-tenant' }, { agentId: 'another-agent' }, { sessionId: 'another-session' }]) {
    await assert.rejects(market.resolvePackage({ ...subject, ...change }, item.candidate_ref), { code: 'SKILL_REFERENCE_STALE' });
  }
  await assert.rejects(market.resolvePackage(subject, 'https://example.invalid/payload'), { code: 'SKILL_REFERENCE_STALE' });
  setTime(getTime() + 10 * 60 * 1000);
  await assert.rejects(market.resolvePackage(subject, item.candidate_ref), { code: 'SKILL_REFERENCE_STALE' });
  assert.equal(calls.length, afterSearch);
  const { items: [fresh] } = await market.search(subject, { query: 'brief', limit: 1 });
  assert.notEqual(fresh.candidate_ref, item.candidate_ref);
  assert.equal((await market.resolvePackage(subject, fresh.candidate_ref)).slug, 'brief-review');
});

test('rejects changed bytes, oversized streams and revoked authorization before returning a package', async t => {
  const { files, market, mock } = fixture(t);
  let active = true;
  const current = { ...subject, isCurrent: () => active };
  const { items: [item] } = await market.search(current, { query: 'brief', limit: 1 });
  mock(url => url.endsWith('/brief.md') ? new Response(files['brief-review/examples/brief.md'].replace('outline', 'drawing')) : undefined);
  await assert.rejects(market.resolvePackage(current, item.candidate_ref), { code: 'SKILL_PACKAGE_INVALID' });
  mock(url => url.endsWith('/brief.md') ? new Response('a'.repeat(128 * 1024)) : undefined);
  await assert.rejects(market.resolvePackage(current, item.candidate_ref), { code: 'SKILL_PACKAGE_INVALID' });
  mock(url => {
    if (url.endsWith('/brief.md')) active = false;
  });
  await assert.rejects(market.resolvePackage(current, item.candidate_ref), { code: 'SKILL_MARKET_UNAUTHORIZED' });
  await assert.rejects(market.search(current, {}), { code: 'SKILL_MARKET_UNAUTHORIZED' });
});

test('a cancelled install discards a valid file delivered after cancellation', async t => {
  const { market, mock } = fixture(t);
  const { items: [item] } = await market.search(subject, { query: 'brief', limit: 1 });
  const cancel = new AbortController();
  let transport;
  mock((_url, options) => {
    transport = options.signal;
    cancel.abort();
    return undefined;
  });
  await assert.rejects(market.resolvePackage(subject, item.candidate_ref, cancel.signal), { code: 'SKILL_MARKET_CANCELLED' });
  assert.equal(transport.aborted, true);
});

test('rejects unpinned repositories and invalid search input', async t => {
  for (const repository of [{ ...repo, revision: 'main' }, { ...repo, owner: 'https://example.org' },
    { ...repo, directory: '../outside' }]) assert.throws(() => createSkillMarket({ repositories: [repository] }), TypeError);
  const { calls, market } = fixture(t);
  for (const input of [{ query: 'show\x00secrets' }, { query: 'x'.repeat(801) }, { limit: 0 }, { limit: 21 }, { offset: -1 }, null])
    await assert.rejects(market.search(subject, input), { code: 'SKILL_MARKET_INVALID_QUERY' });
  assert.equal(calls.length, 0);
});

function registry(t, market='skillhub') {
  const calls=[];
  const tencent=market==='skillhub';
  const base=tencent?'https://api.skillhub.cn':'https://clawhub.ai';
  const slug='weekly-report-pro', version='1.0.0', owner='team-a';
  const namespace={handle:owner,canonicalName:'@'+owner+'/'+slug};
  const row={slug,version:tencent?version:null,namespace,labels:{requires_api_key:'false'},
    description_zh:'撰写周报',ownerHandle:owner,install:{kind:'clawhub'}};
  const detail={skill:{slug},namespace:{...namespace},owner:{handle:owner},latestVersion:{version}};
  const body=header('每周总结','撰写一份周报');
  const files=[{path:'SKILL.md',size:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex')}];
  const manifest={files,version};
  let intercept;
  const api=createSkillMarket({fetch:async(url,options)=>{
    const u=new URL(url);
    calls.push({u,options});
    if (intercept) {
      const replacement=intercept(u);
      if (replacement) return replacement;
    }
    if (u.origin!==base) return new Response(body);
    if (u.pathname==='/api/skills') return Response.json({code:0,data:{total:2,skills:[row,{...row,labels:{pricing_type:'alipay'}}]}});
    if (u.pathname==='/api/v1/search') return Response.json({results:[row]});
    if (u.pathname.endsWith('/file')) return tencent
      ? new Response(null,{status:302,headers:{location:'https://skillhub-1388575217.cos.accelerate.myqcloud.com/demo'}})
      : new Response(body);
    if (u.pathname.endsWith(slug)) return Response.json(detail);
    return Response.json(tencent?manifest:{version:manifest});
  }});
  t.after(()=>api.close());
  const search=()=>api.search(subject,{query:'周报',...(tencent?{}:{market})});
  return {api,calls,detail,search,manifest,files,body,mock(fn){intercept=fn;}};
}

for(const provider of ['skillhub','clawhub']){
  test(provider+' pins publisher, verifies version and text, accepts a localized display name',async t=>{
    const {api,search,calls,body}=registry(t,provider);
    const results=await search();
    assert.equal(results.items.length,1);
    const [candidate]=results.items;
    assert.equal(candidate.version,'1.0.0');
    assert.equal(candidate.market,provider);
    const before=calls.length;
    assert.notEqual((await search()).items[0].candidate_ref,candidate.candidate_ref);
    assert.equal(calls.length,before);
    const pack=await api.resolvePackage(subject,candidate.candidate_ref);
    assert.equal(pack.slug,'weekly-report-pro');
    assert.equal(pack.origin,candidate.origin);
    assert.equal(pack.files['SKILL.md'],body);
    assert.equal(pack.description,'撰写一份周报');
    const downloads=calls.filter(({u})=>u.pathname.endsWith('/file')).length;
    const second=await api.resolvePackage(subject,candidate.candidate_ref,undefined,
      (origin,id,version)=>origin===pack.origin && id===pack.slug && version===pack.version ? pack.files : null);
    assert.equal(second.digest,pack.digest);
    assert.equal(calls.filter(({u})=>u.pathname.endsWith('/file')).length,downloads);
    const isTencent=provider==='skillhub';
    assert.equal(calls[0].u.searchParams.get(isTencent?'keyword':'q'),'周报');
    for(const {u,options} of calls) {
      assert.ok((isTencent?['api.skillhub.cn','skillhub-1388575217.cos.accelerate.myqcloud.com']:['clawhub.ai']).includes(u.host));
      if (u.pathname.startsWith('/api/v1/skills/')) assert.equal(u.searchParams.get(isTencent?'namespace':'ownerHandle'),'team-a');
      assert.equal(options.credentials,'omit');
      assert.equal(new Headers(options.headers).has('authorization'),false);
      assert.equal(u.href.includes('tenant-1'),false);
    }
  });
  test(provider+' rejects substituted owner, changed version, incomplete or changed contents',async t=>{
    const {api,search,detail,manifest,files}=registry(t,provider);
    const [item]=(await search()).items;
    const resolve=()=>api.resolvePackage(subject,item.candidate_ref);
    detail.latestVersion.version='2.0.0';
    await assert.rejects(resolve,{code:'SKILL_REFERENCE_STALE'});
    detail.latestVersion.version='1.0.0';
    const saved=structuredClone(detail);
    detail.namespace.canonicalName='@other/weekly-report-pro';
    detail.owner.handle='other';
    await assert.rejects(resolve,{code:'SKILL_REFERENCE_STALE'});
    Object.assign(detail,saved);
    manifest.security={status:'suspicious'};
    await assert.rejects(resolve,{code:'SKILL_PACKAGE_INVALID'});
    delete manifest.security;
    files.push({...files[0],path:'run.py'});
    await assert.rejects(resolve,{code:'SKILL_PACKAGE_INVALID'});
    files.pop();
    files[0].sha256='0'.repeat(64);
    await assert.rejects(resolve,{code:'SKILL_PACKAGE_INVALID'});
  });
}

test('SkillHub refuses unexpected redirects, paid details and unsafe search queries',async t=>{
  const {api,search,calls,detail,mock}=registry(t);
  for (const input of [{query:'x',market:'github'},{query:'https://local.test'},{query:'/private/dir'},{query:'sk-sample-secret-key'}])
    await assert.rejects(api.search(subject,input),{code:'SKILL_MARKET_INVALID_QUERY'});
  assert.equal(calls.length,0);
  const [item]=(await search()).items;
  detail.skill.labels={pricing_type:'paid'};
  await assert.rejects(api.resolvePackage(subject,item.candidate_ref),{code:'SKILL_PACKAGE_INVALID'});
  delete detail.skill.labels;
  mock(u=>u.pathname.endsWith('/file')?new Response(null,{status:302,headers:{location:'https://unexpected.invalid/key'}}):undefined);
  await assert.rejects(api.resolvePackage(subject,item.candidate_ref),{code:'SKILL_PACKAGE_INVALID'});
  assert.ok(!calls.some(({u})=>u.host==='unexpected.invalid'));
});

test('zero matches explain short keyword retries without automatically sharing the query with another market',async t=>{
  const {api,calls,mock}=registry(t);
  mock(()=>Response.json({code:0,data:{total:0,skills:[]}}));
  const result=await api.search(subject,{query:'AI product market research competitive analysis SaaS pricing'});
  assert.deepEqual(result.items,[]);
  assert.equal(result.complete,true);
  assert.match(result.hint,/short generic capability/);
  assert.match(result.hint,/clawhub/);
  assert.equal(calls.length,1);
  assert.equal(calls[0].u.host,'api.skillhub.cn');
});

test('a registry failure never forwards the query to another market, and rate limits apply to subsequent searches',async t=>{
  const {search,mock,calls}=registry(t);
  mock(()=>new Response(null,{status:429,headers:{'retry-after':'60'}}));
  for(let i=0;i<2;i++)await assert.rejects(search(),{code:'SKILL_MARKET_RATE_LIMIT'});
  assert.equal(calls.length,1);
  assert.equal(calls[0].u.host,'api.skillhub.cn');
});
