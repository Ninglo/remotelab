import { getHistorySnapshot } from './history.mjs';
import {
  AUTO_ARCHIVE_RETENTION_HOURS,
  loadInstanceSettings,
  normalizeSessionAutoArchiveSettings,
} from './instance-settings.mjs';
import { lastSessionActivity, sessionBusy, archiveProtection } from '../lib/session-activity.mjs';
import { setSessionArchived } from './session-manager.mjs';
import { loadSessionsMeta } from './session-meta-store.mjs';
import { SESSION_WORKFLOW_STATE_DONE } from './session-workflow-state.mjs';
import { requests } from './requests.mjs';
import { listTriggers } from './triggers.mjs';
import { listRecurringSchedules } from './recurring-schedules.mjs';

export { AUTO_ARCHIVE_RETENTION_HOURS, normalizeSessionAutoArchiveSettings };
const AUTO_ARCHIVE_INTERVAL_MS = 24 * 60 * 60 * 1000;

export { lastSessionActivity, archiveProtection };

export function shouldAutoArchiveSession(session, settings, { now = Date.now(), isProtected } = {}) {
  const normalized = normalizeSessionAutoArchiveSettings(settings);
  if (!normalized.enabled || session?.workflowState !== SESSION_WORKFLOW_STATE_DONE
      || session.archived || session.pinned || session.groupFeed || session.internalRole) return false;
  if (sessionBusy(session) || isProtected?.(session)) return false;
  const activityAt = lastSessionActivity(session);
  return Number.isFinite(activityAt) && now - activityAt > normalized.inactiveAfterHours * 3600_000;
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
  const check = () => runSessionAutoArchive().catch((error) => {
    console.error(`[session-auto-archive] ${error.message}`);
  });
  autoArchiveTimer = setInterval(check, AUTO_ARCHIVE_INTERVAL_MS);
  autoArchiveTimer.unref?.();
  return check();
}

export function stopSessionAutoArchive() {
  if (autoArchiveTimer) clearInterval(autoArchiveTimer);
  autoArchiveTimer = null;
}
