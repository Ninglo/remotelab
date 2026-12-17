import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const root = await mkdtemp(join(tmpdir(), 'feishu-hr-policy-recovery-'));
setIsolatedTestHome(root);
const originalFetch = globalThis.fetch;
let inbox;
let refreshRuntimeHrPolicy;
try {
  const credentialsPath = join(root, 'credentials.json');
  const guardPath = join(root, 'guard.json');
  await writeFile(credentialsPath, JSON.stringify({ apiKey: 'fixture', signingKey: 'fixture' }));
  await writeFile(guardPath, JSON.stringify({ hrInstance: 'hr', hrRestrictedRuntime: true,
    hrPolicyRegistry: { endpoint: 'https://fixture.invalid', credentialsPath,
      appId: 'fixture-app', tenant: 'fixture-tenant' } }));
  process.env.REMOTELAB_HR_POLICY_CONFIG = guardPath;
  const policy = { schema: 1, version: 'fixture-v1', roles: { hr2: { 'hr.read': 'all' } },
    subjects: [{ id: 'fixture-user', active: true, roles: ['hr2'], bindings: [
      { kind: 'feishu', route: 'muka-hr', appId: 'fixture-app',
        tenant: 'fixture-tenant', openId: 'ou_fixture' },
    ] }] };
  let available = false;
  let reads = 0;
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    assert.equal(request.query.action, 'policy_read');
    reads++;
    return available ? Response.json({ policyVersion: 1, policy }) : new Response(null, { status: 503 });
  };
  const hrPolicy = await import('../lib/hr-policy.mjs');
  refreshRuntimeHrPolicy = hrPolicy.refreshRuntimeHrPolicy;
  const { initializeInbox, recordInboundEvent, handleMessage, processSourceDeliveryOnce } = await import('../scripts/feishu-connector.mjs');
  assert.equal(hrPolicy.runtimeHrPolicy().unavailable, true);
  let admitted = 0;
  const runtime = { config: { storageDir: root, sourceRouteId: 'muka-hr',
    accessPolicy: { mode: 'roles', roles: { hrPolicy: true, appId: 'fixture-app',
      tenantKey: 'fixture-tenant' } } },
    storagePaths: { eventsLogPath: join(root, 'events.jsonl'), knownSendersPath: join(root, 'senders.json') },
    personalSettings: { publish: async () => { admitted++; return { admitted: true }; } } };
  const accept = id => inbox.accept(id, { sourceLabel: 'im.chat.access_event.bot_p2p_chat_entered_v1',
    summary: { messageId: id, chatId: 'oc_fixture', chatType: 'p2p', sourceKind: 'personal_chat_entered',
      appId: 'fixture-app', tenantKey: 'fixture-tenant',
      sender: { senderType: 'user', openId: 'ou_fixture', tenantKey: 'fixture-tenant' } } });
  inbox = initializeInbox(runtime);

  // A failed startup read must recover before the first admission decision.
  available = true;
  const recovered = await accept('recovered');
  await inbox.tick();
  await inbox.idle();
  assert.equal(admitted, 1);
  assert.deepEqual((await inbox.store.get(recovered.key)).receipt, { admitted: true });

  // An unavailable registry keeps the original envelope pending for bounded retries.
  available = false;
  const pending = await accept('transient');
  await inbox.tick();
  await inbox.idle();
  const waiting = await inbox.store.get(pending.key);
  assert.equal(waiting.complete, false);
  assert.equal(waiting.attempts, 1);
  assert.match(waiting.lastError, /HR service unavailable \(503\)/);
  assert.equal(waiting.receipt?.blocked, undefined);
  assert.equal(admitted, 1);
  assert.deepEqual((await inbox.store.active()).map(record => record.id), ['transient']);
  available = true;
  await inbox.store.mutate(pending.key, current => ({ ...current, nextAttemptAt: 0 }));
  await inbox.tick();
  await inbox.idle();
  const retried = await inbox.store.get(pending.key);
  assert.equal(retried.complete, true);
  assert.equal(retried.attempts, 2);
  assert.deepEqual(retried.receipt, { admitted: true });
  assert.equal(admitted, 2);

  // A fresh revocation still wins over the previously valid in-memory policy.
  policy.subjects[0].active = false;
  const revoked = await accept('revoked');
  await inbox.tick();
  await inbox.idle();
  assert.deepEqual((await inbox.store.get(revoked.key)).receipt, { blocked: true });
  assert.equal(admitted, 2);
  assert.equal(reads, 7, 'only the two transient registry failures receive a second read');
  assert.equal((await readdir(join(root, 'inbox/archive'))).length, 3);
  // Exhaust both transient reads before a send. A new lease must recheck
  // current access, including revocation while the first attempt was pending.
  const { recordRoleDeliveryContext } = await import('../connectors/feishu/delivery-access.mjs');
  const outbox = await import('../chat/source-deliveries.mjs');
  const requestRemoteLab = async (path, { body }) => {
    if (path.endsWith('/claim')) return { response: { ok: true }, json: { claim: await outbox.claimSourceDelivery(body) } };
    const id = path.split('/').at(-2);
    const delivery = path.endsWith('/fail') ? await outbox.failSourceDelivery(id, body.leaseId, body.error,
      { ...body, retryDelayMs: 0 }) : path.endsWith('/resolve') ? await outbox.resolveSourceDelivery(id, body)
        : await outbox.completeSourceDelivery(id, body.leaseId, body);
    return { response: { ok: true }, json: { delivery } };
  };
  for (const revoke of [false, true]) {
    policy.subjects[0].active = true;
    await refreshRuntimeHrPolicy();
    const responseId = 'transient-' + revoke;
    const summary = { messageId: responseId, messageType: 'text', eventType: 'im.message.receive_v1',
      chatId: 'chat', chatType: 'p2p', appId: 'fixture-app', tenantKey: 'fixture-tenant',
      sender: { senderType: 'user', openId: 'ou_fixture', tenantKey: 'fixture-tenant' } };
    const sender = { config: { ...runtime.config, appId: 'fixture-app' } };
    await recordRoleDeliveryContext(sender, summary, { responseId });
    const item = await outbox.enqueueSourceDelivery({ responseId, text: 'protected',
      sourceDelivery: { connector: 'feishu', sourceRouteId: 'muka-hr', target: summary } });
    let sent = 0;
    const send = () => processSourceDeliveryOnce(sender, { requestRemoteLab,
      enrichSummaryWithChatMetadata: async (_r, s) => s,
      sendFeishuText: async () => { sent++; return { message_id: 'confirmed' }; } });
    available = false;
    await send();
    const queued = await outbox.getSourceDelivery(item.id);
    assert.equal(queued.state, 'pending');
    assert.equal(queued.attempts, 1);
    assert.equal(sent, 0);
    policy.subjects[0].active = !revoke;
    available = true;
    await send();
    assert.equal((await outbox.getSourceDelivery(item.id)).state, revoke ? 'cancelled' : 'delivered');
    assert.equal(sent, revoke ? 0 : 1);
  }
  // Hold both optional I/O calls open, to prove the receipt starts before a
  // slow profile resolves and neither business path waits for the receipt.
  runtime.config.accessPolicy.roles.hrRecruitingWorkflow = true;
  runtime.personalSettings.enabled = () => false;
  runtime.config.responsePolicy = { group: 'mention_only' };
  const sourceLabel = 'im.message.receive_v1';
  const event = id => ({ sourceLabel, summary: {
    messageId: id, messageType: 'text', messageText: 'hello', chatId: 'oc_private', chatType: 'p2p',
    appId: 'fixture-app', tenantKey: 'fixture-tenant', eventType: sourceLabel,
    sender: { senderType: 'user', openId: 'ou_fixture', tenantKey: 'fixture-tenant' },
  } });
  const profile = Promise.withResolvers();
  const started = Promise.withResolvers();
  const reaction = Promise.withResolvers();
  const calls = [];
  runtime.appClient = {
    contact: { v3: { user: { get: async () => profile.promise } } },
    im: { v1: { messageReaction: { create: async ({ path, data }) => {
      calls.push([path.message_id, data.reaction_type.emoji_type]);
      started.resolve();
      return reaction.promise;
    } } } },
  };
  const incoming = event('allowed');
  policy.subjects[0].active = true;
  const recording = recordInboundEvent(runtime, incoming);
  await Promise.race([started.promise, new Promise((_, reject) =>
    setTimeout(() => reject(Error('receipt blocked on directory')), 2000).unref())]);
  assert.deepEqual(calls, [['allowed', 'Get']]);
  profile.resolve({ data: { user: { name: 'Example' } } });
  const admission = await recording;
  assert.deepEqual(admission, { allowed: true, earlyRead: true });
  const helpers = {
    earlyRead: admission.earlyRead, enrichSummaryWithChatMetadata: async (_r, s) => s,
    queryHrRecruiting: async () => null,
    submitRemoteLabRequest: async () => ({ requestId: 'accepted' }),
    addProcessingReaction: async () => { calls.push('duplicate'); },
  };
  const normal = await handleMessage(runtime, incoming.summary, sourceLabel, helpers);
  assert.equal(normal.requestId, 'accepted');
  reaction.resolve({ data: { reaction_id: 'receipt' } });
  const direct = event('direct');
  assert.equal((await recordInboundEvent(runtime, direct)).earlyRead, true);
  const reply = await handleMessage(runtime, direct.summary, sourceLabel, {
    ...helpers, queryHrRecruiting: async () => 'handled', queueFeishuReply: async () => ({ direct: true }),
  });
  assert.equal(reply.direct, true);
  for (const entry of [
    { ...event('replay'), sourceLabel: 'replay' }, { ...event('prepared'), submission: {} },
    { ...event('group'), summary: { ...event('group').summary, chatType: 'group' } },
  ]) assert.equal((await recordInboundEvent(runtime, entry)).earlyRead, false);
  policy.subjects[0].active = false;
  assert.deepEqual(await recordInboundEvent(runtime, event('blocked')), { allowed: false, earlyRead: false });
  assert.deepEqual(await handleMessage(runtime, incoming.summary, sourceLabel, helpers), { blocked: true });
  available = false;
  await assert.rejects(recordInboundEvent(runtime, event('offline')), /503/);
  assert.deepEqual(calls, [['allowed', 'Get'], ['direct', 'Get']]);
  console.log('PASS: verified private HR receipt precedes directory resolution and covers both paths once');
  console.log('PASS: persisted HR inbox recovers after policy failure, retries the same input and enforces fresh revocation');
} finally {
  inbox?.stop();
  await inbox?.idle();
  delete process.env.REMOTELAB_HR_POLICY_CONFIG;
  await refreshRuntimeHrPolicy?.();
  globalThis.fetch = originalFetch;
  await rm(root, { recursive: true, force: true });
}
