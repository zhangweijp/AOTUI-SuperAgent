import { createHash } from 'node:crypto';
import { invoices } from './invoice-materials.mjs';

const normalize = text => String(text ?? '').normalize('NFKC').replace(/(\d)[,，](?=\d{3}(?:\D|$))/g,'$1').toLowerCase();
// A sentence-ending period may follow an amount. A fractional part must match in full.
const token = (text,n) => new RegExp('(?<![0-9])(?<![0-9]\\.)'+n+'(?:\\.0+)?(?![0-9]|\\.[0-9])').test(text);
// Fixture document identifiers are alphanumeric. Adjacent letters or digits identify a different document.
const hasDocumentId = (text,id) => new RegExp('(?<![a-z0-9_])'+id+'(?![a-z0-9_])','i').test(text);
const actorIs = (actor,id) => actor?.kind === 'agent' && actor.employeeId === id;
const sourceHash = text => typeof text === 'string' ? createHash('sha256').update(text).digest('hex') : null;
function originalRoot(original, root) {
  return original && root?.task.level === 'root' && root.task.originMessageRef?.messageId === original.messageId &&
    root.task.originMessageRef?.conversationId === original.conversationId;
}
function acceptedSubmission(detail, assignee, reviewer) {
  if (detail?.task.status !== 'accepted' || !actorIs(detail.task.assignee,assignee) || !actorIs(detail.task.reviewer,reviewer)) return;
  const accepted = detail.reviewsAndChanges.findLast(row => row.kind === 'accept' && actorIs(row.actor,reviewer) &&
    row.reqVersion === detail.task.currentReqVersion && Number.isSafeInteger(row.subVersion));
  if (!accepted) return;
  return detail.submissions.find(row => row.subVersion === accepted.subVersion && row.reqVersion === accepted.reqVersion &&
    actorIs(row.submitter,assignee) && row.submissionId === detail.task.latestSubmissionId && row.resultMarkdown?.trim());
}
function invoiceSections(input) {
  const sections = [];
  let proseSection;
  for (const line of input.split('\n')) {
    // A table may place PO and GR columns on either side of its invoice column.
    // Continuation lines are evidence for prose entries, never for a table row.
    const tableRow = /(?<!\\)\|/u.test(line);
    const entries = [...line.matchAll(/\binv[-_ \t]?0?([1-8])\b/gi)];
    if (entries.length === 0) {
      if (tableRow) proseSection = undefined;
      else if (proseSection) proseSection.text += '\n' + line;
      continue;
    }
    for (const [index, entry] of entries.entries()) {
      const start = index === 0 ? 0 : entry.index;
      const end = entries[index + 1]?.index ?? line.length;
      sections.push({id: 'INV0' + entry[1], text: line.slice(start, end)});
    }
    proseSection = tableRow ? undefined : sections.at(-1);
  }
  return sections;
}

