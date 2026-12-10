// One address shape for Session bindings and durable delivery snapshots.
const trimString = value => typeof value === 'string' ? value.trim() : '';
export function normalizeConversationRouteId(value) {
  const normalized = trimString(value);
  return !normalized || normalized === 'unknown' ? 'default' : normalized;
}

export function normalizeConversationTarget(value = {}) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const target = {};
  for (const field of [
    // Feishu fields
    'chatId', 'tenantKey',
    'chatType',
    'conversationKind',
    'messageId',
    'topicId',
    'threadId',
    'rootId',
    'parentId',
    'groupMessageType',
    'chatMode', 'eventType', 'fileType', 'fileToken', 'commentId', 'replyId', 'sourceKind', 'meetingId', 'messageType', 'participationEpoch', 'participationScopeTopicId', 'participationScopeMessageId',
    'proactivityEpoch', 'proactivityTime', 'proactivityMessageId', 'proactivityThreadId', 'proactivityDirectEpoch',
    // WeChat fields
    'accountId',
    'peerUserId',
    'contextToken',
    // Email fields (preserve the bound mailbox alias used for replies).
    'to',
    'from',
    'subject',
    'inReplyTo',
  ]) {
    const normalized = trimString(raw[field]);
    if (normalized) target[field] = normalized;
  }
  // Email references: stored as array of strings
  if (Array.isArray(raw.references) && raw.references.length > 0) {
    const refs = raw.references.map(r => trimString(r)).filter(Boolean);
    if (refs.length > 0) target.references = refs;
  } else if (typeof raw.references === 'string') {
    const ref = trimString(raw.references);
    if (ref) target.references = [ref];
  }
  if (raw.replyInThread === true) target.replyInThread = true;
  if (!target.messageId && (target.topicId || target.threadId || target.rootId)) {
    target.messageId = target.rootId || target.topicId || target.threadId;
  }
  return target;
}

export function normalizeConversation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const connector = trimString(value.connector).toLowerCase();
  const target = normalizeConversationTarget(value.target);
  if (connector === 'feishu') {
    if (!target.chatId && !target.commentId) return null;
  } else if (connector === 'wechat') {
    if (!target.accountId || !target.peerUserId) return null;
  } else if (connector === 'email') {
    if (!target.to) return null;
  } else {
    return null;
  }
  return {
    connector,
    sourceRouteId: normalizeConversationRouteId(value.sourceRouteId),
    target,
  };
}


function topicIds(target) {
  const ids = [target.threadId, target.topicId, target.rootId];
  if (target.replyInThread || ['topic', 'thread'].includes(target.conversationKind)
      || ['topic', 'thread'].includes(target.chatMode) || ['topic', 'thread'].includes(target.groupMessageType)) ids.push(target.messageId);
  return ids.filter(Boolean);
}

export function sameConversation(left, right) {
  const a = normalizeConversation(left), b = normalizeConversation(right);
  if (!a || !b || a.connector !== b.connector || a.sourceRouteId !== b.sourceRouteId) return false;
  const x = a.target, y = b.target;
  if (a.connector === 'feishu') {
    if (x.chatId !== y.chatId || (x.tenantKey && y.tenantKey && x.tenantKey !== y.tenantKey)) return false;
    if (x.commentId || y.commentId) return x.fileToken === y.fileToken && x.commentId === y.commentId;
    const xMain = x.conversationKind === 'main', yMain = y.conversationKind === 'main';
    if (xMain || yMain) return xMain && yMain;
    const xTopicIds = topicIds(x), yTopicIds = topicIds(y);
    const ids = new Set(xTopicIds);
    if (yTopicIds.some(id => ids.has(id))) return true;
    // Pre-topology private-chat records remain readable until an operator runs
    // the explicit migration, but new main and thread Sessions are always
    // distinguished by conversationKind above.
    return !xTopicIds.length && !yTopicIds.length
      && ['p2p', 'private'].includes(x.chatType) && ['p2p', 'private'].includes(y.chatType);
  }
  if (a.connector === 'wechat') return x.accountId === y.accountId && x.peerUserId === y.peerUserId;
  return x.to === y.to && Boolean(x.threadId) && x.threadId === y.threadId;
}

// A Session may keep one logical conversation while an individual inbound
// request replies to a newer message inside that same transport scope. This is
// deliberately broader than sameConversation for Feishu groups: different
// topics in one chat are different conversations, but they are still within
// the same safe per-request delivery scope.
export function sameConversationScope(left, right) {
  const a = normalizeConversation(left), b = normalizeConversation(right);
  if (!a || !b || a.connector !== b.connector || a.sourceRouteId !== b.sourceRouteId) return false;
  const x = a.target, y = b.target;
  if (a.connector === 'feishu') {
    if (x.tenantKey && y.tenantKey && x.tenantKey !== y.tenantKey) return false;
    if (x.commentId || y.commentId) {
      return Boolean(x.fileToken) && x.fileToken === y.fileToken && x.commentId === y.commentId;
    }
    return Boolean(x.chatId) && x.chatId === y.chatId;
  }
  if (a.connector === 'wechat') return x.accountId === y.accountId && x.peerUserId === y.peerUserId;
  return x.to === y.to && Boolean(x.threadId) && x.threadId === y.threadId;
}

export function conversationAfterReceipt(value, receipt = {}) {
  const conversation = normalizeConversation(value);
  if (!conversation || !trimString(receipt.messageId)) return null;
  const target = conversation.target;
  if (conversation.connector !== 'feishu' || target.commentId || target.conversationKind === 'main') return conversation;
  // Legacy unthreaded reply snapshots remain inline. New Sessions make the
  // topology explicit with conversationKind=main|thread.
  if (target.messageId && !topicIds(target).length) return conversation;
  const rootId = target.rootId || (topicIds(target).length ? target.messageId : '') || receipt.messageId;
  return normalizeConversation({ ...conversation, target: { ...target, rootId, messageId: rootId,
    ...(trimString(receipt.threadId) ? { threadId: receipt.threadId } : {}), replyInThread: true } });
}

// A first group publication may learn its topic later. Pending replies may
// adopt that refinement, but never move from one established topic to another.
export function refineConversation(snapshot, current) {
  const a = normalizeConversation(snapshot), b = normalizeConversation(current);
  if (!a || !b) return a;
  if (sameConversation(a, b)) {
    // Mainline Sessions have no per-message anchor. Refining a queued reply
    // must retain its own inbound message rather than borrow a newer one.
    if (a.connector === 'feishu' && a.target.conversationKind === 'main') return a;
    if (a.connector !== 'feishu') return b;
    // Only learn missing transport aliases. The inbound anchor and its
    // participation fence belong to this request, not the Session root.
    const target = { ...a.target };
    for (const field of ['threadId', 'topicId', 'rootId']) {
      if (!target[field] && b.target[field]) target[field] = b.target[field];
    }
    return { ...a, target };
  }
  if (a.connector === 'feishu' && b.connector === a.connector && a.sourceRouteId === b.sourceRouteId
      && a.target.chatId === b.target.chatId && !a.target.commentId && !topicIds(a.target).length
      && !a.target.messageId
      && (!a.target.tenantKey || !b.target.tenantKey || a.target.tenantKey === b.target.tenantKey)) return b;
  return a;
}
