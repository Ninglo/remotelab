import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectAutomation, readActiveScheduleMetadata, readOrganizationIds, rollup, run } from '../scripts/automation-supervision.mjs';

const now = Date.parse('2026-12-07T08:00:00Z');
const iso = v => new Date(v).toISOString();
const hour = 3_600_000;
const [legacy, young, ok, skipped, delayed, pending, paused] = '1234567'.split('').map(c => 'sch_' + c.repeat(24));
const shape = (id, extra) => ({ id, status: 'active', enabled: true, nextRunAt: iso(now + hour),
  createdAt: iso(now - hour), title: 'do not project this title', text: 'do not project this text', ...extra });
const rows = [shape(legacy,{createdAt:iso(now-168*hour),gateErrorCount:5,lastGateReason:'gate_error'}),
  shape(young,{}), shape(ok,{renewal:{batch:1}}), shape(skipped,{lastGateReason:'condition_not_met',gateErrorCount:40}),
  shape(delayed,{nextRunAt:iso(now-hour),cadence:{everySeconds:300}}),
  shape(pending,{status:'paused',enabled:false,renewal:{awaitingAt:iso(now-hour)}}),
  shape(paused,{status:'paused',enabled:false,createdAt:iso(now-300*hour)})];
const occ = Array.from({length:24}, (_,i)=>({scheduleId:young,status:'delivered',runId:'run_'+(i+1).toString(16).padStart(24,'0'),deliveredAt:iso(now-hour)}));
occ.push({...occ[0]},{...occ[1],status:'cancelled'});

test('finds review gaps, cost candidates, scheduler and confirmation failures; excludes ordinary skips and inactive tasks', () => {
  const initial=inspectAutomation(rows, occ, { now, gateErrorDelta:{[legacy]:3,[skipped]:100} });
  const a=rollup(initial,null,now);
  assert.equal(a.active,5);
  assert.equal(a.managed,1);
  assert.equal(a.activeAtLeast7Admissions,1);
  assert.equal(initial.control.find(i=>i.taskId===young).admissions,24);
  assert.deepEqual(a.issueCounts,{high_agent_admissions_7d:1,no_renewal_after_review_threshold:2,
    renewal_readback_missing_over_1h:1,repeated_gate_failure:1,scheduler_overdue:1});
  assert.equal(a.newIssueCount,null);
  assert(!JSON.stringify(initial).includes('do not project'));
  const next=inspectAutomation(rows,occ,{now:now+60_000,previousIssues:initial.issues});
  assert.deepEqual(next.issues,initial.issues);
  assert.equal(rollup(next,{issues:initial.issues},now+60_000).newIssueCount,0);
  const after=inspectAutomation(rows.map(x=>x.id===legacy?{...x,lastGateReason:'condition_not_met'}:x),occ,{now,previousIssues:initial.issues});
  assert.equal(rollup(after,{issues:initial.issues},now).noLongerDetectedCount,1);
});

test('organization policy only exempts routine renewal review; retains other monitoring and bounds title projection',async()=>{
  const result=inspectAutomation(rows,occ,{now,organizationIds:new Set([legacy,young,delayed]),gateErrorDelta:{[legacy]:3}});
  const summary=rollup(result,null,now);
  assert.equal(summary.organizationActive,3);assert.equal(summary.active,5);
  assert.deepEqual(summary.issueCounts,{high_agent_admissions_7d:1,renewal_readback_missing_over_1h:1,repeated_gate_failure:1,scheduler_overdue:1});
  assert(inspectAutomation(rows,occ,{now,organizationIds:new Set([legacy])}).issues.some(i=>i.taskId===young&&i.code==='no_renewal_after_review_threshold'));
  const root=await mkdtemp(join(tmpdir(),'org-policy-test-'));
  try {
    const policy=join(root,'policy.json');
    assert.equal((await readOrganizationIds(policy)).size,0);
    await writeFile(policy,JSON.stringify({version:1,ids:[legacy,legacy]}));
    await assert.rejects(readOrganizationIds(policy),/invalid_organization_automation_policy/);
    await writeFile(join(root,'chat-recurring-schedules.json'),JSON.stringify([{title:'known',createdByIdentityId:'owner',...shape(legacy,{title:'known'})},shape(young,{createdByIdentityId:'hidden'}),rows.at(-1)]));
    const result=await readActiveScheduleMetadata(root,new Set([legacy]));
    assert.deepEqual(result,[{id:legacy,status:'active',enabled:true,title:'known',createdByIdentityId:'owner'},{id:young,status:'active',enabled:true}]);
  } finally {await rm(root,{recursive:true,force:true});}
});

