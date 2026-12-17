const COMMANDS = Object.freeze({
  help: { args: 'none' },
  settings: { args: 'none' },
  new: { args: 'none' },
  status: { args: 'none' },
  progress: { args: 'optional' },
  log: { args: 'query' },
  project: { args: 'query' },
  harness: { args: 'optional' },
  model: { args: 'optional', aliases: ['m'] },
  effort: { args: 'optional' },
  tier: { args: 'optional' },
  mute: { args: 'none' },
  unmute: { args: 'none' },
  inline: { args: 'none', task: true },
  thread: { args: 'none', task: true },
  compare: { args: 'none', task: true },
  summary: { args: 'none' },
  quick: { args: 'none', task: true, aliases: ['q'] },
  sota: { args: 'none', task: true },
  'agy-us': { args: 'none', task: true },
  'agy-h': { args: 'none', task: true },
  'agy-c': { args: 'none', task: true },
  'agy-n': { args: 'none', task: true },
  claude: { args: 'none', task: true, aliases: ['claude-fast', 'claudefast'] },
  'claude-x': { args: 'none', task: true },
});

// Antigravity shortcuts select the strongest Thinking variant of each family.
// Only /agy-us crosses to the US machine; the family shortcuts stay on SG.
export const AGY_SHORTCUT_MODELS = Object.freeze({
  'agy-us': 'gemini-4-hydrogen-xhigh',
  'agy-h': 'gemini-4-hydrogen-xhigh',
  'agy-c': 'gemini-4-carbon-high',
  'agy-n': 'gemini-4-neon-xhigh',
});
export const AGY_SHORTCUT_HARNESSES = Object.freeze({
  'agy-us': 'agy-us',
  'agy-h': 'antigravity',
  'agy-c': 'antigravity',
  'agy-n': 'antigravity',
});
export const AGY_SHORTCUTS = Object.freeze(Object.keys(AGY_SHORTCUT_MODELS));

const RETIRED_RUNTIME_COMMANDS = new Set(['default', 'follow']);
const IMMUTABLE_DEFAULT_MESSAGE = '新 Session 的默认运行方式固定为 Auto，不能修改。模型、档位和 Effort 调整只作用于当前 Session。';

function buildCommandAliases() {
  const aliases = {};
  const canonicalNames = new Set(Object.keys(COMMANDS));
  for (const [name, definition] of Object.entries(COMMANDS)) {
    if (definition.aliases !== undefined && !Array.isArray(definition.aliases)) {
      throw new Error(`Feishu command /${name} aliases must be an array`);
    }
    for (const rawAlias of definition.aliases || []) {
      const alias = String(rawAlias || '').trim().toLowerCase();
      if (!/^[a-z][a-z0-9_-]*$/.test(alias)) throw new Error(`Invalid Feishu command alias: /${rawAlias}`);
      if (canonicalNames.has(alias)) throw new Error(`Feishu command alias /${alias} conflicts with a command name`);
      if (Object.hasOwn(aliases, alias)) throw new Error(`Duplicate Feishu command alias: /${alias}`);
      aliases[alias] = name;
    }
  }
  return Object.freeze(aliases);
}

const COMMAND_ALIASES = buildCommandAliases();

const COMMAND_LINE = /^(?:@[^/\r\n]+?[ \t]+)?\/([A-Za-z][A-Za-z0-9_-]*)(?:[ \t]+(.*))?$/;
const TASK_MODIFIERS = Object.freeze({
  harness: 'harness',
  model: 'model',
  effort: 'effort',
});

function normalizeText(value) {
  return String(value || '').replace(/\r\n?/g, '\n');
}

function parseArguments(name, rawArgs, lineNumber) {
  const args = String(rawArgs || '').trim();
  const definition = commandDefinition(name);
  if (!definition) return { error: `未知命令：/${name}（第 ${lineNumber} 行）` };
  if (definition.args === 'none' && args) {
    return { error: `/${name} 不接受参数（第 ${lineNumber} 行）` };
  }
  if (definition.args === 'optional') {
    if (!args) return {};
    if (/\s/.test(args)) return { error: `/${name} 需要一个不含空格的参数（第 ${lineNumber} 行）` };
    return { value: args };
  }
  return {};
}

