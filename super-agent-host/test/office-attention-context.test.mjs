import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startHostProcess } from '../src/launcher/index.mjs';
import { provisionHostSpace } from '../src/storage/index.mjs';

const absoluteEntry = fileURLToPath(import.meta.url);
const sourceHost = fileURLToPath(new URL('../', import.meta.url));

async function productModules(host) {
  const load = file => import(pathToFileURL(join(host,file)).href);
  const packageEntry = async (name, entry) => {
    const directory = join(host,'node_modules','@aotui',name);
    const {exports} = JSON.parse(await readFile(join(directory,'package.json')));
    return join(directory,exports[entry].import);
  };
  const officeEntry = await packageEntry('office-app','.');
  return {
    officeEntry,
    runtime: await import(pathToFileURL(await packageEntry('runtime','.'))),
    ...(await import(pathToFileURL(await packageEntry('office-app','./service')))),
    ...(await import(pathToFileURL(await packageEntry('agent-driver-adapter','.')))),
    ...(await load('src/agent/scheduler.mjs')),
    ...(await load('src/agent/managed-driver.mjs')),
    ...(await load('src/human-api/companies.mjs')),
    ...(await load('src/model/profiles.mjs')),
    ...(await load('src/storage/index.mjs')),
  };
}

async function waitFor(read, accepts, label) {
  const deadline = Date.now() + 12500;
  let value;
  do {
    value = read();
    if (accepts(value)) return value;
    await delay(30);
  } while (Date.now() < deadline);
  assert.fail(label + ' · ' + JSON.stringify(value));
}

async function writer(office, store, employee, receiver, {runtime,officeEntry}) {
  const installation = store.getInstallation(employee.agentId, 'office');
  const launch = await office.prepareWorker({
    tenantId: employee.tenantId, employeeId: employee.employeeId, agentId: employee.agentId,
    installationId: installation.installationId, incarnationId: installation.incarnationId, grantId: installation.grantId,
  });
  const kernel = runtime.createRuntime();
  const desktop = await kernel.createDesktop();
  desktop.registerApp({ installationId:'office', name:'office', modulePath:officeEntry, config:launch.config });
  const opening = desktop.openApp('office');
  const { instanceId } = desktop.listApps().find(app => app.status === 'starting');
  await office.bindWorkerInstance(launch.bindingId, instanceId);
  const app = await opening;
  const worker = launch.config.office;
  async function call(method, ...args) {
    const response = await fetch(worker.endpoint, { method:'POST', headers:{
      'authorization':'Bearer ' + worker.credential, 'content-type':'application/json',
    }, body:JSON.stringify({ method, args }) });
    const reply = await response.json();
    assert.equal(reply.ok,true,reply.code + ' · ' + reply.message);
    return reply.result;
  }
  const { registrationId } = await call('register');
  const { conversationId } = await call('execute', registrationId, { kind:'open_dm', employeeId:receiver.employeeId });
  let observed = 0;
  return {
    name: employee.name,
    async send(content, key, requestAttention = true) {
      const receipt = await call('execute', registrationId, { kind:'send_message', conversationId, observed,
        input:{operationKey:key,content,requestAttention} });
      observed = receipt.seq;
      return receipt;
    },
    async close() {
      assert.equal((await app.beginClose().completion).resourcesReleased,true);
      await office.onAppInstanceReleased({reason:'close_released',hostEpoch:store.hostEpoch,agentId:employee.agentId,
        installationId:'office',incarnationId:installation.incarnationId,runtimeInstanceId:instanceId,releasedAtMs:Date.now()});
      assert.equal((await kernel.beginClose().completion).resourcesReleased,true);
    },
  };
}

function conversationContents(packet) {
  const text = packet.body.messages.find(message => String(message.content).startsWith('<aotui_projection>'))?.content;
  assert.equal(typeof text,'string');
  assert.equal(packet.body.messages.at(-1).content.startsWith('<attention_events>'),true);
  assert.equal(text.includes('<aotui_attention>'),false);
  return [...text.matchAll(/<view\b([^>]*)>([\s\S]*?)<\/view>/g)]
    .filter(([,attrs])=>attrs.includes('view_type="Conversation"')).map(([, ,content])=>content);
}

