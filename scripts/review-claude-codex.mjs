#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { CONFIG_DIR } from '../lib/config.mjs';
import { readRecord } from '../lib/durable-records.mjs';
import { readRunState } from '../lib/run-state.mjs';
import { CLAUDE_CODEX_WORKFLOW } from '../chat/claude-codex-workflow.mjs';

const DAY = 86400000;
const beijingDate = time => new Date(time + 8 * 3600000).toISOString().slice(0, 10);
const runKey = value => /^run_[a-f0-9]{24}$/.test(value);
const terminal = state => ['completed', 'failed', 'cancelled'].includes(state);

async function* records(path, gaps, source) {
  const input = createReadStream(path, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      let record;
      try { record = JSON.parse(line); }
      catch {
        gaps.set(source, (gaps.get(source) || 0) + 1);
        continue;
      }
      if (record && typeof record === 'object') yield record;
      else gaps.set(source, (gaps.get(source) || 0) + 1);
    }
  } finally { lines.close(); input.destroy(); }
}

async function claudeActivity(directory, gaps, runId) {
  const calls = new Map();
  let started = false;
  try {
    for await (const record of records(join(directory, 'spool.jsonl'), gaps, runId)) {
      const msg = record.json;
      if (msg?.parent_tool_use_id) continue;
      if (msg?.type === 'system' && msg.subtype === 'init') started = true;
      if (msg?.type !== 'assistant' || !Array.isArray(msg.message?.content)) continue;
      for (const block of msg.message.content) {
        if (block.type === 'tool_use' && block.id) calls.set(block.id, block.name);
      }
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const tools = Object.create(null);
  for (const name of calls.values()) tools[name] = (tools[name] || 0) + 1;
  return { started, tools };
}

export async function reviewClaudeCodex({ directory = CONFIG_DIR, days = 7, runId, now = Date.now() } = {}) {
  if (!Number.isSafeInteger(days) || days < 1) throw new Error('--days requires a positive integer');
  if (runId && !runKey(runId)) throw new Error('Invalid Run ID');
  const runs = join(directory, 'chat-runs');
  const state = id => readRunState(join(runs, id));
  let from = Date.parse(beijingDate(now) + 'T00:00:00+08:00') - (days - 1) * DAY;
  const parents = new Set(), links = new Map(), gaps = new Map();
  if (runId) {
    const parent = await state(runId);
    if (parent?.claudeCodexWorkflow !== CLAUDE_CODEX_WORKFLOW) throw new Error('Run is outside the Claude/Codex workflow');
    parents.add(runId);
    from = Date.parse(parent.createdAt);
  }
  const events = join(directory, 'usage-events');
  const firstDay = new Date(from).toISOString().slice(0, 10);
  const lastDay = new Date(now).toISOString().slice(0, 10);
  for (const file of (await readdir(events)).sort()) {
    if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(file) || file < firstDay || file > lastDay + '.jsonl') continue;
    for await (const e of records(join(events, file), gaps, file)) {
      if (!runKey(e.runId)) continue;
      if (e.event === 'run_state' && e.kind === CLAUDE_CODEX_WORKFLOW && (!runId || e.runId === runId)) parents.add(e.runId);
      if (e.event === 'session_linked' && e.operation === 'delegate' && runKey(e.parentRunId) && (!runId || e.parentRunId === runId)) {
        if (!links.has(e.parentRunId)) links.set(e.parentRunId, new Map());
        links.get(e.parentRunId).set(e.runId, e);
      }
    }
  }
  const rows = [], daily = new Map();
  for (const id of parents) {
    const parent = await state(id);
    if (parent && Date.parse(parent.createdAt) < from) continue;
    const path = join(runs, id);
    const manifest = await readRecord(join(path, 'manifest.json'));
    const activity = await claudeActivity(path, gaps, id);
    const children = [];
    for (const link of links.get(id)?.values() || []) {
      if (link.parentSessionId !== parent?.sessionId) continue;
      const child = await state(link.runId);
      const valid = child?.sessionId === link.sessionId;
      children.push({ runId: link.runId, sessionId: link.sessionId, tool: valid ? child.tool : null,
        model: valid ? child.model : null, state: valid ? child.state : 'unknown',
        nativeThreadId: valid ? child.codexThreadId : null,
        completedAt: valid ? child.completedAt : null,
        finishedAfterParent: valid && child.completedAt && parent.completedAt
          ? Date.parse(child.completedAt) > Date.parse(parent.completedAt) : null });
    }
    const codex = children.filter(child => child.tool === 'codex');
    const completed = codex.filter(child => child.state === 'completed' && child.nativeThreadId);
    let outcome = 'no_codex_evidence';
    if (!parent || !manifest) outcome = 'missing_parent_record';
    else if (completed.length && completed.length < children.length) outcome = 'mixed_child_results';
    else if (completed.length) outcome = 'codex_completed';
    else if (codex.length) outcome = 'codex_incomplete';
    else if (!terminal(parent.state)) outcome = 'parent_in_progress';
    const day = parent ? beijingDate(Date.parse(parent.createdAt)) : null;
    const personId = manifest?.modelSourcePersonId || null;
    rows.push({ day, personId, runId: id, requestId: parent?.requestId, sessionId: parent?.sessionId,
      model: parent?.model, state: parent?.state, workflow: parent?.claudeCodexWorkflow,
      claudeRuntimeStarted: activity.started, claudeTools: activity.tools, outcome, children });
    const key = JSON.stringify([day, personId]);
    if (!daily.has(key)) daily.set(key, { day, personId, runs: 0, outcomes: {} });
    const group = daily.get(key);
    group.runs++;
    group.outcomes[outcome] = (group.outcomes[outcome] || 0) + 1;
  }
  return { from: new Date(from).toISOString(), asOf: new Date(now).toISOString(),
    malformedRecords: Object.fromEntries(gaps), byPersonDay: [...daily.values()], rows };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { days: { type: 'string' }, run: { type: 'string' } } });
  console.log(JSON.stringify(await reviewClaudeCodex({ days: Number(values.days ?? 7), runId: values.run }), null, 2));
}
