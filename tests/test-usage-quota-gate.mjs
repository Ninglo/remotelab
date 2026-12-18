import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { promisify } from 'node:util';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const tempHome = await mkdtemp(join(tmpdir(), 'remotelab-usage-quota-'));
setIsolatedTestHome(tempHome);
process.env.TZ = 'Etc/UTC';
const { loadQuotaConfig, reconcileClaudeQuota, recordRunPerson, enforceUsageQuota, getPersonalUsageQuota } = await import('../lib/usage-quota-gate.mjs');

const tool = 'claude-topic-pilot';
const personId = 'person_alice';
const otherPerson = 'person_bob';
const now = new Date('2026-12-08T02:00:00Z');
const earlyNow = new Date('2026-12-07T16:45:00Z'); // Dec 8 in Shanghai, Dec 7 in UTC.
const midnight = new Date('2026-12-07T16:00:00Z');
const day = '2026-12-08';
const previousFileDay = '2026-12-07';
mock.timers.enable({ apis: ['Date'], now });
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
async function record(runId, owner, root, at = now) {
  mock.timers.setTime(at.getTime());
  try { await recordRunPerson(runId, owner, { tool, root }); }
  finally { mock.timers.setTime(now.getTime()); }
}
const readPeople = async root => JSON.parse(await readFile(peoplePath(root), 'utf8'));
const check = (root, extra = {}, at = now) => enforceUsageQuota(
  { tool, personId, operationGroup: 'foreground', ...extra }, { root, now: at },
);
async function rejectQuota(root, message, extra = {}, at = now, timeZone = '北京时间') {
  await assert.rejects(check(root, extra, at), error => {
    assert.equal(error.code, 'USAGE_QUOTA_EXCEEDED');
    assert.equal(error.statusCode, 429);
    assert.match(error.message, message);
    assert.ok(error.message.includes(`额度每天${timeZone}`), error.message);
    assert.match(error.message, / 0 点重置/);
    return true;
  });
}
async function run(name, test) {
  await test();
  cases++;
  console.log(`ok ${cases} - ${name}`);
}

