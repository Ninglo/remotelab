import { loadConnectorMessageIndex } from '../lib/connector-message-index.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';
import { createConnectorInbox } from '../lib/connector-inbox.mjs';

const home = await mkdtemp(join(tmpdir(), 'feishu-ingress-dispatch-'));
setIsolatedTestHome(home);
const { handleMessage, buildFeishuInboxKey, initializeInbox, submitRemoteLabRequest } = await import('../scripts/feishu-connector.mjs');
const { resolveFeishuGroupSettings } = await import('../connectors/feishu/group-settings.mjs');
const runtime = {
  config: { storageDir: home, sourceRouteId: 'bot', responsePolicy: { group: 'all' } },
  storagePaths: { messageIndexPath: join(home, 'message-index.json') },
  botIdentity: { openId: 'self' },
};
const base = { chatId: 'chat', chatType: 'group', messageType: 'text', tenantKey: 'tenant',
  messageText: 'task', sender: { senderType: 'user', openId: 'human' }, mentions: [{ openId: 'self' }] };
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const withinDeadline = async (promise, label) => {
  let timeout;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(label)), 750);
    })]);
  } finally { clearTimeout(timeout); }
};
let inbox;
const blocked = deferred();
try {
  const entered = deferred();
  const independent = deferred();
  const submitted = [];
  const helpers = {
    addProcessingReaction: async () => {},
    submitRemoteLabRequest: async (_runtime, summary) => {
      submitted.push(summary.messageId);
      if (summary.messageId === 'blocked') { entered.resolve(); await blocked.promise; }
      if (summary.messageId === 'independent') independent.resolve();
      return { sessionId: `session-${summary.threadId}` };
    },
  };
  const first = handleMessage(runtime, { ...base, messageId: 'blocked', threadId: 'a' }, 'test', helpers);
  await withinDeadline(entered.promise, 'first input did not enter transport');
  const second = handleMessage(runtime, { ...base, messageId: 'independent', threadId: 'b' }, 'test', helpers);
  try {
    await withinDeadline(independent.promise, 'independent topic was blocked by another topic transport');
  } finally { blocked.resolve(); await Promise.all([first, second]); }
  assert.deepEqual(submitted, ['blocked', 'independent']);

  assert.equal(buildFeishuInboxKey({ ...base, threadId: 'a' }), buildFeishuInboxKey({ ...base, topicId: 'a' }));
  assert.notEqual(buildFeishuInboxKey({ ...base, threadId: 'a' }), buildFeishuInboxKey({ ...base, threadId: 'b' }));
  assert.notEqual(buildFeishuInboxKey(base), buildFeishuInboxKey({ ...base, threadId: 'a' }));
  assert.notEqual(buildFeishuInboxKey(base), buildFeishuInboxKey({ ...base, tenantKey: 'other' }));
  const comment = { sourceKind: 'document_comment', fileType: 'docx', fileToken: 'file', commentId: 'a' };
  assert.notEqual(buildFeishuInboxKey(comment), buildFeishuInboxKey({ ...comment, commentId: 'b' }));

  const attempts = [];
  inbox = createConnectorInbox(join(home, 'inbox'), {
    conversationKey: entry => buildFeishuInboxKey(entry.summary),
    onError: () => {},
    process: async entry => {
      attempts.push(entry.id);
      if (entry.id === 'failed') throw new Error('main admission unavailable');
      return {};
    },
  });
  await inbox.accept('failed', { summary: { ...base, threadId: 'a' } });
  await inbox.accept('same-topic', { summary: { ...base, topicId: 'a' } });
  await inbox.accept('other-topic', { summary: { ...base, threadId: 'b' } });
  inbox.start();
  await inbox.idle();
  assert.deepEqual(attempts, ['failed', 'other-topic'], 'transport retries fence only their own conversation');
  const pending = await inbox.store.active();
  assert.deepEqual(pending.map(entry => entry.id), ['failed', 'same-topic']);
  inbox.stop(); await inbox.idle();

  const firstHttp = deferred();
  const releaseHttp = deferred();
  const nextHttp = deferred();
  const received = [];
  let rejectObservation = false;
  let rejectAdmission = false;
  let bindingMode = null;
  let boundSystemPrompt;
  const admissionCalls = [];
  const observations = [];
  const notices = [];
  const retryPackets = [];
  const server = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    const body = text ? JSON.parse(text) : {};
    response.setHeader('content-type', 'application/json');
    if (bindingMode) {
      admissionCalls.push([request.method, request.url]);
      if (request.url === '/api/session-conversations/resolve') {
        assert.equal(body.includeFeishuAdmission, true);
        response.end(JSON.stringify({ sessionId: 'bound-fixture', ...(bindingMode === 'metadata'
          ? { admissionSession: { id: 'bound-fixture', tool: 'agy-us', systemPrompt: boundSystemPrompt } } : {}) }));
        return;
      }
      if (request.method === 'GET' && request.url === '/api/sessions/bound-fixture') {
        response.end(JSON.stringify({ session: { id: 'bound-fixture', systemPrompt: boundSystemPrompt } }));
        return;
      }
      if (request.url === '/api/sessions/bound-fixture/messages') {
        if (bindingMode === 'metadata') {
          assert.equal(body.text, base.messageText);
          assert.equal(body.sourceContext.agyUsText, base.messageText);
        }
        response.statusCode = 202;
        response.end(JSON.stringify({ response: { id: body.requestId }, run: { id: 'bound-run' } }));
        return;
      }
    }
    if (rejectObservation && request.url === '/api/session-conversations/resolve') {
      response.end(JSON.stringify({ sessionId: 'origin-session', threadOriginRunId: 'origin-run' }));
      return;
    }
    if (rejectObservation && request.url === '/api/sessions/origin-session') {
      response.end(JSON.stringify({ session: { id: 'origin-session' } }));
      return;
    }
    if (rejectObservation && request.url?.endsWith('/observations')) {
      observations.push(body);
      response.statusCode = 400;
      response.end(JSON.stringify({ error: 'Observation source does not match the bound Feishu conversation',
        code: 'FEISHU_OBSERVATION_SOURCE_MISMATCH' }));
      return;
    }
    if (rejectAdmission && request.url?.endsWith('/messages')) {
      response.statusCode = 400;
      response.end(JSON.stringify({ error: 'Fixture admission rejected', code: 'FIXTURE_ADMISSION_REJECTED' }));
      return;
    }
    if (request.url === '/api/source-deliveries') {
      notices.push(body);
      // Lose the first queue acknowledgement: retry only the same notice.
      response.statusCode = notices.length === 1 ? 503 : 202;
      response.end(JSON.stringify(notices.length === 1 ? { error: 'temporarily unavailable' }
        : { delivery: { id: 'failure-notice' } }));
      return;
    }
    if (request.method === 'GET' && request.url?.endsWith('/source-context')) {
      response.end(JSON.stringify({ sourceContext: { message: null } }));
      return;
    }
    if (request.url === '/api/sessions') {
      response.end(JSON.stringify({ session: { id: body.externalTriggerId.split(':').at(-1) } }));
      return;
    }
    if (body.requestId === 'feishu:retry-prepared') {
      retryPackets.push(body);
      if (retryPackets.length === 1) received.push(body.requestId);
      response.statusCode = retryPackets.length === 1 ? 503 : 202;
      response.end(JSON.stringify(retryPackets.length === 1 ? { error: 'admission acknowledgement lost' }
        : { response: { id: body.requestId }, run: { id: 'same-run' }, duplicate: true }));
      return;
    }
    received.push(body.requestId);
    if (body.requestId === 'feishu:http-0') { firstHttp.resolve(); await releaseHttp.promise; }
    if (body.requestId === 'feishu:http-1') nextHttp.resolve();
    response.statusCode = 202;
    response.end(JSON.stringify({ response: { id: body.requestId }, run: { id: `run-${body.requestId}` } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const httpRoot = join(home, 'http');
  const httpRuntime = {
    config: { ...runtime.config, storageDir: httpRoot, sessionFolder: home, runtimeSelectionMode: 'pinned',
      sessionTool: 'codex', accessPolicy: { mode: 'all' }, chatBaseUrl: `http://127.0.0.1:${server.address().port}` },
    storagePaths: { eventsLogPath: join(httpRoot, 'events.jsonl'), knownSendersPath: join(httpRoot, 'senders.json'),
      messageIndexPath: join(httpRoot, 'index.json') },
    authCookie: 'isolated-test', botIdentity: runtime.botIdentity,
  };
  inbox = initializeInbox(httpRuntime);
  try {
    inbox.start();
    await inbox.accept('http-0', { summary: { ...base, messageId: 'http-0', threadId: 'http-0' }, sourceLabel: 'test' });
    await withinDeadline(firstHttp.promise, 'real Inbox did not submit its first event immediately');
    inbox.stop();
    await Promise.all(Array.from({ length: 8 }, (_, index) => inbox.accept(`http-${index + 1}`, {
      summary: { ...base, messageId: `http-${index + 1}`, threadId: `http-${index + 1}`,
        sender: { ...base.sender, openId: `sender-${index + 1}` } }, sourceLabel: 'test',
    })));
    inbox.start();
    await withinDeadline(nextHttp.promise, 'real Inbox held an independent topic behind a slow HTTP admission');
    releaseHttp.resolve();
    await inbox.idle();
    assert.equal(received.length, 9);
    assert.equal(new Set(received).size, 9);
    assert.equal((await inbox.store.active()).length, 0);
    const known = JSON.parse(await readFile(httpRuntime.storagePaths.knownSendersPath, 'utf8'));
    assert.equal(Object.keys(known.senders).length, 9, 'concurrent ingress preserves every sender index update');
    const index = await loadConnectorMessageIndex(httpRuntime.storagePaths.messageIndexPath);
    assert.equal(Object.keys(index.records).length, 18, 'all inbound and thread bindings survive concurrent handoffs');
    inbox.stop(); await inbox.idle();
    const uncertain = await inbox.accept('retry-prepared', { summary: {
      ...base, messageId: 'retry-prepared', threadId: 'retry-topic',
    }, sourceLabel: 'test' });
    await inbox.tick(); await inbox.idle();
    const frozen = (await inbox.store.get(uncertain.key)).submission;
    assert.equal(frozen.mode, 'execute');
    httpRuntime.config.replyPolicy = { group: 'inline' };
    httpRuntime.requestRemoteLab = async () => assert.fail('a prepared retry must not resolve its Session again');
    inbox = initializeInbox(httpRuntime);
    await inbox.store.mutate(uncertain.key, current => ({ ...current, nextAttemptAt: 0 }));
    await inbox.tick(); await inbox.idle();
    assert.equal(retryPackets.length, 2);
    assert.deepEqual(retryPackets[0], retryPackets[1], 'cold retry preserves the exact accepted payload');
    const recovered = await inbox.store.get(uncertain.key);
    assert.equal(recovered.receipt.sessionId, frozen.sessionId);
    assert.equal(recovered.receipt.duplicate, true);
    assert.equal(recovered.receipt.runId, 'same-run');
    const connectorApi = async (path, data) => {
      const response = await fetch(httpRuntime.config.chatBaseUrl + path, { method: data?.method || 'GET',
        ...(data?.body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data.body) } : {}) });
      return { response, json: await response.json() };
    };
    httpRuntime.requestRemoteLab = connectorApi;
    const boundSummary = { ...base, threadId: 'bound-thread', conversationKind: 'thread' };
    boundSystemPrompt = resolveFeishuGroupSettings(httpRuntime.config, boundSummary).systemPrompt;
    bindingMode = 'metadata';
    assert.equal((await submitRemoteLabRequest(httpRuntime, { ...boundSummary, messageId: 'metadata-input' })).runId, 'bound-run');
    assert.deepEqual(admissionCalls, [['POST', '/api/session-conversations/resolve'], ['POST', '/api/sessions/bound-fixture/messages']],
      'bound topics no longer read the entire Session before submitting to the model');
    admissionCalls.length = 0;
    const missingAttachment = await handleMessage(httpRuntime, { ...boundSummary, messageId: 'image-followup',
      messageType: 'post', imageKeys: ['fixture-image'], messageText: '[image] can you read this?' }, 'test', {
      queueFeishuReply: async (_runtime, summary, text) => ({ text, threadId: summary.threadId }),
    });
    assert.match(missingAttachment.text, /附件读取失败/);
    assert.equal(missingAttachment.threadId, boundSummary.threadId);
    assert.ok(!admissionCalls.some(([, path]) => path.endsWith('/messages')));
    admissionCalls.length = 0;
    bindingMode = 'legacy';
    assert.equal((await submitRemoteLabRequest(httpRuntime, { ...boundSummary, messageId: 'legacy-input' })).runId, 'bound-run');
    assert.ok(admissionCalls.some(([method, path]) => method === 'GET' && path === '/api/sessions/bound-fixture'), 'older control planes still work');
    bindingMode = null;
    rejectObservation = true;
    rejectAdmission = true;
    httpRuntime.requestRemoteLab = async (path, options = {}) => {
      const response = await fetch(`${httpRuntime.config.chatBaseUrl}${path}`, {
        method: options.method || 'GET', headers: { 'content-type': 'application/json' },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      });
      return { response, json: await response.json() };
    };
    httpRuntime.config.groups = { chat: { participationMode: 'active', participationStatusCard: false } };
    const rejectedEnvelope = { summary: { ...base, messageId: 'rejected', threadId: 'ambient-topic' }, sourceLabel: 'test' };
    const rejected = await inbox.accept('rejected', rejectedEnvelope);
    await inbox.tick(); await inbox.idle();
    assert.equal(observations.length, 0, 'rejected input does not start optional feedback');
    assert.equal(notices.length, 1);
    const pendingFailure = await inbox.store.get(rejected.key);
    assert.match(pendingFailure.admissionFailure, /Fixture admission/);
    assert.equal(pendingFailure.admissionFailureCode, 'FIXTURE_ADMISSION_REJECTED');
    assert.equal(pendingFailure.complete, false, 'a failed notice remains durable');
    // A cold Inbox retries the notification, not the input that was rejected.
    inbox = initializeInbox(httpRuntime);
    await inbox.store.mutate(rejected.key, current => ({ ...current, nextAttemptAt: 0 }));
    await inbox.tick(); await inbox.idle();
    assert.equal(observations.length, 0, 'notice recovery must not replay admission');
    assert.equal(received.length, 10, 'the rejected input never starts a model');
    assert.equal(notices.length, 2);
    assert.deepEqual(notices[0], notices[1], 'uncertain delivery uses the identical idempotent packet');
    assert.equal(notices[1].responseId, 'feishu-ingress-failure:rejected');
    assert.match(notices[1].text, /被系统拒绝/);
    assert.doesNotMatch(notices[1].text, /请稍后.*重试/);
    assert.equal(notices[1].sourceDelivery.target.threadId, 'ambient-topic');
    const failed = await inbox.store.get(rejected.key);
    assert.equal(failed.complete, true);
    assert.equal(failed.receipt.failed, true);
    await inbox.accept('rejected', rejectedEnvelope);
    await inbox.tick(); await inbox.idle();
    assert.equal(notices.length, 2, 'duplicate upstream events do not repeat the failure notice');
    rejectAdmission = false;
    const accepted = await inbox.accept('feedback-unavailable', { summary: {
      ...base, messageId: 'feedback-unavailable', threadId: 'ambient-topic',
    }, sourceLabel: 'test' });
    await inbox.tick(); await inbox.idle();
    await Promise.all(httpRuntime.jevReactionJobs.values());
    assert.equal(received.at(-1), 'feishu:feedback-unavailable');
    assert.deepEqual(observations.at(-1), { acceptedRequestId: 'feishu:feedback-unavailable' },
      'feedback reads the accepted Request without another source or Session decision');
    assert.equal((await inbox.store.get(accepted.key)).complete, true);
    assert.equal((await inbox.store.get(accepted.key)).admissionFailure, undefined);
    assert.equal(notices.length, 2, 'feedback failure cannot produce an ingress failure notice');
  } finally {
    releaseHttp.resolve();
    inbox.stop(); await inbox.idle();
    await new Promise(resolve => server.close(resolve));
  }
  console.log('Feishu ingress: independent topics bypass slow/failing transport; routing and retry scope remain stable');
} finally {
  blocked.resolve();
  inbox?.stop();
  await inbox?.idle();
  await rm(home, { recursive: true, force: true });
}
