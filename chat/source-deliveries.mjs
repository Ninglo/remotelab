import { rememberFeishuThreadSurface } from './feishu-thread-continuation.mjs';
import { slowCompletedDelivery, latencyFacts } from '../lib/feishu-delivery-latency.mjs';
import { observeRecentError } from '../lib/recent-errors.mjs';
import { buildReplyDeliveries } from '../lib/reply-deliveries.mjs';
import { FEISHU_OUTCOME_REACTIONS } from '../lib/feishu-reaction-directive.mjs';
export { buildReplyDeliveries } from '../lib/reply-deliveries.mjs';
import { refineConversation, sameConversation } from '../lib/conversation-target.mjs';
import { findSessionMeta } from './session-meta-store.mjs';
import { updateSessionConversation } from './session-conversations.mjs';
import { normalizeConversation as normalizeSourceDeliveryPlan, normalizeConversationTarget as normalizeTarget, normalizeConversationRouteId as normalizeSourceRouteId } from '../lib/conversation-target.mjs';
export { normalizeConversation as normalizeSourceDeliveryPlan } from '../lib/conversation-target.mjs';
import { join } from 'node:path';
import { runDir } from './runs.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { requests, requestKey, appendDeliveries } from './requests.mjs';
import { serialQueue, writeDurableJson } from '../lib/durable-records.mjs';
import { broadcastAll } from './ws-clients.mjs';
import { appendSourceDeliveryReceipt, findSourceDeliveryReceipt, loadHistory } from './history.mjs';
import { projectWorkboards } from '../lib/workboard-state.mjs';
import { recoverTerminalReplyReceipt } from './native-final-publication.mjs';
import { buildDeliveryNotice, deliveryIssue, DELIVERY_LEASE_MS } from './source-delivery-issues.mjs';
import {
  getSourceDeliverySignalVersion,
  notifySourceDeliveryRoute,
  waitForSourceDeliverySignal,
} from './source-delivery-signals.mjs';
const queue = serialQueue();
export const MAX_SOURCE_DELIVERY_WAIT_MS = 25_000;
const trimString = value => typeof value === 'string' ? value.trim() : '';
const terminal = state => ['delivered', 'delivery_failed', 'cancelled'].includes(state);

function nowIso(value = Date.now()) {
  const parsed = typeof value === 'string' ? Date.parse(value) : Number(value);
  return new Date(Number.isFinite(parsed) ? parsed : Date.now()).toISOString();
}

function normalizeTimestamp(value) {
  const parsed = Date.parse(trimString(value));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : '';
}

function createId(prefix) {
  return `${prefix}_${randomBytes(12).toString('hex')}`;
}


export function buildSourceDeliveryPlan(sourceContext) {
  if (!sourceContext || typeof sourceContext !== 'object' || Array.isArray(sourceContext)) return null;
  const session = sourceContext.session && typeof sourceContext.session === 'object'
    ? sourceContext.session
    : {};
  const message = sourceContext.message && typeof sourceContext.message === 'object'
    ? sourceContext.message
    : {};
  const connector = trimString(message.connector || session.connector).toLowerCase();
  const target = normalizeTarget({ ...session, ...message });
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
    sourceRouteId: normalizeSourceRouteId(message.sourceRouteId || session.sourceRouteId),
    target,
  };
}


export async function listSourceDeliveries(options = {}) {
  return requests.projectActive(records => matchingDeliveries(records, options));
}

function matchingDeliveries(records, options) {
  return records.flatMap(record => record.deliveries).filter(entry =>
    ['connector', 'sourceRouteId', 'state', 'sessionId'].every(field => !options[field] || entry[field] === options[field]));
}

