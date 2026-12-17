#!/usr/bin/env node
import { loadConnectorMessageIndex } from '../lib/connector-message-index.mjs';
import assert from 'assert/strict';
import http from 'http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { pathToFileURL } from 'url';

const repoRoot = process.cwd();
const tempHome = await mkdtemp(join(tmpdir(), 'remotelab-feishu-connector-'));
process.env.HOME = tempHome;
delete process.env.REMOTELAB_INSTANCE_ROOT;
delete process.env.LARKSUITE_CLI_CONFIG_DIR;

const { selectAssistantReplyEvent } = await import(pathToFileURL(join(repoRoot, 'lib', 'reply-selection.mjs')).href);
const { waitForReplyPublication } = await import(pathToFileURL(join(repoRoot, 'lib', 'reply-publication-client.mjs')).href);

const {
  DEFAULT_SESSION_SYSTEM_PROMPT,
  addProcessingReaction,
  buildSessionDescription,
  createRuntimeContext,
  buildRemoteLabMessage,
  claimConnectorPidLock,
  compileFeishuReplyText,
  ensureAuthCookie,
  enrichSummaryWithSenderProfile,
  ensureAllowedSendersFile,
  extractLocalCommand,
  submitRemoteLabRequest,
  handleMessage,
  isAllowedByPolicy,
  initializeFeishuInstanceRuntime,
  loadConfig,
  loadPersistedAccessState,
  loadRemoteLabReplyAttachment,
  normalizeReplyText,
  releaseConnectorPidLock,
  resolveFeishuMessageAttachments,
  resolveFeishuRuntimeSelection,
  resolveFeishuOutboundFileType,
  buildFeishuPostContent,
  buildExternalTriggerId,
  buildMessageSourceContext,
  buildSessionSourceContext,
  findFeishuThreadSessionBinding,
  recordFeishuThreadSessionBinding,
  sendFeishuAttachment,
  sendFeishuText,
  processSourceDeliveryOnce,
  startSourceDeliveryPoller,
  stopSourceDeliveryPoller,
  summarizeEvent,
} = await import(pathToFileURL(join(repoRoot, 'scripts', 'feishu-connector.mjs')).href);

let userProfileLookups = 0;
const userProfileRuntime = {
  config: { apiTimeoutMs: 1_000 },
  userProfileCache: new Map(),
  appClient: {
    contact: { v3: { user: { get: async (payload) => {
      userProfileLookups += 1;
      assert.equal(payload.params.user_id_type, 'open_id');
      assert.equal(payload.path.user_id, 'ou_profile_1');
      return { code: 0, data: { user: { name: '酒嘉年', en_name: 'Jianian Jiu' } } };
    } } } },
  },
};
const profileSummary = await enrichSummaryWithSenderProfile(userProfileRuntime, {
  sender: { senderType: 'user', openId: 'ou_profile_1' },
});
assert.equal(profileSummary.sender.name, '酒嘉年');
assert.equal(profileSummary.sender.englishName, 'Jianian Jiu');
assert.equal(
  buildSessionSourceContext(profileSummary).sender.englishName,
  'Jianian Jiu',
  'the normalized source context should carry the readable Feishu profile to identity resolution',
);
await enrichSummaryWithSenderProfile(userProfileRuntime, {
  sender: { senderType: 'user', openId: 'ou_profile_1' },
});
assert.equal(userProfileLookups, 1, 'Feishu user profiles should be cached by openId');
for (const [status, code, reason, retryable] of [
  [400, 41050, 'not_visible_or_name_empty', false],
  [400, 99991672, 'missing_scope', false],
  [503, 0, 'directory_lookup_failed', true],
]) {
  const user = { get: async () => { throw Object.assign(new Error('private error'), {
    response: { status, data: { code } },
  }); } };
  const failed = await enrichSummaryWithSenderProfile({ config: {}, appClient: { contact: { v3: { user } } } },
    { sender: { senderType: 'user', openId: 'fixture-unavailable' } });
  assert.equal(failed.sender.name, '');
  assert.equal(failed.sender.nameResolution.status, 'failed');
  assert.equal(failed.sender.nameResolution.reason, reason);
  assert.equal(failed.sender.nameResolution.retryable, retryable);
}

const connectorLauncherSource = await readFile(join(repoRoot, 'scripts', 'feishu-connector.mjs'), 'utf8');
assert.ok(
  connectorLauncherSource.indexOf('await claimConnectorPidLock(config.storageDir)')
    < connectorLauncherSource.indexOf('await initializeFeishuInstanceRuntime(config)'),
  'connector startup must claim its single-process lock before writing the shared lark-cli profile',
);

let initializedRuntimeProfile = null;
await initializeFeishuInstanceRuntime({
  appId: 'cli_runtime_test',
  appSecret: 'runtime_secret',
  region: 'feishu-cn',
  sessionFolder: tempHome,
}, {
  ensureProfile: async (options) => {
    initializedRuntimeProfile = options;
    return { configDir: options.configDir, appId: options.appId };
  },
});
assert.equal(initializedRuntimeProfile.configDir, join(tempHome, 'config', 'lark-cli'));
assert.equal(initializedRuntimeProfile.appId, 'cli_runtime_test');
assert.equal(initializedRuntimeProfile.appSecret, 'runtime_secret');
assert.equal(initializedRuntimeProfile.brand, 'feishu');
assert.equal(initializedRuntimeProfile.profileName, 'default');
assert.equal(initializedRuntimeProfile.legacyConfigDir, '');
assert.equal(initializedRuntimeProfile.cliPath, join(repoRoot, 'node_modules', '.bin', 'lark-cli'));

const runtime = {
  config: { responsePolicy: { group: 'mention_only' },
    groups: { chat_test_1: { responseMode: 'all' }, chat_post_1: { responseMode: 'all' },
      chat_image_1: { responseMode: 'all' }, chat_unknown_1: { responseMode: 'all' } } },
  processingMessageIds: new Set(),
  storagePaths: {
    handledMessagesPath: '/tmp/remotelab-feishu-connector-test-handled.json',
  },
};

let publicationPolls = 0;
const noTimeoutPublication = await waitForReplyPublication(async () => {
  publicationPolls += 1;
  return {
    response: { ok: true },
    json: {
      replyPublication: publicationPolls < 3
        ? { state: 'pending' }
        : { state: 'ready', payload: { text: 'done' } },
    },
  };
}, 'session_poll_test', 'response_poll_test', {
  timeoutMs: 0,
  intervalMs: 1,
});
assert.equal(noTimeoutPublication.state, 'ready');
assert.equal(publicationPolls, 3, 'timeoutMs=0 should wait until a terminal reply publication');

const summary = {
  messageId: 'msg_test_1',
  chatId: 'chat_test_1',
  messageType: 'text',
  sender: {
    senderType: 'user',
  },
};

const accepted = await handleMessage(runtime, summary, 'test', {
  submitRemoteLabRequest: async () => ({ sessionId: 'session_test_1', runId: 'run_test_1', requestId: 'request_test_1' }),
  sendFeishuText: async () => { throw new Error('admission must not send a reply'); },
});
assert.equal(accepted.sessionId, 'session_test_1');

// Opt-in Demo greeting reaches the ordinary Session admission path exactly like follow-ups.
{
  const directory=join(tempHome,'demo-workflow-test');
  const demoConfig={chatId:'oc_demo',tenantKey:'tenantA',directory,endsAt:Date.now()+60000,deskUrl:'https://test.example/desk',workflowEntry:'/tmp/live-round.mjs'};
  const demoRuntime={...runtime,config:{...runtime.config,demoCheckin:demoConfig,groups:{oc_demo:{responseMode:'all'}}}};
  const hello={chatId:'oc_demo',chatType:'topic',chatMode:'topic',groupMessageType:'thread',threadId:'omt_demo',rootId:'om_demoroot',messageType:'text',messageId:'om_demoroot',messageText:'Hello',sender:{senderType:'user',tenantKey:'tenantA',isInternal:true}};
  const admitted=[];const direct=[];
  const helpers={enrichSummaryWithChatMetadata:async(_r,s)=>s,submitRemoteLabRequest:async(_r,s)=>{admitted.push(s);return {sessionId:'same-topic-session'};},queueFeishuReply:async(_r,_s,t)=>{direct.push(t); return {ok:true};}};
  assert.equal((await handleMessage(demoRuntime,hello,'test',helpers)).sessionId,'same-topic-session');
  assert.equal((await handleMessage(demoRuntime,{...hello,rootId:hello.messageId,parentId:hello.messageId,messageId:'om_q',messageText:'为什么七个关节？'},'test',helpers)).sessionId,'same-topic-session');
  await handleMessage(demoRuntime,{...hello,rootId:hello.messageId,parentId:hello.messageId,messageId:'om_dup',messageText:'/demo'},'test',helpers);
  assert.equal(admitted.length,2);assert.equal(direct.length,1);assert.match(direct[0],/已接入 Demo/);
  console.log('ok - Demo Hello and free question use ordinary topic submission, duplicate only returns receipt');
}

let mergeForwardSubmissions = 0;
const mergeForwardRoot = {
  ...summary,
  messageId: 'msg_merge_forward_root_1',
  chatType: 'group',
  messageType: 'merge_forward',
  rawContent: 'Merged and Forwarded Message',
};
const forwardedMainline = await handleMessage(runtime, mergeForwardRoot, 'test', {
  submitRemoteLabRequest: async () => {
    mergeForwardSubmissions += 1;
    return { sessionId: 'session_merge_forward_mainline' };
  },
});
assert.equal(forwardedMainline.sessionId, 'session_merge_forward_mainline');
assert.equal(mergeForwardSubmissions, 1, 'an opted-in mainline merge-forward reaches the Session for judgment');
const forwardedTopic = await handleMessage(runtime, {
  ...mergeForwardRoot, threadId: 'thread_merge_forward_1',
}, 'test', {
  addProcessingReaction: async () => null,
  submitRemoteLabRequest: async (_runtime, inboundSummary) => {
    mergeForwardSubmissions += 1;
    assert.equal(inboundSummary.conversationKind, 'thread');
    assert.equal(inboundSummary.replyInThread, true);
    return { sessionId: 'session_merge_forward_topic' };
  },
});
assert.equal(forwardedTopic.sessionId, 'session_merge_forward_topic');
assert.equal(mergeForwardSubmissions, 2, 'forwarded messages inside a topic reach its Session');

let mergeForwardReplySummary;
const mergeForwardReply = await handleMessage(runtime, {
  ...summary,
  messageId: 'msg_merge_forward_reply_1',
  chatType: 'group',
  threadId: 'thread_merge_forward_1',
  rootId: 'msg_merge_forward_root_1',
  parentId: 'msg_merge_forward_root_1',
  messageType: 'text',
  messageText: '分析上面转发的内容',
  textPreview: '分析上面转发的内容',
}, 'test', {
  addProcessingReaction: async () => null,
  submitRemoteLabRequest: async (_runtime, inboundSummary) => {
    mergeForwardReplySummary = inboundSummary;
    return { sessionId: 'session_merge_forward_reply_1' };
  },
});
assert.equal(mergeForwardReply.sessionId, 'session_merge_forward_reply_1');
assert.equal(mergeForwardReplySummary.conversationKind, 'thread');
assert.equal(mergeForwardReplySummary.replyInThread, true, 'the first reply keeps the normal topic admission path');

await assert.rejects(handleMessage(runtime, summary, 'test', {
  submitRemoteLabRequest: async () => { throw new Error('control plane offline'); },
}), /offline/, 'Inbox must retain failed handoffs for recovery');

const connectorLockDir = join(tempHome, 'connector-lock');
const claimedLock = await claimConnectorPidLock(connectorLockDir, 54321);
assert.equal(claimedLock.processId, 54321, 'pid lock should return the claimed process id');
assert.equal(
  (await readFile(claimedLock.pidPath, 'utf8')).trim(),
  '54321',
  'pid lock should persist the claimed pid',
);
await releaseConnectorPidLock(claimedLock);

await writeFile(claimedLock.pidPath, `${process.pid}\n`);
await assert.rejects(
  claimConnectorPidLock(connectorLockDir, 65432),
  /already running/,
  'pid lock should reject when another live connector already owns the lock',
);

await writeFile(claimedLock.pidPath, '999999\n');
const recoveredLock = await claimConnectorPidLock(connectorLockDir, 65432);
assert.equal(
  (await readFile(recoveredLock.pidPath, 'utf8')).trim(),
  '65432',
  'pid lock should recover stale lock files',
);
await releaseConnectorPidLock(recoveredLock);



const imageSummary = summarizeEvent({
  event_id: 'evt_image_1',
  event_type: 'im.message.receive_v1',
  tenant_key: 'tenant_image_1',
  sender: {
    sender_id: { open_id: 'ou_image_1' },
    sender_type: 'user',
    tenant_key: 'tenant_image_1',
  },
  message: {
    chat_id: 'chat_image_1',
    chat_type: 'group',
    message_id: 'msg_image_1',
    message_type: 'image',
    content: JSON.stringify({ image_key: 'img_v2_1' }),
  },
});

