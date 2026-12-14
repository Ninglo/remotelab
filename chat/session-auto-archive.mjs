import { getHistorySnapshot } from './history.mjs';
import {
  AUTO_ARCHIVE_RETENTION_HOURS,
  loadInstanceSettings,
  normalizeSessionAutoArchiveSettings,
} from './instance-settings.mjs';
import { sameConversation } from '../lib/conversation-target.mjs';
import { setSessionArchived } from './session-manager.mjs';
import { loadSessionsMeta } from './session-meta-store.mjs';
import { SESSION_WORKFLOW_STATE_DONE } from './session-workflow-state.mjs';
import { requests } from './requests.mjs';
import { listTriggers } from './triggers.mjs';
import { listRecurringSchedules } from './recurring-schedules.mjs';

export { AUTO_ARCHIVE_RETENTION_HOURS, normalizeSessionAutoArchiveSettings };
const AUTO_ARCHIVE_INTERVAL_MS = 15 * 60 * 1000;

function parseTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

export function lastSessionActivity(session) {
  const times = [session.created, session.updatedAt, session.lastReviewedAt, session.contextUpdatedAt,
    session.lastUserMessageAt, session.lastAssistantMessageAt, session.lastEventAt]
    .filter(value => value != null && value !== '').map(parseTimestamp);
  return times.length ? Math.max(...times) : NaN;
}

export function shouldAutoArchiveSession(session, settings, { now = Date.now(), isProtected } = {}) {
  const normalized = normalizeSessionAutoArchiveSettings(settings);
  if (!normalized.enabled || session?.workflowState !== SESSION_WORKFLOW_STATE_DONE
      || session.archived || session.pinned || session.groupFeed || session.internalRole) return false;
  const { run, queue, compact } = session.activity || {};
  if (session.activeRunId || (run?.state && run.state !== 'idle') || run?.runId
      || queue?.state === 'queued' || queue?.count > 0 || session.followUpQueue?.length
      || compact?.state === 'pending' || isProtected?.(session)) return false;
  const activityAt = lastSessionActivity(session);
  return Number.isFinite(activityAt) && now - activityAt > normalized.inactiveAfterHours * 3600_000;
}

// Include both ends of each automation. A connector may reuse a bound
// conversation before the trigger has an executionSessionId.
export function archiveProtection(activeIds, pendingTasks) {
  const ids = new Set(activeIds);
  const tasks = new Set();
  const conversations = [];
  for (const task of pendingTasks) {
    for (const id of [task.sourceSessionId, task.executionSessionId, task.sessionTemplate?.sessionId]) {
      if (id) ids.add(id);
    }
    if (task.id) tasks.add(task.id);
    if (task.scheduleId) tasks.add(task.scheduleId);
    if (task.sessionTemplate?.conversation) conversations.push(task.sessionTemplate.conversation);
  }
  return session => ids.has(session.id) || tasks.has(session.automationTaskId) || tasks.has(session.externalTriggerId)
    || Boolean(session.conversation && conversations.some(target => sameConversation(session.conversation, target)));
}

export async function runSessionAutoArchive({ now = Date.now() } = {}) {
  const settings = normalizeSessionAutoArchiveSettings((await loadInstanceSettings()).sessionAutoArchive);
  if (!settings.enabled) return { enabled: false, archived: [], checked: 0 };
  const sessions = (await loadSessionsMeta()).filter(session => !session.archived && !session.internalRole);
  const archived = [];
  const candidates = sessions.filter(session => shouldAutoArchiveSession(session, settings, { now }));
  if (candidates.length) {
    const [activeIds, triggers, schedules] = await Promise.all([
      requests.projectActive(rows => rows.filter(r => !r.releasedAt && !r.options.deliveryOnly).map(r => r.sessionId)),
      listTriggers({ pendingOnly: true }),
      listRecurringSchedules({ activeOnly: true }),
    ]);
    const isProtected = archiveProtection(activeIds, [...triggers, ...schedules]);
    for (const session of candidates) {
      if (isProtected(session)) continue;
      const snapshot = await getHistorySnapshot(session.id, { metadataOnly: true });
      const eligible = current => shouldAutoArchiveSession({ ...current, ...snapshot }, settings, { now, isProtected });
      if (!eligible(session)) continue;
      const updated = await setSessionArchived(session.id, true, { autoArchiveIf: eligible });
      if (updated?.archived) archived.push(session.id);
    }
  }
  return { enabled: true, archived, checked: sessions.length };
}

let autoArchiveTimer = null;

export function startSessionAutoArchive() {
  if (autoArchiveTimer) return;
  autoArchiveTimer = setInterval(() => {
    void runSessionAutoArchive().catch((error) => {
      console.error(`[session-auto-archive] ${error.message}`);
    });
  }, AUTO_ARCHIVE_INTERVAL_MS);
  autoArchiveTimer.unref?.();
  void runSessionAutoArchive().catch((error) => {
    console.error(`[session-auto-archive] ${error.message}`);
  });
}

export function stopSessionAutoArchive() {
  if (autoArchiveTimer) clearInterval(autoArchiveTimer);
  autoArchiveTimer = null;
}
