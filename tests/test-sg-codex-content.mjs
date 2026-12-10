import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { syncSgCodexContent } from '../scripts/sg-codex-content.mjs';

const ids = ['01', '02', '03', '04', '05', '06'].map(n => `0194af61-0000-7000-8000-0000000000${n}`);
const timestamp = '2026-01-01T00:00:00.000Z';
const event = (type, payload, at = timestamp) => JSON.stringify({ type, payload, timestamp: at }) + '\n';
const message = (role, text, at) => event('response_item', { type: 'message', role, content: [{ text }] }, at);
const reader = fileURLToPath(new URL('../scripts/sg-codex-content-reader.py', import.meta.url));
const begin = `import os, runpy, sys
from pathlib import Path
r = runpy.run_path(sys.argv[1])
with r['opened'](None, sys.argv[2], r['DIR'], os.getuid()) as fd:
    options = r['receive']()
    r['collect'](fd, Path(sys.argv[2]), os.getuid(), options['maxBytes'])
`;

async function fixture(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'test-sg-codex-content-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const account = 'employee';
  const home = join(dir, account), root = join(dir, 'content'), lockFile = join(dir, 'assignment.lock');
  await mkdir(join(home, '.codex', 'sessions'), { recursive: true });
  await mkdir(join(home, '.codex-sg', 'archived_sessions'), { recursive: true });
  await writeFile(lockFile, '', { mode: 0o640 });
  const loadBindings = async () => ({ employee: { uid: 1200, personId: 'person-owner' }, unbound: { uid: 1201 } });
  const openSource = (_account, _binding, sourceHome) => spawn('/usr/bin/python3',
    ['-I', '-B', '-u', '-c', begin, reader, sourceHome], { stdio: ['pipe', 'pipe', 'ignore'] });
  const options = { account, root, lockFile, loadBindings, openSource, homeFor: () => home, ...overrides };
  return {
    dir, home, root, options, run: opts => syncSgCodexContent({ ...options, ...opts }).then(rows => rows[0]),
    rollout: (id, archived = false) => join(home, archived ? '.codex-sg/archived_sessions' : '.codex/sessions', `rollout-2026-01-01T00-00-00-${id}.jsonl`),
    snapshot: (id, content = root) => readFile(join(content, account, `${id}.json`), 'utf8').then(JSON.parse),
  };
}

test('streamed JSONL/zstd retain message text and title with private atomic snapshots', async t => {
  const f = await fixture(t);
  await writeFile(join(f.home, '.codex', 'session_index.jsonl'), JSON.stringify({ id: ids[0], thread_name: 'Synthetic index title' }) + '\n');
  await writeFile(f.rollout(ids[0]), event('session_meta', { id: ids[0], cwd: '/fixture', title: 'Metadata title' })
    + message('user', 'A synthetic instruction')
    + event('response_item', { type: 'reasoning', encrypted_content: 'SYNTHETIC_REASONING' })
    + event('response_item', { type: 'custom_tool_call_output', output: 'SYNTHETIC_TOOL_OUTPUT' })
    + message('assistant', 'A synthetic reply <private>hidden synthetic text</private>'));
  const compressed = execFileSync('/usr/bin/zstd', ['-q', '-c'], { input: message('user', '你好，压缩记录') });
  await writeFile(f.rollout(ids[1], true) + '.zst', compressed);
  const dry = await f.run({ dryRun: true });
  assert.deepEqual([dry.threads, dry.parsed, dry.skipped, dry.gaps, dry.bytesText], [2, 2, 0, [], 61]);
  await assert.rejects(stat(f.root), { code: 'ENOENT' });
  const report = await f.run();
  assert.deepEqual(report, dry);
  const row = await f.snapshot(ids[0]);
  assert.equal(row.title, 'Synthetic index title');
  assert.equal(row.cwd, '/fixture');
  assert.deepEqual(row.segments, [
    { seq: 1, role: 'user', timestamp, text: 'A synthetic instruction' },
    { seq: 2, role: 'assistant', timestamp, text: 'A synthetic reply' },
  ]);
  assert.equal((await f.snapshot(ids[1])).archived, true);
  assert.equal((await f.snapshot(ids[1])).title, '你好，压缩记录');
  for (const file of [f.root, join(f.root, 'employee')]) assert.equal((await stat(file)).mode & 0o777, 0o700);
  for (const file of [join(f.root, 'state.json'), join(f.root, 'employee', ids[0] + '.json')])
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  const skipped = await f.run();
  assert.deepEqual([skipped.parsed, skipped.skipped, skipped.bytesParsed, skipped.bytesText], [0, 2, 0, dry.bytesText]);
});

