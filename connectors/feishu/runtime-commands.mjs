import { describeFeishuWorkboards } from './workboard-component.mjs';
import { buildExternalTriggerId } from './index.mjs';
import { findFeishuThreadSessionBinding } from './session-flow.mjs';
import { AGY_SHORTCUT_HARNESSES, AGY_SHORTCUT_MODELS, AGY_SHORTCUTS, commandDefinition } from './command-parser.mjs';
import { buildFeishuSessionConversationTarget, isFeishuThreadConversation } from './reply-routing.mjs';
import { describeFeishuMuteSetting } from './conversation-settings.mjs';
import { describeSessionProgressPolicy, FEISHU_PROGRESS_MODES, progressPolicyForRun, usesOctober7GroupMessaging } from '../../lib/session-progress-policy.mjs';
import { isQuickSession } from '../../lib/quick-session-profile.mjs';
import {
  completeRuntimeProfile,
  findRuntimeModelChoice,
  reasoningForRuntimeProfile,
} from '../../lib/runtime-profile.mjs';

const trim = value => typeof value === 'string' ? value.trim() : '';
const CONFIG_COMMANDS = new Set(['harness', 'model', 'effort', 'tier']);
const CLAUDE_SHORTCUT_MODELS = Object.freeze({ claude: 'claude-opus-5-5', 'claude-x': 'claude-fable-5-2' });
const HELP = [
  '/compare 问题 — 在话题群新发一帖，另开 GPT、Claude、Gemini 三个独立话题。原帖自动汇总，可直接续聊。',
  '/summary — 发起人在原帖汇总各话题后续讨论。',
  '/new — 私聊开启新对话；旧对话和已接任务保留。项目工作建议在对应群新开话题。',
  '任务命令可把正文写在同行：/inline [修饰参数] 正文、/thread [修饰参数] 正文、/quick 正文、/sota 正文、/claude 正文。',
  '/inline 和 /thread 的修饰参数：--harness <名称>、--model <模型 ID>、--effort <级别>。',
  '普通聊天群支持 inline/thread；话题群固定使用 Thread。Quick 是独立执行模式，不改变回复位置。',
  '短名：/m model、/q quick。',
  '/status — 查看当前范围的 Harness、模型和 Effort',
  '/progress [expanded|collapsed] — 查看或设置本轮工作过程默认展开或折叠',
  '/project — 查看当前群的项目入口；memory 查看记忆，tasks 查看自动任务，audit 查看修改记录',
  '/log [问题] — 在当前 Session 继续对话，核实上一 Run 的 LangSmith 记录并回答问题',
  '/harness [名称] — 查看或修改当前任务使用的 Harness',
  '/model [模型 ID] — 查看或修改当前任务使用的模型',
  '/effort [级别] — 查看或修改当前任务的 Effort',
  '/tier [sota|quality|balanced|economy] — 只修改当前 Session 的模型档位',
  '/mute — 静默当前话题或聊天；明确 @ 可单次唤醒',
  '/unmute — 恢复当前话题或聊天的正常响应',
  '/inline [修饰参数] 正文 — 在群聊或私聊主线继续并直接回复',
  '/thread [修饰参数] 正文 — 从主线新建 Thread Session 并在线程中回复',
  '/quick 正文 — 在当前新主线或新话题创建 Quick Session；回复位置遵循聊天拓扑',
  '/sota 正文 — 使用 SOTA 档位执行任务；已有 Standard Session 切换为 SOTA，回复位置遵循聊天拓扑',
  '/agy-h 正文 — 使用 SG 主机账号和 Gemini 4 Hydrogen XHigh 处理文字、图片和文件',
  '/agy-c 正文 — 同上，使用 Gemini 4 Carbon、High；/agy-n 使用 Gemini 4 Neon、XHigh',
  '这三个命令和同话题续聊都用 SG 主机账号。发送 /harness antigravity 可恢复个人绑定优先，未绑定时使用公用池。',
  '/agy-us 正文 — 使用 US 机器上的 Antigravity、Gemini 4 Hydrogen、XHigh',
  '/claude fast 正文 — 本轮由 Claude 直接执行和验证，禁止交给子会话。也可用 /claude-fast 正文。',
  '/claude 正文 — 使用 Claude Code、Opus 5.5、high 执行任务；当前 Standard Session 后续继续使用此配置，回复位置遵循聊天拓扑',
  '/help — 查看命令',
].join('\n');

async function requestJson(request, path, options) {
  const result = await request(path, options);
  if (!result.response?.ok) throw new Error(result.json?.error || `RemoteLab request failed (${result.response?.status || 'unknown'})`);
  return result.json;
}

