import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const root = await mkdtemp(join(tmpdir(), 'feishu-admission-timeout-'));
setIsolatedTestHome(root);
const original = globalThis.fetch;
try {
  const { submitRemoteLabRequest } = await import('../scripts/feishu-connector.mjs');
  const { CHAT_PORT } = await import('../lib/config.mjs');
  const { requests } = await import('../chat/requests.mjs');
  const config = { storageDir: root, sourceRouteId: 'bot', chatBaseUrl: 'http://127.0.0.1:' + CHAT_PORT };
  const runtime = { config, authCookie: 'fixture' };
  const summary = { messageId: 'om_test', tenantKey: 'tenant', chatId: 'chat', chatType: 'p2p',
    sender: { openId: 'person', senderType: 'user' } };
  const sourceContext = { ...summary, connector: 'feishu', sourceRouteId: 'bot' };
  const sourceDelivery = { connector: 'feishu', sourceRouteId: 'bot', target: { ...summary } };
  const payload = { requestId: 'feishu:om_test', text: 'task', sourceContext, sourceDelivery };
  const submit = (patch = {}, sessionId = 'session', retryAfterTimeout = false) => submitRemoteLabRequest(runtime, summary,
    { retryAfterTimeout, prepared: { mode: 'execute', sessionId, payload: { ...payload, ...patch }, receipt: { externalTriggerId: 'thread' } } });
  const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  let failure = timeout;
  let posts = 0;
  globalThis.fetch = async () => { posts++; throw failure; };
  await assert.rejects(submit(), err => err === timeout, 'no receipt retains the original failure');
  const accept = (sessionId, authenticated) => requests.accept({ sessionId, requestId: payload.requestId,
    text: payload.text, options: { feishuConnectorAuthenticated: authenticated, sourceContext }, deliveryPlan: sourceDelivery });
  const { record } = await accept('session', true);
  const late = await submit({}, 'session', true);
  assert.equal(late.admissionRecovered, true);
  assert.equal(posts, 1, 'late durable acceptance avoids a second POST during retry');
  const restored = await submit();
  assert.equal(posts, 2);
  assert.equal(restored.admissionRecovered, true);
  assert.equal(restored.runId, record.runId);
  assert.equal(restored.externalTriggerId, 'thread');
  assert.equal((await requests.get(record.key)).result, null, 'no execution outcome is inferred');
  await accept('unauthenticated', false);
  await assert.rejects(submit({}, 'unauthenticated'), err => err === timeout);
  for (const patch of [{ text: 'changed' }, { sourceContext: { ...sourceContext, tenantKey: 'other' } },
    { sourceDelivery: { ...sourceDelivery, target: { chatId: 'other' } } }, { attachments: [{}] }, { feishuCompare: {} }]) {
    await assert.rejects(submit(patch), err => err === timeout);
  }
  await requests.mutate(record.key, current => ({ ...current, result: { state: 'failed' },
    releasedAt: new Date().toISOString(), postCompletionPending: false }));
  await requests.archiveFinished(record.key);
  assert.ok(!(await requests.active()).some(x => x.key === record.key));
  assert.equal((await submit()).admissionRecovered, true, 'completed and archived admissions also survive lost acknowledgements');
  failure = new Error('rejection');
  await assert.rejects(submit(), err => err === failure);
  failure = timeout;
  config.chatBaseUrl = 'https://other.invalid';
  await assert.rejects(submit(), err => err === timeout);
  console.log('Feishu local admission timeout receipt and isolation checks passed');
} finally {
  globalThis.fetch = original;
  await rm(root, { recursive: true, force: true });
}
