import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { createScheduler } from '../../super-agent-host/src/agent/scheduler.mjs';
import { startHostProcess } from '../../super-agent-host/src/launcher/index.mjs';
import { openRouterBaseURL, readFreeModel } from '../../super-agent-host/src/model/free-openrouter.mjs';
import { modelKeyFiles, readFreeTestCredential } from '../../super-agent-host/src/model/profiles.mjs';
import { createAttentionRequestId, openHostFromParent, provisionHostSpace } from '../../super-agent-host/src/storage/index.mjs';
import { boundedIssueCode } from './journal-evidence.mjs';
import { verify } from './local-host.mjs';

const help='node scripts/acceptance/run-generic-probe.mjs --model <author/model:free> --key-file <private test .env> [--out <new directory>] [--timeout-seconds 240]';
const namedFree=/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*:free$/i;
const roles=['alpha','beta'], tool='probe-Inbox-record';
const entry=fileURLToPath(import.meta.url), modulePath=fileURLToPath(new URL('../../super-agent-host/test/fixtures/attention-probe.mjs',import.meta.url));
const readJSON=path=>JSON.parse(readFileSync(path,'utf8'));
const digest=value=>createHash('sha256').update(value).digest('hex');
const codes=new Set(['MISSING_EXPLICIT_FREE_MODEL','PROVIDER_CATALOG_UNAVAILABLE','FREE_MODEL_UNVERIFIED','CREDENTIAL_UNAVAILABLE',
  'PROBE_WIRE_UNBOUND','FREE_ROUTE_UNVERIFIED','OUTBOX_ORIGIN_MISMATCH','HOST_EXIT_UNCONFIRMED','HOST_DRAIN_UNCONFIRMED','SCENARIO_TIMEOUT',
  'SCENARIO_INTERRUPTED','PROBE_NOT_RECORDED','DUPLICATE_PROBE_EFFECT','PROBE_EVIDENCE_INCOMPLETE','HOST_CHILD_FAILED','PRIVATE_SPACE_CLEANUP_FAILED',
  'PROVIDER_AUTH_OR_CONFIG_ERROR','EXECUTION_BLOCKED']);
const safeReason=code=>codes.has(code)?code:'PROBE_EVIDENCE_INCOMPLETE';

export function probeOptions(args) {
  const {values}=parseArgs({args,strict:true,options:{model:{type:'string'},'key-file':{type:'string'},out:{type:'string'},
    'timeout-seconds':{type:'string'},help:{type:'boolean'}}});
  if(values.help) return {help:true};
  verify(namedFree.test(values.model??'') && values['key-file'],'MISSING_EXPLICIT_FREE_MODEL');
  const timeout=Number(values['timeout-seconds']??240);
  verify(Number.isSafeInteger(timeout) && timeout>0 && timeout<=86400,'INVALID_CLI');
  return {model:values.model,keyFile:resolve(values['key-file']),timeoutMs:timeout*1000,out:values.out && resolve(values.out)};
}

// Compare the actual assistant/tool pair with the original G. Never put provider bodies or free-form call IDs in a report.
export function hasOriginalReplay(messages,unit,operation) {
  const call=unit.messages.find(m=>m.role==='assistant')?.content?.find?.(p=>p.type==='tool-call' && p.toolCallId===operation.toolCallId);
  const result=unit.messages.find(m=>m.role==='tool')?.content?.find?.(p=>p.type==='tool-result' && p.toolCallId===operation.toolCallId);
  if(call?.toolName!==tool || result?.toolName!==tool || result.output?.type!=='json') return false;
  for(const [index,message] of messages.entries()) {
    const original=message.role==='assistant' && message.tool_calls?.find(c=>c.id===call.toolCallId && c.function?.name===tool);
    if(!original) continue;
    try {
      if(!isDeepStrictEqual(JSON.parse(original.function.arguments),call.input)) return false;
      for(let i=index+1;messages[i]?.role==='tool';i++) {
        if(messages[i].tool_call_id===call.toolCallId) return isDeepStrictEqual(JSON.parse(messages[i].content),result.output.value);
      }
    } catch {return false;}
  }
  return false;
}

