import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { openRouterBaseURL, selectFreeModel } from '../../super-agent-host/src/model/free-openrouter.mjs';
import { readFreeTestCredential } from '../../super-agent-host/src/model/profiles.mjs';
import { gradeOffice, gradeSingleOffice } from './grade-office.mjs';
import { businessGoal, departmentReviewGoal, singleAgentGoal, singleAgentSmoke } from './invoice-materials.mjs';
import { boundedIssueCode, readColdReleases, readJournal } from './journal-evidence.mjs';
import { allChiefMessages, descriptorClient, launchPackagedHost, preflight, reject, verify } from './local-host.mjs';

const usage=[
  'Run the packaged local Host and grade real Office evidence.',
  '  node scripts/acceptance/run-office.mjs --resources <Contents/Resources> --preflight [--out <new directory>]',
  '  node scripts/acceptance/run-office.mjs --resources <Contents/Resources> --scenario f02|single|handoff|smoke',
  '    --model <author/model:free> --key-file <private test .env> [--out <new directory>] [--timeout-seconds <seconds>] [--cold-restart] [--verify-window]',
  'f02 grades the eight-invoice collaboration. handoff stops at the real Chief-to-router-to-executor assignments and accepts only actual visible attention handoffs.',
  'single grades the Chief’s personal answer on the identical eight-invoice materials, with both colleagues paused before the goal.',
  'smoke asks only the Chief for a reply in the original DM. Preflight uses an offline SDK transport and starts a real fresh packaged Host.',
  'With --cold-restart, observe a genuine idle Office release, stop to inspect its original durable proof, reopen the same space, and continue the original goal. Offline preflight exercises the two-epoch reopen separately.',
  'With --verify-window, reopen a delivered f02 company in its Mac app and use the original formal message to open the reviewed task.',
  'With --department-review, the owner explicitly requests an independent department review for f02. The original unqualified goal remains the default.',
].join('\n');
const sha=value=>createHash('sha256').update(value).digest('hex');
const id=encodeURIComponent;
const knownReasons=new Set(['provider_auth_or_config_error','context_blocked','recovery_blocked','resource_blocked','provider_retrying',
  'app_unavailable_retrying','admin_paused','revocation_converging','offline_unknown']);
function safeError(error,phase) {
  const allowed=new Set(['PACKAGE_PROBE_FAILED','HOST_READY_TIMEOUT','HOST_LAUNCH_FAILED','HOST_DRAIN_TIMEOUT','HOST_EXIT_UNCONFIRMED',
    'DESCRIPTOR_IDENTITY','UNEXPECTED_EXISTING_SPACE','INVALID_LOCAL_ROUTE','CREDENTIAL_UNAVAILABLE','PROVISIONING_FAILED',
    'ROSTER_MISMATCH','ORIGINAL_MESSAGE_MISMATCH','OFFICE_MESSAGE_PAGE_INVALID','AMBIGUOUS_TASK_TREE','MISSING_EXPLICIT_FREE_MODEL',
    'HUMAN_API_INTERVENTION','SCENARIO_TIMEOUT','SCENARIO_INTERRUPTED','FREE_CATALOG_UNVERIFIED','FREE_CATALOG_UNAVAILABLE','COLD_RELEASE_UNCONFIRMED','HOST_EPOCH_UNCONFIRMED','RESUME_IDENTITY_MISMATCH',
    'SINGLE_PAUSE_UNVERIFIED','SINGLE_CHIEF_NO_ARTIFACT','SINGLE_CHIEF_DELEGATED','OFFICE_DORMANT_WITHOUT_DELIVERY']);
  return allowed.has(error?.code)||/^LOCAL_HTTP_[1-5][0-9][0-9]$/.test(error?.code) ? error.code : phase+'_FAILED';
}
export function options(args) {
  const {values}=parseArgs({args,strict:true,options:{resources:{type:'string'},scenario:{type:'string',default:'f02'},model:{type:'string'},
    'key-file':{type:'string'},'timeout-seconds':{type:'string'},out:{type:'string'},preflight:{type:'boolean'},'cold-restart':{type:'boolean'},'verify-window':{type:'boolean'},
    'department-review':{type:'boolean'},help:{type:'boolean'}}});
  if(values.help)return {help:true};
  verify(values.resources&&['f02','single','handoff','smoke'].includes(values.scenario),'INVALID_CLI');
  if(values['department-review'])verify(!values.preflight&&values.scenario==='f02','INVALID_CLI');
  if(values['verify-window']) verify(!values.preflight&&values.scenario==='f02'&&process.platform==='darwin'&&
    realpathSync(values.resources).endsWith('.app/Contents/Resources'),'INVALID_CLI');
  if(!values.preflight)verify(typeof values.model==='string'&&/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*:free$/i.test(values.model)&&values['key-file'],'MISSING_EXPLICIT_FREE_MODEL');
  const seconds=Number(values['timeout-seconds']??(values.scenario==='smoke'?180:900));
  verify(Number.isSafeInteger(seconds)&&seconds>0&&seconds<=86400,'INVALID_CLI');
  return {resources:realpathSync(values.resources),scenario:values.preflight?'preflight':values.scenario,model:values.model,
    keyFile:values['key-file']&&resolve(values['key-file']),out:values.out&&resolve(values.out),timeoutMs:seconds*1000,
    coldRestart:!!values['cold-restart'],verifyWindow:!!values['verify-window'],departmentReview:!!values['department-review']};
}