assert.equal(imageSummary.textPreview, '', 'image payloads should not fake a text preview');
assert.equal(imageSummary.contentSummary, 'Image attachment');
assert.deepEqual(imageSummary.contentKeys, ['image_key']);
assert.deepEqual(imageSummary.imageKeys, ['img_v2_1']);

let resourceDownloadPayload = null;
const pngBuffer = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const imageAttachments = await resolveFeishuMessageAttachments({
  publishRemoteLabAsset: async ({ body, mimeType, originalName, sessionId }) => {
    const chunks = [];
    for await (const chunk of body) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    assert.equal(sessionId, 'session_image_asset_test');
    assert.equal(mimeType, 'image/png');
    assert.equal(originalName, 'drawing.png');
    assert.deepEqual(Buffer.concat(chunks), pngBuffer);
    return {
      id: 'fasset_aaaaaaaaaaaaaaaaaaaaaaaa',
      originalName,
      mimeType,
      sizeBytes: pngBuffer.length,
    };
  },
  appClient: {
    im: {
      v1: {
        messageResource: {
          get: async (payload) => {
            resourceDownloadPayload = payload;
            return {
              headers: {
                'content-type': 'application/octet-stream',
                'content-disposition': 'attachment; filename="drawing.png"',
              },
              getReadableStream: () => Readable.from([pngBuffer]),
            };
          },
        },
      },
    },
  },
}, imageSummary, { sessionId: 'session_image_asset_test' });

assert.deepEqual(resourceDownloadPayload, {
  params: { type: 'image' },
  path: { message_id: 'msg_image_1', file_key: 'img_v2_1' },
});
assert.equal(imageAttachments.failures.length, 0, 'image resource downloads should not report failures on success');
assert.equal(imageAttachments.attachments.length, 1);
assert.equal(imageAttachments.attachments[0].mimeType, 'image/png', 'image MIME type should be detected from bytes when Feishu returns octet-stream');
assert.equal(imageAttachments.attachments[0].originalName, 'drawing.png');
assert.equal(imageAttachments.attachments[0].assetId, 'fasset_aaaaaaaaaaaaaaaaaaaaaaaa');
assert.equal('data' in imageAttachments.attachments[0], false, 'Feishu ingress must not inline base64 bytes into the session message');

const mixedResourceSummary = summarizeEvent({
  message: {
    chat_id: 'chat_media_partial_1',
    chat_type: 'p2p',
    message_id: 'msg_media_partial_1',
    message_type: 'media',
    content: JSON.stringify({
      file_key: 'file_media_failed_1',
      image_key: 'img_media_cover_1',
      file_name: 'clip.mp4',
    }),
  },
});
const mixedResourceDownloadTypes = [];
const mixedResourceResolution = await resolveFeishuMessageAttachments({
  publishRemoteLabAsset: async ({ body, mimeType }) => {
    for await (const _chunk of body) { /* consume the bounded stream */ }
    return {
      id: 'fasset_media_cover_1',
      originalName: 'cover.png',
      mimeType,
      sizeBytes: pngBuffer.length,
    };
  },
  appClient: {
    im: {
      v1: {
        messageResource: {
          get: async ({ params, path }) => {
            mixedResourceDownloadTypes.push({ fileKey: path.file_key, type: params.type });
            if (path.file_key === 'file_media_failed_1') {
              throw new Error('simulated media download failure');
            }
            return {
              headers: { 'content-type': 'image/png' },
              getReadableStream: () => Readable.from([pngBuffer]),
            };
          },
        },
      },
    },
  },
}, mixedResourceSummary, { sessionId: 'session_media_partial_1' });
assert.deepEqual(mixedResourceDownloadTypes, [
  { fileKey: 'file_media_failed_1', type: 'media' },
  { fileKey: 'img_media_cover_1', type: 'image' },
]);
assert.equal(mixedResourceResolution.attachments.length, 1, 'one failed resource must not discard successful siblings');
assert.equal(mixedResourceResolution.failures.length, 1);
const partialMixedResourceSummary = {
  ...mixedResourceSummary,
  attachmentDownloadFailures: mixedResourceResolution.failures,
};
assert.equal(buildMessageSourceContext(partialMixedResourceSummary).ingestion.status, 'partial');
assert.doesNotMatch(buildRemoteLabMessage(partialMixedResourceSummary), /Feishu source reference:/);
assert.equal(buildMessageSourceContext(partialMixedResourceSummary).ingestion.failedResourceCount, 1);

const richPostSummary = summarizeEvent({
  event_id: 'evt_post_1',
  event_type: 'im.message.receive_v1',
  tenant_key: 'tenant_post_1',
  sender: {
    sender_id: { open_id: 'ou_post_1' },
    sender_type: 'user',
    tenant_key: 'tenant_post_1',
  },
  message: {
    chat_id: 'chat_post_1',
    chat_type: 'group',
    message_id: 'msg_post_1',
    message_type: 'post',
    content: JSON.stringify({
      title: 'Weekly update',
      content: [[
        { tag: 'text', text: 'Alpha milestone' },
        { tag: 'text', text: 'Beta follow-up' },
      ]],
    }),
  },
});

assert.match(richPostSummary.contentSummary, /Rich text post/i);
assert.match(richPostSummary.contentSummary, /Weekly update/i);
assert.equal(richPostSummary.messageText, 'Weekly update\nAlpha milestoneBeta follow-up');

let richPostRemoteLabMessage = '';
await handleMessage(runtime, richPostSummary, 'test', {
  submitRemoteLabRequest: async (_runtime, postSummary) => {
    richPostRemoteLabMessage = buildRemoteLabMessage(postSummary);
    return { sessionId: 'session_test_post' };
  },
});
assert.match(richPostRemoteLabMessage, /Weekly update/);
assert.match(richPostRemoteLabMessage, /Alpha milestone/);

const richPostImageSummary = summarizeEvent({
  event_id: 'evt_post_image_1',
  event_type: 'im.message.receive_v1',
  tenant_key: 'tenant_post_image_1',
  sender: {
    sender_id: { open_id: 'ou_post_image_1' },
    sender_type: 'user',
    tenant_key: 'tenant_post_image_1',
  },
  message: {
    chat_id: 'chat_post_image_1',
    chat_type: 'group',
    message_id: 'msg_post_image_1',
    message_type: 'post',
    content: JSON.stringify({
      content: [[
        { tag: 'img', image_key: 'img_post_v2_1' },
        { tag: 'text', text: ' 这个是主页图' },
      ]],
    }),
  },
});

assert.deepEqual(richPostImageSummary.imageKeys, ['img_post_v2_1']);
assert.equal(richPostImageSummary.messageText, '[image] 这个是主页图');
assert.equal(buildRemoteLabMessage(richPostImageSummary), '[image] 这个是主页图');

const longPostSummary = summarizeEvent({
  event_id: 'evt_post_long_1',
  event_type: 'im.message.receive_v1',
  tenant_key: 'tenant_post_long_1',
  sender: {
    sender_id: { open_id: 'ou_post_long_1' },
    sender_type: 'user',
    tenant_key: 'tenant_post_long_1',
  },
  message: {
    chat_id: 'chat_post_long_1',
    chat_type: 'group',
    message_id: 'msg_post_long_1',
    message_type: 'post',
    mentions: [{
      key: '@_user_1',
      name: 'Rowan',
      id: { open_id: 'ou_rowan_1' },
    }],
    content: JSON.stringify({
      title: '',
      content: [
        [
          { tag: 'at', user_id: '@_user_1', user_name: 'Rowan' },
          { tag: 'text', text: ' 审核该口播稿' },
        ],
        ...Array.from({ length: 12 }, (_unused, index) => [{ tag: 'text', text: `第 ${index + 1} 行` }]),
      ],
    }),
  },
});

assert.equal(
  longPostSummary.messageText.split('\n').length,
  13,
  'rich post extraction should preserve all paragraph lines, not just preview fragments',
);
assert.match(longPostSummary.messageText, /^@Rowan 审核该口播稿/);
assert.match(longPostSummary.messageText, /第 12 行$/);
assert.match(buildRemoteLabMessage(longPostSummary), /第 12 行$/);

const topicSummary = summarizeEvent({
  event_id: 'evt_topic_1',
  event_type: 'im.message.receive_v1',
  tenant_key: 'tenant_topic_1',
  sender: {
    sender_id: { open_id: 'ou_topic_1' },
    sender_type: 'user',
    tenant_key: 'tenant_topic_1',
  },
  message: {
    chat_id: 'chat_topic_1',
    chat_type: 'group',
    group_message_type: 'thread',
    chat_mode: 'group',
    message_id: 'msg_topic_reply_1',
    create_time: '1788451200000',
    update_time: '1788451260000',
    root_id: 'msg_topic_root_1',
    parent_id: 'msg_topic_root_1',
    thread_id: 'thread_topic_1',
    message_type: 'text',
    content: JSON.stringify({ text: 'topic scoped question' }),
  },
});

assert.equal(topicSummary.groupMessageType, 'thread');
assert.equal(topicSummary.threadId, 'thread_topic_1');
assert.equal(
  buildExternalTriggerId(topicSummary),
  'feishu:topic:chat_topic_1:thread_topic_1',
  'topic-group messages should use a topic-scoped RemoteLab session key',
);
assert.deepEqual(buildSessionSourceContext(topicSummary), {
  connector: 'feishu',
  conversationKind: 'topic',
  chatType: 'group',
  chatId: 'chat_topic_1',
  groupMessageType: 'thread',
  chatMode: 'group',
  topicId: 'thread_topic_1',
  threadId: 'thread_topic_1',
  rootId: 'msg_topic_root_1',
  sender: {
    openId: 'ou_topic_1',
    senderType: 'user',
    tenantKey: 'tenant_topic_1',
    isInternal: true,
  },
});
assert.deepEqual(buildMessageSourceContext(topicSummary), {
  connector: 'feishu',
  messageId: 'msg_topic_reply_1',
  messageType: 'text',
  chatType: 'group',
  chatId: 'chat_topic_1',
  conversationKind: 'topic',
  ingestion: {
    status: 'complete',
    resourceCount: 0,
  },
  eventId: 'evt_topic_1',
  createTime: '1788451200000',
  updateTime: '1788451260000',
  messageRevision: '1788451260000',
  sourceReference: {
    kind: 'feishu_message',
    messageId: 'msg_topic_reply_1',
    messageType: 'text',
  },
  tenantKey: 'tenant_topic_1',
  topicId: 'thread_topic_1',
  threadId: 'thread_topic_1',
  rootId: 'msg_topic_root_1',
  parentId: 'msg_topic_root_1',
  groupMessageType: 'thread',
  chatMode: 'group',
  sender: {
    openId: 'ou_topic_1',
    senderType: 'user',
    tenantKey: 'tenant_topic_1',
    isInternal: true,
  },
  contentSummary: 'Text message: topic scoped question',
});
assert.equal(
  buildMessageSourceContext({
    ...topicSummary,
    sender: { ...topicSummary.sender, tenantKey: 'tenant_external_1' },
  }).sender.isInternal,
  false,
  'source context should distinguish external-tenant senders before durable business writes',
);
assert.equal(
  buildExternalTriggerId({ chatType: 'group', chatId: 'chat_topic_1', messageId: 'msg_normal_group_1' }),
  'feishu:group:chat_topic_1',
  'ordinary group messages should keep the original group-level RemoteLab session key',
);

let imageInvokedRemoteLab = false;
await handleMessage(runtime, imageSummary, 'test', {
  submitRemoteLabRequest: async (_runtime, inboundSummary) => {
    imageInvokedRemoteLab = true;
    assert.deepEqual(inboundSummary.imageKeys, ['img_v2_1']);
    assert.equal(buildRemoteLabMessage(inboundSummary), 'Image attachment');
    return { sessionId: 'session_test_image' };
  },
});
assert.equal(imageInvokedRemoteLab, true);
let unknownInvokedRemoteLab = false;
await handleMessage(runtime, {
  chatId: 'chat_unknown_1', chatType: 'group', messageId: 'msg_unknown_1',
  messageType: 'future_feishu_structure', contentSummary: 'Feishu message reference',
  contentKeys: ['payload'], rawContent: JSON.stringify({ payload: { nested: true } }), sender: { openId: 'ou_unknown_1' },
}, 'test', {
  submitRemoteLabRequest: async (_runtime, inboundSummary) => {
    unknownInvokedRemoteLab = true;
    assert.equal(buildMessageSourceContext(inboundSummary).messageId, 'msg_unknown_1');
    assert.equal(buildRemoteLabMessage(inboundSummary), 'Feishu message reference');
    return { sessionId: 'session_test_unknown' };
  },
});
assert.equal(unknownInvokedRemoteLab, true);

