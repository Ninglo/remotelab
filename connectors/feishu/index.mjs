/**
 * Feishu connector definition and protocol helpers.
 *
 * Keep Feishu/Lark message normalization and outbound content rendering here.
 * Runtime launchers such as scripts/feishu-connector.mjs should own process
 * lifecycle and config loading only.
 */

import { createHash } from 'crypto';
import { FEISHU_CONFIRMED_REACTION_LABELS, FEISHU_REACTION_CATALOG } from '../../lib/feishu-reaction-catalog.mjs';

import { stripHiddenBlocks } from '../../lib/reply-selection.mjs';
import {
  buildFeishuIngestionState,
  buildFeishuSourceReference,
  extractFeishuImageKeysFromContent,
  extractFeishuResourcesFromContent,
  getSummaryFeishuImageKeys,
  getSummaryFeishuResources,
} from './inbound-envelope.mjs';
import { buildFeishuMathDocument } from './math-renderer.mjs';
import { feishuParticipantLabel } from './participant-attribution.mjs';

export {
  extractFeishuImageKeysFromContent,
  extractFeishuResourcesFromContent,
  getSummaryFeishuImageKeys,
  getSummaryFeishuResources,
};

export const FEISHU_CONNECTOR_ID = 'feishu';
export const FEISHU_CONNECTOR_NAME = 'Feishu';
export const LARK_CONNECTOR_NAME = 'Lark';

export const LEGACY_DEFAULT_FEISHU_SESSION_SYSTEM_PROMPT = [
  'You are replying as a Feishu bot powered by RemoteLab on the user\'s own machine.',
  'For each assistant turn, output exactly the plain-text message to send back to Feishu.',
  'Keep replies concise, helpful, and natural.',
  'Match the user\'s language when practical.',
  'In group chats, prefer silence by default: if the message is mainly human-to-human chatter, laughter, status updates, side remarks, or is not clearly asking for you, output an empty string.',
  'Reply when you are directly addressed, clearly asked for help or information, asked to take an action, or when a short reply is genuinely useful.',
  'If the chat asks you to speak less or not reply to every message, treat that as an active local rule until someone clearly changes it.',
  'If you are unsure whether to reply, choose silence and output an empty string. An empty string means no Feishu message should be sent.',
  'Do not mention hidden connector, session, or run internals unless the user explicitly asks.',
].join('\n');

export const DEFAULT_FEISHU_SESSION_SYSTEM_PROMPT = [
  'You are interacting through a Feishu or Lark bot on the user\'s own machine.',
  'Keep connector-specific overrides minimal and only describe constraints not already owned by RemoteLab backend prompt logic.',
].join('\n');

export const MAX_FEISHU_TEXT_LENGTH = 5000;
export const MAX_INBOUND_LOG_PREVIEW_LENGTH = 240;

const FEISHU_CODE_BLOCK_LANGUAGES = new Set([
  'BASH',
  'C',
  'CPP',
  'GO',
  'HTML',
  'JAVA',
  'JAVASCRIPT',
  'JSON',
  'KOTLIN',
  'PHP',
  'PYTHON',
  'RUBY',
  'RUST',
  'SHELL',
  'SQL',
  'SWIFT',
  'THRIFT',
  'TYPESCRIPT',
  'XML',
  'YAML',
]);
const FEISHU_CODE_BLOCK_LANGUAGE_ALIASES = new Map([
  ['C++', 'CPP'],
  ['JS', 'JAVASCRIPT'],
  ['PY', 'PYTHON'],
  ['SH', 'SHELL'],
  ['TS', 'TYPESCRIPT'],
  ['YML', 'YAML'],
  ['ZSH', 'SHELL'],
]);

export function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function isFeishuDocumentCommentSummary(summary) {
  return trimString(summary?.sourceKind) === 'document_comment'
    || (
      (trimString(summary?.messageType) === 'comment'
        || trimString(summary?.conversationKind) === 'document_comment')
      && Boolean(trimString(summary?.fileToken))
      && Boolean(trimString(summary?.commentId))
    );
}

export function parseTextPreview(rawContent) {
  const content = trimString(rawContent);
  if (!content) return '';
  try {
    const parsed = JSON.parse(content);
    if (typeof parsed?.text === 'string') {
      return parsed.text;
    }
  } catch {}
  return '';
}

export function parseMessageContent(rawContent) {
  const content = trimString(rawContent);
  if (!content) return null;
  try {
    const parsed = JSON.parse(content);
    if (parsed && typeof parsed === 'object') {
      return parsed;
    }
  } catch {}
  return null;
}

