#!/usr/bin/env node
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sameConversation } from '../lib/conversation-target.mjs';
import { normalizeFeishuReplyPolicy, resolveFeishuReplyMode } from '../connectors/feishu/reply-policy.mjs';
import {
  applyFeishuReplyRouting,
  buildFeishuRequestDeliveryTarget,
  buildFeishuSessionConversationTarget,
  buildFeishuSessionExternalTriggerId,
} from '../connectors/feishu/reply-routing.mjs';
import { recordFeishuThreadSessionBinding, recordFeishuOutboundMessageSession, resolveFeishuReferencedTopic } from '../connectors/feishu/session-flow.mjs';
import { handleMessage, submitRemoteLabRequest } from '../scripts/feishu-connector.mjs';

assert.deepEqual(normalizeFeishuReplyPolicy(), { group: 'thread', private: 'inline', chats: {} });
assert.deepEqual(normalizeFeishuReplyPolicy({ group: 'inline', private: 'thread', chats: { chat: 'thread' } }), {
  group: 'inline', private: 'thread', chats: { chat: 'thread' },
});
for (const invalid of [null, [], { group: 'fork' }, { private: 'continue' }, { chats: [] }, { chats: { chat: 'fork' } }]) {
  assert.throws(() => normalizeFeishuReplyPolicy(invalid), /replyPolicy/);
}
const policy = { responsePolicy: { group: 'all' }, replyPolicy: { group: 'thread', private: 'inline', chats: { inline_group: 'inline' } } };
assert.equal(resolveFeishuReplyMode(policy, { chatId: 'group', chatType: 'group' }), 'thread');
assert.equal(resolveFeishuReplyMode(policy, { chatId: 'inline_group', chatType: 'group' }), 'inline');
assert.equal(resolveFeishuReplyMode(policy, { chatId: 'dm', chatType: 'p2p' }), 'inline');

const mainSummary = applyFeishuReplyRouting(policy, {
  tenantKey: 'tenant', chatId: 'inline_group', chatType: 'group', messageId: 'main-1', messageText: 'main task',
});
assert.equal(mainSummary.conversationKind, 'main');
assert.equal(mainSummary.replyInThread, false);
assert.deepEqual(buildFeishuSessionConversationTarget(mainSummary), {
  chatId: 'inline_group', tenantKey: 'tenant', chatType: 'group', conversationKind: 'main',
});
const threadSummary = applyFeishuReplyRouting(policy, {
  tenantKey: 'tenant', chatId: 'group', chatType: 'group', messageId: 'root-1', messageText: 'thread task',
});
assert.equal(threadSummary.conversationKind, 'thread');
assert.equal(threadSummary.startThread, true);
assert.equal(buildFeishuSessionConversationTarget(threadSummary).rootId, 'root-1');
const nestedThreadSummary = applyFeishuReplyRouting(policy, {
  tenantKey: 'tenant', chatId: 'group', chatType: 'group',
  messageId: 'reply-root', rootId: 'forward-message', parentId: 'forward-message',
  messageText: 'new thread from an inline reply',
});
assert.equal(nestedThreadSummary.startThread, true);
assert.equal(buildFeishuSessionConversationTarget(nestedThreadSummary).rootId, 'reply-root');
assert.equal(buildFeishuRequestDeliveryTarget(nestedThreadSummary).rootId, 'reply-root');
assert.match(buildFeishuSessionExternalTriggerId(nestedThreadSummary, 'bot'), /:reply-root$/);
assert.notEqual(
  buildFeishuSessionExternalTriggerId(threadSummary, 'bot'),
  buildFeishuSessionExternalTriggerId({ ...threadSummary, messageId: 'root-2', rootId: 'root-2' }, 'bot'),
  'separate root messages create separate Thread Sessions',
);
const existingThread = applyFeishuReplyRouting(policy, {
  tenantKey: 'tenant', chatId: 'group', chatType: 'group', messageId: 'reply-1', rootId: 'root-1', threadId: 'thread-1',
});
assert.equal(existingThread.conversationKind, 'thread');
assert.equal(existingThread.startThread, undefined, 'existing topology wins over the configured mainline mode');
assert.equal(buildFeishuRequestDeliveryTarget({ ...threadSummary, participationEpoch: '2' }).participationScopeTopicId,
  'main', 'a new thread reply remains fenced by its source mainline');
