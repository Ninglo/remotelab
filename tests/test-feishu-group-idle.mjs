import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';
const root = await mkdtemp(join(tmpdir(),'group-idle-'));
setIsolatedTestHome(root);
const { createGroupIdle, capacity, groupHandoff } = await import('../chat/feishu-group-idle.mjs');
const { projectFeishuContext } = await import('../chat/feishu-context-dedup.mjs');
const policy = join(root,'feishu-group-context.json');
const { buildFeishuConversationKind } = await import('../connectors/feishu/index.mjs');
const source = { connector:'feishu', chatId:'same-group', chatType:'group', sourceRouteId:'fixture', conversationKind:'main' };
const target = { ...source };
source.conversationKind = buildFeishuConversationKind(source);
assert.equal(source.conversationKind,'group');
const inboundTopic = { ...source, threadId:'topic', topicId:'topic' };
inboundTopic.conversationKind = buildFeishuConversationKind(inboundTopic);
assert.equal(inboundTopic.conversationKind,'topic');
const run = { id:'run_'+'2'.repeat(24), state:'completed', contextWindowTokens:475000, contextInputTokens:261984,
  sessionId:'s', tool:'codex', model:'gpt-6.1-sol', codexThreadId:'original', codexAccount:{scope:'shared'} };
const session = { id:'s', tool:'codex', model:run.model, codexThreadId:'original', groupCodexHead:run.id,
  workSummary:{goal:'open work',knownConclusions:['DECISION']} };
