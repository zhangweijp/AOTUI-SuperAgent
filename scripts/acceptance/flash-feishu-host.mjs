// Keep the real SDK / channel transports connected to loopback fixtures only.
// Hold each mock DeepSeek request until the parent releases the next step.
import assert from 'node:assert/strict';

const multi=process.argv[2]==='--four-channels';
if(multi)process.argv.splice(2,1);
const pending = new Map();
let next = 0;
globalThis.fetch = async (url,init) => {
  assert.equal(String(url),'https://api.deepseek.com/anthropic/v1/messages');
  const key=next++;
  return new Promise((resolve,reject)=>{
    pending.set(key,resolve);
    init.signal?.addEventListener('abort',()=>{pending.delete(key);reject(init.signal.reason);},{once:true});
    process.send({type:'wire',key,body:JSON.parse(init.body)});
  });
};
process.on('message',async event=>{
  if(event.type==='answer'){
    pending.get(event.key)(new Response(event.data,{headers:{'content-type':'text/event-stream'}}));
    pending.delete(event.key);
  }
});
if (multi) await import('../../super-agent-host/test/fixtures/channels-host.mjs');
else await import('../../super-agent-host/test/fixtures/feishu-host.mjs');
