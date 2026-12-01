import { codexRuleRecoveryHook } from '../codex-rule-recovery.mjs';
import { buildCodexArgs, codexErrorMessage } from '../adapters/codex.mjs';
import { normalizeLimits, normalizeResetCredits } from '../../lib/codex-account-status.mjs';
import { clampReasoningEffort } from '../../lib/reasoning-effort-policy.mjs';
import { normalizeCodexModelId } from '../../lib/legacy-micro-agent.mjs';
import { nativeQuestionAnswers } from '../native-user-questions.mjs';
import { projectMainlineHooks, mainlineFinalAllowed } from '../../lib/project-mainline.mjs';
import { buildCodexToolBridgeOverrides } from '../codex-tool-bridge-config.mjs';

const nativeStatus = value => value === 'inProgress' ? 'in_progress' : value === 'declined' ? 'failed' : value;
const textInput = text => [{ type: 'text', text: String(text), text_elements: [] }];

function rpcError(value) {
  const error = new Error(value?.message || 'Codex App Server request failed');
  error.code = value?.code;
  error.data = value?.data;
  return error;
}

function execItem(item) {
  if (!item || !item.id) return null;
  const base = { id: item.id };
  switch (item.type) {
    case 'agentMessage': return { ...base, type: 'agent_message', text: item.text || '', ...(item.phase ? { phase: item.phase } : {}) };
    case 'reasoning': return { ...base, type: 'reasoning', text: (item.summary?.length ? item.summary : item.content || []).join('\n\n') };
    case 'plan': return { ...base, type: 'agent_message', text: item.text || '' };
    case 'commandExecution': return { ...base, type: 'command_execution', command: item.command || '', aggregated_output: item.aggregatedOutput || '', exit_code: item.exitCode, status: nativeStatus(item.status) };
    case 'fileChange': return { ...base, type: 'file_change', status: nativeStatus(item.status), changes: (item.changes || []).map(change => ({ path: change.path, kind: change.kind?.type || change.kind, diff: change.diff, ...(change.kind?.move_path ? { previousPath: change.path, path: change.kind.move_path } : {}) })) };
    case 'mcpToolCall': return { ...base, type: 'mcp_tool_call', server: item.server, tool: item.tool, arguments: item.arguments, result: item.result, error: item.error, status: nativeStatus(item.status) };
    case 'dynamicToolCall': return { ...base, type: 'mcp_tool_call', server: item.namespace || 'codex', tool: item.tool, arguments: item.arguments, result: item.contentItems, status: nativeStatus(item.status), ...(item.success === false ? { error: { message: 'Tool call failed' } } : {}) };
    case 'collabAgentToolCall': return { ...base, type: 'mcp_tool_call', server: 'collaboration', tool: item.tool, arguments: { prompt: item.prompt, receiverThreadIds: item.receiverThreadIds }, result: item.agentsStates, status: nativeStatus(item.status) };
    case 'webSearch': return { ...base, type: 'web_search', query: item.query || item.action?.query || '' };
    default: return null;
  }
}

/**
 * Codex's documented App Server protocol. The caller owns the child process and
 * durable transport; this driver serializes only RPC acknowledgements, never
 * model execution. The native turn owns steering and tool scheduling.
 */
