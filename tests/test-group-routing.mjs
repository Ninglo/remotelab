import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';
const home = await mkdtemp(join(tmpdir(), 'remotelab-group-routing-'));
setIsolatedTestHome(home);
process.env.REMOTELAB_PUBLIC_BASE_URL = 'https://remotelab.test';
const dir = join(home, '.config/remotelab');
await mkdir(dir, { recursive: true });
await writeFile(join(dir, 'auth.json'), JSON.stringify({ version: 2, primaryPersonId: 'person_a', people: [
  { id: 'person_a', name: '甲', identities: [{ id: 'identity_a', kind: 'web', subjectId: 'a' }] },
] }));
const origin = { connector: 'feishu', sourceRouteId: 'bot', target: { chatId: 'pilot', tenantKey: 'tenant',
  chatType: 'group', conversationKind: 'main', messageId: 'one', participationEpoch: '7' } };
const topic = { ...origin, target: { ...origin.target, conversationKind: 'thread', rootId: 'root', messageId: 'root', replyInThread: true } };
await writeFile(join(dir, 'chat-sessions.json'), JSON.stringify([
  { id: 'main', name: 'group', folder: home, conversation: origin, groupFeed: true },
  { id: 'work', name: 'existing work', folder: home, conversation: topic },
  { id: 'other', name: 'other group', folder: home, conversation: { ...topic, target: { ...topic.target, chatId: 'other' } } },
  { id: 'new', name: 'new work', folder: home, conversation: { ...topic, target: { ...topic.target, rootId: 'one', messageId: 'one' } } },
]));
const config = { version: 1, enabled: true, groups: [{ sourceRouteId: 'bot', chatId: 'pilot', tenantKey: 'tenant', folder: home }] };
const configPath = join(dir, 'group-routing-pilot.json');
await writeFile(configPath, JSON.stringify(config));
try {
  await (await import('../lib/auth-config.mjs')).loadAuthDocument({ persistMigration: false });
  const { requests } = await import('../chat/requests.mjs');
  const { findSessionMeta, mutateSessionMeta } = await import('../chat/session-meta-store.mjs');
  const { recordWorkInput } = await import('../chat/work-awareness.mjs');
  const { routeGroupWork, replyGroupInput, recoverPilotReplies, pilotInputResult, acceptGroupSync, completeGroupSync, validateGroupRethink, readGroupRoutingState, buildGroupRoutingContext } = await import('../chat/group-routing.mjs');
  const { routingPilotScope, isPilotInputSinceActivation } = await import('../lib/group-routing-pilot.mjs');
  const { groupSyncReturnPlan, groupWorkHref } = await import('../chat/group-sync-presentation.mjs');
  assert.match(groupWorkHref({ ...topic, target: { ...topic.target, threadId: 'omt_verified' } }, 'work'), /open_thread_id=omt_verified/);
  const { canForwardNativeRequest } = await import('../chat/native-request-dispatch.mjs');
  const options = { viewPersonId: 'person_a', initiatedByIdentityId: 'identity_a',
    sourceContext: { connector: 'feishu', chatType: 'group', chatId: 'pilot' }, sourceDelivery: origin };
  for (const chosen of [origin, topic, { ...topic, target: { ...topic.target, threadId: 'existing-thread' } }]) {
    const source = { options: { sourceContext: { feishuParticipation: 'ambient', feishuReplyPlacementVersion: 1 } },
      deliveryPlan: origin, replyPlacement: chosen };
    const confirmation = { deliveryPlan: origin };
    assert.deepEqual(await groupSyncReturnPlan(confirmation, { sourceSessionId: 'source', sourceRequestId: 'input' },
      { byRequest: async () => source }), chosen, 'main, new thread and existing thread retain their selected placement');
    const child = { ...source, nativeDispatchRunId: 'owner', replyPlacement: null };
    assert.deepEqual(await groupSyncReturnPlan(confirmation, {}, {
      byRequest: async () => child, byRunId: async () => source }), chosen, 'a supplement inherits its execution placement');
    assert.deepEqual(await groupSyncReturnPlan({ deliveryPlan: topic }, {}, {
      byRequest: async () => source }), topic, 'a human confirmation in an existing topic has priority');
  }
  const input = async (id, text, extra = {}) => (await requests.accept({ sessionId: 'main', requestId: id, text,
    options: { ...options, ...extra }, deliveryPlan: extra.sourceDelivery || origin, runtimeSelection: { tool: 'codex', model: 'test' } })).record;
  let created = 0, submits = 0;
  const manager = {
    async createSession(folder, tool, name, extra) { created++; assert.equal(extra.conversation.target.rootId, 'one'); assert.equal(extra.conversation.target.participationEpoch, undefined); assert.equal(extra.conversation.target.sourceKind, 'group_routing_work'); return findSessionMeta('new'); },
    async submitHttpMessage(sessionId, text, images, supplied) {
      const { record, duplicate } = await requests.accept({ sessionId, requestId: supplied.requestId, text, images: supplied.preSavedAttachments || images,
        options: supplied, deliveryPlan: supplied.suppressSourceDelivery ? null : supplied.sourceDelivery });
      if (!duplicate) submits++;
      return { requestId: record.requestId, run: { id: record.runId } };
    },
  };
  assert(await routingPilotScope(origin));
  const fence = { activatedAt: '2026-10-08T00:00:00.000Z' };
  assert.equal(isPilotInputSinceActivation(fence, '2026-10-07T23:59:59Z'), false);
  assert.equal(isPilotInputSinceActivation(fence, undefined), false);
  assert.equal(isPilotInputSinceActivation(fence, Date.parse(fence.activatedAt)), true);
  assert.equal(isPilotInputSinceActivation(fence, String(Date.parse(fence.activatedAt))), true);
  assert.equal(await routingPilotScope({ ...origin, sourceRouteId: 'another-bot' }), null);
  assert.equal(await routingPilotScope({ ...origin, target: { ...origin.target, tenantKey: 'wrong' } }), null);
  const first = await input('one', '调查 A');
  await recordWorkInput(await findSessionMeta('main'), first);
  const routed = await routeGroupWork(first, { mode: 'new', task: '调查 A', reason: '独立事项' }, manager);
  await routeGroupWork(first, { mode: 'new', task: '调查 A', reason: '独立事项' }, manager);
  assert.equal(created, 1); assert.equal(submits, 1);
  assert.equal((await requests.get(first.key)).options.suppressSourceDelivery, true);
  assert.equal((await requests.byRequest('new', 'routed:one')).options.sourceContext.routingReplyMessageId, 'one');
  const second = await input('two', '补充一句：请加入 B', {
    sourceDelivery: { ...origin, target: { ...origin.target, messageId: 'two' } },
  });
  await mutateSessionMeta('new', s => { s.archived = true; return true; });
  await assert.rejects(routeGroupWork(second, { mode: 'continue', targetSessionId: 'new', task: '加入 B', reason: '同一工作补充' }),
    /available work topic/);
  await mutateSessionMeta('new', s => { delete s.archived; return true; });
  await routeGroupWork(second, { mode: 'continue', targetSessionId: 'new', task: '加入 B', reason: '同一工作补充' }, manager);
  assert.equal(created, 1); assert.equal(submits, 2);
  assert.equal((await requests.byRequest('new', 'routed:two')).deliveryPlan.target.rootId, 'one');
  assert.equal((await requests.byRequest('new', 'routed:two')).deliveryPlan.target.participationScopeTopicId, 'main');
  assert.equal((await requests.byRequest('new', 'routed:two')).deliveryPlan.target.participationEpoch, '7');
  assert.equal((await readGroupRoutingState(await findSessionMeta('main'))).routes.length, 2);
  const third = await input('three', '不同事项');
  await assert.rejects(routeGroupWork(await input('bot-message', '通知', { sourceContext: { connector: 'feishu', sender: { senderType: 'app' } } }),
    { mode: 'new', task: '通知', reason: '应用消息' }, manager), /human Feishu/);
  await assert.rejects(routeGroupWork(third, { mode: 'continue', targetSessionId: 'other', task: '跨群', reason: '错误' }, manager), /same pilot/);
  await assert.rejects(routeGroupWork(await input('auto', '通知', { automationTitle: 'notice' }), { mode: 'new', task: '通知', reason: '错误' }, manager), /human Feishu/);
  await requests.mutate(third.key, r => ({ ...r, deliveries: [{ kind: 'content' }] }));
  await assert.rejects(routeGroupWork(third, { mode: 'new', task: '另开', reason: '已回复' }, manager), /unavailable/);
  assert.equal(created, 1, 'validate input before creating a topic');
  const syncSource = await input('sync-source', 'A 信息可能影响 B');
  await recordWorkInput(await findSessionMeta('main'), syncSource);
  const draft = await routeGroupWork(syncSource, { mode: 'sync', targetSessionId: 'work', task: '新事实 X，复核原结论', reason: '原结论基于旧事实' }, manager);
  assert.equal(submits, 2, 'draft never sends');
  const human = await input('confirmation', '[群参与状态：active。]\n【飞书群消息｜发言人：甲（成员 A）】\n' + draft.confirmation);
  const pending = await acceptGroupSync(human, manager);
  assert.match(pending, /不表示已经完成/);
  await acceptGroupSync(human, manager);
  assert.equal(submits, 3, 'duplicate confirmation sends once');
  const review = await requests.byRequest('work', 'routing-sync:' + draft.proposal.id);
  assert.equal(review.options.recordUserMessage, false); assert.equal(review.options.suppressSourceDelivery, true);
  assert.equal(review.deliveryPlan, undefined);
  await validateGroupRethink(review);
  const active = { key: 'head', runtimeSelection: review.runtimeSelection, options: {} };
  assert.equal(canForwardNativeRequest(review, active), false, 'review cannot steer active work or answer a question');
  assert.equal(canForwardNativeRequest({ key: 'later', options: {} }, review), false, 'review results cannot coalesce with a later user task');
  assert.equal(canForwardNativeRequest({ ...first, options: { routingPilotMainline: true, routingPilotMainlineProtocol: 2 } }, active), false);
  const pilotHead = { ...active, runtimeSelection: first.runtimeSelection, options: { routingPilotMainline: true, routingPilotMainlineProtocol: 2 } };
  assert.equal(canForwardNativeRequest({ ...first, options: { routingPilotMainline: true, routingPilotMainlineProtocol: 2 } }, pilotHead), true,
    'compatible pilot inputs share execution without sharing reply results');
  assert.equal(canForwardNativeRequest({ ...first, options: { routingPilotMainline: true } }, pilotHead), false,
    'pre-upgrade accepted pilot inputs keep the old contract');
  assert.equal(canForwardNativeRequest({ ...first, options: { routingPilotMainline: true, routingPilotMainlineProtocol: 2 } },
    { ...pilotHead, options: { routingPilotMainline: true } }), false);
  assert.equal(canForwardNativeRequest({ ...first, options: { routingPilotMainline: true, routingPilotMainlineProtocol: 2, internalOperation: 'scheduled' } }, pilotHead), false);
  const localRoot = await input('local-root', '调查另一事项', { routingPilotMainline: true, routingPilotMainlineProtocol: 2 });
  const statusInput = await input('status-input', '目前处理到哪了', { routingPilotMainline: true, routingPilotMainlineProtocol: 2,
    sourceDelivery: { ...origin, target: { ...origin.target, messageId: 'status-message' } } });
  const status = await requests.mutate(statusInput.key, current => ({ ...current, nativeDispatchRunId: localRoot.runId, nativeReceipt: { accepted: true } }));
  const replyPacket = { text: '研究已接收，正在对应话题继续。' };
  const localReply = await replyGroupInput(status, replyPacket);
  assert.equal(localReply.state, 'queued');
  await replyGroupInput(status, replyPacket);
  const savedStatus = await requests.get(status.key);
  assert.equal(savedStatus.deliveries.filter(d => d.kind === 'content').length, 1);
  assert.equal(savedStatus.deliveries[0].target.messageId, 'status-message');
  assert.equal((await requests.get(localRoot.key)).options.suppressSourceDelivery, undefined);
  assert.equal(pilotInputResult(savedStatus, { id: localRoot.runId, state: 'completed' }).payload.text, replyPacket.text);
  await assert.rejects(replyGroupInput(status, { text: '换个回答' }), /different reply/);
  await assert.rejects(replyGroupInput(status, { ...replyPacket, requestIds: ['status-input', 'local-root'] }), /different reply/);
  await assert.rejects(routeGroupWork(status, { mode: 'new', task: '不能搬走', reason: '已答复' }, manager), /outside this human group turn/);
  const missing = await input('unhandled', '独立问题', { routingPilotMainline: true, routingPilotMainlineProtocol: 2 });
  const missingResult = pilotInputResult(missing, { id: localRoot.runId, state: 'completed' });
  assert.equal(missingResult.state, 'failed');
  assert.match(missingResult.error, /尚未完成/);
  assert.equal(missingResult.payload.text, '', 'internal missing coverage must not create a group reply');
  await assert.rejects(replyGroupInput(status, { ...replyPacket, requestIds: ['status-input', 'unhandled'] }), /active pilot execution|different reply/);
  const combinedA = await input('combined-a', '补充 A', { routingPilotMainline: true, routingPilotMainlineProtocol: 2 });
  const combinedB = await input('combined-b', '补充 B', { routingPilotMainline: true, routingPilotMainlineProtocol: 2 });
  const b = await requests.mutate(combinedB.key, current => ({ ...current, nativeDispatchRunId: combinedA.runId, nativeReceipt: { accepted: true } }));
  const combinedPacket = { text: '两个补充都已纳入。', requestIds: ['combined-a', 'combined-b'] };
  await replyGroupInput(b, combinedPacket); await replyGroupInput(b, combinedPacket);
  assert.equal((await requests.get(combinedA.key)).deliveries.length, 1);
  assert.equal((await requests.get(combinedB.key)).deliveries.length, 0, 'explicit combined answer publishes once');
  assert.equal(pilotInputResult(await requests.get(combinedB.key), { id: combinedA.runId, state: 'completed' }).replyOwnerRequestId, 'combined-a');
  const legacyReply = await input('legacy-reserved', '旧版已保留的回复', { routingPilotMainline: true, routingPilotMainlineProtocol: 2 });
  const legacyPacket = { requestIds: ['legacy-reserved'], ownerRequestId: 'legacy-reserved', payload: { text: '旧版结果。', attachments: [] } };
  await requests.mutate(legacyReply.key, current => ({ ...current, mainlineReplyPlans: [legacyPacket] }));
  await replyGroupInput(legacyReply, { text: '旧版结果。' });
  await replyGroupInput(legacyReply, { text: '旧版结果。' });
  assert.equal((await requests.get(legacyReply.key)).deliveries.length, 1, 'pre-upgrade reservation resumes and retries without duplication');
  const noticeOnly = await input('notice-only', '待补充的问题', { routingPilotMainline: true, routingPilotMainlineProtocol: 2 });
  await requests.mutate(noticeOnly.key, current => ({ ...current, deliveries: [{ ...origin,
    kind: 'content', surfaceKind: 'placement_error', text: '请在会话中回答。' }] }));
  await replyGroupInput(noticeOnly, { text: '已根据回答完成。' });
  assert.equal((await requests.get(noticeOnly.key)).deliveries.length, 2, 'a delivery failure notice is not an answer');
  // An opening is not a final answer. Related supplements can be accounted
  // for together after work started, and must keep the chosen Thread.
  const opened = await input('opened', '查看表格', { routingPilotMainline: true, routingPilotMainlineProtocol: 2 });
  const supplement = await input('supplement', '补充评测案例', { routingPilotMainline: true, routingPilotMainlineProtocol: 2 });
  const openedPlan = { ...origin, target: { ...origin.target, conversationKind: 'thread',
    messageId: 'opened-message', rootId: 'opened-message', replyInThread: true, sourceKind: 'ambient_thread_open' } };
  await requests.mutate(opened.key, current => ({ ...current,
    options: { ...current.options, sourceContext: { ...current.options.sourceContext,
      feishuParticipation: 'ambient', feishuReplyPlacementVersion: 1 } },
    replyPlacement: openedPlan, deliveries: [{ ...openedPlan, kind: 'content', surfaceKind: 'opening', text: '开始核对。' }] }));
  const added = await requests.mutate(supplement.key, current => ({ ...current, nativeDispatchRunId: opened.runId, nativeReceipt: { accepted: true } }));
  const joint = { text: '这个案例对应表格中的验收依据，仍缺最终结果。', requestIds: ['opened', 'supplement'] };
  await replyGroupInput(added, joint); await replyGroupInput(added, joint);
  assert.equal((await requests.get(opened.key)).deliveries.length, 2);
  assert.equal((await requests.get(opened.key)).deliveries[1].target.rootId, 'opened-message');
  assert.equal((await requests.get(supplement.key)).deliveries.length, 0);
  assert.equal((await requests.get(supplement.key)).mainlineReply.contract.ownerRequestId, 'opened');
  const undecided = await input('undecided', '新讨论', { routingPilotMainline: true, routingPilotMainlineProtocol: 2 });
  await requests.mutate(undecided.key, current => ({ ...current, options: { ...current.options,
    sourceContext: { ...current.options.sourceContext, feishuParticipation: 'ambient', feishuReplyPlacementVersion: 1 } } }));
  await assert.rejects(replyGroupInput(await requests.get(undecided.key), { text: '先回复再说。' }), /Choose replyMode/);
  assert.equal((await requests.get(undecided.key)).deliveries.length, 0);
  await replyGroupInput(await requests.get(undecided.key), { text: '开始讨论。', replyMode: 'thread' });
  assert.equal((await requests.get(undecided.key)).deliveries[0].target.conversationKind, 'thread');
  // Simulate a crash after the packet reservation but before member writes.
  const recoverA = await input('recover-a', '同一件事 A', { routingPilotMainline: true, routingPilotMainlineProtocol: 2 });
  const recoverB = await input('recover-b', '同一件事 B', { routingPilotMainline: true, routingPilotMainlineProtocol: 2 });
  await requests.mutate(recoverB.key, current => ({ ...current, nativeDispatchRunId: recoverA.runId, nativeReceipt: { accepted: true } }));
  const reserved = await requests.mutate(recoverA.key, current => ({ ...current, mainlineReplyPlans: [{
    requestIds: ['recover-a', 'recover-b'], ownerRequestId: 'recover-a', payload: { text: '合并答复。', attachments: [] },
  }] }));
  await assert.rejects(routeGroupWork(await requests.get(recoverB.key),
    { mode: 'new', task: '不能搬走已预留答复', reason: '已预留答复' }, manager), /reserved local reply/);
  await recoverPilotReplies(reserved); await recoverPilotReplies(reserved);
  assert.equal((await requests.get(recoverA.key)).deliveries.length, 1);
  assert.equal((await requests.get(recoverB.key)).mainlineReply.contract.payload.text, '合并答复。');
  const thanks = await input('thanks-only', '好的谢谢', { routingPilotMainline: true, routingPilotMainlineProtocol: 2 });
  const noBody = await replyGroupInput(thanks, { noTextReason: '致谢只需保留已有表情。' });
  assert.equal(noBody.state, 'recorded');
  const handledThanks = await requests.get(thanks.key);
  assert.equal(handledThanks.deliveries.length, 0, 'an explicit no-text choice never creates an extra progress or receipt message');
  assert.equal(pilotInputResult(handledThanks, { id: thanks.runId, state: 'completed' }).state, 'completed');
  await assert.rejects(routeGroupWork(thanks, { mode: 'new', task: '不能再搬走', reason: '已选择无正文' }, manager), /outside this human group turn/);
  const completed = { ...review, result: { state: 'completed', payload: { text: '新事实成立，结论应调整。' } } };
  await completeGroupSync(completed, { id: review.runId, state: 'completed' });
  await completeGroupSync(completed, { id: review.runId, state: 'completed' });
  const p = (await readGroupRoutingState(await findSessionMeta('main'))).proposals[0];
  assert.equal(p.state, 'return-queued'); assert.equal(p.returnDeliveryState, 'pending');
  const out = await requests.byRunId(p.returnRunId);
  assert.equal(out.deliveries.length, 1);
  const targetReturn = await requests.byRunId(p.targetReturnRunId);
  assert.equal(targetReturn.deliveries.length, 1);
  assert.equal(targetReturn.deliveries[0].target.rootId, 'root');
  assert.match(targetReturn.deliveries[0].text, /新事实 X/);
  assert.equal(p.targetDeliveryState, 'pending');
  assert.equal(out.deliveries[0].target.messageId, 'one');
  assert.match(out.deliveries[0].text, /新事实成立/);
  assert.equal(out.deliveries[0].foldedDetails.title, '同步复核结果');
  assert.match(out.deliveries[0].foldedDetails.url, /session=/);
  assert.doesNotMatch(out.deliveries[0].foldedDetails.url, /open_thread_id=root/,
    'a message root must never be passed off as a provider thread ID');
  assert.doesNotMatch(out.deliveries[0].text, /sync_[a-f0-9]+/);
  assert.match(await acceptGroupSync(human, manager), /复核结果/);
  await requests.settle(human.key, { state: 'completed' });
  assert.match(await acceptGroupSync(await requests.get(human.key), manager), /复核结果/,
    'late callback observes the stored result without dispatching again');
  // Lost proposal acknowledgement after a durable outbox write. A controller
  // upgrade must reuse the old payload instead of creating another delivery.
  await mutateSessionMeta('main', s => { s.groupRouting.proposals[0].state = 'submitted'; return true; });
  await completeGroupSync(completed, { id: review.runId, state: 'completed' });
  assert.equal((await readGroupRoutingState(await findSessionMeta('main'))).proposals[0].returnDeliveryId, p.returnDeliveryId);
  assert.equal((await requests.byRequest('work', review.requestId)).deliveries.length, 0);
  const fresh = await routeGroupWork(syncSource, { mode: 'sync', targetSessionId: 'work', task: '另一个事实', reason: '需要复核' }, manager);
  await mutateSessionMeta('work', s => { s.workAwareness = { intents: [{ id: 'changed' }] }; return true; });
  await assert.rejects(acceptGroupSync(await input('stale-confirm', fresh.confirmation), manager), /changed/);
  const rejected = await acceptGroupSync(await input('reject', '拒绝同步 ' + fresh.proposal.id), manager);
  assert.match(rejected, /取消/); assert.equal(submits, 3);
  assert.match(await acceptGroupSync(await requests.byRequest('main', 'reject'), manager), /取消/);
  const crashDraft = await routeGroupWork(syncSource, { mode: 'sync', targetSessionId: 'work', task: '重试固定输入', reason: '模拟接受前故障' }, manager);
  const crashInput = await input('crash', crashDraft.confirmation);
  await assert.rejects(acceptGroupSync(crashInput, { ...manager, submitHttpMessage: async () => { throw new Error('interrupted'); } }), /interrupted/);
  await acceptGroupSync(crashInput, manager);
  assert.equal(submits, 4, 'approved-but-not-submitted packet resumes without duplicate approval');
  const secondReview = await requests.byRequest('work', 'routing-sync:' + crashDraft.proposal.id);
  await mutateSessionMeta('work', s => { s.workAwareness.intents.push({ id: 'newer' }); return true; });
  await assert.rejects(validateGroupRethink(secondReview), /目标讨论已变化/);
  await completeGroupSync({ ...secondReview, result: { state: 'failed', error: '目标讨论已变化，请重新确认。',
    payload: { text: '已核对的部分依据仍保留。还有一个必须回答的问题。' } } }, { id: secondReview.runId });
  const failedPacket = (await readGroupRoutingState(await findSessionMeta('main'))).proposals.find(p => p.id === crashDraft.proposal.id);
  const failure = (await requests.byRunId(failedPacket.returnRunId)).deliveries[0];
  assert.equal(failure.foldedDetails.failed, true);
  assert.match(failure.foldedDetails.summary, /目标讨论已变化/, 'failure stays visible outside the folded details');
  assert.match(failure.text, /必须回答的问题/, 'a failed review retains partial findings and questions');
  assert.doesNotMatch(failure.foldedDetails.summary, /部分依据/, 'partial detail does not flatten a failed review');
  assert.equal(failedPacket.targetDeliveryId, undefined);
  const context = await buildGroupRoutingContext(await findSessionMeta('main'), options.sourceContext, { inputReplyContract: true });
  assert.match(context, /话题接续与转交/); assert(context.length < 16000);
  assert.doesNotMatch(context, /不要在主线先读设备代码/);
  const legacyContext = await buildGroupRoutingContext(await findSessionMeta('main'), options.sourceContext);
  assert.doesNotMatch(legacyContext, /新消息可 steer/);
  assert.match(legacyContext, /话题接续与转交/);
  const { listSourceDeliveries } = await import('../chat/source-deliveries.mjs');
  const reactions = (await listSourceDeliveries({ connector: 'feishu', sourceRouteId: 'bot' }))
    .filter(delivery => delivery.kind === 'reaction');
  const firstReceipt = (await requests.get(first.key)).routingHandoff.receiptDeliveryId;
  const firstReaction = reactions.find(delivery => delivery.id === firstReceipt);
  assert.equal(firstReaction.emojiType, 'Get');
  assert.equal(firstReaction.reactionStage, 2);
  assert.equal(firstReaction.target.messageId, 'one');
  const secondReceipt = (await requests.get(second.key)).routingHandoff.receiptDeliveryId;
  assert.equal(reactions.find(delivery => delivery.id === secondReceipt).target.messageId, 'two',
    'supplement receipt stays on its own message while the work reply stays in the first topic');
  assert.equal(reactions.filter(delivery => delivery.id === firstReceipt).length, 1, 'route retry queues one receipt');
  const failed = await input('failed-admission', '补充失败');
  let feedbackCalls = 0;
  const packet = { mode: 'continue', targetSessionId: 'new', task: '补充失败', reason: '原工作补充' };
  await assert.rejects(routeGroupWork(failed, packet, { ...manager,
    submitHttpMessage: async () => { throw new Error('admission offline'); },
    enqueueSourceDelivery: async () => { feedbackCalls++; },
  }), /admission offline/);
  assert.equal(feedbackCalls, 0, 'never acknowledge successful transfer before target admission');
  assert.equal((await requests.get(failed.key)).routingHandoff, undefined);
  const feedbackFailure = await routeGroupWork(failed, packet, { ...manager,
    enqueueSourceDelivery: async () => { throw new Error('receipt queue offline'); },
  });
  assert.equal(feedbackFailure.feedbackWarnings.length, 1);
  assert.equal((await requests.get(failed.key)).routingHandoff.state, 'submitted', 'receipt failure does not undo accepted work');
  const recovered = await routeGroupWork(failed, packet, manager);
  assert.equal(recovered.feedbackWarnings.length, 0);
  assert.equal((await requests.get(failed.key)).routingHandoff.feedbackError, null);
  await writeFile(configPath, JSON.stringify({ ...config, enabled: false }));
  assert.equal(await routingPilotScope(origin), null);
  assert.match(await buildGroupRoutingContext(await findSessionMeta('main'), options.sourceContext), /话题接续与转交/);
  await assert.rejects(routeGroupWork(syncSource, { mode: 'sync', targetSessionId: 'work', task: 'disabled', reason: 'disabled' }, manager), /enabled pilot/);
  console.log('GROUP_ROUTING_VERIFIED: scoped handoff and continuation, stable ownership and retries, confirmed bounded reconsideration, queued return receipt, stale/rejected/off-scope inputs fail closed; no external messages or models.');
} finally { await rm(home, { recursive: true, force: true }); }
