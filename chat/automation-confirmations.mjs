import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { CONFIG_DIR } from '../lib/config.mjs';
import { canonicalJson, readRecord, writeDurableJson, createRecordStore } from '../lib/durable-records.mjs';
import { loadAuthDocument, findIdentity, findPerson } from '../lib/auth-config.mjs';
import { createKeyedTaskQueue } from './fs-utils.mjs';
import { requests } from './requests.mjs';
import { createSession, getSession, appendAssistantMessage } from './session-manager.mjs';
import { findSessionByExternalTriggerId, findSessionMeta, loadSessionsMeta } from './session-meta-store.mjs';
import { updateSessionConversation } from './session-conversations.mjs';
import { createTrigger, getTrigger, updateTrigger, cancelScheduleTriggers, stopTriggerExecution, getScheduleRenewalBatch, getLifecycleReviewEvidence, markTriggerReview } from './triggers.mjs';
import { createRecurringSchedule, getRecurringSchedule, updateRecurringSchedule, normalizeRecurringCadence, applyScheduleRenewal, SCHEDULE_BATCH_SIZE } from './recurring-schedules.mjs';
import { queryUsageLedger } from './usage-ledger.mjs';
import { getAutomationTask } from './automation-tasks.mjs';
import { enqueueSourceDelivery } from './source-deliveries.mjs';
import { appendEvent } from './history.mjs';
import { normalizeLifecycle, lifecycleAction } from '../lib/automation-lifecycle.mjs';
import { normalizeGate } from '../lib/automation-script.mjs';
import { scheduledRuntimeIntent } from '../lib/scheduled-runtime-policy.mjs';
import { hasAutomationRuntimeSelection, readAutomationRuntimeDefault } from '../lib/automation-runtime-default.mjs';
import { resolveRuntimeProfile } from '../lib/runtime-profile.mjs';

// Confirmation is a receipt for an existing native task, not a second scheduler.
// The core is the sole writer; connectors submit verified provider callbacks.
const queue = createKeyedTaskQueue();
const reviewReplies = createRecordStore(join(CONFIG_DIR, 'automation-review-replies'));
const hash = value => createHash('sha256').update(canonicalJson(value)).digest('hex').slice(0, 24);
const trim = value => typeof value === 'string' ? value.trim() : '';
const now = () => new Date().toISOString();
const pathFor = key => {
  if (!/^[a-f0-9]{24}$/.test(key)) throw Error('Invalid automation confirmation key');
  return join(CONFIG_DIR, 'automation-confirmations', `${key}.json`);
};
const save = record => writeDurableJson(pathFor(record.key), record);
const rawTask = record => record.taskId.startsWith('sch_') ? getRecurringSchedule(record.taskId) : getTrigger(record.taskId);
const updateTask = (record, patch, options) => record.taskId.startsWith('sch_')
  ? updateRecurringSchedule(record.taskId, patch, options) : updateTrigger(record.taskId, patch, options);
const definitionHash = task => hash([task.title, task.text, task.scheduledAt || '', task.cadence || null,
  task.lifetime || null, task.gate || null, task.wakeOn || null, task.automationPolicy || null, task.alerts || null,
  task.sessionTemplate, task.runtimePolicy, task.tool, task.model, task.effort, task.thinking,
  ...(task.lifecycle ? [task.lifecycle, task.lineage || null] : [])]);

export function automationTopicUrl(target) {
  const topic = target?.threadId || target?.rootId || target?.messageId;
  return topic ? `https://applink.feishu.cn/client/thread/open?open_chat_id=${encodeURIComponent(target.chatId)}&open_thread_id=${encodeURIComponent(topic)}` : '';
}

export async function readAutomationConfirmation(key) {
  const record = await readRecord(pathFor(key));
  if (!record) throw Error('找不到这条自动化。');
  const task = record.taskId ? await getAutomationTask(record.taskId) : null;
  return { ...record, task };
}

