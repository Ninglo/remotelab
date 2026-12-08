#!/usr/bin/env node
// Instance-operated, metadata-only watchdog. Never admits, resumes or stops work.
import { createReadStream } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WINDOW = 7 * DAY;
const beijingDay = t => Math.floor((t + 8 * HOUR) / DAY);
const idPattern = /^sch_[0-9a-f]{24}$/;
const runPattern = /^run_[0-9a-f]{24}$/;
const ms = value => Date.parse(value || '');
const iso = value => new Date(value).toISOString();
const nativeList = (raw, key) => {
  const list = Array.isArray(raw) ? raw : raw?.[key];
  if (!Array.isArray(list) || !list.every(row => row && typeof row === 'object')) throw Error(`invalid_${key}_ledger`);
  return list;
};

// Tokenize object boundaries without deserializing fields outside the native
// platform metadata allowlist (e.g., task text, delivery targets and identities).
const space = c => c === ' ' || c === '\n' || c === '\r' || c === '\t';
function valueEnd(text, start) {
  let quoted = false, escaped = false, depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') { quoted = false; if (!depth && text[start] === '"') return i + 1; }
    } else if (c === '"') quoted = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') { if (!depth) return i; if (--depth === 0) return i + 1; }
    else if (!depth && (space(c) || c === ',')) return i;
  }
  return text.length;
}
function selectObject(text, fields) {
  const row = {}, deferred = [];
  const finish = () => {
    for (const [key, start, end] of deferred) if (fields[key](row)) row[key] = JSON.parse(text.slice(start, end));
    return row;
  };
  let i = 1;
  while (i < text.length) {
    while (space(text[i])) i++;
    if (text[i] === '}') return finish();
    if (text[i] !== '"') throw Error('invalid_metadata_record');
    const keyEnd = valueEnd(text, i);
    const key = JSON.parse(text.slice(i, keyEnd));
    i = keyEnd;
    while (space(text[i])) i++;
    if (text[i++] !== ':') throw Error('invalid_metadata_record');
    while (space(text[i])) i++;
    const end = valueEnd(text, i);
    if (end === i) throw Error('invalid_metadata_record');
    if (Object.hasOwn(fields, key)) {
      const value = text.slice(i, end);
      const field = fields[key];
      if (typeof field === 'function') deferred.push([key,i,end]);
      else row[key] = field === true || !value.startsWith('{') ? JSON.parse(value) : selectObject(value, field);
    }
    i = end;
    while (space(text[i])) i++;
    if (text[i] === '}') return finish();
    if (text[i++] !== ',') throw Error('invalid_metadata_record');
  }
  throw Error('invalid_metadata_record');
}
const leaf = (...keys) => Object.fromEntries(keys.map(k => [k, true]));
const scheduleFields = { ...leaf('id','status','enabled','createdAt','nextRunAt','checkCount','matchCount','deduplicatedCount','admittedCount','unkeyedMatchCount','lastScheduledAt','gateErrorCount','lastGateReason'),
  gate:leaf('mode','snapshotSha256','cooldownSeconds','requiresDedupeKey'),
  cadence:leaf('everySeconds'), gateFailurePause: leaf('noticeState'), renewal:{ ...leaf('awaitingAt'),card:leaf('messageId') } };
export const occurrenceFields = leaf('scheduleId','status','runId','deliveredAt','scheduledAt');

export async function readStore(file, fields, keep, label) {
  let mode = 'start', quote = false, escape = false, depth = 0, saved = '';
  const output = [];
  const invalid = () => { throw Error(`invalid_${label}_ledger`); };
  for await (const chunk of createReadStream(file, { encoding:'utf8' })) {
    let from = depth ? 0 : -1;
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i];
      if (depth) {
        if (quote) {
          if (escape) escape = false;
          else if (c === '\\') escape = true;
          else if (c === '"') quote = false;
        } else if (c === '"') quote = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) {
          let row;
          try { row = selectObject(saved + chunk.slice(from, i + 1), fields); } catch { invalid(); }
          if (keep(row)) output.push(row);
          saved = ''; from = -1; mode = 'separator';
        }
      } else if (c === ' ' || c === '\n' || c === '\r' || c === '\t') continue;
      else if (mode === 'start' && c === '[') mode = 'first';
      else if ((mode === 'first' || mode === 'separator') && c === ']') mode = 'end';
      else if (mode === 'separator' && c === ',') mode = 'item';
      else if ((mode === 'first' || mode === 'item') && c === '{') { depth = 1; from = i; }
      else invalid();
    }
    if (depth) {
      saved += chunk.slice(from);
      if (saved.length > 8 * 1024 * 1024) invalid();
    }
  }
  if (mode !== 'end') invalid();
  return output;
}