assert.equal(buildFeishuRequestDeliveryTarget({ ...threadSummary, participationEpoch: '2' }).participationScopeMessageId,
  'root-1');
assert.equal(buildFeishuRequestDeliveryTarget({ ...existingThread, participationEpoch: '0' }).participationScopeTopicId,
  'thread-1', 'a follow-up captures the independent topic fence');

const tempDir = await mkdtemp(join(tmpdir(), 'remotelab-feishu-reply-routing-'));
const sessions = [];
const submitted = [];
let nextSession = 1;
let continuation = null, expireContinuation = false;
const server = http.createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : null;
  const json = (status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(value));
  };
  if (req.url === '/api/tools') return json(200, { tools: [{ id: 'agy-us', available: true }] });
  if (req.url === '/api/models?tool=agy-us') return json(200, { defaultModel: 'gemini-4-hydrogen-high',
    models: [{ id: 'gemini-4-hydrogen-high' }, { id: 'gemini-4-hydrogen-xhigh' }] });
  if (req.url === '/api/model-sources/check') return json(200, { allowed: true });
  if (req.method === 'POST' && req.url === '/api/session-conversations/resolve') {
    const found = sessions.find(session => sameConversation(session.conversation, body.conversation));
    return json(200, found ? { sessionId: found.id } : continuation || { sessionId: null });
  }
  if (req.method === 'POST' && req.url === '/api/sessions') {
    const found = sessions.find(session => sameConversation(session.conversation, body.conversation));
    if (found) return json(200, { session: found });
    const session = { ...body, id: `session-${nextSession++}` };
    sessions.push(session);
    return json(201, { session });
  }
  const messageMatch = req.url?.match(/^\/api\/sessions\/([^/]+)\/messages$/);
  if (req.method === 'POST' && messageMatch) {
    if (expireContinuation && body.sourceContext?.feishuContinuationRunId) {
      continuation = null; expireContinuation = false;
      return json(409, { error: 'execution ended', code: 'THREAD_CONTINUATION_EXPIRED' });
    }
    submitted.push({ sessionId: messageMatch[1], body });
    return json(202, { response: { id: body.requestId }, run: { id: `run-${submitted.length}` }, duplicate: false, queued: false });
  }
  const sessionMatch = req.url?.match(/^\/api\/sessions\/([^/]+)$/);
  if (req.method === 'PATCH' && sessionMatch) {
    const session = sessions.find(item => item.id === sessionMatch[1]);
    if (!session) return json(404, { error: 'Not found' });
    Object.assign(session, body);
    return json(200, { session });
  }
  if (req.method === 'GET' && sessionMatch) {
    const session = sessions.find(item => item.id === sessionMatch[1]);
    return session ? json(200, { session }) : json(404, { error: 'Not found' });
  }
  return json(404, { error: `Unhandled ${req.method} ${req.url}` });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

