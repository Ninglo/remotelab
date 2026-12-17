import { protectTriggerSessions } from '../lib/session-activity.mjs';
import { createHash } from 'node:crypto';
import { normalizeLifecycle } from '../lib/automation-lifecycle.mjs';
import { automationParentDeadline, resolveAutomationParent, reserveAutomationChild, automationParentAllowsDelivery } from './automation-lineage.mjs';
import { automationDeliveryOptions } from './automation-delivery.mjs';
import { buildAutomationAttribution } from '../lib/automation-attribution.mjs';
import { prepareAutomationHomeRun } from './automation-home.mjs';
import { normalizeAutomationPolicy } from '../lib/automation-execution-policy.mjs';
import { normalizeScheduledSessionTemplate as normalizeSessionTemplate, scheduledSessionIdentity } from '../lib/scheduled-session.mjs';
import { scheduledRuntimeIntent, patchScheduledRuntime } from '../lib/scheduled-runtime-policy.mjs';
import { getAutoRuntimeSelection } from '../lib/runtime-selection.mjs';
import { completeRuntimeProfile, normalizeRuntimeProfile, resolveRuntimeProfile, runtimeProfileFromUiSelection } from '../lib/runtime-profile.mjs';
import { getModelsForTool } from './models.mjs';
import { randomBytes } from 'crypto';

import { CHAT_TRIGGERS_FILE } from '../lib/config.mjs';
import { observeRecentError } from '../lib/recent-errors.mjs';
import { appendEvent } from './history.mjs';
import { statusEvent } from './normalizer.mjs';
import { createSerialTaskQueue, statOrNull } from './fs-utils.mjs';
import { readRecord, writeDurableJson } from '../lib/durable-records.mjs';
import {
  createSession,
  getSession,
  listSessions,
  submitHttpMessage,
  updateSessionInitiatorIdentity,
} from './session-manager.mjs';
import { findSessionConversation, updateSessionConversation, resolveSessionDeliveryPlan } from './session-conversations.mjs';
import { refineConversation, sameConversation } from '../lib/conversation-target.mjs';
import { requests } from './requests.mjs';
import { getRun, isTerminalRunState, requestRunCancel, readScheduledAgentStart } from './runs.mjs';

const DEFAULT_TRIGGER_POLL_MS = 15000;
const MIN_TRIGGER_POLL_MS = 250;
const DELIVERY_CLAIM_TIMEOUT_MS = 2 * 60 * 1000;
const MAX_DELIVERY_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000];
const TRIGGER_STATUS_PENDING = 'pending';
const TRIGGER_STATUS_PAUSED = 'paused';
const TRIGGER_STATUS_DELIVERING = 'delivering';
const TRIGGER_STATUS_DELIVERED = 'delivered';
const TRIGGER_STATUS_FAILED = 'failed';
const TRIGGER_STATUS_CANCELLED = 'cancelled';
const TRIGGER_TYPE_AT_TIME = 'at_time';
const TRIGGER_ACTION_SESSION_MESSAGE = 'session_message';

let triggersCache = null;
let triggersCacheMtimeMs = 0;
let triggerSchedulerTimer = null;
let triggerTickPromise = null;

const triggerMutationQueue = createSerialTaskQueue();

function nowIso() {
  return new Date().toISOString();
}

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeBoolean(value, fallback = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
    if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  }
  return fallback;
}

function normalizeTaskAlerts(value) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const mode = trimString(raw.mode).toLowerCase() || 'remotelab';
  if (!['none', 'remotelab'].includes(mode)) {
    throw new Error('alerts.mode must be none or remotelab');
  }
  const on = Array.isArray(raw.on)
    ? [...new Set(raw.on.map((entry) => trimString(entry).toLowerCase()).filter((entry) => (
      ['gate_error', 'execution_failure', 'completed'].includes(entry)
    )))]
    : ['execution_failure'];
  return { mode, on };
}

function validTriggerId(value) {
  return /^trg_[a-f0-9]{24}$/.test(trimString(value));
}

function createTriggerId() {
  return `trg_${randomBytes(12).toString('hex')}`;
}

function buildTriggerRequestId(triggerId) {
  return `trigger:${triggerId}`;
}

function normalizeTimestamp(value) {
  const normalized = trimString(value);
  if (!normalized) return '';
  const parsed = Date.parse(normalized);
  if (!Number.isFinite(parsed)) return '';
  return new Date(parsed).toISOString();
}

function requireTimestamp(value, fieldName) {
  const normalized = normalizeTimestamp(value);
  if (!normalized) {
    throw new Error(`${fieldName} must be a valid timestamp`);
  }
  return normalized;
}


function normalizeTriggerStatus(value, fallback = TRIGGER_STATUS_PENDING) {
  const normalized = trimString(value).toLowerCase();
  if ([
    TRIGGER_STATUS_PENDING,
    TRIGGER_STATUS_PAUSED,
    TRIGGER_STATUS_DELIVERING,
    TRIGGER_STATUS_DELIVERED,
    TRIGGER_STATUS_FAILED,
    TRIGGER_STATUS_CANCELLED,
  ].includes(normalized)) {
    return normalized;
  }
  return fallback;
}

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function resolveTriggerPollMs(value = process.env.REMOTELAB_TRIGGER_POLL_MS) {
  return Math.max(MIN_TRIGGER_POLL_MS, parsePositiveInteger(value, DEFAULT_TRIGGER_POLL_MS));
}

