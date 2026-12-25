import {responsesStream} from './catalog-streams.mjs';
let step = 0;
globalThis.fetch = async (url,init) => {
  if (String(url) !== 'https://api.openai.com/v1/responses') throw Error('Unexpected endpoint');
  const body = JSON.parse(init.body);
  const names = (body.tools ?? []).map(tool => tool.name);
  const ref = init.body.match(/file_[a-f0-9]{64}/)?.[0];
  process.send({type:'model',names,ref,evidence:init.body.includes('验收证据'),tail:init.body.includes('结尾证据')});
  const args = {ref,index:1,offset:step === 0 ? 0 : 4095};
  const data = responsesStream(body.model,step < 2,'read_attachment','call_'+step,{args}).replaceAll('fc_1','fc_'+step);
  step++;
  return new Response(data,{headers:{'content-type':'text/event-stream'}});
};
await import('../../src/daemon.mjs');