const authRefreshRuntime = {
  authCookie: 'session_token=stale-cookie',
  authToken: 'stale-token',
  config: { chatBaseUrl: 'http://127.0.0.1:7690' },
  readServiceToken: async () => 'fresh-token',
  loginWithToken: async (_baseUrl, token) => `session_token=${token}`,
};

assert.equal(
  await ensureAuthCookie(authRefreshRuntime, false),
  'session_token=stale-cookie',
  'cached auth cookies should be reused when no refresh is needed',
);

assert.equal(
  await ensureAuthCookie(authRefreshRuntime, true),
  'session_token=fresh-token',
  'forced auth refresh should re-read the current service token before logging in again',
);
assert.equal(authRefreshRuntime.authToken, 'fresh-token');
assert.equal(authRefreshRuntime.authCookie, 'session_token=fresh-token');

// Recovery is a property of the login GET. Concurrent startup jobs must
// share one login, and permanent credential failures must surface immediately.
const loginProbe = { statuses: [503, 302, 403, 302], attempts: 0 };
const loginServer = http.createServer((req, res) => {
  const status = loginProbe.statuses[loginProbe.attempts++] || 500;
  res.writeHead(status, status === 302 ? { 'set-cookie': 'session_token=ready; HttpOnly' } : {});
  res.end();
});
await new Promise(resolve => loginServer.listen(0, '127.0.0.1', resolve));
try {
  const runtime = { authToken: 'fixture', readServiceToken: async () => 'fixture',
    config: { chatBaseUrl: `http://127.0.0.1:${loginServer.address().port}` } };
  const cookies = await Promise.all(Array.from({ length: 6 }, () => ensureAuthCookie(runtime)));
  assert.deepEqual(cookies, Array(6).fill('session_token=ready'));
  assert.equal(loginProbe.attempts, 2);
  await assert.rejects(ensureAuthCookie(runtime, true), /status 403/);
  assert.equal(loginProbe.attempts, 3);
  assert.equal(await ensureAuthCookie(runtime), 'session_token=ready');
  assert.equal(loginProbe.attempts, 4);
} finally {
  loginServer.closeAllConnections();
  await new Promise(resolve => loginServer.close(resolve));
}