export function truncateLogPreview(value, maxLength = MAX_INBOUND_LOG_PREVIEW_LENGTH) {
  const normalized = trimString(value).replace(/\s+/g, ' ');
  if (!normalized) return '';
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}...`;
}

function collectStructuredText(value, fragments, seen, depth = 0) {
  if (depth > 5 || fragments.length >= 8 || value === null || value === undefined) {
    return;
  }
  if (typeof value === 'string') {
    const normalized = trimString(value);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      fragments.push(normalized);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStructuredText(item, fragments, seen, depth + 1);
      if (fragments.length >= 8) return;
    }
    return;
  }
  if (typeof value !== 'object') return;
  for (const key of ['title', 'text', 'name', 'label', 'content']) {
    if (!(key in value)) continue;
    collectStructuredText(value[key], fragments, seen, depth + 1);
    if (fragments.length >= 8) return;
  }
}

export function extractStructuredTextPreview(value) {
  const fragments = [];
  collectStructuredText(value, fragments, new Set());
  return truncateLogPreview(fragments.join(' '));
}

function selectPostContentVariant(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (Array.isArray(value.content)) return value;
  for (const key of ['zh_cn', 'en_us', 'ja_jp']) {
    const candidate = value[key];
    if (candidate && typeof candidate === 'object' && Array.isArray(candidate.content)) {
      return candidate;
    }
  }
  for (const candidate of Object.values(value)) {
    if (candidate && typeof candidate === 'object' && Array.isArray(candidate.content)) {
      return candidate;
    }
  }
  return null;
}

function renderPostElementText(element) {
  if (typeof element === 'string') return element;
  if (!element || typeof element !== 'object') return '';
  const tag = trimString(element.tag).toLowerCase();
  if (tag === 'at') {
    const name = trimString(element.user_name || element.name || element.text);
    const userId = trimString(element.user_id);
    return name ? `@${name.replace(/^@+/, '')}` : (userId ? `@${userId.replace(/^@+/, '')}` : '');
  }
  if (tag === 'a') {
    const text = typeof element.text === 'string' ? element.text : '';
    const href = trimString(element.href || element.url);
    if (!href) return text;
    return text && text !== href ? `${text} (${href})` : href;
  }
  if (['text', 'md'].includes(tag)) {
    return typeof element.text === 'string' ? element.text : '';
  }
  if (tag === 'img' || tag === 'image') return '[image]';
  if (tag === 'media') return '[media]';
  if (tag === 'file') {
    const fileName = trimString(element.file_name || element.name);
    return fileName ? `[file: ${fileName}]` : '[file]';
  }
  return typeof element.text === 'string' ? element.text : '';
}

export function extractPostMessageText(parsedContent, { skipLeadingImages = false } = {}) {
  const variant = selectPostContentVariant(parsedContent);
  if (!variant) return extractStructuredTextPreview(parsedContent);

  const lines = [];
  const title = trimString(variant.title);
  if (title) lines.push(title);

  for (const block of variant.content) {
    const elements = Array.isArray(block) ? block : [block];
    let start = 0;
    if (skipLeadingImages && !lines.length) {
      while (start < elements.length && (['img', 'image'].includes(elements[start]?.tag)
        || !renderPostElementText(elements[start]).trim())) start++;
    }
    const line = elements.slice(start).map(renderPostElementText).join('').trimEnd();
    if (line.trim()) {
      lines.push(line);
    }
  }
  return lines.join('\n').trim();
}

export function contentKeyPreview(parsedContent) {
  if (!parsedContent || Array.isArray(parsedContent) || typeof parsedContent !== 'object') {
    return [];
  }
  return Object.keys(parsedContent).filter(Boolean).slice(0, 6);
}

export function summarizeMessageContent(messageType, rawContent) {
  const normalizedType = trimString(messageType).toLowerCase();
  const parsedContent = parseMessageContent(rawContent);
  const resources = extractFeishuResourcesFromContent(parsedContent, normalizedType);
  const imageKeys = resources
    .filter((resource) => resource.resourceType === 'image')
    .map((resource) => resource.fileKey);
  let messageText = '';
  let textPreview = '';

  if (normalizedType === 'text') {
    messageText = parseTextPreview(rawContent) || trimString(rawContent);
    textPreview = messageText;
  } else if (normalizedType === 'post') {
    messageText = extractPostMessageText(parsedContent);
    textPreview = truncateLogPreview(messageText || extractStructuredTextPreview(parsedContent));
  } else if (normalizedType === 'file') {
    textPreview = trimString(parsedContent?.file_name || parsedContent?.name);
  } else if (normalizedType === 'share_chat') {
    textPreview = trimString(parsedContent?.chat_name || parsedContent?.name || parsedContent?.chat_id);
  } else if (normalizedType === 'share_user') {
    textPreview = trimString(parsedContent?.user_name || parsedContent?.name || parsedContent?.user_id);
  } else if (normalizedType === 'location') {
    textPreview = trimString(parsedContent?.name || parsedContent?.title || parsedContent?.address);
  } else if (normalizedType === 'interactive') {
    textPreview = extractStructuredTextPreview(parsedContent);
  } else if (!['image', 'audio', 'media', 'sticker'].includes(normalizedType)) {
    textPreview = extractStructuredTextPreview(parsedContent);
  }

  const contentSummary = (() => {
    switch (normalizedType) {
      case 'text':
        return textPreview ? `Text message: ${truncateLogPreview(textPreview)}` : 'Text message';
      case 'image':
        return 'Image attachment';
      case 'file':
        return textPreview ? `File attachment: ${truncateLogPreview(textPreview)}` : 'File attachment';
      case 'audio':
        return 'Audio attachment';
      case 'media':
        return 'Media attachment';
      case 'sticker':
        return 'Sticker message';
      case 'post':
        return textPreview ? `Rich text post: ${truncateLogPreview(textPreview)}` : 'Rich text post';
      case 'share_chat':
        return textPreview ? `Shared chat: ${truncateLogPreview(textPreview)}` : 'Shared chat';
      case 'share_user':
        return textPreview ? `Shared contact: ${truncateLogPreview(textPreview)}` : 'Shared contact';
      case 'location':
        return textPreview ? `Location message: ${truncateLogPreview(textPreview)}` : 'Location message';
      case 'interactive':
        return textPreview ? `Interactive card: ${truncateLogPreview(textPreview)}` : 'Interactive card';
      default: {
        const typeLabel = normalizedType || 'unknown';
        const keys = contentKeyPreview(parsedContent);
        return keys.length
          ? `Feishu ${typeLabel} message reference (keys=${keys.join(',')})`
          : `Feishu ${typeLabel} message reference`;
      }
    }
  })();

  return {
    messageText,
    textPreview,
    contentSummary,
    contentKeys: contentKeyPreview(parsedContent),
    resources,
    imageKeys,
  };
}

export function summarizeFeishuEventForLog(summary) {
  return {
    eventId: summary?.eventId || '',
    eventType: summary?.eventType || '',
    chatId: summary?.chatId || '',
    chatType: summary?.chatType || '',
    groupMessageType: summary?.groupMessageType || '',
    chatMode: summary?.chatMode || '',
    messageId: summary?.messageId || '',
    messageType: summary?.messageType || '',
    rootId: summary?.rootId || '',
    threadId: summary?.threadId || '',
    senderOpenId: summary?.sender?.openId || '',
    mentionCount: Array.isArray(summary?.mentions) ? summary.mentions.length : 0,
    textPreview: truncateLogPreview(summary?.textPreview),
    contentSummary: truncateLogPreview(summary?.contentSummary),
    sourceKind: summary?.sourceKind || '',
    fileType: summary?.fileType || '',
    fileToken: summary?.fileToken || '',
    commentId: summary?.commentId || '',
    replyId: summary?.replyId || '',
    mentionedBot: summary?.mentionedBot === true,
  };
}

export function summarizeFeishuEvent(data) {
  const sender = data?.sender || {};
  const senderId = sender?.sender_id || {};
  const message = data?.message || {};
  const mentions = Array.isArray(message.mentions) ? message.mentions : [];
  const rawContent = typeof message.content === 'string' ? message.content : '';
  const normalizedContent = summarizeMessageContent(message.message_type || '', rawContent);
  return {
    eventId: data?.event_id || '',
    eventType: data?.event_type || '',
    tenantKey: data?.tenant_key || '',
    appId: data?.app_id || '',
    createTime: message.create_time || data?.create_time || '',
    updateTime: message.update_time || data?.update_time || '',
    sender: {
      openId: senderId?.open_id || '',
      userId: senderId?.user_id || '',
      unionId: senderId?.union_id || '',
      senderType: sender?.sender_type || '',
      tenantKey: sender?.tenant_key || '',
    },
    chatId: message.chat_id || '',
    chatType: message.chat_type || '',
    groupMessageType: message.group_message_type || data?.group_message_type || '',
    chatMode: message.chat_mode || data?.chat_mode || '',
    messageId: message.message_id || '',
    rootId: message.root_id || '',
    parentId: message.parent_id || '',
    threadId: message.thread_id || '',
    messageType: message.message_type || '',
    mentions: mentions.map((mention) => ({
      key: mention?.key || '',
      name: mention?.name || '',
      openId: mention?.id?.open_id || '',
      userId: mention?.id?.user_id || '',
      unionId: mention?.id?.union_id || '',
      tenantKey: mention?.tenant_key || '',
    })),
    messageText: normalizedContent.messageText,
    textPreview: normalizedContent.textPreview,
    contentSummary: normalizedContent.contentSummary,
    contentKeys: normalizedContent.contentKeys,
    resources: normalizedContent.resources,
    imageKeys: normalizedContent.imageKeys,
    rawContent,
  };
}

export function summarizeFeishuLegacyMessageEvent(data) {
  const messageType = data?.msg_type || data?.message_type || '';
  const rawContent = typeof data?.text === 'string' ? data.text : '';
  const normalizedContent = summarizeMessageContent(messageType, rawContent);
  return {
    eventId: data?.uuid || data?.event_id || '',
    eventType: 'message',
    tenantKey: data?.tenant_key || '',
    appId: data?.app_id || '',
    createTime: data?.ts || '',
    sender: {
      openId: data?.open_id || data?.sender?.open_id || '',
      userId: data?.employee_id || data?.sender?.employee_id || '',
      unionId: '',
      senderType: 'user',
      tenantKey: data?.tenant_key || '',
    },
    chatId: data?.open_chat_id || data?.chat_id || '',
    chatType: data?.chat_type || '',
    groupMessageType: data?.group_message_type || '',
    chatMode: data?.chat_mode || '',
    messageId: data?.open_message_id || data?.message_id || '',
    rootId: '',
    parentId: '',
    threadId: '',
    messageType,
    mentions: [],
    messageText: typeof data?.text_without_at_bot === 'string'
      ? data.text_without_at_bot
      : normalizedContent.messageText,
    textPreview: typeof data?.text_without_at_bot === 'string' ? data.text_without_at_bot : normalizedContent.textPreview,
    contentSummary: normalizedContent.contentSummary,
    contentKeys: normalizedContent.contentKeys,
    resources: normalizedContent.resources,
    imageKeys: normalizedContent.imageKeys,
    rawContent,
  };
}

export function sanitizeIdPart(value) {
  return String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9._:-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '') || 'unknown';
}

export function normalizeFeishuMode(value) {
  return trimString(value).toLowerCase().replace(/[_\s-]+/g, '_');
}

// Native chat mode is distinct from a thread reply in an ordinary group.
export function isFeishuTopicGroup(summary) {
  const mode = normalizeFeishuMode(summary?.chatMode);
  if (['group', 'topic'].includes(mode)) return mode === 'topic';
  // Stored reply targets also use chatMode=thread; that is not a group type.
  return normalizeFeishuMode(summary?.chatType) === 'topic'
    || ['thread', 'topic'].includes(normalizeFeishuMode(summary?.groupMessageType));
}

export function isFeishuTopicChat(summary) {
  const chatType = normalizeFeishuMode(summary?.chatType);
  const groupMessageType = normalizeFeishuMode(summary?.groupMessageType);
  const chatMode = normalizeFeishuMode(summary?.chatMode);
  return chatType === 'topic'
    || groupMessageType === 'thread'
    || groupMessageType === 'topic'
    || chatMode === 'thread'
    || chatMode === 'topic';
}

export function buildFeishuTopicId(summary) {
  const threadId = trimString(summary?.threadId);
  if (threadId) return threadId;

  const topicId = trimString(summary?.topicId);
  if (topicId) return topicId;

  if (isFeishuTopicChat(summary)) {
    return trimString(summary?.rootId) || trimString(summary?.parentId) || trimString(summary?.messageId);
  }

  return '';
}

export function shouldReplyInFeishuThread(summary) {
  return summary?.replyInThread === true || Boolean(buildFeishuTopicId(summary));
}

export function shouldReplyToFeishuMessage(summary) {
  if (!trimString(summary?.messageId)) return false;
  if (shouldReplyInFeishuThread(summary)) return true;
  if (['p2p', 'private'].includes(trimString(summary?.chatType).toLowerCase())) return false;
  return summary?.chatType === 'group' || summary?.chatMode === 'group'
    || summary?.conversationKind === 'main';
}

export function isFeishuTopicSummary(summary) {
  return Boolean(buildFeishuTopicId(summary));
}

export function buildFeishuConversationKind(summary) {
  if (isFeishuDocumentCommentSummary(summary)) return 'document_comment';
  return buildFeishuTopicId(summary) ? 'topic' : sanitizeIdPart(summary?.chatType || 'chat');
}

export function buildExternalTriggerId(summary) {
  if (isFeishuDocumentCommentSummary(summary)) {
    return `feishu:document_comment:${sanitizeIdPart(summary?.fileType || 'file')}:${sanitizeIdPart(summary?.fileToken)}:${sanitizeIdPart(summary?.commentId)}`;
  }
  const chatId = sanitizeIdPart(summary?.chatId || 'unknown_chat');
  const topicId = buildFeishuTopicId(summary);
  if (topicId) {
    return `feishu:topic:${chatId}:${sanitizeIdPart(topicId)}`;
  }
  return `feishu:${sanitizeIdPart(summary?.chatType || 'chat')}:${chatId}`;
}

export function buildFeishuConversationQueueKey(summary) {
  if (trimString(summary?.chatId)) {
    return buildExternalTriggerId(summary);
  }
  return `feishu:message:${sanitizeIdPart(summary?.messageId || 'unknown_message')}`;
}

export function buildRequestId(summary) {
  return `feishu:${sanitizeIdPart(summary?.messageId || `${Date.now()}`)}`;
}

export function buildReplyUuid(summary) {
  return `reply:${sanitizeIdPart(summary?.messageId || `${Date.now()}`).slice(0, 60)}`;
}

export function buildFeishuApiUuid(value, summary) {
  const seed = trimString(value) || buildReplyUuid(summary);
  const normalized = seed
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  // Use the stricter reply limit for all message keys. Hash the entire
  // seed above it so retries are stable and different parts stay distinct.
  if (normalized && normalized.length <= 50) {
    return normalized;
  }
  const digest = createHash('sha1').update(seed || `${Date.now()}`).digest('hex').slice(0, 32);
  return `rl_${digest}`;
}

export function buildSessionDescription(summary) {
  if (isFeishuDocumentCommentSummary(summary)) {
    return 'Inbound Feishu document comment';
  }
  if (buildFeishuTopicId(summary)) {
    return 'Inbound Feishu topic thread';
  }
  const chatType = trimString(summary?.chatType);
  return chatType ? `Inbound Feishu ${chatType} chat` : 'Inbound Feishu chat';
}

export function mentionDisplayName(mention) {
  const name = trimString(mention?.name);
  if (name) return name;
  const token = trimString(mention?.key).replace(/^@+/, '');
  return token || 'user';
}

export function renderMentionPreview(text, mentions) {
  let rendered = trimString(text);
  if (!rendered) return '';
  for (const mention of Array.isArray(mentions) ? mentions : []) {
    const token = trimString(mention?.key);
    if (!token) continue;
    rendered = rendered.split(token).join(`@${mentionDisplayName(mention)}`);
  }
  return rendered;
}

export function isSupportedRemoteLabInboundMessage(summary) {
  return Boolean(
    trimString(summary?.messageId)
    || trimString(summary?.messageType)
    || trimString(summary?.messageText || summary?.textPreview || summary?.contentSummary),
  );
}

export function buildRemoteLabMessage(summary) {
  const rawMessage = trimString(summary?.messageText) || trimString(summary?.textPreview);
  return renderMentionPreview(rawMessage, summary?.mentions) || rawMessage
    || trimString(summary?.contentSummary) || '[non-text or empty message]';
}

export function buildAttributedFeishuMessage(summary) {
  const message = buildRemoteLabMessage(summary);
  if (!['group', 'topic'].includes(trimString(summary?.chatType).toLowerCase())) return message;
  return `【飞书群消息｜发言人：${feishuParticipantLabel(summary?.sender)}】\n${message}`;
}

function buildFeishuSenderContext(summary) {
  const senderName = trimString(summary?.sender?.name || summary?.sender?.displayName);
  const senderEnglishName = trimString(summary?.sender?.englishName);
  const senderOpenId = trimString(summary?.sender?.openId);
  const senderUserId = trimString(summary?.sender?.userId);
  const senderUnionId = trimString(summary?.sender?.unionId);
  const senderType = trimString(summary?.sender?.senderType);
  const senderTenantKey = trimString(summary?.sender?.tenantKey);
  const tenantKey = trimString(summary?.tenantKey);
  if (!senderName && !senderEnglishName && !senderOpenId && !senderUserId && !senderUnionId && !senderType && !senderTenantKey) {
    return null;
  }
  return {
    ...(senderName ? { name: senderName } : {}),
    ...(senderEnglishName ? { englishName: senderEnglishName } : {}),
    ...(senderOpenId ? { openId: senderOpenId } : {}),
    ...(senderUserId ? { userId: senderUserId } : {}),
    ...(senderUnionId ? { unionId: senderUnionId } : {}),
    ...(senderType ? { senderType } : {}),
    ...(senderTenantKey ? { tenantKey: senderTenantKey } : {}),
    ...(tenantKey && senderTenantKey ? { isInternal: tenantKey === senderTenantKey } : {}),
  };
}

export function buildSessionSourceContext(summary) {
  if (isFeishuDocumentCommentSummary(summary)) {
    const context = {
      connector: FEISHU_CONNECTOR_ID,
      conversationKind: 'document_comment',
      fileType: trimString(summary?.fileType),
      fileToken: trimString(summary?.fileToken),
      commentId: trimString(summary?.commentId),
    };
    const sourceRouteId = trimString(summary?.sourceRouteId);
    if (sourceRouteId) context.sourceRouteId = sourceRouteId;
    const sender = buildFeishuSenderContext(summary);
    if (sender) context.sender = sender;
    return context;
  }
  const topicId = buildFeishuTopicId(summary);
  const context = {
    connector: FEISHU_CONNECTOR_ID,
    conversationKind: buildFeishuConversationKind(summary),
    chatType: trimString(summary?.chatType),
    chatId: trimString(summary?.chatId),
  };
  const sourceRouteId = trimString(summary?.sourceRouteId);
  if (sourceRouteId) context.sourceRouteId = sourceRouteId;
  const chatName = trimString(summary?.chatName);
  if (chatName) context.chatName = chatName;
  const groupMessageType = trimString(summary?.groupMessageType);
  if (groupMessageType) context.groupMessageType = groupMessageType;
  const chatMode = trimString(summary?.chatMode);
  if (chatMode) context.chatMode = chatMode;
  if (topicId) context.topicId = topicId;
  const threadId = trimString(summary?.threadId);
  if (threadId) context.threadId = threadId;
  const rootId = trimString(summary?.rootId);
  if (rootId) context.rootId = rootId;
  const sender = buildFeishuSenderContext(summary);
  if (sender) context.sender = sender;
  return context;
}

export function buildMessageSourceContext(summary) {
  if (isFeishuDocumentCommentSummary(summary)) {
    const context = {
      connector: FEISHU_CONNECTOR_ID,
      conversationKind: 'document_comment',
      messageId: trimString(summary?.messageId),
      fileType: trimString(summary?.fileType),
      fileToken: trimString(summary?.fileToken),
      commentId: trimString(summary?.commentId),
    };
    const sourceRouteId = trimString(summary?.sourceRouteId);
    if (sourceRouteId) context.sourceRouteId = sourceRouteId;
    const replyId = trimString(summary?.replyId);
    if (replyId) context.replyId = replyId;
    const contentSummary = trimString(summary?.contentSummary);
    if (contentSummary) context.contentSummary = contentSummary;
    const commentQuote = trimString(summary?.commentQuote);
    if (commentQuote) context.commentQuote = commentQuote;
    if (Array.isArray(summary?.commentThread)) {
      context.commentThread = summary.commentThread.map(entry => ({
        text: trimString(entry?.text), isCurrent: entry?.isCurrent === true,
      }));
    }
    return context;
  }
  const topicId = buildFeishuTopicId(summary);
  const resources = getSummaryFeishuResources(summary);
  const imageCount = resources.filter((resource) => resource.resourceType === 'image').length;
  const fileCount = resources.filter((resource) => resource.resourceType === 'file').length;
  const sourceReference = buildFeishuSourceReference(summary);
  const context = {
    connector: FEISHU_CONNECTOR_ID,
    messageId: trimString(summary?.messageId),
    messageType: trimString(summary?.messageType).toLowerCase(),
    chatType: trimString(summary?.chatType),
    chatId: trimString(summary?.chatId),
    ...(trimString(summary?.chatName) ? { chatName: trimString(summary.chatName) } : {}),
    conversationKind: buildFeishuConversationKind(summary),
    ingestion: buildFeishuIngestionState(summary),
  };
  const eventId = trimString(summary?.eventId);
  if (eventId) context.eventId = eventId;
  const createTime = trimString(summary?.createTime);
  if (createTime) context.createTime = createTime;
  const updateTime = trimString(summary?.updateTime);
  if (updateTime) context.updateTime = updateTime;
  const messageRevision = updateTime || createTime || eventId;
  if (messageRevision) context.messageRevision = messageRevision;
  const tenantKey = trimString(summary?.tenantKey);
  if (tenantKey) context.tenantKey = tenantKey;
  if (sourceReference) context.sourceReference = sourceReference;
  const sourceRouteId = trimString(summary?.sourceRouteId);
  if (sourceRouteId) context.sourceRouteId = sourceRouteId;
  if (topicId) context.topicId = topicId;
  const threadId = trimString(summary?.threadId);
  if (threadId) context.threadId = threadId;
  const rootId = trimString(summary?.rootId);
  if (rootId) context.rootId = rootId;
  const parentId = trimString(summary?.parentId);
  if (parentId) context.parentId = parentId;
  const groupMessageType = trimString(summary?.groupMessageType);
  if (groupMessageType) context.groupMessageType = groupMessageType;
  const chatMode = trimString(summary?.chatMode);
  if (chatMode) context.chatMode = chatMode;
  const sender = buildFeishuSenderContext(summary);
  if (sender) context.sender = sender;
  const mentions = (Array.isArray(summary?.mentions) ? summary.mentions : [])
    .map((mention) => {
      const name = mentionDisplayName(mention);
      const token = trimString(mention?.key);
      if (!name && !token) return null;
      return {
        ...(name ? { name } : {}),
        ...(token ? { token } : {}),
        ...(mention.openId || mention.id?.open_id ? { kind: 'feishu', subjectId: trimString(mention.openId || mention.id.open_id) } : {}),
      };
    })
    .filter(Boolean);
  if (mentions.length > 0) {
    context.mentions = mentions;
  }
  const contentSummary = trimString(summary?.contentSummary);
  if (contentSummary) {
    context.contentSummary = contentSummary;
  }
  if (resources.length > 0) {
    context.attachments = {
      ...(imageCount > 0 ? { imageCount } : {}),
      ...(fileCount > 0 ? { fileCount } : {}),
    };
  }
  if (summary?.groupAnnouncement) context.groupAnnouncement = summary.groupAnnouncement;
  if (Array.isArray(summary?.conversationContext?.messages)) {
    const messages = summary.conversationContext.messages
      .map((entry) => ({
        sender: trimString(entry?.sender),
        messageId: trimString(entry?.messageId),
        ...(entry.parentId ? { parentId: entry.parentId } : {}),
        ...(entry.rootId ? { rootId: entry.rootId } : {}),
        ...(entry.messageRevision ? { messageRevision: String(entry.messageRevision) } : {}),
        ...(typeof entry.edited === 'boolean' ? { edited: entry.edited } : {}),
        ...(entry.senderType ? { senderType: entry.senderType } : {}),
        ...(entry.authorRef ? { authorRef: entry.authorRef } : {}),
        time: trimString(entry?.time),
        text: trimString(entry?.text),
      }))
      .filter((entry) => entry.sender && entry.time && entry.text);
    if (messages.length > 0 || summary.conversationContext.truncated || summary.conversationContext.error) {
      context.conversationContext = {
        messages,
        ...(summary.conversationContext.coverage ? { coverage: summary.conversationContext.coverage } : {}),
        ...(summary.conversationContext.error ? { error: summary.conversationContext.error } : {}),
        ...(summary.conversationContext.truncated === true ? { truncated: true } : {}),
      };
    }
  }
  if (Array.isArray(summary?.linkedProjectContext?.messages)) {
    const linked = summary.linkedProjectContext;
    const messages = linked.messages.map((entry) => ({
      messageId: trimString(entry?.messageId),
      timestamp: Number(entry?.timestamp) || 0,
      text: trimString(entry?.text),
      threadId: trimString(entry?.threadId),
      sender: trimString(entry?.sender),
      ...(entry.authorRef ? { authorRef: entry.authorRef } : {}),
    })).filter((entry) => entry.messageId && entry.timestamp && entry.text);
    if (messages.length > 0) {
      context.linkedProjectContext = {
        projectId: trimString(linked.projectId),
        sourceChatId: trimString(linked.sourceChatId),
        sourceChatName: trimString(linked.sourceChatName),
        messages,
      };
    }
  }
  return context;
}

export function buildFeishuMessageIndexRecord(summary, sessionId) {
  const messageId = trimString(summary?.messageId);
  const normalizedSessionId = trimString(sessionId);
  if (!messageId || !normalizedSessionId) return null;
  return {
    connector: FEISHU_CONNECTOR_ID,
    ...(trimString(summary?.tenantKey || summary?.sender?.tenantKey) ? { accountId: trimString(summary?.tenantKey || summary?.sender?.tenantKey) } : {}),
    messageId,
    sessionId: normalizedSessionId,
    ...(trimString(summary?.chatId) ? { chatId: trimString(summary.chatId) } : {}),
    conversationId: buildFeishuTopicId(summary) || buildExternalTriggerId(summary),
    externalTriggerId: buildExternalTriggerId(summary),
    direction: 'inbound',
  };
}

export function buildFeishuOutboundMessageIndexRecord(summary, sessionId, outboundMessageId) {
  const messageId = trimString(outboundMessageId);
  const normalizedSessionId = trimString(sessionId);
  if (!messageId || !normalizedSessionId) return null;
  const isThread = summary?.conversationKind === 'thread' || summary?.replyInThread === true
    || Boolean(buildFeishuTopicId(summary));
  const topicId = isThread
    ? trimString(summary?.threadId || summary?.topicId || summary?.rootId || summary?.messageId)
    : '';
  return {
    connector: FEISHU_CONNECTOR_ID,
    ...(trimString(summary?.tenantKey || summary?.sender?.tenantKey) ? { accountId: trimString(summary?.tenantKey || summary?.sender?.tenantKey) } : {}),
    messageId,
    sessionId: normalizedSessionId,
    ...(trimString(summary?.chatId) ? { chatId: trimString(summary.chatId) } : {}),
    conversationId: topicId || buildExternalTriggerId(summary),
    conversationKind: isThread ? 'thread' : 'main',
    ...(isThread && topicId ? { rootId: trimString(summary?.rootId || summary?.messageId || topicId) } : {}),
    externalTriggerId: buildExternalTriggerId(summary),
    sourceMessageId: trimString(summary?.messageId),
    direction: 'outbound',
  };
}

function parseMarkdownFenceStart(line) {
  const match = String(line || '').match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
  if (!match) return null;
  const info = match[2].trim();
  if (match[1][0] === '`' && info.includes('`')) return null;
  return {
    marker: match[1][0],
    length: match[1].length,
    info,
  };
}

function isMarkdownFenceEnd(line, fence) {
  if (!fence) return false;
  const match = String(line || '').match(/^\s{0,3}(`+|~+)\s*$/);
  return Boolean(
    match
    && match[1][0] === fence.marker
    && match[1].length >= fence.length
  );
}

