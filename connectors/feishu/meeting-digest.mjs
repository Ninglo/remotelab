import { join } from 'node:path';
import { readRecord, writeDurableJson } from '../../lib/durable-records.mjs';
import { artifactToken, materialError, meetingApi } from './meeting-materials.mjs';

const time = value => /^\d+$/.test(String(value || '')) ? Number(value) * 1000 : Date.parse(value);
const line = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
const beijingTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function usesMeetingDigest(policy, discovery) {
  return policy.deliveryFormat === 'meeting_digest'
    && time(discovery.endedAt) >= Date.parse(policy.deliveryNotBefore);
}

export async function resolveMeetingAttendance(meeting, botOpenId, resolveName) {
  if (!Array.isArray(meeting?.participants)) return { names: [], incomplete: true };
  const joined = new Set();
  let incomplete = false;
  for (const person of meeting.participants) {
    if (!(Number(person?.first_join_time) > 0 || Number(person?.in_meeting_duration) > 0)) continue;
    const id = typeof person.id === 'string' ? person.id : person.id?.open_id;
    if (id && id === botOpenId) continue;
    if ((person.user_type && Number(person.user_type) !== 1) || !/^ou_[A-Za-z0-9_]+$/.test(id || '')) {
      incomplete = true;
      continue;
    }
    joined.add(id);
  }
  const results = await Promise.allSettled([...joined].map(async id => line(await resolveName(id))));
  if (Number(meeting.participant_count_accumulated) > meeting.participants.length) incomplete = true;
  const names = results.map(result => result.status === 'fulfilled' ? result.value : '');
  return { names: names.filter(Boolean), incomplete: incomplete || names.includes('') };
}

function documentLine(url, reason) {
  return artifactToken(url, 'docx') ? url : `暂无（${line(reason) || '飞书未返回独立文档链接'}）`;
}

export function renderMeetingDigest(digest, todos) {
  const start = time(digest.startedAt);
  const end = time(digest.endedAt);
  const minutes = Number.isFinite(start) && end > start ? Math.max(1, Math.round((end - start) / 60000)) : null;
  const duration = minutes === null ? '暂无（缺少实际起止时间）' : minutes >= 60
    ? `${Math.floor(minutes / 60)}小时${minutes % 60}分` : `${minutes}分钟`;
  const names = digest.attendance?.names || [];
  const attendees = names.length ? names.join('，') + (digest.attendance.incomplete ? '（部分姓名待核实）' : '')
    : '暂无（参会姓名未核实）';
  const todo = todos === undefined ? '暂无（待基础分析）' : todos.length
    ? todos.map((title, index) => `${index + 1}. ${title}`).join('；') : '暂无';
  return [
    `【${Number.isFinite(start) ? beijingTime.format(start) : '开始时间未知'}】【${line(digest.topic) || '会议'}】`,
    `会议纪要：${documentLine(digest.summaryDocUrl, digest.summaryDocReason)}`,
    `会议原文：${documentLine(digest.verbatimDocUrl, digest.verbatimDocReason)}`,
    `参会人员：${attendees}`,
    `会议时长：${duration}`,
    `会后todo：${todo}`,
  ].join('\n');
}

export function meetingDigestFiles(storageDir, meetingId) {
  const dir = join(storageDir, 'meeting-ingest', 'materials', meetingId);
  return { todos: join(dir, 'group-todos.json'), receipt: join(dir, 'group-digest-receipt.json') };
}

export async function readMeetingDigestTodos(storageDir, meetingId) {
  const submission = await readRecord(meetingDigestFiles(storageDir, meetingId).todos);
  if (!Array.isArray(submission?.todos) || submission.todos.some(title => !line(title))) return null;
  return submission.todos.map(line);
}

export function readDigestMessageText(item, { chatId, appId }) {
  if (item?.chat_id !== chatId || item.sender?.sender_type !== 'app'
      || item.sender?.id !== appId || item.deleted) return '';
  try { return JSON.parse(item.body?.content).text || ''; } catch { return ''; }
}

// Only the final delivery of the original synthetic request can update its
// root. The analysis supplies structured actions, never provider IDs or text
// to edit. The update is idempotent across delivery retries and restart.
export async function updateMeetingDigestRoot(runtime, target, {
  api = args => meetingApi(runtime, args), getJob,
} = {}) {
  if (!/^\d{10,30}$/.test(target.meetingId || '') || !/^om_[A-Za-z0-9]+$/.test(target.messageId || ''))
    throw Error('Invalid meeting digest target');
  const storage = runtime.config.storageDir;
  const job = await getJob(target.meetingId);
  const policy = await readRecord(join(storage, 'meeting-ingest-policy.json'));
  if (!job?.meetingDigest || job.messageId !== target.messageId || job.chatId !== target.chatId
      || policy?.enabled !== true || policy.appId !== runtime.config.appId || policy.chatId !== job.chatId
      || policy.tenantKey !== job.discovery.tenantKey || !usesMeetingDigest(policy, job.discovery))
    throw Error('Meeting digest target is outside current policy');
  const files = meetingDigestFiles(storage, target.meetingId);
  const receipt = { meetingId: target.meetingId, messageId: target.messageId, checkedAt: new Date().toISOString() };
  let status;
  try {
    const todos = job.processingMode === 'transcribe_archive' ? [] : await readMeetingDigestTodos(storage, target.meetingId);
    if (!todos) throw Error('Missing or invalid meeting action summary');
    const text = renderMeetingDigest(job.meetingDigest, todos);
    const url = `/open-apis/im/v1/messages/${target.messageId}`;
    const read = async () => readDigestMessageText(
      (await api({ method: 'GET', url })).items?.find(item => item.message_id === target.messageId),
      { chatId: job.chatId, appId: policy.appId });
    const current = await read();
    if (current !== text) {
      if (!current || current !== job.outboundText) throw Error('Meeting digest root changed or could not be verified');
      await api({ method: 'PUT', url, data: { msg_type: 'text', content: JSON.stringify({ text }) } });
      if (await read() !== text) throw Error('Meeting digest root update could not be verified');
    }
    status = { ...receipt, status: 'verified' };
  } catch (error) {
    status = { ...receipt, status: 'failed', error: materialError(error) };
  }
  await writeDurableJson(files.receipt, status);
  return status;
}
