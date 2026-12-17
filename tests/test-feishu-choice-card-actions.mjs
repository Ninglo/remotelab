import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createConnectorInbox } from '../lib/connector-inbox.mjs';
import { acceptFeishuChoiceAction, processFeishuChoiceAction } from '../connectors/feishu/choice-card-actions.mjs';
import { sendNativeQuestionCard } from '../connectors/feishu/native-question-cards.mjs';
import { maybeSendDemoStageCard } from '../connectors/feishu/demo-stage-cards.mjs';
import { registerDemoCheckin, normalizeDemoCheckin } from '../connectors/feishu/demo-checkin.mjs';
import { isAllowedCardAction } from '../scripts/feishu-connector.mjs';

const root = await mkdtemp(join(tmpdir(), 'feishu-choice-inbox-'));
const target = { chatId: 'oc_chat', chatType: 'group', chatMode: 'topic', conversationKind: 'thread',
  rootId: 'om_root', messageId: 'om_root', threadId: 'omt_topic', tenantKey: 'tenant', appId: 'cli_test' };
const runtime = { config: { storageDir: root, sourceRouteId: 'bot-test', appId: target.appId,
  accessPolicy: { mode: 'whitelist', allowedGroupChatIds: [target.chatId] } } };
const notices = [], attempts = [];
let permit = true, observedCard, messageCount = 0, patch = async () => ({ code: 0 });
runtime.appClient = { im: { v1: { message: {
  reply: async ({ data }) => {
    observedCard = JSON.parse(data.content);
    return { code: 0, data: { message_id: `om_card${++messageCount}`, thread_id: target.threadId } };
  },
  get: async ({ path }) => ({ code: 0, data: { items: [{ message_id: path.message_id, chat_id: target.chatId,
    thread_id: target.threadId, msg_type: 'interactive' }] } }),
  patch: (...args) => patch(...args),
} } } };
const raw = (messageId, eventId, value) => ({ header: { event_id: eventId, app_id: target.appId, tenant_key: target.tenantKey },
  event: { operator: { open_id: 'ou_member', tenant_key: 'tenant' }, token: 'never-persist-this-token',
    context: { open_chat_id: target.chatId, open_message_id: messageId }, action: { value } } });
const authorize = (summary, event) => permit && isAllowedCardAction(runtime.config, event, summary);
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const deps = { authorize, notify: async (entry, text) => {
  assert.equal(entry.summary.threadId, target.threadId);
  notices.push(text); return { deliveryId: 'notice' };
} };
const botInbox = (name, { restart, onError = error => { throw error; } } = {}) => createConnectorInbox(join(root, name), {
  process: (entry, update) => processFeishuChoiceAction(restart ? { config: runtime.config, appClient: runtime.appClient } : runtime,
    entry, update, deps), conversationKey: entry => entry.summary.messageId, onError,
  retryPolicy: () => ({ maxAttempts: 3, maxCrashAttempts: 2, delayMs: 0 }),
});
const accept = (inbox, event) => acceptFeishuChoiceAction(runtime, event, { inbox, authorize: summary => authorize(summary, event) });
const idleWithin = async (inbox, process) => {
  await inbox.tick(); await process;
  await inbox.idle();
};
const identity = { sessionId: 'session', runId: 'run', questionId: 'question' };
const question = { ...identity, id: identity.questionId, state: 'pending', deadline: null,
  question: { question: 'Choose', options: [{ label: 'A' }, { label: 'B' }] } };