async function publish(record, surface) {
  const entry = surface === 'entry';
  const plan = entry ? record.entryPlan : record.sourcePlan;
  if (!plan) return null;
  return enqueueSourceDelivery({ sessionId: entry ? record.executionSessionId : record.sourceSessionId,
    responseId: `automation-card:${record.key}:${surface}:${record.revision}`,
    sourceDelivery: plan, text: `${record.definition.title} · 自动化`,
    automationControl: { key: record.key, surface } });
}

function taskDefinition(input) {
  const hasRuntime = hasAutomationRuntimeSelection(input);
  if (Object.hasOwn(input, 'thinking') && typeof input.thinking !== 'boolean') throw Error('thinking must be a boolean');
  if (input.kind !== 'recurring' && Object.hasOwn(input, 'gate')) throw Error('gate requires a recurring task');
  const definition = {
    kind: trim(input.kind), title: trim(input.title), text: trim(input.text),
    output: trim(input.output), cost: trim(input.cost) || '暂无实测', details: trim(input.details),
    ...(input.kind === 'recurring' ? (input.cron
      ? { cron: trim(input.cron), timezone: trim(input.timezone) || 'Asia/Shanghai' }
      : { everySeconds: input.everySeconds }) : { scheduledAt: trim(input.scheduledAt) }),
    ...(input.lifecycle ? { lifecycle: input.lifecycle } : {}),
    ...(input.lifetime ? { lifetime: input.lifetime } : {}),
    ...(hasRuntime ? scheduledRuntimeIntent(input) : {}),
    ...(Object.hasOwn(input, 'gate') ? { gate: normalizeGate(input.gate, { strict: true }) } : {}),
  };
  if (!['recurring', 'one_time'].includes(definition.kind) || !definition.title || !definition.text || !definition.output) {
    throw Error('kind、title、text 和 output 必填。');
  }
  if (definition.text.length > 16000 || definition.details.length > 6000 || definition.title.length > 100
    || definition.output.length > 500 || definition.cost.length > 300
    || Buffer.byteLength(JSON.stringify(definition), 'utf8') > 20000) throw Error('任务说明过长，请保留执行需要的内容，完整资料使用原文链接。');
  if (definition.kind === 'recurring') normalizeRecurringCadence(definition, { strict: true });
  else if (!Number.isFinite(Date.parse(definition.scheduledAt))) throw Error('执行时间无效。');
  return definition;
}

