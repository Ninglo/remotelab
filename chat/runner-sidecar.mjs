#!/usr/bin/env node
import { runNativeHost } from './native-host.mjs';
import { readProcessIdentity } from '../lib/process-identity.mjs';
import { spawn } from 'child_process';
import { createInterface } from 'readline';
import { dirname, join } from 'path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'url';
import { createToolInvocation, prependAttachmentPaths, resolveCommand } from './process-runner.mjs';
import { buildFileAssetDirectUrl, materializeFileAssetAttachments } from './file-assets.mjs';
import {
  buildCodexContextMetricsPayload,
  readLatestCodexSessionMetrics,
} from './codex-session-metrics.mjs';
import { CHAT_PORT } from '../lib/config.mjs';
import { projectMainlineHooks } from '../lib/project-mainline.mjs';
import { claimOnce } from '../lib/durable-records.mjs';
import { createCodexFileChangeCapture } from './codex-file-changes.mjs';
import {
  appendRunSpoolRecord,
  getRun,
  getRunManifest,
  updateExecutionRun as updateRun,
  writeRunResult,
  runDir,
  markScheduledAgentStart,
} from './runs.mjs';
import { resolveRunnableSessionFolder } from './session-folder.mjs';
import { buildToolProcessEnv } from '../lib/user-shell-env.mjs';
import { applyProviderRuntimeEnv } from './runtime-policy.mjs';
import { codexAccounts, classifyCodexAccountFailure } from '../lib/codex-accounts.mjs';
import { enforceModelSourceAccess } from '../lib/model-source-scope.mjs';
import { enforceUsageQuota, recordRunPerson } from '../lib/usage-quota-gate.mjs';
import { classifyUsageOperation } from './usage-ledger.mjs';
import { getToolDefinitionAsync } from '../lib/tools.mjs';
import { antigravityProfileEnv } from './antigravity-server-auth.mjs';
import { serverAntigravityRouting } from './antigravity-public-accounts.mjs';
import { usesCodexAccountPool } from './codex-account-context.mjs';
import { resolvePiModelRoute } from './pi-models.mjs';
import { preparePooledPiRuntime } from './pi-pooled-runtime.mjs';
import { isCodexMissingRolloutFailure } from './provider-runtime-errors.mjs';
import {
  acquireProviderRuntimeLease,
  resolveProviderRuntimeQueueKey,
} from './provider-runtime-queue.mjs';
import {
  appendSessionStartPreflightEvent,
  formatSessionStartPreflightActivity,
  formatSessionStartPreflightDay,
  readSessionStartPreflightPolicy,
} from './session-start-preflight.mjs';

const runId = process.argv[2];
const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..');

const DEFAULT_IDLE_TIMEOUT_MS = 0; // Silence is not evidence that the executor is dead.
const IDLE_CHECK_INTERVAL_MS = 30 * 1000; // check every 30 seconds
let fatalSidecarTerminationInFlight = false;

function nowIso() {
  return new Date().toISOString();
}

function normalizeErrorMessage(error, fallback = 'Unknown sidecar error') {
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (typeof error?.message === 'string' && error.message.trim()) return error.message.trim();
  if (error === null || error === undefined) return fallback;
  try {
    const serialized = JSON.stringify(error);
    return serialized && serialized !== '{}' ? serialized : fallback;
  } catch {
    return fallback;
  }
}

function safeDiagnosticDetails(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
  try {
    return JSON.parse(JSON.stringify(details));
  } catch {
    return null;
  }
}

async function logSidecarDiagnostic(runId, message, details = null) {
  const payload = safeDiagnosticDetails(details);
  const printable = payload ? ` ${JSON.stringify(payload)}` : '';
  console.error(`[sidecar] ${message}${printable}`);
  if (!runId) return;
  try {
    await appendRunSpoolRecord(runId, {
      ts: nowIso(),
      stream: 'error',
      line: payload ? `${message} ${JSON.stringify(payload)}` : message,
      json: payload
        ? { type: 'sidecar.diagnostic', message, details: payload }
        : { type: 'sidecar.diagnostic', message },
    });
  } catch (error) {
    console.error(`[sidecar] Failed to append diagnostic for run ${runId}: ${normalizeErrorMessage(error)}`);
  }
}

async function persistRunTerminalState(runId, result, nextState, options = {}) {
  try {
    await writeRunResult(runId, result);
  } catch (error) {
    await logSidecarDiagnostic(runId, 'Failed to persist detached runner result', {
      error: normalizeErrorMessage(error),
      nextState,
      resultCompletedAt: result?.completedAt || null,
    });
  }

  try {
    await updateRun(runId, (current) => {
      const semanticFailureReason = typeof current?.spoolFailureReason === 'string'
        ? current.spoolFailureReason.trim()
        : '';
      const effectiveState = semanticFailureReason && nextState === 'completed'
        ? 'failed'
        : nextState;
      return {
        ...current,
        state: effectiveState,
        completedAt: result?.completedAt || nowIso(),
        result,
        ...(Object.prototype.hasOwnProperty.call(options, 'failureReason')
          ? { failureReason: options.failureReason }
          : (semanticFailureReason ? { failureReason: semanticFailureReason } : {})),
      };
    }, { terminalFact: true });
  } catch (error) {
    await logSidecarDiagnostic(runId, 'Failed to persist detached runner status', {
      error: normalizeErrorMessage(error),
      nextState,
      resultCompletedAt: result?.completedAt || null,
    });
  }
}

async function persistRunFailure(runId, error, options = {}) {
  const cancelled = options.cancelled === true;
  const message = normalizeErrorMessage(error);
  if (options.logMessage !== false) {
    await logSidecarDiagnostic(
      runId,
      options.logLabel || 'Detached runner failed before persisting a result',
      {
        error: message,
        ...(safeDiagnosticDetails(options.details) || {}),
      },
    );
  }

  const result = {
    completedAt: nowIso(),
    exitCode: Number.isInteger(options.exitCode) ? options.exitCode : 1,
    signal: typeof options.signal === 'string' && options.signal ? options.signal : null,
    cancelled,
    ...(cancelled ? {} : { error: message }),
  };

  await persistRunTerminalState(runId, result, cancelled ? 'cancelled' : 'failed', {
    ...(cancelled ? {} : { failureReason: message }),
  });
  return result;
}

async function waitForSessionStartPreflightRetry(retryAtMs, isCancelled) {
  const intervals = [250, 500, 1_000, 2_000];
  let index = 0;
  while (Date.now() < retryAtMs) {
    if (await isCancelled()) return false;
    const remaining = retryAtMs - Date.now();
    const delayMs = Math.min(remaining, intervals[Math.min(index, intervals.length - 1)]);
    await new Promise((resolve) => setTimeout(resolve, Math.max(1, delayMs)));
    index += 1;
  }
  return !(await isCancelled());
}