test('daily review counts errors even if the latest check is healthy, and keeps jittered day-to-day coverage',async()=>{
  const root=await mkdtemp(join(tmpdir(),'daily-supervision-test-'));
  const put=(name,x)=>writeFile(join(root,name),JSON.stringify(x));
  try {
    await put('chat-recurring-schedules.json',rows.map(s=>({...s,gateErrorCount:0})));
    await put('chat-triggers.json',occ);
    const first=await run({root,now:now-24*hour-2000,daily:true});
    assert.equal(first.reviewWindow.gateErrors,null);
    await put('chat-recurring-schedules.json',rows.map(s=>s.id===legacy?{...s,gateErrorCount:4,lastGateReason:'condition_not_met'}:{...s,gateErrorCount:0}));
    const second=await run({root,now,daily:true});
    assert.equal(second.cadence,'daily');assert.equal(second.reviewWindow.countersFrom,first.observedAt);
    assert.equal(second.reviewWindow.gateErrors,4);assert.equal(second.reviewWindow.observedAdmissions,24);
    assert.equal(second.issueCounts.repeated_gate_failure,1);
    assert.equal(await run({root,now:now+2*hour,daily:true}),null);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('persisted snapshot is throttled, preview is read-only, source failure preserves last good observation', async () => {
  const root=await mkdtemp(join(tmpdir(),'automation-supervision-test-'));
  const put=(name,x)=>writeFile(join(root,name),JSON.stringify(x));
  const state=()=>readFile(join(root,'automation-supervision.json'),'utf8');
  try {
    await put('chat-recurring-schedules.json', rows);
    await put('chat-triggers.json', [{...occ[0], context: '\\"}\n🧪'.repeat(30000)}, ...occ]);
    const first=await run({root,now});
    assert.equal(first.activeAtLeast7Admissions,1);
    const before=await state();
    assert(!before.includes('🧪'));
    assert.equal(await run({root,now:now+60_000}),null);
    assert((await run({root,now:now+1000,preview:true})).observedAt!==iso(now));
    assert.equal(await state(),before);
    await put('chat-triggers.json',{});
    await assert.rejects(run({root,now:now+hour}), /invalid_triggers_ledger/);
    assert.equal(await state(),before);
  } finally { await rm(root,{recursive:true,force:true}); }
});

test('reads gate and confirmed delivery metadata from the native ledgers without retaining payload text', async () => {
  const root = await mkdtemp(join(tmpdir(), 'automation-value-signals-'));
  const put = (name, data) => writeFile(join(root, name), JSON.stringify(data));
  try {
    const gate = { mode: 'script', snapshotSha256: 'f'.repeat(64), source: 'private gate body' };
    const monitored = shape(legacy, { gate, checkCount: 140, matchCount: 110, deduplicatedCount: 65, unkeyedMatchCount: 100, createdAt: iso(now - 200 * hour) });
    await put('chat-recurring-schedules.json', [monitored, shape(ok, { gate, checkCount: 100, matchCount: 0,
      cadence: { everySeconds: 60 }, createdAt: iso(now - 200 * hour) })]);
    const triggers = occ.slice(0, 3).map((trigger, i) => ({ ...trigger, scheduleId: legacy, deliveredAt: iso(now - i * hour) }));
    await put('chat-triggers.json', triggers);
    for (const trigger of triggers) {
      const folder = join(root, 'chat-runs', trigger.runId);
      await mkdir(folder, { recursive: true });
      await put(join('chat-runs', trigger.runId, 'automation-delivery-evidence.json'), { fingerprint: 'a'.repeat(64) });
    }
    const stateFile = 'automation-supervision.json';
    await put(stateFile, { gateDays: [{ at: iso(now - 168 * hour), counters: {
      [legacy]: { checks: 40, admitted: 14, unkeyed: 5, cooldown: 0, gate: gate.snapshotSha256 },
    } }] });
    const result = await run({ root, now, daily: true });
    for (const code of ['gate_high_match_rate_7d', 'gate_long_running_zero_matches', 'gate_over_90_percent_unkeyed_without_cooldown', 'delivery_fingerprint_unchanged']) {
      assert.equal(result.issueCounts[code], 1);
    }
    const state = await readFile(join(root, stateFile), 'utf8');
    assert.doesNotMatch(state, /private gate body|do not project/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
