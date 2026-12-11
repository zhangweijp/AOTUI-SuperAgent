import { spawn, execFile } from 'node:child_process';
import { constants, closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const runFile = promisify(execFile);
export function reject(code) { throw Object.assign(new Error(code),{code}); }
export function verify(value,code) { if (!value) reject(code); }
function childEnv() {
  return Object.fromEntries(['PATH','HOME','TMPDIR','LANG','LC_ALL','TZ'].flatMap(key=>process.env[key] ? [[key,process.env[key]]] : []));
}
export function descriptorClient(path, signal) {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  let raw;
  try {
    const stat=fstatSync(fd);
    verify(stat.isFile()&&stat.nlink===1&&stat.uid===process.getuid()&&(stat.mode & 0o777)===0o600&&stat.size<=4096,'DESCRIPTOR_IDENTITY');
    raw=JSON.parse(readFileSync(fd,'utf8'));
  } finally {closeSync(fd);}
  const url=new URL(raw.apiUrl);
  verify(url.protocol==='http:'&&url.hostname==='127.0.0.1'&&url.port&&url.pathname==='/api/v1'&&!url.username&&!url.password&&
    !url.hash&&!url.search&&/^[a-f0-9]{64}$/.test(raw.token),'DESCRIPTOR_IDENTITY');
  return async (path,body) => {
    verify(/^[A-Za-z0-9]/.test(path)&&!path.includes('..')&&!path.includes('\\')&&!path.includes('#'),'INVALID_LOCAL_ROUTE');
    const endpoint=new URL(url.href+'/'+path);
    verify(endpoint.origin===url.origin&&endpoint.pathname.startsWith('/api/v1/'),'INVALID_LOCAL_ROUTE');
    const response=await fetch(endpoint,{method:body===undefined?'GET':'POST',redirect:'error',
      signal:AbortSignal.any([signal,AbortSignal.timeout(20000)]),
      headers:{'x-aotui-local-token':raw.token,...(body!==undefined&&{'content-type':'application/json'})},
      ...(body!==undefined&&{body:JSON.stringify(body)})});
    if(!response.ok) reject('LOCAL_HTTP_'+response.status);
    return response.json();
  };
}

export async function preflight(resources) {
  const hostRoot=join(resources,'backend','super-agent-host'), node=join(resources,'backend','node','bin','node');
  const probe=fileURLToPath(new URL('./probe-driver.mjs',import.meta.url));
  try {
    const {stdout}=await runFile(node,['--experimental-import-meta-resolve',probe,hostRoot],{env:childEnv(),timeout:15000,maxBuffer:65536});
    const result=JSON.parse(stdout.trim());
    verify(result.freeWireVerified===true&&result.sqliteVerified===true&&result.verifiedHistoricalToolArguments===true&&
      result.openRouterUsageTrailerToolCalls===1,'PACKAGE_PROBE_FAILED');
    return result;
  } catch {reject('PACKAGE_PROBE_FAILED');}
}

function beforeDeadline(promise,ms,failure) {
  let timer;
  return Promise.race([promise,new Promise((_,no)=>{timer=setTimeout(()=>no(Object.assign(new Error(failure),{code:failure})),ms);})])
    .finally(()=>clearTimeout(timer));
}

export function launchPackagedHost(resources,space,descriptor) {
  const node=join(resources,'backend','node','bin','node'), entry=join(resources,'backend','super-agent-host','src','desktop-launch.mjs');
  const child=spawn(node,[entry,'--data-dir',space,'--descriptor',descriptor,'--free-model-test'],
    {env:childEnv(),stdio:['ignore','ignore','ignore','ipc'],detached:true});
  const exited=new Promise(resolve=>{
    child.once('exit',(code,signal)=>resolve({code,signal}));child.once('error',()=>resolve({code:null,signal:null}));
  });
  const ready=new Promise((ok,no)=>{
    const failed=()=>no(Object.assign(new Error('HOST_LAUNCH_FAILED'),{code:'HOST_LAUNCH_FAILED'}));
    child.once('error',failed); child.once('exit',failed);
    const message=m=>{if(m?.type!=='ready')return;child.off('error',failed);child.off('exit',failed);child.off('message',message);ok();};
    child.on('message',message);
  });
  const groupAlive=()=>{
    if(!child.pid)return false;
    try {process.kill(-child.pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}
  };
  async function drain() {
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
    let forced=false;
    try {await beforeDeadline(exited,12000,'HOST_DRAIN_TIMEOUT');} catch {forced=true;}
    for(let i=0;i<15&&groupAlive();i++)await delay(100);
    if(groupAlive()){
      forced=true;
      try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}
      await beforeDeadline(exited,5000,'HOST_EXIT_UNCONFIRMED');
      for(let i=0;i<30&&groupAlive();i++)await delay(100);
    }
    const exit=await exited;
    const resourcesReleased=!groupAlive();
    return {resourcesReleased,graceful:!forced&&exit.code===0,forced};
  }
  let stopped;
  return {ready:beforeDeadline(ready,25000,'HOST_READY_TIMEOUT'),stop(){return stopped??=drain();}};
}

export async function allChiefMessages(api, tenantPath) {
  const rows=new Map(),seen=new Set();
  let cursor;
  do {
    const query=new URLSearchParams({direction:'after',limit:'100',...(cursor&&{cursor})});
    const page=await api(tenantPath+'/chief/messages?'+query);
    verify(Array.isArray(page.items),'OFFICE_MESSAGE_PAGE_INVALID');
    for(const message of page.items){verify(typeof message.messageId==='string'&&!rows.has(message.messageId),'OFFICE_MESSAGE_PAGE_INVALID');rows.set(message.messageId,message);}
    if(!page.hasMore)break;
    verify(typeof page.nextCursor==='string' && !seen.has(page.nextCursor),'OFFICE_MESSAGE_PAGE_INVALID');
    seen.add(cursor=page.nextCursor);
  }while(true);
  return [...rows.values()];
}
