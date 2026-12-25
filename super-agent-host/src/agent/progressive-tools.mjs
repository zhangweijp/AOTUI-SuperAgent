import { isDeepStrictEqual } from 'node:util';
import { hashValue } from '../storage/files.mjs';
import { catalogRoute, matchesCatalogEndpoint } from '../model/provider-catalog.mjs';
import { previousCommittedAttempt } from './context-meter.mjs';
import { projectToolUpdates } from './upstream/tool-updates.mjs';

// AgentOrientedTUI bcce5b06 plugins/dsh-plugin/tool-order.overlay.yml
// (Apache-2.0). Order the actual winners only. Never install a missing tool.
const resident = new Map([
  'system-open_app','system-close_app','system-collapse_app','system-expand_app',
  'system-collapse_view','system-expand_view','system-close_view','system-edit_text',
  'system-inspect_ref','system-read_window_budget',
  'list_skills','search_skills','read_skill','install_skill','renew_skill','uninstall_skill',
  'web_search','web_fetch','web_read','read_attachment',
].map((name,i)=>[name,i]));
export const compareTools = (a,b) => (resident.get(a) ?? Infinity) - (resident.get(b) ?? Infinity) ||
  (a < b ? -1 : a > b ? 1 : 0);

// AgentOrientedDSH 2f9dbf63c2 llm-deepseek/src/models.ts. Use the persisted
// route, before catalogDriverConfig maps all Messages endpoints to anthropic.
const updatesByModel = new Map([['deepseek-flash','addition-only']]);
export function toolUpdateMode(profile) {
  if (profile.providerId === 'deepseek-official' &&
      matchesCatalogEndpoint(catalogRoute(profile.providerId),profile.baseURL.replace(/\/$/,'')))
    return updatesByModel.get(profile.modelId);
}

const unsupported = new WeakMap();
const bounded = state => state.definitions.length <= 128 && state.changes.length <= 64 &&
  Buffer.byteLength(JSON.stringify(state)) <= 32768;
const sign = tool => hashValue(JSON.stringify(tool, (_key,value) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])) : value));

function project(history, definitions, current, mode) {
  const messages = history.changes.map(([id,add,remove])=>({role:'developer',id,content:[
    ...add.map(toolName=>({type:'tool-addition',toolName})),
    ...remove.map(toolName=>({type:'tool-removal',toolName})),
  ]}));
  const result = projectToolUpdates(messages,current,mode,{
    tools:history.base.map(name=>definitions.get(name)), retainRemovals:true,
    updates:history.changes.map(([messageId,add])=>({messageId,additions:add.map(name=>definitions.get(name))})),
  });
  // Adapt serialize.ts to the Driver's already verified Messages schemas.
  return {
    tools:result.tools.map(({deferLoading,...tool})=>deferLoading ? {...tool,defer_loading:true} : tool),
    updates:result.messages.map(({id,content})=>({after:id,content:content.map(block=>{
      if (block.type==='text') return block;
      return {type:block.type==='tool-addition'?'tool_addition':'tool_removal',
        tool:{type:'tool_reference',name:block.toolName}};
    })})),
  };
}

