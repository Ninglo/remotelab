import { createHash } from 'node:crypto';
import { loadSessionsMeta, mutateSessionMeta, withSessionsMetaMutation } from './session-meta-store.mjs';
import { appendEvent } from './history.mjs';
import { findIdentity, getCachedAuthDocument, SYSTEM_PERSON_ID } from '../lib/auth-config.mjs';
import { loadProjectMemoryRuntime } from './project-memory-runtime.mjs';
import { broadcastAll } from './ws-clients.mjs';
import { candidateWorkFromSessions, relatedWorkFromSessions, workSearchEntries } from './work-awareness-relevance.mjs';
import { describeSuggestionSources, describeRelatedWorkSource, normalizeSuggestionExplanation } from './work-suggestion-description.mjs';
export { candidateWorkFromSessions, relatedWorkFromSessions } from './work-awareness-relevance.mjs';

const clean = (value, limit = 1500) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const clone = value => JSON.parse(JSON.stringify(value));
const id = (prefix, value) => prefix + createHash('sha256').update(value).digest('hex').slice(0, 20);
const now = () => new Date().toISOString();
const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode }); };
const state = session => session.workAwareness || { version: 1, revision: 0, works: [], intents: [], suggestions: [] };

export function verifiedWorkActor(personId, identityId, authDocument = getCachedAuthDocument()) {
  const found = findIdentity(authDocument, identityId);
  return found && found.person.id === personId && personId !== SYSTEM_PERSON_ID ? { personId, identityId, name: found.person.name } : null;
}

export async function projectAssociations(session, sourceContext) {
  try {
    const { config } = await loadProjectMemoryRuntime();
    if (!config.enabled) return [];
    const source = sourceContext || session.conversation || {};
    const group = config.groups.find(entry => entry.sourceRouteId === source.sourceRouteId
      && entry.chatId === (source.chatId || source.target?.chatId));
    const binding = config.sessionBindings.find(entry => entry.sessionId === session.id);
    return (group?.projectIds || binding?.projectIds || []).map(projectId => ({ projectId, status: 'confirmed',
      source: group ? 'configured-source-group' : 'explicit-session-binding' }));
  } catch { return []; }
}

async function mutate(sessionId, action, change) {
  let result;
  await withSessionsMetaMutation(async (stored, save) => {
    // Search unchanged records directly; clone only records this mutation edits.
    const sessions = stored.slice(), drafts = new Map();
    const editable = id => {
      if (drafts.has(id)) return drafts.get(id);
      const index = sessions.findIndex(entry => entry.id === id);
      if (index < 0) return null;
      const draft = { ...sessions[index], workAwareness: clone(state(sessions[index])) };
      sessions[index] = draft; drafts.set(id, draft); return draft;
    };
    const session = editable(sessionId);
    if (!session) fail('Session not found', 404);
    session.workAwareness = state(session);
    result = await change(session.workAwareness, sessions, session, editable);
    if (result?.duplicate) return;
    session.workAwareness.revision += 1;
    const changed = result?.work || result?.intent;
    const nearby = changed ? candidateWorkFromSessions(sessions, { sessionId, query: changed.goal, object: changed.object, limit: 10 }) : [];
    // A source must also refresh when a previously reviewed target changes.
    for (const other of sessions) if (other.id !== sessionId
      && other.workAwareness?.relatedReview?.items.some(item => item.sessionId === sessionId)) nearby.push({ sessionId: other.id });
    for (const otherId of new Set(nearby.map(entry => entry.sessionId))) {
      const other = editable(otherId);
      other.workAwareness = state(other);
      other.workAwareness.revision += 1;
    }
    await save(sessions);
    for (const changedId of new Set([sessionId, ...nearby.map(entry => entry.sessionId), result?.suggestion?.targetSessionId].filter(Boolean))) {
      broadcastAll({ type: 'session_invalidated', sessionId: changedId });
    }
  });
  return auditWorkChange(sessionId, action, result);
}

