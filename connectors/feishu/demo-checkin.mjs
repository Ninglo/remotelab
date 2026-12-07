import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isFeishuTopicChat } from './index.mjs';

const validChat = /^oc_[a-zA-Z0-9]+$/;
const validMessage = /^om_[a-zA-Z0-9]+$/;
const validThread = /^omt_[a-zA-Z0-9]+$/;

export function normalizeDemoCheckin(value) {
  if (value == null) return null;
  const {chatId, tenantKey, directory, deskUrl, endsAt} = value;
  const url = new URL(deskUrl);
  if (typeof chatId !== 'string' || !validChat.test(chatId) || !/^[a-zA-Z0-9]+$/.test(tenantKey || '') || typeof directory !== 'string' || !isAbsolute(directory) || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !Number.isFinite(Date.parse(endsAt))) {
    throw new Error('demoCheckin needs an exact group, tenant, absolute state directory, HTTPS desk URL and expiration');
  }
  return {chatId, tenantKey, directory, deskUrl: url.href, endsAt: Date.parse(endsAt)};
}

export function parseDemoCheckin(config, summary, text, now = Date.now()) {
  if (!config || now >= config.endsAt || summary.chatId !== config.chatId || summary.sender?.tenantKey !== config.tenantKey ||
      summary.sender?.senderType !== 'user' || summary.sender?.isInternal === false || !['group', 'topic'].includes(summary.chatType) ||
      !['text', 'post'].includes(summary.messageType)) return null;
  const match = String(text || '').trim().match(/^\/demo(?:\s+([\s\S]*))?$/i);
  return match ? { demoCheckin: true, hasTaskText: Boolean(match[1]?.trim()), commands: [] } : null;
}

export async function registerDemoCheckin(config, summary) {
  const root = validMessage.test(summary.rootId || '') ? summary.rootId : (!summary.parentId && validMessage.test(summary.messageId || '') ? summary.messageId : '');
  if (!isFeishuTopicChat(summary) || !root) return null;
  const thread = [summary.threadId, summary.topicId].find(id => validThread.test(id || ''));
  const url = thread ? new URL('https://applink.feishu.cn/client/thread/open') : new URL('https://applink.feishu.cn/client/message/link');
  if (thread) {
    url.searchParams.set('open_chat_id', summary.chatId);
    url.searchParams.set('open_thread_id', thread);
  } else url.searchParams.set('message_id', root);
  const id = createHash('sha256').update(`${config.tenantKey}\0${config.chatId}\0${root}`).digest('hex').slice(0, 20);
  const record = {id, createdAt: new Date().toISOString(), topicUrl: url.href};
  await mkdir(config.directory, {recursive:true, mode:0o700});
  const dest = join(config.directory, `${id}.json`);
  const temp = join(config.directory, `.pending-${randomUUID()}`);
  try {
    await writeFile(temp, JSON.stringify(record) + '\n', {flag:'wx', mode:0o600});
    try { await link(temp, dest); return record; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return JSON.parse(await readFile(dest, 'utf8'));
    }
  } finally { await rm(temp, {force:true}); }
}

export function demoCheckinReply(config, record, hasTaskText) {
  if (!record) return '请在本群新建一个话题，在该话题发送 /demo。当前没有登记。';
  const desk = new URL(config.deskUrl);
  desk.searchParams.set('round', record.id);
  return `已接入 Franka Demo · ${record.id.slice(0,8)}\n${hasTaskText ? '原始任务写在这条话题里，场控会在这里确认。' : '请在本话题告诉我你想让 Franka 做什么。'}\n场控台：${desk.href}\n这一步只登记，不启动真机。`;
}
