import { requests } from './requests.mjs';
import { DEFAULT_PERSON_ID } from '../lib/auth-config.mjs';

export function createSessionTurnCompletionHelpers(services) {
  const {
    allowsSessionTurnCompletionEffects,
    applySessionStateSuggestion,
    appendAssistantMessage,
    buildResultAssetReadyMessage,
    collectAssistantLocalMarkdownImageRewrites,
    collectGeneratedResultFilesFromRun,
    dispatchSessionConnectorActions,
    findAssistantAttachmentMessageForRun,
    findResultAssetMessageForRun,
    getRun,
    getRunManifest,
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
    sanitizeAllCompletionTargets,
    scheduleQueuedFollowUpDispatch,
    sendCompletionPush,
    triggerSessionStateSuggestion,
    updateRun,
  } = services;

  function trimString(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  async function queueSessionCompletionTargets(session, run, manifest) {
    if (!session?.id || !run?.id || manifest?.internalOperation) return false;
    const latestRun = await getRun(run.id) || run;
    if ((await requests.byRunId(latestRun.id))?.result?.state !== 'completed') return false;
    const targets = sanitizeAllCompletionTargets(session.completionTargets || []);
    if (targets.length === 0) return false;
    await dispatchSessionConnectorActions({
      ...session,
      completionTargets: targets,
    }, latestRun).catch((error) => {
      console.error(`[connector-action-dispatcher] ${session.id}/${latestRun.id}: ${error.message}`);
    });
    return true;
  }

  async function maybeSendSessionCompletionPush(sessionId, fallbackSession = null) {
    const currentSession = await getSession(sessionId) || fallbackSession;
    if (!currentSession?.id) return false;
    if (isSessionRunning(currentSession)) return false;
    if (getSessionQueueCount(currentSession) > 0) return false;
    sendCompletionPush({ ...currentSession, id: sessionId }).catch(() => {});
    return true;
  }

  async function loadLatestTurnBodyEvents(sessionId) {
    const history = await readLastTurnEvents(sessionId, { includeBodies: true });
    const body = [];
    for (let index = history.length - 1; index >= 0; index -= 1) {
      const event = history[index];
      if (event?.type === 'message' && event.role === 'user') {
        return body.reverse();
      }
      body.push(event);
    }
    return body.reverse();
  }

  async function maybePublishRunResultAssets(sessionId, run, manifest, normalizedEvents) {
    if (manifest?.internalOperation || manifest?.tool === 'agy-us') {
      return false;
    }
    if (await findAssistantAttachmentMessageForRun(sessionId, run.id)) {
      return false;
    }

    let publishedResultAssets = Array.isArray(run?.publishedResultAssets)
      ? run.publishedResultAssets
      : [];
    let attachments = normalizePublishedResultAssetAttachments(publishedResultAssets);
    if (attachments.length === 0) {
      const generatedFiles = await collectGeneratedResultFilesFromRun(run, manifest, normalizedEvents);
      if (generatedFiles.length === 0) {
        return false;
      }

      const publishedAssets = (await Promise.all(generatedFiles.map(async (file) => {
        try {
          const published = await publishLocalFileAssetFromPath({
            sessionId,
            localPath: file.localPath,
            originalName: file.originalName,
            mimeType: file.mimeType,
            createdBy: 'assistant',
            allowInternalPath: file.allowInternalPath === true,
          });
          return {
            assetId: published.id,
            localPath: file.localPath,
            originalName: published.originalName || file.originalName,
            mimeType: published.mimeType || file.mimeType,
            ...(file.inline === true ? { inline: true } : {}),
            ...(normalizeAttachmentSizeBytes(published.sizeBytes) ? { sizeBytes: normalizeAttachmentSizeBytes(published.sizeBytes) } : {}),
          };
        } catch (error) {
          console.error(`[result-file-assets] Failed to publish ${file.localPath}: ${error?.message || error}`);
          return null;
        }
      }))).filter(Boolean);

      if (publishedAssets.length === 0) {
        return false;
      }

      const updatedRun = await updateRun(run.id, (current) => ({
        ...current,
        publishedResultAssets: Array.isArray(current.publishedResultAssets) && current.publishedResultAssets.length > 0
          ? current.publishedResultAssets
          : publishedAssets,
        publishedResultAssetsAt: current.publishedResultAssetsAt || nowIso(),
      })) || run;
      publishedResultAssets = Array.isArray(updatedRun.publishedResultAssets) && updatedRun.publishedResultAssets.length > 0
        ? updatedRun.publishedResultAssets
        : publishedAssets;
      attachments = normalizePublishedResultAssetAttachments(publishedResultAssets);
    }

    if (attachments.length === 0) {
      return false;
    }

    let didPublish = false;
    const latestTurnBodyEvents = await loadLatestTurnBodyEvents(sessionId);
    const localMarkdownImageRewrites = await collectAssistantLocalMarkdownImageRewrites(
      manifest,
      latestTurnBodyEvents,
      publishedResultAssets,
    );

    if (!(await findResultAssetMessageForRun(sessionId, run.id))) {
      await appendAssistantMessage(sessionId, buildResultAssetReadyMessage(attachments), [], {
        preSavedAttachments: attachments,
        source: 'result_file_assets',
        resultRunId: run.id,
        ...(run.responseId ? { responseId: run.responseId } : {}),
        ...(localMarkdownImageRewrites.length > 0 ? { localMarkdownImageRewrites } : {}),
        ...(run.requestId ? { requestId: run.requestId } : {}),
      });
      didPublish = true;
    }

    return didPublish;
  }

  function scheduleSessionStateSuggestion(session, run, manifest = {}, options = {}) {
    if (
      !session?.id
      || !run
      || (run.tool || session.tool) === 'agy-us'
      || session.archived
      || session.groupFeed === true
      || isInternalSession(session)
      || trimString(session.executionProfile).toLowerCase() === 'quick'
    ) {
      return false;
    }

    const viewPersonId = trimString(manifest.viewPersonId) || DEFAULT_PERSON_ID;
    const personView = typeof services.getSessionPersonView === 'function'
      ? services.getSessionPersonView(session, viewPersonId)
      : {};
    const suggestionDone = triggerSessionStateSuggestion({
      id: session.id,
      folder: session.folder,
      name: session.name || '',
      space: personView.space || '',
      group: personView.group || '',
      viewPersonId,
      description: session.description || '',
      sourceName: session.sourceName || '',
      workflowState: session.workflowState || '',
      workflowPriority: session.workflowPriority || '',
      workSummary: session.workSummary || null,
      autoRenamePending: session.autoRenamePending,
      tool: run.tool || session.tool,
      model: run.model || undefined,
      effort: 'low',
      thinking: false,
      runState: run.state,
      queuedCount: getSessionQueueCount(session),
    }, options);

    suggestionDone.then(async (result) => {
      if (!result?.ok) return;
      await applySessionStateSuggestion(session.id, result, {
        classifiedUserMessageSeq: result.classifiedUserMessageSeq,
      }, viewPersonId);
    }).catch((error) => {
      console.error(`[session-state] Failed to update session state for ${session.id?.slice(0, 8)}: ${error.message}`);
    });

    return true;
  }

  function scheduleSessionInputSuggestion(session, run, manifest = {}, inputEvent) {
    if (!inputEvent || manifest.internalOperation || manifest.options?.internalOperation
      || manifest.options?.nativeQuestionId || manifest.options?.workReference
      || manifest.options?.executionProfile === 'quick') return false;
    return scheduleSessionStateSuggestion(session, run, manifest, { phase: 'input', inputEvent });
  }

  async function runSessionTurnCompletionEffects(sessionId, latestSession, finalizedRun, manifest) {
    let session = latestSession;
    let sessionChanged = false;
    const allowCompletionEffects = allowsSessionTurnCompletionEffects(manifest);

    if (allowCompletionEffects) {
      const workSummarySession = await maybeApplyAssistantWorkSummary(sessionId, finalizedRun.id, session, getWorkSummaryFollowupServices());
      if (workSummarySession) {
        session = workSummarySession;
        sessionChanged = true;
      }
    }

    const hasQueuedFollowUps = getSessionQueueCount(session) > 0;
    if (hasQueuedFollowUps) {
      scheduleQueuedFollowUpDispatch(sessionId);
    }

    if (allowCompletionEffects && !hasQueuedFollowUps) {
      await queueSessionCompletionTargets(session, finalizedRun, manifest);
      if (finalizedRun.state === 'completed') {
        scheduleSessionStateSuggestion(session, finalizedRun, manifest);
      }
    }

    if (allowCompletionEffects && !hasQueuedFollowUps) {
      void maybeSendSessionCompletionPush(sessionId, session);
    }

    return { session, sessionChanged };
  }

  return {
    maybePublishRunResultAssets,
    maybeSendSessionCompletionPush,
    queueSessionCompletionTargets,
    runSessionTurnCompletionEffects,
    scheduleSessionStateSuggestion,
    scheduleSessionInputSuggestion,
  };
}