let attachmentDownloadCookie = '';
const attachmentDownloadServer = http.createServer((req, res) => {
  attachmentDownloadCookie = String(req.headers.cookie || '');
  if (req.url === '/api/assets/fasset_download_test_1/download?download=1') {
    res.writeHead(200, {
      'Content-Type': 'text/csv',
      'Content-Length': Buffer.byteLength('name,value\ntest,1\n'),
    });
    res.end('name,value\ntest,1\n');
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((resolve) => attachmentDownloadServer.listen(0, '127.0.0.1', resolve));
try {
  const address = attachmentDownloadServer.address();
  const downloadedAttachment = await loadRemoteLabReplyAttachment({
    authCookie: 'session_token=asset-cookie',
    config: { chatBaseUrl: `http://127.0.0.1:${address.port}` },
  }, {
    assetId: 'fasset_download_test_1',
    originalName: 'download.csv',
    mimeType: 'text/csv',
    sizeBytes: 18,
  });
  assert.equal(downloadedAttachment.buffer.toString('utf8'), 'name,value\ntest,1\n');
  assert.equal(downloadedAttachment.filename, 'download.csv');
  assert.equal(downloadedAttachment.mimeType, 'text/csv');
  assert.equal(attachmentDownloadCookie, 'session_token=asset-cookie');
} finally {
  await new Promise((resolve) => attachmentDownloadServer.close(resolve));
}

assert.equal(normalizeReplyText('  \n\n  '), '');
assert.equal(normalizeReplyText('  hello\r\n'), 'hello');
assert.equal(normalizeReplyText(' <private>internal only</private> '), '');
assert.equal(normalizeReplyText('  😺 hello [委屈]\r\n'), '😺 hello [委屈]');
assert.equal(normalizeReplyText('好的😺，我来处理。'), '好的😺，我来处理。');

let feishuCreatePayload = null;
let feishuReplyPayload = null;
let feishuImagePayload = null;
let feishuFilePayload = null;
const fakeSendRuntime = {
  appClient: {
    im: {
      v1: {
        image: {
          create: async (payload) => {
            feishuImagePayload = payload;
            return { image_key: 'img_formula_uploaded_1' };
          },
        },
        file: {
          create: async (payload) => {
            feishuFilePayload = payload;
            return { file_key: 'file_uploaded_1' };
          },
        },
        message: {
          create: async (payload) => {
            feishuCreatePayload = payload;
            return { code: 0, data: { message_id: 'out_create_1' } };
          },
          reply: async (payload) => {
            feishuReplyPayload = payload;
            return { code: 0, data: { message_id: 'out_reply_1', thread_id: 'thread_topic_1' } };
          },
        },
      },
    },
  },
};

await sendFeishuText(fakeSendRuntime, topicSummary, 'topic answer', 'uuid-topic-1');
assert.equal(feishuReplyPayload?.path?.message_id, 'msg_topic_reply_1');
assert.equal(feishuReplyPayload?.data?.reply_in_thread, true);
assert.equal(feishuReplyPayload?.data?.uuid, 'uuid-topic-1');
assert.equal(feishuReplyPayload?.data?.msg_type, 'post');
assert.match(feishuReplyPayload?.data?.content || '', /topic answer/);
assert.equal(feishuCreatePayload, null, 'topic-group replies should not fall back to chat-level create sends');

const usLiteral = '<private>literal markup</private>\nArtifacts:\n- /literal/example';
await sendFeishuText(fakeSendRuntime, { ...topicSummary, literalText: true }, usLiteral, 'uuid-agy-literal');
assert.equal(feishuReplyPayload.data.msg_type, 'text');
assert.equal(JSON.parse(feishuReplyPayload.data.content).text, usLiteral);
assert.equal(feishuReplyPayload.data.reply_in_thread, true);

feishuReplyPayload = null;
await sendFeishuText(fakeSendRuntime, {
  chatId: 'chat_topic_1',
  messageId: 'msg_topic_anchor_only',
  topicId: 'topic_explicit_1',
}, 'explicit topic answer', 'uuid-topic-explicit');
assert.equal(feishuReplyPayload?.path?.message_id, 'msg_topic_anchor_only');
assert.equal(feishuReplyPayload?.data?.reply_in_thread, true);

feishuCreatePayload = null;
feishuReplyPayload = null;
await sendFeishuText(
  fakeSendRuntime,
  topicSummary,
  'topic answer with long idempotency key',
  'feishu:msg:feishu:topic:chat_topic_1:thread_topic_1:0:content:'.repeat(3),
);
assert.match(feishuReplyPayload?.data?.uuid || '', /^rl_[a-f0-9]{32}$/);
assert.ok(
  (feishuReplyPayload?.data?.uuid || '').length <= 50,
  'long connector idempotency keys should be compressed before calling Feishu',
);
const replyKey = async key => {
  await sendFeishuText(fakeSendRuntime, topicSummary, 'reply', key);
  return feishuReplyPayload.data.uuid;
};
const boundary = 'a'.repeat(50);
assert.equal(await replyKey(boundary), boundary);
for (const length of [51, 54, 64]) {
  const key = 'a'.repeat(length);
  const first = await replyKey(key);
  assert.match(first, /^rl_[a-f0-9]{32}$/);
  assert.equal(first, await replyKey(key));
  assert.notEqual(first, await replyKey(key.slice(0, -1) + 'b'));
}

feishuCreatePayload = null;
feishuReplyPayload = null;
await sendFeishuText(
  fakeSendRuntime,
  { chatType: 'group', chatId: 'chat_regular_1', messageId: 'msg_regular_1' },
  'regular answer',
  'uuid-regular-1',
);
assert.equal(feishuCreatePayload, null, 'ordinary group replies quote the source instead of creating another root');
assert.equal(feishuReplyPayload?.path?.message_id, 'msg_regular_1');
assert.equal(feishuReplyPayload?.data?.reply_in_thread, false);
assert.equal(feishuReplyPayload?.data?.msg_type, 'post');
assert.equal(feishuReplyPayload?.data?.uuid, 'uuid-regular-1');

feishuCreatePayload = null;
feishuImagePayload = null;
await sendFeishuText(
  fakeSendRuntime,
  { chatType: 'group', chatId: 'chat_regular_1', messageId: 'msg_regular_formula_1' },
  '$$\\frac{a_b}{c^2}$$',
  'uuid-regular-formula-1',
);
assert.equal(feishuImagePayload, null, 'ordinary replies must not upload formula images');
assert.deepEqual(
  JSON.parse(feishuReplyPayload?.data?.content || '{}').zh_cn.content,
  [[{ tag: 'text', text: '(a_b)/(c²)' }]],
);

feishuImagePayload = null;
await sendFeishuText(
  fakeSendRuntime,
  { chatType: 'group', chatId: 'chat_regular_1', messageId: 'msg_short_formula' },
  '$$x^2$$',
  'uuid-short-formula',
);
assert.equal(feishuImagePayload, null, 'short display formulas do not upload an image');
assert.deepEqual(JSON.parse(feishuReplyPayload.data.content).zh_cn.content,
  [[{ tag: 'text', text: 'x²' }]]);

assert.equal(resolveFeishuOutboundFileType({ originalName: 'report.xlsx' }), 'xls');
assert.equal(resolveFeishuOutboundFileType({ mimeType: 'application/pdf' }), 'pdf');
assert.equal(resolveFeishuOutboundFileType({ originalName: 'archive.zip' }), 'stream');

feishuCreatePayload = null;
feishuImagePayload = null;
await sendFeishuAttachment(
  fakeSendRuntime,
  { chatType: 'group', chatId: 'chat_regular_1', messageId: 'msg_image_reply_1' },
  {
    originalName: 'preview.png',
    mimeType: 'image/png',
    data: Buffer.from('small-png').toString('base64'),
  },
  'uuid-image-attachment-1',
);
assert.equal(feishuImagePayload?.data?.image_type, 'message');
assert.ok(Buffer.isBuffer(feishuImagePayload?.data?.image));
assert.equal(feishuCreatePayload, null);
assert.equal(feishuReplyPayload?.path?.message_id, 'msg_image_reply_1');
assert.equal(feishuReplyPayload?.data?.reply_in_thread, false);
assert.equal(feishuReplyPayload?.data?.msg_type, 'image');
assert.equal(feishuReplyPayload?.data?.uuid, 'uuid-image-attachment-1');
assert.deepEqual(JSON.parse(feishuReplyPayload?.data?.content || '{}'), {
  image_key: 'img_formula_uploaded_1',
});

feishuReplyPayload = null;
feishuFilePayload = null;
await sendFeishuAttachment(
  fakeSendRuntime,
  topicSummary,
  {
    originalName: 'report.pdf',
    mimeType: 'application/pdf',
    data: Buffer.from('%PDF-test').toString('base64'),
  },
  'uuid-file-attachment-1',
);
assert.equal(feishuFilePayload?.data?.file_type, 'pdf');
assert.equal(feishuFilePayload?.data?.file_name, 'report.pdf');
assert.ok(Buffer.isBuffer(feishuFilePayload?.data?.file));
assert.equal(feishuReplyPayload?.path?.message_id, topicSummary.messageId);
assert.equal(feishuReplyPayload?.data?.msg_type, 'file');
assert.equal(feishuReplyPayload?.data?.reply_in_thread, true);
assert.equal(feishuReplyPayload?.data?.uuid, 'uuid-file-attachment-1');
assert.deepEqual(JSON.parse(feishuReplyPayload?.data?.content || '{}'), {
  file_key: 'file_uploaded_1',
});

const sourceDeliveryRequests = [];
const quoteIndexPath = join(tempHome, 'quote-message-index.json');
const quoteWorker = { ...fakeSendRuntime, config: { sourceRouteId: 'quote', storageDir: join(tempHome, 'quote-worker') },
  storagePaths: { messageIndexPath: quoteIndexPath },
  quickParticipation: { rememberBotReply: (_target, _messageId, _text, threadId) => {
    assert.equal(threadId, '', 'an inline quote stays in mainline reaction context');
  } } };
await processSourceDeliveryOnce(quoteWorker, {
  requestRemoteLab: async path => ({ response: { ok: true }, json: path === '/api/source-deliveries/claim'
    ? { claim: { leaseId: 'quote-lease', delivery: { id: 'quote-delivery', kind: 'content', sessionId: 'quote-session',
      target: { chatId: 'quote-chat', chatType: 'group', conversationKind: 'main', messageId: 'quote-source' }, text: 'quoted result' } } }
    : { delivery: { state: 'delivered' } } }),
});
const quoteIndex = Object.values((await loadConnectorMessageIndex(quoteIndexPath)).records);
assert.equal(quoteIndex.length, 1, 'a provider thread hint cannot bind the mainline Session as a Thread');
assert.equal(quoteIndex[0].direction, 'outbound');
assert.equal(quoteIndex[0].conversationKind, 'main');
assert.equal(quoteIndex[0].sourceMessageId, 'quote-source');
for (const [target, threaded, quote] of [
  [{ chatType: 'group', conversationKind: 'main', messageId: 'source' }, false, true],
  [{ chatType: 'group', conversationKind: 'thread', messageId: 'source', replyInThread: true }, true, true],
  [{ chatType: 'group' }, false, false],
  [{ chatType: 'p2p', conversationKind: 'main', messageId: 'source' }, false, false],
  [{ chatType: 'private', messageId: 'source' }, false, false],
]) {
  for (const kind of ['post', 'file']) {
    feishuCreatePayload = null; feishuReplyPayload = null;
    const targetSummary = { chatId: 'matrix-chat', ...target };
    if (kind === 'post') await sendFeishuText(fakeSendRuntime, targetSummary, 'quoted answer', `matrix-${kind}`);
    else await sendFeishuAttachment(fakeSendRuntime, targetSummary,
      { originalName: 'result.txt', mimeType: 'text/plain', data: Buffer.from('result').toString('base64') }, `matrix-${kind}`);
    const sent = quote ? feishuReplyPayload : feishuCreatePayload;
    assert.equal(quote ? feishuCreatePayload : feishuReplyPayload, null, 'one provider operation per part');
    assert.equal(sent.data.msg_type, kind);
    if (quote) {
      assert.equal(sent.path.message_id, 'source');
      assert.equal(sent.data.reply_in_thread, threaded);
    } else assert.equal(sent.data.receive_id, 'matrix-chat');
  }
}
// Feishu rejects an mp4/opus upload sent as a generic file (230055).
for (const [filename, mimeType, fileType, messageType] of [
  ['clip.mp4', 'video/mp4', 'mp4', 'media'],
  ['voice.opus', 'audio/opus', 'opus', 'audio'],
]) {
  for (const threaded of [false, true]) {
    await sendFeishuAttachment(fakeSendRuntime,
      threaded ? topicSummary : { chatId: 'chat-media', messageId: 'message-media' },
      { originalName: filename, mimeType, data: Buffer.from('media fixture').toString('base64') },
      `media-${filename}-${threaded}`);
    const sent = threaded ? feishuReplyPayload : feishuCreatePayload;
    assert.equal(feishuFilePayload.data.file_type, fileType);
    assert.equal(sent.data.msg_type, messageType, 'upload and message types must agree');
    assert.equal(JSON.parse(sent.data.content).file_key, 'file_uploaded_1');
  }
}

const sourceDeliveryRuntime = { config: { sourceRouteId: 'bot-alpha', storageDir: join(tempHome, 'delivery-worker'),
  projectLinks: [{ projectId: 'delivery-pilot', discussionChatId: 'chat_discussion_1',
    workChatId: 'chat_topic_1', workToDiscussionContext: 'full' }] } };
const sourceDeliveryResult = await processSourceDeliveryOnce(sourceDeliveryRuntime, {
  requestRemoteLab: async (path, options = {}) => {
    sourceDeliveryRequests.push({ path, options });
    if (path === '/api/source-deliveries/claim') {
      return {
        response: { ok: true },
        json: {
          claim: {
            leaseId: 'lease_123',
            delivery: {
              id: 'srcd_000000000000000000000001_0',
              responseId: 'trigger:trg_1',
              kind: 'content',
              text: '今天日期：2026-07-27',
              target: {
                chatId: 'chat_topic_1',
                messageId: 'msg_topic_reply_1',
                topicId: 'thread_topic_1',
                threadId: 'thread_topic_1',
              },
            },
          },
        },
      };
    }
    return {
      response: { ok: true },
      json: { delivery: { id: 'srcd_000000000000000000000001_0', state: 'delivered' } },
    };
  },
  sendFeishuText: async (_runtime, target, text, deliveryId) => {
    assert.equal(target.messageId, 'msg_topic_reply_1');
    assert.equal(target.threadId, 'thread_topic_1');
    assert.equal(text, '今天日期：2026-07-27');
    assert.equal(deliveryId, 'srcd_000000000000000000000001_0');
    return { message_id: 'om_source_delivery_out' };
  },
});
assert.equal(sourceDeliveryResult.state, 'delivered');
assert.equal(sourceDeliveryRequests[0].options.body.sourceRouteId, 'bot-alpha');
assert.equal(sourceDeliveryRequests[0].options.body.waitMs, 0);
assert.equal(sourceDeliveryRequests[1].path, '/api/source-deliveries/srcd_000000000000000000000001_0/complete');
assert.equal(sourceDeliveryRequests[1].options.body.externalId, 'om_source_delivery_out');
const { loadLinkedFeishuProjectContext } = await import('../connectors/feishu/linked-project-context.mjs');
const deliveredProjectContext = await loadLinkedFeishuProjectContext(sourceDeliveryRuntime,
  { chatId: 'chat_discussion_1', createTime: String(Date.now() + 1000) });
assert.deepEqual(deliveredProjectContext.messages.map(entry => [entry.messageId, entry.text]),
  [['om_source_delivery_out', '今天日期：2026-07-27']],
  'a confirmed work-chat reply becomes visible to the linked discussion on its next turn');

const reactionDeliveryRequests = [];
const { createFeishuReadReactionStore } = await import('../connectors/feishu/read-reactions.mjs');
const reactionStore = createFeishuReadReactionStore(join(tempHome, 'reaction-delivery-worker'));
await reactionStore.add('om_source_reaction', async () => ({ reactionId: 'temporary_reaction' }));
const removedReactions = [];
const reactionOrder = [];
const reactionDeliveryResult = await processSourceDeliveryOnce({
  config: { sourceRouteId: 'bot-alpha', storageDir: join(tempHome, 'reaction-delivery-worker') },
}, {
  requestRemoteLab: async (path, options = {}) => {
    reactionDeliveryRequests.push({ path, options });
    if (path === '/api/source-deliveries/claim') return { response: { ok: true }, json: { claim: {
      leaseId: 'lease_reaction', delivery: {
        id: 'srcd_000000000000000000000002_0', kind: 'reaction', emojiType: 'THANKS', text: '',
        target: { chatId: 'chat_group', messageId: 'om_source_reaction', conversationKind: 'main' },
      },
    } } };
    return { response: { ok: true }, json: { delivery: { state: 'delivered' } } };
  },
  addProcessingReaction: async (_runtime, target, emojiType) => {
    reactionOrder.push('final-added');
    assert.equal(target.messageId, 'om_source_reaction');
    assert.equal(emojiType, 'THANKS');
    return { reactionId: 'reaction_receipt' };
  },
  removeProcessingReaction: async (_runtime, messageId, reactionId) => {
    reactionOrder.push('temporary-removed');
    removedReactions.push([messageId, reactionId]);
  },
  sendFeishuText: async () => { throw new Error('reaction directive must not become text'); },
});
assert.equal(reactionDeliveryResult.state, 'delivered');
assert.equal(reactionDeliveryRequests[1].options.body.externalId, 'reaction_receipt');
assert.equal(reactionDeliveryRequests[1].options.body.messageId, '');
assert.deepEqual(removedReactions, [], 'social feedback does not end processing');
assert.deepEqual(reactionOrder, ['final-added']);
assert.equal(await reactionStore.remove('om_source_reaction', async () => {}), true,
  'processing remains owned by its terminal cleanup');

let longPollSignal;
const longPollRuntime = {};
const longPollLoop = startSourceDeliveryPoller(longPollRuntime, {
  processOnce: async (_runtime, options) => {
    longPollSignal = options.signal;
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
  },
});
await Promise.resolve();
assert.equal(longPollSignal?.aborted, false);
assert.equal(stopSourceDeliveryPoller(longPollRuntime), true);
await longPollLoop;
assert.equal(longPollSignal.aborted, true, 'shutdown aborts the outstanding long claim');
assert.equal(longPollRuntime.sourceDeliveryPollPromise, null);



const explicitArtifactReply = await selectAssistantReplyEvent([
  {
    seq: 2,
    type: 'message',
    role: 'assistant',
    runId: 'run_test_2',
    requestId: 'request_test_2',
    content: 'The real summary reply.',
  },
  {
    seq: 3,
    type: 'message',
    role: 'assistant',
    runId: 'run_test_2',
    requestId: 'request_test_2',
    content: '[x] Inspect\n[x] Reply',
    messageKind: 'todo_list',
  },
], {
  match: (event) => event.runId === 'run_test_2',
});
assert.equal(explicitArtifactReply?.seq, 2, 'reply selection should skip explicit todo artifacts');

const hydratedLegacyReply = await selectAssistantReplyEvent([
  {
    seq: 2,
    type: 'message',
    role: 'assistant',
    runId: 'run_test_3',
    requestId: 'request_test_3',
    content: '',
    bodyAvailable: true,
    bodyLoaded: false,
  },
  {
    seq: 3,
    type: 'message',
    role: 'assistant',
    runId: 'run_test_3',
    requestId: 'request_test_3',
    content: '[x] Inspect\n[x] Reply',
  },
], {
  match: (event) => event.runId === 'run_test_3',
  hydrate: async (event) => ({
    ...event,
    content: 'Hydrated substantive reply.',
    bodyLoaded: true,
  }),
});
assert.equal(hydratedLegacyReply?.seq, 2, 'reply selection should fall back past a trailing legacy checklist');

const attachmentTextReply = await selectAssistantReplyEvent([
  {
    seq: 2,
    type: 'message',
    role: 'assistant',
    runId: 'run_test_4',
    requestId: 'request_test_4',
    content: 'The report is ready.',
  },
  {
    seq: 3,
    type: 'attachment_delivery',
    role: 'assistant',
    runId: 'run_test_4',
    requestId: 'request_test_4',
    attachments: [{ originalName: 'report.csv', mimeType: 'text/csv' }],
    images: [{ originalName: 'report.csv', mimeType: 'text/csv' }],
  },
], {
  match: (event) => event.runId === 'run_test_4',
});
assert.equal(attachmentTextReply?.seq, 2, 'reply selection should keep the substantive text reply ahead of a later attachment delivery row');

const attachmentOnlyReply = await selectAssistantReplyEvent([
  {
    seq: 5,
    type: 'attachment_delivery',
    role: 'assistant',
    runId: 'run_test_5',
    requestId: 'request_test_5',
    attachments: [{ originalName: 'export.txt', mimeType: 'text/plain' }],
    images: [{ originalName: 'export.txt', mimeType: 'text/plain' }],
  },
], {
  match: (event) => event.runId === 'run_test_5',
});
assert.equal(attachmentOnlyReply?.seq, 5, 'reply selection should fall back to attachment-only deliveries when no text reply exists');

const mentionSummary = {
  chatType: 'group',
  chatId: 'chat_group_1',
  messageId: 'msg_group_1',
  textPreview: '厉害不，@_user_1 你发一条消息',
  mentions: [{
    key: '@_user_1',
    name: '江虹',
    openId: 'ou_mention_1',
    unionId: 'on_mention_1',
  }],
};

const mentionPrompt = buildRemoteLabMessage(mentionSummary);
assert.equal(mentionPrompt, '厉害不，@江虹 你发一条消息');
assert.doesNotMatch(mentionPrompt, /open_id=|union_id=|Chat type:|Thread ID:|Sender:/);
assert.doesNotMatch(mentionPrompt, /^Group chat\./);
assert.doesNotMatch(mentionPrompt, /If you need to mention someone in your reply, use these exact tokens:/);
assert.doesNotMatch(mentionPrompt, /Write the exact plain-text Feishu reply to send back/);

assert.equal(
  buildSessionDescription({
    chatType: 'group',
    chatId: 'chat_group_1',
    sender: { openId: 'ou_sender_1' },
  }),
  'Inbound Feishu group chat',
  'session descriptions should stay human-readable instead of embedding transport IDs',
);

assert.match(DEFAULT_SESSION_SYSTEM_PROMPT, /Keep connector-specific overrides minimal/i);

const tempConfigDir = await mkdtemp(join(tmpdir(), 'remotelab-feishu-config-'));
const tempConfigPath = join(tempConfigDir, 'config.json');
await writeFile(tempConfigPath, `${JSON.stringify({
  appId: 'cli_test',
  appSecret: 'secret_test',
  region: 'feishu-cn',
  chatBaseUrl: 'http://127.0.0.1:7690',
  botId: 'bot-alpha',
}, null, 2)}\n`, 'utf8');

const loadedConfig = await loadConfig(tempConfigPath);
const candidateConfigPath = join(tempConfigDir, 'candidate-config.json');
assert.equal(loadedConfig.jevReactions, true, 'existing connector defaults remain unchanged');
await writeFile(candidateConfigPath, JSON.stringify({ appId: 'test', appSecret: 'test', jevReactions: false }));
assert.equal((await loadConfig(candidateConfigPath)).jevReactions, false);
await writeFile(candidateConfigPath, JSON.stringify({ ...JSON.parse(await readFile(tempConfigPath, 'utf8')), claudeShortcutHarness: 'claude-provider' }));
assert.equal((await loadConfig(candidateConfigPath)).claudeShortcutHarness, 'claude-provider');
await writeFile(candidateConfigPath, JSON.stringify({ appId: 'test', appSecret: 'test', jevReactions: 'false' }));
await assert.rejects(loadConfig(candidateConfigPath), /jevReactions must be boolean/);
assert.equal(loadedConfig.personalSettings.enabled, false, 'personal settings full rollout is explicit');
await writeFile(candidateConfigPath, JSON.stringify({ appId: 'test', appSecret: 'test', personalSettings: { enabled: true, openIds: ['ou_legacy'] } }));
assert.deepEqual((await loadConfig(candidateConfigPath)).personalSettings, { enabled: true, openIds: ['ou_legacy'], webUrl: '', newcomerDocUrl: '' });
await writeFile(candidateConfigPath, JSON.stringify({ appId: 'test', appSecret: 'test', personalSettings: { newcomerDocUrl: 'https://example.test/newcomer' } }));
assert.equal((await loadConfig(candidateConfigPath)).personalSettings.newcomerDocUrl, 'https://example.test/newcomer');
await writeFile(candidateConfigPath, JSON.stringify({ appId: 'test', appSecret: 'test', personalSettings: { enabled: 'true' } }));
assert.equal((await loadConfig(candidateConfigPath)).personalSettings.enabled, false, 'truthy strings do not enable full rollout');
await writeFile(candidateConfigPath, JSON.stringify({ appId: 'test', appSecret: 'test', groupReactionCandidates: ['SOB', 'YouAreTheBest'] }));
assert.deepEqual((await loadConfig(candidateConfigPath)).groupReactionCandidates, ['SOB', 'YouAreTheBest']);
await writeFile(candidateConfigPath, JSON.stringify({ appId: 'test', appSecret: 'test', groupReactionCandidates: ['not-valid'] }));
await assert.rejects(loadConfig(candidateConfigPath), /Invalid reactionCandidates/);
await writeFile(candidateConfigPath, JSON.stringify({ appId: 'test', appSecret: 'test', responsePolicy: { group: 'mention_only' } }));
assert.equal((await loadConfig(candidateConfigPath)).defaultGroupParticipation, 'mention_only');
await writeFile(candidateConfigPath, JSON.stringify({ appId: 'test', appSecret: 'test', responsePolicy: { group: 'mention_only' }, defaultGroupParticipation: 'active' }));
assert.equal((await loadConfig(candidateConfigPath)).defaultGroupParticipation, 'active');
assert.equal(loadedConfig.sourceRouteId, 'bot-alpha');
const derivedRouteDir = join(tempConfigDir, 'connector-beta');
const derivedRouteConfigPath = join(derivedRouteDir, 'config.json');
await mkdir(derivedRouteDir, { recursive: true });
await writeFile(derivedRouteConfigPath, `${JSON.stringify({
  appId: 'cli_test',
  appSecret: 'secret_test',
  region: 'feishu-cn',
  chatBaseUrl: 'http://127.0.0.1:7690',
}, null, 2)}\n`, 'utf8');
assert.equal((await loadConfig(derivedRouteConfigPath)).sourceRouteId, 'connector-beta');
assert.equal(loadedConfig.systemPrompt, '', 'default config should rely on backend-owned source prompt logic');
assert.equal(loadedConfig.runtimeSelectionMode, 'ui');
assert.equal(loadedConfig.groupMainlineRuntimeSelection, null);
const mainlineSelection = { tool: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh', thinking: false };
await writeFile(candidateConfigPath, JSON.stringify({ appId: 'test', appSecret: 'test',
  groupMainlineRuntimeSelection: mainlineSelection }));
const mainlineRuntime = { config: await loadConfig(candidateConfigPath) };
assert.deepEqual(await resolveFeishuRuntimeSelection(mainlineRuntime,
  { chatType: 'group', conversationKind: 'main' }), { mode: 'pinned', ...mainlineSelection });
for (const summary of [
  { chatType: 'p2p', conversationKind: 'main' },
  { chatType: 'group', conversationKind: 'thread' },
  { chatType: 'group', conversationKind: 'topic' },
]) {
  assert.equal((await resolveFeishuRuntimeSelection(mainlineRuntime, summary)).model, 'auto',
    'group mainline defaults must not change private or topic defaults');
}
await writeFile(candidateConfigPath, JSON.stringify({ appId: 'test', appSecret: 'test',
  groupMainlineRuntimeSelection: { model: 'gpt-6.1-sol' } }));
await assert.rejects(loadConfig(candidateConfigPath), /tool, model, effort and thinking/);

assert.equal(
  compileFeishuReplyText('@_user_1 这是一条消息。', mentionSummary.mentions),
  '<at user_id="ou_mention_1">江虹</at> 这是一条消息。',
  'reply mention tokens should compile into Feishu mention tags before sending',
);
assert.equal(
  compileFeishuReplyText('@江虹 这是一条消息。', mentionSummary.mentions),
  '<at user_id="ou_mention_1">江虹</at> 这是一条消息。',
  'natural @displayName mentions should also compile into Feishu mention tags',
);
assert.equal(
  compileFeishuReplyText('😺 @_user_1 [委屈] 这是一条消息。', mentionSummary.mentions),
  '😺 <at user_id="ou_mention_1">江虹</at> [委屈] 这是一条消息。',
  'outbound emoji and bracketed text survive mention compilation',
);
assert.equal(
  normalizeReplyText('前文  多余空格\n```json\n{\n  "nested": {\n    "value": 1\n  }\n}\n```\n后文  多余空格'),
  '前文 多余空格\n```json\n{\n  "nested": {\n    "value": 1\n  }\n}\n```\n后文 多余空格',
  'outbound normalization should preserve indentation inside fenced code blocks',
);

const markdownPostContent = JSON.parse(await buildFeishuPostContent('**重点**\n\n- 第一项\n- 第二项'));
assert.deepEqual(markdownPostContent.zh_cn.content, [
  [{ tag: 'md', text: '**重点**\n\n- 第一项\n- 第二项' }],
]);

const fencedCodePostContent = JSON.parse(await buildFeishuPostContent(
  '结果如下：\n```json\n{\n  "hello": "world",\n  "count": 2\n}\n```\n处理完成。',
));
assert.deepEqual(fencedCodePostContent.zh_cn.content, [
  [{ tag: 'md', text: '结果如下：' }],
  [{
    tag: 'code_block',
    language: 'JSON',
    text: '{\n  "hello": "world",\n  "count": 2\n}',
  }],
  [{ tag: 'md', text: '处理完成。' }],
]);

const aliasedCodePostContent = JSON.parse(await buildFeishuPostContent('```ts\nconst answer = 42;\n```'));
assert.deepEqual(aliasedCodePostContent.zh_cn.content, [[{
  tag: 'code_block',
  language: 'TYPESCRIPT',
  text: 'const answer = 42;',
}]]);

const mentionPostContent = JSON.parse(await buildFeishuPostContent('@_user_1 请看 **这段**', mentionSummary.mentions));
assert.deepEqual(mentionPostContent.zh_cn.content[0], [
  { tag: 'md', text: '<at user_id="ou_mention_1">江虹</at> 请看 **这段**' },
]);

await import('./test-feishu-post-markdown.mjs');

const transportTable = '| 项目 | 状态 |\n|---|---|\n| Wiki | 正常 |';
await sendFeishuText(fakeSendRuntime, topicSummary, transportTable, 'uuid-topic-table');
const tableThreadReply = feishuReplyPayload;
await sendFeishuText(fakeSendRuntime, {
  chatType: 'group', chatId: 'chat_regular_1', messageId: 'msg_table_1',
}, transportTable, 'uuid-regular-table');
assert.equal(tableThreadReply.data.reply_in_thread, true);
assert.equal(feishuReplyPayload.data.reply_in_thread, false);
assert.equal(feishuReplyPayload.data.msg_type, 'interactive');
assert.equal(feishuReplyPayload.data.content, tableThreadReply.data.content,
  'Thread and regular group replies must use the same Markdown payload');
assert.deepEqual(JSON.parse(feishuReplyPayload.data.content).body.elements[0].rows,
  [{ column_0: 'Wiki', column_1: '正常' }]);

await import('./test-feishu-table-card.mjs');

const directCalls = [];
const directRuntime = { appClient: { im: { v1: { message: { create: async payload => {
  directCalls.push(payload);
  return { code: 0, data: { message_id: 'direct-table' } };
} } } } } };
await sendFeishuText(directRuntime, { chatId: 'chat_table' }, transportTable, 'direct-table');
assert.equal(directCalls[0].data.msg_type, 'interactive');
assert.equal(directCalls[0].data.receive_id, 'chat_table');
await sendFeishuText(directRuntime, { chatId: 'chat_table', deliveryNotice: true }, transportTable, 'notice-table');
assert.equal(directCalls[1].data.msg_type, 'text', 'delivery notices bypass card conversion');

for (const failure of [230099, 'rejected-card', 99991400, 'timeout']) {
  const calls = [];
  const runtime = { appClient: { im: { v1: { message: { reply: async payload => {
    calls.push(payload);
    if (failure === 'timeout') throw new Error('timeout');
    if (failure === 'rejected-card' && calls.length === 1) {
      throw Object.assign(new Error('card rejected'), { response: { data: { code: 230099 } } });
    }
    return calls.length === 1 ? { code: failure, msg: 'provider error' }
      : { code: 0, data: { message_id: 'fallback-message' } };
  } } } } } };
  if (failure === 230099 || failure === 'rejected-card') {
    await sendFeishuText(runtime, topicSummary, transportTable, 'fallback-table');
    assert.deepEqual(calls.map(call => call.data.msg_type), ['interactive', 'post']);
    assert.equal(calls[0].data.uuid, calls[1].data.uuid);
    assert.equal(calls[0].path.message_id, calls[1].path.message_id);
  } else {
    await assert.rejects(sendFeishuText(runtime, topicSummary, transportTable, 'fallback-table'));
    assert.equal(calls.length, 1, 'uncertain sends and rate limits must never trigger a second send');
  }
}

const tempDir = await mkdtemp(join(tmpdir(), 'remotelab-feishu-whitelist-'));
const whitelistPath = join(tempDir, 'allowed-senders.json');
const whitelistPolicy = {
  mode: 'whitelist',
  allowedSendersPath: whitelistPath,
  allowedSenders: {
    openIds: ['ou_bootstrap_only'],
    userIds: [],
    unionIds: [],
    tenantKeys: [],
  },
};

await ensureAllowedSendersFile(whitelistPath, whitelistPolicy.allowedSenders);

await writeFile(whitelistPath, `${JSON.stringify({
  openIds: ['ou_dynamic_first'],
  userIds: [],
  unionIds: [],
  tenantKeys: [],
}, null, 2)}\n`, 'utf8');

assert.equal(await isAllowedByPolicy(whitelistPolicy, {
  tenantKey: 'tenant_test_1',
  sender: { openId: 'ou_dynamic_first' },
}), true, 'whitelist file should allow the current openId');

assert.equal(await isAllowedByPolicy(whitelistPolicy, {
  tenantKey: 'tenant_test_1',
  sender: { openId: 'ou_bootstrap_only' },
}), false, 'once the whitelist file exists, it should be the live source of truth');

assert.equal(await isAllowedByPolicy(whitelistPolicy, {
  tenantKey: 'tenant_test_1',
  sender: { openId: 'ou_dynamic_second' },
}), false, 'unknown openIds should still be blocked');

await writeFile(whitelistPath, `${JSON.stringify({
  openIds: ['ou_dynamic_second'],
  userIds: [],
  unionIds: [],
  tenantKeys: [],
}, null, 2)}\n`, 'utf8');

assert.equal(await isAllowedByPolicy(whitelistPolicy, {
  tenantKey: 'tenant_test_1',
  sender: { openId: 'ou_dynamic_first' },
}), false, 'policy checks should re-read the whitelist file without restart');

assert.equal(await isAllowedByPolicy(whitelistPolicy, {
  tenantKey: 'tenant_test_1',
  sender: { openId: 'ou_dynamic_second' },
}), true, 'newly written whitelist entries should take effect immediately');

const accessStateDir = await mkdtemp(join(tmpdir(), 'remotelab-feishu-access-state-'));
const accessAllowedSendersPath = join(accessStateDir, 'allowed-senders.json');
const accessPolicy = {
  mode: 'whitelist',
  allowedSendersPath: accessAllowedSendersPath,
  allowedSenders: {
    openIds: ['ou_owner_1'],
    userIds: ['usr_owner_1'],
    unionIds: ['on_owner_1'],
    tenantKeys: [],
  },
};

await loadPersistedAccessState(accessPolicy);
const accessRuntime = createRuntimeContext({
  appId: 'cli_test',
  appSecret: 'test-secret',
  region: 'feishu-cn',
  loggerLevel: 'error',
  accessPolicy: accessPolicy,
  responsePolicy: { group: 'all' },
  storeRawEvents: false,
  chatBaseUrl: 'http://127.0.0.1:7690',
  sessionFolder: repoRoot,
  sessionTool: 'codex',
  systemPrompt: 'Reply with plain text only.',
  thinking: false,
  model: '',
  effort: '',
}, {
  eventsLogPath: join(accessStateDir, 'events.jsonl'),
  knownSendersPath: join(accessStateDir, 'known-senders.json'),
  handledMessagesPath: join(accessStateDir, 'handled-messages.json'),
  messageIndexPath: join(accessStateDir, 'message-index.json'),
});

const groupCommandSummary = {
  messageId: 'msg_group_approve_1',
  chatId: 'chat_group_approve_1',
  chatType: 'group',
  messageType: 'text',
  textPreview: '@_user_1 hello',
  tenantKey: 'tenant_group_1',
  mentions: [{
    key: '@_user_1',
    name: 'rowan',
    openId: 'ou_bot_1',
  }],
  sender: {
    openId: 'ou_owner_1',
    userId: 'usr_owner_1',
    unionId: 'on_owner_1',
    senderType: 'user',
    tenantKey: 'tenant_group_1',
  },
};
accessRuntime.chatMetadataCache.set('chat_group_approve_1', {
  name: 'Family Group',
  groupMessageType: 'chat',
  chatMode: 'group',
  chatType: 'group',
});

assert.equal(extractLocalCommand(groupCommandSummary), null, 'access policy has no chat-approval command path');

const threadCommand = extractLocalCommand({
  ...groupCommandSummary,
  messageId: 'msg_group_thread_1',
  messageText: '@_user_1 /thread 调研这个问题\n并保留 @_user_2 的反馈',
  textPreview: '@_user_1 /thread 调研这个问题\n并保留 @_user_2 的反馈',
});
assert.deepEqual(threadCommand, {
  commands: [{ name: 'thread' }],
  body: '调研这个问题\n并保留 @_user_2 的反馈',
});
assert.deepEqual(extractLocalCommand({
  ...groupCommandSummary,
  messageId: 'msg_group_empty_thread_1',
  messageText: '@_user_1 /thread',
  textPreview: '@_user_1 /thread',
}), {
  commands: [{ name: 'thread' }],
  body: '',
});

const threadSummary = { ...groupCommandSummary, messageId: 'msg_group_thread_1',
  messageText: '@_user_1 /thread 调研这个问题\n并保留 @_user_2 的反馈',
  textPreview: '@_user_1 /thread 调研这个问题\n并保留 @_user_2 的反馈' };
let generatedThreadSummary;
const threadResult = await handleMessage(accessRuntime, threadSummary, 'test', {
  addProcessingReaction: async () => null,
  submitRemoteLabRequest: async (_runtime, inboundSummary) => {
    generatedThreadSummary = inboundSummary;
    return { sessionId: 'sess_thread_command_1', runId: 'run_thread_command_1', requestId: 'feishu:msg_group_thread_1', externalTriggerId: 'feishu:thread:bot-1:tenant_group_1:chat_group_approve_1:msg_group_thread_1' };
  },
});
assert.equal(generatedThreadSummary.startThread, true);
assert.equal(generatedThreadSummary.conversationKind, 'thread');
assert.equal(generatedThreadSummary.messageText, '调研这个问题\n并保留 @_user_2 的反馈');
assert.equal(generatedThreadSummary.replyInThread, true);
assert.equal(threadResult.sessionId, 'sess_thread_command_1');
let releaseDetachedReaction;
let detachedReactionStarted = false;
let detachedSubmitStarted = false;
const detachedResult = await handleMessage(accessRuntime, {
  ...threadSummary,
  messageId: 'msg_group_detached_reaction_1',
}, 'test', {
  addProcessingReaction: () => {
    detachedReactionStarted = true;
    return new Promise(resolve => { releaseDetachedReaction = resolve; });
  },
  submitRemoteLabRequest: async () => {
    detachedSubmitStarted = true;
    return { sessionId: 'sess_detached_reaction_1', runId: 'run_detached_reaction_1' };
  },
});
assert.equal(detachedSubmitStarted, true);
assert.equal(detachedReactionStarted, false, 'group admission has no automatic receipt reaction');
assert.equal(detachedResult.sessionId, 'sess_detached_reaction_1', 'reaction completion must not gate request admission');
releaseDetachedReaction?.();
await Promise.resolve();
let emptyThreadReply;
await handleMessage(accessRuntime, { ...groupCommandSummary, messageId: 'empty-thread', messageText: '/thread', textPreview: '/thread' }, 'test', {
  submitRemoteLabRequest: async () => { throw new Error('empty thread command must not start AI'); },
  queueFeishuReply: async (_runtime, _summary, text) => { emptyThreadReply = text; return { deliveryId: 'usage-delivery' }; },
});
assert.equal(emptyThreadReply, '任务命令需要正文，例如：/thread 帮我调查这个问题。');

let createdPayload = null;
let submittedPayload = null;
let generatedReplyResourcePayload = null;
let generatedReplyAssetIntentPayload = null;
let generatedReplyUploadedBytes = null;
let generatedReplyFinalizePayload = null;
const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const server = http.createServer(async (req, res) => {
  const chunks = [];
  req.on('data', (chunk) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
  await new Promise((resolve) => req.on('end', resolve));
  const bodyBuffer = Buffer.concat(chunks);
  const body = bodyBuffer.toString('utf8');

  if (req.method === 'POST' && req.url === '/api/sessions') {
    createdPayload = JSON.parse(body || '{}');
    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ session: { id: 'sess_feishu_1' } }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/sessions/sess_feishu_1') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      session: {
        id: 'sess_feishu_1',
        latestSeq: 1,
        activity: {
          run: { state: 'idle' },
          queue: { count: 0 },
          compact: { state: 'idle' },
        },
      },
    }));
    return;
  }

  if (req.method === 'POST' && req.url === '/api/assets/upload-intents') {
    generatedReplyAssetIntentPayload = JSON.parse(body || '{}');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      asset: {
        id: 'fasset_bbbbbbbbbbbbbbbbbbbbbbbb',
        originalName: 'img_scope_1.jpg',
        mimeType: 'image/jpeg',
      },
      upload: {
        method: 'PUT',
        url: '/api/assets/fasset_bbbbbbbbbbbbbbbbbbbbbbbb/upload',
        headers: { 'Content-Type': 'image/jpeg' },
      },
    }));
    return;
  }

  if (req.method === 'PUT' && req.url === '/api/assets/fasset_bbbbbbbbbbbbbbbbbbbbbbbb/upload') {
    generatedReplyUploadedBytes = bodyBuffer;
    res.writeHead(200, { ETag: 'etag-feishu-asset' });
    res.end();
    return;
  }

  if (req.method === 'POST' && req.url === '/api/assets/fasset_bbbbbbbbbbbbbbbbbbbbbbbb/finalize') {
    generatedReplyFinalizePayload = JSON.parse(body || '{}');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      asset: {
        id: 'fasset_bbbbbbbbbbbbbbbbbbbbbbbb',
        originalName: 'img_scope_1.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: jpegBuffer.length,
      },
    }));
    return;
  }

  if (req.method === 'POST' && req.url === '/api/sessions/sess_feishu_1/messages') {
    submittedPayload = JSON.parse(body || '{}');
    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ run: { id: 'run_feishu_1' } }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/runs/run_feishu_1') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ run: { id: 'run_feishu_1', state: 'completed' } }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/sessions/sess_feishu_1/responses/feishu%3Amsg_for_scope') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      replyPublication: {
        id: 'feishu:msg_for_scope',
        responseIds: ['feishu:msg_for_scope'],
        state: 'ready',
        ready: true,
        rootRunId: 'run_feishu_1',
        finalRunId: 'run_feishu_1',
        continuationRunIds: [],
        payload: {
          text: 'Feishu reply ready.\n\nAttached file: report.csv',
          displayEvents: [{
            seq: 1,
            type: 'message',
            role: 'assistant',
            content: 'Feishu reply ready.',
          }, {
            seq: 2,
            type: 'attachment_delivery',
            role: 'assistant',
            attachments: [{
              assetId: 'fasset_111111111111111111111111',
              originalName: 'report.csv',
              mimeType: 'text/csv',
              sizeBytes: 12,
            }],
          }],
          attachments: [{
            assetId: 'fasset_111111111111111111111111',
            originalName: 'report.csv',
            mimeType: 'text/csv',
            sizeBytes: 12,
          }],
        },
      },
    }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/sessions/sess_feishu_1/events') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      events: [{
        seq: 1,
        type: 'message',
        role: 'assistant',
        runId: 'run_feishu_1',
        requestId: 'feishu:msg_for_scope',
        content: 'Feishu reply ready.',
      }],
    }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

