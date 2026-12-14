import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';
const home = await mkdtemp(join(tmpdir(), 'remotelab-context-dedup-'));
setIsolatedTestHome(home);
const { projectFeishuContext } = await import('../chat/feishu-context-dedup.mjs');
const { buildSourceContextPrompt } = await import('../chat/source-context-prompt.mjs');
const identity = { field: 'codexThreadId', id: 'thread-one' };
const entry = (messageId, text, extra = {}) => ({ messageId, text, sender: 'Alice', time: 'today',
  messageRevision: '100', senderType: 'user', edited: false, ...extra });
const source = messages => ({ connector: 'feishu', chatId: 'group', sourceRouteId: 'bot-one',
  messageId: 'current', messageRevision: '200', conversationContext: { messages } });
const prior = source([entry('background', 'new group discussion'), entry('samewords', 'same words')]);
prior.messageId = 'direct'; prior.messageRevision = '100';
const first = await projectFeishuContext('session', prior);
const raw = source([entry('direct', 'direct user message'), entry('background', 'new group discussion'),
  entry('own', 'native reply', { senderType: 'app' }), entry('other-bot', 'other bot reply', { senderType: 'app' }),
  entry('new', 'same words'), entry('unidentified', 'not accepted yet'), entry('edit', 'updated', { edited: true, senderType: 'app' })]);
const events = [
  { type: 'message', role: 'user', requestId: 'prior', sourceContext: prior },
  ...['own', 'edit'].map(externalId => ({ type: 'source_delivery', runId: 'prior-run', state: 'delivered', kind: 'content', providerMessageId: 'native-output', externalId })),
];
const deps = {
  head: async () => 50, history: async () => events,
  run: async id => ({ id, sessionId: 'session', codexThreadId: 'thread-one' }),
  manifest: async () => ({ feishuContextDelivery: first.receipt }),
  request: async () => ({ runId: 'prior-run', requestId: 'prior', options: {} }),
  accepted: async () => ({ state: 'accepted' }),
};
const project = (data = raw, overrides = {}, opts = {}) => projectFeishuContext('session', data, { identity, requestId: 'current', ...opts }, { ...deps, ...overrides });
const result = await project();
assert.deepEqual(result.sourceContext.conversationContext.messages.map(x => x.messageId), ['other-bot', 'new', 'unidentified', 'edit']);
assert.equal(result.receipt.stats.removed, 3);
assert.equal(raw.conversationContext.messages.length, 7, 'immutable accepted snapshot is retained');
assert.doesNotMatch(buildSourceContextPrompt(result.sourceContext), /native reply|new group discussion/);
assert.match(buildSourceContextPrompt(result.sourceContext), /other bot reply/);
assert.equal((await project(raw, {}, { identity: null })).sourceContext.conversationContext.messages.length, 7, 'fresh thread keeps background');
const pilot = { ...raw, feishuProactivity: { epoch: 'test' } };
const priorPilot = (state, epoch = 'test') => ({
  request: async () => ({ runId: 'prior-run', requestId: 'prior', options: {},
    deliveries: [{ kind: 'content', state, proactivityAction: 'verify_then_reply', text: 'private draft',
      target: { chatId: raw.chatId, proactivityEpoch: epoch, proactivityMessageId: 'direct' } }] }),
});
for (const [state, label] of [['delivered', /已送达/], ['cancelled', /已取消/], ['sending', /未确认送达/]]) {
  const confirmed = await project(pilot, priorPilot(state));
  const prompt = buildSourceContextPrompt(confirmed.sourceContext);
  assert.match(prompt, label);
  assert.doesNotMatch(prompt, /private draft|native reply/);
}
assert.equal((await project(pilot, priorPilot('cancelled', 'old'))).sourceContext.pilotReplies, undefined);
assert.equal((await project(raw, priorPilot('delivered'))).sourceContext.pilotReplies, undefined);
assert.equal((await project(pilot, priorPilot('delivered'), { identity: null })).sourceContext.pilotReplies, undefined);
const starting = { identity: null, initialDelivery: first.receipt };
assert.equal((await project(raw, {}, starting)).receipt.stats.removed, 2, 'ordered startup supplement reuses root background and direct input without needing the thread id');
assert.equal((await project(source([entry('background', 'changed during startup')]), {}, starting)).receipt.stats.removed, 0, 'changed content is still delivered during startup');
assert.equal((await project({ ...raw, chatId: 'another-chat' }, {}, starting)).receipt.stats.removed, 0, 'initial context remains scoped by chat and message');
assert.equal((await project(raw, {}, { identity: { ...identity, id: 'different-thread' } })).receipt.stats.removed, 0);
assert.equal((await project(raw, { run: async () => ({ sessionId: 'other-session', codexThreadId: 'thread-one' }) })).receipt.stats.removed, 0);
assert.equal((await project(raw, { accepted: async () => null })).receipt.stats.removed, 1, 'queued/failed/uncertain input is not seen; own output is independently proven');
assert.equal((await project(raw, { accepted: async () => ({ state: 'dispatching' }) })).receipt.stats.removed, 1);
const edited = source([entry('background', 'CHANGED'), entry('direct', 'changed direct', { messageRevision: '101' })]);
assert.equal((await project(edited)).receipt.stats.removed, 0, 'body or revision edits are new');
assert.equal((await project({ ...raw, chatId: 'another-chat' })).receipt.stats.removed, 1, 'background knowledge is chat scoped');
assert.equal((await project({ ...raw, sourceRouteId: 'another-route' })).receipt.stats.removed, 1, 'background knowledge is connector scoped');
assert.deepEqual((await project(raw, { history: async () => { throw new Error('fixture missing history'); } })).sourceContext.conversationContext.messages.map(m=>m.text), raw.conversationContext.messages.map(m=>m.text));
const samePacket = await project(source([entry('x', 'one'), entry('x', 'one'), entry('y', 'one')]), {}, { identity: null });
assert.equal(samePacket.receipt.stats.removed, 1, 'equal text with different IDs is not deduplicated');
const native = await project(raw, { request: async () => ({ nativeDispatchRunId: 'prior-run', requestId: 'prior', options: {}, nativeReceipt: { accepted: true }, nativeContextDelivery: first.receipt }) });
assert.equal(native.receipt.stats.removed, 3, 'accepted supplementary input shares evidence');
const linked = { ...source([]), linkedProjectContext: { sourceChatId: 'other-group', messages: [entry('linked', 'linked discussion')] } };
const linkedReceipt = (await projectFeishuContext('session', linked)).receipt;
assert.equal((await project(linked, { manifest: async () => ({ feishuContextDelivery: linkedReceipt }) })).receipt.stats.removed, 1);
assert.equal((await project({ ...linked, linkedProjectContext: { ...linked.linkedProjectContext, sourceChatId: 'third-group' } }, { manifest: async () => ({ feishuContextDelivery: linkedReceipt }) })).receipt.stats.removed, 0);
const distant = await project(raw, {
  history: async () => [...events, ...Array.from({length:45},(_,i)=>({type:'message',role:'user',requestId:'later-'+i,sourceContext:prior}))],
  request: async (_id,req) => req === 'prior' ? {runId:'prior-run',requestId:'prior',options:{}} : null,
});
assert.equal(distant.receipt.stats.removed,3,'bounded selection retains delivery evidence older than 40 inputs');
const failedPublication = source([entry('own', 'Platform could not publish the native final.', { senderType: 'app' })]);
const failed = await project(failedPublication, {
  run: async id => ({ id, requestId: 'prior', sessionId: 'session', codexThreadId: 'thread-one' }),
  request: async () => ({ runId: 'prior-run', requestId: 'prior', options: {},
    responseDecisionErrors: { 'native-output': 'Input already has a different reply or handoff' } }),
});
assert.equal(failed.sourceContext.conversationContext.messages.length, 1,
  'legacy replacement error notices are not knowledge of the rejected native final');
