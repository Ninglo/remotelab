import { runIsolatedTextModel } from '../../chat/prompt-review-model.mjs';
import { buildFeishuApiUuid } from './index.mjs';
import { mentionsFeishuBot, isFeishuSelfSender } from './response-policy.mjs';

const MESSAGE_EVENT = 'im.message.receive_v1';
const SYSTEM_PROMPT = '你是飞书群访客文字问答助手。只用当前问题本身和通用知识回答，简洁，使用提问者的语言。你看不到群聊历史、附件、链接目标、内部资料和现场状态，不能调用工具或替用户执行任何操作。涉及内部信息或实际操作时明确说明无权访问或执行，不要猜测、冒充或承诺已完成。';
const MAX_INPUT = 4000;
const MAX_OUTPUT = 2400;

export function normalizeFeishuGuestQa(value, mode) {
  if (value === undefined) return null;
  const { chatId, enabledAt } = value || {};
  if (mode !== 'whitelist' || typeof chatId !== 'string' || !/^oc_[0-9a-z]+$/i.test(chatId)
    || typeof enabledAt !== 'string' || !Number.isFinite(Date.parse(enabledAt))) {
    throw new Error('accessPolicy.guestQa requires whitelist mode and an exact chatId and enabledAt');
  }
  return { chatId, enabledAt: Date.parse(enabledAt) };
}

// Called only for an inbox entry denied by the regular whitelist. Never use
// this as general sender admission (also used by commands, sessions and cards).
export function isFeishuGuestQaMessage(runtime, entry) {
  const policy = runtime.config.accessPolicy;
  const rule = policy?.mode === 'whitelist' ? policy.guestQa : null;
  const summary = entry.summary;
  const timestamp = Number(summary?.createTime);
  return Boolean(rule && entry.sourceLabel === MESSAGE_EVENT && entry.raw && !entry.admissionFailure
    && Number.isFinite(timestamp) && timestamp >= rule.enabledAt
    && (!summary.appId || summary.appId === runtime.config.appId)
    && summary.chatId === rule.chatId && summary.chatType === 'group' && !summary.sourceKind
    && /^om_[0-9a-z]+$/i.test(summary.messageId) && summary.sender?.senderType === 'user'
    && /^ou_[0-9a-z]+$/i.test(summary.sender.openId) && !isFeishuSelfSender(runtime, summary)
    && mentionsFeishuBot(runtime, summary));
}

export async function replyToFeishuGuestQa(runtime, entry, update, { runModel = runIsolatedTextModel } = {}) {
  if (!isFeishuGuestQaMessage(runtime, entry)) return { blocked: true };
  const { summary } = entry;
  let answer = entry.guestQaAnswer;
  if (typeof answer !== 'string' || !answer) {
    const text = String(summary.messageText || '').replace(/@_[a-zA-Z0-9_]+/g, ' ').trim();
    if (!['text', 'post'].includes(summary.messageType) || summary.resources?.length || !text) {
      answer = '访客入口仅支持文字问答。请 @我 并把问题写在消息里。';
    } else if (text.length > MAX_INPUT) {
      answer = '这条问题太长，请拆成每条不超过 4000 字的文字消息。';
    } else {
      try {
        const output = await runModel({ question: text }, { systemPrompt: SYSTEM_PROMPT,
          usageOperation: 'feishu_guest_qa', timeoutMs: 45_000, waitForCapacity: false });
        const textOnly = output.text.trim();
        if (!textOnly) throw new Error('Empty answer');
        answer = textOnly.length > MAX_OUTPUT ? `${textOnly.slice(0, MAX_OUTPUT)}…` : textOnly;
      } catch {
        // No fallback to the general executor or user-supplied model/runtime.
        console.warn('[feishu-guest-qa] isolated model unavailable');
        answer = '访客文字问答暂时不可用，请稍后重试。';
      }
    }
    await update({ guestQaAnswer: answer });
  }
  const response = await runtime.appClient.im.v1.message.reply({ path: { message_id: summary.messageId }, data: {
    msg_type: 'text', content: JSON.stringify({ text: answer }), reply_in_thread: true,
    uuid: buildFeishuApiUuid(`guest-qa:${summary.messageId}`, summary),
  } });
  const messageId = response?.data?.message_id;
  if (!messageId || (response.code != null && response.code !== 0)) {
    const error = new Error('Feishu guest answer was not confirmed by the provider');
    error.code = response?.code;
    throw error;
  }
  return { guestQa: true, messageId };
}
