import { open, opendir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fingerprint, segmentPrompt, retainCredentialEvidence, REVIEW_RULE_HASH } from './prompt-review-policy.mjs';

const runName = /^run_[a-f0-9]+$/;
const nativeName = /^[a-f0-9]+\.json$/;
const captureName = /^[a-f0-9]{64}\.json$/;
const limit = 4 * 1024 * 1024;
const groupSize = 64;
const missing = error => error.code === 'ENOENT';
const inaccessible = error => ['ENOTDIR', 'EACCES', 'EPERM', 'EISDIR'].includes(error.code);

export async function* promptReviewDirectory(path) {
  let directory;
  try { directory = await opendir(path); }
  catch (error) { if (missing(error)) return; throw error; }
  for await (const entry of directory) yield entry.name;
}

async function inventoryStamp(file) {
  try {
    const value = await stat(file.path, { bigint: true });
    return [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs, file.sessionId || ''].join(':');
  } catch (error) {
    if (missing(error) || inaccessible(error)) return error.code;
    throw error;
  }
}

async function readInput(path) {
  let handle;
  try {
    handle = await open(path, 'r');
    const { size } = await handle.stat();
    if (size > limit) return null;
    const bytes = Buffer.allocUnsafe(size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > size) return null;
    return JSON.parse(bytes.toString('utf8', 0, length));
  } catch (error) {
    if (missing(error) || inaccessible(error) || error instanceof SyntaxError) return null;
    throw error;
  } finally { await handle?.close(); }
}

function nativeText(value) {
  if (!value || value.state === 'rejected' || typeof value.fingerprint !== 'string') return undefined;
  try { return JSON.parse(value.fingerprint)?.text; }
  catch (error) { if (error instanceof SyntaxError) return undefined; throw error; }
}

function sourceDocuments(spec, data) {
  const { kind, runId, file } = spec;
  if (kind === 'manifest') {
    const ref = { kind, runId, sessionId: data.sessionId || '', field: 'prompt' };
    const docs = [[ref, data.prompt]];
    if (typeof data.modelContext === 'string' && data.modelContext && (typeof data.prompt !== 'string' || !data.prompt.includes(data.modelContext))) {
      docs.push([{ ...ref, field: 'modelContext' }, data.modelContext]);
    }
    return docs;
  }
  if (kind === 'background') {
    return [[{ kind, sessionId: data.sessionId || '', file, operation: data.operation || '', delivery: 'prepared' }, data.prompt]];
  }
  if (data.state === 'rejected') return [];
  return [[{ kind, runId, sessionId: spec.sessionId, file,
    delivery: data.state === 'accepted' ? 'accepted' : 'uncertain' }, nativeText(data)]];
}

async function readInventoryFile(spec, stamp, store, checkLegacy) {
  const { key, kind, runId, file } = spec;
  const entry = { key, stamp, sessionId: '', sources: [], gaps: [] };
  const data = await readInput(spec.path);
  if (!data || typeof data !== 'object') {
    entry.gaps.push({ kind, runId, file, reason: 'unreadable_or_oversized' });
    return entry;
  }
  if (kind === 'capture-failure') {
    entry.gaps.push({ kind: 'background', sessionId: data.sessionId || '', reason: 'capture_write_failed', observedAt: data.observedAt });
    return entry;
  }
  entry.sessionId = kind === 'manifest' ? data.sessionId || '' : spec.sessionId || '';
  for (const [ref, text] of sourceDocuments(spec, data)) {
    if (typeof text !== 'string' || !text.length) {
      entry.gaps.push(kind === 'native-input' && text === undefined
        ? { kind, runId, file, reason: 'unreadable_or_oversized' } : { ...ref, reason: 'missing_text' });
      continue;
    }
    const source = { ...ref, id: fingerprint(JSON.stringify(ref)), fingerprint: fingerprint(text), chars: text.length };
    const segments = segmentPrompt(text);
    let start = 0;
    const pieces = segments.map(segment => {
      const { id, startLine, text } = segment;
      const piece = { id, startLine, start, chars: text.length };
      start += text.length;
      return piece;
    });
    if (checkLegacy) {
      for (let i = 0; i < segments.length; i += groupSize) {
        const group = segments.slice(i, i + groupSize);
        const prior = await store('results', { ids: group.map(segment => segment.id) });
        const results = prior.flatMap((row, index) => {
          if (row?.reviewRuleHash !== REVIEW_RULE_HASH) return [];
          const guarded = retainCredentialEvidence(row, group[index]);
          return guarded === row ? [] : [guarded];
        });
        if (results.length) await store('import', { results });
      }
    }
    entry.sources.push({ source, pieces });
  }
  return entry;
}

