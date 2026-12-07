import { loadAuthDocument, findPerson } from '../../lib/auth-config.mjs';
import { refreshRuntimeHrPolicy } from '../../lib/hr-policy.mjs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { CONFIG_DIR } from '../../lib/config.mjs';
import { canonicalJson, createRecordStore, readRecord } from '../../lib/durable-records.mjs';
import { normalizeConversationTarget, sameConversationScope } from '../../lib/conversation-target.mjs';
import { requests } from '../../chat/requests.mjs';
import { getSummaryFeishuResources } from './inbound-envelope.mjs';
import { feishuAccessRole } from './restricted-access.mjs';
import { authorizeAutomationDelivery } from './automation-delivery-access.mjs';

const key = id => createHash('sha256').update(id).digest('hex').slice(0, 24);
const storeFor = runtime => runtime.roleDeliveryContexts ||= createRecordStore(
  join(runtime.config.storageDir, 'role-delivery-contexts'));

// The generic outbox stores addresses, not provider identity or query text.
// Keep authorization at the connector that authenticated the original event.
export async function recordRoleDeliveryContext(runtime, summary, { responseId, sessionId = 'outbound', target = summary }) {
  if (runtime.config.accessPolicy?.mode !== 'roles') return;
  const role = feishuAccessRole(runtime.config.accessPolicy, summary);
  if (!['hr', 'collaborator', 'interviewer', 'recruiting_intern'].includes(role) || !responseId || !summary.messageId
      || (['interviewer', 'recruiting_intern'].includes(role) && sessionId !== 'outbound')) throw new Error('Invalid role delivery context');
  const context = { responseId, sessionId, sourceRouteId: runtime.config.sourceRouteId || 'default',
    target: normalizeConversationTarget(target), summary: {
      appId: summary.appId, tenantKey: summary.tenantKey, sender: {
        openId: summary.sender.openId, senderType: summary.sender.senderType, tenantKey: summary.sender.tenantKey },
      eventType: summary.eventType, messageType: summary.messageType, messageId: summary.messageId,
      messageText: summary.messageText, chatId: summary.chatId, chatType: summary.chatType,
      ...(summary.hrRecruitingWorkflow ? {hrRecruitingWorkflow:true} : {}),
      ...(getSummaryFeishuResources(summary).length ? {resources:getSummaryFeishuResources(summary)} : {}),
    } };
  await storeFor(runtime).mutate(key(responseId), existing => {
    if (existing) {
      const { schema, key: recordKey, revision, ...saved } = existing;
      if (canonicalJson(saved) !== canonicalJson(context)) throw new Error('Role delivery context conflict');
      return existing;
    }
    return context;
  });
}

export async function authorizeRoleDelivery(runtime, delivery) {
  if (!delivery.responseId) return null;
  const context = await storeFor(runtime).get(key(delivery.responseId));
  if (!context) return delivery.automationControl
    ? authorizePrivateAutomationCard(runtime, delivery)
    : authorizeAutomationDelivery(runtime, delivery);
  if (context.responseId !== delivery.responseId || context.sessionId !== delivery.sessionId
      || context.sourceRouteId !== delivery.sourceRouteId) return null;
  const plan = target => ({ connector: 'feishu', sourceRouteId: context.sourceRouteId, target });
  if (!sameConversationScope(plan(context.target), plan(delivery.target))
      || context.target.tenantKey !== delivery.target?.tenantKey) return null;
  if (runtime.config.accessPolicy?.roles?.hrPolicy) await refreshRuntimeHrPolicy();
  const role = feishuAccessRole(runtime.config.accessPolicy, context.summary);
  if (runtime.config.appId !== context.summary.appId) return null;
  if (['hr', 'collaborator'].includes(role)) return { role, summary: context.summary };
  if (!['interviewer', 'recruiting_intern'].includes(role) || delivery.sessionId !== 'outbound' || delivery.attachment
      || delivery.kind !== 'content'
      || canonicalJson(context.target) !== canonicalJson(normalizeConversationTarget(delivery.target))) return null;
  return { role, summary: context.summary };
}

async function authorizePrivateAutomationCard(runtime, delivery) {
  const control = delivery.automationControl;
  if (delivery.kind !== 'content' || delivery.attachment || delivery.memoryReview || delivery.processingState
      || delivery.connector !== 'feishu'
      || delivery.sourceRouteId !== runtime.config.sourceRouteId
      || !['p2p', 'private'].includes(delivery.target?.chatType)
      || !/^[a-f0-9]{24}$/.test(control.key)
      || !['source', 'entry', 'renewal'].includes(control.surface)) return null;
  const record = await readRecord(join(CONFIG_DIR, 'automation-confirmations', `${control.key}.json`));
  if (record?.sourcePlan?.connector !== 'feishu' || record.sourcePlan.sourceRouteId !== delivery.sourceRouteId
      || !['p2p', 'private'].includes(record.sourcePlan.target?.chatType)
      || !record.ownerOpenId || delivery.target.tenantKey !== record.sourcePlan.target.tenantKey) return null;
  const entry = control.surface === 'entry';
  const renewal = control.surface === 'renewal';
  const backup = renewal && control.audience === 'backup';
  const backupId = backup && record.definition?.lifecycle?.backupOwner;
  const backupIdentities = backupId ? findPerson(await loadAuthDocument({ persistMigration: false }), backupId)?.identities
    ?.filter(i => i.kind === 'feishu' && i.realm === delivery.sourceRouteId && i.subjectId) : null;
  if (backup && backupIdentities?.length !== 1) return null;
  const target = renewal ? { chatType: 'p2p', tenantKey: record.sourcePlan.target.tenantKey,
    privateOpenId: backup ? backupIdentities[0].subjectId : record.ownerOpenId } : (entry ? record.entryPlan : record.sourcePlan)?.target;
  if (!target || entry && !record.confirmedAt
      || delivery.sessionId !== (entry || renewal ? record.executionSessionId : record.sourceSessionId)
      || canonicalJson(renewal ? target : normalizeConversationTarget(target)) !== canonicalJson(delivery.target)) return null;
  const request = await requests.byResponse(delivery.sessionId, delivery.responseId);
  const saved = request?.deliveries?.find(part => part.id === delivery.id);
  if (!request?.options?.deliveryOnly || saved?.kind !== 'content'
      || canonicalJson(saved.automationControl) !== canonicalJson(control)
      || canonicalJson(saved.target) !== canonicalJson(delivery.target)) return null;
  const original = await requests.byRequest(record.sourceSessionId, record.sourceRequestId);
  const source = original?.options?.sourceContext;
  if (original?.options?.feishuConnectorAuthenticated !== true || original.options.internalOperation
      || original.options.deliveryOnly
      || original.options.viewPersonId !== record.personId || original.options.initiatedByIdentityId !== record.identityId
      || source?.connector !== 'feishu' || source.sourceRouteId !== delivery.sourceRouteId
      || source.chatId !== record.sourcePlan.target.chatId || source.tenantKey !== delivery.target.tenantKey
      || source.sender?.openId !== record.ownerOpenId || source.sender?.senderType !== 'user') return null;
  const policy = runtime.config.accessPolicy;
  if (policy.roles.hrPolicy) await refreshRuntimeHrPolicy();
  const summary = { ...source, appId: runtime.config.appId,
    sender: { ...source.sender, tenantKey: source.tenantKey } };
  const role = feishuAccessRole(policy, summary);
  if (backup && feishuAccessRole(policy, { ...summary, sender: { ...summary.sender, openId: target.privateOpenId } }) !== role) return null;
  return ['hr', 'collaborator'].includes(role) ? { role, summary: {} } : null;
}
