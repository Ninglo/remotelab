// Opt-in, per-connector review. The callback carries only a revision and IDs.
// The trusted producer owns immutable plans and results. The connector alone
// owns admissions, keyed by revision, with one durable receipt per selection.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { canonicalJson, readRecord, writeDurableJson } from '../../lib/durable-records.mjs';
import { createKeyedTaskQueue } from '../../chat/fs-utils.mjs';
import { summarizeFeishuCardAction } from './restricted-access.mjs';
import { feishuResponseError } from './delivery-errors.mjs';

const queue = createKeyedTaskQueue();
const hash = value => createHash('sha256').update(canonicalJson(value)).digest('hex').slice(0, 32);
const revision = /^[a-f0-9]{32}$/;
const plain = content => ({ tag: 'plain_text', content });
const toast = (content, type = 'error') => ({ toast: { type, content } });
const stale = () => toast('方案已更新或到期，请打开最新的待处理卡。');
const statuses = { verified: '已验证', observing: '待验证', blocked: '受阻', failed: '未通过' };
export const reviewKey = plan => hash(plan);

export function reviewAction(raw) {
  const action = (raw?.event || raw)?.action;
  if (!action) return null;
  let value = action.value;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = null; }
  }
  if (value?.namespace === 'review-batch') return value;
  // Forms supply a named field, with no button behaviors or free-form text.
  const fields = Object.keys(action.form_value || {});
  if (fields.length !== 1 || !/^pick_[a-f0-9]{32}$/.test(fields[0])) return null;
  const key = fields[0].slice(5);
  if (action.name && action.name !== 'approve_' + key) return null;
  return { namespace: 'review-batch', key, ids: action.form_value[fields[0]] };
}

export async function readReview(root, key) {
  if (typeof key !== 'string' || !revision.test(key)) throw Error('Invalid review revision');
  const [plan, decisions, outcomes, display] = await Promise.all(['plan', 'decisions', 'outcomes', 'display'].map(field =>
    readRecord(join(root, key + '.' + field + '.json'))));
  if (!plan || reviewKey(plan) !== key) throw Error('Missing or inconsistent review plan');
  // A presentation edit may only narrow a revision's selectable set. It can
  // neither replace a proposal nor create a decision or verification receipt.
  if (display != null) {
    const ids = display.handledIds;
    if (display.key !== key || typeof display.summary !== 'string' || !display.summary.trim()
        || display.summary.length > 240 || !Array.isArray(ids) || new Set(ids).size !== ids.length
        || ids.some(id => !plan.items.some(item => item.id === id))
        || plan.items.some(item => !ids.includes(item.id) && item.requires?.some(dep => ids.includes(dep)))) {
      throw Error('Invalid review presentation');
    }
  }
  return { key, plan, decisions: decisions ?? [], outcomes: outcomes ?? {}, ...(display ? { display } : {}) };
}

function visibleItems({ plan, decisions, display }) {
  return display ? plan.items.filter(item => !display.handledIds.includes(item.id)
    || decisions.some(d => d.ids.includes(item.id))) : plan.items;
}

function stateOf(review, id) {
  const admission = review.decisions.find(d => d.ids.includes(id));
  if (!admission) return '待批准';
  if (!admission.accepted) return '提交待确认';
  return statuses[review.outcomes[id]?.status] || '已批准';
}

