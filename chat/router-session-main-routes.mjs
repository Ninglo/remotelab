import { submitFeishuComparison } from './work-execution-plans.mjs';
import { registerEventAttachments } from './session-attachment-access.mjs';
import { canReadSession, isSessionAdministrator } from './session-access.mjs';
import { projectSessionPersonView } from './session-person-view.mjs';
import { runtimeHrPolicy } from '../lib/hr-policy.mjs';
import { observeIntervention } from './usage-controls.mjs';
import { homedir } from 'os';
import { join, resolve } from 'path';

import { IS_GUEST_INSTANCE, MANAGED_WORK_ROOT_DIR } from '../lib/config.mjs';
import { resolveOrCreateExternalIdentity } from '../lib/auth.mjs';
import { findSessionConversation } from './session-conversations.mjs';
import { validateFeishuThreadOrigin, sameFeishuConversation } from './feishu-thread-continuation.mjs';
import { getAuthReadSnapshot, SYSTEM_IDENTITY_ID, SYSTEM_PERSON_ID } from '../lib/auth-config.mjs';
import { readBody } from '../lib/utils.mjs';
import { appendEvent, findLatestUserMessage, getHistorySnapshot, readEventBody } from './history.mjs';
import { messageEvent } from './normalizer.mjs';
import { createSessionDetail, createSessionListItem, feishuAdmissionSession } from './session-api-shapes.mjs';
import { getRun, getRunManifest } from './runs.mjs';
import { buildEventBlockEvents, buildSessionDisplayEvents } from './session-display-events.mjs';
import { clampGuestSessionFolder } from './session-folder.mjs';
import { resolveStarterPresetDefinition } from './starter-session-content.mjs';
import {
  cancelActiveRun, cancelFeishuConversation,
  removeQueuedMessage,
  createSession,
  getRunState,
  getSessionReplyPublication,
  getSession,
  getSessionEventsAfter,
  getSessionSourceContext,
  getSessionTimelineEvents,
  listSessionsForSidebar,
  mergeSessionPersonViewOwnership,
  sendMessage,
  submitHttpMessage,
} from './session-manager.mjs';
import { normalizeSessionStarterPreset } from './session-starter-preset.mjs';
import { normalizeSessionExecutionProfile, QUICK_SESSION_PROFILE } from '../lib/quick-session-profile.mjs';
import { readLangSmithCaseConfig, getLangSmithCaseStatus } from '../lib/langsmith-case-link.mjs';
import { buildLangSmithCaseNavigationHref, buildSessionNavigationHref } from '../lib/session-navigation.mjs';
import { searchSessionLogs } from './session-log-search.mjs';
import { observeSessionMessage, observeAcceptedSessionMessage, hasObservedSessionInput, recordSessionObservationDecision } from './session-observations.mjs';
import { createSessionListCache } from './session-list-cache.mjs';
import { onSessionInvalidation } from './ws-clients.mjs';
import { loadSessionMetaVersionIndex } from './session-meta-store.mjs';
import { normalizeSessionSourceId } from './session-source-resolution.mjs';
import { readSessionRuntimeDefault } from './session-runtime-defaults.mjs';

export const SESSION_CREATION_MAX_BYTES = 64 * 1024;

function sessionCreationBodyTooLargePayload(error) {
  const contentLengthKnown = Number.isSafeInteger(error?.contentLength);
  const receivedBytes = contentLengthKnown
    ? error.contentLength
    : (Number.isSafeInteger(error?.receivedBytes) ? error.receivedBytes : null);
  const sizeDescription = receivedBytes === null
    ? 'an unknown number of bytes'
    : `${contentLengthKnown ? '' : 'at least '}${receivedBytes} bytes`;
  return {
    error: `POST /api/sessions request body is ${sizeDescription}; maximum is ${SESSION_CREATION_MAX_BYTES} bytes (64 KiB). Keep Session metadata small and submit user content to POST /api/sessions/:sessionId/messages.`,
    code: 'BODY_TOO_LARGE',
    route: 'POST /api/sessions',
    maxBytes: SESSION_CREATION_MAX_BYTES,
    ...(receivedBytes === null ? {} : { receivedBytes }),
  };
}

function createClientSessionDetail(session) {
  return createSessionDetail(session);
}

async function getSessionForClient(id, options = {}) {
  return createClientSessionDetail(await getSession(id, options));
}

const sidebarPointReads = new Map();
async function getSessionListItemForClient(id, options = {}) {
  // Concurrent tabs may ask for the same hot row. Share the disk read only;
  // each authenticated caller still gets its own authorized overlay.
  let pending = sidebarPointReads.get(id);
  if (!pending) {
    pending = getSession(id, { unprojected: true }).finally(() => sidebarPointReads.delete(id));
    sidebarPointReads.set(id, pending);
  }
  const row = await pending;
  if (!row) return null;
  const { deliveryIssueCount, deliveryIssues, ...base } = row;
  return createSessionListItem({ ...projectSessionPersonView(base, options.viewPersonId), deliveryIssueCount });
}