// Intent text and Run outcomes are not work search entries. Only changes to
// actual works/summaries need to invalidate related Sessions. Explicit work
// links and decisions keep their multi-record transaction.
async function mutateIntent(sessionId, action, change) {
  let result;
  const { meta, changed } = await mutateSessionMeta(sessionId, draft => {
    const data = clone(state(draft));
    result = change(data);
    if (result.duplicate) return false;
    data.revision += 1;
    draft.workAwareness = data;
    if (action === 'input-intent') draft.updatedAt = result.intent.updatedAt;
    return true;
  });
  if (!meta) fail('Session not found', 404);
  if (changed) broadcastAll({ type: 'session_invalidated', sessionId });
  return auditWorkChange(sessionId, action, result);
}

async function auditWorkChange(sessionId, action, result) {
  if (!result?.duplicate) {
    // Session metadata is canonical. Audit append failure cannot roll it back
    // or justify replaying a publication; the result exposes that failure.
    try {
      const event = await appendEvent(sessionId, { type: 'work_event', action, workResult: result });
      result.eventSeq = event.seq;
    } catch (error) { result.auditError = error.message; }
  }
  return result;
}

export async function queryRelatedWork(options = {}) {
  const sessions = await loadSessionsMeta();
  return Promise.all(relatedWorkFromSessions(sessions, options).map(async item => {
    const sourceInfo = await describeRelatedWorkSource(item, sessions);
    return { ...item, sourceInfo, sessionLocation: sourceInfo.location };
  }));
}

export async function queryWorkCandidates(options = {}) {
  return candidateWorkFromSessions(await loadSessionsMeta(), options);
}

export async function reviewRelatedWork({ sessionId, requestId, runId, actor, items, evidenceRefs }) {
  if (!actor || !requestId || !Array.isArray(items) || items.length > 3
    || !Array.isArray(evidenceRefs) || !evidenceRefs.length) fail('A current Request, up to three relations and source evidence are required');
  return mutate(sessionId, 'related-review', (data, sessions) => {
    if (data.intents.at(-1)?.requestId !== requestId) fail('Current input changed; review relevance again', 409);
    const entries = workSearchEntries(sessions);
    const seen = new Set();
    const checked = items.map(item => {
      const entry = entries.find(work => work.sessionId === item.sessionId && work.id === item.workId);
      if (!entry || entry.sessionId === sessionId || entry.fingerprint !== item.fingerprint) fail('Related work changed; read its current source again', 409);
      if (seen.has(entry.sessionId)) fail('Only one relation per Session is allowed');
      seen.add(entry.sessionId);
      if (!['overlap', 'dependency', 'reuse'].includes(item.relation) || clean(item.reason, 360).length < 12) fail('Explain a concrete overlap, dependency or reusable result');
      return { sessionId: entry.sessionId, workId: entry.id, fingerprint: entry.fingerprint,
        relation: item.relation, reason: clean(item.reason, 360) };
    });
    data.relatedReview = { requestId, runId, items: checked, evidenceRefs: evidenceRefs.slice(0, 8), actor, updatedAt: now() };
    return { relatedReview: data.relatedReview };
  });
}

export async function recordWorkInput(session, record) {
  if (record.options?.internalOperation || record.options?.recordUserMessage === false || record.options?.nativeQuestionId) return {};
  const actor = verifiedWorkActor(record.options?.viewPersonId, record.options?.initiatedByIdentityId);
  if (!actor) return {};
  const projects = await projectAssociations(session, record.options?.sourceContext);
  const command = record.text.trim().match(/^(确认协作建议|拒绝协作建议)\s+(suggestion_[a-f0-9]{20})(?:\s+(发布|执行))?$/);
  if (command) return decideWorkSuggestion({ sessionId: session.id, suggestionId: command[2],
    action: command[1] === '拒绝协作建议' ? 'reject' : command[3] === '发布' ? 'publish' : command[3] === '执行' ? 'approve' : 'invalid',
    actor, requestId: record.requestId });
  return mutateIntent(session.id, 'input-intent', data => {
    if (data.intents.some(entry => entry.requestId === record.requestId)) return { duplicate: true };
    const intent = { id: id('intent_', record.requestId), requestId: record.requestId, runId: record.runId,
      goal: clean(record.text, 600), status: 'unclassified-input', projects, actor, updatedAt: now(),
      source: { requestId: record.requestId, messageId: record.options?.sourceContext?.messageId || '' } };
    data.intents = [...data.intents.slice(-7), intent];
    return { intent };
  });
}

