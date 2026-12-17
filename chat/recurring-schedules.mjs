import { protectScheduleSessions } from '../lib/session-activity.mjs';
import { normalizeScheduledSessionTemplate as normalizeSessionTemplate } from '../lib/scheduled-session.mjs';
import { scheduledRuntimeIntent, patchScheduledRuntime } from '../lib/scheduled-runtime-policy.mjs';
import { createHash, randomBytes } from 'crypto';
import { normalizeGate, runScheduleGate } from '../lib/automation-script.mjs';
import { observeRecentError } from '../lib/recent-errors.mjs';
import { normalizeAutomationPolicy } from '../lib/automation-execution-policy.mjs';
import { normalizeAutomationPurpose } from '../lib/automation-purpose.mjs';
export { runScheduleGate, parseGateOutput } from '../lib/automation-script.mjs';

import { CHAT_RECURRING_SCHEDULES_FILE } from '../lib/config.mjs';
import { createSerialTaskQueue, statOrNull } from './fs-utils.mjs';
import { readRecord, writeDurableJson } from '../lib/durable-records.mjs';
import { normalizeLifecycle, lifecycleReview, requireGateWakeControl } from '../lib/automation-lifecycle.mjs';
import { resolveAutomationParent, reserveAutomationChild, reservedChildLimits } from './automation-lineage.mjs';
import { findSessionMeta } from './session-meta-store.mjs';
import { onAutomationWake, notifyAutomationWake } from '../lib/automation-events.mjs';

export const SCHEDULE_BATCH_SIZE = 7;
const renewalVersion = () => randomBytes(12).toString('hex');
const newReview = (startedAt, batch = 1) => ({ batch, version: renewalVersion(), startedAt });
const DEFAULT_TIMEZONE = 'Asia/Shanghai';
const DEFAULT_POLL_MS = 1000;
const DEFAULT_GATE_FAILURE_PAUSE = Object.freeze({ checks: 48, spanMs: 86_400_000 });
const GATE_NOTICE_RETRY_MS = 300_000;
const DEFAULT_MAX_OPEN_OCCURRENCES = 1;
const MIN_INTERVAL_SECONDS = 10;
const MAX_CRON_SEARCH_MINUTES = 5 * 366 * 24 * 60;

let schedulesCache = null;
let schedulesCacheMtimeMs = 0;
let schedulerTimer = null;
let schedulerTickPromise = null;
let unsubscribeWake;
const scheduleMutationQueue = createSerialTaskQueue();

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function clone(value) {
  return value ? JSON.parse(JSON.stringify(value)) : null;
}

function nowIso(value = Date.now()) {
  const parsed = typeof value === 'string' ? Date.parse(value) : Number(value);
  return new Date(Number.isFinite(parsed) ? parsed : Date.now()).toISOString();
}

function normalizeTimestamp(value) {
  const parsed = Date.parse(trimString(value));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : '';
}

function positiveInteger(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeCadence(raw, { strict = false } = {}) {
  const cadence = raw?.cadence && typeof raw.cadence === 'object' ? raw.cadence : {};
  const type = trimString(cadence.type || raw?.scheduleType).toLowerCase();
  if (strict && type && !['cron', 'interval'].includes(type)) {
    throw new Error('cadence.type must be cron or interval');
  }
  const intervalValue = cadence.everySeconds ?? raw?.everySeconds ?? raw?.intervalSeconds;
  if (type === 'interval' || intervalValue !== undefined) {
    const everySeconds = positiveInteger(intervalValue);
    if (everySeconds < MIN_INTERVAL_SECONDS) {
      if (strict) throw new Error(`everySeconds must be at least ${MIN_INTERVAL_SECONDS}`);
      throw new Error('Invalid interval cadence');
    }
    return { type: 'interval', everySeconds };
  }
  return {
    type: 'cron',
    cron: parseCronExpression(raw?.cron).expression,
    timezone: validateTimezone(raw?.timezone),
  };
}

export { normalizeCadence as normalizeRecurringCadence };

function normalizeLifetime(value, { strict = false } = {}) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const requestedMode = trimString(raw.mode).toLowerCase();
  const hasBound = raw.maxExecutions !== undefined || raw.maxChecks !== undefined || trimString(raw.endsAt);
  const mode = requestedMode || (hasBound ? 'bounded' : 'continuous');
  if (!['continuous', 'bounded'].includes(mode)) throw new Error('lifetime.mode must be continuous or bounded');
  if (mode === 'continuous') {
    if (strict && hasBound) throw new Error('continuous lifetime cannot include bounded limits');
    return { mode };
  }
  const maxExecutions = positiveInteger(raw.maxExecutions);
  const maxChecks = positiveInteger(raw.maxChecks);
  const endsAt = normalizeTimestamp(raw.endsAt);
  if (strict) {
    if (raw.maxExecutions !== undefined && !maxExecutions) throw new Error('lifetime.maxExecutions must be a positive integer');
    if (raw.maxChecks !== undefined && !maxChecks) throw new Error('lifetime.maxChecks must be a positive integer');
    if (trimString(raw.endsAt) && !endsAt) throw new Error('lifetime.endsAt must be a valid timestamp');
  }
  if (!maxExecutions && !maxChecks && !endsAt && raw.terminal !== true) {
    throw new Error('bounded lifetime requires maxExecutions, maxChecks, or endsAt');
  }
  return {
    mode,
    ...(maxExecutions ? { maxExecutions } : {}),
    ...(maxChecks ? { maxChecks } : {}),
    ...(endsAt ? { endsAt } : {}),
    ...(raw.terminal === true ? { terminal: true } : {}),
  };
}

function normalizeWakeOn(value, gate, { strict = false } = {}) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(item => item !== 'foreground_idle')) {
    if (strict) throw new Error('wakeOn must be an array containing only foreground_idle');
    return [];
  }
  if (value.length && gate.mode !== 'script') {
    if (strict) throw new Error('Event wake-up requires a script gate');
    return [];
  }
  return [...new Set(value)];
}

function normalizeAlerts(value) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const mode = trimString(raw.mode).toLowerCase() || 'remotelab';
  if (!['none', 'remotelab'].includes(mode)) {
    throw new Error('alerts.mode must be none or remotelab');
  }
  const on = Array.isArray(raw.on)
    ? [...new Set(raw.on.map((entry) => trimString(entry).toLowerCase()).filter((entry) => (
      ['gate_error', 'execution_failure', 'completed'].includes(entry)
    )))]
    : ['gate_error', 'execution_failure'];
  return { mode, on };
}


function createScheduleId() {
  return `sch_${randomBytes(12).toString('hex')}`;
}

function parseInteger(value, fieldName) {
  if (!/^\d+$/.test(value)) throw new Error(`Invalid ${fieldName} value: ${value}`);
  return Number.parseInt(value, 10);
}

function normalizeCronNumber(value, fieldName, min, max, { sundaySeven = false } = {}) {
  const parsed = parseInteger(value, fieldName);
  if (sundaySeven && parsed === 7) return 0;
  if (parsed < min || parsed > max) throw new Error(`Invalid ${fieldName} value: ${value}`);
  return parsed;
}

