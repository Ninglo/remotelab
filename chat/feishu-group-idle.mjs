import { join } from 'node:path';
import { readdir, rm } from 'node:fs/promises';
import { claimOnce, readRecord, writeDurableJson } from '../lib/durable-records.mjs';
import { CODEX_MODEL_CATALOG } from '../lib/codex-model-catalog.mjs';
import { stripHiddenBlocks } from '../lib/reply-selection.mjs';
import { feishuGroupKind } from '../connectors/feishu/conversation-context.mjs';
import { prepareSessionContinuationBody } from './session-continuation.mjs';

const idleMs = 10 * 60_000;
const threshold = 0.70;
const jobId = id => /^run_[a-f0-9]{24}$/.test(id);
const modelWindow = model => Math.floor((CODEX_MODEL_CATALOG.find(m => m.id === model)?.contextWindow || 0) * .95);
const smallWindow = modelWindow('gpt-6.3-astra');
const scope = (source, route) => Boolean(route && source?.connector === 'feishu'
  && source.sourceRouteId === route && source.chatId && feishuGroupKind(source));
const targetOf = manifest => ({ ...manifest?.sourceDelivery?.target,
  connector: manifest?.sourceDelivery?.connector, sourceRouteId: manifest?.sourceDelivery?.sourceRouteId });
const topic = t => t.threadId || t.topicId || t.rootId;
const sameTarget = (a, b) => a.chatId === b.chatId && feishuGroupKind(a) === feishuGroupKind(b)
  && a.sourceRouteId === b.sourceRouteId && (!a.tenantKey || !b.tenantKey || a.tenantKey === b.tenantKey)
  && (feishuGroupKind(a) === 'main' || (topic(a) && topic(a) === topic(b)));
const validHead = (session, run) => run?.state === 'completed' && run.tool === 'codex'
  && run.sessionId === session.id && run.codexThreadId && run.codexThreadId === session.codexThreadId
  && run.contextInputTokens > 0 && run.contextWindowTokens > 0 && !run.internalOperation;
const report = error => console.warn('[group-idle] ' + (error.code || error.name || 'unavailable'));

export function capacity(run, kind, model) {
  // The reported effective window wins for a running model. A catalog window
  // is only a forecast for a different model, never a provider override.
  const target = (model && model !== run.model && modelWindow(model)) || run.contextWindowTokens;
  const budget = Math.min(run.contextWindowTokens, target, kind === 'main' ? smallWindow : Infinity);
  return { target, due: run.contextInputTokens >= budget * threshold,
    pressure: run.contextInputTokens >= target * .90 };
}

export function groupHandoff(session, events, source, prior) {
  const matching = e => source && e.sourceContext?.connector === 'feishu' && sameTarget(e.sourceContext,source);
  const allowed = new Set([prior, ...events.filter(e => e.type === 'message' && e.role === 'user' && matching(e))
    .map(e => e.runId)].filter(Boolean));
  const recent = events.filter(e => e.type === 'message' &&
    (e.role === 'user' ? matching(e) : e.role === 'assistant' && allowed.has(e.runId)))
    .slice(-12).map(e => ({ ...e, content: stripHiddenBlocks(e.content || '') }));
  const body = prepareSessionContinuationBody(recent);
  if (!body) return '';
  return ['Continuing the same Feishu group after a context limit. Partial historical background only.',
    'Preserve pending work and corrections. Check original records in this Session before repeating any action.',
    session.workSummary && JSON.stringify(session.workSummary).slice(0, 4000), body].filter(Boolean).join('\n\n');
}

