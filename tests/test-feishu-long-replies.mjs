import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const home = await mkdtemp(join(tmpdir(), 'feishu-long-replies-'));
setIsolatedTestHome(home);
process.env.REMOTELAB_PUBLIC_BASE_URL = 'https://chat.example.test';
const { sendFeishuText, processSourceDeliveryOnce } = await import('../scripts/feishu-connector.mjs');
const outbox = await import('../chat/source-deliveries.mjs');
const { publishLiveAssistantReplies } = await import('../chat/native-final-publication.mjs');
const target = { chatId: 'chat', messageId: 'anchor', threadId: 'thread', replyInThread: true };
const text = '# 完整答复\n\n' + '中文完整内容。'.repeat(1600) + '\n\n最后一段：不能丢失。';
const requestRemoteLab = async (path, { body = {} } = {}) => {
  if (path.endsWith('/claim')) return { response: { ok: true }, json: { claim: await outbox.claimSourceDelivery(body) } };
  const [, id, action] = /\/api\/source-deliveries\/([^/]+)\/(complete|fail|resolve)/.exec(path) || [];
  assert(id, path);
  const delivery = action === 'complete' ? await outbox.completeSourceDelivery(id, body.leaseId, body)
    : action === 'fail' ? await outbox.failSourceDelivery(id, body.leaseId, body.error, body)
    : await outbox.resolveSourceDelivery(id, body);
  return { response: { ok: true }, json: { delivery } };
};
function fixture(route) {
  const uploads = [], sends = [];
  const runtime = { config: { sourceRouteId: route, storageDir: join(home, route) },
    appClient: { im: { v1: {
      file: { create: async payload => { uploads.push(payload); return { file_key: 'file_full' }; } },
      message: {
        reply: async payload => { sends.push(payload); return { code: 0, data: { message_id: `sent-${route}`, thread_id: 'thread' } }; },
        create: async payload => { sends.push(payload); return { code: 0, data: { message_id: `sent-${route}` } }; },
      },
    } } } };
  return { runtime, uploads, sends };
}
async function enqueue(route, body = text) {
  return outbox.enqueueSourceDelivery({ sessionId: route, responseId: 'answer', text: body,
    sourceDelivery: { connector: 'feishu', sourceRouteId: route, target } });
}