function normalizeStoredTrigger(value) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const scheduledAt = normalizeTimestamp(raw.scheduledAt);
  const legacySessionId = trimString(raw.sessionId);
  const sourceSessionId = trimString(raw.sourceSessionId)
    || (!raw.sessionTemplate ? legacySessionId : '');
  const executionSessionId = trimString(raw.executionSessionId)
    || (raw.sessionTemplate ? legacySessionId : '');
  const sessionTemplate = normalizeSessionTemplate(raw.sessionTemplate, raw.tool, raw);
  const text = trimString(raw.text);
  const status = normalizeTriggerStatus(raw.status, TRIGGER_STATUS_PENDING);
  if (!scheduledAt || !text || (!sessionTemplate && ![
    TRIGGER_STATUS_DELIVERED,
    TRIGGER_STATUS_FAILED,
    TRIGGER_STATUS_CANCELLED,
  ].includes(status))) {
    return null;
  }

  const enabled = [TRIGGER_STATUS_PAUSED, TRIGGER_STATUS_DELIVERED, TRIGGER_STATUS_CANCELLED].includes(status)
    ? false
    : normalizeBoolean(raw.enabled, true);
  const createdAt = normalizeTimestamp(raw.createdAt) || nowIso();
  const updatedAt = normalizeTimestamp(raw.updatedAt) || createdAt;
  const id = validTriggerId(raw.id) ? raw.id : createTriggerId();
  const requestId = trimString(raw.requestId) || buildTriggerRequestId(id);

  return {
    id,
    triggerType: TRIGGER_TYPE_AT_TIME,
    actionType: TRIGGER_ACTION_SESSION_MESSAGE,
    status,
    enabled,
    title: trimString(raw.title),
    sourceSessionId,
    createdByIdentityId: trimString(raw.createdByIdentityId),
    sessionTemplate,
    scheduledAt,
    text,
    ...scheduledRuntimeIntent(raw),
    ...(raw.executionRuntime ? { executionRuntime: { ...normalizeRuntimeProfile(raw.executionRuntime), thinking: raw.executionRuntime.thinking === true } } : {}),
    alerts: normalizeTaskAlerts(raw.alerts),
    requestId,
    createdAt,
    updatedAt,
    claimedAt: normalizeTimestamp(raw.claimedAt),
    lastAttemptAt: normalizeTimestamp(raw.lastAttemptAt),
    nextAttemptAt: normalizeTimestamp(raw.nextAttemptAt),
    deliveredAt: normalizeTimestamp(raw.deliveredAt),
    lastErrorAt: normalizeTimestamp(raw.lastErrorAt),
    lastError: trimString(raw.lastError),
    deliveryAttempts: Math.max(0, parsePositiveInteger(raw.deliveryAttempts, 0)),
    runId: trimString(raw.runId),
    deliveryMode: trimString(raw.deliveryMode),
    automationPolicy: normalizeAutomationPolicy(raw.automationPolicy),
    scheduleId: trimString(raw.scheduleId),
    ...(Number.isSafeInteger(raw.renewalBatch) && raw.renewalBatch > 0 ? { renewalBatch: raw.renewalBatch } : {}),
    ...(raw.lifecycle ? { lifecycle: raw.lifecycle, lifetime: raw.lifetime, renewal: raw.renewal } : {}),
    ...(raw.lineage ? { lineage: raw.lineage } : {}),
    ...(raw.occurrenceDeadline ? { occurrenceDeadline: raw.occurrenceDeadline } : {}),
    occurrenceId: trimString(raw.occurrenceId),
    executionSessionId,
  };
}

function normalizeStoredTriggers(entries) {
  const list = [];
  let changed = false;
  for (const entry of Array.isArray(entries) ? entries : []) {
    const normalized = normalizeStoredTrigger(entry);
    if (!normalized) {
      changed = true;
      continue;
    }
    if (JSON.stringify(normalized) !== JSON.stringify(entry)) {
      changed = true;
    }
    list.push(normalized);
  }
  return { list, changed };
}

async function saveTriggersUnlocked(triggers) {
  try {
    await writeDurableJson(CHAT_TRIGGERS_FILE, triggers);
  } catch (error) {
    triggersCache = null;
    throw error;
  }
  triggersCache = triggers;
  protectTriggerSessions(triggersCache.filter(task => [TRIGGER_STATUS_PENDING, TRIGGER_STATUS_DELIVERING].includes(task.status)));
  const stats = await statOrNull(CHAT_TRIGGERS_FILE);
  triggersCacheMtimeMs = stats?.mtimeMs || Date.now();
}

async function loadTriggers() {
  const stats = await statOrNull(CHAT_TRIGGERS_FILE);
  const mtimeMs = stats?.mtimeMs || 0;
  if (triggersCache && triggersCacheMtimeMs === mtimeMs) {
    return triggersCache;
  }

  const parsed = await readRecord(CHAT_TRIGGERS_FILE) ?? [];
  if (!Array.isArray(parsed)) throw new Error('Invalid trigger registry');
  const normalized = normalizeStoredTriggers(parsed);
  triggersCache = normalized.list;
  protectTriggerSessions(triggersCache.filter(task => [TRIGGER_STATUS_PENDING, TRIGGER_STATUS_DELIVERING].includes(task.status)));
  if (normalized.changed) {
    await saveTriggersUnlocked(triggersCache);
  } else {
    triggersCacheMtimeMs = mtimeMs;
  }
  return triggersCache;
}

async function withTriggerMutation(mutator) {
  return triggerMutationQueue(async () => {
    const triggers = await loadTriggers();
    return mutator(triggers, saveTriggersUnlocked);
  });
}

function cloneTrigger(trigger) {
  return trigger ? JSON.parse(JSON.stringify(trigger)) : null;
}

function sortTriggers(triggers) {
  return [...(Array.isArray(triggers) ? triggers : [])].sort((left, right) => {
    const leftState = left?.status === TRIGGER_STATUS_PENDING ? 0 : 1;
    const rightState = right?.status === TRIGGER_STATUS_PENDING ? 0 : 1;
    if (leftState !== rightState) return leftState - rightState;
    const leftTime = Date.parse(left?.scheduledAt || left?.updatedAt || left?.createdAt || 0) || 0;
    const rightTime = Date.parse(right?.scheduledAt || right?.updatedAt || right?.createdAt || 0) || 0;
    if (leftTime !== rightTime) return leftTime - rightTime;
    return String(left?.id || '').localeCompare(String(right?.id || ''));
  });
}

function isClaimStale(trigger, nowMs = Date.now()) {
  if (trigger?.status !== TRIGGER_STATUS_DELIVERING) return false;
  const claimedAtMs = Date.parse(trigger?.claimedAt || '');
  if (!Number.isFinite(claimedAtMs)) return true;
  return (nowMs - claimedAtMs) >= DELIVERY_CLAIM_TIMEOUT_MS;
}

function isDueTrigger(trigger, nowMs = Date.now()) {
  if (!trigger?.enabled) return false;
  if (trigger?.triggerType !== TRIGGER_TYPE_AT_TIME) return false;
  if (trigger?.actionType !== TRIGGER_ACTION_SESSION_MESSAGE) return false;
  if (![TRIGGER_STATUS_PENDING, TRIGGER_STATUS_DELIVERING].includes(trigger?.status)) return false;
  if (trigger?.status === TRIGGER_STATUS_DELIVERING && !isClaimStale(trigger, nowMs)) return false;
  const scheduledAtMs = Date.parse(trigger?.scheduledAt || '');
  if (!Number.isFinite(scheduledAtMs) || scheduledAtMs > nowMs) return false;
  const nextAttemptAtMs = Date.parse(trigger?.nextAttemptAt || '');
  if (Number.isFinite(nextAttemptAtMs) && nextAttemptAtMs > nowMs) return false;
  return true;
}

function isTriggerTerminal(trigger) {
  return [TRIGGER_STATUS_DELIVERED, TRIGGER_STATUS_FAILED, TRIGGER_STATUS_CANCELLED].includes(trigger?.status);
}

