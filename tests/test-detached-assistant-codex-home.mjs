#!/usr/bin/env node
import assert from 'assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { setTimeout as delay } from 'node:timers/promises';

const repoRoot = dirname(fileURLToPath(import.meta.url));
const tempHome = mkdtempSync(join(tmpdir(), 'remotelab-detached-codex-home-'));
const tempBin = join(tempHome, 'bin');
const tempConfig = join(tempHome, 'config');
const tempMemory = join(tempHome, 'memory');
const envCapturePath = join(tempHome, 'captured-codex-home.txt');
const fakeToolId = 'fake-detached-codex-home';
const machineCodexHome = join(tempHome, '.codex');

mkdirSync(tempBin, { recursive: true });
mkdirSync(tempConfig, { recursive: true });
mkdirSync(tempMemory, { recursive: true });
mkdirSync(machineCodexHome, { recursive: true });
writeFileSync(join(machineCodexHome, 'auth.json'), '{"tokens":{}}', { mode: 0o600 });

const fakeCodexPath = join(tempBin, 'fake-detached-codex');
writeFileSync(
  fakeCodexPath,
  `#!/usr/bin/env node
const fs = require('fs');
const outputPath = process.env.REMOTELAB_TEST_CODEX_HOME_CAPTURE;
const codexHome = process.env.CODEX_HOME || '';
if (outputPath) {
  fs.writeFileSync(outputPath, codexHome, 'utf8');
}
if (!codexHome) {
  console.error('CODEX_HOME missing');
  process.exit(1);
}
if (process.env.REMOTELAB_TEST_BLOCKED_PROMPT) {
  fs.writeFileSync(process.env.REMOTELAB_TEST_BLOCKED_PROMPT, String(process.pid));
  setInterval(() => {}, 60000);
  return;
}
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'fake-thread' }));
console.log(JSON.stringify({ type: 'turn.started' }));
console.log(JSON.stringify({
  type: 'item.completed',
  item: {
    type: 'agent_message',
    text: 'Detached helper ok',
  },
}));
console.log(JSON.stringify({
  type: 'turn.completed',
  usage: { input_tokens: 1, output_tokens: 1 },
}));
`,
  'utf8',
);
chmodSync(fakeCodexPath, 0o755);

writeFileSync(
  join(tempConfig, 'tools.json'),
  JSON.stringify(
    [
      {
        id: fakeToolId,
        name: 'Fake Detached Codex Home',
        command: fakeCodexPath,
        runtimeFamily: 'codex-json',
        models: [{ id: 'fake-model', label: 'Fake model' }],
        reasoning: {
          kind: 'enum',
          label: 'Reasoning',
          levels: ['low'],
          default: 'low',
        },
      },
    ],
    null,
    2,
  ),
  'utf8',
);

process.env.HOME = tempHome;
process.env.PATH = `${tempBin}:${process.env.PATH}`;
process.env.REMOTELAB_CONFIG_DIR = tempConfig;
process.env.REMOTELAB_MEMORY_DIR = tempMemory;
process.env.REMOTELAB_TEST_CODEX_HOME_CAPTURE = envCapturePath;
delete process.env.REMOTELAB_INSTANCE_ROOT;
process.env.REMOTELAB_MACHINE_CODEX_HOME = machineCodexHome;
delete process.env.CODEX_HOME;

const detached = await import(pathToFileURL(join(repoRoot, 'chat', 'session-detached-assistant.mjs')).href);

const { runDetachedAssistantPrompt } = detached;
const { codexAccounts } = await import('../lib/codex-accounts.mjs');
await codexAccounts.mutate(data => { data.accounts[0].account = { type: 'chatgpt', email: 'fixture@example.invalid' }; });
const response = await runDetachedAssistantPrompt(
  {
    id: 'session_detached',
    folder: tempHome,
    tool: fakeToolId,
  },
  'Verify the detached helper environment.',
);

const capturedCodexHome = readFileSync(envCapturePath, 'utf8').trim();
assert.equal(response, 'Detached helper ok');
assert.equal(capturedCodexHome, machineCodexHome, 'detached assistant Codex runs should use the machine Codex home');

process.env.REMOTELAB_TEST_OVERSIZED_SPAWN_ENV = 'x'.repeat(150000);
try {
  await assert.rejects(runDetachedAssistantPrompt({ id: 'session_detached', folder: tempHome, tool: fakeToolId }, 'Launch failure'), /E2BIG/);
} finally { delete process.env.REMOTELAB_TEST_OVERSIZED_SPAWN_ENV; }
assert.equal(await codexAccounts.inUse(await codexAccounts.account()), false, 'failed helper launches release liveness');

const marker = join(tempHome, 'blocked-child');
process.env.REMOTELAB_TEST_BLOCKED_PROMPT = marker;
const { createRequestCompletion } = await import('../chat/request-completion.mjs');
let clock = 0;
let record = { key: 'fixture', postCompletionPending: true };
const store = { get: async () => record, mutate: async (_, fn) => { record = fn(record); }, archiveFinished: async () => {} };
const complete = createRequestCompletion({ store, now: () => clock });
const session = { id: 'session_detached', folder: tempHome, tool: fakeToolId };
await complete(record, { memoryWriteback: () => runDetachedAssistantPrompt(session, 'blocked') }, { wait: false });
let pid;
const deadline = Date.now() + 5000;
while (Date.now() < deadline && !pid) {
  try { pid = Number(readFileSync(marker, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!pid) await delay(20);
}
assert.ok(pid, 'prompt process must be running before shutdown');
assert.equal(record.completionEffects.memoryWriteback.state, 'running');
detached.stopDetachedAssistantPrompts();
await complete.idle();
assert.equal(record.completionEffects.memoryWriteback.state, 'failed', 'shutdown drains the interrupted attempt receipt');
assert.equal(record.postCompletionPending, true, 'interrupted review stays pending for ordinary recovery');
await assert.rejects(runDetachedAssistantPrompt(session, 'late work'), { name: 'AbortError' });
clock = record.completionEffects.memoryWriteback.retryAt;
await createRequestCompletion({ store, now: () => clock })(record, { memoryWriteback: async () => {} });
assert.equal(record.completionEffects.memoryWriteback.state, 'done', 'a new controller can finish the pending review');
assert.equal(record.completionEffects.memoryWriteback.attempts, 2);
const leaseDeadline = Date.now() + 2000;
while (Date.now() < leaseDeadline && await codexAccounts.inUse(await codexAccounts.account())) await delay(20);
assert.equal(await codexAccounts.inUse(await codexAccounts.account()), false, 'shutdown cancels the prompt and releases liveness');
assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });

rmSync(tempHome, { recursive: true, force: true });

console.log('test-detached-assistant-codex-home: ok');
