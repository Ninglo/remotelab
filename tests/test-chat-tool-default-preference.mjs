#!/usr/bin/env node
import assert from 'assert/strict';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import vm from 'vm';
import { parseAntigravityModels } from '../chat/antigravity-models.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(__dirname);
const bootstrapSource = readFileSync(join(repoRoot, 'static', 'chat', 'bootstrap.js'), 'utf8');
const layoutToolingSource = readFileSync(join(repoRoot, 'static', 'chat', 'layout-tooling.js'), 'utf8');

assert.match(
  bootstrapSource,
  /const PRODUCT_DEFAULT_CODEX_MODEL = "gpt-6\.3-astra";/,
  'the browser default should stay aligned with the GPT-6.3 Astra product default',
);

function extractFunctionSource(source, functionName) {
  const marker = `function ${functionName}`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `${functionName} should exist`);
  const paramsStart = source.indexOf('(', start);
  let paramsDepth = 0;
  let braceStart = -1;
  for (let index = paramsStart; index < source.length; index += 1) {
    const char = source[index];
    if (char === '(') paramsDepth += 1;
    if (char === ')') {
      paramsDepth -= 1;
      if (paramsDepth === 0) {
        braceStart = source.indexOf('{', index);
        break;
      }
    }
  }
  assert.notEqual(braceStart, -1, `${functionName} should have a body`);
  let depth = 0;
  for (let index = braceStart; index < source.length; index += 1) {
    const char = source[index];
    if (char === '{') depth += 1;
    if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, index + 1);
      }
    }
  }
  throw new Error(`Unable to extract ${functionName}`);
}

const normalizeToolIdSource = extractFunctionSource(layoutToolingSource, 'normalizeToolId');
const filterPrimaryToolOptionsSource = extractFunctionSource(layoutToolingSource, 'filterPrimaryToolOptions');
const prioritizeToolOptionsSource = extractFunctionSource(layoutToolingSource, 'prioritizeToolOptions');
const resolvePreferredToolIdSource = extractFunctionSource(layoutToolingSource, 'resolvePreferredToolId');
const normalizeStoredToolIdSource = extractFunctionSource(bootstrapSource, 'normalizeStoredToolId');
const derivePreferredToolIdSource = extractFunctionSource(bootstrapSource, 'derivePreferredToolId');
const parseVersionedGptModelIdSource = extractFunctionSource(bootstrapSource, 'parseVersionedGptModelId');
const isStaleCodexModelIdSource = extractFunctionSource(bootstrapSource, 'isStaleCodexModelId');
const normalizeStoredCodexModelIdSource = extractFunctionSource(bootstrapSource, 'normalizeStoredCodexModelId');
const migrateRetiredCodexModelLocalStorageSource = extractFunctionSource(
  bootstrapSource,
  'migrateRetiredCodexModelLocalStorage',
);

const localStorageValues = new Map([
  ['selectedModel_codex', 'gpt-6-astra'],
  ['selectedModel_pi', 'openai-codex/gpt-6-astra'],
  ['selectedModel_pi_openai-codex', 'openai-codex/gpt-6-astra'],
  ['selectedEffort_codex', 'xhigh'],
]);

const context = {
  console,
  DEFAULT_TOOL_ID: 'codex',
  PRODUCT_DEFAULT_CODEX_MODEL: 'gpt-6.3-astra',
  CURRENT_CODEX_MODEL_IDS: new Set([
    'gpt-6.3-astra',
    'gpt-6.2-sol',
    'gpt-6.2-astra',
    'gpt-6.1-terra',
    'gpt-6-astra',
    'gpt-6.1-sol',
    'gpt-6-sol',
    'gpt-6-luna',
    'gpt-5.6-sol',
    'gpt-5.6-terra',
    'gpt-5.6-luna',
    'gpt-5.5',
    'gpt-5.2',
  ]),
  RETIRED_CODEX_MODEL_IDS: new Set([]),
  LEGACY_AUTO_PREFERRED_TOOL_IDS: new Set(['codex', 'micro-agent']),
  LEGACY_REMOVED_TOOL_IDS: new Set(['micro-agent']),
  localStorage: {
    getItem(key) {
      return localStorageValues.has(key) ? localStorageValues.get(key) : null;
    },
    setItem(key, value) {
      localStorageValues.set(key, String(value));
    },
  },
};
context.globalThis = context;

