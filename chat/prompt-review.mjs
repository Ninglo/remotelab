import { mkdir, rm, open, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { CONFIG_DIR, CHAT_RUNS_DIR } from '../lib/config.mjs';
import { writeDurableJson, readRecord, serialQueue } from '../lib/durable-records.mjs';
import { estimateUsageCost } from '../lib/model-pricing.mjs';
import { REVIEW_MODEL, REVIEW_RULE_VERSION, REVIEW_RULE_HASH, fingerprint, redactReviewText, validateReviewResult, REVIEW_STORAGE_KEY, needsRiskCalibration } from './prompt-review-policy.mjs';
import { reviewPromptBatch } from './prompt-review-model.mjs';
import { sqliteState } from '../lib/sqlite-state.mjs';
import { reviewRank } from '../lib/prompt-review-store.mjs';
import { indexPromptSources, loadReviewPiece, promptReviewDirectory, readIndexedPrompt } from './prompt-review-sources.mjs';

export const PROMPT_REVIEW_ROOT = join(CONFIG_DIR, 'prompt-review');
const captureRoot = join(CONFIG_DIR, 'prompt-captures');
const versionKey = REVIEW_STORAGE_KEY;
const root = join(PROMPT_REVIEW_ROOT, versionKey);
const failuresDir = join(PROMPT_REVIEW_ROOT, 'capture-failures');
const store = (action, args = {}) => sqliteState(join(root, 'index'), 'prompt-review', { action, ...args });
const now = () => new Date().toISOString();
const live = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
const GAP_NOTES = [
  '覆盖本实例所有可取回 Run manifest.prompt、未重复的 modelContext、native-inputs 回执中的提交文本，以及启用后捕获的后台分类/记忆提示。保存的准备文本不证明模型已接受。',
  '不是完整 provider wire 请求审计：Harness 自行加载的 AGENTS/Skill、工具返回、模型内置系统指令、附件二进制、压缩后上下文和历史未保存的后台提示不在覆盖范围，数量未知。',
  '按标题与最多 12,000 字符分段、精确指纹去重；覆盖指内容段全部审完，跨段组合、授权真实性和实际执行后果仍需人工结合原会话核对。无发现不代表安全保证。',
];

export async function captureBackgroundPrompt(session, prompt, operation) {
  const config = await readRecord(join(CONFIG_DIR, 'prompt-review.json'));
  if (!config?.enabled || typeof prompt !== 'string' || !prompt) return;
  const id = fingerprint(`${session.id || ''}:${operation || ''}:${prompt}`);
  try {
    await writeDurableJson(join(captureRoot, `${id}.json`), { sessionId: session.id || '', operation: operation || 'background',
      observedAt: now(), stage: 'prepared_background', prompt });
    await rm(join(PROMPT_REVIEW_ROOT, 'capture-failures', `${id}.json`), { force: true });
  } catch (error) {
    await writeDurableJson(join(PROMPT_REVIEW_ROOT, 'capture-failures', `${id}.json`), {
      kind: 'background', sessionId: session.id || '', reason: 'capture_write_failed', observedAt: now() }).catch(() => {});
    throw error;
  }
}

export async function promptReviewConfig() {
  const config = await readRecord(join(CONFIG_DIR, 'prompt-review.json'));
  return { enabled: config?.enabled === true, concurrency: Math.max(1, Math.min(4, Number(config?.concurrency) || 2)),
    maxBatches: Math.max(1, Math.min(1000, Number(config?.maxBatches) || 30)),
    batchChars: Math.max(12000, Math.min(300000, Number(config?.batchChars) || 180000)),
    batchItems: Math.max(1, Math.min(100, Number(config?.batchItems) || 40)),
    scheduleId: typeof config?.scheduleId === 'string' ? config.scheduleId : '' };
}

async function legacyWorkerRunning() {
  // The previous release held this lock. Preserve its active worker during rollout.
  const path = join(PROMPT_REVIEW_ROOT, 'worker.lock');
  const owner = await readRecord(path).catch(async error => {
    if (!(error instanceof SyntaxError)) throw error;
    try { return { writing: Date.now() - (await stat(path)).mtimeMs < 30_000 }; }
    catch (failure) { if (failure.code === 'ENOENT') return null; throw failure; }
  });
  return Boolean(owner?.writing || (Number.isSafeInteger(owner?.pid) && owner.pid > 0 && live(owner.pid)));
}

export async function claimPromptReviewLock() {
  await mkdir(PROMPT_REVIEW_ROOT, { recursive: true, mode: 0o700 });
  await mkdir(root, { recursive: true, mode: 0o700 });
  const owner = { pid: process.pid, token: randomUUID() };
  if (!await hasReviewIndex() && await legacyWorkerRunning()) return null;
  if (!await store('claim', { owner })) return null;
  return () => store('release', { token: owner.token });
}

async function importLegacyRecords() {
  if (await store('meta', { key: 'legacy-imported' })) return;
  for (const type of ['results', 'attempts']) {
    let records = [];
    const path = join(root, type);
    for await (const name of promptReviewDirectory(path)) {
      if (!(type === 'results' ? /^[a-f0-9]{64}\.json$/ : /^[a-zA-Z0-9_-]+\.json$/).test(name)) continue;
      const value = await readRecord(join(path, name));
      if (!value) continue;
      if (type === 'results' && value.id !== name.slice(0, -5)) throw Error('Invalid legacy review fingerprint');
      records.push(type === 'results' ? value : [name.slice(0, -5), value]);
      if (records.length === 64) {
        await store('import', { [type]: records });
        records = [];
      }
    }
    if (records.length) await store('import', { [type]: records });
  }
  await store('set-meta', { key: 'legacy-imported', value: true });
}

function failedResult(id, prior, error, attemptId) {
  const calibrating = needsRiskCalibration(prior);
  const attempts = ((calibrating ? prior.calibration : prior)?.attempts || 0) + 1;
  const failed = { id, state: 'failed', attempts, error, retryAt: new Date(Date.now() + attempts * 15 * 60000).toISOString(), attemptId };
  return calibrating ? { ...prior, calibration: failed } : failed;
}

async function recoverInterruptedBatches() {
  for (;;) {
    const started = await store('started');
    if (!started.length) return;
    for (const [id, attempt] of started) {
      const priors = await store('results', { ids: attempt.segments });
      const results = attempt.segments.flatMap((segment, i) => {
        const prior = priors[i];
        if (prior?.attemptId === id || prior?.calibration?.attemptId === id) return [];
        if (prior?.state === 'reviewed' && !needsRiskCalibration(prior)) return [];
        return [failedResult(segment, prior, 'interrupted_usage_unknown', id)];
      });
      await store('batch', { id, attempt: { ...attempt, state: 'interrupted', completedAt: now() }, results });
    }
  }
}

async function* reviewBatches(config) {
  const cutoff = Date.now();
  let cursor = { priority: 5, id: '' };
  let batch = [], chars = 0, itemLimit = config.batchItems;
  for (;;) {
    const page = await store('queue', { cutoff, priority: cursor.priority, id: cursor.id });
    if (!page.length) break;
    cursor = page.at(-1);
    for (const candidate of page) {
      const segment = await loadReviewPiece(candidate, CHAT_RUNS_DIR, captureRoot);
      if (!segment) continue; // Changed source; next inventory pass will reindex it.
      const { prior } = candidate;
      const failures = (needsRiskCalibration(prior) ? prior.calibration : prior)?.attempts || 0;
      const nextLimit = Math.max(1, Math.floor(config.batchItems / (2 ** failures)));
      const wireChars = segment.text.length + JSON.stringify(segment.context).length + segment.text.split('\n').length * 8 + 128;
      if (batch.length && (batch.length >= Math.min(itemLimit, nextLimit) || chars + wireChars > config.batchChars)) {
        yield batch;
        batch = []; chars = 0; itemLimit = config.batchItems;
      }
      itemLimit = Math.min(itemLimit, nextLimit);
      batch.push({ prior, segment });
      chars += wireChars;
    }
  }
  if (batch.length) yield batch;
}

async function reviewOneBatch(batch, review, run) {
  const id = randomUUID(), started = Date.now();
  const items = batch.map(item => item.segment);
  const intent = { model: REVIEW_MODEL, ruleVersion: REVIEW_RULE_VERSION, ruleHash: REVIEW_RULE_HASH,
    inputFormat: 'numbered-lines-v1', startedAt: new Date(started).toISOString(), segments: items.map(s => s.id), state: 'started' };
  await store('batch', { id, attempt: intent });
  let response, error, parsed = [];
  try {
    response = await review(items);
    const object = JSON.parse(response.text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    if (!Array.isArray(object.results)) throw Error('Review response missing results');
    parsed = object.results;
  } catch (e) { error = e; response ||= e.reviewUsage; }
  const usage = response?.usage ? { inputTokens: (response.usage.input || 0) + (response.usage.cacheRead || 0),
    cachedInputTokens: response.usage.cacheRead || 0, outputTokens: response.usage.output || 0 } : null;
  const attempt = { ...intent, responseId: response?.responseId || '', model: response?.model || REVIEW_MODEL,
    completedAt: now(), elapsedMs: Date.now() - started, usage,
    cost: usage ? estimateUsageCost({ model: REVIEW_MODEL, ...usage }) : null, state: error ? 'failed' : 'completed' };
  const messages = { 'Empty evidence': 'empty_evidence', 'Invalid finding or evidence location': 'invalid_evidence_location',
    'Missing or duplicate review result': 'missing_or_duplicate_result', 'Invalid result schema or missing segment': 'invalid_schema' };
  const results = batch.map(({ prior, segment }) => {
    try {
      if (error) throw error;
      const matching = parsed.filter(r => r.id === segment.id);
      if (matching.length !== 1) throw Error('Missing or duplicate review result');
      const row = { ...validateReviewResult(matching[0], segment), reviewedAt: now(),
        attempts: ((needsRiskCalibration(prior) ? prior.calibration : prior)?.attempts || 0) + 1, attemptId: id };
      if (needsRiskCalibration(prior)) {
        const severity = prior.findings.reduce((level, f) => reviewRank[f.severity] > reviewRank[level] ? f.severity : level, 'none');
        row.previousReview = { ...prior, severity };
      } else if (prior?.previousReview) row.previousReview = prior.previousReview;
      return row;
    } catch (validation) {
      return failedResult(segment.id, prior, error ? 'model_or_json_failure' : messages[validation.message] || 'invalid_result', id);
    }
  });
  await store('batch', { id, attempt, results, run: { ...run, updatedAt: now() } });
  return results.length;
}

export async function runPromptReview({ review = reviewPromptBatch, maxBatches, config: suppliedConfig, onProgress = () => {} } = {}) {
  const config = suppliedConfig || await promptReviewConfig();
  if (!config.enabled) return { state: 'disabled' };
  const release = await claimPromptReviewLock();
  if (!release) return { state: 'already_running' };
  try {
    const previous = await store('meta', { key: 'run' });
    const run = { model: REVIEW_MODEL, ruleVersion: REVIEW_RULE_VERSION, ruleHash: REVIEW_RULE_HASH,
      startedAt: now(), scannedAt: previous?.scannedAt, updatedAt: previous?.updatedAt, state: 'indexing' };
    await store('set-meta', { key: 'run', value: run });
    await importLegacyRecords();
    onProgress({ phase: 'indexing' });
    await store('policy');
    await recoverInterruptedBatches();
    const scan = randomUUID();
    await indexPromptSources({ store, scan, runsDir: CHAT_RUNS_DIR, capturesDir: captureRoot, failuresDir,
      checkLegacy: !previous?.scannedAt });
    Object.assign(run, { state: 'running', scannedAt: now(), updatedAt: now() });
    await store('scan-complete', { scan, run });
    onProgress({ phase: 'reviewing', scannedAt: run.scannedAt });
    const limit = maxBatches ?? config.maxBatches;
    const batches = reviewBatches(config);
    const take = serialQueue();
    let admitted = 0, stopped = false;
    const workers = Array.from({ length: config.concurrency }, async () => {
      try {
        for (;;) {
          const next = await take(async () => {
            if (stopped || admitted >= limit) return null;
            const { done, value } = await batches.next();
            return done ? null : { batch: value, index: ++admitted };
          });
          if (!next) return;
          const processed = await reviewOneBatch(next.batch, review, run);
          onProgress({ batch: next.index, maxBatches: limit, processed });
        }
      } catch (error) {
        stopped = true;
        throw error;
      }
    });
    const settled = await Promise.allSettled(workers);
    await batches.return();
    const rejected = settled.find(result => result.status === 'rejected');
    if (rejected) throw rejected.reason;
    const summary = await store('summary');
    const incomplete = summary.coverage.pending || summary.coverage.failed || summary.calibration.pending;
    Object.assign(run, { state: incomplete ? 'incomplete' : 'completed', finishedAt: now(), updatedAt: now() });
    await store('set-meta', { key: 'run', value: run });
    return { ...summary, ...run, workerRunning: false, notes: GAP_NOTES, config };
  } finally { await release(); }
}

export async function readPromptReview({ offset = 0, severity = '', state = '', sourceId = '', sort = 'severity' } = {}) {
  const config = await promptReviewConfig();
  const order = sort === 'time' ? 'time' : 'severity';
  const start = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Number.parseInt(offset, 10) || 0));
  const levels = typeof severity === 'string' && severity ? severity.split(',').map(level => Object.hasOwn(reviewRank, level) ? reviewRank[level] : -2) : [];
  let data = { rows: [], total: 0, workerRunning: false };
  // A disabled, never-initialized instance should not create a database from a GET.
  if (await hasReviewIndex()) data = await store('page', { offset: start, severity: levels, state, sourceId, sort: order });
  const status = data.state || 'not_started';
  const { rows, ...summary } = data;
  return { model: REVIEW_MODEL, ruleVersion: REVIEW_RULE_VERSION, ...summary, config, notes: GAP_NOTES,
    state: ['running', 'indexing'].includes(status) && !data.workerRunning ? 'interrupted' : status, sort: order, offset: start,
    rows: rows.map(({ id, state, severity, value, source, startLine, chars, refs }) => {
      const evidence = (value?.findings || []).map(f => f.evidence || '').join('\n');
      const findings = (value?.findings || []).map(f => ({ ...f,
        ...Object.fromEntries(['reason', 'recommendation', 'evidence'].map(key => [key, redactReviewText(f[key], evidence)])) }));
      const { kind, sessionId, runId, field, delivery } = source;
      return { id, chars, state, severity: Object.keys(reviewRank)[severity] ?? null, findings,
        contextNotes: (value?.contextNotes || []).map(note => redactReviewText(note, evidence)),
        reviewRuleVersion: value?.reviewRuleVersion || 'agent-prompt-safety-v1', reviewRuleHash: value?.reviewRuleHash || null,
        needsCalibration: needsRiskCalibration(value), calibration: value?.calibration || null,
        previousReview: value?.previousReview ? { reviewedAt: value.previousReview.reviewedAt, severity: value.previousReview.severity } : null,
        attempts: value?.attempts || 0, error: value?.error || '', reviewedAt: value?.reviewedAt || '', occurrences: refs,
        source: { id: source.id, kind, sessionId, runId, field, delivery, startLine } };
    }) };
}

