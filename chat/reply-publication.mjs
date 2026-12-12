import {
  buildAssistantReplyAttachmentFallbackText,
  getAssistantReplyAttachments,
  isFeishuNoTextDecision,
  stripHiddenBlocks,
} from '../lib/reply-selection.mjs';
import {
  appendSessionEntryFooter,
  buildSessionEntry,
  buildSessionNavigationHref,
} from '../lib/session-navigation.mjs';
import { usesFeishuChatEntry } from './session-entry-notification.mjs';
import { buildSessionDisplayEvents } from './session-display-events.mjs';
import { readFeishuResponseDecision } from '../lib/feishu-response-decision.mjs';
import { isFinalAssistantMessage, isReplyMessage } from '../lib/assistant-message-phase.mjs';
import { parseProgressMessage } from '../lib/assistant-surface-messages.mjs';

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function attachmentIdentity(attachment, index = 0) {
  if (!(attachment && typeof attachment === 'object')) {
    return `unknown:${index}`;
  }
  const assetId = trimString(attachment.assetId);
  if (assetId) return `asset:${assetId}`;
  const downloadUrl = trimString(attachment.downloadUrl);
  if (downloadUrl) return `download:${downloadUrl}`;
  const filename = trimString(attachment.filename);
  if (filename) return `filename:${filename}`;
  const originalName = trimString(attachment.originalName);
  const mimeType = trimString(attachment.mimeType);
  const sizeBytes = Number.isInteger(attachment.sizeBytes) ? String(attachment.sizeBytes) : '';
  return `meta:${originalName}:${mimeType}:${sizeBytes}:${index}`;
}

export function normalizeReplyPublicationResponseIds(values = [], fallback = '') {
  const normalized = [];
  const seen = new Set();
  const entries = Array.isArray(values) ? values : [];
  for (const value of entries) {
    const candidate = trimString(value);
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    normalized.push(candidate);
  }
  const fallbackId = trimString(fallback);
  if (fallbackId && !seen.has(fallbackId)) {
    normalized.push(fallbackId);
  }
  return normalized;
}

export function getRunResponseIds(run = {}) {
  return normalizeReplyPublicationResponseIds(
    [],
    trimString(run?.responseId || run?.requestId),
  );
}

export function runIncludesResponseId(run, responseId) {
  const requested = trimString(responseId);
  if (!requested) return false;
  return getRunResponseIds(run).includes(requested);
}

export function sourceContextReferencesRequest(sourceContext, requestId, messageId = '') {
  if (!sourceContext || typeof sourceContext !== 'object' || Array.isArray(sourceContext)) {
    return false;
  }

  const normalizedRequestId = trimString(requestId);
  const normalizedMessageId = trimString(messageId);
  if (normalizedRequestId && trimString(sourceContext.requestId) === normalizedRequestId) {
    return true;
  }
  if (normalizedMessageId && trimString(sourceContext.messageId) === normalizedMessageId) {
    return true;
  }

  if (!Array.isArray(sourceContext.queuedMessages)) {
    return false;
  }

  return sourceContext.queuedMessages.some((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    if (normalizedRequestId && trimString(entry.requestId) === normalizedRequestId) {
      return true;
    }
    return sourceContextReferencesRequest(entry.sourceContext, normalizedRequestId, normalizedMessageId);
  });
}

export function resolveReplyPublicationUserEvent(history = [], responseId = '') {
  const requested = trimString(responseId);
  if (!requested) return null;

  for (let index = history.length - 1; index >= 0; index -= 1) {
    const event = history[index];
    if (event?.type !== 'message' || event.role !== 'user') continue;
    if (trimString(event.responseId) === requested) return event;
    if (trimString(event.requestId) === requested) return event;
    if (sourceContextReferencesRequest(event.sourceContext, requested, requested)) {
      return event;
    }
  }

  return null;
}

export function collectReplyPublicationRunIds(run = {}) {
  return trimString(run.id) ? [trimString(run.id)] : [];
}

export function collectReplyPublicationHistory(history = [], rootRun = {}) {
  const runIdSet = new Set(collectReplyPublicationRunIds(rootRun));
  const responseIdSet = new Set(getRunResponseIds(rootRun));
  return (Array.isArray(history) ? history : []).filter((event) => {
    if (!(event && typeof event === 'object')) return false;
    const runId = trimString(event.runId);
    if (runId && runIdSet.has(runId)) return true;
    const resultRunId = trimString(event.resultRunId);
    if (resultRunId && runIdSet.has(resultRunId)) return true;
    const responseId = trimString(event.responseId);
    return !!(responseId && responseIdSet.has(responseId));
  });
}

export function buildFeishuAmbientIncompleteWorkNotice(history = [], payload = {}, session = null) {
  if ((trimString(payload.text) && !payload.invalidReactionDirective)
      || (payload.attachments || []).length > 0) return '';
  if (!history.some(event => event?.type === 'tool_use' && event.role === 'assistant')) return '';
  const url = session?.id ? buildSessionNavigationHref(session.id, { requireAbsolute: true }) : '';
  return ['我开始检查这条消息，但本轮没有形成可交付的结论；这项工作仍未完成。',
    ...(url ? [`查看已做的检查：${url}`] : [])].join('\n');
}