export async function findCommandSession(runtime, summary, request) {
  const binding = await findFeishuThreadSessionBinding(runtime, summary);
  if (binding?.sessionId) {
    return (await requestJson(request, `/api/sessions/${encodeURIComponent(binding.sessionId)}`)).session;
  }
  if (isFeishuThreadConversation(summary)) return null;
  const conversation = {
    connector: 'feishu',
    sourceRouteId: runtime.config?.sourceRouteId || 'default',
    target: buildFeishuSessionConversationTarget({ ...summary, conversationKind: 'main' }),
  };
  const resolved = await requestJson(request, '/api/session-conversations/resolve', {
    method: 'POST', body: { conversation },
  });
  if (resolved.sessionId) {
    return (await requestJson(request, `/api/sessions/${encodeURIComponent(resolved.sessionId)}`)).session;
  }
  const { sessions = [] } = await requestJson(request, '/api/sessions');
  return sessions.find(session => !session.archived && session.externalTriggerId === buildExternalTriggerId(summary)) || null;
}

function reasoningFor(catalog, model) {
  return reasoningForRuntimeProfile(catalog, model);
}

function completeSelection(selection, catalog) {
  return { ...completeRuntimeProfile(selection, catalog), thinking: selection.thinking === true };
}

function describe(selection) {
  return [
    '作用范围：当前 Session',
    `Harness：${selection.tool}`,
    ...(selection.tool === 'antigravity' ? [selection.feishuAntigravityHost
      ? '飞书账号策略：SG 主机账号' : '飞书账号策略：个人绑定优先，未绑定时使用公用池'] : []),
    `Model：${selection.model || 'Harness 默认'}`,
    `Effort：${selection.effort || '不适用'}`,
  ].join('\n');
}

function modelList(catalog) {
  const models = catalog.models || [];
  return models.length ? models.slice(0, 40).map(model => `/model ${model.id}`).join('\n')
    + (models.length > 40 ? `\n共 ${models.length} 个模型，以上显示前 40 个；也可以直接输入完整模型 ID。` : '')
    : '当前 Harness 未提供可选模型。';
}

function sessionSelection(session, fallback) {
  if (!session) return null;
  const saved = session.feishuRuntimeSelection || session;
  return {
    tool: trim(saved.tool) || trim(fallback?.tool),
    model: trim(saved.model),
    effort: trim(saved.effort),
    thinking: saved.thinking === true,
    runtimeTier: trim(session.runtimeTier),
  };
}

function normalizeCommands(commands) {
  return (Array.isArray(commands) ? commands : []).map(command => ({
    name: trim(command?.name || command?.type).toLowerCase(),
    field: trim(command?.field),
    value: trim(command?.value || command?.text),
  }));
}

function validateCommandSet(commands) {
  const seen = new Set();
  let hasQuery = false;
  let hasMutation = false;
  for (const command of commands) {
    if (!command.name) return '命令名称不能为空。';
    if (['help', 'status'].includes(command.name)) hasQuery = true;
    if (CONFIG_COMMANDS.has(command.name) || ['mute', 'unmute'].includes(command.name)) hasMutation = true;
    const key = command.name;
    if (seen.has(key)) return `命令重复：/${command.name}。同一字段一条消息只能设置一次。`;
    seen.add(key);
  }
  if (hasQuery && hasMutation) return '/help 或 /status 不能和配置变更放在同一个命令块中。';
  if (commands.some(command => command.name === 'inline') && commands.some(command => command.name === 'thread')) {
    return '/inline 和 /thread 不能同时使用。';
  }
  for (const shortcut of ['quick', 'sota', ...AGY_SHORTCUTS, ...Object.keys(CLAUDE_SHORTCUT_MODELS)]) {
    if (commands.some(command => command.name === shortcut)
      && commands.some(command => command.name !== shortcut
        && (commandDefinition(command.name)?.task || CONFIG_COMMANDS.has(command.name)))) {
      return `/${shortcut} 需要单独使用，不能和任务或运行时配置命令组合。`;
    }
  }
  return '';
}

