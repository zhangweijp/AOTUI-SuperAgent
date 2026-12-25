import { mkdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';
import { afterBinding, containsPairingCode, digest, privateMessage, split } from './messages.mjs';
import { openGateway, transient } from './gateway.mjs';
import { localizedApiError, tHost } from '../i18n/index.mjs';

function check(ok, messageKey = 'im.settingsChanged') {
  if (!ok) throw localizedApiError('VALIDATION_ERROR', messageKey);
}

export const createFeishu = options => createChannel({...options,platform:'feishu'});

const prefixes = {feishu:'FS-',slack:'SL-',telegram:'TG-'};
function issueOf(error) {
  const code = String(error?.code ?? error).toLowerCase();
  if (code.includes('webhook')) return 'webhook';
  if (code.includes('conflict') || code.includes('409')) return 'conflict';
  if (code.includes('auth') || code.includes('token')) return 'auth';
  if (code.includes('permission')) return 'permission';
  if (code.includes('account')) return 'account';
  return 'connection';
}

export function createChannel({platform,load,root,vault,office,attachments,submit,refresh,resolveProxy,connect=openGateway}) {
  const feishu = platform==='feishu';
  let transport = feishu ? {openGateway:connect,split,transient} : undefined;
  const lifecycle = new AbortController();
  const dir = join(root,'im');
  mkdirSync(dir,{recursive:true, mode:0o700});
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077) throw Error('Private storage unavailable');
  const db = new Database(join(dir,platform+'.sqlite'));
  db.exec(`PRAGMA synchronous=FULL;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS accounts(tenant TEXT PRIMARY KEY, app TEXT UNIQUE, config TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS inbox(key TEXT PRIMARY KEY, tenant TEXT, binding TEXT, data TEXT, failed INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS outbox(uuid TEXT PRIMARY KEY, tenant TEXT, binding TEXT, message TEXT,
      content TEXT, status TEXT DEFAULT 'pending', attempts INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS pending_input ON inbox(binding) WHERE data IS NOT NULL;
    CREATE INDEX IF NOT EXISTS pending_output ON outbox(binding,status);
    CREATE INDEX IF NOT EXISTS unresolved_messages ON outbox(tenant,message)
      WHERE status IN ('unknown','failed');
    CREATE TABLE IF NOT EXISTS cursors(account TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS cooldown(binding TEXT PRIMARY KEY, untilMs INTEGER);
    CREATE TABLE IF NOT EXISTS routes(tenant TEXT, message TEXT, PRIMARY KEY(tenant,message));`);
  const run = (sql,...args) => db.prepare(sql).run(...args);
  const get = (sql,...args) => db.prepare(sql).get(...args);
  const config = tenant => JSON.parse(get('SELECT config FROM accounts WHERE tenant=?',tenant)?.config ?? '{"revision":0}');
  const save = (tenant,c) => run(`INSERT INTO accounts VALUES(?,?,?) ON CONFLICT(tenant)
    DO UPDATE SET app=excluded.app,config=excluded.config`,tenant,c.enabled ? c.appId : null,JSON.stringify(c));
  // A lost acknowledgement cannot safely be replayed on platforms without a
  // server-side idempotency guarantee. Let the Owner explicitly decide.
  run("UPDATE outbox SET status='unknown' WHERE status='sending'");
  const sessions = new Map();
  let closed = false;

  function status(tenant) {
    const c = config(tenant);
    const s = sessions.get(tenant);
    const valid = c.expires > Date.now();
    const unknown = c.binding && get("SELECT uuid FROM outbox WHERE binding=? AND status='unknown' ORDER BY rowid LIMIT 1",c.binding);
    return {revision:c.revision, configured:!!c.ref, enabled:!!c.enabled, bound:!!c.binding,
      connection:s?.state ?? 'off', expires:valid ? c.expires : undefined,
      requestedAt:valid ? c.candidate?.at : undefined, issue:s?.issue,
      uncertain:!!unknown, reviewKey:unknown && digest(unknown.uuid),
      failed:!!(s?.fault || (c.binding && (get("SELECT 1 FROM outbox WHERE binding=? AND status='failed'",c.binding) ||
        get('SELECT 1 FROM inbox WHERE binding=? AND data IS NOT NULL AND failed=1',c.binding))))};
  }

  function stop(tenant) {
    const s = sessions.get(tenant);
    if (!s) return;
    sessions.delete(tenant);
    s.controller.abort();
    clearTimeout(s.timer);
    if (run("UPDATE outbox SET status='unknown' WHERE tenant=? AND status='sending'",tenant).changes)
      refresh(tenant);
  }

  // Session identity fences old WS callbacks and all asynchronous completions.
  function start(tenant) {
    stop(tenant);
    const c = config(tenant);
    if (!c.enabled) return;
    const controller = new AbortController();
    const s = {tenant,controller,state:'connecting',current:()=>sessions.get(tenant)===s};
    sessions.set(tenant,s);
    const state = (value,reason) => {
      if (!s.current()) return;
      s.state = value;
      s.issue = value==='error' ? issueOf(reason) : undefined;
      if (value==='online') kick(tenant);
    };
    const signal=controller.signal;
    async function open() {
      transport ??= await load();
      if (!s.current()) return;
      kick(tenant);
      const secret=vault.resolve(c.ref);
      const auth=feishu ? {appId:c.appId,appSecret:secret} : {accountId:c.appId,credentials:JSON.parse(secret)};
      const gateway=await transport.openGateway({...auth,resolveProxy,signal,state,
        loadCursor() {
          if (!s.current()) throw Error('Expired session');
          const row=get('SELECT value FROM cursors WHERE account=?',c.appId);
          return row && JSON.parse(row.value);
        },
        saveCursor(value) {
          if (!s.current()) throw Error('Expired session');
          run('INSERT OR REPLACE INTO cursors VALUES(?,?)',c.appId,JSON.stringify(value ?? null));
        },
        receive(event) {
          if (!s.current()) throw Error('Expired session');
          try { receive(tenant,event); }
          catch { s.fault=true; throw Error('Could not persist inbox'); }
        }});
      if (s.current()) { s.gateway=gateway; kick(tenant); }
    }
    void open().catch(error=>state('error',error));
  }

  async function identify(input) {
    const keys=platform==='slack'?['appToken','botToken']:['botToken'];
    check(keys.every(k=>typeof input[k]==='string' && input[k].trim() && input[k].length<=4096 &&
      !/\s/.test(input[k])),'im.invalidToken');
    const credentials=Object.fromEntries(keys.map(k=>[k,input[k]]));
    const signal=AbortSignal.any([lifecycle.signal,AbortSignal.timeout(20000)]);
    try {
      transport ??= await load();
      const app=await transport.identify({credentials,resolveProxy,signal});
      signal.throwIfAborted();
      if (typeof app!=='string' || !app.trim() || Object.values(credentials).some(token=>app.includes(token))) throw Error();
      return {app,secret:JSON.stringify(credentials)};
    } catch (error) {
      const issue=issueOf(error);
      throw localizedApiError('VALIDATION_ERROR', issue==='webhook' ? 'im.webhookConfigured' :
        issue==='conflict' ? 'im.pollingConflict' : 'im.verifyFailed');
    }
  }

  async function change(tenant,input) {
    const {action, revision} = input;
    let c = config(tenant);
    check(revision === c.revision);
    let code;
    if (action === 'retryUnknown' || action === 'received') {
      check(c.binding);
      const row=get("SELECT uuid FROM outbox WHERE binding=? AND status='unknown' ORDER BY rowid LIMIT 1",c.binding);
      check(row && input.reviewKey===digest(row.uuid));
      if (action==='received') run("UPDATE outbox SET status='confirmed',content=NULL WHERE uuid=?",row.uuid);
      else run("UPDATE outbox SET status='pending',attempts=0 WHERE uuid=?",row.uuid);
      refresh(tenant);
      kick(tenant);
      return status(tenant);
    }
    if (action === 'retry') {
      check(c.binding);
      run("UPDATE outbox SET status='pending',attempts=0 WHERE binding=? AND status='failed'",c.binding);
      run('UPDATE inbox SET failed=0 WHERE binding=?',c.binding);
      const s = sessions.get(tenant);
      if (s) s.fault = false;
      refresh(tenant);
      kick(tenant);
      return status(tenant);
    }
    if (action === 'pair') {
      check(c.enabled && !c.binding);
      code = prefixes[platform]+randomBytes(5).toString('hex').toUpperCase();
      c.challenge = digest(code);
      c.expires = Date.now()+300000;
      delete c.candidate;
    } else if (action === 'confirm') {
      check(c.enabled && c.candidate && c.expires > Date.now() && c.candidate.at === input.requestedAt);
      const feed = await office.chiefFeed(tenant);
      c=config(tenant);
      check(c.revision === revision && c.expires > Date.now());
      c.binding = platform+'-'+randomUUID();
      c.user = c.candidate;
      c.since = Date.now();
      c.seq = feed.lastSeq;
      c.conversation = feed.conversationId;
      c.forward = false;
      delete c.candidate;
      delete c.expires;
    } else if (action === 'save' || action === 'reconnect') {
      let app=c.appId,secret;
      if (action==='save') {
        if (feishu) {
          check(typeof input.appId==='string' && /^cli_[0-9a-f]{16}$/i.test(input.appId),'im.invalidFeishuAppId');
          check(typeof input.secret==='string' && !!input.secret.trim(),'im.missingFeishuSecret');
          app=input.appId.toLowerCase();
          secret=input.secret;
        } else {
          ({app,secret}=await identify(input));
          // Other messages may have advanced this account's feed during auth.
          c=config(tenant);
          check(c.revision===revision);
        }
      }
      check(app);
      check(!get('SELECT 1 FROM accounts WHERE app=? AND tenant<>?',app,tenant),'im.botAlreadyActive');
      if (action === 'save') {
        check(!c.binding || app === c.appId,'im.unlinkBeforeSwitch');
        c.ref = vault.put(platform+'-'+randomUUID(),secret);
        if (c.appId !== app) { delete c.challenge; delete c.candidate; delete c.expires; }
        c.appId = app;
      }
      check(c.ref);
      c.enabled = true;
    } else {
      check(action === 'disable' || action === 'unbind');
      db.transaction(()=>{
        run('UPDATE inbox SET data=NULL WHERE tenant=?',tenant);
        run("UPDATE outbox SET content=NULL,status='discarded' WHERE tenant=? AND status IN ('pending','failed','unknown','sending')",tenant);
        save(tenant,{appId:c.appId,ref:c.ref,enabled:action==='unbind' && c.enabled,revision:revision+1});
      })();
      start(tenant);
      refresh(tenant);
      return status(tenant);
    }
    c.revision++;
    save(tenant,c);
    if (action === 'save' || action === 'reconnect') start(tenant);
    else kick(tenant);
    return {...status(tenant),...(code && {code})};
  }

  function receive(tenant,event) {
    const c = config(tenant);
    const normalized = privateMessage(platform,c.appId,event);
    if (!normalized) return;
    if (platform==='telegram' && normalized.who.tenant!==c.appId) return;
    if (platform==='slack' && normalized.who.tenant!==c.appId.split(':')[0]) return;
    const {who,id,createdAt,payload,canPair}=normalized;
    if (!Number.isSafeInteger(createdAt) || createdAt<=0 || get('SELECT 1 FROM inbox WHERE key=?',who.key)) return;
    if (!c.binding) {
      if (c.expires>Date.now() && c.challenge && canPair && digest(payload?.content)===c.challenge) {
        c.candidate={...who,at:Date.now()};
        delete c.challenge;
        c.revision++;
        save(tenant,c);
      } else if (platform==='telegram' && c.candidate && who.chat===c.candidate.chat && who.order>c.candidate.order) {
        // A same-second message already seen before confirmation cannot enter on replay.
        c.candidate.order=who.order;
        save(tenant,c);
      }
      return;
    }
    if (!afterBinding(platform,c,who,createdAt) || /^\/[a-z][\w-]*(?:\s|$)/i.test(payload?.content) ||
        containsPairingCode(payload?.content) ||
        payload?.files.some(file=>containsPairingCode(file.name))) return;
    run('INSERT INTO inbox(key,tenant,binding,data) VALUES(?,?,?,?)',who.key,tenant,c.binding,
      JSON.stringify({payload,id}));
    kick(tenant);
  }

  function enqueue(tenant,binding,message,text) {
    for (const part of transport.split(text)) run('INSERT INTO outbox(uuid,tenant,binding,message,content) VALUES(?,?,?,?,?)',
      randomUUID(),tenant,binding,message,part);
  }

  async function prepare(s,row,{payload,id}) {
    const {tenant} = s;
    let content = payload?.content ?? '';
    const files = [];
    let warning = payload?.unsupported || !payload ? tHost('im.partialUnreadable') : '';
    try {
      let total = 0;
      for (const file of payload?.files ?? []) {
        if (!s.current()) return;
        const downloaded = await s.gateway.download(id,file);
        total += downloaded.size;
        if (total > 32*1024*1024) throw Error('Oversize');
        files.push(downloaded);
      }
    } catch {
      files.length = 0;
      warning = tHost('im.attachmentPermission');
    }
    const messages = [];
    if (files.length) {
      try {
        const names = files.map(f=>f.name);
        // Leave room for the existing attachment manifest header in Office's UTF-8 limit.
        const together = Buffer.byteLength(content)+Buffer.byteLength(JSON.stringify(names))+names.length*12+128 <= 16384;
        messages.push(await attachments.prepare(tenant,{operationKey:row.key,content:together?content:'',files,names}));
        if (together) content = '';
      } catch { warning = tHost('im.attachmentFailed'); }
    }
    for (const part of split(content,16384)) {
      if (part.trim()) messages.push({operationKey:row.key+'-'+messages.length,content:part});
    }
    if (!messages.length && !warning) warning = tHost('im.emptyMessage');
    if (!s.current()) return;
    db.transaction(()=>{
      if (warning) enqueue(tenant,row.binding,null,warning);
      run('UPDATE inbox SET data=? WHERE key=?',JSON.stringify({messages}),row.key);
    })();
    return messages;
  }

  async function drainInput(s,binding) {
    while (s.current()) {
      const row = get('SELECT * FROM inbox WHERE binding=? AND data IS NOT NULL ORDER BY rowid LIMIT 1',binding);
      if (!row || row.failed) return;
      const data = JSON.parse(row.data);
      if (data.payload?.files.length && (!s.gateway || s.state!=='online')) return;
      try {
        const messages = data.messages ?? await prepare(s,row,data);
        if (!s.current()) return;
        for (const message of messages) {
          await submit(s.tenant,message,binding);
          if (!s.current()) return;
        }
        run('UPDATE inbox SET data=NULL WHERE key=?',row.key);
      } catch {
        if (s.current()) run('UPDATE inbox SET failed=1 WHERE key=?',row.key);
        return;
      }
    }
  }

  async function scan(s,binding) {
    const {tenant} = s;
    while (s.current()) {
      const before = config(tenant);
      const page = await office.chiefFeed(tenant,before.seq);
      if (!s.current()) return;
      const c = config(tenant);
      if (c.binding !== binding) return;
      if (c.conversation && page.conversationId !== c.conversation) throw Error('Conversation changed');
      if (!page.items.length) return;
      db.transaction(()=>{
        c.conversation = page.conversationId;
        for (const m of page.items) {
          if (m.owner) c.forward = m.binding === binding;
          if (c.forward) {
            run('INSERT OR IGNORE INTO routes VALUES(?,?)',tenant,m.messageId);
            if (!m.owner) enqueue(tenant,binding,m.messageId,m.content);
          }
          c.seq = m.seq;
        }
        save(tenant,c);
      })();
      refresh(tenant);
      if (c.seq >= page.lastSeq) return;
    }
  }

  async function sendNext(s,binding) {
    if (!s.gateway || s.state!=='online' || s.timer || s.sending) return;
    const row=get("SELECT * FROM outbox WHERE binding=? AND status IN ('pending','failed','unknown') ORDER BY rowid LIMIT 1",binding);
    if (!row || row.status!=='pending') return;
    function later(ms) {
      s.timer=setTimeout(()=>{s.timer=null;kick(s.tenant);},Math.min(ms,2147483647));
      s.timer.unref();
    }
    const remaining=(get('SELECT untilMs FROM cooldown WHERE binding=?',binding)?.untilMs ?? 0)-Date.now();
    if (remaining>0) return later(remaining);
    const user=config(s.tenant).user;
    if (!feishu) run("UPDATE outbox SET status='sending' WHERE uuid=?",row.uuid);
    s.sending=true;
    let delay=platform==='slack'?1050:220;
    try {
      await s.gateway.send(feishu?user.open:user.chat,row.content,row.uuid);
      if (s.current()) run("UPDATE outbox SET content=NULL,status='sent' WHERE uuid=?",row.uuid);
    } catch (error) {
      if (!s.current()) return;
      const uncertain=!feishu && error?.unknown===true;
      const retry=!uncertain && transport.transient(error) && row.attempts<3;
      if (retry || error?.retryAfterMs>0) {
        delay=Math.max(1000*2**row.attempts,Number.isFinite(error.retryAfterMs)?error.retryAfterMs:0);
        run('INSERT OR REPLACE INTO cooldown VALUES(?,?)',binding,Date.now()+delay);
      }
      run('UPDATE outbox SET attempts=attempts+1,status=? WHERE uuid=?',
        uncertain?'unknown':retry?'pending':'failed',row.uuid);
      if (!retry) refresh(s.tenant);
    } finally {
      s.sending=false;
      if (s.current()) later(delay);
    }
  }

  function kick(tenant) {
    const s = sessions.get(tenant);
    if (!s || !transport) return;
    s.dirty = true;
    if (s.running) return;
    s.running = true;
    setImmediate(async()=>{
      try {
        while (s.current() && s.dirty) {
          s.dirty = false;
          const {binding} = config(tenant);
          if (!binding) continue;
          await drainInput(s,binding);
          if (!s.current()) return;
          await scan(s,binding);
          if (s.current()) void sendNext(s,binding).catch(()=>{ s.fault = true; });
        }
      } catch { s.fault = true; }
      finally { s.running = false; }
    });
  }

  return {status,change,kick,
    cancelRegistration:()=>lifecycle.abort(),
    start() { for (const {tenant} of db.prepare('SELECT tenant FROM accounts WHERE app IS NOT NULL').all()) start(tenant); },
    display(tenant,items) {
      const routes = db.prepare(`SELECT r.message,o.status FROM routes r LEFT JOIN outbox o
        ON r.tenant=o.tenant AND r.message=o.message AND o.status IN ('unknown','failed')
        WHERE r.tenant=? AND r.message IN (SELECT value FROM json_each(?))`)
        .all(tenant,JSON.stringify(items.map(m=>m.messageId)));
      const routed = new Map(routes.map(r=>[r.message,r.status]));
      return items.map(m=>{
        if (!routed.has(m.messageId)) return m;
        const deliveryIssue=routed.get(m.messageId);
        return {...m,channel:platform,...(deliveryIssue && {deliveryIssue})};
      });
    },
    close() {
      if (closed) return;
      closed = true;
      lifecycle.abort();
      for (const tenant of sessions.keys()) stop(tenant);
      db.close();
    }
  };
}
