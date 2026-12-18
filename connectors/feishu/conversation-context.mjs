import {
  buildFeishuTopicId,
  isFeishuDocumentCommentSummary,
  renderMentionPreview,
  summarizeMessageContent,
} from './index.mjs';
import { withTimeout } from '../../lib/connector-driver-transports.mjs';
import { feishuParticipantLabel } from './participant-attribution.mjs';
import { requiresFeishuGroupMention } from './group-settings.mjs';

export const FEISHU_CONTEXT_MAX_MESSAGES = 100;
export const FEISHU_CONTEXT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const FEISHU_CONTEXT_ACTIVITY_GAP_MS = 4 * 60 * 60 * 1000;
export const FEISHU_CONTEXT_MAX_CHARACTERS = 48_000;

const DEFAULT_TIMEOUT_MS = 10_000;
const PAGE_SIZE = 50;

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function feishuConversationBoundary(previousSourceContext, summary) {
  const previous = previousSourceContext?.message;
  if (trimString(previous?.connector) !== 'feishu'
    || trimString(previous?.feishuParticipation) === 'feedback'
    || !trimString(previous?.messageId)
    || trimString(previous?.chatId) !== trimString(summary?.chatId)
    || trimString(previous?.topicId) !== trimString(buildFeishuTopicId(summary))
    || trimString(previous?.sourceRouteId) !== trimString(summary?.sourceRouteId)) return null;
  const previousTime = parseFeishuMessageTime(previous.createTime);
  const currentTime = parseFeishuMessageTime(summary?.createTime);
  if (!previousTime || !currentTime || previousTime >= currentTime) return null;
  return { sinceTimeMs: previousTime, sinceMessageId: previous.messageId };
}