try {
  const original = await sendNativeQuestionCard(runtime, { ...identity, id: 'native', nativeQuestion: question, target });
  const value = { namespace: 'native-question', ...identity, option: 1 };
  const first = raw(original.messageId, 'event-a', value);
  const other = raw(original.messageId, 'event-b', { ...value, option: 2 });
  const duplicate = raw(original.messageId, 'event-c', value);
  const inboxBeforeRestart = botInbox('native-inbox');
  assert.equal((await accept(inboxBeforeRestart, first)).toast.type, 'info');
  assert.equal((await accept(inboxBeforeRestart, first)).toast.type, 'info');
  assert.equal((await accept(inboxBeforeRestart, other)).toast.type, 'info');
  const durable = await inboxBeforeRestart.store.active();
  assert.equal(durable.length, 2, 'provider replay is deduped even before any worker runs');
  assert.doesNotMatch(JSON.stringify(durable), /never-persist-this-token/);
  const entered = deferred();
  const release = deferred();
  const received = deferred();
  patch = async ({ path, data }) => { received.resolve([path.message_id, JSON.parse(data.content)]); return { code: 0 }; };
  deps.request = async (_path, { body }) => { attempts.push(body); entered.resolve(); await release.promise; return { response: { ok: true } }; };
  const recovered = botInbox('native-inbox', { restart: true });
  recovered.start();
  await entered.promise;
  try {
    const [id, card] = await received.promise;
    assert.equal(id, original.messageId);
    assert.equal(card.header.title.content, '已收到回答');
    assert.doesNotMatch(JSON.stringify(card), /callback|已回答|提交答案/);
    assert.equal(attempts[0].feishuAdmissionOnly, true);
    const before = performance.now();
    assert.equal((await accept(recovered, duplicate)).toast.type, 'info');
    assert.match((await accept(recovered, other)).toast.content, /本次未采用/);
    assert.ok(performance.now() - before < 1000, 'a paused Session POST cannot hold either callback');
    await wait(5100);
    assert.equal(attempts.length, 1);
  } finally { release.resolve(); }
  await recovered.idle(); recovered.stop();
  assert.equal(attempts.length, 1, 'recovered click, competing choice and duplicate never submit twice');
  assert.equal(attempts[0].text, '1');
  assert.equal(attempts[0].requestId, 'feishu-question:event-a');
  assert.match(notices.pop(), /已有回答/);

  // The Session and callback can both proceed while the temporary PATCH stalls.
  // Its completion must never overwrite the final answer on that same card.
  const openQuestion = async id => {
    const delivery = { ...identity, id, nativeQuestion: { ...question, id }, target };
    const card = await sendNativeQuestionCard(runtime, delivery);
    return { delivery, click: raw(card.messageId, id, { ...value, questionId: id }) };
  };
  const ordered = await openQuestion('ordered');
  const seen = [], writing = deferred(), resume = deferred(), posted = deferred();
  patch = async ({ data }) => {
    seen.push(JSON.parse(data.content).header.title.content);
    if (seen.length === 1) { writing.resolve(); await resume.promise; }
    return { code: 0 };
  };
  deps.request = async () => { posted.resolve(); return { response: { ok: true } }; };
  const orderedInbox = botInbox('ordered');
  await accept(orderedInbox, ordered.click);
  const processing = idleWithin(orderedInbox);
  await Promise.all([writing.promise, posted.promise]);
  const answered = sendNativeQuestionCard(runtime, { ...ordered.delivery, nativeQuestion: {
    ...ordered.delivery.nativeQuestion, state: 'answered', statusText: '已回答：A' } });
  resume.resolve();
  await Promise.all([processing, answered]);
  assert.deepEqual(seen, ['已收到回答', '已回答']);
  assert.equal((await accept(orderedInbox, ordered.click)).toast.type, 'success');

  // A rejected request can be corrected. A late rejection after cancellation
  // must not restore the buttons. A custom answer never enters the interim card.
  for (const outcome of ['rejected', 'cancelled', 'expired']) {
    const { delivery, click } = await openQuestion(outcome);
    const pending = structuredClone(observedCard);
    if (outcome === 'cancelled') {
      delete click.event.action.value.option;
      click.event.action.form_value = { answer: 'private answer' };
    }
    const started = deferred(), views = [];
    patch = async ({ data }) => { views.push(JSON.parse(data.content)); started.resolve(); return { code: 0 }; };
    deps.request = async () => {
      await started.promise;
      if (outcome === 'cancelled') await sendNativeQuestionCard(runtime, { ...delivery,
        nativeQuestion: { ...delivery.nativeQuestion, state: 'cancelled', statusText: '已取消' } });
      return { response: { ok: false, status: 409 }, json: { code: outcome === 'expired' ? 'QUESTION_EXPIRED' : 'SESSION_BUSY' } };
    };
    const inbox = botInbox(outcome);
    await accept(inbox, click);
    await idleWithin(inbox);
    // A duplicate pending delivery drains earlier writes without reopening a closed card.
    await sendNativeQuestionCard(runtime, delivery);
    assert.equal(views.length, 2);
    assert.doesNotMatch(JSON.stringify(views[0]), /private answer|callback/);
    if (outcome === 'rejected') {
      assert.equal(views[1].header.title.content, '回答未提交');
      assert.deepEqual(views[1].body, pending.body);
    }
    else assert.equal(views[1].header.title.content, outcome === 'cancelled' ? '已取消' : '问题已结束');
    assert.match(notices.pop(), /未获接纳/);
  }

  const uncertain = await openQuestion('uncertain');
  const retries = [], updates = [], failures = [];
  patch = async ({ data }) => { updates.push(JSON.parse(data.content).header.title.content); return { code: 0 }; };
  deps.request = async (_, { body }) => {
    retries.push(body);
    if (retries.length === 1) throw new Error('lost response');
    return { response: { ok: true }, json: { duplicate: true } };
  };
  const retryInbox = botInbox('uncertain', { onError: error => failures.push(error) });
  retryInbox.start();
  await accept(retryInbox, uncertain.click);
  await retryInbox.idle(); retryInbox.stop();
  await sendNativeQuestionCard(runtime, uncertain.delivery);
  assert.equal(failures.length, 1);
  assert.equal(retries.length, 2);
  assert.deepEqual(retries[0], retries[1]);
  assert.deepEqual(updates, ['已收到回答', '提交待确认', '已收到回答']);

  const broken = await openQuestion('patch-error');
  let submits = 0;
  patch = async () => ({ code: 99991400 });
  deps.request = async () => { submits++; return { response: { ok: true } }; };
  const brokenInbox = botInbox('patch-error');
  await accept(brokenInbox, broken.click);
  await idleWithin(brokenInbox);
  await sendNativeQuestionCard(runtime, broken.delivery);
  assert.equal(submits, 1);
  assert.equal((await accept(brokenInbox, broken.click)).toast.type, 'success');
  assert.equal(notices.length, 0);

  const denied = await sendNativeQuestionCard(runtime, { ...identity, id: 'denied', nativeQuestion: { ...question, id: 'denied' }, target });
  const denyInbox = botInbox('deny-inbox');
  const queued = raw(denied.messageId, 'revoked', { ...value, questionId: 'denied' });
  assert.equal((await accept(denyInbox, queued)).toast.type, 'info');
  permit = false;
  await idleWithin(denyInbox);
  permit = true;
  assert.equal(submits, 1, 'permissions are enforced again after receipt');
  assert.equal(notices.length, 0);
  assert.equal((await acceptFeishuChoiceAction(runtime, queued, { authorize: () => true,
    inbox: { accept: async () => { throw Error('storage unavailable'); } } })).toast.type, 'error');

  const directory = join(root, 'rounds'); await mkdir(directory);
  const workflowEntry = join(root, 'workflow.mjs');
  await writeFile(workflowEntry, `import {readFile} from 'node:fs/promises'; import {join} from 'node:path';
    export async function stateAt(root) { return {s:JSON.parse(await readFile(join(root,'stage.json')))}; }`);
  const stage = revision => writeFile(join(root, 'stage.json'), JSON.stringify({ phase: 'warmup', revision, paused: false }));
  runtime.config.demoCheckin = normalizeDemoCheckin({ chatId: target.chatId, tenantKey: target.tenantKey, directory,
    deskUrl: 'https://example.test', endsAt: new Date(Date.now() + 120000).toISOString(), workflowEntry, choiceCards: true });
  assert.ok(await registerDemoCheckin(runtime.config.demoCheckin, target));
  await stage(1);
  const sendDemo = id => maybeSendDemoStageCard(runtime, { id, kind: 'content', surfaceKind: 'final',
    sessionId: 'demo', text: '示范：请选择' }, target);
  const demo = await sendDemo('demo-one');
  const buttons = observedCard.body.elements.flatMap(x => x.columns || []).flatMap(x => x.elements || []);
  const skip = buttons[3].behaviors[0].value;
  const demoClick = raw(demo.message_id, 'demo-a', skip);
  const oldClick = raw(demo.message_id, 'demo-b', skip);
  let submitCount = 0, patchCount = 0;
  deps.submit = async (_, { payload }) => { submitCount++; assert.match(payload.text, /跳过热身/); return { requestId: payload.requestId }; };
  const patchEntered = deferred(), patchRelease = deferred();
  patch = async () => { if (++patchCount === 1) { patchEntered.resolve(); await patchRelease.promise; return { code: 99991400 }; }
    return { code: 0 }; };
  const errors = [];
  const demoInbox = botInbox('demo-inbox', { onError: error => errors.push(error) });
  demoInbox.start();
  assert.equal((await accept(demoInbox, demoClick)).toast.type, 'info');
  await patchEntered.promise;
  try {
    const before = performance.now();
    assert.equal((await accept(demoInbox, oldClick)).toast.type, 'success');
    assert.match((await accept(demoInbox, raw(demo.message_id, 'demo-other', { ...skip, option: 1 }))).toast.content, /本次未采用/);
    assert.ok(performance.now() - before < 1000, 'even while PATCH is stalled the receipt and conflict stay fast');
    await wait(5100);
  } finally { patchRelease.resolve(); }
  await demoInbox.idle(); demoInbox.stop();
  assert.equal(errors.length, 1);
  assert.equal(submitCount, 1, 'PATCH failure retries only the card refresh');
  assert.equal(patchCount, 2);
  await stage(2);
  const stale = await sendDemo('demo-two');
  const staleChoice = observedCard.body.elements.find(x => x.tag === 'column_set').columns[0].elements[0].behaviors[0].value;
  const staleInbox = botInbox('stale-inbox');
  assert.equal((await accept(staleInbox, raw(stale.message_id, 'stale-click', staleChoice))).toast.type, 'info');
  await stage(3);
  await idleWithin(staleInbox);
  assert.equal(submitCount, 1, 'stage change between ACK and processing cannot apply the old click');
  assert.match(notices.pop(), /最新卡片/);

  const multi = await sendDemo('demo-multi');
  const [left, right] = observedCard.body.elements.flatMap(x => x.columns || [])
    .map(x => x.elements[0].behaviors[0].value);
  const multiInbox = botInbox('multi-inbox');
  const leftClick = raw(multi.message_id, 'multi-left', left);
  const leftPatched = deferred(), releaseLeft = deferred();
  const multiRequests = [], multiCards = [];
  deps.submit = async (_, { payload }) => {
    multiRequests.push(payload);
    return { requestId: payload.requestId };
  };
  patch = async ({ data }) => {
    multiCards.push(JSON.parse(data.content));
    if (multiCards.length === 1) {
      leftPatched.resolve();
      await releaseLeft.promise;
    }
    return { code: 0 };
  };
  multiInbox.start();
  assert.equal((await accept(multiInbox, leftClick)).toast.type, 'info');
  await leftPatched.promise;
  try {
    assert.equal((await accept(multiInbox, leftClick)).toast.type, 'success');
    const otherActor = raw(multi.message_id, 'multi-other', left);
    otherActor.event.operator.open_id = 'ou_other';
    assert.match((await accept(multiInbox, otherActor)).toast.content, /本次未采用/);
    const rightClick = raw(multi.message_id, 'multi-right', right);
    assert.equal((await accept(multiInbox, rightClick)).toast.type, 'info', 'the next step can be received while the card patch is pending');
    assert.equal((await accept(multiInbox, rightClick)).toast.type, 'info');
  } finally { releaseLeft.resolve(); }
  await multiInbox.idle(); multiInbox.stop();
  assert.deepEqual(multiRequests.map(payload => payload.text.split('\n').at(-1)), ['抬起左臂', '抬起右臂']);
  assert.notEqual(multiRequests[0].requestId, multiRequests[1].requestId);
  assert.deepEqual(multiCards.map(card => card.header.template), ['blue', 'blue']);
  await stage(4);
  assert.equal((await accept(multiInbox, leftClick)).toast.content, '进度已更新，请使用最新卡片。');
  console.log('PASS durable fast ACK, restart, replay, conflict, revoked access, refresh-only retry and stale stage');
} finally { await rm(root, { recursive: true, force: true }); }
