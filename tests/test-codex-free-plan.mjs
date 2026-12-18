import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const root = await mkdtemp(join(tmpdir(), 'codex-free-plan-'));
setIsolatedTestHome(root);
const { CodexAccounts } = await import('../lib/codex-accounts.mjs');
const { readCodexSubscriptionIdentity } = await import('../lib/codex-account-ownership.mjs');
const home = join(root, 'default');
const pool = new CodexAccounts({ root: join(root, 'accounts'), defaultHome: home,
  queryLiveUsage: async () => { throw new Error('quota unavailable'); } });
const quota = { status: 'ready', buckets: [{ id: 'codex', primary: { remainingPercent: 80 } }] };
const login = async (plan, workspace = 'original') => {
  const claims = { sub: 'test-user', 'https://api.openai.com/auth': {
    chatgpt_account_id: workspace, chatgpt_plan_type: plan,
  } };
  await writeFile(join(home, 'auth.json'), JSON.stringify({ tokens: {
    account_id: workspace, id_token: `test.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.test`,
  } }));
};
const allFree = error => error.code === 'CODEX_NO_AVAILABLE_ACCOUNT'
  && error.routingReasons.free_plan > 0 && /暂无可用的付费.*Free/.test(error.message);
let held;
try {
  const backup = await pool.add('Backup');
  const alias = await pool.add('Duplicate');
  await login('prolite');
  const { identityId } = await readCodexSubscriptionIdentity(home);
  await pool.mutate(data => {
    for (const entry of data.accounts) {
      entry.account = { type: 'chatgpt', planType: 'prolite' };
      entry.identityId = entry.id === backup.id ? 'backup' : identityId;
      entry.priority = entry.id === backup.id ? 5 : 1;
    }
  });
  held = await pool.acquireForRun({ sessionId: 'existing', runId: 'run_1234567890abcdef12345678' });
  assert.equal(held.id, 'default');
  await login('free', 'different');
  assert.equal((await pool.refresh('default', 'fixture')).account.planType, 'prolite');
  await login('free');
  const auth = await readFile(join(home, 'auth.json'), 'utf8');
  assert.equal((await pool.refresh('default', 'fixture')).account.planType, 'free');
  const legacy = await pool.list();
  assert.equal(legacy.skipFreePlan, false);
  assert.equal(legacy.accounts.find(entry => entry.id === 'default').routingEnabled, true);
  await pool.policy(undefined, undefined, undefined, true);
  assert.equal(await pool.inUse(await pool.account('default')), true);
  assert.equal(await readFile(join(home, 'auth.json'), 'utf8'), auth);
  const listed = await pool.list();
  for (const entry of listed.accounts.filter(entry => entry.identityId === identityId)) {
    assert.equal(entry.routingState, 'free_plan');
    assert.equal(entry.routingEnabled, false);
  }
  assert.deepEqual(listed.disabledAccountIds, []);
  assert.equal(listed.skipFreePlan, true);
  const continued = await pool.acquireForRun({ sessionId: 'existing' });
  assert.equal(continued.id, backup.id);
  await continued.lease.release();
  await pool.observeUsage(backup.id, { ...quota, planType: ' Free ' });
  await assert.rejects(pool.acquireForRun(), allFree);
  await pool.observeUsage(backup.id, { ...quota, planType: 'unknown' });
  await assert.rejects(pool.acquireForRun(), allFree);
  await pool.setRoutingEnabled(backup.id, false);
  await pool.observeUsage(backup.id, { ...quota, planType: 'promax' });
  await assert.rejects(pool.acquireForRun(), allFree);
  await pool.observeUsage(alias.id, { ...quota, planType: 'free' });
  await pool.remove(alias.id);
  await login('pro');
  pool.queryLiveUsage = async () => ({ ...quota, planType: 'pro' });
  await pool.refresh('default', 'fixture');
  const restored = await pool.acquireForRun({ sessionId: 'existing' });
  assert.equal(restored.id, 'default');
  await restored.lease.release();
  assert.equal((await pool.list()).accounts.find(entry => entry.id === backup.id).routingEnabled, false);
  const previous = (await pool.account('default')).usage;
  await pool.observeUsage('default', { status: 'unavailable', buckets: [], planType: 'free' });
  assert.deepEqual((await pool.account('default')).usage, previous);
  await assert.rejects(pool.acquireForRun(), allFree);
  await held.lease.release();
  held = null;
  const idlePlan = async planType => {
    pool.query = async () => ({ account: { type: 'chatgpt', planType }, usage: quota, checkedAt: new Date().toISOString() });
    return (await pool.refresh('default', 'fixture')).account.planType;
  };
  assert.equal(await idlePlan('unknown'), 'free');
  assert.equal(await idlePlan('prolite'), 'prolite');
  assert.equal((await pool.list()).accounts.find(entry => entry.id === 'default').routingState, 'ready');
  console.log('Shared Free plan: busy downgrade, identity, aliases, migration, exhaustion-independent pause and paid recovery passed');
} finally {
  await held?.lease.release();
  await rm(root, { recursive: true, force: true });
}
