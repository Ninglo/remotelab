import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_DIR } from './config.mjs';

export const SG_CODEX_CONTENT_DIR = join(CONFIG_DIR, 'sg-codex-content');
export const SG_CODEX_BINDINGS_FILE = process.env.REMOTELAB_SG_CODEX_BINDINGS
  || '/var/lib/sg-codex-directory/bindings.json';
export const SG_CODEX_COMPANY_TENANT = process.env.REMOTELAB_SG_CODEX_COMPANY_TENANT || '';
export const MAX_ROLLOUT_BYTES = 512 * 1024 * 1024;
export const SG_CODEX_PROJECTION_VERSION = 2;
export const SG_ACCOUNT = /^[a-z_][a-z0-9_-]{0,31}$/;
export const CODEX_THREAD_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const CLAUDEMUKA_PREFIX = 'claudemuka:';
export const isClaudemukaThread = id => typeof id === 'string' && id.startsWith(CLAUDEMUKA_PREFIX)
  && CODEX_THREAD_ID.test(id.slice(CLAUDEMUKA_PREFIX.length));
export const AGY_PREFIX = 'agy:';
export const isAgyThread = id => typeof id === 'string' && id.startsWith(AGY_PREFIX)
  && CODEX_THREAD_ID.test(id.slice(AGY_PREFIX.length));
export const validSgThreadId = id => CODEX_THREAD_ID.test(id) || isClaudemukaThread(id) || isAgyThread(id);
export const sgThreadSource = id => isAgyThread(id) ? 'antigravity' : isClaudemukaThread(id) ? 'claudemuka' : 'codex';
export const digest = value => createHash('sha256').update(value).digest('hex');
export const ordinarySgAccount = name => SG_ACCOUNT.test(name)
  && !['hr', 'index', 'muka', 'root', '__proto__', 'constructor'].includes(name) && !name.startsWith('cdxrepro');
export const sgCodexBindingId = (account, entry) =>
  `${account}-${entry.uid}-${digest(entry.personId || 'unbound').slice(0, 8)}`;

export async function readSgCodexBindings(file = SG_CODEX_BINDINGS_FILE, { owner = 0 } = {}) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.uid !== owner || info.nlink !== 1 || (info.mode & 0o022) || info.size > 1024 ** 2)
      throw new Error('UNSAFE_BINDINGS');
    const doc = JSON.parse(await handle.readFile('utf8'));
    if (doc.schema !== 1 || !doc.accounts || typeof doc.accounts !== 'object' || Array.isArray(doc.accounts))
      throw new Error('INVALID_BINDINGS');
    return doc.accounts;
  } finally { await handle.close(); }
}

export function boundSgAccount(account, accounts) {
  if (!ordinarySgAccount(account) || !Object.hasOwn(accounts, account)) return null;
  const entry = accounts[account];
  if (!Number.isSafeInteger(entry?.uid) || entry.uid <= 0 || typeof entry.personId !== 'string' || !entry.personId)
    return null;
  return { ...entry, id: sgCodexBindingId(account, entry) };
}

export async function privateContentDirectory(directory, create = false) {
  if (create) {
    try { await mkdir(directory, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o700)
    throw new Error('UNSAFE_CONTENT_DIRECTORY');
}

export async function readPrivateContentFile(file, maxBytes) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid()
        || (info.mode & 0o777) !== 0o600 || info.size > maxBytes) throw new Error('UNSAFE_CONTENT_FILE');
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}

export async function readContentState(root) {
  try {
    await privateContentDirectory(root);
    const state = JSON.parse(await readPrivateContentFile(join(root, 'state.json'), 8 * 1024 ** 2));
    if (state.schema !== 1 || !state.accounts || !state.files || typeof state.accounts !== 'object'
        || typeof state.files !== 'object' || Array.isArray(state.accounts) || Array.isArray(state.files))
      throw new Error('INVALID_CONTENT_STATE');
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function readSgContentSnapshot(root, account, threadId, expectedHash) {
  if (!ordinarySgAccount(account) || !validSgThreadId(threadId))
    throw new Error('INVALID_SNAPSHOT_ID');
  const directory = join(root, account);
  await privateContentDirectory(directory);
  const raw = await readPrivateContentFile(join(directory, `${threadId}.json`), 64 * 1024 ** 2);
  if (digest(raw) !== expectedHash) throw new Error('SNAPSHOT_CHANGED');
  const row = JSON.parse(raw);
  if (row.schema !== 1 || row.source !== sgThreadSource(threadId) || row.account !== account || row.threadId !== threadId
      || typeof row.title !== 'string' || typeof row.complete !== 'boolean' || !Array.isArray(row.segments))
    throw new Error('INVALID_CONTENT_SNAPSHOT');
  return row;
}