let issueIndex = null;
export async function listSourceDeliveryIssues(options = {}) {
  if (Object.keys(options).some(key => key !== 'sessionId')) {
    return requests.projectActive(records => matchingDeliveries(records, options)
      .map(entry => deliveryIssue(entry, options.now ?? Date.now())).filter(Boolean));
  }
  const at = Date.now(), revision = requests.deliveriesRevision();
  if (issueIndex?.revision !== revision || at - issueIndex.at >= 1000) {
    const next = { revision, at };
    next.pending = requests.projectActive(records => matchingDeliveries(records, {})
      .map(entry => deliveryIssue(entry, at)).filter(Boolean)).then(issues => {
      const grouped = new Map();
      for (const issue of issues) {
        if (!grouped.has(issue.sessionId)) grouped.set(issue.sessionId, []);
        grouped.get(issue.sessionId).push(issue);
      }
      return { issues, grouped };
    }).catch(error => {
      if (issueIndex === next) issueIndex = null;
      throw error;
    });
    issueIndex = next;
  }
  const { issues, grouped } = await issueIndex.pending;
  return structuredClone(options.sessionId ? grouped.get(options.sessionId) || [] : issues);
}

// Optional transport feedback (e.g. native typing) observes durable requests,
// never a per-message waiter or a connector-imposed execution deadline.
export async function listSourceDeliveryActivity(options = {}) {
  return requests.projectActive(records => {
    const activity = [];
    for (const record of records) {
      if (record.result || record.options.deliveryOnly || record.options.internalOperation) continue;
      const plan = normalizeSourceDeliveryPlan(record.deliveryPlan || record.options.sourceDelivery);
      if (!plan || ['connector', 'sourceRouteId'].some(field => options[field] && plan[field] !== options[field])) continue;
      if (options.sessionId && record.sessionId !== options.sessionId) continue;
      activity.push({ ...plan, sessionId: record.sessionId, requestId: record.requestId, responseId: record.responseId });
    }
    return activity;
  });
}

function parseId(id) {
  const match = /^srcd_([a-f0-9]{24})_(\d+)$/.exec(id || '');
  if (!match) throw new Error('Invalid delivery id');
  return { key: match[1], index: Number(match[2]) };
}

export async function getSourceDelivery(id) {
  const { key, index } = parseId(id);
  return (await requests.get(key))?.deliveries[index] || null;
}

export async function enqueueSourceDelivery(input = {}) {
  let plan = normalizeSourceDeliveryPlan(input.sourceDelivery);
  if (['renewal', 'gate_failure'].includes(input.automationControl?.surface)) {
    // This outbox address cannot become a Session conversation binding.
    const { target, connector, sourceRouteId } = input.sourceDelivery || {};
    if (connector !== 'feishu' || !sourceRouteId || target?.chatType !== 'p2p' || !target.tenantKey
        || !target.privateOpenId || plan || input.attachments?.length || input.reaction !== undefined) {
      throw new Error('A private renewal card requires an exclusive owner address');
    }
    plan = { connector, sourceRouteId, target: { chatType: 'p2p', tenantKey: target.tenantKey, privateOpenId: target.privateOpenId } };
  }
  const reaction = input.reaction === null ? null : trimString(input.reaction);
  const hasReaction = reaction === null || Boolean(reaction);
  const reactionStage = input.reactionStage ?? 1;
  if (hasReaction && ![1, 2].includes(reactionStage)) throw new Error('Invalid Feishu reaction stage');
  if (hasReaction && (plan?.connector !== 'feishu' || !plan.target?.messageId
      || (reaction !== null && !FEISHU_OUTCOME_REACTIONS.includes(reaction)))) throw new Error('Invalid Feishu reaction delivery');
  if (!plan || !input.responseId || (!input.text && !input.attachments?.length && !hasReaction)) {
    throw new Error('Delivery requires target, responseId and content or a Feishu reaction');
  }
  const sessionId = input.sessionId || 'outbound';
  let workboard = null;
  if (input.workboardTaskId) {
    const session = await findSessionMeta(sessionId);
    if (session?.conversation && !sameConversation(session.conversation, plan)) throw new Error('Workboard result destination must match its Session');
    workboard = projectWorkboards(await loadHistory(sessionId, { includeBodies: true }))
      .find(task => task.taskId === input.workboardTaskId)?.board;
    if (!workboard || workboard.revision !== input.workboardRevision) throw new Error('Workboard result requires the current task identity and revision');
  }
  const requestId = `outbound:${input.responseId}:${requestKey(plan.sourceRouteId, JSON.stringify(plan.target))}`;
  // This producer has no AI execution; it uses the same committed outbox aggregate.
  const { record } = await requests.accept({ sessionId, requestId, text: input.text || (hasReaction ? '[reaction]' : '[attachment]'),
    options: { deliveryOnly: true, responseId: input.responseId },
    result: { state: 'completed', payload: { text: input.text || '', attachments: input.attachments || [], reaction } },
    plans: buildReplyDeliveries(plan, { text: input.text, attachments: input.attachments, reaction }).map(part => ({ ...part,
      ...(part.kind === 'content' && input.memoryReview ? { memoryReview: input.memoryReview } : {}),
      ...(part.kind === 'content' && input.automationControl ? { automationControl: input.automationControl } : {}),
      ...(part.kind === 'content' && input.foldedDetails ? { foldedDetails: input.foldedDetails } : {}),
      ...(part.kind === 'reaction' ? { reactionStage } : {}),
      ...(workboard ? { workboardTaskId: workboard.taskId, workboardRevision: workboard.revision,
        providerPartCount: (input.text ? 1 : 0) + (input.attachments?.length || 0) } : {}),
      triggerId: input.triggerId || '', scheduleId: input.scheduleId || '', occurrenceId: input.occurrenceId || '' })),
  });
  return record.deliveries[0];
}

