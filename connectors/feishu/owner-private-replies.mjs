import { readFeishuEvents } from '../../lib/feishu-event-log.mjs';

const replyPath = /^\/open-apis\/im\/v1\/(?:messages)\/(om_[a-z\d]+)\/reply$/i;
const feishuHost = 'https://open.feishu.cn';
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

export function restrictToOwnerPrivateReplies(transport, owner, eventsLogPath, readEvents = readFeishuEvents) {
  return {
    async request(options) {
      const url = new URL(options.url, feishuHost);
      const method = String(options.method || 'GET').toUpperCase();
      if (url.origin === feishuHost
          && (method === 'GET' || (method === 'POST' && connectorPostPaths.has(url.pathname)))) {
        return transport.request(options);
      }
      const messageId = url.origin === feishuHost && method === 'POST'
        ? url.pathname.match(replyPath)?.[1] : null;
      if (messageId) {
        for await (const record of readEvents(eventsLogPath, { days: 30, since: Date.now() - 30 * 86400_000 })) {
          if (record.allowed === true && record.sourceLabel === 'im.message.receive_v1'
              && record.summary?.messageId === messageId && isOwnerPrivateMessage(record.summary, owner)) {
            return transport.request(options);
          }
        }
      }
      throw new Error('Security Index Feishu only replies to verified owner messages.');
    },
  };
}