vm.runInNewContext(
  [
    normalizeToolIdSource,
    filterPrimaryToolOptionsSource,
    prioritizeToolOptionsSource,
    resolvePreferredToolIdSource,
    normalizeStoredToolIdSource,
    derivePreferredToolIdSource,
    parseVersionedGptModelIdSource,
    isStaleCodexModelIdSource,
    normalizeStoredCodexModelIdSource,
    migrateRetiredCodexModelLocalStorageSource,
    'globalThis.filterPrimaryToolOptions = filterPrimaryToolOptions;',
    'globalThis.prioritizeToolOptions = prioritizeToolOptions;',
    'globalThis.resolvePreferredToolId = resolvePreferredToolId;',
    'globalThis.derivePreferredToolId = derivePreferredToolId;',
    'globalThis.migrateRetiredCodexModelLocalStorage = migrateRetiredCodexModelLocalStorage;',
  ].join('\n\n'),
  context,
  { filename: 'static/chat/layout-tooling.js' },
);

const ordered = context.prioritizeToolOptions(context.filterPrimaryToolOptions([
  { id: 'claude', name: 'Claude Code' },
  { id: 'micro-agent', name: 'Micro Agent' },
  { id: 'codex', name: 'CodeX' },
]));
assert.deepEqual(
  Array.from(ordered, (tool) => tool.id),
  ['codex', 'claude'],
  'legacy Micro Agent should be removed from the primary picker',
);

assert.equal(
  context.resolvePreferredToolId(ordered, []),
  'codex',
  'new picker defaults should fall back to CodeX when no explicit choice exists',
);

assert.equal(
  context.resolvePreferredToolId(ordered, ['codex']),
  'codex',
  'explicit selections should still win over the product default',
);

assert.equal(
  context.derivePreferredToolId('codex', ''),
  null,
  'auto-saved codex default should yield to the current product default',
);

assert.equal(
  context.derivePreferredToolId('codex', 'codex'),
  'codex',
  'explicit codex selections should still be preserved',
);

assert.equal(
  context.derivePreferredToolId('micro-agent', ''),
  null,
  'legacy auto-saved micro-agent default should no longer pin new sessions',
);

assert.equal(
  context.derivePreferredToolId('micro-agent', 'micro-agent'),
  'codex',
  'legacy explicit micro-agent selections should be migrated to CodeX',
);

assert.equal(
  context.derivePreferredToolId('claude', ''),
  'claude',
  'Claude should remain a valid explicit preferred tool once it is visible again',
);

assert.equal(
  context.derivePreferredToolId('', 'claude'),
  'claude',
  'legacy Claude selections should still hydrate once Claude is visible again',
);

context.migrateRetiredCodexModelLocalStorage();
assert.equal(
  localStorageValues.get('selectedModel_codex'),
  'gpt-6-astra',
  'explicit Astra browser preferences should remain available',
);
assert.equal(localStorageValues.get('selectedModel_pi'), 'openai-codex/gpt-6-astra');
assert.equal(localStorageValues.get('selectedModel_pi_openai-codex'), 'openai-codex/gpt-6-astra');
assert.equal(
  localStorageValues.get('selectedEffort_codex'),
  'xhigh',
  'model migration should preserve an existing compatible effort preference',
);

localStorageValues.set('selectedModel_codex', 'gpt-5.2');
context.migrateRetiredCodexModelLocalStorage();
assert.equal(
  localStorageValues.get('selectedModel_codex'),
  'gpt-5.2',
  'current Codex catalog models should remain selectable even when their version is below the product default',
);

const allVisible = context.filterPrimaryToolOptions([
  { id: 'codex', name: 'CodeX' },
  { id: 'micro-agent', name: 'Micro Agent', visibility: 'private' },
  { id: 'claude', name: 'Claude Code' },
]);
assert.deepEqual(
  Array.from(allVisible, (tool) => tool.id),
  ['codex', 'claude'],
  'legacy Micro Agent should be hidden from primary tool options',
);

const keptPrivate = context.filterPrimaryToolOptions([
  { id: 'codex', name: 'CodeX' },
  { id: 'micro-agent', name: 'Micro Agent', visibility: 'private' },
], { keepIds: ['micro-agent'] });
assert.deepEqual(
  Array.from(keptPrivate, (tool) => tool.id),
  ['codex'],
  'legacy Micro Agent should stay hidden even when stale state references it',
);

