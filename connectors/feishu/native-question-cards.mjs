import { createKeyedTaskQueue } from '../../chat/fs-utils.mjs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readRecord, writeDurableJson } from '../../lib/durable-records.mjs';
import { shouldReplyInFeishuThread, shouldReplyToFeishuMessage, buildFeishuApiUuid } from './index.mjs';
import { feishuResponseError } from './delivery-errors.mjs';
import { feishuCardTenants } from './group-admission.mjs';
import { nativeQuestionDeadlineExpired } from '../../lib/native-question-surface.mjs';

const trim = value => typeof value === 'string' ? value.trim() : '';
const hash = value => createHash('sha256').update(value).digest('hex');
const receiptPath = (runtime, identity) => join(runtime.config.storageDir, 'native-question-cards',
  `${hash(JSON.stringify([runtime.config.sourceRouteId || 'default', identity.sessionId, identity.runId, identity.questionId]))}.json`);
const plain = content => ({ tag: 'plain_text', content });
const markdown = content => ({ tag: 'markdown', content });
const collapsed = (title, elements) => ({ tag: 'collapsible_panel', expanded: false,
  header: { title: plain(title) }, elements });
// Keep protocol IDs in the durable question/answer, not its human-facing label.
const decisionLabel = text => String(text || '').replace(/^(确认同步|拒绝同步)\s+sync_[a-f0-9]{20}$/, '$1')
  .replace(/^(确认转交|拒绝转交)\s+handoff_[a-f0-9]{20}$/, '$1');
const optionRows = (options, button) => {
  const rows = [];
  // Long labels need a full row on phones. Keep each explanation beside its
  // own choice instead of making people match a separate list to the buttons.
  const perRow = options.some(option => Array.from(option.label).length > 16) ? 1 : 2;
  for (let i = 0; i < options.length; i += perRow) rows.push({ tag: 'column_set',
    columns: options.slice(i, i + perRow).map((option, offset) => ({ tag: 'column', width: 'weighted', weight: 1,
      elements: [button(option.label, { option: i + offset + 1 }),
        ...(option.description ? [markdown(option.description)] : [])] })) });
  return rows;
};

function questionHeader(question, options) {
  if (question.state === 'pending') return {
    template: 'orange',
    title: plain(question.rejected ? '回答未提交' : options.length ? `请选择 · ${question.question.multiSelect ? '多选' : '单选'}` : '请填写答案'),
    subtitle: plain(options.length ? question.question.multiSelect
      ? '可选多项，选好后提交' : '点击一个选项即可提交' : '填写后提交'),
  };
  if (question.state === 'received') return { template: 'blue', title: plain('已收到回答') };
  if (question.state === 'unconfirmed') return { template: 'orange', title: plain('提交待确认') };
  if (question.state === 'answered') return { template: 'green', title: plain('已回答') };
  if (question.state === 'superseded') return { template: 'grey', title: plain('已接续后续消息') };
  if (question.state === 'timeout') return { template: 'blue',
    title: plain(options.length ? '已采用默认' : '超时未答') };
  return { template: 'grey', title: plain(question.state === 'cancelled' ? '已取消' : '问题已结束') };
}

export function buildNativeQuestionCard(identity, question) {
  const q = question.question;
  const value = { namespace: 'native-question', ...identity };
  const button = (label, extra = {}) => ({ tag: 'button', text: plain(label), type: 'default', width: 'fill',
    behaviors: [{ type: 'callback', value: { ...value, ...extra } }] });
  const options = (q.options || []).map(option => ({ ...option, label: decisionLabel(option.label) }));
  const elements = [];
  if (question.state === 'pending') {
    elements.push(markdown(q.question));
    const submit = (name, label) => ({ ...button(label), type: 'primary', name, form_action_type: 'submit' });
    if (q.multiSelect && options.length) {
      const descriptions = options.filter(option => option.description)
        .map(option => `${option.label}：${option.description}`);
      if (descriptions.length) elements.push(markdown(descriptions.join('\n')));
      elements.push({ tag: 'form', name: 'question_choices', elements: [
        { tag: 'multi_select_static', name: 'choices', width: 'fill', placeholder: plain('选择一项或多项'),
          options: options.map((option, i) => ({ text: plain(option.label), value: String(i + 1) })) },
        submit('submit_choices', '提交选择'),
      ] });
    } else elements.push(...optionRows(options, button));
    const customAnswer = { tag: 'form', name: 'question_answer', elements: [
      { tag: 'input', name: 'answer', input_type: 'multiline_text', max_length: 1000, width: 'fill',
        placeholder: plain('填写自己的答案') }, submit('submit_answer', '提交答案'),
    ] };
    // Feishu requires forms at the body root. Fold the fields inside the
    // form rather than nesting a form inside a collapsible panel.
    if (options.length) customAnswer.elements = [collapsed('填写其他答案', customAnswer.elements)];
    if (options.length) elements.push({ tag: 'hr' });
    elements.push(customAnswer);
    elements.push(markdown(!Number.isFinite(question.deadline) ? '可直接发消息继续沟通；旧问题会结束等待，不会自动选择。'
      : options.length ? '到期未答时默认选第 1 项。' : '到期未答时按未答继续。'));
  } else {
    elements.push(markdown(String(question.statusText || '').replace(/^已回答：(.+)$/, (_, answer) => `已回答：${decisionLabel(answer)}`)));
    elements.push(collapsed('查看原问题', [markdown(q.question),
      ...options.map((option, i) => markdown(`${i + 1}. ${option.label}${option.description ? `：${option.description}` : ''}`))]));
  }
  return { schema: '2.0', config: { update_multi: true, enable_forward: false },
    header: questionHeader(question, options), body: { elements } };
}

