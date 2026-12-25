// Node 24, read-only Harness checkout with its workspace packages built.
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const {summarizeWithLlm}=await import(pathToFileURL(resolve(process.argv[2],'packages/compaction/compaction-basic/src/summarizer.ts')));
const text=text=>({type:'text',text});
const reasoning={type:'reasoning',text:'hidden'};
const tool={type:'tool-call',id:'t',name:'read',arguments:{}};
for(const [name,blocks,finish,expected] of [
  ['mixed',[reasoning,text('A'),reasoning,text('B')],'stop','AB'],
  ['reasoning only',[reasoning],'stop',/no text/],
  ['blank',[text(' ')],'stop',/no text/],
  ['tool only',[tool],'tool-calls',/no text/],
  ['tool and text',[tool,text('safe')],'tool-calls','safe'],
  ['image',[{type:'image',attachment:{}},text('A')],'stop',/image/],
  ['truncated',[text('partial')],'max-tokens',/truncated/],
  ['over 32 KiB',[text('x'.repeat(33000))],'stop','x'.repeat(33000)],
]){
  let calls=0;
  const ctx={llm:{async *stream(){
    calls++;
    for(const [index,block] of blocks.entries())yield {type:'block-end',index,block};
    yield {type:'finish',reason:{kind:finish}};
  }}};
  const result=summarizeWithLlm(ctx,{summarizationProvider:'',summarizationModel:'',maxTokens:65536},
    {messages:[]},{session:{id:'fixture',toolHistory:()=>[]}}, {provider:'fixture',model:'model'});
  if(expected instanceof RegExp)await assert.rejects(result,expected);
  else {
    const {summary}=await result;
    assert.ok(summary.every(part=>part.type==='text'));
    assert.equal(summary.map(part=>part.text).join(''),expected);
  }
  assert.equal(calls,1);
  console.log(name,'OK');
}