const keptHiddenClaude = context.filterPrimaryToolOptions([
  { id: 'codex', name: 'CodeX' },
  { id: 'claude', name: 'Claude Code' },
], { keepIds: ['claude'] });
assert.deepEqual(
  Array.from(keptHiddenClaude, (tool) => tool.id),
  ['codex', 'claude'],
  'Claude should remain visible for existing sessions as a normal public tool',
);

// Keep the previous runtime's models out of the picker while the new catalog is pending.
const pickerSource = readFileSync(join(repoRoot, 'static', 'chat', 'tooling.js'), 'utf8');
const modelPicker = {
  style: {},
  innerHTML: 'previous Codex models',
  removeAttribute() {},
  setAttribute(name, value) { this[name] = value; },
  appendChild(option) { this.option = option; },
};
let finishCatalog;
const switching = {
  console,
  selectedTool: 'antigravity',
  modelPickerTool: 'codex',
  selectedModel: 'gpt-6.2-sol',
  inlineModelSelect: modelPicker,
  inlineProviderSelect: { style: {} },
  effortSelect: { style: {} },
  runtimePresetSelect: null,
  document: { createElement: () => ({}) },
  t: key => key,
  canChangeRuntimeSelectionFromUi: () => true,
  getAttachedSessionToolPreferences: () => null,
  fetchModelResponse: () => new Promise(resolve => { finishCatalog = resolve; }),
};
const loadModels = vm.runInNewContext([
  extractFunctionSource(pickerSource, 'resetCurrentModelPickerUi'),
  'async ' + extractFunctionSource(pickerSource, 'loadModelsForCurrentTool'),
  'loadModelsForCurrentTool;',
].join('\n'), switching);
const pending = loadModels();
assert.equal(modelPicker.innerHTML, '', 'clear old models before the next request returns');
assert.equal(modelPicker.option.textContent, 'tooling.loadingModels');
assert.equal(modelPicker['aria-busy'], 'true');
assert.equal(switching.selectedModel, null);
switching.selectedTool = 'pi';
finishCatalog({});
await pending;

function makePicker() {
  return {
    style: {},
    value: '',
    options: [],
    set innerHTML(value) { this.options = []; },
    appendChild(option) { this.options.push(option); },
    removeAttribute() {},
  };
}

const antigravityModels = parseAntigravityModels([
  'gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)',
  'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
  'gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)',
  'claude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)',
].join('\n'));
let attachedPreferences = { hasModel: true, model: 'gemini-4-hydrogen-high', hasEffort: true, effort: 'medium' };
const antigravityPicker = {
  ...switching,
  currentSessionId: 'antigravity-session',
  selectedTool: 'antigravity',
  modelPickerTool: 'antigravity',
  inlineModelSelect: makePicker(),
  inlineProviderSelect: makePicker(),
  effortSelect: makePicker(),
  localStorage: { getItem: () => null },
  getAttachedSessionToolPreferences: () => attachedPreferences,
  fetchModelResponse: async () => ({ models: antigravityModels, reasoning: { kind: 'none' } }),
  syncRuntimePresetUi() {},
};
const loadAntigravityPicker = vm.runInNewContext([
  ...[
    'cloneReasoningState', 'findCurrentToolModelRecord', 'resolveActiveReasoningState',
    'applyCurrentModelReasoningUi', 'renderInlineModelOptions', 'resolveAntigravityPickerVariant',
    'resetCurrentModelPickerUi',
  ].map(name => extractFunctionSource(pickerSource, name)),
  'async ' + extractFunctionSource(pickerSource, 'loadModelsForCurrentTool'),
  'loadModelsForCurrentTool;',
].join('\n'), antigravityPicker);
await loadAntigravityPicker();
assert.deepEqual(antigravityPicker.inlineModelSelect.options.map(option => option.textContent), [
  'tooling.defaultModel', 'Gemini 4 Hydrogen', 'Claude Sonnet 4.6 (Thinking)',
]);
assert.deepEqual(antigravityPicker.effortSelect.options.map(option => option.value), ['medium', 'high', 'xhigh']);
assert.equal(antigravityPicker.selectedModel, 'gemini-4-hydrogen');
assert.equal(antigravityPicker.selectedEffort, 'high');

attachedPreferences = { hasModel: true, model: 'claude-sonnet-4-6' };
await loadAntigravityPicker();
assert.equal(antigravityPicker.selectedModel, 'claude-sonnet-4-6');
assert.equal(antigravityPicker.effortSelect.style.display, 'none');

console.log('test-chat-tool-default-preference: ok');