function normalizeWhitespaceOutsideCodeFences(value) {
  const output = [];
  let fence = null;
  for (const rawLine of String(value || '').split('\n')) {
    if (fence) {
      const closesFence = isMarkdownFenceEnd(rawLine, fence);
      output.push(closesFence ? rawLine.trim() : rawLine);
      if (closesFence) fence = null;
      continue;
    }
    const opening = parseMarkdownFenceStart(rawLine);
    if (opening) {
      output.push(rawLine.trim());
      fence = opening;
      continue;
    }
    const indentation = rawLine.match(/^[ \t]*/)[0];
    const hardBreak = / {2,}$/.test(rawLine) ? '  ' : '';
    const line = rawLine
      .replace(/[ \t]+([,.;:!?，。！？；：、])/g, '$1')
      .replace(/([(（【])[ \t]+/g, '$1')
      .replace(/[ \t]+([)）】])/g, '$1')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    if (line) {
      output.push(`${indentation}${line}${hardBreak}`);
    } else if (output.length > 0 && output[output.length - 1] !== '') {
      output.push('');
    }
  }
  return output.join('\n');
}

export function cleanFeishuReplyText(text) {
  return normalizeWhitespaceOutsideCodeFences(stripHiddenBlocks(String(text || '').replace(/\r\n/g, '\n'))).trim();
}