function makeApp(root,actors) {
  const effects=join(root,'probe.effects'), outbox=join(root,'probe.outbox');
  function materialize(actor,createdAt) {
    const inst=actor.inst;
    const row={agentId:inst.agentId,installationId:inst.installationId,incarnationId:inst.incarnationId,grantId:inst.grantId,
      requestId:createAttentionRequestId(inst.grantId),createdAt,tenantId:inst.tenantId};
    writeFileSync(actor.inbox,JSON.stringify(row),{flag:'wx',mode:0o600,flush:true});
    actor.requestId=row.requestId;
  }
  materialize(actors.alpha,Date.now()); // The only seeded event. The installed Probe Worker authors the downstream Outbox.
  return {effects,outbox,definition:{name:'probe',appDefinitionId:'probe',modulePath,viewType:'Inbox',
    listOutbox() {
      if(!actors.beta.requestId && existsSync(outbox)) {
        const event=readJSON(outbox);
        verify(event.sender==='alpha' && event.recipient==='beta' && event.sourceRequestId===actors.alpha.requestId &&
          Number.isSafeInteger(event.createdAt),'OUTBOX_ORIGIN_MISMATCH');
        materialize(actors.beta,event.createdAt);
      }
      return Object.values(actors).filter(actor=>actor.requestId && !actor.acked).map(actor=>readJSON(actor.inbox));
    },
    onAccept(row) {const actor=actors[row.agentId];verify(row.requestId===actor.requestId,'OUTBOX_ORIGIN_MISMATCH');actor.acked=true;},
    onHandoff(row) {
      const actor=actors[row.agentId];
      verify(row.requestId===actor.requestId && row.grantId===actor.inst.grantId &&
        row.incarnationId===actor.inst.incarnationId,'OUTBOX_ORIGIN_MISMATCH');
      actor.handoff=row.attentionId;
    },
    prepare({agent,resource}) {
      const publication=join(root,resource.resourceRunId+'.publication');
      return {publication,config:{agentId:agent.agentId,inbox:actors[agent.agentId].inbox,publication,effects,
        ...(agent.agentId==='alpha' && {downstreamOutbox:outbox})}};
    },
    readPublication({launch,requestIds}) {
      const published=readJSON(launch.publication);
      return {sourceEpoch:published.sourceEpoch,requestIds:requestIds.filter(id=>id===published.requestId)};
    }}};
}

