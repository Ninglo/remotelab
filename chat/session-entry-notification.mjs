import { antigravityAccountLabel } from './antigravity-public-accounts.mjs';
import { appendSessionEntryFooter, buildSessionEntry } from '../lib/session-navigation.mjs';
import { normalizeConversation as normalizeSourceDeliveryPlan } from '../lib/conversation-target.mjs';

// Reports, document comments and meeting digests keep their single publication.
export function usesFeishuChatEntry(session, plan = session?.conversation, options = {}) {
  const connector = plan?.connector || session?.conversation?.connector || session?.sourceId;
  return connector === 'feishu' && options.internalOperation !== 'trigger_delivery'
    && !plan?.target?.commentId && plan?.target?.sourceKind !== 'feishu_meeting_digest';
}

// This is a transport notification, separate from model history and its result.
// Adapters using the durable outbox need no special sender for session links.
export function buildSessionEntryDeliveries(session, snapshot, options = {}) {
  const context = options.sourceContext;
  if (context?.feishuParticipation === 'feedback' || context?.feishuProactivity?.direct === false
      || (context?.feishuParticipation === 'ambient' && !context.feishuExplicitMention)) return [];
  if (options.suppressSourceDelivery || options.internalOperation || options.recordUserMessage === false || snapshot.userMessageCount > 0) return [];
  const plan = normalizeSourceDeliveryPlan(options.sourceDelivery);
  if (!plan || plan.connector === 'email') return [];
  const feishu = plan.connector === 'feishu';
  // /new supplies the entry in its command receipt, before the first question.
  if (feishu && (session?.privateConversationStart || !usesFeishuChatEntry(session, plan, options))) return [];
  const entry = buildSessionEntry(session, { runtimeSelection: options });
  if (!entry) return [];
  const account = feishu && options.tool === 'antigravity' && antigravityAccountLabel(options.antigravityBindingRevision);
  if (account) entry.runtimeDescription += ` · 账号：${account}`;
  const text = feishu ? '会话已创建。' : [
    '会话已创建。',
    `模型：${options.model || '默认（由 Harness 决定）'}`,
    `Effort：${options.effort || '默认（由 Harness 决定）'}`,
    `Harness：${options.tool || session.tool || '默认'}`,
  ].join('\n');
  return [{
    ...plan,
    kind: 'session_entry',
    text: appendSessionEntryFooter(text, entry),
  }];
}