export async function recordWorkOutcome(sessionId, record, run) {
  if (!record || record.options?.workReference || record.options?.internalOperation) return {};
  return mutateIntent(sessionId, 'run-outcome', data => {
    const intent = data.intents.find(entry => entry.requestId === record.requestId);
    if (!intent || intent.outcome?.runId === run.id) return { duplicate: true };
    intent.outcome = { runId: run.id, runState: run.state, responseId: record.responseId,
      source: '/api/responses/' + record.responseId, businessAcceptance: 'not-asserted',
      result: clean(record.result?.payload?.text, 800), updatedAt: now() };
    return { intent };
  });
}

export async function startWork({ sessionId, requestId, runId, actor, goal, object, projectId, evidenceRefs = [] }) {
  if (!actor || !clean(goal)) fail('A verified current Request and a work goal are required');
  return mutate(sessionId, 'start', async (data, sessions, session) => {
    const workId = id('work_', requestId + ':' + clean(goal));
    const existing = data.works.find(work => work.id === workId);
    if (existing) return { work: existing, duplicate: true };
    if (data.works.length >= 64) fail('Session work limit reached; use a focused Session');
    const configured = await projectAssociations(session);
    const projects = projectId ? [{ projectId: clean(projectId, 80),
      status: configured.some(entry => entry.projectId === projectId) ? 'confirmed' : 'candidate', source: 'work-declaration' }] : configured;
    const work = { id: workId, version: 1, goal: clean(goal, 600), object: clean(object, 500), projects,
      status: 'active', actor, source: { requestId, runId, evidenceRefs }, updatedAt: now(), results: [] };
    data.works.push(work);
    return { work, related: relatedWorkFromSessions(sessions, { sessionId, query: goal, object, projectId }) };
  });
}

export async function updateWork({ sessionId, workId, expectedVersion, actor, status, result, evidenceRefs, artifacts = [], methods = [], suggestionId }) {
  return mutate(sessionId, 'update', (data, sessions, _session, editable) => {
    const work = data.works.find(entry => entry.id === workId);
    if (!work) fail('Work not found', 404);
    if (work.version !== expectedVersion) fail('Work changed; read its current version before updating', 409);
    if (!['active', 'blocked', 'completed', 'cancelled'].includes(status)) fail('Invalid work status');
    if (!Array.isArray(evidenceRefs) || !evidenceRefs.length) fail('A work update needs source event evidence');
    const adopted = suggestionId ? allSuggestions(sessions).find(suggestion => suggestion.id === suggestionId) : null;
    if (suggestionId && (!adopted || adopted.state !== 'approved' || (adopted.targetSessionId || adopted.sourceSessionId) !== sessionId)) {
      fail('Suggestion adoption requires target human approval', 403);
    }
    work.status = status;
    work.version += 1;
    work.updatedAt = now();
    work.results = work.results.slice(-7);
    work.results.push({ result: clean(result), evidenceRefs: evidenceRefs.slice(0, 8),
      artifacts: artifacts.slice(0, 8).map(value => clean(value, 500)), methods: methods.slice(0, 8).map(value => clean(value, 500)),
      actor, acceptance: 'reported-with-source-evidence', updatedAt: work.updatedAt });
    if (adopted) {
      const original = state(editable(adopted.sourceSessionId)).suggestions.find(suggestion => suggestion.id === suggestionId);
      original.execution = { state: 'reported-with-source-evidence', workId, sessionId, evidenceRefs, at: now() };
    }
    return { work };
  });
}

const allSuggestions = sessions => sessions.flatMap(session => state(session).suggestions.map(suggestion => ({ ...suggestion, sourceSessionId: session.id })));
const findWork = (sessions, sessionId, workId) => state(sessions.find(session => session.id === sessionId) || {}).works.find(work => work.id === workId);