export async function proposeAutomationConfirmation(input) {
  const sourceSessionId = trim(input.sourceSessionId), sourceRequestId = trim(input.sourceRequestId);
  if (!trim(input.key) || input.key.length > 200) throw Error('请提供同一任务重试时不变的 key。');
  const definition = taskDefinition(input);
  const source = await requests.byRequest(sourceSessionId, sourceRequestId);
  const plan = source?.deliveryPlan || source?.options?.sourceDelivery;
  const identityId = source?.options?.initiatedByIdentityId;
  const auth = await loadAuthDocument({ persistMigration: false });
  const owner = findIdentity(auth, identityId);
  if (!source?.options?.feishuConnectorAuthenticated || source.options.internalOperation
    || source.options.deliveryOnly || plan?.connector !== 'feishu' || !plan.target?.chatId
    || !plan.target?.tenantKey || plan.target?.commentId || owner?.identity?.kind !== 'feishu'
    || owner.identity.realm !== plan.sourceRouteId) throw Error('需要原交办人的已核飞书输入和消息目标。');
  const session = await getSession(sourceSessionId);
  if (!session || session.archived) throw Error('原交办会话不可用。');
  const key = hash([sourceSessionId, sourceRequestId, input.key]);
  return queue(key, async () => {
    let record = await readRecord(pathFor(key));
    if (record && canonicalJson(record.definition) !== canonicalJson(definition)) throw Error('这张确认卡的定义已固定；修改后请用新 key 发新卡，并取消旧任务。');
    if (!record) {
      const policy = normalizeLifecycle(definition, { oneTime: definition.kind === 'one_time' });
      if (policy.lifecycle.owner !== owner.person.id) throw Error('lifecycle.owner must be the verified requesting Person');
      if (policy.lifecycle.backupOwner) requireBackupIdentity(auth, policy.lifecycle.backupOwner, plan.sourceRouteId);
      if (definition.kind === 'one_time' && Date.parse(definition.scheduledAt) <= Date.now()) throw Error('执行时间必须在未来。');
      const runtimeDefault = definition.runtimePolicy ? null : await readAutomationRuntimeDefault();
      record = { key, revision: 1, phase: 'pending', definition, ...(runtimeDefault ? { runtimeDefault } : {}), sourceSessionId, sourceRequestId,
        sourcePlan: plan, identityId, personId: owner.person.id, ownerOpenId: owner.identity.subjectId,
        createdAt: now(), cards: [], taskId: `${definition.kind === 'recurring' ? 'sch' : 'trg'}_${key}` };
      await save(record);
    }
    // A retry uses the selection saved with the proposal, not today's default.
    const selection = record.runtimeDefault || definition;
    const runtime = selection.runtimePolicy === 'auto'
      ? { tool: session.tool, model: 'auto', effort: '', thinking: false }
      : { ...resolveRuntimeProfile(session, selection),
        thinking: selection.runtimePolicy ? selection.thinking : session.thinking };
    if (!record.executionSessionId) {
      const externalTriggerId = `automation-fixed:${key}`;
      const existing = await findSessionByExternalTriggerId(externalTriggerId);
      const dedicated = existing || await createSession(session.folder, runtime.tool, definition.title, {
        externalTriggerId, initiatedByIdentityId: record.identityId, viewPersonId: record.personId,
        model: runtime.model, effort: runtime.effort, thinking: runtime.thinking,
        group: '自动化任务', internalRole: 'scheduled_execution', sessionCollection: 'automations',
        ...(definition.kind === 'recurring' ? { automationTaskId: record.taskId } : {}),
        description: `自动化 ${record.taskId}；来源 ${sourceSessionId}`,
        systemPrompt: `这条固定会话承接同一自动化的执行、纠正和故障修复。\n任务：${definition.title}\n${definition.text}\n输出：${definition.output}\n${definition.details}\n原交办：${automationTopicUrl(plan.target)}\n任务 ID：${record.taskId}\n来源会话：${sourceSessionId}；来源输入：${sourceRequestId}\n未来规则的纠正须写回任务定义或现行资料；不要只作口头承诺。上下文由 Harness 原生压缩，旧日志按需读取。`,
      });
      record.executionSessionId = dedicated.id;
      await save(record);
    }
    if (!await rawTask(record)) {
      const template = { folder: session.folder, tool: runtime.tool, reuse: 'fixed_session',
        sessionId: record.executionSessionId, sessionCollection: 'automations' };
      const create = definition.kind === 'recurring' ? createRecurringSchedule : createTrigger;
      const task = await create({ ...definition, ...record.runtimeDefault, sourceSessionId, createdByIdentityId: record.identityId,
        sessionTemplate: template, ...runtime },
      { id: record.taskId, paused: true, lifecycleNow: Date.parse(record.createdAt),
        requireRenewal: !definition.lifecycle && definition.kind === 'recurring' });
      record.definitionHash = definitionHash(task);
      await save(record);
    } else if (!record.definitionHash) {
      record.definitionHash = definitionHash(await rawTask(record));
      await save(record);
    }
    await publish(record, 'source');
    return readAutomationConfirmation(key);
  });
}

async function verifyRenewalOwner(record) {
  const owner = findIdentity(await loadAuthDocument({ persistMigration: false }), record.identityId);
  if (owner?.person?.id !== record.personId || owner?.identity?.kind !== 'feishu'
      || owner.identity.realm !== record.sourcePlan.sourceRouteId || owner.identity.subjectId !== record.ownerOpenId) {
    throw Error('原交办人的飞书身份无法验证。');
  }
}

function requireBackupIdentity(auth, personId, sourceRouteId) {
  const matches = findPerson(auth, personId)?.identities?.filter(identity =>
    identity.kind === 'feishu' && identity.realm === sourceRouteId && identity.subjectId) || [];
  if (matches.length !== 1) throw Error('backupOwner must have one verified Feishu identity on the same bot');
  return matches[0];
}

