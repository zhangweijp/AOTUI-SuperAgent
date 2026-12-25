import { createHash, randomBytes } from 'node:crypto';

const entryFile = 'SKILL.md';
const maxIndexBytes = 2 * 1024 * 1024;
const maxFileBytes = 128 * 1024;
const maxPackageBytes = 256 * 1024;
const maxFiles = 24;
const maxPackages = 256;
const candidateTtlMs = 10 * 60 * 1000;
const incompleteCatalogTtlMs = 60 * 1000;
const maxCandidates = 1024;
const maxPage = 20;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const shaPattern = /^[0-9a-f]{40}$/;
const decoder = new TextDecoder('utf-8', { fatal: true });

const messages = {
  SKILL_MARKET_UNAUTHORIZED: 'The current agent cannot access this skill candidate.',
  SKILL_MARKET_INVALID_QUERY: 'Choose a short search query and a valid page.',
  SKILL_MARKET_UNAVAILABLE: 'The public skill source is unavailable.',
  SKILL_MARKET_RATE_LIMIT: 'The public skill source is busy. Try again later.',
  SKILL_MARKET_CANCELLED: 'The skill request was cancelled.',
  SKILL_REFERENCE_STALE: 'Search again to select a current skill candidate.',
  SKILL_PACKAGE_INVALID: 'The public skill package failed text or integrity checks.',
};

function failure(code) {
  return Object.assign(new Error(messages[code]), { code });
}

function compareFiles([left], [right]) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function safePath(path) {
  return typeof path === 'string' && path.length <= 240 &&
    path.split('/').every(segment => /^[a-zA-Z0-9_.-]{1,100}$/.test(segment) &&
      !['.', '..', '.git'].includes(segment.toLowerCase()) && !segment.endsWith('.'));
}

function repository({ owner, repo, revision, directory = 'skills' } = {}) {
  if (typeof owner !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(owner) ||
      typeof repo !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/.test(repo) ||
      typeof revision !== 'string' || !shaPattern.test(revision) || !safePath(directory)) {
    throw new TypeError('Choose an explicit public GitHub repository, commit and skill directory.');
  }
  const name = owner.toLowerCase() + '/' + repo.toLowerCase();
  const origin = 'github.com/' + name + (directory === 'skills' ? '' : '/' + directory);
  if (origin.length > 240) throw new TypeError('The public skill repository path is too long.');
  return { name, revision, directory, origin };
}

function packageFrom(source, entry) {
  return { ...entry, source, files: [...entry.files].sort(compareFiles) };
}

function parseIndex(data, source) {
  if (!data || data.sha !== source.revision || data.truncated !== false || !Array.isArray(data.tree))
    throw failure('SKILL_MARKET_UNAVAILABLE');
  const prefix = source.directory + '/';
  const groups = new Map();
  for (const row of data.tree) {
    if (typeof row?.path !== 'string' || !row.path.startsWith(prefix)) continue;
    const relative = row.path.slice(prefix.length);
    const slash = relative.indexOf('/');
    const id = slash < 0 ? relative : relative.slice(0, slash);
    if (!slugPattern.test(id) || id.length > 80) continue;
    if (!groups.has(id)) {
      if (groups.size >= maxPackages) throw failure('SKILL_MARKET_UNAVAILABLE');
      groups.set(id, { id, files: new Map(), totalBytes: 0, invalid: false });
    }
    const group = groups.get(id);
    if (group.invalid) continue;
    if (row.type === 'tree' && row.mode === '040000') continue;
    const path = slash < 0 ? '' : relative.slice(slash + 1);
    if (row.type !== 'blob' || row.mode !== '100644' || !safePath(path) ||
        !(/\.m(?:d|arkdown)$|\.txt$/i.test(path) || /^(LICENSE|NOTICE|COPYING)$/i.test(path)) ||
        !Number.isSafeInteger(row.size) || row.size < 0 || row.size > maxFileBytes ||
        typeof row.sha !== 'string' || !shaPattern.test(row.sha) || group.files.has(path) ||
        group.files.size >= maxFiles || group.totalBytes + row.size > maxPackageBytes) {
      group.invalid = true;
      continue;
    }
    group.files.set(path, [path, row.size, row.sha]);
    group.totalBytes += row.size;
  }
  return [...groups.values()].filter(group => !group.invalid && group.files.has(entryFile)).map(group => {
    return packageFrom(source, { id: group.id, files: group.files.values() });
  });
}