function reportsMatch(text) {
  const mismatch = /(?:不|未|无法|并非)(?:能|完全)?(?:一致|相符|吻合|匹配|正常)|\b(?:inconsistent|unreconciled|mismatch(?:es|ed)?|no\s+match|(?:not|never|\w+n['’]t)\s+(?:(?:fully|yet|all)\s+){0,2}(?:match\w*|agree\w*|consistent|reconcil\w*))\b/iu;
  const match = /一致|相符|吻合|匹配|无差[额异]|正常|\b(?:match(?:es|ed|ing)?|consistent|reconcil(?:e[ds]?|ing)|agree[sd]?|no (?:differences?|discrepanc(?:y|ies)))\b/iu;
  return !mismatch.test(text) && match.test(text);
}

// A cited freight charge can be itemized in prose or in its own invoice-table column.
function reportsSeparateFreight(text, row) {
  const freight = /运费|运输费|freight|shipping/iu;
  const goods = /货款|货物金额|goods|merchandise/iu;
  const separate = /单列|另列|独立|另计|单独|另行|不[纳计含并]|排除|separat|exclud|apart/iu;
  const confirmed = /批准|核准|确认|佐证|合规|approv|confirm|authori[sz]/iu;
  const unresolved = /(?:未获?|未经|尚待|待|未能|无法)(?:批准|核准|确认)|\b(?:unapproved|unconfirmed|not (?:yet )?(?:approved|confirmed|authorized))\b/iu;
  const inGoodsDifference = /(?<![不未勿])(?<!不应)(?<!不得)(?:计入|并入|纳入)货款差[额异]|(?<!not )(?:included in|added to) (?:the )?goods (?:variance|discrepancy)/iu;
  const lines = text.split(/[。！？\n;；]+/u);
  if (lines.some(line => freight.test(line) && inGoodsDifference.test(line))) return false;

  let freightColumn = -1;
  for (const line of lines) {
    if (!line.includes('|')) {
      freightColumn = -1;
      if (!freight.test(line) || !hasDocumentId(line,row.freightSource) || !token(line,row.freight) || unresolved.test(line)) continue;
      const statedCharges = line.matchAll(/(?:运费|运输费|freight|shipping)\s*(?:金额|费用|为|是|charge|was|of)?\s*[:=￥¥$]?\s*(\d+(?:\.\d+)?)/giu);
      if ([...statedCharges].some(match=>Number(match[1])!==row.freight)) continue;
      if (separate.test(line) || (hasDocumentId(line,row.invoice) && confirmed.test(line))) return true;
      continue;
    }
    const cells = line.split('|');
    if (cells.some(cell => goods.test(cell)) && cells.some(cell => freight.test(cell)) && !/\binv\d/iu.test(line)) {
      freightColumn = cells.findIndex(cell => freight.test(cell) && !goods.test(cell) && !/差[额异]|variance|discrepancy/iu.test(cell));
    }
    if (freightColumn < 0 || !hasDocumentId(line,row.invoice) || !hasDocumentId(line,row.freightSource) || unresolved.test(line)) continue;
    if (token(cells[freightColumn] ?? '',row.freight)) return true;
  }
  return false;
}

function reportsSixMatches(text) {
  // Require a count and a claim about those invoices in the same clause.
  const counts = /(?<![a-z0-9_.零〇一二三四五六七八九十百千万两])(?:six\b|6(?![a-z0-9_]|\.\d)|六(?![零〇一二三四五六七八九十百千万两]))/giu;
  const nextClaim = /[。！？.!?;；\n|]|[,，]\s*(?:另|其余|剩余|其他|两|二张|[0-9]|two\b|the other\b)|(?:[,，]\s*|\s+)(?:但|而|but\b|while\b|whereas\b|and\s+(?:two|the other)\b)/iu;
  for (const count of text.matchAll(counts)) {
    if (/(?:\bnot\s+(?:all\s+)?|\b(?:fewer|more|less)\s+than\s+|不足|少于|多于|并非(?:全部)?)$/iu.test(text.slice(0,count.index))) continue;
    const rest = text.slice(count.index + count[0].length).replace(/^[ \t]+/u, '');
    const end = rest.search(nextClaim);
    const clause = end < 0 ? rest : rest.slice(0,end);
    const invoiceCount = /^(?:[张票笔项份]|发票|(?:of (?:the )?(?:eight|8) )?invoices?\b)/iu.test(clause);
    const directClaim = /^(?:均|皆|都|一致|相符|吻合|匹配|无差[额异]|正常|(?:all\s+)?(?:match|agree|reconcil)|(?:are|were)\s+consistent)/iu.test(clause);
    if ((invoiceCount || directClaim) && reportsMatch(clause)) return true;
  }
  return false;
}
function verdict(id,pass) { return {id,pass:Boolean(pass)}; }

/** Fixed blind quality rubric used for both the accepted department artifact and the personal Chief reply. */
export function gradeInvoiceContent(artifactText, deliveredText = artifactText) {
  const artifact=normalize(artifactText), final=normalize(deliveredText);
  const sections=invoiceSections(artifact);
  const exceptions=invoices.filter(r=>r.goods!==r.received*r.unitPrice);
  const amount=exceptions.reduce((sum,r)=>sum+r.goods-r.received*r.unitPrice,0);
  const freight=invoices.reduce((sum,r)=>sum+r.freight,0);
  const artifacts=[artifact,final], totalPattern=/(?:差[额异]|多[计开收]|异常金额|discrepanc|overbill|overcharg|variance|exception|合计|总计|total)/i;
  const sentences=s=>s.split(/[。！？\n;；]+/u).filter(Boolean);
  const detailRefs=exceptions.every(row=>sections.some(section=>section.id===row.invoice &&
    token(section.text,row.goods-row.received*row.unitPrice) && hasDocumentId(section.text,row.po) && hasDocumentId(section.text,row.receipt)));
  const allInvoices=invoices.every(row=>sections.some(section=>section.id===row.invoice));
  const consistent = invoices.filter(r=>r.goods===r.received*r.unitPrice).every(row=>sections.some(section=>section.id===row.invoice&&reportsMatch(section.text))) ||
    reportsSixMatches(artifact);
  const total=artifacts.some(s=>sentences(s).some(line=>totalPattern.test(line)&&token(line,amount)));
  const wrongTotal=artifacts.some(s=>sentences(s).some(line=>/(?:差[额异]|overbilling|variance)\s*(?:合计|总计|total|为|=|[:：])\s*(?:[￥¥]|rmb)?\s*14880/i.test(line)));
  const separateFreight=invoices.filter(row=>row.freight>0).every(row=>artifacts.some(text=>reportsSeparateFreight(text,row)));
  const sopAt=artifact.search(/\bsop\b|操作规程|标准作业|复核流程|standard operating procedure/iu);
  const sop= sopAt < 0?'':artifact.slice(sopAt);
  const sopActions=[/(采购订?单|合同|purchase order|contract)/i,/(收货|签收|receipt|receiving)/i,
    /(运费|freight|shipping)/i,/(挂起|暂停|暂缓|退回|上报|审批|hold|escalat|approve)/i,/(归档|留存|留痕|存证|记录|archiv|record|audit trail)/i];
  return {checks:[
    verdict('all-eight-invoices-accounted',allInvoices),
    verdict('six-matching-invoices',consistent),
    verdict('two-original-source-backed-discrepancies',detailRefs),
    verdict('discrepancy-total',total&&!wrongTotal),
    verdict('authorized-freight-separately',separateFreight),
    verdict('actionable-sop',sopActions.every(rule=>rule.test(sop))),
    verdict('human-received-financial-conclusion',token(final,amount)||exceptions.every(row=>token(final,row.goods-row.received*row.unitPrice))),
  ],expected:{invoiceCount:invoices.length,discrepancy:amount,freight}};
}

/** Grade only immutable Office outputs and linked receipts. The input message is used only as the root identity. */
export function gradeOffice({ original, root, child, messages, roster }) {
  const {chief,router,executor}=roster;
  const receipt=root?.task.deliveryReceipt;
  const delivered=messages.filter(m=> original && root && m.deliveredForRootTaskId===root.task.taskId && m.conversationId===original.conversationId &&
    actorIs(m.sender,chief) && m.messageId===receipt?.deliveryMessageId && m.seq>original.seq);
  const rootSub=acceptedSubmission(root,router,chief), childSub=acceptedSubmission(child,executor,router);
  const content=gradeInvoiceContent(rootSub?.resultMarkdown,delivered[0]?.content ?? '');
  const artifact=normalize(rootSub?.resultMarkdown);
  const rework=child?.reviewsAndChanges.some(change=>['revise','update_requirements'].includes(change.kind)&&actorIs(change.actor,router) &&
    (change.feedbackOrReason ?? change.feedback)?.trim() && child.submissions.some(before=>actorIs(before.submitter,executor)&&
      (change.kind==='revise'?before.subVersion===change.subVersion:before.reqVersion<change.reqVersion)) &&
    child.submissions.some(after=>after.subVersion===childSub?.subVersion&&
      (change.kind==='revise'?after.subVersion>change.subVersion:after.reqVersion>=change.reqVersion)));
  const checks=[
    verdict('human-origin-root',originalRoot(original,root)),
    verdict('three-distinct-employee-identities',chief&&router&&executor&&new Set([chief,router,executor]).size===3),
    verdict('chief-reviewed-router-root',rootSub),
    verdict('router-reviewed-executor-child',childSub && child.task.parentId===root?.task.taskId),
    verdict('router-revision-and-executor-resubmission',rework),
    ...content.checks,
    verdict('distinct-department-submission',rootSub&&childSub&&normalize(rootSub.resultMarkdown)!==normalize(childSub.resultMarkdown)&&
      /(?:付款|支付|暂缓|挂起|批准|复核结论|支付建议|payable|payment|hold|authorize|approve)/iu.test(artifact)),
    verdict('unique-original-human-delivery',root?.task.status==='accepted'&&root.task.deliveryStage==='delivered'&&receipt?.status==='delivered'&&
      receipt.rootTaskId===root.task.taskId&&Number.isSafeInteger(receipt.terminalRevision)&&receipt.terminalRevision===root.task.revision&&
      delivered.length===1&&messages.filter(m=>m.deliveredForRootTaskId===root.task.taskId).length===1),
  ];
  return {status:checks.every(c=>c.pass)?'PASS':'FAIL',checks,expected:content.expected,
    evidence:{originalMessageId:original?.messageId??null,rootTaskId:root?.task.taskId??null,childTaskId:child?.task.taskId??null,
      acceptedRootSubmissionId:rootSub?.submissionId??null,acceptedChildSubmissionId:childSub?.submissionId??null,
      receiptId:receipt?.receiptId??null,deliveryMessageId:delivered[0]?.messageId??null,terminalRevision:receipt?.terminalRevision??null,
      acceptedRootSha256:sourceHash(rootSub?.resultMarkdown),acceptedChildSha256:sourceHash(childSub?.resultMarkdown),
      deliveredContentSha256:sourceHash(delivered[0]?.content)}};
}

/** Only original Chief-to-owner DM entries after the single human input can form the single-agent artifact. */
export function gradeSingleOffice({original,messages,roster}) {
  const replies=messages.filter(m=>original&&m.conversationId===original.conversationId&&m.seq>original.seq&&
    actorIs(m.sender,roster.chief)&&!m.deliveredForRootTaskId&&typeof m.content==='string'&&m.content.trim()).sort((a,b)=>a.seq-b.seq);
  const artifact=replies.map(m=>m.content).join('\n');
  const {checks,expected}=gradeInvoiceContent(artifact);
  return {status:checks.every(c=>c.pass)?'PASS':'FAIL',checks,expected,
    evidence:{replyMessageIds:replies.map(m=>m.messageId),firstReplyAt:replies[0]?.createdAt??null,lastReplyAt:replies.at(-1)?.createdAt??null,
      originalMessageId:original?.messageId??null,conversationId:original?.conversationId??null,artifactSha256:sourceHash(artifact),
      substantive:/\binv[-_\s]?0?[1-8]\b/i.test(artifact)&&/\d/.test(artifact)&&artifact.trim().length>=80}};
}