export function parseFeishuMessageTime(value) {
  const text = trimString(String(value ?? ''));
  if (!text) return 0;
  if (/^\d+$/.test(text)) {
    const numeric = Number(text);
    if (!Number.isFinite(numeric)) return 0;
    return numeric < 10_000_000_000 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function formatFeishuConversationTime(value, { timeZone } = {}) {
  const timestamp = typeof value === 'number' ? value : parseFeishuMessageTime(value);
  if (!timestamp) return '';
  const options = {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    ...(timeZone ? { timeZone } : {}),
  };
  const parts = new Intl.DateTimeFormat('en-CA', options).formatToParts(new Date(timestamp));
  const selected = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${selected.year}-${selected.month}-${selected.day} ${selected.hour}:${selected.minute}:${selected.second}`;
}

function senderName(item) {
  return feishuParticipantLabel(item?.sender);
}

function attachmentPlaceholder(messageType, preview) {
  switch (trimString(messageType).toLowerCase()) {
    case 'image': return '[图片]';
    case 'file': return preview ? `[文件：${preview}]` : '[文件]';
    case 'audio': return '[音频]';
    case 'media': return '[视频或媒体]';
    case 'sticker': return '[表情]';
    default: return '';
  }
}

function historyMessageText(item) {
  const messageType = trimString(item?.msg_type || item?.message_type).toLowerCase();
  const rawContent = typeof item?.body?.content === 'string'
    ? item.body.content
    : (typeof item?.content === 'string' ? item.content : '');
  const summary = summarizeMessageContent(messageType, rawContent);
  const messageText = renderMentionPreview(summary.messageText || summary.textPreview, item?.mentions);
  const fallback = attachmentPlaceholder(messageType, summary.textPreview) || summary.contentSummary;
  const text = trimString(messageText || fallback);
  return text;
}

function isConnectorReceiptOnly(text, item) {
  if (trimString(item?.sender?.sender_type).toLowerCase() !== 'app') return false;
  const normalized = trimString(text).replace(/\r\n/g, '\n');
  return /^(?:会话已创建|Session created)(?:[。.!！\n]|$)/i.test(normalized)
    && /(?:查看会话详情和进度|session=)/i.test(normalized);
}

export function normalizeFeishuHistoryItem(item, options = {}) {
  if (!item || item.deleted === true) return null;
  const timestamp = parseFeishuMessageTime(item.create_time || item.createTime);
  if (!timestamp) return null;
  const text = historyMessageText(item);
  if (!text || isConnectorReceiptOnly(text, item)) return null;
  return {
    sender: senderName(item),
    messageId: trimString(item.message_id),
    ...(trimString(item.parent_id) ? { parentId: trimString(item.parent_id) } : {}),
    ...(trimString(item.root_id) ? { rootId: trimString(item.root_id) } : {}),
    ...(trimString(item.sender?.id || item.sender?.open_id) ? { authorRef: {
      kind: 'feishu', subjectId: trimString(item.sender?.id || item.sender?.open_id),
      senderType: trimString(item.sender?.sender_type), realm: trimString(options.sourceRouteId),
    } } : {}),
    time: formatFeishuConversationTime(timestamp, options),
    text,
    timestamp,
  };
}

async function listMessages(runtime, {
  containerId,
  containerIdType,
  endTimeMs,
  startTimeMs = 0,
  maxMessages,
  complete = false,
  timeoutMs,
}) {
  const list = runtime?.appClient?.im?.v1?.message?.list;
  if (typeof list !== 'function') {
    if (complete) throw new Error('Feishu history API unavailable');
    return [];
  }
  const items = [];
  const seenMessageIds = new Set();
  let pageToken = '';
  const pages = new Set();
  while (complete || items.length < maxMessages) {
    const params = {
      container_id_type: containerIdType,
      container_id: containerId,
      sort_type: 'ByCreateTimeDesc',
      page_size: complete ? PAGE_SIZE : Math.min(PAGE_SIZE, maxMessages - items.length),
      with_sender_name: true,
      ...(startTimeMs ? { start_time: String(Math.floor(startTimeMs / 1000)) } : {}),
      ...(endTimeMs ? { end_time: String(Math.floor(endTimeMs / 1000) + 1) } : {}),
      ...(pageToken ? { page_token: pageToken } : {}),
    };
    const response = await withTimeout(
      () => list.call(runtime.appClient.im.v1.message, { params }),
      timeoutMs,
      'Feishu conversation context lookup',
    );
    if (response?.code !== undefined && response.code !== 0) {
      throw new Error(response.msg || `Failed to load Feishu conversation context (${response.code})`);
    }
    const pageItems = Array.isArray(response?.data?.items) ? response.data.items : [];
    for (const item of pageItems) {
      const messageId = trimString(item?.message_id);
      if (messageId && seenMessageIds.has(messageId)) continue;
      if (messageId) seenMessageIds.add(messageId);
      items.push(item);
      if (!complete && items.length >= maxMessages) break;
    }
    pageToken = trimString(response?.data?.page_token);
    if (response?.data?.has_more !== true) break;
    if (!pageToken || pageItems.length === 0 || pages.has(pageToken)) throw new Error('Feishu history pagination stopped before all messages were fetched');
    pages.add(pageToken);
  }
  return items;
}

function keepCurrentActivity(messages, maxGapMs, currentTime = 0) {
  const newestFirst = [...messages].sort((left, right) => left.timestamp - right.timestamp).reverse();
  if (currentTime && newestFirst[0]?.timestamp && currentTime - newestFirst[0].timestamp > maxGapMs) return [];
  if (newestFirst.length < 2) return newestFirst;
  const selected = [newestFirst[0]];
  for (let index = 1; index < newestFirst.length; index += 1) {
    const newer = selected[selected.length - 1];
    const older = newestFirst[index];
    if (newer.timestamp - older.timestamp > maxGapMs) break;
    selected.push(older);
  }
  return selected.reverse();
}

function fitCharacterBudget(messages, maxCharacters) {
  const newestFirst = [...messages].sort((left, right) => left.timestamp - right.timestamp).reverse();
  const selected = [];
  let characters = 0;
  let truncated = false;
  for (const message of newestFirst) {
    const overhead = (message.time || '').length + (message.sender || '').length + 8;
    const cost = overhead + message.text.length;
    if (selected.length > 0 && characters + cost > maxCharacters) {
      truncated = true;
      break;
    }
    if (selected.length === 0 && cost > maxCharacters) {
      let room = Math.max(0, maxCharacters - overhead - 1);
      if (/[\uD800-\uDBFF]/.test(message.text[room - 1] || '')) room--;
      selected.push({ ...message, text: `${message.text.slice(0, room)}…` });
      truncated = true;
      break;
    }
    selected.push(message);
    characters += cost;
  }
  if (selected.length < messages.length) truncated = true;
  return { messages: selected.reverse(), truncated };
}

// Inbound Feishu context uses group/topic. Delivery addresses use main/thread.
// Keep the stored source vocabulary and compare only within the group policy.
export function feishuGroupKind(source) {
  if (source?.chatType !== 'group') return '';
  if (['topic', 'thread'].includes(source.conversationKind)) return 'thread';
  if (['group', 'main'].includes(source.conversationKind) && !buildFeishuTopicId(source)) return 'main';
  return '';
}

// Apply the group window before delivery receipts are computed. This also
// bounds historical frozen Requests without modifying their original archive.
export function boundFeishuGroupContext(source, { lightMainline = false } = {}) {
  const context = source?.conversationContext;
  if (!context?.messages || ['p2p', 'private'].includes(source.chatType)) return source;
  const now = parseFeishuMessageTime(source.createTime);
  const topicId = buildFeishuTopicId(source);
  const light = lightMainline && feishuGroupKind(source) === 'main';
  const recent = context.messages.map(message => ({ ...message,
    timestamp: parseFeishuMessageTime(message.timestamp || message.time),
  })).filter(message => !now || !message.timestamp || (message.timestamp <= now
    && (topicId || message.timestamp >= now - FEISHU_CONTEXT_MAX_AGE_MS)))
    .sort((a, b) => a.timestamp - b.timestamp).slice(-(light ? 30 : FEISHU_CONTEXT_MAX_MESSAGES));
  const active = topicId ? recent : keepCurrentActivity(recent, FEISHU_CONTEXT_ACTIVITY_GAP_MS, now);
  const fitted = fitCharacterBudget(active, light ? 8000 : FEISHU_CONTEXT_MAX_CHARACTERS);
  const { pending, coverage, ...metadata } = context;
  return { ...source, conversationContext: { ...metadata, messages: fitted.messages,
    truncated: context.truncated === true || fitted.truncated || fitted.messages.length < context.messages.length,
  } };
}

export async function loadFeishuConversationContext(runtime, summary, options = {}) {
  // A later mention must not import the skipped discussion as recent history.
  if (isFeishuDocumentCommentSummary(summary) || requiresFeishuGroupMention(runtime.config, summary)) return null;
  const chatId = trimString(summary?.chatId);
  if (!chatId) return null;
  const currentMessageId = trimString(summary?.messageId);
  const now = parseFeishuMessageTime(summary?.createTime) || Date.now();
  const maxMessages = positiveInteger(options.maxMessages, FEISHU_CONTEXT_MAX_MESSAGES);
  const maxAgeMs = positiveInteger(options.maxAgeMs, FEISHU_CONTEXT_MAX_AGE_MS);
  const maxGapMs = positiveInteger(options.maxGapMs, FEISHU_CONTEXT_ACTIVITY_GAP_MS);
  const maxCharacters = positiveInteger(options.maxCharacters, FEISHU_CONTEXT_MAX_CHARACTERS);
  const timeoutMs = positiveInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS);
  const sinceTimeMs = positiveInteger(options.sinceTimeMs, 0);
  const sinceMessageId = trimString(options.sinceMessageId);
  const topicId = buildFeishuTopicId(summary);
  const complete = options.complete === true && ['p2p', 'private'].includes(summary.chatType);
  const startTimeMs = complete ? sinceTimeMs : Math.max(topicId ? 0 : now - maxAgeMs, sinceTimeMs);
  const rawItems = await listMessages(runtime, {
    containerId: topicId || chatId,
    containerIdType: topicId ? 'thread' : 'chat',
    endTimeMs: now,
    startTimeMs,
    complete,
    maxMessages,
    timeoutMs,
  });
  const normalized = rawItems
    .filter((item) => !currentMessageId || trimString(item?.message_id) !== currentMessageId)
    .filter((item) => !sinceMessageId || trimString(item?.message_id) !== sinceMessageId)
    .map((item) => {
      const message = normalizeFeishuHistoryItem(item, { timeZone: options.timeZone, sourceRouteId: runtime?.config?.sourceRouteId || summary.sourceRouteId });
      return message ? { ...message, messageId: trimString(item?.message_id),
        senderType: trimString(item?.sender?.sender_type), senderId: trimString(item?.sender?.id),
        messageRevision: String(item.update_time || item.create_time || ''),
        edited: item.updated === true || parseFeishuMessageTime(item.update_time) > message.timestamp } : null;
    })
    .filter((item) => item && item.timestamp <= now
      && (!startTimeMs || item.timestamp >= startTimeMs));
  const relevant = complete || topicId ? normalized : keepCurrentActivity(normalized, maxGapMs, now);
  const fitted = options.deferBudget === true || complete
    ? { messages: relevant.sort((a, b) => a.timestamp - b.timestamp), truncated: false }
    : fitCharacterBudget(relevant, maxCharacters);
  if (fitted.messages.length === 0) return null;
  return {
    messages: fitted.messages.map(({ sender, time, text, timestamp, messageId, senderType, senderId, authorRef, messageRevision, edited, parentId, rootId }) => ({
      sender, time, text, messageId, ...(parentId ? { parentId } : {}), ...(rootId ? { rootId } : {}),
      ...(authorRef ? { authorRef } : {}),
      ...(options.includeMetadata ? { timestamp, messageId, senderType, senderId, messageRevision, edited } : {}),
    })),
    truncated: fitted.truncated || (!complete && rawItems.length >= maxMessages),
    ...(complete ? { coverage: { sinceTimeMs, throughTimeMs: now, fetchedAllPages: true } } : {}),
  };
}
