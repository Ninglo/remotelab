import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const home = await mkdtemp(join(tmpdir(), 'remotelab-personal-antigravity-'));
setIsolatedTestHome(home);
process.env.REMOTELAB_PERSONAL_ANTIGRAVITY = '1';
process.env.SECURE_COOKIES = '0';
process.env.REMOTELAB_DISABLE_SYSTEMD_DETACHED_RUNNER = '1';
const config = join(home, '.config/remotelab');
const bin = join(home, 'bin');
await mkdir(bin);
await writeFile(join(bin, 'agy'), `#!/bin/sh
if [ -n "$SSH_CONNECTION" ] && [ "$PWD" = "$HOME" ] && [ "$XDG_CONFIG_HOME" = "$HOME/config" ]; then
  printf 'gemini-bound-high\\tBound (High)\\n'
else
  printf 'gemini-fixture-high\\tGemini Fixture (High)\\n'
fi
`, { mode: 0o700 });
process.env.PATH = [bin, join(process.execPath, '..'), '/usr/bin', '/bin'].join(':');
const people = ['a', 'b'].map((id, index) => ({
  id, name: id, handle: id, identities: [{ id: 'web-' + id, kind: 'web', realm: 'remotelab', subjectId: id }],
  credentials: [{ id: 'token-' + id, type: 'token', token: String(index + 1).repeat(64) }],
}));
const bound = { id: 'person_web', name: 'web', handle: 'web',
  identities: [{ id: 'web-bound', kind: 'web', realm: 'remotelab', subjectId: 'web' }],
  credentials: [{ id: 'token-web', type: 'token', token: '3'.repeat(64) }] };
await mkdir(config, { recursive: true });
await writeFile(join(config, 'auth.json'), JSON.stringify({
  version: 2, primaryPersonId: 'a', administratorPersonIds: ['a'], people: [...people, bound], serviceToken: 'f'.repeat(64),
}));

const server = http.createServer((req, res) => void handleRequest(req, res).catch(error => {
  console.error(error);
  if (!res.headersSent) res.writeHead(500);
  res.end();
}));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
process.env.CHAT_PORT = String(server.address().port);
const base = 'http://127.0.0.1:' + process.env.CHAT_PORT;
const { handleRequest } = await import('../chat/router.mjs');
const { appendEvents } = await import('../chat/history.mjs');
const { mutateSessionMeta } = await import('../chat/session-meta-store.mjs');
const { PROJECT_MEMORY_RUNTIME_FILE } = await import('../chat/project-memory-runtime.mjs');
const cookies = new Map();

