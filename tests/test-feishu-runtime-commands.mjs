import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const home = await mkdtemp(join(tmpdir(), 'remotelab-feishu-commands-'));
setIsolatedTestHome(home);
try {
  const { handleMessage, extractLocalCommand, recordFeishuThreadSessionBinding, summarizeEvent } = await import('../scripts/feishu-connector.mjs');
  const { handleFeishuRuntimeCommand } = await import('../connectors/feishu/runtime-commands.mjs');
  const session = { id: 's1', tool: 'codex', model: 'alpha', effort: 'low' };
  const catalog = {
    codex: { defaultModel: 'alpha', models: [
      { id: 'alpha', reasoning: { kind: 'enum', levels: ['low', 'high'], default: 'low' } },
      { id: 'beta', reasoning: { kind: 'enum', levels: ['medium', 'high'], default: 'medium' } },
    ] },
    pi: { defaultModel: 'provider/gamma', models: [{ id: 'provider/gamma', reasoning: { kind: 'none' } }] },
    claude: { defaultModel: 'sonnet', models: [
      { id: 'sonnet', reasoning: { kind: 'enum', levels: ['low', 'medium', 'high'], default: 'medium' } },
      { id: 'claude-opus-5-5', reasoning: { kind: 'enum', levels: ['low', 'medium', 'high'], default: 'medium' } },
    ] },
  };
  catalog['claude-provider'] = { models: ['claude-opus-5-5', 'claude-fable-5-2'].map(id => ({ id,
    reasoning: { kind: 'enum', levels: ['high'], default: 'high' } })) };
  const calls = [];
  let brokenCatalog = '';
  let claudeAvailable = true;
  let denyProvider = false;
  let usAvailable = false;
  catalog['agy-us'] = { defaultModel: 'gemini-4-hydrogen-xhigh', models: ['gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-high', 'gemini-4-carbon-high', 'gemini-4-neon-xhigh'].map(id => ({ id })) };
  catalog['antigravity'] = catalog['agy-us'];
  const request = async (path, options = {}) => {
    calls.push({ path, ...options });
    let json;
    if (path === '/api/tools') json = { tools: [{ id: 'codex', available: true }, { id: 'pi', available: true }, { id: 'claude', available: claudeAvailable }, { id: 'claude-provider', available: true }, { id: 'antigravity', available: true }, { id: 'agy-us', available: usAvailable }, { id: 'missing', available: false }] };
    else if (path === '/api/model-sources/check') {
      assert.equal(options.body.sourceContext.sourceRouteId, 'bot-2');
      if (denyProvider) return { response: { ok: false, status: 403 }, json: { code: 'MODEL_SOURCE_FORBIDDEN', error: 'Restricted source' } };
      json = { allowed: true };
    }
    else if (path.startsWith('/api/models?tool=')) {
      const tool = decodeURIComponent(path.split('=')[1]);
      if (tool === brokenCatalog) throw new Error('Current provider is unavailable');
      json = catalog[tool];
    }
    else if (path === '/api/runtime-presets') json = { presets: [
      { id: 'sota', model: 'frontier', effort: 'xhigh' },
      { id: 'quality', model: 'alpha', effort: 'high' },
      { id: 'balanced', model: 'beta', effort: 'medium' },
      { id: 'economy', model: 'cheap', effort: 'low' },
    ] };
    else if (path === '/api/session-conversations/resolve') json = { sessionId: options.body?.conversation?.target?.conversationKind === 'main' ? 's1' : null };
    else if (path === '/api/sessions') json = { sessions: [{ ...session, externalTriggerId: 'feishu:p2p:private' }] };
    else if (path === '/api/sessions/s1/latest-run') json = { sessionId: 's1', runId: 'run_prior' };
    else if (path === '/api/sessions/s1/langsmith?format=json') json = { status: 'available',
      sessionUrl: 'https://remote.example/?session=s1&tab=sessions',
      langsmithUrl: 'https://smith.langchain.com/o/workspace/projects/p/project/r/run',
      langsmithEntryUrl: 'https://remote.example/api/sessions/s1/langsmith' };
    else if (path === '/api/sessions/s1/progress-policy') {
      session.feishuProgressMode = options.body.mode === 'default' ? undefined : options.body.mode;
      session.feishuProgressRevision = (session.feishuProgressRevision || 0) + 1;
      json = { session: structuredClone(session) };
    }
    else if (path === '/api/sessions/s1') {
      if (options.method === 'PATCH') {
        if (Object.prototype.hasOwnProperty.call(options.body, 'runtimeTier')) {
          const preset = {
            sota: { model: 'frontier', effort: 'xhigh' },
            quality: { model: 'alpha', effort: 'high' },
            balanced: { model: 'beta', effort: 'medium' },
            economy: { model: 'cheap', effort: 'low' },
          }[options.body.runtimeTier];
          session.tool = 'codex';
          session.model = preset.model;
          session.effort = preset.effort;
          session.runtimeTier = options.body.runtimeTier;
        }
        if (Object.prototype.hasOwnProperty.call(options.body, 'tool')) session.tool = options.body.tool;
        if (Object.prototype.hasOwnProperty.call(options.body, 'model')) session.model = options.body.model;
        if (Object.prototype.hasOwnProperty.call(options.body, 'effort')) session.effort = options.body.effort;
        if (Object.prototype.hasOwnProperty.call(options.body, 'thinking')) session.thinking = options.body.thinking;
        if (options.body.feishuAntigravityHost === true) session.feishuAntigravityHost = true;
        else delete session.feishuAntigravityHost;
        session.feishuRuntimeSelection = {
          tool: session.tool,
          model: session.model,
          effort: session.effort,
          thinking: session.thinking === true,
        };
      }
      json = { session: structuredClone(session) };
    } else throw new Error(`Unexpected request ${path}`);
    return { response: { ok: true, status: 200 }, json };
  };
  let selection = { mode: 'ui', tool: 'codex', model: 'alpha', effort: 'low', thinking: false };
  const runtime = { config: { sourceRouteId: 'bot-2', responsePolicy: { group: 'all' } },
    storagePaths: { messageIndexPath: join(home, 'index.json') } };
  const summary = { chatId: 'chat', chatType: 'group', threadId: 'thread', tenantKey: 'tenant',
    messageId: 'm1', messageType: 'text', sender: { senderType: 'user' } };
  await recordFeishuThreadSessionBinding(runtime, summary, session.id);
  const options = { request, resolveDefault: async () => ({ ...selection }) };
  const run = (type, text = '', target = summary, extra = {}) => handleFeishuRuntimeCommand(runtime, target, { type, text }, { ...options, ...extra });
  assert.deepEqual(extractLocalCommand({ ...summary, messageText: '@_user_1 /model beta' }), { commands: [{ name: 'model', value: 'beta' }], body: '' });
  assert.deepEqual(extractLocalCommand({ ...summary, messageText: '@_user_1 /m beta' }), { commands: [{ name: 'model', value: 'beta' }], body: '' });
  assert.deepEqual(extractLocalCommand({ ...summary, messageText: '@_user_1 /tier sota' }), { commands: [{ name: 'tier', value: 'sota' }], body: '' });
  assert.deepEqual(extractLocalCommand({ ...summary, chatType: 'p2p', messageText: '/status' }), { commands: [{ name: 'status' }], body: '' });
  assert.match(extractLocalCommand({ ...summary, chatType: 'p2p', messageText: '/default model beta' }).error, /固定为 Auto/);
  assert.equal(extractLocalCommand({ ...summary,
    messageText: 'connector 命令易用性可能设计下，比如消息里带上很多命令（包括 /thread 之类）。',
  }), null, 'mentioning /thread in prose must not create a new task Session');
  assert.equal(extractLocalCommand({ ...summary, messageText: 'example: /model beta' }), null);
  for (const messageText of [
    '@_user_1 /mnt/train/public 的旧数据对象已全部删除',
    '/root/workspace/MUKA-FoundationModel 已经 git clone 了 git 仓库，看看能不能访问',
    '/modelled beta',
  ]) {
    assert.equal(extractLocalCommand({ ...summary, messageText }), null,
      'unregistered slash-prefixed text must not enter command handling');
  }
  const richThread = { ...summary, messageText: '@Task Bot /thread\n\nkeep the original table intact' };
  assert.deepEqual(extractLocalCommand(richThread), {
    commands: [{ name: 'thread' }], body: 'keep the original table intact',
  }, 'a rich-text mention must not hide the thread marker');
  for (const [messageText, body] of [
    ['/thread\n\nthen compare', 'then compare'],
    ['/thread then compare', 'then compare'],
    ['/thread\nthen compare', 'then compare'],
    ['/thread', ''],
    ['@_user_1 /thread', ''],
  ]) {
    assert.deepEqual(extractLocalCommand({ ...summary, messageText }), { commands: [{ name: 'thread' }], body });
  }
  assert.deepEqual(extractLocalCommand({ ...summary, messageText: '/quick\n\n直接回答' }), {
    commands: [{ name: 'quick' }], body: '直接回答',
  });
  for (const messageText of ['new task /THREAD', '请/thread调查', 'why does /thread fail?', '/inline\n\n/thread']) {
    assert.notEqual(extractLocalCommand({ ...summary, messageText })?.commands?.some(command => command.name === 'thread'), true,
      'thread must not be inferred from a prose or nested command mention');
  }
  for (const chatType of ['p2p', 'private']) {
    assert.deepEqual(extractLocalCommand({ ...summary, chatType, messageText: '/thread\n\ntask' }),
      { commands: [{ name: 'thread' }], body: 'task' }, 'private and group mainlines share the reply-mode commands');
  }
  assert.match(await run('status'), /作用范围：当前 Session/);
  assert.match(await run('model'), /\/model beta/);
  assert.equal(session.feishuRuntimeSelection, undefined, 'listing must not mutate the Session');
  assert.match(await run('model', 'beta'), /beta/);
  assert.deepEqual(session.feishuRuntimeSelection, { tool: 'codex', model: 'beta', effort: 'medium', thinking: false });
  selection = { mode: 'ui', tool: 'pi', model: 'provider/gamma', effort: '', thinking: false };
  assert.match(await run('status'), /beta/);
  assert.match(await run('effort', 'high'), /high/);
  assert.equal(session.feishuRuntimeSelection.effort, 'high');
  assert.match(await run('tier'), /\/tier sota/);
  assert.match(await run('tier', 'sota'), /frontier/);
  assert.equal(session.runtimeTier, 'sota');
  assert.equal(session.model, 'frontier');
  assert.equal(session.effort, 'xhigh');
  assert.match(await run('tier', 'auto'), /未知档位/);
  const beforeInvalid = structuredClone(session);
  assert.match(await run('effort', 'ultra'), /不支持/);
  assert.match(await run('model', 'unknown'), /不可用/);
  assert.match(await run('harness', 'missing'), /不可用/);
  assert.deepEqual(session, beforeInvalid, 'invalid commands never mutate preferences');
  assert.match(await run('harness', 'pi'), /provider\/gamma/);
  assert.deepEqual(session.feishuRuntimeSelection, { tool: 'pi', model: 'provider/gamma', effort: '', thinking: false });
  assert.match(await run('effort', 'high'), /不支持/);
  assert.match(await run('status'), /provider\/gamma/);
  assert.match(await run('model', 'beta', { ...summary, threadId: 'unbound' }), /话题/);
  assert.match(await run('model', '', { ...summary, threadId: '' }), /provider\/gamma/);
  assert.match(await run('status', '', { ...summary, threadId: '', chatType: 'p2p', chatId: 'private' }), /当前 Session/);
  assert.equal(calls.some(call => call.path === '/api/sessions' && call.method === 'POST'), false, 'commands never create AI sessions');

  const replies = [];
  let aiCalls = 0;
  const logTurns = [];
  const helpers = {
    requestRemoteLab: request,
    resolveFeishuRuntimeSelection: async () => ({ ...selection }),
    queueFeishuReply: async (_runtime, _summary, text) => replies.push(text),
    addProcessingReaction: async () => null,
    submitRemoteLabRequest: async (_runtime, inboundSummary) => {
      aiCalls++;
      logTurns.push(inboundSummary);
      assert(calls.some(call => call.path === '/api/sessions/s1/latest-run'), 'freeze the prior Run before admitting /log');
      return { sessionId: 's1', runId: `run_log_${aiCalls}` };
    },
  };
  {
    const admitted = [];
    const comparison = { ...helpers, submitRemoteLabRequest: async (_, msg) => {
      admitted.push(msg);
      return { sessionId: 's1', requestId: 'feishu:' + msg.messageId };
    } };
    const control = (messageText, extra = {}) => handleMessage(runtime, { ...summary,
      chatMode: 'topic', messageText, ...extra }, 'test', comparison);
    const before = structuredClone(session);
    await control('/compare 同一个问题\n/claude 也保留这行');
    assert.equal(admitted.length, 1, replies.at(-1));
    assert.equal(admitted[0].messageText, '同一个问题\n/claude 也保留这行');
    assert.deepEqual(admitted[0].feishuCompare.profiles.map(p => [p.tool, p.model]),
      [['codex', 'frontier'], ['claude', 'claude-opus-5-5'], ['antigravity', 'gemini-4-carbon-high']]);
    const { comparisonInputs } = await import('../chat/feishu-comparison.mjs');
    const { branches } = comparisonInputs(admitted[0].feishuCompare.profiles, { sourceContext: {} });
    assert.deepEqual(branches.map(b => b.runtimeSelection.feishuAntigravityHost), [undefined, undefined, true]);
    await control('/summary', { messageId: 'follow', rootId: 'm1' });
    assert.deepEqual(admitted[1]?.feishuCompare, { action: 'summary' });
    await control('/compare 新任务', { messageId: 'follow', rootId: 'm1' });
    await control('/compare', { messageId: 'empty' });
    await control('/compare 私聊', { chatType: 'p2p' });
    await control('/summary 多余参数');
    assert.equal(admitted.length, 2);
    assert.deepEqual(session, before);
    replies.length = 0;
  }
  const personalEntries = [];
  runtime.personalSettings = { enabled: s => s.chatType === 'p2p', publish: async (s, opts) => personalEntries.push({ s, opts }) };
  for (const text of ['我的设置', '个人设置', '/settings', '使用说明', 'My settings', 'How to use']) {
    await handleMessage(runtime, { ...summary, chatType: 'p2p', messageId: `personal-${text}`, messageText: text }, 'test', helpers);
    assert.equal(personalEntries.at(-1).opts.renew, true);
    assert.equal(personalEntries.at(-1).opts.view, ['使用说明', 'How to use'].includes(text) ? 'help' : 'settings');
    assert.equal(personalEntries.at(-1).opts.requestId, `personal-${text}`);
  }
  assert.equal(personalEntries.length, 6);
  assert.equal(aiCalls, 0, 'menu and personal commands do not start AI work');
  delete runtime.personalSettings;
  session.workboardPilot = true;
  const beforeProgressSelection = structuredClone(session.feishuRuntimeSelection);
  await handleMessage(runtime, { ...summary, messageId: 'progress-control', messageText: '/progress card' }, 'test', helpers);
  assert.match(replies.at(-1), /默认折叠/);
  assert.equal(session.feishuProgressMode, 'card');
  assert.deepEqual(session.feishuRuntimeSelection, beforeProgressSelection, 'display control must not change runtime settings');
  await handleMessage(runtime, { ...summary, messageId: 'progress-query', messageText: '/progress' }, 'test', helpers);
  assert.match(replies.at(-1), /作用范围：本轮任务/);
  await handleMessage(runtime, { ...summary, messageId: 'progress-with-task', messageText: '/progress messages\n\n不要执行这段正文' }, 'test', helpers);
  assert.match(replies.at(-1), /正文/);
  assert.equal(session.feishuProgressMode, 'card', 'invalid task combinations must not partly mutate the setting');
  assert.equal(aiCalls, 0, 'display controls must never call the Harness');
  replies.length = 0;
  await handleMessage(runtime, { ...summary, messageText: '/status' }, 'test', helpers);
  assert.match(replies.at(-1), /当前 Session/);
  await handleMessage(runtime, { ...summary, messageId: 'm2', messageText: '/help' }, 'test', helpers);
  assert.doesNotMatch(replies.at(-1), /\/follow|\/default/);
  assert.match(replies.at(-1), /\/tier/);
  assert.match(replies.at(-1), /\/log/);
  assert.match(replies.at(-1), /短名：\/m model、\/q quick/);
  await handleMessage(runtime, { ...summary, messageId: 'log-usage', messageText: '/log' }, 'test', helpers);
  assert.equal(aiCalls, 1);
  assert.match(logTurns.at(-1).messageText, /当前会话/);
  assert.deepEqual(logTurns.at(-1).logContinuation, { sessionId: 's1', runId: 'run_prior' });
  assert.equal(replies.length, 2, '/log should not emit a connector-authored reply');
  await handleMessage(runtime, { ...summary, messageId: 'log-current',
    messageText: '/log 我想 debug 下当前这个 session' }, 'test', helpers);
  assert.equal(logTurns.at(-1).messageText, '我想 debug 下当前这个 session');
  const prompt = '请解释失败原因\n并告诉我怎么查看 /model beta';
  await handleMessage(runtime, { ...summary, messageId: 'log-question', messageText: `/log ${prompt}` }, 'test', helpers);
  assert.equal(logTurns.at(-1).messageText, prompt, 'all following text reaches the model unchanged');
  assert.equal(logTurns.at(-1).startThread, undefined, 'an existing topic is continued');
  assert.equal(calls.some(call => call.path.startsWith('/api/sessions/search')), false);
  await handleMessage(runtime, { ...summary, chatType: 'p2p', chatId: 'private', threadId: '',
    messageId: 'log-private', messageText: '/log 私聊里的上一个 Run 怎么看？' }, 'test', helpers);
  assert.equal(logTurns.at(-1).logContinuation.sessionId, 's1');
  assert.equal(logTurns.at(-1).replyModeOverride, 'inline', 'private /log stays in the main conversation');
  const { prepareFeishuLogContinuation } = await import('../connectors/feishu/log-command.mjs');
  assert.match((await prepareFeishuLogContinuation('当前', { runtime,
    summary: { ...summary, threadId: 'unbound', messageId: 'unbound' }, request })).error, /还没有关联 Session/);
  assert.equal((await prepareFeishuLogContinuation('x'.repeat(1001), { runtime, summary, request })).question,
    'x'.repeat(1001), 'normal Session questions are not limited by the old search-query cap');
  assert.match((await prepareFeishuLogContinuation('anything', { runtime, summary,
    request: async () => { throw new Error('offline'); } })).error, /稍后重试/);
  assert.match((await prepareFeishuLogContinuation('anything', { runtime, summary,
    request: async path => path === '/api/sessions/s1/latest-run'
      ? { response: { ok: false } } : request(path) })).error, /暂不可用/);
  runtime.botIdentity = { openId: 'this-bot' };
  const botControl = await handleMessage(runtime, { ...summary, messageText: '/model provider/gamma',
    mentions: [{ openId: 'this-bot' }], sender: { senderType: 'app' } }, 'test', helpers);
  assert.equal(botControl.reason, 'bot_control_command');
  assert.equal(session.feishuRuntimeSelection?.tool, 'pi', 'peer bots cannot change runtime preferences');
  assert.equal(aiCalls, 4, 'control commands still do not run through a model');

  let quickSummary;
  await handleMessage(runtime, { ...summary, threadId: '', rootId: '', messageId: 'quick-task', messageText: '/q 只回答结论。' }, 'test', {
    addProcessingReaction: async () => null,
    submitRemoteLabRequest: async (_runtime, inboundSummary) => {
      quickSummary = inboundSummary;
      return { sessionId: 'quick-session', runId: 'run-quick' };
    },
  });
  assert.equal(quickSummary.quickMode, true);
  assert.equal(quickSummary.startThread, true);
  assert.equal(quickSummary.conversationKind, 'thread');
  assert.equal(quickSummary.messageText, '只回答结论。');

  let sotaPlan;
  let sotaSummary;
  let sotaSubmissions = 0;
  const sotaHelpers = {
    requestRemoteLab: request,
    resolveFeishuRuntimeSelection: async () => ({ tool: 'codex', model: 'auto', effort: '', thinking: false }),
    queueFeishuReply: async (_runtime, _summary, text) => replies.push(text),
    addProcessingReaction: async () => null,
    saveRuntimeCommand: async value => { sotaPlan = structuredClone(value); },
    submitRemoteLabRequest: async (_runtime, inboundSummary) => {
      assert.ok(sotaPlan, 'persist the runtime plan before submitting the task');
      sotaSubmissions += 1;
      sotaSummary = inboundSummary;
      return { sessionId: 's1', runId: 'run-sota' };
    },
  };
  const sotaSelection = { tool: 'codex', model: 'frontier', effort: 'xhigh', thinking: false, runtimeTier: 'sota' };
  await handleMessage(runtime, { ...summary, threadId: '', rootId: '', messageId: 'sota-task',
    messageText: '/sota 深入分析这个问题。' }, 'test', sotaHelpers);
  assert.equal(sotaSummary.startThread, true);
  assert.equal(sotaSummary.conversationKind, 'thread');
  assert.equal(sotaSummary.messageText, '深入分析这个问题。');
  assert.equal(sotaSummary.quickMode, undefined, 'SOTA retains Standard execution behavior');
  assert.deepEqual(sotaSummary.runtimeSelectionOverride, sotaSelection, 'resolve the configured preset, not a hardcoded model');
  assert.deepEqual(sotaPlan.selection, sotaSelection);
  assert.equal(sotaPlan.operations.length, 0, 'a new thread does not change an existing Session');
  const newSotaPlan = structuredClone(sotaPlan);

  // In a bound thread, SOTA persists the tier before admitting the task.
  await handleMessage(runtime, { ...summary, messageId: 'sota-follow-up', messageText: '/sota 继续深入分析。' }, 'test', sotaHelpers);
  assert.equal(session.runtimeTier, 'sota');
  assert.equal(session.model, 'frontier');
  assert.equal(session.effort, 'xhigh');
  assert.equal(sotaPlan.operations[0].sessionId, 's1');
  assert.equal(sotaSummary.threadId, 'thread');
  for (const chatType of ['p2p', 'topic']) {
    await handleMessage(runtime, { ...summary, chatType, threadId: '', rootId: '',
      messageId: `sota-${chatType}`, messageText: '/sota 处理这个任务。' }, 'test', sotaHelpers);
    assert.equal(sotaSummary.conversationKind, chatType === 'topic' ? 'thread' : 'main');
    assert.deepEqual(sotaSummary.runtimeSelectionOverride, sotaSelection);
  }

  const submittedBeforeInvalid = sotaSubmissions;
  const sessionBeforeInvalidSota = structuredClone(session);
  for (const messageText of ['/sota', '/sota --effort low 任务', '/sota\n/quick\n\n任务',
    '/sota\n/thread\n\n任务', '/sota\n/tier economy\n\n任务', '/sota\n/sota\n\n任务']) {
    await handleMessage(runtime, { ...summary, messageId: `invalid-${messageText}`, messageText }, 'test', sotaHelpers);
    assert.match(replies.at(-1), /需要正文|单独使用|命令重复/);
  }
  assert.equal(sotaSubmissions, submittedBeforeInvalid);
  assert.deepEqual(session, sessionBeforeInvalidSota, 'invalid shortcuts must not mutate the Session');
  session.executionProfile = 'quick';
  await handleMessage(runtime, { ...summary, messageId: 'sota-in-quick', messageText: '/sota 任务' }, 'test', sotaHelpers);
  assert.match(replies.at(-1), /创建时固定/);
  assert.equal(sotaSubmissions, submittedBeforeInvalid);
  delete session.executionProfile;

  // A saved SOTA plan can be replayed even when catalogs are unavailable.
  await handleMessage(runtime, { ...summary, threadId: '', rootId: '', messageId: 'sota-retry',
    messageText: '/sota 重试任务' }, 'test', { ...sotaHelpers,
    preparedRuntimeCommand: newSotaPlan,
    requestRemoteLab: async () => { throw new Error('must reuse the saved runtime plan'); },
  });
  assert.deepEqual(sotaSummary.runtimeSelectionOverride, sotaSelection);

  const beforeUs = structuredClone(session);
  await handleMessage(runtime, { ...summary, messageId: 'us-missing', messageText: '/agy-us hello' }, 'test', sotaHelpers);
  assert.match(replies.at(-1), /Harness 不可用：agy-us/);
  assert.deepEqual(session, beforeUs);
  usAvailable = true;
  await handleMessage(runtime, { ...summary, messageId: 'us-existing', messageText: '/agy-us hello' }, 'test', sotaHelpers);
  assert.equal(session.feishuRuntimeSelection.tool, 'agy-us');
  assert.equal(session.feishuRuntimeSelection.model, 'gemini-4-hydrogen-xhigh');
  assert.equal(sotaSummary.messageText, 'hello');
  assert.equal(sotaSummary.runtimeSelectionOverride.feishuAntigravityHost, undefined);
  // /agy-h, /agy-c and /agy-n run on the SG Antigravity harness; only /agy-us crosses to the US machine.
  for (const [shortcut, model] of [['agy-c', 'gemini-4-carbon-high'], ['agy-n', 'gemini-4-neon-xhigh'], ['agy-h', 'gemini-4-hydrogen-xhigh']]) {
    await handleMessage(runtime, { ...summary, messageId: `sg-${shortcut}`, messageText: `/${shortcut} --model x\n第二行` }, 'test', sotaHelpers);
    assert.deepEqual([session.feishuRuntimeSelection.tool, session.feishuRuntimeSelection.model], ['antigravity', model]);
    assert.equal(session.feishuAntigravityHost, true);
    assert.equal(sotaPlan.selection.feishuAntigravityHost, true);
    assert.equal(sotaSummary.messageText, '--model x\n第二行');
  }
  assert.equal(sotaSummary.threadId, 'thread');
  await handleMessage(runtime, { ...summary, messageId: 'sg-status', messageText: '/status' }, 'test', sotaHelpers);
  assert.match(replies.at(-1), /SG 主机账号/);
  await handleMessage(runtime, { ...summary, messageId: 'sg-model', messageText: '/model gemini-4-carbon-high' }, 'test', sotaHelpers);
  assert.equal(session.feishuAntigravityHost, true);
  await handleMessage(runtime, { ...summary, messageId: 'sg-default', messageText: '/harness antigravity' }, 'test', sotaHelpers);
  assert.equal(session.feishuAntigravityHost, undefined);
  assert.match(replies.at(-1), /个人绑定优先/);
  await handleMessage(runtime, { ...summary, threadId: '', rootId: '', messageId: 'sg-new', messageText: '/agy-c hello' }, 'test', sotaHelpers);
  assert.equal(sotaSummary.runtimeSelectionOverride.feishuAntigravityHost, true);
  assert.equal(sotaPlan.operations.length, 0);
  const claudeSelection = { tool: 'claude', model: 'claude-opus-5-5', effort: 'high', thinking: false };
  await handleMessage(runtime, { ...summary, threadId: '', rootId: '', messageId: 'claude-new',
    messageText: '/claude 处理任务' }, 'test', sotaHelpers);
  assert.equal(sotaSummary.startThread, true);
  assert.equal(sotaSummary.messageText, '处理任务');
  assert.equal(sotaSummary.quickMode, undefined);
  assert.deepEqual(sotaSummary.runtimeSelectionOverride, claudeSelection);
  assert.equal(sotaPlan.operations.length, 0);
  const newClaudePlan = structuredClone(sotaPlan);
  await handleMessage(runtime, { ...summary, messageId: 'claude-existing',
    messageText: '/claude 继续任务' }, 'test', sotaHelpers);
  assert.deepEqual(session.feishuRuntimeSelection, claudeSelection);
  assert.equal(sotaPlan.operations[0].sessionId, 's1');
  assert.equal(sotaSummary.threadId, 'thread');
  for (const chatType of ['p2p', 'topic']) {
    await handleMessage(runtime, { ...summary, chatType, threadId: '', rootId: '',
      messageId: `claude-${chatType}`, messageText: '/claude 处理任务' }, 'test', sotaHelpers);
    assert.equal(sotaSummary.conversationKind, chatType === 'topic' ? 'thread' : 'main');
    assert.deepEqual(sotaSummary.runtimeSelectionOverride, claudeSelection);
  }
  const beforeInvalidClaude = structuredClone(session);
  const beforeInvalidClaudeSubmissions = sotaSubmissions;
  for (const messageText of ['/claude', '/claude --effort low 任务', '/claude\n/sota\n\n任务',
    '/claude\n/quick\n\n任务', '/claude\n/thread\n\n任务', '/claude\n/claude\n\n任务']) {
    await handleMessage(runtime, { ...summary, messageId: `invalid-${messageText}`, messageText }, 'test', sotaHelpers);
    assert.match(replies.at(-1), /需要正文|单独使用|命令重复/);
  }
  claudeAvailable = false;
  await handleMessage(runtime, { ...summary, messageId: 'claude-unavailable', messageText: '/claude 任务' }, 'test', sotaHelpers);
  assert.match(replies.at(-1), /Harness 不可用/);
  claudeAvailable = true;
  const opusModel = catalog.claude.models.pop();
  await handleMessage(runtime, { ...summary, messageId: 'opus-unavailable', messageText: '/claude 任务' }, 'test', sotaHelpers);
  assert.match(replies.at(-1), /模型不可用/);
  catalog.claude.models.push(opusModel);
  assert.deepEqual(session, beforeInvalidClaude, 'invalid Claude shortcuts never partially persist a runtime switch');
  session.executionProfile = 'quick';
  await handleMessage(runtime, { ...summary, messageId: 'claude-in-quick', messageText: '/claude 任务' }, 'test', sotaHelpers);
  assert.match(replies.at(-1), /创建时固定/);
  delete session.executionProfile;
  assert.equal(sotaSubmissions, beforeInvalidClaudeSubmissions);
  await handleMessage(runtime, { ...summary, threadId: '', rootId: '', messageId: 'claude-retry',
    messageText: '/claude 重试任务' }, 'test', { ...sotaHelpers, preparedRuntimeCommand: newClaudePlan,
    requestRemoteLab: async () => { throw new Error('must reuse the saved runtime plan'); },
  });
  assert.deepEqual(sotaSummary.runtimeSelectionOverride, claudeSelection);

  await handleMessage(runtime, { ...summary, messageId: 'unconfigured-fable', messageText: '/claude-x 测试' }, 'test', sotaHelpers);
  assert.match(replies.at(-1), /未配置/);
  runtime.config.claudeShortcutHarness = 'claude-provider';
  const externalSelection = model => ({ tool: 'claude-provider', model, effort: 'high', thinking: false });
  const targets = [
    { ...summary, chatType: 'topic', threadId: '', rootId: '', sender: { senderType: 'user', openId: 'ou_a' } },
    { ...summary, chatId: 'other', threadId: '', rootId: '', sender: { senderType: 'user', openId: 'ou_b' } },
    { ...summary, chatId: 'private', chatType: 'p2p', threadId: '', rootId: '' },
    summary,
  ];
  for (const [i, cmd] of ['/Claude fast', '/claude-fast','/claudefast'].entries()) {
    await handleMessage(runtime, { ...summary, messageId:'direct-'+i, messageText:cmd+' 查看状态' }, 'test', sotaHelpers);
    assert.equal(sotaSummary.commandBlock.commands[0].direct,true);
    assert.equal(sotaSummary.messageText,'查看状态');
    assert.deepEqual(sotaSummary.runtimeSelectionOverride,externalSelection('claude-opus-5-5'));
  }
  for (const [index, target] of targets.entries()) {
    for (const [shortcut, model] of [['claude', 'claude-opus-5-5'], ['claude-x', 'claude-fable-5-2']]) {
      await handleMessage(runtime, { ...target, messageId: `provider-${index}-${shortcut}`, messageText: `/${shortcut} 测试` }, 'test', sotaHelpers);
      assert.equal(sotaSummary.conversationKind, target.chatType === 'p2p' ? 'main' : 'thread');
      assert.equal(sotaSummary.messageText, '测试');
      assert.deepEqual(sotaSummary.runtimeSelectionOverride, externalSelection(model));
      if (target === summary || target.chatType === 'p2p') assert.equal(sotaPlan.operations[0].sessionId, 's1');
      else assert.equal(sotaPlan.operations.length, 0);
    }
  }
  for (const [command, model] of [['claude', 'claude-opus-5-5'], ['claude-x', 'claude-fable-5-2']]) {
    const images = [{ tag: 'img', image_key: 'img_a' }, { tag: 'img', image_key: 'img_b' }];
    const caption = '/' + command + ' 检查这两张图';
    await handleMessage(runtime, { ...summary, messageId: 'image-' + command, messageType: 'post',
      messageText: '[image]\n[image]\n' + caption, rawContent: JSON.stringify({ zh_cn: { content: [
        ...images.map(img => [img]), [{ tag: 'text', text: caption }],
      ] } }), imageKeys: images.map(img => img.image_key) }, 'test', sotaHelpers);
    assert.deepEqual(sotaSummary.runtimeSelectionOverride, externalSelection(model));
    assert.deepEqual(sotaSummary.imageKeys, ['img_a', 'img_b']);
    assert.equal(sotaSummary.messageText, '检查这两张图');
  }
  const beforeDeniedProvider = structuredClone(session);
  const beforeDeniedSubmissions = sotaSubmissions;
  denyProvider = true;
  await assert.rejects(() => handleMessage(runtime, { ...summary, messageId: 'provider-denied', messageText: '/claude-x 测试' }, 'test', sotaHelpers),
    { code: 'MODEL_SOURCE_FORBIDDEN', retryable: false });
  assert.deepEqual(session, beforeDeniedProvider);
  assert.equal(sotaSubmissions, beforeDeniedSubmissions);
  denyProvider = false;
  const beforeProviderConflict = sotaSubmissions;
  await handleMessage(runtime, { ...summary, messageId: 'provider-conflict', messageText: '/claude-x --effort low 测试' }, 'test', sotaHelpers);
  assert.match(replies.at(-1), /单独使用/);
  assert.equal(sotaSubmissions, beforeProviderConflict);
  delete runtime.config.claudeShortcutHarness;

  let commandBlockSummary;
  let commandBlockPlan;
  await handleMessage(runtime, { ...summary, threadId: '', rootId: '', messageId: 'command-block-task', messageText: '/thread --harness pi --model provider/gamma 请执行这个任务。' }, 'test', {
    requestRemoteLab: request,
    resolveFeishuRuntimeSelection: async () => ({ mode: 'ui', tool: 'codex', model: 'alpha', effort: 'low', thinking: false }),
    addProcessingReaction: async () => null,
    saveRuntimeCommand: async value => { commandBlockPlan = structuredClone(value); },
    submitRemoteLabRequest: async (_runtime, inboundSummary) => {
      commandBlockSummary = inboundSummary;
      return { sessionId: 'new-task', runId: 'run-command-block' };
    },
  });
  assert.equal(commandBlockSummary.startThread, true);
  assert.equal(commandBlockSummary.conversationKind, 'thread');
  assert.equal(commandBlockSummary.messageText, '请执行这个任务。');
  assert.deepEqual(commandBlockSummary.runtimeSelectionOverride, {
    tool: 'pi', model: 'provider/gamma', effort: '', thinking: false,
  });
  assert.deepEqual(commandBlockPlan.selection, commandBlockSummary.runtimeSelectionOverride);

  // Persist the exact command plan before PATCH, then reuse it on inbox retry.
  selection = { mode: 'ui', tool: 'codex', model: 'alpha', effort: 'low', thinking: false };
  let plan;
  await run('model', 'beta', summary, { savePlan: async value => { plan = structuredClone(value); } });
  const pinned = structuredClone(session.feishuRuntimeSelection);
  selection = { mode: 'ui', tool: 'pi', model: 'provider/gamma', effort: '', thinking: false };
  const replay = await run('model', 'beta', summary, { prepared: plan });
  assert.match(replay, /beta/);
  assert.deepEqual(session.feishuRuntimeSelection, pinned, 'retry keeps the accepted command selection');
  session.executionProfile = 'quick';
  assert.match(await run('status'), /模式：Quick/);
  const patchCallsBeforeQuickMutation = calls.filter(call => call.path === '/api/sessions/s1' && call.method === 'PATCH').length;
  assert.match(await run('model', 'beta'), /创建时固定/);
  assert.equal(calls.filter(call => call.path === '/api/sessions/s1' && call.method === 'PATCH').length, patchCallsBeforeQuickMutation,
    'Quick Session runtime commands must not reach PATCH');
  delete session.executionProfile;
  session.feishuRuntimeSelection = { tool: 'pi', model: 'provider/gamma', effort: '', thinking: false };
  brokenCatalog = 'pi';
  assert.match(await run('harness'), /\/harness codex/, 'listing Harnesses works even if the current provider fails');
  assert.match(await run('harness', 'codex'), /codex/, 'switching away does not need the old provider catalog');
  console.log('test-feishu-runtime-commands: ok');
} finally {
  await rm(home, { recursive: true, force: true });
}