function buildTriggerStatusText(trigger, { queued = false } = {}) {
  if (trigger?.deliveryMode === 'access_denied') return `scheduled trigger blocked by access check: ${trigger.title || trigger.id}`;
  const prefix = queued ? 'scheduled trigger queued' : 'scheduled trigger fired';
  const title = trimString(trigger?.title);
  return title ? `${prefix}: ${title}` : `${prefix}: ${trigger?.id || 'unknown trigger'}`;
}

function resolveRetryDelayMs(attempts) {
  const index = Math.max(0, Math.min(RETRY_DELAYS_MS.length - 1, attempts - 1));
  return RETRY_DELAYS_MS[index] || RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
}

function isPermanentTriggerError(error) {
  return error?.code === 'SESSION_NOT_FOUND';
}

async function getExecutionSession(sessionId) {
  const normalizedSessionId = trimString(sessionId);
  if (!normalizedSessionId) {
    throw new Error('sessionId is required');
  }
  const session = await getSession(normalizedSessionId);
  if (!session) {
    const error = new Error('Session not found');
    error.code = 'SESSION_NOT_FOUND';
    throw error;
  }
  return session;
}

function resetTriggerDeliveryState(trigger) {
  delete trigger.claimedAt;
  delete trigger.deliveredAt;
  delete trigger.lastError;
  delete trigger.lastErrorAt;
  delete trigger.nextAttemptAt;
  delete trigger.runId;
  delete trigger.deliveryMode;
  trigger.deliveryAttempts = 0;
}

export async function listTriggers(options = {}) {
  const triggers = await loadTriggers();
  const normalizedSessionId = trimString(options.sessionId);
  const normalizedScheduleId = trimString(options.scheduleId);
  const filtered = triggers.filter((trigger) => (
    (!options.pendingOnly || [TRIGGER_STATUS_PENDING, TRIGGER_STATUS_DELIVERING].includes(trigger.status))
    && (!normalizedSessionId || trigger.sourceSessionId === normalizedSessionId
      || trigger.executionSessionId === normalizedSessionId)
    && (!normalizedScheduleId || trigger.scheduleId === normalizedScheduleId)
  ));
  return sortTriggers(filtered).map(cloneTrigger);
}

export async function getTrigger(triggerId) {
  const normalizedTriggerId = trimString(triggerId);
  if (!normalizedTriggerId) return null;
  const triggers = await loadTriggers();
  return cloneTrigger(triggers.find((trigger) => trigger.id === normalizedTriggerId) || null);
}

export async function createTrigger(input = {}, options = {}) {
  const sourceSessionId = trimString(input.sourceSessionId);
  const sessionTemplate = normalizeSessionTemplate(input.sessionTemplate, input.tool, input);
  if (!sessionTemplate) {
    throw new Error('sessionTemplate with folder and tool is required');
  }
  const scheduledAt = requireTimestamp(input.scheduledAt, 'scheduledAt');
  const text = trimString(input.text);
  if (!text) {
    throw new Error('text is required');
  }

  if (options.id && !validTriggerId(options.id)) throw new Error('Invalid trigger creation identity');
  const id = options.id || createTriggerId();
  const createdAt = nowIso();
  const parent = Object.hasOwn(options, 'parent') ? options.parent : (!options.scheduled && options.admit
    ? await resolveAutomationParent(await getSession(input.originSessionId || sourceSessionId), input.originRequestId || input.sourceRequestId,
      { service: options.service }) : null);
  if (parent && !parent.lifecycle) throw Error('Automation parent has no continuation budget configured');
  const lifecycleInput = !input.lifecycle && parent ? { ...input,
    lifecycle: { owner: parent.lifecycle.owner, class: 'bounded_wait', agentWake: 'at_time' },
    lifetime: { ...input.lifetime, endsAt: input.lifetime?.endsAt ?? automationParentDeadline(parent) ?? undefined },
  } : input;
  const config = lifecycleInput.lifecycle
    ? normalizeLifecycle(lifecycleInput, { now: options.lifecycleNow ?? Date.parse(createdAt), oneTime: true }) : null;
  const lineage = parent ? await reserveAutomationChild(parent, id, { ...config, scheduledAt }, { oneTime: true }) : null;
  const enabled = options.paused === true ? false : normalizeBoolean(input.enabled, true);
  const trigger = {
    id,
    triggerType: TRIGGER_TYPE_AT_TIME,
    actionType: TRIGGER_ACTION_SESSION_MESSAGE,
    status: options.paused === true ? TRIGGER_STATUS_PAUSED : enabled ? TRIGGER_STATUS_PENDING : TRIGGER_STATUS_CANCELLED,
    enabled,
    title: trimString(input.title),
    sourceSessionId,
    createdByIdentityId: trimString(input.createdByIdentityId),
    sessionTemplate,
    scheduledAt,
    text,
    ...scheduledRuntimeIntent(input),
    alerts: normalizeTaskAlerts(input.alerts),
    requestId: buildTriggerRequestId(id),
    createdAt,
    updatedAt: createdAt,
    deliveryAttempts: 0,
    automationPolicy: normalizeAutomationPolicy(input.automationPolicy),
    scheduleId: trimString(input.scheduleId),
    ...(options.scheduled && input.renewalBatch ? { renewalBatch: input.renewalBatch } : {}),
    ...(config ? { lifecycle: config.lifecycle, lifetime: config.lifetime,
      renewal: { version: createHash('sha256').update(id).digest('hex').slice(0, 24), startedAt: createdAt } } : {}),
    ...(lineage ? { lineage } : {}),
    ...(options.scheduled && input.occurrenceDeadline ? { occurrenceDeadline: input.occurrenceDeadline } : {}),
    occurrenceId: trimString(input.occurrenceId),
    executionSessionId: '',
  };

  let createdTrigger = trigger;
  let deduplicated = false;
  await withTriggerMutation(async (triggers, saveTriggers) => {
    if (options.id) {
      const existing = triggers.find(entry => entry.id === id);
      if (existing) { createdTrigger = existing; deduplicated = true; return; }
    }
    if (trigger.occurrenceId) {
      const existing = triggers.find((entry) => entry.occurrenceId === trigger.occurrenceId);
      if (existing) {
        createdTrigger = existing;
        deduplicated = true;
        return;
      }
    }
    triggers.push(trigger);
    await saveTriggers(triggers);
  });
  return {
    ...cloneTrigger(createdTrigger),
    ...(deduplicated ? { deduplicated: true } : {}),
  };
}

export async function createScheduledTrigger(input = {}) {
  return createTrigger(input, { scheduled: true });
}

