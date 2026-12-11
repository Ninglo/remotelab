import { lstat } from 'node:fs/promises';
import { getAuthReadSnapshot } from '../lib/auth-config.mjs';
import { routingPilotCardScope } from '../lib/group-routing-pilot.mjs';
import { runtimeHrPolicy } from '../lib/hr-policy.mjs';
import {
  boundSgAccount, isClaudemukaThread, readSgContentSnapshot, readContentState, readSgCodexBindings,
  US_CLAUDE_BINDINGS_FILE, US_CLAUDE_CONTENT_DIR,
  SG_CODEX_COMPANY_TENANT, SG_CODEX_CONTENT_DIR, SG_CODEX_GUARD_FILE, SG_CODEX_PROJECTION_VERSION,
} from '../lib/sg-codex-content-store.mjs';
import { loadReferenceContentFilter } from './request-access-guard.mjs';
import { hrBrowserRestricted, isSessionAdministrator } from './session-access.mjs';
import { monitoringIm } from './monitoring-alert-message.mjs';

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

async function internalFeishuGroup(group) {
  const { chatId } = group.target;
  const info = await monitoringIm({ chatId, profile: group.sourceRouteId }, 'GET',
    `/open-apis/im/v1/chats/${encodeURIComponent(chatId)}`);
  return info.external === false && ['group', 'topic'].includes(info.chat_mode);
}

export function createSgCodexContentSearch({
  root = SG_CODEX_CONTENT_DIR, loadBindings = readSgCodexBindings,
  loadFilter = () => loadReferenceContentFilter(process.env.REMOTELAB_REQUEST_ACCESS_GUARD || SG_CODEX_GUARD_FILE),
  requiresSnapshot = () => Boolean(process.env.REMOTELAB_SG_CODEX_BINDINGS),
  registeredGroup = routingPilotCardScope,
  internalGroup = internalFeishuGroup, companySharing = Boolean(SG_CODEX_COMPANY_TENANT),
  restrictedRuntime = () => runtimeHrPolicy()?.restrictedRuntime,
} = {}) {
  return async function searchCodex({ principal, global = false, group, companyReader = false, personalOnly = false,
    allowContent, match, limit = 5 }) {
    const response = { rows: [], incomplete: false, available: false };
    const ownerOnly = companySharing && personalOnly;
    if (restrictedRuntime() || hrBrowserRestricted(principal)
        || !(group || (companySharing && !ownerOnly ? companyReader : principal?.personId))) return response;
    const allowedGroup = async () => !group || Boolean(await registeredGroup(group))
      && (!companySharing || await internalGroup(group));
    try {
      if (!await allowedGroup()) return response;
      const state = await readContentState(root);
      if (!state) {
        // An instance without this source is normal. A configured or started
        // import without a committed manifest has unknown coverage.
        response.incomplete = await lstat(root).then(() => true, error => {
          if (error.code !== 'ENOENT') throw error;
          return requiresSnapshot();
        });
        return response;
      }
      response.available = true;
      response.claudemukaOnly = state.claudemukaOnly === true;
      if (companySharing && state.projectionVersion !== SG_CODEX_PROJECTION_VERSION)
        return { ...response, incomplete: true };
      const accounts = await loadBindings();
      const referenceAllowed = await loadFilter();
      const isOwner = binding => principal?.personId === binding.personId;
      const canReadCodex = !companySharing && global && principal?.authKind !== 'service'
        && isSessionAdministrator(principal, getAuthReadSnapshot());
      const allAccounts = companySharing && !ownerOnly;
      const canReference = (binding, id) => allAccounts || (group ? sharedThread(binding, id, group)
        : isOwner(binding) || (canReadCodex && !isClaudemukaThread(id)));
      const jobs = [];
      for (const account of Object.keys(accounts)) {
        const binding = boundSgAccount(account, accounts);
        if (!binding || (!allAccounts && !group && !isOwner(binding) && !canReadCodex)) continue;
        if (!allAccounts && group && !Object.keys(binding.threadShares || {}).some(id => sharedThread(binding, id, group))) continue;
        const stored = state.accounts[account];
        if (stored?.bindingId !== binding.id) {
          response.incomplete = true;
          continue;
        }
        response.incomplete ||= stored.incomplete === true;
        for (const [id, hash] of Object.entries(stored.records)) {
          if (canReference(binding, id)) jobs.push({ account, bindingId: binding.id, id, hash });
        }
        if (!allAccounts && group && Object.keys(binding.threadShares).some(id => sharedThread(binding, id, group)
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
            const hit = match(row);
            if (!hit) continue;
            if (!referenceAllowed(row.title + '\n' + row.cwd) || !allowContent(row.title + '\n' + row.cwd)
                || row.segments.some(segment => !referenceAllowed(row.title + '\n' + segment.text)
                  || !allowContent(row.title + '\n' + segment.text))) continue;
            best.push({ ...job, ...hit });
            best.sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt)
              || a.account.localeCompare(b.account) || a.id.localeCompare(b.id));
            if (best.length > limit) best.pop();
          } catch {
            response.incomplete = true;
          }
        }
      }));
      if (!best.length || !await allowedGroup()) return response;
      // A binding or group can change while the search reads snapshots.
      const current = await loadBindings();
      response.rows = best.filter(item => {
        const binding = boundSgAccount(item.account, current);
        return binding?.id === item.bindingId && canReference(binding, item.id);
      }).map(item => item.result());
      return response;
    } catch {
      return { rows: [], incomplete: true, available: true };
    }
  };
}

export const searchSgCodexContent = createSgCodexContentSearch();

export const searchUsClaudeContent = US_CLAUDE_BINDINGS_FILE && SG_CODEX_COMPANY_TENANT
  ? createSgCodexContentSearch({ root: US_CLAUDE_CONTENT_DIR, requiresSnapshot: () => true,
    loadBindings: () => readSgCodexBindings(US_CLAUDE_BINDINGS_FILE) })
  : null;
