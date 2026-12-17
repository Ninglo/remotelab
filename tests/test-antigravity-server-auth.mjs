import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const a = 'person_fixture_a', b = 'person_fixture_b';
const fixture = `#!/usr/bin/python3
import os, sys, secrets, json
from pathlib import Path
from urllib.parse import urlencode
file = Path.home()/'.gemini/antigravity-cli/antigravity-oauth-token'
marker = Path(str(file)+'-unified-session') if os.environ.get('SSH_CONNECTION') else Path.home()/'.gemini/antigravity-unified-session'
if sys.argv[1:2] == ['usage']:
    if marker.exists(): file = Path(str(file)+'-unified')
    error_file = Path(__file__).with_name('usage-stderr')
    if error_file.is_file():
        print(error_file.read_text(), file=sys.stderr)
        sys.exit(1)
    token = file.read_text()
    try:
        parsed = json.loads(token)
        token = parsed.get('token', '')
    except Exception:
        pass
    if not token.startswith('fixture-token'): sys.exit(1)
    if '--json' in sys.argv:
        print(json.dumps(dict(status='SUCCESS', command=dict(name='usage', data=dict(groups=[dict(name='Gemini Models', buckets=[dict(name='Five Hour Limit Remaining', remaining_fraction=0.75 if token.endswith('a') else 0.25, reset_time='2026-12-11T13:31:20Z', private=token)])])))))
    sys.exit(0)
if sys.argv[1:] != ['login', '--no-browser']:
    sys.exit(2)
if Path(__file__).with_name('stalled').exists():
    print('Select login method:\\n> 1. Continue with Google', flush=True)
    input()
    sys.exit(1)
url = 'https://accounts.google.com/o/oauth2/auth?' + urlencode(dict(response_type='code', code_challenge_method='S256', redirect_uri='https://antigravity.google/oauth-callback', state=secrets.token_hex(10), code_challenge='challenge'))
print('Open this URL in a browser to sign in with Google:')
print('https://example.test/invalid')
print(url + '&redirect_uri=https://example.test/invalid')
print('  ' + url, flush=True)
print('Paste the authorization code (or full callback URL) and press Enter: ', end='', flush=True)
code = input()
if code == 'fixture-no-file': sys.exit(0)
if code not in ('fixture-code-a', 'fixture-code-b', 'fixture-unified-b'):
    sys.exit(2)
file.parent.mkdir(parents=True, exist_ok=True)
if code == 'fixture-unified-b':
    marker.touch()
    file = Path(str(file)+'-unified')
    file.write_text(json.dumps(dict(token='fixture-token-b', id_token_email='new@example.test')))
else:
    file.write_text('fixture-token-' + code[-1])
`;

