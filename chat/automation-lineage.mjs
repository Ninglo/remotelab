import { join } from 'node:path';
import { CONFIG_DIR } from '../lib/config.mjs';
import { createRecordStore } from '../lib/durable-records.mjs';
import { requests } from './requests.mjs';
import { getRecurringSchedule, withCurrentSchedule } from './recurring-schedules.mjs';
import { getTrigger, listTriggers, getScheduleTriggerCounts } from './triggers.mjs';

const reservations = createRecordStore(join(CONFIG_DIR, 'automation-child-budgets'));
const taskPattern = /^(?:sch|trg)_[a-f0-9]{24}$/;
const date = value => Date.parse(value || '');
const earliest = (...values) => values.filter(v => Number.isFinite(date(v))).sort((a, b) => date(a) - date(b))[0];

export async function resolveAutomationParent(session, requestId, { service = true } = {}) {
  if (!session) return null;
  const request = requestId ? await requests.byRequest(session.id, requestId) : null;
  const automation = options => options?.internalOperation && (options.scheduleId || options.triggerId);
  let id = automation(request?.options) ? request.options.scheduleId || request.options.triggerId : '';
  if (!id && service && (!request || request.options?.internalOperation || request.options?.deliveryOnly)) {
    id = session.automationTaskId;
    if (!taskPattern.test(id || '')) {
      const execution = (await listTriggers({ sessionId: session.id })).find(row => row.executionSessionId === session.id);
      id = execution?.scheduleId || execution?.id;
    }
  }
  if (!taskPattern.test(id || '')) return null;
  const task = id.startsWith('sch_') ? await getRecurringSchedule(id) : await getTrigger(id);
  if (!task) throw Error('Automation parent is missing; continuation cannot inherit its budget');
  return task;
}

export function reserveAutomationChild(parent, id, input, options = {}) {
  return parent.id.startsWith('sch_')
    ? withCurrentSchedule(parent.id, current => {
      if (!current) throw Error('Automation parent disappeared before reserving its budget');
      return reserve(current, id, input, options);
    })
    : reserve(parent, id, input, options);
}

export function automationParentDeadline(parent) {
  return earliest(parent.lifetime?.endsAt, parent.lineage?.endsAt, parent.renewal?.expiresAt,
    parent.lifecycle?.class !== 'bounded_wait' && parent.renewal?.startedAt
      ? new Date(date(parent.renewal.startedAt) + (parent.lifecycle.reviewDays + 7) * 86400_000).toISOString() : null);
}

async function reserve(parent, id, input, { oneTime, now = Date.now() } = {}) {
  if (['cancelled', 'paused', 'failed'].includes(parent.status) || parent.renewal?.degradedAt) {
    throw Error('Automation parent is stopped, paused or degraded');
  }
  if (!parent.lifecycle && !parent.lineage) throw Error('Automation parent has no continuation budget configured');
  if (parent.lifecycle && input.lifecycle?.owner && parent.lifecycle.owner !== input.lifecycle.owner) {
    throw Error('A continuation must inherit its parent owner');
  }
  const endsAt = automationParentDeadline(parent);
  if (!endsAt || date(endsAt) <= now) throw Error('Automation parent has no remaining time budget');
  if (oneTime && date(input.scheduledAt) >= date(endsAt)) throw Error('Continuation scheduledAt exceeds the parent deadline');
  const lifetime = input.lifetime || {};
  if (date(lifetime.endsAt) > date(endsAt)) throw Error('Continuation endsAt exceeds the parent deadline');
  const rootId = parent.lineage?.rootId || parent.id;
  const key = rootId.slice(4);
  const counts = parent.lifetime?.maxExecutions ? await getScheduleTriggerCounts(parent.id) : {};
  const remaining = {};
  if (parent.lifetime?.maxChecks) remaining.maxChecks = parent.lifetime.maxChecks - (parent.checkCount || 0);
  if (parent.lifetime?.maxExecutions) {
    remaining.maxExecutions = parent.lifetime.maxExecutions - counts.admittedExecutions - counts.pendingAdmissions;
  }
  const limits = {};
  for (const [field, budget] of Object.entries(remaining)) {
    limits[field] = oneTime ? 1 : lifetime[field] ?? 1;
    if (!Number.isSafeInteger(limits[field]) || limits[field] < 1 || limits[field] > budget) {
      throw Error(`Continuation exceeds parent remaining ${field} budget`);
    }
  }
  const capacity = parent.lineage?.capacity ?? parent.lifecycle?.childBudget ?? 0;
  if (!capacity) throw Error('Automation parent has no remaining continuation budget (lifecycle.childBudget)');
  const result = await reservations.mutate(key, current => {
    const children = current?.children || [];
    if (children.some(child => child.id === id)) return current;
    if (children.length >= capacity) throw Error(`Automation continuation budget exhausted (${children.length}/${capacity})`);
    for (const [field, budget] of Object.entries(remaining)) {
      const used = children.filter(child => child.parentId === parent.id)
        .reduce((n, child) => n + (child.limits[field] || 0), 0);
      if (used + limits[field] > budget) throw Error(`Continuation exceeds parent remaining ${field} budget`);
    }
    return { children: [...children, { id, parentId: parent.id, limits }] };
  });
  return { parentId: parent.id, rootId, endsAt, capacity, limits, reserved: result.children.length };
}

export async function reservedChildLimits(id, rootId = id) {
  const rows = (await reservations.get(rootId.slice(4)))?.children || [];
  return rows.filter(child => child.parentId === id).reduce((sum, child) => ({
    maxChecks: sum.maxChecks + (child.limits.maxChecks || 0),
    maxExecutions: sum.maxExecutions + (child.limits.maxExecutions || 0),
  }), { maxChecks: 0, maxExecutions: 0 });
}

export async function automationParentAllowsDelivery(trigger) {
  const ids = new Set([trigger.scheduleId, trigger.lineage?.parentId, trigger.lineage?.rootId]);
  for (const id of ids) {
    if (!id?.startsWith('sch_')) continue;
    const schedule = await getRecurringSchedule(id);
    if (schedule?.lifecycle && (['paused', 'cancelled'].includes(schedule.status) || schedule.renewal?.degradedAt)
        || schedule?.gateFailurePause && schedule.status === 'paused') return false;
  }
  return true;
}