// A materialized trigger reserves a slot until its native Request settles.
// A queued Request or a failed preflight never consumes a started slot.
export async function getScheduleRenewalBatch(scheduleId, batch) {
  const entries = await withTriggerMutation(async triggers => triggers
    .filter(trigger => trigger.scheduleId === scheduleId && trigger.renewalBatch === batch).map(cloneTrigger));
  const executions = [];
  let open = 0;
  for (const trigger of entries) {
    if (trigger.deliveryMode === 'access_denied' || trigger.status === TRIGGER_STATUS_CANCELLED) continue;
    if (!isTriggerTerminal(trigger)) { open++; continue; }
    if (trigger.status !== TRIGGER_STATUS_DELIVERED) continue;
    const receipt = await requests.byRequest(trigger.executionSessionId, trigger.requestId);
    const runId = receipt?.nativeDispatchRunId || trigger.runId;
    const run = runId ? await getRun(runId) : null;
    // Accepting a Request is not a start. A missing receipt is not proof that
    // an admitted execution ended; keep its reservation rather than overrun.
    const settled = receipt ? Boolean(receipt.result) : run && isTerminalRunState(run.state);
    if (!settled) open++;
    const start = runId ? await readScheduledAgentStart(runId) : null;
    if (!start) continue;
    executions.push({ runId, startedAt: start.at,
      state: receipt?.result?.state || run?.state || 'failed', completedAt: run?.completedAt || receipt?.settledAt });
  }
  executions.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
  return { started: executions.length, open, reserved: executions.length + open, executions };
}

export async function getLifecycleReviewEvidence(scheduleId, since, until) {
  const entries = (await loadTriggers()).filter(t => (t.scheduleId === scheduleId || t.id === scheduleId)
    && t.createdAt >= since && t.createdAt <= until);
  const runIds = new Set();
  let startUnknown = 0, novelty = 0, noveltyKnown = 0;
  for (const trigger of entries) {
    if (trigger.status !== TRIGGER_STATUS_DELIVERED || trigger.deliveryMode === 'access_denied') continue;
    const receipt = await requests.byRequest(trigger.executionSessionId, trigger.requestId);
    const runId = receipt?.nativeDispatchRunId || trigger.runId;
    if (!runId || !await readScheduledAgentStart(runId)) { startUnknown++; continue; }
    if (runIds.has(runId)) continue;
    runIds.add(runId);
    const newConclusion = receipt?.result?.automationEvidence?.newConclusion;
    if (typeof newConclusion === 'boolean') { noveltyKnown++; if (newConclusion) novelty++; }
  }
  const executions = entries.filter(t => t.deliveryAttempts > 0 || [TRIGGER_STATUS_DELIVERED, TRIGGER_STATUS_FAILED].includes(t.status)).length;
  return { executions, started: runIds.size, startUnknown, runIds: [...runIds],
    novelty: noveltyKnown && noveltyKnown === runIds.size ? novelty : null, handled: null };
}

export async function countOpenScheduleTriggers(scheduleId) {
  const normalizedScheduleId = trimString(scheduleId);
  if (!normalizedScheduleId) return 0;
  const triggers = await loadTriggers();
  const candidates = triggers.filter((trigger) => trigger.scheduleId === normalizedScheduleId);
  let open = candidates.filter((trigger) => !isTriggerTerminal(trigger)).length;
  for (const trigger of candidates) {
    if (trigger.status !== TRIGGER_STATUS_DELIVERED || !trimString(trigger.runId)) continue;
    const run = await getRun(trigger.runId);
    if (run && !isTerminalRunState(run.state)) open += 1;
  }
  return open;
}

export async function getScheduleTriggerCounts(scheduleId) {
  const normalizedScheduleId = trimString(scheduleId);
  if (!normalizedScheduleId) {
    return { admittedExecutions: 0, pendingAdmissions: 0, failedExecutions: 0, cancelledExecutions: 0 };
  }
  const triggers = (await loadTriggers()).filter((trigger) => trigger.scheduleId === normalizedScheduleId);
  return {
    admittedExecutions: triggers.filter((trigger) => trigger.status === TRIGGER_STATUS_DELIVERED).length,
    pendingAdmissions: triggers.filter((trigger) => [TRIGGER_STATUS_PENDING, TRIGGER_STATUS_DELIVERING].includes(trigger.status)).length,
    failedExecutions: triggers.filter((trigger) => trigger.status === TRIGGER_STATUS_FAILED).length,
    cancelledExecutions: triggers.filter((trigger) => trigger.status === TRIGGER_STATUS_CANCELLED).length,
  };
}

export async function cancelScheduleTriggers(scheduleId, options = {}) {
  const normalizedScheduleId = trimString(scheduleId);
  if (!normalizedScheduleId) return { cancelledPending: 0, cancelledActive: 0 };
  let cancelledPending = 0;
  let activeRunIds = [];
  await withTriggerMutation(async (triggers, saveTriggers) => {
    const updatedAt = nowIso();
    activeRunIds = triggers
      .filter((trigger) => trigger.scheduleId === normalizedScheduleId && trimString(trigger.runId))
      .map((trigger) => trigger.runId);
    for (const trigger of triggers) {
      if (trigger.scheduleId !== normalizedScheduleId) continue;
      if (![TRIGGER_STATUS_PENDING, TRIGGER_STATUS_DELIVERING].includes(trigger.status)) continue;
      trigger.status = TRIGGER_STATUS_CANCELLED;
      trigger.enabled = false;
      trigger.claimedAt = '';
      trigger.nextAttemptAt = '';
      trigger.updatedAt = updatedAt;
      cancelledPending += 1;
    }
    if (cancelledPending > 0) await saveTriggers(triggers);
  });

  let cancelledActive = 0;
  if (options.includeActive === true) {
    for (const runId of new Set(activeRunIds)) {
      const run = await getRun(runId);
      if (!run || isTerminalRunState(run.state)) continue;
      if (await requestRunCancel(runId)) cancelledActive += 1;
    }
  }
  return { cancelledPending, cancelledActive };
}

// Stop one pending/admitting occurrence atomically with admission. Preserve an
// admitted Run's historical receipt and cancel that Run through its owner.
export async function stopTriggerExecution(triggerId) {
  let runId = '', found = false;
  await withTriggerMutation(async (triggers, saveTriggers) => {
    const trigger = triggers.find(entry => entry.id === triggerId);
    if (!trigger) return;
    found = true; runId = trigger.runId || '';
    if (trigger.status !== TRIGGER_STATUS_DELIVERED) {
      trigger.status = TRIGGER_STATUS_CANCELLED; trigger.enabled = false;
      trigger.claimedAt = ''; trigger.nextAttemptAt = ''; trigger.updatedAt = nowIso();
      await saveTriggers(triggers);
    }
  });
  if (!found) throw new Error('Trigger not found');
  const run = runId ? await getRun(runId) : null;
  return { cancelledActive: run && !isTerminalRunState(run.state) && await requestRunCancel(runId) ? 1 : 0 };
}

