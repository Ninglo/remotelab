import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

// Exercise the actual connector, HTTP admission and detached runner. Only the
// provider is synthetic. No Feishu consumer, external credential or send.
if (process.platform !== 'linux') {
  console.log('SKIP: SG host login is only available on Linux');
  process.exit(0);
}
const home = await mkdtemp(join(tmpdir(), 'feishu-agy-host-'));
setIsolatedTestHome(home);
const config = join(home, '.config/remotelab');
const bin = join(home, 'bin'), personal = join(config, 'server-antigravity/person_fixture');
const revision = randomUUID(), token = randomUUID();
const listener = createServer().listen(0, '127.0.0.1');
await once(listener, 'listening');
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
const base = 'http://127.0.0.1:' + port;
Object.assign(process.env, {
  CHAT_PORT: String(port), SECURE_COOKIES: '0', REMOTELAB_PROJECT_ROOT: process.cwd(),
  REMOTELAB_CHAT_BASE_URL: base, REMOTELAB_PUBLIC_BASE_URL: 'https://fixture.test',
  REMOTELAB_MEMORY_WRITEBACK: 'off', REMOTELAB_MEMORY_DIR: join(home, 'memory'), REMOTELAB_WORK_ROOT_DIR: home,
  REMOTELAB_PLANNED_CODEX_EXECUTION: '1', REMOTELAB_CLAUDE_CODEX_TASK_HANDOFF: '1',
  PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
  SSH_CONNECTION: 'inherited-fixture', XDG_CONFIG_HOME: join(home, 'inherited'),
  REMOTELAB_USER_SHELL_ENV_B64: Buffer.from(JSON.stringify({ shell: '/bin/sh', mode: 'test', env: {} })).toString('base64'),
});
const store = async (dir, data) => {
  const path = join(dir, '.gemini/antigravity-cli');
  await mkdir(path, { recursive: true });
  await writeFile(join(path, 'antigravity-oauth-token'), data);
};
await store(home, 'host-token');
await store(join(personal, 'profile-' + revision), 'personal-token');
await writeFile(join(personal, 'binding.json'), JSON.stringify({ revision }));
await writeFile(join(config, 'auth.json'), JSON.stringify({ version: 2, serviceToken: token, primaryPersonId: 'person_fixture',
  people: [{ id: 'person_fixture', name: 'Test', identities: [{ id: 'identity_fixture', kind: 'feishu',
    realm: 'bot', subjectId: 'human' }] }] }));