export function readRoster(org) {
  const [department]=org.departments;
  const employees={chief:org.chief,router:department?.router,executor:department?.executors?.[0]};
  const names={chief:'Maya',router:'Alex',executor:'David'};
  verify(org.departments.length===1&&department?.executors?.length===1&&Object.entries(employees).every(([role,e])=>
    e?.displayName===names[role]&&e.role===(role==='router'?'department_router':role)&&e.employmentStatus==='active'&&e.agentId&&e.employeeId)&&
    new Set(Object.values(employees).map(e=>e.agentId)).size===3&&new Set(Object.values(employees).map(e=>e.employeeId)).size===3,'ROSTER_MISMATCH');
  return {employees:Object.fromEntries(Object.entries(employees).map(([k,v])=>[k,v.employeeId])),
    agents:Object.fromEntries(Object.entries(employees).map(([k,v])=>[k,v.agentId]))};
}

function originalRoot(root,original) {
  return root?.task.level==='root'&&root.task.originMessageRef?.messageId===original.messageId&&root.task.originMessageRef?.conversationId===original.conversationId;
}
async function snapshot(api,tenantPath,sent,roster) {
  const [messages,governance]=await Promise.all([allChiefMessages(api,tenantPath),api(tenantPath+'/governance/host')]);
  const original=messages.find(m=>m.messageId===sent.messageId);
  verify(original?.sender?.kind==='human_owner'&&original.conversationId===sent.conversationId&&original.seq===sent.seq&&original.content===sent.content,'ORIGINAL_MESSAGE_MISMATCH');
  const anchors=original.linkedRootTasks;
  verify(Array.isArray(anchors)&&anchors.length<=1,'AMBIGUOUS_TASK_TREE');
  const root=anchors.length ? await api(tenantPath+'/tasks/'+id(anchors[0].rootTaskId)):undefined;
  const children=root?.children.filter(c=>c.assignee?.employeeId===roster.employees.executor)??[];
  verify(children.length<=1,'AMBIGUOUS_TASK_TREE');
  const child=children.length ? await api(tenantPath+'/tasks/'+id(children[0].taskId)):undefined;
  return {messages,governance,original,root,child,roster:roster.employees};
}

function governanceSample(governance,roster) {
  const byAgent=new Map(governance.agents.map(a=>[a.agentId,a]));
  return {activeRuns:governance.capacity.activeRuns,queuedRuns:governance.capacity.queuedRuns,activeWorkers:governance.capacity.activeWorkers,
    agents:Object.fromEntries(Object.entries(roster.agents).map(([role,id])=>{
      const a=byAgent.get(id),reason=a?.activity?.blockingReason;
      const code=a?.activity?.blockingDetail;
    return [role,{state:a?.activity?.hostStatus?.primary,substate:a?.activity?.hostStatus?.substate??null,
        paused:a?.operationalControl?.paused,controlRevision:a?.operationalControl?.controlRevision,
        pending:a?.pendingAttentionCount,resourcesReleased:a?.lastCloseReport?.resourcesReleased??null,
        reason:knownReasons.has(reason)?reason:null,blockCode:boundedIssueCode(code),
        nextRetry:!!a?.activity?.nextRetryAt}];
    }))};
}

