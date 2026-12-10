import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getHeapStatistics } from 'node:v8';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const home = await mkdtemp(join(tmpdir(), 'prompt-review-memory-'));
setIsolatedTestHome(home);
const { CHAT_RUNS_DIR } = await import('../lib/config.mjs');
const { runPromptReview, readPromptReview } = await import('../chat/prompt-review.mjs');
const config = { enabled: true, concurrency: 2, maxBatches: 2, batchItems: 2, batchChars: 24_000 };
const files = 160, sections = 110;

try {
  let bytes = 0;
  const body = 'a'.repeat(8000);
  for (let i = 0; i < files; i++) {
    const dir = join(CHAT_RUNS_DIR, 'run_' + i.toString(16));
    await mkdir(dir, { recursive: true });
    const prompt = Array.from({ length: sections }, (_, j) => `# Fixture ${i}:${j}\n${body}\n`).join('');
    bytes += Buffer.byteLength(prompt);
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({ prompt }));
  }
  assert.ok(bytes > getHeapStatistics().heap_size_limit, 'synthetic text exceeds the entire configured heap');
  const reviewed = new Set();
  const review = async items => {
    for (const { id } of items) {
      assert.ok(!reviewed.has(id), 'concurrent workers and subsequent rounds never resubmit successful fingerprints');
      reviewed.add(id);
    }
    return { text: JSON.stringify({ results: items.map(({ id }) => ({ id, findings: [] })) }) };
  };
  const first = await runPromptReview({ config, review });
  assert.equal(first.coverage.sources, files);
  assert.equal(first.coverage.uniqueSegments, files * sections);
  assert.equal(first.coverage.reviewed, 4);
  assert.equal(first.usage.calls, 2);
  const next = await runPromptReview({ config, review });
  assert.equal(next.coverage.reviewed, 8);
  assert.equal(next.usage.calls, 4);
  const page = await readPromptReview({ state: 'reviewed' });
  assert.equal(page.total, 8);
  assert.equal(page.rows.length, 8);
  assert.equal(page.workerRunning, false);
  console.log(`Prompt review completed two bounded rounds over ${Math.floor(bytes / 1048576)} MiB under a 48 MiB old-space limit.`);
} finally { await rm(home, { recursive: true, force: true }); }
