import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { CONFIG_DIR } from './config.mjs';
import { writeDurableJson } from './durable-records.mjs';
import { withFileLock } from './file-lock.mjs';

const DEFAULT_TIME_ZONE = 'Asia/Shanghai';
const DAY_MS = 24 * 60 * 60 * 1000;
const configCache = new Map();
const validPerson = value => typeof value === 'string'
  && /^person_[a-zA-Z0-9_-]{1,100}$/.test(value) && value !== 'person_system';
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validLimit = value => Number.isSafeInteger(value) && value >= 0;

function validateConfig(config) {
  if (!isObject(config) || config.version !== 1 || typeof config.enabled !== 'boolean'
      || typeof config.tool !== 'string' || !config.tool.trim()
      || !validLimit(config.perPersonDailyTokens) || !validLimit(config.perPersonDailyMessages)
      || !validLimit(config.totalDailyTokens)) throw new Error('Invalid usage quota config');
  const timeZone = config.timeZone === undefined ? DEFAULT_TIME_ZONE : config.timeZone;
  if (typeof timeZone !== 'string' || !timeZone) throw new Error('Invalid usage quota time zone');
  // Intl rejects unknown time zones rather than silently falling back to local time.
  new Intl.DateTimeFormat('en-CA', { timeZone });
  const overrides = config.overrides === undefined ? {} : config.overrides;
  if (!isObject(overrides)) throw new Error('Invalid usage quota overrides');
  for (const [personId, override] of Object.entries(overrides)) {
    if (!validPerson(personId) || !isObject(override)
        || ['perPersonDailyTokens', 'perPersonDailyMessages'].some(key =>
          Object.hasOwn(override, key) && !validLimit(override[key]))) {
      throw new Error('Invalid usage quota override');
    }
  }
  return { ...config, timeZone, overrides };
}

export async function loadQuotaConfig(root = CONFIG_DIR) {
  const path = join(root, 'usage-quota.json');
  let version;
  let raw;
  try {
    version = await stat(path);
    const cached = configCache.get(path);
    if (cached?.mtimeMs === version.mtimeMs && cached.ino === version.ino) return cached.config;
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    configCache.delete(path);
    return null;
  }
  let config = null;
  try {
    config = validateConfig(JSON.parse(raw));
  } catch {
    console.error('usage-quota: 配置无效，已放行');
  }
  configCache.set(path, { mtimeMs: version.mtimeMs, ino: version.ino, config });
  return config;
}

const runPeoplePath = root => join(root, 'usage-quota', 'run-people.json');

// Match chat/usage-ledger.mjs: bucket keys and ledger filenames use the process's local date.
function formatDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