test('SG browser binding uses agy login --no-browser and isolates account selection', { skip: process.platform !== 'linux' }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'agy-server-test-'));
  setIsolatedTestHome(home);
  t.after(() => rm(home, { recursive: true, force: true }));
  const { createServerAntigravityAuth, antigravityProfileEnv, serverAntigravityEnabled } = await import('../chat/antigravity-server-auth.mjs');
  const { createPublicAntigravityAccounts, createServerAntigravityRouting, PUBLIC_ANTIGRAVITY_SLOT,
    PUBLIC_ANTIGRAVITY_HOST_SLOT, parseAntigravityPublicUsage } = await import('../chat/antigravity-public-accounts.mjs');
  assert.equal(serverAntigravityEnabled(a), true, 'standard browser login needs no instance flag');
  assert.equal(serverAntigravityEnabled('person_system'), false);
  const { handleAntigravityServerAuth, publicAntigravityBindingAccess } = await import('../chat/router-antigravity-server-auth.mjs');
  const { canForwardNativeRequest } = await import('../chat/native-request-dispatch.mjs');
  const command = join(home, 'fake-agy');
  await writeFile(command, fixture, { mode: 0o700 });
  const root = join(home, 'bindings');
  const enabled = id => id === a || id === b;
  const create = () => createServerAntigravityAuth({ root, resolveCommand: () => command, allowed: enabled });
  const manager = create();
  const sharedRoot = join(home, 'shared');
  const publicAccounts = () => createPublicAntigravityAccounts({ root: sharedRoot, resolveCommand: () => command });
  const shared = createPublicAntigravityAccounts({ root: sharedRoot, resolveCommand: () => command, linkTimeoutMs: 1000 });
  const routing = createServerAntigravityRouting({ personal: manager, shared });
  const server = http.createServer((req, res) => {
    const authSession = req.headers['x-fixture-id'] ? { personId: req.headers['x-fixture-id'], authKind: req.headers['x-fixture-kind'] } : null;
    return handleAntigravityServerAuth({ req, res, pathname: req.url, authSession, manager, enabled, shared,
      publicAccess: (request, actor) => publicAntigravityBindingAccess({ personId: actor.personId,
        browser: !request.headers.authorization, restricted: request.headers['x-fixture-restricted'] === '1',
        administrator: request.headers['x-fixture-admin'] === '1' }, a),
      writeJson(response, status, body) { response.statusCode = status; response.end(JSON.stringify(body)); } });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await Promise.all([manager.cancel(a), manager.cancel(b)]);
    await new Promise(resolve => server.close(resolve)); });
  const call = async (id, action, body, extra = {}) => {
    const resp = await fetch('http://127.0.0.1:' + server.address().port + '/api/antigravity-server-auth/' + action, {
      method: body === undefined ? 'GET' : 'POST', headers: { 'x-fixture-id': id, 'Content-Type': 'application/json', ...extra },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert.equal(resp.headers.get('cache-control'), 'private, no-store');
    return { code: resp.status, data: await resp.json() };
  };
  const admin = { 'x-fixture-admin': '1' };
  async function wait(id, pred, isPublic = false) {
    for (let i = 0; i < 100; i++) {
      const { data } = await call(id, isPublic ? 'public/status' : 'status');
      if (pred(data)) return data;
      await delay(40);
    }
    assert.fail('login did not reach the expected state');
  }
  assert.equal((await call(a, 'start', {}, { 'x-fixture-kind': 'service' })).code, 403);
  assert.equal((await call('person_other', 'start', {})).code, 403);
  assert.equal((await call(a, 'start', {}, { 'sec-fetch-site': 'cross-site' })).code, 403);
  assert.equal((await call(a, 'start', { personId: b })).code, 400);
  for (const id of [a, b]) assert.equal((await call(id, 'start', {})).code, 200);
  const [linkA, linkB] = await Promise.all([wait(a, d => d.login?.url), wait(b, d => d.login?.url)]);
  assert.notEqual(linkA.login.url, linkB.login.url);
  assert.equal(new URL(linkA.login.url).origin, 'https://accounts.google.com');
  assert.deepEqual(new URL(linkA.login.url).searchParams.getAll('redirect_uri'), ['https://antigravity.google/oauth-callback']);
  assert.ok(linkA.login.expiresAt - Date.now() > 290_000);
  assert.equal((await call(a, 'submit', { code: 'fixture-code-a' })).code, 200);
  assert.equal((await call(a, 'submit', { code: 'fixture-code-a' })).code, 409);
  assert.equal((await call(b, 'submit', { code: 'fixture-code-b' })).code, 200);
  await Promise.all([a, b].map(id => wait(id, d => !d.login && d.bound)));
  const reloaded = create();
  const revA = await reloaded.getRevision(a), revB = await reloaded.getRevision(b);
  assert.notEqual(revA, revB);
  const homeA = await reloaded.requireHome(a, revA), homeB = await reloaded.requireHome(b, revB);
  assert.equal(await readFile(join(homeA, '.gemini/antigravity-cli/antigravity-oauth-token'), 'utf8'), 'fixture-token-a');
  assert.equal(await readFile(join(homeB, '.gemini/antigravity-cli/antigravity-oauth-token'), 'utf8'), 'fixture-token-b');
  assert.equal(antigravityProfileEnv(homeA).HOME, homeA);
  assert.notEqual(dirname(homeA), dirname(homeB));
  await assert.rejects(reloaded.requireHome(a, revB), /已变化/);
  const request = (key, id, rev) => ({ key, options: { viewPersonId: id, antigravityBindingRevision: rev }, runtimeSelection: { tool: 'antigravity' } });
  const head = request('head', a, revA);
  assert(canForwardNativeRequest(request('same', a, revA), head));
  assert(!canForwardNativeRequest(request('other', b, revA), head));
  assert(!canForwardNativeRequest(request('shared', a, ''), head));
  assert(!canForwardNativeRequest(request('stale', a, revB), head));
  await call(a, 'start', {});
  await wait(a, d => d.login?.url);
  assert.equal((await call(a, 'submit', { code: 'unusable-code' })).code, 200);
  await wait(a, d => !d.login && d.error);
  const warn = t.mock.method(console, 'warn', () => {});
  const privateOutput = 'account@example.test Bearer secret-fixture https://example.test/?code=secret-auth-code';
  for (const [stderr, expected] of [
    ['This account is not eligible for Antigravity.', { reason: 'account-not-eligible' }],
    ['Eligibility check failed: HTTP status 403; rpc error: code = PermissionDenied',
      { reason: 'upstream-error', httpStatus: 403, providerCode: 'PermissionDenied' }],
    ['Eligibility check failed: dial tcp: lookup example.test: no such host',
      { reason: 'network-failure', networkError: 'no such host' }],
    ['Eligibility check failed: unrecognized upstream response', { reason: 'eligibility-check-error' }],
  ]) {
    await writeFile(join(home, 'usage-stderr'), `${stderr}\n${privateOutput}`);
    await call(a, 'start', {});
    await wait(a, d => d.login?.url);
    assert.equal((await call(a, 'submit', { code: 'fixture-code-a' })).code, 200);
    const failure = await wait(a, d => !d.login && d.error);
    const [marker, json] = warn.mock.calls.at(-1).arguments;
    assert.equal(marker, '[antigravity-usage] %s');
    const details = JSON.parse(json);
    assert.match(details.reference, /^[a-f0-9]{12}$/);
    assert.deepEqual(details, { reference: details.reference, reason: 'usage-error', httpStatus: null,
      providerCode: null, networkError: null, exitCode: 1, signal: null, ...expected });
    assert.equal(failure.error, `Google 账号未通过 Antigravity 资格校验。（诊断编号：${details.reference}）`);
    assert.equal(await manager.getRevision(a), revA, 'failed usage check leaves the previous binding intact');
  }
  assert.equal(warn.mock.callCount(), 4);
  await call(a, 'start', {});
  await wait(a, d => d.login?.url);
  await call(a, 'submit', { code: 'fixture-no-file' });
  const missing = await wait(a, d => !d.login && d.error);
  const [tag, detail] = warn.mock.calls.at(-1).arguments;
  assert.equal(tag, '[antigravity-binding] %s');
  const { reference } = JSON.parse(detail);
  assert.match(reference, /^[a-f0-9]{12}$/);
  assert.deepEqual(JSON.parse(detail), { reference, stage: 'credential', code: 'AGY_CREDENTIAL_MISSING' });
  assert.match(missing.error, /未能读取.*独立凭据/);
  assert.ok(missing.error.includes(reference));
  assert.equal(await manager.getRevision(a), revA);
  warn.mock.restore();
  assert.equal((await call(a, 'disconnect', {})).data.bound, false);
  await assert.rejects(reloaded.requireHome(a, revA), /已变化/);
  assert.equal(await reloaded.getRevision(b), revB);

  const feishu = { feishuConnectorAuthenticated: true, sourceContext: { connector: 'feishu', sender: { senderType: 'user' } } };
  assert.equal(await routing.revisionFor(a, feishu), '', 'legacy SG login remains the default before setup');
  assert.equal((await call(b, 'public/start', {})).code, 403, 'ordinary members may not bind a team credential');
  assert.equal((await call(a, 'public/start', {}, { 'x-fixture-kind': 'service' })).code, 403);
  assert.equal((await call(a, 'public/start', {}, { 'x-fixture-restricted': '1' })).code, 403);
  assert.equal((await call(a, 'public/start', {}, { authorization: 'Bearer fixture' })).code, 403);
  assert.equal((await call(a, 'public/start', {}, { 'sec-fetch-site': 'cross-site' })).code, 403);
  await rm(join(home, 'usage-stderr'));
  const { randomUUID } = await import('node:crypto');
  const legacy = randomUUID();
  const legacyDir = join(sharedRoot, PUBLIC_ANTIGRAVITY_SLOT);
  const legacyHome = join(legacyDir, `profile-${legacy}`);
  const tokenPath = '.gemini/antigravity-cli/antigravity-oauth-token';
  await mkdir(dirname(join(legacyHome, tokenPath)), { recursive: true });
  await writeFile(join(legacyHome, tokenPath), 'fixture-token-a');
  await writeFile(join(legacyDir, 'binding.json'), JSON.stringify({ revision: legacy }));
  const publicRev = 'public:' + legacy;
  assert.equal(await routing.revisionFor(a, feishu), publicRev, 'legacy binding stays active without rewriting it');
  await writeFile(join(home, 'stalled'), '');
  assert.equal((await call(a, 'public/start', { label: 'Account 2' })).data.login.phase, 'starting');
  const timeout = await wait(a, d => !d.login && d.error, true);
  assert.match(timeout.error, /获取 Google 授权链接超时/);
  assert.equal(timeout.accounts.length, 1);
  await rm(join(home, 'stalled'));
  await call(a, 'public/start', { label: 'Account 2' });
  await wait(a, d => d.login?.url, true);
  await call(a, 'public/cancel', {});
  assert.ok(!(await wait(a, d => !d.login, true)).error, 'cancel releases the slot without reporting a failed login');
  assert.equal((await call(a, 'public/start', { label: 'Account 2' })).code, 200, 'a designated non-admin can append');
  const designatedState = await wait(a, d => d.login?.url, true);
  assert.equal(designatedState.canDisconnect, false);
  const ordinary = (await call(b, 'public/status')).data;
  assert.equal(ordinary.accounts.length, 1);
  assert.equal(ordinary.login, undefined);
  assert.equal(ordinary.canManage, false);
  const otherAdmin = (await call(b, 'public/status', undefined, admin)).data;
  assert.equal(otherAdmin.login, undefined, 'another administrator cannot see the OAuth link');
  assert.equal(otherAdmin.occupied, true);
  assert.equal((await call(b, 'public/submit', { code: 'fixture-code-b' }, admin)).code, 409);
  assert.equal((await call(b, 'public/cancel', {}, admin)).code, 409);
  assert.equal((await call(a, 'public/submit', { code: 'fixture-unified-b' })).code, 200);
  const ready = await wait(a, d => !d.login && (d.error || d.accounts?.length === 2 && d.accounts.every(row => row.usage.checkedAt)), true);
  assert.ok(!ready.error, ready.error);
  assert.equal(ready.accounts[1].email, undefined);
  assert.equal((await call(b, 'public/status', undefined, admin)).data.accounts[1].email, 'new@example.test');
  assert.deepEqual(ready.accounts.map(row => [row.label, row.usage.state, row.usage.quotas[0].remaining]),
    [['原有公用号', 'available', 0.75], ['Account 2', 'available', 0.25]]);
  assert.equal(ready.accounts[1].usage.quotas[0].resetAt, Date.parse('2026-12-11T13:31:20Z'));
  assert(!JSON.stringify(ready).includes('fixture-token'));
  assert.equal(parseAntigravityPublicUsage('{"status":"ERROR"}'), null);
  const active = await publicAccounts().accounts();
  const second = active[1], secondRev = `public:${second.id}:${second.revision}`;
  const secondBody = { accountId: second.id, revision: second.revision };
  assert.equal(await routing.revisionFor(a, { ...feishu, recordUserMessage: false }, { previousRevision: publicRev }), publicRev,
    'already-observed Feishu messages remain human requests and old conversations keep the old login');
  assert.equal(await routing.revisionFor(a, feishu, { previousRevision: secondRev }), secondRev);
  const newAssignments = await Promise.all(Array.from({ length: 30 }, (_, i) => routing.revisionFor(a, feishu, { sessionId: 'topic-' + i })));
  assert.deepEqual(new Set(newAssignments), new Set([publicRev, secondRev]));
  const secondHome = await publicAccounts().requireHome(second.id, second.revision);
  assert.equal(secondHome, await routing.requireHome(a, secondRev));
  const secondToken = join(secondHome, tokenPath + '-unified');
  assert.equal((await stat(secondToken)).mode & 0o777, 0o600);
  assert.ok(antigravityProfileEnv(secondHome).SSH_CONNECTION);
  await stat(join(secondHome, tokenPath + '-unified-session'));
  await writeFile(join(secondHome, tokenPath), 'fixture-token-stale');
  const unified = await readFile(secondToken);
  await rm(secondToken);
  await assert.rejects(routing.requireHome(a, secondRev), { code: 'AGY_CREDENTIAL_MISSING' },
    'a stale legacy credential cannot replace a missing unified login');
  await writeFile(secondToken, unified, { mode: 0o600 });
  assert.equal(await routing.revisionFor(a, { ...feishu, sourceContext: { connector: 'feishu', sender: { senderType: 'app' } } }), '');
  const publicHome = await routing.requireHome(a, publicRev);
  assert.equal(await readFile(join(publicHome, '.gemini/antigravity-cli/antigravity-oauth-token'), 'utf8'), 'fixture-token-a');
  assert.notEqual(dirname(publicHome), dirname(homeA));
  const shortcut = { feishuAntigravityHost: true, previousRevision: secondRev };
  assert.equal(await routing.revisionFor(b, feishu), revB, 'ordinary Feishu selection prefers personal');
  await assert.rejects(routing.revisionFor(b, feishu, shortcut), /SG 主机登录不可用/,
    'a missing host cannot silently spend personal quota or select another public login');
  await assert.rejects(routing.revisionFor('', feishu, shortcut), /无法核验/);
  assert.equal(await routing.revisionFor(a, { ...feishu, internalOperation: 'review' }), '');
  assert.equal(await routing.revisionFor(a, { sourceContext: feishu.sourceContext }), '');
  assert.equal(await routing.revisionFor(a, {}), '');
  assert.equal(await routing.revisionFor('', feishu), '');
  assert(!canForwardNativeRequest(request('next', a, publicRev), request('prev', a, revA)));
  const legacyBody = { accountId: PUBLIC_ANTIGRAVITY_SLOT, revision: legacy };
  const setRouting = (body, patch) => call(b, 'public/routing', { ...body, ...patch }, admin);
  assert.equal((await call(a, 'public/routing', { ...secondBody, priority: 1 })).code, 403, 'binding delegation does not grant routing management');
  assert.equal((await setRouting(secondBody, { maxConcurrent: 0 })).code, 400);
  const settings = await setRouting(secondBody, { priority: 1, maxConcurrent: 1, label: 'Team Gemini' });
  assert.equal(settings.code, 200);
  assert.equal(settings.data.accounts[1].label, 'Team Gemini');
  assert.equal((await publicAccounts().accounts())[1].maxConcurrent, 1);
  assert.equal(await routing.revisionFor(a, feishu, { sessionId: 'new-topic' }), secondRev);
  assert.equal(await routing.revisionFor(a, feishu, { previousRevision: publicRev }), publicRev, 'existing affinity outranks priority');
  const oneSlot = await routing.acquirePublicSlot(secondRev, { runId: 'fixture-one', waitMs: 0 });
  try {
    assert.equal((await call(b, 'public/status')).data.accounts[1].activeExecutions, 1);
    assert.equal(await routing.revisionFor(a, feishu, { sessionId: 'new-topic' }), publicRev, 'new topics prefer an account with capacity');
    await assert.rejects(routing.acquirePublicSlot(secondRev, { runId: 'fixture-two', waitMs: 0 }), /并发已满/);
    assert.equal((await setRouting(secondBody, { enabled: false })).code, 200);
    assert.equal((await call(b, 'public/status')).data.accounts[1].activeExecutions, 1, 'disable leaves active work alone');
    assert.equal(await routing.revisionFor(a, feishu, { previousRevision: secondRev }), publicRev);
    await assert.rejects(routing.acquirePublicSlot(secondRev, { runId: 'fixture-two', waitMs: 0 }), /已暂停/);
    assert.equal((await setRouting(legacyBody, { enabled: false })).code, 200);
    await assert.rejects(routing.revisionFor(a, feishu), /均已暂停/);
    assert.equal(await routing.revisionFor(b, feishu), revB);
    assert.equal((await setRouting(legacyBody, { enabled: true })).code, 200);
    assert.equal((await setRouting(secondBody, { enabled: true, label: 'Account 2' })).code, 200);
  } finally { await oneSlot.release(); }
  assert.equal((await call(a, 'public/start', { label: 'Account 2' })).code, 409);
  assert.equal((await call(a, 'public/start', { label: 'not-a-team-label@example.test' })).code, 400);
  await call(a, 'public/start', secondBody);
  await wait(a, d => d.login?.url, true);
  await call(a, 'public/submit', { code: 'fixture-unusable' });
  await wait(a, d => !d.login && d.error, true);
  assert.equal(await routing.revisionFor(a, feishu, { previousRevision: secondRev }), secondRev, 'failed renewal keeps the existing profile');
  assert.equal((await call(b, 'public/status')).data.error, undefined);
  assert.equal((await call(a, 'public/disconnect', secondBody)).code, 403, 'only an administrator may disconnect');
  assert.equal((await call(b, 'public/disconnect', { ...secondBody, revision: legacy }, admin)).code, 409);
  assert.equal((await call(b, 'public/disconnect', secondBody, admin)).data.accounts.length, 1);
  await assert.rejects(stat(secondToken), { code: 'ENOENT' });
  await assert.rejects(stat(join(secondHome, tokenPath)), { code: 'ENOENT' });
  await assert.rejects(routing.requireHome(a, secondRev), /已变化/);
  assert.equal(await routing.revisionFor(a, feishu, { previousRevision: secondRev }), publicRev);
  assert.equal((await call(b, 'public/disconnect', legacyBody, admin)).data.bound, false);
  assert.equal(await routing.revisionFor(a, feishu), '');
  await assert.rejects(routing.requireHome(a, publicRev), /已变化/);
  assert.equal(await routing.revisionFor(b, feishu), revB);

  const hostTokenFile = join(home, tokenPath);
  await mkdir(dirname(hostTokenFile), { recursive: true });
  await writeFile(hostTokenFile, JSON.stringify({ token: 'fixture-token-a', id_token_email: 'host-pool@example.test' }));
  const hostAdminView = await wait(b, d => d.accounts?.length === 1 && d.accounts[0].usage.checkedAt, true);
  assert.equal((await call(b, 'public/status', undefined, admin)).data.accounts[0].email, 'host-pool@example.test');
  assert.equal(hostAdminView.accounts[0].email, undefined, 'non-admin status omits raw Google email');
  assert.equal(hostAdminView.accounts[0].id, PUBLIC_ANTIGRAVITY_HOST_SLOT);
  assert.equal(hostAdminView.accounts[0].label, 'SG 主机公用号');
  const hostRev = `public:${PUBLIC_ANTIGRAVITY_HOST_SLOT}:${hostAdminView.accounts[0].revision}`;
  assert.equal(await routing.revisionFor(a, feishu), hostRev);
  assert.equal(await routing.requireHome(a, hostRev), home);
  assert.equal(await routing.revisionFor(b, feishu, shortcut), hostRev);
  assert.equal(await routing.revisionFor(b, { ...feishu, recordUserMessage: false },
    { ...shortcut, previousRevision: revB }), hostRev);
  assert.equal(await routing.revisionFor(b, {}, shortcut), revB, 'Web still uses its personal login');
  assert.equal(await routing.revisionFor(b, { ...feishu, scheduleId: 'test' }, shortcut), '');
  assert.equal(await routing.revisionFor(b, { ...feishu, feishuConnectorAuthenticated: false }, shortcut), revB);
  await writeFile(hostTokenFile, JSON.stringify({ token: 'fixture-token-b', id_token_email: 'host-pool@example.test' }));
  assert.equal(await routing.revisionFor(a, feishu, { previousRevision: hostRev }), hostRev,
    'access-token refresh for the same Google account keeps the public pool revision stable');
  const hostBody = { accountId: PUBLIC_ANTIGRAVITY_HOST_SLOT, revision: hostAdminView.accounts[0].revision };
  assert.equal((await setRouting(hostBody, { label: '酒嘉年 SG 公用号', priority: 2, maxConcurrent: 2 })).data.accounts[0].label, '酒嘉年 SG 公用号');
  assert.equal((await call(b, 'public/start', hostBody, admin)).code, 409, 'browser login cannot shadow the host CLI');
  await setRouting(hostBody, { enabled: false });
  await assert.rejects(routing.revisionFor(b, feishu, shortcut), /主机账号已暂停/);
  assert.equal(await routing.revisionFor(b, feishu), revB);
  await setRouting(hostBody, { enabled: true });
  const hostLease = await routing.acquirePublicSlot(hostRev, { runId: 'fixture-host-slot', waitMs: 0 });
  await hostLease.release();
  assert.equal((await call(b, 'public/disconnect', hostBody, admin)).data.bound, false);
  assert.ok((await readFile(hostTokenFile, 'utf8')).includes('host-pool@example.test'),
    'removing the host slot from the public pool preserves the host CLI token file');
  await assert.rejects(routing.requireHome(a, hostRev), /已变化/);
  await assert.rejects(routing.revisionFor(b, feishu, shortcut), /主机登录不可用/);
  assert.equal(await routing.revisionFor(a, feishu), '');
  await writeFile(join(home, '.gemini/antigravity-unified-session'), '');
  await writeFile(hostTokenFile + '-unified', JSON.stringify({ token: 'fixture-token-b', id_token_email: 'unified-host@example.test' }));
  assert.equal((await call(b, 'public/status', undefined, admin)).data.accounts[0].email, 'unified-host@example.test');
  await wait(b, d => d.accounts[0]?.usage.state === 'available', true);
});