export function buildReviewCard(review, { preparing = false } = {}) {
  const { plan, key } = review;
  const items = visibleItems(review);
  const pending = items.filter(i => stateOf(review, i.id) === '待批准');
  const label = preparing ? '正在关联分析话题' : pending.length ? pending.length + ' 项待批准'
    : plan.items.length ? '进展' : '无待批准事项';
  const elements = [{ tag: 'div', text: plain(review.display?.summary ?? plan.summary) }];
  if (items.length) {
    const counts = new Map();
    for (const item of items) {
      const state = stateOf(review, item.id);
      counts.set(state, (counts.get(state) || 0) + 1);
    }
    // Feishu does not allow a table in a panel. Keep each proposal, including
    // its full approval scope, together in plain text above the controls.
    const progress = [...counts].map(([state, count]) => count + ' 项' + state).join('，');
    elements.push({
      tag: 'collapsible_panel', expanded: false,
      header: { title: plain('查看修改范围和进展 · ' + progress) },
      elements: items.map(i => {
        const lines = [
          i.id + '. ' + i.title + ' · ' + stateOf(review, i.id),
          i.fact, i.change, i.scope,
          i.requires?.length ? '需先完成第 ' + i.requires.join('、') + ' 项' : '',
          '验收时' + i.check,
          review.outcomes[i.id]?.evidence,
        ];
        return { tag: 'div', text: plain(lines.filter(Boolean).join('\n')) };
      }),
    });
  }
  if (!preparing) {
    const url = 'https://applink.feishu.cn/client/thread/open?open_chat_id=' + plan.chatId + '&open_thread_id=' + plan.threadId;
    elements.push({ tag: 'button', text: plain('进入分析话题'), width: 'fill', type: pending.length ? 'default' : 'primary_filled',
      behaviors: [{ type: 'open_url', default_url: url, pc_url: '', ios_url: '', android_url: '' }] });
    if (pending.length) {
      elements.push({ tag: 'form', name: 'review_selection', elements: [
        { tag: 'multi_select_static', name: 'pick_' + key, required: true, width: 'fill',
          placeholder: plain('选择一项或多项'), options: pending.map(i => ({ text: plain(i.id + '. ' + i.title), value: i.id })) },
        { tag: 'button', type: 'default', name: 'approve_' + key, width: 'fill', form_action_type: 'submit', text: plain('批准所选修复') },
      ] });
      elements.push({ tag: 'button', type: 'primary_filled', width: 'fill', text: plain('全部批准（' + pending.length + ' 项）'),
        behaviors: [{ type: 'callback', value: { namespace: 'review-batch', key, ids: pending.map(i => i.id) } }] });
    }
  }
  const card = { schema: '2.0', config: { width_mode: 'default', update_multi: true, enable_forward: false },
    header: { template: pending.length ? 'wathet' : 'blue', title: plain(plan.title + ' · ' + label),
      subtitle: plain(plan.date + ' · 第 ' + plan.version + ' 版') }, body: { elements } };
  if (Buffer.byteLength(JSON.stringify(card)) > 29000) throw Error('Review card exceeds the delivery limit');
  return card;
}

async function live(root, key) {
  const current = await readRecord(join(root, 'current.json'));
  if (current?.key !== key) return null;
  const review = await readReview(root, key);
  return Date.parse(review.plan.expiresAt) > Date.now() ? review : null;
}

function selected(review, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > review.plan.items.length ||
      new Set(ids).size !== ids.length || !ids.every(id => typeof id === 'string')) return null;
  const items = visibleItems(review).filter(i => ids.includes(i.id));
  return items.length === ids.length ? items : null;
}