/** Build a complete, side-effect-free runtime command plan. */
export async function prepareFeishuRuntimeCommandPlan(runtime, summary, rawCommands, {
  request, resolveDefault, taskMode = false,
} = {}) {
  const inputCommands = normalizeCommands(rawCommands);
  const validationError = validateCommandSet(inputCommands);
  if (validationError) return { error: validationError, text: validationError, operations: [] };
  const claudeShortcutHarness = runtime.config?.claudeShortcutHarness;
  const claudeShortcut = inputCommands.find(command => Object.hasOwn(CLAUDE_SHORTCUT_MODELS, command.name));
  const baseHelp = claudeShortcutHarness
    ? `${HELP}\n/claude-x 正文 — 使用第三方 Claude Code、Fable 5.2、high；/claude 使用同一供应商的 Opus 5.5、high。`
    : HELP;
  const help = usesOctober7GroupMessaging({ conversation: { connector: 'feishu', target: summary } })
    ? baseHelp.replace('/progress [expanded|collapsed] — 查看或设置本轮工作过程默认展开或折叠',
      '/progress [messages|card|default] — 查看或设置当前会话的进展提示') : baseHelp;
  if (inputCommands.some(command => command.name === 'progress')) {
    const fail = text => ({ error: text, text, operations: [] });
    if (taskMode || inputCommands.length !== 1) return fail('/progress 请单独发送，不与任务正文或其他命令组合。');
    const session = summary?.startThread ? null : await findCommandSession(runtime, summary, request);
    if (!session) return fail('请在已有会话中发送 /progress；这个命令不会新建任务。');
    const mode = inputCommands[0].value.toLowerCase();
    if (usesOctober7GroupMessaging(session)) {
      if (mode && !['messages', 'card', 'default'].includes(mode)) return fail('用法：/progress messages（卡片＋新消息）、/progress card（只更新卡片）、/progress default（恢复默认）。');
      if (mode === 'card' && session.workboardPilot !== true) return fail('当前会话未启用进展卡片，请继续使用新消息提示。');
      return { commands: inputCommands, sessionId: session.id, operations: mode ? [{
        scope: 'session-progress', sessionId: session.id, mode,
        expectedRevision: session.feishuProgressRevision || 0, changeId: `command:${summary.messageId}`,
      }] : [], text: `${describeSessionProgressPolicy(session)}\n作用范围：当前会话\n/progress messages：卡片＋新消息\n/progress card：只更新卡片\n/progress default：恢复默认\n需要你回复的问题和最终结果仍发消息。` };
    }
    if (mode && !FEISHU_PROGRESS_MODES.has(mode)) return fail('用法：/progress expanded（默认展开）、/progress collapsed（默认折叠）。');
    if (mode && session.workboardPilot !== true) return fail('当前会话未启用进展卡片，请继续使用新消息提示。');
    return { commands: inputCommands, sessionId: session.id, operations: mode ? [{
      scope: 'session-progress', sessionId: session.id, mode,
      runId: session.activeRunId || session.feishuProgressRunId || '',
      expectedRevision: session.feishuProgressRevision || 0,
      changeId: `command:${summary.messageId}`,
    }] : [], text: `${describeSessionProgressPolicy(session)}\n作用范围：本轮任务；可直接在卡片中展开或折叠工作过程。\n/progress expanded：默认展开\n/progress collapsed：默认折叠\n普通进展在卡片内更新；需要你回复的问题和最终结果仍单独发消息。` };
  }
  if (claudeShortcut?.name === 'claude-x' && !claudeShortcutHarness) {
    const text = '当前机器人未配置 /claude-x 的模型提供商。';
    return { error: text, text, operations: [] };
  }
  // Shortcuts reuse ordinary runtime validation, persistence and inbox retry.
  const commands = inputCommands.flatMap(command => {
    if (Object.hasOwn(AGY_SHORTCUT_MODELS, command.name)) return [
      { name: 'harness', value: AGY_SHORTCUT_HARNESSES[command.name] },
      { name: 'model', value: AGY_SHORTCUT_MODELS[command.name] },
    ];
    if (command.name === 'sota') return [{ name: 'tier', value: 'sota' }];
    if (command === claudeShortcut) return [
      { name: 'harness', value: claudeShortcutHarness || 'claude' },
      { name: 'model', value: CLAUDE_SHORTCUT_MODELS[command.name] },
      { name: 'effort', value: 'high' },
    ];
    return [command];
  });

  const getCatalog = async tool => requestJson(request, `/api/models?tool=${encodeURIComponent(tool)}`);
  const catalogs = new Map();
  const catalogFor = async tool => {
    if (!catalogs.has(tool)) catalogs.set(tool, await getCatalog(tool));
    return catalogs.get(tool);
  };
  const defaults = await resolveDefault();
  const session = summary?.startThread ? null : await findCommandSession(runtime, summary, request);
  let selection = sessionSelection(session, defaults) || { ...defaults };
  let catalog = null;
  const operations = [];
  const notes = [];

  const mutatesSessionRuntime = commands.some(command => (
    ['harness', 'model', 'effort', 'tier'].includes(command.name) && command.value
  ));
  if (isQuickSession(session) && mutatesSessionRuntime) {
    const text = 'Quick Session 的 Harness、模型和 Effort 在创建时固定；请新建 Standard Session。';
    return { error: text, text, operations: [] };
  }

  for (const command of commands) {
    if (command.name === 'help') {
      notes.push(help);
      continue;
    }
    if (command.name === 'status') {
      if (isQuickSession(session)) {
        notes.push(`模式：Quick（创建后固定）\n${describeSessionProgressPolicy(session)}\n${await describeFeishuMuteSetting(runtime, summary)}${describeFeishuWorkboards(runtime)}`);
        continue;
      }
      catalog = catalog || await catalogFor(selection.tool);
      selection = completeSelection(selection, catalog);
      notes.push(`${describe({ ...selection, feishuAntigravityHost: session?.feishuAntigravityHost })}\n${describeSessionProgressPolicy(session)}\n${await describeFeishuMuteSetting(runtime, summary)}${describeFeishuWorkboards(runtime)}`);
      continue;
    }
    if (!CONFIG_COMMANDS.has(command.name)) continue;
    if (!session && !taskMode && command.value) {
      return { error: '请在已有任务话题或私聊会话中执行此命令；也可以把命令块和任务正文放在同一条消息中。',
        text: '请在已有任务话题或私聊会话中执行此命令；也可以把命令块和任务正文放在同一条消息中。', operations: [] };
    }
    if (command.name === 'tier') {
      const { presets = [] } = await requestJson(request, '/api/runtime-presets');
      if (!command.value) {
        const currentTier = selection.runtimeTier
          || presets.find((preset) => preset.model === selection.model && (preset.effort || '') === (selection.effort || ''))?.id
          || 'custom';
        notes.push(`当前档位：${currentTier}\n${presets.map((preset) => `/tier ${preset.id}`).join('\n')}`);
        continue;
      }
      const preset = presets.find((entry) => entry.id === command.value.toLowerCase());
      if (!preset) {
        return { error: `未知档位：${command.value}。`, text: `未知档位：${command.value}。\n${presets.map((entry) => `/tier ${entry.id}`).join('\n')}`, operations: [] };
      }
      selection = {
        tool: 'codex',
        model: preset.model,
        effort: preset.effort || '',
        thinking: false,
        runtimeTier: preset.id,
      };
      catalog = await catalogFor('codex');
      continue;
    }
    if (command.name === 'harness') {
      const { tools = [] } = await requestJson(request, '/api/tools');
      if (!command.value) {
        notes.push(`当前 Harness：${selection.tool}\n${tools.filter(tool => tool.available).map(tool => `/harness ${tool.id}`).join('\n')}`);
        continue;
      }
      if (!tools.some(tool => tool.id === command.value && tool.available)) {
        return { error: `Harness 不可用：${command.value}。`, text: `Harness 不可用：${command.value}。`, operations: [] };
      }
      const nextCatalog = await catalogFor(command.value);
      selection = completeSelection(command.value === selection.tool ? selection : { tool: command.value }, nextCatalog);
      catalog = nextCatalog;
      continue;
    }
    if (command.name === 'model') {
      catalog = catalog || await catalogFor(selection.tool);
      selection = completeSelection(selection, catalog);
      if (!command.value) {
        notes.push(`当前 Model：${selection.model || 'Harness 默认'}\n${modelList(catalog)}`);
        continue;
      }
      if (!findRuntimeModelChoice(catalog, command.value)) {
        return { error: `当前 Harness 下模型不可用：${command.value}。`, text: `当前 Harness 下模型不可用：${command.value}。\n${modelList(catalog)}`, operations: [] };
      }
      selection = completeSelection({ ...selection, model: command.value,
        ...(command.value !== selection.model ? { effort: '', thinking: false } : {}) }, catalog);
      continue;
    }
    if (command.name === 'effort') {
      catalog = catalog || await catalogFor(selection.tool);
      selection = completeSelection(selection, catalog);
      if (!command.value) {
        const reasoning = reasoningFor(catalog, selection.model);
        notes.push(reasoning.kind === 'enum'
          ? `当前 Effort：${selection.effort}\n${reasoning.levels.map(level => `/effort ${level}`).join('\n')}`
          : '当前模型不支持选择思考强度。');
        continue;
      }
      const reasoning = reasoningFor(catalog, selection.model);
      if (reasoning.kind !== 'enum' || !reasoning.levels.includes(command.value)) {
        return { error: `当前模型不支持此思考强度：${command.value}。`, text: `当前模型不支持此思考强度：${command.value}。`, operations: [] };
      }
      selection.effort = command.value;
    }
  }

  // Preserve the account choice separately from the model. An explicit
  // /harness antigravity restores ordinary routing, /model and /effort keep it.
  if (selection.tool === 'antigravity') {
    selection.feishuAntigravityHost = inputCommands.some(c => AGY_SHORTCUT_HARNESSES[c.name] === 'antigravity')
      || (!inputCommands.some(c => c.name === 'harness' && c.value) && session?.feishuAntigravityHost === true);
  }
  if (session && commands.some(command => (
    ['harness', 'model', 'effort', 'tier'].includes(command.name) && command.value
  ))) {
    const tierCommand = commands.find(command => command.name === 'tier' && command.value);
    operations.push({
      scope: 'session',
      sessionId: session.id,
      selection,
      ...(tierCommand ? { runtimeTier: selection.runtimeTier } : {}),
    });
  }
  if (notes.length === 0 && operations.length > 0) {
    const sessionOperation = operations.find(operation => operation.scope === 'session');
    if (sessionOperation) notes.push(`已更新当前 Session 配置。\n${describe(selection)}`);
  }
  return { commands, operations, selection, sessionId: session?.id || '', text: notes.join('\n\n') || help };
}