const relevantSchedule = s => idPattern.test(s.id)
  && (s.enabled === true && s.status === 'active' || s.status === 'paused' && (s.renewal?.awaitingAt || s.gateFailurePause));

export async function readOrganizationIds(policyPath) {
  const raw = await readFile(policyPath, 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
  if (raw === null) return new Set();
  const policy = JSON.parse(raw);
  if (policy?.version !== 1 || !Array.isArray(policy.ids) || !policy.ids.every(id => typeof id === 'string' && idPattern.test(id))
      || new Set(policy.ids).size !== policy.ids.length) throw Error('invalid_organization_automation_policy');
  return new Set(policy.ids);
}

export async function readActiveScheduleMetadata(root, allowDetailsFor) {
  const active = s => s.enabled === true && s.status === 'active' && idPattern.test(s.id);
  const file = join(root, 'chat-recurring-schedules.json');
  return readStore(file, { ...leaf('id','status','enabled'), title: row => allowDetailsFor.has(row.id),
    createdByIdentityId: row => allowDetailsFor.has(row.id) }, active, 'schedules');
}

function gateAdmissions(schedule) {
  if (Number.isSafeInteger(schedule.admittedCount) && schedule.admittedCount >= 0) return schedule.admittedCount;
  if (!Number.isSafeInteger(schedule.matchCount) || schedule.matchCount < 0) return null;
  return Math.max(0, schedule.matchCount - (schedule.deduplicatedCount || 0));
}

export function inspectAutomation(schedules, triggers, { now, gateErrorDelta = {}, previousIssues = [], organizationIds = new Set(), daily = false, reviewStart = now - DAY, gateWeek = {}, deliveryFingerprints = new Map(), unchangedRounds = 3 }) {
  const relevant = nativeList(schedules, 'schedules').filter(relevantSchedule);
  const taskIds = new Set(relevant.map(s => s.id));
  const occurrences = new Map();
  for (const t of nativeList(triggers, 'triggers')) {
    if (!taskIds.has(t.scheduleId) || t.status !== 'delivered' || !runPattern.test(t.runId)) continue;
    // One successful admission per Run identity. Admission is not a verified Harness start.
    if (!occurrences.has(t.scheduleId)) occurrences.set(t.scheduleId, new Map());
    const at = ms(t.deliveredAt || t.scheduledAt);
    const rows = occurrences.get(t.scheduleId);
    if (!rows.has(t.runId) || at > rows.get(t.runId)) rows.set(t.runId, at);
  }
  const prior = new Map(previousIssues.map(row => [row.code + ':' + row.taskId, row]));
  const control = [], issues = [];
  const add = (taskId, code) => issues.push({ taskId, code,
    firstObservedAt: prior.get(code + ':' + taskId)?.firstObservedAt || iso(now) });
  for (const s of relevant) {
    const active = s.status === 'active';
    const managed = Boolean(s.renewal);
    const admissions = occurrences.get(s.id) || new Map();
    const recentAdmissions = [...admissions.values()].filter(t => t <= now && now - t < WINDOW).length;
    const reviewAdmissions = daily ? [...admissions.values()].filter(t => t > reviewStart && t <= now).length : 0;
    const ageOver = Number.isFinite(ms(s.createdAt)) && now - ms(s.createdAt) >= WINDOW;
    const next = ms(s.nextRunAt);
    const interval = Math.max(60, s.cadence?.everySeconds || 0) * 1000;
    const organization = organizationIds.has(s.id);
    if (active && !organization && !managed && (ageOver || admissions.size >= 7)) add(s.id, 'no_renewal_after_review_threshold');
    if (active && (!managed || organization) && recentAdmissions >= 24) add(s.id, 'high_agent_admissions_7d');
    if (active && Number.isFinite(next) && now - next >= Math.max(3 * interval, 15 * 60_000)) add(s.id, 'scheduler_overdue');
    if (active && !Number.isFinite(next)) add(s.id, 'missing_next_schedule');
    const repeated = (gateErrorDelta[s.id] || 0) >= 3;
    if (active && (daily && repeated || s.lastGateReason === 'gate_error'
      && (repeated || prior.has('repeated_gate_failure:' + s.id)))) add(s.id, 'repeated_gate_failure');
    if (active && s.gate?.mode === 'script') {
      const week = gateWeek[s.id];
      if (s.lastGateReason === 'gate_dedupe_key_missing') add(s.id, 'gate_dedupe_key_missing');
      if (!(s.gate.cooldownSeconds > 0) && week?.checks > 0 && week.unkeyed / week.checks > 0.9) {
        add(s.id, 'gate_over_90_percent_unkeyed_without_cooldown');
      }
      if (week?.checks > 0 && week.admitted / week.checks > 0.3) add(s.id, 'gate_high_match_rate_7d');
      if (ageOver && s.cadence?.everySeconds && s.checkCount >= 100 && gateAdmissions(s) === 0) {
        add(s.id, 'gate_long_running_zero_matches');
      }
      const lastAdmission = ms(s.lastScheduledAt);
      if (ageOver && recentAdmissions === 0 && (!Number.isFinite(lastAdmission) || now - lastAdmission >= WINDOW)) {
        add(s.id, 'gate_no_admissions_7d');
      }
    }
    const lastRuns = [...admissions].filter(([, at]) => at <= now && now - at <= 30 * DAY)
      .sort((a, b) => b[1] - a[1]).slice(0, unchangedRounds);
    if (active && lastRuns.length === unchangedRounds) {
      const fingerprints = lastRuns.map(([id]) => deliveryFingerprints.get(id));
      if (fingerprints[0] && fingerprints.every(fingerprint => fingerprint === fingerprints[0])) {
        add(s.id, 'delivery_fingerprint_unchanged');
      }
    }
    if (!active && s.gateFailurePause) add(s.id, 'paused_after_gate_failures');
    if (!active && s.gateFailurePause?.noticeState === 'no_verified_recipient') add(s.id, 'gate_failure_notice_recipient_unavailable');
    if (!active && s.renewal?.awaitingAt && !s.renewal.card?.messageId && now - ms(s.renewal.awaitingAt) >= HOUR) add(s.id, 'renewal_readback_missing_over_1h');
    control.push({ taskId: s.id, active, managed, organization, ageOver, awaitingRenewal: !active && Boolean(s.renewal?.awaitingAt), admissions: admissions.size, recentAdmissions, reviewAdmissions,
      gateErrorCount: Number.isSafeInteger(s.gateErrorCount) && s.gateErrorCount >= 0 ? s.gateErrorCount : 0 });
  }
  return { control, issues: issues.sort((a, b) => a.code.localeCompare(b.code) || a.taskId.localeCompare(b.taskId)) };
}

export function rollup(current, previous, now) {
  const counts = {};
  for (const {code} of current.issues) counts[code] = (counts[code] || 0) + 1;
  const active = current.control.filter(x => x.active);
  const oldKeys = new Set((previous?.issues || []).map(x => `${x.taskId}:${x.code}`));
  const newKeys = new Set(current.issues.map(x => `${x.taskId}:${x.code}`));
  return { observedAt: iso(now), active: active.length, managed: active.filter(x => x.managed).length,
    organizationActive: active.filter(x => x.organization).length,
    activeOver7d: active.filter(x => x.ageOver).length, activeAtLeast7Admissions: active.filter(x => x.admissions >= 7).length,
    waitingRenewal: current.control.filter(x => x.awaitingRenewal).length, issueCounts: counts,
    newIssueCount: previous ? [...newKeys].filter(k => !oldKeys.has(k)).length : null,
    noLongerDetectedCount: previous ? [...oldKeys].filter(k => !newKeys.has(k)).length : null };
}

export async function run({ root = join(homedir(), '.config', 'remotelab'), now = Date.now(), preview = false,
  policyPath = join(root, 'organization-automation-policy.json'), refresh = false, daily = false } = {}) {
  const path = join(root, 'automation-supervision.json');
  const read = async file => JSON.parse(await readFile(file, 'utf8'));
  const previous = await read(path).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
  const previousAt = ms(previous?.summary?.observedAt);
  const alreadySampled = daily ? previous?.summary?.cadence === 'daily' && beijingDay(previousAt) === beijingDay(now)
    : now - previousAt < 15 * 60_000;
  if (!preview && !refresh && alreadySampled) return null;
  const schedules = await readStore(join(root, 'chat-recurring-schedules.json'), scheduleFields, relevantSchedule, 'schedules');
  const activeIds = new Set(schedules.map(s => s.id));
  const triggers = await readStore(join(root, 'chat-triggers.json'), occurrenceFields,
    t => activeIds.has(t.scheduleId) && t.status === 'delivered' && runPattern.test(t.runId), 'triggers');
  // Daily samples are not exactly 24h apart. Use the closest checkpoint to
  // yesterday's cutoff, and never claim zero when no comparable baseline exists.
  const checkpoints = (previous?.checkpoints || []).filter(p => ms(p.at) > now - (daily ? 28 * HOUR : DAY) && ms(p.at) < now);
  const baseline = daily ? checkpoints.reduce((best,p) => !best || Math.abs(ms(p.at)-(now-DAY)) < Math.abs(ms(best.at)-(now-DAY)) ? p : best, null)
    : checkpoints[0];
  const oldest = baseline?.errors || {};
  const gateErrorDelta = Object.fromEntries(schedules.filter(s => Number.isSafeInteger(oldest[s.id])
    && Number.isSafeInteger(s.gateErrorCount) && s.gateErrorCount >= oldest[s.id]).map(s => [s.id, s.gateErrorCount - oldest[s.id]]));
  // Retain one snapshot per Beijing date, independent of the short error window.
  const gateDays = (previous?.gateDays || []).filter(p => ms(p.at) >= now - 9 * DAY && ms(p.at) < now);
  const weekOffset = p => Math.abs(ms(p.at) - (now - WINDOW));
  const week = gateDays.filter(p => weekOffset(p) <= 3 * HOUR)
    .reduce((best, p) => !best || weekOffset(p) < weekOffset(best) ? p : best, null);
  const gateWeek = Object.fromEntries(schedules.flatMap(s => {
    const before = week?.counters?.[s.id];
    const admitted = gateAdmissions(s);
    if (!before || before.gate !== s.gate?.snapshotSha256 || !Number.isSafeInteger(s.checkCount)
        || !Number.isSafeInteger(before.admitted) || admitted === null
        || s.checkCount < before.checks || admitted < before.admitted
        || admitted - before.admitted > s.checkCount - before.checks) return [];
    const checks = s.checkCount - before.checks;
    const unkeyed = s.unkeyedMatchCount - before.unkeyed;
    const comparableUnkeyed = before.cooldown === (s.gate.cooldownSeconds || 0)
      && Number.isSafeInteger(unkeyed) && unkeyed >= 0 && unkeyed <= checks;
    return [[s.id, { checks, admitted: admitted - before.admitted,
      ...(comparableUnkeyed ? { unkeyed } : {}) }]];
  }));
  const latest = new Map();
  for (const trigger of triggers) {
    const at = ms(trigger.deliveredAt || trigger.scheduledAt);
    if (!(at <= now && now - at <= 30 * DAY)) continue;
    const rows = latest.get(trigger.scheduleId) || [];
    if (rows.some(row => row.runId === trigger.runId)) continue;
    rows.push({ runId: trigger.runId, at });
    rows.sort((a, b) => b.at - a.at || b.runId.localeCompare(a.runId));
    latest.set(trigger.scheduleId, rows.slice(0, 3));
  }
  const deliveryFingerprints = new Map();
  for (const { runId } of [...latest.values()].flat()) {
    const evidence = await read(join(root, 'chat-runs', runId, 'automation-delivery-evidence.json'))
      .catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    if (/^[a-f0-9]{64}$/.test(evidence?.fingerprint || '')) deliveryFingerprints.set(runId, evidence.fingerprint);
  }
  const organizationIds = await readOrganizationIds(policyPath);
  const reviewStart = daily && baseline && now-ms(baseline.at)>=20*HOUR ? ms(baseline.at) : now-DAY;
  const current = inspectAutomation(schedules, triggers, { now, gateErrorDelta, previousIssues: previous?.issues, organizationIds, daily, reviewStart, gateWeek, deliveryFingerprints });
  const summary = rollup(current, previous, now);
  if (daily) {
    const active = current.control.filter(s => s.active);
    const comparable = active.filter(s => Object.hasOwn(gateErrorDelta,s.taskId));
    summary.cadence = 'daily';
    summary.reviewWindow = { start: iso(reviewStart), end: iso(now), observedAdmissions: active.reduce((n,s)=>n+s.reviewAdmissions,0),
      countersFrom: baseline?.at || null, trackedGateCounters: comparable.length,
      gateErrors: comparable.length ? comparable.reduce((n,s)=>n+gateErrorDelta[s.taskId],0) : null };
  }
  if (!preview) {
    checkpoints.push({ at: iso(now), errors: Object.fromEntries(current.control.map(x => [x.taskId, x.gateErrorCount])) });
    if (!gateDays.some(p => beijingDay(ms(p.at)) === beijingDay(now))) {
      gateDays.push({ at: iso(now), counters: Object.fromEntries(schedules.filter(s => s.gate?.mode === 'script'
        && Number.isSafeInteger(s.checkCount) && gateAdmissions(s) !== null)
        .map(s => [s.id, { gate: s.gate.snapshotSha256, checks: s.checkCount, admitted: gateAdmissions(s),
          cooldown: s.gate.cooldownSeconds || 0, unkeyed: s.unkeyedMatchCount }])) });
    }
    const tmp = path + `.${process.pid}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify({ summary, issues: current.issues, gateDays, checkpoints: checkpoints.slice(-96) }) + '\n', { mode: 0o600, flag: 'wx' });
      await rename(tmp, path);
    } finally { await rm(tmp, { force: true }); }
  }
  return summary;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const summary = await run({ preview: process.argv.includes('--preview'), daily: process.argv.includes('--daily') });
    if (summary) console.log(JSON.stringify(summary));
  } catch (err) {
    console.error('automation-supervision sampling failed:', err.code || (err.message.startsWith('invalid_') ? err.message : err.name));
    process.exitCode = 1;
  }
}
