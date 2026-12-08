import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const home = await mkdtemp(join(tmpdir(), 'automation-lifecycle-'));
setIsolatedTestHome(home);

try {
  const { normalizeLifecycle, lifecycleReview } = await import('../lib/automation-lifecycle.mjs');
  const { createRecurringSchedule, getRecurringSchedule, materializeDueRecurringSchedulesNow,
    applyScheduleRenewal, updateRecurringSchedule } = await import('../chat/recurring-schedules.mjs');
  const { createTrigger } = await import('../chat/triggers.mjs');
  const { createSession } = await import('../chat/session-manager.mjs');
  const { requests } = await import('../chat/requests.mjs');
  const { inspectAutomation } = await import('../scripts/automation-supervision.mjs');
  const { buildScheduleRenewalCard } = await import('../connectors/feishu/automation-cards.mjs');
  const DAY = 86400_000;
  const now = Date.now(), iso = offset => new Date(now + offset).toISOString();
  const source = await createSession(home, 'codex', 'Fixture');
  const execution = await createSession(home, 'codex', 'Automation fixture');
  const owner = 'person_fixture';
  const base = { sourceSessionId: source.id, sessionTemplate: { folder: home, tool: 'codex' },
    text: 'Fixture', everySeconds: 10 };
  const periodicPolicy = { owner, class: 'periodic_output', reviewDays: 14, agentWake: 'cadence' };
  const boundedPolicy = { owner, class: 'bounded_wait', agentWake: 'gate_match', expectedSeconds: 120 };
  const criticalPolicy = { owner, class: 'critical_monitor', agentWake: 'gate_match', reviewDays: 28, backupOwner: 'person_backup' };
  const unguarded = { mode: 'script', runtime: 'node', source: "console.log('no')" };
  const script = { ...unguarded, cooldownSeconds: 1 };
  await assert.rejects(createRecurringSchedule({ ...base, gate: unguarded, lifecycle: boundedPolicy }, { now }), /cooldownSeconds/);
  await assert.rejects(createRecurringSchedule(base, { admit: true, parent: null }), /lifecycle.owner/);
  assert.throws(() => normalizeLifecycle({ lifecycle: { ...periodicPolicy, reviewDays: 1 } }, { now }), /must be 14/);
  assert.throws(() => normalizeLifecycle({ lifecycle: { ...boundedPolicy, expectedSeconds: undefined }, gate: script }, { now }), /requires/);
  assert.throws(() => normalizeLifecycle({ lifecycle: { ...boundedPolicy, expectedSeconds: undefined, terminal: 'Done' },
    gate: script, lifetime: { maxExecutions: 1 } }, { now }), /requires a time limit/);
  const atTime = { owner, class: 'bounded_wait', agentWake: 'at_time' };
  const scheduledAt = iso(30_000);
  assert.throws(() => normalizeLifecycle({ lifecycle: atTime, scheduledAt }, { now, oneTime: true }), /requires a time limit/);
  assert.equal(normalizeLifecycle({ lifecycle: atTime, scheduledAt, lifetime: { endsAt: iso(60_000) } },
    { now, oneTime: true }).lifetime.endsAt, iso(60_000));
  const bounded = await createRecurringSchedule({ ...base, gate: script, lifecycle: boundedPolicy }, { now });
  assert.equal(bounded.lifetime.endsAt, iso(180_000));
  const terminal = await createRecurringSchedule({ ...base, lifecycle: { ...boundedPolicy, terminal: 'Fixture complete' },
    gate: { ...script, source: 'console.log(JSON.stringify({ trigger: false, terminal: true }))' } }, { now });
  const idle = { ...bounded, lifecycle: { ...periodicPolicy, agentWake: 'gate_match' },
    renewal: { startedAt: iso(0) }, lastScheduledAt: iso(DAY), lastMatchedAt: iso(8 * DAY - 1000) };
  assert.equal(lifecycleReview(idle, now + 7 * DAY).due, false);
  assert.deepEqual(lifecycleReview(idle, now + 8 * DAY), { due: true, expiresAt: iso(15 * DAY) });
  assert.equal(lifecycleReview({ ...idle, renewal: { startedAt: iso(7 * DAY) } }, now + 8 * DAY).due, false);
  const periodic = await createRecurringSchedule({ ...base, lifecycle: periodicPolicy }, { now });
  const checks = join(home, 'gate-ticks');
  const critical = await createRecurringSchedule({ ...base, lifecycle: criticalPolicy, gate: { ...script,
    source: `require('node:fs').appendFileSync(${JSON.stringify(checks)}, 'check\\n'); console.log('yes');` } }, { now });

  const reminder = [], notices = [], agent = [];
  const tick = offset => materializeDueRecurringSchedulesNow({ now: now + offset,
    createScheduledTrigger: async row => { agent.push(row); },
    publishScheduleRenewal: async row => { reminder.push(row); },
    publishLifecycleNotice: async (row, notice) => { notices.push({ id: row.id, notice }); },
  });
  await tick(90_000);
  assert.equal((await getRecurringSchedule(terminal.id)).status, 'completed');
  assert.equal(reminder.find(row => row.id === bounded.id).renewal.expiresAt, iso(180_000));
  await tick(180_000);
  assert.equal((await getRecurringSchedule(bounded.id)).status, 'completed');
  assert.equal(agent.filter(row => row.scheduleId === bounded.id || row.scheduleId === terminal.id).length, 0);
  await tick(14 * DAY);
  assert.equal((await getRecurringSchedule(periodic.id)).status, 'active');
  assert.equal(reminder.find(row => row.id === periodic.id).renewal.expiresAt, iso(21 * DAY));
  await tick(21 * DAY);
  const paused = await getRecurringSchedule(periodic.id);
  assert.equal(paused.status, 'paused');
  const resumed = await applyScheduleRenewal(periodic.id, paused.renewal.version, 'renew', { now: now + 21 * DAY, actorPersonId: owner });
  assert.equal(resumed.status, 'active');

  await tick(28 * DAY);
  assert.equal(reminder.find(row => row.id === critical.id).renewal.expiresAt, iso(21 * DAY));
  const before = agent.filter(row => row.scheduleId === critical.id).length;
  const ticksBefore = (await readFile(checks, 'utf8')).split('\n').length;
  await tick(35 * DAY);
  await tick(35 * DAY + 10_000);
  const degraded = await getRecurringSchedule(critical.id);
  assert.equal(degraded.status, 'active');
  assert.equal(degraded.admittedCount, before);
  assert.equal(degraded.renewal.degradedAt, iso(21 * DAY));
  assert.equal(agent.filter(row => row.scheduleId === critical.id).length, before);
  assert.equal((await readFile(checks, 'utf8')).split('\n').length, ticksBefore + 2);
  assert.deepEqual(notices.filter(row => row.id === critical.id).map(row => row.notice), ['degraded', 'alert']);
  await applyScheduleRenewal(critical.id, degraded.renewal.version, 'receipt', { chatId: 'fixture', messageId: 'card' });
  const recategorized = await applyScheduleRenewal(critical.id, degraded.renewal.version, 'renew', {
    now: now + 35 * DAY + 20_000, chatId: 'fixture', messageId: 'card',
  });
  assert.equal(recategorized.lifecycle.class, 'periodic_output');
  assert.equal(recategorized.lifecycle.reviewDays, 14);
  const keyed = await createRecurringSchedule({ ...base, lifecycle: { ...periodicPolicy, agentWake: 'gate_match' },
    gate: { ...unguarded, requiresDedupeKey: true } }, { now: now + 39 * DAY });
  const gateTick = (second, gateResult, deduplicated) => materializeDueRecurringSchedulesNow({
    now: now + 39 * DAY + second * 1000,
    countOpenScheduleTriggers: async id => id === keyed.id ? 0 : 99,
    runGate: async () => gateResult,
    createScheduledTrigger: async payload => { agent.push(payload); return { deduplicated }; },
  });
  await gateTick(10, { trigger: true }, false);
  assert.equal((await getRecurringSchedule(keyed.id)).lastGateReason, 'gate_dedupe_key_missing');
  assert(!agent.some(row => row.scheduleId === keyed.id));
  await gateTick(20, { trigger: true, dedupeKey: 'same' }, false);
  await gateTick(30, { trigger: true, dedupeKey: 'same' }, true);
  const counted = await getRecurringSchedule(keyed.id);
  assert.equal(counted.matchCount, 2);
  assert.equal(counted.admittedCount, 1);
  assert.equal(counted.deduplicatedCount, 1);
  assert.equal(counted.lastScheduledAt, iso(39 * DAY + 20_000));
  assert.equal(counted.unkeyedMatchCount, 0);
  const failing = await createRecurringSchedule({ ...base, gate: script }, { now: now + 40 * DAY });
  const failures = [];
  let check = 0;
  const failTick = (seconds, blocked = false) => materializeDueRecurringSchedulesNow({
    now: now + 40 * DAY + seconds * 1000,
    gateFailurePauseThreshold: { checks: 2, spanMs: 20_000 },
    createScheduledTrigger: async () => {},
    countOpenScheduleTriggers: async id => id !== failing.id || blocked ? 99 : 0,
    runGate: async () => {
      if (++check === 2) return { trigger: false };
      throw Error('private script error details');
    },
    publishGateFailureNotice: async row => {
      failures.push(row.gateFailurePause.version);
      if (failures.length === 1) throw Error('temporary outbox test failure');
      return true;
    },
  });
  await failTick(10);
  await failTick(20);
  assert.equal((await getRecurringSchedule(failing.id)).gateFailureStreak, undefined);
  await failTick(30);
  await failTick(40);
  assert.equal((await getRecurringSchedule(failing.id)).status, 'active');
  await failTick(50, true);
  await failTick(60);
  const failurePause = await getRecurringSchedule(failing.id);
  assert.equal(failurePause.status, 'paused');
  assert.equal(failurePause.gateFailurePause.count, 3);
  assert.equal(failurePause.nextRunAt, '');
  await failTick(70);
  await failTick(80);
  await failTick(370);
  await failTick(380);
  assert.deepEqual(failures, [failurePause.gateFailurePause.version, failurePause.gateFailurePause.version]);
  assert.equal((await getRecurringSchedule(failing.id)).gateFailurePause.noticeState, 'queued');
  const recovered = await updateRecurringSchedule(failing.id, { status: 'active' }, { now: now + 40 * DAY + 390_000 });
  assert.equal(recovered.status, 'active');
  assert.equal(recovered.gateFailureStreak, undefined);
  console.log('准入拒绝、1.5 倍默认截止、脚本终态、50% 提醒、14/28 天提醒和三类到期动作通过');
  console.log('降级后原脚本再执行两次，Agent 数不变；备份升级与异常固定通知各一次');

  const parent = await createRecurringSchedule({ ...base, gate: script, lifetime: { maxChecks: 2 },
    lifecycle: { ...boundedPolicy, childBudget: 1 } }, { now });
  await requests.accept({ sessionId: execution.id, requestId: 'automated', text: 'Fixture',
    options: { internalOperation: 'trigger_delivery', scheduleId: parent.id } });
  const triggerInput = { ...base, sourceSessionId: execution.id, sourceRequestId: 'automated', scheduledAt: iso(30_000) };
  await assert.rejects(createTrigger({ ...triggerInput, scheduledAt: iso(200_000) }, { admit: true }), /deadline/);
  const children = await Promise.allSettled([createTrigger(triggerInput, { admit: true }), createTrigger(triggerInput, { admit: true })]);
  assert.equal(children.filter(x => x.status === 'fulfilled').length, 1);
  assert.match(children.find(x => x.status === 'rejected').reason.message, /budget exhausted/);
  const child = children.find(x => x.status === 'fulfilled').value;
  assert.equal(child.lineage.parentId, parent.id);
  assert.equal(child.lineage.endsAt, parent.lifetime.endsAt);
  assert.deepEqual(child.lineage.limits, { maxChecks: 1 });
  await requests.accept({ sessionId: execution.id, requestId: 'human', text: 'Fixture' });
  const humanTrigger = await createTrigger({ ...triggerInput, sourceRequestId: 'human' }, { admit: true });
  assert.equal(humanTrigger.lineage, undefined);
  console.log('父截止与剩余检查预算已继承；并发超限拒绝；真人一次性接续成功');

  const old = iso(-8 * DAY);
  const s1 = { id: 'sch_' + 'a'.repeat(24), status: 'active', enabled: true, createdAt: old, checkCount: 100, matchCount: 0,
    gate: { mode: 'script' }, cadence: { everySeconds: 10 }, nextRunAt: iso(10_000) };
  const s2 = { ...s1, id: 'sch_' + 'b'.repeat(24), matchCount: 40 };
  const recent = [1, 2, 3].map(i => ({ scheduleId: s2.id, runId: 'run_' + String(i).repeat(24), status: 'delivered', deliveredAt: iso(-i * 1000) }));
  const fingerprints = new Map(recent.map(row => [row.runId, 'a'.repeat(64)]));
  const issues = inspectAutomation([s1, s2], recent, { now, deliveryFingerprints: fingerprints,
    gateWeek: { [s2.id]: { checks: 100, admitted: 31 } } }).issues;
  for (const code of ['gate_high_match_rate_7d', 'gate_long_running_zero_matches', 'delivery_fingerprint_unchanged']) {
    assert(issues.some(issue => issue.code === code), code);
    console.log(`查看器识别 ${code}`);
  }
  const suppressed = inspectAutomation([{ ...s2, matchCount: 7046, deduplicatedCount: 7046 }], [],
    { now, gateWeek: { [s2.id]: { checks: 100, admitted: 0 } } }).issues;
  assert(suppressed.some(row => row.code === 'gate_long_running_zero_matches'));
  assert(suppressed.some(row => row.code === 'gate_no_admissions_7d'));
  assert(!suppressed.some(row => row.code === 'gate_high_match_rate_7d'));
  const unknown = inspectAutomation([s2], recent, { now, gateWeek: { [s2.id]: { checks: 100, admitted: 30 } } }).issues;
  assert(!unknown.some(row => ['gate_high_match_rate_7d', 'delivery_fingerprint_unchanged'].includes(row.code)));
  const fixture = ['bounded_wait','periodic_output','critical_monitor'].map(kind => buildScheduleRenewalCard({
    title: '施工样例 · 未创建任务', key: 'a'.repeat(24), version: 'b'.repeat(24), class: kind,
    expiresAt: '2026-12-21T12:00:00Z',
    evidence: '执行 162 次 · Agent 唤起 3 次\n新增结论：缺失 · 告警后有人处理：缺失\nToken：12,421（覆盖 2 次）\n费用：缺失',
  }));
  assert.match(JSON.stringify(fixture), /若不回复.*关闭 Agent 唤起/);
  if (process.env.AUTOMATION_FIXTURE_OUTPUT) {
    await writeFile(process.env.AUTOMATION_FIXTURE_OUTPUT, JSON.stringify(fixture, null, 2) + '\n');
  }
} finally {
  await rm(home, { recursive: true, force: true });
}