// One original message, with a durable creation fence and receipt. A state
// update without an original card never creates a late attention message.
export function sendNativeQuestionCard(runtime, delivery) {
  const identity = { sessionId: delivery.sessionId, runId: delivery.runId, questionId: delivery.nativeQuestion.id };
  return withRender(runtime, identity, () => renderNativeQuestionCard(runtime, identity, delivery));
}

function withRender(runtime, identity, operation) {
  // Only successive versions of the same card need ordered network writes.
  runtime.nativeQuestionRenderQueue ||= createKeyedTaskQueue();
  return runtime.nativeQuestionRenderQueue(receiptPath(runtime, identity), operation);
}

async function patchQuestion(app, messageId, content) {
  const response = await app.patch({ path: { message_id: messageId }, data: { content } });
  if (response?.code !== 0) throw feishuResponseError(response, 'Failed to update native question card');
}

// A receipt is only a temporary view. Never advance the question state or its
// delivery hash here. Re-read inside the same queue as final delivery so a
// delayed receipt cannot overwrite an answer, cancellation or newer attempt.
function showSubmission(runtime, { sessionId, runId, questionId }, submission, phase) {
  const identity = { sessionId, runId, questionId };
  return withRender(runtime, identity, async () => {
    const card = await readRecord(receiptPath(runtime, identity));
    if (!card?.messageId || card.state !== 'pending') return;
    const restoring = phase === 'rejected' || phase === 'expired';
    if (restoring ? card.submission : card.submission?.body.requestId !== submission.body.requestId) return;
    const view = { question: card.question, deadline: card.deadline, state: 'pending', rejected: phase === 'rejected' };
    if (phase === 'expired' || (restoring && nativeQuestionDeadlineExpired(card.deadline))) {
      view.state = 'ended';
      view.statusText = '问题已结束，这次回答未生效。';
    } else if (!restoring) {
      view.state = phase;
      view.statusText = phase === 'received' ? '正在确认，无需重复提交。' : '暂时无法确认提交结果，请留意原话题的通知。';
    }
    await patchQuestion(runtime.appClient.im.v1.message, card.messageId, JSON.stringify(buildNativeQuestionCard(identity, view)));
  }).catch(error => {
    // A visual update must never fail or replay the underlying submission.
    console.warn(`[feishu-native-question] ${phase} update failed: ${error?.code || error?.name || 'unknown'}`);
  });
}