const targetKeys = entry => {
  const t = entry.target || {};
  if (entry.connector === 'wechat') {
    // Serialise per account+peer so messages to different WeChat users never block each other.
    return [JSON.stringify(['wechat', entry.sourceRouteId, `${t.accountId || ''}:${t.peerUserId || ''}`, ''])];
  }
  if (entry.connector === 'email') {
    // Serialise per recipient+thread so each email thread is independently ordered.
    return [JSON.stringify(['email', entry.sourceRouteId, t.to || '', t.threadId || t.inReplyTo || ''])];
  }
  // One topic may be represented by its root or by a native thread ID.
  // Reserve every known alias so an attachment cannot pass its own text.
  const aliases = t.commentId ? [t.commentId] : [t.rootId, t.topicId, t.threadId].filter(Boolean);
  if (!aliases.length) aliases.push((t.replyInThread ? t.messageId : '') || '');
  return [...new Set(aliases)].map(alias => JSON.stringify([
    entry.connector, entry.sourceRouteId, t.privateOpenId || t.chatId || t.fileToken || '', alias,
  ]));
};

async function mutateDelivery(id, update, { priorReceipt, deferPublication = false } = {}) {
  const { key, index } = parseId(id);
  const record = await requests.mutate(key, current => {
    if (!current?.deliveries[index]) throw new Error('Delivery not found');
    const deliveries = current.deliveries.slice();
    deliveries[index] = update({ ...deliveries[index] });
    let next = { ...current, deliveries };
    const entry = deliveries[index];
    if (entry.connector === 'feishu' && entry.kind !== 'delivery_notice' && !entry.responseId?.startsWith('plan-topic:')
      && ['unknown', 'delivery_failed'].includes(entry.state)
      && !entry.target?.privateOpenId && !entry.target?.proactivityEpoch && !deliveries.some(part => part.kind === 'delivery_notice')) {
      next = { ...next, deliveries: appendDeliveries(next, [buildDeliveryNotice(entry)]) };
    }
    if (next.deliveries.filter(part => part.kind !== 'delivery_notice')
      .every(part => ['delivered', 'cancelled'].includes(part.state))) {
      next.deliveries = next.deliveries.map(part => part.kind === 'delivery_notice' && part.state === 'pending'
        ? { ...part, state: 'cancelled', resolution: 'Issue resolved before notification' } : part);
    }
    return next;
  });
  const entry = record.deliveries[index];
  if (entry.state === 'delivered' || entry.state === 'cancelled' || entry.state === 'unknown' || entry.state === 'delivery_failed') {
    notifySourceDeliveryRoute(entry);
  }
  if (deferPublication) return { key, record, entry, priorReceipt };
  await publishDeliveryMutation({ key, record, entry, priorReceipt });
  return entry;
}

