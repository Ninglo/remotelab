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
    r['collect'](fd, Path(sys.argv[2]), os.getuid(), options['maxBytes'], options.get('claudemukaOnly', False),
                 int(sys.argv[3]) if len(sys.argv) == 4 else None)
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
  const openSource = (_account, _binding, sourceHome, archiveLimit) => spawn('/usr/bin/python3',
    ['-I', '-B', '-u', '-c', begin, reader, sourceHome, ...(archiveLimit ? [String(archiveLimit)] : [])],
    { stdio: ['pipe', 'pipe', 'ignore'] });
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

test('a larger plain archive budget rechecks cached gaps without relaxing live or compressed limits', async t => {
  const f = await fixture(t, { maxBytes: 4096 });
  const body = event('response_item', { type: 'custom_tool_call_output', output: 'x'.repeat(5000) })
    + message('user', 'archived input') + message('assistant', 'archived reply');
  await writeFile(f.rollout(ids[0], true), body);
  await writeFile(f.rollout(ids[1]), body);
  await writeFile(f.rollout(ids[2], true) + '.zst', execFileSync('/usr/bin/zstd', ['-q', '-c'], { input: body }));
  await writeFile(f.rollout(ids[3], true), body.repeat(2));
  assert.equal((await f.run()).gaps.length, 4);
  const options = { openSource: (...args) => f.options.openSource(...args, 8192) };
  const dry = await f.run({ ...options, dryRun: true });
  assert.equal(dry.bytesParsed, Buffer.byteLength(body));
  assert.deepEqual(dry.gaps.map(g => g.threadId), ids.slice(1, 4));
  assert.deepEqual(await f.run(options), dry);
  const snapshot = await f.snapshot(ids[0]);
  assert.equal(snapshot.complete, true);
  assert.deepEqual(snapshot.segments.map(s => s.text), ['archived input', 'archived reply']);
  assert.equal((await f.run(options)).bytesParsed, 0);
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

test('excluded workspace stops parsing while ordinary accounts retain text regardless of keywords', async t => {
  const f = await fixture(t);
  await writeFile(f.rollout(ids[0]), event('session_meta', { id: ids[0], cwd: '/home/hr/example' }) + 'junk after protected header\n');
  await writeFile(f.rollout(ids[1]), message('user', 'ordinary fixture'));
  await f.run();
  await appendFile(f.rollout(ids[1]), message('assistant', 'HR 配置与 .bashrc 周复盘'));
  const report = await f.run();
  assert.deepEqual(report.gaps, []);
  await assert.rejects(f.snapshot(ids[0]), { code: 'ENOENT' });
  assert.equal((await f.snapshot(ids[1])).segments.at(-1).text, 'HR 配置与 .bashrc 周复盘');
});

test('global and registered group history searches enforce shared threads, live bindings and coverage', async t => {
  const f = await fixture(t);
  const { createSgCodexContentSearch } = await import('../chat/sg-codex-content-search.mjs');
  const { createSessionLogSearch } = await import('../chat/session-log-search.mjs');
  const { readSgCodexBindings } = await import('../lib/sg-codex-content-store.mjs');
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
  await writeFile(f.rollout(ids[0]), event('session_meta', { id: ids[0], title: 'Shared title' })
    + message('user', 'A '.repeat(300) + ' sharedneedle ' + 'end '.repeat(200)));
  await writeFile(f.rollout(ids[1]), message('user', 'Shared candidate sharedneedle')
    + message('assistant', 'HR 周复盘 outside the matching segment'));
  await writeFile(f.rollout(ids[2]), message('user', 'Unshared thread privateneedle'));
  await f.run();
  const codexContent = createSgCodexContentSearch({ root: f.root,
    loadBindings: () => readSgCodexBindings(bindingFile, { owner: process.getuid() }),
    registeredGroup: origin => routingPilotCardScope(origin, registry) });
  const search = createSessionLogSearch({ codexContent, historyDir: join(f.dir, 'history'),
    indexDir: join(f.dir, 'index'), list: async () => [groupSession, otherGroup], readCaseConfig: async () => ({}) });
  const service = { authKind: 'service' };
  const scoped = { scope: 'group', sourceSessionId: groupSession.id, authSession: service };
  const hit = await search('sharedneedle', scoped);
  assert.equal(hit.incomplete, false);
  assert.deepEqual(hit.sessions.map(row => row.id).sort(), ids.slice(0, 2));
  const row = hit.sessions.find(item => item.id === ids[0]);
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

test('claudemuka scans historical transcripts and projects main user/assistant text', async t => {
  const f = await fixture(t);
  const registry = join(f.home, '.claudemuka', 'index-v1');
  const project = join(f.home, '.claudemuka', 'sessions', 'projects', '-fixture');
  await mkdir(registry, { recursive: true });
  await mkdir(project, { recursive: true });
  const nativeId = ids[0], id = 'claudemuka:' + nativeId;
  const file = join(project, nativeId + '.jsonl');
  const claude = (role, content, flags = {}, sessionId = nativeId) =>
    JSON.stringify({ type: role, sessionId, timestamp, cwd: '/fixture', message: { role, content }, ...flags }) + '\n';
  const text = text => ({ type: 'text', text });
  await writeFile(join(registry, nativeId), '-fixture/' + nativeId + '.jsonl\n');
  await writeFile(file, claude('user', '普通测试标题') + claude('assistant', [
    text('bodyonlyneedle'), text('<private>hiddenneedle</private>'),
    { type: 'thinking', thinking: 'hiddenneedle' }, { type: 'tool_use', input: { label: 'hiddenneedle' } },
  ]) + claude('user', [{ type: 'tool_result', content: [text('hiddenneedle')] }, { type: 'document', source: 'hiddenneedle' }])
    + claude('user', [text('hiddenneedle')], { toolUseResult: { value: 'hiddenneedle' } })
    + claude('assistant', [text('hiddenneedle')], { isSidechain: true })
    + claude('assistant', [text('hiddenneedle')], { isApiErrorMessage: true })
    + claude('user', 'hiddenneedle', { isCompactSummary: true })
    + claude('user', '<local-command-stdout>hiddenneedle</local-command-stdout>')
    + claude('user', 'ANTHROPIC_AUTH_TOKEN: synthetic-credential-fixture')
    + claude('user', 'hiddenneedle', {}, ids[1]));
  await writeFile(join(project, ids[1] + '.jsonl'), claude('user', 'historical Claude transcript', {}, ids[1]));
  await writeFile(f.rollout(nativeId), 'old Codex rollout deliberately unreadable\n');
  const dry = await f.run({ claudemukaOnly: true, dryRun: true });
  assert.deepEqual([dry.threads, dry.parsed, dry.gaps], [2, 2, []]);
  assert.deepEqual(await f.run({ claudemukaOnly: true }), dry);
  const snapshot = await f.snapshot(id);
  assert.equal(snapshot.source, 'claudemuka');
  assert.equal(snapshot.title, '普通测试标题');
  assert.deepEqual(snapshot.segments.map(({ role, text }) => [role, text]), [
    ['user', '普通测试标题'], ['assistant', 'bodyonlyneedle'],
  ]);
  const inc = claude('assistant', [text('secondnightneedle')]);
  await appendFile(file, inc);
  assert.equal((await f.run({ claudemukaOnly: true })).bytesParsed, Buffer.byteLength(inc));
  assert.equal((await f.run({ claudemukaOnly: true })).skipped, 2);

  const { createSgCodexContentSearch } = await import('../chat/sg-codex-content-search.mjs');
  const { createSessionLogSearch } = await import('../chat/session-log-search.mjs');
  const group = { sourceRouteId: 'fixture-bot', tenantKey: 'tenant', chatId: 'group' };
  const groupSession = { id: 'c'.repeat(32), name: 'Fixture group', conversation: {
    connector: 'feishu', sourceRouteId: group.sourceRouteId, target: { ...group, chatType: 'group' },
  } };
  const account = { uid: 1200, personId: 'person-owner', threadShares: { [nativeId]: [group] } };
  const codexContent = createSgCodexContentSearch({ root: f.root, loadBindings: async () => ({ employee: account }),
    registeredGroup: async () => true });
  const search = createSessionLogSearch({ codexContent, historyDir: join(f.dir, 'history'), indexDir: join(f.dir, 'index'),
    list: async () => [groupSession], readCaseConfig: async () => ({}) });
  const q = 'bodyonlyneedle';
  const mine = await search(q, { authSession: { personId: 'person-owner' } });
  assert.deepEqual(mine.sessions.map(({ source, id, resume, excerpt }) => ({ source, id, resume, excerpt })),
    [{ source: 'claudemuka', id: nativeId, resume: 'claudemuka resume ' + nativeId, excerpt: q }]);
  assert.deepEqual((await search(q, { authSession: { personId: 'other' } })).sessions, []);
  const groupSearch = { scope: 'group', sourceSessionId: groupSession.id, authSession: { authKind: 'service' } };
  assert.deepEqual((await search(q, groupSearch)).sessions, [], 'a Codex grant for the same UUID does not grant Claude access');
  account.threadShares = { [id]: [group] };
  assert.equal((await search(q, groupSearch)).sessions[0].id, nativeId);
  account.threadShares = {};
  assert.deepEqual((await search(q, groupSearch)).sessions, []);
  assert.deepEqual((await search('hiddenneedle', { authSession: { personId: 'person-owner' } })).sessions, []);
});

test('company search requires a signed-in Person or verified source and an internal registered group', async t => {
  const f = await fixture(t);
  const { createSgCodexContentSearch } = await import('../chat/sg-codex-content-search.mjs');
  const { createSessionLogSearch } = await import('../chat/session-log-search.mjs');
  const needle = 'bodyonlycompany';
  await writeFile(f.rollout(ids[0], true), event('session_meta', { id: ids[0], title: 'Old Codex' })
    + message('user', needle) + event('response_item', { type: 'function_call_output', output: 'tooloutputneedle' })
    + message('assistant', 'OPENAI_API_KEY=synthetic-credential-fixture')
    + message('user', '<user_shell_command>tooloutputneedle</user_shell_command>'));
  await writeFile(f.rollout(ids[1]), event('session_meta', { id: ids[1], cwd: '/data/home/hr/team' })
    + message('user', 'synthetichronly'));
  await writeFile(f.rollout(ids[2]), message('user', 'HR 周复盘 ordinaryreview'));
  const project = join(f.home, '.claudemuka', 'sessions', 'projects', '-fixture');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, ids[3] + '.jsonl'),
    JSON.stringify({ type: 'user', sessionId: ids[3], timestamp, cwd: '/fixture',
      message: { role: 'user', content: needle } }) + '\n');
  await f.run({ account: undefined });

  const people = [{ id: 'other', identities: [{ id: 'other-identity', kind: 'web' }] }];
  const service = { authKind: 'service', personId: 'other' };
  const route = 'fixture-bot', tenant = 'company', visitor = 'external-tenant';
  const origin = (letter, chatType, senderTenant = tenant) => {
    const sourceContext = { connector: 'feishu', sourceRouteId: route, chatId: letter, tenantKey: tenant, chatType,
      sender: { senderType: 'user', tenantKey: senderTenant } };
    return { id: letter.repeat(32), name: 'Fixture', sourceContext, creatorIdentityId: 'other-identity' };
  };
  const p2p = origin('a', 'p2p'), group = origin('b', 'group'), topic = origin('c', 'topic'),
    externalGroup = origin('d', 'group'), unregistered = origin('e', 'group'), externalSender = origin('f', 'p2p', visitor);
  const web = { id: '1'.repeat(32), name: 'Browser', creatorIdentityId: 'other-identity' };
  const foreignWeb = { id: '2'.repeat(32), name: 'websessionneedle', creatorIdentityId: 'another-identity' };
  const sessions = [p2p, group, topic, externalGroup, unregistered, externalSender, web, foreignWeb];
  let restricted = false;
  const search = createSessionLogSearch({
    companyTenant: tenant, authDirectory: () => ({ people }), list: async () => sessions,
    historyDir: join(f.dir, 'history'), indexDir: join(f.dir, 'index'), readCaseConfig: async () => ({}),
    readSourceRequest: async (id, requestId) => requestId === 'verified' ? { options: {
      feishuConnectorAuthenticated: true, initiatedByIdentityId: 'other-identity',
      sourceContext: sessions.find(session => session.id === id)?.sourceContext,
    } } : null,
    codexContent: createSgCodexContentSearch({ root: f.root, companySharing: true,
      loadBindings: f.options.loadBindings,
      registeredGroup: async origin => origin.target.chatId !== 'e',
      internalGroup: async origin => ['b', 'c'].includes(origin.target.chatId),
      restrictedRuntime: () => restricted }),
  });
  const webOptions = { authSession: { personId: 'other', identityId: 'other-identity' } };
  const from = (session, scope) => ({ scope, authSession: service, sourceSessionId: session.id,
    sourceRequestId: 'verified', sessionId: session.id });
  const idsFor = async (query, options) => (await search(query, options)).sessions.map(row => row.id).sort();
  const matches = [ids[0], ids[3]];
  const file = join(f.root, 'team-knowledge.json');
  const entry = { title: '相机缺帧', day: '2025-01-01', excerpt: '核对时间戳', aliases: ['depthgap'] };
  const putTeam = row => writeFile(file, JSON.stringify({ schema: 1, through: '2025-01-01', rows:[row] }), { mode:0o600 });
  await putTeam(entry);
  for (const opts of [webOptions, from(web, 'all'), from(p2p, 'private-chat'), from(group, 'group'), from(topic, 'group')]) {
    const result = await search('depthgap', opts);
    assert.equal(result.teamKnowledge.stale, true);
    assert.equal(result.incomplete, true);
    assert.equal(result.teamKnowledge.hits[0].excerpt, entry.excerpt);
    assert.equal(result.teamKnowledge.hits[0].source, 'data-team');
    assert.equal(result.teamKnowledge.hits[0].aliases, undefined);
    assert.equal(result.sessions.length, 0);
    assert.equal((await search('相机缺帧',opts)).teamKnowledge.hits[0].title, entry.title);
  }
  for (const opts of [webOptions, from(web, 'all'), from(p2p, 'private-chat'), from(group, 'group'), from(topic, 'group')])
    assert.deepEqual(await idsFor(needle, opts), matches);
  for (const opts of [undefined, { authSession: service }, { authSession: { personId: visitor } },
    from(externalSender, 'private-chat'), from(externalGroup, 'group'), from(unregistered, 'group'),
    { ...from(group, 'group'), sourceRequestId: 'unknown' },
    { ...webOptions, scope: 'personal-context' }]) {
    assert.deepEqual(await idsFor(needle, opts), []);
    assert.equal((await search('depthgap', opts)).teamKnowledge, undefined);
  }
  await putTeam({...entry, refs:['internal-only']});
  const broken = await search(needle, webOptions);
  assert.equal(broken.teamKnowledge, undefined);
  assert.equal(broken.incomplete, true);
  assert.deepEqual(broken.sessions.map(r=>r.id).sort(),matches);
  await putTeam(entry);
  assert.deepEqual(await idsFor('ordinaryreview', webOptions), [ids[2]]);
  for (const query of ['synthetichronly', 'tooloutputneedle', 'credential'])
    assert.deepEqual(await idsFor(query, webOptions), []);
  assert.deepEqual(await idsFor('websessionneedle', from(web, 'all')), []);
  restricted = true;
  assert.equal((await search('depthgap', webOptions)).teamKnowledge, undefined);
  assert.deepEqual(await idsFor(needle, webOptions), []);
});

const agyFixture = async t => {
  const f = await fixture(t);
  const root = join(f.home, '.gemini/antigravity');
  const log = join(root, 'brain', ids[0], '.system_generated/logs/transcript.jsonl');
  const db = join(root, 'conversations', ids[0] + '.db');
  await mkdir(dirname(log), { recursive: true });
  await mkdir(dirname(db), { recursive: true });
  const id = 'agy:' + ids[0];
  const head = '头'.repeat(680), tail = '尾'.repeat(680);
  const line = (step, middle, user = false) => {
    const short = head + '\n<truncated ' + Buffer.byteLength(middle) + ' bytes>\n' + tail;
    return JSON.stringify({ step_index: step, type: user ? 'USER_INPUT' : 'PLANNER_RESPONSE',
      source: user ? 'USER_EXPLICIT' : 'MODEL', status: 'DONE', created_at: timestamp,
      content: user ? '<USER_REQUEST>\n' + short + '\n</USER_REQUEST><ADDITIONAL_METADATA>not-visible' : short,
      truncated_fields: ['content'] }) + '\n';
  };
  const start = JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'start', created_at: timestamp }) + '\n';
  function database(steps, uuid = ids[0]) {
    const source = String.raw`
import json, sqlite3, sys
def varint(n):
    return bytes([n]) if n < 128 else bytes([128 | (n & 127)]) + varint(n >> 7)
def field(k,v):
    return varint(k*8+2) + varint(len(v)) + v
db = sqlite3.connect(sys.argv[1])
db.executescript('DROP TABLE IF EXISTS trajectory_meta; DROP TABLE IF EXISTS steps; CREATE TABLE trajectory_meta(cascade_id TEXT); CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_format INTEGER, step_payload BLOB);')
db.execute('INSERT INTO trajectory_meta VALUES (?)',(sys.argv[2],))
data=json.load(sys.stdin)
for step in data['steps']:
    text=(step.get('head',data['head'])+step['middle']+data['tail']).encode()
    second=text if not step.get('ambiguous') else b'not-a-match'
    private=field(10,b'INTERNAL_THOUGHT')
    body=field(19,field(2,text)+field(3,field(1,second))) if step.get('user') else field(20,field(1,text)+private+field(8,second))
    payload=b'\x80' if step.get('broken') else b'\x08\x0f'+private+body
    db.execute('INSERT INTO steps VALUES (?,?,?,?,?)',(step['idx'],step.get('type',14 if step.get('user') else 15),3,step.get('format',0),payload))
db.commit()
db.close()
`;
    execFileSync('/usr/bin/python3', ['-I','-B','-c',source,db,uuid], { input: JSON.stringify({ head, tail, steps }) });
  }
  return { ...f, log, db, id, line, start, database, head, tail };
};

