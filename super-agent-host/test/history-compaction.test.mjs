import assert from 'node:assert/strict';
import test from 'node:test';
import {catalogBudget,planHistory} from '../src/agent/history-compaction.mjs';
import {withheldHistory} from '../src/storage/journal.mjs';

test('unknown endpoint or deployment cannot borrow a catalog model window',()=>{
  const profile={providerId:'openai',modelId:'gpt-4o',baseURL:'https://api.openai.com/v1'};
  assert.ok(catalogBudget(profile));
  assert.equal(catalogBudget({...profile,baseURL:'https://fixture.invalid/v1'}),undefined);
  assert.equal(catalogBudget({...profile,modelId:'private-deployment'}),undefined);
});

test('historical media, signatures and raw arguments stay outside summary and unbalanced units are barriers',()=>{
  const units=[
    {publicationSeq:1,messages:[{role:'user',content:withheldHistory}]},
    {publicationSeq:2,messages:[
      {role:'assistant',content:[{type:'reasoning',text:'private reasoning'},
        {type:'tool-call',toolName:'inspect',toolCallId:'one',input:{key:'private argument'},providerOptions:{thoughtSignature:'private signature'}}]},
      {role:'tool',content:[{type:'tool-result',toolName:'inspect',toolCallId:'one',output:{type:'content',value:[
        {type:'image-data',data:'private image'},{type:'text',text:'first '+'你'.repeat(3000)+' last'}]}}]}]},
    {publicationSeq:3,messages:[{role:'assistant',content:[{type:'text',text:'current'}]}]},
  ];
  const plan=()=>planHistory(units,null,undefined,'legacy');
  const {payload,through}=plan();
  assert.equal(through,2);
  assert.match(payload,/attachment omitted.*first.*last/);
  assert.doesNotMatch(payload,/private|current|�/);
  units[1].messages[1].content[0].toolCallId='other';
  assert.equal(plan(),undefined);
});
