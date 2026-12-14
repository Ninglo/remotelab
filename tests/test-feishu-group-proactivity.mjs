import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const home = await mkdtemp(join(tmpdir(), 'feishu-proactivity-'));
setIsolatedTestHome(home);
const { createGroupProactivity, refreshGroupProactivity } = await import('../connectors/feishu/group-proactivity.mjs');
const { normalizeFeishuGroups, resolveFeishuGroupSettings } = await import('../connectors/feishu/group-settings.mjs');
const { participationEnabled, createParticipationController } = await import('../connectors/feishu/participation-state.mjs');
const { handleMessage, processSourceDeliveryOnce } = await import('../scripts/feishu-connector.mjs');
const { createRequestStore } = await import('../chat/requests.mjs');
const { publishNativeFeishuResponses } = await import('../chat/feishu-response-publication.mjs');
const { publishFeishuResponse } = await import('../chat/feishu-response.mjs');
const { buildFeishuRequestDeliveryTarget } = await import('../connectors/feishu/reply-routing.mjs');
const { feishuProactivityPrompt } = await import('../lib/feishu-response-decision.mjs');
const chatId = 'oc_pilot';
const createTime = Date.parse('2026-12-10T15:59:30Z');
let now = createTime + 1000;
const pilot = 'pilot-v1';
const group = { proactivity: pilot, participationMode: 'ambient', participationControls: true, groupFeed: true };
let deleted = false;
let recent = [];
const runtime = {
  config: { storageDir: home, sourceRouteId: 'bot-2', defaultGroupParticipation: 'paused',
    accessPolicy: { mode: 'all' }, groups: normalizeFeishuGroups({ [chatId]: group }) },
  botIdentity: { openId: 'index' },
  quickParticipation: { handle: () => assert.fail('No quick classifier for the pilot') },
  appClient: { im: { v1: { message: {
    get: async request => ({ code: 0, data: { items: [{ message_id: request.path.message_id, chat_id: chatId, deleted }] } }),
    list: async () => ({ code: 0, data: { items: recent } }),
  } } } },
};
runtime.groupProactivity = createGroupProactivity(runtime, { now: () => now });
const source = { chatId, chatType: 'group', conversationKind: 'main', messageId: 'om_source',
  createTime: String(createTime), messageType: 'text', messageText: '有可比数据吗？',
  sender: { senderType: 'user', openId: 'person' } };
const target = { chatId, messageId: source.messageId, proactivityEpoch: pilot, proactivityTime: source.createTime };

