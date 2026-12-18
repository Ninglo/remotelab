import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { findIdentity, findPerson, loadAuthDocument } from './auth-config.mjs';
import { readRecord, writeDurableJson } from './durable-records.mjs';
import { withFileLock } from './file-lock.mjs';
import { canUseModelSource, createModelSourceStore, LEGACY_CLAUDE_SOURCE } from './model-source-scope.mjs';
import { sendQuotaMessage } from './usage-quota-notice.mjs';

const STEP = 1_000_000;
const MAX_AUTO = 3 * STEP;
const hash = (...args) => createHash('sha256').update(JSON.stringify(args)).digest('hex').slice(0, 32);
const loadAuth = () => loadAuthDocument({ persistMigration: false });
const amount = limit => (limit / 10000).toLocaleString('zh-CN') + ' 万';

export function automaticPolicy(config) {
  return config?.enabled === true && config.autoRaiseTokens === true && config.tool === LEGACY_CLAUDE_SOURCE
    && config.timeZone === 'Asia/Shanghai' && Boolean(config.personalDenialNotice?.identityId);
}

function recipient(auth, target) {
  const pair = findIdentity(auth, target.identityId);
  if (!target.profile || !target.personId || pair?.person?.id !== target.personId || pair.identity.kind !== 'feishu'
    || pair.identity.realm !== target.profile || !/^ou_[a-zA-Z0-9_]+$/.test(pair.identity.subjectId)) {
    throw new Error('quota recipient mismatch');
  }
  return pair.identity.subjectId;
}

function memberTarget(person, profile) {
  const matches = person?.identities?.filter(i => i.kind === 'feishu' && i.realm === profile);
  if (matches?.length !== 1) return null;
  return { personId: person.id, identityId: matches[0].id, profile };
}

// The caller holds the same file lock as manual edits. Commit all crossed
// steps and the delivery intents in ONE atomic rename, preserving other limits.
export async function recordTokenRaise(root, config, { personId, startMs, used }, io = {}) {
  const owner = config.personalDenialNotice;
  const override = config.overrides[personId];
  const before = override?.perPersonDailyTokens ?? config.perPersonDailyTokens;
  if (!automaticPolicy(config) || personId === owner.personId || before <= 0 || !Number.isSafeInteger(used) ||
      used < before || (before < MAX_AUTO && before !== STEP && before !== 2 * STEP)) return;
  const source = await createModelSourceStore(join(root, 'model-source-sharing')).read(config.tool);
  if (!canUseModelSource(source, personId)) return;
  const auth = await (io.auth || loadAuth)();
  recipient(auth, owner);
  const person = findPerson(auth, personId);
  if (!person?.name?.trim()) throw new Error('quota member unavailable');
  const member = memberTarget(person, owner.profile);
  let limit = before;
  while (limit < MAX_AUTO && used >= limit) limit += STEP;
  const events = (config.autoRaiseEvents || []).filter(e => e.startMs >= startMs);
  if (events.some(e => e.startMs > startMs)) return;
  const pending = [];
  function add(kind) {
    const id = hash(config.tool, personId, startMs, kind, limit);
    if (events.some(e => e.id === id)) return;
    pending.push({ id, tool: config.tool, startMs, personId, kind, used, before, limit, owner, member });
  }
  if (limit > before) add('grant');
  if (used >= limit) add('review');
  if (!pending.length) return;
  const next = { ...config, autoRaiseEvents: [...events, ...pending] };
  if (limit > before) {
    next.overrides = { ...config.overrides, [personId]: { ...override, perPersonDailyTokens: limit } };
  }
  await writeDurableJson(join(root, 'usage-quota.json'), next);
  return next;
}

function textFor(event, name, role, missing) {
  const { kind, startMs, used, before, limit } = event;
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(startMs);
  if (kind === 'review') return [
    name + ' 的 Claude 日额度已用完，需要你确认是否继续加额。',
    day + ' 已用 ' + used.toLocaleString('en-US') + ' Token，当前上限每天 ' + amount(limit) + '。',
    '超过每天 300 万须经你确认。若同意，请回复「给' + name + '的 Claude 日额度调到' + amount(limit + STEP)
      + '」。确认前保持原上限，北京时间零点重置用量。',
  ].join('\n');
  if (role === 'member') return '你的 Claude 日额度已从 ' + amount(before) + ' 提高到 ' + amount(limit)
    + ' Token。此后每天都是这个额度，北京时间零点重置用量。'
    + (used >= limit ? '今天的用量已达到新上限，继续加额需确认。' : '');
  return name + ' 的 Claude 日额度已从 ' + amount(before) + ' 提高到 ' + amount(limit) + ' Token，今后每天生效。'
    + (missing ? '本人私信暂未确认送达。' : '已私聊通知本人。');
}

// Serialize only this event. A network wait never holds the quota config lock.
// Separate recipient receipts allow one missing DM to be reconciled on restart.
export async function deliverTokenEvent(root, event, io = {}) {
  const path = join(root, 'usage-quota', 'changes', 'auto-' + event.id + '.json');
  const done = state => state?.ownerReceipt?.status === 'confirmed'
    && (event.kind === 'review' || state.memberReceipt?.status === 'confirmed');
  if (done(await readRecord(path))) return;
  await withFileLock(path, async () => {
    const state = await readRecord(path) || { ...event, at: new Date().toISOString() };
    if (done(state)) return;
    const auth = await (io.auth || loadAuth)();
    const person = findPerson(auth, event.personId);
    if (!person?.name?.trim()) throw new Error('missing quota member');
    const member = event.member ?? memberTarget(person, event.owner.profile);
    const roles = event.kind === 'review' ? ['owner'] : ['member', 'owner'];
    for (const role of roles) {
      const field = role + 'Receipt';
      const prior = state[field];
      if (prior?.status === 'confirmed') continue;
      const target = role === 'owner' ? event.owner : member;
      if (!target) {
        state[field] = { status: 'unbound' };
        await writeDurableJson(path, state);
        continue;
      }
      try {
        const user = recipient(auth, target);
        const text = textFor(event, person.name.trim(), role, state.memberReceipt?.status !== 'confirmed');
        const key = hash(event.id, role, target.identityId);
        const receipt = prior?.key === key ? prior : { key, attempts: 0 };
        // Never repeat a possibly delivered message after the deduplication window.
        if (receipt.attempts >= 3 || (!receipt.messageId && receipt.at && Date.now() - receipt.at > 120000)) continue;
        receipt.at ??= Date.now();
        receipt.attempts++;
        state[field] = { ...receipt, status: 'sending' };
        await writeDurableJson(path, state);
        const result = await sendQuotaMessage(['message.send', '--profile', target.profile, '--user-id', user,
          '--text', text, '--key', key], io.invoke, receipt.messageId);
        state[field] = { ...receipt, ...result };
      } catch {
        state[field] = { ...state[field], status: 'unconfirmed' };
      }
      await writeDurableJson(path, state);
    }
    if (!done(state)) throw new Error('pending quota notification: ' + event.id);
  });
}
