import './isolate-test-environment.mjs';
import assert from 'node:assert/strict';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { queryUsageLedger } from '../chat/usage-ledger.mjs';

const ledgerDir = await mkdtemp(join(tmpdir(), 'monitor-trend-scope-'));
try {
  const ts = '2026-06-02T12:00:00Z';
  const rows = [
    { runId: 'scheduled-run', operation: 'trigger_delivery', totalTokens: 200 },
    { runId: 'detached_session_input_labels_1', operation: 'session_input_labels', totalTokens: 50 },
    { runId: 'actual-user-run', operation: 'user_turn', totalTokens: 10 },
    { runId: 'other-real-run', operation: 'other_custom_operation', totalTokens: 5 },
  ].map(row => ({ sessionId: 's', ts, ...row }));
  await writeFile(join(ledgerDir, '2026-06-02.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'));
  const options = { ledgerDir, endMs: Date.parse(ts) + 1000, days: 1, top: 1 };
  const all = await queryUsageLedger(options);
  assert.equal(all.runCount, 4);
  assert.equal(all.topRuns[0].runId, 'scheduled-run');
  const trends = await queryUsageLedger({ ...options, foregroundExecutions: true });
  assert.equal(trends.runCount, 2, 'eligible denominator excludes background and detached helpers');
  assert.deepEqual(trends.topRuns.map(row => row.runId), ['actual-user-run'], 'scope applies before cap');
} finally {
  await rm(ledgerDir, { recursive: true, force: true });
}
console.log('monitoring trend scope: background and detached rows excluded before sample cap; normal usage unchanged');
