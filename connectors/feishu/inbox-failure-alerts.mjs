import { createHash } from 'node:crypto';
import { createRecordStore, serialQueue } from '../../lib/durable-records.mjs';

export const INBOX_FAILURE_ALERT_INTERVAL_MS = 3 * 60 * 60 * 1000;

export function inboxFailureAlertKey(route, entry) {
  const source = entry.summary || {};
  const error = String(entry.lastError || entry.admissionFailure || 'retry_exhausted')
    .replace(/[a-f0-9]{24,}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi, '<id>');
  return createHash('sha256').update(JSON.stringify([
    route, source.tenantKey, source.chatId, source.sourceKind || source.eventType || 'message',
    source.sender?.openId, error,
  ])).digest('hex').slice(0, 24);
}

// Pause the incident, not its individual source events or unrelated monitoring.
// Retain receipts and pending delivery identity when changing the pause state.
export async function setInboxFailureAlertPause(root, route, entry, pause) {
  return createRecordStore(root).mutate(inboxFailureAlertKey(route, entry), current => ({
    ...current, pause: pause ? { ...pause, at: new Date().toISOString() } : null,
  }));
}

// An outage can affect unrelated chats. Only a prepared message submission
// with the same timeout qualifies; never group process interruptions or card actions.
export function submissionTimeoutKey(route, entry) {
  const source = entry.summary;
  const tenant = source?.tenantKey || source?.sender?.tenantKey;
  if (!route || !tenant || (source.sourceKind || source.eventType) !== 'im.message.receive_v1'
      || entry.submission?.mode !== 'execute' || entry.crashAttempts
      || entry.lastError !== 'The operation was aborted due to timeout') return null;
  return createHash('sha256').update(JSON.stringify(['submission_timeout', route, tenant]))
    .digest('hex').slice(0, 24);
}

// This opt-in pause ages out after one quiet alert interval, even across restarts.
export async function setSubmissionTimeoutPause(root, route, entry, pause, now = Date.now()) {
  const key = submissionTimeoutKey(route, entry);
  if (!key || !entry.receipt?.retryExhausted) throw new Error('Expected an exhausted Feishu submission timeout');
  return createRecordStore(root).mutate(key, current => ({
    ...current, pause: pause ? { ...pause, at: new Date(now).toISOString(),
      until: now + INBOX_FAILURE_ALERT_INTERVAL_MS } : null,
  }));
}

// Source events retain separate inbox records. Group reminders share one durable
// incident and survive reconnects; an uncertain enqueue retries the same ID.
export function createInboxFailureAlerts(root, { now = Date.now } = {}) {
  const store = createRecordStore(root);
  const serial = serialQueue();
  return (route, entry, enqueue) => serial(async () => {
    const timestamp = now();
    const scope = submissionTimeoutKey(route, entry);
    const localKey = inboxFailureAlertKey(route, entry);
    const local = await store.get(localKey);
    const shared = scope && await store.get(scope);
    if (shared?.pause?.until > timestamp) {
      const until = timestamp + INBOX_FAILURE_ALERT_INTERVAL_MS;
      await store.mutate(scope, current => current?.pause?.until > timestamp
        ? { ...current, pause: { ...current.pause, until } } : current);
      return { suppressed: true, reason: 'submission_timeout_paused', incidentKey: scope, until };
    }
    if (local?.pause) return { suppressed: true, reason: 'incident_paused', incidentKey: localKey };

    // Preserve a pre-upgrade enqueue's identity. Future submission timeouts share
    // the route and tenant, including when a different chat reports the next one.
    const key = scope && !local?.pending ? scope : localKey;
    const grouped = key === scope;
    let record = grouped ? shared : local;
    const last = record?.lastSeenAt ?? record?.lastAlertAt ?? local?.lastAlertAt;
    if (!record?.pending && last != null && timestamp - last < INBOX_FAILURE_ALERT_INTERVAL_MS) {
      if (grouped) await store.mutate(key, current => ({ ...current, lastSeenAt: timestamp }));
      return { suppressed: true, reason: 'same_incident_within_three_hours', incidentKey: key };
    }
    if (!record?.pending) record = await store.mutate(key, current => ({
      ...current, pending: { startedAt: timestamp, responseId: `feishu-inbox-incident:${key}:${timestamp}`,
        ...(grouped ? { firstMessageId: entry.id } : {}) },
    }));
    // A lost enqueue acknowledgement must replay both the same ID and the same
    // message body, even if the next event belongs to a different conversation.
    const result = await enqueue(record.pending.responseId, record.pending.firstMessageId);
    await store.mutate(key, current => ({ ...current, lastAlertAt: record.pending.startedAt,
      ...(grouped ? { lastSeenAt: timestamp } : {}), pending: null, deliveryId: result.deliveryId || '' }));
    return result;
  });
}