try {
  const address = server.address();
  const longInboundText = `Please confirm the app scope.\n${'长消息'.repeat(3000)}`;
  const reply = await submitRemoteLabRequest(
    {
      authCookie: 'session_token=test-cookie',
      authToken: 'ignored',
      config: {
        chatBaseUrl: `http://127.0.0.1:${address.port}`,
        sessionFolder: repoRoot,
        sessionTool: 'micro-agent',
        systemPrompt: 'Reply with plain text only.',
        thinking: false,
        model: 'gpt-5.4',
        effort: 'low',
      },
      appClient: {
        im: {
          v1: {
            messageResource: {
              get: async (payload) => {
                generatedReplyResourcePayload = payload;
                return {
                  headers: { 'content-type': 'image/jpeg' },
                  getReadableStream: () => Readable.from([jpegBuffer]),
                };
              },
            },
          },
        },
      },
    },
    {
      chatType: 'p2p',
      chatId: 'chat_for_scope',
      messageId: 'msg_for_scope',
      messageText: longInboundText,
      textPreview: longInboundText,
      contentSummary: `Text message: ${longInboundText}`,
      rawContent: JSON.stringify({ text: longInboundText }),
      imageKeys: ['img_scope_1'],
      sender: { openId: 'ou_scope_test' },
    },
  );

  assert.equal(createdPayload?.sourceId, 'feishu');
  assert.equal(createdPayload?.sourceName, 'Feishu');
  assert.equal(createdPayload?.tool, 'codex');
  assert.equal(createdPayload?.model, 'auto', 'every new connector Session starts from immutable Auto');
  assert.equal(createdPayload?.effort, undefined, 'Auto selects effort when the first turn is routed');
  assert.equal(createdPayload?.name, '', 'Feishu connector should let RemoteLab auto-rename sessions from the turn content');
  assert.equal(createdPayload?.systemPrompt, 'Reply with plain text only.');
  assert.equal(createdPayload?.externalTriggerId, 'feishu:main:default:unknown:chat_for_scope');
  assert.equal(createdPayload?.sourceContext?.chatType, 'p2p');
  assert.equal(createdPayload?.sourceContext?.chatId, 'chat_for_scope');
  assert.ok(Buffer.byteLength(JSON.stringify(createdPayload)) < 10240,
    'long Feishu text must not overflow the Session creation request limit');
  assert.deepEqual(createdPayload?.conversation?.target, {
    chatId: 'chat_for_scope',
    chatType: 'p2p',
    conversationKind: 'main',
  });
  assert.equal(submittedPayload?.tool, 'codex');
  assert.equal(submittedPayload?.model, 'auto');
  assert.equal(submittedPayload?.effort, undefined);
  assert.equal(submittedPayload?.thinking, undefined);
  assert.equal(submittedPayload?.text, longInboundText);
  assert.deepEqual(generatedReplyResourcePayload, {
    params: { type: 'image' },
    path: { message_id: 'msg_for_scope', file_key: 'img_scope_1' },
  });
  assert.deepEqual(generatedReplyAssetIntentPayload, {
    sessionId: 'sess_feishu_1',
    originalName: 'img_scope_1.jpg',
    mimeType: 'image/jpeg',
  });
  assert.deepEqual(generatedReplyUploadedBytes, jpegBuffer);
  assert.deepEqual(generatedReplyFinalizePayload, {
    sizeBytes: jpegBuffer.length,
    etag: 'etag-feishu-asset',
  });
  assert.equal(submittedPayload?.attachments?.length, 1);
  assert.equal(submittedPayload.attachments[0].mimeType, 'image/jpeg');
  assert.equal(submittedPayload.attachments[0].originalName, 'img_scope_1.jpg');
  assert.equal(submittedPayload.attachments[0].assetId, 'fasset_bbbbbbbbbbbbbbbbbbbbbbbb');
  assert.equal('data' in submittedPayload.attachments[0], false);
  assert.equal(submittedPayload?.sourceContext?.messageId, 'msg_for_scope');
  assert.equal(submittedPayload?.sourceContext?.chatType, 'p2p');
  assert.deepEqual(submittedPayload?.sourceContext?.attachments, { imageCount: 1 });
  assert.equal(reply.sessionId, 'sess_feishu_1');
  assert.equal(reply.runId, 'run_feishu_1');
  assert.equal(reply.attachmentCount, 1);
  assert.equal(reply.replyText, undefined, 'handoff returns acceptance; Delivery owns the answer');
  assert.equal(createdPayload.conversation.connector, 'feishu');
  assert.deepEqual(submittedPayload.sourceDelivery, {
    connector: 'feishu',
    sourceRouteId: 'default',
    target: { chatType: 'p2p', chatId: 'chat_for_scope', conversationKind: 'main', messageId: 'msg_for_scope' },
  }, 'each connector request snapshots its own reply destination');
  const announcementRuntime = {
    authCookie: 'session_token=test-cookie',
    config: { chatBaseUrl: `http://127.0.0.1:${address.port}`, sessionTool: 'codex', systemPrompt: '', storageDir: join(tempHome, 'announcements') },
    appClient: { docx: { v1: {
      chatAnnouncement: { get: async () => ({ data: { announcement_type: 'docx', revision_id: 3 } }) },
      chatAnnouncementBlock: { list: async () => ({ data: { items: [{ block_id: 'b', block_type: 2, text: { elements: [{ text_run: { content: 'Use the project checklist.' } }] } }] } }) },
    } } },
  };
  await submitRemoteLabRequest(announcementRuntime, {
    chatType: 'group', chatMode: 'topic', chatId: 'announcement-group', threadId: 'announcement-topic',
    messageId: 'announcement-input', messageText: 'Start the task', sender: { openId: 'ou_scope_test' },
  });
  assert.equal(submittedPayload.sourceContext.groupAnnouncement.revision, '3');
  assert.equal(submittedPayload.sourceContext.groupAnnouncement.messages[0].text, 'Use the project checklist.');
  assert.equal(submittedPayload.sourceContext.groupSelfReview, undefined, 'existing groups stay off');
  announcementRuntime.config.groups = { 'announcement-group': { selfReview: true } };
  await submitRemoteLabRequest(announcementRuntime, {
    chatType: 'group', chatMode: 'topic', chatId: 'announcement-group', threadId: 'announcement-topic',
    messageId: 'review-enabled-input', messageText: '核对交付', sender: { openId: 'ou_scope_test' },
  });
  assert.deepEqual(submittedPayload.sourceContext.groupSelfReview, { enabled: true, revision: 0 });
} finally {
  await new Promise((resolve) => server.close(resolve));
}