try {
  const runtime = {
    authCookie: 'session_token=test',
    botIdentity: { openId: 'bot-self' },
    config: {
      chatBaseUrl: `http://127.0.0.1:${server.address().port}`,
      sourceRouteId: 'bot', sessionFolder: tempDir, sessionTool: 'codex',
      runtimeSelectionMode: 'pinned', region: 'feishu-cn', responsePolicy: { group: 'all' },
      replyPolicy: normalizeFeishuReplyPolicy({ group: 'inline', private: 'inline' }), groups: {},
    },
    storagePaths: { messageIndexPath: join(tempDir, 'connector-message-index.json') },
  };
  const base = {
    tenantKey: 'tenant', chatId: 'chat', chatType: 'group', messageType: 'text',
    sender: { senderType: 'user', tenantKey: 'tenant' },
  };
  const firstMain = await submitRemoteLabRequest(runtime, { ...base, messageId: 'main-1', messageText: 'first' });
  const secondMain = await submitRemoteLabRequest(runtime, { ...base, messageId: 'main-2', messageText: 'second' });
  assert.equal(secondMain.sessionId, firstMain.sessionId, 'one mainline reuses one Session indefinitely');
  assert.equal(submitted.at(-1).body.sourceDelivery.target.messageId, 'main-2');
  assert.equal(submitted.at(-1).body.sourceDelivery.target.conversationKind, 'main');
  assert.equal(submitted.at(-1).body.sourceDelivery.target.replyInThread, undefined);

  runtime.requestRemoteLab = async (path, opts = {}) => {
    const response = await fetch(runtime.config.chatBaseUrl + path, {
      method: opts.method || 'GET', headers: { 'Content-Type': 'application/json' },
      ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
    });
    return { response, json: await response.json() };
  };
  continuation = { sessionId: firstMain.sessionId, continuationRunId: 'original-run' };
  const originalPrompt = sessions.find(item => item.id === firstMain.sessionId).systemPrompt;
  const bridgedSummary = { ...base, messageId: 'thread-supplement', rootId: 'main-1', threadId: 'live-thread', messageText: 'stop the original work' };
  const bridged = await submitRemoteLabRequest(runtime, bridgedSummary);
  assert.equal(bridged.sessionId, firstMain.sessionId);
  assert.equal(submitted.at(-1).body.sourceContext.feishuContinuationRunId, 'original-run');
  assert.equal(submitted.at(-1).body.sourceDelivery.target.threadId, 'live-thread');
  assert.equal(sessions.find(item => item.id === firstMain.sessionId).systemPrompt, originalPrompt,
    'a live reply surface must not replace the main Session instructions');
  expireContinuation = true;
  let saved;
  const sessionCount = sessions.length;
  await assert.rejects(submitRemoteLabRequest(runtime, { ...bridgedSummary, messageId: 'late-thread-supplement' }, {
    saveSubmission: async value => { saved = value; },
  }), error => error.code === 'THREAD_CONTINUATION_EXPIRED' && error.retryable === false);
  assert.equal(sessions.length, sessionCount, 'an expired legacy execution never silently creates a new Session');
  assert.equal(saved.sessionId, firstMain.sessionId, 'repair retains the exact selected destination');
  assert.equal(saved.payload.sourceContext.feishuContinuationRunId, 'original-run');
  delete runtime.requestRemoteLab;

  runtime.config.replyPolicy = normalizeFeishuReplyPolicy({ group: 'thread', private: 'inline' });
  const firstThread = await submitRemoteLabRequest(runtime, { ...base, messageId: 'thread-root-1', messageText: 'new thread' });
  const secondThread = await submitRemoteLabRequest(runtime, { ...base, messageId: 'thread-root-2', messageText: 'another thread' });
  assert.notEqual(secondThread.sessionId, firstThread.sessionId);
  assert.equal(submitted.at(-1).body.sourceDelivery.target.replyInThread, true);
  assert.equal(submitted.at(-1).body.sourceDelivery.target.conversationKind, 'thread');

  const inlineReplyThread = await submitRemoteLabRequest(runtime, {
    ...base, messageId: 'reply-root', rootId: 'thread-root-1', parentId: 'thread-root-1',
    messageText: 'start a thread from a reply',
  });
  assert.notEqual(inlineReplyThread.sessionId, firstThread.sessionId,
    'a new thread on a reply must not reuse the reply parent Session');
  assert.equal(sessions.find(item => item.id === inlineReplyThread.sessionId).conversation.target.rootId, 'reply-root');
  assert.equal(submitted.at(-1).body.sourceDelivery.target.rootId, 'reply-root');
  const inlineReplyFollowup = await submitRemoteLabRequest(runtime, {
    ...base, messageId: 'reply-followup', rootId: 'reply-root', parentId: 'reply-root',
    threadId: 'provider-reply-thread', messageText: 'continue the new thread',
  });
  assert.equal(inlineReplyFollowup.sessionId, inlineReplyThread.sessionId,
    'a follow-up with the provider thread ID reuses the Session started on the reply');

  await recordFeishuThreadSessionBinding(runtime, {
    ...base, messageId: 'thread-root-1', conversationKind: 'thread', replyInThread: true,
  }, firstThread.sessionId, { threadId: 'provider-thread-1' });
  const followup = await submitRemoteLabRequest(runtime, {
    ...base, messageId: 'thread-followup', rootId: 'thread-root-1', threadId: 'provider-thread-1', messageText: 'continue here',
  });
  assert.equal(followup.sessionId, firstThread.sessionId, 'an existing Thread always reuses its topology-bound Session');

  await recordFeishuOutboundMessageSession(runtime, { ...base, conversationKind: 'thread', threadId: 'provider-thread-1', rootId: 'thread-root-1' }, firstThread.sessionId, 'outbound-topic-answer');
  const quote = { ...base, messageId: 'quote-supplement', parentId: 'outbound-topic-answer', messageText: '补充这项验收' };
  const referenced = await resolveFeishuReferencedTopic(runtime, quote);
  assert.equal(referenced.threadId, 'provider-thread-1');
  assert.equal((await submitRemoteLabRequest(runtime, referenced)).sessionId, firstThread.sessionId);
  assert.equal(await resolveFeishuReferencedTopic(runtime, { ...quote, chatId: 'other-chat' }).then(s => s.threadId), undefined);
  assert.equal(await resolveFeishuReferencedTopic(runtime, { ...quote, tenantKey: 'other-tenant' }).then(s => s.threadId), undefined);
  await recordFeishuOutboundMessageSession(runtime, { ...base, conversationKind: 'thread', threadId: 'other-topic', rootId: 'other-root' }, secondThread.sessionId, 'conflicting-answer');
  const ambiguous = { ...quote, rootId: 'conflicting-answer' };
  assert.equal(await resolveFeishuReferencedTopic(runtime, ambiguous), ambiguous, 'conflicting topic references never pick an owner');
  const unreferenced = { ...base, messageId: 'similar-text', messageText: 'same topic title' };
  assert.equal(await resolveFeishuReferencedTopic(runtime, unreferenced), unreferenced);

  let commandReply = '';
  await handleMessage(runtime, {
    ...base, messageId: 'thread-command', rootId: 'thread-root-1', threadId: 'provider-thread-1',
    messageText: '/inline task', textPreview: '/inline task',
  }, 'test', {
    queueFeishuReply: async (_runtime, _summary, text) => { commandReply = text; return { queued: true }; },
  });
  assert.match(commandReply, /Thread 内不能切换为 inline/);

  let explicitThreadSummary = null;
  await handleMessage(runtime, {
    ...base, messageId: 'thread-command-explicit', rootId: 'thread-root-1', threadId: 'provider-thread-1',
    messageText: '/thread continue explicitly', textPreview: '/thread continue explicitly',
  }, 'test', {
    addProcessingReaction: async () => null,
    submitRemoteLabRequest: async (_runtime, summary) => {
      explicitThreadSummary = summary;
      return { sessionId: firstThread.sessionId };
    },
  });
  assert.equal(explicitThreadSummary.messageText, 'continue explicitly');
  assert.equal(explicitThreadSummary.conversationKind, 'thread', '/thread is idempotent inside an existing Thread');

  const topicRoot = {
    ...base, chatId: 'topic-chat', threadId: 'provider-topic-quick',
    messageId: 'topic-quick-root', messageText: '/quick fast answer', textPreview: '/quick fast answer',
  };
  const quickTopic = await handleMessage(runtime, topicRoot, 'test', { addProcessingReaction: async () => null });
  const quickTopicSession = sessions.find(session => session.id === quickTopic.sessionId);
  assert.equal(quickTopicSession.executionProfile, 'quick',
    'a new topic root may create a Quick Session even before chat metadata enrichment');
  assert.equal(quickTopicSession.conversation.target.conversationKind, 'thread');
  assert.equal(submitted.at(-1).body.text, '【飞书群消息｜发言人：身份未识别的群成员】\nfast answer');
  assert.equal(submitted.at(-1).body.sourceDelivery.target.threadId, 'provider-topic-quick');

  const quickTopicFollowup = await handleMessage(runtime, {
    ...topicRoot, messageId: 'topic-quick-followup', rootId: 'topic-quick-root',
    messageText: '/quick another fast answer', textPreview: '/quick another fast answer',
  }, 'test', { addProcessingReaction: async () => null });
  assert.equal(quickTopicFollowup.sessionId, quickTopic.sessionId,
    'an explicit /quick in an already-Quick topic remains on the bound Quick Session');

  commandReply = '';
  await handleMessage(runtime, {
    ...base, chatId: 'topic-inline-chat', chatMode: 'topic', threadId: 'provider-topic-inline',
    messageId: 'topic-inline-root', messageText: '/inline impossible', textPreview: '/inline impossible',
  }, 'test', {
    queueFeishuReply: async (_runtime, _summary, text) => { commandReply = text; return { queued: true }; },
  });
  assert.match(commandReply, /话题群只支持 Thread/);

  const standardTopicRoot = {
    ...base, chatId: 'topic-standard-chat', chatMode: 'topic', threadId: 'provider-topic-standard',
    messageId: 'topic-standard-root', messageText: 'standard task', textPreview: 'standard task',
    mentions: [{ openId: 'bot-self' }],
  };
  const standardTopic = await handleMessage(runtime, standardTopicRoot, 'test', { addProcessingReaction: async () => null });
  assert.equal(sessions.find(session => session.id === standardTopic.sessionId).executionProfile, undefined);
  commandReply = '';
  await handleMessage(runtime, {
    ...standardTopicRoot, messageId: 'topic-standard-followup', rootId: 'topic-standard-root',
    messageText: '/quick switch profile', textPreview: '/quick switch profile',
  }, 'test', {
    addProcessingReaction: async () => null,
    queueFeishuReply: async (_runtime, _summary, text) => { commandReply = text; return { queued: true }; },
  });
  assert.match(commandReply, /已经绑定 Standard Session/,
    'Quick remains immutable after a Standard Session is bound to the topic');

  runtime.config.replyPolicy = normalizeFeishuReplyPolicy({ group: 'inline', private: 'inline' });
  const inlineQuick = await handleMessage(runtime, {
    ...base, chatId: 'quick-inline-chat', messageId: 'quick-inline-root',
    messageText: '/quick inline fast answer', textPreview: '/quick inline fast answer',
  }, 'test', { addProcessingReaction: async () => null });
  const inlineQuickSession = sessions.find(session => session.id === inlineQuick.sessionId);
  assert.equal(inlineQuickSession.executionProfile, 'quick');
  assert.equal(inlineQuickSession.conversation.target.conversationKind, 'main',
    'Quick selects an execution profile without forcing Thread placement');

  const agyRoot = { ...base, chatId: 'agy-chat', threadId: 'agy-thread', chatMode: 'topic',
    sender: { senderType: 'user', openId: 'source-user' }, mentions: [{ openId: 'bot-self' }] };
  const literal = " --model literal\n/thread\nhello 'quoted'  ";
  runtime.config.groups['agy-chat'] = { responseMode: 'mention_required' };
  const previousCount = submitted.length;
  const skipped = await handleMessage(runtime, { ...agyRoot, mentions: [], messageId: 'agy-untagged',
    messageText: '/agy-us ' + literal }, 'test');
  assert.equal(skipped.ignored, true);
  assert.equal(submitted.length, previousCount);
  const us = await handleMessage(runtime, { ...agyRoot, messageId: 'agy-root', messageText: '/agy-us ' + literal }, 'test',
    { addProcessingReaction: async () => null });
  delete runtime.config.groups['agy-chat'];
  assert.equal(sessions.find(s => s.id === us.sessionId).tool, 'agy-us');
  assert.equal(submitted.at(-1).body.text, literal);
  assert.equal(submitted.at(-1).body.sourceContext.agyUsText, literal);
  const same = await handleMessage(runtime, { ...agyRoot, rootId: 'agy-root', messageId: 'agy-next', messageText: '再算一次' }, 'test',
    { addProcessingReaction: async () => null });
  assert.equal(us.sessionId, same.sessionId);
  assert.equal(submitted.at(-1).body.sourceContext.agyUsText, '再算一次');

  const bytes = Buffer.from('fixture image');
  const withImage = { ...runtime, appClient: { im: { v1: { messageResource: { get: async () => ({
    headers: { 'content-type': 'image/png' }, getReadableStream: () => Readable.from([bytes]),
  }) } } } }, publishRemoteLabAsset: async ({ body }) => {
    for await (const chunk of body) assert.deepEqual(chunk, bytes);
    return { id: 'fasset_test', mimeType: 'image/png', originalName: 'photo.png' };
  } };
  // A leading image followed by the shortcut on its own is a task, even with no caption.
  const imageRoot = await handleMessage(withImage, { ...agyRoot, threadId: 'agy-image-thread', messageId: 'agy-image',
    messageType: 'post', messageText: '[image] /agy-us',
    rawContent: JSON.stringify({ zh_cn: { content: [[{ tag: 'img', image_key: 'photo' }, { tag: 'text', text: '/agy-us' }]] } }),
  }, 'test');
  assert.equal(sessions.find(s => s.id === imageRoot.sessionId).tool, 'agy-us');
  assert.equal(submitted.at(-1).body.sourceContext.agyUsText, '');
  assert.equal(submitted.at(-1).body.attachments[0].assetId, 'fasset_test');

  console.log('ok - chat-style topology and Quick execution profile remain independent');
} finally {
  server.close();
  await rm(tempDir, { recursive: true, force: true });
}
