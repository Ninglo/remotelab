#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createCodexDriver } from '../chat/native/codex.mjs';
import { createCodexAdapter } from '../chat/adapters/codex.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
function harness(options = {}, onQuestion) {
  const sent = [], events = [], settled = [], errors = [];
  const driver = createCodexDriver({ send: value => sent.push(value), onEvent: value => events.push(value), onSettled: value => settled.push(value), onError: error => errors.push(error), onQuestion, options, cwd: '/tmp' });
  const reply = (method, result, error) => {
    const request = sent.findLast(value => value.method === method);
    assert.ok(request, `expected ${method}`);
    driver.handle({ id: request.id, ...(error ? { error } : { result }) });
  };
  const notify = (method, params) => driver.handle({ method, params: { threadId: 'thread-1', ...params } });
  async function start() {
    const promise = driver.start('initial');
    await tick();
    reply('initialize', {}); await tick();
    assert.ok(sent.some(value => value.method === 'initialized' && value.id === undefined));
    const threadRequest = sent.findLast(value => value.method === 'thread/start' || value.method === 'thread/resume');
    assert.equal(threadRequest.params.approvalPolicy, 'never');
    assert.equal(threadRequest.params.sandbox, 'danger-full-access');
    if (options.threadId || options.codexThreadId) {
      assert.equal(threadRequest.params.excludeTurns, true, 'resume omits unused client history, not model context');
    } else {
      assert.equal(Object.hasOwn(threadRequest.params, 'excludeTurns'), false, 'start keeps its own protocol shape');
    }
    reply(options.threadId || options.codexThreadId ? 'thread/resume' : 'thread/start', { thread: { id: 'thread-1' } }); await tick();
    reply('turn/start', { turn: { id: 'turn-1', status: 'inProgress' } });
    return promise;
  }
  return { driver, sent, events, settled, errors, reply, notify, start };
}

for (const [options, method, model] of [
  [{ model: 'openai-codex/gpt-6.2-sol' }, 'thread/start', 'gpt-6.2-sol'],
  [{ model: ' openai-codex/gpt-6.2-astra ', codexThreadId: 'thread-1' }, 'thread/resume', 'gpt-6.2-astra'],
  [{ model: 'gpt-6.2-sol' }, 'thread/start', 'gpt-6.2-sol'],
  [{}, 'thread/start', undefined],
]) {
  const h = harness(options); await h.start();
  const { params } = h.sent.find(request => request.method === method);
  assert.equal(params.model, model, `${method} must send the native Codex model ID`);
  if (model === undefined) assert.equal(Object.hasOwn(params, 'model'), false);
  h.driver.close();
}

{
  const h = harness(); await h.start();
  const error = { message: 'This request was blocked by our safety systems.',
    codexErrorInfo: 'misalignmentPolicyViolation', additionalDetails: 'provider diagnostic',
    misalignment: { errorType: 'other', detailedExplanation: 'Review the earlier action.',
      steer: { message: 'Provider continuation instruction requiring human confirmation.' } } };
  const requestCount = h.sent.length;
  h.notify('error', { turnId: 'turn-1', error, willRetry: false });
  assert.equal(h.settled.length, 0, 'notices do not settle the native turn');
  h.notify('turn/completed', { turn: { id: 'turn-1', status: 'failed', error } });
  const terminal = h.events.findLast(event => event.type === 'turn.failed');
  assert.deepEqual(terminal.error, error, 'native public error details survive transport');
  assert.deepEqual(h.settled[0].providerError, error);
  assert.match(h.settled[0].error, /misalignment_policy_violation/);
  const adapter = createCodexAdapter();
  for (const event of h.events.filter(event => ['error', 'turn.failed'].includes(event.type))) {
    const [normalized] = adapter.parseLine(JSON.stringify(event));
    assert.deepEqual(normalized.providerError, error, 'durable event retains the full diagnostic');
    assert.equal(normalized.providerThreadId, 'thread-1');
    assert.equal(normalized.providerTurnId, 'turn-1');
    assert.match(normalized.content, /Review the earlier action/);
    if (event.type === 'error') assert.equal(normalized.willRetry, false);
  }
  await tick();
  assert.equal(h.sent.length, requestCount, 'a block or provider steer must never auto-dispatch continuation');
  h.driver.close();
}

