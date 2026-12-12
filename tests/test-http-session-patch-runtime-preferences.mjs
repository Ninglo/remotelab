#!/usr/bin/env node
import assert from 'assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import http from 'http';
import { spawn } from 'child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(__dirname);
const cookie = 'session_token=test-session';

function randomPort() {
  return 36000 + Math.floor(Math.random() * 4000);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, description, timeoutMs = 10000, intervalMs = 100) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out: ${description}`);
}

function request(port, method, path, body = null, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: {
        Cookie: cookie,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...extraHeaders,
      },
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = data ? JSON.parse(data) : null; } catch {}
        resolve({ status: res.statusCode, headers: res.headers, json, text: data });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function setupTempHome() {
  const home = mkdtempSync(join(tmpdir(), 'remotelab-http-session-patch-'));
  const configDir = join(home, '.config', 'remotelab');
  mkdirSync(configDir, { recursive: true });

  writeFileSync(
    join(configDir, 'auth.json'),
    JSON.stringify({ token: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' }, null, 2),
    'utf8',
  );
  writeFileSync(
    join(configDir, 'auth-sessions.json'),
    JSON.stringify({
      'test-session': { expiry: Date.now() + 60 * 60 * 1000, role: 'owner' },
      'test-service': { expiry: Date.now() + 60 * 60 * 1000, role: 'owner', authKind: 'service' },
    }, null, 2),
    'utf8',
  );
  return { home };
}

async function startServer({ home, port }) {
  const child = spawn(process.execPath, ['chat-server.mjs'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      HOME: home,
      CHAT_PORT: String(port),
      SECURE_COOKIES: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await waitFor(async () => {
    try {
      const res = await request(port, 'GET', '/api/auth/me');
      return res.status === 200;
    } catch {
      return false;
    }
  }, 'server startup');

  return child;
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await waitFor(() => child.exitCode !== null, 'server shutdown');
}

async function createSession(port, name) {
  const res = await request(port, 'POST', '/api/sessions', {
    folder: repoRoot,
    tool: 'codex',
    name,
    group: 'Runtime patch',
  });
  assert.equal(res.status, 201, 'session creation should succeed');
  return res.json.session;
}

try {
  const { home } = setupTempHome();
  const port = randomPort();
  let server = await startServer({ home, port });

  try {
    const quickCreate = await request(port, 'POST', '/api/sessions', {
      folder: repoRoot,
      tool: 'claude',
      name: 'Quick immutable session',
      executionProfile: 'quick',
      model: 'opus',
      effort: 'high',
      thinking: true,
      systemPrompt: 'ignored prompt',
    });
    assert.equal(quickCreate.status, 201, 'Quick Session creation should succeed for owners');
    assert.equal(quickCreate.json.session?.executionProfile, 'quick');
    assert.equal(quickCreate.json.session?.tool, 'codex', 'Quick Session should pin its single Harness');
    assert.equal(quickCreate.json.session?.model, 'gpt-6.3-astra', 'Quick Session should pin its single model');
    assert.equal(quickCreate.json.session?.effort, 'low', 'Quick Session should pin its single effort');
    assert.equal(quickCreate.json.session?.thinking, false, 'Quick Session should disable the legacy thinking flag');
    assert.equal(quickCreate.json.session?.systemPrompt, undefined, 'Quick Session should not apply a custom system prompt');

    const quickPatch = await request(port, 'PATCH', `/api/sessions/${quickCreate.json.session.id}`, {
      model: 'gpt-6-astra',
      effort: 'xhigh',
    });
    assert.equal(quickPatch.status, 409, 'Quick runtime settings must remain immutable');
    assert.equal(quickPatch.json?.code, 'QUICK_SESSION_RUNTIME_IMMUTABLE');

    const invalidProfile = await request(port, 'POST', '/api/sessions', {
      folder: repoRoot,
      tool: 'codex',
      name: 'Invalid profile',
      executionProfile: 'fast-ish',
    });
    assert.equal(invalidProfile.status, 400, 'unknown execution profiles should be rejected');

    const older = await createSession(port, 'Older session');
    await sleep(25);
    const newer = await createSession(port, 'Newer session');
    const reviewStamp = '2026-03-15T08:09:10.000Z';

    const patched = await request(port, 'PATCH', `/api/sessions/${older.id}`, {
      pinned: true,
      workflowState: 'waiting-user',
      workflowPriority: 'urgent',
      tool: 'codex',
      model: 'gpt-6-astra',
      effort: 'high',
      thinking: true,
      systemPrompt: 'Persist the meeting transcript for the daily review.',
      lastReviewedAt: reviewStamp,
    });
    assert.equal(patched.status, 200, 'PATCH should accept pinned and runtime preference fields together');
    assert.equal(patched.json.session?.id, older.id, 'PATCH should return the updated session');
    assert.equal(patched.json.session?.pinned, true, 'PATCH should persist the pinned flag');
    assert.equal(patched.json.session?.workflowState, 'waiting_user', 'PATCH should persist the normalized workflow state');
    assert.equal(patched.json.session?.workflowPriority, 'high', 'PATCH should persist the normalized workflow priority');
    assert.equal(patched.json.session?.tool, 'codex', 'PATCH should persist the tool');
    assert.equal(patched.json.session?.model, 'gpt-6-astra', 'PATCH should preserve the explicit Astra model');
    assert.equal(patched.json.session?.effort, 'high', 'PATCH should persist the effort');
    assert.equal(patched.json.session?.thinking, true, 'PATCH should persist the thinking flag');
    assert.equal(
      patched.json.session?.systemPrompt,
      'Persist the meeting transcript for the daily review.',
      'PATCH should persist Session instructions for connector and UI alignment',
    );
    assert.equal(patched.json.session?.lastReviewedAt, reviewStamp, 'PATCH should persist the session review timestamp');

    const newest = await createSession(port, 'Newest session');
    const listAfterPin = await request(port, 'GET', '/api/sessions');
    assert.equal(listAfterPin.status, 200, 'listing sessions should succeed after the combined patch');
    assert.deepEqual(
      listAfterPin.json.sessions.slice(0, 3).map((session) => session.id),
      [older.id, newest.id, newer.id],
      'pinned sessions should stay ahead of newer unpinned sessions after runtime preference updates',
    );
    const pinnedListEntry = listAfterPin.json.sessions.find((session) => session.id === older.id);
    assert.equal(pinnedListEntry?.workflowState, 'waiting_user', 'session list payload should keep workflow state for session attention logic');
    assert.equal(pinnedListEntry?.workflowPriority, 'high', 'session list payload should keep workflow priority for session attention logic');
    assert.equal(pinnedListEntry?.lastReviewedAt, reviewStamp, 'session list payload should expose the persisted review timestamp');

    const detail = await request(port, 'GET', `/api/sessions/${older.id}`);
    assert.equal(detail.status, 200, 'session detail should remain readable after the patch');
    assert.equal(detail.json.session?.thinking, true, 'detail should expose persisted thinking');
    assert.equal(detail.json.session?.model, 'gpt-6-astra', 'detail should expose the selected model');
    assert.equal(detail.json.session?.workflowState, 'waiting_user', 'detail should expose persisted workflow state');
    assert.equal(detail.json.session?.workflowPriority, 'high', 'detail should expose persisted workflow priority');
    assert.equal(detail.json.session?.lastReviewedAt, reviewStamp, 'detail should expose the persisted review timestamp');
    assert.equal(
      detail.json.session?.systemPrompt,
      'Persist the meeting transcript for the daily review.',
      'detail should expose the same Session instructions shown to the model',
    );

    const presetCatalog = await request(port, 'GET', '/api/runtime-presets');
    assert.equal(presetCatalog.status, 200);
    assert.deepEqual(
      presetCatalog.json.presets.map((preset) => preset.id),
      ['sota', 'quality', 'balanced', 'economy'],
    );
    const autoSettings = await request(port, 'GET', '/api/auto-routing');
    assert.equal(autoSettings.status, 200);
    assert.equal(autoSettings.json.settings?.tiers?.quick?.model, 'gpt-6.3-astra');
    const savedAutoSettings = await request(port, 'PATCH', '/api/auto-routing', {
      tiers: { quick: { model: 'gpt-6-sol', effort: 'low' } },
      quickPrompt: 'Answer briefly. Use tools when needed.',
    });
    assert.equal(savedAutoSettings.status, 200);
    assert.equal(savedAutoSettings.json.settings?.quickPrompt, 'Answer briefly. Use tools when needed.');
    const autoPreview = await request(port, 'POST', '/api/auto-routing/preview', {
      task: 'Say hello.',
      tiers: savedAutoSettings.json.settings.tiers,
    });
    assert.equal(autoPreview.status, 200);
    assert.equal(autoPreview.json.receipt?.status, 'fallback', 'missing test key should use a visible fallback');
    const sotaPreset = await request(port, 'PATCH', `/api/sessions/${older.id}`, { runtimeTier: 'sota' });
    assert.equal(sotaPreset.status, 200);
    assert.equal(sotaPreset.json.session?.runtimeTier, 'sota');
    assert.equal(sotaPreset.json.session?.model, 'gpt-6.3-astra');
    assert.equal(sotaPreset.json.session?.effort, 'xhigh');
    assert.equal(
      (await request(port, 'POST', '/api/runtime-selection', {
        selectedTool: 'codex', selectedModel: 'gpt-5.6-sol', selectedEffort: 'high', reasoningKind: 'enum',
      })).status,
      404,
      'the mutable shared Default endpoint should no longer exist',
    );
    assert.equal((await request(port, 'PATCH', `/api/sessions/${older.id}`, { runtimeTier: 'unknown' })).status, 400);
    assert.equal((await request(port, 'PATCH', `/api/sessions/${older.id}`, {
      runtimeTier: 'quality', model: 'gpt-5.6-sol',
    })).status, 400, 'tier presets must not be mixed with explicit runtime fields');

    const manualRuntime = await request(port, 'PATCH', `/api/sessions/${older.id}`, {
      tool: 'codex', model: 'gpt-5.6-sol', effort: 'high',
    });
    assert.equal(manualRuntime.status, 200);
    assert.equal(manualRuntime.json.session?.runtimeTier, undefined, 'manual runtime changes clear the preset label');

    const invalidPinned = await request(port, 'PATCH', `/api/sessions/${older.id}`, {
      pinned: 'yes',
    });
    assert.equal(invalidPinned.status, 400, 'invalid pinned values should be rejected');

    const invalidThinking = await request(port, 'PATCH', `/api/sessions/${older.id}`, {
      thinking: 'maybe',
    });
    assert.equal(invalidThinking.status, 400, 'invalid thinking values should be rejected');

    const invalidSystemPrompt = await request(port, 'PATCH', `/api/sessions/${older.id}`, {
      systemPrompt: { text: 'not a string' },
    });
    assert.equal(invalidSystemPrompt.status, 400, 'invalid Session instructions should be rejected');

    const invalidWorkboard = await request(port, 'PATCH', `/api/sessions/${older.id}`, {
      workboardPilot: 'yes',
    });
    assert.equal(invalidWorkboard.status, 400, 'the workboard pilot flag requires a boolean');
    const enabledWorkboard = await request(port, 'PATCH', `/api/sessions/${older.id}`, {
      workboardPilot: true,
    });
    assert.equal(enabledWorkboard.status, 200);
    assert.equal(enabledWorkboard.json.session?.workboardPilot, true);
    assert.equal((await request(port, 'GET', `/api/sessions/${newer.id}`)).json.session?.workboardPilot, undefined,
      'opting in one Session must not opt in another Session');
    const disabledWorkboard = await request(port, 'PATCH', `/api/sessions/${older.id}`, {
      workboardPilot: false,
    });
    assert.equal(disabledWorkboard.status, 200);
    assert.equal(disabledWorkboard.json.session?.workboardPilot, undefined);

    const invalidWorkflowState = await request(port, 'PATCH', `/api/sessions/${older.id}`, {
      workflowState: 'running',
    });
    assert.equal(invalidWorkflowState.status, 400, 'invalid workflow states should be rejected');

    const invalidWorkflowPriority = await request(port, 'PATCH', `/api/sessions/${older.id}`, {
      workflowPriority: 'rush',
    });
    assert.equal(invalidWorkflowPriority.status, 400, 'invalid workflow priorities should be rejected');

    const invalidReviewStamp = await request(port, 'PATCH', `/api/sessions/${older.id}`, {
      lastReviewedAt: 'not-a-date',
    });
    assert.equal(invalidReviewStamp.status, 400, 'invalid review timestamps should be rejected');

    const unpinned = await request(port, 'PATCH', `/api/sessions/${older.id}`, {
      pinned: false,
      workflowState: null,
      workflowPriority: null,
      lastReviewedAt: null,
    });
    assert.equal(unpinned.status, 200, 'unpinned PATCH should still succeed');
    assert.equal(unpinned.json.session?.pinned, undefined, 'unpinned PATCH should clear the pinned flag');
    assert.equal(unpinned.json.session?.workflowState, undefined, 'workflowState should clear when PATCH passes null');
    assert.equal(unpinned.json.session?.workflowPriority, undefined, 'workflowPriority should clear when PATCH passes null');
    assert.equal(unpinned.json.session?.lastReviewedAt, undefined, 'lastReviewedAt should clear when PATCH passes null');

    const listAfterUnpin = await request(port, 'GET', '/api/sessions');
    assert.equal(listAfterUnpin.status, 200, 'listing sessions should still work after unpinning');
    assert.deepEqual(
      listAfterUnpin.json.sessions.slice(0, 3).map((session) => session.id),
      [older.id, newest.id, newer.id],
      'after unpinning, normal recency ordering should reflect the latest preset update',
    );

    const staleModelPatch = await request(port, 'PATCH', `/api/sessions/${older.id}`, {
      tool: 'codex',
      model: 'gpt-5.4',
      effort: 'xhigh',
    });
    assert.equal(staleModelPatch.status, 200, 'PATCH should accept stale Codex models by upgrading them');
    assert.equal(
      staleModelPatch.json.session?.model,
      'gpt-6.3-astra',
      'stale Codex session preferences should upgrade to the product default model',
    );
    assert.equal(staleModelPatch.json.session?.effort, 'xhigh', 'model upgrade should preserve the requested effort');

    const createdWithRuntime = await request(port, 'POST', '/api/sessions', {
      folder: repoRoot,
      tool: 'codex',
      model: 'gpt-5.6-sol',
      effort: 'xhigh',
      name: 'Creation snapshot',
      externalTriggerId: 'runtime-snapshot-test',
    }, { Cookie: 'session_token=test-service' });
    assert.equal(createdWithRuntime.status, 201);
    assert.equal(createdWithRuntime.json.session?.model, 'gpt-5.6-sol', 'new Session creation should persist its runtime snapshot');
    assert.equal(createdWithRuntime.json.session?.effort, 'xhigh');
    const reusedWithDifferentRuntime = await request(port, 'POST', '/api/sessions', {
      folder: repoRoot,
      tool: 'codex',
      model: 'gpt-6-astra',
      effort: 'low',
      name: 'Creation snapshot retry',
      externalTriggerId: 'runtime-snapshot-test',
    }, { Cookie: 'session_token=test-service' });
    assert.equal(reusedWithDifferentRuntime.status, 201);
    assert.equal(reusedWithDifferentRuntime.json.session?.id, createdWithRuntime.json.session?.id);
    assert.equal(reusedWithDifferentRuntime.json.session?.model, 'gpt-5.6-sol', 'reusing a Session must not silently replace its runtime snapshot');
    assert.equal(reusedWithDifferentRuntime.json.session?.effort, 'xhigh');

    console.log('test-http-session-patch-runtime-preferences: ok');
    const selection = { tool: 'codex', model: 'gpt-5.6-sol', effort: 'high', thinking: false };
    const override = await request(port, 'PATCH', `/api/sessions/${older.id}`, { feishuRuntimeSelection: selection });
    assert.equal(override.status, 200);
    assert.deepEqual(override.json.session.feishuRuntimeSelection, selection, 'command preferences persist independently of an active run');
    assert.equal(override.json.session.model, 'gpt-5.6-sol', 'Session runtime changes apply to the generic Session snapshot');
    const reloaded = await request(port, 'GET', `/api/sessions/${older.id}`);
    assert.deepEqual(reloaded.json.session.feishuRuntimeSelection, selection);
    await stopServer(server);
    server = await startServer({ home, port });
    assert.deepEqual((await request(port, 'GET', `/api/sessions/${older.id}`)).json.session.feishuRuntimeSelection, selection,
      'command selection survives a controller restart');
    for (const invalid of ['ui', {}, { ...selection, tool: '' }, { ...selection, thinking: 'yes' }, { ...selection, effort: 4 }]) {
      assert.equal((await request(port, 'PATCH', `/api/sessions/${older.id}`, { feishuRuntimeSelection: invalid })).status, 400);
    }
    const following = await request(port, 'PATCH', `/api/sessions/${older.id}`, { feishuRuntimeSelection: null });
    assert.equal(following.status, 200);
    assert.equal(following.json.session.feishuRuntimeSelection, undefined);
    assert.equal((await request(port, 'PATCH', `/api/sessions/${older.id}`, { feishuRuntimeSelection: selection },
      { Cookie: 'session_token=not-authorized' })).status, 401, 'unauthenticated callers cannot set an override');
    const progressSession = (await request(port, 'POST', '/api/sessions', {
      folder: repoRoot, tool: 'codex', name: 'Feishu progress policy',
      conversation: { connector: 'feishu', sourceRouteId: 'policy-bot',
        target: { chatId: 'policy-chat', chatType: 'p2p', conversationKind: 'main' } },
    }, { Cookie: 'session_token=test-service' })).json.session;
    const policyPath = `/api/sessions/${progressSession.id}/progress-policy`;
    const setPolicy = (mode, expectedRevision, changeId) => request(port, 'POST', policyPath, { mode, expectedRevision, changeId });
    assert.equal((await setPolicy('card', 0, 'no-card')).status, 400, 'do not hide progress when no card is enabled');
    assert.equal((await request(port, 'PATCH', `/api/sessions/${progressSession.id}`, { workboardPilot: true })).status, 200);
    const quietPolicy = await setPolicy('card', 0, 'http-quiet');
    assert.equal(quietPolicy.status, 200);
    assert.equal(quietPolicy.json.session.feishuProgressMode, 'card');
    assert.equal(quietPolicy.json.session.feishuProgressRevision, 1);
    assert.equal(quietPolicy.json.session.feishuProgressChanges, undefined, 'internal retry identities are not user metadata');
    assert.equal((await setPolicy('messages', 0, 'http-stale')).status, 409, 'concurrent stale changes cannot overwrite newer choices');
    assert.equal((await request(port, 'POST', policyPath, { mode: 'messages', expectedRevision: 1, changeId: 'http-unauth' },
      { Cookie: 'session_token=not-authorized' })).status, 401);
    assert.equal((await request(port, 'POST', `/api/sessions/${older.id}/progress-policy`, {
      mode: 'card', expectedRevision: 0, changeId: 'web' })).status, 400, 'this policy cannot quietly change unrelated Web Sessions');
    await stopServer(server);
    server = await startServer({ home, port });
    assert.equal((await request(port, 'GET', `/api/sessions/${progressSession.id}?view=summary`)).json.session.feishuProgressMode, 'card');
    assert.equal((await request(port, 'GET', `/api/sessions/${newer.id}`)).json.session.feishuProgressMode, undefined);
    assert.equal((await setPolicy('card', 0, 'http-quiet')).status, 200, 'retry deduplication survives server restart');
    assert.equal((await setPolicy('default', 1, 'http-reset')).json.session.feishuProgressMode, undefined);
    await setPolicy('card', 2, 'quiet-before-disabling');
    const withoutCards = await request(port, 'PATCH', `/api/sessions/${progressSession.id}`, { workboardPilot: false });
    assert.equal(withoutCards.json.session.feishuProgressMode, undefined, 'disabling cards restores message delivery');
    const workboardConfig = join(home, '.config', 'remotelab', 'workboard-opt-ins.json');
    writeFileSync(workboardConfig, JSON.stringify({ people: [{
      personId: 'person_default', identityIds: ['identity_web_default'], feishuPrivateChats: [],
    }] }));
    const optedInSession = await createSession(port, 'Person workboard opt-in');
    assert.equal(optedInSession.workboardPilot, true,
      'new private conversations of an opted-in Person should have a workboard');
    rmSync(workboardConfig);
    console.log('test-http-session-feishu-runtime-override: ok');
  } finally {
    await stopServer(server);
    rmSync(home, { recursive: true, force: true });
  }
} catch (error) {
  console.error(error);
  process.exit(1);
}
