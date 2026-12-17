import { open, readFile, readdir, stat } from 'fs/promises';
import { SESSION_HOT_MS } from '../lib/session-activity.mjs';
import { join } from 'path';
import { resolveCodexHomeDir } from '../lib/codex-home.mjs';
import { getToolDefinitionAsync, resolveToolCommandPathAsync } from '../lib/tools.mjs';
import { antigravityProfileEnv, antigravityServerAuth } from './antigravity-server-auth.mjs';
import { discoverPiModels } from './pi-models.mjs';
import { discoverAntigravityModels } from './antigravity-models.mjs';
import { PERSONAL_ANTIGRAVITY_TOOL, personalAntigravity } from './personal-antigravity.mjs';
import { CODEX_MODEL_CATALOG } from '../lib/codex-model-catalog.mjs';
import {
  isStaleCodexModelId,
  PRODUCT_DEFAULT_CODEX_EFFORT,
  PRODUCT_DEFAULT_CODEX_MODEL,
} from '../lib/legacy-micro-agent.mjs';
import { JEV_AUTO_MODEL_ID } from '../lib/jev-auto-router.mjs';
import { limitReasoningCatalog } from '../lib/reasoning-effort-policy.mjs';
import { limitModelCatalog } from '../lib/model-availability-policy.mjs';

// Claude Code has no model cache file. Keep its moving aliases alongside
// pinned Anthropic model IDs so users can choose either behavior.
const CLAUDE_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const CLAUDE_46_EFFORT_LEVELS = ['low', 'medium', 'high', 'max'];
function claudeModel(id, label, levels, defaultEffort = 'high') {
  return {
    id,
    label,
    reasoning: levels
      ? { kind: 'enum', label: 'Thinking', levels, default: defaultEffort }
      : { kind: 'none', label: 'Thinking' },
  };
}
const CLAUDE_MODELS = [
  claudeModel('sonnet', 'Sonnet (latest alias)', CLAUDE_EFFORT_LEVELS),
  claudeModel('claude-sonnet-5', 'Sonnet 5', CLAUDE_EFFORT_LEVELS),
  claudeModel('opus', 'Opus (latest alias)', CLAUDE_EFFORT_LEVELS, 'medium'),
  claudeModel('claude-opus-5-5', 'Opus 5.5', CLAUDE_EFFORT_LEVELS, 'medium'),
  claudeModel('fable', 'Fable (latest alias)', CLAUDE_EFFORT_LEVELS),
  claudeModel('claude-fable-5-1', 'Fable 5.1', CLAUDE_EFFORT_LEVELS),
  claudeModel('claude-fable-5', 'Fable 5', CLAUDE_EFFORT_LEVELS),
  claudeModel('haiku', 'Haiku (latest alias)', null),
  claudeModel('claude-haiku-4-5-20251001', 'Haiku 4.5', null),
  claudeModel('claude-opus-5', 'Opus 5', CLAUDE_EFFORT_LEVELS),
  claudeModel('claude-opus-4-8', 'Opus 4.8', CLAUDE_EFFORT_LEVELS),
  claudeModel('claude-opus-4-7', 'Opus 4.7', CLAUDE_EFFORT_LEVELS, 'xhigh'),
  claudeModel('claude-opus-4-6', 'Opus 4.6', CLAUDE_46_EFFORT_LEVELS),
  claudeModel('claude-sonnet-4-6', 'Sonnet 4.6', CLAUDE_46_EFFORT_LEVELS),
];
const DEFAULT_CODEX_REASONING_LEVELS = ['low', 'medium', 'high', 'xhigh'];
const DEFAULT_CODEX_REASONING = Object.freeze({
  kind: 'enum',
  label: 'Thinking',
  levels: DEFAULT_CODEX_REASONING_LEVELS,
  default: PRODUCT_DEFAULT_CODEX_EFFORT,
});
const HARDCODED_CODEX_MODELS = CODEX_MODEL_CATALOG;
const JEV_AUTO_CODEX_MODEL = Object.freeze({
  id: JEV_AUTO_MODEL_ID,
  label: 'Auto (Jev)',
  reasoning: { kind: 'none', label: 'Thinking' },
});
const HARDCODED_CODEX_MODEL_IDS = HARDCODED_CODEX_MODELS.map((model) => model.id);
const MAX_CODEX_RECENT_SESSION_FILES = 24;
const MAX_CODEX_RECENT_MODELS = 8;
const CODEX_MODEL_TAIL_BYTES = 512 * 1024;
let codexModelsCache = null, codexModelsLoading = null;

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function cloneReasoning(reasoning, fallbackLabel = 'Thinking') {
  if (!reasoning || typeof reasoning !== 'object') return null;
  const kind = String(reasoning.kind || '').trim().toLowerCase();
  const label = String(reasoning.label || fallbackLabel).trim() || fallbackLabel;
  if (kind === 'enum') {
    const levels = [...new Set(
      (Array.isArray(reasoning.levels) ? reasoning.levels : [])
        .map((level) => String(level || '').trim())
        .filter(Boolean),
    )];
    if (levels.length === 0) return null;
    const defaultValue = String(
      reasoning.default
      || reasoning.defaultReasoning
      || reasoning.defaultEffort
      || levels[0],
    ).trim();
    return {
      kind,
      label,
      levels,
      default: levels.includes(defaultValue) ? defaultValue : levels[0],
    };
  }
  if (kind === 'none') {
    return { kind, label };
  }
  return null;
}

