import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isFeishuTopicChat } from './index.mjs';

const validChat = /^oc_[a-zA-Z0-9]+$/;
const validMessage = /^om_[a-zA-Z0-9]+$/;
const validThread = /^omt_[a-zA-Z0-9]+$/;
const greeting = /^(?:hello|hi|hey|你好|您好|哈[喽啰]|嗨|大家好|你好啊)[\s!！。.，,~～👋]*$/iu;
const isTopicRoot = summary => (!summary.rootId || summary.rootId === summary.messageId)
  && (!summary.parentId || summary.parentId === summary.messageId);

export function normalizeDemoCheckin(value) {
  if (value == null) return null;
  const {chatId, tenantKey, directory, deskUrl, endsAt, workflowEntry, choiceCards} = value;
  const url = new URL(deskUrl);
  if (typeof chatId !== 'string' || !validChat.test(chatId) || !/^[a-zA-Z0-9]+$/.test(tenantKey || '') || typeof directory !== 'string' || !isAbsolute(directory) || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !Number.isFinite(Date.parse(endsAt))) {
    throw new Error('demoCheckin needs an exact group, tenant, absolute state directory, HTTPS desk URL and expiration');
  }
  if (workflowEntry !== undefined && (typeof workflowEntry !== 'string' || !isAbsolute(workflowEntry) || !/^[\/A-Za-z0-9_.-]+$/.test(workflowEntry))) throw new Error('invalid demo workflow entry');
  return {chatId, tenantKey, directory, deskUrl: url.href, endsAt: Date.parse(endsAt), workflowEntry, choiceCards: choiceCards===true && Boolean(workflowEntry)};
}

export function parseDemoCheckin(config, summary, text, now = Date.now()) {
  if (!config || now >= config.endsAt || summary.chatId !== config.chatId || summary.sender?.tenantKey !== config.tenantKey ||
      summary.sender?.senderType !== 'user' || summary.sender?.isInternal === false || !['group', 'topic'].includes(summary.chatType) ||
      !['text', 'post'].includes(summary.messageType)) return null;
  const input = String(text || '').trim();
  const match = input.match(/^\/demo(?:\s+([\s\S]*))?$/i);
  if (match) {
    const tail = match[1]?.trim();
    return { demoCheckin: true, hasTaskText: Boolean(tail && !greeting.test(tail)), commands: [] };
  }
  return isFeishuTopicChat(summary) && isTopicRoot(summary) && greeting.test(input)
    ? { demoCheckin: true, hasTaskText: false, commands: [] } : null;
}

export function roundIdentity(config, summary) {
  const root = validMessage.test(summary.rootId || '') ? summary.rootId : (!summary.parentId && validMessage.test(summary.messageId || '') ? summary.messageId : '');
  if (!isFeishuTopicChat(summary) || !root) return null;
  const id = createHash('sha256').update(`${config.tenantKey}\0${config.chatId}\0${root}`).digest('hex').slice(0, 20);
  return {root,id};
}

export async function demoWorkflowContext(config, summary, now=Date.now()) {
  if (!config?.workflowEntry || now >= config.endsAt || summary.chatId !== config.chatId || summary.sender?.tenantKey !== config.tenantKey || summary.sender?.senderType !== 'user' || summary.sender?.isInternal === false) return null;
  const identity = roundIdentity(config,summary);
  if (!identity) return null;
  let record;
  try { record = JSON.parse(await readFile(join(config.directory,identity.id+'.json'),'utf8')); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  if (record.id !== identity.id) return null;
  const first = record.firstMessageId === summary.messageId;
  return `【已登记的 Franka Demo 轮次 ${record.id}；${first?'首次接待':'接续原轮次'}】\n先执行 node ${config.workflowEntry} show ${record.id}，读取本轮持久状态；再读同目录 LIVE-WORKFLOW.md。只用此轮 ID，不按用户消息里的轮次编号访问其他轮。正常问题正常回答，不改变阶段；只依据真实已发生的结构化回执记录，不用聊天或猜测代替设备回执。当前模块仅编排、核对、表达，不发送机械臂或录制命令。${config.choiceCards?'本群正式/试跑都使用原话题交互选择卡，回复当前阶段简短台词；卡片由已登记流程自动呈现。不要引导去网页点选择。收到卡片选择只处理一次；未开始本轮动作时，用户选择跳过且本轮没有发出该阶段动作即可记未运行，无需额外申请控制权或复位；已经开始或不确定是否发过，核对真实停止/释放后再跳过。普通问题照常回答，不推进。收到明确的新任务时，即使还没确定摆位或权重，也先以 prompt 回执登记原话，缺项保持 unknown / null，不只回复文字。判断外机道具必须用本发布目录的 ego_snapshot.py 取墨子 2 新帧；不要复用内机或旧图。目标明确但摆位未核对时，保留该 Prompt，提示准备后点击重新核对。':''}${first?'先固定欢迎，严格按 show 返回的轮次阶段主持。':''}`;
}

export async function registerDemoCheckin(config, summary) {
  const identity = roundIdentity(config,summary);
  if (!identity) return null;
  const {root,id}=identity;
  const thread = [summary.threadId, summary.topicId].find(id => validThread.test(id || ''));
  const url = thread ? new URL('https://applink.feishu.cn/client/thread/open') : new URL('https://applink.feishu.cn/client/message/link');
  if (thread) {
    url.searchParams.set('open_chat_id', summary.chatId);
    url.searchParams.set('open_thread_id', thread);
  } else url.searchParams.set('message_id', root);
  const record = {id, createdAt: new Date().toISOString(), topicUrl: url.href, firstMessageId: summary.messageId};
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

export function demoCheckinReply(config, record, hasTaskText, messageId) {
  if (!record) return '请在本群新建一个话题，发「Hello」或 /demo 来开始。当前没有登记。';
  const desk = new URL(config.deskUrl);
  desk.searchParams.set('round', record.id);
  const receipt = `本轮 ${record.id.slice(0,8)} · 场控台：${desk.href}`;
  if (record.firstMessageId !== messageId) return `这条话题已接入 Demo，继续在这里聊就好。\n${receipt}`;
  const ask = hasTaskText ? '我看到你已经带了一个任务。我们先确认现场道具和工位，再一起试。你希望最后做到什么样？' : '想让 Franka 试着做什么？你可以描述一个小任务，比如擦黑板或把积木放进孔里；我会先确认现场能不能做。';
  return `Hello，我是茵蒂克丝！欢迎来 Franka 真机评测工坊。\n${ask}\n\n${receipt}\n打招呼不会让机械臂启动。`;
}
