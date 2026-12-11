import { createHash, randomUUID } from 'node:crypto';
import { readdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_DIR } from '../lib/config.mjs';
import { resolveToolCommandPathAsync } from '../lib/tools.mjs';
import { serialQueue } from '../lib/durable-records.mjs';
import { antigravityRevisionPattern, antigravityServerAuth, antigravityUsageFailure, createServerAntigravityAuth,
  runAntigravityUsage, serverAntigravityEnabled } from './antigravity-server-auth.mjs';

// Keep the old home and revision format so existing Feishu conversations resume.
export const PUBLIC_ANTIGRAVITY_SLOT = 'person_agy_public_sg';
const slotId = id => id === PUBLIC_ANTIGRAVITY_SLOT || (typeof id === 'string' && id.startsWith(PUBLIC_ANTIGRAVITY_SLOT + '_')
  && antigravityRevisionPattern.test(id.slice(PUBLIC_ANTIGRAVITY_SLOT.length + 1)));
const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const REFRESH_MS = 60_000;
const MANUAL_REFRESH_MS = 10_000;

export function parseAntigravityPublicUsage(stdout) {
  const result = JSON.parse(stdout);
  const groups = result?.command?.data?.groups;
  if (result?.status !== 'SUCCESS' || result?.command?.name !== 'usage' || !Array.isArray(groups)) return null;
  return groups.slice(0, 20).flatMap(group => {
    if (typeof group?.name !== 'string' || !Array.isArray(group.buckets)) return [];
    return group.buckets.slice(0, 16).flatMap(bucket => {
      if (typeof bucket?.name !== 'string' || !Number.isFinite(bucket.remaining_fraction)
          || bucket.remaining_fraction < 0 || bucket.remaining_fraction > 1) return [];
      const reset = typeof bucket.reset_time === 'string' ? Date.parse(bucket.reset_time) : NaN;
      return [{ group: group.name.slice(0, 100), name: bucket.name.slice(0, 100), remaining: bucket.remaining_fraction,
        resetAt: Number.isFinite(reset) ? reset : null }];
    });
  });
}

export function createPublicAntigravityAccounts({ root = join(CONFIG_DIR, 'server-antigravity-public'),
  resolveCommand = () => resolveToolCommandPathAsync('agy'), runUsage = runAntigravityUsage, refreshMs = REFRESH_MS, ...authOptions } = {}) {
  const active = join(root, 'active');
  const auth = createServerAntigravityAuth({ ...authOptions, root, resolveCommand, bindingLabel: 'SG 公用',
    bindingPath: (id, directory) => id === PUBLIC_ANTIGRAVITY_SLOT ? join(directory, 'binding.json') : join(active, `${id}.json`),
    allowed: id => process.platform === 'linux' && slotId(id) });
  const serialize = serialQueue();
  const usage = new Map();
  let workers = 0;
  let pending, lastError = '';

  async function readSlot(id) {
    const binding = await auth.getBinding(id);
    return binding ? { id, revision: binding.revision, label: binding.label || '原有公用号' } : null;
  }
  async function accounts() {
    const names = await readdir(active).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    const ids = names.filter(name => name.endsWith('.json')).map(name => name.slice(0, -5))
      .filter(id => id !== PUBLIC_ANTIGRAVITY_SLOT && slotId(id)).sort();
    return (await Promise.all([PUBLIC_ANTIGRAVITY_SLOT, ...ids].map(readSlot))).filter(Boolean);
  }
  async function probe(account, row) {
    let state = 'unknown', quotas = [];
    try {
      const home = await auth.requireHome(account.id, account.revision);
      const command = await resolveCommand();
      if (command) {
        quotas = parseAntigravityPublicUsage((await runUsage(command, home)).stdout);
        if (quotas !== null) state = 'available';
      }
    } catch (error) {
      const { reason, httpStatus, providerCode } = antigravityUsageFailure(error);
      if (error.code === 'AGY_CREDENTIAL_MISSING' || httpStatus === 401 || /^(?:invalid_grant|UNAUTHENTICATED)$/i.test(providerCode || '')) state = 'reauthorize';
      else if (reason === 'account-not-eligible') state = 'ineligible';
    }
    row.data = { state, checkedAt: Date.now(), quotas: quotas || [] };
    row.fetching = false;
    workers--;
    pump();
  }
  function pump() {
    // Do not start a burst of Google processes for a large pool or many viewers.
    for (const row of usage.values()) {
      if (workers >= 2) break;
      if (!row.queued) continue;
      row.queued = false;
      row.fetching = true;
      workers++;
      void probe(row.account, row);
    }
  }
  function syncUsage(list, refresh) {
    const ids = new Set(list.map(account => account.id));
    for (const id of usage.keys()) if (!ids.has(id)) usage.delete(id);
    for (const account of list) {
      let row = usage.get(account.id);
      if (row?.account.revision !== account.revision) {
        row = { account, data: { state: 'unknown', checkedAt: null, quotas: [] } };
        usage.set(account.id, row);
      }
      const interval = refresh ? Math.min(refreshMs, MANUAL_REFRESH_MS) : refreshMs;
      if (!row.fetching && (row.data.checkedAt === null || Date.now() - row.data.checkedAt >= interval)) row.queued = true;
    }
    pump();
    return list.map(account => {
      const { data, fetching, queued } = usage.get(account.id);
      return { ...account, usage: { ...data, refreshing: Boolean(fetching || queued) } };
    });
  }
  async function loginStatus(actor) {
    const job = pending;
    if (!job) return {};
    const { id } = job;
    const { login, occupied } = await auth.status(id, actor);
    if (login) return { login };
    if (occupied) return { occupied };
    // Concurrent state readers must not clear the next authorization job.
    if (pending === job) {
      pending = null;
      lastError = auth.takeFailure(id);
      if (id !== PUBLIC_ANTIGRAVITY_SLOT) {
        // Failed additions may leave an empty staging directory, never a listed account.
        await rmdir(join(root, id)).catch(error => { if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error; });
      }
    }
    return {};
  }
  async function status(actor, access, { refresh = false } = {}) {
    const login = access.canManage ? await loginStatus(actor) : {};
    const list = syncUsage(await accounts(), refresh);
    return { bound: list.length > 0, accounts: list, ...login, ...(access.canManage && lastError ? { error: lastError } : {}) };
  }
  async function requireSlot(id, revision) {
    if (!slotId(id) || typeof revision !== 'string') throw fail('请选择列表中的公用号。', 400);
    const row = await readSlot(id);
    if (!row || row.revision !== revision) throw fail('此公用号已更新，请刷新列表后重试。');
    return row;
  }
  return {
    accounts, readSlot, status,
    requireHome: auth.requireHome,
    mutate(action, body, actor, access) {
      return serialize(async () => {
        const state = await loginStatus(actor);
        if (state.occupied && action !== 'disconnect') throw fail('另一位有绑定权限的人员正在授权，请等本次授权结束。');
        if (action === 'start') {
          if (state.login) throw fail('请先完成或取消当前授权。');
          let id, label;
          if (Object.hasOwn(body, 'accountId')) id = (await requireSlot(body.accountId, body.revision)).id;
          else {
            label = typeof body.label === 'string' ? body.label.trim() : '';
            if (!/^[\p{L}\p{N}][\p{L}\p{N} _().-]{0,39}$/u.test(label)) throw fail('请输入 1–40 字的团队备注，不要填写 Google 邮箱。', 400);
            if ((await accounts()).some(row => row.label.toLowerCase() === label.toLowerCase())) throw fail('这个备注已存在；如需续签，请从对应账号操作。');
            id = `${PUBLIC_ANTIGRAVITY_SLOT}_${randomUUID()}`;
          }
          await auth.start(id, actor, label);
          pending = { id };
          lastError = '';
        } else if (action === 'submit' || action === 'cancel') {
          if (!state.login || !pending) throw fail('没有待完成的授权，请重新开始。');
          if (action === 'submit') await auth.submit(pending.id, body.code, actor);
          else await auth.cancel(pending.id, actor);
        } else if (action === 'disconnect') {
          const { id } = await requireSlot(body.accountId, body.revision);
          if (id === pending?.id) throw fail('这个账号正在授权，请等授权结束后再移出。');
          await auth.disconnect(id, actor);
          usage.delete(id);
        }
        return status(actor, access);
      });
    },
  };
}

