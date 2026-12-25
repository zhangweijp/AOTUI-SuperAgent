import {session,appId,secret} from './feishu-session.mjs';
import {until} from './real-host.mjs';
import assert from 'node:assert/strict';

export const credentials={
  feishu:{appId,secret},
  slack:{appToken:'xapp-1-fake',botToken:'xoxb-test'},
  telegram:{botToken:'123456:fake'}
};

export async function channelsSession() {
  const h=await session({multi:true,app:process.env.AOTUI_DESKTOP_TEST_APP});
  let sequence=0;
  const state=p=>h.api(h.base+p);
  const change=async(p,action,values={},code)=>h.api(h.base+p,{revision:(await state(p)).revision,action,...values},code);
  const inject=async(platform,text,options={})=>{
    if(platform==='feishu') return h.incoming(options.id??'msg'+(++sequence),text);
    h.command({type:'inject',platform,text,options:{id:platform==='telegram'?++sequence:'Ev'+(++sequence),...options}});
  };
  const online=p=>until(()=>state(p),s=>s.connection==='online',p+' ready');
  async function bind(p,options={}) {
    await online(p);
    const {code}=await change(p,'pair');
    await inject(p,code,options);
    const {requestedAt}=await until(()=>state(p),x=>x.requestedAt,p+' pairing');
    assert.ok((await change(p,'confirm',{requestedAt})).bound);
    return code;
  }
  async function enable(p){
    await change(p,'save',credentials[p]);
    return bind(p);
  }
  return {...h,inject,state,change,bind,online,enable};
}
