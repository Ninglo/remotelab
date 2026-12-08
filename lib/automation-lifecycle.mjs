const DAY = 86400_000;
const positive = n => Number.isSafeInteger(n) && n > 0;
const text = v => typeof v === 'string' ? v.trim() : '';
const time = v => Date.parse(v || '');
const iso = v => new Date(v).toISOString();
const reviewDays = { periodic_output: 14, critical_monitor: 28 };

export const lifecycleAction = {
  bounded_wait: '自然结束',
  periodic_output: '暂停并保留历史',
  critical_monitor: '关闭 Agent 唤起，保留脚本检测和固定告警，并通知备份责任人',
};

export function requireGateWakeControl(gate) {
  if (!(gate.cooldownSeconds > 0) && gate.requiresDedupeKey !== true) {
    throw Error('gate_match requires gate.cooldownSeconds > 0 or gate.requiresDedupeKey: true');
  }
}

export function normalizeLifecycle(input, { now = Date.now(), oneTime = false } = {}) {
  const raw = input.lifecycle || input;
  const kind = text(raw.class);
  const owner = text(raw.owner);
  const agentWake = text(raw.agentWake);
  if (!/^person_[\w-]+$/.test(owner)) throw Error('lifecycle.owner requires a specific Person ID');
  if (!Object.hasOwn(lifecycleAction, kind)) throw Error('lifecycle.class must be bounded_wait, periodic_output, or critical_monitor');
  if (oneTime && kind !== 'bounded_wait') throw Error('A one-time trigger must use bounded_wait');
  const script = input.gate?.mode === 'script';
  const expectedWake = oneTime ? 'at_time' : script ? 'gate_match' : 'cadence';
  if (agentWake !== expectedWake) throw Error(`lifecycle.agentWake must be ${expectedWake} for this task`);
  if (script) requireGateWakeControl(input.gate);
  const childBudget = raw.childBudget ?? 0;
  if (childBudget !== 0 && !positive(childBudget)) throw Error('lifecycle.childBudget must be a non-negative integer');
  if (kind !== 'bounded_wait') {
    if (raw.reviewDays !== reviewDays[kind]) throw Error(`lifecycle.reviewDays must be ${reviewDays[kind]} for ${kind}`);
    if (input.lifetime?.mode === 'bounded' || raw.until || raw.terminal || raw.expectedSeconds
        || input.lifetime?.endsAt || input.lifetime?.maxChecks || input.lifetime?.maxExecutions) {
      throw Error('Continuous tasks use reviewDays instead of a bounded lifetime');
    }
    const backupOwner = text(raw.backupOwner);
    if (kind === 'critical_monitor' && (!script || !/^person_[\w-]+$/.test(backupOwner) || backupOwner === owner)) {
      throw Error('critical_monitor requires a script gate and a different backupOwner Person');
    }
    return { lifecycle: { owner, class: kind, agentWake, reviewDays: raw.reviewDays, childBudget,
      ...(kind === 'critical_monitor' ? { backupOwner } : {}) }, lifetime: { mode: 'continuous' } };
  }
  const terminal = text(raw.terminal);
  if (terminal && (!script || oneTime)) throw Error('lifecycle.terminal requires a script gate that reports terminal:true');
  const limits = input.lifetime || {};
  const explicit = raw.until ?? limits.endsAt;
  if (raw.expectedSeconds !== undefined && !positive(raw.expectedSeconds)) {
    throw Error('lifecycle.expectedSeconds must be a positive integer');
  }
  const ends = explicit !== undefined ? time(explicit) : raw.expectedSeconds ? now + raw.expectedSeconds * 1500
    : null;
  if (ends !== null && (!Number.isFinite(ends) || ends <= now || ends > 8.64e15)) throw Error('lifecycle.until must be a future timestamp');
  if (oneTime && ends !== null && time(input.scheduledAt) >= ends) throw Error('scheduledAt exceeds the lifecycle deadline (until)');
  if (ends === null) throw Error('bounded_wait requires a time limit (lifecycle.until, expectedSeconds, or lifetime.endsAt)');
  return { lifecycle: { owner, class: kind, agentWake, childBudget, ...(terminal ? { terminal } : {}) },
    lifetime: { mode: 'bounded', ...(limits.maxChecks !== undefined ? { maxChecks: limits.maxChecks } : {}),
      ...(limits.maxExecutions !== undefined ? { maxExecutions: limits.maxExecutions } : {}),
      ...(ends !== null ? { endsAt: iso(ends) } : {}) } };
}

export function lifecycleReview(task, now, executions = 0) {
  const { lifecycle, lifetime, renewal } = task;
  const start = time(renewal.startedAt);
  const end = time(lifetime?.endsAt);
  if (lifecycle.class !== 'bounded_wait') {
    const remindAt = start + lifecycle.reviewDays * DAY;
    if (lifecycle.agentWake === 'gate_match' && now < remindAt) {
      const lastAdmission = time(task.lastScheduledAt);
      if (now - Math.max(start, Number.isFinite(lastAdmission) ? lastAdmission : start) >= 7 * DAY) {
        return { due: true, expiresAt: iso(now + 7 * DAY) };
      }
    }
    return { due: now >= remindAt, expiresAt: iso(remindAt + 7 * DAY) };
  }
  const due = (Number.isFinite(end) && now >= start + (end - start) / 2)
    || (lifetime?.maxChecks && task.checkCount >= Math.ceil(lifetime.maxChecks / 2))
    || (lifetime?.maxExecutions && executions >= Math.ceil(lifetime.maxExecutions / 2));
  return { due: Boolean(due), expiresAt: Number.isFinite(end) ? lifetime.endsAt : null };
}
