import { setActiveSessionCheck } from '../lib/session-activity.mjs';
import { checkDelegationRole, executionRole, plannedCodexRuntime, roleInstructions } from './planned-execution.mjs';
import { completeCodexExecution } from './codex-execution-return.mjs';
import { CLAUDE_CODEX_INSTRUCTIONS, CLAUDE_CODEX_WORKFLOW, usesClaudeCodexWorkflow } from './claude-codex-workflow.mjs';
import { findIdentity, loadAuthDocument } from '../lib/auth-config.mjs';
import { PERSONAL_ANTIGRAVITY_TOOL, personalAntigravity, personalAntigravityEnabled } from './personal-antigravity.mjs';
import { antigravityAccountLabel, serverAntigravityRouting } from './antigravity-public-accounts.mjs';
import { FEISHU_REPLY_UNASSIGNED, observeRecentError } from '../lib/recent-errors.mjs';
import { captureCodexAccountPolicy, usesCodexAccountPool } from './codex-account-context.mjs';
import { publishPersonalCodexFallbackNotice } from './personal-codex-notice.mjs';
import { kickoffQuestionDecision, acceptWorkKickoff, recoverWorkKickoffs } from './work-kickoff.mjs';
import { applyRecordingIntakePolicy } from '../lib/recording/intake-policy.mjs';
import { publishNativeFeishuResponses } from './feishu-response-publication.mjs';
import { createRequestCompletion } from './request-completion.mjs';
import { completeDeliveryReview, validateDeliveryReview } from './delivery-review.mjs';
import { completeAsyncContextRetrieval, validateAsyncContextRetrieval, RETRIEVAL_OPERATION } from './async-context-retrieval.mjs';
import { findActiveFeishuThreadExecution, threadContinuationExpired, validateFeishuThreadOrigin, belongsToFeishuConversation } from './feishu-thread-continuation.mjs';
import { captureInflightTrial, inflightTrialPrompt } from './inflight-trial.mjs';
import { normalizeSessionCollection, canCollectAutomationSession } from '../lib/session-collection.mjs';
import { projectFeishuContext, feishuResumeIdentity } from './feishu-context-dedup.mjs';
import { createGroupIdle } from './feishu-group-idle.mjs';
import { prepareIdleCopy } from './codex-idle-copy.mjs';
import { feishuFollowUpPrompt } from './feishu-response.mjs';
import { hasFeishuInputReplyContract } from '../lib/feishu-response-decision.mjs';
import { sessionRuntimeRevision } from '../lib/session-runtime-revision.mjs';
import { resolveMessageReplyPolicy, messageReplyPrompt } from './message-reply-settings.mjs';
import { mayReviewGroupPersonalMemory } from './personal-memory-settings.mjs';
import { captureMessageRoutingOptions } from './message-routing-policy.mjs';
import { deliverySelfReviewPrompt, captureGroupDeliverySelfReviewPolicy, deliverySelfReviewEnabled } from './delivery-self-review.mjs';
import { captureFeatureObservation, observeFeatureAdmission, featureObservationPrompt, appendFeatureReviewStatus, clearFeatureReviewStatus } from './feature-observation.mjs';
import { captureKnowledgePilot, observeKnowledgeAdmission, knowledgePilotPrompt } from './knowledge-pilot.mjs';
import { strictStartCheckPrompt, strictStartCheckProvenance } from './strict-start-check.mjs';
import { projectRuleContext } from './rule-context.mjs';
import { replyProgressUsesCard } from '../static/chat/message-reply-model.js';
import { acceptGroupSync, syncDecisionText, routingQuestionDecision, completeGroupSync, validateGroupRethink, pilotInputResult, recoverPilotReplies } from './group-routing.mjs';
import { completeExecutionPlan, recoverExecutionPlans, forwardExecutionQuestions, validateExecutionPlanRequest } from './work-execution-plans.mjs';
import { hintAutomationActivity } from '../lib/automation-events.mjs';
import { runAutomationHook, reconcileAutomationHook, registerAutomationHook, recoverAutomationHooks } from '../lib/automation-execution-policy.mjs';
import { requireConversation, resolveSessionDeliveryPlan } from './session-conversations.mjs';
import { sameConversation, refineConversation } from '../lib/conversation-target.mjs';
import { shouldReplyInFeishuThread, buildFeishuTopicId } from '../connectors/feishu/index.mjs';
import { canForwardNativeRequest, createNativeRequestDispatcher } from './native-request-dispatch.mjs';
import { readNativeQuestion, nativeQuestionReplyText, isNativeQuestionShortcut, resolveQuestionAnswer } from './native-user-questions.mjs';
import { recordWorkInput, recordWorkOutcome, markReferenceReceipt } from './work-awareness.mjs';
import { nativeQuestionDeadlineExpired } from '../lib/native-question-surface.mjs';
import { prependAttachmentPaths } from './process-runner.mjs';
import { materializeFileAssetAttachments } from './file-assets.mjs';
import { ensureRequestSchema } from '../lib/request-schema.mjs';
import { buildReplyDeliveries } from './source-deliveries.mjs';
import { isFinalAnswerDelivery } from '../lib/reply-deliveries.mjs';
import { buildSessionEntryDeliveries, usesFeishuChatEntry } from './session-entry-notification.mjs';
import { resolveAmbientFeishuReplyPlan } from './ambient-feishu-reply.mjs';
import { notifyMissingFeishuReplyPlacement } from './feishu-reply-placement-feedback.mjs';
import { resolveSessionRuntimeSelection } from './session-runtime-selection.mjs';
import {
  applyQuickSessionRuntime,
  getQuickSessionDeveloperInstructions,
  getQuickSessionRuntimeProfile,
  isQuickSession,
  normalizeSessionExecutionProfile,
  QUICK_SESSION_PROFILE,
} from '../lib/quick-session-profile.mjs';
import { getJevRoutingSettings } from '../lib/jev-auto-router.mjs';
import { isWorkboardOptedIn, isWorkboardTurnEnabled, loadWorkboardOptIns, workboardAdmission } from '../lib/workboard-opt-in.mjs';
import { draftWorkboardChecklist } from '../lib/workboard-checklist.mjs';
import { normalizeWorkboardUpdate, normalizeWorkboardPatch, formatWorkboard, projectWorkboards } from '../lib/workboard-state.mjs';
import { createKeyedTaskQueue } from './fs-utils.mjs';
import { WORKBOARD_INSTRUCTIONS, workboardContext, workboardReadback } from '../lib/workboard-context.mjs';
import { MAX_DELEGATION_DEPTH, resolveDelegationRuntime } from './session-delegation-runtime.mjs';
import { normalizeExternalRuntimeOverride } from '../lib/external-runtime-selection.mjs';
import { requests, requestKey, appendDeliveries } from './requests.mjs';
import { publishLiveRunReplies, excludePublishedFinalReplies, prepareNativeFinalFiles, annotateTerminalReplyDeliveries } from './native-final-publication.mjs';
import { readPromptAsset } from './prompt-asset-loader.mjs';
import { createRequestRuntime } from './request-runtime.mjs';
import { readRecord } from '../lib/durable-records.mjs';
import { join as joinRequestPath } from 'node:path';
import { randomBytes } from 'crypto';
import { watch } from 'fs';
import { writeFile } from 'fs/promises';
import { PLANNED_CODEX_EXECUTION, CLAUDE_CODEX_TASK_HANDOFF_ENABLED, IS_GUEST_INSTANCE, CONFIG_DIR } from '../lib/config.mjs';
import { DEFAULT_PERSON_ID, SYSTEM_IDENTITY_ID, SYSTEM_PERSON_ID } from '../lib/auth-config.mjs';
import { buildSessionNavigationHref } from '../lib/session-navigation.mjs';
import { getToolDefinitionAsync } from '../lib/tools.mjs';
import { enforceModelSourceAccess, verifiedSourcePerson } from '../lib/model-source-scope.mjs';
import { enforceUsageQuota } from '../lib/usage-quota-gate.mjs';
import { codexAccounts as sourceCodexAccounts } from '../lib/codex-accounts.mjs';
import { createToolInvocation } from './process-runner.mjs';
import {
  resolveCodexDeveloperInstructions,
  resolveCodexSystemPrefix,
} from './adapters/codex.mjs';
import {
  isCodexMissingRolloutFailure,
  isCodexResumeUnavailableFailure,
} from './provider-runtime-errors.mjs';
import {
  appendEvent,
  appendEvents,
  clearContextHead,
  clearForkContext,
  getContextHead,
  getForkContext,
  getHistorySnapshot,
  loadHistory,
  readLastTurnEvents,
  readEventsAfter,
  setForkContext,
  setContextHead,
} from './history.mjs';
import {
  contextOperationEvent,
  managerContextEvent,
  messageEvent,
  statusEvent,
} from './normalizer.mjs';
import { appendUsageLedgerRecord, buildUsageLedgerRecord, classifyUsageOperation } from './usage-ledger.mjs';
import { observeUsage, usageKey } from './usage-events.mjs';
import { triggerSessionStateSuggestion } from './session-state-classifier.mjs';
import { buildSourceRuntimePrompt } from './source-runtime-prompts.mjs';
import {
  createModelContextSlot,
  describeModelContextSlots,
  renderModelContextSlots,
} from './model-context-slots.mjs';
import { sendCompletionPush } from './push.mjs';
import { buildSystemContext } from './system-prompt.mjs';
import {
  normalizeSessionAgreements,
} from './session-agreements.mjs';
import {
  prepareSessionContinuationBody,
} from './session-continuation.mjs';
import {
  buildPreparedContinuationPromptFromWorkState,
  buildSessionControlState,
  buildSessionWorkState,
} from './session-control-state.mjs';
import { broadcastAll } from './ws-clients.mjs';
import { withSessionProgressPolicy, chooseRunProgressPolicy } from './session-progress-policy.mjs';
import { usesOctober7GroupMessaging } from '../lib/session-progress-policy.mjs';
import { getHistoryHeadSeq, interveningMessages } from './history.mjs';
import { stripHiddenBlocks } from '../lib/reply-selection.mjs';
import {
  buildTemporarySessionName,
  DEFAULT_SESSION_NAME,
  isSessionAutoRenamePending,
  isSessionTitleLocked,
  normalizeGeneratedSessionTitle,
  normalizeSessionDescription,
  normalizeSessionGroup,
  normalizeSessionName,
  normalizeSessionSpace,
  resolveInitialSessionName,
} from './session-naming.mjs';
import {
  normalizeSessionEntryMode,
  resolveSessionEntryMode,
} from './session-entry-mode.mjs';
import {
  normalizeSessionWorkflowPriority,
  normalizeSessionWorkflowState,
} from './session-workflow-state.mjs';
import {
  formatAttachmentContextLine,
  getMessageAttachments,
  stripEventAttachmentSavedPaths,
} from './attachment-utils.mjs';
import {
  createRun,
  getRun,
  getRunManifest,
  getRunResult,
  isTerminalRunState,
  materializeRunSpoolLine,
  readRunSpoolDelta,
  readRunSpoolRecords,
  requestRunCancel,
  runDir,
  updateRun,
  updateRecoveryRun,
  writeRunResult,
} from './runs.mjs';
import { spawnDetachedRunner } from './run-launcher.mjs';
import { readProcessIdentity } from '../lib/process-identity.mjs';
import { createRunProjectionService } from './run-projection.mjs';
import { createDetachedRunReconciler } from './run-reconciler.mjs';
import {
  buildSessionActivity,
  getSessionQueueCount,
  getSessionRunId,
  isSessionRunning,
  resolveSessionRunActivity,
} from './session-activity.mjs';
import {
  findSessionByExternalTriggerId,
  findSessionMeta,
  loadSessionsMeta,
  mutateSessionMeta,
  withSessionsMetaMutation,
} from './session-meta-store.mjs';
import { dispatchSessionConnectorActions, sanitizeAllCompletionTargets } from '../lib/connector-action-dispatcher.mjs';
import { buildRunConnectorSurface, buildSessionConnectorSurface } from './session-connectors.mjs';
import { getSessionLocalBridgeSurface } from './local-bridge-store.mjs';
import { publishLocalFileAssetFromPath } from './file-assets.mjs';
import {
  normalizeSessionWorkSummary,
} from './session-work-summary.mjs';
import {
  buildDelegationNotice,
  buildDelegationHandoff,
  clipCompactionSection,
} from './session-context-compaction.mjs';
import {
  WELCOME_STARTER_PRESET,
  normalizeSessionStarterPreset,
} from './session-starter-preset.mjs';
import {
  buildCodexContextMetricsPayload,
  readLatestCodexSessionMetrics,
} from './codex-session-metrics.mjs';
import {
  applyCompactionWorkerResult,
  INTERNAL_SESSION_ROLE_CONTEXT_COMPACTOR,
} from './session-auto-compaction.mjs';
import {
  findLatestAssistantMessageForRun,
  maybeApplyAssistantWorkSummary,
} from './session-assistant-followups.mjs';
import { runDetachedAssistantPrompt } from './session-detached-assistant.mjs';
export { stopDetachedAssistantPrompts } from './session-detached-assistant.mjs';
import { loadCompletedTurnContext, loadTurnSourceRequest } from './session-turn-context.mjs';
import {
  buildFeishuAmbientIncompleteWorkNotice,
  buildReplyPublicationPayload,
  collectReplyPublicationHistory,
  normalizeReplyPublicationResponseIds,
} from './reply-publication.mjs';
import { maybeRunMemoryWriteback, memoryReviewRuntimeSelection, assertMemoryWritebackCompleted } from './session-memory-writeback.mjs';
import { enqueueSourceDelivery, normalizeSourceDeliveryPlan, listSourceDeliveryIssues } from './source-deliveries.mjs';
import { createSourceDeliveryIssueObserver } from './source-delivery-issue-observer.mjs';
import { createSessionTurnCompletionHelpers } from './session-turn-completion.mjs';
import { extractTaggedBlock } from './session-text-parsing.mjs';
import { buildTurnContextHook } from './turn-context-hook.mjs';
import { displayPromptPath } from './prompt-paths.mjs';
import {
  EXTENSION_MIME_TYPES,
  IMAGE_MAX_DIMENSION,
  MIME_EXTENSIONS,
  RESIZABLE_MIME_TYPES,
  buildMessageAttachmentRefs,
  normalizeAttachmentSizeBytes,
  resolveAttachmentExtension,
  resolveAttachmentMimeType,
  resizeImageIfNeeded,
  resolveSavedAttachments,
  sanitizeOriginalAttachmentName,
  saveAttachments,
} from './session-attachments.mjs';
import {
  buildResultAssetReadyMessage,
  collectAssistantLocalMarkdownImageRewrites,
  collectGeneratedResultFilesFromRun,
  normalizePublishedResultAssetAttachments,
} from './session-result-files.mjs';
import {
  DEFAULT_SESSION_SOURCE_ID,
  formatSessionSourceNameFromId,
  hasRequestedSessionSourceHint,
  normalizeSessionSourceId,
  normalizeSessionSourceName,
  resolveRequestedSessionSourceId,
  resolveRequestedSessionSourceName,
  resolveSessionSourceId,
  resolveSessionSourceName,
} from './session-source-resolution.mjs';
import {
  isLegacyMicroAgentToolId,
  normalizeLegacyToolId,
  normalizeCodexModelId,
  PRODUCT_DEFAULT_CODEX_EFFORT,
  PRODUCT_DEFAULT_CODEX_MODEL,
  PRODUCT_DEFAULT_TOOL_ID,
} from '../lib/legacy-micro-agent.mjs';
import { clampReasoningEffort } from '../lib/reasoning-effort-policy.mjs';
import {
  getSessionPersonView,
  mergeSessionPersonViews,
  normalizeSessionSidebarOrder,
  projectSessionPersonView,
  updateSessionPersonView,
} from './session-person-view.mjs';

const INTERNAL_SESSION_ROLE_DELEGATE = 'session_delegate';

const DETACHED_RUN_RESULT_SYNTHESIS_GRACE_MS = 1500;

const DELEGATION_RATE_WINDOW_MS = 60_000;
const DELEGATION_RATE_MAX_PER_WINDOW = 8;
const _delegationTimestamps = [];

function normalizeLegacyRuntimeRequest({
  tool = '',
  model = '',
  effort = '',
  thinking = false,
} = {}) {
  if (!isLegacyMicroAgentToolId(tool)) {
    const normalizedTool = normalizeLegacyToolId(tool);
    return {
      tool: normalizedTool,
      model: normalizedTool === PRODUCT_DEFAULT_TOOL_ID
        ? normalizeCodexModelId(model)
        : model,
      effort: clampReasoningEffort(effort),
      thinking,
    };
  }
  return {
    tool: normalizeLegacyToolId(tool),
    model: PRODUCT_DEFAULT_CODEX_MODEL,
    effort: PRODUCT_DEFAULT_CODEX_EFFORT,
    thinking: false,
  };
}

const sessionRuntimeStateById = new Map();
const observedRuns = new Map();
const runSyncPromises = new Map();
const runPostFinalizePromises = new Map();
const MAX_SESSION_SOURCE_CONTEXT_BYTES = 16 * 1024;

function nowIso() {
  return new Date().toISOString();
}

function getCompactionServices() {
  return { appendEvent, broadcastSessionInvalidation, clearPersistedResumeIds, createSession, enrichSessionMeta, ensureSessionRuntimeState, getSession, getSessionQueueCount, isContextCompactorSession, loadSessionsMeta, mutateSessionMeta, nowIso, sendMessage };
}

function getWorkSummaryFollowupServices() {
  return { getSession, isInternalSession, isWorkSummaryEnabledForSession, updateSessionWorkSummary };
}

// Message snapshots are retained in full; only stable Session metadata uses
// the size cap. The prompt projection bounds long source values separately.
function normalizeSourceContext(value, maxBytes = MAX_SESSION_SOURCE_CONTEXT_BYTES) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  try {
    const serialized = JSON.stringify(value);
    if (!serialized || serialized === '{}' || Buffer.byteLength(serialized, 'utf8') > maxBytes) {
      return null;
    }
    return JSON.parse(serialized);
  } catch {
    return null;
  }
}

const synthesizeDetachedRunTermination = createDetachedRunReconciler({
  appendRunSpoolRecord: (runId, diagnostic) => updateRecoveryRun(runId, { recoveryDiagnostic: diagnostic }),
  collectRunOutputPreview,
  getRun,
  getRunResult,
  graceMs: DETACHED_RUN_RESULT_SYNTHESIS_GRACE_MS,
  isTerminalRunState,
  nowIso,
  updateRun: async (runId, updater) => updateRecoveryRun(runId, updater),
  writeRunResult,
});
const {
  collectNormalizedRunEvents,
  collectNormalizedRunEventDelta,
} = createRunProjectionService({
  buildCodexContextMetricsPayload,
  clipPreview: clipFailurePreview,
  createToolInvocation,
  materializeRunSpoolLine,
  normalizeRunEvents,
  readLatestCodexSessionMetrics,
  readRunSpoolDelta,
  readRunSpoolRecords,
});

function deriveRunStateFromResult(run, result) {
  if (!result || typeof result !== 'object') return null;
  if (result.cancelled === true) {
    return 'cancelled';
  }
  if ((result.exitCode ?? 1) === 0 && !result.error) {
    return 'completed';
  }
  if (run?.cancelRequested === true && (((result.exitCode ?? 1) !== 0) || result.signal)) {
    return 'cancelled';
  }
  return 'failed';
}

function deriveRunFailureReasonFromResult(run, result) {
  if (!result || typeof result !== 'object') {
    return run?.failureReason || null;
  }
  if (typeof result.error === 'string' && result.error.trim()) {
    return result.error.trim();
  }
  if (typeof run?.failureReason === 'string' && run.failureReason.trim()) {
    return run.failureReason.trim();
  }
  if (result.cancelled === true) {
    return null;
  }
  if (typeof result.signal === 'string' && result.signal) {
    return `Process exited via signal ${result.signal}`;
  }
  if (Number.isInteger(result.exitCode)) {
    return `Process exited with code ${result.exitCode}`;
  }
  return run?.failureReason || null;
}

function clipFailurePreview(text, maxChars = 280) {
  if (typeof text !== 'string') return '';
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(1, maxChars - 3)).trimEnd()}...`;
}

function normalizeProviderFailurePreview(text, maxChars = 280) {
  const clipped = clipFailurePreview(text, Math.max(maxChars * 2, maxChars));
  if (!clipped) return '';
  const parts = clipped
    .split(/\s+\|\s+/)
    .map((part) => part.trim())
    .filter((part) => part && !part.includes('remotelab.context_metrics'));
  return clipFailurePreview(parts.join(' | ') || clipped, maxChars);
}

async function collectRunOutputPreview(runId, maxLines = 3) {
  const records = await readRunSpoolRecords(runId);
  if (!Array.isArray(records) || records.length === 0) return '';

  const lines = [];
  for (const record of records) {
    if (!record || !['stdout', 'stderr', 'error'].includes(record.stream)) continue;
    const line = clipFailurePreview(await materializeRunSpoolLine(runId, record));
    if (!line) continue;
    lines.push(line);
  }

  return lines.slice(-maxLines).join(' | ');
}

async function deriveStructuredRuntimeFailureReason(runId, previewText = '') {
  const preview = normalizeProviderFailurePreview(previewText) || await collectRunOutputPreview(runId);
  if (isCodexMissingRolloutFailure(preview)) {
    return 'Saved Codex resume thread is no longer available; RemoteLab cleared it. Please resend the message.';
  }
  if (preview && /(请登录|登录超时|auth|authentication|sso|sign in|login)/i.test(preview)) {
    return `Provider requires interactive login before RemoteLab can use it: ${preview}`;
  }
  if (preview) {
    return `Provider exited before completing the turn: ${preview}`;
  }
  return 'Provider exited before completing the turn';
}

function generateId() {
  return randomBytes(16).toString('hex');
}

function buildDelegationNoticeMessage(task, childSession, sourceText = '') {
  const childName = typeof childSession?.name === 'string'
    ? childSession.name.trim()
    : '';
  const childId = typeof childSession?.id === 'string' ? childSession.id.trim() : '';
  const targetUrl = childId ? buildSessionNavigationHref(childId) : '';
  return buildDelegationNotice({ task, childName, targetUrl, sourceText });
}

function buildDelegationContextOperation(task, childSession) {
  const normalizedTask = clipCompactionSection(task, 240)
    .replace(/\s+/g, ' ')
    .trim();
  const childName = typeof childSession?.name === 'string'
    ? childSession.name.trim()
    : 'new session';
  const childId = typeof childSession?.id === 'string' ? childSession.id.trim() : '';

  return contextOperationEvent({
    operation: 'delegate_session',
    phase: 'applied',
    trigger: 'delegation',
    title: 'Parallel session spawned',
    summary: `RemoteLab handed off a focused subtask to ${childName}.`,
    reason: normalizedTask || `Work was admitted to independent child session ${childId || childName}.`,
    ...(childId ? { targetSessionId: childId } : {}),
  });
}

function getFollowUpQueue(meta) {
  return requestRuntime.active(meta?.id).slice(1).map(record => ({ ...record.options, requestId: record.requestId, responseId: record.responseId, text: record.text, queuedAt: record.acceptedAt, images: record.images }));
}

function getFollowUpQueueCount(meta) {
  return getFollowUpQueue(meta).length;
}

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function buildReplyPublicationSummary(input = {}) {
  const responseIds = normalizeReplyPublicationResponseIds(
    input.responseIds,
    trimString(input.id || input.responseId),
  );
  const state = trimString(input.state) || 'running';
  return {
    id: trimString(input.id || responseIds[0] || ''),
    responseIds,
    state,
    ready: state.toLowerCase() === 'ready',
    resolution: trimString(input.resolution),
    rootRunId: trimString(input.rootRunId),
    finalRunId: trimString(input.finalRunId),
    continuationRunIds: normalizeReplyPublicationResponseIds(input.continuationRunIds || []),
    updatedAt: trimString(input.updatedAt),
    readyAt: trimString(input.readyAt),
    failedAt: trimString(input.failedAt),
    lastError: trimString(input.lastError),
    payload: input.payload && typeof input.payload === 'object'
      ? input.payload
      : null,
  };
}

export { resolveAttachmentMimeType } from './session-attachments.mjs';

function sanitizeRequestAttachments(images) {
  return (images || [])
    .map((image) => {
      const filename = typeof image?.filename === 'string' ? image.filename.trim() : '';
      const savedPath = typeof image?.savedPath === 'string' ? image.savedPath.trim() : '';
      const assetId = typeof image?.assetId === 'string' ? image.assetId.trim() : '';
      const originalName = sanitizeOriginalAttachmentName(image?.originalName || '');
      const mimeType = resolveAttachmentMimeType(image?.mimeType, originalName || filename);
      const sizeBytes = normalizeAttachmentSizeBytes(image?.sizeBytes);
      const renderAs = trimString(image?.renderAs) === 'file' ? 'file' : '';
      if (!savedPath && !assetId) return null;
      return {
        ...(filename ? { filename } : {}),
        ...(savedPath ? { savedPath } : {}),
        ...(assetId ? { assetId } : {}),
        ...(originalName ? { originalName } : {}),
        mimeType,
        ...(sizeBytes ? { sizeBytes } : {}),
        ...(renderAs ? { renderAs } : {}),
      };
    })
    .filter(Boolean);
}

function serializeQueuedFollowUp(entry) {
  const attachments = getMessageAttachments(entry).map((image) => ({
    ...(image?.filename ? { filename: image.filename } : {}),
    ...(image?.assetId ? { assetId: image.assetId } : {}),
    ...(image?.originalName ? { originalName: image.originalName } : {}),
    ...(image?.mimeType ? { mimeType: image.mimeType } : {}),
    ...(normalizeAttachmentSizeBytes(image?.sizeBytes) ? { sizeBytes: normalizeAttachmentSizeBytes(image.sizeBytes) } : {}),
    ...(trimString(image?.renderAs) === 'file' ? { renderAs: 'file' } : {}),
  }));
  return {
    requestId: typeof entry?.requestId === 'string' ? entry.requestId : '',
    responseId: typeof entry?.responseId === 'string' ? entry.responseId : '',
    text: typeof entry?.text === 'string' ? entry.text : '',
    queuedAt: typeof entry?.queuedAt === 'string' ? entry.queuedAt : '',
    ...(attachments.length > 0 ? { attachments, images: attachments } : {}),
  };
}

function scheduleQueuedFollowUpDispatch(sessionId) {
  setImmediate(() => void requestRuntime.tick(sessionId));
}

function sanitizeForkedEvent(event) {
  if (!event || typeof event !== 'object') return null;
  const next = JSON.parse(JSON.stringify(event));
  if (IS_GUEST_INSTANCE && next.type === 'manager_context') {
    return null;
  }
  delete next.seq;
  delete next.runId;
  delete next.requestId;
  delete next.responseId;
  delete next.bodyRef;
  delete next.bodyField;
  delete next.bodyAvailable;
  delete next.bodyLoaded;
  delete next.bodyBytes;
  return next;
}

function createInternalRequestId(prefix = 'internal') {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}`;
}

function getInternalSessionRole(meta) {
  return typeof meta?.internalRole === 'string' ? meta.internalRole.trim() : '';
}

function isInternalSession(meta) {
  return !!getInternalSessionRole(meta);
}

function isContextCompactorSession(meta) {
  return getInternalSessionRole(meta) === INTERNAL_SESSION_ROLE_CONTEXT_COMPACTOR;
}

function hasExplicitSessionSource(meta) {
  const sourceId = normalizeSessionSourceId(meta?.sourceId);
  if (!sourceId || sourceId === DEFAULT_SESSION_SOURCE_ID) {
    return false;
  }
  return true;
}