function requireAccess(subject, signal, originalScope) {
  if (signal?.aborted) throw failure('SKILL_MARKET_CANCELLED');
  if (!subject || ![subject.tenantId, subject.agentId, subject.sessionId].every(
    id => typeof id === 'string' && id.length > 0 && id.length <= 512) ||
      typeof subject.isCurrent !== 'function') {
    throw failure('SKILL_MARKET_UNAUTHORIZED');
  }
  const scope = JSON.stringify([subject.tenantId, subject.agentId, subject.sessionId]);
  let current;
  try { current = subject.isCurrent() === true; } catch { current = false; }
  if (!current || (originalScope !== undefined && originalScope !== scope)) throw failure('SKILL_MARKET_UNAUTHORIZED');
  return scope;
}

function decodeText(bytes) {
  try {
    const body = decoder.decode(bytes);
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(body)) throw failure('SKILL_PACKAGE_INVALID');
    return body;
  } catch {
    throw failure('SKILL_PACKAGE_INVALID');
  }
}

function normalize(text) {
  return text.normalize('NFKC').toLowerCase();
}

function score(entry, words, description) {
  const name = entry.id + ' ' + entry.id.replaceAll('-', ' ');
  const metadata = normalize([description, entry.keywords, entry.source.name].filter(Boolean).join(' '));
  return words.reduce((sum, word) => sum + (name.includes(word) ? 3 : metadata.includes(word) ? 1 : 0), 0);
}