try {
  await run('personal display uses the quota window, exact limit and verified owner only', async () => {
    const root = await fixture({ ...defaults, overrides: { [personId]: { perPersonDailyTokens: 3_000_000, perPersonDailyMessages: 100 } } });
    await record('ours', personId, root, earlyNow);
    await record('theirs', otherPerson, root, earlyNow);
    await record('back', personId, root, earlyNow);
    const ts = new Date(+midnight + 60000).toISOString();
    await ledger(root, [usage('ours', 123456, { ts }), usage('theirs', 999, { ts }), usage('back', 888, { ts, operationGroup: 'background' })], previousFileDay);
    const options = { root, now: earlyNow };
    const displayed = await getPersonalUsageQuota(personId, [tool], options);
    assert.deepEqual(displayed.tokens, { used: 123456, limit: 3_000_000, remaining: 2_876_544 });
    assert.deepEqual(displayed.messages, { used: 1, limit: 100, remaining: 99 });
    assert.equal(displayed.resetsAt, '2026-12-08T16:00:00.000Z');
    assert.equal((await getPersonalUsageQuota(otherPerson, [tool], options)).tokens.used, 999);
    assert.equal(await getPersonalUsageQuota(personId, ['codex'], options), null);
    assert.equal(await getPersonalUsageQuota('', [tool], options), null);
    await assert.rejects(getPersonalUsageQuota(personId, [tool], { ...options, authorize: () => { throw Error('forbidden'); } }), /forbidden/);
  });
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
    await record('under', personId, root);
    await ledger(root, [usage('under', 399999)]);
    await check(root);
  });
  await run('personal tokens exceeded', async () => {
    const root = await fixture();
    await record('over', personId, root);
    await ledger(root, [usage('over', 412000)]);
    await rejectQuota(root, /已用 41\.2 万 tokens \/ 上限 40 万/);
  });
  await run('personal message count exceeded even with low tokens', async () => {
    const root = await fixture();
    await record('many', personId, root);
    await ledger(root, Array.from({ length: 31 }, () => usage('many', 10)));
    await rejectQuota(root, /消息额度.*31 条 \/ 上限 30 条/);
  });
  await run('token-only quota keeps daily boundaries and explicit message caps', async () => {
    const root = await fixture({ ...defaults, perPersonDailyTokens: 1_000_000,
      perPersonDailyMessages: Number.MAX_SAFE_INTEGER, overrides: {
        [otherPerson]: { perPersonDailyMessages: 100 }, person_blocked: { perPersonDailyMessages: 0 },
      } });
    await record('normal', personId, root);
    await record('limited', otherPerson, root);
    const rows = Array.from({ length: 100 }, () => [usage('normal', 1), usage('limited', 1)]).flat();
    await ledger(root, [...rows, usage('normal', 999899)]);
    await check(root);
    const view = await getPersonalUsageQuota(personId, [tool], { root, now });
    assert.equal(view.tokens.remaining, 1);
    assert.equal(view.messages.used, 101);
    assert.equal(view.messages.limit, Number.MAX_SAFE_INTEGER);
    await rejectQuota(root, /消息额度.*100 条/, { personId: otherPerson });
    await rejectQuota(root, /消息额度.*上限 0 条/, { personId: 'person_blocked' });
    await ledger(root, [...rows, usage('normal', 999900)]);
    await rejectQuota(root, /已用 100 万 tokens.*上限 100 万/);
    await check(root, {}, new Date(view.resetsAt));
  });
  await run('at the token, message and site thresholds rejects (>=)', async () => {
    const root = await fixture();
    await record('equal', personId, root);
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
    await record('alice', personId, root);
    await record('bob', otherPerson, root);
    await record('tight', 'person_tight', root);
    await ledger(root, [usage('alice', 500000), usage('bob', 10), usage('tight', 100)]);
    await check(root);
    await rejectQuota(root, /消息额度/, { personId: otherPerson });
    await rejectQuota(root, /上限 100/, { personId: 'person_tight' });
    await ledger(root, Array.from({ length: 30 }, () => usage('alice', 1)));
    await rejectQuota(root, /消息额度/);
  });
  await run('Shanghai calendar day only; yesterday and other rows ignored', async () => {
    const root = await fixture();
    await record('day-test', personId, root);
    await ledger(root, [usage('day-test', 900000, { ts: '2026-12-07T15:59:00Z' })], previousFileDay);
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
    await record('background', personId, root);
    await ledger(root, Array.from({ length: 40 }, () => usage('background', 20000, { operationGroup: 'background' })));
    await check(root);
    await ledger(root, [usage('background', 9000000, { operationGroup: 'background' })]);
    await check(root, { operationGroup: 'background' });
    await rejectQuota(root, /全站额度/);
  });
  await run('unmapped run IDs and other people do not count toward a person', async () => {
    const root = await fixture();
    await record('bob', otherPerson, root);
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
    await record('site-bob', otherPerson, root);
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
    await record('a', personId, root);
    await record('b', otherPerson, root);
    const before = await stat(peoplePath(root));
    await record('a', personId, root);
    assert.equal((await stat(peoplePath(root))).ino, before.ino);
    assert.deepEqual(await readPeople(root), { version: 2, days: { [day]: { a: personId, b: otherPerson } } });
    await record('a', otherPerson, root);
    assert.deepEqual(await readPeople(root), { version: 2, days: { [day]: { a: otherPerson, b: otherPerson } } });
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
        `import { mock } from 'node:test';
         import { recordRunPerson } from ${JSON.stringify(moduleUrl)};
         const [runId, personId, tool, root, now] = process.argv.slice(1);
         mock.timers.enable({ apis: ['Date'], now: new Date(now) });
         await recordRunPerson(runId, personId, { tool, root });`,
        `child-${index}`, personId, tool, root, (index % 2 === 0 ? now : earlyNow).toISOString()])));
    const { version, days } = await readPeople(root);
    assert.equal(version, 2);
    assert.deepEqual(Object.keys(days).sort(), [previousFileDay, day]);
    assert.equal(Object.keys(days[day]).length, 4);
    assert.equal(Object.keys(days[previousFileDay]).length, 4);
    for (let i = 0; i < 8; i++) {
      const bucket = i % 2 === 0 ? day : previousFileDay;
      assert.equal(days[bucket][`child-${i}`], personId);
    }
  });
  await run('mapping corruption cannot overwrite existing attribution', async () => {
    const root = await fixture();
    await record('original', personId, root);
    await writeFile(peoplePath(root), '{bad');
    await assert.rejects(record('new', personId, root));
    assert.equal(await readFile(peoplePath(root), 'utf8'), '{bad');
  });
  await run('Beijing 00:30 usage counts in the previous UTC file', async () => {
    const root = await fixture();
    await record('early', personId, root, earlyNow);
    await ledger(root, [usage('early', 400000, { ts: '2026-12-07T16:30:00Z' })], previousFileDay);
    await rejectQuota(root, /已用 40 万 tokens/, {}, earlyNow);
  });
  await run('the window includes Beijing midnight and excludes 23:59 and now', async () => {
    const root = await fixture();
    await record('boundary', personId, root, midnight);
    const excluded = [
      usage('boundary', 900000, { ts: '2026-12-07T15:59:00Z', recordedAt: '2026-12-07T16:10:00Z' }),
      usage('boundary', 900000, { ts: earlyNow.toISOString() }),
    ];
    await ledger(root, excluded, previousFileDay);
    await check(root, {}, earlyNow);
    await ledger(root, [...excluded, usage('boundary', 400000, { ts: midnight.toISOString() })], previousFileDay);
    await rejectQuota(root, /已用 40 万 tokens/, {}, earlyNow);
  });
  await run('two ledger files and their mapping buckets contribute to one quota day', async () => {
    const root = await fixture();
    await record('outside-bucket', personId, root, new Date('2026-12-06T23:00:00Z'));
    await record('previous-file', personId, root, earlyNow);
    await record('current-file', personId, root);
    await ledger(root, [usage('previous-file', 230000, { ts: '2026-12-07T17:00:00Z' })], previousFileDay);
    await ledger(root, [
      usage('current-file', 160000, { ts: '2026-12-08T00:05:00Z' }),
      usage('previous-file', 10000, { ts: '2026-12-08T00:10:00Z' }),
      usage('outside-bucket', 900000, { ts: '2026-12-08T00:15:00Z' }),
    ]);
    await rejectQuota(root, /已用 40 万 tokens/);
  });
  await run('recordedAt is used only when ts is missing or unparseable', async () => {
    const root = await fixture();
    await record('fallback', personId, root, earlyNow);
    await ledger(root, [
      usage('fallback', 250000, { recordedAt: '2026-12-07T16:20:00Z' }),
      usage('fallback', 150000, { ts: 'invalid', recordedAt: '2026-12-07T16:30:00Z' }),
      usage('fallback', 900000, { recordedAt: '2026-12-07T15:59:00Z' }),
      usage('fallback', 900000, { ts: '2026-12-07T16:50:00Z', recordedAt: '2026-12-07T16:30:00Z' }),
    ], previousFileDay);
    await rejectQuota(root, /已用 40 万 tokens/, {}, earlyNow);
  });
  await run('rows without usable timestamps count only when their file day overlaps the window', async () => {
    const root = await fixture();
    await record('unknown-date', personId, root, earlyNow);
    await ledger(root, [usage('unknown-date', 900000)], '2026-12-06');
    await ledger(root, [usage('unknown-date', 1)], previousFileDay);
    await ledger(root, [usage('unknown-date', 399999, { ts: 'bad', recordedAt: 'bad' })]);
    await check(root, {}, midnight);
    await check(root, {}, new Date('2026-12-08T00:00:00Z'));
    await rejectQuota(root, /已用 40 万 tokens/, {}, new Date('2026-12-08T00:00:00.001Z'));
    await ledger(root, [usage('unknown-date', 400000)], previousFileDay);
    await rejectQuota(root, /已用 40 万 tokens/, {}, earlyNow);
  });
  await run('site quota uses the same window and includes unmapped and background rows', async () => {
    const root = await fixture();
    await ledger(root, [
      usage('outside', 9000000, { ts: '2026-12-07T15:59:00Z' }),
      usage('unmapped', 4500000, { ts: '2026-12-07T16:30:00Z' }),
    ], previousFileDay);
    await ledger(root, [
      usage('background', 3500000, { ts: '2026-12-08T01:00:00Z', operationGroup: 'background' }),
      usage('future', 9000000, { ts: now.toISOString() }),
    ]);
    await check(root, {}, earlyNow);
    await rejectQuota(root, /全站额度.*已用 800 万 tokens/);
  });
  await run('valid config writes only its target tool, including when disabled', async () => {
    for (const enabled of [true, false]) {
      const root = await fixture({ ...defaults, enabled });
      await recordRunPerson('codex-run', personId, { tool: 'codex', root });
      await assert.rejects(readPeople(root), { code: 'ENOENT' });
      await record('claude-run', personId, root);
      await recordRunPerson('gemini-run', personId, { tool: 'gemini', root });
      assert.deepEqual(await readPeople(root), { version: 2, days: { [day]: { 'claude-run': personId } } });
    }
    const unconfigured = await fixture(null);
    await recordRunPerson('codex-run', personId, { tool: 'codex', root: unconfigured });
    assert.deepEqual(await readPeople(unconfigured), { version: 2, days: { [day]: { 'codex-run': personId } } });
  });
  await run('mapping buckets follow the process time zone like the ledger filenames', async () => {
    process.env.TZ = 'America/New_York';
    try {
      const root = await fixture();
      await record('local-date', personId, root);
      assert.deepEqual(await readPeople(root), {
        version: 2, days: { [previousFileDay]: { 'local-date': personId } },
      });
      await ledger(root, [usage('local-date', 400000, { ts: '2026-12-08T01:59:00Z' })], previousFileDay);
      await rejectQuota(root, /已用 40 万 tokens/);
    } finally { process.env.TZ = 'Etc/UTC'; }
  });
  await run('the configured time zone determines the start even if midnight is skipped', async () => {
    const timeZone = 'America/Santiago';
    const root = await fixture({ ...defaults, timeZone });
    const date = '2026-09-06';
    const at = new Date(date + 'T05:00:00Z');
    await record('dst', personId, root, at);
    await ledger(root, [
      usage('dst', 900000, { ts: date + 'T03:59:59.999Z' }),
      usage('dst', 400000, { ts: date + 'T04:00:00Z' }),
    ], date);
    await rejectQuota(root, /已用 40 万 tokens/, {}, at, timeZone);
  });
  await run('a repeated midnight starts the configured day at its first occurrence', async () => {
    const timeZone = 'America/Goose_Bay';
    const root = await fixture({ ...defaults, timeZone });
    const date = '2009-11-01';
    const at = new Date(date + 'T05:00:00Z');
    await record('dst-repeat', personId, root, at);
    await ledger(root, [
      usage('dst-repeat', 900000, { ts: date + 'T02:59:59.999Z' }),
      usage('dst-repeat', 400000, { ts: date + 'T03:00:00Z' }),
    ], date);
    await rejectQuota(root, /已用 40 万 tokens/, {}, at, timeZone);
  });
  await run('writing prunes buckets older than the two previous local dates', async () => {
    const root = await fixture();
    await record('expired', personId, root, new Date('2026-12-05T12:00:00Z'));
    await record('two-days-ago', personId, root, new Date('2026-12-06T12:00:00Z'));
    await record('yesterday', otherPerson, root, earlyNow);
    assert.ok(Object.hasOwn((await readPeople(root)).days, '2026-12-05'));
    await record('today', personId, root);
    assert.deepEqual(await readPeople(root), { version: 2, days: {
      '2026-12-06': { 'two-days-ago': personId },
      [previousFileDay]: { yesterday: otherPerson },
      [day]: { today: personId },
    } });
  });
  await run('legacy flat mappings are ignored and replaced on the next write', async () => {
    const root = await fixture();
    await mkdir(join(root, 'usage-quota'));
    const legacy = { 'old-claude': personId, 'old-codex': otherPerson };
    await writeFile(peoplePath(root), JSON.stringify(legacy));
    await ledger(root, [usage('old-claude', 900000)]);
    await check(root);
    assert.deepEqual(await readPeople(root), legacy);
    await ledger(root, [usage('old-claude', 8000000)]);
    await rejectQuota(root, /全站额度/);
    await record('new-claude', personId, root);
    assert.deepEqual(await readPeople(root), { version: 2, days: { [day]: { 'new-claude': personId } } });
  });
  await run('corrupt mappings fail open for reads but still count the site budget', async () => {
    const root = await fixture();
    await mkdir(join(root, 'usage-quota'));
    await writeFile(peoplePath(root), '{bad');
    await ledger(root, [usage('run-x', 1000)]);
    await check(root);
    await ledger(root, [usage('run-x', 8000000)]);
    await rejectQuota(root, /全站额度/);
  });
  const target = { personId: 'person_owner', identityId: 'identity_owner', profile: 'bot-test' };
  const noticeConfig = { ...defaults, personalDenialNotice: target };
  function fakeDelivery({ unavailable = false, wrongOwner = false } = {}) {
    const calls = [];
    const noticeIO = {
      auth: async () => ({ people: [{ id: personId, name: 'Alice' }, { id: otherPerson, name: 'Bob' },
        { id: wrongOwner ? 'person_unrelated' : target.personId, identities: [
          { id: target.identityId, kind: 'feishu', realm: target.profile, subjectId: 'ou_receiver' },
        ] }] }),
      invoke: async (_, argv) => {
        calls.push(argv);
        if (unavailable) throw Error('no receipt');
        const message = { message_id: 'om_received', msg_type: 'text' };
        const response = argv.includes('+messages-send') ? message : { messages: [message] };
        return { stdout: JSON.stringify({ ok: true, ...response }) };
      },
    };
    return { calls, noticeIO };
  }
  const deny = (root, noticeIO, owner = personId, at = now) => assert.rejects(
    enforceUsageQuota({ tool, personId: owner }, { root, now: at, noticeIO }),
    { code: 'USAGE_QUOTA_EXCEEDED', statusCode: 429 });
  await run('only a real personal denial sends a private message, once across concurrent attempts', async () => {
    const root = await fixture(noticeConfig);
    const { calls, noticeIO } = fakeDelivery();
    await record('a', personId, root);
    await record('b', otherPerson, root);
    await ledger(root, [usage('a', 399999)]);
    await enforceUsageQuota({ tool, personId }, { root, now, noticeIO });
    await ledger(root, [usage('a', 400000), usage('b', 400003)]);
    await enforceUsageQuota({ tool, personId, operationGroup: 'background' }, { root, now, noticeIO });
    await enforceUsageQuota({ tool: 'codex', personId }, { root, now, noticeIO });
    assert.equal((await getPersonalUsageQuota(personId, [tool], { root, now })).tokens.remaining, 0);
    assert.equal(calls.length, 0);
    await Promise.all(Array.from({ length: 6 }, () => deny(root, noticeIO)));
    await deny(root, noticeIO);
    assert.equal(calls.length, 2);
    const [send, read] = calls;
    const val = key => send[send.indexOf(key) + 1];
    assert.equal(val('--profile'), target.profile);
    assert.equal(val('--as'), 'bot');
    assert.equal(val('--user-id'), 'ou_receiver');
    assert.ok(!send.includes('--chat-id') && read.includes('+messages-mget'));
    assert.match(val('--text'), /Alice.*拦截。\n2026-12-08 已用 400,000，上限 400,000 Token/);
    await deny(root, noticeIO, otherPerson);
    assert.equal(calls.length, 4);
    assert.ok(calls[2].some(x => x.includes('Bob')));
    await writeConfig(root, { ...noticeConfig, overrides: { [personId]: { perPersonDailyTokens: 500000 } } });
    await enforceUsageQuota({ tool, personId }, { root, now, noticeIO });
    await ledger(root, [usage('a', 500001)]);
    await deny(root, noticeIO);
    assert.equal(calls.length, 6);
    assert.ok(calls[4].some(x => x.includes('500,001，上限 500,000')));
  });
  await run('the gate uses the same Shanghai day for metering and private notice deduplication', async () => {
    const root = await fixture(noticeConfig);
    const { calls, noticeIO } = fakeDelivery();
    await record('night', personId, root, earlyNow);
    await ledger(root, [usage('night', 410000, { ts: earlyNow.toISOString() })], previousFileDay);
    await deny(root, noticeIO, personId, new Date(+earlyNow + 1000));
    await deny(root, noticeIO);
    assert.equal(calls.length, 2);
    const tomorrow = new Date('2026-12-08T16:10:00Z');
    await record('next', personId, root, tomorrow);
    await ledger(root, [usage('next', 410000, { ts: tomorrow.toISOString() })]);
    await deny(root, noticeIO, personId, new Date(+tomorrow + 1000));
    assert.equal(calls.length, 4);
    assert.ok(calls[2].some(x => x.includes('2026-12-09')));
  });
  await run('message override triggers a notice while site-only denial and zero access do not', async () => {
    const root = await fixture({ ...noticeConfig, overrides: { [personId]: { perPersonDailyMessages: 1 },
      [otherPerson]: { perPersonDailyTokens: 0 } } });
    const { calls, noticeIO } = fakeDelivery();
    await ledger(root, [usage('unowned', 8000000)]);
    await deny(root, noticeIO);
    await deny(root, noticeIO, otherPerson);
    assert.equal(calls.length, 0);
    await record('message', personId, root);
    await ledger(root, [usage('message', 1)]);
    await deny(root, noticeIO);
    assert.equal(calls.length, 2);
    assert.ok(calls[0].some(x => x.includes('上限 1 条消息')));
  });
  await run('a mismatched recipient or unconfirmed send cannot bypass the limit or duplicate a DM', async () => {
    const root = await fixture(noticeConfig);
    await record('a', personId, root);
    await ledger(root, [usage('a', 400000)]);
    const mismatch = fakeDelivery({ wrongOwner: true });
    await deny(root, mismatch.noticeIO);
    assert.equal(mismatch.calls.length, 0);
    const failed = fakeDelivery({ unavailable: true });
    await deny(root, failed.noticeIO);
    assert.equal(failed.calls.length, 1);
    const retry = fakeDelivery();
    await deny(root, retry.noticeIO);
    assert.equal(retry.calls.length, 0);
  });
  const M = 1_000_000;
  async function automatic(extra = {}, members = [personId, otherPerson]) {
    const root = await fixture({ ...noticeConfig, perPersonDailyTokens: M, autoRaiseTokens: true, ...extra });
    await mkdir(join(root, 'model-source-sharing'));
    await writeFile(join(root, 'model-source-sharing', tool + '.json'), JSON.stringify({
      id: tool, enabled: true, scope: 'group', memberPersonIds: members, ownerPersonId: null, revision: 1,
    }));
    const { calls, noticeIO } = fakeDelivery();
    const auth = noticeIO.auth;
    noticeIO.auth = async () => {
      const document = await auth();
      for (const p of document.people.slice(0, 2)) {
        p.identities = [{ id: 'identity_' + p.name, kind: 'feishu', realm: target.profile, subjectId: 'ou_' + p.name }];
      }
      return document;
    };
    await record('test', personId, root);
    const options = { root, now, noticeIO };
    const balance = async (at = now) => (await getPersonalUsageQuota(personId, [tool], { root, now: at })).tokens;
    const send = () => calls.filter(c => c.includes('+messages-send'));
    const admit = (id = personId) => enforceUsageQuota({ tool, personId: id }, options);
    const commit = row => reconcileClaudeQuota(row, options);
    return { root, calls, send, balance, noticeIO, admit, commit };
  }
  const param = (args, key) => args[args.indexOf(key) + 1];
  const users = send => send().map(c => param(c, '--user-id'));
  await run('exact thresholds promote persistently and privately, then request owner review once', async () => {
    const { root, send, noticeIO, balance, admit, commit } = await automatic({
      overrides: { [personId]: { perPersonDailyMessages: 100 }, [otherPerson]: { perPersonDailyTokens: 0 } },
    });
    const first = usage('test', M, { ts: new Date(+now - 1).toISOString() });
    await ledger(root, [first]);
    assert.equal((await balance()).limit, M);
    assert.equal(send().length, 0);
    await commit(first); // Reaching the threshold without another submission
    assert.deepEqual(await balance(), { used: M, limit: 2*M, remaining: M });
    assert.deepEqual(users(send), ['ou_Alice', 'ou_receiver']);
    assert.match(param(send()[1], '--text'), /Alice.*100 万.*200 万/);
    const tomorrow = new Date('2026-12-08T16:00:00.000Z');
    assert.deepEqual(await balance(tomorrow), { used: 0, limit: 2*M, remaining: 2*M });
    await ledger(root, [{ ...first, totalTokens: 2*M }]);
    await Promise.all([admit(), admit(), commit(first), commit()]);
    assert.deepEqual(users(send), ['ou_Alice', 'ou_receiver', 'ou_Alice', 'ou_receiver']);
    assert.deepEqual((await loadQuotaConfig(root)).overrides, {
      [personId]: { perPersonDailyTokens: 3*M, perPersonDailyMessages: 100 },
      [otherPerson]: { perPersonDailyTokens: 0 },
    });
    await ledger(root, [{ ...first, totalTokens: 3*M }]);
    await Promise.all([commit(first), deny(root, noticeIO), deny(root, noticeIO)]);
    await commit();
    assert.deepEqual(users(send).slice(4), ['ou_receiver']);
    assert.match(param(send()[4], '--text'), /Alice.*确认[\s\S]*400 万/);
    assert.ok(send().every(c => param(c, '--profile') === target.profile && !c.includes('--chat-id')));
    assert.deepEqual(await balance(tomorrow), { used: 0, limit: 3*M, remaining: 3*M });
    await enforceUsageQuota({ tool, personId }, { root, now: tomorrow, noticeIO });
    assert.equal(send().length, 5);
  });
  await run('an overshoot grants at most 3M and only the owner gets the separate review', async () => {
    const { root, send, balance, noticeIO, commit } = await automatic();
    await ledger(root, [usage('test', 3*M + 1)]);
    await commit();
    await deny(root, noticeIO);
    assert.equal((await balance()).limit, 3*M);
    assert.deepEqual(users(send), ['ou_Alice', 'ou_receiver', 'ou_receiver']);
    assert.match(param(send()[0], '--text'), /100 万.*300 万.*需确认/);
    assert.match(param(send()[2], '--text'), /3,000,001/);
  });
  await run('simultaneous grants keep both users and ignore background, unbound and other tools', async () => {
    const { root, send, admit, commit } = await automatic();
    await record('other', otherPerson, root);
    const ignored = [usage('test', M, { operationGroup: 'background' }), usage('test', M, { tool: 'codex' }), usage('unknown', M)];
    await ledger(root, ignored);
    await commit();
    assert.equal(send().length, 0);
    await ledger(root, [...ignored, usage('other', 2*M), usage('test', M)]);
    await Promise.all([admit(), admit(otherPerson), commit()]);
    assert.deepEqual((await loadQuotaConfig(root)).overrides, {
      [personId]: { perPersonDailyTokens: 2*M }, [otherPerson]: { perPersonDailyTokens: 3*M },
    });
    assert.deepEqual(users(send).sort(), ['ou_Alice', 'ou_Bob', 'ou_receiver', 'ou_receiver']);
  });
  await run('no promotion when opted out, removed, blocked, nonstandard or owner', async () => {
    for (const [extra, members] of [[{ autoRaiseTokens: false }], [{}, [otherPerson]],
      [{ perPersonDailyTokens: 0 }], [{ perPersonDailyTokens: 500000 }], [{}, [target.personId, personId]]]) {
      const { root, send, commit } = await automatic(extra, members);
      if (members?.includes(target.personId)) await record('test', target.personId, root);
      await ledger(root, [usage('test', M)]);
      await commit();
      assert.deepEqual((await loadQuotaConfig(root)).overrides, {});
      assert.equal(send().length, 0);
    }
  });
  await run('a manual higher quota needs fresh approval when exhausted and never increases itself', async () => {
    const { root, send, commit, balance, noticeIO } = await automatic({ overrides: { [personId]: { perPersonDailyTokens: 4*M } } });
    await ledger(root, [usage('test', 4*M)]);
    await commit();
    await deny(root, noticeIO);
    assert.deepEqual(users(send), ['ou_receiver']);
    assert.match(param(send()[0], '--text'), /500 万/);
    assert.equal((await balance()).limit, 4*M);
  });
  await run('site and explicit message limits still apply after a token grant', async () => {
    for (const extra of [{ totalDailyTokens: M }, { perPersonDailyMessages: 1 }]) {
      const { root, noticeIO, balance } = await automatic(extra);
      await ledger(root, [usage('test', M)]);
      await deny(root, noticeIO);
      assert.equal((await balance()).limit, 2*M);
    }
  });
  await run('recover a failed member readback without another send or increase', async () => {
    const { root, noticeIO, send, balance, commit, calls } = await automatic();
    const invoke = noticeIO.invoke;
    noticeIO.invoke = async (...args) => {
      const result = await invoke(...args);
      if (calls.length === 2) throw Error('readback unavailable');
      return result;
    };
    await ledger(root, [usage('test', M)]);
    await commit();
    assert.equal((await balance()).limit, 2*M);
    assert.match(param(send()[1], '--text'), /未确认送达/);
    await commit();
    await commit();
    assert.deepEqual(users(send), ['ou_Alice', 'ou_receiver']);
    assert.equal(calls.length, 5);
    const event = (await loadQuotaConfig(root)).autoRaiseEvents[0];
    const state = JSON.parse(await readFile(join(root, 'usage-quota', 'changes', 'auto-' + event.id + '.json')));
    assert.equal(state.memberReceipt.status, 'confirmed');
    assert.equal(state.ownerReceipt.status, 'confirmed');
  });
  console.log(`usage-quota-gate: ${cases} cases passed`);
} finally {
  mock.timers.reset();
  await rm(tempHome, { recursive: true, force: true });
}
