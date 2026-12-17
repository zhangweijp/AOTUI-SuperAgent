import assert from 'node:assert/strict';

const projection = packet => packet.wire.messages.filter(m=>m.role==='user' && typeof m.content==='string').map(m=>m.content).join('\n');
function blocks(packet, tag) {
  return [...projection(packet).matchAll(new RegExp('<'+tag+'\\b([^>]*)>([\\s\\S]*?)</'+tag+'>','g'))].map(([,attrs,body])=>
    ({...Object.fromEntries([...attrs.matchAll(/(\w+)="([^"]*)"/g)].map(([,key,value])=>[key,value])),body:body.trim()}));
}
const memoryViews = packet => blocks(packet,'view').filter(view=>view.app_name==='memory');
function view(packet, type) {
  const found = memoryViews(packet).find(row=>row.view_type===type);
  assert.ok(found,'Missing current Memory '+type);
  return found;
}
let callSequence = 0;
async function step(actor, name, args, type, refSlots = []) {
  const packet = await actor.take(), call = 'resident-step-'+(++callSequence);
  const declared = packet.wire.tools?.find(item=>item.function.name===name)?.function;
  assert.ok(declared,name+' not offered on the actual request');
  const body = typeof args==='function' ? args(packet) : args;
  const input = type ? {args:body,refSlots,...(declared.parameters.required?.includes('view_id') && {view_id:view(packet,type).view_id})} : body;
  actor.release(packet,[{id:call,name,args:input}]);
  const following = await actor.take();
  const output = following.wire.messages.find(m=>m.role==='tool' && m.tool_call_id===call);
  assert.ok(output,'Missing delivered result from '+name);
  const wireResult = JSON.parse(output.content), value = wireResult.result ?? wireResult;
  assert.equal(wireResult.code,undefined,name);
  assert.ok(value && typeof value==='object' && value.success!==false,name);
  return {packet,following,call,data:value};
}

const openMemory = actor => step(actor,'system-open_app',{installation_id:'memory'});
const native = (actor,type,tool,args,refs) => step(actor,'memory-'+type+'-'+tool,args,type,refs);

export { projection, blocks, memoryViews, view, step, openMemory, native };