function headerText(header, key) {
  const value = new RegExp('^' + key + ':[ \\t]*([^\\r\\n]*(?:\\r?\\n[ \\t]+[^\\r\\n]+)*)', 'm').exec(header)?.[1];
  return value?.replace(/^[>|][+-]?\d?\s*/, '').trim().replace(/^(['"])([\s\S]*)\1$/, '$2')
    .replace(/\s+/g, ' ').slice(0, 360).toWellFormed() || null;
}

function readMetadata(body, id, registry = false) {
  const frontmatter = /^---\r?\n([\s\S]{1,4096}?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(body);
  if (!frontmatter || !body.slice(frontmatter[0].length).trim()) throw failure('SKILL_PACKAGE_INVALID');
  const header = frontmatter[1];
  // Registry coordinates, never a display name, determine the installation key.
  const name = registry ? headerText(header, 'name') : header.match(/^name:[ \t]*['"]?([a-z0-9-]+)['"]?[ \t]*$/m)?.[1];
  const description = headerText(header, 'description');
  if (!name || (!registry && name !== id) || !description) throw failure('SKILL_PACKAGE_INVALID');
  return { description, compatibility: headerText(header, 'compatibility') };
}

async function readBounded(response, maxBytes, signal) {
  if (!response?.ok || response.redirected || !response.body) {
    void response?.body?.cancel().catch(() => {});
    const code = response?.status === 429 || response?.headers?.get('x-ratelimit-remaining') === '0'
      ? 'SKILL_MARKET_RATE_LIMIT' : 'SKILL_MARKET_UNAVAILABLE';
    throw failure(code);
  }
  if (Number(response.headers.get('content-length')) > maxBytes) {
    void response.body.cancel().catch(() => {});
    throw failure('SKILL_PACKAGE_INVALID');
  }
  const stream = response.body.getReader();
  const cancel = () => void stream.cancel().catch(() => {});
  signal.addEventListener('abort', cancel, { once: true });
  let done = false;
  let size = 0;
  const chunks = [];
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = await stream.read();
      signal.throwIfAborted();
      if (chunk.done) {
        done = true;
        return Buffer.concat(chunks, size);
      }
      size += chunk.value.byteLength;
      if (size > maxBytes) throw failure('SKILL_PACKAGE_INVALID');
      chunks.push(chunk.value);
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!done) cancel();
    stream.releaseLock();
  }
}

// Repository configuration is supplied by the trusted Host, independently of model tool arguments.
export function createSkillMarket({ fetch: request = globalThis.fetch, now = () => performance.now(), repositories } = {}) {
  if ((repositories !== undefined && (!Array.isArray(repositories) || !repositories.length || repositories.length > 4)) ||
      typeof request !== 'function' || typeof now !== 'function') throw new TypeError('Invalid skill market configuration.');
  const sources = repositories?.map(repository) ?? [];
  if (new Set(sources.map(source => [source.origin, source.revision].join('@'))).size !== sources.length)
    throw new TypeError('Duplicate public skill repository version.');
  const stop = new AbortController();
  const candidates = new Map();
  const details = new Map();
  let catalog;
  let expiresAt = 0;
  let downloads = 0;
  let requestWindow = 0;
  let count = 0;
  const cooldown = new Map();
  const searches = new Map();

  async function download(url, limit, signal, accept, timeoutMs, allowTencentFile = false) {
    const time = now();
    if (time < requestWindow || time - requestWindow >= 60_000) {
      requestWindow = time;
      count = 0;
    }
    const host = new URL(url).host;
    if (time < cooldown.get(host) || count >= 80) throw failure('SKILL_MARKET_RATE_LIMIT');
    ++count;
    const active = AbortSignal.any([stop.signal, AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
    try {
      active.throwIfAborted();
      const init = { method: 'GET', credentials: 'omit', redirect: 'error', signal: active,
        headers: { accept, 'user-agent': 'AOTUI-SuperAgent-Skill-Market' } };
      let response = await request(url, allowTencentFile ? { ...init, redirect:'manual' } : init);
      if (allowTencentFile && response.status === 302) {
        void response.body?.cancel().catch(() => {});
        const target = new URL(response.headers.get('location'));
        if (target.origin !== 'https://skillhub-1388575217.cos.accelerate.myqcloud.com' ||
            target.username || target.password) throw failure('SKILL_PACKAGE_INVALID');
        response = await request(target.href, init);
      }
      if (response.status === 429) {
        const seconds = Number(response.headers.get('retry-after'));
        cooldown.set(host, now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000);
      }
      return await readBounded(response, limit, active);
    } catch (error) {
      if (stop.signal.aborted || signal?.aborted) throw failure('SKILL_MARKET_CANCELLED');
      if (error?.code === 'SKILL_MARKET_RATE_LIMIT' || error?.code === 'SKILL_PACKAGE_INVALID') throw error;
      throw failure('SKILL_MARKET_UNAVAILABLE');
    }
  }

  async function registryJson(url, signal) {
    const body = await download(url, maxIndexBytes, signal, 'application/json', 7000);
    try { return JSON.parse(decoder.decode(body)); }
    catch { throw failure('SKILL_MARKET_UNAVAILABLE'); }
  }

  const coordinate = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_.-]{0,99}$/i.test(value);
  const versionOK = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,99}$/.test(value);
  const text = value => typeof value === 'string' ? value.replace(/[\x00-\x1f<>]/g,' ').trim().slice(0,360).toWellFormed() : '';
  const paid = labels => labels?.pricing_type != null && labels.pricing_type !== 'free';
  const blocked = detail => detail?.moderation?.isMalwareBlocked || detail?.moderation?.isSuspicious ||
    ['malicious','suspicious','blocked'].includes(detail?.moderation?.verdict) ||
    Object.values(detail?.securityReports ?? {}).some(report =>
      ['malicious','suspicious','blocked','risk'].includes(report?.status));

  function endpoint({market,id,owner}, resource='', extra={}) {
    const tencent = market === 'skillhub';
    const base = tencent ? 'https://api.skillhub.cn' : 'https://clawhub.ai';
    const params = tencent ? { namespace:owner } : { ownerHandle:owner };
    return base+'/api/v1/skills/'+id+resource+'?'+new URLSearchParams({...params,...extra});
  }

  function verifyDetail(entry, detail) {
    const {market,id,owner,version} = entry;
    const sameOwner = market === 'skillhub'
      ? detail?.namespace?.canonicalName === '@'+owner+'/'+id
      : detail?.owner?.handle === owner;
    if (!sameOwner || detail?.skill?.slug !== id || detail.latestVersion?.version !== version)
      throw failure('SKILL_REFERENCE_STALE');
    if (paid(detail.skill.labels) || blocked(detail)) throw failure('SKILL_PACKAGE_INVALID');
  }

  async function findEntry(market, row, signal) {
    const tencent = market === 'skillhub';
    const id = row?.slug, owner = tencent ? row?.namespace?.handle : row?.ownerHandle;
    if (!coordinate(id) || !coordinate(owner) || id !== id.toLowerCase() || paid(row.labels)) return;
    const entry = { market,id,owner,version:row.version };
    if (tencent) {
      if (row.namespace.canonicalName !== '@'+owner+'/'+id) return;
    } else {
      if (row.install?.kind !== 'clawhub' || row.native?.skill?.isSuspicious) return;
      // Search often returns a null version. Bind the exact published version before offering it.
      const detail = await registryJson(endpoint(entry), signal);
      entry.version ??= detail?.latestVersion?.version;
      verifyDetail(entry, detail);
    }
    if (!versionOK(entry.version)) return;
    const origin = (tencent ? 'skillhub.cn/@' : 'clawhub.ai/')+owner;
    return { ...entry, origin, description:text(row.description_zh || row.summary || row.description || row.name || row.displayName) || id,
      requires_api_key:row.labels?.requires_api_key == null ? null : String(row.labels.requires_api_key)==='true',
      source_url:tencent ? 'https://skillhub.cn/skills/'+owner+'/'+id : 'https://clawhub.ai/'+owner+'/skills/'+id };
  }

  async function searchRegistry(subject, scope, market, query, limit, offset, signal) {
    // Only the chosen service sees the query. Do not expose URLs, raw messages or credential-shaped input.
    if (!['skillhub','clawhub'].includes(market) || !query || query.length>120 ||
        /[\\/:@?&=#]|\b(?:sk-|ghp_|github_pat_|bearer\s|AKIA)[\w-]{6,}/i.test(query))
      throw failure('SKILL_MARKET_INVALID_QUERY');
    const key = createHash('sha256').update(JSON.stringify([scope,market,query,limit,offset])).digest('hex');
    let page = searches.get(key);
    const fresh = () => {
      if (stop.signal.aborted) throw failure('SKILL_MARKET_CANCELLED');
      requireAccess(subject,signal,scope);
    };
    if (!page || page.until <= now()) {
      const tencent = market === 'skillhub';
      const start = tencent ? Math.floor(offset/limit)*limit : 0;
      const budget = AbortSignal.any([stop.signal,AbortSignal.timeout(14000),...(signal?[signal]:[])]);
      const url = tencent
        ? 'https://api.skillhub.cn/api/skills?'+new URLSearchParams({keyword:query,sortBy:'score',pageSize:limit,page:1+start/limit})
        : 'https://clawhub.ai/api/v1/search?'+new URLSearchParams({q:query,limit:offset+limit+1,nonSuspiciousOnly:true});
      const result = await registryJson(url,budget);
      fresh();
      const rows = tencent ? result?.data?.skills : result?.results;
      if (!Array.isArray(rows) || (tencent && result.code !== 0)) throw failure('SKILL_MARKET_UNAVAILABLE');
      const chosen = rows.slice(offset-start,offset-start+limit);
      const total = tencent && Number.isSafeInteger(result.data.total) ? result.data.total : rows.length;
      const entries = [];
      let complete = true;
      for (let i=0;i<chosen.length;i+=3) {
        fresh();
        const outcomes = await Promise.allSettled(chosen.slice(i,i+3).map(row => findEntry(market,row,budget)));
        for (const outcome of outcomes) {
          if (outcome.status==='fulfilled') {
            if (outcome.value) entries.push(outcome.value);
          } else {
            if (outcome.reason?.code==='SKILL_MARKET_RATE_LIMIT') throw outcome.reason;
            complete = false;
          }
        }
      }
      fresh();
      const next = offset + chosen.length;
      page = {entries,complete,total,next_offset:chosen.length && next<total && next<=maxPackages ? next : null,until:now()+60000};
      if (searches.size >= 100) searches.delete(searches.keys().next().value);
      searches.set(key,page);
    }
    fresh();
    return {items:page.entries.map(entry=>({...entry,candidate_ref:issueCandidate({...entry},scope)})),
      total:page.total,offset,next_offset:page.next_offset,complete:page.complete,
      ...(page.complete && page.total === 0 && offset === 0 && {
        hint: 'No matches for this query on '+market+'. Retry with one short generic capability at a time, in English or Chinese. '+
          'You can also explicitly select market="'+(market==='skillhub'?'clawhub':'skillhub')+'". Never send private context.',
      })};
  }

  async function fetchRegistryPackage(entry, check, signal, reuse) {
    const {market,id,version,origin} = entry;
    const tencent = market==='skillhub';
    const budget = AbortSignal.any([stop.signal,AbortSignal.timeout(30000),...(signal?[signal]:[])]);
    const detail = await registryJson(endpoint(entry),budget);
    check();
    verifyDetail(entry,detail);
    const listing = await registryJson(tencent ? endpoint(entry,'/files',{version}) :
      endpoint(entry,'/versions/'+version),budget);
    check();
    const manifest = tencent ? listing : listing?.version;
    if (manifest?.version !== version || !Array.isArray(manifest.files) || manifest.files.length>maxFiles ||
        ['malicious','suspicious','blocked'].includes(manifest.security?.status)) throw failure('SKILL_PACKAGE_INVALID');
    const names = new Set();
    let total = 0;
    for (const file of manifest.files) {
      const {path,size,sha256} = file ?? {};
      if (!safePath(path) || names.has(path.toLowerCase()) ||
          !(/\.m(?:d|arkdown)$|\.txt$/i.test(path) || /^(LICENSE|NOTICE|COPYING)$/i.test(path)) ||
          !Number.isSafeInteger(size) || size < 0 || size > maxFileBytes || (total+=size)>maxPackageBytes ||
          typeof sha256!=='string' || !/^[0-9a-f]{64}$/.test(sha256)) throw failure('SKILL_PACKAGE_INVALID');
      names.add(path.toLowerCase());
    }
    if (!manifest.files.some(file=>file.path===entryFile)) throw failure('SKILL_PACKAGE_INVALID');
    // Revalidate the publisher and the current manifest even on a local hit.
    // Only matching, previously verified file bytes can replace downloads.
    const cached = reuse?.(origin,id,version);
    const entries = [];
    for (const {path,size,sha256} of manifest.files) {
      check();
      const raw = cached && Object.hasOwn(cached,path)
        ? Buffer.from(cached[path])
        : await download(endpoint(entry,'/file',{version,path}),size,budget,'text/plain',8000,tencent);
      check();
      if (raw.length!==size || createHash('sha256').update(raw).digest('hex')!==sha256)
        throw failure('SKILL_PACKAGE_INVALID');
      entries.push([path,decodeText(raw)]);
    }
    entries.sort(compareFiles);
    const files = Object.fromEntries(entries);
    const {description} = readMetadata(files[entryFile],id,true);
    return {origin,slug:id,version,description,files,
      digest:createHash('sha256').update(JSON.stringify(entries)).digest('hex')};
  }

  async function loadIndex(source) {
    try {
      const url = 'https://api.github.com/repos/' + source.name + '/git/trees/' + source.revision + '?recursive=1';
      const json = await download(url, maxIndexBytes, undefined, 'application/vnd.github+json', 4500);
      const packages = parseIndex(JSON.parse(decoder.decode(json)), source);
      return { packages, complete: true };
    } catch {
      return { packages: [], complete: false };
    }
  }

  function loadCatalog() {
    if (!catalog || expiresAt <= now()) {
      expiresAt = Infinity;
      catalog = Promise.all(sources.map(loadIndex)).then(async results => {
        let complete = results.every(result => result.complete);
        const packages = results.flatMap(result => result.packages);
        // Freeze a small set of verified descriptions with the catalog for stable search pagination.
        // Larger repositories remain searchable by name, with descriptions loaded for their visible page.
        const indexed = packages.filter(entry => !entry.description).slice(0, 12);
        const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5500)]);
        for (let offset = 0; offset < indexed.length && !signal.aborted; offset += 4) {
          await Promise.all(indexed.slice(offset, offset + 4).map(async entry => {
            try { Object.assign(entry, await describe(entry, signal)); } catch { complete = false; }
          }));
        }
        if (indexed.some(entry => !entry.description)) complete = false;
        expiresAt = complete ? Infinity : now() + incompleteCatalogTtlMs;
        return { packages, complete };
      });
    }
    return catalog;
  }

  async function readFile(entry, [path, size, sha], signal) {
    const { name, revision, directory } = entry.source;
    const relative = [directory, entry.id, path].join('/').split('/').map(encodeURIComponent).join('/');
    const url = 'https://raw.githubusercontent.com/' + name + '/' + revision + '/' + relative;
    const bytes = await download(url, size, signal, 'text/plain', 4500);
    const blob = createHash('sha1').update('blob ' + size + '\0').update(bytes).digest('hex');
    if (bytes.byteLength !== size || blob !== sha) throw failure('SKILL_PACKAGE_INVALID');
    return decodeText(bytes);
  }

  function detailKey(entry) {
    return entry.source.origin + '@' + entry.source.revision + '/' + entry.id;
  }

  async function describe(entry, signal) {
    const key = detailKey(entry);
    if (entry.description) return { description: entry.description, compatibility: entry.compatibility ?? null };
    const stored = details.get(key);
    if (stored) return stored;
    const file = entry.files.find(([path]) => path === entryFile);
    const metadata = readMetadata(await readFile(entry, file, signal), entry.id);
    if (details.size >= 256) details.delete(details.keys().next().value);
    details.set(key, metadata);
    return metadata;
  }

  function issueCandidate(entry, scope) {
    const nowMs = now();
    for (const [ref, candidate] of candidates) if (candidate.expires <= nowMs) candidates.delete(ref);
    if (candidates.size >= maxCandidates) candidates.delete(candidates.keys().next().value);
    const ref = randomBytes(24).toString('base64url');
    candidates.set(ref, { scope, entry, expires: nowMs + candidateTtlMs });
    return ref;
  }

  return {
    async search(subject, input = {}, signal) {
      const scope = requireAccess(subject, signal);
      if (stop.signal.aborted) throw failure('SKILL_MARKET_CANCELLED');
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw failure('SKILL_MARKET_INVALID_QUERY');
      const { query = '', limit = 10, offset = 0 } = input;
      if (typeof query !== 'string' || Buffer.byteLength(query) > 800 || /[\x00-\x1f\x7f]/u.test(query) ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > maxPage ||
          !Number.isSafeInteger(offset) || offset < 0 || offset > maxPackages * Math.max(1,sources.length))
        throw failure('SKILL_MARKET_INVALID_QUERY');
      if (!sources.length) {
        return searchRegistry(subject, scope, input.market ?? 'skillhub', query.trim(), limit, offset, signal);
      }
      const words = normalize(query).trim().split(/\s+/).filter(Boolean);
      const ready = await loadCatalog();
      requireAccess(subject, signal, scope);
      if (stop.signal.aborted) throw failure('SKILL_MARKET_CANCELLED');
      const matching = ready.packages.map(entry => ({ entry, rank: score(entry, words, entry.description) }))
        .filter(row => words.length === 0 || row.rank > 0)
        .sort((a, b) => b.rank - a.rank || a.entry.id.localeCompare(b.entry.id) ||
          a.entry.source.origin.localeCompare(b.entry.source.origin));
      const chosen = matching.slice(offset, offset + limit);
      const budget = AbortSignal.any([stop.signal, AbortSignal.timeout(6000), ...(signal ? [signal] : [])]);
      const items = [];
      let complete = ready.complete;
      for (const { entry } of chosen) {
        let metadata;
        try {
          metadata = await describe(entry, budget);
        } catch {
          // The name and immutable source are still useful when only metadata retrieval failed.
          complete = false;
          metadata = { description: entry.id.replaceAll('-', ' '), compatibility: null };
        }
        requireAccess(subject, signal, scope);
        if (stop.signal.aborted) throw failure('SKILL_MARKET_CANCELLED');
        const { origin, revision, name, directory } = entry.source;
        items.push({ id: entry.id, origin, version: revision, ...metadata, files_count: entry.files.length,
          bytes: entry.files.reduce((total, [, size]) => total + size, 0),
          source_url: 'https://github.com/' + name + '/tree/' + revision + '/' + directory + '/' + entry.id,
          candidate_ref: issueCandidate(entry, scope) });
      }
      return { items, total: matching.length, offset, next_offset: offset + chosen.length < matching.length ? offset + chosen.length : null,
        complete };
    },

    async resolvePackage(subject, candidateRef, signal, reuse) {
      const scope = requireAccess(subject, signal);
      if (stop.signal.aborted) throw failure('SKILL_MARKET_CANCELLED');
      const candidate = typeof candidateRef === 'string' && /^[a-zA-Z0-9_-]{32}$/.test(candidateRef) && candidates.get(candidateRef);
      if (!candidate || candidate.scope !== scope || candidate.expires <= now()) throw failure('SKILL_REFERENCE_STALE');
      if (downloads >= 4) throw failure('SKILL_MARKET_RATE_LIMIT');
      downloads++;
      try {
        const { entry } = candidate;
        if (entry.market) {
          const check = () => {
            requireAccess(subject, signal, scope);
            if (candidate.expires <= now()) throw failure('SKILL_REFERENCE_STALE');
          };
          return await fetchRegistryPackage(entry, check, signal, reuse);
        }
        const budget = AbortSignal.any([stop.signal, AbortSignal.timeout(10_000), ...(signal ? [signal] : [])]);
        const entries = [];
        for (const file of entry.files) {
          entries.push([file[0], await readFile(entry, file, budget)]);
          requireAccess(subject, signal, scope);
          if (candidate.expires <= now()) throw failure('SKILL_REFERENCE_STALE');
        }
        const files = Object.fromEntries(entries);
        const { description } = readMetadata(files[entryFile], entry.id);
        const digest = createHash('sha256').update(JSON.stringify(entries)).digest('hex');
        return { origin: entry.source.origin, slug: entry.id, version: entry.source.revision, digest, description, files };
      } finally {
        downloads--;
      }
    },

    close() {
      stop.abort();
      candidates.clear();
      details.clear();
      searches.clear();
    },
  };
}
