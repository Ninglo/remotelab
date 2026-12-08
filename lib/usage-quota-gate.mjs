import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { CONFIG_DIR } from './config.mjs';
import { writeDurableJson } from './durable-records.mjs';
import { withFileLock } from './file-lock.mjs';

const DEFAULT_TIME_ZONE = 'Asia/Shanghai';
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
    if (cached?.mtimeMs === version.mtimeMs) return cached.config;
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
  configCache.set(path, { mtimeMs: version.mtimeMs, config });
  return config;
}

const runPeoplePath = root => join(root, 'usage-quota', 'run-people.json');

async function readRunPeople(path) {
  let raw;
  try { raw = await readFile(path, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  const people = JSON.parse(raw);
  if (!isObject(people)) throw new Error('usage-quota: 无效的运行归因映射');
  return people;
}

export async function recordRunPerson(runId, personId, root = CONFIG_DIR) {
  if (typeof runId !== 'string' || !runId || typeof personId !== 'string' || !personId) return;
  const path = runPeoplePath(root);
  // Each detached runner is a separate process. Serialize the entire read/modify/write
  // across processes; atomic rename alone would lose concurrent updates.
  await withFileLock(path, async () => {
    const people = await readRunPeople(path);
    if (Object.hasOwn(people, runId) && people[runId] === personId) return;
    await writeDurableJson(path, { ...people, [runId]: personId });
  });
}

function dateKey(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const part = type => parts.find(item => item.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

async function readDailyUsage(root, day, tool, personId) {
  const people = await readRunPeople(runPeoplePath(root));
  const totals = { tokens: 0, messages: 0, siteTokens: 0 };
  const stream = createReadStream(join(root, 'usage-ledger', `${day}.jsonl`), { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (row?.type !== 'run_usage' || row.tool !== tool) continue;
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
  return totals;
}

const formatTokens = tokens => tokens >= 10000
  ? `${(tokens / 10000).toLocaleString('zh-CN', { maximumFractionDigits: 4 })} 万`
  : String(tokens);

function quotaExceeded(detail, timeZone) {
  const boundary = timeZone === DEFAULT_TIME_ZONE ? '北京时间' : timeZone + ' ';
  return Object.assign(new Error(`${detail}。额度每天${boundary} 0 点重置。`),
    { code: 'USAGE_QUOTA_EXCEEDED', statusCode: 429 });
}

export async function enforceUsageQuota({ tool, personId, operationGroup }, options = {}) {
  const { root = CONFIG_DIR, now = new Date() } = options;
  const config = await loadQuotaConfig(root);
  if (!config || config.enabled !== true || tool !== config.tool
      || !validPerson(personId) || operationGroup === 'background') return;

  const usage = await readDailyUsage(root, dateKey(now, config.timeZone), tool, personId);
  const override = config.overrides[personId];
  const tokenLimit = override?.perPersonDailyTokens ?? config.perPersonDailyTokens;
  const messageLimit = override?.perPersonDailyMessages ?? config.perPersonDailyMessages;
  if (usage.tokens >= tokenLimit) {
    throw quotaExceeded(`今天的 Claude 额度已用完（已用 ${formatTokens(usage.tokens)} tokens / 上限 ${formatTokens(tokenLimit)}）`, config.timeZone);
  }
  if (usage.messages >= messageLimit) {
    throw quotaExceeded(`今天的 Claude 消息额度已用完（已用 ${usage.messages} 条 / 上限 ${messageLimit} 条）`, config.timeZone);
  }
  if (usage.siteTokens >= config.totalDailyTokens) {
    throw quotaExceeded(`今天的 Claude 全站额度已用完（已用 ${formatTokens(usage.siteTokens)} tokens / 上限 ${formatTokens(config.totalDailyTokens)}）`, config.timeZone);
  }
}