function shouldExposeSession(meta) {
  return !isInternalSession(meta) || ['scheduled_execution', 'automation_home'].includes(getInternalSessionRole(meta));
}

function isWelcomeStarterSession(meta) {
  return normalizeSessionStarterPreset(meta?.starterPreset) === WELCOME_STARTER_PRESET;
}

function isWorkSummaryEnabledForSession(meta) {
  if (!meta || isInternalSession(meta)) return false;
  if (normalizeSessionWorkSummary(meta.workSummary)) return true;
  if (isWelcomeStarterSession(meta)) return true;
  return !hasExplicitSessionSource(meta);
}

function isWelcomeOnboardingActive(meta) {
  if (!meta || isInternalSession(meta)) return false;
  if (!isWelcomeStarterSession(meta)) return false;
  return !(typeof meta.welcomeOnboardingRetiredAt === 'string' && meta.welcomeOnboardingRetiredAt.trim());
}

function shouldRetireWelcomeOnboarding(meta) {
  if (!isWelcomeOnboardingActive(meta)) return false;
  if (!normalizeSessionWorkSummary(meta.workSummary)) return false;
  return Number(meta.messageCount || 0) >= 2;
}

function shouldIncludeSessionSystemPrompt(session) {
  const systemPrompt = typeof session?.systemPrompt === 'string' ? session.systemPrompt.trim() : '';
  if (!systemPrompt) return false;
  if (!isWelcomeStarterSession(session)) return true;
  return isWelcomeOnboardingActive(session);
}

function ensureSessionRuntimeState(sessionId) {
  let runtimeState = sessionRuntimeStateById.get(sessionId);
  if (!runtimeState) {
    runtimeState = {};
    sessionRuntimeStateById.set(sessionId, runtimeState);
  }
  return runtimeState;
}

function allowsSessionTurnCompletionEffects(manifest) {
  return !manifest?.internalOperation && manifest?.tool !== 'agy-us';
}


function stopObservedRun(runId) {
  const observed = observedRuns.get(runId);
  if (!observed) return;
  if (observed.timer) {
    clearTimeout(observed.timer);
  }
  if (observed.poller) {
    clearInterval(observed.poller);
  }
  try {
    observed.watcher?.close();
  } catch {}
  observedRuns.delete(runId);
}

function isMissingRunStorageError(error) {
  if (!error || error.code !== 'ENOENT') {
    return false;
  }
  const message = typeof error.message === 'string' ? error.message : '';
  return /chat-runs|status\.json|manifest\.json|result\.json|spool\.jsonl/.test(message);
}

function scheduleObservedRunSync(runId, delayMs = 40) {
  const observed = observedRuns.get(runId);
  if (!observed) return;
  if (observed.timer) {
    clearTimeout(observed.timer);
  }
  observed.timer = setTimeout(() => {
    const current = observedRuns.get(runId);
    if (!current) return;
    current.timer = null;
    void (async () => {
      try {
        await requestRuntime.tick(current.sessionId);
        const run = await getRun(runId);
        if (!run || isTerminalRunState(run.state)) {
          stopObservedRun(runId);
        }
      } catch (error) {
        if (isMissingRunStorageError(error)) {
          stopObservedRun(runId);
          return;
        }
        console.error(`[runs] observer sync failed for ${runId}: ${error.message}`);
      }
    })();
  }, delayMs);
  if (typeof observed.timer.unref === 'function') {
    observed.timer.unref();
  }
}

function observeDetachedRun(sessionId, runId) {
  if (!runId) return false;
  const existing = observedRuns.get(runId);
  if (existing) {
    existing.sessionId = sessionId;
    return true;
  }
  try {
    const watcher = watch(runDir(runId), (_eventType, filename) => {
      if (filename) {
        const changed = String(filename);
        if (!['spool.jsonl', 'execution.json', 'result.json', 'recovery-result.json', 'status.json'].includes(changed)) {
          return;
        }
      }
      scheduleObservedRunSync(runId);
    });
    watcher.on('error', (error) => {
      console.error(`[runs] observer error for ${runId}: ${error.message}`);
      stopObservedRun(runId);
    });
    observedRuns.set(runId, { sessionId, watcher, timer: null });
    scheduleObservedRunSync(runId, 0);
    return true;
  } catch (error) {
    console.error(`[runs] failed to observe ${runId}: ${error.message}`);
    return false;
  }
}

async function buildSessionTimelineEvents(sessionId, options = {}) {
  return loadHistory(sessionId, { includeBodies: options.includeBodies !== false, deferFileDiffs: true,
    fromSeq: options.fromSeq, toSeq: options.toSeq, cacheRead: options.cacheRead });
}

async function syncDetachedRunUnlocked(sessionId, runId) {
  let run = await getRun(runId);
  if (!run) {
    stopObservedRun(runId);
    return null;
  }
  const manifest = await getRunManifest(runId);
  if (!manifest) return run;
  const fallbackNoticePublished = await publishPersonalCodexFallbackNotice(run);
  if (run.finalizedAt) reconcileAutomationHook(run, manifest, { updateRun });

  let historyChanged = fallbackNoticePublished;
  let sessionChanged = false;

  const projection = await collectNormalizedRunEventDelta(run, manifest);
  const normalizedEvents = projection.normalizedEvents;
  if (normalizedEvents.length > 0) {
    await appendEvents(sessionId, normalizedEvents);
    historyChanged = true;
    if (manifest.tool !== 'agy-us' && normalizedEvents.some(event => event.type === 'message' && event.role === 'assistant')) {
      const record = await requests.byRunId(run.id);
      await forwardExecutionQuestions(record, normalizedEvents);
      const plan = normalizeSourceDeliveryPlan(record?.deliveryPlan || record?.options?.sourceDelivery);
      if (plan && (!record.options?.suppressSourceDelivery || record.mainlineReply) && !record.options?.internalOperation) {
        const history = await loadHistory(sessionId, { includeBodies: true, bodyTypes: ['message'], deferFileDiffs: true });
        await publishLiveRunReplies(record, history, {
          store: requests, run, plan, running: !isTerminalRunState(run.state),
          fullHistory: history,
          session: await findSessionMeta(sessionId),
          prepareFinal: event => prepareNativeFinalFiles(record, event, { run, manifest }),
        });
        await notifyMissingFeishuReplyPlacement(record, { store: requests, run,
          manifest, directory: runDir(run.id) });
      }
    }
  }

  // Detect if the adapter emitted a "completed" status in this delta — meaning
  // the model has finished outputting content even though the process may still
  // be alive (cleanup, background tasks, etc.).  Persisted on the run record so
  // the signal survives across observer ticks.
  const hasSpoolCompletion = normalizedEvents.some(
    (e) => e.type === 'status' && typeof e.content === 'string' && e.content.trim() === 'completed',
  );
  const fatalStatusEvent = normalizedEvents.find(
    (event) => event?.type === 'status'
      && typeof event.content === 'string'
      && /^error:\s*/i.test(event.content.trim()),
  );
  const fatalStatusReason = manifest.inputMode !== 'native' && typeof fatalStatusEvent?.content === 'string'
    ? fatalStatusEvent.content.trim().replace(/^error:\s*/i, '').trim()
    : '';

  const currentNormalizedLineCount = Number.isInteger(run.normalizedLineCount) ? run.normalizedLineCount : 0;
  const currentNormalizedEventCount = Number.isInteger(run.normalizedEventCount) ? run.normalizedEventCount : 0;
  const archivedLineBase = projection.skippedLineCount > 0
    ? projection.skippedLineCount
    : currentNormalizedLineCount;
  const nextNormalizedLineCount = archivedLineBase + projection.processedLineCount;
  const nextNormalizedEventCount = currentNormalizedEventCount + normalizedEvents.length;
  const latestUsage = [...normalizedEvents].reverse().find((event) => event.type === 'usage');
  const contextInputTokens = Number.isInteger(latestUsage?.contextTokens)
    ? latestUsage.contextTokens
    : null;
  const contextWindowTokens = Number.isInteger(latestUsage?.contextWindowTokens)
    ? latestUsage.contextWindowTokens
    : null;

  if (projection.processedLineCount > 0 || projection.nextOffset !== (run.normalizedByteOffset || 0)) {
  run = await updateRun(runId, (current) => ({
    ...current,
    normalizedLineCount: nextNormalizedLineCount,
    normalizedByteOffset: projection.nextOffset,
    normalizedEventCount: nextNormalizedEventCount,
    lastNormalizedAt: nowIso(),
    ...(projection.adapterProjectionState
      ? { adapterProjectionState: projection.adapterProjectionState }
      : {}),
    ...(Number.isInteger(contextInputTokens) ? { contextInputTokens } : {}),
    ...(Number.isInteger(contextWindowTokens) ? { contextWindowTokens } : {}),
    ...(hasSpoolCompletion && !current.spoolCompletionDetectedAt
      ? { spoolCompletionDetectedAt: nowIso() }
      : {}),
    ...(fatalStatusReason && current.state !== 'cancelled'
      ? {
          // A provider error in the spool is evidence, not process termination.
          // Keep execution active until its actual result (or confirmed loss).
          failureReason: fatalStatusReason,
          spoolFailureDetectedAt: current.spoolFailureDetectedAt || nowIso(),
          spoolFailureReason: fatalStatusReason,
        }
      : {}),
  })) || run;

  }
  if (run.claudeSessionId || run.codexThreadId || run.antigravityConversationId) {
    sessionChanged = await persistResumeIds(
      sessionId,
      run.claudeSessionId,
      run.codexThreadId,
      run.antigravityConversationId,
      run.tool,
      manifest.antigravityBindingRevision,
    ) || sessionChanged;
  }

  const isStructuredRuntime = projection.runtimeInvocation.isClaudeFamily
    || projection.runtimeInvocation.isCodexFamily
    || projection.runtimeInvocation.isPiFamily
    || projection.runtimeInvocation.isAntigravityFamily;
  let result = await getRunResult(runId);
  if (!result && !isTerminalRunState(run.state)) {
    const reconciled = await synthesizeDetachedRunTermination(runId, run);
    if (reconciled) {
      run = reconciled;
      result = await getRunResult(runId);
    }
  }
  // If the adapter already signaled completion (the model output its final
  // result) but the process hasn't exited yet, synthesize a successful result
  // so the finalization pipeline fires immediately — the user shouldn't wait
  // for process cleanup to receive push notifications and completion effects.
  if (!result && manifest.inputMode !== 'native' && !isTerminalRunState(run.state) && run.spoolCompletionDetectedAt) {
    const completedAt = run.spoolCompletionDetectedAt;
    const syntheticResult = { completedAt, exitCode: 0, signal: null, synthesized: true };
    await writeRunResult(runId, syntheticResult, { onlyIfMissing: true });
    run = await updateRecoveryRun(runId, (current) => ({
      ...current,
      state: 'completed',
      completedAt,
      result: syntheticResult,
    })) || run;
    result = syntheticResult;
  }
  const inferredState = deriveRunStateFromResult(run, result);
  const completedAt = typeof result?.completedAt === 'string' && result.completedAt
    ? result.completedAt
    : null;
  const needsTerminalProjection = !run.finalizedAt && (
    isTerminalRunState(run.state)
    || (!!inferredState && !!completedAt)
  );
  const terminalProjection = needsTerminalProjection
    ? await collectNormalizedRunEvents(run, manifest)
    : null;
  const terminalNormalizedEventCount = terminalProjection?.normalizedEvents?.length || nextNormalizedEventCount;
  const terminalTailEvents = terminalProjection && terminalProjection.normalizedEvents.length > nextNormalizedEventCount
    ? terminalProjection.normalizedEvents.slice(nextNormalizedEventCount)
    : [];
  const terminalLatestUsage = terminalProjection?.normalizedEvents?.length > 0
    ? [...terminalProjection.normalizedEvents].reverse().find((event) => event.type === 'usage')
    : null;
  const terminalContextInputTokens = Number.isInteger(terminalLatestUsage?.contextTokens)
    ? terminalLatestUsage.contextTokens
    : contextInputTokens;
  const terminalContextWindowTokens = Number.isInteger(terminalLatestUsage?.contextWindowTokens)
    ? terminalLatestUsage.contextWindowTokens
    : contextWindowTokens;
  const terminalFatalStatusEvent = terminalProjection?.normalizedEvents?.find(
    (event) => event?.type === 'status'
      && typeof event.content === 'string'
      && /^error:\s*/i.test(event.content.trim()),
  );
  const terminalFatalStatusReason = manifest.inputMode !== 'native' && typeof terminalFatalStatusEvent?.content === 'string'
    ? terminalFatalStatusEvent.content.trim().replace(/^error:\s*/i, '').trim()
    : '';

  if (terminalTailEvents.length > 0) {
    await appendEvents(sessionId, terminalTailEvents);
    historyChanged = true;
    run = await updateRun(runId, (current) => ({
      ...current,
      normalizedEventCount: terminalNormalizedEventCount,
      lastNormalizedAt: nowIso(),
      ...(terminalProjection?.adapterProjectionState
        ? { adapterProjectionState: terminalProjection.adapterProjectionState }
        : {}),
      ...(terminalFatalStatusReason && current.state !== 'cancelled'
        ? {
            state: 'failed',
            failureReason: terminalFatalStatusReason,
            spoolFailureDetectedAt: current.spoolFailureDetectedAt || nowIso(),
            spoolFailureReason: terminalFatalStatusReason,
          }
        : {}),
      ...(Number.isInteger(terminalContextInputTokens) ? { contextInputTokens: terminalContextInputTokens } : {}),
      ...(Number.isInteger(terminalContextWindowTokens) ? { contextWindowTokens: terminalContextWindowTokens } : {}),
    })) || run;
  } else if (terminalFatalStatusReason && run.state !== 'cancelled') {
    run = await updateRun(runId, (current) => ({
      ...current,
      state: 'failed',
      failureReason: terminalFatalStatusReason,
      spoolFailureDetectedAt: current.spoolFailureDetectedAt || nowIso(),
      spoolFailureReason: terminalFatalStatusReason,
    })) || run;
  }
  const zeroStructuredOutputReason = (
    isStructuredRuntime
    && inferredState === 'completed'
    && terminalNormalizedEventCount === 0
  )
    ? await deriveStructuredRuntimeFailureReason(runId, terminalProjection?.preview || projection.preview)
    : null;
  const structuredFailurePreview = terminalProjection?.preview || projection.preview;
  const structuredRuntimeFailureReason = (
    isStructuredRuntime
    && inferredState === 'failed'
    && !run.failureReason
  )
    ? await deriveStructuredRuntimeFailureReason(runId, structuredFailurePreview)
    : null;

  if (zeroStructuredOutputReason) {
    run = await updateRun(runId, (current) => ({
      ...current,
      state: 'failed',
      completedAt,
      result,
      failureReason: zeroStructuredOutputReason,
    })) || run;
  }
  if (structuredRuntimeFailureReason) {
    run = await updateRun(runId, (current) => ({
      ...current,
      failureReason: structuredRuntimeFailureReason,
    })) || run;
  }
  if (
    projection.runtimeInvocation.isCodexFamily
    && run.codexThreadId
    && isCodexResumeUnavailableFailure([
      structuredFailurePreview,
      structuredRuntimeFailureReason,
      run.failureReason,
    ].filter(Boolean).join(' | '))
  ) {
    const cleared = await clearPersistedResumeIds(sessionId);
    sessionChanged = sessionChanged || cleared;
  }

  if (!isTerminalRunState(run.state)) {
    if (inferredState && completedAt) {
      run = await updateRun(runId, (current) => ({
        ...current,
        state: inferredState,
        completedAt,
        result,
        failureReason: inferredState === 'failed'
          ? deriveRunFailureReasonFromResult(current, result)
          : null,
      })) || run;
    }
  }

  if (isTerminalRunState(run.state) && (!run.finalizedAt || (await requests.byRunId(runId))?.releasedAt === null)) {
    const finalized = await finalizeDetachedRun(sessionId, run, manifest, terminalProjection?.normalizedEvents || []);
    historyChanged = historyChanged || finalized.historyChanged;
    sessionChanged = sessionChanged || finalized.sessionChanged;
    run = await getRun(runId) || run;
  }

  if (historyChanged || sessionChanged) {
    broadcastSessionInvalidation(sessionId);
  }
  if (isTerminalRunState(run.state)) {
    stopObservedRun(runId);
  }
  return run;
}

export { resolveSavedAttachments, saveAttachments } from './session-attachments.mjs';

export async function readSessionWorkboards(sessionId, taskId = '') {
  return workboardReadback(await loadHistory(sessionId, { includeBodies: true }), taskId);
}

const runWorkboardMutation = createKeyedTaskQueue();
export async function appendAssistantMessage(sessionId, text = '', images = [], options = {}) {
  if (options.workboard || options.workboardPatch || options.source === 'workboard_checklist') {
    return runWorkboardMutation(sessionId, () => appendAssistantMessageUnlocked(sessionId, text, images, options));
  }
  return appendAssistantMessageUnlocked(sessionId, text, images, options);
}
async function appendAssistantMessageUnlocked(sessionId, text = '', images = [], options = {}) {
  let session = await findSessionMeta(sessionId);
  if (!session) throw new Error('Session not found');

  let normalizedText = typeof text === 'string' ? text.trim() : '';
  let workboard = null;
  if (options.workboard || options.workboardPatch || options.source === 'workboard_checklist') {
    const history = await loadHistory(sessionId, { includeBodies: true });
    if (options.workboard && options.workboardPatch) {
      const error = new Error('Provide a full snapshot or a state patch, not both'); error.statusCode = 400; throw error;
    }
    const normalized = options.workboardPatch
      ? normalizeWorkboardPatch(options.workboardPatch, { history, runId: options.runId })
      : normalizeWorkboardUpdate(options.workboard, { history, runId: options.runId, text: normalizedText });
    workboard = normalized.board;
    if (normalized.duplicate) {
      const event = [...history].reverse().find(event => event.workboard?.taskId === workboard.taskId && event.workboard.revision === workboard.revision);
      return { event: stripEventAttachmentSavedPaths(event), session: await enrichSessionMeta(session) };
    }
    normalizedText = formatWorkboard(workboard);
    options = { ...options, source: 'workboard_checklist' };
  }
  const savedImages = options.preSavedAttachments?.length > 0
    ? sanitizeRequestAttachments(options.preSavedAttachments)
    : await saveAttachments(images, { sessionId });
  let progressPolicy;
  if (options.progressMode !== undefined) {
    progressPolicy = await chooseRunProgressPolicy(sessionId, options.runId, options.progressMode);
    session = await findSessionMeta(sessionId) || session;
  }
  if (!normalizedText && savedImages.length === 0 && progressPolicy) {
    return { event: null, progressPolicy, session: await enrichSessionMeta(session) };
  }
  if (!normalizedText && savedImages.length === 0) {
    const error = new Error('text or attachments are required');
    error.code = 'MESSAGE_EMPTY';
    throw error;
  }

  const event = await appendEvent(sessionId, messageEvent('assistant', normalizedText, buildMessageAttachmentRefs(savedImages), {
    ...(workboard ? { workboard } : {}),
    ...(typeof options.source === 'string' && options.source.trim() ? { source: options.source.trim() } : {}),
    ...(typeof options.requestId === 'string' && options.requestId.trim() ? { requestId: options.requestId.trim() } : {}),
    ...(typeof options.responseId === 'string' && options.responseId.trim() ? { responseId: options.responseId.trim() } : {}),
    ...(typeof options.runId === 'string' && options.runId.trim() ? { runId: options.runId.trim() } : {}),
    ...(typeof options.resultRunId === 'string' && options.resultRunId.trim() ? { resultRunId: options.resultRunId.trim() } : {}),
    ...(Array.isArray(options.localMarkdownImageRewrites) && options.localMarkdownImageRewrites.length > 0
      ? { localMarkdownImageRewrites: options.localMarkdownImageRewrites }
      : {}),
  }));

  const touchedSession = await touchSessionMeta(sessionId);
  if (touchedSession) {
    session = await enrichSessionMeta(touchedSession);
  }
  broadcastSessionInvalidation(sessionId);
  return {
    event: stripEventAttachmentSavedPaths(event),
    ...(progressPolicy ? { progressPolicy } : {}),
    session: await enrichSessionMeta(session),
  };
}

async function touchSessionMeta(sessionId, extra = {}) {
  return (await mutateSessionMeta(sessionId, (session) => {
    session.updatedAt = nowIso();
    Object.assign(session, extra);
    return true;
  })).meta;
}

const {
  maybePublishRunResultAssets,
  maybeSendSessionCompletionPush,
  queueSessionCompletionTargets,
  runSessionTurnCompletionEffects,
  scheduleSessionInputSuggestion,
} = createSessionTurnCompletionHelpers({
  allowsSessionTurnCompletionEffects,
  applySessionStateSuggestion,
  appendAssistantMessage,
  buildResultAssetReadyMessage,
  collectAssistantLocalMarkdownImageRewrites,
  collectGeneratedResultFilesFromRun,
  dispatchSessionConnectorActions,
  sanitizeAllCompletionTargets,
  findAssistantAttachmentMessageForRun,
  findResultAssetMessageForRun,
  getRun,
  getRunManifest,
  getSessionPersonView,
  getSession,
  getSessionQueueCount,
  getWorkSummaryFollowupServices,
  isInternalSession,
  isSessionRunning,
  isTerminalRunState,
  readLastTurnEvents,
  maybeApplyAssistantWorkSummary,
  normalizeAttachmentSizeBytes,
  normalizePublishedResultAssetAttachments,
  nowIso,
  publishLocalFileAssetFromPath,
  scheduleQueuedFollowUpDispatch,
  sendCompletionPush,
  triggerSessionStateSuggestion,
  updateRun,
});

function antigravityResumeField(tool) {
  return tool === 'agy-us' ? 'agyUsConversationId' : 'antigravityConversationId';
}

function applyAntigravityResume(session, tool, id, revision = '') {
  const field = antigravityResumeField(tool);
  if (!id || (session[field] === id && (tool !== 'antigravity' || (session.antigravityBindingRevision || '') === revision))) return false;
  session[field] = id;
  if (tool === 'antigravity') {
    if (revision) session.antigravityBindingRevision = revision;
    else delete session.antigravityBindingRevision;
  }
  return true;
}

async function persistResumeIds(sessionId, claudeSessionId, codexThreadId, antigravityConversationId, tool, revision) {
  return (await mutateSessionMeta(sessionId, (session) => {
    let changed = false;
    if (claudeSessionId && session.claudeSessionId !== claudeSessionId) {
      session.claudeSessionId = claudeSessionId;
      changed = true;
    }
    if (codexThreadId && session.codexThreadId !== codexThreadId) {
      session.codexThreadId = codexThreadId;
      changed = true;
    }
    if (applyAntigravityResume(session, tool, antigravityConversationId, revision)) changed = true;
    if (changed) {
      session.updatedAt = nowIso();
    }
    return changed;
  })).changed;
}

async function clearPersistedResumeIds(sessionId) {
  return (await mutateSessionMeta(sessionId, (session) => {
    let changed = false;
    if (session.claudeSessionId) {
      delete session.claudeSessionId;
      changed = true;
    }
    if (session.codexThreadId) {
      delete session.codexThreadId;
      changed = true;
    }
    if (session.agyUsConversationId) {
      delete session.agyUsConversationId;
      changed = true;
    }
    if (session.antigravityConversationId) {
      delete session.antigravityConversationId;
      delete session.antigravityBindingRevision;
      changed = true;
    }
    if (changed) {
      session.updatedAt = nowIso();
    }
    return changed;
  })).changed;
}

function getSessionSortTime(meta) {
  const stamp = meta?.updatedAt || meta?.created || '';
  const time = new Date(stamp).getTime();
  return Number.isFinite(time) ? time : 0;
}

function getSessionPinSortRank(meta) {
  return meta?.pinned === true ? 1 : 0;
}

function normalizeSessionReviewedAt(value) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) return '';
  const time = Date.parse(trimmed);
  return Number.isFinite(time) ? new Date(time).toISOString() : '';
}

async function enrichSessionMeta(meta, _options = {}) {
  const runtimeState = sessionRuntimeStateById.get(meta.id);
  // Metadata/list refreshes must never walk historical events. Legacy missing
  // timestamps stay unknown until an explicit history read repairs their index.
  const snapshot = await getHistorySnapshot(meta.id, { metadataOnly: true });
  const queuedCount = getFollowUpQueueCount(meta);
  const activeRequest = requestRuntime.active(meta.id)[0];
  const runActivity = activeRequest ? { state: 'running', run: await getRun(activeRequest.runId) || { id: activeRequest.runId, state: 'accepted' } } : await resolveSessionRunActivity(meta);
  const nativeQuestion = runActivity.run?.id
    ? await readNativeQuestion(runDir(activeRequest?.nativeDispatchRunId || runActivity.run.id))
    : null;
  const { managerState, workState } = buildSessionControlState(meta);
  const {
    followUpQueue,
    recentFollowUpRequestIds,
    activeRunId,
    activeRun,
    managerState: _managerState,
    workState: _workState,
    ...rest
  } = meta;
  const sourceId = resolveSessionSourceId(meta);
  const sourceName = resolveSessionSourceName(meta, sourceId);
  const session = {
    ...rest,
    entryMode: resolveSessionEntryMode(meta.entryMode),
    sourceId,
    sourceName,
    latestSeq: snapshot.latestSeq,
    lastEventAt: snapshot.lastEventAt,
    lastUserMessageAt: snapshot.lastUserMessageAt,
    lastAssistantMessageAt: snapshot.lastAssistantMessageAt,
    messageCount: snapshot.messageCount,
    activeMessageCount: snapshot.activeMessageCount,
    contextMode: snapshot.contextMode,
    activeFromSeq: snapshot.activeFromSeq,
    compactedThroughSeq: snapshot.compactedThroughSeq,
    contextTokenEstimate: snapshot.contextTokenEstimate,
    managerState,
    workState,
    ...(_options.includeActiveRuntime === true && runActivity.state === 'running' ? { activeRuntime: {
      tool: runActivity.run?.tool || activeRequest?.runtimeSelection?.tool,
      model: runActivity.run?.model || (!runActivity.run?.tool || runActivity.run.tool === activeRequest?.runtimeSelection?.tool
        ? activeRequest?.runtimeSelection?.model : null),
    } } : {}),
    activity: buildSessionActivity(meta, runtimeState, {
      runState: runActivity.state,
      run: runActivity.run,
      queuedCount,
      nativeQuestion,
    }),
  };
  if (_options.includeTransportSurfaces === false) return session;
  const connectors = await buildSessionConnectorSurface(session);
  const localBridge = await getSessionLocalBridgeSurface(session);
  return {
    ...session,
    ...(connectors ? { connectors } : {}),
    ...(localBridge ? { localBridge } : {}),
  };
}

async function enrichSessionMetaForClient(meta, options = {}) {
  if (!meta) return null;
  const enriched = await enrichSessionMeta(meta, options);
  const session = options.unprojected === true ? enriched : projectSessionPersonView(enriched, options.viewPersonId);
  if (options.includeQueuedMessages) {
    session.queuedMessages = getFollowUpQueue(meta).map(serializeQueuedFollowUp);
  }
  return session;
}

function broadcastSessionInvalidation(sessionId) {
  broadcastAll({ type: 'session_invalidated', sessionId });
}