function officeStages(record,roster) {
  const {root,child,original,messages}=record;
  const chiefOfficeHandoff=original.dispatchState==='handoff_completed';
  const rootAssigned=originalRoot(root,original)&&root.task.assignee?.employeeId===roster.employees.router&&root.task.reviewer?.employeeId===roster.employees.chief;
  const childAssigned=rootAssigned&&child?.task.parentId===root.task.taskId&&child.task.assignee?.employeeId===roster.employees.executor&&child.task.reviewer?.employeeId===roster.employees.router;
  const smoke=messages.find(m=>m.seq>original.seq&&m.conversationId===original.conversationId&&m.sender.kind==='agent'&&
    m.sender.employeeId===roster.employees.chief&&m.content.trim().replace(/[。.!！]$/u,'')==='已收到本地连通性检查');
  return {chiefOfficeHandoff,rootAssigned:!!rootAssigned,childAssigned:!!childAssigned,executorSubmitted:!!child?.task.latestSubmissionId,
    formalDelivery:!!root?.task.deliveryReceipt?.deliveryMessageId,smokeMessageId:smoke?.messageId??null};
}
function stages(record,roster,ledger) {
  const office=officeStages(record,roster);
  const actors=role=>ledger.activity.find(r=>r.agentId===roster.agents[role]);
  function receivedFirstNotice(role, type, id) {
    // The first notice for this assignment precedes later reminders or requests for revision.
    const notice=ledger.officeHandoffs?.find(row=>row.agentId===roster.agents[role] && row.subjectType===type && row.subjectId===id);
    return !!notice?.coveredModelRequestId && notice.hostStatus==='HandedOff' &&
      Number.isSafeInteger(notice.acceptedAtMs) && Number.isSafeInteger(notice.handedOffAtMs);
  }
  return {...office,chiefSeen:office.chiefOfficeHandoff&&receivedFirstNotice('chief','message',record.original.messageId),
    routerSaw:office.rootAssigned&&receivedFirstNotice('router','task',record.root.task.taskId),
    executorSaw:office.childAssigned&&receivedFirstNotice('executor','task',record.child.task.taskId),
    singleActor:!record.root&&!actors('router')?.acceptedRequests&&!actors('executor')?.acceptedRequests};
}
const check=(id,pass)=>({id,pass:!!pass});
// Keep the original delegated text even when a later review changes the requirements.
function initialTaskBrief(detail) {
  const first = detail?.requirements?.find(row=>row.reqVersion===1);
  if (!first || typeof first.briefMarkdown !== 'string') return null;
  return {taskId:detail.task.taskId, reqVersion:first.reqVersion,
    sha256:sha(first.briefMarkdown), briefMarkdown:first.briefMarkdown};
}

// Preserve the exact synthetic Office texts used for grading before the temporary company is removed.
function writeGradedText(directory, filename, content, expectedHash) {
  verify(typeof content === 'string' && sha(content) === expectedHash,'GRADED_TEXT_MISMATCH');
  writeFileSync(join(directory,filename),content,{mode:0o600,flag:'wx'});
  return {filename,sha256:expectedHash};
}

export function saveGradedArtifacts(directory, scenario, snapshot, evidence) {
  if (!evidence || !['single','f02'].includes(scenario)) return {};
  const result = {};
  const single = scenario === 'single';
  const messageIds = single ? evidence.replyMessageIds : [evidence.deliveryMessageId].filter(Boolean);
  if (messageIds.length) {
    const messages = new Map(snapshot.messages.map(message=>[message.messageId,message.content]));
    verify(messageIds.every(id=>messages.has(id)),'GRADED_TEXT_MISMATCH');
    const content = messageIds.map(id=>messages.get(id)).join('\n');
    const file = writeGradedText(directory,single?'chief-reply.md':'formal-delivery.md',content,
      single?evidence.artifactSha256:evidence.deliveredContentSha256);
    result.businessArtifact = {...file,messageIds};
  }
  if (!single) {
    const acceptedSubmissions = {};
    for (const [role, task, submissionId, digest] of [
      ['department',snapshot.root,evidence.acceptedRootSubmissionId,evidence.acceptedRootSha256],
      ['employee',snapshot.child,evidence.acceptedChildSubmissionId,evidence.acceptedChildSha256],
    ]) {
      if (!submissionId) continue;
      const submission = task?.submissions.find(row=>row.submissionId===submissionId);
      acceptedSubmissions[role] = {...writeGradedText(directory,role+'-accepted.md',submission?.resultMarkdown,digest),submissionId};
    }
    if (Object.keys(acceptedSubmissions).length) result.acceptedSubmissions = acceptedSubmissions;
  }
  return result;
}

