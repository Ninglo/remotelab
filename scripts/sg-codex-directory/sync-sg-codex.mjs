#!/usr/bin/env node
// Scheduled SG Codex -> Index catalog sync. Runs as the Index service user.
// Each account's metadata is read by the adapter under that account's own UID
// (sudo -u), written through the Index storage API, then projected back to a
// per-account read-only view. HR service accounts are refused by the adapter.
import { createHash } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { readFile, writeFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { assignmentLease } from './assignment-lease.mjs';
import { syncBoundSource } from './import-bound-refs.mjs';

const run = promisify(execFile);
const ROOT = process.env.INDEX_CATALOG_RELEASE_ROOT || '/data/remotelab-main';
const CONTENT_ROOT = process.env.SG_CODEX_CONTENT_RELEASE_ROOT || ROOT;
const STATE = process.env.SG_CODEX_DIRECTORY || '/var/lib/sg-codex-directory';
const CATALOG = process.env.INDEX_CATALOG_FILE || '/home/index/.config/remotelab/chat-sessions.json';
const ADAPTER = '/etc/codex/skills/sg-codex-history/source_refs.py';
const BINDINGS = join(STATE, 'bindings.json'), LOCK = join(STATE, 'assignment.lock');
const REPORT = process.env.SG_CODEX_REPORT || '/home/index/.local/state/sg-codex-directory/last-sync.json';
const digest = x => createHash('sha256').update(x).digest('hex');

export function bindingId(account, entry) {
  return `${account}-${entry.uid}-${digest(entry.personId || 'unbound').slice(0, 8)}`;
}

async function passwd(account) {
  try {
    const { stdout } = await run('getent', ['passwd', account], { encoding: 'utf8' });
    const [, , uid, , , home] = stdout.trim().split(':');
    return { uid: Number(uid), home };
  } catch { return null; }
}

// The binding file is the allocation authority. Re-read under the lease each
// time so a transfer or revocation takes effect on the very next write.
async function resolve(account) {
  const raw = await readFile(BINDINGS, 'utf8'), doc = JSON.parse(raw), entry = doc.accounts?.[account];
  const current = await passwd(account);
  if (!entry || !current || current.uid !== entry.uid || current.home !== `/data/home/${account}`) return null;
  return { id: bindingId(account, entry), uid: entry.uid, generation: digest(raw), personId: entry.personId || null };
}

function adapter(account) {
  return new Promise((done, fail) => {
    const child = spawn('/usr/bin/sudo', ['-n', '-u', account, '--', '/usr/bin/python3', ADAPTER],
      { cwd: '/', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
    child.stdout.on('data', d => { out += d; if (out.length > 64 << 20) child.kill('SIGKILL'); });
    child.stderr.on('data', d => { err = (err + d).slice(-500); });
    child.on('error', fail);
    child.on('close', code => {
      clearTimeout(timer);
      let lines;
      try { lines = out.trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return fail(Error('SOURCE_FRAME_INVALID')); }
      const end = lines.pop();
      if (code !== 0 || !end || typeof end.complete !== 'boolean' || lines.some(l => !l.ref) || end.observed !== lines.length)
        return fail(Error(`SOURCE_UNAVAILABLE ${err.trim()}`));
      done({ rows: lines.map(l => l.ref), gaps: end.gaps });
    });
  });
}

async function view(store, account, binding, people) {
  const snap = await store.snapshot(), prefix = `sg-codex:${binding.id}:`, codex = [];
  for (const key of Object.keys(snap.data.externalRefs || {}).filter(k => k.startsWith(prefix))) {
    const r = await store.readExternalReference(snap, key);
    codex.push({ id: r.nativeId, title: r.title, updatedAt: r.updatedAt, archived: r.archived });
  }
  const index = binding.personId ? await people.ownIndexSessions(binding.personId) : [];
  return { schema: 1, account, generatedAt: new Date().toISOString(), codex: codex.sort((a, b) => b.updatedAt - a.updatedAt), index };
}

async function indexPeople() {
  const { canReferenceOwnSession } = await import(pathToFileURL(join(ROOT, 'chat/session-access.mjs')));
  const { getAuthReadSnapshot, findIdentity, loadAuthDocument } = await import(pathToFileURL(join(ROOT, 'lib/auth-config.mjs')));
  await loadAuthDocument({ persistMigration: false }); // read-only: never rewrite auth.json
  const { loadReferenceContentFilter } = await import(pathToFileURL(join(ROOT, 'chat/request-access-guard.mjs')));
  const { readSessionCatalog } = await import(pathToFileURL(join(ROOT, 'lib/session-catalog.mjs')));
  const sessions = await readSessionCatalog(CATALOG), allow = await loadReferenceContentFilter(), document = getAuthReadSnapshot();
  const base = (process.env.REMOTELAB_PUBLIC_BASE_URL || '').replace(/\/+$/, '');
  return {
    async ownIndexSessions(personId) {
      const person = document.people.find(p => p.id === personId);
      const actor = { personId, identityId: person?.identities?.[0]?.id };
      if (!person || !findIdentity(document, actor.identityId)) return [];
      return sessions.filter(s => !s.archived && canReferenceOwnSession(actor, s, document) && allow(s.name || ''))
        .map(s => ({ id: s.id, title: s.name || '未命名会话', updatedAt: s.updatedAt || s.created || null, url: `${base}/?session=${s.id}&tab=sessions` }));
    },
  };
}

async function publish(account, data, tmp) {
  const file = join(tmp, `${account}.json`);
  await writeFile(file, JSON.stringify(data) + '\n', { mode: 0o600 });
  await run('/usr/bin/sudo', ['-n', '/usr/bin/install', '-o', 'root', '-g', account, '-m', '0640', file, join(STATE, 'view', `${account}.json`)]);
}

export async function main() {
  const { createSessionCatalog } = await import(pathToFileURL(join(ROOT, 'lib/session-catalog.mjs')));
  const store = createSessionCatalog(CATALOG), people = await indexPeople();
  const accounts = Object.keys(JSON.parse(await readFile(BINDINGS, 'utf8')).accounts).sort();
  const tmp = await mkdtemp(join(process.env.TMPDIR || '/tmp', 'sg-codex-sync-')), report = [];
  try {
    for (const account of accounts) {
      const lease = assignmentLease({ file: LOCK, resolveCurrent: () => resolve(account) });
      try {
        const counts = await syncBoundSource({ store, underGrant: lease.underGrant, source: () => adapter(account) });
        const binding = await resolve(account);
        if (!binding) throw Error('BINDING_CHANGED');
        const data = await view(store, account, binding, people);
        if (binding.personId) await publish(account, data, tmp);
        report.push({ account, bound: Boolean(binding.personId), ...counts, stored: data.codex.length });
      } catch (e) { report.push({ account, error: e.message.slice(0, 200) }); }
    }
    // A revoked or unbound account keeps no projection of the shared catalog.
    const { stdout: viewNames } = await run('/usr/bin/sudo', ['-n', '/usr/bin/ls', '-1', join(STATE, 'view')], { encoding: 'utf8' });
    const views = viewNames.split('\n').filter(name => name.endsWith('.json')).map(name => name.slice(0, -5));
    for (const account of views) {
      if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(account) || report.some(r => r.account === account && (r.bound || r.error))) continue;
      await run('/usr/bin/sudo', ['-n', '/usr/bin/rm', '-f', '--', join(STATE, 'view', `${account}.json`)]);
      if (!accounts.includes(account)) report.push({ account, bound: false, viewRemoved: true });
    }
  } finally { await rm(tmp, { recursive: true, force: true }); }
  let content;
  try {
    const { syncSgCodexContent } = await import(pathToFileURL(join(CONTENT_ROOT, 'scripts/sg-codex-content.mjs')));
    content = { accounts: await syncSgCodexContent({ bindingsFile: BINDINGS, lockFile: LOCK,
      claudemukaOnly: process.env.SG_CODEX_CLAUDEMUKA_ONLY === '1' }) };
  } catch {
    content = { incomplete: true, error: 'CONTENT_SYNC_UNAVAILABLE' };
  }
  if (process.env.REMOTELAB_US_CLAUDE_BINDINGS) {
    content.usClaude = await (async () => {
      const { syncUsClaudeContent } = await import(pathToFileURL(join(CONTENT_ROOT, 'scripts/us-claude-content.mjs')));
      return { accounts: await syncUsClaudeContent() };
    })().catch(() => ({ incomplete: true, error: 'US_CONTENT_SYNC_UNAVAILABLE' }));
  }
  const summary = { at: new Date().toISOString(), accounts: report, content };
  await mkdir(dirname(REPORT), { recursive: true, mode: 0o700 });
  await writeFile(REPORT, JSON.stringify(summary, null, 1) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(summary));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