async function cleanEnv(toolId, manifest = {}, options = {}) {
  const env = buildToolProcessEnv(options.envOverrides || {});
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  env.REMOTELAB_CHAT_BASE_URL = `http://127.0.0.1:${CHAT_PORT}`;
  env.REMOTELAB_PROJECT_ROOT = process.env.REMOTELAB_PROJECT_ROOT || PROJECT_ROOT;
  if (typeof manifest?.sessionId === 'string' && manifest.sessionId.trim()) {
    env.REMOTELAB_SESSION_ID = manifest.sessionId.trim();
  }
  if (typeof manifest?.requestId === 'string' && manifest.requestId.trim()) {
    env.REMOTELAB_REQUEST_ID = manifest.requestId.trim();
  }
  if (typeof manifest?.responseId === 'string' && manifest.responseId.trim()) {
    env.REMOTELAB_RESPONSE_ID = manifest.responseId.trim();
  }
  if (runId) {
    env.REMOTELAB_RUN_ID = runId;
  }
  return applyProviderRuntimeEnv(toolId, env, {
    runtimeFamily: typeof options.runtimeFamily === 'string' ? options.runtimeFamily : '',
  });
}

function captureResume(run, parsed) {
  if (!run || !parsed || typeof parsed !== 'object') return null;
  if (parsed.session_id) {
    return {
      claudeSessionId: parsed.session_id,
      providerResumeId: parsed.session_id,
    };
  }
  if (parsed.type === 'thread.started' && parsed.thread_id) {
    return {
      codexThreadId: parsed.thread_id,
      providerResumeId: parsed.thread_id,
    };
  }
  const antigravityConversationId = parsed.event === 'init'
    ? (parsed.conversation_id || parsed.init?.conversation_id)
    : parsed.event === 'result'
      ? parsed.result?.conversation_id
      : null;
  if (antigravityConversationId) {
    return {
      antigravityConversationId,
      providerResumeId: antigravityConversationId,
    };
  }
  return null;
}

async function appendCodexContextMetrics(runId) {
  const current = await getRun(runId);
  if (!current?.codexThreadId) return null;

  const metrics = await readLatestCodexSessionMetrics(current.codexThreadId, {
    model: current.model || null,
    startedAt: current.startedAt || current.createdAt || null,
    completedAt: current.completedAt || null,
  });
  const payload = buildCodexContextMetricsPayload(metrics);
  if (!payload) return null;

  const line = JSON.stringify(payload);
  await appendRunSpoolRecord(runId, {
    ts: nowIso(),
    stream: 'stdout',
    line,
    json: payload,
  });

  await updateRun(runId, (draft) => ({
    ...draft,
    contextInputTokens: metrics.contextTokens,
    ...(Number.isInteger(metrics.contextWindowTokens)
      ? { contextWindowTokens: metrics.contextWindowTokens }
      : {}),
  }));

  return metrics;
}

async function appendCodexContextMetricsSafely(runId) {
  try {
    if (process.env.REMOTELAB_TEST_THROW_ON_FINALIZATION_METRICS === '1') {
      throw new Error('Synthetic finalization metrics failure');
    }
    return await appendCodexContextMetrics(runId);
  } catch (error) {
    await logSidecarDiagnostic(runId, 'Failed to append Codex context metrics during runner finalization', {
      error: normalizeErrorMessage(error),
    });
    return null;
  }
}

async function abortSidecarFromFatal(error, label) {
  if (fatalSidecarTerminationInFlight) return;
  fatalSidecarTerminationInFlight = true;
  const details = {};
  if (typeof error?.stack === 'string' && error.stack) {
    details.stack = error.stack;
  }
  try {
    await persistRunFailure(runId, error, {
      logLabel: label,
      details,
    });
  } catch (persistError) {
    console.error(`[sidecar] Failed to persist fatal termination for run ${runId}: ${normalizeErrorMessage(persistError)}`);
  }
  process.exit(1);
}

process.on('unhandledRejection', (reason) => {
  void abortSidecarFromFatal(reason, 'Detached runner hit an unhandled rejection');
});

process.on('uncaughtException', (error) => {
  void abortSidecarFromFatal(error, 'Detached runner crashed with an uncaught exception');
});

