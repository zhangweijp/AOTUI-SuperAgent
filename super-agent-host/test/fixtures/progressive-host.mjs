// The production route and credential checks run normally. No request can
// leave the fixture. Forward only the JSON body to our loopback SSE server.
const port=Number(process.argv.splice(2,1)[0]);
if (!Number.isInteger(port) || port<1 || port>65535) throw Error('Missing local port');
const local=globalThis.fetch;
globalThis.fetch=(url,init)=>{
  if(String(url)!=='https://api.deepseek.com/anthropic/v1/messages') throw Error('Unexpected endpoint');
  return local('http://127.0.0.1:'+port,{method:'POST',body:init.body,signal:init.signal,redirect:'error'});
};
await import('../../src/daemon.mjs');