async function lifecycleEvidence(schedule, until = new Date().toISOString()) {
  const evidence = await getLifecycleReviewEvidence(schedule.id, schedule.renewal.startedAt, until);
  const usage = evidence.runIds.length && await queryUsageLedger({ startMs: Date.parse(schedule.renewal.startedAt),
    runIds: evidence.runIds, top: evidence.runIds.length });
  const rows = usage?.topRuns || [];
  const measured = rows.filter(row => Number.isSafeInteger(row.totalTokens) && row.totalTokens > 0);
  const exact = rows.filter(row => Number.isFinite(row.costUsd));
  const estimated = rows.filter(row => Number.isFinite(row.estimatedCostUsd));
  return { ...evidence, handled: schedule.renewal.handledAt ? '责任人已确认' : null, runIds: undefined, checks: schedule.checkCount,
    tokens: measured.reduce((sum, row) => sum + row.totalTokens, 0), tokenCoverage: measured.length,
    cost: exact.reduce((sum, row) => sum + row.costUsd, 0), costCoverage: exact.length,
    estimatedCost: estimated.reduce((sum, row) => sum + row.estimatedCostUsd, 0), estimatedCoverage: estimated.length };
}

function evidenceText(e) {
  return `执行 ${e.executions} 次${Number.isSafeInteger(e.checks) ? ` · 累计门禁检查 ${e.checks} 次` : ''} · Agent 唤起 ${e.started} 次${e.startUnknown ? `（另有 ${e.startUnknown} 次缺少启动证据）` : ''}
新增结论：${e.novelty ?? '缺失'} · 告警后有人处理：${e.handled ?? '缺失'}
Token：${e.tokenCoverage ? `${e.tokens}（覆盖 ${e.tokenCoverage} 次）` : '缺失'}
费用：${e.costCoverage ? `USD ${e.cost.toFixed(4)}（覆盖 ${e.costCoverage} 次）` : '缺失'}${e.estimatedCoverage ? ` · 估算 USD ${e.estimatedCost.toFixed(4)}（覆盖 ${e.estimatedCoverage} 次）` : ''}`;
}

export async function publishScheduleRenewal(schedule) {
  const key = schedule.id.slice(4), record = await readRecord(pathFor(key));
  if (!record && schedule.lifecycle) {
    const evidence = await lifecycleEvidence(schedule);
    return appendAssistantMessage(schedule.sourceSessionId, `自动化复查 · ${schedule.title || schedule.id}
${evidenceText(evidence)}
${schedule.renewal.expiresAt ? `若不回复，将于 ${schedule.renewal.expiresAt} ${lifecycleAction[schedule.lifecycle.class]}。`
  : '任务将在脚本报告终态或用尽预算时自然结束。'}`, [], { source: 'automation_lifecycle', responseId: `review:${schedule.id}:${schedule.renewal.version}` });
  }
  if (!record || record.taskId !== schedule.id || record.identityId !== schedule.createdByIdentityId) throw Error('续期缺少原交办记录。');
  await verifyRenewalOwner(record);
  const { sourceRouteId, target } = record.sourcePlan;
  return enqueueSourceDelivery({ sessionId: record.executionSessionId,
    responseId: `automation-renewal:${key}:${schedule.renewal.version}`,
    sourceDelivery: { connector: 'feishu', sourceRouteId,
      target: { chatType: 'p2p', tenantKey: target.tenantKey, privateOpenId: record.ownerOpenId } },
    text: '定时任务待续期', automationControl: { key, surface: 'renewal', version: schedule.renewal.version } });
}

