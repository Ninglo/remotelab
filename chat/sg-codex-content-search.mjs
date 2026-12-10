import { lstat } from 'node:fs/promises';
import { getAuthReadSnapshot } from '../lib/auth-config.mjs';
import { routingPilotCardScope } from '../lib/group-routing-pilot.mjs';
import { runtimeHrPolicy } from '../lib/hr-policy.mjs';
import {
  boundSgAccount, isClaudemukaThread, readSgContentSnapshot, readContentState, readSgCodexBindings, SG_CODEX_CONTENT_DIR, SG_CODEX_GUARD_FILE,
} from '../lib/sg-codex-content-store.mjs';
import { loadReferenceContentFilter } from './request-access-guard.mjs';
import { hrBrowserRestricted, isSessionAdministrator } from './session-access.mjs';

function sharedThread(binding, threadId, group) {
  const grants = binding.threadShares?.[threadId];
  return Array.isArray(grants) && grants.some(grant => grant?.sourceRouteId === group.sourceRouteId
    && grant.tenantKey === group.target.tenantKey && grant.chatId === group.target.chatId);
}

export function feishuSearchGroup(session) {
  const origin = session?.conversation || session?.sourceContext;
  const { chatType, tenantKey, chatId } = origin?.target || origin || {};
  if (session?.internalRole || origin?.connector !== 'feishu' || !['group', 'topic'].includes(chatType)
      || !tenantKey || !chatId || !origin.sourceRouteId) return null;
  return { connector: 'feishu', sourceRouteId: origin.sourceRouteId, target: { tenantKey, chatId, chatType } };
}

export const sameSearchGroup = (left, right) => Boolean(left && right
  && left.sourceRouteId === right.sourceRouteId && left.target.tenantKey === right.target.tenantKey
  && left.target.chatId === right.target.chatId);

export function createSgCodexContentSearch({
  root = SG_CODEX_CONTENT_DIR, loadBindings = readSgCodexBindings,
  loadFilter = () => loadReferenceContentFilter(process.env.REMOTELAB_REQUEST_ACCESS_GUARD || SG_CODEX_GUARD_FILE),
  registeredGroup = routingPilotCardScope,
  restrictedRuntime = () => runtimeHrPolicy()?.restrictedRuntime,
} = {}) {
  return async function searchCodex({ principal, global = false, group, allowContent, match, limit = 5 }) {
    const response = { rows: [], incomplete: false, available: false };
    if (restrictedRuntime() || hrBrowserRestricted(principal) || !(group || principal?.personId)) return response;
    try {
      if (group && !await registeredGroup(group)) return response;
      const state = await readContentState(root);
      if (!state) {
        // An instance without this source is normal. A configured or started
        // import without a committed manifest has unknown coverage.
        response.incomplete = await lstat(root).then(() => true, error => {
          if (error.code !== 'ENOENT') throw error;
          return Boolean(process.env.REMOTELAB_SG_CODEX_BINDINGS);
        });
        return response;
      }
      response.available = true;
      response.claudemukaOnly = state.claudemukaOnly === true;
      const accounts = await loadBindings();
      const referenceAllowed = await loadFilter();
      const isOwner = binding => principal?.personId === binding.personId;
      const canReadCodex = global && principal?.authKind !== 'service'
        && isSessionAdministrator(principal, getAuthReadSnapshot());
      const canReference = (binding, id) => group ? sharedThread(binding, id, group)
        : isOwner(binding) || (canReadCodex && !isClaudemukaThread(id));
      const jobs = [];
      for (const account of Object.keys(accounts)) {
        const binding = boundSgAccount(account, accounts);
        if (!binding || (!group && !isOwner(binding) && !canReadCodex)) continue;
        if (group && !Object.keys(binding.threadShares || {}).some(id => sharedThread(binding, id, group))) continue;
        const stored = state.accounts[account];
        if (stored?.bindingId !== binding.id) {
          response.incomplete = true;
          continue;
        }
        response.incomplete ||= stored.incomplete === true;
        for (const [id, hash] of Object.entries(stored.records)) {
          if (canReference(binding, id)) jobs.push({ account, bindingId: binding.id, id, hash });
        }
        if (group && Object.keys(binding.threadShares).some(id => sharedThread(binding, id, group)
            && !Object.hasOwn(stored.records, id))) response.incomplete = true;
      }
      let cursor = 0;
      const best = [];
      await Promise.all(Array.from({ length: Math.min(jobs.length, 4) }, async () => {
        while (cursor < jobs.length) {
          const job = jobs[cursor++];
          try {
            const row = await readSgContentSnapshot(root, job.account, job.id, job.hash);
            response.incomplete ||= !row.complete;
            if (!referenceAllowed(row.title + '\n' + row.cwd) || !allowContent(row.title + '\n' + row.cwd)
                || row.segments.some(segment => !referenceAllowed(row.title + '\n' + segment.text)
                  || !allowContent(row.title + '\n' + segment.text))) continue;
            const hit = match(row);
            if (!hit) continue;
            best.push({ ...job, ...hit });
            best.sort((a, b) => b.score - a.score || b.result.updatedAt.localeCompare(a.result.updatedAt)
              || a.account.localeCompare(b.account) || a.id.localeCompare(b.id));
            if (best.length > limit) best.pop();
          } catch {
            response.incomplete = true;
          }
        }
      }));
      if (!best.length || (group && !await registeredGroup(group))) return response;
      // A grant can be removed while the search is reading snapshots.
      const current = await loadBindings();
      response.rows = best.filter(item => {
        const binding = boundSgAccount(item.account, current);
        return binding?.id === item.bindingId && canReference(binding, item.id);
      }).map(item => item.result);
      return response;
    } catch {
      return { rows: [], incomplete: true, available: true };
    }
  };
}

export const searchSgCodexContent = createSgCodexContentSearch();