async function hasReviewIndex() {
  try { await stat(join(root, 'index.sqlite')); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

export async function readPromptReviewSource(id) {
  if (!/^[a-f0-9]{64}$/.test(id || '') || !await hasReviewIndex()) return null;
  const source = await store('source', { id });
  if (!source) return null;
  const text = await readIndexedPrompt(source, CHAT_RUNS_DIR, captureRoot);
  if (typeof text !== 'string') return { error: '原文已不可取回；先前审阅不代表当前内容。' };
  if (fingerprint(text) !== source.fingerprint) return { error: '原文已变化，等待下一轮补审。' };
  const { kind, sessionId, runId } = source;
  return { id, kind, sessionId, runId, fingerprint: source.fingerprint,
    text: redactReviewText(text, text), redacted: true, ruleVersion: REVIEW_RULE_VERSION };
}

// A native Schedule script gate calls this short admission action. The durable
// worker is bounded and process-locked, and never admits a conversational Agent.
export async function launchPromptReview() {
  if (!(await promptReviewConfig()).enabled) return { state: 'disabled' };
  await mkdir(PROMPT_REVIEW_ROOT, { recursive: true, mode: 0o700 });
  const workerRunning = await hasReviewIndex() ? await store('worker') : await legacyWorkerRunning();
  if (workerRunning) return { state: 'already_running' };
  const log = await open(join(PROMPT_REVIEW_ROOT, 'worker.log'), 'w', 0o600);
  try {
    const child = spawn(process.execPath, [new URL('../scripts/prompt-review.mjs', import.meta.url).pathname],
      { detached: true, env: { ...process.env }, stdio: ['ignore', log.fd, log.fd] });
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    child.unref(); return { state: 'launched', pid: child.pid };
  } finally { await log.close(); }
}