async function readRunPeopleDays(path, { failOpen = false } = {}) {
  let raw;
  try { raw = await readFile(path, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  let people;
  try { people = JSON.parse(raw); }
  catch (error) {
    if (!failOpen) throw error;
    console.error('usage-quota: 运行归因映射无法解析，本轮按未归属处理');
    return {};
  }
  if (isObject(people)) {
    if (people.version === 2 && isObject(people.days) && Object.values(people.days).every(isObject)) {
      return people.days;
    }
    // Legacy run IDs have no date or tool information and cannot be assigned to a bucket.
    if (Object.values(people).every(value => typeof value === 'string')) return {};
  }
  if (failOpen) {
    console.error('usage-quota: 运行归因映射结构无效，本轮按未归属处理');
    return {};
  }
  throw new Error('usage-quota: 无效的运行归因映射');
}

export async function recordRunPerson(runId, personId, { tool, root = CONFIG_DIR } = {}) {
  if (typeof runId !== 'string' || !runId || typeof personId !== 'string' || !personId) return;
  const config = await loadQuotaConfig(root);
  if (config && tool !== config.tool) return;
  const path = runPeoplePath(root);
  // Each detached runner is a separate process. Serialize the entire read/modify/write
  // across processes; atomic rename alone would lose concurrent updates.
  await withFileLock(path, async () => {
    const days = await readRunPeopleDays(path);
    const oldest = new Date();
    const today = formatDateKey(oldest);
    oldest.setDate(oldest.getDate() - 2);
    const oldestDay = formatDateKey(oldest);
    let pruned = false;
    for (const day of Object.keys(days)) {
      if (day < oldestDay) {
        delete days[day];
        pruned = true;
      }
    }
    const people = days[today] ?? {};
    if (!pruned && Object.hasOwn(people, runId) && people[runId] === personId) return;
    days[today] = { ...people, [runId]: personId };
    await writeDurableJson(path, { version: 2, days });
  });
}

function startOfQuotaDay(endMs, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', timeZoneName: 'longOffset',
  });
  const fields = timestamp => Object.fromEntries(formatter.formatToParts(timestamp)
    .map(({ type, value }) => [type, value]));
  const date = ({ year, month, day }) => `${year.padStart(4, '0')}-${month}-${day}`;
  const offset = timestamp => {
    const match = /^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(fields(timestamp).timeZoneName);
    if (!match) return 0; // Intl formats the zero offset as GMT.
    const [, sign, hours, minutes, seconds = '0'] = match;
    return (sign === '-' ? -1 : 1) * (+hours * 3600 + +minutes * 60 + +seconds) * 1000;
  };
  const day = date(fields(endMs));
  const nominalMidnight = Date.parse(day + 'T00:00:00Z');
  // The two offsets bracket any clock change around local midnight. Try the
  // earlier candidate first so a repeated midnight starts at its first occurrence.
  const fromPreviousOffset = nominalMidnight - offset(nominalMidnight - DAY_MS);
  const fromNextOffset = nominalMidnight - offset(nominalMidnight + DAY_MS);
  let before = Math.min(fromPreviousOffset, fromNextOffset);
  let start = Math.max(fromPreviousOffset, fromNextOffset);
  if (before === start || date(fields(before)) === day) return before;

  // If midnight was skipped, find the first instant of the date inside the gap.
  while (start - before > 1) {
    const middle = before + Math.floor((start - before) / 2);
    if (date(fields(middle)) === day) start = middle;
    else before = middle;
  }
  return start;
}

function parseUsageTimestamp(value) {
  const timestamp = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) ? timestamp : null;
}