export async function updateTrigger(triggerId, patch = {}, options = {}) {
  const normalizedTriggerId = trimString(triggerId);
  if (!normalizedTriggerId) return null;

  for (const field of ['sessionId', 'sourceSessionId', 'sessionTemplate', 'executionSessionId', 'createdByIdentityId', 'conversation', 'sourceDelivery']) {
    if (Object.prototype.hasOwnProperty.call(patch, field)) {
      throw new Error('Trigger execution routing is immutable; create a new trigger instead');
    }
  }

  const hasRequestedStatus = Object.prototype.hasOwnProperty.call(patch, 'status');
  const requestedStatus = hasRequestedStatus
    ? trimString(patch.status).toLowerCase()
    : '';
  if (hasRequestedStatus && ![TRIGGER_STATUS_PENDING, TRIGGER_STATUS_PAUSED, TRIGGER_STATUS_CANCELLED].includes(requestedStatus)) {
    throw new Error('status must be pending, paused, or cancelled');
  }
  if (hasRequestedStatus && Object.prototype.hasOwnProperty.call(patch, 'enabled')
      && patch.enabled !== (requestedStatus === TRIGGER_STATUS_PENDING)) {
    throw new Error('enabled conflicts with status');
  }

  let updatedTrigger = null;
  await withTriggerMutation(async (triggers, saveTriggers) => {
    const index = triggers.findIndex((trigger) => trigger.id === normalizedTriggerId);
    if (index === -1) {
      updatedTrigger = null;
      return;
    }

    const current = triggers[index];
    if (current.renewalBatch) throw new Error('Manage this occurrence through its parent schedule');
    options.validateCurrent?.(current);
    if ((requestedStatus === TRIGGER_STATUS_PENDING || patch.enabled === true)
        && [current.lineage?.endsAt, current.lifetime?.endsAt].some(at => Date.parse(at) <= Date.now())) {
      throw Error('The automation deadline has passed');
    }
    if (current.status === TRIGGER_STATUS_DELIVERING && !isClaimStale(current)) {
      throw new Error('Trigger is currently delivering');
    }

    const affectsDelivery = [
      'scheduledAt',
      'runtimePolicy',
      'text',
      'tool',
      'model',
      'effort',
      'thinking',
      'enabled',
      'status',
    ].some((key) => Object.prototype.hasOwnProperty.call(patch, key));

    if (current.status === TRIGGER_STATUS_DELIVERED && affectsDelivery) {
      throw new Error('Delivered triggers cannot be modified; create a new trigger instead');
    }

    const next = { ...current };
    let changed = false;
    // Only the confirmation receipt path may bind an as-yet unadmitted fixed
    // execution. Public PATCH routing remains immutable.
    if (options.confirmedConversation) {
      if (current.status !== TRIGGER_STATUS_PAUSED || current.sessionTemplate?.reuse !== 'fixed_session'
        || current.sessionTemplate.conversation) throw new Error('Only an unbound paused trigger can receive its confirmation topic');
      next.sessionTemplate = normalizeSessionTemplate({ ...current.sessionTemplate, conversation: options.confirmedConversation }, current.tool);
      changed = true;
    }
    const runtimePatch = patchScheduledRuntime(current, patch);
    if (Object.keys(runtimePatch).length) {
      Object.assign(next, runtimePatch);
      delete next.executionRuntime;
      changed = true;
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'title')) {
      const title = trimString(patch.title);
      if (title !== current.title) {
        next.title = title;
        changed = true;
      }
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'scheduledAt')) {
      const scheduledAt = requireTimestamp(patch.scheduledAt, 'scheduledAt');
      const deadline = current.lineage?.endsAt || current.lifetime?.endsAt;
      if (deadline && Date.parse(scheduledAt) >= Date.parse(deadline)) throw Error('scheduledAt exceeds the automation deadline');
      if (scheduledAt !== current.scheduledAt) {
        next.scheduledAt = scheduledAt;
        changed = true;
      }
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'text')) {
      const text = trimString(patch.text);
      if (!text) {
        throw new Error('text is required');
      }
      if (text !== current.text) {
        next.text = text;
        changed = true;
      }
    }

    let nextEnabled = current.enabled;
    if (requestedStatus) {
      if (requestedStatus === TRIGGER_STATUS_PENDING && current.status === TRIGGER_STATUS_CANCELLED) {
        throw new Error('Cancelled triggers cannot be resumed');
      }
      if (requestedStatus === TRIGGER_STATUS_PENDING && ![
        TRIGGER_STATUS_PAUSED,
        TRIGGER_STATUS_FAILED,
        TRIGGER_STATUS_PENDING,
      ].includes(current.status)) {
        throw new Error(`Trigger cannot be resumed from ${current.status}`);
      }
      next.status = requestedStatus;
      nextEnabled = requestedStatus === TRIGGER_STATUS_PENDING;
      next.enabled = nextEnabled;
      changed = requestedStatus !== current.status || nextEnabled !== current.enabled || changed;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'enabled')) {
      if (typeof patch.enabled !== 'boolean') {
        throw new Error('enabled must be a boolean');
      }
      nextEnabled = patch.enabled;
      if (nextEnabled !== current.enabled) {
        next.enabled = nextEnabled;
        changed = true;
      }
    }

    if (!changed) {
      updatedTrigger = cloneTrigger(current);
      return;
    }

    if (affectsDelivery) {
      if (requestedStatus) {
        next.status = requestedStatus;
      } else if (!nextEnabled) {
        next.status = TRIGGER_STATUS_CANCELLED;
      } else if (current.status === TRIGGER_STATUS_FAILED || current.status === TRIGGER_STATUS_CANCELLED || current.status === TRIGGER_STATUS_DELIVERING) {
        next.status = TRIGGER_STATUS_PENDING;
      }
      if (!isTriggerTerminal(current) || next.status === TRIGGER_STATUS_PENDING || next.status === TRIGGER_STATUS_CANCELLED) {
        resetTriggerDeliveryState(next);
      }
    }

    next.updatedAt = nowIso();
    triggers[index] = next;
    await saveTriggers(triggers);
    updatedTrigger = cloneTrigger(next);
  });

  return updatedTrigger;
}

export async function deleteTrigger(triggerId) {
  const normalizedTriggerId = trimString(triggerId);
  if (!normalizedTriggerId) return null;

  let deletedTrigger = null;
  await withTriggerMutation(async (triggers, saveTriggers) => {
    const index = triggers.findIndex((trigger) => trigger.id === normalizedTriggerId);
    if (index === -1) {
      deletedTrigger = null;
      return;
    }
    if (triggers[index].renewalBatch) throw new Error('Managed occurrence history cannot be deleted');
    deletedTrigger = cloneTrigger(triggers[index]);
    triggers.splice(index, 1);
    await saveTriggers(triggers);
  });

  return deletedTrigger;
}

