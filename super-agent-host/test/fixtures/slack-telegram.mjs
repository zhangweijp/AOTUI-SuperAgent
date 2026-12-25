// Install only inside an isolated test process. Route the actual HTTPS request
// options (including ws's Upgrade) through one loopback HTTP server.
import http from 'node:http';
import https from 'node:https';
import {once} from 'node:events';
import {WebSocketServer} from 'ws';

export async function mockChannels({onSend,respond}={}) {
  const requests=[], sent=[], acks=[], updates=[], waiting=new Set();
  let telegramId=0, slackId=0, envelope=0;
  const server=http.createServer(async (req,res)=>{
    const chunks=[];
    for await(const part of req)chunks.push(part);
    const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):{};
    const method=req.url.split('/').pop();
    const record={method,body,headers:req.headers,url:req.url};
    requests.push(record);
    function reply(data,status=200,headers={}) {
      res.writeHead(status,{'content-type':'application/json',...headers});
      res.end(Buffer.isBuffer(data)?data:JSON.stringify(data));
    }
    const custom=await respond?.(record);
    if(custom?.drop)return req.socket.destroy();
    if(custom)return reply(custom.body,custom.status,custom.headers);
    if(method==='auth.test')return reply({ok:true,user_id:'UBOT',bot_id:'B001',team_id:'T001'});
    if(method==='apps.connections.open')return reply({ok:true,url:'wss://wss.slack.com/link/?ticket=mock'});
    if(method==='getMe')return reply({ok:true,result:{is_bot:true,id:123456,username:'example_bot'}});
    if(method==='getWebhookInfo')return reply({ok:true,result:{url:''}});
    if(method==='getUpdates'){
      const offset=body.offset??0;
      while(updates[0]?.update_id<offset)updates.shift();
      const flush=()=>reply({ok:true,result:updates.slice(0,100)});
      if(updates.length)return flush();
      const timer=setTimeout(flush,1000);
      waiting.add(flush);
      res.once('close',()=>{waiting.delete(flush);clearTimeout(timer);});
      return;
    }
    if(method==='chat.postMessage'||method==='sendMessage'){
      const event={platform:method==='sendMessage'?'telegram':'slack',
        chat:String(body.channel??body.chat_id),text:body.text,uuid:body.client_msg_id};
      sent.push(event);
      onSend?.(event);
      return reply({ok:true,result:{message_id:sent.length},ts:'123.001',channel:body.channel});
    }
    if(method==='getFile')return reply({ok:true,result:{file_id:body.file_id,file_path:'documents/file_1.txt',file_size:5}});
    if(req.method==='GET')return reply(Buffer.from('hello'),200,{'content-type':'text/plain'});
    reply({ok:false},404);
  });
  const ws=new WebSocketServer({server});
  ws.on('connection',client=>{
    client.on('message',raw=>acks.push(JSON.parse(String(raw))));
    client.send(JSON.stringify({type:'hello',connection_info:{app_id:'A001'}}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  const original=https.request;
  https.request=function(options,...rest){
    const host=options.hostname??options.host;
    if(host!=='api.telegram.org'&&!/^(?:[\w-]+\.)*slack(?:-files)?\.com$/.test(host))
      return original.call(this,options,...rest);
    return http.request({hostname:'127.0.0.1',port,method:options.method,path:options.path,agent:false,
      headers:{...options.headers,host},signal:options.signal,timeout:options.timeout},...rest);
  };
  function frame(data){
    if(!ws.clients.size)throw Error('Wait for Slack online');
    for(const client of ws.clients)client.send(JSON.stringify(data));
  }
  function update(data){
    updates.push(data);
    for(const flush of waiting){waiting.delete(flush);flush();}
  }
  return {
    requests,sent,acks,frame,update,ws,
    slack(text,{open='U001',chat='D001',id='Ev'+(++slackId),createdAt=Date.now(),event={},payload={}}={}){
      frame({type:'events_api',envelope_id:'env-'+(++envelope),payload:{
        type:'event_callback',event_id:id,team_id:'T001',api_app_id:'A001',
        authorizations:[{team_id:'T001',user_id:'UBOT',is_bot:true}],
        event:{type:'message',channel_type:'im',channel:chat,user:open,text,ts:(createdAt/1000).toFixed(6),...event},...payload}});
    },
    telegram(text,{open='456',id=++telegramId,createdAt=Date.now(),message={}}={}){
      telegramId=Math.max(id,telegramId);
      update({update_id:id,message:{message_id:id,from:{id:Number(open),is_bot:false},
        chat:{type:'private',id:Number(open)},text,date:Math.floor(createdAt/1000),...message}});
    },
    async close(){
      https.request=original;
      for(const client of ws.clients)client.terminate();
      ws.close();
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
    },
  };
}
