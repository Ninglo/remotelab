import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createInboxFailureAlerts, setInboxFailureAlertPause, setSubmissionTimeoutPause,
  INBOX_FAILURE_ALERT_INTERVAL_MS } from '../connectors/feishu/inbox-failure-alerts.mjs';

const root = await mkdtemp(join(tmpdir(), 'inbox-alerts-'));
try {
  let clock = 1_000_000, calls = 0;
  const entry = { id: 'event-one', lastError: 'duplicate identity', summary: {
    sourceKind: 'personal_chat_entered', chatId: 'private', tenantKey: 'tenant', sender: { openId: 'one' },
  } };
  let notify = createInboxFailureAlerts(root, { now: () => clock });
  const send = async id => { calls++; return { deliveryId: id }; };
  await Promise.all(Array.from({ length: 5 }, (_, i) => notify('bot', { ...entry, id: `event-${i}` }, send)));
  assert.equal(calls, 1, 'different source event IDs share the same incident');
  notify = createInboxFailureAlerts(root, { now: () => clock });
  clock += INBOX_FAILURE_ALERT_INTERVAL_MS - 1;
  assert.equal((await notify('bot', entry, send)).suppressed, true, 'restart retains the cooldown');
  clock++;
  await notify('bot', entry, send);
  assert.equal(calls, 2, 'one reminder is allowed after three hours');
  await notify('bot', { ...entry, lastError: 'different failure' }, send);
  assert.equal(calls, 3, 'a different failure remains visible');
  const uncertain = { ...entry, lastError: 'lost enqueue acknowledgement' };
  let firstId;
  await assert.rejects(notify('bot', uncertain, async id => { firstId = id; throw Error('lost acknowledgement'); }));
  notify = createInboxFailureAlerts(root, { now: () => clock + 1000 });
  await notify('bot', uncertain, async id => { assert.equal(id, firstId, 'retry reuses the durable delivery ID'); return { deliveryId: id }; });
  await setInboxFailureAlertPause(root, 'bot', entry, { reason: 'operator requested pause', requestId: 'test-pause' });
  clock += 2 * INBOX_FAILURE_ALERT_INTERVAL_MS;
  notify = createInboxFailureAlerts(root, { now: () => clock });
  assert.equal((await notify('bot', { ...entry, id: 'new-source-event' }, send)).reason, 'incident_paused',
    'a pause survives restarts, new event IDs and the three-hour window');
  assert.equal(calls, 3, 'paused incident never queues another notification');
  await notify('bot', { ...entry, lastError: 'unrelated incident during pause' }, send);
  assert.equal(calls, 4, 'unrelated incidents remain enabled');
  await setInboxFailureAlertPause(root, 'bot', entry, null);
  await notify('bot', entry, send);
  assert.equal(calls, 5, 'an explicit resume permits the existing incident again');
  const timedOut = { id: 'exhausted', attempts: 5, lastError: 'The operation was aborted due to timeout',
    submission: { mode: 'execute' }, receipt: { retryExhausted: true },
    summary: { tenantKey: 'one', eventType: 'im.message.receive_v1', chatId: 'group', sender: { openId: 'a' } } };
  const another = { ...timedOut, id: 'another', summary: { ...timedOut.summary, chatId: 'p2p', sender: { openId: 'b' } } };
  await notify('bot', timedOut, send);
  await setSubmissionTimeoutPause(root, 'bot', timedOut, { requestId: 'incident' }, clock);
  clock += INBOX_FAILURE_ALERT_INTERVAL_MS - 1;
  assert.equal((await notify('bot', another, send)).reason, 'submission_timeout_paused');
  notify = createInboxFailureAlerts(root, { now: () => clock });
  clock += 2;
  assert.equal((await notify('bot', timedOut, send)).reason, 'submission_timeout_paused',
    'the last matching failure extends the quiet interval across restarts');
  assert.equal(calls, 6);
  for (const [route, item] of [
    ['other', another], ['bot', { ...another, summary: { ...another.summary, tenantKey: 'two' } }],
    ['bot', { ...another, lastError: 'different failure' }], ['bot', { ...another, crashAttempts: 1 }],
    ['bot', { ...another, summary: { ...another.summary, sourceKind: 'choice_card' } }],
    ['bot', { ...another, submission: undefined, summary: { ...another.summary, chatId: 'before' } }],
  ]) assert.ok((await notify(route, item, send)).deliveryId, 'unrelated alerts still enqueue');
  await assert.rejects(setSubmissionTimeoutPause(root, 'bot', entry, {}, clock), /exhausted/);
  clock += INBOX_FAILURE_ALERT_INTERVAL_MS;
  assert.ok((await notify('bot', timedOut, send)).deliveryId, 'a new outage alerts after a quiet interval');
  await setSubmissionTimeoutPause(root, 'bot', timedOut, { requestId: 'second' }, clock);
  await setSubmissionTimeoutPause(root, 'bot', timedOut, null, clock);
  assert.equal((await notify('bot', another, send)).reason, 'same_incident_within_three_hours',
    'manual resume removes the pause but preserves the previous alert');
  const alerts = [];
  const capture = async (id, first) => { alerts.push({ id, first }); return { deliveryId: id }; };
  await Promise.all(Array.from({ length: 7 }, (_, i) => notify('new-route', { ...timedOut, id: 'event-' + i,
    summary: { ...timedOut.summary, chatId: 'group-' + i % 5, sender: { openId: 'user-' + i % 5 } } }, capture)));
  assert.equal(alerts.length, 1, 'seven events across five chats produce one group alert');
  assert.equal(alerts[0].first, 'event-0');
  notify = createInboxFailureAlerts(root, { now: () => clock });
  for (let i = 0; i < 3; i++) {
    clock += INBOX_FAILURE_ALERT_INTERVAL_MS - 1;
    assert.equal((await notify('new-route', another, capture)).suppressed, true,
      'continuous failure stays quiet even over multiple intervals');
  }
  clock += INBOX_FAILURE_ALERT_INTERVAL_MS;
  await notify('new-route', another, capture);
  assert.equal(alerts.length, 2, 'three quiet hours rearm the next incident');
  let lost;
  await assert.rejects(notify('lost', timedOut, async (...args) => { lost = args; throw Error('ack lost'); }));
  notify = createInboxFailureAlerts(root, { now: () => clock });
  await notify('lost', another, async (...args) => {
    assert.deepEqual(args, lost, 'different chat keeps both the original alert ID and sample');
    return { deliveryId: 'reconciled' };
  });
  await setInboxFailureAlertPause(root, 'isolated', timedOut, { requestId: 'pause-one-chat' });
  assert.equal((await notify('isolated', timedOut, send)).reason, 'incident_paused');
  assert.ok((await notify('isolated', another, send)).deliveryId, 'existing per-chat pauses stay scoped');
  console.log('Feishu inbox alert grouping, three-hour persistence and uncertain delivery recovery: passed');
} finally {
  await rm(root, { recursive: true, force: true });
}
