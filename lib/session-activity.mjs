import { normalizeConversation, sameConversation } from './conversation-target.mjs';

// Cache admission only. It never changes visibility, workflow state or retention.
export const SESSION_HOT_MS = 15 * 86400_000;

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

export function sessionBusy(session) {
  const { run, queue, compact } = session.activity || {};
  return Boolean(session.activeRunId || (run?.state && run.state !== 'idle') || run?.runId
      || queue?.state === 'queued' || queue?.count > 0 || session.followUpQueue?.length
      || compact?.state === 'pending');
}

export function coldSession(session, now = Date.now()) {
  if (session.pinned || session.groupFeed || sessionBusy(session)
      || session.internalRole === 'automation_home') return false;
  const last = lastSessionActivity(session);
  return Number.isFinite(last) && now - last > SESSION_HOT_MS
    && !active(session.id) && !triggers(session) && !schedules(session);
}

// Cache hints only. Reuse the live registries without reading task files on
// the request path. Auto-archive still validates the authoritative registries.
let active = () => false, triggers = () => false, schedules = () => false;
export function setActiveSessionCheck(check) { active = check; }
export function protectTriggerSessions(pending) { triggers = archiveProtection([], pending); }
export function protectScheduleSessions(pending) { schedules = archiveProtection([], pending); }

// Include both ends of each automation. A connector may reuse a bound
// conversation before the trigger has an executionSessionId.
export function archiveProtection(activeIds, pendingTasks) {
  const ids = new Set(activeIds);
  const tasks = new Set();
  const conversations = new Map();
  const bucket = value => {
    const address = normalizeConversation(value);
    return address?.connector === 'feishu' ? address.target.chatId : '';
  };
  for (const task of pendingTasks) {
    for (const id of [task.sourceSessionId, task.executionSessionId, task.sessionTemplate?.sessionId]) {
      if (id) ids.add(id);
    }
    if (task.id) tasks.add(task.id);
    if (task.scheduleId) tasks.add(task.scheduleId);
    const address = task.sessionTemplate?.conversation;
    if (address) {
      const chat = bucket(address);
      if (!conversations.has(chat)) conversations.set(chat, []);
      conversations.get(chat).push(address);
    }
  }
  return session => ids.has(session.id) || tasks.has(session.automationTaskId) || tasks.has(session.externalTriggerId)
    || Boolean(conversations.size && session.conversation && conversations.get(bucket(session.conversation))
      ?.some(target => sameConversation(session.conversation, target)));
}
