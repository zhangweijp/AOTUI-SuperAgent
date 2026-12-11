import { hashValue } from './files.mjs';
import { conflict, id, json, pageSize } from './validation.mjs';

const targetKeys = ['desktopId','registrationId','installationId','appId','instanceId'];
const resourceSql = `SELECT r.resourceRunId,r.hostEpoch,r.agentId,r.grantId,r.incarnationId,r.installationId,
  i.desktopId,i.registrationId,i.appId,i.instanceId FROM resourceRuns r JOIN runtimeResourceIdentities i USING(resourceRunId)`;
const exactResource = (db,epoch,target) => db.prepare(resourceSql+` WHERE r.hostEpoch=? AND i.desktopId=? AND i.registrationId=?
  AND r.installationId=? AND i.appId=? AND i.instanceId=?`).get(epoch,...targetKeys.map(k=>id(target[k])));
const fields = (value,keys) => Object.fromEntries(keys.map(k=>[k,id(value[k])]));

export function terminalStatus(result) {
  if (result?.status==='completed' && typeof result.result?.success==='boolean') return result.result.success?'succeeded':'failed';
  if (typeof result?.issue?.code!=='string' || typeof result.issue.message!=='string') return;
  if (result.status==='unknown') return 'unknown';
  if (result.status==='rejected') return 'rejected_after_admission';
}

export function armWorkerDispatch(db,op,evidence) {
  const original = exactResource(db,op.hostEpoch,evidence.target);
  if (!original || original.agentId !== op.agentId || original.grantId !== op.grantId || original.incarnationId !== op.incarnationId)
    conflict('The Worker dispatch does not belong to the armed original resource.');
  db.prepare('INSERT INTO workerDispatches(operationId,resourceRunId,backendRequestId,turnId,invocationId) VALUES(?,?,?,?,?)')
    .run(op.operationId,original.resourceRunId,id(evidence.backendRequestId),id(evidence.turnId),id(evidence.invocationId));
}

function originalDispatch(db,operationId) {
  return db.prepare(`SELECT d.*,r.agentId,r.hostEpoch,r.installationId,i.desktopId,i.registrationId,i.appId,i.instanceId,
    f.factId AS firstEventId,f.result AS firstResult FROM workerDispatches d JOIN resourceRuns r USING(resourceRunId)
    JOIN runtimeResourceIdentities i USING(resourceRunId) LEFT JOIN operationFacts f ON f.seq=d.firstTerminalSeq
    WHERE d.operationId=?`).get(operationId);
}

function retain(db,{epoch,eventId,target,backendRequestId,result,resource,operationId,code}) {
  const identity=json(fields(target,targetKeys)), previous=db.prepare('SELECT * FROM runtimeReceiptIssues WHERE hostEpoch=? AND eventId=?').get(epoch,eventId);
  if (previous) {
    if (previous.target!==identity || previous.backendRequestId!==backendRequestId || previous.result!==result ||
        previous.operationId && operationId && previous.operationId!==operationId)
      conflict('The same Runtime event cannot identify different original receipts.');
    if (previous.resolvedAtMs===null && operationId && previous.code!==code)
      db.prepare('UPDATE runtimeReceiptIssues SET operationId=?,agentId=?,code=? WHERE hostEpoch=? AND eventId=?')
        .run(operationId,resource?.agentId??null,code,epoch,eventId);
  } else {
    db.prepare('INSERT INTO runtimeReceiptIssues VALUES(?,?,?,?,?,?,?,?,?,NULL)').run(
      epoch,eventId,code,resource?.agentId??null,operationId??null,identity,backendRequestId,result,Date.now());
  }
}

function terminalConflict(db,dispatch,eventId,result,observe) {
  const {operationId,hostEpoch:epoch} = dispatch;
  const old=db.prepare('SELECT seq,digest FROM operationFacts WHERE operationId=? AND factId=?').get(operationId,eventId);
  const digest=hashValue(['runtime_terminal_conflict',dispatch.firstTerminalSeq,result]);
  if (old && old.digest!==digest) conflict('The original conflict event differs from its stored fact.');
  if (old) return {status:'conflict',recordRef:'execution:'+old.seq};
  retain(db,{epoch,eventId,target:dispatch,backendRequestId:dispatch.backendRequestId,result,resource:dispatch,operationId,code:'EXECUTION_FACT_CONFLICT'});
  const stored=db.prepare('INSERT INTO operationFacts(operationId,factId,status,digest,source,reference,result,atMs) VALUES(?,?,?,?,?,?,?,?)')
    .run(operationId,eventId,'conflicting_terminal_receipts',digest,'runtime_terminal_conflict',
      json({firstRecordRef:'execution:'+dispatch.firstTerminalSeq,backendRequestId:dispatch.backendRequestId}),result,Date.now());
  db.prepare("UPDATE operations SET status='unknown' WHERE operationId=?").run(operationId);
  const op=db.prepare('SELECT * FROM operations WHERE operationId=?').get(operationId);
  db.prepare("UPDATE sessions SET continuation='recovery_required' WHERE sourceRequestId=?").run(op.requestId);
  observe?.(db,op,'recovery','unresolved_unknown',undefined);
  return {status:'conflict',recordRef:'execution:'+stored.lastInsertRowid};
}