function parseCronField(rawValue, fieldName, min, max, options = {}) {
  const raw = trimString(rawValue);
  if (!raw) throw new Error(`${fieldName} is required`);
  const values = new Set();
  for (const segment of raw.split(',')) {
    const [rangePart, stepPart] = segment.split('/');
    if (!rangePart || segment.split('/').length > 2) throw new Error(`Invalid ${fieldName} segment: ${segment}`);
    const step = stepPart === undefined ? 1 : parseInteger(stepPart, `${fieldName} step`);
    if (step <= 0) throw new Error(`Invalid ${fieldName} step: ${stepPart}`);
    let start;
    let end;
    if (rangePart === '*') {
      start = min;
      end = max;
    } else if (rangePart.includes('-')) {
      const bounds = rangePart.split('-');
      if (bounds.length !== 2) throw new Error(`Invalid ${fieldName} range: ${rangePart}`);
      start = parseInteger(bounds[0], fieldName);
      end = parseInteger(bounds[1], fieldName);
      if (start < min || start > max || end < min || end > max) {
        throw new Error(`Invalid ${fieldName} range: ${rangePart}`);
      }
      if (start > end) throw new Error(`Invalid ${fieldName} range: ${rangePart}`);
    } else {
      start = normalizeCronNumber(rangePart, fieldName, min, max, options);
      end = start;
    }
    for (let value = start; value <= end; value += step) {
      values.add(options.sundaySeven && value === 7 ? 0 : value);
    }
  }
  const expectedSize = options.sundaySeven ? 7 : (max - min + 1);
  return { raw, wildcard: values.size === expectedSize, values };
}

export function parseCronExpression(expression) {
  const fields = trimString(expression).split(/\s+/).filter(Boolean);
  if (fields.length !== 5) throw new Error('cron must contain exactly five fields');
  return {
    expression: fields.join(' '),
    minute: parseCronField(fields[0], 'minute', 0, 59),
    hour: parseCronField(fields[1], 'hour', 0, 23),
    dayOfMonth: parseCronField(fields[2], 'day of month', 1, 31),
    month: parseCronField(fields[3], 'month', 1, 12),
    dayOfWeek: parseCronField(fields[4], 'day of week', 0, 7, { sundaySeven: true }),
  };
}

function validateTimezone(timezone) {
  const normalized = trimString(timezone) || DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: normalized }).format(new Date());
  } catch {
    throw new Error(`Invalid timezone: ${normalized}`);
  }
  return normalized;
}

const formatterCache = new Map();

function getTimezoneFormatter(timezone) {
  if (!formatterCache.has(timezone)) {
    formatterCache.set(timezone, new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    }));
  }
  return formatterCache.get(timezone);
}

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function getZonedParts(timestampMs, timezone) {
  const parts = Object.fromEntries(
    getTimezoneFormatter(timezone)
      .formatToParts(new Date(timestampMs))
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  return {
    minute: Number(parts.minute),
    hour: Number(parts.hour),
    dayOfMonth: Number(parts.day),
    month: Number(parts.month),
    dayOfWeek: WEEKDAYS[parts.weekday],
  };
}

function cronMatches(parsed, parts) {
  if (!parsed.minute.values.has(parts.minute)) return false;
  if (!parsed.hour.values.has(parts.hour)) return false;
  if (!parsed.month.values.has(parts.month)) return false;
  const dayOfMonthMatch = parsed.dayOfMonth.values.has(parts.dayOfMonth);
  const dayOfWeekMatch = parsed.dayOfWeek.values.has(parts.dayOfWeek);
  if (parsed.dayOfMonth.wildcard && parsed.dayOfWeek.wildcard) return true;
  if (parsed.dayOfMonth.wildcard) return dayOfWeekMatch;
  if (parsed.dayOfWeek.wildcard) return dayOfMonthMatch;
  return dayOfMonthMatch || dayOfWeekMatch;
}

export function getNextCronOccurrence(expression, timezone = DEFAULT_TIMEZONE, after = Date.now()) {
  const parsed = typeof expression === 'string' ? parseCronExpression(expression) : expression;
  const normalizedTimezone = validateTimezone(timezone);
  const afterMs = typeof after === 'string' ? Date.parse(after) : Number(after);
  if (!Number.isFinite(afterMs)) throw new Error('after must be a valid timestamp');
  let candidateMs = Math.floor(afterMs / 60000) * 60000 + 60000;
  for (let index = 0; index < MAX_CRON_SEARCH_MINUTES; index += 1, candidateMs += 60000) {
    if (cronMatches(parsed, getZonedParts(candidateMs, normalizedTimezone))) {
      return new Date(candidateMs).toISOString();
    }
  }
  throw new Error('Unable to find next cron occurrence within five years');
}

function getLatestCronOccurrenceAtOrBefore(expression, timezone, at) {
  const parsed = typeof expression === 'string' ? parseCronExpression(expression) : expression;
  const normalizedTimezone = validateTimezone(timezone);
  const atMs = typeof at === 'string' ? Date.parse(at) : Number(at);
  if (!Number.isFinite(atMs)) throw new Error('at must be a valid timestamp');
  let candidateMs = Math.floor(atMs / 60000) * 60000;
  for (let index = 0; index < MAX_CRON_SEARCH_MINUTES; index += 1, candidateMs -= 60000) {
    if (cronMatches(parsed, getZonedParts(candidateMs, normalizedTimezone))) {
      return new Date(candidateMs).toISOString();
    }
  }
  throw new Error('Unable to find previous cron occurrence within five years');
}

function getNextScheduleOccurrence(schedule, after) {
  if (schedule.cadence?.type === 'interval') {
    const afterMs = typeof after === 'string' ? Date.parse(after) : Number(after);
    if (!Number.isFinite(afterMs)) throw new Error('after must be a valid timestamp');
    return new Date(afterMs + schedule.cadence.everySeconds * 1000).toISOString();
  }
  return getNextCronOccurrence(schedule.cron, schedule.timezone, after);
}

function normalizeStoredSchedule(value) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const sourceSessionId = trimString(raw.sourceSessionId) || trimString(raw.sessionId);
  const text = trimString(raw.text);
  const sessionTemplate = normalizeSessionTemplate(raw.sessionTemplate, raw.tool, raw);
  if (!text || !sourceSessionId || !sessionTemplate) return null;
  const cadence = normalizeCadence(raw);
  const cron = cadence.type === 'cron' ? cadence.cron : '';
  const timezone = cadence.type === 'cron' ? cadence.timezone : '';
  const lifetime = normalizeLifetime(raw.lifetime);
  const gate = normalizeGate(raw.gate);
  const createdAt = normalizeTimestamp(raw.createdAt) || nowIso();
  const requestedStatus = trimString(raw.status).toLowerCase();
  let status = 'active';
  if (requestedStatus === 'paused') status = 'paused';
  else if (requestedStatus === 'cancelled') status = 'cancelled';
  else if (requestedStatus === 'completed') status = 'completed';
  else if (raw.enabled === false) status = 'cancelled';
  const enabled = status === 'active';
  const matchCount = Math.max(0, Number.parseInt(raw.matchCount, 10) || 0);
  const deduplicatedCount = Math.max(0, Number.parseInt(raw.deduplicatedCount, 10) || 0);
  return {
    id: /^sch_[a-f0-9]{24}$/.test(trimString(raw.id)) ? trimString(raw.id) : createScheduleId(),
    status,
    enabled,
    sourceSessionId,
    createdByIdentityId: trimString(raw.createdByIdentityId),
    sessionTemplate,
    title: trimString(raw.title),
    purpose: normalizeAutomationPurpose(raw.purpose),
    text,
    cadence,
    cron,
    timezone,
    lifetime,
    gate,
    wakeOn: normalizeWakeOn(raw.wakeOn, gate),
    automationPolicy: normalizeAutomationPolicy(raw.automationPolicy),
    alerts: normalizeAlerts(raw.alerts),
    misfirePolicy: 'latest_once',
    overlapPolicy: 'latest_once',
    ...(raw.renewal ? { renewal: raw.renewal } : {}),
    ...(raw.renewalReplies?.length ? { renewalReplies: raw.renewalReplies } : {}),
    ...(raw.lifecycle ? { lifecycle: raw.lifecycle } : {}),
    ...(raw.lineage ? { lineage: raw.lineage } : {}),
    ...(raw.gateFailureStreak ? { gateFailureStreak: raw.gateFailureStreak } : {}),
    ...(raw.gateFailurePause ? { gateFailurePause: raw.gateFailurePause } : {}),
    maxOpenOccurrences: raw.renewal ? 1 : Math.max(1, Number.parseInt(raw.maxOpenOccurrences, 10) || DEFAULT_MAX_OPEN_OCCURRENCES),
    ...scheduledRuntimeIntent(raw),
    nextRunAt: normalizeTimestamp(raw.nextRunAt),
    lastScheduledAt: normalizeTimestamp(raw.lastScheduledAt),
    missedCount: Math.max(0, Number.parseInt(raw.missedCount, 10) || 0),
    skippedCount: Math.max(0, Number.parseInt(raw.skippedCount, 10) || 0),
    checkCount: Math.max(0, Number.parseInt(raw.checkCount, 10) || 0),
    matchCount,
    admittedCount: Number.isSafeInteger(raw.admittedCount) && raw.admittedCount >= 0
      ? raw.admittedCount : Math.max(0, matchCount - deduplicatedCount),
    gateSkipCount: Math.max(0, Number.parseInt(raw.gateSkipCount, 10) || 0),
    gateErrorCount: Math.max(0, Number.parseInt(raw.gateErrorCount, 10) || 0),
    deduplicatedCount,
    unkeyedMatchCount: Math.max(0, Number.parseInt(raw.unkeyedMatchCount, 10) || 0),
    lastCheckAt: normalizeTimestamp(raw.lastCheckAt),
    lastCheckCause: trimString(raw.lastCheckCause),
    lastMatchedAt: normalizeTimestamp(raw.lastMatchedAt),
    lastGateMatched: raw.lastGateMatched === true,
    lastGateReason: trimString(raw.lastGateReason),
    lastError: trimString(raw.lastError),
    lastErrorAt: normalizeTimestamp(raw.lastErrorAt),
    createdAt,
    updatedAt: normalizeTimestamp(raw.updatedAt) || createdAt,
    cancelledAt: normalizeTimestamp(raw.cancelledAt),
    completedAt: normalizeTimestamp(raw.completedAt),
  };
}