test('append parses the suffix, retries partial lines, and rebuilds when prefix changes or the file shrinks', async t => {
  const f = await fixture(t);
  const file = f.rollout(ids[0]), rebuildRoot = join(f.dir, 'rebuild');
  const original = event('session_meta', { id: ids[0], title: 'Fixture name', cwd: '/fixture' }) + message('user', 'start');
  const foreignMeta = event('session_meta', { id: ids[1], title: 'Mirrored metadata', cwd: '/other' });
  const added = foreignMeta + message('assistant', 'appended response', '2026-01-01T01:00:00Z');
  await writeFile(file, original);
  await f.run();
  await appendFile(file, added.slice(0, -5));
  const partial = await f.run();
  assert.equal(partial.gaps[0].reason, 'pending-partial-line');
  assert.equal((await f.snapshot(ids[0])).complete, false);
  await appendFile(file, added.slice(-5));
  const incremental = await f.run();
  assert.equal(incremental.bytesParsed, Buffer.byteLength(added) - Buffer.byteLength(foreignMeta));
  await f.run({ root: rebuildRoot });
  assert.deepEqual(await f.snapshot(ids[0]), await f.snapshot(ids[0], rebuildRoot));
  await writeFile(file, original.replace('start', 'other') + added + message('user', 'third'));
  const changed = await f.run();
  assert.equal(changed.bytesParsed, (await stat(file)).size);
  assert.equal((await f.snapshot(ids[0])).segments[0].text, 'other');
  await writeFile(file, original);
  const shrunk = await f.run();
  assert.equal(shrunk.bytesParsed, Buffer.byteLength(original));
  assert.equal((await f.snapshot(ids[0])).segments.length, 1);
});

test('reports oversized, corrupt and symlinked rollouts without accepting outside account data', async t => {
  const f = await fixture(t, { maxBytes: 4096 });
  const large = f.rollout(ids[0]);
  await writeFile(large, '');
  await truncate(large, 4097);
  await writeFile(f.rollout(ids[1]) + '.zst', execFileSync('/usr/bin/zstd', ['-q', '-c'],
    { input: message('user', 'a'.repeat(8192)) }));
  const anotherHome = join(f.dir, 'another-home');
  await mkdir(anotherHome);
  const outside = join(anotherHome, 'secret.jsonl');
  await writeFile(outside, message('user', 'synthetic outside account'));
  await symlink(outside, f.rollout(ids[2]));
  await symlink(anotherHome, join(dirname(f.rollout(ids[2])), 'outside'));
  await writeFile(f.rollout(ids[3]), '{not_json}\n');
  await writeFile(f.rollout(ids[4]) + '.zst', 'invalid compressed test data');
  const row = await f.run();
  assert.deepEqual(row.gaps.map(gap => gap.reason).sort(), [
    'invalid-rollout-line', 'rollout-too-large', 'rollout-too-large', 'symlink-refused', 'zstd-failed',
  ]);
  assert.equal(row.parsed, 0);
  await assert.rejects(f.snapshot(ids[2]), { code: 'ENOENT' });
});

