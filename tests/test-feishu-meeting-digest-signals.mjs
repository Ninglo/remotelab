import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createFeishuMeetingIngest, meetingIngestKey } from '../connectors/feishu/meeting-ingest.mjs';
import { meetingIntakeKey, meetingSourceId } from '../connectors/feishu/meeting-intake.mjs';
import { meetingDigestFiles, originalEntry } from '../connectors/feishu/meeting-digest.mjs';
import { writeDurableJson } from '../lib/durable-records.mjs';

const dir = await mkdtemp(join(tmpdir(), 'digest-signals-'));
let clock = Date.parse('2026-12-14T01:00:00Z');
const route = 'test', chat = 'oc_target', appId = 'cli_test', tenantKey = 'tenant';
const id = '123456789037', url = 'https://meetings.feishu.cn/minutes/original';
const policy = { enabled: true, appId, chatId: chat, tenantKey, deliveryFormat: 'meeting_digest',
  deliveryNotBefore: '2026-12-01Z', notBefore: '2026-12-01Z', scope: { mode: 'participating' },
  documentBaseUrl: 'https://tenant.feishu.cn', intake: { root: join(dir, 'intake') },
  permissionRecovery: { enabled: true, instructionsPath: '/test/instructions', authorizationRefs: ['test'] } };
const key = meetingIntakeKey(route, chat, id);
const path = join(policy.intake.root, 'records', `${key}.json`);
const meta = { bytes: 20, sha256: 'a'.repeat(64) };
const evidence = { key, source: { id: meetingSourceId(id), route_id: route, chat_id: chat, meeting_id: id,
  message_id: 'om_root', thread_id: 'omt_topic' }, files: { transcript: 'text', result: 'summary' },
  file_metadata: { transcript: meta, result: meta }, stages: { transcription: 'complete', analysis: 'pending' } };