async function renderNativeQuestionCard(runtime, identity, delivery) {
  const path = receiptPath(runtime, identity);
  const prior = await readRecord(path);
  const question = delivery.nativeQuestion;
  if (!prior?.messageId && (question.state !== 'pending' || nativeQuestionDeadlineExpired(question.deadline))) return { skipped: true };
  if (prior?.state && prior.state !== 'pending' && question.state === 'pending') return prior;
  const content = JSON.stringify(buildNativeQuestionCard(identity, question));
  const contentHash = hash(content);
  if (prior?.contentHash === contentHash) return prior;
  const app = runtime.appClient.im.v1.message;
  let receipt = prior;
  if (prior?.messageId) {
    await patchQuestion(app, prior.messageId, content);
  } else {
    if (prior?.creating) throw Object.assign(new Error('Question card creation outcome is unknown; inspect before retrying'), { definiteFailure: true });
    const target = delivery.target;
    await saveCard(runtime, identity, { ...identity, target, creating: true, state: 'pending',
      deadline: question.deadline, question: question.question });
    const data = { msg_type: 'interactive', content, uuid: buildFeishuApiUuid(delivery.id, target) };
    const response = shouldReplyToFeishuMessage(target)
      ? await app.reply({ path: { message_id: target.messageId }, data: { ...data, reply_in_thread: shouldReplyInFeishuThread(target) } })
      : await app.create({ params: { receive_id_type: 'chat_id' }, data: { ...data, receive_id: target.chatId } });
    if (response?.code !== 0 || !response.data?.message_id) {
      // A structured rejection proves there is no card to duplicate. Preserve
      // an unknown transport outcome's fence; only definite rejection clears it.
      if (Number.isInteger(response?.code) && response.code !== 0) {
        await saveCard(runtime, identity, { ...identity, target, creating: false, state: 'pending',
          deadline: question.deadline, question: question.question, rejectionCode: response.code });
      }
      throw feishuResponseError(response, 'Failed to send native question card');
    }
    receipt = { ...identity, target, state: 'pending', messageId: response.data.message_id,
      message_id: response.data.message_id, thread_id: response.data.thread_id || '', creating: false,
      deadline: question.deadline, question: question.question };
    await saveCard(runtime, identity, receipt);
  }
  const verified = await app.get({ path: { message_id: receipt.messageId } });
  const item = verified.data?.items?.find(message => message.message_id === receipt.messageId);
  if (verified.code !== 0 || !item || item.deleted || item.msg_type !== 'interactive'
      || (item.chat_id && item.chat_id !== receipt.target.chatId)) throw new Error('Native question card readback failed');
  receipt = { ...receipt, state: question.state, deadline: question.deadline, question: question.question, contentHash };
  await saveCard(runtime, identity, receipt);
  return receipt;
}

