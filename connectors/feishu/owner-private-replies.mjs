import { readFeishuEvents } from '../../lib/feishu-event-log.mjs';

const replyPath = /^\/open-apis\/im\/v1\/(?:messages)\/(om_[a-z\d]+)\/reply$/i;
const createReactionPath = /^\/open-apis\/im\/v1\/messages\/(om_[a-z\d]+)\/reactions$/i;
const deleteReactionPath = /^\/open-apis\/im\/v1\/messages\/(om_[a-z\d]+)\/reactions\/([^/]+)$/i;
const feishuHost = 'https://open.feishu.cn';
export const OWNER_PRIVATE_RECEIPT_EMOJI = 'Get';
const connectorPostPaths = new Set([
  '/open-apis/auth/v3/tenant_access_token/internal',
  '/open-apis/auth/v3/app_access_token/internal',
  '/open-apis/im/v1/files',
  '/open-apis/im/v1/images',
]);

export function isOwnerPrivateMessage(summary, owner) {
  const sender = summary?.sender;
  return ['p2p', 'private'].includes(summary?.chatType)
    && sender?.senderType === 'user'
    && (sender.tenantKey || summary.tenantKey) === owner.tenantKey
    && (sender.userId === owner.userId
      || (!!owner.unionId && sender.unionId === owner.unionId)
      || (!!owner.openId && sender.openId === owner.openId))
    && /^om_[a-z\d]+$/i.test(summary?.messageId || '');
}

export function restrictToOwnerPrivateReplies(transport, owner, eventsLogPath, {
  readEvents = readFeishuEvents,
  ownsReceipt = async () => false,
} = {}) {
  return {
    async request(options) {
      const url = new URL(options.url, feishuHost);
      const method = String(options.method || 'GET').toUpperCase();
      if (url.origin === feishuHost
          && (method === 'GET' || (method === 'POST' && connectorPostPaths.has(url.pathname)))) {
        return transport.request(options);
      }
      const post = url.origin === feishuHost && method === 'POST';
      const removal = url.origin === feishuHost && method === 'DELETE'
        ? url.pathname.match(deleteReactionPath) : null;
      const creation = post && options.data?.reaction_type?.emoji_type === OWNER_PRIVATE_RECEIPT_EMOJI
        ? url.pathname.match(createReactionPath) : null;
      const messageId = (post ? url.pathname.match(replyPath)?.[1] : null)
        || creation?.[1] || removal?.[1];
      if (messageId) {
        for await (const record of readEvents(eventsLogPath, { days: 30, since: Date.now() - 30 * 86400_000 })) {
          if (record.allowed === true && record.sourceLabel === 'im.message.receive_v1'
              && record.summary?.messageId === messageId && isOwnerPrivateMessage(record.summary, owner)) {
            if (!removal || await ownsReceipt(messageId, removal[2])) return transport.request(options);
            break;
          }
        }
      }
      throw new Error('Security Index Feishu only replies to verified owner messages.');
    },
  };
}