function buildModelReasoning(model, fallbackReasoning = null) {
  const fallbackLabel = String(fallbackReasoning?.label || 'Thinking').trim() || 'Thinking';
  // Prefer explicit reasoning object on the model.
  if (model?.reasoning && typeof model.reasoning === 'object') {
    return cloneReasoning(model.reasoning, fallbackLabel);
  }
  // Fall back to flat fields: supportedReasoningLevels + reasoningKind.
  const levels = Array.isArray(model?.supportedReasoningLevels)
    ? model.supportedReasoningLevels
    : Array.isArray(model?.effortLevels) ? model.effortLevels : [];
  const kind = String(model?.reasoningKind || '').trim().toLowerCase();
  if (levels.length > 0) {
    return cloneReasoning({
      kind: 'enum',
      label: fallbackLabel,
      levels,
      default: model.defaultReasoning || levels[0],
    }, fallbackLabel);
  }
  if (kind === 'none') {
    return cloneReasoning({ kind: 'none', label: fallbackLabel }, fallbackLabel);
  }
  return cloneReasoning(fallbackReasoning, fallbackLabel);
}

function buildResponseModel(model, fallbackReasoning = null) {
  const reasoning = buildModelReasoning(model, fallbackReasoning);
  return {
    id: model.id,
    label: model.label,
    ...(reasoning ? { reasoning } : {}),
    ...(reasoning?.kind === 'enum'
      ? {
        defaultEffort: reasoning.default,
        effortLevels: [...reasoning.levels],
      }
      : {}),
  };
}

function buildCodexReasoning(levels = DEFAULT_CODEX_REASONING_LEVELS, defaultValue = PRODUCT_DEFAULT_CODEX_EFFORT) {
  const normalizedLevels = [...new Set(
    (Array.isArray(levels) ? levels : [])
      .map((level) => trimString(level))
      .filter(Boolean),
  )];
  const finalLevels = normalizedLevels.length > 0
    ? normalizedLevels
    : [...DEFAULT_CODEX_REASONING_LEVELS];
  const resolvedDefault = trimString(defaultValue);
  return {
    kind: 'enum',
    label: 'Thinking',
    levels: finalLevels,
    default: finalLevels.includes(resolvedDefault)
      ? resolvedDefault
      : (finalLevels.includes(DEFAULT_CODEX_REASONING.default)
        ? DEFAULT_CODEX_REASONING.default
        : finalLevels[0]),
  };
}

function buildCodexCacheModel(rawModel) {
  const id = trimString(rawModel?.slug);
  if (!id || isStaleCodexModelId(id)) return null;
  const reasoning = buildCodexReasoning(
    (rawModel?.supported_reasoning_levels || []).map((level) => level?.effort),
    id === PRODUCT_DEFAULT_CODEX_MODEL
      ? PRODUCT_DEFAULT_CODEX_EFFORT
      : rawModel?.default_reasoning_level || DEFAULT_CODEX_REASONING.default,
  );
  return {
    id,
    label: trimString(rawModel?.display_name) || id,
    defaultEffort: reasoning.default,
    effortLevels: [...reasoning.levels],
    reasoning,
  };
}

