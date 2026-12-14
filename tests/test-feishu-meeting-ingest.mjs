import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFeishuMeetingIngest, meetingIngestKey } from '../connectors/feishu/meeting-ingest.mjs';
import { meetingDigestFiles, patchMeetingDigest, renderMeetingDigest } from '../connectors/feishu/meeting-digest.mjs';
import { createFeishuMeetingObserver } from '../connectors/feishu/meeting-observer.mjs';
import { createMeetingMaterialReader, refreshMeetingDigestDocuments, transcriptLink, artifactToken } from '../connectors/feishu/meeting-materials.mjs';
import { readRecord, writeDurableJson } from '../lib/durable-records.mjs';

const root = await mkdtemp(join(tmpdir(), 'meeting-ingest-'));
let clock = Date.parse('2026-10-15T16:00:00Z');
const runtime = { config: { storageDir: root, appId: 'cli_test', sourceRouteId: 'bot-2' }, botIdentity: { openId: 'ou_bot' } };
const p = { enabled: true, appId: 'cli_test', tenantKey: 'tenant', chatId: 'oc_target',
  documentBaseUrl: 'https://tenant.feishu.cn', notBefore: '2026-10-15T15:00:00Z', scope: { mode: 'participating' } };
const policyPath = join(root, 'meeting-ingest-policy.json');
const discovery = id => ({ meetingId: id, appId: p.appId, tenantKey: p.tenantKey, topic: 'Meeting',
  startedAt: String(Math.floor((clock - 100000) / 1000)), endedAt: String(Math.floor(clock / 1000)), discoveryEvents: [] });
const messages = [], submissions = [], calls = [];
let materialMode = 'ready', sendMode = 'ok', failAdmission = false;
const material = id => ({ status: 'readable_transcript', transcriptPath: `/private/${id}.txt`, sourcePath: `/private/${id}.json`,
  transcriptUrl: 'https://tenant.feishu.cn/docx/transcript', minuteUrl: `https://tenant.feishu.cn/minutes/m${id}`,
  minuteToken: `m${id}`, sha256: 'hash', characters: 100 });