{
  const h = harness({ observeCodexUsage: true }); await h.start();
  h.notify('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 25, windowDurationMins: 300 } } });
  const usage = h.events.find(event => event.type === 'remotelab.codex_usage');
  h.notify('account/rateLimits/updated', { rateLimits: { planType: 'free' } });
  assert.equal(h.events.at(-1).usage.planType, 'free');
  assert.equal(usage.usage.buckets[0].primary.remainingPercent, 75);
  assert.ok(!JSON.stringify(usage).includes('threadId'), 'quota publishes only public fields');
  h.driver.close();
}
{
  const h = harness({ observeCodexUsage: true });
  const setInterval = globalThis.setInterval;
  globalThis.setInterval = () => { throw new Error('Native turns must not own quota polling timers'); };
  try { await h.start(); } finally { globalThis.setInterval = setInterval; }
  const one = h.driver.readUsage(), two = h.driver.readUsage();
  await tick();
  assert.equal(h.sent.filter(value => value.method === 'account/rateLimits/read').length, 1,
    'concurrent observers share one read-only RPC');
  const steer = h.driver.submit({ id: 'while-quota-pending', text: 'continue normally' });
  await tick(); h.reply('turn/steer', { turnId: 'turn-1' }); await steer;
  h.notify('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  assert.equal(h.settled.length, 1, 'pending quota read cannot postpone model settlement');
  h.reply('account/rateLimits/read', { rateLimits: { planType: 'promax', primary: { usedPercent: 91, windowDurationMins: 300 } },
    rateLimitResetCredits: { availableCount: 2, credits: [] } });
  assert.equal((await one).buckets[0].primary.remainingPercent, 9);
  assert.equal((await one).planType, 'promax');
  assert.equal((await one).resetCredits.availableCount, 2);
  assert.deepEqual(await two, await one);
  h.driver.close();
}
{
  const h = harness({ model: 'gpt-test', reasoningEffort: 'high', developerInstructions: 'Keep native rules.', disableApps: true });
  assert.deepEqual(h.driver.args.slice(0, 3), ['app-server', '--listen', 'stdio://']);
  assert.ok(h.driver.args.includes('developer_instructions="Keep native rules."'));
  assert.ok(h.driver.args.includes('apps'));
  const started = await h.start();
  assert.equal(started.turnId, 'turn-1');
  const second = h.driver.submit({ id: 'input-2', text: 'change direction' }); await tick();
  const steer = h.sent.findLast(value => value.method === 'turn/steer');
  assert.equal(steer.params.expectedTurnId, 'turn-1');
  assert.equal(steer.params.clientUserMessageId, 'input-2');
  assert.equal(steer.params.input[0].text, 'change direction');
  assert.equal(h.settled.length, 0, 'steering must arrive while first turn is active');
  h.reply('turn/steer', { turnId: 'turn-1' });
  assert.equal((await second).mode, 'steer');
  h.notify('item/started', { item: { id: 'tool-1', type: 'commandExecution', command: 'pwd', status: 'inProgress' } });
  h.notify('item/completed', { item: { id: 'tool-1', type: 'commandExecution', command: 'pwd', status: 'completed', aggregatedOutput: '/tmp', exitCode: 0 } });
  h.notify('item/started', { item: { id: 'text-1', type: 'agentMessage', text: '' } });
  h.notify('item/agentMessage/delta', { itemId: 'text-1', delta: 'hello' });
  h.notify('item/completed', { item: { id: 'text-1', type: 'agentMessage', text: 'hello', phase: 'final_answer' } });
  h.notify('item/completed', { item: { id: 'reason-1', type: 'reasoning', summary: ['A', 'B'], content: ['hidden body'] } });
  h.notify('item/completed', { item: { id: 'file-1', type: 'fileChange', status: 'completed', changes: [{ path: 'a.js', kind: { type: 'update' }, diff: '-old\n+new' }] } });
  h.notify('thread/tokenUsage/updated', { turnId: 'turn-1', tokenUsage: { total: { inputTokens: 70, cachedInputTokens: 20, outputTokens: 20, totalTokens: 90 }, last: { inputTokens: 30, outputTokens: 10, cachedInputTokens: 5, reasoningOutputTokens: 2, totalTokens: 40 }, modelContextWindow: 128000 } });
  h.notify('turn/completed', { turn: { id: 'turn-1', status: 'completed', items: [] } });
  await tick();
  assert.equal(h.settled.length, 1);
  assert.equal(h.events.find(value => value.item?.type === 'command_execution' && value.type === 'item.completed').item.exit_code, 0);
  assert.equal(h.events.find(value => value.item?.id === 'text-1' && value.type === 'item.updated').item.text, 'hello');
  assert.equal(h.events.find(value => value.item?.type === 'reasoning').item.text, 'A\n\nB');
  assert.equal(h.events.find(value => value.item?.type === 'file_change').item.changes[0].kind, 'update');
  assert.equal(h.events.find(value => value.type === 'remotelab.context_metrics').contextTokens, 40);
  assert.deepEqual(h.events.find(value => value.type === 'remotelab.context_metrics').featureUsage,
    { threadId: 'thread-1', inputTokens: 70, cachedInputTokens: 20, outputTokens: 20 }, 'feature metering uses total, not last context usage');
  h.driver.close();
}
{
  const h = harness({ codexThreadId: 'thread-1' }); await h.start();
  const promise = h.driver.submit({ id: 'racing', text: 'next' }); await tick();
  h.notify('turn/completed', { turn: { id: 'turn-1', status: 'completed', items: [] } });
  assert.equal(h.settled.length, 0, 'a submitted input must survive completion-before-ack');
  h.reply('turn/steer', null, { code: -32600, message: 'No active turn to steer' }); await tick();
  h.reply('turn/start', { turn: { id: 'turn-2', status: 'inProgress' } });
  assert.equal((await promise).turnId, 'turn-2');
  assert.equal(h.settled.length, 0);
  h.notify('turn/completed', { turn: { id: 'turn-2', status: 'completed', items: [] } }); await tick();
  assert.equal(h.settled.length, 1);
  h.driver.close();
}
{
  const h = harness(); await h.start();
  const reference = h.driver.submit({ id: 'reference-race', text: 'reference', referenceOnly: true }); await tick();
  const referenceRejected = assert.rejects(reference, error => error.code === 'NATIVE_REJECTED');
  h.reply('turn/steer', null, { code: -32600, message: 'No active turn to steer' });
  await referenceRejected;
  assert.equal(h.sent.filter(value => value.method === 'turn/start').length, 1, 'reference must not restart a turn');
  await assert.rejects(h.driver.submit({ id: 'late-reference', text: 'reference', referenceOnly: true }), /cannot start/);
  h.driver.close();
}
{
  const h = harness(); await h.start();
  const promise = h.driver.submit({ id: 'no-replay', text: 'next' }); await tick();
  const rejection = assert.rejects(promise, /transport/);
  h.reply('turn/steer', null, { code: -32000, message: 'transport disconnected' });
  await rejection;
  assert.equal(h.sent.filter(value => value.method === 'turn/start').length, 1, 'ambiguous errors must not replay input');
  const invalid = h.driver.submit({ id: 'invalid', text: 'oversized' }); await tick();
  const invalidRejection = assert.rejects(invalid, error => error.code === 'NATIVE_REJECTED' && error.rpcCode === -32602);
  h.reply('turn/steer', null, { code: -32602, message: 'Input exceeds maximum length' });
  await invalidRejection;
  h.driver.handle({ id: 900, method: 'item/commandExecution/requestApproval', params: {} });
  assert.deepEqual(h.sent.find(value => value.id === 900)?.result, { decision: 'decline' });
  h.driver.handle({ id: 901, method: 'item/permissions/requestApproval', params: {} });
  assert.deepEqual(h.sent.find(value => value.id === 901)?.result.permissions, {});
  h.driver.handle({ id: 902, method: 'item/tool/requestUserInput', params: {} });
  await tick();
  assert.deepEqual(h.sent.find(value => value.id === 902)?.result, { answers: {} });
  h.driver.handle({ id: 903, method: 'execCommandApproval', params: {} });
  assert.equal(h.sent.find(value => value.id === 903)?.result.decision, 'abort', 'legacy approval must use a valid native denial');
  const waiting = h.driver.submit({ id: 'closing', text: 'next' }); await tick();
  const closed = assert.rejects(waiting, /closed/); h.driver.close(); await closed;
}
{
  const h = harness();
  const first = h.driver.start('initial'); await tick(); h.reply('initialize', {}); await tick(); h.reply('thread/start', { thread: { id: 'thread-1' } }); await tick();
  h.notify('turn/completed', { turn: { id: 'turn-1', status: 'completed', items: [] } });
  h.reply('turn/start', { turn: { id: 'turn-1', status: 'inProgress' } }); await first; await tick();
  assert.equal(h.settled.length, 1, 'late start response must not reactivate a completed turn');
  h.driver.close();
}
{
  const h = harness();
  const starting = h.start();
  const queuedDuringHandshake = h.driver.submit({ id: 'early', text: 'early input' });
  await starting; await tick();
  assert.equal(h.sent.findLast(value => value.method === 'turn/steer').params.clientUserMessageId, 'early');
  h.reply('turn/steer', { turnId: 'turn-1' }); await queuedDuringHandshake;
  const interrupting = h.driver.interrupt(); await tick();
  h.reply('turn/interrupt', {}); await interrupting;
  h.notify('turn/completed', { threadId: 'child-thread', turn: { id: 'child-turn', status: 'completed' } });
  assert.equal(h.settled.length, 0, 'child thread completion must not finish the parent');
  h.notify('turn/completed', { turn: { id: 'turn-1', status: 'interrupted', items: [] } });
  assert.equal(h.settled[0].status, 'interrupted');
  h.driver.close();
}
{
  let reply, request;
  const h = harness({}, value => { request = value; return new Promise(resolve => { reply = resolve; }); });
  await h.start();
  h.driver.handle({ id: 910, method: 'item/tool/requestUserInput', params: { questions: [{ id: 'format', question: 'Format?' }] } });
  await tick();
  assert.equal(h.sent.some(m => m.id === 910), false, 'question must remain pending until user answer or bounded fallback');
  assert.equal(request.protocol, 'codex');
  reply({ answers: { format: ['Detailed'] } }); await tick();
  assert.deepEqual(h.sent.find(m => m.id === 910).result, { answers: { format: { answers: ['Detailed'] } } });
  assert.equal(h.errors.length, 0);
  h.driver.close();
}
{
  let resolveAnswer;
  const h = harness({}, () => new Promise(resolve => { resolveAnswer = resolve; }));
  await h.start();
  const questionItem = { id: 'async-question', type: 'agentMessage', delivery: 'async', phase: 'final_answer',
    text: 'Format?', questions: [{ title: 'Format?', options: ['Brief', 'Detailed'] }] };
  h.notify('item/started', { item: questionItem });
  h.notify('item/completed', { item: questionItem });
  h.notify('item/completed', { item: questionItem });
  await tick();
  assert.ok(!h.events.some(e => e.item?.id === 'async-question'), 'async questions use the structured question projection, not a duplicate final');
  h.notify('turn/completed', { turn: { id: 'turn-1', status: 'completed', items: [] } });
  assert.equal(h.settled.length, 0, 'native host must stay alive for the question even after async inference finishes');
  resolveAnswer({ answers: { '0': ['Detailed'] }, resolutions: [{ key: '0', origin: 'user',
    systemOutcome: { text: '已提交复核。', context: '原问题卡已确认，不重复发送受理回执。' } }] }); await tick();
  const followup = h.sent.findLast(e => e.method === 'turn/start');
  assert.match(followup.params.input[0].text, /Format\?: Detailed/);
  assert.match(followup.params.input[0].text, /RemoteLab system receipt, not user text/);
  assert.match(followup.params.input[0].text, /不重复发送受理回执/);
  h.reply('turn/start', { turn: { id: 'turn-2', status: 'inProgress' } }); await tick();
  h.notify('turn/completed', { turn: { id: 'turn-2', status: 'completed', items: [] } }); await tick();
  assert.equal(h.settled.length, 1);
  h.driver.close();
}
{
  const h = harness(); await h.start();
  h.notify('item/started', { item: { id: 'large-command', type: 'commandExecution', command: 'rg', status: 'inProgress' } });
  const chunk = 'x'.repeat(40 * 1024);
  for (let index = 0; index < 1024; index++) {
    h.notify('item/commandExecution/outputDelta', { itemId: 'large-command', delta: chunk });
  }
  const previews = h.events.filter(event => event.type === 'item.updated');
  assert.equal(previews.length, 1024);
  assert.ok(previews.every(event => event.item.aggregated_output.length <= 4096),
    '40 MiB of output must not produce growing snapshots for the host write queue');
  assert.equal(previews.at(-1).item.output_bytes, chunk.length * 1024);
  assert.equal(previews.at(-1).item.output_preview, true);
  assert.equal(h.events.find(event => event.type === 'item.started').item.aggregated_output, '',
    'streaming previews cannot mutate the already announced start');
  const completeOutput = chunk.repeat(1024) + '\ncomplete';
  h.notify('item/completed', { item: { id: 'large-command', type: 'commandExecution', command: 'rg',
    status: 'completed', aggregatedOutput: completeOutput, exitCode: 0 } });
  assert.equal(h.events.at(-1).item.aggregated_output, completeOutput,
    'the authoritative completed output remains intact');
  h.driver.close();
}
{
  let resolveQuestion;
  const h = harness({}, () => new Promise(resolve => { resolveQuestion = resolve; }));
  await h.start();
  h.notify('item/completed', { turnId: 'turn-1', item: { id: 'old-question', type: 'agentMessage', delivery: 'async',
    phase: 'final_answer', questions: [{ title: 'Optional details?' }] } });
  await tick();
  h.notify('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  assert.equal(h.settled.length, 0, 'a question-only native turn must still wait');
  const followup = h.driver.submit({ id: 'ordinary-answer', text: 'Use the details I gave above.' });
  await tick(); h.reply('turn/start', { turn: { id: 'turn-2', status: 'inProgress' } }); await followup;
  h.notify('item/completed', { turnId: 'turn-2', item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'Finished.' } });
  const racing = h.driver.submit({ id: 'accepted-before-completion', text: 'One more detail.' });
  await tick();
  h.notify('turn/completed', { turn: { id: 'turn-2', status: 'completed' } });
  assert.equal(h.settled.length, 0, 'a final cannot abandon an input awaiting native acknowledgment');
  h.reply('turn/steer', null, { code: -32600, message: 'No active turn to steer' });
  await tick(); h.reply('turn/start', { turn: { id: 'turn-3', status: 'inProgress' } }); await racing;
  h.notify('turn/completed', { turn: { id: 'turn-3', status: 'completed' } });
  assert.equal(h.settled.length, 0, 'the previous turn final cannot settle a later question-only turn');
  const last = h.driver.submit({ id: 'finish', text: 'Finish the answer.' });
  await tick(); h.reply('turn/start', { turn: { id: 'turn-4', status: 'inProgress' } }); await last;
  h.notify('item/completed', { turnId: 'turn-4', item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'Done.' } });
  h.notify('turn/completed', { turn: { id: 'turn-4', status: 'completed' } });
  assert.equal(h.settled.length, 1, 'completed final must supersede an unanswered old async question');
  assert.equal(h.settled[0].finalAnswerCompleted, true);
  h.driver.close();
  resolveQuestion({ cancelled: true, answers: {} }); await tick();
  assert.equal(h.settled.length, 1, 'retiring the old question cannot settle twice');
  assert.equal(h.sent.filter(value => value.method === 'turn/start').length, 4, 'cancellation must not invent another user turn');
}
for (const partialAnswer of [false, true]) {
  const h = harness({}, async () => ({ superseded: true, answers: partialAnswer ? { '0': ['Detailed'] } : {},
    resolutions: [{ key: '1', origin: 'superseded' }] }));
  await h.start();
  h.notify('item/completed', { turnId: 'turn-1', item: { id: 'superseded-question', type: 'agentMessage', delivery: 'async',
    questions: [{ title: 'Format?', options: ['Brief', 'Detailed'] }, { title: 'Authorize?', options: ['Yes', 'No'] }] } });
  await tick();
  const answer = h.sent.findLast(value => value.method === 'turn/steer');
  if (partialAnswer) {
    assert.match(answer.params.input[0].text, /Format\?: Detailed/);
    assert.match(answer.params.input[0].text, /Authorize\?: No answer \[superseded/);
    h.reply('turn/steer', { turnId: 'turn-1' }); await tick();
  } else assert.equal(answer, undefined, 'no answer input is fabricated on supersession');
  h.driver.close();
}

console.log('test-native-codex: ok');

{
  const h = harness({ruleRecoverySessionId:'hook-test'});
  const promise=h.driver.start('initial');await tick();h.reply('initialize',{});await tick();
  h.reply('config/read',{config:{features:{hooks:false},hooks:{state:{old:{trusted_hash:'keep-existing'}}}}});await tick();
  const override=h.driver.args.find(value=>value.startsWith('hooks.SessionStart='));
  const command=JSON.parse(override.match(/command=("(?:\\.|[^"\\])*")/)[1]);
  h.reply('hooks/list',{data:[{hooks:[{key:'own',currentHash:'only-our-hash',command,eventName:'sessionStart',matcher:'compact',source:'sessionFlags',additionalContextLimit:0},
    {key:'old',command:'existing-plugin'}]}]});await tick();
  const config=h.sent.findLast(x=>x.method==='thread/start').params.config;
  assert.deepEqual(config['hooks.state'].old,{trusted_hash:'keep-existing',enabled:false});
  assert.deepEqual(config['hooks.state'].own,{trusted_hash:'only-our-hash',enabled:true});
  h.reply('thread/start',{thread:{id:'thread-1'}});await tick();h.reply('turn/start',{turn:{id:'turn-1',status:'inProgress'}});await promise;
  h.notify('hook/completed',{turnId:'turn-1',run:{eventName:'sessionStart',entries:[{kind:'stop',text:'RemoteLab rule recovery failed: fixture missing snapshot'}]}});
  h.notify('turn/completed',{turn:{id:'turn-1',status:'completed'}});
  assert.equal(h.settled.at(-1).status,'failed');assert.match(h.settled.at(-1).error,/missing snapshot/);
  h.driver.close();
}
