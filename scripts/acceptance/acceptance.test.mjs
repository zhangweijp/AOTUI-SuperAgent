import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gradeDirectDelegation, gradeInvoiceContent, gradeOffice, gradeSingleOffice } from './grade-office.mjs';
import { businessGoal, departmentReviewGoal, invoices } from './invoice-materials.mjs';
import { allChiefMessages, descriptorClient } from './local-host.mjs';
import { options, rate, readOriginTasks, readRoster, saveGradedArtifacts } from './run-office.mjs';

const roster={chief:'c',router:'r',executor:'e'};
const actor=employeeId=>({kind:'agent',employeeId});
const coveredNotice=(agentId,subjectType,subjectId)=>({agentId,subjectType,subjectId,hostStatus:'HandedOff',
  acceptedAtMs:1,handedOffAtMs:2,coveredModelRequestId:'accepted-'+agentId+'-'+subjectId});
const original={messageId:'m1',conversationId:'dm',sender:{kind:'human_owner'},seq:1,dispatchState:'handoff_completed',
  content:businessGoal(),linkedRootTasks:[{rootTaskId:'root'}]};
const departmentResult=[
  '|采购单|收货|发票|复核结果|',
  ...invoices.map(row=>'|'+row.po+'|'+row.receipt+'|'+row.invoice+'|'+(
    row.goods===row.received*row.unitPrice ? '货款一致，无差异。' : '多开 '+(row.goods-row.received*row.unitPrice)+' 元，暂缓付款。')+'|'),
  '部门复核结论：货款差额合计 14,200 元。FR02 证明运费 680 元已批准，单独列示，不并入货款差异。',
  '付款前复核 SOP：核准采购单与合同，对照签收数量及发票；运费单列；有异常暂停付款并上报审批；归档留存证据。',
].join('\n');
const receipt={receiptId:'receipt',rootTaskId:'root',deliveryMessageId:'dm2',terminalRevision:7,status:'delivered'};
const root={task:{taskId:'root',parentId:null,level:'root',status:'accepted',revision:7,currentReqVersion:1,latestSubmissionId:'rs',
  assignee:actor('r'),reviewer:actor('c'),deliveryReceipt:receipt,deliveryStage:'delivered',originMessageRef:original},
  submissions:[{submissionId:'rs',reqVersion:1,subVersion:1,submitter:actor('r'),resultMarkdown:departmentResult}],
  reviewsAndChanges:[{kind:'accept',reqVersion:1,subVersion:1,actor:actor('c')}],children:[{taskId:'child',assignee:actor('e')}]};
const child={task:{taskId:'child',parentId:'root',level:'child',status:'accepted',currentReqVersion:1,latestSubmissionId:'cs2',
  assignee:actor('e'),reviewer:actor('r')},
  submissions:[{submissionId:'cs1',reqVersion:1,subVersion:1,submitter:actor('e'),resultMarkdown:'草稿'},
    {submissionId:'cs2',reqVersion:1,subVersion:2,submitter:actor('e'),resultMarkdown:'执行员工的逐票对账与来源。'}],
  reviewsAndChanges:[{kind:'revise',reqVersion:1,subVersion:1,actor:actor('r'),feedbackOrReason:'请补充核验依据。'},
    {kind:'accept',reqVersion:1,subVersion:2,actor:actor('r')}]};
const delivered={messageId:'dm2',conversationId:'dm',seq:2,sender:actor('c'),content:'复核完成，货款差额合计 14,200 元。运费 680 元单列。',deliveredForRootTaskId:'root'};
function sample(){return structuredClone({original,root,child,messages:[original,delivered],roster});}
const failed=(result,id)=>assert.ok(result.checks.some(c=>c.id===id&&!c.pass),id);