async function request(path, method, payload, headers = {}) {
  const result = await fetch(base + path, {
    method, signal: AbortSignal.timeout(30_000), redirect: 'manual',
    headers: { ...headers, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  }).catch(error => { throw new Error(method + ' ' + path + ' failed in fixture', { cause: error }); });
  const text = await result.text();
  return { status: result.status, data: result.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text };
}
const call = (who, path, method = 'GET', payload) => request(path, method, payload, { Cookie: cookies.get(who) });
const device = (token, path, payload = {}) => request('/api/personal-antigravity/device/' + path, 'POST', payload, token ? { Authorization: 'Bearer ' + token } : {});
const route = '/api/personal-antigravity/';
const tool = 'antigravity-personal';

async function enroll(who, dailyMode, modelList) {
  const paired = await call(who, route + 'pair', 'POST', {});
  assert.equal(paired.status, 200, JSON.stringify(paired));
  const { code } = paired.data;
  const redeemed = await device('', 'redeem', { code, dailyMode, modelList });
  assert.equal(redeemed.status, 200, JSON.stringify(redeemed));
  assert.equal((await device('', 'redeem', { code })).status, 403);
  return redeemed.data.token;
}
async function submit(who, session, text, requestId, options = {}) {
  return call(who, '/api/sessions/' + session + '/messages', 'POST', { text, tool, requestId, ...options });
}
async function completed(who, runId, { finalized = false } = {}) {
  const deadline = Date.now() + 6_000;
  while (Date.now() < deadline) {
    const { data } = await call(who, '/api/runs/' + runId);
    if (['completed', 'failed', 'cancelled'].includes(data?.run?.state) && (!finalized || data.run.finalizedAt)) return data.run;
    await delay(100);
  }
  throw new Error('run did not finish');
}

try {
  for (const person of [...people, bound]) {
    const res = await fetch(base + '/login', {
      method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ type: 'token', token: person.credentials[0].token }),
    });
    assert.equal(res.status, 302);
    cookies.set(person.id, res.headers.get('set-cookie').split(';')[0]);
  }
  assert.equal((await call('a', '/api/auth/me')).data.features.personalAntigravityBinding, true);
  assert.equal((await call('a', '/')).data.includes('我的 Antigravity'), true);
  assert.equal((await call('a', route + 'worker')).status, 200);
  const modelRoute = '/api/models?tool=' + tool;
  assert.deepEqual((await call('a', modelRoute)).data.models, []);
  const agyRoute = '/api/models?tool=antigravity';
  assert.match(JSON.stringify((await call('a', agyRoute)).data), /gemini-fixture-high/);
  if (process.platform === 'linux') {
    const dir = join(config, 'server-antigravity', bound.id);
    const revision = '12345678-1234-1234-1234-123456789012';
    const profile = join(dir, 'profile-' + revision, '.gemini', 'antigravity-cli');
    await mkdir(profile, { recursive: true });
    await writeFile(join(profile, 'antigravity-oauth-token'), 'fixture');
    await writeFile(join(dir, 'binding.json'), JSON.stringify({ revision }));
    const res = await fetch(base + agyRoute, { headers: { cookie: cookies.get(bound.id) } });
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual((await res.json()).models.map(m => m.id), ['gemini-bound-high']);
    const other = await call('b', agyRoute + '&personId=' + bound.id);
    assert.deepEqual(other.data.models.map(m => m.id), ['gemini-fixture-high']);
    const service = await request(agyRoute, 'GET', null, { Authorization: 'Bearer ' + 'f'.repeat(64) });
    assert.deepEqual(service.data.models.map(m => m.id), ['gemini-fixture-high']);
    await rm(join(profile, 'antigravity-oauth-token'));
    const missing = await call(bound.id, agyRoute);
    assert.deepEqual(missing.data.models, [], 'missing credentials must not select the host');
    assert.doesNotMatch(missing.data.discoveryError, /fixture|profile-|server-antigravity/);
    await rm(join(dir, 'binding.json'));
    assert.deepEqual((await call(bound.id, agyRoute)).data.models.map(m => m.id), ['gemini-fixture-high']);
  }
  assert.equal((await request(route + 'pair', 'POST', {}, { Authorization: 'Bearer ' + 'f'.repeat(64) })).status, 403);
  const [a, b] = await Promise.all(people.map(async person => {
    const { status, data } = await call(person.id, '/api/sessions', 'POST', { tool, folder: home, name: 'Personal' });
    assert.equal(status, 201, JSON.stringify(data));
    return data.session.id;
  }));
  assert.match((await submit('a', a, 'unbound', 'unbound-request-0001')).data.error, /我的 Antigravity/);
  const previous = await call('a', '/api/sessions', 'POST', { tool: 'codex', folder: home, name: 'Archive fixture' });
  assert.equal(previous.status, 201, JSON.stringify(previous));
  const oldA = previous.data.session.id;
  await appendEvents(oldA, [
    { type: 'message', role: 'user', content: 'orchid-bridge issue' },
    { type: 'message', role: 'assistant', phase: 'final_answer', content: 'orchid-bridge fix confirmed <private>hidden-context</private>' },
    { type: 'message', role: 'assistant', phase: 'commentary', content: 'orchid-bridge provisional content' },
    { type: 'tool_result', output: 'orchid-bridge hidden tool output' },
  ]);
  const oldGemini = (await call('a', '/api/sessions', 'POST', { tool, folder: home, name: 'Gemini fixture' })).data.session.id;
  await appendEvents(oldGemini, [{ type: 'message', role: 'assistant', phase: 'final', content: 'orchid-bridge from Gemini' }]);
  await appendEvents(b, [{ type: 'message', role: 'assistant', content: 'orchid-bridge other-person response' }]);
  await mutateSessionMeta(oldA, meta => {
    meta.workSummary = { summary: 'orchid-bridge migration summary', knownConclusions: ['Verified on both clients'] };
    return true;
  });
  await mutateSessionMeta(b, meta => {
    meta.workSummary = { summary: 'orchid-bridge other-person summary' };
    return true;
  });
  await mkdir(dirname(PROJECT_MEMORY_RUNTIME_FILE), { recursive: true });
  const indexPath = join(home, 'project-index.md');
  const ledgerPath = join(home, 'project-ledger.md');
  await writeFile(indexPath, [
    '| orchid | Orchid | project | — | [memory](projects.md#orchid) |',
    '| private-b | Other person | project | — | [memory](projects.md#other-person) |',
  ].join('\n'));
  await writeFile(ledgerPath, '## Orchid\norchid-bridge approved decision\n## Other person\norchid-bridge other-person project memory');
  await writeFile(PROJECT_MEMORY_RUNTIME_FILE, JSON.stringify({
    schemaVersion: 1, enabled: true, contextEnabled: true, reviewEnabled: false, releaseId: 'fixture',
    indexPath, ledgerPath, workflowPath: join(home, 'project-workflow.md'), groups: [],
    projects: [{ id: 'orchid' }, { id: 'private-b' }],
    sessionBindings: [{ sessionId: oldA, projectIds: ['orchid'] }, { sessionId: b, projectIds: ['private-b'] }],
  }));
  const historyRoute = '/api/sessions/search?scope=personal-context&q=orchid-bridge';
  assert.equal((await request(historyRoute, 'GET', undefined, { Authorization: 'Bearer ' + 'f'.repeat(64) })).status, 403);
  const hitsA = await call('a', historyRoute);
  const hitsB = await call('b', historyRoute);
  assert.equal(hitsA.status, 200);
  assert.equal(hitsB.status, 200);
  assert.deepEqual(new Set(hitsA.data.sessions.map(session => session.id)), new Set([oldA, oldGemini]));
  assert.deepEqual(hitsA.data.sessions.find(session => session.id === oldGemini).matches.map(match => match.excerpt), ['orchid-bridge from Gemini']);
  assert.deepEqual(hitsB.data.sessions.map(session => session.id), [b]);
  const previousSource = hitsA.data.sessions.find(session => session.id === oldA);
  const matches = previousSource.matches;
  assert.deepEqual(matches.map(match => match.excerpt).sort(), ['orchid-bridge fix confirmed', 'orchid-bridge issue']);
  const source = matches.find(match => match.role === 'assistant');
  assert.equal(source.seq, 2);
  assert.equal((await call('b', source.eventPath)).status, 403);
  const question = 'orchid-bridge 项目之前是怎么决定的？';
  await appendEvents(oldA, [{ type: 'message', role: 'assistant', phase: 'final_answer',
    content: 'orchid-bridge 周复盘与 .bashrc' }]);
  const tokenA = await enroll('a', true, [
    'gemini-neon-medium\tGemini Neon (Medium)',
    'gemini-neon-high\tGemini Neon (High)',
  ].join('\n'));
  assert.deepEqual((await call('a', modelRoute)).data.models.map(model => model.id), ['gemini-neon']);
  assert.deepEqual((await call('a', route + 'status')).data, { connected: true, dailyMode: true });
  let acceptA;
  if (process.env.REMOTELAB_TEST_PLAYWRIGHT_MODULE) {
    const { chromium } = await import(process.env.REMOTELAB_TEST_PLAYWRIGHT_MODULE);
    const browser = await chromium.launch({ executablePath: process.env.REMOTELAB_TEST_CHROMIUM_PATH, headless: true, args: ['--no-sandbox'] });
    try {
      const setupPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
      const [setupName, setupValue] = cookies.get('b').split('=');
      await setupPage.context().addCookies([{ name: setupName, value: setupValue, url: base }]);
      await setupPage.goto(base + '/?tab=settings');
      await setupPage.locator('#personalAntigravityNav').click();
      assert.equal(await setupPage.locator('#personalAntigravityPair').isVisible(), false);
      await setupPage.getByRole('button', { name: '连接个人 Gemini' }).click();
      await setupPage.getByRole('link', { name: '下载连接程序' }).waitFor();
      assert.match(await setupPage.locator('#personalAntigravityConnectCommand').innerText(), /node personal-antigravity-device.mjs/);
      await setupPage.locator('#personalAntigravityPair').click();
      await setupPage.waitForFunction(() => document.querySelector('#personalAntigravityCode').textContent.length === 32);
      await setupPage.close();
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      page.setDefaultTimeout(7000);
      const [name, value] = cookies.get('a').split('=');
      await page.context().addCookies([{ name, value, url: base }]);
      await page.goto(base + '/?session=' + a + '&tab=sessions');
      const picker = page.locator('#inlineToolSelect');
      if (await page.locator('#customModeBtn').isVisible()) await page.locator('#customModeBtn').click();
      await picker.selectOption(tool);
      await page.locator('#inlineModelSelect option[value="gemini-neon"]').waitFor({ state: 'attached' });
      assert.equal(await page.locator('#inlineModelSelect option[value="gemini-fixture-high"]').count(), 0);
      assert.equal(await page.getByRole('button', { name: '引用 Index 上下文' }).count(), 0);
      assert.equal(await page.locator('#personalAntigravityHistory').count(), 0);
      await page.locator('#msgInput').fill(question);
      const submitted = page.waitForResponse(response => response.request().method() === 'POST'
        && response.url().endsWith('/api/sessions/' + a + '/messages'));
      await page.locator('#sendBtn').click();
      const resultResponse = await submitted;
      assert.equal(resultResponse.request().postDataJSON().text, question);
      acceptA = { status: resultResponse.status(), data: await resultResponse.json() };
      console.log('Browser: guided setup works, the manual context control is absent, and the question is sent unchanged.');
    } finally { await browser.close(); }
  }
  assert.equal((await submit('b', a, 'send as A', 'impersonation-0001')).status, 403);
  acceptA ||= await submit('a', a, question, 'personal-request-0001');
  const tokenB = await enroll('b');
  assert.deepEqual((await call('b', modelRoute)).data.models, [], 'old devices cannot inherit another account catalog');
  assert.deepEqual((await request(modelRoute, 'GET', undefined, {
    Authorization: 'Bearer ' + 'f'.repeat(64),
  })).data.models, []);
  assert.deepEqual((await call('b', route + 'status')).data, { connected: true, dailyMode: false });
  const acceptB = await submit('b', b, question, 'personal-request-0002');
  assert.equal(acceptA.status, 202, JSON.stringify(acceptA));
  assert.equal(acceptB.status, 202, JSON.stringify(acceptB));
  const [jobA, jobB] = await Promise.all([device(tokenA, 'next'), device(tokenB, 'next')]);
  for (const { data: { job } } of [jobA, jobB]) {
    assert.equal(job.prompt, question, 'the relay sends no retrieved context before a tool call');
    assert.equal(job.indexContextAvailable, true);
    assert.equal(job.runDetails, true);
  }
  assert.equal(jobA.data.job.skipConfirmation, true, 'opted-in private web requests skip confirmation');
  assert.equal(jobB.data.job.skipConfirmation, false, 'existing device programs default to per-request confirmation');
  const jobIdA = jobA.data.job.id;
  const jobIdB = jobB.data.job.id;
  const searchInput = { id: jobIdA, kind: 'history', query: 'orchid-bridge' };
  assert.equal((await device(tokenA, 'context', searchInput)).status, 404);
  assert.equal((await device('', 'context', searchInput)).status, 403);
  assert.equal((await device(tokenB, 'start', { id: jobIdA })).status, 404);
  assert.equal((await device(tokenA, 'result', { id: jobIdB, response: 'forged' })).status, 404);
  assert.equal((await device(tokenA, 'result', { id: jobIdA, response: 'not started' })).status, 400);
  const [startA, startB] = await Promise.all([device(tokenA, 'start', { id: jobIdA }), device(tokenB, 'start', { id: jobIdB })]);
  assert.equal(startA.status, 200);
  assert.equal(startB.status, 200);
  const contextA = startA.data.contextToken;
  const contextB = startB.data.contextToken;
  assert.match(contextA, /^[A-Za-z0-9_-]{32}$/);
  assert.notEqual(contextA, contextB);
  assert.equal((await device(tokenA, 'start', { id: jobIdA })).status, 404);
  assert.equal((await device(contextA, 'next')).status, 403);
  assert.equal((await device(contextB, 'context', searchInput)).status, 404);
  assert.equal((await device(contextA, 'context', { ...searchInput, kind: 'arbitrary' })).status, 400);

  const mcp = spawn(process.execPath, [fileURLToPath(new URL('../scripts/personal-antigravity-device.mjs', import.meta.url)),
    '--index-context-mcp'], {
    env: { ...process.env, INDEX_CONTEXT_URL: base + route + 'device/context',
      INDEX_CONTEXT_JOB: jobIdA, INDEX_CONTEXT_TOKEN: contextA },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exitMcp = once(mcp, 'exit');
  const replies = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
  let callId = 0;
  async function rpc(method, params) {
    const id = ++callId;
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const response = JSON.parse((await replies.next()).value);
    assert.equal(response.id, id);
    assert.equal(response.error, undefined);
    return response.result;
  }
  async function toolSearch(kind, query = searchInput.query) {
    const result = await rpc('tools/call', { name: 'search_index_context', arguments: { kind, query } });
    assert.notEqual(result.isError, true);
    return JSON.parse(result.content[0].text);
  }
  try {
    assert.deepEqual((await rpc('initialize', { protocolVersion: '2025-03-26' })).capabilities, { tools: {} });
    assert.deepEqual((await rpc('tools/list')).tools.map(item => item.name), ['search_index_context']);
    const history = JSON.stringify(await toolSearch('history'));
    assert.match(history, /orchid-bridge fix confirmed/);
    assert.match(history, /orchid-bridge from Gemini/);
    assert.match(history, new RegExp(oldA));
    assert.match(history, new RegExp(oldGemini));
    assert.ok(!history.includes(question), 'the current request is excluded from history');
    assert.doesNotMatch(history, /hidden-context|provisional content|hidden tool output|other-person/);
    assert.match(history, /周复盘与 \.bashrc/);
    assert.deepEqual((await toolSearch('project-memory')).references.map(item => item.excerpt), ['orchid-bridge approved decision']);
    const summary = JSON.stringify(await toolSearch('work-summary'));
    assert.match(summary, /orchid-bridge migration summary/);
    assert.doesNotMatch(summary, /other-person/);
    assert.deepEqual(await toolSearch('history', 'nonexistent-marker-0932345021'), { references: [], incomplete: false });
  } finally {
    mcp.stdin.end();
    assert.equal((await exitMcp)[0], 0);
  }
  const otherHistory = await device(contextB, 'context', { ...searchInput, id: jobIdB });
  assert.equal(otherHistory.status, 200);
  assert.match(JSON.stringify(otherHistory.data), /orchid-bridge other-person response/);
  assert.doesNotMatch(JSON.stringify(otherHistory.data), /fix confirmed|from Gemini/);
  for (const [kind, expected] of [['project-memory', 'orchid-bridge other-person project memory'],
    ['work-summary', 'orchid-bridge other-person summary']]) {
    const { status, data } = await device(contextB, 'context', { ...searchInput, id: jobIdB, kind });
    assert.equal(status, 200);
    assert.deepEqual(data.references.map(item => item.excerpt), [expected]);
  }
  for (const [token, id, answer] of [[tokenA, jobIdA, 'reply from A'], [tokenB, jobIdB, 'reply from B']]) {
    const activity = token === tokenA ? [{ index: 2, name: 'read_file', input: 'sample.txt', output: 'trace-example', done: true }] : undefined;
    assert.equal((await device(token, 'result', { id, response: answer, activity })).status, 200);
    assert.equal((await device(token, 'result', { id, response: answer })).status, 404);
  }
  assert.equal((await device(contextA, 'context', searchInput)).status, 404);
  const [runA, runB] = await Promise.all([completed('a', acceptA.data.runId || acceptA.data.run.id),
    completed('b', acceptB.data.runId || acceptB.data.run.id)]);
  assert.equal(runA.state, 'completed', JSON.stringify(runA));
  assert.equal(runB.state, 'completed', JSON.stringify(runB));
  const [eventsA, eventsB] = await Promise.all([call('a', '/api/sessions/' + a + '/events'), call('b', '/api/sessions/' + b + '/events')]);
  assert.match(JSON.stringify(eventsA.data), /reply from A/);
  assert.doesNotMatch(JSON.stringify(eventsA.data), /orchid-bridge migration summary/, 'tool results do not change the stored user message');
  assert.match(JSON.stringify(eventsB.data), /reply from B/);
  const detailsA = await call('a', '/api/sessions/' + a + '/events?filter=all');
  assert.ok(detailsA.data.events.some(event => event.type === 'tool_result' && event.output === 'trace-example'));
  assert.doesNotMatch(JSON.stringify(eventsB.data), /trace-example/);
  if (process.env.REMOTELAB_TEST_PLAYWRIGHT_MODULE) {
    const { chromium } = await import(process.env.REMOTELAB_TEST_PLAYWRIGHT_MODULE);
    const browser = await chromium.launch({ executablePath: process.env.REMOTELAB_TEST_CHROMIUM_PATH, args: ['--no-sandbox'] });
    try {
      const page = await browser.newPage();
      const [name, value] = cookies.get('a').split('=');
      await page.context().addCookies([{ name, value, url: base }]);
      await page.goto(base + '/?session=' + a + '&tab=sessions');
      const header = page.locator('.thinking-header').last();
      await header.waitFor({ timeout: 7000 });
      if (await header.getAttribute('aria-expanded') === 'false') await header.click();
      await page.waitForFunction(() => Array.from(document.querySelectorAll('.thinking-body')).some(node => node.textContent.includes('trace-example')), undefined, { timeout: 7000 });
    } finally { await browser.close(); }
  }
  assert.doesNotMatch(JSON.stringify(eventsA.data), /reply from B/);
  const failure = await submit('a', a, 'simulated local CLI rejection', 'personal-request-terminal-error', {
    model: 'gemini-neon',
    effort: 'high',
  });
  assert.equal(failure.status, 202);
  const failedJob = (await device(tokenA, 'next')).data.job;
  assert.equal(failedJob.model, 'gemini-neon-high');
  assert.equal((await device(tokenA, 'start', { id: failedJob.id })).status, 200);
  const localError = 'Fixture: the personal CLI returned a model or quota error';
  assert.equal((await device(tokenA, 'result', { id: failedJob.id, error: localError })).status, 200);
  const failedRun = await completed('a', failure.data.runId || failure.data.run.id, { finalized: true });
  assert.equal(failedRun.state, 'failed');
  const visibleFailure = await call('a', '/api/sessions/' + a + '/events?filter=visible');
  assert.ok(JSON.stringify(visibleFailure.data).includes(localError));
  const stopped = await submit('a', a, 'stop during local execution', 'personal-request-stop-01');
  assert.equal(stopped.status, 202, JSON.stringify(stopped));
  const stoppedJob = (await device(tokenA, 'next')).data.job;
  const stoppedStart = await device(tokenA, 'start', { id: stoppedJob.id });
  assert.equal(stoppedStart.status, 200);
  const interruption = device(tokenA, 'watch', { id: stoppedJob.id });
  assert.equal((await call('a', '/api/runs/' + stopped.data.run.id + '/cancel', 'POST', {})).status, 200);
  assert.deepEqual((await interruption).data, { active: false });
  assert.equal((await device(stoppedStart.data.contextToken, 'context', { ...searchInput, id: stoppedJob.id })).status, 404);
  assert.equal((await device(tokenA, 'result', { id: stoppedJob.id, response: 'late response' })).status, 404);
  assert.equal((await completed('a', stopped.data.run.id)).state, 'cancelled');
  assert.equal((await call('a', route + 'disconnect', 'POST', {})).status, 200);
  assert.deepEqual((await call('a', modelRoute)).data.models, []);
  assert.equal((await device(tokenA, 'next')).status, 403);
  assert.equal((await call('b', route + 'status')).data.connected, true);
  console.log('Personal Antigravity: on-demand MCP context, device routing, cancellation and account isolation passed.');
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(home, { recursive: true, force: true });
}
process.exit(0);