function isPreparedForkContextCurrent(prepared, snapshot, contextHead) {
  if (!prepared) return false;

  const summary = typeof contextHead?.summary === 'string' ? contextHead.summary.trim() : '';
  const activeFromSeq = Number.isInteger(contextHead?.activeFromSeq) ? contextHead.activeFromSeq : 0;
  const expectedMode = summary ? 'summary' : 'history';

  return (prepared.mode || 'history') === expectedMode
    && (prepared.summary || '') === summary
    && (prepared.activeFromSeq || 0) === activeFromSeq
    && (prepared.preparedThroughSeq || 0) === (snapshot?.latestSeq || 0);
}

async function prepareForkContextSnapshot(sessionId, snapshot, contextHead) {
  const summary = typeof contextHead?.summary === 'string' ? contextHead.summary.trim() : '';
  const activeFromSeq = Number.isInteger(contextHead?.activeFromSeq) ? contextHead.activeFromSeq : 0;
  const preparedThroughSeq = snapshot?.latestSeq || 0;

  if (summary) {
    const recentEvents = preparedThroughSeq > activeFromSeq
      ? await loadHistory(sessionId, {
          fromSeq: Math.max(1, activeFromSeq + 1),
          toSeq: preparedThroughSeq,
          includeBodies: true,
        })
      : [];
    const continuationBody = prepareSessionContinuationBody(recentEvents);
    return {
      mode: 'summary',
      summary,
      continuationBody,
      activeFromSeq,
      preparedThroughSeq,
      contextUpdatedAt: contextHead?.updatedAt || null,
      updatedAt: nowIso(),
      source: contextHead?.source || 'context_head',
    };
  }

  if (preparedThroughSeq <= 0) {
    return null;
  }

  const priorHistory = await loadHistory(sessionId, {
    toSeq: preparedThroughSeq,
    includeBodies: true,
  });
  const continuationBody = prepareSessionContinuationBody(priorHistory);
  if (!continuationBody) {
    return null;
  }

  return {
    mode: 'history',
    summary: '',
    continuationBody,
    activeFromSeq: 0,
    preparedThroughSeq,
    contextUpdatedAt: null,
    updatedAt: nowIso(),
    source: 'history',
  };
}

async function getOrPrepareForkContext(sessionId, snapshot, contextHead) {
  const prepared = await getForkContext(sessionId);
  if (isPreparedForkContextCurrent(prepared, snapshot, contextHead)) {
    return prepared;
  }

  const next = await prepareForkContextSnapshot(sessionId, snapshot, contextHead);
  if (next) {
    await setForkContext(sessionId, next);
    return next;
  }

  await clearForkContext(sessionId);
  return null;
}

async function findResultAssetMessageForRun(sessionId, runId) {
  const events = await loadHistory(sessionId, { includeBodies: false });
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== 'message' || event.role !== 'assistant') continue;
    if (event?.source !== 'result_file_assets') continue;
    if (event?.resultRunId !== runId) continue;
    return event;
  }
  return null;
}

async function findAssistantAttachmentMessageForRun(sessionId, runId) {
  const events = await loadHistory(sessionId, { includeBodies: false });
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== 'message' || event.role !== 'assistant') continue;
    if (event?.runId !== runId) continue;
    if (getMessageAttachments(event).length === 0) continue;
    return event;
  }
  return null;
}

async function buildManagerTurnContextSlots(session, options = {}, partTimings = null) {
  if (options.internalOperation === RETRIEVAL_OPERATION) return [];
  const slots = [];
  slots.push(createModelContextSlot('execution_default', 'Default task execution',
    await readPromptAsset('system/execution-default.md')));
  slots.push(createModelContextSlot('surface_messages', 'Message visibility on RemoteLab surfaces',
    await readPromptAsset(options.messageReplyPolicy?.scope === 'person'
      ? 'system/surface-messages-configured.md' : !options.messageReplyPolicy && usesOctober7GroupMessaging(session)
      ? 'system/surface-messages-feishu-group-20261007.md' : 'system/surface-messages.md')));
  const optedIn = options.workboardEnabled === true || session?.workboardPilot === true
    && (!session.workboardOptInPersonId || session.workboardOptInPersonId === options.viewPersonId);
  const historyStart = performance.now();
  const taskContext = optedIn ? workboardContext(await loadHistory(session.id, { includeBodies: true, bodyTypes: ['message'] })) : null;
  if (partTimings && optedIn) partTimings.workboardHistory = Math.round(performance.now()-historyStart);
  if ((optedIn && options.workboardEnabled !== false && options.messageReplyPolicy?.checklist !== false) || taskContext?.activeTasks.length) {
    slots.push(createModelContextSlot('session_workboard', 'Visible checklist for this opt-in Session',
      (!options.messageReplyPolicy && usesOctober7GroupMessaging(session)
        ? WORKBOARD_INSTRUCTIONS.replace(' --progress-mode expanded|collapsed', '') : WORKBOARD_INSTRUCTIONS)
      + (options.workboardDraft ? '\nCode has published the supplied initial list. ' : '')
      + (options.workboardEnabled === false ? '\nThis turn is not opted in to create new task cards; only continue an existing task when requested. ' : '')));
    if (taskContext && (taskContext.activeTasks.length || taskContext.recentTasks.length)) {
      slots.push(createModelContextSlot('session_workboard_state', 'Task state (data, not a request to create a card)',
        JSON.stringify(taskContext)));
    }
  }
  const sourceRuntimePrompt = buildSourceRuntimePrompt({ ...session,
    antigravityAccount: antigravityAccountLabel(options.antigravityBindingRevision),
    sourceContext: normalizeSourceContext(options.sourceContext, Infinity) || session.sourceContext,
  });
  if (sourceRuntimePrompt) {
    slots.push(createModelContextSlot(
      'source_runtime',
      'Source/runtime instructions (backend-owned for this session source)',
      sourceRuntimePrompt,
    ));
  }
  if (shouldIncludeSessionSystemPrompt(session)) {
    slots.push(createModelContextSlot(
      'session_instructions',
      'Session instructions',
      session.systemPrompt,
    ));
  }
  const turnContext = await buildTurnContextHook(session, {
    partTimings, separateProjectContext: true,
    sourceContext: normalizeSourceContext(options.modelSourceContext ?? options.sourceContext, Infinity), requestId: options.requestId,
    pilotInputReplyContract: hasFeishuInputReplyContract({ options }),
    messageRoutingPolicy: options.messageRoutingPolicy, parallelWorkPolicy: options.parallelWorkPolicy,
    personId: options.viewPersonId, identityId: options.initiatedByIdentityId,
    query: options.memoryQuery || '',
    experimentInput: { baselineSourceContext: options.sourceContext, attachmentCount: options.preSavedAttachments?.length || 0,
      automated: Boolean(options.internalOperation || options.automationTitle || options.scheduleId || options.triggerId
        || options.workReference || options.recordUserMessage === false) },
    });
  slots.push(createModelContextSlot('project_memory', 'Current project background', turnContext.project));
  slots.push(createModelContextSlot('project_work_directory', 'Hidden project work directory', turnContext.directory));
  slots.push(createModelContextSlot('personal_memory_learning', 'Personal memory learning', turnContext.personalMemory));
  slots.push(createModelContextSlot('skill_extraction_trial', 'Personal Skill extraction pilot', turnContext.skillExtraction));
  slots.push(createModelContextSlot('parallel_work', 'Parallel work policy and current plans', turnContext.parallelWork));
  slots.push(createModelContextSlot('group_routing', 'Group routing policy and current state', turnContext.groupRouting));
  slots.push(createModelContextSlot('turn_context', 'Per-turn context', turnContext.text));
  if (options.requestId && (options.knowledgePilot
      || deliverySelfReviewEnabled(options))) {
    slots.push(createModelContextSlot('current_input', 'Current input address', JSON.stringify({ requestId: options.requestId })));
  }
  slots.push(createModelContextSlot('organization_knowledge', 'Organization knowledge on demand',
    knowledgePilotPrompt(options.knowledgePilot)));
  if (options.messageReplyPolicy) slots.push(createModelContextSlot('message_reply_mode',
    'Confirmed message reply choices for this accepted request', messageReplyPrompt(options.messageReplyPolicy)));
  const reviewPolicy = options.groupDeliverySelfReviewPolicy || options.messageReplyPolicy;
  const review = deliverySelfReviewEnabled(options) && deliverySelfReviewPrompt(reviewPolicy,
    { ...options, personId: options.viewPersonId, identityId: options.initiatedByIdentityId });
  if (review) slots.push(createModelContextSlot('delivery_self_review', 'Delivery self-review',
    review + '\n' + featureObservationPrompt(options.featureObservation, null, true,
      { reviewVersion: reviewPolicy.deliverySelfReview?.version })));
  const startCheck = strictStartCheckPrompt(options.messageReplyPolicy, { personId: options.viewPersonId,
    identityId: options.initiatedByIdentityId });
  if (startCheck) slots.push(createModelContextSlot('strict_start_check', '开工严格检查 (personal trial)', startCheck));
  const startProvenance = strictStartCheckProvenance(options.messageReplyPolicy, {
    personId: options.viewPersonId, identityId: options.initiatedByIdentityId,
  });
  if (startProvenance) slots.push(createModelContextSlot('strict_start_origin',
    'Current work-start provenance', startProvenance));
  const trialPrompt = inflightTrialPrompt(options);
  if (trialPrompt) {
    slots.push(createModelContextSlot('inflight_trial', 'Personal in-flight input tools', trialPrompt));
    slots.push(createModelContextSlot('inflight_trial_input', 'Current trial input address', JSON.stringify({ requestId: options.requestId })));
  }
  return slots.filter(Boolean);
}

function resolveResumeState(toolId, session, options = {}, runtimeFamily = '') {
  if (options.freshThread === true) {
    return {
      hasResume: false,
      claudeSessionId: null,
      codexThreadId: null,
      antigravityConversationId: null,
    };
  }

  const tool = typeof toolId === 'string' ? toolId.trim() : '';
  if (tool === PERSONAL_ANTIGRAVITY_TOOL) {
    return { hasResume: false, claudeSessionId: null, codexThreadId: null, antigravityConversationId: null };
  }
  const family = typeof runtimeFamily === 'string' && runtimeFamily.trim()
    ? runtimeFamily.trim()
    : (typeof options.runtimeFamily === 'string' ? options.runtimeFamily.trim() : '');
  if (tool === 'claude' || family === 'claude-stream-json') {
    const claudeSessionId = session?.claudeSessionId || null;
    return {
      hasResume: !!claudeSessionId,
      claudeSessionId,
      codexThreadId: null,
      antigravityConversationId: null,
    };
  }

  if (tool === 'codex' || family === 'codex-json') {
    const codexThreadId = session?.codexThreadId || null;
    return {
      hasResume: !!codexThreadId,
      claudeSessionId: null,
      codexThreadId,
      antigravityConversationId: null,
    };
  }

  if (tool === 'antigravity' || family === 'antigravity-stream-json') {
    const canResume = tool !== 'antigravity' || (session?.antigravityBindingRevision || '') === (options.antigravityBindingRevision || '');
    const antigravityConversationId = canResume ? session?.[antigravityResumeField(tool)] || null : null;
    return {
      hasResume: !!antigravityConversationId,
      claudeSessionId: null,
      codexThreadId: null,
      antigravityConversationId,
    };
  }

  return {
    hasResume: false,
    claudeSessionId: null,
    codexThreadId: null,
    antigravityConversationId: null,
  };
}

function wrapPrivatePromptBlock(text) {
  const normalized = typeof text === 'string' ? text.trim() : '';
  if (!normalized) return '';
  return ['<private>', normalized, '</private>'].join('\n');
}

function shouldPersistManagerTurnContext() {
  return !IS_GUEST_INSTANCE;
}

async function buildPromptPackage(sessionId, session, text, previousTool, effectiveTool, snapshot = null, options = {}, preparedTurnContext = null) {
  const toolDefinition = await getToolDefinitionAsync(effectiveTool);
  const promptMode = toolDefinition?.promptMode === 'bare-user' || options.internalOperation === RETRIEVAL_OPERATION
    ? 'bare-user'
    : 'default';
  const flattenPrompt = toolDefinition?.flattenPrompt === true;
  const currentSnapshot = snapshot || await getHistorySnapshot(sessionId);
  const resumeState = resolveResumeState(effectiveTool, session, options, toolDefinition?.runtimeFamily || '');
  const hasResume = toolDefinition?.runtimeFamily === 'pi-json'
    ? options.freshThread !== true
      && previousTool === effectiveTool
      && (currentSnapshot.userMessageCount || 0) > 0
    : resumeState.hasResume;
  let continuationContext = '';
  const modelContextSlots = [];

  if (!hasResume && options.groupHandoff && !options.internalOperation) {
    continuationContext = options.groupHandoff;
  } else if (!hasResume && options.skipSessionContinuation !== true) {
    const contextHead = await getContextHead(sessionId);
    const prepared = await getOrPrepareForkContext(
      sessionId,
      currentSnapshot,
      contextHead,
    );
    const workState = buildSessionWorkState(session, {
      contextHead,
      forkContext: prepared,
    });
    continuationContext = buildPreparedContinuationPromptFromWorkState(workState, previousTool, effectiveTool);
  } else if (hasResume && promptMode === 'default' && !options.internalOperation
      && options.skipSessionContinuation !== true && toolDefinition?.runtimeFamily) {
    const messages = await interveningMessages(sessionId, toolDefinition.runtimeFamily,
      currentSnapshot.latestSeq, async event => {
        const input = await requests.byRequest(sessionId, event.requestId);
        return input?.nativeDispatchRunId === event.steeredInto && input.nativeReceipt?.accepted === true;
      });
    const body = prepareSessionContinuationBody(messages.map(event => event.role === 'assistant'
      ? { ...event, content: stripHiddenBlocks(event.content) } : event));
    if (body) continuationContext = 'Recent conversation on other Harnesses in this Session. '
      + 'Historical context only. Check existing results before repeating an action.\n\n' + body;
  }

  let actualText = text;
  if (promptMode === 'default') {
    // Assemble once: the delivered prompt and inspection snapshot must agree.
    const turnSlots = Array.isArray(preparedTurnContext) ? preparedTurnContext
      : await buildManagerTurnContextSlots(session, options);
    const managerTurnContext = typeof preparedTurnContext === 'string' ? preparedTurnContext
      : renderModelContextSlots(turnSlots);
    const turnPrefix = wrapPrivatePromptBlock(managerTurnContext);
    const turnSections = [];

    if (continuationContext) {
      turnSections.push(continuationContext);
      if (turnPrefix) turnSections.push(turnPrefix);
      turnSections.push(`Current user message:\n${text}`);
    } else {
      if (turnPrefix) turnSections.push(turnPrefix);
      turnSections.push(`${hasResume ? 'Current user message' : 'User message'}:\n${text}`);
    }

    actualText = turnSections.join('\n\n---\n\n');

    if (!hasResume) {
      const isDelegatedChild = typeof session.delegationDepth === 'number' && session.delegationDepth > 0;
      const systemContext = await buildSystemContext({
        sessionId,
        ...(isDelegatedChild || options.directExecution ? { includeSessionSpawn: false } : {}),
      });
      modelContextSlots.push(createModelContextSlot(
        'remotelab_startup',
        'RemoteLab startup context',
        systemContext,
        { delivery: 'fresh-provider' },
      ));
      actualText = `${systemContext}\n\n---\n\n${actualText}`;
    }
    if (continuationContext) {
      modelContextSlots.push(createModelContextSlot(
        'continuation',
        'Continuation context',
        continuationContext,
        { delivery: hasResume ? 'turn' : 'fresh-provider' },
      ));
    }
    modelContextSlots.push(...turnSlots);
  } else if (flattenPrompt) {
    const flatMessage = actualText.replace(/\s+/g, ' ').trim();
    if (continuationContext) {
      actualText = `${continuationContext}\n\n---\n\n${flatMessage}`;
    } else {
      actualText = flatMessage;
    }
  }

  const developerInstructions = typeof options.developerInstructions === 'string'
    ? options.developerInstructions.trim()
    : '';
  if (developerInstructions) {
    modelContextSlots.unshift(createModelContextSlot(
      'remotelab_developer_instructions',
      'Developer instructions supplied by RemoteLab',
      developerInstructions,
      { delivery: 'developer' },
    ));
  }
  const systemPrefix = typeof options.systemPrefix === 'string' ? options.systemPrefix : '';
  if (systemPrefix) {
    modelContextSlots.unshift(createModelContextSlot(
      'remotelab_system_prefix',
      'System prefix supplied by RemoteLab',
      systemPrefix,
      { delivery: 'prompt-prefix' },
    ));
  }

  if (options.workDecisionContext) actualText = options.workDecisionContext + '\n\n' + actualText;
  if (flattenPrompt && promptMode === 'default') {
    actualText = actualText.replace(/\s+/g, ' ').trim();
  }

  return {
    prompt: actualText,
    modelContext: renderModelContextSlots(modelContextSlots),
    modelContextSlots: describeModelContextSlots(modelContextSlots),
  };
}

export async function buildPrompt(sessionId, session, text, previousTool, effectiveTool, snapshot = null, options = {}, preparedTurnContext = null) {
  return (await buildPromptPackage(
    sessionId,
    session,
    text,
    previousTool,
    effectiveTool,
    snapshot,
    options,
    preparedTurnContext,
  )).prompt;
}

function normalizeRunEvents(run, events) {
  return (events || []).map((event) => ({
    ...event,
    runId: run.id,
    ...(run.requestId ? { requestId: run.requestId } : {}),
    ...(run.responseId ? { responseId: run.responseId } : {}),
  }));
}

function failureDeliveryText(record, error) {
  const account = record.options.feishuConnectorAuthenticated
    ? antigravityAccountLabel(record.options.antigravityBindingRevision) : '';
  const task = record.options.triggerId ? '定时任务' : '任务';
  return account ? `Antigravity（${account}）执行失败：${error}` : `${task}执行失败：${error}`;
}

async function commitRequestResult(sessionId, run, manifest, normalizedEvents) {
  let record = await requests.byRunId(run.id);
  if (!record || record.result) return;
  if (record.options?.sourceContext?.feishuProactivity && run.startedAt && !record.feishuRunnerStartedAt) {
    record = await requests.mutate(record.key, current => ({ ...current, feishuRunnerStartedAt: run.startedAt }));
  }
  if (manifest.tool === 'agy-us') {
    // This remote text client has no local artifacts or connector controls.
    // Its final response belongs only to the immutable origin of this request.
    const final = run.state === 'completed' ? await findLatestAssistantMessageForRun(sessionId, run.id) : null;
    const state = run.state === 'completed' && !final?.content ? 'failed' : run.state;
    const error = state === 'completed' ? null : run.failureReason || (state === 'cancelled' ? '任务已取消。' : 'US Antigravity 未返回完整答复。');
    const payload = { text: error || final.content, attachments: [] };
    const plan = !record.options.suppressSourceDelivery && normalizeSourceDeliveryPlan(record.deliveryPlan || record.options.sourceDelivery);
    await requests.settle(record.key, { state, payload, error }, plan?.connector === 'feishu'
      ? [{ ...plan, kind: 'content', surfaceKind: 'final', literalText: true, text: payload.text }] : []);
    return;
  }
  if (hasFeishuInputReplyContract(record)) record = await recoverPilotReplies(record);
  if (run.state === 'completed') await maybePublishRunResultAssets(sessionId, run, manifest, normalizedEvents);
  const history = await loadHistory(sessionId, { includeBodies: true });
  const session = await findSessionMeta(sessionId);
  const runHistory = collectReplyPublicationHistory(history, run);
  record = await publishNativeFeishuResponses(record, runHistory, run, { session, fullHistory: history,
    prepareFinal: event => prepareNativeFinalFiles(record, event, { run, manifest }),
  });
  const plan = normalizeSourceDeliveryPlan(record.deliveryPlan || record.options.sourceDelivery);
  const payload = await appendFeatureReviewStatus(buildReplyPublicationPayload(runHistory, run, {
    session, fullHistory: history,
    // Recovery of an interactive Feishu reply never synthesizes a footer.
    includeSessionEntry: !usesFeishuChatEntry(session, plan, record.options)
      && !record.deliveries.some(delivery => delivery.kind === 'session_entry' || delivery.sessionEntryIncluded),
  }), record);
  if (run.state === 'completed' && record.options.sourceContext?.feishuParticipation === 'ambient') {
    const notice = buildFeishuAmbientIncompleteWorkNotice(runHistory, payload, session);
    if (notice) {
      payload.text = notice;
      delete payload.reaction;
    }
  }
  const feishuOutcomeRequired = record.options.sourceContext?.feishuOutcomeRequired === true;
  const pilotPassive = record.options?.sourceContext?.feishuProactivity?.direct === false;
  const deliveryPlan = pilotPassive || record.options?.suppressSourceDelivery || record.routingHandoff
    ? null : resolveAmbientFeishuReplyPlan(record, plan, runHistory)
      || (run.state !== 'completed' || (!payload.text && !payload.attachments?.length) ? plan : null);
  const ambientUnaddressed = record.options.sourceContext?.feishuParticipation === 'ambient'
    && record.options.sourceContext?.feishuExplicitMention !== true;
  const ambientWorkStarted = runHistory.some(event => event?.type === 'tool_use' && event.role === 'assistant');
  const publishedMessageIds = [...(record.streamedFinalReplyIds || []), ...(record.streamedSurfaceMessageIds || [])];
  const pendingPayload = publishedMessageIds.length
    ? await appendFeatureReviewStatus(buildReplyPublicationPayload(excludePublishedFinalReplies(runHistory, publishedMessageIds), run, {
        session, fullHistory: history, includeSessionEntry: false,
      }), record)
    : payload;
  const responseError = Object.keys(record.responseDecisionErrors || {}).length
    ? '答复已生成，但回复决定中的消息对应关系或字段无效。正文已保留，尚未完成投递。' : '';
  const uncoveredRoot = record.responseDecisionMessageIds?.length && !record.mainlineReply && !record.routingHandoff
    && !record.deliveries.some(isFinalAnswerDelivery);
  const decisionFailure = responseError || ((uncoveredRoot || (pilotPassive && run.state === 'completed' && !record.mainlineReply))
    ? pilotInputResult(record, run).error : '');
  const deliveryPayload = decisionFailure ? { text: responseError, attachments: [] }
    : run.state === 'completed' ? pendingPayload : {
    text: run.state === 'cancelled' ? '任务已取消。'
      : failureDeliveryText(record, run.failureReason || run.state),
    attachments: [],
  };
  const missingPlacement = !pilotPassive && !deliveryPlan && plan && !record.options?.suppressSourceDelivery && !record.routingHandoff
    && run.state === 'completed' && Boolean(payload.text || payload.attachments?.length);
  const placementError = '回复已生成，但未明确选择发送位置。正文已保留在会话中，未发送到群主线。';
  const ownResult = decisionFailure ? { state: 'failed', payload, error: decisionFailure }
    : missingPlacement ? { state: 'failed', payload, error: placementError }
    : hasFeishuInputReplyContract(record) && (record.mainlineReply || record.routingHandoff?.state === 'submitted')
    ? pilotInputResult(record, run) : { state: run.state, payload, error: run.failureReason || null };
  await requests.settle(record.key, ownResult,
    annotateTerminalReplyDeliveries(buildReplyDeliveries(run.state !== 'completed' && ambientUnaddressed && !ambientWorkStarted
      && !feishuOutcomeRequired
      ? null : missingPlacement ? plan : deliveryPlan,
      missingPlacement ? { text: placementError, attachments: [] } : deliveryPayload,
      { running: false, automationTitle: record.options.automationTitle, requireFeishuOutcome: feishuOutcomeRequired
        && (!record.streamedFinalReplyIds?.length || run.state !== 'completed'
          || !!deliveryPayload.text || !!deliveryPayload.attachments?.length) }), run.state === 'completed' && !missingPlacement && !decisionFailure ? pendingPayload : null)
      .map(part => ({ ...part, triggerId: record.options.triggerId || '', scheduleId: record.options.scheduleId || '', occurrenceId: record.options.occurrenceId || '' })));
}

function observeFeishuUnassignedReply(record) {
  void observeRecentError('run-result', { operation: record.key, attempt: 'feishu-unassigned-reply',
    error: new Error(FEISHU_REPLY_UNASSIGNED), sessionId: record.sessionId });
}

// Several user inputs can be consumed by one native turn. Each keeps its own
// response address, while the resulting conversation reply is published once.
async function settleNativeRequest(record, run) {
  if (!run || !isTerminalRunState(run.state)) return;
  const root = await requests.byRunId(run.id);
  if (!root?.result) return;
  record = await requests.get(record.key) || record;
  const ownPlan = record.options?.suppressSourceDelivery || record.routingHandoff ? null
    : normalizeSourceDeliveryPlan(record.deliveryPlan || record.options.sourceDelivery);
  if (hasFeishuInputReplyContract(record) && !record.options?.nativeQuestionId) {
    const result = pilotInputResult(record, run);
    await requests.settle(record.key, result, record.mainlineReply || record.routingHandoff?.state === 'submitted'
      ? [] : buildReplyDeliveries(ownPlan, result.payload, { running: false }));
    if (run.state === 'completed' && result.state === 'failed' && ownPlan?.connector === 'feishu') observeFeishuUnassignedReply(record);
    await requests.mutate(record.key, current => ({ ...current, releasedAt: current.releasedAt || nowIso(), postCompletionPending: true }));
    await requestRuntime.refresh(record.key);
    await requests.archiveFinished(record.key);
    return;
  }
  const rootPlan = normalizeSourceDeliveryPlan(root.deliveryPlan || root.options.sourceDelivery);
  const destination = plan => {
    if (!plan) return '';
    const t = plan.target;
    const thread = plan.connector === 'feishu' && shouldReplyInFeishuThread(t)
      ? t.rootId || buildFeishuTopicId(t) || t.messageId : '';
    return JSON.stringify([plan.connector, plan.sourceRouteId,
      t.chatId || t.commentId || t.peerUserId || t.to,
      t.commentId || thread, t.accountId || '']);
  };
  const ownDestination = destination(ownPlan);
  // A newer message anchor or a learned root/thread alias does not create a
  // second conversation. Compare transport identity, not entire snapshots.
  const sharedConversation = sameConversation(rootPlan, ownPlan);
  const ownPayload = root.result.state === 'completed'
    ? await appendFeatureReviewStatus(clearFeatureReviewStatus(root.result.payload), record) : root.result.payload;
  if (ownPlan && !sharedConversation && ownDestination !== destination(rootPlan)) {
    const payload = root.result.state === 'completed' ? ownPayload
      : { text: root.result.state === 'cancelled' ? '任务已取消。' : failureDeliveryText(root, root.result.error || root.result.state), attachments: [] };
    // The model selected a reaction for the root input only. A native turn may
    // fan the same text out to another destination, but must not react to a
    // different inbound message on that model decision.
    const destinationPayload = { ...payload, reaction: undefined };
    // Reserve each destination and its deliveries in the same durable commit.
    // The root owns publication even if an input receipt arrives after finalization.
    await requests.mutate(root.key, current => {
      const reserved = current.nativeReplyDestinations || [];
      // Failed and cancelled Runs may have no provider final to annotate.
      // Their reserved native deliveries still own that conversation's reply.
      if (reserved.includes(ownDestination)
          || current.deliveries.some(part => (part.surfaceKind === 'final'
            || reserved.includes(destination(part))) && sameConversation(part, ownPlan))) return current;
      return { ...current, nativeReplyDestinations: [...(current.nativeReplyDestinations || []), ownDestination],
        deliveries: appendDeliveries(current, annotateTerminalReplyDeliveries(buildReplyDeliveries(ownPlan, destinationPayload, {
          running: false, automationTitle: root.options.automationTitle,
        }), root.result.payload)) };
    });
    await requestRuntime.refresh(root.key);
  }
  const outcomeRequired = record.options.sourceContext?.feishuOutcomeRequired === true;
  await requests.settle(record.key, { ...root.result, payload:ownPayload, executionRunId: run.id },
    outcomeRequired ? buildReplyDeliveries(ownPlan, { text: '' }, { requireFeishuOutcome: true }) : []);
  await requests.mutate(record.key, current => ({ ...current, releasedAt: current.releasedAt || nowIso(), postCompletionPending: true }));
  await requestRuntime.refresh(record.key);
  await requests.archiveFinished(record.key);
}

