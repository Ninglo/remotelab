import { requests } from './requests.mjs';
import { loadAuthDocument, findIdentity } from '../lib/auth-config.mjs';
import { resolveAutomationParent } from './automation-lineage.mjs';
import { canAccessSession, canReadAutomation, isSessionAdministrator } from './session-access.mjs';
import { readAutomationInventory } from './automation-inventory.mjs';
import { requireAttachmentAccess } from './session-attachment-access.mjs';
import { findActiveFeishuThreadExecution } from './feishu-thread-continuation.mjs';
import { handleAutomationConfirmationRoutes } from './router-automation-confirmations.mjs';
import { setAutomationDelivery } from './automation-delivery.mjs';
import { readSessionDiagnostics } from './session-diagnostics.mjs';
import { ensureAutomationHome, readAutomationHomeView, recordAutomationHomeChange } from './automation-home.mjs';
import { normalizeSessionCollection, canCollectAutomationSession } from '../lib/session-collection.mjs';
import { listAutomationFlows } from './automation-flows.mjs';
import { observeAutomationChange, observeIntervention, runtimeUsageChanged } from './usage-controls.mjs';
import { settingActor, observeSettingRows, settingRows, personSettingValues } from './usage-settings.mjs';
import { listAutomationBackground } from './automation-background.mjs';
import { handleInflightTrialRoutes } from './router-inflight-trial.mjs';
import { handleMessageReplySettings } from './router-message-reply-settings.mjs';
import { handlePersonalMemorySettings } from './router-personal-memory-settings.mjs';
import { buildScheduledSessionTemplate } from '../lib/scheduled-session.mjs';
import { scheduledRuntimePolicy, scheduledRuntimeIntent, patchScheduledRuntime } from '../lib/scheduled-runtime-policy.mjs';
import { readAutomationRuntimeDefault, withAutomationRuntimeDefault } from '../lib/automation-runtime-default.mjs';
import { findSessionConversation, requireConversation, updateSessionConversation } from './session-conversations.mjs';
import { readFile, readdir } from 'fs/promises';
import { observeUsage, artifactKind } from './usage-events.mjs';
import { basename, dirname, join, resolve } from 'path';

import { CHAT_IMAGES_DIR, CONFIG_DIR, FILE_ASSET_STORAGE_ENABLED, FILE_ASSET_STORAGE_PROVIDER } from '../lib/config.mjs';
import {
  addPersonCredential,
  createPerson,
  listPeopleForClient,
  moveIdentityToPerson,
  removePersonCredential,
  resolveOrCreateExternalIdentity,
  updatePerson,
} from '../lib/auth.mjs';
import { getAutoRuntimeSelection } from '../lib/runtime-selection.mjs';
import { getJevRoutingSettings, getJevTierProfiles, resolveJevAutoRoute, resolveJevTierPreset, updateJevRoutingSettings } from '../lib/jev-auto-router.mjs';
import { normalizeExternalRuntimeOverride } from '../lib/external-runtime-selection.mjs';
import {
  completeRuntimeProfile,
  normalizeRuntimeProfile,
  resolveRuntimeProfile,
  runtimeProfileFromUiSelection,
} from '../lib/runtime-profile.mjs';
import { getAvailableToolsAsync, getToolDefinitionAsync, saveSimpleToolAsync } from '../lib/tools.mjs';
import { canUseModelSource, modelSourceStore, LEGACY_CLAUDE_SOURCE, enforceModelSourceAccess } from '../lib/model-source-scope.mjs';
import { readBody } from '../lib/utils.mjs';
import { getModelsForTool } from './models.mjs';
import { PERSONAL_ANTIGRAVITY_TOOL } from './personal-antigravity.mjs';
import { getPublicKey, addSubscription } from './push.mjs';
import { getAutomationResourceSnapshot } from './automation-resources.mjs';
import { backfillBootstrapSessions } from './bootstrap-sessions.mjs';
import { createSessionDetail, feishuAdmissionSession } from './session-api-shapes.mjs';
import { findSessionMeta } from './session-meta-store.mjs';
import { normalizeSessionEntryMode } from './session-entry-mode.mjs';
import { isQuickSession } from '../lib/quick-session-profile.mjs';
import {
  normalizeSessionWorkflowPriority,
  normalizeSessionWorkflowState,
} from './session-workflow-state.mjs';
import {
  createTrigger,
  deleteTrigger,
  getTrigger,
  listTriggers,
  updateTrigger,
  cancelScheduleTriggers,
} from './triggers.mjs';
import {
  createRecurringSchedule,
  deleteRecurringSchedule,
  getRecurringSchedule,
  listRecurringSchedules,
  updateRecurringSchedule,
} from './recurring-schedules.mjs';
import {
  applyAutomationTaskAction,
  createAutomationTask,
  getAutomationTask,
  listAutomationTasks,
  listAutomationTaskExecutions,
} from './automation-tasks.mjs';
import {
  buildSourceDeliveryPlan,
  claimSourceDelivery,
  claimSourceDeliveryWithWait,
  enqueueSourceDelivery,
  dismissSourceDeliveryIssue,
  resolveSourceDelivery,
  completeSourceDelivery,
  failSourceDelivery,
  listSourceDeliveries,
  listSourceDeliveryIssues,
  listSourceDeliveryActivity,
} from './source-deliveries.mjs';
import {
  buildAttachmentContentDisposition,
  buildFileAssetDirectUrl,
  createFileAssetUploadIntent,
  finalizeFileAssetUpload,
  getFileAsset,
  getFileAssetForClient,
  ingestFileAssetUpload,
  localizeFileAsset,
} from './file-assets.mjs';
import { createShareSnapshot } from './shares.mjs';
import { pathExists } from './fs-utils.mjs';
import {
  isScopedInstanceUserSurface,
  isUserVisiblePathAllowed,
  resolveUserVisiblePathInput,
} from './instance-visible-paths.mjs';
import { queryUsageLedger } from './usage-ledger.mjs';
import { readMemoryContextView } from './memory-context-view.mjs';
import { readMonitoringOverview } from './monitoring.mjs';
import { compactSessionMonitoring } from './monitoring-sessions.mjs';
import { sessionMonitoringClient } from './monitoring-sessions-client.mjs';
import { readContextSource } from './monitoring-dashboard.mjs';
import { readPromptReview, readPromptReviewSource, launchPromptReview } from './prompt-review.mjs';
import { updateSessionProgressPolicy, updateProgressCardDisclosure } from './session-progress-policy.mjs';
import {
  buildClientInstanceSettings,
  loadInstanceSettings,
  updateInstanceSettings,
} from './instance-settings.mjs';
import { broadcastAll } from './ws-clients.mjs';
import { getVoiceReviewBackend, getVoiceReviewSettings, reviewVoiceText, updateVoiceReviewSettings } from './voice-review.mjs';
import {
  appendAssistantMessage,
  delegateSession,
  forkSession,
  getHistory,
  getSession,
  getSessionRunInitiatorIdentity,
  getSessionMonitoringActivity,
  getSessionSourceContext,
  mergeSessionPersonViewOwnership,
  renameSession,
  setSessionArchived,
  setSessionPinned,
  updateSessionAgreements,
  updateSessionEntryMode,
  updateSessionGrouping,
  updateSessionLastReviewedAt,
  updateSessionRuntimePreferences,
  updateSessionSystemPrompt,
  updateSessionWorkboardPilot,
  updateSessionWorkflowClassification,
} from './session-manager.mjs';

import { getSessionTokenTotals } from './session-token-totals.mjs';

const uploadedMediaMimeTypes = {
  csv: 'text/csv; charset=utf-8',
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  json: 'application/json',
  m4a: 'audio/mp4',
  m4v: 'video/x-m4v',
  md: 'text/markdown; charset=utf-8',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  ogg: 'audio/ogg',
  ogv: 'video/ogg',
  pdf: 'application/pdf',
  png: 'image/png',
  txt: 'text/plain; charset=utf-8',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  wav: 'audio/wav',
  webm: 'video/webm',
  webp: 'image/webp',
  zip: 'application/zip',
};

function createClientSessionDetail(session) {
  return createSessionDetail(session);
}

async function getSessionForClient(id, options = {}) {
  return createClientSessionDetail(await getSession(id, options));
}

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value || '').trim(), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

async function applyScheduledRuntimeProfile(payload, sourceSession, uiSelection) {
  const runtimePolicy = scheduledRuntimePolicy(payload);
  if (runtimePolicy === 'auto') return { ...payload, ...scheduledRuntimeIntent(payload) };
  const defaultProfile = runtimeProfileFromUiSelection(uiSelection);
  const inheritedProfile = defaultProfile.tool
    ? defaultProfile
    : normalizeRuntimeProfile(sourceSession);
  const requestedProfile = normalizeRuntimeProfile(payload);
  const selectedProfile = resolveRuntimeProfile(inheritedProfile, requestedProfile);
  const profile = completeRuntimeProfile(
    selectedProfile,
    await getModelsForTool(selectedProfile.tool),
  );
  return { ...payload, ...profile, runtimePolicy };
}

function resolveTaskCreatorIdentity(authSession, sourceSession) {
  const sourceIdentityId = trimString(sourceSession?.initiatedByIdentityId);
  if (authSession?.authKind === 'service') return sourceIdentityId;
  return trimString(authSession?.identityId) || sourceIdentityId;
}

async function resolveDerivedSessionCreatorIdentity(authSession, sourceSession, sourceRunId = '') {
  const sourceIdentityId = trimString(sourceSession?.initiatedByIdentityId);
  if (authSession?.authKind !== 'service') {
    return {
      identityId: trimString(authSession?.identityId) || sourceIdentityId,
      personId: trimString(authSession?.personId),
    };
  }
  const runIdentityId = await getSessionRunInitiatorIdentity(sourceSession?.id, sourceRunId);
  const identityId = runIdentityId || sourceIdentityId;
  const people = identityId ? await listPeopleForClient() : [];
  const person = people.find((entry) => entry.identities?.some((identity) => identity.id === identityId));
  return {
    identityId,
    personId: trimString(person?.id) || trimString(authSession?.personId),
  };
}

