import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

// The native builder embeds this function inside the existing usage bar.
const source = await readFile(new URL('../scripts/feishu-native/usage-labels.js', import.meta.url), 'utf8');
const render = runInNewContext(source + '\nusageLabels');
const runtime = { harness: 'Claude Code', tool: 'claude-topic-pilot' };
const personal = {
  tool: runtime.tool, timeZone: 'Asia/Shanghai',
  checkedAt: '2026-12-17T04:00:00Z', resetsAt: '2026-12-17T16:00:00Z',
  tokens: { used: 200000, limit: 1000000, remaining: 800000 },
};
const labels = (limit, stale = false) => render({ runtime }, {
  ...personal, messages: { used: 12, limit, remaining: limit - 12 },
}, stale, Date.parse(personal.checkedAt));
const unlimited = labels(Number.MAX_SAFE_INTEGER);
assert.equal(unlimited.summary, '我的今日额度 · 剩 80 万 / 100 万 Token');
assert.match(unlimited.detail, /消息条数不限/);
assert.doesNotMatch(unlimited.detail, /9,007|9007199/);
assert.match(labels(100).summary, /88 \/ 100 条/);
assert.match(labels(100).detail, /已用 12 \/ 100 条/);
assert.match(labels(Number.MAX_SAFE_INTEGER, true).summary, /暂不可用/);
console.log('Native Claude quota labels passed');