export async function handleNativeQuestionCardAction(runtime, raw, { request, authorize, enqueue, background = false, receivedAt = Date.now() }) {
  const event = raw?.event || raw;
  let value = event.action?.value;
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { return null; } }
  if (value?.namespace !== 'native-question') return null;
  const reply = (content, type = 'error') => ({ toast: { type, content } });
  const chatId = trim(event.context?.open_chat_id || event.context?.chat_id);
  const messageId = trim(event.context?.open_message_id || event.context?.message_id);
  const actor = trim(event.operator?.operator_id?.open_id || event.operator?.open_id);
  if (!chatId || !messageId || !actor || !trim(value.sessionId) || !trim(value.runId) || !trim(value.questionId)) return reply('无法识别原问题，请查看原话题。');
  return (async () => {
    try {
      const path = receiptPath(runtime, value);
      const card = await readRecord(path);
      if (!card || card.messageId !== messageId || card.target.chatId !== chatId) return reply('这张卡片不属于原问题。');
      const { tenantKey, actorTenant } = feishuCardTenants(runtime.config, raw, card.target);
      const summary = { ...card.target, messageId, appId: trim(runtime.config.appId), tenantKey,
        sender: { senderType: 'user', openId: actor, tenantKey: actorTenant,
          userId: trim(event.operator?.operator_id?.user_id || event.operator?.user_id),
          unionId: trim(event.operator?.operator_id?.union_id || event.operator?.union_id) } };
      if ((card.target.appId && card.target.appId !== runtime.config.appId)
          || (card.target.tenantKey && card.target.tenantKey !== tenantKey) || !await authorize(summary)) {
        return background ? { blocked: true } : reply('无权回答这个问题。');
      }
      let text = '';
      if (Number.isInteger(value.option) && value.option >= 1 && value.option <= card.question.options.length) text = String(value.option);
      else {
        const fields = event.action?.form_value || {};
        text = trim(fields.answer);
        if (!text && card.question.multiSelect && Array.isArray(fields.choices) && fields.choices.length
            && fields.choices.every(index => /^\d+$/.test(String(index)) && Number(index) >= 1 && Number(index) <= card.question.options.length)) text = fields.choices.join(',');
      }
      if (!text) return reply('请选择选项或填写自己的答案。');
      if (enqueue) {
        if (card.submission && (card.submission.actor !== actor || card.submission.text !== text)) {
          return reply('已有其他选择，本次未采用。需要修改请在原话题说明。');
        }
        if (card.submission?.accepted) return reply('这条回答已提交，无需重复提交。', 'success');
        if (!card.submission && (card.state !== 'pending' || nativeQuestionDeadlineExpired(card.deadline))) {
          return reply('问题已结束，未应用这次选择。');
        }
        return await enqueue({ ...summary, ...(card.thread_id ? { threadId: card.thread_id } : {}) }, value, text);
      }
      // Feishu can retry a callback or assign another event ID to a second click.
      // Keep the first admission envelope durable before sending: a lost HTTP
      // acknowledgement must replay that input, even if its question has ended.
      const admitted = await withReceipt(runtime, value, async () => {
        const card = await readRecord(path);
        let submission = card.submission;
        if (submission) {
          if (submission.actor !== actor || submission.text !== text) {
            return reply(submission.accepted
              ? '问题已有回答；需要修改时请在原话题直接说明。'
              : '上次提交尚未确认，请先重试原答案。');
          }
          if (submission.accepted) return reply('这条回答已提交，无需重复提交。', 'success');
        } else {
          if (card.state !== 'pending' || nativeQuestionDeadlineExpired(card.deadline)) return reply('问题已结束，未应用这次选择；需要修改时请直接说明。');
          const eventId = trim(raw?.header?.event_id || event.event_id) || hash(JSON.stringify([messageId, actor, text]));
          submission = { actor, text, body: {
            requestId: `feishu-question:${eventId}`, nativeQuestionId: value.questionId, text, feishuAdmissionOnly: true,
            sourceContext: { connector: 'feishu', sourceRouteId: runtime.config.sourceRouteId || 'default',
              chatId, chatType: card.target.chatType, messageId, appId: summary.appId, tenantKey, sender: summary.sender,
              createTime: String(receivedAt), messageType: 'interactive',
              eventId, ...(card.thread_id ? { threadId: card.thread_id } : {}) },
            sourceDelivery: { connector: 'feishu', sourceRouteId: runtime.config.sourceRouteId || 'default', target: card.target },
          } };
          await writeDurableJson(path, { ...card, submission });
        }
        return { submission };
      });
      if (!admitted.submission) return admitted;
      const { submission } = admitted;
      return await withSubmission(runtime, path + ':' + submission.body.requestId, async () => {
        const feedback = phase => { if (background) void showSubmission(runtime, value, submission, phase); };
        feedback('received');
        let result;
        try {
          result = await request(`/api/sessions/${encodeURIComponent(value.sessionId)}/messages`, { method: 'POST', body: submission.body });
        } catch (error) {
          feedback('unconfirmed');
          throw error;
        }
        if (result.response?.ok) {
          await withReceipt(runtime, value, async () => {
            const latest = await readRecord(path);
            if (latest.submission?.body.requestId === submission.body.requestId)
              await writeDurableJson(path, { ...latest, submission: { ...submission, accepted: true } });
          });
        } else if (result.response?.status >= 400 && result.response.status < 500
            && ![408, 425, 429].includes(result.response.status)) {
          // Only an explicit client rejection clears admission. A server failure
          // can follow successful admission, so retain its original envelope.
          await withReceipt(runtime, value, async () => {
            const latest = await readRecord(path);
            if (latest.submission?.body.requestId === submission.body.requestId && !latest.submission.accepted)
              await writeDurableJson(path, { ...latest, submission: null });
          });
          feedback(result.json?.code === 'QUESTION_EXPIRED' ? 'expired' : 'rejected');
        }
        if (background && !result.response?.ok) {
          const status = result.response?.status;
          if (!status || status >= 500 || [408, 425, 429].includes(status)) {
            feedback('unconfirmed');
            throw Object.assign(new Error('Native question admission is unconfirmed'), { httpStatus: status });
          }
          return reply('选择未获接纳。请核对原问题状态，或在原话题直接说明。');
        }
        return result.response?.ok ? reply('回答已提交。', 'success') : reply(result.json?.error || '回答未获确认，请查看原问题。');
      });
    } catch (error) {
      if (background || enqueue) throw error;
      console.warn(`[feishu-native-question] ${error.message}`);
      return reply('回答未获确认，请查看原问题后重试。');
    }
  })();
}

function withReceipt(runtime, identity, operation) {
  runtime.nativeQuestionReceiptQueue ||= createKeyedTaskQueue();
  return runtime.nativeQuestionReceiptQueue(receiptPath(runtime, identity), operation);
}

function saveCard(runtime, identity, value) {
  return withReceipt(runtime, identity, async () => {
    const path = receiptPath(runtime, identity);
    const current = await readRecord(path);
    await writeDurableJson(path, { ...current, ...value,
      ...(Object.hasOwn(current || {}, 'submission') ? { submission: current.submission } : {}),
    });
  });
}

function withSubmission(runtime, key, operation) {
  runtime.nativeQuestionSubmissions ||= new Map();
  const pending = runtime.nativeQuestionSubmissions;
  if (pending.has(key)) return pending.get(key);
  const task = Promise.resolve().then(operation).finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}