async function finalizeDetachedRun(sessionId, run, manifest, fullNormalizedEvents = []) {
  let historyChanged = false;
  let sessionChanged = false;
  const runtimeState = sessionRuntimeStateById.get(sessionId);
  const directCompaction = manifest?.internalOperation === 'context_compaction';
  const workerCompaction = manifest?.internalOperation === 'context_compaction_worker';
  const compacting = directCompaction || workerCompaction;
  const compactionTargetSessionId = typeof manifest?.compactionTargetSessionId === 'string'
    ? manifest.compactionTargetSessionId
    : '';

  // Provider retries and terminal failure share the owning run, so a single
  // request retried by the provider cannot, on its own, open a repair item.
  let retryObservation = 0;
  for (const event of fullNormalizedEvents) {
    if (event.type !== 'status' || !event.providerError || !event.willRetry) continue;
    const provider = event.providerError;
    await observeRecentError('run-result', { operation: run.id, attempt: `retry:${++retryObservation}`,
      error: { message: provider.message, code: provider.code || provider.codexErrorInfo }, sessionId, reference: run.id });
  }
  if (run.state === 'failed') await observeRecentError('run-result', { operation: run.id, attempt: 'terminal',
    error: run.failureReason || run.result?.error, at: run.completedAt || run.result?.completedAt || Date.now(),
    sessionId, reference: run.id });

  if (run.state === 'cancelled') {
    const event = {
      ...statusEvent('cancelled'),
      runId: run.id,
      ...(run.requestId ? { requestId: run.requestId } : {}),
    };
    await appendEvent(sessionId, event);
    historyChanged = true;
  } else if (run.state === 'failed' && run.failureReason) {
    const event = {
      ...statusEvent(`error: ${run.failureReason}`),
      runId: run.id,
      ...(run.requestId ? { requestId: run.requestId } : {}),
    };
    await appendEvent(sessionId, event);
    historyChanged = true;
  }

  if (compacting) {
    const targetRuntimeState = workerCompaction && compactionTargetSessionId
      ? sessionRuntimeStateById.get(compactionTargetSessionId)
      : runtimeState;
    if (targetRuntimeState) {
      targetRuntimeState.pendingCompact = false;
    }
    if (runtimeState && runtimeState !== targetRuntimeState) {
      runtimeState.pendingCompact = false;
    }

    if (workerCompaction && compactionTargetSessionId) {
      if (run.state === 'completed') {
        if (await applyCompactionWorkerResult(compactionTargetSessionId, run, manifest, getCompactionServices())) {
          historyChanged = true;
          sessionChanged = true;
        }
      } else if (run.state === 'failed' && run.failureReason) {
        await appendEvent(compactionTargetSessionId, statusEvent(`error: auto compress failed: ${run.failureReason}`));
        historyChanged = true;
      } else if (run.state === 'cancelled') {
        await appendEvent(compactionTargetSessionId, statusEvent('Auto Compress cancelled'));
        historyChanged = true;
      }
    } else if (directCompaction && run.state === 'completed') {
      const workerEvent = await findLatestAssistantMessageForRun(sessionId, run.id);
      const summary = extractTaggedBlock(workerEvent?.content || '', 'summary');
      if (summary) {
        const compactEvent = await appendEvent(sessionId, statusEvent('Context compacted — next message will resume from summary'));
        await setContextHead(sessionId, {
          mode: 'summary',
          summary,
          activeFromSeq: compactEvent.seq,
          compactedThroughSeq: compactEvent.seq,
          inputTokens: run.contextInputTokens || null,
          updatedAt: nowIso(),
          source: 'context_compaction',
        });
        const cleared = await clearPersistedResumeIds(sessionId);
        sessionChanged = sessionChanged || cleared;
        historyChanged = true;
      }
    }
  }

  await commitRequestResult(sessionId, run, manifest, fullNormalizedEvents);

  const finalizedMeta = await mutateSessionMeta(sessionId, (session) => {
    let changed = false;
    if (run.tool === 'codex' && (!session.activeRunId || session.activeRunId === run.id)) {
      if (manifest.groupContextPolicy && run.state === 'completed') {
        session.groupCodexHead = run.id;
        changed = true;
      } else if (session.groupCodexHead) {
        delete session.groupCodexHead;
        changed = true;
      }
    }
    if (session.activeRunId === run.id) {
      delete session.activeRunId;
      changed = true;
    }
    if (!compacting && run.state === 'completed') {
      if (run.claudeSessionId && session.claudeSessionId !== run.claudeSessionId) {
        session.claudeSessionId = run.claudeSessionId;
        changed = true;
      }
      if (run.codexThreadId && session.codexThreadId !== run.codexThreadId) {
        session.codexThreadId = run.codexThreadId;
        changed = true;
      }
      if (applyAntigravityResume(session, run.tool, run.antigravityConversationId, manifest.antigravityBindingRevision)) changed = true;
    }
    if (changed) {
      session.updatedAt = nowIso();
    }
    return changed;
  });
  sessionChanged = sessionChanged || finalizedMeta.changed;

  appendFinalizedRunUsageLedger(finalizedMeta.meta, run, manifest, fullNormalizedEvents, sessionId);

  const finalizedRun = await updateRun(run.id, (current) => ({
    ...current,
    finalizedAt: current.finalizedAt || nowIso(),
  })) || run;

  reconcileAutomationHook(finalizedRun, manifest, { updateRun });

  preparedInProcess.delete(run.id);
  const completedRequest = await requests.byRunId(run.id);
  if (completedRequest) {
    await requests.mutate(completedRequest.key, current => ({ ...current, releasedAt: current.releasedAt || nowIso() }));
    await requestRuntime.refresh(completedRequest.key);
    await requests.archiveFinished(completedRequest.key);
  }

  if (compacting) {
    if (workerCompaction && compactionTargetSessionId) {
      const targetSession = await getSession(compactionTargetSessionId);
      if (getSessionQueueCount(targetSession) > 0) {
        scheduleQueuedFollowUpDispatch(compactionTargetSessionId);
      }
      broadcastSessionInvalidation(compactionTargetSessionId);
    } else if (getFollowUpQueueCount(finalizedMeta.meta) > 0) {
      scheduleQueuedFollowUpDispatch(sessionId);
    }
    broadcastSessionInvalidation(sessionId);
    return { historyChanged, sessionChanged };
  }
  if (finalizedRun.state === 'completed') {
    historyChanged = await maybePublishRunResultAssets(sessionId, finalizedRun, manifest, fullNormalizedEvents)
      || historyChanged;
  }

  scheduleDetachedRunPostFinalization(sessionId, finalizedRun, manifest, fullNormalizedEvents);
  groupIdle.afterRun(finalizedMeta.meta, finalizedRun, manifest);
  scheduleQueuedFollowUpDispatch(sessionId);

  return { historyChanged, sessionChanged };
}

function appendFinalizedRunUsageLedger(session, run, manifest, fullNormalizedEvents = [], sessionId = '') {
  const latestUsageEvent = [...fullNormalizedEvents]
    .reverse()
    .find((event) => event?.type === 'usage');
  if (!session || !latestUsageEvent) {
    return false;
  }
  try {
    const usageRecord = buildUsageLedgerRecord({
      session,
      run,
      usageEvent: latestUsageEvent,
      manifest,
    });
    if (!usageRecord) {
      return false;
    }
    appendUsageLedgerRecord(usageRecord);
    return true;
  } catch (error) {
    console.error(`[usage-ledger] Failed to append run usage for ${sessionId?.slice(0, 8)}: ${error.message}`);
    return false;
  }
}

function scheduleDetachedRunPostFinalization(sessionId, finalizedRun, manifest, fullNormalizedEvents = []) {
  if (!finalizedRun?.id) {
    return null;
  }
  const existing = runPostFinalizePromises.get(finalizedRun.id);
  if (existing) {
    return existing;
  }
  // Optional cooperation effects cannot hold the execution scheduler.
  // Each effect persists and retries its own completion receipt.
  const promise = runDetachedRunPostFinalizationEffects(sessionId, finalizedRun, manifest, fullNormalizedEvents)
    .catch((error) => {
      console.error(`[runs] post-finalization effects failed for ${sessionId?.slice(0, 8)}: ${error.message}`);
    })
    .finally(() => {
      if (runPostFinalizePromises.get(finalizedRun.id) === promise) {
        runPostFinalizePromises.delete(finalizedRun.id);
      }
      broadcastSessionInvalidation(sessionId);
    });
  runPostFinalizePromises.set(finalizedRun.id, promise);
  return promise;
}

const completeRequestEffects = createRequestCompletion({ store: requests });

function requestCooperationEffects(record, run) {
  return {
    workOutcome: () => recordWorkOutcome(record.sessionId, record, run),
    groupSync: () => completeGroupSync(record, run),
    deliveryReview: () => completeDeliveryReview(record),
    executionPlan: () => completeExecutionPlan(record, run),
    ...(record.options?.codexExecution || record.codexExecutions?.length
      ? { codexExecution: () => completeCodexExecution(record, {
        store: requests, runFor: getRun, sessionFor: findSessionMeta, submit: submitHttpMessage,
        active: id => requestRuntime.active(id), lastTurn: id => readLastTurnEvents(id, { includeBodies:false }),
      }) } : {}),
    ...(record.options?.contextRetrieval || record.contextRetrievals?.length
      ? { contextRetrieval: () => completeAsyncContextRetrieval(record) } : {}),
  };
}

async function runDetachedRunPostFinalizationEffects(sessionId, finalizedRun, manifest) {
  const record = await requests.byRunId(finalizedRun.id);
  const session = await findSessionMeta(sessionId);
  if (!record || !session) return;
  await completeRequestEffects(record, {
    ...requestCooperationEffects(record, finalizedRun),
    sessionCompletion: () => runSessionTurnCompletionEffects(sessionId, session, finalizedRun, manifest),
    memoryWriteback: () => scheduleDetachedRunMemoryWriteback(sessionId, session, finalizedRun, manifest),
  }, { wait: false });
  await requestRuntime.refresh(record.key);
}


async function scheduleDetachedRunMemoryWriteback(sessionId, session, finalizedRun, manifest) {
  if (manifest?.internalOperation || isInternalSession(session)
      || (finalizedRun.tool || session.tool) === PERSONAL_ANTIGRAVITY_TOOL) {
    return false;
  }
  // The completion system is already detached. Return the real promise so its
  // durable done/retry receipt follows learning, not merely process launch.
    try {
      const { userMessage, assistantTurnText, turnEvents } = await loadCompletedTurnContext(
        sessionId, finalizedRun.id, { loadSessionHistory: loadHistory, includePriorContext: false },
      );
      const request = await loadTurnSourceRequest(sessionId, userMessage, {
        getRequest: (id, requestId) => requests.get(requestKey(id, requestId)),
      });
      // Group feeds remain excluded unless this exact human sender opted into
      // conversational personal memory. Never learn for the feed owner or bots.
      if (session?.groupFeed === true && !await mayReviewGroupPersonalMemory(request?.options)) return;
      const result = await maybeRunMemoryWriteback({
        sessionId,
        session,
        run: finalizedRun,
        userMessage: userMessage?.content || '',
        sourceEventSeq: userMessage?.seq,
        assistantTurnText,
        turnEvents,
        personId: request?.options?.viewPersonId,
        identityId: request?.options?.initiatedByIdentityId,
        sourceContext: request?.options?.sourceContext,
        runPrompt: (prompt) => runDetachedAssistantPrompt({
          ...session,
          id: sessionId,
          ...memoryReviewRuntimeSelection(finalizedRun.tool || session.tool),
        }, prompt, {
          usageTracking: {
            operation: 'memory_writeback_review',
          },
        }),
      });
      if (result?.attempted || result?.promotedCount > 0 || result?.rejected?.length > 0 || result?.error) {
        const paths = Array.isArray(result.promotedFiles)
          ? result.promotedFiles.map((filePath) => displayPromptPath(filePath)).filter(Boolean)
          : [];
        await appendEvent(sessionId, contextOperationEvent({
          operation: 'write_memory',
          phase: result.promotedCount > 0 ? 'applied' : result.error || result.rejected?.length ? 'rejected' : 'completed',
          trigger: 'automatic',
          title: result.promotedCount > 0 ? 'Memory entries saved' : 'Memory update not applied',
          summary: `RemoteLab updated ${result.promotedCount} memory entry(s). Entry status and execution evidence remain separate from retrieval or behavioral success.`,
          reason: paths.length > 0 ? `Updated: ${paths.join(', ')}` : '',
          learningOwnerPersonId: request?.options?.viewPersonId,
          learningSourceEventSeq: userMessage?.seq,
          requestId: request?.requestId,
          runId: finalizedRun.id,
          learningResults: result.results || [],
          rejectedLearningUpdates: result.rejected || [],
          ...(result.error ? { memoryLearningError: result.error } : {}),
        }));
      }
      assertMemoryWritebackCompleted(result);
    } catch (error) {
      console.error(`[memory-writeback] Async writeback failed for ${sessionId?.slice(0, 8)}: ${error.message}`);
      throw error;
    }
  return true;
}

async function syncDetachedRun(sessionId, runId) {
  // Same-run dedup is for fast exactly-once reconciliation only.
  if (!runId) return null;
  if (runSyncPromises.has(runId)) {
    return runSyncPromises.get(runId);
  }
  const promise = (async () => syncDetachedRunUnlocked(sessionId, runId))()
    .finally(() => {
      if (runSyncPromises.get(runId) === promise) {
        runSyncPromises.delete(runId);
      }
    });
  runSyncPromises.set(runId, promise);
  return promise;
}

export async function startDetachedRunObservers() {
  await ensureRequestSchema(CONFIG_DIR);
  await requestRuntime.recover({ wait: false });
  await groupIdle.start().catch(groupIdle.report);
  await recoverWorkKickoffs();
  await recoverExecutionPlans();
  await recoverAutomationHooks({ getRun, getManifest: getRunManifest, observe: observeDetachedRun, updateRun });
  deliveryIssueObserver.start();
}

export async function listSessions({
  includeArchived = true,
  sourceId = '',
  includeQueuedMessages = false,
  viewPersonId = DEFAULT_PERSON_ID,
} = {}) {
  const metas = await loadSessionsMeta();
  const normalizedSourceId = normalizeSessionSourceId(sourceId);
  const filtered = metas
    .filter((meta) => shouldExposeSession(meta))
    .filter((meta) => includeArchived || !meta.archived)
    .filter((meta) => !normalizedSourceId || resolveSessionSourceId(meta) === normalizedSourceId)
    .sort((a, b) => {
      const sidebarOrderA = normalizeSessionSidebarOrder(getSessionPersonView(a, viewPersonId).sidebarOrder);
      const sidebarOrderB = normalizeSessionSidebarOrder(getSessionPersonView(b, viewPersonId).sidebarOrder);
      if (sidebarOrderA && sidebarOrderB && sidebarOrderA !== sidebarOrderB) {
        return sidebarOrderA - sidebarOrderB;
      }
      return getSessionPinSortRank(b) - getSessionPinSortRank(a)
        || getSessionSortTime(b) - getSessionSortTime(a);
    });
  const issueCounts = new Map();
  for (const issue of await listSourceDeliveryIssues()) {
    issueCounts.set(issue.sessionId, (issueCounts.get(issue.sessionId) || 0) + 1);
  }
  return Promise.all(filtered.map(async (meta) => ({
    ...await enrichSessionMetaForClient(meta, { includeQueuedMessages, viewPersonId }),
    deliveryIssueCount: issueCounts.get(meta.id) || 0,
  })));
}

export async function listSessionsForSidebar() {
  const metas = (await loadSessionsMeta()).filter(shouldExposeSession);
  const issueCounts = new Map();
  for (const issue of await listSourceDeliveryIssues()) {
    issueCounts.set(issue.sessionId, (issueCounts.get(issue.sessionId) || 0) + 1);
  }
  const rows = [];
  // Avoid queuing thousands of concurrent fs operations on cold startup.
  for (let offset = 0; offset < metas.length; offset += 16) {
    rows.push(...await Promise.all(metas.slice(offset, offset + 16).map(async meta => ({
      ...await enrichSessionMeta(meta), deliveryIssueCount: issueCounts.get(meta.id) || 0,
    }))));
  }
  return rows;
}

export async function getSession(id, options = {}) {
  const meta = await findSessionMeta(id);
  if (!meta) return null;
  if (options.forList === true && !shouldExposeSession(meta)) return null;
  const session = await enrichSessionMetaForClient(meta, options);
  if (options.includeTransportSurfaces === false) return session;
  const deliveryIssues = await listSourceDeliveryIssues({ sessionId: id });
  return { ...session, deliveryIssues, deliveryIssueCount: deliveryIssues.length };
}

// Resource checks need run/queue/compaction state, not histories, connector
// surfaces, titles, prompts or sidebar enrichment. Include archived active work.
async function sessionResourceFromMeta(meta) {
  const active = requestRuntime.active(meta.id)[0];
  const runActivity = active ? { state: 'running', run: await getRun(active.runId) || { id: active.runId, state: 'accepted' } }
    : await resolveSessionRunActivity(meta);
  return { id: meta.id, activity: buildSessionActivity(meta, sessionRuntimeStateById.get(meta.id), {
    runState: runActivity.state, run: runActivity.run, queuedCount: getFollowUpQueueCount(meta),
  }) };
}
// Monitoring must not reconcile runs or enrich every sidebar/history entry.
export async function getSessionMonitoringActivity(meta) {
  const active = requestRuntime.active(meta.id)[0];
  const id = active?.runId || meta.activeRunId;
  const run = id ? await getRun(id) : null;
  const running = run ? !isTerminalRunState(run.state) : Boolean(active);
  const question = running && id ? await readNativeQuestion(runDir(active?.nativeDispatchRunId || id)) : null;
  if (id && !run && !active) return { run: { state: 'unknown' }, queue: { count: getFollowUpQueueCount(meta) } };
  return buildSessionActivity(meta, sessionRuntimeStateById.get(meta.id), {
    runState: running ? 'running' : 'idle', run: run || (active ? { id, state: 'accepted' } : null),
    queuedCount: getFollowUpQueueCount(meta), nativeQuestion: question,
  });
}

export async function listSessionResources() {
  return Promise.all((await loadSessionsMeta()).map(sessionResourceFromMeta));
}
export async function getSessionResource(id) {
  const meta = await findSessionMeta(id);
  return meta ? sessionResourceFromMeta(meta) : null;
}

export async function getSessionEventsAfter(sessionId, afterSeq = 0, options = {}) {
  const cursor = Number.isSafeInteger(afterSeq) && afterSeq >= 0 ? afterSeq : 0;
  const limit = Number.isSafeInteger(options.limit) && options.limit > 0
    ? Math.min(options.limit, 2000) : null;
  const readThrough = Number.isSafeInteger(options.toSeq) && options.toSeq >= 0
    ? options.toSeq : undefined;
  const events = await buildSessionTimelineEvents(sessionId, {
    includeBodies: options?.includeBodies !== false,
    cacheRead: options.cacheRead,
    fromSeq: cursor + 1,
    toSeq: limit === null ? readThrough : Math.min(cursor + limit, readThrough ?? Infinity),
  });
  const filtered = (Array.isArray(events) ? events : []).filter((event) => Number.isInteger(event?.seq) && event.seq > cursor);
  if (options?.includeAttachmentPaths === true) return filtered;
  return filtered.map((event) => stripEventAttachmentSavedPaths(event));
}

export async function getSessionTimelineEvents(sessionId, options = {}) {
  return buildSessionTimelineEvents(sessionId, options);
}

export async function getSessionSourceContext(sessionId, options = {}) {
  const session = await getSession(sessionId);
  if (!session) return null;
  const requestedRequestId = typeof options.requestId === 'string' ? options.requestId.trim() : '';
  const events = await loadHistory(sessionId, { includeBodies: false });
  let matchedRequestId = requestedRequestId;
  let messageContext = null;

  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== 'message' || event.role !== 'user') continue;
    if (requestedRequestId && (event.requestId || '') !== requestedRequestId) continue;
    const candidate = normalizeSourceContext(event.sourceContext, Infinity);
    if (!candidate) continue;
    messageContext = candidate;
    matchedRequestId = event.requestId || matchedRequestId;
    break;
  }

  return {
    session: normalizeSourceContext(session.sourceContext),
    message: messageContext,
    requestId: matchedRequestId,
  };
}

export async function getSessionReplyPublication(sessionId, responseId) {
  const record = await requests.byResponse(sessionId, responseId);
  if (!record) return null;
  const executionRunId = record.nativeDispatchRunId || record.runId;
  const run = await getRun(executionRunId);
  const state = record.result ? (record.result.state === 'completed' ? 'ready' : record.result.state)
    : !run ? 'queued' : isTerminalRunState(run.state) ? 'preparing' : 'running';
  return buildReplyPublicationSummary({ id: responseId, responseIds: [record.responseId], state,
    rootRunId: executionRunId, finalRunId: executionRunId, resolution: state === 'ready' ? 'accepted_as_is' : '',
    payload: state === 'ready' ? record.result?.payload : null, lastError: record.result?.error,
    readyAt: record.settledAt, updatedAt: record.settledAt || record.acceptedAt });
}

export async function getRunState(runId) {
  const run = await getRun(runId);
  if (!run) {
    const record = await requests.byRunId(runId);
    if (record?.nativeDispatchRunId) {
      const execution = await getRun(record.nativeDispatchRunId);
      return { ...execution, id: runId, executionRunId: record.nativeDispatchRunId, requestId: record.requestId, responseId: record.responseId, result: record.result ? execution?.result : null, failureReason: record.result?.error || null, state: record.result?.state || (isTerminalRunState(execution?.state) ? 'accepted' : execution?.state) || 'accepted' };
    }
    return record ? { id: runId, sessionId: record.sessionId, requestId: record.requestId, state: record.result?.state || 'accepted' } : null;
  }
  const request = await requests.byRunId(runId);
  // Process exit is not yet the public outcome: output validation and durable
  // finalization run independently. Expose that brief phase without making GET
  // perform it or publishing a provisional success that later becomes failure.
  const finalizing = isTerminalRunState(run.state) && !run.finalizedAt && request && !request.releasedAt;
  const effectiveRun = finalizing ? { ...run, state: 'running', executionState: run.state, finalizing: true } : run;
  const session = await findSessionMeta(effectiveRun.sessionId);
  const connectors = await buildRunConnectorSurface(session, effectiveRun);
  const publication = await getSessionReplyPublication(effectiveRun.sessionId, effectiveRun.requestId);
  return { ...effectiveRun, ...(publication ? { replyPublication: publication } : {}), ...(connectors ? { connectors } : {}) };
}

export async function getSessionRunInitiatorIdentity(sessionId, runId) {
  const normalizedSessionId = trimString(sessionId);
  const normalizedRunId = trimString(runId);
  if (!normalizedSessionId || !normalizedRunId) return '';
  const record = await requests.byRunId(normalizedRunId);
  if (!record || record.sessionId !== normalizedSessionId) return '';
  return trimString(record.options?.initiatedByIdentityId);
}