async function saveSchedulesUnlocked(schedules) {
  // Only expose committed state to the next mutation. In particular a failed
  // renewal write must not make the next tick see an in-memory approval.
  try {
    await writeDurableJson(CHAT_RECURRING_SCHEDULES_FILE, schedules);
  } catch (error) {
    schedulesCache = null;
    throw error;
  }
  schedulesCache = schedules;
  protectScheduleSessions(schedulesCache.filter(task => task.status === 'active'));
  const stat = await statOrNull(CHAT_RECURRING_SCHEDULES_FILE);
  schedulesCacheMtimeMs = stat?.mtimeMs || Date.now();
}

async function loadSchedules() {
  const stat = await statOrNull(CHAT_RECURRING_SCHEDULES_FILE);
  const mtimeMs = stat?.mtimeMs || 0;
  if (schedulesCache && schedulesCacheMtimeMs === mtimeMs) return schedulesCache;
  const raw = await readRecord(CHAT_RECURRING_SCHEDULES_FILE) ?? [];
  if (!Array.isArray(raw)) throw new Error('Invalid schedule registry');
  const schedules = [];
  let changed = !Array.isArray(raw);
  for (const entry of Array.isArray(raw) ? raw : []) {
    try {
      const normalized = normalizeStoredSchedule(entry);
      if (!normalized) {
        changed = true;
        continue;
      }
      if (JSON.stringify(normalized) !== JSON.stringify(entry)) changed = true;
      schedules.push(normalized);
    } catch {
      changed = true;
    }
  }
  schedulesCache = schedules;
  protectScheduleSessions(schedulesCache.filter(task => task.status === 'active'));
  if (changed) await saveSchedulesUnlocked(schedules);
  else schedulesCacheMtimeMs = mtimeMs;
  return schedulesCache;
}

async function withScheduleMutation(mutator) {
  return scheduleMutationQueue(async () => {
    const schedules = await loadSchedules();
    return mutator(schedules, saveSchedulesUnlocked);
  });
}

export async function listRecurringSchedules(options = {}) {
  const sessionId = trimString(options.sessionId);
  // Reads also refresh/normalize the shared cache and can write the registry.
  // Serialize them with edits, so an older read cannot relabel stale data with
  // a newer file mtime and overwrite a just-saved configuration.
  return scheduleMutationQueue(async () => {
    const schedules = await loadSchedules();
    return schedules
      .filter((entry) => (!options.activeOnly || entry.status === 'active') && (!sessionId || entry.sourceSessionId === sessionId))
      .sort((left, right) => (Date.parse(left.nextRunAt) || Infinity) - (Date.parse(right.nextRunAt) || Infinity))
      .map(clone);
  });
}

export async function getRecurringSchedule(scheduleId) {
  const id = trimString(scheduleId);
  return scheduleMutationQueue(async () => {
    const schedules = await loadSchedules();
    return clone(schedules.find((entry) => entry.id === id) || null);
  });
}

export function withCurrentSchedule(scheduleId, use) {
  return withScheduleMutation(schedules => use(clone(schedules.find(row => row.id === scheduleId))));
}

