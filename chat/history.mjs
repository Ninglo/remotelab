import { coldSession } from '../lib/session-activity.mjs';
import { findSessionMeta } from './session-meta-store.mjs';
import { ByteBudgetCache, cacheBudgetBytes } from '../lib/byte-budget-cache.mjs';
import { readFile, stat } from 'fs/promises';
import { withFileLock } from '../lib/file-lock.mjs';
import { join } from 'path';
import { CHAT_HISTORY_DIR } from '../lib/config.mjs';
import { recordFileEvidence } from './monitoring-file-evidence.mjs';
import { observeHistoryUsage } from './usage-event-projection.mjs';
import {
  createKeyedTaskQueue,
  ensureDir,
  readJson,
  removePath,
  writeJsonAtomic,
  writeTextAtomic,
} from './fs-utils.mjs';

const EVENT_FILE_WIDTH = 9;
const BODY_FIELD_BY_TYPE = {
  message: 'content',
  reasoning: 'content',
  manager_context: 'content',
  tool_use: 'toolInput',
  tool_result: 'output',
  file_change: 'diff',
};
const ALWAYS_EXTERNALIZE_TYPES = new Set(['reasoning', 'manager_context', 'file_change']);
const DEFERRED_INDEX_BODY_TYPES = new Set(['message', 'reasoning', 'manager_context', 'tool_use', 'tool_result', 'file_change']);
const INLINE_BODY_LIMITS = {
  message: 64 * 1024,
  reasoning: 0,
  tool_use: 2048,
  tool_result: 4096,
  status: 4096,
};
const PREVIEW_LIMITS = {
  message: 1600,
  reasoning: 1600,
  manager_context: 1600,
  tool_use: 800,
  tool_result: 1200,
  status: 800,
};

// Disk is authoritative; meta is write-through and safe to release when idle.
const metaCache = new ByteBudgetCache(cacheBudgetBytes('REMOTELAB_HISTORY_META_CACHE_MIB', 64),
  meta => JSON.stringify(meta).length * 2 + 256);
const contextCache = new ByteBudgetCache(cacheBudgetBytes('REMOTELAB_HISTORY_CONTEXT_CACHE_MIB', 32),
  entry => JSON.stringify(entry.context).length * 2 + 256);
const eventCache = new ByteBudgetCache(cacheBudgetBytes('REMOTELAB_HISTORY_EVENT_CACHE_MIB', 512),
  event => JSON.stringify(event).length * 2 + 256);
const bodyCache = new ByteBudgetCache(cacheBudgetBytes('REMOTELAB_HISTORY_BODY_CACHE_MIB', 1024), text => text.length * 2);
const mutationQueue = createKeyedTaskQueue();
// One OS lock covers every writer, including connector callbacks and CLI tools.
const runSessionMutation = (sessionId, task) => mutationQueue(sessionId, () =>
  withFileLock(join(CHAT_HISTORY_DIR, '.locks', sessionId), async () => {
    metaCache.delete(sessionId);
    return task();
  }));

function clone(value) {
  if (value === null || value === undefined) return value;
  return JSON.parse(JSON.stringify(value));
}

function clipMiddle(text, maxChars) {
  if (!text) return '';
  if (text.length <= maxChars) return text;
  const head = Math.max(1, Math.floor(maxChars * 0.6));
  const tail = Math.max(1, maxChars - head);
  return `${text.slice(0, head).trimEnd()}\n[... truncated by RemoteLab ...]\n${text.slice(-tail).trimStart()}`;
}

function eventCacheKey(sessionId, seq) {
  return `${sessionId}:${seq}`;
}

function bodyCacheKey(sessionId, ref) {
  return `${sessionId}:${ref}`;
}

function sessionDir(sessionId) {
  return join(CHAT_HISTORY_DIR, sessionId);
}

function sessionMetaPath(sessionId) {
  return join(sessionDir(sessionId), 'meta.json');
}

function sessionContextPath(sessionId) {
  return join(sessionDir(sessionId), 'context.json');
}

function sessionForkContextPath(sessionId) {
  return join(sessionDir(sessionId), 'fork-context.json');
}

function sessionEventsDir(sessionId) {
  return join(sessionDir(sessionId), 'events');
}

function sessionBodiesDir(sessionId) {
  return join(sessionDir(sessionId), 'bodies');
}

function eventPath(sessionId, seq) {
  return join(sessionEventsDir(sessionId), `${String(seq).padStart(EVENT_FILE_WIDTH, '0')}.json`);
}

function bodyPath(sessionId, ref) {
  return join(sessionBodiesDir(sessionId), `${ref}.txt`);
}

