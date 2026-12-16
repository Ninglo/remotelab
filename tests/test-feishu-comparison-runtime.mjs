// A native protocol peer exercises real admission, queued work, completion
// effects and publication without sending Feishu messages or calling models.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const home = await mkdtemp(join(tmpdir(), 'feishu-compare-native-'));
setIsolatedTestHome(home);
const dir = join(home, '.config/remotelab'), bin = join(home, 'bin');
await mkdir(dir, { recursive: true });
await mkdir(bin);
const fixture = await readFile(new URL('./fixtures/native-codex-app-server.cjs', import.meta.url), 'utf8');
const tool = 'fake-compare';
await writeFile(join(bin, tool), fixture.replace("  } else if (method === 'turn/steer') {",
  "    finish();\n  } else if (method === 'turn/steer') {"), { mode: 0o755 });
process.env.PATH = bin + ':' + process.env.PATH;
await writeFile(join(dir, 'tools.json'), JSON.stringify([{ id: tool, command: tool, name: 'fixture',
  runtimeFamily: 'codex-json', inputMode: 'native', promptMode: 'bare-user' }]));
await writeFile(join(dir, 'auth.json'), JSON.stringify({ version: 2, primaryPersonId: 'person_a', people: [
  { id: 'person_a', name: 'A', identities: [{ id: 'identity_a', kind: 'feishu', realm: 'bot', subjectId: 'a' }] },
] }));
await (await import('../lib/auth-config.mjs')).loadAuthDocument({ persistMigration: false });
const access = 'e30.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url') + '.sig';
await mkdir(join(home, '.codex'), { recursive: true });
await writeFile(join(home, '.codex/auth.json'), JSON.stringify({ tokens: {
  access_token: access, refresh_token: 'fake', account_id: 'fixture',
} }));
const { codexAccounts } = await import('../lib/codex-accounts.mjs');
await codexAccounts.mutate(data => {
  const account = data.accounts.find(row => row.id === 'default');
  account.account = { type: 'chatgpt', email: 'fixture@example.test' };
  account.usage = { status: 'ready', checkedAt: new Date().toISOString() };
});
const manager = await import('../chat/session-manager.mjs');
const { requests } = await import('../chat/requests.mjs');
const { findSessionMeta } = await import('../chat/session-meta-store.mjs');
const { claimSourceDelivery, completeSourceDelivery } = await import('../chat/source-deliveries.mjs');
const { submitFeishuComparison } = await import('../chat/work-execution-plans.mjs');
const origin = { connector: 'feishu', sourceRouteId: 'bot', target: { chatId: 'group', chatMode: 'topic',
  chatType: 'group', tenantKey: 'tenant', threadId: 'omt_src', messageId: 'om_src', rootId: 'om_src',
  conversationKind: 'thread', replyInThread: true } };
const source = await manager.createSession(home, tool, 'Compare', { sourceId: 'feishu', conversation: origin });
const state = async () => (await findSessionMeta(source.id)).workAwareness.executionPlans[0];
const options = (address, messageId) => ({
  requestId: 'feishu:' + messageId, viewPersonId: 'person_a', initiatedByIdentityId: 'identity_a',
  feishuConnectorAuthenticated: true, sourceDelivery: { ...address, target: { ...address.target, messageId } },
  sourceContext: { ...address.target, messageId, connector: 'feishu', sourceRouteId: 'bot',
    sender: { openId: 'a', senderType: 'user' } },
});
const profiles = ['codex', 'claude', 'antigravity'].map(tool => ({ tool, model: 'fixture', effort: 'low' }));
const fake = {
  createSession: (folder, _, name, extra) => manager.createSession(folder, tool, name, { ...extra, tool }),
  submitHttpMessage: (id, text, images, opts) => manager.submitHttpMessage(id, text, images, { ...opts, tool }),
};
async function until(done) {
  const deadline = Date.now() + 30000;
  let delay = 250;
  do {
    const plan = await state();
    if (['review-failed', 'cancelled'].includes(plan.state)) throw Error(plan.state);
    if (done(plan)) return plan;
    await new Promise(resolve => setTimeout(resolve, delay));
    delay = Math.min(2000, delay * 2);
  } while (Date.now() < deadline);
  throw Error('Native comparison fixture timed out');
}
try {
  await submitFeishuComparison(source.id, 'feishu:om_src', 'Please give your own answer', options(origin, 'om_src'),
    { action: 'compare', profiles }, fake);
  for (let i = 0; i < 20; i++) {
    const claim = await claimSourceDelivery({ connector: 'feishu', sourceRouteId: 'bot' });
    if (!claim) break;
    const { delivery, leaseId } = claim;
    await completeSourceDelivery(delivery.id, leaseId, { messageId: 'om_' + delivery.sessionId,
      threadId: 'omt_' + delivery.sessionId }, fake);
  }
  const plan = await until(p => p.state === 'reviewed');
  const review = await requests.byRequest(source.id, plan.reviewRequestId);
  assert.equal(review.text.match(/durable native answer/g)?.length, 3);
  assert(review.deliveries.some(d => d.kind === 'content' && d.target.threadId === 'omt_src'));
  for (const b of plan.branches) {
    const first = await requests.byRequest(b.sessionId, b.requestId);
    assert(first.deliveries.some(d => d.kind === 'content' && d.target.threadId === 'omt_' + b.sessionId));
  }
  const b = plan.branches[1];
  await manager.submitHttpMessage(b.sessionId, 'Please elaborate', [], options(b.boundTopic, 'om_ask_again'));
  await until(p => p.branches[1].updates.length);
  await submitFeishuComparison(source.id, 'feishu:om_update', '/summary', options(origin, 'om_update'), { action: 'summary' });
  const updated = await until(p => p.state === 'reviewed' && p.comparison.round === 2);
  const next = await requests.byRequest(source.id, updated.reviewRequestId);
  assert(next.text.includes('Please elaborate'));
  assert.equal(next.deliveryPlan.target.messageId, 'om_update');
  console.log('test-feishu-comparison-runtime: ok');
} finally {
  await rm(home, { recursive: true, force: true });
}
process.exit(0);