function parseTaskArguments(name, rawArgs, lineNumber) {
  let rest = String(rawArgs || '').trim();
  const commands = [{ name }];

  while (rest.startsWith('--')) {
    const delimiter = rest.match(/^--(?:[ \t]+|$)/);
    if (delimiter) {
      rest = rest.slice(delimiter[0].length).trim();
      break;
    }

    const optionName = rest.match(/^--([A-Za-z][A-Za-z0-9_-]*)(?==|[ \t]|$)/)?.[1]?.toLowerCase();
    if (!optionName || !Object.hasOwn(TASK_MODIFIERS, optionName)) {
      return { error: `未知修饰参数：--${optionName || rest.slice(2).split(/\s/, 1)[0]}（第 ${lineNumber} 行）` };
    }

    const option = rest.match(/^--[A-Za-z][A-Za-z0-9_-]*(?:=([^\s]+)|[ \t]+([^\s]+))(?:[ \t]+|$)/);
    if (!option) return { error: `--${optionName} 需要一个不含空格的值（第 ${lineNumber} 行）` };
    commands.push({ name: TASK_MODIFIERS[optionName], value: option[1] || option[2] });
    rest = rest.slice(option[0].length).trim();
  }

  return { commands, body: rest };
}

/**
 * Parse the explicit Feishu command-block protocol.
 *
 * Task actions accept an inline shape such as
 * `/thread --model gpt-5.6 --effort high task text`. Modifiers are expanded to
 * the same command list used by the legacy multi-line command block. Task text
 * can start on the action line, on the next non-command line, or after the old
 * blank-line separator. A leading @mention is allowed on the first command
 * line because Feishu rich text commonly renders the Bot mention in front of
 * the command. Slash-prefixed text enters command handling only when the first
 * name is registered; otherwise the complete message remains ordinary text.
 */
export function parseFeishuCommandBlock(input) {
  // This shortcut takes one literal prompt, including CLI-looking text and newlines.
  const literal = String(input || '').match(/^\s*(?:@[^/\r\n]+?[ \t]+)?\/(compare|agy-(?:us|h|c|n))(?:\r?\n|[ \t]|$)([\s\S]*)$/i);
  if (literal) return { commands: [{ name: literal[1].toLowerCase() }], body: literal[2] };
  const text = normalizeText(input);
  const lines = text.split('\n');
  let index = 0;
  const commands = [];

  while (index < lines.length && lines[index].trim() !== '') {
    const line = lines[index];
    const match = line.trim().match(COMMAND_LINE);
    if (!match) {
      if (commands.length > 0) {
        if (commands.some(command => commandDefinition(command.name)?.task)) {
          return { commands, body: lines.slice(index).join('\n').trim() };
        }
        return { commands: [], body: '', error: '命令必须连续写在消息开头；命令和任务正文之间要空一行。' };
      }
      return { commands: [], body: text.trim() };
    }
    const enteredName = match[1].toLowerCase();
    const name = resolveFeishuCommandName(enteredName);
    if (!name && RETIRED_RUNTIME_COMMANDS.has(enteredName)) {
      return { commands: [], body: '', error: IMMUTABLE_DEFAULT_MESSAGE };
    }
    if (!name && commands.length === 0) return { commands: [], body: text.trim() };
    if (!name) return { commands: [], body: '', error: `未知命令：/${enteredName}（第 ${index + 1} 行）` };
    if (commandDefinition(name)?.args === 'query') {
      if (commands.length) return { commands: [], body: '', error: `/${name} 请单独使用，后面写要排查的问题。` };
      return { commands: [{ name, value: [match[2] || '', ...lines.slice(index + 1)].join('\n') }], body: '' };
    }
    if (commandDefinition(name)?.task) {
      // Only a standalone leading token is a modifier. '/claude -- fast ...' stays literal.
      const fast = name === 'claude' && (enteredName !== 'claude' || /^fast(?:[ \t]|$)/i.test(match[2] || ''));
      const args = fast && enteredName === 'claude' ? match[2].slice(4) : match[2];
      const parsed = parseTaskArguments(name, args, index + 1);
      if (fast && !parsed.error) parsed.commands[0].direct = true;
      if (parsed.error) return { commands: [], body: '', error: parsed.error };
      commands.push(...parsed.commands);
      index += 1;
      if (parsed.body) {
        return { commands, body: [parsed.body, ...lines.slice(index)].join('\n').trim() };
      }
      continue;
    }
    const parsed = parseArguments(name, match[2], index + 1);
    if (parsed.error) return { commands: [], body: '', error: parsed.error };
    commands.push({ name, ...parsed });
    index += 1;
  }

  if (commands.length === 0) return { commands: [], body: text.trim() };
  const body = index < lines.length ? lines.slice(index + 1).join('\n').trim() : '';
  return { commands, body };
}

export function commandDefinition(name) {
  const canonicalName = resolveFeishuCommandName(name);
  return canonicalName ? COMMANDS[canonicalName] : null;
}

export const feishuCommandNames = Object.freeze(Object.keys(COMMANDS));
export const feishuCommandAliases = COMMAND_ALIASES;

export function resolveFeishuCommandName(value) {
  const name = String(value || '').trim().toLowerCase();
  if (Object.hasOwn(COMMANDS, name)) return name;
  return Object.hasOwn(COMMAND_ALIASES, name) ? COMMAND_ALIASES[name] : '';
}