export async function handleReviewAction(runtime, raw, { authorize, enqueue, request, submit, onSubmitted, receivedAt = Date.now() }) {
  const value = reviewAction(raw);
  if (typeof value?.key !== 'string' || !revision.test(value.key)) return stale();
  const { key } = value, { config } = runtime;
  const root = join(config.storageDir, 'review-batches');
  const policy = await readRecord(join(root, 'policy.json'));
  if (!policy || policy.sourceRouteId !== config.sourceRouteId || policy.appId !== config.appId) return stale();
  const initial = await live(root, key);
  if (!initial) return stale();
  const { plan } = initial;
  const event = raw.event || raw, ctx = event.context || {};
  const actor = event.operator?.operator_id?.open_id || event.operator?.open_id;
  const target = { chatId: plan.chatId, tenantKey: policy.tenantKey, chatType: 'group', conversationKind: 'thread',
    messageId: plan.messageId, rootId: plan.messageId, threadId: plan.threadId, replyInThread: true };
  const source = summarizeFeishuCardAction(config, raw, { ...target, sender: { openId: actor },
    messageType: 'interactive', createTime: String(receivedAt) });
  if (!source || !actor || !policy.tenantKey || actor !== policy.owner || plan.owner !== actor ||
      policy.chatId !== plan.chatId || (event.app_id && event.app_id !== config.appId) ||
      (ctx.open_chat_id || ctx.chat_id) !== plan.chatId || (ctx.chat_id && ctx.chat_id !== plan.chatId) ||
      (ctx.open_message_id || ctx.message_id) !== plan.messageId || (ctx.message_id && ctx.message_id !== plan.messageId) ||
      !await authorize(source)) return enqueue ? toast('请由本期指定审批人在原卡操作。') : { blocked: true };
  const items = selected(initial, value.ids);
  if (!items) return toast('请选择本期有效项目。');
  const ids = items.map(i => i.id);
  const requestId = 'feishu-review:' + key + ':' + hash(ids);
  function check(r) {
    if (!selected(r, ids)) return stale();
    const other = r.decisions.some(d => d.requestId !== requestId && d.ids.some(id => ids.includes(id)));
    if (other) return toast('所选项目已部分提交，请按最新卡片选择剩余项。');
    if (items.some(i => i.requires?.some(id => !ids.includes(id) && stateOf(r, id) !== '已验证'))) {
      return toast('请一并选择尚未验证的依赖项。');
    }
  }
  if (enqueue) {
    const issue = check(initial);
    if (issue) return issue;
    if (initial.decisions.some(d => d.requestId === requestId && d.accepted)) return toast('已批准，无需重复提交。', 'success');
    return enqueue(source, { namespace: 'review-batch', key, ids }, requestId);
  }
  return queue(root, async () => {
    const r = await live(root, key);
    if (!r) return stale();
    const issue = check(r);
    if (issue) return issue;
    const conversation = { connector: 'feishu', sourceRouteId: config.sourceRouteId, target };
    const binding = await request('/api/session-conversations/resolve', { method: 'POST', body: { conversation } });
    if (!binding.response.ok) throw Error('Review topic lookup failed');
    if (binding.json.sessionId !== plan.sessionId) return toast('原分析话题绑定已变化，本次未执行。');
    const receiptPath = join(root, key + '.decisions.json');
    let decision = r.decisions.find(d => d.requestId === requestId);
    if (!decision) {
      decision = { requestId, actor, ids, receivedAt, accepted: false };
      r.decisions.push(decision);
      await writeDurableJson(receiptPath, r.decisions);
    }
    if (!decision.accepted) {
      if (!await live(root, key)) return stale();
      const text = [
        '【飞书原卡批准】' + plan.date + ' 第 ' + plan.version + ' 版，仅批准编号 ' + ids.join('、') + '。版本 ' + key + '。',
        '以下为原卡已选方案数据。仅在既有授权内逐项核对、执行、验证并回写原卡。未选项目保持不变。若已有修复、方案改变、授权不足或依赖不满足，停下受影响的项目并说明。',
        JSON.stringify(items),
      ].join('\n');
      const result = await submit(source, { mode: 'execute', sessionId: plan.sessionId, receipt: {}, payload: {
        requestId, text, sourceDelivery: conversation, sourceContext: { connector: 'feishu', sourceRouteId: config.sourceRouteId,
          ...source, feishuResponseProtocolVersion: 1 },
      } });
      if (result?.ignored || result?.requestId !== requestId || result.sessionId !== plan.sessionId) {
        return toast('未确认原话题已接收，请在分析话题核对。');
      }
      Object.assign(decision, { accepted: true, acceptedAt: Date.now() });
      await writeDurableJson(receiptPath, r.decisions);
    }
    await onSubmitted();
    const latest = await live(root, key);
    if (latest) {
      const response = await runtime.appClient.im.v1.message.patch({ path: { message_id: plan.messageId },
        data: { content: JSON.stringify(buildReviewCard(latest)) } });
      if (response?.code !== 0) throw feishuResponseError(response, 'Review refresh failed');
    }
    return toast('已提交原分析话题。', 'success');
  });
}