export const publicAntigravityAccounts = createPublicAntigravityAccounts();
const prefix = 'public:';
function publicReference(revision) {
  if (typeof revision !== 'string' || !revision.startsWith(prefix)) return null;
  const parts = revision.slice(prefix.length).split(':');
  const [id, rev] = parts.length === 1 ? [PUBLIC_ANTIGRAVITY_SLOT, parts[0]] : parts;
  return parts.length <= 2 && slotId(id) && antigravityRevisionPattern.test(rev || '') ? { id, rev } : null;
}
function referenceFor({ id, revision }) {
  return prefix + (id === PUBLIC_ANTIGRAVITY_SLOT ? '' : id + ':') + revision;
}

export function createServerAntigravityRouting({ personal = antigravityServerAuth, shared = publicAntigravityAccounts } = {}) {
  return {
    async revisionFor(personId, options, { sessionId, previousRevision } = {}) {
      const humanFeishu = options.feishuConnectorAuthenticated === true && options.sourceContext?.connector === 'feishu'
        && options.sourceContext.sender?.senderType === 'user';
      if (!serverAntigravityEnabled(personId) || options.internalOperation || options.scheduleId || options.triggerId
          || (options.recordUserMessage === false && !humanFeishu)
          || options.automationAttribution || options.workReference || options.confirmedHandoff) return '';
      const own = await personal.getRevision(personId);
      if (own) return own;
      if (!humanFeishu) return '';
      const previous = publicReference(previousRevision);
      if (previous) {
        const existing = await shared.readSlot(previous.id);
        if (existing) return referenceFor(existing);
      }
      const pool = await shared.accounts();
      // Assign new conversations deterministically; never rotate a failed request to use another quota.
      let winner, best = '';
      for (const account of pool) {
        const score = createHash('sha256').update(`${sessionId || personId}:${account.id}`).digest('hex');
        if (score > best) { winner = account; best = score; }
      }
      return winner ? referenceFor(winner) : '';
    },
    requireHome(personId, revision) {
      if (!serverAntigravityEnabled(personId)) throw fail('需要已验证的 Antigravity 请求人。');
      const ref = publicReference(revision);
      if (ref) return shared.requireHome(ref.id, ref.rev);
      return personal.requireHome(personId, revision);
    },
  };
}
export const serverAntigravityRouting = createServerAntigravityRouting();
