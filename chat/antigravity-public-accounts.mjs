import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile, rm, rmdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { join, resolve } from 'node:path';
import { CONFIG_DIR } from '../lib/config.mjs';
import { resolveToolCommandPathAsync } from '../lib/tools.mjs';
import { readRecord, serialQueue, writeDurableJson } from '../lib/durable-records.mjs';
import { withFileLock } from '../lib/file-lock.mjs';
import { acquireCodexRunSlot as acquireRunSlot, readCodexRunSlots as readRunSlots } from '../lib/codex-run-slots.mjs';
import { antigravityCredentialFile, antigravityRevisionPattern, antigravityServerAuth, antigravityUsageFailure, createServerAntigravityAuth,
  runAntigravityUsage, serverAntigravityEnabled } from './antigravity-server-auth.mjs';

// Keep the old home and revision format so existing Feishu conversations resume.
export const PUBLIC_ANTIGRAVITY_SLOT = 'person_agy_public_sg';
export const PUBLIC_ANTIGRAVITY_HOST_SLOT = 'person_agy_public_sg_host';
const slotId = id => id === PUBLIC_ANTIGRAVITY_SLOT || id === PUBLIC_ANTIGRAVITY_HOST_SLOT
  || (typeof id === 'string' && id.startsWith(PUBLIC_ANTIGRAVITY_SLOT + '_')
    && antigravityRevisionPattern.test(id.slice(PUBLIC_ANTIGRAVITY_SLOT.length + 1)));