function listActor(key) {
  const [kind, personId, identityId] = JSON.parse(key);
  return { personId, identityId, ...(kind === 'service' ? { authKind: 'service' } : {}) };
}
const sessionListCache = createSessionListCache({
  loadVersions: loadSessionMetaVersionIndex,
  loadAll: listSessionsForSidebar,
  loadOne: id => getSession(id, { forList: true, unprojected: true }),
  project: (row, key, authDocument) => {
    const actor = listActor(key);
    if (!canReadSession(actor, row, authDocument)) return null;
    const { deliveryIssueCount, ...base } = row;
    return createSessionListItem({ ...projectSessionPersonView(base, actor.personId), deliveryIssueCount });
  },
});
onSessionInvalidation(sessionListCache.invalidate);
export const sweepIdleSessionListViews = (maxIdleMs, now) => sessionListCache.sweepIdle(maxIdleMs, now);
export const takeSessionListMetrics = () => sessionListCache.takeMetrics();
export function startSessionListVersionCheck(intervalMs = 60_000) {
  const timer = setInterval(() => {
    Promise.resolve(sessionListCache.checkVersions()).catch(error => console.error('[session-list]', error.message));
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export async function resolveSessionInitiator(authSession, sourceId, sourceContext) {
  if (authSession?.authKind !== 'service') return { identityId: authSession.identityId, personId: authSession.personId };
  const context = sourceContext && typeof sourceContext === 'object' ? sourceContext : {};
  const sender = context.sender && typeof context.sender === 'object' ? context.sender : {};
  const kind = trimString(context.connector || sourceId).toLowerCase();
  const subjectId = trimString(
    sender.openId
    || sender.userId
    || sender.unionId
    || sender.address
    || sender.login,
  );
  if (kind && subjectId) {
    const resolved = await resolveOrCreateExternalIdentity({
      kind,
      realm: trimString(context.sourceRouteId || sender.tenantKey || context.tenantKey),
      subjectId,
      stableSubjectId: trimString(sender.unionId || sender.userId || subjectId),
      displayName: trimString(sender.name || sender.displayName || sender.address || sender.login),
      englishName: trimString(sender.englishName),
      handleHint: trimString(sender.handle || sender.username || sender.login),
    });
    if (resolved?.identityId) {
      if (resolved.sourcePersonId && resolved.targetPersonId) {
        await mergeSessionPersonViewOwnership(resolved.sourcePersonId, resolved.targetPersonId);
      }
      return resolved;
    }
  }
  if (authSession?.authKind === 'service') {
    return { identityId: SYSTEM_IDENTITY_ID, personId: SYSTEM_PERSON_ID };
  }
  return {
    identityId: trimString(authSession?.identityId) || SYSTEM_IDENTITY_ID,
    personId: trimString(authSession?.personId) || SYSTEM_PERSON_ID,
  };
}

async function resolveSessionCreationInitiator(req, authSession, sourceId, sourceContext) {
  const direct = await resolveSessionInitiator(authSession, sourceId, sourceContext);
  if (authSession?.authKind !== 'service' || direct.identityId !== SYSTEM_IDENTITY_ID) return direct;
  const sourceSessionId = trimString(req.headers['x-remotelab-source-session-id']);
  if (!sourceSessionId) return direct;
  const sourceSession = await getSession(sourceSessionId);
  const inheritedIdentityId = trimString(sourceSession?.initiatedByIdentityId);
  if (!inheritedIdentityId || inheritedIdentityId === SYSTEM_IDENTITY_ID) return direct;
  return {
    identityId: inheritedIdentityId,
    personId: trimString(authSession?.personId) || SYSTEM_PERSON_ID,
  };
}

export async function handleSessionMainRoutes({
  req,
  res,
  parsedUrl,
  pathname,
  authSession,
  sessionGetRoute,
  createSessionSummaryRef,
  immutablePrivateEventCacheControl,
  isDirectoryPath,
  readSessionMessagePayload,
  requireSessionAccess,
  resolveRequestedSessionAttachments,
  writeJson,
  writeJsonCached,
}) {
  const routeParts = pathname.split('/').filter(Boolean);
  if (req.method !== 'GET' && routeParts[0] === 'api' && routeParts[1] === 'sessions'
      && routeParts[2] && authSession?.authKind !== 'service') {
    const targetSession = await getSession(routeParts[2]);
    if (targetSession?.groupFeed === true && !(req.method === 'POST' && routeParts.length === 4 && routeParts[3] === 'messages')) {
      writeJson(res, 403, { error: 'Group conversations are read-only here. Reply in the source chat.' });
      return true;
    }
  }
  if (sessionGetRoute?.kind === 'search') {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const query = typeof parsedUrl.query.q === 'string' ? parsedUrl.query.q : '';
      const scope = parsedUrl.query.scope ?? 'all';
      const sessionId = parsedUrl.query.sessionId ?? '';
      const sourceSessionId = trimString(req.headers['x-remotelab-source-session-id']);
      const sourceRequestId = trimString(req.headers['x-remotelab-source-request-id']);
      writeJson(res, 200, await searchSessionLogs(query, { scope, sessionId, authSession, sourceSessionId, sourceRequestId }));
    } catch (error) {
      const status = [400, 403].includes(error.statusCode) ? error.statusCode : 503;
      writeJson(res, status, { error: status === 503 ? 'Session search is temporarily unavailable' : error.message });
    }
    return true;
  }
  if (sessionGetRoute?.kind === 'list' || sessionGetRoute?.kind === 'archived-list') {
    const view = typeof parsedUrl.query.view === 'string'
      ? String(parsedUrl.query.view || '').trim().toLowerCase()
      : '';
    const hr = runtimeHrPolicy();
    const prepared = await sessionListCache.read({
      // Preserve authenticated identity for the ACL and rebuild cached results
      // when current authorization changes, including revocation/restoration.
      personId: JSON.stringify([
        authSession?.authKind === 'service' ? 'service' : isSessionAdministrator(authSession) ? 'admin' : 'member',
        authSession?.personId || '', authSession?.identityId || '', hr?.policy?.version || '',
        hr?.restrictedRuntime === true, hr?.instance || '', hr?.enforceAfter || '',
      ]),
      accessRevision: getAuthReadSnapshot(),
      sourceId: normalizeSessionSourceId(parsedUrl.query.sourceId),
      folder: typeof parsedUrl.query.folder === 'string' ? parsedUrl.query.folder : '',
      archived: sessionGetRoute.kind === 'archived-list', refs: view === 'refs',
      withRefs: parsedUrl.query.withRefs === '1',
    });
    writeJsonCached(req, res, null, { prepared });
    return true;
  }

  if (sessionGetRoute?.kind === 'detail') {
    const { sessionId } = sessionGetRoute;
    if (!await requireSessionAccess(res, authSession, sessionId)) return true;
    const view = typeof parsedUrl.query.view === 'string'
      ? String(parsedUrl.query.view || '').trim().toLowerCase()
      : '';
    const session = view === 'summary' || view === 'sidebar'
      ? await getSessionListItemForClient(sessionId, { viewPersonId: authSession?.personId || '' })
      : await getSessionForClient(sessionId, { includeQueuedMessages: true, viewPersonId: authSession?.personId || '' });
    if (!session) {
      writeJson(res, 404, { error: 'Session not found' });
      return true;
    }
    writeJsonCached(req, res, { session });
    return true;
  }

  if (sessionGetRoute?.kind === 'events') {
    const { sessionId } = sessionGetRoute;
    if (!await requireSessionAccess(res, authSession, sessionId)) return true;
    const filter = typeof parsedUrl.query.filter === 'string'
      ? String(parsedUrl.query.filter || '').trim().toLowerCase()
      : '';
    if (filter === 'all') {
      const incremental = Object.prototype.hasOwnProperty.call(parsedUrl.query, 'afterSeq');
      const afterSeq = incremental ? Number(parsedUrl.query.afterSeq) : 0;
      if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
        writeJson(res, 400, { error: 'afterSeq must be a nonnegative safe integer' });
        return true;
      }
      const requestedLimit = Number(parsedUrl.query.limit);
      const limit = incremental ? (Number.isSafeInteger(requestedLimit) && requestedLimit > 0
        ? Math.min(requestedLimit, 2000) : 2000) : null;
      // Freeze the read boundary before I/O. Appends while we read must not be
      // skipped by advancing the cursor to a newer, unread metadata head.
      const snapshot = incremental ? await getHistorySnapshot(sessionId, { metadataOnly: true }) : null;
      const readThrough = snapshot ? Math.min(snapshot.latestSeq, afterSeq + limit) : undefined;
      const events = await getSessionEventsAfter(sessionId, afterSeq, { limit,
        toSeq: readThrough,
        includeBodies: parsedUrl.query.includeBodies !== 'false', cacheRead: parsedUrl.query.cacheRead !== 'false' });
      await registerEventAttachments(sessionId, events);
      writeJsonCached(req, res, { sessionId, filter: 'all', events,
        ...(snapshot ? { headSeq: snapshot.latestSeq, nextAfterSeq: Math.max(afterSeq, readThrough),
          hasMore: snapshot.latestSeq > afterSeq + limit } : {}) });
      return true;
    }
    const session = await getSessionForClient(sessionId, { viewPersonId: authSession?.personId || '' });
    if (!session) {
      writeJson(res, 404, { error: 'Session not found' });
      return true;
    }
    const timeline = await getSessionTimelineEvents(sessionId);
    await registerEventAttachments(sessionId, timeline);
    const events = buildSessionDisplayEvents(timeline, {
      sessionRunning: session?.activity?.run?.state === 'running',
      exposeWorkboard: session?.workboardPilot === true,
    });
    writeJsonCached(req, res, { sessionId, filter: 'visible', events });
    return true;
  }

  if (sessionGetRoute?.kind === 'source-context') {
    const { sessionId } = sessionGetRoute;
    if (!await requireSessionAccess(res, authSession, sessionId)) return true;
    const sourceContext = await getSessionSourceContext(sessionId, {
      requestId: typeof parsedUrl.query.requestId === 'string' ? parsedUrl.query.requestId : '',
    });
    if (!sourceContext) {
      writeJson(res, 404, { error: 'Session not found' });
      return true;
    }
    writeJson(res, 200, { sessionId, sourceContext });
    return true;
  }

  if (sessionGetRoute?.kind === 'latest-run') {
    const { sessionId } = sessionGetRoute;
    if (!await requireSessionAccess(res, authSession, sessionId)) return true;
    const session = await getSession(sessionId);
    if (!session) { writeJson(res, 404, { error: 'Session not found' }); return true; }
    // Read metadata only, before the new /log message is admitted.
    const priorUser = await findLatestUserMessage(sessionId, { match: event =>
      Boolean(event.runId) && event.sourceContext?.feishuParticipation !== 'feedback'
        && !String(event.requestId || '').startsWith('feishu:feedback:') });
    const activeRunId = session.activity?.run?.runId || '';
    const activeRun = activeRunId ? await getRun(activeRunId) : null;
    const activeManifest = activeRunId ? await getRunManifest(activeRunId) : null;
    const runId = activeRun?.sessionId === sessionId
      && !activeManifest?.internalOperation
      && !String(activeRun.requestId || '').startsWith('feishu:feedback:')
      ? activeRunId : priorUser?.runId || '';
    const run = runId ? await getRun(runId) : null;
    res.setHeader('Cache-Control', 'private, no-store');
    writeJson(res, 200, { sessionId, runId: run?.sessionId === sessionId ? runId : '' });
    return true;
  }

  if (sessionGetRoute?.kind === 'langsmith') {
    const { sessionId } = sessionGetRoute;
    if (!await requireSessionAccess(res, authSession, sessionId)) return true;
    const config = await readLangSmithCaseConfig();
    const latest = await getLangSmithCaseStatus(sessionId, config, {
      runId: typeof parsedUrl.query.runId === 'string' ? parsedUrl.query.runId : '',
    });
    res.setHeader('Cache-Control', 'private, no-store');
    if (parsedUrl.query.format === 'json') {
      writeJson(res, 200, { sessionId, status: latest.status,
        ...(typeof parsedUrl.query.runId === 'string' && parsedUrl.query.runId
          ? { targetRunId: parsedUrl.query.runId, runMatched: latest.runMatched === true } : {}),
        sessionUrl: buildSessionNavigationHref(sessionId, { requireAbsolute: true }),
        langsmithUrl: latest.url || '',
        langsmithEntryUrl: latest.url
          ? `${buildLangSmithCaseNavigationHref(sessionId, { requireAbsolute: true })}${latest.runMatched ? `?runId=${encodeURIComponent(parsedUrl.query.runId)}` : ''}` : '',
        langsmithKind: latest.kind || '' });
      return true;
    }
    if (!latest.url) { writeJson(res, 202, { status: latest.status, sessionId }); return true; }
    res.writeHead(302, { Location: latest.url });
    res.end();
    return true;
  }

  if (sessionGetRoute?.kind === 'response') {
    const { sessionId, responseId } = sessionGetRoute;
    if (!await requireSessionAccess(res, authSession, sessionId)) return true;
    const replyPublication = await getSessionReplyPublication(sessionId, responseId);
    if (!replyPublication) {
      writeJson(res, 404, { error: 'Reply publication not found' });
      return true;
    }
    writeJsonCached(req, res, { sessionId, responseId, replyPublication });
    return true;
  }

  if (sessionGetRoute?.kind === 'event-block') {
    const {
      sessionId,
      startSeq,
      endSeq,
    } = sessionGetRoute;
    if (!await requireSessionAccess(res, authSession, sessionId)) return true;
    const session = await getSessionForClient(sessionId, { viewPersonId: authSession?.personId || '' });
    if (!session) {
      writeJson(res, 404, { error: 'Session not found' });
      return true;
    }
    const timeline = await getSessionTimelineEvents(sessionId);
    await registerEventAttachments(sessionId, timeline);
    const events = buildEventBlockEvents(timeline, startSeq, endSeq);
    if (events.length === 0) {
      writeJson(res, 404, { error: 'Event block not found' });
      return true;
    }
    writeJsonCached(req, res, { sessionId, startSeq, endSeq, events }, {
      cacheControl: immutablePrivateEventCacheControl,
      vary: '',
    });
    return true;
  }

  if (sessionGetRoute?.kind === 'event-body') {
    const { sessionId, seq } = sessionGetRoute;
    if (!await requireSessionAccess(res, authSession, sessionId)) return true;
    const body = await readEventBody(sessionId, seq, { cacheRead: parsedUrl.query.cacheRead !== 'false' });
    if (!body) {
      writeJson(res, 404, { error: 'Event body not found' });
      return true;
    }
    writeJsonCached(req, res, { body }, {
      cacheControl: immutablePrivateEventCacheControl,
      vary: '',
    });
    return true;
  }

  if (pathname.startsWith('/api/sessions/') && req.method === 'DELETE') {
    const parts = pathname.split('/').filter(Boolean);
    if (parts.length === 5 && parts[3] === 'queue') {
      const sessionId = parts[2];
      if (!await requireSessionAccess(res, authSession, sessionId)) return true;
      let requestId;
      try { requestId = decodeURIComponent(parts[4]); } catch {
        writeJson(res, 400, { error: 'Invalid request id' });
        return true;
      }
      try {
        const outcome = await removeQueuedMessage(sessionId, requestId);
        writeJson(res, 200, { requestId: outcome.requestId, session: createClientSessionDetail(outcome.session) });
      } catch (error) {
        if (!['REQUEST_NOT_FOUND', 'REQUEST_NOT_QUEUED'].includes(error.code)) throw error;
        writeJson(res, error.code === 'REQUEST_NOT_FOUND' ? 404 : 409, { error: error.message, code: error.code });
      }
      return true;
    }
  }

  if (pathname.startsWith('/api/sessions/') && req.method === 'POST') {
    const parts = pathname.split('/').filter(Boolean);
    const sessionId = parts[2];
    const action = parts[3] || null;

    if (parts[0] === 'api' && parts[1] === 'sessions' && sessionId && action === 'observations'
        && (parts.length === 4 || (parts.length === 5 && parts[4] === 'decision'))) {
      if (authSession?.authKind !== 'service') {
        writeJson(res, 403, { error: 'Connector service authentication required' });
        return true;
      }
      if (!await requireSessionAccess(res, authSession, sessionId)) return true;
      try {
        const payload = JSON.parse(await readBody(req, 512 * 1024));
        // A durable admission is the authority for optional feedback, including
        // queued work and old Requests whose conversation has since changed.
        if (parts.length === 5) {
          const decision = await recordSessionObservationDecision(sessionId, payload.sourceMessageId, payload);
          writeJson(res, 200, { decision });
          return true;
        }
        if (payload.acceptedRequestId) {
          const observed = await observeAcceptedSessionMessage(sessionId, payload.acceptedRequestId);
          writeJson(res, 200, observed);
          return true;
        }
        const session = await getSession(sessionId);
        const target = session?.conversation?.target;
        // Scheduled publications can bind only a chat and a reply root. Those
        // aliases already resolve the Session; optional topology metadata must
        // not make its follow-up fail a second, incompatible admission check.
        const boundTopic = target && !target.commentId
          && !['p2p', 'private'].includes(target.chatType) && target.conversationKind !== 'main'
          && (target.threadId || target.rootId || target.topicId || (target.replyInThread && target.messageId));
        if (session?.conversation?.connector !== 'feishu' || (!session.groupFeed && !boundTopic)) {
          writeJson(res, 400, { error: 'Observations require a bound Feishu group Session',
            code: 'FEISHU_OBSERVATION_BINDING_REQUIRED' });
          return true;
        }
        const source = payload?.sourceContext;
        const incomingThreadId = source?.threadId || source?.topicId || '';
        // Ambient replies keep the main Session binding. Their delivered
        // thread provenance is the same authority used by normal admission.
        const sameThread = boundTopic ? sameFeishuConversation({
          ...session.conversation,
          // A stored tenant remains authoritative. Sparse publication bindings
          // use the authenticated connector's tenant after matching Bot/chat/root.
          target: { ...target, tenantKey: target.tenantKey || source?.tenantKey },
        }, {
          connector: source?.connector, sourceRouteId: source?.sourceRouteId,
          target: { ...source, threadId: incomingThreadId, conversationKind: 'thread' },
        }) : (target?.threadId || '') === incomingThreadId;
        const deliveredThread = !sameThread && source?.feishuThreadOriginRunId
          && await validateFeishuThreadOrigin(sessionId, source.feishuThreadOriginRunId, {
            connector: source.connector, sourceRouteId: source.sourceRouteId,
            target: { ...source, threadId: incomingThreadId, conversationKind: 'thread' },
          });
        if (payload?.sourceContext?.connector !== 'feishu'
            || payload.sourceContext.chatId !== session.conversation.target?.chatId
            || payload.sourceContext.sourceRouteId !== session.conversation.sourceRouteId
            || (!sameThread && !deliveredThread)
            || (session.conversation.target?.tenantKey
              && payload.sourceContext.tenantKey !== session.conversation.target.tenantKey)
            || payload.sourceContext.messageId !== payload.sourceMessageId) {
          writeJson(res, 400, { error: 'Observation source does not match the bound Feishu conversation',
            code: 'FEISHU_OBSERVATION_SOURCE_MISMATCH' });
          return true;
        }
        const initiator = await resolveSessionInitiator(authSession, 'feishu', payload.sourceContext);
        const attachments = await resolveRequestedSessionAttachments(authSession,
          Array.isArray(payload.attachments) ? payload.attachments.filter(Boolean) : [], { sessionId });
        const observed = await observeSessionMessage(sessionId, {
          ...payload, attachments, initiatedByIdentityId: initiator.identityId,
        });
        writeJson(res, observed.duplicate ? 200 : 201, observed);
      } catch (error) {
        writeJson(res, 400, { error: error.message || 'Unable to record Feishu observation' });
      }
      return true;
    }

    if (parts.length === 4 && parts[0] === 'api' && parts[1] === 'sessions' && sessionId && action === 'messages') {
      if (!await requireSessionAccess(res, authSession, sessionId)) return true;
      let body;
      try {
        body = await readSessionMessagePayload(req, pathname);
      } catch (err) {
        writeJson(res, err.code === 'BODY_TOO_LARGE' ? 413 : 400, { error: err.code === 'BODY_TOO_LARGE' ? 'Request body too large' : 'Bad request' });
        return true;
      }
      const payload = body;
      if (authSession?.authKind !== 'service' && (await getSession(sessionId))?.groupFeed === true && !payload?.nativeQuestionId) {
        writeJson(res, 403, { error: 'Group conversations are read-only here. Reply in the source chat.' });
        return true;
      }
      if (!payload || typeof payload !== 'object') {
        writeJson(res, 400, { error: 'Invalid request body' });
        return true;
      }
      if (!payload?.text || typeof payload.text !== 'string') {
        writeJson(res, 400, { error: 'text is required' });
        return true;
      }
      try {
        const requestId = typeof payload?.requestId === 'string' ? payload.requestId.trim() : '';
        const requestedAttachments = Array.isArray(payload?.attachments) ? payload.attachments.filter(Boolean) : [];
        const preSavedAttachments = await resolveRequestedSessionAttachments(authSession, requestedAttachments, {
          sessionId,
        });
        // Upgrade recovery: old observation-first Inbox packets did not persist
        // their skip flag. Reuse only an exact, already recorded source/request
        // event in this Session, keeping retries identical to prior admission.
        const alreadyObserved = authSession?.authKind === 'service'
          && payload.sourceContext?.connector === 'feishu'
          && await hasObservedSessionInput(sessionId, payload.sourceContext.messageId, requestId);
        const messageOptions = {
          usageSurface: authSession?.authKind === 'service' ? (payload.sourceContext?.connector === 'feishu' ? 'feishu' : 'agent') : 'web',
          usageActorKind: authSession?.authKind !== 'service' ? 'human' : payload.sourceContext?.connector === 'feishu'
            && !['app', 'bot'].includes(payload.sourceContext?.sender?.senderType) ? 'human' : 'agent',
          ...(payload.nativeQuestionId ? { nativeQuestionId: payload.nativeQuestionId } : {}),
          ...(payload.nativeQuestionId && (payload.nativeQuestionAnswerSource === 'control'
            || (authSession?.authKind === 'service' && requestId.startsWith('feishu-question:')))
            ? { nativeQuestionAnswerSource: 'control' } : {}),
          tool: payload.tool || undefined,
          thinking: !!payload.thinking,
          model: payload.model || undefined,
          effort: payload.effort || undefined,
          ...(authSession?.authKind === 'service' && payload.runtimeSelectionScope
            ? { runtimeSelectionScope: payload.runtimeSelectionScope } : {}),
          sourceDelivery: payload.sourceDelivery,
          sourceContext: payload.sourceContext,
          suppressSourceDelivery: authSession?.authKind !== 'service' && !payload.sourceDelivery,
          allowGroupFeedWrite: authSession?.authKind === 'service',
          feishuConnectorAuthenticated: authSession?.authKind === 'service'
            && payload.sourceContext?.connector === 'feishu',
          ...(authSession?.authKind === 'service' && (payload.recordUserMessage === false || alreadyObserved)
            ? { recordUserMessage: false } : {}),
          ...(preSavedAttachments.length > 0 ? { preSavedAttachments } : {}),
        };
        if (authSession?.authKind !== 'service' && (payload.sourceContext || payload.sourceDelivery)) {
          writeJson(res, 403, { error: 'Connector source requires service authentication' }); return true;
        }
        const initiator = await resolveSessionInitiator(authSession, payload.sourceId, payload.sourceContext);
        messageOptions.initiatedByIdentityId = initiator.identityId;
        messageOptions.viewPersonId = initiator.personId;
        messageOptions.usagePersonId = authSession?.authKind === 'service' ? initiator.personId : authSession?.personId;
        if (authSession?.authKind === 'service' && initiator.personId === SYSTEM_PERSON_ID) messageOptions.usageActorKind = 'agent';
        const feishuAdmissionOnly = Boolean(requestId && payload.feishuAdmissionOnly === true
          && messageOptions.feishuConnectorAuthenticated && payload.sourceDelivery?.connector === 'feishu');
        if (payload.feishuCompare) {
          if (!feishuAdmissionOnly) { writeJson(res, 403, { error: 'Feishu connector admission required' }); return true; }
          const result = await submitFeishuComparison(sessionId, requestId, payload.text, messageOptions, payload.feishuCompare);
          writeJson(res, result.duplicate ? 200 : 202, result);
          return true;
        }
        const outcome = requestId
          ? await submitHttpMessage(sessionId, payload.text.trim(), [], {
              ...messageOptions,
              requestId,
            }, { feishuAdmissionOnly })
          : await sendMessage(sessionId, payload.text.trim(), [], messageOptions);
        writeJson(res, outcome.duplicate ? 200 : 202, {
          requestId: requestId || outcome.requestId || outcome.run?.requestId || null,
          duplicate: outcome.duplicate,
          queued: outcome.queued,
          run: outcome.run,
          response: outcome.response || null,
          ...(feishuAdmissionOnly ? {} : { session: createClientSessionDetail(await getSession(sessionId, {
            viewPersonId: authSession?.personId || initiator.personId,
          }) || outcome.session) }),
        });
      } catch (error) {
        const statusCode = error?.code === 'MODEL_SOURCE_FORBIDDEN' ? 403
          : ['SESSION_ARCHIVED', 'SESSION_BUSY', 'QUESTION_EXPIRED', 'THREAD_CONTINUATION_EXPIRED'].includes(error?.code) ? 409 : 400;
        writeJson(res, statusCode, { error: error.message || 'Failed to submit message', ...(error.code ? { code: error.code } : {}) });
      }
      return true;
    }

    if (parts.length === 4 && parts[0] === 'api' && parts[1] === 'sessions' && sessionId && action === 'cancel') {
      if (!await requireSessionAccess(res, authSession, sessionId)) return true;
      const body = JSON.parse((await readBody(req, 32768)) || '{}');
      if (body.participationConversation) {
        if (authSession?.authKind !== 'service') { writeJson(res, 403, { error: 'Connector service authentication required' }); return true; }
        writeJson(res, 200, await cancelFeishuConversation(sessionId, body.participationConversation));
        return true;
      }
      const run = await cancelActiveRun(sessionId);
      if (!run) {
        const session = await getSessionForClient(sessionId, { viewPersonId: authSession?.personId || '' });
        if (session && session.activity?.run?.state !== 'running') {
          writeJson(res, 200, { run: null, session });
          return true;
        }
        writeJson(res, 409, { error: 'No active run' });
        return true;
      }
      observeIntervention(sessionId, 'stop', authSession, run.id);
      writeJson(res, 200, { run });
      return true;
    }
  }

  if (pathname === '/api/session-runtime-default' && req.method === 'GET') {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      writeJson(res, 200, { profile: await readSessionRuntimeDefault(authSession.personId) });
    } catch {
      writeJson(res, 503, { error: 'Session runtime defaults are unavailable' });
    }
    return true;
  }

  if (pathname === '/api/sessions' && req.method === 'POST') {
    let body;
    try {
      body = await readBody(req, SESSION_CREATION_MAX_BYTES);
    } catch (err) {
      if (err.code === 'BODY_TOO_LARGE') {
        writeJson(res, 413, sessionCreationBodyTooLargePayload(err));
        return true;
      }
      throw err;
    }
    try {
      const payload = JSON.parse(body);
      const {
        folder,
        tool,
        name,
        sourceId,
        sourceName,
        group,
        description,
        starterPreset,
        systemPrompt,
        welcomeMessage,
        model,
        effort,
        thinking,
        internalRole,
        completionTargets,
        externalTriggerId,
        sourceContext,
        executionProfile,
      } = payload;
      const groupFeed = payload.groupFeed === true;
      if (groupFeed && (authSession?.authKind !== 'service'
          || sourceId !== 'feishu'
          || payload.conversation?.connector !== 'feishu'
          || payload.conversation?.target?.conversationKind !== 'main'
          || payload.conversation?.target?.chatType !== 'group')) {
        writeJson(res, 403, { error: 'Only a Feishu connector may create a group conversation.' });
        return true;
      }
      if (authSession?.authKind !== 'service' && payload.conversation) {
        const existing = await findSessionConversation(payload.conversation);
        if (existing?.groupFeed === true) {
          writeJson(res, 403, { error: 'Group conversation bindings are managed by the connector.' });
          return true;
        }
      }
      const requestedFolder = typeof folder === 'string' ? folder.trim() : '';
      const requestedEffectiveFolder = requestedFolder
        ? (requestedFolder.startsWith('~')
          ? join(homedir(), requestedFolder.slice(1))
          : resolve(requestedFolder))
        : MANAGED_WORK_ROOT_DIR;
      const effectiveFolder = clampGuestSessionFolder(requestedEffectiveFolder, {
        isGuestInstance: IS_GUEST_INSTANCE,
        managedWorkRoot: MANAGED_WORK_ROOT_DIR,
      }).folder;
      const requestedStarterPreset = normalizeSessionStarterPreset(starterPreset);
      const starterDefinition = requestedStarterPreset
        ? resolveStarterPresetDefinition(requestedStarterPreset)
        : null;
      const explicitSystemPrompt = typeof systemPrompt === 'string' ? systemPrompt : '';
      const explicitWelcomeMessage = typeof welcomeMessage === 'string' ? welcomeMessage.trim() : '';
      const requestedExecutionProfile = normalizeSessionExecutionProfile(executionProfile);
      if (executionProfile !== undefined && !requestedExecutionProfile) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'executionProfile must be quick when provided' }));
        return true;
      }
      if (model !== undefined && typeof model !== 'string') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'model must be a string' }));
        return true;
      }
      if (effort !== undefined && typeof effort !== 'string') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'effort must be a string' }));
        return true;
      }
      if (thinking !== undefined && typeof thinking !== 'boolean') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'thinking must be a boolean' }));
        return true;
      }
      if (!await isDirectoryPath(effectiveFolder)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Folder does not exist' }));
        return true;
      }
      if (authSession?.authKind !== 'service' && (groupFeed || externalTriggerId || sourceContext || payload.conversation || payload.internalRole)) {
        writeJson(res, 403, { error: 'Connector metadata requires service authentication' }); return true;
      }
      const createOptions = {
        sourceId: typeof sourceId === 'string' ? sourceId : '',
        sourceName: typeof sourceName === 'string' ? sourceName : '',
        group: group || '',
        description: description || '',
        completionTargets: Array.isArray(completionTargets) ? completionTargets : [],
        externalTriggerId: typeof externalTriggerId === 'string' ? externalTriggerId : '',
        ...(groupFeed ? { groupFeed: true } : {}),
        ...(requestedExecutionProfile ? { executionProfile: requestedExecutionProfile } : {}),
      };
      if (Object.hasOwn(payload, 'conversation')) {
        createOptions.conversation = payload.conversation;
        createOptions.replaceConversation = payload.replaceConversation === true;
      }
      if (Object.hasOwn(payload, 'privateConversationStart')) createOptions.privateConversationStart = payload.privateConversationStart;
      if (requestedStarterPreset) {
        createOptions.starterPreset = requestedStarterPreset;
      }
      if (!requestedExecutionProfile && Object.prototype.hasOwnProperty.call(payload, 'systemPrompt')) {
        createOptions.systemPrompt = explicitSystemPrompt;
      } else if (!requestedExecutionProfile && starterDefinition?.systemPrompt) {
        createOptions.systemPrompt = starterDefinition.systemPrompt;
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'internalRole')) {
        if (internalRole !== null && typeof internalRole !== 'string') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'internalRole must be a string when provided' }));
          return true;
        }
        createOptions.internalRole = typeof internalRole === 'string' ? internalRole.trim() : '';
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'sourceContext')) {
        createOptions.sourceContext = sourceContext;
      }
      const initiator = groupFeed
        ? { identityId: SYSTEM_IDENTITY_ID, personId: SYSTEM_PERSON_ID }
        : await resolveSessionCreationInitiator(
          req,
          authSession,
          createOptions.sourceId,
          createOptions.sourceContext,
        );
      createOptions.initiatedByIdentityId = initiator.identityId;
      createOptions.viewPersonId = initiator.personId;
      if (typeof model === 'string' && model.trim()) createOptions.model = model.trim();
      if (typeof effort === 'string' && effort.trim()) createOptions.effort = effort.trim();
      if (thinking === true) createOptions.thinking = true;
      let effectiveTool = tool;
      const implicitBrowserRuntime = authSession?.authKind !== 'service' && payload.useSessionRuntimeDefault !== false
        && (!tool || tool === 'codex') && !createOptions.model && !createOptions.effort && !createOptions.thinking;
      if (!requestedExecutionProfile && (payload.useSessionRuntimeDefault === true || implicitBrowserRuntime)) {
        try {
          const profile = await readSessionRuntimeDefault(initiator.personId);
          if (profile) {
            effectiveTool = profile.tool;
            createOptions.model = profile.model;
            createOptions.effort = profile.effort;
          }
        } catch {
          writeJson(res, 503, { error: 'Session runtime defaults are unavailable' });
          return true;
        }
      }
      if (!effectiveTool) {
        writeJson(res, 400, { error: 'tool is required' });
        return true;
      }
      const initialWelcomeMessage = requestedExecutionProfile
        ? ''
        : (Object.prototype.hasOwnProperty.call(payload, 'welcomeMessage')
          ? explicitWelcomeMessage
          : (starterDefinition?.welcomeMessage || ''));
      const feishuAdmissionOnly = authSession?.authKind === 'service' && payload.feishuAdmissionOnly === true
        && sourceId === 'feishu' && payload.conversation?.connector === 'feishu' && !initialWelcomeMessage;
      if (feishuAdmissionOnly && payload.feishuAntigravityHost === true) createOptions.feishuAntigravityHost = true;
      let session = await createSession(effectiveFolder, effectiveTool, name || '', { ...createOptions, feishuAdmissionOnly });
      if (feishuAdmissionOnly) {
        writeJson(res, 201, { session: feishuAdmissionSession(session) });
        return true;
      }
      if (initialWelcomeMessage) {
        await appendEvent(session.id, messageEvent('assistant', initialWelcomeMessage));
        session = await getSession(session.id) || session;
      }

      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        session: createClientSessionDetail(await getSession(session.id, {
          viewPersonId: authSession?.personId || initiator.personId,
        }) || session),
      }));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid request body' }));
    }
    return true;
  }

  if (pathname.startsWith('/api/runs/') && req.method === 'GET') {
    const parts = pathname.split('/').filter(Boolean);
    const runId = parts[2];
    if (parts.length !== 3 || parts[0] !== 'api' || parts[1] !== 'runs' || !runId) {
      writeJson(res, 400, { error: 'Invalid run path' });
      return true;
    }
    const run = await getRunState(runId);
    if (!run) {
      writeJson(res, 404, { error: 'Run not found' });
      return true;
    }
    if (!await requireSessionAccess(res, authSession, run.sessionId)) return true;
    writeJsonCached(req, res, { run });
    return true;
  }

  if (pathname.startsWith('/api/runs/') && req.method === 'POST') {
    const parts = pathname.split('/').filter(Boolean);
    const runId = parts[2];
    const action = parts[3];
    if (parts.length === 4 && parts[0] === 'api' && parts[1] === 'runs' && action === 'cancel' && runId) {
      const run = await getRunState(runId);
      if (!run) {
        writeJson(res, 404, { error: 'Run not found' });
        return true;
      }
      if (!await requireSessionAccess(res, authSession, run.sessionId)) return true;
      if (authSession?.authKind !== 'service' && (await getSession(run.sessionId))?.groupFeed === true) {
        writeJson(res, 403, { error: 'Group conversations are read-only here. Reply in the source chat.' });
        return true;
      }
      const updated = await cancelActiveRun(run.sessionId, { expectedRunId: runId });
      if (!updated) {
        const refreshed = await getRunState(runId);
        if (refreshed && refreshed.state !== 'running' && refreshed.state !== 'accepted') {
          writeJson(res, 200, { run: refreshed });
          return true;
        }
        writeJson(res, 409, { error: 'No active run' });
        return true;
      }
      observeIntervention(run.sessionId, 'stop', authSession, runId);
      writeJson(res, 200, { run: updated });
      return true;
    }
  }

  return false;
}