function buildHardcodedCodexModel(modelSpec) {
  const id = trimString(modelSpec?.id);
  if (!id) return null;
  const reasoning = buildCodexReasoning(
    modelSpec?.effortLevels || DEFAULT_CODEX_REASONING.levels,
    modelSpec?.defaultEffort || DEFAULT_CODEX_REASONING.default,
  );
  return {
    id,
    label: trimString(modelSpec?.label) || id,
    defaultEffort: reasoning.default,
    effortLevels: [...reasoning.levels],
    reasoning,
  };
}

function buildDetectedCodexModel(modelId) {
  const id = trimString(modelId);
  if (!id || isStaleCodexModelId(id)) return null;
  return {
    id,
    label: id,
    defaultEffort: DEFAULT_CODEX_REASONING.default,
    effortLevels: [...DEFAULT_CODEX_REASONING.levels],
    reasoning: {
      kind: DEFAULT_CODEX_REASONING.kind,
      label: DEFAULT_CODEX_REASONING.label,
      levels: [...DEFAULT_CODEX_REASONING.levels],
      default: DEFAULT_CODEX_REASONING.default,
    },
  };
}

function createBaseCodexModelMap() {
  return new Map(
    HARDCODED_CODEX_MODELS
      .map((modelSpec) => buildHardcodedCodexModel(modelSpec))
      .filter(Boolean)
      .map((model) => [model.id, model]),
  );
}

function buildCodexResponse(models = [], preferredDefaultModel = '', preferredDefaultEffort = '') {
  const normalizedModels = Array.isArray(models)
    ? models.filter((model) => model && typeof model === 'object' && trimString(model.id))
    : [];
  const defaultModel = trimString(preferredDefaultModel);
  const defaultModelRecord = defaultModel
    ? normalizedModels.find((model) => trimString(model.id) === defaultModel)
    : null;
  const defaultModelLevels = Array.isArray(defaultModelRecord?.effortLevels)
    ? defaultModelRecord.effortLevels.map((level) => trimString(level)).filter(Boolean)
    : [];
  const configuredEffort = trimString(preferredDefaultEffort);
  const resolvedDefaultEffort = configuredEffort && (
    defaultModelLevels.length === 0 || defaultModelLevels.includes(configuredEffort)
  )
    ? configuredEffort
    : (
      defaultModelRecord?.defaultEffort
      || normalizedModels[0]?.defaultEffort
      || DEFAULT_CODEX_REASONING.default
    );
  const responseLevels = [...new Set(
    normalizedModels.flatMap((model) => (
      Array.isArray(model?.effortLevels) ? model.effortLevels : []
    ))
      .map((level) => trimString(level))
      .filter(Boolean),
  )];
  const reasoning = buildCodexReasoning(
    responseLevels.length > 0 ? responseLevels : DEFAULT_CODEX_REASONING.levels,
    resolvedDefaultEffort,
  );
  return {
    models: normalizedModels,
    effortLevels: [...reasoning.levels],
    defaultModel: defaultModel && normalizedModels.some((model) => trimString(model.id) === defaultModel)
      ? defaultModel
      : null,
    reasoning,
  };
}

async function readCodexConfiguredSettings(codexHomeDir) {
  try {
    const raw = await readFile(join(codexHomeDir, 'config.toml'), 'utf-8');
    const modelMatch = raw.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
    const effortMatch = raw.match(/^\s*model_reasoning_effort\s*=\s*["']([^"']+)["']/m);
    return {
      model: trimString(modelMatch?.[1]),
      effort: trimString(effortMatch?.[1]),
    };
  } catch {
    return { model: '', effort: '' };
  }
}

