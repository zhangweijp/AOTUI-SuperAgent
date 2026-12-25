// Child-only fixture. Uses the real platform modules and Office Worker. The
// Feishu fixture also rejects all non-loopback socket connections in this child.
import {mockChannels} from './slack-telegram.mjs';
let fault;
const mock=await mockChannels({
  onSend:message=>process.send({type:'sent',...message}),
  respond:record=>{
    if (!fault || fault.method!==record.method) return;
    const current=fault;
    fault=undefined;
    if (current.kind==='rate') return {body:{ok:false},status:429,headers:{'retry-after':'2'}};
    if (current.kind==='unknown') return {drop:true};
    if (current.kind==='webhook') return {body:{ok:true,result:{url:'https://example.invalid/old'}}};
    if (current.kind==='conflict') return {body:{ok:false,error_code:409},status:409};
    if (current.kind==='other') return {body:{ok:true,team_id:'T002',bot_id:'B002',user_id:'UBOT'}};
  }
});
process.on('message',m=>{
  if (m.type==='inject') mock[m.platform](m.text,m.options);
  if (m.type==='fault') fault=m;
});
process.on('disconnect',()=>void mock.close());
await import('./feishu-host.mjs');
