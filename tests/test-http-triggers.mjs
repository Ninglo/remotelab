#!/usr/bin/env node
import { setupHttpCodexAccount } from './fixtures/http-codex-account.mjs';
import assert from 'assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import http from 'http';
import { spawn } from 'child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(__dirname);
const cookie = 'session_token=test-session';

async function availablePort() {
  const reservation = http.createServer();
  await new Promise((resolve, reject) => { reservation.once('error', reject); reservation.listen(0, '127.0.0.1', resolve); });
  const port = reservation.address().port;
  await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  return port;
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

function request(port, method, path, body = null, asConnector = false) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          Cookie: asConnector ? 'session_token=connector' : cookie,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          let json = null;
          try { json = data ? JSON.parse(data) : null; } catch {}
          resolve({ status: res.statusCode, headers: res.headers, json, text: data });
        });
      },
    );
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function setupTempHome() {
  const home = mkdtempSync(join(tmpdir(), 'remotelab-http-triggers-'));
  const configDir = join(home, '.config', 'remotelab');
  const localBin = join(home, '.local', 'bin');
  mkdirSync(configDir, { recursive: true });
  mkdirSync(localBin, { recursive: true });

  writeFileSync(
    join(configDir, 'auth.json'),
    JSON.stringify({ token: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' }, null, 2),
    'utf8',
  );
  writeFileSync(
    join(configDir, 'auth-sessions.json'),
    JSON.stringify({
      connector: { expiry: Date.now() + 3600000, role: 'owner', authKind: 'service' },
      'test-session': { expiry: Date.now() + 60 * 60 * 1000, role: 'owner' },
    }, null, 2),
    'utf8',
  );
  writeFileSync(
    join(configDir, 'tools.json'),
    JSON.stringify([
      {
        id: 'fake-codex',
        name: 'Fake Codex',
        command: 'fake-codex',
        runtimeFamily: 'codex-json',
        models: [{ id: 'fake-model', label: 'Fake model', defaultEffort: 'low' }],
        reasoning: { kind: 'enum', label: 'Reasoning', levels: ['low'], default: 'low' },
      },
      {
        id: 'source-harness',
        name: 'Source Harness',
        command: 'fake-codex',
        runtimeFamily: 'codex-json',
        models: [{ id: 'source-model', label: 'Source model', defaultEffort: 'high' }],
        reasoning: { kind: 'enum', label: 'Reasoning', levels: ['high'], default: 'high' },
      },
    ], null, 2),
    'utf8',
  );
  writeFileSync(
    join(localBin, 'fake-codex'),
    `#!/usr/bin/env node
const delay = Number(process.env.FAKE_CODEX_DELAY_MS || '300');
const prompt = process.argv.join(' ');
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thread-trigger-test' }));
console.log(JSON.stringify({ type: 'turn.started' }));
setTimeout(() => {
  if (prompt.includes('FAIL_TRIGGER')) {
    console.error('synthetic trigger failure');
    process.exit(2);
  }
  if (!prompt.includes('EMPTY_TRIGGER')) {
  console.log(JSON.stringify({
    type: 'item.completed',
    item: { type: 'agent_message', text: 'trigger run finished' }
  }));
  }
  console.log(JSON.stringify({
    type: 'turn.completed',
    usage: { input_tokens: 1, output_tokens: 1 }
  }));
}, delay);
`,
    'utf8',
  );
  chmodSync(join(localBin, 'fake-codex'), 0o755);
  // A stale deployment setting must not intercept scheduled or interactive text.
  writeFileSync(join(home, 'obsolete.json'), JSON.stringify({ version: 1, policyId: 'obsolete', allowPairs: [],
    rules: [{ category: 'protected', all: ['复盘'] }] }));
  return { home };
}

async function startServer({ home, port }) {
  const child = spawn(process.execPath, ['chat-server.mjs'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      HOME: home,
      CHAT_PORT: String(port),
      CHAT_BIND_HOST: '127.0.0.1',
      SECURE_COOKIES: '0',
      REMOTELAB_PUBLIC_BASE_URL: 'https://fixture.example.test',
      FAKE_CODEX_DELAY_MS: '300',
      PATH: [join(home, '.local/bin'), dirname(process.execPath), process.env.PATH].join(':'),
      REMOTELAB_REQUEST_ACCESS_GUARD: join(home, 'obsolete.json'),
      REMOTELAB_TRIGGER_POLL_MS: '50',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

  try {
    await new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(deadline);
        child.stdout.off('data', onOutput); child.off('exit', onExit); child.off('error', onError);
        if (error) reject(new Error(`${error}\nstdout:\n${stdout.slice(-4000)}\nstderr:\n${stderr.slice(-4000)}`));
        else resolve();
      };
      const onOutput = () => { if (stdout.includes('Chat server listening')) finish(); };
      const onExit = (code, signal) => finish(`Server exited before readiness: ${code ?? signal}`);
      const onError = error => finish(`Server spawn failed: ${error.message}`);
      const deadline = setTimeout(() => finish('Server readiness deadline exceeded'), 10000);
      child.stdout.on('data', onOutput); child.once('exit', onExit); child.once('error', onError);
    });
    const res = await request(port, 'GET', '/api/auth/me');
    assert.equal(res.status, 200, `Ready fixture server must accept its own cookie\n${stdout}\n${stderr}`);
  } catch (error) { await stopServer({ child }); throw error; }

  return {
    child,
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

async function stopServer(server) {
  if (!server?.child || server.child.exitCode !== null) return;
  server.child.kill('SIGTERM');
  await waitFor(() => server.child.exitCode !== null, 'server shutdown');
}

async function createSession(port, {
  name = 'Trigger Test',
  group = 'Tests',
  description = 'Trigger delivery session',
  sourceContext = null,
  tool = 'fake-codex',
  model = '',
  effort = '',
} = {}) {
  const res = await request(port, 'POST', '/api/sessions', {
    folder: repoRoot,
    tool,
    name,
    group,
    description,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(sourceContext ? { sourceContext } : {}),
  }, Boolean(sourceContext));
  assert.equal(res.status, 201, 'create session should succeed');
  return res.json.session;
}

async function waitForRunTerminal(port, runId) {
  return waitFor(async () => {
    const res = await request(port, 'GET', `/api/runs/${runId}`);
    if (res.status !== 200) return false;
    if (!['completed', 'failed', 'cancelled'].includes(res.json.run.state)) return false;
    return res.json.run;
  }, `run ${runId} terminal`);
}

async function getEvents(port, sessionId) {
  const res = await request(port, 'GET', `/api/sessions/${sessionId}/events`);
  assert.equal(res.status, 200, 'events request should succeed');
  return res.json.events || [];
}

async function main() {
  const { home } = setupTempHome();
  await setupHttpCodexAccount(home);
  const port = await availablePort();
  let server = await startServer({ home, port });

  try {
    const session = await createSession(port);

    const createTriggerRes = await request(port, 'POST', '/api/triggers', {
      sessionId: session.id,
      title: 'Morning check-in',
      scheduledAt: new Date(Date.now() + 200).toISOString(),
      text: '每天 9 点做主线 O 复盘，盘点工作和 .bashrc。',
      tool: 'fake-codex',
      model: 'fake-model',
      effort: 'low',
    });
    assert.equal(createTriggerRes.status, 201, 'create trigger should succeed');
    const trigger = createTriggerRes.json.trigger;
    assert.equal(trigger.status, 'pending');
    assert.equal(trigger.triggerType, 'at_time');
    assert.equal(trigger.actionType, 'session_message');
    assert.equal(trigger.sourceSessionId, session.id);
    assert.equal(trigger.executionSessionId, '');
    assert.equal(trigger.sessionTemplate.folder, session.folder);
    assert.equal(trigger.sessionTemplate.tool, 'fake-codex');
    assert.equal(trigger.sessionTemplate.internalRole, 'scheduled_execution');

    const listRes = await request(port, 'GET', `/api/triggers?sessionId=${encodeURIComponent(session.id)}`);
    assert.equal(listRes.status, 200, 'list triggers should succeed');
    assert.equal(listRes.json.triggers.length, 1, 'source-session filter should find the trigger');

    const deliveredTrigger = await waitFor(async () => {
      const res = await request(port, 'GET', `/api/triggers/${trigger.id}`);
      if (res.status !== 200) return false;
      if (res.json.trigger.status !== 'delivered') return false;
      return res.json.trigger;
    }, 'trigger delivery');

    assert.equal(deliveredTrigger.enabled, false, 'delivered trigger should disable itself');
    assert.equal(deliveredTrigger.deliveryMode, 'run', 'trigger should produce a real run');
    assert.ok(deliveredTrigger.runId, 'delivered trigger should keep the created run id');
    assert.ok(deliveredTrigger.executionSessionId, 'trigger should retain its execution session');
    assert.notEqual(
      deliveredTrigger.executionSessionId,
      session.id,
      'trigger execution must never reuse the source conversation',
    );

    const run = await waitForRunTerminal(port, deliveredTrigger.runId);
    assert.equal(run.state, 'completed', 'triggered run should complete: ' + run.failureReason);

    await sleep(300);
    const sourceEvents = await getEvents(port, session.id);
    assert.equal(
      sourceEvents.filter((event) => event.requestId === trigger.requestId).length,
      0,
      'a trigger must not append any event to its source conversation',
    );
    const executionEvents = await getEvents(port, deliveredTrigger.executionSessionId);
    assert.ok(
      executionEvents.some((event) => event.type === 'status' && event.content === 'scheduled trigger fired: Morning check-in'),
      'the new execution session should record the trigger fire event',
    );
    assert.equal(
      executionEvents.filter((event) => event.type === 'message' && event.role === 'user' && event.requestId === trigger.requestId).length,
      1,
      'the trigger request should enter only its new execution session',
    );
    const executionSessionRes = await request(port, 'GET', `/api/sessions/${deliveredTrigger.executionSessionId}`);
    assert.equal(executionSessionRes.status, 200);
    assert.equal(executionSessionRes.json.session.internalRole, 'scheduled_execution');

    const conversation = { connector: 'feishu', sourceRouteId: 'scheduled-bot', target: { chatId: 'scheduled-chat' } };
    const scheduleInto = async binding => {
      const response = await request(port, 'POST', '/api/triggers', {
        sessionId: session.id, title: 'Conversation execution', conversation: binding,
        scheduledAt: new Date(Date.now() + 200).toISOString(), text: 'Publish the scheduled reply.', tool: 'fake-codex',
      }, true);
      assert.equal(response.status, 201);
      assert.equal(response.json.trigger.model, 'fake-model', 'an explicit Harness should resolve its matching model');
      assert.equal(response.json.trigger.effort, 'low', 'an explicit Harness should resolve its matching effort');
      assert.deepEqual(response.json.trigger.sessionTemplate.conversation, binding, 'scheduled conversation belongs to the creation template');
      const executed = await waitFor(async () => {
        const value = await request(port, 'GET', `/api/triggers/${response.json.trigger.id}`);
        return value.json.trigger.status === 'delivered' ? value.json.trigger : null;
      }, 'conversation trigger admission');
      await waitForRunTerminal(port, executed.runId);
      return executed;
    };
    const firstOccurrence = await scheduleInto(conversation);
    const firstDelivery = await waitFor(async () => {
      const value = await request(port, 'POST', '/api/source-deliveries/claim', { connector: 'feishu', sourceRouteId: 'scheduled-bot' });
      return value.json.claim;
    }, 'scheduled first reply');
    assert.equal(firstDelivery.delivery.kind, 'content', 'scheduled execution publishes one result without an extra opening notice');
    assert(firstDelivery.delivery.text.startsWith('【Conversation execution】\n\n'), 'automation results use the task title');
    assert(firstDelivery.delivery.text.includes(firstOccurrence.executionSessionId), 'scheduled report includes its execution Session link');
    const published = await request(port, 'POST', `/api/source-deliveries/${firstDelivery.delivery.id}/complete`, {
      leaseId: firstDelivery.leaseId, externalId: 'scheduled-root', messageId: 'scheduled-root', threadId: 'scheduled-thread',
    });
    assert.equal(published.status, 200);
    const boundSession = (await request(port, 'GET', `/api/sessions/${firstOccurrence.executionSessionId}`)).json.session;
    assert.equal(boundSession.conversation.target.rootId, 'scheduled-root');
    const archived = await request(port, 'PATCH', `/api/sessions/${boundSession.id}`, { archived: true });
    assert.equal(archived.json.session.archived, true);
    const humanFollowUp = await request(port, 'POST', `/api/sessions/${boundSession.id}/messages`, {
      text: '请做周复盘，说明 .bashrc 的变更。', requestId: 'human-report-follow-up', tool: 'fake-codex', model: 'fake-model', effort: 'low',
      sourceDelivery: boundSession.conversation,
    }, true);
    assert.equal(humanFollowUp.status, 202);
    const resumed = (await request(port, 'GET', `/api/sessions/${boundSession.id}`)).json.session;
    assert.equal(resumed.archived, undefined);
    assert.equal(resumed.archivedAt, undefined);
    assert.deepEqual(resumed.conversation, boundSession.conversation);
    await waitForRunTerminal(port, humanFollowUp.json.run.id);
    const humanReply = await waitFor(async () => {
      const value = await request(port, 'POST', '/api/source-deliveries/claim', { connector: 'feishu', sourceRouteId: 'scheduled-bot' });
      return value.json.claim;
    }, 'human follow-up in automation topic');
    assert(humanReply.delivery.text.startsWith('【最终答复】\n\n'), 'human follow-ups do not inherit the automation heading');
    await request(port, 'POST', `/api/source-deliveries/${humanReply.delivery.id}/complete`, {
      leaseId: humanReply.leaseId, externalId: 'human-report-reply',
    });
    const visible = (await request(port, 'GET', '/api/sessions')).json.sessions;
    assert(visible.some(item => item.id === firstOccurrence.executionSessionId), 'scheduled work is manageable in the ordinary Session list');
    const continued = await scheduleInto(boundSession.conversation);
    assert.equal(continued.executionSessionId, firstOccurrence.executionSessionId, 'targeting a bound topic continues its one Session');
    const secondOccurrence = await scheduleInto(conversation);
    assert.notEqual(secondOccurrence.executionSessionId, firstOccurrence.executionSessionId, 'next group occurrence starts an independent Session/topic');
    console.log('PASS: optional scheduled conversation, new topic, exact continuation, Session link and visibility');

    const futureTriggerRes = await request(port, 'POST', '/api/triggers', {
      sessionId: session.id,
      title: 'Later follow-up',
      scheduledAt: new Date(Date.now() + 60_000).toISOString(),
      text: 'Do a later follow-up.',
      tool: 'fake-codex',
    });
    assert.equal(futureTriggerRes.status, 201, 'second trigger should be created');
    const futureTrigger = futureTriggerRes.json.trigger;

    const cancelRes = await request(port, 'PATCH', `/api/triggers/${futureTrigger.id}`, {
      enabled: false,
      title: 'Later follow-up paused',
    });
    assert.equal(cancelRes.status, 200, 'patch trigger should succeed');
    assert.equal(cancelRes.json.trigger.status, 'cancelled', 'disabled pending trigger should become cancelled');
    assert.equal(cancelRes.json.trigger.title, 'Later follow-up paused');

    const deleteRes = await request(port, 'DELETE', `/api/triggers/${futureTrigger.id}`);
    assert.equal(deleteRes.status, 200, 'delete trigger should succeed');

    const afterDeleteRes = await request(port, 'GET', `/api/triggers/${futureTrigger.id}`);
    assert.equal(afterDeleteRes.status, 404, 'deleted trigger should not be found');

    const sourceSession = await createSession(port, {
      name: 'Feishu Source Delivery',
      sourceContext: {
        connector: 'feishu',
        sourceRouteId: 'default',
        conversationKind: 'group',
        chatType: 'group',
        chatId: 'oc_source_test',
      },
    });
    const isolatedTriggers = [];
    for (const title of ['Isolated A', 'Isolated B']) {
      const res = await request(port, 'POST', '/api/triggers', {
        sessionId: sourceSession.id,
        title,
        scheduledAt: new Date(Date.now() + 100).toISOString(),
        text: `Run ${title}`,
        tool: 'fake-codex',
        deliverTo: 'session_source',
      });
      assert.equal(res.status, 201);
      assert.equal(res.json.trigger.sessionTemplate.conversation.target.chatId, 'oc_source_test');
      isolatedTriggers.push(res.json.trigger);
    }

    const deliveredIsolated = [];
    for (const isolated of isolatedTriggers) {
      deliveredIsolated.push(await waitFor(async () => {
        const res = await request(port, 'GET', `/api/triggers/${isolated.id}`);
        return res.status === 200 && res.json.trigger.status === 'delivered'
          ? res.json.trigger
          : false;
      }, `${isolated.title} delivery`));
    }
    assert.notEqual(deliveredIsolated[0].runId, deliveredIsolated[1].runId, 'each trigger must get its own model run');
    assert.notEqual(
      deliveredIsolated[0].executionSessionId,
      deliveredIsolated[1].executionSessionId,
      'each one-time trigger must get its own execution session',
    );
    assert.ok(
      deliveredIsolated.every((entry) => entry.executionSessionId !== sourceSession.id),
      'one-time triggers must not append to the source conversation',
    );
    assert.deepEqual(deliveredIsolated.map((entry) => entry.deliveryMode), ['run', 'run']);
    await Promise.all(deliveredIsolated.map((entry) => waitForRunTerminal(port, entry.runId)));

    const deliveryClaim = await waitFor(async () => {
      const res = await request(port, 'POST', '/api/source-deliveries/claim', {
        connector: 'feishu',
        sourceRouteId: 'default',
      });
      return res.status === 200 && res.json.claim?.delivery ? res.json.claim : false;
    }, 'source delivery outbox job');
    assert.equal(deliveryClaim.delivery.target.chatId, 'oc_source_test');
    const deliveryTrigger = isolatedTriggers.find(entry => entry.id === deliveryClaim.delivery.triggerId);
    assert.ok(deliveryClaim.delivery.text.startsWith(`【${deliveryTrigger.title}】\n\ntrigger run finished\n\n`),
      'each automation carries its own task title before its content and Session link');
    assert.ok(deliveryClaim.delivery.text.includes(`https://fixture.example.test/?session=${deliveryClaim.delivery.sessionId}&tab=sessions`));
    assert.ok(
      isolatedTriggers.some((entry) => entry.id === deliveryClaim.delivery.triggerId),
      'source delivery must remain traceable to one trigger',
    );
    const completeDelivery = await request(
      port,
      'POST',
      `/api/source-deliveries/${deliveryClaim.delivery.id}/complete`,
      { leaseId: deliveryClaim.leaseId, externalId: 'om_source_out' },
    );
    assert.equal(completeDelivery.status, 200);
    assert.equal(completeDelivery.json.delivery.state, 'delivered');

    const silent = await request(port, 'POST', '/api/triggers', {
      sessionId: sourceSession.id, title: 'Relay disabled',
      scheduledAt: new Date(Date.now() + 60000).toISOString(), text: 'Keep my result in the Session.',
      tool: 'fake-codex', deliverTo: 'session_source',
    });
    assert.equal(silent.status, 201);
    const silentId = silent.json.trigger.id;
    const mute = await request(port, 'PATCH', `/api/automation-tasks/${silentId}/delivery`, {enabled:false,expectedRevision:0});
    assert.equal(mute.status,200,mute.text);
    assert.equal((await request(port,'PATCH',`/api/triggers/${silentId}`,{scheduledAt:new Date(Date.now()+50).toISOString()})).status,200);
    const silentRun = await waitFor(async () => {
      const res = await request(port,'GET',`/api/triggers/${silentId}`);
      return res.json?.trigger?.runId ? res.json.trigger : false;
    },'muted automation still starts');
    assert.equal((await waitForRunTerminal(port,silentRun.runId)).state,'completed');
    await waitFor(async () => (await getEvents(port,silentRun.executionSessionId)).some(event=>event.type==='message' && event.role==='assistant' && event.content.includes('trigger run finished')), 'muted result remains in execution history');
    const silentOutbox = await request(port,'GET','/api/source-deliveries');
    assert.equal(silentOutbox.json.deliveries.some(entry=>entry.triggerId===silentId),false,'disabled relay produces no outbound message');
    assert.equal((await request(port,'PATCH',`/api/automation-tasks/${silentId}/delivery`,{enabled:true,expectedRevision:1})).status,200);
    assert.equal((await request(port,'GET','/api/source-deliveries')).json.deliveries.some(entry=>entry.triggerId===silentId),false,'restoring relay never replays accepted runs');

    for (const testCase of [
      { marker: 'FAIL_TRIGGER', expectedState: 'failed', expectedText: /定时任务执行失败/ },
    ]) {
      const created = await request(port, 'POST', '/api/triggers', {
        sessionId: sourceSession.id,
        title: testCase.marker,
        scheduledAt: new Date(Date.now() + 50).toISOString(),
        text: testCase.marker,
        tool: 'fake-codex',
        deliverTo: 'session_source',
      });
      assert.equal(created.status, 201);
      const delivered = await waitFor(async () => {
        const res = await request(port, 'GET', `/api/triggers/${created.json.trigger.id}`);
        return res.status === 200 && res.json.trigger.runId ? res.json.trigger : false;
      }, `${testCase.marker} trigger run`);
      const terminal = await waitForRunTerminal(port, delivered.runId);
      assert.equal(terminal.state, testCase.expectedState);
      const outbound = await waitFor(async () => {
        const res = await request(port, 'GET', '/api/source-deliveries');
        return res.status === 200
          ? res.json.deliveries.find((entry) => entry.triggerId === created.json.trigger.id) || false
          : false;
      }, `${testCase.marker} source delivery`);
      assert.match(outbound.text, testCase.expectedText);
      assert(outbound.text.startsWith(`【${testCase.marker}】\n\n`), 'failed automation results also identify their task');
    }

    const emptyTrigger = await request(port, 'POST', '/api/triggers', {
      sessionId: sourceSession.id,
      title: 'EMPTY_TRIGGER',
      scheduledAt: new Date(Date.now() + 50).toISOString(),
      text: 'EMPTY_TRIGGER',
      tool: 'fake-codex',
      deliverTo: 'session_source',
    });
    assert.equal(emptyTrigger.status, 201);
    const deliveredEmpty = await waitFor(async () => {
      const res = await request(port, 'GET', `/api/triggers/${emptyTrigger.json.trigger.id}`);
      return res.status === 200 && res.json.trigger.runId ? res.json.trigger : false;
    }, 'EMPTY_TRIGGER run');
    const emptyTerminal = await waitForRunTerminal(port, deliveredEmpty.runId);
    assert.equal(emptyTerminal.state, 'completed');
    await sleep(200);
    const emptyDeliveries = await request(
      port,
      'GET',
      '/api/source-deliveries',
    );
    assert.equal(emptyDeliveries.status, 200);
    assert.equal(
      emptyDeliveries.json.deliveries.find(
        (entry) => entry.triggerId === emptyTrigger.json.trigger.id,
      ),
      undefined,
      'a completed trigger with no assistant content should remain silent',
    );

    const scheduleRes = await request(port, 'POST', '/api/schedules', {
      sessionId: sourceSession.id,
      title: 'Weekday date',
      lifecycle: { owner: 'person_default', class: 'periodic_output', reviewDays: 14, agentWake: 'cadence' },
      cron: '0 9 * * 1-5',
      timezone: 'Asia/Shanghai',
      text: 'Send the date',
      tool: 'fake-codex',
      deliverTo: 'session_source',
    });
    assert.equal(scheduleRes.status, 201, 'recurring schedule should be created');
    assert.equal(scheduleRes.json.schedule.sourceSessionId, sourceSession.id);
    assert.equal(scheduleRes.json.schedule.sessionTemplate.folder, sourceSession.folder);
    assert.equal(scheduleRes.json.schedule.sessionTemplate.tool, 'fake-codex');
    assert.equal(scheduleRes.json.schedule.sessionTemplate.internalRole, 'scheduled_execution');
    assert.equal(scheduleRes.json.schedule.sessionTemplate.conversation.target.chatId, 'oc_source_test');
    assert.equal(scheduleRes.json.schedule.tool, 'fake-codex', 'schedule should persist the explicit Harness');
    assert.equal(scheduleRes.json.schedule.model, 'fake-model', 'schedule should resolve the explicit Harness model');
    assert.equal(scheduleRes.json.schedule.effort, 'low', 'schedule should resolve the explicit Harness effort');
    const scheduleId = scheduleRes.json.schedule.id;
    const cancelSchedule = await request(port, 'PATCH', `/api/schedules/${scheduleId}`, {
      enabled: false,
    });
    assert.equal(cancelSchedule.status, 200);
    assert.equal(cancelSchedule.json.schedule.status, 'cancelled');

    const alternateSource = await createSession(port, {
      name: 'Alternate runtime source',
      tool: 'source-harness',
      model: 'source-model',
      effort: 'high',
    });
    const defaultProfileSchedule = await request(port, 'POST', '/api/schedules', {
      sessionId: alternateSource.id,
      title: 'Immutable Auto profile',
      lifecycle: { owner: 'person_default', class: 'periodic_output', reviewDays: 14, agentWake: 'cadence' },
      cron: '0 10 * * *',
      timezone: 'Asia/Shanghai',
      text: 'Use Auto for the new execution Session',
    });
    assert.equal(defaultProfileSchedule.status, 201);
    assert.deepEqual(
      {
        tool: defaultProfileSchedule.json.schedule.tool,
        model: defaultProfileSchedule.json.schedule.model,
        effort: defaultProfileSchedule.json.schedule.effort,
      },
      { tool: '', model: '', effort: '' },
      'a schedule without overrides should store Auto policy rather than a mutable runtime snapshot',
    );
    assert.equal(defaultProfileSchedule.json.schedule.runtimePolicy, 'auto');
    assert.equal(defaultProfileSchedule.json.schedule.sessionTemplate.tool, 'source-harness');

    const switchedHarnessSchedule = await request(port, 'POST', '/api/schedules', {
      sessionId: sourceSession.id,
      title: 'Explicit Harness profile',
      lifecycle: { owner: 'person_default', class: 'periodic_output', reviewDays: 14, agentWake: 'cadence' },
      cron: '0 11 * * *',
      timezone: 'Asia/Shanghai',
      text: 'Resolve this Harness profile atomically',
      tool: 'source-harness',
    });
    assert.equal(switchedHarnessSchedule.status, 201);
    assert.deepEqual(
      {
        tool: switchedHarnessSchedule.json.schedule.tool,
        model: switchedHarnessSchedule.json.schedule.model,
        effort: switchedHarnessSchedule.json.schedule.effort,
      },
      { tool: 'source-harness', model: 'source-model', effort: 'high' },
      'changing Harness should resolve that Harness model and effort defaults',
    );
    // Recreate an upgrade after old admission succeeded but its trigger receipt was lost.
    await stopServer(server);
    const { createRequestStore } = await import('../chat/requests.mjs');
    const { canonicalJson } = await import('../lib/durable-records.mjs');
    const store = createRequestStore(join(home, '.config', 'remotelab', 'requests'));
    const accepted = await store.byRequest(deliveredTrigger.executionSessionId, trigger.requestId);
    const attribution = accepted.options.automationAttribution;
    assert.equal(attribution.triggerId, trigger.id);
    assert.equal(attribution.identityVerified, true);
    assert.equal(attribution.sourceSessionId, session.id);
    assert.ok(attribution.identityId && attribution.personId);
    await store.mutate(accepted.key, current => {
      const options = { ...current.options, queueIfBusy: false, requireIdle: true,
        sourceDelivery: { connector: 'feishu', sourceRouteId: 'legacy-bot', target: { chatId: 'legacy-group' } } };
      return { ...current, options, fingerprint: canonicalJson({ text: current.text, images: current.images, options }) };
    });
    const triggerPath = join(home, '.config', 'remotelab', 'chat-triggers.json');
    const savedTriggers = JSON.parse(readFileSync(triggerPath, 'utf8'));
    const retry = savedTriggers.find(item => item.id === trigger.id);
    Object.assign(retry, { status: 'pending', enabled: true, runId: '', deliveredAt: '', lastError: '', nextAttemptAt: '' });
    writeFileSync(triggerPath, JSON.stringify(savedTriggers));
    server = await startServer({ home, port });
    const recovered = await waitFor(async () => {
      const res = await request(port, 'GET', `/api/triggers/${trigger.id}`);
      const value = res.json.trigger;
      return value.status === 'delivered' || value.lastError ? value : false;
    }, 'old accepted trigger recovery');
    assert.equal(recovered.status, 'delivered', recovered.lastError || 'old accepted trigger should recover');
    assert.equal(recovered.runId, deliveredTrigger.runId, 'upgrade retry must not execute the task again');
    assert.equal((await getEvents(port, deliveredTrigger.executionSessionId))
      .filter(event => event.type === 'message' && event.role === 'user' && event.requestId === trigger.requestId).length, 1);

  } finally {
    await stopServer(server);
    rmSync(home, { recursive: true, force: true });
  }

  console.log('test-http-triggers: ok');
}

await main();