async function main() {
  if (!runId) {
    process.exit(1);
  }

  const run = await getRun(runId);
  const manifest = await getRunManifest(runId);
  if (!run || !manifest) {
    process.exit(1);
  }

  if (!(await claimOnce(join(runDir(runId), 'launch.json'), { pid: process.pid, identity: await readProcessIdentity(process.pid), runId, startedAt: nowIso() }))) return;

  await updateRun(runId, (current) => ({
    ...current,
    state: 'running',
    startedAt: current.startedAt || nowIso(),
    runnerProcessId: process.pid,
    runnerUnitName: current?.runnerUnitName || process.env.REMOTELAB_RUNNER_UNIT_NAME || null,
    runnerUnitScope: current?.runnerUnitScope || process.env.REMOTELAB_RUNNER_UNIT_SCOPE || null,
    runnerLaunchMode: current?.runnerLaunchMode || process.env.REMOTELAB_RUNNER_LAUNCH_MODE || null,
  }));

  if (process.env.REMOTELAB_TEST_RUNNER_SIDECAR_FAIL_BEFORE_TOOL_SPAWN === '1') {
    throw new Error('Synthetic sidecar failure before tool spawn');
  }

  const definition = await getToolDefinitionAsync(manifest.tool);
  await enforceModelSourceAccess(manifest.tool, manifest.modelSourcePersonId, {
    managed: manifest.managedProviderSource || definition?.managedProviderSource,
  });
  await enforceUsageQuota({
    tool: manifest.tool, personId: manifest.modelSourcePersonId,
    operationGroup: manifest.operationGroup ?? classifyUsageOperation(manifest).group,
  });
  if (manifest.modelSourcePersonId) {
    // Attribution is best-effort: a locked or corrupt mapping must not fail the run.
    try { await recordRunPerson(runId, manifest.modelSourcePersonId, { tool: manifest.tool }); }
    catch (error) { console.error(`[usage-quota] Failed to attribute ${runId}: ${error.message}`); }
  }
  const materializedImages = await materializeFileAssetAttachments(manifest.options?.images || []);
  if (materializedImages.some((attachment) => typeof attachment?.assetId === 'string' && typeof attachment?.savedPath === 'string')) {
    await appendRunSpoolRecord(runId, {
      ts: nowIso(),
      stream: 'stdout',
      line: JSON.stringify({
        type: 'status',
        content: 'Localized external file attachments for this run.',
      }),
      json: {
        type: 'status',
        content: 'Localized external file attachments for this run.',
      },
    });
  }

  const prompt = prependAttachmentPaths(manifest.prompt || '', materializedImages);
  const invocationOptions = {
    dangerouslySkipPermissions: true,
    claudeSessionId: manifest.options?.claudeSessionId,
    codexThreadId: manifest.options?.codexThreadId,
    antigravityConversationId: manifest.options?.antigravityConversationId,
    piSessionId: manifest.sessionId,
    thinking: manifest.options?.thinking,
    model: manifest.options?.model,
    effort: manifest.options?.effort,
    developerInstructions: manifest.options?.developerInstructions,
    ...(manifest.ruleContextDelivery?.recovery === 'claude-session-start' ? { ruleRecoverySessionId: manifest.sessionId } : {}),
    ...(Object.prototype.hasOwnProperty.call(manifest.options || {}, 'systemPrefix')
      ? { systemPrefix: manifest.options.systemPrefix }
      : {}),
    disableApps: manifest.options?.disableApps === true,
    executionProfile: manifest.options?.executionProfile,
    codexConfigOverrides: manifest.options?.codexConfigOverrides,
  };
  const declaredRuntime = manifest.runtimeFamily || (manifest.tool === 'pi' ? 'pi-json' : '');
  const pooledPi = declaredRuntime === 'pi-json' && Boolean(manifest.codexAccountPolicy)
    && usesCodexAccountPool(declaredRuntime, invocationOptions.model);
  const accountModel = pooledPi ? resolvePiModelRoute(invocationOptions.model).model : invocationOptions.model || '';
  invocationOptions.pooledCodex = pooledPi;
  const initialInvocation = await createToolInvocation(manifest.tool, prompt, invocationOptions);
  const spawnEnv = await cleanEnv(manifest.tool, manifest, initialInvocation);
  if (manifest.tool === 'antigravity' && manifest.antigravityBindingRevision) {
    const home = await serverAntigravityRouting.requireHome(manifest.modelSourcePersonId, manifest.antigravityBindingRevision);
    // Select the same CLI store as the quota probe, even under a login shell
    // with inherited SSH or XDG settings. Only managed profiles use SSH mode.
    delete spawnEnv.SSH_CONNECTION;
    Object.assign(spawnEnv, antigravityProfileEnv(home, homedir()));
    for (const key of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS',
      'DBUS_SESSION_BUS_ADDRESS', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR']) delete spawnEnv[key];
  }
  const piAgentDir = spawnEnv.PI_CODING_AGENT_DIR;
  const sessionStartPreflightPolicy = manifest.inputMode === 'native' && manifest.options?.skipSessionStartPreflight !== true
    ? await readSessionStartPreflightPolicy({
      tool: manifest.tool,
      runtimeFamily: initialInvocation.runtimeFamily,
      model: manifest.options?.model,
      freshProviderSession: manifest.options?.freshProviderSession === true,
      internalOperation: manifest.internalOperation,
      purpose: manifest.options?.sessionStartPreflightPurpose,
    })
    : null;
  const sessionStartPreflightStartedAt = sessionStartPreflightPolicy ? nowIso() : '';
  const sessionStartPreflightDay = sessionStartPreflightPolicy
    ? formatSessionStartPreflightDay(sessionStartPreflightStartedAt, sessionStartPreflightPolicy.timeZone)
    : '';
  const sessionStartPreflightBase = sessionStartPreflightPolicy
    ? {
      sessionId: manifest.sessionId,
      runId,
      tool: manifest.tool,
      runtimeFamily: initialInvocation.runtimeFamily,
      model: manifest.options?.model || '',
      startedAt: sessionStartPreflightStartedAt,
    }
    : null;
  let sessionStartPreflightHadRestart = false;
  let sessionStartPreflightCompleted = false;

  const recordSessionStartPreflightEvent = async (event) => {
    if (!sessionStartPreflightPolicy) return null;
    try {
      return await appendSessionStartPreflightEvent({ ...sessionStartPreflightBase, ...event }, {
        day: sessionStartPreflightDay,
        timeZone: sessionStartPreflightPolicy.timeZone,
      });
    } catch (error) {
      await logSidecarDiagnostic(runId, 'Failed to persist session start preflight statistics', {
        eventType: event?.type || null,
        error: normalizeErrorMessage(error),
      });
      return null;
    }
  };

  const recordSessionStartPreflightActivity = async (content, metadata = {}) => {
    if (!sessionStartPreflightPolicy || !String(content || '').trim()) return;
    const payload = {
      type: 'remotelab.activity',
      activityType: 'session_start_preflight',
      presentation: 'reasoning',
      content: String(content).trim(),
      ...metadata,
    };
    await appendRunSpoolRecord(runId, {
      ts: nowIso(),
      stream: 'stdout',
      line: JSON.stringify(payload),
      json: payload,
    });
  };

  if (sessionStartPreflightPolicy) {
    await recordSessionStartPreflightEvent({ type: 'started' });
    await updateRun(runId, (current) => ({
      ...current,
      sessionStartPreflight: {
        state: 'running',
        startedAt: sessionStartPreflightStartedAt,
        attempt: 0,
        maxAttempts: sessionStartPreflightPolicy.maxAttempts,
      },
    }));
  }

  const attachmentPaths = [];
  for (const img of materializedImages) {
    if (typeof img?.savedPath !== 'string' || !img.savedPath) continue;
    const entry = {
      path: img.savedPath,
      mimeType: typeof img?.mimeType === 'string' ? img.mimeType : '',
      originalName: typeof img?.originalName === 'string' ? img.originalName : '',
    };
    if (typeof img?.assetId === 'string' && img.assetId) {
      try {
        const direct = await buildFileAssetDirectUrl(img.assetId);
        if (direct?.url && !direct.url.startsWith('/')) {
          entry.url = direct.url;
        }
      } catch {
        // no direct URL available — base64 fallback will be used
      }
    }
    attachmentPaths.push(entry);
  }
  if (attachmentPaths.length > 0) {
    spawnEnv.REMOTELAB_ATTACHMENT_PATHS = JSON.stringify(attachmentPaths);
  }

  const resolvedFolder = await resolveRunnableSessionFolder(manifest.folder);
  if (resolvedFolder.repaired) {
    await logSidecarDiagnostic(runId, 'Repaired stale session folder before tool launch', {
      requestedCwd: resolvedFolder.requestedCwd,
      cwd: resolvedFolder.cwd,
      reason: resolvedFolder.reason,
    });
  }

  let activeProc = null;
  let nativeControl = null;
  let cancelSent = false;
  let lastOutputAt = Date.now();
  const idleTimeoutMs = Number.isFinite(Number(process.env.REMOTELAB_RUN_IDLE_TIMEOUT_MS))
    && Number(process.env.REMOTELAB_RUN_IDLE_TIMEOUT_MS) > 0
    ? Number(process.env.REMOTELAB_RUN_IDLE_TIMEOUT_MS)
    : DEFAULT_IDLE_TIMEOUT_MS;

  const cancelTimer = setInterval(() => {
    void (async () => {
      const current = await getRun(runId);
      if (!current?.cancelRequested || cancelSent) return;
      cancelSent = true;
      try {
        if (nativeControl) {
          void nativeControl.interrupt().catch(error => logSidecarDiagnostic(runId, 'Native interrupt failed', { error: error.message }));
          const proc = activeProc;
          const fallback = setTimeout(() => proc?.kill('SIGTERM'), 5000);
          fallback.unref?.();
        } else activeProc?.kill('SIGTERM');
      } catch {}
    })();
  }, 250);

  const idleTimer = setInterval(() => {
    if (cancelSent || !activeProc) return;
    const idleMs = Date.now() - lastOutputAt;
    if (idleTimeoutMs > 0 && idleMs >= idleTimeoutMs) {
      cancelSent = true;
      const idleMinutes = Math.round(idleMs / 60000);
      const timedOutProc = activeProc;
      console.error(`[sidecar] Killing tool process for run ${runId} after ${idleMinutes}m idle (no output)`);
      void (async () => {
        await appendRunSpoolRecord(runId, {
          ts: nowIso(),
          stream: 'error',
          line: `Tool process killed after ${idleMinutes} minutes of inactivity`,
        });
      })();
      try { timedOutProc.kill('SIGTERM'); } catch {}
      setTimeout(() => {
        try { timedOutProc.kill('SIGKILL'); } catch {}
      }, 5000);
    }
  }, IDLE_CHECK_INTERVAL_MS);
  if (typeof idleTimer.unref === 'function') idleTimer.unref();

  const captureRun = await getRun(runId);
  const fileChangeCapture = createCodexFileChangeCapture({ startedAt: captureRun.startedAt || captureRun.createdAt });
  let lastCodexFailure = '';
  let codexProducedWork = false;
  let piProducedWork = false;
  let codexAccount = null;
  let handoffSlot = null;
  let piRuntime = null;
  const recordStdoutLine = async (line) => {
    lastOutputAt = Date.now();
    let parsed = null;
    try {
      parsed = JSON.parse(line);
    } catch {}
    if (initialInvocation.isCodexFamily && ['item.started', 'item.completed'].includes(parsed?.type)) codexProducedWork = true;
    if (pooledPi && (parsed?.type === 'tool_execution_start'
      || (parsed?.type === 'message_update' && parsed.assistantMessageEvent?.type === 'text_delta')
      || (parsed?.type === 'message_end' && parsed.message?.role === 'assistant'
        && parsed.message.content?.some(item => item.type === 'toolCall' || (item.type === 'text' && item.text))))) {
      piProducedWork = true;
    }
    if (initialInvocation.isCodexFamily && parsed?.type === 'turn.failed') lastCodexFailure = parsed.error?.message || '';
    if (initialInvocation.isCodexFamily && parsed?.item?.type === 'file_change') {
      const current = await getRun(runId);
      parsed = await fileChangeCapture.enrich(parsed, current?.codexThreadId);
      line = JSON.stringify(parsed);
    }
    await appendRunSpoolRecord(runId, {
      ts: nowIso(),
      stream: 'stdout',
      line,
      ...(parsed ? { json: parsed } : {}),
      ...(codexAccount ? { codexAccountId: codexAccount.id } : {}),
    });
    const resumeUpdate = captureResume(await getRun(runId), parsed);
    if (resumeUpdate) {
      await updateRun(runId, (current) => ({
        ...current,
        ...resumeUpdate,
      }));
    }
  };

  const recordStderrLine = async (line) => {
    lastOutputAt = Date.now();
    const clean = line.trim();
    if (!clean) return;
    await appendRunSpoolRecord(runId, {
      ts: nowIso(),
      stream: 'stderr',
      line: clean,
    });
  };

  let providerRuntimeLease = null, antigravityPublicLease = null;
  let scheduledAgentStarted = false;

  const observePersonalHandoff = async (invocation, startHost) => {
    const policy = manifest.codexAccountPolicy;
    if (!invocation.isCodexFamily || codexAccount?.scope !== 'personal'
      || policy?.personalAccountId !== codexAccount.id || !manifest.sessionId) return startHost();
    let checking = null, ended = false, rejected = false;
    const timer = setInterval(() => {
      if (checking || handoffSlot || rejected || cancelSent || !nativeControl?.canHandoff()) return;
      const control = nativeControl;
      checking = (async () => {
        if (await isCancelled() || !await codexAccounts.personalBindingRevoked(policy)) return;
        let next;
        try {
          next = await codexAccounts.tryAcquireForRun({ runId, sessionId: manifest.sessionId,
            accountPolicy: policy, model: accountModel, isCancelled, requireConfirmedQuota: true, reserveOnly: true });
          if (ended || cancelSent || await isCancelled() || control !== nativeControl) return;
          const reservation = next;
          if (control.requestHandoff(() => {
            rejected = true;
            // A definite native rejection means the old turn is still in
            // charge. Return the spare slot without waiting for it to finish.
            if (handoffSlot === reservation) handoffSlot = null;
            void reservation.lease.release().catch(error => logSidecarDiagnostic(runId,
              'Failed to release rejected Codex handoff reservation', { error: normalizeErrorMessage(error) }));
          })) {
            handoffSlot = next;
            next = null;
          }
        } catch (error) {
          if (!['CODEX_NO_AVAILABLE_ACCOUNT', 'CODEX_ACCOUNT_CAPACITY_WAIT', 'PROVIDER_RUNTIME_QUEUE_CANCELLED'].includes(error.code)) throw error;
        } finally { await next?.lease.release(); }
      })().catch(error => logSidecarDiagnostic(runId, 'Personal Codex handoff check failed', {
        error: normalizeErrorMessage(error),
      })).finally(() => { checking = null; });
    }, 2000);
    timer.unref?.();
    let result;
    try { result = await startHost(); }
    finally {
      ended = true;
      clearInterval(timer);
      await checking;
    }
    if (result.handoffInterrupted) return { ...result, code: 1 };
    if (handoffSlot) { await handoffSlot.lease.release(); handoffSlot = null; }
    return result;
  };

  const runToolAttempt = async (invocation, preflightAttempt = 0, options = {}) => {
    const useSessionStartPreflight = !!sessionStartPreflightPolicy && options.skipSessionStartPreflight !== true;
    const preflightAttemptStartedAt = useSessionStartPreflight ? nowIso() : '';
    const resolvedCommand = await resolveCommand(invocation.command);
    if (manifest.renewalBatch && !scheduledAgentStarted) {
      // Commit the attempt just before invoking the Harness. A crash after
      // this boundary is charged, not silently allowed to overspend the batch.
      await markScheduledAgentStart(runId, nowIso());
      scheduledAgentStarted = true;
    }
    if (manifest.inputMode === 'native') return observePersonalHandoff(invocation, async () => runNativeHost({
      directory: runDir(runId), command: resolvedCommand, runtimeFamily: invocation.runtimeFamily,
      options: { ...invocationOptions, ...(options.invocationOptions || {}), requestId: options.nativeRequestId ?? manifest.requestId,
        projectHooks: initialInvocation.isCodexFamily ? await projectMainlineHooks(manifest.sessionId) : [],
        observeCodexUsage: initialInvocation.isCodexFamily && Boolean(codexAccount),
        ...(manifest.ruleContextDelivery?.recovery === 'codex-session-start' ? { ruleRecoverySessionId: manifest.sessionId } : {}),
        ...(initialInvocation.isCodexFamily && codexAccount && codexAccount.id !== 'default' ? { codexConfigOverrides: [
          ...(invocationOptions.codexConfigOverrides || []), 'cli_auth_credentials_store="file"'] } : {}) },
      prompt: options.prompt ?? prompt, cwd: resolvedFolder.cwd, env: spawnEnv,
      ...(useSessionStartPreflight
        ? {
          startPreflight: {
            prompt: sessionStartPreflightPolicy.prompt,
            restartAnswers: sessionStartPreflightPolicy.restartAnswers,
            attempt: preflightAttempt,
          },
        }
        : {}),
      onPreflightResult: async (result) => {
        if (!sessionStartPreflightPolicy) return;
        const checkedAtMs = Date.parse(result?.checkedAt || '');
        const attemptStartedAtMs = Date.parse(preflightAttemptStartedAt);
        const durationMs = Number.isFinite(checkedAtMs) && Number.isFinite(attemptStartedAtMs)
          ? Math.max(0, checkedAtMs - attemptStartedAtMs)
          : null;
        if (result?.status === 'restart_required') sessionStartPreflightHadRestart = true;
        await recordSessionStartPreflightEvent({
          type: 'attempt',
          attempt: preflightAttempt,
          status: result?.status || 'error',
          answer: result?.answer || '',
          reason: result?.reason || '',
          ...(result?.matchedAnswer ? { matchedAnswer: result.matchedAnswer } : {}),
          ...(result?.error ? { error: normalizeErrorMessage(result.error) } : {}),
          ...(durationMs === null ? {} : { durationMs }),
        });
        let outcome = '';
        if (result?.status === 'loaded') {
          outcome = sessionStartPreflightHadRestart ? 'loaded_after_restart' : 'loaded_first_attempt';
        } else if (result?.status === 'error') {
          outcome = 'error';
        } else if (result?.status === 'restart_required'
          && preflightAttempt >= sessionStartPreflightPolicy.maxAttempts) {
          outcome = 'exhausted';
        }
        const activityState = outcome === 'exhausted'
          ? 'exhausted'
          : ['loaded', 'restart_required', 'error'].includes(result?.status)
            ? result.status
            : 'error';
        await recordSessionStartPreflightActivity(formatSessionStartPreflightActivity({
          state: activityState,
          attempt: preflightAttempt,
          maxAttempts: sessionStartPreflightPolicy.maxAttempts,
          answer: result?.answer || '',
          matchedAnswer: result?.matchedAnswer || '',
          reason: result?.reason || '',
          error: result?.error ? normalizeErrorMessage(result.error) : '',
          retryDelayMs: sessionStartPreflightPolicy.retryDelayMs,
          hadRestart: sessionStartPreflightHadRestart,
          continuesRealRequest: activityState === 'exhausted' || activityState === 'error',
        }), { phase: activityState, attempt: preflightAttempt });
        if (outcome && !sessionStartPreflightCompleted) {
          sessionStartPreflightCompleted = true;
          await recordSessionStartPreflightEvent({
            type: 'completed',
            outcome,
            attempts: preflightAttempt,
            neededNewSession: sessionStartPreflightHadRestart,
            completedAt: result?.checkedAt || nowIso(),
          });
        }
        await updateRun(runId, (current) => ({
          ...current,
          sessionStartPreflight: {
            ...(current?.sessionStartPreflight || {}),
            state: outcome || result?.status || 'error',
            attempt: preflightAttempt,
            maxAttempts: sessionStartPreflightPolicy.maxAttempts,
            neededNewSession: sessionStartPreflightHadRestart,
            answer: result?.answer || '',
            checkedAt: result?.checkedAt || nowIso(),
          },
        }));
      },
      isCancelled: async () => (await getRun(runId))?.cancelRequested === true,
      onStdout: recordStdoutLine, onStderr: recordStderrLine,
      onControl: control => { nativeControl = control; },
      onProcess: async proc => {
        activeProc = proc;
        await providerRuntimeLease?.setToolProcessId(proc.pid);
        await antigravityPublicLease?.setToolProcessId(proc.pid);
        await codexAccount?.lease.setToolProcessId(proc.pid);
        const toolProcessIdentity = await readProcessIdentity(proc.pid);
        await updateRun(runId, current => ({ ...current, toolProcessId: proc.pid, toolProcessIdentity }));
      },
    }));
    const args = invocation.isCodexFamily && codexAccount && codexAccount.id !== 'default'
      ? ['-c', 'cli_auth_credentials_store="file"', ...invocation.args] : invocation.args;
    const proc = spawn(resolvedCommand, args, {
      cwd: resolvedFolder.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: spawnEnv,
    });
    activeProc = proc;
    lastOutputAt = Date.now();

    // Register every process and stream listener before the first async write.
    // A fast command can exit while setToolProcessId/updateRun is pending; if
    // close fires before its listener exists, the sidecar otherwise waits until
    // the idle timeout and leaves the run permanently non-terminal meanwhile.
    const attemptDone = new Promise((resolve) => {
      const stderrLines = [];
      let outputWriteChain = Promise.resolve();
      let outputWriteError = null;
      let settled = false;

      const queueWrite = (write) => {
        outputWriteChain = outputWriteChain.then(async () => {
          try {
            await write();
          } catch (error) {
            outputWriteError ||= error;
          }
        });
      };
      const stdoutReader = createInterface({ input: proc.stdout });
      const stderrReader = createInterface({ input: proc.stderr });
      const streamsClosed = Promise.all([
        new Promise((done) => stdoutReader.once('close', done)),
        new Promise((done) => stderrReader.once('close', done)),
      ]);
      const finish = async (result) => {
        if (settled) return;
        settled = true;
        // The child-process close event can precede readline's final `line`
        // callback. Drain both interfaces before snapshotting the write chain
        // so terminal provider events cannot be dropped at process exit.
        await streamsClosed;
        await outputWriteChain;
        if (activeProc === proc) activeProc = null;
        resolve({
          ...result,
          error: result.error || outputWriteError,
          stderrText: stderrLines.join('\n'),
        });
      };

      stdoutReader.on('line', (line) => {
        queueWrite(() => recordStdoutLine(line));
      });
      stderrReader.on('line', (line) => {
        const clean = line.trim();
        if (!clean) return;
        stderrLines.push(clean);
        queueWrite(() => recordStderrLine(clean));
      });

      proc.once('error', (error) => {
        void finish({ code: 1, signal: null, error });
      });
      proc.once('close', (code, signal) => {
        void finish({ code: code ?? 1, signal: signal || null, error: null });
      });
    });

    await providerRuntimeLease?.setToolProcessId(proc.pid);
    await antigravityPublicLease?.setToolProcessId(proc.pid);
    await codexAccount?.lease.setToolProcessId(proc.pid);
    const toolProcessIdentity = await readProcessIdentity(proc.pid);
    await updateRun(runId, (current) => ({
      ...current,
      toolProcessId: proc.pid, toolProcessIdentity,
    }));

    return await attemptDone;
  };

  const providerQueueKey = resolveProviderRuntimeQueueKey(initialInvocation);
  const accountWaitOptions = {
    onWait: async info => {
      await updateRun(runId, draft => ({ ...draft, codexAccountQueue: {
        state: 'waiting', queuedAt: nowIso(), ...info,
      } }));
      await recordStdoutLine(JSON.stringify({ type: 'remotelab.codex_account_wait',
        message: '正在等待 Codex 账号并发名额或限流冷却，可取消本次任务。' }));
    },
    onReady: async () => {
      await updateRun(runId, draft => ({ ...draft, codexAccountQueue: {
        ...draft.codexAccountQueue, state: 'active', acquiredAt: nowIso(),
      } }));
      await recordStdoutLine(JSON.stringify({ type: 'remotelab.codex_account_ready', message: '已取得 Codex 账号名额，继续执行。' }));
    },
  };
  let attempt;
  let current = await getRun(runId) || run;
  const acquireProviderLease = async () => {
    if (!providerQueueKey || providerRuntimeLease) return;
    providerRuntimeLease = await acquireProviderRuntimeLease({
      queueKey: providerQueueKey,
      runId,
      isCancelled: async () => (await getRun(runId))?.cancelRequested === true,
      onWait: async () => {
        await updateRun(runId, (draft) => ({
          ...draft,
          providerRuntimeQueue: {
            key: providerQueueKey,
            state: 'waiting',
            queuedAt: draft?.providerRuntimeQueue?.queuedAt || nowIso(),
          },
        }));
        await logSidecarDiagnostic(runId, 'Waiting for serialized provider runtime capacity', {
          providerQueueKey,
        });
      },
    });
    await updateRun(runId, (draft) => ({
      ...draft,
      providerRuntimeQueue: {
        key: providerQueueKey,
        state: 'active',
        queuedAt: draft?.providerRuntimeQueue?.queuedAt || null,
        acquiredAt: nowIso(),
        waited: providerRuntimeLease?.waited === true,
      },
    }));
  };
  const releaseProviderLease = async () => {
    if (!providerRuntimeLease) return;
    const lease = providerRuntimeLease;
    providerRuntimeLease = null;
    try {
      await lease.release();
    } catch (error) {
      await logSidecarDiagnostic(runId, 'Failed to release serialized provider runtime capacity', {
        providerQueueKey,
        error: normalizeErrorMessage(error),
      });
    }
    try {
      await updateRun(runId, (draft) => ({
        ...draft,
        providerRuntimeQueue: {
          ...(draft?.providerRuntimeQueue || {}),
          key: providerQueueKey,
          state: 'released',
          acquiredAt: draft?.providerRuntimeQueue?.acquiredAt || lease.acquiredAt,
          waited: draft?.providerRuntimeQueue?.waited === true || lease.waited === true,
          releasedAt: nowIso(),
        },
      }));
    } catch (error) {
      await logSidecarDiagnostic(runId, 'Failed to persist serialized provider runtime release', {
        providerQueueKey,
        error: normalizeErrorMessage(error),
      });
    }
  };

  const isCancelled = async () => (await getRun(runId))?.cancelRequested === true;
  const prepareAccountEnvironment = async account => {
    if (pooledPi) {
      await piRuntime?.close();
      piRuntime = await preparePooledPiRuntime(account, {
        env: { ...spawnEnv, PI_CODING_AGENT_DIR: piAgentDir },
        resolveCodexCommand: () => resolveCommand('codex'), isCancelled, runId,
      });
      spawnEnv.PI_CODING_AGENT_DIR = piRuntime.dir;
      delete spawnEnv.CODEX_HOME;
      delete spawnEnv.CODEX_SQLITE_HOME;
    } else {
      spawnEnv.CODEX_HOME = account.home;
      spawnEnv.CODEX_SQLITE_HOME = account.sqliteHome;
    }
  };

  try {
    await acquireProviderLease();
    if (manifest.tool === 'antigravity') {
      antigravityPublicLease = await serverAntigravityRouting.acquirePublicSlot(manifest.antigravityBindingRevision, {
        runId, sessionId: manifest.sessionId, isCancelled,
        onWait: () => logSidecarDiagnostic(runId, '等待 Antigravity 公用账号并发名额'),
      });
    }

    if (initialInvocation.isCodexFamily || pooledPi) {
      codexAccount = await codexAccounts.acquireForRun({ runId, sessionId: manifest.sessionId,
        ...accountWaitOptions,
        accountPolicy: manifest.codexAccountPolicy || null,
        scheduleId: manifest.scheduleId || '',
        resumeThreadId: manifest.options?.codexThreadId || '',
        model: accountModel, isCancelled });
      await prepareAccountEnvironment(codexAccount);
      await updateRun(runId, draft => ({ ...draft,
        ...(codexAccount.personalFallback ? { personalCodexFallback: codexAccount.personalFallback } : {}),
        codexAccount: { id: codexAccount.id, scope: codexAccount.scope, ownerPersonId: codexAccount.ownerPersonId,
        label: codexAccount.label, switched: codexAccount.switched,
        assignmentReason: codexAccount.assignmentReason || 'selected_default', allocation: codexAccount.allocation, selectedAt: nowIso() } }));
    }

    if (initialInvocation.isCodexFamily) await fileChangeCapture.prepare(manifest.options?.codexThreadId);
    let preflightAttempt = 0;
    while (true) {
      preflightAttempt += 1;
      if (sessionStartPreflightPolicy) {
        await recordSessionStartPreflightActivity(formatSessionStartPreflightActivity({
          state: 'attempt',
          attempt: preflightAttempt,
          maxAttempts: sessionStartPreflightPolicy.maxAttempts,
          prompt: sessionStartPreflightPolicy.prompt,
        }), { phase: 'attempt', attempt: preflightAttempt });
        await updateRun(runId, (draft) => ({
          ...draft,
          sessionStartPreflight: {
            ...(draft?.sessionStartPreflight || {}),
            state: 'running',
            attempt: preflightAttempt,
            maxAttempts: sessionStartPreflightPolicy.maxAttempts,
            neededNewSession: sessionStartPreflightHadRestart,
          },
        }));
      }
      attempt = await runToolAttempt(initialInvocation, preflightAttempt);
      current = await getRun(runId) || run;
      if (!sessionStartPreflightPolicy || !attempt.preflight) break;

      const preflightExhausted = attempt.preflight.status === 'restart_required'
        && preflightAttempt >= sessionStartPreflightPolicy.maxAttempts;
      const preflightErrored = attempt.preflight.status === 'error';
      if ((preflightExhausted || preflightErrored) && current.cancelRequested !== true) {
        // Preflight is warming and observability, not an admission gate. Keep
        // the original prompt in this same durable run and execute it once the
        // warming attempts are exhausted or cannot produce a usable answer.
        attempt = await runToolAttempt(initialInvocation, 0, { skipSessionStartPreflight: true });
        current = await getRun(runId) || current;
        break;
      }
      if (attempt.preflight.status !== 'restart_required') break;
      if (preflightAttempt >= sessionStartPreflightPolicy.maxAttempts) break;

      await releaseProviderLease();
      const retryAtMs = Date.now() + sessionStartPreflightPolicy.retryDelayMs;
      await updateRun(runId, (draft) => ({
        ...draft,
        sessionStartPreflight: {
          ...(draft?.sessionStartPreflight || {}),
          state: 'waiting_retry',
          attempt: preflightAttempt,
          maxAttempts: sessionStartPreflightPolicy.maxAttempts,
          neededNewSession: true,
          nextRetryAt: new Date(retryAtMs).toISOString(),
        },
      }));
      const shouldRetry = await waitForSessionStartPreflightRetry(
        retryAtMs,
        async () => (await getRun(runId))?.cancelRequested === true,
      );
      if (!shouldRetry) {
        current = await getRun(runId) || current;
        if (!sessionStartPreflightCompleted) {
          sessionStartPreflightCompleted = true;
          await recordSessionStartPreflightEvent({
            type: 'completed',
            outcome: 'cancelled',
            attempts: preflightAttempt,
            neededNewSession: true,
            completedAt: nowIso(),
          });
        }
        await recordSessionStartPreflightActivity(formatSessionStartPreflightActivity({
          state: 'cancelled',
          attempt: preflightAttempt,
          maxAttempts: sessionStartPreflightPolicy.maxAttempts,
        }), { phase: 'cancelled', attempt: preflightAttempt });
        await updateRun(runId, (draft) => ({
          ...draft,
          sessionStartPreflight: {
            ...(draft?.sessionStartPreflight || {}),
            state: 'cancelled',
            attempt: preflightAttempt,
            neededNewSession: true,
            checkedAt: nowIso(),
          },
        }));
        attempt = { code: 1, signal: null, error: null, stderrText: '' };
        break;
      }
      await acquireProviderLease();
    }
    current = await getRun(runId) || run;
    if (sessionStartPreflightPolicy && !sessionStartPreflightCompleted && !attempt?.preflight) {
      const outcome = current.cancelRequested === true ? 'cancelled' : 'error';
      await recordSessionStartPreflightEvent({
        type: 'attempt',
        attempt: preflightAttempt,
        status: outcome,
        reason: current.cancelRequested === true ? 'cancelled_during_preflight' : 'preflight_process_failed',
        ...(attempt?.error ? { error: normalizeErrorMessage(attempt.error) } : {}),
      });
      sessionStartPreflightCompleted = true;
      await recordSessionStartPreflightEvent({
        type: 'completed',
        outcome,
        attempts: preflightAttempt,
        neededNewSession: sessionStartPreflightHadRestart,
        completedAt: nowIso(),
      });
      await recordSessionStartPreflightActivity(formatSessionStartPreflightActivity({
        state: outcome,
        attempt: preflightAttempt,
        maxAttempts: sessionStartPreflightPolicy.maxAttempts,
        reason: current.cancelRequested === true ? 'cancelled_during_preflight' : 'preflight_process_failed',
        error: attempt?.error ? normalizeErrorMessage(attempt.error) : '',
      }), { phase: outcome, attempt: preflightAttempt });
      await updateRun(runId, (draft) => ({
        ...draft,
        sessionStartPreflight: {
          ...(draft?.sessionStartPreflight || {}),
          state: outcome,
          attempt: preflightAttempt,
          neededNewSession: sessionStartPreflightHadRestart,
          checkedAt: nowIso(),
        },
      }));
    }
    const canRecoverMissingCodexRollout = (
      initialInvocation.runtimeFamily === 'codex-json'
      && !!manifest.options?.codexThreadId
      && !attempt.error
      && attempt.code !== 0
      && current.cancelRequested !== true
      && isCodexMissingRolloutFailure(attempt.stderrText)
    );

    if (canRecoverMissingCodexRollout) {
      console.warn(`[sidecar] Codex resume state expired for run ${runId}; retrying once with a fresh thread`);
      await updateRun(runId, (draft) => ({
        ...draft,
        resumeRecovery: {
          provider: 'codex',
          reason: 'missing_rollout',
          attemptedAt: nowIso(),
        },
      }));
      const freshInvocation = await createToolInvocation(manifest.tool, prompt, {
        ...invocationOptions,
        codexThreadId: null,
      });
      attempt = await runToolAttempt(freshInvocation);
      current = await getRun(runId) || current;
    }
    // A failed provider process has stopped before another authorization is
    // selected. Resume its durable thread, never replay the original task on a
    // fresh thread after tools/output may have run. Each subscription is tried
    // at most once per Run, including duplicate login aliases.
    const exhaustedAccounts = [];
    const confirmedExhaustedAccounts = [];
    while (codexAccount && attempt.code !== 0 && current.cancelRequested !== true && !cancelSent) {
      const failure = attempt.error || lastCodexFailure || attempt.stderrText;
      const handoff = attempt.handoffInterrupted === true && handoffSlot !== null;
      const kind = handoff ? 'personal_unbound' : classifyCodexAccountFailure(failure);
      if (!kind) break;
      const exhausted = kind === 'quota_exhausted';
      const explanation = handoff ? '个人 Codex 已解绑' : `Codex ${kind} · ${codexAccount.label} [${codexAccount.id}]`;
      attempt = { ...attempt, error: new Error(explanation) };
      if (!handoff) {
        const accountFailure = { kind, accountId: codexAccount.id, accountLabel: codexAccount.label,
          model: accountModel, at: nowIso() };
        await updateRun(runId, draft => ({ ...draft, codexAccountFailure: accountFailure }));
        await recordStdoutLine(JSON.stringify({
          type: exhausted ? 'remotelab.codex_quota_exhausted' : 'remotelab.codex_rate_limited',
          kind, accountId: codexAccount.id, model: accountModel,
        }));
        if (!codexAccount.autoSwitch || !manifest.sessionId) break;
      }
      const threadId = pooledPi ? null : current.codexThreadId || manifest.options?.codexThreadId;
      if (handoff ? !threadId : pooledPi ? piProducedWork || attempt.externalInputSubmitted : !threadId && codexProducedWork) break;
      exhaustedAccounts.push(codexAccount.id);
      if (exhausted) confirmedExhaustedAccounts.push(codexAccount.id);
      const previousId = codexAccount.id;
      await codexAccount.lease.release();
      let next;
      try {
        next = handoff ? handoffSlot : await codexAccounts.acquireForRun({ runId, sessionId: manifest.sessionId,
          ...accountWaitOptions,
          accountPolicy: manifest.codexAccountPolicy || null,
          scheduleId: manifest.scheduleId || '',
          model: accountModel, resumeThreadId: threadId || '',
          excludedAccountIds: exhaustedAccounts,
          confirmedExhaustedAccountIds: confirmedExhaustedAccounts,
          isCancelled: async () => (await getRun(runId))?.cancelRequested === true });
      } catch (error) {
        await updateRun(runId, draft => ({ ...draft, codexFailover: {
          ...(draft.codexFailover || {}), stoppedReason: normalizeErrorMessage(error),
        } }));
        current = await getRun(runId) || current;
        attempt = { ...attempt, error: new Error(`${explanation}；${normalizeErrorMessage(error)}`) };
        break;
      }
      if (handoff) handoffSlot = null;
      codexAccount = next;
      await prepareAccountEnvironment(next);
      await updateRun(runId, draft => ({ ...draft,
        ...(next.personalFallback ? { personalCodexFallback: next.personalFallback } : {}),
        codexAccount: { id: next.id, scope: next.scope, ownerPersonId: next.ownerPersonId, label: next.label, switched: true,
          assignmentReason: handoff ? 'personal_unbind_handoff' : 'provider_failure_failover', allocation: next.allocation, selectedAt: nowIso() },
        codexFailover: { attempts: [...(draft.codexFailover?.attempts || []), {
          from: previousId, to: next.id, reason: kind,
          threadId: threadId || null, at: nowIso(),
        }] },
      }));
      const continuationPrompt = handoff
        ? 'The previous turn was paused to switch accounts. Continue the unfinished user task in this same saved conversation, using the tool results already recorded. Verify the outcome of any uncertain action before retrying it. Do not repeat completed actions or repost already delivered messages.'
        : threadId ? `The previous attempt stopped because its account became unavailable. Continue the pending user task from this saved conversation and its latest tool results. Check any uncertain action result before retrying it; do not repeat completed actions. The original input is included below for reference in case the failed attempt never saved it; it is not a request to restart completed work.\n\n${prompt}`
        : prompt;
      const continuationOptions = { ...invocationOptions, codexThreadId: threadId || null };
      const continuation = await createToolInvocation(manifest.tool, continuationPrompt, continuationOptions);
      lastCodexFailure = '';
      attempt = await runToolAttempt(continuation, 0, { skipSessionStartPreflight: true,
        prompt: continuationPrompt, invocationOptions: continuationOptions,
        ...(handoff ? { nativeRequestId: `${manifest.requestId}:account-handoff` } : {}) });
      current = await getRun(runId) || current;
    }
  } finally {
    await piRuntime?.close().catch(error => logSidecarDiagnostic(runId, 'Pi runtime cleanup failed', { code: error.code }));
    await handoffSlot?.lease.release();
    await codexAccount?.lease.release();
    await antigravityPublicLease?.release();
    await releaseProviderLease();
  }

  clearInterval(cancelTimer);
  clearInterval(idleTimer);

  if (attempt.error) {
    await persistRunFailure(runId, attempt.error, {
      cancelled: current.cancelRequested === true,
      logLabel: 'Detached tool process failed before completion',
      details: {
        phase: 'tool-process-error',
      },
    });
    process.exit(1);
  }

  const completedAt = nowIso();
  await appendCodexContextMetricsSafely(runId);
  const result = {
    completedAt,
    exitCode: attempt.code,
    signal: attempt.signal,
    cancelled: current.cancelRequested === true,
  };
  await persistRunTerminalState(
    runId,
    result,
    current.cancelRequested
      ? 'cancelled'
      : attempt.code === 0
        ? 'completed'
        : 'failed',
  );
  process.exit(attempt.code);
}

main().catch((error) => {
  void (async () => {
    const current = await getRun(runId);
    await persistRunFailure(runId, error, {
      cancelled: current?.cancelRequested === true,
      logLabel: 'Detached runner main() failed before tool completion',
      details: {
        phase: 'main-catch',
        ...(error.code === 'CODEX_ACCOUNT_OCCUPANCY_UNCONFIRMED'
          ? { code: error.code, routingReasons: error.routingReasons } : {}),
      },
    });
    process.exit(1);
  })();
});
