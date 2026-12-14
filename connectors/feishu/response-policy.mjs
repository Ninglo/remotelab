import { buildFeishuTopicId, isFeishuTopicGroup, normalizeFeishuMode, trimString } from './index.mjs';
import { automaticReplyBlock } from './conversation-settings.mjs';
import { requiresFeishuGroupMention, resolveFeishuGroupSettings } from './group-settings.mjs';
import { findFeishuThreadSessionBinding } from './session-flow.mjs';

function normalizeGroupResponseMode(value) {
  const mode = trimString(value).toLowerCase();
  if (!['all', 'mention_only'].includes(mode)) {
    throw new Error(`Unsupported responsePolicy.group: ${value}`);
  }
  return mode;
}

export function normalizeFeishuResponsePolicy(value = {}) {
  return { group: normalizeGroupResponseMode(value?.group ?? 'mention_only') };
}

export async function resolveFeishuBotIdentity(runtime) {
  const response = await runtime.appClient.request({ url: '/open-apis/bot/v3/info', method: 'GET' });
  const bot = response?.bot || response?.data?.bot || {};
  const identity = {
    openId: trimString(bot.open_id || bot.openId),
    userId: trimString(bot.user_id || bot.userId),
    unionId: trimString(bot.union_id || bot.unionId),
  };
  if (!Object.values(identity).some(Boolean)) {
    throw new Error('Feishu Bot identity response did not include an ID');
  }
  return identity;
}

export function isFeishuBotSender(summary) {
  return ['app', 'bot'].includes(trimString(summary?.sender?.senderType).toLowerCase());
}

export function isFeishuSelfSender(runtime, summary) {
  const sender = summary?.sender || {};
  return ['openId', 'userId', 'unionId'].some(key => (
    trimString(runtime?.botIdentity?.[key]) && trimString(sender[key]) === trimString(runtime.botIdentity[key])
  )) || Boolean(trimString(runtime?.config?.appId) && (
    sender.appId === runtime.config.appId || sender.openId === runtime.config.appId
  ));
}

export function mentionsFeishuBot(runtime, summary) {
  const identity = runtime?.botIdentity || {};
  // Match IDs by namespace; names, stale flags, thread bindings and @all are not mentions of this Bot.
  return (Array.isArray(summary?.mentions) ? summary.mentions : []).some((mention) => (
    ['openId', 'userId', 'unionId'].some((key) => (
      trimString(identity[key]) && trimString(mention?.[key]) === trimString(identity[key])
    ))
  ));
}

export function missingRequiredFeishuMention(runtime, summary) {
  return requiresFeishuGroupMention(runtime.config, summary) && !mentionsFeishuBot(runtime, summary);
}

export async function shouldRouteFeishuMessageToRemoteLab(runtime, summary, { explicitCommand = false } = {}) {
  if (isFeishuSelfSender(runtime, summary)) return false;
  const mentioned = mentionsFeishuBot(runtime, summary);
  if (!mentioned && requiresFeishuGroupMention(runtime.config, summary)) return false;
  // Bot handoffs always need an explicit mention, even in private chats or group=all.
  if (isFeishuBotSender(summary)) return mentioned;
  // Explicit conversation mute also applies to native topic groups.
  if (!mentioned && !explicitCommand && await automaticReplyBlock(runtime, summary)) return false;
  if (summary.proactivityEpoch) return true;
  if (isFeishuTopicGroup(summary)) return true;
  if (mentioned || explicitCommand) return true;
  const modes = [summary?.chatType, summary?.chatMode, summary?.groupMessageType,
    summary?.conversationKind].map(normalizeFeishuMode);
  if (modes.includes('p2p') || modes.includes('private')) return true;
  if (!modes.some(mode => ['group', 'topic', 'thread'].includes(mode)) && !buildFeishuTopicId(summary)) return true;
  // New groups use the configured default; explicit per-group policies and
  // durable conversation mute/participation controls still take precedence.
  if (resolveFeishuGroupSettings(runtime.config, summary).responseMode === 'all') return true;
  return Boolean(await findFeishuThreadSessionBinding(runtime, summary));
}