export async function applyFeishuRuntimeCommandPlan(plan, { request, authorizeSelection } = {}) {
  if (authorizeSelection && plan.selection && (plan.operations?.length || plan.commands?.some(command => CONFIG_COMMANDS.has(command.name) && command.value))) {
    await authorizeSelection(plan.selection.tool);
  }
  let text = plan.text;
  for (const operation of plan.operations || []) {
    if (operation.scope === 'session-progress') {
      const { session } = await requestJson(request, `/api/sessions/${encodeURIComponent(operation.sessionId)}/progress-policy`, {
        method: 'POST', body: { mode: operation.mode, expectedRevision: operation.expectedRevision, changeId: operation.changeId,
          ...(operation.runId ? { runId: operation.runId } : {}) },
      });
      text = usesOctober7GroupMessaging(session)
        ? `${describeSessionProgressPolicy(session)}\n仅当前会话生效；需要你回复的问题和最终结果仍发消息。`
        : `已设置本轮工作过程的默认展开状态。\n${describeSessionProgressPolicy(progressPolicyForRun(session, operation.runId || undefined))}\n普通进展继续在卡片内更新；问题和最终结果仍单独发消息。`;
      continue;
    }
    const { session } = await requestJson(request, `/api/sessions/${encodeURIComponent(operation.sessionId)}`, {
      method: 'PATCH',
      body: operation.runtimeTier
        ? { runtimeTier: operation.runtimeTier }
        : {
          ...(typeof operation.selection.feishuAntigravityHost === 'boolean'
            ? { feishuAntigravityHost: operation.selection.feishuAntigravityHost } : {}),
          tool: operation.selection.tool, model: operation.selection.model || '', effort: operation.selection.effort || '', thinking: operation.selection.thinking === true,
        },
    });
    const persisted = session?.feishuRuntimeSelection || session;
    if (typeof operation.selection.feishuAntigravityHost === 'boolean'
        && (session?.feishuAntigravityHost === true) !== operation.selection.feishuAntigravityHost) {
      throw Object.assign(new Error('未能保存飞书 Antigravity 账号选择，本次任务未提交。'),
        { code: 'AGY_HOST_UNAVAILABLE', retryable: false });
    }
    if (operation.runtimeTier && session?.runtimeTier !== operation.runtimeTier) throw new Error('RemoteLab did not persist the requested Session tier');
    if (persisted?.tool !== operation.selection.tool || (persisted?.model || '') !== (operation.selection.model || '')
      || (persisted?.effort || '') !== (operation.selection.effort || '')) throw new Error('RemoteLab did not persist the requested Session runtime selection');
  }
  return text;
}

export async function handleFeishuRuntimeCommands(runtime, summary, commands, options) {
  const { request, authorizeSelection, savePlan = async () => {}, prepared = null } = options;
  const plan = prepared || await prepareFeishuRuntimeCommandPlan(runtime, summary, commands, options);
  if (plan.error) return plan.text;
  if (!prepared) await savePlan(plan);
  return applyFeishuRuntimeCommandPlan(plan, { request, authorizeSelection });
}

export async function handleFeishuRuntimeCommand(runtime, summary, command, options) {
  return handleFeishuRuntimeCommands(runtime, summary, [{
    name: command.type,
    value: command.text,
  }], options);
}

export { HELP };
