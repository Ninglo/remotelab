#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';
import { validUsageSetting } from '../lib/usage-setting-schema.mjs';

const home = await mkdtemp(join(tmpdir(), 'session-auto-archive-'));
setIsolatedTestHome(home);
const { AUTO_ARCHIVE_RETENTION_HOURS, normalizeSessionAutoArchiveSettings, shouldAutoArchiveSession,
  archiveProtection, runSessionAutoArchive, startSessionAutoArchive, stopSessionAutoArchive } = await import('../chat/session-auto-archive.mjs');
const { updateInstanceSettings } = await import('../chat/instance-settings.mjs');
const { createSession, setSessionArchived, setSessionPinned } = await import('../chat/session-manager.mjs');
const { findSessionMeta } = await import('../chat/session-meta-store.mjs');
const { createTrigger } = await import('../chat/triggers.mjs');
const { createRecurringSchedule } = await import('../chat/recurring-schedules.mjs');
const { requests } = await import('../chat/requests.mjs');
const { appendEvent, loadHistory } = await import('../chat/history.mjs');

assert.deepEqual(AUTO_ARCHIVE_RETENTION_HOURS, [12, 24, 72, 168, 720, 2160]);
for (const input of [undefined, { enabled: 'yes', inactiveAfterHours: 10 }]) {
  assert.deepEqual(normalizeSessionAutoArchiveSettings(input), { enabled: false, inactiveAfterHours: 24 });
}
const browser = await readFile(new URL('../static/chat/instance-settings.js', import.meta.url), 'utf8');
for (const inactiveAfterHours of AUTO_ARCHIVE_RETENTION_HOURS) {
  const sessionAutoArchive = { enabled: true, inactiveAfterHours };
  assert.deepEqual(normalizeSessionAutoArchiveSettings(sessionAutoArchive), sessionAutoArchive);
  const window = { __REMOTELAB_BOOTSTRAP__: { settings: { sessionAutoArchive } } };
  runInNewContext(browser, { window });
  assert.equal(window.remotelabGetInstanceSettings().sessionAutoArchive.inactiveAfterHours, inactiveAfterHours);
  assert.ok(validUsageSetting('instance.archive_hours', String(inactiveAfterHours)));
}

const day = 86400_000;
const now = Date.now() + 31 * day;
const settings = { enabled: true, inactiveAfterHours: 720 };
const old = { id: 'old', created: now - 45 * day, workflowState: 'done', lastUserMessageAt: now - 32 * day };
const eligible = patch => shouldAutoArchiveSession({ ...old, ...patch }, settings, { now });
assert.equal(eligible({}), true);
assert.equal(shouldAutoArchiveSession(old, { ...settings, enabled: false }, { now }), false);
assert.equal(shouldAutoArchiveSession(old, { ...settings, inactiveAfterHours: 2160 }, { now }), false);
for (const workflowState of [undefined, '', 'parked', 'waiting_user', 'running', 'unknown']) {
  assert.equal(eligible({ workflowState }), false);
}
for (const key of ['updatedAt', 'lastReviewedAt', 'contextUpdatedAt', 'lastEventAt', 'lastUserMessageAt', 'lastAssistantMessageAt']) {
  assert.equal(eligible({ [key]: new Date(now - 30 * day).toISOString() }), false, key);
  assert.equal(eligible({ [key]: now - day }), false, key);
}
for (const patch of [{ pinned: true }, { archived: true }, { internalRole: 'scheduled_execution' },
  { groupFeed: true }, { activeRunId: 'run' }, { followUpQueue: [{}] }, { updatedAt: 'bad' },
  { activity: { run: { state: 'running' } } }, { activity: { run: { state: 'queued' } } },
  { activity: { queue: { count: 1 } } }, { activity: { compact: { state: 'pending' } } }]) {
  assert.equal(eligible(patch), false, JSON.stringify(patch));
}
const conversation = { connector: 'feishu', target: { chatId: 'a', threadId: 't' } };
const protectedSession = archiveProtection([], [{ id: 't', executionSessionId: 'x', sessionTemplate: { conversation } }]);
assert.ok(protectedSession({ id: 'x' }));
assert.ok(protectedSession({ automationTaskId: 't' }));
assert.ok(protectedSession({ conversation }));
assert.ok(!protectedSession({ conversation: { connector: 'feishu', target: { chatId: 'a', threadId: 'other' } } }));

try {
  const done = async name => (await createSession(home, 'codex', name, { workflowState: 'done' })).id;
  const idle = await done('done');
  const queued = await done('admitted before launch');
  const source = await done('trigger source');
  const fixed = await done('fixed target');
  const recurring = await done('schedule source');
  const recent = await done('recent reply');
  const pinned = await done('pin during scan');
  await setSessionPinned(pinned, true);
  assert.equal(await setSessionArchived(pinned, true, { autoArchiveIf: s => shouldAutoArchiveSession(s, settings, { now }) }), null);
  assert.equal((await findSessionMeta(pinned)).pinned, true);
  await requests.accept({ sessionId: queued, requestId: 'queued', text: 'queued' });
  const task = { text: 'scheduled', scheduledAt: new Date(now + day).toISOString(),
    sessionTemplate: { folder: home, tool: 'codex', reuse: 'fixed_session', sessionId: fixed } };
  await createTrigger({ ...task, sourceSessionId: source });
  await createTrigger({ ...task, sourceSessionId: idle, enabled: false });
  await createRecurringSchedule({ ...task, sourceSessionId: recurring, cron: '0 9 * * *' });
  await createRecurringSchedule({ ...task, sourceSessionId: idle, cron: '0 9 * * *', enabled: false });
  await appendEvent(recent, { type: 'message', role: 'assistant', content: 'recent', timestamp: now - day });
  await appendEvent(idle, { type: 'message', role: 'user', content: 'preserve this' });
  const before = await loadHistory(idle);
  const timer = mock.method(globalThis, 'setInterval', () => ({ unref() {} }));
  try {
    assert.deepEqual(await startSessionAutoArchive(), { enabled: false, archived: [], checked: 0 });
    startSessionAutoArchive();
    assert.equal(timer.mock.callCount(), 1, 'starting twice must not add another check');
    const [check, interval] = timer.mock.calls[0].arguments;
    assert.equal(interval, day);
    assert.deepEqual(await check(), { enabled: false, archived: [], checked: 0 });
  } finally {
    stopSessionAutoArchive();
    timer.mock.restore();
  }
  await updateInstanceSettings({ sessionAutoArchive: settings });
  assert.deepEqual((await runSessionAutoArchive({ now })).archived, [idle]);
  assert.deepEqual((await runSessionAutoArchive({ now })).archived, []);
  assert.ok((await findSessionMeta(idle)).archivedAt);
  assert.deepEqual(await loadHistory(idle, { cacheRead: false }), before);
  await setSessionArchived(idle, false);
  assert.deepEqual(await loadHistory(idle, { cacheRead: false }), before);
  console.log('session auto-archive tests passed');
} finally {
  await rm(home, { recursive: true, force: true });
}
