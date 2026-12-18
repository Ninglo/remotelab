import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { findIdentity, findPerson, getAuthReadSnapshot, loadAuthDocument } from './auth-config.mjs';
import { readRecord, writeDurableJson } from './durable-records.mjs';
import { withFileLock } from './file-lock.mjs';
import { runFeishuActionCommand } from './feishu-action-command.mjs';

const digest = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
const run = promisify(execFile);
const invokeCli = (file, argv, options) => run(file, argv, { ...options, timeout: 5000 });
const readAuth = () => getAuthReadSnapshot() ?? loadAuthDocument({ persistMigration: false });

function privateMessage(auth, target, event) {
  const owner = findIdentity(auth, target.identityId);
  const name = findPerson(auth, event.personId)?.name?.trim();
  const { identity } = owner || {};
  if (!name || !identity || owner.person.id !== target.personId || identity.kind !== 'feishu'
      || !target.profile || identity.realm !== target.profile || !/^ou_[\w]+$/.test(identity.subjectId)) {
    throw new Error('quota notice identity mismatch');
  }
  const unit = event.kind === 'tokens' ? 'Token' : '条消息';
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: event.timeZone }).format(event.startMs);
  const text = [
    name + ' 的 Claude 日额度已用完，新请求已被拦截。',
    date + ' 已用 ' + event.used.toLocaleString('en-US') + '，上限 ' + event.limit.toLocaleString('en-US') + ' ' + unit + '。',
    '额度每天' + (event.timeZone === 'Asia/Shanghai' ? '北京时间' : event.timeZone + ' ') + '零点重置。是否加额由你决定。',
  ].join('\n');
  return ['message.send', '--profile', target.profile, '--user-id', identity.subjectId, '--text', text];
}

// The chat server and detached runners can reject concurrent requests. Keep one
// receipt per threshold in the most recent quota day for this person and target.
export async function notifyQuotaDenial(root, target, event, { auth = readAuth, invoke = invokeCli } = {}) {
  const { personId, tool, startMs, kind, limit } = event;
  const id = digest([tool, personId, target.personId, target.identityId]);
  const path = join(root, 'usage-quota', 'notices', id + '.json');
  const key = digest([id, startMs, kind, limit]);
  const claim = await withFileLock(path, async () => {
    const prior = await readRecord(path);
    if (prior && (!Number.isSafeInteger(prior.startMs) || !Array.isArray(prior.receipts))) {
      throw new Error('invalid quota notice receipt');
    }
    if (prior?.startMs > startMs) return;
    const state = prior?.startMs === startMs ? prior : { startMs, receipts: [] };
    if (state.receipts.some(r => r.key === key)) return;
    const args = privateMessage(await auth(), target, event);
    state.receipts.push({ key, kind, limit, status: 'sending', at: new Date().toISOString() });
    await writeDurableJson(path, state);
    return [...args, '--key', key];
  });
  if (!claim) return;

  // No network I/O under the lock. Retain ambiguous writes for reconciliation,
  // including process loss after the durable claim, without repeating the DM.
  const result = await sendQuotaMessage(claim, invoke);
  await withFileLock(path, async () => {
    const state = await readRecord(path);
    if (state?.startMs !== startMs) return;
    const receipt = state.receipts.find(r => r.key === key);
    Object.assign(receipt, result);
    await writeDurableJson(path, state);
  });
  if (result.status !== 'confirmed') throw new Error('quota notice delivery unconfirmed');
}

// If the write returned an ID but its readback failed, only repeat the read.
export async function sendQuotaMessage(args, invoke = invokeCli, existingId) {
  let output = '';
  const command = existingId
    ? ['message.get', '--profile', args[args.indexOf('--profile') + 1], '--message-id', existingId]
    : args;
  const code = await runFeishuActionCommand(command, {
    stdout: { write: chunk => { output += chunk; } }, stderr: { write() {} },
  }, invoke);
  const result = output ? JSON.parse(output) : {};
  const messageId = existingId || result.message_id;
  const confirmed = !code && result.ok && messageId && (existingId
    ? result.messages?.some(m => m.message_id === existingId && m.msg_type === 'text') : result.confirmed);
  return { status: confirmed ? 'confirmed' : 'unconfirmed', ...(messageId ? { messageId } : {}) };
}
