import http from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';
const home = await mkdtemp(join(tmpdir(), 'remotelab-feishu-compare-'));
setIsolatedTestHome(home);
const dir = join(home, '.config/remotelab');
await mkdir(dir, { recursive: true });
await writeFile(join(dir, 'auth.json'), JSON.stringify({ version: 2, serviceToken: 'f'.repeat(64), primaryPersonId: 'person_a', people: [
  { id: 'person_a', name: '甲', identities: [{ id: 'identity_a', kind: 'feishu', realm: 'bot', subjectId: 'a' }] },
  { id: 'person_b', name: '乙', identities: [{ id: 'identity_b', kind: 'feishu', realm: 'bot', subjectId: 'b' }] },
] }));
process.env.SECURE_COOKIES = '0';
let server;
try {
  await (await import('../lib/auth-config.mjs')).loadAuthDocument({ persistMigration: false });
  const { requests } = await import('../chat/requests.mjs');
  const { findSessionMeta } = await import('../chat/session-meta-store.mjs');
  const { createSession } = await import('../chat/session-manager.mjs');
  const { completeExecutionPlan, submitFeishuComparison, recoverExecutionPlans } = await import('../chat/work-execution-plans.mjs');
  const { claimSourceDelivery, completeSourceDelivery, failSourceDelivery } = await import('../chat/source-deliveries.mjs');
  const { buildFeishuRequestDeliveryTarget, buildFeishuSessionConversationTarget } = await import('../connectors/feishu/reply-routing.mjs');
  const { buildMessageSourceContext,
    buildRequestId } = await import('../connectors/feishu/index.mjs');
  const root = { sourceRouteId: 'bot', tenantKey: 'tenant', chatId: 'discussion', chatType: 'group',
    chatMode: 'topic', messageId: 'om_root', threadId: 'omt_root', messageType: 'text',
    sender: { openId: 'a', senderType: 'user' }, replyInThread: true };
  const address = target => ({ connector: 'feishu', sourceRouteId: 'bot', target });
  const parent = msg => createSession(home, 'codex', '主话题', { sourceId: 'feishu',
    conversation: address(buildFeishuSessionConversationTarget(msg)) });
  const main = await parent(root);
  const submitted = [], messages = [];
  let rejectReview = false;
  const api = {
    createSession,
    async submitHttpMessage(sessionId, text, images, options) {
      if (options.workPlanReview && rejectReview) throw Error('unavailable');
      const { record, duplicate } = await requests.accept({ sessionId, requestId: options.requestId, text, options,
        runtimeSelection: { tool: options.tool, model: options.model }, deliveryPlan: options.sourceDelivery });
      if (!duplicate) submitted.push(record);
      return { requestId: record.requestId, run: { id: record.runId } };
    },
  };
  const deliveries = async () => {
    for (let i = 0; i < 20; i++) {
      const claim = await claimSourceDelivery({ connector: 'feishu', sourceRouteId: 'bot' });
      if (!claim) return;
      const { delivery: d, leaseId } = claim;
      messages.push(d);
      await completeSourceDelivery(d.id, leaseId, { messageId: 'om_' + d.sessionId, threadId: 'omt_' + d.sessionId }, api);
    }
    throw Error('delivery loop');
  };
  const state = async (id = main.id) => (await findSessionMeta(id)).workAwareness.executionPlans[0];
  const options = msg => ({ feishuConnectorAuthenticated: true, viewPersonId: 'person_a', initiatedByIdentityId: 'identity_a',
    sourceContext: buildMessageSourceContext(msg), sourceDelivery: address(buildFeishuRequestDeliveryTarget(msg)) });
  const question = '相同的问题\n/claude 保留这行';
  const profiles = [['codex', 'gpt-6.3-astra'], ['claude-topic-pilot', 'claude-opus-5-5'], ['antigravity', 'gemini-4-carbon']]
    .map(([tool, model]) => ({ tool, model, effort: 'high' }));
  const compare = (session = main, msg = root, patch = {}) => submitFeishuComparison(session.id, buildRequestId(msg), question,
    { ...options(msg), preSavedAttachments: [{ filename: 'one.png', mimeType: 'image/png' }], ...patch },
    { action: 'compare', profiles }, api);
  const summary = (messageId, session = main, msg = root) => submitFeishuComparison(session.id, 'feishu:' + messageId,
    '/summary', options({ ...msg, rootId: msg.messageId, messageId }), { action: 'summary' }, api);
  const finish = async (r, text, status = 'completed') => {
    await requests.settle(r.key, { state: status, payload: { text } }, []);
    const record = await requests.get(r.key);
    await completeExecutionPlan(record, { id: r.runId }, api);
    return record;
  };
  await assert.rejects(compare(main, root, { feishuConnectorAuthenticated: false }));
  await assert.rejects(compare(main, { ...root, chatId: 'elsewhere' }));
  await assert.rejects(compare(main, { ...root, parentId: 'om_other' }));
  await compare();
  assert((await compare()).duplicate);
  assert.equal(submitted.length, 0, 'no user work before topic receipts');
  await recoverExecutionPlans(api);
  await deliveries();
  const branches = (await state()).branches;
  const openings = messages.filter(d => d.responseId.startsWith('plan-topic:'));
  assert.equal(openings.length, 3);
  assert(openings.every(d => d.text.includes('open_thread_id=omt_root')));
  assert.equal(submitted.length, 3);
  const folders = [];
  for (const [i, branch] of branches.entries()) {
    const session = await findSessionMeta(branch.sessionId);
    folders.push(session.folder);
    assert.equal(session.comparisonBranch.sourceId, main.id);
    assert.equal(session.tool, profiles[i].tool);
    assert.equal(session.model, profiles[i].model);
    const r = submitted.find(item => item.sessionId === session.id);
    assert.equal(r.text, question);
    assert.equal(r.options.preSavedAttachments[0].filename, 'one.png');
    assert.equal(r.options.tool, session.tool);
    assert.equal(r.options.model, session.model);
    assert.equal(r.options.sourceContext.threadId, 'omt_' + session.id);
    assert(!JSON.stringify(r.options.sourceContext).includes('omt_root'));
    assert(branch.topicUrl.includes('omt_' + session.id));
  }
  assert.equal(new Set(folders).size, 3);
  const notice = messages.find(d => d.responseId.startsWith('plan-admission:'));
  for (const b of branches) assert(notice.text.includes(b.topicUrl));
  await finish(submitted[2], '三号观点');
  await finish(submitted[0], '一号观点<private>隐藏</private>');
  assert.equal(submitted.length, 3);
  await finish(submitted[1], '二号观点');
  assert.equal(submitted.length, 4);
  const review = submitted[3];
  assert.equal(review.sessionId, main.id);
  assert.equal(review.options.runtimeSelectionScope, 'auto');
  for (const s of ['一号观点', '二号观点', '三号观点']) assert(review.text.includes(s));
  assert(!review.text.includes('隐藏'));
  await finish(review, '第一版');
  const follow = async (i, id, text, patch = {}) => {
    const b = branches[i];
    const msg = { ...root, threadId: 'omt_' + b.sessionId, rootId: 'om_' + b.sessionId, messageId: id };
    await api.submitHttpMessage(b.sessionId, '追问 ' + id, [], { ...options(msg), requestId: buildRequestId(msg),
      comparisonFollowup: (await findSessionMeta(b.sessionId)).comparisonBranch, ...patch });
    return finish(submitted.at(-1), text);
  };
  await follow(0, 'web', '不应出现', { feishuConnectorAuthenticated: false });
  await summary('empty');
  assert.equal((await state()).state, 'reviewed');
  const first = await follow(1, 'q1', '新增观点');
  assert((await summary('empty')).duplicate);
  assert.equal((await state()).state, 'reviewed', 'a no-op replay cannot consume a later discussion');
  await summary('refresh');
  assert((await summary('refresh')).duplicate);
  const next = submitted.at(-1);
  assert(next.text.includes('新增观点') && !next.text.includes('不应出现'));
  await follow(2, 'q2', '下一轮');
  await finish(next, '第二版');
  await completeExecutionPlan(first, {}, api);
  await summary('refresh2');
  const last = submitted.at(-1);
  assert(last.text.includes('下一轮') && !last.text.includes('新增观点'));
  await requests.settle(last.key, { state: 'completed', payload: { text: '第三版' } }, []);
  await recoverExecutionPlans(api);
  assert.equal((await state()).state, 'reviewed');
  await summary('nochange');
  assert.equal(submitted.at(-1), last);
  assert.equal((await state()).comparison.round, 3);
  await deliveries();
  const { handleRequest } = await import('../chat/router.mjs');
  server = http.createServer((req, res) => void handleRequest(req, res).catch(error => {
    console.error(error); res.writeHead(500); res.end();
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, { method, body }) => {
    const response = await fetch(base + path, { method, headers: {
      Authorization: 'Bearer ' + 'f'.repeat(64), 'Content-Type': 'application/json',
    }, body: JSON.stringify(body) });
    return { response, json: await response.json() };
  };
  const { findFeishuThreadSessionBinding } = await import('../connectors/feishu/session-flow.mjs');
  const runtime = { config: { chatBaseUrl: base, sourceRouteId: 'bot', storageDir: home, sessionFolder: home,
    responsePolicy: { group: 'all' } }, readServiceToken: () => 'f'.repeat(64), requestRemoteLab: request };
  for (const b of branches) {
    const bound = await findFeishuThreadSessionBinding(runtime, { ...root, rootId: 'om_' + b.sessionId,
      threadId: 'omt_' + b.sessionId, messageId: 'om_return' });
    assert.equal(bound?.sessionId, b.sessionId);
  }
  const msg = { ...root, threadId: 'omt_other', messageId: 'om_other', messageText: '/compare 独立思考' };
  const { handleMessage } = await import('../scripts/feishu-connector.mjs');
  const accepted = await handleMessage(runtime, msg, 'test', {
    preparedRuntimeCommand: { comparisonProfiles: profiles },
    queueFeishuReply: async (_runtime, _summary, text) => assert.fail(text),
  });
  assert(accepted.queued);
  const other = await findSessionMeta(accepted.sessionId);
  const second = await state(other.id);
  assert.equal(second.branches.length, 3);
  assert(second.goal.endsWith('独立思考') && !second.goal.includes('/compare'));
  const claim = await claimSourceDelivery({ connector: 'feishu', sourceRouteId: 'bot' });
  assert(claim.delivery.responseId.startsWith('plan-topic:'));
  await failSourceDelivery(claim.delivery.id, claim.leaseId, Error('fixture'), { definiteFailure: true });
  const before = submitted.length;
  await deliveries();
  assert.equal(submitted.length, before + 2);
  assert.equal((await state(other.id)).branches.filter(b => b.state === 'failed').length, 1);
  await finish(submitted[before], '有效回答');
  rejectReview = true;
  await finish(submitted[before + 1], '', 'failed');
  assert.equal((await state(other.id)).state, 'review-failed');
  rejectReview = false;
  await summary('retry', other, msg);
  assert(submitted.at(-1).text.includes('有效回答'));
  assert(submitted.at(-1).text.includes('未取得有效回答'));
  assert.equal(submitted.length, before + 3);
  await finish(submitted.at(-1), '不完整的总结');
  const noUpdates = await handleMessage(runtime, { ...msg, rootId: msg.messageId,
    messageId: 'om_manual', messageText: '/summary' }, 'test', {
    queueFeishuReply: async (_runtime, _summary, text) => assert.fail(text),
  });
  assert.equal(noUpdates.sessionId, other.id);
  await deliveries();
  assert(messages.some(d => d.target.messageId === 'om_manual' && d.text.includes('没有新增')));
  assert.equal(submitted.length, before + 3);
  console.log('test-feishu-comparison: ok');
} finally {
  server?.closeAllConnections();
  server?.close();
  await rm(home, { recursive: true, force: true });
}
process.exit(0);
