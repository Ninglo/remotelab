import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const home = await mkdtemp(join(tmpdir(), 'remotelab-feishu-delivery-errors-'));
setIsolatedTestHome(home);
const outbox = await import('../chat/source-deliveries.mjs');
const { processSourceDeliveryOnce } = await import('../scripts/feishu-connector.mjs');
const { classifyFeishuDeliveryError } = await import('../connectors/feishu/delivery-errors.mjs');
const { sendFeishuAttachment, loadRemoteLabReplyAttachment, MAX_FEISHU_OUTBOUND_FILE_BYTES: limit } = await import('../connectors/feishu/reply-attachments.mjs');
const apiError = (status, data) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data } });
const requestRemoteLab = async (path, { body = {} } = {}) => {
  if (path.endsWith('/claim')) return { response: { ok: true }, json: { claim: await outbox.claimSourceDelivery(body) } };
  const [, id, action] = /\/api\/source-deliveries\/([^/]+)\/(complete|fail|resolve)/.exec(path) || [];
  assert(id, path);
  const delivery = action === 'resolve' ? await outbox.resolveSourceDelivery(id, body) : action === 'complete'
    ? await outbox.completeSourceDelivery(id, body.leaseId, body)
    : await outbox.failSourceDelivery(id, body.leaseId, body.error, body);
  return { response: { ok: true }, json: { delivery } };
};
try {
  for (const [name, failure, expected] of [
    ['type-rejection', () => { throw apiError(400, { code: 230055, msg: 'The type of file upload does not match the type of message being sent.' }); }, 'delivery_failed'],
    ['resolved-rejection', () => ({ code: 230002, msg: 'The bot is not in the group.' }), 'delivery_failed'],
    ['timeout', () => { throw Object.assign(new Error('socket timed out'), { code: 'ETIMEDOUT' }); }, 'unknown'],
    ['send-timeout', () => { throw new DOMException('timed out', 'TimeoutError'); }, 'unknown'],
    ['send-abort', () => { throw new DOMException('aborted', 'AbortError'); }, 'unknown'],
    ['gateway', () => { throw apiError(502, { error: 'gateway error' }); }, 'unknown'],
    ['rate-limit', () => { throw apiError(429, { code: 99991400, msg: 'rate limited' }); }, 'pending'],
    ['monthly-quota', () => { throw apiError(429, { code: 99991403, msg: "This month's API call quota has been exceeded" }); }, 'delivery_failed'],
    ['monthly-quota-business', () => ({ code: 99991403, msg: 'monthly quota exhausted' }), 'delivery_failed'],
    ['missing-receipt', () => ({ code: 0, data: {} }), 'unknown'],
  ]) {
    const plan = { connector: 'feishu', sourceRouteId: name, target: { chatId: `chat-${name}`, messageId: 'anchor', threadId: 'topic' } };
    const first = await outbox.enqueueSourceDelivery({ sessionId: name, responseId: 'first', text: 'first answer', sourceDelivery: plan });
    const later = await outbox.enqueueSourceDelivery({ sessionId: name, responseId: 'later', text: 'later answer', sourceDelivery: plan });
    let sends = 0;
    const runtime = { config: { sourceRouteId: name, storageDir: join(home, name) },
      appClient: { im: { v1: { message: { reply: async () => { sends++; return failure(); } } } } } };
    await assert.rejects(processSourceDeliveryOnce(runtime, { requestRemoteLab }));
    const saved = await outbox.getSourceDelivery(first.id);
    assert.equal(saved.state, expected, name);
    assert.equal(saved.attempts, 1);
    if (name === 'type-rejection') assert.match(saved.lastError, /230055.*type of file upload/);
    const messageTypes = [];
    runtime.appClient.im.v1.message.reply = async ({ data }) => { sends++; messageTypes.push(data.msg_type); return { code: 0, data: { message_id: 'next-receipt' } }; };
    await processSourceDeliveryOnce(runtime, { requestRemoteLab });
    if (expected !== 'pending') await processSourceDeliveryOnce(runtime, { requestRemoteLab });
    assert.equal((await outbox.getSourceDelivery(later.id)).state, expected !== 'pending' ? 'delivered' : 'pending');
    assert.equal(sends, expected !== 'pending' ? 3 : 1, 'failed and uncertain originals are isolated; a notice and later reply proceed');
    if (expected !== 'pending') assert.deepEqual(messageTypes, ['text', 'post'], 'failure notice uses simple text independently of rich post formatting');
  }

  // Local rejections never enter the remote upload or replay an earlier text part.
  const oversizePlan = { connector: 'feishu', sourceRouteId: 'oversize', target: { chatId: 'files', messageId: 'origin' } };
  const fileRuntime = { config: { sourceRouteId: 'oversize', storageDir: join(home, 'oversize'), chatBaseUrl: 'http://localhost' } };
  const oversize = { originalName: 'report.pdf', assetId: 'a', sizeBytes: limit + 1 };
  const job = await outbox.enqueueSourceDelivery({ sessionId: 'size', responseId: 'file',
    attachments: [oversize], sourceDelivery: oversizePlan });
  await assert.rejects(processSourceDeliveryOnce(fileRuntime, { requestRemoteLab, sendFeishuAttachment }), /30 MB/);
  const rejected = await outbox.getSourceDelivery(job.id);
  assert.equal(rejected.state, 'delivery_failed');
  assert.equal(rejected.attempts, 1);
  const buffer = Buffer.alloc(limit);
  assert.equal((await loadRemoteLabReplyAttachment(fileRuntime, { buffer })).buffer.length, limit);
  const permanent = err => {
    const classified = classifyFeishuDeliveryError(err);
    return err.deliveryPhase === 'prepare' && classified.definiteFailure && !classified.safeToRetry && /30 MB/.test(classified.error);
  };
  await assert.rejects(sendFeishuAttachment(fileRuntime, {}, { buffer: Buffer.alloc(limit + 1) }), permanent);
  const realFetch = globalThis.fetch;
  try {
    for (const response of [
      new Response('small', { headers: { 'content-length': String(limit + 1) } }),
      new Response(new ReadableStream({ start(controller) { controller.enqueue(buffer); controller.enqueue(Buffer.alloc(1)); controller.close(); } })),
    ]) {
      globalThis.fetch = async () => response;
      await assert.rejects(sendFeishuAttachment(fileRuntime, {}, { assetId: 'a' }, '', { ensureAuthCookie: async () => 'mock' }), permanent);
    }
  } finally { globalThis.fetch = realFetch; }

  // Upload failure is before the message send; no user-visible send is ambiguous.
  const plan = { connector: 'feishu', sourceRouteId: 'upload-failure', target: { chatId: 'upload-chat', messageId: 'anchor', threadId: 'topic' } };
  const first = await outbox.enqueueSourceDelivery({ sessionId: 'upload', responseId: 'upload', attachments: [{ originalName: 'clip.mp4', mimeType: 'video/mp4', data: Buffer.from('video').toString('base64') }], sourceDelivery: plan });
  let uploads = 0;
  let sends = 0;
  const runtime = { config: { sourceRouteId: 'upload-failure', storageDir: join(home, 'upload') },
    appClient: { im: { v1: {
      file: { create: async () => { uploads++; throw Object.assign(new Error('upload connection reset'), { code: 'ECONNRESET' }); } },
      message: { reply: async () => { sends++; return { code: 0, data: { message_id: 'unexpected' } }; } },
    } } } };
  await assert.rejects(processSourceDeliveryOnce(runtime, { requestRemoteLab, sendFeishuAttachment }));
  assert.equal((await outbox.getSourceDelivery(first.id)).state, 'pending');
  assert.equal(uploads, 1);
  assert.equal(sends, 0);

  // The controller drops a failure acknowledgement during shutdown. Only
  // the second file, still in preparation, may be attempted after restart.
  {
    const route = 'partial-batch';
    const config = { sourceRouteId: route, storageDir: join(home, route) };
    const published = [];
    const controller = async (path, opts) => {
      if (path.endsWith('/fail')) opts.body.retryDelayMs = 0;
      return requestRemoteLab(path, opts);
    };
    const appClient = { im: { v1: {
      file: { create: async ({ data }) => ({ file_key: data.file_name }) },
      message: { reply: async ({ data }) => {
        published.push(JSON.parse(data.content).file_key);
        return { data: { message_id: 'file-' + published.length } };
      } },
    } } };
    const batch = await outbox.enqueueSourceDelivery({ sessionId: route, responseId: route, text: 'body',
      sourceDelivery: { ...plan, sourceRouteId: route },
      attachments: [{ originalName: 'one.txt', data: 'YQ==' }, { originalName: 'two.txt', assetId: 'two' }] });
    const helpers = { requestRemoteLab: controller, sendFeishuText: async (_r, _s, text) => {
      published.push(text); return { message_id: 'body' };
    } };
    config.chatBaseUrl = 'https://fixture.invalid';
    const before = { config, appClient };
    await processSourceDeliveryOnce(before, helpers);
    await processSourceDeliveryOnce(before, helpers);
    const original = globalThis.fetch;
    let reads = 0;
    let failed;
    try {
      globalThis.fetch = async () => {
        if (++reads === 1) throw new DOMException('read timed out', 'TimeoutError');
        return new Response('second');
      };
      helpers.sendFeishuAttachment = (...args) => sendFeishuAttachment(...args, { ensureAuthCookie: async () => 'fixture' });
      await assert.rejects(processSourceDeliveryOnce(before, { ...helpers, requestRemoteLab: async (path, opts) => {
        if (path.endsWith('/fail')) {
          failed = path.split('/').at(-2);
          return { response: { ok: false, status: 503 } };
        }
        return controller(path, opts);
      } }), /read timed out/);
      assert.equal((await outbox.getSourceDelivery(failed)).state, 'sending');
      assert.deepEqual(published, ['body', 'one.txt']);
      const restarted = { config, appClient };
      await processSourceDeliveryOnce(restarted, { ...helpers, receiptReplayOptions: { now: Date.now() + 60000 } });
      assert.equal((await outbox.getSourceDelivery(batch.id)).attempts, 1);
      const recovered = await outbox.getSourceDelivery(failed);
      assert.equal(recovered.state, 'delivered');
      assert.equal(recovered.attempts, 2);
      assert.equal(reads, 2);
      assert.deepEqual(published, ['body', 'one.txt', 'two.txt']);
      assert.equal(await processSourceDeliveryOnce(restarted, helpers), null);
    } finally { globalThis.fetch = original; }
  }

  // A known rejection must survive a lost controller acknowledgement and a
  // restarted connector, including a lease expiring before evidence is replayed.
  for (const commitFailure of [false, true]) {
    const route = `failure-receipt-${commitFailure}`;
    const plan = { connector: 'feishu', sourceRouteId: route, target: { chatId: route, messageId: 'anchor', threadId: 'topic' } };
    const first = await outbox.enqueueSourceDelivery({ sessionId: route, responseId: 'first', text: 'rejected', sourceDelivery: plan });
    const later = await outbox.enqueueSourceDelivery({ sessionId: route, responseId: 'later', text: 'still needs delivery', sourceDelivery: plan });
    const config = { sourceRouteId: route, storageDir: join(home, route) };
    let rejectedSends = 0;
    const rejecting = { config, appClient: { im: { v1: { message: { reply: async () => {
      rejectedSends++;
      throw apiError(400, { code: 230055, msg: 'wrong media type' });
    } } } } } };
    await assert.rejects(processSourceDeliveryOnce(rejecting, { requestRemoteLab: async (path, options) => {
      if (path.endsWith('/fail')) {
        if (commitFailure) await requestRemoteLab(path, options);
        return { response: { ok: false, status: 503 }, json: { error: 'controller unavailable' } };
      }
      return requestRemoteLab(path, options);
    } }));
    if (!commitFailure) {
      const independent = await outbox.claimSourceDelivery({ connector: 'feishu', sourceRouteId: route, now: '2035-01-01T00:00:00Z' });
      assert.equal((await outbox.getSourceDelivery(first.id)).state, 'unknown');
      // Expiring the old lease now also releases the next message. This fixture
      // only claimed it (no send), so return it for the restarted sender.
      if (independent) await outbox.failSourceDelivery(independent.delivery.id, independent.leaseId,
        'fixture did not start sending', { safeToRetry: true, retryDelayMs: 0 });
    }
    const restarted = { config };
    const helpers = { requestRemoteLab, receiptReplayOptions: { now: Date.now() + 60000 }, sendFeishuText: async (_runtime, target, text) => {
      if (!target.deliveryNotice) assert.equal(text, 'still needs delivery');
      return { message_id: 'after-restart' };
    } };
    await processSourceDeliveryOnce(restarted, helpers);
    await processSourceDeliveryOnce(restarted, helpers);
    assert.equal((await outbox.getSourceDelivery(first.id)).state, 'delivery_failed', 'replay preserves definite rejection evidence');
    assert.equal((await outbox.getSourceDelivery(later.id)).state, 'delivered');
    assert.equal(rejectedSends, 1, 'recovery only replays acknowledgement, never the rejected send');
  }
  // Real sender/outbox integration: a routing receipt replaces only this Bot's
  // old outcome. A failed DELETE survives restart without another external POST.
  const route = 'routing-reaction-replacement';
  const reactionPlan = { connector: 'feishu', sourceRouteId: route,
    target: { chatId: route, messageId: 'original-input', conversationKind: 'main' } };
  const config = { sourceRouteId: route, storageDir: join(home, route) };
  const creates = [], deletes = [];
  let failCleanup = true;
  const reactionHelpers = { requestRemoteLab,
    addProcessingReaction: async (_runtime, summary, emoji) => {
      creates.push([summary.messageId, emoji]); return { reactionId: `own-${emoji}` };
    },
    removeProcessingReaction: async (_runtime, messageId, reactionId) => {
      assert.equal(reactionId, 'own-THANKS');
      if (failCleanup) throw new Error('temporary DELETE failure');
      deletes.push([messageId, reactionId]);
    } };
  const before = await outbox.enqueueSourceDelivery({ sessionId: route, responseId: 'before',
    reaction: 'THANKS', sourceDelivery: reactionPlan });
  await processSourceDeliveryOnce({ config }, reactionHelpers);
  assert.equal((await outbox.getSourceDelivery(before.id)).state, 'delivered');
  const handoff = await outbox.enqueueSourceDelivery({ sessionId: route, responseId: 'handoff',
    reaction: 'Get', reactionStage: 2, sourceDelivery: reactionPlan });
  await processSourceDeliveryOnce({ config }, reactionHelpers);
  assert.equal((await outbox.getSourceDelivery(handoff.id)).state, 'sending');
  failCleanup = false;
  await processSourceDeliveryOnce({ config }, { ...reactionHelpers,
    receiptReplayOptions: { now: Date.now() + 60000 } });
  assert.equal((await outbox.getSourceDelivery(handoff.id)).state, 'delivered');
  assert.deepEqual(creates, [['original-input', 'THANKS'], ['original-input', 'Get']]);
  assert.deepEqual(deletes, [['original-input', 'own-THANKS']]);
  const late = await outbox.enqueueSourceDelivery({ sessionId: route, responseId: 'late',
    reaction: 'OnIt', sourceDelivery: reactionPlan });
  await processSourceDeliveryOnce({ config }, reactionHelpers);
  assert.equal((await outbox.getSourceDelivery(late.id)).state, 'cancelled');
  assert.equal(creates.length, 2, 'late initial feedback cannot replace the routing receipt');
  console.log('Feishu delivery errors: rejection and uncertainty, safe retries, restart-safe reaction replacement passed');
} finally {
  await rm(home, { recursive: true, force: true });
}