// One driver, one workspace/employee. Only names, digests and replay positions
// enter H. Hidden schemas can only come from this driver's last committed wire.
// Following a restart all referenced definitions must be available again.
export function createToolHistory({store,agent,profile,readToolScope}) {
  const mode=toolUpdateMode(profile);
  if (!mode) return;
  const route=hashValue([store.spaceId,agent.agentId,profile.profileId,profile.revision,profile.providerId,profile.modelId,profile.baseURL]);
  let committed, sample, pending;
  function scope() {
    const grants=store.listInstallations(agent.agentId).map(i=>[i.installationId,i.incarnationId,
      i.grantId,i.grantRevision,i.grantStatus,i.enabled,i.toolsEnabled]);
    const instances=(readToolScope?.() ?? []).map(identity=>hashValue(identity)).sort();
    return {authority:hashValue([route,agent.tenantId,agent.controlRevision,grants]),instances};
  }
  function begin(session,checkpoint) {
    pending=undefined;
    const previous=previousCommittedAttempt(store,session,agent,profile);
    const state=previous?.toolHistory;
    sample={prior:state && previous.toolHistoryDigest===sign([previous.attempt.inputDigest,state]) ? state : undefined,
      count:session.publicationSeq-(checkpoint?.coveredThroughSeq??0),sessionId:session.sessionId};
    if (committed?.requestId!==session.sourceRequestId || !sample.prior) committed=undefined;
  }
  function prepare(tools,count) {
    pending=undefined;
    if (!sample || unsupported.get(store)?.get(agent.agentId)===route || !tools.length || count!==sample.count) return;
    const binding=scope();
    const authority=hashValue([binding.authority,sample.sessionId,mode]);
    const current=new Map(tools.map(t=>[t.name,t]));
    const names=[...current.keys()];
    const signatures=tools.map(t=>[t.name,sign(t)]);
    function stage(state,definitions) {
      const plan=project(state,definitions,tools,mode);
      pending={binding,state,definitions,plan};
      return plan;
    }
    function baseline() {
      const state={authority,instances:binding.instances,definitions:signatures,base:names,active:names,changes:[]};
      if (bounded(state)) return stage(state,current);
    }
    const prior=sample.prior;
    if (!prior || prior.authority!==authority || !prior.base.length ||
        prior.instances.some(instance=>!binding.instances.includes(instance)) ||
        prior.changes.some(([after])=>after>=count)) return baseline();
    const definitions=new Map(), liveDigests=new Map(signatures);
    let hiddenBytes=0;
    for (const [name,digest] of prior.definitions) {
      const cached=committed?.definitions.get(name);
      if (current.has(name)) {
        if (liveDigests.get(name)!==digest) return baseline();
      } else {
        // A missing schema, unidentified instance or excessive hidden payload
        // makes retention unsafe or too costly. Current tools remain intact.
        if (!readToolScope || !cached || sign(cached)!==digest) return baseline();
        hiddenBytes+=Buffer.byteLength(JSON.stringify(cached));
        if (hiddenBytes>65536) return baseline();
      }
      definitions.set(name,cached ?? current.get(name));
    }
    const active=new Set(prior.active);
    const add=names.filter(name=>!active.has(name));
    const remove=prior.active.filter(name=>!current.has(name));
    // Disappearance of a Host capability is never a temporary view change.
    if (remove.some(name=>resident.has(name) && !name.startsWith('system-'))) return baseline();
    const changes=[...prior.changes];
    if (add.length || remove.length) {
      if (!count) return baseline();
      changes.push([count,add,remove]);
    }
    const entries=[...prior.definitions];
    for (const [name,digest] of signatures) if (!definitions.has(name)) {
      definitions.set(name,current.get(name));
      entries.push([name,digest]);
    }
    const state={authority,instances:binding.instances,definitions:entries,base:prior.base,active:names,changes};
    return bounded(state) ? stage(state,definitions) : baseline();
  }
  function verify(body) {
    const updates=[];
    let after=0;
    for (const turn of body.messages) {
      if (turn.role==='assistant') after++;
      if (turn.role==='system') updates.push({after,content:turn.content});
    }
    if (!pending && !updates.length && !body.tools?.some(tool=>tool.defer_loading)) return;
    if (!pending || !isDeepStrictEqual(body.tools,pending.plan.tools) ||
        !isDeepStrictEqual(updates,pending.plan.updates) || !isDeepStrictEqual(pending.binding,scope()))
      throw Object.assign(new Error('Unverified tool projection.'),{code:'HOST_TOOL_PROJECTION_CHANGED'});
    return pending;
  }
  return {begin,prepare,verify,
    evidence(inputDigest,{state}) {
      return {toolHistory:state,toolHistoryDigest:sign([inputDigest,state])};
    },
    commit(requestId,projection) {
      committed=projection && {requestId,definitions:projection.definitions};
      pending=undefined;
    },
    disable() {
      if (!unsupported.has(store)) unsupported.set(store,new Map());
      unsupported.get(store).set(agent.agentId,route);
      pending=committed=undefined;
    },
  };
}
