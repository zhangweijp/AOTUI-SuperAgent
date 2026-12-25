import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {createServer as tcpServer} from 'node:net';
import {createServer as createTLS} from 'node:https';
import {getCACertificates,setDefaultCACertificates} from 'node:tls';
import {WebSocketServer} from 'ws';
import * as slack from '../src/im/slack.mjs';
import * as telegram from '../src/im/telegram.mjs';
import {agentFor} from '../src/im/channel-transport.mjs';

// Exercise TLS, CONNECT and websocket upgrades, including Node's actual proxy
// agents. The local proxy terminates every tunnel here and never dials out.
test('system proxy sees only origins and CONNECT, not Slack tickets or Telegram bot paths', {timeout:12000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'channel-proxy-')),prior=getCACertificates();
  const key=join(dir,'key.pem'),cert=join(dir,'cert.pem');
  t.after(async()=>{setDefaultCACertificates(prior);await rm(dir,{recursive:true,force:true});});
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=local.invalid',
    '-addext','subjectAltName=DNS:slack.com,DNS:wss.slack.com,DNS:api.telegram.org',
    '-keyout',key,'-out',cert],{stdio:'ignore'});
  const certificate=await readFile(cert,'utf8');
  setDefaultCACertificates([certificate]);
  const methods=[],tunnels=[],resolved=[];
  const server=createTLS({cert:certificate,key:await readFile(key)},(req,res)=>{
    req.resume();
    const method=req.url.split('/').at(-1);
    methods.push(method);
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({
      'auth.test':{ok:true,team_id:'T001',user_id:'UBOT',bot_id:'B001'},
      'apps.connections.open':{ok:true,url:'wss://wss.slack.com/link/?ticket=secret'},
      'chat.postMessage':{ok:true,channel:'D001',ts:'987.001'},
      getMe:{ok:true,result:{id:123456,is_bot:true}},getWebhookInfo:{ok:true,result:{url:''}},
    }[method]));
  });
  const ws=new WebSocketServer({server});
  ws.on('connection',client=>client.send(JSON.stringify({type:'hello',connection_info:{app_id:'A001'}})));
  const proxy=createServer(),controller=new AbortController(),signal=controller.signal;
  proxy.on('connect',(req,socket)=>{
    tunnels.push({target:req.url,auth:req.headers.authorization});
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    server.emit('connection',socket);
  });
  t.after(()=>{
    controller.abort();
    for(const client of ws.clients)client.terminate();
    ws.close();server.close();proxy.closeAllConnections();proxy.close();
  });
  proxy.listen(0,'127.0.0.1');await once(proxy,'listening');
  const resolveProxy=async origin=>{resolved.push(origin);return 'http://127.0.0.1:'+proxy.address().port;};
  const connected=Promise.withResolvers();
  const gateway=await slack.openGateway({credentials:{appToken:'xapp-1-fake',botToken:'xoxb-test'},
    accountId:'T001:UBOT',resolveProxy,signal,state:value=>value==='online'?connected.resolve():connected.reject(Error(value))});
  await connected.promise;
  await gateway.send('D001','hello','id');
  assert.equal(await telegram.identify({credentials:{botToken:'123456:fake'},resolveProxy,signal}),'123456');
  assert.deepEqual(methods,['auth.test','apps.connections.open','chat.postMessage','getMe','getWebhookInfo']);
  const hosts=['slack.com','slack.com','wss.slack.com','slack.com','api.telegram.org','api.telegram.org'];
  assert.deepEqual(resolved,hosts.map(host=>'https://'+host));
  assert.deepEqual(tunnels,hosts.map(host=>({target:host+':443',auth:undefined})));

  // A second proxy accepts only SOCKS5 domain-name requests. The tunnel
  // terminates at the same local TLS peer, with no DNS query to the outside.
  const destinations=[];
  const socks=tcpServer(socket=>{
    let greeting=true,bytes=Buffer.alloc(0);
    function handle(data){
      bytes=Buffer.concat([bytes,data]);
      if(greeting){
        if(bytes.length<2+bytes[1] || bytes.length<3)return;
        assert.equal(bytes[0],5);
        greeting=false;bytes=Buffer.alloc(0);
        socket.write(Buffer.from([5,0]));
        return;
      }
      if(bytes.length<5||bytes.length<7+bytes[4])return;
      assert.deepEqual([...bytes.subarray(0,4)],[5,1,0,3]);
      destinations.push(bytes.toString('ascii',5,5+bytes[4]));
      assert.equal(bytes.readUInt16BE(5+bytes[4]),443);
      socket.off('data',handle);
      socket.write(Buffer.from([5,0,0,1,127,0,0,1,0,0]));
      server.emit('connection',socket);
    }
    socket.on('data',handle);
  });
  t.after(()=>socks.close());
  socks.listen(0,'127.0.0.1');await once(socks,'listening');
  const socksProxy=async()=>'socks5://127.0.0.1:'+socks.address().port;
  assert.equal(await telegram.identify({credentials:{botToken:'123456:fake'},resolveProxy:socksProxy,signal}),'123456');
  assert.deepEqual(destinations,['api.telegram.org','api.telegram.org']);
});

test('SOCKS is selected explicitly, a failed resolver never falls back to a direct request',async()=>{
  const agent=await agentFor('https://slack.com',async()=>'socks5://127.0.0.1:1080');
  assert.equal(agent.constructor.name,'SocksProxyAgent');
  assert.equal(agent.shouldLookup,false);
  agent.destroy();
  for(const resolveProxy of [()=>{throw Error('private proxy');},async()=>'file:///tmp/invalid'])
    await assert.rejects(telegram.identify({credentials:{botToken:'123456:fake'},resolveProxy}),{code:'network'});
});
