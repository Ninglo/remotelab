import { normalizeConversation, sameConversation, sameConversationScope, conversationAfterReceipt } from '../lib/conversation-target.mjs';
import { findSessionMeta, loadSessionsMeta, withSessionsMetaMutation } from './session-meta-store.mjs';
import { broadcastAll } from './ws-clients.mjs';

export function requireConversation(value) {
  if (value === null || value === undefined) return null;
  const conversation = normalizeConversation(value);
  if (!conversation) throw new Error('Invalid conversation connector or target');
  return conversation;
}

export async function findSessionConversation(value) {
  const conversation = requireConversation(value);
  if (!conversation) return null;
  return (await loadSessionsMeta()).find(session => sameConversation(session.conversation, conversation)) || null;
}

function refinedBinding(current, requested, receipt) {
  const bound = normalizeConversation(current.conversation);
  if (!bound || (!sameConversation(bound, requested)
      && JSON.stringify(bound) !== JSON.stringify(requested))) return null;
  return conversationAfterReceipt(bound, receipt);
}

export async function updateSessionConversation(sessionId, value, { receipt } = {}) {
  const requested = requireConversation(value);
  if (receipt) {
    // An unchanged binding needs no write, uniqueness scan or writer lock.
    // If the address might change, revalidate it against the locked snapshot.
    const meta = await findSessionMeta(sessionId);
    if (!meta) throw new Error('Session not found');
    const refined = refinedBinding(meta, requested, receipt);
    if (!refined || JSON.stringify(meta.conversation) === JSON.stringify(refined)) return meta;
  }
  const session = await withSessionsMetaMutation(async (metas, save) => {
    const index = metas.findIndex(meta => meta.id === sessionId);
    const current = index < 0 ? null : { ...metas[index] };
    if (!current) throw new Error('Session not found');
    let conversation = requested;
    if (receipt) {
      conversation = refinedBinding(current, requested, receipt);
      if (!conversation) return current;
    }
    const other = conversation && metas.find(meta => meta.id !== sessionId && sameConversation(meta.conversation, conversation));
    if (other) throw new Error('Conversation already belongs to another Session');
    if (JSON.stringify(current.conversation || null) === JSON.stringify(conversation)) return current;
    if (conversation) current.conversation = conversation;
    else current.conversation = null; // Tombstone prevents legacy indexes from reattaching it.
    current.updatedAt = new Date().toISOString();
    metas[index] = current;
    await save(metas);
    return current;
  });
  broadcastAll({ type: 'session_invalidated', sessionId });
  return session;
}

// Original submitted options remain intact for idempotency. The resolved
// destination is an independent request snapshot, like runtimeSelection.
export function resolveSessionDeliveryPlan(session, options) {
  const explicit = normalizeConversation(options.sourceDelivery);
  if (options.sourceContext?.feishuParticipation === 'feedback') return null;
  if (options.suppressSourceDelivery === true) return null;
  const bound = normalizeConversation(session.conversation);
  const context = options.sourceContext;
  if (context?.documentBinding === true && context.documentReplyMode === 'comment') {
    // A document shares the Session's context, not its chat reply address.
    // Match the exact admitted comment and its Bot. Automatic document bindings
    // can originate in a Web Session or a chat served by another Bot.
    if (context.connector !== 'feishu' || context.conversationKind !== 'document_comment'
        || !explicit || explicit.connector !== 'feishu'
        || context.sourceRouteId !== explicit.sourceRouteId
        || (!context.documentCreationBinding && (!bound || bound.connector !== 'feishu'
          || explicit.sourceRouteId !== bound.sourceRouteId))
        || !context.fileToken || !context.fileType || !context.commentId
        || explicit.target.chatId || explicit.target.conversationKind !== 'document_comment'
        || explicit.target.fileToken !== context.fileToken
        || explicit.target.fileType !== context.fileType
        || explicit.target.commentId !== context.commentId) {
      throw new Error('Bound document reply must match the admitted comment and Session source route');
    }
    return explicit;
  }
  if (options.internalOperation && options.internalOperation !== 'trigger_delivery') return explicit;
  if (!bound) return explicit;
  if (!explicit) return bound;
  const exact = JSON.stringify(bound) === JSON.stringify(explicit);
  const requestScopedFeishuReply = bound.connector === 'feishu' && sameConversationScope(bound, explicit);
  if (!exact && !sameConversation(bound, explicit) && !requestScopedFeishuReply) {
    throw new Error('sourceDelivery conflicts with the Session conversation: connector, source route, tenant, or chat differs');
  }
  // The Session binding preserves context identity. The explicit request plan
  // is an immutable reply snapshot and therefore wins within that identity's
  // Feishu chat (for example, a new root message in continue mode).
  return explicit;
}
