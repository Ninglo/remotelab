import { createHash } from 'node:crypto';
import { canonicalJson } from '../../lib/durable-records.mjs';
import { feishuReadRetryPolicy } from '../../lib/feishu-retry-policy.mjs';
import { handleNativeQuestionCardAction } from './native-question-cards.mjs';
import { handleDemoStageCardAction } from './demo-stage-cards.mjs';
import { reviewAction, handleReviewAction } from './review-batches.mjs';

const handlers = new Map([['review-batch', handleReviewAction], ['native-question', handleNativeQuestionCardAction], ['demo-stage', handleDemoStageCardAction]]);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const str = x => typeof x === 'string' ? x : '';
const toast = (content, type = 'error') => ({ toast: { type, content } });
const log = (kind, fields) => console.log(`[feishu-choice-card] ${kind}`, JSON.stringify(fields));

export function feishuChoiceNamespace(raw) {
  if (reviewAction(raw)) return 'review-batch';
  let value = (raw?.event || raw)?.action?.value;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return ''; }
  }
  return handlers.has(value?.namespace) ? value.namespace : '';
}

// Keep the validated callback fields needed on replay; never store the Feishu
// update token or arbitrary provider payload. A retry has the same fingerprint.
function replayEvent(raw, value) {
  const e = raw.event || raw;
  const id = e.operator?.operator_id;
  const fields = e.action?.form_value;
  const action = { value: value.namespace === 'review-batch'
    ? { namespace: value.namespace, key: value.key, ids: value.ids }
    : value.namespace === 'demo-stage'
    ? { namespace: value.namespace, key: value.key, option: value.option }
    : { namespace: value.namespace, sessionId: value.sessionId, runId: value.runId,
      questionId: value.questionId, ...(Number.isInteger(value.option) ? { option: value.option } : {}) } };
  if (value.namespace === 'native-question' && fields) {
    action.form_value = { answer: str(fields.answer), choices: Array.isArray(fields.choices) ? fields.choices.map(String) : [] };
  }
  return { header: { event_id: str(raw.header?.event_id || e.event_id), app_id: str(raw.header?.app_id),
    tenant_key: str(raw.header?.tenant_key) }, event: {
    app_id: str(e.app_id), tenant_key: str(e.tenant_key),
    operator: { tenant_key: str(e.operator?.tenant_key),
      operator_id: { open_id: str(id?.open_id || e.operator?.open_id),
        user_id: str(id?.user_id || e.operator?.user_id), union_id: str(id?.union_id || e.operator?.union_id) } },
    context: { open_chat_id: str(e.context?.open_chat_id || e.context?.chat_id),
      open_message_id: str(e.context?.open_message_id || e.context?.message_id) }, action,
  } };
}

export async function acceptFeishuChoiceAction(runtime, raw, { inbox, authorize }) {
  const receivedAt = Date.now();
  const namespace = feishuChoiceNamespace(raw);
  const handler = handlers.get(namespace);
  if (!handler) return null;
  try {
    return await handler(runtime, raw, { authorize, receivedAt, enqueue: async (source, value, answer) => {
      const cardEvent = replayEvent(raw, value);
      const upstreamId = cardEvent.header.event_id || digest([source.messageId, source.sender.openId, answer]);
      // Different clicks may have different event IDs. Dedupe semantic repeats
      // at the card's durable business receipt; the inbox dedupes event replays.
      const id = `choice-card:${namespace}:${upstreamId}`;
      const { createTime, ...target } = source;
      const summary = { ...target, sourceKind: 'choice_card', choiceNamespace: namespace,
        actionFingerprint: digest(cardEvent) };
      const record = await inbox.accept(id, { summary, cardEvent, ingressReceivedAt: receivedAt,
        sourceLabel: 'card.action.trigger' });
      log('receipt', { namespace, key: record.key, ms: Date.now() - receivedAt });
      if (record.receipt?.choiceRejected) return toast(record.receipt.choiceRejected);
      if (record.receipt?.failed || record.receipt?.blocked) return toast('选择未获确认，请核对原卡。');
      if (record.receipt?.choiceBusinessAccepted) return toast('已提交，无需重复点击。', 'success');
      return toast('已收到，处理中。', 'info');
    } });
  } catch (error) {
    console.warn(`[feishu-choice-card] receipt failed (${namespace}): ${error?.code || error?.name || 'unknown'}`);
    return toast('未能确认收到选择，请核对原卡后重试同一项。');
  }
}

export async function processFeishuChoiceAction(runtime, entry, update, { authorize, request, submit, notify }) {
  const handler = handlers.get(entry.summary.choiceNamespace);
  if (!handler || !entry.cardEvent || !await authorize(entry.summary, entry.cardEvent)) return { blocked: true };
  const fail = async (content, accepted = entry.choiceBusinessAccepted) => {
    if (!entry.choiceNotice) await update({ choiceNotice: content, choiceBusinessAccepted: !!accepted });
    const notice = await notify(entry, content);
    return { choiceRejected: accepted ? '' : content, choiceBusinessAccepted: !!accepted,
      notificationDeliveryId: notice.deliveryId };
  };
  if (entry.choiceNotice) return fail(entry.choiceNotice);
  let accepted = !!entry.choiceBusinessAccepted;
  let result;
  try {
    result = await handler(runtime, entry.cardEvent, { authorize: source => authorize(source, entry.cardEvent), request, submit,
      background: true, receivedAt: entry.ingressReceivedAt, onSubmitted: async () => {
        if (accepted) return;
        await update({ choiceBusinessAccepted: true });
        accepted = true;
        log('submitted', { namespace: entry.summary.choiceNamespace, key: entry.key, ms: Date.now() - entry.ingressReceivedAt });
      } });
  } catch (error) {
    if (feishuReadRetryPolicy(error, entry).retryable) throw error;
    return fail(accepted ? '选择已提交，但原卡未能更新。请以原话题中的处理结果为准。'
      : '选择未获接纳，请核对原卡后在原话题说明。', accepted);
  }
  if (result?.blocked) return result;
  if (result?.toast?.type === 'error') return fail(result.toast.content);
  log('processed', { namespace: entry.summary.choiceNamespace, key: entry.key, ms: Date.now() - entry.ingressReceivedAt });
  return { choiceBusinessAccepted: result?.toast?.type === 'success' };
}
