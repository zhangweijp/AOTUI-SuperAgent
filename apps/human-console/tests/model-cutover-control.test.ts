import { afterEach, expect, it, vi } from 'vitest';
import { LocalHumanApiClient } from '../src/renderer/services/local-api-client';
import { matchesModelCutoverReceipt, versionedModelOptions } from '../src/renderer/features/organization/model-cutover';
import {
  clearModelCutoverDraft, readModelCutoverDraft, saveModelCutoverDraft, type PendingModelCutover,
} from '../src/renderer/stores/ui-preferences';

afterEach(()=>vi.unstubAllGlobals());

const scope = { tenantId:'test/company', employeeId:'selected/employee', agentId:'selected-agent' };
const stage = { operationKey:'original-stage', expectedControlRevision:4, modelProfileId:'approved-target', expectedProfileRevision:9 };
const restore = { operationKey:'original-restore', expectedControlRevision:5 };

it('sends only each exact route and DTO, rejects unconfirmed model/control receipts, and replays the same body',async()=>{
  const attempts: {route:string; body:unknown}[]=[];
  const signal=new AbortController().signal;
  const client=new LocalHumanApiClient('http://127.0.0.1:43120/api/v1',async(url,opts)=>{
    const route=new URL(String(url)).pathname;
    attempts.push({route,body:JSON.parse(String(opts?.body))});
    expect(opts?.method).toBe('POST');
    expect(opts?.signal).toBe(signal);
    const result={agentId:scope.agentId,modelProfileId:stage.modelProfileId,status:'awaiting_source_approval',controlRevision:5};
    if(attempts.length===1)return Response.json({...result,controlRevision:6});
    if(attempts.length===2)return Response.json({...result,modelProfileId:'unselected'});
    if(attempts.length===3)return Response.json({...result,privateSidecar:'not a Console field'});
    const reversed={...result,modelProfileId:'original-profile',status:'restored',controlRevision:6};
    return Response.json(attempts.length===4 ? {...reversed,status:'awaiting_source_approval'}:reversed);
  });
  const input={...stage,agentId:'do-not-send',prompt:'do-not-send',apiKey:'do-not-send'};
  const first=()=>client.stageModelCutover(scope.tenantId,scope.employeeId,input,{signal});
  await expect(first()).rejects.toMatchObject({status:502,retryable:true});
  await expect(first()).rejects.toMatchObject({status:502});
  await expect(first()).resolves.toEqual({agentId:scope.agentId,modelProfileId:stage.modelProfileId,
    status:'awaiting_source_approval',controlRevision:5});
  const extra={...restore,modelProfileId:'do-not-substitute',status:'do-not-send'};
  const back=()=>client.restoreModelCutover(scope.tenantId,scope.employeeId,extra,{signal});
  await expect(back()).rejects.toMatchObject({status:502});
  await expect(back()).resolves.toEqual({agentId:scope.agentId,modelProfileId:'original-profile',status:'restored',controlRevision:6});
  const route='/api/v1/tenants/test%2Fcompany/organization/employees/selected%2Femployee/model-cutover';
  expect(attempts.map(x=>x.route)).toEqual([route,route,route,route+'/restore',route+'/restore']);
  expect(attempts.map(x=>x.body)).toEqual([stage,stage,stage,restore,restore]);
});

it('stores a prompt-free pending operation scoped to tenant, employee and Agent without replacement',()=>{
  const records=new Map<string,string>();
  vi.stubGlobal('localStorage',{setItem:(key:string,value:string)=>records.set(key,value),
    getItem:(key:string)=>records.get(key)??null,removeItem:(key:string)=>records.delete(key)});
  const draft={...scope, kind:'stage' as const, fromProfileId:'original-profile',
    input:{...stage,apiKey:'sentinel-secret',prompt:'sentinel-prompt'}, positionBrief:'sentinel-private'};
  expect(saveModelCutoverDraft(draft)).toBe(true);
  expect(Array.from(records.values()).join()).not.toContain('sentinel');
  expect(readModelCutoverDraft({...scope,tenantId:'foreign'})).toBeNull();
  expect(readModelCutoverDraft({...scope,employeeId:'other'})).toBeNull();
  expect(readModelCutoverDraft({...scope,agentId:'old-agent'})).toBeNull();
  const different={...draft,input:{...draft.input,operationKey:'cannot-replace'}};
  expect(saveModelCutoverDraft(different)).toBe(false);
  expect(clearModelCutoverDraft(different)).toBe(false);
  expect(readModelCutoverDraft(scope)).toEqual({...scope,kind:'stage',fromProfileId:'original-profile',input:stage});
  expect(clearModelCutoverDraft(draft)).toBe(true);
  expect(readModelCutoverDraft(scope)).toBeNull();
});

it('checks the selected Agent and the proved original restore recipient, not just a model receipt status',()=>{
  const draft: PendingModelCutover={...scope,kind:'restore',fromProfileId:'approved-target',originalModelProfileId:'original-profile',input:restore};
  const result: Parameters<typeof matchesModelCutoverReceipt>[1]={agentId:scope.agentId,modelProfileId:'original-profile',status:'restored',controlRevision:6};
  expect(matchesModelCutoverReceipt(draft,result)).toBe(true);
  expect(matchesModelCutoverReceipt(draft,{...result,agentId:'wrong-agent'})).toBe(false);
  expect(matchesModelCutoverReceipt(draft,{...result,modelProfileId:'not-original'})).toBe(false);
  expect(matchesModelCutoverReceipt(draft,{...result,modelProfileId:'approved-target'})).toBe(false);
  expect(matchesModelCutoverReceipt(draft,{...result,controlRevision:7})).toBe(false);
  expect(matchesModelCutoverReceipt(draft,{...result,status:'awaiting_source_approval'})).toBe(false);
});

it('presents only an existing valid different model with its exact current revision',()=>{
  const profile={profileId:'target',label:'Target',providerId:'local',modelId:'test-only',
    baseURL:'http://127.0.0.1:1',status:'valid' as const,configurationRevision:8,updatedAt:'2026-12-12T00:00:00.000Z'};
  expect(versionedModelOptions([profile,{...profile,profileId:'same'},{...profile,profileId:'unknown',configurationRevision:undefined},
    {...profile,profileId:'invalid',configurationRevision:0}], 'same').map(x=>x.value)).toEqual(['["target",8]']);
});
