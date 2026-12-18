import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCodexArgs } from '../chat/adapters/codex.mjs';
import { PRODUCT_DEFAULT_CODEX_EFFORT } from '../lib/legacy-micro-agent.mjs';
import { executionRole, checkDelegationRole, plannedCodexRuntime, roleInstructions } from '../chat/planned-execution.mjs';
import { completeCodexExecution } from '../chat/codex-execution-return.mjs';
import { buildDelegationHandoff } from '../chat/session-context-compaction.mjs';
import { canForwardNativeRequest } from '../chat/native-request-dispatch.mjs';

const claude = {id:'claude-topic-pilot',runtimeFamily:'claude-stream-json'};
const agy = {id:'antigravity',runtimeFamily:'antigravity-stream-json'};
const codex = {id:'codex',runtimeFamily:'codex-json'};
const fast = {sourceContext:{connector:'feishu',claudeDirect:true},feishuConnectorAuthenticated:true};
test('fast is bound to this authenticated Claude request, never an in-flight planner',()=>{
  for (const enabled of [true,false]) assert.equal(executionRole(claude,{},fast,enabled),'direct');
  assert.throws(()=>executionRole(agy,{},fast,true),/Claude/);
  assert.equal(executionRole(claude,{}, {...fast,feishuConnectorAuthenticated:false},true),'planner');
  assert.equal(canForwardNativeRequest({key:'a',options:fast},{key:'b',options:{}}),false);
  for (const executionRole of ['direct','executor','review']) {
    assert.throws(()=>checkDelegationRole({executionRole}),/不能派发/);
  }
  checkDelegationRole({executionRole:'planner'});
});
test('only Claude plans Codex execution, local Antigravity runs without role injection', async () => {
  const mod = await import('../chat/planned-execution.mjs');
  assert.equal('antigravityRoleInstructions' in mod, false);
  assert.equal(executionRole(claude,{}, {},true),'planner');
  assert.equal(executionRole(agy,{}, {},true),'');
  for (const tool of [claude,agy]) {
    assert.equal(executionRole(tool,{}, {},false),'');
    assert.equal(executionRole(tool,{delegatedFromSessionId:'x'}, {},true),'');
    assert.equal(executionRole(tool,{},{internalOperation:'context_compaction'},true),'');
    assert.equal(executionRole(tool,{},{workPlanChild:{id:'x'}},true),'');
    assert.equal(executionRole(tool,{},{codexReview:{}},true),'review');
  }
  assert.equal(executionRole({...agy,id:'agy-us',promptMode:'bare-user'},{},{},true),'');
  assert.equal(executionRole(codex,{},{},true),'');
  assert.equal(executionRole(codex,{},{codexExecution:{parentRunId:'x'}},false),'executor');
  assert.match(roleInstructions.direct,/Claude direct mode/);
  assert.match(roleInstructions.executor,/parent owns all strategy/);
  assert.match(roleInstructions.planner,/--internal --wait/);
  assert.match(roleInstructions.planner,/Do not hand physical/);
  assert.doesNotMatch(JSON.stringify(roleInstructions),/Antigravity direct mode/);
});
test('Antigravity does not use planned Codex executor routing, and pre-upgrade planners cannot dispatch', () => {
  const normalRun = { sessionId: 'here', tool: agy.id, executionRole: executionRole(agy, {}, {}, true) };
  assert.equal(plannedCodexRuntime(normalRun, 'here', { tool: 'codex', internal: true }), null);
  checkDelegationRole(normalRun);
  const stalePlanner = { sessionId: 'here', tool: agy.id, executionRole: 'planner' };
  assert.equal(plannedCodexRuntime(stalePlanner, 'here', { tool: 'codex', internal: true }), null);
  assert.throws(() => checkDelegationRole(stalePlanner), /不能派发/);
});
test('only internal Codex work from a matching Claude planner uses High, even when the parent uses another tier', () => {
  const payload = { tool: 'codex', internal: true, effort: 'medium' };
  for (const tool of [claude, { ...claude, id: 'claude' }]) {
    const run = { sessionId: 'here', tool: tool.id, effort: 'xhigh', executionRole: executionRole(tool, {}, {}, true) };
    const child = plannedCodexRuntime(run, 'here', payload);
    assert.deepEqual(child, { tool: 'codex', model: 'gpt-6.3-astra', effort: 'high', thinking: false });
    const args = buildCodexArgs('task', { model: child.model, reasoningEffort: child.effort,
      developerInstructions: roleInstructions.executor, codexConfigOverrides: [] });
    assert.equal(args[args.indexOf('-m') + 1], child.model);
    assert.deepEqual(args.filter(arg => arg.startsWith('model_reasoning_effort=')), ['model_reasoning_effort=high']);
    assert.ok(args.some(arg => arg.startsWith('developer_instructions=') && arg.includes('Do not try a different strategy')));
    assert.equal(run.effort, 'xhigh');
    assert.equal(plannedCodexRuntime(run, 'other', payload), null);
    assert.equal(plannedCodexRuntime(run, 'here', { ...payload, internal: false }), null);
    assert.equal(plannedCodexRuntime(run, 'here', { ...payload, tool: 'claude' }), null);
    for (const role of ['', 'direct', 'review', 'executor']) {
      assert.equal(plannedCodexRuntime({ ...run, executionRole: role }, 'here', payload), null);
    }
  }
  assert.equal(plannedCodexRuntime(null, 'here', payload), null);
  assert.equal(PRODUCT_DEFAULT_CODEX_EFFORT, 'xhigh');
});
test('planner supplies a decision and executor checks it without exploring other approaches', () => {
  assert.match(roleInstructions.planner, /Resolve strategy questions before dispatch/);
  assert.match(roleInstructions.executor, /Do not repeat the parent's investigation/);
  assert.match(roleInstructions.executor, /Run the required tests/);
  assert.match(roleInstructions.executor, /Stop when the acceptance criteria are met/);
});
test('an accepted plan cannot lose constraints from the middle',()=>{
  const task = 'x'.repeat(3000)+'STOP CONDITION'+'y'.repeat(3100);
  const context = 'a'.repeat(3900)+'LIMIT'+'b'.repeat(3100);
  const full = buildDelegationHandoff({task,context,completePlan:true});
  assert(full.includes(task) && full.includes(context));
  assert(!buildDelegationHandoff({task,context}).includes(task));
});

function scenario() {
  const actor = {viewPersonId:'owner',initiatedByIdentityId:'origin'};
  const p = {sessionId:'source',requestId:'original',runId:'p',result:{state:'completed'},
    options:{...actor,usageActorKind:'human',feishuConnectorAuthenticated:true},
    deliveryPlan:{connector:'feishu',target:{chatId:'original-chat'}},codexExecutions:[{runId:'c',sessionId:'internal'}]};
  const c = {sessionId:'internal',runId:'c',result:{state:'completed',payload:{text:'ok <private>'}},
    options:{...actor,codexExecution:{parentRunId:'p',parentSessionId:'source'}}};
  const records={p,c};
  const runs={p:{sessionId:'source',tool:'claude',executionRole:'planner',state:'completed',completedAt:'2026-01-01T00:01:00Z'},
    c:{sessionId:'internal',tool:'codex',executionRole:'executor',completedAt:'2026-01-01T00:02:00Z'}};
  const calls=[];
  const deps={store:{byRunId:async id=>records[id],byRequest:async(s,id)=>calls.find(x=>x[0]===s && x[3].requestId===id)},
    runFor:async id=>runs[id],active:()=>[],sessionFor:async()=>({tool:'claude'}),
    lastTurn:async()=>[{type:'message',role:'user',requestId:'original'}],
    submit:async(...args)=>{calls.push(args)}};
  return {p,c,deps,records,runs,calls};
}
test('late or failed execution wakes the original planner exactly once, with review-only scope',async()=>{
  for (const state of ['completed','failed']) {
    const {p,c,calls,deps}=scenario();
    c.result.state=state;
    await Promise.all([p,c,c].map(x=>completeCodexExecution(x,deps)));
    assert.equal(calls.length,1);
    const [source,text,,opts]=calls[0];
    assert.equal(source,'source');
    assert(!text.includes('<private>'));
    assert(text.includes(state));
    assert.deepEqual(opts.sourceDelivery,p.deliveryPlan);
    assert.equal(opts.viewPersonId,'owner');
    assert.equal(opts.recordUserMessage,false);
    assert.equal(opts.codexReview.parentRunId,'p');
    assert.equal(canForwardNativeRequest({key:'a',options:opts},{key:'b',options:{}}),false);
  }
});
test('Antigravity still receives results accepted before the switch to direct execution', async () => {
  const { c, calls, deps, runs } = scenario();
  runs.p.tool = agy.id;
  deps.sessionFor = async () => ({ tool: agy.id });
  await completeCodexExecution(c, deps);
  assert.equal(calls.length, 1);
  assert.equal(executionRole(agy, {}, calls[0][3], true), 'review');
});
test('no duplicate response after synchronous completion, cancellation, changed request, actor or route',async()=>{
  for (const change of [
    x=>x.runs.c.completedAt='2026-01-01T00:00:15Z', x=>x.c.result.state='cancelled',
    x=>x.p.cancelRequestedAt='now', x=>x.p.result=null, x=>x.c.options.viewPersonId='other',
    x=>x.p.deliveryPlan.connector='email',x=>x.p.options.feishuConnectorAuthenticated=false,
    x=>x.p.codexExecutions[0].sessionId='unrelated',x=>x.deps.lastTurn=async()=>[],
    x=>x.deps.active=()=>[{runId:'other'}], x=>x.deps.sessionFor=async()=>({archived:true}),
  ]) {
    const x=scenario();change(x);await completeCodexExecution(x.c,x.deps);
    assert.equal(x.calls.length,0,String(change));
  }
});
test('web returns have no connector destination, suppressed Feishu replies stay suppressed',async()=>{
  const a=scenario();
  a.p.options.suppressSourceDelivery=true;
  await completeCodexExecution(a.c,a.deps);
  assert.equal(a.calls.length,0);
  delete a.p.deliveryPlan;
  delete a.p.options.feishuConnectorAuthenticated;
  await completeCodexExecution(a.c,a.deps);
  assert.equal(a.calls.length,1);
  assert.equal(a.calls[0][3].sourceDelivery,undefined);
  assert.equal(a.calls[0][3].suppressSourceDelivery,true);
});
test('wait for every associated child, including across replay',async()=>{
  const x=scenario();
  x.p.codexExecutions.push({runId:'b',sessionId:'second'});
  x.records.b={...x.c,runId:'b',sessionId:'second',result:null};
  x.runs.b={...x.runs.c,sessionId:'second'};
  await completeCodexExecution(x.c,x.deps);
  assert.equal(x.calls.length,0);
  x.records.b.result={state:'completed',payload:{text:'second result'}};
  await completeCodexExecution(x.records.b,x.deps);
  assert.match(x.calls[0][1], /second result/);
});