// Native logs are optional hints for the model picker. Only visit recent
// YYYY/MM/DD partitions, newest first. The native model cache and explicit
// configuration below remain authoritative regardless of the age of a log.
async function collectRecentCodexSessionFiles(root) {
  const cutoff = Date.now() - SESSION_HOT_MS;
  const partitions = new Set();
  for (const date = new Date(); date.getTime() >= cutoff - 86400_000; date.setDate(date.getDate() - 1)) {
    const year = String(date.getFullYear());
    const month = join(year, String(date.getMonth() + 1).padStart(2, '0'));
    partitions.add(year);
    partitions.add(month);
    partitions.add(join(month, String(date.getDate()).padStart(2, '0')));
  }
  const files = [];
  async function visit(relative, depth) {
    let entries;
    const dir = join(root, relative);
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    if (depth < 3) {
      const children = entries.filter(entry => entry.isDirectory()).map(entry => join(relative, entry.name));
      for (const child of children.sort().reverse()) {
        if (partitions.has(child)) await visit(child, depth + 1);
        if (files.length >= MAX_CODEX_RECENT_SESSION_FILES) break;
      }
      return;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const path = join(dir, entry.name);
      try {
        const { mtimeMs } = await stat(path);
        if (mtimeMs >= cutoff) files.push({ path, mtimeMs });
      } catch { /* A rollout may move during discovery. */ }
    }
  }
  await visit('', 0);
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_CODEX_RECENT_SESSION_FILES);
}

async function readCodexRecentModels(codexHomeDir) {
  const sessionFiles = await collectRecentCodexSessionFiles(join(codexHomeDir, 'sessions'));
  const models = [];
  const seen = new Set();
  const buffer = Buffer.allocUnsafe(CODEX_MODEL_TAIL_BYTES);
  for (const sessionFile of sessionFiles) {
    let raw, handle;
    try {
      handle = await open(sessionFile.path, 'r');
      const { size } = await handle.stat();
      const offset = Math.max(0, size - buffer.length);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      raw = buffer.toString('utf8', 0, bytesRead);
      // Never interpret a suffix of a large event as a complete record.
      if (offset) {
        const newline = raw.indexOf('\n');
        if (newline === -1) continue;
        raw = raw.slice(newline + 1);
      }
    } catch {
      continue;
    } finally {
      await handle?.close();
    }
    const lines = raw.split(/\r?\n/);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index].trim();
      if (!line.includes('turn_context')) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      if (record?.type !== 'turn_context') continue;
      const modelId = trimString(record?.payload?.model);
      if (!modelId || seen.has(modelId)) continue;
      seen.add(modelId);
      models.push(modelId);
      if (models.length >= MAX_CODEX_RECENT_MODELS) {
        return models;
      }
    }
  }
  return models;
}

/**
 * Returns { models, effortLevels } for a given tool.
 * - models: [{ id, label, defaultEffort?, effortLevels? }]
 * - effortLevels: string[] | null (null means the tool has no reasoning control)
 */
export async function getModelsForTool(toolId, options = {}) {
  return limitModelCatalog(limitReasoningCatalog(await getUnrestrictedModelsForTool(toolId, options)));
}