const runtime = { config: { appId, storageDir: dir, sourceRouteId: route }, botIdentity: { openId: 'ou_bot' } };
const root = { chat_id: chat, sender: { sender_type: 'app', id: appId }, message_id: 'om_root', thread_id: 'omt_topic', body: {} };
const answer = { ...root, message_id: 'om_answer', root_id: root.message_id, thread_message_position: '0', body: { content: 'answer' } };
const text = () => JSON.parse(root.body.content).text;
let posts = 0, puts = 0, reads = 0, submissions = 0, native = {}, target, worker, expired = false;
const make = () => createFeishuMeetingIngest(runtime, {
  now: () => clock, syncIntake: async () => ({ path }),
  async readMaterials() { reads++; return { status: 'permission_denied', minuteUrl: url, minuteToken: 'original' }; },
  async submit(summary) { submissions++; target = summary; return { sessionId: 'session' }; },
  refreshDocuments: async () => native,
  api: async req => {
    if (req.url.endsWith(`/meetings/${id}`)) return { meeting: { id, participants: [{ id: 'ou_bot', first_join_time: '1' }] } };
    if (req.method === 'POST') { posts++; root.body.content = req.data.content; return root; }
    if (req.url.endsWith('/om_answer')) return { items: [answer] };
    if (req.url.endsWith('/om_expired')) return { items: [{ ...answer, message_id: 'om_expired' }] };
    if (req.url.endsWith('/om_bad')) return { items: [{ ...answer, message_id: 'om_bad', thread_id: 'omt_other' }] };
    assert.ok(req.url.endsWith('/om_root'));
    if (req.method === 'PUT') {
      puts++;
      if (expired) throw Object.assign(Error('Edit window closed'), { code: 230075 });
      root.body.content = req.data.content;
      return {};
    }
    return { items: [root] };
  },
});
const settle = async () => { await worker.tick(); await worker.idle(); };
try {
  await mkdir(join(policy.intake.root, 'records'), { recursive: true });
  await writeDurableJson(join(dir, 'meeting-ingest-policy.json'), policy);
  assert.match(originalEntry({ minuteUrl: url, transcriptPath: '/text', transcriptUrl: url }), /完整文字记录/);
  assert.match(originalEntry({ transcriptPath: '/text', transcriptUrl: 'https://tenant.feishu.cn/docx/unified', unifiedTranscriptPath: '/u' }), /一体式纪要/);
  worker = make(); await worker.start();
  await worker.accept({ meetingId: id, tenantKey, appId, topic: 'test', startedAt: String(clock / 1000 - 60), endedAt: String(clock / 1000) });
  await settle();
  assert.equal((await worker.store.get(meetingIngestKey(id))).status, 'permission_recovery_accepted');
  assert.match(text(), /飞书妙记·录音/);
  assert.doesNotMatch(text(), /完整文字记录|Agent 独立总结/);
  const wrong = { ...evidence, source: { ...evidence.source, message_id: 'om_another' } };
  await writeDurableJson(path, wrong);
  clock += 7200001;
  await settle();
  assert.match(text(), /限时内未查到独立文档/);
  assert.doesNotMatch(text(), /完整文字记录/);
  // Only the atomic registry update fires here: no event, summary, polling or manual tick.
  await writeDurableJson(path, evidence);
  for (let i = 0; i < 100 && !text().includes('完整文字记录'); i++) await delay(10);
  await worker.idle();
  assert.match(text(), /飞书妙记·完整文字记录/);
  assert.doesNotMatch(text(), /飞书妙记·录音/);
  assert.equal(text().split(url).length, 2);
  worker.stop(); worker = make(); await worker.start();
  await writeDurableJson(path, { ...evidence, stages: { transcription: 'complete', analysis: 'complete' } });
  await writeDurableJson(meetingDigestFiles(dir, id).todos, { todos: ['待确认'] });
  const bad = await worker.queueDigestDelivery(target, 'om_bad'); await settle();
  assert.equal((await worker.store.get(bad.key)).receipt.failed, true);
  assert.doesNotMatch(text(), /独立总结/);
  const delivery = await worker.queueDigestDelivery(target, 'om_answer'); await settle();
  assert.equal((await worker.store.get(delivery.key)).receipt.analysis, 'verified');
  assert.match(text(), /Agent 独立总结 https:\/\/applink.feishu.cn\/client\/thread\/open\?open_chat_id=oc_target&open_thread_id=omt_topic&thread_position=0/);
  assert.match(text(), /1\. 待确认/);
  const afterReply = puts;
  const source = { source_type: 'meeting', source_entity_id: id };
  const minute = { header: { app_id: appId, tenant_key: tenantKey, event_id: 'late-minute' }, event: { minute_source: source, minute_token: 'other' } };
  native = { verbatimDocUrl: 'https://tenant.feishu.cn/docx/transcript' };
  await worker.minuteReady({ ...minute, header: { tenant_key: 'other' } }); await settle();
  assert.equal(puts, afterReply);
  await worker.minuteReady(minute); await settle();
  assert.match(text(), /docx\/transcript ｜ 飞书妙记·完整文字记录/);
  assert.doesNotMatch(text(), /other/);
  native = { summaryDocUrl: 'https://tenant.feishu.cn/docx/note' };
  const note = { note_source: source, event_id: 'late-note', note_token: 'untrusted' };
  await worker.noteReady(note); await settle();
  await worker.noteReady(note); await worker.minuteReady(minute); await worker.queueDigestDelivery(target, 'om_answer'); await settle();
  assert.equal(puts, afterReply + 2);
  assert.match(text(), /docx\/note ｜ Agent 独立总结/);
  assert.match(text(), /docx\/transcript ｜ 飞书妙记·完整文字记录/);
  assert.doesNotMatch(text(), /untrusted|限时内/);
  assert.match(text(), /1\. 待确认/);
  expired = true;
  await writeDurableJson(meetingDigestFiles(dir, id).todos, { todos: ['更新'] });
  const rejected = await worker.queueDigestDelivery(target, 'om_expired');
  await settle();
  assert.equal((await worker.store.get(rejected.key)).status, 'digest_edit_expired');
  assert.equal((await worker.store.get(rejected.key)).receipt.permanent, true);
  worker.stop(); worker = make(); await worker.start();
  await worker.noteReady({ ...note, event_id: 'another' }); await settle();
  assert.equal(puts, afterReply + 3, 'never retry an expired message across events and restarts');
  assert.deepEqual([posts, submissions, reads], [1, 1, 1]);
  console.log('Meeting signals: post-timeout atomic transcript, delivery readback, wrong topic rejection, both native events, dedup and restart passed');
} finally { worker?.stop(); await worker?.idle(); await rm(dir, { recursive: true, force: true }); }