assert.match(buildSourceContextPrompt(failed.sourceContext), /Platform could not publish/);
const { appendEvent, appendEvents, recentSourceEvents } = await import('../chat/history.mjs');
await appendEvent('session', events[0]);
await appendEvents('session', [...events.slice(1), ...Array.from({length: 120}, () => ({type:'status', content:'busy'}))]);
assert.equal((await recentSourceEvents('session')).length, 3);
assert.equal((await project(raw, { history: undefined })).receipt.stats.removed, 3,
  'tools and progress do not evict accepted inputs or publication receipts');
assert.equal((await project(raw, { history: undefined, accepted: async () => null })).receipt.stats.removed, 1,
  'an index hit never substitutes for acceptance');
// Simulate an older Session with no receipt index, plus a crash between
// publishing a history event and committing its head.
const { CHAT_HISTORY_DIR } = await import('../lib/config.mjs');
const metaPath = join(CHAT_HISTORY_DIR, 'session', 'meta.json');
const meta = JSON.parse(await readFile(metaPath, 'utf8'));
delete meta.recentSourceSeqs;
await writeFile(metaPath, JSON.stringify(meta));
assert.equal((await project(raw, { history: undefined })).receipt.stats.removed, 3);
const repaired = JSON.parse(await readFile(metaPath, 'utf8'));
assert.deepEqual(repaired.recentSourceSeqs, [1, 2, 3]);
await appendEvent('session', { ...events[0], requestId:'interrupted' });
await writeFile(metaPath, JSON.stringify(repaired));
await appendEvent('session', {type:'status',content:'resumed'});
assert.equal((await recentSourceEvents('session')).at(-1).requestId, 'interrupted');
await appendEvent('old', {...events[0], timestamp:Date.now()-25*3600000});
assert.equal((await projectFeishuContext('old', raw, {identity},
  {...deps, history:undefined, run:async id=>({id,sessionId:'old',codexThreadId:identity.id})})).receipt.stats.removed,0);
await appendEvents('session', Array.from({length: 81}, (_,i) => ({...events[0],requestId:'input-'+i})));
const tail = await recentSourceEvents('session');
assert.equal(tail.length,80);
assert.equal(tail[0].requestId,'input-1');
console.log('Feishu context dedup: same thread, fresh thread, scoped IDs, edited messages, unknown receipt, native supplement, linked group, immutable snapshot and fail-open passed');
await rm(home, { recursive: true, force: true });
