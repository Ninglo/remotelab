import { lstat, readFile } from 'node:fs/promises';
import { findIdentity, getAuthReadSnapshot } from '../lib/auth-config.mjs';
import { CHAT_SESSIONS_FILE } from '../lib/config.mjs';
import { SG_CODEX_BINDINGS_FILE, sgCodexBindingId } from '../lib/sg-codex-content-store.mjs';
import { createSessionCatalog } from '../lib/session-catalog.mjs';
import { loadReferenceContentFilter } from './request-access-guard.mjs';
import { hrBrowserRestricted, sessionCreatorIdentity } from './session-access.mjs';

// The metadata directory remains owner-only. The body source checks its
// own current grants before opening any snapshot.
export { sgCodexBindingId };

export function createSgCodexReferences({
  catalogFile = CHAT_SESSIONS_FILE,
  bindingsFile = SG_CODEX_BINDINGS_FILE,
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

// Resolve the owner from recorded session creation identity.
export function sessionReferenceOwner(session, document = getAuthReadSnapshot()) {
  const found = findIdentity(document, sessionCreatorIdentity(session));
  return found ? { personId: found.person.id, identityId: found.identity.id } : null;
}

export const sgCodexReferences = createSgCodexReferences();