let planningSubmittedPayload = null;
let planningObservedPayload = null;
let planningCreatedPayload = null;
const planningServer = http.createServer(async (req, res) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk.toString();
  });
  await new Promise((resolve) => req.on('end', resolve));

  if (req.method === 'POST' && req.url === '/api/sessions') {
    planningCreatedPayload = JSON.parse(body || '{}');
    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      session: {
        id: 'sess_feishu_planning_1',
        latestSeq: 11,
        activity: {
          run: { state: 'idle' },
          queue: { count: 0 },
          compact: { state: 'idle' },
        },
      },
    }));
    return;
  }

  if (req.method === 'POST' && req.url === '/api/sessions/sess_feishu_planning_1/observations') {
    planningObservedPayload = JSON.parse(body || '{}');
    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ eventSeq: 12, duplicate: false, recent: [] }));
    return;
  }
  if (req.method === 'POST' && req.url === '/api/sessions/sess_feishu_planning_1/messages') {
    planningSubmittedPayload = JSON.parse(body || '{}');
    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      response: {
        id: 'feishu:msg_planning_scope',
        state: 'checking',
      },
      run: null,
      queued: false,
      duplicate: false,
    }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/sessions/sess_feishu_planning_1/responses/feishu%3Amsg_planning_scope') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      replyPublication: {
        id: 'feishu:msg_planning_scope',
        responseIds: ['feishu:msg_planning_scope'],
        state: 'ready',
        ready: true,
        rootRunId: 'run_feishu_planning_1',
        finalRunId: 'run_feishu_planning_1',
        continuationRunIds: [],
        payload: {
          text: 'Planning reply is ready now.',
        },
      },
    }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/sessions/sess_feishu_planning_1/events') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      events: [{
        seq: 12,
        type: 'message',
        role: 'assistant',
        runId: 'run_feishu_planning_1',
        requestId: 'feishu:msg_planning_scope',
        content: 'Planning reply is ready now.',
      }],
    }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

