#!/usr/bin/env node
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { lstat, readFile, readdir, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { writeDurableJson } from '../lib/durable-records.mjs';
import { withFileLock } from '../lib/file-lock.mjs';
import { stripHiddenBlocks } from '../lib/reply-selection.mjs';
import {
  AGY_PREFIX, boundSgAccount, CLAUDEMUKA_PREFIX, digest, isAgyThread, isClaudemukaThread, sgThreadSource, MAX_ROLLOUT_BYTES, ordinarySgAccount,
  privateContentDirectory, readSgContentSnapshot, readContentState, readSgCodexBindings,
  SG_CODEX_BINDINGS_FILE, SG_CODEX_CONTENT_DIR, SG_CODEX_PROJECTION_VERSION, validSgThreadId,
} from '../lib/sg-codex-content-store.mjs';
import { assignmentLease } from './sg-codex-directory/assignment-lease.mjs';

const run = promisify(execFile);
const command = new URL('./sg-codex-content-reader.py', import.meta.url);
const emptyState = () => ({ schema: 1, accounts: {}, files: {} });
const snapshotFile = (root, account, id) => join(root, account, `${id}.json`);
const iso = timestamp => Number.isFinite(Date.parse(timestamp)) ? new Date(timestamp).toISOString() : '';
const reportFor = account => ({ account, threads: 0, parsed: 0, skipped: 0, indexed: 0, excluded: 0,
  sources: { codex: 0, claudemuka: 0, antigravity: 0 }, agyIndexed: 0, agyTruncated: 0, agyRecoveredMessages: 0,
  gaps: [], bytesSource: 0, bytesText: 0, bytesParsed: 0, bytesStored: 0 });
const snapshotStamp = info => `${info.ino}:${info.ctimeNs}:${info.mtimeNs}:${info.size}`;

async function systemSource(account, binding, home) {
  const { stdout } = await run('/usr/bin/getent', ['passwd', account], { timeout: 5000 });
  const [name, , uid, , , path] = stdout.trim().split(':');
  if (name !== account || Number(uid) !== binding.uid || path !== home) throw new Error('ACCOUNT_IDENTITY_MISMATCH');
  // The checkout may be inside Index's private home. Supply trusted code on
  // argv and use the pipes exclusively for the private request/response frames.
  return spawn('/usr/bin/sudo', ['-n', '-u', account, '--', '/usr/bin/python3', '-I', '-B', '-u', '-c',
    await readFile(command, 'utf8'), account], {
    cwd: '/', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8' }, stdio: ['pipe', 'pipe', 'ignore'],
  });
}

function checkedCandidate(frame, home, claudemukaOnly) {
  if (!validSgThreadId(frame.threadId || '') || typeof frame.path !== 'string'
      || !Number.isSafeInteger(frame.size) || frame.size < 0 || !Number.isFinite(frame.mtimeMs)
      || typeof frame.stamp !== 'string' || typeof frame.indexTitle !== 'string' || typeof frame.archived !== 'boolean')
    throw new Error('INVALID_SOURCE_FRAME');
  const canonical = resolve(frame.path);
  const parts = relative(home, canonical).split(sep);
  const claude = isClaudemukaThread(frame.threadId);
  const safePath = claude ? parts.length === 5 && parts[0] === '.claudemuka' && parts[1] === 'sessions'
    && parts[2] === 'projects' && /^[A-Za-z0-9_.-]+$/.test(parts[3])
    && parts[4] === frame.threadId.slice(CLAUDEMUKA_PREFIX.length) + '.jsonl'
    : isAgyThread(frame.threadId) ? !claudemukaOnly && parts.length === 7 && parts[0] === '.gemini'
      && ['antigravity', 'antigravity-cli', 'antigravity-hub'].includes(parts[1]) && parts[2] === 'brain'
      && parts[3] === frame.threadId.slice(AGY_PREFIX.length)
      && parts.slice(4).join('/') === '.system_generated/logs/transcript.jsonl'
    : !claudemukaOnly && parts.length >= 3 && ['.codex', '.codex-sg'].includes(parts[0])
      && ['sessions', 'archived_sessions'].includes(parts[1]);
  if (canonical !== frame.path || !isAbsolute(canonical) || !safePath) throw new Error('UNSAFE_ROLLOUT_PATH');
}

async function storedSnapshot(root, account, frame, prior) {
  if (!prior?.recordHash) return null;
  const row = await readSgContentSnapshot(root, account, frame.threadId, prior.recordHash).catch(() => null);
  return row?.threadId === frame.threadId ? row : null;
}

function merge(frame, result, base, account, prior) {
  const segments = base ? [...base.segments] : [];
  let bytesText = base ? prior.bytesText : 0;
  for (const segment of result.segments) {
    const text = stripHiddenBlocks(segment.text);
    if (!text) continue;
    bytesText += Buffer.byteLength(text);
    if (bytesText > 16 * 1024 ** 2) throw new Error('rollout-text-too-large');
    segments.push({ seq: segments.length + 1, role: segment.role, timestamp: iso(segment.timestamp), text });
  }
  const explicitTitle = frame.indexTitle || result.metadata.title || (prior?.explicitTitle ? base?.title : '');
  const candidateTitle = explicitTitle
    || [...(segments.find(segment => segment.role === 'user')?.text || '')].slice(0, 80).join('');
  const title = [...stripHiddenBlocks(candidateTitle)].slice(0, 240).join('') || '未命名会话';
  const cwd = result.metadata.cwd ?? base?.cwd ?? '';
  const latest = [iso(result.metadata.timestamp), base ? prior.latest : ''].sort().at(-1);
  const sourceCuts = [...(base?.sourceCuts || []), ...result.sourceCuts.map(({ role, timestamp }) =>
    ({ role, timestamp: iso(timestamp) }))];
  const row = { schema: 1, source: sgThreadSource(frame.threadId), account, threadId: frame.threadId, title, cwd,
    updatedAt: latest || new Date(frame.mtimeMs).toISOString(), archived: frame.archived,
    complete: result.complete && !sourceCuts.length, ...(sourceCuts.length && { truncated: true, sourceCuts }), segments };
  return { row, bytesText, latest, explicitTitle: Boolean(explicitTitle) };
}

async function collectAccount({ root, account, binding, previous, dryRun, maxBytes, home, openSource, claudemukaOnly }) {
  const report = reportFor(account);
  const files = {}, records = {};
  const child = await openSource(account, binding, home);
  const finished = once(child, 'close').catch(() => [-1]);
  const frames = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const send = data => new Promise((done, fail) => child.stdin.write(JSON.stringify(data) + '\n',
    error => error ? fail(error) : done()));
  child.stdin.on('error', () => {}); // EPIPE is returned by send or the source exit status.
  const deadline = setTimeout(() => child.kill('SIGKILL'), 15 * 60_000);
  deadline.unref();
  let pending, seenScan = false, ended = false, observed = 0;
  const seen = new Set();
  try {
    await send({ maxBytes, claudemukaOnly });
    for await (const line of frames) {
      const frame = JSON.parse(line);
      if (ended) throw new Error('INVALID_SOURCE_FRAME');
      if (frame.kind === 'scan' && !seenScan && Number.isSafeInteger(frame.threads) && Array.isArray(frame.gaps)) {
        seenScan = true;
        report.threads = frame.threads;
        report.gaps.push(...frame.gaps.map(reason => ({ reason })));
      } else if (frame.kind === 'candidate' && seenScan && !pending) {
        checkedCandidate(frame, home, claudemukaOnly);
        if (seen.has(frame.threadId)) throw new Error('DUPLICATE_SOURCE_THREAD');
        seen.add(frame.threadId);
        observed++;
        report.sources[sgThreadSource(frame.threadId)]++;
        report.bytesSource += frame.size;
        const titleHash = digest(frame.indexTitle);
        let prior = previous.files[frame.path];
        if (prior?.bindingId !== binding.id || prior?.threadId !== frame.threadId || prior?.titleHash !== titleHash
            || prior?.projectionVersion !== SG_CODEX_PROJECTION_VERSION || prior?.maxBytes !== frame.readLimit
            || (prior?.truncated && !prior.hasCutDetails)
            || ((prior?.truncated || prior?.recovered) && prior.dbStamp !== frame.dbStamp)) prior = null;
        if (prior?.recordHash && prior.stamp === frame.stamp) {
          const info = await lstat(snapshotFile(root, account, frame.threadId), { bigint: true }).catch(() => null);
          if (!info?.isFile() || snapshotStamp(info) !== prior.snapshotStamp) prior = null;
        }
        const skip = prior?.stamp === frame.stamp;
        const base = !skip && prior?.resumable && frame.size > prior.size
          ? await storedSnapshot(root, account, frame, prior) : null;
        pending = { frame, prior, base, titleHash, skip };
        await send(skip ? { skip: true } : { prior: base ? {
          inode: prior.inode, prefixHash: prior.prefixHash, bytesConsumed: prior.bytesConsumed, seenMeta: prior.seenMeta,
        } : null });
      } else if (frame.kind === 'end' && !pending && seenScan && observed === report.threads) {
        ended = true;
        child.stdin.end();
      } else if (pending && ['skipped', 'record', 'gap', 'restricted'].includes(frame.kind)) {
        const { frame: source, prior, base, titleHash, skip } = pending;
        pending = null;
        let entry = { size: source.size, mtimeMs: source.mtimeMs, inode: source.inode, stamp: source.stamp,
          bytesConsumed: 0, threadId: source.threadId, bindingId: binding.id, titleHash,
          projectionVersion: SG_CODEX_PROJECTION_VERSION, maxBytes: source.readLimit };
        if (frame.kind === 'skipped') {
          if (!skip) throw new Error('INVALID_SOURCE_FRAME');
          entry = prior;
          report.skipped++;
        } else if (frame.kind === 'gap') {
          entry.gap = frame.reason;
        } else if (frame.kind === 'restricted') {
          entry.restricted = true;
        } else {
          if (frame.append && !base) throw new Error('INVALID_SOURCE_FRAME');
          report.bytesParsed += frame.bytesParsed;
          let projection;
          try { projection = merge(source, frame, frame.append ? base : null, account, prior); }
          catch (error) {
            if (error.message !== 'rollout-text-too-large') throw error;
            entry.gap = error.message;
          }
          if (projection?.row.segments.length) {
            const { row, bytesText, latest, explicitTitle } = projection;
            const serialized = JSON.stringify(row);
            const recordHash = digest(serialized);
            let persisted;
            if (!dryRun) {
              const file = snapshotFile(root, account, source.threadId);
              await writeDurableJson(file, row);
              persisted = snapshotStamp(await lstat(file, { bigint: true }));
            }
            Object.assign(entry, { bytesConsumed: frame.bytesConsumed, prefixHash: frame.prefixHash,
              resumable: frame.resumable, seenMeta: frame.seenMeta, snapshotStamp: persisted, recordHash,
              bytesText, bytesStored: Buffer.byteLength(serialized), latest, explicitTitle });
            if (row.truncated) Object.assign(entry, { truncated: true, hasCutDetails: true });
            if (isAgyThread(source.threadId)) {
              entry.dbStamp = source.dbStamp;
              entry.recovered = frame.recovered + (frame.append ? prior.recovered || 0 : 0);
            }
            if (!frame.complete) entry.gap = 'pending-partial-line';
            report.parsed++;
          } else if (projection) {
            entry.restricted = true;
          }
        }
        if (entry.gap) report.gaps.push({ threadId: source.threadId, reason: entry.gap });
        if (entry.restricted) report.excluded++;
        if (entry.recordHash) {
          records[source.threadId] = entry.recordHash;
          report.indexed++;
          if (isAgyThread(source.threadId)) report.agyIndexed++;
          report.agyRecoveredMessages += entry.recovered || 0;
          if (entry.truncated) report.agyTruncated++;
          report.bytesText += entry.bytesText;
          report.bytesStored += entry.bytesStored;
        }
        // Transient errors can recover with no change in the source stamp.
        if (!['rollout-changed', 'rollout-unavailable'].includes(entry.gap)) files[source.path] = entry;
      } else {
        throw new Error('INVALID_SOURCE_FRAME');
      }
    }
    const [code] = await finished;
    if (!ended || code !== 0) throw new Error('SOURCE_UNAVAILABLE');
    return { report, files, records };
  } finally {
    clearTimeout(deadline);
    frames.close();
    child.stdin.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await finished;
  }
}

async function pruneSnapshots(root, state, account) {
  // The committed manifest is authoritative. Remove derived snapshots left
  // behind by revocation, source disappearance, or an interrupted writer.
  const names = account ? [account] : await readdir(root);
  for (const name of names.filter(ordinarySgAccount)) {
    const directory = join(root, name);
    try {
      await privateContentDirectory(directory);
      for (const file of await readdir(directory)) {
        const [id, extension, tempId, suffix] = file.split('.');
        if (extension !== 'json' || !validSgThreadId(id)) continue;
        if ((!tempId && !state.accounts[name]?.records[id])
            || (/^[a-f0-9]{16}$/.test(tempId || '') && suffix === 'tmp'))
          await unlink(join(directory, file));
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

export async function syncSgCodexContent({
  account, dryRun = false, claudemukaOnly = false, root = SG_CODEX_CONTENT_DIR, bindingsFile = SG_CODEX_BINDINGS_FILE,
  lockFile = join(bindingsFile, '..', 'assignment.lock'), loadBindings = () => readSgCodexBindings(bindingsFile),
  openSource = systemSource, homeFor = name => `/data/home/${name}`, maxBytes = MAX_ROLLOUT_BYTES,
} = {}) {
  if (account !== undefined && !ordinarySgAccount(account)) {
    return [{ ...reportFor('(invalid)'), gaps: [{ reason: 'account-not-bound' }] }];
  }
  async function sync() {
    const previous = await readContentState(root) || emptyState();
    const bindings = await loadBindings();
    const selection = account ? [account] : Object.keys(bindings).filter(name => boundSgAccount(name, bindings)).sort();
    const next = account ? { ...previous, accounts: { ...previous.accounts }, files: { ...previous.files } } : emptyState();
    const reports = [];
    for (const name of selection) {
      const lease = assignmentLease({ file: lockFile, resolveCurrent: async () => boundSgAccount(name, await loadBindings()) });
      const known = boundSgAccount(name, bindings);
      let result = { report: reportFor(name), files: {}, records: {} };
      if (!known) {
        result.report.gaps.push({ reason: 'account-not-bound' });
      } else {
        try {
          const home = resolve(homeFor(name));
          result = await lease.underGrant(async binding => {
            if (binding.id !== known.id) throw new Error('BINDING_CHANGED');
            if (!dryRun) await privateContentDirectory(join(root, name), true);
            return collectAccount({ root, account: name, binding, previous, dryRun, maxBytes, home,
              openSource, claudemukaOnly });
          });
        } catch {
          result.report.gaps.push({ reason: 'account-source-unavailable' });
        }
      }
      const home = resolve(homeFor(name)) + sep;
      if (account) {
        for (const path of Object.keys(next.files)) if (path.startsWith(home)) delete next.files[path];
      }
      const stored = previous.accounts[name];
      if (claudemukaOnly && known && stored?.bindingId === known.id) {
        for (const [path, file] of Object.entries(previous.files)) {
          if (path.startsWith(home) && !isClaudemukaThread(file.threadId) && file.bindingId === known.id)
            next.files[path] = file;
        }
        for (const [id, hash] of Object.entries(stored.records)) {
          if (!isClaudemukaThread(id)) result.records[id] = hash;
        }
      }
      Object.assign(next.files, result.files);
      if (known) next.accounts[name] = { bindingId: known.id, records: result.records,
        incomplete: result.report.gaps.length > 0, generatedAt: new Date().toISOString() };
      else delete next.accounts[name];
      reports.push(result.report);
    }
    if (!dryRun) {
      if (!account) {
        next.claudemukaOnly = claudemukaOnly;
        next.projectionVersion = claudemukaOnly ? null : SG_CODEX_PROJECTION_VERSION;
      }
      await writeDurableJson(join(root, 'state.json'), next);
      await pruneSnapshots(root, next, account);
    }
    return reports;
  }
  if (dryRun) return sync();
  await privateContentDirectory(root, true);
  return withFileLock(join(root, 'state.json'), sync);
}

async function cli(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    account: { type: 'string' }, all: { type: 'boolean' }, 'claudemuka-only': { type: 'boolean' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' },
  } });
  if (positionals.length !== 1 || positionals[0] !== 'sync' || (values.account !== undefined && values.all))
    throw new Error('USAGE');
  const accounts = await syncSgCodexContent({ account: values.account, dryRun: values['dry-run'], claudemukaOnly: values['claudemuka-only'] });
  if (values.json) console.log(JSON.stringify(accounts));
  else for (const row of accounts) console.log(JSON.stringify(row));
  if (accounts.some(row => row.gaps.length)) process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await cli(process.argv.slice(2)); }
  catch {
    console.error('SG Codex sync unavailable. Usage: sg-codex-content.mjs sync [--account NAME | --all] [--claudemuka-only] [--dry-run] [--json]');
    process.exitCode = 1;
  }
}