// The ready receipt is consumed only during normal input preparation. Neither
// a late callback nor a restart can overwrite the Session's live resume id.
export function createGroupIdle({ configDir, runDir, getRun, getManifest, getSession, history, busy, compact,
  now = Date.now, delay = idleMs, timer = setTimeout }) {
  const root = join(configDir, 'group-idle-pending');
  const pending = id => join(root, id + '.json');
  const receipt = id => join(runDir(id), 'idle-copy.json');
  const tasks = new Map();
  let route = '';
  const enabled = source => scope(source, route);
  function cancel(id) {
    const task = tasks.get(id);
    if (!task) return;
    tasks.delete(id);
    clearTimeout(task.timer);
    task.controller.abort();
    void rm(pending(task.runId), { force:true }).catch(report);
  }
  const current = (session, task) => session && !session.archived && session.tool === 'codex'
    && !session.activeRunId && !busy(session.id) && session.groupCodexHead === task.runId
    && !task.controller.signal.aborted && tasks.get(session.id) === task;
  async function execute(id, task) {
    const { runId, controller } = task;
    try {
      const session = await getSession(id);
      if (!current(session, task)) return;
      const [run, manifest] = await Promise.all([getRun(runId), getManifest(runId)]);
      const target = targetOf(manifest);
      if (!validHead(session, run) || !enabled(target) || manifest.sessionId !== id || manifest.id !== runId
        || manifest.inputMode !== 'native' || manifest.codexAccountPolicy?.personalAccountId
        || manifest.codexAccountPolicy?.groupAccountIds?.length || run.codexAccount?.scope !== 'shared'
        || !capacity(run, feishuGroupKind(target), session.model).due || !current(session, task)) return;
      const start = now();
      const record = { runId, sessionId: id, source:run.codexThreadId, start };
      if (!await claimOnce(receipt(runId), { ...record, state:'started' })) return;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(240_000)]);
      try {
        signal.throwIfAborted();
        const copy = await compact({ session, run, manifest, signal });
        signal.throwIfAborted();
        const latest = await getSession(id);
        if (!current(latest, task) || !validHead(latest, run) || !copy.threadId
          || copy.threadId === run.codexThreadId) throw new Error('Stale compaction');
        await writeDurableJson(receipt(runId), { ...record, state:'ready', at:now(),
          threadId:copy.threadId, contextTokens:copy.contextTokens });
        console.info('[group-idle] ready', runId, now()-start);
      } catch (error) {
        await writeDurableJson(receipt(runId), { ...record, at:now(),
          state:controller.signal.aborted ? 'preempted' : 'failed', error:error.code || error.name });
        if (!controller.signal.aborted) throw error;
      }
    } finally {
      if (tasks.get(id) === task) tasks.delete(id);
      await rm(pending(runId), {force:true});
    }
  }
  async function schedule(head, recover = false) {
    const { sessionId:id, runId, due } = head;
    if (!route || !id || !jobId(runId) || !Number.isFinite(due)) return;
    if (tasks.get(id)?.runId === runId) return;
    const session = await getSession(id);
    if (!session || session.groupCodexHead !== runId || busy(id) || now() - due > 86_400_000) {
      await rm(pending(runId), {force:true}); return;
    }
    if (tasks.get(id)?.runId === runId) return;
    cancel(id);
    const task = { runId, controller:new AbortController() };
    tasks.set(id, task);
    if (!recover) {
      try { await writeDurableJson(pending(runId), head); }
      catch (error) {
        if (tasks.get(id) === task) tasks.delete(id);
        throw error;
      }
    }
    if (!current(session, task)) {
      if (tasks.get(id) === task) tasks.delete(id);
      await rm(pending(runId), {force:true}); return;
    }
    task.timer = timer(() => execute(id, task).catch(report), Math.max(0, due - now()));
    task.timer.unref?.();
  }
  function afterRun(session, run, manifest) {
    if (!session || !enabled(targetOf(manifest)) || !validHead(session,run)
        || session.groupCodexHead !== run.id || !capacity(run, feishuGroupKind(targetOf(manifest)), session.model).due) return;
    const due = Math.max(now(), (Date.parse(run.completedAt) || now()) + delay);
    void schedule({ sessionId:session.id, runId:run.id, due }).catch(report);
  }
  async function modelChanged(session) {
    const id = session.groupCodexHead;
    if (!route || !jobId(id) || session.tool !== 'codex' || busy(session.id)) return;
    const run = await getRun(id);
    if (!validHead(session, run) || run.model === session.model || await readRecord(receipt(id))) return;
    afterRun(session, run, await getManifest(id));
  }
  async function start() {
    const policy = await readRecord(join(configDir,'feishu-group-context.json'));
    if (policy?.enabled !== true) return;
    if (policy.version !== 1 || typeof policy.sourceRouteId !== 'string' || !policy.sourceRouteId) {
      throw new Error('Invalid group context policy');
    }
    route = policy.sourceRouteId;
    console.info('[group-idle] enabled', route, 'idleMs', delay, 'threshold', threshold);
    const names = await readdir(root).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    for (const name of names) {
      if (!/^run_[a-f0-9]{24}\.json$/.test(name)) continue;
      try {
        const head = await readRecord(join(root,name));
        if (head && name === head.runId+'.json') await schedule(head,true);
      } catch (error) { report(error); }
    }
  }
  async function select(session, source, model, snapshot, acceptedAt) {
    if (!enabled(source) || !session.codexThreadId) return null;
    // First post-upgrade turn: inspect a bounded metadata tail, not the whole transcript.
    const tail = { fromSeq:Math.max(1,snapshot.latestSeq-63), toSeq:snapshot.latestSeq };
    const prior = session.groupCodexHead || (await history(session.id, { ...tail, includeBodies:false }))
      .reverse().find(e => e.type === 'usage' && e.runId)?.runId;
    if (!jobId(prior)) return null;
    const run = await getRun(prior);
    if (!validHead(session,run)) return null;
    const kind = feishuGroupKind(source);
    const budget = capacity(run, kind, model);
    if (!budget.due) return null;
    const manifest = await getManifest(prior);
    const target = targetOf(manifest);
    if (!enabled(target) || !sameTarget(target, source) || manifest.sessionId !== session.id) return null;
    const ready = await readRecord(receipt(prior));
    if (ready?.state === 'ready' && (!acceptedAt || ready.at <= Date.parse(acceptedAt))
        && session.groupCodexHead === prior && ready.sessionId === session.id && ready.runId === prior
        && ready.source === run.codexThreadId && ready.threadId && ready.threadId !== ready.source
        && !(ready.contextTokens >= budget.target * .90)) return { threadId:ready.threadId, prior };
    if (kind !== 'main' || !budget.pressure) return null;
    const handoff = groupHandoff(session,await history(session.id,{...tail,bodyTypes:['message']}),source,prior);
    return handoff ? { handoff, prior } : null;
  }
  return { start, enabled, afterRun, modelChanged, cancel, select, report,
    stop() {
      route = '';
      for (const task of tasks.values()) { clearTimeout(task.timer);task.controller.abort(); }
      tasks.clear();
    },
  };
}
