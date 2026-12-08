import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { planScheduleLifecycleMigration } from '../scripts/plan-schedule-lifecycle-migration.mjs';

test('plans only selected active rows with a verified person and preserves bounded limits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'schedule-migration-'));
  try {
    const row = (hex, patch = {}) => ({
      id: 'sch_' + hex.repeat(24), enabled: true, status: 'active', title: 'Fixture',
      text: 'do not project', gate: { source: 'do not project' }, createdByIdentityId: 'identity_alice', ...patch,
    });
    const fixtureTime = Date.parse('2026-12-08T00:00:00Z');
    const rows = [
      row('a', { lifetime: { mode: 'bounded', maxChecks: 4, endsAt: '2026-12-10T00:00:00Z' } }),
      row('b', { createdByIdentityId: 'identity_system' }),
      row('c', { title: 'protected title' }),
      row('d', { title: 'outside cohort title' }),
      row('e', { enabled: false, status: 'cancelled' }),
      row('f'),
    ];
    const schedules = join(root, 'chat-recurring-schedules.json');
    const before = JSON.stringify(rows);
    await writeFile(schedules, before);
    await writeFile(join(root, 'auth.json'), JSON.stringify({ privateKey: 'private fixture', people: [
      { id: 'person_alice', name: 'Alice', identities: [{ id: 'identity_alice', subjectId: 'private fixture' }] },
    ] }));
    const cohort = [
      { id: rows[0].id, disposition: 'bounded_wait', agentWake: 'gate_match' },
      { id: rows[1].id, disposition: 'pending_owner' },
      { id: rows[2].id, disposition: 'restricted' },
      { id: rows[4].id, disposition: 'periodic_output', agentWake: 'cadence' },
      { id: rows[5].id, disposition: 'periodic_output', agentWake: 'cadence' },
    ];
    const result = await planScheduleLifecycleMigration({ root, cohort, now: fixtureTime });
    const [bounded, pending, restricted, outside, periodic, inactive] = result.plan;
    assert.deepEqual(bounded.owner, { id: 'person_alice', name: 'Alice' });
    assert.deepEqual(bounded.lifetime, rows[0].lifetime);
    assert.equal(pending.owner, null);
    assert.equal(restricted.state, 'restricted');
    assert.equal(outside.state, 'outside_cohort');
    assert.equal(inactive.state, 'not_active_at_snapshot');
    assert.equal(periodic.lifecycle.reviewDays, 14);
    assert.equal(periodic.renewal.startedAt, result.at);
    assert.doesNotMatch(JSON.stringify(result), /do not project|protected title|outside cohort title|private fixture/);
    assert.equal(await readFile(schedules, 'utf8'), before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