export async function indexPromptSources({ store, scan, runsDir, capturesDir, failuresDir, checkLegacy }) {
  async function sync(files) {
    if (!files.length) return [];
    const stamps = await Promise.all(files.map(inventoryStamp));
    const sessions = await store('seen', { scan, files: files.map(({ key }, i) => ({ key, stamp: stamps[i] })) });
    let changed = [], pieces = 0;
    for (const [i, spec] of files.entries()) {
      if (sessions[i] !== null) continue;
      const entry = await readInventoryFile(spec, stamps[i], store, checkLegacy);
      sessions[i] = entry.sessionId;
      changed.push(entry);
      pieces += entry.sources.reduce((n, source) => n + source.pieces.length, 0);
      // Only locators accumulated here. Large source inventories get their own commit.
      if (pieces >= 2048) {
        await store('files', { scan, files: changed });
        changed = []; pieces = 0;
      }
    }
    if (changed.length) await store('files', { scan, files: changed });
    return sessions;
  }

  async function syncRuns(manifests) {
    const sessions = await sync(manifests);
    let native = [];
    for (const [i, { runId }] of manifests.entries()) {
      const dir = join(runsDir, runId, 'native-inputs');
      for await (const file of promptReviewDirectory(dir)) {
        if (!nativeName.test(file)) continue;
        native.push({ key: `${runId}/1/${file}`, path: join(dir, file), kind: 'native-input', runId, file, sessionId: sessions[i] });
        if (native.length === groupSize) { await sync(native); native = []; }
      }
    }
    await sync(native);
  }

  let manifests = [];
  for await (const runId of promptReviewDirectory(runsDir)) {
    if (!runName.test(runId)) continue;
    manifests.push({ key: `${runId}/0`, path: join(runsDir, runId, 'manifest.json'), kind: 'manifest', runId });
    if (manifests.length === groupSize) { await syncRuns(manifests); manifests = []; }
  }
  await syncRuns(manifests);

  for (const [dir, kind] of [[capturesDir, 'background'], [failuresDir, 'capture-failure']]) {
    let files = [];
    for await (const file of promptReviewDirectory(dir)) {
      if (!captureName.test(file)) continue;
      files.push({ key: `~${kind}/${file}`, path: join(dir, file), file, kind });
      if (files.length === groupSize) { await sync(files); files = []; }
    }
    await sync(files);
  }
}

export async function readIndexedPrompt(source, runsDir, capturesDir) {
  const { kind, runId, file, field, delivery } = source;
  if (kind === 'manifest' && runName.test(runId) && ['prompt', 'modelContext'].includes(field)) {
    return (await readInput(join(runsDir, runId, 'manifest.json')))?.[field];
  }
  if (kind === 'native-input' && runName.test(runId) && nativeName.test(file)) {
    const data = await readInput(join(runsDir, runId, 'native-inputs', file));
    if ((data?.state === 'accepted' ? 'accepted' : 'uncertain') !== delivery) return undefined;
    return nativeText(data);
  }
  if (kind === 'background' && captureName.test(file)) return (await readInput(join(capturesDir, file)))?.prompt;
  return undefined;
}

export async function loadReviewPiece(ref, runsDir, capturesDir) {
  const { source, id, start, chars } = ref;
  const text = await readIndexedPrompt(source, runsDir, capturesDir);
  if (typeof text !== 'string' || fingerprint(text) !== source.fingerprint) return null;
  const end = start + chars;
  // V8 slices may otherwise retain the entire source through a short segment.
  const copy = (from, to) => Buffer.from(text.slice(from, to), 'utf16le').toString('utf16le');
  const piece = copy(start, end);
  if (fingerprint(piece) !== id) return null;
  return { id, text: piece, context: { kind: source.kind, operation: source.operation || '',
    before: copy(Math.max(0, start - 800), start), after: copy(end, end + 800) } };
}