async function publishDeliveryMutation({ key, record, entry, priorReceipt }) {
  const updated = { ...entry, ...recoverTerminalReplyReceipt(record, entry) };
  // Keep the delivery receipt in canonical history, including after Request
  // archival. Both public workboard surfaces can then distinguish work from delivery.
  if ((updated.providerMessageId || updated.workboardTaskId) && ['content', 'attachment'].includes(updated.kind)
      && await findSessionMeta(record.sessionId)) {
    await appendSourceDeliveryReceipt(record.sessionId, { type: 'source_delivery', runId: record.runId,
      deliveryId: updated.id, providerMessageId: updated.providerMessageId,
      workboardTaskId: updated.workboardTaskId, workboardRevision: updated.workboardRevision,
      kind: updated.kind, state: updated.state, providerPartCount: updated.providerPartCount || 1,
      ...(updated.receiptRecovered ? { receiptRecovered: true } : {}),
      externalId: updated.externalId || '' }, { priorReceipt });
  }
  if (!entry.target?.privateOpenId) await rememberFeishuThreadSurface(entry);
  await requests.archiveFinished(key);
  broadcastAll({ type: 'session_invalidated', sessionId: record.sessionId, deliveryIssuesChanged: true });
}

async function inspectAndClaimSourceDelivery(options = {}) {
  return queue(async () => {
    if (options.signal?.aborted) return { claim: null, nextCheckAt: Infinity };
    const now = nowIso(options.now);
    const nowMs = Date.parse(now);
    const timeout = options.leaseTimeoutMs || DELIVERY_LEASE_MS;
    const entries = await listSourceDeliveries({ connector: options.connector, sourceRouteId: options.sourceRouteId || 'default' });
    const sessions = new Map();
    const blocked = new Set();
    let nextCheckAt = Infinity;
    for (let entry of entries) {
      if (terminal(entry.state)) continue;
      // A reaction always targets the original inbound message. Only content
      // needs to learn a new publication address from its Session.
      if (entry.kind !== 'reaction' && !sessions.has(entry.sessionId)) {
        sessions.set(entry.sessionId, await findSessionMeta(entry.sessionId));
      }
      const session = entry.kind === 'reaction' ? null : sessions.get(entry.sessionId);
      let refined = entry.kind === 'reaction' ? null : refineConversation(entry, session?.conversation);
      if (refined && entry.target.participationScopeTopicId) refined = { ...refined, target: { ...refined.target,
        participationEpoch: entry.target.participationEpoch,
        participationScopeTopicId: entry.target.participationScopeTopicId,
        participationScopeMessageId: entry.target.participationScopeMessageId,
      } };
      const openingTopic = session?.conversation?.connector === 'feishu' && !sameConversation(session.conversation, session.conversation);
      const keys = openingTopic ? [`session:${entry.sessionId}`] : targetKeys(refined || entry);
      const claimedAt = Date.parse(entry.claimedAt);
      if (entry.state === 'sending' && (!Number.isFinite(claimedAt) || nowMs - claimedAt >= timeout)) {
        const error = 'Sender lease expired without a receipt';
        if (!/^recent-error-(?:alert|digest):/.test(entry.responseId || '')) await observeRecentError('source-delivery', { operation: entry.id, attempt: `expire:${entry.leaseId}`,
          error, at: now, sessionId: entry.sessionId });
        entry = await mutateDelivery(entry.id, current => ({ ...current, state: 'unknown', lastError: error }));
      }
      // Fence this uncertain operation, not the whole conversation. A later
      // receipt can still settle its original lease without resending it.
      if (entry.state === 'unknown') {
        if (openingTopic) blocked.add(keys[0]); // Do not create a second root after an ambiguous first send.
        continue;
      }
      const alreadyBlocked = keys.some(key => blocked.has(key));
      for (const key of keys) blocked.add(key);
      if (alreadyBlocked) continue;
      if (entry.state === 'sending') {
        if (Number.isFinite(claimedAt)) nextCheckAt = Math.min(nextCheckAt, claimedAt + timeout);
        continue;
      }
      if (entry.state === 'pending' && entry.responseId?.startsWith('plan-topic:')) {
        const { validateExecutionPlanTopic } = await import('./work-execution-plans.mjs');
        try { await validateExecutionPlanTopic(entry); }
        catch (error) {
          await mutateDelivery(entry.id, current => ({ ...current, state: 'cancelled', lastError: error.message }));
          continue;
        }
      }
      const availableAt = Date.parse(entry.availableAt);
      if (entry.state !== 'pending' || (Number.isFinite(availableAt) && availableAt > nowMs)) {
        if (entry.state === 'pending' && Number.isFinite(availableAt)) nextCheckAt = Math.min(nextCheckAt, availableAt);
        continue;
      }
      const leaseId = createId('lease');
      if (options.signal?.aborted) return { claim: null, nextCheckAt: Infinity };
      const delivery = await mutateDelivery(entry.id, current => ({ ...current, ...(refined ? { target: refined.target } : {}), state: 'sending', leaseId, claimedAt: now, attempts: current.attempts + 1 }));
      if (options.signal?.aborted) {
        await mutateDelivery(entry.id, current => current.leaseId === leaseId && current.state === 'sending'
          ? { ...current, state: 'pending', leaseId: '', claimedAt: '' } : current);
        return { claim: null, nextCheckAt: Infinity };
      }
      return { claim: { delivery, leaseId }, nextCheckAt };
    }
    return { claim: null, nextCheckAt };
  });
}