export function rate(scenario,record,roster,ledger,pausedRoles) {
  const stage=stages(record,roster,ledger), checks=[check('original-chief-outbox-handoff',stage.chiefSeen)];
  let business;
  if(scenario==='smoke'){
    checks.push(check('chief-reply-in-original-dm',stage.smokeMessageId),check('single-acting-agent',stage.singleActor));
  }else if(scenario==='single'){
    business=gradeSingleOffice(record);
    const isolated=['router','executor'].every(role=>{
      const agent=ledger.activity.find(a=>a.agentId===roster.agents[role]);
      return agent?.paused===1&&pausedRoles?.[role]?.controlRevision===agent.controlRevision&&
        agent.armedAttempts===0&&agent.acceptedRequests===0&&agent.operations===0;
    });
    checks.push(check('other-agents-paused-for-original-goal',isolated),check('no-delegated-work',!record.root),
      check('single-original-human-goal',record.messages.filter(m=>m.sender.kind==='human_owner'&&m.conversationId===record.original.conversationId).length===1),
      check('chief-personal-artifact-in-original-dm',business.evidence.substantive),...business.checks);
  }else{
    checks.push(check('chief-assigned-human-origin-root-to-router',stage.rootAssigned),check('router-read-original-attention',stage.routerSaw),
      check('router-assigned-linked-child-to-executor',stage.childAssigned),check('executor-read-original-attention',stage.executorSaw));
    if(scenario==='f02'){
      const agents=['chief','router','executor'].map(role=>roster.agents[role]);
      const participated=agents.every(agentId=>
        ledger.activity.some(actor=>actor.agentId===agentId && actor.acceptedRequests>0) &&
        ledger.toolOutcomes?.some(op=>op.agentId===agentId && op.status==='succeeded' && op.calls>0 && op.tool.startsWith('office-')));
      business=gradeOffice(record);
      checks.push(check('three-independent-actors',new Set(agents).size===3 && participated),...business.checks);
    }
  }
  const businessStatus=checks.every(c=>c.pass)?'PASS':'FAIL',journalStart=checks.length;
  checks.push(check('durable-model-attempts',ledger.attempts>0),check('run-settlement-recorded',Object.values(ledger.settlements).some(n=>n>0)),
    check('tool-publications-have-original-facts',ledger.publishedWithMissingDelivery===0));
  if(scenario!=='handoff') checks.push(check('complete-tool-delivery-and-business-publication',ledger.missingToolDeliveries===0&&ledger.acceptedBusinessWithoutPublication===0));
  const journalStatus=checks.slice(journalStart).every(c=>c.pass)?'PASS':'INCOMPLETE';
  const initialTaskBriefs = scenario==='handoff' || scenario==='f02' ? {
    root:initialTaskBrief(stage.rootAssigned ? record.root : undefined),
    child:initialTaskBrief(stage.childAssigned ? record.child : undefined),
  } : undefined;
  return {status:scenario==='smoke'?businessStatus:checks.every(c=>c.pass)?'PASS':'FAIL',businessStatus,journalStatus,checks,stages:stage,business:business?.evidence,
    expected:business?.expected,originalMessageId:record.original.messageId,conversationId:record.original.conversationId,initialTaskBriefs};
}

export async function pauseColleagues(api,tenantPath,roster) {
  const route=tenantPath+'/governance/host', before=await api(route), confirmations={};
  for(const role of ['router','executor']){
    const agent=before.agents.find(a=>a.agentId===roster.agents[role]);
    verify(agent?.operationalControl?.paused===false&&Number.isSafeInteger(agent.operationalControl.controlRevision),'SINGLE_PAUSE_UNVERIFIED');
    const action={operationKey:randomUUID(),agentId:agent.agentId,expectedControlRevision:agent.operationalControl.controlRevision,
      action:'pause',reason:'Synthetic single-agent baseline. Only the Chief performs this assignment.'};
    const updated=(await api(route+'/actions',action)).agent;
    verify(updated?.agentId===agent.agentId&&updated.operationalControl?.paused&&
      updated.operationalControl.controlRevision>action.expectedControlRevision,'SINGLE_PAUSE_UNVERIFIED');
    confirmations[role]={agentId:agent.agentId,controlRevision:updated.operationalControl.controlRevision};
  }
  const after=await api(route);
  verify(after.agents.find(a=>a.agentId===roster.agents.chief)?.operationalControl?.paused===false&&
    Object.values(confirmations).every(binding=>after.agents.some(a=>a.agentId===binding.agentId&&a.operationalControl.paused&&
      a.operationalControl.controlRevision===binding.controlRevision)),'SINGLE_PAUSE_UNVERIFIED');
  return confirmations;
}

async function verifyNamedFreeModel(modelId,signal) {
  for (const backoff of [0,750,2000]) {
    if (backoff) await delay(backoff,undefined,{signal});
    signal.throwIfAborted();
    try {
      const selected=await selectFreeModel({modelId});
      verify(selected===modelId,'FREE_CATALOG_UNVERIFIED');
      return selected;
    } catch (error) {
      if (error.code!=='PROVIDER_CATALOG_UNAVAILABLE') reject('FREE_CATALOG_UNVERIFIED');
    }
  }
  reject('FREE_CATALOG_UNAVAILABLE');
}

