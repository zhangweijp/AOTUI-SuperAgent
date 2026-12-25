import {nativeStream,responsesStream} from './catalog-streams.mjs';
// Dedicated child process. Never forward a model request to a remote endpoint.
globalThis.fetch=async (url,init)=>{
  const provider={'api.openai.com':'openai','openrouter.ai':'openrouter','api.anthropic.com':'anthropic',
    'generativelanguage.googleapis.com':'google'}[new URL(url).hostname];
  if(provider) {
    const body=JSON.parse(init.body);
    const model=body.model??'gemini-3.1-pro-preview';
    if(![...new Headers(init.headers).values()].some(v=>v==='fixture-'+provider || v==='Bearer fixture-'+provider))
      throw Error('Wrong destination credentials');
    process.send({type:'fixture.model',model,history:/PREVIOUS_REPLY|Done|已完成/.test(JSON.stringify(body.input??body.contents??body.messages))});
    const stream=provider==='openai'?responsesStream(model,false,undefined,undefined,
      {reasoning:{type:'reasoning',id:'rs_example',encrypted_content:'private-fixture',summary:[]}}):
      provider==='openrouter'?[{role:'assistant',content:'PREVIOUS_REPLY'},{}].map((delta,i)=>
        'data: '+JSON.stringify({id:'example',model,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason:i?'stop':null}]})+'\n\n').join('')+'data: [DONE]\n\n':
      nativeStream(provider==='google',model);
    if(init.body.includes('private-fixture')) throw Error('Foreign encrypted reasoning leaked');
    return new Response(stream,{headers:{'content-type':'text/event-stream'}});
  }
  if(String(url)==='https://api.deepseek.com/anthropic/v1/messages') {
    const body=JSON.parse(init.body);
    if(body.thinking?.type!=='enabled'||!body.output_config?.effort||body.reasoning_effort!==undefined)
      throw Error('Expected Harness Messages reasoning controls');
    process.send({type:'fixture.model',model:body.model,effort:body.output_config.effort});
    return new Response(nativeStream(false,body.model),{headers:{'content-type':'text/event-stream'}});
  }
  if(String(url)!=='https://api.deepseek.com/chat/completions') throw Error('Unexpected recipient');
  const body=JSON.parse(init.body);
  process.send({type:'fixture.model',model:body.model,effort:body.reasoning_effort});
  const frame=(delta,finish_reason)=>'data: '+JSON.stringify({id:'example',model:body.model,
    object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}]})+'\n\n';
  return new Response(frame({role:'assistant',content:'Done'},null)+frame({},'stop')+'data: [DONE]\n\n',
    {headers:{'content-type':'text/event-stream'}});
};
await import('../../src/daemon.mjs');