test('non-bound and HR accounts never launch the reader and a failed UID is visible as a gap', async t => {
  const f = await fixture(t);
  let invoked = 0;
  const options = { dryRun: true, openSource: () => {
    invoked++;
    return spawn('/usr/bin/python3', ['-c', 'import sys; sys.exit(1)'], { stdio: ['pipe', 'pipe', 'ignore'] });
  } };
  for (const account of ['unbound', 'stranger', 'hr', '../employee']) {
    const row = await f.run({ ...options, account });
    assert.equal(row.gaps[0].reason, 'account-not-bound');
  }
  assert.equal(invoked, 0);
  const unavailable = await f.run(options);
  assert.equal(invoked, 1);
  assert.equal(unavailable.gaps[0].reason, 'account-source-unavailable');
});

test('protected workspace stops source parsing and the reference filter keeps protected text off disk', async t => {
  const f = await fixture(t);
  const guardFile = join(f.dir, 'guard.json');
  await writeFile(guardFile, JSON.stringify({ version: 2, policyId: 'synthetic', allowPairs: [],
    rules: [{ id: 'synthetic-hr', category: 'protected', all: ['SYNTHETIC_RESTRICTED'] }] }));
  await writeFile(f.rollout(ids[0]), event('session_meta', { id: ids[0], cwd: '/home/hr/example' }) + 'junk after protected header\n');
  await writeFile(f.rollout(ids[1]), message('user', 'ordinary fixture'));
  await f.run({ guardFile });
  await appendFile(f.rollout(ids[1]), message('assistant', 'SYNTHETIC_RESTRICTED'));
  const report = await f.run({ guardFile });
  assert.deepEqual(report.gaps, [{ threadId: ids[1], reason: 'reference-content-filtered' }]);
  for (const id of ids.slice(0, 2)) await assert.rejects(f.snapshot(id), { code: 'ENOENT' });
});