export function normalizeReplyText(text, maxLength = MAX_FEISHU_TEXT_LENGTH) {
  const normalized = cleanFeishuReplyText(text);
  if (!normalized) return '';
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 16).trimEnd()}\n\n[truncated]`;
}

function resolveMentionTargetId(mention) {
  return trimString(mention?.openId) || trimString(mention?.userId) || trimString(mention?.unionId);
}

function escapeFeishuMentionValue(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function compileFeishuReplyText(text, mentions) {
  let compiled = normalizeReplyText(text);
  const normalizedMentions = (Array.isArray(mentions) ? mentions : [])
    .map((mention) => ({
      mention,
      token: trimString(mention?.key),
      targetId: resolveMentionTargetId(mention),
      displayName: mentionDisplayName(mention),
    }))
    .filter((entry) => entry.targetId && (entry.token || entry.displayName));
  for (const { mention, token, targetId } of normalizedMentions.sort((left, right) => right.token.length - left.token.length)) {
    if (!token) continue;
    const tag = `<at user_id="${escapeFeishuMentionValue(targetId)}">${escapeFeishuMentionValue(mentionDisplayName(mention))}</at>`;
    compiled = compiled.split(token).join(tag);
  }
  for (const { mention, displayName, targetId } of normalizedMentions.sort((left, right) => right.displayName.length - left.displayName.length)) {
    if (!displayName) continue;
    const alias = `@${displayName}`;
    const tag = `<at user_id="${escapeFeishuMentionValue(targetId)}">${escapeFeishuMentionValue(mentionDisplayName(mention))}</at>`;
    compiled = compiled.split(alias).join(tag);
  }
  return compiled;
}

function normalizeMentionEntries(mentions) {
  return (Array.isArray(mentions) ? mentions : [])
    .map((mention) => ({
      mention,
      token: trimString(mention?.key),
      targetId: resolveMentionTargetId(mention),
      displayName: mentionDisplayName(mention),
    }))
    .filter((entry) => entry.targetId && (entry.token || entry.displayName));
}

function findNextMentionMatch(line, mentionEntries, startIndex) {
  let best = null;
  for (const entry of mentionEntries) {
    const markers = [
      entry.token,
      entry.displayName ? `@${entry.displayName}` : '',
    ].filter(Boolean);
    for (const marker of markers) {
      const index = line.indexOf(marker, startIndex);
      if (index < 0) continue;
      if (!best || index < best.index || (index === best.index && marker.length > best.marker.length)) {
        best = { entry, marker, index };
      }
    }
  }
  return best;
}

function compileFeishuMarkdownMentions(line, mentionEntries) {
  let text = '';
  let cursor = 0;
  while (cursor < line.length) {
    const match = findNextMentionMatch(line, mentionEntries, cursor);
    if (!match) {
      text += line.slice(cursor);
      break;
    }
    text += line.slice(cursor, match.index);
    const name = match.entry.displayName || match.entry.targetId;
    text += `<at user_id="${escapeFeishuMentionValue(match.entry.targetId)}">${escapeFeishuMentionValue(name)}</at>`;
    cursor = match.index + match.marker.length;
  }
  return text;
}

function compileFeishuMarkdownLine(line, mentionEntries) {
  // Code spans are literal, even when they contain a known @mention marker.
  const runs = Array.from(line.matchAll(/`+/g));
  let text = '';
  let cursor = 0;
  for (let index = 0; index < runs.length; index += 1) {
    const opening = runs[index];
    let closingIndex = index + 1;
    while (closingIndex < runs.length && runs[closingIndex][0] !== opening[0]) closingIndex += 1;
    if (closingIndex === runs.length) continue;
    const end = runs[closingIndex].index + runs[closingIndex][0].length;
    text += compileFeishuMarkdownMentions(line.slice(cursor, opening.index), mentionEntries);
    text += line.slice(opening.index, end);
    cursor = end;
    index = closingIndex;
  }
  return text + compileFeishuMarkdownMentions(line.slice(cursor), mentionEntries);
}