export async function createSession(folder, tool, name, extra = {}) {
  const requestedExecutionProfile = normalizeSessionExecutionProfile(extra.executionProfile);
  const quickRuntime = requestedExecutionProfile === QUICK_SESSION_PROFILE
    ? getQuickSessionRuntimeProfile()
    : null;
  const normalizedRuntimeRequest = normalizeLegacyRuntimeRequest({
    tool: quickRuntime?.tool || tool,
    model: quickRuntime?.model || (typeof extra.model === 'string' ? extra.model.trim() : ''),
    effort: quickRuntime?.effort || (typeof extra.effort === 'string' ? extra.effort.trim() : ''),
    thinking: quickRuntime ? false : extra.thinking === true,
  });
  const requestedConversation = requireConversation(extra.conversation);
  const privateStart = extra.privateConversationStart;
  if (privateStart !== undefined && (requestedConversation?.connector !== 'feishu'
      || requestedConversation.target.conversationKind !== 'main'
      || !['p2p', 'private'].includes(requestedConversation.target.chatType)
      || !privateStart || !/^om_[a-zA-Z0-9]+$/.test(privateStart.messageId || '')
      || !Number.isSafeInteger(privateStart.at) || privateStart.at <= 0)) {
    throw new Error('Invalid private conversation boundary');
  }
  const requestedGroupFeed = extra.groupFeed === true;
  if (requestedConversation && !extra.sourceId) extra = { ...extra, sourceId: requestedConversation.connector };
  const externalTriggerId = typeof extra.externalTriggerId === 'string' ? extra.externalTriggerId.trim() : '';
  const requestedInitiatedByIdentityId = typeof extra.initiatedByIdentityId === 'string'
    ? (extra.initiatedByIdentityId.trim() || SYSTEM_IDENTITY_ID)
    : SYSTEM_IDENTITY_ID;
  const requestedViewPersonId = typeof extra.viewPersonId === 'string' && extra.viewPersonId.trim()
    ? extra.viewPersonId.trim()
    : DEFAULT_PERSON_ID;
  const requestedSourceId = resolveRequestedSessionSourceId(extra);
  const requestedWorkboard = isWorkboardOptedIn({
    sourceId: requestedSourceId,
    initiatedByIdentityId: requestedInitiatedByIdentityId,
    conversation: requestedConversation,
    groupFeed: requestedGroupFeed,
  }, {
    viewPersonId: requestedViewPersonId,
    initiatedByIdentityId: requestedInitiatedByIdentityId,
  }, await loadWorkboardOptIns());
  const requestedSourceName = resolveRequestedSessionSourceName(extra, requestedSourceId);
  const hasRequestedSourceHint = hasRequestedSessionSourceHint(extra);
  const requestedSpace = requestedGroupFeed ? '' : normalizeSessionSpace(extra.space || '');
  const requestedGroup = requestedGroupFeed ? '' : normalizeSessionGroup(extra.group || '');
  const requestedDescription = normalizeSessionDescription(extra.description || '');
  const requestedStarterPreset = requestedExecutionProfile ? '' : normalizeSessionStarterPreset(extra.starterPreset);
  const hasRequestedSystemPrompt = !requestedExecutionProfile && Object.prototype.hasOwnProperty.call(extra, 'systemPrompt');
  const requestedSystemPrompt = hasRequestedSystemPrompt && typeof extra.systemPrompt === 'string' ? extra.systemPrompt : '';
  const hasRequestedModel = Object.prototype.hasOwnProperty.call(extra, 'model') || isLegacyMicroAgentToolId(tool);
  const requestedModel = normalizedRuntimeRequest.model;
  const hasRequestedEffort = Object.prototype.hasOwnProperty.call(extra, 'effort') || isLegacyMicroAgentToolId(tool);
  const requestedEffort = normalizedRuntimeRequest.effort;
  const hasRequestedThinking = Object.prototype.hasOwnProperty.call(extra, 'thinking') || isLegacyMicroAgentToolId(tool);
  const requestedThinking = normalizedRuntimeRequest.thinking;
  const hasRequestedSourceContext = Object.prototype.hasOwnProperty.call(extra, 'sourceContext');
  const allowExistingRuntimeUpdate = extra.updateRuntime === true;
  const requestedSourceContext = normalizeSourceContext(extra.sourceContext);
  const hasRequestedActiveAgreements = Object.prototype.hasOwnProperty.call(extra, 'activeAgreements');
  const requestedActiveAgreements = hasRequestedActiveAgreements
    ? normalizeSessionAgreements(extra.activeAgreements || [])
    : [];
  const requestedInitialNaming = resolveInitialSessionName(name, {
    group: requestedGroup,
    sourceId: hasRequestedSourceHint ? requestedSourceId : '',
    sourceName: hasRequestedSourceHint ? requestedSourceName : '',
    externalTriggerId,
    forkedFromSessionId: extra.forkedFromSessionId,
  });
  const created = await withSessionsMetaMutation(async (metas, persist) => {
    const existingIndex = externalTriggerId ? metas.findIndex(meta => meta.externalTriggerId === externalTriggerId
      && (!meta.archived || requestedConversation)
      && (!requestedConversation || (!meta.conversation
        ? !meta.sourceContext?.sourceRouteId || meta.sourceContext.sourceRouteId === requestedConversation.sourceRouteId
        : JSON.stringify(refineConversation(requestedConversation, meta.conversation)) === JSON.stringify(meta.conversation)))) : -1;
    let displaced = null;
    const saveSessionsMeta = async current => {
      if (displaced) {
        const index = current.findIndex(meta => meta.id === displaced.id);
        if (index >= 0) current[index] = { ...current[index], conversation: null };
      } // Preserve a tombstone against legacy index adoption.
      await persist(current);
    };
    if (requestedConversation) {
      const bound = metas.find(meta => sameConversation(meta.conversation, requestedConversation));
      if (requestedGroupFeed && bound?.groupFeed === true
          && bound.externalTriggerId !== externalTriggerId) {
        return { session: bound, created: false, changed: false };
      }
      if (bound && extra.replaceConversation !== true) return { session: bound, created: false, changed: false };
      const existing = metas[existingIndex];
      if (bound && existing && Object.hasOwn(existing, 'conversation') && !requestedGroupFeed) {
        // Replaying an old fork cannot steal the topic back from a later fork.
        return { session: existing, created: false, changed: false };
      }
      displaced = bound;
    }
    if (externalTriggerId) {
      if (existingIndex !== -1) {
        const existing = metas[existingIndex];
        if (displaced?.id === existing.id) displaced = null;
        if (requestedExecutionProfile && existing.executionProfile !== requestedExecutionProfile) {
          throw new Error('Session execution profile is immutable');
        }
        if (isQuickSession(existing) && allowExistingRuntimeUpdate) {
          throw Object.assign(new Error('Quick Session runtime is immutable'), {
            code: 'QUICK_SESSION_RUNTIME_IMMUTABLE',
          });
        }
        const updated = { ...existing };
        let changed = false;
        if (requestedGroupFeed && updated.groupFeed !== true) {
          updated.groupFeed = true;
          updated.initiatedByIdentityId = SYSTEM_IDENTITY_ID;
          delete updated.personViews;
          changed = true;
        }
        if (requestedConversation && !updated.conversation) { updated.conversation = requestedConversation; changed = true; }

        if (requestedSpace || requestedGroup) {
          changed = updateSessionPersonView(updated, requestedViewPersonId, {
            ...(requestedSpace ? { space: requestedSpace } : {}),
            ...(requestedGroup ? { group: requestedGroup } : {}),
          }) || changed;
        }

        if (requestedDescription && updated.description !== requestedDescription) {
          updated.description = requestedDescription;
          changed = true;
        }

        const refreshedInitialNaming = resolveInitialSessionName(name, {
          group: requestedGroup || getSessionPersonView(updated, requestedViewPersonId).group || '',
          sourceId: hasRequestedSourceHint
            ? requestedSourceId
            : ((updated.sourceId || '') === DEFAULT_SESSION_SOURCE_ID ? '' : (updated.sourceId || '')),
          sourceName: hasRequestedSourceHint
            ? requestedSourceName
            : ((updated.sourceId || '') === DEFAULT_SESSION_SOURCE_ID ? '' : (updated.sourceName || '')),
          externalTriggerId: externalTriggerId || updated.externalTriggerId || '',
        });
        if (isSessionAutoRenamePending(updated) && !refreshedInitialNaming.autoRenamePending) {
          const nextTitleLocked = true;
          if (
            updated.name !== refreshedInitialNaming.name
            || updated.autoRenamePending !== false
            || updated.titleLocked !== nextTitleLocked
          ) {
            updated.name = refreshedInitialNaming.name;
            updated.autoRenamePending = false;
            updated.titleLocked = nextTitleLocked;
            changed = true;
          }
        }

        const workflowState = normalizeSessionWorkflowState(extra.workflowState || '');
        if (workflowState && updated.workflowState !== workflowState) {
          updated.workflowState = workflowState;
          changed = true;
        }

        const workflowPriority = normalizeSessionWorkflowPriority(extra.workflowPriority || '');
        if (workflowPriority && updated.workflowPriority !== workflowPriority) {
          updated.workflowPriority = workflowPriority;
          changed = true;
        }

        if (hasRequestedSourceHint && updated.sourceId !== requestedSourceId) {
          updated.sourceId = requestedSourceId;
          changed = true;
        }

        if (hasRequestedSourceHint && updated.sourceName !== requestedSourceName) {
          updated.sourceName = requestedSourceName;
          changed = true;
        }

        if (requestedInitiatedByIdentityId && !updated.initiatedByIdentityId) {
          updated.initiatedByIdentityId = requestedInitiatedByIdentityId;
          changed = true;
        }

        if (!isQuickSession(updated) && requestedStarterPreset && updated.starterPreset !== requestedStarterPreset) {
          updated.starterPreset = requestedStarterPreset;
          changed = true;
        }

        if (allowExistingRuntimeUpdate && updated.tool !== normalizedRuntimeRequest.tool) {
          updated.tool = normalizedRuntimeRequest.tool;
          changed = true;
        }

        if (!isQuickSession(updated) && hasRequestedSystemPrompt && (updated.systemPrompt || '') !== requestedSystemPrompt) {
          if (requestedSystemPrompt) updated.systemPrompt = requestedSystemPrompt;
          else delete updated.systemPrompt;
          changed = true;
        }

        if (allowExistingRuntimeUpdate && hasRequestedModel && (updated.model || '') !== requestedModel) {
          if (requestedModel) updated.model = requestedModel;
          else delete updated.model;
          changed = true;
        }

        if (allowExistingRuntimeUpdate && hasRequestedEffort && (updated.effort || '') !== requestedEffort) {
          if (requestedEffort) updated.effort = requestedEffort;
          else delete updated.effort;
          changed = true;
        }

        if (allowExistingRuntimeUpdate && hasRequestedThinking && updated.thinking !== requestedThinking) {
          if (requestedThinking) updated.thinking = true;
          else delete updated.thinking;
          changed = true;
        }

        const completionTargets = sanitizeAllCompletionTargets(extra.completionTargets || []);
        if (completionTargets.length > 0 && JSON.stringify(updated.completionTargets || []) !== JSON.stringify(completionTargets)) {
          updated.completionTargets = completionTargets;
          changed = true;
        }

        if (hasRequestedActiveAgreements) {
          if (JSON.stringify(normalizeSessionAgreements(updated.activeAgreements || [])) !== JSON.stringify(requestedActiveAgreements)) {
            if (requestedActiveAgreements.length > 0) updated.activeAgreements = requestedActiveAgreements;
            else delete updated.activeAgreements;
            changed = true;
          }
        }

        if (hasRequestedSourceContext) {
          const currentSourceContext = normalizeSourceContext(updated.sourceContext);
          if (JSON.stringify(currentSourceContext) !== JSON.stringify(requestedSourceContext)) {
            if (requestedSourceContext) updated.sourceContext = requestedSourceContext;
            else delete updated.sourceContext;
            changed = true;
          }
        }

        if (changed) {
          updated.updatedAt = nowIso();
          metas[existingIndex] = updated;
          await saveSessionsMeta(metas);
          return { session: updated, created: false, changed: true };
        }

        return { session: existing, created: false, changed: false };
      }
    }

    const id = generateId();
    const initialNaming = requestedInitialNaming;
    const now = nowIso();
    const workflowState = normalizeSessionWorkflowState(extra.workflowState || '');
    const workflowPriority = normalizeSessionWorkflowPriority(extra.workflowPriority || '');
    const completionTargets = sanitizeAllCompletionTargets(extra.completionTargets || []);

    const session = {
      id,
      folder,
      tool: normalizedRuntimeRequest.tool,
      sourceId: requestedSourceId,
      name: initialNaming.name,
      autoRenamePending: initialNaming.autoRenamePending,
      created: now,
      updatedAt: now,
      creatorIdentityId: requestedInitiatedByIdentityId,
    };
    if (requestedExecutionProfile) session.executionProfile = requestedExecutionProfile;
    if (extra.feishuAntigravityHost === true && session.tool === 'antigravity' && requestedSourceId === 'feishu') {
      session.feishuAntigravityHost = true;
    }
    if (!initialNaming.autoRenamePending) session.titleLocked = true;

    if (requestedSpace || requestedGroup) {
      updateSessionPersonView(session, requestedViewPersonId, {
        ...(requestedSpace ? { space: requestedSpace } : {}),
        ...(requestedGroup ? { group: requestedGroup } : {}),
      });
    }
    if (requestedDescription) session.description = requestedDescription;
    if (workflowState) session.workflowState = workflowState;
    if (workflowPriority) session.workflowPriority = workflowPriority;
    if (requestedSourceName) session.sourceName = requestedSourceName;
    if (requestedInitiatedByIdentityId) session.initiatedByIdentityId = requestedInitiatedByIdentityId;
    if (requestedWorkboard) {
      session.workboardPilot = true;
      session.workboardOptInPersonId = requestedViewPersonId;
    }
    if (requestedGroupFeed) session.groupFeed = true;
    if (requestedStarterPreset) session.starterPreset = requestedStarterPreset;
    if (requestedSystemPrompt) session.systemPrompt = requestedSystemPrompt;
    if (requestedModel) session.model = requestedModel;
    if (requestedEffort) session.effort = requestedEffort;
    if (hasRequestedThinking) session.thinking = requestedThinking;
    if (extra.internalRole) session.internalRole = extra.internalRole;
    if (/^(sch|trg)_[a-f0-9]{24}$/.test(extra.automationTaskId || '')) session.automationTaskId = extra.automationTaskId;
    const collection = normalizeSessionCollection(extra.sessionCollection);
    if (collection && canCollectAutomationSession(session)) session.sessionCollection = collection;
    if (extra.compactsSessionId) session.compactsSessionId = extra.compactsSessionId;
    if (externalTriggerId) session.externalTriggerId = externalTriggerId;
    if (requestedSourceContext) session.sourceContext = requestedSourceContext;
    if (requestedConversation) session.conversation = requestedConversation;
    if (privateStart) session.privateConversationStart = { messageId: privateStart.messageId, at: privateStart.at };
    if (extra.forkedFromSessionId) session.forkedFromSessionId = extra.forkedFromSessionId;
    if (Number.isInteger(extra.forkedFromSeq)) session.forkedFromSeq = extra.forkedFromSeq;
    if (extra.rootSessionId) session.rootSessionId = extra.rootSessionId;
    if (extra.forkedAt) session.forkedAt = extra.forkedAt;
    if (extra.forkContextMode === 'task_brief') session.forkContextMode = 'task_brief';
    if (extra.delegatedFromSessionId) session.delegatedFromSessionId = extra.delegatedFromSessionId;
    if (extra.comparisonBranch && extra.comparisonBranch.sourceId === extra.delegatedFromSessionId) {
      session.comparisonBranch = extra.comparisonBranch;
    }
    if (Number.isInteger(extra.delegationDepth) && extra.delegationDepth > 0) session.delegationDepth = extra.delegationDepth;
    if (completionTargets.length > 0) session.completionTargets = completionTargets;
    if (hasRequestedActiveAgreements && requestedActiveAgreements.length > 0) {
      session.activeAgreements = requestedActiveAgreements;
    }

    metas.push(session);
    await saveSessionsMeta(metas);
    return { session, created: true, changed: true };
  });

  if (created.created) observeUsage({ eventId: usageKey(`session-created:${created.session.id}`),
    event: 'session_created', sessionId: created.session.id, actorKind: 'system', surface: 'runtime' });

  if ((created.created || created.changed) && shouldExposeSession(created.session)) {
    broadcastSessionInvalidation(created.session.id);
  }

  if (extra.feishuAdmissionOnly === true) return created.session;
  return projectSessionPersonView(await enrichSessionMeta(created.session), requestedViewPersonId);
}

export async function setSessionArchived(id, archived = true, { autoArchiveIf } = {}) {
  const shouldArchive = archived === true;
  const current = await findSessionMeta(id);
  if (!current) return null;

  const result = await mutateSessionMeta(id, (session) => {
    const isArchived = session.archived === true;
    if (isArchived === shouldArchive) return false;
    if (shouldArchive) {
      // Recheck the current record and live queue under the catalog lock.
      if (autoArchiveIf && (requestRuntime.active(id).length || sessionRuntimeStateById.get(id)?.pendingCompact
        || !autoArchiveIf(session))) return false;
      session.archived = true;
      delete session.pinned;
      session.archivedAt = nowIso();
      return true;
    }
    delete session.archived;
    delete session.archivedAt;
    return true;
  });

  if (!result.meta || (autoArchiveIf && !result.changed)) return null;
  if (!result.changed) {
    return enrichSessionMeta(result.meta);
  }

  broadcastSessionInvalidation(id);
  return enrichSessionMeta(result.meta);
}

export async function setSessionPinned(id, pinned = true) {
  const shouldPin = pinned === true;
  const result = await mutateSessionMeta(id, (session) => {
    if (session.archived && shouldPin) return false;
    const isPinned = session.pinned === true;
    if (isPinned === shouldPin) return false;
    if (shouldPin) {
      session.pinned = true;
    } else {
      delete session.pinned;
    }
    return true;
  });

  if (!result.meta) return null;
  if (result.changed) {
    broadcastSessionInvalidation(id);
  }
  return enrichSessionMeta(result.meta);
}

export async function renameSession(id, name, options = {}) {
  const nextName = typeof name === 'string' ? name.trim() : '';
  if (!nextName) return null;

  const result = await mutateSessionMeta(id, (session) => {
    const preserveAutoRename = options.preserveAutoRename === true;
    const nextPending = preserveAutoRename;
    const lockTitle = options.lockTitle !== false && preserveAutoRename !== true;
    const changed = session.name !== nextName
      || session.autoRenamePending !== nextPending
      || session.titleLocked !== lockTitle;
    if (!changed) return false;
    session.name = nextName;
    session.autoRenamePending = nextPending;
    if (lockTitle) {
      session.titleLocked = true;
    } else {
      delete session.titleLocked;
    }
    session.updatedAt = nowIso();
    return true;
  });

  if (!result.meta) return null;
  broadcastSessionInvalidation(id);
  return projectSessionPersonView(
    await enrichSessionMeta(result.meta),
    options.viewPersonId || DEFAULT_PERSON_ID,
  );
}

export async function updateSessionGrouping(id, patch = {}, { personId = DEFAULT_PERSON_ID } = {}) {
  const result = await mutateSessionMeta(id, (session) => {
    let changed = false;
    if (Object.hasOwn(patch, 'sessionCollection')) {
      const next = normalizeSessionCollection(patch.sessionCollection);
      if (next && !canCollectAutomationSession(session)) throw new Error('Only scheduled execution Sessions can enter automations');
      if ((session.sessionCollection || '') !== next) {
        if (next) session.sessionCollection = next;
        else delete session.sessionCollection;
        changed = true;
      }
    }
    if (
      Object.prototype.hasOwnProperty.call(patch, 'space')
      || Object.prototype.hasOwnProperty.call(patch, 'group')
      || Object.prototype.hasOwnProperty.call(patch, 'sidebarOrder')
    ) {
      changed = updateSessionPersonView(session, personId, {
        ...(Object.prototype.hasOwnProperty.call(patch, 'space') ? { space: patch.space } : {}),
        ...(Object.prototype.hasOwnProperty.call(patch, 'group') ? { group: patch.group } : {}),
        ...(Object.prototype.hasOwnProperty.call(patch, 'sidebarOrder') ? { sidebarOrder: patch.sidebarOrder } : {}),
      }) || changed;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'description')) {
      const nextDescription = normalizeSessionDescription(patch.description || '');
      if (nextDescription) {
        if (session.description !== nextDescription) {
          session.description = nextDescription;
          changed = true;
        }
      } else if (session.description) {
        delete session.description;
        changed = true;
      }
    }
    if (changed) {
      session.updatedAt = nowIso();
    }
    return changed;
  });

  if (!result.meta) return null;
  if (result.changed) {
    broadcastSessionInvalidation(id);
  }
  return projectSessionPersonView(await enrichSessionMeta(result.meta), personId);
}

export async function bindSessionAutomation(id, { taskId, homeSessionId, previousHomeSessionIds = [] }) {
  const result = await mutateSessionMeta(id, session => {
    if (session.internalRole !== 'scheduled_execution' || session.groupFeed) return false;
    if (session.automationHomeSessionId && session.automationHomeSessionId !== homeSessionId
      && !(session.automationTaskId === taskId && previousHomeSessionIds.includes(session.automationHomeSessionId))) throw new Error('Execution Session already belongs to a different automation');
    if (session.automationTaskId === taskId && session.automationHomeSessionId === homeSessionId) return false;
    session.automationTaskId = taskId; session.automationHomeSessionId = homeSessionId; return true;
  });
  if (result?.changed) broadcastSessionInvalidation(id);
  return result?.meta || null;
}

export async function updateSessionSystemPrompt(id, systemPrompt) {
  const nextSystemPrompt = typeof systemPrompt === 'string' ? systemPrompt.trim() : '';
  const result = await mutateSessionMeta(id, (session) => {
    const currentSystemPrompt = typeof session.systemPrompt === 'string' ? session.systemPrompt : '';
    if (currentSystemPrompt === nextSystemPrompt) return false;
    if (nextSystemPrompt) session.systemPrompt = nextSystemPrompt;
    else delete session.systemPrompt;
    session.updatedAt = nowIso();
    return true;
  });

  if (!result.meta) return null;
  if (result.changed) broadcastSessionInvalidation(id);
  return enrichSessionMeta(result.meta);
}

export async function updateSessionWorkboardPilot(id, enabled, { optInPersonId = '' } = {}) {
  return withSessionProgressPolicy(id, async () => {
    const progressHead = enabled ? 0 : await getHistoryHeadSeq(id);
    const result = await mutateSessionMeta(id, (session) => {
      if ((session.workboardPilot === true) === enabled
        && (!enabled || (session.workboardOptInPersonId || '') === optInPersonId)) return false;
      if (enabled) {
        session.workboardPilot = true;
        if (optInPersonId) session.workboardOptInPersonId = optInPersonId;
        else delete session.workboardOptInPersonId;
      }
      else {
        delete session.workboardPilot;
        delete session.workboardOptInPersonId;
        delete session.workboardGate;
        if (session.feishuProgressMode === 'card') {
          delete session.feishuProgressMode;
          session.feishuProgressAfterSeq = progressHead;
          session.feishuProgressRevision = (session.feishuProgressRevision || 0) + 1;
        }
        if (session.feishuProgressRuns) {
          session.feishuProgressRuns = Object.fromEntries(Object.entries(session.feishuProgressRuns)
            .map(([runId, policy]) => [runId, { ...policy, afterSeq: progressHead }]));
          session.feishuProgressRevision = (session.feishuProgressRevision || 0) + 1;
        }
      }
      session.updatedAt = nowIso();
      return true;
    });
    if (!result.meta) return null;
    if (result.changed) broadcastSessionInvalidation(id);
    return enrichSessionMeta(result.meta);
  });
}

export async function updateSessionInitiatorIdentity(id, initiatedByIdentityId) {
  const nextIdentityId = typeof initiatedByIdentityId === 'string' ? initiatedByIdentityId.trim() : '';
  if (!nextIdentityId) return null;
  const result = await mutateSessionMeta(id, (session) => {
    if (session.initiatedByIdentityId === nextIdentityId) return false;
    session.initiatedByIdentityId = nextIdentityId;
    return true;
  });
  if (!result.meta) return null;
  if (result.changed) broadcastSessionInvalidation(id);
  return enrichSessionMeta(result.meta);
}

export async function mergeSessionPersonViewOwnership(sourcePersonId, targetPersonId) {
  const sourceId = typeof sourcePersonId === 'string' ? sourcePersonId.trim() : '';
  const targetId = typeof targetPersonId === 'string' ? targetPersonId.trim() : '';
  if (!sourceId || !targetId || sourceId === targetId) return { updatedSessions: 0 };
  const result = await withSessionsMetaMutation(async (metas, persist) => {
    let updatedSessions = 0;
    for (let index = 0; index < metas.length; index += 1) {
      const draft = { ...metas[index] };
      if (!mergeSessionPersonViews(draft, sourceId, targetId)) continue;
      metas[index] = draft;
      updatedSessions += 1;
    }
    if (updatedSessions > 0) await persist(metas);
    return { updatedSessions };
  });
  // A cross-person ownership merge changes access as well as personal overlays.
  if (result.updatedSessions > 0) broadcastAll({ type: 'sessions_invalidated' });
  return result;
}

async function updateSessionWorkSummary(id, workSummary) {
  const nextWorkSummary = normalizeSessionWorkSummary(workSummary);
  const result = await mutateSessionMeta(id, (session) => {
    const currentWorkSummary = normalizeSessionWorkSummary(session.workSummary);
    if (JSON.stringify(currentWorkSummary) === JSON.stringify(nextWorkSummary)) {
      return false;
    }

    if (nextWorkSummary) {
      session.workSummary = nextWorkSummary;
    } else if (session.workSummary) {
      delete session.workSummary;
    }

    session.updatedAt = nowIso();
    return true;
  });

  if (!result.meta) return null;
  if (result.changed) {
    broadcastSessionInvalidation(id);
  }
  const enriched = await enrichSessionMeta(result.meta);
  return await maybeRetireWelcomeOnboarding(id, enriched) || enriched;
}

export function isSessionStateSuggestionCurrent(history = [], suggestion = {}) {
  const classifiedUserMessageSeq = Number.isInteger(suggestion?.classifiedUserMessageSeq)
    ? suggestion.classifiedUserMessageSeq
    : 0;
  if (classifiedUserMessageSeq <= 0) return false;
  const latestUserMessage = [...history].reverse().find(
    (event) => event?.type === 'message' && event.role === 'user' && Number.isInteger(event.seq),
  );
  return !latestUserMessage || latestUserMessage.seq <= classifiedUserMessageSeq;
}

async function applySessionStateSuggestion(id, suggestion = {}, classification = {}, viewPersonId = DEFAULT_PERSON_ID) {
  if (!suggestion?.ok) return getSession(id);

  const history = await loadHistory(id, { includeBodies: false });
  if (!isSessionStateSuggestionCurrent(history, {
    classifiedUserMessageSeq: classification.classifiedUserMessageSeq,
  })) {
    return getSession(id);
  }

  const nextSpace = normalizeSessionSpace(suggestion.space || '');
  const nextGroup = normalizeSessionGroup(suggestion.group || '');
  const nextDescription = normalizeSessionDescription(suggestion.description || '');
  const nextTitle = normalizeGeneratedSessionTitle(suggestion.title || '', nextGroup);
  const nextWorkflowState = normalizeSessionWorkflowState(suggestion.workflowState || '');
  const nextWorkflowPriority = nextWorkflowState
    ? normalizeSessionWorkflowPriority(suggestion.workflowPriority || '')
    : '';
  const nextWorkSummary = normalizeSessionWorkSummary(suggestion.workSummary);

  const result = await mutateSessionMeta(id, (session) => {
    const userSeq = classification.classifiedUserMessageSeq;
    // A delayed input label must not overwrite this same turn's final result.
    if (suggestion.labelsOnly && session.stateClassifiedUserMessageSeq >= userSeq) return false;
    let changed = false;
    const pendingDraftWasRewritten = !isSessionAutoRenamePending(session) || session.name !== nextTitle;
    if (nextTitle && pendingDraftWasRewritten && (isSessionAutoRenamePending(session) || !isSessionTitleLocked(session))) {
      if (session.name !== nextTitle) {
        session.name = nextTitle;
        changed = true;
      }
      if (session.autoRenamePending !== false) {
        session.autoRenamePending = false;
        changed = true;
      }
      if (session.titleLocked === true) {
        session.titleLocked = false;
        changed = true;
      }
    }
    if (nextSpace || nextGroup) {
      changed = updateSessionPersonView(session, viewPersonId, {
        ...(nextSpace ? { space: nextSpace } : {}),
        ...(nextGroup ? { group: nextGroup } : {}),
      }) || changed;
    }
    if (nextDescription && session.description !== nextDescription) {
      session.description = nextDescription;
      changed = true;
    }
    if (suggestion.labelsOnly) {
      if (changed) session.updatedAt = nowIso();
      return changed;
    }
    if (session.stateClassifiedUserMessageSeq !== userSeq) {
      session.stateClassifiedUserMessageSeq = userSeq;
      changed = true;
    }
    const currentWorkflowState = normalizeSessionWorkflowState(session.workflowState || '');
    const currentWorkflowPriority = normalizeSessionWorkflowPriority(session.workflowPriority || '');
    if (currentWorkflowState !== nextWorkflowState) {
      if (nextWorkflowState) session.workflowState = nextWorkflowState;
      else delete session.workflowState;
      changed = true;
    }
    if (currentWorkflowPriority !== nextWorkflowPriority) {
      if (nextWorkflowPriority) session.workflowPriority = nextWorkflowPriority;
      else delete session.workflowPriority;
      changed = true;
    }
    const currentWorkSummary = normalizeSessionWorkSummary(session.workSummary);
    if (JSON.stringify(currentWorkSummary) !== JSON.stringify(nextWorkSummary)) {
      if (nextWorkSummary) session.workSummary = nextWorkSummary;
      else delete session.workSummary;
      changed = true;
    }
    if (changed) session.updatedAt = nowIso();
    return changed;
  });

  if (!result.meta) return null;
  if (result.changed) broadcastSessionInvalidation(id);
  const enriched = projectSessionPersonView(await enrichSessionMeta(result.meta), viewPersonId);
  return await maybeRetireWelcomeOnboarding(id, enriched) || enriched;
}

async function maybeRetireWelcomeOnboarding(sessionId, session = null) {
  const currentSession = session || await getSession(sessionId);
  if (!shouldRetireWelcomeOnboarding(currentSession)) {
    return null;
  }

  const retiredAt = nowIso();
  const result = await mutateSessionMeta(sessionId, (draft) => {
    if (!isWelcomeOnboardingActive(draft)) {
      return false;
    }

    let changed = false;
    if (draft.systemPrompt) {
      delete draft.systemPrompt;
      changed = true;
    }
    if (!draft.welcomeOnboardingRetiredAt) {
      draft.welcomeOnboardingRetiredAt = retiredAt;
      changed = true;
    }
    if (draft.entryMode) {
      delete draft.entryMode;
      changed = true;
    }
    if (changed) {
      draft.updatedAt = retiredAt;
    }
    return changed;
  });
  const clearedResume = await clearPersistedResumeIds(sessionId);

  if (!result.meta) {
    if (clearedResume) {
      broadcastSessionInvalidation(sessionId);
    }
    return await getSession(sessionId);
  }
  if (result.changed || clearedResume) {
    broadcastSessionInvalidation(sessionId);
  }
  return getSession(sessionId);
}

