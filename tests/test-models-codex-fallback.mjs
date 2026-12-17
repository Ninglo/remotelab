#!/usr/bin/env node
import assert from 'assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(__dirname);
const tempHome = mkdtempSync(join(tmpdir(), 'remotelab-models-codex-'));
const codexDir = join(tempHome, '.codex');
const sessionsDir = join(codexDir, 'sessions', '2026', '04', '20');

mkdirSync(sessionsDir, { recursive: true });

writeFileSync(
  join(codexDir, 'config.toml'),
  'model = "gpt-5.3-codex"\n',
  'utf8',
);

writeFileSync(join(codexDir, 'models_cache.json'), JSON.stringify({ models: [{
  slug: 'gpt-6-astra',
  visibility: 'list',
  default_reasoning_level: 'medium',
  supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(effort => ({ effort })),
}] }));

const olderSessionPath = join(sessionsDir, 'older.jsonl');
writeFileSync(
  olderSessionPath,
  `${JSON.stringify({
    type: 'turn_context',
    payload: { model: 'gpt-5.2-codex' },
  })}\n`,
  'utf8',
);

const newerSessionPath = join(sessionsDir, 'newer.jsonl');
writeFileSync(
  newerSessionPath,
  `${JSON.stringify({
    type: 'turn_context',
    payload: { model: 'gpt-5.4' },
  })}\n`,
  'utf8',
);

utimesSync(olderSessionPath, new Date('2026-04-20T10:00:00Z'), new Date('2026-04-20T10:00:00Z'));
utimesSync(newerSessionPath, new Date('2026-04-20T11:00:00Z'), new Date('2026-04-20T11:00:00Z'));

process.env.HOME = tempHome;
process.env.REMOTELAB_CONFIG_DIR = join(tempHome, '.config', 'remotelab');
delete process.env.REMOTELAB_INSTANCE_ROOT;
process.env.REMOTELAB_MACHINE_CODEX_HOME = codexDir;
process.env.TYPESAFE_API_KEY = 'private-test-key';