async function addLedgerUsage(root, day, startMs, endMs, tool, personId, people, totals) {
  const stream = createReadStream(join(root, 'usage-ledger', `${day}.jsonl`), { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (row?.type !== 'run_usage' || row.tool !== tool) continue;
      const timestamp = parseUsageTimestamp(row.ts) ?? parseUsageTimestamp(row.recordedAt);
      // Without either timestamp, the row could be anywhere in the file's local day.
      // Count it if that day intersects [startMs, endMs); the caller only opens those files.
      if (timestamp !== null && (timestamp < startMs || timestamp >= endMs)) continue;
      const tokens = validLimit(row.totalTokens) ? row.totalTokens : 0;
      // The site budget measures all consumption for this tool, even when
      // a record is not attributable to a person or is background work.
      totals.siteTokens += tokens;
      if (row.operationGroup === 'background' || !Object.hasOwn(people, row.runId)
          || people[row.runId] !== personId) continue;
      totals.tokens += tokens;
      totals.messages++;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  } finally {
    lines.close();
    stream.destroy();
  }
}

async function readDailyUsage(root, startMs, endMs, tool, personId, { failOpen = true } = {}) {
  const totals = { tokens: 0, messages: 0, siteTokens: 0 };
  const buckets = await readRunPeopleDays(runPeoplePath(root), { failOpen });
  if (startMs === endMs) return totals;
  // The last included millisecond also excludes a file starting exactly at endMs.
  const days = new Set([formatDateKey(new Date(startMs)), formatDateKey(new Date(endMs - 1))]);
  const people = Object.assign(Object.create(null), ...Array.from(days, day => buckets[day]));
  for (const day of days) {
    await addLedgerUsage(root, day, startMs, endMs, tool, personId, people, totals);
  }
  return totals;
}

const formatTokens = tokens => tokens >= 10000
  ? `${(tokens / 10000).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} 万`
  : String(tokens);

function quotaExceeded(detail, timeZone) {
  const boundary = timeZone === DEFAULT_TIME_ZONE ? '北京时间' : timeZone + ' ';
  return Object.assign(new Error(`${detail}。额度每天${boundary} 0 点重置。`),
    { code: 'USAGE_QUOTA_EXCEEDED', statusCode: 429 });
}

// Read-only display of the exact same completed-run accounting as admission.
export async function getPersonalUsageQuota(personId, visibleTools, { root = CONFIG_DIR, now = new Date(), authorize } = {}) {
  if (!validPerson(personId)) return null;
  const config = await loadQuotaConfig(root);
  if (!config?.enabled || !visibleTools.includes(config.tool)) return null;
  if (authorize) await authorize(config.tool, personId);
  const endMs = +now;
  const startMs = startOfQuotaDay(endMs, config.timeZone);
  // A failed attribution read may let admission proceed, but must not display a
  // falsely full balance to the user.
  const usage = await readDailyUsage(root, startMs, endMs, config.tool, personId, { failOpen: false });
  const override = config.overrides[personId];
  const measure = (used, limit) => ({ used, limit, remaining: Math.max(0, limit - used) });
  return {
    tool: config.tool,
    tokens: measure(usage.tokens, override?.perPersonDailyTokens ?? config.perPersonDailyTokens),
    messages: measure(usage.messages, override?.perPersonDailyMessages ?? config.perPersonDailyMessages),
    timeZone: config.timeZone,
    // Probe the middle of the next local day, then apply the same day boundary.
    resetsAt: new Date(startOfQuotaDay(startMs + 36 * 3600000, config.timeZone)).toISOString(),
    checkedAt: new Date(endMs).toISOString(),
  };
}

function personTokens(config, personId) {
  return config.overrides[personId]?.perPersonDailyTokens ?? config.perPersonDailyTokens;
}

async function sendEvents(root, events, noticeIO) {
  for (const event of events) {
    try {
      const { deliverTokenEvent } = await import('./usage-quota-raise.mjs');
      await deliverTokenEvent(root, event, noticeIO);
    } catch (error) {
      // A transport failure must never change an already committed allowance.
      console.error('[usage-quota] Delivery pending:', event.id, error.code || error.message);
      if (!noticeIO) retryDelivery(root, event);
    }
  }
}

const retries = new Map();
function retryDelivery(root, event) {
  if (retries.has(event.id)) return;
  const timer = setTimeout(async () => {
    try {
      const config = await loadQuotaConfig(root);
      if (!config?.enabled || !config.autoRaiseTokens || !config.autoRaiseEvents?.some(e => e.id === event.id)) return;
      const { deliverTokenEvent } = await import('./usage-quota-raise.mjs');
      await deliverTokenEvent(root, event);
    } catch (error) {
      console.error('[usage-quota] Could not confirm delivery:', event.id, error.code || error.message);
    } finally { retries.delete(event.id); }
  }, 30000);
  timer.unref();
  retries.set(event.id, timer);
}

async function applyAutomatic(root, config, personId, startMs, used, noticeIO) {
  if (config.autoRaiseTokens !== true || used < personTokens(config, personId)) return config;
  const { automaticPolicy, recordTokenRaise } = await import('./usage-quota-raise.mjs');
  if (!automaticPolicy(config)) return config;
  const path = join(root, 'usage-quota.json');
  const committed = await withFileLock(path, async () => {
    // Admissions in the server and runner may race the ledger write callback.
    // Always recompute from the current cap, never from a previously seen delta.
    const latest = await loadQuotaConfig(root);
    if (!automaticPolicy(latest) || latest.tool !== config.tool) return config;
    const next = await recordTokenRaise(root, latest, { personId, startMs, used }, noticeIO);
    return next || latest;
  });
  const relevant = committed.autoRaiseEvents?.filter(e =>
    e.personId === personId && e.startMs === startMs && e.tool === committed.tool) || [];
  await sendEvents(root, relevant, noticeIO);
  return committed;
}

// Called only after a successful ledger flush. Startup also reconciles today's
// attributed runs in case the process stopped between the append and the grant.
export async function reconcileClaudeQuota(record, { root = CONFIG_DIR, now = new Date(), noticeIO } = {}) {
  if (record && (record.type !== 'run_usage' || record.operationGroup === 'background')) return;
  const config = await loadQuotaConfig(root);
  if (config?.autoRaiseTokens !== true || (record && record.tool !== config.tool)) return;
  const { automaticPolicy } = await import('./usage-quota-raise.mjs');
  if (!automaticPolicy(config)) return;
  const endMs = +now + 1;
  const startMs = startOfQuotaDay(+now, config.timeZone);
  const buckets = await readRunPeopleDays(runPeoplePath(root));
  const people = { ...buckets[formatDateKey(new Date(startMs))], ...buckets[formatDateKey(now)] };
  const ids = record ? [people[record.runId]] : new Set(Object.values(people));
  if (!record) await sendEvents(root, (config.autoRaiseEvents || []).filter(e =>
    e.startMs === startMs && e.tool === config.tool), noticeIO);
  for (const id of ids) {
    if (!validPerson(id)) continue;
    try {
      const usage = await readDailyUsage(root, startMs, endMs, config.tool, id, { failOpen: false });
      await applyAutomatic(root, config, id, startMs, usage.tokens, noticeIO);
    } catch (error) {
      if (record) throw error;
      console.error('[usage-quota] Could not reconcile member:', id, error.code || error.message);
    }
  }
}

export async function enforceUsageQuota({ tool, personId, operationGroup }, options = {}) {
  const { root = CONFIG_DIR, now = new Date() } = options;
  let config = await loadQuotaConfig(root);
  if (!config || config.enabled !== true || tool !== config.tool
      || !validPerson(personId) || operationGroup === 'background') return;

  const endMs = new Date(+now).getTime();
  const startMs = startOfQuotaDay(endMs, config.timeZone);
  const usage = await readDailyUsage(root, startMs, endMs, tool, personId);
  try {
    config = await applyAutomatic(root, config, personId, startMs, usage.tokens, options.noticeIO);
  } catch (error) {
    console.error('[usage-quota] Automatic increase failed:', error.code || error.message);
  }
  const override = config.overrides[personId];
  const tokenLimit = override?.perPersonDailyTokens ?? config.perPersonDailyTokens;
  const messageLimit = override?.perPersonDailyMessages ?? config.perPersonDailyMessages;
  const denyPersonal = async (kind, limit, detail) => {
    const requested = kind === 'tokens' && config.autoRaiseTokens === true && config.autoRaiseEvents?.some(
      e => e.personId === personId && e.startMs === startMs && e.kind === 'review' && e.limit === limit);
    if (!requested && limit > 0 && config.personalDenialNotice) {
      try {
        const { notifyQuotaDenial } = await import('./usage-quota-notice.mjs');
        await notifyQuotaDenial(root, config.personalDenialNotice, {
          tool, personId, startMs, timeZone: config.timeZone, kind, used: usage[kind], limit,
        }, options.noticeIO);
      } catch (error) {
        // Notification errors must never change quota enforcement or the caller's 429.
        console.error('[usage-quota] Personal denial notice failed:', error.code || error.message);
      }
    }
    throw quotaExceeded(detail, config.timeZone);
  };
  if (usage.tokens >= tokenLimit) {
    return denyPersonal('tokens', tokenLimit, `今天的 Claude 额度已用完（已用 ${formatTokens(usage.tokens)} tokens / 上限 ${formatTokens(tokenLimit)}）`, config.timeZone);
  }
  // Version 1 accepts integers only. Reserve the largest one for token-only quotas.
  if (messageLimit !== Number.MAX_SAFE_INTEGER && usage.messages >= messageLimit) {
    return denyPersonal('messages', messageLimit, `今天的 Claude 消息额度已用完（已用 ${usage.messages} 条 / 上限 ${messageLimit} 条）`);
  }
  if (usage.siteTokens >= config.totalDailyTokens) {
    throw quotaExceeded(`今天的 Claude 全站额度已用完（已用 ${formatTokens(usage.siteTokens)} tokens / 上限 ${formatTokens(config.totalDailyTokens)}）`, config.timeZone);
  }
}