export async function claimSourceDelivery(options = {}) {
  return (await inspectAndClaimSourceDelivery(options)).claim;
}

export async function claimSourceDeliveryWithWait(options = {}) {
  const waitMs = Math.min(MAX_SOURCE_DELIVERY_WAIT_MS, Math.max(0, Number.parseInt(options.waitMs, 10) || 0));
  const deadline = Date.now() + waitMs;
  while (true) {
    const afterVersion = getSourceDeliverySignalVersion(options);
    const { claim, nextCheckAt } = await inspectAndClaimSourceDelivery(options);
    if (claim || !waitMs || options.signal?.aborted) return claim;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    const untilStateChange = Number.isFinite(nextCheckAt) ? Math.max(1, nextCheckAt - Date.now()) : remaining;
    const wake = await waitForSourceDeliverySignal({
      ...options,
      afterVersion,
      timeoutMs: Math.min(remaining, untilStateChange),
    });
    if (wake.reason === 'aborted') return null;
  }
}

export async function completeSourceDelivery(id, leaseId, input = {}, executionPlanDeps) {
  const { key: receiptKey, index: receiptIndex } = parseId(id);
  const before = (await requests.get(receiptKey))?.deliveries[receiptIndex];
  if (before?.responseId?.startsWith('plan-topic:') && !input.messageId) {
    throw new Error('A branch topic receipt requires its actual messageId');
  }
  const priorReceipt = before?.state === 'delivered' && before.receiptLeaseId === leaseId
    ? await findSourceDeliveryReceipt(before.sessionId, id, { legacyScan: true }) : null;
  const mutation = await queue(async () => {
    const { key, index } = parseId(id);
    const record = await requests.get(key);
    const entry = record?.deliveries[index];
    if (!entry) throw new Error('Delivery not found');
    const duplicate = entry.state === 'delivered' && entry.receiptLeaseId === leaseId;
    if (!duplicate && (!['sending', 'unknown'].includes(entry.state) || !leaseId || entry.leaseId !== leaseId)) throw new Error('Source delivery lease mismatch');
    if (!duplicate && input.messageId && !entry.target?.privateOpenId && await findSessionMeta(entry.sessionId)) {
      await updateSessionConversation(entry.sessionId, entry, { receipt: input });
    }
    return mutateDelivery(id, entry => {
    // Repeating the acknowledgement after an HTTP disconnect is harmless.
    if (entry.state === 'delivered' && entry.receiptLeaseId === leaseId) return entry;
    if (!['sending', 'unknown'].includes(entry.state) || !leaseId || entry.leaseId !== leaseId) throw new Error('Source delivery lease mismatch');
    return { ...entry, state: 'delivered', externalId: trimString(input.externalId), receiptLeaseId: leaseId,
      deliveredAt: nowIso(input.now), deliveredThreadId: trimString(input.threadId),
      deliveredMessageId: trimString(input.messageId), leaseId: '', lastError: '' };
    }, { priorReceipt, deferPublication: true });
  });
  // The committed receipt and any refined conversation address are already
  // visible to the next claim. History and UI projection must not block it.
  const delivered = mutation.entry;
  // Never put telemetry in the lease critical section or wait on SQLite to acknowledge delivery.
  for (const stage of slowCompletedDelivery(mutation.record, delivered)) {
    void observeRecentError('source-delivery', { operation: `${mutation.record.requestId}:${stage}`,
      attempt: 'confirmed', error: latencyFacts[stage][0], at: delivered.deliveredAt, sessionId: mutation.record.sessionId });
  }
  await publishDeliveryMutation(mutation);
  const { record } = mutation;
  if (record.options.scheduleId && record.options.internalOperation === 'trigger_delivery'
      && /^run_[a-f0-9]{24}$/.test(record.runId) && record.result?.state === 'completed') {
    const parts = record.deliveries.filter(part => ['content', 'attachment'].includes(part.kind));
    if (parts.length && parts.every(part => part.kind === 'content' && part.state === 'delivered')) {
      const fingerprint = createHash('sha256').update(JSON.stringify(parts.map(part => part.text))).digest('hex');
      try {
        await writeDurableJson(join(runDir(record.runId), 'automation-delivery-evidence.json'), { fingerprint });
      } catch (error) {
        await observeRecentError('source-delivery', { operation: [delivered.id, 'fingerprint'], error });
      }
    }
  }
  // Resume only after releasing the delivery lock; plan admission enqueues its
  // own source notice. A failed continuation can be retried with this receipt.
  if (delivered.responseId?.startsWith('plan-topic:')) {
    const { resumeExecutionPlanTopic } = await import('./work-execution-plans.mjs');
    await resumeExecutionPlanTopic(delivered, executionPlanDeps);
  }
  return delivered;
}