// This hook is only fed by a terminal Runtime F with the original operation and locator.
export function checkOriginalTerminal(db,op,eventId,reference,body,conflictsWithEventId,observe) {
  const dispatch=originalDispatch(db,op.operationId);
  if (!dispatch) {
    if (conflictsWithEventId) conflict('The prior Runtime dispatch and terminal receipt need offline correlation.');
    return;
  }
  if (!reference || ['desktopId','appId','instanceId','turnId','invocationId'].some(key=>reference[key]!==dispatch[key]))
    conflict('The terminal receipt belongs to another original Worker invocation.');
  if (!dispatch.firstTerminalSeq) {
    if (conflictsWithEventId) conflict('The claimed first Runtime receipt is not yet durable.');
    return dispatch;
  }
  if (conflictsWithEventId && conflictsWithEventId!==dispatch.firstEventId) conflict('The conflicting Runtime receipt identifies another first result.');
  if (body===dispatch.firstResult) return {recordRef:'execution:'+dispatch.firstTerminalSeq};
  return terminalConflict(db,dispatch,eventId,body,observe);
}

const unconfirmed = code => ({status:'unconfirmed',issue:{code,message:'Original Runtime receipt requires verified reconciliation.'}});
export function runtimeReceiptMethods({finish,read,hostEpoch,observe}) {
  return {
    reconcileBackendReceipt({eventId,target,backendRequestId,result}) {
      id(eventId);id(backendRequestId);
      // An unsupported/oversized envelope can freeze its original binding, but cannot prove equality.
      let body=null;
      try {body=json(result,256*1024);} catch { /* Preserve the Runtime-provided event identity in the blocker. */ }
      return finish(db=>{
        const resource=exactResource(db,hostEpoch,target);
        const found=resource && db.prepare('SELECT operationId FROM workerDispatches WHERE resourceRunId=? AND backendRequestId=?')
          .get(resource.resourceRunId,backendRequestId);
        const dispatch=found && originalDispatch(db,found.operationId);
        if (!dispatch?.firstTerminalSeq || body===null || !terminalStatus(result)) {
          const code=body===null?'EXECUTION_EVIDENCE_CAPACITY':!terminalStatus(result)?'LATE_RECEIPT_INVALID':
            dispatch?'LATE_RECEIPT_FIRST_FACT_UNCONFIRMED':'LATE_RECEIPT_UNBOUND';
          retain(db,{epoch:hostEpoch,eventId,target,backendRequestId,result:body,resource,operationId:dispatch?.operationId,code});
          return unconfirmed(code);
        }
        if (body!==dispatch.firstResult) return terminalConflict(db,dispatch,eventId,body,observe);
        const old=db.prepare('SELECT target,backendRequestId,result FROM runtimeReceiptIssues WHERE hostEpoch=? AND eventId=?')
          .get(hostEpoch,eventId);
        if (old) {
          if (old.target!==json(fields(target,targetKeys)) || old.backendRequestId!==backendRequestId || old.result!==body)
            return unconfirmed('EXECUTION_FACT_CONFLICT');
          db.prepare('UPDATE runtimeReceiptIssues SET resolvedAtMs=? WHERE hostEpoch=? AND eventId=? AND resolvedAtMs IS NULL')
            .run(Date.now(),hostEpoch,eventId);
        }
        return {status:'duplicate',recordRef:'execution:'+dispatch.firstTerminalSeq};
      });
    },
    listRuntimeReceiptIssues(agentId,limit=100) {
      return read(db=>db.prepare(`SELECT hostEpoch,eventId,code,agentId,operationId,atMs FROM runtimeReceiptIssues
        WHERE resolvedAtMs IS NULL AND (agentId=? OR agentId IS NULL) ORDER BY atMs,eventId LIMIT ?`).all(id(agentId),pageSize(limit)));
    },
  };
}