async function setup(api,opt,signal) {
  const selected=await verifyNamedFreeModel(opt.model,signal);
  const profile=await api('system/model-profiles',{operationKey:randomUUID(),label:'Local zero-price acceptance',providerId:'openrouter',
    modelId:selected,baseURL:openRouterBaseURL,apiKey:readFreeTestCredential(opt.keyFile)});
  verify(profile.profile.status==='valid'&&profile.profile.modelId===selected&&profile.profile.baseURL===openRouterBaseURL,'PROFILE_UNVERIFIED');
  const companyKey=randomUUID();
  let company=await api('companies',{operationKey:companyKey,name:'合成验收公司',overview:'本公司处理本次授权使用的合成业务材料。',
    modelProfileId:profile.profile.profileId,departmentName:'交付部',employeeNames:{chief:'Maya',router:'Alex',executor:'David'}});
  while(company.status==='in_progress'){await delay(300,undefined,{signal});company=await api('companies/provisioning/'+companyKey);}
  verify(company.status==='ready'&&company.stage==='office_ready','PROVISIONING_FAILED');
  const tenantPath='tenants/'+id(company.tenantId);
  const roster=readRoster(await api(tenantPath+'/organization'));
  const pausedRoles=opt.scenario==='single'?await pauseColleagues(api,tenantPath,roster):undefined;
  const content=opt.scenario==='smoke'?singleAgentSmoke:opt.scenario==='single'?singleAgentGoal():
    opt.departmentReview?departmentReviewGoal():businessGoal();
  const {message}=await api(tenantPath+'/chief/messages',{operationKey:randomUUID(),content});
  verify(message.content===content&&message.sender.kind==='human_owner','ORIGINAL_MESSAGE_MISMATCH');
  return {roster,tenantPath,sent:message,tenantId:company.tenantId,pausedRoles};
}