// Opt in with an absolute path after CLI upgrades. No browser, real account or code is needed.
const installed = process.env.TEST_AGY_LOGIN_CLI;
test('installed agy produces a public binding link without a terminal', {
  skip: process.platform !== 'linux' || !installed,
}, async t => {
  const home = await mkdtemp(join(tmpdir(), 'agy-cli-test-'));
  setIsolatedTestHome(home);
  const { createPublicAntigravityAccounts } = await import('../chat/antigravity-public-accounts.mjs');
  const shared = createPublicAntigravityAccounts({ root: join(home, 'public'), hostHome: '', resolveCommand: () => installed });
  const access = { canManage: true, canDisconnect: false };
  const status = () => shared.status(a, access);
  try {
    await shared.mutate('start', { label: 'CLI check' }, a, access);
    await t.waitFor(async () => assert.notEqual((await status()).login?.phase, 'starting'), { timeout: 12_000 });
    const result = await status();
    assert.equal(result.login?.phase, 'authorize', result.error);
    assert.ok(new URL(result.login.url).origin === 'https://accounts.google.com');
  } finally {
    if ((await status()).login) await shared.mutate('cancel', {}, a, access);
    await t.waitFor(async () => assert.ok(!(await status()).login));
    await rm(home, { recursive: true, force: true });
  }
});
