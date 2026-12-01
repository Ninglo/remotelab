const trim = value => typeof value === 'string' ? value.trim() : '';

export function isFeishuGroupOpenToMembers(policy, chatId) {
  return policy?.mode === 'whitelist' && policy.allowedGroupChatIds?.includes(chatId) === true;
}

// The callback's chat and message IDs come from Feishu, outside the button value.
export function openFeishuGroupCardDecision(config, raw, summary) {
  const event = raw?.event || raw;
  const context = event?.context;
  const chatId = trim(context?.open_chat_id || context?.chat_id);
  if (!isFeishuGroupOpenToMembers(config.accessPolicy, chatId)) return null;
  const messageId = trim(context?.open_message_id || context?.message_id);
  const nestedOpenId = trim(event?.operator?.operator_id?.open_id);
  const flatOpenId = trim(event?.operator?.open_id);
  const actor = nestedOpenId || flatOpenId;
  return /^om_[a-z0-9]+$/i.test(messageId) && !!actor
    && (!nestedOpenId || !flatOpenId || nestedOpenId === flatOpenId)
    && summary?.sender?.openId === actor && (!summary.sender.senderType || summary.sender.senderType === 'user')
    && (!context.chat_id || !context.open_chat_id || context.chat_id === context.open_chat_id)
    && (!context.message_id || !context.open_message_id || context.message_id === context.open_message_id)
    && (!summary.chatId || summary.chatId === chatId)
    && (!summary.messageId || summary.messageId === messageId)
    && !['p2p', 'private'].includes(summary.chatType)
    && !!config.appId && [raw?.header?.app_id, event?.app_id, summary.appId]
      .every(appId => !appId || appId === config.appId);
}

// Cross-tenant clicks retain the actor's tenant for attribution. The callback
// envelope describes the conversation and is compared to the stored card target.
export function feishuCardTenants(config, raw, target) {
  const event = raw?.event || raw;
  const actorTenant = trim(event?.operator?.tenant_key);
  const envelopeTenant = trim(raw?.header?.tenant_key || event?.tenant_key);
  if (isFeishuGroupOpenToMembers(config?.accessPolicy, target?.chatId)
      && ['group', 'topic'].includes(target.chatType)) {
    return { tenantKey: envelopeTenant || trim(target.tenantKey), actorTenant };
  }
  const tenantKey = actorTenant || envelopeTenant;
  return { tenantKey, actorTenant: tenantKey };
}