test('global and registered group history searches enforce shared thread, live policy and coverage', async t => {
  const f = await fixture(t);
  const { createSgCodexContentSearch } = await import('../chat/sg-codex-content-search.mjs');
  const { createSessionLogSearch } = await import('../chat/session-log-search.mjs');
  const { readSgCodexBindings } = await import('../lib/sg-codex-content-store.mjs');
  const { loadReferenceContentFilter } = await import('../chat/request-access-guard.mjs');
  const { routingPilotCardScope } = await import('../lib/group-routing-pilot.mjs');
  const group = { sourceRouteId: 'fixture-bot', tenantKey: 'fixture-tenant', chatId: 'fixture-group' };
  const groupSession = { id: 'a'.repeat(32), name: 'Fixture group', conversation: {
    connector: 'feishu', sourceRouteId: group.sourceRouteId, target: { ...group, chatType: 'group' },
  } };
  const otherGroup = { ...groupSession, id: 'b'.repeat(32), conversation: { ...groupSession.conversation,
    target: { ...groupSession.conversation.target, chatId: 'other-group' } } };
  const registry = join(f.dir, 'groups.json');
  await writeFile(registry, JSON.stringify({ version: 2, enabled: true, groups: [{ ...group, folder: '/fixture' }] }));
  const bindingFile = join(f.dir, 'bindings.json');
  const writeBindings = (threadShares, personId = 'person-owner') => writeFile(bindingFile,
    JSON.stringify({ schema: 1, accounts: { employee: { uid: 1200, personId, threadShares } } }), { mode: 0o640 });
  await writeBindings({ [ids[0]]: [group], [ids[1]]: [group] });
  const guardFile = join(f.dir, 'guard.json');
  await writeFile(guardFile, JSON.stringify({ version: 2, policyId: 'synthetic', allowPairs: [],
    rules: [{ id: 'synthetic-hr', category: 'protected', all: ['SYNTHETIC_POLICY_HIT'] }] }));
  await writeFile(f.rollout(ids[0]), event('session_meta', { id: ids[0], title: 'Shared title' })
    + message('user', 'A '.repeat(300) + ' sharedneedle ' + 'end '.repeat(200)));
  await writeFile(f.rollout(ids[1]), message('user', 'Shared candidate sharedneedle')
    + message('assistant', 'SYNTHETIC_POLICY_HIT outside the matching segment'));
  await writeFile(f.rollout(ids[2]), message('user', 'Unshared thread privateneedle'));
  await f.run();
  const codexContent = createSgCodexContentSearch({ root: f.root,
    loadBindings: () => readSgCodexBindings(bindingFile, { owner: process.getuid() }),
    loadFilter: () => loadReferenceContentFilter(guardFile),
    registeredGroup: origin => routingPilotCardScope(origin, registry) });
  const search = createSessionLogSearch({ codexContent, historyDir: join(f.dir, 'history'),
    indexDir: join(f.dir, 'index'), list: async () => [groupSession, otherGroup], readCaseConfig: async () => ({}) });
  const service = { authKind: 'service' };
  const scoped = { scope: 'group', sourceSessionId: groupSession.id, authSession: service };
  const hit = await search('sharedneedle', scoped);
  assert.equal(hit.incomplete, false);
  assert.deepEqual(hit.sessions.map(row => row.id), [ids[0]]);
  const [row] = hit.sessions;
  assert.equal(row.title, 'Shared title');
  assert.equal(row.account, 'employee');
  assert.equal(row.updatedAt, timestamp);
  assert.equal(row.resume, `codex resume ${ids[0]}`);
  assert.match(row.excerpt, /sharedneedle/);
  assert.ok(row.excerpt.length <= 482);
  assert.deepEqual((await search('sharedneedle', { ...scoped, scope: 'all' })).sessions, hit.sessions);
  assert.deepEqual((await search('privateneedle', scoped)).sessions, []);
  assert.deepEqual((await search('sharedneedle', { ...scoped, sourceSessionId: otherGroup.id })).sessions, []);
  await assert.rejects(search('sharedneedle', { scope: 'group', sessionId: groupSession.id, authSession: service }), { statusCode: 403 });
  assert.deepEqual((await search('privateneedle', { authSession: { personId: 'person-owner' } })).sessions.map(row => row.id), [ids[2]]);
  assert.deepEqual((await search('privateneedle', { authSession: { personId: 'someone-else' } })).sessions, []);
  await writeBindings({});
  assert.deepEqual((await search('sharedneedle', scoped)).sessions, []);
  assert.equal((await f.snapshot(ids[0])).threadId, ids[0], 'revocation takes effect before the next sync');
  await writeBindings({ [ids[0]]: [group] });
  await writeFile(join(f.root, 'employee', ids[0] + '.json'), '{}');
  const unavailable = await search('sharedneedle', scoped);
  assert.deepEqual(unavailable.sessions, []);
  assert.equal(unavailable.incomplete, true);
  await writeBindings({ [ids[0]]: [group] }, 'new-owner');
  assert.equal((await search('sharedneedle', scoped)).incomplete, true);
});

test('concurrent writers serialize and removal hides the snapshot after the next sync', async t => {
  const f = await fixture(t);
  await writeFile(f.rollout(ids[0]), message('assistant', 'first reply'));
  const reports = await Promise.all([f.run(), f.run()]);
  assert.deepEqual(reports.map(report => report.parsed).sort(), [0, 1]);
  await appendFile(f.rollout(ids[0]), message('user', 'first user message and fallback title'));
  const after = await f.run();
  assert.equal(after.bytesParsed, Buffer.byteLength(message('user', 'first user message and fallback title')));
  assert.equal((await f.snapshot(ids[0])).title, 'first user message and fallback title');
  const revoked = await syncSgCodexContent({ ...f.options, account: undefined, loadBindings: async () => ({}) });
  assert.deepEqual(revoked, []);
  await assert.rejects(f.snapshot(ids[0]), { code: 'ENOENT' });
});