async function getUnrestrictedModelsForTool(toolId, options = {}) {
  if (toolId === 'claude') {
    return {
      models: CLAUDE_MODELS.map((model) => buildResponseModel(model)),
      effortLevels: null,
      defaultModel: null,
      reasoning: { kind: 'none', label: 'Thinking' },
    };
  }
  if (toolId === 'codex') {
    return getCodexModels({ refresh: options.refresh === true });
  }
  if (toolId === 'pi') {
    return discoverPiModels({ refresh: options.refresh === true });
  }
  if (toolId === 'antigravity') {
    // A browser binding belongs to the authenticated Person on this instance.
    // Only an unbound user or a service request uses the host CLI.
    const id = options.personId;
    try {
      const revision = id && await antigravityServerAuth.getRevision(id);
      if (!revision) return discoverAntigravityModels();
      const home = await antigravityServerAuth.requireHome(id, revision);
      const command = await resolveToolCommandPathAsync('agy');
      if (command) {
        const catalog = await discoverAntigravityModels({ command, cwd: home,
          env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', ...antigravityProfileEnv(home) } });
        if (await antigravityServerAuth.getRevision(id) === revision) return catalog;
      }
    } catch {
      // Do not disclose credential paths or fall back to another account.
    }
    return { models: [], effortLevels: null, defaultModel: null, reasoning: { kind: 'none', label: 'Thinking' },
      discoveryError: 'Antigravity model lookup failed. Check your Google binding in Settings.' };
  }
  if (toolId === PERSONAL_ANTIGRAVITY_TOOL) {
    return {
      models: personalAntigravity.modelCatalog(options.personId),
      effortLevels: null,
      defaultModel: null,
      reasoning: { kind: 'none', label: 'Thinking' },
    };
  }

  const tool = await getToolDefinitionAsync(toolId);
  if (tool?.runtimeFamily) {
    const toolReasoning = cloneReasoning(tool.reasoning || { kind: 'none', label: 'Thinking' })
      || { kind: 'none', label: 'Thinking' };
    const models = (tool.models || []).map((model) => buildResponseModel(model, toolReasoning));
    const defaultReasoning = models[0]?.reasoning || toolReasoning;

    return {
      models,
      effortLevels: defaultReasoning.kind === 'enum' ? defaultReasoning.levels || [] : null,
      defaultModel: models[0]?.id || null,
      reasoning: defaultReasoning,
    };
  }

  return {
    models: [],
    effortLevels: null,
    defaultModel: null,
    reasoning: { kind: 'none', label: 'Thinking' },
  };
}

async function getCodexModels(options = {}) {
  if (codexModelsCache && options.refresh !== true) {
    return codexModelsCache;
  }
  // During startup many Feishu card and session requests arrive together.
  if (!codexModelsLoading) {
    codexModelsLoading = loadCodexModels().finally(() => { codexModelsLoading = null; });
  }
  return codexModelsLoading;
}

async function loadCodexModels() {
  const codexHomeDir = resolveCodexHomeDir();
  const configuredSettings = await readCodexConfiguredSettings(codexHomeDir);
  const configuredModel = configuredSettings.model;
  const recentModels = await readCodexRecentModels(codexHomeDir);
  // Native CLI preferences enrich the catalog, but are not RemoteLab defaults.
  const defaultModel = JEV_AUTO_MODEL_ID;
  const modelMap = createBaseCodexModelMap();
  modelMap.set(JEV_AUTO_MODEL_ID, JEV_AUTO_CODEX_MODEL);

  try {
    const raw = await readFile(join(codexHomeDir, 'models_cache.json'), 'utf-8');
    const data = JSON.parse(raw);
    for (const cacheModel of (data.models || [])) {
      if (cacheModel?.visibility !== 'list') continue;
      const normalizedModel = buildCodexCacheModel(cacheModel);
      if (!normalizedModel) continue;
      modelMap.set(normalizedModel.id, normalizedModel);
    }
  } catch {
    // Missing/invalid cache is expected on some machines.
  }

  for (const detectedModel of [configuredModel, ...recentModels]) {
    const fallbackModel = buildDetectedCodexModel(detectedModel);
    if (!fallbackModel || modelMap.has(fallbackModel.id)) continue;
    modelMap.set(fallbackModel.id, fallbackModel);
  }

  const prioritizedModelIds = [...new Set(
    [
      ...(modelMap.has(JEV_AUTO_MODEL_ID) ? [JEV_AUTO_MODEL_ID] : []),
      defaultModel,
      PRODUCT_DEFAULT_CODEX_MODEL,
      configuredModel,
      ...recentModels,
      ...HARDCODED_CODEX_MODEL_IDS,
    ]
      .map((modelId) => trimString(modelId))
      .filter(Boolean),
  )];
  const orderedModels = [
    ...prioritizedModelIds
      .map((modelId) => modelMap.get(modelId))
      .filter(Boolean),
    ...[...modelMap.values()].filter((model) => !prioritizedModelIds.includes(model.id)),
  ];
  codexModelsCache = buildCodexResponse(
    orderedModels,
    defaultModel || HARDCODED_CODEX_MODEL_IDS[0] || '',
    PRODUCT_DEFAULT_CODEX_EFFORT,
  );
  return codexModelsCache;
}