async function ensureSessionDir(sessionId) {
  await ensureDir(sessionDir(sessionId));
  await ensureDir(sessionEventsDir(sessionId));
  await ensureDir(sessionBodiesDir(sessionId));
}

function emptyMeta() {
  return {
    latestSeq: 0,
    lastEventAt: null,
    lastUserMessageAt: null,
    lastAssistantMessageAt: null,
    size: 0,
    counts: {},
  };
}

function normalizeStoredEvent(event, fallbackSeq) {
  const seq = Number.isInteger(event?.seq) ? event.seq : fallbackSeq;
  return {
    ...(event || {}),
    seq,
    timestamp: Number.isFinite(event?.timestamp) ? event.timestamp : Date.now(),
  };
}

function eventBodyField(event) {
  return BODY_FIELD_BY_TYPE[event?.type] || null;
}

function previewLimitFor(event) {
  return PREVIEW_LIMITS[event?.type] || 800;
}

function inlineLimitFor(event) {
  return INLINE_BODY_LIMITS[event?.type] ?? 4096;
}

function shouldDeferEventBodyInIndex(event, options = {}) {
  if (options.includeBodies === true) return false;
  return DEFERRED_INDEX_BODY_TYPES.has(event?.type);
}

function serializeEventForIndex(event, options = {}) {
  const next = clone(event);
  if (!shouldDeferEventBodyInIndex(next, options)) {
    return next;
  }
  const bodyField = eventBodyField(next);
  if (!bodyField) {
    return next;
  }
  const inlineBody = typeof next[bodyField] === 'string' ? next[bodyField] : '';
  const hasBody = !!inlineBody || next.bodyAvailable === true || !!next.bodyRef;
  const preview = ['message', 'file_change'].includes(next.type)
    ? ''
    : (inlineBody ? clipMiddle(inlineBody, previewLimitFor(next)) : '');
  next[bodyField] = '';
  next.bodyField = bodyField;
  next.bodyAvailable = hasBody;
  next.bodyLoaded = false;
  if (preview) {
    next.bodyPreview = preview;
  } else {
    delete next.bodyPreview;
  }
  if (hasBody && !Number.isInteger(next.bodyBytes) && inlineBody) {
    next.bodyBytes = Buffer.byteLength(inlineBody, 'utf8');
  }
  return next;
}