const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const hostUnavailable = message => Object.assign(fail(message), { code: 'AGY_HOST_UNAVAILABLE' });
const REFRESH_MS = 60_000;
const MANUAL_REFRESH_MS = 10_000;
const settingsDefaults = { enabled: true, priority: 10, maxConcurrent: null };
const validLabel = value => typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} _().-]{0,39}$/u.test(value);
const validPriority = value => Number.isSafeInteger(value) && value >= 0;
const validCap = value => value === null || (Number.isSafeInteger(value) && value >= 1);
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function deterministicRevision(seed) {
  const hex = createHash('sha256').update(seed).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function readTokenMetadata(home, host = true) {
  const path = await antigravityCredentialFile(home, host);
  if (!path) return null;
  const raw = await readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  if (!raw.trim()) return null;
  let email = '';
  try {
    const candidate = JSON.parse(raw)?.id_token_email;
    if (typeof candidate === 'string' && candidate.length <= 254 && emailPattern.test(candidate)) email = candidate;
  } catch { /* Opaque or non-JSON OAuth token files remain valid credentials. */ }
  const revision = deterministicRevision(email ? 'host-email:' + email.toLowerCase() : 'host-token:' + raw);
  return { revision, email };
}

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
  hostHome, resolveCommand = () => resolveToolCommandPathAsync('agy'),
  runUsage = runAntigravityUsage, refreshMs = REFRESH_MS, ...authOptions } = {}) {
  const currentHostHome = () => hostHome === undefined ? resolve(homedir()) : (hostHome ? resolve(hostHome) : '');
  const active = join(root, 'active');
  const auth = createServerAntigravityAuth({ ...authOptions, root, resolveCommand, bindingLabel: 'SG 公用',
    bindingPath: (id, directory) => id === PUBLIC_ANTIGRAVITY_SLOT ? join(directory, 'binding.json') : join(active, `${id}.json`),
    allowed: id => process.platform === 'linux' && slotId(id) });
  const serialize = serialQueue();
  const routeFile = id => join(root, 'routing', `${id}.json`);
  const activeExecutions = async id => (await readRunSlots(root, id)).length;
  async function readSettings(id) {
    const settings = await readRecord(routeFile(id));
    if (settings === null) return settingsDefaults;
    if (typeof settings?.enabled !== 'boolean' || !validPriority(settings.priority) || !validCap(settings.maxConcurrent)
      || (settings.label !== undefined && !validLabel(settings.label))
      || (settings.disconnectedRevision !== undefined && !antigravityRevisionPattern.test(settings.disconnectedRevision))) {
      throw new Error('Invalid Antigravity routing settings');
    }
    return settings;
  }
  const usage = new Map();
  let workers = 0;
  let pending, lastError = '';

  async function readSlot(id) {
    const binding = await auth.getBinding(id);
    if (binding) {
      const { label, disconnectedRevision: _ignored, ...routing } = await readSettings(id);
      const fallback = id === PUBLIC_ANTIGRAVITY_HOST_SLOT ? 'SG 主机公用号' : '原有公用号';
      return { id, revision: binding.revision, label: label || binding.label || fallback, ...routing };
    }
    const resolvedHostHome = currentHostHome();
    if (id === PUBLIC_ANTIGRAVITY_HOST_SLOT && resolvedHostHome) {
      const host = await readTokenMetadata(resolvedHostHome);
      if (!host) return null;
      const { label, disconnectedRevision, ...routing } = await readSettings(id);
      if (disconnectedRevision === host.revision) return null;
      return { id, revision: host.revision, hostLogin: true, label: label || 'SG 主机公用号', ...routing };
    }
    return null;
  }
  async function requireSlotHome(id, expected) {
    if (!slotId(id) || !antigravityRevisionPattern.test(expected || '')) {
      throw fail('这条请求使用的SG 公用 Antigravity 绑定已变化，请重新发送。');
    }
    if (await auth.getBinding(id)) return auth.requireHome(id, expected);
    const resolvedHostHome = currentHostHome();
    if (id === PUBLIC_ANTIGRAVITY_HOST_SLOT && resolvedHostHome) {
      const { disconnectedRevision } = await readSettings(id);
      if (disconnectedRevision === expected) {
        throw fail('这条请求使用的SG 公用 Antigravity 绑定已变化，请重新发送。');
      }
      const host = await readTokenMetadata(resolvedHostHome);
      if (!host) {
        throw Object.assign(fail('SG 公用 Antigravity 授权已失效，请在设置页重新绑定。'), { code: 'AGY_CREDENTIAL_MISSING' });
      }
      if (host.revision !== expected) {
        throw fail('这条请求使用的SG 公用 Antigravity 绑定已变化，请重新发送。');
      }
      return resolvedHostHome;
    }
    return auth.requireHome(id, expected);
  }
  async function accounts() {
    const names = await readdir(active).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    const ids = names.filter(name => name.endsWith('.json')).map(name => name.slice(0, -5))
      .filter(id => id !== PUBLIC_ANTIGRAVITY_SLOT && id !== PUBLIC_ANTIGRAVITY_HOST_SLOT && slotId(id)).sort();
    return (await Promise.all([PUBLIC_ANTIGRAVITY_SLOT, PUBLIC_ANTIGRAVITY_HOST_SLOT, ...ids].map(readSlot))).filter(Boolean);
  }
  async function probe(account, row) {
    let state = 'unknown', quotas = [];
    try {
      const home = await requireSlotHome(account.id, account.revision);
      const command = await resolveCommand();
      if (command) {
        quotas = parseAntigravityPublicUsage((await runUsage(command, home, currentHostHome())).stdout);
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
  async function slotEmail(account) {
    const home = await requireSlotHome(account.id, account.revision).catch(() => '');
    return home ? (await readTokenMetadata(home, home === currentHostHome()))?.email || '' : '';
  }
  async function status(actor, access, { refresh = false } = {}) {
    const login = access.canManage ? await loginStatus(actor) : {};
    const list = syncUsage(await accounts(), refresh);
    const withLoad = await Promise.all(list.map(async row => {
      const email = access.canDisconnect ? await slotEmail(row) : '';
      return { ...row, ...(email ? { email } : {}), activeExecutions: await activeExecutions(row.id) };
    }));
    return { bound: list.length > 0, accounts: withLoad, ...login, ...(access.canManage && lastError ? { error: lastError } : {}) };
  }
  async function requireSlot(id, revision) {
    if (!slotId(id) || typeof revision !== 'string') throw fail('请选择列表中的公用号。', 400);
    const row = await readSlot(id);
    if (!row || row.revision !== revision) throw fail('此公用号已更新，请刷新列表后重试。');
    return row;
  }
  return {
    accounts, readSlot, status, activeExecutions,
    requireHome: requireSlotHome,
    async acquire(id, revision, { runId, sessionId, isCancelled = () => false, onWait, waitMs = 60_000 }) {
      const deadline = Date.now() + waitMs;
      let reported = false;
      while (true) {
        if (await isCancelled()) throw fail('已取消等待公用账号。');
        const lease = await withFileLock(routeFile(id), async () => {
          const account = await requireSlot(id, revision);
          if (!account.enabled) throw fail('此 Antigravity 公用账号已暂停。请重新发送。');
          if (account.maxConcurrent !== null && await activeExecutions(id) >= account.maxConcurrent) return null;
          await requireSlotHome(id, revision);
          // Reserve even with no limit so the live count and later limit changes include this run.
          return acquireRunSlot(root, id, { runId, sessionId, isCancelled });
        });
        if (lease) return lease;
        if (!reported) { await onWait?.(); reported = true; }
        if (Date.now() >= deadline) throw fail('公用账号并发已满，请稍后重试。');
        await delay(500);
      }
    },
    mutate(action, body, actor, access) {
      return serialize(async () => {
        const state = await loginStatus(actor);
        if (state.occupied && ['start', 'submit', 'cancel'].includes(action)) throw fail('另一位有绑定权限的人员正在授权，请等本次授权结束。');
        if (action === 'start') {
          if (state.login) throw fail('请先完成或取消当前授权。');
          let id, label;
          if (Object.hasOwn(body, 'accountId')) {
            const account = await requireSlot(body.accountId, body.revision);
            if (account.hostLogin) throw fail('请在 SG 主机上使用 agy login 续签主机账号。');
            id = account.id;
          } else {
            label = typeof body.label === 'string' ? body.label.trim() : '';
            if (!validLabel(label)) throw fail('请输入 1–40 字的团队名称，不要填写 Google 邮箱。', 400);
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
        } else if (action === 'disconnect' || action === 'routing') {
          const { id } = await requireSlot(body.accountId, body.revision);
          await withFileLock(routeFile(id), async () => {
            await requireSlot(id, body.revision);
            if (action === 'disconnect') {
              if (id === pending?.id) throw fail('这个账号正在授权，请等授权结束后再移出。');
              if (await auth.getBinding(id)) await auth.disconnect(id, actor);
              const resolvedHostHome = currentHostHome();
              const host = id === PUBLIC_ANTIGRAVITY_HOST_SLOT && resolvedHostHome
                ? await readTokenMetadata(resolvedHostHome) : null;
              if (host) await writeDurableJson(routeFile(id), { ...settingsDefaults, disconnectedRevision: host.revision });
              else await rm(routeFile(id), { force: true });
              usage.delete(id);
              return;
            }
            const { disconnectedRevision: _ignored, ...saved } = await readSettings(id);
            const next = { ...saved };
            for (const key of ['enabled', 'priority', 'maxConcurrent', 'label']) {
              if (Object.hasOwn(body, key)) next[key] = body[key];
            }
            if (typeof next.enabled !== 'boolean' || !validPriority(next.priority) || !validCap(next.maxConcurrent)
              || (next.label !== undefined && !validLabel(next.label))) throw fail('账号名称、优先级或并发上限无效。', 400);
            if (next.label && (await accounts()).some(account => account.id !== id && account.label.toLowerCase() === next.label.toLowerCase())) {
              throw fail('这个账号名称已存在。');
            }
            await writeDurableJson(routeFile(id), next);
          });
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

// Only expose the account class. Revisions, email and profile paths stay server-side.
export function antigravityAccountLabel(revision) {
  const ref = publicReference(revision);
  if (ref) return ref.id === PUBLIC_ANTIGRAVITY_HOST_SLOT ? 'SG 主机账号' : 'SG 公用池账号';
  return antigravityRevisionPattern.test(revision || '') ? '个人绑定账号' : '';
}

export function createServerAntigravityRouting({ personal = antigravityServerAuth, shared = publicAntigravityAccounts } = {}) {
  return {
    async revisionFor(personId, options, { sessionId, previousRevision, feishuAntigravityHost } = {}) {
      const humanFeishu = options.feishuConnectorAuthenticated === true && options.sourceContext?.connector === 'feishu'
        && options.sourceContext.sender?.senderType === 'user';
      if (options.internalOperation || options.scheduleId || options.triggerId
          || (options.recordUserMessage === false && !humanFeishu)
          || options.automationAttribution || options.workReference || options.confirmedHandoff) return '';
      if (humanFeishu && feishuAntigravityHost === true) {
        // Keep the host's revision, pause and concurrency checks. Never fall
        // through to a personal binding or another account from the pool.
        if (!serverAntigravityEnabled(personId)) throw hostUnavailable('无法核验本次 SG Antigravity 请求的发起人。');
        const host = await shared.readSlot(PUBLIC_ANTIGRAVITY_HOST_SLOT);
        if (!host?.hostLogin) throw hostUnavailable('SG 主机登录不可用，请检查主机登录和飞书公用账号设置。');
        if (!host.enabled) throw hostUnavailable('SG 主机账号已暂停，请在飞书公用账号设置中启用。');
        return referenceFor(host);
      }
      if (!serverAntigravityEnabled(personId)) return '';
      const own = await personal.getRevision(personId);
      if (own) return own;
      if (!humanFeishu) return '';
      const previous = publicReference(previousRevision);
      if (previous) {
        const existing = await shared.readSlot(previous.id);
        // Keep existing provider conversations on the assigned account, even if it must wait for a slot.
        if (existing?.enabled) return referenceFor(existing);
      }
      const pool = await shared.accounts();
      if (!pool.length) return '';
      const enabled = pool.filter(account => account.enabled);
      if (!enabled.length) throw fail('所有 Antigravity 公用账号均已暂停，请启用一个或绑定个人账号。');
      const ranked = await Promise.all(enabled.map(async account => ({ account,
        full: account.maxConcurrent !== null && await shared.activeExecutions(account.id) >= account.maxConcurrent,
        score: createHash('sha256').update(`${sessionId || personId}:${account.id}`).digest('hex') })));
      ranked.sort((a, b) => Number(a.full) - Number(b.full) || a.account.priority - b.account.priority || b.score.localeCompare(a.score));
      return referenceFor(ranked[0].account);
    },
    acquirePublicSlot(revision, options) {
      const ref = publicReference(revision);
      return ref ? shared.acquire(ref.id, ref.rev, options) : null;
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