export async function createRecurringSchedule(input = {}, options = {}) {
  const sourceSessionId = trimString(input.sourceSessionId);
  const text = trimString(input.text);
  const sessionTemplate = normalizeSessionTemplate(input.sessionTemplate, input.tool, input);
  if (!sourceSessionId) throw new Error('sourceSessionId is required');
  if (!sessionTemplate) {
    throw new Error('sessionTemplate with folder and tool is required');
  }
  if (!text) throw new Error('text is required');
  const cadence = normalizeCadence(input, { strict: true });
  const createdAt = nowIso(options.now);
  const gate = normalizeGate(input.gate, { strict: true });
  const wakeOn = normalizeWakeOn(input.wakeOn, gate, { strict: true });
  const alerts = normalizeAlerts(input.alerts);
  const parent = Object.hasOwn(options, 'parent') ? options.parent : (options.admit ? await resolveAutomationParent(await findSessionMeta(input.originSessionId || sourceSessionId),
    input.originRequestId || input.sourceRequestId, { service: options.service }) : null);
  const config = input.lifecycle || options.admit
    ? normalizeLifecycle({ ...input, gate }, { now: options.lifecycleNow ?? Date.parse(createdAt) }) : null;
  if (parent && config.lifecycle.class !== 'bounded_wait') throw Error('A derived schedule must use bounded_wait');
  const id = options.id || createScheduleId();
  // Validate all limits before reserving a parent allocation.
  if (config) normalizeLifetime({ ...config.lifetime, ...(config.lifecycle.terminal ? { terminal: true } : {}) }, { strict: true });
  const lineage = parent ? await reserveAutomationChild(parent, id, config, { now: Date.parse(createdAt) }) : null;
  const lifetime = normalizeLifetime(config ? { ...config.lifetime,
    ...(config.lifecycle.terminal ? { terminal: true } : {}),
    ...(lineage ? { ...lineage.limits, endsAt: config.lifetime.endsAt || lineage.endsAt } : {}) } : input.lifetime, { strict: true });
  const seed = {
    cadence,
    cron: cadence.type === 'cron' ? cadence.cron : '',
    timezone: cadence.type === 'cron' ? cadence.timezone : '',
  };
  if (options.id && !/^sch_[a-f0-9]{24}$/.test(options.id)) throw new Error('Invalid schedule creation identity');
  let schedule = normalizeStoredSchedule({
    id,
    status: options.paused === true ? 'paused' : input.enabled === false ? 'cancelled' : 'active',
    enabled: options.paused !== true && input.enabled !== false,
    sourceSessionId,
    createdByIdentityId: input.createdByIdentityId,
    sessionTemplate,
    title: input.title,
    purpose: normalizeAutomationPurpose(input.purpose, { strict: true }),
    text,
    ...seed,
    lifetime,
    gate,
    wakeOn,
    automationPolicy: normalizeAutomationPolicy(input.automationPolicy),
    alerts,
    tool: input.tool,
    runtimePolicy: input.runtimePolicy,
    model: input.model,
    effort: input.effort,
    thinking: input.thinking,
    maxOpenOccurrences: input.maxOpenOccurrences,
    ...(config ? { lifecycle: config.lifecycle, renewal: newReview(createdAt) }
      : options.requireRenewal ? { renewal: { batch: 1, version: renewalVersion() } } : {}),
    ...(lineage ? { lineage } : {}),
    nextRunAt: getNextScheduleOccurrence(seed, createdAt),
    createdAt,
    updatedAt: createdAt,
  });
  await withScheduleMutation(async (schedules, save) => {
    if (options.id) {
      const existing = schedules.find(entry => entry.id === options.id);
      if (existing) { schedule = existing; return; }
    }
    schedules.push(schedule);
    await save(schedules);
  });
  notifyAutomationWake('schedule_configuration');
  return clone(schedule);
}

export async function updateRecurringSchedule(scheduleId, patch = {}, options = {}) {
  const id = trimString(scheduleId);
  if (Object.hasOwn(patch, 'createdByIdentityId')) {
    throw new Error('Task creator cannot be changed; create a new schedule instead');
  }
  let result = null;
  await withScheduleMutation(async (schedules, save) => {
    const index = schedules.findIndex((entry) => entry.id === id);
    if (index === -1) return;
    const current = schedules[index];
    options.validateCurrent?.(current);
    const updatedAt = nowIso();
    const sourceSessionId = Object.prototype.hasOwnProperty.call(patch, 'sourceSessionId')
      ? trimString(patch.sourceSessionId)
      : current.sourceSessionId;
    const text = Object.prototype.hasOwnProperty.call(patch, 'text')
      ? trimString(patch.text)
      : current.text;
    const sessionTemplate = normalizeSessionTemplate(
      Object.hasOwn(patch, 'sessionTemplate') ? patch.sessionTemplate : current.sessionTemplate,
      patch.tool || current.tool, patch);
    if (!sourceSessionId) throw new Error('sourceSessionId is required');
    if (!sessionTemplate) throw new Error('sessionTemplate with folder and tool is required');
    if (sourceSessionId !== current.sourceSessionId) {
      throw new Error('sourceSessionId cannot be changed; create a new schedule instead');
    }
    if (!text) throw new Error('text is required');
    if (Object.prototype.hasOwnProperty.call(patch, 'thinking') && typeof patch.thinking !== 'boolean') {
      throw new Error('thinking must be a boolean');
    }
    const hasRequestedStatus = Object.prototype.hasOwnProperty.call(patch, 'status');
    const requestedStatus = hasRequestedStatus
      ? trimString(patch.status).toLowerCase()
      : '';
    if (hasRequestedStatus && !['active', 'paused', 'cancelled'].includes(requestedStatus)) {
      throw new Error('status must be active, paused, or cancelled');
    }
    if (hasRequestedStatus && Object.prototype.hasOwnProperty.call(patch, 'enabled')
        && patch.enabled !== (requestedStatus === 'active')) {
      throw new Error('enabled conflicts with status');
    }
    const extendsBoundedTrial = !current.lifecycle && current.status === 'completed' && current.lifetime?.mode === 'bounded'
      && patch.lifetime?.mode === 'bounded'
      && Number(patch.lifetime.maxExecutions) > Number(current.lifetime.maxExecutions || 0);
    if ((requestedStatus === 'active' || patch.enabled === true) && current.renewal?.awaitingAt && !current.lifecycle) {
      throw new Error('This schedule requires its owner to renew from the current Feishu card');
    }
    if ((requestedStatus === 'active' || patch.enabled === true) && ['cancelled', 'completed'].includes(current.status) && !extendsBoundedTrial) {
      throw new Error(`${current.status === 'completed' ? 'Completed' : 'Cancelled'} schedules cannot be resumed`);
    }
    const nextStatus = requestedStatus || (Object.prototype.hasOwnProperty.call(patch, 'enabled')
      ? (patch.enabled === true ? 'active' : 'cancelled')
      : current.status);
    const enabled = nextStatus === 'active';
    if (Object.prototype.hasOwnProperty.call(patch, 'enabled') && typeof patch.enabled !== 'boolean') {
      throw new Error('enabled must be a boolean');
    }
    const cadencePatchRequested = ['cadence', 'scheduleType', 'everySeconds', 'intervalSeconds', 'cron', 'timezone']
      .some((field) => Object.prototype.hasOwnProperty.call(patch, field));
    let cadence = current.cadence;
    if (cadencePatchRequested) {
      const patchCadence = patch.cadence && typeof patch.cadence === 'object' ? patch.cadence : null;
      const explicitlyInterval = trimString(patchCadence?.type || patch.scheduleType).toLowerCase() === 'interval'
        || Object.hasOwn(patch, 'everySeconds') || Object.hasOwn(patch, 'intervalSeconds');
      const explicitlyCron = trimString(patchCadence?.type || patch.scheduleType).toLowerCase() === 'cron'
        || Object.hasOwn(patch, 'cron');
      cadence = normalizeCadence({
        ...current,
        ...patch,
        ...(explicitlyInterval ? { cron: undefined } : {}),
        cadence: patchCadence || (explicitlyCron
          ? { type: 'cron' }
          : explicitlyInterval
            ? { type: 'interval' }
            : current.cadence),
      }, { strict: true });
    }
    const cron = cadence.type === 'cron' ? cadence.cron : '';
    const timezone = cadence.type === 'cron' ? cadence.timezone : '';
    const lifetime = Object.hasOwn(patch, 'lifetime')
      ? normalizeLifetime(patch.lifetime, { strict: true })
      : current.lifetime;
    const gate = Object.hasOwn(patch, 'gate')
      ? normalizeGate(patch.gate, { strict: true })
      : current.gate;
    const wakeOn = normalizeWakeOn(Object.hasOwn(patch, 'wakeOn') ? patch.wakeOn : current.wakeOn, gate, { strict: true });
    const alerts = Object.hasOwn(patch, 'alerts') ? normalizeAlerts(patch.alerts) : current.alerts;
    if (current.lifecycle) {
      if (['lifecycle', 'lineage', 'renewal', 'lifetime', 'checkCount', 'createdAt'].some(field => Object.hasOwn(patch, field))) {
        throw Error('Lifecycle and inherited budgets are immutable; create a new task');
      }
      if (gate.mode !== current.gate.mode) throw Error('Changing the Agent wake condition requires a new task');
      if (Object.hasOwn(patch, 'gate') && gate.mode === 'script') requireGateWakeControl(gate);
      if (enabled && !current.enabled && lifetime.endsAt && Date.parse(lifetime.endsAt) <= Date.parse(updatedAt)) {
        throw Error('The task deadline has passed');
      }
    }
    const cadenceChanged = JSON.stringify(cadence) !== JSON.stringify(current.cadence);
    const next = normalizeStoredSchedule({
      ...current,
      ...patch,
      id: current.id,
      lifecycle: current.lifecycle, lineage: current.lineage,
      renewal: current.lifecycle ? (enabled && !current.enabled && current.renewal.expiredAt
        ? newReview(updatedAt, current.renewal.batch + 1) : { ...current.renewal,
          ...(!current.enabled && enabled && !current.renewal.awaitingAt ? { startedAt: updatedAt } : {}) })
        : current.renewal ? { batch: current.renewal.batch, version: renewalVersion(),
        ...(current.renewal.awaitingAt ? { awaitingAt: current.renewal.awaitingAt } : {}) } : undefined,
      gateFailureStreak: enabled && !current.enabled || JSON.stringify(gate) !== JSON.stringify(current.gate)
        ? undefined : current.gateFailureStreak,
      gateFailurePause: current.gateFailurePause,
      renewalReplies: current.renewalReplies,
      ...patchScheduledRuntime(current, patch),
      purpose: normalizeAutomationPurpose(patch.purpose === undefined ? current.purpose : patch.purpose, { strict: true }),
      sourceSessionId,
      sessionTemplate,
      text,
      cadence,
      cron,
      timezone,
      lifetime,
      gate,
      wakeOn,
      automationPolicy: normalizeAutomationPolicy(patch.automationPolicy === undefined ? current.automationPolicy : patch.automationPolicy),
      alerts,
      enabled,
      status: nextStatus,
      cancelledAt: nextStatus === 'cancelled' ? (current.cancelledAt || updatedAt) : '',
      completedAt: nextStatus === 'completed' ? (current.completedAt || updatedAt) : '',
      nextRunAt: (enabled && !current.enabled) || cadenceChanged
        ? getNextScheduleOccurrence({ cadence, cron, timezone }, updatedAt)
        : current.nextRunAt,
      updatedAt,
    });
    schedules[index] = next;
    await save(schedules);
    result = clone(next);
  });
  if (result) notifyAutomationWake('schedule_configuration');
  return result;
}