function checkSuggestionFresh(suggestion, sessions) {
  const newSession = suggestion.routing?.mode === 'new-session';
  const source = sessions.find(session => session.id === suggestion.sourceSessionId);
  if (!source || suggestion.sourceIntentId !== (state(source).intents.at(-1)?.id || '')) {
    fail('Source received new input; review a fresh suggestion', 409);
  }
  const target = sessions.find(session => session.id === suggestion.targetSessionId);
  if (!newSession && (!target || target.archived)) fail('Target is missing or archived; review a fresh destination', 409);
  if (!newSession && suggestion.targetIntentId !== (state(target).intents.at(-1)?.id || '')) {
    fail('Target received new input; review a fresh suggestion', 409);
  }
  for (const side of ['source', 'target']) {
    const workId = suggestion[side + 'WorkId'];
    if (!workId) continue;
    const work = findWork(sessions, suggestion[side + 'SessionId'], workId);
    if (!work || work.version !== suggestion[side + 'Version'] || side === 'target' && ['cancelled', 'completed'].includes(work.status)) {
      fail('Related work changed; prepare a fresh suggestion', 409);
    }
  }
}

export async function createWorkSuggestion({ sessionId, actor, requestId, targetSessionId, sourceWorkId, targetWorkId, content, impact, evidenceRefs, purpose = 'information', people = [], routing, explanation, sourceRefs }) {
  if (!clean(content) || !clean(impact) || !evidenceRefs?.length) fail('Suggestion needs complete reference text, impact and evidence');
  if (!['information', 'overlap', 'routing'].includes(purpose)) fail('Invalid suggestion purpose');
  if (clean(content).length > 240 && !explanation) fail('Long technical suggestions need a plain-language explanation: summary, relevance, nextAction');
  const readable = explanation ? await normalizeSuggestionExplanation(explanation, sourceRefs) : null;
  return mutate(sessionId, 'suggestion-draft', (data, sessions) => {
    if (routing && (!['new-session', 'existing-session'].includes(routing.mode) || !clean(routing.task))) fail('Routing needs an exact destination mode and task');
    const newSession = routing?.mode === 'new-session';
    if (!newSession && (targetSessionId === sessionId || !sessions.some(session => session.id === targetSessionId))) fail('A distinct existing target Session is required');
    const suggestionId = id('suggestion_', JSON.stringify([sessionId, targetSessionId, requestId, content, purpose, evidenceRefs, routing]));
    const existing = data.suggestions.find(entry => entry.id === suggestionId);
    if (existing) return { suggestion: existing, duplicate: true };
    if (data.suggestions.length >= 64) fail('Suggestion limit reached; use a focused Session');
    const suggestion = { id: suggestionId, version: 1, sourceSessionId: sessionId, sourceRequestId: requestId, targetSessionId: newSession ? '' : targetSessionId, sourceWorkId, targetWorkId,
      sourceVersion: findWork(sessions, sessionId, sourceWorkId)?.version,
      sourceIntentId: data.intents.at(-1)?.id || '',
      targetVersion: findWork(sessions, targetSessionId, targetWorkId)?.version,
      targetIntentId: state(sessions.find(session => session.id === targetSessionId) || {}).intents.at(-1)?.id || '',
      ...(routing ? { routing: { mode: routing.mode, task: clean(routing.task), folder: clean(routing.folder, 500),
        name: clean(routing.name, 100), returnSessionId: sessionId } } : {}),
      content: clean(content), impact: clean(impact, 600), purpose, evidenceRefs: evidenceRefs.slice(0, 8), actor, people: people.slice(0, 16), deferredPeople: Math.max(0, people.length - 16),
      ...(readable ? { explanation: { ...readable, updatedAt: now(), actor, requestId, sessionId } } : {}),
      state: 'draft', createdAt: now(), updatedAt: now(), decisions: [] };
    checkSuggestionFresh(suggestion, sessions);
    data.suggestions.push(suggestion);
    return { suggestion, confirmation: '确认协作建议 ' + suggestion.id + (newSession ? ' 执行' : ' 发布') };
  });
}

