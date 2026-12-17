import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';
import { coldSession, SESSION_HOT_MS, protectTriggerSessions, protectScheduleSessions,
  setActiveSessionCheck } from '../lib/session-activity.mjs';
import { createSessionCatalog } from '../lib/session-catalog.mjs';

const home = await fs.mkdtemp(join(tmpdir(), 'session-tier-'));
setIsolatedTestHome(home);
const { CHAT_SESSIONS_FILE: file, CONFIG_DIR } = await import('../lib/config.mjs');
const now = Date.now(), old = now - SESSION_HOT_MS - 1000;
const conversation = { connector: 'feishu', sourceRouteId: 'bot',
  target: { chatId: 'a', conversationKind: 'main' } };
const row = { id: 'old', updatedAt: old, workflowState: 'waiting_user', workflowPriority: 'high',
  systemPrompt: '保持原文 🧊', conversation, workAwareness: { version: 1, revision: 1, works: [],
    intents: [{ id: 'i', requestId: 'previous' }], suggestions: [] } };
assert.equal(SESSION_HOT_MS, 15 * 86400000);
assert.ok(coldSession(row, now));
for (const patch of [{ pinned: true }, { updatedAt: now - SESSION_HOT_MS }, { activeRunId: 'r' },
  { lastUserMessageAt: now }, { activity: { queue: { count: 1 } } }, { updatedAt: null }]) {
  assert.equal(coldSession({ ...row, ...patch }, now), false);
}
for (const protect of [protectTriggerSessions, protectScheduleSessions]) {
  protect([{ sourceSessionId: row.id }]);
  assert.equal(coldSession(row), false);
  protect([{ sessionTemplate: { conversation } }]);
  assert.equal(coldSession(row), false);
  protect([{ sessionTemplate: { conversation: { ...conversation, target: { ...conversation.target, chatId: ' a ' } } } }]);
  assert.equal(coldSession(row), false);
  protect([{ id: 'automation' }]);
  assert.equal(coldSession({ ...row, automationTaskId: 'automation' }), false);
  protect([]);
  assert.equal(coldSession({ ...row, automationTaskId: 'automation' }), true);
}
setActiveSessionCheck(id => id === row.id);
assert.equal(coldSession(row), false);
setActiveSessionCheck(() => false);

