import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_DIR } from '../lib/config.mjs';
import { findIdentity, getAuthReadSnapshot } from '../lib/auth-config.mjs';
import { canReadAutomation } from './session-access.mjs';
import { listRecurringSchedules } from './recurring-schedules.mjs';
import { listTriggers } from './triggers.mjs';
import { queryUsageLedger } from './usage-ledger.mjs';

const date = x => Number.isFinite(Date.parse(x)) ? x : null;
const text = x => typeof x === 'string' ? x.trim().replace(/\s+/g,' ').slice(0,160) : '';
const runId = /^run_[a-f0-9]{24}$/;
const MIN_DATE = Date.UTC(2020, 0, 1);
const defaultRead = async name => JSON.parse(await readFile(join(CONFIG_DIR, name), 'utf8'));
const optional = async (read, name) => { try { return await read(name); } catch(e) { if (e.code === 'ENOENT') return null; throw e; } };

export async function readAutomationInventory(actor, { getSchedules=listRecurringSchedules, getTriggers=listTriggers,
  getUsage=queryUsageLedger, document=getAuthReadSnapshot(), read=defaultRead, now=Date.now() }={}) {
  // Use only the registered author; do not infer a creator/permission from a shared source Session.
  const visible = (await getSchedules()).filter(s => (s.enabled === true && s.status === 'active' || s.status === 'paused')
    && canReadAutomation(actor, s, document));
  const byTask = new Map(visible.map(s => [s.id, new Set()]));
  const attribution = new Map(), ambiguous = new Set();
  const [triggers, supervisor, display] = await Promise.all([visible.length ? getTriggers() : [],
    optional(read,'automation-supervision.json').catch(()=>null), optional(read,'automation-inventory-labels.json').catch(()=>null)]);
  for (const t of triggers) {
    if (!runId.test(t.runId || '') || !t.scheduleId) continue;
    if (byTask.has(t.scheduleId)) byTask.get(t.scheduleId).add(t.runId);
    // Ambiguity is checked against every native occurrence, including hidden ones.
    if (attribution.has(t.runId) && attribution.get(t.runId) !== t.scheduleId) ambiguous.add(t.runId);
    attribution.set(t.runId, t.scheduleId);
  }
  const ids = [...new Set([...byTask.values()].flatMap(all => [...all]).filter(id => !ambiguous.has(id)))];
  const runs = new Map();
  let usageAvailable = true;
  if (ids.length) {
    try {
      // Native Run IDs, not all usage in a potentially shared Session. A single
      // bounded lifetime read (this instance began after MIN_DATE), not one query per row.
      const result = await getUsage({ startMs:MIN_DATE, endMs:now, runIds:ids, top:ids.length });
      for (const row of result.topRuns || []) if (Number.isSafeInteger(row.totalTokens)
        && row.totalTokens >= 0) runs.set(row.runId,row.totalTokens);
    } catch { usageAvailable = false; }
  }
  const observedAt = date(supervisor?.summary?.observedAt);
  const validityMs = supervisor?.summary?.cadence === 'daily' ? 26*60*60_000 : 30*60_000;
  const fresh = Boolean(observedAt && now >= Date.parse(observedAt) && now-Date.parse(observedAt)<=validityMs);
  const monitorIssues = new Map();
  if(fresh) for (const item of supervisor?.issues || []) if (byTask.has(item.taskId)) {
    if (!monitorIssues.has(item.taskId)) monitorIssues.set(item.taskId, []);
    monitorIssues.get(item.taskId).push(item.code);
  }
  return { asOf:new Date(now).toISOString(), observation:{observedAt,fresh}, tasks:visible.map(s => {
    const recorded = byTask.get(s.id);
    const measured = [...recorded].filter(id => runs.has(id));
    const owner = findIdentity(document,s.createdByIdentityId)?.person;
    const approvedLabel = display?.tasks?.[s.id];
    return {
      id:s.id,title:text(s.title)||'未命名自动化',summary:approvedLabel?.title===s.title ? text(approvedLabel.summary) : '',
      creator:text(owner?.name || owner?.handle), createdAt:date(s.createdAt), state:s.status,
      schedule:s.cadence?.type==='interval' ? { type:'interval', everySeconds:s.cadence.everySeconds }
        : { type:'cron', cron:text(s.cron), timezone:text(s.timezone) },
      gateMode:s.gate?.mode==='script'?'script':'direct', idleWake:s.wakeOn?.includes('foreground_idle')===true,
      minIdleSeconds: Number.isSafeInteger(s.automationPolicy?.minIdleSeconds) ? s.automationPolicy.minIdleSeconds : 0,
      cooldownSeconds: Number.isSafeInteger(s.gate?.cooldownSeconds) ? s.gate.cooldownSeconds : 0,
      endsAt:date(s.lifetime?.endsAt), maxExecutions:Number.isSafeInteger(s.lifetime?.maxExecutions)?s.lifetime.maxExecutions:0,
      awaitingRenewal:!!s.renewal?.awaitingAt, flags:monitorIssues.get(s.id)||[],
      usage:{ total:measured.length?measured.reduce((n,id)=>n+runs.get(id),0):null, measuredRuns:measured.length, recordedRuns:recorded.size, available:usageAvailable },
    };
  }).sort((a,b)=>Number(b.state==='active')-Number(a.state==='active')
    || Number(b.flags.length>0)-Number(a.flags.length>0) || (b.usage.total ?? -1)-(a.usage.total ?? -1) || a.title.localeCompare(b.title,'zh-CN')) };
}