await new Promise((resolve) => planningServer.listen(0, '127.0.0.1', resolve));

try {
  const address = planningServer.address();
  const reply = await submitRemoteLabRequest(
    {
      authCookie: 'session_token=test-cookie',
      authToken: 'ignored',
      config: {
        chatBaseUrl: `http://127.0.0.1:${address.port}`,
        sessionFolder: repoRoot,
        sessionTool: 'codex',
        systemPrompt: 'Reply with plain text only.',
      },
    },
    {
      chatType: 'p2p',
      chatId: 'chat_planning_scope',
      messageId: 'msg_planning_scope',
      textPreview: 'Wait through the planning phase before replying.',
      sender: { openId: 'ou_scope_test_planning' },
    },
  );

  assert.equal(planningSubmittedPayload?.requestId, 'feishu:msg_planning_scope');
  assert.equal(
    planningSubmittedPayload?.model,
    'auto',
    'each new Feishu Session should start from immutable Auto',
  );
  assert.equal(reply.sessionId, 'sess_feishu_planning_1');
  assert.equal(reply.runId, null);
  assert.equal(reply.queued, false);
  assert.equal(reply.replyText, undefined);

  const observedRuntime = {
    authCookie: 'session_token=test-cookie',
    config: { chatBaseUrl: `http://127.0.0.1:${address.port}`, sessionFolder: repoRoot, sessionTool: 'codex' },
    publishRemoteLabAsset: async ({ body }) => {
      for await (const chunk of body) assert.ok(chunk.length);
      return { id: 'fasset_observed_image', mimeType: 'image/jpeg', originalName: 'observed.jpg' };
    },
    appClient: { im: { v1: { messageResource: { get: async () => ({
      headers: { 'content-type': 'image/jpeg' }, getReadableStream: () => Readable.from([jpegBuffer]),
    }) } } } },
  };
  const observedImage = { chatType: 'group', chatId: 'observed-group', messageId: 'observed-image',
    messageType: 'image', contentSummary: 'Image attachment', imageKeys: ['img_observed'], sender: { openId: 'person' } };
  const previousSubmission = planningSubmittedPayload;
  const observedReceipt = await submitRemoteLabRequest(observedRuntime, observedImage, { observeOnly: true });
  assert.equal(observedReceipt.reason, 'listening_retired');
  assert.equal(planningSubmittedPayload, previousSubmission, 'retired observations cannot trigger execution');
  assert.equal(planningObservedPayload, null, 'retired observations never download or ingest attachments');
  const legacyPrepared = { mode: 'observe', sessionId: 'legacy', payload: { text: 'old queued chatter' } };
  assert.equal((await submitRemoteLabRequest(observedRuntime, observedImage, { prepared: legacyPrepared })).reason, 'listening_retired');

  const sotaRuntime = { tool: 'codex', model: 'configured-frontier', effort: 'xhigh', thinking: false, runtimeTier: 'sota' };
  await submitRemoteLabRequest({
    authCookie: 'session_token=test-cookie',
    config: { chatBaseUrl: `http://127.0.0.1:${address.port}`, sessionFolder: repoRoot, sessionTool: 'codex',
      groups: { chat_sota_scope: { participationMode: 'ambient' } } },
  }, {
    chatType: 'group', chatId: 'chat_sota_scope', messageId: 'msg_sota_scope',
    messageText: '深入分析这个问题。', sender: { openId: 'ou_scope_test_sota' },
    runtimeSelectionOverride: sotaRuntime,
  });
  for (const payload of [planningCreatedPayload, planningSubmittedPayload]) {
    assert.equal(payload.tool, sotaRuntime.tool);
    assert.equal(payload.model, sotaRuntime.model, 'SOTA is selected before the first request');
    assert.equal(payload.effort, sotaRuntime.effort);
    assert.equal(payload.executionProfile, undefined, 'SOTA uses a Standard Session');
  }
  assert.equal(planningCreatedPayload.conversation.target.conversationKind, 'main');
  assert.equal(planningSubmittedPayload.sourceDelivery.target.replyInThread, undefined);
  assert.equal(planningSubmittedPayload.sourceContext.feishuParticipation, 'ambient');
  assert.equal(planningSubmittedPayload.sourceContext.feishuReactionReceipt, undefined);
  assert.equal(planningSubmittedPayload.sourceContext.feishuProcessingReaction, true);
  for (const topic of [false, true]) {
    await submitRemoteLabRequest({
      authCookie: 'session_token=test-cookie',
      config: { chatBaseUrl: `http://127.0.0.1:${address.port}`, sessionFolder: repoRoot, sessionTool: 'codex',
        groups: { chat_quiet_processing: { participationMode: 'ambient', processingReactions: false } } },
    }, {
      chatType: 'group', chatId: 'chat_quiet_processing', messageId: `msg_quiet_processing_${topic}`,
      ...(topic ? { threadId: 'quiet_topic', rootId: 'quiet_root' } : {}),
      messageText: '直接回复即可。', sender: { openId: 'ou_scope_quiet' },
    });
    assert.equal(planningSubmittedPayload.sourceContext.feishuProcessingReaction, false,
      'the group opt-out reaches admission on both mainline and topics');
    assert.equal(planningSubmittedPayload.sourceContext.feishuResponseProtocolVersion, 1,
      'disabling processing feedback preserves ordinary response delivery');
  }
  const claudeRuntime = { tool: 'claude', model: 'claude-opus-5-5', effort: 'high', thinking: false };
  await submitRemoteLabRequest({
    authCookie: 'session_token=test-cookie',
    config: { chatBaseUrl: `http://127.0.0.1:${address.port}`, sessionFolder: repoRoot, sessionTool: 'codex',
      groups: { chat_claude_scope: { participationMode: 'ambient' } } },
  }, {
    chatType: 'group', chatId: 'chat_claude_scope', messageId: 'msg_claude_scope',
    messageText: '处理这个任务。', sender: { openId: 'ou_scope_test_claude' },
    commandBlock:{commands:[{name:'claude',direct:true}], body:'处理这个任务。'},
    runtimeSelectionOverride: claudeRuntime,
  });
  assert.equal(planningSubmittedPayload.sourceContext.claudeDirect,true);
  assert.equal(planningCreatedPayload.sourceContext.claudeDirect,undefined);
  for (const payload of [planningCreatedPayload, planningSubmittedPayload]) {
    assert.equal(payload.tool, 'claude', 'Claude selection survives Session creation and first-task admission');
    assert.equal(payload.model, 'claude-opus-5-5');
    assert.equal(payload.effort, 'high');
    assert.equal(payload.executionProfile, undefined);
  }
  const { createFeishuOutcomeReactionStore } = await import('../connectors/feishu/read-reactions.mjs');
  const reactionStore = createFeishuOutcomeReactionStore(join(tempHome, 'main-reactions'));
  await reactionStore.apply('main-received', 'Get', async () => ({ reactionId: 'quick-receipt' }));
  const jevRuntime = {
    authCookie: 'session_token=test-cookie',
    config: { chatBaseUrl: `http://127.0.0.1:${address.port}`, sessionTool: 'codex',
      storageDir: join(tempHome, 'main-reactions'),
      groups: { main: { participationMode: 'ambient', groupFeed: true, quickReactions: true, jevReactions: true } } },
    outcomeReactionStore: reactionStore,
  };
  for (const [messageId, expected] of [['main-received', 'applied'], ['still-pending', 'not-recorded'],
    ['broken-receipt', 'unavailable']]) {
    if (expected === 'unavailable') jevRuntime.outcomeReactionStore = {
      snapshot: async () => { throw new Error('fixture receipt unreadable'); },
    };
    const accepted = await submitRemoteLabRequest(jevRuntime, {
      chatType: 'group', chatId: 'main', messageId, messageText: '请核对安装方法并分享。',
      sender: { openId: 'person' },
    });
    assert.equal(accepted.sessionId, 'sess_feishu_planning_1');
    assert.equal(planningSubmittedPayload.sourceContext.feishuReactionReceipt.status, expected);
    assert.equal(planningSubmittedPayload.sourceContext.feishuOutcomeRequired, undefined,
      'Jev mode must not enable the old forced-emoji fallback');
    assert.equal(planningSubmittedPayload.sourceDelivery.target.replyInThread, undefined,
      'receipt facts must not choose placement for the main Harness');
    if (expected === 'applied') assert.equal(planningSubmittedPayload.sourceContext.feishuReactionReceipt.emojiType, 'Get');
  }
} finally {
  await new Promise((resolve) => planningServer.close(resolve));
}

