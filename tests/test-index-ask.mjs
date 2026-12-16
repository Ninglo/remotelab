import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { chmod, copyFile, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const root = await mkdtemp(join(tmpdir(), 'index-ask-'));
setIsolatedTestHome(root);
process.env.SECURE_COOKIES = '0';
const configDir = join(root, 'config');
process.env.REMOTELAB_CONFIG_DIR = configDir;
await mkdir(configDir);
const codexHome = join(root, '.codex');
const bin = join(root, 'bin');
await Promise.all([mkdir(codexHome), mkdir(bin), mkdir(join(configDir, 'codex-accounts'))]);
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.REMOTELAB_MACHINE_CODEX_HOME = codexHome;
process.env.REMOTELAB_MEMORY_WRITEBACK = 'off';
await copyFile(new URL('./fixtures/codex-account.cjs', import.meta.url), join(bin, 'codex'));
await chmod(join(bin, 'codex'), 0o700);
await writeFile(join(codexHome, 'auth.json'), '{"tokens":{}}');
await writeFile(join(configDir, 'codex-accounts', 'accounts.json'), JSON.stringify({
  version: 1, activeId: 'default', autoSwitch: false,
  accounts: [{ id: 'default', home: codexHome, account: { type: 'chatgpt', email: 'fixture@example.invalid' } }],
}));
const person = { id: 'person_index_ask_fixture', name: '测试员工', handle: 'index-ask-fixture', discovered: true,
  credentials: [], identities: [{ id: 'identity_index_ask_fixture', kind: 'feishu', realm: 'fixture', subjectId: 'fixture-open' }] };
const settings = { realm: 'fixture', tenantKey: 'fixture-company', workbenchRegistration: true,
  feishuConfigPath: join(configDir, 'app.json') };
await writeFile(join(configDir, 'site-login.json'), JSON.stringify(settings));
await writeFile(settings.feishuConfigPath, JSON.stringify({ appId: 'fixture-app', appSecret: 'fixture-secret' }));
const hold = join(root, 'hold');
const tool = join(root, 'fixture-codex');
await writeFile(tool, `#!/usr/bin/env node
const text = ${JSON.stringify('<private>hidden control metadata</private>已收到测试问题。')};
console.log(JSON.stringify({type:'thread.started',thread_id:'fixture-thread'}));
console.log(JSON.stringify({type:'turn.started'}));
if (require('node:fs').existsSync(${JSON.stringify(hold)}) && process.argv.includes('exec')) {
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'<progress>检查中</progress>',phase:'commentary'}}));
  // End any background status helper on fixture cleanup, even after an assertion failure.
  require('node:fs').watch(${JSON.stringify(hold)}, () => process.exit(0));
  setTimeout(() => process.exit(1), 30000);
} else {
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}));
console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}));
}
`, { mode: 0o700 });
await writeFile(join(configDir, 'tools.json'), JSON.stringify([{ id: 'fixture-codex', name: 'Fixture Codex', command: tool,
  runtimeFamily: 'codex-json' }]));
const auth = await import('../lib/auth-config.mjs');
await auth.updateAuthDocument(document => { document.people.push(person); });
const { createEmployeeSiteIdentity } = await import('../lib/employee-site-identity.mjs');
const { createEmployeeSiteAccess } = await import('../chat/employee-site-auth.mjs');
const { createSiteLoginHandler } = await import('../chat/router-site-login.mjs');
const { createWorkbenchSiteLogin } = await import('../chat/workbench-site-login.mjs');
const { getAuthSession } = await import('../lib/auth.mjs');
const { handleRequest } = await import('../chat/router.mjs');
let now = Date.now();
const identity = createEmployeeSiteIdentity({ configDir, authDocument: auth.loadAuthDocument,
  registerIdentity: async () => person, now: () => now, fetchImpl: async url => {
    const value = url.includes('device_authorization')
      ? { device_code: 'fixture-code', verification_uri_complete: 'https://accounts.feishu.cn/fixture', interval: 5, expires_in: 60 }
      : url.includes('/oauth/token') ? { access_token: 'fixture-token' }
        : { code: 0, data: { open_id: 'fixture-open', tenant_key: 'fixture-company', name: person.name } };
    return { ok: true, json: async () => value };
  } });
const personFor = createEmployeeSiteAccess(identity, async () => null);
const siteLogin = createSiteLoginHandler({ identity, personFor });
const workbench = createWorkbenchSiteLogin({ personFor });
let dropFirstReceipt = true;
const postedIds = [];
const calls = [];
const server = http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://localhost');
    calls.push([req.method, pathname]);
    if (pathname === '/api/site-login/poll') now += 5000;
    if (await siteLogin(req, res, pathname) || await workbench(req, res, pathname)) return;
    if (req.method === 'POST' && pathname.endsWith('/messages')) {
      assert.equal(getAuthSession(req).personId, person.id);
      const writeHead = res.writeHead.bind(res);
      res.writeHead = (status, ...args) => writeHead(dropFirstReceipt && status === 202 ? 503 : status, ...args);
      const end = res.end.bind(res);
      res.end = (body, ...args) => {
        postedIds.push(JSON.parse(body).requestId);
        if (!dropFirstReceipt) return end(body, ...args);
        dropFirstReceipt = false;
        return end(JSON.stringify({ error: 'fixture lost acceptance response' }));
      };
    }
    await handleRequest(req, res);
  } catch (error) {
    console.error(error);
    res.writeHead(500).end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const script = fileURLToPath(new URL('../scripts/index-ask.py', import.meta.url));
const execute = promisify(execFile);
const run = (...args) => execute('python3', ['-c', `import runpy, sys
m = runpy.run_path(sys.argv.pop(1))
m['main'].__globals__.update(ORIGIN=sys.argv.pop(1), TOOL='fixture-codex')
m['main']()`, script, base, ...args], { timeout: 30000 });
const stateFile = join(root, '.config', 'index-ask', 'state.json');
try {
  const login = await run('login');
  assert.match(login.stdout, /已登录 Index：测试员工/);
  assert.equal((await stat(stateFile)).mode & 0o777, 0o600);
  assert.match((await run('login')).stdout, /^已登录 Index：/);

  const first = await run('ask', '第一问');
  assert.match(first.stdout, /已收到测试问题。/);
  assert.doesNotMatch(first.stdout, /hidden control metadata/);
  const [sessionId, requestId] = first.stderr.trim().split(/\s+/).slice(-2);
  assert.deepEqual(postedIds, [requestId, requestId], 'retry reused the original request');
  assert.equal((await run('result', sessionId, requestId)).stdout, first.stdout);
  const followup = await run('ask', '第二问');
  assert.match(followup.stderr, new RegExp(sessionId));
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).session_id, sessionId);
  const next = await run('ask', '--new', '另一个问题');
  assert.doesNotMatch(next.stderr, new RegExp(sessionId));
  const { session_token: token } = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal((await fetch(`${base}/api/sessions/${sessionId}/responses/${requestId}`)).status, 401);
  const before = calls.length;
  const context = JSON.parse((await run('context', '测试问题')).stdout);
  assert.deepEqual(calls.slice(before), [['GET', '/api/sessions/search'], ['GET', '/api/sessions/search']]);
  assert.ok(context.hits.some(hit => hit.id === sessionId && hit.excerpt.includes('测试问题')), JSON.stringify(context));
  assert.equal(typeof context.incomplete, 'boolean');
  await execute('python3',['-c', `import runpy, sys
lookup=runpy.run_path(sys.argv[1])['search_context']
class Client:
    def request(self, path, timeout):
        if 'personal-context' in path:
            return {'sessions':[{'id':'own','matches':[{'excerpt':'personal'}]}],'incomplete':False}
        return {'sessions':[{'source':'sg-codex','id':'sg','matches':[{'excerpt':'sg'}]},
                            {'source':'sg-antigravity','id':'ag','sourceTruncated':True,'matches':[{'excerpt':'agy'}]}],
                'teamKnowledge':{'hits':[{'id':'knowledge-sample','source':'data-team','day':'2025-01-01','excerpt':'summary'}],
                                 'through':'2025-01-01','stale':True,'truncated':False}, 'incomplete':True}
output=lookup(Client(),'topic',3)
assert [h['source'] for h in output['hits']]==['data-team','sg-codex','index']
assert output['hits'][0]['excerpt']=='summary' and output['teamKnowledge']['stale'] and output['incomplete']
assert lookup(Client(),'topic',1)['truncated']
agy=lookup(Client(),'topic',4)['hits'][-1]
assert agy['source']=='sg-antigravity' and agy['sourceTruncated'] and agy['excerpt']=='agy'
`,script]);
  await assert.rejects(run('context', '--limit', '21', '无效'));
  await assert.rejects(run('delegate', '--target', ' ', '无效'));
  await assert.rejects(run('cancel', sessionId, requestId));
  const askSession = JSON.parse(await readFile(stateFile, 'utf8')).session_id;
  dropFirstReceipt = true;
  const job = JSON.parse((await run('delegate', '--target', '测试工位', '仅查询状态，不启动设备')).stdout);
  assert.notEqual(job.session_id, askSession);
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).session_id, askSession);
  const ids = [job.session_id, job.request_id];
  assert.deepEqual(postedIds.slice(-2), [job.request_id, job.request_id]);
  assert.equal((await run('result', ...ids)).stdout, first.stdout);
  assert.equal(JSON.parse((await run('status', ...ids)).stdout).state, 'ready');
  const initialPosts = calls.filter(([method]) => method === 'POST').length;
  assert.equal(JSON.parse((await run('cancel', ...ids)).stdout).state, 'ready');
  await assert.rejects(run('cancel', sessionId, job.request_id));
  assert.equal(calls.filter(([method]) => method === 'POST').length, initialPosts);
  await writeFile(hold, '');
  const task = JSON.parse((await run('delegate', '--target', '测试工位', '只查进度')).stdout);
  assert.notEqual(task.session_id, job.session_id);
  const active = [task.session_id, task.request_id];
  await assert.rejects(run('result', ...active, '--timeout', '1'), /本地等待已到时/);
  const current = JSON.parse((await run('status', ...active)).stdout);
  assert.equal(current.state, 'running');
  assert.equal(current.progress, '检查中');
  const events = await (await fetch(`${base}/api/sessions/${task.session_id}/events`, {
    headers: { Cookie: `session_token=${token}` },
  })).json();
  const input = events.events.find(event => event.role === 'user');
  assert.match(input.content, /测试工位/);
  assert.match(input.content, /只查进度/);
  const queuedId = 'index-delegate-' + '7'.repeat(32);
  const queued = await fetch(`${base}/api/sessions/${task.session_id}/messages`, {
    method: 'POST', headers: { Cookie: `session_token=${token}`, Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: queuedId, text: 'queued fixture' }),
  });
  assert.equal((await queued.json()).queued, true);
  assert.equal(JSON.parse((await run('cancel', task.session_id, queuedId)).stdout).state, 'cancelled');
  assert.equal(JSON.parse((await run('status', ...active)).stdout).state, 'running');
  const stopping = JSON.parse((await run('cancel', ...active)).stdout);
  assert.ok(stopping.cancelRequested, JSON.stringify(stopping));
  await assert.rejects(run('result', ...active, '--timeout', '10'), /已取消/);
  assert.equal(JSON.parse((await run('cancel', ...active)).stdout).state, 'cancelled');
  assert.equal(calls.filter(([method, path]) => method === 'POST' && /^\/api\/runs\/run_[a-f0-9]+\/cancel$/.test(path)).length, 1);
  assert.ok(!calls.some(([, path]) => /^\/api\/sessions\/.+\/cancel$/.test(path)));
  await run('logout');
  assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: `session_token=${token}` } })).status, 401);
  console.log('Index CLI PASS: real login and Session APIs, request replay, GET search, separate delegation, visible progress, exact cancellation, result, logout');
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
process.exit(0);