export async function decideWorkSuggestion({ sessionId, suggestionId, action, actor, requestId }) {
  if (!actor || !requestId) fail('Only an accepted human Request can confirm a suggestion', 403);
  const sessions = await loadSessionsMeta();
  const source = allSuggestions(sessions).find(entry => entry.id === suggestionId);
  if (!source) fail('Suggestion not found', 404);
  return mutate(source.sourceSessionId, 'suggestion-decision', (data, current) => {
    const suggestion = data.suggestions.find(entry => entry.id === suggestionId);
    if (suggestion.decisions.some(decision => decision.requestId === requestId)) return { suggestion, duplicate: true };
    if (!['publish', 'approve', 'reject'].includes(action)) fail('Use 发布, 执行, or 拒绝协作建议');
    if (action === 'publish' && sessionId !== suggestion.sourceSessionId
      || action === 'approve' && sessionId !== (suggestion.targetSessionId || suggestion.sourceSessionId)
      || action === 'reject' && ![suggestion.sourceSessionId, suggestion.targetSessionId].includes(sessionId)) fail('Decision belongs in its source or target Session', 403);
    if (action !== 'reject') checkSuggestionFresh(suggestion, current);
    const readyToApprove = suggestion.state === 'published' || suggestion.routing?.mode === 'new-session' && suggestion.state === 'draft';
    if (action === 'publish' && suggestion.state !== 'draft' || action === 'approve' && !readyToApprove) fail('Suggestion is not awaiting this decision', 409);
    suggestion.state = action === 'publish' ? 'published' : action === 'approve' ? 'approved' : 'rejected';
    suggestion.version += 1;
    suggestion.updatedAt = now();
    suggestion.decisions.push({ action, actor, requestId, sessionId, at: suggestion.updatedAt });
    return { suggestion, ...(action === 'publish' && suggestion.targetSessionId ? { referenceDelivery: suggestion } : {}) };
  });
}

export async function explainWorkSuggestion({ sessionId, requestId, actor, suggestionId, expectedVersion, explanation, sourceRefs, evidenceRefs }) {
  if (!actor || !requestId || !evidenceRefs?.length) fail('A verified current Request and source-read evidence are required', 403);
  const sessions = await loadSessionsMeta();
  const original = allSuggestions(sessions).find(entry => entry.id === suggestionId);
  if (!original) fail('Suggestion not found', 404);
  if (original.actor?.personId !== actor.personId) fail('Explain only a suggestion belonging to this requester', 403);
  const readable = await normalizeSuggestionExplanation(explanation, sourceRefs);
  return mutate(original.sourceSessionId, 'suggestion-explanation', (data, current) => {
    const caller = current.find(entry => entry.id === sessionId);
    if (!caller || state(caller).intents.at(-1)?.requestId !== requestId) fail('Current input changed; review the explanation again', 409);
    const suggestion = data.suggestions.find(entry => entry.id === suggestionId);
    if (suggestion.version !== expectedVersion) fail('Suggestion changed; read its current version', 409);
    suggestion.explanation = { ...readable, evidenceRefs: evidenceRefs.slice(0, 8), updatedAt: now(), actor, requestId, sessionId };
    suggestion.version += 1;
    return { suggestion, explanationOnly: true };
  });
}

export async function workInbox(sessionId, { describe = false } = {}) {
  const sessions = await loadSessionsMeta();
  const inbox = allSuggestions(sessions).filter(suggestion => suggestion.sourceSessionId === sessionId
    || suggestion.targetSessionId === sessionId && suggestion.state !== 'draft');
  if (!describe) return inbox;
  return Promise.all(inbox.map(async suggestion => {
    let current = true;
    try { checkSuggestionFresh(suggestion, sessions); } catch { current = false; }
    return { ...suggestion, ...await describeSuggestionSources(suggestion, sessions), current };
  }));
}

export async function markReferenceReceipt(sourceSessionId, suggestionId, receipt) {
  return mutate(sourceSessionId, 'reference-receipt', data => {
    const suggestion = data.suggestions.find(entry => entry.id === suggestionId);
    if (!suggestion) fail('Suggestion not found', 404);
    suggestion.receipt = receipt;
    return { suggestion };
  });
}
