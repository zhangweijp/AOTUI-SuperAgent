import {responsesStream} from './catalog-streams.mjs';
let step=0,restored=false;
globalThis.fetch=async(url,init)=>{
  const body=JSON.parse(init.body);
  if(String(url)==='https://api.deepseek.com/v1/tools/search'){
    process.send({type:'search',keys:Object.keys(body),correct:new Headers(init.headers).get('authorization')==='Bearer search-only'});
    return Response.json({results:[{url:'https://1.1.1.1/report',title:'Sample',date:null,snippet:'Market evidence'}]});
  }
  if(String(url)==='https://api.deepseek.com/v1/tools/fetch'){
    process.send({type:'page',keys:Object.keys(body),correct:body.url==='https://1.1.1.1/report'&&new Headers(init.headers).get('authorization')==='Bearer search-only'});
    return Response.json({content:'Verified original page'+'汉'.repeat(14000)+'中段独有事实'+'字'.repeat(14000)+'原文终点'});
  }
  if(String(url)!=='https://api.openai.com/v1/responses')throw Error('Unexpected endpoint');
  const names=(body.tools??[]).map(t=>t.name);
  if(!names.length){
    process.send({type:'summary'});
    return new Response(responsesStream(body.model,false),{headers:{'content-type':'text/event-stream'}});
  }
  if(!step&&init.body.includes('原文终点')){
    step++;restored=true;
    return Response.json({error:{code:'context_length_exceeded',message:'Maximum context length exceeded'}},{status:400});
  }
  process.send({type:'model',names,evidence:init.body.includes('Market evidence'),page:init.body.includes('Verified original page'),middle:init.body.includes('中段独有事实'),tail:init.body.includes('原文终点'),readEnd:init.body.includes('nextOffset=end'),leak:init.body.includes('search-only')});
  const ref=init.body.match(/web_[0-9a-f]{32}/)?.[0];
  const actions=[['web_search',{queries:['public markets']}],['web_fetch',{url:'https://1.1.1.1/report'}],
    ['web_read',{ref,offset:13000}],['web_read',{ref,offset:26000}]];
  const [tool,args]=restored?(step===1?['web_read',{ref,offset:13000}]:[]):actions[step]??[];
  const data=responsesStream(body.model,!!tool,tool,(restored?'resumed_':'call_')+step,{args}).replaceAll('fc_1','fc_'+step);
  step++;
  return new Response(data,{headers:{'content-type':'text/event-stream'}});
};
await import('../../src/daemon.mjs');
