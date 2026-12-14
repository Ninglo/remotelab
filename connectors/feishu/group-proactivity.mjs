import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { automaticReplyBlock } from './conversation-settings.mjs';
import { createRecordStore } from '../../lib/durable-records.mjs';
import { withTimeout } from '../../lib/connector-driver-transports.mjs';

export const PROACTIVE_REPLY_LIMIT = 5;
const MAX_AGE_MS = 10 * 60 * 1000;
const day = now => new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
const key = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
const epoch = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : '';
const ms = value => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? (number < 10_000_000_000 ? number * 1000 : number) : 0;
};

export function normalizeProactivity(value) {
  if (value === undefined || value === false) return value;
  if (!epoch(value)) throw new Error('proactivity must be false or a new pilot epoch string');
  return value;
}

// The connector owns the live switch. Read it at ingress and before publishing,
// including on retries. A fresh epoch must be used every time it is enabled.
export async function refreshGroupProactivity(runtime, chatId) {
  const group = runtime.config.groups?.[chatId];
  if (!group || !Object.hasOwn(group, 'proactivity') || !runtime.proactivityConfigPath) return group?.proactivity;
  const config = JSON.parse(await readFile(runtime.proactivityConfigPath, 'utf8'));
  group.proactivity = normalizeProactivity(config.groups?.[chatId]?.proactivity);
  return group.proactivity;
}

export function isProactiveInput(summary) {
  return Boolean(summary?.proactivityEpoch && !summary.proactivityDirect);
}

export function createGroupProactivity(runtime, { now = Date.now } = {}) {
  const records = createRecordStore(join(runtime.config.storageDir, 'group-proactivity'));
  const latestHuman = new Map();
  const recalled = new Map();

  function observe(summary) {
    if (summary.sender?.senderType !== 'user' || !runtime.config.groups?.[summary.chatId]?.proactivity) return;
    const discussion = summary.threadId || summary.topicId || 'main';
    const groupKey = key(summary.chatId, discussion);
    const time = ms(summary.createTime);
    const prior = latestHuman.get(groupKey);
    if (time && (!prior || time >= prior.time)) {
      latestHuman.delete(groupKey);
      latestHuman.set(groupKey, { id: summary.messageId, time });
      if (latestHuman.size > 256) latestHuman.delete(latestHuman.keys().next().value);
    }
  }

  function recall(messageId) {
    if (!messageId) return;
    recalled.set(messageId, now());
    if (recalled.size > 256) recalled.delete(recalled.keys().next().value);
  }

  async function feedback(chatId, sourceId, signal, at = now()) {
    const receivedDay = day(at);
    if (signal === 'mute_today') {
      await records.mutate(key(chatId, receivedDay), current => ({ ...current, muted: true, day: receivedDay }));
    }
    await records.mutate(key(chatId, sourceId, signal), current => current || {
      chatId, sourceId, signal, at: new Date(at).toISOString(),
    });
  }

  function checkMute(target, created) {
    const topic = target.proactivityThreadId || '';
    return automaticReplyBlock(runtime, {
      chatId: target.chatId, tenantKey: target.tenantKey, threadId: topic,
    }, created);
  }

  async function check(target) {
    if (await refreshGroupProactivity(runtime, target.chatId) !== target.proactivityEpoch) return 'pilot_epoch_changed';
    const created = ms(target.proactivityTime);
    if (!created || now() - created > MAX_AGE_MS) return 'candidate_expired';
    const mute = await checkMute(target, created);
    if (mute) return mute;
    const originalId = target.proactivityMessageId || target.messageId;
    if (recalled.has(originalId)) return 'source_recalled';
    const discussion = target.proactivityThreadId || 'main';
    const newerLocal = () => {
      const latest = latestHuman.get(key(target.chatId, discussion));
      return latest && latest.id !== originalId && latest.time >= created;
    };
    if (newerLocal()) return 'new_human_message';

    const state = await records.get(key(target.chatId, day(now())));
    if (state?.muted) return 'muted_today';
    if (Object.keys(state?.claims || {}).length >= PROACTIVE_REPLY_LIMIT && !state.claims[originalId]) return 'daily_limit';
    const api = runtime.appClient.im.v1.message;
    const readLatest = async (type, id) => {
      const response = await api.list({ params: { container_id_type: type, container_id: id,
        page_size: 50, sort_type: 'ByCreateTimeDesc',
        ...(type === 'chat' ? { start_time: String(Math.floor(created / 1000)) } : {}) } });
      if (response?.code || !Array.isArray(response?.data?.items)) throw new Error('Cannot verify recent Feishu replies');
      const { items, has_more: more } = response.data;
      return items.some(item => item.message_id !== originalId && !item.deleted
        && item.sender?.sender_type === 'user' && ms(item.create_time) >= created)
        || (more && (!items.length || ms(items.at(-1).create_time) >= created));
    };
    try {
      return await withTimeout(async () => {
        const [result, newer] = await Promise.all([
          api.get({ path: { message_id: originalId } }),
          readLatest(discussion === 'main' ? 'chat' : 'thread', discussion === 'main' ? target.chatId : discussion),
        ]);
        const original = result?.data?.items?.find(item => item.message_id === originalId);
        if (result?.code || !original || original.chat_id !== target.chatId || original.deleted || recalled.has(originalId)) return 'source_unavailable';
        if (original.updated && ms(original.update_time) > created) return 'source_edited';
        if (newer || newerLocal()) return 'new_human_message';
        if (discussion === 'main' && original.thread_id && await readLatest('thread', original.thread_id)) return 'new_human_message';
        return null;
      }, 2500, 'Feishu proactive send verification');
    } catch (error) {
      console.warn(`[feishu-proactivity] pre-send verification failed: ${error.message}`);
      return 'verification_unavailable';
    }
  }

  async function claim(target, deliveryId) {
    // Refresh after the provider read. Store the reservation before the HTTP
    // write so an uncertain send still uses a slot across connector restarts.
    if (await refreshGroupProactivity(runtime, target.chatId) !== target.proactivityEpoch) return 'pilot_epoch_changed';
    const at = now();
    const created = ms(target.proactivityTime);
    if (!created || at - created > MAX_AGE_MS) return 'candidate_expired';
    const mute = await checkMute(target, created);
    if (mute) return mute;
    const date = day(at);
    const source = target.proactivityMessageId || target.messageId;
    if (recalled.has(source)) return 'source_recalled';
    const latest = latestHuman.get(key(target.chatId, target.proactivityThreadId || 'main'));
    if (latest && latest.id !== source && latest.time >= created) return 'new_human_message';
    let blocked;
    await records.mutate(key(target.chatId, date), current => {
      const claims = current?.claims || {};
      if (current?.muted) blocked = 'muted_today';
      else if (claims[source] && claims[source] !== deliveryId) blocked = 'duplicate_candidate';
      else if (!claims[source] && Object.keys(claims).length >= PROACTIVE_REPLY_LIMIT) blocked = 'daily_limit';
      if (blocked || claims[source]) return current;
      return { ...current, day: date, claims: { ...claims, [source]: deliveryId } };
    });
    return blocked;
  }
  return { observe, recall, feedback, check, claim };
}