function collectPayloadAttachments(events = []) {
  const attachments = [];
  const seen = new Set();
  for (const event of events) {
    const eventAttachments = getAssistantReplyAttachments(event);
    for (const attachment of eventAttachments) {
      const identity = attachmentIdentity(attachment, attachments.length);
      if (seen.has(identity)) continue;
      seen.add(identity);
      attachments.push({ ...attachment });
    }
  }
  return attachments;
}

function buildPayloadText(displayEvents = []) {
  const hasAnswer = displayEvents.some(event => event?.type === 'message' && event.role === 'assistant'
    && stripHiddenBlocks(event.content || ''));
  const parts = [];
  for (const event of displayEvents) {
    if (event?.type === 'message' && event.role === 'assistant') {
      const content = stripHiddenBlocks(event.content || '');
      if (content) {
        parts.push(content);
      }
      continue;
    }
    if (event?.type === 'attachment_delivery' && !hasAnswer) {
      const fallback = buildAssistantReplyAttachmentFallbackText(event);
      if (fallback) {
        parts.push(fallback);
      }
    }
  }
  return parts.join('\n\n').trim();
}

function sameHistoryEvent(left, right) {
  if (!left || !right) return false;
  if (Number.isInteger(left.seq) && Number.isInteger(right.seq)) {
    return left.seq === right.seq;
  }
  return left === right;
}

export function isFirstUserTurnPublication(history, rootRun, fullHistory) {
  const completeHistory = Array.isArray(fullHistory) ? fullHistory : history;
  const firstUserEvent = completeHistory.find((event) => event?.type === 'message' && event.role === 'user');
  if (!firstUserEvent) return false;

  for (const responseId of getRunResponseIds(rootRun)) {
    const publicationUserEvent = resolveReplyPublicationUserEvent(completeHistory, responseId);
    if (sameHistoryEvent(firstUserEvent, publicationUserEvent)) return true;
  }

  const publicationUserEvent = history.find((event) => event?.type === 'message' && event.role === 'user');
  return sameHistoryEvent(firstUserEvent, publicationUserEvent);
}

export function buildReplyPublicationPayload(history = [], rootRun = {}, {
  session = null,
  fullHistory = history,
  includeSessionEntry = !usesFeishuChatEntry(session),
  finalDirectiveContent = null,
} = {}) {
  const candidates = history.filter(event => isReplyMessage(event) && event.source !== 'result_file_assets');
  const explicitFinals = candidates.filter(isFinalAssistantMessage);
  const finalMessages = new Set(explicitFinals.length ? explicitFinals : candidates.slice(-1));
  const replyHistory = history.flatMap(event => {
    if (event?.type !== 'message' || event.role !== 'assistant') return [event];
    if (finalMessages.has(event)) return [event];
    // Preserve attachment delivery without reprinting intermediate prose.
    return getAssistantReplyAttachments(event).length ? [{ ...event, content: '', phase: 'commentary' }] : [];
  });
  const displayEvents = buildSessionDisplayEvents(replyHistory, { sessionRunning: false, includeSurfaceProgress: false })
    .filter((event) => event?.role === 'assistant')
    .filter((event) => event.type === 'message' || event.type === 'attachment_delivery');
  const lastAssistantMessage = [...replyHistory].reverse().find(isReplyMessage);
  const decision = session?.sourceId === 'feishu'
    ? readFeishuResponseDecision(finalDirectiveContent ?? lastAssistantMessage?.content) : null;
  const parsedReaction = decision && (decision.reaction || decision.invalidReaction || decision.specified)
    ? { emojiType: decision.reaction, invalid: decision.invalidReaction, text: decision.text } : null;
  // Live publication supplies a display projection with prepared asset URLs.
  // Borrow only the control decision, not unprocessed raw answer text.
  const reactionDirective = parsedReaction && finalDirectiveContent !== null
    ? { ...parsedReaction, text: lastAssistantMessage?.content || '' } : parsedReaction;
  const noTextDecision = reactionDirective
    ? !stripHiddenBlocks(reactionDirective.text) && !getAssistantReplyAttachments(lastAssistantMessage).length
    : isFeishuNoTextDecision(lastAssistantMessage?.content);

  const payload = {
    responseIds: getRunResponseIds(rootRun),
    displayEvents,
    attachments: noTextDecision ? [] : collectPayloadAttachments(displayEvents),
    text: reactionDirective
      ? (reactionDirective.invalid
        ? ['这条消息的表情指令无效，表情未能添加。', stripHiddenBlocks(reactionDirective.text)]
          .filter(Boolean).join('\n')
        : parseProgressMessage(reactionDirective.text).text)
      : noTextDecision ? '' : buildPayloadText(displayEvents),
  };
  if (reactionDirective && reactionDirective.emojiType !== undefined) {
    payload.reaction = reactionDirective.emojiType;
    payload.reactionStage = 2; // Main Session judgment supersedes asynchronous quick feedback.
  }
  if (reactionDirective?.invalid) payload.invalidReactionDirective = true;

  if (includeSessionEntry && (payload.text || payload.attachments.length)
      && isFirstUserTurnPublication(history, rootRun, fullHistory)) {
    const sessionEntry = buildSessionEntry(session, { runtimeSelection: rootRun });
    if (sessionEntry) {
      payload.sessionEntry = sessionEntry;
      payload.text = appendSessionEntryFooter(payload.text, sessionEntry);
    }
  }

  return payload;
}
