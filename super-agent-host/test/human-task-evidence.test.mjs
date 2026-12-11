import test from 'node:test';
import assert from 'node:assert/strict';
import { createHumanService } from '../src/human-api/service.mjs';

test('Office references retain identity through the Human API and return to Office for authorization', async () => {
  const ref = { entity_type:'message', id:'message:示例/1' };
  const detail = { requirements:[{links:[ref]}], submissions:[{evidenceLinks:[ref]}], cancellationRecord:{entries:[{links:[ref]}]} };
  const writes = [];
  const service = createHumanService({
    store:{}, vault:{}, events:{invalidate(){}}, scheduler:{wake(){}},
    office:{readTask:()=>detail, submitAuthorizedCleanupAction(tenantId, taskId, body) { writes.push({tenantId,taskId,body}); return detail; }},
  });
  const tenant = { tenantId:'company-a', taskId:'task-1' };
  const task = await service.task(tenant);
  const link = task.submissions[0].evidenceLinks[0];
  assert.equal(link, 'office://messages/' + encodeURIComponent(ref.id));
  assert.deepEqual(task.cancellationRecord.entries[0].links,[link]);
  const input = { operationKey:'verify', expectedTaskRevision:2, links:[link] };
  const written = await service.actCleanup(tenant,{},input);
  assert.deepEqual(writes,[{...tenant,body:{...input,links:[ref]}}]);
  assert.deepEqual(written.requirements[0].links,[link]);
  for (const invalid of ['https://example.invalid/item', 'office://tasks/%', 'office://tasks/%00id']) {
    await assert.rejects(service.actCleanup(tenant,{}, {...input,links:[invalid]}), {code:'VALIDATION_ERROR'});
  }
  assert.equal(writes.length,1);
});