async function observe(api,provision,opt,signal,report,onSnapshot,awaitColdRelease=false) {
  const {tenantPath,roster,sent}=provision;
  let steady=0, previous='', lastReport=0, executorPendingObserved=false, idleWithoutDeliverySince;
  while(true){
    signal.throwIfAborted();
    const record=await snapshot(api,tenantPath,sent,roster);
    onSnapshot(record);
    const sample=governanceSample(record.governance,roster);
    const progress={...officeStages(record,roster),rootStatus:record.root?.task.status??null,childStatus:record.child?.task.status??null};
    const executor=sample.agents.executor;
    if(progress.childAssigned&&executor.pending>0)executorPendingObserved=true;
    let single;
    if(opt.scenario==='single'){
      verify(['router','executor'].every(role=>sample.agents[role].paused&&sample.agents[role].controlRevision===provision.pausedRoles[role].controlRevision),'SINGLE_PAUSE_UNVERIFIED');
      single=gradeSingleOffice(record);
      progress.chiefReplyCount=single.evidence.replyMessageIds.length;progress.qualityChecksPassed=single.checks.filter(c=>c.pass).length;
    }
    report.governance=sample;
    report.peakActiveRuns=Math.max(report.peakActiveRuns??0,sample.activeRuns);report.peakActiveWorkers=Math.max(report.peakActiveWorkers??0,sample.activeWorkers);
    const asJson=JSON.stringify(progress);
    if(asJson!==previous) {report.transitions.push({elapsedMs:Date.now()-report.startedAtMs,...progress});previous=asJson;}
    if(Date.now()-lastReport>=15000){
      lastReport=Date.now();process.stdout.write('Office observation. Chief handoff '+progress.chiefOfficeHandoff+
        ', root '+(progress.rootStatus??'pending')+', child '+(progress.childStatus??'pending')+', active runs '+sample.activeRuns+'.\n');
    }
    const handoffReady=progress.chiefOfficeHandoff&&progress.childAssigned&&
      (progress.executorSubmitted||executorPendingObserved&&executor.pending===0);
    const chiefDormant=sample.agents.chief.state==='Dormant'&&sample.agents.chief.resourcesReleased===true;
    const terminal=opt.scenario==='f02'?progress.formalDelivery:opt.scenario==='handoff'?handoffReady:opt.scenario==='single'?
      single.status==='PASS'||chiefDormant&&single.evidence.substantive:!!progress.smokeMessageId;
    const accountable=opt.scenario==='single'?[sample.agents.chief]:Object.values(sample.agents);
    const idle=sample.activeRuns===0&&sample.queuedRuns===0&&accountable.every(a=>a.pending===0&&a.substate!=='Running');
    if(opt.scenario==='single'&&progress.rootAssigned)reject('SINGLE_CHIEF_DELEGATED');
    if(opt.scenario==='single'&&chiefDormant&&idle&&!single.evidence.substantive)reject('SINGLE_CHIEF_NO_ARTIFACT');
    // A settled company with no outstanding technical work cannot make further progress until someone acts.
    // Allow a full minute for Office publication, outbox forwarding and the scheduled cold wake.
    if (opt.scenario==='f02' && !awaitColdRelease && progress.chiefOfficeHandoff && !terminal && idle &&
        sample.activeWorkers===0 && accountable.every(a=>a.state==='Dormant'&&!a.nextRetry&&!a.reason)) {
      idleWithoutDeliverySince ??= Date.now();
      if (Date.now()-idleWithoutDeliverySince>=60000) {
        report.preShutdownQuiescence={status:'dormant-without-formal-delivery',sinceMs:idleWithoutDeliverySince,observedAtMs:Date.now()};
        reject('OFFICE_DORMANT_WITHOUT_DELIVERY');
      }
    } else {idleWithoutDeliverySince=undefined;}
    if(terminal&&!report.businessObservation){
      const deliveryId=opt.scenario==='f02'?record.root?.task.deliveryReceipt?.deliveryMessageId:opt.scenario==='smoke'?progress.smokeMessageId:
        opt.scenario==='single'?single.evidence.replyMessageIds.at(-1):null;
      const delivered=deliveryId&&record.messages.find(m=>m.messageId===deliveryId);
      const observedAtMs=Date.now(), committedAtMs=delivered&&Date.parse(delivered.createdAt);
      report.businessObservation={observedAtMs,officeCommittedAtMs:Number.isFinite(committedAtMs)?committedAtMs:null,deliveryMessageId:deliveryId,
        businessElapsedMs:Math.max(0,(Number.isFinite(committedAtMs)?committedAtMs:observedAtMs)-Date.parse(sent.createdAt))};
    }
    if(awaitColdRelease&&progress.chiefOfficeHandoff&&sample.activeRuns===0&&sample.queuedRuns===0){
      const released=Object.entries(sample.agents).filter(([,a])=>a.state==='Dormant'&&a.resourcesReleased===true);
      if(released.length)return {observedAtMs:Date.now(),hostEpoch:record.governance.hostEpoch,agentIds:released.map(([role])=>roster.agents[role])};
    }
    if(!awaitColdRelease&&terminal){
      if(opt.scenario==='handoff'){report.preShutdownQuiescence={status:'stage-cutoff'};return;}
      const roles=opt.scenario==='f02'?['chief','router','executor']:['chief'];
      const released=roles.every(role=>sample.agents[role].state==='Dormant'&&sample.agents[role].resourcesReleased===true);
      if(idle&&released){
        if(++steady>=2){report.preShutdownQuiescence={status:'resources-released',observedAtMs:Date.now(),roles};return;}
      }else steady=0;
      if(Date.now()-report.businessObservation.observedAtMs>=60000){
        report.preShutdownQuiescence={status:'unconfirmed-after-grace',observedAtMs:Date.now(),roles};return;
      }
    }
    const intervention=accountable.some(a=>!a.nextRetry&&['provider_auth_or_config_error','recovery_blocked','resource_blocked','context_blocked'].includes(a.reason));
    if(intervention&&!terminal)reject('HUMAN_API_INTERVENTION');
    await delay(1100,undefined,{signal});
  }
}