test('SG restores exact Unicode message text after a late checkpoint and preserves incremental coverage', async t => {
  const f = await agyFixture(t);
  const steps = [{ idx: 1, user: true, middle: '提问' }, { idx: 2, middle: '原始回复' }, { idx: 3, middle: 'new answer' }];
  await writeFile(f.log, f.line(1, steps[0].middle, true) + f.line(2, steps[1].middle));
  const before = await f.run();
  assert.equal(before.agyTruncated, 1);
  f.database(steps);
  const dbBefore = await readFile(f.db);
  const restored = await f.run();
  assert.deepEqual([restored.agyRecoveredMessages, restored.agyTruncated, restored.gaps], [2, 0, []]);
  assert.deepEqual((await f.snapshot(f.id)).segments.map(s => s.text), steps.slice(0, 2).map(s => f.head + s.middle + f.tail));
  assert.equal((await f.snapshot(f.id)).complete, true);
  assert.equal((await f.run()).bytesParsed, 0);
  const next = f.line(3, steps[2].middle);
  await appendFile(f.log, next);
  const appended = await f.run();
  assert.equal(appended.bytesParsed, Buffer.byteLength(next));
  assert.equal(appended.agyRecoveredMessages, 3);
  assert.deepEqual(await readFile(f.db), dbBefore);
  assert.doesNotMatch(JSON.stringify(await f.snapshot(f.id)), /INTERNAL_THOUGHT|not-visible|truncated/);
  f.database(steps, ids[1]);
  const wrong = await f.run();
  assert.deepEqual([wrong.agyRecoveredMessages, wrong.agyTruncated], [0, 1]);
  assert.equal((await f.snapshot(f.id)).sourceCuts.length, 3);
});

