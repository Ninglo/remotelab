import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeSharedQaReply, isFeishuGuestQaMessage, normalizeFeishuGuestQa, replyToFeishuGuestQa } from '../connectors/feishu/guest-qa.mjs';
import { initializeInbox, isAllowedByPolicy, isAllowedCardAction } from '../scripts/feishu-connector.mjs';

const date = '2026-12-01T02:00:00.000Z';
const guestQa = normalizeFeishuGuestQa({ chatId: 'oc_target', enabledAt: date }, 'whitelist');
assert.equal(normalizeFeishuGuestQa(undefined, 'roles'), null);
assert.throws(() => normalizeFeishuGuestQa({ chatId: 'oc_target', enabledAt: date }, 'roles'));
assert.throws(() => normalizeFeishuGuestQa({ chatId: '*', enabledAt: date }, 'whitelist'));
const deliveries = [];
let rejectReply = false;
const runtime = {
  config: { appId: 'cli_bot', accessPolicy: { mode: 'whitelist', guestQa, allowedSendersPath: new URL('./fixtures/guest-qa-no-whitelist.json', import.meta.url), allowedSenders: { tenantKeys: ['employee'] } } },
  botIdentity: { openId: 'ou_bot' },
  appClient: { im: { v1: { message: { reply: async data => {
    deliveries.push(data);
    return rejectReply ? { code: 230001 } : { code: 0, data: { message_id: 'om_answer' } };
  } } } } },
};
const entry = { raw: {}, sourceLabel: 'im.message.receive_v1', summary: {
  appId: 'cli_bot', chatType: 'group', chatId: 'oc_target', messageId: 'om_question',
  messageType: 'text', createTime: String(Date.parse(date) + 1), mentions: [{ openId: 'ou_bot' }],
  sender: { senderType: 'user', openId: 'ou_guest', tenantKey: 'foreign' },
  groupAnnouncement: 'private canary', conversationContext: { history: 'private history' },
  messageText: '@_user_1  2+2 等于几？',
} };
assert.equal(isFeishuGuestQaMessage(runtime, entry), true);
assert.equal(await isAllowedByPolicy(runtime.config.accessPolicy, entry.summary), false, 'Guest does not enter general executor');
assert.equal(await isAllowedByPolicy(runtime.config.accessPolicy, { ...entry.summary, sender: { ...entry.summary.sender, tenantKey: 'employee' } }), true);
assert.equal(await isAllowedCardAction(runtime.config, { operator: { open_id: 'ou_guest', tenant_key: 'foreign' } }, entry.summary), false);
for (const patch of [{ chatId: 'oc_other' }, { chatType: 'p2p' }, { mentions: [] }, { mentions: [{ name: 'Bot' }] },
  { appId: 'cli_other' }, { sender: { senderType: 'app', openId: 'ou_app' } }, { sender: { senderType: 'user' } },
  { createTime: String(Date.parse(date) - 1) }, { sourceKind: 'document_comment' }]) {
  assert.equal(isFeishuGuestQaMessage(runtime, { ...entry, summary: { ...entry.summary, ...patch } }), false);
}
assert.equal(isFeishuGuestQaMessage(runtime, { ...entry, raw: null }), false);
assert.equal(isFeishuGuestQaMessage(runtime, { ...entry, sourceLabel: 'replay' }), false);
assert.equal(isFeishuGuestQaMessage({ ...runtime, config: { ...runtime.config, accessPolicy: { mode: 'whitelist' } } }, entry), false);

