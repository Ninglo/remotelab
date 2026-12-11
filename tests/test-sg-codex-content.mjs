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
    r['collect'](fd, Path(sys.argv[2]), os.getuid(), options['maxBytes'], options.get('claudemukaOnly', False))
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
    loadFilter: async () => () => true, registeredGroup: async () => true });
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
  const { loadReferenceContentFilter } = await import('../chat/request-access-guard.mjs');
  const guardFile = join(f.dir, 'guard.json');
  await writeFile(guardFile, JSON.stringify({ version: 2, policyId: 'synthetic', allowPairs: [],
    rules: [{ id: 'synthetic-hr', category: 'protected', all: ['SYNTHETIC_HR_POLICY'] }] }));
  const needle = 'bodyonlycompany';
  await writeFile(f.rollout(ids[0], true), event('session_meta', { id: ids[0], title: 'Old Codex' })
    + message('user', needle) + event('response_item', { type: 'function_call_output', output: 'tooloutputneedle' })
    + message('assistant', 'OPENAI_API_KEY=synthetic-credential-fixture')
    + message('user', '<user_shell_command>tooloutputneedle</user_shell_command>'));
  await writeFile(f.rollout(ids[1]), event('session_meta', { id: ids[1], cwd: '/data/home/hr/team' })
    + message('user', 'synthetichronly'));
  await writeFile(f.rollout(ids[2]), message('user', 'SYNTHETIC_HR_POLICY synthetichronly'));
  const project = join(f.home, '.claudemuka', 'sessions', 'projects', '-fixture');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, ids[3] + '.jsonl'),
    JSON.stringify({ type: 'user', sessionId: ids[3], timestamp, cwd: '/fixture',
      message: { role: 'user', content: needle } }) + '\n');
  await f.run({ account: undefined, guardFile });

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
      loadBindings: f.options.loadBindings, loadFilter: () => loadReferenceContentFilter(guardFile),
      registeredGroup: async origin => origin.target.chatId !== 'e',
      internalGroup: async origin => ['b', 'c'].includes(origin.target.chatId),
      restrictedRuntime: () => restricted }),
  });
  const webOptions = { authSession: { personId: 'other', identityId: 'other-identity' } };
  const from = (session, scope) => ({ scope, authSession: service, sourceSessionId: session.id,
    sourceRequestId: 'verified', sessionId: session.id });
  const idsFor = async (query, options) => (await search(query, options)).sessions.map(row => row.id).sort();
  const matches = [ids[0], ids[3]];
  for (const opts of [webOptions, from(web, 'all'), from(p2p, 'private-chat'), from(group, 'group'), from(topic, 'group')])
    assert.deepEqual(await idsFor(needle, opts), matches);
  for (const opts of [undefined, { authSession: service }, { authSession: { personId: visitor } },
    from(externalSender, 'private-chat'), from(externalGroup, 'group'), from(unregistered, 'group'),
    { ...from(group, 'group'), sourceRequestId: 'unknown' },
    { ...webOptions, scope: 'personal-context' }])
    assert.deepEqual(await idsFor(needle, opts), []);
  for (const query of ['synthetichronly', 'tooloutputneedle', 'credential'])
    assert.deepEqual(await idsFor(query, webOptions), []);
  assert.deepEqual(await idsFor('websessionneedle', from(web, 'all')), []);
  restricted = true;
  assert.deepEqual(await idsFor(needle, webOptions), []);
});

test('US Claude uses the company search gate and a US resume command', async t => {
  const f = await fixture(t);
  const { createSgCodexContentSearch } = await import('../chat/sg-codex-content-search.mjs');
  const { createSessionLogSearch } = await import('../chat/session-log-search.mjs');
  const searchContent = createSgCodexContentSearch({ root: f.root, companySharing: true,
    loadBindings: f.options.loadBindings, loadFilter: async () => () => true });
  const folder = join(f.home, '.claudemuka', 'sessions', 'projects', 'project');
  await mkdir(folder, { recursive: true });
  const row = { type: 'user', sessionId: ids[0], timestamp, cwd: '/example',
    message: { role: 'user', content: [{ type: 'text', text: 'usfixtureonly' }] } };
  await writeFile(join(folder, ids[0] + '.jsonl'), JSON.stringify(row) + '\n');
  const report = await f.run({ account: undefined, claudemukaOnly: true, fullProjection: true });
  assert.equal(report.sources.claudemuka, 1);
  assert.equal(report.sources.codex, 0);
  const hit = await searchContent({ companyReader: true, allowContent: () => true,
    match: record => ({ score: 1, updatedAt: record.updatedAt, result: () => record }) });
  assert.equal(hit.rows[0].segments[0].text, 'usfixtureonly');
  assert.deepEqual((await searchContent({ principal: { authKind: 'service' } })).rows, []);
  const search = createSessionLogSearch({
    historyDir: join(f.dir, 'history'), indexDir: join(f.dir, 'index'), list: async () => [],
    codexContent: async () => ({ rows: [], incomplete: false }),
    usClaudeContent: ({ match }) => Promise.resolve({ rows: hit.rows.map(record => match(record).result()) }),
  });
  const result = await search('usfixtureonly', { authSession: { personId: 'person-owner' } });
  assert.equal(result.sessions[0].source, 'us-claude');
  assert.equal(result.sessions[0].resume, 'muka us resume ' + ids[0]);
});
