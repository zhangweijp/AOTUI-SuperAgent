import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate as turn} from 'node:timers/promises';
import {createFeishu} from '../src/im/service.mjs';
import {modelKeyFiles} from '../src/model/profiles.mjs';
import {until} from './fixtures/real-host.mjs';
import {OfficeDb} from '../../apps/office-app/dist/service/database.js';
import {chiefFeed,sendChiefMessage,sendAgentMessage,listChiefMessages} from '../../apps/office-app/dist/service/chat.js';
import {provisionTenant} from '../../apps/office-app/dist/service/organization.js';
import {createTask,updateTask,reviewHumanTask} from '../../apps/office-app/dist/service/tasks.js';

const tenant='test',appId='cli_0011223344556677';
const employee=id=>({employeeId:id,agentId:id+'-agent',name:id,profile:''});
function event(text,id) {
  return {app_id:appId,tenant_key:'tenant',
    sender:{sender_type:'user',tenant_key:'tenant',sender_id:{open_id:'ou_owner'}},
    message:{chat_id:'oc_room',message_id:'om_'+id,chat_type:'p2p',message_type:'text',
      content:JSON.stringify({text}),create_time:String(Date.now())}};
}
test('Office receipt replay across both commit gaps, ordered catch-up, draft and desktop revision',async()=>{
  const root=mkdtempSync(join(tmpdir(),'feishu-recover-'));
  const path=join(root,'office.sqlite');
  let db=new OfficeDb(path),im,receive;
  const sent=[],commits=[];
  try {
    db.write(()=>{
      provisionTenant(db,'space',{operationKey:'create',tenant:{tenantId:tenant,name:'Sample',overview:''},
        units:{root:{unitId:'root'},orgDesign:{unitId:'design'},rapidResponse:{unitId:'rapid'}},
        roleKinds:{chiefRouter:{roleKindId:'chief'},departmentRouter:{roleKindId:'router'},executor:{roleKindId:'executor'}},
        positions:{companyHead:{positionId:'hc'},orgDesignHead:{positionId:'hd'},generalExecutor:{positionId:'he'}},
        employees:{companyHead:employee('Chief'),orgDesignHead:employee('Design'),generalExecutor:employee('Tom')}});
      db.configureInstallation({tenantId:tenant,employeeId:'Chief',agentId:'Chief-agent',installationId:'office',
        incarnationId:'incarnation',grantId:'grant'});
    });
    const owner=k=>sendChiefMessage(db,tenant,{operationKey:'desk'+k,content:'Desktop '+k});
    const chief=db.employee(tenant,'Chief');
    const dm=db.write(()=>owner(0)).message.conversationId;
    const reply=(operationKey,content)=>sendAgentMessage(db,chief,dm,chiefFeed(db,tenant).lastSeq,
      {operationKey,content,requestAttention:false,links:[],mentions:[]});
    db.write(()=>{for(let i=1;i<125;i++)owner(i);reply('old','old history');});
    // Reconstruct the prior v21 layout by removing only the new empty index in this fixture.
    db.write(()=>db.run('DROP TABLE chief_message_sources'));
    db.close(); db=new OfficeDb(path);
    assert.equal(chiefFeed(db,tenant).lastSeq,126);
    const pages=[];
    let interrupt=true,hang=true;
    function open() {
      im=createFeishu({root,vault:modelKeyFiles(root),refresh:()=>{},
        office:{chiefFeed:(t,seq)=>{
          const page=db.read(()=>chiefFeed(db,t,seq));
          pages.push(page.items.length);
          return page;
        }},
        connect:async options=>{
          receive=options.receive;options.state('online');
          return {async send(open,text,uuid) {
            sent.push({open,text,uuid});
            if(hang){hang=false;await new Promise(()=>{});}
          }};
        },
        submit:async(t,message,binding)=>{
          const receipt=db.write(()=>sendChiefMessage(db,t,message,binding));
          commits.push(receipt.message.messageId);
          if(interrupt){interrupt=false;await new Promise(()=>{});}
        }});
      im.start();
    }
    const change=(action,fields)=>im.change(tenant,{revision:im.status(tenant).revision,action,...fields});
    open();
    await change('save',{appId,secret:'test-only'});
    await turn();
    receive(event((await change('pair')).code,'pair'));
    await change('confirm',{requestedAt:im.status(tenant).requestedAt});
    receive(event('Task','request'));
    await until(()=>commits.length,n=>n===1,'Office commit without Host receipt');
    im.close(); open();
    await until(()=>commits.length,n=>n===2,'receipt recovery');
    assert.equal(commits[0],commits[1]);
    assert.equal(chiefFeed(db,tenant).lastSeq,127);
    assert.deepEqual(sent,[]);
    im.close();
    const long='🖋'.repeat(4000);
    db.write(()=>{
      reply('long',long);
      const task=createTask(db,chief,{operationKey:'task',title:'Review',brief:'check this',
        originMessage:{entity_type:'message',id:commits[0]},assignee:{entity_type:'employee',id:'Chief'}});
      const first=updateTask(db,chief,task,{kind:'submit_work',operationKey:'draft',result:'First draft'});
      const revised=reviewHumanTask(db,tenant,task.taskId,{operationKey:'revise',decision:'revise',feedback:'Please revise',
        expectedTaskRevision:first.revision,expectedReqVersion:first.reqVersion,submissionId:first.submissionId});
      updateTask(db,chief,revised.task,{kind:'submit_work',operationKey:'second',result:'Desktop second draft'});
      for(let i=125;i<334;i++)owner(i);
      reply('latest','desktop only');
    });
    open();
    await until(()=>sent.length,n=>n===1,'unconfirmed send');
    assert.ok(pages.filter(n=>n===100).length>=2);
    im.close();open();
    await until(()=>sent.length,n=>n>=4,'replay and ordered multipart');
    assert.equal(sent[0].uuid,sent[1].uuid);
    assert.equal(sent[1].text+sent[2].text,long);
    assert.equal(sent[3].text,'First draft');
    const feed=chiefFeed(db,tenant,127);
    assert.equal(feed.items[2].content,'Please revise');
    assert.equal(feed.items[2].binding,null);
    assert.equal(feed.items[2].owner,1);
    assert.equal(im.display(tenant,feed.items).filter(m=>m.channel==='feishu').length,2);
    const latest=listChiefMessages(db,tenant).items.at(-1);
    assert.equal(latest.content,'desktop only');
    assert.equal(im.display(tenant,[latest])[0].channel,undefined);
    const text='飞书🖋'.repeat(5000);
    receive(event(text,'late'));
    im.close();open();
    await until(()=>commits.length,n=>n===6,'durable inbox before async processing');
    assert.equal(listChiefMessages(db,tenant,{limit:4}).items.map(m=>m.content).join(''),text);
    assert.equal(sent.length,4);
  } finally {im?.close();db.close();rmSync(root,{recursive:true,force:true});}
});