test('SG preserves the cut on unsupported, ambiguous, missing or untrusted native steps', async t => {
  const f = await agyFixture(t);
  const variants = [{ head: 'X'.repeat(Buffer.byteLength(f.head)) }, { ambiguous: true }, { broken: true },
    { type: 132 }, { format: 1 }, { middle: 'length mismatch' }];
  const steps = variants.map((v,i) => ({ idx: i + 1, middle: 'body', ...v }));
  await writeFile(f.log, f.start + steps.map(s => f.line(s.idx, 'body')).join('') + f.line(42, 'body'));
  f.database(steps);
  const result = await f.run();
  assert.equal(result.agyRecoveredMessages, 0);
  assert.equal((await f.snapshot(f.id)).sourceCuts.length, steps.length + 1);
  await rm(f.db);
  const other = join(f.dir, 'external.db');
  f.database([{ idx: 1, middle: 'body' }]);
  await writeFile(other, await readFile(f.db));
  await rm(f.db);
  await symlink(other, f.db);
  assert.equal((await f.run()).agyRecoveredMessages, 0);
  assert.equal((await f.snapshot(f.id)).complete, false);
});

test('native restoration applies the original hidden, credential and workspace exclusions', async t => {
  const f = await agyFixture(t);
  const steps = [{ idx: 1, middle: '<hide>PRIVATE_MIDDLE</hide>ok' }, { idx: 2, middle: ' password=blockedCandidate ' }];
  f.database(steps);
  await writeFile(f.log, f.start + steps.map(s => f.line(s.idx, s.middle)).join(''));
  await f.run();
  const row = await f.snapshot(f.id);
  assert.deepEqual(row.segments.map(s => s.text), ['start', f.head + 'ok' + f.tail]);
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE_MIDDLE|blockedCandidate|INTERNAL_THOUGHT/);
  const blocked = { idx: 3, middle: ' /data/home/hr/private ' };
  f.database([...steps, blocked]);
  await appendFile(f.log, f.line(3, blocked.middle));
  assert.equal((await f.run()).excluded, 1);
  await assert.rejects(f.snapshot(f.id), { code: 'ENOENT' });
});

