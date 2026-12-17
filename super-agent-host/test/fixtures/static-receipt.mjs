import { appendFileSync } from 'node:fs';
import { createApp, defineViewType } from '@aotui/sdk';

// A small Worker-only source. The deterministic 6 KiB result is generated inside the
// original tool so its appearance in F or the next model request proves actual delivery.
export default createApp({app_name:'receipt', initialize(app) {
  const Report = defineViewType({name:'Report',id:'report',multiplicity:'single',tools:{
    read:{description:'Read the synthetic ledger once.',inputSchema:{type:'object',properties:{},additionalProperties:false},
      execute() {
        appendFileSync(app.launchConfig.executionLog,'fixture-record-017\n');
        const payload = 'Ledger row 017. '.repeat(384);
        return {success:true,data:{recordId:'fixture-record-017',payload}};
      }},
  }});
  app.defineViewTypes([Report]);
  const result = app.publish(() => [Report.frame({body:'The synthetic ledger is ready.'})]);
  if (!result.ok) throw Error(result.issue.code);
}});
