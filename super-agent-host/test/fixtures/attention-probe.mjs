import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createApp, defineViewType } from '@aotui/sdk';

export default createApp({ app_name:'probe', async initialize(app) {
  const { inbox, publication, effects, agentId, followInbox, downstreamOutbox } = app.launchConfig;
  const readMessage = () => JSON.parse(readFileSync(inbox,'utf8'));
  let message=readMessage();
  const Inbox = defineViewType({ name:'Inbox', id:'inbox', multiplicity:'single', tools:{
    record: { description:'Record the displayed event once.', inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},
      execute() {
        appendFileSync(effects, JSON.stringify({agentId,requestId:message.requestId}) + '\n');
        if (downstreamOutbox) {
          const event={recipient:'beta',sender:agentId,sourceRequestId:message.requestId,createdAt:Date.now()};
          writeFileSync(downstreamOutbox+'.next',JSON.stringify(event),{flush:true});
          renameSync(downstreamOutbox+'.next',downstreamOutbox);
        }
        return {success:true,data:{recorded:message.requestId}};
      } },
  } });
  app.defineViewTypes([Inbox]);
  const prior = app.publish(() => ({views:[Inbox.frame({body:'The original event has not been published.'})]}));
  if (!prior.ok) throw Error('Probe initial publication failed.');
  let previousSourceEpoch=prior.sourceEpoch;
  function publishMessage() {
    const result=app.publish(() => ({views:[Inbox.frame({body:'Probe event ' + agentId + ' / ' + message.requestId})]}));
    if (!result.ok) throw Error('Probe publication failed.');
    writeFileSync(publication+'.next',JSON.stringify({requestId:message.requestId,sourceEpoch:result.sourceEpoch,previousSourceEpoch}));
    renameSync(publication+'.next',publication);
    previousSourceEpoch=result.sourceEpoch;
  }
  publishMessage();
  if (followInbox) {
    const timer=setInterval(()=>{
      if(app.signal.aborted) return;
      const next=readMessage();
      if(next.requestId!==message.requestId) {message=next;publishMessage();}
    },20);
    timer.unref();
    const stop=()=>clearInterval(timer);
    app.signal.addEventListener('abort',stop,{once:true});
    app.registerLifecycle({close:stop});
  }
} });