async function claimTriggerForDelivery(triggerId) {
  const normalizedTriggerId = trimString(triggerId);
  if (!normalizedTriggerId) return null;
  const claimAt = nowIso();
  const claimAtMs = Date.parse(claimAt);

  let claimedTrigger = null;
  await withTriggerMutation(async (triggers, saveTriggers) => {
    const index = triggers.findIndex((trigger) => trigger.id === normalizedTriggerId);
    if (index === -1) return;
    const current = triggers[index];
    if (!isDueTrigger(current, claimAtMs)) return;
    const next = {
      ...current,
      status: TRIGGER_STATUS_DELIVERING,
      claimedAt: claimAt,
      lastAttemptAt: claimAt,
      nextAttemptAt: '',
      deliveryAttempts: Math.max(0, Number(current.deliveryAttempts) || 0) + 1,
      updatedAt: claimAt,
    };
    triggers[index] = next;
    await saveTriggers(triggers);
    claimedTrigger = cloneTrigger(next);
  });

  return claimedTrigger;
}

async function markTriggerDeliveryFailure(triggerId, error, attemptCount = 1) {
  const normalizedTriggerId = trimString(triggerId);
  if (!normalizedTriggerId) return null;
  const failedAt = nowIso();
  const exhausted = isPermanentTriggerError(error) || attemptCount >= MAX_DELIVERY_ATTEMPTS;
  const retryDelayMs = resolveRetryDelayMs(attemptCount);

  let updatedTrigger = null;
  await withTriggerMutation(async (triggers, saveTriggers) => {
    const index = triggers.findIndex((trigger) => trigger.id === normalizedTriggerId);
    if (index === -1) return;
    const current = triggers[index];
    if (current.status !== TRIGGER_STATUS_DELIVERING) return;
    const next = {
      ...current,
      status: exhausted ? TRIGGER_STATUS_FAILED : TRIGGER_STATUS_PENDING,
      enabled: exhausted ? false : current.enabled,
      claimedAt: '',
      updatedAt: failedAt,
      lastError: trimString(error?.message) || 'Trigger delivery failed',
      lastErrorAt: failedAt,
      nextAttemptAt: exhausted ? '' : new Date(Date.now() + retryDelayMs).toISOString(),
    };
    triggers[index] = next;
    await saveTriggers(triggers);
    updatedTrigger = cloneTrigger(next);
  });

  if (updatedTrigger) await observeRecentError('schedule-gate', { operation: normalizedTriggerId, attempt: attemptCount,
    error, at: failedAt, sessionId: updatedTrigger.sourceSessionId, reference: normalizedTriggerId });
  return updatedTrigger;
}

async function releaseTriggerForBusy(triggerId) {
  const normalizedTriggerId = trimString(triggerId);
  if (!normalizedTriggerId) return null;
  const releasedAt = nowIso();
  let updatedTrigger = null;
  await withTriggerMutation(async (triggers, saveTriggers) => {
    const index = triggers.findIndex((trigger) => trigger.id === normalizedTriggerId);
    if (index === -1) return;
    const current = triggers[index];
    if (current.status !== TRIGGER_STATUS_DELIVERING) return;
    const next = {
      ...current,
      status: TRIGGER_STATUS_PENDING,
      claimedAt: '',
      lastAttemptAt: '',
      nextAttemptAt: new Date(Date.now() + 1000).toISOString(),
      deliveryAttempts: Math.max(0, Number(current.deliveryAttempts) || 0) - 1,
      deliveryMode: 'waiting_for_session',
      updatedAt: releasedAt,
    };
    triggers[index] = next;
    await saveTriggers(triggers);
    updatedTrigger = cloneTrigger(next);
  });
  return updatedTrigger;
}

async function appendTriggerStatusEvent(trigger, outcome) {
  try {
    const event = statusEvent(buildTriggerStatusText(trigger, { queued: outcome?.queued === true }));
    event.requestId = trigger.requestId;
    if (trimString(outcome?.runId)) {
      event.runId = trimString(outcome.runId);
    }
    await appendEvent(trigger.executionSessionId, event);
  } catch (error) {
    console.error(`[triggers] failed to append status event for ${trigger.id}: ${error.message}`);
  }
}

async function admitAndMarkTriggerDelivered(trigger, session) {
  return withTriggerMutation(async (triggers, saveTriggers) => {
    const index = triggers.findIndex((entry) => entry.id === trigger.id);
    if (index === -1) {
      const error = new Error('Trigger was removed before delivery');
      error.code = 'TRIGGER_STOPPED';
      throw error;
    }
    const current = triggers[index];
    if (!current.enabled || current.status !== TRIGGER_STATUS_DELIVERING) {
      const error = new Error('Trigger was stopped before delivery');
      error.code = 'TRIGGER_STOPPED';
      throw error;
    }

    const accepted = await requests.byRequest(session.id, current.requestId);
    const deliveryOptions = accepted ? {} : await automationDeliveryOptions(current);
    const homeContext = accepted ? '' : await prepareAutomationHomeRun(current, session);
    const executionText = current.text + homeContext;
    const sourceOptions = deliveryOptions.suppressSourceDelivery ? deliveryOptions : current.sessionTemplate?.reuse === 'fixed_session'
      ? current.sessionTemplate?.conversation ? { sourceDelivery: current.sessionTemplate.conversation } : { suppressSourceDelivery: true }
      : {};
    const automationAttribution = accepted ? undefined : await buildAutomationAttribution(current, executionText,
      resolveSessionDeliveryPlan(session, { internalOperation: 'trigger_delivery', ...sourceOptions }));
    // Admission is already durable. An upgrade must not reconstruct different
    // options for that identity or execute it again after a lost acknowledgement.
    const outcome = accepted ? { duplicate: true, run: { id: accepted.runId },
      queued: !accepted.result && !await getRun(accepted.runId),
    } : await submitHttpMessage(session.id, executionText, [], {
      requestId: current.requestId,
      tool: current.executionRuntime?.tool || current.tool || undefined,
      model: current.executionRuntime?.model || current.model || undefined,
      effort: current.executionRuntime?.effort || current.effort || undefined,
      thinking: (current.executionRuntime || current).thinking === true,
      internalOperation: 'trigger_delivery',
      queueIfBusy: true,
      skipDispatch: true,
      triggerId: current.id,
      automationTitle: current.title || current.sessionTemplate?.name || '自动化任务',
      automationPolicy: current.automationPolicy || undefined,
      scheduleId: current.scheduleId || undefined,
      ...(current.renewalBatch ? { renewalBatch: current.renewalBatch } : {}),
      occurrenceId: current.occurrenceId || undefined,
      automationAttribution,
      ...sourceOptions,
    });

    const deliveredAt = nowIso();
    // Older releases could settle a refusal as a completed reply before saving
    // the trigger acknowledgement. Preserve that historical failure on replay.
    const accessDenied = Boolean(accepted?.options?.accessGuard?.category);
    const next = {
      ...current,
      status: accessDenied ? TRIGGER_STATUS_FAILED : TRIGGER_STATUS_DELIVERED,
      enabled: false,
      deliveredAt: accessDenied ? '' : deliveredAt,
      updatedAt: deliveredAt,
      claimedAt: '',
      nextAttemptAt: '',
      lastError: accessDenied ? 'Access check denied this occurrence; no model was started.' : '',
      lastErrorAt: accessDenied ? deliveredAt : '',
      runId: trimString(outcome?.run?.id),
      deliveryMode: accessDenied ? 'access_denied' : outcome?.queued ? 'queued' : 'run',
    };
    triggers[index] = next;
    await saveTriggers(triggers);
    return { outcome, trigger: cloneTrigger(next) };
  });
}