let calls = 0;
const fakeModel = async (payload, options) => {
  calls++;
  assert.deepEqual(payload, { question: '2+2 等于几？' });
  assert.equal(options.waitForCapacity, false);
  return { text: '等于 4。' };
};
const pending = { ...entry };
const save = async fields => Object.assign(pending, fields);
rejectReply = true;
await assert.rejects(replyToFeishuGuestQa(runtime, pending, save, { runModel: fakeModel }));
rejectReply = false;
assert.deepEqual(await replyToFeishuGuestQa(runtime, pending, save, { runModel: fakeModel }), { guestQa: true, messageId: 'om_answer' });
assert.equal(calls, 1, 'Delivery retry does not call model again');
assert.deepEqual(deliveries[0], deliveries[1]);
assert.equal(deliveries[1].path.message_id, entry.summary.messageId);
assert.equal(deliveries[1].data.msg_type, 'text');
assert.deepEqual(JSON.parse(deliveries[1].data.content), { text: '等于 4。' });
await replyToFeishuGuestQa(runtime, { ...entry, summary: { ...entry.summary, messageType: 'merge_forward' } }, save, { runModel: fakeModel });
assert.equal(calls, 1, 'Attachments and merged forwards never reach the model');
await replyToFeishuGuestQa(runtime, entry, save, { runModel: async () => { throw Error('Synthetic provider failure'); } });
assert.match(JSON.parse(deliveries.at(-1).data.content).text, /问答暂时不可用/);
assert.throws(() => normalizeFeishuGuestQa({ chatId: 'oc_target', enabledAt: date, mode: 'unknown' }, 'whitelist'));
assert.equal(decodeSharedQaReply('{"reply":false}'), '');
assert.throws(() => decodeSharedQaReply('{"reply":true,"text":""}'));

const root = await mkdtemp(join(tmpdir(), 'feishu-shared-qa-'));
try {
  const shared = { ...runtime, config: { ...runtime.config, storageDir: root,
    accessPolicy: { ...runtime.config.accessPolicy, guestQa: { ...guestQa, mode: 'all_members' } } },
  storagePaths: { eventsLogPath: join(root, 'events.jsonl'), knownSendersPath: join(root, 'senders.json') } };
  const seen = [];
  const inbox = initializeInbox(shared, { runGuestQaModel: async (payload, options) => {
    seen.push(payload);
    const isChat = payload.question === '大家早上好';
    return { text: options.decode(JSON.stringify(isChat ? { reply: false } : { reply: true, text: '等于 4。' })) };
  } });
  const direct = { ...entry.summary, mentions: [], messageText: '2+2 等于几？' };
  const submit = async (id, sender, fields, envelope = {}) => {
    const accepted = await inbox.accept(id, { ...entry, summary: { ...direct, messageId: id,
      sender: { ...direct.sender, ...sender }, ...fields }, ...envelope });
    await inbox.tick(); await inbox.idle();
    return (await inbox.store.get(accepted.key)).receipt;
  };
  const first = deliveries.length;
  const answers = [await submit('om_employee', { tenantKey: 'employee' }), await submit('om_guest', {}),
    await submit('om_tenantless', { tenantKey: '' })];
  for (const receipt of answers) assert.deepEqual(receipt, { guestQa: true, messageId: 'om_answer' });
  assert.deepEqual(seen, Array(3).fill({ question: '2+2 等于几？', mentionedBot: false, mentionedOther: false }));
  for (const req of deliveries.slice(first)) assert.equal(req.data.reply_in_thread, true);
  assert.deepEqual(deliveries.slice(first).map(req => req.path.message_id), ['om_employee', 'om_guest', 'om_tenantless']);
  assert.deepEqual(await submit('om_smalltalk', {}, { messageText: '大家早上好' }), { guestQa: true, ignored: true });
  for (const [id, patch] of [['om_private', { chatType: 'p2p' }], ['om_other', { chatId: 'oc_other' }],
    ['om_missing', { sender: { senderType: 'user' } }], ['om_bot', { sender: { senderType: 'app', openId: 'ou_bot' } }]]) {
    assert.deepEqual(await submit(id, {}, patch), { blocked: true });
  }
  assert.deepEqual(await submit('om_stale', { tenantKey: 'employee' }, { createTime: '0' }), { blocked: true });
  assert.deepEqual(await submit('om_replay', { tenantKey: 'employee' }, {}, { sourceLabel: 'replay', raw: null }), { blocked: true });
  assert.deepEqual(await submit('om_image', {}, { messageType: 'image' }), { guestQa: true, ignored: true });
  assert.equal(seen.length, 4);
  assert.equal(deliveries.length, first + 3);
} finally {
  await rm(root, { recursive: true, force: true });
}
console.log('Feishu guest and shared Q&A: inbox parity, routing scope, input isolation and reply retry passed');
