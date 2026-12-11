import { join } from 'node:path';
import { readRecord } from '../../lib/durable-records.mjs';
import { artifactToken, denied } from './meeting-materials.mjs';

const time = value => /^\d+$/.test(String(value || '')) ? Number(value) * 1000 : Date.parse(value);
const line = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
const documentSlots = [['会议纪要：', 'summaryDocUrl', 'summaryDocReason', 'summary'],
  ['会议原文：', 'verbatimDocUrl', 'verbatimDocReason', 'verbatim']];
const todoLabel = '会后todo：';
const todoLine = todos => todos === undefined ? '暂无（待基础分析）' : todos.length
  ? todos.map((title, index) => `${index + 1}. ${title}`).join('；') : '暂无';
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
  const todo = todoLine(todos);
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
  return { todos: join(dir, 'group-todos.json') };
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

// Match the immutable parts against the proven original. Only the three
// machine-owned slots may differ across updates, restarts or older versions.
export function meetingDigestLines(text, original) {
  const lines = text.split('\n'), base = (original || '').split('\n');
  if (lines.length !== 6 || base.length !== 6 || [0, 3, 4].some(i => lines[i] !== base[i])
      || !lines[5].startsWith(todoLabel)
      || documentSlots.some(([label], i) => !lines[i + 1].startsWith(label))) return null;
  return lines;
}

export function missingDigestDocuments(digest) {
  return documentSlots.some(([, key]) => !artifactToken(digest[key], 'docx'));
}

// Called only by the same durable inbox, which serializes all patches of a
// meeting. Each attempt starts with the live root; a lost PUT never resends it.
export async function patchMeetingDigest(job, { api, appId, todos, refreshDocuments, terminal }) {
  const url = `/open-apis/im/v1/messages/${job.messageId}`;
  const read = async () => readDigestMessageText(
    (await api({ method: 'GET', url })).items?.find(item => item.message_id === job.messageId),
    { chatId: job.chatId, appId });
  const current = await read();
  const lines = meetingDigestLines(current, job.outboundText);
  if (!lines) throw Object.assign(Error('Original meeting digest identity or format no longer matches'), { retryable: false });
  const fields = {};
  let errors = [];
  if (refreshDocuments) {
    const known = Object.fromEntries(documentSlots.map(([label, key], i) => {
      const url = lines[i + 1].slice(label.length);
      return [key, artifactToken(url, 'docx') ? url : ''];
    }));
    const refreshed = missingDigestDocuments(known) ? await refreshDocuments(known) : {};
    errors = refreshed.errors || [];
    for (const [i, [label, key, reason, field]] of documentSlots.entries()) {
      const found = known[key] || refreshed[key];
      const unified = field === 'verbatim' && refreshed.unified === true;
      const blocked = errors.some(error => denied(error));
      const state = artifactToken(found, 'docx') ? 'verified' : unified ? 'not_standalone'
        : !terminal ? 'pending' : blocked ? 'no_access' : errors.length ? 'lookup_failed' : 'not_found';
      fields[field] = { status: state, ...(state === 'verified' ? { url: found } : {}) };
      if (state !== 'pending') lines[i + 1] = label + documentLine(found,
        unified ? refreshed[reason] : blocked ? '当前权限无法核实链接' : errors.length ? '飞书查询失败，未核实链接' : '限时内未查到独立文档');
    }
  }
  if (todos !== undefined) lines[5] = todoLabel + todoLine(todos);
  const text = lines.join('\n');
  if (text !== current) {
    await api({ method: 'PUT', url, data: { msg_type: 'text', content: JSON.stringify({ text }) } });
    if (await read() !== text) throw Error('Meeting digest root update could not be verified');
  }
  return { fields, errors, changed: text !== current };
}