export function createCodexDriver({ send, onEvent = () => {}, onSettled = () => {}, onError = () => {}, onQuestion = async () => ({ answers: {} }), options = {}, cwd } = {}) {
  if (typeof send !== 'function') throw new TypeError('Codex driver requires send');
  const configuredOptions = { ...options, model: normalizeCodexModelId(options.model), threadId: options.threadId || options.codexThreadId,
    reasoningEffort: clampReasoningEffort(options.reasoningEffort || options.effort),
    codexConfigOverrides: [
      ...(Array.isArray(options.codexConfigOverrides) ? options.codexConfigOverrides : []),
      ...buildCodexToolBridgeOverrides(),
    ],
  };
  const legacyArgs = buildCodexArgs('', configuredOptions);
  const args = ['app-server', '--listen', 'stdio://'];
  let sandbox = 'danger-full-access';
  // Reuse the existing runtime boundary, including guest sandbox and explicit
  // developer/app overrides. App Server does not accept exec-only CLI flags.
  for (let index = 1; index < legacyArgs.length - 1; index += 1) {
    const arg = legacyArgs[index];
    if (['-c', '--config', '--disable', '--enable'].includes(arg)) args.push(arg, legacyArgs[++index]);
    else if (arg === '-s') {
      sandbox = legacyArgs[++index];
      args.push('-c', `sandbox_mode=${JSON.stringify(sandbox)}`);
    }
    else if (arg === '--dangerously-bypass-approvals-and-sandbox') args.push('-c', 'sandbox_mode="danger-full-access"');
    else if (arg === '-m') args.push('-c', `model=${JSON.stringify(legacyArgs[++index])}`);
  }
  args.push('-c', 'approval_policy="never"');
  const recoveryHook = options.ruleRecoverySessionId ? codexRuleRecoveryHook(options.ruleRecoverySessionId) : null;
  const projectHooks = projectMainlineHooks(options.projectMainlineSessionId, options.projectMainlineConfigDir);
  const guardedFinal = projectHooks.length > 0;
  const nativeHooks = [...(recoveryHook ? [{ event: 'SessionStart', matcher: 'compact', command: recoveryHook.command, timeout: 30, additionalContextLimit: 0 }] : []), ...projectHooks];
  const hookConfig = {};
  for (const { event, matcher, ...handler } of nativeHooks) {
    (hookConfig['hooks.' + event] ||= []).push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', ...handler }] });
  }
  // Inline TOML is used only for generated, exactly trusted native handlers.
  const toml = value => Array.isArray(value) ? '[' + value.map(toml).join(',') + ']'
    : value && typeof value === 'object' ? '{' + Object.entries(value).map(([k,v]) => k + '=' + toml(v)).join(',') + '}' : JSON.stringify(value);
  for (const [key, value] of Object.entries(hookConfig)) args.push('-c', key + '=' + toml(value));

  let sequence = 0, closed = null, initialization = null, threadId = '', activeTurnId = '';
  let operationTail = Promise.resolve(), inputsInFlight = 0, asyncQuestionsPending = 0, lastTerminal = null, settledTerminalId = '';
  const pending = new Map(), completedTurns = new Set(), startedTurns = new Set(), items = new Map();
  const reasoningParts = new Map();
  const unfinishedItems = new Set();
  const announcedThreads = new Set();
  const asyncQuestions = new Set();
  const finalAnswerTurns = new Set();
  const ruleRecoveryFailures = new Map();
  const pendingFinals = new Map();

  function askAsync(item) {
    if (asyncQuestions.has(item.id)) return;
    asyncQuestions.add(item.id);
    const questions = item.questions.map((q, index) => ({ id: String(index), question: q.title, header: '',
      options: q.options?.map(label => ({ label, description: '' })),
    }));
    asyncQuestionsPending += 1;
    // Codex's Default-mode question tool is an async agentMessage, not a
    // server RPC. Its native contract delivers answers as a new user input.
    void Promise.resolve().then(() => onQuestion({ id: `async:${item.id}`, protocol: 'codex', questions }))
      .then(result => result.cancelled || (result.superseded && !Object.keys(result.answers).length) ? null : inputOperation(() => submitInput({ id: `question:${item.id}`, text: [
        'Answers to the previous questions:',
        ...questions.map(q => {
          const origin = result.resolutions?.find(r => r.key === q.id)?.origin;
          const value = nativeQuestionAnswers(result)[q.id]?.join(', ') || 'No answer';
          return `${q.question}: ${value}${origin === 'timeout' && !result.answers[q.id]?.length ? ' [system timeout fallback; not a user response]'
            : origin === 'superseded' ? ' [superseded by a later user message; not a user choice]' : ''}`;
        }),
      ].join('\n') })))
      .catch(error => { if (!closed) onError(error); })
      .finally(() => { asyncQuestionsPending -= 1; maybeSettle(); });
  }
  let usagePending = null;
  const observeUsage = result => {
    if (!options.observeCodexUsage) return;
    const buckets = normalizeLimits(result);
    if (buckets.length) onEvent({ type: 'remotelab.codex_usage', usage: { status: 'ready', buckets,
      ...(Object.hasOwn(result || {}, 'rateLimitResetCredits') ? { resetCredits: normalizeResetCredits(result) } : {}) } });
  };
  const readUsage = async () => {
    if (!initialization) throw new Error('Codex driver has not started');
    await initialization;
    // The instance sampler chooses one native process per account. Overlapping
    // reads share this RPC without joining the model-input acknowledgement tail.
    usagePending ||= request('account/rateLimits/read', {}).then(result => {
      const buckets = normalizeLimits(result);
      return { status: buckets.length ? 'ready' : 'unavailable', buckets, resetCredits: normalizeResetCredits(result) };
    }).finally(() => { usagePending = null; });
    return usagePending;
  };

  function request(method, params) {
    if (closed) return Promise.reject(closed);
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try { send({ id, method, params }); }
      catch (error) { pending.delete(id); reject(error); }
    });
  }
  function announceThread(id) {
    if (!id || announcedThreads.has(id)) return;
    announcedThreads.add(id);
    onEvent({ type: 'thread.started', thread_id: id });
  }
  function activateTurn(id) {
    if (!id || completedTurns.has(id)) return;
    activeTurnId = id;
    lastTerminal = null;
    if (!startedTurns.has(id)) {
      startedTurns.add(id);
      onEvent({ type: 'turn.started', turn_id: id });
    }
  }
  function maybeSettle() {
    if (closed || inputsInFlight || activeTurnId || !lastTerminal || lastTerminal.turnId === settledTerminalId) return;
    // A question-only turn still awaits its human answer. A later completed
    // final supersedes that wait; only actual input RPCs fence its settlement.
    if (asyncQuestionsPending && !lastTerminal.finalAnswerCompleted) return;
    settledTerminalId = lastTerminal.turnId;
    onSettled(lastTerminal);
  }
  function inputOperation(fn) {
    inputsInFlight += 1;
    const operation = operationTail.then(() => {
      if (closed) throw closed;
      return fn();
    }).finally(() => { inputsInFlight -= 1; maybeSettle(); });
    operationTail = operation.catch(() => {});
    return operation;
  }
  async function startTurn({ id, text }) {
    const result = await request('turn/start', {
      threadId, input: textInput(text),
      ...(id ? { clientUserMessageId: id } : {}),
      ...(configuredOptions.model ? { model: configuredOptions.model } : {}),
      ...(configuredOptions.reasoningEffort ? { effort: configuredOptions.reasoningEffort } : {}),
      ...(options.serviceTier ? { serviceTier: options.serviceTier } : {}),
    });
    const turnId = result?.turn?.id;
    if (!turnId) throw new Error('Codex turn/start did not return a turn id');
    activateTurn(turnId);
    return { accepted: true, id: id || null, threadId, turnId, mode: 'start' };
  }
  async function submitInput(input) {
    if (input.continuationOnly && !activeTurnId) throw Object.assign(new Error('Original execution ended; continuation cannot start a native turn'), { code: 'NATIVE_REJECTED' });
    if (input.referenceOnly && !activeTurnId) throw Object.assign(new Error('Reference cannot start a native turn'), { code: 'NATIVE_REJECTED' });
    if (!activeTurnId) return startTurn(input);
    const expectedTurnId = activeTurnId;
    try {
      const result = await request('turn/steer', {
        threadId, expectedTurnId, input: textInput(input.text),
        ...(input.id ? { clientUserMessageId: input.id } : {}),
      });
      if (!result?.turnId) throw new Error('Codex turn/steer did not return a turn id');
      return { accepted: true, id: input.id || null, threadId, turnId: result.turnId, mode: 'steer' };
    } catch (error) {
      // Only an explicit server rejection proves the input was not consumed.
      // Never retry a timeout, disconnect, or generic internal error.
      if (error.code === -32600 && /no active turn/i.test(error.message)) {
        if (activeTurnId === expectedTurnId) activeTurnId = '';
        if (input.continuationOnly) throw Object.assign(new Error('Original execution ended; continuation cannot restart a native turn'), { code: 'NATIVE_REJECTED' });
        if (input.referenceOnly) throw Object.assign(new Error('Reference cannot restart an ended native turn'), { code: 'NATIVE_REJECTED' });
        return startTurn(input);
      }
      throw error;
    }
  }
  function respondToServer(message) {
    const { id, method } = message;
    if (method === 'item/tool/requestUserInput') {
      inputsInFlight += 1;
      void Promise.resolve().then(() => onQuestion({ id: String(id), protocol: 'codex', questions: message.params?.questions }))
        .then(result => {
          if (!closed && !result.cancelled) send({ id, result: { answers: Object.fromEntries(Object.entries(nativeQuestionAnswers(result)).map(([key, values]) => [key, { answers: values }])) } });
        }).catch(error => { if (!closed) onError(error); })
        .finally(() => { inputsInFlight -= 1; maybeSettle(); });
      return;
    }
    let result;
    switch (method) {
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval': result = { decision: 'decline' }; break;
      case 'execCommandApproval':
      case 'applyPatchApproval': result = { decision: 'abort' }; break;
      case 'item/permissions/requestApproval': result = { permissions: {}, scope: 'turn' }; break;
      case 'mcpServer/elicitation/request': result = { action: 'cancel' }; break;
      case 'item/tool/call': result = { success: false, contentItems: [{ type: 'inputText', text: 'RemoteLab does not provide client-side dynamic tools.' }] }; break;
      default:
        send({ id, error: { code: -32601, message: `Unsupported client request: ${method}` } });
        onEvent({ type: 'error', message: `Codex requested unsupported client method ${method}` });
        return;
    }
    // Current unattended execution has no interactive approval surface. Decline
    // rather than silently invent approval, credentials, or a user's answer.
    send({ id, result });
    onEvent({ type: 'error', message: `Codex client request ${method} could not obtain interactive input.` });
  }
  function deltaItem(method, params) {
    const id = params.itemId;
    if (!id) return;
    let item = items.get(id);
    if (method === 'item/agentMessage/delta') {
      item ||= { id, type: 'agent_message', text: '' };
      item.text += params.delta || '';
    } else if (method === 'item/reasoning/summaryTextDelta') {
      item ||= { id, type: 'reasoning', text: '' };
      const parts = reasoningParts.get(id) || [];
      const index = Number.isInteger(params.summaryIndex) && params.summaryIndex >= 0 ? params.summaryIndex : 0;
      parts[index] = (parts[index] || '') + (params.delta || '');
      reasoningParts.set(id, parts);
      item.text = parts.join('\n\n');
    } else if (method === 'item/commandExecution/outputDelta') {
      // The completed item carries authoritative output. Keep only a bounded
      // live tail here: copying the growing transcript for every chunk turns a
      // large search into quadratic serialization and a blocked write queue.
      const delta = params.delta || '';
      const previous = item || { id, type: 'command_execution', command: '', status: 'in_progress', aggregated_output: '' };
      item = { ...previous, aggregated_output: (previous.aggregated_output + delta).slice(-4096),
        output_bytes: (previous.output_bytes ?? Buffer.byteLength(previous.aggregated_output)) + Buffer.byteLength(delta),
        output_preview: true };
    } else return;
    items.set(id, item);
    if (!(guardedFinal && item.type === 'agent_message' && item.phase !== 'commentary'))
      onEvent({ type: 'item.updated', native_stream: true, item: { ...item } });
  }
  function handle(message) {
    if (closed || !message || typeof message !== 'object') return;
    try {
      if (message.method && Object.hasOwn(message, 'id')) { respondToServer(message); return; }
      if (Object.hasOwn(message, 'id')) {
        const callback = pending.get(message.id);
        if (!callback) return;
        pending.delete(message.id);
        if (message.error) callback.reject(rpcError(message.error)); else callback.resolve(message.result);
        return;
      }
      const params = message.params || {};
      if (params.threadId && threadId && params.threadId !== threadId) return;
      switch (message.method) {
        case 'account/rateLimits/updated': observeUsage(params); break;
        case 'thread/started':
          // A child thread's start is not this session's resume identity.
          if (params.thread?.id === threadId) announceThread(threadId);
          break;
        case 'turn/started': activateTurn(params.turn?.id); break;
        case 'hook/completed': {
          const failure = (params.run?.entries || []).find(entry => entry.kind === 'stop'
            && entry.text?.startsWith('RemoteLab rule recovery failed:'));
          if (recoveryHook && params.run?.eventName === 'sessionStart' && failure) {
            ruleRecoveryFailures.set(params.turnId || activeTurnId, failure.text);
          }
          const projectFailure = (params.run?.entries || []).find(entry => entry.kind === 'stop'
            && entry.text?.startsWith('Project mainline check failed:'));
          if (guardedFinal && projectFailure) ruleRecoveryFailures.set(params.turnId || activeTurnId, projectFailure.text);
          break;
        }
        case 'turn/completed': {
          let turn = params.turn;
          const recoveryError = ruleRecoveryFailures.get(turn?.id);
          if (recoveryError) { turn = { ...turn, status: 'failed', error: {message: recoveryError} };ruleRecoveryFailures.delete(turn.id); }
          if (!turn?.id || completedTurns.has(turn.id)) break;
          const pendingFinal = pendingFinals.get(turn.id);
          if (guardedFinal && turn.status === 'completed' && pendingFinal) {
            if (mainlineFinalAllowed(options.projectMainlineSessionId, turn.id, options.projectMainlineConfigDir)) {
              onEvent({ type: 'item.completed', item: pendingFinal });
            } else turn = { ...turn, status: 'failed', error: { message: 'Project mainline check failed: final was not accepted; todo remains unfinished.' } };
          }
          pendingFinals.delete(turn.id);
          completedTurns.add(turn.id);
          if (activeTurnId === turn.id) { activeTurnId = ''; unfinishedItems.clear(); }
          const terminal = { status: turn.status, turnId: turn.id,
            ...(finalAnswerTurns.has(turn.id) ? { finalAnswerCompleted: true } : {}),
            ...(turn.error ? { error: codexErrorMessage(turn.error, 'Codex turn failed'), providerError: turn.error } : {}) };
          if (!activeTurnId) lastTerminal = terminal;
          onEvent(turn.status === 'failed'
            ? { type: 'turn.failed', thread_id: threadId, turn_id: turn.id, error: turn.error || { message: 'Codex turn failed' } }
            : { type: 'turn.completed', turn_id: turn.id, status: turn.status });
          maybeSettle();
          break;
        }
        case 'item/started':
        case 'item/completed': {
          const { id, type } = params.item || {};
          // Do not interrupt a tool, including new provider item types that this
          // client cannot render yet. Only model-only items are safe to stop.
          if (id && !['agentMessage', 'reasoning', 'plan', 'userMessage'].includes(type)) {
            if (message.method === 'item/started') unfinishedItems.add(id);
            else unfinishedItems.delete(id);
          }
          if (params.item?.type === 'agentMessage' && params.item.delivery === 'async' && params.item.questions?.length) {
            if (message.method === 'item/completed') askAsync(params.item);
            break;
          }
          if (message.method === 'item/completed' && params.item?.type === 'agentMessage'
              && ['final', 'final_answer'].includes(params.item.phase)) {
            const turnId = params.turnId || activeTurnId;
            if (turnId) finalAnswerTurns.add(turnId);
          }
          if (message.method === 'item/completed' && params.item?.type === 'contextCompaction') {
            onEvent({ type: 'remotelab.context_compacted', itemId: params.item.id });
          }
          const item = execItem(params.item);
          if (!item) break;
          items.set(item.id, item);
          if (guardedFinal && item.type === 'agent_message' && item.phase !== 'commentary') {
            if (message.method === 'item/completed') pendingFinals.set(params.turnId || activeTurnId, item);
          } else onEvent({ type: message.method === 'item/started' ? 'item.started' : 'item.completed', item });
          if (message.method === 'item/completed') {
            items.delete(item.id);
            reasoningParts.delete(item.id);
          }
          break;
        }
        case 'thread/tokenUsage/updated': {
          const usage = params.tokenUsage?.last;
          if (!usage) break;
          onEvent({ type: 'remotelab.context_metrics', contextTokens: usage.totalTokens, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedInputTokens: usage.cachedInputTokens, reasoningTokens: usage.reasoningOutputTokens, contextWindowTokens: params.tokenUsage.modelContextWindow, contextSource: 'codex_app_server',
            ...(params.tokenUsage.total ? { featureUsage: { threadId: params.threadId || threadId,
              inputTokens: params.tokenUsage.total.inputTokens, outputTokens: params.tokenUsage.total.outputTokens,
              cachedInputTokens: params.tokenUsage.total.cachedInputTokens } } : {}) });
          break;
        }
        case 'turn/plan/updated':
          onEvent({ type: 'item.completed', item: { id: `plan-${params.turnId}`, type: 'todo_list', items: (params.plan || []).map(step => ({ text: step.step, completed: step.status === 'completed' })) } });
          break;
        case 'error': onEvent({ type: 'error', message: params.error?.message || params.message || 'Codex provider error',
          ...(params.error ? { error: params.error } : {}),
          thread_id: params.threadId || threadId, turn_id: params.turnId || activeTurnId,
          ...(typeof params.willRetry === 'boolean' ? { will_retry: params.willRetry } : {}),
        }); break;
        default: deltaItem(message.method, params); break;
      }
    } catch (error) { onError(error); }
  }
  function start(prompt) {
    if (initialization) return Promise.reject(new Error('Codex driver already started'));
    initialization = inputOperation(async () => {
      await request('initialize', { clientInfo: { name: 'remotelab', version: '1.0.0' } });
      send({ method: 'initialized' });
      let recoveryConfig;
      if (nativeHooks.length) {
        const existing = await request('config/read', { includeLayers: false, ...(cwd ? { cwd } : {}) });
        const listing = await request('hooks/list', { cwds: cwd ? [cwd] : [] });
        const ownHooks = nativeHooks.map(expected => listing.data?.flatMap(entry => entry.hooks || []).find(hook =>
          hook.command === expected.command && hook.eventName === expected.event[0].toLowerCase() + expected.event.slice(1)
          && (hook.matcher || '') === (expected.matcher || '') && hook.source === 'sessionFlags'));
        if (ownHooks.some(hook => !hook?.currentHash || !hook.key)) throw new Error('Codex required native hook unavailable; refusing unguarded continuation');
        // Trust only our exact generated command for this process/thread. Do
        // not persist settings or enable/trust any other user/plugin hooks.
        const hookState = { ...(existing.config?.hooks?.state || {}) };
        if (existing.config?.features?.hooks !== true) {
          for (const hook of listing.data?.flatMap(entry => entry.hooks || []) || []) {
            if (!ownHooks.some(own => own.key === hook.key)) hookState[hook.key] = { ...hookState[hook.key], enabled: false };
          }
        }
        for (const own of ownHooks) hookState[own.key] = { ...hookState[own.key], enabled: true, trusted_hash: own.currentHash };
        recoveryConfig = { 'hooks.state': hookState, 'features.hooks': true, ...hookConfig };
      }
      const resumeId = configuredOptions.threadId;
      const result = await request(resumeId ? 'thread/resume' : 'thread/start', {
        approvalPolicy: 'never', sandbox,
        ...(recoveryConfig ? { config: recoveryConfig } : {}),
        // We only need the id; Codex still restores its full model context.
        // Avoid returning the entire transcript as one large JSONL frame.
        ...(resumeId ? { threadId: resumeId, excludeTurns: true } : {}),
        ...(cwd ? { cwd } : {}),
        ...(configuredOptions.model ? { model: configuredOptions.model } : {}),
      });
      threadId = result?.thread?.id;
      if (!threadId) throw new Error('Codex thread initialization did not return a thread id');
      announceThread(threadId);
      const effectivePrompt = buildCodexArgs(prompt, configuredOptions).at(-1);
      return startTurn({ id: options.requestId || options.inputId, text: effectivePrompt });
    });
    return initialization;
  }
  return {
    args, start, handle, readUsage,
    submit(input) {
      if (!initialization) return Promise.reject(new Error('Codex driver has not started'));
      return inputOperation(async () => {
        await initialization;
        try { return await submitInput(input); }
        catch (error) {
          if ([-32600, -32602].includes(error.code)) {
            error.rpcCode = error.code;
            error.code = 'NATIVE_REJECTED';
          }
          throw error;
        }
      });
    },
    canHandoff() {
      return !closed && Boolean(activeTurnId) && !inputsInFlight && !asyncQuestionsPending
        && !unfinishedItems.size && !finalAnswerTurns.has(activeTurnId);
    },
    requestHandoff() {
      if (!this.canHandoff()) return null;
      const turnId = activeTurnId;
      return { turnId, acknowledgement: request('turn/interrupt', { threadId, turnId }) };
    },
    async interrupt() {
      if (initialization) await initialization;
      if (!activeTurnId) return { interrupted: false };
      return request('turn/interrupt', { threadId, turnId: activeTurnId });
    },
    close(error = new Error('Codex driver closed')) {
      if (closed) return;
      closed = error;
      for (const callback of pending.values()) callback.reject(error);
      pending.clear();
    },
  };
}