export async function deleteRecurringSchedule(scheduleId) {
  const id = trimString(scheduleId);
  let result = null;
  await withScheduleMutation(async (schedules, save) => {
    const index = schedules.findIndex((entry) => entry.id === id);
    if (index === -1) return;
    result = clone(schedules[index]);
    schedules.splice(index, 1);
    await save(schedules);
  });
  return result;
}

// All card transitions are CAS operations in the same queue as schedule edits
// and gate materialization. A delivery receipt alone never grants another run.
export async function applyScheduleRenewal(scheduleId, version, operation, options = {}) {
  const now = nowIso(options.now);
  const result = await withScheduleMutation(async (rows, save) => {
    const index = rows.findIndex(row => row.id === scheduleId);
    const current = rows[index], renewal = current?.renewal;
    if (!renewal || renewal.version !== version) return null;
    const next = clone(current);
    if (current.lifecycle) {
      const kind = current.lifecycle.class;
      if (operation === 'remind') {
        if (!current.enabled || renewal.awaitingAt) return null;
        next.renewal.awaitingAt = now;
        next.renewal.expiresAt = options.expiresAt;
      } else if (operation === 'expire') {
        if (!current.enabled || renewal.expiredAt || kind === 'bounded_wait'
            || !renewal.awaitingAt || Date.parse(now) < Date.parse(renewal.expiresAt)) return null;
        next.renewal.expiredAt = now;
        if (kind === 'critical_monitor') next.renewal.degradedAt = now;
        else { next.status = 'paused'; next.enabled = false; }
      } else if (operation === 'publish' || operation === 'escalated') {
        if (operation === 'publish' ? !renewal.awaitingAt : !renewal.degradedAt) return null;
        next.renewal[operation === 'publish' ? 'published' : 'escalated'] = true;
      } else if (operation === 'receipt') {
        if (!renewal.awaitingAt) return null;
        next.renewal.card = { chatId: options.chatId, messageId: options.messageId };
      } else if (operation === 'renew' || operation === 'stop') {
        const verifiedCard = renewal.card && renewal.card.chatId === options.chatId && renewal.card.messageId === options.messageId;
        const verifiedWeb = operation === 'renew' && kind === 'periodic_output' && options.actorPersonId === current.lifecycle.owner;
        if (!renewal.awaitingAt || !(verifiedCard || verifiedWeb) || ['cancelled', 'completed'].includes(current.status)) return null;
        if (operation === 'stop') {
          next.status = 'cancelled'; next.enabled = false; next.cancelledAt = now; next.nextRunAt = '';
        } else {
          if (kind === 'bounded_wait') throw Error('有界等待按原终点结束');
          if (kind === 'critical_monitor' && !options.handled && !trimString(options.reason)) {
            next.lifecycle = { owner: current.lifecycle.owner, class: 'periodic_output', agentWake: current.lifecycle.agentWake,
              childBudget: current.lifecycle.childBudget, reviewDays: 14 };
          }
          next.status = 'active'; next.enabled = true;
          next.nextRunAt = collectDueOccurrences(current, Date.parse(now)).nextRunAt || getNextScheduleOccurrence(current, now);
          next.renewal = { ...newReview(now, renewal.batch + 1),
            ...(options.handled ? { handledAt: now } : {}),
            ...(trimString(options.reason) ? { retentionReason: trimString(options.reason).slice(0, 500) } : {}) };
        }
      } else throw Error('Invalid lifecycle review operation');
    } else if (operation === 'pause') {
      if (current.status !== 'active') return null;
      next.status = 'paused'; next.enabled = false; next.renewal.awaitingAt = now;
    } else {
      if (current.status !== 'paused' || !renewal.awaitingAt) return null;
      if (operation === 'publish') {
        if (renewal.published) return clone(current);
        next.renewal.published = true;
      } else if (operation === 'receipt') {
        next.renewal.card = { chatId: options.chatId, messageId: options.messageId };
      } else if (operation === 'renew' || operation === 'stop') {
        if (!renewal.card || renewal.card.chatId !== options.chatId || renewal.card.messageId !== options.messageId) return null;
        if (operation === 'renew') {
          next.status = 'active'; next.enabled = true;
          next.nextRunAt = collectDueOccurrences(current, Date.parse(now)).nextRunAt || getNextScheduleOccurrence(current, now);
          next.renewal = { batch: renewal.batch + 1, version: renewalVersion() };
        } else {
          next.status = 'cancelled'; next.enabled = false; next.cancelledAt = now; next.nextRunAt = '';
        }
      } else { throw new Error('Invalid schedule renewal operation'); }
    }
    if (options.replyReceipt && ['renew', 'stop'].includes(operation)) {
      next.renewalReplies = [...(current.renewalReplies || []), {
        ...options.replyReceipt, version, batch: renewal.batch, recordedAt: now,
      }];
    }
    if (operation === 'renew' && !current.enabled) delete next.gateFailureStreak;
    next.updatedAt = now;
    rows[index] = next;
    await save(rows);
    return clone(next);
  });
  if (result && ['pause', 'renew', 'stop', 'expire'].includes(operation)) notifyAutomationWake('schedule_configuration');
  return result;
}

