import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OWNER_PRIVATE_RECEIPT_EMOJI, restrictToOwnerPrivateReplies } from '../connectors/feishu/owner-private-replies.mjs';
import { createFeishuReadReactionStore } from '../connectors/feishu/read-reactions.mjs';
import { addProcessingReaction, processSourceDeliveryOnce } from '../scripts/feishu-connector.mjs';

const root = await mkdtemp(join(tmpdir(), 'feishu-owner-receipt-'));
try {
  const owner = { userId: 'owner', tenantKey: 'tenant' };
  const summary = {
    chatId: 'chat_owner', chatType: 'p2p', conversationKind: 'main', messageId: 'om_owner',
    sender: { ...owner, senderType: 'user' },
  };
  const readReactionStore = createFeishuReadReactionStore(root);
  const event = { sourceLabel: 'im.message.receive_v1', allowed: true, summary };
  const readEvents = async function* () {
    yield event;
    yield { ...event, summary: { ...summary, messageId: 'om_someoneelse', sender: { ...summary.sender, userId: 'other' } } };
    yield { ...event, summary: { ...summary, messageId: 'om_group', chatType: 'group' } };
    yield { ...event, allowed: false, summary: { ...summary, messageId: 'om_blocked' } };
  };
  const events = [];
  const create = Promise.withResolvers();
  const createStarted = Promise.withResolvers();
  const transport = restrictToOwnerPrivateReplies({
    async request(options) {
      if (options.url.endsWith('/reply')) return { message_id: 'om_textreply' };
      events.push(options.method);
      if (options.method === 'POST') {
        createStarted.resolve();
        return create.promise;
      }
      return { code: 0 };
    },
  }, owner, '', { readEvents, ownsReceipt: readReactionStore.ownsReceipt });
  const url = messageId => `https://open.feishu.cn/open-apis/im/v1/messages/${messageId}`;
  const add = (messageId, emojiType) => transport.request({
    url: `${url(messageId)}/reactions`, method: 'POST', data: { reaction_type: { emoji_type: emojiType } },
  });
  const remove = (messageId, reactionId) => transport.request({
    url: `${url(messageId)}/reactions/${encodeURIComponent(reactionId)}`, method: 'DELETE',
  });

  for (const messageId of ['om_someoneelse', 'om_group', 'om_blocked', 'om_unknown']) {
    await assert.rejects(add(messageId, OWNER_PRIVATE_RECEIPT_EMOJI), /only replies to verified owner/);
  }
  await assert.rejects(add(summary.messageId, 'THANKS'), /only replies to verified owner/);
  await assert.rejects(remove(summary.messageId, 'unknown_reaction'), /only replies to verified owner/);
  assert.deepEqual(events, []);
  assert.equal((await transport.request({ url: `${url(summary.messageId)}/reply`, method: 'POST' })).message_id, 'om_textreply');

  const runtime = {
    config: { sourceRouteId: 'owner-bot', ownerPrivateReplies: owner, storageDir: root },
    readReactionStore,
    appClient: { im: { v1: { messageReaction: {
      create: ({ path, data }) => add(path.message_id, data.reaction_type.emoji_type),
    } } } },
  };
  const pendingReaction = addProcessingReaction(runtime, summary, OWNER_PRIVATE_RECEIPT_EMOJI, { track: true });
  await createStarted.promise;
  function publish(surfaceKind, onSend) {
    return processSourceDeliveryOnce(runtime, {
      requestRemoteLab: async path => ({
        response: { ok: true },
        json: path === '/api/source-deliveries/claim' ? { claim: {
          leaseId: `lease_${surfaceKind}`,
          delivery: {
            id: `owner_${surfaceKind}`, kind: 'content', surfaceKind, target: summary, text: surfaceKind,
          },
        } } : { delivery: { state: 'delivered' } },
      }),
      sendFeishuText: async () => {
        events.push(surfaceKind);
        onSend?.();
        return { message_id: 'om_textreply' };
      },
      removeProcessingReaction: (_runtime, messageId, reactionId) => remove(messageId, reactionId),
    });
  }
  await publish('opening');
  const finalSent = Promise.withResolvers();
  const pendingFinal = publish('final', finalSent.resolve);
  await finalSent.promise;
  assert.deepEqual(events, ['POST', 'opening', 'final']);
  create.resolve({ code: 0, data: { reaction_id: 'reaction/owned' } });
  await pendingReaction;
  assert.equal((await pendingFinal).state, 'delivered');
  assert.deepEqual(events, ['POST', 'opening', 'final', 'DELETE']);
  await addProcessingReaction(runtime, summary, OWNER_PRIVATE_RECEIPT_EMOJI, { track: true });
  assert.deepEqual(events, ['POST', 'opening', 'final', 'DELETE'], 'same-message retries do not resurrect the receipt');
} finally {
  await rm(root, { recursive: true, force: true });
}
console.log('Feishu owner-only private receipt passed');