test('SG Antigravity keeps cut timestamps by role across append, rebuild and a legacy manifest', async t => {
  const f = await fixture(t);
  const file = join(f.home, '.gemini/antigravity/brain', ids[0], '.system_generated/logs/transcript.jsonl');
  const line = (type, source, content, created_at, extra) =>
    JSON.stringify({ type, source, content, created_at, truncated_fields: ['content'], ...extra }) + '\n';
  const user = text => line('USER_INPUT', 'USER_EXPLICIT', text, timestamp);
  const second = '2026-01-02T00:00:00.000Z';
  const initial = user('<USER_REQUEST>ok</USER_REQUEST><ADDITIONAL_METADATA><truncated 850 bytes></ADDITIONAL_METADATA>')
    + line('PLANNER_RESPONSE', 'MODEL', 'internal', timestamp, { tool_calls: [{}] });
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, initial);
  assert.equal((await f.run()).agyTruncated, 0);
  await appendFile(file, user('<USER_REQUEST>head<truncated 450 bytes>tail</USER_REQUEST>'));
  await f.run();
  await appendFile(file, line('PLANNER_RESPONSE', 'MODEL', 'part', second));
  await f.run();
  const id = 'agy:' + ids[0];
  const snap = await f.snapshot(id);
  assert.deepEqual(snap.sourceCuts, [{ role: 'user', timestamp }, { role: 'assistant', timestamp: second }]);
  assert.equal(snap.complete, false);
  const statePath = join(f.root, 'state.json');
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  delete state.files[file].hasCutDetails;
  await writeFile(statePath, JSON.stringify(state));
  assert.equal((await f.run()).parsed, 1);
  assert.deepEqual(await f.snapshot(id), snap);
  assert.equal((await f.run()).parsed, 0);
  await writeFile(file, initial);
  assert.equal((await f.run()).agyTruncated, 0);
  assert.equal((await f.snapshot(id)).complete, true);
});