function collectDueOccurrences(schedule, nowMs) {
  if (schedule.cadence?.type === 'interval') {
    const firstMs = Date.parse(schedule.nextRunAt);
    const stepMs = schedule.cadence.everySeconds * 1000;
    if (!Number.isFinite(firstMs) || firstMs > nowMs) {
      return { dueCount: 0, latestAt: '', nextRunAt: schedule.nextRunAt };
    }
    const dueCount = Math.floor((nowMs - firstMs) / stepMs) + 1;
    const latestMs = firstMs + ((dueCount - 1) * stepMs);
    return {
      dueCount,
      latestAt: new Date(latestMs).toISOString(),
      nextRunAt: new Date(latestMs + stepMs).toISOString(),
    };
  }
  const due = [];
  let cursor = schedule.nextRunAt;
  for (let index = 0; index < 10000 && cursor && Date.parse(cursor) <= nowMs; index += 1) {
    due.push(cursor);
    cursor = getNextScheduleOccurrence(schedule, cursor);
  }
  if (cursor && Date.parse(cursor) <= nowMs) {
    due[due.length - 1] = getLatestCronOccurrenceAtOrBefore(schedule.cron, schedule.timezone, nowMs);
    cursor = getNextScheduleOccurrence(schedule, nowMs);
  }
  return { dueCount: due.length, latestAt: due.at(-1) || '', nextRunAt: cursor };
}


function lifetimeCompletionReason(schedule, nowMs, counts = {}, reserved = {}) {
  if (schedule.lifetime?.mode !== 'bounded') return '';
  if (schedule.lifetime.endsAt && nowMs >= Date.parse(schedule.lifetime.endsAt)) return 'end_time_reached';
  if (schedule.lifetime.maxChecks && schedule.checkCount + (reserved.maxChecks || 0) >= schedule.lifetime.maxChecks) return 'check_limit_reached';
  if (schedule.lifetime.maxExecutions
      && Number(counts.admittedExecutions || 0) + (reserved.maxExecutions || 0) >= schedule.lifetime.maxExecutions) {
    return 'execution_limit_reached';
  }
  return '';
}

async function completeSchedule(scheduleId, reason, now) {
  await withScheduleMutation(async (schedules, save) => {
    const index = schedules.findIndex((entry) => entry.id === scheduleId);
    if (index === -1 || schedules[index].status !== 'active') return;
    const current = schedules[index];
    current.status = 'completed';
    current.enabled = false;
    current.nextRunAt = '';
    current.completedAt = now;
    current.lastGateReason = reason;
    current.updatedAt = now;
    schedules[index] = normalizeStoredSchedule(current);
    await save(schedules);
  });
}

async function notifyDegradedAlert(publish, schedule, signature, at) {
  if (schedule.renewal.lastAlert === signature) return;
  try {
    if (!publish) throw Error('Script alert delivery is unavailable');
    await publish(schedule, 'alert', at);
    schedule.renewal.lastAlert = signature;
  } catch (error) {
    await observeRecentError('schedule-gate', { operation: [schedule.id, 'script_alert', at], error, at });
  }
}

async function queueGateFailureNotices(schedules, publish, now) {
  if (!publish) return;
  for (const schedule of schedules) {
    const pending = schedule.gateFailurePause;
    if (!pending || pending.noticeState || Date.parse(pending.retryAt) > Date.parse(now)) continue;
    let state, retryAt;
    try {
      state = await publish(schedule) ? 'queued' : 'no_verified_recipient';
    } catch (error) {
      retryAt = nowIso(Date.parse(now) + GATE_NOTICE_RETRY_MS);
      await observeRecentError('schedule-gate', { operation: [schedule.id, 'gate_failure_notice'], error, at: now });
    }
    await withScheduleMutation(async (rows, save) => {
      const current = rows.find(row => row.id === schedule.id);
      if (current?.gateFailurePause?.version !== pending.version || current.gateFailurePause.noticeState) return;
      current.gateFailurePause = { ...pending, ...(state ? { noticeState: state } : { retryAt }) };
      await save(rows);
    });
  }
}