async function loadMeta(sessionId) {
  let info;
  try { info = await stat(sessionMetaPath(sessionId)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const stamp = info ? `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}` : '';
  const cached = metaCache.get(sessionId);
  if (cached?.stamp === stamp) return clone(cached.meta);
  const meta = await readJson(sessionMetaPath(sessionId), emptyMeta());
  metaCache.set(sessionId, { stamp, meta });
  return clone(meta);
}

async function saveMetaUnlocked(sessionId, meta) {
  const normalized = {
    ...emptyMeta(),
    ...(meta || {}),
    counts: { ...(meta?.counts || {}) },
  };
  await ensureSessionDir(sessionId);
  await writeJsonAtomic(sessionMetaPath(sessionId), normalized);
  metaCache.delete(sessionId);
  return clone(normalized);
}

async function loadContext(sessionId) {
  const path = sessionContextPath(sessionId);
  let info;
  try { info = await stat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const stamp = info ? `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}` : '';
  const cached = contextCache.get(sessionId);
  if (cached?.stamp === stamp) return clone(cached.context);
  const context = info ? await readJson(path, null) : null;
  contextCache.set(sessionId, { stamp, context });
  return clone(context);
}

async function loadForkContext(sessionId) {
  const context = await readJson(sessionForkContextPath(sessionId), null);
  return clone(context);
}

function normalizeForkContext(context = {}) {
  return {
    mode: context.mode === 'summary' ? 'summary' : 'history',
    summary: typeof context.summary === 'string' ? context.summary.trim() : '',
    continuationBody: typeof context.continuationBody === 'string' ? context.continuationBody.trim() : '',
    activeFromSeq: Number.isInteger(context.activeFromSeq) ? context.activeFromSeq : 0,
    preparedThroughSeq: Number.isInteger(context.preparedThroughSeq) ? context.preparedThroughSeq : 0,
    contextUpdatedAt: typeof context.contextUpdatedAt === 'string' && context.contextUpdatedAt.trim()
      ? context.contextUpdatedAt.trim()
      : null,
    updatedAt: typeof context.updatedAt === 'string' && context.updatedAt.trim()
      ? context.updatedAt.trim()
      : new Date().toISOString(),
    source: typeof context.source === 'string' && context.source.trim()
      ? context.source.trim()
      : 'history',
  };
}

async function saveContextUnlocked(sessionId, context) {
  await ensureSessionDir(sessionId);
  await writeJsonAtomic(sessionContextPath(sessionId), context || null);
  contextCache.delete(sessionId);
  return clone(context || null);
}

async function saveForkContextUnlocked(sessionId, context) {
  const normalized = context ? normalizeForkContext(context) : null;
  await ensureSessionDir(sessionId);
  await writeJsonAtomic(sessionForkContextPath(sessionId), normalized);
  return clone(normalized);
}

async function clearContextUnlocked(sessionId) {
  await ensureSessionDir(sessionId);
  await writeJsonAtomic(sessionContextPath(sessionId), null);
  contextCache.delete(sessionId);
}

async function clearForkContextUnlocked(sessionId) {
  await ensureSessionDir(sessionId);
  await writeJsonAtomic(sessionForkContextPath(sessionId), null);
}

async function writeBody(sessionId, seq, field, value) {
  await ensureSessionDir(sessionId);
  const ref = `evt_${String(seq).padStart(EVENT_FILE_WIDTH, '0')}_${field}`;
  await writeTextAtomic(bodyPath(sessionId, ref), value || '');
  if (field !== 'diff') bodyCache.set(bodyCacheKey(sessionId, ref), value || '');
  return ref;
}

async function readBody(sessionId, ref, cacheRead = true) {
  if (!ref) return '';
  const key = bodyCacheKey(sessionId, ref);
  const cacheable = !ref.endsWith('_diff');
  if (cacheable && bodyCache.has(key)) return cacheRead ? bodyCache.get(key) : bodyCache.peek(key);
  // Eviction must never turn a failed reread into a successfully loaded empty
  // body. Callers retain their cursor/receipt and can retry the actual failure.
  const value = await readFile(bodyPath(sessionId, ref), 'utf8');
  if (cacheable && cacheRead) bodyCache.set(key, value);
  return value;
}

async function storeEvent(sessionId, event) {
  const normalized = normalizeStoredEvent(event, 0);
  const stored = { ...normalized };
  const bodyField = eventBodyField(stored);
  if (bodyField && typeof stored[bodyField] === 'string') {
    const raw = stored[bodyField];
    if (stored.type === 'file_change') {
      stored.diffStats = {
        additions: raw.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++')).length,
        deletions: raw.split('\n').filter(line => line.startsWith('-') && !line.startsWith('---')).length,
      };
    }
    const shouldExternalize = ALWAYS_EXTERNALIZE_TYPES.has(stored.type) || raw.length > inlineLimitFor(stored);
    if (shouldExternalize && raw) {
      stored[bodyField] = stored.type === 'file_change' ? '' : clipMiddle(raw, previewLimitFor(stored));
      stored.bodyAvailable = true;
      stored.bodyLoaded = false;
      stored.bodyField = bodyField;
      stored.bodyRef = await writeBody(sessionId, stored.seq, bodyField, raw);
      stored.bodyBytes = Buffer.byteLength(raw, 'utf8');
    } else {
      stored.bodyAvailable = !!raw;
      stored.bodyLoaded = true;
    }
  }
  await ensureSessionDir(sessionId);
  await writeJsonAtomic(eventPath(sessionId, stored.seq), stored);
  eventCache.set(eventCacheKey(sessionId, stored.seq), stored);
  return clone(stored);
}

async function loadStoredEvent(sessionId, seq, cacheRead = true) {
  const key = eventCacheKey(sessionId, seq);
  if (eventCache.has(key)) {
    return clone(cacheRead ? eventCache.get(key) : eventCache.peek(key));
  }
  const stored = await readJson(eventPath(sessionId, seq), null);
  if (stored && cacheRead) {
    eventCache.set(key, stored);
  }
  return clone(stored);
}

async function countMessageEventsAfter(sessionId, afterSeq = 0) {
  const meta = await loadMeta(sessionId);
  let count = 0;
  for (let seq = Math.max(1, afterSeq + 1); seq <= meta.latestSeq; seq += 1) {
    const stored = await loadStoredEvent(sessionId, seq);
    if (stored?.type === 'message') {
      count += 1;
    }
  }
  return count;
}

async function hydrateEvent(sessionId, event, cacheRead = true) {
  if (!event?.bodyRef || !event?.bodyField) return event;
  const hydrated = { ...event };
  hydrated[hydrated.bodyField] = await readBody(sessionId, hydrated.bodyRef, cacheRead);
  hydrated.bodyLoaded = true;
  return hydrated;
}

function incrementCounts(counts, event) {
  const next = { ...(counts || {}) };
  next[event.type] = (next[event.type] || 0) + 1;
  if (event.type === 'message' && event.role === 'user') {
    next.message_user = (next.message_user || 0) + 1;
  }
  if (event.type === 'message' && event.role === 'assistant') {
    next.message_assistant = (next.message_assistant || 0) + 1;
  }
  return next;
}

function getAssistantMessageTimestamp(currentStamp, event) {
  if (event?.type !== 'message' || event.role !== 'assistant') {
    return currentStamp || null;
  }
  return event.timestamp || currentStamp || Date.now();
}

function getUserMessageTimestamp(currentStamp, event) {
  if (event?.type !== 'message' || event.role !== 'user') {
    return currentStamp || null;
  }
  return event.timestamp || currentStamp || Date.now();
}

// Keep references instead of copying text. Native context belongs to the running
// Harness, which may differ from the Session's already edited preferences.
function indexConversationEvent(meta, event) {
  indexSourceEvent(meta, event);
  if (event.type !== 'message' || !event.runId) return;
  if (event.role === 'user' && event.harnessFamily) {
    const turns = meta.recentHarnessTurns ||= [];
    turns.push({ family: event.harnessFamily, runId: event.runId, seq: event.seq });
    if (turns.length > 16) turns.shift();
    return;
  }
  const turn = meta.recentHarnessTurns?.at(-1);
  if (!turn) return;
  // Claude and some Pi providers emit ordinary replies without a phase.
  // Do not replace a tagged answer with a later unphased projection.
  if (event.role === 'assistant' && event.runId === turn.runId && !event.parentToolCallId) {
    if (['final', 'final_answer'].includes(event.phase)) turn.answer = event.seq;
    else if (!event.phase && !event.messageKind && !event.source) turn.unphased = event.seq;
  }
  if (event.role === 'user' && event.steeredInto === turn.runId) {
    const inputs = turn.inputs ||= [];
    inputs.push(event.seq);
    if (inputs.length > 8) inputs.shift();
  }
}

export async function interveningMessages(sessionId, family, throughSeq, accepted) {
  const meta = await loadMeta(sessionId);
  const turns = (meta.recentHarnessTurns || []).filter(turn => turn.seq <= throughSeq);
  const gap = turns.slice(turns.findLastIndex(turn => turn.family === family) + 1);
  const seqs = gap.flatMap(turn => [turn.seq, ...(turn.inputs || []), turn.answer || turn.unphased])
    .filter(seq => seq && seq <= throughSeq).sort((a, b) => a - b).slice(-32);
  const messages = [];
  for (const seq of seqs) {
    const event = await loadStoredEvent(sessionId, seq);
    if (event?.type !== 'message') continue;
    if (event.steeredInto && !await accepted(event)) continue;
    messages.push(await hydrateEvent(sessionId, event));
  }
  return messages;
}

// Bound the lookup by source activity, independent of how many tools ran.
// The connector rechecks acceptance and revisions against original records.
const RECEIPT_WINDOW = 80;
function indexSourceEvent(meta, event) {
  if (event.seq === 1) meta.recentSourceSeqs = [];
  if (!meta.recentSourceSeqs) return; // Legacy history is indexed lazily.
  if ((event.type === 'message' && event.role === 'user' && event.sourceContext?.connector === 'feishu')
      || (event.type === 'source_delivery' && event.kind === 'content' && event.state === 'delivered')) {
    meta.recentSourceSeqs.push(event.seq);
    if (meta.recentSourceSeqs.length > RECEIPT_WINDOW) meta.recentSourceSeqs.shift();
  }
}

export async function recentSourceEvents(sessionId) {
  let meta = await loadMeta(sessionId);
  if (!meta.latestSeq) return [];
  if (meta.recentSourceSeqs === undefined) {
    // One bounded repair for older histories. Missing older evidence may
    // repeat context. Never infer acceptance from the index itself.
    meta = await runSessionMutation(sessionId, async () => {
      const current = await recoverHistoryHead(sessionId);
      if (current.recentSourceSeqs !== undefined) return current;
      current.recentSourceSeqs = [];
      for (let i = Math.max(1, current.latestSeq - 1023); i <= current.latestSeq; i++) {
        const event = await loadStoredEvent(sessionId, i, false);
        if (event) indexSourceEvent(current, event);
      }
      return saveMetaUnlocked(sessionId, current);
    });
  }
  const events = await Promise.all(meta.recentSourceSeqs.map(seq => loadStoredEvent(sessionId, seq)));
  return events.filter(Boolean);
}

async function recoverHistoryHead(sessionId) {
  let meta = await loadMeta(sessionId), recovered = false;
  for (;;) {
    const nextPath = eventPath(sessionId, meta.latestSeq + 1);
    try { await stat(nextPath); } catch (error) { if (error.code === 'ENOENT') break; throw error; }
    const event = await readJson(nextPath, null);
    if (!event) throw new Error('History head disappeared during recovery');
    if (event.seq !== meta.latestSeq + 1) throw new Error('History sequence mismatch; original preserved');
    indexConversationEvent(meta, event);
    meta = { ...meta, latestSeq: event.seq, size: meta.size + 1,
      lastEventAt: event.timestamp,
      lastUserMessageAt: getUserMessageTimestamp(meta.lastUserMessageAt, event),
      lastAssistantMessageAt: getAssistantMessageTimestamp(meta.lastAssistantMessageAt, event),
      counts: incrementCounts(meta.counts, event),
      ...(event.type === 'source_delivery' && event.deliveryId ? {
        sourceDeliveryReceiptSeqs: { ...meta.sourceDeliveryReceiptSeqs, [event.deliveryId]: event.seq },
      } : {}) };
    recovered = true;
  }
  if (recovered) await saveMetaUnlocked(sessionId, meta);
  return meta;
}

async function appendEventUnlocked(sessionId, event) {
  await ensureSessionDir(sessionId);
  const meta = await recoverHistoryHead(sessionId);
  const seq = meta.latestSeq + 1;
  const normalized = normalizeStoredEvent(event, seq);
  normalized.seq = seq;
  const stored = await storeEvent(sessionId, normalized);
  indexConversationEvent(meta, stored);
  await saveMetaUnlocked(sessionId, {
    ...meta,
    latestSeq: seq,
    lastEventAt: stored.timestamp || Date.now(),
    lastUserMessageAt: getUserMessageTimestamp(meta.lastUserMessageAt, stored),
    lastAssistantMessageAt: getAssistantMessageTimestamp(meta.lastAssistantMessageAt, stored),
    size: meta.size + 1,
    counts: incrementCounts(meta.counts, stored),
    ...(stored.type === 'source_delivery' && stored.deliveryId ? {
      sourceDeliveryReceiptSeqs: { ...meta.sourceDeliveryReceiptSeqs, [stored.deliveryId]: seq },
    } : {}),
  });
  return stored;
}

async function appendEventsUnlocked(sessionId, events) {
  await ensureSessionDir(sessionId);
  const meta = await recoverHistoryHead(sessionId);
  let latestSeq = meta.latestSeq;
  let lastEventAt = meta.lastEventAt;
  let lastUserMessageAt = meta.lastUserMessageAt;
  let lastAssistantMessageAt = meta.lastAssistantMessageAt;
  let size = meta.size;
  let counts = meta.counts;
  const sourceDeliveryReceiptSeqs = { ...meta.sourceDeliveryReceiptSeqs };
  const appended = [];
  for (const event of events || []) {
    latestSeq += 1;
    const normalized = normalizeStoredEvent(event, latestSeq);
    normalized.seq = latestSeq;
    const stored = await storeEvent(sessionId, normalized);
    indexConversationEvent(meta, stored);
    appended.push(stored);
    lastEventAt = stored.timestamp || lastEventAt;
    lastUserMessageAt = getUserMessageTimestamp(lastUserMessageAt, stored);
    lastAssistantMessageAt = getAssistantMessageTimestamp(lastAssistantMessageAt, stored);
    size += 1;
    counts = incrementCounts(counts, stored);
    if (stored.type === 'source_delivery' && stored.deliveryId) sourceDeliveryReceiptSeqs[stored.deliveryId] = latestSeq;
  }
  await saveMetaUnlocked(sessionId, {
    ...meta,
    latestSeq,
    lastEventAt,
    lastUserMessageAt,
    lastAssistantMessageAt,
    size,
    counts,
    sourceDeliveryReceiptSeqs,
  });
  return appended;
}

async function findLatestAssistantMessageAt(sessionId, latestSeq = 0) {
  for (let seq = Math.max(1, latestSeq); seq >= 1; seq -= 1) {
    const stored = await loadStoredEvent(sessionId, seq);
    if (stored?.type === 'message' && stored.role === 'assistant') {
      return stored.timestamp || null;
    }
  }
  return null;
}

async function findLatestUserMessageAt(sessionId, latestSeq = 0) {
  for (let seq = Math.max(1, latestSeq); seq >= 1; seq -= 1) {
    const stored = await loadStoredEvent(sessionId, seq);
    if (stored?.type === 'message' && stored.role === 'user') {
      return stored.timestamp || null;
    }
  }
  return null;
}

// Legacy timestamp recovery is a one-time, serialized index repair. List reads
// never enter it, and concurrent readers cannot repeat the same scan.
async function repairMessageTimes(sessionId, includeUser) {
  return runSessionMutation(sessionId, async () => {
    const meta = await loadMeta(sessionId);
    const next = { ...meta };
    if (!meta.lastAssistantMessageAt && !meta.assistantMessageTimeIndexed && meta.counts?.message_assistant > 0) {
      next.lastAssistantMessageAt = await findLatestAssistantMessageAt(sessionId, meta.latestSeq);
      next.assistantMessageTimeIndexed = true;
    }
    if (includeUser && !meta.lastUserMessageAt && !meta.userMessageTimeIndexed && meta.counts?.message_user > 0) {
      next.lastUserMessageAt = await findLatestUserMessageAt(sessionId, meta.latestSeq);
      next.userMessageTimeIndexed = true;
    }
    return Object.keys(next).some(key => next[key] !== meta[key]) ? saveMetaUnlocked(sessionId, next) : meta;
  });
}

export async function findSourceDeliveryReceipt(sessionId, deliveryId, { legacyScan = false } = {}) {
  const meta = await loadMeta(sessionId);
  const seq = meta.sourceDeliveryReceiptSeqs?.[deliveryId];
  if (seq) return loadStoredEvent(sessionId, seq);
  // Used only to recover an old duplicate acknowledgement, outside the shared
  // delivery queue. New delivery transitions use the constant-time index.
  if (legacyScan) for (let cursor = meta.latestSeq; cursor >= 1; cursor -= 1) {
    const event = await loadStoredEvent(sessionId, cursor);
    if (event?.type === 'source_delivery' && event.deliveryId === deliveryId) return event;
  }
  return null;
}

export async function appendSourceDeliveryReceipt(sessionId, event, { priorReceipt } = {}) {
  return runSessionMutation(sessionId, async () => {
    const meta = await loadMeta(sessionId);
    const seq = meta.sourceDeliveryReceiptSeqs?.[event.deliveryId];
    const prior = seq ? await loadStoredEvent(sessionId, seq) : priorReceipt;
    if (prior && prior.state === event.state && prior.externalId === event.externalId
        && prior.providerMessageId === event.providerMessageId) {
      if (!seq) await saveMetaUnlocked(sessionId, { ...meta,
        sourceDeliveryReceiptSeqs: { ...meta.sourceDeliveryReceiptSeqs, [event.deliveryId]: prior.seq } });
      return prior;
    }
    const stored = await appendEventUnlocked(sessionId, event);
    observeHistoryUsage(sessionId, stored);
    return stored;
  });
}

function clearSessionCaches(sessionId) {
  metaCache.delete(sessionId);
  contextCache.delete(sessionId);
  for (const key of [...eventCache.keys()]) {
    if (key.startsWith(`${sessionId}:`)) eventCache.delete(key);
  }
  for (const key of [...bodyCache.keys()]) {
    if (key.startsWith(`${sessionId}:`)) bodyCache.delete(key);
  }
}

async function clearHistoryUnlocked(sessionId) {
  await removePath(sessionDir(sessionId));
  clearSessionCaches(sessionId);
}

export function sweepIdleHistoryCaches(maxIdleMs, now = Date.now()) {
  return { meta: metaCache.sweepIdle(maxIdleMs, now), context: contextCache.sweepIdle(maxIdleMs, now),
    events: eventCache.sweepIdle(maxIdleMs, now),
    bodies: bodyCache.sweepIdle(maxIdleMs, now) };
}

// A read of an old transcript must not flush the event/body caches used by
// current conversations. New messages change lastEventAt on the normal path.
// Consult the catalog only for old histories (pins, recent edits, automations).
async function admitHistory(sessionId, meta, options) {
  if (options.cacheRead === false) return false;
  if (!coldSession({ ...meta, id: sessionId })) return true;
  const session = await findSessionMeta(sessionId);
  return Boolean(session && !coldSession({ ...session, lastEventAt: meta.lastEventAt }));
}

export async function loadHistory(sessionId, options = {}) {
  const meta = await loadMeta(sessionId);
  const cacheRead = await admitHistory(sessionId, meta, options);
  const includeBodies = options.includeBodies !== false;
  const fromSeq = Number.isInteger(options.fromSeq) && options.fromSeq > 0 ? options.fromSeq : 1;
  const toSeq = Number.isInteger(options.toSeq) && options.toSeq >= 0
    ? Math.min(meta.latestSeq, options.toSeq)
    : meta.latestSeq;
  const events = [];
  for (let seq = fromSeq; seq <= toSeq; seq += 1) {
    const stored = await loadStoredEvent(sessionId, seq, cacheRead);
    if (!stored) continue;
    const requestedBody = (!options.bodyTypes || options.bodyTypes.includes(stored.type))
      && (!options.bodyRunId || stored.runId === options.bodyRunId
        || stored.source === 'result_file_assets' && stored.resultRunId === options.bodyRunId);
    events.push(includeBodies && requestedBody && !(options.deferFileDiffs && stored.type === 'file_change')
      ? await hydrateEvent(sessionId, stored, cacheRead) : stored);
  }
  return events;
}

export async function readLastTurnEvents(sessionId, options = {}) {
  const meta = await loadMeta(sessionId);
  const cacheRead = await admitHistory(sessionId, meta, options);
  const includeBodies = options.includeBodies !== false;
  const events = [];
  for (let seq = meta.latestSeq; seq >= 1; seq -= 1) {
    const stored = await loadStoredEvent(sessionId, seq, cacheRead);
    if (!stored) continue;
    events.unshift(includeBodies ? await hydrateEvent(sessionId, stored, cacheRead) : stored);
    if (stored.type === 'message' && stored.role === 'user') {
      break;
    }
  }
  return events;
}

export async function findLatestAssistantMessage(sessionId, options = {}) {
  const meta = await loadMeta(sessionId);
  const cacheRead = await admitHistory(sessionId, meta, options);
  const includeBodies = options.includeBodies !== false;
  const match = typeof options.match === 'function' ? options.match : null;
  for (let seq = meta.latestSeq; seq >= 1; seq -= 1) {
    const stored = await loadStoredEvent(sessionId, seq, cacheRead);
    if (!stored) continue;
    if (stored.type === 'message' && stored.role === 'assistant' && (!match || match(stored))) {
      return includeBodies ? hydrateEvent(sessionId, stored, cacheRead) : stored;
    }
  }
  return null;
}

export async function findLatestUserMessage(sessionId, options = {}) {
  const meta = await loadMeta(sessionId);
  const cacheRead = await admitHistory(sessionId, meta, options);
  const match = typeof options.match === 'function' ? options.match : null;
  for (let seq = meta.latestSeq; seq >= 1; seq -= 1) {
    const stored = await loadStoredEvent(sessionId, seq, cacheRead);
    if (stored?.type === 'message' && stored.role === 'user' && (!match || match(stored))) {
      return options.includeBodies === true ? hydrateEvent(sessionId, stored, cacheRead) : stored;
    }
  }
  return null;
}

export async function getHistorySnapshot(sessionId, options = {}) {
  let [meta, context] = await Promise.all([
    loadMeta(sessionId),
    loadContext(sessionId),
  ]);
  const metadataOnly = options.metadataOnly === true;
  if (!metadataOnly && ((!meta.lastAssistantMessageAt && !meta.assistantMessageTimeIndexed && meta.counts?.message_assistant > 0)
      || (options.includeUserMessageAt === true && !meta.lastUserMessageAt && !meta.userMessageTimeIndexed && meta.counts?.message_user > 0))) {
    meta = await repairMessageTimes(sessionId, options.includeUserMessageAt === true);
  }
  const activeFromSeq = Number.isInteger(context?.activeFromSeq) ? context.activeFromSeq : 0;
  const messageCount = (meta.counts?.message_user || 0) + (meta.counts?.message_assistant || 0);
  const activeMessageCount = activeFromSeq > 0
    ? (metadataOnly ? null : await countMessageEventsAfter(sessionId, activeFromSeq))
    : messageCount;
  const lastAssistantMessageAt = meta.lastAssistantMessageAt || null;
  const lastUserMessageAt = meta.lastUserMessageAt || null;
  return {
    latestSeq: meta.latestSeq || 0,
    lastEventAt: meta.lastEventAt || null,
    lastUserMessageAt,
    lastAssistantMessageAt,
    size: meta.size || 0,
    counts: { ...(meta.counts || {}) },
    messageCount,
    activeMessageCount,
    userMessageCount: meta.counts?.message_user || 0,
    contextMode: context?.mode || 'history',
    activeFromSeq,
    compactedThroughSeq: Number.isInteger(context?.compactedThroughSeq) ? context.compactedThroughSeq : 0,
    contextTokenEstimate: Number.isInteger(context?.inputTokens) ? context.inputTokens : null,
    contextUpdatedAt: context?.updatedAt || null,
  };
}

export async function getHistoryHeadSeq(sessionId) {
  return (await loadMeta(sessionId)).latestSeq || 0;
}

export async function appendEvent(sessionId, event) {
  return runSessionMutation(sessionId, async () => {
    const stored = await appendEventUnlocked(sessionId, event);
    observeHistoryUsage(sessionId, stored);
    try { await recordFileEvidence(sessionId, stored); } catch (e) { console.warn("[monitoring-evidence] Projection failed:", e.code || e.name); }
    return stored;
  });
}

export async function appendEvents(sessionId, events, options = {}) {
  return runSessionMutation(sessionId, async () => {
    const stored = await appendEventsUnlocked(sessionId, events);
    if (options.observeUsage !== false) for (const event of stored) {
      observeHistoryUsage(sessionId, event);
      try { await recordFileEvidence(sessionId, event); } catch (e) { console.warn("[monitoring-evidence] Projection failed:", e.code || e.name); }
    }
    return stored;
  });
}

export async function readEventsAfter(sessionId, afterSeq = 0, options = {}) {
  const meta = await loadMeta(sessionId);
  const cacheRead = await admitHistory(sessionId, meta, options);
  const includeBodies = options.includeBodies === true;
  const events = [];
  for (let seq = Math.max(1, afterSeq + 1); seq <= meta.latestSeq; seq += 1) {
    const stored = await loadStoredEvent(sessionId, seq, cacheRead);
    if (!stored) continue;
    if (includeBodies) {
      events.push(await hydrateEvent(sessionId, stored, cacheRead));
    } else {
      events.push(serializeEventForIndex(stored, options));
    }
  }
  return events;
}

export async function readEventBody(sessionId, seq, options = {}) {
  // This hint only controls admission. A stale stamp cannot change event data.
  const cacheRead = options.cacheRead !== false && await admitHistory(sessionId,
    metaCache.peek(sessionId)?.meta || await loadMeta(sessionId), options);
  const stored = await loadStoredEvent(sessionId, seq, cacheRead);
  const bodyField = stored?.bodyField || eventBodyField(stored);
  if (!stored || !bodyField) return null;
  let body = '';
  if (stored.bodyRef) {
    body = await readBody(sessionId, stored.bodyRef, cacheRead);
  } else if (typeof stored[bodyField] === 'string') {
    body = stored[bodyField];
  }
  if (!body) return null;
  return {
    seq,
    field: bodyField,
    value: body,
    bytes: stored.bodyBytes || Buffer.byteLength(body, 'utf8'),
  };
}

export async function getContextHead(sessionId) {
  return loadContext(sessionId);
}

export async function setContextHead(sessionId, context = {}) {
  return runSessionMutation(sessionId, async () => saveContextUnlocked(sessionId, {
    mode: context.mode || 'summary',
    summary: typeof context.summary === 'string' ? context.summary.trim() : '',
    activeFromSeq: Number.isInteger(context.activeFromSeq) ? context.activeFromSeq : 0,
    compactedThroughSeq: Number.isInteger(context.compactedThroughSeq) ? context.compactedThroughSeq : 0,
    inputTokens: Number.isInteger(context.inputTokens) ? context.inputTokens : null,
    updatedAt: context.updatedAt || new Date().toISOString(),
    source: context.source || 'manual',
    ...(typeof context.toolIndex === 'string' ? { toolIndex: context.toolIndex.trim() } : {}),
    ...(Number.isInteger(context.barrierSeq) ? { barrierSeq: context.barrierSeq } : {}),
    ...(Number.isInteger(context.handoffSeq) ? { handoffSeq: context.handoffSeq } : {}),
    ...(typeof context.compactionSessionId === 'string' && context.compactionSessionId.trim()
      ? { compactionSessionId: context.compactionSessionId.trim() }
      : {}),
  }));
}

export async function clearContextHead(sessionId) {
  return runSessionMutation(sessionId, async () => {
    await clearContextUnlocked(sessionId);
    return null;
  });
}

export async function getForkContext(sessionId) {
  return loadForkContext(sessionId);
}

export async function setForkContext(sessionId, context = {}) {
  return runSessionMutation(sessionId, async () => saveForkContextUnlocked(sessionId, context));
}

export async function clearForkContext(sessionId) {
  return runSessionMutation(sessionId, async () => {
    await clearForkContextUnlocked(sessionId);
    return null;
  });
}