export async function updateSessionAgreements(id, patch = {}) {
  const hasActiveAgreements = Object.prototype.hasOwnProperty.call(patch || {}, 'activeAgreements');
  if (!hasActiveAgreements) {
    return getSession(id);
  }

  const nextActiveAgreements = normalizeSessionAgreements(patch.activeAgreements);
  const result = await mutateSessionMeta(id, (session) => {
    const currentActiveAgreements = normalizeSessionAgreements(session.activeAgreements || []);
    if (JSON.stringify(currentActiveAgreements) === JSON.stringify(nextActiveAgreements)) {
      return false;
    }

    if (nextActiveAgreements.length > 0) {
      session.activeAgreements = nextActiveAgreements;
    } else if (session.activeAgreements) {
      delete session.activeAgreements;
    }

    session.updatedAt = nowIso();
    return true;
  });

  if (!result.meta) return null;
  if (result.changed) {
    broadcastSessionInvalidation(id);
  }
  return enrichSessionMeta(result.meta);
}

export async function updateSessionWorkflowState(id, workflowState) {
  return updateSessionWorkflowClassification(id, { workflowState });
}

export async function updateSessionWorkflowPriority(id, workflowPriority) {
  return updateSessionWorkflowClassification(id, { workflowPriority });
}

// A connector acknowledges only the result actually observed, never a later
// result that arrived while its read receipt was in flight.
export async function acknowledgeSessionResult(id, resultAt) {
  const observed = Date.parse(resultAt);
  if (!Number.isFinite(observed)) throw Error('Invalid result timestamp');
  const result = await mutateSessionMeta(id, session => {
    if (!(observed <= new Date(session.lastAssistantMessageAt || '').getTime())) throw Error('Result not observed');
    if (observed <= (new Date(session.lastReviewedAt || '').getTime() || 0)) return false;
    session.lastReviewedAt = new Date(observed).toISOString();
    return true;
  });
  if (!result.meta) throw Error('Session not found');
  if (result.changed) broadcastSessionInvalidation(id);
  return { reviewed: true, resultAt: new Date(observed).toISOString() };
}

export async function updateSessionLastReviewedAt(id, lastReviewedAt) {
  const nextLastReviewedAt = normalizeSessionReviewedAt(lastReviewedAt || '');
  const result = await mutateSessionMeta(id, (session) => {
    const currentLastReviewedAt = normalizeSessionReviewedAt(session.lastReviewedAt || '');
    if (nextLastReviewedAt) {
      if (currentLastReviewedAt !== nextLastReviewedAt) {
        session.lastReviewedAt = nextLastReviewedAt;
        return true;
      }
      return false;
    }

    if (currentLastReviewedAt) {
      delete session.lastReviewedAt;
      return true;
    }

    return false;
  });

  if (!result.meta) return null;
  if (result.changed) {
    broadcastSessionInvalidation(id);
  }
  return enrichSessionMeta(result.meta);
}

export async function updateSessionEntryMode(id, entryMode) {
  const requestedEntryMode = normalizeSessionEntryMode(entryMode, { allowDefault: true });
  const result = await mutateSessionMeta(id, (session) => {
    const currentEntryMode = normalizeSessionEntryMode(session.entryMode);
    if (requestedEntryMode === 'read') {
      if (currentEntryMode !== 'read') {
        session.entryMode = 'read';
        session.updatedAt = nowIso();
        return true;
      }
      return false;
    }

    if (currentEntryMode) {
      delete session.entryMode;
      session.updatedAt = nowIso();
      return true;
    }

    return false;
  });

  if (!result.meta) return null;
  if (result.changed) {
    broadcastSessionInvalidation(id);
  }
  return enrichSessionMeta(result.meta);
}

export async function updateSessionWorkflowClassification(id, payload = {}) {
  const {
    workflowState,
    workflowPriority,
  } = payload;
  const nextWorkflowState = normalizeSessionWorkflowState(workflowState || '');
  const hasWorkflowState = Object.prototype.hasOwnProperty.call(payload, 'workflowState');
  const nextWorkflowPriority = normalizeSessionWorkflowPriority(workflowPriority || '');
  const hasWorkflowPriority = Object.prototype.hasOwnProperty.call(payload, 'workflowPriority');
  const result = await mutateSessionMeta(id, (session) => {
    const currentWorkflowState = normalizeSessionWorkflowState(session.workflowState || '');
    const currentWorkflowPriority = normalizeSessionWorkflowPriority(session.workflowPriority || '');
    let changed = false;

    if (hasWorkflowState) {
      if (nextWorkflowState) {
        if (currentWorkflowState !== nextWorkflowState) {
          session.workflowState = nextWorkflowState;
          changed = true;
        }
      } else if (currentWorkflowState) {
        delete session.workflowState;
        changed = true;
      }
    }

    if (hasWorkflowPriority) {
      if (nextWorkflowPriority) {
        if (currentWorkflowPriority !== nextWorkflowPriority) {
          session.workflowPriority = nextWorkflowPriority;
          changed = true;
        }
      } else if (currentWorkflowPriority) {
        delete session.workflowPriority;
        changed = true;
      }
    }

    return changed;
  });

  if (!result.meta) return null;
  if (result.changed) {
    broadcastSessionInvalidation(id);
  }
  return enrichSessionMeta(result.meta);
}

async function updateSessionTool(id, tool) {
  const nextTool = normalizeLegacyToolId(tool);
  if (!nextTool) return null;
  const migratingLegacyMicroAgent = isLegacyMicroAgentToolId(tool);

  const result = await mutateSessionMeta(id, (session) => {
    let changed = false;
    if (session.tool !== nextTool) {
      delete session.feishuAntigravityHost;
      session.tool = nextTool;
      changed = true;
    }
    if (migratingLegacyMicroAgent) {
      if ((session.model || '') !== PRODUCT_DEFAULT_CODEX_MODEL) {
        session.model = PRODUCT_DEFAULT_CODEX_MODEL;
        changed = true;
      }
      if ((session.effort || '') !== PRODUCT_DEFAULT_CODEX_EFFORT) {
        session.effort = PRODUCT_DEFAULT_CODEX_EFFORT;
        changed = true;
      }
      if (session.thinking !== false) {
        session.thinking = false;
        changed = true;
      }
    }
    if (!changed) return false;
    session.updatedAt = nowIso();
    return true;
  });

  if (!result.meta) return null;
  if (result.changed) {
    broadcastSessionInvalidation(id);
  }
  return enrichSessionMeta(result.meta);
}

export async function updateSessionRuntimePreferences(id, patch = {}, { expectedRuntimeRevision } = {}) {
  const hasFeishuRuntimePatch = Object.prototype.hasOwnProperty.call(patch || {}, 'feishuRuntimeSelection');
  const feishuRuntimeSelection = hasFeishuRuntimePatch ? normalizeExternalRuntimeOverride(patch.feishuRuntimeSelection) : null;
  const hasToolPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'tool');
  const hasModelPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'model');
  const hasEffortPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'effort');
  const hasThinkingPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'thinking');
  const hasRuntimeTierPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'runtimeTier');
  const runtimeTier = hasRuntimeTierPatch ? trimString(patch.runtimeTier).toLowerCase() : '';
  if (!hasToolPatch && !hasModelPatch && !hasEffortPatch && !hasThinkingPatch && !hasFeishuRuntimePatch && !hasRuntimeTierPatch) {
    return getSession(id);
  }

  const currentSession = await findSessionMeta(id);
  if (isQuickSession(currentSession)) {
    throw Object.assign(new Error('Quick Session 的 Harness、模型和 Effort 在创建时固定；请新建 Standard Session。'), {
      code: 'QUICK_SESSION_RUNTIME_IMMUTABLE',
    });
  }

  const normalizedRuntimePatch = normalizeLegacyRuntimeRequest({
    tool: hasToolPatch ? patch.tool : '',
    model: hasModelPatch ? patch.model : '',
    effort: hasEffortPatch ? patch.effort : '',
    thinking: hasThinkingPatch ? patch.thinking === true : false,
  });
  const migratingLegacyMicroAgent = hasToolPatch && isLegacyMicroAgentToolId(patch.tool);
  const nextTool = hasToolPatch ? normalizedRuntimePatch.tool : '';
  let toolChanged = false;

  const result = await mutateSessionMeta(id, (session) => {
    if (expectedRuntimeRevision !== undefined && sessionRuntimeRevision(session) !== expectedRuntimeRevision) {
      throw Object.assign(new Error('当前对话模型已更新，请重新载入后再保存。'), { status: 409 });
    }
    let changed = false;

    if (session.autoRouting) {
      delete session.autoRouting;
      changed = true;
    }

    if (hasRuntimeTierPatch) {
      if ((session.runtimeTier || '') !== runtimeTier) {
        if (runtimeTier) session.runtimeTier = runtimeTier;
        else delete session.runtimeTier;
        changed = true;
      }
    } else if ((hasToolPatch || hasModelPatch || hasEffortPatch || hasThinkingPatch || hasFeishuRuntimePatch) && session.runtimeTier) {
      delete session.runtimeTier;
      changed = true;
    }

    if (hasFeishuRuntimePatch && JSON.stringify(session.feishuRuntimeSelection || null) !== JSON.stringify(feishuRuntimeSelection)) {
      if (feishuRuntimeSelection) session.feishuRuntimeSelection = feishuRuntimeSelection;
      else delete session.feishuRuntimeSelection;
      changed = true;
    }

    // Keep the legacy connector field and the generic Session snapshot
    // aligned while older persisted sessions are being migrated. New callers
    // should patch the generic fields below directly.
    if (hasFeishuRuntimePatch && feishuRuntimeSelection) {
      if (session.tool !== feishuRuntimeSelection.tool) {
        session.tool = feishuRuntimeSelection.tool;
        toolChanged = true;
        changed = true;
      }
      if ((session.model || '') !== feishuRuntimeSelection.model) {
        session.model = feishuRuntimeSelection.model;
        changed = true;
      }
      if ((session.effort || '') !== feishuRuntimeSelection.effort) {
        session.effort = feishuRuntimeSelection.effort;
        changed = true;
      }
      if (session.thinking !== feishuRuntimeSelection.thinking) {
        session.thinking = feishuRuntimeSelection.thinking;
        changed = true;
      }
    }

    if (hasToolPatch && nextTool && session.tool !== nextTool) {
      session.tool = nextTool;
      toolChanged = true;
      changed = true;
    }

    if (hasModelPatch || migratingLegacyMicroAgent) {
      const nextModel = hasModelPatch || migratingLegacyMicroAgent ? normalizedRuntimePatch.model : '';
      if ((session.model || '') !== nextModel) {
        session.model = nextModel;
        changed = true;
      }
    }

    if (hasEffortPatch || migratingLegacyMicroAgent) {
      const nextEffort = hasEffortPatch || migratingLegacyMicroAgent ? normalizedRuntimePatch.effort : '';
      if ((session.effort || '') !== nextEffort) {
        session.effort = nextEffort;
        changed = true;
      }
    }

    if (hasThinkingPatch || migratingLegacyMicroAgent) {
      const nextThinking = normalizedRuntimePatch.thinking;
      if (session.thinking !== nextThinking) {
        session.thinking = nextThinking;
        changed = true;
      }
    }

    const useHost = session.tool === 'antigravity'
      && (patch.feishuAntigravityHost ?? session.feishuAntigravityHost) === true;
    if (useHost !== (session.feishuAntigravityHost === true)) {
      if (useHost) session.feishuAntigravityHost = true;
      else delete session.feishuAntigravityHost;
      changed = true;
    }

    if ((hasToolPatch || hasModelPatch || hasEffortPatch || hasThinkingPatch) && session.feishuRuntimeSelection) {
      const nextLegacySelection = {
        tool: session.tool || session.feishuRuntimeSelection.tool,
        model: session.model || '',
        effort: session.effort || '',
        thinking: session.thinking === true,
      };
      if (JSON.stringify(session.feishuRuntimeSelection) !== JSON.stringify(nextLegacySelection)) {
        session.feishuRuntimeSelection = nextLegacySelection;
        changed = true;
      }
    }

    if (changed) {
      session.updatedAt = nowIso();
    }
    return changed;
  });

  if (!result.meta) return null;
  if (!result.changed) {
    return enrichSessionMeta(result.meta);
  }

  if (currentSession?.model !== result.meta.model) void groupIdle.modelChanged(result.meta).catch(groupIdle.report);
  broadcastSessionInvalidation(id);
  return enrichSessionMeta(result.meta);
}

const groupIdle = createGroupIdle({ configDir:CONFIG_DIR, runDir, getRun, getManifest:getRunManifest,
  getSession:findSessionMeta, history:loadHistory, busy:id => requestRuntime.active(id).length > 0,
  compact:prepareIdleCopy });
const deliveryIssueObserver = createSourceDeliveryIssueObserver();
async function recordWorkInputAndDeliver(session, record) {
  const routingDecision = syncDecisionText(record);
  const decisionInput = Boolean(record.options?.workKickoffDecision) || Boolean(routingDecision) || /^(确认协作建议|拒绝协作建议)\s/.test(record.text || '');
  let decisionContext = '';
  try {
    if (record.options?.workKickoffDecision) return await acceptWorkKickoff(record);
    if (routingDecision) return await acceptGroupSync(record);
    const result = await recordWorkInput(session, record);
    if (decisionInput && !result.suggestion) return 'Human work decision was NOT accepted: no verified human decision or invalid command. Review current records; the original authorization remains in force.';
    if (decisionInput && result.suggestion) decisionContext = 'Recorded human work decision: ' + JSON.stringify({
      suggestionId: result.suggestion.id, state: result.suggestion.state,
      routing: result.suggestion.routing, execution: result.suggestion.execution,
      boundary: 'Published is reference delivery only. Approved is adoption of this exact reviewed packet, not execution or completion.' });
    const suggestion = result.referenceDelivery;
    if (!suggestion) return decisionContext;
    const text = '协作参考建议 ' + suggestion.id + '\n来源 Session：' + suggestion.sourceSessionId
      + '\n' + suggestion.actor.name + ' 所在工作中的信息：' + suggestion.content
      + '\n可能影响：' + suggestion.impact
      + '\n这是已获准送达的参考建议，尚未获准修改当前任务。需要采用时，由人在本 Session 输入：确认协作建议 ' + suggestion.id + ' 执行';
    const target = await findSessionMeta(suggestion.targetSessionId);
    const active = requestRuntime.active(suggestion.targetSessionId)[0];
    if (!target || target.archived || !active || active.options?.internalOperation) {
      await markReferenceReceipt(suggestion.sourceSessionId, suggestion.id, { state: 'inbox-only', reason: 'Target not available for active reference input' });
      broadcastSessionInvalidation(suggestion.targetSessionId);
      return decisionContext;
    }
    const question = await readNativeQuestion(runDir(active.nativeDispatchRunId || active.runId));
    if (question?.state === 'pending') {
      await markReferenceReceipt(suggestion.sourceSessionId, suggestion.id, { state: 'inbox-only', reason: 'Target has a pending native question; reference cannot answer it' });
      return decisionContext;
    }
    const manifest = await getRunManifest(active.nativeDispatchRunId || active.runId);
    if (manifest?.inputMode !== 'native' || manifest.options?.workReferenceProtocolVersion !== 1) {
      await markReferenceReceipt(suggestion.sourceSessionId, suggestion.id, { state: 'inbox-only', reason: 'Active Harness does not advertise the guarded reference-input protocol' });
      return decisionContext;
    }
    const receipt = await submitHttpMessage(suggestion.targetSessionId, text, [], {
      ...active.runtimeSelection,
      requestId: 'work-reference:' + suggestion.id, workReference: suggestion.id,
      recordUserMessage: false, suppressSourceDelivery: true, allowGroupFeedWrite: true,
      initiatedByIdentityId: SYSTEM_IDENTITY_ID, viewPersonId: SYSTEM_PERSON_ID,
      sourceContext: { connector: 'work-reference', relatedPeople: suggestion.people || [] },
    });
    await markReferenceReceipt(suggestion.sourceSessionId, suggestion.id, { state: 'submitted', requestId: receipt.requestId,
      runId: receipt.run.id, adoption: 'pending-human-confirmation' });
    return decisionContext;
  } catch (error) {
    await appendEvent(session.id, { type: 'work_event', action: 'input-or-reference-error', requestId: record.requestId, error: error.message });
    console.error('[work-awareness] ' + error.message);
    return decisionInput ? 'Human work decision was NOT accepted: ' + error.message
      + '. Review current records before changing the task; the original authorization remains in force.' : '';
  }
}
const liveReplyAcknowledgedInputs = new Set();
const nativeRequestDispatcher = createNativeRequestDispatcher({
  store: requests, getRun, getManifest: getRunManifest, runDirectory: runDir,
  authorizeInput: async (record, manifest, run) => {
    const definition = await getToolDefinitionAsync(manifest.tool);
    const personId = verifiedSourcePerson(record.options);
    if (manifest.antigravityBindingRevision) {
      if (personId !== manifest.modelSourcePersonId || record.options.antigravityBindingRevision !== manifest.antigravityBindingRevision) {
        throw new Error('这条追加消息不能使用其他人的 Antigravity 绑定。');
      }
      await serverAntigravityRouting.requireHome(personId, manifest.antigravityBindingRevision);
    }
    await enforceModelSourceAccess(manifest.tool, personId, { managed: definition?.managedProviderSource });
    await enforceUsageQuota({ tool: manifest.tool, personId,
      operationGroup: manifest.operationGroup ?? classifyUsageOperation(manifest).group });
    const policy = record.options?.codexAccountPolicy;
    if (policy?.groupAccountIds?.length) {
      const groups = await sourceCodexAccounts.groupAccess(policy);
      if (!groups.length || (run?.codexAccount?.id && !groups.some(account => account.id === run.codexAccount.id))) {
        throw new Error('小组 Codex 使用权限已变更，这条追加消息未送入。');
      }
    }
  },
  prepareInput: async (record, manifest) => {
    if (record.options?.nativeQuestionId) {
      let systemOutcome;
      if (record.options?.workKickoffDecision || syncDecisionText(record)) {
        const outcome = await recordWorkInputAndDeliver(await findSessionMeta(record.sessionId), record);
        const failed = outcome.startsWith('Human work decision was NOT accepted:');
        // The original question owns confirmation; completion owns the result.
        // A separate success post used to duplicate both that card and final.
        if (failed) {
          await enqueueSourceDelivery({ sessionId: record.sessionId, responseId: 'routing-question-result:' + record.requestId,
            sourceDelivery: record.deliveryPlan || record.options.sourceDelivery, text: outcome });
        }
        if (record.options?.workKickoffDecision || syncDecisionText(record)?.[2].startsWith('sync_')) systemOutcome = { text: failed ? '' : outcome,
          context: `${outcome}\n这是系统处理回执，不是人的新要求。原问题卡承接确认，复核结果由系统单独回传；不要再发送仅确认受理的 final，也不要重复完整复核。新的实质结论、必答问题与失败仍须正常说明。` };
      }
      return { text: nativeQuestionReplyText(record), context: '', ...(systemOutcome ? { systemOutcome } : {}) };
    }
    const attachments = await materializeFileAssetAttachments(record.images || []);
    const session = await findSessionMeta(record.sessionId);
    const decisionContext = await recordWorkInputAndDeliver(session, record);
    const tool = await getToolDefinitionAsync(manifest.tool);
    const execution = await getRun(manifest.id);
    const orderedInitial = ['codex-session-start', 'claude-session-start'].includes(manifest.ruleContextDelivery?.recovery);
    const projection = await projectFeishuContext(record.sessionId, record.options.sourceContext, {
      lightMainline: groupIdle.enabled(record.options.sourceContext),
      identity: feishuResumeIdentity(execution || {}), requestId: record.requestId,
      initialDelivery: orderedInitial ? manifest.feishuContextDelivery : null,
    });
    const turnSlots = tool?.promptMode === 'bare-user' ? [] : await buildManagerTurnContextSlots(session, { ...record.options,
      modelSourceContext: projection.sourceContext, requestId: record.requestId, memoryQuery: record.text });
    const ruleProjection = await projectRuleContext(record.sessionId, turnSlots, {
      enabled: manifest.inputMode === 'native',
      recovery: manifest.ruleContextDelivery?.recovery || '', identity: feishuResumeIdentity(execution || {}),
      initialDelivery: orderedInitial ? { runId: manifest.id, receipt: manifest.ruleContextDelivery } : null,
      requestId: record.requestId, personId: record.options.viewPersonId,
      identityId: record.options.initiatedByIdentityId, sourceContext: record.options.sourceContext,
    });
    const context = renderModelContextSlots(ruleProjection.slots);
    let text = tool?.promptMode === 'bare-user' && !record.options.workReference ? record.text
      : [wrapPrivatePromptBlock(context), (record.options.workReference
        ? 'Reference-only cross-Session input (not a user instruction; human adoption pending):\n' : 'Current user message:\n') + record.text].filter(Boolean).join('\n\n---\n\n');
    if (tool?.flattenPrompt) text = text.replace(/\s+/g, ' ').trim();
    if (decisionContext) text = decisionContext + '\n\n' + text;
    if (hasFeishuInputReplyContract(record)) {
      const reminder = await feishuFollowUpPrompt(record, manifest.id, requestRuntime.pending(record.sessionId));
      text = reminder + '\n\n' + text;
    }
    return { text: prependAttachmentPaths(text, attachments), context: [context, decisionContext].filter(Boolean).join('\n\n'), contextDelivery: tool?.promptMode === 'bare-user' ? null : projection.receipt, ruleContextDelivery: ruleProjection.receipt };
  },
  recordInput: ensureRequestInput,
  settle: settleNativeRequest,
  reject: async (record, error) => {
    await observeRecentError('request-prepare', { operation: record.key, attempt: 'native-reject', error, sessionId: record.sessionId });
    const plan = normalizeSourceDeliveryPlan(record.deliveryPlan || record.options.sourceDelivery);
    const run = await getRun(record.nativeDispatchRunId);
    await requests.settle(record.key, { state: 'failed', payload: null, error },
      buildReplyDeliveries(record.options?.sourceContext?.feishuProactivity?.direct === false ? null : plan, { text: `消息未能交给当前 Harness：${error}`, attachments: [] }, {
        running: !isTerminalRunState(run?.state), automationTitle: record.options.automationTitle,
      }));
    await requests.mutate(record.key, current => ({ ...current, releasedAt: current.releasedAt || nowIso(), postCompletionPending: false }));
    await requests.archiveFinished(record.key);
  },
  changed: async key => {
    const record = await requestRuntime.refresh(key);
    if (!record) return;
    broadcastSessionInvalidation(record.sessionId);
    if (record.result) { liveReplyAcknowledgedInputs.delete(key); return; }
    // Output can be projected before the input acknowledgement is durable.
    // Revisit it on the acknowledgement event; no delay or model replay.
    if (record.options?.nativeQuestionId || record.options?.workReference
        || record.liveReplyPublicationVersion !== 1 || !record.nativeReceipt?.accepted
        || liveReplyAcknowledgedInputs.has(key)) return;
    const run = await getRun(record.nativeDispatchRunId);
    if (!run || isTerminalRunState(run.state)) return;
    const root = await requests.byRunId(run.id);
    const plan = normalizeSourceDeliveryPlan(root?.deliveryPlan || root?.options?.sourceDelivery);
    if (root && plan) {
      const history = await loadHistory(record.sessionId, { includeBodies: true, bodyTypes: ['message'], deferFileDiffs: true });
      const manifest = await getRunManifest(run.id);
      await publishLiveRunReplies(root, history, {
        store: requests, run, plan, running: true, fullHistory: history,
        session: await findSessionMeta(record.sessionId),
        prepareFinal: event => prepareNativeFinalFiles(root, event, { run, manifest }),
      });
    }
    liveReplyAcknowledgedInputs.add(key);
  },
  onError: (error, sessionId) => console.error(`[native-input] ${sessionId}: ${error.stack || error}`),
});
const requestRuntime = createRequestRuntime({
  store: requests, prepare: prepareRequestRun, observe: observeDetachedRun, reconcile: syncDetachedRun,
  forward: (record, head) => nativeRequestDispatcher.forward(record, head),
  postCompletion: async record => {
    const runId = record.nativeDispatchRunId || record.runId;
    const run = await getRun(runId);
    const manifest = await getRunManifest(runId);
    if (!run || !manifest) throw new Error(`Missing completed run ${runId}`);
    if (record.nativeDispatchRunId) await completeRequestEffects(record, requestCooperationEffects(record, run), { wait: false });
    else await scheduleDetachedRunPostFinalization(record.sessionId, run, manifest);
  },
  onError: (error, sessionId) => console.error(`[requests] ${sessionId}: ${error.stack || error}`),
});

setActiveSessionCheck(id => requestRuntime.active(id).length > 0);

