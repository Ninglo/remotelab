import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildClaudeArgs } from '../chat/adapters/claude.mjs';
import { CLAUDE_CODEX_INSTRUCTIONS, CLAUDE_CODEX_WORKFLOW as policy, usesClaudeCodexWorkflow } from '../chat/claude-codex-workflow.mjs';
import { createClaudeDriver } from '../chat/native/claude.mjs';
import { MAX_DELEGATION_DEPTH } from '../chat/session-delegation-runtime.mjs';
import { normalizeUsageEvent } from '../chat/usage-events.mjs';
import { reviewClaudeCodex } from '../scripts/review-claude-codex.mjs';

const tool = { claudeCodexTaskHandoff: true, runtimeFamily: 'claude-stream-json' };
for (const model of ['claude-opus-5-5', 'claude-fable-5-2']) {
  const options = { model, recordUserMessage: false }; // Feishu may have already saved this human input
  assert(usesClaudeCodexWorkflow(tool, {}, options));
  for (const extra of [{ internalOperation: 'classifier' }, { scheduleId: 's' }, { triggerId: 't' }]) {
    assert(!usesClaudeCodexWorkflow(tool, {}, { ...options, ...extra }));
  }
  assert(!usesClaudeCodexWorkflow(tool, { delegatedFromSessionId: 'parent' }, options));
  assert(!usesClaudeCodexWorkflow({ ...tool, claudeCodexTaskHandoff: false }, {}, options));
  for (const resume of [undefined, 'existing']) {
    const args = buildClaudeArgs('', { model, resume, developerInstructions: 'Existing rules\n' + CLAUDE_CODEX_INSTRUCTIONS });
    assert.match(args[args.indexOf('--append-system-prompt') + 1], /Existing rules[\s\S]+session-spawn --tool codex/);
  }
}

const builtin = { id: 'claude', runtimeFamily: 'claude-stream-json' };
const custom = { id: 'another-claude', runtimeFamily: 'claude-stream-json' };
const scheduled = { internalOperation: 'trigger_delivery', triggerId: 't', scheduleId: 's' };
const child = { internalRole: 'session_delegate', delegatedFromSessionId: 'parent', delegationDepth: MAX_DELEGATION_DEPTH - 1 };
for (const claudeTool of [builtin, custom, tool]) {
  for (const request of [{}, { usageSurface: 'feishu', model: 'sonnet' },
    { internalOperation: 'trigger_delivery', triggerId: 't' }, scheduled]) {
    assert(usesClaudeCodexWorkflow(claudeTool, {}, request, true));
    assert(usesClaudeCodexWorkflow(claudeTool, child, request, true));
  }
  assert(!usesClaudeCodexWorkflow(claudeTool, { delegationDepth: MAX_DELEGATION_DEPTH }, {}, true));
  assert(!usesClaudeCodexWorkflow(claudeTool, {}, { internalOperation: 'context_compaction' }, true));
  assert(!usesClaudeCodexWorkflow(claudeTool, {}, { model: 'sonnet' }));
}
assert(!usesClaudeCodexWorkflow({ runtimeFamily: 'codex-json' }, {}, scheduled, true));

for (const claudeSessionId of [undefined, 'existing']) {
  const { args } = createClaudeDriver({ options: { claudeSessionId, developerInstructions: CLAUDE_CODEX_INSTRUCTIONS } });
  assert.equal(args[args.indexOf('--append-system-prompt') + 1],
    'RemoteLab developer instructions:\n' + CLAUDE_CODEX_INSTRUCTIONS);
}

const directory = await mkdtemp(join(tmpdir(), 'claude-codex-audit-'));
try {
  const id = n => 'run_' + n.toString().padStart(24, '0');
  const time = '2026-11-29T15:59:50Z', next = '2026-11-29T16:10:00Z';
  for (const [n, fields] of [[1, {}], [2, {}], [3, {}], [4, { state: 'failed', tool: 'codex' }],
    [5, { tool: 'codex', codexThreadId: 'native', completedAt: next }]]) {
    const dir = join(directory, 'chat-runs', id(n));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'status.json'), JSON.stringify({ id: id(n), state: 'completed', tool: 'pilot',
      sessionId: n > 3 ? 'child' + n : 'same', claudeCodexWorkflow: policy, createdAt: time, completedAt: time, ...fields }));
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({ modelSourcePersonId: 'person_a' }));
  }
  const event = (n, fields) => normalizeUsageEvent({ eventId: 'fixture-' + n, runId: id(n), ...fields });
  const run = n => event(n, { event: 'run_state', kind: policy });
  const link = (n, parent) => event(n, { event: 'session_linked', operation: 'delegate', parentRunId: id(parent),
    parentSessionId: 'same', sessionId: 'child' + n });
  const events = [run(1), run(1), run(2), run(3), link(4, 3), link(5, 1), link(5, 1)];
  const observation = join(directory, 'usage-events');
  await mkdir(observation);
  await writeFile(join(observation, '2026-11-29.jsonl'), ['{incomplete', ...events.map(e => JSON.stringify(e))].join('\n'));
  const activity = { json: { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'one', name: 'Write' }] } } };
  await writeFile(join(directory, 'chat-runs', id(2), 'spool.jsonl'),
    [activity, activity].map(e => JSON.stringify(e)).join('\n'));
  const report = await reviewClaudeCodex({ directory, days: 7, now: Date.parse(next) });
  assert.deepEqual(report.malformedRecords, { '2026-11-29.jsonl': 1 });
  assert.deepEqual(report.rows.map(row => row.outcome), ['codex_completed', 'no_codex_evidence', 'codex_incomplete']);
  assert.equal(report.rows[0].children.length, 1);
  assert(report.rows[0].children[0].finishedAfterParent);
  assert.equal(report.rows[1].claudeTools.Write, 1);
  assert.equal(report.byPersonDay[0].day, '2026-11-29');
  assert.equal(report.byPersonDay[0].runs, 3);
  assert.equal((await reviewClaudeCodex({ directory, runId: id(3), now: Date.parse(next) })).rows.length, 1);
} finally { await rm(directory, { recursive: true, force: true }); }
console.log('test-claude-codex-workflow: ok');