async function prepareScheduledTask(payload, { authSession = null, recurring = false, req = null } = {}) {
  if (payload.scheduleId || payload.renewalBatch) throw new Error('Only the scheduler can create recurring occurrences');
  const sourceSessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : String(payload.sourceSessionId || '').trim();
  const sourceSession = sourceSessionId ? await getSession(sourceSessionId) : null;
  if (!sourceSession) throw new Error('Source session not found');
  if (!await canAccessSession(authSession, sourceSessionId)) throw Object.assign(new Error('Source session access denied'), { statusCode: 403 });
  if (authSession?.authKind !== 'service' && (payload.conversation || payload.sourceDelivery || payload.sessionTemplate?.conversation)) throw new Error('External delivery requires service authentication');
  if (sourceSession.archived) throw new Error('Source session is archived');
  let input = await applyScheduledRuntimeProfile(await withAutomationRuntimeDefault(payload), sourceSession, getAutoRuntimeSelection());
  if (!Object.hasOwn(payload, 'conversation') && !Object.hasOwn(payload, 'sourceDelivery')
      && !Object.hasOwn(payload.sessionTemplate || {}, 'conversation')
      && String(payload.deliverTo || '').trim().toLowerCase() === 'session_source') {
    const sourcePlan = buildSourceDeliveryPlan(await getSessionSourceContext(sourceSessionId, {
      requestId: typeof payload.sourceRequestId === 'string' ? payload.sourceRequestId.trim() : '',
    }));
    const conversation = payload.sourceRequestId ? sourcePlan : sourceSession.conversation || sourcePlan;
    if (!conversation) throw new Error('Source Session has no external conversation');
    input = { ...input, conversation };
  }
  const template = buildScheduledSessionTemplate(input, sourceSession);
  if (template?.sessionId) {
    if (!await canAccessSession(authSession, template.sessionId)) throw Object.assign(new Error('Target session access denied'), { statusCode: 403 });
  }
  const originId = trimString(req?.headers?.['x-remotelab-source-session-id']);
  const origin = authSession?.authKind === 'service' && originId ? await getSession(originId) : sourceSession;
  if (!origin || !await canAccessSession(authSession, origin.id)) throw Error('Automation origin Session access denied');
  const requestId = trimString(req?.headers?.['x-remotelab-source-request-id']) || payload.sourceRequestId;
  const service = authSession?.authKind === 'service';
  const parent = service ? await resolveAutomationParent(origin, requestId) : null;
  const request = service && requestId ? await requests.byRequest(origin.id, requestId) : null;
  const createdByIdentityId = parent?.createdByIdentityId || request?.options?.initiatedByIdentityId
    || resolveTaskCreatorIdentity(authSession, origin);
  if (payload.lifecycle || recurring) {
    const identity = findIdentity(await loadAuthDocument({ persistMigration: false }), createdByIdentityId);
    const owner = service ? identity?.person?.id : authSession?.personId;
    if (!owner || payload.lifecycle?.owner !== owner) throw Error('lifecycle.owner must be the verified requesting Person');
    if (payload.lifecycle.class === 'critical_monitor') {
      throw Error('critical_monitor requires the Feishu confirmation entry to bind the verified private owner and backup');
    }
  }
  return { input: { ...input, sourceSessionId, createdByIdentityId, sessionTemplate: template },
    admission: { admit: true, parent } };
}

async function prepareScheduledRuntimePatch(current, payload, authSession) {
  if (!isSessionAdministrator(authSession) && ['sessionTemplate', 'sourceSessionId', 'sessionId', 'createdByIdentityId', 'conversation', 'sourceDelivery'].some(k => Object.hasOwn(payload, k))) {
    throw Object.assign(new Error('Automation ownership and destination require an administrator'), { statusCode: 403 });
  }
  const patch = patchScheduledRuntime(current, payload);
  if (!Object.keys(patch).length) return payload;
  const source = await getSession(current.sourceSessionId);
  const resolved = await applyScheduledRuntimeProfile(patch, source, getAutoRuntimeSelection());
  return { ...payload, ...resolved };
}

async function prepareAutomationTask(payload = {}, authSession = null, req = null) {
  const kind = trimString(payload.kind).toLowerCase();
  if (!['one_time', 'recurring'].includes(kind)) {
    throw new Error('kind must be one_time or recurring');
  }
  const target = payload.target && typeof payload.target === 'object' ? payload.target : {};
  const targetMode = trimString(target.mode).toLowerCase();
  if (!['fixed_session', 'new_session'].includes(targetMode)) {
    throw new Error('target.mode must be fixed_session or new_session');
  }
  const sourceSessionId = trimString(target.sessionId || target.sourceSessionId);
  if (!sourceSessionId) throw new Error('A target Session is required');
  const sourceSession = await getSession(sourceSessionId);
  if (!sourceSession) throw new Error('Target Session not found');
  if (!await canAccessSession(authSession, sourceSessionId)) throw Object.assign(new Error('Target Session access denied'), { statusCode: 403 });
  if (authSession?.authKind !== 'service' && payload.resultDelivery?.mode === 'conversation') throw new Error('External delivery requires service authentication');
  if (sourceSession.archived) throw new Error('Target Session is archived');

  const resultDelivery = payload.resultDelivery && typeof payload.resultDelivery === 'object'
    ? payload.resultDelivery
    : payload.notification && typeof payload.notification === 'object'
      ? payload.notification
    : { mode: 'remotelab' };
  const resultDeliveryMode = trimString(resultDelivery.mode).toLowerCase() || 'remotelab';
  if (!['remotelab', 'source_conversation'].includes(resultDeliveryMode)) {
    throw new Error('resultDelivery.mode must be remotelab or source_conversation');
  }

  const schedule = payload.schedule && typeof payload.schedule === 'object' ? payload.schedule : {};

  const title = trimString(payload.title);
  const input = {
    ...payload,
    kind,
    sessionId: sourceSessionId,
    sourceSessionId,
    text: trimString(payload.prompt || payload.text),
    ...(kind === 'recurring' ? {
      ...(schedule.type ? { cadence: schedule } : {}),
      ...(Object.hasOwn(schedule, 'cron') ? { cron: schedule.cron } : {}),
      ...(Object.hasOwn(schedule, 'timezone') ? { timezone: schedule.timezone } : {}),
      ...(Object.hasOwn(schedule, 'everySeconds') ? { everySeconds: schedule.everySeconds } : {}),
    } : {}),
    ...(targetMode === 'fixed_session' ? {
      sessionTemplate: {
        folder: sourceSession.folder,
        tool: trimString(payload.tool) || sourceSession.tool,
        name: title || sourceSession.name || 'Automated task',
        group: sourceSession.group || 'Automated tasks',
        description: `Fixed Session execution for ${title || 'automated task'}`,
        systemPrompt: sourceSession.systemPrompt,
        internalRole: sourceSession.internalRole || 'scheduled_execution',
        reuse: 'fixed_session',
        sessionId: sourceSession.id,
      },
    } : {}),
  };
  delete input.conversation;
  delete input.sourceDelivery;
  delete input.deliverTo;
  if (targetMode === 'new_session') delete input.sessionTemplate;
  if (resultDeliveryMode === 'source_conversation') input.deliverTo = 'session_source';
  const prepared = await prepareScheduledTask(input, { authSession, recurring: kind === 'recurring', req });
  if (payload.automationHome === true) {
    if (targetMode !== 'new_session') throw new Error('Automation homes require independent execution');
    prepared.input.sessionTemplate.sessionCollection = 'automations';
  }
  return prepared;
}