// Resolve once, before creating a Session or admitting work. Persisting the
// resolved profile makes retries and restarts deterministic.
async function resolveExecutionRuntime(trigger, session = null) {
  if (trigger.executionRuntime) return trigger;
  let profile;
  let thinking = trigger.thinking === true;
  if (trigger.runtimePolicy === 'auto') {
    const selected = session || runtimeProfileFromUiSelection(getAutoRuntimeSelection());
    profile = resolveRuntimeProfile(selected, {}, trigger.sessionTemplate?.tool);
    thinking = session?.thinking === true;
  } else {
    profile = resolveRuntimeProfile(session || { tool: trigger.sessionTemplate?.tool }, trigger);
  }
  const executionRuntime = { ...completeRuntimeProfile(profile, await getModelsForTool(profile.tool)), thinking };
  let updated;
  await withTriggerMutation(async (triggers, save) => {
    const current = triggers.find(entry => entry.id === trigger.id);
    if (!current) throw new Error('Trigger disappeared while resolving runtime');
    current.executionRuntime ||= executionRuntime;
    await save(triggers);
    updated = cloneTrigger(current);
  });
  return updated;
}

export async function ensureExecutionSession(trigger) {
  if (!trimString(trigger.createdByIdentityId) && trimString(trigger.sourceSessionId)) {
    const sourceSession = await getSession(trigger.sourceSessionId);
    const createdByIdentityId = trimString(sourceSession?.initiatedByIdentityId);
    if (createdByIdentityId) {
      await withTriggerMutation(async (triggers, saveTriggers) => {
        const current = triggers.find((entry) => entry.id === trigger.id);
        if (!current || current.createdByIdentityId) return;
        current.createdByIdentityId = createdByIdentityId;
        await saveTriggers(triggers);
      });
      trigger = { ...trigger, createdByIdentityId };
    }
  }
  const template = normalizeSessionTemplate(trigger.sessionTemplate, trigger.tool);
  if (!template) throw new Error('Execution session template is missing');
  const existingSessionId = trimString(trigger.executionSessionId);
  if (existingSessionId) {
    const existing = await getExecutionSession(existingSessionId);
    if (template.reuse !== 'fixed_session'
        && !Object.hasOwn(existing, 'conversation') && template.conversation
        && !await requests.byRequest(existingSessionId, trigger.requestId)) {
      await updateSessionConversation(existingSessionId, template.conversation);
    }
    // An already admitted request owns its immutable runtime options.
    if (!await requests.byRequest(existingSessionId, trigger.requestId)) {
      trigger = await resolveExecutionRuntime(trigger, existing);
    }
    return { trigger, session: existing };
  }
  if (template.reuse === 'fixed_session') {
    const session = await getExecutionSession(template.sessionId);
    // An enabled task already names this Session. Leave it archived until
    // normal message admission, after cancellation and delivery checks.
    trigger = await resolveExecutionRuntime(trigger, session);
    let attached = null;
    await withTriggerMutation(async (triggers, saveTriggers) => {
      const index = triggers.findIndex((entry) => entry.id === trigger.id);
      if (index === -1) throw new Error('Trigger disappeared while resolving its fixed execution Session');
      triggers[index].executionSessionId = session.id;
      triggers[index].updatedAt = nowIso();
      attached = cloneTrigger(triggers[index]);
      await saveTriggers(triggers);
    });
    return { trigger: attached, session };
  }
  const identity = scheduledSessionIdentity(trigger, template);
  let previousSession = null;
  if (template.reuse === 'calendar_day') {
    const previous = (await loadTriggers()).filter(entry => entry.id !== trigger.id
      && entry.scheduleId === trigger.scheduleId && entry.executionSessionId
      && scheduledSessionIdentity(entry, template) === identity)
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))[0];
    if (previous) {
      previousSession = await getExecutionSession(previous.executionSessionId);
      if (template.conversation && !sameConversation(refineConversation(template.conversation, previousSession.conversation), previousSession.conversation)
        && JSON.stringify(template.conversation) !== JSON.stringify(previousSession.conversation)) throw new Error('Daily review conversation changed; explicit migration required');
    }
  }
  const scheduledLabel = trimString(trigger.scheduledAt).replace('T', ' ').replace('.000Z', 'Z');
  // A conversation can also reuse a Session without a fixed/day template
  // (for example CLI --conversation source). Preserve that Session's runtime.
  if (!previousSession && template.conversation) {
    const bound = await findSessionConversation(template.conversation);
    if (bound) previousSession = await getExecutionSession(bound.id);
  }
  trigger = await resolveExecutionRuntime(trigger, previousSession);
  const session = previousSession || await createSession(
    template.folder,
    trigger.executionRuntime.tool,
    [template.name || trigger.title || 'Scheduled task', scheduledLabel].filter(Boolean).join(' · '),
    {
      group: template.group || 'Scheduled executions',
      description: template.description || `Execution for ${trigger.title || trigger.id}`,
      systemPrompt: template.systemPrompt,
      internalRole: template.internalRole,
      sessionCollection: template.sessionCollection,
      model: trigger.executionRuntime.model || undefined,
      effort: trigger.executionRuntime.effort || undefined,
      thinking: trigger.executionRuntime.thinking,
      initiatedByIdentityId: trimString(trigger.createdByIdentityId),
      externalTriggerId: identity,
      conversation: template.conversation,
    },
  );
  let attached = null;
  await withTriggerMutation(async (triggers, saveTriggers) => {
    const index = triggers.findIndex((entry) => entry.id === trigger.id);
    if (index === -1) throw new Error('Trigger disappeared while creating its execution session');
    triggers[index].executionSessionId = session.id;
    triggers[index].updatedAt = nowIso();
    attached = cloneTrigger(triggers[index]);
    await saveTriggers(triggers);
  });
  return { trigger: attached, session };
}