function buildFeishuTextRow(text) {
  return [{ tag: 'text', text: text || '\u200B' }];
}

// Native emotion nodes can share a row with text, but not with post/md.
// Convert plain prose only; keep Markdown, code, links and mentions intact.
function buildFeishuEmojiRow(text, mentionEntries) {
  const aliases = /\[([^\]\n]+)\]/g;
  const nodes = [];
  let cursor = 0;
  for (const match of text.matchAll(aliases)) {
    const id = (Object.hasOwn(FEISHU_CONFIRMED_REACTION_LABELS, match[1]) ? FEISHU_CONFIRMED_REACTION_LABELS[match[1]] : null)
      || (Object.hasOwn(FEISHU_REACTION_CATALOG, match[1]) ? match[1] : null);
    if (!id) continue;
    if (match.index > cursor) nodes.push({ tag: 'text', text: text.slice(cursor, match.index) });
    nodes.push({ tag: 'emotion', emoji_type: id });
    cursor = match.index + match[0].length;
  }
  if (!nodes.length) return null;
  if (cursor < text.length) nodes.push({ tag: 'text', text: text.slice(cursor) });
  const prose = nodes.filter(node => node.tag === 'text').map(node => node.text).join('');
  if (/[`*_<>\[\]\\|]/.test(prose) || /^\s*(?:#{1,6} |[-+] |\d+[.)] )/.test(prose)
      || /\]\(/.test(text) || /https?:\/\//.test(prose) || findNextMentionMatch(text, mentionEntries, 0)) return null;
  return nodes;
}

function pushFeishuMarkdownRow(content, text, mentionEntries, allowEmoji = true) {
  const emojiRow = allowEmoji && buildFeishuEmojiRow(text, mentionEntries);
  if (emojiRow) { content.push(emojiRow); return; }
  const markdown = compileFeishuMarkdownLine(text, mentionEntries);
  const previous = content[content.length - 1];
  // A post/md element is a Markdown document, not one source line. Keep
  // tables, lists, and quotes together until a native code/image block.
  if (previous?.length === 1 && previous[0].tag === 'md') {
    previous[0].text += `\n${markdown}`;
  } else {
    content.push([{ tag: 'md', text: markdown }]);
  }
}

function pushFeishuDocumentLine(content, block, mentionEntries, allowEmoji = true) {
  let markdown = '';
  const flushMarkdown = () => {
    pushFeishuMarkdownRow(content, markdown, mentionEntries, allowEmoji);
    markdown = '';
  };
  let pushed = false;
  for (const segment of block.segments) {
    if (segment.type === 'text' || segment.type === 'inline_math') {
      markdown += segment.text;
      continue;
    }
    if (markdown) {
      flushMarkdown();
      pushed = true;
    }
    if (segment.type === 'formula_image' && segment.imageKey) {
      content.push([{ tag: 'img', image_key: segment.imageKey }]);
      pushed = true;
    }
  }
  if (markdown || !pushed) {
    flushMarkdown();
  }
}

function getFeishuDocumentLineText(block) {
  if (block?.type !== 'line' || !Array.isArray(block.segments)) return null;
  let text = '';
  for (const segment of block.segments) {
    if (segment.type !== 'text' && segment.type !== 'inline_math') return null;
    text += segment.text;
  }
  return text;
}

function normalizeFeishuCodeBlockLanguage(info) {
  const token = String(info || '').trim().split(/\s+/, 1)[0].toUpperCase();
  const language = FEISHU_CODE_BLOCK_LANGUAGE_ALIASES.get(token) || token;
  return FEISHU_CODE_BLOCK_LANGUAGES.has(language) ? language : '';
}

function consumeFeishuCodeBlock(blocks, startIndex) {
  const openingLine = getFeishuDocumentLineText(blocks[startIndex]);
  const fence = parseMarkdownFenceStart(openingLine);
  if (!fence) return null;
  const codeLines = [];
  for (let index = startIndex + 1; index < blocks.length; index += 1) {
    const line = getFeishuDocumentLineText(blocks[index]);
    if (line === null) return null;
    if (isMarkdownFenceEnd(line, fence)) {
      return {
        endIndex: index,
        language: normalizeFeishuCodeBlockLanguage(fence.info),
        text: codeLines.join('\n') || '\u200B',
      };
    }
    codeLines.push(line);
  }
  return null;
}

export async function buildFeishuPostContent(text, mentions, options = {}) {
  const normalized = normalizeReplyText(text, options.maxTextLength);
  const mentionEntries = normalizeMentionEntries(mentions)
    .sort((left, right) => Math.max(right.token.length, right.displayName.length) - Math.max(left.token.length, left.displayName.length));
  const document = await buildFeishuMathDocument(normalized, options);
  const content = [];
  let literalFence = null;
  for (let index = 0; index < document.blocks.length; index += 1) {
    const block = document.blocks[index];
    if (block.type === 'line') {
      const line = getFeishuDocumentLineText(block);
      if (literalFence) {
        pushFeishuDocumentLine(content, block, mentionEntries, false);
        if (isMarkdownFenceEnd(line, literalFence)) literalFence = null;
        continue;
      }
      const codeBlock = consumeFeishuCodeBlock(document.blocks, index);
      if (codeBlock) {
        content.push([{
          tag: 'code_block',
          ...(codeBlock.language ? { language: codeBlock.language } : {}),
          text: codeBlock.text,
        }]);
        index = codeBlock.endIndex;
        continue;
      }
      literalFence = parseMarkdownFenceStart(line);
      // Pre-uploaded Bot image keys can be embedded in the same daily post.
      // Keep paths, remote URLs and inline/fenced examples literal; no fetch.
      const image = !literalFence && line?.match(/^\s{0,3}!\[[^\]\n]*\]\((img_[\w-]+)\)\s*$/);
      if (image) {
        content.push([{ tag: 'img', image_key: image[1] }]);
        continue;
      }
      pushFeishuDocumentLine(content, block, mentionEntries);
      continue;
    }
    if (block.type === 'formula_text') {
      content.push(buildFeishuTextRow(block.text));
      continue;
    }
    if (block.type === 'formula_image' && block.imageKey) {
      content.push([{ tag: 'img', image_key: block.imageKey }]);
      continue;
    }
    if (block.type === 'formula_fallback') {
      content.push(buildFeishuTextRow(block.text));
    }
  }
  const paragraphs = content.filter((row) => {
    if (row.length !== 1 || row[0].tag !== 'md') return true;
    row[0].text = row[0].text.replace(/^\n+|\n+$/g, '');
    return Boolean(row[0].text);
  });
  return JSON.stringify({ zh_cn: { content: paragraphs.length ? paragraphs : [buildFeishuTextRow('')] } });
}

export function feishuMatchFn(pattern, message) {
  const normalizedPattern = trimString(pattern);
  if (!normalizedPattern || normalizedPattern === '*') return true;
  const candidates = [
    message?.targetId,
    message?.thread?.externalId,
    message?.sourceContext?.chatId,
    message?.sourceContext?.topicId,
    message?.to?.chatId,
    message?.to?.address,
  ].map((value) => trimString(value)).filter(Boolean);
  return candidates.includes(normalizedPattern);
}
