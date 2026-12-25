// A real WSClient with an isolated protobuf peer. Intercept the SDK's HTTP transport
// before importing the daemon. A network guard permits only loopback transports.
import {createRequire} from 'node:module';
import {Socket} from 'node:net';
import {Readable} from 'node:stream';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
const entry=process.argv[2]==='--fixture-daemon' ? pathToFileURL(process.argv.splice(2,2)[1]) :
  new URL('../../src/daemon.mjs',import.meta.url);
const resolveHost=createRequire(entry);
const {defaultHttpInstance}=resolveHost('@larksuiteoapi/node-sdk');
const require=createRequire(resolveHost.resolve('@larksuiteoapi/node-sdk'));
const {WebSocketServer} = require('ws');
const {parse} = require('protobufjs');
const Frame = parse(`syntax="proto2";
message Header {required string key=1;required string value=2;}
message Frame {required uint64 SeqID=1;required uint64 LogID=2;required int32 service=3;
required int32 method=4;repeated Header headers=5;optional bytes payload=8;}`).root.lookupType('Frame');
const original = Socket.prototype.connect;
Socket.prototype.connect = function(...args) {
  const host = args[0]?.[0]?.host ?? args[0]?.host ?? args[1];
  if (host !== '127.0.0.1') throw Error('Only loopback connections allowed');
  return original.apply(this,args);
};
const server = new WebSocketServer({host:'127.0.0.1',port:0});
await once(server,'listening');
let socket, failure;
server.on('connection',ws=>{
  socket=ws;
  process.send({type:'connected'});
  ws.on('message',buffer=>{
    const frame=Frame.decode(buffer);
    if (frame.method===1) process.send({type:'ack',id:Number(frame.SeqID),code:JSON.parse(frame.payload.toString()).code});
  });
});
process.on('disconnect',()=>{socket?.terminate();server.close()});
process.on('message',m=>{
  if(m.type==='disconnectWS') socket.terminate();
  if(m.type==='failSend') failure=m.code;
  if(m.type!=='packet') return;
  const fields = {message_id:String(m.id),sum:'1',seq:'0',type:'event',trace_id:'fixture'};
  socket.send(Frame.encode({SeqID:m.id,LogID:m.id,service:1,method:1,
    headers:Object.entries(fields).map(([key,value])=>({key,value})),payload:Buffer.from(JSON.stringify(m.packet))}).finish());
});
defaultHttpInstance.request = async ({url,data,headers})=>{
  if (url.endsWith('/callback/ws/endpoint') && data.AppSecret==='invalid-fixture')
    return {code:514,data:{},msg:'Authentication failed'};
  if (url.endsWith('/callback/ws/endpoint')) return {code:0,data:{
    URL:'ws://127.0.0.1:'+server.address().port+'/?service_id=1&device_id=1',
    ClientConfig:{PingInterval:100,ReconnectCount:3,ReconnectInterval:1,ReconnectNonce:0}}};
  if (url.endsWith('/tenant_access_token/internal')) return {code:0,tenant_access_token:'mock-only',expire:3600};
  if (!JSON.stringify(headers).includes('Bearer mock-only')) throw Error('Missing SDK auth');
  if (url.endsWith('/resources/unavailable')) throw Error('Resource denied');
  if (url.includes('/resources/')) return {data:Readable.from([Buffer.from('fixture bytes')]),headers:{}};
  if (!url.endsWith('/im/v1/messages')) throw Error('Unexpected SDK request');
  const {uuid,receive_id,content}=typeof data==='string'?JSON.parse(data):data;
  process.send({type:'sent',uuid,receive_id,text:JSON.parse(content).text,failure});
  const code=failure??0;
  failure=0;
  return {code,data:{message_id:'om_reply'}};
};
await import(entry.href);