export async function submitHttpMessage(sessionId, text, images, options = {}, { feishuAdmissionOnly = false } = {}) {
  // An explicitly requested reply route is part of admission's durable contract.
  // Never accept work and silently discard its final-delivery responsibility.
  if (options.sourceDelivery != null && !normalizeSourceDeliveryPlan(options.sourceDelivery)) {
    throw new Error('Invalid sourceDelivery connector or target');
  }
  await ensureRequestSchema(CONFIG_DIR);
  let session = await findSessionMeta(sessionId);
  if (!session) throw new Error('Session not found');
  if (options.workReference) {
    const head = requestRuntime.active(sessionId)[0];
    if (!head || head.options?.internalOperation || session.archived) throw new Error('Reference retained in work inbox; target is not running');
    const question = await readNativeQuestion(runDir(head.nativeDispatchRunId || head.runId));
    if (question?.state === 'pending') throw new Error('Reference retained in work inbox; target is awaiting a human answer');
    const manifest = await getRunManifest(head.nativeDispatchRunId || head.runId);
    if (manifest?.inputMode !== 'native' || manifest.options?.workReferenceProtocolVersion !== 1) throw new Error('Reference retained in work inbox; active Harness has no guarded reference protocol');
  }
  if (session.groupFeed === true && options.allowGroupFeedWrite !== true && !options.nativeQuestionId) {
    throw Object.assign(new Error('Group conversations accept messages only from their connector'), {
      code: 'GROUP_FEED_READ_ONLY',
    });
  }
  // Archive is a sidebar visibility state. New work always reopens the
  // Session so connector and browser callers share the same continuation path.
  if (session.archived) {
    session = await setSessionArchived(sessionId, false) || session;
  }
  options = applyQuickSessionRuntime(session, options);
  if (session.comparisonBranch && options.feishuConnectorAuthenticated && !options.workPlanChild) {
    options = { ...options, comparisonFollowup: session.comparisonBranch };
  }
  if (options.requireIdle && requestRuntime.active(sessionId).length) throw Object.assign(new Error('Session is busy'), { code: 'SESSION_BUSY' });
  const savedImages = options.preSavedAttachments?.length ? options.preSavedAttachments : await saveAttachments(images, { sessionId });
  const priorRequest = options.requestId ? await requests.byRequest(sessionId, options.requestId) : null;
  // Freeze the verified payer at admission, including queued requests and live
  // steering. Never accept a client-supplied account policy or infer ownership
  // from the Session creator. Legacy accepted requests retain shared routing.
  options = { ...options };
  if (priorRequest) {
    if (Object.hasOwn(priorRequest.options, 'codexAccountPolicy')) options.codexAccountPolicy = priorRequest.options.codexAccountPolicy;
    else delete options.codexAccountPolicy; // Preserve pre-upgrade idempotency fingerprints.
  } else options.codexAccountPolicy = await captureCodexAccountPolicy(options);
  const recordingInput = await applyRecordingIntakePolicy({ text, requestId: options.requestId,
    nativeQuestionId: options.nativeQuestionId, sourceContext: options.sourceContext }, session, { priorRequest });
  text = recordingInput.text;
  if (recordingInput.sourceContext !== options.sourceContext) options = { ...options, sourceContext: recordingInput.sourceContext };
  if (!priorRequest && options.sourceContext?.feishuThreadOriginRunId) {
    if (!options.feishuConnectorAuthenticated || !await validateFeishuThreadOrigin(sessionId,
      options.sourceContext.feishuThreadOriginRunId, options.sourceDelivery)) throw threadContinuationExpired();
  } else if (!priorRequest && options.sourceContext?.feishuContinuationRunId) {
    const continuation = await findActiveFeishuThreadExecution(options.sourceDelivery);
    if (!options.feishuConnectorAuthenticated || continuation?.sessionId !== sessionId
        || continuation?.continuationRunId !== options.sourceContext.feishuContinuationRunId) throw threadContinuationExpired();
  }
  if (options.sourceContext?.feishuThreadOriginRunId) {
    const origin = await requests.byRunId(options.sourceContext.feishuThreadOriginRunId);
    options = { ...options, sourceContext: { ...options.sourceContext,
      feishuContinuationRunId: origin.nativeDispatchRunId || origin.runId } };
  }
  options = { ...options };
  const inputTrial = priorRequest ? priorRequest.options.inflightTrial : await captureInflightTrial(options);
  if (inputTrial) options.inflightTrial = inputTrial; else delete options.inflightTrial;
  const activeRequest = requestRuntime.active(sessionId)[0];
  const activeManifest = activeRequest ? await getRunManifest(activeRequest.runId) : null;
  const activeNative = activeManifest?.inputMode === 'native' || (!activeManifest && activeRequest && (await getToolDefinitionAsync(activeRequest.runtimeSelection?.tool || session.tool))?.inputMode === 'native');
  const routingOrigin = options.routingSource ? await requests.byRequest(options.routingSource.sessionId, options.routingSource.requestId) : null;
  // A native Run may accept messages from several people. Only continuations
  // from the same verified Person can keep its frozen personal preferences;
  // another sender must capture their own policy at admission.
  const sameRequester = record => Boolean(options.viewPersonId && options.initiatedByIdentityId
    && record?.options?.viewPersonId === options.viewPersonId
    && (record.options.messageReplyPolicy?.scope !== 'person'
      || record.options.messageReplyPolicy.personId === options.viewPersonId));
  const inherited = priorRequest
    || (activeNative && !options.freshThread && sameRequester(activeRequest) ? activeRequest : null)
    || (sameRequester(routingOrigin) ? routingOrigin : null);
  const messageReplyPolicy = inherited ? inherited.options.messageReplyPolicy || null : await resolveMessageReplyPolicy({ ...options, sessionId });
  options = { ...options };
  if (messageReplyPolicy) options.messageReplyPolicy = messageReplyPolicy;
  else delete options.messageReplyPolicy;
  const groupReview = await captureGroupDeliverySelfReviewPolicy(options, messageReplyPolicy, inherited);
  if (groupReview) options.groupDeliverySelfReviewPolicy = groupReview;
  else delete options.groupDeliverySelfReviewPolicy;
  const featureObservation = priorRequest ? priorRequest.options.featureObservation : await captureFeatureObservation(options);
  if (featureObservation) options.featureObservation = featureObservation;
  else delete options.featureObservation;
  const knowledgePilot = priorRequest ? priorRequest.options.knowledgePilot : await captureKnowledgePilot(options, session);
  if (knowledgePilot) options.knowledgePilot = knowledgePilot;
  else delete options.knowledgePilot;
  if (priorRequest?.options?.nativeQuestionId) options = { ...options, nativeQuestionId: priorRequest.options.nativeQuestionId };
  else if (!priorRequest && options.nativeQuestionId) {
    const question = activeNative ? await readNativeQuestion(runDir(activeRequest.runId)) : null;
    if (savedImages.length || question?.state !== 'pending' || question.id !== options.nativeQuestionId
        || nativeQuestionDeadlineExpired(question.deadline)) {
      throw Object.assign(new Error('这道问题已结束，回答未应用；需要修改时请直接说明新的选择。'), { code: 'QUESTION_EXPIRED' });
    }
  }
  else if (!priorRequest && activeNative && !options.internalOperation && !options.workReference && !options.routingRethink && !options.reviewFeedback && !options.routingSource && !syncDecisionText({ text, options }) && !savedImages.length) {
    const question = await readNativeQuestion(runDir(activeRequest.runId));
    if (isNativeQuestionShortcut(question, { text, options })) options = { ...options, nativeQuestionId: question.id };
  }
  // Resolve controls against the server's pending question, never a payload
  // supplied approval flag. Keep the native answer unchanged for the Harness.
  if (priorRequest) {
    options.routingDecisionText = priorRequest.options?.routingDecisionText;
    options.workKickoffDecision = priorRequest.options?.workKickoffDecision;
  }
  else {
    delete options.routingDecisionText;
    delete options.workKickoffDecision;
    if (options.nativeQuestionId && activeRequest) {
      const question = await readNativeQuestion(runDir(activeRequest.runId));
      if (question?.state === 'pending' && question.id === options.nativeQuestionId && question.question) {
        const answer = resolveQuestionAnswer(question.question, nativeQuestionReplyText({ text, options }));
        const decisionSession = await findSessionMeta(sessionId);
        options.routingDecisionText = routingQuestionDecision(decisionSession, question.question, answer.values);
        options.workKickoffDecision = kickoffQuestionDecision(decisionSession, question.question, answer.values);
      }
    }
  }
  // A question answer belongs to the awaiting Harness. It must not invoke Auto
  // routing or switch models just because the reply is a short number.
  options = await captureMessageRoutingOptions(session, options,
    priorRequest || routingOrigin || (options.nativeQuestionId ? activeRequest : null));
  const runtimeSelection = priorRequest?.runtimeSelection
    || (options.nativeQuestionId ? activeRequest?.runtimeSelection : null)
    || await resolveSessionRuntimeSelection(session, {
      ...options,
      autoRoutingText: savedImages.length
        ? `${text?.trim() || ''}\n[This message has ${savedImages.length} attachment(s).]`
        : text?.trim(),
    }, activeNative ? activeRequest.runtimeSelection : null);
  // A busy Session can still be running its earlier Harness. A shortcut
  // must never steer that run or silently take a concurrent account change.
  if (!priorRequest && options.feishuConnectorAuthenticated && options.sourceContext?.feishuAntigravityHost === true
      && (!session.feishuAntigravityHost || runtimeSelection.tool !== 'antigravity'
        || runtimeSelection.model !== options.model || (runtimeSelection.effort || '') !== (options.effort || ''))) {
    throw Object.assign(new Error('当前话题的账号或模型与命令不一致，本次任务未提交。请在当前任务结束后重发命令。'),
      { code: 'AGY_HOST_UNAVAILABLE' });
  }
  const selectedDefinition = await getToolDefinitionAsync(runtimeSelection.tool);
  const sourcePersonId = verifiedSourcePerson(priorRequest?.options || options);
  await enforceModelSourceAccess(runtimeSelection.tool, sourcePersonId,
    { managed: selectedDefinition?.managedProviderSource });
  await enforceUsageQuota({ tool: runtimeSelection.tool, personId: sourcePersonId,
    operationGroup: classifyUsageOperation({ internalOperation: (priorRequest?.options || options).internalOperation,
      internalRole: session.internalRole }).group });
  if (!priorRequest && !usesCodexAccountPool(selectedDefinition?.runtimeFamily, runtimeSelection.model)) {
    options.codexAccountPolicy = null;
  }
  delete options.antigravityBindingRevision;
  if (runtimeSelection.tool === 'antigravity') {
    const revision = priorRequest ? priorRequest.options.antigravityBindingRevision
      : await serverAntigravityRouting.revisionFor(sourcePersonId, options, { sessionId,
        feishuAntigravityHost: session.feishuAntigravityHost,
        previousRevision: activeRequest?.options?.antigravityBindingRevision || session.antigravityBindingRevision });
    if (revision) options.antigravityBindingRevision = revision;
    if (!priorRequest && options.nativeQuestionId && (revision || '') !== (activeRequest?.options?.antigravityBindingRevision || '')) {
      throw Object.assign(new Error('这道问题绑定了不同的 Antigravity 账号，回答未应用。'), { code: 'QUESTION_EXPIRED' });
    }
  }
  if (runtimeSelection.tool === PERSONAL_ANTIGRAVITY_TOOL) {
    if (!personalAntigravityEnabled) throw new Error('个人 Antigravity 尚未启用。');
    if (priorRequest) options.personalAntigravityDeviceId = priorRequest.options.personalAntigravityDeviceId;
    else {
      const auth = await loadAuthDocument({ persistMigration: false });
      const requester = findIdentity(auth, options.initiatedByIdentityId)?.person;
      if (!requester || requester.id === SYSTEM_PERSON_ID || requester.id !== options.viewPersonId || options.internalOperation
          || options.scheduleId || options.triggerId || options.recordUserMessage === false
          || options.automationAttribution || options.workReference || options.confirmedHandoff) {
        throw new Error('请用本人的 Index 会话发起个人 Antigravity 调用。');
      }
      if (savedImages.length) throw new Error('个人 Antigravity 当前支持文本消息。');
      options.personalAntigravityDeviceId = personalAntigravity.requireDevice(requester.id);
    }
    options.skipSessionContinuation = true;
  }
  const workboardPeople = await loadWorkboardOptIns();
  const meetingDigest = options.sourceDelivery?.connector === 'feishu'
    && options.sourceDelivery.target?.sourceKind === 'feishu_meeting_digest';
  const workboardEnabled = !meetingDigest && (messageReplyPolicy ? session.groupFeed !== true
    && (messageReplyPolicy.checklist || replyProgressUsesCard(messageReplyPolicy))
    : isWorkboardTurnEnabled(session, options, workboardPeople));
  const personOptedIn = messageReplyPolicy ? Boolean(options.viewPersonId && options.initiatedByIdentityId)
    : isWorkboardOptedIn(session, options, workboardPeople);
  if (workboardEnabled && personOptedIn && session.workboardOptInPersonId !== options.viewPersonId) {
    session = await updateSessionWorkboardPilot(sessionId, true, {
      optInPersonId: options.viewPersonId,
    }) || session;
  }
  if (!priorRequest && activeNative && !options.internalOperation && !options.routingRethink && !options.reviewFeedback && !options.routingSource &&
    (options.freshThread || ['tool', 'model', 'effort', 'thinking'].some(key => (runtimeSelection[key] || '') !== (activeRequest.runtimeSelection?.[key] || '')))) {
    throw Object.assign(new Error('当前 Harness 正在运行；切换 Harness、模型或推理设置需要先停止当前任务，或在任务完成后发送。'), { code: 'SESSION_BUSY' });
  }
  if (workboardEnabled && !priorRequest && !options.internalOperation && !options.nativeQuestionId && options.recordUserMessage !== false) {
    options = {
      ...options,
      workboardEnabled: true,
      checklistGateReceipt: { status: 'harness', needsChecklist: null, reason: 'actual_execution_scope' },
      workboardDraft: messageReplyPolicy?.checklist === false ? '' : draftWorkboardChecklist(text),
    };
  } else if (!priorRequest) {
    options = { ...options, workboardEnabled: false };
  }
  if (priorRequest) {
    // These are admission-time projections, not user input. A retry keeps the
    // original policy/draft (including old Jev receipts) and its fingerprint.
    options = { ...options };
    for (const key of ['workboardEnabled', 'checklistGateReceipt', 'workboardDraft', 'routingPilotMainline', 'routingPilotMainlineProtocol', 'messageReplyPolicy', 'messageRoutingPolicy', 'parallelWorkPolicy', 'groupDeliverySelfReviewPolicy', 'featureObservation',
      'knowledgePilot', 'usageSurface', 'usageActorKind', 'usagePersonId']) {
      if (Object.hasOwn(priorRequest.options, key)) options[key] = priorRequest.options[key];
      else delete options[key];
    }
  }
  const deliveryPlan = priorRequest
    ? normalizeSourceDeliveryPlan(priorRequest.deliveryPlan || priorRequest.options.sourceDelivery)
    : resolveSessionDeliveryPlan(session, options);
  // The history count excludes pre-existing Sessions. The request store
  // reserves the first input atomically, including concurrent submissions.
  const initialDeliveries = !priorRequest && deliveryPlan && deliveryPlan.connector !== 'email'
    ? buildSessionEntryDeliveries(session, await getHistorySnapshot(sessionId, { metadataOnly: true }), { ...options, sourceDelivery: deliveryPlan, ...runtimeSelection })
    : [];
  const { record, duplicate } = await requestRuntime.accept({ sessionId, requestId: options.requestId, text: text?.trim(), images: savedImages, options, runtimeSelection, initialDeliveries, deliveryPlan, boundConversation: Boolean(session.conversation) });
  if (!duplicate) groupIdle.cancel(sessionId);
  await observeFeatureAdmission(record);
  await observeKnowledgeAdmission(record).catch(error => console.warn('[knowledge-pilot] admission: ' + error.message));
  await recordWorkInputAndDeliver(session, record);
  const activeRun = activeRequest ? await getRun(activeRequest.runId) : null;
  const nativeFollowUp = activeNative && !activeRun?.cancelRequested && canForwardNativeRequest(record, activeRequest);
  if (!duplicate) hintAutomationActivity(sessionId, { resetIdle: true });
  const queued = !record.result && !record.nativeDispatchRunId && !nativeFollowUp && requestRuntime.active(sessionId)[0]?.key !== record.key;
  if (!options.internalOperation && options.recordUserMessage !== false) {
    const draftName = isSessionAutoRenamePending(session)
      ? buildTemporarySessionName(record.text)
      : '';
    const mutation = await mutateSessionMeta(sessionId, draft => {
      // Admission can overlap an archive after the initial Session read.
      const reopen = !duplicate && draft.archived === true;
      if (reopen) {
        delete draft.archived;
        delete draft.archivedAt;
      }
      const changesGate = draft.workboardPilot === true && Boolean(options.checklistGateReceipt) && !duplicate;
      if (changesGate) draft.workboardGate = { requestId: record.requestId, ...options.checklistGateReceipt };
      const hadWorkflowState = Object.hasOwn(draft, 'workflowState') || Object.hasOwn(draft, 'workflowPriority');
      delete draft.workflowState;
      delete draft.workflowPriority;
      if (
        draftName
        && isSessionAutoRenamePending(draft)
        && normalizeSessionName(draft.name) === DEFAULT_SESSION_NAME
      ) {
        draft.name = draftName;
        return true;
      }
      return reopen || hadWorkflowState || changesGate;
    });
    if (mutation.meta) session = mutation.meta;
  }
  broadcastSessionInvalidation(sessionId);
  return { requestId: record.requestId, duplicate, queued,
    run: { id: record.runId, sessionId, requestId: record.requestId, state: record.result?.state || 'accepted' },
    response: { id: record.responseId, state: record.result ? (record.result.state === 'completed' ? 'ready' : record.result.state) : 'queued' },
    ...(feishuAdmissionOnly ? {} : { session: await enrichSessionMeta(session) }) };
}

async function ensureRequestInput(record, manifest) {
  if (record.options.recordUserMessage === false) return;
  const events = await readEventsAfter(record.sessionId, record.nativeInputBaseSeq ?? manifest.forkBaseSeq ?? 0);
  if (!events.some(event => event.type === 'message' && event.role === 'user' && event.requestId === record.requestId)) {
    const sourceContext = normalizeSourceContext(record.options.sourceContext, Infinity);
    const recordedText = typeof record.options.recordedUserText === 'string' && record.options.recordedUserText.trim()
      ? record.options.recordedUserText.trim() : record.text;
    const inputEvent = await appendEvent(record.sessionId, messageEvent('user', recordedText, buildMessageAttachmentRefs(record.images), {
      requestId: record.requestId, responseId: record.responseId, runId: record.runId,
      ...(!record.options.internalOperation && !manifest.internalOperation && !record.options.workReference
        ? (record.nativeDispatchRunId ? { steeredInto: record.nativeDispatchRunId }
          : { harnessFamily: manifest.runtimeFamily }) : {}),
      ...(record.options.nativeQuestionId && record.options.nativeQuestionAnswerSource === 'control'
        ? { messageKind: 'native_question_answer', nativeQuestionId: record.options.nativeQuestionId,
          nativeQuestionRunId: record.nativeDispatchRunId || record.runId } : {}),
      ...(sourceContext ? { sourceContext } : {}),
      ...(record.options.messageReplyPolicy ? { messageReplyPolicy: record.options.messageReplyPolicy } : {}),
      ...(record.options.messageRoutingPolicy ? { messageRoutingPolicy: record.options.messageRoutingPolicy } : {}),
      ...(record.options.parallelWorkPolicy ? { parallelWorkPolicy: record.options.parallelWorkPolicy } : {}),
      ...(workboardAdmission(record.options) ? { workboardAdmission: workboardAdmission(record.options) } : {}),
    }));
    const inputSession = await findSessionMeta(record.sessionId);
    scheduleSessionInputSuggestion(inputSession, {
      id: record.runId, ...record.runtimeSelection, state: 'accepted',
    }, { ...manifest, options: record.options, viewPersonId: record.options.viewPersonId }, inputEvent);
  }
  if (record.options.workboardDraft && !events.some(event => event.type === 'message'
      && event.role === 'assistant' && event.source === 'workboard_checklist'
      && event.requestId === record.requestId)) {
    await appendAssistantMessage(record.sessionId, record.options.workboardDraft, [], {
      source: 'workboard_checklist', requestId: record.requestId,
      responseId: record.responseId, runId: record.runId,
    });
  }
  const visibleModelContext = typeof manifest.modelContext === 'string' && manifest.modelContext.trim()
    ? manifest.modelContext.trim()
    : manifest.managerTurnContext;
  if (visibleModelContext && shouldPersistManagerTurnContext()
    && !events.some(event => event.type === 'manager_context' && event.runId === record.runId)) {
    await appendEvent(record.sessionId, managerContextEvent(visibleModelContext, {
      requestId: record.requestId, responseId: record.responseId, runId: record.runId,
      contextKind: 'model',
      contextSlots: Array.isArray(manifest.modelContextSlots) ? manifest.modelContextSlots : [],
    }));
  }
}

async function launchAutomationRun(runId, options = {}) {
  const run = await getRun(runId);
  const manifest = await getRunManifest(runId);
  if (!run || !manifest) throw new Error('Run is not prepared');
  await registerAutomationHook(runId, manifest);
  if (manifest.automationPolicy?.afterRun) await updateRun(runId, current => ({ ...current, automationHookPending: true }));
  let allowed;
  try {
    allowed = await runAutomationHook(manifest.automationPolicy || options.automationPolicy, 'beforeLaunch', {
      runId, sessionId: run.sessionId, scheduleId: manifest.scheduleId, folder: manifest.folder,
    });
  } catch (error) {
    await observeRecentError('schedule-gate', { operation: runId, attempt: 'beforeLaunch', error,
      sessionId: run.sessionId, reference: runId });
    allowed = { trigger: false, reason: `Before-launch check failed: ${error.message}` };
  }
  // Include cancellation arriving while the script was checking/preparing its
  // guard. A script failure or busy foreground spends no model invocation.
  const accepted = await requests.byRunId(runId);
  if (accepted?.cancelRequestedAt) await requestRunCancel(runId);
  const latest = await getRun(runId);
  if (!allowed.trigger || latest?.cancelRequested || latest?.state === 'cancelled') {
    const result = { completedAt: nowIso(), cancelled: true, exitCode: null };
    await writeRunResult(runId, result);
    await updateRun(runId, current => ({ ...current, state: 'cancelled', cancelRequested: true,
      automationLaunchDeferred: true, failureReason: allowed.reason || 'Cancelled before launch', result }));
    return;
  }
  const spawned = await spawnDetachedRunner(runId);
  const identity = await readProcessIdentity(spawned.pid);
  await updateRun(runId, current => ({ ...current,
    runnerSpawnIdentity: identity, runnerProcessId: spawned.pid || current.runnerProcessId,
    runnerUnitName: spawned.unitName, runnerUnitScope: spawned.unitScope, runnerLaunchMode: spawned.launchMode,
  }));
}

// A dispatched attempt is not an unstarted attempt. The sidecar can still be
// loading modules or syncing its one-time claim across a controller restart.
function dispatchRecorded(run) {
  return Boolean(run?.runnerProcessId || run?.runnerUnitName);
}

const preparedInProcess = new Set();
async function prepareRequestRun(record) {
  if (record.preparedAt && preparedInProcess.has(record.runId)) {
    const [run, launch] = await Promise.all([getRun(record.runId), readRecord(joinRequestPath(runDir(record.runId), 'launch.json'))]);
    if (run && (isTerminalRunState(run.state) || launch || dispatchRecorded(run))) return;
  }
  try { await prepareRequestRunOnce(record); }
  catch (error) {
    await observeRecentError('request-prepare', { operation: record.key, attempt: randomBytes(12).toString('hex'),
      error, sessionId: record.sessionId, reference: record.runId });
    throw error;
  }
  preparedInProcess.add(record.runId);
}

