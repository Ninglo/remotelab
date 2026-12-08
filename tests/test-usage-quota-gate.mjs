import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const tempHome = await mkdtemp(join(tmpdir(), 'remotelab-usage-quota-'));
setIsolatedTestHome(tempHome);
const { loadQuotaConfig, recordRunPerson, enforceUsageQuota } = await import('../lib/usage-quota-gate.mjs');

const tool = 'claude-topic-pilot';
const personId = 'person_alice';
const otherPerson = 'person_bob';
const now = new Date('2026-12-07T16:05:00Z'); // Dec 8 in Shanghai, Dec 7 in UTC.
const day = '2026-12-08';
const defaults = {
  version: 1, enabled: true, tool, timeZone: 'Asia/Shanghai',
  perPersonDailyTokens: 400000, perPersonDailyMessages: 30, totalDailyTokens: 8000000, overrides: {},
};
const configPath = root => join(root, 'usage-quota.json');
const peoplePath = root => join(root, 'usage-quota', 'run-people.json');
let cases = 0;

async function writeConfig(root, config) {
  await writeFile(configPath(root), JSON.stringify(config), { mode: 0o600 });
}
async function fixture(config = defaults) {
  const root = await mkdtemp(join(tempHome, 'fixture-'));
  await mkdir(join(root, 'usage-ledger'));
  if (config !== null) await writeConfig(root, config);
  return root;
}
async function ledger(root, rows, date = day) {
  await writeFile(join(root, 'usage-ledger', `${date}.jsonl`), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
}
const usage = (runId, totalTokens, extra = {}) => ({
  type: 'run_usage', tool, runId, sessionId: 'session-test', totalTokens, operationGroup: 'foreground', ...extra,
});
const check = (root, extra = {}) => enforceUsageQuota({ tool, personId, operationGroup: 'foreground', ...extra }, { root, now });
async function rejectQuota(root, message, extra = {}) {
  await assert.rejects(check(root, extra), error => {
    assert.equal(error.code, 'USAGE_QUOTA_EXCEEDED');
    assert.equal(error.statusCode, 429);
    assert.match(error.message, message);
    assert.match(error.message, /额度每天北京时间 0 点重置/);
    return true;
  });
}
async function run(name, test) {
  await test();
  cases++;
  console.log(`ok ${cases} - ${name}`);
}

try {
  await run('missing configuration allows', async () => {
    const root = await fixture(null);
    assert.equal(await loadQuotaConfig(root), null);
    await check(root);
  });
  await run('disabled configuration allows', async () => {
    const root = await fixture({ ...defaults, enabled: false, perPersonDailyTokens: 0 });
    await check(root);
  });
  await run('other tools are exempt', async () => {
    const root = await fixture({ ...defaults, perPersonDailyTokens: 0, totalDailyTokens: 0 });
    await check(root, { tool: 'codex' });
  });
  await run('under personal limits; missing daily ledger is empty', async () => {
    const root = await fixture();
    await check(root);
    await recordRunPerson('under', personId, root);
    await ledger(root, [usage('under', 399999)]);
    await check(root);
  });
  await run('personal tokens exceeded', async () => {
    const root = await fixture();
    await recordRunPerson('over', personId, root);
    await ledger(root, [usage('over', 412000)]);
    await rejectQuota(root, /已用 41\.2 万 tokens \/ 上限 40 万/);
  });
  await run('personal message count exceeded even with low tokens', async () => {
    const root = await fixture();
    await recordRunPerson('many', personId, root);
    await ledger(root, Array.from({ length: 31 }, () => usage('many', 10)));
    await rejectQuota(root, /消息额度.*31 条 \/ 上限 30 条/);
  });
  await run('at the token, message and site thresholds rejects (>=)', async () => {
    const root = await fixture();
    await recordRunPerson('equal', personId, root);
    await ledger(root, [usage('equal', 400000)]);
    await rejectQuota(root, /已用 40 万 tokens/);
    await ledger(root, Array.from({ length: 30 }, () => usage('equal', 1)));
    await rejectQuota(root, /消息额度.*30 条/);
    await ledger(root, [usage('unmapped', 8000000)]);
    await rejectQuota(root, /全站额度/);
  });
  await run('partial overrides loosen or tighten the defaults', async () => {
    const root = await fixture({ ...defaults, overrides: {
      [personId]: { perPersonDailyTokens: 2000000 },
      [otherPerson]: { perPersonDailyMessages: 1 },
      person_tight: { perPersonDailyTokens: 100 },
    } });
    await recordRunPerson('alice', personId, root);
    await recordRunPerson('bob', otherPerson, root);
    await recordRunPerson('tight', 'person_tight', root);
    await ledger(root, [usage('alice', 500000), usage('bob', 10), usage('tight', 100)]);
    await check(root);
    await rejectQuota(root, /消息额度/, { personId: otherPerson });
    await rejectQuota(root, /上限 100/, { personId: 'person_tight' });
    await ledger(root, Array.from({ length: 30 }, () => usage('alice', 1)));
    await rejectQuota(root, /消息额度/);
  });
  await run('Shanghai calendar day only; yesterday and other rows ignored', async () => {
    const root = await fixture();
    await recordRunPerson('day-test', personId, root);
    await ledger(root, [usage('day-test', 900000)], '2026-12-07');
    await ledger(root, [
      usage('day-test', 1), usage('day-test', 900000, { tool: 'codex' }),
      usage('day-test', 900000, { type: 'other' }),
    ]);
    await check(root);
    await ledger(root, [usage('day-test', 400000)]);
    await rejectQuota(root, /额度已用完/);
  });
  await run('background usage not attributed; background invocation exempt even over site budget', async () => {
    const root = await fixture();
    await recordRunPerson('background', personId, root);
    await ledger(root, Array.from({ length: 40 }, () => usage('background', 20000, { operationGroup: 'background' })));
    await check(root);
    await ledger(root, [usage('background', 9000000, { operationGroup: 'background' })]);
    await check(root, { operationGroup: 'background' });
    await rejectQuota(root, /全站额度/);
  });
  await run('unmapped run IDs and other people do not count toward a person', async () => {
    const root = await fixture();
    await recordRunPerson('bob', otherPerson, root);
    await ledger(root, [usage('unmapped', 1000000), usage('bob', 1000000)]);
    await check(root);
    await rejectQuota(root, /额度已用完/, { personId: otherPerson });
  });
  await run('system, absent and malformed person IDs are exempt', async () => {
    const root = await fixture({ ...defaults, perPersonDailyTokens: 0, totalDailyTokens: 0 });
    for (const invalid of ['person_system', '', 'not-a-person', 'person_!', undefined, null, 123]) {
      await check(root, { personId: invalid });
    }
  });
  await run('site budget includes mapped, unmapped and background usage of configured tool only', async () => {
    const root = await fixture();
    await recordRunPerson('site-bob', otherPerson, root);
    await ledger(root, [
      usage('site-bob', 4000000), usage('unmapped', 3000000),
      usage('bg', 1000001, { operationGroup: 'background' }),
    ]);
    await rejectQuota(root, /全站额度/);
    await ledger(root, [usage('site-bob', 4000000), usage('other-tool', 8000000, { tool: 'codex' })]);
    await check(root);
  });
  await run('invalid JSON and invalid field types fail open with one warning per mtime', async () => {
    const root = await fixture();
    const warnings = [];
    const original = console.error;
    console.error = (...args) => warnings.push(args.join(' '));
    try {
      await writeFile(configPath(root), '{broken');
      assert.equal(await loadQuotaConfig(root), null);
      await check(root);
      assert.deepEqual(warnings, ['usage-quota: 配置无效，已放行']);
      const next = new Date(Date.now() + 1000);
      await writeConfig(root, { ...defaults, perPersonDailyTokens: '400000' });
      await utimes(configPath(root), next, next);
      await check(root);
      assert.equal(warnings.length, 2);
    } finally { console.error = original; }
  });
  await run('idempotent attribution, overwrite, atomic mode 0600', async () => {
    const root = await fixture();
    await recordRunPerson('a', personId, root);
    await recordRunPerson('b', otherPerson, root);
    await recordRunPerson('a', personId, root);
    assert.deepEqual(JSON.parse(await readFile(peoplePath(root), 'utf8')), { a: personId, b: otherPerson });
    await recordRunPerson('a', otherPerson, root);
    assert.deepEqual(JSON.parse(await readFile(peoplePath(root), 'utf8')), { a: otherPerson, b: otherPerson });
    assert.equal((await stat(peoplePath(root))).mode & 0o777, 0o600);
  });
  await run('mtime changes reload config; removal disables it; default time zone works', async () => {
    const { timeZone, ...withoutTimeZone } = defaults;
    const root = await fixture(withoutTimeZone);
    assert.equal((await loadQuotaConfig(root)).timeZone, 'Asia/Shanghai');
    await check(root);
    await writeConfig(root, { ...withoutTimeZone, perPersonDailyTokens: 0 });
    const next = new Date(Date.now() + 1000);
    await utimes(configPath(root), next, next);
    await rejectQuota(root, /额度已用完/);
    await rm(configPath(root));
    await check(root);
  });
  await run('concurrent detached processes preserve all run-person mappings', async () => {
    const root = await fixture();
    const exec = promisify(execFile);
    const moduleUrl = new URL('../lib/usage-quota-gate.mjs', import.meta.url).href;
    await Promise.all(Array.from({ length: 8 }, (_, index) =>
      exec(process.execPath, ['--input-type=module', '-e',
        `import { recordRunPerson } from ${JSON.stringify(moduleUrl)};
         await recordRunPerson(process.argv[1], process.argv[2], process.argv[3]);`,
        `child-${index}`, personId, root])));
    const people = JSON.parse(await readFile(peoplePath(root), 'utf8'));
    assert.equal(Object.keys(people).length, 8);
    for (let i = 0; i < 8; i++) assert.equal(people[`child-${i}`], personId);
  });
  await run('mapping corruption cannot overwrite existing attribution', async () => {
    const root = await fixture();
    await recordRunPerson('original', personId, root);
    await writeFile(peoplePath(root), '{bad');
    await assert.rejects(recordRunPerson('new', personId, root));
    assert.equal(await readFile(peoplePath(root), 'utf8'), '{bad');
  });
  console.log(`usage-quota-gate: ${cases} cases passed`);
} finally {
  await rm(tempHome, { recursive: true, force: true });
}