export async function reconcileTriggeredSessionOwnership() {
  const sessionsById = new Map((await listSessions({ includeArchived: true })).map((session) => [session.id, session]));
  const sourceIdentityBySessionId = new Map();
  const sessionUpdates = new Map();
  let updatedTasks = 0;
  await withTriggerMutation(async (triggers, saveTriggers) => {
    for (const trigger of triggers) {
      let createdByIdentityId = trimString(trigger.createdByIdentityId);
      if (!createdByIdentityId && trimString(trigger.sourceSessionId)) {
        if (!sourceIdentityBySessionId.has(trigger.sourceSessionId)) {
          const source = sessionsById.get(trigger.sourceSessionId);
          sourceIdentityBySessionId.set(trigger.sourceSessionId, trimString(source?.initiatedByIdentityId));
        }
        createdByIdentityId = sourceIdentityBySessionId.get(trigger.sourceSessionId) || '';
        if (createdByIdentityId) {
          trigger.createdByIdentityId = createdByIdentityId;
          updatedTasks += 1;
        }
      }
      if (createdByIdentityId && trimString(trigger.executionSessionId)) {
        sessionUpdates.set(trigger.executionSessionId, createdByIdentityId);
      }
    }
    if (updatedTasks > 0) await saveTriggers(triggers);
  });

  let updatedSessions = 0;
  for (const [sessionId, identityId] of sessionUpdates) {
    const session = sessionsById.get(sessionId);
    if (!session || trimString(session.initiatedByIdentityId) === identityId) continue;
    if (trimString(session.initiatedByIdentityId) && trimString(session.initiatedByIdentityId) !== 'identity_system') continue;
    if (await updateSessionInitiatorIdentity(sessionId, identityId)) updatedSessions += 1;
  }
  return { updatedTasks, updatedSessions };
}

async function deliverTrigger(trigger) {
  const target = await ensureExecutionSession(trigger);
  const admitted = await admitAndMarkTriggerDelivered(target.trigger, target.session);
  const { outcome, trigger: deliveredTrigger } = admitted;

  if (!outcome.duplicate) {
    await appendTriggerStatusEvent(deliveredTrigger, {
      queued: outcome.queued === true,
      runId: trimString(outcome?.run?.id),
    });
  }
}

async function attemptTriggerDelivery(triggerId) {
  const trigger = await claimTriggerForDelivery(triggerId);
  if (!trigger) return null;

  try {
    const deadline = [trigger.lineage?.endsAt, trigger.lifetime?.endsAt, trigger.occurrenceDeadline]
      .filter(Boolean).some(at => Date.parse(at) <= Date.now());
    const accepted = trigger.executionSessionId && await requests.byRequest(trigger.executionSessionId, trigger.requestId);
    if (!accepted && (deadline || !await automationParentAllowsDelivery(trigger))) {
      return withTriggerMutation(async (rows, save) => {
        const current = rows.find(row => row.id === trigger.id);
        if (current?.status !== TRIGGER_STATUS_DELIVERING || current.claimedAt !== trigger.claimedAt) return null;
        Object.assign(current, { status: TRIGGER_STATUS_CANCELLED, enabled: false, claimedAt: '',
          deliveryMode: 'lifecycle_closed', updatedAt: nowIso() });
        await save(rows);
        return cloneTrigger(current);
      });
    }
    await deliverTrigger(trigger);
    return await getTrigger(trigger.id);
  } catch (error) {
    if (error?.code === 'TRIGGER_STOPPED') {
      return await getTrigger(trigger.id);
    }
    if (error?.code === 'SESSION_BUSY') {
      await releaseTriggerForBusy(trigger.id);
      return await getTrigger(trigger.id);
    }
    await markTriggerDeliveryFailure(trigger.id, error, trigger.deliveryAttempts || 1);
    console.error(`[triggers] failed to deliver ${trigger.id}: ${error.message}`);
    return await getTrigger(trigger.id);
  }
}

export async function markTriggerReview(id, version, patch) {
  return withTriggerMutation(async (rows, save) => {
    const current = rows.find(row => row.id === id);
    if (!current?.lifecycle || current.renewal?.version !== version) return null;
    if (patch.awaitingAt && (current.status !== TRIGGER_STATUS_PENDING || current.renewal.awaitingAt)) return null;
    if (patch.card && !current.renewal.awaitingAt) return null;
    current.renewal = { ...current.renewal, ...patch };
    await save(rows);
    return cloneTrigger(current);
  });
}

async function publishTriggerReviews(triggers, now) {
  for (const candidate of triggers) {
    if (candidate.status !== TRIGGER_STATUS_PENDING || !candidate.renewal || candidate.renewal.published) continue;
    const version = candidate.renewal.version;
    const start = Date.parse(candidate.renewal.startedAt);
    const end = Date.parse(candidate.scheduledAt);
    if (!candidate.renewal.awaitingAt && !(now >= start + (end - start) / 2 && now < end)) continue;
    try {
      const prepared = candidate.renewal.awaitingAt ? candidate : await markTriggerReview(candidate.id, version,
        { awaitingAt: new Date(now).toISOString(), expiresAt: candidate.scheduledAt });
      if (!prepared) continue;
      const { publishScheduleRenewal } = await import('./automation-confirmations.mjs');
      await publishScheduleRenewal(prepared);
      await markTriggerReview(candidate.id, version, { published: true });
    } catch (error) {
      await observeRecentError('schedule-gate', { operation: [candidate.id, 'lifecycle_review'], error });
    }
  }
}

export async function processDueTriggersNow() {
  if (triggerTickPromise) return triggerTickPromise;

  triggerTickPromise = (async () => {
    const nowMs = Date.now();
    const triggers = await loadTriggers();
    await publishTriggerReviews(triggers, nowMs);
    const due = sortTriggers(triggers).filter((trigger) => isDueTrigger(trigger, nowMs));
    for (const trigger of due) {
      await attemptTriggerDelivery(trigger.id);
    }
    return due.length;
  })().finally(() => {
    if (triggerTickPromise) {
      triggerTickPromise = null;
    }
  });

  return triggerTickPromise;
}

export function startTriggerScheduler(options = {}) {
  if (triggerSchedulerTimer) return triggerSchedulerTimer;
  const pollMs = resolveTriggerPollMs(options.pollMs);
  triggerSchedulerTimer = setInterval(() => {
    void processDueTriggersNow();
  }, pollMs);
  if (typeof triggerSchedulerTimer.unref === 'function') {
    triggerSchedulerTimer.unref();
  }
  void processDueTriggersNow();
  return triggerSchedulerTimer;
}

export function stopTriggerScheduler() {
  if (!triggerSchedulerTimer) return false;
  clearInterval(triggerSchedulerTimer);
  triggerSchedulerTimer = null;
  return true;
}