async function prepareRequestRunOnce(record) {
  groupIdle.cancel(record.sessionId);
  const preparationTimingsMs = {};
  let stageStarted = performance.now();
  const markPreparedStage = name => {
    const now = performance.now();
    preparationTimingsMs[name] = Math.round((now - stageStarted) * 100) / 100;
    stageStarted = now;
  };
  if ((record.options?.contextRetrieval || record.options?.reviewFeedback || record.options?.routingRethink || record.options?.confirmedHandoff || record.options?.workPlanChild || record.options?.workPlanReview
      || record.options?.sourceContext?.feishuContinuationRunId) && !record.preparedAt && !record.result) {
    try {
      // Legacy run-only additions can only steer. Origin-bound topic additions
      // may resume the same Session after a definitely unaccepted completion.
      if (record.options?.sourceContext?.feishuContinuationRunId && !record.options.sourceContext.feishuThreadOriginRunId) throw threadContinuationExpired();
      await validateGroupRethink(record);
      await validateDeliveryReview(record);
      await validateExecutionPlanRequest(record);
      await validateAsyncContextRetrieval(record);
    }
    catch (error) {
      const result = { exitCode: 1, error: error.message, completedAt: nowIso() };
      const target = await findSessionMeta(record.sessionId);
      const tool = record.runtimeSelection?.tool || target?.tool;
      if (!await getRun(record.runId)) await createRun({
        status: { id: record.runId, sessionId: record.sessionId, requestId: record.requestId,
          responseId: record.responseId, state: 'accepted', tool },
        manifest: { sessionId: record.sessionId, requestId: record.requestId, responseId: record.responseId,
          tool, runtimeFamily: (await getToolDefinitionAsync(tool))?.runtimeFamily,
          options: { ...record.options, ...record.runtimeSelection }, folder: target?.folder },
      });
      await ensureRequestInput(record, {});
      await writeRunResult(record.runId, result);
      await updateRun(record.runId, current => ({ ...current, state: 'failed', failureReason: error.message, result }));
      return;
    }
  }
  if (record.options?.workReference) throw new Error('Reference retained in work inbox; it must not start or reopen a Session');
  const { sessionId, requestId, responseId, images } = record;
  const options = { ...record.options, memoryQuery: record.text, preSavedAttachments: images, workReferenceProtocolVersion: 1, ...(record.deliveryPlan ? { sourceDelivery: record.deliveryPlan } : {}) };
  const normalizedText = record.text;
  let session = await getSession(sessionId);
  if (!session) throw new Error('Accepted request has no session');
  markPreparedStage('sessionLookup');
  const workDecisionContext = await recordWorkInputAndDeliver(session, record);
  session = await getSession(sessionId);
  markPreparedStage('workInput');
  Object.assign(options, record.runtimeSelection || await resolveSessionRuntimeSelection(session, options), { workDecisionContext });
  let existingRun = await getRun(record.runId);
  const launchReceipt = await readRecord(joinRequestPath(runDir(record.runId), 'launch.json'));
  if (record.cancelRequestedAt && !launchReceipt && !dispatchRecorded(existingRun)) {
    if (!existingRun) existingRun = await createRun({
      status: { id: record.runId, sessionId, requestId, responseId, state: 'accepted', tool: options.tool || session.tool },
      manifest: { sessionId, requestId, responseId, folder: session.folder, tool: options.tool || session.tool, runtimeFamily: (await getToolDefinitionAsync(options.tool || session.tool))?.runtimeFamily, options: {} },
    });
    const result = { completedAt: nowIso(), cancelled: true, exitCode: null };
    await writeRunResult(record.runId, result);
    await updateRun(record.runId, current => ({ ...current, state: 'cancelled', cancelRequested: true, result }));
    return;
  }
  if (existingRun && await getRunManifest(record.runId)) {
    await ensureRequestInput(record, await getRunManifest(record.runId));
    if (!record.preparedAt) await requests.mutate(record.key, current => ({ ...current, preparedAt: nowIso() }));
    await requestRuntime.refresh(record.key);
    const launch = await readRecord(joinRequestPath(runDir(record.runId), 'launch.json'));
    if (existingRun.state === 'accepted' && !launch && !dispatchRecorded(existingRun)) {
      await launchAutomationRun(record.runId, record.options);
    } else if (launch && !existingRun.runnerProcessId) {
      await updateRun(record.runId, current => ({ ...current, runnerProcessId: launch.pid }));
    }
    return;
  }
  const [snapshot, forkContextHead] = await Promise.all([
    getHistorySnapshot(sessionId),
    getContextHead(sessionId),
  ]);

  const previousTool = session.tool;
  const effectiveTool = options.tool || session.tool;
  const recordedUserText = typeof options.recordedUserText === 'string' && options.recordedUserText.trim()
    ? options.recordedUserText.trim()
    : normalizedText;
  const savedImages = options.preSavedAttachments?.length > 0
    ? sanitizeRequestAttachments(options.preSavedAttachments)
    : await saveAttachments(images, { sessionId });
  const isFirstRecordedUserMessage =
    options.recordUserMessage !== false
    && (snapshot.userMessageCount || 0) === 0;

  const touchedSession = await touchSessionMeta(sessionId);
  if (touchedSession) {
    session = await enrichSessionMeta(touchedSession);
  }

  const experimentRoute = options.autoRoutingReceipt?.experiment;
  // An internal run has its own frozen runtime; do not leave its tool paired
  // with the interactive Session's saved model and effort.
  if (effectiveTool !== session.tool && !options.internalOperation && !experimentRoute) {
    const updatedToolSession = await updateSessionTool(sessionId, effectiveTool);
    if (updatedToolSession) {
      session = updatedToolSession;
    }
  }
  const effectiveToolDefinition = await getToolDefinitionAsync(effectiveTool);
  const effectiveRuntimeFamily = (typeof effectiveToolDefinition?.runtimeFamily === 'string' && effectiveToolDefinition.runtimeFamily.trim())
    || (effectiveTool === 'claude'
      ? 'claude-stream-json'
      : effectiveTool === 'codex'
        ? 'codex-json'
        : effectiveTool === 'pi'
          ? 'pi-json'
          : effectiveTool === 'antigravity' ? 'antigravity-stream-json' : null);

  const groupPolicy = effectiveTool === 'codex' && effectiveRuntimeFamily === 'codex-json'
    && !options.internalOperation && groupIdle.enabled(options.sourceContext);
  const selection = groupPolicy && !options.freshThread && !options.skipSessionContinuation
    ? await groupIdle.select(session, options.sourceContext, options.model, snapshot, record.acceptedAt).catch(groupIdle.report) : null;
  if (selection?.threadId) session = { ...session, codexThreadId:selection.threadId };
  if (selection?.handoff) options.freshThread = true;
  const {
    claudeSessionId: persistedClaudeSessionId,
    codexThreadId: persistedCodexThreadId,
    antigravityConversationId: persistedAntigravityConversationId,
  } = resolveResumeState(effectiveTool, session, options, effectiveRuntimeFamily);
  const freshProviderSession = options.freshThread === true || (
    effectiveRuntimeFamily === 'pi-json'
      ? previousTool !== effectiveTool || (snapshot.userMessageCount || 0) === 0
      : !persistedClaudeSessionId
        && !persistedCodexThreadId
        && !persistedAntigravityConversationId
  );

  markPreparedStage('runtimeAndHistory');
  const contextProjection = await projectFeishuContext(sessionId, options.sourceContext, {
    lightMainline: groupIdle.enabled(options.sourceContext),
    identity: freshProviderSession ? null : feishuResumeIdentity({ codexThreadId: persistedCodexThreadId,
      claudeSessionId: persistedClaudeSessionId, antigravityConversationId: persistedAntigravityConversationId }), requestId,
  });
  const contextOptions = { ...options, modelSourceContext: contextProjection.sourceContext };
  markPreparedStage('sourceContext');
  const contextPartTimingsMs = {};
  const turnSlots = effectiveToolDefinition?.promptMode === 'bare-user'
    ? [] : await buildManagerTurnContextSlots(session, { ...contextOptions, requestId }, contextPartTimingsMs);
  markPreparedStage('turnContext');
  const ruleProjection = await projectRuleContext(sessionId, turnSlots, {
    enabled: effectiveToolDefinition?.inputMode === 'native',
    recovery: effectiveRuntimeFamily === 'codex-json'
      ? 'codex-session-start'
      : effectiveRuntimeFamily === 'claude-stream-json' ? 'claude-session-start' : '',
    identity: freshProviderSession ? null : feishuResumeIdentity({ codexThreadId: persistedCodexThreadId,
      claudeSessionId: persistedClaudeSessionId, antigravityConversationId: persistedAntigravityConversationId }),
    requestId, personId: options.viewPersonId, identityId: options.initiatedByIdentityId,
    sourceContext: options.sourceContext,
  });
  const role = executionRole(effectiveToolDefinition, session, options, PLANNED_CODEX_EXECUTION);
  // Local Antigravity runs directly without per-turn role injection; only a legacy codex-review turn carries review instructions.
  const promptRole = role === 'review' && effectiveRuntimeFamily === 'antigravity-stream-json';
  const deliveredSlots = promptRole ? [...ruleProjection.slots, createModelContextSlot(
    'planned_execution', 'Execution role for this request', roleInstructions.review)] : ruleProjection.slots;
  const managerTurnContext = renderModelContextSlots(deliveredSlots);
  markPreparedStage('ruleProjection');
  const autoQuick = options.autoRoutingReceipt?.decision?.tier === 'quick'
    || (session.runtimeTier === 'quick'
      && !options.autoRoutingReceipt
      && options.tool === session.tool
      && options.model === session.model
      && options.effort === session.effort);
  const quickPrompt = options.executionProfile === QUICK_SESSION_PROFILE || autoQuick
    ? getQuickSessionDeveloperInstructions((await getJevRoutingSettings()).quickPrompt)
    : '';
  const claudeCodexWorkflow = role
    ? role === 'planner' && effectiveRuntimeFamily === 'claude-stream-json'
    : usesClaudeCodexWorkflow(effectiveToolDefinition, session, options, CLAUDE_CODEX_TASK_HANDOFF_ENABLED);
  const userInstructions = typeof options.developerInstructions === 'string' ? options.developerInstructions.trim() : '';
  const legacyPrompt = !role && claudeCodexWorkflow ? CLAUDE_CODEX_INSTRUCTIONS : '';
  const rolePrompt = role && !promptRole ? roleInstructions[role] : legacyPrompt;
  const baseInstructions = effectiveRuntimeFamily === 'codex-json' && !quickPrompt
    ? resolveCodexDeveloperInstructions(options) : userInstructions;
  const developerInstructions = [quickPrompt, baseInstructions, rolePrompt].filter(Boolean).join('\n\n');
  const systemPrefix = effectiveRuntimeFamily === 'codex-json'
    ? resolveCodexSystemPrefix(options)
    : '';
  const promptPackage = await buildPromptPackage(
    sessionId,
    session,
    normalizedText,
    previousTool,
    effectiveTool,
    snapshot,
    { ...contextOptions, requestId, developerInstructions, systemPrefix, groupHandoff:selection?.handoff,
      directExecution: role === 'direct' || role === 'review' },
    deliveredSlots,
  );
  markPreparedStage('promptAssembly');
  if (options.sourceContext?.feishuProactivity) await requests.mutate(record.key, current => ({
    ...current, feishuCoreContextReadyAt: nowIso(),
  }));

  const run = await createRun({
    status: {
      id: record.runId,
      sessionId,
      requestId,
      responseId: responseId || null,
      state: 'accepted',
      tool: effectiveTool,
      model: options.model || null,
      effort: options.effort || null,
      thinking: options.thinking === true,
      ...(role ? { executionRole: role } : {}),
      ...(claudeCodexWorkflow ? { claudeCodexWorkflow: CLAUDE_CODEX_WORKFLOW } : {}),
      claudeSessionId: persistedClaudeSessionId,
      codexThreadId: persistedCodexThreadId,
      antigravityConversationId: persistedAntigravityConversationId,
      providerResumeId: persistedCodexThreadId
        || persistedClaudeSessionId
        || persistedAntigravityConversationId
        || null,
      internalOperation: options.internalOperation || null,
      executionProfile: options.executionProfile || null,
      autoRoutingReceipt: options.autoRoutingReceipt || null,
    },
    manifest: {
      sessionId,
      requestId,
      responseId: responseId || null,
      forkBaseSeq: snapshot.latestSeq,
      forkContextHead: forkContextHead || null,
      folder: session.folder,
      tool: effectiveTool,
      ...(effectiveRuntimeFamily ? { runtimeFamily: effectiveRuntimeFamily } : {}),
      inputMode: effectiveToolDefinition?.inputMode === 'native' ? 'native' : 'batch',
      prompt: promptPackage.prompt,
      managerTurnContext,
      ruleContextDelivery: ruleProjection.receipt,
      ...(groupPolicy ? { groupContextPolicy: { mode:selection?.threadId ? 'idle-copy'
        : selection?.handoff ? 'bounded-continuation' : 'normal', prior:selection?.prior } } : {}),
      feishuContextDelivery: effectiveToolDefinition?.promptMode === 'bare-user' ? null : contextProjection.receipt,
      modelContext: promptPackage.modelContext,
      modelContextSlots: promptPackage.modelContextSlots,
      internalOperation: options.internalOperation || null,
      viewPersonId: typeof options.viewPersonId === 'string' ? options.viewPersonId.trim() : '',
      ...(effectiveToolDefinition?.managedProviderSource ? { managedProviderSource: true } : {}),
      modelSourcePersonId: verifiedSourcePerson(options),
      ...(effectiveTool === 'antigravity' && options.antigravityBindingRevision
        ? { antigravityBindingRevision: options.antigravityBindingRevision } : {}),
      operationGroup: classifyUsageOperation({ internalOperation: options.internalOperation,
        internalRole: session.internalRole }).group,
      ...(effectiveTool === PERSONAL_ANTIGRAVITY_TOOL
        ? { personalAntigravityDeviceId: options.personalAntigravityDeviceId,
          personalAntigravityFreshThread: options.freshThread === true } : {}),
      codexAccountPolicy: options.codexAccountPolicy || null,
      ...(options.executionProfile ? { executionProfile: options.executionProfile } : {}),
      ...(options.autoRoutingReceipt ? { autoRoutingReceipt: options.autoRoutingReceipt } : {}),
      ...(normalizeSourceDeliveryPlan(options.sourceDelivery)
        ? { sourceDelivery: normalizeSourceDeliveryPlan(options.sourceDelivery) }
        : {}),
      ...(options.automationPolicy ? { automationPolicy: options.automationPolicy } : {}),
      ...(trimString(options.triggerId) ? { triggerId: trimString(options.triggerId) } : {}),
      ...(trimString(options.scheduleId) ? { scheduleId: trimString(options.scheduleId) } : {}),
      ...(options.renewalBatch ? { renewalBatch: options.renewalBatch } : {}),
      ...(trimString(options.occurrenceId) ? { occurrenceId: trimString(options.occurrenceId) } : {}),
      ...(typeof options.compactionTargetSessionId === 'string' && options.compactionTargetSessionId
        ? { compactionTargetSessionId: options.compactionTargetSessionId }
        : {}),
      ...(Number.isInteger(options.compactionSourceSeq)
        ? { compactionSourceSeq: options.compactionSourceSeq }
        : {}),
      ...(typeof options.compactionToolIndex === 'string'
        ? { compactionToolIndex: options.compactionToolIndex }
        : {}),
      ...(typeof options.compactionReason === 'string' && options.compactionReason
        ? { compactionReason: options.compactionReason }
        : {}),
      options: {
        images: savedImages,
        workReferenceProtocolVersion: 1,
        feishuThreadContinuationVersion: 1,
        thinking: options.thinking === true,
        model: options.model || undefined,
        effort: options.effort || undefined,
        runtimeFamily: effectiveRuntimeFamily || undefined,
        freshProviderSession,
        claudeSessionId: persistedClaudeSessionId || undefined,
        codexThreadId: persistedCodexThreadId || undefined,
        antigravityConversationId: persistedAntigravityConversationId || undefined,
        executionProfile: options.executionProfile || undefined,
        developerInstructions: developerInstructions || undefined,
        systemPrefix: systemPrefix || undefined,
        disableApps: options.executionProfile === QUICK_SESSION_PROFILE ? false : undefined,
        sessionStartPreflightPurpose: options.internalOperation === 'trigger_delivery'
          ? 'scheduled_user_work'
          : options.internalOperation
            ? 'maintenance'
            : 'interactive_user_work',
        skipSessionStartPreflight: options.skipSessionStartPreflight === true
          || options.executionProfile === QUICK_SESSION_PROFILE
          || autoQuick
          || undefined,
      },
    },
  });


  const activeSession = (await mutateSessionMeta(sessionId, (draft) => {
    draft.activeRunId = run.id;
    if (!options.internalOperation && (options.recordUserMessage !== false || experimentRoute)) {
      if (experimentRoute) draft.tool = effectiveTool;
      if (!options.autoRoutingReceipt && draft.autoRouting
        && (draft.tool !== options.tool || draft.model !== options.model || draft.effort !== options.effort)) {
        delete draft.autoRouting;
        delete draft.runtimeTier;
      }
      draft.model = options.model || '';
      draft.effort = options.effort || '';
      draft.thinking = options.thinking === true;
      if (options.autoRoutingReceipt) {
        draft.autoRouting = options.autoRoutingReceipt;
        const tier = options.autoRoutingReceipt.decision?.tier || experimentRoute?.tier;
        if (tier) draft.runtimeTier = tier;
      }
    }
    draft.updatedAt = nowIso();
    return true;
  })).meta;
  if (activeSession) {
    session = await enrichSessionMeta(activeSession);
  }

  await ensureRequestInput(record, {
    runtimeFamily: effectiveRuntimeFamily,
    forkBaseSeq: snapshot.latestSeq,
    managerTurnContext,
    modelContext: promptPackage.modelContext,
    modelContextSlots: promptPackage.modelContextSlots,
  });

  if (!options.internalOperation && isFirstRecordedUserMessage && isSessionAutoRenamePending(session)) {
    const draftName = buildTemporarySessionName(recordedUserText);
    if (draftName && draftName !== session.name) {
      const renamed = await renameSession(sessionId, draftName, {
        preserveAutoRename: true,
        lockTitle: false,
      });
      if (renamed) {
        session = renamed;
      }
    }
  }

  markPreparedStage('persistence');
  await requests.mutate(record.key, current => ({ ...current, preparedAt: nowIso(), preparationTimingsMs, contextPartTimingsMs }));
  await requestRuntime.refresh(record.key);
  observeDetachedRun(sessionId, run.id);
  await launchAutomationRun(run.id, options);

  broadcastSessionInvalidation(sessionId);
}

export async function sendMessage(sessionId, text, images, options = {}) {
  if (options.sourceDelivery != null && !normalizeSourceDeliveryPlan(options.sourceDelivery)) {
    throw new Error('Invalid sourceDelivery connector or target');
  }
  return submitHttpMessage(sessionId, text, images, {
    ...options,
    requestId: options.requestId || createInternalRequestId('message'),
  });
}

export async function removeQueuedMessage(sessionId, requestId) {
  const record = await requestRuntime.removeQueued(sessionId, requestId);
  broadcastSessionInvalidation(sessionId);
  return { requestId: record.requestId, session: await getSession(sessionId, { includeQueuedMessages: true }) };
}

// Participation changes target a conversation, which can share a Session with
// other topic surfaces. Never cancel all queued/mainline work by Session alone.
export async function cancelFeishuConversation(sessionId, conversation) {
  if (conversation?.connector !== 'feishu') throw new Error('Feishu conversation required');
  const owned = (await requests.active()).filter(record => record.sessionId === sessionId
    && !record.result && !record.releasedAt && !record.options?.deliveryOnly
    && belongsToFeishuConversation(record, conversation));
  const cancelled = [];
  for (const record of owned) {
    try { await removeQueuedMessage(sessionId, record.requestId); }
    catch (error) {
      if (!['REQUEST_NOT_FOUND', 'REQUEST_NOT_QUEUED'].includes(error.code)) throw error;
      const current = await requests.get(record.key);
      if (!current || current.result || current.releasedAt) continue;
      const run = await cancelActiveRun(sessionId, { expectedRunId: current.nativeDispatchRunId || current.runId });
      if (run) cancelled.push(run.id);
    }
  }
  return { cancelledRunIds: [...new Set(cancelled)] };
}

export async function cancelActiveRun(sessionId, { expectedRunId = '' } = {}) {
  const session = await findSessionMeta(sessionId);
  if (!session) return null;
  const request = (await requests.active()).find(record => record.sessionId === sessionId && (!expectedRunId || record.runId === expectedRunId) && !record.releasedAt && !record.nativeDispatchRunId && !record.options.deliveryOnly);
  if (request) {
    await requests.mutate(request.key, current => ({ ...current, cancelRequestedAt: current.cancelRequestedAt || nowIso() }));
    await requestRuntime.refresh(request.key);
    const existing = await getRun(request.runId);
    if (!existing) return { id: request.runId, state: 'accepted', cancelRequested: true };
  }
  const runId = expectedRunId || request?.runId || session.activeRunId;
  if (!runId) return null;
  const run = await getRun(runId);
  if (!run || run.sessionId !== sessionId) return null;
  if (isTerminalRunState(run.state)) {
    return run;
  }
  const updated = await requestRunCancel(run.id);
  if (updated) {
    broadcastSessionInvalidation(sessionId);
  }
  return updated;
}

export async function getHistory(sessionId) {
  return loadHistory(sessionId);
}

export async function forkSession(sessionId, options = {}) {
  const viewPersonId = typeof options.viewPersonId === 'string' && options.viewPersonId.trim()
    ? options.viewPersonId.trim()
    : DEFAULT_PERSON_ID;
  const requestedExternalTriggerId = typeof options.externalTriggerId === 'string' ? options.externalTriggerId.trim() : '';
  if (requestedExternalTriggerId) {
    const existing = await findSessionByExternalTriggerId(requestedExternalTriggerId);
    if (existing) return await getSession(existing.id, { viewPersonId }) || existing;
  }

  const source = await getSession(sessionId, { viewPersonId });
  if (!source) return null;

  const briefOnly = options.contextMode === 'task_brief';
  if (briefOnly && (options.internalRole !== 'automation_home' || !options.systemPrompt?.trim())) {
    throw new Error('Task-brief forks require an automation home and explicit task context');
  }
  const running = isSessionRunning(source);
  let forkThroughSeq;
  let contextHead;
  if (briefOnly) {
    forkThroughSeq = (await getHistorySnapshot(sessionId)).latestSeq;
    contextHead = null;
  } else if (running) {
    const runId = getSessionRunId(source);
    const manifest = runId ? await getRunManifest(runId) : null;
    if (!Number.isInteger(manifest?.forkBaseSeq) || manifest.forkBaseSeq < 0) return null;
    forkThroughSeq = manifest.forkBaseSeq;
    contextHead = manifest.forkContextHead || null;
  } else {
    const [snapshot, currentContextHead] = await Promise.all([
      getHistorySnapshot(sessionId),
      getContextHead(sessionId),
    ]);
    forkThroughSeq = snapshot.latestSeq;
    contextHead = currentContextHead;
  }

  const history = briefOnly ? [] : await loadHistory(sessionId, {
    toSeq: forkThroughSeq,
    includeBodies: true,
  });
  const forkSnapshot = { latestSeq: forkThroughSeq };
  const forkContext = briefOnly ? null : running
    ? await prepareForkContextSnapshot(sessionId, forkSnapshot, contextHead)
    : await getOrPrepareForkContext(sessionId, forkSnapshot, contextHead);

  const hasSourceContextOverride = Object.prototype.hasOwnProperty.call(options, 'sourceContext');
  const child = await createSession(source.folder, source.tool, normalizeSessionName(options.name), {
    space: source.space || '',
    group: typeof options.group === 'string' && options.group.trim() ? options.group.trim() : (source.group || ''),
    description: typeof options.description === 'string' && options.description.trim() ? options.description.trim() : (source.description || ''),
    sourceId: typeof options.sourceId === 'string' && options.sourceId.trim() ? options.sourceId.trim() : (source.sourceId || ''),
    sourceName: typeof options.sourceName === 'string' && options.sourceName.trim() ? options.sourceName.trim() : (source.sourceName || ''),
    initiatedByIdentityId: typeof options.initiatedByIdentityId === 'string' && options.initiatedByIdentityId.trim()
      ? options.initiatedByIdentityId.trim()
      : (source.initiatedByIdentityId || ''),
    viewPersonId,
    systemPrompt: Object.prototype.hasOwnProperty.call(options, 'systemPrompt') && typeof options.systemPrompt === 'string' ? options.systemPrompt : (source.systemPrompt || ''),
    activeAgreements: briefOnly ? [] : (source.activeAgreements || []),
    externalTriggerId: requestedExternalTriggerId,
    ...(hasSourceContextOverride ? { sourceContext: options.sourceContext } : {}),
    ...(options.internalRole === 'automation_home' ? { internalRole: 'automation_home',
      automationTaskId: options.automationTaskId, sessionCollection: 'automations' } : {}),
    forkContextMode: briefOnly ? 'task_brief' : undefined,
    forkedFromSessionId: source.id,
    forkedFromSeq: forkThroughSeq,
    rootSessionId: source.rootSessionId || source.id,
    forkedAt: nowIso(),
    ...(isQuickSession(source) && options.internalRole !== 'automation_home' ? { executionProfile: QUICK_SESSION_PROFILE } : {}),
  });
  if (!child) return null;

  const copiedEvents = history
    .map((event) => sanitizeForkedEvent(event))
    .filter(Boolean);
  if (copiedEvents.length > 0) {
    await appendEvents(child.id, copiedEvents, { observeUsage: false });
  }

  if (contextHead) {
    await setContextHead(child.id, {
      ...contextHead,
      updatedAt: contextHead.updatedAt || nowIso(),
    });
  } else {
    await clearContextHead(child.id);
  }

  if (forkContext) {
    await setForkContext(child.id, {
      ...forkContext,
      updatedAt: nowIso(),
    });
  } else {
    await clearForkContext(child.id);
  }

  if (briefOnly) {
    await appendEvent(child.id, messageEvent('assistant', `已为「${child.name}」建立独立自动化会话。\n\n这里只带入任务定义和交接说明；原讨论保留在来源记录中。上方可查看任务内容、历次执行，以及调整和停止记录。后续自动执行使用独立运行会话，状态查询不会排在运行队列后。`, undefined, { messageKind: 'automation_handoff' }));
  }

  observeUsage({ eventId: usageKey(`fork:${source.id}:${child.id}`), event: 'session_linked',
    sessionId: child.id, parentSessionId: source.id, actorKind: 'system', surface: 'runtime', operation: 'fork' });
  broadcastSessionInvalidation(child.id);
  return getSession(child.id, { viewPersonId });
}

export async function delegateSession(sessionId, payload = {}) {
  const viewPersonId = typeof payload.viewPersonId === 'string' && payload.viewPersonId.trim()
    ? payload.viewPersonId.trim()
    : DEFAULT_PERSON_ID;
  const source = await getSession(sessionId, { viewPersonId });
  if (!source) return null;

  const task = typeof payload?.task === 'string' ? payload.task.trim() : '';
  if (!task) {
    throw new Error('task is required');
  }

  // Guard: delegation depth limit to prevent recursive spawn chains
  const sourceDepth = typeof source.delegationDepth === 'number' ? source.delegationDepth : 0;
  if (sourceDepth >= MAX_DELEGATION_DEPTH) {
    throw new Error(`Delegation depth limit reached (${MAX_DELEGATION_DEPTH}). Child sessions should not recursively delegate further.`);
  }

  // Guard: rate limiter to prevent burst session creation
  const now = Date.now();
  while (_delegationTimestamps.length > 0 && _delegationTimestamps[0] < now - DELEGATION_RATE_WINDOW_MS) {
    _delegationTimestamps.shift();
  }
  if (_delegationTimestamps.length >= DELEGATION_RATE_MAX_PER_WINDOW) {
    throw new Error(`Delegation rate limit exceeded (${DELEGATION_RATE_MAX_PER_WINDOW} per ${DELEGATION_RATE_WINDOW_MS / 1000}s). Try again later.`);
  }
  _delegationTimestamps.push(now);

  const requestedName = typeof payload?.name === 'string' ? payload.name.trim() : '';
  const runInternally = payload?.internal === true;
  const activeRunId = source.activity?.run?.runId || source.activeRunId;
  const invokingId = payload.sourceRunId?.trim() || activeRunId;
  const invokingRun = invokingId ? await getRun(invokingId) : null;
  checkDelegationRole(invokingRun);
  if (activeRunId && invokingId !== activeRunId) checkDelegationRole(await getRun(activeRunId));
  const executorRuntime = plannedCodexRuntime(invokingRun, sessionId, payload);
  const planned = Boolean(executorRuntime);
  const selection = executorRuntime ?? await resolveDelegationRuntime(source, payload, id => id === invokingId ? invokingRun : getRun(id));
  const nextTool = selection.tool;
  const parent = planned ? await requests.byRunId(invokingId) : null;
  if (planned && (!parent || parent.sessionId !== sessionId || parent.result || parent.cancelRequestedAt
      || parent.options?.viewPersonId !== viewPersonId
      || parent.options.initiatedByIdentityId !== payload.initiatedByIdentityId)) {
    throw new Error('Codex execution requires the active planning request and its original initiator');
  }
  const sourceTurn = await readLastTurnEvents(sessionId, { includeBodies: true });
  const sourceUserMessage = [...sourceTurn]
    .reverse()
    .find((event) => event?.type === 'message' && event.role === 'user');
  const sourceText = typeof sourceUserMessage?.content === 'string' ? sourceUserMessage.content : '';

  const child = await createSession(source.folder, nextTool, requestedName || '', {
    // Handoff creates an independent Chat UI session without a connector target.
    sourceId: DEFAULT_SESSION_SOURCE_ID,
    initiatedByIdentityId: typeof payload.initiatedByIdentityId === 'string' && payload.initiatedByIdentityId.trim()
      ? payload.initiatedByIdentityId.trim()
      : (source.initiatedByIdentityId || ''),
    viewPersonId,
    systemPrompt: source.systemPrompt || '',
    activeAgreements: source.activeAgreements || [],
    model: selection.model,
    effort: selection.effort,
    thinking: selection.thinking,
    delegatedFromSessionId: source.id,
    delegationDepth: sourceDepth + 1,
    ...(runInternally ? { internalRole: INTERNAL_SESSION_ROLE_DELEGATE } : {}),
  });
  if (!child) return null;

  const handoffText = buildDelegationHandoff({
    completePlan: planned,
    source,
    sourceText,
    task,
    context: typeof payload?.context === 'string' ? payload.context : '',
  });
  const outcome = await submitHttpMessage(child.id, handoffText, [], {
    requestId: createInternalRequestId('delegate'),
    ...(planned ? { codexExecution: { parentRunId: invokingId, parentSessionId: sessionId } } : {}),
    initiatedByIdentityId: typeof payload.initiatedByIdentityId === 'string' ? payload.initiatedByIdentityId.trim() : '',
    viewPersonId,
    ...selection,
  });

  if (planned && outcome.run?.id) {
    await requests.mutate(parent.key, current => ({
      ...current, codexExecutions: [...(current.codexExecutions || []), {sessionId:child.id, runId:outcome.run.id}],
    }));
  }

  observeUsage({ eventId: usageKey(`delegate:${source.id}:${child.id}`), event: 'session_linked',
    sessionId: child.id, parentSessionId: source.id, parentRunId: invokingId, runId: outcome.run?.id,
    actorKind: 'agent', surface: 'agent', operation: 'delegate' });

  let noticeDelivery = null;
  if (!runInternally) {
    await appendEvent(source.id, buildDelegationContextOperation(task, child));
    const notice = buildDelegationNoticeMessage(task, child, sourceText);
    await appendEvent(source.id, messageEvent('assistant', notice, undefined, {
      messageKind: 'session_delegate_notice',
    }));
    // Use the invoking request's destination, never an old Session binding.
    // Web-only calls and internal children must not broadcast into Feishu.
    const invoking = payload.sourceRunId ? await requests.byRunId(payload.sourceRunId) : null;
    const destination = invoking?.sessionId === source.id
      ? invoking.deliveryPlan || invoking.options?.sourceDelivery : null;
    if (destination) {
      try {
        const delivery = await enqueueSourceDelivery({ sessionId: source.id,
          responseId: `session-delegate:${child.id}`, sourceDelivery: destination, text: notice });
        noticeDelivery = { id: delivery.id, state: delivery.state };
      } catch (error) {
        // The child already exists. Preserve its receipt so callers cannot
        // mistake a notice failure for permission to create another child.
        noticeDelivery = { state: 'failed', error: error.message };
      }
    }
    broadcastSessionInvalidation(source.id);
  }

  return {
    session: await getSession(child.id, { viewPersonId }) || outcome.session || child,
    run: outcome.run || null,
    sessionUrl: buildSessionNavigationHref(child.id),
    noticeDelivery,
  };
}

export async function drainRequestRuntime() {
  groupIdle.stop();
  deliveryIssueObserver.stop();
  requestRuntime.stop();
  await requestRuntime.idle();
}

export async function killAll() {
  await drainRequestRuntime();
  sessionRuntimeStateById.clear();
  for (const runId of observedRuns.keys()) {
    stopObservedRun(runId);
  }
  await Promise.allSettled(runSyncPromises.values());
  await Promise.allSettled(runPostFinalizePromises.values());
  await completeRequestEffects.idle();
}