test('SG Antigravity indexes the visible conversation only, handles updates and keeps grants namespaced', async t => {
  const f = await fixture(t);
  const agy = (product, id) => join(f.home, '.gemini', product, 'brain', id, '.system_generated/logs/transcript.jsonl');
  const file = agy('antigravity', ids[0]), id = 'agy:' + ids[0];
  const line = (type, source, content, extra) => JSON.stringify({ type, source, status: 'DONE', created_at: timestamp, content, ...extra }) + '\n';
  const user = (text, extra) => line('USER_INPUT', 'USER_EXPLICIT', text, extra);
  const answer = (text, extra) => line('PLANNER_RESPONSE', 'MODEL', text, extra);
  const put = async (name, body) => { await mkdir(dirname(name), { recursive: true }); await writeFile(name, body); };
  await put(file, answer('agent-only') + user('<USER_REQUEST>agyneedle</USER_REQUEST><ADDITIONAL_METADATA>private path</ADDITIONAL_METADATA>')
    + user('<USER_REQUEST>cut off') + answer('<private>cut off') + answer('no<hide>secret<hide>tail</hide>end</hide>')
    + line('USER_INPUT', 'SYSTEM', 'injected')
    + answer('result<hide>hidden</hide>', { thinking: 'private' }) + line('GENERIC', 'MODEL', 'tool output')
    + answer('intermediate', { tool_calls: [{}] }) + answer('Bearer 1234567890123456789') + user('cookie=not-shared')
    + answer('not done', { status: 'RUNNING' }) + line('SYSTEM_MESSAGE', 'SYSTEM', 'system'));
  await put(agy('antigravity-cli', ids[1]), answer('subagent'));
  await put(agy('antigravity-hub', ids[2]), user('HR workspace', { cwd: '//data/home/hr/work' }));
  await put(agy('antigravity-hub', ids[3]), user('ok') + user('<USER_REQUEST>later</USER_REQUEST><ADDITIONAL_METADATA>/home/hr/docs</ADDITIONAL_METADATA>'));
  await put(f.rollout(ids[0]), message('user', 'different native tool'));
  assert.equal((await f.run({ claudemukaOnly: true })).sources.antigravity, 0);
  const dry = await f.run({ dryRun: true });
  assert.equal(dry.sources.antigravity, 4);
  assert.equal(dry.agyIndexed, 1);
  assert.equal(dry.indexed, 2);
  assert.deepEqual(await f.run(), dry);
  const first = await f.snapshot(id);
  assert.equal(first.source, 'antigravity');
  assert.equal(first.updatedAt, timestamp);
  assert.deepEqual(first.segments.map(s => [s.role, s.text]), [['user','agyneedle'],['assistant','result']]);
  const add = answer('partial answer', { truncated_fields: ['content'] });
  await appendFile(file, add);
  const pass = await f.run();
  assert.equal(pass.bytesParsed, Buffer.byteLength(add));
  assert.equal(pass.agyTruncated, 1);
  await appendFile(file, answer('additional'));
  assert.equal((await f.run()).agyTruncated, 1);
  assert.equal((await f.snapshot(id)).complete, false);
  assert.equal((await f.run()).bytesParsed, 0);
  const { createSgCodexContentSearch } = await import('../chat/sg-codex-content-search.mjs');
  const { createSessionLogSearch } = await import('../chat/session-log-search.mjs');
  const group = { sourceRouteId: 'fixture-bot', tenantKey: 'tenant', chatId: 'group' };
  const groupSession = { id: 'c'.repeat(32), name: 'Fixture group', conversation: {
    connector: 'feishu', sourceRouteId: group.sourceRouteId, target: { ...group, chatType: 'group' },
  } };
  const account = { uid: 1200, personId: 'person-owner', threadShares: { [ids[0]]: [group] } };
  const codexContent = createSgCodexContentSearch({ root: f.root, loadBindings: async () => ({ employee: account }),
    registeredGroup: async () => true });
  const search = createSessionLogSearch({ codexContent, historyDir: join(f.dir, 'history'), indexDir: join(f.dir, 'index'),
    list: async () => [groupSession], readCaseConfig: async () => ({}) });
  const query = 'agyneedle';
  const mine = await search(query, { authSession: { personId: 'person-owner' } });
  assert.deepEqual(mine.sessions.map(({ source, id, resume, sourceTruncated }) => [source,id,resume,sourceTruncated]),
    [['sg-antigravity', ids[0], 'agy --conversation ' + ids[0], true]]);
  assert.equal(mine.incomplete, true);
  assert.deepEqual((await search(query, { authSession: { personId: 'other' } })).sessions, []);
  const groupSearch = { scope: 'group', sourceSessionId: groupSession.id, authSession: { authKind: 'service' } };
  assert.deepEqual((await search(query, groupSearch)).sessions, []);
  account.threadShares = { [id]: [group] };
  assert.equal((await search(query, groupSearch)).sessions[0].source, 'sg-antigravity');
  const db = join(f.home, '.gemini/antigravity/conversations', ids[0] + '.db');
  await put(db, 'do not read');
  await rm(file);
  await symlink(db, file);
  const gap = await f.run();
  assert.equal(gap.agyIndexed, 0);
  assert.ok(gap.gaps.some(g => g.reason === 'agy-missing-transcript'));
  assert.ok(gap.gaps.some(g => g.reason === 'agy-transcript-unavailable'));
  await assert.rejects(f.snapshot(id), { code: 'ENOENT' });
});