export async function readScheduleRenewal(key, audience = 'owner') {
  const record = await readRecord(pathFor(key));
  const schedule = record?.taskId ? await rawTask(record) : null;
  const renewal = schedule?.renewal;
  if (!renewal?.awaitingAt || (schedule.lifecycle
    ? !['paused', 'active', 'completed', 'pending', 'delivering', 'delivered'].includes(schedule.status) : schedule.status !== 'paused')) return null;
  await verifyRenewalOwner(record);
  if (schedule.lifecycle) {
    const common = { key, version: renewal.version, sourceRouteId: record.sourcePlan.sourceRouteId,
      tenantKey: record.sourcePlan.target.tenantKey, title: schedule.title || record.definition.title,
      class: schedule.lifecycle.class, expiresAt: renewal.expiresAt, expired: Boolean(renewal.expiredAt),
      entryUrl: automationTopicUrl(record.entryTarget || record.sourcePlan.target) };
    if (audience === 'backup' || audience === 'notice') {
      if (!renewal.degradedAt) return null;
      return { ...common, openId: audience === 'backup' ? requireBackupIdentity(
        await loadAuthDocument({ persistMigration: false }), schedule.lifecycle.backupOwner, common.sourceRouteId).subjectId : record.ownerOpenId };
    }
    return { ...common, openId: record.ownerOpenId, evidence: evidenceText(await lifecycleEvidence(schedule)) };
  }
  const { executions, open, started } = await getScheduleRenewalBatch(schedule.id, renewal.batch);
  if (open || started !== SCHEDULE_BATCH_SIZE) return null;
  // Read exact Run IDs, not totals for the Session (which also has human inputs).
  const ids = executions.map(item => item.runId);
  const startMs = Math.min(...executions.map(item => Date.parse(item.startedAt)).filter(Number.isFinite));
  const usage = await queryUsageLedger({ startMs, runIds: ids, top: SCHEDULE_BATCH_SIZE });
  const measured = usage.topRuns.filter(run => Number.isSafeInteger(run.totalTokens));
  const compact = value => trim(typeof value === 'string' ? value : value?.message).replace(/\s+/g, ' ').slice(0, 180);
  const latest = executions.find(item => item.state === 'completed');
  const failure = executions.find(item => item.state !== 'completed');
  const time = item => item?.completedAt ? new Date(item.completedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '';
  return { key, version: renewal.version, batch: renewal.batch, started, sourceRouteId: record.sourcePlan.sourceRouteId,
    tenantKey: record.sourcePlan.target.tenantKey, openId: record.ownerOpenId, title: schedule.title || record.definition.title,
    purpose: compact(record.definition.details || record.definition.text),
    completed: executions.filter(item => item.state === 'completed').length,
    failed: executions.filter(item => item.state === 'failed').length,
    cancelled: executions.filter(item => item.state === 'cancelled').length,
    latest: latest ? `${time(latest) || '本批'}（内容见任务话题）` : '',
    failure: failure ? `${time(failure) || '本批'} · ${failure.state === 'cancelled' ? '执行取消' : '执行失败'}（详情见任务话题）` : '',
    tokens: measured.reduce((sum, row) => sum + row.totalTokens, 0), tokenCoverage: measured.length,
    entryUrl: automationTopicUrl(record.entryTarget || record.sourcePlan.target) };
}

export async function publishLifecycleNotice(schedule, notice, at) {
  const key = schedule.id.slice(4);
  const record = await readRecord(pathFor(key));
  if (!record || record.taskId !== schedule.id || record.personId !== schedule.lifecycle.owner) throw Error('Critical monitor has no verified delivery binding');
  await verifyRenewalOwner(record);
  const { sourceRouteId, target } = record.sourcePlan;
  const backup = requireBackupIdentity(await loadAuthDocument({ persistMigration: false }), schedule.lifecycle.backupOwner, sourceRouteId);
  const recipients = notice === 'degraded' ? [['backup', backup.subjectId]]
    : [['notice', record.ownerOpenId], ['backup', backup.subjectId]];
  for (const [audience, privateOpenId] of recipients) {
    await enqueueSourceDelivery({ sessionId: record.executionSessionId,
      responseId: `automation-lifecycle:${key}:${schedule.renewal.version}:${notice}:${at}:${audience}`,
      sourceDelivery: { connector: 'feishu', sourceRouteId,
        target: { chatType: 'p2p', tenantKey: target.tenantKey, privateOpenId } },
      text: notice === 'degraded' ? '关键监控已降级，脚本检测仍在运行。' : '关键监控脚本检测到异常，请查看监控任务。',
      automationControl: { key, surface: 'renewal', version: schedule.renewal.version, audience, notice } });
  }
}

export async function readGateFailureNotice(key) {
  const schedule = await getRecurringSchedule(`sch_${key}`);
  const failure = schedule?.gateFailurePause;
  if (!failure) return null;
  const confirmation = await readRecord(pathFor(key));
  const source = confirmation?.taskId === schedule.id
    ? confirmation.sourcePlan : (await findSessionMeta(schedule.sourceSessionId))?.conversation;
  const auth = await loadAuthDocument({ persistMigration: false });
  const creator = findIdentity(auth, schedule.createdByIdentityId);
  const owner = schedule.lifecycle?.owner ? findPerson(auth, schedule.lifecycle.owner) : creator?.person;
  const identities = owner?.identities.filter(i => i.kind === 'feishu' && i.subjectId) || [];
  let address;
  if (source?.connector === 'feishu' && source.sourceRouteId && source.target?.tenantKey) {
    const bound = identities.filter(i => i.realm === source.sourceRouteId);
    const recipient = bound.find(i => i.id === creator?.identity.id) || (bound.length === 1 ? bound[0] : null);
    if (!recipient || confirmation?.taskId === schedule.id && confirmation.ownerOpenId !== recipient.subjectId) return null;
    address = { sourceRouteId: source.sourceRouteId, tenantKey: source.target.tenantKey, openId: recipient.subjectId };
  } else if (identities.length) {
    const verified = new Map();
    for (const session of await loadSessionsMeta()) {
      const plan = session.conversation;
      if (session.archived || plan?.connector !== 'feishu' || !plan.target?.tenantKey
          || !['p2p', 'private'].includes(plan.target.chatType)) continue;
      const identity = identities.find(i => i.id === session.creatorIdentityId && i.realm === plan.sourceRouteId);
      if (!identity) continue;
      const recipient = { sourceRouteId: plan.sourceRouteId, tenantKey: plan.target.tenantKey, openId: identity.subjectId };
      verified.set(canonicalJson(recipient), recipient);
    }
    if (verified.size === 1) address = verified.values().next().value;
  }
  if (!address) return null;
  const title = (schedule.title || schedule.id).replace(/\s+/g, ' ').slice(0, 100);
  return { version: failure.version, ...address,
    text: `自动化已暂停 · ${title}（${schedule.id}）\n类别：gate_error · 连续 ${failure.count} 次\n${failure.firstAt} 至 ${failure.pausedAt}\n修复脚本后可恢复任务。` };
}

export async function publishGateFailureNotice(schedule) {
  const key = schedule.id.slice(4);
  const notice = await readGateFailureNotice(key);
  if (!notice || notice.version !== schedule.gateFailurePause.version) return false;
  await enqueueSourceDelivery({ sessionId: schedule.sourceSessionId,
    responseId: `automation-gate-failure:${key}:${notice.version}`, text: '自动化脚本连续报错',
    sourceDelivery: { connector: 'feishu', sourceRouteId: notice.sourceRouteId,
      target: { chatType: 'p2p', tenantKey: notice.tenantKey, privateOpenId: notice.openId } },
    automationControl: { key, version: notice.version, surface: 'gate_failure' } });
  return true;
}

function isRenewalOwnerAddress(record, input) {
  return record.sourcePlan.sourceRouteId === input.sourceRouteId && record.ownerOpenId === input.openId
    && record.sourcePlan.target.tenantKey === input.tenantKey && trim(input.chatId) && trim(input.messageId);
}

async function applyRenewalCard(record, input, operation) {
  await verifyRenewalOwner(record);
  if (!isRenewalOwnerAddress(record, input)) throw Error('请由交办人在收到的私聊卡片上操作。');
  const replyReceipt = operation === 'receipt' ? undefined : {
    action: input.action, personId: record.personId, sourceRouteId: input.sourceRouteId,
    cardMessageId: input.messageId, chatId: input.chatId, providerEventId: trim(input.eventId),
  };
  const applied = record.taskId.startsWith('sch_') ? await applyScheduleRenewal(record.taskId, input.version, operation, { ...input, replyReceipt })
    : operation === 'receipt' ? await markTriggerReview(record.taskId, input.version,
      { card: { chatId: input.chatId, messageId: input.messageId } }) : null;
  if (!applied) throw Error('这张续期卡已失效或已经处理。');
  if (operation === 'receipt') {
    const cards = record.renewalCards || [];
    const alreadyRecorded = cards.some(card => card.version === input.version && card.messageId === input.messageId && card.chatId === input.chatId);
    if (!alreadyRecorded) {
      record.renewalCards = [...cards, { version: input.version, messageId: input.messageId, chatId: input.chatId }];
      await save(record);
    }
  }
  if (operation === 'stop') await cancelScheduleTriggers(record.taskId, { includeActive: true });
  return { status: applied.status, batch: applied.renewal.batch, class: applied.lifecycle?.class };
}

export async function recordAutomationReviewTextReply(key, input) {
  return queue(key, async () => {
    const record = await readRecord(pathFor(key));
    if (!record || !isRenewalOwnerAddress(record, input)
        || !/^om_[a-zA-Z0-9]+$/.test(input.replyMessageId || '') || input.replyMessageId.length > 128) {
      throw Error('复查留言与交办人的私聊卡片不匹配。');
    }
    await verifyRenewalOwner(record);
    const matches = card => card?.messageId === input.messageId && card.chatId === input.chatId;
    if (!record.renewalCards?.some(card => card.version === input.version && matches(card))) {
      const task = await rawTask(record);
      if (task?.renewal?.version !== input.version || !matches(task.renewal.card)) throw Error('复查卡片尚未取得回读回执。');
    }
    const receipt = { taskId: record.taskId, version: input.version, personId: record.personId,
      sourceRouteId: input.sourceRouteId, cardMessageId: input.messageId, chatId: input.chatId,
      replyMessageId: input.replyMessageId, action: 'text_reply' };
    await reviewReplies.mutate(hash([input.sourceRouteId, input.replyMessageId]), existing => {
      if (existing) {
        if (!Object.keys(receipt).every(field => existing[field] === receipt[field])) throw Error('复查留言回执冲突。');
        return existing;
      }
      return { ...receipt, recordedAt: now() };
    });
    return { recorded: true };
  });
}

function requireCardActor(record, action) {
  if (action.sourceRouteId !== record.sourcePlan.sourceRouteId || action.tenantKey !== record.sourcePlan.target.tenantKey
    || action.openId !== record.ownerOpenId || !record.cards.some(c => c.messageId === action.messageId && c.chatId === action.chatId)) {
    throw Error('请由这条自动化的交办人在原卡片操作。');
  }
}

export async function actOnAutomationConfirmation(key, action) {
  return queue(key, async () => {
    const record = await readRecord(pathFor(key));
    if (!record) throw Error('找不到这条自动化。');
    if (['renew', 'renew_handled', 'renew_keep_critical', 'renewal_stop'].includes(action.action)) {
      if (action.action === 'renew_keep_critical' && !trim(action.reason)) throw Error('请输入继续作为关键监控的理由。');
      return applyRenewalCard(record, { ...action, handled: action.action === 'renew_handled' }, action.action === 'renewal_stop' ? 'stop' : 'renew');
    }
    requireCardActor(record, action);
    if (!['confirm', 'stop', 'refresh', 'details'].includes(action.action)) throw Error('未知操作。');
    let task = await rawTask(record);
    if (!task) throw Error('自动化任务已不存在。');
    if (action.action === 'confirm') {
      if (['stopping', 'stopped'].includes(record.phase) || task.status === 'cancelled') throw Error('任务已停止，不能从旧卡片重新启用。');
      if (record.phase === 'pending') {
        if (definitionHash(task) !== record.definitionHash || task.status !== 'paused') throw Error('任务内容或状态已经修改，请重新确认最新任务。');
        if (record.definition.kind === 'one_time' && Date.parse(task.scheduledAt) <= Date.now()) throw Error('原执行时间已过，请修改时间后重新确认。');
        record.phase = 'confirming'; record.confirmedAt = now(); record.revision++;
        record.confirmation = { eventId: trim(action.eventId), messageId: action.messageId, identityId: record.identityId };
        const target = record.sourcePlan.target;
        record.entryPlan = { connector: 'feishu', sourceRouteId: record.sourcePlan.sourceRouteId,
          target: { chatId: target.chatId, tenantKey: target.tenantKey, chatType: target.chatType || 'group',
            conversationKind: 'thread', chatMode: target.chatMode || 'group', replyInThread: true } };
        await save(record); // Consent precedes all activation; replay cannot invent it.
        await appendEvent(record.executionSessionId, { type: 'automation_confirmation', content: '交办人在卡片确认启用。',
          taskId: record.taskId, identityId: record.identityId, sourceRequestId: record.sourceRequestId, ...record.confirmation });
      }
      if (record.phase === 'confirming') await publish(record, 'entry');
    } else if (action.action === 'stop') {
      if (record.phase !== 'stopped') { record.phase = 'stopping'; record.revision++; await save(record); }
      // Retry reconciles partial cancellation, including after a process restart.
      if (record.taskId.startsWith('sch_')) {
        await updateTask(record, { status: 'cancelled' });
        record.cancellation = await cancelScheduleTriggers(record.taskId, { includeActive: true });
      } else record.cancellation = await stopTriggerExecution(record.taskId);
      record.phase = 'stopped'; record.stoppedAt = now(); record.revision++;
      await save(record);
    } else {
      if (action.action === 'details') record.expanded = action.expanded === true;
      record.revision++;
    }
    await save(record);
    await publish(record, 'source');
    if (record.entryTarget) await publish(record, 'entry');
    return readAutomationConfirmation(key);
  });
}

// Called only after the connector read back a real card. Entry receipt/binding
// must exist before the paused task becomes eligible for its first trigger.
export async function recordAutomationCardReceipt(key, receipt) {
  return queue(key, async () => {
    const record = await readRecord(pathFor(key));
    if (record && receipt.surface === 'renewal') return applyRenewalCard(record, receipt, 'receipt');
    if (!record || receipt.sourceRouteId !== record.sourcePlan.sourceRouteId
      || receipt.chatId !== record.sourcePlan.target.chatId || !trim(receipt.messageId)
      || !['source', 'entry'].includes(receipt.surface)) throw Error('卡片回执不匹配。');
    if (!record.cards.some(c => c.messageId === receipt.messageId)) record.cards.push({
      messageId: receipt.messageId, chatId: receipt.chatId, surface: receipt.surface });
    if (receipt.surface === 'entry') {
      if (!record.confirmedAt) throw Error('任务尚未确认。');
      record.entryTarget ||= { ...record.entryPlan.target, messageId: receipt.messageId,
        rootId: receipt.messageId, threadId: receipt.threadId || receipt.messageId, replyInThread: true };
      record.entryPlan = { ...record.entryPlan, target: record.entryTarget };
      await updateSessionConversation(record.executionSessionId, record.entryPlan);
      if (record.phase === 'confirming') {
        const task = await rawTask(record);
        if (task.status === 'cancelled') { record.phase = 'stopped'; }
        else {
          const activating = { ...task.sessionTemplate, conversation: record.entryPlan };
          const validateCurrent = current => {
            const { conversation, ...withoutConversation } = current.sessionTemplate;
            const original = definitionHash(current) === record.definitionHash && current.status === 'paused';
            const applied = canonicalJson(conversation) === canonicalJson(record.entryPlan)
              && definitionHash({ ...current, sessionTemplate: withoutConversation }) === record.definitionHash
              && ['active', 'pending', 'delivering', 'delivered', 'completed'].includes(current.status);
            if (!original && !applied) throw Error('确认后的任务定义发生变化，尚未启用，请重新确认。');
          };
          validateCurrent(task);
          if (task.status === 'paused') {
            if (record.taskId.startsWith('sch_')) await updateTask(record,
              { sessionTemplate: activating, status: 'active' }, { validateCurrent });
            else await updateTask(record, { status: 'pending' },
              { validateCurrent, confirmedConversation: record.entryPlan });
          }
          record.phase = 'active'; record.activatedAt = now();
        }
        record.revision++;
      }
    }
    await save(record);
    if (receipt.surface === 'entry') await publish(record, 'source');
    return readAutomationConfirmation(key);
  });
}