test('only graded submissions and the original Chief answer survive fixture cleanup, byte for byte',()=>{
  const dir = mkdtempSync(join(tmpdir(),'office-graded-text-'));
  try {
    const record = sample(), evidence = gradeOffice(record).evidence;
    const files = saveGradedArtifacts(dir,'f02',record,evidence);
    assert.equal(readFileSync(join(dir,files.businessArtifact.filename),'utf8'),record.messages[1].content);
    assert.equal(files.acceptedSubmissions.department.submissionId,evidence.acceptedRootSubmissionId);
    assert.equal(readFileSync(join(dir,files.acceptedSubmissions.department.filename),'utf8'),departmentResult);
    assert.equal(readFileSync(join(dir,files.acceptedSubmissions.employee.filename),'utf8'),record.child.submissions[1].resultMarkdown);
    assert.deepEqual(readdirSync(dir).sort(),['department-accepted.md','employee-accepted.md','formal-delivery.md']);
    const personal = {...delivered,deliveredForRootTaskId:null};
    record.messages = [original,{...personal,messageId:'b',seq:3,content:'第二段'},personal];
    const single = gradeSingleOffice(record).evidence;
    const soloFile = saveGradedArtifacts(dir,'single',record,single).businessArtifact;
    assert.equal(soloFile.sha256,single.artifactSha256);
    assert.equal(readFileSync(join(dir,soloFile.filename),'utf8'),personal.content+'\n第二段');
    assert.throws(()=>saveGradedArtifacts(dir,'single',record,{...single,artifactSha256:'wrong'}),/GRADED_TEXT_MISMATCH/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('a requested department review uses the same blind materials and names no tool, answer or forced revision',()=>{
  const scoped=departmentReviewGoal(), original=businessGoal();
  assert.ok(scoped.endsWith(original));
  const instructions=scoped.slice(0,-original.length);
  assert.match(instructions,/部门独立复核/);
  assert.doesNotMatch(instructions,/INV0|PO0|GR0|14,?200|9,?000|5,?200|680|create_task|send_message|review_work|退回|重提/);
  assert.equal(options(['--resources','.','--model','vendor/tool:free','--key-file','fixture']).departmentReview,false);
  assert.throws(()=>options(['--resources','.','--scenario','single','--model','vendor/tool:free','--key-file','fixture','--department-review']));
});

test('the intake contains only authorized synthetic business materials; blind rubric checks legal durable facts and exact accepted outputs',()=>{
  const text=businessGoal();
  assert.equal(invoices.length,8);assert.equal(new Set(invoices.map(i=>i.invoice)).size,8);
  assert.doesNotMatch(text,/(?<!\d)(?:14[,，]?200|9[,，]?000|5[,，]?200)(?!\d)|Maya|Alex|David|create_task|review_work|deliver_for|先.*再.*调用/);
  assert.ok(invoices.every(r=>[r.invoice,r.po,r.receipt].every(s=>text.includes(s))));
  const result=gradeOffice(sample());assert.deepEqual(result.checks.filter(c=>!c.pass),[]);
  assert.equal(result.status,'REVIEW_REQUIRED');assert.equal(result.deliveryStatus,'PASS');
  assert.deepEqual(result.expected,{invoiceCount:8,discrepancy:14200,freight:680,goods:672000,adjustedGoods:657800,
    adjustedPayable:658480,matchingGoods:500200,matchingPayable:500880});
  assert.match(result.evidence.acceptedRootSha256,/^[a-f0-9]{64}$/);
});

test('a correct subtotal elsewhere cannot corroborate a contradictory total or an incorrect payable',()=>{
  const valid=departmentResult+'\n扣除差额并含已批运费的金额为 658,480 元。';
  assert.equal(gradeInvoiceContent(valid).status,'REVIEW_REQUIRED');
  assert.deepEqual(gradeInvoiceContent(valid).conflicts,[]);
  const record=sample();
  record.root.submissions[0].resultMarkdown=valid.replace('658,480','501,200');
  record.messages[1].content+='\n经更正，货款差额合计 99,000 元。\n**应付合计（扣除待确认超额）**：501,200 元';
  const result=gradeOffice(record);
  assert.equal(result.deliveryStatus,'PASS');
  assert.equal(result.contentStatus,'FAIL');
  assert.deepEqual(result.conflicts.map(({source,claim,value})=>[source,claim,value]),[
    ['artifact','adjusted-payable',501200],['delivered','discrepancy',99000],['delivered','adjusted-payable',501200],
  ]);
  failed(result,'discrepancy-total');
  failed(result,'stated-amounts-match-source-records');
});

test('the declared invoice goods total is checked in both the accepted draft and the formal delivery',()=>{
  const correct = '\n- **发票货款合计**：672,000 元';
  const incorrect = correct.replace('672,000','672,800');
  function grade(draftTotal, deliveredTotal) {
    const record=sample();
    record.root.submissions[0].resultMarkdown+=draftTotal;
    record.messages[1].content+=deliveredTotal;
    return gradeOffice(record);
  }
  for (const [draft,delivery,sources] of [
    [incorrect,correct,['artifact']], [correct,incorrect,['delivered']], [incorrect,incorrect,['artifact','delivered']],
  ]) {
    const result=grade(draft,delivery);
    assert.equal(result.deliveryStatus,'PASS');
    assert.equal(result.contentStatus,'FAIL');
    assert.deepEqual(result.conflicts,sources.map(source=>({source,claim:'invoiced-goods',value:672800,expected:[672000]})));
    failed(result,'stated-amounts-match-source-records');
  }
  const manual = '\n- 应付总额（货款+运费）：673,480 元\n- 已通过的发票货款合计：500,200 元';
  const checked=grade(correct,correct+manual);
  assert.equal(checked.contentStatus,'REVIEW_REQUIRED');
  assert.deepEqual(checked.conflicts,[]);

  const table = '\n| **发票总货款** | 662,000 | 汇总 |\n| **货款差异合计** | +4,200 | 逐笔重算 +14,200 |';
  assert.deepEqual(grade(table,correct).conflicts,[
    {source:'artifact',claim:'invoiced-goods',value:662000,expected:[672000]},
    {source:'artifact',claim:'discrepancy',value:4200,expected:[14200]},
  ]);
  const correctedTable=table.replace('662,000','672,000').replace('+4,200','+14,200');
  assert.deepEqual(grade(correct,correctedTable).conflicts,[]);
  const incorrectPayable = '\n| 扣除货款差额并计入已批准运费的合计 | 659,280 元 |';
  assert.deepEqual(grade(correct,incorrectPayable).conflicts,[
    {source:'delivered',claim:'adjusted-payable',value:659280,expected:[658480]},
  ]);
});

test('a signed amount keeps its sign and a count remains a count',()=>{
  const correct = '货款差异合计：＋14,200 元。数量差异合计：+5。退回差异合计：+2 件。';
  assert.deepEqual(gradeInvoiceContent(correct).conflicts,[]);
  assert.deepEqual(gradeInvoiceContent('## 货款差异合计\n1. 逐票依据见下表。').conflicts,[]);
  for (const [claim,value] of [['+15,000',15000], ['-14,200',-14200], ['¥−14,200',-14200]]) {
    const delivered = correct.replace('＋14,200',claim);
    const result = gradeInvoiceContent(correct,delivered);
    assert.equal(result.status,'FAIL');
    assert.deepEqual(result.conflicts,[{source:'delivered',claim:'discrepancy',value,expected:[14200]}]);
  }
});

test('declared yuan and ten-thousand-yuan totals are compared in the same unit',()=>{
  const draft = '发票货款合计：67.2万元';
  const delivery = '货款差异合计：+1.42 万元';
  const correct = gradeInvoiceContent(draft,delivery);
  assert.equal(correct.status,'REVIEW_REQUIRED');
  assert.deepEqual(correct.conflicts,[]);
  for (const id of ['discrepancy-total','human-received-financial-conclusion']) {
    assert.ok(correct.checks.find(check=>check.id===id).pass,id);
  }
  const wrong = gradeInvoiceContent(draft.replace('67.2','66.2'),delivery.replace('+1.42','−1.42'));
  assert.deepEqual(wrong.conflicts,[
    {source:'artifact',claim:'invoiced-goods',value:662000,expected:[672000]},
    {source:'delivered',claim:'discrepancy',value:-14200,expected:[14200]},
  ]);
  const manual = gradeInvoiceContent('发票货款合计：0.00672 亿元', '货款差异合计：14.2 千元');
  assert.equal(manual.status,'REVIEW_REQUIRED');
  assert.deepEqual(manual.conflicts,[]);
});

test('explicit RMB and CNY suffixes still check yuan totals',()=>{
  for (const [text,claim,value,expected] of [
    ['Discrepancy total 4,200 RMB.','discrepancy',4200,14200],
    ['Goods discrepancy total 4,200 CNY.','discrepancy',4200,14200],
    ['发票货款合计：662,000 人民币','invoiced-goods',662000,672000],
    ['Total invoiced goods: 662,000 RMB','invoiced-goods',662000,672000],
    ['发票货款合计：66.2 万人民币','invoiced-goods',662000,672000],
  ]) {
    assert.deepEqual(gradeInvoiceContent(text).conflicts,[{source:'artifact',claim,value,expected:[expected]}],text);
  }
  assert.deepEqual(gradeInvoiceContent('发票货款合计：67.2 万人民币','Discrepancy total 14,200 CNY.').conflicts,[]);
});

test('invoice amounts accept sentence punctuation and exact zero cents without matching a different amount',()=>{
  const received=text=>gradeInvoiceContent('',text).checks.find(c=>c.id==='human-received-financial-conclusion').pass;
  for (const text of ['Differences 9,000 and 5,200.','Total 14,200.','Total 14,200.00.','差额合计 14,200。']) assert.equal(received(text),true,text);
  for (const text of ['Total 14,200.25.','Total 14,200.01.','Total 114,200.','Total 0.14200.']) assert.equal(received(text),false,text);
});

test('a discrepancy must cite the exact purchase and receiving identifiers supplied for that invoice',()=>{
  const cited=text=>gradeInvoiceContent(text).checks.find(c=>c.id==='two-original-source-backed-discrepancies').pass;
  assert.equal(cited(departmentResult),true);
  for (const variant of ['PO040','XPO04','PO04B','PO04_extra']) assert.equal(cited(departmentResult.replace('PO04',variant)),false,variant);
  assert.equal(cited(departmentResult.replace('GR07','GR070')),false);
});

test('a payment procedure can name the procurement record by its full Chinese name',()=>{
  const passes = text => gradeInvoiceContent(text).checks.find(c => c.id === 'actionable-sop').pass;
  const procedure = '付款前复核 SOP：按采购订单核对收货单，查运费批准单，有差异时暂缓付款并归档。';
  assert.equal(passes(procedure),true);
  assert.equal(passes(procedure.replace('采购订单','采购单')),true);
  assert.equal(passes(procedure.replace('采购订单','内部备注')),false);
});

test('approved freight can be itemized in its invoice entry or in a separate table column',()=>{
  const passes = text => gradeInvoiceContent(text).checks.find(c=>c.id==='authorized-freight-separately').pass;
  const entry = 'INV02：发票列示运费680元，运输单FR02确认680元，一致。';
  const table = '| 发票 | 发票货款 | 发票运费 | 运输单 |\n|---|---|---|---|\n| INV02 | 78,000 | 680 | FR02 |';
  for (const text of [entry, table, '运费处理：仅 INV02 列运费 680 元，有 FR02 批准单佐证。',
    'FR02 证明运费 680 元已批准，单独列示，不应并入货款差异。']) assert.equal(passes(text),true,text);
  for (const text of [entry.replace('FR02','FR020'), entry.replaceAll('680','680.50'),
    'INV02 的运费 680 元根据 FR02 尚待确认。', 'FR02 批准运费 680 元，计入货款差额。',
    'INV02 的发票运费为 900 元，FR02 确认 680 元。',
    table.replace('| 680 | FR02','| 0 | FR02'), table.replace('INV02','INV03'),
    table.replace('FR02','FR20'), table.replace('发票运费','其他费用'),
    'FR02 批准运费 680。\nINV02 尚待列示。']) assert.equal(passes(text),false,text);
});

test('purchase and receiving citations belong to the invoice in their own Markdown row',()=>{
  const sourceCheck = text => gradeInvoiceContent(text).checks.find(c => c.id === 'two-original-source-backed-discrepancies').pass;
  for (const sourcesFirst of [true, false]) {
    function table(swapSources) {
      const swappedIds = {INV04:'INV05', INV05:'INV04', INV07:'INV08', INV08:'INV07'};
      return invoices.map(invoice => {
        const source = swapSources && swappedIds[invoice.invoice]
          ? invoices.find(row => row.invoice === swappedIds[invoice.invoice]) : invoice;
        const difference = invoice.goods - invoice.received * invoice.unitPrice;
        const columns = sourcesFirst ? [source.po,source.receipt,invoice.invoice] : [invoice.invoice,source.po,source.receipt];
        return [...columns, difference || 'match'].join(' | ');
      }).join('\n');
    }
    assert.equal(sourceCheck(table(false)),true);
    assert.equal(sourceCheck(table(true)),false);
  }
  // A summary or prose continuation after a table is outside the final row.
  assert.equal(sourceCheck('|INV04|PO04 GR04|9,000|\n|INV07|missing|5,200|\nOther materials: PO07 GR07.'),false);
});

test('prose permits one or several invoice entries on a line and multi-line evidence for the same invoice',()=>{
  const sourceCheck = text => gradeInvoiceContent(text).checks.find(c => c.id === 'two-original-source-backed-discrepancies').pass;
  assert.equal(sourceCheck('INV04: 9,000 per PO04 and GR04; INV07: 5,200 per PO07 and GR07.'),true);
  const multiLine = [
    'INV04 — discrepancy 9,000.',
    'Purchase order PO04.',
    'Received quantity supported by GR04.',
    'INV07 — discrepancy 5,200.',
    'Purchase order PO07.',
    'Received quantity supported by GR07.',
  ].join('\n');
  assert.equal(sourceCheck(multiLine),true);
  assert.equal(sourceCheck(multiLine.replace('supported by GR04','unconfirmed').replace('supported by GR07','supported by GR07 and GR04')),false);
  assert.equal(sourceCheck(multiLine.replace('5,200.','5,200.25.')),false);
});

test('an aggregate match count must identify six invoices, independently of amounts and instructions',()=>{
  const countCheck = text => gradeInvoiceContent(text).checks.find(c => c.id === 'six-matching-invoices').pass;
  for (const text of ['Six invoices match.','The other 6 invoices are consistent.','Six of the eight invoices agree.',
    'Six of the 8 invoices match, while two do not match.','其余六张发票经采购记录和收货记录核对一致。','六张一致，另外两张不一致。',
    '6 票均无差额。']) assert.equal(countCheck(text),true,text);
  for (const text of ['Freight 680 is separate. SOP: match rows.','16 invoices match.','Sixteen invoices match.',
    '0.6 invoices match.','六十张发票一致。','十六张发票一致。','7 invoices match.',"Six invoices didn't match.",
    '六张发票不一致。','Six invoices await review. Other records match.','Six invoices were checked, but two match.',
    'Not all six invoices match.','不足六张发票一致。']) assert.equal(countCheck(text),false,text);
});

test('individual matching invoices and the inventory of eight are checked independently',()=>{
  const matchingInvoices = invoices.filter(row => row.goods === row.received * row.unitPrice);
  const rowChecks = text => Object.fromEntries(gradeInvoiceContent(text).checks.map(c => [c.id,c.pass]));
  const rows = matchingInvoices.map(row => '|'+row.invoice+'|match|');
  assert.equal(rowChecks(rows.join('\n'))['six-matching-invoices'],true);
  assert.equal(rowChecks([...rows.slice(0,-1),'|INV04|match|'].join('\n'))['six-matching-invoices'],false);
  assert.equal(rowChecks([...rows.slice(0,-1),'|INV08|does not match|'].join('\n'))['six-matching-invoices'],false);
  const missingInvoice = sample();
  missingInvoice.root.submissions[0].resultMarkdown = departmentResult.split('\n').filter(line=>!line.includes('INV08')).join('\n') + '\nSix invoices match.';
  const result = gradeOffice(missingInvoice);
  assert.equal(result.checks.find(c=>c.id==='six-matching-invoices').pass,true);
  failed(result,'all-eight-invoices-accounted');
  assert.equal(result.status,'REVIEW_REQUIRED');
});

test('copied draft prose, ordinary Final, stale review, duplicate delivery and an incorrect ledger total cannot satisfy the acceptance checks',()=>{
  const wrong=sample();wrong.root.task.deliveryReceipt.terminalRevision=6;wrong.messages.push({...delivered,messageId:'copy'});
  wrong.root.submissions[0].resultMarkdown=departmentResult.replaceAll('14,200','14,880').replace('PO04','other');
  wrong.messages[1].content='货款差额合计 14,880 元。';
  wrong.child.reviewsAndChanges[0].actor=actor('e');wrong.child.reviewsAndChanges[1].subVersion=1;
  const result=gradeOffice(wrong);
  for(const id of ['unique-original-human-delivery','router-reviewed-executor-child','router-revision-and-executor-resubmission',
    'two-original-source-backed-discrepancies','discrepancy-total','human-received-financial-conclusion'])failed(result,id);
  const empty=gradeOffice({messages:[{...delivered,deliveredForRootTaskId:null}],roster});
  assert.equal(empty.status,'FAIL');
});

test('two-handoff stage requires the original task chain and already handed-off durable demand per real actor; smoke has a separate single actor criterion',()=>{
  const r=sample(),ids={employees:roster,agents:roster};
  const journal={activity:Object.values(roster).map(agentId=>({agentId,acceptedRequests:1,exactHandoffs:1})),
    officeHandoffs:[coveredNotice('c','message','m1'),coveredNotice('r','task','root'),coveredNotice('e','task','child')],
    attempts:3,settlements:{'tool-round':3},publishedWithMissingDelivery:0,missingToolDeliveries:0,acceptedBusinessWithoutPublication:0};
  r.root.requirements=[{reqVersion:2,briefMarkdown:'Later correction'},{reqVersion:1,briefMarkdown:'PO-104: 12 units'}];
  r.child.requirements=[{reqVersion:1,briefMarkdown:'GR-104: 10 units'}];
  const handoff=rate('handoff',r,ids,journal);
  assert.equal(handoff.status,'PASS');
  const briefs=handoff.initialTaskBriefs;
  assert.equal(briefs.root.briefMarkdown,'PO-104: 12 units');
  assert.equal(briefs.child.briefMarkdown,'GR-104: 10 units');
  assert.equal(briefs.child.sha256,createHash('sha256').update(briefs.child.briefMarkdown).digest('hex'));
  const differentChild=structuredClone(r);
  differentChild.child.task.parentId='another-root';
  assert.equal(rate('handoff',differentChild,ids,journal).initialTaskBriefs.child,null);
  journal.officeHandoffs[2].coveredModelRequestId=null;
  journal.officeHandoffs.push(coveredNotice('e','task','elsewhere'),coveredNotice('e','task','child'));
  failed(rate('handoff',r,ids,journal),'executor-read-original-attention');
  journal.officeHandoffs[1].handedOffAtMs=null;
  failed(rate('handoff',r,ids,journal),'router-read-original-attention');
  r.root=undefined;r.child=undefined;r.original.linkedRootTasks=[];
  r.messages=[r.original,{...delivered,deliveredForRootTaskId:null,content:'已收到本地连通性检查'}];
  failed(rate('smoke',r,ids,journal),'single-acting-agent');
  journal.activity=journal.activity.slice(0,1);
  assert.equal(rate('smoke',r,ids,journal).status,'PASS');
  failed(rate('smoke',{...r,hasWork:true},ids,journal),'single-acting-agent');
  failed(rate('smoke',{...r,roots:[root,root]},ids,journal),'single-acting-agent');
});

test('three distinct employees must each receive a model response and perform an Office action to count as participants',()=>{
  const ids={employees:roster,agents:roster};
  const operations=Object.values(roster).map(agentId=>({agentId,tool:'office-Home-open_detail',status:'succeeded',calls:1}));
  const ledger={activity:Object.values(roster).map(agentId=>({agentId,acceptedRequests:1})),toolOutcomes:operations,
    attempts:3,settlements:{'tool-round':3},publishedWithMissingDelivery:0,missingToolDeliveries:0,acceptedBusinessWithoutPublication:0};
  const result=()=>rate('f02',sample(),ids,ledger);
  for(const id of ['three-distinct-employee-identities','three-independent-actors']){
    assert.equal(result().checks.find(check=>check.id===id).pass,true);
  }
  ledger.activity[2].acceptedRequests=0;
  failed(result(),'three-independent-actors');
  ledger.activity[2].acceptedRequests=1;
  ledger.toolOutcomes=[...operations.slice(0,2),{...operations[2],status:'failed'},{...operations[2],tool:'system-open_app'}];
  failed(result(),'three-independent-actors');
  delete ledger.toolOutcomes;
  failed(result(),'three-independent-actors');
});

test('model selection demands a named free variant before data setup; unauthorized descriptors are rejected before any HTTP call',()=>{
  const dir=mkdtempSync(join(tmpdir(),'acceptance-guards-'));
  try{
    assert.throws(()=>options(['--resources',dir,'--model','openrouter/free','--key-file','invalid']));
    assert.throws(()=>options(['--resources',dir,'--model','publisher/model','--key-file','invalid']));
    assert.equal(options(['--resources',dir,'--preflight']).scenario,'preflight');
    assert.throws(()=>options(['--resources',dir,'--preflight','--verify-window']));
    assert.throws(()=>options(['--resources',dir,'--scenario','single','--verify-window','--model','vendor/tool:free','--key-file','fixture']));
    const f=join(dir,'d'),token='0'.repeat(64),signal=AbortSignal.timeout(1000);
    writeFileSync(f,JSON.stringify({apiUrl:'https://openrouter.ai/api/v1',token}),{mode:0o600});assert.throws(()=>descriptorClient(f,signal));
    writeFileSync(f,JSON.stringify({apiUrl:'http://127.0.0.1:23232/api/v1',token}));chmodSync(f,0o644);assert.throws(()=>descriptorClient(f,signal));
    chmodSync(f,0o600);assert.equal(typeof descriptorClient(f,signal),'function');
  }finally{rmSync(dir,{recursive:true});}
});

test('authoritative message reader follows cursors and refuses repeated pages; roster requires actual independent employee and Agent identities',async()=>{
  const seen=[];const msgs=await allChiefMessages(async path=>{
    seen.push(path);return seen.length===1?{items:[original],hasMore:true,nextCursor:'abc'}:{items:[delivered],hasMore:false,nextCursor:null};
  },'tenants/a');
  assert.deepEqual(msgs.map(m=>m.messageId),['m1','dm2']);assert.match(seen[1],/cursor=abc/);
  await assert.rejects(allChiefMessages(async()=>({items:[original],hasMore:true,nextCursor:'loop'}),'tenants/a'));
  const employee=(unitId,name,employeeId)=>({unitId,name,employeeId,agentId:employeeId+'-agent',positionId:'p-'+employeeId,active:true});
  const employees=[employee('rapid','新执行者','e'),employee('company','新负责人','c'),employee('design','新顾问','r')];
  const org={employees,positions:employees.map(e=>({positionId:e.positionId,unitId:e.unitId,active:true})),
    orgUnits:[
      {unitId:'rapid',parentId:'company',systemRole:'rapid_response',headEmployeeId:'c',active:true},
      {unitId:'company',parentId:null,systemRole:null,headEmployeeId:'c',active:true},
      {unitId:'design',parentId:'company',systemRole:'org_design',headEmployeeId:'r',active:true},
    ]};
  assert.deepEqual(readRoster(org).employees,roster);
  employees[0].agentId=employees[1].agentId;
  assert.throws(()=>readRoster(org),{code:'ROSTER_MISMATCH'});
});

test('default direct delivery checks every origin root and F02 rejects extra roots or children', async () => {
  const makeDirect = (taskId, messageId, text) => {
    const task = structuredClone(root);
    task.task = { ...task.task, taskId, assignee: actor('e'), deliveryReceipt: { ...receipt, rootTaskId: taskId, deliveryMessageId: messageId } };
    task.children = [];
    task.submissions[0] = { ...task.submissions[0], submitter: actor('e'), resultMarkdown: text };
    return { task, reply: { ...delivered, messageId, deliveredForRootTaskId: taskId, content: text } };
  };
  const records = [makeDirect('report', 'dm-r', 'Report\n'), makeDirect('faq', 'dm-f', 'FAQ')];
  const origin = { ...original, linkedRootTasks: records.map(record => ({ rootTaskId: record.task.task.taskId })) };
  const loaded = [];
  const roots = await readOriginTasks(async id => {
    loaded.push(id);
    return records.find(record => record.task.task.taskId === id).task;
  }, origin);
  assert.deepEqual(loaded, ['report', 'faq']);
  assert.deepEqual(await readOriginTasks(() => assert.fail('Unexpected Task lookup'), { ...origin, linkedRootTasks: [] }), []);
  const direct={ original:origin, roots, messages:records.map(record=>record.reply), roster };
  const complete = gradeDirectDelegation(direct);
  assert.equal(complete.deliveryStatus, 'PASS');
  assert.equal(complete.status, 'REVIEW_REQUIRED');
  const partial = { ...direct, messages: [records[0].reply] };
  const partialGrade = gradeDirectDelegation(partial);
  failed(partialGrade, 'two-independent-deliverables');
  const dir = mkdtempSync(join(tmpdir(), 'office-direct-evidence-'));
  try {
    const { directDeliverables } = saveGradedArtifacts(dir, 'direct', partial, partialGrade.evidence);
    assert.equal(directDeliverables.length, 1);
    const [{ acceptance, delivery, taskId }] = directDeliverables;
    assert.equal(taskId, 'report');
    assert.equal(readFileSync(join(dir, acceptance.filename), 'utf8'), 'Report\n');
    assert.equal(readFileSync(join(dir, delivery.filename), 'utf8'), 'Report\n');
    assert.deepEqual(readdirSync(dir).sort(), ['direct-1-accepted.md', 'direct-1-delivery.md']);
  } finally { rmSync(dir,{recursive:true,force:true}); }
  failed(gradeDirectDelegation({ ...direct, messages:[direct.messages[0], {...direct.messages[1],content:direct.messages[0].content}] }),
    'two-independent-deliverables');
  const ledger={ activity:[], attempts:4, settlements:{'normal-final':1}, publishedWithMissingDelivery:0,
    missingToolDeliveries:0, acceptedBusinessWithoutPublication:0,
    officeHandoffs:[coveredNotice('c','message','m1'),coveredNotice('e','task','report'),coveredNotice('e','task','faq')],
    toolOutcomes:[['e','office-TaskDetail-submit_work'],['c','office-TaskDetail-review_work'],['c','office-Conversation-send_message']]
      .map(([agentId,tool])=>({agentId,tool,calls:2,status:'succeeded'})) };
  const ids={employees:roster,agents:roster};
  const placeholders=[makeDirect('report','dm-r','稍后给你'),makeDirect('faq','dm-f','还在准备')];
  const placeholderResult=rate('direct',{...direct,roots:placeholders.map(r=>r.task),messages:placeholders.map(r=>r.reply)},ids,ledger);
  assert.equal(placeholderResult.deliveryStatus,'PASS');
  assert.equal(placeholderResult.stages.formalDelivery,true);
  assert.equal(placeholderResult.workflowStatus,'PASS');
  assert.equal(placeholderResult.contentStatus,'REVIEW_REQUIRED');
  assert.equal(placeholderResult.businessStatus,'REVIEW_REQUIRED');
  assert.equal(placeholderResult.status,'REVIEW_REQUIRED');
  failed(rate('direct',{...direct,roots:[]},ids,ledger),'executor-received-both-direct-assignments');
  ledger.officeHandoffs.pop();
  failed(rate('direct',direct,ids,ledger),'executor-received-both-direct-assignments');
  const joint = sample();
  joint.original.linkedRootTasks.push({ rootTaskId: 'another-root' });
  failed(gradeOffice(joint), 'exact-f02-task-tree');
  const extraChild = sample();
  extraChild.root.children.push({ taskId: 'other-child', assignee: actor('r') });
  failed(gradeOffice(extraChild), 'exact-f02-task-tree');
});

test('tool diagnostics use the last original result and expose only known public vocabulary',async()=>{
  const { DatabaseSync } = await import('node:sqlite');
  const { readToolOutcomes } = await import('./journal-evidence.mjs');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE operations(operationId INTEGER,agentId TEXT,publicToolName TEXT,status TEXT,requestId TEXT,toolCallId TEXT); CREATE TABLE operationFacts(seq INTEGER,operationId INTEGER,result TEXT); CREATE TABLE modelRequests(requestId TEXT,parts TEXT);');
    const operation = db.prepare('INSERT INTO operations(operationId,agentId,publicToolName,status) VALUES(?,?,?,?)');
    const fact = db.prepare('INSERT INTO operationFacts VALUES(?,?,?)');
    operation.run(1,'executor','office-TaskDetail-submit_work','failed');
    fact.run(1,1,null);
    fact.run(2,1,JSON.stringify({status:'completed',result:{success:false,error:{code:'INVALID_INPUT',path:'$.args.result',message:'PRIVATE_CANARY'}}}));
    operation.run(2,'executor','PRIVATE_CANARY','not_dispatched');
    fact.run(3,2,JSON.stringify({code:'PRIVATE_CANARY',path:'$.PRIVATE_CANARY'}));
    operation.run(3,'supervisor','office-Home-create_task','failed');
    fact.run(4,3,JSON.stringify({status:'completed',result:{success:false,error:{code:'FORBIDDEN',message:'PRIVATE_CANARY'}}}));
    operation.run(4,'supervisor','office-Home-create_task','failed');
    fact.run(5,4,JSON.stringify({status:'rejected',issue:{code:'REF_NOT_VISIBLE',path:'$.args.parent_task',message:'PRIVATE_CANARY'}}));
    operation.run(5,'supervisor','office-Home-create_task','failed');
    fact.run(6,5,JSON.stringify({outcomeStatus:'failed',error:{code:'REF_VALUE_UNSUPPORTED',path:'$.args.assignee.entity_type',message:'PRIVATE_CANARY'}}));
    operation.run(6,'executor','office-Home-calculate','succeeded');
    fact.run(7,6,JSON.stringify({status:'completed',result:{success:true,data:{results:[{value:'PRIVATE_CANARY'}]}}}));
    db.exec("UPDATE operations SET requestId='original-request',toolCallId='ambiguous' WHERE operationId=3");
    db.exec("UPDATE operations SET requestId='original-request',toolCallId='create-child' WHERE operationId=5");
    const call = {type:'tool-call',toolName:'office-Home-create_task',toolCallId:'create-child',input:{
      args:{assignee:{id:'PRIVATE_CANARY'},parent_task:'PRIVATE_CANARY',brief:'PRIVATE_CANARY'},
      refSlots:['parent_task','PRIVATE_CANARY','assignee.id'],
    }};
    db.prepare('INSERT INTO modelRequests VALUES(?,?)').run('original-request',JSON.stringify([
      {...call,toolCallId:'ambiguous',input:{args:{internal_only:true}}}, {...call,toolCallId:'ambiguous'}, call,
    ]));
    const rows = readToolOutcomes(db);
    assert.equal(rows.length,6);
    assert.ok(rows.some(r=>r.tool==='office-Home-calculate'&&r.status==='succeeded'&&r.calls===1));
    assert.ok(rows.some(r=>r.tool==='office-TaskDetail-submit_work'&&r.issue==='INVALID_INPUT'&&r.field==='result'&&r.calls===1));
    assert.ok(rows.some(r=>r.tool==='other'&&r.issue==='other'&&r.field===null));
    assert.deepEqual(rows.filter(r=>r.tool==='office-Home-create_task').map(r=>[r.issue,r.field]).sort(),[
      ['FORBIDDEN',null],['REF_NOT_VISIBLE','parent_task'],['REF_VALUE_UNSUPPORTED','assignee'],
    ]);
    assert.deepEqual(rows.find(r=>r.issue==='REF_VALUE_UNSUPPORTED').taskInputShape,{
      assignee:'object',parent_task:'text',origin_message:null,internal_only:null,refSlots:['assignee.id','parent_task'],
    });
    assert.equal(rows.find(r=>r.issue==='FORBIDDEN').taskInputShape,undefined);
    assert.ok(!JSON.stringify(rows).includes('PRIVATE_CANARY'));
  } finally { db.close(); }
});

test('navigation evidence distinguishes a complete selected Ref from a literal without exposing either',async()=>{
  const { DatabaseSync }=await import('node:sqlite');
  const { readNavigationEncodings }=await import('./journal-evidence.mjs');
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE modelRequests(requestId TEXT,parts TEXT); CREATE TABLE operations(requestId TEXT,toolCallId TEXT,agentId TEXT,publicToolName TEXT,status TEXT)');
    const calls=[
      {toolCallId:'a',input:{args:{target:'office.home.tasks[0]'},refSlots:['target']}},
      {toolCallId:'b',input:{args:{target:{entity_type:'task',id:'PRIVATE_CANARY'}},refSlots:[]}},
      {toolCallId:'c',input:{args:{target:{entity_type:'task',id:'office.home.tasks[0]'}},refSlots:[]}},
    ];
    db.prepare('INSERT INTO modelRequests VALUES(?,?)').run('req',JSON.stringify(calls));
    for(const call of calls)db.prepare('INSERT INTO operations VALUES(?,?,?,?,?)').run('req',call.toolCallId,'worker','office-Home-open_detail',call.toolCallId==='a'?'succeeded':'failed');
    const rows=readNavigationEncodings(db);
    assert.ok(rows.some(r=>r.encoding==='selected-target'&&r.status==='succeeded'));
    assert.ok(rows.some(r=>r.encoding==='literal-object'&&r.idForm==='other-literal'&&r.entity==='task'));
    assert.ok(rows.some(r=>r.encoding==='literal-object'&&r.idForm==='office-ref-address'));
    assert.ok(!JSON.stringify(rows).includes('PRIVATE_CANARY'));
  } finally { db.close(); }
});

test('record public provider blocking details without copying unrecognized text into acceptance reports',async()=>{
  const {boundedIssueCode}=await import('./journal-evidence.mjs');
  for(const code of ['PROVIDER_HTTP_401','PROVIDER_HTTP_403','PROVIDER_HTTP_404','PROVIDER_HTTP_429','PROVIDER_HTTP_502','PROVIDER_HTTP_503',
    'PROVIDER_HTTP_429_RETRIES_EXHAUSTED','PROVIDER_HTTP_502_RETRIES_EXHAUSTED','PROVIDER_HTTP_503_RETRIES_EXHAUSTED',
    'HOST_MODEL_ATTEMPT_UNCONFIRMED','HOST_PROVIDER_RETRY_LIMIT']){
    assert.equal(boundedIssueCode(code),code);
  }
  for(const value of [null,'PROVIDER_HTTP_401_RETRIES_EXHAUSTED','PROVIDER_HTTP_429_RETRIES_EXHAUSTED private detail']){
    assert.equal(boundedIssueCode(value),null);
  }
});

test('offline diagnostics expose only observed numeric HTTP status and whitelisted validation enums',async()=>{
  const {DatabaseSync}=await import('node:sqlite'),{readModelDiagnostics}=await import('./journal-evidence.mjs');
  const db=new DatabaseSync(':memory:');
  try{
    db.exec('CREATE TABLE runSettlements(body TEXT)');
    const secret='PRIVATE_CONTENT_CANARY';
    const attempts=[
      {httpStatus:200,issue:{code:'E_MODEL_RESPONSE_INVALID',validationReason:'post_finish_output',message:secret},transport:'attempted',acceptance:'not-accepted'},
      {httpStatus:401,issue:{code:'E_PROVIDER_HTTP',message:secret},transport:'attempted',acceptance:'not-accepted'},
      {issue:{code:'E_TRANSPORT_UNCERTAIN',message:secret},transport:'uncertain',acceptance:'not-accepted'},
      {httpStatus:'401',issue:{code:secret,validationReason:secret},transport:secret,acceptance:secret},
    ];
    db.prepare('INSERT INTO runSettlements VALUES(?)').run(JSON.stringify({attempts,issue:{code:secret,message:secret}}));
    const result=readModelDiagnostics(db);
    assert.deepEqual(result.observedHttpStatuses,{200:1,401:1});assert.deepEqual(result.validationReasons,{post_finish_output:1});
    assert.deepEqual(result.transportOutcomes,{attempted:2,uncertain:1});
    assert.equal(result.attemptIssueCodes.E_PROVIDER_HTTP,1);assert.equal(result.settlementIssueCodes.other,1);
    assert.ok(!JSON.stringify(result).includes(secret));
  }finally{db.close();}
});

test('archived call mismatches remain countable and only typed per-attempt comparisons leave SQLite',async()=>{
  const {DatabaseSync}=await import('node:sqlite'),{readModelDiagnostics}=await import('./journal-evidence.mjs');
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE runSettlements(body TEXT)');
    const requestId='c52ac634-c9f1-43f3-a9fc-96f8710b2a08', secret='PRIVATE_CANARY';
    const attempt={attempt:{requestCorrelation:requestId,attemptOrdinal:1},transport:'attempted',acceptance:'not-accepted',
      issue:{code:'E_MODEL_RESPONSE_INVALID',validationReason:'normalized_calls_mismatch'}};
    const safe={kind:'sdk_error_result',wireCalls:1,sdkAssistantCalls:1,sdkToolResults:1,ordinal:0,declared:false};
    db.prepare('INSERT INTO runSettlements VALUES(?)').run(JSON.stringify({attempts:[attempt,
      {...attempt,callComparison:{...safe,rawName:secret,rawInput:secret}},
      {...attempt,callComparison:{...safe,kind:secret}},
      {...attempt,attempt:{requestCorrelation:secret,attemptOrdinal:1},callComparison:safe}]}));
    const exported=readModelDiagnostics(db);
    assert.equal(exported.validationReasons.normalized_calls_mismatch,4);
    assert.deepEqual(exported.toolCallComparisons,[{requestId,attemptOrdinal:1,...safe}]);
    assert.ok(!JSON.stringify(exported).includes(secret));
  } finally { db.close(); }
});

test('single uses identical unrevealed source materials, the original Chief DM, equivalent scores, and no departmental Run',async()=>{
  const {singleAgentGoal}=await import('./invoice-materials.mjs');
  const {gradeInvoiceContent,gradeSingleOffice}=await import('./grade-office.mjs');
  assert.ok(singleAgentGoal().endsWith(businessGoal()));assert.match(singleAgentGoal().slice(0,-businessGoal().length),/本人独立/);
  assert.doesNotMatch(singleAgentGoal().slice(0,-businessGoal().length),/INV04|INV07|14200|9,?000|5,?200|680|create_task/);
  const solo=sample();solo.original.content=singleAgentGoal();solo.original.linkedRootTasks=[];solo.root=undefined;solo.child=undefined;
  const personal={...delivered,deliveredForRootTaskId:null,content:departmentResult};solo.messages=[solo.original,personal];
  const controls={router:{controlRevision:2},executor:{controlRevision:2}};
  const ids={employees:roster,agents:roster};
  const ledger={activity:[{agentId:'c',paused:0,exactHandoffs:1,armedAttempts:2,acceptedRequests:2,operations:1},
    ...['r','e'].map(agentId=>({agentId,paused:1,controlRevision:2,armedAttempts:0,acceptedRequests:0,operations:0}))],
    officeHandoffs:[coveredNotice('c','message','m1')],
    attempts:2,settlements:{'normal-final':1,'tool-round':1},publishedWithMissingDelivery:0,missingToolDeliveries:0,acceptedBusinessWithoutPublication:0};
  const rated=rate('single',solo,ids,ledger,controls);
  assert.equal(rated.status,'REVIEW_REQUIRED');assert.deepEqual(gradeSingleOffice(solo).checks,gradeInvoiceContent(departmentResult).checks);
  assert.deepEqual(rated.business.replyMessageIds,['dm2']);
  const ownTask={taskId:'own',parentId:null,level:'root',assignee:actor('c'),reviewer:{kind:'human_owner'},childCounts:{total:0}};
  const withTask={...solo,taskSummaries:[ownTask],original:{...solo.original,linkedRootTasks:[{rootTaskId:'own'}]},
    roots:[{task:ownTask,children:[]}]};
  const selfAssigned=rate('single',withTask,ids,ledger,controls);
  assert.equal(selfAssigned.workflowStatus,'PASS');
  assert.equal(selfAssigned.businessStatus,'REVIEW_REQUIRED');
  for (const invalidTask of [{...ownTask,assignee:actor('e')},{...ownTask,reviewer:actor('r')},{...ownTask,childCounts:{total:1}}]) {
    failed(rate('single',{...withTask,taskSummaries:[invalidTask],roots:[{task:invalidTask,children:[]}]},ids,ledger,controls),'no-delegated-work');
  }
  ledger.activity[1].armedAttempts=1;failed(rate('single',solo,ids,ledger,controls),'other-agents-paused-for-original-goal');
  ledger.activity[1].armedAttempts=0;solo.messages=[solo.original,{...personal,sender:actor('r')},{...personal,conversationId:'other'}];
  failed(rate('single',solo,ids,ledger,controls),'chief-personal-artifact-in-original-dm');
});

test('single baseline reads durable pause acknowledgement from both independent employees before allowing its one input',async()=>{
  const {pauseColleagues}=await import('./run-office.mjs');
  const agents=['c','r','e'].map(agentId=>({agentId,operationalControl:{paused:false,controlRevision:1}}));
  const actions=[];
  const api=async(path,body)=>{
    if(!body)return {agents:structuredClone(agents)};
    assert.equal(path,'tenants/t/governance/host/actions');assert.equal(body.action,'pause');assert.equal(body.expectedControlRevision,1);
    actions.push(body);const agent=agents.find(a=>a.agentId===body.agentId);agent.operationalControl={paused:true,controlRevision:2};return {agent:structuredClone(agent)};
  };
  const paused=await pauseColleagues(api,'tenants/t',{agents:roster});
  assert.deepEqual(actions.map(a=>a.agentId),['r','e']);assert.equal(new Set(actions.map(a=>a.operationKey)).size,2);
  assert.deepEqual(paused,{router:{agentId:'r',controlRevision:2},executor:{agentId:'e',controlRevision:2}});
  assert.equal(agents[0].operationalControl.paused,false);
});

test('unknown tokens stay null and partial Provider counts retain their coverage',async()=>{
  const {DatabaseSync}=await import('node:sqlite'),{readReportedUsage}=await import('./journal-evidence.mjs');
  const db=new DatabaseSync(':memory:');
  try{
    db.exec('CREATE TABLE runSettlements(body TEXT)');
    const insert=db.prepare('INSERT INTO runSettlements VALUES(?)');
    insert.run(JSON.stringify({attempts:[{transport:'attempted'}]}));
    assert.deepEqual(readReportedUsage(db),{availability:'unavailable',source:'provider-reported usage in durable attempt settlements',
      attemptsWithHttpResponse:1,reportedCounterCounts:{inputTokens:0,outputTokens:0,totalTokens:0},inputTokens:null,outputTokens:null,totalTokens:null});
    insert.run(JSON.stringify({attempts:[{transport:'attempted',usage:{inputTokens:9,outputTokens:0,totalTokens:9}},{transport:'uncertain',usage:{inputTokens:9000}}]}));
    const result=readReportedUsage(db);assert.equal(result.availability,'partial');assert.equal(result.inputTokens,9);
    assert.equal(result.outputTokens,0);assert.equal(result.attemptsWithHttpResponse,2);
  }finally{db.close();}
});

test('an original confirmed Chief smoke reply keeps its business result when a subsequent journal delivery is incomplete',()=>{
  const record=sample();record.root=undefined;record.child=undefined;record.original.linkedRootTasks=[];
  record.messages=[record.original,{...delivered,deliveredForRootTaskId:null,content:'已收到本地连通性检查'}];
  const ledger={activity:[{agentId:roster.chief,exactHandoffs:1,acceptedRequests:2}],attempts:2,settlements:{'tool-round':1,'incomplete-or-failed':1},
    officeHandoffs:[coveredNotice('c','message','m1')],
    publishedWithMissingDelivery:0,missingToolDeliveries:1,acceptedBusinessWithoutPublication:0};
  const result=rate('smoke',record,{agents:roster,employees:roster},ledger);
  assert.equal(result.status,'PASS');assert.equal(result.businessStatus,'PASS');assert.equal(result.journalStatus,'INCOMPLETE');
});