export async function handleControlRoutes({
  req,
  res,
  parsedUrl,
  pathname,
  authSession,
  triggerId,
  scheduleId,
  sourceDeliveryRoute,
  fileAssetRoute,
  buildHeaders,
  isDirectoryPath,
  readSessionMessagePayload,
  requireSessionAccess,
  resolveRequestedSessionAttachments,
  streamResponse,
  writeFileCached,
  writeJson,
  writeJsonCached,
}) {
  const taskId = /^\/api\/(?:automation-tasks|triggers|schedules)\/((?:trg|sch)_[a-f0-9]{24})/.exec(pathname)?.[1];
  if (taskId && !isSessionAdministrator(authSession)) {
    const task = await (taskId.startsWith('sch_') ? getRecurringSchedule(taskId) : getTrigger(taskId));
    if (!canReadAutomation(authSession, task)) { writeJson(res, 403, { error: 'Automation access denied' }); return true; }
  }
  if (await handleInflightTrialRoutes({ req, res, pathname, authSession, writeJson })) return true;
  if (await handleAutomationConfirmationRoutes({ req, res, pathname, authSession, writeJson })) return true;
  if (await handleMessageReplySettings({ req, res, pathname, parsedUrl, authSession, writeJson })) return true;
  if (await handlePersonalMemorySettings({ req, res, pathname, parsedUrl, authSession, writeJson })) return true;
  if (pathname === '/api/automation/resources' && req.method === 'GET') {
    writeJson(res, 200, { resources: await getAutomationResourceSnapshot() });
    return true;
  }
  if (pathname === '/api/voice-review/settings' && ['GET', 'PATCH'].includes(req.method)) {
    if (!authSession?.personId) {
      writeJson(res, 401, { error: 'Authentication required' });
      return true;
    }
    try {
      const settings = req.method === 'GET'
        ? await getVoiceReviewSettings(authSession.personId)
        : await updateVoiceReviewSettings(authSession.personId, JSON.parse(await readBody(req, 16384) || '{}'), settingActor(authSession));
      writeJson(res, 200, { settings, backend: getVoiceReviewBackend(settings) });
    } catch (error) {
      writeJson(res, 400, { error: error.message || 'Could not save voice review settings' });
    }
    return true;
  }

  if (pathname === '/api/voice-review' && req.method === 'POST') {
    if (!authSession?.personId) {
      writeJson(res, 401, { error: 'Authentication required' });
      return true;
    }
    const controller = new AbortController();
    const cancelReview = () => controller.abort();
    res.once('close', cancelReview);
    try {
      const payload = JSON.parse(await readBody(req, 16384) || '{}');
      const result = await reviewVoiceText(authSession.personId, payload.text, { signal: controller.signal });
      if (!res.destroyed) writeJson(res, 200, result);
    } catch (error) {
      if (!res.destroyed) writeJson(res, 400, { error: error.message || 'Could not review voice transcript' });
    } finally {
      res.removeListener('close', cancelReview);
    }
    return true;
  }

  if (pathname === '/api/voice-shortcut/recording-diagnostic' && req.method === 'POST') {
    if (!authSession?.personId) {
      writeJson(res, 401, { error: 'Authentication required' });
      return true;
    }
    try {
      const payload = JSON.parse(await readBody(req, 4096) || '{}');
      const attemptId = typeof payload.attemptId === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(payload.attemptId)
        ? payload.attemptId : '';
      const phase = payload.phase === 'start' ? 'start' : payload.phase === 'stop' ? 'stop' : '';
      if (!attemptId || !phase) {
        writeJson(res, 400, { error: 'Invalid recording diagnostic' });
        return true;
      }
      const allowedModifiers = new Set(['Alt', 'Shift', 'Ctrl', 'Meta', 'CapsLock', 'Other']);
      const events = Array.isArray(payload.events) ? payload.events.slice(0, 24).map((event) => ({
        type: event?.type === 'up' ? 'up' : 'down',
        modifier: allowedModifiers.has(event?.modifier) ? event.modifier : 'Other',
        alt: event?.alt === true,
        shift: event?.shift === true,
        ctrl: event?.ctrl === true,
        meta: event?.meta === true,
        atMs: Number.isFinite(event?.atMs) ? Math.max(0, Math.min(60000, Math.round(event.atMs))) : 0,
      })) : [];
      const outcome = ['confirmed', 'empty', 'cancelled', 'blurred', 'disabled', 'changed'].includes(payload.outcome)
        ? payload.outcome : '';
      console.info('[voice-shortcut-recording]', JSON.stringify({
        personId: authSession.personId, attemptId, phase, outcome, events,
      }));
      writeJson(res, 200, { ok: true });
    } catch {
      writeJson(res, 400, { error: 'Invalid recording diagnostic' });
    }
    return true;
  }

  if (pathname === '/api/people' && req.method === 'GET') {
    writeJson(res, 200, { people: (await listPeopleForClient()).filter(p => isSessionAdministrator(authSession) || p.id === authSession.personId) });
    return true;
  }

  if (pathname === '/api/memory-context-view' && req.method === 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const personId = typeof parsedUrl.query.personId === 'string' ? parsedUrl.query.personId : authSession?.personId || '';
      if (authSession?.authKind !== 'service' && personId !== authSession?.personId) {
        writeJson(res, 403, { error: 'Only your own personal memory is available' }); return true;
      }
      const people = (await listPeopleForClient()).filter(p => authSession?.authKind === 'service' || p.id === authSession?.personId);
      writeJson(res, 200, await readMemoryContextView({ people, personId }));
    } catch (error) {
      writeJson(res, error.statusCode === 400 ? 400 : 500, { error: error.statusCode === 400 ? 'Unknown Person' : 'Memory view unavailable' });
    }
    return true;
  }

  if (pathname === '/api/people/reconcile-external-identity' && req.method === 'POST') {
    if (authSession?.authKind !== 'service') {
      writeJson(res, 403, { error: 'Service authentication required' });
      return true;
    }
    try {
      const payload = JSON.parse(await readBody(req, 32768) || '{}');
      const resolved = await resolveOrCreateExternalIdentity({
        kind: payload.kind,
        realm: payload.realm,
        subjectId: payload.subjectId,
        stableSubjectId: payload.stableSubjectId,
        displayName: payload.displayName,
        englishName: payload.englishName,
        handleHint: payload.handleHint,
        createIfMissing: false,
      });
      if (resolved?.sourcePersonId && resolved?.targetPersonId) {
        await mergeSessionPersonViewOwnership(resolved.sourcePersonId, resolved.targetPersonId);
      }
      if (resolved) broadcastAll({ type: 'people_updated' });
      writeJson(res, 200, { matched: Boolean(resolved), resolution: resolved });
    } catch (error) {
      writeJson(res, 400, { error: error.message || 'Failed to reconcile external identity' });
    }
    return true;
  }

  if (pathname === '/api/people' && req.method === 'POST') {
    try {
      const payload = JSON.parse(await readBody(req, 32768) || '{}');
      const created = await createPerson(payload);
      writeJson(res, 201, { ...created, people: await listPeopleForClient() });
      broadcastAll({ type: 'people_updated' });
    } catch (error) {
      writeJson(res, 400, { error: error.message || 'Failed to create person' });
    }
    return true;
  }

  const personMatch = /^\/api\/people\/([^/]+)$/.exec(pathname);
  if (personMatch && req.method === 'PATCH') {
    try {
      const payload = JSON.parse(await readBody(req, 32768) || '{}');
      if (!isSessionAdministrator(authSession) && Object.keys(payload).some(k => !['name', 'defaultSessionPersonFilter', 'voiceShortcut', 'mobileInputMode'].includes(k))) {
        writeJson(res, 403, { error: 'Identity changes require an administrator' }); return true;
      }
      if (['voiceShortcut', 'mobileInputMode'].some((key) => Object.prototype.hasOwnProperty.call(payload, key))
        && authSession?.personId !== personMatch[1]) {
        writeJson(res, 403, { error: 'Voice preferences can only be changed by their Person' });
        return true;
      }
      const updated = await updatePerson(personMatch[1], payload, { afterSave: saved =>
        observeSettingRows(settingRows(personSettingValues(saved.after), { scope: 'person', scopeId: saved.personId,
          subjectPersonId: saved.personId, before: personSettingValues(saved.before) }),
        { ...settingActor(authSession), operation: 'change' }) });
      if (!updated) {
        writeJson(res, 404, { error: 'Person not found' });
        return true;
      }
      writeJson(res, 200, { people: (await listPeopleForClient()).filter(p => isSessionAdministrator(authSession) || p.id === authSession.personId) });
      broadcastAll({ type: 'people_updated' });
    } catch (error) {
      writeJson(res, error.statusCode || 400, { error: error.message || 'Failed to update person' });
    }
    return true;
  }

  const personCredentialCollectionMatch = /^\/api\/people\/([^/]+)\/credentials$/.exec(pathname);
  if (personCredentialCollectionMatch && req.method === 'POST') {
    try {
      const payload = JSON.parse(await readBody(req, 32768) || '{}');
      const created = await addPersonCredential(personCredentialCollectionMatch[1], payload);
      if (!created) {
        writeJson(res, 404, { error: 'Person not found' });
        return true;
      }
      writeJson(res, 201, { ...created, people: await listPeopleForClient() });
      broadcastAll({ type: 'people_updated' });
    } catch (error) {
      writeJson(res, error.statusCode || 400, { error: error.message || 'Failed to add credential' });
    }
    return true;
  }

  const personCredentialMatch = /^\/api\/people\/([^/]+)\/credentials\/([^/]+)$/.exec(pathname);
  if (personCredentialMatch && req.method === 'DELETE') {
    let removed;
    try { removed = await removePersonCredential(personCredentialMatch[1], personCredentialMatch[2]); }
    catch (error) { writeJson(res, error.statusCode || 400, { error: error.message }); return true; }
    if (!removed) {
      writeJson(res, 404, { error: 'Credential not found' });
      return true;
    }
    writeJson(res, 200, { people: (await listPeopleForClient()).filter(p => isSessionAdministrator(authSession) || p.id === authSession.personId) });
    broadcastAll({ type: 'people_updated' });
    return true;
  }

  const personIdentityMatch = /^\/api\/people\/([^/]+)\/identities$/.exec(pathname);
  if (personIdentityMatch && req.method === 'POST') {
    try {
      const payload = JSON.parse(await readBody(req, 32768) || '{}');
      const identityId = trimString(payload.identityId);
      if (!identityId) {
        writeJson(res, 400, { error: 'identityId is required' });
        return true;
      }
      const moved = await moveIdentityToPerson(identityId, personIdentityMatch[1]);
      if (!moved) {
        writeJson(res, 404, { error: 'Person or identity not found' });
        return true;
      }
      await mergeSessionPersonViewOwnership(moved.sourcePersonId, moved.targetPersonId);
      writeJson(res, 200, { people: (await listPeopleForClient()).filter(p => isSessionAdministrator(authSession) || p.id === authSession.personId) });
      broadcastAll({ type: 'people_updated' });
    } catch (error) {
      writeJson(res, error.statusCode || 400, { error: error.message || 'Failed to move identity' });
    }
    return true;
  }

  if (pathname === '/api/bootstrap/sessions/restore' && req.method === 'POST') {
    try {
      const result = await backfillBootstrapSessions();
      writeJson(res, 200, {
        ok: true,
        created: result.created,
        updated: result.updated,
        welcomeSessionId: result.welcomeSession?.id || '',
        welcomeSession: result.welcomeSession ? createClientSessionDetail(result.welcomeSession) : null,
      });
    } catch (error) {
      writeJson(res, 500, { error: error.message || 'Failed to restore starter sessions' });
    }
    return true;
  }

  if (pathname === '/api/settings' && req.method === 'GET') {
    try {
      const settings = await loadInstanceSettings({
        includeSecrets: true,
      });
      writeJson(res, 200, {
        settings: buildClientInstanceSettings(settings, { authSession }),
      });
    } catch (error) {
      writeJson(res, 500, { error: error.message || 'Failed to load settings' });
    }
    return true;
  }

  if (pathname === '/api/settings' && req.method === 'PATCH') {
    let payload = {};
    try {
      const body = await readBody(req, 65536);
      payload = body ? JSON.parse(body) : {};
    } catch {
      writeJson(res, 400, { error: 'Invalid request body' });
      return true;
    }
    try {
      const patch = payload?.settings && typeof payload.settings === 'object'
        ? payload.settings
        : payload;
      const settings = await updateInstanceSettings(patch, settingActor(authSession));
      writeJson(res, 200, {
        settings: buildClientInstanceSettings(settings, { authSession }),
      });
      broadcastAll({
        type: 'instance_settings_updated',
        updatedAt: settings?.updatedAt || '',
      });
    } catch (error) {
      writeJson(res, 400, { error: error.message || 'Failed to save settings' });
    }
    return true;
  }

  if (pathname === '/api/automation-runtime-default' && req.method === 'GET') {
    try { writeJson(res, 200, { runtime: await readAutomationRuntimeDefault() }); }
    catch (error) { writeJson(res, 500, { error: error.message }); }
    return true;
  }

  if (pathname === '/api/automation-tasks/inventory' && req.method === 'GET') {
    try {
      res.setHeader('Cache-Control', 'private, no-store');
      writeJson(res, 200, await readAutomationInventory(authSession));
    } catch { writeJson(res, 503, { error:'Automation inventory unavailable' }); }
    return true;
  }

  if (pathname === '/api/automation-tasks' && req.method === 'GET') {
    try {
      const [allTasks, allBackground] = await Promise.all([listAutomationTasks(), listAutomationBackground()]);
      const tasks = allTasks.filter(t => canReadAutomation(authSession, t));
      const backgroundMechanisms = isSessionAdministrator(authSession) ? allBackground : [];
      const automationFlows = await listAutomationFlows(tasks, { backgroundMechanisms });
      writeJson(res, 200, { tasks, backgroundMechanisms, automationFlows });
    } catch (error) {
      writeJson(res, 500, { error: error.message || 'Failed to load automation tasks' });
    }
    return true;
  }

  if (pathname === '/api/automation-tasks' && req.method === 'POST') {
    let payload = {};
    try {
      const body = await readBody(req, 131072);
      payload = body ? JSON.parse(body) : {};
    } catch {
      writeJson(res, 400, { error: 'Invalid request body' });
      return true;
    }
    try {
      const { input, admission } = await prepareAutomationTask(payload, authSession, req);
      const task = await createAutomationTask(input, admission);
      let homeError = '';
      if (payload.automationHome === true) {
        try { task.homeSessionId = (await ensureAutomationHome(task.id, { auth: authSession, brief: payload.homeBrief })).sessionId; }
        catch (error) { homeError = error.message; }
      }
      observeAutomationChange(task, null, authSession);
      writeJson(res, 201, { task, ...(homeError ? { homeError } : {}) });
      broadcastAll({ type: 'automation_tasks_updated', taskId: task.id });
    } catch (error) {
      writeJson(res, 400, { error: error.message || 'Failed to create automation task' });
    }
    return true;
  }

  const homeMatch = /^\/api\/automation-tasks\/((?:trg|sch)_[a-f0-9]{24})\/home$/.exec(pathname);
  if (homeMatch && ['GET', 'POST'].includes(req.method)) {
    try {
      const id = homeMatch[1];
      if (req.method === 'POST') {
        const payload = JSON.parse(await readBody(req, 32768) || '{}');
        if (payload.replaceSessionId && !await canAccessSession(authSession, payload.replaceSessionId)) { writeJson(res, 403, { error: 'Session access denied' }); return true; }
        await ensureAutomationHome(id, { auth: authSession, brief: payload.brief, replaceSessionId: payload.replaceSessionId });
        broadcastAll({ type: 'automation_tasks_updated', taskId: id });
      }
      const home = await readAutomationHomeView(id);
      writeJson(res, home ? 200 : 404, home ? { home } : { error: 'Automation home not found' });
    } catch (error) { writeJson(res, 409, { error: error.message }); }
    return true;
  }

  const executionHistoryMatch = /^\/api\/automation-tasks\/((?:trg|sch)_[a-f0-9]{24})\/executions$/.exec(pathname);
  if (executionHistoryMatch && req.method === 'GET') {
    try {
      const history = await listAutomationTaskExecutions(executionHistoryMatch[1], {
        cursor: parsedUrl.query.cursor || '', limit: Number(parsedUrl.query.limit || 25),
        status: parsedUrl.query.status || 'all', scope: parsedUrl.query.scope || 'task',
      });
      if (!history) writeJson(res, 404, { error: 'Automation task not found' });
      else writeJson(res, 200, history);
    } catch (error) { writeJson(res, 400, { error: error.message }); }
    return true;
  }

  const deliverySettingMatch = /^\/api\/automation-tasks\/((?:trg|sch)_[a-f0-9]{24})\/delivery$/.exec(pathname);
  if (deliverySettingMatch && req.method === 'PATCH') {
    try {
      const task = await getAutomationTask(deliverySettingMatch[1]);
      if (!task) { writeJson(res, 404, { error: 'Automation task not found' }); return true; }
      const input = JSON.parse(await readBody(req, 4096));
      await setAutomationDelivery(task, input, authSession);
      writeJson(res, 200, { task: await getAutomationTask(task.id) });
      broadcastAll({ type: 'automation_tasks_updated', taskId: task.id });
    } catch (error) { writeJson(res, error.status || 400, { error: error.message }); }
    return true;
  }

  const automationTaskMatch = /^\/api\/automation-tasks\/((?:trg|sch)_[a-f0-9]{24})(?:\/(pause|resume|cancel|review))?$/.exec(pathname);
  if (automationTaskMatch && req.method === 'GET' && !automationTaskMatch[2]) {
    const task = await getAutomationTask(automationTaskMatch[1]);
    if (!task) writeJson(res, 404, { error: 'Automation task not found' });
    else writeJson(res, 200, { task });
    return true;
  }
  if (automationTaskMatch && req.method === 'PATCH' && !automationTaskMatch[2]) {
    try {
      const payload = JSON.parse(await readBody(req, 32768));
      const id = automationTaskMatch[1];
      const recurring = id.startsWith('sch_');
      const current = await (recurring ? getRecurringSchedule(id) : getTrigger(id));
      if (!current) { writeJson(res, 404, { error: 'Automation task not found' }); return true; }
      if (Object.keys(payload).some(key => !['runtimePolicy', 'tool', 'model', 'effort', 'thinking'].includes(key))) {
        throw new Error('Only runtime settings can be edited here');
      }
      const patch = await prepareScheduledRuntimePatch(current, payload, authSession);
      await (recurring ? updateRecurringSchedule(id, patch) : updateTrigger(id, patch));
      const saved = await getAutomationTask(id);
      observeAutomationChange(await (recurring ? getRecurringSchedule(id) : getTrigger(id)), current, authSession);
      await recordAutomationHomeChange(await (recurring ? getRecurringSchedule(id) : getTrigger(id)), current, authSession);
      writeJson(res, 200, { task: saved });
      broadcastAll({ type: 'automation_tasks_updated', taskId: id });
    } catch (error) { writeJson(res, 400, { error: error.message }); }
    return true;
  }
  if (automationTaskMatch && req.method === 'POST' && automationTaskMatch[2]) {
    try {
      const recurring = automationTaskMatch[1].startsWith('sch_');
      const before = await (recurring ? getRecurringSchedule(automationTaskMatch[1]) : getTrigger(automationTaskMatch[1]));
      const result = await applyAutomationTaskAction(automationTaskMatch[1], automationTaskMatch[2],
        { actorPersonId: authSession?.authKind !== 'service' ? authSession?.personId : '' });
      if (!result) {
        writeJson(res, 404, { error: 'Automation task not found' });
        return true;
      }
      observeAutomationChange(await (recurring ? getRecurringSchedule(automationTaskMatch[1]) : getTrigger(automationTaskMatch[1])), before, authSession, automationTaskMatch[2]);
      await recordAutomationHomeChange(await (recurring ? getRecurringSchedule(automationTaskMatch[1]) : getTrigger(automationTaskMatch[1])), before, authSession, automationTaskMatch[2], { cancellation: result.cancellation });
      writeJson(res, 200, result);
      broadcastAll({ type: 'automation_tasks_updated', taskId: result.task.id });
    } catch (error) {
      writeJson(res, 409, { error: error.message || 'Failed to update automation task' });
    }
    return true;
  }

  if (pathname === '/api/triggers' && req.method === 'GET') {
    const sessionId = typeof parsedUrl?.query?.sessionId === 'string'
      ? parsedUrl.query.sessionId
      : '';
    const scheduleIdFilter = typeof parsedUrl?.query?.scheduleId === 'string'
      ? parsedUrl.query.scheduleId
      : '';
    const triggers = (await listTriggers({ sessionId, scheduleId: scheduleIdFilter })).filter(t => canReadAutomation(authSession, t));
    writeJson(res, 200, { triggers });
    return true;
  }

  if (pathname === '/api/session-conversations/resolve' && req.method === 'POST') {
    try {
      const payload = JSON.parse(await readBody(req, 32768));
      const session = await findSessionConversation(payload.conversation);
      const continuation = session ? null : await findActiveFeishuThreadExecution(payload.conversation);
      // A bound Feishu input only needs these metadata fields before submission.
      // Do not include history, run projections, or browser connector state.
      const admissionSession = payload.includeFeishuAdmission === true && authSession?.authKind === 'service'
        && session?.conversation?.connector === 'feishu' ? feishuAdmissionSession(session) : null;
      writeJson(res, 200, { sessionId: session?.id || continuation?.sessionId || null,
        ...(admissionSession ? { admissionSession } : {}),
        ...(continuation ? { continuationRunId: continuation.continuationRunId, threadOriginRunId: continuation.threadOriginRunId } : {}),
        conversation: session?.conversation || null });
    } catch (error) { writeJson(res, 400, { error: error.message }); }
    return true;
  }

  if (pathname === '/api/triggers' && req.method === 'POST') {
    let payload = {};
    try {
      const body = await readBody(req, 32768);
      payload = body ? JSON.parse(body) : {};
    } catch {
      writeJson(res, 400, { error: 'Invalid request body' });
      return true;
    }
    try {
      if (Object.prototype.hasOwnProperty.call(payload, 'thinking') && typeof payload.thinking !== 'boolean') {
        writeJson(res, 400, { error: 'thinking must be a boolean' });
        return true;
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'enabled') && typeof payload.enabled !== 'boolean') {
        writeJson(res, 400, { error: 'enabled must be a boolean' });
        return true;
      }
      const { input, admission } = await prepareScheduledTask(payload, { authSession, req });
      const trigger = await createTrigger(input, admission);
      let homeError = '';
      if (!trigger.scheduleId && trigger.sessionTemplate?.sessionCollection === 'automations') {
        try { await ensureAutomationHome(trigger.id, { auth: authSession }); }
        catch (error) { homeError = error.message; }
      }
      observeAutomationChange(trigger, null, authSession);
      await recordAutomationHomeChange(trigger, null, authSession);
      writeJson(res, 201, { trigger, ...(homeError ? { homeError } : {}) });
      broadcastAll({ type: 'automation_tasks_updated', taskId: trigger.id });
    } catch (error) {
      writeJson(res, 400, { error: error.message || 'Failed to create trigger' });
    }
    return true;
  }

  if (triggerId && req.method === 'GET') {
    const trigger = await getTrigger(triggerId);
    if (!trigger) {
      writeJson(res, 404, { error: 'Trigger not found' });
      return true;
    }
    writeJson(res, 200, { trigger });
    return true;
  }

  if (triggerId && req.method === 'PATCH') {
    let payload = {};
    try {
      const body = await readBody(req, 32768);
      payload = body ? JSON.parse(body) : {};
    } catch {
      writeJson(res, 400, { error: 'Invalid request body' });
      return true;
    }
    try {
      if (Object.prototype.hasOwnProperty.call(payload, 'thinking') && typeof payload.thinking !== 'boolean') {
        writeJson(res, 400, { error: 'thinking must be a boolean' });
        return true;
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'enabled') && typeof payload.enabled !== 'boolean') {
        writeJson(res, 400, { error: 'enabled must be a boolean' });
        return true;
      }
      const current = await getTrigger(triggerId);
      const trigger = current ? await updateTrigger(triggerId, await prepareScheduledRuntimePatch(current, payload || {}, authSession)) : null;
      if (!trigger) {
        writeJson(res, 404, { error: 'Trigger not found' });
        return true;
      }
      observeAutomationChange(trigger, current, authSession);
      await recordAutomationHomeChange(trigger, current, authSession);
      writeJson(res, 200, { trigger });
      broadcastAll({ type: 'automation_tasks_updated', taskId: trigger.id });
    } catch (error) {
      writeJson(res, 400, { error: error.message || 'Failed to update trigger' });
    }
    return true;
  }

  if (triggerId && req.method === 'DELETE') {
    const trigger = await deleteTrigger(triggerId);
    if (!trigger) {
      writeJson(res, 404, { error: 'Trigger not found' });
      return true;
    }
    observeAutomationChange(trigger, null, authSession, 'delete');
    await recordAutomationHomeChange(trigger, null, authSession, 'delete');
    writeJson(res, 200, { ok: true, trigger });
    broadcastAll({ type: 'automation_tasks_updated', taskId: trigger.id });
    return true;
  }

  if (pathname === '/api/schedules' && req.method === 'GET') {
    const sessionId = typeof parsedUrl?.query?.sessionId === 'string' ? parsedUrl.query.sessionId : '';
    writeJson(res, 200, { schedules: (await listRecurringSchedules({ sessionId })).filter(t => canReadAutomation(authSession, t)) });
    return true;
  }

  if (pathname === '/api/schedules' && req.method === 'POST') {
    let payload = {};
    try {
      const body = await readBody(req, 131072);
      payload = body ? JSON.parse(body) : {};
    } catch {
      writeJson(res, 400, { error: 'Invalid request body' });
      return true;
    }
    try {
      const { input, admission } = await prepareScheduledTask(payload, { authSession, recurring: true, req });
      const schedule = await createRecurringSchedule(input, admission);
      let homeError = '';
      if (schedule.sessionTemplate?.sessionCollection === 'automations') {
        try { await ensureAutomationHome(schedule.id, { auth: authSession }); }
        catch (error) { homeError = error.message; }
      }
      observeAutomationChange(schedule, null, authSession);
      await recordAutomationHomeChange(schedule, null, authSession);
      writeJson(res, 201, { schedule, ...(homeError ? { homeError } : {}) });
      broadcastAll({ type: 'automation_tasks_updated', taskId: schedule.id });
    } catch (error) {
      writeJson(res, 400, { error: error.message || 'Failed to create schedule' });
    }
    return true;
  }

  if (scheduleId && req.method === 'GET') {
    const schedule = await getRecurringSchedule(scheduleId);
    if (!schedule) writeJson(res, 404, { error: 'Schedule not found' });
    else writeJson(res, 200, { schedule });
    return true;
  }

  if (scheduleId && req.method === 'PATCH') {
    let payload = {};
    try {
      const body = await readBody(req, 131072);
      payload = body ? JSON.parse(body) : {};
    } catch {
      writeJson(res, 400, { error: 'Invalid request body' });
      return true;
    }
    try {
      if (Object.prototype.hasOwnProperty.call(payload, 'sessionId')) {
        throw new Error('The source session is immutable; create a new schedule instead');
      }
      const current = await getRecurringSchedule(scheduleId);
      const schedule = current ? await updateRecurringSchedule(scheduleId, await prepareScheduledRuntimePatch(current, payload, authSession)) : null;
      if (!schedule) {
        writeJson(res, 404, { error: 'Schedule not found' });
        return true;
      }
      let cancellation = null;
      if (payload.enabled === false || ['paused', 'cancelled'].includes(trimString(payload.status).toLowerCase())) {
        cancellation = await cancelScheduleTriggers(scheduleId, { includeActive: payload.includeActive === true });
      }
      observeAutomationChange(schedule, current, authSession);
      await recordAutomationHomeChange(schedule, current, authSession, '', { reason: payload.changeReason, sourceSessionId: payload.changeSourceSessionId, sourceRequestId: payload.changeSourceRequestId, includeActive: payload.includeActive, cancellation });
      writeJson(res, 200, { schedule, cancellation });
      broadcastAll({ type: 'automation_tasks_updated', taskId: schedule.id });
    } catch (error) {
      writeJson(res, 400, { error: error.message || 'Failed to update schedule' });
    }
    return true;
  }

  if (scheduleId && req.method === 'DELETE') {
    const schedule = await deleteRecurringSchedule(scheduleId);
    if (!schedule) {
      writeJson(res, 404, { error: 'Schedule not found' });
      return true;
    }
    const cancellation = await cancelScheduleTriggers(scheduleId, { includeActive: false });
    observeAutomationChange(schedule, null, authSession, 'delete');
    await recordAutomationHomeChange(schedule, null, authSession, 'delete');
    writeJson(res, 200, { ok: true, schedule, cancellation });
    broadcastAll({ type: 'automation_tasks_updated', taskId: schedule.id });
    return true;
  }

  if (pathname === '/api/source-delivery-issues' && req.method === 'GET') {
    const issues = await listSourceDeliveryIssues();
    const names = new Map(await Promise.all([...new Set(issues.map(issue => issue.sessionId))]
      .map(async id => [id, await findSessionMeta(id)])));
    writeJson(res, 200, { issues: issues.map(issue => ({ ...issue,
      sessionName: names.get(issue.sessionId)?.name || '',
      hasSession: Boolean(names.get(issue.sessionId)),
    })) });
    return true;
  }

  if (pathname === '/api/source-deliveries' && req.method === 'POST') {
    try {
      const payload = JSON.parse(await readBody(req, 1024 * 1024));
      if (['renewal', 'gate_failure'].includes(payload.automationControl?.surface)) throw new Error('Private automation control delivery is internal');
      if ((payload.reaction || payload.automationControl) && authSession?.authKind !== 'service') {
        writeJson(res, 403, { error: payload.automationControl
          ? 'Connector service authentication required for automation cards'
          : 'Connector service authentication required for reactions' });
        return true;
      }
      writeJson(res, 202, { delivery: await enqueueSourceDelivery(payload) });
    }
    catch (error) { writeJson(res, 400, { error: error.message }); }
    return true;
  }

  if (pathname === '/api/source-deliveries' && req.method === 'GET') {
    const filters = {
      connector: typeof parsedUrl?.query?.connector === 'string' ? parsedUrl.query.connector : '',
      sourceRouteId: typeof parsedUrl?.query?.sourceRouteId === 'string' ? parsedUrl.query.sourceRouteId : '',
      state: typeof parsedUrl?.query?.state === 'string' ? parsedUrl.query.state : '',
      sessionId: typeof parsedUrl?.query?.sessionId === 'string' ? parsedUrl.query.sessionId : '',
    };
    writeJson(res, 200, {
      deliveries: await listSourceDeliveries(filters),
      ...(parsedUrl?.query?.includeActivity === 'true' ? { activity: await listSourceDeliveryActivity(filters) } : {}),
    });
    return true;
  }

  if (pathname === '/api/source-deliveries/claim' && req.method === 'POST') {
    let payload = {};
    const abortController = new AbortController();
    const abortWait = () => abortController.abort();
    res.once('close', abortWait);
    try {
      const body = await readBody(req, 32768);
      payload = body ? JSON.parse(body) : {};
      const claim = payload.waitMs
        ? await claimSourceDeliveryWithWait({ ...payload, signal: abortController.signal })
        : await claimSourceDelivery(payload);
      res.off('close', abortWait);
      if (abortController.signal.aborted || res.destroyed) return true;
      writeJson(res, 200, { claim });
    } catch (error) {
      res.off('close', abortWait);
      if (abortController.signal.aborted || res.destroyed) return true;
      writeJson(res, 400, { error: error.message || 'Failed to claim source delivery' });
    }
    return true;
  }

  if (sourceDeliveryRoute && req.method === 'POST') {
    let payload = {};
    try {
      const body = await readBody(req, 32768);
      payload = body ? JSON.parse(body) : {};
      const delivery = sourceDeliveryRoute.action === 'dismiss'
        ? await dismissSourceDeliveryIssue(sourceDeliveryRoute.deliveryId, { issueVersion: payload.issueVersion, personId: authSession?.personId || 'authenticated' })
        : sourceDeliveryRoute.action === 'resolve' ? await resolveSourceDelivery(sourceDeliveryRoute.deliveryId, payload) : sourceDeliveryRoute.action === 'complete'
        ? await completeSourceDelivery(sourceDeliveryRoute.deliveryId, payload.leaseId, payload)
        : await failSourceDelivery(sourceDeliveryRoute.deliveryId, payload.leaseId, payload.error || 'Delivery failed', payload);
      if (!delivery) writeJson(res, 404, { error: 'Source delivery not found' });
      else writeJson(res, 200, { delivery });
    } catch (error) {
      writeJson(res, error.status === 409 ? 409 : 400, { error: error.message || 'Failed to update source delivery' });
    }
    return true;
  }

  if (pathname === '/api/assets/upload-intents' && req.method === 'POST') {
    let payload = {};
    try {
      const body = await readBody(req, 32768);
      payload = body ? JSON.parse(body) : {};
    } catch {
      writeJson(res, 400, { error: 'Invalid request body' });
      return true;
    }

    const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
    if (!sessionId) {
      writeJson(res, 400, { error: 'sessionId is required' });
      return true;
    }
    if (!await requireSessionAccess(res, authSession, sessionId)) return true;

    try {
      const intent = await createFileAssetUploadIntent({
        sessionId,
        originalName: typeof payload?.originalName === 'string' ? payload.originalName : '',
        mimeType: typeof payload?.mimeType === 'string' ? payload.mimeType : '',
        sizeBytes: payload?.sizeBytes,
        createdBy: authSession?.personId || 'authenticated',
        forceLocal: !FILE_ASSET_STORAGE_ENABLED,
      });
      writeJson(res, 200, intent);
    } catch (error) {
      writeJson(res, error?.statusCode || 400, { error: error.message || 'Failed to create upload intent' });
    }
    return true;
  }

  if (fileAssetRoute && req.method === 'GET' && !fileAssetRoute.action) {
    const asset = await getFileAsset(fileAssetRoute.assetId);
    if (!asset) {
      writeJson(res, 404, { error: 'Asset not found' });
      return true;
    }
    if (!await requireSessionAccess(res, authSession, asset.sessionId)) return true;
    const clientAsset = await getFileAssetForClient(asset.id, {
      includeDirectUrl: asset.status === 'ready',
    });
    writeJson(res, 200, { asset: clientAsset });
    return true;
  }

  if (fileAssetRoute?.action === 'upload' && (req.method === 'PUT' || req.method === 'POST')) {
    const asset = await getFileAsset(fileAssetRoute.assetId);
    if (!asset) {
      writeJson(res, 404, { error: 'Asset not found' });
      return true;
    }
    if (!await requireSessionAccess(res, authSession, asset.sessionId)) return true;

    try {
      await ingestFileAssetUpload(asset.id, req);
      res.writeHead(200, buildHeaders({
        ETag: `"${asset.id}"`,
        'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
      }));
      res.end();
    } catch (error) {
      writeJson(res, error?.statusCode || 400, { error: error.message || 'Failed to upload asset body' });
    }
    return true;
  }

  if (fileAssetRoute?.action === 'finalize' && req.method === 'POST') {
    const asset = await getFileAsset(fileAssetRoute.assetId);
    if (!asset) {
      writeJson(res, 404, { error: 'Asset not found' });
      return true;
    }
    if (!await requireSessionAccess(res, authSession, asset.sessionId)) return true;

    let payload = {};
    try {
      const body = await readBody(req, 32768);
      payload = body ? JSON.parse(body) : {};
    } catch {
      writeJson(res, 400, { error: 'Invalid request body' });
      return true;
    }

    try {
      const next = await finalizeFileAssetUpload(asset.id, {
        sizeBytes: payload?.sizeBytes,
        etag: typeof payload?.etag === 'string' ? payload.etag : '',
      });
      writeJson(res, 200, { asset: next });
    } catch (error) {
      writeJson(res, error?.statusCode || 400, { error: error.message || 'Failed to finalize asset upload' });
    }
    return true;
  }

  if (fileAssetRoute?.action === 'download' && req.method === 'GET') {
    const asset = await getFileAsset(fileAssetRoute.assetId);
    if (!asset) {
      writeJson(res, 404, { error: 'Asset not found' });
      return true;
    }
    if (!await requireSessionAccess(res, authSession, asset.sessionId)) return true;
    const downloadRequested = String(parsedUrl?.query?.download || '') === '1';
    observeUsage({ event: 'artifact_access_requested', surface: authSession?.authKind === 'service' ? 'agent' : 'web',
      actorKind: authSession?.authKind === 'service' ? 'agent' : 'human', sessionId: asset.sessionId,
      objectId: asset.id || fileAssetRoute.assetId, kind: artifactKind(asset.mimeType),
      action: downloadRequested ? 'download' : 'preview' }, { personId: authSession?.personId });

    try {
      if (asset.storage?.provider === 'local') {
        const localPath = await localizeFileAsset(asset);
        streamResponse(res, localPath, {
          'Content-Type': asset.mimeType || 'application/octet-stream',
          'Content-Disposition': buildAttachmentContentDisposition(asset.originalName, { attachment: downloadRequested }),
          'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
        });
        return true;
      }
      const direct = await buildFileAssetDirectUrl(asset, { attachment: downloadRequested });
      res.writeHead(302, buildHeaders({
        Location: direct.url,
        'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
      }));
      res.end();
    } catch (error) {
      writeJson(res, error?.statusCode || 400, { error: error.message || 'Failed to build asset download link' });
    }
    return true;
  }

  if (pathname === '/api/usage/session-totals' && req.method === 'GET') {
    writeJsonCached(req, res, await getSessionTokenTotals());
    return true;
  }

  if (pathname === '/api/usage/summary' && req.method === 'GET') {
    const identityKind = typeof parsedUrl?.query?.identityKind === 'string'
      ? parsedUrl.query.identityKind.trim()
      : '';
    const identityId = typeof parsedUrl?.query?.identityId === 'string'
      ? parsedUrl.query.identityId.trim()
      : '';
    const sessionId = typeof parsedUrl?.query?.sessionId === 'string'
      ? parsedUrl.query.sessionId.trim()
      : '';
    const tool = typeof parsedUrl?.query?.tool === 'string'
      ? parsedUrl.query.tool.trim()
      : '';
    const model = typeof parsedUrl?.query?.model === 'string'
      ? parsedUrl.query.model.trim()
      : '';
    const summary = await queryUsageLedger({
      days: parsePositiveInteger(parsedUrl?.query?.days, 7),
      top: parsePositiveInteger(parsedUrl?.query?.top, 10),
      identityKind,
      identityId,
      sessionId,
      tool,
      model,
    });
    writeJsonCached(req, res, summary);
    return true;
  }

  if (pathname === '/api/monitoring/prompt-review' && req.method === 'GET') {
    try { writeJson(res, 200, await readPromptReview(parsedUrl.query || {})); }
    catch { writeJson(res, 503, { error: 'Prompt review state unavailable' }); }
    return true;
  }
  if (pathname === '/api/monitoring/prompt-review/source' && req.method === 'GET') {
    try {
      const source = await readPromptReviewSource(parsedUrl.query?.id);
      writeJson(res, source ? 200 : 404, source || { error: 'Unknown reviewed source' });
    } catch { writeJson(res, 410, { error: 'Reviewed source is no longer retrievable' }); }
    return true;
  }
  if (pathname === '/api/monitoring/prompt-review/run' && req.method === 'POST') {
    if (req.headers['sec-fetch-site'] === 'cross-site') { writeJson(res, 403, { error: 'Same-site request required' }); return true; }
    try { writeJson(res, 202, await launchPromptReview()); }
    catch { writeJson(res, 503, { error: 'Prompt review launch failed' }); }
    return true;
  }
  if (pathname === '/api/monitoring/context-source' && req.method === 'GET') {
    const body = await readContextSource(parsedUrl?.query?.id);
    if (body === null) {
      writeJson(res, 404, { error: 'Unknown context source' }); return true;
    }
    try {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(body);
    } catch { writeJson(res, 404, { error: 'Context source unavailable' }); }
    return true;
  }

  if (pathname === '/api/monitoring/sessions' && req.method === 'GET') {
    try {
      const dashboard = parsedUrl?.query?.dashboard === '1';
      const data = await sessionMonitoringClient.read({ days: parsedUrl?.query?.days, dashboard });
      const view = parsedUrl?.query?.compact === '1' ? await compactSessionMonitoring(data, getSessionMonitoringActivity) : { ...data };
      try { view.diagnostics = await readSessionDiagnostics(); }
      catch { view.diagnostics = { unavailable: true, incidents: [] }; }
      writeJson(res, 200, view);
    }
    catch { writeJson(res, 503, { error: 'Session monitoring is temporarily unavailable' }); }
    return true;
  }

  if (pathname === '/api/monitoring/overview' && req.method === 'GET') {
    try {
      writeJson(res, 200, await readMonitoringOverview({ days: Number(parsedUrl?.query?.days) || 7 }));
    } catch {
      writeJson(res, 503, { error: 'Monitoring information is temporarily unavailable' });
    }
    return true;
  }

  const progressPolicyMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/(progress-policy|progress-card)$/);
  if (progressPolicyMatch && req.method === 'POST') {
    const id = progressPolicyMatch[1];
    if (!await requireSessionAccess(res, authSession, id)) return true;
    try {
      const patch = JSON.parse(await readBody(req, 4096));
      if (progressPolicyMatch[2] === 'progress-card') {
        const session = await updateProgressCardDisclosure(id, patch);
        // The disclosure receipt needs metadata only. Rebuilding the entire
        // Session here adds another history read to a simple button click.
        writeJson(res, 200, { session: createClientSessionDetail(session) });
      } else {
        await updateSessionProgressPolicy(id, patch);
        writeJson(res, 200, { session: await getSessionForClient(id) });
      }
    } catch (error) {
      writeJson(res, error.status || 400, { error: error.message });
    }
    return true;
  }

  if (pathname.startsWith('/api/sessions/') && req.method === 'PATCH') {
    const parts = pathname.split('/').filter(Boolean);
    const sessionId = parts[2];
    if (parts.length !== 3 || parts[0] !== 'api' || parts[1] !== 'sessions' || !sessionId) {
      writeJson(res, 400, { error: 'Invalid session path' });
      return true;
    }
    if (!await requireSessionAccess(res, authSession, sessionId)) return true;
    let body;
    try { body = await readBody(req, 10240); } catch {
      writeJson(res, 400, { error: 'Bad request' });
      return true;
    }
    let patch;
    try { patch = JSON.parse(body); } catch {
      writeJson(res, 400, { error: 'Invalid request body' });
      return true;
    }
    const hasConversationPatch = Object.hasOwn(patch || {}, 'conversation');
    if (hasConversationPatch && !isSessionAdministrator(authSession)) {
      writeJson(res, 403, { error: 'Conversation binding requires an administrator' }); return true;
    }
    if (hasConversationPatch) {
      try { requireConversation(patch.conversation); }
      catch (error) { writeJson(res, 400, { error: error.message }); return true; }
    }
    const hasArchivedPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'archived');
    const hasPinnedPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'pinned');
    const hasToolPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'tool');
    const hasModelPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'model');
    const hasEffortPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'effort');
    const hasThinkingPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'thinking');
    const hasFeishuRuntimePatch = Object.prototype.hasOwnProperty.call(patch || {}, 'feishuRuntimeSelection');
    const hasRuntimeTierPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'runtimeTier');
    if (hasFeishuRuntimePatch) {
      try { patch.feishuRuntimeSelection = normalizeExternalRuntimeOverride(patch.feishuRuntimeSelection); }
      catch (error) { writeJson(res, 400, { error: error.message }); return true; }
    }
    const hasSpacePatch = Object.prototype.hasOwnProperty.call(patch || {}, 'space');
    const hasGroupPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'group');
    const hasSessionCollectionPatch = Object.hasOwn(patch || {}, 'sessionCollection');
    if (hasSessionCollectionPatch) {
      try {
        const collection = normalizeSessionCollection(patch.sessionCollection);
        if (collection && !canCollectAutomationSession(await getSession(sessionId))) {
          throw new Error('Only scheduled execution Sessions can enter automations');
        }
      } catch (error) { writeJson(res, 400, { error: error.message }); return true; }
    }
    const hasDescriptionPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'description');
    const hasSystemPromptPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'systemPrompt');
    const hasWorkboardPilotPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'workboardPilot');
    const hasSidebarOrderPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'sidebarOrder');
    const hasActiveAgreementsPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'activeAgreements');
    const hasWorkflowStatePatch = Object.prototype.hasOwnProperty.call(patch || {}, 'workflowState');
    const hasWorkflowPriorityPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'workflowPriority');
    const hasLastReviewedAtPatch = Object.prototype.hasOwnProperty.call(patch || {}, 'lastReviewedAt');
    const hasEntryModePatch = Object.prototype.hasOwnProperty.call(patch || {}, 'entryMode');
    if (hasArchivedPatch && typeof patch.archived !== 'boolean') {
      writeJson(res, 400, { error: 'archived must be a boolean' });
      return true;
    }
    if (hasPinnedPatch && typeof patch.pinned !== 'boolean') {
      writeJson(res, 400, { error: 'pinned must be a boolean' });
      return true;
    }
    if (Object.hasOwn(patch || {}, 'feishuAntigravityHost') && (authSession?.authKind !== 'service'
        || patch.tool !== 'antigravity' || typeof patch.feishuAntigravityHost !== 'boolean')) {
      writeJson(res, 400, { error: 'Feishu Antigravity account selection requires a connector runtime change' });
      return true;
    }
    if (hasToolPatch && typeof patch.tool !== 'string') {
      writeJson(res, 400, { error: 'tool must be a string' });
      return true;
    }
    if (hasModelPatch && typeof patch.model !== 'string') {
      writeJson(res, 400, { error: 'model must be a string' });
      return true;
    }
    if (hasEffortPatch && typeof patch.effort !== 'string') {
      writeJson(res, 400, { error: 'effort must be a string' });
      return true;
    }
    if (hasThinkingPatch && typeof patch.thinking !== 'boolean') {
      writeJson(res, 400, { error: 'thinking must be a boolean' });
      return true;
    }
    if (hasRuntimeTierPatch && typeof patch.runtimeTier !== 'string') {
      writeJson(res, 400, { error: 'runtimeTier must be a string' });
      return true;
    }
    if (hasRuntimeTierPatch && (hasToolPatch || hasModelPatch || hasEffortPatch || hasThinkingPatch || hasFeishuRuntimePatch)) {
      writeJson(res, 400, { error: 'runtimeTier cannot be combined with explicit runtime fields' });
      return true;
    }
    if (hasSpacePatch && patch.space !== null && typeof patch.space !== 'string') {
      writeJson(res, 400, { error: 'space must be a string or null' });
      return true;
    }
    if (hasGroupPatch && patch.group !== null && typeof patch.group !== 'string') {
      writeJson(res, 400, { error: 'group must be a string or null' });
      return true;
    }
    if (hasDescriptionPatch && patch.description !== null && typeof patch.description !== 'string') {
      writeJson(res, 400, { error: 'description must be a string or null' });
      return true;
    }
    if (hasSystemPromptPatch && patch.systemPrompt !== null && typeof patch.systemPrompt !== 'string') {
      writeJson(res, 400, { error: 'systemPrompt must be a string or null' });
      return true;
    }
    if (hasWorkboardPilotPatch && typeof patch.workboardPilot !== 'boolean') {
      writeJson(res, 400, { error: 'workboardPilot must be a boolean' });
      return true;
    }
    if (hasSidebarOrderPatch && patch.sidebarOrder !== null && (!Number.isInteger(patch.sidebarOrder) || patch.sidebarOrder < 1)) {
      writeJson(res, 400, { error: 'sidebarOrder must be a positive integer or null' });
      return true;
    }
    if (hasActiveAgreementsPatch && patch.activeAgreements !== null && !Array.isArray(patch.activeAgreements)) {
      writeJson(res, 400, { error: 'activeAgreements must be an array of strings or null' });
      return true;
    }
    if (hasActiveAgreementsPatch && Array.isArray(patch.activeAgreements)) {
      const invalidAgreement = patch.activeAgreements.find((entry) => typeof entry !== 'string');
      if (invalidAgreement !== undefined) {
        writeJson(res, 400, { error: 'activeAgreements must contain only strings' });
        return true;
      }
    }
    if (hasWorkflowStatePatch && patch.workflowState !== null && typeof patch.workflowState !== 'string') {
      writeJson(res, 400, { error: 'workflowState must be a string or null' });
      return true;
    }
    if (hasWorkflowPriorityPatch && patch.workflowPriority !== null && typeof patch.workflowPriority !== 'string') {
      writeJson(res, 400, { error: 'workflowPriority must be a string or null' });
      return true;
    }
    if (hasLastReviewedAtPatch && patch.lastReviewedAt !== null && typeof patch.lastReviewedAt !== 'string') {
      writeJson(res, 400, { error: 'lastReviewedAt must be a string or null' });
      return true;
    }
    if (hasEntryModePatch && patch.entryMode !== null && typeof patch.entryMode !== 'string') {
      writeJson(res, 400, { error: 'entryMode must be a string or null' });
      return true;
    }
    let runtimeTierPreset = null;
    if (hasRuntimeTierPatch) {
      try {
        runtimeTierPreset = await resolveJevTierPreset(patch.runtimeTier);
      } catch (error) {
        writeJson(res, 400, { error: error.message });
        return true;
      }
    }
    if (hasToolPatch || hasModelPatch || hasEffortPatch || hasThinkingPatch || hasFeishuRuntimePatch || hasRuntimeTierPatch) {
      const targetSession = await getSession(sessionId);
      if (isQuickSession(targetSession)) {
        writeJson(res, 409, {
          error: 'Quick Session 的 Harness、模型和 Effort 在创建时固定；请新建 Standard Session。',
          code: 'QUICK_SESSION_RUNTIME_IMMUTABLE',
        });
        return true;
      }
    }
    if (
      hasWorkflowStatePatch
      && patch.workflowState !== null
      && String(patch.workflowState).trim()
      && !normalizeSessionWorkflowState(String(patch.workflowState))
    ) {
      writeJson(res, 400, { error: 'workflowState must be parked, waiting_user, or done' });
      return true;
    }
    if (
      hasWorkflowPriorityPatch
      && patch.workflowPriority !== null
      && String(patch.workflowPriority).trim()
      && !normalizeSessionWorkflowPriority(String(patch.workflowPriority))
    ) {
      writeJson(res, 400, { error: 'workflowPriority must be high, medium, or low' });
      return true;
    }
    if (
      hasLastReviewedAtPatch
      && patch.lastReviewedAt !== null
      && String(patch.lastReviewedAt).trim()
      && !Number.isFinite(Date.parse(String(patch.lastReviewedAt).trim()))
    ) {
      writeJson(res, 400, { error: 'lastReviewedAt must be a valid timestamp or null' });
      return true;
    }
    if (
      hasEntryModePatch
      && patch.entryMode !== null
      && String(patch.entryMode).trim()
      && !normalizeSessionEntryMode(String(patch.entryMode), { allowDefault: true })
    ) {
      writeJson(res, 400, { error: 'entryMode must be read, resume, or null' });
      return true;
    }
    let session = null;
    if (hasConversationPatch) {
      try { session = await updateSessionConversation(sessionId, patch.conversation); }
      catch (error) { writeJson(res, 400, { error: error.message }); return true; }
    }
    if (typeof patch.name === 'string' && patch.name.trim()) {
      session = await renameSession(sessionId, patch.name.trim(), {
        viewPersonId: authSession?.personId || '',
      });
    }
    if (hasArchivedPatch) {
      session = await setSessionArchived(sessionId, patch.archived) || session;
    }
    if (hasPinnedPatch) {
      session = await setSessionPinned(sessionId, patch.pinned) || session;
    }
    if (hasSpacePatch || hasGroupPatch || hasDescriptionPatch || hasSidebarOrderPatch || hasSessionCollectionPatch) {
      session = await updateSessionGrouping(sessionId, {
        ...(hasSessionCollectionPatch ? { sessionCollection: patch.sessionCollection } : {}),
        ...(hasSpacePatch ? { space: patch.space ?? '' } : {}),
        ...(hasGroupPatch ? { group: patch.group ?? '' } : {}),
        ...(hasDescriptionPatch ? { description: patch.description ?? '' } : {}),
        ...(hasSidebarOrderPatch ? { sidebarOrder: patch.sidebarOrder ?? null } : {}),
      }, { personId: authSession?.personId || '' }) || session;
    }
    if (hasActiveAgreementsPatch) {
      session = await updateSessionAgreements(sessionId, {
        activeAgreements: patch.activeAgreements ?? [],
      }) || session;
    }
    if (hasSystemPromptPatch) {
      session = await updateSessionSystemPrompt(sessionId, patch.systemPrompt || '') || session;
    }
    if (hasWorkboardPilotPatch) {
      session = await updateSessionWorkboardPilot(sessionId, patch.workboardPilot) || session;
    }
    if (hasWorkflowStatePatch || hasWorkflowPriorityPatch) {
      session = await updateSessionWorkflowClassification(sessionId, {
        ...(hasWorkflowStatePatch ? { workflowState: patch.workflowState || '' } : {}),
        ...(hasWorkflowPriorityPatch ? { workflowPriority: patch.workflowPriority || '' } : {}),
      }) || session;
    }
    if (hasToolPatch || hasModelPatch || hasEffortPatch || hasThinkingPatch || hasFeishuRuntimePatch || hasRuntimeTierPatch) {
      const beforeRuntimeUsage = await getSession(sessionId);
      session = await updateSessionRuntimePreferences(sessionId, {
        ...(hasRuntimeTierPatch ? {
          runtimeTier: runtimeTierPreset.tier,
          tool: runtimeTierPreset.tool,
          model: runtimeTierPreset.model,
          effort: runtimeTierPreset.effort,
          thinking: runtimeTierPreset.thinking,
        } : {}),
        ...(hasFeishuRuntimePatch ? { feishuRuntimeSelection: patch.feishuRuntimeSelection } : {}),
        ...(hasToolPatch && typeof patch.feishuAntigravityHost === 'boolean'
          ? { feishuAntigravityHost: patch.feishuAntigravityHost } : {}),
        ...(hasToolPatch ? { tool: patch.tool } : {}),
        ...(hasModelPatch ? { model: patch.model } : {}),
        ...(hasEffortPatch ? { effort: patch.effort } : {}),
        ...(hasThinkingPatch ? { thinking: patch.thinking } : {}),
      }) || session;
      if (runtimeUsageChanged(beforeRuntimeUsage, session)) observeIntervention(sessionId, 'runtime_change', authSession);
    }
    if (hasLastReviewedAtPatch) {
      session = await updateSessionLastReviewedAt(sessionId, patch.lastReviewedAt || '') || session;
    }
    if (hasEntryModePatch) {
      session = await updateSessionEntryMode(sessionId, patch.entryMode || '') || session;
    }
    if (!session) {
      session = await getSessionForClient(sessionId, { viewPersonId: authSession?.personId || '' });
    }
    if (!session) {
      writeJson(res, 404, { error: 'Session not found' });
      return true;
    }
    writeJson(res, 200, { session: createClientSessionDetail(session) });
    return true;
  }

  if (req.method === 'GET' && /^\/api\/sessions\/[^/]+\/workboards$/.test(pathname)) {
    const sessionId = pathname.split('/')[3];
    if (!await requireSessionAccess(res, authSession, sessionId)) return true;
    try {
      const { readSessionWorkboards } = await import('./session-manager.mjs');
      const taskId = new URL(req.url, 'http://localhost').searchParams.get('taskId') || '';
      writeJson(res, 200, await readSessionWorkboards(sessionId, taskId));
    } catch (error) {
      writeJson(res, error.statusCode || 400, { error: error.message });
    }
    return true;
  }

  if (pathname.startsWith('/api/sessions/') && req.method === 'POST') {
    const parts = pathname.split('/').filter(Boolean);
    const sessionId = parts[2];
    const action = parts[3] || null;

    if (parts.length === 4 && parts[0] === 'api' && parts[1] === 'sessions' && sessionId && action === 'assistant-messages') {
      if (!await requireSessionAccess(res, authSession, sessionId)) return true;
      let body;
      try {
        body = await readSessionMessagePayload(req, pathname);
      } catch (err) {
        writeJson(res, err.code === 'BODY_TOO_LARGE' ? 413 : 400, { error: err.code === 'BODY_TOO_LARGE' ? 'Request body too large' : 'Bad request' });
        return true;
      }
      const payload = body;
      if (!payload || typeof payload !== 'object') {
        writeJson(res, 400, { error: 'Invalid request body' });
        return true;
      }
      try {
        const requestedAttachments = Array.isArray(payload?.attachments) ? payload.attachments.filter(Boolean) : [];
        const preSavedAttachments = await resolveRequestedSessionAttachments(authSession, requestedAttachments, {
          sessionId,
          allowLocalPaths: isSessionAdministrator(authSession),
          createdBy: 'assistant',
        });
        const outcome = await appendAssistantMessage(sessionId, payload.text || '', [], {
          requestId: typeof payload?.requestId === 'string' ? payload.requestId.trim() : '',
          runId: typeof payload?.runId === 'string' ? payload.runId.trim() : '',
          source: payload.source || 'assistant_message_api',
          ...(payload.progressMode !== undefined ? { progressMode: payload.progressMode } : {}),
          ...(payload.workboard ? { workboard: payload.workboard } : {}),
          ...(payload.workboardPatch ? { workboardPatch: payload.workboardPatch } : {}),
          ...(preSavedAttachments.length > 0 ? { preSavedAttachments } : {}),
        });
        writeJson(res, 201, {
          event: outcome.event,
          ...(outcome.progressPolicy ? { progressPolicy: outcome.progressPolicy } : {}),
          session: createClientSessionDetail(outcome.session),
        });
      } catch (error) {
        const statusCode = error?.code === 'SESSION_ARCHIVED'
          ? 409
          : (Number.isInteger(error?.statusCode) ? error.statusCode : (error?.code === 'MESSAGE_EMPTY' ? 400 : 400));
        writeJson(res, statusCode, { error: error.message || 'Failed to append assistant message' });
      }
      return true;
    }

    if (parts.length === 4 && parts[0] === 'api' && parts[1] === 'sessions' && sessionId && action === 'voice-transcriptions' && req.method === 'POST') {
      if (!await requireSessionAccess(res, authSession, sessionId)) return true;
      writeJson(res, 410, { error: 'Voice transcript cleanup has been removed. Send messages directly.' });
      return true;
    }

    if (parts.length === 4 && parts[0] === 'api' && parts[1] === 'sessions' && sessionId && action === 'compact' && req.method === 'POST') {
      if (!await requireSessionAccess(res, authSession, sessionId)) return true;
      writeJson(res, 410, { error: 'RemoteLab context compaction has been retired; the selected Harness owns context compaction.' });
      return true;
    }

    if (parts.length === 4 && parts[0] === 'api' && parts[1] === 'sessions' && sessionId && action === 'drop-tools' && req.method === 'POST') {
      if (!await requireSessionAccess(res, authSession, sessionId)) return true;
      writeJson(res, 410, { error: 'RemoteLab tool-result dropping has been retired; the selected Harness owns its active context.' });
      return true;
    }

    if (parts.length === 4 && parts[0] === 'api' && parts[1] === 'sessions' && sessionId && action === 'fork') {
      if (!await requireSessionAccess(res, authSession, sessionId)) return true;
      let payload = {};
      try {
        const body = await readBody(req, 10240);
        payload = body ? JSON.parse(body) : {};
      } catch {
        writeJson(res, 400, { error: 'Invalid request body' });
        return true;
      }
      const source = await getSessionForClient(sessionId, { viewPersonId: authSession?.personId || '' });
      if (!source) {
        writeJson(res, 404, { error: 'Session not found' });
        return true;
      }
      if (authSession?.authKind !== 'service' && payload.externalTriggerId) {
        writeJson(res, 403, { error: 'External binding requires service authentication' }); return true;
      }
      const forkOptions = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
      const initiator = await resolveDerivedSessionCreatorIdentity(authSession, source);
      const session = await forkSession(sessionId, {
        ...forkOptions,
        initiatedByIdentityId: initiator.identityId,
        viewPersonId: initiator.personId,
      });
      if (!session) {
        writeJson(res, 409, { error: 'Unable to fork session' });
        return true;
      }
      writeJson(res, 201, { session: createClientSessionDetail(session) });
      return true;
    }

    if (parts.length === 4 && parts[0] === 'api' && parts[1] === 'sessions' && sessionId && action === 'delegate') {
      if (!await requireSessionAccess(res, authSession, sessionId)) return true;
      const source = await getSessionForClient(sessionId, { viewPersonId: authSession?.personId || '' });
      if (!source) {
        writeJson(res, 404, { error: 'Session not found' });
        return true;
      }

      let payload = {};
      try {
        const body = await readBody(req, 32768);
        payload = body ? JSON.parse(body) : {};
      } catch {
        writeJson(res, 400, { error: 'Invalid request body' });
        return true;
      }

      const task = typeof payload?.task === 'string' ? payload.task.trim() : '';
      if (!task) {
        writeJson(res, 400, { error: 'task is required' });
        return true;
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'tool') && payload.tool !== null && typeof payload.tool !== 'string') {
        writeJson(res, 400, { error: 'tool must be a string when provided' });
        return true;
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'internal') && typeof payload.internal !== 'boolean') {
        writeJson(res, 400, { error: 'internal must be a boolean when provided' });
        return true;
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'sourceRunId') && typeof payload.sourceRunId !== 'string') {
        writeJson(res, 400, { error: 'sourceRunId must be a string when provided' });
        return true;
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'context') && typeof payload.context !== 'string') {
        writeJson(res, 400, { error: 'context must be a string when provided' });
        return true;
      }

      try {
        const sourceRunId = typeof payload?.sourceRunId === 'string' ? payload.sourceRunId.trim() : '';
        const initiator = await resolveDerivedSessionCreatorIdentity(authSession, source, sourceRunId);
        const outcome = await delegateSession(sessionId, {
          task,
          context: typeof payload?.context === 'string' ? payload.context.trim() : '',
          sourceRunId,
          name: typeof payload?.name === 'string' ? payload.name.trim() : '',
          tool: typeof payload?.tool === 'string' ? payload.tool.trim() : '',
          internal: payload?.internal === true,
          initiatedByIdentityId: initiator.identityId,
          viewPersonId: initiator.personId,
        });
        if (!outcome?.session) {
          writeJson(res, 409, { error: 'Unable to delegate session' });
          return true;
        }
        writeJson(res, 201, {
          session: createClientSessionDetail(outcome.session),
          run: outcome.run || null,
          sessionUrl: outcome.sessionUrl,
          noticeDelivery: outcome.noticeDelivery,
        });
      } catch (error) {
        writeJson(res, 400, { error: error.message || 'Failed to delegate session' });
      }
      return true;
    }
  }

  if (pathname.startsWith('/api/sessions/') && pathname.endsWith('/share') && req.method === 'POST') {
    const parts = pathname.split('/').filter(Boolean);
    const id = parts[2];
    if (parts.length !== 4 || parts[0] !== 'api' || parts[1] !== 'sessions' || parts[3] !== 'share' || !id) {
      writeJson(res, 400, { error: 'Invalid session share path' });
      return true;
    }

    const session = await getSessionForClient(id, { viewPersonId: authSession?.personId || '' });
    if (!session) {
      writeJson(res, 404, { error: 'Session not found' });
      return true;
    }

    const snapshot = await createShareSnapshot(session, await getHistory(id));
    writeJson(res, 201, {
      share: {
        id: snapshot.id,
        createdAt: snapshot.createdAt,
        url: `share/${snapshot.id}`,
      },
    });
    return true;
  }

  if (pathname === '/api/runtime-presets' && req.method === 'GET') {
    const profiles = await getJevTierProfiles();
    writeJson(res, 200, {
      presets: ['sota', 'quality', 'balanced', 'economy'].map((id) => ({ id, ...profiles[id] })),
    });
    return true;
  }

  if (pathname === '/api/auto-routing' && req.method === 'GET') {
    writeJson(res, 200, { settings: await getJevRoutingSettings() });
    return true;
  }

  if (pathname === '/api/auto-routing' && req.method === 'PATCH') {
    try {
      const body = await readBody(req, 32768);
      const payload = JSON.parse(body || '{}');
      writeJson(res, 200, { settings: await updateJevRoutingSettings(payload) });
    } catch (error) {
      writeJson(res, 400, { error: error.message || 'Invalid Auto routing settings' });
    }
    return true;
  }

  if (pathname === '/api/auto-routing/preview' && req.method === 'POST') {
    try {
      const body = await readBody(req, 32768);
      const payload = JSON.parse(body || '{}');
      const task = typeof payload.task === 'string' ? payload.task.trim() : '';
      if (!task || task.length > 16000) throw new Error('task must be 1–16000 characters');
      const route = await resolveJevAutoRoute(task, {
        ...(payload.tiers && typeof payload.tiers === 'object' ? { tierProfiles: payload.tiers } : {}),
      });
      writeJson(res, 200, {
        tier: route.autoRoutingReceipt?.decision?.tier || 'quality',
        model: route.model,
        effort: route.effort,
        receipt: route.autoRoutingReceipt,
      });
    } catch (error) {
      writeJson(res, 400, { error: error.message || 'Auto routing preview failed' });
    }
    return true;
  }

  if (pathname === '/api/models' && req.method === 'GET') {
    const toolId = parsedUrl.query ? parsedUrl.query.tool || '' : '';
    const refresh = ['1', 'true'].includes(String(parsedUrl.query?.refresh || '').toLowerCase());
    if (toolId === 'antigravity' || toolId === PERSONAL_ANTIGRAVITY_TOOL) {
      const personId = authSession?.authKind === 'service' ? undefined : authSession?.personId;
      const result = await getModelsForTool(toolId, { personId });
      res.setHeader('Cache-Control', 'private, no-store');
      writeJson(res, 200, result);
      return true;
    }
    if (authSession?.authKind !== 'service' && (toolId === LEGACY_CLAUDE_SOURCE || (await getToolDefinitionAsync(toolId))?.managedProviderSource)) {
      res.setHeader('Cache-Control', 'private, no-store');
      try {
        await enforceModelSourceAccess(toolId, authSession?.personId, { managed: true });
        writeJson(res, 200, await getModelsForTool(toolId, { refresh }));
      } catch (error) { writeJson(res, error.statusCode || 503, { error: error.message }); }
      return true;
    }
    const result = await getModelsForTool(toolId, { refresh });
    writeJsonCached(req, res, result);
    return true;
  }

  if (pathname === '/api/tools' && req.method === 'GET') {
    const configured = await getAvailableToolsAsync();
    if (authSession?.authKind === 'service') { writeJsonCached(req, res, { tools: configured }); return true; }
    res.setHeader('Cache-Control', 'private, no-store');
    const decisions = await Promise.all(configured.map(async tool => {
      if (tool.id !== LEGACY_CLAUDE_SOURCE && !tool.managedProviderSource) return true;
      try { return canUseModelSource(await modelSourceStore.read(tool.id), authSession?.personId); }
      catch { return false; } // A broken managed source must not hide the existing public tools.
    }));
    writeJson(res, 200, { tools: configured.filter((_, index) => decisions[index]) });
    return true;
  }

  if (pathname === '/api/tools' && req.method === 'POST') {
    let body;
    try { body = await readBody(req, 65536); } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Bad request' }));
      return true;
    }

    try {
      const { name, command, runtimeFamily, models, reasoning } = JSON.parse(body);
      const tool = await saveSimpleToolAsync({ name, command, runtimeFamily, models, reasoning });
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ tool }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message || 'Invalid request body' }));
    }
    return true;
  }

  if (pathname === '/api/autocomplete' && req.method === 'GET') {
    const query = parsedUrl.query.q || '';
    const suggestions = [];
    try {
      const scopedUserSurface = isScopedInstanceUserSurface();
      const resolvedQuery = resolveUserVisiblePathInput(query);
      const parentDir = dirname(resolvedQuery);
      const prefix = basename(resolvedQuery);
      if (
        (!scopedUserSurface || isUserVisiblePathAllowed(parentDir))
        && await isDirectoryPath(parentDir)
      ) {
        for (const entry of await readdir(parentDir)) {
          if (!prefix.startsWith('.') && entry.startsWith('.')) continue;
          const fullPath = join(parentDir, entry);
          if (scopedUserSurface && !isUserVisiblePathAllowed(fullPath)) continue;
          if (await isDirectoryPath(fullPath)) {
            if (entry.toLowerCase().startsWith(prefix.toLowerCase())) {
              suggestions.push(fullPath);
            }
          }
        }
      }
    } catch {}
    writeJsonCached(req, res, { suggestions: suggestions.slice(0, 20) });
    return true;
  }

  if (pathname === '/api/browse' && req.method === 'GET') {
    const pathQuery = parsedUrl.query.path || '~';
    try {
      const scopedUserSurface = isScopedInstanceUserSurface();
      const resolvedPath = resolveUserVisiblePathInput(pathQuery);
      if (scopedUserSurface && !isUserVisiblePathAllowed(resolvedPath)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Path is outside this instance workspace' }));
        return true;
      }
      const children = [];
      let parent = null;
      if (await isDirectoryPath(resolvedPath)) {
        const parentPath = dirname(resolvedPath);
        parent = parentPath !== resolvedPath && (!scopedUserSurface || isUserVisiblePathAllowed(parentPath))
          ? parentPath
          : null;
        for (const entry of await readdir(resolvedPath)) {
          if (entry.startsWith('.')) continue;
          const fullPath = join(resolvedPath, entry);
          try {
            if (scopedUserSurface && !isUserVisiblePathAllowed(fullPath)) continue;
            if (await isDirectoryPath(fullPath)) children.push({ name: entry, path: fullPath });
          } catch {}
        }
        children.sort((a, b) => a.name.localeCompare(b.name));
      }
      writeJsonCached(req, res, { path: resolvedPath, parent, children });
    } catch {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Failed to browse directory' }));
    }
    return true;
  }

  if ((pathname.startsWith('/api/images/') || pathname.startsWith('/api/media/')) && req.method === 'GET') {
    const prefix = pathname.startsWith('/api/media/') ? '/api/media/' : '/api/images/';
    const filename = pathname.slice(prefix.length);
    if (!/^[a-zA-Z0-9_-]+\.[a-z0-9]+$/.test(filename)) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Invalid filename');
      return true;
    }
    try { await requireAttachmentAccess(authSession, filename); }
    catch (error) { writeJson(res, error.statusCode || 503, { error: 'Attachment access denied' }); return true; }
    const filepath = join(CHAT_IMAGES_DIR, filename);
    if (!await pathExists(filepath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return true;
    }
    const ext = filename.split('.').pop()?.toLowerCase();
    writeFileCached(req, res, uploadedMediaMimeTypes[ext] || 'application/octet-stream', await readFile(filepath), {
      cacheControl: 'private, no-store',
    });
    return true;
  }

  if (pathname === '/api/push/vapid-public-key' && req.method === 'GET') {
    writeJsonCached(req, res, { publicKey: await getPublicKey() });
    return true;
  }

  if (pathname === '/api/push/subscribe' && req.method === 'POST') {
    let body;
    try { body = await readBody(req, 4096); } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Bad request' }));
      return true;
    }
    try {
      const sub = JSON.parse(body);
      if (!sub.endpoint) throw new Error('Missing endpoint');
      await addSubscription({ ...sub, personId: authSession.personId });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid subscription' }));
    }
    return true;
  }

  // POST /api/notifications — broadcast a system notification to connected clients
  if (pathname === '/api/notifications' && req.method === 'POST') {
    let body;
    try { body = await readBody(req, 10240); } catch {
      writeJson(res, 400, { error: 'Bad request' });
      return true;
    }
    let payload;
    try { payload = JSON.parse(body); } catch {
      writeJson(res, 400, { error: 'Invalid request body' });
      return true;
    }
    const message = typeof payload.message === 'string' ? payload.message.trim() : '';
    const level = ['info', 'warn', 'error'].includes(payload.level) ? payload.level : 'info';
    if (!message) {
      writeJson(res, 400, { error: 'Missing message' });
      return true;
    }
    broadcastAll({ type: 'system_notification', message, level });
    writeJson(res, 200, { ok: true });
    return true;
  }

  // GET /api/mailbox/status — recent mailbox failures & stats
  if (pathname === '/api/mailbox/status' && req.method === 'GET') {
    try {
      const mailboxRoot = join(CONFIG_DIR, 'agent-mailbox');
      const approvedDir = join(mailboxRoot, 'approved');
      let files = [];
      try { files = await readdir(approvedDir); } catch {}
      const failures = [];
      for (const file of files.slice(-50)) {
        if (!file.endsWith('.json')) continue;
        try {
          const raw = await readFile(join(approvedDir, file), 'utf8');
          const item = JSON.parse(raw);
          const status = typeof item?.status === 'string' ? item.status : '';
          if (status.includes('failed')) {
            failures.push({
              id: item.id,
              status,
              subject: item?.message?.subject || '',
              from: item?.message?.fromAddress || '',
              lastError: typeof item?.automation?.lastError === 'string'
                ? item.automation.lastError.slice(0, 500)
                : '',
              updatedAt: item?.automation?.updatedAt || item?.createdAt || '',
            });
          }
        } catch {}
      }
      writeJson(res, 200, { ok: true, failures, total: files.length });
    } catch (error) {
      writeJson(res, 500, { error: error.message || 'Failed to read mailbox status' });
    }
    return true;
  }

  return false;
}