const originalRead = fs.readFile;
let bodies = 0, records = 0;
try {
  await fs.mkdir(CONFIG_DIR, { recursive: true });
  await fs.writeFile(join(CONFIG_DIR, 'auth.json'), JSON.stringify({ version: 2, primaryPersonId: 'person_a',
    people: [{ id: 'person_a', name: 'A', identities: [{ id: 'identity_a', kind: 'web', subjectId: 'a' }] }] }));
  await fs.writeFile(file, JSON.stringify([row, { id: 'hot', created: now, name: 'current' }]));
  const original = createSessionCatalog(file);
  await original.migrate();
  const { loadAuthDocument } = await import('../lib/auth-config.mjs');
  await loadAuthDocument({ persistMigration: false });
  const { findSessionMeta } = await import('../chat/session-meta-store.mjs');
  const { recordWorkInput, recordWorkOutcome } = await import('../chat/work-awareness.mjs');
  const { updateSessionConversation } = await import('../chat/session-conversations.mjs');
  const history = await import('../chat/history.mjs');
  const text = 'original body'.repeat(6000);
  for (const id of ['old','hot']) await history.appendEvent(id, { type: 'message', role: 'user',
    timestamp: id === 'old' ? old : now, content: text });
  const reader = await import('../chat/history.mjs?separate-reader');
  fs.readFile = async (path, ...args) => {
    if (String(path).startsWith(file + '.records/')) records++;
    if (String(path).includes('/bodies/')) bodies++;
    return originalRead(path, ...args);
  };
  syncBuiltinESMExports();
  const record = { requestId: 'new', runId: 'run_fixture', text: 'test',
    options: { viewPersonId: 'person_a', initiatedByIdentityId: 'identity_a' } };
  const current = await findSessionMeta('hot');
  await recordWorkInput(current, record);
  assert.ok((await recordWorkInput(current, record)).duplicate);
  await recordWorkOutcome('hot', record, { id: record.runId, state: 'completed' });
  assert.equal(records, 1, 'ordinary work input, duplicate and outcome do not load unrelated records');
  const snapshot = await original.snapshot();
  await updateSessionConversation('old', conversation, { receipt: { messageId: 'reply' } });
  assert.equal(records, 2, 'known receipt reads only its target');
  assert.equal((await original.snapshot()).version, snapshot.version);
  await reader.loadHistory('hot');
  for (let i = 0; i < 2; i++) assert.equal((await reader.loadHistory('old'))[0].content, text);
  await reader.loadHistory('hot');
  assert.equal(bodies, 3, 'old reads leave the hot cache alone');
  const previous = (await original.all())[0];
  assert.deepEqual(previous, row);
  assert.deepEqual(JSON.parse(JSON.stringify(previous)), row);
  await recordWorkInput(await findSessionMeta('old'), { ...record, requestId: 'resume' });
  const resumed = await findSessionMeta('old');
  assert.equal(coldSession(resumed), false);
  assert.equal(resumed.workflowPriority, 'high');
  assert.equal(resumed.workflowState, 'waiting_user');
  assert.equal(resumed.workAwareness.intents[0].requestId, 'previous');
  assert.deepEqual(resumed.conversation, conversation);
  assert.deepEqual(previous, row, 'no mutation of an older snapshot');
  await reader.loadHistory('old');
  await reader.loadHistory('old');
  assert.equal(bodies, 4, 'a new request restores hot history admission');
  const previousHot = (await original.all())[0];
  await original.mutateOne(row.id, draft => {
    draft.workAwareness.intents[0].requestId = 'changed';
    return true;
  });
  assert.equal(previousHot.workAwareness.intents[0].requestId, 'previous');
  assert.equal((await original.get(row.id)).workAwareness.intents[0].requestId, 'changed');
  // Five times the production row count without constructing a second on-disk catalog.
  const n = 46000, data = { schema: 'session-catalog-v1', revision: 1, order: [], records: {} };
  const hashes = new Map();
  for (let i = 0; i < n; i++) {
    const id = 'session' + i;
    const hash = createHash('sha256').update(JSON.stringify({ id, created: old })).digest('hex');
    data.order.push(id);
    data.records[id] = hash;
    hashes.set(hash, id);
  }
  const synthetic = join(home, 'scale');
  await fs.writeFile(synthetic, JSON.stringify(data));
  let loads = 0;
  fs.readFile = async (path, ...args) => {
    if (!String(path).startsWith(synthetic + '.records/')) return originalRead(path, ...args);
    loads++;
    const id = hashes.get(path.slice(-69, -5));
    return JSON.stringify({ id, created: old });
  };
  syncBuiltinESMExports();
  const c = createSessionCatalog(synthetic);
  const initial = await c.snapshot();
  const filling = c.readSnapshot(initial);
  const simultaneous = c.readSnapshot({ data: { ...data, revision: 2 } });
  const first = await filling;
  assert.equal((await simultaneous)[0], first[0]);
  assert.equal(loads, n, 'overlapping revisions share the startup read');
  const id = 'session-new', hash = createHash('sha256').update(JSON.stringify({ id, created: old })).digest('hex');
  hashes.set(hash, id);
  data.order.push(id);
  data.records[id] = hash;
  data.revision++;
  await fs.writeFile(synthetic + '.next', JSON.stringify(data));
  await fs.rename(synthetic + '.next', synthetic);
  const next = await c.all();
  assert.equal(next[0], first[0]);
  assert.equal(next.at(-1).id, id);
  assert.equal(loads, n + 1, 'one changed record, one read even above the old FIFO limit');
  console.log('PASS: cold history, resume, stable bindings, task and priority, single-row admission, 46000+1 records');
} finally {
  fs.readFile = originalRead;
  syncBuiltinESMExports();
  await fs.rm(home, { recursive: true, force: true });
}