export async function materializeDueRecurringSchedulesNow(options = {}) {
  const now = nowIso(options.now);
  const nowMs = Date.parse(now);
  const failureThreshold = options.gateFailurePauseThreshold || DEFAULT_GATE_FAILURE_PAUSE;
  const eventWake = options.wakeReason === 'foreground_idle';
  const checkCause = eventWake ? (options.checkCause || 'foreground_idle') : 'cadence';
  const createScheduledTrigger = options.createScheduledTrigger;
  const countOpenScheduleTriggers = options.countOpenScheduleTriggers || (async () => 0);
  const getScheduleTriggerCounts = options.getScheduleTriggerCounts || (async () => ({
    admittedExecutions: 0,
    pendingAdmissions: 0,
  }));
  const executeGate = options.runGate || runScheduleGate;
  if (typeof createScheduledTrigger !== 'function') throw new Error('createScheduledTrigger is required');
  let materialized = 0;
  let skipped = 0;
  let failed = 0;
  let schedules = await listRecurringSchedules();
  await queueGateFailureNotices(schedules, options.publishGateFailureNotice, now);
  const batchReads = new Map();
  const readRenewal = options.getScheduleRenewalBatch && ((id, batch) => {
    const key = `${id}:${batch}`;
    if (!batchReads.has(key)) batchReads.set(key, options.getScheduleRenewalBatch(id, batch));
    return batchReads.get(key);
  });
  for (let schedule of schedules.filter(entry => entry.lifecycle
      && ['active', 'paused', 'completed'].includes(entry.status))) {
    try {
      const change = (operation, fields) => applyScheduleRenewal(schedule.id, schedule.renewal.version, operation, { now, ...fields });
      if (schedule.enabled && !schedule.renewal.awaitingAt) {
        const counts = schedule.lifetime.maxExecutions ? await getScheduleTriggerCounts(schedule.id) : {};
        const review = lifecycleReview(schedule, nowMs, counts.admittedExecutions);
        if (review.due) {
          schedule = await change('remind', review);
          if (!schedule) continue;
        }
      }
      if (schedule.enabled && schedule.renewal.awaitingAt && !schedule.renewal.expiredAt
          && Date.parse(schedule.renewal.expiresAt) <= nowMs && schedule.lifecycle.class !== 'bounded_wait') {
        schedule = await change('expire');
        if (!schedule) continue;
      }
      if (schedule.enabled && schedule.renewal.degradedAt && !schedule.renewal.escalated && options.publishLifecycleNotice) {
        await options.publishLifecycleNotice(schedule, 'degraded', schedule.renewal.degradedAt);
        await change('escalated');
      }
      if (schedule.renewal.awaitingAt && !schedule.renewal.published && options.publishScheduleRenewal) {
        await options.publishScheduleRenewal(schedule);
        await change('publish');
      }
    } catch (error) {
      await observeRecentError('schedule-gate', { operation: [schedule?.id, 'lifecycle'], error, at: now });
    }
  }
  for (let schedule of schedules.filter(entry => !entry.lifecycle && entry.renewal && ['active', 'paused'].includes(entry.status))) {
    if (schedule.status === 'paused' && (!schedule.renewal.awaitingAt || schedule.renewal.published)) continue;
    if (!readRenewal) continue; // No renewal dependencies: never materialize unmetered work.
    try {
      const batch = await readRenewal(schedule.id, schedule.renewal.batch);
      if (batch.started < SCHEDULE_BATCH_SIZE) continue;
      if (schedule.status === 'active') {
        schedule = await applyScheduleRenewal(schedule.id, schedule.renewal.version, 'pause', { now });
      }
      if (schedule && !batch.open && options.publishScheduleRenewal) {
        await options.publishScheduleRenewal(schedule);
        await applyScheduleRenewal(schedule.id, schedule.renewal.version, 'publish', { now });
      }
    } catch (error) {
      await observeRecentError('schedule-gate', { operation: [schedule?.id, 'renewal'], error, at: now });
    }
  }
  for (const schedule of schedules.filter((entry) => entry.status === 'active' && entry.lifetime?.mode === 'bounded')) {
    const counts = schedule.lifetime.maxExecutions ? await getScheduleTriggerCounts(schedule.id) : {};
    const reserved = schedule.lifecycle && (schedule.lifetime.maxChecks || schedule.lifetime.maxExecutions)
      ? await reservedChildLimits(schedule.id, schedule.lineage?.rootId) : {};
    const reason = lifetimeCompletionReason(schedule, nowMs, counts, reserved);
    if (reason) await completeSchedule(schedule.id, reason, now);
  }
  schedules = await listRecurringSchedules();
  const candidates = schedules.filter((entry) => (
    entry.enabled && entry.nextRunAt && (eventWake
      ? entry.gate.mode === 'script' && entry.wakeOn.includes('foreground_idle')
      : Date.parse(entry.nextRunAt) <= nowMs)
  ));
  for (const candidate of candidates) {
    let occurrenceAt = eventWake ? now : candidate.nextRunAt;
    try {
      const occurrences = eventWake ? { latestAt: now, dueCount: 1, nextRunAt: candidate.nextRunAt }
        : collectDueOccurrences(candidate, nowMs);
      if (!occurrences.latestAt) continue;
      occurrenceAt = occurrences.latestAt;
      if (!candidate.renewal?.degradedAt && candidate.automationPolicy?.minIdleSeconds) {
        const resources = await (options.getResourceSnapshot
          ? options.getResourceSnapshot() : import('./automation-resources.mjs').then(m => m.getAutomationResourceSnapshot()));
        const since = Date.parse(resources?.idleSince || '');
        if (resources?.status !== 'ready' || resources.sessions?.length || !Number.isFinite(since)
          || nowMs - since < candidate.automationPolicy.minIdleSeconds * 1000) {
          // Consume a due fallback once. Leaving it overdue would repeat this
          // resource read every scheduler tick instead of once per hour.
          if (!eventWake) await withScheduleMutation(async (rows, save) => {
            const current = rows.find(s => s.id === candidate.id);
            if (!current?.enabled || JSON.stringify(current) !== JSON.stringify(candidate)) return;
            current.nextRunAt = occurrences.nextRunAt; current.skippedCount += 1;
            current.lastCheckAt = now; current.lastCheckCause = 'cadence';
            current.lastGateMatched = false; current.lastGateReason = 'continuous_idle_not_met'; current.updatedAt = now;
            await save(rows);
          });
          continue;
        }
      }
      const counts = await getScheduleTriggerCounts(candidate.id);
      const reservedExecutions = Number(counts.admittedExecutions || 0) + Number(counts.pendingAdmissions || 0);
      const batch = candidate.renewal && !candidate.lifecycle && readRenewal ? await readRenewal(candidate.id, candidate.renewal.batch) : null;
      const reserved = candidate.lifecycle && (candidate.lifetime.maxChecks || candidate.lifetime.maxExecutions)
        ? await reservedChildLimits(candidate.id, candidate.lineage?.rootId) : {};
      let atExecutionCapacity = candidate.renewal && !candidate.lifecycle
        ? !batch || batch.open > 0 || batch.reserved >= SCHEDULE_BATCH_SIZE
        : candidate.lifetime?.maxExecutions && reservedExecutions + (reserved.maxExecutions || 0) >= candidate.lifetime.maxExecutions;
      const openCount = candidate.renewal?.degradedAt ? 0 : await countOpenScheduleTriggers(candidate.id);
      let gateResult = { trigger: true, reason: '', dedupeKey: '' };
      let gateError = null;
      let gateChecked = false;
      let missingDedupeKey = false;
      if (!atExecutionCapacity && openCount < candidate.maxOpenOccurrences) {
        const cooldownUntil = Date.parse(candidate.lastMatchedAt || '')
          + (candidate.gate?.cooldownSeconds || 0) * 1000;
        if (candidate.gate?.cooldownSeconds && Number.isFinite(cooldownUntil) && nowMs < cooldownUntil) {
          gateResult = { trigger: false, reason: 'cooldown_active', dedupeKey: '' };
        } else {
          try {
            gateChecked = candidate.gate.mode === 'script';
            gateResult = await executeGate(candidate, occurrences.latestAt, { checkCause });
            const terminal = candidate.lifecycle?.terminal && gateResult.terminal;
            if (candidate.gate.requiresDedupeKey && gateResult.trigger && !terminal && !gateResult.dedupeKey?.trim()) {
              missingDedupeKey = true;
              throw Error('Gate declared requiresDedupeKey but returned a match without dedupeKey');
            }
          } catch (error) {
            gateError = error;
          }
        }
      }
      await withScheduleMutation(async (schedules, save) => {
        const index = schedules.findIndex((entry) => entry.id === candidate.id);
        if (index === -1) return;
        const current = schedules[index];
        // A cancelled, edited or already-checked candidate cannot commit a stale gate result.
        if (!current.enabled || !current.nextRunAt || JSON.stringify(current) !== JSON.stringify(candidate)) return;
        const currentOccurrences = eventWake
          ? { latestAt: now, dueCount: 1, nextRunAt: current.nextRunAt }
          : collectDueOccurrences(current, nowMs);
        if (!currentOccurrences.latestAt || currentOccurrences.latestAt !== occurrences.latestAt) return;
        const latestReserved = current.lifecycle && (current.lifetime.maxChecks || current.lifetime.maxExecutions)
          ? await reservedChildLimits(current.id, current.lineage?.rootId) : reserved;
        if (current.lifetime.maxChecks && current.checkCount + (latestReserved.maxChecks || 0) >= current.lifetime.maxChecks
            || current.lifetime.maxExecutions && reservedExecutions + (latestReserved.maxExecutions || 0) >= current.lifetime.maxExecutions) {
          atExecutionCapacity = true;
        }
        if (gateChecked && !gateError && !atExecutionCapacity && openCount < current.maxOpenOccurrences) {
          delete current.gateFailureStreak;
        }
        if (atExecutionCapacity || openCount >= current.maxOpenOccurrences) {
          current.skippedCount += 1;
          skipped += 1;
        } else if (gateError) {
          if (current.renewal?.degradedAt) {
            await notifyDegradedAlert(options.publishLifecycleNotice, current, 'gate_error', occurrences.latestAt);
          }
          await observeRecentError('schedule-gate', { operation: [current.id, occurrences.latestAt], error: gateError, gateTimeoutSeconds:current.gate?.timeoutSeconds,
            at: now, sessionId: current.sourceSessionId, reference: current.id });
          current.checkCount += 1;
          current.gateErrorCount += 1;
          current.lastCheckAt = occurrences.latestAt;
          current.lastGateMatched = false;
          current.lastGateReason = missingDedupeKey ? 'gate_dedupe_key_missing' : 'gate_error';
          current.lastError = gateError.message || 'Gate execution failed';
          current.lastErrorAt = now;
          const firstAt = current.gateFailureStreak?.firstAt || now;
          const count = (current.gateFailureStreak?.count || 0) + 1;
          current.gateFailureStreak = { count, firstAt };
          if (gateChecked && count >= failureThreshold.checks && nowMs - Date.parse(firstAt) >= failureThreshold.spanMs) {
            current.status = 'paused';
            current.enabled = false;
            current.gateFailurePause = { version: renewalVersion(), count, firstAt, pausedAt: now };
          }
          failed += 1;
        } else if (current.lifecycle?.terminal && gateResult.terminal) {
          current.checkCount += 1;
          current.status = 'completed'; current.enabled = false; current.completedAt = now;
          current.lastCheckAt = occurrences.latestAt;
          current.lastGateMatched = false; current.lastGateReason = 'terminal_condition_met';
        } else if (current.renewal?.degradedAt && gateResult.trigger) {
          const signature = gateResult.dedupeKey
            ? createHash('sha256').update(gateResult.dedupeKey).digest('hex') : 'matched';
          await notifyDegradedAlert(options.publishLifecycleNotice, current, signature, occurrences.latestAt);
          current.checkCount += 1; current.matchCount += 1;
          current.lastCheckAt = occurrences.latestAt; current.lastMatchedAt = occurrences.latestAt;
          current.lastGateMatched = true; current.lastGateReason = 'script_alert';
        } else if (!gateResult.trigger) {
          if (current.renewal?.degradedAt) delete current.renewal.lastAlert;
          current.checkCount += 1;
          current.gateSkipCount += 1;
          current.lastCheckAt = occurrences.latestAt;
          current.lastGateMatched = false;
          current.lastGateReason = gateResult.reason || 'condition_not_met';
          current.lastError = '';
          current.lastErrorAt = '';
        } else {
          const dedupeSuffix = gateResult.dedupeKey
            ? `gate:${createHash('sha256').update(gateResult.dedupeKey).digest('hex')}`
            : occurrences.latestAt;
          const createdTrigger = await createScheduledTrigger({
            sourceSessionId: current.sourceSessionId,
            createdByIdentityId: current.createdByIdentityId,
            sessionTemplate: current.sessionTemplate,
            title: current.title,
            text: current.text,
            scheduledAt: occurrences.latestAt,
            tool: current.tool,
            runtimePolicy: current.runtimePolicy,
            model: current.model,
            effort: current.effort,
            thinking: current.thinking,
            automationPolicy: current.automationPolicy,
            scheduleId: current.id,
            occurrenceId: `${current.id}:${dedupeSuffix}`,
            ...(current.renewal ? { renewalBatch: current.renewal.batch } : {}),
            ...(current.lifecycle && current.lifetime.endsAt ? { occurrenceDeadline: current.lifetime.endsAt } : {}),
          });
          current.checkCount += 1;
          current.matchCount += 1;
          if (gateChecked && !gateResult.dedupeKey) current.unkeyedMatchCount += 1;
          current.lastCheckAt = occurrences.latestAt;
          current.lastMatchedAt = occurrences.latestAt;
          current.lastGateMatched = true;
          current.lastGateReason = gateResult.reason || 'condition_met';
          current.lastError = '';
          current.lastErrorAt = '';
          if (createdTrigger?.deduplicated) {
            current.deduplicatedCount += 1;
            current.lastGateReason = gateResult.reason || 'deduplicated';
            skipped += 1;
          } else {
            current.admittedCount += 1;
            current.lastScheduledAt = occurrences.latestAt;
            materialized += 1;
          }
        }
        if (!atExecutionCapacity && openCount < current.maxOpenOccurrences) current.lastCheckCause = checkCause;
        current.missedCount += Math.max(0, occurrences.dueCount - 1);
        current.nextRunAt = current.enabled ? occurrences.nextRunAt : '';
        current.updatedAt = now;
        const completionReason = lifetimeCompletionReason(current, nowMs, counts, latestReserved);
        if (current.enabled && completionReason) {
          current.status = 'completed';
          current.enabled = false;
          current.nextRunAt = '';
          current.completedAt = now;
        }
        schedules[index] = normalizeStoredSchedule(current);
        await save(schedules);
      });
    } catch (error) {
      failed += 1;
      await observeRecentError('schedule-gate', { operation: [candidate.id, occurrenceAt], attempt: 'materialize',
        error, at: now, sessionId: candidate.sourceSessionId, reference: candidate.id });
      await withScheduleMutation(async (schedules, save) => {
        const current = schedules.find((entry) => entry.id === candidate.id);
        if (!current) return;
        current.lastError = error.message || 'Failed to materialize schedule';
        current.lastErrorAt = now;
        current.updatedAt = now;
        await save(schedules);
      });
      console.error(`[recurring-schedules] failed to materialize ${candidate.id}: ${error.message}`);
    }
  }
  return { due: candidates.length, materialized, skipped, failed };
}