// Only this isolated, exclusively owned child observes transport. The original fetch is called with the unmodified request.
export async function runProbeHost(root,{model,keyFile,timeoutMs},signal) {
  verify(namedFree.test(model) && keyFile,'MISSING_EXPLICIT_FREE_MODEL');
  const report={format:1,scenario:'generic-probe',status:'INCOMPLETE',model,agents:{}};
  const transport=globalThis.fetch, arms=new Map(), actors={};
  let store,scheduler,app,wireError;
  function observeReport() {
    const records=app && existsSync(app.effects)?readFileSync(app.effects,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
    for(const id of roles) {
      const a=actors[id];if(!a) continue;
      const operations=a.operations.map(opId=>store.getOperation(opId));
      const succeeded=operations.filter(o=>o.status==='succeeded' && o.grantId===a.inst.grantId && o.incarnationId===a.inst.incarnationId);
      const op=succeeded[0]??operations.at(-1);
      const req=op && store.getModelRequest(op.requestId);
      const replay=a.replays.find(r=>{const accepted=store.getModelRequest(r.requestId);return r.operationId===op?.operationId &&
        accepted.status==='accepted' && accepted.acceptedAttempt===r.attemptOrdinal;});
      const resources=store.listResources(id);
      const count=records.filter(r=>r.agentId===id && r.requestId===a.requestId).length;
      const activity=scheduler?.activity({agentId:id});
      report.agents[id]={desktopId:a.inst.desktopId,installationId:a.inst.installationId,incarnationId:a.inst.incarnationId,grantId:a.inst.grantId,
        requestId:a.requestId??null,attentionId:a.handoff??null,handoffModelRequestId:a.covered?.attentionId===a.handoff?a.covered?.requestId??null:null,
        attempts:a.attempts,wireSends:a.sends,httpStatuses:a.http,
        operationCount:operations.length,successfulOperations:succeeded.length,effects:count,operationId:op?.operationId??null,operationState:op?.status??null,
        originalModelRequestId:req?.requestId??null,toolRound:!!req && store.getRunSettlement(id,req.runId)?.kind==='tool-round',
        nativeFact:!!op && op.grantId===a.inst.grantId && op.incarnationId===a.inst.incarnationId &&
          store.getOperationFacts(op.operationId).some(f=>f.source==='aotui_runtime' && f.status==='succeeded'),
        replayModelRequestId:replay?.requestId??null,finalModelRequestId:a.final??null,
        blockingReason:activity?.blockingReason??null,issue:activity?.blockingDetail?boundedIssueCode(activity.blockingDetail):null,
        desktopReleased:store.getLastDesktopCloseReport(id)?.resourcesReleased??false,resources:resources.map(r=>({resourceRunId:r.resourceRunId,state:r.status}))};
    }
    if(actors.beta?.requestId) report.outbox={sourceRequestId:actors.alpha.requestId,recipientRequestId:actors.beta.requestId};
    const rows=Object.values(report.agents);
    if(rows.some(row=>row.effects>1 || row.successfulOperations>1)) return ['FAIL','DUPLICATE_PROBE_EFFECT'];
    if(rows.some(row=>row.handoffModelRequestId && row.finalModelRequestId && !row.effects && !row.successfulOperations)) return ['FAIL','PROBE_NOT_RECORDED'];
    if(rows.length===2 && rows.every(row=>row.finalModelRequestId)) {
      const good=records.length===2 && report.outbox && rows.every(r=>r.handoffModelRequestId && r.effects===1 && r.operationState==='succeeded' && r.toolRound && r.nativeFact && r.replayModelRequestId);
      return good?['PASS']:['FAIL','PROBE_EVIDENCE_INCOMPLETE'];
    }
    if(rows.some(r=>r.blockingReason==='provider_auth_or_config_error')) return ['INCOMPLETE','PROVIDER_AUTH_OR_CONFIG_ERROR'];
    if(rows.some(r=>r.blockingReason==='recovery_blocked' || r.blockingReason==='resource_blocked')) return ['INCOMPLETE','EXECUTION_BLOCKED'];
  }
  try {
    store=await openHostFromParent(root);
    for(const wait of [0,750,2000]) {
      if(wait) await delay(wait,undefined,{signal});
      try {verify((await readFreeModel({modelId:model})).id===model,'FREE_MODEL_UNVERIFIED');break;}
      catch(error) {
        verify(error.code==='PROVIDER_CATALOG_UNAVAILABLE','FREE_MODEL_UNVERIFIED');
        if(wait===2000) throw error;
      }
    }
    const vault=modelKeyFiles(root);
    const profile=store.putModelProfile({operationKey:'probe-profile',providerId:'openrouter',modelId:model,baseURL:openRouterBaseURL,
      credentialRef:vault.put('probe-profile',readFreeTestCredential(keyFile))});
    report.hostEpoch=store.hostEpoch;
    for(const id of roles) {
      const inst=store.ensureAgentBinding({agentId:id,name:id,tenantId:'probe',installationId:'inbox-'+id,appDefinitionId:'probe',modelProfileId:profile.profileId,
        instructions:'You handle events in the Probe Inbox. Record each currently displayed new event exactly once, using the tools available to you. Once its recorded receipt appears in your history, finish with a brief confirmation.'});
      actors[id]={inst,inbox:join(root,id+'.inbox'),attempts:0,sends:0,http:{},operations:[],replays:[]};
    }
    app=makeApp(root,actors);
    globalThis.fetch=async(url,init)=>{
      const endpoint=url instanceof Request?url.url:String(url);
      if(endpoint===openRouterBaseURL+'/models') return transport(url,init);
      try {
        verify(endpoint===openRouterBaseURL+'/chat/completions' && init?.redirect==='error' && typeof init.body==='string','FREE_ROUTE_UNVERIFIED');
        const body=JSON.parse(init.body), route=body.provider;
        verify(body.model===model && isDeepStrictEqual(body.modalities,['text']) && isDeepStrictEqual(route,
          {require_parameters:true,allow_fallbacks:false,max_price:{prompt:0,completion:0,request:0,image:0}}),'FREE_ROUTE_UNVERIFIED');
        const hash=digest(init.body), arm=arms.get(hash);
        verify(arm && arm.inputBytes===Buffer.byteLength(init.body),'PROBE_WIRE_UNBOUND');
        arms.delete(hash);
        const actor=actors[arm.agentId];
        actor.sends++;
        for(const operationId of actor.operations) {
          const op=store.getOperation(operationId);
          const unit=store.listInteractionHistory(arm.agentId).find(u=>u.requestId===op.requestId);
          if(op.status==='succeeded' && unit && unit.sessionId===arm.sessionId && unit.publicationSeq<=arm.publicationSeq && op.requestId!==arm.requestId &&
              hasOriginalReplay(body.messages,unit,op)) actor.replays.push({operationId,requestId:arm.requestId,attemptOrdinal:arm.attemptOrdinal});
        }
        const response=await transport(url,init);
        actor.http[response.status]=(actor.http[response.status]??0)+1;
        return response;
      } catch(error) {if(codes.has(error.code)) wireError=error.code;throw error;}
    };
    scheduler=createScheduler({root,vault,freeModelsOnly:true,maxConcurrentRuns:1,maxWorkers:1,applications:[app.definition],events:{invalidate(){}},store:{...store,
      armModelAttempt(input) {
        const saved=store.armModelAttempt(input);
        actors[input.agentId].attempts++;
        arms.set(input.inputDigest,input);
        return saved;
      },
      recordAcceptedResponse(input) {
        const saved=store.recordAcceptedResponse(input);
        const actor=actors[store.getModelRequest(input.requestId).agentId];
        if(input.coveredAttentionIds.length===1) actor.covered={attentionId:input.coveredAttentionIds[0],requestId:input.requestId};
        for(const op of saved.operations) if(op.publicToolName===tool && !actor.operations.includes(op.operationId)) actor.operations.push(op.operationId);
        return saved;
      },
      recordRunSettlement(input) {
        const saved=store.recordRunSettlement(input);
        if(input.kind==='normal-final') actors[input.agentId].final=store.getSession(input.agentId).sourceRequestId;
        return saved;
      }}});
    await scheduler.start();
    const until=Date.now()+timeoutMs;
    for (;;) {
      signal?.throwIfAborted();
      if(wireError) verify(false,wireError);
      const outcome=observeReport();
      if(outcome) {report.status=outcome[0];if(outcome[1]) report.reason=outcome[1];break;}
      if(Date.now()>=until) {report.reason='SCENARIO_TIMEOUT';break;}
      await delay(200,undefined,{signal});
    }
  } catch(error) {report.reason=signal?.aborted?'SCENARIO_INTERRUPTED':safeReason(error.code);}
  finally {
    try {
      if(scheduler) {
        await scheduler.close();
        observeReport();
        report.resourcesReleased=Object.values(report.agents).every(a=>a.resources.every(r=>r.state==='released') && (!a.resources.length || a.desktopReleased));
        if(!report.resourcesReleased) {report.status='INCOMPLETE';report.reason='HOST_DRAIN_UNCONFIRMED';}
      }
    } catch {report.status='INCOMPLETE';report.reason='HOST_DRAIN_UNCONFIRMED';}
    finally {globalThis.fetch=transport;store?.close();}
  }
  return report;
}

export async function runGenericProbe(opt) {
  verify(process.versions.node.split('.')[0]==='24','NODE_24_REQUIRED');
  verify(namedFree.test(opt.model) && opt.keyFile && Number.isSafeInteger(opt.timeoutMs) && opt.timeoutMs>0,'MISSING_EXPLICIT_FREE_MODEL');
  const parent=realpathSync(tmpdir()), output=opt.out??mkdtempSync(join(parent,'aotui-probe-report-'));
  if(opt.out) mkdirSync(output,{mode:0o700});
  const work=mkdtempSync(join(parent,'aotui-probe-private-')), root=join(work,'space');
  let owner,timer,force,report,exit,interrupted;
  const stop=reason=>{
    if(interrupted) return;
    interrupted=reason;
    if(owner?.child.connected) owner.child.send({type:'probe.stop'},()=>{});
    force=setTimeout(()=>owner?.child.kill('SIGKILL'),15000);
  };
  const interrupt=()=>stop('SCENARIO_INTERRUPTED');
  try {
    provisionHostSpace(root);
    owner=startHostProcess({root,entry,args:['--probe-child',root,opt.model,opt.keyFile,String(opt.timeoutMs)],stdio:['ignore','ignore','ignore','ipc']});
    owner.child.on('message',msg=>{if(msg?.type==='probe.report') report=msg.report;});
    process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);
    timer=setTimeout(()=>stop('SCENARIO_TIMEOUT'),opt.timeoutMs);
    exit=await owner.exited;
  } catch(error) {
    report??={format:1,scenario:'generic-probe',status:'INCOMPLETE',model:opt.model,reason:safeReason(error.code)};
  } finally {
    clearTimeout(timer);clearTimeout(force);
    process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);
    report??={format:1,scenario:'generic-probe',status:'INCOMPLETE',model:opt.model,reason:interrupted??'HOST_CHILD_FAILED'};
    if(!exit || exit.code!==0) {report.status='INCOMPLETE';report.reason=interrupted??'HOST_EXIT_UNCONFIRMED';}
    else if(interrupted) {report.status='INCOMPLETE';report.reason=interrupted;}
    if(!owner || exit) {
      try {rmSync(work,{recursive:true,force:true});}
      catch {report.status='INCOMPLETE';report.reason='PRIVATE_SPACE_CLEANUP_FAILED';}
    }
    writeFileSync(join(output,'report.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
  }
  return {report,output};
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  if(process.send && process.argv[2]==='--probe-child') {
    const [root,model,keyFile,timeout]=process.argv.slice(3),controller=new AbortController();
    process.on('message',m=>{if(m?.type==='probe.stop')controller.abort();});
    process.once('disconnect',()=>controller.abort());
    try {
      const report=await runProbeHost(root,{model,keyFile,timeoutMs:Number(timeout)},controller.signal);
      await new Promise((ok,no)=>process.send({type:'probe.report',report},err=>err?no(err):ok()));
    } finally {if(process.connected) process.disconnect();}
  } else {
    try {
      const opt=probeOptions(process.argv.slice(2));
      if(opt.help) process.stdout.write(help+'\n');
      else {
        const {report,output}=await runGenericProbe(opt);
        process.stdout.write(report.status+' generic-probe'+(report.reason?' ('+report.reason+')':'')+' — '+join(output,'report.json')+'\n');
        process.exitCode=report.status==='PASS'?0:report.status==='FAIL'?1:2;
      }
    } catch {process.stderr.write('Invalid arguments or unusable report directory. Use --help.\n');process.exitCode=2;}
  }
}