try {
  // Exactly at the old limit remains a normal post; the next character is
  // preserved in a file. The file must not expose hidden model content.
  const f = fixture('boundary');
  await sendFeishuText(f.runtime, target, 'a'.repeat(5000), 'boundary-5000');
  assert.equal(f.sends[0].data.msg_type, 'post');
  assert.equal(f.uploads.length, 0);
  const full = 'a'.repeat(5000) + '尾';
  await sendFeishuText(f.runtime, target, `<private>secret</private>${full}<hide>hidden</hide>`, 'boundary-5001');
  assert.equal(f.uploads[0].data.file.toString('utf8'), full);
  assert.equal(f.uploads[0].data.file_name, '完整答复.md');
  assert.equal(f.sends[1].data.msg_type, 'file');
  assert.equal(f.sends[1].data.uuid, 'boundary-5001');
  assert.equal(f.sends[1].path.message_id, 'anchor');
  assert.equal(f.sends[1].data.reply_in_thread, true);
  assert.equal(f.sends.length, 2, 'one visible send per reply');

  // JSON/markup overhead can overflow the budget without 5,000 characters.
  const markup = '\u0001'.repeat(4500);
  await sendFeishuText(f.runtime, target, markup, 'expanded-payload');
  assert.equal(f.sends.at(-1).data.msg_type, 'file');
  assert.equal(f.uploads.at(-1).data.file.toString('utf8'), markup);

  // Mainline and private destinations keep their normal routing.
  await sendFeishuText(f.runtime, { chatId: 'private' }, text, 'private-full');
  assert.equal(f.sends.at(-1).data.receive_id, 'private');
  await sendFeishuText(f.runtime, { chatId: 'group', chatType: 'group', messageId: 'main' }, text, 'main-full');
  assert.equal(f.sends.at(-1).path.message_id, 'main');
  assert.equal(f.sends.at(-1).data.reply_in_thread, false);

  const digest = fixture('meeting-digest');
  const digestTargets = [];
  digest.runtime.queueMeetingDigestDelivery = async (summary, replyId) => {
    assert.equal(digest.sends.length, 1, 'never signal a summary before topic publication');
    assert.equal(replyId, 'sent-meeting-digest');
    digestTargets.push(summary);
  };
  digest.runtime.appClient.im.v1.image = {
    create: async payload => { digest.uploads.push(payload); return { image_key: 'img_native_view' }; },
  };
  const meetingPlan = { connector: 'feishu', sourceRouteId: 'meeting-digest',
    target: { ...target, sourceKind: 'feishu_meeting_digest', meetingId: '123456789025' } };
  const attachment = { mimeType: 'image/png', originalName: 'native.png', data: 'aW1hZ2U=' };
  const file = { mimeType: 'application/pdf', originalName: '补充材料.pdf', assetId: 'asset-example' };
  const final = { text: '## 独立纪要\n\n保留完整正文。\n\n## 章节时间线\n\n00:00 开场',
    attachments: [attachment, file] };
  // A 5,000-character generic Markdown limit must not split a meeting post
  // which is still within the provider's rich-text byte limit.
  final.text += '\n\n' + '正文。'.repeat(1750) + '末尾。';
  assert.deepEqual(outbox.buildReplyDeliveries(meetingPlan, final, { running: true, surfaceKind: 'progress' }), []);
  await publishLiveAssistantReplies({ runId: 'digest-run', options: {} }, [
    { seq: 1, type: 'message', role: 'assistant', phase: 'commentary', content: '<progress>分析中</progress>' },
    { seq: 2, type: 'message', role: 'assistant', phase: 'final', content: final.text },
  ], { plan: meetingPlan, running: false,
    store: { get: () => assert.fail('meeting digest must publish only at terminal settlement') } });
  const parts = outbox.buildReplyDeliveries(meetingPlan, final, { running: false });
  assert.equal(parts.length, 1);
  assert.deepEqual(parts[0].attachments, [attachment, file]);
  assert.equal(outbox.buildReplyDeliveries({ ...meetingPlan, target }, final, { running: false }).length, 3);
  await outbox.enqueueSourceDelivery({ sessionId: 'digest', responseId: 'digest', sourceDelivery: meetingPlan, ...final });
  await processSourceDeliveryOnce(digest.runtime, { requestRemoteLab });
  assert.equal(digest.uploads.length, 1);
  assert.equal(digest.sends.length, 1);
  assert.equal(digestTargets.length, 1);
  assert.equal(digestTargets[0].meetingId, '123456789025');
  const [reply] = digest.sends;
  assert.equal(reply.path.message_id, target.messageId);
  assert.equal(reply.data.reply_in_thread, true);
  assert.equal(reply.data.msg_type, 'post');
  const rows = JSON.parse(reply.data.content).zh_cn.content;
  assert(rows.flat().some(row => row.tag === 'img' && row.image_key === 'img_native_view'));
  assert.match(JSON.stringify(rows), /独立纪要[\s\S]+章节时间线[\s\S]+末尾。/);
  assert.match(JSON.stringify(rows), /https:\/\/chat\.example\.test\/api\/assets\/asset-example\/download/);
  console.log('meeting digest: one Feishu topic post retains text, timeline, inline image and authenticated file link');

  // A lost acknowledgement, before or after controller commit, is recovered
  // from the durable connector receipt with zero additional provider calls.
  for (const committed of [false, true]) {
    const route = `ack-${committed}`;
    const g = fixture(route);
    const delivery = await enqueue(route);
    await processSourceDeliveryOnce(g.runtime, { requestRemoteLab: async (path, options) => {
      if (path.endsWith('/complete')) {
        if (committed) await requestRemoteLab(path, options);
        return { response: { ok: false }, json: { error: 'controller disconnected' } };
      }
      return requestRemoteLab(path, options);
    } });
    assert.equal(g.uploads.length, 1);
    assert.equal(g.uploads[0].data.file.toString('utf8'), text);
    assert.equal(g.sends.length, 1);
    assert.equal(g.sends[0].data.uuid, delivery.id);
    const restarted = { ...g.runtime };
    delete restarted.deliveryReceipts;
    await processSourceDeliveryOnce(restarted, { requestRemoteLab, receiptReplayOptions: { now: Date.now() + 60000 } });
    assert.equal((await outbox.getSourceDelivery(delivery.id)).state, 'delivered');
    assert.equal(g.uploads.length, 1);
    assert.equal(g.sends.length, 1);
  }

  // Upload failures happen before visible sends and can safely retry.
  const upload = fixture('upload');
  const uploadDelivery = await enqueue('upload');
  const originalUpload = upload.runtime.appClient.im.v1.file.create;
  upload.runtime.appClient.im.v1.file.create = async () => { throw Object.assign(new Error('upload disconnected'), { code: 'ECONNRESET' }); };
  await assert.rejects(processSourceDeliveryOnce(upload.runtime, { requestRemoteLab }));
  assert.equal((await outbox.getSourceDelivery(uploadDelivery.id)).state, 'pending');
  assert.equal(upload.sends.length, 0);
  upload.runtime.appClient.im.v1.file.create = originalUpload;
  await processSourceDeliveryOnce(upload.runtime, { requestRemoteLab: async (path, options) => {
    if (path.endsWith('/claim')) options = { ...options, body: { ...options.body, now: Date.now() + 60000 } };
    return requestRemoteLab(path, options);
  } });
  assert.equal((await outbox.getSourceDelivery(uploadDelivery.id)).state, 'delivered');
  assert.equal(upload.sends.length, 1);

  // A message timeout is uncertain: do not upload/send the original again.
  // Subsequent ordinary replies must still be able to complete.
  const uncertain = fixture('uncertain');
  const uncertainDelivery = await enqueue('uncertain');
  const originalReply = uncertain.runtime.appClient.im.v1.message.reply;
  let timeouts = 0;
  uncertain.runtime.appClient.im.v1.message.reply = async () => {
    timeouts++; throw Object.assign(new Error('message timeout'), { code: 'ETIMEDOUT' });
  };
  await assert.rejects(processSourceDeliveryOnce(uncertain.runtime, { requestRemoteLab }));
  assert.equal((await outbox.getSourceDelivery(uncertainDelivery.id)).state, 'unknown');
  uncertain.runtime.appClient.im.v1.message.reply = originalReply;
  const later = await outbox.enqueueSourceDelivery({ sessionId: 'uncertain', responseId: 'later', text: '普通回复',
    sourceDelivery: { connector: 'feishu', sourceRouteId: 'uncertain', target } });
  await processSourceDeliveryOnce(uncertain.runtime, { requestRemoteLab });
  await processSourceDeliveryOnce(uncertain.runtime, { requestRemoteLab });
  assert.equal((await outbox.getSourceDelivery(later.id)).state, 'delivered');
  assert.equal(uncertain.uploads.length, 1);
  assert.equal(timeouts, 1);
  assert.equal(uncertain.sends.at(-1).data.msg_type, 'post');
  // Sync details are a durable display contract independent of text length or
  // reply location. Tables and the complete conclusion remain expandable.
  const details = fixture('details');
  const detailText = '结论：可以采纳。\n\n| 项目 | 依据 |\n| --- | --- |\n| 设计 | 保留原文 |\n\n仍需决定：第一批范围。';
  const foldedDetails = { title: '同步复核结果', summary: '结论：可以采纳。', url: 'https://example.com/original-work' };
  const detailDelivery = await outbox.enqueueSourceDelivery({ sessionId: 'details', responseId: 'review', text: detailText,
    foldedDetails, sourceDelivery: { connector: 'feishu', sourceRouteId: 'details', target } });
  await processSourceDeliveryOnce(details.runtime, { requestRemoteLab: async (path, options) => {
    if (path.endsWith('/complete')) return { response: { ok: false }, json: { error: 'lost acknowledgement' } };
    return requestRemoteLab(path, options);
  } });
  const card = JSON.parse(details.sends[0].data.content);
  assert.equal(card.body.elements[0].content, foldedDetails.summary);
  const panel = card.body.elements.at(-1);
  assert.equal(panel.tag, 'collapsible_panel'); assert.equal(panel.expanded, false);
  assert(!panel.elements.some(e => e.tag === 'table'), 'Feishu forbids native tables inside collapsed panels');
  assert.match(JSON.stringify(panel), /\*\*项目\*\*：设计/);
  assert.match(JSON.stringify(panel), /\*\*依据\*\*：保留原文/);
  assert.match(JSON.stringify(panel), /仍需决定/);
  assert.equal(details.sends[0].data.reply_in_thread, true);
  const restartedDetails = { ...details.runtime }; delete restartedDetails.deliveryReceipts;
  await processSourceDeliveryOnce(restartedDetails, { requestRemoteLab, receiptReplayOptions: { now: Date.now() + 60000 } });
  assert.equal((await outbox.getSourceDelivery(detailDelivery.id)).state, 'delivered');
  assert.equal(details.sends.length, 1, 'controller restart replays only the acknowledgement');
  await sendFeishuText(details.runtime, { chatId: 'group', chatType: 'group', messageId: 'main', foldedDetails }, '短复核也可展开。', 'short-review');
  assert.equal(details.sends.at(-1).data.reply_in_thread, false, 'explicit mainline stays mainline with collapsed details');
  assert.equal(JSON.parse(details.sends.at(-1).data.content).body.elements.at(-1).expanded, false);
  const rejectCard = details.runtime.appClient.im.v1.message.reply;
  details.runtime.appClient.im.v1.message.reply = async payload => payload.data.msg_type === 'interactive'
    ? { code: 230099, msg: 'invalid card' } : rejectCard(payload);
  await sendFeishuText(details.runtime, { ...target, foldedDetails }, detailText, 'rejected-details');
  assert.equal(details.sends.at(-1).data.msg_type, 'file', 'definite card rejection cannot flatten the details');
  assert.equal(details.uploads.at(-1).data.file.toString('utf8'), detailText);
  console.log('Feishu long replies: complete files, payload budget, routing, safe retries and restart recovery passed');
} finally {
  await rm(home, { recursive: true, force: true });
}
