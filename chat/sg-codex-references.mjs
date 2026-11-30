import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { findIdentity, getAuthReadSnapshot } from '../lib/auth-config.mjs';
import { CHAT_SESSIONS_FILE } from '../lib/config.mjs';
import { createSessionCatalog } from '../lib/session-catalog.mjs';
import { loadReferenceContentFilter } from './request-access-guard.mjs';
import { hrBrowserRestricted, sessionCreatorIdentity } from './session-access.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');

// SG Codex references are owner-only metadata: unlike native Sessions, an
// administrator or group never sees another Person's entries. The root-owned
// binding file maps SG accounts to People and must match the sync writer.
export function sgCodexBindingId(account, entry) {
  return `${account}-${entry.uid}-${digest(entry.personId || 'unbound').slice(0, 8)}`;
}

export function createSgCodexReferences({
  catalogFile = CHAT_SESSIONS_FILE,
  bindingsFile = process.env.REMOTELAB_SG_CODEX_BINDINGS || '/var/lib/sg-codex-directory/bindings.json',
  contentFilter = loadReferenceContentFilter,
  trustBindings = async file => {
    const info = await lstat(file);
    return info.isFile() && info.uid === 0 && !(info.mode & 0o022);
  },
} = {}) {
  const catalog = createSessionCatalog(catalogFile);

  async function prefixes(personId) {
    let raw;
    try {
      if (!await trustBindings(bindingsFile)) return [];
      raw = await readFile(bindingsFile, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'EACCES') return [];
      throw error;
    }
    const accounts = JSON.parse(raw).accounts || {};
    return Object.entries(accounts).filter(([, entry]) => entry?.personId && entry.personId === personId)
      .map(([account, entry]) => ({ account, prefix: `sg-codex:${sgCodexBindingId(account, entry)}:` }));
  }

  return async function ownReferences(actor) {
    if (!actor?.personId || actor.authKind === 'service' || hrBrowserRestricted(actor)) return [];
    const owned = await prefixes(actor.personId);
    if (!owned.length) return [];
    const snapshot = await catalog.snapshot();
    const keys = Object.keys(snapshot.data?.externalRefs || {});
    const allow = await contentFilter();
    const rows = [];
    for (const { account, prefix } of owned) {
      for (const key of keys.filter(key => key.startsWith(prefix))) {
        const ref = await catalog.readExternalReference(snapshot, key);
        if (ref && allow(ref.title)) rows.push({ account, id: ref.nativeId, title: ref.title, updatedAt: ref.updatedAt, archived: ref.archived });
      }
    }
    return rows;
  };
}

// The private-chat owner is the creator of that Feishu p2p Session.
export function privateChatOwner(session, document = getAuthReadSnapshot()) {
  const found = findIdentity(document, sessionCreatorIdentity(session));
  return found ? { personId: found.person.id, identityId: found.identity.id } : null;
}

export const sgCodexReferences = createSgCodexReferences();