export async function runAcceptance(opt) {
  const parent=realpathSync(tmpdir());
  const output=opt.out??mkdtempSync(join(parent,'aotui-acceptance-report-'));
  if(opt.out)mkdirSync(output,{mode:0o700});
  const workspace=mkdtempSync(join(parent,'aotui-acceptance-private-')),space=join(workspace,'space'),descriptor=join(workspace,'session.json');
  const controller=new AbortController(),stop=()=>controller.abort(Object.assign(new Error('SCENARIO_INTERRUPTED'),{code:'SCENARIO_INTERRUPTED'}));
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
  const timer=setTimeout(()=>controller.abort(Object.assign(new Error('SCENARIO_TIMEOUT'),{code:'SCENARIO_TIMEOUT'})),opt.timeoutMs);
  const report={format:1,scenario:opt.scenario,status:'INCOMPLETE',startedAtMs:Date.now(),transitions:[],
    scope:opt.scenario==='f02'?'D01 natural three-agent invoice workflow and original delivery; fault-injection gates are separate.':
      opt.scenario==='single'?'Single-Chief eight-invoice baseline. Router and executor paused before intake. Original personal DM graded with the same content checks as F02.':
      opt.scenario==='handoff'?'Three real employees, two consecutive Office assignments and their original accepted attention.':
      opt.scenario==='smoke'?'Single acting Chief, original human DM and durable reply.':'Packaged offline SDK and native SQLite, fresh Host bootstrap, graceful shutdown.'};
  let host,phase='PACKAGE',provision,lastObservation,observedTerminal=false;
  const open=async()=>{
    host=launchPackagedHost(opt.resources,space,descriptor);
    await host.ready;controller.signal.throwIfAborted();
    return descriptorClient(descriptor,controller.signal);
  };
  const reopen=async checkpoint=>{
    const original=await host.stop();
    report.coldCheckpoint={kind:checkpoint?'observed-office-release':'offline-host-reopen',originalHostExit:original};
    verify(original.resourcesReleased&&original.graceful,'HOST_DRAIN_TIMEOUT');
    const ledger=readJournal(space);
    report.coldCheckpoint.originalHostEpoch=ledger.hostEpoch;
    if(checkpoint){
      verify(ledger.hostEpoch===checkpoint.hostEpoch,'HOST_EPOCH_UNCONFIRMED');
      const releases=readColdReleases(space,checkpoint);
      verify(releases.length>0,'COLD_RELEASE_UNCONFIRMED');
      Object.assign(report.coldCheckpoint,{observedAtMs:checkpoint.observedAtMs,releases});
    }
    const api=await open();
    const boot=await api('system/bootstrap-status');
    if(provision){
      const {roster,tenantPath,sent}=provision;
      verify(boot.companies.some(c=>c.tenantId===provision.tenantId)&&boot.modelProfiles.some(p=>p.modelId===opt.model&&p.status==='valid'),'RESUME_IDENTITY_MISMATCH');
      const restored=readRoster(await api(tenantPath+'/organization'));
      verify(JSON.stringify(restored)===JSON.stringify(roster),'RESUME_IDENTITY_MISMATCH');
      const current=await snapshot(api,tenantPath,sent,roster);
      verify(current.governance.hostEpoch>ledger.hostEpoch,'HOST_EPOCH_UNCONFIRMED');
      report.coldCheckpoint.newHostEpoch=current.governance.hostEpoch;
      report.coldCheckpoint.originalMessageRecovered=current.original.messageId===sent.messageId;
    }else verify(boot.hostOnline&&!boot.companies.length&&!boot.modelProfiles.length,'UNEXPECTED_EXISTING_SPACE');
    return api;
  };
  try {
    report.package=await preflight(opt.resources);
    phase='LAUNCH';let api=await open();
    const boot=await api('system/bootstrap-status');
    verify(boot.hostOnline&&Array.isArray(boot.companies)&&!boot.companies.length&&Array.isArray(boot.modelProfiles)&&!boot.modelProfiles.length,'UNEXPECTED_EXISTING_SPACE');
    report.freshBootstrap=true;
    if(opt.scenario==='preflight'){
      if(opt.coldRestart)await reopen();
      report.status='PASS';
    }
    else{
      phase='SETUP';provision=await setup(api,opt,controller.signal);
      report.modelId=opt.model;report.tenantId=provision.tenantId;report.roster=provision.roster;
      report.fixtureSha256=sha(provision.sent.content);report.originalMessageId=provision.sent.messageId;
      if(opt.scenario==='f02')report.assignmentRequest=opt.departmentReview?'department-requested-by-owner':'delegation-at-chief-discretion';
      if(opt.scenario==='single'||opt.scenario==='f02')report.sharedBusinessGoalSha256=sha(businessGoal());
      if(provision.pausedRoles)report.pausedBeforeGoal=provision.pausedRoles;
      phase='OBSERVATION';
      const remember=record=>{lastObservation=record;report.lastOfficeObservationAtMs=Date.now();};
      if(opt.coldRestart){
        const checkpoint=await observe(api,provision,opt,controller.signal,report,remember,true);
        phase='COLD_REOPEN';api=await reopen(checkpoint);phase='OBSERVATION';
      }
      await observe(api,provision,opt,controller.signal,report,remember);
      observedTerminal=true;
    }
  }catch(error){
    report.status='INCOMPLETE';report.reason=safeError(controller.signal.aborted?controller.signal.reason:error,phase);
    if(report.businessObservation&&report.reason==='SCENARIO_TIMEOUT'&&!opt.coldRestart){
      observedTerminal=true;report.preShutdownQuiescence={status:'unconfirmed-at-scenario-deadline',observedAtMs:Date.now()};
    }
  }
  finally{
    clearTimeout(timer);
    try {
      if(host){
        report.finalShutdownStartedAtMs=Date.now();
        report.hostExit=await host.stop();
        if(!report.hostExit.resourcesReleased||!report.hostExit.graceful){report.status='INCOMPLETE';report.cleanupReason='HOST_DRAIN_UNCONFIRMED';}
        if(report.freshBootstrap&&report.hostExit.resourcesReleased){
          try {
            report.durableAfterShutdown=readJournal(space,report.businessObservation?.officeCommittedAtMs??report.businessObservation?.observedAtMs,provision?.tenantId);
            if(opt.scenario==='preflight')verify(report.durableAfterShutdown.attempts===0&&!report.durableAfterShutdown.activity.length,'UNEXPECTED_EXISTING_SPACE');
            if(opt.coldRestart&&report.coldCheckpoint){
              verify(report.durableAfterShutdown.hostEpoch>report.coldCheckpoint.originalHostEpoch,'HOST_EPOCH_UNCONFIRMED');
              report.coldCheckpoint.newHostEpoch=report.durableAfterShutdown.hostEpoch;
            }
            if(provision&&lastObservation){
              const ledger=report.durableAfterShutdown;
              report.outcome=rate(opt.scenario,lastObservation,provision.roster,ledger,provision.pausedRoles);
              report.measurements={businessElapsedMs:report.businessObservation?.businessElapsedMs??null,
                observedThroughMs:Math.max(0,report.lastOfficeObservationAtMs-Date.parse(provision.sent.createdAt)),
                modelSendAuthorizations:ledger.attempts,confirmedHttpResponses:ledger.transportOutcomes.attempted??0,
                uncertainTransportAttempts:ledger.transportOutcomes.uncertain??0,encodedInputBytes:ledger.encodedInputBytes,
                atBusinessCompletion:ledger.atBusinessCompletion??null,tokenUsage:ledger.tokenUsage};
              if(observedTerminal&&report.hostExit.graceful)report.status=report.outcome.status;
              try {
                Object.assign(report,saveGradedArtifacts(output,opt.scenario,lastObservation,report.outcome.business));
                if(opt.scenario==='f02' && !lastObservation.root && !report.businessArtifact) {
                  const personal=gradeSingleOffice(lastObservation);
                  if(personal.evidence.replyMessageIds.length)report.ordinaryChiefAnswer={...personal,
                    artifact:saveGradedArtifacts(output,'single',lastObservation,personal.evidence).businessArtifact};
                }
              } catch {
                report.status='INCOMPLETE';
                report.businessArtifactExportFailed=true;
              }
            }
          }catch{report.status='INCOMPLETE';report.journalReadFailure=true;}
        }
      }
    }catch{report.status='INCOMPLETE';report.cleanupReason='HOST_EXIT_UNCONFIRMED';}
    if(opt.verifyWindow) {
      const receipt=lastObservation?.root?.task.deliveryReceipt;
      report.desktopWindow={status:'NOT_RUN'};
      if(receipt?.status==='delivered' && report.hostExit?.graceful && report.hostExit.resourcesReleased) {
        try {
          const {verifyFormalDeliveryWindow}=await import('./desktop-ui.mjs');
          const evidence=await verifyFormalDeliveryWindow({app:resolve(opt.resources,'../..'),profile:workspace,out:output,
            tenantId:provision.tenantId,originalMessageId:provision.sent.messageId,receipt});
          verify(evidence.hostEpoch>report.durableAfterShutdown.hostEpoch,'HOST_EPOCH_UNCONFIRMED');
          report.desktopWindow={status:'PASS',...evidence};
        } catch {report.status='FAIL';report.desktopWindow={status:'FAIL'};report.reason='FORMAL_DELIVERY_WINDOW_UNCONFIRMED';}
      }
    }
    try {
      if((!host||report.hostExit?.resourcesReleased)&&!existsSync(join(workspace,'human-api.json'))){rmSync(workspace,{recursive:true});report.privateWorkspaceRemoved=true;}
      else {report.privateWorkspaceRemoved=false;report.privateWorkspace=workspace;}
    }catch{report.status='INCOMPLETE';report.cleanupReason='PRIVATE_SPACE_CLEANUP_FAILED';report.privateWorkspace=workspace;}
    process.off('SIGTERM',stop);process.off('SIGINT',stop);
    report.elapsedMs=Date.now()-report.startedAtMs;
    writeFileSync(join(output,'report.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
  }
  return {output,report};
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try {
    const opt=options(process.argv.slice(2));
    if(opt.help)process.stdout.write(usage+'\n');
    else {
      const {output,report}=await runAcceptance(opt);
      process.stdout.write(report.status+' '+report.scenario+(report.reason?' ('+report.reason+')':'')+' — '+join(output,'report.json')+'\n');
      process.exitCode=report.status==='PASS'?0:report.status==='FAIL'?1:2;
    }
  }catch{process.stderr.write('Invalid arguments or unusable new report directory. Use --help.\n');process.exitCode=2;}
}
