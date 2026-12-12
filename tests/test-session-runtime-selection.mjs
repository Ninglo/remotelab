import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const home = await mkdtemp(join(tmpdir(), 'remotelab-session-runtime-'));
setIsolatedTestHome(home);
process.env.REMOTELAB_PUBLIC_BASE_URL = 'https://remote.example.test';
try {
  const { resolveSessionRuntimeSelection } = await import('../chat/session-runtime-selection.mjs');
  const defaults = { tool: 'codex', model: 'gpt-6-sol', effort: 'low', thinking: false };
  const active = { ...defaults, effort: 'xhigh' };
  const laterDefaults = { ...defaults, model: 'gpt-6.1-sol' };
  assert.deepEqual(await resolveSessionRuntimeSelection(laterDefaults, {}, active), active,
    'ordinary input inherits the actual active Harness snapshot even when Session preferences changed');
  assert.deepEqual(await resolveSessionRuntimeSelection(laterDefaults, {
    ...laterDefaults, runtimeSelectionScope: 'auto', sourceContext: { connector: 'feishu' },
  }, active), active, 'connector default snapshots cannot switch an active Harness');
  assert.deepEqual(await resolveSessionRuntimeSelection(laterDefaults, { model: 'gpt-6-astra', effort: 'xhigh' }, active),
    { ...laterDefaults, model: 'gpt-6-astra', effort: 'xhigh' }, 'explicit model changes still resolve for the busy guard');
  assert.deepEqual(await resolveSessionRuntimeSelection(laterDefaults, { freshThread: true }, active), laterDefaults,
    'a requested fresh thread does not inherit active execution settings');
  const autoDefault = await resolveSessionRuntimeSelection({ tool: 'codex' });
  assert.deepEqual(
    { tool: autoDefault.tool, model: autoDefault.model, effort: autoDefault.effort, thinking: autoDefault.thinking },
    { tool: 'codex', model: 'gpt-6.3-astra', effort: 'xhigh', thinking: false },
    'an incomplete new Codex Session starts from Auto and safely falls back to quality',
  );
  assert.equal(autoDefault.autoRoutingReceipt.status, 'fallback');
  assert.deepEqual(await resolveSessionRuntimeSelection({ tool: 'codex' }, { model: 'gpt-5.6-sol', effort: 'xhigh' }), {
    ...defaults, model: 'gpt-5.6-sol', effort: 'xhigh',
  });
  assert.deepEqual(await resolveSessionRuntimeSelection({ ...defaults, effort: 'ultra' }), { ...defaults, effort: 'ultra' });
  assert.deepEqual(
    await resolveSessionRuntimeSelection({ tool: 'codex', model: 'gpt-6-astra', effort: 'ultra' }),
    { ...defaults, model: 'gpt-6-astra', effort: 'ultra' },
    'explicit Astra Session snapshots should remain on Astra',
  );
  assert.deepEqual(
    await resolveSessionRuntimeSelection({ tool: 'pi', model: 'openai-codex/gpt-6-astra', effort: 'max' }),
    { tool: 'pi', model: 'openai-codex/gpt-6-astra', effort: 'max', thinking: false },
    'explicit Astra Pi snapshots should keep the Codex subscription route',
  );
  const switchedToCodex = await resolveSessionRuntimeSelection(
    { tool: 'claude', model: 'opus', effort: 'high' },
    { tool: 'codex' },
  );
  assert.deepEqual(
    { tool: switchedToCodex.tool, model: switchedToCodex.model, effort: switchedToCodex.effort },
    { tool: 'codex', model: 'gpt-6.3-astra', effort: 'xhigh' },
    'switching to Codex without a concrete model starts from Auto',
  );
  assert.equal((await resolveSessionRuntimeSelection({ ...defaults, effort: 'ultra' }, { model: 'gpt-5.6-luna' })).effort, 'medium', 'a different model resolves its own default effort');
  assert.equal((await resolveSessionRuntimeSelection({ tool: 'unlisted-tool' })).model, '', 'unknown runtime defaults remain explicitly unresolved');
  const migratedAuto = await resolveSessionRuntimeSelection({ tool: 'micro-agent' });
  assert.deepEqual(
    { tool: migratedAuto.tool, model: migratedAuto.model, effort: migratedAuto.effort },
    { tool: 'codex', model: 'gpt-6.3-astra', effort: 'xhigh' },
  );
  const previousFetch = globalThis.fetch;
  process.env.TYPESAFE_API_KEY = 'private-test-key';
  try {
    let routingCalls = 0;
    globalThis.fetch = async () => {
      routingCalls += 1;
      return {
        ok: true,
        json: async () => ({
          model: 'jev-test',
          answers: {
            service_tier: { choice: 'economy', confidence: 0.9, probabilities: { quick: 0, sota: 0, quality: 0.02, balanced: 0.03, economy: 0.95 } },
          },
        }),
      };
    };
    const auto = await resolveSessionRuntimeSelection(
      { tool: 'codex', model: 'auto' },
      { autoRoutingText: 'Read package.json and return the version.' },
    );
    assert.deepEqual(
      { tool: auto.tool, model: auto.model, effort: auto.effort },
      { tool: 'codex', model: 'gpt-6-luna', effort: 'low' },
    );
    assert.equal(auto.autoRoutingReceipt.status, 'routed');
    const followUp = await resolveSessionRuntimeSelection(
      { ...auto, autoRouting: auto.autoRoutingReceipt },
      { autoRoutingText: 'A later message with a very different task.' },
    );
    assert.deepEqual(
      { tool: followUp.tool, model: followUp.model, effort: followUp.effort },
      { tool: auto.tool, model: auto.model, effort: auto.effort },
      'later messages keep the concrete first-turn selection',
    );
    assert.equal(routingCalls, 1, 'the router runs only for the initial Auto selection');
    assert.deepEqual(await resolveSessionRuntimeSelection({ tool: 'codex', model: 'auto' },
      { autoRoutingText: 'An ordinary follow-up during execution.' }, active), active);
    assert.equal(routingCalls, 1, 'active follow-ups never invoke Auto again');
    const scheduledPi = await resolveSessionRuntimeSelection({ ...defaults, feishuRuntimeSelection: defaults }, {
      tool: 'pi', model: 'auto', effort: '', internalOperation: 'trigger_delivery',
      sourceDelivery: { connector: 'feishu' }, autoRoutingText: 'Run the scheduled check.',
    });
    assert.deepEqual(scheduledPi.autoRoutingReceipt.route, {
      tool: 'pi', model: 'openai-codex/gpt-6-luna', effort: 'low',
    }, 'scheduled Pi Auto preserves model routing, with a receipt for the actual Harness');
    assert.equal(scheduledPi.tool, 'pi');
    assert.equal(routingCalls, 2, 'Pi uses the same Auto selector');
  } finally {
    globalThis.fetch = previousFetch;
    delete process.env.TYPESAFE_API_KEY;
  }
  assert.deepEqual(
    await resolveSessionRuntimeSelection(
      { executionProfile: 'quick', tool: 'claude', model: 'opus', effort: 'high', thinking: true },
      { tool: 'pi', model: 'provider/model', effort: 'max', thinking: true },
    ),
    { tool: 'codex', model: 'gpt-6.3-astra', effort: 'low', thinking: false },
    'Quick Sessions ignore every per-message and persisted runtime override',
  );
  const pinned = { tool: 'codex', model: 'gpt-5.6-sol', effort: 'high', thinking: false };
  const session = { ...defaults, feishuRuntimeSelection: pinned };
  const inherited = { tool: 'claude', model: 'opus', effort: '', sourceContext: { connector: 'feishu' } };
  assert.deepEqual(await resolveSessionRuntimeSelection(session, inherited), pinned,
    'a Session snapshot wins over later connector defaults');
  assert.deepEqual(await resolveSessionRuntimeSelection(session, { ...defaults, sourceContext: { connector: 'wechat' } }), pinned,
    'the Session snapshot applies to every connector surface');
  assert.deepEqual(await resolveSessionRuntimeSelection(session, defaults), defaults,
    'Web UI requests can still make their own explicit selection');
  const { updateJevRoutingSettings } = await import('../lib/jev-auto-router.mjs');
  const { buildSessionEntryDeliveries } = await import('../chat/session-entry-notification.mjs');
  const legacySol = { tool: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh' };
  const oldAuto = { ...legacySol, id: 'legacy-group', sourceId: 'feishu', runtimeTier: 'quality',
    autoRouting: { provider: 'typesafe', status: 'routed', decision: { tier: 'quality' }, route: legacySol } };
  const groupInput = { ...legacySol, runtimeSelectionScope: 'auto',
    sourceContext: { connector: 'feishu', chatType: 'group', conversationKind: 'main' } };
  const updated = await resolveSessionRuntimeSelection(oldAuto, groupInput);
  assert.deepEqual(updated.autoRoutingReceipt.route, { ...legacySol, model: 'gpt-6.3-astra' });
  assert.ok(updated.autoRoutingReceipt.profileRefreshedAt);
  const [{ text: rendered }] = buildSessionEntryDeliveries(oldAuto, { userMessageCount: 0 },
    { ...updated, sourceDelivery: { connector: 'feishu', target: { chatId: 'group' } } });
  assert.match(rendered, /模型：gpt-6\.3-astra · 思考强度：xhigh/);
  assert.doesNotMatch(rendered, /gpt-6\.1-sol/);
  assert.equal(oldAuto.autoRouting.route.model, 'gpt-6.1-sol', 'admission never rewrites prior receipts');
  const topicInput = { ...groupInput, sourceContext: { ...groupInput.sourceContext, conversationKind: 'topic' } };
  const fallbackReceipt = { provider: 'typesafe', status: 'fallback', route: legacySol };
  assert.equal((await resolveSessionRuntimeSelection({ ...oldAuto, autoRouting: fallbackReceipt }, topicInput)).model, 'gpt-6.3-astra');
  assert.equal((await resolveSessionRuntimeSelection(oldAuto, groupInput, legacySol)).model, 'gpt-6.1-sol', 'active Runs keep their original snapshot');
  for (const saved of [legacySol, { ...oldAuto, feishuRuntimeSelection: legacySol },
    { ...oldAuto, autoRouting: { ...oldAuto.autoRouting, experiment: { arm: 'variant' } } }]) {
    assert.equal((await resolveSessionRuntimeSelection(saved, groupInput)).model, legacySol.model,
      'concrete manual selections and experiment variants are not defaults');
  }
  for (const input of [{ ...groupInput, sourceContext: { connector: 'feishu', chatType: 'p2p' } },
    { ...groupInput, recordUserMessage: false }, { ...groupInput, internalOperation: 'trigger_delivery' }]) {
    assert.equal((await resolveSessionRuntimeSelection(oldAuto, input)).model, legacySol.model,
      'private chat and background requests retain their runtime rules');
  }
  await updateJevRoutingSettings({ tiers: { quality: { model: 'gpt-6.2-astra', effort: 'high' } } });
  const latest = await resolveSessionRuntimeSelection({ ...updated, autoRouting: updated.autoRoutingReceipt }, groupInput);
  assert.deepEqual(latest.autoRoutingReceipt.route, { tool: 'codex', model: 'gpt-6.2-astra', effort: 'high' },
    'model/effort upgrades follow the configured tier, not a hard-coded release pair');
  const qualified = { model: 'openai-codex/gpt-6.2-astra', effort: 'medium', thinking: false };
  assert.deepEqual(await resolveSessionRuntimeSelection({ tool: 'codex', ...qualified }),
    { tool: 'codex', ...qualified, model: 'gpt-6.2-astra' }, 'saved mixed profiles preserve the chosen model in native Codex');
  assert.deepEqual(await resolveSessionRuntimeSelection({ tool: 'pi', ...qualified }),
    { tool: 'pi', ...qualified }, 'Pi must retain its provider route');
  const scheduledProfile = { tool: 'pi', model: 'openai-codex/gpt-6.1-sol', effort: 'medium', thinking: false };
  assert.deepEqual(await resolveSessionRuntimeSelection(session, { ...scheduledProfile,
    internalOperation: 'trigger_delivery', sourceDelivery: { connector: 'feishu' },
  }, active), scheduledProfile, 'fixed-session scheduling uses the task runtime, not the Feishu delivery source snapshot');
  assert.equal((await resolveSessionRuntimeSelection({ ...session, feishuRuntimeSelection: null }, inherited)).tool, 'codex',
    'clearing the legacy field does not change the generic Session snapshot');
  assert.deepEqual(await resolveSessionRuntimeSelection(session, { ...inherited, sourceContext: undefined, sourceDelivery: { connector: 'feishu' } }), pinned);
  assert.deepEqual(
    await resolveSessionRuntimeSelection(pinned, { sourceContext: { connector: 'feishu' } }),
    pinned,
    'the generic Session runtime snapshot applies to Feishu without a connector-specific override',
  );
  assert.deepEqual(
    await resolveSessionRuntimeSelection(pinned, { sourceContext: { connector: 'wechat' } }),
    pinned,
    'the generic Session runtime snapshot applies consistently to every connector',
  );
  assert.deepEqual(
    await resolveSessionRuntimeSelection({ ...defaults, feishuRuntimeSelection: pinned }, { sourceContext: { connector: 'wechat' } }),
    pinned,
    'legacy connector snapshots are treated as Session snapshots during migration',
  );
  const noEffort = { tool: 'unlisted-tool', model: 'plain', effort: '', thinking: false };
  assert.deepEqual(await resolveSessionRuntimeSelection({ ...noEffort, effort: 'high', feishuRuntimeSelection: noEffort }, inherited), noEffort,
    'an explicit empty effort must not inherit the last running model effort');
  console.log('test-session-runtime-selection: ok');
} finally {
  await rm(home, { recursive: true, force: true });
}
