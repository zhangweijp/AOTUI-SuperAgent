import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import test from 'node:test';
import { installDesktopProxy, proxyFor } from '../src/model/desktop-proxy.mjs';
import { discoverModels } from '../src/model/discovery.mjs';

test('uses the first Chromium route without fallback, credentials or hardcoded ports', () => {
  assert.equal(proxyFor('PROXY 127.0.0.1:7897; DIRECT'),'http://127.0.0.1:7897/');
  assert.equal(proxyFor('HTTPS relay.example:8080'),'https://relay.example:8080/');
  assert.equal(proxyFor('SOCKS5 [::1]:1080'),'socks5://[::1]:1080');
  assert.equal(proxyFor('DIRECT; PROXY local:3128'), null);
  for (const value of [null,'','UNKNOWN relay:3128; DIRECT','PROXY user:pw@relay:80','HTTP relay:0','PROXY p:65536'])
    assert.throws(()=>proxyFor(value), /lookup failed/);
});

function ipc(resolve) {
  return Object.assign(new EventEmitter(),{connected:true,send(message) {
    const rules = resolve(message);
    if (rules !== undefined) this.emit('message',{type:'aotui.proxy.result',id:message.id,rules});
  }});
}

test('a missing, rejected or disconnected resolver cannot silently dispatch the request', async () => {
  const channel=ipc(({origin})=>origin.includes('refused') ? null : undefined);
  const stop=installDesktopProxy(channel,80);
  try {
    for (const name of ['refused','timeout','shutdown']) {
      const request=fetch('https://'+name+'.example.invalid');
      if (name==='shutdown') channel.emit('disconnect');
      await assert.rejects(request,e=>e.cause?.message==='System proxy lookup failed.');
    }
  } finally {stop();}
  assert.equal(channel.listenerCount('message'),0);
});

test('discovery, streaming, changing proxies and local bypass share the desktop transport',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'aotui-test-proxy-'));
  const prior=getCACertificates();
  const key=join(dir,'key.pem'), cert=join(dir,'cert.pem');
  const servers=[], sources=[], requests=[];
  const secret='synthetic-desktop-test-key';
  let stop;
  t.after(async()=>{
    stop?.();
    for (const server of servers) {server.closeAllConnections();server.close();}
    setDefaultCACertificates(prior);
    await rm(dir,{recursive:true,force:true});
  });
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=model.example.invalid',
    '-addext','subjectAltName=DNS:model.example.invalid','-keyout',key,'-out',cert],{stdio:'ignore'});
  const certificate=await readFile(cert,'utf8');
  setDefaultCACertificates([certificate]);
  const origin=createSecureServer({cert:certificate,key:await readFile(key)},(req,res)=>{
    requests.push([req.method,req.url,req.headers.authorization===('Bearer '+secret)]);
    if(req.url==='/v1/models') return res.end(JSON.stringify({data:[{id:'first'}]}));
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.write('data: first\n\n');
    setImmediate(()=>res.end('data: second\n\n'));
  });
  servers.push(origin);
  async function listen(server) {
    servers.push(server);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    return server.address().port;
  }
  const tunnels=[];
  async function proxy() {
    const server=createServer();
    server.on('connect',(req,socket,head)=>{
      tunnels.push([server.address().port,req.url,req.headers.authorization,head.length]);
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      origin.emit('connection',socket);
    });
    return listen(server);
  }
  const first=await proxy(), second=await proxy();
  const local=await listen(createServer((req,res)=>res.end('local')));
  let current=first;
  stop=installDesktopProxy(ipc(message=>{
    sources.push(message);
    return 'PROXY 127.0.0.1:'+current;
  }));
  const baseURL='https://model.example.invalid/v1';
  const list=await discoverModels({providerId:'openai',baseURL,apiKey:secret});
  assert.deepEqual(list.modelIds,['first']);
  current=second;
  const reply=await fetch(baseURL+'/responses',{method:'POST',headers:{Authorization:'Bearer '+secret},body:'synthetic'});
  assert.equal(await reply.text(),'data: first\n\ndata: second\n\n');
  assert.equal(await (await fetch('http://127.0.0.1:'+local)).text(),'local');
  assert.deepEqual(requests,[['GET','/v1/models',true],['POST','/v1/responses',true]]);
  assert.deepEqual(tunnels,[first,second].map(port=>[port,'model.example.invalid:443',undefined,0]));
  assert.deepEqual(sources,[1,2].map(id=>({id,type:'aotui.proxy.resolve',origin:'https://model.example.invalid'})));
});
