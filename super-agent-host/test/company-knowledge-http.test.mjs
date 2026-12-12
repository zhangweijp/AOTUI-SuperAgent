import test from 'node:test';
import assert from 'node:assert/strict';
import {listenHumanApi} from '../src/human-api/http.mjs';
import {createHumanService} from '../src/human-api/service.mjs';
import {TenantEvents} from '../src/human-api/tenant-events.mjs';

test('the actual local HTTP boundary gives company publication only to the scoped Owner and exact closed intent',async()=>{
  const store={listProvisionings:()=>[{status:'ready',allocation:{tenantId:'lawful'}}]};
  const calls=[];
  const original={knowledgeId:'v',title:'Synthetic approved result',departmentId:'dept',publishedVersion:1,audience:'department',
    revision:2,body:'Synthetic reviewed content only.',sourceTasks:[],publishedAt:'2026-12-12T00:00:00.000Z'};
  async function exercise(office,fn) {
    const events=new TenantEvents();
    const endpoint=await listenHumanApi({api:createHumanService({store,office,events,scheduler:{wake:()=>assert.fail('No wake from release')}}),events});
    const call=(path,{body,token=endpoint.token}={})=>fetch(endpoint.apiUrl+'/tenants/'+path,{method:body?'POST':'GET',
      headers:{'x-aotui-local-token':token,...(body&&{'content-type':'application/json'})},...(body&&{body:JSON.stringify(body)})});
    try { await fn(call); } finally { await endpoint.close(); }
  }
  const route='/organization/published-knowledge';
  const exact={operationKey:'disclosure-reviewed',expectedRevision:2,publishedVersion:1};
  await exercise({},async call=>{
    assert.equal((await call('lawful'+route)).status,404);
  });
  await exercise({
    async listOwnerPublishedKnowledge(...args){ calls.push(args); return {items:[],nextCursor:null}; },
    async readOwnerPublishedKnowledge(...args){ calls.push(args); return original; },
    async publishCompanyKnowledge(...args){ calls.push(args); return {knowledgeId:'v',publishedVersion:1,revision:3,audience:'company'}; },
  },async call=>{
    assert.equal((await call('lawful'+route+'/v',{token:'absent-owner'})).status,403);
    assert.equal((await call('foreign'+route+'/v')).status,404);
    assert.equal((await call('lawful'+route+'/v/company-release',{body:{...exact,audience:'public',body:'Do not leak'}})).status,400);
    assert.equal((await call('lawful'+route+'/v/company-release',{body:{...exact,expectedRevision:0}})).status,400);
    assert.deepEqual(calls,[]);
    assert.deepEqual(await (await call('lawful'+route+'/v')).json(),original);
    assert.deepEqual(await (await call('lawful'+route+'?limit=2&cursor=sample')).json(),{items:[],nextCursor:null});
    assert.deepEqual(await (await call('lawful'+route+'/v/company-release',{body:exact})).json(),
      {knowledgeId:'v',publishedVersion:1,revision:3,audience:'company'});
    assert.deepEqual(calls,[['lawful','v'],['lawful',{limit:2,cursor:'sample'}],['lawful','v',exact]]);
  });
});
