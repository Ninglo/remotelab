import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const a = 'person_fixture_a', b = 'person_fixture_b';
const fixture = `#!/usr/bin/python3
import os, sys, secrets, time
from pathlib import Path
from urllib.parse import urlencode
file = Path.home()/'.gemini/antigravity-cli/antigravity-oauth-token'
if sys.argv[1:] == ['usage']:
    error_file = Path(__file__).with_name('usage-stderr')
    if error_file.is_file():
        print(error_file.read_text(), file=sys.stderr)
        sys.exit(1)
    sys.exit(0 if file.read_text().startswith('fixture-token') else 1)
print('Select login method:\\n> 1. Google OAuth', flush=True)
input()
url = 'https://accounts.google.com/o/oauth2/auth?' + urlencode(dict(response_type='code', code_challenge_method='S256', redirect_uri='https://antigravity.google/oauth-callback', state=secrets.token_hex(10), code_challenge='challenge'))
print(url, flush=True)
print('After authenticating, copy the code displayed in the browser and paste it below:', flush=True)
code = input()
if code not in ('fixture-code-a', 'fixture-code-b'):
    sys.exit(2)
file.parent.mkdir(parents=True)
file.write_text('fixture-token-' + code[-1])
while True: time.sleep(0.1)
`;

test('SG browser binding executes the official SSH handoff and isolates account selection', { skip: process.platform !== 'linux' }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'agy-server-test-'));
  setIsolatedTestHome(home);
  t.after(() => rm(home, { recursive: true, force: true }));
  const { createServerAntigravityAuth, createServerAntigravityRouting, PUBLIC_ANTIGRAVITY_SLOT, antigravityProfileEnv, serverAntigravityEnabled }
    = await import('../chat/antigravity-server-auth.mjs');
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
  const shared = createServerAntigravityAuth({ root: join(home, 'shared'), resolveCommand: () => command,
    allowed: id => id === PUBLIC_ANTIGRAVITY_SLOT });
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
  t.after(async () => { await Promise.all([manager.cancel(a), manager.cancel(b), shared.cancel(PUBLIC_ANTIGRAVITY_SLOT, a)]);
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
  assert.equal((await call(a, 'public/start', {})).code, 200, 'a designated non-admin can start login');
  const designatedState = await wait(a, d => d.login?.url, true);
  assert.equal(designatedState.canDisconnect, false);
  assert.deepEqual((await call(b, 'public/status')).data, { bound: false, canManage: false, canDisconnect: false });
  const otherAdmin = (await call(b, 'public/status', undefined, admin)).data;
  assert.equal(otherAdmin.login, null, 'another administrator cannot see the OAuth link');
  assert.equal(otherAdmin.occupied, true);
  assert.equal((await call(b, 'public/submit', { code: 'fixture-code-b' }, admin)).code, 409);
  assert.equal((await call(b, 'public/cancel', {}, admin)).code, 409);
  assert.equal((await call(a, 'public/submit', { code: 'fixture-code-a' })).code, 200);
  await wait(a, d => !d.login && d.bound, true);
  const publicRev = await routing.revisionFor(a, feishu);
  assert.match(publicRev, /^public:/);
  assert.equal(await routing.revisionFor(a, { ...feishu, recordUserMessage: false }), publicRev, 'already-observed Feishu messages are still human requests');
  assert.equal(await routing.revisionFor(a, { ...feishu, sourceContext: { connector: 'feishu', sender: { senderType: 'app' } } }), '');
  const publicHome = await routing.requireHome(a, publicRev);
  assert.equal(await readFile(join(publicHome, '.gemini/antigravity-cli/antigravity-oauth-token'), 'utf8'), 'fixture-token-a');
  assert.notEqual(dirname(publicHome), dirname(homeA));
  assert.equal(await routing.revisionFor(b, feishu), revB, 'personal binding wins for the same Feishu commands');
  assert.equal(await routing.revisionFor(a, { ...feishu, internalOperation: 'review' }), '');
  assert.equal(await routing.revisionFor(a, { sourceContext: feishu.sourceContext }), '');
  assert.equal(await routing.revisionFor(a, {}), '');
  assert.equal(await routing.revisionFor('', feishu), '');
  assert(!canForwardNativeRequest(request('next', a, publicRev), request('prev', a, revA)));
  await call(a, 'public/start', {});
  await wait(a, d => d.login?.url, true);
  await call(a, 'public/submit', { code: 'fixture-unusable' });
  await wait(a, d => !d.login && d.error, true);
  assert.equal(await routing.revisionFor(a, feishu), publicRev, 'failed rebind never changes the active shared credential');
  assert.deepEqual((await call(b, 'public/status')).data, { bound: true, canManage: false, canDisconnect: false });
  assert.equal((await call(a, 'public/disconnect', {})).code, 403, 'only an administrator may disconnect');
  assert.equal((await call(b, 'public/disconnect', {}, admin)).data.bound, false);
  assert.equal(await routing.revisionFor(a, feishu), '');
  await assert.rejects(routing.requireHome(a, publicRev), /已变化/);
  assert.equal(await routing.revisionFor(b, feishu), revB);
});
