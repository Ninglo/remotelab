#!/usr/bin/env node
import { setupHttpCodexAccount } from './fixtures/http-codex-account.mjs';
import assert from 'assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import http from 'http';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const primaryCookie = 'session_token=task-center-primary';
const secondPersonCookie = 'session_token=task-center-second';

function randomPort() {
  return 36000 + Math.floor(Math.random() * 8000);
}

async function waitFor(predicate, description, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let delayMs = 25;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    delayMs = Math.min(200, delayMs * 2);
  }
  throw new Error(`Timed out: ${description}`);
}

function request(port, method, path, body = null, cookie = primaryCookie) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: {
        Cookie: cookie,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch {}
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function setupHome() {
  const home = mkdtempSync(join(tmpdir(), 'remotelab-task-center-'));
  const configDir = join(home, '.config', 'remotelab');
  const binDir = join(home, '.local', 'bin');
  mkdirSync(configDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(configDir, 'auth.json'), JSON.stringify({
    version: 2,
    serviceToken: 'f'.repeat(64),
    primaryPersonId: 'person_primary',
    people: [
      {
        id: 'person_primary', name: 'Primary',
        credentials: [{ id: 'credential_primary', type: 'token', token: '0'.repeat(64) }],
        identities: [{ id: 'identity_web_primary', kind: 'web', realm: 'remotelab', subjectId: 'person_primary', displayName: 'Primary' }],
      },
      {
        id: 'person_second', name: 'Second',
        credentials: [{ id: 'credential_second', type: 'token', token: '1'.repeat(64) }],
        identities: [{ id: 'identity_web_second', kind: 'web', realm: 'remotelab', subjectId: 'person_second', displayName: 'Second' }],
      },
    ],
  }));
  writeFileSync(join(configDir, 'auth-sessions.json'), JSON.stringify({
    'task-center-primary': { expiry: Date.now() + 3600000, personId: 'person_primary', personName: 'Primary', identityId: 'identity_web_primary' },
    'task-center-second': { expiry: Date.now() + 3600000, personId: 'person_second', personName: 'Second', identityId: 'identity_web_second' },
  }));
  writeFileSync(join(configDir, 'tools.json'), JSON.stringify([{
    id: 'task-center-tool',
    name: 'Task Center Tool',
    command: 'task-center-tool',
    runtimeFamily: 'codex-json',
    models: [{ id: 'fixture-model', label: 'Fixture model', defaultEffort: 'low' }],
    reasoning: { kind: 'enum', label: 'Reasoning', levels: ['low'], default: 'low' },
  }]));
  writeFileSync(join(binDir, 'task-center-tool'), `#!/usr/bin/env node
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'task-center-thread' }));
console.log(JSON.stringify({ type: 'turn.started' }));
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'task center run complete' } }));
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }));
`);
  chmodSync(join(binDir, 'task-center-tool'), 0o755);
  return { home, configDir, binDir };
}

async function startServer({ home, configDir, binDir, port }) {
  const child = spawn(process.execPath, ['chat-server.mjs'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      HOME: home,
      PATH: `${binDir}:${process.env.PATH || ''}`,
      CHAT_PORT: String(port),
      CHAT_BIND_HOST: '127.0.0.1',
      SECURE_COOKIES: '0',
      REMOTELAB_CONFIG_DIR: configDir,
      REMOTELAB_MEMORY_DIR: join(home, '.remotelab', 'memory'),
      REMOTELAB_TRIGGER_POLL_MS: '25',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  await waitFor(async () => {
    if (child.exitCode !== null) throw new Error(`Server exited during startup:\n${output}`);
    try {
      return (await request(port, 'GET', '/api/auth/me')).status === 200;
    } catch {
      return false;
    }
  }, 'Task Center test server startup');
  return { child, output: () => output };
}

async function createSession(port, name) {
  const response = await request(port, 'POST', '/api/sessions', {
    folder: repoRoot,
    tool: 'task-center-tool',
    name,
    group: 'Task Center tests',
  });
  assert.equal(response.status, 201, response.text);
  return response.json.session;
}

async function main() {
  const fixture = setupHome();
  await setupHttpCodexAccount(fixture.home);
  const port = randomPort();
  const server = await startServer({ ...fixture, port });
  let outputPassed = false;
  try {
    const secondPerson = await request(port, 'GET', '/api/automation-tasks', null, secondPersonCookie);
    assert.equal(secondPerson.status, 200, 'Task Center must be available to every authenticated Person');
    const resources = await request(port, 'GET', '/api/automation/resources', null, secondPersonCookie);
    assert.equal(resources.status, 403, resources.text);
    assert.equal((await request(port, 'GET', '/api/automation/resources', null, '')).status, 401);
    const overview = await request(port, 'GET', '/api/monitoring/overview?days=1', null, secondPersonCookie);
    assert.equal(overview.status, 403, overview.text);

    const periodic = { owner: 'person_primary', class: 'periodic_output', reviewDays: 14, agentWake: 'cadence' };
    const fixedSession = await createSession(port, 'Fixed automation home');
    if (process.argv.includes('--lifecycle-admission-only')) {
      const schedule = { sessionId: fixedSession.id, text: 'Fixture', everySeconds: 60 };
      const missing = await request(port, 'POST', '/api/schedules', schedule);
      assert.equal(missing.status, 400, missing.text);
      assert.match(missing.json.error, /lifecycle.owner/);
      const wrongOwner = await request(port, 'POST', '/api/schedules',
        { ...schedule, lifecycle: { ...periodic, owner: 'person_second' } });
      assert.equal(wrongOwner.status, 400, wrongOwner.text);
      const accepted = await request(port, 'POST', '/api/schedules', { ...schedule, lifecycle: periodic });
      assert.equal(accepted.status, 201, accepted.text);
      assert.deepEqual(accepted.json.schedule.lifecycle, { ...periodic, childBudget: 0 });
      const bounded = await request(port, 'POST', '/api/automation-tasks', {
        kind: 'recurring', title: 'Bounded fixture', prompt: 'Fixture', everySeconds: 60,
        target: { mode: 'new_session', sessionId: fixedSession.id },
        lifecycle: { owner: periodic.owner, class: 'bounded_wait', agentWake: 'cadence', expectedSeconds: 600 },
      });
      assert.equal(bounded.status, 201, bounded.text);
      assert.equal(Date.parse(bounded.json.task.lifetime.endsAt) - Date.parse(bounded.json.task.createdAt), 900_000);
      const continuation = await request(port, 'POST', '/api/triggers',
        { sessionId: fixedSession.id, text: 'Fixture', scheduledAt: new Date(Date.now() + 86400_000).toISOString() });
      assert.equal(continuation.status, 201, continuation.text);
      assert.equal(continuation.json.trigger.lineage, undefined);
      outputPassed = true;
      console.log('HTTP lifecycle admission: missing and wrong owner rejected; valid schedules and ordinary human continuation accepted.');
      return;
    }
    if (process.argv.includes('--inventory-only')) {
      const created = await request(port,'POST','/api/automation-tasks', {
        kind:'recurring',lifecycle:periodic,title:'Inventory fixture',prompt:'Do not expose this prompt',
        cron:'30 4 * * *',timezone:'Asia/Shanghai',target:{mode:'new_session',sessionId:fixedSession.id},
      });
      assert.equal(created.status,201,created.text);
      const scheduleId = created.json.task.id;
      const inventory = await request(port, 'GET', '/api/automation-tasks/inventory');
      assert.equal(inventory.status, 200, inventory.text);
      const row = inventory.json.tasks.find(t=>t.id===scheduleId);
      assert.equal(row.creator, 'Primary');
      assert.equal(row.schedule.cron, '30 4 * * *');
      assert.equal(row.usage.total, null);
      assert(!inventory.text.includes('Do not expose this prompt'));
      const other = await request(port, 'GET', '/api/automation-tasks/inventory', null, secondPersonCookie);
      assert.equal(other.status, 200, other.text);
      assert(!other.json.tasks.some(t=>t.id===scheduleId));
      assert.equal((await request(port,'GET','/api/automation-tasks/inventory',null,'')).status,401);
      const html = await request(port,'GET','/?tab=tasks&monitor=automations&inventory=1');
      assert.equal(html.status,200);
      assert.match(html.text,/id="automationInventoryPanel"/);
      outputPassed = true;
      console.log('Automation inventory route: authentication, owner visibility, privacy and template passed.');
      return;
    }
    const profilePath = join(fixture.configDir, 'automation-runtime-default.json');
    const profile = { version: 1, tool: 'task-center-tool', model: 'fixture-default', effort: 'low' };
    assert.equal((await request(port, 'GET', '/api/automation-runtime-default', null, '')).status, 401);
    assert.equal((await request(port, 'GET', '/api/automation-runtime-default')).json.runtime, null);
    writeFileSync(profilePath, JSON.stringify(profile));
    assert.equal((await request(port, 'GET', '/api/automation-runtime-default')).json.runtime.model, profile.model);
    const future = new Date(Date.now() + 86400000).toISOString();
    for (const [route, body, key] of [
      ['/api/automation-tasks', { kind: 'one_time', title: 'Web default', prompt: 'Fixture', scheduledAt: future, target: { mode: 'new_session', sessionId: fixedSession.id } }, 'task'],
      ['/api/triggers', { sessionId: fixedSession.id, text: 'Fixture', scheduledAt: future }, 'trigger'],
      ['/api/schedules', { sessionId: fixedSession.id, text: 'Fixture', everySeconds: 86400, lifecycle: periodic }, 'schedule'],
    ]) {
      const pinned = await request(port, 'POST', route, body);
      assert.equal(pinned.status, 201, pinned.text);
      const runtime = pinned.json[key].runtime || pinned.json[key];
      assert.equal(runtime.runtimePolicy, 'fixed');
      assert.equal(runtime.model, profile.model);
      assert.equal(runtime.effort, profile.effort);
      const auto = await request(port, 'POST', route, { ...body, runtimePolicy: 'auto' });
      assert.equal(auto.status, 201, auto.text);
      assert.equal((auto.json[key].runtime || auto.json[key]).runtimePolicy, 'auto');
    }
    rmSync(profilePath);
    if (process.argv.includes('--runtime-default-only')) {
      outputPassed = true;
      console.log('Automation runtime default: Web task, trigger, schedule and explicit Auto passed.');
      return;
    }
    const templateResponse = await request(port, 'POST', '/api/sessions', { folder: repoRoot, tool: 'task-center-tool', name: 'Independent execution template' }, secondPersonCookie);
    assert.equal(templateResponse.status, 201, templateResponse.text);
    const templateSession = templateResponse.json.session;
    const bind = await request(port, 'PATCH', `/api/sessions/${fixedSession.id}`, {
      conversation: {
        connector: 'feishu',
        sourceRouteId: 'task-center-test',
        target: { chatId: 'oc_task_center' },
      },
    });
    assert.equal(bind.status, 200, bind.text);

    const fixedCreate = await request(port, 'POST', '/api/automation-tasks', {
      kind: 'one_time',
      title: 'Wake fixed Session',
      prompt: 'Inspect the latest state and continue the task.',
      scheduledAt: new Date(Date.now() + 60000).toISOString(),
      target: { mode: 'fixed_session', sessionId: fixedSession.id },
      notification: { mode: 'remotelab' },
    });
    assert.equal(fixedCreate.status, 201, fixedCreate.text);
    assert.equal(fixedCreate.json.task.target.mode, 'fixed_session');
    assert.equal(fixedCreate.json.task.target.sessionId, fixedSession.id);
    assert.equal(fixedCreate.json.task.notification.mode, 'remotelab');

    const archiveFixed = await request(port, 'PATCH', `/api/sessions/${fixedSession.id}`, { archived: true });
    assert.equal(archiveFixed.json.session.archived, true);
    const blocked = await request(port, 'POST', '/api/automation-tasks', {
      kind: 'one_time', title: 'Archived target', prompt: 'No new task.',
      scheduledAt: new Date(Date.now() + 60000).toISOString(),
      target: { mode: 'fixed_session', sessionId: fixedSession.id },
    });
    assert.equal(blocked.status, 400);
    assert.match(blocked.json.error, /archived/);
    const due = await request(port, 'PATCH', `/api/triggers/${fixedCreate.json.task.id}`, {
      scheduledAt: new Date(Date.now() + 50).toISOString(),
    });
    assert.equal(due.status, 200, due.text);
    const completedFixed = await waitFor(async () => {
      const response = await request(port, 'GET', `/api/automation-tasks/${fixedCreate.json.task.id}`);
      assert.notEqual(response.json?.task?.state, 'failed', response.text);
      return response.json?.task?.state === 'completed' ? response.json.task : false;
    }, 'fixed Session task completion');
    const reopened = await request(port, 'GET', `/api/sessions/${fixedSession.id}`);
    assert.equal(reopened.json.session.archived, undefined);
    assert.equal(reopened.json.session.archivedAt, undefined);
    assert.equal(completedFixed.lastExecution.sessionId, fixedSession.id, 'fixed mode must wake the selected Session');
    const fixedHistory = await request(port, 'GET', `/api/automation-tasks/${fixedCreate.json.task.id}/executions`);
    assert.equal(fixedHistory.status, 200, fixedHistory.text);
    assert.equal(fixedHistory.json.executions.length, 1);
    assert.equal(fixedHistory.json.executions[0].state, 'completed');
    assert.equal((await request(port, 'GET', `/api/automation-tasks/${fixedCreate.json.task.id}/executions`, null, '')).status, 401);
    assert.equal((await request(port, 'GET', `/api/automation-tasks/${fixedCreate.json.task.id}/executions?limit=101`)).status, 400);
    assert.equal((await request(port, 'GET', '/api/automation-tasks/sch_ffffffffffffffffffffffff/executions')).status, 404);

    const deliveries = await request(port, 'GET', '/api/source-deliveries');
    assert.equal(deliveries.status, 200);
    assert.equal(deliveries.json.deliveries.length, 0, 'RemoteLab-only delivery must not inherit the fixed Session conversation');

    const independentCreate = await request(port, 'POST', '/api/automation-tasks', {
      kind: 'one_time',
      title: 'Independent occurrence',
      prompt: 'Run this in a new Session.',
      scheduledAt: new Date(Date.now() + 120).toISOString(),
      target: { mode: 'new_session', sessionId: templateSession.id },
      notification: { mode: 'remotelab' },
      runtimePolicy: 'fixed',
      tool: 'task-center-tool',
      model: 'fixture-model',
      effort: 'low',
    }, secondPersonCookie);
    assert.equal(independentCreate.status, 201, independentCreate.text);
    assert.equal(independentCreate.json.task.createdByIdentityId, 'identity_web_second');
    const completedIndependent = await waitFor(async () => {
      const response = await request(port, 'GET', `/api/automation-tasks/${independentCreate.json.task.id}`);
      return response.json?.task?.state === 'completed' ? response.json.task : false;
    }, 'independent Session task completion');
    assert.notEqual(
      completedIndependent.lastExecution.sessionId,
      templateSession.id,
      'new_session mode must create an independent execution Session',
    );
    const independentSession = await request(port, 'GET', `/api/sessions/${completedIndependent.lastExecution.sessionId}`);
    assert.equal(independentSession.status, 200, independentSession.text);
    assert.equal(independentSession.json.session.initiatedByIdentityId, 'identity_web_second');
    const collected = await request(port, 'PATCH', `/api/sessions/${completedIndependent.lastExecution.sessionId}`, {sessionCollection:'automations'});
    assert.equal(collected.status, 200, collected.text);
    assert.equal((await request(port, 'GET', `/api/sessions/${completedIndependent.lastExecution.sessionId}`)).json.session.sessionCollection, 'automations');
    assert.equal((await request(port, 'PATCH', `/api/sessions/${templateSession.id}`, {sessionCollection:'automations'})).status, 400,
      'human discussion cannot be moved into execution collection');
    assert.equal((await request(port, 'PATCH', `/api/sessions/${completedIndependent.lastExecution.sessionId}`, {sessionCollection:'invalid'})).status, 400);


    // A home is a task-brief source branch and never starts a model or changes delivery.
    const homeCreate = await request(port, 'POST', '/api/automation-tasks', {
      kind: 'recurring', lifecycle: periodic, title: 'Stable home fixture', prompt: 'Only inspect fixture data.',
      schedule: { type: 'interval', everySeconds: 86400 }, lifetime: { mode: 'continuous' },
      target: { mode: 'new_session', sessionId: templateSession.id }, automationHome: true,
      notification: { mode: 'remotelab' },
    });
    assert.equal(homeCreate.status, 201, homeCreate.text);
    assert.equal(homeCreate.json.homeError, undefined, homeCreate.text);
    const homeTaskId = homeCreate.json.task.id;
    const homePath = `/api/automation-tasks/${homeTaskId}/home`;
    const home = (await request(port, 'GET', homePath)).json.home;
    assert.ok(home.sessionId);
    assert.equal(home.sourceSessionId, templateSession.id);
    assert.equal(home.author.name, 'Primary');
    const homeSession = (await request(port, 'GET', `/api/sessions/${home.sessionId}`)).json.session;
    assert.equal(homeSession.forkedFromSessionId, templateSession.id);
    assert.equal(homeSession.forkContextMode, 'task_brief');
    assert.equal(home.contextMode, 'task_brief');
    assert.equal(homeSession.latestSeq, 1, 'only the explicit handoff receipt is added');
    assert.equal(homeSession.internalRole, 'automation_home');
    assert.equal(homeSession.automationTaskId, homeTaskId);
    assert.equal(homeSession.sessionCollection, 'automations');
    assert.ok((await request(port, 'GET', '/api/sessions')).json.sessions.some(session => session.id === home.sessionId), 'home must survive sidebar catalog refresh');
    assert.equal(homeSession.sourceContext || null, null);
    assert.equal(home.executions.length, 0, 'creating a home must not trigger business work');
    // Only the scheduler can create an occurrence for an existing schedule.
    const { createScheduledTrigger } = await import('../chat/triggers.mjs');
    await createScheduledTrigger({
      scheduleId: homeTaskId, sourceSessionId: templateSession.id, text: 'Retained occurrence',
      sessionTemplate: { folder: repoRoot, tool: 'task-center-tool' },
      scheduledAt: new Date(Date.now() + 86400000).toISOString(),
    });
    const withHistory = await request(port, 'GET', homePath);
    assert.equal(withHistory.status, 200, withHistory.text);
    assert.equal(withHistory.json.home.executions.length, 1, 'home projects existing occurrences through the native run resolver');
    assert.equal((await request(port, 'POST', homePath, {})).json.home.sessionId, home.sessionId, 'repeat is idempotent');
    assert.equal((await request(port, 'POST', `/api/automation-tasks/${fixedCreate.json.task.id}/home`, {})).status, 409, 'unselected tasks remain untouched');
    assert.equal((await request(port, 'GET', homePath, null, '')).status, 401);
    await request(port, 'PATCH', `/api/schedules/${homeTaskId}`, {text:'Updated fixture goal.', changeReason:'Confirmed fixture change'});
    await request(port, 'POST', `/api/automation-tasks/${homeTaskId}/pause`, {});
    await request(port, 'POST', `/api/automation-tasks/${homeTaskId}/resume`, {});
    const revised = (await request(port, 'GET', homePath)).json.home;
    assert.equal(revised.definitions.length, 2);
    assert.equal(revised.definitions[0].definition.text, 'Only inspect fixture data.');
    assert.equal(revised.definitions[1].definition.text, 'Updated fixture goal.');
    assert.ok(revised.events.some(item => item.type === 'pause'));
    assert.ok(revised.events.some(item => item.type === 'resume'));
    assert.equal(revised.activeExecutions.length, 0);
    await request(port, 'DELETE', `/api/schedules/${homeTaskId}`);
    const deletedHome = (await request(port, 'GET', homePath)).json.home;
    assert.equal(deletedHome.task, null);
    assert.equal(deletedHome.events.at(-1).type, 'delete');
    assert.equal(deletedHome.sessionId, home.sessionId, 'stopping/deleting retains the home and definitions');

    const controllable = await request(port, 'POST', '/api/automation-tasks', {
      kind: 'one_time',
      title: 'Controllable one-time task',
      prompt: 'Run later.',
      scheduledAt: new Date(Date.now() + 60000).toISOString(),
      target: { mode: 'new_session', sessionId: templateSession.id },
      notification: { mode: 'remotelab' },
    });
    assert.equal(controllable.status, 201, controllable.text);
    const oneTimeId = controllable.json.task.id;
    assert.equal(controllable.json.task.runtime.runtimePolicy, 'auto');
    const pinnedRuntime = await request(port, 'PATCH', `/api/automation-tasks/${oneTimeId}`, { runtimePolicy: 'fixed' });
    assert.equal(pinnedRuntime.status, 200, pinnedRuntime.text);
    assert.equal(pinnedRuntime.json.task.runtime.runtimePolicy, 'fixed');
    assert.ok(pinnedRuntime.json.task.runtime.model);
    const followRuntime = await request(port, 'PATCH', `/api/automation-tasks/${oneTimeId}`, { runtimePolicy: 'auto' });
    assert.equal(followRuntime.status, 200, followRuntime.text);
    assert.equal(followRuntime.json.task.runtime.model, '');
    const invalidRuntime = await request(port, 'PATCH', `/api/automation-tasks/${oneTimeId}`, { runtimePolicy: 'bad' });
    assert.equal(invalidRuntime.status, 400);
    assert.deepEqual(controllable.json.task.actions, ['pause', 'cancel']);

    const paused = await request(port, 'POST', `/api/automation-tasks/${oneTimeId}/pause`);
    assert.equal(paused.status, 200, paused.text);
    assert.equal(paused.json.task.state, 'paused');
    assert.deepEqual(paused.json.task.actions, ['resume', 'cancel']);
    const resumed = await request(port, 'POST', `/api/automation-tasks/${oneTimeId}/resume`);
    assert.equal(resumed.status, 200, resumed.text);
    assert.equal(resumed.json.task.state, 'scheduled');
    const cancelled = await request(port, 'POST', `/api/automation-tasks/${oneTimeId}/cancel`);
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(cancelled.json.task.state, 'cancelled');
    const refusedResume = await request(port, 'POST', `/api/automation-tasks/${oneTimeId}/resume`);
    assert.equal(refusedResume.status, 409, 'cancel is terminal in Task Center');

    const recurring = await request(port, 'POST', '/api/automation-tasks', {
      kind: 'recurring',
      lifecycle: periodic,
      title: 'Weekday review',
      prompt: 'Review the project and choose the next action.',
      cron: '0 9 * * 1-5',
      timezone: 'Asia/Shanghai',
      target: { mode: 'new_session', sessionId: templateSession.id },
      notification: { mode: 'remotelab' },
    });
    assert.equal(recurring.status, 201, recurring.text);
    const scheduleId = recurring.json.task.id;
    assert.equal(recurring.json.task.kind, 'recurring');
    assert.equal(recurring.json.task.state, 'active');
    assert.ok(recurring.json.task.nextRunAt);
    assert.equal(recurring.json.task.target.mode, 'new_session');
    assert.equal(recurring.json.task.schedule.type, 'cron');
    assert.deepEqual(recurring.json.task.lifetime, { mode: 'continuous' });
    assert.deepEqual(recurring.json.task.gate, { mode: 'direct' });

    const pausedSchedule = await request(port, 'POST', `/api/automation-tasks/${scheduleId}/pause`);
    assert.equal(pausedSchedule.status, 200, pausedSchedule.text);
    assert.equal(pausedSchedule.json.task.state, 'paused');
    assert.equal(pausedSchedule.json.task.nextRunAt, '');
    const resumedSchedule = await request(port, 'POST', `/api/automation-tasks/${scheduleId}/resume`);
    assert.equal(resumedSchedule.status, 200, resumedSchedule.text);
    assert.equal(resumedSchedule.json.task.state, 'active');
    assert.ok(resumedSchedule.json.task.nextRunAt);
    const cancelledSchedule = await request(port, 'POST', `/api/automation-tasks/${scheduleId}/cancel`);
    assert.equal(cancelledSchedule.status, 200, cancelledSchedule.text);
    assert.equal(cancelledSchedule.json.task.state, 'cancelled');

    const gated = await request(port, 'POST', '/api/automation-tasks', {
      kind: 'recurring',
      lifecycle: { owner: 'person_primary', class: 'bounded_wait', agentWake: 'gate_match', expectedSeconds: 600 },
      title: 'High-frequency gated monitor',
      prompt: 'Inspect the condition that matched.',
      schedule: { type: 'interval', everySeconds: 10 },
      lifetime: { mode: 'bounded', maxExecutions: 2 },
      gate: {
        mode: 'script', runtime: 'bash', source: 'echo no', timeoutSeconds: 2, cooldownSeconds: 30,
      },
      target: { mode: 'fixed_session', sessionId: fixedSession.id },
      resultDelivery: { mode: 'source_conversation' },
      alerts: { mode: 'remotelab', on: ['gate_error', 'execution_failure'] },
    });
    assert.equal(gated.status, 201, gated.text);
    assert.equal(gated.json.task.schedule.type, 'interval');
    assert.equal(gated.json.task.schedule.everySeconds, 10);
    assert.equal(gated.json.task.lifetime.maxExecutions, 2);
    assert.equal(gated.json.task.gate.mode, 'script');
    assert.equal(gated.json.task.gate.runtime, 'bash');
    assert.equal(gated.json.task.gate.snapshotSha256.length, 64);
    assert.equal(Object.hasOwn(gated.json.task.gate, 'source'), false, 'read model must not expose gate source');
    assert.equal(gated.json.task.resultDelivery.mode, 'conversation');
    assert.equal(gated.json.task.resultDelivery.sourceRouteId, 'task-center-test');
    assert.equal(gated.json.task.alerts.mode, 'remotelab');
    const deliveryUrl = `/api/automation-tasks/${gated.json.task.id}/delivery`;
    const disabledDelivery = await request(port, 'PATCH', deliveryUrl, { enabled: false, expectedRevision: 0 });
    assert.equal(disabledDelivery.status, 200, disabledDelivery.text);
    assert.equal(disabledDelivery.json.task.deliveryControl.enabled, false);
    assert.deepEqual(disabledDelivery.json.task.resultDelivery, gated.json.task.resultDelivery, 'turning off preserves target');
    assert.equal(disabledDelivery.json.task.state, gated.json.task.state, 'sending is separate from execution');
    assert.equal((await request(port, 'PATCH', deliveryUrl, { enabled: true, expectedRevision: 0 })).status, 409);
    assert.equal((await request(port, 'PATCH', deliveryUrl, { enabled: 'false', expectedRevision: 1 })).status, 400);
    assert.equal((await request(port, 'PATCH', deliveryUrl, { enabled: true, expectedRevision: 1 }, '')).status, 401);
    const restoredDelivery = await request(port, 'PATCH', deliveryUrl, { enabled: true, expectedRevision: 1 });
    assert.equal(restoredDelivery.status, 200, restoredDelivery.text);
    assert.equal(restoredDelivery.json.task.deliveryControl.enabled, true);
    const rereadDelivery = await request(port, 'GET', `/api/automation-tasks/${gated.json.task.id}`);
    assert.equal(rereadDelivery.json.task.deliveryControl.revision, 2);
    const cancelledGated = await request(port, 'POST', `/api/automation-tasks/${gated.json.task.id}/cancel`);
    assert.equal(cancelledGated.status, 200, cancelledGated.text);

    const invalidGate = await request(port, 'POST', '/api/automation-tasks', {
      kind: 'recurring',
      prompt: 'Invalid gate',
      schedule: { type: 'interval', everySeconds: 10 },
      gate: { mode: 'script', runtime: 'bash' },
      target: { mode: 'new_session', sessionId: templateSession.id },
    });
    assert.equal(invalidGate.status, 400);

    const all = await request(port, 'GET', '/api/automation-tasks');
    assert.equal(all.status, 200, all.text);
    // The runtime default checks above create six additional tasks (three APIs × two policies).
    assert.equal(all.json.tasks.length, 6 + 5, 'Task Center should unify one-time triggers and recurring schedules');
    assert.ok(all.json.tasks.some((task) => task.id === fixedCreate.json.task.id && task.lastExecution?.runId));

    const invalid = await request(port, 'POST', '/api/automation-tasks', {
      kind: 'one_time',
      prompt: 'Invalid target',
      scheduledAt: new Date(Date.now() + 60000).toISOString(),
      target: { mode: 'unknown', sessionId: fixedSession.id },
    });
    assert.equal(invalid.status, 400);

    const eventLifecycle = { owner: periodic.owner, class: 'bounded_wait', agentWake: 'gate_match', expectedSeconds: 7200 };
    const eventTask = await request(port, 'POST', '/api/automation-tasks', {
      lifecycle: eventLifecycle,
      kind: 'recurring', title: 'Idle event fixture', prompt: 'Fixture result only.',
      schedule: { type: 'interval', everySeconds: 3600 }, wakeOn: ['foreground_idle'],
      lifetime: { mode: 'bounded', maxExecutions: 1, maxChecks: 10 },
      gate: { mode: 'script', runtime: 'bash', source: 'echo yes', timeoutSeconds: 2, cooldownSeconds: 30 },
      target: { mode: 'fixed_session', sessionId: fixedSession.id },
      resultDelivery: { mode: 'remotelab' },
    });
    assert.equal(eventTask.status, 201, eventTask.text);
    assert.deepEqual(eventTask.json.task.wakeOn, ['foreground_idle']);
    const eventDone = await waitFor(async () => {
      const response = await request(port, 'GET', `/api/automation-tasks/${eventTask.json.task.id}`);
      return response.json?.task?.lastExecution?.state === 'completed' ? response.json.task : false;
    }, 'idle event must admit a fixture run before its hourly fallback');
    assert.notEqual(eventDone.check.cause, 'cadence');
    assert.equal(eventDone.counters.admittedExecutions, 1);
    assert.equal(eventDone.lastExecution.sessionId, fixedSession.id);
    assert.equal((await request(port, 'GET', '/api/source-deliveries')).json.deliveries.length, 0,
      'event wake-up must retain RemoteLab-only delivery');
    // A gate may have matched, then foreground can become busy before the
    // model starts. The platform hook rejects it without invoking the fixture
    // model; its terminal accounting runs even though no runner survives.
    const hookReceipt = join(fixture.home, 'terminal-hook.json');
    const before = { mode: 'script', runtime: 'bash', source: 'echo no', timeoutSeconds: 2 };
    const after = { mode: 'script', runtime: 'node', timeoutSeconds: 2, source:
      `const fs = require('node:fs/promises');
(async () => {
const p = ${JSON.stringify(hookReceipt)};
let n = 0; try { n = JSON.parse(await fs.readFile(p, 'utf8')).attempts; } catch {}
await fs.writeFile(p, JSON.stringify({ attempts: n + 1, runId: process.env.REMOTELAB_RUN_ID }));
console.log(JSON.stringify({ trigger: n > 0 }));
})().catch(e => { console.error(e); process.exitCode = 1; });` };
    const guarded = await request(port, 'POST', '/api/automation-tasks', {
      lifecycle: eventLifecycle,
      kind: 'recurring', title: 'Before model cancellation', prompt: 'Must never reach the model.',
      schedule: { type: 'interval', everySeconds: 3600 }, wakeOn: ['foreground_idle'],
      lifetime: { mode: 'bounded', maxExecutions: 1, maxChecks: 10 },
      gate: { mode: 'script', runtime: 'bash', source: 'echo yes', timeoutSeconds: 2, cooldownSeconds: 30 },
      automationPolicy: { minIdleSeconds: 0, beforeLaunch: before, afterRun: after },
      target: { mode: 'fixed_session', sessionId: fixedSession.id }, resultDelivery: { mode: 'remotelab' },
    });
    assert.equal(guarded.status, 201, guarded.text);
    const rejected = await waitFor(async () => {
      const response = await request(port, 'GET', `/api/automation-tasks/${guarded.json.task.id}`);
      return response.json?.task?.lastExecution?.state === 'cancelled' ? response.json.task.lastExecution : false;
    }, 'before-launch hook cancels without model invocation');
    const hookDone = await waitFor(async () => {
      const response = await request(port, 'GET', `/api/runs/${rejected.runId}`);
      return response.json?.run?.automationHookCompletedAt ? response.json.run : false;
    }, 'failed terminal hook retries and persists success');
    assert.equal(hookDone.automationLaunchDeferred, true);
    assert.equal(hookDone.runnerProcessId || 0, 0, 'no model runner was spawned');
    const receipt = JSON.parse(await readFile(hookReceipt, 'utf8'));
    assert.equal(receipt.runId, rejected.runId); assert.equal(receipt.attempts, 2);
    await request(port, 'GET', `/api/runs/${rejected.runId}`);
    assert.equal(JSON.parse(await readFile(hookReceipt, 'utf8')).attempts, 2, 'terminal hook success is durable and idempotent');
    assert.equal((await request(port, 'GET', '/api/source-deliveries')).json.deliveries.length, 0);
    outputPassed = true;
    console.log('Task Center HTTP and lifecycle tests passed.');
  } finally {
    if (server.child.exitCode === null) {
      server.child.kill('SIGTERM');
      await waitFor(() => server.child.exitCode !== null, 'Task Center test server shutdown');
    }
    if (!outputPassed) console.error(server.output());
    rmSync(fixture.home, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