await mkdir(bin);
await writeFile(join(bin, 'agy'), `#!/usr/bin/env node
const send = data => console.log(JSON.stringify(data));
if (process.argv[2] === 'models') {
  console.log('gemini-4-carbon-high  Carbon (High)\\ngemini-4-carbon-low  Carbon (Low)');
  console.log('gemini-4-neon-xhigh  Neon (XHigh)\\ngemini-4-hydrogen-xhigh  Hydrogen (XHigh)');
} else {
  const host = process.env.HOME === ${JSON.stringify(home)};
  if (host && (process.env.SSH_CONNECTION || process.env.XDG_CONFIG_HOME !== process.env.HOME + '/.config')) throw Error('Wrong host store');
  if (!host && process.env.SSH_CONNECTION === 'inherited-fixture') throw Error('Wrong personal store');
  const conversation_id = host ? 'host-thread' : 'personal-thread';
  send({event:'init', conversation_id});
  require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    send({event:'step_update',step_update:{conversation_id, step_type:'user_input', step_index:0, state:'DONE'}});
    send({event:'result',result:{conversation_id,...(host ? {status:'SUCCESS', response:'host-ok'}
      : {status:'ERROR', error:'Individual quota reached. Resets in 1h.'})}});
  });
}
`, { mode: 0o700 });
const { handleMessage } = await import('../scripts/feishu-connector.mjs');
const { requests } = await import('../chat/requests.mjs');
const server = spawn(process.execPath, ['chat-server.mjs'], { stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
for (const stream of [server.stdout, server.stderr]) stream.on('data', data => { logs += data; });
async function until(check) {
  const deadline = Date.now() + 30000;
  for (let wait = 250; Date.now() < deadline && server.exitCode === null; wait = Math.min(2000, wait * 2)) {
    const value = await check();
    if (value) return value;
    await delay(wait);
  }
  throw Error('Fixture server failed or timed out. ' + logs.slice(-1600));
}
const runtime = {
  config: { chatBaseUrl: base, storageDir: home, sourceRouteId: 'bot', sessionFolder: home,
    runtimeSelectionMode: 'pinned', sessionTool: 'codex', responsePolicy: { group: 'all' }, accessPolicy: { mode: 'all' } },
  authToken: token, botIdentity: { openId: 'self' }, storagePaths: { messageIndexPath: join(home, 'index.json') },
};
let sessionId;
async function send(messageId, messageText) {
  const receipt = await handleMessage(runtime, { chatId: 'chat', chatType: 'group', chatMode: 'topic', threadId: 'thread',
    messageId, messageType: 'text', messageText, sender: { senderType: 'user', openId: 'human' }, tenantKey: 'tenant' },
  'test', { queueFeishuReply: async (_runtime, _summary, text) => ({ text }) });
  if (receipt.text) return receipt.text;
  assert.ok(receipt.runId, JSON.stringify(receipt));
  sessionId ||= receipt.sessionId;
  assert.equal(receipt.sessionId, sessionId);
  const record = await until(async () => {
    const row = await requests.byRunId(receipt.runId);
    return row?.result && row.releasedAt && row;
  });
  const manifest = JSON.parse(await readFile(join(config, 'chat-runs', receipt.runId, 'manifest.json')));
  assert.doesNotMatch(manifest.prompt, new RegExp(revision));
  const run = JSON.parse(await readFile(join(config, 'chat-runs', receipt.runId, 'status.json')));
  assert.equal(run.tool, 'antigravity');
  assert.equal(run.executionRole, undefined);
  assert.doesNotMatch(manifest.prompt, /Execution role for this request|Antigravity direct mode|Claude direct mode|internal Codex child|\/claude fast/);
  assert.equal(record.codexExecutions, undefined);
  return { record, manifest };
}
try {
  await until(() => fetch(base + '/api/build-info').then(r => r.ok, () => false));
  const first = await send('first', '/agy-c test');
  assert.equal(first.record.result.state, 'completed', JSON.stringify(first.record.result));
  assert.equal(first.record.options.sourceContext.feishuAntigravityHost, true);
  assert.match(first.manifest.prompt, /实际使用SG 主机账号/);
  assert.match(first.record.deliveries.find(d => d.kind === 'session_entry').text, /SG 主机账号/);
  assert.match(await send('status', '/status'), /飞书账号策略：SG 主机账号/);
  const second = await send('second', 'continue');
  assert.equal(second.manifest.options.antigravityConversationId, 'host-thread');
  assert.equal(second.manifest.antigravityBindingRevision, first.manifest.antigravityBindingRevision);
  const staleRunDir = join(config, 'chat-runs', 'run_stale_agy_planner');
  await mkdir(staleRunDir, { recursive: true });
  await writeFile(join(staleRunDir, 'status.json'), JSON.stringify({
    id: 'run_stale_agy_planner', storageVersion: 2, sessionId, state: 'accepted', tool: 'antigravity', executionRole: 'planner',
  }));
  const attempt = await fetch(base + '/api/sessions/' + sessionId + '/delegate', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ sourceRunId: 'run_stale_agy_planner', tool: 'codex', internal: true, task: 'stale handoff' }),
  });
  assert.equal(attempt.status, 400);
  assert.match((await attempt.json()).error, /不能派发子会话/);
  for (const shortcut of ['agy-n', 'agy-h']) {
    const next = await send(shortcut, '/' + shortcut + ' test');
    assert.equal(next.record.result.state, 'completed');
  }
  assert.match(await send('generic', '/harness antigravity'), /个人绑定优先/);
  const limited = await send('limited', 'test personal');
  assert.equal(limited.manifest.antigravityBindingRevision, revision);
  assert.ok(!limited.manifest.options.antigravityConversationId);
  assert.equal(limited.record.result.state, 'failed');
  assert.match(limited.record.deliveries.find(d => d.kind === 'content').text, /个人绑定账号.*Individual quota reached/);
  const restored = await send('restored', '/agy-c back to host');
  assert.equal(restored.record.result.state, 'completed');
  assert.equal(restored.manifest.antigravityBindingRevision, first.manifest.antigravityBindingRevision);
  assert.ok(!restored.manifest.options.antigravityConversationId);
  await rm(join(home, '.gemini/antigravity-cli/antigravity-oauth-token'));
  await assert.rejects(send('missing', 'continue'), { code: 'AGY_HOST_UNAVAILABLE', message: /SG 主机登录不可用/ });
  console.log('PASS: Feishu shortcut, host CLI, follow-up, explicit personal quota failure and return to a fresh host conversation');
} finally {
  if (server.exitCode === null) { const stopped = once(server, 'exit'); server.kill('SIGTERM'); await stopped; }
  await rm(home, { recursive: true, force: true, maxRetries: 4 });
}
