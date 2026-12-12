import { clampReasoningEffort } from './reasoning-effort-policy.mjs';
import { isRuntimeModelAllowed } from './model-availability-policy.mjs';

const LEGACY_MICRO_AGENT_TOOL_ID = 'micro-agent';
const PRODUCT_DEFAULT_TOOL_ID = 'codex';
const PI_CODEX_ROUTE_PREFIX = 'openai-codex/';
const PRODUCT_DEFAULT_CODEX_MODEL = 'gpt-6.3-astra';
const PRODUCT_DEFAULT_CODEX_EFFORT = 'xhigh';
const CURRENT_CODEX_MODEL_IDS = new Set([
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
]);
const RETIRED_CODEX_MODEL_IDS = new Set([]);

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function parseVersionedGptModelId(value) {
  const normalized = trimString(value).toLowerCase();
  const match = normalized.match(/^gpt-(\d+)(?:\.(\d+))?(?:-|$)/);
  if (!match) return null;
  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2] || '0', 10),
  };
}

export {
  LEGACY_MICRO_AGENT_TOOL_ID,
  PRODUCT_DEFAULT_TOOL_ID,
  PRODUCT_DEFAULT_CODEX_MODEL,
  PRODUCT_DEFAULT_CODEX_EFFORT,
};

export function isStaleCodexModelId(value, defaultModel = PRODUCT_DEFAULT_CODEX_MODEL) {
  const normalized = trimString(value);
  if (!normalized || normalized === trimString(defaultModel)) return false;
  if (CURRENT_CODEX_MODEL_IDS.has(normalized)) return false;
  if (RETIRED_CODEX_MODEL_IDS.has(normalized)) return true;

  const modelVersion = parseVersionedGptModelId(normalized);
  const defaultVersion = parseVersionedGptModelId(defaultModel);
  if (!modelVersion || !defaultVersion) return false;
  if (modelVersion.major !== defaultVersion.major) {
    return modelVersion.major < defaultVersion.major;
  }
  return modelVersion.minor < defaultVersion.minor;
}

export function normalizeCodexModelId(value, defaultModel = PRODUCT_DEFAULT_CODEX_MODEL) {
  const model = trimString(value);
  // Pi can store provider-qualified routes; the Codex CLI accepts the bare ID.
  const normalized = model.startsWith(PI_CODEX_ROUTE_PREFIX) ? model.slice(PI_CODEX_ROUTE_PREFIX.length).trim() : model;
  if (!normalized) return '';
  const candidate = isStaleCodexModelId(normalized, defaultModel)
    ? trimString(defaultModel)
    : normalized;
  return isRuntimeModelAllowed(PRODUCT_DEFAULT_TOOL_ID, candidate)
    ? candidate
    : trimString(defaultModel);
}

export function normalizeRuntimeModelForTool(tool, model) {
  const normalizedTool = normalizeLegacyToolId(tool);
  const normalizedModel = trimString(model);
  if (normalizedTool === PRODUCT_DEFAULT_TOOL_ID) {
    return normalizeCodexModelId(normalizedModel);
  }
  if (normalizedTool !== 'pi') return normalizedModel;

  if (normalizedModel.startsWith(PI_CODEX_ROUTE_PREFIX)) {
    return `${PI_CODEX_ROUTE_PREFIX}${normalizeCodexModelId(normalizedModel.slice(PI_CODEX_ROUTE_PREFIX.length))}`;
  }
  return normalizeCodexModelId(normalizedModel);
}

export function isLegacyMicroAgentToolId(value) {
  return trimString(value) === LEGACY_MICRO_AGENT_TOOL_ID;
}

export function normalizeLegacyToolId(value) {
  const normalized = trimString(value);
  return isLegacyMicroAgentToolId(normalized) ? PRODUCT_DEFAULT_TOOL_ID : normalized;
}

export function migrateLegacySessionRuntimeFields(value = {}) {
  if (!isLegacyMicroAgentToolId(value?.tool)) {
    const tool = normalizeLegacyToolId(value?.tool);
    return {
      ...value,
      tool,
      model: normalizeRuntimeModelForTool(tool, value?.model),
      effort: clampReasoningEffort(value?.effort),
    };
  }
  return {
    ...value,
    tool: PRODUCT_DEFAULT_TOOL_ID,
    model: PRODUCT_DEFAULT_CODEX_MODEL,
    effort: PRODUCT_DEFAULT_CODEX_EFFORT,
    thinking: false,
  };
}

export function migrateLegacyRuntimeSelection(value = {}) {
  if (!isLegacyMicroAgentToolId(value?.selectedTool)) {
    const selectedTool = normalizeLegacyToolId(value?.selectedTool);
    return {
      ...value,
      selectedTool,
      selectedModel: normalizeRuntimeModelForTool(selectedTool, value?.selectedModel),
      selectedEffort: clampReasoningEffort(value?.selectedEffort),
    };
  }
  return {
    ...value,
    selectedTool: PRODUCT_DEFAULT_TOOL_ID,
    selectedModel: PRODUCT_DEFAULT_CODEX_MODEL,
    selectedEffort: PRODUCT_DEFAULT_CODEX_EFFORT,
    reasoningKind: 'enum',
  };
}
