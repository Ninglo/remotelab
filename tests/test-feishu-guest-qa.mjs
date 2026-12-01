import assert from 'node:assert/strict';
import { isFeishuGuestQaMessage, normalizeFeishuGuestQa, replyToFeishuGuestQa } from '../connectors/feishu/guest-qa.mjs';
import { isAllowedByPolicy, isAllowedCardAction } from '../scripts/feishu-connector.mjs';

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
console.log('Feishu guest Q&A scope, input isolation and reply retry passed');