export async function failSourceDelivery(id, leaseId, error, options = {}) {
  const failed = await queue(() => mutateDelivery(id, entry => {
    // A durable failure receipt may arrive after lease expiry or after its
    // acknowledgement was committed but the HTTP response was lost.
    if (leaseId && entry.failureLeaseId === leaseId) return entry;
    if (!['sending', 'unknown'].includes(entry.state) || !leaseId || entry.leaseId !== leaseId) throw new Error('Source delivery lease mismatch');
    const retryable = options.safeToRetry === true && entry.attempts < (options.maxAttempts || 5);
    const state = retryable ? 'pending' : (options.definiteFailure === true || options.safeToRetry === true) ? 'delivery_failed' : 'unknown';
    return { ...entry, state, failureLeaseId: leaseId,
      leaseId: state === 'unknown' ? entry.leaseId : '', lastError: String(error?.message || error),
      availableAt: new Date(Date.parse(nowIso(options.now)) + (options.retryDelayMs ?? 5000)).toISOString() };
  }));
  if (!/^recent-error-(?:alert|digest):/.test(failed.responseId || '')) await observeRecentError('source-delivery', { operation: id, attempt: `report:${leaseId}`,
    error: { message: String(error?.message || error), code: options.errorCode || error?.code }, sessionId: failed.sessionId });
  if (failed.responseId?.startsWith('plan-topic:')) {
    const { resumeExecutionPlanTopic } = await import('./work-execution-plans.mjs');
    await resumeExecutionPlanTopic(failed);
  }
  return failed;
}