try {
  assert.throws(() => normalizeFeishuGroups({ [chatId]: { proactivity: true } }));
  assert.throws(() => normalizeFeishuGroups({ [chatId]: { ...group, proactivityStyle: 'unknown' } }), /proactivityStyle/);
  const style = 'colleague';
  const variants = { groups: normalizeFeishuGroups({
    [chatId]: { ...group, proactivityStyle: style },
    oc_other: group, oc_off: { ...group, proactivity: false, proactivityStyle: style },
  }) };
  assert.equal(resolveFeishuGroupSettings(variants, source).proactivityStyle, style);
  for (const override of [{ chatId: 'oc_other' }, { chatId: 'oc_off' }, { chatType: 'p2p' },
    { threadId: 'omt_thread', conversationKind: 'thread' }]) {
    assert.equal(resolveFeishuGroupSettings(variants, { ...source, ...override }).proactivityStyle, undefined);
  }
  assert.equal(feishuProactivityPrompt({ direct: true, style }), feishuProactivityPrompt({ direct: true }));
  assert.doesNotMatch(feishuProactivityPrompt({}), /坐在他们旁边/);
  const guidance = feishuProactivityPrompt({ style, direct: false });
  for (const rule of ['值得你提出并回答', '一次不同的补查', '单独用它不能决定', '只动一个条件', '删字别删掉它', '只读查证', 'verify_then_reply', 'mute_today']) {
    assert.ok(guidance.includes(rule), rule);
  }
  assert.equal(participationEnabled(runtime, source), false);
  assert.equal(resolveFeishuGroupSettings(runtime.config, source).quickReactions, undefined);
  const accepted = [];
  const helpers = {
    enrichSummaryWithChatMetadata: async (_, summary) => summary,
    submitRemoteLabRequest: async (_, summary) => { accepted.push(summary); return { sessionId: 'group-feed' }; },
  };
  for (const [messageId, threadId, mentions] of [
    ['om_source', '', []],
    ['om_topic_reply', 'omt_topic', []],
    ['om_direct', '', [{ openId: 'index' }]],
  ]) {
    await handleMessage(runtime, { ...source, messageId, threadId, mentions }, 'test', helpers);
  }
  assert.deepEqual(accepted.map(item => [item.proactivityEpoch, item.proactivityDirect, item.proactivityThreadId]),
    [[pilot, false, ''], [pilot, false, 'omt_topic'], [pilot, true, '']]);
  const controller = createParticipationController(runtime, {
    resolveSource: async () => assert.fail('Retired pilot cards must never be refreshed'),
  });
  await controller.publish({ source: { chatId }, key: 'retired' });
  assert.equal(await runtime.groupProactivity.check(target), null);
  deleted = true;
  assert.equal(await runtime.groupProactivity.check(target), 'source_unavailable');
  deleted = false;
  recent = [{ message_id: 'om_human', sender: { sender_type: 'user' }, create_time: String(createTime + 1) }];
  assert.equal(await runtime.groupProactivity.check(target), 'new_human_message');
  recent = [];
  runtime.groupProactivity.recall('om_other');
  assert.equal(await runtime.groupProactivity.check({ ...target, messageId: 'om_other' }), 'source_recalled');

  const claims = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    runtime.groupProactivity.claim({ ...target, messageId: 'om_' + i }, 'delivery_' + i)));
  assert.equal(claims.filter(value => !value).length, 5);
  assert.equal(claims.filter(value => value === 'daily_limit').length, 3);
  const first = claims.findIndex(value => !value);
  assert.equal(await runtime.groupProactivity.claim({ ...target, messageId: 'om_' + first }, 'duplicate'), 'duplicate_candidate');
  const restarted = createGroupProactivity(runtime, { now: () => now });
  assert.equal(await restarted.check(target), 'daily_limit');
  now += 60_000;
  assert.equal(await restarted.check(target), null, 'Beijing date rolls over');
  await restarted.feedback(chatId, 'control', 'mute_today');
  assert.equal(await restarted.claim(target, 'delivery'), 'muted_today');
  now += 10 * 60_000;
  assert.equal(await restarted.check(target), 'candidate_expired');

  const configPath = join(home, 'config.json');
  runtime.proactivityConfigPath = configPath;
  await writeFile(configPath, JSON.stringify({ groups: { [chatId]: { proactivity: false } } }));
  assert.equal(await refreshGroupProactivity(runtime, chatId), false);
  assert.equal(participationEnabled(runtime, source), true);
  await writeFile(configPath, JSON.stringify({ groups: { [chatId]: { proactivity: 'pilot-v2' } } }));
  assert.equal(await restarted.check(target), 'pilot_epoch_changed');

  const store = createRequestStore(join(home, 'requests'));
  const sessionId = 'test-session';
  function admit(id, direct) {
    const deliveryPlan = { connector: 'feishu', sourceRouteId: 'bot-2',
      target: buildFeishuRequestDeliveryTarget({ ...source, messageId: id,
        ...(direct ? {} : target), ...(direct ? {} : { proactivityMessageId: id }) }) };
    return store.accept({ sessionId, requestId: id, text: 'Human input', deliveryPlan,
      options: { feishuConnectorAuthenticated: true, sourceDelivery: deliveryPlan,
        sourceContext: { connector: 'feishu', sender: source.sender, feishuResponseProtocolVersion: 1,
          feishuParticipation: 'ambient', feishuProcessingReaction: direct,
          feishuProactivity: { epoch: pilot, direct } } } });
  }
  const { record: passive } = await admit('om_passive', false);
  assert.equal(passive.deliveries.length, 0);
  await assert.rejects(publishFeishuResponse(passive, { text: 'unsafe fallback' }, { store }), /native final decision/);
  await publishNativeFeishuResponses(passive, [{
    type: 'message', role: 'assistant', seq: 1, phase: 'final_answer', timestamp: createTime,
    content: '<private>feishu-response:{"proactivityAction":"verify_then_reply"}</private>上一轮的数据在群文件中。',
  }], { id: passive.runId, state: 'completed' }, { store });
  const saved = await store.get(passive.key);
  assert.equal(saved.deliveries.length, 1);
  assert.equal(saved.deliveries[0].proactivityAction, 'verify_then_reply');
  assert.equal(saved.deliveries[0].target.proactivityMessageId, 'om_passive');
  assert.equal(saved.feishuFinalTextReadyAt, new Date(createTime).toISOString());

  const parts = [];
  const delivery = saved.deliveries[0];
  const dispatch = async candidate => processSourceDeliveryOnce(runtime, {
    enrichSummaryWithChatMetadata: async (_, summary) => summary,
    requestRemoteLab: async (path, { body }) => {
      if (path.endsWith('/claim')) return { response: { ok: true }, json: { claim: { delivery: candidate, leaseId: 'lease' } } };
      parts.push([path, body]);
      return { response: { ok: true }, json: { delivery: candidate } };
    },
    sendFeishuText: async (_, summary, text, id) => {
      parts.push([id, { summary, text }]);
      return { message_id: 'om_published' };
    },
  });
  // Recover the pending candidate across an off/on cycle and verify the
  // actual worker resolves it without calling the Feishu send path.
  await dispatch(delivery);
  assert.equal(parts.length, 1);
  assert.match(parts[0][0], /\/resolve$/);
  assert.equal(parts[0][1].reason, 'pilot_epoch_changed');

  // Exercise the command, admission and outbound gates together. The command
  // acknowledgement is a local response, not another candidate to suppress.
  now = createTime + 2 * 86400000; // Fresh quota day independent of the earlier tests.
  const mutedTarget = { ...target, proactivityTime: String(now - 1000), tenantKey: 'tenant', proactivityEpoch: 'pilot-v2' };
  const controls = [];
  const receive = (messageText, extra = {}) => handleMessage(runtime, {
    ...source, tenantKey: 'tenant', messageId: 'om_' + messageText, messageText,
    createTime: String(now), ...extra,
  }, 'im.message.receive_v1', {
    ...helpers,
    queueFeishuReply: async (_, command, text) => {
      assert.equal(command.proactivityEpoch, undefined);
      controls.push(text);
      return { message_id: 'control' };
    },
    submitFeishuFeedback: async () => assert.fail('no additional model turn for a pilot control'),
  });
  // In-flight generation can finish after /mute, including during a provider read.
  assert.equal(await restarted.check(mutedTarget), null);
  await receive('/mute');
  assert.match(controls[0], /已静默/);
  assert.equal(await restarted.claim(mutedTarget, 'late'), 'conversation_muted');
  const afterRestart = createGroupProactivity({ ...runtime, feishuConversationSettingsStores: undefined }, { now: () => now });
  assert.equal(await afterRestart.check(mutedTarget), 'conversation_muted');
  assert.equal(await afterRestart.check({ ...mutedTarget, proactivityThreadId: 'sibling' }), null);
  parts.length = 0;
  await dispatch({ ...delivery, target: mutedTarget });
  assert.deepEqual(parts.map(([, body]) => body.reason), ['conversation_muted']);
  const beforeMute = accepted.length;
  for (const mentions of [[], [{ openId: 'other' }], [{ openId: 'all' }]]) {
    assert.equal((await receive('ordinary', { mentions })).ignored, true);
  }
  assert.equal(accepted.length, beforeMute);
  await receive('direct', { mentions: [{ openId: 'index' }] });
  assert.equal(accepted.at(-1).proactivityDirect, true);
  assert.equal((await receive('still muted')).ignored, true);
  await receive('/thread\n\nexplicit task');
  assert.equal(accepted.at(-1).proactivityDirect, true);
  assert.equal(accepted.length, beforeMute + 2);
  assert.equal((await receive('again')).ignored, true);
  await receive('sibling', { threadId: 'sibling' });
  assert.equal(accepted.at(-1).proactivityDirect, false);
  await receive('/mute', { threadId: 'sibling' });
  assert.equal(await afterRestart.check({ ...mutedTarget, proactivityThreadId: 'sibling' }), 'conversation_muted');
  now += 2000;
  await receive('/unmute');
  assert.match(controls.at(-1), /已恢复/);
  assert.equal((await receive('delayed', { createTime: String(now - 1) })).ignored, true);
  assert.equal(await afterRestart.check(mutedTarget), 'before_unmute');
  assert.equal(await afterRestart.claim(mutedTarget, 'delayed'), 'before_unmute');
  assert.equal((await receive('thread remains muted', { threadId: 'sibling' })).ignored, true);
  now += 100;
  await receive('fresh', { tenantKey: '', sender: { ...source.sender, tenantKey: 'tenant' } });
  assert.equal(buildFeishuRequestDeliveryTarget(accepted.at(-1)).tenantKey, 'tenant');
  assert.equal(accepted.at(-1).messageText, 'fresh');
  const fresh = { ...mutedTarget, messageId: 'om_fresh', proactivityTime: String(now) };
  assert.equal(await afterRestart.check(fresh), null);
  assert.equal(await afterRestart.claim(fresh, 'fresh-send'), undefined);

  const { record: direct } = await admit('om_direct_reply', true);
  assert.equal(direct.deliveries[0].processingState, 'active');
  await assert.rejects(publishFeishuResponse(direct, { text: '', noTextReason: 'skip' }, { store }), /requires an answer/);
  await publishFeishuResponse(direct, { text: '已核对。' }, { store, providerMessageId: 'final-direct' });
  assert.equal((await store.get(direct.key)).deliveries.filter(item => item.kind === 'content').length, 1);

  const { record: silent } = await admit('om_silent', false);
  await publishFeishuResponse(silent, { text: '', proactivityAction: 'silent', noTextReason: '已有答案' },
    { store, providerMessageId: 'final-silent' });
  assert.equal((await store.get(silent.key)).deliveries.length, 0);
  console.log('Feishu group proactivity inputs, outbox, quota, feedback and rollback passed');
} finally {
  await rm(home, { recursive: true, force: true });
}