try {
  const { getModelsForTool } = await import(pathToFileURL(join(repoRoot, 'chat', 'models.mjs')).href);
  const result = await getModelsForTool('codex');
  const hardcodedModelIds = [
    'gpt-6.3-astra',
    'gpt-6.2-sol',
    'gpt-6.2-astra',
    'gpt-6.1-sol',
    'gpt-6-sol',
    'gpt-6-luna',
    'gpt-5.6-sol',
    'gpt-5.6-terra',
    'gpt-5.6-luna',
    'gpt-5.5',
    'gpt-5.2',
  ];

  assert.equal(
    result.defaultModel,
    'auto',
    'configured Jev is the default for new Codex selections',
  );
  assert.deepEqual(
    result.models.slice(0, 6).map((model) => model.id),
    ['auto', 'gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6-astra', 'gpt-6.1-sol'],
    'Codex should expose Jev auto first followed by the current model catalog',
  );
  assert.deepEqual(result.models[0].reasoning, { kind: 'none', label: 'Thinking' });
  assert.deepEqual(
    hardcodedModelIds.every((modelId) => result.models.some((model) => model.id === modelId)),
    true,
    'Codex should always expose the hardcoded baseline model catalog',
  );
  assert.equal(result.models.some(model => model.id === 'gpt-6-astra'), true,
    'Astra must remain available for explicit SOTA sessions');
  assert.equal(result.models.find(model => model.id === 'gpt-6.3-astra').defaultEffort, 'xhigh',
    'the product-default model should keep the product effort default');
  assert.deepEqual(result.models.find(model => model.id === 'gpt-6.1-sol').effortLevels,
    ['low', 'medium', 'high', 'xhigh', 'max'], 'GPT-6.1 Sol must not advertise none or ultra');
  assert.deepEqual(result.effortLevels, ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
  assert.deepEqual(result.reasoning, {
    kind: 'enum',
    label: 'Thinking',
    levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
    default: 'xhigh',
  });
  writeFileSync(join(codexDir, 'models_cache.json'), JSON.stringify({ models: [{
    slug: 'gpt-future-refresh',
    display_name: 'Future Refresh',
    visibility: 'list',
    default_reasoning_level: 'medium',
    supported_reasoning_levels: ['low', 'medium'].map(effort => ({ effort })),
  }] }));
  const refreshed = await getModelsForTool('codex', { refresh: true });
  assert.equal(
    refreshed.models.some((model) => model.id === 'gpt-future-refresh'),
    true,
    'an explicit refresh should invalidate the in-process Codex model cache',
  );
  writeFileSync(join(codexDir, 'config.toml'), 'model = "gpt-5.6-sol"\nmodel_reasoning_effort = "xhigh"\n');
  const fresh = await import(`${pathToFileURL(join(repoRoot, 'chat', 'models.mjs')).href}?product-default`);
  const configured = await fresh.getModelsForTool('codex');
  assert.equal(configured.defaultModel, 'auto', 'CLI model preferences must not replace the configured Jev default');
  assert.equal(configured.reasoning.default, 'xhigh', 'CLI effort must not replace the product default');
  assert.ok(configured.models.some(model => model.id === 'gpt-5.6-sol'), 'explicit older model selection remains available');
  delete process.env.TYPESAFE_API_KEY;
  process.env.TYPESAFE_KEY_FILE = join(tempHome, 'missing-typesafe.env');
  const unconfigured = await import(`${pathToFileURL(join(repoRoot, 'chat', 'models.mjs')).href}?without-key`);
  const withoutKey = await unconfigured.getModelsForTool('codex');
  assert.equal(withoutKey.defaultModel, 'auto', 'new Sessions start from Auto even when Jev must fall back');
  assert.equal(withoutKey.models.some(model => model.id === 'auto'), true);

  const logDir = date => join(codexDir, 'sessions', String(date.getFullYear()),
    String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0'));
  const roll = model => JSON.stringify({ type: 'turn_context', payload: { model } }) + '\n';
  const today = logDir(new Date()), cold = logDir(new Date(Date.now() - 40 * 86400_000));
  mkdirSync(cold, { recursive: true });
  mkdirSync(today, { recursive: true });
  writeFileSync(join(cold, 'cold.jsonl'), roll('cold-only'));
  writeFileSync(join(today, 'large.jsonl'), roll('outside-tail') + 'x'.repeat(1024 * 1024) + '\n' + roll('recent-only'));
  const stale = join(today, 'old-mtime.jsonl');
  writeFileSync(stale, roll('stale-mtime'));
  utimesSync(stale, new Date(0), new Date(0));
  const original = fs.readdir, visited = [];
  try {
    fs.readdir = async (dir, ...args) => {
      visited.push(dir);
      return original(dir, ...args);
    };
    syncBuiltinESMExports();
    const instance = await import(pathToFileURL(join(repoRoot, 'chat', 'models.mjs')).href + '?concurrent');
    const catalogs = await Promise.all(Array.from({ length: 16 }, () => instance.getModelsForTool('codex')));
    assert.equal(visited.filter(dir => dir === today).length, 1, 'cold start discovery runs once');
    assert(!visited.includes(cold), 'never list the old partition');
    for (const catalog of catalogs) {
      const ids = catalog.models.map(model => model.id);
      assert(ids.includes('recent-only'));
      assert(ids.includes('gpt-future-refresh'));
      assert(!ids.some(id => ['outside-tail', 'cold-only', 'stale-mtime'].includes(id)));
    }
  } finally {
    fs.readdir = original;
    syncBuiltinESMExports();
  }
} finally {
  delete process.env.REMOTELAB_MACHINE_CODEX_HOME;
  delete process.env.TYPESAFE_API_KEY;
  delete process.env.TYPESAFE_KEY_FILE;
  rmSync(tempHome, { recursive: true, force: true });
}

console.log('test-models-codex-fallback: ok');