const readMaterials = async state => materialMode === 'ready' ? material(state.meetingId) : { status: materialMode };
const api = async args => {
  calls.push(args);
  if (/\/vc\/v1\/meetings\/\d+$/.test(args.url)) return {
    meeting: { id: args.url.split('/').at(-1), participants: [{ id: 'ou_bot', first_join_time: '1792079900' }] },
  };
  if (args.method === 'POST') {
    if (sendMode === 'reject') throw Object.assign(new Error('permission denied'), { code: 99991672 });
    const item = { message_id: `om_${messages.length}`, thread_id: `omt_${messages.length}`, chat_id: p.chatId,
      sender: { sender_type: 'app', id: p.appId }, body: { content: args.data.content } };
    if (sendMode !== 'lost') messages.push(item);
    if (sendMode === 'ambiguous' || sendMode === 'lost') throw new Error('socket closed');
    return item;
  }
  if (args.url === '/open-apis/im/v1/messages') return { items: messages, has_more: false };
  return { items: messages.filter(m => args.url.endsWith(m.message_id)) };
};
const submit = async (summary, options) => {
  const prepared = options.prepared || { sessionId: 'session', payload: { requestId: `feishu:${summary.messageId}` }, receipt: {} };
  if (!options.prepared) await options.saveSubmission(prepared);
  submissions.push({ summary, prepared });
  if (failAdmission) { failAdmission = false; throw new Error('admission response lost'); }
  return { sessionId: 'session', requestId: prepared.payload.requestId, runId: 'run' };
};
const make = opts => createFeishuMeetingIngest(runtime, { api, readMaterials, submit, now: () => clock, ...opts });
const run = async w => { await w.tick(); await w.idle(); };
const state = (w, id) => w.store.get(meetingIngestKey(id));
const workers = [];
try {
  await writeDurableJson(policyPath, p);
  const w = make(); workers.push(w);
  assert.equal(await w.accept({ ...discovery('123456789001'), tenantKey: 'other' }), null);
  assert.equal(await w.accept({ ...discovery('123456789001'), endedAt: '1' }), null);
  assert.equal(await w.accept({ ...discovery('123456789001'), endedAt: undefined }), null);
  await w.accept(discovery('123456789001')); await run(w);
  assert.equal(messages.length, 1); assert.equal(submissions.length, 1);
  assert.equal((await state(w, '123456789001')).status, 'analysis_accepted');
  assert.equal(submissions[0].summary.sender.senderType, 'app', 'do not impersonate a human approver');
  assert.match(submissions[0].summary.messageText, /不执行会议拟行动/);
  await w.accept({ ...discovery('123456789001'), topic: 'enriched duplicate', discoveryEvents: ['extra'] }); await run(w);
  assert.equal(messages.length, 1); assert.equal(submissions.length, 1);
  w.stop();
  const resumed = make(); workers.push(resumed); await run(resumed);
  assert.equal(messages.length, 1, 'restart preserves dedup beyond UUID window');
  // A genuinely subsequent discovery enters automatically through the same observer callback.
  await writeDurableJson(join(root, 'meeting-observer-policy.json'), { enabled: true, appId: p.appId, tenantKey: p.tenantKey, targets: [] });
  const observer = createFeishuMeetingObserver(runtime, { onEnded: resumed.accept,
    request: async () => { throw new Error('attendance must remain disabled'); } });
  await observer.handle('vc.meeting.all_meeting_ended_v1', { header: { tenant_key: p.tenantKey, app_id: p.appId, event_id: 'new-end' },
    event: { meeting: { id: '123456789002', end_time: String(Math.floor(clock / 1000)), topic: 'Next meeting' } } });
  await observer.idle(); await run(resumed);
  assert.equal(messages.length, 2); observer.stop();
  materialMode = 'waiting_material';
  await resumed.accept(discovery('123456789003')); await run(resumed);
  assert.equal((await state(resumed, '123456789003')).complete, false);
  assert.equal(messages.length, 2);
  materialMode = 'ready'; clock += 60001; await run(resumed);
  assert.equal(messages.length, 3);
  materialMode = 'permission_denied';
  await resumed.accept(discovery('123456789004')); await run(resumed);
  const denied = await state(resumed, '123456789004'); assert.equal(denied.complete, true); assert.equal(denied.status, 'permission_denied');
  clock += 3600000; await run(resumed); assert.equal(messages.length, 3, 'denial never requests access or loops');
  materialMode = 'ready'; sendMode = 'ambiguous';
  await resumed.accept(discovery('123456789005')); await run(resumed);
  assert.equal(messages.length, 4);
  sendMode = 'ok'; clock += 5001; await run(resumed);
  assert.equal(messages.length, 4); assert.equal((await state(resumed, '123456789005')).status, 'analysis_accepted');
  sendMode = 'lost';
  await resumed.accept(discovery('123456789006')); await run(resumed);
  clock += 5001; await run(resumed);
  assert.equal((await state(resumed, '123456789006')).status, 'delivery_unknown');
  assert.equal((await state(resumed, '123456789006')).complete, true);
  assert.equal(messages.length, 4);
  sendMode = 'ok'; failAdmission = true;
  await resumed.accept(discovery('123456789007')); await run(resumed);
  const saved = await state(resumed, '123456789007'); assert.ok(saved.submission);
  clock += 5001; await run(resumed);
  assert.equal(messages.length, 5);
  assert.deepEqual(submissions.at(-1).prepared, submissions.at(-2).prepared, 'admission retries reuse immutable request');
  // A pause during material fetching must prevent the visible send.
  const pausing = make({ readMaterials: async d => { await writeDurableJson(policyPath, { ...p, enabled: false }); return material(d.meetingId); } }); workers.push(pausing);
  await pausing.accept(discovery('123456789008')); await run(pausing);
  assert.equal(messages.length, 5);
  await writeDurableJson(policyPath, p);
  // Alias dedup even if two discoveries point at the same Minutes token.
  const alias = make({ readMaterials: async () => material('123456789001') }); workers.push(alias);
  await alias.accept(discovery('123456789009')); await run(alias);
  assert.equal(messages.length, 5); assert.equal((await state(alias, '123456789009')).status, 'duplicate_material');
  // Missing materials exhaust a finite budget and retain their recovery packet.
  const pending = make({ readMaterials: async () => ({ status: 'waiting_material' }) }); workers.push(pending);
  await pending.accept(discovery('123456789010'));
  for (let n = 0; n < 12; n++) { clock += 16 * 60000; await run(pending); }
  assert.equal((await state(pending, '123456789010')).receipt.failed, true);
  assert.ok((await state(pending, '123456789010')).attempts <= 12);
  // Queue retry through the same mailbox used by the deployed process.
  await mkdir(join(root, 'meeting-ingest', 'commands'), { recursive: true });
  await mkdir(join(root, 'meeting-ingest', 'processed-commands'), { recursive: true });
  await writeDurableJson(join(root, 'meeting-observer', '123456789004.json'), discovery('123456789004'));
  await writeDurableJson(join(root, 'meeting-ingest', 'commands', 'a'.repeat(24) + '.json'), { action: 'retry', meetingId: '123456789004' });
  await resumed.commands(); await resumed.idle();
  assert.equal((await state(resumed, '123456789004')).status, 'analysis_accepted');
  assert.equal(messages.length, 6);
  assert.ok(calls.filter(c => c.method === 'POST').every(c => c.data.receive_id === p.chatId));
  // Explicit instance authorization hands a denied new recording to the
  // existing Harness admission path without claiming its text was read.
  const beforeRecovery = messages.length;
  const recoveryPolicy = { ...p, permissionRecovery: { enabled: true,
    instructionsPath: '/private/authorized-recovery.md', authorizationRefs: ['human:approved'] } };
  await writeDurableJson(policyPath, recoveryPolicy);
  const recovery = make({ readMaterials: async d => ({ ...material(d.meetingId),
    transcriptPath: undefined, transcriptUrl: '', status: 'permission_denied' }) }); workers.push(recovery);
  failAdmission = true;
  await recovery.accept(discovery('123456789016')); await run(recovery);
  assert.equal(messages.length, beforeRecovery + 1);
  assert.match(messages.at(-1).body.content, /正在办理/);
  assert.doesNotMatch(messages.at(-1).body.content, /原始文字已取回/);
  clock += 5001; await run(recovery);
  assert.equal((await state(recovery, '123456789016')).status, 'permission_recovery_accepted');
  assert.equal(messages.length, beforeRecovery + 1, 'recovery admission retry never duplicates group notice');
  assert.match(submissions.at(-1).summary.messageText, /先通知原所有者/);
  assert.match(submissions.at(-1).summary.messageText, /human:approved/);
  await recovery.accept(discovery('123456789016')); await run(recovery);
  assert.equal(messages.length, beforeRecovery + 1);
  // A denial without an actual recording URL must not create noisy group work.
  const noRecording = make({ readMaterials: async () => ({ status: 'permission_denied' }) }); workers.push(noRecording);
  await noRecording.accept(discovery('123456789017')); await run(noRecording);
  assert.equal(messages.length, beforeRecovery + 1);
  // Opt-in without a source of authority remains disabled.
  await writeDurableJson(policyPath, { ...p, permissionRecovery: { enabled: true, instructionsPath: '/private/x' } });
  await recovery.accept(discovery('123456789018')); await run(recovery);
  assert.equal((await state(recovery, '123456789018')).status, 'permission_denied');
  assert.equal(messages.length, beforeRecovery + 1);
  // Archive-only handles both readable text and access recovery without
  // scheduling the old summary/action workflow or claiming archive completion.
  await writeDurableJson(policyPath, { ...recoveryPolicy, processingMode: 'transcribe_archive' });
  await recovery.accept(discovery('123456789020')); await run(recovery);
  const archivedRecovery = await state(recovery, '123456789020');
  assert.equal(archivedRecovery.status, 'archive_accepted');
  assert.ok(archivedRecovery.archive.sessionId); assert.equal(archivedRecovery.analysis, undefined);
  assert.match(submissions.at(-1).summary.messageText, /只完成转写和归档/);
  assert.match(submissions.at(-1).summary.messageText, /先通知原所有者/);
  assert.doesNotMatch(submissions.at(-1).summary.messageText, /交付妙记链接、总结、编号拟行动/);
  const archiveReader = make(); workers.push(archiveReader);
  await archiveReader.accept(discovery('123456789021')); await run(archiveReader);
  assert.equal((await state(archiveReader, '123456789021')).status, 'archive_accepted');
  assert.match(submissions.at(-1).summary.messageText, /analysis 保持 pending/);
  assert.doesNotMatch(submissions.at(-1).summary.messageText, /独立总结/);
  assert.match(messages.at(-1).body.content, /正在归档/);
  await writeDurableJson(policyPath, p);
  assert.equal(artifactToken('https://evil.test/docx/token', 'docx'), '');
  assert.equal(transcriptLink('<a href="https://tenant.feishu.cn/docx/summary">summary</a>'), '');
  const reader = createMeetingMaterialReader(runtime, {
    api: async args => args.url.endsWith('/recording') ? { recording: { url: 'https://tenant.feishu.cn/minutes/minute' } } : { related_artifacts: {} },
    exportTranscript: async () => { throw Object.assign(new Error('permission deny'), { code: 2091005 }); },
    cli: async args => ({ document: { content: args.includes('https://tenant.feishu.cn/docx/note')
      ? '<p>AI summary</p><h1>文字记录</h1><a href="https://tenant.feishu.cn/docx/transcript">source</a>'
      : '<title>文字记录</title><p>speaker 00:00:01 hello</p><p>speaker 00:16:27 end</p>' } }),
  });
  const read = await reader(discovery('123456789011'), { noteUrl: 'https://tenant.feishu.cn/docx/note' });
  assert.equal(read.status, 'readable_transcript'); assert.equal(read.errors[0].code, 2091005);
  assert.equal((await readRecord(read.sourcePath)).transcriptUrl, 'https://tenant.feishu.cn/docx/transcript');
  // Real failure mode: artifact fields are hidden, but meeting metadata exposes
  // a Note ID. Opted-in user metadata resolves it; Bot still reads the text.
  const lookupCalls = [];
  let noteType = 'normal', returnedNoteId = '123456789099';
  const lookupReader = createMeetingMaterialReader(runtime, {
    api: async args => {
      lookupCalls.push({ kind: 'api', mode: args.params?.query_mode });
      if (args.url.endsWith('/recording')) return { recording: { url: 'https://tenant.feishu.cn/minutes/private' } };
      return args.params.query_mode === 0 ? { meeting: { note_id: '123456789099' } } : { related_artifacts: {} };
    },
    exportTranscript: async () => { throw Object.assign(new Error('private Minutes'), { httpStatus: 403 }); },
    cli: async (args, identity = 'bot', options = {}) => {
      lookupCalls.push({ kind: args[0], identity });
      if (args[1] === '+transcript') {
        assert.equal(identity, 'user');
        await writeFile(join(options.cwd, args[args.indexOf('--output') + 1]), 'Speaker 00:00:01 original unified speech\nSpeaker 00:22:30 final page');
        return { success: true };
      }
      if (args[0] === 'note') return { note: { note_id: returnedNoteId, note_display_type: noteType,
        note_doc_token: 'note', verbatim_doc_token: 'transcript' } };
      assert.equal(identity, 'bot', 'user metadata authorization never changes content identity');
      return { document: { content: args.includes('https://tenant.feishu.cn/docx/note')
        ? '<p>summary only</p>' : '<p>Speaker 00:00:01 original speech</p>' } };
    },
  });
  const defaultRead = await lookupReader(discovery('123456789012'), {}, p);
  assert.equal(defaultRead.status, 'permission_denied');
  assert.ok(!lookupCalls.some(c => c.kind === 'note' || c.mode === 0), 'no implicit user authorization');
  const withLookup = await lookupReader(discovery('123456789013'), {}, { ...p, userNoteLookup: true });
  assert.equal(withLookup.status, 'readable_transcript');
  assert.equal(withLookup.noteLookup.identity, 'user'); assert.equal(withLookup.identity, 'bot');
  assert.equal(withLookup.transcriptUrl, 'https://tenant.feishu.cn/docx/transcript');
  assert.equal(lookupCalls.filter(c => c.kind === 'note').length, 1);
  noteType = 'unified';
  const unified = await lookupReader(discovery('123456789014'), {}, { ...p, userNoteLookup: true });
  assert.equal(unified.transcriptPath, undefined, 'unified tokens are not standalone transcripts');
  const unifiedEnabled = await lookupReader(discovery('123456789022'), {}, { ...p, userNoteLookup: true, userNoteTranscript: true });
  assert.equal(unifiedEnabled.status, 'readable_transcript');
  assert.equal(unifiedEnabled.transcriptIdentity, 'user');
  assert.ok(unifiedEnabled.unifiedTranscriptPath);
  const failedUnifiedReader = createMeetingMaterialReader(runtime, {
    api: async args => args.params?.query_mode === 0 ? { meeting: { note_id: '123456789099' } } : {},
    cli: async args => {
      if (args[1] === '+detail') return { note: { note_id: '123456789099', note_display_type: 'unified' } };
      throw Error('Second transcript page unavailable');
    },
  });
  const failedUnified = await failedUnifiedReader(discovery('123456789023'), {}, { ...p, userNoteLookup: true, userNoteTranscript: true });
  assert.equal(failedUnified.transcriptPath, undefined, 'failed pagination must never publish a partial transcript');
  assert.ok(failedUnified.errors.some(e => e.stage === 'unified_transcript'));
  returnedNoteId = '123456789098';
  const mismatch = await lookupReader(discovery('123456789015'), {}, { ...p, userNoteLookup: true });
  assert.equal(mismatch.transcriptPath, undefined);
  assert.ok(mismatch.errors.some(e => e.message === 'Note metadata identity mismatch'));
  // The transcript export and public Docx links are independent artifacts.
  const digestReader = createMeetingMaterialReader(runtime, {
    api: async args => {
      if (args.url.endsWith('/recording')) return { recording: { url: 'https://tenant.feishu.cn/minutes/minute' } };
      if (args.params.query_mode === 0) return { meeting: { note_id: '123456789099' } };
      return { related_artifacts: {} };
    },
    exportTranscript: async () => '00:00:01 原始文字',
    cli: async args => args[0] === 'note'
      ? { note: { note_id: '123456789099', note_doc_token: 'note', verbatim_doc_token: 'transcript' } }
      : { document: { content: '<p>智能纪要</p>' } },
  });
  const digestMaterial = await digestReader(discovery('123456789024'), {}, { ...p, userNoteLookup: true },
    { includeDigestDocuments: true });
  assert.equal(digestMaterial.transcriptUrl, 'https://tenant.feishu.cn/minutes/minute');
  assert.equal(digestMaterial.summaryDocUrl, 'https://tenant.feishu.cn/docx/note');
  assert.equal(digestMaterial.verbatimDocUrl, 'https://tenant.feishu.cn/docx/transcript');
  const unavailable = await digestReader(discovery('123456789024'), {}, p, { includeDigestDocuments: true });
  assert.equal(unavailable.verbatimDocUrl, '');
  assert.match(unavailable.verbatimDocReason, /未返回独立文档/);

  const meetingId = '123456789025';
  const digestPolicy = { ...p, userNoteLookup: true, deliveryFormat: 'meeting_digest', deliveryNotBefore: new Date(Number(discovery(meetingId).endedAt) * 1000).toISOString() };
  let documentsReady = false, loseEditResponse = false, documentReads = 0;
  const lookupLateDocuments = (id, policy, known) => refreshMeetingDigestDocuments(runtime, id, policy, known, {
    api: async ({ url, params }) => {
      assert.ok(url.endsWith(`/meetings/${meetingId}`), 'only lookup artifacts for the target meeting');
      documentReads++;
      return params.query_mode === 1 ? { related_artifacts: {} }
        : { meeting: { note_id: documentsReady ? '123456789099' : undefined } };
    },
    cli: async (args, identity) => {
      assert.deepEqual(args, ['note', '+detail', '--note-id', '123456789099']);
      assert.equal(identity, 'user');
      return { note: { note_id: '123456789099', note_doc_token: 'note', verbatim_doc_token: 'transcript' } };
    },
  });
  await writeDurableJson(policyPath, digestPolicy);
  let answer;
  const digestApi = async args => {
    if (args.url.endsWith('/om_answer')) return { items: [answer] };
    if (args.url.endsWith(`/meetings/${meetingId}`)) return { meeting: {
      id: meetingId, topic: '数据对齐（演示）', start_time: '1796623645', end_time: '1796625376',
      participants: [
        { id: 'ou_bot', first_join_time: '1' },
        { id: 'ou_a', first_join_time: '1', name: '机器标签' },
        { id: 'ou_a', first_join_time: '2' },
        { id: 'ou_b', in_meeting_duration: '1' },
        { id: 'ou_not_joined', first_join_time: '0' },
        { id: 'ou_guest', user_type: 1, first_join_time: '1' },
      ],
    } };
    if (args.method === 'PUT') {
      calls.push(args);
      messages.find(item => args.url.endsWith(item.message_id)).body.content = args.data.content;
      if (loseEditResponse) { loseEditResponse = false; throw Error('edit response lost'); }
      return {};
    }
    return api(args);
  };
  const digestOptions = { api: digestApi, refreshDocuments: lookupLateDocuments, resolveParticipantName: id => ({ ou_a: '陈晨', ou_b: '李安' })[id],
    readMaterials: async (d, hints, policy, options) => {
      assert.equal(options.includeDigestDocuments, true);
      return { ...material(d.meetingId), summaryDocUrl: '', verbatimDocUrl: '' };
    } };
  const digestWorker = make(digestOptions); workers.push(digestWorker);
  failAdmission = true;
  const priorMessageCount = messages.length;
  await digestWorker.accept(discovery(meetingId));
  await run(digestWorker);
  const digestJob = await state(digestWorker, meetingId);
  assert.equal(digestJob.status, 'submitting_analysis');
  const headline = JSON.parse(messages.at(-1).body.content).text;
  assert.equal(headline, [
    '【2026-12-07 14:07】【数据对齐（演示）】',
    '会议纪要：暂无（待补收，独立总结完成后见本话题）',
    `会议原文：飞书妙记·录音 https://tenant.feishu.cn/minutes/m${meetingId}`,
    '参会人员：陈晨，李安（部分姓名待核实）',
    '会议时长：29分钟',
    '会后todo：暂无（待基础分析）',
  ].join('\n'));
  const digestTarget = submissions.at(-1).summary;
  assert.equal(digestTarget.meetingId, meetingId);
  assert.equal(digestTarget.sourceKind, 'feishu_meeting_digest');
  const digestFiles = meetingDigestFiles(root, meetingId);
  await run(digestWorker);
  assert.equal(documentReads, 2, 'initial attempt occurs without final analysis');
  const linksKey = (await digestWorker.store.active()).find(work => work.digestWork === 'links').key;
  assert.equal((await digestWorker.store.get(linksKey)).status, 'digest_pending');
  digestWorker.stop();
  const restarted = make(digestOptions); workers.push(restarted);
  documentsReady = true;
  loseEditResponse = true;
  await restarted.noteReady({ event: { note_source: { source_type: 'meeting', source_entity_id: meetingId } } });
  await restarted.idle();
  const signalKey = (await restarted.store.active()).find(work => work.digestWork === 'note').key;
  assert.equal((await restarted.store.get(signalKey)).status, 'digest_writeback_failed');
  assert.match(JSON.parse(messages.at(-1).body.content).text,
    /会议纪要：https:\/\/tenant\.feishu\.cn\/docx\/note\n会议原文：https:\/\/tenant\.feishu\.cn\/docx\/transcript/);
  assert.match(JSON.parse(messages.at(-1).body.content).text, /会后todo：暂无（待基础分析）$/);
  const puts = () => calls.filter(call => call.method === 'PUT').length;
  assert.equal(puts(), 1);
  clock += 5001;
  await run(restarted); // first recover the earlier analysis admission
  await run(restarted); // then verify the original edit, without issuing another PUT
  assert.equal((await restarted.store.get(signalKey)).digestResult.fields.summary.status, 'verified');
  clock += 60000;
  await run(restarted);
  assert.equal((await restarted.store.get(linksKey)).digestResult.fields.summary.status, 'verified');
  assert.equal((await state(restarted, meetingId)).status, 'analysis_accepted');
  assert.equal(puts(), 1, 'readback after an uncertain edit does not write it again');
  assert.equal(documentReads, 4, 'already-visible links are never fetched again');
  assert.equal(messages.length, priorMessageCount + 1, 'analysis recovery does not duplicate the root');
  await writeDurableJson(digestFiles.todos, { todos: ['核对数据清单', '补齐统计口径'] });
  answer = { ...messages.at(-1), message_id: 'om_answer', root_id: digestTarget.messageId,
    thread_message_position: '0', body: { content: 'verified answer' } };
  const queued = await restarted.queueDigestDelivery(digestTarget, 'om_answer');
  await run(restarted);
  assert.equal((await restarted.store.get(queued.key)).receipt.todos, 'verified');
  assert.match(JSON.parse(messages.at(-1).body.content).text, /会议原文：https:\/\/tenant\.feishu\.cn\/docx\/transcript[\s\S]+会后todo：1\. 核对数据清单；2\. 补齐统计口径$/);
  assert.match(JSON.parse(messages.at(-1).body.content).text, /Agent 独立总结 https:\/\/applink.feishu.cn\/client\/thread\/open\?.+&thread_position=0/);
  await restarted.queueDigestDelivery(digestTarget, 'om_answer');
  await run(restarted);
  assert.equal(puts(), 2, 'duplicate final delivery does not repeat writeback');
  const repairCommand = 'b'.repeat(24) + '.json';
  await writeDurableJson(join(root, 'meeting-ingest', 'commands', repairCommand), { action: 'repair-digest', meetingId });
  await restarted.commands(); await restarted.idle();
  const repair = await readRecord(join(root, 'meeting-ingest', 'command-receipts', repairCommand));
  assert.equal((await restarted.store.get(repair.digestKey)).receipt.fields.verbatim.status, 'verified');
  assert.equal(puts(), 2, 'repair on already complete content is read-only');
  const rootMessage = messages.at(-1);
  const finishedText = JSON.parse(rootMessage.body.content).text;
  const replaceVerbatim = value => rootMessage.body.content = JSON.stringify({ text: finishedText.replace(
    /会议原文：[^\n]+/, `会议原文：${value}`) });
  replaceVerbatim('暂无（待补收，核实后回填）');
  const terminal = await patchMeetingDigest(digestJob, { api: digestApi, appId: p.appId, terminal: true,
    refreshDocuments: async known => {
      assert.equal(known.summaryDocUrl, 'https://tenant.feishu.cn/docx/note');
      return { errors: [{ httpStatus: 403 }] };
    } });
  assert.equal(terminal.fields.verbatim.status, 'no_access');
  assert.match(JSON.parse(rootMessage.body.content).text, /会议原文：暂无（当前权限无法核实链接）[\s\S]+补齐统计口径$/);
  const unifiedOnly = await patchMeetingDigest(digestJob, { api: digestApi, appId: p.appId, terminal: false,
    refreshDocuments: async () => ({ unified: true, verbatimDocReason: '飞书提供一体式纪要，未返回独立逐字稿文档' }) });
  assert.equal(unifiedOnly.fields.verbatim.status, 'not_standalone');
  await writeDurableJson(policyPath, { ...digestPolicy, notBefore: '2099-01-01T00:00:00Z' });
  const deniedRepair = 'c'.repeat(24) + '.json';
  await writeDurableJson(join(root, 'meeting-ingest', 'commands', deniedRepair), { action: 'repair-digest', meetingId });
  await restarted.commands(); await restarted.idle();
  assert.match((await readRecord(join(root, 'meeting-ingest', 'command-receipts', deniedRepair))).error, /scope changed/);
  assert.match(renderMeetingDigest({ ...digestJob.meetingDigest, endedAt: '1796628085', originalEntry: '', verbatimDocUrl: '',
    verbatimDocReason: '飞书接口返回 99991672' }, []), /会议原文：暂无（飞书接口返回 99991672）[\s\S]+会议时长：1小时14分\n会后todo：暂无$/);
  console.log('meeting digest: verified display fields, native documents despite Minutes export, late document and draft-action updates with idempotent readback passed');
  console.log('meeting ingest: scope, observer handoff, subsequent event, retry, restart, material aliases, ambiguous send readback, durable admission, pause, limits and ACL fallback passed');
} finally { for (const w of workers) w.stop(); await rm(root, { recursive: true, force: true }); }