export async function dismissSourceDeliveryIssue(id, { issueVersion, personId = '' } = {}) {
  return queue(async () => {
    const { key, index } = parseId(id);
    const record = await requests.mutate(key, current => {
      const entry = current?.deliveries[index];
      if (!entry) throw new Error('Delivery not found');
      const issue = deliveryIssue(entry, Date.now(), { includeDismissed: true });
      // A stale browser must not hide a new failure or change a completed send.
      if (!issue) return current;
      if (!issueVersion || issue.issueVersion !== issueVersion) {
        throw Object.assign(new Error('Delivery issue changed; refresh before dismissing'), { status: 409 });
      }
      if (entry.dismissedIssue?.issueVersion === issueVersion) return current;
      const deliveries = current.deliveries.slice();
      deliveries[index] = { ...entry, dismissedIssue: { issueVersion, at: nowIso(), personId } };
      return { ...current, deliveries };
    });
    broadcastAll({ type: 'session_invalidated', sessionId: record.sessionId, deliveryIssuesChanged: true });
    return record.deliveries[index];
  });
}

export async function resolveSourceDelivery(id, resolution, executionPlanDeps) {
  const resolved = await queue(async () => {
    const current = await getSourceDelivery(id);
    // Suppression happens after claim but before calling the provider. Only
    // the holder of that exact lease may cancel a sending delivery.
    const cancellable = entry => resolution.state === 'cancelled' && (entry?.state === 'pending'
      || (entry?.state === 'sending' && resolution.leaseId && entry.leaseId === resolution.leaseId));
    if (current?.state === 'cancelled' && resolution.state === 'cancelled') return current;
    if (!current || (!['unknown', 'delivery_failed'].includes(current.state) && !cancellable(current))) {
      throw new Error('Only an unresolved delivery or a matching unsent lease can be resolved');
    }
    if (resolution.state === 'delivered') {
      const session = await findSessionMeta(current.sessionId);
      if (session?.conversation?.connector === 'feishu'
          && !sameConversation(session.conversation, session.conversation) && !resolution.messageId) {
        throw new Error('Resolving a new topic delivery requires its actual messageId');
      }
      if (session && resolution.messageId) await updateSessionConversation(current.sessionId, current, { receipt: resolution });
    }
    return mutateDelivery(id, entry => {
    if (!['unknown', 'delivery_failed'].includes(entry.state) && !cancellable(entry)) {
      throw new Error('Only an unresolved delivery or a matching unsent lease can be resolved');
    }
    if (!['delivered', 'pending', 'cancelled'].includes(resolution.state)) throw new Error('Invalid delivery resolution');
    return { ...entry, state: resolution.state, externalId: resolution.externalId || entry.externalId,
      availableAt: nowIso(), leaseId: '', resolution: resolution.reason || 'operator resolution' };
    });
  });
  if (resolved.state === 'delivered' && resolved.responseId?.startsWith('plan-topic:')) {
    const { resumeExecutionPlanTopic } = await import('./work-execution-plans.mjs');
    await resumeExecutionPlanTopic(resolved, executionPlanDeps);
  }
  return resolved;
}

export async function cancelSourceDeliveriesForSchedule(scheduleId) {
  let count = 0;
  for (const entry of await listSourceDeliveries()) {
    if (entry.scheduleId !== scheduleId || terminal(entry.state)) continue;
    await queue(() => mutateDelivery(entry.id, current => ({ ...current, state: 'cancelled', leaseId: '' })));
    count++;
  }
  return count;
}