const manifest = { id:run.id, sessionId:'s', inputMode:'native', sourceDelivery: {connector:'feishu', sourceRouteId:'fixture', target} };
const snapshot = { latestSeq:90000 };
const history = async (id, opts) => {
  assert.equal(opts.toSeq-opts.fromSeq,63);
  return [{type:'message',role:'user',sourceContext:source,content:'current correction'},
    {type:'message',role:'user',sourceContext:{...source,chatId:'other'},content:'other user secret'},
    {type:'tool_result',output:'BIG_PRIVATE_LOG'},
    {type:'message',runId:run.id,role:'assistant',content:'<private>secret</private>done'}, {type:'usage',runId:run.id}];
};
const model = 'gpt-6.3-astra';
const launch = () => {
  let timerReady = Promise.withResolvers(), calls = 0, active = false;
  const mock = { configDir:root, runDir:id=>join(root,id), getRun:async()=>run, getManifest:async()=>manifest,
    getSession:async()=>session, busy:()=>active, history, now:()=>1000,
    timer:(fn,ms)=>{timerReady.resolve({fn,ms});return {unref(){}};},
    compact:async ({signal})=>{calls++;signal.throwIfAborted();return {threadId:'compact',contextTokens:34000};} };
  return { mock, get calls(){return calls;}, busy(){active=true;}, next:()=>timerReady.promise };
};
const path = join(root,run.id,'idle-copy.json');
const status = async () => JSON.parse(await readFile(path,'utf8')).state;
try {
  const disabled = createGroupIdle(launch().mock);
  await disabled.start();
  assert(!disabled.enabled(source));
  await writeFile(policy, JSON.stringify({version:1,enabled:true,sourceRouteId:'fixture'}));
  const test = launch(), c = createGroupIdle(test.mock);
  await c.start();
  assert(c.enabled(source) && c.enabled(target) && c.enabled(inboundTopic));
  assert(!c.enabled({...source, threadId:'unexpected'}));
  assert(!c.enabled({...source, conversationKind:'document_comment'}));
  for (const override of [{sourceRouteId:'outside'}, {chatType:'p2p'}, {connector:'web'}]) {
    assert(!c.enabled({...source,...override}));
  }
  const entries = Array.from({length:99},(_,i)=>({messageId:String(i), text:'hi', sender:'person'}));
  const context = async extra => (await projectFeishuContext('s',{...source,conversationContext:{messages:entries},...extra},
    {lightMainline:true})).sourceContext.conversationContext;
  const bounded = await context({});
  assert.equal(bounded.messages.length,30); assert.equal(bounded.messages[0].messageId,'69');
  assert(bounded.truncated); assert.equal(entries.length,99);
  assert.equal((await context({conversationKind:'thread',threadId:'topic'})).messages.length,99);
  assert.equal((await context(inboundTopic)).messages.length,99);
  assert.equal((await context(target)).messages.length,30);
  const big=await context({conversationContext:{messages:[{messageId:'big',text:'大'.repeat(20000)}]}});
  assert(big.truncated && big.messages[0].text.length<=8000);
  assert.deepEqual(capacity(run,'main',model),{target:258400,due:true,pressure:true});
  assert(!capacity(run,'thread',run.model).due);
  assert(capacity(run,'thread',model).due);
  assert(!capacity({...run,contextInputTokens:180879},'main',model).due);
  assert(capacity({...run,contextInputTokens:180880},'main',model).due);
  const cold=await c.select({...session,groupCodexHead:null},source,model,snapshot);
  assert.match(cold.handoff,/current correction/);
  assert.match(cold.handoff,/DECISION/);
  assert.doesNotMatch(cold.handoff,/BIG_PRIVATE_LOG|secret/);
  assert.equal(groupHandoff(session,[{type:'tool_result',output:'x'}]),'');
  assert.equal(await c.select(session,source,run.model,snapshot),null);
  assert.equal(await c.select(session,{...source,chatId:'another'},model,snapshot),null);
  c.afterRun(session,run,manifest);
  assert.equal((await test.next()).ms,600000);
  c.stop();
  const reboot=launch(), recovered=createGroupIdle(reboot.mock);
  await recovered.start();
  const {fn}=await reboot.next();
  await fn();
  assert.equal(reboot.calls,1);
  assert.equal(await status(),'ready');
  assert.equal((await recovered.select(session,source,model,snapshot)).threadId,'compact');
  assert.equal((await recovered.select(session,source,model,snapshot,new Date(999).toISOString())).threadId,undefined);
  assert.equal(session.codexThreadId,'original');
  assert.equal(await recovered.select({...session,codexThreadId:'elsewhere'},source,model,snapshot),null);
  const duplicate = launch(), replay = createGroupIdle(duplicate.mock);
  await replay.start(); replay.afterRun(session,run,manifest); await (await duplicate.next()).fn();
  assert.equal(duplicate.calls,0);
  for (const scenario of ['abort','stale','failed','busy','personal','topic']) {
    await rm(path,{force:true});
    const t=launch(), started=Promise.withResolvers(), finish=Promise.withResolvers();
    const ctl=createGroupIdle({...t.mock,compact:async ({signal})=>{
      started.resolve(signal);
      if (scenario==='failed') throw new Error('simulated');
      if (scenario==='abort' || scenario==='stale') await finish.promise;
      return {threadId:'copy'};
    }});
    await ctl.start();
    if (scenario==='topic') {
      target.conversationKind='thread';target.threadId='topic';session.model=model;
      assert.equal(await ctl.select(session,inboundTopic,model,snapshot),null,'never reset an independent topic');
    }
    if (scenario==='topic') await ctl.modelChanged(session);
    else ctl.afterRun(session,run,manifest);
    const job=await t.next();
    if (scenario==='busy') t.busy();
    if (scenario==='personal') run.codexAccount.scope='personal';
    const result=job.fn();
    if (scenario==='abort' || scenario==='stale') {
      const signal=await started.promise;
      if (scenario==='abort') {
        ctl.cancel('s');assert(signal.aborted);
        assert.match((await ctl.select(session,source,model,snapshot)).handoff,/DECISION/);
      } else session.groupCodexHead='newer';
      finish.resolve();
    }
    await result;
    if (scenario==='busy' || scenario==='personal') await assert.rejects(status(),{code:'ENOENT'});
    else assert.equal(await status(),scenario==='abort'?'preempted':scenario==='topic'?'ready':'failed');
    if (scenario==='topic') {
      assert.equal((await ctl.select(session,inboundTopic,model,snapshot)).threadId,'copy');
      assert.equal(await ctl.select(session,{...inboundTopic,threadId:'other',topicId:'other'},model,snapshot),null);
      assert.equal(await ctl.select(session,source,model,snapshot),null);
    }
    run.codexAccount.scope='shared';session.groupCodexHead=run.id;ctl.stop();
  }
  console.log('Group idle: scope, 30/8k projection, switch, restart, claims, preemption, stale copies, failure and topics passed');
} finally { await rm(root,{recursive:true,force:true}); }
