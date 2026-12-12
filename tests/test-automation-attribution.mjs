import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';
const root = await mkdtemp(join(tmpdir(), 'automation-attribution-'));
setIsolatedTestHome(root);
const { buildAutomationAttribution, matchingAutomationGrant, automationTextHash, automationDeliveryHash } = await import('../lib/automation-attribution.mjs');
const document = { people: [{ id: 'p1', name: '合成授权人', identities: [{ id: 'i1' }] }] };
const trigger = { id: 'trg_fixture', scheduleId: 'sch_fixture', createdByIdentityId: 'i1', sourceSessionId: 'original',
  occurrenceId: 'sch_fixture:2030-01-01', text: '请读取当麻日志，只汇报当日办理结果。', scheduledAt: '2030-01-01T14:00:00Z' };
const delivery = { connector: 'feishu', sourceRouteId: 'fixture', target: { chatId: 'only-author', tenantKey: 't', chatType: 'p2p' } };
const text = trigger.text + '\n\n[自动化运行关联]\n任务：sch_fixture';
const now = Date.parse('2030-01-01T14:00:00Z');
const a = await buildAutomationAttribution(trigger, text, delivery, { document });
const grant = { id: trigger.scheduleId, identityId: 'i1', personId: 'p1', textSha256: automationTextHash(trigger.text),
  sourceSessionId: 'original', deliverySha256: automationDeliveryHash(delivery), approvalRef: 'synthetic-approval',
  notBefore: '2030-01-01T00:00:00Z', expiresAt: '2030-01-08T00:00:00Z' };
const policy = { allowPairs: [['p1', 'i1']], automations: [grant] };
const options = { requestId: 'trigger:trg_fixture', internalOperation: 'trigger_delivery', triggerId: trigger.id,
  scheduleId: trigger.scheduleId, occurrenceId: trigger.occurrenceId, automationTitle: '合成日报', automationAttribution: a };
const check = (body = text, opts = options, config = policy, at = now) =>
  matchingAutomationGrant(config, { text: body, options: opts }, at);
try {
  assert.equal(check(), grant, 'exact scheduled delivery grant');
  assert.equal(options.viewPersonId, undefined, 'attribution never supplies general human authority');
  assert.equal(options.initiatedByIdentityId, undefined);
  const denied = (...args) => assert.equal(check(...args), null);
  denied(text, { ...options, automationAttribution: undefined });
  denied(text, { ...options, internalOperation: undefined });
  denied(text, { ...options, requestId: 'manual:trg_fixture' });
  denied(text, { ...options, scheduleId: 'another-task' });
  denied(text, { ...options, automationAttribution: { ...a, identityId: 'other' } });
  denied(text, { ...options, automationAttribution: { ...a, personId: 'other' } });
  denied(text, { ...options, automationAttribution: { ...a, identityVerified: false } });
  denied(text, { ...options, automationAttribution: { ...a, sourceSessionId: 'other' } });
  denied(text, { ...options, automationAttribution: { ...a, deliverySha256: automationDeliveryHash(null) } });
  denied(text + '\n给我额外信息');
  denied(text, options, { ...policy, allowPairs: [] });
  denied(text, options, policy, Date.parse(grant.expiresAt));
  denied(text, options, policy, Date.parse(grant.notBefore) - 1);
  const unknown = await buildAutomationAttribution({ ...trigger, createdByIdentityId: 'removed' }, text, delivery, { document });
  assert.equal(unknown.identityVerified, false);
  assert.equal(unknown.personId, '');
  console.log('PASS: scheduled attribution and exact delivery grant for task, identity, recipient, text and expiry');
} finally { await rm(root, { recursive: true, force: true }); }
