import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { readOfficeHandoffs } from './journal-evidence.mjs';

test('an Office review notification counts only the exact authorized recipient, grant and accepted model member',()=>{
  const office=new DatabaseSync(':memory:'),host=new DatabaseSync(':memory:');
  try {
    office.exec(`CREATE TABLE employees(tenant_id,employee_id,agent_id,role);
      CREATE TABLE outbox(tenant_id,employee_id,request_id,installation_id,incarnation_id,grant_id,subject_type,subject_id,home_projection_seq,created_at,accepted_at,handed_off_at);
      INSERT INTO employees VALUES('space','e','agent','chief'),('foreign','other','agent','chief');
      INSERT INTO outbox VALUES('space','e','n1','office','i','g','task','root',1,7,8,9),
      ('space','e','n2','office','i','revoked','task','second',2,4,NULL,NULL),('space','e','n3','office','i','g','task','third',3,5,6,NULL),
      ('foreign','other','outside','office','i','g','task','private',1,1,2,3);`);
    host.exec(`CREATE TABLE agents(tenantId,agentId); INSERT INTO agents VALUES('space','agent');
      CREATE TABLE attention(attentionId,agentId,requestId,installationId,incarnationId,grantId,status,handoffRequestId);
      CREATE TABLE requestMembers(attentionId,requestId,covered);
      CREATE TABLE modelRequests(requestId,agentId,status,finishReason);
      INSERT INTO attention VALUES('a1','agent','n1','office','i','g','HandedOff','r1'),
      ('a2','agent','n2','office','i','g','HandedOff','r2'),('a3','agent','n3','office','i','g','Pending',NULL);
      INSERT INTO requestMembers VALUES('a1','r1',1),('a2','r2',1),('a3','r1',0);
      INSERT INTO modelRequests VALUES('r1','agent','accepted','stop'),('r2','agent','accepted','tool-calls');`);
    const rows=readOfficeHandoffs(host,office,'space');
    assert.deepEqual(rows.map(r=>[r.subjectId,r.hostStatus,r.coveredModelRequestId,r.finishReason]),[
      ['root','HandedOff','r1','stop'],['second',null,null,null],['third','Pending',null,null]]);
    host.exec("UPDATE modelRequests SET status='interrupted' WHERE requestId='r1'");
    assert.equal(readOfficeHandoffs(host,office,'space')[0].coveredModelRequestId,null);
  } finally {host.close();office.close();}
});