function delivered(packet, originals) {
  const contents = conversationContents(packet);
  return originals.filter(body => contents.some(content =>
    [...content.matchAll(/^### [^\n]*\(messages\[\d+\]:EntityRef\)[^\n]*\n\n([^\n]+)/gm)].some(match=>match[1]===body)));
}

function assertMessageNotices(packet, originals, senders) {
  const tail = packet.body.messages.at(-1).content;
  assert.ok(tail.startsWith('<attention_events>'));
  assert.equal([...tail.matchAll(/<event\b/g)].length, originals.length);
  for (const original of originals) assert.ok(!tail.includes(original.slice(0, 180)), 'Attention included a message excerpt');
  for (const { name } of senders) assert.ok(tail.includes(`From ${name}.`));
  assert.ok(tail.includes('Read the direct conversation with that sender in Office.'));
}

async function run(root, host) {
  const product = await productModules(host);
  const {runtime,openOfficeService,SemanticAOTUIDrivenSource,createManagedDriver,createScheduler,createCompanies,
    modelKeyFiles,openHostFromParent} = product;
  const packets = [], attempts = [], senders = [], receiverTools = [];
  let paused = true, allowRemainder = false, capacityBatch = false, contextWindow = 180000;
  let office, scheduler, receiver;
  const store = await openHostFromParent(root, {requireCurrentSchema:true});
  const provider = createServer(async (request,response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    packets.push({body,raw});
    const chunk = (delta, finish_reason) => 'data: ' + JSON.stringify({id:'actual-chat-' + packets.length,
      object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]}) + '\n\n';
    response.writeHead(200,{'content-type':'text/event-stream'});
    response.end(chunk({ role:'assistant',content:'Read the current authorized messages.' },null) +
      chunk({},'stop') + 'data: [DONE]\n\n');
  });
  try {
    provider.listen(0,'127.0.0.1');
    await once(provider,'listening');
    office = await openOfficeService({dbPath:join(root,'office.sqlite'), spaceId:store.spaceId,
      hostEpoch:store.hostEpoch, launchId:store.launchId});
    const vault = modelKeyFiles(root), events = {invalidate() {}};
    const companies = createCompanies({store,office,vault,events});
    const {profile} = companies.modelProfile({}, {}, {operationKey:'fixture-provider',providerId:'compatible',modelId:'fixture',
      baseURL:'http://127.0.0.1:' + provider.address().port + '/v1',apiKey:'fixture-loopback-only'});
    const { tenantId } = await companies.createCompany({}, {}, {operationKey:'attention-company',name:'Notice fixture',overview:'',
      modelProfileId:profile.profileId,employeeNames:{companyHead:'Receiver',orgDesignHead:'Sender A',generalExecutor:'Sender B'}});
    const org = await office.readOrganization(tenantId);
    receiver = {...org.employees.find(row => row.name === 'Receiver'),tenantId};
    const baseSender = org.employees.find(row => row.name === 'Sender B');
    for (const name of ['Sender C','Sender D','Sender E','Sender F'])
      await companies.addExecutor({tenantId}, {}, {operationKey:name,name,positionId:baseSender.positionId,modelProfileId:profile.profileId});
    for (const employee of (await office.readOrganization(tenantId)).employees.filter(row => row.employeeId !== receiver.employeeId))
      senders.push(await writer(office,store,{...employee,tenantId},receiver,product));
    scheduler = createScheduler({office,vault,events,root,idleTimeoutMs:60000,store:{
      ...store,
      listEligibleAttention(agentId,limit) {
        if (agentId === receiver.agentId && (paused || capacityBatch && packets.length === 3 && !allowRemainder)) return [];
        return store.listEligibleAttention(agentId,limit);
      },
      armModelAttempt(input) {
        const result = store.armModelAttempt(input);
        if (input.agentId === receiver.agentId) attempts.push(input);
        return result;
      },
      armOperation(input) {
        const result = store.armOperation(input);
        const operation = store.getOperation(input.operationId);
        if (operation?.agentId === receiver.agentId) receiverTools.push(operation.publicToolName);
        return result;
      },
    },platformFactory:async () => ({ ...runtime, SemanticAOTUIDrivenSource,
      createManagedDriver:options => createManagedDriver({...options,llm:{...options.llm,
        inputBudget:() => ({contextWindow,maxOutputTokens:256})}}),
    })});
    const pending = () => store.listPendingAttention(receiver.agentId,20);
    const settled = index => store.getModelRequest(attempts[index]?.requestId ?? 'absent')?.status === 'accepted';
    async function batch(label, size = 0, order = senders) {
      paused = true;
      const content = order.map((_,index) => label + ' 原信 ' + (index+1) + ' ' + (size ? 'X'.repeat(size) : 'exact content'));
      for (const [index,sender] of order.entries()) await sender.send(content[index], label + '-' + index);
      scheduler.wake();
      await waitFor(pending,rows => rows.length === 6, label + ' six durable notices before admission');
      paused = false;
      scheduler.wake();
      return content;
    }
    await scheduler.start();
    assert.equal(scheduler.activity(receiver).hostStatus.primary,'Dormant');
    const cold = await batch('cold');
    await waitFor(() => settled(0),Boolean,'accepted cold request');
    assert.deepEqual(delivered(packets[0],cold),cold);
    assertMessageNotices(packets[0],cold,senders);
    assert.ok(conversationContents(packets[0]).every(body=>body.includes('1/1 messages shown · 1 unread')));
    assert.equal(attempts[0].attentionIds.length,6);
    const projection = packets[0].body.messages.find(message => message.content.startsWith('<aotui_projection>')).content;
    const conversationIds = [...projection.matchAll(/<view\b[^>]*view_id="([^"]+)"[^>]*view_type="Conversation"/g)].map(match => match[1]);
    assert.equal(conversationIds.length,6);
    for (const id of conversationIds) assert.ok(packets[0].body.messages.at(-1).content.includes(`view_id=${id} if visible.`));
    const home = projection.match(/<view\b[^>]*view_type="Home"[^>]*>([\s\S]*?)<\/view>/)?.[1];
    assert.equal(home?.match(/\(conversations\[\d+\]:/g)?.length,5);
    const resource = store.listResources(receiver.agentId).find(row => row.status !== 'released');
    assert.ok(resource);
    const warm = await batch('warm',0,[...senders].reverse());
    await waitFor(() => settled(1),Boolean,'accepted hot request');
    assert.deepEqual(delivered(packets[1],warm),warm);
    assertMessageNotices(packets[1],warm,senders);
    assert.ok(conversationContents(packets[1]).every(body=>body.includes('2/2 messages shown · 2 unread')));
    assert.equal(attempts[1].attentionIds.length,6);
    assert.equal(store.listResources(receiver.agentId).find(row => row.status !== 'released').resourceRunId,resource.resourceRunId);

    capacityBatch = true;
    const bodySize = 6000;
    // The constrained projection drops Home tools before it drops conversation bodies.
    // Measure that envelope so larger delegation schemas cannot buy room for a fifth message.
    const warmRequest = packets[1].body;
    const tools = warmRequest.tools.filter(tool => !tool.function.name.startsWith('office-Home-'));
    const envelope = Buffer.byteLength(JSON.stringify({ ...warmRequest, tools }));
    contextWindow = Math.ceil((envelope + bodySize * 4.5) * 1.05) + 256;
    const limited = await batch('capacity',bodySize);
    await waitFor(() => ({requests:packets.length,state:scheduler.activity(receiver)}),row => row.requests === 3,
      'sent a capacity-limited request');
    await waitFor(() => settled(2),Boolean,'accepted a capacity-limited request');
    assert.deepEqual(delivered(packets[2],limited).map(text => text.slice(0,24)),limited.slice(0,4).map(text => text.slice(0,24)),
      'Measured ' + Buffer.byteLength(packets[2].raw) + ' B with context limit ' + contextWindow);
    assertMessageNotices(packets[2],limited,senders);
    assert.equal(attempts[2].attentionIds.length,4);
    const remainder = pending();
    assert.equal(remainder.length,2);
    assert.ok(remainder.every(row => row.attempts === 0 && row.handoffRequestId === null));
    contextWindow = 180000;
    allowRemainder = true;
    scheduler.wake();
    await waitFor(() => settled(3),Boolean,'accepted the original remainder');
    assert.ok(limited.slice(4).every(body => delivered(packets[3],limited).includes(body)));
    assert.deepEqual(new Set(attempts[3].attentionIds),new Set(remainder.map(row => row.attentionId)));
    assert.equal(pending().length,0);

    paused = true;
    const spaced = ['An older original outside the recent window.','A separate original in the same conversation.'];
    for (const [index,original] of spaced.entries()) {
      await senders[0].send(original,'spaced-'+index);
      for (let j=0;j<8;j++) await senders[0].send('Later message '+index+' / '+j,'spaced-filler-'+index+'-'+j,false);
    }
    scheduler.wake();
    await waitFor(pending,rows=>rows.length===2,'both exact notices from the same conversation');
    paused = false;
    scheduler.wake();
    await waitFor(()=>settled(4),Boolean,'accepted both notices in one conversation page');
    assert.equal(conversationContents(packets[4]).filter(page=>spaced.every(body=>page.includes(body))).length,1);
    assert.deepEqual(delivered(packets[4],spaced),spaced);
    assert.equal(attempts[4].attentionIds.length,2);
    assert.ok(!receiverTools.includes('office-Home-open_detail'));
    for (const [index,attempt] of attempts.entries()) {
      assert.equal(attempt.inputDigest,createHash('sha256').update(packets[index].raw).digest('hex'));
      assert.equal(store.getModelRequest(attempt.requestId).finishReason,'stop');
    }
  } finally {
    await scheduler?.close();
    await Promise.all(senders.map(sender => sender.close()));
    await office?.close();
    store.close();
    await new Promise(resolve => provider.close(resolve));
  }
}

if (process.argv[2] === '--office-attention-context-child') {
  try {await run(process.argv[3],process.argv[4]);}
  finally {process.disconnect();}
} else test('Office presents six cold and hot messages with body-free notices and retries only uncovered originals', {timeout:95000}, async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(),'aotui-office-attention-')));
  const root = join(base,'space');
  await provisionHostSpace(root);
  const signed = process.env.AOTUI_DESKTOP_TEST_APP && await realpath(process.env.AOTUI_DESKTOP_TEST_APP);
  const backend = signed ? join(signed,'Contents','Resources','backend') : undefined;
  const host = backend ? join(backend,'super-agent-host') : sourceHost;
  const owner = startHostProcess({root,entry:absoluteEntry,args:['--office-attention-context-child',root,host],
    ...(backend && {execPath:join(backend,'node','bin','node')}),
    stdio:['ignore','ignore','inherit','ipc']});
  const timer = setTimeout(() => owner.child.kill('SIGKILL'),87000);
  try {assert.equal((await owner.exited).code,0);}
  finally {clearTimeout(timer); await rm(base,{recursive:true,force:true});}
});
