#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { readStore } from './automation-supervision.mjs';

const execute = promisify(execFile);
const idPattern = /^sch_[a-f0-9]{24}$/;
const DAY = 86_400_000;
const metadata = (...keys) => Object.fromEntries(keys.map(key => [key, true]));

export async function planScheduleLifecycleMigration({ root, cohort, now = Date.now(), jq = 'jq' }) {
  const selected = new Map();
  for (const entry of cohort) {
    if (!idPattern.test(entry.id) || selected.has(entry.id)
        || !['periodic_output', 'bounded_wait', 'pending_owner', 'restricted'].includes(entry.disposition)) {
      throw Error('Invalid schedule migration selection');
    }
    selected.set(entry.id, entry);
  }
  const active = row => row.enabled === true && row.status === 'active';
  const mayReadDetails = row => active(row) && selected.has(row.id) && selected.get(row.id).disposition !== 'restricted';
  const rows = await readStore(join(root, 'chat-recurring-schedules.json'), {
    ...metadata('id', 'enabled', 'status'),
    title: mayReadDetails, createdByIdentityId: mayReadDetails,
    lifecycle: metadata('class'),
    renewal: metadata('batch', 'startedAt', 'awaitingAt'),
    lifetime: metadata('mode', 'endsAt', 'maxChecks', 'maxExecutions'),
  }, active, 'schedules');
  const auth = await execute(jq, ['-c',
    '[.people[] | {id, name, identities: [.identities[]? | {id}]}]', join(root, 'auth.json')]);
  const people = new Map();
  for (const person of JSON.parse(auth.stdout)) {
    for (const { id } of person.identities) {
      if (people.has(id)) throw Error('Duplicate auth identity in migration owner map');
      if (/^person_[\w-]+$/.test(person.id)) people.set(id, { id: person.id, name: person.name });
    }
  }
  const at = new Date(now).toISOString();
  const plan = rows.map(row => {
    const entry = selected.get(row.id);
    if (!entry) return { id: row.id, state: 'outside_cohort', reason: '未列入本批迁移' };
    if (entry.disposition === 'restricted') return { id: row.id, state: 'restricted', reason: entry.reason };
    const identityId = row.createdByIdentityId;
    const owner = identityId === 'identity_system' || entry.disposition === 'pending_owner' ? null : people.get(identityId);
    const base = { id: row.id, title: row.title || '', owner: owner ?? null };
    if (!owner) return { ...base, state: 'pending_owner', reason: entry.reason || '原始身份未映射到 Person' };
    if (row.lifecycle || row.renewal?.awaitingAt) return { ...base, state: 'already_managed', reason: '已有生命周期或待处理复查' };
    const bounded = entry.disposition === 'bounded_wait';
    if (!['gate_match', 'cadence'].includes(entry.agentWake)) throw Error(`Missing wake mode for ${row.id}`);
    if (!bounded && row.lifetime?.mode === 'bounded') throw Error(`Cannot remove a bounded lifetime from ${row.id}`);
    if (bounded && row.lifetime?.endsAt && !(Date.parse(row.lifetime.endsAt) > now)) {
      return { ...base, state: 'elapsed', reason: '原截止已过，先核对调度状态' };
    }
    const lifecycle = { owner: owner.id, class: entry.disposition,
      agentWake: entry.agentWake, childBudget: 0,
      ...(!bounded ? { reviewDays: 14 } : {}) };
    const lifetime = bounded ? { ...row.lifetime, mode: 'bounded',
      endsAt: row.lifetime?.endsAt || new Date(now + 7 * DAY).toISOString() } : { mode: 'continuous' };
    return { ...base, state: 'proposal', lifecycle, lifetime, renewal: { startedAt: at },
      ...(entry.reason ? { reason: entry.reason } : {}) };
  });
  const observed = new Set(rows.map(row => row.id));
  for (const id of selected.keys()) {
    if (!observed.has(id)) plan.push({ id, state: 'not_active_at_snapshot', reason: '快照中已非 active' });
  }
  return { dryRun: true, at, activeCount: rows.length, cohortSize: selected.size, plan };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [root, cohortPath] = process.argv.slice(2);
  if (!root || !cohortPath || process.argv.length !== 4) {
    console.error('Usage: node scripts/plan-schedule-lifecycle-migration.mjs <config-dir> <cohort-json>');
    process.exitCode = 2;
  } else {
    const cohort = JSON.parse(await readFile(cohortPath, 'utf8'));
    const result = await planScheduleLifecycleMigration({ root, cohort });
    console.log(JSON.stringify(result, null, 2));
  }
}