let queuedSubmittedPayload = null;
const queuedServer = http.createServer(async (req, res) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk.toString();
  });
  await new Promise((resolve) => req.on('end', resolve));

  if (req.method === 'POST' && req.url === '/api/sessions') {
    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      session: {
        id: 'sess_feishu_queued_1',
        latestSeq: 7,
        activity: {
          run: { state: 'idle' },
          queue: { count: 0 },
          compact: { state: 'idle' },
        },
      },
    }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/sessions/sess_feishu_queued_1') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      session: {
        id: 'sess_feishu_queued_1',
        latestSeq: 7,
        activity: {
          run: { state: 'idle' },
          queue: { count: 0 },
          compact: { state: 'idle' },
        },
      },
    }));
    return;
  }

  if (req.method === 'POST' && req.url === '/api/sessions/sess_feishu_queued_1/messages') {
    queuedSubmittedPayload = JSON.parse(body || '{}');
    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      queued: true,
      run: null,
      session: {
        id: 'sess_feishu_queued_1',
        activity: {
          run: { state: 'running' },
          queue: { count: 1 },
          compact: { state: 'idle' },
        },
      },
    }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/sessions/sess_feishu_queued_1/events?filter=all') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      events: [
        {
          seq: 8,
          type: 'message',
          role: 'user',
          runId: 'run_feishu_queued_1',
          requestId: 'queued_batch_internal',
          sourceContext: {
            queuedMessages: [{
              requestId: 'feishu:msg_queued_scope',
              sourceContext: {
                connector: 'feishu',
                messageId: 'msg_queued_scope',
                chatType: 'group',
              },
            }],
          },
        },
      ],
    }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/runs/run_feishu_queued_1') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ run: { id: 'run_feishu_queued_1', state: 'completed' } }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/sessions/sess_feishu_queued_1/responses/feishu%3Amsg_queued_scope') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      replyPublication: {
        id: 'feishu:msg_queued_scope',
        responseIds: ['feishu:msg_queued_scope'],
        state: 'ready',
        ready: true,
        rootRunId: 'run_feishu_queued_1',
        finalRunId: 'run_feishu_queued_1',
        continuationRunIds: [],
        payload: {
          text: 'Queued reply is ready now.',
        },
      },
    }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/sessions/sess_feishu_queued_1/events') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      events: [{
        seq: 9,
        type: 'message',
        role: 'assistant',
        runId: 'run_feishu_queued_1',
        requestId: 'queued_batch_internal',
        content: 'Queued reply is ready now.',
      }],
    }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

await new Promise((resolve) => queuedServer.listen(0, '127.0.0.1', resolve));

try {
  const address = queuedServer.address();
  const reply = await submitRemoteLabRequest(
    {
      authCookie: 'session_token=test-cookie',
      authToken: 'ignored',
      config: {
        chatBaseUrl: `http://127.0.0.1:${address.port}`,
        sessionFolder: repoRoot,
        sessionTool: 'codex',
        systemPrompt: 'Reply with plain text only.',
      },
    },
    {
      chatType: 'group',
      chatId: 'chat_queued_scope',
      messageId: 'msg_queued_scope',
      textPreview: 'Please wait until the queued reply is actually ready.',
      sender: { openId: 'ou_scope_test_queued' },
    },
  );

  assert.equal(queuedSubmittedPayload?.requestId, 'feishu:msg_queued_scope');
  assert.equal(reply.sessionId, 'sess_feishu_queued_1');
  assert.equal(reply.runId, null);
  assert.equal(reply.queued, true);
  assert.equal(reply.replyText, undefined);
} finally {
  await new Promise((resolve) => queuedServer.close(resolve));
}

let topicMetadataSessionPayload = null;
let topicMetadataSubmittedPayload = null;
const topicMetadataRuntime = createRuntimeContext({
  appId: 'cli_test',
  appSecret: 'test-secret',
  region: 'feishu-cn',
  loggerLevel: 'error',
  accessPolicy: {
    mode: 'all',
    allowedSendersPath: join(tempHome, 'topic-metadata-allowed-senders.json'),
  },
  storeRawEvents: false,
  chatBaseUrl: 'http://127.0.0.1:7690',
  sessionFolder: repoRoot,
  sessionTool: 'codex',
  systemPrompt: 'Reply with plain text only.',
  thinking: false,
  model: '',
  effort: '',
}, {
  eventsLogPath: join(tempHome, 'topic-metadata-events.jsonl'),
  knownSendersPath: join(tempHome, 'topic-metadata-known-senders.json'),
  handledMessagesPath: join(tempHome, 'topic-metadata-handled-messages.json'),
  messageIndexPath: join(tempHome, 'topic-metadata-message-index.json'),
});
topicMetadataRuntime.appClient = {
  im: { v1: {
    chat: { get: async () => { throw new Error('chat metadata is already cached'); } },
    message: { list: async () => ({ code: 0, data: { items: [], has_more: false } }) },
  } },
};
topicMetadataRuntime.chatMetadataCache.set('chat_topic_metadata_1', {
  name: 'Topic Metadata Chat',
  groupMessageType: 'thread',
  chatMode: 'topic',
  chatType: 'group',
});
topicMetadataRuntime.authCookie = 'session_token=topic-metadata-test';
topicMetadataRuntime.authToken = 'ignored';

const topicMetadataServer = http.createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/api/session-conversations/resolve') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ sessionId: null, conversation: null }));
    return;
  }
  let body = '';
  req.on('data', (chunk) => {
    body += chunk.toString();
  });
  await new Promise((resolve) => req.on('end', resolve));

  if (req.method === 'POST' && req.url === '/api/sessions') {
    if (body) {
      topicMetadataSessionPayload = JSON.parse(body);
    }
    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ session: { id: 'sess_topic_metadata_test_1' } }));
    return;
  }

  if (req.method === 'POST' && req.url === '/api/sessions/sess_topic_metadata_test_1/messages') {
    topicMetadataSubmittedPayload = JSON.parse(body);
    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ run: { id: 'run_topic_metadata_test_1' } }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/sessions?sourceId=feishu') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ sessions: [] }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/sessions/sess_topic_metadata_test_1') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      session: {
        id: 'sess_topic_metadata_test_1',
        latestSeq: 1,
        activity: {
          run: { state: 'idle' },
          queue: { count: 0 },
          compact: { state: 'idle' },
        },
      },
    }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/sessions/sess_topic_metadata_test_1/responses/feishu%3Amsg_topic_metadata_test_1') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      replyPublication: {
        id: 'feishu:msg_topic_metadata_test_1',
        responseIds: ['feishu:msg_topic_metadata_test_1'],
        state: 'ready',
        ready: true,
        rootRunId: 'run_topic_metadata_test_1',
        finalRunId: 'run_topic_metadata_test_1',
        continuationRunIds: [],
        payload: {
          text: 'Metadata scope reply.',
        },
      },
    }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/runs/run_topic_metadata_test_1') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ run: { id: 'run_topic_metadata_test_1', state: 'completed' } }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/sessions/sess_topic_metadata_test_1/events?filter=all') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ events: [] }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

await new Promise((resolve) => topicMetadataServer.listen(0, '127.0.0.1', resolve));
try {
  const address = topicMetadataServer.address();
  topicMetadataRuntime.config.chatBaseUrl = `http://127.0.0.1:${address.port}`;
  const topicMetadataReply = await submitRemoteLabRequest(topicMetadataRuntime, {
    chatType: 'group',
    chatId: 'chat_topic_metadata_1',
    messageId: 'msg_topic_metadata_test_1',
    textPreview: 'No groupMessageType or chatMode in payload.',
    chatName: 'Topic Metadata Chat',
    sender: {
      openId: 'ou_topic_metadata_sender_1',
      tenantKey: 'tenant_topic_metadata_1',
    },
  });
  assert.equal(topicMetadataSessionPayload?.externalTriggerId, 'feishu:thread:default:tenant_topic_metadata_1:chat_topic_metadata_1:msg_topic_metadata_test_1');
  assert.equal(topicMetadataSessionPayload?.sourceContext?.chatType, 'group');
  assert.equal(topicMetadataSessionPayload?.conversation?.target?.replyInThread, true);
  assert.equal(topicMetadataSubmittedPayload?.sourceContext?.messageId, 'msg_topic_metadata_test_1');
  assert.match(topicMetadataSubmittedPayload?.text || '',
    /^【飞书群消息｜发言人：群成员（成员 [a-f0-9]{10}）】\nNo groupMessageType or chatMode in payload\.$/,
    'the stored group message must retain a stable speaker even when profile lookup has no name');
  assert.equal(topicMetadataReply.sessionId, 'sess_topic_metadata_test_1');
  assert.equal(topicMetadataReply.replyText, undefined);
} finally {
  await new Promise((resolve) => topicMetadataServer.close(resolve));
}


const logRequests = [];
let logPayload;
const logServer = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  logRequests.push(`${req.method} ${req.url}`);
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/api/sessions/sess_log_1' && ['GET', 'PATCH'].includes(req.method)) {
    res.end(JSON.stringify({ session: { id: 'sess_log_1', tool: 'codex', systemPrompt: JSON.parse(body || '{}').systemPrompt || '' } }));
  } else if (req.url === '/api/sessions/sess_log_1/messages' && req.method === 'POST') {
    logPayload = JSON.parse(body);
    res.writeHead(202);
    res.end(JSON.stringify({ run: { id: 'run_log_new' }, response: { id: 'response_log_new' } }));
  } else {
    res.writeHead(404);
    res.end(JSON.stringify({ error: 'unexpected request' }));
  }
});
await new Promise(resolve => logServer.listen(0, '127.0.0.1', resolve));
try {
  const receipt = await submitRemoteLabRequest({
    authCookie: 'session_token=test-cookie',
    config: { chatBaseUrl: `http://127.0.0.1:${logServer.address().port}`,
      sessionFolder: repoRoot, sessionTool: 'codex', sourceRouteId: 'bot-2' },
  }, { chatType: 'p2p', chatId: 'chat_log_1', messageId: 'msg_log_1',
    messageText: '请核实上一个 Run\n失败在哪里', replyModeOverride: 'inline',
    logContinuation: { sessionId: 'sess_log_1', runId: 'run_prior' } });
  assert.equal(receipt.sessionId, 'sess_log_1');
  assert.equal(logPayload.text, '请核实上一个 Run\n失败在哪里');
  assert.deepEqual(logPayload.sourceContext.feishuLog, { sessionId: 'sess_log_1', runId: 'run_prior' });
  assert.equal(logPayload.sourceDelivery.target.conversationKind, 'main');
  assert.equal(logRequests.some(path => path === 'POST /api/sessions'), false,
    '/log must continue the selected Session without creating another');
} finally {
  await new Promise(resolve => logServer.close(resolve));
}

console.log('ok - admission returns the durable receipt without waiting for AI or sending');
console.log('ok - Feishu image payloads are downloaded and submitted as RemoteLab attachments');
console.log('ok - mention tokens are rendered inbound and compiled outbound');
console.log('ok - topic metadata fallback preserves default thread delivery');
console.log('ok - whitelist file reloads without restart');
console.log('ok - whitelist access stays limited to explicit sender identities');
console.log('ok - /thread accepts task text and binds its reply Thread to the new Session');
console.log('ok - generated Feishu sessions use the feishu app scope');
console.log('ok - queued and preparing replies return acceptance immediately');
console.log('ok - source delivery worker persists external receipts');

await rm(tempHome, { recursive: true, force: true });

const emojiPost = JSON.parse(await buildFeishuPostContent('[在做了] 嗨，我是 Index，你的 AI 好同事！\n项目进度、具体 case、方案探讨，都可以丢给我。\n接着聊。[吃饭] 👋', []));
assert.equal(emojiPost.zh_cn.content[0][0].emoji_type, 'OnIt');
assert.equal(emojiPost.zh_cn.content[2][1].emoji_type, 'EatingFood');
assert.match(JSON.stringify(emojiPost), /👋/);
for (const literal of ['`[吃饭]`', '[吃饭](https://example.com)', '\\[吃饭]', '```text\n[吃饭] 👋\n```', '```text\n[吃饭]']) {
  const post = JSON.parse(await buildFeishuPostContent(literal, []));
  assert.ok(!JSON.stringify(post).includes('"emotion"'), 'literal code and links must not become emoji');
  assert.match(JSON.stringify(post), /吃饭/);
}
assert.equal(normalizeReplyText('[注意] 保留说明。👩‍💻 🇨🇳'), '[注意] 保留说明。👩‍💻 🇨🇳');