export function startRecurringScheduleScheduler(options = {}) {
  if (schedulerTimer) return schedulerTimer;
  const pollMs = Math.max(250, Number.parseInt(options.pollMs || process.env.REMOTELAB_SCHEDULE_POLL_MS, 10) || DEFAULT_POLL_MS);
  let stopped = false, pendingWake = null, resourceDemand = null;
  const tick = (wake = null) => {
    if (stopped) return;
    if (wake) pendingWake = wake;
    if (schedulerTickPromise) return schedulerTickPromise;
    const event = pendingWake; pendingWake = null;
    schedulerTickPromise = materializeDueRecurringSchedulesNow({ ...options,
      ...(event ? { wakeReason: 'foreground_idle', checkCause: event.cause } : {}) })
      .then(async (result) => {
        await ensureResources(false);
        if (result.materialized > 0 && typeof options.onMaterialized === 'function') await options.onMaterialized(result);
        return result;
      })
      .catch(error => console.error(`[recurring-schedules] scheduler tick failed: ${error.message}`))
      .finally(() => {
        schedulerTickPromise = null;
        if (!stopped && pendingWake) void tick();
      });
    return schedulerTickPromise;
  };
  const ensureResources = async (reconsider = true) => {
    const schedules = await listRecurringSchedules();
    if (stopped) return;
    const needed = schedules.some(s => s.enabled && s.wakeOn.includes('foreground_idle'));
    const quietPeriods = [...new Set(schedules.filter(s => s.enabled && s.wakeOn.includes('foreground_idle'))
      .map(s => Math.max(1, s.automationPolicy?.minIdleSeconds || 1) * 1000))];
    if (needed && (reconsider || resourceDemand !== true)) await options.ensureEventResources?.('registration', quietPeriods);
    else if (!needed && resourceDemand !== false) await options.releaseEventResources?.();
    resourceDemand = needed;
  };
  unsubscribeWake = onAutomationWake(event => {
    if (stopped) return;
    if (event.reason === 'foreground_idle') void tick(event);
    else if (event.reason === 'schedule_configuration') {
      void ensureResources().catch(error => console.error(`[recurring-schedules] resource setup failed: ${error.message}`));
    }
  });
  schedulerTimer = setInterval(() => void tick(), pollMs);
  schedulerTimer.unref?.();
  schedulerTimer.stopEvents = () => { stopped = true; pendingWake = null; unsubscribeWake?.(); unsubscribeWake = null; };
  void ensureResources().catch(error => console.error(`[recurring-schedules] resource setup failed: ${error.message}`));
  void tick();
  return schedulerTimer;
}

export function stopRecurringScheduleScheduler() {
  if (!schedulerTimer) return false;
  schedulerTimer.stopEvents?.();
  clearInterval(schedulerTimer);
  schedulerTimer = null;
  return true;
}
